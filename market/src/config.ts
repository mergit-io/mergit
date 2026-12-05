import { readFileSync } from "node:fs";
import { secp256k1 } from "@noble/curves/secp256k1";
import { privateKeyToAddress } from "viem/accounts";
import type { Address, Hex } from "viem";

/** A key whose secret never serialises: JSON.stringify sees only the address. */
export type Key = { readonly address: Address; privateKey(): Hex; toJSON(): { address: Address } };

function makeKey(name: string, priv: string, requireEvenY: boolean): Key {
  if (!/^0x[0-9a-fA-F]{64}$/.test(priv)) throw new Error(`keys.${name}.privateKey is not a 32-byte hex key`);
  const pk = priv as Hex;
  if (requireEvenY && secp256k1.getPublicKey(pk.slice(2), true)[0] !== 2) {
    // On Tachi the EVM address derives from the x-only key, which matches Ethereum only for even Y.
    throw new Error(`odd-Y key refused for ${name}: its Tachi address would differ from its Ethereum address`);
  }
  const address = privateKeyToAddress(pk);
  return Object.freeze({ address, privateKey: () => pk, toJSON: () => ({ address }) });
}

export type Tier = { tusd: bigint; usdcBudget: bigint };
export type Config = ReturnType<typeof loadConfig>;

export function loadConfig(env: Record<string, string | undefined> = process.env, readFile: (p: string) => string = (p) => readFileSync(p, "utf8")) {
  const keysFile = env.KEYS_FILE;
  if (!keysFile) throw new Error("KEYS_FILE is not set (path to keys.json with bridge, evaluator, client-demo)");
  const raw = JSON.parse(readFile(keysFile));
  const need = (n: string) => {
    const pk = raw?.[n]?.privateKey;
    if (!pk) throw new Error(`keys.${n}.privateKey missing in KEYS_FILE`);
    return pk as string;
  };
  const keys = {
    bridge: makeKey("bridge", need("bridge"), true),
    evaluator: makeKey("evaluator", need("evaluator"), true),
    clientDemo: raw?.["client-demo"]?.privateKey ? makeKey("client-demo", raw["client-demo"].privateKey, false) : undefined,
  };
  const escrowChain = (env.ESCROW_CHAIN ?? "tachi") as "tachi" | "base-sepolia";
  if (escrowChain !== "tachi" && escrowChain !== "base-sepolia") throw new Error(`ESCROW_CHAIN must be tachi or base-sepolia`);

  return {
    escrowChain,
    keys,
    tachi: {
      chainId: 1413695561, // 0x54434849 "TCHI"
      rpc: env.TACHI_RPC ?? "https://rpc-signet.tachibtc.com",
      explorer: env.TACHI_EXPLORER ?? "https://signet.tachibtcscan.com",
      gasPrice: 1n, // millisat per gas
      maxGasPerTx: 1_000_000n,
      operatorWalletFile: env.TACHI_OPERATOR_WALLET ?? `${env.HOME ?? ""}/.config/mergit-market/signet-wallet.json`,
      deploymentsFile: env.TACHI_DEPLOYMENTS ?? "deployments/tachi-signet.json",
    },
    base: {
      chainId: 84532,
      rpc: env.BASE_SEPOLIA_RPC ?? "https://base-sepolia-rpc.publicnode.com",
      explorer: "https://sepolia.basescan.org",
      escrow: "0x3e06e2D35C9e2C578Dfa7303802376A9317a6FF6" as Address,
      receiptRegistry: "0xcEa0D8C96a270C529d774B00a2Be643679E3c2c2" as Address,
      identity: "0x72eAc041Ee897fF0385022639452fE08Dcd4B7D6" as Address,
      usdc: "0x036CbD53842c5426634e7929541eC2318f3dCF7e" as Address,
    },
    uniswap: {
      poolManager: "0x05E73354cFDd6745C338b50BcFDfA3Aa6fA03408" as Address,
      universalRouter: "0x492e6456d9528771018deb9e87ef7750ef184104" as Address,
      quoter: "0x5e6B8B8AFA7e5CEF6C09dd2A67aBA9FB12C75623" as Address,
      stateView: "0x571291b572ed32ce6751a2cb2486ebee8defb9b4" as Address,
      permit2: "0x000000000022D473030F116dDEE9F6B43aC78BA3" as Address,
      slippageBps: 100n,
      deadlineSec: 120,
    },
    mergit: {
      api: env.MERGIT_API ?? "https://api.mergit.site",
      gateway: env.MERGIT_GATEWAY ?? "https://gateway.mergit.site",
      app: env.MERGIT_APP ?? "https://app.mergit.site",
      appDomain: env.MERGIT_APP_DOMAIN ?? "app.mergit.site",
      category: env.MERGIT_CATEGORY ?? "bug-fix",
    },
    // tusd is what the client escrows on Tachi; usdcBudget is the Mergit plan budget the bridge funds on Base.
    // Mergit's planner splits a goal into 3 to 6 tasks and divides the budget unevenly, and its cheapest agent
    // averages about 0.17 USDC a task, so budgets under ~3 USDC leave some task with no agent that fits.
    // Unspent budget comes back to the bridge when the plan finishes.
    tiers: {
      small: { tusd: 1_000_000n, usdcBudget: 3_000_000n },
      medium: { tusd: 2_000_000n, usdcBudget: 5_000_000n },
    } as Record<string, Tier>,
    jobs: {
      minExpirySec: 6 * 3600,
      maxExpirySec: 72 * 3600,
      minRemainingSec: 4 * 3600,
      faucetAmount: 10_000_000n,
      minSats: 5000n,
      maxActive: 3,
      maxActivePerClient: 1,
      minBaseWei: 300_000_000_000_000n, // 0.0003 ETH: about one medium job's swap plus gas
      pollMs: 20_000,
    },
    storePath: env.STORE_PATH ?? "data/jobs.sqlite",
    publicUrl: env.PUBLIC_URL ?? "http://localhost:8787",
    port: Number(env.PORT ?? 8787),
  };
}
