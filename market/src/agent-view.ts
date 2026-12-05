// One agent as the site shows it: every ENS record read live, what it accepts as payment, which accounts act for
// it, and whether a hire would be paid. Nothing here is cached or hard-coded; the caller owns caching.
import { verifyHire } from "./ens.ts";
import type { RecordReader, RegistryReader, ResolvedAgent } from "./ens.ts";
import { resolveAgent } from "./ens.ts";

export const CHAINS: Record<number, { name: string; explorer?: string }> = {
  1413695561: { name: "Tachi signet", explorer: "https://signet.tachibtcscan.com" },
  84532: { name: "Base Sepolia", explorer: "https://sepolia.basescan.org" },
  11155111: { name: "Sepolia", explorer: "https://sepolia.etherscan.io" },
};

const EXPLAIN: Record<string, string> = {
  chain_not_preferred: "The name's payment-preference does not list the token the escrow takes.",
  no_tachi_agent: "The name does not link to an agent registration on Tachi.",
  account_not_owned_by_name: "The agent's owner on Tachi is not one of the name's accounts.",
  consent_expired: "The owner's signed consent on the name has expired.",
  registry_mismatch: "The agent's registration on Tachi does not name this ENS name.",
};

function standardOf(key: string): string {
  if (key.startsWith("agent-registration[")) return "ENSIP-25";
  if (key === "agent-context" || key.startsWith("agent-endpoint[")) return "ENSIP-26";
  if (key === "payment-preference") return "ENSIP-31";
  if (key === "accounts-chains" || key.startsWith("accounts[")) return "ENSIP-28";
  return "";
}

export type AgentViewOptions = {
  nameChainId: number;
  now?: bigint;
  registry: (r: NonNullable<ResolvedAgent["tachi"]>) => RegistryReader;
  tokens: Record<string, string>; // lowercase address -> symbol
};

export async function agentView(name: string, rd: RecordReader, o: AgentViewOptions) {
  const seen: { key: string; kind: "text" | "data"; value: string; standard: string }[] = [];
  const rec: RecordReader = {
    text: async (n, k) => {
      const v = await rd.text(n, k);
      if (v) seen.push({ key: k, kind: "text", value: v, standard: standardOf(k) });
      return v;
    },
    data: async (n, k) => {
      const v = await rd.data(n, k);
      if (v && v !== "0x") seen.push({ key: k, kind: "data", value: v, standard: standardOf(k) });
      return v;
    },
  };
  const r = await resolveAgent(name, rec, { nameChainId: o.nameChainId, now: o.now });
  const found = seen.length > 0;
  const t = r.tachi;

  let owner: string | undefined;
  let check: { ok: boolean; reason?: string; explain: string } = { ok: false, reason: "no_tachi_agent", explain: EXPLAIN.no_tachi_agent };
  if (t) {
    const reg = o.registry(t);
    const ownerOnce = reg.ownerOf(t.agentId).then((x) => (owner = x));
    const c = await verifyHire(name, r, { chainId: t.chainId, token: t.token }, { ownerOf: () => ownerOnce, tokenURI: (id) => reg.tokenURI(id) });
    check = c.ok
      ? { ok: true, explain: "The records agree with the Tachi registry: a hire by this name would be paid." }
      : { ok: false, reason: c.reason, explain: EXPLAIN[c.reason] ?? c.reason };
    await ownerOnce.catch(() => undefined);
  }

  const addr = (chainId: number, a: string) => {
    const ex = CHAINS[chainId]?.explorer;
    return ex ? `${ex}/address/${a}` : undefined;
  };
  return {
    name,
    found,
    nameChain: CHAINS[o.nameChainId]?.name ?? String(o.nameChainId),
    resolvedAt: new Date().toISOString(),
    web: r.web,
    tachi: t && {
      chainId: t.chainId,
      chain: CHAINS[t.chainId]?.name ?? String(t.chainId),
      agentId: t.agentId.toString(),
      registrationListed: t.registrationListed,
      escrow: t.escrow,
      registry: t.registry,
      evaluator: t.evaluator,
      token: t.token,
      owner,
      links: { escrow: addr(t.chainId, t.escrow), registry: addr(t.chainId, t.registry), evaluator: addr(t.chainId, t.evaluator), token: addr(t.chainId, t.token), owner: owner && addr(t.chainId, owner) },
    },
    paysIn: r.paysIn.map((p) => ({ chainId: p.chainId, chain: CHAINS[p.chainId]?.name ?? String(p.chainId), token: p.token, symbol: o.tokens[p.token.toLowerCase()] ?? "token", link: addr(p.chainId, p.token) })),
    accounts: Object.entries(r.accounts).flatMap(([cid, list]) =>
      list.map((a) => ({
        chainId: Number(cid),
        chain: CHAINS[Number(cid)]?.name ?? cid,
        account: a.account,
        consentValid: a.consentValid,
        reason: a.reason,
        expiresAt: a.expiresAt > 0n ? new Date(Number(a.expiresAt) * 1000).toISOString() : undefined,
        ownsAgent: !!owner && !!t && Number(cid) === t.chainId && owner.toLowerCase() === a.account.toLowerCase(),
        link: addr(Number(cid), a.account),
      })),
    ),
    check,
    records: seen,
  };
}
export type AgentView = Awaited<ReturnType<typeof agentView>>;
