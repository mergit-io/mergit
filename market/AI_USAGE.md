# AI usage

ETHGlobal asks projects to say how AI was used. This is what happened for `market/` and the
planning documents in `docs/superpowers/`.

## Tool

Claude Code (Anthropic), run from the terminal in this repository's worktree.

## What the AI did

- **Research before building:** reading the Tachi SDK, the Uniswap v4 router and quoter, the
  ENSv2 Sepolia contracts and the ENSIP-25/26/28/31 drafts; checking live chain state (pool
  liquidity, deployed contract ABIs, a real Mergit receipt signature).
- **Planning:** drafting the design and the implementation plan, which the author reviewed and
  approved before any code was written:
  - `docs/superpowers/specs/2026-12-01-hire-by-name-any-chain-design.md`
  - `docs/superpowers/plans/2026-12-01-hire-by-name-any-chain.md`
  - `docs/superpowers/research/2026-12-01-pivot-uniswap-tachi.md`
- **Code and tests:** writing the code, tests first, in small signed commits:
  - `contracts/*.sol`, `contracts/test/*.sol`
  - `src/*.ts`, `test/*.ts`
  - `scripts/*.ts`, `examples/hire.ts`
  - `site/` (the website, built on Mergit's existing design system)
- **Docs:** first drafts of `README.md`, `FEEDBACK.md` and this file.

`src/ensip25.ts` is copied unchanged from Mergit's existing `ens/src/ensip25.ts`.

## What the author did

- Chose the event track and sponsors, and approved the design, the plan and each change of
  direction (dropping Hedera, the tier budgets, the stuck-plan rule).
- Ran the faucets and funded the testnet wallets (Base Sepolia ETH, signet BTC), and holds the
  keys. Set up the Render service's secret files, disk and build settings in the dashboard; the AI
  created the service and read its logs through Render's MCP server. Keys live outside the repository (mode 600); scripts load them at run time and only addresses are ever printed.
- Reviewed the results, the live transactions and these documents.

## How the output was checked

Every task was test-first: the test was run and seen to fail, then the code was written. The
live behaviour was then checked on the real chains: contracts deployed and wired on Tachi, a
Uniswap swap on Base Sepolia, and a full hire from Tachi through hosted Mergit and back (see
the README's "What ran live"). Bugs the live runs found (wrong signer in the swap path, budgets too
small for Mergit's cost estimate, a plan stuck after failed attempts) were each fixed with a
failing test first.
