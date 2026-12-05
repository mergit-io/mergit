// The bridge: turns a Tachi (Bitcoin) job for mergit-contractor into a hosted Mergit run and settles
// the Tachi job from what actually happened. One serial pass per tick:
//
//   seen ── validate spec, sats ──▶ planned (Mergit plan drafted + approved, funding: wallet)
//     │ invalid ─▶ reject(Declined) ─▶ refunded
//   planned ── Uniswap exact-output ETH→USDC (shortfall only) + Escrow.fundPlan ─▶ funded
//     │ swap fails 3x ─▶ abandon plan + reject(Declined) ─▶ refunded
//   funded/running ── poll Mergit until done | closed | abandoned ─▶ verdicts
//   verdicts ── ≥1 passed: complete(attestation, Mergit receipt proofs) ─▶ settled
//            └─ 0 passed: reject(Fail) ─▶ refunded
//
// Chain truth first: every pass re-reads the Tachi job and acts only while it is still Funded;
// funding re-reads Escrow.planOf, the swap re-reads the USDC balance. So a crash anywhere, followed
// by a re-run, never swaps, funds or settles twice.
import { keccak256, concatHex, zeroHash } from "viem";
import type { Address, Hex } from "viem";
import type { Store, JobRow, Step } from "./store.ts";
import type { MergitClient, MoneyEvent, PlanView } from "./mergit-api.ts";
import type { ReceiptProof } from "./receipts.ts";
import type { Tier } from "./config.ts";

export const JOB_STATE = ["None", "Funded", "Completed", "Rejected", "Expired"] as const;
export type ChainJob = { client: Address | string; expiry: bigint; state: number; evaluator: Address | string; providerAgentId: bigint; amount: bigint };
export type Attestation = { jobId: bigint; verdict: 1 | 2 | 3; planId: Hex; tasksHash: Hex; baseTxHash: Hex };
export const VERDICT = { Pass: 1, Fail: 2, Declined: 3 } as const;

export type EscrowPort = {
  nextJobId(): Promise<bigint>;
  getJob(id: bigint): Promise<ChainJob>;
  specOf(id: bigint): Promise<string>;
  satsBalance(): Promise<bigint>;
  complete(jobId: bigint, att: Attestation, proofs: ReceiptProof[]): Promise<string>;
  reject(jobId: bigint, att: Attestation): Promise<string>;
};
export type BridgeDeps = {
  now: () => number;
  contractorId: bigint;
  /** the only evaluator the bridge can sign for; jobs naming another are ignored */
  evaluator: string;
  maxActiveJobs: number;
  maxActivePerClient: number;
  /** decline new jobs when the bridge's Base ETH is below this (about one swap + gas) */
  minBaseWei: bigint;
  sleep: (ms: number) => Promise<void>;
  tiers: Record<string, Tier>;
  minSats: bigint;
  minRemainingSec: number;
  category: string;
  /** Mergit idempotency-key prefix, unique per escrow: job ids restart at 1 on a redeployed escrow. */
  planKeyPrefix: string;
  store: Store;
  escrow: EscrowPort;
  mergit: Pick<MergitClient, "createPlan" | "suggestions" | "approve" | "getPlan"> & { abandon(uuid: string): Promise<unknown> };
  base: {
    ethBalance(): Promise<bigint>;
    ensureUsdc(need: bigint): Promise<{ swapped: bigint; txHash?: string }>;
    fundPlan(planId: Hex, amount: bigint): Promise<string>;
    planFunded(planId: Hex): Promise<boolean>;
  };
  proofs: (plan: PlanView) => Promise<ReceiptProof[]>;
  log?: (msg: string) => void;
};

export type Spec = { repo_url: string; ref: string; goal: string; tier: string };
const REPO = /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?(\.git)?\/?$/;
const TERMINAL_PLAN = new Set(["done", "closed", "abandoned"]);
const SWAP_TRIES = 3;
const EXPIRY_GUARD_SEC = 15 * 60;

