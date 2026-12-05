import { useCallback, useEffect, useRef, useState } from "react";

export class ApiError extends Error {
  status: number;
  body: Record<string, unknown>;
  constructor(message: string, status: number, body: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const r = await fetch(path, { ...init, headers: { accept: "application/json", ...(init.body ? { "content-type": "application/json" } : {}), ...init.headers } });
  const body = (await r.json().catch(() => ({}))) as Record<string, unknown>;
  if (!r.ok) throw new ApiError(typeof body.error === "string" ? body.error : r.statusText, r.status, body);
  return body as T;
}

/** Load once, then again every `everyMs` while `keepPolling(data)` says so. */
export function useApi<T>(path: string | null, everyMs = 0, keepPolling: (d: T) => boolean = () => true) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const keep = useRef(keepPolling);
  keep.current = keepPolling;
  const load = useCallback(async () => {
    if (!path) return;
    try {
      const d = await api<T>(path);
      setData(d);
      setError(null);
      return d;
    } catch (e) {
      setError((e as Error).message);
    }
  }, [path]);
  useEffect(() => {
    setData(null);
    setError(null);
    if (!path) return;
    let stop = false;
    let t: ReturnType<typeof setTimeout> | undefined;
    const run = async () => {
      const d = await load();
      if (!stop && everyMs > 0 && (!d || keep.current(d))) t = setTimeout(run, everyMs);
    };
    void run();
    return () => {
      stop = true;
      if (t) clearTimeout(t);
    };
  }, [path, everyMs, load]);
  return { data, error, reload: load };
}

export type Health = { status: string; sats?: string; minSats?: string; baseEthWei?: string; jobs?: number; active?: number };
export type JobLinks = { create?: string; settle?: string; swap?: string; fund?: string; mergitRun?: string };
export type JobView = {
  tachiJobId: string;
  step: string;
  tier?: string;
  client?: string;
  amount?: string;
  expiry?: string;
  goal?: string;
  repo?: string;
  verdict?: string;
  budgetUsdc?: string;
  lastError?: string;
  hiredByName?: string;
  updatedAt?: string;
  planUuid?: string;
  links: JobLinks;
};
export type TimelineItem = { key: string; title: string; detail?: string; state: "done" | "active" | "pending" | "skipped" | "failed"; link?: string; linkLabel?: string };
export type Task = { index: number; title: string; attempts: number; agentId?: string; status?: string; receipt?: string; verdict?: string; verdictTx?: string };
export type JobDetail = JobView & { timeline: TimelineItem[]; tasks?: Task[] };
export type Card = {
  name: string;
  ens: string;
  description: string;
  fleet?: string[];
  tachi: { chainId: number; escrow: string; registry: string; receiptBook: string; token: string; agentId: string; evaluator: string };
};
export type Overview = { health: Health; card: Card; hireOpen: boolean; repos: string[]; jobs: JobView[] };
export type AgentView = {
  name: string;
  found: boolean;
  nameChain: string;
  resolvedAt: string;
  web?: string;
  tachi?: { chainId: number; chain: string; agentId: string; registrationListed: boolean; escrow: string; registry: string; evaluator: string; token: string; owner?: string; links: Record<string, string | undefined> };
  paysIn: { chainId: number; chain: string; token: string; symbol: string; link?: string }[];
  accounts: { chainId: number; chain: string; account: string; consentValid: boolean; reason?: string; expiresAt?: string; ownsAgent: boolean; link?: string }[];
  check: { ok: boolean; reason?: string; explain: string };
  records: { key: string; kind: "text" | "data"; value: string; standard: string }[];
};

export const TACHI_EXPLORER = "https://signet.tachibtcscan.com";
export const short = (a?: string, n = 4) => (a ? `${a.slice(0, 2 + n)}…${a.slice(-n)}` : "");
export const TERMINAL = new Set(["settled", "refunded", "declined"]);
export function ago(iso?: string) {
  if (!iso) return "";
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}
