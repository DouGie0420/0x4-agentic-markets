/**
 * The decision: buy HBAR now or not, and how much. Two deciders behind one
 * interface; the guard (guard.ts) caps whatever either proposes.
 *
 *   SmartDcaDecider  deterministic "smart DCA": a base amount, scaled up when
 *                    HBAR trades below its 7-day average, is oversold (RSI) or
 *                    far off its weekly high; scaled down in very volatile
 *                    hours; skipped when overheated or when the data is
 *                    untrusted. Every factor is written into `reasons`.
 *   LlmDecider       a language model reads the same snapshot plus headlines
 *                    and answers in JSON; its answer is parsed strictly and the
 *                    rule decider's view is given to it as a reference. If the
 *                    model fails or answers out of format, the rule decision
 *                    stands (and the log says so).
 */
import type { MarketSnapshot } from './market.js'
import type { Signal } from './signal.js'

export interface Decision {
  action: 'buy' | 'sell' | 'hold'
  /** USD worth of HBAR to buy or to sell (0 when holding). */
  amountUsd: number
  reasons: string[]
  decider: string
}

export interface DecideContext {
  baseUsd: number
  /** Spent today, to let the decider pace itself (the guard enforces the cap anyway). */
  spentTodayUsd: number
  /** The analyst agent's paid signal (x402), when the trader bought one this cycle: advice, not an order. */
  signal?: Signal
}

export interface Decider {
  readonly id: string
  decide(s: MarketSnapshot, ctx: DecideContext): Promise<Decision>
}

const r2 = (x: number) => Math.round(x * 100) / 100

export class SmartDcaDecider implements Decider {
  readonly id = 'smart-dca-v1'
  async decide(s: MarketSnapshot, ctx: DecideContext): Promise<Decision> {
    const reasons: string[] = []
    if (!s.trusted) return { action: 'hold', amountUsd: 0, reasons: [`data untrusted: ${s.untrustedReason}`], decider: this.id }
    // Take some profit when the market is clearly overheated and well above its weekly average.
    const premium = (s.price - s.ma168) / s.ma168
    if (s.rsi14 >= 75 && premium > 0.05) {
      const m = 1 + Math.min(1, (premium - 0.05) * 10)
      const amountUsd = r2(ctx.baseUsd * m * (s.vol24hPct > 8 ? 0.5 : 1))
      return { action: 'sell', amountUsd, reasons: [`overheated: RSI(14, 1h) ${s.rsi14} >= 75`, `price ${(premium * 100).toFixed(2)}% over its 7-day average: take profit x${m.toFixed(2)}`, ...(s.vol24hPct > 8 ? [`very volatile (${s.vol24hPct}%): halved`] : [])], decider: this.id }
    }
    if (s.rsi14 >= 70) return { action: 'hold', amountUsd: 0, reasons: [`overheated: RSI(14, 1h) ${s.rsi14} >= 70, not buying`], decider: this.id }
    let m = 1
    reasons.push(`base buy $${ctx.baseUsd}`)
    const discount = (s.ma168 - s.price) / s.ma168
    if (discount > 0) {
      const add = Math.min(1, discount * 10)
      m += add
      reasons.push(`price ${(discount * 100).toFixed(2)}% under its 7-day average: x${(1 + add).toFixed(2)}`)
    } else {
      m -= Math.min(0.5, -discount * 5)
      reasons.push(`price ${(-discount * 100).toFixed(2)}% over its 7-day average: smaller buy`)
    }
    if (s.rsi14 < 30) {
      m += 0.5
      reasons.push(`oversold: RSI ${s.rsi14} < 30, +50%`)
    }
    if (s.fromHigh7dPct < -15) {
      m += 0.5
      reasons.push(`${s.fromHigh7dPct}% off the weekly high, +50%`)
    }
    if (s.vol24hPct > 8) {
      m *= 0.5
      reasons.push(`very volatile (${s.vol24hPct}% over 24h): halved`)
    }
    // A second opinion from the analyst agent (bought over x402): it nudges the size, never flips the decision.
    const sig = ctx.signal
    if (sig && sig.confidence >= 0.5) {
      if (sig.view === 'accumulate') { m *= 1.25; reasons.push(`analyst agent: accumulate (${sig.confidence}): +25%`) }
      else if (sig.view === 'take-profit') { m *= 0.5; reasons.push(`analyst agent: take profit (${sig.confidence}): halved`) }
      else reasons.push(`analyst agent: wait (${sig.confidence})`)
    } else if (sig) reasons.push(`analyst agent: ${sig.view}, low confidence (${sig.confidence}): ignored`)
    const amountUsd = r2(Math.max(0, ctx.baseUsd * m))
    if (amountUsd < 0.5) return { action: 'hold', amountUsd: 0, reasons: [...reasons, 'resulting buy under $0.50: skip'], decider: this.id }
    return { action: 'buy', amountUsd, reasons, decider: this.id }
  }
}

