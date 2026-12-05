import { randomUUID } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { AppError, stripeList } from './integrations.js';

const discountCap = 20;
const cancellationWindow = 30 * 86400;
const personas = ['monthly', 'annual'];

function validDiscount(value) {
  return Number.isInteger(value) && value >= 1 && value <= discountCap;
}

function discountsFor(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.entries(input).some(([persona, value]) => !personas.includes(persona) ||
        (value !== null && !validDiscount(value)))) {
    throw new AppError(400, 'Use a whole discount from 1 to 20 for each persona, or leave it on AI suggestion.');
  }
  return input;
}

export function offerFor(draft, proposed = draft?.discount) {
  if (!Number.isSafeInteger(proposed)) throw new AppError(502, 'Gemini returned an invalid discount.');
  const discount = Math.min(discountCap, Math.max(1, proposed));
  const opening = typeof draft.opening === 'string' ? draft.opening.trim().slice(0, 240) : '';
  const safeOpening = opening && !/[\d%$€£₹]|https?:|www\./i.test(opening) ? opening : 'We’d love to welcome you back.';
  return { discount, message: `${safeOpening} Return today for ${discount}% off your first subscription payment.` };
}

function offersWithOverrides(proposed, overrides) {
  return Object.fromEntries(personas.map(persona => {
    const suggestion = proposed[persona];
    const override = overrides[persona];
    return [persona, {
      discount: override ?? suggestion.discount,
      suggestedDiscount: suggestion.discount,
      source: override == null ? 'ai' : 'merchant',
      message: override == null ? suggestion.message :
        suggestion.message.replace(`for ${suggestion.discount}% off your first subscription payment.`,
          `for ${override}% off your first subscription payment.`)
    }];
  }));
}

function syntheticSubscriber(customer) {
  return !customer.deleted && customer.livemode === false && customer.email?.endsWith('@example.invalid') &&
    customer.metadata?.campaignos_demo === 'true' && customer.metadata?.campaignos_role !== 'merchant';
}

function canContact(customer) {
  return syntheticSubscriber(customer) && customer.metadata?.marketing_opt_out === 'false';
}

function previousPrice(subscription) {
  const [item] = subscription.items?.data ?? [];
  const price = item?.price;
  return subscription.items?.data.length === 1 && !subscription.items.has_more &&
    price?.active && price.type === 'recurring' && price.recurring?.usage_type === 'licensed' &&
    price.billing_scheme === 'per_unit' && price.unit_amount > 0 ? price : undefined;
}

async function subscriptionHistory(stripe, customerId) {
  let latest;
  let active = false;
  for await (const sub of stripeList(stripe, '/subscriptions', { customer: customerId, status: 'all' })) {
    if (sub.status !== 'canceled' && sub.status !== 'incomplete_expired') active = true;
    if (sub.status === 'canceled' && sub.ended_at && (!latest || sub.ended_at > latest.ended_at)) latest = sub;
  }
  return { latest, active };
}

function personaFor(price) {
  if (!price || (price.recurring.interval_count ?? 1) !== 1) return null;
  return { month: 'monthly', year: 'annual' }[price.recurring.interval] ?? null;
}

async function stripeAudience(stripe, merchantId) {
  const customers = [];
  for await (const customer of stripeList(stripe, '/customers')) {
    if (syntheticSubscriber(customer) && customer.id !== merchantId) customers.push(customer);
  }
  const rows = [];
  const cutoff = Math.floor(Date.now() / 1000) - cancellationWindow;
  for (let i = 0; i < customers.length; i += 5) {
    rows.push(...await Promise.all(customers.slice(i, i + 5).map(async customer => {
      const { latest, active } = await subscriptionHistory(stripe, customer.id);
      const price = latest && previousPrice(latest);
      const persona = personaFor(price);
      const consent = customer.metadata.marketing_opt_out;
      const status = consent === 'true' ? 'opted_out' :
        consent !== 'false' ? 'consent_missing' :
        active ? 'active' :
        !latest ? 'no_cancellation' :
        latest.ended_at < cutoff ? 'outside_window' :
        !persona ? 'unsupported_plan' : 'eligible';
      return {
        customerId: customer.id, name: customer.name || null, email: customer.email,
        status, persona, canceledAt: latest?.ended_at ?? null, price: price?.id,
        currency: price?.currency, renewalAmount: price?.unit_amount
      };
    })));
  }
  return rows;
}

