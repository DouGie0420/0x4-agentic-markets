// New for the hackathon, as it runs inside the 0x4 AI Wallet node (closed source): server/src/payments/swap/hederaPrice.ts
/**
 * HBAR in USD for the AI wallet's ceilings on Hedera: Binance HBARUSDT, CoinGecko when Binance does not answer,
 * cached a minute. Two sources more than 3% apart: no price (the ceilings then refuse, never guess).
 */
type Fetch = (url: string, init?: { signal?: AbortSignal }) => Promise<{ ok: boolean; json(): Promise<unknown> }>

let cache: { at: number; usd: number } | undefined
export const _resetHbarPriceForTest = () => { cache = undefined }

export async function hbarUsd(f: Fetch = (u, i) => fetch(u, i), now = Date.now()): Promise<number> {
  if (cache && now - cache.at < 60_000) return cache.usd
  const get = async (url: string, pick: (j: unknown) => unknown): Promise<number | undefined> => {
    try {
      const r = await f(url, { signal: AbortSignal.timeout(8_000) })
      if (!r.ok) return undefined
      const v = Number(pick(await r.json()))
      return Number.isFinite(v) && v > 0 ? v : undefined
    } catch {
      return undefined
    }
  }
  const [a, b] = await Promise.all([
    get('https://api.binance.com/api/v3/ticker/price?symbol=HBARUSDT', (j) => (j as { price?: string }).price),
    get('https://api.coingecko.com/api/v3/simple/price?ids=hedera-hashgraph&vs_currencies=usd', (j) => (j as { 'hedera-hashgraph'?: { usd?: number } })['hedera-hashgraph']?.usd),
  ])
  if (a !== undefined && b !== undefined && Math.abs(a - b) / a > 0.03) throw new Error(`HBAR price sources disagree (${a} vs ${b})`)
  const usd = a ?? b
  if (usd === undefined) throw new Error('No HBAR price')
  cache = { at: now, usd }
  return usd
}
