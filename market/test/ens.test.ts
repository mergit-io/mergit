import { test } from "node:test";
import assert from "node:assert/strict";
import { keccak256, toHex, namehash, decodeAbiParameters, parseAbiParameters } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import {
  paymentPreference,
  parsePaymentPreference,
  accountsValue,
  accountsChainsValue,
  proofKey,
  signConsent,
  consentProof,
  recordsFor,
  resolveAgent,
  verifyHire,
  CONSENT_TYPEHASH,
} from "../src/ens.ts";

const TUSD = "0x71891681f088817f781c93a301b7c274333e968a";
const USDC = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
const REG = "0xf81bb015fa743900838e5dfc1eafef4c25e27164";
const ESC = "0x7737c65f985dd9e32d7acbd8a5fee519fc6b164b";
const NAME = "mergit-contractor.mergit.eth";
const SEPOLIA = 11155111;
const NOW = 1_800_000_000n;

test("payment-preference bytes: tUSD@1413695561 then USDC@84532 (chain ref 4 bytes 0x54434849)", () => {
  const v = paymentPreference([{ chainId: 1413695561, token: TUSD }, { chainId: 84532, token: USDC }]);
  assert.equal(v, ("0x" + "0001" + "0000" + "04" + "54434849" + "14" + TUSD.slice(2) + "0001" + "0000" + "03" + "014a34" + "14" + USDC.slice(2).toLowerCase()) as `0x${string}`);
  assert.deepEqual(parsePaymentPreference(v), [{ chainId: 1413695561, token: TUSD }, { chainId: 84532, token: USDC.toLowerCase() }]);
});

test("Consent typehash matches ENSIP-28", () => {
  assert.equal(keccak256(toHex("Consent(bytes32 node,uint256 accountChainId,address account,uint256 expiresAt)")), CONSENT_TYPEHASH);
  assert.equal(CONSENT_TYPEHASH, "0x8dff32c14409d396587044aa7663b77f60b1d374ec13710f3f0acdc3a810a94d");
});

test("accounts records: abi.encode(address...), lowercase proof key, accounts-chains", () => {
  const a = "0x38d2a8cb4f8b3d6d81fd486d01f211f95b5f6ac5";
  assert.deepEqual(decodeAbiParameters(parseAbiParameters("address"), accountsValue([a]))[0].toLowerCase(), a);
  assert.equal(proofKey(1413695561, "0x38D2A8CB4F8B3D6D81FD486D01F211F95B5F6AC5"), `accounts[1413695561][${a}]`);
  assert.deepEqual(decodeAbiParameters(parseAbiParameters("uint256, uint256"), accountsChainsValue([1413695561, 84532])), [1413695561n, 84532n]);
});

test("consent recovers to the account; expiry > 2 years is refused", async () => {
  const pk = generatePrivateKey();
  const acct = privateKeyToAccount(pk);
  const node = namehash(NAME);
  const proof = await consentProof(pk, { node, accountChainId: 1413695561, nameChainId: SEPOLIA, expiresAt: NOW + 86_400n * 365n });
  const [exp, sig] = decodeAbiParameters(parseAbiParameters("uint256, bytes"), proof);
  assert.equal(exp, NOW + 86_400n * 365n);
  const again = await signConsent(pk, { node, accountChainId: 1413695561, account: acct.address, nameChainId: SEPOLIA, expiresAt: exp });
  assert.equal(sig, again);
  await assert.rejects(consentProof(pk, { node, accountChainId: 1, nameChainId: SEPOLIA, expiresAt: NOW + 86_400n * 800n, now: NOW }), /two years/);
});

// ---- resolution + verification against an in-memory resolver ----
async function fixture(opts: { expiresAt?: bigint; operatorPk?: `0x${string}`; listed?: string } = {}) {
  const operatorPk = opts.operatorPk ?? generatePrivateKey();
  const operator = privateKeyToAccount(operatorPk).address;
  const bridgePk = generatePrivateKey();
  const recs = await recordsFor({
    name: NAME,
    nameChainId: SEPOLIA,
    role: "contractor",
    publicUrl: "https://bridge.example",
    tachi: { chainId: 1413695561, registry: REG, escrow: ESC, token: TUSD, agentId: 1n, evaluator: "0xb24e428882eec794d50e8ceaea895f16d965e1c2" },
    base: { chainId: 84532, usdc: USDC },
    accounts: [
      { chainId: 1413695561, privateKey: operatorPk },
      { chainId: 84532, privateKey: bridgePk },
    ],
    expiresAt: opts.expiresAt ?? NOW + 86_400n * 30n,
    now: NOW,
  });
  if (opts.listed) recs.datas["accounts[1413695561]"] = accountsValue([opts.listed as `0x${string}`]);
  const reader = {
    text: async (_n: string, k: string) => recs.texts[k] ?? "",
    data: async (_n: string, k: string) => recs.datas[k] ?? "0x",
  };
  return { recs, reader, operator };
}
const registryOk = (owner: string, uri = `data:application/json,{"ens":"${NAME}"}`) => ({ ownerOf: async () => owner, tokenURI: async () => uri });

