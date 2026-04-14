// Example 4 — Sign the user up for a recurring subscription.
// Calls the merchant's /subscription-checkout which mints an invoice with a
// `subscription: { kind: "recurring", interval, amount_cents, sku }` block.
// User approval today creates a Stripe subscription that renews on schedule.

import { PaybyBotAgent } from '../src/index.js';

const agent = new PaybyBotAgent({
  agentId:    'agt_<your-agent-id>',
  privateKey: process.env.AGENT_PRIVATE_KEY,
  baseUrl:    'https://payby.bot/api',
});

await agent.getPublicKeyId();   // cache kid
const paymentIntent = await agent.getPaymentIntent();
const pi = agent.decode(paymentIntent).claims;

const agentIntent = agent.signAgentIntent({
  paymentIntent,
  merchantId: pi.aud,
  items:       [{ sku: 'subscription-box', quantity: 1 }],
  amountCents: 5500,              // cover first-period charge + tax headroom
});

// Hit the merchant's subscription-checkout directly
const res = await fetch('https://payby.bot/test/shop/<handle>/subscription-checkout', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    kind: 'recurring',
    sku:  'subscription-box',
    agent_intent:   agentIntent,
    payment_intent: paymentIntent,
  }),
});
const { invoice } = await res.json();

// Same submit path as a regular invoice — detects the subscription block
const { payment_request } = await agent.submitInvoice(invoice);
const final = await agent.waitFor(payment_request.invoice_jti);

if (final.status === 'approved') {
  console.log('subscribed. first period charged, renewal on cycle.');
} else {
  console.log('user', final.status, 'the subscription');
}
