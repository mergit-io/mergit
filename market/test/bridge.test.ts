import { test } from "node:test";
import assert from "node:assert/strict";
import { keccak256, concatHex } from "viem";
import { openStore } from "../src/store.ts";
import { runOnce, health } from "../src/bridge.ts";
import type { BridgeDeps, ChainJob } from "../src/bridge.ts";

const NOW = 1_800_000_000;
const T1 = ("0x" + "a1".repeat(32)) as `0x${string}`;
const T2 = ("0x" + "a2".repeat(32)) as `0x${string}`;
const PLAN_ID = ("0x" + "9f".repeat(32)) as `0x${string}`;
const goodSpec = JSON.stringify({ repo_url: "https://github.com/o/r", ref: "main", goal: "fix the test", tier: "small" });

type World = ReturnType<typeof world>;
function world(o: { spec?: string; amount?: bigint; expiry?: number; sats?: bigint; swapFails?: number; verdicts?: ("pass" | "fail")[]; planState?: string; ethWei?: bigint } = {}) {
  const calls: string[] = [];
  const job: ChainJob = { client: "0xc11e", expiry: BigInt(o.expiry ?? NOW + 6 * 3600), state: 1, evaluator: "0xe7a1", providerAgentId: 1n, amount: o.amount ?? 1_000_000n };
  const w = {
    calls,
    job,
    usdc: 0n,
    funded: false,
    swapFails: o.swapFails ?? 0,
    planState: o.planState ?? "done",
    verdicts: o.verdicts ?? ["pass", "pass"],
    planCreated: 0,
    approvedState: undefined as string | undefined,
  };
  const deps: BridgeDeps = {
    now: () => NOW,
    contractorId: 1n,
    evaluator: "0xe7a1",
    maxActiveJobs: 3,
    maxActivePerClient: 1,
    minBaseWei: 300_000_000_000_000n,
    sleep: async () => {},
    tiers: { small: { tusd: 1_000_000n, usdcBudget: 500_000n }, medium: { tusd: 2_000_000n, usdcBudget: 1_000_000n } },
    minSats: 5000n,
    minRemainingSec: 4 * 3600,
    category: "bug-fix",
    planKeyPrefix: "tachi-0xe5c",
    store: openStore(":memory:"),
    escrow: {
      nextJobId: async () => 2n,
      getJob: async () => ({ ...job }),
      specOf: async () => o.spec ?? goodSpec,
      satsBalance: async () => o.sats ?? 100_000n,
      complete: async (id, att, proofs) => {
        calls.push(`complete:${id}:${att.verdict}:${proofs.length}:${att.tasksHash}`);
        job.state = 2;
        return "0xcomplete";
      },
      reject: async (id, att) => {
        calls.push(`reject:${id}:${att.verdict}`);
        job.state = 3;
        return "0xreject";
      },
    },
    mergit: {
      createPlan: async (_p, key) => {
        calls.push(`createPlan:${key}`);
        w.planCreated++;
        return { planUuid: "u-1", planId: PLAN_ID, tasks: [{ index: 0, title: "a", budget_usdc_units: "250000" }, { index: 1, title: "b", budget_usdc_units: "250000" }], view: { state: w.planCreated > 1 ? "approved" : "draft" } as any };
      },
      suggestions: async () => ({ tasks: [{ index: 0, picks: [{ agent_id: "3", name: "c2" }, { agent_id: "2", name: "c1" }] }, { index: 1, picks: [{ agent_id: "2", name: "c1" }] }] }),
      approve: async (_u, agents) => {
        calls.push(`approve:${JSON.stringify(agents)}`);
        return { plan_id: PLAN_ID, total_budget_usdc_units: "500000" };
      },
      abandon: async () => {
        calls.push("abandon");
      },
      getPlan: async () =>
        ({
          plan_uuid: "u-1",
          plan_id: PLAN_ID,
          state: w.funded ? w.planState : (w.approvedState ?? "approved"),
          tasks: [{ index: 0 }, { index: 1 }],
          attempts: [],
          money_events: [
            { type: "verdict.recorded", task_id: T1, tx: "0xv1", payload: { verdict: w.verdicts[0] } },
            { type: "task.released", task_id: T1, tx: "0xrel1" },
            { type: "verdict.recorded", task_id: T2, tx: "0xv2", payload: { verdict: w.verdicts[1] } },
          ],
        }) as any,
    },
    base: {
      ethBalance: async () => o.ethWei ?? 1_000_000_000_000_000n,
      ensureUsdc: async (need) => {
        if (w.swapFails > 0) {
          w.swapFails--;
          calls.push("swap:revert");
          const e = new Error("Uniswap swap reverted");
          e.name = "SwapReverted";
          throw e;
        }
        const short = need > w.usdc ? need - w.usdc : 0n;
        if (short > 0n) calls.push(`swap:${short}`);
        w.usdc += short;
        return { swapped: short, txHash: short > 0n ? "0xswap" : undefined };
      },
      fundPlan: async (planId, amount) => {
        calls.push(`fundPlan:${amount}`);
        w.funded = true;
        w.usdc -= amount;
        return "0xfund";
      },
      planFunded: async () => w.funded,
    },
    proofs: async (plan) => {
      const ids = plan.money_events!.filter((e: any) => e.type === "verdict.recorded" && e.payload.verdict === "pass").map((e: any) => e.task_id);
      return ids.map((taskId: `0x${string}`) => ({ agentId: 2n, taskId, root: taskId, terminalHash: taskId, bodyHash: taskId, costMicros: 1n, sig: "0x" as `0x${string}` }));
    },
  };
  return Object.assign(w, { deps });
}

