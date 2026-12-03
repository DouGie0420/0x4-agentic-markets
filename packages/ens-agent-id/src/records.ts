/**
 * What an AI Wallet agent publishes under its name, as resolver calls.
 *
 * The owner writes every record. The agent's own key is then granted exactly
 * one setter: `setText(<its name>, "agent-context", …)`. It can update its
 * status line, and nothing else: not its address, not its listed accounts,
 * not where it wants to be paid. That split is the point of using ENSv2's
 * PermissionedResolver (one resolver per agent, roles per record key).
 */
import { encodeFunctionData, getAddress, namehash, type Address, type Hex } from 'viem'
import { RESOLVER_ABI } from './contracts.js'
import {
  ACCOUNTS_CHAINS, AGENT_CONTEXT, accountProofKey, accountsKey, agentEndpointKey, consentTypedData, encodeAccounts, encodeChains, encodePaymentPreference,
  encodeProof, type PaymentAsset,
} from './ensip.js'

/** DNS wire format, the `bytes name` every ENSv2 setter and the Universal Resolver take. */
export function dnsEncode(name: string): Hex {
  const labels = name.split('.').filter(Boolean)
  const parts: number[] = []
  for (const l of labels) {
    const b = new TextEncoder().encode(l)
    if (b.length > 63) throw new Error(`label too long: ${l}`)
    parts.push(b.length, ...b)
  }
  parts.push(0)
  return `0x${parts.map((x) => x.toString(16).padStart(2, '0')).join('')}`
}

export interface AgentProfile {
  /** Full name, e.g. "satoshi.0x4agent.eth". */
  name: string
  /** The agent's spending address: the name's ETH address record (where it is paid). */
  address: Address
  /** ENSIP-26 agent-context: plain words, for people and other agents. */
  context: string
  endpoints?: Partial<Record<'mcp' | 'a2a' | 'web', string>>
  /** ENSIP-31: assets the agent wants to be paid in, most preferred chain first per asset. */
  payTo?: PaymentAsset[]
  /** ENSIP-25 registrations, as already-built keys (agentRegistrationKey). */
  registrations?: string[]
  /** Extra text records shown on the profile (description, url, avatar...). */
  text?: Record<string, string>
}

/** An account listed under ENSIP-28, with the consent its key signed. */
export interface ListedAccount {
  chainId: number
  address: Address
  expiresAt: bigint
  signature: Hex
}

/** Ask an account's key for its ENSIP-28 consent to be listed under `name`. */
export async function signConsent(
  signer: { address: Address; signTypedData: (args: ReturnType<typeof consentTypedData>) => Promise<Hex> },
  p: { name: string; recordsChainId: number; accountChainId: number; expiresAt: bigint },
): Promise<ListedAccount> {
  const signature = await signer.signTypedData(consentTypedData({ node: namehash(p.name), recordsChainId: p.recordsChainId, accountChainId: p.accountChainId, account: signer.address, expiresAt: p.expiresAt }))
  return { chainId: p.accountChainId, address: getAddress(signer.address), expiresAt: p.expiresAt, signature }
}

/** All owner-written records of an agent, as calldata for the resolver's initializer or multicall. */
export function agentRecordCalls(profile: AgentProfile, accounts: readonly ListedAccount[] = []): Hex[] {
  const name = dnsEncode(profile.name)
  const text = (key: string, value: string) => encodeFunctionData({ abi: RESOLVER_ABI, functionName: 'setText', args: [name, key, value] })
  const data = (key: string, value: Hex) => encodeFunctionData({ abi: RESOLVER_ABI, functionName: 'setData', args: [name, key, value] })
  const calls: Hex[] = [
    // ENSIP-1 / 9: coinType 60 = ETH; its address bytes are the 20-byte address.
    encodeFunctionData({ abi: RESOLVER_ABI, functionName: 'setAddress', args: [name, 60n, getAddress(profile.address)] }),
    text(AGENT_CONTEXT, profile.context),
  ]
  for (const [protocol, url] of Object.entries(profile.endpoints ?? {})) if (url) calls.push(text(agentEndpointKey(protocol), url))
  for (const key of profile.registrations ?? []) calls.push(text(key, '1'))
  for (const [key, value] of Object.entries(profile.text ?? {})) calls.push(text(key, value))
  if (profile.payTo?.length) calls.push(data('payment-preference', encodePaymentPreference(profile.payTo)))
  // ENSIP-28: per chain, the list, then one proof per listed account.
  const byChain = new Map<number, ListedAccount[]>()
  for (const a of accounts) byChain.set(a.chainId, [...(byChain.get(a.chainId) ?? []), a])
  for (const [chainId, list] of byChain) {
    calls.push(data(accountsKey(chainId), encodeAccounts(list.map((a) => a.address))))
    for (const a of list) calls.push(data(accountProofKey(chainId, a.address), encodeProof(a.expiresAt, a.signature)))
  }
  if (byChain.size) calls.push(data(ACCOUNTS_CHAINS, encodeChains([...byChain.keys()])))
  return calls
}

/** The one setter the agent's key may call: its own agent-context. Passed to grantSetterRoles. */
export function agentContextSetter(name: string): Hex {
  return encodeFunctionData({ abi: RESOLVER_ABI, functionName: 'setText', args: [dnsEncode(name), AGENT_CONTEXT, ''] })
}
