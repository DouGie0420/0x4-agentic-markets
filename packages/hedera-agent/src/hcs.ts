/**
 * The decision audit trail on Hedera Consensus Service. One topic per agent;
 * its submit key is the agent's key, so only the agent can append, and
 * anyone can read the ordered, timestamped log on HashScan or a mirror node.
 *
 * HCS has no EVM precompile, so this uses the Hiero (Hedera) SDK with the
 * agent's ECDSA key as operator. Messages over 1 KB are chunked by the SDK.
 */
import { AccountId, Client, PrivateKey, TopicCreateTransaction, TopicId, TopicMessageSubmitTransaction } from '@hiero-ledger/sdk'

export interface AuditEntry {
  v: 1
  agent: string
  kind: 'decision' | 'approval' | 'execution'
  at: string
  [k: string]: unknown
}

export class AuditLog {
  private readonly client: Client
  private readonly key: PrivateKey
  constructor(private readonly opts: { operatorId: string; operatorKeyHex: string; topicId?: string; network?: 'testnet' | 'mainnet' }) {
    this.key = PrivateKey.fromStringECDSA(opts.operatorKeyHex.replace(/^0x/, ''))
    this.client = (opts.network === 'mainnet' ? Client.forMainnet() : Client.forTestnet()).setOperator(AccountId.fromString(opts.operatorId), this.key)
  }

  get topicId(): string | undefined {
    return this.opts.topicId
  }

  /** Creates the agent's topic (submit key = agent key) if there is none yet. */
  async ensureTopic(memo: string): Promise<string> {
    if (this.opts.topicId) return this.opts.topicId
    const tx = await new TopicCreateTransaction().setTopicMemo(memo.slice(0, 100)).setSubmitKey(this.key.publicKey).setAdminKey(this.key.publicKey).execute(this.client)
    const receipt = await tx.getReceipt(this.client)
    this.opts.topicId = receipt.topicId!.toString()
    return this.opts.topicId
  }

  async append(entry: AuditEntry): Promise<{ topicId: string; sequence: string; txId: string }> {
    if (!this.opts.topicId) throw new Error('No topic: call ensureTopic first')
    const tx = await new TopicMessageSubmitTransaction().setTopicId(TopicId.fromString(this.opts.topicId)).setMessage(JSON.stringify(entry)).setMaxChunks(4).execute(this.client)
    const receipt = await tx.getReceipt(this.client)
    return { topicId: this.opts.topicId, sequence: receipt.topicSequenceNumber?.toString() ?? '?', txId: tx.transactionId.toString() }
  }

  close() {
    this.client.close()
  }
}

/** Reads the log back from the public mirror node (what the README and the demo link to). */
export async function readAudit(topicId: string, limit = 25, network: 'testnet' | 'mainnet' = 'testnet'): Promise<{ sequence: number; at: string; entry: unknown }[]> {
  const base = network === 'mainnet' ? 'https://mainnet.mirrornode.hedera.com' : 'https://testnet.mirrornode.hedera.com'
  const r = await fetch(`${base}/api/v1/topics/${topicId}/messages?order=desc&limit=${limit}`)
  if (!r.ok) throw new Error(`mirror node answered ${r.status}`)
  const body = (await r.json()) as { messages: { sequence_number: number; consensus_timestamp: string; message: string; chunk_info?: { number: number; total: number } }[] }
  return body.messages
    .filter((m) => !m.chunk_info || m.chunk_info.total === 1)
    .map((m) => {
      const text = Buffer.from(m.message, 'base64').toString('utf8')
      let entry: unknown = text
      try {
        entry = JSON.parse(text)
      } catch {}
      return { sequence: m.sequence_number, at: new Date(Number(m.consensus_timestamp.split('.')[0]) * 1000).toISOString(), entry }
    })
}
