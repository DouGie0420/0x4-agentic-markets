/**
 * Read-only check of the Universal Router 2.1.2 calldata on mainnets: for
 * each pair, /quote and /swap through UniswapAggregator (proxy flow, the
 * wallet's 75 bps fee) and the decoder's verdict. Nothing is signed or sent.
 *
 *   UNISWAP_API_KEY=... npx tsx packages/uniswap-route/scripts/live-check-212.ts
 */
import { formatUnits, type Address } from 'viem'
import { UniswapAggregator } from '../src/uniswap.js'

const apiKey = process.env.UNISWAP_API_KEY
if (!apiKey) throw new Error('Set UNISWAP_API_KEY')
const taker = '0x7D04D33777E1c12DA9B6d04ad2a7009A815Fc6F9' as Address
const FEE_WALLET = '0x5F472529166c8897E6FfcC5Aa5258620c7bED338' as Address
const ETH = '0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE' as Address

const pairs: { label: string; chainId: number; sell: Address; buy: Address; amount: bigint; dec: number }[] = [
  { label: 'Ethereum  0.01 ETH -> USDC', chainId: 1, sell: ETH, buy: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', amount: 10n ** 16n, dec: 6 },
  { label: 'Ethereum  30 USDC -> ETH', chainId: 1, sell: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', buy: ETH, amount: 30_000_000n, dec: 18 },
  { label: 'Base      0.01 ETH -> USDC', chainId: 8453, sell: ETH, buy: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', amount: 10n ** 16n, dec: 6 },
  { label: 'Arbitrum  0.01 ETH -> USDC', chainId: 42161, sell: ETH, buy: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831', amount: 10n ** 16n, dec: 6 },
  { label: 'BSC       0.03 BNB -> USDT', chainId: 56, sell: ETH, buy: '0x55d398326f99059fF775485246999027B3197955', amount: 3n * 10n ** 16n, dec: 18 },
]

const uni = new UniswapAggregator({ apiKey, integratorFee: { recipient: FEE_WALLET, bips: 75 } })
let failed = 0
for (const p of pairs) {
  try {
    const q = await uni.quote({ chainId: p.chainId, sellToken: p.sell, buyToken: p.buy, sellAmount: p.amount, taker, slippageBps: 50 })
    console.log(
      `${p.label} | ${q.decoded.via} ${q.tx.to} -> router ${q.decoded.router} | ${q.decoded.legs.map((l) => l.pool).join('+')} | ` +
        `guaranteed ${formatUnits(q.minBuyAmount, p.dec)} (API min ${q.api.minimumAmount}) | fee ${q.decoded.feeBips} bps`,
    )
  } catch (e) {
    failed++
    console.log(`${p.label} | refused: ${(e as Error).message.slice(0, 160)}`)
  }
}
if (failed) process.exitCode = 1
