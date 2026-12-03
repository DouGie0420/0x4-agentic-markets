import type { Address } from 'viem'
import { describe, expect, it } from 'vitest'
import { AggregatorError, type SwapAggregator, type SwapQuote, type SwapQuoteRequest } from '../src/aggregator.js'
import { BestOfAggregator, edgeBps } from '../src/bestOf.js'

const A = '0x00000000000000000000000000000000000000aa' as Address
const B = '0x00000000000000000000000000000000000000bb' as Address
const req: SwapQuoteRequest = { chainId: 1, sellToken: A, buyToken: B, sellAmount: 1000n, taker: A, slippageBps: 50 }

function route(id: string, min: bigint | Error, delayMs = 0, patch: Partial<SwapQuote> = {}): SwapAggregator {
  return {
    id,
    async quote(r) {
      await new Promise((ok) => setTimeout(ok, delayMs))
      if (min instanceof Error) throw min
      return { aggregator: id, sellToken: r.sellToken, buyToken: r.buyToken, sellAmount: r.sellAmount, buyAmount: min + 5n, minBuyAmount: min, allowanceTarget: null, tx: { to: A, data: '0x', value: 0n }, route: [id], ...patch }
    },
  }
}

describe('BestOfAggregator', () => {
  it('picks the highest guaranteed output, not the highest advertised one', async () => {
    const loud = route('loud', 900n, 0, { buyAmount: 5000n })
    const q = await new BestOfAggregator([loud, route('uniswap', 950n)]).quote(req)
    expect(q.aggregator).toBe('uniswap')
    expect(q.competition.map((c) => c.aggregator)).toEqual(['loud', 'uniswap'])
    expect(edgeBps(q)).toBe(555)
  })

  it('keeps the incumbent on a tie', async () => {
    const q = await new BestOfAggregator([route('0x', 950n), route('uniswap', 950n)]).quote(req)
    expect(q.aggregator).toBe('0x')
  })

  it('ignores a failing or slow route', async () => {
    const q = await new BestOfAggregator([route('0x', new AggregatorError('unavailable', 'down')), route('slow', 999n, 200), route('uniswap', 950n)], { timeoutMs: 50 }).quote(req)
    expect(q.aggregator).toBe('uniswap')
    expect(q.competition.find((c) => c.aggregator === 'slow')?.error).toMatch(/longer than/)
    expect(q.competition.find((c) => c.aggregator === '0x')?.error).toMatch(/unavailable/)
  })

  it('refuses a route that answers for another trade', async () => {
    const q = await new BestOfAggregator([route('liar', 5000n, 0, { sellAmount: 1n }), route('uniswap', 950n)]).quote(req)
    expect(q.aggregator).toBe('uniswap')
  })

  it('says no_liquidity only when every route says so', async () => {
    const none = new AggregatorError('no_liquidity', 'none')
    await expect(new BestOfAggregator([route('a', none), route('b', none)]).quote(req)).rejects.toMatchObject({ code: 'no_liquidity' })
    await expect(new BestOfAggregator([route('a', none), route('b', new Error('boom'))]).quote(req)).rejects.toMatchObject({ code: 'unavailable' })
  })
})
