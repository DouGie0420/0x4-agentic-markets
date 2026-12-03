/**
 * What the agent looks at before deciding. Public sources, no keys:
 *   - Binance HBARUSDT 1h candles, last 7 days: price, moves, moving averages,
 *     RSI(14), realised volatility, distance from the 7-day high.
 *   - CoinGecko spot price as a second opinion: if the two disagree by more
 *     than `maxSourceGapBps`, the snapshot is marked untrusted and the agent
 *     does not trade on it (a guardrail against one bad feed).
 *   - Optionally headlines from any JSON endpoint the owner configures
 *     (the 0x4 node passes its existing news feed here).
 */
export interface Candle { t: number; o: number; h: number; l: number; c: number; v: number }

export interface MarketSnapshot {
  at: string
  symbol: 'HBAR/USD'
  price: number
  change24hPct: number
  change7dPct: number
  ma24: number
  ma168: number
  rsi14: number
  vol24hPct: number
  fromHigh7dPct: number
  secondSource?: { name: string; price: number; gapBps: number }
  trusted: boolean
  untrustedReason?: string
  headlines?: string[]
}

type Fetch = (url: string) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>

export function rsi(closes: number[], period = 14): number {
  if (closes.length <= period) return 50
  let gain = 0
  let loss = 0
  for (let i = 1; i <= period; i++) {
    const d = closes[i]! - closes[i - 1]!
    if (d > 0) gain += d
    else loss -= d
  }
  gain /= period
  loss /= period
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i]! - closes[i - 1]!
    gain = (gain * (period - 1) + Math.max(d, 0)) / period
    loss = (loss * (period - 1) + Math.max(-d, 0)) / period
  }
  if (loss === 0) return 100
  return 100 - 100 / (1 + gain / loss)
}

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length
const round = (x: number, d = 4) => Number(x.toFixed(d))

export function summarize(candles: Candle[], now = new Date()): Omit<MarketSnapshot, 'trusted' | 'secondSource' | 'headlines' | 'untrustedReason'> {
  if (candles.length < 30) throw new Error('Not enough market data')
  const closes = candles.map((c) => c.c)
  const price = closes[closes.length - 1]!
  const back = (h: number) => closes[Math.max(0, closes.length - 1 - h)]!
  const rets = closes.slice(-25).slice(1).map((c, i) => Math.log(c / closes.slice(-25)[i]!))
  const sd = Math.sqrt(mean(rets.map((r) => (r - mean(rets)) ** 2)))
  const high7d = Math.max(...candles.map((c) => c.h))
  return {
    at: now.toISOString(),
    symbol: 'HBAR/USD',
    price: round(price, 6),
    change24hPct: round(((price - back(24)) / back(24)) * 100, 2),
    change7dPct: round(((price - closes[0]!) / closes[0]!) * 100, 2),
    ma24: round(mean(closes.slice(-24)), 6),
    ma168: round(mean(closes), 6),
    rsi14: round(rsi(closes), 1),
    vol24hPct: round(sd * Math.sqrt(24) * 100, 2),
    fromHigh7dPct: round(((price - high7d) / high7d) * 100, 2),
  }
}

export async function snapshot(opts: { fetch?: Fetch; maxSourceGapBps?: number; newsUrl?: string; now?: Date } = {}): Promise<MarketSnapshot> {
  const f: Fetch = opts.fetch ?? ((url) => fetch(url, { signal: AbortSignal.timeout(10_000) }))
  const res = await f('https://api.binance.com/api/v3/klines?symbol=HBARUSDT&interval=1h&limit=168')
  if (!res.ok) throw new Error(`Market data answered ${res.status}`)
  const rows = (await res.json()) as unknown[][]
  const candles: Candle[] = rows.map((r) => ({ t: Number(r[0]), o: Number(r[1]), h: Number(r[2]), l: Number(r[3]), c: Number(r[4]), v: Number(r[5]) }))
  const base = summarize(candles, opts.now)
  const snap: MarketSnapshot = { ...base, trusted: true }

  try {
    const g = await f('https://api.coingecko.com/api/v3/simple/price?ids=hedera-hashgraph&vs_currencies=usd')
    const p = Number(((await g.json()) as { 'hedera-hashgraph'?: { usd?: number } })['hedera-hashgraph']?.usd)
    if (p > 0) {
      const gapBps = Math.round((Math.abs(p - base.price) / base.price) * 10_000)
      snap.secondSource = { name: 'coingecko', price: p, gapBps }
      if (gapBps > (opts.maxSourceGapBps ?? 200)) {
        snap.trusted = false
        snap.untrustedReason = `price sources disagree by ${(gapBps / 100).toFixed(2)}%`
      }
    }
  } catch {
    // One source is enough to decide a small DCA buy; the decision log says which were used.
  }

  if (opts.newsUrl) {
    try {
      const n = await f(opts.newsUrl)
      const body = (await n.json()) as unknown
      const items = Array.isArray(body) ? body : ((body as { items?: unknown[]; data?: unknown[] }).items ?? (body as { data?: unknown[] }).data ?? [])
      snap.headlines = items.map((x) => (typeof x === 'string' ? x : String((x as { title?: unknown }).title ?? ''))).filter(Boolean).slice(0, 8).map((s) => s.slice(0, 160))
    } catch {}
  }
  return snap
}
