// Register mergit.eth on Sepolia ENSv2 (if available) with our own PermissionedResolver, then write the
// agent records for mergit-contractor.mergit.eth and mergit-coder-*.mergit.eth, and read them back
// through the UniversalResolver. Dry run by default; --execute sends transactions (bridge pays Sepolia gas).
// Usage: node --env-file=.env scripts/ens-sepolia.ts [--execute]
import { createPublicClient, createWalletClient, http, parseAbi, encodeFunctionData, keccak256, toHex, formatEther, zeroAddress, encodeAbiParameters } from "viem";
import type { Address, Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { loadConfig } from "../src/config.ts";
import { loadOperatorPrivateKey } from "../src/tachi.ts";
import { readDeployments } from "../src/deployments.ts";
import { recordsFor, resolveAgent } from "../src/ens.ts";
import { createEnsReader, dnsName } from "../src/ens-reader.ts";

const ENS = {
  registrar: "0xf633e7fc17e2bbe0d0965d18ec1821dcb754a3d3",
  registry: "0xd4ebcbbdf463c9c45784603db0ddd499bc44a8b4",
  resolverImpl: "0x115eb53f0c60696633855f90b138178fb40b2b2c",
  factory: "0xda70306c98e97ece36f997a21368e53298572991",
  universalResolver: "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe",
  mockUsdc: "0x240b0316df57887dbbe58b586508b19e633a14aa",
} as const;
const registrarAbi = parseAbi([
  "function isAvailable(string label) view returns (bool)",
  "function MIN_COMMITMENT_AGE() view returns (uint64)",
  "function getRegisterPrice(string label, uint64 duration, address paymentToken) view returns (uint256 base, uint256 premium)",
  "function makeCommitment(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, bytes32 referrer) pure returns (bytes32)",
  "function commitmentAt(bytes32 commitment) view returns (uint64)",
  "function commit(bytes32 commitment)",
  "function register(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, address paymentToken, bytes32 referrer) returns (uint256)",
]);
const registryAbi = parseAbi(["function getResolver(string label) view returns (address)"]);
const erc20 = parseAbi(["function mint(address to, uint256 amount)", "function approve(address, uint256) returns (bool)", "function balanceOf(address) view returns (uint256)", "function allowance(address,address) view returns (uint256)"]);
const factoryAbi = parseAbi([
  "function deployProxy(address implementation, uint256 salt, bytes data) returns (address)",
  "function predictProxyAddress(address deployer, uint256 salt) view returns (address)",
  "event ProxyDeployed(address indexed sender, address indexed proxyAddress, uint256 salt, address implementation)",
]);
const resolverAbi = parseAbi([
  "function initialize((address account, uint256 roleBitmap)[] grants, bytes[] calls)",
  "function multicall(bytes[] calls) returns (bytes[])",
  "function setText(bytes name, string key, string value)",
  "function setData(bytes name, string key, bytes value)",
]);
const ALL_ROLES = BigInt("0x" + "1".repeat(64));

const execute = process.argv.includes("--execute");
const cfg = loadConfig();
const rpc = process.env.SEPOLIA_RPC ?? "https://ethereum-sepolia-rpc.publicnode.com";
const bridge = privateKeyToAccount(cfg.keys.bridge.privateKey());
const pub = createPublicClient({ chain: sepolia, transport: http(rpc) });
const wallet = createWalletClient({ chain: sepolia, transport: http(rpc), account: bridge });
const statePath = "deployments/ens-sepolia.json";
const state: { resolver?: Address; secret?: Hex; registerTx?: string; recordsTx?: Record<string, string> } = existsSync(statePath) ? JSON.parse(readFileSync(statePath, "utf8")) : {};
const save = () => writeFileSync(statePath, JSON.stringify({ ...state, secret: undefined }, null, 2) + "\n");
const secretPath = `${process.env.HOME}/.config/mergit-market/ens-sepolia-secret.json`;
const link = (h: string) => `https://sepolia.etherscan.io/tx/${h}`;

async function send(label: string, to: Address, data: Hex) {
  if (!execute) {
    const gas = await pub.estimateGas({ account: bridge.address, to, data }).catch((e) => `estimate failed: ${(e as Error).message.split("\n")[0]}`);
    console.log(`[dry] ${label} gas ${gas}`);
    return undefined;
  }
  const hash = await wallet.sendTransaction({ to, data, account: bridge, chain: sepolia });
  const rc = await pub.waitForTransactionReceipt({ hash });
  if (rc.status !== "success") throw new Error(`${label} reverted: ${link(hash)}`);
  console.log(`${label}: ${link(hash)}`);
  return rc;
}

console.log("bridge", bridge.address, "Sepolia ETH", formatEther(await pub.getBalance({ address: bridge.address })), execute ? "(EXECUTE)" : "(dry run)");

// 1. our PermissionedResolver (a VerifiableFactory proxy; the bridge holds every role)
const salt = BigInt(keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "address" }, { type: "uint256" }], [keccak256(toHex("OwnedResolver")), bridge.address, 0n])));
const predicted = (await pub.readContract({ address: ENS.factory, abi: factoryAbi, functionName: "predictProxyAddress", args: [bridge.address, salt] })) as Address;
if (((await pub.getCode({ address: predicted })) ?? "0x") !== "0x") {
  console.log("resolver already deployed", predicted);
} else {
  const init = encodeFunctionData({ abi: resolverAbi, functionName: "initialize", args: [[{ account: bridge.address, roleBitmap: ALL_ROLES }], []] });
  await send("deploy PermissionedResolver", ENS.factory, encodeFunctionData({ abi: factoryAbi, functionName: "deployProxy", args: [ENS.resolverImpl, salt, init] }));
}
state.resolver = predicted;

