/**
 * `UniswapAggregator`: the Uniswap Trading API as a route behind the
 * wallet's `SwapAggregator` interface.
 *
 *   POST /quote  EXACT_INPUT, protocols V2+V3+V4, BEST_PRICE, swapper = taker
 *   POST /swap   the quote -> the transaction
 *
 * Headers on every call:
 *   - `x-permit2-disabled: true`: the approve -> swap flow through Uniswap's
 *     swap proxy. The wallet's engine already does exact approvals and never
 *     holds signatures for later; Permit2 would need an EIP-712 signature
 *     held between quote and swap, which the AI Wallet's key policy forbids.
 *   - `x-universal-router-version: 2.1.2`: pins the calldata layout the
 *     decoder reads (2.0 and 2.1.1 were sunset on 2026-10-21).
 *
 * Requests never follow redirects (`redirect: 'error'`), so the API key is
 * only ever sent to the configured host, and an upstream error body is never
 * passed on: only its status and a short error code are reported.
 *
 * Nothing from the API's JSON is trusted for safety. The transaction is
 * decoded (decode.ts) and must:
 *   - call the documented proxy (ERC-20 in) or the chain's documented
 *     Universal Router (ETH in), and the proxy must forward to that router;
 *   - sell exactly the requested token and amount;
 *   - pay every output leg to the taker, through plain swap commands only;
 *   - expire within `maxDeadlineSeconds`.
 * `minBuyAmount` is the output the calldata guarantees to the taker, so the
 * engine's slippage cap is checked against what the chain will enforce.
 *
 * The API key is the platform's. In the app and on a user's node, `baseUrl`
 * is the 0x4 gateway's proxy (authenticated with `bearer`), which adds the
 * key; `apiKey` is for local development and the live test script only.
 */
import { getAddress, isAddress, type Address, type Hex } from 'viem'
import { isNative, isSwapProxy, NATIVE, ROUTER_VERSION, UNIVERSAL_ROUTER } from './addresses.js'
import { AggregatorError, type SwapAggregator, type SwapQuote, type SwapQuoteRequest } from './aggregator.js'
import { DecodeError, decodeUniswapSwap, type DecodedUniswapSwap } from './decode.js'

export const UNISWAP_API = 'https://trade-api.gateway.uniswap.org/v1'

type Fetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal; redirect?: 'error' },
) => Promise<{ status: number; json(): Promise<unknown> }>

export interface UniswapAggregatorOptions {
  /** Trading API base: Uniswap's own, or the 0x4 gateway proxy in front of it. */
  baseUrl?: string
  apiKey?: string
  bearer?: string
  fetch?: Fetch
  timeoutMs?: number
  /** Longest deadline accepted on a swap, from now. Default 30 minutes. */
  maxDeadlineSeconds?: number
  nowSec?: () => number
  /** Spacing between API calls (the API allows 6 per second). Default 170 ms. */
  minIntervalMs?: number
  /**
   * The wallet's own swap fee, taken by the router from the output and paid
   * straight to `recipient` (Trading API `integratorFees`). The main wallet
   * charges the same rate on every route, so routes compete on equal terms.
   */
  integratorFee?: { recipient: Address; bips: number }
}

/** A quote plus what was read from its calldata (for the guard and the swap log). */
export interface UniswapQuote extends SwapQuote {
  decoded: DecodedUniswapSwap
  /** The API's own figures, kept for the log and for FEEDBACK.md comparisons. */
  api: { requestId?: string; quoteId?: string; minimumAmount?: string; gasFeeUSD?: string; priceImpact?: number }
}

const asApiToken = (t: Address): Address => (isNative(t) ? NATIVE : t)

export class UniswapAggregator implements SwapAggregator {
  readonly id = 'uniswap'
  private last = 0

  constructor(private readonly opts: UniswapAggregatorOptions = {}) {}

