# 0x4 × Agentic Markets

New features for **0x4**, a live self-custody wallet with a built-in **AI Wallet** (an agent that trades, swaps and pays inside owner-set limits). Built for ETHGlobal Agentic Markets, **Continuity track** (2026-12-04 → 12-07).

0x4 itself is closed source. Everything written during the hackathon lives in this repository as open-source packages. The closed-source app and node only add thin glue that calls these packages; that glue is described below.

| Feature | Package | Prize track |
|---|---|---|
| 1. Uniswap as a swap route for the wallet and the AI Wallet | [`packages/uniswap-route`](packages/uniswap-route) | Uniswap Foundation |
| 2. ENS identity for every AI agent | [`packages/ens-agent-id`](packages/ens-agent-id) + live page [`apps/ens-demo`](apps/ens-demo) | ENS |
| 3. A DeFi agent that decides for itself on Hedera | [`packages/hedera-agent`](packages/hedera-agent) | Hedera |

The three connect: `artemis.420meme.eth` (ENS, Ethereum mainnet) is the demo AI Wallet's name. It lists the agent's Hedera account with a signed consent and points to its Hedera decision log, and its swaps go through the Uniswap route on EVM chains and SaucerSwap on Hedera.

**Try it yourself.** The 0x4 wallet and its AI agents are live on mainnet, and every integration uses the official path (Uniswap Trading API, ENSv2 contracts, the Hedera JSON-RPC relay and SDK, the official x402 packages). The wallet and its DEX swaps are open to everyone: get the app at https://420.meme. Each AI agent runs on its own private server that holds its owner's data and keys, so we can't publish a shared login. Judges who want to try the AI agent: send your wallet address to Telegram @bkk0420 or goat@420.company, and we'll bind it to a demo agent for the judging period.

## Videos: before and after the hackathon

- **0x4 before the hackathon** (our earlier intro video, posted on X): https://x.com/420dotmeme/status/2128207047019925709 (also here: https://dougie0420.github.io/0x4-agentic-markets/videos/0x4-intro-before-hackathon.mp4)
  0x4 was already live: a self-custody wallet on iOS, Android, web and Chrome, multi-chain, with a built-in AI Wallet agent that each user opens by minting and staking our NFT. The agent codes, designs, makes music and videos, and trades for its owner inside owner-set limits.
- **What we added for Agentic Markets** (demo video, 3 min 46 s): https://dougie0420.github.io/0x4-agentic-markets/videos/agentic-markets-demo.mp4
  1. **Uniswap route**: the wallet and the AI Wallet ask Uniswap next to the old route and take the one that guarantees more; a real swap on BNB Chain mainnet from the shipped app.
  2. **ENS names for agents**: every 0x4 AI agent has its own identity: its own blockchain wallet and its own ENS subname under `420meme.eth` (`yourname.420meme.eth`, free with the agent), and it can also have its own real phone number and email address. The demo agent is `artemis.420meme.eth` on Ethereum mainnet (ENSv2); the owner holds the name, the agent's key can only update its status.
  3. **A Hedera DeFi agent**: the 0x4 trading agent on Hedera, with owner limits, approvals and an HCS log; x402 between two agents and an ERC-8004 identity on testnet; since 2026-12-06 also on Hedera mainnet with real HBAR.

Spec written before coding: [`specs/SPEC.md`](specs/SPEC.md) (with a note on what changed during the build).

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

**Live on BNB Chain mainnet, in the shipped 0x4 app** (iOS build 1206, 2026-12-05). The wallet quoted both routes, Uniswap guaranteed more, so the app sent the swap through Uniswap's Universal Router:

