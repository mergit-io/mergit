// Hire a Mergit agent by its ENS name, from Bitcoin (Tachi). Used by examples/hire.ts and the site's Hire button.
// Nothing about the agent is hard-coded: escrow, registry, token, agent id and evaluator all come from the name's
// records, and the hire is refused unless those records agree with the Tachi registry (verifyHire).
import { decodeFunctionResult, encodeFunctionData, maxUint256, parseAbi } from "viem";
import type { Address, Hex } from "viem";
import { verifyHire } from "./ens.ts";
import type { HireCheck, ResolvedAgent } from "./ens.ts";

export const HIRE_ABI = parseAbi([
  "function ownerOf(uint256) view returns (address)",
  "function tokenURI(uint256) view returns (string)",
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address,address) view returns (uint256)",
  "function faucet()",
  "function approve(address,uint256) returns (bool)",
  "function nextJobId() view returns (uint256)",
  "function createJob(uint256,address,uint256,uint64,string) returns (uint256)",
]);

export type HireInput = { name: string; repo: string; goal: string; tier: string; ref?: string; expiryHours?: number };
export type HireDeps = {
  resolve(name: string): Promise<ResolvedAgent>;
  call(to: Address, data: Hex): Promise<Hex>;
  send(to: Address, data: Hex): Promise<{ hash: string }>;
  address(): Address;
  now(): number;
  tiers: Record<string, bigint>;
};
export type HireResult = { jobId: bigint; createTx: string; escrow: Address; agentId: bigint; amount: bigint; expiry: bigint };

type FailReason = Extract<HireCheck, { ok: false }>["reason"];
export class HireRefused extends Error {
  readonly reason: FailReason;
  constructor(reason: FailReason) {
    super(`refusing to pay: ${reason}`);
    this.name = "HireRefused";
    this.reason = reason;
  }
}

export async function hireByName(i: HireInput, d: HireDeps): Promise<HireResult> {
  const amount = d.tiers[i.tier];
  if (amount === undefined) throw new Error(`unknown tier ${i.tier}`);
  const read = async <T>(to: Address, functionName: string, args: unknown[] = []): Promise<T> =>
    decodeFunctionResult({ abi: HIRE_ABI, functionName, data: await d.call(to, encodeFunctionData({ abi: HIRE_ABI, functionName, args } as never)) } as never) as T;
  const write = (to: Address, functionName: string, args: unknown[] = []) => d.send(to, encodeFunctionData({ abi: HIRE_ABI, functionName, args } as never));

  // 1. Find the agent by name.
  const agent = await d.resolve(i.name);
  if (!agent.tachi) throw new HireRefused("no_tachi_agent");
  const t = agent.tachi;

  // 2. Pay only if ENS and the Tachi registry agree.
  const check = await verifyHire(i.name, agent, { chainId: t.chainId, token: t.token }, {
    ownerOf: (id) => read<string>(t.registry, "ownerOf", [id]),
    tokenURI: (id) => read<string>(t.registry, "tokenURI", [id]),
  });
  if (!check.ok) throw new HireRefused(check.reason);

  // 3. Escrow: faucet if short, approve if short, createJob.
  const me = d.address();
  if ((await read<bigint>(t.token, "balanceOf", [me])) < amount) await write(t.token, "faucet");
  if ((await read<bigint>(t.token, "allowance", [me, t.escrow])) < amount) await write(t.token, "approve", [t.escrow, maxUint256]);
  const jobId = await read<bigint>(t.escrow, "nextJobId");
  const spec = JSON.stringify({ repo_url: i.repo, ref: i.ref ?? "main", goal: i.goal, tier: i.tier });
  const expiry = BigInt(d.now() + (i.expiryHours ?? 12) * 3600);
  const r = await write(t.escrow, "createJob", [t.agentId, t.evaluator, amount, expiry, spec]);
  return { jobId, createTx: r.hash, escrow: t.escrow, agentId: t.agentId, amount, expiry };
}
