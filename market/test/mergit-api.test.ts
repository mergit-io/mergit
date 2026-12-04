import { test } from "node:test";
import assert from "node:assert/strict";
import { parseSiweMessage } from "viem/siwe";
import { privateKeyToAccount } from "viem/accounts";
import { createMergitClient } from "../src/mergit-api.ts";

const acct = privateKeyToAccount("0x" + "11".repeat(32) as `0x${string}`);
type Req = { url: string; method: string; headers: Record<string, string>; body?: any };

function fakeFetch(handler: (r: Req, n: number) => { status: number; body?: unknown; setCookie?: string }) {
  const reqs: Req[] = [];
  const f = async (url: string, init: any = {}) => {
    const r: Req = { url, method: init.method ?? "GET", headers: Object.fromEntries(Object.entries(init.headers ?? {})), body: init.body ? JSON.parse(init.body) : undefined };
    reqs.push(r);
    const out = handler(r, reqs.length);
    const headers = new Headers({ "content-type": "application/json" });
    if (out.setCookie) headers.set("set-cookie", out.setCookie);
    return new Response(out.body === undefined ? null : JSON.stringify(out.body), { status: out.status, headers });
  };
  return { f, reqs };
}

const routes = (extra: (r: Req) => { status: number; body?: unknown } | undefined = () => undefined) => (r: Req) => {
  const e = extra(r);
  if (e) return e;
  if (r.url.endsWith("/v0/auth/nonce")) return { status: 200, body: { nonce: "abc12345XYZ" } };
  if (r.url.endsWith("/v0/auth/verify")) return { status: 200, body: { address: acct.address.toLowerCase() }, setCookie: "mergit_session=tok123; Path=/; HttpOnly; Secure" };
  return { status: 404, body: {} };
};

test("SIWE login: domain, uri and chainId 84532, cookie kept", async () => {
  const { f, reqs } = fakeFetch(routes((r) => (r.url.endsWith("/v0/auth/me") ? { status: 200, body: { address: "x" } } : undefined)));
  const m = createMergitClient({ api: "https://api.mergit.site", appDomain: "app.mergit.site", account: acct, fetch: f as any });
  await m.login();
  const v = reqs.find((r) => r.url.endsWith("/verify"))!;
  const msg = parseSiweMessage(v.body.message);
  assert.equal(msg.domain, "app.mergit.site");
  assert.equal(msg.uri, "https://app.mergit.site");
  assert.equal(msg.chainId, 84532);
  assert.equal(msg.nonce, "abc12345XYZ");
  assert.equal(msg.address, acct.address);
  assert.ok(await acct.signMessage({ message: v.body.message }) === v.body.signature);
  await m.me();
  assert.equal(reqs.at(-1)!.headers.cookie, "mergit_session=tok123");
});

test("approve always sends funding: wallet", async () => {
  const { f, reqs } = fakeFetch(routes((r) => (r.url.includes("/approve") ? { status: 200, body: { plan_id: "0x01", total_budget_usdc_units: "500000" } } : undefined)));
  const m = createMergitClient({ api: "https://api.mergit.site", appDomain: "app.mergit.site", account: acct, fetch: f as any });
  await m.approve("u-1", { "0": ["2", "3"] });
  const a = reqs.find((r) => r.url.endsWith("/v0/plans/u-1/approve"))!;
  assert.equal(a.method, "POST");
  assert.deepEqual(a.body, { agents: { "0": ["2", "3"] }, funding: "wallet" });
});

test("createPlan: Idempotency-Key header and budget as a decimal string", async () => {
  const { f, reqs } = fakeFetch(routes((r) => (r.url.endsWith("/v0/plans") ? { status: 201, body: { plan_uuid: "u-9", plan_id: "0x" + "aa".repeat(32), state: "draft", tasks: [{ index: 0 }] } } : undefined)));
  const m = createMergitClient({ api: "https://api.mergit.site", appDomain: "app.mergit.site", account: acct, fetch: f as any });
  const p = await m.createPlan({ goal: "g", repoUrl: "https://github.com/o/r", ref: "main", budgetUnits: 500_000n, category: "bug-fix" }, "tachi-7");
  const c = reqs.find((r) => r.url.endsWith("/v0/plans"))!;
  assert.equal(c.headers["idempotency-key"], "tachi-7");
  assert.deepEqual(c.body, { goal: "g", repo_url: "https://github.com/o/r", ref: "main", budget_usdc_units: "500000", category: "bug-fix" });
  assert.equal(p.planUuid, "u-9");
});

test("a 401 re-logs in once and retries", async () => {
  let plans = 0;
  const { f, reqs } = fakeFetch(routes((r) => {
    if (r.url.endsWith("/v0/plans/u-1")) return ++plans === 1 ? { status: 401, body: { detail: "expired" } } : { status: 200, body: { plan_uuid: "u-1", state: "running", attempts: [], money_events: [] } };
  }));
  const m = createMergitClient({ api: "https://api.mergit.site", appDomain: "app.mergit.site", account: acct, fetch: f as any });
  const p = await m.getPlan("u-1");
  assert.equal(p.state, "running");
  assert.equal(reqs.filter((r) => r.url.endsWith("/verify")).length, 2); // first login + exactly one re-login
});

test("a second 401 after re-login is an error, not a loop", async () => {
  const { f, reqs } = fakeFetch(routes((r) => (r.url.endsWith("/v0/plans/u-1") ? { status: 401, body: { detail: "nope" } } : undefined)));
  const m = createMergitClient({ api: "https://api.mergit.site", appDomain: "app.mergit.site", account: acct, fetch: f as any });
  await assert.rejects(m.getPlan("u-1"), /401/);
  assert.equal(reqs.filter((r) => r.url.endsWith("/verify")).length, 2);
});

test("API errors surface the status and detail", async () => {
  const { f } = fakeFetch(routes((r) => (r.url.endsWith("/v0/plans") ? { status: 422, body: { detail: { problems: ["repo_url must be an https URL on github.com"] } } } : undefined)));
  const m = createMergitClient({ api: "https://api.mergit.site", appDomain: "app.mergit.site", account: acct, fetch: f as any });
  await assert.rejects(m.createPlan({ goal: "g", repoUrl: "http://x", ref: "main", budgetUnits: 1n, category: "bug-fix" }, "k"), /422.*repo_url/);
});