async function drive(w: World, ticks = 5) {
  for (let i = 0; i < ticks; i++) await runOnce(w.deps);
  return w.deps.store.job(1n)!;
}

test("happy path: plan, swap, fund, settle with receipt proofs; complete called once", async () => {
  const w = world();
  const j = await drive(w);
  assert.equal(j.step, "settled");
  assert.equal(j.settleTx, "0xcomplete");
  assert.equal(j.verdict, "pass: 2/2 tasks verified");
  assert.deepEqual(w.calls.filter((c) => c.startsWith("complete")), [`complete:1:1:2:${keccak256(concatHex([T1, T2]))}`]);
  // The Mergit idempotency key names this escrow: job ids restart at 1 on a redeployed escrow, and an
  // unscoped key (tachi-1) would hand back an old deployment's plan.
  assert.ok(w.calls.includes("createPlan:tachi-0xe5c-1"));
  assert.ok(w.calls.includes(`approve:${JSON.stringify({ "0": ["3", "2"], "1": ["2"] })}`));
  assert.ok(w.calls.includes("swap:500000"));
  assert.ok(w.calls.includes("fundPlan:500000"));
  assert.equal(j.swapTx, "0xswap");
  assert.equal(j.fundTx, "0xfund");
});

test("crash after the swap: re-run does not swap again", async () => {
  const w = world();
  await runOnce(w.deps); // seen -> planned
  const fund = w.deps.base.fundPlan;
  w.deps.base.fundPlan = async () => { throw new Error("crash"); };
  await runOnce(w.deps); // swaps, then funding crashes
  w.deps.base.fundPlan = fund;
  await drive(w);
  assert.equal(w.calls.filter((c) => c.startsWith("swap:5")).length, 1);
  assert.equal(w.deps.store.job(1n)!.step, "settled");
});

test("crash after fundPlan: re-run sees planFunded and skips funding", async () => {
  const w = world();
  await runOnce(w.deps);
  w.funded = true; // fundPlan landed on chain but the store never heard
  await drive(w);
  assert.equal(w.calls.filter((c) => c.startsWith("fundPlan")).length, 0);
  assert.equal(w.calls.filter((c) => c.startsWith("swap")).length, 0);
  assert.equal(w.deps.store.job(1n)!.step, "settled");
});

test("job already Completed on chain before the send: no send, store updated", async () => {
  const w = world();
  await runOnce(w.deps);
  await runOnce(w.deps);
  w.job.state = 2; // someone else settled it
  await drive(w);
  assert.equal(w.calls.filter((c) => c.startsWith("complete") || c.startsWith("reject")).length, 0);
  assert.equal(w.deps.store.job(1n)!.step, "settled");
});

