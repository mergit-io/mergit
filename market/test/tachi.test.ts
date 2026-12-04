import { test } from "node:test";
import assert from "node:assert/strict";
import { secp256k1 } from "@noble/curves/secp256k1";
import { privateKeyToAddress } from "viem/accounts";
import { evmAddressFromPubKey, maxGasFeeSats } from "@tachibtc/tachi-sdk-ts";
import { createTachiChain, keyFromPrivate, TachiGasCap, TachiRejected, TachiReverted } from "../src/tachi.ts";

function keyWithParity(even: boolean, start = 1): `0x${string}` {
  for (let i = start; ; i++) {
    const priv = i.toString(16).padStart(64, "0");
    if ((secp256k1.getPublicKey(priv, true)[0] === 2) === even) return `0x${priv}`;
  }
}

type Call = { kind: string; arg?: unknown };
function fakeClient(opts: { simGas?: number; simStatus?: 0 | 1; code?: number; receiptStatus?: 0 | 1; vtxos?: { id: string; amount: number }[] } = {}) {
  const calls: Call[] = [];
  let nonce = 0n;
  const sent: any[] = [];
  return {
    calls,
    sent,
    async evmCall(req: any) {
      calls.push({ kind: "evmCall", arg: req });
      return { status: opts.simStatus ?? 1, gas_used: opts.simGas ?? 100_000, return_data: "0x01", logs: [] };
    },
    async getEvmNonce() {
      calls.push({ kind: "nonce" });
      return nonce;
    },
    async getAddressVtxos() {
      calls.push({ kind: "vtxos" });
      const v = opts.vtxos ?? [{ id: "11".repeat(32), amount: 3000 }, { id: "22".repeat(32), amount: 50_000 }];
      return { pubkey: "", count: v.length, vtxos: v.map((x) => ({ ...x, owner: "", script: "", height: 1, spent: false, locked: false })) };
    },
    async sendEvmTx(tx: any) {
      calls.push({ kind: "send" });
      sent.push(tx);
      await new Promise((r) => setTimeout(r, 5));
      nonce++;
      return { id: 1, jsonrpc: "2.0", result: { code: opts.code ?? 0, log: opts.code ? "insufficient funds" : "", hash: "AB" } };
    },
    async getEvmReceipt() {
      calls.push({ kind: "receipt" });
      return { status: opts.receiptStatus ?? 1, gas_used: 90_000, contract_address: "0x" + "cd".repeat(20), logs: [], error: opts.receiptStatus === 0 ? "execution reverted" : undefined };
    },
  };
}
const KEY = keyFromPrivate(keyWithParity(true));
const fast = { pollMs: 1, receiptTimeoutMs: 1000 };

test("Tachi address equals Ethereum address for even-Y keys only", () => {
  const even = keyWithParity(true);
  const odd = keyWithParity(false);
  assert.equal(evmAddressFromPubKey(keyFromPrivate(even).pubKeyHex).toLowerCase(), privateKeyToAddress(even).toLowerCase());
  assert.notEqual(evmAddressFromPubKey(keyFromPrivate(odd).pubKeyHex).toLowerCase(), privateKeyToAddress(odd).toLowerCase());
  assert.equal(keyFromPrivate(even).address.toLowerCase(), privateKeyToAddress(even).toLowerCase());
});

test("send: CheckTx code != 0 throws TachiRejected", async () => {
  const t = createTachiChain({ client: fakeClient({ code: 3 }) as any, key: KEY, ...fast });
  await assert.rejects(t.send("0x" + "aa".repeat(20), "0x1234"), (e: unknown) => e instanceof TachiRejected && e.code === 3);
});

test("send: simulated 900k gas (x1.2 > 1M) throws TachiGasCap before sending", async () => {
  const c = fakeClient({ simGas: 900_000 });
  const t = createTachiChain({ client: c as any, key: KEY, ...fast });
  await assert.rejects(t.send("0x" + "aa".repeat(20), "0x"), TachiGasCap);
  assert.equal(c.calls.filter((x) => x.kind === "send").length, 0);
});

