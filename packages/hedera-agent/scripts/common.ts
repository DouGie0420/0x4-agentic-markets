import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { createPublicClient, createWalletClient, http, type Hex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { hederaTestnet } from '../src/chain.js'

export const key = (v: string | undefined, n: string): Hex => {
  if (!v) throw new Error(`Set ${n}`)
  return (v.startsWith('0x') ? v : `0x${v}`) as Hex
}
export const AGENT_KEY = () => key(process.env.AGENT_KEY, 'AGENT_KEY (testnet only)')
export function clients() {
  const account = privateKeyToAccount(AGENT_KEY())
  const transport = http(process.env.HEDERA_RPC ?? 'https://testnet.hashio.io/api')
  return { account, pub: createPublicClient({ chain: hederaTestnet, transport }), wallet: createWalletClient({ chain: hederaTestnet, transport, account }) }
}
const STATE = new URL('../deployments/testnet.json', import.meta.url)
export const state = (): { accountId?: string; topicId?: string; owner?: string; name?: string } => (existsSync(STATE) ? JSON.parse(readFileSync(STATE, 'utf8')) : {})
export function saveState(s: Record<string, unknown>) {
  mkdirSync(new URL('../deployments/', import.meta.url), { recursive: true })
  writeFileSync(STATE, JSON.stringify({ ...state(), ...s }, null, 2))
}
export const LEDGER_FILE = new URL('../deployments/ledger.testnet.json', import.meta.url).pathname
