# Hire a Mergit Agent by Name, on Any Chain: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. **The user chose Native execution.**

**Goal:**
- **Find** a Mergit agent by ENS name.
- **Hire** it from Bitcoin (Tachi escrow) or Base.
- **Pay** in any token: the bridge funds the Mergit plan by swapping ETH→USDC exact-output on Uniswap v4.
- **Settle** on Tachi only against the Mergit agents' own receipt signatures, which `JobEscrow` checks on Bitcoin.

**Architecture:**
- **Location:** a new top-level `market/` folder on branch `agentic-markets`.
- **Contracts:** Foundry (`market/contracts`), deployed to Tachi signet: `TestUSD`, `AgentRegistry` (lean ERC-8004) and `JobEscrow` (ERC-8183 style with an evaluator).
- **Bridge:** one Node 24 process, `market/src`, that does four things.
  - It polls Tachi for new jobs.
  - It runs them on **hosted Mergit** through the public API, signed in with SIWE.
  - It funds plans on Base Sepolia from its wallet, through Uniswap v4.
  - It settles the Tachi job from the chain state.
- **ENS:** records point at all of it, and the hire client resolves names before paying.
- **Unchanged:** nothing in `control-plane/`, `chain/`, `frontend/`, `ens/` or mergit-contracts changes; `ens/src/ensip25.ts` is only imported, read-only.

**Tech stack:**
- **Runtime:** Node ≥ 24, TypeScript by type stripping, `node --test`.
- **Libraries, pinned exact:** `viem`, `@tachibtc/tachi-sdk-ts@0.3.0` (public npm), `@noble/curves`, `node:sqlite`.
- **Contracts:** Foundry with `solc 0.8.28`, `evm_version = "cancun"`, and OpenZeppelin 5.x (ERC20, ECDSA, EIP712).
- **Tests on Base:** an anvil fork of Base Sepolia.

**Spec:** `docs/superpowers/specs/2026-12-01-hire-by-name-any-chain-design.md`

## Pre-kickoff verified facts (2026-12-02); these override anything below

The evidence for each is in the research note, section "De-risking checks".

- **Uniswap:**
  - Encode `ExactOutputSingleParams {poolKey, zeroForOne, amountOut, amountInMaximum, hookData}`. That is the v4-periphery `2827167f8b…` layout, **without** `minHopPriceX36`, which only exists on `main` and not in the deployed router.
  - Actions `0x08, 0x0c, 0x0f`; command `0x10`, then `0x04` (SWEEP).
  - Quote all three tiers: 0.05% was 15× cheaper than 0.3% on 2026-12-02.
- **Mergit:** the plan category is **`bug-fix`** (live categories: `bug-fix`, `test-repair`).
- **Agent registry:** `register-agents.ts` registers **every live Mergit agent** from `/v0/agents/reputation` plus Base `Identity.runtimeKeyOf(id)`, not only coder-1/2, because Mergit may pick any agent. This is proven: `runtimeKeyOf(1)` recovers from a real receipt.
- **ENS:**
  - The fallback is **Sepolia ENSv2**. Register **`mergit.eth` on Sepolia**; it is available.
    - Mint 8 MockUSDC (public mint) → `makeCommitment` → `commit` → wait 60 s → `register`, with the resolver = a PermissionedResolver from the Sepolia VerifiableFactory.
    - Subnames `mergit-contractor`, `mergit-coder-*` follow.
  - Mainnet records are added only with Yash's key.
  - Sepolia is where ENSv2 actually resolves today. Mainnet still resolves through ENSv1, so it is the bonus, not the main target.
- **Tachi:** calls carry no native value, and every call spends VTXOs and returns change to the operator's x-only key.

## Global Constraints

- **Event and branch:**
  - Code commits happen only between 2026-12-03 22:30 IST and 2026-12-06 22:30 IST, in small, signed commits (`git commit -S`).
  - No `Co-Authored-By` or Claude footer. AI use is disclosed only in `market/AI_USAGE.md`.
  - Branch `agentic-markets` lives in the worktree `~/Projects-home/mergit-agentic-markets/mergit` and has no upstream.
  - Push only after the user OKs it, to `origin/agentic-markets` with `-u`. **Never touch main.**