test("records: ENSIP-25 registration on the Tachi registry, ENSIP-26 context + endpoints", async () => {
  const { recs } = await fixture();
  assert.equal(recs.texts["agent-registration[0x00010000045443484914f81bb015fa743900838e5dfc1eafef4c25e27164][1]"], "1");
  assert.equal(recs.texts["agent-endpoint[web]"], "https://bridge.example/jobs");
  assert.equal(recs.texts["agent-endpoint[tachi-escrow]"], "0x00010000045443484914" + ESC.slice(2));
  const ctx = JSON.parse(recs.texts["agent-context"]);
  assert.equal(ctx.tachi.escrow.toLowerCase(), ESC);
  assert.equal(ctx.role, "contractor");
});

test("resolveAgent + verifyHire: ok when everything lines up", async () => {
  const { reader, operator } = await fixture();
  const r = await resolveAgent(NAME, reader, { now: NOW, nameChainId: SEPOLIA });
  assert.equal(r.tachi?.agentId, 1n);
  assert.equal(r.tachi?.escrow.toLowerCase(), ESC);
  assert.deepEqual(r.paysIn.map((p) => p.chainId), [1413695561, 84532]);
  assert.equal(r.accounts[1413695561][0].account.toLowerCase(), operator.toLowerCase());
  assert.equal(r.accounts[1413695561][0].consentValid, true);
  assert.deepEqual(await verifyHire(NAME, r, { chainId: 1413695561, token: TUSD }, registryOk(operator)), { ok: true });
});

test("verifyHire failure reasons", async () => {
  const { reader, operator } = await fixture();
  const r = await resolveAgent(NAME, reader, { now: NOW, nameChainId: SEPOLIA });
  assert.deepEqual(await verifyHire(NAME, r, { chainId: 1, token: TUSD }, registryOk(operator)), { ok: false, reason: "chain_not_preferred" });
  // listed in payment-preference, but not what the Tachi escrow takes
  assert.deepEqual(await verifyHire(NAME, r, { chainId: 84532, token: USDC }, registryOk(operator)), { ok: false, reason: "chain_not_preferred" });
  // names compare case-insensitively
  assert.deepEqual(await verifyHire(NAME, r, { chainId: 1413695561, token: TUSD }, registryOk(operator, 'data:application/json,{"ens":"Mergit-Contractor.mergit.eth"}')), { ok: true });
  assert.deepEqual(await verifyHire(NAME, r, { chainId: 1413695561, token: TUSD }, registryOk("0x000000000000000000000000000000000000dEaD")), { ok: false, reason: "account_not_owned_by_name" });
  assert.deepEqual(await verifyHire(NAME, r, { chainId: 1413695561, token: TUSD }, registryOk(operator, 'data:application/json,{"ens":"evil.eth"}')), { ok: false, reason: "registry_mismatch" });

  const exp = await fixture({ expiresAt: NOW + 10n });
  const r2 = await resolveAgent(NAME, exp.reader, { now: NOW + 20n, nameChainId: SEPOLIA });
  assert.deepEqual(await verifyHire(NAME, r2, { chainId: 1413695561, token: TUSD }, registryOk(exp.operator)), { ok: false, reason: "consent_expired" });
});

test("a listed account whose proof was signed by someone else is not verified", async () => {
  const other = privateKeyToAccount(generatePrivateKey()).address;
  const f = await fixture({ listed: other });
  const r = await resolveAgent(NAME, f.reader, { now: NOW, nameChainId: SEPOLIA });
  assert.equal(r.accounts[1413695561][0].consentValid, false);
  assert.deepEqual(await verifyHire(NAME, r, { chainId: 1413695561, token: TUSD }, registryOk(other)), { ok: false, reason: "account_not_owned_by_name" });
});
