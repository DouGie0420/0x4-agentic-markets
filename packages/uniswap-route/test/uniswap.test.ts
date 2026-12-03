import { readFileSync } from 'node:fs'
import type { Address } from 'viem'
import { describe, expect, it } from 'vitest'
import { AggregatorError } from '../src/aggregator.js'
import { decodeFunctionData } from 'viem'
import { PROXY_ABI, ROUTER_ABI } from '../src/decode.js'
import { UniswapAggregator } from '../src/uniswap.js'

const WALLET = '0x7D04D33777E1c12DA9B6d04ad2a7009A815Fc6F9' as Address
const WETH = '0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14' as Address
const USDC = '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238' as Address
const ETH_EEEE = '0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE' as Address

const load = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'))

/** A fetch that replays a recorded quote/swap pair, optionally altered. */
function replay(name: string, alter?: (f: any) => void) {
  const f = load(name)
  alter?.(f)
  const calls: { url: string; headers: Record<string, string>; body: any }[] = []
  const fetch = async (url: string, init: { headers: Record<string, string>; body: string }) => {
    calls.push({ url, headers: init.headers, body: JSON.parse(init.body) })
    const r = url.endsWith('/quote') ? f.quote : f.swap
    return { status: r.status, json: async () => r.body }
  }
  // The recorded deadline is ~30 minutes after the recording.
  const s = load(name).swap.body.swap
  const d = decodeFunctionData({ abi: s.data.startsWith('0x2894adf9') ? PROXY_ABI : ROUTER_ABI, data: s.data })
  const deadline = d.args[d.args.length - 1] as bigint
  return { fetch, calls, now: () => Number(deadline) - 600 }
}

const agg = (r: ReturnType<typeof replay>) => new UniswapAggregator({ apiKey: 'test', fetch: r.fetch, nowSec: r.now, minIntervalMs: 0 })

describe('UniswapAggregator', () => {
  it('quotes WETH -> USDC on Sepolia from the calldata, with the right headers', async () => {
    const r = replay('weth-usdc-2.0')
    const q = await agg(r).quote({ chainId: 11155111, sellToken: WETH, buyToken: USDC, sellAmount: 10n ** 15n, taker: WALLET, slippageBps: 50 })
    expect(q.aggregator).toBe('uniswap')
    expect(q.allowanceTarget).toBe(q.tx.to)
    expect(q.minBuyAmount).toBeLessThanOrEqual(q.buyAmount)
    expect(BigInt(q.api.minimumAmount!) - q.minBuyAmount <= 1n).toBe(true)
    expect(q.route.length).toBe(2)
    expect(r.calls[0]!.headers['x-permit2-disabled']).toBe('true')
    expect(r.calls[0]!.headers['x-universal-router-version']).toBe('2.0')
    expect(r.calls[0]!.body).toMatchObject({ type: 'EXACT_INPUT', protocols: ['V2', 'V3', 'V4'], routingPreference: 'BEST_PRICE', slippageTolerance: 0.5, swapper: WALLET })
  })

  it('sells ETH (0xEeee...) with no approval', async () => {
    const r = replay('eth-usdc-2.0')
    const q = await agg(r).quote({ chainId: 11155111, sellToken: ETH_EEEE, buyToken: USDC, sellAmount: 10n ** 15n, taker: WALLET, slippageBps: 50 })
    expect(q.allowanceTarget).toBeNull()
    expect(q.tx.value).toBe(10n ** 15n)
    expect(r.calls[0]!.body.tokenIn).toBe('0x0000000000000000000000000000000000000000')
  })

  const refuse = async (name: string, alter: (f: any) => void, req: Partial<{ sellAmount: bigint; chainId: number }> = {}) => {
    const r = replay(name, alter)
    return agg(r)
      .quote({ chainId: 11155111, sellToken: WETH, buyToken: USDC, sellAmount: 10n ** 15n, taker: WALLET, slippageBps: 50, ...req })
      .then(() => undefined, (e: unknown) => e)
  }

  it('refuses a transaction to an unknown contract', async () => {
    const e = await refuse('weth-usdc-2.0', (f) => (f.swap.body.swap.to = '0x000000000000000000000000000000000000dEaD'))
    expect(e).toBeInstanceOf(AggregatorError)
    expect((e as AggregatorError).message).toMatch(/swap proxy/)
  })

  it('refuses a UniswapX route', async () => {
    const e = await refuse('weth-usdc-2.0', (f) => (f.quote.body.routing = 'DUTCH_V2'))
    expect((e as AggregatorError).code).toBe('bad_quote')
  })

  it('refuses a swap for another amount than asked', async () => {
    const e = await refuse('weth-usdc-2.0', () => {}, { sellAmount: 2n * 10n ** 15n })
    expect((e as AggregatorError).message).toMatch(/another token or amount/)
  })

  it('maps "no route" to no_liquidity', async () => {
    const e = await refuse('weth-usdc-2.0', (f) => (f.quote = { status: 404, body: { errorCode: 'NoRouteFoundError', detail: 'No route' } }))
    expect((e as AggregatorError).code).toBe('no_liquidity')
  })

  it('refuses chains without a documented router', async () => {
    const e = await refuse('weth-usdc-2.0', () => {}, { chainId: 999999 })
    expect((e as AggregatorError).code).toBe('unavailable')
  })
})

describe('UniswapAggregator with the wallet fee', () => {
  const FEE = '0x5F472529166c8897E6FfcC5Aa5258620c7bED338' as Address
  it('asks for integratorFees and reports the net output and the fee', async () => {
    const r = replay('weth-usdc-fee75-2.0')
    const a = new UniswapAggregator({ apiKey: 'test', fetch: r.fetch, nowSec: r.now, minIntervalMs: 0, integratorFee: { recipient: FEE, bips: 75 } })
    const q = await a.quote({ chainId: 11155111, sellToken: WETH, buyToken: USDC, sellAmount: 10n ** 15n, taker: WALLET, slippageBps: 50 })
    expect(r.calls[0]!.body.integratorFees).toEqual([{ recipient: FEE, bips: 75 }])
    expect(q.buyAmount).toBe(46953424n)
    expect(q.fee).toBe(47308235n - 46953424n)
    expect(q.minBuyAmount).toBe(46718656n)
  })
})
