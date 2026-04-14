// Merchant example: tiny Express app with /checkout + /webhook.
import express from 'express';
import { PaybyBotMerchant, verifyWebhook, mockFulfillment } from '../src/index.js';

const merchant = new PaybyBotMerchant({
  handle:      '<your-handle>',
  merchantId:  'mch_<your-merchant-id>',
  publicKeyId: 'pk_<your-public-key-id>',
  privateKey:  process.env.MERCHANT_PRIVATE_KEY,
  apiKey:      process.env.MERCHANT_API_KEY,
  baseUrl:     'https://payby.bot/api',
});

const app = express();
app.use(express.json({ limit: '1mb' }));
// Capture the raw body for webhook HMAC verification.
app.use(express.json({ verify: (req, _res, buf) => { req.rawBody = buf.toString('utf8'); } }));

// ---- Checkout endpoint ----
app.post('/checkout', async (req, res) => {
  const items = req.body.items || [];

  // In a real shop: look up the SKUs in your catalog and compute totals.
  const lines = items.map((it) => ({
    sku: it.sku, name: 'Demo product', quantity: it.quantity || 1,
    unit_price_cents: 3200, subtotal_cents: 3200 * (it.quantity || 1),
    item_type: 'physical',
  }));
  const subtotal = lines.reduce((s, l) => s + l.subtotal_cents, 0);
  const total = subtotal;

  try {
    const { agentId, paymentId, shipping } = await merchant.verifyCheckout({
      agent_intent: req.body.agent_intent,
      payment_intent: req.body.payment_intent,
      cart_id: req.body.cart_id,
      orderTotalCents: total,
    });

    const invoice = merchant.signInvoice({
      order_id: 'ord_' + Math.random().toString(36).slice(2, 10),
      cart_id: req.body.cart_id,
      agent: { id: agentId, payment_id: paymentId },
      subtotal_cents: subtotal,
      tax_cents: 0,
      shipping_cents: 0,
      amount_cents: total,
      currency: 'usd',
      description: 'Demo order',
      statement_note: 'DEMO SHOP',
      lines,
      shipping,
    });
    res.json({ ok: true, invoice });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.code || 'internal', message: err.message });
  }
});

// ---- Webhook receiver ----
app.post('/hooks/payby', async (req, res) => {
  try {
    const { claims, eventKind } = await verifyWebhook(req.rawBody, req.headers, {
      webhookSecret: process.env.PAYBY_WEBHOOK_SECRET,
    });
    console.log('verified event:', eventKind, claims.event_id);

    if (eventKind === 'payment.approved') {
      // Your real shipping logic — for demo, mock tracking numbers.
      return res.json(mockFulfillment(claims));
    }
    if (eventKind === 'authorization.approved') {
      // Merchant can now call /authorization/charge — do a $3 test charge:
      await merchant.authorizationCharge({
        subscription_permission_id: claims.subscription_permission_id,
        amount: 300, description: 'test charge',
        lines: [{ sku: 'test', name: 'Test charge', quantity: 1, unit_price_cents: 300, subtotal_cents: 300, item_type: 'service' }],
      });
    }
    res.json({ ok: true });
  } catch (err) {
    console.error('webhook verify failed:', err.message);
    res.status(401).json({ error: err.message });
  }
});

app.listen(3000, () => console.log('demo merchant on :3000'));
