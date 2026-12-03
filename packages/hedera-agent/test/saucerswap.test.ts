import { decodeFunctionData, type PublicClient } from 'viem'
import { describe, expect, it } from 'vitest'
import { AggregatorError } from '../../uniswap-route/src/aggregator.js'
import { SAUCERSWAP_TESTNET } from '../src/chain.js'
import { SAUCER_ROUTER_ABI, SaucerSwapAggregator } from '../src/saucerswap.js'

const ME = '0x7D04D33777E1c12DA9B6d04ad2a7009A815Fc6F9' as const
const HBAR = '0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE' as const
const SAUCE = SAUCERSWAP_TESTNET.tokens.SAUCE.address
const USDC = SAUCERSWAP_TESTNET.tokens.USDC.address
const fake = (out: bigint | Error) => ({ readContract: async ({ args }: any) => { if (out instanceof Error) throw out; return [args[0], ...(args[1].length > 2 ? [7n] : []), out] } }) as unknown as PublicClient

describe('SaucerSwapAggregator', () => {
  it('HBAR -> SAUCE: payable swap, value in weibar, min out from slippage', async () => {
    const q = await new SaucerSwapAggregator({ client: fake(56_847_918n), nowSec: () => 1000 }).quote({ chainId: 296, sellToken: HBAR, buyToken: SAUCE, sellAmount: 100_000_000n, taker: ME, slippageBps: 100 })
    expect(q.tx.value).toBe(10n ** 18n)
    expect(q.allowanceTarget).toBeNull()
    expect(q.minBuyAmount).toBe(56_279_438n)
    const d = decodeFunctionData({ abi: SAUCER_ROUTER_ABI, data: q.tx.data })
    expect(d.functionName).toBe('swapExactETHForTokens')
    const [minOut, path, to, deadline] = d.args as [bigint, string[], string, bigint]
    expect(minOut).toBe(56_279_438n)
    expect(path.map((a) => a.toLowerCase())).toEqual([SAUCERSWAP_TESTNET.whbar, SAUCE])
    expect(to).toBe(ME)
    expect(deadline).toBe(1300n)
  })
  it('token -> token goes through WHBAR and needs an approval to the router', async () => {
    const q = await new SaucerSwapAggregator({ client: fake(5n) }).quote({ chainId: 296, sellToken: USDC, buyToken: SAUCE, sellAmount: 10n, taker: ME, slippageBps: 0 })
    expect(q.allowanceTarget?.toLowerCase()).toBe(SAUCERSWAP_TESTNET.router)
    expect(q.route).toEqual(['saucerswap-v1 via WHBAR'])
    expect(q.tx.value).toBe(0n)
  })
  it('maps a missing pool to no_liquidity and other chains to unavailable', async () => {
    await expect(new SaucerSwapAggregator({ client: fake(new Error('revert')) }).quote({ chainId: 296, sellToken: HBAR, buyToken: SAUCE, sellAmount: 1n, taker: ME, slippageBps: 50 })).rejects.toMatchObject({ code: 'no_liquidity' })
    await expect(new SaucerSwapAggregator({ client: fake(1n) }).quote({ chainId: 1, sellToken: HBAR, buyToken: SAUCE, sellAmount: 1n, taker: ME, slippageBps: 50 })).rejects.toBeInstanceOf(AggregatorError)
  })
})
