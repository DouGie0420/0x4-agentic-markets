/**
 * The owner approves a held buy. The owner's key signs "0x4 approve <id>"
 * (in the 0x4 app this is the one-tap approval card on the owner's phone);
 * the agent checks the signature against the owner's address, then buys.
 * Env: AGENT_KEY, OWNER_KEY, APPROVAL_ID (default: the oldest pending).
 */
import { privateKeyToAccount } from 'viem/accounts'
import { approvalMessage, approve } from '../src/agent.js'
import { hashscanTopic, hashscanTx } from '../src/chain.js'
import { SmartDcaDecider } from '../src/decide.js'
import { Ledger } from '../src/guard.js'
import { AuditLog } from '../src/hcs.js'
import { snapshot } from '../src/market.js'
import { AGENT_KEY, clients, key, LEDGER_FILE, state } from './common.js'

const s = state()
const ledger = new Ledger(LEDGER_FILE)
const id = process.env.APPROVAL_ID ?? ledger.pending()[0]?.id
if (!id) throw new Error('Nothing is waiting for approval')
const owner = privateKeyToAccount(key(process.env.OWNER_KEY, 'OWNER_KEY'))
const signature = await owner.signMessage({ message: approvalMessage(id) })
console.log(`owner ${owner.address} signs "${approvalMessage(id)}"`)
const { pub, wallet } = clients()
const audit = new AuditLog({ operatorId: s.accountId!, operatorKeyHex: AGENT_KEY(), topicId: s.topicId! })
const r = await approve({ name: s.name!, pub, wallet, decider: new SmartDcaDecider(), baseUsd: 2, limits: { maxSingleUsd: 0, dailyMaxUsd: 0, minUsd: 0 }, ledger, audit, owner: s.owner as `0x${string}`, snapshot: () => snapshot(), log: console.log }, id, signature)
audit.close()
console.log(`approved and executed: ${hashscanTx(r.hash)}; log ${hashscanTopic(s.topicId!)}`)
