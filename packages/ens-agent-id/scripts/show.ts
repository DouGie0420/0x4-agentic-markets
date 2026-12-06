/**
 * Prints an agent's identity as the Universal Resolver returns it.
 * Usage: npx tsx packages/ens-agent-id/scripts/show.ts [name]   (NET=sepolia for the first test run on Sepolia)
 */
import { createPublicClient, http } from 'viem'
import { mainnet, sepolia } from 'viem/chains'
import { MAINNET_ENSV2 } from '../src/contracts.js'
import { readAgent } from '../src/read.js'

const onSepolia = process.env.NET === 'sepolia'
const pub = onSepolia
  ? createPublicClient({ chain: sepolia, transport: http(process.env.SEPOLIA_RPC ?? 'https://ethereum-sepolia-rpc.publicnode.com') })
  : createPublicClient({ chain: mainnet, transport: http(process.env.MAINNET_RPC ?? 'https://ethereum-rpc.publicnode.com') })
const id = await readAgent(pub, process.argv[2] ?? (onSepolia ? 'artemis.0x4agent.eth' : 'artemis.420meme.eth'), {
  extraText: ['hedera-account', 'agent-endpoint[hcs]'],
  ...(onSepolia ? {} : { universalResolver: MAINNET_ENSV2.universalResolver, recordsChainId: 1 }),
})
console.log(JSON.stringify(id, (_k, v) => (typeof v === 'bigint' ? v.toString() : v), 2))
