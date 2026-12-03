/**
 * Encoders and decoders for the agent records, straight from the ENSIPs:
 *
 *   ENSIP-26  text  agent-context, agent-endpoint[<protocol>]
 *   ENSIP-25  text  agent-registration[<ERC-7930 registry>][<agentId>] = "1"
 *   ENSIP-28  data  accounts[<chainId>]            = abi.encode(address...)
 *             data  accounts[<chainId>][<account>] = abi.encode(uint256 expiresAt, bytes sig)
 *                   sig = EIP-712 Consent(node, accountChainId, account, expiresAt),
 *                   domain {name "ENS Name Owned Accounts", version "1", chainId}
 *   ENSIP-31  data  payment-preference = ERC-7930 entries concatenated
 *
 * Pure functions; tests check them against the ENSIPs' own examples.
 */
import {
  bytesToHex, concat, decodeAbiParameters, encodeAbiParameters, getAddress, hexToBytes, isAddressEqual, numberToHex, parseAbiParameters,
  recoverTypedDataAddress, size, slice, type Address, type Hex,
} from 'viem'

// ---------------------------------------------------------------- ERC-7930

/** ERC-7930 v1 Interoperable Address for an EIP-155 chain; no address = the chain identifier (its native asset). */
export function erc7930(chainId: number | bigint, address?: Address): Hex {
  const ref = chainRef(BigInt(chainId))
  const addr = address ? hexToBytes(getAddress(address)) : new Uint8Array()
  return concat(['0x0001', '0x0000', numberToHex(size(ref), { size: 1 }), ref, numberToHex(addr.length, { size: 1 }), bytesToHex(addr)].filter((x) => x !== '0x') as Hex[])
}

function chainRef(id: bigint): Hex {
  if (id <= 0n) throw new Error('chain id must be positive')
  let hex = id.toString(16)
  if (hex.length % 2) hex = `0${hex}`
  return `0x${hex}`
}

export interface Erc7930 { chainId: bigint; address?: Address; bytes: number }

/** Reads one ERC-7930 v1 EIP-155 entry at `offset`; throws on anything malformed. */
export function readErc7930(data: Hex, offset = 0): Erc7930 {
  const b = hexToBytes(data)
  const need = (n: number) => {
    if (offset + n > b.length) throw new Error('ERC-7930 entry is truncated')
  }
  need(6)
  const version = (b[offset]! << 8) | b[offset + 1]!
  const chainType = (b[offset + 2]! << 8) | b[offset + 3]!
  if (version !== 1) throw new Error(`ERC-7930 version ${version} is not supported`)
  if (chainType !== 0) throw new Error('Only EIP-155 chains are supported')
  const refLen = b[offset + 4]!
  need(5 + refLen + 1)
  if (refLen === 0) throw new Error('An entry must name its chain')
  let chainId = 0n
  for (let i = 0; i < refLen; i++) chainId = (chainId << 8n) | BigInt(b[offset + 5 + i]!)
  const addrLen = b[offset + 5 + refLen]!
  if (addrLen !== 0 && addrLen !== 20) throw new Error('An EVM address must be 20 bytes')
  need(6 + refLen + addrLen)
  const start = offset + 6 + refLen
  const address = addrLen ? getAddress(bytesToHex(b.slice(start, start + 20))) : undefined
  return { chainId, ...(address ? { address } : {}), bytes: 6 + refLen + addrLen }
}

// ---------------------------------------------------------------- ENSIP-31

export interface PaymentAsset { chainId: number | bigint; token?: Address }

export function encodePaymentPreference(assets: readonly PaymentAsset[]): Hex {
  if (assets.length === 0) return '0x'
  return concat(assets.map((a) => erc7930(a.chainId, a.token)))
}

/** The whole record or nothing: one malformed entry and the record is ignored (ENSIP-31 Parsing). */
export function decodePaymentPreference(value: Hex): PaymentAsset[] | null {
  const out: PaymentAsset[] = []
  const n = size(value)
  try {
    for (let off = 0; off < n; ) {
      const e = readErc7930(value, off)
      out.push({ chainId: e.chainId, ...(e.address ? { token: e.address } : {}) })
      off += e.bytes
    }
  } catch {
    return null
  }
  return out
}

// ---------------------------------------------------------------- ENSIP-25 / 26

