// Example 1 — One-shot purchase.
// Agent buys a single service (digital or physical) with no cart.
// Minimal shape; good starter template.

import { PaybyBotAgent } from '../src/index.js';

const agent = new PaybyBotAgent({
  agentId:    'agt_<your-agent-id>',
  privateKey: process.env.AGENT_PRIVATE_KEY,
  baseUrl:    'https://payby.bot/api',
});

// 1. Fetch a fresh platform-signed payment_intent (user shipping + limits)
const paymentIntent = await agent.getPaymentIntent();

// 2. Point at any payby.bot merchant's /checkout URL (from their manifest)
const { invoice } = await agent.buy('https://payby.bot/test/shop/<handle>/checkout', {
  paymentIntent,
  items: [{ sku: 'print-poster-a2', quantity: 1 }],
  amountCents: 4000,   // include ~20% headroom for tax + shipping
});

// 3. Submit + wait
const { payment_request } = await agent.submitInvoice(invoice);
const final = await agent.waitFor(payment_request.invoice_jti);

console.log(final.status);   // approved | denied | expired
console.log(final.transaction?.stripe_payment_intent_id);
