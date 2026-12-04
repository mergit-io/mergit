// Live ENS record reads through the ENSv2 UniversalResolver (resolve(dnsName, calldata)), so
// subnames answered by a parent's resolver (ENSIP-10 wildcard) work the same as direct names.
import { decodeFunctionResult, encodeFunctionData, namehash, parseAbi, toHex } from "viem";
import { packetToBytes } from "viem/ens";
import type { Address, Hex, PublicClient } from "viem";
import type { RecordReader } from "./ens.ts";

const urAbi = parseAbi(["function resolve(bytes name, bytes data) view returns (bytes, address)"]);
const recAbi = parseAbi(["function text(bytes32 node, string key) view returns (string)", "function data(bytes32 node, string key) view returns (bytes)"]);
export const dnsName = (name: string): Hex => toHex(packetToBytes(name));

export function createEnsReader(pub: Pick<PublicClient, "readContract">, universalResolver: Address): RecordReader {
  const call = async (name: string, fn: "text" | "data", key: string) => {
    const data = encodeFunctionData({ abi: recAbi, functionName: fn, args: [namehash(name), key] });
    try {
      const [res] = (await pub.readContract({ address: universalResolver, abi: urAbi, functionName: "resolve", args: [dnsName(name), data] })) as readonly [Hex, Address];
      return decodeFunctionResult({ abi: recAbi, functionName: fn, data: res });
    } catch {
      return fn === "text" ? "" : "0x"; // unset record or no resolver
    }
  };
  return {
    text: (name, key) => call(name, "text", key) as Promise<string>,
    data: (name, key) => call(name, "data", key) as Promise<Hex>,
  };
}
