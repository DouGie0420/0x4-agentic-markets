/** Prints an agent's identity as the Universal Resolver returns it. Usage: npx tsx packages/ens-agent-id/scripts/show.ts [name] */
import { createPublicClient, http } from 'viem'
import { sepolia } from 'viem/chains'
import { readAgent } from '../src/read.js'

const pub = createPublicClient({ chain: sepolia, transport: http(process.env.SEPOLIA_RPC ?? 'https://ethereum-sepolia-rpc.publicnode.com') })
const id = await readAgent(pub, process.argv[2] ?? 'artemis.0x4agent.eth', { extraText: ['hedera-account', 'agent-endpoint[hcs]'] })
console.log(JSON.stringify(id, (_k, v) => (typeof v === 'bigint' ? v.toString() : v), 2))
