/**
 * `SaucerSwapAggregator`: SaucerSwap V1 (a Uniswap-V2 style router) behind the
 * same `SwapAggregator` interface as 0x and Uniswap (packages/uniswap-route),
 * so the AI Wallet's engine and BestOfAggregator use it unchanged.
 *
 * No third-party API: the quote is the router's own `getAmountsOut` on chain,
 * and the transaction is built here, so there is no foreign calldata to
 * verify. Amounts in the request and the quote are EVM units (tinybar for
 * HBAR); `tx.value` is in relay units (weibar), ready to send.
 */
import { encodeFunctionData, getAddress, parseAbi, type Address, type PublicClient } from 'viem'
import { AggregatorError, type SwapAggregator, type SwapQuote, type SwapQuoteRequest } from '../../uniswap-route/src/aggregator.js'
import { isNative } from '../../uniswap-route/src/addresses.js'
import { SAUCERSWAP_TESTNET, tinybarToWeibar } from './chain.js'

export const SAUCER_ROUTER_ABI = parseAbi([
  'function getAmountsOut(uint256 amountIn, address[] path) view returns (uint256[] amounts)',
  'function swapExactETHForTokens(uint256 amountOutMin, address[] path, address to, uint256 deadline) payable returns (uint256[] amounts)',
  'function swapExactTokensForETH(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline) returns (uint256[] amounts)',
  'function swapExactTokensForTokens(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline) returns (uint256[] amounts)',
])

export class SaucerSwapAggregator implements SwapAggregator {
  readonly id = 'saucerswap'
  private readonly router: Address
  private readonly whbar: Address

  constructor(private readonly opts: { client: PublicClient; router?: Address; whbar?: Address; deadlineSeconds?: number; nowSec?: () => number }) {
    this.router = getAddress(opts.router ?? SAUCERSWAP_TESTNET.router)
    this.whbar = getAddress(opts.whbar ?? SAUCERSWAP_TESTNET.whbar)
  }

  private path(req: SwapQuoteRequest): Address[] {
    const a = isNative(req.sellToken) ? this.whbar : getAddress(req.sellToken)
    const b = isNative(req.buyToken) ? this.whbar : getAddress(req.buyToken)
    if (a === b) throw new AggregatorError('bad_quote', 'Selling and buying the same asset')
    // Direct pool, or through WHBAR (the hub of SaucerSwap V1).
    return a === this.whbar || b === this.whbar ? [a, b] : [a, this.whbar, b]
  }

  async quote(req: SwapQuoteRequest): Promise<SwapQuote> {
    if (req.chainId !== 296 && req.chainId !== 295) throw new AggregatorError('unavailable', 'SaucerSwap runs on Hedera only')
    if (req.sellAmount <= 0n) throw new AggregatorError('bad_quote', 'Nothing to sell')
    if (req.slippageBps < 0 || req.slippageBps > 1_000) throw new AggregatorError('bad_quote', 'Slippage out of range')
    const path = this.path(req)
    let amounts: readonly bigint[]
    try {
      amounts = await this.opts.client.readContract({ address: this.router, abi: SAUCER_ROUTER_ABI, functionName: 'getAmountsOut', args: [req.sellAmount, path] })
    } catch (err) {
      throw new AggregatorError('no_liquidity', `SaucerSwap has no pool for this path: ${String(err).slice(0, 100)}`)
    }
    const buyAmount = amounts[amounts.length - 1] ?? 0n
    if (buyAmount === 0n) throw new AggregatorError('no_liquidity', 'SaucerSwap quotes zero')
    const minBuyAmount = (buyAmount * BigInt(10_000 - req.slippageBps)) / 10_000n
    const deadline = BigInt((this.opts.nowSec ?? (() => Math.floor(Date.now() / 1000)))() + (this.opts.deadlineSeconds ?? 300))
    const to = getAddress(req.taker)
    const data = isNative(req.sellToken)
      ? encodeFunctionData({ abi: SAUCER_ROUTER_ABI, functionName: 'swapExactETHForTokens', args: [minBuyAmount, path, to, deadline] })
      : isNative(req.buyToken)
        ? encodeFunctionData({ abi: SAUCER_ROUTER_ABI, functionName: 'swapExactTokensForETH', args: [req.sellAmount, minBuyAmount, path, to, deadline] })
        : encodeFunctionData({ abi: SAUCER_ROUTER_ABI, functionName: 'swapExactTokensForTokens', args: [req.sellAmount, minBuyAmount, path, to, deadline] })
    return {
      aggregator: this.id,
      sellToken: req.sellToken,
      buyToken: req.buyToken,
      sellAmount: req.sellAmount,
      buyAmount,
      minBuyAmount,
      allowanceTarget: isNative(req.sellToken) ? null : this.router,
      // HBAR in: msg.value goes through the relay in weibar.
      tx: { to: this.router, data, value: isNative(req.sellToken) ? tinybarToWeibar(req.sellAmount) : 0n },
      route: [`saucerswap-v1 ${path.length === 2 ? 'direct' : 'via WHBAR'}`],
    }
  }
}
