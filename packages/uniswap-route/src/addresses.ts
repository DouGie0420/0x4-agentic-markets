/**
 * The only contracts a Uniswap swap from 0x4 may call. Taken from Uniswap's
 * documentation, never from an API response:
 *
 * - Proxy (approve -> swap flow, `x-permit2-disabled: true`):
 *   developers.uniswap.org/docs/trading/swapping-api/concepts/no-permit2-workflow
 *   Current proxy: CREATE2, same address on every chain. The legacy proxy is
 *   "deprecated" there, but on 2026-12-04 the API still returned it on Sepolia
 *   for every router version (see FEEDBACK.md), so both are accepted.
 * - Universal Router 2.0 per chain:
 *   developers.uniswap.org/docs/protocols/v4/deployments ("Universal Router" rows).
 *
 * We pin `x-universal-router-version: 2.0` on every request, so the calldata
 * layout the decoder (decode.ts) reads is the 2.0 one.
 */
import { getAddress, type Address } from 'viem'

export const ROUTER_VERSION = '2.0'

export const SWAP_PROXY = getAddress('0x0000000085E102724e78eCd2F45DC9cA239Affad')
export const SWAP_PROXY_LEGACY = getAddress('0x02E5be68D46DAc0B524905bfF209cf47EE6dB2a9')

/** Universal Router 2.0, by chain id. */
export const UNIVERSAL_ROUTER: Readonly<Record<number, Address>> = Object.freeze({
  1: getAddress('0x66a9893cc07d91d95644aedd05d03f95e1dba8af'),
  10: getAddress('0x851116d9223fabed8e56c0e6b8ad0c31d98b3507'),
  56: getAddress('0x1906c1d672b88cd1b9ac7593301ca990f94eae07'),
  130: getAddress('0xef740bf23acae26f6492b10de645d6b98dc8eaf3'),
  137: getAddress('0x1095692a6237d83c6a72f3f5efedb9a670c49223'),
  143: getAddress('0x0d97dc33264bfc1c226207428a79b26757fb9dc3'),
  8453: getAddress('0x6ff5693b99212da76ad316178a184ab56d299b43'),
  42161: getAddress('0xa51afafe0263b40edaef0df8781ea9aa03e381a3'),
  43114: getAddress('0x94b75331ae8d42c1b61065089b7d48fe14aa73b7'),
  11155111: getAddress('0x3A9D48AB9751398BbFa63ad67599Bb04e4BdF98b'),
})

/** Native ETH as the Uniswap API and v4 write it. */
export const NATIVE = '0x0000000000000000000000000000000000000000' as Address
/** Native ETH as 0x and most of the wallet write it. */
export const NATIVE_EEEE = '0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE' as Address

export function isNative(token: string): boolean {
  const t = token.toLowerCase()
  return t === NATIVE || t === NATIVE_EEEE.toLowerCase()
}

export function isSwapProxy(address: string): boolean {
  const a = address.toLowerCase()
  return a === SWAP_PROXY.toLowerCase() || a === SWAP_PROXY_LEGACY.toLowerCase()
}
