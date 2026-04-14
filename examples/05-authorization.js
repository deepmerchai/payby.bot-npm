// Example 5 — Set up an "authorized" spending cap (no charge today).
// Use case: user OKs a merchant to charge up to $X/tx, $Y/mo on demand.
// No Stripe subscription — merchant calls /authorization/charge when needed.

import { PaybyBotAgent } from '../src/index.js';

const agent = new PaybyBotAgent({
  agentId:    'agt_<your-agent-id>',
  privateKey: process.env.AGENT_PRIVATE_KEY,
  baseUrl:    'https://payby.bot/api',
});

await agent.getPublicKeyId();
const paymentIntent = await agent.getPaymentIntent();
const pi = agent.decode(paymentIntent).claims;

// Authorizations can't exceed the agent's own limits. Request half of each.
const maxPerTx   = Math.floor(pi.limits.per_tx_cents / 2);
const maxMonthly = Math.floor(pi.limits.monthly_cents / 2);

const agentIntent = agent.signAgentIntent({
  paymentIntent,
  merchantId:  pi.aud,
  // No amount_cents needed for auth-only, but harmless to include
  items:       [{ sku: 'authorization', quantity: 1 }],
  amountCents: maxPerTx,
});

const res = await fetch('https://payby.bot/test/shop/<handle>/subscription-checkout', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    kind: 'authorized',
    max_per_tx_cents:  maxPerTx,
    max_monthly_cents: maxMonthly,
    description:       'On-demand art purchases, agent-capped',
    agent_intent:   agentIntent,
    payment_intent: paymentIntent,
  }),
});
const { invoice, subscription_id } = await res.json();

const { payment_request } = await agent.submitInvoice(invoice);
const final = await agent.waitFor(payment_request.invoice_jti);

if (final.status === 'approved') {
  console.log(`authorization ${subscription_id} active.`);
  console.log(`merchant can charge up to $${maxPerTx / 100}/tx, $${maxMonthly / 100}/mo`);
  // The merchant receives a `authorization.approved` webhook and may start
  // calling /authorization/charge immediately.
}
