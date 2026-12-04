// Mergit receipt proofs for Tachi settlement. Each passed task's receipt signature lives only in the
// calldata of its ReceiptRegistry.commit(...) transaction on Base Sepolia (the event omits it), so we
// fetch that transaction, decode commit(), and check locally that the signature recovers to the
// agent's runtime key in Mergit's Identity contract before handing it to ReceiptBook on Tachi.
import { decodeFunctionData, parseAbi, recoverTypedDataAddress, keccak256, concatHex } from "viem";
import type { Address, Hex } from "viem";
import type { PlanView } from "./mergit-api.ts";

export const MERGIT_RECEIPT_DOMAIN = {
  name: "Mergit",
  version: "0",
  chainId: 84532,
  verifyingContract: "0xcEa0D8C96a270C529d774B00a2Be643679E3c2c2",
} as const;
export const RECEIPT_TYPES = {
  Receipt: [
    { name: "taskId", type: "bytes32" },
    { name: "root", type: "bytes32" },
    { name: "terminalHash", type: "bytes32" },
    { name: "bodyHash", type: "bytes32" },
    { name: "costMicros", type: "uint256" },
  ],
} as const;
export const receiptRegistryAbi = parseAbi([
  "function commit(bytes32 taskId, uint256 agentId, bytes32 root, bytes32 terminalHash, bytes32 bodyHash, uint256 costMicros, bytes signature)",
]);

/** A receipt that can never be proven on Tachi as it stands (retrying won't help). */
export class PermanentProofError extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = "PermanentProofError";
  }
}

export type ReceiptProof = { agentId: bigint; taskId: Hex; root: Hex; terminalHash: Hex; bodyHash: Hex; costMicros: bigint; sig: Hex };

export async function decodeCommit(input: Hex) {
  const { functionName, args } = decodeFunctionData({ abi: receiptRegistryAbi, data: input });
  if (functionName !== "commit") throw new Error(`not a ReceiptRegistry.commit call: ${functionName}`);
  const [taskId, agentId, root, terminalHash, bodyHash, costMicros, sig] = args;
  const signer = await recoverTypedDataAddress({
    domain: MERGIT_RECEIPT_DOMAIN,
    types: RECEIPT_TYPES,
    primaryType: "Receipt",
    message: { taskId, root, terminalHash, bodyHash, costMicros },
    signature: sig,
  });
  return { taskId, agentId, root, terminalHash, bodyHash, costMicros, sig, signer };
}

export type ReceiptDeps = {
  getTxInput: (hash: Hex) => Promise<Hex>;
  runtimeKeyOf: (baseAgentId: bigint) => Promise<Address>;
  tachiAgentId: (baseAgentId: bigint) => bigint | undefined;
};

/** Proofs for every task whose verdict is `pass`, in task-index order. */
export async function receiptProofs(plan: PlanView, d: ReceiptDeps): Promise<ReceiptProof[]> {
  const ev = plan.money_events ?? [];
  const passed = new Set(ev.filter((e) => e.type === "verdict.recorded" && e.payload?.verdict === "pass").map((e) => e.task_id));
  const commits = ev.filter((e) => e.type === "receipt.committed" && e.task_id && passed.has(e.task_id) && e.tx);
  const index = new Map((plan.attempts ?? []).map((a) => [a.task_id, a.index]));
  commits.sort((a, b) => (index.get(a.task_id!) ?? 0) - (index.get(b.task_id!) ?? 0));
  const out: ReceiptProof[] = [];
  for (const e of commits) {
    const c = await decodeCommit(await d.getTxInput(e.tx as Hex));
    if (c.taskId.toLowerCase() !== e.task_id!.toLowerCase()) throw new PermanentProofError(`commit tx ${e.tx} is for a different task (${c.taskId})`);
    const key = await d.runtimeKeyOf(c.agentId);
    if (c.signer.toLowerCase() !== key.toLowerCase()) throw new PermanentProofError(`receipt for ${c.taskId} does not recover to agent ${c.agentId}'s runtime key`);
    const tachiId = d.tachiAgentId(c.agentId);
    if (tachiId === undefined) throw new PermanentProofError(`Mergit agent ${c.agentId} is not registered on Tachi`);
    out.push({ agentId: tachiId, taskId: c.taskId, root: c.root, terminalHash: c.terminalHash, bodyHash: c.bodyHash, costMicros: c.costMicros, sig: c.sig });
  }
  return out;
}

export function tasksHash(taskIds: Hex[]): Hex {
  return keccak256(taskIds.length ? concatHex(taskIds) : "0x");
}
