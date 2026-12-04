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
import type { MergitClient, PlanView } from "./mergit-api.ts";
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
  tiers: Record<string, Tier>;
  minSats: bigint;
  minRemainingSec: number;
  category: string;
  store: Store;
  escrow: EscrowPort;
  mergit: Pick<MergitClient, "createPlan" | "suggestions" | "approve" | "getPlan"> & { abandon(uuid: string): Promise<unknown> };
  base: {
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
function priorOnlyPicks(t: { reason?: string; ineligible?: { agent_id: string; reason: string }[] }): string[] {
  const ine = t.ineligible ?? [];
  if (!ine.length || !(t.reason ?? "").includes("only the configured starting cost estimate")) return [];
  if (!ine.every((a) => a.reason === "over budget for this task")) return [];
  return ine.slice(0, MAX_PICKS).map((a) => a.agent_id);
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

    let plan;
    try {
      plan = await d.mergit.createPlan({ goal: spec.goal, repoUrl: spec.repo_url, ref: spec.ref, budgetUnits: tier.usdcBudget, category: d.category }, `tachi-${id}`);
    } catch (e) {
      const status = (e as { status?: number }).status;
      if (status === 422 || status === 400) return decline(`Mergit refused the plan: ${(e as Error).message.slice(0, 200)}`);
      throw e;
    }
    let total: bigint;
    if (plan.view.state === "draft") {
      const sug = await d.mergit.suggestions(plan.planUuid);
      const agents: Record<string, string[]> = {};
      for (const t of sug.tasks) {
        if (!t.picks.length) {
          const prior = priorOnlyPicks(t);
          if (prior.length) {
            d.log?.(`job ${id}: task ${t.index}: no agent fits on Mergit's cost prior alone; choosing ${prior.join(",")} as the API advises`);
            agents[String(t.index)] = prior;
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
      const need = row.budgetUnits!;
      let swap: { swapped: bigint; txHash?: string } | undefined;
      let lastErr: unknown;
      for (let i = 0; i < SWAP_TRIES && !swap; i++) {
        try {
          swap = await d.base.ensureUsdc(need); // fresh quote each try; only the shortfall
        } catch (e) {
          lastErr = e;
          d.log?.(`job ${id}: swap try ${i + 1} failed: ${(e as Error).message.slice(0, 200)}`);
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
    if (!TERMINAL_PLAN.has(plan.state) && (plan.stuck_indexes ?? []).length > 0 && (plan.pending_dispatches ?? []).length === 0) {
      // A task failed every attempt the requester allowed and nothing is queued: the plan cannot finish.
      // Abandon it (Mergit returns the unspent escrow to the bridge) and settle on what was verified.
      d.log?.(`job ${id}: Mergit plan stuck at task(s) ${plan.stuck_indexes!.join(",")}; abandoning`);
      await d.mergit.abandon(planUuid);
      return row.step;
    }
    if (!TERMINAL_PLAN.has(plan.state)) {
      if (Number(cj.expiry) - d.now() < EXPIRY_GUARD_SEC) {
        // Mergit has not finished and the job is about to expire: refund the client now.
        return send("reject", { jobId: id, verdict: VERDICT.Fail, planId, tasksHash: zeroHash, baseTxHash: zeroHash });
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
  if (passed.length === 0) {
    return send("reject", { jobId: id, verdict: VERDICT.Fail, planId, tasksHash: zeroHash, baseTxHash: asBytes32(verdicts[0]?.tx) });
  }
  const proofs = (await d.proofs(plan)).slice(0, 8);
  const released = ev.find((e) => e.type === "task.released" && e.tx);
  const att: Attestation = {
    jobId: id,
    verdict: VERDICT.Pass,
    planId,
    tasksHash: tasksHashOf(proofs.map((p) => p.taskId)),
    baseTxHash: asBytes32(released?.tx ?? passed[0].tx),
  };
  const total = plan.tasks?.length || proofs.length;
  return send("complete", att, proofs, `pass: ${proofs.length}/${total} tasks verified`);
}

export async function health(d: Pick<BridgeDeps, "escrow" | "minSats" | "store">) {
  const sats = await d.escrow.satsBalance();
  const jobs = d.store.allJobs();
  return {
    status: sats < d.minSats ? "degraded" : "ok",
    sats: sats.toString(),
    minSats: d.minSats.toString(),
    jobs: jobs.length,
    active: jobs.filter((j) => !d.store.isTerminal(j.step)).length,
  };
}
