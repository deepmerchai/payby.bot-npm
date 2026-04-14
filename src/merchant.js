// Merchant SDK. Verifies inbound agent tokens + platform payment_intent,
// mints merchant-signed invoices, calls back to payby.bot for charges.
//
// Usage:
//   const merchant = new PaybyBotMerchant({
//     handle: '<your-handle>',
//     merchantId: 'mch_…',
//     publicKeyId: 'pk_…',
//     privateKey: '<PEM or base64 PKCS8 DER>',
//     apiKey: 'pbb_…',     // for /authorization/charge, /confirm-delivery
//   });
//
//   // in your /checkout handler:
//   const result = await merchant.verifyCheckout(req.body);   // throws on bad tokens
//   const invoice = merchant.signInvoice({ ... });            // mint signed invoice
//   res.json({ invoice });

import crypto from 'node:crypto';
import { request } from './client.js';
import { signJwt, verifyJwt, decodeJwt } from './jwt.js';

const PLATFORM_PUBKEY_ID = 'paybybot-public-key';
const PLATFORM_CACHE = { at: 0, key: null };
const PLATFORM_TTL_MS = 5 * 60 * 1000;

async function getPlatformKey(baseUrl) {
  if (PLATFORM_CACHE.key && (Date.now() - PLATFORM_CACHE.at) < PLATFORM_TTL_MS) {
    return PLATFORM_CACHE.key;
  }
  const r = await request(baseUrl, `/pkey/${PLATFORM_PUBKEY_ID}`);
  PLATFORM_CACHE.key = r;
  PLATFORM_CACHE.at = Date.now();
  return r;
}

export class PaybyBotMerchant {
  constructor({ handle, merchantId, publicKeyId, privateKey, algorithm = 'ES384', apiKey, baseUrl } = {}) {
    if (!handle) throw new Error('handle required');
    if (!privateKey) throw new Error('privateKey required');
    if (!publicKeyId) throw new Error('publicKeyId required');
    this.handle = handle;
    this.merchantId = merchantId;
    this.publicKeyId = publicKeyId;
    this.privateKey = privateKey;
    this.algorithm = algorithm;
    this.apiKey = apiKey;
    this.baseUrl = baseUrl;
  }

  /**
   * Verify an incoming /checkout body and return the decoded claims you need.
   * Throws on any failure (bad sig, wrong agent, cap exceeded, etc.) with
   * structured error codes matching what payby.bot's testshop returns.
   *
   *   const { agentId, paymentIntent, agentIntent, shipping, limits } =
   *     await merchant.verifyCheckout({ agent_intent, payment_intent, cart_id });
   */
  async verifyCheckout({ agent_intent, payment_intent, cart_id, orderTotalCents } = {}) {
    if (!agent_intent) throw codeErr(401, 'agent_intent_required');
    if (!payment_intent) throw codeErr(401, 'payment_intent_required');

    // --- 1. Platform payment_intent ---
    const platform = await getPlatformKey(this.baseUrl);
    const piHdr = decodeJwt(payment_intent).header;
    if (piHdr.kid !== platform.public_key_id) {
      throw codeErr(400, 'payment_intent_unknown_kid');
    }
    let pi;
    try {
      pi = verifyJwt(payment_intent, { publicKey: platform.public_key, expectedAlg: platform.algorithm }).claims;
    } catch (e) { throw codeErr(401, 'payment_intent_verify_failed', e.message); }
    if (pi.iss !== 'payby.bot' || pi.kind !== 'payment_intent') {
      throw codeErr(400, 'payment_intent_wrong_kind');
    }
    const agentId = pi.aud;

    // --- 2. Fetch agent pubkey, verify agent_intent ---
    const agentPk = await request(this.baseUrl, `/pkey/${agentId}`);
    let ai;
    try {
      ai = verifyJwt(agent_intent, { publicKey: agentPk.public_key, expectedAlg: agentPk.algorithm }).claims;
    } catch (e) { throw codeErr(401, 'agent_intent_verify_failed', e.message); }
    if (ai.agent_id !== agentId) throw codeErr(401, 'agent_intent_agent_mismatch');

    // --- 3. Bindings ---
    if (!pi.payment_id || !ai.payment_id || pi.payment_id !== ai.payment_id) {
      throw codeErr(401, 'payment_intent_id_mismatch');
    }
    if (cart_id && ai.cart_id && ai.cart_id !== cart_id) {
      throw codeErr(401, 'agent_intent_cart_id_mismatch');
    }

    // --- 4. Limits vs. order total, if caller provided it ---
    if (typeof orderTotalCents === 'number') {
      const { per_tx_cents, remaining_monthly_cents } = pi.limits || {};
      if (per_tx_cents != null && orderTotalCents > per_tx_cents) {
        throw codeErr(402, 'exceeds_agent_per_tx_limit', null, { limit_cents: per_tx_cents, order_total_cents: orderTotalCents });
      }
      if (remaining_monthly_cents != null && orderTotalCents > remaining_monthly_cents) {
        throw codeErr(402, 'exceeds_agent_monthly_limit', null, { remaining_cents: remaining_monthly_cents, order_total_cents: orderTotalCents });
      }
      if (typeof ai.amount_cents === 'number' && ai.amount_cents < orderTotalCents) {
        throw codeErr(400, 'agent_intent_amount_too_low', null, { intent_amount_cents: ai.amount_cents, order_total_cents: orderTotalCents });
      }
    }

    return {
      agentId,
      agentIntent: ai,
      paymentIntent: pi,
      shipping: pi.shipping,
      limits: pi.limits,
      paymentId: pi.payment_id,
    };
  }

