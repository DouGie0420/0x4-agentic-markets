/**
 * The only contracts a Uniswap swap from 0x4 may call. Taken from Uniswap's
 * documentation, never from an API response:
 *
 * - Proxy (approve -> swap flow, `x-permit2-disabled: true`):
 *   developers.uniswap.org/docs/trading/swapping-api/concepts/no-permit2-workflow
 *   Current proxy: CREATE2, same address on every chain. The legacy proxy is
 *   "deprecated" there, but on 2026-12-04 the API still returned it for every
 *   ERC-20-in swap with router 2.1.2 (chains 1, 8453, 56, 11155111), and the
 *   universal-router-sdk constants still name it `swapProxy`. Both addresses
 *   hold the same bytecode on every chain listed below (eth_getCode,
 *   2026-12-04), so both are accepted.
 * - Universal Router 2.1.2 per chain:
 *   developers.uniswap.org/docs/trading/swapping-api/supported-chains
 *   ("Universal Router 2.1.2 Address"), cross-checked against
 *   Uniswap/sdks universal-router-sdk/src/utils/constants.ts (V2_1_2).
 *
 * Uniswap sunset routers 2.0 and 2.1.1 in the Trading API on 2026-10-21. We
 * pin `x-universal-router-version: 2.1.2` on every request, so the calldata
 * layout the decoder (decode.ts) reads is the 2.1.x one.
 */
import { getAddress, type Address } from 'viem'

export const ROUTER_VERSION = '2.1.2'

export const SWAP_PROXY = getAddress('0x0000000085E102724e78eCd2F45DC9cA239Affad')
export const SWAP_PROXY_LEGACY = getAddress('0x02E5be68D46DAc0B524905bfF209cf47EE6dB2a9')

/** Universal Router 2.1.2, by chain id. */
export const UNIVERSAL_ROUTER: Readonly<Record<number, Address>> = Object.freeze({
  1: getAddress('0x23617e59A5925b2A4Bf75d73ff6711cD0b29De85'),
  10: getAddress('0xC09255D86DB563cBc11C2fCf4a0C512e160111B4'),
  56: getAddress('0xDc264714F68d84CF29BC605589405E78bDBE7C9f'),
  130: getAddress('0xD1b797D92d87B688193A2B976eFc8D577D204343'),
  137: getAddress('0xDc264714F68d84CF29BC605589405E78bDBE7C9f'),
  143: getAddress('0xa6CE4F10d83dBdDAc17E68e1837ca9cE6a1b596e'),
  8453: getAddress('0xd6145b2D3F379919E8CdEda7B97e37c4b2Ca9c40'),
  42161: getAddress('0x2d01411773c8C24805306E89A41F7855C3c4Fe65'),
  43114: getAddress('0x661E93cca42AfacB172121EF892830cA3b70F08d'),
  11155111: getAddress('0x7E4f6c5e954Da5c61B3423D81E2277431Ac043f3'),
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
