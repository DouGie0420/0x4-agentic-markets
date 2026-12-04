/**
 * ENSv2 on Sepolia. Addresses from ensdomains/contracts-v2, tag
 * `v2-mainnet-deployment-1`, contracts/deployments/sepolia/*.json (the
 * deployment the ENS app and the ENS hackathon brief point at). Each was
 * checked to have code on Sepolia on 2026-12-04.
 */
import { parseAbi, type Address } from 'viem'

export const SEPOLIA_ENSV2 = {
  chainId: 11155111,
  ethRegistrar: '0xf633e7fc17e2bbe0d0965d18ec1821dcb754a3d3',
  ethRegistry: '0xd4ebcbbdf463c9c45784603db0ddd499bc44a8b4',
  universalResolver: '0x24e1d8e068620b647ca097f961a61055f4f42d72',
  verifiableFactory: '0xda70306c98e97ece36f997a21368e53298572991',
  permissionedResolverImpl: '0x115eb53f0c60696633855f90b138178fb40b2b2c',
  userRegistryImpl: '0x9bd8a88719068d09ecee662f36c0e3856708366a',
  mockUsdc: '0x240b0316df57887dbbe58b586508b19e633a14aa',
} as const satisfies Record<string, Address | number>

/**
 * ENSv2 on Ethereum mainnet: docs.ens.domains/learn/deployments (ENSv2 table), checked to have code on mainnet
 * on 2026-12-04. 420meme.eth is registered here (ETHRegistry owner = the owner's EOA).
 */
export const MAINNET_ENSV2 = {
  chainId: 1,
  ethRegistrar: '0xd6d8369e55c94ae8afa714e6cf7ab5be54d5cc81',
  ethRegistry: '0xf60aba43e1f7f3dab1186ff03b561401c9df85e2',
  universalResolver: '0xeeeeeeee14d718c2b47d9923deab1335e144eeee',
  verifiableFactory: '0x77510ba162dfea3d8989e3f0928a691b345730d2',
  permissionedResolverImpl: '0x565b0f456a04ac9b48758190e90030623cff57c5',
  userRegistryImpl: '0xfaa23592aca10a6d8875b18ea86954e8eb6d8d72',
} as const satisfies Record<string, Address | number>

export type EnsV2Deployment = { chainId: number; ethRegistry: Address; universalResolver: Address; verifiableFactory: Address; permissionedResolverImpl: Address; userRegistryImpl: Address }

/** EnhancedAccessControl role bits (contracts-v2 script/deploy-constants.ts). */
export const ROLES = {
  ALL: 0x1111111111111111111111111111111111111111111111111111111111111111n,
  // contracts-v2 RegistryRolesLib / PermissionedResolverLib (tag v2-mainnet-deployment-1)
  REGISTRY: { REGISTRAR: 1n << 0n, REGISTER_RESERVED: 1n << 4n, SET_PARENT: 1n << 8n, UNREGISTER: 1n << 12n, RENEW: 1n << 16n, SET_SUBREGISTRY: 1n << 20n, SET_RESOLVER: 1n << 24n, CAN_TRANSFER: 1n << 28n },
  RESOLVER: { SET_ADDRESS: 1n << 0n, SET_TEXT: 1n << 4n, SET_DATA: 1n << 24n, LINK: 1n << 28n },
  admin: (r: bigint) => r << 128n,
} as const

/** The roles a subname's owner gets on its token: point it at a resolver or a subregistry, and hand those rights on. */
export const SUBNAME_TOKEN_ROLES =
  ROLES.REGISTRY.SET_RESOLVER | ROLES.admin(ROLES.REGISTRY.SET_RESOLVER) | ROLES.REGISTRY.SET_SUBREGISTRY | ROLES.admin(ROLES.REGISTRY.SET_SUBREGISTRY) | ROLES.admin(ROLES.REGISTRY.CAN_TRANSFER)

export const ETH_REGISTRAR_ABI = parseAbi([
  'function isAvailable(string label) view returns (bool)',
  'function getRegisterPrice(string label, uint64 duration, address paymentToken) view returns (uint256 base, uint256 premium)',
  'function makeCommitment(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, bytes32 referrer) pure returns (bytes32)',
  'function commit(bytes32 commitment)',
  'function register(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, address paymentToken, bytes32 referrer) returns (uint256 tokenId)',
  'function MIN_COMMITMENT_AGE() view returns (uint64)',
])

export const REGISTRY_ABI = parseAbi([
  'function initialize((address account, uint256 roleBitmap)[] grants)',
  'function register(string label, address owner, address registry, address resolver, uint256 roleBitmap, uint64 expiry) returns (uint256 tokenId)',
  'function setParent(address parent, string label)',
  'function getParent() view returns (address parent, string label)',
  'function getSubregistry(string label) view returns (address)',
  'function getResolver(string label) view returns (address)',
  'function ownerOf(uint256 tokenId) view returns (address)',
  'function getState(uint256 anyId) view returns ((uint8 status, uint64 expiry, address latestOwner, uint256 tokenId, uint256 resource) state)',
  'function setResolver(uint256 anyId, address resolver)',
  'function setSubregistry(uint256 anyId, address subregistry)',
  'function grantRootRoles(uint256 roleBitmap, address account) returns (bool)',
  'function hasRootRoles(uint256 roleBitmap, address account) view returns (bool)',
  'function renew(uint256 anyId, uint64 newExpiry)',
])

export const RESOLVER_ABI = parseAbi([
  'function initialize((address account, uint256 roleBitmap)[] grants, bytes[] calls)',
  'function setAddress(bytes name, uint256 coinType, bytes addressBytes)',
  'function setText(bytes name, string key, string value)',
  'function setData(bytes name, string key, bytes value)',
  'function grantSetterRoles(bytes setter, address account) returns (bool)',
  'function multicall(bytes[] calls) returns (bytes[] results)',
  'function text(bytes32 node, string key) view returns (string)',
  'function data(bytes32 node, string key) view returns (bytes)',
  'function addr(bytes32 node) view returns (address)',
])

export const FACTORY_ABI = parseAbi([
  'function deployProxy(address implementation, uint256 salt, bytes data) returns (address)',
  'event ProxyDeployed(address indexed sender, address indexed proxyAddress, uint256 salt, address implementation)',
])

export const UNIVERSAL_RESOLVER_ABI = parseAbi([
  'function resolve(bytes name, bytes data) view returns (bytes result, address resolver)',
  'function requireResolver(bytes name) view returns ((bytes name, uint256 offset, bytes32 node, address resolver, bool extended) info)',
])

export const ERC20_ABI = parseAbi([
  'function mint(address to, uint256 amount)',
  'function approve(address spender, uint256 amount) returns (bool)',
  'function balanceOf(address) view returns (uint256)',
  'function allowance(address,address) view returns (uint256)',
])
