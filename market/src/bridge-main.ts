// The bridge process: polls Tachi every 20 s and serves the public /jobs page.
// Usage: node --env-file=.env src/bridge-main.ts [--once]
import { TachiClient } from "@tachibtc/tachi-sdk-ts";
import { createPublicClient, createWalletClient, http, parseAbi } from "viem";
import type { Address, Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";
import { loadConfig } from "./config.ts";
import { openStore } from "./store.ts";
import { createTachiChain, loadOperatorKey } from "./tachi.ts";
import { createTachiEscrow } from "./escrow.ts";
import { createMergitClient } from "./mergit-api.ts";
import { createUniswap } from "./uniswap.ts";
import { createBase } from "./base.ts";
import { receiptProofs } from "./receipts.ts";
import { readDeployments } from "./deployments.ts";
import { runOnce, health } from "./bridge.ts";
import type { BridgeDeps } from "./bridge.ts";
import { createWeb } from "./web.ts";

const log = (m: string) => console.log(`${new Date().toISOString()} ${m}`);

export async function buildDeps() {
  const cfg = loadConfig();
  const d = readDeployments(cfg.tachi.deploymentsFile);
  if (!d?.contracts.JobEscrow || !d.agents["mergit-contractor"]) throw new Error(`deploy and register first (${cfg.tachi.deploymentsFile})`);
  const operator = await loadOperatorKey(cfg.tachi.operatorWalletFile);
  const tachi = createTachiChain({ client: new TachiClient({ baseUrl: cfg.tachi.rpc }), key: operator });
  const escrow = createTachiEscrow({ tachi, escrow: d.contracts.JobEscrow.address, chainId: cfg.tachi.chainId, evaluatorKey: () => cfg.keys.evaluator.privateKey() });

  const account = privateKeyToAccount(cfg.keys.bridge.privateKey());
  const pub = createPublicClient({ chain: baseSepolia, transport: http(cfg.base.rpc) });
  const wallet = createWalletClient({ chain: baseSepolia, transport: http(cfg.base.rpc), account });
  const uniswap = createUniswap({ public: pub, wallet, account: account.address, cfg });
  const base = createBase({ public: pub, wallet, account: account.address, escrow: cfg.base.escrow, usdc: cfg.base.usdc, uniswap, slippageBps: cfg.uniswap.slippageBps, deadlineSec: cfg.uniswap.deadlineSec });
  const mergit = createMergitClient({ api: cfg.mergit.api, appDomain: cfg.mergit.appDomain, account });

  const identityAbi = parseAbi(["function runtimeKeyOf(uint256) view returns (address)"]);
  const tachiIdByBase = new Map(Object.values(d.agents).filter((a) => a.baseAgentId).map((a) => [a.baseAgentId!, BigInt(a.tachiAgentId)]));
  const store = openStore(cfg.storePath);

  const deps: BridgeDeps = {
    now: () => Math.floor(Date.now() / 1000),
    contractorId: BigInt(d.agents["mergit-contractor"].tachiAgentId),
    evaluator: cfg.keys.evaluator.address,
    maxActiveJobs: cfg.jobs.maxActive,
    maxActivePerClient: cfg.jobs.maxActivePerClient,
    minBaseWei: cfg.jobs.minBaseWei,
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    tiers: cfg.tiers,
    minSats: cfg.jobs.minSats,
    minRemainingSec: cfg.jobs.minRemainingSec,
    category: cfg.mergit.category,
    store,
    escrow,
    mergit,
    base,
    proofs: (plan) =>
      receiptProofs(plan, {
        getTxInput: async (hash) => (await pub.getTransaction({ hash })).input as Hex,
        runtimeKeyOf: (id) => pub.readContract({ address: cfg.base.identity, abi: identityAbi, functionName: "runtimeKeyOf", args: [id] }) as Promise<Address>,
        tachiAgentId: (id) => tachiIdByBase.get(id.toString()),
      }),
    log,
  };
  const card = {
    name: "mergit-contractor",
    ens: "mergit-contractor.mergit.eth",
    description: "Hire a verified Mergit coding agent from Bitcoin (Tachi). Pay in tUSD; settlement requires the Mergit agents' own receipt signatures.",
    tachi: {
      chainId: cfg.tachi.chainId,
      rpc: cfg.tachi.rpc,
      escrow: d.contracts.JobEscrow.address,
      registry: d.contracts.AgentRegistry!.address,
      receiptBook: d.contracts.ReceiptBook!.address,
      token: d.contracts.TestUSD!.address,
      agentId: d.agents["mergit-contractor"].tachiAgentId,
      evaluator: cfg.keys.evaluator.address,
    },
    tiers: Object.fromEntries(Object.entries(cfg.tiers).map(([k, t]) => [k, { tusd: t.tusd.toString(), mergitBudgetUsdc: t.usdcBudget.toString() }])),
    faucet: { token: d.contracts.TestUSD!.address, function: "faucet()", amount: cfg.jobs.faucetAmount.toString(), per: "24h" },
    spec: { repo_url: "https://github.com/<owner>/<repo>", ref: "main", goal: "<what to fix>", tier: "small" },
    jobs: `${cfg.publicUrl}/jobs`,
  };
  return { cfg, deps, card };
}

if (import.meta.main) {
  const { cfg, deps, card } = await buildDeps();
  const once = process.argv.includes("--once");
  if (!once) {
    const web = createWeb({
      store: deps.store,
      health: () => health(deps),
      links: { tachiExplorer: cfg.tachi.explorer, baseExplorer: cfg.base.explorer, mergitApp: cfg.mergit.app },
      card,
    });
    const s = await web.listen(cfg.port);
    log(`web on :${s.port}`);
  }
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const r = await runOnce(deps);
      if (r.advanced) log(`tick ${JSON.stringify(r)}`);
    } catch (e) {
      log(`tick failed: ${(e as Error).message.slice(0, 300)}`);
    } finally {
      running = false;
    }
  };
  await tick();
  if (!once) setInterval(tick, cfg.jobs.pollMs);
}
