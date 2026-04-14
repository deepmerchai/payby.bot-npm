// Example 6 — Handle the common error codes cleanly.
// Every SDK method throws an Error with `.status` + `.code` + `.body` on
// non-2xx, matching the server's error codes exactly.

import { PaybyBotAgent } from '../src/index.js';

const agent = new PaybyBotAgent({
  agentId:    'agt_<your-agent-id>',
  privateKey: process.env.AGENT_PRIVATE_KEY,
  baseUrl:    'https://payby.bot/api',
});

try {
  const paymentIntent = await agent.getPaymentIntent();
  const { invoice } = await agent.buy('https://payby.bot/test/shop/<handle>/checkout', {
    paymentIntent,
    items:       [{ sku: 'commission-portrait', quantity: 1 }],
    amountCents: 250000,           // $2500 — over most agents' per-tx limit
  });
  await agent.submitInvoice(invoice);
} catch (err) {
  switch (err.code) {
    case 'exceeds_agent_per_tx_limit':
      console.error(`over per-tx cap: $${err.body.limit_cents / 100}`);
      break;
    case 'exceeds_agent_monthly_limit':
      console.error(`monthly budget left: $${err.body.remaining_cents / 100}`);
      break;
    case 'agent_intent_amount_too_low':
      console.error(`increase headroom; need $${err.body.order_total_cents / 100}`);
      break;
    case 'payment_intent_verify_failed':
    case 'agent_intent_verify_failed':
      console.error('bad signature — is your key rotated?');
      break;
    case 'agent_revoked':
      console.error('agent is revoked; create a new one from /dashboard');
      break;
    case 'invoice_expired':
      console.error('user took too long; start the flow over');
      break;
    default:
      console.error('unexpected:', err.status, err.code, err.message);
  }
}
