/** Renames the agent's HCS topic memo after its ENS name moved to mainnet (artemis.420meme.eth). AGENT_KEY = the topic's admin key. */
import { AccountId, Client, PrivateKey, TopicId, TopicUpdateTransaction } from '@hiero-ledger/sdk'
import { AGENT_KEY, state } from './common.js'
const s = state()
if (!s.accountId || !s.topicId) throw new Error('Run scripts/fund.ts first')
const key = PrivateKey.fromStringECDSA(AGENT_KEY().slice(2))
const client = Client.forTestnet().setOperator(AccountId.fromString(s.accountId), key)
const memo = `0x4 AI Wallet decisions: ${s.name}`
const tx = await new TopicUpdateTransaction().setTopicId(TopicId.fromString(s.topicId)).setTopicMemo(memo).execute(client)
const r = await tx.getReceipt(client)
console.log(s.topicId, memo, r.status.toString(), tx.transactionId.toString())
client.close()
