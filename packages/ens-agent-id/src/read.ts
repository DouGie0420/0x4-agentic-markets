/**
 * Reading an agent's identity, live, through ENSv2's Universal Resolver:
 * nothing is hard-coded but the Universal Resolver's address.
 *
 *   readAgent("satoshi.0x4agent.eth") ->
 *     address (ETH record), agent-context, endpoints, payment preferences,
 *     listed accounts with each ENSIP-28 consent verified (ecrecover for EOAs,
 *     ERC-1271 for contracts on the account's own chain when a client is given).
 *
 * Also used by the wallet to accept `name.eth` in address fields: `resolveAddress`.
 */
import {
  decodeFunctionResult, encodeFunctionData, hashTypedData, isAddress, namehash, parseAbi, zeroAddress, type Address, type Hex, type PublicClient,
} from 'viem'
import { RESOLVER_ABI, SEPOLIA_ENSV2, UNIVERSAL_RESOLVER_ABI } from './contracts.js'
import {
  ACCOUNTS_CHAINS, AGENT_CONTEXT, accountProofKey, accountsKey, agentEndpointKey, consentTypedData, decodeAccounts, decodePaymentPreference, decodeProof, TWO_YEARS,
  verifyEoaProof, type PaymentAsset,
} from './ensip.js'
import { dnsEncode } from './records.js'

export interface VerifiedAccount { chainId: number; address: Address; verified: boolean; reason?: string; expiresAt?: bigint }

export interface AgentIdentity {
  name: string
  resolver: Address
  address: Address | null
  context: string | null
  endpoints: Partial<Record<'mcp' | 'a2a' | 'web', string>>
  payTo: PaymentAsset[] | null
  accounts: VerifiedAccount[]
  text: Record<string, string>
}

const ERC1271 = parseAbi(['function isValidSignature(bytes32 hash, bytes signature) view returns (bytes4)'])

export interface ReadOptions {
  universalResolver?: Address
  /** The chain the records live on (for the ENSIP-28 domain). */
  recordsChainId?: number
  /** Clients for other chains, to check contract accounts with ERC-1271. */
  clientsByChain?: Record<number, PublicClient>
  extraText?: string[]
  now?: () => bigint
}

/** One call through the Universal Resolver; null when the name has no resolver or the record reverts. */
async function resolveCall(pub: PublicClient, ur: Address, name: string, data: Hex): Promise<{ result: Hex; resolver: Address } | null> {
  try {
    const [result, resolver] = await pub.readContract({ address: ur, abi: UNIVERSAL_RESOLVER_ABI, functionName: 'resolve', args: [dnsEncode(name), data] })
    return { result, resolver }
  } catch {
    return null
  }
}

export async function readText(pub: PublicClient, name: string, key: string, ur: Address = SEPOLIA_ENSV2.universalResolver): Promise<string | null> {
  const r = await resolveCall(pub, ur, name, encodeFunctionData({ abi: RESOLVER_ABI, functionName: 'text', args: [namehash(name), key] }))
  if (!r) return null
  const v = decodeFunctionResult({ abi: RESOLVER_ABI, functionName: 'text', data: r.result })
  return v === '' ? null : v
}

export async function readData(pub: PublicClient, name: string, key: string, ur: Address = SEPOLIA_ENSV2.universalResolver): Promise<Hex | null> {
  const r = await resolveCall(pub, ur, name, encodeFunctionData({ abi: RESOLVER_ABI, functionName: 'data', args: [namehash(name), key] }))
  if (!r) return null
  const v = decodeFunctionResult({ abi: RESOLVER_ABI, functionName: 'data', data: r.result })
  return v === '0x' ? null : v
}

/** `name.eth` -> its ETH address, for the wallet's send field. Null when unset. */
export async function resolveAddress(pub: PublicClient, name: string, ur: Address = SEPOLIA_ENSV2.universalResolver): Promise<Address | null> {
  const r = await resolveCall(pub, ur, name, encodeFunctionData({ abi: RESOLVER_ABI, functionName: 'addr', args: [namehash(name)] }))
  if (!r) return null
  const a = decodeFunctionResult({ abi: RESOLVER_ABI, functionName: 'addr', data: r.result })
  return a === zeroAddress ? null : a
}

/** What the wallet accepts in an address field: a 0x address, or an ENS name that resolves. */
export async function parseRecipient(pub: PublicClient, input: string, ur?: Address): Promise<{ address: Address; name?: string } | { error: string }> {
  const s = input.trim()
  if (isAddress(s)) return { address: s }
  if (!/^([a-z0-9-]+\.)+eth$/i.test(s)) return { error: 'Not an address or ENS name' }
  const a = await resolveAddress(pub, s.toLowerCase(), ur)
  return a ? { address: a, name: s.toLowerCase() } : { error: `${s} has no address` }
}