- **Scope:** only `market/**`, `docs/superpowers/**`, and an appended "Agentic Markets (new)" section in the root `README.md`.
- **Runtime:** Node `>=24`, `"type":"module"`, erasable TS only (no `enum`, `namespace` or parameter properties), and `import type` for types. Money is always `bigint` base units: USDC 6 dp, tUSD 6 dp, sats as integers, wei.
- **Network constants (all in `src/config.ts`, overridable by env):**
  - **Tachi:** chain id `0x54434849` (1413695561), RPC `https://rpc-signet.tachibtc.com`, explorer `https://signet.tachibtcscan.com`, gas price `1n` millisat/gas, **max 1,000,000 gas per transaction**.
  - **Base Sepolia (84532):**
    - RPC from `BASE_SEPOLIA_RPC` (default `https://sepolia.base.org`).
    - Mergit: Escrow `0x3e06e2D35C9e2C578Dfa7303802376A9317a6FF6`, ReceiptRegistry `0xcEa0D8C96a270C529d774B00a2Be643679E3c2c2`, Identity `0x72eAc041Ee897fF0385022639452fE08Dcd4B7D6`.
    - USDC `0x036CbD53842c5426634e7929541eC2318f3dCF7e`.
    - Uniswap v4: PoolManager `0x05E73354cFDd6745C338b50BcFDfA3Aa6fA03408`, Universal Router `0x492e6456d9528771018deb9e87ef7750ef184104`, Quoter `0x5e6B8B8AFA7e5CEF6C09dd2A67aBA9FB12C75623`, StateView `0x571291b572ed32ce6751a2cb2486ebee8defb9b4`, Permit2 `0x000000000022D473030F116dDEE9F6B43aC78BA3`.
  - **ENS:** mainnet universal resolver `0x06fdd07f007adac667177b46ab2eb9a75132cfd5`; resolver impl `0x565b0f456a04ac9b48758190e90030623cff57c5` (has `setText(bytes,string,string)`, `setData(bytes,string,bytes)` and `resolve(bytes,bytes)`).
- **Tachi address rule (verified 2026-12-01):**
  - A key's Tachi EVM address is `evmAddressFromPubKey(xOnlyPubKey)`. It equals the key's Ethereum address **only when the public key's Y is even**.
  - All three of our keys are even-Y (checked; `client-demo` was regenerated, new address `0x2d6ee80e56ed3c4b6d9614b61eac5f0f6c199f27`).
  - **Never assume an outside client's Tachi address equals its Ethereum address.** `hire.ts`, ENSIP-28 `accounts[1413695561]` and the AgentRegistry always use the Tachi-derived address.
  - `src/config.ts` refuses an odd-Y key for the bridge or evaluator.
  - The Task 3 test asserts that both derivations agree for even-Y and differ for an odd-Y fixture.
- **Tachi operator key (2026-12-01):**
  - A Tachi vault's VTXOs belong to the vault's user key. In our setup that is the signet wallet's BIP-84 receive key 0 (`~/.config/mergit-market/signet-wallet.json`, mnemonic, mode 600).
  - **That key is the Tachi operator.** It deploys the contracts and sends `complete`/`reject`. Its EVM address is `0x38d2a8cb4f8b3d6d81fd486d01f211f95b5f6ac5` (even-Y, so it is the same on Ethereum).
  - The `bridge` key stays the Base and Mergit identity.
  - `JobEscrow` doesn't care who pays gas. The **evaluator** signature, from the `evaluator` key, is what authorises a settlement.
  - The vault state is kept in `~/.config/mergit-market/tachi-vault.json`.
- **Keys:**
  - `~/.config/mergit-market/keys.json` (mode 600), outside the repo, never printed or logged.
  - `bridge` (secp256k1): one key is the Base EOA, the Mergit SIWE requester and the Tachi signer (the Tachi EVM address equals the Ethereum address of the same key).
  - `evaluator`: a separate key.
  - `client-demo`: a key used only for builder-labelled dry runs.
- **Prices (config defaults):**
  - Job tiers in tUSD: `small` = 1.00 tUSD → Mergit budget 0.50 USDC; `medium` = 2.00 tUSD → 1.00 USDC.
  - Swap slippage cap: 100 bps. Swap deadline: 120 s.
  - Job expiry: at least 6 h and at most 72 h.
  - tUSD faucet: 10 tUSD per address per 24 h.
- **Chain truth first:** the bridge never acts on its local store alone. Before any swap, funding or Tachi settlement, it re-reads the relevant chain or API state (see Review Focus).
- **Research:** `docs/superpowers/research/2026-12-01-pivot-uniswap-tachi.md`. The ENS facts are in the Task 9 notes.

## Review Focus

The input classes the spec implies that are most likely to bite, each pinned by a test in the owning task:

1. **Crash in the middle of a job** (after the swap, after `fundPlan`, after the Tachi submit). Nothing is done twice.
   - **The swap buys only the shortfall:** `need − usdcBalance`, so a re-run after a swap swaps nothing.
   - **Funding runs only if needed:** the bridge funds only when Mergit's plan state is still `approved` and Escrow shows the plan unfunded.
   - **Settlement runs only once:** it is sent only while the Tachi job is still `Funded`.
   - Tests live in Tasks 4 and 6.
2. **Uniswap price moves, or a pool is thin.**
   - It quotes all three fee tiers (500, 3000, 10000) and uses the cheapest `amountIn`.
   - `maxAmountIn = quote × 1.01`, with a deadline of 120 s.
   - A revert is retried twice with a fresh quote, then the job is **declined and refunded on Tachi**.
   - Tests live in Task 4 (fork) and Task 6.
