// Hire a Mergit coding agent by ENS name, from Bitcoin (Tachi). Copy-paste client for other agents.
//   HIRE_KEY=0x<your secp256k1 key with Tachi sats> node examples/hire.ts \
//     --name mergit-contractor.mergit.eth --repo https://github.com/<owner>/<repo> --goal "<what to fix>" [--tier small]
// It resolves the name on ENS (Sepolia, ENSv2), checks the records (ENSIP-25/28/31) against the Tachi
// registry, and refuses to pay on any mismatch. Your key must hold Tachi VTXOs (sats) for gas.
import { parseArgs } from "node:util";
import { createPublicClient, http, encodeFunctionData, decodeFunctionResult, parseAbi, maxUint256 } from "viem";
import type { Address, Hex } from "viem";
import { sepolia } from "viem/chains";
import { TachiClient } from "@tachibtc/tachi-sdk-ts";
import { createTachiChain, keyFromPrivate } from "../src/tachi.ts";
import { createEnsReader } from "../src/ens-reader.ts";
import { resolveAgent, verifyHire } from "../src/ens.ts";

const { values: a } = parseArgs({ options: { name: { type: "string" }, repo: { type: "string" }, goal: { type: "string" }, tier: { type: "string", default: "small" }, ref: { type: "string", default: "main" } } });
if (!a.name || !a.repo || !a.goal || !process.env.HIRE_KEY) throw new Error("usage: HIRE_KEY=0x.. node examples/hire.ts --name <ens> --repo <url> --goal <text> [--tier small]");
const TIERS: Record<string, bigint> = { small: 1_000_000n, medium: 2_000_000n };

// 1. Find: resolve the agent by name (no hard-coded addresses past this point).
const ens = createEnsReader(createPublicClient({ chain: sepolia, transport: http(process.env.SEPOLIA_RPC ?? "https://ethereum-sepolia-rpc.publicnode.com") }), "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe");
const agent = await resolveAgent(a.name, ens, { nameChainId: sepolia.id });
if (!agent.tachi) throw new Error(`${a.name} lists no Tachi agent`);
const t = agent.tachi;
const me = createTachiChain({ client: new TachiClient({ baseUrl: process.env.TACHI_RPC ?? "https://rpc-signet.tachibtc.com" }), key: keyFromPrivate(process.env.HIRE_KEY as Hex) });
const read = async (to: Address, sig: string, fn: string, args: unknown[] = []) => {
  const abi = parseAbi([sig]);
  return decodeFunctionResult({ abi, functionName: fn, data: await me.call(to, encodeFunctionData({ abi, functionName: fn, args } as never)) } as never) as never;
};

// 2. Verify: pay only if ENS and the Tachi registry agree.
const check = await verifyHire(a.name, agent, { chainId: t.chainId, token: t.token }, {
  ownerOf: (id) => read(t.registry, "function ownerOf(uint256) view returns (address)", "ownerOf", [id]),
  tokenURI: (id) => read(t.registry, "function tokenURI(uint256) view returns (string)", "tokenURI", [id]),
});
if (!check.ok) throw new Error(`refusing to pay ${a.name}: ${check.reason}`);
console.log(`${a.name} verified: Tachi agent ${t.agentId}, escrow ${t.escrow}, pays in tUSD on chain ${t.chainId}`);

// 3. Pay: faucet if short, approve, createJob.
const amount = TIERS[a.tier!];
if ((await read(t.token, "function balanceOf(address) view returns (uint256)", "balanceOf", [me.address()])) < amount)
  await me.send(t.token, encodeFunctionData({ abi: parseAbi(["function faucet()"]), functionName: "faucet" }));
if ((await read(t.token, "function allowance(address,address) view returns (uint256)", "allowance", [me.address(), t.escrow])) < amount)
  await me.send(t.token, encodeFunctionData({ abi: parseAbi(["function approve(address,uint256) returns (bool)"]), functionName: "approve", args: [t.escrow, maxUint256] }));
const escAbi = parseAbi(["function nextJobId() view returns (uint256)", "function createJob(uint256,address,uint256,uint64,string) returns (uint256)"]);
const id = await read(t.escrow, "function nextJobId() view returns (uint256)", "nextJobId");
const spec = JSON.stringify({ repo_url: a.repo, ref: a.ref, goal: a.goal, tier: a.tier });
const expiry = BigInt(Math.floor(Date.now() / 1000) + 12 * 3600);
const r = await me.send(t.escrow, encodeFunctionData({ abi: escAbi, functionName: "createJob", args: [t.agentId, t.evaluator, amount, expiry, spec] }));
console.log(`job ${id} escrowed on Bitcoin (Tachi): https://signet.tachibtcscan.com/tx/${r.hash}`);
if (agent.web) console.log(`follow it: ${agent.web.replace(/\/jobs$/, "")}/jobs/${id}`);
