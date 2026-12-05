# CampaignOS Lite

Single-campaign hackathon demo. Requires Node 22+ and the organizer's Stripe testing environment. Copy .env.example to .env and fill in the Stripe test key and Gemini API key. Run `node --env-file=.env server.js` and open http://localhost:3000. Run `node --test` for local tests.

## Test data and demo

Run `node --env-file=.env seed.js` to create two synthetic customers, each with a recently canceled monthly USD trial subscription. One customer has opted out. The campaign only reads test customers marked `campaignos_demo=true` with explicit `marketing_opt_out=false`. It uses the customer's eligible previous price. Use a fresh data directory for a new campaign.

1. Enter a goal and generate a draft. Inspect the final discount, message and eligible audience.
2. Approve, then create and copy the eligible customer's Checkout link. Sharing is manual. No emails are sent.
3. Complete Stripe test Checkout with a Stripe test card. The dashboard increments only on signed, paid subscription Checkout events matching a recorded campaign session.

For local webhooks, forward `checkout.session.completed` and `checkout.session.async_payment_succeeded` to `localhost:3000/api/stripe/webhook` with Stripe CLI and use its signing secret. On a hosted HTTPS deployment, register the same path as a Stripe sandbox snapshot webhook and use that endpoint's signing secret. Set APP_ORIGIN to the public HTTPS origin, HOST to 0.0.0.0, and MERCHANT_PASSWORD to a strong password. The hosted dashboard uses HTTP Basic with username `merchant`. Use one process and a persistent volume for the state file (override location with CAMPAIGN_STATE_FILE).

## Partner UI contract

Frontend files live in public/. The backend returns full campaign state on GET /api/campaign (null before the first draft), POST /api/campaign (JSON body {goal}), and POST /api/campaign/approve (JSON body {}). POST /api/campaign/checkout accepts JSON {customerId} and returns {url}. Errors return {error}.

Example campaign state for fixture-based UI work:

```json
{
  "id": "demo",
  "status": "draft",
  "goal": "Win back recent cancellations",
  "discount": 15,
  "message": "We’d love to welcome you back. Return today for 15% off your first subscription payment.",
  "recipients": [{"customerId":"cus_demo","email":"returning@example.invalid","checkoutUrl":null,"convertedAt":null}],
  "metrics": {"eligible":1,"links":0,"conversions":0,"conversionRate":0}
}
```

The status changes to approved after merchant approval. Generate a new draft only before approval. Conversion rate is paid conversions divided by created Checkout links, in percent.
