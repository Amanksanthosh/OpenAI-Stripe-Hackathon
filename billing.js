import { readFile } from 'node:fs/promises';

export const billingConfigFile = process.env.BILLING_CONFIG_FILE || '.campaign-state.json.billing-config';
export const recoveryFee = 200;

export async function loadBillingConfig() {
  try {
    return JSON.parse(await readFile(billingConfigFile, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

export function recoveryBilling(stripe, config) {
  if (!config) return null;
  return {
    customerId: config.customerId, unitAmount: recoveryFee, currency: 'usd',
    record: (sessionId, reportedAt) => stripe('/billing/meter_events', {
      method: 'POST', idempotencyKey: `campaignos:${sessionId}`, fields: {
        event_name: config.eventName, identifier: sessionId,
        timestamp: Math.floor(new Date(reportedAt).getTime() / 1000),
        'payload[stripe_customer_id]': config.customerId, 'payload[value]': '1'
      }
    }),
    preview: async () => {
      const invoice = await stripe('/invoices/create_preview', {
        method: 'POST', fields: { subscription: config.subscriptionId }
      });
      return {
        currency: invoice.currency, amount: invoice.total,
        recoveries: invoice.lines.data.reduce((count, line) => count + (line.quantity ?? 0), 0)
      };
    }
  };
}
