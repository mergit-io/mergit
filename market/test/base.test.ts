import { test } from "node:test";
import assert from "node:assert/strict";
import { createBase } from "../src/base.ts";

const ME = "0x9b01b043ea172010f97663eb89191d614c148664";
const ESCROW = "0x3e06e2D35C9e2C578Dfa7303802376A9317a6FF6";
const USDC = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
const PLAN = ("0x" + "ab".repeat(32)) as `0x${string}`;

function fakes(state: { usdc: bigint; allowance: bigint; requester?: string; quote?: bigint }) {
  const writes: { functionName: string; args: unknown[] }[] = [];
  const swaps: { out: bigint; maxIn: bigint }[] = [];
  const pub = {
    async readContract({ functionName, args }: any) {
      if (functionName === "balanceOf") return state.usdc;
      if (functionName === "allowance") return state.allowance;
      if (functionName === "planOf") return [state.requester ?? "0x0000000000000000000000000000000000000000", 0, 0n, false];
      throw new Error("unexpected read " + functionName + args);
    },
    async getBalance() {
      return 123n;
    },
    async waitForTransactionReceipt() {
      return { status: "success" };
    },
  };
  const wallet = {
    async writeContract({ functionName, args }: any) {
      writes.push({ functionName, args });
      if (functionName === "approve") state.allowance = args[1];
      if (functionName === "fundPlan") state.requester = ME;
      return "0x" + "77".repeat(32);
    },
  };
  const uniswap = {
    async quoteExactOut(out: bigint) {
      return { fee: 500, tickSpacing: 10, amountIn: state.quote ?? 100_000_000_000_000n };
    },
    async swapExactOutEthToUsdc(out: bigint, maxIn: bigint) {
      swaps.push({ out, maxIn });
      state.usdc += out;
      return { txHash: "0x" + "55".repeat(32), amountIn: maxIn };
    },
  };
  const base = createBase({ public: pub as any, wallet: wallet as any, account: ME, escrow: ESCROW, usdc: USDC, uniswap, slippageBps: 100n, deadlineSec: 120 });
  return { base, writes, swaps, state };
}

test("ensureUsdc: balance >= need -> no swap", async () => {
  const f = fakes({ usdc: 600_000n, allowance: 0n });
  const r = await f.base.ensureUsdc(500_000n);
  assert.equal(r.swapped, 0n);
  assert.equal(r.txHash, undefined);
  assert.equal(f.swaps.length, 0);
});

test("ensureUsdc: swaps only the shortfall with maxIn = quote * 1.01", async () => {
  const f = fakes({ usdc: 200_000n, allowance: 0n, quote: 1_000_000n });
  const r = await f.base.ensureUsdc(500_000n);
  assert.equal(r.swapped, 300_000n);
  assert.deepEqual(f.swaps, [{ out: 300_000n, maxIn: 1_010_000n }]);
  // a re-run after the swap swaps nothing (Review Focus 1)
  const again = await f.base.ensureUsdc(500_000n);
  assert.equal(again.swapped, 0n);
  assert.equal(f.swaps.length, 1);
});

test("fundPlan skips approve when allowance is enough", async () => {
  const f = fakes({ usdc: 500_000n, allowance: 10_000_000n });
  await f.base.fundPlan(PLAN, 500_000n);
  assert.deepEqual(f.writes.map((w) => w.functionName), ["fundPlan"]);
  assert.deepEqual(f.writes[0].args, [PLAN, 500_000n]);
});

test("fundPlan approves exactly the amount when allowance is short", async () => {
  const f = fakes({ usdc: 500_000n, allowance: 1n });
  await f.base.fundPlan(PLAN, 500_000n);
  assert.deepEqual(f.writes.map((w) => w.functionName), ["approve", "fundPlan"]);
  assert.deepEqual(f.writes[0].args, [ESCROW, 500_000n]);
});

test("ethBalance reads the bridge's Base ETH", async () => {
  assert.equal(await fakes({ usdc: 0n, allowance: 0n }).base.ethBalance(), 123n);
});

test("planFunded reads Escrow.planOf requester", async () => {
  const f = fakes({ usdc: 0n, allowance: 0n });
  assert.equal(await f.base.planFunded(PLAN), false);
  f.state.requester = ME;
  assert.equal(await f.base.planFunded(PLAN), true);
});
