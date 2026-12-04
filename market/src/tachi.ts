// Tachi (Bitcoin L2, EVM) client: reads via evmCall, writes as TxCall/TxDeploy paid in sats from VTXOs.
// All writes from one key go through a single serial queue: each tx spends the key's VTXOs and
// the next one must see the change/refund VTXOs and the next nonce.
import { readFileSync } from "node:fs";
import { schnorr } from "@noble/curves/secp256k1";
import { bytesToHex } from "@noble/hashes/utils";
import {
  buildCallTx,
  buildDeployTx,
  signEVMTx,
  evmTxHash,
  maxGasFeeSats,
  evmAddressFromPubKey,
  contractAddress,
  MAX_GAS_PER_EVM_CALL,
} from "@tachibtc/tachi-sdk-ts";
import type { TachiClient, EVMReceipt } from "@tachibtc/tachi-sdk-ts";
import type { Address, Hex } from "viem";

export class TachiGasCap extends Error {
  gas: number;
  constructor(gas: number, what: string) {
    super(`${what} needs ${gas} gas; Tachi allows at most ${MAX_GAS_PER_EVM_CALL} per transaction`);
    this.name = "TachiGasCap";
    this.gas = gas;
  }
}
export class TachiRejected extends Error {
  code: number;
  log: string;
  constructor(code: number, log: string) {
    super(`Tachi CheckTx rejected the transaction (code ${code}): ${log}`);
    this.name = "TachiRejected";
    this.code = code;
    this.log = log;
  }
}
export class TachiReverted extends Error {
  hash?: string;
  returnData?: string;
  constructor(reason: string, hash?: string, returnData?: string) {
    super(`Tachi execution reverted: ${reason}${hash ? ` (tx ${hash})` : ""}`);
    this.name = "TachiReverted";
    this.hash = hash;
    this.returnData = returnData;
  }
}

/** A Tachi signing key. `address` is the Tachi EVM address (from the x-only key). */
export type TachiKey = { pubKeyHex: string; address: Address; sign: (h: Uint8Array) => Uint8Array; toJSON(): { address: Address } };

export function keyFromPrivate(priv: Hex | Uint8Array): TachiKey {
  const sk = typeof priv === "string" ? priv.replace(/^0x/, "") : bytesToHex(priv);
  const pubKeyHex = bytesToHex(schnorr.getPublicKey(sk));
  const address = evmAddressFromPubKey(pubKeyHex) as Address;
  return Object.freeze({ pubKeyHex, address, sign: (h: Uint8Array) => schnorr.sign(h, sk), toJSON: () => ({ address }) });
}

/** The Tachi operator's secp256k1 private key: BIP-84 receive key 0 of the signet wallet that owns the vault's VTXOs. */
export async function loadOperatorPrivateKey(walletFile: string): Promise<Hex> {
  const { mnemonic } = JSON.parse(readFileSync(walletFile, "utf8"));
  const wa = await import("@tachibtc/taurus-wallet-aggregator");
  const ks = wa.Keystore.fromMnemonic(mnemonic, "", wa.getNetwork("signet"), "p2wpkh", 0);
  const node = ks.signerFor(false, 0);
  if (!node.privateKey) throw new Error("operator key has no private key");
  return `0x${bytesToHex(new Uint8Array(node.privateKey))}`;
}

export async function loadOperatorKey(walletFile: string): Promise<TachiKey> {
  return keyFromPrivate(await loadOperatorPrivateKey(walletFile));
}

type Client = Pick<TachiClient, "evmCall" | "getEvmNonce" | "sendEvmTx" | "getEvmReceipt" | "getAddressVtxos">;
export type Pay = { pubKeyHex: string; sats: bigint };
export type SendResult = { hash: string; receipt: EVMReceipt; gasLimit: bigint };

export type TachiChainOptions = {
  client: Client;
  key: TachiKey;
  gasPrice?: bigint;
  pollMs?: number;
  receiptTimeoutMs?: number;
};

const DEPLOY_SIM_MAX = 950_000;