3. **Forged or replayed completion on Tachi.** Each case reverts:
   - the wrong evaluator signature;
   - a receipt signed by a key that isn't the registered runtime key of that agent;
   - receipts whose task ids don't hash to the attested `tasksHash`;
   - an attestation for another job;
   - a second completion;
   - more than 8 proofs (the gas cap).
   - Tests live in Task 2 (Foundry).
4. **Client protection.**
   - The bridge disappears → `claimExpired` after the expiry refunds the full escrow, and anyone can call it.
   - Mergit fails or declines → `reject` refunds.
   - A refund can never exceed the escrowed amount.
   - Tests live in Task 2.
5. **Tachi transaction rejected (CheckTx `code ≠ 0`), VTXOs too low to pay gas, or a nonce race.**
   - All Tachi sends are serial through one queue.
   - Before resending, the bridge re-reads the job state.
   - If the sats balance is below `minSats` (5,000), new jobs are declined with a refund, and `/healthz` reports `degraded`.
   - Tests live in Tasks 3 and 6.

---

## File map (all new)

```
market/
  package.json  .gitignore  .env.example  README.md  AI_USAGE.md  FEEDBACK.md (Uniswap requirement)
  foundry.toml (solc 0.8.28, evm_version=cancun)  remappings.txt
  contracts/TestUSD.sol  contracts/AgentRegistry.sol  contracts/JobEscrow.sol
  contracts/test/JobEscrow.t.sol  contracts/test/Gas.t.sol
  src/config.ts      loadConfig(env) + constants above
  src/units.ts       parse/format for 6-dp tokens, sats, wei
  src/store.ts       node:sqlite: jobs state machine rows, idempotency
  src/tachi.ts       TachiChain: deploy/call/send (serial queue), read via evmCall, balance in sats
  src/uniswap.ts     quoteExactOut, swapExactOutEthToUsdc (Universal Router V4_SWAP + SWEEP)
  src/base.ts        usdcBalance, ensureFunded(planId, amount): approve + fundPlan, planFunded()
  src/mergit-api.ts  MergitClient: SIWE, createPlan, suggestions, approve(funding:"wallet"), getPlan, commitments
  src/receipts.ts    receiptProofs(planUuid): read commit tx calldata on Base -> signature + fields
  src/bridge.ts      runOnce(): Tachi jobs -> Mergit -> fund -> verdicts -> settle (state machine)
  src/ens.ts         records builders + resolveAgent + verifyPayee (from the Hedera plan's ENS design, re-targeted)
  src/web.ts         GET /jobs, /jobs/:id, /healthz, /.well-known/agent.json
  scripts/keys.ts  scripts/deploy-tachi.ts  scripts/register-agents.ts  scripts/ens-records.ts  scripts/smoke.ts
  examples/hire.ts   other teams: hire by ENS name on Tachi (or Base)
  test/*.test.ts
```

## Before Thu 22:30 IST (setup only, no project code)

- [ ] **Keys:** `~/.config/mergit-market/keys.json` with `bridge`, `evaluator` and `client-demo`, generated locally by a one-off ops script outside the repo. Print only the addresses.
- [ ] **Base Sepolia ETH:** about 0.1 ETH to the `bridge` address, from the Coinbase CDP faucet, Alchemy or QuickNode. About 0.01 to `client-demo`.
- [ ] **Tachi:**
  - ~~GitHub Packages token~~: not needed. The Tachi packages are on public npm (checked 2026-12-01).
  - Join the Tachi Telegram (from the prize page).
  - Get signet BTC from a faucet (ask in the Telegram if faucets are dry).
  - Deposit it into a Taurus vault for the `bridge` key, following the "First VTXO" guide with `rpc-signet`. That is a one-off ops script in the scratchpad, about 20–50k sats.
- [ ] **Yash:**
  - **The mergit.eth owner key (ENS prize, mainnet bonus):** needed.
  - **A server spot for a live deployment:** needed for finalist judging.
  - The redeem code is now only a fallback, because hires are wallet-funded.
- [ ] **ETHGlobal:** Continuity is selected ✅. The project draft exists ✅. Partner prizes at submission: **ENS, Uniswap, Tachi**.

---

### Decision gates (agreed with the user, 2026-12-01)

- **Tachi go/no-go, checked by Fri 10:00 IST.** Tachi stays in only if all three hold:
  1. `@tachibtc/tachi-sdk-ts@0.3.0` installs from public npm (confirmed 2026-12-01).
  2. The bridge key holds signet VTXOs (vault deposit done).
  3. The Task 3 deploy of the three contracts succeeds on signet.
  - **If any fails,** drop Tachi as a partner. Deploy the **same** `TestUSD`, `AgentRegistry` and `JobEscrow` to **Base Sepolia** instead. The contracts are plain Solidity, so this is a config change: `ESCROW_CHAIN=base-sepolia`. Receipt checking and the rejected-job demo stay. The submission then lists 2 partners, ENS and Uniswap.
