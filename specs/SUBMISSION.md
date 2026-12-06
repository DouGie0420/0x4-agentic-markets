# ETHGlobal submission (draft for the dashboard)

**Project name:** 0x4 AI Wallet × Agentic Markets

**Short description (≤100 chars):** A live wallet's AI agents: Uniswap route, ENS names, a Hedera agent that pays for its own data

**Track:** Continuity — Ship a Feature

**Description:**
**Try it yourself.** The 0x4 wallet and its AI agents are live on mainnet, and every integration uses the official path (Uniswap Trading API, ENSv2 contracts, the Hedera JSON-RPC relay and SDK, the official x402 packages). The wallet and its DEX swaps are open to everyone: get the app at https://420.meme. Each AI agent runs on its own private server that holds its owner's data and keys, so we can't publish a shared login. Judges who want to try the AI agent: send your wallet address to Telegram @bkk0420 or goat@420.company, and we'll bind it to a demo agent for the judging period.

0x4 was live before this hackathon. Our earlier intro video shows the existing wallet and AI agent: https://x.com/420dotmeme/status/2128207047019925709 (also here: https://dougie0420.github.io/0x4-agentic-markets/videos/0x4-intro-before-hackathon.mp4) . The demo video for this submission shows only what we added: https://dougie0420.github.io/0x4-agentic-markets/videos/agentic-markets-demo.mp4

0x4 is a live self-custody wallet. A user who mints and stakes our NFT gets an AI Wallet: an online agent on its own node that swaps and pays on its own inside limits the owner sets. For Agentic Markets we shipped three features into it.
- **Uniswap route.** The wallet's swaps now ask the Uniswap Trading API alongside the existing route and take whichever guarantees more. Before signing, the agent decodes Uniswap's calldata itself: documented proxy and router only, plain swap commands, every output to the wallet, our fee only to our fee wallet, exact approvals. Live on BNB Chain mainnet in the shipped app (0.01 BNB → 4.375 USDT through the Universal Router, fee paid by the router to the 0x4 fee wallet: bscscan.com/tx/0x4e47aca7…e1e9); on five mainnet pairs Uniswap won 5 of 5 on 2026-12-04 (+0.19–0.25%) and 3 of 5 on 2026-12-05 (Base, Arbitrum, BNB Chain, +0.21–0.24%), which is why the wallet asks both on every swap.
- **ENS identity.** Every 0x4 AI agent has its own identity: its own blockchain wallet and its own ENS subname under 420meme.eth (yourname.420meme.eth, free with the agent), and it can also have its own real phone number and email address. Each AI Wallet gets a name under 420meme.eth on ENSv2, live on Ethereum mainnet (artemis.420meme.eth), with these records:
  - ENSIP-26 agent-context and endpoints;
  - ENSIP-28 owned accounts, each with an EIP-712 consent signed by the account;
  - ENSIP-31 payment preferences.

  The owner holds the name. The agent's key is granted one permission on its own PermissionedResolver: updating its status. The live page proves this on chain, and lets anyone pay an agent by name.
- **Hedera DeFi agent.** Each cycle the agent:
  - reads HBAR's market (two price sources, averages, RSI, volatility);
  - decides whether and how much to buy (smart DCA, or an LLM with strict JSON and a rule fallback);
  - checks the owner's single and daily limits, then buys on SaucerSwap. A buy over a limit is held until the owner signs an approval;
  - logs every decision, approval and trade to its HCS topic.

  It ran on Hedera testnet from 2026-12-04, and since 2026-12-06 it runs on **Hedera mainnet with real HBAR**: from the 0x4 app, the owner asked the agent in plain words, approved its card, and it sold 20 HBAR for USDC and bought HBAR back on SaucerSwap, both logged on its mainnet HCS topic.

  It doesn't decide alone. A second agent, the analyst, has its own Hedera account and sells an HBAR signal behind **x402**. Before each decision the trader pays for it with its own HBAR (0.1 HBAR, under a price cap and a daily data budget) and treats it as advice, not orders. The purchase and the settlement transaction go into the HCS record.

  The agent has an **ERC-8004** identity: agent #335 in the official IdentityRegistry on Hedera testnet, with its agentWallet set to the node's AI Wallet, which signed its own consent. The registration file lists the ENS name, and the ENS name points back with the ENSIP-25 `agent-registration` record. The agent's ENS name also links to its HCS topic.

