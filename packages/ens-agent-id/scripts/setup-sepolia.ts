/**
 * Live setup on Sepolia ENSv2, end to end:
 *
 *   1. 0x4agent.eth: UserRegistry + parent resolver, commit -> register (MockUSDC).
 *   2. artemis.0x4agent.eth: the demo AI Wallet's name, own resolver, all records.
 *      Its key signs ENSIP-28 consents for its accounts on Sepolia and Hedera testnet.
 *   3. The agent updates its agent-context with its own key: allowed.
 *      The agent tries to change its address and its payment record: refused (simulated, no gas spent).
 *   4. Everything is read back through the Universal Resolver and verified.
 *
 * Env: OWNER_KEY (pays, owns), AGENT_KEY (the agent's own key). Testnet keys only.
 * Writes packages/ens-agent-id/deployments/sepolia.json.
 */
import { writeFileSync, mkdirSync, existsSync, readFileSync } from 'node:fs'
import { createPublicClient, createWalletClient, encodeFunctionData, formatEther, http, parseEther, type Address, type Hex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { sepolia } from 'viem/chains'
import { RESOLVER_ABI, SEPOLIA_ENSV2 } from '../src/contracts.js'
import { createAgentName, setAgentContext, setupParent, type ParentSetup } from '../src/onchain.js'
import { readAgent } from '../src/read.js'
import { dnsEncode, signConsent } from '../src/records.js'

const key = (v: string | undefined, n: string) => {
  if (!v) throw new Error(`Set ${n}`)
  return (v.startsWith('0x') ? v : `0x${v}`) as Hex
}
const owner = privateKeyToAccount(key(process.env.OWNER_KEY, 'OWNER_KEY'))
const agent = privateKeyToAccount(key(process.env.AGENT_KEY, 'AGENT_KEY'))
const transport = http(process.env.SEPOLIA_RPC ?? 'https://ethereum-sepolia-rpc.publicnode.com')
const pub = createPublicClient({ chain: sepolia, transport })
const ownerC = { wallet: createWalletClient({ chain: sepolia, transport, account: owner }), pub, log: console.log }
const agentC = { wallet: createWalletClient({ chain: sepolia, transport, account: agent }), pub, log: console.log }

const PARENT = process.env.PARENT_LABEL ?? '0x4agent'
const AGENT_LABEL = process.env.AGENT_LABEL ?? 'artemis'
const REPO = 'https://github.com/DouGie0420/0x4-agentic-markets'
const DEMO = process.env.DEMO_URL ?? REPO
const out = new URL('../deployments/sepolia.json', import.meta.url)
const saved = existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) : {}

console.log(`owner ${owner.address} (${formatEther(await pub.getBalance({ address: owner.address }))} ETH), agent ${agent.address}`)

// 1. Parent name (skipped when already set up by an earlier run).
let parent: ParentSetup
if (saved.parent?.registry) {
  parent = { ...saved.parent, expiry: BigInt(saved.parent.expiry) }
  console.log(`parent ${parent.name} already set up: registry ${parent.registry}`)
} else {
  parent = await setupParent(ownerC, {
    label: PARENT,
    profile: {
      address: owner.address,
      context: [
        '# 0x4 AI Wallet agents',
        'Every name under 0x4agent.eth is an AI Wallet in the 0x4 wallet (https://420.meme).',
        'Each agent trades, swaps and pays inside limits its owner sets; its name lists its accounts (ENSIP-28, each with a signed consent), where it wants to be paid (ENSIP-31) and how to reach it (ENSIP-26).',
        'Only the owner can change an agent\'s address or payment records; the agent\'s own key can update its agent-context and nothing else.',
      ].join('\n'),
      endpoints: { web: DEMO },
      text: { description: '0x4 AI Wallet agents', url: REPO },
    },
  })
  mkdirSync(new URL('../deployments/', import.meta.url), { recursive: true })
  writeFileSync(out, JSON.stringify({ ...saved, parent: { ...parent, expiry: parent.expiry.toString() } }, null, 2))
}

