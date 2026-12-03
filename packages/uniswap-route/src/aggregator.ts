/**
 * PRE-EXISTING (copied, not new): the swap-route interface of the 0x4 AI
 * Wallet node (closed source, `server/src/payments/swap/aggregator.ts`),
 * reproduced here unchanged so that this package plugs into it. Before the
 * hackathon its only implementation was the 0x Swap API.
 *
 * New in this package: `UniswapAggregator` (uniswap.ts) and
 * `BestOfAggregator` (bestOf.ts) implement it.
 */
import type { Address, Hex } from 'viem'

export interface SwapQuoteRequest {
  chainId: number
  sellToken: Address
  buyToken: Address
  sellAmount: bigint
  /** The spending wallet: it sends the swap and receives the output. */
  taker: Address
  slippageBps: number
}

export interface SwapQuote {
  aggregator: string
  sellToken: Address
  buyToken: Address
  sellAmount: bigint
  buyAmount: bigint
  /** The least the transaction accepts (reverts below it). */
  minBuyAmount: bigint
  /** The contract the exact approval goes to; null when no approval is needed. */
  allowanceTarget: Address | null
  tx: { to: Address; data: Hex; value: bigint; gas?: bigint }
  /** Fees the aggregator takes, in buy-token units, when it says so. */
  fee?: bigint
  /** Liquidity sources, for the swap log. */
  route: string[]
}

export class AggregatorError extends Error {
  constructor(
    readonly code: 'unavailable' | 'no_liquidity' | 'bad_quote',
    message: string,
  ) {
    super(message)
  }
}

export interface SwapAggregator {
  readonly id: string
  quote(req: SwapQuoteRequest): Promise<SwapQuote>
}