test("bad spec -> Declined refund, no plan", async () => {
  for (const spec of ["not json", JSON.stringify({ repo_url: "http://evil/x", ref: "main", goal: "g", tier: "small" }), JSON.stringify({ repo_url: "https://github.com/o/r", ref: "main", goal: "g", tier: "huge" })]) {
    const w = world({ spec });
    const j = await drive(w, 2);
    assert.equal(j.step, "refunded", spec);
    assert.deepEqual(w.calls, ["reject:1:3"], spec);
    assert.ok(j.lastError, spec);
  }
});

test("amount not matching the tier, or too little time left -> Declined", async () => {
  const a = world({ amount: 999_999n });
  assert.equal((await drive(a, 2)).step, "refunded");
  const b = world({ expiry: NOW + 3 * 3600 });
  assert.equal((await drive(b, 2)).step, "refunded");
  assert.deepEqual(b.calls, ["reject:1:3"]);
});

test("swap failing 3x -> plan abandoned, Declined refund", async () => {
  const w = world({ swapFails: 3 });
  const j = await drive(w);
  assert.equal(j.step, "refunded");
  assert.equal(w.calls.filter((c) => c === "swap:revert").length, 3);
  assert.ok(w.calls.includes("abandon"));
  assert.ok(w.calls.includes("reject:1:3"));
  assert.equal(w.calls.filter((c) => c.startsWith("fundPlan")).length, 0);
});

test("swap failing twice then succeeding still settles", async () => {
  const w = world({ swapFails: 2 });
  assert.equal((await drive(w)).step, "settled");
});

test("zero passed tasks -> reject(Fail)", async () => {
  const w = world({ verdicts: ["fail", "fail"], planState: "closed" });
  const j = await drive(w);
  assert.equal(j.step, "refunded");
  assert.ok(w.calls.includes("reject:1:2"));
});

test("plan stuck (a task failed every attempt, nothing pending): abandon it; partial work is not paid -> reject(Fail)", async () => {
  const w = world({ planState: "running", verdicts: ["pass", "fail"] });
  const get = w.deps.mergit.getPlan;
  w.deps.mergit.getPlan = async (u) => ({ ...(await get(u)), stuck_indexes: [1], pending_dispatches: [] }) as any;
  w.deps.mergit.abandon = async () => {
    w.calls.push("abandon");
    w.planState = "abandoned";
  };
  const j = await drive(w, 6);
  assert.ok(w.calls.includes("abandon"));
  assert.equal(j.step, "refunded");
  assert.ok(w.calls.includes("reject:1:2"));
  assert.equal(w.calls.filter((c) => c.startsWith("complete")).length, 0);
});

test("one task passed, the other failed (plan done): the provider is not paid -> reject(Fail)", async () => {
  const w = world({ verdicts: ["pass", "fail"] });
  const j = await drive(w);
  assert.equal(j.step, "refunded");
  assert.ok(w.calls.includes("reject:1:2"));
  assert.equal(w.calls.filter((c) => c.startsWith("complete")).length, 0);
});

test("a task that failed once and then passed on retry counts as passed", async () => {
  const w = world({ verdicts: ["pass", "pass"] });
  const get = w.deps.mergit.getPlan;
  w.deps.mergit.getPlan = async (u) => {
    const p: any = await get(u);
    return { ...p, money_events: [{ type: "verdict.recorded", task_id: T2, tx: "0xv0", payload: { verdict: "fail" } }, ...p.money_events] };
  };
  const j = await drive(w);
  assert.equal(j.step, "settled");
  assert.equal(j.verdict, "pass: 2/2 tasks verified");
});

test("every task passed but a receipt cannot be proven: refund as Declined, not a partial payout", async () => {
  const w = world({ verdicts: ["pass", "pass"] });
  const all = w.deps.proofs;
  w.deps.proofs = async (plan) => (await all(plan)).slice(0, 1);
  const j = await drive(w);
  assert.equal(j.step, "refunded");
  assert.ok(w.calls.includes("reject:1:3"));
  assert.equal(w.calls.filter((c) => c.startsWith("complete")).length, 0);
});

