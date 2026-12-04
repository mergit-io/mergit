# Pivot research: Uniswap + Tachi (+ ENS), 2026-12-01

The user dropped Hedera because the Most Profitable Agent prize is high-competition and favours real-money volume. These facts were verified before re-planning, using read-only calls and docs.

## Prizes (live page, 2026-12-01 ~21:45 IST)

- **Tachi, "Best Agentic App on Bitcoin with Tachi": $1,750** (1st $1,000, 2nd $500, 3rd $250).
  - Requirements: deploy a contract on Tachi on Bitcoin Signet and show a working end-to-end flow.
  - Its listed ideas:
    - x402 on Tachi.
    - **Discover and hire agents with ERC-8004:** register, discover, invoke, record feedback. Stretch: an ERC-8183-inspired escrow with a designated evaluator.
    - Guarded agentic DeFi, which must show an allowed and a rejected action.
- **Uniswap, "Build with Uniswap":** $3,000 open (1.5k/1k/500), plus $2,000 for **Continuity only** (1k/1k).
  - Any Uniswap integration qualifies (API, v2/v3/v4 AMM, hooks).
  - Requires `FEEDBACK.md` and the developer feedback form (https://developers.uniswap.org/hackathon-feedback).
  - The README must point to the contracts and code lines.
- **ENS, "Best Integration of AI Agents with ENSv2": $5,000** (2k/1.5k/1k/500).
  - Names must resolve on Sepolia or Mainnet (Mainnet earns bonus points), the demo must be live, and ENS use must not be cosmetic.

## Tachi (docs.tachibtc.com/evm, /vtxo-quickstart)

- **Network:**
  - An EVM with Cancun rules. Chain id `0x54434849` ("TCHI") = 1413695561.
  - RPC `https://rpc-signet.tachibtc.com`, explorer `https://signet.tachibtcscan.com`.
  - **At most 1,000,000 gas per transaction.**
- **Gas:** paid in sats from VTXOs. Each transaction pays `gasLimit × gasPrice / 1000` sats; `gasPrice` is in millisats, with a minimum of 1. Unused gas comes back as a refund VTXO.
- **Keys:** the EVM address is the standard Ethereum address of the same secp256k1 key. Transactions are signed with BIP-340 Schnorr through `@tachibtc/tachi-sdk-ts`.
- **SDK:** `buildDeployTx`, `signEVMTx`, `evmTxHash`, `maxGasFeeSats`, plus `client.evmCall`, `getEvmNonce`, `sendEvmTx` (CheckTx `code 0` = accepted), `getEvmReceipt`, `getAddressVtxos`.
- **Packages:** **Correction (2026-12-01, checked):** `@tachibtc/tachi-sdk-ts` 0.3.0, `@tachibtc/taurus-vault-core` 0.3.5 and `@tachibtc/taurus-wallet-aggregator` 0.4.5 are all on **public npm**. No GitHub Packages token is needed. SDK constants: `MAX_GAS_PER_EVM_CALL = 1000000n`, `MAX_EVM_INIT_CODE_SIZE = 49152`, `EVM_CHAIN_ID = 0x54434849n`. Exports include `buildCallTx` and `buildDeployTx`. `client.watch` filters only addresses, vaults, blocks and validators (no EVM logs), so polling `getJob`/`nextJobId` is required.
- **Solidity:** Solidity ≥ 0.8.30 defaults to Prague, which Tachi doesn't run, so set `evmVersion: cancun`.
- **Funding:** "deposit a few thousand sats" on signet. The vault flow uses `@tachibtc/taurus-vault-core` with the validators endpoint `https://rpc-signet.tachibtc.com/tachi_validators`.
- **Example contract:** Counter at `0x44569176fb95c275d3f7334327f12c9c795fe850`.

## Uniswap v4 on Base Sepolia (docs.uniswap.org/contracts/v4/deployments)

- **Contracts:**
  - PoolManager `0x05E73354cFDd6745C338b50BcFDfA3Aa6fA03408`
  - Universal Router `0x492e6456d9528771018deb9e87ef7750ef184104` (2.1.2: `0x8702463e73f74d0b6765aBceb314Ef07aCb92650`)
  - PositionManager `0x4b2c77d209d3405f41a037ec6c77f7f5b8e2ca80`
  - StateView `0x571291b572ed32ce6751a2cb2486ebee8defb9b4`
  - Quoter `0x5e6B8B8AFA7e5CEF6C09dd2A67aBA9FB12C75623`
  - Permit2 `0x000000000022D473030F116dDEE9F6B43aC78BA3`
- **Liquidity:** ETH/USDC(`0x036C…CF7e`) v4 pools with no hooks, read through `StateView.getSlot0` and `getLiquidity`:
  - fee 100, tick spacing 1: liquidity 0
  - fee 500, tick spacing 10: liquidity 2.56e11
  - fee 3000, tick spacing 60: 1.84e10
  - fee 10000, tick spacing 200: 4.47e11

## Mergit on Base Sepolia (mergit-contracts `deployments/base-sepolia.json`, `src/Escrow.sol`, `src/ReceiptRegistry.sol`)

- **Addresses:**
  - Escrow `0x3e06e2D35C9e2C578Dfa7303802376A9317a6FF6`
  - ReceiptRegistry `0xcEa0D8C96a270C529d774B00a2Be643679E3c2c2`
  - Identity `0x72eAc041Ee897fF0385022639452fE08Dcd4B7D6`
  - validator `0xb41263A86d0EB428Dd1895f7110060Da7EC89F55`
  - treasury `0x0DE11aCf81C7B4aE56C4cD721d329b1E2c57d715`
- **Funding:**
  - `fundPlan(planId, amount)` credits `msg.sender` as the requester (tier Staked).
  - `fundPlanFor` is `TREASURY_ROLE` only, so it isn't open to us.
  - `fundPlanWithAuthorization` takes EIP-3009 with `nonce == keccak256(abi.encode(planId, amount))`.
- **Receipts:**
  - Signed with EIP712 `("Mergit","0")` over `Receipt(bytes32 taskId,bytes32 root,bytes32 terminalHash,bytes32 bodyHash,uint256 costMicros)`, by `identity.runtimeKeyOf(agentId)`.
  - `ReceiptCommitted` does **not** include the signature. It is only in the `commit(...)` transaction's input.
- **Verdicts:** `recordVerdict(taskId, verdict)`, by `VALIDATOR_ROLE`. Pass releases the payment; Fail and Invalid return it.
- **Trial rule:** "a plan drafted on the free trial can only be funded from credits" applies only to trial addresses, i.e. users without a wallet. A SIWE sign-in makes the wallet the requester, so wallet funding is allowed.

## Checked later on 2026-12-01

- **Which signet:** Tachi's Bitcoin backend is the **public Bitcoin signet**. `rpc-signet.tachibtc.com` `getblockchaininfo` returns chain `signet` at height 333295, which equals the mempool.space/signet tip; Mutinynet was at 3.6M. Any standard signet faucet works.
- **Node status:** `getNodeInfo` reports `tachi-signet-1`, v0.39.0, synced, with the `evm` feature active since height 1571400. `getStats` shows about 497 VTXOs and 606 transactions in total.
- **Address derivation:** `evmAddressFromPubKey(x-only)` matches the Ethereum address only for even-Y keys. One of our 3 keys was odd-Y and has been regenerated.
- **Faucet batching:** the alt signet faucet batches payments and can replace (RBF) its first broadcast. The mempool showed 5,128,159 sats for the batch, but our confirmed payment was **743,318 sats** (tx `0846a945…`, vout 45, block 333297). Check confirmed UTXOs, never the mempool sum.
- **Shared node scans:** `rpc-signet.tachibtc.com` is a shared Bitcoin node. Wallet sync (`scantxoutset`) can fail with `-8 Scan already in progress` while someone else's scan runs. That is transient, so retry with about 30 s backoff. Any bridge code that syncs a Bitcoin wallet must do the same.
- **Tachi funded (2026-12-01 ~23:50 IST):**
  - Vault `tb1ppr7t77fy54znu6vc4yf0e0lmprgz0gvr4rt58g7hn4twz2wpzslsh94arl` (exit CSV 1008 blocks).
  - L1 deposit tx `d17abd183dd9a6b710f7522b9add2cfc42ece847cf0dd60e8bc69f81924ee1fa`: 500,000 sats, fee 282.
  - DEPOSIT TachiTx accepted (tendermint `6FF9ABC9…D1EF`), giving **VTXO `28536259601247861832d99e3edaffb1676b4e175bb881f63621a0ed07a3a097` = 500,000 sats**, owned by the Tachi operator `0x38d2a8cb4f8b3d6d81fd486d01f211f95b5f6ac5`.
  - **A DEPOSIT needs `feeSats ≥ min_fee_sat` (1).** A fee of 0 is rejected with "fee below minimum"; we used 2.
  - The vault-core packages are on public npm.
  - Reserve: 243,036 sats left in the signet wallet.
- **Read path verified:** `evmCall` on Tachi's Counter `0x4456…e850` `count()` returns 1 (status 1, 23,466 gas). The EVM read path works.
- **Go/no-go (Fri 10:00):** SDK installs ✅. VTXOs held ✅. Our contract deploy ⏳ at kickoff (Task 3).

## De-risking checks (2026-12-02, read-only, before kickoff)

### 1. Uniswap v4 on Base Sepolia
- **Pinned to v4-periphery `2827167f8bff2b6e7125e9bccbf9d03149e0d262`** (2024-12, the deployed router's era).
  - `main` (`c6e4754d…`) added `minHopPriceX36` to `ExactInput/OutputSingleParams` in #516 (2026-03). **The router deployed on Base Sepolia does NOT have it.**
  - Proven by decoding live swaps sent to `0x492e…4104` today: `SWAP_EXACT_IN_SINGLE` params are 352 bytes = `{poolKey(5 words), zeroForOne, amountIn, amountOutMinimum, hookData}`, as in tx `0x47cb1a57…6e50`, a 3000/60 pool.
- **Use:** `ExactOutputSingleParams { PoolKey poolKey; bool zeroForOne; uint128 amountOut; uint128 amountInMaximum; bytes hookData; }`.
- **Byte values** (Actions.sol / Commands.sol, and seen in live traffic): `SWAP_EXACT_IN_SINGLE 0x06`, `SWAP_EXACT_OUT_SINGLE 0x08`, `SETTLE 0x0b`, `SETTLE_ALL 0x0c`, `TAKE 0x0e`, `TAKE_ALL 0x0f`; router command `V4_SWAP 0x10`, `SWEEP 0x04`. A `0x80` flag on a command means allow-revert (seen as `0x8a` = PERMIT2_PERMIT). Universal-router `main` was `3be05ae0…` on the check date.
- **Live Quoter** (`quoteExactOutputSingle(((c0,c1,fee,ts,hooks),zeroForOne,exactAmount,hookData))`) for **exactly 0.50 USDC** out, ETH→USDC:

  | Fee tier | ETH in | Gas estimate |
  |---|---|---|
  | 500 | **0.0000731561 ETH** | 36,738 |
  | 3000 | 0.0010948567 ETH (15× worse, thin pool) | 41,866 |
  | 10000 | 0.0002951526 ETH | 36,606 |

  Picking the cheapest tier is essential.

### 2. ENS on Sepolia
- **Sepolia runs the full ENSv2 stack.** Mainnet still resolves through ENSv1 until the ENSv2 launch (docs.ens.domains/learn/deployments).
- **Key Sepolia addresses:**
  - ETHRegistrar `0xf633e7fc17e2bbe0d0965d18ec1821dcb754a3d3`
  - ETHRegistry `0xd4ebcbbdf463c9c45784603db0ddd499bc44a8b4`
  - PermissionedResolverImpl `0x115eb53f0c60696633855f90b138178fb40b2b2c` (has `setText(bytes,string,string)`, `setData(bytes,string,bytes)` and `multicall`; same 15,608-byte code size as mainnet)
  - VerifiableFactory `0xda70306c98e97ece36f997a21368e53298572991`
  - UniversalResolver proxy `0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe` (V2 impl `0x24e1d8e068620b647ca097f961a61055f4f42d72`)
  - MockUSDC `0x240b0316df57887dbbe58b586508b19e633a14aa` (6 dp, **public `mint(address,uint256)`**, checked by simulation)
- **`mergit.eth` is AVAILABLE on Sepolia** (`isAvailable("mergit") == true`).
  - Price for 1 year: `getRegisterPrice("mergit", 31536000, MockUSDC)` = 8.000021 USDC base + 0 premium.
  - Flow: `makeCommitment(label, owner, secret, subregistry, resolver, duration, referrer)` → `commit` → wait ≥ 60 s (`MIN_COMMITMENT_AGE`) → `register(label, owner, secret, subregistry, resolver, duration, paymentToken, referrer)`, after approving MockUSDC.
  - Sepolia gas price was 11 wei.
- **Prep needed:** some **Ethereum Sepolia ETH** for the bridge. It has 0 now; the Coinbase CDP faucet has "Ethereum Sepolia".

### 3. Live Mergit API
- `https://api.mergit.site`:
  - `/healthz` returns `{"ok":true}`.
  - `/v0/auth/nonce` returns a nonce.
  - `/v0/agents/reputation` works. **The categories are `bug-fix` and `test-repair`; there is no `code` category.**
- `https://gateway.mergit.site`: `/healthz` returns `ok`, and `/v0/commitments` lists `{agent_id, block, body_hash, cost_micros, root, task_id, tx}`.
- **The receipt verification is proven on live data.**
  - Commit tx `0x572e80c2…eb5d` (sent to ReceiptRegistry directly) decodes to `commit(taskId 0x537b…a645, agentId 1, root, terminalHash, bodyHash, costMicros 34544, sig)`.
  - The EIP-712 digest is built with domain separator `0x530525790ffbd93f6feb90d80e356e65fb8755dff7b1ff945165cf9c11a1f3db` (Mergit/0/84532/registry; `eip712Domain()` and `RECEIPT_TYPEHASH()` were read live).
  - It recovers `0xfb5fe5452830ac2265cfed7e966f6811752d451f`, which **equals `Identity.runtimeKeyOf(1)`**. JobEscrow's check will work with real Mergit receipts.

### 4. Tachi SDK call path
- `buildCallTx(CallTxParams)`. `CallTxParams = EVMTxCommon & { to; data }`. `EVMTxCommon = { inputs: vtxoIds[]; outputs?: {owner: xOnly32, amount}[]; pubKey: xOnly32; nonce; gasLimit; gasPrice }`.
- `signEVMTx(tx, signer)` signs over `evmSigHash`.
- `client.getEvmNonce(pubKey: string): bigint`, `client.sendEvmTx(tx)`, `client.evmCall({from?, to?, data, gas?})` (gas capped at 1,000,000).
- **There is no `value` field:** Tachi EVM calls cannot carry native coin. JobEscrow uses the tUSD ERC-20 only, which is already the design.