export function parseSpec(raw: string, tiers: Record<string, Tier>): Spec {
  let s: unknown;
  try {
    s = JSON.parse(raw);
  } catch {
    throw new Decline("spec is not JSON");
  }
  const o = s as Record<string, unknown>;
  if (typeof o?.repo_url !== "string" || !REPO.test(o.repo_url)) throw new Decline("repo_url must be https://github.com/<owner>/<repo>");
  if (typeof o.ref !== "string" || !/^[A-Za-z0-9._/-]{1,200}$/.test(o.ref)) throw new Decline("ref must be a branch, tag or commit");
  if (typeof o.goal !== "string" || !o.goal.trim() || o.goal.length > 2000) throw new Decline("goal must be 1-2000 characters");
  if (typeof o.tier !== "string" || !Object.hasOwn(tiers, o.tier)) throw new Decline(`tier must be one of ${Object.keys(tiers).join(", ")}`);
  return { repo_url: o.repo_url, ref: o.ref, goal: o.goal, tier: o.tier };
}

class Decline extends Error {}

const MAX_PICKS = 3;
/** When every agent was left out only as over budget on Mergit's starting cost estimate (no recorded cost yet),
 *  the API says "Choose one yourself or raise the budget" — the web app lets a person pick then too. Return those
 *  agents (in the API's order, at most 3); anything else (probation, measured costs) returns []. */
/**
 * Mergit's suggestions leave a task with no picks when every agent's expected cost is above that task's slice of
 * the budget, and advise "choose one yourself or raise the budget". The planner splits a budget unevenly (an
 * analysis task can get 0.15 USDC while the cheapest agent averages 0.17), so the bridge chooses: only agents left
 * out for budget alone (never one on probation or excluded for any other reason), cheapest first by the cost
 * Mergit itself reports for them on the plan's other tasks.
 */
function overBudgetPicks(t: { ineligible?: { agent_id: string; reason: string }[] }, cost: Map<string, number>): string[] {
  const ids = (t.ineligible ?? []).filter((a) => a.reason === "over budget for this task").map((a) => a.agent_id);
  const known = (id: string) => cost.get(id) ?? Number.POSITIVE_INFINITY;
  return ids
    .map((id, i) => ({ id, i }))
    .sort((a, b) => known(a.id) - known(b.id) || a.i - b.i)
    .slice(0, MAX_PICKS)
    .map((x) => x.id);
}
const asBytes32 = (h?: string): Hex => (h && /^0x[0-9a-fA-F]{64}$/.test(h) ? (h as Hex) : zeroHash);
export const tasksHashOf = (ids: Hex[]): Hex => keccak256(ids.length ? concatHex(ids) : "0x");

const highWater = new WeakMap<Store, bigint>();

async function scan(d: BridgeDeps) {
  const next = await d.escrow.nextJobId();
  let id = (highWater.get(d.store) ?? 0n) + 1n;
  for (; id < next; id++) {
    if (d.store.job(id)) continue;
    const j = await d.escrow.getJob(id);
    if (j.providerAgentId !== d.contractorId) continue;
    // A job naming another evaluator can only be settled by that evaluator: doing the work would be free
    // labour for whoever holds that key (they could reject it and take the refund). Leave it alone.
    if (String(j.evaluator).toLowerCase() !== d.evaluator.toLowerCase()) continue;
    let tier = "?";
    const spec = await d.escrow.specOf(id);
    try {
      tier = (JSON.parse(spec) as { tier?: string }).tier ?? "?";
    } catch {
      /* validated later */
    }
    d.store.upsertJob({ tachiJobId: id, client: String(j.client), provider: j.providerAgentId, amount: j.amount, tier: String(tier).slice(0, 32), spec, expiry: j.expiry });
  }
  highWater.set(d.store, next - 1n);
}

export async function runOnce(d: BridgeDeps) {
  const r = { advanced: 0, declined: 0, settled: 0, refunded: 0 };
  await scan(d);
  for (const row of d.store.activeJobs()) {
    try {
      const before = row.step;
      const after = await advance(d, row);
      if (after !== before) r.advanced++;
      if (after === "settled") r.settled++;
      if (after === "refunded") r.refunded++;
      if (after === "refunded" && (before === "seen" || before === "planned")) r.declined++;
    } catch (e) {
      const msg = (e as Error).message.slice(0, 500);
      d.log?.(`job ${row.tachiJobId}: ${msg}`);
      d.store.setStep(row.tachiJobId, row.step, { attempts: row.attempts + 1, lastError: msg });
    }
  }
  return r;
}

