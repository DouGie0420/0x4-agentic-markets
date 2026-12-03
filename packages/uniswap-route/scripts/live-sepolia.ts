/**
 * Live run on Sepolia: the AI Wallet's swap sequence with the Uniswap route.
 *
 *   1. Quote through BestOfAggregator (on Sepolia Uniswap is the only route
 *      with liquidity, so it is a field of one; on mainnet 0x competes).
 *   2. Exact approval of the sell amount to the proxy the calldata calls
 *      (never the unlimited approval /check_approval suggests).
 *   3. Simulate, send, then read the receipt's Transfer events: the wallet
 *      must have received at least the minimum the calldata guaranteed.
 *   4. Reset any allowance left over to 0.
 *
 * Env: UNISWAP_API_KEY, PRIVATE_KEY (a testnet-only key), optional
 * SEPOLIA_RPC, AMOUNT_WETH (default 0.001), SLIPPAGE_BPS (default 50).
 *
 *   UNISWAP_API_KEY=... PRIVATE_KEY=... npx tsx packages/uniswap-route/scripts/live-sepolia.ts
 */
import { createPublicClient, createWalletClient, decodeEventLog, encodeFunctionData, erc20Abi, formatUnits, http, parseEther, type Address } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { sepolia } from 'viem/chains'
import { BestOfAggregator, edgeBps } from '../src/bestOf.js'
import { UniswapAggregator, type UniswapQuote } from '../src/uniswap.js'

const WETH = '0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14' as Address
const USDC = '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238' as Address
const tx = (h: string) => `https://sepolia.etherscan.io/tx/${h}`

const apiKey = process.env.UNISWAP_API_KEY
const pk = process.env.PRIVATE_KEY
if (!apiKey || !pk) throw new Error('Set UNISWAP_API_KEY and PRIVATE_KEY')
const account = privateKeyToAccount((pk.startsWith('0x') ? pk : `0x${pk}`) as `0x${string}`)
const transport = http(process.env.SEPOLIA_RPC ?? 'https://ethereum-sepolia-rpc.publicnode.com')
const pub = createPublicClient({ chain: sepolia, transport })
const wallet = createWalletClient({ chain: sepolia, transport, account })
const amount = parseEther(process.env.AMOUNT_WETH ?? '0.001')
const slippageBps = Number(process.env.SLIPPAGE_BPS ?? 50)

async function send(label: string, args: Parameters<typeof wallet.sendTransaction>[0]) {
  const hash = await wallet.sendTransaction(args)
  const r = await pub.waitForTransactionReceipt({ hash })
  console.log(`${label}: ${r.status} ${tx(hash)}`)
  if (r.status !== 'success') throw new Error(`${label} reverted`)
  return r
}

console.log(`wallet ${account.address}`)
const wethBal = await pub.readContract({ address: WETH, abi: erc20Abi, functionName: 'balanceOf', args: [account.address] })
if (wethBal < amount) {
  await send('wrap ETH -> WETH', { to: WETH, value: amount - wethBal, data: '0xd0e30db0' })
}

const best = new BestOfAggregator([new UniswapAggregator({ apiKey })], { log: console.log })
const q = (await best.quote({ chainId: sepolia.id, sellToken: WETH, buyToken: USDC, sellAmount: amount, taker: account.address, slippageBps })) as UniswapQuote & Awaited<ReturnType<typeof best.quote>>
console.log(`route won: ${q.aggregator}  ${q.route.join(' | ')}  edge ${edgeBps(q) ?? 'n/a'} bps`)
console.log(`quote: ${formatUnits(amount, 18)} WETH -> ${formatUnits(q.buyAmount, 6)} USDC, guaranteed by calldata ${formatUnits(q.minBuyAmount, 6)} (API says ${q.api.minimumAmount})`)
console.log(`calls ${q.tx.to} (${q.decoded.via}) -> router ${q.decoded.router}, legs ${q.decoded.legs.map((l) => l.pool).join('+')}`)

const spender = q.allowanceTarget!
const current = await pub.readContract({ address: WETH, abi: erc20Abi, functionName: 'allowance', args: [account.address, spender] })
if (current !== amount) {
  if (current > 0n) await send('reset approval', { to: WETH, data: approve(spender, 0n) })
  await send(`approve exactly ${formatUnits(amount, 18)} WETH`, { to: WETH, data: approve(spender, amount) })
}

await pub.call({ account: account.address, to: q.tx.to, data: q.tx.data, value: q.tx.value })
console.log('simulation: ok')
const r = await send('swap', { to: q.tx.to, data: q.tx.data, value: q.tx.value, ...(q.tx.gas ? { gas: q.tx.gas } : {}) })

let received = 0n
for (const log of r.logs) {
  if (log.address.toLowerCase() !== USDC.toLowerCase()) continue
  try {
    const ev = decodeEventLog({ abi: erc20Abi, data: log.data, topics: log.topics })
    if (ev.eventName === 'Transfer' && ev.args.to.toLowerCase() === account.address.toLowerCase()) received += ev.args.value
  } catch {}
}
// Balances at the swap's own block and the one before (a load-balanced RPC can lag behind the receipt).
const balAt = (blockNumber: bigint) => pub.readContract({ address: USDC, abi: erc20Abi, functionName: 'balanceOf', args: [account.address], blockNumber })
const delta = (await balAt(r.blockNumber)) - (await balAt(r.blockNumber - 1n))
console.log(`received ${formatUnits(received, 6)} USDC (balance +${formatUnits(delta, 6)}), minimum was ${formatUnits(q.minBuyAmount, 6)}`)
if (received < q.minBuyAmount) throw new Error('output short')

const left = await pub.readContract({ address: WETH, abi: erc20Abi, functionName: 'allowance', args: [account.address, spender] })
if (left > 0n) await send('reset leftover approval', { to: WETH, data: approve(spender, 0n) })
console.log(`allowance left to the proxy: ${left > 0n ? 'reset to 0' : '0'}`)

function approve(spender: Address, value: bigint) {
  return encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [spender, value] })
}
