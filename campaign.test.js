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
  const optedOut = { ...customer, id: 'cus_out', metadata: { ...customer.metadata, marketing_opt_out: 'true' } };
  const untagged = { ...customer, id: 'cus_other', metadata: {} };
  const calls = [];
  const stripe = async (path, opts) => {
    calls.push([path, opts]);
    if (path === '/customers') return { data: [customer, optedOut, untagged] };
    if (path === '/customers/cus_good') return customer;
    if (path === '/subscriptions') return { data: [{
      status: 'canceled', ended_at: Math.floor(Date.now() / 1000),
      items: { data: [{ price: {
        id: 'price_demo', active: true, type: 'recurring', recurring: { usage_type: 'licensed' },
        billing_scheme: 'per_unit', unit_amount: 1200
      } }] }
    }] };
    if (path === '/coupons') return { id: 'coupon_demo' };
    if (path === '/checkout/sessions') return { id: 'cs_test_demo', url: 'https://checkout.stripe.com/demo' };
    throw new Error('Unexpected Stripe path ' + path);
  };
  const file = join(folder, 'state.json');
  const service = campaignService(new CampaignStore(file), stripe,
    async () => ({ discount: 65, opening: 'Come back for 65% off!' }), 'http://localhost:3000');
  const draft = await service.draft('Win back last month’s cancellations');
  assert.deepEqual(draft.recipients.map(item => item.customerId), ['cus_good']);
  assert.equal(draft.discount, 20);
  assert.match(draft.message, /20%/);
  assert.doesNotMatch(draft.message, /65/);
  await assert.rejects(service.checkout('cus_good'), { status: 409 });
  await service.approve();
  await assert.rejects(service.checkout('cus_out'), { status: 404 });
  customer.metadata.marketing_opt_out = 'true';
  await assert.rejects(service.checkout('cus_good'), { status: 409 });
  assert.equal(calls.some(([path]) => path === '/coupons'), false);
  customer.metadata.marketing_opt_out = 'false';
  const { url } = await service.checkout('cus_good');
  assert.match(url, /^https:\/\/checkout\.stripe\.com/);
  assert.equal(calls.find(([path]) => path === '/coupons')[1].fields.percent_off, 20);
  assert.equal(calls.find(([path]) => path === '/checkout/sessions')[1].fields.mode, 'subscription');

  const secret = 'whsec_synthetic';
  const timestamp = Math.floor(Date.now() / 1000);
  const event = { type: 'checkout.session.completed', livemode: false, data: { object: {
    mode: 'subscription', payment_status: 'unpaid', subscription: 'sub_demo', customer: customer.id,
    id: 'cs_test_demo', metadata: { campaign_id: draft.id }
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
  event.data.object.id = 'cs_test_demo';
  await service.webhook(signedEvent());
  await service.webhook(signedEvent());
  assert.deepEqual((await campaignService(new CampaignStore(file), stripe).read()).metrics,
    { eligible: 1, links: 1, conversions: 1, conversionRate: 100 });
});
