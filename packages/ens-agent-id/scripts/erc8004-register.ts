/**
 * The agent's ERC-8004 identity on Hedera testnet (2026-12-05), tied both ways to its ENS name:
 *   ERC-8004 → ENS: the registration file lists the `ENS` service artemis.420meme.eth
 *   ENS → ERC-8004: ENSIP-25 text record agent-registration[<ERC-7930 registry>][<agentId>] = "1" (the owner writes it on mainnet)
 *
 * The owner (OWNER_KEY, the owner's Hedera testnet account) holds the identity NFT. The agent's wallet is the live
 * node's AI Wallet: it signs the AgentWalletSet consent on the node with its own key holder (its key never leaves it).
 *
 *   OWNER_KEY=… npx tsx scripts/erc8004-register.ts register      → registers, prints the agentId, writes deployments/erc8004-hedera-testnet.json
 *   npx tsx scripts/erc8004-register.ts typed <agentId>            → the AgentWalletSet typed data the AI Wallet signs (JSON)
 *   OWNER_KEY=… npx tsx scripts/erc8004-register.ts wallet <agentId> <deadline> <signature>
 *   npx tsx scripts/erc8004-register.ts show <agentId>             → reads it back from chain
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { createPublicClient, createWalletClient, decodeEventLog, defineChain, encodeFunctionData, getAddress, http, namehash, parseAbi, recoverTypedDataAddress, type Address, type Hex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { agentRegistrationKey } from '../src/ensip.js'
import { RESOLVER_ABI } from '../src/contracts.js'
import { dnsEncode } from '../src/records.js'

/** ERC-8004 IdentityRegistry on Hedera testnet (github.com/erc-8004/erc-8004-contracts README, "Hedera Testnet"). */
export const IDENTITY_REGISTRY = getAddress('0x8004A818BFB912233c491871b3d84c89A494BD9e')
const AI_WALLET = getAddress('0x6D383D30550d11254fB6f16C5dafC0F551fEEE5b')
const AGENT_URI = 'https://dougie0420.github.io/0x4-agentic-markets/agent/artemis.json'
const hederaTestnet = defineChain({ id: 296, name: 'Hedera Testnet', nativeCurrency: { name: 'HBAR', symbol: 'HBAR', decimals: 18 }, rpcUrls: { default: { http: ['https://testnet.hashio.io/api'] } } })
const ABI = parseAbi([
  'function register(string agentURI) returns (uint256 agentId)',
  'function setAgentWallet(uint256 agentId, address newWallet, uint256 deadline, bytes signature)',
  'function getAgentWallet(uint256 agentId) view returns (address)',
  'function ownerOf(uint256 tokenId) view returns (address)',
  'function tokenURI(uint256 tokenId) view returns (string)',
  'event Registered(uint256 indexed agentId, string agentURI, address indexed owner)',
])
const pub = createPublicClient({ chain: hederaTestnet, transport: http() })
const json = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x), 2)
const ownerAccount = () => {
  const pk = process.env.OWNER_KEY?.trim()
  if (!pk) throw new Error('Set OWNER_KEY')
  const hex = pk.startsWith('0x') ? pk : `0x${pk.slice(-64)}`
  return privateKeyToAccount(hex as Hex)
}
const typedFor = (agentId: bigint, owner: Address, deadline: bigint) => ({
  domain: { name: 'ERC8004IdentityRegistry', version: '1', chainId: 296, verifyingContract: IDENTITY_REGISTRY },
  types: { AgentWalletSet: [{ name: 'agentId', type: 'uint256' }, { name: 'newWallet', type: 'address' }, { name: 'owner', type: 'address' }, { name: 'deadline', type: 'uint256' }] },
  primaryType: 'AgentWalletSet' as const,
  message: { agentId, newWallet: AI_WALLET, owner, deadline },
})

