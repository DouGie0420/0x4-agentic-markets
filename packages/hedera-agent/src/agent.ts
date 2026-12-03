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
  slippageBps?: number
  log?: (line: string) => void
}

const USDC = SAUCERSWAP_TESTNET.tokens.USDC

export interface CycleResult { decision: Decision; outcome: 'bought' | 'held' | 'skipped'; tx?: Hex; pending?: Pending; hcs: { topicId: string; sequence: string }[] }

export async function runCycle(d: AgentDeps): Promise<CycleResult> {
  const snap = await d.snapshot()
  const decision = await d.decider.decide(snap, { baseUsd: d.baseUsd, spentTodayUsd: d.ledger.spentToday() })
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
  const tx = await buy(d, verdict.amountUsd, decision)
  hcs.push(tx.hcs)
  return { decision, outcome: 'bought', tx: tx.hash, hcs }
}

/** Sells `usd` testnet USDC for HBAR on SaucerSwap, exact approval, verified output, then logs it. */
export async function buy(d: AgentDeps, usd: number, decision: Decision, approvalId?: string): Promise<{ hash: Hex; hcs: { topicId: string; sequence: string } }> {
  const me = d.wallet.account.address
  const sellAmount = BigInt(Math.round(usd * 10 ** USDC.decimals))
  const agg = new SaucerSwapAggregator({ client: d.pub })
  const q = await agg.quote({ chainId: 296, sellToken: USDC.address, buyToken: NATIVE_EEEE, sellAmount, taker: me, slippageBps: d.slippageBps ?? 100 })
  const allowance = await d.pub.readContract({ address: USDC.address, abi: erc20Abi, functionName: 'allowance', args: [me, q.allowanceTarget!] })
  if (allowance < sellAmount) {
    const h = await d.wallet.writeContract({ address: USDC.address, abi: erc20Abi, functionName: 'approve', args: [q.allowanceTarget!, sellAmount], account: d.wallet.account, chain: d.wallet.chain })
    const r = await d.pub.waitForTransactionReceipt({ hash: h })
    if (r.status !== 'success') throw new Error('approve reverted')
    d.log?.(`approve exactly ${formatUnits(sellAmount, 6)} USDC: ${hashscanTx(h)}`)
  }
  // Hedera charges at least 80% of the gas limit, so the limit is the estimate plus 30%, not a round number.
  // (A first receipt of a token auto-associates it, which the estimate includes.)
  const gas = ((await d.pub.estimateGas({ account: me, to: q.tx.to, data: q.tx.data, value: q.tx.value })) * 13n) / 10n
  const hash = await d.wallet.sendTransaction({ to: q.tx.to, data: q.tx.data, value: q.tx.value, gas, account: d.wallet.account, chain: d.wallet.chain })
  const r = await d.pub.waitForTransactionReceipt({ hash })
  if (r.status !== 'success') throw new Error(`swap reverted: ${hashscanTx(hash)}`)
  // Balance change across the swap's block: HBAR received minus the gas paid in HBAR (testnet pool prices are not market prices).
  const [before, after] = await Promise.all([d.pub.getBalance({ address: me, blockNumber: r.blockNumber - 1n }), d.pub.getBalance({ address: me, blockNumber: r.blockNumber })])
  const netTinybar = weibarToTinybarFloor(after) - weibarToTinybarFloor(before)
  d.ledger.record(usd)
  d.log?.(`bought: ${formatUnits(sellAmount, 6)} USDC -> >= ${tinybarToHbar(q.minBuyAmount)} HBAR (quoted ${tinybarToHbar(q.buyAmount)}), HBAR balance change incl. gas ${tinybarToHbar(netTinybar)}: ${hashscanTx(hash)}`)
  const hcs = await d.audit.append({
    v: 1,
    agent: d.name,
    kind: 'execution',
    at: new Date().toISOString(),
    venue: 'saucerswap-v1',
    sold: { usdc: formatUnits(sellAmount, 6) },
    bought: { hbarQuoted: tinybarToHbar(q.buyAmount), hbarMin: tinybarToHbar(q.minBuyAmount) },
    tx: hash,
    by: decision.decider,
    ...(approvalId ? { approvalId } : {}),
  })
  return { hash, hcs }
}

export const approvalMessage = (id: string) => `0x4 approve ${id}`

/** The owner's approval of a held buy: checked against the owner's address, then executed and logged. */
export async function approve(d: AgentDeps, id: string, signature: Hex): Promise<{ hash: Hex }> {
  const p = d.ledger.pending().find((x) => x.id === id)
  if (!p) throw new Error(`No pending approval ${id}`)
  const ok = await verifyMessage({ address: getAddress(d.owner), message: approvalMessage(id), signature })
  if (!ok) throw new Error('Not signed by the owner')
  d.ledger.setStatus(id, 'approved')
  await d.audit.append({ v: 1, agent: d.name, kind: 'approval', at: new Date().toISOString(), approvalId: id, owner: d.owner, usd: p.amountUsd, signature: `${signature.slice(0, 20)}…` })
  const r = await buy(d, p.amountUsd, p.decision, id)
  d.ledger.setStatus(id, 'executed')
  return { hash: r.hash }
}
