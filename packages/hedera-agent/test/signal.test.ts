import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SmartDcaDecider } from '../src/decide.js'
import type { MarketSnapshot } from '../src/market.js'
import { analyze, DataBudget, type Signal } from '../src/signal.js'

const snap = (o: Partial<MarketSnapshot> = {}): MarketSnapshot => ({ price: 0.1, ma168: 0.1, rsi14: 50, vol24hPct: 3, change24hPct: 0, fromHigh7dPct: -5, trusted: true, headlines: [], ...o } as MarketSnapshot)
const sig = (view: Signal['view'], confidence: number): Signal => ({ v: 1, from: 'analyst', at: '2026-12-05T00:00:00Z', price: 0.1, view, confidence, reasons: [] })

describe('analyst agent', () => {
  it('calls oversold dips accumulate, overheated rallies take-profit, the rest wait', () => {
    expect(analyze(snap({ price: 0.09, rsi14: 25 }), 'a').view).toBe('accumulate')
    expect(analyze(snap({ price: 0.11, rsi14: 80 }), 'a').view).toBe('take-profit')
    expect(analyze(snap({ price: 0.101, rsi14: 55 }), 'a').view).toBe('wait')
  })
  it('makes no call on untrusted data and lowers confidence when volatile', () => {
    expect(analyze(snap({ trusted: false, untrustedReason: 'gap' }), 'a')).toMatchObject({ view: 'wait', confidence: 0.2 })
    expect(analyze(snap({ price: 0.09, rsi14: 25, vol24hPct: 12 }), 'a').confidence).toBeLessThan(analyze(snap({ price: 0.09, rsi14: 25 }), 'a').confidence)
  })
})

describe('trader uses the paid signal as advice', () => {
  const d = new SmartDcaDecider()
  const ctx = { baseUsd: 2, spentTodayUsd: 0 }
  it('sizes up on a confident accumulate, halves on take-profit, ignores low confidence', async () => {
    const plain = await d.decide(snap({ price: 0.095 }), ctx)
    const up = await d.decide(snap({ price: 0.095 }), { ...ctx, signal: sig('accumulate', 0.7) })
    const down = await d.decide(snap({ price: 0.095 }), { ...ctx, signal: sig('take-profit', 0.7) })
    const low = await d.decide(snap({ price: 0.095 }), { ...ctx, signal: sig('accumulate', 0.3) })
    expect(up.amountUsd).toBeCloseTo(plain.amountUsd * 1.25, 2)
    expect(down.amountUsd).toBeCloseTo(plain.amountUsd * 0.5, 2)
    expect(low.amountUsd).toBe(plain.amountUsd)
    expect(up.action).toBe(plain.action)
  })
})

describe('data budget', () => {
  it('tracks today’s spend and resets the next day', () => {
    let now = new Date('2026-12-05T10:00:00Z')
    const b = new DataBudget(join(mkdtempSync(join(tmpdir(), 'db-')), 'b.json'), 100n, () => now)
    b.spend(30n); b.spend(30n)
    expect(b.left()).toBe(40n)
    now = new Date('2026-12-06T00:01:00Z')
    expect(b.left()).toBe(100n)
  })
})
