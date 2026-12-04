// Base Sepolia side of the bridge: hold USDC, top it up through Uniswap, fund Mergit plans
// from the bridge's own wallet (Escrow.fundPlan, the requester-funded path).
import { parseAbi } from "viem";
import type { Address, Hex, PublicClient, WalletClient } from "viem";
import { applyBps } from "./units.ts";
import type { Uniswap } from "./uniswap.ts";

const erc20 = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
]);
export const escrowAbi = parseAbi([
  "function fundPlan(bytes32 planId, uint256 amount)",
  "function planOf(bytes32 planId) view returns (address requester, uint8 tier, uint256 available, bool closed)",
]);

export type BaseDeps = {
  public: Pick<PublicClient, "readContract" | "waitForTransactionReceipt" | "getBalance">;
  wallet: Pick<WalletClient, "writeContract"> & { chain?: WalletClient["chain"]; account?: WalletClient["account"] };
  account: Address;
  escrow: Address;
  usdc: Address;
  uniswap: Uniswap;
  slippageBps: bigint;
  deadlineSec: number;
};

export function createBase(d: BaseDeps) {
  const write = async (address: Address, abi: typeof erc20 | typeof escrowAbi, functionName: string, args: unknown[]) => {
    const hash = (await d.wallet.writeContract({ address, abi, functionName, args, account: d.wallet.account ?? d.account, chain: d.wallet.chain } as never)) as Hex;
    const rc = await d.public.waitForTransactionReceipt({ hash });
    if (rc.status !== "success") throw new Error(`${functionName} reverted: ${hash}`);
    return hash;
  };
  const usdcBalance = () => d.public.readContract({ address: d.usdc, abi: erc20, functionName: "balanceOf", args: [d.account] }) as Promise<bigint>;

  return {
    usdcBalance,
    ethBalance: () => d.public.getBalance({ address: d.account }),
    /** Make sure the bridge holds `need` USDC: swap only the shortfall, maxIn = quote * (1 + slippage). */
    async ensureUsdc(need: bigint): Promise<{ swapped: bigint; txHash?: Hex; amountIn?: bigint }> {
      const bal = await usdcBalance();
      if (bal >= need) return { swapped: 0n };
      const short = need - bal;
      const q = await d.uniswap.quoteExactOut(short);
      const maxIn = applyBps(q.amountIn, 10_000n + d.slippageBps);
      const deadline = BigInt(Math.floor(Date.now() / 1000) + d.deadlineSec);
      const r = await d.uniswap.swapExactOutEthToUsdc(short, maxIn, deadline, q);
      return { swapped: short, txHash: r.txHash, amountIn: r.amountIn };
    },
    /** approve (only if the allowance is short) + Escrow.fundPlan from the bridge wallet. */
    async fundPlan(planId: Hex, amount: bigint): Promise<Hex> {
      const allowance = (await d.public.readContract({ address: d.usdc, abi: erc20, functionName: "allowance", args: [d.account, d.escrow] })) as bigint;
      if (allowance < amount) await write(d.usdc, erc20, "approve", [d.escrow, amount]);
      return write(d.escrow, escrowAbi, "fundPlan", [planId, amount]);
    },
    /** A plan is funded once Escrow has a requester for it. */
    async planFunded(planId: Hex): Promise<boolean> {
      const r = (await d.public.readContract({ address: d.escrow, abi: escrowAbi, functionName: "planOf", args: [planId] })) as readonly [Address, number, bigint, boolean];
      return r[0] !== "0x0000000000000000000000000000000000000000";
    },
  };
}
export type Base = ReturnType<typeof createBase>;