export const AGENT_CONTEXT = 'agent-context'
export const agentEndpointKey = (protocol: 'mcp' | 'a2a' | 'web' | (string & {})) => `agent-endpoint[${protocol}]`
export function agentRegistrationKey(registry: { chainId: number; address: Address }, agentId: string | bigint): string {
  const id = String(agentId)
  if (/[[\]]/.test(id)) throw new Error('agentId must not contain [ or ]')
  return `agent-registration[${erc7930(registry.chainId, registry.address)}][${id}]`
}

// ---------------------------------------------------------------- ENSIP-28

export const accountsKey = (chainId: number | bigint) => `accounts[${BigInt(chainId).toString(10)}]`
export const accountProofKey = (chainId: number | bigint, account: Address) => `accounts[${BigInt(chainId).toString(10)}][${account.toLowerCase()}]`
export const ACCOUNTS_CHAINS = 'accounts-chains'

export const encodeAccounts = (accounts: readonly Address[]): Hex => (accounts.length ? encodeAbiParameters(accounts.map(() => ({ type: 'address' })), accounts) : '0x')
export function decodeAccounts(value: Hex): Address[] {
  const n = size(value)
  if (n % 32 !== 0) throw new Error('accounts value is not whole 32-byte words')
  return Array.from({ length: n / 32 }, (_, i) => getAddress(slice(value, i * 32 + 12, i * 32 + 32)))
}
export const encodeChains = (chainIds: readonly (number | bigint)[]): Hex => (chainIds.length ? encodeAbiParameters(chainIds.map(() => ({ type: 'uint256' })), chainIds.map(BigInt)) : '0x')

const PROOF = parseAbiParameters('uint256 expiresAt, bytes signature')
export const encodeProof = (expiresAt: bigint, signature: Hex): Hex => encodeAbiParameters(PROOF, [expiresAt, signature])
export function decodeProof(value: Hex): { expiresAt: bigint; signature: Hex } {
  const [expiresAt, signature] = decodeAbiParameters(PROOF, value)
  return { expiresAt, signature }
}

export const CONSENT_TYPES = {
  Consent: [
    { name: 'node', type: 'bytes32' },
    { name: 'accountChainId', type: 'uint256' },
    { name: 'account', type: 'address' },
    { name: 'expiresAt', type: 'uint256' },
  ],
} as const

/** The EIP-712 message an account signs to consent to being listed under a name. */
export function consentTypedData(p: { node: Hex; recordsChainId: number; accountChainId: number | bigint; account: Address; expiresAt: bigint }) {
  return {
    domain: { name: 'ENS Name Owned Accounts', version: '1', chainId: p.recordsChainId },
    types: CONSENT_TYPES,
    primaryType: 'Consent' as const,
    message: { node: p.node, accountChainId: BigInt(p.accountChainId), account: getAddress(p.account), expiresAt: p.expiresAt },
  }
}

export const TWO_YEARS = 2n * 365n * 86_400n + 86_400n

export type ProofCheck = { ok: true } | { ok: false; reason: string }

/**
 * ENSIP-28 Verification, steps 3-4, for an EOA (ecrecover). Contract accounts need an
 * ERC-1271 call and are handled by the reader (read.ts), which has a client.
 */
export async function verifyEoaProof(p: { node: Hex; recordsChainId: number; accountChainId: number | bigint; account: Address; proof: Hex | undefined; now: bigint }): Promise<ProofCheck> {
  if (!p.proof || p.proof === '0x') return { ok: false, reason: 'no proof record' }
  let d: { expiresAt: bigint; signature: Hex }
  try {
    d = decodeProof(p.proof)
  } catch {
    return { ok: false, reason: 'proof record is malformed' }
  }
  if (d.expiresAt === 0n) return { ok: false, reason: 'expiresAt is zero' }
  if (d.signature === '0x') return { ok: false, reason: 'empty signature' }
  if (p.now >= d.expiresAt) return { ok: false, reason: 'proof has expired' }
  if (d.expiresAt - p.now > TWO_YEARS) return { ok: false, reason: 'proof is valid for more than two years' }
  try {
    const signer = await recoverTypedDataAddress({ ...consentTypedData({ ...p, expiresAt: d.expiresAt }), signature: d.signature })
    if (isAddressEqual(signer, p.account) && signer !== '0x0000000000000000000000000000000000000000') return { ok: true }
    return { ok: false, reason: `signed by ${signer}, not the account` }
  } catch {
    return { ok: false, reason: 'signature cannot be recovered' }
  }
}
