// Deploy TestUSD, AgentRegistry, ReceiptBook and JobEscrow to Tachi signet and wire them.
// Idempotent: anything already in deployments/tachi-signet.json with code on chain is kept.
// Usage: forge build && node --env-file=.env scripts/deploy-tachi.ts
import { encodeDeployData, encodeFunctionData, decodeFunctionResult } from "viem";
import type { Address, Hex } from "viem";
import { readDeployments, writeDeployments } from "../src/deployments.ts";
import type { Deployments } from "../src/deployments.ts";
import { artifact, openTachi } from "./_tachi.ts";

const { cfg, client, tachi, op } = await openTachi();
const path = cfg.tachi.deploymentsFile;
const d: Deployments = readDeployments(path) ?? {
  network: "tachi-signet",
  chainId: cfg.tachi.chainId,
  explorer: cfg.tachi.explorer,
  deployer: op.address,
  contracts: {},
  wiring: {},
  agents: {},
};
console.log("operator", op.address, "sats", (await tachi.satsBalance()).toString());

async function hasCode(a?: Address) {
  if (!a) return false;
  return (await client.getEvmCode(a)).code !== "0x";
}
async function deploy(name: "TestUSD" | "AgentRegistry" | "ReceiptBook" | "JobEscrow", args: unknown[] = []) {
  if (await hasCode(d.contracts[name]?.address)) {
    console.log(name, "already at", d.contracts[name]!.address);
    return d.contracts[name]!.address;
  }
  const { abi, bytecode } = artifact(name);
  const r = await tachi.deploy(encodeDeployData({ abi, bytecode, args }) as Hex);
  d.contracts[name] = { address: r.address, tx: r.hash };
  writeDeployments(path, d);
  console.log(name, r.address, "gas", r.receipt.gas_used, `${cfg.tachi.explorer}/tx/${r.hash}`);
  return r.address;
}

const usd = await deploy("TestUSD");
const reg = await deploy("AgentRegistry");
const book = await deploy("ReceiptBook", [reg]);
const esc = await deploy("JobEscrow", [usd, reg, book]);

async function read(addr: Address, name: string, fn: string): Promise<Address> {
  const { abi } = artifact(name);
  const data = await tachi.call(addr, encodeFunctionData({ abi, functionName: fn }));
  return decodeFunctionResult({ abi, functionName: fn, data }) as Address;
}
const zero = "0x0000000000000000000000000000000000000000";
if ((await read(reg, "AgentRegistry", "feedbackWriter")) === zero) {
  const r = await tachi.send(reg, encodeFunctionData({ abi: artifact("AgentRegistry").abi, functionName: "setFeedbackWriter", args: [book] }));
  d.wiring.setFeedbackWriter = r.hash;
  writeDeployments(path, d);
  console.log("registry.setFeedbackWriter(book)", r.hash);
}
if ((await read(book, "ReceiptBook", "escrow")) === zero) {
  const r = await tachi.send(book, encodeFunctionData({ abi: artifact("ReceiptBook").abi, functionName: "setEscrow", args: [esc] }));
  d.wiring.setEscrow = r.hash;
  writeDeployments(path, d);
  console.log("book.setEscrow(escrow)", r.hash);
}
console.log("feedbackWriter", await read(reg, "AgentRegistry", "feedbackWriter"), "escrow", await read(book, "ReceiptBook", "escrow"));
console.log("sats left", (await tachi.satsBalance()).toString());
