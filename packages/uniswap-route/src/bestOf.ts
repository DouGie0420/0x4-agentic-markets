/**
 * `BestOfAggregator`: asks several routes at once (e.g. 0x and Uniswap on
 * the AI Wallet, the app's existing providers and Uniswap on the main
 * wallet), drops the ones that fail, and returns the quote with the highest
 * `minBuyAmount`: the output the chain guarantees, not the advertised one, so
 * a route cannot win by quoting high with loose slippage.
 *
 * Ties go to the earlier route in the list (the incumbent), so adding a route
 * never changes behaviour unless it is strictly better.
 *
 * Every quote carries `competition`: what each route offered or why it
 * failed. The swap log and the wallet's confirm screen show it ("Uniswap
 * won: +0.4% vs 0x").
 */
import { AggregatorError, type SwapAggregator, type SwapQuote, type SwapQuoteRequest } from './aggregator.js'

export interface RouteResult {
  aggregator: string
  minBuyAmount?: bigint
  buyAmount?: bigint
  error?: string
  ms: number
}

export type CompetedQuote = SwapQuote & { competition: RouteResult[] }

export class BestOfAggregator implements SwapAggregator {
  readonly id: string

  constructor(
    private readonly routes: readonly SwapAggregator[],
    private readonly opts: { timeoutMs?: number; log?: (line: string) => void } = {},
  ) {
    if (routes.length === 0) throw new Error('BestOfAggregator needs at least one route')
    this.id = `best-of(${routes.map((r) => r.id).join(',')})`
  }

  async quote(req: SwapQuoteRequest): Promise<CompetedQuote> {
    const timeoutMs = this.opts.timeoutMs ?? 12_000
    const results = await Promise.all(
      this.routes.map(async (route) => {
        const start = Date.now()
        let timer: ReturnType<typeof setTimeout> | undefined
        try {
          const quote = await Promise.race([
            route.quote(req),
            new Promise<never>((_, reject) => {
              timer = setTimeout(() => reject(new AggregatorError('unavailable', `${route.id} took longer than ${timeoutMs} ms`)), timeoutMs)
            }),
          ])
          // A route answering for another trade is a broken route, not a winner.
          if (quote.sellAmount !== req.sellAmount || quote.sellToken.toLowerCase() !== req.sellToken.toLowerCase() || quote.buyToken.toLowerCase() !== req.buyToken.toLowerCase()) {
            throw new AggregatorError('bad_quote', `${route.id} quoted another trade`)
          }
          return { route, quote, ms: Date.now() - start }
        } catch (err) {
          return { route, error: err, ms: Date.now() - start }
        } finally {
          clearTimeout(timer)
        }
      }),
    )

    const competition: RouteResult[] = results.map((r) =>
      'quote' in r && r.quote
        ? { aggregator: r.route.id, minBuyAmount: r.quote.minBuyAmount, buyAmount: r.quote.buyAmount, ms: r.ms }
        : { aggregator: r.route.id, error: errText(r.error), ms: r.ms },
    )

    let best: SwapQuote | undefined
    for (const r of results) {
      if (!('quote' in r) || !r.quote) continue
      if (!best || r.quote.minBuyAmount > best.minBuyAmount) best = r.quote
    }
    this.opts.log?.(`swap route: ${competition.map((c) => `${c.aggregator}=${c.minBuyAmount ?? c.error}`).join(' ')} -> ${best?.aggregator ?? 'none'}`)
    if (!best) {
      // All failed: "no liquidity" only if every route said so, otherwise the service is down.
      const errors = results.map((r) => ('error' in r ? r.error : undefined))
      const allNoLiquidity = errors.every((e) => e instanceof AggregatorError && e.code === 'no_liquidity')
      throw new AggregatorError(allNoLiquidity ? 'no_liquidity' : 'unavailable', `No route could quote: ${competition.map((c) => `${c.aggregator}: ${c.error}`).join('; ')}`)
    }
    return { ...best, competition }
  }
}

function errText(err: unknown): string {
  if (err instanceof AggregatorError) return `${err.code}: ${err.message}`.slice(0, 200)
  return String(err instanceof Error ? err.message : err).slice(0, 200)
}

/** How much better `winner` is than the best other route, in basis points of guaranteed output (for the UI). */
export function edgeBps(q: CompetedQuote): number | undefined {
  const others = q.competition.filter((c) => c.aggregator !== q.aggregator && c.minBuyAmount !== undefined).map((c) => c.minBuyAmount!)
  if (others.length === 0) return undefined
  const runnerUp = others.reduce((a, b) => (b > a ? b : a))
  if (runnerUp === 0n) return undefined
  return Number(((q.minBuyAmount - runnerUp) * 10_000n) / runnerUp)
}
