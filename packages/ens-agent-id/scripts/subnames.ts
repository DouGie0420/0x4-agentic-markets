/**
 * <name>.420meme.eth for every 0x4 user with an agent (ENSv2, official contracts; see src/subnames.ts).
 *
 *   NET=sepolia|mainnet npx tsx scripts/subnames.ts setup              registrar key deploys registry + resolver
 *   NET=…              npx tsx scripts/subnames.ts attach-tx           prints the owner's one transaction
 *   NET=sepolia        npx tsx scripts/subnames.ts owner-attach        (rehearsal only: OWNER_KEY signs it)
 *   NET=…              npx tsx scripts/subnames.ts issue <label> <owner> <address> [key=value…]
 *   NET=…              npx tsx scripts/subnames.ts show <label>
 *   NET=sepolia        npx tsx scripts/subnames.ts sepolia-parent <label>   (rehearsal: a parent like mainnet's)
 *
 * Env: REGISTRAR_KEY (the server's registrar key), PARENT (default 420meme.eth), ADMIN (the parent's owner).
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createPublicClient, createWalletClient, encodeFunctionData, formatEther, http, keccak256, labelhash, toHex, zeroAddress, type Address, type Hex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { mainnet, sepolia } from 'viem/chains'
import { ERC20_ABI, ETH_REGISTRAR_ABI, MAINNET_ENSV2, REGISTRY_ABI, SEPOLIA_ENSV2, type EnsV2Deployment } from '../src/contracts.js'
import { attached, issueSubname, ownerAttachTx, setupSubnames, subnameFree, type SubnameSetup } from '../src/subnames.js'

const NET = process.env.NET === 'mainnet' ? 'mainnet' : 'sepolia'
const chain = NET === 'mainnet' ? mainnet : sepolia
const ens: EnsV2Deployment = NET === 'mainnet' ? MAINNET_ENSV2 : SEPOLIA_ENSV2
const explorer = NET === 'mainnet' ? 'https://etherscan.io' : 'https://sepolia.etherscan.io'
const transport = http(process.env.RPC ?? (NET === 'mainnet' ? 'https://ethereum-rpc.publicnode.com' : 'https://ethereum-sepolia-rpc.publicnode.com'))
const pub = createPublicClient({ chain, transport })
const PARENT = process.env.PARENT ?? '420meme.eth'
const out = new URL(`../deployments/subnames-${NET}-${PARENT.replace(/\.eth$/, '')}.json`, import.meta.url)
const saved = (): SubnameSetup | undefined => (existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) : undefined)
const keyOf = (n: string) => { const v = process.env[n]; if (!v) throw new Error(`Set ${n}`); return (v.startsWith('0x') ? v : `0x${v}`) as Hex }
const signer = (n: string) => { const account = privateKeyToAccount(keyOf(n)); return { wallet: createWalletClient({ chain, transport, account }), pub, log: console.log, explorer } }
const parentExpiry = async () => (await pub.readContract({ address: ens.ethRegistry, abi: REGISTRY_ABI, functionName: 'getState', args: [BigInt(labelhash(PARENT.replace(/\.eth$/, '')))] })).expiry

const [cmd, ...args] = process.argv.slice(2)
if (cmd === 'setup') {
  if (saved()) throw new Error(`already set up: ${out.pathname}`)
  const admin = process.env.ADMIN as Address
  if (!admin) throw new Error('Set ADMIN (the parent owner)')
  const c = signer('REGISTRAR_KEY')
  console.log(`registrar ${c.wallet.account.address} ${formatEther(await pub.getBalance({ address: c.wallet.account.address }))} ETH`)
  const s = await setupSubnames(c, ens, { parent: PARENT, admin })
  writeFileSync(out, JSON.stringify(s, null, 2))
  console.log(JSON.stringify(s, null, 2))
} else if (cmd === 'attach-tx') {
  const s = saved(); if (!s) throw new Error('run setup first')
  console.log(JSON.stringify({ from: s.admin, ...ownerAttachTx(ens, PARENT, s.registry), chainId: chain.id, attached: await attached(pub, ens, s) }, null, 2))
} else if (cmd === 'owner-attach') {
  if (NET !== 'sepolia') throw new Error('mainnet: the owner signs it in their own wallet')
  const s = saved(); if (!s) throw new Error('run setup first')
  const c = signer('OWNER_KEY')
  const h = await c.wallet.sendTransaction(ownerAttachTx(ens, PARENT, s.registry))
  console.log(`attach: ${(await pub.waitForTransactionReceipt({ hash: h })).status} ${explorer}/tx/${h}`)
} else if (cmd === 'issue') {
  const s = saved(); if (!s) throw new Error('run setup first')
  if (!(await attached(pub, ens, s))) throw new Error(`${PARENT} is not attached to the registry yet (owner transaction)`)
  const [label, owner, address, ...kv] = args
  if (!(await subnameFree(pub, s, label!))) throw new Error(`${label}.${PARENT} is taken`)
  const texts = Object.fromEntries(kv.map((x) => [x.slice(0, x.indexOf('=')), x.slice(x.indexOf('=') + 1)]))
  const r = await issueSubname(signer('REGISTRAR_KEY'), s, { label: label!, owner: owner as Address, address: address as Address, texts, expiry: await parentExpiry() })
  console.log(JSON.stringify(r))
  console.log(`resolves to: ${await pub.getEnsAddress({ name: r.name, universalResolverAddress: ens.universalResolver })}`)
} else if (cmd === 'show') {
  const name = `${args[0]}.${PARENT}`
  const address = await pub.getEnsAddress({ name, universalResolverAddress: ens.universalResolver }).catch((e) => `error: ${e.shortMessage}`)
  const description = await pub.getEnsText({ name, key: 'description', universalResolverAddress: ens.universalResolver }).catch(() => null)
  console.log(JSON.stringify({ name, address, description }))
} else if (cmd === 'sepolia-parent') {
  // Rehearsal only: register <label>.eth on Sepolia ENSv2 with no subregistry, like a name bought in the ENS app.
  if (NET !== 'sepolia') throw new Error('sepolia only')
  const label = args[0]!
  const c = signer('OWNER_KEY')
  const owner = c.wallet.account.address
  const duration = 365n * 86_400n
  const [base, premium] = await pub.readContract({ address: SEPOLIA_ENSV2.ethRegistrar, abi: ETH_REGISTRAR_ABI, functionName: 'getRegisterPrice', args: [label, duration, SEPOLIA_ENSV2.mockUsdc] })
  const send = async (l: string, to: Address, data: Hex) => { const h = await c.wallet.sendTransaction({ to, data }); console.log(`${l}: ${(await pub.waitForTransactionReceipt({ hash: h })).status} ${explorer}/tx/${h}`) }
  await send('mint', SEPOLIA_ENSV2.mockUsdc, encodeFunctionData({ abi: ERC20_ABI, functionName: 'mint', args: [owner, base + premium] }))
  await send('approve', SEPOLIA_ENSV2.mockUsdc, encodeFunctionData({ abi: ERC20_ABI, functionName: 'approve', args: [SEPOLIA_ENSV2.ethRegistrar, base + premium] }))
  const secret = keccak256(toHex(`rehearsal/${label}/${Date.now()}`))
  const ref = `0x${'00'.repeat(32)}` as Hex
  const commitment = await pub.readContract({ address: SEPOLIA_ENSV2.ethRegistrar, abi: ETH_REGISTRAR_ABI, functionName: 'makeCommitment', args: [label, owner, secret, zeroAddress, zeroAddress, duration, ref] })
  await send('commit', SEPOLIA_ENSV2.ethRegistrar, encodeFunctionData({ abi: ETH_REGISTRAR_ABI, functionName: 'commit', args: [commitment] }))
  const wait = Number(await pub.readContract({ address: SEPOLIA_ENSV2.ethRegistrar, abi: ETH_REGISTRAR_ABI, functionName: 'MIN_COMMITMENT_AGE' })) + 15
  await new Promise((r) => setTimeout(r, wait * 1000))
  await send(`register ${label}.eth`, SEPOLIA_ENSV2.ethRegistrar, encodeFunctionData({ abi: ETH_REGISTRAR_ABI, functionName: 'register', args: [label, owner, secret, zeroAddress, zeroAddress, duration, SEPOLIA_ENSV2.mockUsdc, ref] }))
} else throw new Error('usage: setup | attach-tx | owner-attach | issue <label> <owner> <address> [k=v…] | show <label> | sepolia-parent <label>')
