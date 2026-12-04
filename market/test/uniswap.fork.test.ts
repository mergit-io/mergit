// Fork test against live Uniswap v4 pools on Base Sepolia. Needs anvil and BASE_SEPOLIA_RPC.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { createPublicClient, createWalletClient, http, parseAbi } from "viem";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import { baseSepolia } from "viem/chains";
import { createUniswap } from "../src/uniswap.ts";
import { loadConfig } from "../src/config.ts";

const RPC = process.env.BASE_SEPOLIA_RPC;
const skip = !RPC && "set BASE_SEPOLIA_RPC to run the fork test";
const PORT = 18545 + Math.floor(Math.random() * 1000);
const URL_ = `http://127.0.0.1:${PORT}`;
// A random key that anvil does NOT unlock, so sends must be signed locally (as on a real RPC).
const DEV = privateKeyToAccount(generatePrivateKey());
let anvil: ChildProcess | undefined;

const cfg = loadConfig({ KEYS_FILE: "/dev/null" }, () =>
  JSON.stringify({ bridge: { privateKey: "0x" + "00".repeat(31) + "02" }, evaluator: { privateKey: "0x" + "00".repeat(31) + "02" } }),
);
const erc20 = parseAbi(["function balanceOf(address) view returns (uint256)"]);

before(async () => {
  if (skip) return;
  anvil = spawn("anvil", ["--fork-url", RPC!, "--port", String(PORT), "--silent"], { stdio: "ignore" });
  const pub = createPublicClient({ chain: baseSepolia, transport: http(URL_) });
  for (let i = 0; i < 100; i++) {
    try { await pub.getBlockNumber(); break; } catch { await new Promise((r) => setTimeout(r, 200)); }
  }
  await pub.request({ method: "anvil_setBalance" as never, params: [DEV.address, "0x56BC75E2D63100000"] as never }); // 100 ETH
});
after(() => anvil?.kill());

function clients() {
  const pub = createPublicClient({ chain: baseSepolia, transport: http(URL_) });
  const wallet = createWalletClient({ chain: baseSepolia, transport: http(URL_), account: DEV });
  return { pub, wallet, uni: createUniswap({ public: pub, wallet, account: DEV.address, cfg }) };
}

test("quote picks the cheapest of the three fee tiers", { skip }, async () => {
  const { uni } = clients();
  const all = await uni.quoteAll(500_000n);
  assert.ok(all.length >= 1);
  const best = await uni.quoteExactOut(500_000n);
  assert.equal(best.amountIn, all.reduce((m, q) => (q.amountIn < m ? q.amountIn : m), all[0].amountIn));
  assert.equal(best.tickSpacing, { 500: 10, 3000: 60, 10000: 200 }[best.fee]);
});

test("swap of exactly 0.50 USDC: USDC +500000 exactly, leftover ETH swept back", { skip }, async () => {
  const { pub, uni } = clients();
  const usdc0 = await pub.readContract({ address: cfg.base.usdc, abi: erc20, functionName: "balanceOf", args: [DEV.address] });
  const eth0 = await pub.getBalance({ address: DEV.address });
  const q = await uni.quoteExactOut(500_000n);
  const maxIn = q.amountIn * 2n; // send generously; the sweep must return the excess
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 600);
  const r = await uni.swapExactOutEthToUsdc(500_000n, maxIn, deadline, q);
  const usdc1 = await pub.readContract({ address: cfg.base.usdc, abi: erc20, functionName: "balanceOf", args: [DEV.address] });
  const eth1 = await pub.getBalance({ address: DEV.address });
  assert.equal(usdc1 - usdc0, 500_000n);
  const rc = await pub.getTransactionReceipt({ hash: r.txHash });
  const gas = rc.gasUsed * rc.effectiveGasPrice;
  const spent = eth0 - eth1 - gas;
  assert.ok(spent <= q.amountIn + q.amountIn / 100n, `spent ${spent} vs quote ${q.amountIn}: excess ETH was not swept back`);
  assert.ok(spent > 0n);
});

test("swap reverts when maxIn is below the quote", { skip }, async () => {
  const { uni } = clients();
  const q = await uni.quoteExactOut(500_000n);
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 600);
  await assert.rejects(uni.swapExactOutEthToUsdc(500_000n, q.amountIn / 2n, deadline, q), (e: Error) => e.name === "SwapReverted");
});
