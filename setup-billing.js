import { writeFile } from 'node:fs/promises';
import { stripeClient } from './integrations.js';
import { billingConfigFile, loadBillingConfig, recoveryFee } from './billing.js';

const stripe = stripeClient(process.env.STRIPE_SECRET_KEY);
const eventName = 'campaignos_verified_recovery';

async function create(path, key, fields) {
  return stripe(path, { method: 'POST', idempotencyKey: 'campaignos-demo-billing-v1:' + key, fields });
}

try {
  if (await loadBillingConfig()) {
    console.log('Synthetic Vogue billing is already configured.');
  } else {
    const meter = await create('/billing/meters', 'meter', {
      display_name: 'CampaignOS verified recoveries', event_name: eventName,
      'default_aggregation[formula]': 'sum'
    });
    const price = await create('/prices', 'price', {
      currency: 'usd', unit_amount: recoveryFee, 'product_data[name]': 'CampaignOS recovered subscriber',
      'recurring[interval]': 'month', 'recurring[usage_type]': 'metered', 'recurring[meter]': meter.id
    });
    const customer = await create('/customers', 'customer', {
      name: 'Vogue (synthetic demo merchant)', email: 'vogue-billing@example.invalid',
      'metadata[campaignos_demo]': 'true', 'metadata[campaignos_role]': 'merchant'
    });
    const subscription = await create('/subscriptions', 'subscription', {
      customer: customer.id, 'items[0][price]': price.id, collection_method: 'send_invoice',
      days_until_due: '30', 'billing_mode[type]': 'flexible'
    });
    await writeFile(billingConfigFile, JSON.stringify({
      customerId: customer.id, subscriptionId: subscription.id, meterId: meter.id, eventName
    }), { mode: 0o600, flag: 'wx' });
    console.log('Created synthetic Vogue billing. Each verified recovery adds $2 to the test invoice.');
  }
} catch (error) {
  console.error(error.status ? error.message : 'Billing setup failed.');
  process.exitCode = 1;
}
