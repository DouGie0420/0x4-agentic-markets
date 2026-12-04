// New for the hackathon, as it runs inside the 0x4 AI Wallet node (closed source): server/src/payments/swap/saucerswap.ts
/**
 * SaucerSwap V1 on Hedera for the AI wallet's same-chain swaps (2026-12-04, ETHGlobal Agentic Markets).
 * Logic from github.com/DouGie0420/0x4-agentic-markets packages/hedera-agent/src/saucerswap.ts + chain.ts.
 *
 * The wallet counts HBAR in weibar (18 decimals, the JSON-RPC relay's unit); the router counts it in tinybar
 * (8 decimals). The route converts at its edges: an HBAR sell must be a whole number of tinybars; an HBAR buy's
 * amounts come back in weibar. The quote is the router's own getAmountsOut on chain, and the transaction is built
 * here: there is no foreign calldata to verify, only our own.
 */
import { encodeFunctionData, getAddress, parseAbi, type Address, type Hex, type PublicClient } from 'viem'

export const WEIBAR_PER_TINYBAR = 10_000_000_000n
const entity = (n: number): Address => getAddress(`0x${n.toString(16).padStart(40, '0')}`)

/** SaucerSwap V1 RouterV3 and its WHBAR token (docs.saucerswap.finance contract lists). */
export const SAUCERSWAP: Readonly<Record<number, { router: Address; whbar: Address }>> = Object.freeze({
  296: { router: entity(19264), whbar: entity(15058) },
  295: { router: entity(3045981), whbar: entity(1456986) },
})

export const SAUCER_ROUTER_ABI = parseAbi([
  'function getAmountsOut(uint256 amountIn, address[] path) view returns (uint256[] amounts)',
  'function swapExactETHForTokens(uint256 amountOutMin, address[] path, address to, uint256 deadline) payable returns (uint256[] amounts)',
  'function swapExactTokensForETH(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline) returns (uint256[] amounts)',
  'function swapExactTokensForTokens(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline) returns (uint256[] amounts)',
])

export interface SaucerQuote {
  /** Price impact against the pool's own price (a tiny trade's rate), in basis points. */
  impactBps: number
  /** In the wallet's units (weibar for HBAR). */
  fromAmount: bigint
  toAmount: bigint
  toAmountMin: bigint
  path: Address[]
  tx: { to: Address; data: Hex; value: bigint; spender?: Address }
}

export class SaucerSwapError extends Error {}

/**
 * A quote and its transaction. `fromNative` / `toNative`: HBAR on that side. `fromAmount` in wallet units; an HBAR
 * amount is truncated to whole tinybars (the relay refuses the rest).
 */
export async function saucerQuote(
  client: Pick<PublicClient, 'readContract'>,
  p: { chainId: number; from: Address; to: Address; fromNative: boolean; toNative: boolean; fromAmount: bigint; slippageBps: number; recipient: Address; deadlineSec: number },
): Promise<SaucerQuote> {
  const venue = SAUCERSWAP[p.chainId]
  if (!venue) throw new SaucerSwapError(`SaucerSwap is not set up for chain ${p.chainId}`)
  const a = p.fromNative ? venue.whbar : getAddress(p.from)
  const b = p.toNative ? venue.whbar : getAddress(p.to)
  if (a === b) throw new SaucerSwapError('Selling and buying the same asset')
  const path = a === venue.whbar || b === venue.whbar ? [a, b] : [a, venue.whbar, b]
  const amountIn = p.fromNative ? p.fromAmount / WEIBAR_PER_TINYBAR : p.fromAmount
  if (amountIn <= 0n) throw new SaucerSwapError('Nothing to sell')
  let amounts: readonly bigint[]
  try {
    amounts = await client.readContract({ address: venue.router, abi: SAUCER_ROUTER_ABI, functionName: 'getAmountsOut', args: [amountIn, path] })
  } catch (err) {
    throw new SaucerSwapError(`SaucerSwap has no pool for this pair: ${String(err).slice(0, 100)}`)
  }
  const out = amounts[amounts.length - 1] ?? 0n
  if (out === 0n) throw new SaucerSwapError('SaucerSwap quotes zero')
  // The pool's own rate, from a trade 1/1000 the size (or 1 unit): what this trade loses to the pool's depth.
  const probeIn = amountIn / 1000n > 0n ? amountIn / 1000n : 1n
  const probe = await client.readContract({ address: venue.router, abi: SAUCER_ROUTER_ABI, functionName: 'getAmountsOut', args: [probeIn, path] }).catch(() => undefined)
  const probeOut = probe?.[probe.length - 1] ?? 0n
  const ideal = probeOut > 0n ? (probeOut * amountIn) / probeIn : 0n
  const impactBps = ideal > out ? Number(((ideal - out) * 10_000n) / ideal) : 0
  const outMin = (out * BigInt(10_000 - p.slippageBps)) / 10_000n
  const to = getAddress(p.recipient)
  const deadline = BigInt(p.deadlineSec)
  const data = p.fromNative
    ? encodeFunctionData({ abi: SAUCER_ROUTER_ABI, functionName: 'swapExactETHForTokens', args: [outMin, path, to, deadline] })
    : p.toNative
      ? encodeFunctionData({ abi: SAUCER_ROUTER_ABI, functionName: 'swapExactTokensForETH', args: [amountIn, outMin, path, to, deadline] })
      : encodeFunctionData({ abi: SAUCER_ROUTER_ABI, functionName: 'swapExactTokensForTokens', args: [amountIn, outMin, path, to, deadline] })
  const scale = (x: bigint) => (p.toNative ? x * WEIBAR_PER_TINYBAR : x)
  return {
    impactBps,
    fromAmount: p.fromNative ? amountIn * WEIBAR_PER_TINYBAR : amountIn,
    toAmount: scale(out),
    toAmountMin: scale(outMin),
    path,
    tx: { to: venue.router, data, value: p.fromNative ? amountIn * WEIBAR_PER_TINYBAR : 0n, ...(p.fromNative ? {} : { spender: venue.router }) },
  }
}
