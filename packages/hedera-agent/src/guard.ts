/**
 * Owner limits for the agent's buys, the AI Wallet's existing ceilings
 * (maxSingleSpendUsd, swapDailyMaxUsd) applied to Hedera:
 *
 *   within both limits      -> execute
 *   over either limit       -> held: an approval request for the owner (one tap);
 *                              nothing is sent until the owner approves
 *   under the minimum       -> skip
 *
 * The ledger (spent per UTC day, pending approvals) is a small JSON file the
 * agent cannot be talked out of: the decider never sees or edits it.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Decision } from './decide.js'

export interface Limits { maxSingleUsd: number; dailyMaxUsd: number; minUsd: number }

export interface Pending { id: string; at: string; amountUsd: number; why: string; decision: Decision; status: 'pending' | 'approved' | 'rejected' | 'executed' }

interface LedgerData { days: Record<string, number>; pending: Pending[] }

export type Verdict = { verdict: 'execute'; amountUsd: number } | { verdict: 'held'; pending: Pending } | { verdict: 'skip'; why: string }

export class Ledger {
  private data: LedgerData
  constructor(private readonly file: string, private readonly now: () => Date = () => new Date()) {
    this.data = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as LedgerData) : { days: {}, pending: [] }
  }
  private save() {
    mkdirSync(dirname(this.file), { recursive: true })
    const tmp = `${this.file}.tmp`
    writeFileSync(tmp, JSON.stringify(this.data, null, 2))
    renameSync(tmp, this.file)
  }
  private day() {
    return this.now().toISOString().slice(0, 10)
  }
  spentToday(): number {
    return this.data.days[this.day()] ?? 0
  }
  record(amountUsd: number) {
    this.data.days[this.day()] = Math.round((this.spentToday() + amountUsd) * 100) / 100
    this.save()
  }
  hold(decision: Decision, why: string): Pending {
    const p: Pending = { id: randomUUID().slice(0, 8), at: this.now().toISOString(), amountUsd: decision.amountUsd, why, decision, status: 'pending' }
    this.data.pending.push(p)
    this.save()
    return p
  }
  pending(): Pending[] {
    return this.data.pending.filter((p) => p.status === 'pending')
  }
  setStatus(id: string, status: Pending['status']): Pending {
    const p = this.data.pending.find((x) => x.id === id)
    if (!p) throw new Error(`No approval request ${id}`)
    p.status = status
    this.save()
    return p
  }
}

export function check(decision: Decision, limits: Limits, ledger: Ledger): Verdict {
  if (decision.action === 'hold' || decision.amountUsd <= 0) return { verdict: 'skip', why: 'decision is hold' }
  if (decision.amountUsd < limits.minUsd) return { verdict: 'skip', why: `$${decision.amountUsd} is under the $${limits.minUsd} minimum` }
  const spent = ledger.spentToday()
  if (decision.amountUsd > limits.maxSingleUsd) return { verdict: 'held', pending: ledger.hold(decision, `$${decision.amountUsd} is over the $${limits.maxSingleUsd} single-trade limit`) }
  if (spent + decision.amountUsd > limits.dailyMaxUsd) return { verdict: 'held', pending: ledger.hold(decision, `$${spent} already spent today; $${decision.amountUsd} more is over the $${limits.dailyMaxUsd} daily limit`) }
  return { verdict: 'execute', amountUsd: decision.amountUsd }
}
