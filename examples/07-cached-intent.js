// Example 7 — Reuse a payment_intent across many purchases.
// payment_intent is TTL 5 minutes. Within that window you can sign multiple
// agent_intents against the same payment_id (one per purchase). Past TTL,
// fetch a fresh one.

import { PaybyBotAgent } from '../src/index.js';

const agent = new PaybyBotAgent({
  agentId:    'agt_<your-agent-id>',
  privateKey: process.env.AGENT_PRIVATE_KEY,
  baseUrl:    'https://payby.bot/api',
});

let paymentIntent = await agent.getPaymentIntent();
let pi = agent.decode(paymentIntent).claims;

async function ensureFresh() {
  if (pi.exp - Math.floor(Date.now() / 1000) < 30) {
    paymentIntent = await agent.getPaymentIntent();
    pi = agent.decode(paymentIntent).claims;
    console.log('refreshed payment_intent', pi.payment_id);
  }
}

await agent.getPublicKeyId();

// Buy three things in a row, sharing the same payment_intent where valid.
for (const sku of ['print-poster-a2', 'sticker-pack', 'llama-mug']) {
  await ensureFresh();
  const { invoice } = await agent.buy('https://payby.bot/test/shop/<handle>/checkout', {
    paymentIntent,
    items:       [{ sku, quantity: 1 }],
    amountCents: 5000,
  });
  const { payment_request } = await agent.submitInvoice(invoice);
  console.log(`${sku} → payment_request`, payment_request.id);
}
