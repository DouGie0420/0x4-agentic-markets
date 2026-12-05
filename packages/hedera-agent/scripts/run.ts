/**
 * One decision cycle of the Hedera DCA agent, live on testnet.
 * Env: AGENT_KEY, BASE_USD (default 2), MAX_SINGLE_USD (5), DAILY_MAX_USD (12),
 *      DECIDER=rule|llm (llm needs GEMINI_API_KEY), NEWS_URL (optional).
 */
import { Ledger } from '../src/guard.js'
import { AuditLog } from '../src/hcs.js'
import { LlmDecider, SmartDcaDecider, type Complete } from '../src/decide.js'
import { snapshot } from '../src/market.js'
import { hashscanTopic, hashscanTx } from '../src/chain.js'
import { runCycle } from '../src/agent.js'
import { AGENT_KEY, clients, LEDGER_FILE, state } from './common.js'
import { DataBudget, signalBuyer, TINYBAR_PER_HBAR } from '../src/signal.js'

const s = state()
if (!s.accountId || !s.topicId || !s.owner) throw new Error('Run scripts/fund.ts first')
const { pub, wallet } = clients()
const gemini: Complete = async (prompt) => {
  const key = process.env.GEMINI_API_KEY
  if (!key) throw new Error('no GEMINI_API_KEY')
  const model = process.env.GEMINI_MODEL ?? 'gemini-2.5-flash'
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { responseMimeType: 'application/json', temperature: 0.2 } }),
    signal: AbortSignal.timeout(30_000),
  })
  if (!r.ok) throw new Error(`model answered ${r.status}`)
  const j = (await r.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[] }
  return j.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? ''
}
const decider = process.env.DECIDER === 'llm' ? new LlmDecider(gemini, process.env.GEMINI_MODEL ?? 'gemini-2.5-flash') : new SmartDcaDecider()
// SIGNAL_URL: buy the analyst agent's signal over x402 before deciding (MAX_SIGNAL_TINYBAR per signal, DATA_BUDGET_HBAR a day)
const signal = process.env.SIGNAL_URL
  ? signalBuyer({
      url: process.env.SIGNAL_URL,
      accountId: s.accountId,
      keyHex: AGENT_KEY(),
      maxPriceTinybar: BigInt(process.env.MAX_SIGNAL_TINYBAR ?? '20000000'),
      budget: new DataBudget(new URL('../deployments/data-budget.testnet.json', import.meta.url).pathname, BigInt(process.env.DATA_BUDGET_HBAR ?? '2') * TINYBAR_PER_HBAR),
      log: (l) => console.log(l),
    })
  : undefined
const audit = new AuditLog({ operatorId: s.accountId, operatorKeyHex: AGENT_KEY(), topicId: s.topicId })
const r = await runCycle({
  name: s.name ?? 'artemis.0x4agent.eth',
  pub,
  wallet,
  decider,
  baseUsd: Number(process.env.BASE_USD ?? 2),
  limits: { maxSingleUsd: Number(process.env.MAX_SINGLE_USD ?? 5), dailyMaxUsd: Number(process.env.DAILY_MAX_USD ?? 12), minUsd: 0.5 },
  ledger: new Ledger(LEDGER_FILE),
  audit,
  owner: s.owner as `0x${string}`,
  snapshot: () => snapshot({ ...(process.env.NEWS_URL ? { newsUrl: process.env.NEWS_URL } : {}) }),
  log: console.log,
  ...(signal ? { signal } : {}),
})
audit.close()
console.log(`outcome: ${r.outcome}${r.tx ? ` ${hashscanTx(r.tx)}` : ''}${r.pending ? ` approval id ${r.pending.id}` : ''}`)
console.log(`HCS: ${r.hcs.map((h) => `#${h.sequence}`).join(', ')} on ${hashscanTopic(s.topicId)}`)
