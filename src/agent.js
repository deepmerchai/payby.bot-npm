// Agent SDK. One class that holds your credentials and signs/makes every
// request for you. Zero config after `new PaybyBotAgent({ agentId, privateKey })`.
//
// Usage:
//   const agent = new PaybyBotAgent({
//     agentId: 'agt_…',
//     privateKey: '<base64 PKCS8 DER or PEM>',  // returned once at /me/agents create
//   });
//   const pi = await agent.getPaymentIntent();                  // → payment_intent JWT
//   const intent = agent.signAgentIntent({ ... });              // → agent_intent JWT
//   const result = await agent.submitInvoice(invoiceJwt);       // → payment_request row
//   const status = await agent.pollStatus(invoice_id);          // → status + transaction

import crypto from 'node:crypto';
import { request } from './client.js';
import { signJwt, decodeJwt } from './jwt.js';

export class PaybyBotAgent {
  constructor({ agentId, privateKey, algorithm = 'ES384', baseUrl } = {}) {
    if (!agentId) throw new Error('agentId required');
    if (!privateKey) throw new Error('privateKey required');
    this.agentId = agentId;
    this.privateKey = privateKey;
    this.algorithm = algorithm;
    this.baseUrl = baseUrl;
    this._pubkeyCache = null;
  }

  // Fetch & cache our own public_key_id (used as JWT kid on every sign).
  async getPublicKeyId() {
    if (this._pubkeyCache) return this._pubkeyCache;
    const r = await request(this.baseUrl, `/pkey/${this.agentId}`);
    this._pubkeyCache = r.public_key_id;
    return this._pubkeyCache;
  }

  // Low-level: sign an arbitrary JWT with the agent's key + kid.
  async _sign(claims) {
    const kid = await this.getPublicKeyId();
    return signJwt(claims, { privateKey: this.privateKey, alg: this.algorithm, kid });
  }

  // ---- High-level flows ----

  /**
   * Fetch a fresh platform-signed payment_intent. Returns the raw JWT string.
   * Decode claims with `agent.decode(token)` to inspect limits + shipping.
   */
  async getPaymentIntent({ ttlSec = 120 } = {}) {
    const agentAuth = await this._sign({
      agent_id: this.agentId,
      action: 'read_payment_intent',
      exp: Math.floor(Date.now() / 1000) + ttlSec,
    });
    const res = await request(this.baseUrl, '/agent/me/payment-intent', {
      method: 'POST',
      body: { agent_auth: agentAuth },
    });
    // Endpoint returns a raw JWT with Content-Type: application/jwt.
    // Our client parses JSON successfully (it's a quoted string) or returns
    // the raw text. Unwrap both cases.
    return typeof res === 'string' ? res : (res?.raw || res);
  }

  /**
   * Sign an agent_intent JWT bound to a payment_intent.
   * `fields` typically carries: items, amount_cents, currency, cart_id, shipping.
   */
  signAgentIntent({ paymentIntent, merchantId, items, amountCents, currency = 'usd', cartId, shipping, ttlSec = 120, extra = {} } = {}) {
    const pi = typeof paymentIntent === 'string' ? decodeJwt(paymentIntent).claims : paymentIntent;
    const now = Math.floor(Date.now() / 1000);
    const claims = {
      intent_id: 'intent_' + crypto.randomBytes(8).toString('hex'),
      agent_id: this.agentId,
      merchant_id: merchantId || pi?.aud,
      payment_id: pi?.payment_id,
      items,
      amount_cents: amountCents,
      currency,
      ...(cartId ? { cart_id: cartId } : {}),
      ...(shipping ? { shipping } : pi?.shipping ? { shipping: pi.shipping } : {}),
      issued_at: new Date(now * 1000).toISOString(),
      expires_at: new Date((now + ttlSec) * 1000).toISOString(),
      exp: now + ttlSec,
      ...extra,
    };
    // Synchronous sign — kid must be pre-fetched or supplied.
    if (!this._pubkeyCache) throw new Error('call `await agent.getPublicKeyId()` once before signAgentIntent');
    return signJwt(claims, { privateKey: this.privateKey, alg: this.algorithm, kid: this._pubkeyCache });
  }

  /**
   * Submit a merchant-signed invoice to payby.bot. Creates a payment_request
   * the user approves with PIN.
   */
  async submitInvoice(invoiceJwt) {
    const invoiceClaims = decodeJwt(invoiceJwt).claims;
    const agentAuth = await this._sign({
      agent_id: this.agentId,
      invoice_id: invoiceClaims.invoice_id,
      action: 'submit_invoice',
      exp: Math.floor(Date.now() / 1000) + 120,
    });
    return request(this.baseUrl, '/invoices/submit', {
      method: 'POST',
      body: { invoice: invoiceJwt, agent_auth: agentAuth },
    });
  }

  /**
   * Poll an invoice's current status.
   * Returns `{ status, transaction, … }`.
   */
  async getStatus(invoiceId) {
    const agentAuth = await this._sign({
      agent_id: this.agentId,
      invoice_id: invoiceId,
      action: 'read_status',
      exp: Math.floor(Date.now() / 1000) + 120,
    });
    return request(this.baseUrl, '/invoices/status', {
      method: 'POST',
      body: { invoice_id: invoiceId, agent_auth: agentAuth },
    });
  }

  /**
   * Poll until status is terminal. Returns the last status response.
   */
  async waitFor(invoiceId, { intervalMs = 2000, timeoutMs = 5 * 60 * 1000 } = {}) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const r = await this.getStatus(invoiceId);
      if (['approved', 'denied', 'expired'].includes(r.status)) return r;
      await new Promise((r) => setTimeout(r, intervalMs));
    }
    throw new Error('poll_timeout');
  }

  // ---- Discovery + verification helpers ----

  /**
   * Fetch a merchant's manifest. Returns the full payby.json object.
   */
  async getManifest(handleOrId) {
    return request(this.baseUrl, `/m/${handleOrId}/payby.json`);
  }

  /**
   * Decode a JWT without verifying. Useful for pulling claims out of
   * payment_intent / invoice tokens you just received.
   */
  decode(token) { return decodeJwt(token); }

  /**
   * Convenience wrapper for the full buy flow against a merchant's
   * `/checkout` endpoint. Requires the merchant's checkout URL — grab it
   * from the manifest's tools[] or wherever.
   */
  async buy(checkoutUrl, { paymentIntent, items, amountCents, currency, cartId, extra = {} } = {}) {
    const pi = typeof paymentIntent === 'string' ? decodeJwt(paymentIntent).claims : paymentIntent;
    await this.getPublicKeyId();
    const agentIntent = this.signAgentIntent({
      paymentIntent, merchantId: pi.aud, items, amountCents, currency, cartId,
    });
    const res = await fetch(checkoutUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        cart_id: cartId,
        agent_intent: agentIntent,
        payment_intent: typeof paymentIntent === 'string' ? paymentIntent : undefined,
        ...extra,
      }),
    });
    if (!res.ok) {
      const text = await res.text();
      const err = new Error(`checkout_failed_${res.status}`);
      err.status = res.status; err.body = text;
      throw err;
    }
    return res.json();   // { invoice, order_id, … }
  }
}

export default PaybyBotAgent;