test("send: a reverting simulation is not sent; a status-0 receipt throws TachiReverted", async () => {
  const c = fakeClient({ simStatus: 0 });
  await assert.rejects(createTachiChain({ client: c as any, key: KEY, ...fast }).send("0x" + "aa".repeat(20), "0x"), TachiReverted);
  assert.equal(c.calls.filter((x) => x.kind === "send").length, 0);
  const c2 = fakeClient({ receiptStatus: 0 });
  await assert.rejects(createTachiChain({ client: c2 as any, key: KEY, ...fast }).send("0x" + "aa".repeat(20), "0x"), TachiReverted);
});

test("two concurrent sends run serially", async () => {
  const c = fakeClient();
  const t = createTachiChain({ client: c as any, key: KEY, ...fast });
  await Promise.all([t.send("0x" + "aa".repeat(20), "0x01"), t.send("0x" + "aa".repeat(20), "0x02")]);
  const seq = c.calls.map((x) => x.kind).filter((k) => k === "send" || k === "receipt");
  assert.deepEqual(seq.slice(0, 2), ["send", "receipt"]); // first finished before second sent
  assert.equal(c.sent[0].nonce, 0n);
  assert.equal(c.sent[1].nonce, 1n);
});

test("VTXO change output = total inputs - maxFee", async () => {
  const c = fakeClient({ simGas: 100_000 });
  const t = createTachiChain({ client: c as any, key: KEY, ...fast });
  await t.send("0x" + "aa".repeat(20), "0x");
  const tx = c.sent[0];
  const fee = maxGasFeeSats(tx);
  assert.equal(tx.gasLimit, 120_000n);
  const total = 53_000n; // both VTXOs needed? largest first: 50,000 covers fee 120 -> only one input
  void total;
  assert.equal(tx.inputs.length, 1);
  assert.equal(tx.outputs.length, 1);
  assert.equal(tx.outputs[0].amount, 50_000n - fee);
});

test("extra outputs (funding another key) are carved from inputs", async () => {
  const c = fakeClient({ simGas: 100_000 });
  const t = createTachiChain({ client: c as any, key: KEY, ...fast });
  const other = keyFromPrivate(keyWithParity(true, 99));
  await t.send("0x" + "aa".repeat(20), "0x", { pay: [{ pubKeyHex: other.pubKeyHex, sats: 20_000n }] });
  const tx = c.sent[0];
  const fee = maxGasFeeSats(tx);
  assert.equal(tx.outputs.length, 2);
  assert.equal(tx.outputs[1].amount, 20_000n);
  assert.equal(tx.outputs[0].amount, 50_000n - 20_000n - fee);
});

test("insufficient sats throws before sending", async () => {
  const c = fakeClient({ vtxos: [{ id: "11".repeat(32), amount: 10 }] });
  await assert.rejects(createTachiChain({ client: c as any, key: KEY, ...fast }).send("0x" + "aa".repeat(20), "0x"), /insufficient sats/);
});

test("deploy: gasLimit = sim +5% capped at 1M; sim > 950k refused", async () => {
  const c = fakeClient({ simGas: 936_926 });
  const t = createTachiChain({ client: c as any, key: KEY, ...fast });
  const r = await t.deploy("0x6080");
  assert.equal(c.sent[0].gasLimit, 983_773n);
  assert.match(r.address, /^0x[0-9a-f]{40}$/i);
  const c2 = fakeClient({ simGas: 960_000 });
  await assert.rejects(createTachiChain({ client: c2 as any, key: KEY, ...fast }).deploy("0x6080"), TachiGasCap);
});

test("satsBalance sums spendable VTXOs", async () => {
  const t = createTachiChain({ client: fakeClient() as any, key: KEY, ...fast });
  assert.equal(await t.satsBalance(), 53_000n);
});