/** Record what the chain says if the job is no longer Funded. Returns the final step or undefined. */
function fromChain(d: BridgeDeps, id: bigint, cj: ChainJob): Step | undefined {
  if (cj.state === 1) return undefined;
  const step: Step = cj.state === 2 ? "settled" : "refunded";
  d.store.setStep(id, step, { verdict: JOB_STATE[cj.state] ?? String(cj.state) });
  return step;
}

async function advance(d: BridgeDeps, row: JobRow): Promise<Step> {
  const id = row.tachiJobId;
  const cj = await d.escrow.getJob(id);
  const final = fromChain(d, id, cj);
  if (final) return final;

  const send = async (kind: "complete" | "reject", att: Attestation, proofs: ReceiptProof[] = [], label?: string): Promise<Step> => {
    // re-read right before sending: settle only while the job is still Funded
    const again = fromChain(d, id, await d.escrow.getJob(id));
    if (again) return again;
    const tx = kind === "complete" ? await d.escrow.complete(id, att, proofs) : await d.escrow.reject(id, att);
    const step: Step = kind === "complete" ? "settled" : "refunded";
    d.store.setStep(id, step, { settleTx: tx, verdict: kind === "complete" ? (label ?? "pass") : att.verdict === 2 ? "fail" : "declined" });
    return step;
  };
  const decline = (reason: string, planId: Hex = zeroHash) => {
    d.log?.(`job ${id}: declined: ${reason}`);
    d.store.setStep(id, row.step, { lastError: `declined: ${reason}` });
    return send("reject", { jobId: id, verdict: VERDICT.Declined, planId, tasksHash: zeroHash, baseTxHash: zeroHash });
  };

  if (row.step === "seen") {
    let spec: Spec;
    try {
      spec = parseSpec(row.spec, d.tiers);
    } catch (e) {
      if (e instanceof Decline) return decline(e.message);
      throw e;
    }
    const tier = d.tiers[spec.tier];
    if (cj.amount !== tier.tusd) return decline(`amount ${cj.amount} does not match tier ${spec.tier} (${tier.tusd})`);
    if (Number(cj.expiry) - d.now() < d.minRemainingSec) return decline(`less than ${d.minRemainingSec / 3600}h left before expiry`);
    const sats = await d.escrow.satsBalance();
    if (sats < d.minSats) return decline(`bridge has ${sats} sats on Tachi, below ${d.minSats}`);
    const wei = await d.base.ethBalance();
    if (wei < d.minBaseWei) return decline(`bridge Base ETH ${wei} wei is below ${d.minBaseWei}`);
    const working = d.store.activeJobs().filter((j) => j.tachiJobId !== id && j.step !== "seen");
    if (working.length >= d.maxActiveJobs) return decline(`bridge is busy (${working.length} jobs in progress)`);
    if (working.filter((j) => j.client.toLowerCase() === row.client.toLowerCase()).length >= d.maxActivePerClient)
      return decline("this client already has a job in progress");

    let plan;
    try {
      plan = await d.mergit.createPlan({ goal: spec.goal, repoUrl: spec.repo_url, ref: spec.ref, budgetUnits: tier.usdcBudget, category: d.category }, `${d.planKeyPrefix}-${id}`);
    } catch (e) {
      const status = (e as { status?: number }).status;
      if (status === 422 || status === 400) return decline(`Mergit refused the plan: ${(e as Error).message.slice(0, 200)}`);
      throw e;
    }
    let total: bigint;
    if (plan.view.state === "draft") {
      const sug = await d.mergit.suggestions(plan.planUuid);
      const agents: Record<string, string[]> = {};
      const cost = new Map<string, number>();
      for (const t of sug.tasks) for (const p of t.picks) if (typeof p.assumed_cost_micros === "number") cost.set(p.agent_id, Math.min(cost.get(p.agent_id) ?? Infinity, p.assumed_cost_micros));
      for (const t of sug.tasks) {
        if (!t.picks.length) {
          const chosen = overBudgetPicks(t, cost);
          if (chosen.length) {
            d.log?.(`job ${id}: task ${t.index}: every agent is over this task's budget; choosing ${chosen.join(",")} as the API advises`);
            agents[String(t.index)] = chosen;
            continue;
          }
          await d.mergit.abandon(plan.planUuid).catch(() => undefined);
          return decline(`no Mergit agent fits task ${t.index}`, plan.planId);
        }
        agents[String(t.index)] = t.picks.map((p) => p.agent_id);
      }
      total = BigInt((await d.mergit.approve(plan.planUuid, agents)).total_budget_usdc_units);
    } else {
      total = BigInt((await d.mergit.getPlan(plan.planUuid)).total_budget_usdc_units ?? tier.usdcBudget);
    }
    d.store.setStep(id, "planned", { planUuid: plan.planUuid, planId: plan.planId, budgetUnits: total, lastError: undefined });
    return "planned";
  }

  const planId = row.planId as Hex;
  const planUuid = row.planUuid!;

  if (row.step === "planned") {
    if (!(await d.base.planFunded(planId))) {
      // Fund only a plan Mergit still holds as approved (not closed or abandoned since).
      const state = (await d.mergit.getPlan(planUuid)).state;
      if (state !== "approved") return decline(`Mergit plan is ${state}, not approved; nothing to fund`, planId);
      const need = row.budgetUnits!;
      let swap: { swapped: bigint; txHash?: string } | undefined;
      let lastErr: unknown;
      for (let i = 0; i < SWAP_TRIES && !swap; i++) {
        try {
          swap = await d.base.ensureUsdc(need); // fresh quote each try; only the shortfall
        } catch (e) {
          // Retry only a confirmed revert. Anything else (an RPC timeout while the swap may still be
          // pending) goes to the next tick, which re-reads the USDC balance first.
          if ((e as Error).name !== "SwapReverted") throw e;
          lastErr = e;
          d.log?.(`job ${id}: swap try ${i + 1} reverted: ${(e as Error).message.slice(0, 200)}`);
          if (i + 1 < SWAP_TRIES) await d.sleep(3000);
        }
      }
      if (!swap) {
        await d.mergit.abandon(planUuid).catch(() => undefined);
        return decline(`Uniswap swap failed ${SWAP_TRIES} times: ${(lastErr as Error)?.message?.slice(0, 200)}`, planId);
      }
      if (swap.txHash) d.store.setStep(id, "planned", { swapTx: swap.txHash });
      const fundTx = await d.base.fundPlan(planId, need);
      d.store.setStep(id, "funded", { fundTx, lastError: undefined });
    } else {
      d.store.setStep(id, "funded", {});
    }
    return "funded";
  }

  if (row.step === "funded" || row.step === "running") {
    const plan = await d.mergit.getPlan(planUuid);
    // A dispatch Mergit has given up on (its on-chain dispatch kept reverting, e.g. TooManyOpenTasks) will not run.
    const pending = (plan.pending_dispatches ?? []).filter((p) => (p as { state?: string }).state !== "given_up");
    if (!TERMINAL_PLAN.has(plan.state) && (plan.stuck_indexes ?? []).length > 0 && pending.length === 0) {
      // A task failed every attempt the requester allowed and nothing is queued: the plan cannot finish.
      // Abandon it (Mergit returns the unspent escrow to the bridge) and settle on what was verified.
      d.log?.(`job ${id}: Mergit plan stuck at task(s) ${plan.stuck_indexes!.join(",")}; abandoning`);
      await d.mergit.abandon(planUuid);
      return row.step;
    }
    if (!TERMINAL_PLAN.has(plan.state)) {
      if (Number(cj.expiry) - d.now() < EXPIRY_GUARD_SEC) {
        // Mergit has not finished and the job is about to expire: stop the plan (so no more of the
        // bridge's escrow is spent) and refund the client. A timeout is not the provider's verdict.
        await d.mergit.abandon(planUuid).catch(() => undefined);
        d.store.setStep(id, row.step, { lastError: "declined: Mergit did not finish before the job's expiry" });
        return send("reject", { jobId: id, verdict: VERDICT.Declined, planId, tasksHash: zeroHash, baseTxHash: zeroHash });
      }
      if (row.step !== "running" && plan.state === "running") d.store.setStep(id, "running", {});
      return plan.state === "running" ? "running" : row.step;
    }
    d.store.setStep(id, "verdicts", {});
    return settle(d, row, plan, send);
  }

  if (row.step === "verdicts") {
    return settle(d, row, await d.mergit.getPlan(planUuid), send);
  }
  return row.step;
}

