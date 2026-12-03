/**
 * The on-chain steps, ENSv2 on Sepolia:
 *
 *   setupParent      once for 0x4: a UserRegistry for the agents' subnames,
 *                    a resolver for the parent name, then commit -> wait ->
 *                    register "<label>.eth" in MockUSDC, and point the registry
 *                    back at its parent.
 *   createAgentName  per AI Wallet: a resolver of its own (records written in
 *                    the initializer, owner holds every role), the agent key
 *                    granted only setText(agent-context), then the subname in
 *                    the UserRegistry, owned by the wallet's owner.
 *   setAgentContext  the agent, with its own key, updating its status.
 */
import {
  decodeEventLog, encodeFunctionData, keccak256, toHex, zeroAddress, type Account, type Address, type Chain, type Hex, type PublicClient, type Transport, type WalletClient,
} from 'viem'
import { ETH_REGISTRAR_ABI, ERC20_ABI, FACTORY_ABI, REGISTRY_ABI, RESOLVER_ABI, ROLES, SEPOLIA_ENSV2, SUBNAME_TOKEN_ROLES } from './contracts.js'
import { AGENT_CONTEXT } from './ensip.js'
import { agentContextSetter, agentRecordCalls, dnsEncode, type AgentProfile, type ListedAccount } from './records.js'

type Wallet = WalletClient<Transport, Chain, Account>
export interface Clients { wallet: Wallet; pub: PublicClient; log?: (line: string) => void }
const ENS = SEPOLIA_ENSV2

async function send(c: Clients, label: string, tx: { to: Address; data: Hex }): Promise<{ hash: Hex; logs: readonly { address: Address; data: Hex; topics: readonly Hex[] }[] }> {
  const hash = await c.wallet.sendTransaction({ ...tx, account: c.wallet.account, chain: c.wallet.chain })
  const r = await c.pub.waitForTransactionReceipt({ hash })
  c.log?.(`${label}: ${r.status} https://sepolia.etherscan.io/tx/${hash}`)
  if (r.status !== 'success') throw new Error(`${label} reverted (${hash})`)
  return { hash, logs: r.logs as never }
}

/** Deploys a proxy through ENS's VerifiableFactory and returns its address from the ProxyDeployed event. */
async function deployProxy(c: Clients, label: string, implementation: Address, salt: bigint, init: Hex): Promise<Address> {
  const r = await send(c, label, { to: ENS.verifiableFactory, data: encodeFunctionData({ abi: FACTORY_ABI, functionName: 'deployProxy', args: [implementation, salt, init] }) })
  for (const log of r.logs) {
    if (log.address.toLowerCase() !== ENS.verifiableFactory) continue
    try {
      const ev = decodeEventLog({ abi: FACTORY_ABI, data: log.data, topics: log.topics as [Hex, ...Hex[]] })
      if (ev.eventName === 'ProxyDeployed') return ev.args.proxyAddress
    } catch {}
  }
  throw new Error(`${label}: no ProxyDeployed event`)
}

const saltOf = (purpose: string, owner: Address, nonce: string | number = 0) => BigInt(keccak256(toHex(`0x4/${purpose}/${owner.toLowerCase()}/${nonce}`)))

export async function deployResolver(c: Clients, p: { owner: Address; calls: Hex[]; salt: bigint; label?: string }): Promise<Address> {
  const init = encodeFunctionData({ abi: RESOLVER_ABI, functionName: 'initialize', args: [[{ account: p.owner, roleBitmap: ROLES.ALL }], p.calls] })
  return deployProxy(c, p.label ?? 'deploy resolver', ENS.permissionedResolverImpl, p.salt, init)
}

export async function deployUserRegistry(c: Clients, p: { owner: Address; salt: bigint }): Promise<Address> {
  const init = encodeFunctionData({ abi: REGISTRY_ABI, functionName: 'initialize', args: [[{ account: p.owner, roleBitmap: ROLES.ALL }]] })
  return deployProxy(c, 'deploy UserRegistry', ENS.userRegistryImpl, p.salt, init)
}

export interface ParentSetup { name: string; registry: Address; resolver: Address; registerTx: Hex; expiry: bigint }

