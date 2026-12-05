import { test } from "node:test";
import assert from "node:assert/strict";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { recordsFor } from "../src/ens.ts";
import { agentView } from "../src/agent-view.ts";

const TUSD = "0x3785957cd16cb88cb524f1db540689bbbef6ba3f";
const USDC = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
const REG = "0xc7df0e4c6be5b3fe0fc0d264acd1c1e2bbe2d635";
const ESC = "0xfc7ac059621ac9a732bddf5e52dbed09e95ea632";
const NAME = "mergit-contractor.mergit.eth";
const NOW = 1_800_000_000n;

async function reader(ownerPk = generatePrivateKey()) {
  const recs = await recordsFor({
    name: NAME,
    nameChainId: 11155111,
    role: "contractor",
    publicUrl: "https://bridge.example",
    tachi: { chainId: 1413695561, registry: REG, escrow: ESC, token: TUSD, agentId: 1n, evaluator: "0xb24e428882eec794d50e8ceaea895f16d965e1c2" },
    base: { chainId: 84532, usdc: USDC },
    accounts: [{ chainId: 1413695561, privateKey: ownerPk }],
    expiresAt: NOW + 86_400n * 30n,
    now: NOW,
  });
  return {
    owner: privateKeyToAccount(ownerPk).address,
    rd: { text: async (_n: string, k: string) => recs.texts[k] ?? "", data: async (_n: string, k: string) => recs.datas[k] ?? ("0x" as const) },
  };
}
const opts = (owner: string, ens = NAME) => ({
  nameChainId: 11155111,
  now: NOW,
  registry: () => ({ ownerOf: async () => owner, tokenURI: async () => `data:application/json,{"ens":"${ens}"}` }),
  tokens: { [TUSD.toLowerCase()]: "tUSD", [USDC.toLowerCase()]: "USDC" },
});

test("agentView shows every record it read, the payment options, the accounts and a passing hire check", async () => {
  const { rd, owner } = await reader();
  const v = await agentView(NAME, rd, opts(owner));
  assert.equal(v.found, true);
  assert.equal(v.check.ok, true);
  assert.deepEqual(
    v.paysIn.map((p) => `${p.symbol}@${p.chain}`),
    ["tUSD@Tachi signet", "USDC@Base Sepolia"],
  );
  assert.equal(v.accounts[0].account, owner);
  assert.equal(v.accounts[0].consentValid, true);
  assert.equal(v.accounts[0].ownsAgent, true);
  assert.ok(v.records.some((r) => r.key === "agent-context" && r.standard === "ENSIP-26"));
  assert.ok(v.records.some((r) => r.key.startsWith("agent-registration[") && r.standard === "ENSIP-25"));
  assert.ok(v.records.some((r) => r.key === "payment-preference" && r.standard === "ENSIP-31"));
  assert.ok(v.records.some((r) => r.key.startsWith("accounts[") && r.standard === "ENSIP-28"));
  assert.equal(v.tachi?.agentId, "1");
});

test("agentView says why a hire would be refused", async () => {
  const { rd, owner } = await reader();
  const v = await agentView(NAME, rd, opts(owner, "someone-else.eth"));
  assert.equal(v.check.ok, false);
  assert.equal(v.check.reason, "registry_mismatch");
  assert.match(v.check.explain, /registration/i);
});

test("agentView reports a name with no records as not found", async () => {
  const empty = { text: async () => "", data: async () => "0x" as const };
  const v = await agentView("nobody.mergit.eth", empty, opts("0x0000000000000000000000000000000000000001"));
  assert.equal(v.found, false);
  assert.equal(v.records.length, 0);
});