  private async post(path: string, body: unknown): Promise<Record<string, unknown>> {
    const gap = this.opts.minIntervalMs ?? 170
    const wait = this.last + gap - Date.now()
    if (wait > 0) await new Promise((r) => setTimeout(r, wait))
    this.last = Date.now()
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'application/json',
      'x-permit2-disabled': 'true',
      'x-universal-router-version': ROUTER_VERSION,
    }
    if (this.opts.apiKey) headers['x-api-key'] = this.opts.apiKey
    if (this.opts.bearer) headers.authorization = `Bearer ${this.opts.bearer}`
    const doFetch: Fetch = this.opts.fetch ?? ((url, init) => fetch(url, init))
    let res: { status: number; json(): Promise<unknown> }
    try {
      res = await doFetch(`${this.opts.baseUrl ?? UNISWAP_API}${path}`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.opts.timeoutMs ?? 15_000),
        // The key must never follow a redirect to another host.
        redirect: 'error',
      })
    } catch (err) {
      throw new AggregatorError('unavailable', `Uniswap did not answer: ${String(err).slice(0, 120)}`)
    }
    const json = (await res.json().catch(() => undefined)) as Record<string, unknown> | undefined
    if (res.status === 404 && json && /NoRoute|No.?Quote|NO_ROUTE/i.test(String(json.errorCode ?? json.detail ?? ''))) {
      throw new AggregatorError('no_liquidity', 'Uniswap has no route for this pair and amount')
    }
    if (res.status !== 200 || !json) {
      // Only a short, plain error code is echoed; never the upstream body.
      const code = typeof json?.errorCode === 'string' && /^[A-Za-z0-9_]{1,64}$/.test(json.errorCode) ? ` (${json.errorCode})` : ''
      throw new AggregatorError('unavailable', `Uniswap answered ${res.status}${code}`)
    }
    return json
  }

  async quote(req: SwapQuoteRequest): Promise<UniswapQuote> {
    const router = UNIVERSAL_ROUTER[req.chainId]
    if (!router) throw new AggregatorError('unavailable', `Uniswap is not set up for chain ${req.chainId}`)
    if (req.slippageBps < 0 || req.slippageBps > 5_000) throw new AggregatorError('bad_quote', 'Slippage out of range')

    const q = await this.post('/quote', {
      type: 'EXACT_INPUT',
      amount: req.sellAmount.toString(),
      tokenInChainId: req.chainId,
      tokenOutChainId: req.chainId,
      tokenIn: asApiToken(req.sellToken),
      tokenOut: asApiToken(req.buyToken),
      swapper: req.taker,
      slippageTolerance: req.slippageBps / 100,
      routingPreference: 'BEST_PRICE',
      protocols: ['V2', 'V3', 'V4'],
      ...(this.opts.integratorFee && this.opts.integratorFee.bips > 0 ? { integratorFees: [{ recipient: this.opts.integratorFee.recipient, bips: this.opts.integratorFee.bips }] } : {}),
    })
    // UniswapX (DUTCH_*, PRIORITY) needs Permit2 and a filler; only on-chain AMM routes are taken.
    if (q.routing !== 'CLASSIC') throw new AggregatorError('bad_quote', `Uniswap offered a ${String(q.routing)} route; only CLASSIC is accepted`)
    if (q.permitData) throw new AggregatorError('bad_quote', 'Uniswap asked for a Permit2 signature in the proxy flow')
    const quote = q.quote as Record<string, unknown> | undefined
    if (!quote) throw new AggregatorError('bad_quote', 'The quote is empty')

    const s = await this.post('/swap', { quote })
    const swap = s.swap as Record<string, unknown> | undefined
    if (!swap) throw new AggregatorError('bad_quote', 'Uniswap returned no transaction')
    const tx = {
      to: addr(swap.to, 'transaction target'),
      data: hex(swap.data),
      value: big(swap.value ?? '0', 'value'),
      ...(swap.gasLimit !== undefined && swap.gasLimit !== null ? { gas: big(swap.gasLimit, 'gas') } : {}),
    }

    let decoded: DecodedUniswapSwap
    try {
      decoded = decodeUniswapSwap(tx, req.taker, this.opts.integratorFee ? { fee: { recipient: this.opts.integratorFee.recipient, maxBips: this.opts.integratorFee.bips } } : {})
    } catch (err) {
      throw new AggregatorError('bad_quote', err instanceof DecodeError ? err.message : 'The swap transaction cannot be read')
    }
    const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
    if (decoded.via === 'proxy') {
      if (!isSwapProxy(tx.to)) throw new AggregatorError('bad_quote', `The swap would call ${tx.to}, not Uniswap's swap proxy`)
      if (!same(decoded.router, router)) throw new AggregatorError('bad_quote', `The proxy would forward to ${decoded.router}, not the Universal Router`)
    } else if (!same(tx.to, router)) {
      throw new AggregatorError('bad_quote', `The swap would call ${tx.to}, not the Universal Router`)
    }
    if (!same(asApiToken(decoded.sellToken), asApiToken(req.sellToken)) || decoded.sellAmount !== req.sellAmount) {
      throw new AggregatorError('bad_quote', 'The swap sells another token or amount than asked')
    }
    const now = BigInt((this.opts.nowSec ?? (() => Math.floor(Date.now() / 1000)))())
    if (decoded.deadline <= now || decoded.deadline > now + BigInt(this.opts.maxDeadlineSeconds ?? 1800)) {
      throw new AggregatorError('bad_quote', 'The swap deadline is outside the allowed window')
    }
    const minBuyAmount = decoded.guaranteed[asApiToken(req.buyToken).toLowerCase()] ?? 0n
    if (minBuyAmount === 0n) throw new AggregatorError('bad_quote', 'The swap guarantees none of the token asked for')

    const output = (quote.output ?? {}) as Record<string, unknown>
    // With a fee, `output.amount` is before the fee and `minimumAmount` after it; the wallet's own
    // share is the aggregatedOutputs entry addressed to it.
    const gross = big(output.amount, 'output amount')
    const mine = Array.isArray(quote.aggregatedOutputs)
      ? (quote.aggregatedOutputs as Record<string, unknown>[]).find((o) => typeof o.recipient === 'string' && same(o.recipient, req.taker) && o.fee === undefined)
      : undefined
    const buyAmount = mine ? big(mine.amount, 'output amount') : gross
    if (minBuyAmount > buyAmount) throw new AggregatorError('bad_quote', 'The quote is inconsistent')
    if (decoded.feeBips > 0 && !mine) throw new AggregatorError('bad_quote', 'The quote does not say what reaches the wallet after the fee')

    return {
      aggregator: this.id,
      sellToken: req.sellToken,
      buyToken: req.buyToken,
      sellAmount: req.sellAmount,
      buyAmount,
      minBuyAmount,
      // ETH in needs no approval; ERC-20 in is approved (exactly) to the proxy the transaction calls.
      allowanceTarget: decoded.via === 'proxy' ? tx.to : null,
      tx,
      ...(gross > buyAmount ? { fee: gross - buyAmount } : {}),
      route: routeOf(quote.route),
      decoded,
      api: {
        ...(typeof s.requestId === 'string' ? { requestId: s.requestId } : {}),
        ...(typeof quote.quoteId === 'string' ? { quoteId: quote.quoteId } : {}),
        ...(typeof output.minimumAmount === 'string' ? { minimumAmount: output.minimumAmount } : {}),
        ...(typeof quote.gasFeeUSD === 'string' ? { gasFeeUSD: quote.gasFeeUSD } : {}),
        ...(typeof quote.priceImpact === 'number' ? { priceImpact: quote.priceImpact } : {}),
      },
    }
  }
}