**How it's made:**
- TypeScript and viem, in three open packages that plug into the closed-source wallet through its existing `SwapAggregator` interface and spending limits.
- **Uniswap:** Trading API `/quote` and `/swap` with `x-permit2-disabled` and router 2.1.2. Our own decoder covers the proxy and Universal Router commands, including V4 action plans and `PAY_PORTION`/`PAY_PORTION_FULL_PRECISION`. `integratorFees` carries the wallet's fee. `BestOfAggregator` ranks routes by the minimum the calldata enforces.
- **ENS:**
  - ENSv2 contracts on Ethereum mainnet: 420meme.eth's UserRegistry for the subnames, and the agent's own PermissionedResolver deployed through ENS's VerifiableFactory with every record written in its initializer; the owner grants the agent key `setText(agent-context)` only and attaches the resolver;
  - reads through the Universal Resolver, with ENSIP-28 ecrecover/ERC-1271 checks;
  - the live page is esbuild-bundled and hosted on GitHub Pages.
- **Hedera:**
  - JSON-RPC relay through viem, with careful tinybar vs weibar handling;
  - SaucerSwap V1 router;
  - gas limit from the estimate plus 30%, since Hedera charges at least 80% of the limit and a token's first receipt auto-associates it;
  - Hiero SDK for the HCS topic (submit key = agent key);
  - owner approvals are EIP-191 signatures checked against the owner's address;
  - x402 with the official `@x402/*` packages: exact scheme, HBAR, the Blocky402 facilitator paying the network fee; the buyer's spend controls and a policy enforce the price cap and the daily budget;
  - ERC-8004 `register` and `setAgentWallet` (EIP-712 `AgentWalletSet`, signed on the node by the AI Wallet's key holder).
- Built with Claude Code. The spec and the AI-usage notes are in the repo.

**Links:**
- Repo: https://github.com/DouGie0420/0x4-agentic-markets
- Live demo: https://dougie0420.github.io/0x4-agentic-markets/
- Hedera mainnet log (HCS): https://hashscan.io/mainnet/topic/0.0.10979137
- Hedera mainnet swap: https://hashscan.io/mainnet/transaction/0xa500339f9484cfd69f39c0185661b8152b9516e8e394af4464477e7d15ba7429
- HCS log (testnet): https://hashscan.io/testnet/topic/0.0.11720151
- x402 settlement: https://hashscan.io/testnet/transaction/0.0.7162784@1796469400.115773318
- ERC-8004 agent #335: https://hashscan.io/testnet/transaction/0xc6e7be436ebc2cdfa8b9ea6ae1b121abc0b91ac055c5d228a036004e1c5091a7

**Partner prizes (3):**
- Uniswap Foundation
- ENS: Best Integration of AI Agents with ENSv2
- Hedera: Smartest DeFi Agent

---

# Uniswap hackathon feedback form (draft)

Use the content of [FEEDBACK.md](../FEEDBACK.md). Short answers:

- **What did you build?** A Uniswap route for a live wallet and its AI agents. The Trading API sits behind our swap interface, the agent decodes the calldata itself before signing, and the route competes on the guaranteed output against our existing route.
- **What worked well?** Two calls from quote to transaction. The `x-permit2-disabled` flow fits approve-then-swap engines exactly. `aggregatedOutputs` is clear. `integratorFees` lets wallets keep their fee.
- **What was hard / what should change?**
  1. The API still returns the deprecated proxy `0x02E5…` everywhere we tried.
  2. `/check_approval` always proposes an unlimited approval.
  3. With fees, `output.amount` is gross but `minimumAmount` is net.
  4. The v4 param layout changes between router 2.0 and 2.1.x, undocumented.
  5. The default router version isn't stated.
  6. 2.2.0 passes `/quote` and fails `/swap`.
  7. The 404 error code differs from the docs.
- **Requests:**
  - an exact-approval option;
  - a versioned allowlist endpoint for proxy and router addresses;
  - published param schemas for each router version.
