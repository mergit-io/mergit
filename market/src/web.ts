// The bridge's public face: the site (site/dist), its JSON API, /healthz and /.well-known/agent.json.
//   GET  /api/overview          health, agent card, every job
//   GET  /api/jobs[/:id]        jobs, with a step-by-step timeline and the Mergit tasks behind each one
//   GET  /api/agent?name=<ens>  an agent read live from ENS, and whether a hire would be paid (verifyHire)
//   POST /api/hire              escrow a job on Tachi by ENS name (passcode, allowed repos, one at a time)
// /jobs and /jobs/:id still answer JSON to non-browser clients, as the README and agent card promise.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createHash, timingSafeEqual } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { extname, join, normalize, sep } from "node:path";
import type { Store, JobRow, Hire } from "./store.ts";
import type { PlanView } from "./mergit-api.ts";
import { HireRefused, type HireInput, type HireResult } from "./hire.ts";
import { formatUnits6 } from "./units.ts";

type Links = { tachiExplorer: string; baseExplorer: string; mergitApp: string };
type HistoryEntry = Partial<{ createTx: string; swapTx: string; fundTx: string; planUuid: string; settleTx: string; verdict: string }>;

export type WebDeps = {
  store: Store;
  health: () => Promise<Record<string, unknown>>;
  links: Links;
  card: Record<string, unknown>;
  /** The built site. Without it, / and /jobs fall back to a plain HTML table. */
  siteDir?: string;
  /** An agent read live from ENS (resolveAgent + verifyHire), shaped for the site. */
  agent?: (name: string) => Promise<Record<string, unknown>>;
  /** The Mergit plan behind a job, for its task list. */
  plan?: (uuid: string) => Promise<PlanView>;
  /** Hiring from the site. Absent or without a passcode, the Hire button is off. */
  hire?: { passcode?: string; repos: string[]; maxPerDay: number; run: (i: HireInput) => Promise<HireResult> };
  /** Links for jobs that ran before this store existed (by Tachi job id). The store always wins. */
  history?: Record<string, HistoryEntry>;
  verified?: () => Promise<Record<string, unknown>>;
};

const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const hex0x = (h?: string) => (h ? (h.startsWith("0x") ? h : `0x${h}`) : undefined);
const tachiTx = (l: Links, h?: string) => (h ? `${l.tachiExplorer}/tx/${h.replace(/^0x/, "")}` : undefined);
const baseTx = (l: Links, h?: string) => (h ? `${l.baseExplorer}/tx/${hex0x(h)}` : undefined);

export const NAME_RE = /^(?=.{3,100}$)[a-z0-9-]+(\.[a-z0-9-]+)+$/;
const HIRE_TIERS = new Set(["small", "medium"]);
const PENDING_MS = 30 * 60_000; // a hire the bridge has not picked up yet still counts as running this long
const DAY_MS = 24 * 3600_000;

type Step = JobRow["step"] | "escrowed";
type TL = { key: string; title: string; detail?: string; state: "done" | "active" | "pending" | "skipped" | "failed"; link?: string; linkLabel?: string };

function jobView(j: JobRow | undefined, h: Hire | undefined, hist: HistoryEntry | undefined, l: Links) {
  let spec: Record<string, unknown> = {};
  try {
    spec = JSON.parse(j?.spec ?? "{}");
  } catch {
    /* shown raw */
  }
  const pick = <K extends keyof HistoryEntry>(k: K, own?: string) => own ?? hist?.[k];
  const planUuid = pick("planUuid", j?.planUuid);
  const swapTx = pick("swapTx", j?.swapTx);
  const fundTx = pick("fundTx", j?.fundTx);
  const settleTx = pick("settleTx", j?.settleTx);
  const createTx = h?.createTx ?? hist?.createTx;
  const step: Step = j?.step ?? "escrowed";
  return {
    tachiJobId: (j?.tachiJobId ?? h?.tachiJobId ?? 0n).toString(),
    step,
    tier: j?.tier,
    client: j?.client,
    amount: j ? formatUnits6(j.amount) : undefined,
    expiry: j ? new Date(Number(j.expiry) * 1000).toISOString() : undefined,
    goal: typeof spec.goal === "string" ? spec.goal : undefined,
    repo: typeof spec.repo_url === "string" ? spec.repo_url : undefined,
    verdict: j?.verdict ?? hist?.verdict,
    budgetUsdc: j?.budgetUnits === undefined ? undefined : formatUnits6(j.budgetUnits),
    lastError: j?.lastError,
    hiredByName: h?.name,
    updatedAt: j ? new Date(j.updatedAt).toISOString() : h ? new Date(h.createdAt).toISOString() : undefined,
    planUuid,
    links: {
      create: tachiTx(l, createTx),
      settle: tachiTx(l, settleTx),
      swap: baseTx(l, swapTx),
      fund: baseTx(l, fundTx),
      mergitRun: planUuid ? `${l.mergitApp}/app/runs/${planUuid}` : undefined,
    },
  };
}
type JobView = ReturnType<typeof jobView>;

