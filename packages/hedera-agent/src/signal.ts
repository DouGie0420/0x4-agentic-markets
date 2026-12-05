/**
 * Two agents that work together and pay each other over x402 on Hedera (2026-12-05).
 *
 *   Analyst agent (its own Hedera account): reads the HBAR market and sells a short signal at GET /signal/hbar,
 *   gated by x402 (exact scheme, HBAR). The facilitator checks the payment and submits it on Hedera; the analyst
 *   never sees the buyer's key and never pays a network fee.
 *
 *   Trader agent (runCycle in agent.ts): before each decision it buys the signal with its own HBAR, within a daily
 *   data budget, and passes it to its decider. The signal is advice: the trader still decides, and the owner's
 *   limits still apply. The purchase (what it paid, the settlement transaction) goes into the trader's HCS record.
 *
 * Built on the official x402 packages (@x402/core, @x402/hedera, @x402/express, @x402/fetch).
 */
import express from 'express'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { HTTPFacilitatorClient } from '@x402/core/server'
import { x402Client } from '@x402/core/client'
import { paymentMiddleware, x402ResourceServer } from '@x402/express'
import { createClientHederaSigner } from '@x402/hedera'
import { ExactHederaScheme as ExactHederaClient } from '@x402/hedera/exact/client'
import { ExactHederaScheme as ExactHederaServer } from '@x402/hedera/exact/server'
import { decodePaymentResponseHeader, wrapFetchWithPayment } from '@x402/fetch'
import { PrivateKey } from '@hiero-ledger/sdk'
import type { MarketSnapshot } from './market.js'

export const HEDERA_TESTNET = 'hedera:testnet'
/** Blocky402: the Hedera x402 facilitator listed in the Hedera docs and the prize resources (no key needed). */
export const DEFAULT_FACILITATOR = 'https://api.testnet.blocky402.com'
export const HBAR_ASSET = '0.0.0'
export const TINYBAR_PER_HBAR = 100_000_000n

export interface Signal {
  v: 1
  from: string
  at: string
  price: number
  view: 'accumulate' | 'take-profit' | 'wait'
  /** 0..1 */
  confidence: number
  reasons: string[]
}

const r2 = (x: number) => Math.round(x * 100) / 100

/**
 * The analyst's own read of the market. It looks at trend and momentum, not at the trader's budget:
 * a different lens from the trader's smart DCA, which is what makes a second opinion worth paying for.
 */
export function analyze(s: MarketSnapshot, from: string, now = new Date()): Signal {
  const trend = (s.price - s.ma168) / s.ma168
  const reasons: string[] = []
  let view: Signal['view'] = 'wait'
  let confidence = 0.4
  if (!s.trusted) {
    reasons.push(`market data not trusted (${s.untrustedReason ?? 'sources disagree'}): no call`)
    return { v: 1, from, at: now.toISOString(), price: s.price, view: 'wait', confidence: 0.2, reasons }
  }
  if (s.rsi14 < 35 && trend < -0.02) {
    view = 'accumulate'
    confidence = Math.min(0.9, 0.55 + (35 - s.rsi14) / 50 + Math.min(0.15, -trend))
    reasons.push(`oversold: RSI ${r2(s.rsi14)} under 35, price ${r2(trend * 100)}% below the 7-day average`)
  } else if (s.rsi14 > 68 && trend > 0.04) {
    view = 'take-profit'
    confidence = Math.min(0.9, 0.55 + (s.rsi14 - 68) / 50 + Math.min(0.15, trend))
    reasons.push(`overheated: RSI ${r2(s.rsi14)} over 68, price ${r2(trend * 100)}% above the 7-day average`)
  } else if (trend < 0 && s.rsi14 < 50) {
    view = 'accumulate'
    confidence = 0.5
    reasons.push(`mild weakness: price under the 7-day average, RSI ${r2(s.rsi14)}`)
  } else {
    reasons.push(`no edge: RSI ${r2(s.rsi14)}, price ${r2(trend * 100)}% from the 7-day average`)
  }
  if (s.vol24hPct > 8) {
    confidence = Math.max(0.2, confidence - 0.15)
    reasons.push(`high volatility (${r2(s.vol24hPct)}% in 24h): lower confidence`)
  }
  return { v: 1, from, at: now.toISOString(), price: s.price, view, confidence: r2(confidence), reasons }
}

