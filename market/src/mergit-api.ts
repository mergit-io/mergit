// Client for the hosted Mergit API (https://api.mergit.site), signed in as the bridge wallet (SIWE).
// The bridge is an ordinary Mergit requester: it drafts a plan, approves agents and funds the
// plan from its own wallet (funding: "wallet"), exactly as a person would in the web app.
import { createSiweMessage } from "viem/siwe";
import type { Hex, LocalAccount } from "viem";

export type MoneyEvent = { type: string; task_id?: string; index?: number; attempt?: number; tx?: string; payload?: Record<string, unknown> };
export type Attempt = { task_id: string; index: number; attempt: number; agent_id: string; status: string; phi_holds: boolean | null; receipt_root?: string };
export type PlanView = {
  plan_uuid: string;
  plan_id: Hex;
  state: string; // draft | approved | funded | running | done | closed | abandoned
  total_budget_usdc_units?: string | null;
  tasks: { index: number; title: string; budget_usdc_units: string }[];
  attempts?: Attempt[];
  money_events?: MoneyEvent[];
  pending_dispatches?: unknown[];
  stuck_indexes?: number[];
};
export type Suggestions = {
  tasks: {
    index: number;
    picks: { agent_id: string; name: string; assumed_cost_micros?: number }[];
    ineligible?: { agent_id: string; name: string; reason: string }[];
    reason?: string;
  }[];
};

export class MergitApiError extends Error {
  status: number;
  detail: unknown;
  constructor(status: number, path: string, detail: unknown) {
    super(`Mergit API ${status} on ${path}: ${JSON.stringify(detail)}`);
    this.name = "MergitApiError";
    this.status = status;
    this.detail = detail;
  }
}

export type MergitClientOptions = {
  api: string;
  appDomain: string; // SIWE domain the API accepts (app.mergit.site)
  account: LocalAccount;
  fetch?: typeof fetch;
  chainId?: number;
};

export function createMergitClient(o: MergitClientOptions) {
  const f = o.fetch ?? fetch;
  const chainId = o.chainId ?? 84532;
  let cookie: string | undefined;

  async function raw(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const h: Record<string, string> = { accept: "application/json", ...headers };
    if (body !== undefined) h["content-type"] = "application/json";
    if (cookie) h.cookie = cookie;
    const res = await f(`${o.api}${path}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
    const sc = res.headers.get("set-cookie");
    if (sc) cookie = sc.split(";")[0];
    const text = await res.text();
    const json = text ? JSON.parse(text) : undefined;
    return { status: res.status, json };
  }

  async function login(): Promise<void> {
    const { json: n } = await raw("GET", "/v0/auth/nonce");
    const message = createSiweMessage({
      address: o.account.address,
      chainId,
      domain: o.appDomain,
      nonce: n.nonce,
      uri: `https://${o.appDomain}`,
      version: "1",
      statement: "Sign in to Mergit. This costs nothing and sends no transaction.",
      issuedAt: new Date(),
    });
    const signature = await o.account.signMessage({ message });
    const r = await raw("POST", "/v0/auth/verify", { message, signature, intent: "register" });
    if (r.status !== 200) throw new MergitApiError(r.status, "/v0/auth/verify", r.json?.detail ?? r.json);
  }

  async function call<T>(method: string, path: string, body?: unknown, headers?: Record<string, string>): Promise<T> {
    if (!cookie) await login();
    let r = await raw(method, path, body, headers);
    if (r.status === 401) {
      cookie = undefined;
      await login();
      r = await raw(method, path, body, headers);
    }
    if (r.status < 200 || r.status >= 300) throw new MergitApiError(r.status, path, r.json?.detail ?? r.json);
    return r.json as T;
  }

  return {
    login,
    me: () => call<Record<string, unknown>>("GET", "/v0/auth/me"),
    async createPlan(p: { goal: string; repoUrl: string; ref: string; budgetUnits: bigint; category: string }, idempotencyKey: string) {
      const v = await call<PlanView>(
        "POST",
        "/v0/plans",
        { goal: p.goal, repo_url: p.repoUrl, ref: p.ref, budget_usdc_units: p.budgetUnits.toString(), category: p.category },
        { "idempotency-key": idempotencyKey },
      );
      return { planUuid: v.plan_uuid, planId: v.plan_id, tasks: v.tasks, view: v };
    },
    discard: (uuid: string) => call<void>("DELETE", `/v0/plans/${uuid}`),
    suggestions: (uuid: string) => call<Suggestions>("GET", `/v0/plans/${uuid}/suggestions`),
    approve: (uuid: string, agents: Record<string, string[]>) =>
      call<{ plan_id: Hex; total_budget_usdc_units: string }>("POST", `/v0/plans/${uuid}/approve`, { agents, funding: "wallet" }),
    getPlan: (uuid: string) => call<PlanView>("GET", `/v0/plans/${uuid}`),
    abandon: (uuid: string) => call<unknown>("POST", `/v0/plans/${uuid}/abandon`, {}),
  };
}
export type MergitClient = ReturnType<typeof createMergitClient>;
