/**
 * Lists the live node's AI Wallet (the 0x4 agent that trades on Hedera from a live 0x4 node) under the agent's name,
 * ENSIP-28: the wallet signs its own consent on the node (its key never leaves it), the owner writes the list + proof.
 *
 *   1. npx tsx scripts/link-node-wallet.ts typed <address>   → prints the EIP-712 consent to sign (JSON)
 *   2. sign it on the node with the wallet's own key holder  → signature
 *   3. OWNER_KEY=… npx tsx scripts/link-node-wallet.ts write <address> <expiresAt> <signature>
 */
import { readFileSync } from 'node:fs'
import { createPublicClient, createWalletClient, encodeFunctionData, getAddress, http, namehash, recoverTypedDataAddress, type Address, type Hex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { sepolia } from 'viem/chains'
import { RESOLVER_ABI } from '../src/contracts.js'
import { accountProofKey, accountsKey, consentTypedData, encodeAccounts, encodeProof } from '../src/ensip.js'
import { readAgent } from '../src/read.js'
import { dnsEncode } from '../src/records.js'

const NAME = process.env.AGENT_NAME ?? 'artemis.0x4agent.eth'
const CHAIN = 296
const [mode, addr, ...rest] = process.argv.slice(2)
const account = getAddress(addr as string)
const json = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x))

if (mode === 'typed') {
  const expiresAt = BigInt(Math.floor(Date.now() / 1000)) + 180n * 86_400n
  console.log(json({ expiresAt, typedData: consentTypedData({ node: namehash(NAME), recordsChainId: 11155111, accountChainId: CHAIN, account, expiresAt }) }))
} else if (mode === 'write') {
  const expiresAt = BigInt(rest[0] as string)
  const signature = rest[1] as Hex
  const td = consentTypedData({ node: namehash(NAME), recordsChainId: 11155111, accountChainId: CHAIN, account, expiresAt })
  const signer = await recoverTypedDataAddress({ ...(td as unknown as Parameters<typeof recoverTypedDataAddress>[0]), signature })
  if (signer !== account) throw new Error(`consent signed by ${signer}, not ${account}`)
  const pk = process.env.OWNER_KEY
  if (!pk) throw new Error('Set OWNER_KEY')
  const owner = privateKeyToAccount((pk.startsWith('0x') ? pk : `0x${pk}`) as Hex)
  const dep = JSON.parse(readFileSync(new URL('../deployments/sepolia.json', import.meta.url), 'utf8'))
  const transport = http('https://ethereum-sepolia-rpc.publicnode.com')
  const pub = createPublicClient({ chain: sepolia, transport })
  const current = await readAgent(pub, NAME)
  const listed = (current?.accounts ?? []).filter((a) => a.chainId === CHAIN).map((a) => a.address)
  const n = dnsEncode(NAME)
  const calls: Hex[] = [
    encodeFunctionData({ abi: RESOLVER_ABI, functionName: 'setData', args: [n, accountsKey(CHAIN), encodeAccounts([...new Set([...listed, account])] as Address[])] }),
    encodeFunctionData({ abi: RESOLVER_ABI, functionName: 'setData', args: [n, accountProofKey(CHAIN, account), encodeProof(expiresAt, signature)] }),
  ]
  const wallet = createWalletClient({ chain: sepolia, transport, account: owner })
  const h = await wallet.writeContract({ address: dep.agents[NAME].resolver as Address, abi: RESOLVER_ABI, functionName: 'multicall', args: [calls] })
  const r = await pub.waitForTransactionReceipt({ hash: h })
  console.log(`listed ${account} on chain ${CHAIN}: ${r.status} https://sepolia.etherscan.io/tx/${h}`)
  const after = await readAgent(pub, NAME)
  console.log(json(after?.accounts))
} else throw new Error('usage: typed <address> | write <address> <expiresAt> <signature>')
