import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeFunctionResult, decodeFunctionData, decodeAbiParameters, parseAbiParameters, encodeFunctionData, recoverTypedDataAddress } from "viem";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import { TachiClient } from "@tachibtc/tachi-sdk-ts";
import { readFileSync } from "node:fs";
import { createTachiEscrow, escrowAbi, bookAbi, signAttestation, ATTESTATION_TYPES } from "../src/escrow.ts";
import { createTachiChain, keyFromPrivate } from "../src/tachi.ts";

const ESC = "0x7737c65f985dd9e32d7acbd8a5fee519fc6b164b";
const att = { jobId: 7n, verdict: 1 as const, planId: ("0x" + "11".repeat(32)) as `0x${string}`, tasksHash: ("0x" + "22".repeat(32)) as `0x${string}`, baseTxHash: ("0x" + "33".repeat(32)) as `0x${string}` };
const evalPk = generatePrivateKey();

function fakeTachi(onCall: (data: `0x${string}`) => `0x${string}`) {
  const sent: `0x${string}`[] = [];
  return {
    sent,
    tachi: {
      call: async (_to: string, data: `0x${string}`) => onCall(data),
      send: async (_to: string, data: `0x${string}`) => { sent.push(data); return { hash: "h", receipt: {} as any, gasLimit: 0n }; },
      satsBalance: async () => 1n,
    } as any,
  };
}

test("getJob decodes the jobs() tuple", async () => {
  const f = fakeTachi(() => encodeFunctionResult({ abi: escrowAbi, functionName: "jobs", result: ["0x000000000000000000000000000000000000c11e", 99n, 1, "0x000000000000000000000000000000000000e7a1", 1n, 1_000_000n, ("0x" + "00".repeat(32)) as `0x${string}`] }));
  const e = createTachiEscrow({ tachi: f.tachi, escrow: ESC, chainId: 1413695561, evaluatorKey: () => evalPk });
  const j = await e.getJob(1n);
  assert.deepEqual({ ...j, client: String(j.client).toLowerCase(), evaluator: String(j.evaluator).toLowerCase() }, { client: "0x000000000000000000000000000000000000c11e", expiry: 99n, state: 1, evaluator: "0x000000000000000000000000000000000000e7a1", providerAgentId: 1n, amount: 1_000_000n });
});

test("complete: signs the attestation as the evaluator and ABI-encodes the proofs", async () => {
  const f = fakeTachi(() => "0x");
  const e = createTachiEscrow({ tachi: f.tachi, escrow: ESC, chainId: 1413695561, evaluatorKey: () => evalPk });
  const proof = { agentId: 2n, taskId: att.tasksHash, root: att.planId, terminalHash: att.planId, bodyHash: att.planId, costMicros: 5n, sig: "0xabcd" as `0x${string}` };
  await e.complete(7n, att, [proof]);
  const { functionName, args } = decodeFunctionData({ abi: escrowAbi, data: f.sent[0] });
  assert.equal(functionName, "complete");
  const [jobId, a, sig, proofsAbi] = args as any;
  assert.equal(jobId, 7n);
  assert.deepEqual(a, att);
  const signer = await recoverTypedDataAddress({ domain: { name: "MergitJobEscrow", version: "1", chainId: 1413695561, verifyingContract: ESC }, types: ATTESTATION_TYPES, primaryType: "Attestation", message: att, signature: sig });
  assert.equal(signer, privateKeyToAccount(evalPk).address);
  const [decoded] = decodeAbiParameters(parseAbiParameters("(uint256 agentId, bytes32 taskId, bytes32 root, bytes32 terminalHash, bytes32 bodyHash, uint256 costMicros, bytes sig)[]"), proofsAbi);
  assert.deepEqual(decoded, [proof]);
});

const live = process.env.TACHI_LIVE === "1" && !!process.env.KEYS_FILE;
test("live Tachi: ReceiptBook accepts the contractor's registered evaluator and refuses any other", { skip: !live && "set TACHI_LIVE=1 and KEYS_FILE" }, async () => {
  const { loadConfig } = await import("../src/config.ts");
  const cfg = loadConfig();
  const d = JSON.parse(readFileSync(new URL("../deployments/tachi-signet.json", import.meta.url), "utf8"));
  const tachi = createTachiChain({ client: new TachiClient({ baseUrl: "https://rpc-signet.tachibtc.com" }), key: keyFromPrivate(generatePrivateKey()) });
  const esc = d.contracts.JobEscrow.address;
  const book = d.contracts.ReceiptBook.address;
  const contractor = BigInt(d.agents["mergit-contractor"].tachiAgentId);
  const ours = cfg.keys.evaluator;
  const good = await signAttestation(ours.privateKey(), 1413695561, esc, att);
  await tachi.call(book, encodeFunctionData({ abi: bookAbi, functionName: "checkAttestation", args: [ours.address, contractor, att, good] }));
  // a valid signature from an evaluator the contractor did not choose
  const otherPk = generatePrivateKey();
  const other = await signAttestation(otherPk, 1413695561, esc, att);
  await assert.rejects(tachi.call(book, encodeFunctionData({ abi: bookAbi, functionName: "checkAttestation", args: [privateKeyToAccount(otherPk).address, contractor, att, other] })));
  // our evaluator's address with someone else's signature
  await assert.rejects(tachi.call(book, encodeFunctionData({ abi: bookAbi, functionName: "checkAttestation", args: [ours.address, contractor, att, other] })));
});