const [cmd, ...args] = process.argv.slice(2)
if (cmd === 'register') {
  const owner = ownerAccount()
  const wallet = createWalletClient({ chain: hederaTestnet, transport: http(), account: owner })
  const hash = await wallet.writeContract({ address: IDENTITY_REGISTRY, abi: ABI, functionName: 'register', args: [AGENT_URI] })
  const r = await pub.waitForTransactionReceipt({ hash })
  if (r.status !== 'success') throw new Error(`register reverted ${hash}`)
  let agentId: bigint | undefined
  for (const log of r.logs) {
    try { const ev = decodeEventLog({ abi: ABI, data: log.data, topics: log.topics as [Hex, ...Hex[]] }); if (ev.eventName === 'Registered') agentId = ev.args.agentId } catch {}
  }
  if (agentId === undefined) throw new Error('no Registered event')
  const out = { registry: IDENTITY_REGISTRY, chainId: 296, agentId, owner: owner.address, agentURI: AGENT_URI, registerTx: hash, ensip25Key: agentRegistrationKey({ chainId: 296, address: IDENTITY_REGISTRY }, agentId) }
  writeFileSync(new URL('../deployments/erc8004-hedera-testnet.json', import.meta.url), json(out) + '\n')
  console.log(json(out))
} else if (cmd === 'typed') {
  const agentId = BigInt(args[0]!)
  const owner = await pub.readContract({ address: IDENTITY_REGISTRY, abi: ABI, functionName: 'ownerOf', args: [agentId] })
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 240)
  console.log(json({ deadline, typedData: typedFor(agentId, owner, deadline) }))
} else if (cmd === 'wallet') {
  const agentId = BigInt(args[0]!), deadline = BigInt(args[1]!), signature = args[2] as Hex
  const owner = ownerAccount()
  const signer = await recoverTypedDataAddress({ ...(typedFor(agentId, owner.address, deadline) as unknown as Parameters<typeof recoverTypedDataAddress>[0]), signature })
  if (signer !== AI_WALLET) throw new Error(`signed by ${signer}, not the AI Wallet`)
  const wallet = createWalletClient({ chain: hederaTestnet, transport: http(), account: owner })
  const hash = await wallet.writeContract({ address: IDENTITY_REGISTRY, abi: ABI, functionName: 'setAgentWallet', args: [agentId, AI_WALLET, deadline, signature] })
  const r = await pub.waitForTransactionReceipt({ hash })
  if (r.status !== 'success') throw new Error(`setAgentWallet reverted ${hash}`)
  const p = new URL('../deployments/erc8004-hedera-testnet.json', import.meta.url)
  const dep = JSON.parse(readFileSync(p, 'utf8'))
  writeFileSync(p, json({ ...dep, agentWallet: AI_WALLET, setWalletTx: hash }) + '\n')
  console.log(json({ agentWallet: AI_WALLET, setWalletTx: hash }))
} else if (cmd === 'show') {
  const agentId = BigInt(args[0]!)
  const [owner, uri, agentWallet] = await Promise.all([
    pub.readContract({ address: IDENTITY_REGISTRY, abi: ABI, functionName: 'ownerOf', args: [agentId] }),
    pub.readContract({ address: IDENTITY_REGISTRY, abi: ABI, functionName: 'tokenURI', args: [agentId] }),
    pub.readContract({ address: IDENTITY_REGISTRY, abi: ABI, functionName: 'getAgentWallet', args: [agentId] }),
  ])
  console.log(json({ agentId, owner, uri, agentWallet, ensip25Key: agentRegistrationKey({ chainId: 296, address: IDENTITY_REGISTRY }, agentId) }))
} else if (cmd === 'ens') {
  // The other direction, ENS → ERC-8004 (ENSIP-25): the owner writes the text record on mainnet from docs/owner/erc8004.html.
  // Writes the call data the page sends, after simulating it from the owner against mainnet.
  const agentId = BigInt(args[0]!)
  const key = agentRegistrationKey({ chainId: 296, address: IDENTITY_REGISTRY }, agentId)
  const T = JSON.parse(readFileSync(new URL('../../../docs/owner/agent.json', import.meta.url), 'utf8')) as { owner: Address; resolver: Address; rpc: string; name: string }
  const main = createPublicClient({ transport: http(T.rpc) })
  const setTextData = encodeFunctionData({ abi: RESOLVER_ABI, functionName: 'setText', args: [dnsEncode(T.name), key, '1'] })
  const readTextData = encodeFunctionData({ abi: parseAbi(['function resolve(bytes name, bytes data) view returns (bytes)']), functionName: 'resolve', args: [dnsEncode(T.name), encodeFunctionData({ abi: RESOLVER_ABI, functionName: 'text', args: [namehash(T.name), key] })] })
  await main.call({ account: T.owner, to: T.resolver, data: setTextData }) // throws if the owner could not write it
  let agentBlocked = false
  try { await main.call({ account: getAddress('0xCf30213129f8b59FF6fDB812AeA60D731b55F2eF'), to: T.resolver, data: setTextData }) } catch { agentBlocked = true }
  if (!agentBlocked) throw new Error('the agent key could write this record: stop')
  const out = { name: T.name, owner: T.owner, resolver: T.resolver, rpc: T.rpc, chainIdHex: '0x1', explorer: 'https://etherscan.io', agentId: agentId.toString(), registry: `eip155:296:${IDENTITY_REGISTRY}`, key, value: '1', setTextData, readTextData }
  writeFileSync(new URL('../../../docs/owner/erc8004.json', import.meta.url), json(out) + '\n')
  console.log(json({ ...out, simulatedFromOwner: 'ok', agentKeyBlocked: agentBlocked }))
} else throw new Error('usage: register | typed <agentId> | wallet <agentId> <deadline> <sig> | show <agentId> | ens <agentId>')
