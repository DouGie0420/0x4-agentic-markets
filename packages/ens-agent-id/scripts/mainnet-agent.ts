/**
 * The agent's full ENSv2 identity on Ethereum mainnet: artemis.420meme.eth (2026-12-05: ENS moves fully to mainnet).
 *
 *   1. npx tsx scripts/mainnet-agent.ts typed            → the ENSIP-28 consents the AI wallet signs (on its node)
 *   2. REGISTRAR_KEY=… npx tsx scripts/mainnet-agent.ts deploy <expiresAt> <sigBsc> <sigHedera>
 *        verifies both consents, then deploys the agent's own PermissionedResolver through ENS's VerifiableFactory with
 *        every record written in its initializer and the agent key granted setText(agent-context) only; the owner
 *        (420meme.eth's owner) holds every role. Writes deployments/mainnet-artemis.json and docs/owner/agent.json.
 *   3. The owner signs one transaction on docs/owner/agent.html: UserRegistry.setResolver(artemis, resolver).
 *
 * Records (ENSIP-1/9/19 addresses, ENSIP-26 context + endpoints, ENSIP-28 accounts + consents, ENSIP-31 payment).
 */
import { writeFileSync } from 'node:fs'
import { createPublicClient, createWalletClient, decodeEventLog, encodeFunctionData, getAddress, http, keccak256, labelhash, namehash, recoverTypedDataAddress, toHex, type Address, type Hex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { mainnet } from 'viem/chains'
import { FACTORY_ABI, MAINNET_ENSV2, REGISTRY_ABI, RESOLVER_ABI, ROLES } from '../src/contracts.js'
import { agentEndpointKey, consentTypedData } from '../src/ensip.js'
import { agentContextSetter, agentRecordCalls, dnsEncode, type ListedAccount } from '../src/records.js'

const NAME = 'artemis.420meme.eth'
const OWNER = getAddress('0x4695F0ea37337d627AF1A42A8F33F3c78F08D000') // 420meme.eth and artemis.420meme.eth owner
const AI_WALLET = getAddress('0x6D383D30550d11254fB6f16C5dafC0F551fEEE5b') // the live node's AI wallet (.68)
const AGENT_KEY = getAddress('0xCf30213129f8b59FF6fDB812AeA60D731b55F2eF') // the agent's own key: may update its status only
const HEDERA_ACCOUNT = '0.0.11722604'
const HCS_TOPIC = '0.0.11720746'
const REGISTRY = getAddress('0x0c0970E5e9C50988e9eFd333aF7EFd42A327975c') // 420meme.eth's UserRegistry
const DEMO = 'https://dougie0420.github.io/0x4-agentic-markets/'
const ACCOUNT_CHAINS = [56, 296] as const // BNB Chain (the AI wallet's home chain), Hedera (where it trades HBAR)
const USDT_BSC = getAddress('0x55d398326f99059fF775485246999027B3197955')

const transport = http(process.env.RPC ?? 'https://ethereum-rpc.publicnode.com')
const pub = createPublicClient({ chain: mainnet, transport })
const json = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x), 2)
const typedFor = (chainId: number, expiresAt: bigint) => consentTypedData({ node: namehash(NAME), recordsChainId: 1, accountChainId: chainId, account: AI_WALLET, expiresAt })

