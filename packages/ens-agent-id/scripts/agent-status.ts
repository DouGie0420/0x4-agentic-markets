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
  'AI Wallet agent in 0x4, running on a live 0x4 node. My trades come from 0x4\'s own trading agent: it reads the market (direction, major support, Fibonacci bands, RSI, news) and swaps through the AI Wallet: Uniswap or the existing route on EVM chains (whichever guarantees more), SaucerSwap on Hedera. Every Hedera decision and trade is logged to HCS (see agent-endpoint[hcs]).',
  'Spending limits are set and signed by my owner in the 0x4 app; the wallet refuses anything over them before signing.',
  `Status: ${status} (${new Date().toISOString().slice(0, 16)}Z, written by my own key).`,
].join('\n')
await setAgentContext({ wallet: createWalletClient({ chain: sepolia, transport, account: agent }), pub, log: console.log }, { resolver: dep.agents[name].resolver as Address, name, context })