/** Any text-in/text-out model (Gemini, Claude, an OpenAI-compatible endpoint), injected by the caller. */
export type Complete = (prompt: string) => Promise<string>

export class LlmDecider implements Decider {
  readonly id: string
  constructor(private readonly complete: Complete, private readonly model: string, private readonly fallback: Decider = new SmartDcaDecider()) {
    this.id = `llm:${model}`
  }

  async decide(s: MarketSnapshot, ctx: DecideContext): Promise<Decision> {
    const reference = await this.fallback.decide(s, ctx)
    const prompt = [
      'You are the trading agent of a self-custody AI wallet. You accumulate HBAR with USDC on Hedera in small amounts over time (smart DCA), and take some profit back into USDC when the market is clearly overheated.',
      'Decide for this hour: buy, sell or hold, and how many USD. Typical size is the base amount; you may go from 0 up to 3x base.',
      'Prefer buying dips, never chase pumps, sell only into clear strength (high RSI and well above the 7-day average), be smaller when volatility is extreme, hold when the data looks wrong.',
      `Base amount: $${ctx.baseUsd}. Already spent today: $${ctx.spentTodayUsd}.`,
      `Market snapshot (JSON): ${JSON.stringify(s)}`,
      `A rule-based reference decision (you may disagree): ${JSON.stringify({ action: reference.action, amountUsd: reference.amountUsd, reasons: reference.reasons })}`,
      ...(ctx.signal ? [`A signal you paid another agent for (its own analysis, advice only, you decide): ${JSON.stringify({ view: ctx.signal.view, confidence: ctx.signal.confidence, reasons: ctx.signal.reasons })}`] : []),
      'Answer with JSON only, no prose: {"action":"buy"|"sell"|"hold","amountUsd":number,"reasons":["short reason", ...]} (at most 4 reasons, each under 120 characters).',
    ].join('\n')
    let text: string
    try {
      text = await this.complete(prompt)
    } catch (err) {
      return { ...reference, reasons: [...reference.reasons, `model unavailable (${String(err).slice(0, 80)}): rule decision used`] }
    }
    const parsed = parseDecision(text)
    if (!parsed) return { ...reference, reasons: [...reference.reasons, 'model answer not in the required format: rule decision used'] }
    if (parsed.amountUsd > ctx.baseUsd * 3) parsed.amountUsd = r2(ctx.baseUsd * 3)
    return { ...parsed, decider: this.id }
  }
}

/** Strict parse of the model's JSON; null on anything unexpected. */
export function parseDecision(text: string): Omit<Decision, 'decider'> | null {
  const m = text.match(/\{[\s\S]*\}/)
  if (!m) return null
  let v: unknown
  try {
    v = JSON.parse(m[0])
  } catch {
    return null
  }
  const o = v as { action?: unknown; amountUsd?: unknown; reasons?: unknown }
  if (o.action !== 'buy' && o.action !== 'sell' && o.action !== 'hold') return null
  const amount = Number(o.amountUsd)
  if (!Number.isFinite(amount) || amount < 0) return null
  const reasons = Array.isArray(o.reasons) ? o.reasons.filter((x): x is string => typeof x === 'string').map((x) => x.slice(0, 160)).slice(0, 4) : []
  return { action: o.action, amountUsd: o.action === 'hold' ? 0 : r2(amount), reasons }
}
