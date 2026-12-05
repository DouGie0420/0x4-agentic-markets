/**
 * The analyst agent: sells an HBAR signal over x402 on Hedera testnet.
 * Env: ANALYST_ACCOUNT (its Hedera account, the payTo), PRICE_TINYBAR (default 10000000 = 0.1 HBAR), PORT (8790),
 *      FACILITATOR (default Blocky402 testnet). It needs no key: the facilitator submits the buyer's signed transfer.
 */
import { snapshot } from '../src/market.js'
import { createAnalystApp } from '../src/signal.js'

const payTo = process.env.ANALYST_ACCOUNT
if (!payTo || !/^0\.0\.\d+$/.test(payTo)) throw new Error('Set ANALYST_ACCOUNT=0.0.x')
const port = Number(process.env.PORT ?? 8790)
const app = createAnalystApp({
  name: `0x4-analyst@${payTo}`,
  payTo,
  priceTinybar: BigInt(process.env.PRICE_TINYBAR ?? '10000000'),
  snapshot: () => snapshot(),
  ...(process.env.FACILITATOR ? { facilitatorUrl: process.env.FACILITATOR } : {}),
  log: (l) => console.log(new Date().toISOString(), l),
})
app.listen(port, '127.0.0.1', () => console.log(`analyst agent on http://127.0.0.1:${port}/signal/hbar (pays to ${payTo})`))
