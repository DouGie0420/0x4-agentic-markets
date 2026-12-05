/**
 * One cycle of the Hedera DCA agent:
 *
 *   market snapshot -> decision -> owner limits -> (buy on SaucerSwap | hold for approval | skip)
 *   and every step appended to the agent's HCS topic.
 *
 * Approvals: a held buy runs only with the owner's signature over
 * "0x4 approve <id>" from the owner's address. The agent's key cannot
 * approve its own request; in the 0x4 app this is the one-tap approval card.
 */
import type { Purchase } from './signal.js'
import { erc20Abi, formatUnits, getAddress, verifyMessage, type Account, type Address, type Chain, type Hex, type PublicClient, type Transport, type WalletClient } from 'viem'
import { NATIVE_EEEE } from '../../uniswap-route/src/addresses.js'
import { hashscanTx, SAUCERSWAP_TESTNET, tinybarToHbar, weibarToTinybarFloor } from './chain.js'
import type { Decider, Decision } from './decide.js'
import { check, type Ledger, type Limits, type Pending } from './guard.js'
import type { AuditLog } from './hcs.js'
import type { MarketSnapshot } from './market.js'
import { SaucerSwapAggregator } from './saucerswap.js'

export interface AgentDeps {
  name: string
  pub: PublicClient
  wallet: WalletClient<Transport, Chain, Account>
  decider: Decider
  limits: Limits
  baseUsd: number
  ledger: Ledger
  audit: AuditLog
  owner: Address
  snapshot: () => Promise<MarketSnapshot>
  /** Buys the analyst agent's signal over x402 before deciding (signal.ts signalBuyer); null: decide alone. */
  signal?: () => Promise<Purchase | null>
  slippageBps?: number
  log?: (line: string) => void
}

const USDC = SAUCERSWAP_TESTNET.tokens.USDC

export interface CycleResult { decision: Decision; outcome: 'bought' | 'sold' | 'held' | 'skipped'; tx?: Hex; pending?: Pending; hcs: { topicId: string; sequence: string }[] }

export async function runCycle(d: AgentDeps): Promise<CycleResult> {
  const snap = await d.snapshot()
  const bought = d.signal ? await d.signal() : null
  if (bought) d.log?.(`bought a signal from ${bought.signal.from} for ${bought.paidTinybar} tinybar (${bought.paymentTx ?? 'no tx id'}): ${bought.signal.view} ${bought.signal.confidence}`)
  const decision = await d.decider.decide(snap, { baseUsd: d.baseUsd, spentTodayUsd: d.ledger.spentToday(), ...(bought ? { signal: bought.signal } : {}) })
  const verdict = check(decision, d.limits, d.ledger)
  d.log?.(`decision ${decision.action} $${decision.amountUsd} (${decision.decider}): ${decision.reasons.join('; ')} -> ${verdict.verdict}`)
  const hcs: CycleResult['hcs'] = []
  const logged = await d.audit.append({
    v: 1,
    agent: d.name,
    kind: 'decision',
    at: new Date().toISOString(),
    market: { price: snap.price, ma168: snap.ma168, rsi14: snap.rsi14, vol24hPct: snap.vol24hPct, change24hPct: snap.change24hPct, trusted: snap.trusted, src2gapBps: snap.secondSource?.gapBps },
    decision: { action: decision.action, usd: decision.amountUsd, by: decision.decider, why: decision.reasons.slice(0, 5).map((r) => r.slice(0, 110)) },
    limits: { single: d.limits.maxSingleUsd, daily: d.limits.dailyMaxUsd, spentToday: d.ledger.spentToday() },
    ...(bought ? { signal: { from: bought.signal.from, view: bought.signal.view, confidence: bought.signal.confidence, paidTinybar: bought.paidTinybar, x402Tx: bought.paymentTx } } : d.signal ? { signal: 'not bought' } : {}),
    verdict: verdict.verdict,
    ...(verdict.verdict === 'held' ? { approvalId: verdict.pending.id, heldBecause: verdict.pending.why } : {}),
    ...(verdict.verdict === 'skip' ? { skipped: verdict.why } : {}),
  })
  hcs.push(logged)
  if (verdict.verdict === 'skip') return { decision, outcome: 'skipped', hcs }
  if (verdict.verdict === 'held') {
    d.log?.(`held for the owner: approval ${verdict.pending.id} (${verdict.pending.why})`)
    return { decision, outcome: 'held', pending: verdict.pending, hcs }
  }
  const tx = await trade(d, decision.action === 'sell' ? 'sell' : 'buy', verdict.amountUsd, decision)
  hcs.push(tx.hcs)
  return { decision, outcome: decision.action === 'sell' ? 'sold' : 'bought', tx: tx.hash, hcs }
}

/** HBAR the agent never sells below: it pays every transaction's gas in HBAR. */
export const HBAR_RESERVE_TINYBAR = 100n * 100_000_000n

/**
 * Executes a decision on SaucerSwap: buy = `usd` testnet USDC -> HBAR (exact approval);
 * sell = HBAR worth `usd` at the pool's own price -> USDC (never below the HBAR reserve).
 * Gas limit = estimate + 30% (Hedera charges at least 80% of the limit). Logs to HCS.
 */