/** The analyst's HTTP service: GET /signal/hbar behind x402; GET /health is free. */
export function createAnalystApp(o: {
  name: string
  payTo: string
  priceTinybar: bigint
  snapshot: () => Promise<MarketSnapshot>
  facilitatorUrl?: string
  log?: (line: string) => void
}) {
  const facilitator = new HTTPFacilitatorClient({ url: o.facilitatorUrl ?? DEFAULT_FACILITATOR })
  const server = new x402ResourceServer(facilitator).register(HEDERA_TESTNET, new ExactHederaServer())
  const app = express()
  app.get('/health', (_req, res) => { res.json({ ok: true, agent: o.name, payTo: o.payTo, priceTinybar: o.priceTinybar.toString() }) })
  app.use(paymentMiddleware({
    'GET /signal/hbar': {
      accepts: [{ scheme: 'exact', network: HEDERA_TESTNET, payTo: o.payTo, price: { amount: o.priceTinybar.toString(), asset: HBAR_ASSET } }],
      description: 'HBAR market signal from the 0x4 analyst agent',
      mimeType: 'application/json',
    },
  }, server))
  app.get('/signal/hbar', async (_req, res) => {
    const signal = analyze(await o.snapshot(), o.name)
    o.log?.(`sold a signal: ${signal.view} (${signal.confidence})`)
    res.json(signal)
  })
  return app
}

export interface Purchase { signal: Signal; paidTinybar: string; paymentTx?: string; payer?: string }

/** Remembers what the trader spent on data today (UTC), so it cannot overspend its data budget. */
export class DataBudget {
  constructor(private readonly file: string, private readonly dailyTinybar: bigint, private readonly now = () => new Date()) {}
  private read(): { day: string; spent: string } {
    const day = this.now().toISOString().slice(0, 10)
    if (!existsSync(this.file)) return { day, spent: '0' }
    const s = JSON.parse(readFileSync(this.file, 'utf8')) as { day: string; spent: string }
    return s.day === day ? s : { day, spent: '0' }
  }
  left(): bigint { return this.dailyTinybar - BigInt(this.read().spent) }
  spend(tinybar: bigint): void { const s = this.read(); writeFileSync(this.file, JSON.stringify({ day: s.day, spent: (BigInt(s.spent) + tinybar).toString() })) }
}

/**
 * The trader's side: a fetch that pays x402 with the trader's own Hedera account. Returns null (and the trader
 * decides alone) when the analyst is down, asks more than maxPriceTinybar, or the daily data budget is used up.
 */
export function signalBuyer(o: {
  url: string
  accountId: string
  keyHex: string
  maxPriceTinybar: bigint
  budget: DataBudget
  log?: (line: string) => void
  fetch?: typeof globalThis.fetch
}): () => Promise<Purchase | null> {
  const signer = createClientHederaSigner(o.accountId, PrivateKey.fromStringECDSA(o.keyHex.replace(/^0x/, '').slice(-64)), { network: HEDERA_TESTNET })
  // What the analyst actually asked for this time (set by the policy just before the payment is built).
  let asked: bigint | undefined
  const client = new x402Client()
    .register('hedera:*', new ExactHederaClient(signer))
    // HBAR is not one of x402's default stablecoins: allow it explicitly, capped per payment.
    .setSpendControls({ maxAmountPerPayment: false, allowedAssets: [{ network: HEDERA_TESTNET, asset: HBAR_ASSET, maxAmountPerPayment: o.maxPriceTinybar.toString() }] })
    // Never pay more than the cap, and never past today's budget: no matching requirement means no payment.
    .registerPolicy((_version, reqs) => {
      const ok = reqs.filter((r) => r.asset === HBAR_ASSET && BigInt(r.amount) <= o.maxPriceTinybar && BigInt(r.amount) <= o.budget.left())
      asked = ok[0] ? BigInt(ok[0].amount) : undefined
      return ok
    })
  const pay = wrapFetchWithPayment(o.fetch ?? globalThis.fetch, client)
  return async () => {
    asked = undefined
    try {
      const res = await pay(o.url, { signal: AbortSignal.timeout(60_000) })
      if (!res.ok) { o.log?.(`signal not bought: HTTP ${res.status}`); return null }
      const signal = (await res.json()) as Signal
      const header = res.headers.get('PAYMENT-RESPONSE') ?? res.headers.get('X-PAYMENT-RESPONSE')
      const settled = header ? (decodePaymentResponseHeader(header) as { transaction?: string; payer?: string; success?: boolean }) : undefined
      const paid = asked ?? 0n
      if (paid > 0n && settled?.success !== false) o.budget.spend(paid)
      return { signal, paidTinybar: paid.toString(), ...(settled?.transaction ? { paymentTx: settled.transaction } : {}), ...(settled?.payer ? { payer: settled.payer } : {}) }
    } catch (err) {
      o.log?.(`signal not bought: ${String(err instanceof Error ? err.message : err).slice(0, 160)}`)
      return null
    }
  }
}
