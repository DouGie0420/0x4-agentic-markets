/**
 * Read-only price comparison on mainnets, the way the main wallet's swap
 * screen now does it: LI.FI (existing route) and Uniswap (new) asked at
 * once, both with the wallet's 0.75% fee, the higher guaranteed output wins.
 * Nothing is signed or sent.
 *
 *   UNISWAP_API_KEY=... npx tsx packages/uniswap-route/scripts/compare-mainnet.ts
 */
import { formatUnits, type Address } from 'viem'
import { BestOfAggregator, edgeBps } from '../src/bestOf.js'
import { LifiQuoteOnly } from '../src/lifiQuote.js'
import { UniswapAggregator } from '../src/uniswap.js'

const apiKey = process.env.UNISWAP_API_KEY
if (!apiKey) throw new Error('Set UNISWAP_API_KEY')
// Any address: quotes only. This one is the hackathon test wallet.
const taker = '0x7D04D33777E1c12DA9B6d04ad2a7009A815Fc6F9' as Address
const FEE_WALLET = '0x5F472529166c8897E6FfcC5Aa5258620c7bED338' as Address
const ETH = '0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE' as Address

const pairs: { label: string; chainId: number; sell: Address; buy: Address; amount: bigint; dec: number }[] = [
  { label: 'Ethereum  0.05 ETH -> USDC', chainId: 1, sell: ETH, buy: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', amount: 5n * 10n ** 16n, dec: 6 },
  { label: 'Ethereum  100 USDC -> USDT', chainId: 1, sell: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', buy: '0xdAC17F958D2ee523a2206206994597C13D831ec7', amount: 100_000_000n, dec: 6 },
  { label: 'Base      0.05 ETH -> USDC', chainId: 8453, sell: ETH, buy: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', amount: 5n * 10n ** 16n, dec: 6 },
  { label: 'Arbitrum  0.05 ETH -> USDC', chainId: 42161, sell: ETH, buy: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831', amount: 5n * 10n ** 16n, dec: 6 },
  { label: 'BSC       50 USDT -> USDC', chainId: 56, sell: '0x55d398326f99059fF775485246999027B3197955', buy: '0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d', amount: 50n * 10n ** 18n, dec: 18 },
]

const best = new BestOfAggregator([
  new LifiQuoteOnly({ integrator: '0x4', feeBps: 75 }),
  new UniswapAggregator({ apiKey, integratorFee: { recipient: FEE_WALLET, bips: 75 } }),
])
for (const p of pairs) {
  try {
    const q = await best.quote({ chainId: p.chainId, sellToken: p.sell, buyToken: p.buy, sellAmount: p.amount, taker, slippageBps: 50 })
    const cells = q.competition.map((c) => `${c.aggregator} ${c.minBuyAmount !== undefined ? formatUnits(c.minBuyAmount, p.dec) : `(${c.error?.slice(0, 40)})`}`)
    const edge = edgeBps(q)
    console.log(`${p.label} | min out: ${cells.join('  vs  ')} | winner ${q.aggregator}${edge !== undefined ? ` (+${edge} bps)` : ''}`)
  } catch (e) {
    console.log(`${p.label} | no route: ${(e as Error).message.slice(0, 120)}`)
  }
}
