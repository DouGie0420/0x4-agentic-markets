# 0x4 × Agentic Markets — build spec

Track: **Continuity / Ship a Feature** (new features on top of the live, closed-source 0x4 wallet; the new work is open source here).
Hacking window (Asia/Bangkok): 2026-12-04 00:00 → submission deadline 2026-12-07 00:00.
Test network for every demo: **Ethereum Sepolia (11155111)**.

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
- `FEEDBACK.md` at repo root + Uniswap hackathon feedback form.

## Feature 2 — ENS identity for every AI agent (prize: ENS, "AI Agents with ENSv2")

Package: `packages/ens-agent-id`

- Parent name `0x4agent.eth` on Sepolia (ENSv2 `ETHRegistrar`, commit → reveal, paid in MockUSDC).
- Each AI Wallet gets an owned subname, e.g. `<handle>.0x4agent.eth`, created through a subregistry; the agent's EVM address is the `addr` record.
- Records (ENSIP standards):
  - ENSIP-26 `agent-context` (what this agent can do, its ceilings in plain words) and `agent-endpoint[mcp]` / `agent-endpoint[web]`.
  - ENSIP-28 `accounts[<chainId>]` + signed EIP-712 `Consent` proofs: the agent's own accounts, each signing that it belongs to this name.
  - ENSIP-31 `payment-preference`: which asset/chain the agent wants to be paid in.
  - ENSIP-25 `agent-registration[...]` once the agent is registered in an ERC-8004 registry (stretch).
- Enhanced Access Control: the owner keeps the name; the agent key gets only `ROLE_SET_TEXT` for the `agent-context` key on its own resolver, so it can update its status but cannot change addresses or payment records.
- Wallet side: any address field accepts `name.eth` (resolved through the Universal Resolver), and an agent's profile card reads these records live — nothing hard-coded.
- Live demo page (required by ENS): look up any `*.0x4agent.eth` and show its verified identity.

## Feature 3 — A DeFi agent that decides for itself on Hedera (prize: Hedera, "Smartest DeFi Agent")

Package: `packages/hedera-agent`

- Hedera testnet (chain 296, JSON-RPC relay `https://testnet.hashio.io/api`) added to the AI Wallet as a new EVM chain. Amount handling covers the 18-decimal (relay, weibar) vs 8-decimal (EVM, tinybar) split, with tests.
- `SaucerSwapAggregator implements SwapAggregator` (SaucerSwap V1 router, Uniswap-V2 style) — shares the route/guard code with Feature 1.
- **Smart DCA**: on each run the agent reads live prices, volatility and the news feeds the 0x4 agent already uses, then decides whether to buy, how much, and why. It executes on SaucerSwap testnet.
- **Guardrails**: the existing owner ceilings apply (single-spend cap, daily swap cap). A decision above the cap is not executed; it becomes a one-tap approval request to the owner. This is the "agent spending limits" feature promised at registration.
- **Decision audit trail on HCS**: every decision (inputs, reasoning summary, action, tx hash or "held for approval") is submitted to a Hedera Consensus Service topic; the README links the topic on HashScan.
- Stretch: the agent pays for one data call via x402 on Hedera testnet (Hedera transfer scheme through a public facilitator). Only if a real third-party x402 endpoint on Hedera testnet is found; otherwise left out.
- README covers setup, architecture and how the agent makes its decisions (Hedera requirement).

## Demo (2–4 min, recorded by the founder, real voice, desktop screen recording)

1. 20 s: what 0x4 is (existing). 2. Agent asks for a swap → Uniswap route wins → Sepolia tx. 3. The agent's ENS name resolves, records shown, wallet sends to `name.eth`. 4. On Hedera the agent reads the market, decides, buys on SaucerSwap; a larger decision is held for owner approval; both appear in the HCS log. 5. What is new vs. what existed.

## AI usage

Code in this repository is written with Claude Code (Anthropic) directed by the founder. Every spec and planning file is in `specs/`. README lists which files were AI-assisted.