  /**
   * Mint a merchant-signed invoice JWT. Pass the fields you want embedded —
   * we add sensible defaults (timestamps, handle, exp). Optionally include
   * a `subscription` block for subscriptions/authorizations.
   *
   *   const invoice = merchant.signInvoice({
   *     order_id: 'ord_…',
   *     agent: { id: agentId, payment_id: pi.payment_id },
   *     amount_cents, subtotal_cents, tax_cents, shipping_cents, currency,
   *     description, statement_note, lines, shipping, meta, ttlSec: 600,
   *   });
   */
  signInvoice(fields) {
    const now = Math.floor(Date.now() / 1000);
    const ttlSec = fields.ttlSec || fields.ttl_seconds || 600;
    const invoice_id = fields.invoice_id || ('inv_' + crypto.randomBytes(10).toString('hex'));
    const claims = {
      invoice_id,
      order_id: fields.order_id,
      cart_id: fields.cart_id || null,
      merchant: { handle: this.handle, ...(fields.merchant || {}) },
      agent: fields.agent,
      ...(fields.subtotal_cents != null ? { subtotal_cents: fields.subtotal_cents } : {}),
      ...(fields.tax_cents != null ? { tax_cents: fields.tax_cents } : {}),
      ...(fields.shipping_cents != null ? { shipping_cents: fields.shipping_cents } : {}),
      ...(fields.amount_cents != null ? { amount_cents: fields.amount_cents } : {}),
      currency: fields.currency || 'usd',
      description: fields.description,
      ...(fields.statement_note ? { statement_note: fields.statement_note } : {}),
      lines: fields.lines || [],
      ...(fields.shipping ? { shipping: fields.shipping } : {}),
      ...(fields.meta ? { meta: fields.meta } : {}),
      ...(fields.subscription ? { subscription: fields.subscription } : {}),
      issued_at: new Date(now * 1000).toISOString(),
      expires_at: new Date((now + ttlSec) * 1000).toISOString(),
      ttl_seconds: ttlSec,
      exp: now + ttlSec,
    };
    // Strip undefined top-level so the JSON is tidy.
    for (const k of Object.keys(claims)) if (claims[k] === undefined) delete claims[k];
    return signJwt(claims, { privateKey: this.privateKey, alg: this.algorithm, kid: this.publicKeyId });
  }

  // ---- Callbacks to payby.bot (API key required) ----

  async authorizationCharge({ subscription_permission_id, amount, currency = 'usd', description, lines, jti } = {}) {
    if (!this.apiKey) throw new Error('apiKey required for authorizationCharge');
    return request(this.baseUrl, '/authorization/charge', {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.apiKey}` },
      body: { subscription_permission_id, amount, currency, description, lines, jti: jti || ('chg_' + crypto.randomBytes(6).toString('hex')) },
    });
  }

  async confirmDelivery({ transaction_id, proof, fulfillment } = {}) {
    if (!this.apiKey) throw new Error('apiKey required for confirmDelivery');
    return request(this.baseUrl, '/confirm-delivery', {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.apiKey}` },
      body: { transaction_id, proof, fulfillment },
    });
  }
}

function codeErr(status, code, message, extra = {}) {
  const err = new Error(message || code);
  err.status = status;
  err.code = code;
  Object.assign(err, extra);
  return err;
}

export default PaybyBotMerchant;