const [cmd, ...args] = process.argv.slice(2)
if (cmd === 'typed') {
  const expiresAt = BigInt(Math.floor(Date.now() / 1000)) + 365n * 86_400n
  console.log(json({ expiresAt, account: AI_WALLET, typed: ACCOUNT_CHAINS.map((c) => ({ chainId: c, typedData: typedFor(c, expiresAt) })) }))
} else if (cmd === 'deploy') {
  const expiresAt = BigInt(args[0]!)
  const sigs = args.slice(1, 3) as Hex[]
  const accounts: ListedAccount[] = []
  for (const [i, chainId] of ACCOUNT_CHAINS.entries()) {
    const signer = await recoverTypedDataAddress({ ...(typedFor(chainId, expiresAt) as unknown as Parameters<typeof recoverTypedDataAddress>[0]), signature: sigs[i]! })
    if (signer !== AI_WALLET) throw new Error(`consent for chain ${chainId} signed by ${signer}, not the AI wallet`)
    accounts.push({ chainId, address: AI_WALLET, expiresAt, signature: sigs[i]! })
  }
  const context = [
    `# ${NAME}`,
    'AI Wallet agent in 0x4 (https://420.meme), running on a live 0x4 node. Its trades come from 0x4\'s own trading agent: it reads the market (direction, major support, Fibonacci bands, RSI, news) and swaps through the AI Wallet: Uniswap or the existing route on EVM chains (whichever guarantees more), SaucerSwap on Hedera. Every Hedera decision and trade is logged to HCS (agent-endpoint[hcs]).',
    'Spending limits are set and signed by its owner in the 0x4 app; the wallet refuses anything over them before signing. The owner holds this name; this agent\'s own key can update this status and nothing else.',
    `Status: online (${new Date().toISOString().slice(0, 16)}Z).`,
  ].join('\n')
  const calls = [
    ...agentRecordCalls({
      name: NAME, address: AI_WALLET, context,
      endpoints: { web: DEMO },
      payTo: [{ chainId: 56, token: USDT_BSC }, { chainId: 56 }, { chainId: 296 }],
      text: { description: '0x4 AI Wallet agent', url: 'https://420.meme', 'hedera-account': HEDERA_ACCOUNT, [agentEndpointKey('hcs')]: `https://hashscan.io/testnet/topic/${HCS_TOPIC}` },
    }, accounts),
    // ENSIP-19: the same address on every EVM chain
    encodeFunctionData({ abi: RESOLVER_ABI, functionName: 'setAddress', args: [dnsEncode(NAME), 0x80000000n, AI_WALLET] }),
  ]
  // The agent key's grant (its own status line only) cannot run inside the initializer: the owner signs it on the
  // owner page together with the attach (grantSetterRoles needs an admin caller).
  if (process.env.SIMULATE) {
    const init0 = encodeFunctionData({ abi: RESOLVER_ABI, functionName: 'initialize', args: [[{ account: OWNER, roleBitmap: ROLES.ALL }], calls] })
    const salt0 = BigInt(keccak256(toHex(`420meme/agent-resolver/${NAME}/${OWNER.toLowerCase()}/1`)))
    const req = { account: '0x9DcA2513F71e800479c70c86E58f747864C5F541' as Address, to: MAINNET_ENSV2.verifiableFactory, data: encodeFunctionData({ abi: FACTORY_ABI, functionName: 'deployProxy', args: [MAINNET_ENSV2.permissionedResolverImpl, salt0, init0] }) }
    const callOk = await pub.call(req).then(() => 'ok', (e) => `revert ${String(e.shortMessage ?? e).slice(0, 80)}`)
    const gas = await pub.estimateGas(req).then((g) => `gas ${g}`, (e) => `estimate revert ${String(e.shortMessage ?? e).slice(0, 80)}`)
    const code = await pub.getCode({ address: '0x9DcA2513F71e800479c70c86E58f747864C5F541' })
    console.log(JSON.stringify({ callOk, gas, block: String(await pub.getBlockNumber()), senderCode: code ?? null })); process.exit(0)
  }
  const pk = process.env.REGISTRAR_KEY
  if (!pk) throw new Error('Set REGISTRAR_KEY (pays the deployment; gets no role)')
  const payer = privateKeyToAccount((pk.startsWith('0x') ? pk : `0x${pk}`) as Hex)
  const wallet = createWalletClient({ chain: mainnet, transport, account: payer })
  const init = encodeFunctionData({ abi: RESOLVER_ABI, functionName: 'initialize', args: [[{ account: OWNER, roleBitmap: ROLES.ALL }], calls] })
  const salt = BigInt(keccak256(toHex(`420meme/agent-resolver/${NAME}/${OWNER.toLowerCase()}/1`)))
  // Mainnet fees spike (2026-12-05: 0.2 → 10 gwei): wait for a cheap block, then cap the fee so it cannot cost more.
  const maxGwei = BigInt(process.env.MAX_GWEI ?? '1')
  for (let i = 0; ; i++) {
    const base = (await pub.getBlock()).baseFeePerGas ?? 0n
    if (base <= maxGwei * 1_000_000_000n * 7n / 10n) break
    if (i >= 360) throw new Error('fees stayed high for 12 hours')
    console.log(`base fee ${Number(base) / 1e9} gwei, waiting for <= ${Number(maxGwei) * 0.7}`)
    await new Promise((r) => setTimeout(r, 120_000))
  }
  const hash = await wallet.sendTransaction({ to: MAINNET_ENSV2.verifiableFactory, gas: 2_300_000n, maxFeePerGas: maxGwei * 1_000_000_000n, maxPriorityFeePerGas: 50_000_000n, data: encodeFunctionData({ abi: FACTORY_ABI, functionName: 'deployProxy', args: [MAINNET_ENSV2.permissionedResolverImpl, salt, init] }) })
  const r = await pub.waitForTransactionReceipt({ hash })
  if (r.status !== 'success') throw new Error(`deploy reverted ${hash}`)
  let resolver: Address | undefined
  for (const log of r.logs) {
    try { const ev = decodeEventLog({ abi: FACTORY_ABI, data: log.data, topics: log.topics as [Hex, ...Hex[]] }); if (ev.eventName === 'ProxyDeployed') resolver = getAddress(ev.args.proxyAddress) } catch {}
  }
  if (!resolver) throw new Error('no ProxyDeployed event')
  console.log(`agent resolver ${resolver}: https://etherscan.io/tx/${hash}`)
  const attach = { to: REGISTRY, data: encodeFunctionData({ abi: REGISTRY_ABI, functionName: 'setResolver', args: [BigInt(labelhash('artemis')), resolver] }) }
  writeFileSync(new URL('../deployments/mainnet-artemis.json', import.meta.url), json({ name: NAME, resolver, deployTx: hash, owner: OWNER, agentKey: AGENT_KEY, aiWallet: AI_WALLET, accounts }))
  writeFileSync(new URL('../../../docs/owner/agent.json', import.meta.url), json({
    net: 'mainnet', chainIdHex: '0x1', rpc: 'https://ethereum-rpc.publicnode.com', explorer: 'https://etherscan.io', name: NAME, owner: OWNER, agentKey: AGENT_KEY,
    registry: REGISTRY, resolver, resolverImpl: MAINNET_ENSV2.permissionedResolverImpl, implSlot: '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc',
    attach, getResolver: { to: REGISTRY, data: encodeFunctionData({ abi: REGISTRY_ABI, functionName: 'getResolver', args: ['artemis'] }) },
    // The permission demo, asked of the chain from the agent key's address: its status yes, its address no.
    agentAllowed: { from: AGENT_KEY, to: resolver, data: encodeFunctionData({ abi: RESOLVER_ABI, functionName: 'setText', args: [dnsEncode(NAME), 'agent-context', 'probe'] }) },
    agentDenied: { from: AGENT_KEY, to: resolver, data: encodeFunctionData({ abi: RESOLVER_ABI, functionName: 'setAddress', args: [dnsEncode(NAME), 60n, AGENT_KEY] }) },
  }))
  console.log(json({ attach }))
} else throw new Error('usage: typed | deploy <expiresAt> <sigBsc> <sigHedera>')
