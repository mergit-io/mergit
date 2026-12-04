# Uniswap developer feedback

From building `market/`: a bridge that holds ETH on Base Sepolia and buys exactly the USDC a
Mergit plan needs with a Uniswap v4 exact-output swap through the Universal Router, then funds
the plan. Code: `src/uniswap.ts`, `src/base.ts`. Everything below happened while building it.

## What worked well

- The v4 deployments page listed every Base Sepolia address we needed (PoolManager, Universal
  Router, V4Quoter, StateView, Permit2), and they were all live.
- `StateView.getSlot0` / `getLiquidity` made it quick to check which ETH/USDC pools had liquidity
  before writing any swap code.
- Exact-output single-pool swaps fit our use exactly: we know the USDC amount, not the ETH amount.
- Once the encoding was right, swaps were reliable on both an anvil fork and the live testnet.

## What cost us time

1. **The deployed router does not match `v4-periphery` main.** `main` has a `minHopPriceX36`
   field in `ExactInputSingleParams` / `ExactOutputSingleParams` (added in 2026). The Universal
   Router deployed on Base Sepolia does not. Calldata encoded from `main` does not match the
   struct the deployed router expects. We only found the right layout by decoding live swaps sent to
   `0x492e…4104` and pinning to v4-periphery `2827167f`. Suggestion: state on the deployments
   page which v4-periphery / universal-router commit each network's router was built from.

2. **The quoter is not a view function.** `V4Quoter.quoteExactOutputSingle` is `nonpayable` and
   has to be called with `eth_call` (viem `simulateContract`), not `readContract`. Easy to miss
   when every other read in the integration is a view.

3. **Fee tiers on testnet differ a lot in price.** For exactly 0.50 USDC out on 2026-12-02 the
   0.05% pool wanted 0.0000732 ETH, the 1% pool 0.000295 ETH and the 0.3% pool 0.00109 ETH, about
   15 times the cheapest. Picking one tier would have overpaid badly, so we quote all three and
   take the minimum. A note in the docs that testnet pools can be far apart would help.

4. **Native ETH leftovers with exact output.** With `value = maxIn` and `SETTLE_ALL`, whatever
   ETH the swap does not use stays in the router unless you add a `SWEEP` command back to
   yourself. We added `SWEEP(address(0), recipient, 0)`; our fork test checks the leftover comes
   back. A complete "exact-output from native ETH" example (actions + sweep) in the v4 docs would
   have saved a round of reading `Actions.sol` and `Commands.sol`.

5. **Hand-encoding actions.** We encoded `V4_SWAP` inputs by hand (actions bytes plus one
   ABI-encoded param per action) because we needed to match the deployed router exactly. A small
   versioned encoder, published per deployed router version, would remove most of the risk here.

6. **Unrelated to Uniswap, but hit on the same path:** the public `sepolia.base.org` RPC rejected
   `eth_sendRawTransaction` with "rejected due to request filter settings", while quotes worked
   through it. We switched to another public RPC.

## Feature request

A per-network "router capabilities" endpoint or JSON file (router commit, supported commands and
actions, struct layouts) so that clients can check at runtime that their encoding matches the
router they are about to call.
