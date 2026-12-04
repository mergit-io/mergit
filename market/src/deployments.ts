import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { Address } from "viem";

export type Deployed = { address: Address; tx: string };
export type TachiAgent = { name: string; tachiAgentId: string; runtimeKey: Address; payout: Address; baseAgentId?: string; tx: string };
export type Deployments = {
  network: "tachi-signet" | "base-sepolia";
  chainId: number;
  explorer: string;
  deployer: Address;
  contracts: Partial<Record<"TestUSD" | "AgentRegistry" | "ReceiptBook" | "JobEscrow", Deployed>>;
  wiring: Partial<Record<"setFeedbackWriter" | "setEscrow", string>>;
  agents: Record<string, TachiAgent>;
};

export function readDeployments(path: string): Deployments | undefined {
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Deployments) : undefined;
}
export function writeDeployments(path: string, d: Deployments): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(d, null, 2) + "\n");
}
