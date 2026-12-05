import { createServer } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { CampaignStore, campaignService } from './campaign.js';
import { AppError, generateOffer, stripeClient, verifyWebhook } from './integrations.js';

const env = process.env;
const port = Number(env.PORT || 3000);
const host = env.HOST || '127.0.0.1';
const origin = new URL(env.APP_ORIGIN || `http://localhost:${port}`).origin;
if (!['127.0.0.1', '::1', 'localhost'].includes(host) && !env.MERCHANT_PASSWORD) {
  throw new Error('Set MERCHANT_PASSWORD before exposing the merchant dashboard.');
}
const service = campaignService(
  new CampaignStore(env.CAMPAIGN_STATE_FILE || '.campaign-state.json'),
  stripeClient(env.STRIPE_SECRET_KEY),
  goal => generateOffer(goal, env.GEMINI_API_KEY),
  origin
);

const digest = value => createHash('sha256').update(value).digest();
const expectedAuth = env.MERCHANT_PASSWORD &&
  digest('Basic ' + Buffer.from('merchant:' + env.MERCHANT_PASSWORD).toString('base64'));

async function readBody(request, maxBytes) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBytes) throw new AppError(413, 'Request body is too large.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function json(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
}

const files = new Map([
  ['/', ['index.html', 'text/html']],
  ['/app.js', ['app.js', 'text/javascript']],
  ['/style.css', ['style.css', 'text/css']]
]);

createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'");
  try {
    const path = new URL(req.url, origin).pathname;
    if (path === '/api/stripe/webhook' && req.method === 'POST') {
      const raw = await readBody(req, 1024 * 1024);
      await service.webhook(verifyWebhook(raw, req.headers['stripe-signature'], env.STRIPE_WEBHOOK_SECRET));
      return json(res, 200, { received: true });
    }
    if (expectedAuth && !timingSafeEqual(expectedAuth, digest(req.headers.authorization || ''))) {
      res.setHeader('WWW-Authenticate', 'Basic realm="CampaignOS"');
      return json(res, 401, { error: 'Merchant sign-in required.' });
    }
    if (req.method === 'GET' && files.has(path)) {
      const [file, type] = files.get(path);
      const body = await readFile(new URL('./public/' + file, import.meta.url));
      res.writeHead(200, { 'Content-Type': type + '; charset=utf-8' });
      return res.end(body);
    }
    if (path === '/api/campaign' && req.method === 'GET') return json(res, 200, await service.read());
    if (req.method === 'POST' && ['/api/campaign', '/api/campaign/approve', '/api/campaign/checkout', '/api/campaign/offers'].includes(path)) {
      if ((req.headers.origin && req.headers.origin !== origin &&
           !(!expectedAuth && req.headers.origin === `http://127.0.0.1:${port}`)) ||
          req.headers['content-type']?.split(';')[0] !== 'application/json') {
        throw new AppError(403, 'Send a same-origin JSON request.');
      }
      const raw = await readBody(req, 8192);
      let data;
      try { data = JSON.parse(raw); } catch { throw new AppError(400, 'Invalid JSON body.'); }
      if (path === '/api/campaign') return json(res, 200, await service.draft(data?.goal, data?.discounts));
      if (path === '/api/campaign/offers') return json(res, 200, await service.updateOffers(data?.discounts));
      if (path === '/api/campaign/approve') return json(res, 200, await service.approve());
      return json(res, 200, await service.checkout(data?.customerId));
    }
    return json(res, 404, { error: 'Route not found.' });
  } catch (error) {
    if (!(error instanceof AppError)) console.error('Request failed:', error.name);
    return json(res, error.status || 500, { error: error instanceof AppError ? error.message : 'Server request failed.' });
  }
}).listen(port, host, () => console.log(`CampaignOS listening on ${origin}`));
