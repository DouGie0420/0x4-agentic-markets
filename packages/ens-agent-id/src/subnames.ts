/**
 * Subnames for a .eth name's users on ENSv2 (420meme.eth on mainnet: every 0x4 user with an agent gets
 * `<name>.420meme.eth`), with the official contracts only (docs.ens.domains/ensv2):
 *
 *   setupSubnames   by the server's registrar key, once: a UserRegistry for the parent's subnames and one shared
 *                   PermissionedResolver, both through ENS's VerifiableFactory. The owner holds every role on both;
 *                   the registrar key gets only REGISTRAR + RENEW + SET_PARENT on the registry and only
 *                   SET_ADDRESS + SET_TEXT on the resolver (it can issue names and write their records, nothing else).
 *   ownerAttachTx   the one transaction the parent's owner signs: ETHRegistry.setSubregistry(parent, registry).
 *   issueSubname    by the registrar key, per user: register(label → the user's own wallet, with the token roles
 *                   that make it theirs: point it at another resolver, give it subnames, transfer it), then its
 *                   address and text records in the shared resolver, one multicall.
 *
 * Resolver roles in ENSv2 are per record type, not per name, so names in the shared resolver are written by the
 * registrar key; a user who wants to write their own records points their name at a resolver of their own (their
 * token carries ROLE_SET_RESOLVER).
 */
import { decodeEventLog, encodeFunctionData, getAddress, keccak256, labelhash, toHex, zeroAddress, type Account, type Address, type Chain, type Hex, type PublicClient, type Transport, type WalletClient } from 'viem'
import { FACTORY_ABI, REGISTRY_ABI, RESOLVER_ABI, ROLES, SUBNAME_TOKEN_ROLES, type EnsV2Deployment } from './contracts.js'
import { dnsEncode } from './records.js'

type Wallet = WalletClient<Transport, Chain, Account>
export interface Signer { wallet: Wallet; pub: PublicClient; log?: (line: string) => void; explorer?: string }

export const REGISTRAR_REGISTRY_ROLES = ROLES.REGISTRY.REGISTRAR | ROLES.REGISTRY.RENEW | ROLES.REGISTRY.SET_PARENT
export const REGISTRAR_RESOLVER_ROLES = ROLES.RESOLVER.SET_ADDRESS | ROLES.RESOLVER.SET_TEXT

async function send(c: Signer, label: string, tx: { to: Address; data: Hex }) {
  const hash = await c.wallet.sendTransaction({ ...tx, account: c.wallet.account, chain: c.wallet.chain })
  const r = await c.pub.waitForTransactionReceipt({ hash })
  c.log?.(`${label}: ${r.status} ${c.explorer ?? 'https://etherscan.io'}/tx/${hash}`)
  if (r.status !== 'success') throw new Error(`${label} reverted (${hash})`)
  return { hash, logs: r.logs as unknown as readonly { address: Address; data: Hex; topics: readonly Hex[] }[] }
}

async function deployProxy(c: Signer, ens: EnsV2Deployment, label: string, implementation: Address, salt: bigint, init: Hex): Promise<Address> {
  const r = await send(c, label, { to: ens.verifiableFactory, data: encodeFunctionData({ abi: FACTORY_ABI, functionName: 'deployProxy', args: [implementation, salt, init] }) })
  for (const log of r.logs) {
    if (log.address.toLowerCase() !== ens.verifiableFactory.toLowerCase()) continue
    try {
      const ev = decodeEventLog({ abi: FACTORY_ABI, data: log.data, topics: log.topics as [Hex, ...Hex[]] })
      if (ev.eventName === 'ProxyDeployed') return getAddress(ev.args.proxyAddress)
    } catch {}
  }
  throw new Error(`${label}: no ProxyDeployed event`)
}

export interface SubnameSetup { parent: string; registry: Address; resolver: Address; admin: Address; registrar: Address }

