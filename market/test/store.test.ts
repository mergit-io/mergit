import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore } from "../src/store.ts";

const tmp = () => join(mkdtempSync(join(tmpdir(), "mstore-")), "jobs.sqlite");
const job = { tachiJobId: 7n, client: "0xabc", provider: 1n, amount: 1_000_000n, tier: "small", spec: "{}", expiry: 1_800_000_000n };

test("upsertJob twice keeps one row", () => {
  const s = openStore(tmp());
  s.upsertJob(job);
  s.upsertJob(job);
  assert.equal(s.activeJobs().length, 1);
  assert.equal(s.job(7n)?.step, "seen");
});

test("setStep patches fields and bigints survive reopening", () => {
  const p = tmp();
  const s = openStore(p);
  s.upsertJob(job);
  s.setStep(7n, "planned", { planUuid: "u-1", planId: "0x" + "11".repeat(32), budgetUnits: 500000n });
  s.close();
  const r = openStore(p).job(7n)!;
  assert.equal(r.step, "planned");
  assert.equal(r.planUuid, "u-1");
  assert.equal(r.budgetUnits, 500000n);
  assert.equal(r.amount, 1_000_000n);
  assert.equal(r.tachiJobId, 7n);
  assert.equal(r.expiry, 1_800_000_000n);
});

test("upsertJob does not reset progress", () => {
  const s = openStore(tmp());
  s.upsertJob(job);
  s.setStep(7n, "funded", { fundTx: "0xf" });
  s.upsertJob(job);
  assert.equal(s.job(7n)!.step, "funded");
  assert.equal(s.job(7n)!.fundTx, "0xf");
});

test("terminal jobs are not active; unknown step rejected", () => {
  const s = openStore(tmp());
  s.upsertJob(job);
  s.upsertJob({ ...job, tachiJobId: 8n });
  s.setStep(8n, "settled", { settleTx: "0x1" });
  assert.deepEqual(s.activeJobs().map((j) => j.tachiJobId), [7n]);
  assert.throws(() => s.setStep(7n, "bogus" as never, {}));
});

test("attempts and lastError recorded", () => {
  const s = openStore(tmp());
  s.upsertJob(job);
  s.setStep(7n, "planned", { attempts: 2, lastError: "swap reverted" });
  assert.equal(s.job(7n)!.attempts, 2);
  assert.equal(s.job(7n)!.lastError, "swap reverted");
});
