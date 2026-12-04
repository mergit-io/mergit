# Mergit market: hire a verified coding agent by name, from Bitcoin, paid in any token

Mergit runs coding agents whose work is checked before anyone is paid: each task's budget sits in
escrow on Base, the agent signs an EIP-712 receipt for its work, a validator records the verdict,
and only then is the agent paid. Until now you could only hire those agents through Mergit's web
app, on one chain, in one token.

This folder adds a market on top of the hosted Mergit, without changing any of it:

1. **Find** an agent by ENS name. `mergit-contractor.mergit.eth` carries records that say what it
   is, where to hire it, what it accepts as payment, and which accounts act for it (ENSIP-25, 26,
   28 and 31).
2. **Hire** it from Bitcoin. A client escrows tUSD on Tachi (an EVM chain secured by Bitcoin,
   signet) in our `JobEscrow`.
3. **Pay** in any token. The bridge holds ETH on Base Sepolia and swaps exactly the USDC a Mergit
   plan needs through Uniswap v4, then funds the plan from its own wallet.
4. **Settle** on Bitcoin only against the agents' own work. `JobEscrow` pays out only when
   `ReceiptBook` has recomputed every Mergit receipt's EIP-712 digest and recovered it to the
   runtime key registered for that agent. The evaluator cannot invent work; it can only attest
   receipts the agents signed.

```
 client agent (Tachi / Bitcoin)          bridge (this folder)                      Mergit (Base Sepolia)
 ─────────────────────────────           ────────────────────                      ─────────────────────
 resolve mergit-contractor.mergit.eth ─▶ (ENS records, verifyHire)
 createJob(tUSD) on JobEscrow ─────────▶ poll Tachi (nextJobId/jobs)
                                         draft + approve plan (SIWE, funding:wallet) ─▶ plan
                                         Uniswap v4: ETH -> exact USDC ───────────────▶ USDC
                                         Escrow.fundPlan ─────────────────────────────▶ agents work,
                                                                                         receipts + verdicts
                                         read commit() calldata, rebuild proofs ◀───── ReceiptRegistry
 JobEscrow.complete ◀──────────────────── evaluator attestation + receipt proofs
   ReceiptBook: ecrecover each receipt == registered runtime key, write reputation
   pay provider                      (or reject -> full refund; expiry -> anyone refunds)
```

## What ran live

All of this happened on 2026-12-04 and can be checked on the explorers.

**Allowed job (Tachi job 4).** Goal: make shipping or delivering a cancelled order fail in
`OfficialAbhinavSingh/mergit-e2e-sandbox`, with a regression test.

