// Pay in ETH, receive exactly the USDC a Mergit plan needs: Uniswap v4 exact-output single-pool
// swap through the Universal Router on Base Sepolia.
//
// Encoding pinned to what the deployed router accepts (verified 2026-12-02 by decoding live swaps):
//  - v4-periphery 2827167f8bff2b6e7125e9bccbf9d03149e0d262 ExactOutputSingleParams
//    { PoolKey poolKey; bool zeroForOne; uint128 amountOut; uint128 amountInMaximum; bytes hookData }
//    (no `minHopPriceX36`, which only exists on v4-periphery main after #516)
//  - v4-periphery Actions.sol: SWAP_EXACT_OUT_SINGLE 0x08, SETTLE_ALL 0x0c, TAKE_ALL 0x0f
//  - universal-router Commands.sol: V4_SWAP 0x10, SWEEP 0x04
import { encodeAbiParameters, encodeFunctionData, parseAbi, parseAbiParameters, zeroAddress, concatHex } from "viem";
import { BaseError } from "viem";
import type { Address, Hex, PublicClient, WalletClient } from "viem";
import type { Config } from "./config.ts";

export const ACTIONS = { SWAP_EXACT_OUT_SINGLE: 0x08, SETTLE_ALL: 0x0c, TAKE_ALL: 0x0f } as const;
export const COMMANDS = { V4_SWAP: 0x10, SWEEP: 0x04 } as const;
export const TIERS = [
  { fee: 500, tickSpacing: 10 },
  { fee: 3000, tickSpacing: 60 },
  { fee: 10000, tickSpacing: 200 },
] as const;

export type Quote = { fee: number; tickSpacing: number; amountIn: bigint };

/** The swap reverted, on chain or in the pre-send simulation: safe to retry with a fresh quote. */
export class SwapReverted extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = "SwapReverted";
  }
}
const isRevert = (e: unknown) =>
  e instanceof BaseError && !!e.walk((x) => (x as Error).name === "ExecutionRevertedError" || (x as Error).name === "ContractFunctionRevertedError");

const POOL_KEY = "(address currency0,address currency1,uint24 fee,int24 tickSpacing,address hooks)";
const quoterAbi = parseAbi([
  `function quoteExactOutputSingle((${POOL_KEY} poolKey,bool zeroForOne,uint128 exactAmount,bytes hookData) params) returns (uint256 amountIn, uint256 gasEstimate)`,
]);
const routerAbi = parseAbi(["function execute(bytes commands, bytes[] inputs, uint256 deadline) payable"]);

const hex1 = (b: number) => `0x${b.toString(16).padStart(2, "0")}` as Hex;

export function poolKey(usdc: Address, t: { fee: number; tickSpacing: number }) {
  // ETH (address 0) sorts before any token, so it is currency0 and ETH -> USDC is zeroForOne.
  return { currency0: zeroAddress, currency1: usdc, fee: t.fee, tickSpacing: t.tickSpacing, hooks: zeroAddress };
}

/** Universal Router (commands, inputs) for: swap ETH -> exactly `usdcOut` USDC, then sweep leftover ETH to `recipient`. */
export function encodeExactOutEthToUsdc(usdc: Address, t: { fee: number; tickSpacing: number }, usdcOut: bigint, maxIn: bigint, recipient: Address) {
  const actions = concatHex([hex1(ACTIONS.SWAP_EXACT_OUT_SINGLE), hex1(ACTIONS.SETTLE_ALL), hex1(ACTIONS.TAKE_ALL)]);
  const swap = encodeAbiParameters(
    parseAbiParameters(`(${POOL_KEY} poolKey,bool zeroForOne,uint128 amountOut,uint128 amountInMaximum,bytes hookData)`),
    [{ poolKey: poolKey(usdc, t), zeroForOne: true, amountOut: usdcOut, amountInMaximum: maxIn, hookData: "0x" }],
  );
  const settle = encodeAbiParameters(parseAbiParameters("address currency, uint256 maxAmount"), [zeroAddress, maxIn]);
  const take = encodeAbiParameters(parseAbiParameters("address currency, uint256 minAmount"), [usdc, usdcOut]);
  const v4 = encodeAbiParameters(parseAbiParameters("bytes actions, bytes[] params"), [actions, [swap, settle, take]]);
  const sweep = encodeAbiParameters(parseAbiParameters("address token, address recipient, uint160 amountMin"), [zeroAddress, recipient, 0n]);
  return { commands: concatHex([hex1(COMMANDS.V4_SWAP), hex1(COMMANDS.SWEEP)]), inputs: [v4, sweep] };
}

export type UniswapDeps = { public: PublicClient; wallet: WalletClient; account: Address; cfg: Pick<Config, "base" | "uniswap"> };

export function createUniswap(d: UniswapDeps) {
  const { usdc } = d.cfg.base;
  async function quoteAll(usdcOut: bigint): Promise<Quote[]> {
    const out: Quote[] = [];
    for (const t of TIERS) {
      try {
        const { result } = await d.public.simulateContract({
          address: d.cfg.uniswap.quoter,
          abi: quoterAbi,
          functionName: "quoteExactOutputSingle",
          args: [{ poolKey: poolKey(usdc, t), zeroForOne: true, exactAmount: usdcOut, hookData: "0x" }],
        });
        out.push({ fee: t.fee, tickSpacing: t.tickSpacing, amountIn: result[0] });
      } catch {
        // pool missing or too thin for this amount: skip the tier
      }
    }
    return out;
  }
  return {
    quoteAll,
    /** Cheapest ETH input across fee tiers 500/3000/10000 for exactly `usdcOut` USDC. */
    async quoteExactOut(usdcOut: bigint): Promise<Quote> {
      const qs = await quoteAll(usdcOut);
      if (qs.length === 0) throw new SwapReverted(`no Uniswap v4 ETH/USDC pool can provide ${usdcOut} USDC units`);
      return qs.reduce((m, q) => (q.amountIn < m.amountIn ? q : m));
    },
    /** Swap ETH for exactly `usdcOut` USDC, spending at most `maxIn` wei; leftover ETH is swept back. */
    async swapExactOutEthToUsdc(usdcOut: bigint, maxIn: bigint, deadline: bigint, tier: { fee: number; tickSpacing: number }) {
      const { commands, inputs } = encodeExactOutEthToUsdc(usdc, tier, usdcOut, maxIn, d.account);
      const data = encodeFunctionData({ abi: routerAbi, functionName: "execute", args: [commands, inputs, deadline] });
      let txHash: Hex;
      try {
        txHash = await d.wallet.sendTransaction({ account: d.wallet.account ?? d.account, chain: d.wallet.chain, to: d.cfg.uniswap.universalRouter, data, value: maxIn });
      } catch (e) {
        if (isRevert(e)) throw new SwapReverted(`Uniswap swap would revert: ${(e as BaseError).shortMessage}`);
        throw e;
      }
      const rc = await d.public.waitForTransactionReceipt({ hash: txHash });
      if (rc.status !== "success") throw new SwapReverted(`Uniswap swap reverted: ${txHash}`);
      return { txHash, amountIn: maxIn };
    },
  };
}
export type Uniswap = Pick<ReturnType<typeof createUniswap>, "quoteExactOut" | "swapExactOutEthToUsdc">;
