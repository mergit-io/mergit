import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export const STEPS = ["seen", "declined", "planned", "funded", "running", "verdicts", "settled", "refunded"] as const;
export type Step = (typeof STEPS)[number];
const TERMINAL: ReadonlySet<Step> = new Set(["settled", "refunded"]);

export type NewJob = { tachiJobId: bigint; client: string; provider: bigint; amount: bigint; tier: string; spec: string; expiry: bigint };
export type JobRow = NewJob & {
  step: Step;
  planUuid?: string;
  planId?: string;
  budgetUnits?: bigint;
  swapTx?: string;
  fundTx?: string;
  settleTx?: string;
  verdict?: string;
  attempts: number;
  lastError?: string;
  updatedAt: number;
};
export type Hire = { tachiJobId: bigint; createTx: string; name: string; createdAt: number };
export type Patch = Partial<Pick<JobRow, "planUuid" | "planId" | "budgetUnits" | "swapTx" | "fundTx" | "settleTx" | "verdict" | "attempts" | "lastError">>;

const BIG = new Set(["tachiJobId", "provider", "amount", "expiry", "budgetUnits"]);
const COLS = ["planUuid", "planId", "budgetUnits", "swapTx", "fundTx", "settleTx", "verdict", "attempts", "lastError"] as const;

export function openStore(path: string) {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`CREATE TABLE IF NOT EXISTS jobs (
    tachiJobId TEXT PRIMARY KEY, client TEXT NOT NULL, provider TEXT NOT NULL, amount TEXT NOT NULL,
    tier TEXT NOT NULL, spec TEXT NOT NULL, expiry TEXT NOT NULL, step TEXT NOT NULL DEFAULT 'seen',
    planUuid TEXT, planId TEXT, budgetUnits TEXT, swapTx TEXT, fundTx TEXT, settleTx TEXT, verdict TEXT,
    attempts INTEGER NOT NULL DEFAULT 0, lastError TEXT, updatedAt INTEGER NOT NULL)`);

  const decode = (r: Record<string, unknown> | undefined): JobRow | undefined => {
    if (!r) return undefined;
    const o: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(r)) {
      if (v === null) continue;
      o[k] = BIG.has(k) ? BigInt(v as string) : v;
    }
    o.attempts = Number(o.attempts ?? 0);
    o.updatedAt = Number(o.updatedAt);
    return o as JobRow;
  };

  // Jobs this bridge's own site escrowed (the Hire button). The bridge learns of every job from the chain; this
  // only remembers the createJob tx and when, so the site can show it at once and limit how often it hires.
  db.exec(`CREATE TABLE IF NOT EXISTS hires (tachiJobId TEXT PRIMARY KEY, createTx TEXT NOT NULL, name TEXT NOT NULL, createdAt INTEGER NOT NULL)`);
  const hireIns = db.prepare(`INSERT INTO hires (tachiJobId, createTx, name, createdAt) VALUES (?, ?, ?, ?) ON CONFLICT(tachiJobId) DO NOTHING`);
  const hireGet = db.prepare(`SELECT * FROM hires WHERE tachiJobId = ?`);
  const hireAll = db.prepare(`SELECT * FROM hires WHERE createdAt >= ? ORDER BY createdAt`);

  const ins = db.prepare(`INSERT INTO jobs (tachiJobId, client, provider, amount, tier, spec, expiry, updatedAt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(tachiJobId) DO NOTHING`);
  const get = db.prepare(`SELECT * FROM jobs WHERE tachiJobId = ?`);
  const active = db.prepare(`SELECT * FROM jobs WHERE step NOT IN ('settled','refunded') ORDER BY CAST(tachiJobId AS INTEGER)`);
  const all = db.prepare(`SELECT * FROM jobs ORDER BY CAST(tachiJobId AS INTEGER) DESC`);

  return {
    upsertJob(j: NewJob): void {
      ins.run(j.tachiJobId.toString(), j.client, j.provider.toString(), j.amount.toString(), j.tier, j.spec, j.expiry.toString(), Date.now());
    },
    job(id: bigint): JobRow | undefined {
      return decode(get.get(id.toString()) as Record<string, unknown> | undefined);
    },
    setStep(id: bigint, step: Step, patch: Patch): void {
      if (!STEPS.includes(step)) throw new Error(`unknown step ${step}`);
      const sets = ["step = ?", "updatedAt = ?"];
      const vals: (string | number | null)[] = [step, Date.now()];
      for (const c of COLS) {
        if (!(c in patch)) continue;
        const v = patch[c];
        sets.push(`${c} = ?`);
        vals.push(v === undefined ? null : typeof v === "bigint" ? v.toString() : (v as string | number));
      }
      const r = db.prepare(`UPDATE jobs SET ${sets.join(", ")} WHERE tachiJobId = ?`).run(...vals, id.toString());
      if (r.changes !== 1) throw new Error(`no job ${id}`);
    },
    activeJobs(): JobRow[] {
      return (active.all() as Record<string, unknown>[]).map((r) => decode(r)!);
    },
    allJobs(): JobRow[] {
      return (all.all() as Record<string, unknown>[]).map((r) => decode(r)!);
    },
    recordHire(id: bigint, createTx: string, name: string, at = Date.now()): void {
      hireIns.run(id.toString(), createTx, name, at);
    },
    hire(id: bigint): Hire | undefined {
      const r = hireGet.get(id.toString()) as Record<string, unknown> | undefined;
      return r ? { tachiJobId: BigInt(r.tachiJobId as string), createTx: r.createTx as string, name: r.name as string, createdAt: Number(r.createdAt) } : undefined;
    },
    hiresSince(ms: number): Hire[] {
      return (hireAll.all(ms) as Record<string, unknown>[]).map((r) => ({ tachiJobId: BigInt(r.tachiJobId as string), createTx: r.createTx as string, name: r.name as string, createdAt: Number(r.createdAt) }));
    },
    isTerminal: (s: Step) => TERMINAL.has(s),
    close: () => db.close(),
  };
}
export type Store = ReturnType<typeof openStore>;
