// New for the hackathon, as it runs inside the 0x4 AI Wallet node (closed source): server/src/payments/hederaAudit.ts
/**
 * The AI wallet's audit trail on Hedera Consensus Service (2026-12-04, ETHGlobal Agentic Markets): every swap the
 * agent asks for on Hedera (done, refused, or failed) is appended to one HCS topic, with the agent's own reason, so
 * anyone can read the ordered, timestamped record on HashScan or a mirror node.
 *
 * Written with a separate small Hedera account (HEDERA_AUDIT_OPERATOR_ID / HEDERA_AUDIT_OPERATOR_KEY, ECDSA): it holds
 * only a little HBAR for message fees and never the wallet's money. The spending wallet's key stays in the vault and
 * signs nothing here. The topic (HEDERA_AUDIT_TOPIC_ID, or created once and kept in the data dir) has that account's key
 * as its submit key, so only this node writes to it.
 *
 * Off unless both variables are set. Appending never blocks or fails a swap: it is queued and a failure is logged.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

export interface HederaAuditEntry {
  kind: 'trade' | 'refused' | 'failed' | 'decision'
  [k: string]: unknown
}

export interface HederaAuditSink {
  append(entry: HederaAuditEntry): void
  readonly topicId: string | undefined
}

const MAX_MESSAGE = 1000

/** Shortens the entry until its JSON fits one HCS message (1 KB), longest strings first. */
export function fitMessage(entry: Record<string, unknown>): string {
  const e: Record<string, unknown> = { ...entry }
  let text = JSON.stringify(e)
  for (let guard = 0; Buffer.byteLength(text) > MAX_MESSAGE && guard < 20; guard++) {
    const longest = Object.entries(e).filter(([, v]) => typeof v === 'string').sort((a, b) => String(b[1]).length - String(a[1]).length)[0]
    if (!longest || String(longest[1]).length < 20) break
    e[longest[0]] = `${String(longest[1]).slice(0, Math.max(10, Math.floor(String(longest[1]).length / 2)))}…`
    text = JSON.stringify(e)
  }
  return text
}

export class HederaAudit implements HederaAuditSink {
  private queue: Promise<void> = Promise.resolve()
  private topic: string | undefined
  private client: unknown

  constructor(private readonly o: { operatorId: string; operatorKey: string; topicId?: string; network: 'testnet' | 'mainnet'; dataDir: string; agent: string; log: (line: string) => void }) {
    this.topic = o.topicId
  }

  static fromEnv(env: NodeJS.ProcessEnv, dataDir: string, log: (line: string) => void): HederaAudit | undefined {
    const operatorId = env.HEDERA_AUDIT_OPERATOR_ID?.trim()
    const operatorKey = env.HEDERA_AUDIT_OPERATOR_KEY?.trim()
    if (!operatorId || !operatorKey) return undefined
    const network = (env.AI_WALLET_HEDERA ?? '').trim().toLowerCase() === 'mainnet' ? 'mainnet' : 'testnet'
    return new HederaAudit({ operatorId, operatorKey, ...(env.HEDERA_AUDIT_TOPIC_ID?.trim() ? { topicId: env.HEDERA_AUDIT_TOPIC_ID.trim() } : {}), network, dataDir, agent: env.HEDERA_AUDIT_AGENT_NAME?.trim() || 'ai-wallet', log })
  }

  get topicId(): string | undefined {
    return this.topic
  }

  append(entry: HederaAuditEntry): void {
    const message = fitMessage({ v: 1, agent: this.o.agent, at: new Date().toISOString(), ...entry })
    this.queue = this.queue.then(() => this.submit(message)).catch((err: unknown) => this.o.log(`hedera audit: ${err instanceof Error ? err.message : String(err)}`))
  }

  /** Resolves when everything queued so far was sent (tests, shutdown). */
  flush(): Promise<void> {
    return this.queue
  }

  private async sdk() {
    const sdk = await import('@hiero-ledger/sdk')
    if (!this.client) {
      const key = sdk.PrivateKey.fromStringECDSA(this.o.operatorKey.replace(/^0x/, ''))
      this.client = (this.o.network === 'mainnet' ? sdk.Client.forMainnet() : sdk.Client.forTestnet()).setOperator(sdk.AccountId.fromString(this.o.operatorId), key)
    }
    return { sdk, client: this.client as InstanceType<typeof sdk.Client> }
  }

  private async ensureTopic(): Promise<string> {
    if (this.topic) return this.topic
    const file = path.join(this.o.dataDir, 'hedera-audit.json')
    const saved = await readFile(file, 'utf8').then((t) => (JSON.parse(t) as { topicId?: string }).topicId).catch(() => undefined)
    if (saved) return (this.topic = saved)
    const { sdk, client } = await this.sdk()
    const key = sdk.PrivateKey.fromStringECDSA(this.o.operatorKey.replace(/^0x/, ''))
    const tx = await new sdk.TopicCreateTransaction().setTopicMemo(`0x4 AI wallet decisions: ${this.o.agent}`.slice(0, 100)).setSubmitKey(key.publicKey).execute(client)
    const id = (await tx.getReceipt(client)).topicId!.toString()
    await mkdir(this.o.dataDir, { recursive: true })
    await writeFile(file, JSON.stringify({ topicId: id }), { mode: 0o600 })
    this.o.log(`hedera audit: created topic ${id}`)
    return (this.topic = id)
  }

  private async submit(message: string): Promise<void> {
    const topic = await this.ensureTopic()
    const { sdk, client } = await this.sdk()
    const tx = await new sdk.TopicMessageSubmitTransaction().setTopicId(sdk.TopicId.fromString(topic)).setMessage(message).execute(client)
    const r = await tx.getReceipt(client)
    this.o.log(`hedera audit: #${r.topicSequenceNumber?.toString() ?? '?'} on ${topic}`)
  }
}

/** One audit trail per process: the wallet (wiring.ts) creates it, the trader's journal (trader/tools.ts) reuses it. */
let shared: HederaAudit | undefined | null = null
export function sharedHederaAudit(dataDir: string, log: (line: string) => void): HederaAudit | undefined {
  if (shared === null) shared = HederaAudit.fromEnv(process.env, dataDir, log)
  return shared
}
/** The process's audit trail if the wallet set one up; undefined otherwise (never creates one). */
export const currentHederaAudit = (): HederaAudit | undefined => shared ?? undefined
