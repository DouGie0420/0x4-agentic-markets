import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { LlmDecider, parseDecision, SmartDcaDecider } from '../src/decide.js'
import { check, Ledger } from '../src/guard.js'
import type { MarketSnapshot } from '../src/market.js'

const snap = (o: Partial<MarketSnapshot> = {}): MarketSnapshot => ({ at: '', symbol: 'HBAR/USD', price: 0.05, change24hPct: 0, change7dPct: 0, ma24: 0.05, ma168: 0.05, rsi14: 50, vol24hPct: 3, fromHigh7dPct: -5, trusted: true, ...o })
const limits = { maxSingleUsd: 5, dailyMaxUsd: 12, minUsd: 0.5 }
const ledger = () => new Ledger(join(mkdtempSync(join(tmpdir(), 'hl-')), 'l.json'), () => new Date('2026-12-05T10:00:00Z'))

describe('smart DCA', () => {
  const d = new SmartDcaDecider()
  it('buys the base amount at the average', async () => expect((await d.decide(snap(), { baseUsd: 2, spentTodayUsd: 0 })).amountUsd).toBe(2))
  it('buys more under the average and when oversold', async () => {
    const x = await d.decide(snap({ price: 0.045, rsi14: 25 }), { baseUsd: 2, spentTodayUsd: 0 })
    expect(x.amountUsd).toBe(5)
    expect(x.reasons.join(' ')).toMatch(/oversold/)
  })
  it('takes profit when overheated and well above the average', async () => {
    const x = await d.decide(snap({ rsi14: 80, price: 0.06, ma168: 0.05 }), { baseUsd: 2, spentTodayUsd: 0 })
    expect(x.action).toBe('sell')
    expect(x.amountUsd).toBe(4)
  })
  it('holds when overheated or untrusted', async () => {
    expect((await d.decide(snap({ rsi14: 75 }), { baseUsd: 2, spentTodayUsd: 0 })).action).toBe('hold')
    expect((await d.decide(snap({ trusted: false, untrustedReason: 'x' }), { baseUsd: 2, spentTodayUsd: 0 })).action).toBe('hold')
  })
})

describe('LLM decider', () => {
  it('parses strict JSON and caps at 3x base', async () => {
    const d = new LlmDecider(async () => 'sure: {"action":"buy","amountUsd":50,"reasons":["dip"]}', 'test')
    const x = await d.decide(snap(), { baseUsd: 2, spentTodayUsd: 0 })
    expect(x).toMatchObject({ action: 'buy', amountUsd: 6, decider: 'llm:test' })
  })
  it('falls back to the rule decision when the model fails or rambles', async () => {
    expect((await new LlmDecider(async () => 'I think you should buy', 'm').decide(snap(), { baseUsd: 2, spentTodayUsd: 0 })).decider).toBe('smart-dca-v1')
    expect((await new LlmDecider(async () => { throw new Error('429') }, 'm').decide(snap(), { baseUsd: 2, spentTodayUsd: 0 })).reasons.join(' ')).toMatch(/model unavailable/)
    expect(parseDecision('{"action":"short","amountUsd":1}')).toBeNull()
    expect(parseDecision('{"action":"sell","amountUsd":2,"reasons":["overheated"]}')).toEqual({ action: 'sell', amountUsd: 2, reasons: ['overheated'] })
  })
})

describe('guard', () => {
  const buy = (amountUsd: number) => ({ action: 'buy' as const, amountUsd, reasons: [], decider: 't' })
  it('executes within limits and records the spend', () => {
    const l = ledger()
    expect(check(buy(4), limits, l)).toEqual({ verdict: 'execute', amountUsd: 4 })
    l.record(4)
    expect(l.spentToday()).toBe(4)
  })
  it('holds a buy over the single limit for the owner', () => {
    const l = ledger()
    const v = check(buy(6), limits, l)
    expect(v.verdict).toBe('held')
    expect(l.pending()).toHaveLength(1)
  })
  it('holds a buy that would cross the daily limit', () => {
    const l = ledger()
    l.record(10)
    const v = check(buy(4), limits, l)
    expect(v.verdict === 'held' && v.pending.why).toMatch(/daily limit/)
  })
  it('caps sells like buys', () => {
    expect(check({ ...buy(6), action: 'sell' }, limits, ledger()).verdict).toBe('held')
    expect(check({ ...buy(3), action: 'sell' }, limits, ledger()).verdict).toBe('execute')
  })
  it('skips holds and dust', () => {
    expect(check({ ...buy(0), action: 'hold' }, limits, ledger()).verdict).toBe('skip')
    expect(check(buy(0.1), limits, ledger()).verdict).toBe('skip')
  })
})
