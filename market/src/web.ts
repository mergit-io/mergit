// Public read-only view of the bridge: /healthz, /jobs (HTML or JSON), /jobs/:id, /.well-known/agent.json.
import { createServer } from "node:http";
import type { Store, JobRow } from "./store.ts";
import { formatUnits6 } from "./units.ts";

export type WebDeps = {
  store: Store;
  health: () => Promise<Record<string, unknown>>;
  links: { tachiExplorer: string; baseExplorer: string; mergitApp: string };
  card: Record<string, unknown>;
  verified?: () => Promise<Record<string, unknown>>; // live ENS verification badge (Task 9)
};

const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const hex0x = (h?: string) => (h ? (h.startsWith("0x") ? h : `0x${h}`) : undefined);

function view(j: JobRow, l: WebDeps["links"]) {
  let spec: Record<string, unknown> = {};
  try {
    spec = JSON.parse(j.spec);
  } catch {
    /* shown raw */
  }
  return {
    tachiJobId: j.tachiJobId.toString(),
    step: j.step,
    tier: j.tier,
    client: j.client,
    amount: formatUnits6(j.amount),
    expiry: new Date(Number(j.expiry) * 1000).toISOString(),
    goal: typeof spec.goal === "string" ? spec.goal : undefined,
    repo: typeof spec.repo_url === "string" ? spec.repo_url : undefined,
    verdict: j.verdict,
    budgetUsdc: j.budgetUnits === undefined ? undefined : formatUnits6(j.budgetUnits),
    lastError: j.lastError,
    links: {
      settle: j.settleTx ? `${l.tachiExplorer}/tx/${j.settleTx.replace(/^0x/, "")}` : undefined,
      swap: j.swapTx ? `${l.baseExplorer}/tx/${hex0x(j.swapTx)}` : undefined,
      fund: j.fundTx ? `${l.baseExplorer}/tx/${hex0x(j.fundTx)}` : undefined,
      mergitRun: j.planUuid ? `${l.mergitApp}/app/runs/${j.planUuid}` : undefined,
    },
  };
}

function page(jobs: ReturnType<typeof view>[], health: Record<string, unknown>, badge?: Record<string, unknown>) {
  const a = (href: string | undefined, label: string) => (href ? `<a href="${esc(href)}">${esc(label)}</a>` : "–");
  const rows = jobs
    .map(
      (j) => `<tr><td>#${esc(j.tachiJobId)}</td><td><span class="s s-${esc(j.step)}">${esc(j.step)}</span></td><td>${esc(j.amount)} tUSD</td>
<td class="g">${esc(j.goal)}<br><small>${esc(j.repo)}</small>${j.lastError ? `<br><small class="e">${esc(j.lastError)}</small>` : ""}</td>
<td>${a(j.links.swap, "swap")} · ${a(j.links.fund, "fund")}</td><td>${a(j.links.mergitRun, "run")}</td><td>${a(j.links.settle, j.verdict ?? "settle")}</td></tr>`,
    )
    .join("\n");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>mergit-contractor jobs</title>
<style>
:root{--bg:#fafaf9;--fg:#1c1917;--mut:#78716c;--line:#e7e5e4;--ok:#166534;--bad:#991b1b;--acc:#1d4ed8}
@media (prefers-color-scheme:dark){:root{--bg:#0c0a09;--fg:#f5f5f4;--mut:#a8a29e;--line:#292524;--ok:#4ade80;--bad:#f87171;--acc:#93c5fd}}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 ui-sans-serif,system-ui,sans-serif}
main{max-width:1100px;margin:0 auto;padding:32px 16px}
h1{font-weight:500;font-size:22px;margin:0 0 4px}p{color:var(--mut);margin:0 0 20px}
.wrap{overflow-x:auto}table{border-collapse:collapse;width:100%;min-width:720px}
td,th{border-bottom:1px solid var(--line);padding:10px 8px;text-align:left;vertical-align:top}th{font-weight:500;color:var(--mut);font-size:13px}
a{color:var(--acc)}small{color:var(--mut)}.e{color:var(--bad)}.g{max-width:360px}
.s{font-size:12px;padding:2px 8px;border-radius:99px;border:1px solid var(--line)}.s-settled{color:var(--ok)}.s-refunded{color:var(--bad)}
</style></head><body><main>
<h1>mergit-contractor.mergit.eth</h1>
<p>Hire a verified Mergit coding agent from Bitcoin (Tachi). Bridge ${esc(health.status)} · ${esc(health.sats)} sats for gas${badge ? ` · ENS ${badge.ok ? "verified" : "NOT verified"}` : ""}</p>
<div class="wrap"><table><thead><tr><th>Job</th><th>State</th><th>Paid</th><th>Goal</th><th>Base (Uniswap → Mergit)</th><th>Mergit</th><th>Tachi settlement</th></tr></thead>
<tbody>${rows || '<tr><td colspan="7">No jobs yet.</td></tr>'}</tbody></table></div>
</main></body></html>`;
}

export function createWeb(d: WebDeps) {
  const json = (res: import("node:http").ServerResponse, code: number, body: unknown) => {
    res.writeHead(code, { "content-type": "application/json", "access-control-allow-origin": "*" });
    res.end(JSON.stringify(body, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2));
  };
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://x");
      if (req.method !== "GET") return json(res, 405, { error: "GET only" });
      if (url.pathname === "/healthz") return json(res, 200, await d.health());
      if (url.pathname === "/.well-known/agent.json") return json(res, 200, d.card);
      if (url.pathname === "/" || url.pathname === "/jobs") {
        const jobs = d.store.allJobs().map((j) => view(j, d.links));
        if (url.pathname === "/jobs" && !(req.headers.accept ?? "").includes("text/html")) return json(res, 200, { jobs });
        const badge = d.verified ? await d.verified().catch(() => undefined) : undefined;
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        return res.end(page(jobs, await d.health(), badge));
      }
      const m = /^\/jobs\/(\d{1,20})$/.exec(url.pathname);
      if (m) {
        const j = d.store.job(BigInt(m[1]));
        return j ? json(res, 200, view(j, d.links)) : json(res, 404, { error: "no such job" });
      }
      return json(res, 404, { error: "not found" });
    } catch (e) {
      return json(res, 500, { error: (e as Error).message.slice(0, 200) });
    }
  });
  return {
    server,
    listen(port: number): Promise<{ port: number; close: () => Promise<void> }> {
      return new Promise((resolve) =>
        server.listen(port, () => {
          const a = server.address();
          resolve({ port: typeof a === "object" && a ? a.port : port, close: () => new Promise((r) => server.close(() => r())) });
        }),
      );
    },
  };
}
