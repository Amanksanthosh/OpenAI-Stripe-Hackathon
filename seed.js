import { randomUUID } from 'node:crypto';
import { stripeClient } from './integrations.js';

const stripe = stripeClient(process.env.STRIPE_SECRET_KEY);
const run = randomUUID().slice(0, 8);
const create = (path, fields) => stripe(path, { method: 'POST', fields });

try {
  const prices = {};
  for (const [interval, amount] of [['month', '1200'], ['year', '12000']]) {
    prices[interval] = await create('/prices', {
      currency: interval === 'year' ? 'eur' : 'usd', unit_amount: amount, 'recurring[interval]': interval,
      'product_data[name]': 'CampaignOS Demo Membership'
    });
  }
  for (const { interval, optedOut, savedCard } of [
    { interval: 'month', optedOut: false, savedCard: true },
    { interval: 'year', optedOut: false, savedCard: false },
    { interval: 'month', optedOut: true, savedCard: false }
  ]) {
    const email = `${optedOut ? 'opt-out' : 'returning'}-${interval}-${run}@example.invalid`;
    const customer = await create('/customers', {
      name: 'CampaignOS Test Subscriber', email,
      'metadata[campaignos_demo]': 'true', 'metadata[marketing_opt_out]': String(optedOut)
    });
    if (savedCard) {
      const card = await create('/payment_methods', {
        type: 'card', 'card[token]': 'tok_visa', allow_redisplay: 'always',
        'billing_details[name]': 'CampaignOS Test Subscriber',
        'billing_details[email]': email, 'billing_details[address][country]': 'US',
        'billing_details[address][line1]': '100 Test Street', 'billing_details[address][city]': 'San Francisco',
        'billing_details[address][state]': 'CA', 'billing_details[address][postal_code]': '94105'
      });
      await create(`/payment_methods/${card.id}/attach`, { customer: customer.id });
      await create(`/customers/${customer.id}`, { 'invoice_settings[default_payment_method]': card.id });
    }
    const subscription = await create('/subscriptions', {
      customer: customer.id, 'items[0][price]': prices[interval].id, trial_period_days: '7'
    });
    await stripe('/subscriptions/' + subscription.id, { method: 'DELETE' });
    console.log(`Seeded ${email} (opted out: ${optedOut}; saved test card: ${savedCard}).`);
  }
} catch (error) {
  console.error(error.status ? error.message : 'Unexpected error while seeding Stripe.');
  process.exitCode = 1;
}
