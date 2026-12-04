// ENS: how other agents find, verify and hire the Mergit contractor by name.
//  - ENSIP-25 agent-registration[<ERC-7930 registry>][<id>] = "1" links the name to its ERC-8004 entry
//    in the Tachi AgentRegistry (and Base Identity for the coders).
//  - ENSIP-26 agent-context / agent-endpoint[...] say where to hire it.
//  - ENSIP-31 payment-preference (data) says what it accepts: tUSD on Tachi, USDC on Base.
//  - ENSIP-28 accounts[<chain>] + accounts[<chain>][<account>] (data) list the accounts that act for
//    the name, each with an EIP-712 consent signed by that account's own key.
// The hire client resolves all of this live and refuses to pay unless verifyHire passes.
import { encodeAbiParameters, decodeAbiParameters, parseAbiParameters, recoverTypedDataAddress, getAddress, isAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import type { Address, Hex } from "viem";
import { erc7930Address, agentRegistrationKey } from "./ensip25.ts";

export const CONSENT_TYPEHASH = "0x8dff32c14409d396587044aa7663b77f60b1d374ec13710f3f0acdc3a810a94d";
const CONSENT_TYPES = {
  Consent: [
    { name: "node", type: "bytes32" },
    { name: "accountChainId", type: "uint256" },
    { name: "account", type: "address" },
    { name: "expiresAt", type: "uint256" },
  ],
} as const;
const TWO_YEARS = 2n * 365n * 86_400n;

export type Asset = { chainId: number; token: Address };

// ---------- ENSIP-31 ----------
export function paymentPreference(entries: Asset[]): Hex {
  return `0x${entries.map((e) => erc7930Address(e.chainId, e.token).slice(2)).join("")}` as Hex;
}
export function parsePaymentPreference(v: Hex): Asset[] {
  const b = v.slice(2);
  const out: Asset[] = [];
  let i = 0;
  while (i < b.length) {
    const version = b.slice(i, i + 4);
    const chainType = b.slice(i + 4, i + 8);
    const refLen = parseInt(b.slice(i + 8, i + 10), 16) * 2;
    const ref = b.slice(i + 10, i + 10 + refLen);
    const addrLen = parseInt(b.slice(i + 10 + refLen, i + 12 + refLen), 16) * 2;
    const addr = b.slice(i + 12 + refLen, i + 12 + refLen + addrLen);
    if (version !== "0001" || chainType !== "0000" || addrLen !== 40) throw new Error("payment-preference: unsupported ERC-7930 entry");
    out.push({ chainId: parseInt(ref, 16), token: `0x${addr}` as Address });
    i += 12 + refLen + addrLen;
  }
  return out;
}

// ---------- ENSIP-28 ----------
export const accountsValue = (accounts: Address[]): Hex => encodeAbiParameters(accounts.map(() => ({ type: "address" })), accounts);
export const accountsChainsValue = (chainIds: number[]): Hex => encodeAbiParameters(chainIds.map(() => ({ type: "uint256" })), chainIds.map(BigInt));
export const proofKey = (chainId: number, account: string) => `accounts[${chainId}][${account.toLowerCase()}]`;

type ConsentArgs = { node: Hex; accountChainId: number; account: Address; nameChainId: number; expiresAt: bigint };
export function signConsent(privateKey: Hex, a: ConsentArgs): Promise<Hex> {
  return privateKeyToAccount(privateKey).signTypedData({
    domain: { name: "ENS Name Owned Accounts", version: "1", chainId: a.nameChainId },
    types: CONSENT_TYPES,
    primaryType: "Consent",
    message: { node: a.node, accountChainId: BigInt(a.accountChainId), account: a.account, expiresAt: a.expiresAt },
  });
}
/** The value for accounts[<chain>][<account>]: abi.encode(uint256 expiresAt, bytes signature), signed by the account's own key. */
export async function consentProof(privateKey: Hex, a: Omit<ConsentArgs, "account"> & { now?: bigint }): Promise<Hex> {
  const now = a.now ?? BigInt(Math.floor(Date.now() / 1000));
  if (a.expiresAt <= now || a.expiresAt - now > TWO_YEARS) throw new Error("consent expiresAt must be in the future and at most two years away");
  const account = privateKeyToAccount(privateKey).address;
  const sig = await signConsent(privateKey, { ...a, account });
  return encodeAbiParameters(parseAbiParameters("uint256, bytes"), [a.expiresAt, sig]);
}

// ---------- records ----------
export type RecordsInput = {
  name: string;
  nameChainId: number;
  role: "contractor" | "coder";
  publicUrl: string;
  tachi: { chainId: number; registry: Address; escrow: Address; token: Address; agentId: bigint; evaluator: Address };
  base: { chainId: number; usdc: Address; identity?: Address; baseAgentId?: bigint };
  accounts: { chainId: number; privateKey: Hex }[];
  expiresAt: bigint;
  now?: bigint;
};

export async function recordsFor(r: RecordsInput): Promise<{ texts: Record<string, string>; datas: Record<string, Hex> }> {
  const { namehash } = await import("viem");
  const node = namehash(r.name);
  const texts: Record<string, string> = {
    [agentRegistrationKey(r.tachi.registry, r.tachi.chainId, r.tachi.agentId)]: "1",
    "agent-context": JSON.stringify({
      role: r.role,
      hire: "createJob on tachi.escrow, provider = tachi.agentId, evaluator = tachi.evaluator; spec JSON {repo_url, ref, goal, tier}",
      tachi: { chainId: r.tachi.chainId, escrow: r.tachi.escrow, registry: r.tachi.registry, agentId: r.tachi.agentId.toString(), evaluator: r.tachi.evaluator, token: r.tachi.token },
      jobs: `${r.publicUrl}/jobs`,
      card: `${r.publicUrl}/.well-known/agent.json`,
    }),
    "agent-endpoint[web]": `${r.publicUrl}/jobs`,
    "agent-endpoint[tachi-escrow]": erc7930Address(r.tachi.chainId, r.tachi.escrow),
  };
  if (r.base.identity && r.base.baseAgentId !== undefined) texts[agentRegistrationKey(r.base.identity, r.base.chainId, r.base.baseAgentId)] = "1";
  const datas: Record<string, Hex> = {
    "payment-preference": paymentPreference([
      { chainId: r.tachi.chainId, token: r.tachi.token },
      { chainId: r.base.chainId, token: r.base.usdc },
    ]),
  };
  const byChain = new Map<number, Hex[]>();
  for (const a of r.accounts) byChain.set(a.chainId, [...(byChain.get(a.chainId) ?? []), a.privateKey]);
  datas["accounts-chains"] = accountsChainsValue([...byChain.keys()]);
  for (const [chainId, keys] of byChain) {
    const addrs = keys.map((k) => privateKeyToAccount(k).address);
    datas[`accounts[${chainId}]`] = accountsValue(addrs);
    for (const k of keys) {
      datas[proofKey(chainId, privateKeyToAccount(k).address)] = await consentProof(k, { node, accountChainId: chainId, nameChainId: r.nameChainId, expiresAt: r.expiresAt, now: r.now });
    }
  }
  return { texts, datas };
}

// ---------- resolution ----------
export type RecordReader = { text(name: string, key: string): Promise<string>; data(name: string, key: string): Promise<Hex> };
export type ResolvedAccount = { account: Address; expiresAt: bigint; consentValid: boolean; reason?: "consent_expired" | "bad_signature" | "missing" };
export type ResolvedAgent = {
  name: string;
  tachi?: { chainId: number; escrow: Address; registry: Address; agentId: bigint; evaluator: Address; token: Address; registrationListed: boolean };
  paysIn: Asset[];
  accounts: Record<number, ResolvedAccount[]>;
  web?: string;
};

export async function resolveAgent(name: string, rd: RecordReader, o: { now?: bigint; nameChainId: number }): Promise<ResolvedAgent> {
  const { namehash } = await import("viem");
  const now = o.now ?? BigInt(Math.floor(Date.now() / 1000));
  const node = namehash(name);
  const out: ResolvedAgent = { name, paysIn: [], accounts: {} };
  const ctxRaw = await rd.text(name, "agent-context");
  if (ctxRaw) {
    const c = JSON.parse(ctxRaw);
    if (c.tachi && isAddress(c.tachi.escrow) && isAddress(c.tachi.registry)) {
      const agentId = BigInt(c.tachi.agentId);
      const listed = (await rd.text(name, agentRegistrationKey(c.tachi.registry, Number(c.tachi.chainId), agentId))) === "1";
      out.tachi = { chainId: Number(c.tachi.chainId), escrow: getAddress(c.tachi.escrow), registry: getAddress(c.tachi.registry), agentId, evaluator: getAddress(c.tachi.evaluator), token: getAddress(c.tachi.token), registrationListed: listed };
    }
  }
  out.web = (await rd.text(name, "agent-endpoint[web]")) || undefined;
  const pp = await rd.data(name, "payment-preference");
  if (pp && pp !== "0x") out.paysIn = parsePaymentPreference(pp);
  const chainsRaw = await rd.data(name, "accounts-chains");
  const chains = chainsRaw && chainsRaw !== "0x" ? chunk32(chainsRaw).map((w) => Number(BigInt(w))) : [];
  for (const chainId of chains) {
    const listRaw = await rd.data(name, `accounts[${chainId}]`);
    const accts = listRaw && listRaw !== "0x" ? chunk32(listRaw).map((w) => getAddress(`0x${w.slice(-40)}`)) : [];
    out.accounts[chainId] = [];
    for (const account of accts) {
      const proof = await rd.data(name, proofKey(chainId, account));
      if (!proof || proof === "0x") {
        out.accounts[chainId].push({ account, expiresAt: 0n, consentValid: false, reason: "missing" });
        continue;
      }
      const [expiresAt, sig] = decodeAbiParameters(parseAbiParameters("uint256, bytes"), proof);
      if (expiresAt === 0n || now >= expiresAt || expiresAt - now > TWO_YEARS) {
        out.accounts[chainId].push({ account, expiresAt, consentValid: false, reason: "consent_expired" });
        continue;
      }
      // EOA path (ENSIP-28 step 4.2); our accounts are EOAs. Contract accounts would need ERC-1271.
      const signer = await recoverTypedDataAddress({
        domain: { name: "ENS Name Owned Accounts", version: "1", chainId: o.nameChainId },
        types: CONSENT_TYPES,
        primaryType: "Consent",
        message: { node, accountChainId: BigInt(chainId), account, expiresAt },
        signature: sig,
      }).catch(() => undefined);
      const ok = !!signer && signer.toLowerCase() === account.toLowerCase();
      out.accounts[chainId].push({ account, expiresAt, consentValid: ok, reason: ok ? undefined : "bad_signature" });
    }
  }
  return out;
}

function chunk32(h: Hex): string[] {
  const b = h.slice(2);
  const out: string[] = [];
  for (let i = 0; i + 64 <= b.length; i += 64) out.push(`0x${b.slice(i, i + 64)}`);
  return out;
}

export type RegistryReader = { ownerOf(id: bigint): Promise<string>; tokenURI(id: bigint): Promise<string> };
export type HireCheck = { ok: true } | { ok: false; reason: "chain_not_preferred" | "no_tachi_agent" | "account_not_owned_by_name" | "consent_expired" | "registry_mismatch" };

/** Pay only if: the chosen asset is in payment-preference, the agent's on-chain owner is an ENSIP-28
 *  account of this name with a valid consent, and the agent's registration file names this ENS name. */
export async function verifyHire(name: string, r: ResolvedAgent, pay: Asset, reg: RegistryReader): Promise<HireCheck> {
  if (!r.paysIn.some((p) => p.chainId === pay.chainId && p.token.toLowerCase() === pay.token.toLowerCase())) return { ok: false, reason: "chain_not_preferred" };
  if (!r.tachi || !r.tachi.registrationListed) return { ok: false, reason: "no_tachi_agent" };
  // the asset must also be what the Tachi escrow actually takes
  if (pay.chainId !== r.tachi.chainId || pay.token.toLowerCase() !== r.tachi.token.toLowerCase()) return { ok: false, reason: "chain_not_preferred" };
  const owner = (await reg.ownerOf(r.tachi.agentId)).toLowerCase();
  const listed = (r.accounts[r.tachi.chainId] ?? []).find((a) => a.account.toLowerCase() === owner);
  if (!listed) return { ok: false, reason: "account_not_owned_by_name" };
  if (!listed.consentValid) return { ok: false, reason: listed.reason === "consent_expired" ? "consent_expired" : "account_not_owned_by_name" };
  const uri = await reg.tokenURI(r.tachi.agentId);
  const card = uri.startsWith("data:application/json,") ? safeJson(decodeURIComponent(uri.slice("data:application/json,".length))) : undefined;
  if (!card || typeof card.ens !== "string" || card.ens.toLowerCase() !== name.toLowerCase()) return { ok: false, reason: "registry_mismatch" };
  return { ok: true };
}
const safeJson = (s: string): Record<string, unknown> | undefined => {
  try {
    return JSON.parse(s);
  } catch {
    return undefined;
  }
};
