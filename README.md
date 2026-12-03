# 0x4 × Agentic Markets

New features for **0x4**, a live self-custody wallet with a built-in **AI Wallet** (an agent that trades, swaps and pays inside owner-set limits). Built for ETHGlobal Agentic Markets, **Continuity track** (2026-12-04 → 12-07).

0x4 itself is closed source. Everything written during the hackathon lives in this repository as open-source packages. The closed-source app and node only add thin glue that calls these packages; that glue is described below.

| Feature | Package | Prize track |
|---|---|---|
| 1. Uniswap as a swap route for the wallet and the AI Wallet | [`packages/uniswap-route`](packages/uniswap-route) | Uniswap Foundation |
| 2. ENS identity for every AI agent | `packages/ens-agent-id` *(in progress)* | ENS |
| 3. A DeFi agent that decides for itself on Hedera | `packages/hedera-agent` *(in progress)* | Hedera |

Spec written before coding: [`specs/SPEC.md`](specs/SPEC.md).

---

## What existed before (not part of this submission)

- The 0x4 wallet on iOS, Android, web and Chrome, multi-chain and self-custody.
- The AI Wallet node (each user's own server) with:
  - a `SwapAggregator` interface whose only implementation was the 0x Swap API;
  - off-chain spending limits (single-spend cap, daily swap cap, new-payee confirmation).
- The app's EVM same-chain swaps going through a single route (LI.FI).
- No ENS support anywhere.

The interface file [`packages/uniswap-route/src/aggregator.ts`](packages/uniswap-route/src/aggregator.ts) is copied **unchanged** from the node so the package plugs in; it is marked as pre-existing in its header.

---

## Feature 1: Uniswap route

**What it does.** Swaps in the 0x4 wallet and in the AI Wallet now ask Uniswap (Trading API, v2/v3/v4) alongside the existing route. They take whichever guarantees the higher output, and refuse any Uniswap transaction they cannot fully read.

Live on Sepolia (test wallet `0x7D04…c6F9`):

```
route won: uniswap  uniswap-v4 0.01%>0.05% 15% | uniswap-v3 0.01% 85%
quote: 0.001 WETH -> 47.350959 USDC, guaranteed by calldata 47.114203 (API says 47114204)
calls 0x02E5…B2a9 (proxy) -> router 0x3A9D…F98b, legs v3+v4
approve exactly 0.001 WETH: success  0x061a7fd7…f5b7
swap: success                       0xb388e855…c6bb
received 47.350959 USDC, minimum was 47.114203
allowance left to the proxy: 0
```
[approve tx](https://sepolia.etherscan.io/tx/0x061a7fd753d6f456b495a4b4b78ab5d3046b3cd4fc44a0ef1715e082f2c1f5b7) · [swap tx](https://sepolia.etherscan.io/tx/0xb388e8554041205371622073087eecfbd6c9dfdbeec944f6412b2c141a5dc6bb)

Mainnet comparison: quotes only, same 0.75% wallet fee on both routes, 2026-12-04:

```
Ethereum  0.05 ETH -> USDC | min out: lifi 80.640134  vs  uniswap 80.798879 | winner uniswap (+19 bps)
Ethereum  100 USDC -> USDT | min out: lifi 98.638444  vs  uniswap 98.887307 | winner uniswap (+25 bps)
Base      0.05 ETH -> USDC | min out: lifi 80.653622  vs  uniswap 80.849274 | winner uniswap (+24 bps)
Arbitrum  0.05 ETH -> USDC | min out: lifi 80.643245  vs  uniswap 80.816412 | winner uniswap (+21 bps)
BSC       50 USDT -> USDC  | min out: lifi 49.1856…   vs  uniswap 49.3085…   | winner uniswap (+24 bps)
```

### Where the Uniswap API is used (exact lines)

- `POST /quote` and `POST /swap`, `EXACT_INPUT`, V2+V3+V4, `BEST_PRICE`: [`uniswap.ts#L107`](packages/uniswap-route/src/uniswap.ts#L107)
- Proxy-approval flow (`x-permit2-disabled`) and pinned router 2.0: [`uniswap.ts#L82`](packages/uniswap-route/src/uniswap.ts#L82)
- Only `CLASSIC` (on-chain AMM) routes accepted: [`uniswap.ts#L126`](packages/uniswap-route/src/uniswap.ts#L126)
- `integratorFees` for the wallet's own fee: [`uniswap.ts#L123`](packages/uniswap-route/src/uniswap.ts#L123)
- The calldata, not the JSON, decides: decode at [`uniswap.ts#L143`](packages/uniswap-route/src/uniswap.ts#L143), proxy/router allowlist at [`#L149`](packages/uniswap-route/src/uniswap.ts#L149), guaranteed minimum at [`#L161`](packages/uniswap-route/src/uniswap.ts#L161)

### Why decode the calldata

An agent signs what it is given. So before approving anything, [`decode.ts`](packages/uniswap-route/src/decode.ts#L126) reads the transaction:

- **Proxy and router.** The transaction must call the swap proxy (ERC-20 in) or the chain's Universal Router 2.0 (ETH in), and the proxy must forward to that router. Addresses come from Uniswap's docs, [`addresses.ts`](packages/uniswap-route/src/addresses.ts#L20).
- **Plain swaps only.** Allowed commands: V2/V3 exact-in, V4 swap, wrap, unwrap, sweep. `TRANSFER`, Permit2 commands, position management and the allow-revert flag are refused. V4 plans are decoded down to their actions ([`decodeV4`](packages/uniswap-route/src/decode.ts#L225)).
- **Every output pays the wallet.** `MSG_SENDER` counts as the wallet only on a direct call; through the proxy it would be the proxy, so it is refused.
- **The fee goes only to our own fee wallet**, at most the configured bips ([`PAY_PORTION`](packages/uniswap-route/src/decode.ts#L202)).
- **The guaranteed output is computed from the legs' minimums** and is what the owner's slippage cap is checked against.

[`BestOfAggregator`](packages/uniswap-route/src/bestOf.ts#L27) asks all routes in parallel and picks the highest **guaranteed** output, not the advertised one ([`#L73`](packages/uniswap-route/src/bestOf.ts#L73)). Ties keep the incumbent. Every quote carries the competition for the swap log.

### How it plugs into 0x4 (closed-source glue)

- **Main wallet (app + server).**
  - The route planner now asks LI.FI and Uniswap in parallel for EVM same-chain swaps and keeps the loser as an automatic fallback.
  - The app approves exactly the sell amount, then sends.
  - The 0x4 server forwards `/quote` and `/swap` with the platform key, which never ships in the app. It forces the fee recipient to 0x4's fee wallet and rate-limits per IP.
- **AI Wallet (node + gateway).**
  - The node's swap config gains `aggregator: "uniswap" | "best"`.
  - The node's guard (`checkQuote`) gets a Uniswap branch built on `decodeUniswapSwap`. It rejects any fee on agent conversions and requires the chain's documented router.
  - The platform gateway forwards Uniswap calls with the platform key under the same chain and token allowlists and the same per-account quote budget as 0x.

### Run it

```bash
npm install
npm test                       # decoder, aggregator and best-of tests (recorded API fixtures, no network)
UNISWAP_API_KEY=... PRIVATE_KEY=<testnet key> npx tsx packages/uniswap-route/scripts/live-sepolia.ts
UNISWAP_API_KEY=... npx tsx packages/uniswap-route/scripts/compare-mainnet.ts
```

Feedback on the API: [`FEEDBACK.md`](FEEDBACK.md).

---

## AI usage

This project was built with **Claude Code** (Anthropic). The founder set the product direction and chose the features and prizes; Claude Code wrote the code, tests and docs under that direction.

- Spec / planning: [`specs/SPEC.md`](specs/SPEC.md) (written by Claude Code from the founder's decisions, before any code).
- AI-written files: everything under `packages/`, plus `FEEDBACK.md` and this README. On-chain addresses were checked against Uniswap's documentation and on-chain code, and API behaviour against live calls. Both are cited in the files.
- Not AI-generated: the product decisions, prize choice, and the demo video voice-over (recorded by the founder).