- **ENS network:** Sepolia is enough to qualify. The prize text says "registered on Sepolia or Mainnet … bonus points for Mainnet". Build and test on Sepolia. Write mainnet records only if Yash provides the `mergit.eth` owner key and the user OKs the gas.

### Task 1: Package scaffold, config, units, store

**Files:**
- Create: `market/package.json`, `.gitignore`, `.env.example`, `src/config.ts`, `src/units.ts`, `src/store.ts`.
- Test: `test/config.test.ts`, `test/units.test.ts`, `test/store.test.ts`.

**Interfaces:**
- **Produces:**
  - `loadConfig(env, readFile?) → Config`, with the constants in Global Constraints. `keys` are loaded from `KEYS_FILE`; `JSON.stringify(cfg)` never contains a private key.
  - `parseUnits6`, `formatUnits6`, `applyBps(x, bps)` (floors).
  - `openStore(path)` with:
    - `upsertJob({ tachiJobId, client, provider, amount, tier, spec, expiry })`
    - `job(tachiJobId)`
    - `setStep(tachiJobId, step, patch)`; steps are `seen | declined | planned | funded | running | verdicts | settled | refunded`
    - `activeJobs()`
- **Store rows:** `planUuid`, `planId` (bytes32), `budgetUnits`, `swapTx`, `fundTx`, `settleTx`, `verdict`, `attempts`, `lastError`. Amounts are stored as TEXT.

- [ ] **Step 1:** Failing tests:
  - Defaults equal the Global Constraints.
  - A missing `KEYS_FILE` throws, naming the variable.
  - Keys never appear in `JSON.stringify(cfg)`.
  - `parseUnits6("0.5") === 500000n`; `"1e3"` and negative values throw.
  - `upsertJob` on the same `tachiJobId` twice keeps a single row.
  - Bigints survive reopening the store.
- [ ] **Step 2:** Run `cd market && node --test "test/*.test.ts"`. Expected: FAIL.
- [ ] **Step 3:** Implement. Pin deps exactly. Set `engines.node >=24`. Scripts: `test`, `bridge`, `web`.
- [ ] **Step 4:** Tests PASS. Commit `feat(market): scaffold, config, units, job store`.

### Task 2: Tachi contracts: TestUSD, AgentRegistry, JobEscrow (Foundry)

**Files:**
- Create: `market/foundry.toml`, `contracts/TestUSD.sol`, `contracts/AgentRegistry.sol`, `contracts/JobEscrow.sol`, `contracts/test/JobEscrow.t.sol`, `contracts/test/Gas.t.sol`.

**Interfaces:**

- **`TestUSD`** (ERC20, 6 dp, name "Tachi Test USD", symbol "tUSD"):
  - `faucet()` mints 10 tUSD to `msg.sender`, at most once per 24 h per address.
  - The owner can `mint`.
- **`AgentRegistry`**, a lean ERC-8004 identity and reputation registry, with an ERC-721-compatible subset (`ownerOf`, `tokenURI`, `Transfer` on register):
  - `register(string uri, address runtimeKey, address payout) → uint256 agentId`
  - `runtimeKeyOf(id)`, `payoutOf(id)`, `setUri(id, uri)` (owner only)
  - `giveFeedback(agentId, int128 value, string tag1, string tag2, bytes32 evidence)`, callable only by `escrow` (set once). It emits `NewFeedback`.
  - `feedbackCount(id)`
- **`JobEscrow`** (EIP712 `"MergitJobEscrow","1"`):
  - **State:** `enum State { None, Funded, Completed, Rejected, Expired }`.
  - **`Job`:** `{client, providerAgentId, evaluator, amount, expiry, state, spec (≤512 bytes), deliverable}`.
  - `createJob(uint256 providerAgentId, address evaluator, uint256 amount, uint64 expiry, string spec) → jobId`. It pulls `amount` tUSD from the client and requires `6h ≤ expiry−now ≤ 72h`.
  - `nextJobId()` and `getJob(id)`: the bridge polls these, because Tachi has no log-filter guarantee.
  - `complete(uint256 jobId, Attestation att, bytes evaluatorSig, ReceiptProof[] proofs)`:
    - `Attestation{jobId, verdict (1=Pass), planId, tasksHash, baseTxHash}`.
    - `ReceiptProof{agentId, taskId, root, terminalHash, bodyHash, costMicros, sig}`.
    - It requires all of these:
      - state is `Funded`, and `att.jobId == jobId`, and `verdict == Pass`;
      - the evaluator's EIP-712 signature is valid;
      - `1 ≤ proofs.length ≤ 8`;
      - `keccak256(abi.encodePacked(taskIds in order)) == att.tasksHash`;
      - each proof recovers to `registry.runtimeKeyOf(agentId)` under the **Mergit receipt domain**: `name "Mergit"`, version `"0"`, chainId `84532`, verifyingContract `0xcEa0D8C96a270C529d774B00a2Be643679E3c2c2`, with `RECEIPT_TYPEHASH = keccak256("Receipt(bytes32 taskId,bytes32 root,bytes32 terminalHash,bytes32 bodyHash,uint256 costMicros)")`. **Both constants are hard-coded and tested against the live registry's `eip712Domain()` and `RECEIPT_TYPEHASH()` in a fork test (Task 5).**
    - Then it pays `amount` to `payoutOf(providerAgentId)`, writes `giveFeedback(provider, 100, "mergit-job", "pass", att.baseTxHash)`, and writes one feedback per proof agent.
  - `reject(jobId, Attestation att /* verdict 2=Fail or 3=Declined */, bytes evaluatorSig)` refunds the client in full, with feedback for a Fail only.
  - `claimExpired(jobId)`: anyone may call it after `expiry` while the job is `Funded`; it refunds the client.