const ORDER: Step[] = ["escrowed", "seen", "planned", "funded", "running", "verdicts", "settled"];
function timeline(v: JobView): TL[] {
  const at = ORDER.indexOf(v.step);
  const reached = (s: Step) => at >= ORDER.indexOf(s);
  const declined = v.step === "declined";
  const refunded = v.step === "refunded";
  const ended = declined || refunded;
  const funded = !!v.links.fund || (!ended && reached("funded"));
  const planned = !!v.planUuid || (!ended && reached("planned"));
  const st = (done: boolean, active: boolean): TL["state"] => (done ? "done" : ended ? "skipped" : active ? "active" : "pending");
  const out: TL[] = [
    { key: "escrowed", title: "Escrowed on Bitcoin", detail: v.amount ? `${v.amount} tUSD in JobEscrow on Tachi` : "tUSD in JobEscrow on Tachi", state: "done", link: v.links.create, linkLabel: "Tachi tx" },
    { key: "planned", title: "Mergit plan drafted and approved", detail: "The bridge signs in to Mergit and picks agents for each task", state: declined ? "failed" : st(planned, v.step === "seen" || v.step === "escrowed"), link: v.links.mergitRun, linkLabel: "Mergit run" },
    {
      key: "swap",
      title: "Uniswap v4: ETH to exact USDC",
      detail: v.links.swap ? "Exact-output swap on the cheapest ETH/USDC pool" : funded ? "Not needed: the bridge already held the USDC" : "Exact-output swap on the cheapest ETH/USDC pool",
      state: v.links.swap ? "done" : funded ? "skipped" : st(false, v.step === "planned"),
      link: v.links.swap,
      linkLabel: "Base tx",
    },
    { key: "funded", title: "Plan funded on Base", detail: "Escrow.fundPlan from the bridge's wallet", state: st(funded, v.step === "planned"), link: v.links.fund, linkLabel: "Base tx" },
    {
      key: "agents",
      title: "Agents work, sign receipts, get verdicts",
      detail: "Each agent signs an EIP-712 receipt; Mergit's validator records pass or fail",
      state: st(reached("verdicts") || (refunded && funded), v.step === "funded" || v.step === "running"),
      link: v.links.mergitRun,
      linkLabel: "Mergit run",
    },
    ended
      ? { key: "settled", title: "Refunded to the client", detail: v.lastError ?? v.verdict ?? "The escrow returned the tUSD", state: "failed", link: v.links.settle, linkLabel: "Tachi tx" }
      : { key: "settled", title: "Settled on Bitcoin", detail: v.verdict ?? "ReceiptBook checks every receipt signature, then pays", state: v.step === "settled" ? "done" : v.step === "verdicts" ? "active" : "pending", link: v.links.settle, linkLabel: "Tachi tx" },
  ];
  return out;
}

