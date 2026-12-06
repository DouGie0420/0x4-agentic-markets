# 0x4 × Agentic Markets — build spec

Track: **Continuity / Ship a Feature** (new features on top of the live, closed-source 0x4 wallet; the new work is open source here).
Hacking window (Asia/Bangkok): 2026-12-04 00:00 → submission deadline 2026-12-07 00:00.
Networks: planned as **Ethereum Sepolia (11155111)** for every demo; shipped on **Ethereum mainnet** (ENS), **BNB Chain mainnet** (Uniswap, real swap) and **Hedera testnet** (agent, x402, ERC-8004) and, since 12-06, **Hedera mainnet** (the node's agent, real HBAR).

> **What changed during the build (2026-12-04 → 12-06).** This file started as the plan written before any code (the original is in the git history). It is now updated to what shipped:
> - **ENS moved to Ethereum mainnet.** The parent is `420meme.eth` (ENSv2 on mainnet), not `0x4agent.eth` on Sepolia; the demo agent is `artemis.420meme.eth` with its own PermissionedResolver. The Sepolia `0x4agent.eth` setup was the first test run.
> - **Uniswap went to mainnet.** A real swap through the Universal Router on BNB Chain from the shipped app (tx `0x4e47aca7…e1e9`), besides the Sepolia script.
> - **Hedera:** the decisions come from the 0x4 AI Wallet's existing trading agent on a live node, not a separate small agent. Testnet from 12-04; on 12-06 the node moved to **Hedera mainnet** (real HBAR, swaps on SaucerSwap, mainnet HCS topic `0.0.10979137`).
> - **x402 and ERC-8004 (both stretch goals) were done:** a second agent sells an HBAR signal behind x402 and the trader pays for it; the agent is #335 in the ERC-8004 IdentityRegistry on Hedera testnet, linked both ways with its ENS name (ENSIP-25).
>
> The README describes the shipped state.

## What already exists (pre-hackathon, closed source)

- 0x4 wallet: iOS / Android / web / Chrome extension. Self-custody, multi-chain.
- Each user can run an **AI Wallet** on their own server ("node"). The agent trades, swaps and pays (x402) inside owner-set ceilings.
- The node already has, off-chain:
  - `SwapAggregator` interface (`quote(req) → { tx, allowanceTarget, buyAmount, minBuyAmount, route }`) with one implementation: the 0x Swap API.
  - Spending ceilings checked by the node: `maxSingleSpendUsd`, `swapDailyMaxUsd`, `newPayeeConfirm`, capability switches. Loosening a ceiling takes effect after 1 hour.
- The app has **no ENS support** of any kind.

Nothing below exists before 2026-12-04 00:00.

## Feature 1 — Uniswap as a swap route for the AI Wallet (prize: Uniswap Foundation)

Package: `packages/uniswap-route`

- `UniswapAggregator implements SwapAggregator` using the Uniswap Trading API (`https://trade-api.gateway.uniswap.org/v1`).
  - `POST /quote` with `type: EXACT_INPUT`, `protocols: ["V2","V3","V4"]`, `routingPreference: BEST_PRICE`, `slippageTolerance`, `swapper = taker`.
  - Header `x-permit2-disabled: true` → proxy-approval flow (exact ERC-20 approve to the Universal Router, then swap). This matches the node's existing approve-then-send engine; no Permit2 signature is held by the agent.
  - Accept only `routing === "CLASSIC"`; anything else → `bad_quote`.
  - `POST /swap` with the quote → `{ to, data, value, gas }`.
  - Map errors to the existing `AggregatorError` codes (`unavailable` / `no_liquidity` / `bad_quote`).
- `BestOfAggregator`: asks several aggregators in parallel (0x + Uniswap), drops failures, returns the highest `minBuyAmount`. The swap log records which route won.
- Guards: the returned `tx.to` must be a known Universal Router for that chain; `minBuyAmount` must respect the requested slippage.
- Main wallet too (not only the AI Wallet): the app's swap screen gets Uniswap as an extra quote source next to its existing providers, on EVM chains. The comparison code lives in this package; the app only calls it. The API key never ships in the app: requests go through the 0x4 gateway proxy, the same way the 0x key does today. The user sees which route won before confirming.
- Tests: recorded API fixtures (no network in unit tests) + one live Sepolia script (WETH → USDC) that prints the tx hash.
- Shipped: a real mainnet swap from the 0x4 app on BNB Chain through the Universal Router (0.01 BNB → 4.375 USDT, 0x4 fee paid by the router to the fee wallet).
- `FEEDBACK.md` at repo root + Uniswap hackathon feedback form.

## Feature 2 — ENS identity for every AI agent (prize: ENS, "AI Agents with ENSv2")

Package: `packages/ens-agent-id`

- Parent name `420meme.eth` on **Ethereum mainnet** (ENSv2). First tested as `0x4agent.eth` on Sepolia (ENSv2 `ETHRegistrar`, commit → reveal, paid in MockUSDC).
- Each AI Wallet gets an owned subname, e.g. `<handle>.420meme.eth`, created through the parent's UserRegistry; the agent's EVM address is the `addr` record. Demo agent: `artemis.420meme.eth`, with its own PermissionedResolver.
- Records (ENSIP standards):
  - ENSIP-26 `agent-context` (what this agent can do, its ceilings in plain words) and `agent-endpoint[mcp]` / `agent-endpoint[web]`.
  - ENSIP-28 `accounts[<chainId>]` + signed EIP-712 `Consent` proofs: the agent's own accounts, each signing that it belongs to this name.
  - ENSIP-31 `payment-preference`: which asset/chain the agent wants to be paid in.
  - ENSIP-25 `agent-registration[...]` once the agent is registered in an ERC-8004 registry (stretch; **done**: agent #335 on Hedera testnet).
- Enhanced Access Control: the owner keeps the name; the agent key gets only `ROLE_SET_TEXT` for the `agent-context` key on its own resolver, so it can update its status but cannot change addresses or payment records.
- Wallet side: any address field accepts `name.eth` (resolved through the Universal Resolver), and an agent's profile card reads these records live — nothing hard-coded.
- Live demo page (required by ENS): look up any `*.420meme.eth` and show its verified identity: https://dougie0420.github.io/0x4-agentic-markets/

## Feature 3 — A DeFi agent that decides for itself on Hedera (prize: Hedera, "Smartest DeFi Agent")

Package: `packages/hedera-agent`

- Hedera testnet (chain 296, JSON-RPC relay `https://testnet.hashio.io/api`) added to the AI Wallet as a new EVM chain. Amount handling covers the 18-decimal (relay, weibar) vs 8-decimal (EVM, tinybar) split, with tests.
- `SaucerSwapAggregator implements SwapAggregator` (SaucerSwap V1 router, Uniswap-V2 style) — shares the route/guard code with Feature 1.
- **Smart DCA**: on each run the agent reads live prices, volatility and the news feeds the 0x4 agent already uses, then decides whether to buy, how much, and why. It executes on SaucerSwap testnet.
- **Guardrails**: the existing owner ceilings apply (single-spend cap, daily swap cap). A decision above the cap is not executed; it becomes a one-tap approval request to the owner. This is the "agent spending limits" feature promised at registration.
- **Decision audit trail on HCS**: every decision (inputs, reasoning summary, action, tx hash or "held for approval") is submitted to a Hedera Consensus Service topic; the README links the topic on HashScan.
- Stretch: the agent pays for one data call via x402 on Hedera testnet (Hedera transfer scheme through a public facilitator). **Done** with a second agent of our own: the analyst sells an HBAR signal behind x402 (0.1 HBAR, Blocky402 facilitator), the trader pays under a price cap and a daily data budget and treats it as advice.
- Shipped on a live node: the decisions on Hedera come from the 0x4 AI Wallet's existing trading agent (a live 0x4 node, HCS topic `0.0.11720746`); `packages/hedera-agent` is the self-contained reference version (HCS topic `0.0.11720151`).
- README covers setup, architecture and how the agent makes its decisions (Hedera requirement).

## Demo (2–4 min, recorded by the founder, real voice, desktop screen recording)

Planned: 1. what 0x4 is; 2. Uniswap route → Sepolia tx; 3. ENS name and records; 4. Hedera agent and HCS log; 5. what is new vs. what existed.
As recorded (3 min 46 s): the 0x4 app on a phone on the left (demo account, real screens), on-chain facts on the right. 1. 0x4 and the AI Wallet (mint and stake the NFT). 2. Uniswap vs. the old route, the real BNB Chain swap, calldata checks. 3. `artemis.420meme.eth` on mainnet and what its key may change. 4. The Hedera agent: limits, approval, HCS; x402 between two agents; ERC-8004 #335. 5. What is live today.

## AI usage

Code in this repository is written with Claude Code (Anthropic) directed by the founder. Every spec and planning file is in `specs/`. README lists which files were AI-assisted.