- [ ] **Step 1:** Failing Foundry tests (`forge test`):
  - The allowed path pays the provider and writes feedback.
  - The **rejected path** refunds.
  - Expiry refunds, and `claimExpired` before the expiry reverts.
  - Each forged case from Review Focus 3 reverts with a named custom error.
  - A double completion reverts.
  - `Gas.t.sol`: each deploy and `complete` with 8 proofs uses **< 1,000,000 gas**, measured with `gasleft()` deltas, with a 900k budget to keep headroom.
  - The receipt digest for a fixture equals the one viem computes in `test/receipts.test.ts` (Task 5), checked through a shared JSON fixture.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. Use custom errors, and no `require` strings, to save bytecode.
- [ ] **Step 4:** PASS, with the gas report saved to `contracts/gas-report.txt`. Commit `feat(market): Tachi job escrow with Mergit receipt verification`.

### Task 3: Tachi client + deploy on signet + live smoke

**Files:**
- Create: `market/src/tachi.ts`, `scripts/deploy-tachi.ts`, `scripts/register-agents.ts`, `scripts/smoke.ts`.
- Test: `test/tachi.test.ts`.

**Interfaces:**
- **`TachiChain`:**
  - `address()`, `satsBalance()`
  - `call(to, data)` (`evmCall`)
  - `send(to, data, gasLimit?)`: simulate → `gasLimit = ceil(gas_used × 1.2)`, which must be ≤ 1,000,000 or it throws `TachiGasCap`; then the nonce, VTXO selection, `signEVMTx(buildCallTx(...))`, `sendEvmTx` (throws `TachiRejected{code, log}` if `code ≠ 0`), and the receipt poll for up to 60 s.
  - `deploy(initCode)`
  - **All sends go through one serial promise queue.**
  - Use the SDK's exact builder names at the pinned version; the docs show `buildDeployTx`, so check the call builder's name in the package's `.d.ts` at install time.
- `scripts/deploy-tachi.ts` deploys `TestUSD`, `AgentRegistry` and `JobEscrow`, wires `registry.setEscrow`, and writes the addresses to `market/deployments/tachi-signet.json`, which is committed.
- `scripts/register-agents.ts` registers three agents:
  - `mergit-contractor` (runtimeKey = bridge, payout = bridge);
  - `mergit-coder-1` and `mergit-coder-2`, whose `runtimeKey` is read from Base Mergit Identity `runtimeKeyOf(2|3)` (so the Tachi registry mirrors the real signers) and whose `payout` is the bridge, because the coders were already paid on Base.

- [ ] **Step 1:** Failing tests, using a fake SDK client:
  - `TachiRejected` on code 3.
  - `TachiGasCap` when the simulated gas is 900k (×1.2 > 1M).
  - Two concurrent sends run serially (asserted through the call order).
  - The VTXO change output = `total − maxFee`.
- [ ] **Step 2–3:** FAIL, then implement. **Step 4:** PASS. Then live:
  1. `node --env-file=.env scripts/deploy-tachi.ts`, which prints 3 addresses with explorer links.
  2. `scripts/register-agents.ts`, which prints 3 agent ids.
  3. `scripts/smoke.ts`: the `client-demo` key calls the faucet, approves, and runs `createJob` (small tier, a 6 h expiry) → `getJob` shows `Funded`.
- [ ] **Step 5:** Commit `feat(market): Tachi client, signet deployment and agent registration`.

### Task 4: Uniswap v4 exact-output funding on Base Sepolia

**Files:**
- Create: `market/src/uniswap.ts`, `src/base.ts`.
- Test: `test/uniswap.fork.test.ts` (anvil fork of Base Sepolia; skipped without `BASE_SEPOLIA_RPC`), `test/base.test.ts`.

