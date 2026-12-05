# CampaignOS Lite

Single-campaign hackathon demo. Requires Node 22+ and the organizer's Stripe testing environment. Copy .env.example to .env and fill in the Stripe test key and Gemini API key. Run `node --env-file=.env server.js` and open http://localhost:3000. Run `node --test` for local tests.

## Test data and demo

Run `node --env-file=.env seed.js` to create three synthetic customers with recently canceled trial subscriptions. The eligible USD monthly subscriber has a saved Stripe test card. The eligible EUR annual subscriber exercises the card-entry fallback. A second monthly subscriber is opted out. The campaign only reads monthly and annual subscriptions for test customers marked `campaignos_demo=true` with explicit `marketing_opt_out=false`. It keeps each eligible customer's previous price. Use a fresh data directory for a new campaign.

1. Review Stripe subscribers, choose monthly or annual personas and a 7-, 14-, or 30-day cancellation window, then set discounts or keep the AI suggestions. Generate and review the draft before approving it under **Review & launch**. The separate **Billing** tab shows Vogue’s campaign cost estimate and upcoming invoice.
2. Approve, then choose **Preview email** for an eligible subscriber. Review the personalized draft, then use **Create offer link** to enable the CTA and copy the email if needed. Sharing is manual. Opening the link shows a confirmation page. **Continue to Stripe** checks current consent and starts Checkout with the existing Stripe customer and previous plan currency.
3. Complete Stripe test Checkout with a Stripe test card or an eligible saved test card. The dashboard increments only on signed, paid subscription Checkout events matching a recorded campaign session.
4. In the same sandbox, run `node --env-file=.env setup-billing.js` once and restart the app to enable the synthetic Vogue billing account. One verified recovery reports one $2 unit to its Stripe meter. **Refresh invoice preview** in the Billing tab reconciles saved verified conversions and shows the upcoming test invoice. Meter aggregation can take a moment.

For local webhooks, forward `checkout.session.completed` and `checkout.session.async_payment_succeeded` to `localhost:3000/api/stripe/webhook` with Stripe CLI and use its signing secret. On a hosted HTTPS deployment, register the same path as a Stripe sandbox snapshot webhook and use that endpoint's signing secret. Set APP_ORIGIN to the public HTTPS origin, HOST to 0.0.0.0, and MERCHANT_PASSWORD to a strong password. The hosted dashboard uses HTTP Basic with username `merchant`. Use one process and a persistent volume for the state file (override location with CAMPAIGN_STATE_FILE).

## Partner UI contract

Frontend files live in public/. GET /api/audience returns synthetic subscribers and eligibility. GET /api/campaign/billing-options reports whether recovery billing is configured. POST /api/campaign accepts an optional segment with personas and days. The backend returns full campaign state on GET /api/campaign (null before the first draft), POST /api/campaign (JSON body {goal, discounts?}), and POST /api/campaign/approve (JSON body {}). POST /api/campaign/offers accepts {discounts: {monthly,annual}} and updates a draft. Each optional discount is an integer from 1 to 20 or null for the AI recommendation. Campaign responses include an offers object keyed by persona and the persona and applied discount on each recipient. POST /api/campaign/checkout accepts JSON {customerId} and returns {url}. Errors return {error}.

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

The status changes to approved after merchant approval. Generate a new draft only before approval. Conversion rate is paid conversions divided by issued offer links, including direct Checkout links from earlier demos, in percent.


## Judge walkthrough and hosted validation

Open docs/judge-walkthrough.html in any browser. It is standalone and needs no credentials or network access.

Deploy the app as a single Node 22+ web service with a persistent volume. Start it with `node server.js`. Set HOST=0.0.0.0, APP_ORIGIN to the HTTPS URL, MERCHANT_PASSWORD to a demo password, and set CAMPAIGN_STATE_FILE and BILLING_CONFIG_FILE to paths on the volume. Supply STRIPE_SECRET_KEY and GEMINI_API_KEY through the host's secret settings. Set up the synthetic merchant using `node setup-billing.js` and seed the sandbox if needed with `node seed.js` from the hosted environment.

In the organizer sandbox, create a webhook endpoint at APP_ORIGIN + /api/stripe/webhook for checkout.session.completed and checkout.session.async_payment_succeeded. Put the endpoint's signing secret in STRIPE_WEBHOOK_SECRET in the host's settings and restart. Verify the judge URL asks for merchant sign-in (username merchant), then use a synthetic Checkout and confirm the paid conversion and Stripe invoice preview. Share the demo password privately.
