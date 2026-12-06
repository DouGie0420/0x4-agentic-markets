# Hedera inside the 0x4 AI Wallet node

The Hedera agent is the **0x4 AI Wallet's own trading agent**: the same agent, strategy engine and owner limits that run every user's AI Wallet. For this hackathon it was given a new chain.

What was added to the node (closed source). Every new file is copied here; [`node-glue.diff`](node-glue.diff) is the full change to existing files:

| | |
|---|---|
| [`saucerswap.ts`](saucerswap.ts) | SaucerSwap V1 as the AI wallet's same-chain route on Hedera. The quote is the router's on-chain `getAmountsOut`, and the transaction is built locally. HBAR is converted between the wallet's 18-decimal weibar and the router's 8-decimal tinybar. Price impact is measured against the pool's own rate. |
| [`hederaPrice.ts`](hederaPrice.ts) | HBAR/USD from Binance, checked against CoinGecko, for the owner's spend ceilings. |
| [`hederaAudit.ts`](hederaAudit.ts) | Every swap the agent asks for on Hedera (done, refused or failed, with the agent's own reason) goes to an HCS topic. The topic is written by a separate small fee account, never the wallet key. |
| `chains.ts` (diff) | Hedera testnet/mainnet in the AI wallet. **Off unless the node sets `AI_WALLET_HEDERA`**, so no other node changes. |
| `aiWallet.ts` (diff) | Hedera same-chain swaps route to SaucerSwap, and swap requests are wrapped with the HCS audit. Everything else is the existing flow: owner ceilings, exact approval, simulation where the RPC supports it, journal, idempotency. |
| trader preset (not published) | A "Hedera spot (HBAR)" playbook, offered only on a node with Hedera. It tells the existing agent to accumulate HBAR with USDC on pullbacks along a Fibonacci ladder, in the direction of the weekly and daily trend, and to take profit back into USDC when it's overheated. It is guidance the agent weighs, not a hard rule. The server's checks (radar, liquidity, ceilings) still apply. |

How a decision is made on a node: the trader's scheduled run reads the market with its existing analysis tools:
- direction from the weekly and daily trend;
- major support and resistance zones;
- Fibonacci retracements, RSI, news.

It then decides, and acts through its existing `wallet_swap` tool on chain 296. The wallet refuses anything over the owner's single-spend ceiling or daily limit. Each request and its outcome lands on HCS.

Live on Hedera testnet (the node's real `AiWalletService`, with a testnet key in place of the vault): HCS topic [`0.0.11720746`](https://hashscan.io/testnet/topic/0.0.11720746).
- #1: sell 2 HBAR → USDC, confirmed.
- #2: buy, confirmed.
- #3: 3 USDC → HBAR, **refused** by the owner's $0.50 single-spend ceiling.
- #4 – #29 (2026-12-04 → 12-05): the trader's own hourly runs. With HBAR's daily trend down it held each time, and each entry says why. From #29 the agent signs as `artemis.420meme.eth`.