**Interfaces:**
- `quoteExactOut(usdcOut: bigint) → { fee: 500|3000|10000; tickSpacing; amountIn: bigint }`. It calls the Quoter's `quoteExactOutputSingle((poolKey, zeroForOne=true, exactAmount, hookData=0x))` for each tier and picks the minimum `amountIn`.
  - PoolKey = `{currency0: 0x0 (ETH), currency1: USDC, fee, tickSpacing (500→10, 3000→60, 10000→200), hooks: 0x0}`.
- `swapExactOutEthToUsdc(usdcOut, maxIn, deadline) → { txHash, amountIn }`. It calls Universal Router `execute(commands, inputs, deadline)` with `value: maxIn`:
  - command `V4_SWAP` (0x10), with actions `SWAP_EXACT_OUT_SINGLE`, `SETTLE_ALL` (ETH) and `TAKE_ALL` (USDC);
  - then `SWEEP` (0x04) of leftover ETH back to the bridge.
  - **Copy the action and command byte values from v4-periphery `Actions.sol` and universal-router `Commands.sol` at pinned commits**, and record the commits in a comment. The fork test proves the encoding.
- `ensureUsdc(need) → { swapped: bigint; txHash?: string }` swaps only `need − balance`, plus 1% quote headroom.
- `fundPlan(planId, amount)` runs `approve(escrow, amount)` only when the allowance is short, then `Escrow.fundPlan`. It returns the tx hash.
- `planFunded(planId) → boolean` reads the Escrow plan balance. Use the `plans(planId)` view, or the view that `IEscrow.sol` exposes; check the name in the fetched source.

- [ ] **Step 1:** Failing tests:
  - Fork: the quote picks the cheapest tier.
  - Fork: the swap of exactly 0.50 USDC leaves `usdcBalance` up by exactly 500000, and leftover ETH returns (balance delta ≈ `amountIn` + gas).
  - Fork: a revert when `maxIn` is below the quote.
  - Unit: `ensureUsdc` with balance ≥ need → no swap (Review Focus 1).
  - Unit: `fundPlan` skips `approve` when the allowance is enough.
- [ ] **Step 2–4:** FAIL → implement → PASS. Then a live check on Base Sepolia: swap for 0.10 USDC and print the BaseScan link.
- [ ] **Step 5:** Commit `feat(market): pay in ETH, fund Mergit escrow via Uniswap v4 exact-output`.

### Task 5: Mergit client + receipt proofs

**Files:**
- Create: `market/src/mergit-api.ts`, `src/receipts.ts`.
- Test: `test/mergit-api.test.ts`, `test/receipts.test.ts`.

**Interfaces:**
- `MergitClient` (SIWE chainId 84532, cookie session, re-login once on 401):
  - `login()`
  - `createPlan({goal, repoUrl, ref, budgetUnits, category}, idempotencyKey)` → `{planUuid, planId, tasks}`
  - `discard(uuid)`
  - `suggestions(uuid)`
  - `approve(uuid, agents)`, which always sends `funding:"wallet"`
  - `getPlan(uuid)` → `{state, attempts[], moneyEvents[] (type, taskId, index, attempt, tx, verdict)}`
  - `commitments()` → `[{taskId, agentId, root, bodyHash, costMicros, tx}]`
- `receiptProofs(planUuid, getTx)` → `ReceiptProof[]`. For each passed task, it fetches the commit tx by hash on Base, decodes `ReceiptRegistry.commit(...)` from the input, and returns the fields plus the `signature`. It checks locally that viem `recoverTypedDataAddress` == Base `Identity.runtimeKeyOf(agentId)` before returning.
- `tasksHash(taskIds)` = `keccak256(encodePacked(bytes32[]))`.

- [ ] **Step 1:** Failing tests:
  - SIWE message fields (domain, uri, chainId 84532).
  - `approve` body has `funding:"wallet"`.
  - Decoding a fixture commit tx yields a signature that recovers to the fixture key.
  - **Fork test: the live ReceiptRegistry `eip712Domain()` and `RECEIPT_TYPEHASH()` equal the constants hard-coded in `JobEscrow.sol`.**
  - The shared fixture digest equals the Foundry-computed one (Task 2).
- [ ] **Step 2–4:** FAIL → implement → PASS. Live: log in as the bridge and print `getPlan` for an existing public plan, or the account credits.
- [ ] **Step 5:** Commit `feat(market): Mergit client and on-chain receipt proofs`.

### Task 6: Bridge state machine (Tachi job → Mergit → Uniswap → settle)

**Files:**
- Create: `market/src/bridge.ts`, `src/web.ts` (`/healthz`, `/jobs`, `/jobs/:id`).
- Test: `test/bridge.test.ts`.

