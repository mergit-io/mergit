// Writes contracts/test/fixtures/receipt.json: a Mergit receipt signed by a public test key,
// with the EIP-712 digest computed by viem. Foundry (JobEscrow.t.sol) and node tests
// (receipts.test.ts) both check their own digest against this file.
import { writeFileSync } from "node:fs";
import { keccak256, toHex, hashTypedData } from "viem";
import { privateKeyToAccount } from "viem/accounts";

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

// Public, well-known test key. Never fund it.
const pk = keccak256(toHex("mergit-market receipt fixture key"));
const acct = privateKeyToAccount(pk);
const message = {
  taskId: keccak256(toHex("task-1")),
  root: keccak256(toHex("root-1")),
  terminalHash: keccak256(toHex("terminal-1")),
  bodyHash: keccak256(toHex("body-1")),
  costMicros: 123456n,
};
const digest = hashTypedData({ domain: MERGIT_RECEIPT_DOMAIN, types: RECEIPT_TYPES, primaryType: "Receipt", message });
const signature = await acct.signTypedData({ domain: MERGIT_RECEIPT_DOMAIN, types: RECEIPT_TYPES, primaryType: "Receipt", message });
const out = { signerKey: pk, signer: acct.address, ...message, costMicros: Number(message.costMicros), digest, signature };
writeFileSync(new URL("../contracts/test/fixtures/receipt.json", import.meta.url), JSON.stringify(out, null, 2) + "\n");
console.log(digest);
