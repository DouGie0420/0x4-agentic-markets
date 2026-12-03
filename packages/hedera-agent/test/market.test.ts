import { describe, expect, it } from 'vitest'
import { rsi, snapshot, summarize, type Candle } from '../src/market.js'

const series = (fn: (i: number) => number, n = 168): Candle[] => Array.from({ length: n }, (_, i) => ({ t: i * 3_600_000, o: fn(i), h: fn(i) * 1.001, l: fn(i) * 0.999, c: fn(i), v: 1 }))

describe('market summary', () => {
  it('RSI is high in a steady rise and low in a steady fall', () => {
    expect(rsi(Array.from({ length: 40 }, (_, i) => 1 + i * 0.01))).toBe(100)
    expect(rsi(Array.from({ length: 40 }, (_, i) => 2 - i * 0.01))).toBeLessThan(1)
  })
  it('reads a falling week', () => {
    const s = summarize(series((i) => 0.06 - i * 0.00005))
    expect(s.change7dPct).toBeLessThan(-10)
    expect(s.fromHigh7dPct).toBeLessThan(-10)
    expect(s.price).toBeLessThan(s.ma168)
  })
  it('marks the snapshot untrusted when two sources disagree', async () => {
    const rows = series(() => 0.05).map((c) => [c.t, String(c.o), String(c.h), String(c.l), String(c.c), '1'])
    const f = async (url: string) => ({ ok: true, status: 200, json: async () => (url.includes('binance') ? rows : { 'hedera-hashgraph': { usd: 0.06 } }) })
    const s = await snapshot({ fetch: f })
    expect(s.trusted).toBe(false)
    expect(s.untrustedReason).toMatch(/disagree/)
  })
})
