// Tachi JobEscrow + ReceiptBook adapter for the bridge: reads jobs, and settles them with an
// evaluator-signed EIP-712 attestation ("MergitJobEscrow", "1", Tachi chain id, escrow address).
import { encodeFunctionData, decodeFunctionResult, encodeAbiParameters, parseAbi, parseAbiParameters } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import type { Address, Hex } from "viem";
import type { TachiChain } from "./tachi.ts";
import type { Attestation, ChainJob, EscrowPort } from "./bridge.ts";
import type { ReceiptProof } from "./receipts.ts";

export const escrowAbi = parseAbi([
  "function nextJobId() view returns (uint256)",
  "function jobs(uint256) view returns (address client, uint64 expiry, uint8 state, address evaluator, uint256 providerAgentId, uint256 amount, bytes32 deliverable)",
  "function specOf(uint256) view returns (string)",
  "function createJob(uint256 providerAgentId, address evaluator, uint256 amount, uint64 expiry, string spec) returns (uint256)",
  "function complete(uint256 jobId, (uint256 jobId, uint8 verdict, bytes32 planId, bytes32 tasksHash, bytes32 baseTxHash) a, bytes evaluatorSig, bytes proofsAbi)",
  "function reject(uint256 jobId, (uint256 jobId, uint8 verdict, bytes32 planId, bytes32 tasksHash, bytes32 baseTxHash) a, bytes evaluatorSig)",
  "function claimExpired(uint256 jobId)",
]);
export const bookAbi = parseAbi([
  "function checkAttestation(address evaluator, uint256 providerAgentId, (uint256 jobId, uint8 verdict, bytes32 planId, bytes32 tasksHash, bytes32 baseTxHash) a, bytes sig) view",
]);
export const ATTESTATION_TYPES = {
  Attestation: [
    { name: "jobId", type: "uint256" },
    { name: "verdict", type: "uint8" },
    { name: "planId", type: "bytes32" },
    { name: "tasksHash", type: "bytes32" },
    { name: "baseTxHash", type: "bytes32" },
  ],
} as const;

export function encodeProofs(proofs: ReceiptProof[]): Hex {
  return encodeAbiParameters(parseAbiParameters("(uint256 agentId, bytes32 taskId, bytes32 root, bytes32 terminalHash, bytes32 bodyHash, uint256 costMicros, bytes sig)[]"), [proofs]);
}

export async function signAttestation(evaluatorKey: Hex, chainId: number, escrow: Address, att: Attestation): Promise<Hex> {
  return privateKeyToAccount(evaluatorKey).signTypedData({
    domain: { name: "MergitJobEscrow", version: "1", chainId, verifyingContract: escrow },
    types: ATTESTATION_TYPES,
    primaryType: "Attestation",
    message: att,
  });
}

export function createTachiEscrow(o: { tachi: TachiChain; escrow: Address; chainId: number; evaluatorKey: () => Hex }): EscrowPort {
  const read = async <T>(functionName: string, args: unknown[] = []) =>
    decodeFunctionResult({ abi: escrowAbi, functionName, data: await o.tachi.call(o.escrow, encodeFunctionData({ abi: escrowAbi, functionName, args } as never)) } as never) as T;
  return {
    nextJobId: () => read<bigint>("nextJobId"),
    async getJob(id) {
      const [client, expiry, state, evaluator, providerAgentId, amount] = await read<readonly [Address, bigint, number, Address, bigint, bigint, Hex]>("jobs", [id]);
      return { client, expiry, state, evaluator, providerAgentId, amount } satisfies ChainJob;
    },
    specOf: (id) => read<string>("specOf", [id]),
    satsBalance: () => o.tachi.satsBalance(),
    async complete(jobId, att, proofs) {
      const sig = await signAttestation(o.evaluatorKey(), o.chainId, o.escrow, att);
      const r = await o.tachi.send(o.escrow, encodeFunctionData({ abi: escrowAbi, functionName: "complete", args: [jobId, att, sig, encodeProofs(proofs)] }));
      return r.hash;
    },
    async reject(jobId, att) {
      const sig = await signAttestation(o.evaluatorKey(), o.chainId, o.escrow, att);
      const r = await o.tachi.send(o.escrow, encodeFunctionData({ abi: escrowAbi, functionName: "reject", args: [jobId, att, sig] }));
      return r.hash;
    },
  };
}