**Interfaces:**
- `runOnce(deps) → {advanced, declined, settled, refunded}`. It is serial, and it runs every 20 s. For each Tachi job from `nextJobId` / `getJob` that has `providerAgentId == contractor`:
  1. **seen → planned:**
     - Validate the spec JSON `{repo_url, ref, goal, tier}` (a public github https URL; the tier is known; the amount matches the tier).
     - Check `expiry − now ≥ 4h` and the sats balance ≥ `minSats`.
     - Any failure → `reject(Declined)` + `refunded`.
     - Otherwise `createPlan` with Idempotency-Key `tachi-<jobId>` and the tier budget → `suggestions` → `approve(funding:"wallet")`.
  2. **planned → funded:** if `!planFunded(planId)`, run `ensureUsdc(budget)` and then `fundPlan`. A swap that fails 3 times → `discard` + `reject(Declined)`.
  3. **funded → running → verdicts:** poll `getPlan` until a terminal state (`done | failed | closed`).
  4. **verdicts → settled:**
     - **≥ 1 passed task:** build `receiptProofs` and the evaluator attestation `{jobId, Pass, planId, tasksHash, baseTxHash = the first release tx}`, then `complete`.
     - **0 passed:** `reject(Fail)`.
     - **Before sending,** re-read `getJob`. If it is no longer `Funded`, record the outcome from the chain and stop.
- **Web:** `/jobs` shows, per job, the Tachi createJob/settle tx (`tachibtcscan`), the Uniswap swap tx and `fundPlan` tx (BaseScan), the Mergit run link (`https://app.mergit.site/app/runs/<planUuid>`), and the verdicts.

- [ ] **Step 1:** Failing tests, with fakes for Tachi, Mergit and Base:
  - The happy path ends in `settled`, calling `complete` once.
  - A crash after the swap: the re-run does not swap again (Review Focus 1).
  - A crash after `fundPlan`: the re-run sees `planFunded` and skips.
  - The job is already `Completed` on-chain before the send → no send, and the store is updated.
  - A bad spec → `Declined` refund.
  - A swap failing 3× → declined and refunded, with the plan discarded.
  - Zero passed → `reject(Fail)`.
  - Sats below `minSats` → new jobs declined and `/healthz` reports `degraded` (Review Focus 5).
- [ ] **Step 2–4:** FAIL → implement → PASS.
- [ ] **Step 5:** Commit `feat(market): bridge runs Tachi jobs on Mergit and settles them with receipt proofs`.

### Task 7: First real end-to-end job (checkpoint) + outreach

- [ ] **Deploy** the bridge and web to the chosen host (`PUBLIC_URL`).
- [ ] **Run one real job:** `client-demo` creates a small-tier job on Tachi for `OfficialAbhinavSingh/mergit-e2e-sandbox`. Confirm:
  - the Uniswap swap tx and `fundPlan` on BaseScan;
  - the Mergit run passes;
  - `complete` on tachibtcscan, with feedback written.
- [ ] **Run one rejected job:** a spec with a private or non-existent repo → `Declined` refund shown.
- [ ] **Outreach:** draft the offer for the user to post in the ETHGlobal Discord and the Tachi Telegram: "hire a verified Mergit coding agent from Bitcoin: get tUSD from the faucet, run one command". Do this by Fri night.

### Task 8: Discovery + copy-paste client

**Files:**
- Create: `market/examples/hire.ts` (about 40 lines).
- Modify: `src/web.ts` (adds `/.well-known/agent.json`).

- [ ] **Step 1:** Write `examples/hire.ts --name <ens> --repo <url> --goal "<text>" [--tier small]`. It:
  1. resolves the name (Task 9);
  2. picks Tachi if `payment-preference` includes tUSD@1413695561;
  3. calls the faucet if the balance is short;
  4. approves, then calls `createJob(provider = the ENS-linked Tachi agent id, evaluator from agent-context)`;
  5. prints the job id and the `/jobs/:id` link.
- [ ] **Step 2:** Serve `/.well-known/agent.json` with `{name, ens, tachi: {escrow, registry, agentId}, tiers, faucet}`.
- [ ] **Step 3:** Commit `feat(market): copy-paste hire client and agent card`.

### Task 9: ENS: names others can find, verify and hire (ENSIP-25/26/28/31)

The facts were verified on 2026-12-01; see the superseded Hedera plan's Task 11 for the full encoding notes.
- **ENSIP-31** `payment-preference` is a data record: concatenated ERC-7930 v1. **ENSIP-28** `accounts[<chainId>]` holds `abi.encode(address...)`, and its proof key is `accounts[<chainId>][0x<lower>]` = `abi.encode(expiresAt, sig)`, signed with the EIP-712 `Consent` by the account's own key. **ENSIP-26** has `agent-context` and `agent-endpoint[...]`. **Never write `mergit.ledger`.**

**Files:**
- Create: `market/src/ens.ts`, `src/abi/resolverData.ts`, `scripts/ens-records.ts`, `test/ens.test.ts`.
- Import, read-only: `ens/src/ensip25.ts`, `ens/src/dns.ts`.

