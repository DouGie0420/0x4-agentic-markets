/**
 * Writes docs/owner/tx.json for the owner's one-transaction page (docs/owner/index.html): the attach transaction and
 * the read-only checks the page runs before letting the owner sign (all calldata precomputed here, no libraries there).
 *   NET=mainnet PARENT=420meme.eth npx tsx packages/ens-agent-id/scripts/owner-page.ts
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { encodeFunctionData, labelhash, type Address } from 'viem'
import { MAINNET_ENSV2, REGISTRY_ABI, ROLES, SEPOLIA_ENSV2 } from '../src/contracts.js'
import { ownerAttachTx, REGISTRAR_REGISTRY_ROLES, REGISTRAR_RESOLVER_ROLES } from '../src/subnames.js'
import { parseAbi } from 'viem'

const NET = process.env.NET === 'mainnet' ? 'mainnet' : 'sepolia'
const ens = NET === 'mainnet' ? MAINNET_ENSV2 : SEPOLIA_ENSV2
const PARENT = process.env.PARENT ?? '420meme.eth'
const s = JSON.parse(readFileSync(new URL(`../deployments/subnames-${NET}-${PARENT.replace(/\.eth$/, '')}.json`, import.meta.url), 'utf8')) as { registry: Address; resolver: Address; admin: Address; registrar: Address }
const EAC = parseAbi(['function hasRootRoles(uint256 roleBitmap, address account) view returns (bool)'])
const has = (to: Address, roles: bigint, who: Address) => ({ to, data: encodeFunctionData({ abi: EAC, functionName: 'hasRootRoles', args: [roles, who] }) })
const IMPL_SLOT = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc'
const out = {
  net: NET, chainIdHex: NET === 'mainnet' ? '0x1' : '0xaa36a7', rpc: NET === 'mainnet' ? 'https://ethereum-rpc.publicnode.com' : 'https://ethereum-sepolia-rpc.publicnode.com',
  explorer: NET === 'mainnet' ? 'https://etherscan.io' : 'https://sepolia.etherscan.io', parent: PARENT, ...s,
  attach: ownerAttachTx(ens, PARENT, s.registry),
  getSubregistry: { to: ens.ethRegistry, data: encodeFunctionData({ abi: REGISTRY_ABI, functionName: 'getSubregistry', args: [PARENT.replace(/\.eth$/, '')] }) },
  parentOwner: { to: ens.ethRegistry, data: encodeFunctionData({ abi: REGISTRY_ABI, functionName: 'getState', args: [BigInt(labelhash(PARENT.replace(/\.eth$/, '')))] }) },
  implSlot: IMPL_SLOT, registryImpl: ens.userRegistryImpl, resolverImpl: ens.permissionedResolverImpl,
  checks: [
    { label: 'You hold every role on the subname registry', call: has(s.registry, ROLES.ALL, s.admin), expect: true },
    { label: 'You hold every role on the shared resolver', call: has(s.resolver, ROLES.ALL, s.admin), expect: true },
    { label: 'The server key can issue and renew names', call: has(s.registry, REGISTRAR_REGISTRY_ROLES, s.registrar), expect: true },
    { label: 'The server key cannot grant itself registry roles', call: has(s.registry, ROLES.admin(ROLES.REGISTRY.REGISTRAR), s.registrar), expect: false },
    { label: 'The server key can write address and text records', call: has(s.resolver, REGISTRAR_RESOLVER_ROLES, s.registrar), expect: true },
    { label: 'The server key cannot grant itself resolver roles', call: has(s.resolver, ROLES.admin(ROLES.RESOLVER.SET_ADDRESS), s.registrar), expect: false },
  ],
}
writeFileSync(new URL('../../../docs/owner/tx.json', import.meta.url), JSON.stringify(out, (_k, v) => (typeof v === 'bigint' ? v.toString() : v), 2))
console.log('docs/owner/tx.json written for', NET, PARENT)
