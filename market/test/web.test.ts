import { test } from "node:test";
import assert from "node:assert/strict";
import { openStore } from "../src/store.ts";
import { createWeb } from "../src/web.ts";

function setup(sats = 100_000n) {
  const store = openStore(":memory:");
  store.upsertJob({ tachiJobId: 1n, client: "0xc11e", provider: 1n, amount: 1_000_000n, tier: "small", spec: JSON.stringify({ goal: "<script>alert(1)</script>", repo_url: "https://github.com/o/r", ref: "main", tier: "small" }), expiry: 1n });
  store.setStep(1n, "settled", { planUuid: "u-1", swapTx: "0x" + "aa".repeat(32), fundTx: "0x" + "bb".repeat(32), settleTx: "cc".repeat(32), verdict: "pass" });
  const web = createWeb({
    store,
    health: async () => ({ status: sats < 5000n ? "degraded" : "ok", sats: String(sats) }),
    links: { tachiExplorer: "https://signet.tachibtcscan.com", baseExplorer: "https://sepolia.basescan.org", mergitApp: "https://app.mergit.site" },
    card: { name: "mergit-contractor" },
  });
  return web;
}
async function get(web: ReturnType<typeof setup>, path: string, accept = "application/json") {
  const srv = await web.listen(0);
  try {
    const r = await fetch(`http://127.0.0.1:${srv.port}${path}`, { headers: { accept } });
    return { status: r.status, text: await r.text(), type: r.headers.get("content-type") ?? "" };
  } finally {
    await srv.close();
  }
}

test("/healthz reports degraded when sats are low", async () => {
  assert.equal(JSON.parse((await get(setup(10n), "/healthz")).text).status, "degraded");
  assert.equal(JSON.parse((await get(setup(), "/healthz")).text).status, "ok");
});

test("/jobs JSON carries explorer links for every leg", async () => {
  const j = JSON.parse((await get(setup(), "/jobs")).text);
  assert.equal(j.jobs.length, 1);
  const l = j.jobs[0].links;
  assert.equal(l.swap, "https://sepolia.basescan.org/tx/0x" + "aa".repeat(32));
  assert.equal(l.fund, "https://sepolia.basescan.org/tx/0x" + "bb".repeat(32));
  assert.equal(l.settle, "https://signet.tachibtcscan.com/tx/" + "cc".repeat(32));
  assert.equal(l.mergitRun, "https://app.mergit.site/app/runs/u-1");
  assert.equal(j.jobs[0].amount, "1");
});

test("/jobs HTML escapes the client-controlled spec", async () => {
  const r = await get(setup(), "/jobs", "text/html");
  assert.match(r.type, /text\/html/);
  assert.ok(!r.text.includes("<script>alert(1)</script>"));
  assert.ok(r.text.includes("&lt;script&gt;"));
});

test("/jobs/:id and 404s", async () => {
  assert.equal(JSON.parse((await get(setup(), "/jobs/1")).text).step, "settled");
  assert.equal((await get(setup(), "/jobs/99")).status, 404);
  assert.equal((await get(setup(), "/nope")).status, 404);
  assert.equal(JSON.parse((await get(setup(), "/.well-known/agent.json")).text).name, "mergit-contractor");
});