/** "uniswap-v3 0.05% 85%", one per split, for the swap log. */
function routeOf(route: unknown): string[] {
  if (!Array.isArray(route)) return []
  const splits = route.filter(Array.isArray) as Record<string, unknown>[][]
  const total = splits.reduce((n, hops) => n + Number(hops[0]?.amountIn ?? 0), 0)
  return splits.slice(0, 10).map((hops) => {
    const kind = String(hops[0]?.type ?? 'pool').replace('-pool', '')
    const fees = hops.map((h) => (h.fee !== undefined ? `${Number(h.fee) / 10_000}%` : '')).filter(Boolean)
    const share = total > 0 ? ` ${Math.round((Number(hops[0]?.amountIn ?? 0) / total) * 100)}%` : ''
    return `uniswap-${kind} ${fees.join('>')}${share}`.trim()
  })
}

function addr(value: unknown, what: string): Address {
  if (typeof value !== 'string' || !isAddress(value, { strict: false })) throw new AggregatorError('bad_quote', `The ${what} is not an address`)
  return getAddress(value)
}

function hex(value: unknown): Hex {
  if (typeof value !== 'string' || !/^0x[0-9a-fA-F]*$/.test(value) || value.length < 10) throw new AggregatorError('bad_quote', 'The swap has no calldata')
  return value as Hex
}

function big(value: unknown, what: string): bigint {
  if (typeof value !== 'string' && typeof value !== 'number') throw new AggregatorError('bad_quote', `The quote has no ${what}`)
  const text = String(value)
  if (/^0x[0-9a-fA-F]+$/.test(text)) return BigInt(text)
  if (!/^\d{1,78}$/.test(text)) throw new AggregatorError('bad_quote', `The ${what} is not a whole number`)
  return BigInt(text)
}
