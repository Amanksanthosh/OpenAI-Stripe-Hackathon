import { createHmac, timingSafeEqual } from 'node:crypto';

export class AppError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function stripeClient(key, request = fetch) {
  return async function stripe(path, { method = 'GET', fields, idempotencyKey } = {}) {
    if (!/^(sk|rk)_test_/.test(key ?? '')) {
      throw new AppError(503, 'Configure a Stripe test API key.');
    }
    const form = new URLSearchParams(fields);
    const headers = { Authorization: `Bearer ${key}` };
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
    if (method !== 'GET') headers['Content-Type'] = 'application/x-www-form-urlencoded';
    const response = await request(`https://api.stripe.com/v1${path}${method === 'GET' ? '?' + form : ''}`, {
      method, headers, body: method === 'GET' ? undefined : form, signal: AbortSignal.timeout(15000)
    });
    if (!response.ok) throw new AppError(502, `Stripe request failed (HTTP ${response.status}).`);
    return response.json();
  };
}

export async function* stripeList(stripe, path, filters = {}) {
  let cursor;
  do {
    const fields = { ...filters, limit: '100' };
    if (cursor) fields.starting_after = cursor;
    const page = await stripe(path, { fields });
    yield* page.data;
    cursor = page.has_more ? page.data.at(-1)?.id : undefined;
  } while (cursor);
}

export async function generateOffer(goal, key, request = fetch) {
  if (!key) throw new AppError(503, 'Configure GEMINI_API_KEY to generate a draft.');
  const response = await request(
    'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      signal: AbortSignal.timeout(20000),
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: 'Draft a win-back campaign from the merchant goal. Propose a discount from 1 to 20 percent for former monthly subscribers (discount) and for former annual subscribers (annualDiscount), and a short friendly opening that works for both. The server appends the offer terms. Do not put any price, discount, number, links, or promises in the opening.' }] },
        contents: [{ parts: [{ text: goal }] }],
        generationConfig: {
          responseMimeType: 'application/json',
          responseJsonSchema: {
            type: 'object',
            properties: { discount: { type: 'integer' }, annualDiscount: { type: 'integer' }, opening: { type: 'string' } },
            required: ['discount', 'annualDiscount', 'opening']
          }
        }
      })
    }
  );
  if (!response.ok) throw new AppError(502, `Gemini request failed (HTTP ${response.status}).`);
  const result = await response.json();
  try {
    const parts = result.candidates[0].content.parts;
    return JSON.parse(parts.filter(part => !part.thought).map(part => part.text).join(''));
  } catch {
    throw new AppError(502, 'Gemini did not return a usable draft. Try again.');
  }
}

export function verifyWebhook(raw, header, secret, now = Date.now()) {
  if (!/^whsec_/.test(secret ?? '')) throw new AppError(503, 'Configure the Stripe webhook signing secret.');
  const fields = (header ?? '').split(',').map(field => field.trim().split('='));
  const timestamp = fields.find(([name]) => name === 't')?.[1];
  if (!/^\d+$/.test(timestamp ?? '') || Math.abs(now / 1000 - Number(timestamp)) > 300) {
    throw new AppError(400, 'Invalid Stripe webhook timestamp.');
  }
  const expected = createHmac('sha256', secret).update(timestamp + '.').update(raw).digest();
  const valid = fields.some(([name, value]) => name === 'v1' && /^[a-f0-9]{64}$/i.test(value ?? '') &&
    timingSafeEqual(expected, Buffer.from(value, 'hex')));
  if (!valid) throw new AppError(400, 'Invalid Stripe webhook signature.');
  try {
    return JSON.parse(raw);
  } catch {
    throw new AppError(400, 'Invalid Stripe webhook body.');
  }
}
