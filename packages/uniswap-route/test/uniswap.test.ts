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

const load = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}-2.1.2.json`, import.meta.url), 'utf8'))

/** A fetch that replays a recorded quote/swap pair, optionally altered. */
function replay(name: string, alter?: (f: any) => void) {
  const f = load(name)
  alter?.(f)
  const calls: { url: string; headers: Record<string, string>; body: any; redirect?: string | undefined }[] = []
  const fetch = async (url: string, init: { headers: Record<string, string>; body: string; redirect?: string }) => {
    calls.push({ url, headers: init.headers, body: JSON.parse(init.body), redirect: init.redirect })
    const r = url.endsWith('/quote') ? f.quote : f.swap
    return { status: r.status, json: async () => r.body }
  }
  // The recorded deadline is ~30 minutes after the recording.
  const s = load(name).swap.body.swap
  const d = decodeFunctionData({ abi: s.data.startsWith('0x2894adf9') ? PROXY_ABI : ROUTER_ABI, data: s.data })
  const deadline = d.args[d.args.length - 1] as bigint
  return { fetch, calls, now: () => Number(deadline) - 600 }
}

const FEE = '0x5F472529166c8897E6FfcC5Aa5258620c7bED338' as Address
const agg = (r: ReturnType<typeof replay>) =>
  new UniswapAggregator({ apiKey: 'test', fetch: r.fetch, nowSec: r.now, minIntervalMs: 0, integratorFee: { recipient: FEE, bips: 75 } })
const MAINNET_USDC = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48' as Address

describe('UniswapAggregator', () => {
  it('quotes WETH -> USDC on Sepolia from the calldata, with the right headers', async () => {
    const r = replay('weth-usdc-11155111')
    const q = await agg(r).quote({ chainId: 11155111, sellToken: WETH, buyToken: USDC, sellAmount: 10n ** 15n, taker: WALLET, slippageBps: 50 })
    expect(q.aggregator).toBe('uniswap')
    expect(q.allowanceTarget).toBe(q.tx.to)
    expect(q.minBuyAmount).toBeLessThanOrEqual(q.buyAmount)
    expect(q.minBuyAmount).toBe(BigInt(q.api.minimumAmount!))
    expect(q.route.length).toBe(1)
    expect(r.calls[0]!.headers['x-permit2-disabled']).toBe('true')
    expect(r.calls[0]!.headers['x-universal-router-version']).toBe('2.1.2')
    expect(r.calls[1]!.headers['x-universal-router-version']).toBe('2.1.2')
    expect(r.calls.every((c) => c.redirect === 'error')).toBe(true)
    expect(r.calls[0]!.body).toMatchObject({ type: 'EXACT_INPUT', protocols: ['V2', 'V3', 'V4'], routingPreference: 'BEST_PRICE', slippageTolerance: 0.5, swapper: WALLET })
  })

  it('sells ETH (0xEeee...) with no approval', async () => {
    const r = replay('eth-usdc-11155111')
    const q = await agg(r).quote({ chainId: 11155111, sellToken: ETH_EEEE, buyToken: USDC, sellAmount: 10n ** 15n, taker: WALLET, slippageBps: 50 })
    expect(q.allowanceTarget).toBeNull()
    expect(q.tx.value).toBe(10n ** 15n)
    expect(r.calls[0]!.body.tokenIn).toBe('0x0000000000000000000000000000000000000000')
  })

  it('takes a mainnet v4 route straight to the 2.1.2 router', async () => {
    const r = replay('eth-usdc-1')
    const q = await agg(r).quote({ chainId: 1, sellToken: ETH_EEEE, buyToken: MAINNET_USDC, sellAmount: 10n ** 16n, taker: WALLET, slippageBps: 50 })
    expect(q.tx.to).toBe('0x23617e59A5925b2A4Bf75d73ff6711cD0b29De85')
    expect(q.decoded.legs.map((l) => l.pool)).toEqual(['v4'])
    expect(q.minBuyAmount).toBe(15480207n)
  })

  const refuse = async (name: string, alter: (f: any) => void, req: Partial<{ sellAmount: bigint; chainId: number }> = {}) => {
    const r = replay(name, alter)
    return agg(r)
      .quote({ chainId: 11155111, sellToken: WETH, buyToken: USDC, sellAmount: 10n ** 15n, taker: WALLET, slippageBps: 50, ...req })
      .then(() => undefined, (e: unknown) => e)
  }

  it('refuses a transaction to an unknown contract', async () => {
    const e = await refuse('weth-usdc-11155111', (f) => (f.swap.body.swap.to = '0x000000000000000000000000000000000000dEaD'))
    expect(e).toBeInstanceOf(AggregatorError)
    expect((e as AggregatorError).message).toMatch(/swap proxy/)
  })

  it('refuses a proxy call forwarding to the sunset 2.0 router', async () => {
    const r20 = '3a9d48ab9751398bbfa63ad67599bb04e4bdf98b'
    const e = await refuse('weth-usdc-11155111', (f) => (f.swap.body.swap.data = f.swap.body.swap.data.replace('7e4f6c5e954da5c61b3423d81e2277431ac043f3', r20)))
    expect((e as AggregatorError).message).toMatch(/not the Universal Router/)
  })

  it('refuses a direct call to a router of another chain', async () => {
    const e = await refuse('eth-usdc-11155111', (f) => (f.swap.body.swap.to = '0xd6145b2D3F379919E8CdEda7B97e37c4b2Ca9c40'), {})
    expect((e as AggregatorError).message).toMatch(/not the Universal Router/)
  })

  it('refuses a UniswapX route', async () => {
    const e = await refuse('weth-usdc-11155111', (f) => (f.quote.body.routing = 'DUTCH_V2'))
    expect((e as AggregatorError).code).toBe('bad_quote')
  })

  it('refuses a swap for another amount than asked', async () => {
    const e = await refuse('weth-usdc-11155111', () => {}, { sellAmount: 2n * 10n ** 15n })
    expect((e as AggregatorError).message).toMatch(/another token or amount/)
  })

  it('maps "no route" to no_liquidity', async () => {
    const e = await refuse('weth-usdc-11155111', (f) => (f.quote = { status: 404, body: { errorCode: 'NoRouteFoundError', detail: 'No route' } }))
    expect((e as AggregatorError).code).toBe('no_liquidity')
  })

  it('never passes an upstream error body on', async () => {
    const e = await refuse('weth-usdc-11155111', (f) => (f.swap = { status: 500, body: { errorCode: 'Internal', detail: 'key=sk-should-not-leak' } }))
    expect((e as AggregatorError).message).toBe('Uniswap answered 500 (Internal)')
    const e2 = await refuse('weth-usdc-11155111', (f) => (f.quote = { status: 400, body: { errorCode: '<script>key=abc</script>' } }))
    expect((e2 as AggregatorError).message).toBe('Uniswap answered 400')
  })

  it('refuses chains without a documented router', async () => {
    const e = await refuse('weth-usdc-11155111', () => {}, { chainId: 999999 })
    expect((e as AggregatorError).code).toBe('unavailable')
  })
})

describe('UniswapAggregator with the wallet fee', () => {
  it('asks for integratorFees and reports the net output and the fee', async () => {
    const r = replay('weth-usdc-11155111')
    const q = await agg(r).quote({ chainId: 11155111, sellToken: WETH, buyToken: USDC, sellAmount: 10n ** 15n, taker: WALLET, slippageBps: 50 })
    expect(r.calls[0]!.body.integratorFees).toEqual([{ recipient: FEE, bips: 75 }])
    expect(q.buyAmount).toBe(46750371n)
    expect(q.fee).toBe(353277n)
    expect(q.minBuyAmount).toBe(46516619n)
    expect(q.decoded.feeBips).toBe(75)
  })

  it('refuses the same answer when the wallet has no fee configured', async () => {
    const r = replay('weth-usdc-11155111')
    const a = new UniswapAggregator({ apiKey: 'test', fetch: r.fetch, nowSec: r.now, minIntervalMs: 0 })
    const e = await a.quote({ chainId: 11155111, sellToken: WETH, buyToken: USDC, sellAmount: 10n ** 15n, taker: WALLET, slippageBps: 50 }).then(() => undefined, (x: unknown) => x)
    expect((e as AggregatorError).message).toMatch(/fee recipient/)
  })
})