export async function setupSubnames(c: Signer, ens: EnsV2Deployment, p: { parent: string; admin: Address; nonce?: string }): Promise<SubnameSetup> {
  const registrar = c.wallet.account.address
  const salt = (what: string) => BigInt(keccak256(toHex(`420meme/${what}/${p.parent}/${p.admin.toLowerCase()}/${p.nonce ?? 0}`)))
  const registry = await deployProxy(c, ens, 'deploy UserRegistry', ens.userRegistryImpl, salt('registry'), encodeFunctionData({
    abi: REGISTRY_ABI, functionName: 'initialize', args: [[{ account: p.admin, roleBitmap: ROLES.ALL }, { account: registrar, roleBitmap: REGISTRAR_REGISTRY_ROLES }]],
  }))
  const resolver = await deployProxy(c, ens, 'deploy shared resolver', ens.permissionedResolverImpl, salt('resolver'), encodeFunctionData({
    abi: RESOLVER_ABI, functionName: 'initialize', args: [[{ account: p.admin, roleBitmap: ROLES.ALL }, { account: registrar, roleBitmap: REGISTRAR_RESOLVER_ROLES }], []],
  }))
  // The registry knows its place in the tree (canonical names).
  const label = p.parent.replace(/\.eth$/, '')
  await send(c, 'registry.setParent', { to: registry, data: encodeFunctionData({ abi: REGISTRY_ABI, functionName: 'setParent', args: [ens.ethRegistry, label] }) })
  return { parent: p.parent, registry, resolver, admin: p.admin, registrar }
}

/** The transaction the parent's owner signs (once): attach the registry under the parent name. */
export function ownerAttachTx(ens: EnsV2Deployment, parent: string, registry: Address): { to: Address; data: Hex } {
  const id = BigInt(labelhash(parent.replace(/\.eth$/, '')))
  return { to: ens.ethRegistry, data: encodeFunctionData({ abi: REGISTRY_ABI, functionName: 'setSubregistry', args: [id, registry] }) }
}

export async function attached(pub: PublicClient, ens: EnsV2Deployment, s: Pick<SubnameSetup, 'parent' | 'registry'>): Promise<boolean> {
  const sub = await pub.readContract({ address: ens.ethRegistry, abi: REGISTRY_ABI, functionName: 'getSubregistry', args: [s.parent.replace(/\.eth$/, '')] })
  return sub.toLowerCase() === s.registry.toLowerCase()
}

/** ENSIP-15-ish label rule for issued names: 3–32 lowercase letters, digits and single inner hyphens. */
export function validLabel(label: string): boolean {
  return /^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){2,31}$/.test(label)
}

export interface IssueParams { label: string; owner: Address; address: Address; texts?: Record<string, string>; expiry: bigint }

/** Is `label` free under the parent (never registered, or expired)? */
export async function subnameFree(pub: PublicClient, s: Pick<SubnameSetup, 'registry'>, label: string): Promise<boolean> {
  const st = await pub.readContract({ address: s.registry, abi: REGISTRY_ABI, functionName: 'getState', args: [BigInt(labelhash(label))] })
  return st.expiry === 0n || st.expiry <= BigInt(Math.floor(Date.now() / 1000))
}

export async function issueSubname(c: Signer, s: SubnameSetup, p: IssueParams): Promise<{ name: string; registerTx: Hex; recordsTx: Hex }> {
  if (!validLabel(p.label)) throw new Error(`invalid label ${p.label}`)
  const name = `${p.label}.${s.parent}`
  const reg = await send(c, `register ${name} → ${p.owner}`, {
    to: s.registry, data: encodeFunctionData({ abi: REGISTRY_ABI, functionName: 'register', args: [p.label, getAddress(p.owner), zeroAddress, s.resolver, SUBNAME_TOKEN_ROLES, p.expiry] }),
  })
  const n = dnsEncode(name)
  const calls: Hex[] = [
    encodeFunctionData({ abi: RESOLVER_ABI, functionName: 'setAddress', args: [n, 60n, getAddress(p.address)] }),
    // ENSIP-19 default EVM address: the same address on every EVM chain (Base, BNB, Arbitrum…).
    encodeFunctionData({ abi: RESOLVER_ABI, functionName: 'setAddress', args: [n, 0x80000000n, getAddress(p.address)] }),
    ...Object.entries(p.texts ?? {}).map(([k, v]) => encodeFunctionData({ abi: RESOLVER_ABI, functionName: 'setText', args: [n, k, v] })),
  ]
  const rec = await send(c, `records for ${name}`, { to: s.resolver, data: encodeFunctionData({ abi: RESOLVER_ABI, functionName: 'multicall', args: [calls] }) })
  return { name, registerTx: reg.hash, recordsTx: rec.hash }
}
