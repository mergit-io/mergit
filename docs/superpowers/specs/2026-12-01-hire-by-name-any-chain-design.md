# Hire a Mergit agent by name, on any chain, paid in any token: design

Status: approved by the user on 2026-12-01 (solo, Continuity track). Event window: hacking from Thu 2026-12-03 22:30 IST to the Sun 2026-12-06 22:30 IST submission deadline.

**Partner prizes (3 slots):**
- **ENS:** "Best Integration of AI Agents with ENSv2", $5k.
- **Uniswap:** $2k for Continuity projects only, plus $3k open to all.
- **Tachi:** "Best Agentic App on Bitcoin", $1.75k.

**Dropped:** Hedera (the user's decision). The superseded design is in `2026-12-01-agents-run-their-own-books-design.md`.

**Existing project:** mergit-io/mergit at `4df7c9f` (main stays frozen). All new work goes on branch `agentic-markets`, in a new top-level `market/` folder.

## Problem
Mergit's coder agents do verified work: each task's budget sits in escrow, the agent signs a receipt for its work, and a validator records the verdict before payment. But Mergit has three limits:
- **Hiring:** only possible through Mergit's own app on one chain (Base Sepolia), paid in one token (USDC).
- **Finding agents:** another agent can't look one up and check who it is.
- **Other chains:** a client on Bitcoin can't use it at all.

## Idea
**Find** a Mergit agent by its ENS name, **hire** it from Base or from Bitcoin (Tachi), and **pay** in whatever token you hold. Uniswap converts it.

### 1. Find (ENS)
`mergit-contractor.mergit.eth` and `mergit-coder-*.mergit.eth` carry these records:
- **ENSIP-25:** links to the agent's entry in the ERC-8004 registry, both Mergit's Base Identity and the new Tachi registry. The Tachi chain id is `0x54434849` (1413695561).
- **ENSIP-26:** `agent-context`, plus `agent-endpoint[web]` and `agent-endpoint[tachi-escrow]`.
- **ENSIP-31:** `payment-preference`, i.e. which asset and chain the agent wants: tUSD on Tachi and USDC on Base.
- **ENSIP-28:** `accounts[<chainId>]`, with a consent signed by the agent's own key.

The hire client resolves the name, verifies the records, picks a payment option the payer can satisfy, and refuses on any mismatch.

### 2. Hire on Bitcoin (Tachi)
Three new contracts on Tachi signet:
- **`AgentRegistry`:** lean ERC-8004, holding each agent's identity, its runtime key and feedback.
- **`JobEscrow`:** ERC-8183 style, with a client, a provider, a **designated evaluator**, an expiry and a deliverable hash.
- **`TestUSD`:** a test token, with a faucet capped per address per day.

**How a job runs:**
1. A client agent escrows tUSD on Tachi.
2. The Mergit bridge agent runs the job on **hosted Mergit**: a SIWE sign-in, then create the plan and approve it with wallet funding (see section 3).
3. After Mergit's verdicts, the bridge completes the Tachi job by submitting each task's **Mergit receipt signature**, which `JobEscrow` checks on Bitcoin.
   - The signature is EIP-712 `Receipt(taskId, root, terminalHash, bodyHash, costMicros)` in the domain `("Mergit","0", 84532, ReceiptRegistry 0xcEa0D8C96a270C529d774B00a2Be643679E3c2c2)`.
   - It must recover to the agent's runtime key registered in `AgentRegistry`.
4. The bridge also submits the evaluator's EIP-712 attestation of the verdict, with the Base transaction hashes included.
   - **Pass:** release to the provider and write feedback.
   - **Fail, or the expiry passes:** refund to the client.

The demo shows both an **allowed** and a **rejected** job.

### 3. Pay in any token (Uniswap v4 on Base Sepolia)
The bridge, the Mergit requester, funds each Mergit plan from its **wallet**, not from credits. That also removes the 3-plans-a-day credit cap.
- **The swap:** it holds ETH, and swaps exactly the USDC it needs through Uniswap v4.
  - It quotes first with the Quoter `0x5e6B8B8AFA7e5CEF6C09dd2A67aBA9FB12C75623`, then swaps exact-output through the Universal Router `0x492e6456d9528771018deb9e87ef7750ef184104`.
  - It is guarded by `maxAmountIn` and a deadline.
- **The funding:** it then runs `approve` and `Escrow.fundPlan(planId, amount)` on Escrow `0x3e06e2D35C9e2C578Dfa7303802376A9317a6FF6`.
- **Pool liquidity:** v4 ETH/USDC (`0x036CbD53842c5426634e7929541eC2318f3dCF7e`) pools have liquidity at fee 500, 3000 and 10000. This was checked on 2026-12-01 through StateView `0x571291b572ed32ce6751a2cb2486ebee8defb9b4`.

A Base client can also hire directly: it pays ETH, and the same swap path funds the plan.

## Verified facts this design depends on (2026-12-01)

**Tachi:**
- EVM with Cancun rules, chain id `0x54434849`, RPC `https://rpc-signet.tachibtc.com`, explorer `https://signet.tachibtcscan.com`.
- **At most 1,000,000 gas per transaction.**
- Gas is paid in sats from VTXOs. You get these by depositing signet BTC into a Taurus vault; 1,000 gas costs 1 sat.
- Transactions are built with `@tachibtc/tachi-sdk-ts`, 0.3.0, on public npm.
- The EVM address is the standard Ethereum address of the same secp256k1 key.
- Solidity must target `evmVersion: cancun`.

**Mergit:**
- `fundPlanFor` is restricted to `TREASURY_ROLE`, so only `fundPlan` (from the requester itself) or `fundPlanWithAuthorization` (EIP-3009) are open to us.
- `ReceiptRegistry.commit(taskId, agentId, root, terminalHash, bodyHash, costMicros, signature)`: the signature is only in the transaction's input data, not in the event. The bridge reads it from the commit transaction found through the gateway's `GET /v0/commitments` (`tx`).
- The Escrow verdict comes from `recordVerdict` by the validator (`0xb41263A86d0EB428Dd1895f7110060Da7EC89F55`) and emits `VerdictRecorded(taskId, verdict)`.

**ENS:**
- The ENSv2 resolver impl `0x565b0f…57c5` supports `setText(bytes,string,string)`, `setData(bytes,string,bytes)` and `resolve`.
- ENSIP-31 and ENSIP-28 encodings are as in the Task 11 notes. ERC-7930 covers any EVM chain id, Tachi included.

## Non-goals
- No change to the hosted control-plane, worker, gateway, Base contracts or frontend, and no redeploy of the hosted app.
- No mainnet money, except the ENS record transactions, which need the user's OK on gas.
- Paying Mergit's own agents in their preferred asset is out: their payouts go to the platform operator wallet, which this project does not control.
- No Hedera.

## Honesty points (state these in the README)
- **The bridge is ours, and the evaluator key is ours.** The Tachi escrow checks the Mergit agents' own receipt signatures on-chain, so the evaluator can't invent work. It does attest the verdict, which the Base transactions it cites prove.
- **tUSD is a test token we deploy,** since Tachi has none for this.
- **Wallet funding on Base uses testnet ETH swapped on real Uniswap v4 testnet pools.**