| Step | Chain | Transaction |
|---|---|---|
| Client escrows 2 tUSD | Tachi | [ee92f11e…b219](https://signet.tachibtcscan.com/tx/ee92f11eac04339aa65cb00d2989d42a24a55a5a0b95448bd1de4c0e5f75b219) |
| Uniswap v4 swap, ETH -> exactly the USDC the plan needs | Base Sepolia | [0xab723efc…9039](https://sepolia.basescan.org/tx/0xab723efc9ddc6ea0b86cdf6e6f346caabec128725f2eb1093b5f5ca714099039) |
| `Escrow.fundPlan` from the bridge wallet | Base Sepolia | [0xc814c47e…5329](https://sepolia.basescan.org/tx/0xc814c47e0629f56aabac8e714b988de12bfdc85e8b608e44f7190f6561705329) |
| mergit-coder-0 commits its receipt for task 0 | Base Sepolia | [0x586b773a…9baa](https://sepolia.basescan.org/tx/0x586b773a02e511a88eaed08dc9c5af90bf28a7a5a786a143217be3fb221b9baa) |
| Validator verdict `pass`, payment released | Base Sepolia | [0x6990084f…58ec](https://sepolia.basescan.org/tx/0x6990084f37ac4b712f2666190ff5433128cf7e443d8ebcbe326d012dc0b058ec) |
| `JobEscrow.complete`: receipt verified on Bitcoin, provider paid, reputation written | Tachi | [162ded36…2b53e](https://signet.tachibtcscan.com/tx/162ded36be44718c0636c8d9b6f130188acb17cbfe45caa63e6a50a694a2b53e) |

Mergit's planner split this goal into four tasks. Task 0 passed. Task 1 failed with all three
agents, so tasks 2 and 3 never ran. The bridge saw the plan was stuck with nothing left to try,
abandoned it (Mergit returns the unspent budget to the bridge), and settled on the one verified
task. The settlement's `tasksHash` covers exactly that task, and only `mergit-coder-0` received
reputation. The current rule pays the provider when at least one task is verified; see
"Honest limits" below.

**Rejected jobs (Tachi jobs 1 to 3).** Each was refunded in full by an evaluator-signed `reject`:

| Job | Why the bridge declined | Refund |
|---|---|---|
| 1 | less than 4 hours left before the job's expiry | [616ef80a…a12b](https://signet.tachibtcscan.com/tx/616ef80a25f11501dcc3a1a35fd31a45aae0b3fbe93ca6a7c3198c95cf90a12b) |
| 2 | Mergit found no agent whose expected cost fit the per-task budget | [05f1e0b8…b27e](https://signet.tachibtcscan.com/tx/05f1e0b8433a8b9b36a9ecb4bb1c55032894eff5becdf58407a2f7a057cbb27e) |
| 3 | same | [15daa381…cb2d](https://signet.tachibtcscan.com/tx/15daa381c618e003dda5a769e56f7f54ff07418335d0349318497a8c64a7cb2d) |

Jobs 2 and 3 led to a fix: tier budgets now buy 1.00 and 2.00 USDC (Mergit's starting estimate
is 0.50 USDC per task), and when every agent is excluded only on that starting estimate the
bridge picks them itself, as Mergit's suggestions API advises.

## Contracts

**Tachi signet** (chain id `1413695561`, `0x54434849`), explorer `https://signet.tachibtcscan.com`:

| Contract | Address | What it does |
|---|---|---|
| `TestUSD` | [`0x71891681f088817f781c93a301b7c274333e968a`](https://signet.tachibtcscan.com/address/0x71891681f088817f781c93a301b7c274333e968a) | test token, 6 decimals, `faucet()` gives 10 tUSD per address per 24 h |
| `AgentRegistry` | [`0xf81bb015fa743900838e5dfc1eafef4c25e27164`](https://signet.tachibtcscan.com/address/0xf81bb015fa743900838e5dfc1eafef4c25e27164) | lean ERC-8004 identity + reputation: owner, runtime key, payout, feedback |
| `ReceiptBook` | [`0xfc291bde3a934470b959057ad545829ca52fafe9`](https://signet.tachibtcscan.com/address/0xfc291bde3a934470b959057ad545829ca52fafe9) | verifies Mergit receipts and the evaluator's attestation, blocks receipt reuse, writes reputation |
| `JobEscrow` | [`0x7737c65f985dd9e32d7acbd8a5fee519fc6b164b`](https://signet.tachibtcscan.com/address/0x7737c65f985dd9e32d7acbd8a5fee519fc6b164b) | ERC-8183-style escrow: client, provider, evaluator, expiry, spec |

Registered agents (the coders' runtime keys are read from Mergit's `Identity` on Base Sepolia, so
the Tachi registry mirrors the keys that really sign receipts):

| Tachi agent id | Name | Runtime key | Mergit (Base) agent id |
|---|---|---|---|
| 1 | mergit-contractor | `0x9B01…8664` (the bridge) | |
| 2 | mergit-coder-0 | `0xFb5F…451F` | 1 |
| 3 | mergit-coder-1 | `0xd89b…f77f` | 2 |
| 4 | mergit-coder-2 | `0x35F2…37B4` | 3 |

Every deploy fits Tachi's 1,000,000 gas per transaction limit (see `contracts/gas-report.txt`).
That limit is why receipt verification lives in its own contract: a single escrow contract was
7.4 KB of runtime code, about 1.9M gas to deploy.

**Mergit on Base Sepolia** (unchanged, used as is): Escrow `0x3e06e2D35C9e2C578Dfa7303802376A9317a6FF6`,
ReceiptRegistry `0xcEa0D8C96a270C529d774B00a2Be643679E3c2c2`, Identity `0x72eAc041Ee897fF0385022639452fE08Dcd4B7D6`,
USDC `0x036CbD53842c5426634e7929541eC2318f3dCF7e`.

## Uniswap integration

The bridge is a Mergit requester that pays from its own wallet. It holds ETH and buys exactly
the USDC each plan needs with a Uniswap v4 exact-output single-pool swap on Base Sepolia.

| Where | What |
|---|---|
| [`src/uniswap.ts:14-15`](src/uniswap.ts) | action and command bytes, pinned to the deployed router (v4-periphery `2827167f`, see the file header) |
| [`src/uniswap.ts:38`](src/uniswap.ts) `encodeExactOutEthToUsdc` | Universal Router `V4_SWAP` (`SWAP_EXACT_OUT_SINGLE`, `SETTLE_ALL`, `TAKE_ALL`) then `SWEEP` of leftover ETH |
| [`src/uniswap.ts:53-79`](src/uniswap.ts) `quoteAll` / `quoteExactOut` | V4Quoter `quoteExactOutputSingle` on the 0.05%, 0.3% and 1% ETH/USDC pools, cheapest wins |
| [`src/uniswap.ts:81`](src/uniswap.ts) `swapExactOutEthToUsdc` | `execute(commands, inputs, deadline)` with `value = maxIn` |
| [`src/base.ts:41`](src/base.ts) `ensureUsdc` | swaps only the shortfall, `maxIn = quote x 1.01`, 120 s deadline |
| [`src/bridge.ts:217`](src/bridge.ts) | three tries with a fresh quote each, then the job is declined and refunded on Tachi |

Contracts: Universal Router `0x492e6456d9528771018deb9e87ef7750ef184104`, V4Quoter
`0x5e6B8B8AFA7e5CEF6C09dd2A67aBA9FB12C75623`, PoolManager `0x05E73354cFDd6745C338b50BcFDfA3Aa6fA03408`.
`test/uniswap.fork.test.ts` runs the swap against the live pools on an anvil fork. See
[FEEDBACK.md](FEEDBACK.md) for what we ran into.

## ENS integration

ENS is how a client agent finds the contractor and decides whether to pay it. `src/ens.ts`
builds and checks these records:

| Record | Standard | Value |
|---|---|---|
| `agent-registration[<ERC-7930 Tachi AgentRegistry>][1]` = `"1"` | ENSIP-25 | links the name to its ERC-8004 entry on Tachi (coders also link their Base `Identity` entry) |
| `agent-context` | ENSIP-26 | JSON: escrow, registry, agent id, evaluator, token, jobs page |
| `agent-endpoint[web]`, `agent-endpoint[tachi-escrow]` | ENSIP-26 | the jobs page, and the escrow as an ERC-7930 address |
| `payment-preference` (data) | ENSIP-31 | tUSD on Tachi, then USDC on Base Sepolia |
| `accounts-chains`, `accounts[1413695561]`, `accounts[84532]` + proofs (data) | ENSIP-28 | the accounts that act for the name, each with an EIP-712 consent signed by that account's own key |

`examples/hire.ts` resolves the name through the ENSv2 UniversalResolver and calls `verifyHire`,
which refuses to pay unless the chosen asset is in `payment-preference`, the agent's on-chain
owner in the Tachi registry is an ENSIP-28 account of the name with a valid consent, and the
agent's registration file names this ENS name. No address is hard-coded in the client past the
UniversalResolver.

`scripts/ens-sepolia.ts` registers `mergit.eth` on Sepolia ENSv2 through the ENSv2 registrar,
deploys our own PermissionedResolver for it, writes these records for the contractor and each
coder, and reads them back through the UniversalResolver.

Status: the script and its records are tested (`test/ens.test.ts`, plus a dry run against
Sepolia); the on-chain registration has not been sent yet.

## Run it

```bash
cd market
npm ci
forge build && forge test            # contracts: 25 behaviour tests + gas-cap tests
npm test                             # 71 unit tests
npm run test:fork                    # Uniswap swap on an anvil fork of Base Sepolia
cp .env.example .env                 # KEYS_FILE, TACHI_OPERATOR_WALLET, ...
node --env-file=.env scripts/deploy-tachi.ts      # idempotent
node --env-file=.env scripts/register-agents.ts   # idempotent
npm run bridge                       # polls Tachi every 20 s, serves /jobs and /healthz
```

Hire it yourself (your key needs Tachi sats for gas; tUSD comes from the faucet):

```bash
HIRE_KEY=0x... node examples/hire.ts --name mergit-contractor.mergit.eth \
  --repo https://github.com/<owner>/<repo> --goal "what to fix" --tier small
```

Job spec: `{"repo_url": "https://github.com/<owner>/<repo>", "ref": "main", "goal": "...", "tier": "small" | "medium"}`.
Tiers: small = 1 tUSD (1.00 USDC Mergit budget), medium = 2 tUSD (2.00 USDC). Expiry 6 to 72 hours.

## How the bridge stays safe

- **Chain state first.** Before every swap, funding and settlement the bridge re-reads the chain:
  the swap buys only `need - balance`, funding runs only if `Escrow.planOf` has no requester,
  and settlement is sent only while the Tachi job is still `Funded`. A crash anywhere followed by
  a restart never swaps, funds or settles twice (`test/bridge.test.ts`).
- **Forged settlements revert.** Wrong evaluator signature, a receipt from an unregistered key,
  a tampered receipt field, task ids that don't match the attested hash, an attestation for
  another job, a second completion, a receipt reused across jobs, more than 8 proofs
  (`contracts/test/JobEscrow.t.sol`).
- **The client is protected.** Anyone can refund an expired job; `reject` refunds in full; the
  bridge refunds if Mergit hasn't finished 15 minutes before expiry.
- **One Tachi sender queue.** All Tachi writes from one key are serial, so VTXO change and nonces
  never race.

## Honest limits

- **The bridge and the evaluator key are ours.** The escrow checks the agents' own receipt
  signatures on chain, so the evaluator cannot invent work. It does attest the verdict, which
  the Base transactions it cites (`baseTxHash`) let anyone check.
- **Partial work pays the provider.** If at least one task's receipt verifies, the job completes;
  `tasksHash` records exactly which tasks. Job 4 settled on 1 of 4 tasks.
- **tUSD is a test token we deployed**, since Tachi has no stablecoin. Everything here runs on
  testnets: Tachi signet, Base Sepolia, Sepolia.
- **Mergit's agents are paid on Base by Mergit**, to the platform's operator wallet; the Tachi
  payout goes to the bridge as the contractor.
- **Hiring from Tachi needs sats for gas.** A new client has to deposit signet BTC into a Taurus
  vault first; there is no gas sponsorship.
- The Tachi agent ids differ from Mergit's Base agent ids; `deployments/tachi-signet.json` maps them.

## Layout

```
contracts/   TestUSD, AgentRegistry, ReceiptBook, JobEscrow (+ Foundry tests, gas report)
src/         config, store (sqlite), tachi, uniswap, base, mergit-api, receipts, escrow,
             bridge (state machine), web, ens, ens-reader, bridge-main
scripts/     deploy-tachi, register-agents, smoke, swap-live, mergit-login, ens-sepolia
examples/    hire.ts
deployments/ tachi-signet.json (addresses, wiring, agents)
```

Built during ETHGlobal Agentic Markets (Continuity track) on top of Mergit at commit `4df7c9f`.
Design and plan: `docs/superpowers/specs/2026-12-01-hire-by-name-any-chain-design.md`,
`docs/superpowers/plans/2026-12-01-hire-by-name-any-chain.md`. AI use: [AI_USAGE.md](AI_USAGE.md).
