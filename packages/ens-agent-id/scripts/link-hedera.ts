/**
 * Links the Hedera agent to its ENS name (owner-signed records, one multicall):
 *   - ENSIP-28: the Hedera account (chain 296) listed with its own consent
 *     signature, next to the accounts already listed;
 *   - agent-endpoint[hcs]: the agent's decision log on HashScan;
 *   - hedera-account: the Hedera account id.
 * Env: OWNER_KEY (ENS name owner), HEDERA_AGENT_KEY (the Hedera agent's key, signs its consent).
 */
import { readFileSync } from 'node:fs'
import { createPublicClient, createWalletClient, encodeFunctionData, http, type Address, type Hex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { sepolia } from 'viem/chains'
import { RESOLVER_ABI } from '../src/contracts.js'
import { accountProofKey, accountsKey, agentEndpointKey, encodeAccounts, encodeProof } from '../src/ensip.js'
import { readAgent } from '../src/read.js'
import { dnsEncode, signConsent } from '../src/records.js'

const k = (v: string | undefined, n: string) => { if (!v) throw new Error(`Set ${n}`); return (v.startsWith('0x') ? v : `0x${v}`) as Hex }
const owner = privateKeyToAccount(k(process.env.OWNER_KEY, 'OWNER_KEY'))
const hedera = privateKeyToAccount(k(process.env.HEDERA_AGENT_KEY, 'HEDERA_AGENT_KEY'))
const dep = JSON.parse(readFileSync(new URL('../deployments/sepolia.json', import.meta.url), 'utf8'))
const hstate = JSON.parse(readFileSync(new URL('../../hedera-agent/deployments/testnet.json', import.meta.url), 'utf8'))
const name: string = hstate.name
const resolver = dep.agents[name].resolver as Address
const transport = http('https://ethereum-sepolia-rpc.publicnode.com')
const pub = createPublicClient({ chain: sepolia, transport })
const wallet = createWalletClient({ chain: sepolia, transport, account: owner })

const current = await readAgent(pub, name)
const listed = (current?.accounts ?? []).filter((a) => a.chainId === 296).map((a) => a.address)
const accounts296 = [...new Set([...listed, hedera.address])] as Address[]
const expiresAt = BigInt(Math.floor(Date.now() / 1000)) + 180n * 86_400n
const consent = await signConsent(hedera, { name, recordsChainId: 11155111, accountChainId: 296, expiresAt })
const n = dnsEncode(name)
const calls: Hex[] = [
  encodeFunctionData({ abi: RESOLVER_ABI, functionName: 'setData', args: [n, accountsKey(296), encodeAccounts(accounts296)] }),
  encodeFunctionData({ abi: RESOLVER_ABI, functionName: 'setData', args: [n, accountProofKey(296, hedera.address), encodeProof(consent.expiresAt, consent.signature)] }),
  encodeFunctionData({ abi: RESOLVER_ABI, functionName: 'setText', args: [n, agentEndpointKey('hcs'), `https://hashscan.io/testnet/topic/${hstate.topicId}`] }),
  encodeFunctionData({ abi: RESOLVER_ABI, functionName: 'setText', args: [n, 'hedera-account', hstate.accountId] }),
]
const h = await wallet.writeContract({ address: resolver, abi: RESOLVER_ABI, functionName: 'multicall', args: [calls] })
const r = await pub.waitForTransactionReceipt({ hash: h })
console.log(`link: ${r.status} https://sepolia.etherscan.io/tx/${h}`)
const after = await readAgent(pub, name, { extraText: ['hedera-account', agentEndpointKey('hcs')] })
console.log(JSON.stringify({ accounts: after?.accounts, hcs: after?.text[agentEndpointKey('hcs')], hederaAccount: after?.text['hedera-account'] }, (_k, v) => (typeof v === 'bigint' ? v.toString() : v), 2))
