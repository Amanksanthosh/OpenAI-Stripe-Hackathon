import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CampaignStore, campaignService } from './campaign.js';
import { verifyWebhook } from './integrations.js';

test('approval, discount cap, current consent, and paid conversion', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'campaignos-test-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const customer = {
    id: 'cus_good', livemode: false, email: 'good@example.invalid',
    metadata: { campaignos_demo: 'true', marketing_opt_out: 'false' }
  };
  const annual = { ...customer, id: 'cus_annual', email: 'annual@example.invalid' };
  const optedOut = { ...customer, id: 'cus_out', metadata: { ...customer.metadata, marketing_opt_out: 'true' } };
  const missingConsent = { ...customer, id: 'cus_no_consent', metadata: { campaignos_demo: 'true' } };
  const untagged = { ...customer, id: 'cus_other', metadata: {} };
  const calls = [];
  const stripe = async (path, opts) => {
    calls.push([path, opts]);
    if (path === '/customers') return { data: [customer, annual, optedOut, missingConsent, untagged] };
    if (path === '/customers/cus_good') return customer;
    if (path === '/customers/cus_annual') return annual;
    if (path === '/subscriptions') {
      const interval = opts.fields.customer === annual.id ? 'year' : 'month';
      return { data: [{
      status: 'canceled', ended_at: Math.floor(Date.now() / 1000),
      items: { data: [{ price: {
        id: 'price_' + interval, active: true, type: 'recurring', recurring: { usage_type: 'licensed', interval },
        billing_scheme: 'per_unit', unit_amount: 1200
      } }] }
      }] };
    }
    if (path === '/coupons') return { id: 'coupon_' + opts.fields.percent_off };
    if (path === '/checkout/sessions') return {
      id: 'cs_test_' + opts.fields.customer, url: 'https://checkout.stripe.com/demo'
    };
    throw new Error('Unexpected Stripe path ' + path);
  };
  const file = join(folder, 'state.json');
  const billingAttempts = [];
  const billing = {
    record: async (sessionId, reportedAt) => {
      billingAttempts.push({ sessionId, reportedAt });
      if (billingAttempts.length === 1) throw new Error('Temporary meter outage');
    }
  };
  const service = campaignService(new CampaignStore(file), stripe,
    async () => ({ discount: 65, annualDiscount: 14, opening: 'Come back for 65% off!' }), 'http://localhost:3000', billing);
  const audience = await service.audience();
  assert.deepEqual(audience.map(row => row.status), ['eligible', 'eligible', 'opted_out', 'consent_missing']);
  assert(audience.every(row => !Object.hasOwn(row, 'price')));
  await assert.rejects(service.draft('Invalid segment', {}, { personas: [], days: 7 }), { status: 400 });
  const annualOnly = await service.draft('Annual readers only', { annual: 12 }, { personas: ['annual'], days: 7 });
  assert.deepEqual(annualOnly.recipients.map(item => item.customerId), [annual.id]);
  assert.equal(annualOnly.offers.annual.discount, 12);
  assert.deepEqual(annualOnly.segment, { personas: ['annual'], days: 7 });
  const draft = await service.draft('Win back last month’s cancellations');
  assert.deepEqual(draft.recipients.map(item => item.customerId), ['cus_good', 'cus_annual']);
  assert.equal(draft.offers.annual.discount, 14);
  assert.deepEqual(draft.recipients.map(item => item.persona), ['monthly', 'annual']);
  assert.equal(draft.discount, 20);
  assert.match(draft.message, /20%/);
  assert.doesNotMatch(draft.message, /65/);
  await assert.rejects(service.checkout('cus_good'), { status: 409 });
  await assert.rejects(service.claimLink(customer.id), { status: 409 });
  await assert.rejects(service.updateOffers({ annual: 21 }), { status: 400 });
  const edited = await service.updateOffers({ monthly: null, annual: 18 });
  assert.equal(edited.offers.annual.source, 'merchant');
  assert.match(edited.offers.annual.message, /18%/);
  await service.approve();
  await assert.rejects(service.updateOffers({ annual: 5 }), { status: 409 });
  await assert.rejects(service.checkout('cus_out'), { status: 404 });
  customer.metadata.marketing_opt_out = 'true';
  await assert.rejects(service.checkout('cus_good'), { status: 409 });
  assert.equal(calls.some(([path]) => path === '/coupons'), false);
  customer.metadata.marketing_opt_out = 'false';
  const claim = await service.claimLink(customer.id);
  const token = new URL(claim.url).pathname.split('/').at(-1);
  assert.equal((await service.claimLink(customer.id)).url, claim.url);
  assert.equal(calls.some(([path]) => path === '/checkout/sessions'), false);
  assert.equal((await service.read()).metrics.links, 1);
  const { url } = await service.checkout(token, true);
  assert.match(url, /^https:\/\/checkout\.stripe\.com/);
  assert.equal(calls.find(([path]) => path === '/coupons')[1].fields.percent_off, 20);
  await service.checkout(annual.id);
  const sessions = calls.filter(([path]) => path === '/checkout/sessions').map(([, options]) => options.fields);
  assert.equal(sessions[0].mode, 'subscription');
  assert.equal(sessions[0]['discounts[0][coupon]'], 'coupon_20');
  assert.equal(sessions[1]['discounts[0][coupon]'], 'coupon_18');
  assert.equal(sessions[1]['line_items[0][price]'], 'price_year');

  const secret = 'whsec_synthetic';
  const timestamp = Math.floor(Date.now() / 1000);
  const event = { type: 'checkout.session.completed', livemode: false, data: { object: {
    mode: 'subscription', payment_status: 'unpaid', subscription: 'sub_demo', customer: customer.id,
    id: 'cs_test_cus_good', metadata: { campaign_id: draft.id }
  } } };
  function signedEvent() {
    const raw = Buffer.from(JSON.stringify(event));
    const signature = createHmac('sha256', secret).update(timestamp + '.').update(raw).digest('hex');
    assert.throws(() => verifyWebhook(Buffer.concat([raw, Buffer.from(' ')]), `t=${timestamp},v1=${signature}`, secret), { status: 400 });
    assert.throws(() => verifyWebhook(raw, `t=${timestamp},v1=${signature}`, secret, (timestamp + 301) * 1000), { status: 400 });
    return verifyWebhook(raw, `t=${timestamp},v1=${signature}`, secret);
  }
  await service.webhook(signedEvent());
  assert.equal((await service.read()).metrics.conversions, 0);
  event.data.object.payment_status = 'paid';
  event.data.object.id = 'cs_test_unrelated';
  await service.webhook(signedEvent());
  assert.equal((await service.read()).metrics.conversions, 0);
  event.data.object.id = 'cs_test_cus_good';
  await assert.rejects(service.webhook(signedEvent()), /Temporary meter outage/);
  assert.equal((await service.read()).metrics.conversions, 1);
  assert.equal((await service.read()).billedRecoveries, 0);
  await service.webhook(signedEvent());
  await service.webhook(signedEvent());
  assert.equal((await service.read()).billedRecoveries, 1);
  assert.equal(billingAttempts.length, 2);
  assert.deepEqual(billingAttempts[0], billingAttempts[1]);
  assert.deepEqual((await campaignService(new CampaignStore(file), stripe).read()).metrics,
    { eligible: 2, links: 2, conversions: 1, conversionRate: 50 });
});
