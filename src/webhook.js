// Webhook verification helpers. Two modes — either works on its own:
//   1. Asymmetric JWT verify against /pkey/paybybot-public-key
//   2. HMAC-SHA256 verify with your webhook_secret
//
// Typical usage inside a POST handler:
//   const event = await verifyWebhook(req.rawBody, req.headers, { webhookSecret });
//   // event.claims has kind, event_id, transaction_id, invoice_id, lines, …
//   if (event.claims.kind === 'payment.approved') {
//     return { fulfillment: [...] };
//   }

import crypto from 'node:crypto';
import { request } from './client.js';
import { verifyJwt, decodeJwt } from './jwt.js';

const PLATFORM_CACHE = { at: 0, key: null };
const PLATFORM_TTL_MS = 5 * 60 * 1000;

async function getPlatformKey(baseUrl) {
  if (PLATFORM_CACHE.key && (Date.now() - PLATFORM_CACHE.at) < PLATFORM_TTL_MS) return PLATFORM_CACHE.key;
  const r = await request(baseUrl, '/pkey/paybybot-public-key');
  PLATFORM_CACHE.key = r;
  PLATFORM_CACHE.at = Date.now();
  return r;
}

function timingEq(a, b) {
  const A = Buffer.from(a, 'utf8');
  const B = Buffer.from(b, 'utf8');
  if (A.length !== B.length) return false;
  return crypto.timingSafeEqual(A, B);
}

/**
 * Verify a webhook. Returns `{ header, claims, eventKind }` on success.
 * Throws on bad signature / mismatched kid / bad HMAC.
 */
export async function verifyWebhook(rawBody, headers = {}, { webhookSecret, baseUrl, preferHmac = false } = {}) {
  const hdrs = Object.fromEntries(
    Object.entries(headers).map(([k, v]) => [String(k).toLowerCase(), v]),
  );

  // --- HMAC fast-path ---
  if (preferHmac && webhookSecret && hdrs['x-payby-hmac-sha256']) {
    const expected = crypto.createHmac('sha256', webhookSecret).update(rawBody).digest('hex');
    if (!timingEq(expected, hdrs['x-payby-hmac-sha256'])) throw new Error('hmac_mismatch');
  }

  // Body: { event: "<jwt>" }
  const body = typeof rawBody === 'string' ? JSON.parse(rawBody) : rawBody;
  const token = body?.event;
  if (!token) throw new Error('no_event_jwt');

  // --- Asymmetric verify against platform pubkey ---
  const platform = await getPlatformKey(baseUrl);
  const { header } = decodeJwt(token);
  if (header.kid !== platform.public_key_id) throw new Error('unknown_kid');
  const { claims } = verifyJwt(token, { publicKey: platform.public_key, expectedAlg: platform.algorithm });
  if (claims.iss !== 'payby.bot') throw new Error('bad_issuer');

  // Secondary HMAC check if secret provided but we didn't prefer it.
  if (!preferHmac && webhookSecret && hdrs['x-payby-hmac-sha256']) {
    const expected = crypto.createHmac('sha256', webhookSecret).update(rawBody).digest('hex');
    if (!timingEq(expected, hdrs['x-payby-hmac-sha256'])) throw new Error('hmac_mismatch');
  }

  return { header, claims, eventKind: claims.kind, eventId: claims.event_id };
}

/**
 * Build a mock payment.approved fulfillment response: one tracking number or
 * api_key per line, matched on line_id. Handy for tests or stub receivers.
 */
export function mockFulfillment(claims) {
  const rand = () => crypto.randomBytes(4).toString('hex').toUpperCase();
  return {
    fulfillment: (claims.lines || []).map((l) => {
      if (l.item_type === 'service' || l.item_type === 'digital') {
        return { line_id: l.line_id, sku: l.sku, api_key: 'svc_' + crypto.randomBytes(16).toString('hex'), delivery_status: 'delivered' };
      }
      return { line_id: l.line_id, sku: l.sku, tracking_number: '1Z' + rand() + rand() + rand(), tracking_provider: 'UPS', delivery_status: 'shipped' };
    }),
  };
}
