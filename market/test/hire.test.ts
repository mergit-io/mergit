import { test } from "node:test";
import assert from "node:assert/strict";
import { decodeFunctionData, encodeFunctionResult, parseAbi, toFunctionSelector } from "viem";
import type { Address, Hex } from "viem";
import { hireByName, HireRefused, HIRE_ABI } from "../src/hire.ts";
import type { ResolvedAgent } from "../src/ens.ts";

const ESC = "0x00000000000000000000000000000000000000e5" as Address;
const REG = "0x0000000000000000000000000000000000000004" as Address;
const TOK = "0x0000000000000000000000000000000000000070" as Address;
const EVAL = "0x00000000000000000000000000000000000000ee" as Address;
const OWNER = "0x00000000000000000000000000000000000000aa" as Address;
const ME = "0x00000000000000000000000000000000000000c1" as Address;
const CHAIN = 1413695561;
const NAME = "mergit-contractor.mergit.eth";

const agent = (): ResolvedAgent => ({
  name: NAME,
  tachi: { chainId: CHAIN, escrow: ESC, registry: REG, agentId: 1n, evaluator: EVAL, token: TOK, registrationListed: true },
  paysIn: [{ chainId: CHAIN, token: TOK }],
  accounts: { [CHAIN]: [{ account: OWNER, expiresAt: 9_999_999_999n, consentValid: true }] },
  web: "https://bridge.example/jobs",
});

function chain(o: { balance: bigint; allowance: bigint; ens?: string; nextJobId?: bigint }) {
  const sent: { to: Address; fn: string; args: readonly unknown[] }[] = [];
  const result = (fn: string, v: unknown) => encodeFunctionResult({ abi: HIRE_ABI, functionName: fn, result: v } as never);
  const call = async (_to: Address, data: Hex): Promise<Hex> => {
    const { functionName, args } = decodeFunctionData({ abi: HIRE_ABI, data });
    switch (functionName) {
      case "ownerOf":
        return result("ownerOf", OWNER);
      case "tokenURI":
        return result("tokenURI", `data:application/json,${encodeURIComponent(JSON.stringify({ ens: o.ens ?? NAME }))}`);
      case "balanceOf":
        return result("balanceOf", o.balance);
      case "allowance":
        return result("allowance", o.allowance);
      case "nextJobId":
        return result("nextJobId", o.nextJobId ?? 7n);
      default:
        throw new Error(`unexpected call ${functionName} ${String(args)}`);
    }
  };
  const send = async (to: Address, data: Hex) => {
    const { functionName, args } = decodeFunctionData({ abi: HIRE_ABI, data });
    sent.push({ to, fn: functionName, args: args ?? [] });
    return { hash: `hash-${functionName}` };
  };
  return { sent, deps: { resolve: async () => agent(), call, send, address: () => ME, now: () => 1_000_000, tiers: { small: 1_000_000n, medium: 2_000_000n } } };
}

const input = { name: NAME, repo: "https://github.com/o/r", goal: "fix the bug", tier: "small" as const };

test("hireByName faucets and approves only when short, then escrows the job for the named agent", async () => {
  const c = chain({ balance: 0n, allowance: 0n });
  const r = await hireByName(input, c.deps);
  assert.deepEqual(
    c.sent.map((s) => `${s.to}:${s.fn}`),
    [`${TOK}:faucet`, `${TOK}:approve`, `${ESC}:createJob`],
  );
  const [provider, evaluator, amount, expiry, spec] = c.sent[2].args as [bigint, Address, bigint, bigint, string];
  assert.equal(provider, 1n);
  assert.equal(evaluator.toLowerCase(), EVAL);
  assert.equal(amount, 1_000_000n);
  assert.equal(expiry, BigInt(1_000_000 + 12 * 3600));
  assert.deepEqual(JSON.parse(spec), { repo_url: "https://github.com/o/r", ref: "main", goal: "fix the bug", tier: "small" });
  assert.equal(r.jobId, 7n);
  assert.equal(r.createTx, "hash-createJob");
});

test("hireByName skips faucet and approve when the client already holds and allows enough", async () => {
  const c = chain({ balance: 5_000_000n, allowance: 10n ** 30n });
  await hireByName(input, c.deps);
  assert.deepEqual(c.sent.map((s) => s.fn), ["createJob"]);
});

test("hireByName refuses to pay when the registry does not name this ENS name", async () => {
  const c = chain({ balance: 0n, allowance: 0n, ens: "someone-else.eth" });
  await assert.rejects(hireByName(input, c.deps), (e: unknown) => e instanceof HireRefused && e.reason === "registry_mismatch");
  assert.equal(c.sent.length, 0);
});

test("hireByName refuses an unknown tier before touching the chain", async () => {
  const c = chain({ balance: 0n, allowance: 0n });
  await assert.rejects(hireByName({ ...input, tier: "huge" as never }, c.deps), /tier/);
  assert.equal(c.sent.length, 0);
});

test("HIRE_ABI selectors match the deployed contracts", () => {
  assert.equal(toFunctionSelector(parseAbi(["function createJob(uint256,address,uint256,uint64,string) returns (uint256)"])[0]), toFunctionSelector(HIRE_ABI.find((x) => x.name === "createJob")!));
});