function tasksOf(p: PlanView, l: Links) {
  const ev = p.money_events ?? [];
  const last = (type: string, i: number) => [...ev].reverse().find((e) => e.type === type && e.index === i);
  return (p.tasks ?? []).map((t) => {
    const attempts = (p.attempts ?? []).filter((a) => a.index === t.index);
    const a = attempts[attempts.length - 1];
    const r = last("receipt.committed", t.index);
    const v = last("verdict.recorded", t.index);
    return {
      index: t.index,
      title: t.title,
      attempts: attempts.length,
      agentId: a?.agent_id,
      status: a?.status,
      receipt: baseTx(l, r?.tx),
      verdict: typeof v?.payload?.verdict === "string" ? (v.payload.verdict as string) : undefined,
      verdictTx: baseTx(l, v?.tx),
    };
  });
}

function legacyPage(jobs: JobView[], health: Record<string, unknown>) {
  const a = (href: string | undefined, label: string) => (href ? `<a href="${esc(href)}">${esc(label)}</a>` : "–");
  const rows = jobs
    .map(
      (j) => `<tr><td>#${esc(j.tachiJobId)}</td><td>${esc(j.step)}</td><td>${esc(j.amount)} tUSD</td><td>${esc(j.goal)}<br><small>${esc(j.repo)}</small></td>
<td>${a(j.links.swap, "swap")} · ${a(j.links.fund, "fund")}</td><td>${a(j.links.mergitRun, "run")}</td><td>${a(j.links.settle, j.verdict ?? "settle")}</td></tr>`,
    )
    .join("\n");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>mergit-contractor jobs</title></head>
<body><h1>mergit-contractor.mergit.eth</h1><p>Bridge ${esc(health.status)}</p><table><tbody>${rows || "<tr><td>No jobs yet.</td></tr>"}</tbody></table></body></html>`;
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
};

const digest = (s: string) => createHash("sha256").update(s).digest();
const samePasscode = (given: unknown, want: string) => typeof given === "string" && timingSafeEqual(digest(given), digest(want));

async function readBody(req: IncomingMessage, max = 4096): Promise<unknown> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > max) throw Object.assign(new Error("body too large"), { status: 413 });
    chunks.push(c as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  } catch {
    throw Object.assign(new Error("body is not JSON"), { status: 400 });
  }
}

export function createWeb(d: WebDeps) {
  const json = (res: ServerResponse, code: number, body: unknown) => {
    res.writeHead(code, { "content-type": "application/json", "access-control-allow-origin": "*", "cache-control": "no-store" });
    res.end(JSON.stringify(body, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2));
  };
  const hist = (id: bigint) => d.history?.[id.toString()];
  const views = () => d.store.allJobs().map((j) => jobView(j, d.store.hire(j.tachiJobId), hist(j.tachiJobId), d.links));
  const planCache = new Map<string, { at: number; p: Promise<PlanView> }>();
  const planOf = (uuid: string) => {
    const c = planCache.get(uuid);
    if (c && Date.now() - c.at < 10_000) return c.p;
    const p = d.plan!(uuid);
    planCache.set(uuid, { at: Date.now(), p });
    p.catch(() => planCache.delete(uuid));
    return p;
  };
  let hiring = false;

  async function jobDetail(id: bigint) {
    const j = d.store.job(id);
    const h = d.store.hire(id);
    if (!j && !h) return undefined;
    const v = jobView(j, h, hist(id), d.links);
    let tasks: ReturnType<typeof tasksOf> | undefined;
    if (v.planUuid && d.plan) tasks = await planOf(v.planUuid).then((p) => tasksOf(p, d.links)).catch(() => undefined);
    return { ...v, timeline: timeline(v), tasks };
  }

  async function hire(req: IncomingMessage, res: ServerResponse) {
    const h = d.hire;
    if (!h?.passcode) return json(res, 403, { error: "Hiring from this page is turned off." });
    const b = (await readBody(req)) as Record<string, unknown>;
    if (!samePasscode(b.passcode, h.passcode)) return json(res, 401, { error: "Wrong passcode." });
    const name = typeof b.name === "string" ? b.name.trim().toLowerCase() : "";
    const goal = typeof b.goal === "string" ? b.goal.trim() : "";
    const repo = typeof b.repo === "string" ? b.repo.trim() : "";
    const tier = typeof b.tier === "string" ? b.tier : "";
    if (!NAME_RE.test(name)) return json(res, 400, { error: "That is not an ENS name." });
    if (!h.repos.includes(repo)) return json(res, 400, { error: "That repository is not open for demo hires." });
    if (goal.length < 10 || goal.length > 300) return json(res, 400, { error: "Describe the fix in 10 to 300 characters." });
    if (!HIRE_TIERS.has(tier)) return json(res, 400, { error: "Pick small or medium." });
    const now = Date.now();
    const pending = d.store.hiresSince(now - PENDING_MS).some((x) => !d.store.job(x.tachiJobId));
    if (hiring || pending || d.store.activeJobs().length > 0) return json(res, 409, { error: "A job is already running. Wait for it to settle." });
    if (d.store.hiresSince(now - DAY_MS).length >= h.maxPerDay) return json(res, 429, { error: "Today's demo hires are used up." });
    hiring = true;
    try {
      const r = await h.run({ name, repo, goal, tier });
      d.store.recordHire(r.jobId, r.createTx, name);
      return json(res, 200, { jobId: r.jobId.toString(), links: { create: tachiTx(d.links, r.createTx) } });
    } catch (e) {
      if (e instanceof HireRefused) return json(res, 422, { error: `ENS check failed: ${e.reason}. Nothing was paid.`, reason: e.reason });
      throw e;
    } finally {
      hiring = false;
    }
  }

  async function serveFile(res: ServerResponse, rel: string, fallbackIndex: boolean): Promise<boolean> {
    const root = d.siteDir!;
    const full = normalize(join(root, rel));
    if (!full.startsWith(root.endsWith(sep) ? root : root + sep)) return false;
    const s = await stat(full).catch(() => undefined);
    const file = s?.isFile() ? full : fallbackIndex ? join(root, "index.html") : undefined;
    if (!file) return false;
    const type = TYPES[extname(file)] ?? "application/octet-stream";
    const immutable = rel.startsWith("assets/");
    res.writeHead(200, { "content-type": type, "cache-control": immutable ? "public, max-age=31536000, immutable" : "no-cache" });
    res.end(await readFile(file));
    return true;
  }

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://x");
      const path = decodeURIComponent(url.pathname);
      const wantsJson = !(req.headers.accept ?? "").includes("text/html");
      if (req.method === "POST" && path === "/api/hire") return await hire(req, res);
      if (req.method !== "GET" && req.method !== "HEAD") return json(res, 405, { error: "GET only" });
      if (path === "/healthz") return json(res, 200, await d.health());
      if (path === "/.well-known/agent.json") return json(res, 200, d.card);
      if (path === "/api/overview") return json(res, 200, { health: await d.health(), card: d.card, hireOpen: !!d.hire?.passcode, repos: d.hire?.repos ?? [], jobs: views() });
      if (path === "/api/jobs" || (path === "/jobs" && wantsJson)) return json(res, 200, { jobs: views() });
      const m = /^\/(?:api\/)?jobs\/(\d{1,20})$/.exec(path);
      if (m && (path.startsWith("/api/") || wantsJson)) {
        const j = await jobDetail(BigInt(m[1]));
        return j ? json(res, 200, j) : json(res, 404, { error: "no such job" });
      }
      if (path === "/api/agent") {
        const name = (url.searchParams.get("name") ?? "").trim().toLowerCase();
        if (!NAME_RE.test(name)) return json(res, 400, { error: "That is not an ENS name." });
        if (!d.agent) return json(res, 503, { error: "ENS lookups are not configured." });
        return json(res, 200, await d.agent(name));
      }
      if (path.startsWith("/api/")) return json(res, 404, { error: "not found" });
      if (d.siteDir) {
        const rel = path.replace(/^\/+/, "");
        if (rel.startsWith("assets/") || TYPES[extname(rel)]) {
          if (await serveFile(res, rel, false)) return;
          return json(res, 404, { error: "not found" });
        }
        if (await serveFile(res, "index.html", false)) return;
      }
      if (path === "/" || path === "/jobs") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        return res.end(legacyPage(views(), await d.health()));
      }
      return json(res, 404, { error: "not found" });
    } catch (e) {
      const status = (e as { status?: number }).status ?? 500;
      return json(res, status, { error: (e as Error).message.slice(0, 200) });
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