test("plan stuck but a retry is still pending: keep waiting", async () => {
  const w = world({ planState: "running" });
  const get = w.deps.mergit.getPlan;
  w.deps.mergit.getPlan = async (u) => ({ ...(await get(u)), stuck_indexes: [1], pending_dispatches: [{ index: 1 }] }) as any;
  const j = await drive(w, 4);
  assert.equal(j.step, "running");
  assert.ok(!w.calls.includes("abandon"));
});

test("stuck on a dispatch Mergit has given up on (e.g. TooManyOpenTasks): abandon now; a task that never ran is refunded as Declined, not Fail", async () => {
  const w = world({ planState: "running" });
  const get = w.deps.mergit.getPlan;
  w.deps.mergit.getPlan = async (u) => {
    const p: any = await get(u);
    return {
      ...p,
      stuck_indexes: [1],
      pending_dispatches: [{ index: 1, attempt: 1, agent_id: "1", state: "given_up", last_error: "TX_REVERTED: TooManyOpenTasks" }],
      money_events: p.money_events.filter((e: any) => e.task_id === T1),
    };
  };
  w.deps.mergit.abandon = async () => {
    w.calls.push("abandon");
    w.planState = "abandoned";
  };
  const j = await drive(w, 6);
  assert.ok(w.calls.includes("abandon"));
  assert.equal(j.step, "refunded");
  assert.ok(w.calls.includes("reject:1:3"));
  assert.ok(!w.calls.includes("reject:1:2"));
});

test("plan still running: keep polling, no settlement", async () => {
  const w = world({ planState: "running" });
  const j = await drive(w, 4);
  assert.equal(j.step, "running");
  assert.equal(w.calls.filter((c) => c.startsWith("complete") || c.startsWith("reject")).length, 0);
});

test("sats below minSats -> new jobs declined and health degraded", async () => {
  const w = world({ sats: 4999n });
  const j = await drive(w, 2);
  assert.equal(j.step, "refunded");
  assert.deepEqual(w.calls, ["reject:1:3"]);
  assert.equal((await health(w.deps)).status, "degraded");
  assert.equal((await health(world().deps)).status, "ok");
});

test("no picks but every agent left out only on the cost prior: bridge chooses them itself (as the API advises)", async () => {
  const w = world();
  w.deps.mergit.suggestions = async () => ({
    tasks: [
      {
        index: 0,
        picks: [],
        reason: "no agent is expected to fit this budget, but that expectation is only the configured starting cost estimate, not evidence: ... Choose one yourself or raise the budget",
        ineligible: [
          { agent_id: "3", name: "c2", reason: "over budget for this task" },
          { agent_id: "1", name: "c0", reason: "over budget for this task" },
        ],
      },
      { index: 1, picks: [{ agent_id: "2", name: "c1" }] },
    ],
  } as any);
  assert.equal((await drive(w)).step, "settled");
  assert.ok(w.calls.includes(`approve:${JSON.stringify({ "0": ["3", "1"], "1": ["2"] })}`));
});

test("no picks and no agent left out only for budget (e.g. all on probation): declined, not forced", async () => {
  const w = world();
  w.deps.mergit.suggestions = async () => ({
    tasks: [{ index: 0, picks: [], reason: "no agent fits", ineligible: [{ agent_id: "3", name: "c2", reason: "on probation" }, { agent_id: "1", name: "c0", reason: "on probation" }] }],
  } as any);
  assert.equal((await drive(w, 2)).step, "refunded");
  assert.ok(w.calls.includes("reject:1:3"));
});

test("a task too small for every agent's measured cost: the bridge picks those agents itself, cheapest first, never one on probation", async () => {
  const w = world();
  w.deps.mergit.suggestions = async () => ({
    tasks: [
      {
        index: 0,
        picks: [],
        reason: "no agent is expected to fit this budget; choose one yourself or raise the budget",
        ineligible: [
          { agent_id: "3", name: "c2", reason: "over budget for this task" },
          { agent_id: "2", name: "c1", reason: "on probation" },
          { agent_id: "1", name: "c0", reason: "over budget for this task" },
        ],
      },
      { index: 1, picks: [{ agent_id: "1", name: "c0", assumed_cost_micros: 170000 }, { agent_id: "3", name: "c2", assumed_cost_micros: 250000 }] },
    ],
  } as any);
  assert.equal((await drive(w)).step, "settled");
  assert.ok(w.calls.includes(`approve:${JSON.stringify({ "0": ["1", "3"], "1": ["1", "3"] })}`));
});

