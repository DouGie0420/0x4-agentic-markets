/**
 * Hedera testnet as an EVM chain for the AI Wallet (chain 296, Hashio JSON-RPC relay).
 *
 * The one trap: HBAR has 8 decimals (tinybar) inside the EVM — balances,
 * msg.value seen by contracts, token amounts of WHBAR — but the JSON-RPC
 * relay speaks 18 decimals (weibar) like Ethereum, for `value` and balances.
 * 1 tinybar = 10^10 weibar; a value that is not a whole number of tinybars
 * is refused by the relay. Every amount here is carried in tinybar and
 * converted at the edge.
 */
import { defineChain } from 'viem'

export const hederaTestnet = defineChain({
  id: 296,
  name: 'Hedera Testnet',
  nativeCurrency: { name: 'HBAR', symbol: 'HBAR', decimals: 18 },
  rpcUrls: { default: { http: ['https://testnet.hashio.io/api'] } },
  blockExplorers: { default: { name: 'HashScan', url: 'https://hashscan.io/testnet' } },
  testnet: true,
})

export const TINYBAR_PER_HBAR = 100_000_000n
export const WEIBAR_PER_TINYBAR = 10_000_000_000n

export const hbarToTinybar = (hbar: number | string): bigint => {
  const [i, f = ''] = String(hbar).split('.')
  if (!/^\d+$/.test(i!) || !/^\d*$/.test(f) || f.length > 8) throw new Error(`Not an HBAR amount with at most 8 decimals: ${hbar}`)
  return BigInt(i!) * TINYBAR_PER_HBAR + BigInt(f.padEnd(8, '0'))
}
export const tinybarToHbar = (t: bigint): string => {
  const neg = t < 0n
  const a = neg ? -t : t
  const frac = (a % TINYBAR_PER_HBAR).toString().padStart(8, '0').replace(/0+$/, '')
  return `${neg ? '-' : ''}${a / TINYBAR_PER_HBAR}${frac ? `.${frac}` : ''}`
}
/** For the relay's `value` field. */
export const tinybarToWeibar = (t: bigint): bigint => t * WEIBAR_PER_TINYBAR
/** From the relay's balances; refuses sub-tinybar dust rather than rounding it away silently. */
export const weibarToTinybar = (w: bigint): bigint => {
  if (w % WEIBAR_PER_TINYBAR !== 0n) throw new Error(`${w} weibar is not a whole number of tinybars`)
  return w / WEIBAR_PER_TINYBAR
}
/** Balances from the relay are whole tinybars in practice; this floors for display/limits. */
export const weibarToTinybarFloor = (w: bigint): bigint => w / WEIBAR_PER_TINYBAR

/** Hedera entity id 0.0.N as its long-zero EVM address. */
export const entityToAddress = (num: number | bigint): `0x${string}` => `0x${BigInt(num).toString(16).padStart(40, '0')}`

/** SaucerSwap V1 on testnet (docs.saucerswap.finance, testnet contract list). */
export const SAUCERSWAP_TESTNET = {
  router: entityToAddress(19264), // 0.0.19264 SaucerSwapV1RouterV3
  whbar: entityToAddress(15058), // 0.0.15058 WHBAR token (router.whbar())
  tokens: {
    SAUCE: { address: entityToAddress(1183558), decimals: 6, id: '0.0.1183558' },
    USDC: { address: entityToAddress(5449), decimals: 6, id: '0.0.5449' },
  },
} as const

export const hashscanTx = (hash: string) => `https://hashscan.io/testnet/transaction/${hash}`
export const hashscanTopic = (topicId: string) => `https://hashscan.io/testnet/topic/${topicId}`
