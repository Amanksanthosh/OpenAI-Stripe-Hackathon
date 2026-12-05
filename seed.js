import { randomUUID } from 'node:crypto';
import { stripeClient } from './integrations.js';

const stripe = stripeClient(process.env.STRIPE_SECRET_KEY);
const run = randomUUID().slice(0, 8);
const create = (path, fields) => stripe(path, { method: 'POST', fields });

try {
  const price = await create('/prices', {
    currency: 'usd', unit_amount: '1200', 'recurring[interval]': 'month',
    'product_data[name]': 'CampaignOS Demo Membership'
  });
  for (const optedOut of [false, true]) {
    const customer = await create('/customers', {
      email: `${optedOut ? 'opt-out' : 'returning'}-${run}@example.invalid`,
      'metadata[campaignos_demo]': 'true', 'metadata[marketing_opt_out]': String(optedOut)
    });
    const subscription = await create('/subscriptions', {
      customer: customer.id, 'items[0][price]': price.id, trial_period_days: '7'
    });
    await stripe('/subscriptions/' + subscription.id, { method: 'DELETE' });
    console.log(`Created and canceled synthetic subscriber ${customer.id} (opted out: ${optedOut}).`);
  }
} catch (error) {
  console.error(error.status ? error.message : 'Unexpected error while seeding Stripe.');
  process.exitCode = 1;
}
