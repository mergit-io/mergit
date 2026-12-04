// Live check: the bridge swaps ETH for exactly N USDC units on Base Sepolia via Uniswap v4.
// Usage: node --env-file=.env scripts/swap-live.ts [usdcUnits=100000]
import { createPublicClient, createWalletClient, http, formatEther } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";
import { loadConfig } from "../src/config.ts";
import { createUniswap } from "../src/uniswap.ts";
import { applyBps } from "../src/units.ts";

const cfg = loadConfig();
const account = privateKeyToAccount(cfg.keys.bridge.privateKey());
const pub = createPublicClient({ chain: baseSepolia, transport: http(cfg.base.rpc) });
const wallet = createWalletClient({ chain: baseSepolia, transport: http(cfg.base.rpc), account });
const uni = createUniswap({ public: pub, wallet, account: account.address, cfg });
const out = BigInt(process.argv[2] ?? "100000");
console.log("bridge", account.address, "ETH", formatEther(await pub.getBalance({ address: account.address })));
for (const q of await uni.quoteAll(out)) console.log(`quote fee ${q.fee}: ${formatEther(q.amountIn)} ETH`);
const q = await uni.quoteExactOut(out);
const r = await uni.swapExactOutEthToUsdc(out, applyBps(q.amountIn, 10_000n + cfg.uniswap.slippageBps), BigInt(Math.floor(Date.now() / 1000) + cfg.uniswap.deadlineSec), q);
console.log(`swapped for ${out} USDC units in the ${q.fee} pool: ${cfg.base.explorer}/tx/${r.txHash}`);
