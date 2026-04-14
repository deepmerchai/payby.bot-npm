// Example 3 — Check spending headroom before proposing a purchase.
// If the cart total would exceed the agent's per-tx or remaining monthly
// cap, skip the checkout roundtrip entirely.

import { PaybyBotAgent } from '../src/index.js';

const agent = new PaybyBotAgent({
  agentId:    'agt_<your-agent-id>',
  privateKey: process.env.AGENT_PRIVATE_KEY,
  baseUrl:    'https://payby.bot/api',
});

const paymentIntent = await agent.getPaymentIntent();
const { limits, shipping } = agent.decode(paymentIntent).claims;

console.log('this agent can spend:', {
  per_tx:           `$${(limits.per_tx_cents / 100).toFixed(2)}`,
  monthly:          `$${(limits.monthly_cents / 100).toFixed(2)}`,
  spent_this_month: `$${(limits.spent_this_month_cents / 100).toFixed(2)}`,
  remaining:        `$${(limits.remaining_monthly_cents / 100).toFixed(2)}`,
});
console.log('ship-to:', shipping);

const desiredCents = 25000;   // $250 purchase
if (desiredCents > limits.per_tx_cents) {
  console.error(`too big: per-tx limit is $${limits.per_tx_cents / 100}`);
  process.exit(1);
}
if (desiredCents > limits.remaining_monthly_cents) {
  console.error(`not enough monthly budget left: $${limits.remaining_monthly_cents / 100}`);
  process.exit(1);
}
console.log('ok, purchase is within bounds → proceed to buy()');