export async function trade(d: AgentDeps, side: 'buy' | 'sell', usd: number, decision: Decision, approvalId?: string): Promise<{ hash: Hex; hcs: { topicId: string; sequence: string } }> {
  const me = d.wallet.account.address
  const agg = new SaucerSwapAggregator({ client: d.pub })
  const slippageBps = d.slippageBps ?? 100
  let q: Awaited<ReturnType<SaucerSwapAggregator['quote']>>
  if (side === 'buy') {
    const sellAmount = BigInt(Math.round(usd * 10 ** USDC.decimals))
    q = await agg.quote({ chainId: 296, sellToken: USDC.address, buyToken: NATIVE_EEEE, sellAmount, taker: me, slippageBps })
    const allowance = await d.pub.readContract({ address: USDC.address, abi: erc20Abi, functionName: 'allowance', args: [me, q.allowanceTarget!] })
    if (allowance < sellAmount) {
      const h = await d.wallet.writeContract({ address: USDC.address, abi: erc20Abi, functionName: 'approve', args: [q.allowanceTarget!, sellAmount], account: d.wallet.account, chain: d.wallet.chain })
      const r = await d.pub.waitForTransactionReceipt({ hash: h })
      if (r.status !== 'success') throw new Error('approve reverted')
      d.log?.(`approve exactly ${formatUnits(sellAmount, 6)} USDC: ${hashscanTx(h)}`)
    }
  } else {
    // How much HBAR is `usd` here: the pool's own price for 1 HBAR (testnet pools are not market prices).
    const one = await agg.quote({ chainId: 296, sellToken: NATIVE_EEEE, buyToken: USDC.address, sellAmount: 100_000_000n, taker: me, slippageBps })
    const tinybar = (BigInt(Math.round(usd * 10 ** USDC.decimals)) * 100_000_000n) / one.buyAmount
    const balance = weibarToTinybarFloor(await d.pub.getBalance({ address: me }))
    if (balance - tinybar < HBAR_RESERVE_TINYBAR) throw new Error(`Selling ${tinybarToHbar(tinybar)} HBAR would go under the ${tinybarToHbar(HBAR_RESERVE_TINYBAR)} HBAR gas reserve`)
    q = await agg.quote({ chainId: 296, sellToken: NATIVE_EEEE, buyToken: USDC.address, sellAmount: tinybar, taker: me, slippageBps })
  }
  const gas = ((await d.pub.estimateGas({ account: me, to: q.tx.to, data: q.tx.data, value: q.tx.value })) * 13n) / 10n
  const hash = await d.wallet.sendTransaction({ to: q.tx.to, data: q.tx.data, value: q.tx.value, gas, account: d.wallet.account, chain: d.wallet.chain })
  const r = await d.pub.waitForTransactionReceipt({ hash })
  if (r.status !== 'success') throw new Error(`swap reverted: ${hashscanTx(hash)}`)
  d.ledger.record(usd)
  const sold = side === 'buy' ? { usdc: formatUnits(q.sellAmount, 6) } : { hbar: tinybarToHbar(q.sellAmount) }
  const got = side === 'buy' ? { hbarQuoted: tinybarToHbar(q.buyAmount), hbarMin: tinybarToHbar(q.minBuyAmount) } : { usdcQuoted: formatUnits(q.buyAmount, 6), usdcMin: formatUnits(q.minBuyAmount, 6) }
  d.log?.(`${side === 'buy' ? 'bought' : 'sold'}: ${JSON.stringify(sold)} -> ${JSON.stringify(got)}: ${hashscanTx(hash)}`)
  const hcs = await d.audit.append({ v: 1, agent: d.name, kind: 'execution', at: new Date().toISOString(), venue: 'saucerswap-v1', side, sold, bought: got, tx: hash, by: decision.decider, ...(approvalId ? { approvalId } : {}) })
  return { hash, hcs }
}

/** Kept for callers of the first version: a buy. */
export const buy = (d: AgentDeps, usd: number, decision: Decision, approvalId?: string) => trade(d, 'buy', usd, decision, approvalId)

export const approvalMessage = (id: string) => `0x4 approve ${id}`

/** The owner's approval of a held buy: checked against the owner's address, then executed and logged. */
export async function approve(d: AgentDeps, id: string, signature: Hex): Promise<{ hash: Hex }> {
  const p = d.ledger.pending().find((x) => x.id === id)
  if (!p) throw new Error(`No pending approval ${id}`)
  const ok = await verifyMessage({ address: getAddress(d.owner), message: approvalMessage(id), signature })
  if (!ok) throw new Error('Not signed by the owner')
  d.ledger.setStatus(id, 'approved')
  await d.audit.append({ v: 1, agent: d.name, kind: 'approval', at: new Date().toISOString(), approvalId: id, owner: d.owner, usd: p.amountUsd, signature: `${signature.slice(0, 20)}…` })
  const r = await trade(d, p.decision.action === 'sell' ? 'sell' : 'buy', p.amountUsd, p.decision, id)
  d.ledger.setStatus(id, 'executed')
  return { hash: r.hash }
}