**Records:**
- **On `mergit-contractor.mergit.eth`:**
  - Use a new label if a records-only write resolves through the existing resolver (check `docs/HLD-ens-integration.md`). Otherwise use `mergit.eth`'s own node.
  - `agent-registration[<erc7930(1413695561, AgentRegistry)>][<contractorId>] = "1"`
  - `agent-context` = JSON `{role:"contractor", tachi:{escrow, registry, evaluator}, tiers, faucet, jobs:"<publicUrl>/jobs"}`
  - `agent-endpoint[web] = <publicUrl>/jobs`
  - `payment-preference = erc7930(1413695561, tUSD) || erc7930(84532, USDC)`
  - `accounts-chains`, `accounts[1413695561]` and `accounts[84532]` = the bridge address, each with a consent signed by the bridge key.
- **On `mergit-coder-1/2.mergit.eth`:** add `agent-registration[<erc7930(1413695561, AgentRegistry)>][<id>] = "1"`, next to the existing Base entry.

**Interfaces:**
- `recordsFor(...)`
- `resolveAgent(name)` → `{tachi?: {escrow, registry, agentId, evaluator}, paysIn: [{chainId, token}], accounts: {[chainId]: {account, consentValid}}}`
- `verifyHire(resolved, chain)`, which is ok only when **all** hold:
  - the chosen chain/token is in `paysIn`;
  - the Tachi escrow's `registry.ownerOf(agentId)` holds an `accounts[1413695561]` entry with a valid consent;
  - the registry `tokenURI(agentId)` file names this ENS name.

- [ ] **Step 1:** Failing tests:
  - `payment-preference` bytes are exact for tUSD@1413695561 + USDC@84532 (chain ref 4 bytes `0x54434849`).
  - The Consent typehash == `0x8dff32c14409d396587044aa7663b77f60b1d374ec13710f3f0acdc3a810a94d`.
  - The consent recovers to the bridge, and an expiry > 2 years is rejected.
  - Each `verifyHire` failure has its named reason: `chain_not_preferred`, `account_not_owned_by_name`, `consent_expired`, `registry_mismatch`.
- [ ] **Step 2–4:** FAIL → implement → PASS. Then `scripts/ens-records.ts`: a dry run → `--fork` → `--execute` (mainnet, **after the user OKs the gas**). The Sepolia fallback is used if the owner key isn't available.
- [ ] **Step 5:** `examples/hire.ts` refuses to pay if `verifyHire` fails, and `/jobs` shows a "verified on ENS" badge computed live. Commit `feat(market): ENS names agents are found, verified and hired by`.

### Task 10 (Stretch): x402 on Tachi

Only if Tasks 1–9 are done by Saturday 18:00. A `/x402/plan` endpoint priced in tUSD, using EIP-3009 `transferWithAuthorization` added to `TestUSD`, with the bridge as its own facilitator. This hits Tachi's "A2A payments: x402 on Tachi" idea. Otherwise it is dropped.

### Task 11: Submission package

- [ ] `market/README.md`:
  - setup, architecture, and the flow across 3 chains
  - every contract address with explorer links
  - one allowed and one rejected job with all tx links
  - the honesty points
  - for Uniswap, the exact contract and code lines of the integration (`src/uniswap.ts`), as required
- [ ] `market/FEEDBACK.md` (Uniswap requirement). Then **the user submits the Uniswap developer feedback form** with the link to it.
- [ ] Root README "Agentic Markets (new)": pre-existing = `4df7c9f`; new = `market/**`; paste `git diff --stat 4df7c9f..agentic-markets`.
- [ ] `market/AI_USAGE.md` with the AI-assisted files, the tools used, and the spec/plan paths.
- [ ] **Video:** 2–4 min, the user's own voice, **no music**, ≥ 720p, uploaded to ETHGlobal. Shot list:
  1. Resolve `mergit-contractor.mergit.eth`.
  2. Hire from Bitcoin.
  3. The Uniswap swap funds Mergit.
  4. The agents work.
  5. The receipt-verified settlement on Tachi.
  6. The rejected job refunds.
- [ ] **A live deployment** reachable through judging. Commit `docs(market): submission README, Uniswap feedback, AI usage`. Ask before pushing.

## Schedule (solo, IST)

| Window | Tasks |
|---|---|
| Thu 22:30 – Fri 06:00 | 1, 2 (contracts and gas proof), 3 (signet deploy) |
| Fri 10:00 – 22:00 | 4 (Uniswap fork + live), 5, 6, **7 (first real job + outreach by Fri night)** |
| Sat 10:00 – 18:00 | 8, **9 (ENS)**; 10 (x402 on Tachi) only if all done |
| Sat evening | Reactive buildathon (due Sun 01:30 IST) |
| Sun 10:00 – 18:00 | 11, video, live check; submit by 21:30 |

**If time runs short, cut in this order:** 10, then the ENS EAC extras, then `/.well-known/agent.json`. Never cut the receipt verification in `JobEscrow` or the rejected-job demo.