/** Registers `<label>.eth` on Sepolia ENSv2 with a fresh UserRegistry as its subregistry. */
export async function setupParent(c: Clients, p: { label: string; profile: Omit<AgentProfile, 'name'>; durationSec?: bigint; nonce?: string }): Promise<ParentSetup> {
  const owner = c.wallet.account.address
  const name = `${p.label}.eth`
  const duration = p.durationSec ?? 365n * 86_400n
  if (!(await c.pub.readContract({ address: ENS.ethRegistrar, abi: ETH_REGISTRAR_ABI, functionName: 'isAvailable', args: [p.label] }))) throw new Error(`${name} is not available`)
  const [base, premium] = await c.pub.readContract({ address: ENS.ethRegistrar, abi: ETH_REGISTRAR_ABI, functionName: 'getRegisterPrice', args: [p.label, duration, ENS.mockUsdc] })
  const price = base + premium
  c.log?.(`${name}: ${price} MockUSDC units for ${duration / 86_400n} days`)

  const registry = await deployUserRegistry(c, { owner, salt: saltOf('registry', owner, p.nonce ?? p.label) })
  const resolver = await deployResolver(c, { owner, calls: agentRecordCalls({ ...p.profile, name }), salt: saltOf('parent-resolver', owner, p.nonce ?? p.label), label: 'deploy parent resolver' })

  // MockUSDC has a public mint on Sepolia; pay with exactly the price.
  await send(c, 'mint MockUSDC', { to: ENS.mockUsdc, data: encodeFunctionData({ abi: ERC20_ABI, functionName: 'mint', args: [owner, price] }) })
  await send(c, 'approve MockUSDC', { to: ENS.mockUsdc, data: encodeFunctionData({ abi: ERC20_ABI, functionName: 'approve', args: [ENS.ethRegistrar, price] }) })

  const secret = keccak256(toHex(`0x4/secret/${owner}/${p.label}/${Date.now()}/${Math.random()}`))
  const referrer = `0x${'00'.repeat(32)}` as Hex
  const commitment = await c.pub.readContract({ address: ENS.ethRegistrar, abi: ETH_REGISTRAR_ABI, functionName: 'makeCommitment', args: [p.label, owner, secret, registry, resolver, duration, referrer] })
  await send(c, 'commit', { to: ENS.ethRegistrar, data: encodeFunctionData({ abi: ETH_REGISTRAR_ABI, functionName: 'commit', args: [commitment] }) })
  const wait = Number(await c.pub.readContract({ address: ENS.ethRegistrar, abi: ETH_REGISTRAR_ABI, functionName: 'MIN_COMMITMENT_AGE' })) + 15
  c.log?.(`waiting ${wait}s (commit-reveal)`)
  await new Promise((r) => setTimeout(r, wait * 1000))
  const reg = await send(c, `register ${name}`, { to: ENS.ethRegistrar, data: encodeFunctionData({ abi: ETH_REGISTRAR_ABI, functionName: 'register', args: [p.label, owner, secret, registry, resolver, duration, ENS.mockUsdc, referrer] }) })

  // The subregistry knows its place in the tree (used for canonical names / reverse lookups).
  await send(c, 'registry.setParent', { to: registry, data: encodeFunctionData({ abi: REGISTRY_ABI, functionName: 'setParent', args: [ENS.ethRegistry, p.label] }) })
  const block = await c.pub.getBlock()
  return { name, registry, resolver, registerTx: reg.hash, expiry: block.timestamp + duration }
}

export interface AgentName { name: string; resolver: Address; registerTx: Hex }

/** Gives one AI Wallet its subname: own resolver with all records, agent key limited to agent-context. */
export async function createAgentName(
  c: Clients,
  p: { registry: Address; parent: string; label: string; owner?: Address; agentKey: Address; profile: Omit<AgentProfile, 'name'>; accounts?: ListedAccount[]; expiry: bigint },
): Promise<AgentName> {
  const owner = p.owner ?? c.wallet.account.address
  const name = `${p.label}.${p.parent}`
  if (c.wallet.account.address.toLowerCase() !== owner.toLowerCase()) throw new Error('The signer must be the owner: it grants the agent its role')
  const resolver = await deployResolver(c, { owner, calls: agentRecordCalls({ ...p.profile, name }, p.accounts), salt: saltOf('agent-resolver', owner, name), label: `deploy resolver for ${name}` })
  await send(c, `grant agent ${p.agentKey} setText(agent-context) only`, { to: resolver, data: encodeFunctionData({ abi: RESOLVER_ABI, functionName: 'grantSetterRoles', args: [agentContextSetter(name), p.agentKey] }) })
  const reg = await send(c, `register ${name}`, { to: p.registry, data: encodeFunctionData({ abi: REGISTRY_ABI, functionName: 'register', args: [p.label, owner, zeroAddress, resolver, SUBNAME_TOKEN_ROLES, p.expiry] }) })
  return { name, resolver, registerTx: reg.hash }
}

/** The agent updates its own status line with its own key (the only record it may change). */
export async function setAgentContext(c: Clients, p: { resolver: Address; name: string; context: string }): Promise<Hex> {
  const r = await send(c, `agent sets ${AGENT_CONTEXT}`, { to: p.resolver, data: encodeFunctionData({ abi: RESOLVER_ABI, functionName: 'setText', args: [dnsEncode(p.name), AGENT_CONTEXT, p.context] }) })
  return r.hash
}
