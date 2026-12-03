/**
 * The agent updates its own agent-context with its own key (the one record it may write).
 * Env: AGENT_KEY. Usage: npx tsx packages/ens-agent-id/scripts/agent-status.ts "<status line>"
 */
import { readFileSync } from 'node:fs'
import { createPublicClient, createWalletClient, http, type Address, type Hex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { sepolia } from 'viem/chains'
import { setAgentContext } from '../src/onchain.js'

const pk = process.env.AGENT_KEY
if (!pk) throw new Error('Set AGENT_KEY')
const agent = privateKeyToAccount((pk.startsWith('0x') ? pk : `0x${pk}`) as Hex)
const dep = JSON.parse(readFileSync(new URL('../deployments/sepolia.json', import.meta.url), 'utf8'))
const name = process.env.AGENT_NAME ?? 'artemis.0x4agent.eth'
const transport = http('https://ethereum-sepolia-rpc.publicnode.com')
const pub = createPublicClient({ chain: sepolia, transport })
const status = process.argv[2] ?? 'online'
const context = [
  `# ${name}`,
  'AI Wallet agent in 0x4. I swap on EVM chains through Uniswap or 0x (whichever guarantees more) and run a smart-DCA strategy on Hedera (SaucerSwap), logging every decision to HCS (see agent-endpoint[hcs]).',
  'Owner limits on Hedera: single buy up to $5, $12 a day; anything larger waits for my owner\'s signed approval.',
  `Status: ${status} (${new Date().toISOString().slice(0, 16)}Z, written by my own key).`,
].join('\n')
await setAgentContext({ wallet: createWalletClient({ chain: sepolia, transport, account: agent }), pub, log: console.log }, { resolver: dep.agents[name].resolver as Address, name, context })
