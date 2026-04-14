# paybybot

Official SDK for [payby.bot](https://payby.bot). Agent + merchant helpers for
the invoice-JWT protocol, with signature verification, platform-key caching,
and webhook tooling. **Zero runtime dependencies** (uses built-in `crypto` +
`fetch`).

```bash
npm install paybybot
```

## Agent — buy something

```js
import { PaybyBotAgent } from 'paybybot';

const agent = new PaybyBotAgent({
  agentId:    'agt_…',                  // your agent public id
  privateKey: process.env.AGENT_KEY,    // base64 PKCS8 DER or PEM
});

// 1. Find a merchant
const manifest = await agent.getManifest('<your-handle>');

// 2. Grab platform-signed payment_intent (user shipping + spending limits)
const paymentIntent = await agent.getPaymentIntent();

// 3. Buy — handles signing + POSTing to the merchant's /checkout
const { invoice } = await agent.buy(
  manifest.tools.find(t => t.name === 'checkout').url,
  {
    paymentIntent,
    items: [{ sku: 'print-poster-a2', quantity: 2 }],
    amountCents: 10000,   // include headroom for tax + shipping
  },
);

// 4. Submit the signed invoice for user PIN approval
const { payment_request } = await agent.submitInvoice(invoice);

// 5. Poll until the user approves, denies, or it expires
const { status, transaction } = await agent.waitFor(payment_request.invoice_jti);
```

## Merchant — accept payments

```js
import { PaybyBotMerchant } from 'paybybot';

const merchant = new PaybyBotMerchant({
  handle:      '<your-handle>',
  merchantId:  'mch_…',
  publicKeyId: 'pk_…',           // from /merchant/me
  privateKey:  process.env.PRIV, // base64 PKCS8 DER or PEM
  apiKey:      process.env.PBB,  // for /authorization/charge + /confirm-delivery
});

// Inside your /checkout handler
app.post('/checkout', async (req, res) => {
  const { agentId, paymentId, shipping } = await merchant.verifyCheckout({
    agent_intent:   req.body.agent_intent,
    payment_intent: req.body.payment_intent,
    cart_id:        req.body.cart_id,
    orderTotalCents: 6400,  // lets SDK enforce caps + agent_intent amount
  });

  const invoice = merchant.signInvoice({
    order_id: 'ord_…',
    agent: { id: agentId, payment_id: paymentId },
    amount_cents: 6400,
    subtotal_cents: 6400, tax_cents: 0, shipping_cents: 0,
    currency: 'usd',
    description: 'Your order',
    lines: [{ sku:'poster-a2', name:'A2 Art Print', quantity:2,
              unit_price_cents:3200, subtotal_cents:6400, item_type:'physical' }],
    shipping,
    ttlSec: 600,
  });

  res.json({ invoice });
});
```

## Webhook — receive events

```js
import { verifyWebhook, mockFulfillment } from 'paybybot';

app.post('/hooks/payby', async (req, res) => {
  try {
    const { claims, eventKind } = await verifyWebhook(req.rawBody, req.headers, {
      webhookSecret: process.env.PAYBY_WEBHOOK_SECRET,
    });

    if (eventKind === 'payment.approved') {
      // Write lines[] to your fulfillment system, then respond with tracking:
      return res.json({
        fulfillment: [
          { line_id: claims.lines[0].line_id, tracking_number: '1Z…', tracking_provider: 'UPS' },
        ],
      });
    }

    if (eventKind === 'authorization.approved') {
      // User just authorized you to pull funds. You can now call:
      //   merchant.authorizationCharge({ subscription_permission_id, amount, ... })
    }

    res.json({ ok: true });
  } catch (e) {
    res.status(401).json({ error: e.message });
  }
});
```

`verifyWebhook` checks the ES384 signature against `/pkey/paybybot-public-key`
AND (if you pass `webhookSecret`) the `X-Payby-Hmac-SHA256` header.

## Authorization charges

```js
await merchant.authorizationCharge({
  subscription_permission_id: 15,
  amount: 1800,
  description: 'Ceramic Llama Mug',
  lines: [{ sku:'llama-mug', name:'Ceramic Llama Mug', quantity:1,
            unit_price_cents:1800, subtotal_cents:1800, item_type:'physical' }],
});
```

Caps are enforced server-side — the SDK just surfaces the error codes
(`exceeds_per_tx_cap`, `exceeds_monthly_cap`).

## Confirm delivery (async fulfillment)

```js
await merchant.confirmDelivery({
  transaction_id: 42,
  fulfillment: [
    { line_id: 12, tracking_number: '1Z…', tracking_provider: 'UPS', delivery_status: 'shipped' },
  ],
});
```

## Low-level JWT helpers

If you want to sign / verify arbitrary tokens yourself:

```js
import { signJwt, verifyJwt, decodeJwt } from 'paybybot';

const token = signJwt({ hello: 'world' }, { privateKey, alg: 'ES384', kid: 'pk_…' });
const { claims } = verifyJwt(token, { publicKey, expectedAlg: 'ES384' });
```

## Environments

Default base URL is `https://payby.bot/api`. Override with `baseUrl:` on any
class, or use the test host directly:

```js
new PaybyBotAgent({ agentId, privateKey, baseUrl: 'https://payby.bot/api' });
```

## Full reference

- `new PaybyBotAgent({ agentId, privateKey, algorithm?, baseUrl? })`
  - `getPublicKeyId()` — fetch + cache your kid
  - `getPaymentIntent({ ttlSec? })` → platform-signed JWT string
  - `signAgentIntent({ paymentIntent, merchantId, items, amountCents, currency?, cartId?, shipping?, ttlSec?, extra? })` → JWT
  - `buy(checkoutUrl, { paymentIntent, items, amountCents, cartId?, extra? })` → merchant response
  - `submitInvoice(invoiceJwt)` → `{ payment_request }`
  - `getStatus(invoiceId)` → `{ status, transaction, … }`
  - `waitFor(invoiceId, { intervalMs?, timeoutMs? })` → final status
  - `getManifest(handleOrId)` → full `payby.json`
  - `decode(token)` → `{ header, claims, signature }`

- `new PaybyBotMerchant({ handle, merchantId, publicKeyId, privateKey, algorithm?, apiKey?, baseUrl? })`
  - `verifyCheckout({ agent_intent, payment_intent, cart_id?, orderTotalCents? })` → `{ agentId, paymentIntent, agentIntent, shipping, limits, paymentId }`
  - `signInvoice({ ... })` → JWT string
  - `authorizationCharge({ subscription_permission_id, amount, currency?, description?, lines?, jti? })`
  - `confirmDelivery({ transaction_id, proof?, fulfillment? })`

- `verifyWebhook(rawBody, headers, { webhookSecret?, baseUrl?, preferHmac? })` → `{ header, claims, eventKind, eventId }`
- `mockFulfillment(claims)` → `{ fulfillment: [...] }` (for tests)

## License

MIT.