function segmentFor(input = { personas, days: 30 }) {
  if (!input || !Array.isArray(input.personas) || !input.personas.length ||
      !input.personas.every(persona => personas.includes(persona)) ||
      ![7, 14, 30].includes(input.days)) {
    throw new AppError(400, 'Choose at least one persona and a 7-, 14-, or 30-day cancellation window.');
  }
  return { personas: [...new Set(input.personas)], days: input.days };
}

async function eligiblePrice(stripe, customerId, cutoff) {
  const { latest, active } = await subscriptionHistory(stripe, customerId);
  return !active && latest?.ended_at >= cutoff ? previousPrice(latest) : undefined;
}

export class CampaignStore {
  #queue = Promise.resolve();

  constructor(path) {
    this.path = path;
  }

  async read() {
    try {
      return JSON.parse(await readFile(this.path, 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  }

  async save(state) {
    await writeFile(this.path + '.tmp', JSON.stringify(state), { mode: 0o600 });
    await rename(this.path + '.tmp', this.path);
  }

  run(mutator) {
    const pending = this.#queue.then(async () => mutator(await this.read()));
    this.#queue = pending.catch(() => {});
    return pending;
  }
}

export function publicCampaign(campaign) {
  if (!campaign) return null;
  const { id, status, goal, discount, message } = campaign;
  const { offers } = campaign;
  const recipients = campaign.recipients.map(({ customerId, email, checkoutUrl, claimToken, convertedAt, persona, currency, renewalAmount, presentment }) =>
    ({ customerId, email, checkoutUrl, claimIssued: Boolean(claimToken), convertedAt, persona, currency, renewalAmount, presentment,
      discount: offers?.[persona]?.discount ?? discount }));
  const links = recipients.filter(recipient => recipient.checkoutUrl || recipient.claimIssued).length;
  const conversions = recipients.filter(recipient => recipient.convertedAt).length;
  return { id, status, goal, discount, message, offers, segment: campaign.segment, recipients, billedRecoveries: campaign.recipients.filter(r => r.billedAt).length, metrics: {
    eligible: recipients.length, links, conversions,
    conversionRate: links ? Math.round(100 * conversions / links) : 0
  } };
}

export function campaignService(store, stripe, generate, origin, billing = null) {
  async function recordRecovery(campaign, recipient) {
    if (!billing || recipient.billedAt) return;
    const firstAttempt = recipient.billingAttemptedAt;
    // Stripe retains idempotency keys for at least 24 hours. Older uncertain attempts require reconciliation.
    if (firstAttempt && Date.now() - Date.parse(firstAttempt) >= 23 * 3600 * 1000) {
      throw new AppError(409, 'A previous billing attempt needs reconciliation in Stripe.');
    }
    if (!firstAttempt) {
      recipient.billingAttemptedAt = new Date().toISOString();
      await store.save(campaign);
    }
    await billing.record(recipient.sessionId, recipient.billingAttemptedAt);
    recipient.billedAt = new Date().toISOString();
    await store.save(campaign);
  }

  return {
    read: async () => publicCampaign(await store.read()),
    audience: async () => (await stripeAudience(stripe, billing?.customerId)).map(({ price, ...subscriber }) => subscriber),
    draft: (goal, settings, selection) => store.run(async current => {
      if (current?.status === 'approved') throw new AppError(409, 'This campaign is already approved.');
      if (typeof goal !== 'string' || !goal.trim() || goal.length > 1000) {
        throw new AppError(400, 'Enter a goal between 1 and 1,000 characters.');
      }
      const overrides = discountsFor(settings);
      const segment = segmentFor(selection);
      const cutoff = Math.floor(Date.now() / 1000) - segment.days * 86400;
      const recipients = (await stripeAudience(stripe, billing?.customerId))
        .filter(row => row.status === 'eligible' && segment.personas.includes(row.persona) && row.canceledAt >= cutoff)
        .map(({ customerId, email, price, persona, currency, renewalAmount }) =>
          ({ customerId, email, price, persona, currency, renewalAmount, checkoutUrl: null, convertedAt: null }));
      if (!recipients.length) throw new AppError(422, 'No eligible subscribers match this segment.');
      const context = [
        goal.trim(),
        `Selected personas: ${segment.personas.join(', ')}. Cancellation window: ${segment.days} days.`,
        ...segment.personas.filter(persona => overrides[persona] != null)
          .map(persona => `Merchant-selected ${persona} discount: ${overrides[persona]}%.`)
      ];
      const draft = await generate(context.join('\n'));
      const suggestions = { monthly: draft.discount, annual: draft.annualDiscount ?? draft.discount };
      const proposedOffers = Object.fromEntries(personas.map(persona => [persona, offerFor(draft, suggestions[persona])]));
      const offers = offersWithOverrides(proposedOffers, overrides);
      const campaign = { id: randomUUID(), status: 'draft', goal: goal.trim(), ...offers.monthly, offers, proposedOffers, segment, recipients };
      await store.save(campaign);
      return publicCampaign(campaign);
    }),
    updateOffers: settings => store.run(async campaign => {
      if (campaign?.status !== 'draft' || !campaign.proposedOffers) {
        throw new AppError(409, 'Generate an editable draft first.');
      }
      campaign.offers = offersWithOverrides(campaign.proposedOffers, discountsFor(settings));
      const { discount, message } = campaign.offers.monthly;
      await store.save({ ...campaign, discount, message });
      return publicCampaign({ ...campaign, discount, message });
    }),
    approve: () => store.run(async campaign => {
      if (!campaign) throw new AppError(409, 'Generate a draft first.');
      if (campaign.status === 'draft') {
        campaign.status = 'approved';
        await store.save(campaign);
      }
      return publicCampaign(campaign);
    }),
    claimLink: customerId => store.run(async campaign => {
      if (campaign?.status !== 'approved') throw new AppError(409, 'Approve the campaign first.');
      const recipient = campaign.recipients.find(item => item.customerId === customerId && !item.convertedAt);
      if (!recipient) throw new AppError(404, 'Customer is outside the approved audience.');
      if (!canContact(await stripe('/customers/' + encodeURIComponent(customerId)))) {
        throw new AppError(409, 'Customer is no longer eligible.');
      }
      if (!recipient.claimToken) {
        recipient.claimToken = randomUUID();
        await store.save(campaign);
      }
      return { url: origin + '/claim/' + recipient.claimToken };
    }),
    checkout: (identifier, claim = false) => store.run(async campaign => {
      if (campaign?.status !== 'approved') throw new AppError(409, 'Approve the campaign first.');
      const recipient = campaign.recipients.find(item => claim ? item.claimToken === identifier : item.customerId === identifier);
      if (!recipient) throw new AppError(404, 'Customer is outside the approved audience.');
      const { customerId } = recipient;
      const customer = await stripe('/customers/' + encodeURIComponent(customerId));
      if (!canContact(customer)) {
        if (recipient.checkoutUrl && !recipient.convertedAt) {
          const existing = await stripe('/checkout/sessions/' + recipient.sessionId);
          if (existing.status === 'open') await stripe('/checkout/sessions/' + recipient.sessionId + '/expire', { method: 'POST' });
          recipient.checkoutUrl = null;
          await store.save(campaign);
        }
        throw new AppError(409, 'Customer is no longer eligible.');
      }
      if (recipient.convertedAt) throw new AppError(409, 'Customer has already converted.');
      const cutoff = Math.floor(Date.now() / 1000) - (campaign.segment?.days ?? 30) * 86400;
      if ((await eligiblePrice(stripe, customerId, cutoff))?.id !== recipient.price) throw new AppError(409, 'Customer subscription is no longer eligible.');
      const discount = campaign.offers ? campaign.offers[recipient.persona]?.discount : campaign.discount;
      if (!validDiscount(discount)) {
        throw new AppError(409, 'Invalid approved discount.');
      }
      if (recipient.checkoutUrl) {
        const existing = await stripe('/checkout/sessions/' + recipient.sessionId);
        if (existing.status === 'open') return { url: recipient.checkoutUrl };
        if (existing.status === 'complete') throw new AppError(409, 'Checkout finished. Waiting for payment verification.');
        recipient.checkoutUrl = null;
        recipient.checkoutAttempt = (recipient.checkoutAttempt ?? 0) + 1;
        await store.save(campaign);
      }
      const coupons = campaign.coupons ??= {};
      let couponId = coupons[discount] ?? (!campaign.offers ? campaign.couponId : undefined);
      if (!couponId) {
        const coupon = await stripe('/coupons', { method: 'POST', idempotencyKey: `${campaign.id}:coupon:${discount}`, fields: {
          duration: 'once', percent_off: discount, name: 'CampaignOS win-back'
        } });
        couponId = coupons[discount] = coupon.id;
        await store.save(campaign);
      }
      const session = await stripe('/checkout/sessions', {
        method: 'POST', idempotencyKey: `${campaign.id}:${customerId}:${recipient.checkoutAttempt ?? 0}`,
        fields: {
          mode: 'subscription', customer: customerId,
          'line_items[0][price]': recipient.price, 'line_items[0][quantity]': '1',
          'discounts[0][coupon]': couponId, 'metadata[campaign_id]': campaign.id,
          success_url: origin + (claim ? '/claim/success' : '/?checkout=success'),
          cancel_url: origin + (claim ? '/claim/' + recipient.claimToken : '/?checkout=canceled')
        }
      });
      recipient.sessionId = session.id;
      recipient.checkoutUrl = session.url;
      await store.save(campaign);
      return { url: session.url };
    }),
    webhook: event => store.run(async campaign => {
      if (!campaign || event?.livemode !== false || !['checkout.session.completed', 'checkout.session.async_payment_succeeded'].includes(event.type)) return;
      const session = event.data?.object;
      if (session?.mode !== 'subscription' || session.payment_status !== 'paid' || !session.subscription ||
          session.metadata?.campaign_id !== campaign.id) return;
      const recipient = campaign.recipients.find(item => item.sessionId === session.id && item.customerId === session.customer);
      if (!recipient) return;
      if (!recipient.convertedAt) {
        recipient.convertedAt = new Date().toISOString();
        recipient.presentment = session.presentment_details ?
          { currency: session.presentment_details.presentment_currency, amount: session.presentment_details.presentment_amount } :
          { currency: session.currency, amount: session.amount_total };
        await store.save(campaign);
      }
      await recordRecovery(campaign, recipient);
    }),
    syncBilling: () => store.run(async campaign => {
      if (!billing) throw new AppError(503, 'Set up the test merchant billing first.');
      const pending = campaign?.recipients.filter(item => item.convertedAt && !item.billedAt) ?? [];
      for (const recipient of pending) {
        const session = await stripe('/checkout/sessions/' + encodeURIComponent(recipient.sessionId));
        if (session.livemode === false && session.payment_status === 'paid' && session.mode === 'subscription' &&
            session.subscription && session.customer === recipient.customerId && session.metadata?.campaign_id === campaign.id) {
          await recordRecovery(campaign, recipient);
        }
      }
      return publicCampaign(campaign);
    })
  };
}