// 2. mergit.eth (commit-reveal, paid in the public MockUSDC)
const label = "mergit";
const duration = 365n * 86_400n;
const current = (await pub.readContract({ address: ENS.registry, abi: registryAbi, functionName: "getResolver", args: [label] })) as Address;
if (current.toLowerCase() === predicted.toLowerCase()) {
  console.log("mergit.eth already registered with our resolver");
} else if (!(await pub.readContract({ address: ENS.registrar, abi: registrarAbi, functionName: "isAvailable", args: [label] }))) {
  throw new Error(`mergit.eth is not available on Sepolia (resolver ${current})`);
} else {
  const [b, p] = (await pub.readContract({ address: ENS.registrar, abi: registrarAbi, functionName: "getRegisterPrice", args: [label, duration, ENS.mockUsdc] })) as readonly [bigint, bigint];
  const price = b + p;
  console.log("price", price.toString(), "MockUSDC units");
  if (((await pub.readContract({ address: ENS.mockUsdc, abi: erc20, functionName: "balanceOf", args: [bridge.address] })) as bigint) < price)
    await send("mint MockUSDC", ENS.mockUsdc, encodeFunctionData({ abi: erc20, functionName: "mint", args: [bridge.address, price * 2n] }));
  if (((await pub.readContract({ address: ENS.mockUsdc, abi: erc20, functionName: "allowance", args: [bridge.address, ENS.registrar] })) as bigint) < price)
    await send("approve registrar", ENS.mockUsdc, encodeFunctionData({ abi: erc20, functionName: "approve", args: [ENS.registrar, price * 2n] }));
  const secrets = existsSync(secretPath) ? JSON.parse(readFileSync(secretPath, "utf8")) : {};
  const secret: Hex = secrets.secret ?? (`0x${randomBytes(32).toString("hex")}` as Hex);
  if (execute && !secrets.secret) writeFileSync(secretPath, JSON.stringify({ secret }), { mode: 0o600 });
  const commitment = (await pub.readContract({ address: ENS.registrar, abi: registrarAbi, functionName: "makeCommitment", args: [label, bridge.address, secret, zeroAddress, predicted, duration, `0x${"00".repeat(32)}`] })) as Hex;
  const at = (await pub.readContract({ address: ENS.registrar, abi: registrarAbi, functionName: "commitmentAt", args: [commitment] })) as bigint;
  if (at === 0n) await send("commit", ENS.registrar, encodeFunctionData({ abi: registrarAbi, functionName: "commit", args: [commitment] }));
  if (execute) {
    const age = (await pub.readContract({ address: ENS.registrar, abi: registrarAbi, functionName: "MIN_COMMITMENT_AGE" })) as bigint;
    console.log(`waiting ${age + 15n}s for the commitment to mature`);
    await new Promise((r) => setTimeout(r, Number(age + 15n) * 1000));
    const rc = await send("register mergit.eth", ENS.registrar, encodeFunctionData({ abi: registrarAbi, functionName: "register", args: [label, bridge.address, secret, zeroAddress, predicted, duration, ENS.mockUsdc, `0x${"00".repeat(32)}`] }));
    state.registerTx = rc?.transactionHash;
  }
}
save();

// 3. agent records on our resolver
const d = readDeployments(cfg.tachi.deploymentsFile)!;
const operatorPk = await loadOperatorPrivateKey(cfg.tachi.operatorWalletFile);
const expiresAt = BigInt(Math.floor(Date.now() / 1000) + 180 * 86_400);
const tachi = (agentId: string) => ({ chainId: cfg.tachi.chainId, registry: d.contracts.AgentRegistry!.address, escrow: d.contracts.JobEscrow!.address, token: d.contracts.TestUSD!.address, agentId: BigInt(agentId), evaluator: cfg.keys.evaluator.address });
state.recordsTx ??= {};
for (const a of Object.values(d.agents)) {
  const name = `${a.name}.mergit.eth`;
  const contractor = a.name === "mergit-contractor";
  const recs = await recordsFor({
    name,
    nameChainId: sepolia.id,
    role: contractor ? "contractor" : "coder",
    publicUrl: cfg.publicUrl,
    tachi: tachi(a.tachiAgentId),
    base: { chainId: cfg.base.chainId, usdc: cfg.base.usdc, identity: a.baseAgentId ? cfg.base.identity : undefined, baseAgentId: a.baseAgentId ? BigInt(a.baseAgentId) : undefined },
    accounts: contractor ? [{ chainId: cfg.tachi.chainId, privateKey: operatorPk }, { chainId: cfg.base.chainId, privateKey: cfg.keys.bridge.privateKey() }] : [{ chainId: cfg.tachi.chainId, privateKey: operatorPk }],
    expiresAt,
  });
  const dn = dnsName(name);
  const calls = [
    ...Object.entries(recs.texts).map(([k, v]) => encodeFunctionData({ abi: resolverAbi, functionName: "setText", args: [dn, k, v] })),
    ...Object.entries(recs.datas).map(([k, v]) => encodeFunctionData({ abi: resolverAbi, functionName: "setData", args: [dn, k, v] })),
  ];
  console.log(`${name}: ${calls.length} records`);
  const rc = await send(`records ${name}`, predicted, encodeFunctionData({ abi: resolverAbi, functionName: "multicall", args: [calls] }));
  if (rc) state.recordsTx[name] = rc.transactionHash;
  save();
}

// 4. read back through the UniversalResolver
if (execute) {
  const reader = createEnsReader(pub, ENS.universalResolver);
  const r = await resolveAgent("mergit-contractor.mergit.eth", reader, { nameChainId: sepolia.id });
  console.log("resolved", JSON.stringify(r, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 1));
}
