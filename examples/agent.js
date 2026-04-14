// Agent example: buy a product from a payby.bot merchant end-to-end.
import { PaybyBotAgent } from '../src/index.js';

const agent = new PaybyBotAgent({
  agentId:   'agt_<your-agent-id>',
  privateKey: process.env.AGENT_PRIVATE_KEY,     // base64 PKCS8 DER or PEM
  baseUrl:   'https://payby.bot/api', // omit in prod → defaults to https://payby.bot/api
});

// 1. Discover the merchant
const manifest = await agent.getManifest('<your-handle>');
const checkoutUrl = manifest.tools.find((t) => t.name === 'checkout')?.url
  || 'https://payby.bot/test/shop/<handle>/checkout';

// 2. Get a platform-signed payment_intent (shipping + limits)
const paymentIntent = await agent.getPaymentIntent();
console.log('spending caps:', agent.decode(paymentIntent).claims.limits);

// 3. Do the full buy — agent.buy() signs the intent + POSTs the merchant's /checkout
const { invoice } = await agent.buy(checkoutUrl, {
  paymentIntent,
  items: [{ sku: 'print-poster-a2', quantity: 2 }],
  amountCents: 10000,              // subtotal + headroom for tax/shipping
});

// 4. Submit the merchant's invoice to payby.bot for user approval
const submitted = await agent.submitInvoice(invoice);
console.log('payment_request id:', submitted.payment_request.id);

// 5. Poll until the user approves with PIN (or denies / expires)
const final = await agent.waitFor(submitted.payment_request.invoice_jti);
console.log('final status:', final.status, 'txn:', final.transaction?.id);
