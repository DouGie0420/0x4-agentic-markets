# Demo video script (≈3 min 30 s)

Recorded by the founder: own voice, desktop screen recording, 1080p, normal speed.
Short sentences, meant to be read aloud. **[Screen]** says what to show.

---

### 0:00 – 0:20 · What 0x4 is

**[Screen]** The 0x4 app home screen, then the AI Wallet tab.

> This is 0x4, a self-custody wallet that's already live.
> Every user can run an AI Wallet: an agent that trades, swaps and pays for things on its own, inside limits the owner sets.
> For this hackathon we shipped three new features into it. Everything new is open source.

### 0:20 – 1:10 · Uniswap route

**[Screen]** Terminal: `npx tsx packages/uniswap-route/scripts/compare-mainnet.ts`. Let the five lines print.

> First, swaps. Until now, our swaps on EVM chains went through one route.
> Now the wallet asks Uniswap at the same time and takes whichever guarantees more.
> Same fee for us on both. Sometimes Uniswap wins, sometimes the old route. The user always gets the better one.

**[Screen]** Phone: the 0x4 app, Swap, 0.01 BNB to USDT on BNB Chain. Show the quote, confirm, then open the tx on BscScan (bscscan.com/tx/0x4e47aca7…e1e9): Universal Router, 4.375 USDT to the wallet, 0.033 USDT fee to the 0x4 fee wallet.

> Here is a real swap on mainnet, in the shipped app.
> An agent signs what it's given, so we don't trust the API's JSON. We decode the transaction itself.
> It must go through Uniswap's own contracts, pay only our wallet, and use plain swap commands.
> Anything else, like pulling tokens from the wallet or paying someone else, and it refuses to sign.

### 1:10 – 2:10 · ENS identity for agents

**[Screen]** Browser: dougie0420.github.io/0x4-agentic-markets, `artemis.420meme.eth`. Scroll slowly.

> Second, identity. Every AI Wallet gets a name, like artemis dot 420meme dot eth, on ENS v2, on Ethereum mainnet.
> Everything here is read live from the chain.
> What the agent is and what its limits are. Its accounts on BNB Chain and on Hedera, each with a signed consent, verified right here. What it wants to be paid in.

**[Screen]** The "What the agent's own key can change" card.

> Here's the important part. The owner holds the name.
> The agent's own key can change exactly one thing: its status.
> This page asks the chain live. Status, allowed. Address, payment record, accounts: refused.
> So a compromised agent can't redirect its payments.

**[Screen]** "Pay an agent by name", press Resolve.

> And you can pay an agent just by its name.

### 2:10 – 3:20 · Hedera: an agent that decides

**[Screen]** Terminal: `run.ts` printing a decision.

> Third, an agent that makes its own DeFi decisions, on Hedera.
> Every cycle it reads the market: price, moving averages, RSI, volatility, from two price sources.
> Then it decides whether to buy HBAR, and how much. It explains every reason.
> Here: HBAR is under its seven-day average, so it buys a bit more than usual, on SaucerSwap.

**[Screen]** Terminal: `MAX_SINGLE_USD=1 run.ts`, showing "held".

> Now I lower its spending limit to one dollar. Its next decision is over the limit, so it doesn't trade. It asks me.

**[Screen]** Terminal: `approve.ts`.

> I approve with my own key. The agent can't approve itself. Then it executes.

**[Screen]** HashScan topic 0.0.11720151, the five messages.

> Every decision, approval and trade is on the Hedera Consensus Service, in order, for anyone to audit.
> And the agent's ENS name points straight to this log.

### 3:20 – 3:40 · Close

**[Screen]** GitHub README, top table.

> So that's three features in a live wallet: a better swap route, an identity agents and people can verify, and an agent that decides on its own but stays inside its owner's limits.
> The code, the transactions and the feedback for Uniswap are all in the repo. Thanks.
