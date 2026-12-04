import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createPublicClient, encodeFunctionData, hashDomain, hashTypedData, http, keccak256, concatHex, parseAbi } from "viem";
import { baseSepolia } from "viem/chains";
import { MERGIT_RECEIPT_DOMAIN, RECEIPT_TYPES, receiptRegistryAbi, decodeCommit, receiptProofs, tasksHash } from "../src/receipts.ts";

const fx = JSON.parse(readFileSync(new URL("../contracts/test/fixtures/receipt.json", import.meta.url), "utf8"));
const DOMAIN_SEP = "0x530525790ffbd93f6feb90d80e356e65fb8755dff7b1ff945165cf9c11a1f3db";
const TYPEHASH = "0x07479e169aa689c362d2d8eea94dff31614c0afdb43109684143db3bb05c928f";

const commitData = (taskId = fx.taskId) =>
  encodeFunctionData({ abi: receiptRegistryAbi, functionName: "commit", args: [taskId, 7n, fx.root, fx.terminalHash, fx.bodyHash, BigInt(fx.costMicros), fx.signature] });

test("receipt domain + digest match the shared fixture (same digest Foundry checks)", () => {
  assert.equal(hashDomain({ domain: MERGIT_RECEIPT_DOMAIN, types: { EIP712Domain: [{ name: "name", type: "string" }, { name: "version", type: "string" }, { name: "chainId", type: "uint256" }, { name: "verifyingContract", type: "address" }] } }), DOMAIN_SEP);
  const digest = hashTypedData({ domain: MERGIT_RECEIPT_DOMAIN, types: RECEIPT_TYPES, primaryType: "Receipt", message: { ...fx, costMicros: BigInt(fx.costMicros) } });
  assert.equal(digest, fx.digest);
});

test("decoding a commit tx yields a signature that recovers to the signer", async () => {
  const c = await decodeCommit(commitData());
  assert.equal(c.agentId, 7n);
  assert.equal(c.sig, fx.signature);
  assert.equal(c.signer.toLowerCase(), fx.signer.toLowerCase());
});

const plan = (verdict = "pass") => ({
  plan_uuid: "u-1",
  state: "done",
  attempts: [{ task_id: fx.taskId, index: 0, attempt: 1, agent_id: "7", status: "done", phi_holds: true }],
  money_events: [
    { type: "receipt.committed", task_id: fx.taskId, tx: "0xc0" },
    { type: "verdict.recorded", task_id: fx.taskId, tx: "0xv0", payload: { verdict } },
    { type: "task.released", task_id: fx.taskId, tx: "0xr0", payload: {} },
  ],
});

test("receiptProofs: passed tasks only, checked against Base runtime key, mapped to the Tachi agent id", async () => {
  const deps = { getTxInput: async () => commitData() as `0x${string}`, runtimeKeyOf: async () => fx.signer, tachiAgentId: (base: bigint) => (base === 7n ? 3n : undefined) };
  const ps = await receiptProofs(plan() as any, deps);
  assert.equal(ps.length, 1);
  assert.equal(ps[0].agentId, 3n);
  assert.equal(ps[0].taskId, fx.taskId);
  assert.equal(ps[0].sig, fx.signature);
  assert.deepEqual(await receiptProofs(plan("fail") as any, deps), []);
});

test("receiptProofs refuses a receipt that doesn't recover to the agent's runtime key", async () => {
  const deps = { getTxInput: async () => commitData() as `0x${string}`, runtimeKeyOf: async () => "0x000000000000000000000000000000000000dEaD", tachiAgentId: () => 3n };
  await assert.rejects(receiptProofs(plan() as any, deps), (e: Error) => /does not recover/.test(e.message) && e.name === "PermanentProofError");
});

test("receiptProofs refuses a commit tx for a different task", async () => {
  const deps = { getTxInput: async () => commitData(("0x" + "99".repeat(32)) as any) as `0x${string}`, runtimeKeyOf: async () => fx.signer, tachiAgentId: () => 3n };
  await assert.rejects(receiptProofs(plan() as any, deps), (e: Error) => /different task/.test(e.message) && e.name === "PermanentProofError");
});

test("receiptProofs: an agent not registered on Tachi is a permanent error", async () => {
  const deps = { getTxInput: async () => commitData() as `0x${string}`, runtimeKeyOf: async () => fx.signer, tachiAgentId: () => undefined };
  await assert.rejects(receiptProofs(plan() as any, deps), (e: Error) => e.name === "PermanentProofError");
});

test("tasksHash = keccak256(concat(taskIds))", () => {
  const ids = [("0x" + "01".repeat(32)) as `0x${string}`, ("0x" + "02".repeat(32)) as `0x${string}`];
  assert.equal(tasksHash(ids), keccak256(concatHex(ids)));
});

const RPC = process.env.BASE_SEPOLIA_RPC;
test("live: Mergit ReceiptRegistry eip712Domain() and RECEIPT_TYPEHASH() equal the constants JobEscrow/ReceiptBook hard-code", { skip: !RPC && "set BASE_SEPOLIA_RPC" }, async () => {
  const pub = createPublicClient({ chain: baseSepolia, transport: http(RPC) });
  const abi = parseAbi([
    "function eip712Domain() view returns (bytes1 fields, string name, string version, uint256 chainId, address verifyingContract, bytes32 salt, uint256[] extensions)",
    "function RECEIPT_TYPEHASH() view returns (bytes32)",
  ]);
  const [, name, version, chainId, verifyingContract] = await pub.readContract({ address: MERGIT_RECEIPT_DOMAIN.verifyingContract, abi, functionName: "eip712Domain" });
  assert.deepEqual({ name, version, chainId: Number(chainId), verifyingContract }, { ...MERGIT_RECEIPT_DOMAIN });
  assert.equal(await pub.readContract({ address: MERGIT_RECEIPT_DOMAIN.verifyingContract, abi, functionName: "RECEIPT_TYPEHASH" }), TYPEHASH);
  // and the Solidity source pins the same values
  const sol = readFileSync(new URL("../contracts/ReceiptBook.sol", import.meta.url), "utf8");
  assert.match(sol, /keccak256\("Mergit"\)/);
  assert.match(sol, /keccak256\("0"\)/);
  assert.match(sol, /uint256\(84532\)/);
  assert.match(sol, new RegExp(MERGIT_RECEIPT_DOMAIN.verifyingContract));
});