export async function readAgent(pub: PublicClient, name: string, opts: ReadOptions = {}): Promise<AgentIdentity | null> {
  const ur = opts.universalResolver ?? SEPOLIA_ENSV2.universalResolver
  const recordsChainId = opts.recordsChainId ?? SEPOLIA_ENSV2.chainId
  const node = namehash(name)
  const probe = await resolveCall(pub, ur, name, encodeFunctionData({ abi: RESOLVER_ABI, functionName: 'text', args: [node, AGENT_CONTEXT] }))
  if (!probe) return null
  const textKeys = ['description', 'url', 'avatar', ...(opts.extraText ?? [])]
  const [address, context, mcp, a2a, web, pay, chainsRaw, ...extra] = await Promise.all([
    resolveAddress(pub, name, ur),
    readText(pub, name, AGENT_CONTEXT, ur),
    readText(pub, name, agentEndpointKey('mcp'), ur),
    readText(pub, name, agentEndpointKey('a2a'), ur),
    readText(pub, name, agentEndpointKey('web'), ur),
    readData(pub, name, 'payment-preference', ur),
    readData(pub, name, ACCOUNTS_CHAINS, ur),
    ...textKeys.map((k) => readText(pub, name, k, ur)),
  ])
  const text: Record<string, string> = {}
  textKeys.forEach((k, i) => {
    const v = extra[i]
    if (v) text[k] = v
  })

  // ENSIP-28: the chains come from accounts-chains (or the caller), then each listing and each proof.
  const chains: number[] = []
  if (chainsRaw && chainsRaw.length > 2) for (let i = 0; i < (chainsRaw.length - 2) / 64; i++) chains.push(Number(BigInt(`0x${chainsRaw.slice(2 + i * 64, 66 + i * 64)}`)))
  const now = (opts.now ?? (() => BigInt(Math.floor(Date.now() / 1000))))()
  const accounts: VerifiedAccount[] = []
  for (const chainId of chains) {
    const listRaw = await readData(pub, name, accountsKey(chainId), ur)
    let list: Address[] = []
    try {
      list = listRaw ? decodeAccounts(listRaw) : []
    } catch {
      continue
    }
    const proofs = await Promise.all(list.map((a) => readData(pub, name, accountProofKey(chainId, a), ur)))
    for (let i = 0; i < list.length; i++) {
      const account = list[i]!
      const proof = proofs[i] ?? undefined
      const check = await verifyAccount({ node, recordsChainId, chainId, account, proof, now, client: opts.clientsByChain?.[chainId] })
      accounts.push({ chainId, address: account, ...check })
    }
  }

  return {
    name,
    resolver: probe.resolver,
    address,
    context,
    endpoints: { ...(mcp ? { mcp } : {}), ...(a2a ? { a2a } : {}), ...(web ? { web } : {}) },
    payTo: pay ? decodePaymentPreference(pay) : null,
    accounts,
    text,
  }
}

/** ENSIP-28 step 4: ERC-1271 first when the account has code on its chain, otherwise ecrecover. */
async function verifyAccount(p: { node: Hex; recordsChainId: number; chainId: number; account: Address; proof: Hex | undefined; now: bigint; client: PublicClient | undefined }): Promise<{ verified: boolean; reason?: string; expiresAt?: bigint }> {
  let expiresAt: bigint | undefined
  try {
    if (p.proof) expiresAt = decodeProof(p.proof).expiresAt
  } catch {}
  const code = p.client ? await p.client.getCode({ address: p.account }).catch(() => undefined) : undefined
  if (code && code !== '0x' && p.proof) {
    const d = decodeProof(p.proof)
    if (d.expiresAt === 0n || p.now >= d.expiresAt || d.expiresAt - p.now > TWO_YEARS || d.signature === '0x') return { verified: false, reason: 'proof window or signature invalid', ...(expiresAt ? { expiresAt } : {}) }
    const digest = hashTypedData(consentTypedData({ node: p.node, recordsChainId: p.recordsChainId, accountChainId: p.chainId, account: p.account, expiresAt: d.expiresAt }))
    try {
      const magic = await p.client!.readContract({ address: p.account, abi: ERC1271, functionName: 'isValidSignature', args: [digest, d.signature] })
      return magic === '0x1626ba7e' ? { verified: true, expiresAt: d.expiresAt } : { verified: false, reason: 'ERC-1271 refused', expiresAt: d.expiresAt }
    } catch {
      return { verified: false, reason: 'ERC-1271 call failed', expiresAt: d.expiresAt }
    }
  }
  const r = await verifyEoaProof({ node: p.node, recordsChainId: p.recordsChainId, accountChainId: p.chainId, account: p.account, proof: p.proof, now: p.now })
  return r.ok ? { verified: true, ...(expiresAt ? { expiresAt } : {}) } : { verified: false, reason: r.reason, ...(expiresAt ? { expiresAt } : {}) }
}
