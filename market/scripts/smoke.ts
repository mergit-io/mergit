// Live smoke test on Tachi signet: the client-demo key gets sats from the operator, takes tUSD
// from the faucet, approves the escrow and creates a small-tier job for mergit-contractor.
// Prints the job as read back from chain.
// Usage: node --env-file=.env scripts/smoke.ts [repo_url] [goal] [tier=small]
import { TachiClient } from "@tachibtc/tachi-sdk-ts";
import { encodeFunctionData, decodeFunctionResult, maxUint256 } from "viem";
import type { Address, Hex } from "viem";
import { readDeployments } from "../src/deployments.ts";
import { createTachiChain, keyFromPrivate } from "../src/tachi.ts";
import { artifact, openTachi } from "./_tachi.ts";

const { cfg, tachi: operator } = await openTachi();
const d = readDeployments(cfg.tachi.deploymentsFile)!;
const usd = d.contracts.TestUSD!.address;
const esc = d.contracts.JobEscrow!.address;
if (!cfg.keys.clientDemo) throw new Error("keys.client-demo missing");
const clientKey = keyFromPrivate(cfg.keys.clientDemo.privateKey());
const client = createTachiChain({ client: new TachiClient({ baseUrl: cfg.tachi.rpc }), key: clientKey });
const tusd = artifact("TestUSD").abi;
const escAbi = artifact("JobEscrow").abi;
const read = async (to: Address, abi: typeof tusd, functionName: string, args: unknown[] = []) =>
  decodeFunctionResult({ abi, functionName, data: await client.call(to, encodeFunctionData({ abi, functionName, args }) as Hex) });
const link = (h: string) => `${cfg.tachi.explorer}/tx/${h}`;

console.log("client-demo Tachi address", clientKey.address);
if ((await client.satsBalance()) < 20_000n) {
  // operator pays the client 30k sats as an extra output on a harmless read-like call (faucet for itself)
  const r = await operator.send(usd, encodeFunctionData({ abi: tusd, functionName: "balanceOf", args: [operator.address()] }) as Hex, {
    pay: [{ pubKeyHex: clientKey.pubKeyHex, sats: 30_000n }],
  });
  console.log("operator -> client 30000 sats", link(r.hash));
}
console.log("client sats", (await client.satsBalance()).toString());

const tierName = process.argv[4] ?? "small";
const amount = cfg.tiers[tierName].tusd;
if ((await read(usd, tusd, "balanceOf", [clientKey.address])) as bigint < amount) {
  console.log("faucet", link((await client.send(usd, encodeFunctionData({ abi: tusd, functionName: "faucet" }) as Hex)).hash));
}
if ((await read(usd, tusd, "allowance", [clientKey.address, esc])) as bigint < amount) {
  console.log("approve", link((await client.send(usd, encodeFunctionData({ abi: tusd, functionName: "approve", args: [esc, maxUint256] }) as Hex)).hash));
}
const repo = process.argv[2] ?? "https://github.com/OfficialAbhinavSingh/mergit-e2e-sandbox";
const goal = process.argv[3] ?? "Fix the failing test";
const spec = JSON.stringify({ repo_url: repo, ref: "main", goal, tier: tierName });
const contractor = BigInt(d.agents["mergit-contractor"].tachiAgentId);
const expiry = BigInt(Math.floor(Date.now() / 1000) + 6 * 3600 + 15 * 60);
const before = (await read(esc, escAbi, "nextJobId")) as bigint;
const r = await client.send(esc, encodeFunctionData({ abi: escAbi, functionName: "createJob", args: [contractor, cfg.keys.evaluator.address, amount, expiry, spec] }) as Hex);
console.log("createJob", before.toString(), link(r.hash));
const job = (await read(esc, escAbi, "jobs", [before])) as readonly unknown[];
console.log("job", before.toString(), { client: job[0], expiry: String(job[1]), state: ["None", "Funded", "Completed", "Rejected", "Expired"][Number(job[2])], evaluator: job[3], provider: String(job[4]), amount: String(job[5]) });
console.log("spec", await read(esc, escAbi, "specOf", [before]));
