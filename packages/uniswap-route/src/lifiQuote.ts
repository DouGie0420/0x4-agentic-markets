/**
 * Quote-only adapter for LI.FI's same-chain swap (the main wallet's existing
 * EVM route, pre-hackathon). Used here only to compare prices against
 * Uniswap in scripts/compare-mainnet.ts; it is never executed from this
 * package, so it carries no calldata guard. In the wallet, LI.FI steps are
 * checked and executed by the existing (closed-source) code.
 */
import type { Address } from 'viem'
import { AggregatorError, type SwapAggregator, type SwapQuote, type SwapQuoteRequest } from './aggregator.js'
import { isNative } from './addresses.js'

export class LifiQuoteOnly implements SwapAggregator {
  readonly id = 'lifi'
  constructor(private readonly opts: { integrator?: string; feeBps?: number; timeoutMs?: number } = {}) {}

  async quote(req: SwapQuoteRequest): Promise<SwapQuote> {
    const token = (t: Address) => (isNative(t) ? '0x0000000000000000000000000000000000000000' : t)
    const q = new URLSearchParams({
      fromChain: String(req.chainId), toChain: String(req.chainId), fromToken: token(req.sellToken), toToken: token(req.buyToken),
      fromAmount: req.sellAmount.toString(), fromAddress: req.taker, slippage: String(req.slippageBps / 10_000), order: 'CHEAPEST',
    })
    if (this.opts.integrator) q.set('integrator', this.opts.integrator)
    if (this.opts.integrator && this.opts.feeBps) q.set('fee', String(this.opts.feeBps / 10_000))
    let res: Response
    try {
      res = await fetch(`https://li.quest/v1/quote?${q}`, { signal: AbortSignal.timeout(this.opts.timeoutMs ?? 15_000) })
    } catch (err) {
      throw new AggregatorError('unavailable', `LI.FI did not answer: ${String(err).slice(0, 100)}`)
    }
    if (res.status === 404) throw new AggregatorError('no_liquidity', 'LI.FI has no route')
    if (res.status !== 200) throw new AggregatorError('unavailable', `LI.FI answered ${res.status}`)
    const j = (await res.json()) as { estimate?: { toAmount?: string; toAmountMin?: string }; transactionRequest?: { to?: Address; data?: `0x${string}`; value?: string }; toolDetails?: { name?: string } }
    if (!j.estimate?.toAmount || !j.estimate.toAmountMin) throw new AggregatorError('bad_quote', 'LI.FI quote without amounts')
    return {
      aggregator: this.id, sellToken: req.sellToken, buyToken: req.buyToken, sellAmount: req.sellAmount,
      buyAmount: BigInt(j.estimate.toAmount), minBuyAmount: BigInt(j.estimate.toAmountMin), allowanceTarget: null,
      tx: { to: (j.transactionRequest?.to ?? '0x0000000000000000000000000000000000000000') as Address, data: j.transactionRequest?.data ?? '0x', value: BigInt(j.transactionRequest?.value ?? 0) },
      route: [j.toolDetails?.name ?? 'lifi'],
    }
  }
}