test("C2: a job naming another evaluator is ignored (the bridge could never settle it)", async () => {
  const w = world();
  w.job.evaluator = "0xbad0";
  await drive(w, 2);
  assert.equal(w.deps.store.job(1n), undefined);
  assert.deepEqual(w.calls, []);
});

test("I1: receipts that cannot be proven on Tachi -> refund (Declined), not stuck until expiry", async () => {
  const w = world();
  w.deps.proofs = async () => {
    const e = new Error("Mergit agent 9 is not registered on Tachi");
    e.name = "PermanentProofError";
    throw e;
  };
  const j = await drive(w, 6);
  assert.equal(j.step, "refunded");
  assert.ok(w.calls.includes("reject:1:3"));
  assert.match(j.lastError ?? "", /not registered on Tachi/);
});

test("I1: complete reverting in simulation (e.g. ReceiptReused) -> refund", async () => {
  const w = world();
  w.deps.escrow.complete = async () => {
    const e = new Error("Tachi execution reverted: ReceiptReused(0)");
    e.name = "TachiReverted";
    throw e;
  };
  const j = await drive(w, 6);
  assert.equal(j.step, "refunded");
  assert.ok(w.calls.includes("reject:1:3"));
});

test("I1: a transient error while settling is retried, not refunded", async () => {
  const w = world();
  let n = 0;
  const real = w.deps.proofs;
  w.deps.proofs = async (p) => {
    if (n++ === 0) throw new Error("fetch failed");
    return real(p);
  };
  assert.equal((await drive(w, 6)).step, "settled");
});

test("I2: a swap error that is not a confirmed revert is not retried in the same tick", async () => {
  const w = world();
  let calls = 0;
  w.deps.base.ensureUsdc = async () => {
    calls++;
    throw new Error("timed out waiting for receipt");
  };
  await drive(w, 2);
  assert.equal(calls, 1);
  assert.equal(w.deps.store.job(1n)!.step, "planned");
  assert.ok(!w.calls.includes("reject:1:3"));
});

test("I3: a plan no longer approved is not funded; job declined", async () => {
  const w = world();
  w.approvedState = "closed";
  const j = await drive(w, 3);
  assert.equal(j.step, "refunded");
  assert.equal(w.calls.filter((c) => c.startsWith("swap") || c.startsWith("fundPlan")).length, 0);
});

test("I4: low Base ETH -> declined, and health degraded", async () => {
  const w = world({ ethWei: 1n });
  const j = await drive(w, 2);
  assert.equal(j.step, "refunded");
  assert.deepEqual(w.calls, ["reject:1:3"]);
  assert.equal((await health(w.deps)).status, "degraded");
});

test("I4: active-job caps decline the excess", async () => {
  const w = world();
  w.deps.maxActiveJobs = 0;
  assert.equal((await drive(w, 2)).step, "refunded");
  const v = world();
  v.deps.store.upsertJob({ tachiJobId: 99n, client: "0xc11e", provider: 1n, amount: 1n, tier: "small", spec: "{}", expiry: 1n });
  v.deps.store.setStep(99n, "running", {});
  assert.equal((await drive(v, 1)).step, "refunded"); // same client already has one running
});

test("M1: Mergit not finished near expiry -> abandon the plan and refund as Declined", async () => {
  const w = world({ planState: "running", expiry: NOW + 6 * 3600 });
  await drive(w, 3);
  w.deps.now = () => Number(w.job.expiry) - 60;
  const j = await drive(w, 2);
  assert.equal(j.step, "refunded");
  assert.ok(w.calls.includes("abandon"));
  assert.ok(w.calls.includes("reject:1:3"));
});

test("jobs for other providers are ignored", async () => {
  const w = world();
  w.job.providerAgentId = 2n;
  await drive(w, 2);
  assert.equal(w.deps.store.job(1n), undefined);
  assert.deepEqual(w.calls, []);
});
