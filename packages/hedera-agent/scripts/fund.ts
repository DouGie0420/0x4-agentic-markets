/**
 * One-time setup on Hedera testnet:
 *   1. Swap some HBAR into testnet USDC on SaucerSwap (the agent's DCA budget).
 *      This is also the account's first EVM transaction, which completes the
 *      auto-created ("hollow") account so it can sign HCS transactions.
 *   2. Create the agent's HCS topic (submit key = agent key).
 * Env: AGENT_KEY, FUND_HBAR (default 300), OWNER_ADDRESS, AGENT_NAME.
 */
import { erc20Abi, formatUnits } from 'viem'
import { NATIVE_EEEE } from '../../uniswap-route/src/addresses.js'
import { hashscanTopic, hashscanTx, hbarToTinybar, SAUCERSWAP_TESTNET } from '../src/chain.js'
import { AuditLog } from '../src/hcs.js'
import { SaucerSwapAggregator } from '../src/saucerswap.js'
import { AGENT_KEY, clients, saveState, state } from './common.js'

const { account, pub, wallet } = clients()
const USDC = SAUCERSWAP_TESTNET.tokens.USDC
const usdc = () => pub.readContract({ address: USDC.address, abi: erc20Abi, functionName: 'balanceOf', args: [account.address] })
console.log(`agent ${account.address}, USDC ${formatUnits(await usdc(), 6)}`)

if ((await usdc()) === 0n) {
  const q = await new SaucerSwapAggregator({ client: pub }).quote({ chainId: 296, sellToken: NATIVE_EEEE, buyToken: USDC.address, sellAmount: hbarToTinybar(process.env.FUND_HBAR ?? '300'), taker: account.address, slippageBps: 100 })
  const h = await wallet.sendTransaction({ to: q.tx.to, data: q.tx.data, value: q.tx.value, gas: 1_500_000n })
  const r = await pub.waitForTransactionReceipt({ hash: h })
  console.log(`fund: ${r.status} ${hashscanTx(h)} -> USDC ${formatUnits(await usdc(), 6)}`)
}

const mirror = await (await fetch(`https://testnet.mirrornode.hedera.com/api/v1/accounts/${account.address}`)).json() as { account: string; key: unknown }
console.log(`account ${mirror.account}, key ${mirror.key ? 'set (account complete)' : 'not yet set'}`)
saveState({ accountId: mirror.account, owner: process.env.OWNER_ADDRESS, name: process.env.AGENT_NAME ?? 'artemis.0x4agent.eth' })

if (!state().topicId) {
  const audit = new AuditLog({ operatorId: mirror.account, operatorKeyHex: AGENT_KEY() })
  const topicId = await audit.ensureTopic(`0x4 AI Wallet decisions: ${state().name}`)
  audit.close()
  saveState({ topicId })
  console.log(`HCS topic ${topicId}: ${hashscanTopic(topicId)}`)
}