// 2. The agent's name. Its key consents to being listed, on Sepolia and on Hedera testnet (same EVM key).
const name = `${AGENT_LABEL}.${parent.name}`
const now = BigInt(Math.floor(Date.now() / 1000))
const expiresAt = now + 180n * 86_400n
const accounts = [
  await signConsent(agent, { name, recordsChainId: SEPOLIA_ENSV2.chainId, accountChainId: 11155111, expiresAt }),
  await signConsent(agent, { name, recordsChainId: SEPOLIA_ENSV2.chainId, accountChainId: 296, expiresAt }),
]
let agentName = saved.agents?.[name]
if (!agentName) {
  agentName = await createAgentName(ownerC, {
    registry: parent.registry,
    parent: parent.name,
    label: AGENT_LABEL,
    agentKey: agent.address,
    expiry: parent.expiry,
    accounts,
    profile: {
      address: agent.address,
      context: [
        `# ${name}`,
        'AI Wallet agent in 0x4. I swap (Uniswap or 0x, whichever guarantees more), pay for data with x402, and run a DCA strategy on Hedera.',
        'Owner limits: single spend up to $50, swaps up to $200 a day; anything larger waits for my owner\'s approval.',
        'Status: online.',
      ].join('\n'),
      endpoints: { web: DEMO },
      payTo: [
        { chainId: 11155111, token: '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238' }, // USDC, Sepolia
        { chainId: 296 }, // HBAR, Hedera testnet
        { chainId: 11155111 }, // ETH, Sepolia
      ],
      text: { description: 'Demo AI Wallet agent (0x4)', url: REPO },
    },
  })
  writeFileSync(out, JSON.stringify({ ...saved, parent: { ...parent, expiry: parent.expiry.toString() }, agents: { ...(saved.agents ?? {}), [name]: agentName } }, null, 2))
}

// 3. The agent, with its own key: agent-context yes, anything else no.
const bal = await pub.getBalance({ address: agent.address })
if (bal < parseEther('0.0005')) {
  const h = await ownerC.wallet.sendTransaction({ to: agent.address, value: parseEther('0.002') })
  await pub.waitForTransactionReceipt({ hash: h })
  console.log(`funded agent for gas: https://sepolia.etherscan.io/tx/${h}`)
}
await setAgentContext(agentC, {
  resolver: agentName.resolver as Address,
  name,
  context: [
    `# ${name}`,
    'AI Wallet agent in 0x4. I swap (Uniswap or 0x, whichever guarantees more), pay for data with x402, and run a DCA strategy on Hedera.',
    'Owner limits: single spend up to $50, swaps up to $200 a day; anything larger waits for my owner\'s approval.',
    `Status: online, last self-update ${new Date().toISOString().slice(0, 16)}Z (written by the agent's own key).`,
  ].join('\n'),
})
for (const [what, data] of [
  ['change its ETH address', encodeFunctionData({ abi: RESOLVER_ABI, functionName: 'setAddress', args: [dnsEncode(name), 60n, '0x000000000000000000000000000000000000dEaD'] })],
  ['change its payment preference', encodeFunctionData({ abi: RESOLVER_ABI, functionName: 'setData', args: [dnsEncode(name), 'payment-preference', '0x00010000010100'] })],
  ['change its description', encodeFunctionData({ abi: RESOLVER_ABI, functionName: 'setText', args: [dnsEncode(name), 'description', 'hacked'] })],
] as const) {
  try {
    await pub.call({ account: agent.address, to: agentName.resolver as Address, data })
    console.log(`!! agent could ${what}`)
  } catch {
    console.log(`agent tries to ${what}: refused by the resolver (EAC)`)
  }
}

// 4. Read back through the Universal Resolver.
const id = await readAgent(pub, name)
console.log(JSON.stringify(id, (_k, v) => (typeof v === 'bigint' ? v.toString() : v), 2))