```
pay 0.01 BNB -> USDT        route: Uniswap (Universal Router 2.1.2, BNB Chain)
app showed: minimum 4.325041 USDT, fee 0.75%
received:   4.375249 USDT to the user's wallet 0x4695…D000
fee:        0.033062 USDT straight to the 0x4 fee wallet 0x5F47…D338 (paid by the router, checked in the calldata)
```
[swap tx on BscScan](https://bscscan.com/tx/0x4e47aca743145e9216f7c77e4e59b8619a4d46d8809ce8d1cb7e7aa9f957e1e9)

The AI Wallet on every user's node asks Uniswap too, through the 0x4 gateway (the Uniswap key stays on the gateway).

Earlier, the same route on Sepolia (test wallet `0x7D04…c6F9`), with an ERC-20 sold through the proxy and an exact approval:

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

- `POST /quote` and `POST /swap`, `EXACT_INPUT`, V2+V3+V4, `BEST_PRICE`: [`uniswap.ts#L125`](packages/uniswap-route/src/uniswap.ts#L125)
- Proxy-approval flow (`x-permit2-disabled`) and pinned router 2.1.2: [`uniswap.ts#L89`](packages/uniswap-route/src/uniswap.ts#L89)
- Only `CLASSIC` (on-chain AMM) routes accepted: [`uniswap.ts#L139`](packages/uniswap-route/src/uniswap.ts#L139)
- `integratorFees` for the wallet's own fee: [`uniswap.ts#L136`](packages/uniswap-route/src/uniswap.ts#L136)
- The calldata, not the JSON, decides: decode at [`uniswap.ts#L156`](packages/uniswap-route/src/uniswap.ts#L156), proxy/router allowlist at [`#L161`](packages/uniswap-route/src/uniswap.ts#L161), guaranteed minimum at [`#L174`](packages/uniswap-route/src/uniswap.ts#L174)

### Why decode the calldata

An agent signs what it is given. So before approving anything, [`decode.ts`](packages/uniswap-route/src/decode.ts#L210) reads the transaction:

- **Proxy and router.** The transaction must call the swap proxy (ERC-20 in) or the chain's Universal Router 2.1.2 (ETH in), and the proxy must forward to that router. Addresses come from Uniswap's docs, [`addresses.ts`](packages/uniswap-route/src/addresses.ts#L30).
- **Plain swaps only.** Allowed commands: V2/V3 exact-in, V4 swap, wrap, unwrap, sweep. `TRANSFER`, Permit2 commands, position management and the allow-revert flag are refused. V4 plans are decoded down to their actions ([`decodeV4`](packages/uniswap-route/src/decode.ts#L329)), and each input must be the canonical encoding of what was read.
- **Every output pays the wallet.** `MSG_SENDER` counts as the wallet only on a direct call; through the proxy it would be the proxy, so it is refused.
- **The fee goes only to our own fee wallet**, at most the configured bips ([`PAY_PORTION`](packages/uniswap-route/src/decode.ts#L197)).
- **The guaranteed output counts only what provably reaches the wallet**: a leg's minimum paid to it directly, a sweep's or unwrap's minimum, and in V4 plans the takes to it, tracked per currency in action order. A V4 plan whose output is left to fixed-amount takes is refused. This is what the owner's slippage cap is checked against.

[`BestOfAggregator`](packages/uniswap-route/src/bestOf.ts#L27) asks all routes in parallel and picks the highest **guaranteed** output, not the advertised one ([`#L73`](packages/uniswap-route/src/bestOf.ts#L73)). Ties keep the incumbent. Every quote carries the competition for the swap log.

### How it plugs into 0x4 (closed-source glue)

- **Main wallet (app + server).**
  - The route planner now asks LI.FI and Uniswap in parallel for EVM same-chain swaps and keeps the loser as an automatic fallback.
  - The app approves exactly the sell amount, then sends.
  - The 0x4 server forwards `/quote` and `/swap` with the platform key, which never ships in the app. It forces the fee recipient to 0x4's fee wallet and rate-limits per IP.
- **AI Wallet spot trades.** The trading agent's own `wallet_swap` on EVM chains now asks LI.FI (the existing route) and Uniswap at once, and the higher calldata-guaranteed output wins. The same 0.75% wallet fee goes straight to 0x4's fee wallet either way. Quoted through the node's real `AiWalletService` on 2026-12-04, Uniswap won on Ethereum, Base, Arbitrum and BNB Chain.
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

## Feature 2: ENS identity for AI agents (ENSv2, Ethereum mainnet)

**What it does.** Every AI Wallet gets a name under `420meme.eth`. The name says, in ENS records anyone can read:
- what the agent is and how it is limited (ENSIP-26 `agent-context`);
- how to reach it (`agent-endpoint[...]`);
- which accounts are its own, each with a signed consent (ENSIP-28);
- what it wants to be paid in (ENSIP-31).

**The key point.** The owner holds the name. The agent's own key can change exactly one record, its status line. ENSv2's `PermissionedResolver` enforces this per record key, and the demo page asks the chain live to prove it.

Live on Ethereum mainnet ENSv2:

| | |
|---|---|
| Parent | `420meme.eth`, held by the owner wallet `0x4695…D000`; subnames live in its own `UserRegistry` [`0x0c09…975c`](https://etherscan.io/address/0x0c0970E5e9C50988e9eFd333aF7EFd42A327975c) |
| Agent | `artemis.420meme.eth`: its own `PermissionedResolver` [`0x908F…AEDf`](https://etherscan.io/address/0x908FA0679d236d03dE47E5adba5Fcc897690AEDf), deployed through ENS's `VerifiableFactory` with every record written in its initializer ([deploy tx](https://etherscan.io/tx/0xc49e4235e6ec3863fd0c39feddd2a5be7028af814a9a191e16ae3ed8e72421f0)); the owner attached it to the name ([attach tx](https://etherscan.io/tx/0x3199e30a2f6958c5287ee5593d023ee4eff0fbad22aa15f86b14a38e2d7ed73a)) |
| Agent key | `0xCf30…F2eF`: granted only `setText(agent-context)` by the owner ([grant tx](https://etherscan.io/tx/0xd934ce4a73fc6615c4f0f55f8f62a4f3a53e0f5dd6d7ac30711b03792d3a9609)); setting its address, payment record, accounts or description is refused, and the demo page asks the chain live |

Records on `artemis.420meme.eth`:

| Record | Standard | Value |
|---|---|---|
| `addr` (ETH, and every EVM chain through ENSIP-19) | ENSIP-1/9/19 | the agent's AI Wallet `0x6D38…EE5b` |
| `agent-context` | ENSIP-26 | who it is, its owner limits, its status (the only record the agent can write) |
| `agent-endpoint[web]`, `agent-endpoint[hcs]` | ENSIP-26 | this repo; its Hedera decision log on HashScan |
| `accounts[56]`, `accounts[296]`, plus one proof per account | ENSIP-28 | its accounts on BNB Chain and Hedera testnet; each signed an EIP-712 `Consent` on the node with its own key holder, verified by the reader |
| `payment-preference` | ENSIP-31 | USDT on BNB Chain, then BNB, then HBAR on Hedera testnet (ERC-7930 entries) |

**Code.**
- Record encoders, tested against the ENSIPs' own examples: [`ensip.ts`](packages/ens-agent-id/src/ensip.ts).
- Owner-written records: [`records.ts#L64`](packages/ens-agent-id/src/records.ts#L64).
- Consent signing: [`#L55`](packages/ens-agent-id/src/records.ts#L55).
- Parent registration: [`onchain.ts#L61`](packages/ens-agent-id/src/onchain.ts#L61).
- Agent name with the single-key grant: [`#L95`](packages/ens-agent-id/src/onchain.ts#L95), [`#L103`](packages/ens-agent-id/src/onchain.ts#L103).
- Live reader through the Universal Resolver, with ENSIP-28 checks (ecrecover, or ERC-1271 for contract accounts): [`read.ts#L88`](packages/ens-agent-id/src/read.ts#L88), [`#L146`](packages/ens-agent-id/src/read.ts#L146).

**Nothing hard-coded.** The page and the wallet read every value from chain. The only constants are the Universal Resolver and the ENS contract addresses, taken from `ensdomains/contracts-v2` tag `v2-mainnet-deployment-1`.

**In the wallet.** The 0x4 app's send field now accepts an ENS name on any EVM chain. It looks up the chain's own address record first (ENSIP-11/19), then falls back to the ETH address. The resolved address is shown in full and resolved again just before sending, and the send is refused if the address changed in between. This is closed-source glue on the same branch.

**Every user's agent.** The 0x4 wallet gives each user's agent a name under `420meme.eth`. The verified owner wallet holds the name, and its address records point to the agent's AI Wallet. The [mainnet deployment manifest](packages/ens-agent-id/deployments/subnames-mainnet-420meme.json) lists the ENSv2 registry and shared resolver; `artemis` has its own resolver ([manifest](packages/ens-agent-id/deployments/mainnet-artemis.json), [script](packages/ens-agent-id/scripts/mainnet-agent.ts)).

**Live demo page: https://dougie0420.github.io/0x4-agentic-markets/** (source [`apps/ens-demo`](apps/ens-demo)). Look up any `*.420meme.eth`, see its verified accounts and payment preferences, see what the agent's key may change, and resolve a name to pay it.

```bash
npx tsx packages/ens-agent-id/scripts/mainnet-agent.ts typed                          # the ENSIP-28 consents the AI wallet signs
REGISTRAR_KEY=... npx tsx packages/ens-agent-id/scripts/mainnet-agent.ts deploy <expiresAt> <sigBsc> <sigHedera>   # its own resolver; the owner grants + attaches on docs/owner/agent.html
npm run build:ens-demo && npx serve apps/ens-demo                                      # the live page
```

---

## Feature 3: a DeFi agent that decides for itself on Hedera

**The agent is 0x4's own.** On Hedera, the decisions are made by the **0x4 AI Wallet's existing trading agent**, the same agent, strategy engine and owner limits that run every user's AI Wallet. It runs on a live 0x4 node: on Hedera testnet from 2026-12-04, and **on Hedera mainnet with real HBAR since 2026-12-06**. For the hackathon we gave the AI Wallet a new chain:
- Hedera in the wallet;
- SaucerSwap as its route;
- HBAR pricing for the owner's ceilings;
- an HCS audit trail of every swap request;
- a "Hedera spot" playbook for the trader.

The trader reads the market with its existing tools (weekly and daily direction, major support zones, Fibonacci retracements, RSI, news) and trades through its existing `wallet_swap` tool. The wallet refuses anything over the owner's limits. Details and the new node code: [`packages/hedera-agent/node-integration`](packages/hedera-agent/node-integration).

**Hedera mainnet (since 2026-12-06, real HBAR).** The same node now runs on mainnet. The owner asked the agent in the 0x4 app, in plain words, to swap; the agent quoted SaucerSwap, the owner approved the card, and the agent swapped:

| | |
|---|---|
| AI wallet on mainnet | [`0.0.10979152`](https://hashscan.io/mainnet/account/0.0.10979152) (`0x6D38…EE5b`, the address `artemis.420meme.eth` resolves to) |
| Decision and trade log (HCS) | [`0.0.10979137`](https://hashscan.io/mainnet/topic/0.0.10979137) |
| Sell: 20 HBAR → 0.978291 USDC | [tx](https://hashscan.io/mainnet/transaction/0xa500339f9484cfd69f39c0185661b8152b9516e8e394af4464477e7d15ba7429), HCS #2 |
| Buy: 0.5 USDC → about 10.17 HBAR (exact approval first) | [tx](https://hashscan.io/mainnet/transaction/0x3d90ad9056bfd01fcdfa49acd7d64f6a5ca60fdab0303caf1917f81f7b714103), HCS #3 |

HCS #1 is a hold decision from another 0x4 node that ran the same code for a few minutes while we set up. A swap asked for in chat waits for the owner's card when the conversation has read outside content; the card's first line ("Swap 20 HBAR for USDC on Hedera") is checked against the swap's arguments before it runs.

**Hedera testnet (2026-12-04 → 12-06).**
- Node AI wallet on Hedera testnet: [`0.0.11722604`](https://hashscan.io/testnet/account/0.0.11722604)
- Its decision and trade log (HCS): [`0.0.11720746`](https://hashscan.io/testnet/topic/0.0.11720746)
- The ENS name `artemis.420meme.eth` links to both, and lists the node's wallet as one of its accounts: the wallet signed its ENSIP-28 consent on the node with its own key holder, so the key never left it ([`mainnet-agent.ts`](packages/ens-agent-id/scripts/mainnet-agent.ts), [tx](https://etherscan.io/tx/0xc49e4235e6ec3863fd0c39feddd2a5be7028af814a9a191e16ae3ed8e72421f0)).

What is on the testnet topic (29 messages, all from the live node):
- #1, #2: a sell and a buy through the node's real `AiWalletService` on SaucerSwap, both confirmed;
- #3: a buy over the owner's single-spend ceiling, refused by the wallet before anything was signed;
- #4 – #29: the trader's own hourly runs from 2026-12-04 to 12-05. HBAR fell from about $0.049 to $0.042 with the daily trend down, so by the playbook it held each time and logged why (the agent writes in its owner's language, Chinese). From #29 the agent signs as `artemis.420meme.eth`, its mainnet ENS name.
- The trader's own model budget on this node is $1 a day; when it runs out, the scheduled run is skipped and nothing is logged until it resets.
- On 2026-12-06 the node moved to mainnet, so this topic gets no new entries.

The rest of this section describes `packages/hedera-agent`, a self-contained version of the same loop that anyone can run with one testnet key. It has a rule-based or LLM decider, the same owner-limit guard, owner-signed approvals, and its own HCS topic. We built it first, and it is the reproducible reference.

### Two agents that pay each other: x402 on Hedera

Since 2026-12-05 the reference agent does not decide alone. A second agent, the **analyst**, has its own Hedera account ([`0.0.11744021`](https://hashscan.io/testnet/account/0.0.11744021)) and sells an HBAR signal (trend, RSI, volatility: accumulate / take-profit / wait, with a confidence) at `GET /signal/hbar`, behind **x402**. Before each decision the **trader** pays for that signal with its own HBAR and treats it as advice:

- payment: x402 `exact` scheme in HBAR (0.1 HBAR), through the [Blocky402](https://blocky402.com/) facilitator, which checks and submits the trader's signed transfer and pays the network fee;
- guardrails on data spend: a per-signal cap and a daily data budget; over either, the trader does not pay and decides alone;
- the signal can resize a buy (+25% on a confident accumulate, half on take-profit) but never flips the decision, and the owner's limits still apply;
- what the trader bought, from whom, for how much, and the x402 settlement transaction go into its HCS decision record.

Live on testnet (2026-12-05): the trader paid 0.1 HBAR ([x402 settlement](https://hashscan.io/testnet/transaction/0.0.7162784@1796467616.703150998): `0.0.11714644 -> 0.0.11744021`), got "accumulate, confidence 0.35", ignored it as low confidence, bought $2.50 of HBAR on its own reading ([swap](https://hashscan.io/testnet/transaction/0xf2ac20f1b0d1b8fdd3435839db9379fd4286dcbf1e786ea628b14bca9cea7296)), and logged both on HCS ([#8, #9](https://hashscan.io/testnet/topic/0.0.11720151)). It did the same again half an hour later, now signing as `artemis.420meme.eth` ([x402 settlement](https://hashscan.io/testnet/transaction/0.0.7162784@1796469400.115773318), HCS #10, #11).

Code: [`src/signal.ts`](packages/hedera-agent/src/signal.ts) (analyst service, buyer, data budget), built on the official `@x402/core`, `@x402/hedera`, `@x402/express` and `@x402/fetch`.

```bash
ANALYST_ACCOUNT=0.0.x npx tsx packages/hedera-agent/scripts/analyst.ts                      # the analyst agent, x402-gated
SIGNAL_URL=http://127.0.0.1:8790/signal/hbar AGENT_KEY=... npx tsx packages/hedera-agent/scripts/run.ts   # the trader buys, then decides
```

### On-chain agent identity: ERC-8004, tied to ENS

The node's agent is registered in the official **ERC-8004 IdentityRegistry on Hedera testnet** ([`0x8004…BD9e`](https://hashscan.io/testnet/address/0x8004A818BFB912233c491871b3d84c89A494BD9e)) as **agent #335** ([register tx](https://hashscan.io/testnet/transaction/0xc6e7be436ebc2cdfa8b9ea6ae1b121abc0b91ac055c5d228a036004e1c5091a7)). The owner holds the identity; its `agentWallet` is the node's AI Wallet, which signed the `AgentWalletSet` consent on the node with its own key holder ([tx](https://hashscan.io/testnet/transaction/0x7c0e49397dee64d61e702726dd83de67fc89528ec61693dc4a59c775f4ebd0fc)). The [registration file](docs/agent/artemis.json) lists its ENS name `artemis.420meme.eth`, and the ENS name points back with the ENSIP-25 record `agent-registration[<ERC-7930 registry>][335]`. Script: [`erc8004-register.ts`](packages/ens-agent-id/scripts/erc8004-register.ts).

**What it does.** Each cycle, the AI Wallet's Hedera agent:
1. reads the market;
2. decides whether to buy HBAR and how much (a "smart DCA");
3. checks the owner's limits;
4. either buys on SaucerSwap or holds the buy for the owner's approval;
5. writes every step to a Hedera Consensus Service topic that anyone can audit.

Live on Hedera testnet. Agent account [`0.0.11714644`](https://hashscan.io/testnet/account/0.0.11714644); decision log: HCS topic [`0.0.11720151`](https://hashscan.io/testnet/topic/0.0.11720151).

| # (HCS) | What happened |
|---|---|
| 1 | Decision: HBAR 2.6% under its 7-day average → buy **$2.52** (base $2 × 1.26); within limits → execute |
| 2 | Execution: 2.52 USDC → 1.0005 HBAR on SaucerSwap ([tx](https://hashscan.io/testnet/transaction/0x534999a0172f78ab40975d84194a5624efcc28f2e3a0305af1d8757bd7fd6a31)) |
| 3 | Decision: still under the average, but 24h volatility above 8% → halved to **$1.28**; owner's single limit set to $1 → **held for approval** |
| 4 | Approval: signed by the owner's key `0x6941…17E1` (the agent's key cannot approve itself) |
| 5 | Execution of the approved buy ([tx](https://hashscan.io/testnet/transaction/0x626e3a00b59b80bd2de092f29f13e678483cc9dfe96a0a2d745727c2c7570b22)) |
| 6 | Decision by **Gemini 2.5 Flash** (`LlmDecider`): "3.39% below the 7d MA: scaled by 1.34; high 24h volatility (8.07%): halved" → **$1.34**, within limits → execute |
| 7 | Execution ([tx](https://hashscan.io/testnet/transaction/0x50745373357780444315e860b067d2bc0ff55852478101bfebd8e7a7449106f1)) |
| 8 – 11 | Two cycles on 2026-12-05 with the x402 signal bought first (see above): each decision records the purchase and its settlement, then a $2.50 buy |

### How the agent decides

- **Inputs** ([`market.ts`](packages/hedera-agent/src/market.ts)):
  - 7 days of hourly HBAR candles from Binance: price, 24h and 7d change, 24h and 7d averages, RSI(14), realised volatility, distance from the weekly high;
  - CoinGecko as a second price source. If the two disagree by more than 2%, the data is marked untrusted and the agent holds;
  - optional headlines from the node's existing news feed.
- **Decider** ([`decide.ts`](packages/hedera-agent/src/decide.ts)):
  - `SmartDcaDecider` ([`#L39`](packages/hedera-agent/src/decide.ts#L39)): base amount × factors. More when under the 7-day average, oversold, or far off the weekly high; less when very volatile; nothing when overheated (RSI ≥ 70) or the data is untrusted. Every factor is written into the reasons that go on HCS.
  - `LlmDecider` ([`#L77`](packages/hedera-agent/src/decide.ts#L77)): a language model gets the same snapshot, headlines and the rule decider's view, and must answer in strict JSON. Out-of-format answers or model failures fall back to the rule decision, and the log says so. The amount is capped at 3× base.
- **Guardrails** ([`guard.ts#L65`](packages/hedera-agent/src/guard.ts#L65)): the AI Wallet's existing owner ceilings, a single-buy limit and a daily limit in USD.
  - A buy over either limit is not sent. It becomes an approval request.
  - [`approve`](packages/hedera-agent/src/agent.ts#L110) runs it only with the owner's signature ([`#L113`](packages/hedera-agent/src/agent.ts#L113)).
  - The ledger is outside the decider's reach.
- **Execution** ([`saucerswap.ts#L23`](packages/hedera-agent/src/saucerswap.ts#L23)): SaucerSwap V1 behind the same `SwapAggregator` interface as 0x and Uniswap. The quote is the router's on-chain `getAmountsOut`, the approval is exact, and the gas limit is the estimate plus 30% ([`agent.ts#L83`](packages/hedera-agent/src/agent.ts#L83); Hedera charges at least 80% of the limit).
- **Audit trail** ([`hcs.ts`](packages/hedera-agent/src/hcs.ts)): one topic per agent, whose submit key is the agent's key. Each entry holds the market inputs, the decision with reasons, the limits, the verdict, and the tx hash or approval id.

### Architecture

```
Binance + CoinGecko (+ news) ─▶ snapshot ─▶ decider (rules | LLM) ─▶ guard (owner limits, ledger)
                                                                        │ within limits        │ over limit
                                                                        ▼                      ▼
                                                      SaucerSwap V1 (exact approve, swap)   approval request ─▶ owner signs ─▶ swap
                                                                        │                      │
                                                                        └──────▶ HCS topic (decision, approval, execution) ◀──┘
```

### Setup

```bash
npm install
AGENT_KEY=<testnet key> OWNER_ADDRESS=<owner> npx tsx packages/hedera-agent/scripts/fund.ts   # HBAR -> USDC budget, create HCS topic
AGENT_KEY=... npx tsx packages/hedera-agent/scripts/run.ts                                    # one cycle (DECIDER=llm GEMINI_API_KEY=... for the model)
AGENT_KEY=... MAX_SINGLE_USD=1 npx tsx packages/hedera-agent/scripts/run.ts                   # a buy over the limit is held
AGENT_KEY=... OWNER_KEY=... npx tsx packages/hedera-agent/scripts/approve.ts                  # the owner approves it
```

Hedera notes from building this:
- **Amounts.** HBAR is 8 decimals inside the EVM but 18 through the JSON-RPC relay ([`chain.ts`](packages/hedera-agent/src/chain.ts)).
- **Auto-association gas.** The first receipt of an HTS token auto-associates it and costs extra gas: a fixed 400k limit reverted with "Safe token transfer failed!".
- **Hollow accounts.** An account auto-created by sending HBAR to an EVM address is completed by its first EVM transaction, after which it can sign HCS transactions with the same key.
- **Testnet prices.** Testnet pool prices are not market prices. The reference agent decides on real market data and executes against testnet liquidity. (The node's agent now trades on mainnet, at market prices.)

---

## AI usage

This project was built with **Claude Code** (Anthropic). The founder set the product direction and chose the features and prizes; Claude Code wrote the code, tests and docs under that direction.

- Spec / planning: [`specs/SPEC.md`](specs/SPEC.md) (written by Claude Code from the founder's decisions before any code, then updated with what shipped); submission text [`specs/SUBMISSION.md`](specs/SUBMISSION.md).
- AI-written files: everything under `packages/`, plus `FEEDBACK.md` and this README. On-chain addresses were checked against Uniswap's documentation and on-chain code, and API behaviour against live calls. Both are cited in the files.
- Not AI-generated: the product decisions, prize choice, and the demo video voice-over (recorded by the founder).
