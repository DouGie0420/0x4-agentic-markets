# Uniswap Trading API — builder feedback

From building `packages/uniswap-route` (0x4 wallet + AI Wallet, ETHGlobal Agentic Markets, 2026-12-04).
Everything below was observed on the live API with our own key; request IDs are from those calls.

## What we used

- `POST /quote` and `POST /swap`, `EXACT_INPUT`, `protocols: ["V2","V3","V4"]`, `routingPreference: BEST_PRICE`
- `x-permit2-disabled: true` (proxy approval flow): our AI Wallet's key policy forbids holding a signature between quote and swap, and its engine already does exact approve → swap → reset.
- `x-universal-router-version: 2.1.2`, pinned, because we decode the calldata ourselves (we started on 2.0, which was sunset on 2026-10-21; see 8).
- `integratorFees` (one entry, 75 bips) for the main wallet's own swap fee.
- Chains: Sepolia (live swaps), BNB Chain mainnet (a live swap from the shipped 0x4 app, 0.01 BNB → 4.375 USDT through Universal Router 2.1.2, tx `0x4e47aca7…e1e9`), Ethereum, Base, Arbitrum, BNB Chain (quotes).

## What worked well

- Quote → swap is two calls and the swap response is a ready transaction. Hooking it behind our existing `SwapAggregator` interface took an hour.
- `x-permit2-disabled` fits approve-then-swap engines exactly. `permitData` is `null` as documented.
- `aggregatedOutputs` is the clearest field in the response: one entry per recipient, with `minAmount`. With a fee, it is the only place that states what the swapper really gets.
- Split routes across v3 and v4 on Sepolia (85/15) came back in under a second, and the calldata minimum matched `minimumAmount` to 1 wei.
- `integratorFees` lets a wallet keep its fee while routing through Uniswap. Same fee as our other route, and Uniswap still won by 0.19–0.25% on 5 of 5 mainnet pairs on 2026-12-04, and on 3 of 5 on 2026-12-05 (`packages/uniswap-route/scripts/compare-mainnet.ts`).

## Problems we hit (with what we did)

1. **The API still returns the deprecated proxy.** The proxy-approval doc says the proxy at `0x02E5be68D46DAc0B524905bfF209cf47EE6dB2a9` is deprecated and integrators should move to `0x0000000085E102724e78eCd2F45DC9cA239Affad`. That new address has code on Sepolia. But every `/swap` and `/check_approval` we made with `x-permit2-disabled: true` still returned the legacy proxy: Sepolia with router versions 2.0, 2.1.1 and 2.1.2, and Ethereum and BNB Chain with 2.0. An integrator who allowlists only the documented current proxy gets every quote refused. We accept both proxies, but only because both appear in your docs.

2. **`/check_approval` always proposes an unlimited approval.** With `x-permit2-disabled: true` and `amount: "1000"`, the approval calldata is `approve(proxy, 2^256-1)`. Your own doc warns against exactly this ("unlimited token allowances … the most common attack vector"). Please honour `amount`, or add an `exactApproval: true` flag. We don't use `/check_approval`: the wallet approves the exact sell amount (our live test script also resets any leftover allowance to 0).

3. **With a fee, the meaning of `quote.output` is mixed.** With `integratorFees`, `output.amount` is the gross amount before the fee, but `output.minimumAmount` is the net amount after it (example: `47308235` vs `46718656`, requestId `93914dbc559d35d1a43c702fa1fa48ab`). The API reference describes `portionBips` and `portionAmount` for the Uniswap-arranged fee. Those fields are absent when `integratorFees` is used, and the reference doesn't say where the integrator fee appears. We read the net amount from `aggregatedOutputs` (the swapper's entry without `fee`).

4. **The v4 calldata layout changes between router versions, with no notice.** On router 2.1.x, v4 `SWAP_EXACT_IN` params gain a `uint256[] maxHopSlippage` after `path`. The same quote is 1282 bytes on 2.0 and 1410 bytes on 2.1.2. The commands page lists command bytes but not the v4 action param layouts per version. Anyone verifying calldata (and agent wallets should) has to find this out by trial. A per-version table of `Actions` param structs would help.

5. **The default router version isn't stated.** Without the header, Sepolia swaps went to `0x7E4f…43f3` (2.1.2). The v4 deployments page lists an unversioned "Universal Router" row (`0x3A9D…F98b`), which turns out to be what `2.0` returns. Saying "default = 2.1.2" in the header's description would remove the guesswork.

6. **2.2.0 is accepted by `/quote` but refused by `/swap`.** `x-universal-router-version: 2.2.0` is in the accepted list and `/quote` answers 200. `/swap` then says "Universal Router 2.2.0 is only supported for permissioned swaps" (requestId `3920162b0128edf493d5c586687c1ef3`). Rejecting it at `/quote`, or noting it in the header doc, would save a round trip.

7. **The 404 error code differs from the docs.** The reference lists 404 as `ResourceNotFound`. "No route" actually comes back as `{"errorCode":"NoRouteFoundError"}`. We match both.

8. **Moving from 2.0 to 2.1.2 changed more than the layout.** Besides `minHopPriceX36`, the integrator fee is now `PAY_PORTION_FULL_PRECISION` (`0x07`, 1e18 = 100%) instead of `PAY_PORTION` (`0x06`, bips). A decoder that allowlists commands refuses every fee-bearing swap until it learns the new command. Every `/swap` answer also ends with a 22-byte tag after the ABI payload (it starts with ASCII `unix`), on 2.0 and 2.1.2 alike. It does not change execution, but a strict decoder that checks the encoding refuses it unless told. Neither is mentioned in the sunset notice or the supported-chains page.

## Requests

- An `exactApproval` option on `/check_approval` (see 2). For agent wallets this is the difference between "safe by default" and "every integrator must know to override it".
- A machine-readable allowlist endpoint: proxy + Universal Router addresses per chain and version, signed or at least versioned. Agents should not trust `tx.to` from the same response they are verifying.
- A `decode` helper or a published JSON schema for the 2.0 / 2.1.x command and action params (see 4).
