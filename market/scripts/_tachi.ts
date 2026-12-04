// Shared setup for the Tachi scripts: config, operator key, chain client, contract artifacts.
import { readFileSync } from "node:fs";
import { TachiClient } from "@tachibtc/tachi-sdk-ts";
import type { Abi, Hex } from "viem";
import { loadConfig } from "../src/config.ts";
import { createTachiChain, loadOperatorKey } from "../src/tachi.ts";

export async function openTachi() {
  const cfg = loadConfig();
  const op = await loadOperatorKey(cfg.tachi.operatorWalletFile);
  const client = new TachiClient({ baseUrl: cfg.tachi.rpc });
  const tachi = createTachiChain({ client, key: op });
  return { cfg, client, tachi, op };
}

export function artifact(name: string): { abi: Abi; bytecode: Hex } {
  const a = JSON.parse(readFileSync(new URL(`../contracts/out/${name}.sol/${name}.json`, import.meta.url), "utf8"));
  return { abi: a.abi, bytecode: a.bytecode.object };
}
