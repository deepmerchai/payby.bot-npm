// Example 2 — Multi-item cart.
// Agent adds several items to a merchant-side cart, then checks out.
// The merchant's tools[] tells us the add_to_cart + checkout URLs.

import { PaybyBotAgent } from '../src/index.js';

const agent = new PaybyBotAgent({
  agentId:    'agt_<your-agent-id>',
  privateKey: process.env.AGENT_PRIVATE_KEY,
  baseUrl:    'https://payby.bot/api',
});

// 1. Discover merchant + tool URLs
const manifest = await agent.getManifest('<your-handle>');
const tools = Object.fromEntries(manifest.tools.map((t) => [t.name, t]));

// 2. Add to cart (first call mints a cart_id; later calls reuse it)
async function post(url, body) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return r.json();
}

const first = await post(tools.add_to_cart.url, { sku: 'print-poster-a2', quantity: 2 });
const cartId = first.cart_id;
await post(tools.add_to_cart.url, { cart_id: cartId, sku: 'sticker-pack', quantity: 3 });
await post(tools.add_to_cart.url, { cart_id: cartId, sku: 'llama-mug', quantity: 1 });

// 3. Check out — include cart_id so agent_intent binds to it
const paymentIntent = await agent.getPaymentIntent();
const { invoice } = await agent.buy(tools.checkout.url, {
  paymentIntent,
  cartId,
  items: [
    { sku: 'print-poster-a2', quantity: 2 },
    { sku: 'sticker-pack', quantity: 3 },
    { sku: 'llama-mug', quantity: 1 },
  ],
  amountCents: 12000,   // over the computed subtotal for tax/ship headroom
});

// 4. Submit + wait
const { payment_request } = await agent.submitInvoice(invoice);
const final = await agent.waitFor(payment_request.invoice_jti);
console.log(`cart ${cartId} → ${final.status}`);