export function createTachiChain(o: TachiChainOptions) {
  const { client, key } = o;
  const gasPrice = o.gasPrice ?? 1n;
  const pollMs = o.pollMs ?? 2000;
  const receiptTimeoutMs = o.receiptTimeoutMs ?? 60_000;
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = queue.then(fn, fn);
    queue = run.catch(() => undefined);
    return run;
  };

  async function spendable() {
    const r = await client.getAddressVtxos(key.pubKeyHex);
    return (r.vtxos ?? []).filter((v) => !v.spent && !v.locked).sort((a, b) => b.amount - a.amount);
  }

  async function waitReceipt(hash: string): Promise<EVMReceipt> {
    const deadline = Date.now() + receiptTimeoutMs;
    for (;;) {
      try {
        return await client.getEvmReceipt(hash);
      } catch (e) {
        if (Date.now() > deadline) throw new Error(`no Tachi receipt for ${hash} after ${receiptTimeoutMs} ms: ${(e as Error).message}`);
        await new Promise((r) => setTimeout(r, pollMs));
      }
    }
  }

  async function submit(kind: "call" | "deploy", gasLimit: bigint, body: { to?: Hex; data: Hex }, pay: Pay[] = []): Promise<SendResult> {
    const nonce = await client.getEvmNonce(key.pubKeyHex);
    const paid = pay.reduce((s, p) => s + p.sats, 0n);
    const need = maxGasFeeSats({ gasLimit, gasPrice }) + paid;
    const inputs: string[] = [];
    let total = 0n;
    for (const v of await spendable()) {
      if (total >= need) break;
      inputs.push(v.id);
      total += BigInt(v.amount);
    }
    if (total < need) throw new Error(`insufficient sats on Tachi: have ${total}, need ${need}`);
    const outputs = [];
    const change = total - need;
    if (change > 0n) outputs.push({ owner: key.pubKeyHex, amount: change });
    for (const p of pay) outputs.push({ owner: p.pubKeyHex, amount: p.sats });
    const common = { inputs, outputs, pubKey: key.pubKeyHex, nonce, gasLimit, gasPrice };
    const tx = kind === "deploy" ? buildDeployTx({ ...common, initCode: body.data }) : buildCallTx({ ...common, to: body.to!, data: body.data });
    const signed = await signEVMTx(tx, key.sign);
    const hash = await evmTxHash(signed);
    const res = (await client.sendEvmTx(signed)) as { result?: { code?: number; log?: string } };
    const code = res?.result?.code ?? 0;
    if (code !== 0) throw new TachiRejected(code, res?.result?.log ?? "");
    const receipt = await waitReceipt(hash);
    if (receipt.status !== 1) throw new TachiReverted(receipt.error ?? "status 0", hash, receipt.return_data);
    return { hash, receipt, gasLimit };
  }

  return {
    key,
    address: () => key.address,
    async satsBalance(): Promise<bigint> {
      return (await spendable()).reduce((s, v) => s + BigInt(v.amount), 0n);
    },
    /** Read-only call; returns return_data. Throws TachiReverted on revert. */
    async call(to: Hex, data: Hex): Promise<Hex> {
      const r = await client.evmCall({ from: key.address, to, data });
      if (r.status !== 1) throw new TachiReverted(r.error ?? "call reverted", undefined, r.return_data);
      return (r.return_data ?? "0x") as Hex;
    },
    /** Simulate, then send with gasLimit = ceil(gas_used * 1.2) (must be <= 1M). */
    send(to: Hex, data: Hex, opts: { pay?: Pay[] } = {}): Promise<SendResult> {
      return serial(async () => {
        const sim = await client.evmCall({ from: key.address, to, data });
        if (sim.status !== 1) throw new TachiReverted(sim.error ?? "simulation reverted", undefined, sim.return_data);
        const gasLimit = BigInt(Math.ceil(sim.gas_used * 1.2));
        if (gasLimit > MAX_GAS_PER_EVM_CALL) throw new TachiGasCap(Number(gasLimit), "call (with 1.2x headroom)");
        return submit("call", gasLimit, { to, data }, opts.pay);
      });
    },
    /** Deploys are deterministic: gasLimit = sim +5%, capped at 1M; refuse a sim above 950k. */
    deploy(initCode: Hex): Promise<SendResult & { address: Address }> {
      return serial(async () => {
        const sim = await client.evmCall({ from: key.address, data: initCode });
        if (sim.status !== 1) throw new TachiReverted(sim.error ?? "deploy simulation reverted");
        if (sim.gas_used > DEPLOY_SIM_MAX) throw new TachiGasCap(sim.gas_used, "deploy");
        let gasLimit = BigInt(Math.ceil(sim.gas_used * 1.05));
        if (gasLimit > MAX_GAS_PER_EVM_CALL) gasLimit = MAX_GAS_PER_EVM_CALL;
        const nonce = await client.getEvmNonce(key.pubKeyHex);
        const r = await submit("deploy", gasLimit, { data: initCode });
        const address = (r.receipt.contract_address ?? contractAddress(key.pubKeyHex, nonce)) as Address;
        return { ...r, address };
      });
    },
  };
}
export type TachiChain = ReturnType<typeof createTachiChain>;
