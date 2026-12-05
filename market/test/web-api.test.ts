import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore } from "../src/store.ts";
import { createWeb, type WebDeps } from "../src/web.ts";
import { HireRefused, type HireInput } from "../src/hire.ts";

const LINKS = { tachiExplorer: "https://signet.tachibtcscan.com", baseExplorer: "https://sepolia.basescan.org", mergitApp: "https://app.mergit.site" };
const REPO = "https://github.com/o/sandbox";

function setup(extra: Partial<WebDeps> = {}) {
  const store = openStore(":memory:");
  const hires: HireInput[] = [];
  const deps: WebDeps = {
    store,
    health: async () => ({ status: "ok" }),
    links: LINKS,
    card: { name: "mergit-contractor" },
    hire: {
      passcode: "open-sesame",
      repos: [REPO],
      maxPerDay: 2,
      run: async (i) => {
        hires.push(i);
        return { jobId: BigInt(10 + hires.length), createTx: `ab${hires.length}`, escrow: "0x00000000000000000000000000000000000000e5", agentId: 1n, amount: 1_000_000n, expiry: 2n };
      },
    },
    ...extra,
  };
  return { store, hires, web: createWeb(deps) };
}

async function call(web: ReturnType<typeof createWeb>, path: string, init: RequestInit = {}) {
  const srv = await web.listen(0);
  try {
    const r = await fetch(`http://127.0.0.1:${srv.port}${path}`, init);
    const text = await r.text();
    let body: any;
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
    return { status: r.status, body, type: r.headers.get("content-type") ?? "" };
  } finally {
    await srv.close();
  }
}
const post = (body: unknown) => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const good = { passcode: "open-sesame", name: "mergit-contractor.mergit.eth", repo: REPO, goal: "make cancelled orders terminal", tier: "small" };

test("POST /api/hire needs the passcode", async () => {
  const s = setup();
  assert.equal((await call(s.web, "/api/hire", post({ ...good, passcode: "wrong" }))).status, 401);
  assert.equal((await call(s.web, "/api/hire", post({ ...good, passcode: undefined }))).status, 401);
  assert.equal(s.hires.length, 0);
});

test("POST /api/hire is off when no passcode is configured", async () => {
  const s = setup({ hire: undefined });
  assert.equal((await call(s.web, "/api/hire", post(good))).status, 403);
});

test("POST /api/hire only takes allowed repos, a real goal and a known tier", async () => {
  const s = setup();
  assert.equal((await call(s.web, "/api/hire", post({ ...good, repo: "https://github.com/evil/x" }))).status, 400);
  assert.equal((await call(s.web, "/api/hire", post({ ...good, goal: "x" }))).status, 400);
  assert.equal((await call(s.web, "/api/hire", post({ ...good, goal: "y".repeat(400) }))).status, 400);
  assert.equal((await call(s.web, "/api/hire", post({ ...good, tier: "huge" }))).status, 400);
  assert.equal((await call(s.web, "/api/hire", post({ ...good, name: "not a name" }))).status, 400);
  assert.equal(s.hires.length, 0);
});

test("POST /api/hire escrows one job, records its tx, and refuses a second while one is running", async () => {
  const s = setup();
  const r = await call(s.web, "/api/hire", post(good));
  assert.equal(r.status, 200);
  assert.equal(r.body.jobId, "11");
  assert.equal(r.body.links.create, "https://signet.tachibtcscan.com/tx/ab1");
  assert.deepEqual(s.hires[0], { name: good.name, repo: REPO, goal: good.goal, tier: "small" });
  // the bridge has not scanned it yet: the job page still shows it as escrowed
  const j = await call(s.web, "/api/jobs/11");
  assert.equal(j.status, 200);
  assert.equal(j.body.step, "escrowed");
  assert.equal(j.body.timeline[0].state, "done");
  assert.equal((await call(s.web, "/api/hire", post(good))).status, 409);
});

test("POST /api/hire stops at the daily limit", async () => {
  const s = setup();
  assert.equal((await call(s.web, "/api/hire", post(good))).status, 200);
  s.store.upsertJob({ tachiJobId: 11n, client: "0xc", provider: 1n, amount: 1n, tier: "small", spec: "{}", expiry: 1n });
  s.store.setStep(11n, "settled", {});
  assert.equal((await call(s.web, "/api/hire", post(good))).status, 200);
  s.store.upsertJob({ tachiJobId: 12n, client: "0xc", provider: 1n, amount: 1n, tier: "small", spec: "{}", expiry: 1n });
  s.store.setStep(12n, "settled", {});
  assert.equal((await call(s.web, "/api/hire", post(good))).status, 429);
});

