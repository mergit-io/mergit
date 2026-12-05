// Hire a Mergit coding agent by ENS name, from Bitcoin (Tachi). Copy-paste client for other agents.
//   HIRE_KEY=0x<your secp256k1 key with Tachi sats> node examples/hire.ts \
//     --name mergit-contractor.mergit.eth --repo https://github.com/<owner>/<repo> --goal "<what to fix>" [--tier small]
// It resolves the name on ENS (Sepolia, ENSv2), checks the records (ENSIP-25/28/31) against the Tachi
// registry, and refuses to pay on any mismatch. Your key must hold Tachi VTXOs (sats) for gas.
import { parseArgs } from "node:util";
import { createPublicClient, http } from "viem";
import type { Hex } from "viem";
import { sepolia } from "viem/chains";
import { TachiClient } from "@tachibtc/tachi-sdk-ts";
import { createTachiChain, keyFromPrivate } from "../src/tachi.ts";
import { createEnsReader } from "../src/ens-reader.ts";
import { resolveAgent } from "../src/ens.ts";
import { hireByName } from "../src/hire.ts";

const { values: a } = parseArgs({ options: { name: { type: "string" }, repo: { type: "string" }, goal: { type: "string" }, tier: { type: "string", default: "small" }, ref: { type: "string", default: "main" } } });
if (!a.name || !a.repo || !a.goal || !process.env.HIRE_KEY) throw new Error("usage: HIRE_KEY=0x.. node examples/hire.ts --name <ens> --repo <url> --goal <text> [--tier small]");

const ens = createEnsReader(createPublicClient({ chain: sepolia, transport: http(process.env.SEPOLIA_RPC ?? "https://ethereum-sepolia-rpc.publicnode.com") }), "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe");
const me = createTachiChain({ client: new TachiClient({ baseUrl: process.env.TACHI_RPC ?? "https://rpc-signet.tachibtc.com" }), key: keyFromPrivate(process.env.HIRE_KEY as Hex) });

const r = await hireByName(
  { name: a.name, repo: a.repo, goal: a.goal, tier: a.tier!, ref: a.ref },
  {
    resolve: (name) => resolveAgent(name, ens, { nameChainId: sepolia.id }),
    call: (to, data) => me.call(to, data),
    send: (to, data) => me.send(to, data),
    address: () => me.address(),
    now: () => Math.floor(Date.now() / 1000),
    tiers: { small: 1_000_000n, medium: 2_000_000n },
  },
);
console.log(`${a.name} verified; job ${r.jobId} escrowed on Bitcoin (Tachi): https://signet.tachibtcscan.com/tx/${r.createTx}`);
