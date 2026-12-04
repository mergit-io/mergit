import { test } from "node:test";
import assert from "node:assert/strict";
import { secp256k1 } from "@noble/curves/secp256k1";
import { loadConfig } from "../src/config.ts";

// Deterministic fixture keys: find one even-Y and one odd-Y private key.
function keyWithParity(even: boolean): string {
  for (let i = 1; ; i++) {
    const priv = i.toString(16).padStart(64, "0");
    const pub = secp256k1.getPublicKey(priv, true);
    if ((pub[0] === 2) === even) return "0x" + priv;
  }
}
const EVEN = keyWithParity(true);
const EVEN2 = keyWithParity(true) === EVEN ? (() => { for (let i = 50; ; i++) { const p = i.toString(16).padStart(64, "0"); if (secp256k1.getPublicKey(p, true)[0] === 2) return "0x" + p; } })() : EVEN;
const ODD = keyWithParity(false);

function keysJson(bridge = EVEN, evaluator = EVEN2) {
  return JSON.stringify({
    bridge: { privateKey: bridge },
    evaluator: { privateKey: evaluator },
    "client-demo": { privateKey: ODD },
  });
}
const files = (content: string) => (p: string) => {
  if (p === "/k.json") return content;
  throw new Error("ENOENT " + p);
};

test("defaults equal the Global Constraints", () => {
  const c = loadConfig({ KEYS_FILE: "/k.json" }, files(keysJson()));
  assert.equal(c.tachi.chainId, 1413695561);
  assert.equal(c.tachi.chainId, 0x54434849);
  assert.equal(c.tachi.rpc, "https://rpc-signet.tachibtc.com");
  assert.equal(c.tachi.explorer, "https://signet.tachibtcscan.com");
  assert.equal(c.tachi.gasPrice, 1n);
  assert.equal(c.tachi.maxGasPerTx, 1_000_000n);
  assert.equal(c.base.chainId, 84532);
  assert.equal(c.base.rpc, "https://base-sepolia-rpc.publicnode.com");
  assert.equal(c.base.escrow, "0x3e06e2D35C9e2C578Dfa7303802376A9317a6FF6");
  assert.equal(c.base.receiptRegistry, "0xcEa0D8C96a270C529d774B00a2Be643679E3c2c2");
  assert.equal(c.base.identity, "0x72eAc041Ee897fF0385022639452fE08Dcd4B7D6");
  assert.equal(c.base.usdc, "0x036CbD53842c5426634e7929541eC2318f3dCF7e");
  assert.equal(c.uniswap.poolManager, "0x05E73354cFDd6745C338b50BcFDfA3Aa6fA03408");
  assert.equal(c.uniswap.universalRouter, "0x492e6456d9528771018deb9e87ef7750ef184104");
  assert.equal(c.uniswap.quoter, "0x5e6B8B8AFA7e5CEF6C09dd2A67aBA9FB12C75623");
  assert.equal(c.uniswap.stateView, "0x571291b572ed32ce6751a2cb2486ebee8defb9b4");
  assert.equal(c.uniswap.permit2, "0x000000000022D473030F116dDEE9F6B43aC78BA3");
  assert.equal(c.uniswap.slippageBps, 100n);
  assert.equal(c.uniswap.deadlineSec, 120);
  assert.deepEqual(c.tiers.small, { tusd: 1_000_000n, usdcBudget: 1_000_000n });
  assert.deepEqual(c.tiers.medium, { tusd: 2_000_000n, usdcBudget: 2_000_000n });
  assert.equal(c.jobs.minExpirySec, 6 * 3600);
  assert.equal(c.jobs.maxExpirySec, 72 * 3600);
  assert.equal(c.jobs.faucetAmount, 10_000_000n);
  assert.equal(c.jobs.minSats, 5000n);
  assert.equal(c.jobs.maxActive, 3);
  assert.equal(c.jobs.maxActivePerClient, 1);
  assert.equal(c.jobs.minBaseWei, 300_000_000_000_000n);
  assert.equal(c.mergit.api, "https://api.mergit.site");
  assert.equal(c.mergit.category, "bug-fix");
  assert.equal(c.escrowChain, "tachi");
});

test("env overrides a default", () => {
  const c = loadConfig({ KEYS_FILE: "/k.json", BASE_SEPOLIA_RPC: "http://x", ESCROW_CHAIN: "base-sepolia" }, files(keysJson()));
  assert.equal(c.base.rpc, "http://x");
  assert.equal(c.escrowChain, "base-sepolia");
});

test("missing KEYS_FILE throws naming the variable", () => {
  assert.throws(() => loadConfig({}, files(keysJson())), /KEYS_FILE/);
});

test("private keys never appear in JSON.stringify(cfg)", () => {
  const c = loadConfig({ KEYS_FILE: "/k.json" }, files(keysJson()));
  const s = JSON.stringify(c, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
  for (const k of [EVEN, EVEN2, ODD]) assert.ok(!s.toLowerCase().includes(k.slice(2).toLowerCase()), "leaked key");
  assert.match(c.keys.bridge.address, /^0x[0-9a-fA-F]{40}$/);
  assert.equal(c.keys.bridge.privateKey(), EVEN);
});

test("odd-Y bridge or evaluator key is refused", () => {
  assert.throws(() => loadConfig({ KEYS_FILE: "/k.json" }, files(keysJson(ODD, EVEN2))), /odd-Y.*bridge/);
  assert.throws(() => loadConfig({ KEYS_FILE: "/k.json" }, files(keysJson(EVEN, ODD))), /odd-Y.*evaluator/);
});