test("POST /api/hire reports why ENS made it refuse to pay", async () => {
  const refusing = setup({
    hire: {
      passcode: "open-sesame",
      repos: [REPO],
      maxPerDay: 5,
      run: async () => {
        throw new HireRefused("registry_mismatch");
      },
    },
  });
  const r = await call(refusing.web, "/api/hire", post(good));
  assert.equal(r.status, 422);
  assert.equal(r.body.reason, "registry_mismatch");
});

test("GET /api/jobs/:id builds the timeline from the bridge's steps", async () => {
  const s = setup({ plan: async () => ({ uuid: "u-1", state: "done", tasks: [{ index: 0, title: "Fix it", budget_usdc_units: "500000" }], attempts: [{ task_id: "t0", index: 0, attempt: 1, agent_id: "1", status: "passed", phi_holds: true }], money_events: [{ type: "receipt.committed", index: 0, tx: "0x" + "12".repeat(32) }, { type: "verdict.recorded", index: 0, tx: "0x" + "34".repeat(32), payload: { verdict: "pass" } }] }) as never });
  s.store.upsertJob({ tachiJobId: 1n, client: "0xc", provider: 1n, amount: 1_000_000n, tier: "small", spec: JSON.stringify({ goal: "g", repo_url: REPO }), expiry: 1n });
  s.store.setStep(1n, "settled", { planUuid: "u-1", fundTx: "0x" + "bb".repeat(32), settleTx: "cc".repeat(32), verdict: "pass: 1/1 tasks verified" });
  const j = (await call(s.web, "/api/jobs/1")).body;
  const by = Object.fromEntries(j.timeline.map((t: any) => [t.key, t]));
  assert.equal(by.escrowed.state, "done");
  assert.equal(by.swap.state, "skipped");
  assert.equal(by.funded.link, "https://sepolia.basescan.org/tx/0x" + "bb".repeat(32));
  assert.equal(by.settled.state, "done");
  assert.equal(by.settled.link, "https://signet.tachibtcscan.com/tx/" + "cc".repeat(32));
  assert.equal(j.tasks[0].title, "Fix it");
  assert.equal(j.tasks[0].verdict, "pass");
  assert.equal(j.tasks[0].receipt, "https://sepolia.basescan.org/tx/0x" + "12".repeat(32));
});

test("history fills in links a fresh store lost, and never overrides what the store has", async () => {
  const s = setup({ history: { "1": { planUuid: "old-run", fundTx: "0x" + "dd".repeat(32), createTx: "ee".repeat(32) } } });
  s.store.upsertJob({ tachiJobId: 1n, client: "0xc", provider: 1n, amount: 1_000_000n, tier: "small", spec: "{}", expiry: 1n });
  s.store.setStep(1n, "settled", { fundTx: "0x" + "bb".repeat(32) });
  const j = (await call(s.web, "/api/jobs/1")).body;
  assert.equal(j.links.mergitRun, "https://app.mergit.site/app/runs/old-run");
  assert.equal(j.links.fund, "https://sepolia.basescan.org/tx/0x" + "bb".repeat(32));
  assert.equal(j.links.create, "https://signet.tachibtcscan.com/tx/" + "ee".repeat(32));
});

test("GET /api/agent validates the name and returns the live view", async () => {
  const s = setup({ agent: async (name) => ({ name, found: true }) });
  assert.equal((await call(s.web, "/api/agent?name=" + encodeURIComponent("<x>"))).status, 400);
  const r = await call(s.web, "/api/agent?name=mergit-contractor.mergit.eth");
  assert.equal(r.status, 200);
  assert.equal(r.body.found, true);
});

test("the built site is served, with the app's index for its routes, and the API stays JSON", async () => {
  const dir = mkdtempSync(join(tmpdir(), "site-"));
  mkdirSync(join(dir, "assets"));
  writeFileSync(join(dir, "index.html"), "<!doctype html><div id=root></div>");
  writeFileSync(join(dir, "assets", "app.js"), "console.log(1)");
  const s = setup({ siteDir: dir });
  assert.match((await call(s.web, "/")).body, /id=root/);
  assert.match((await call(s.web, "/agents/mergit-contractor.mergit.eth")).body, /id=root/);
  assert.match((await call(s.web, "/jobs/3", { headers: { accept: "text/html" } })).body, /id=root/);
  const js = await call(s.web, "/assets/app.js");
  assert.match(js.type, /javascript/);
  assert.equal((await call(s.web, "/assets/..%2F..%2Fetc%2Fpasswd")).status, 404);
  assert.equal((await call(s.web, "/assets/missing.js")).status, 404);
  assert.equal((await call(s.web, "/api/nope")).status, 404);
  assert.equal(typeof (await call(s.web, "/jobs", { headers: { accept: "application/json" } })).body.jobs, "object");
});