async function settle(
  d: BridgeDeps,
  row: JobRow,
  plan: PlanView,
  send: (kind: "complete" | "reject", att: Attestation, proofs?: ReceiptProof[], label?: string) => Promise<Step>,
): Promise<Step> {
  const id = row.tachiJobId;
  const planId = row.planId as Hex;
  const ev = plan.money_events ?? [];
  const verdicts = ev.filter((e) => e.type === "verdict.recorded");
  const passed = verdicts.filter((e) => e.payload?.verdict === "pass");
  const refund = (reason: string) => {
    d.log?.(`job ${id}: refunding: ${reason}`);
    d.store.setStep(id, row.step, { lastError: `declined: ${reason}` });
    return send("reject", { jobId: id, verdict: VERDICT.Declined, planId, tasksHash: zeroHash, baseTxHash: zeroHash });
  };
  if (verdicts.length === 0) return refund("Mergit recorded no verdict");
  // The provider is paid only when every planned task's latest verdict is pass (a task that failed and then
  // passed on a retry counts as passed). Anything less is the provider's outcome: reject as Fail, full refund.
  const latest = new Map<string, MoneyEvent>();
  for (const e of verdicts) latest.set(e.task_id ?? String(e.index), e);
  const total = plan.tasks?.length || latest.size;
  const failed = [...latest.values()].find((e) => e.payload?.verdict !== "pass");
  if (failed) {
    d.store.setStep(id, row.step, { lastError: `not every task passed: ${[...latest.values()].filter((e) => e.payload?.verdict === "pass").length}/${total}` });
    return send("reject", { jobId: id, verdict: VERDICT.Fail, planId, tasksHash: zeroHash, baseTxHash: asBytes32(failed.tx) });
  }
  // Every verdict is a pass but some task never got one: Mergit did not run it (it gave up dispatching, or the
  // plan was stopped). That is not the provider's outcome, so the client is refunded as Declined, not Fail.
  if (latest.size < total) return refund(`Mergit ran ${latest.size} of ${total} tasks; the rest never ran`);
  if (Number((await d.escrow.getJob(id)).expiry) - d.now() < EXPIRY_GUARD_SEC) return refund("settlement did not land before the job's expiry");
  let proofs: ReceiptProof[];
  try {
    proofs = (await d.proofs(plan)).slice(0, 8);
  } catch (e) {
    if ((e as Error).name === "PermanentProofError") return refund((e as Error).message.slice(0, 200));
    throw e; // transient (RPC): retry next tick
  }
  if (proofs.length < total) return refund(`only ${proofs.length} of ${total} Mergit receipts could be proven`);
  const released = ev.find((e) => e.type === "task.released" && e.tx);
  const att: Attestation = {
    jobId: id,
    verdict: VERDICT.Pass,
    planId,
    tasksHash: tasksHashOf(proofs.map((p) => p.taskId)),
    baseTxHash: asBytes32(released?.tx ?? passed[0].tx),
  };
  try {
    return await send("complete", att, proofs, `pass: ${proofs.length}/${total} tasks verified`);
  } catch (e) {
    // The escrow simulated the settlement and refused it (e.g. ReceiptReused, BadReceiptSig): that will
    // not change by retrying, so refund the client now instead of waiting for expiry.
    if ((e as Error).name === "TachiReverted") return refund(`settlement refused on Tachi: ${(e as Error).message.slice(0, 200)}`);
    throw e;
  }
}

export async function health(d: Pick<BridgeDeps, "escrow" | "minSats" | "store" | "base" | "minBaseWei">) {
  const sats = await d.escrow.satsBalance();
  const wei = await d.base.ethBalance();
  const jobs = d.store.allJobs();
  return {
    status: sats < d.minSats || wei < d.minBaseWei ? "degraded" : "ok",
    sats: sats.toString(),
    minSats: d.minSats.toString(),
    baseEthWei: wei.toString(),
    minBaseWei: d.minBaseWei.toString(),
    jobs: jobs.length,
    active: jobs.filter((j) => !d.store.isTerminal(j.step)).length,
  };
}
