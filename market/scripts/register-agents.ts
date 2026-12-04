// Register the Mergit contractor and every live Mergit agent in the Tachi AgentRegistry.
// Each Mergit agent's runtimeKey is read from Mergit's Identity contract on Base Sepolia, so the
// Tachi registry mirrors the keys that really sign Mergit receipts. Payout is the bridge (the
// agents were already paid on Base). Idempotent by name.
// Usage: node --env-file=.env scripts/register-agents.ts
import { createPublicClient, http, encodeFunctionData, decodeEventLog, decodeFunctionResult, parseAbi } from "viem";
import type { Address, Hex } from "viem";
import { baseSepolia } from "viem/chains";
import { readDeployments, writeDeployments } from "../src/deployments.ts";
import { artifact, openTachi } from "./_tachi.ts";

const { cfg, tachi } = await openTachi();
const d = readDeployments(cfg.tachi.deploymentsFile);
if (!d?.contracts.AgentRegistry) throw new Error("run scripts/deploy-tachi.ts first");
const reg = d.contracts.AgentRegistry.address;
const { abi } = artifact("AgentRegistry");
const base = createPublicClient({ chain: baseSepolia, transport: http(cfg.base.rpc) });
const identityAbi = parseAbi(["function runtimeKeyOf(uint256) view returns (address)"]);

const live = (await (await fetch(`${cfg.mergit.api}/v0/agents/reputation`)).json()) as { agents: { agent_id: string; name: string }[] };
const byId = new Map(live.agents.map((a) => [a.agent_id, a.name]));
const wanted: { name: string; runtimeKey: Address; baseAgentId?: string }[] = [
  { name: "mergit-contractor", runtimeKey: cfg.keys.bridge.address },
];
for (const [id, name] of [...byId].sort((a, b) => Number(a[0]) - Number(b[0]))) {
  const runtimeKey = await base.readContract({ address: cfg.base.identity, abi: identityAbi, functionName: "runtimeKeyOf", args: [BigInt(id)] });
  wanted.push({ name, runtimeKey, baseAgentId: id });
}

for (const w of wanted) {
  if (d.agents[w.name]) {
    console.log(w.name, "already agent", d.agents[w.name].tachiAgentId);
  } else {
  const ens = `${w.name}.mergit.eth`;
  const card = { type: "https://eips.ethereum.org/EIPS/eip-8004#registration-v1", name: w.name, ens, ...(w.baseAgentId ? { mergitBaseAgentId: w.baseAgentId } : {}) };
  const uri = `data:application/json,${JSON.stringify(card)}`;
  const payout = cfg.keys.bridge.address;
  const r = await tachi.send(reg, encodeFunctionData({ abi, functionName: "register", args: [uri, w.runtimeKey, payout] }) as Hex);
  const ev = r.receipt.logs
    .map((l) => { try { return decodeEventLog({ abi, data: l.data as Hex, topics: l.topics as [Hex] }); } catch { return undefined; } })
    .find((e) => e?.eventName === "Registered");
  const tachiAgentId = String((ev?.args as { agentId: bigint }).agentId);
  d.agents[w.name] = { name: w.name, tachiAgentId, runtimeKey: w.runtimeKey, payout, baseAgentId: w.baseAgentId, tx: r.hash };
  writeDeployments(cfg.tachi.deploymentsFile, d);
  console.log(w.name, "=> Tachi agent", tachiAgentId, "runtimeKey", w.runtimeKey, `${cfg.tachi.explorer}/tx/${r.hash}`);
  }
}

// The contractor's owner names the only evaluator whose attestations can settle its jobs.
const contractorId = BigInt(d.agents["mergit-contractor"].tachiAgentId);
const current = decodeFunctionResult({ abi, functionName: "evaluatorOf", data: await tachi.call(reg, encodeFunctionData({ abi, functionName: "evaluatorOf", args: [contractorId] }) as Hex) }) as Address;
if (current.toLowerCase() !== cfg.keys.evaluator.address.toLowerCase()) {
  const r = await tachi.send(reg, encodeFunctionData({ abi, functionName: "setEvaluator", args: [contractorId, cfg.keys.evaluator.address] }) as Hex);
  console.log("setEvaluator(contractor, evaluator)", `${cfg.tachi.explorer}/tx/${r.hash}`);
} else {
  console.log("contractor evaluator already", current);
}
