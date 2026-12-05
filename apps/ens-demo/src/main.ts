/**
 * Live ENS agent lookup (the ENS prize's required live demo).
 * Everything is read from ENSv2 on Ethereum mainnet at load time through the Universal
 * Resolver; the only constants are the Universal Resolver and a public RPC.
 * The "who can edit" panel asks the agent's own resolver, by simulating each
 * setter from the agent's address: the chain answers, not this page.
 */
import { createPublicClient, encodeFunctionData, formatUnits, http, type Address } from 'viem'
import { mainnet } from 'viem/chains'
import { RESOLVER_ABI } from '../../../packages/ens-agent-id/src/contracts.js'
import { readAgent, resolveAddress, type AgentIdentity } from '../../../packages/ens-agent-id/src/read.js'
import { dnsEncode } from '../../../packages/ens-agent-id/src/records.js'

const pub = createPublicClient({ chain: mainnet, transport: http('https://ethereum-rpc.publicnode.com', { batch: true }) })
// ENSv2 on Ethereum mainnet (2026-12-05: the agents' names moved from Sepolia to 420meme.eth on mainnet).
const UR = '0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe' as Address
const READ = { universalResolver: UR, recordsChainId: 1 }
/** The agent's own key (only its status line is writable with it); the name's address record is its AI wallet. */
const AGENT_KEYS: Record<string, Address> = { 'artemis.420meme.eth': '0xCf30213129f8b59FF6fDB812AeA60D731b55F2eF' }
const CHAINS: Record<string, string> = { '1': 'Ethereum', '11155111': 'Sepolia', '296': 'Hedera testnet', '295': 'Hedera', '8453': 'Base', '143': 'Monad', '56': 'BNB Chain' }
const TOKENS: Record<string, string> = { '0x1c7d4b196cb0c7b01d743fbc6116a902379c7238': 'USDC', '0x55d398326f99059ff775485246999027b3197955': 'USDT' }
const NATIVE: Record<string, string> = { '11155111': 'ETH', '1': 'ETH', '296': 'HBAR', '295': 'HBAR', '8453': 'ETH', '143': 'MON', '56': 'BNB' }

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`
const scan = (a: string) => `<a href="https://etherscan.io/address/${a}" target="_blank" rel="noopener">${short(a)}</a>`

async function editRights(id: AgentIdentity, agent: Address) {
  const name = dnsEncode(id.name)
  const tries: [string, `0x${string}`][] = [
    ['agent-context (its status)', encodeFunctionData({ abi: RESOLVER_ABI, functionName: 'setText', args: [name, 'agent-context', 'probe'] })],
    ['ETH address', encodeFunctionData({ abi: RESOLVER_ABI, functionName: 'setAddress', args: [name, 60n, '0x000000000000000000000000000000000000dEaD'] })],
    ['payment-preference', encodeFunctionData({ abi: RESOLVER_ABI, functionName: 'setData', args: [name, 'payment-preference', '0x'] })],
    ['listed accounts', encodeFunctionData({ abi: RESOLVER_ABI, functionName: 'setData', args: [name, 'accounts[56]', '0x'] })],
    ['description', encodeFunctionData({ abi: RESOLVER_ABI, functionName: 'setText', args: [name, 'description', 'probe'] })],
  ]
  return Promise.all(tries.map(async ([what, data]) => {
    try {
      await pub.call({ account: agent, to: id.resolver, data })
      return { what, ok: true }
    } catch {
      return { what, ok: false }
    }
  }))
}

async function lookup(name: string) {
  const out = $('result')
  out.innerHTML = '<p class="muted">Reading Ethereum mainnet…</p>'
  history.replaceState(null, '', `#${name}`)
  const id = await readAgent(pub, name, { ...READ, extraText: ['hedera-account', 'agent-endpoint[hcs]'] }).catch(() => null)
  if (!id) {
    out.innerHTML = `<p class="err">${esc(name)} does not resolve on Ethereum mainnet.</p>`
    return
  }
  const agentKey = AGENT_KEYS[id.name] ?? id.address
  const rights = agentKey ? await editRights(id, agentKey) : []
  const pay = id.payTo === null ? '<span class="muted">none</span>' : id.payTo.map((p, i) => {
    const chain = CHAINS[String(p.chainId)] ?? `chain ${p.chainId}`
    const asset = p.token ? (TOKENS[p.token.toLowerCase()] ?? short(p.token)) : NATIVE[String(p.chainId)] ?? 'native'
    return `<li><b>${i + 1}.</b> ${esc(asset)} on ${esc(chain)}${p.token ? ` <span class="muted">${short(p.token)}</span>` : ''}</li>`
  }).join('')
  out.innerHTML = `
    <section class="card">
      <h2>${esc(id.name)}</h2>
      <div class="grid">
        <div><label>Pays to (ETH record)</label>${id.address ? scan(id.address) : '<span class="muted">unset</span>'}</div>
        <div><label>Resolver (its own)</label>${scan(id.resolver)}</div>
        ${id.text.description ? `<div><label>Description</label>${esc(id.text.description)}</div>` : ''}
        ${id.text['hedera-account'] ? `<div><label>Hedera account</label><a href="https://hashscan.io/testnet/account/${esc(id.text['hedera-account'])}" target="_blank" rel="noopener">${esc(id.text['hedera-account'])}</a></div>` : ''}
        ${id.text['agent-endpoint[hcs]'] ? `<div><label>agent-endpoint[hcs] (decision log)</label><a href="${esc(id.text['agent-endpoint[hcs]'])}" target="_blank" rel="noopener">${esc(id.text['agent-endpoint[hcs]'].replace('https://', ''))}</a></div>` : ''}
        ${Object.entries(id.endpoints).map(([k, v]) => `<div><label>agent-endpoint[${esc(k)}]</label><a href="${esc(v!)}" target="_blank" rel="noopener">${esc(v!)}</a></div>`).join('')}
      </div>
    </section>
    <section class="card"><h3>agent-context <span class="tag">ENSIP-26</span></h3><pre>${esc(id.context ?? '(none)')}</pre></section>
    <section class="card"><h3>Owned accounts <span class="tag">ENSIP-28</span></h3>
      ${id.accounts.length ? `<ul class="list">${id.accounts.map((a) => `<li>${a.verified ? '<span class="ok">verified</span>' : `<span class="err">not verified</span>`} ${scan(a.address)} on ${esc(CHAINS[String(a.chainId)] ?? `chain ${a.chainId}`)}${a.expiresAt ? ` <span class="muted">consent until ${new Date(Number(a.expiresAt) * 1000).toISOString().slice(0, 10)}</span>` : ''}${a.reason ? ` <span class="muted">(${esc(a.reason)})</span>` : ''}</li>`).join('')}</ul>` : '<p class="muted">none listed</p>'}
      <p class="muted small">Each account signed an EIP-712 consent to be listed under this name; checked here with ecrecover against the name, the chain and the expiry.</p>
    </section>
    <section class="card"><h3>Pay me in <span class="tag">ENSIP-31</span></h3><ul class="list">${pay}</ul></section>
    ${rights.length ? `<section class="card"><h3>What the agent's own key can change <span class="tag">ENSv2 permissions</span></h3>
      <ul class="list">${rights.map((r) => `<li>${r.ok ? '<span class="ok">allowed</span>' : '<span class="err">refused</span>'} ${esc(r.what)}</li>`).join('')}</ul>
      <p class="muted small">Asked live: each setter is simulated on the agent's resolver from the agent's address. The owner granted it one role, setText for agent-context.</p></section>` : ''}
  `
}

async function pay(input: string) {
  const out = $('payresult')
  out.textContent = 'Resolving…'
  const a = await resolveAddress(pub, input.trim().toLowerCase(), UR).catch(() => null)
  out.innerHTML = a ? `Send to ${scan(a)} <span class="muted">(${esc(input)})</span>` : `<span class="err">${esc(input)} has no address</span>`
}

$('form').addEventListener('submit', (e) => {
  e.preventDefault()
  void lookup(($('name') as HTMLInputElement).value.trim().toLowerCase())
})
$('payform').addEventListener('submit', (e) => {
  e.preventDefault()
  void pay(($('to') as HTMLInputElement).value)
})
const initial = decodeURIComponent(location.hash.slice(1)) || 'artemis.420meme.eth'
;($('name') as HTMLInputElement).value = initial
void lookup(initial)
void formatUnits
