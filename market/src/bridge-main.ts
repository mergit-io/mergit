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
import { createWeb, type WebDeps } from "./web.ts";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { sepolia } from "viem/chains";
import { createEnsReader } from "./ens-reader.ts";
import { resolveAgent } from "./ens.ts";
import { agentView } from "./agent-view.ts";
import { hireByName, HIRE_ABI } from "./hire.ts";
import { decodeFunctionResult, encodeFunctionData } from "viem";
import { keyFromPrivate } from "./tachi.ts";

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
    planKeyPrefix: `tachi-${d.contracts.JobEscrow.address.toLowerCase()}`,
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
    fleet: Object.keys(d.agents).map((n) => `${n}.mergit.eth`),
  };
  return { cfg, deps, card, tachi, mergit, d };
}

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const UNIVERSAL_RESOLVER = "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe" as const;

/** The site's extra powers: live ENS lookups, Mergit task lists, and the passcode-gated Hire button. */
export function siteDeps(b: Awaited<ReturnType<typeof buildDeps>>, env = process.env): Partial<WebDeps> {
  const { cfg, tachi, mergit, d } = b;
  const sepoliaPub = createPublicClient({ chain: sepolia, transport: http(env.SEPOLIA_RPC ?? "https://ethereum-sepolia-rpc.publicnode.com") });
  const ens = createEnsReader(sepoliaPub, UNIVERSAL_RESOLVER);
  const tokens = { [d.contracts.TestUSD!.address.toLowerCase()]: "tUSD", [cfg.base.usdc.toLowerCase()]: "USDC" };
  const readVia = (call: (to: Address, data: Hex) => Promise<Hex>) => async <T>(to: Address, functionName: string, args: unknown[]) =>
    decodeFunctionResult({ abi: HIRE_ABI, functionName, data: await call(to, encodeFunctionData({ abi: HIRE_ABI, functionName, args } as never)) } as never) as T;
  const read = readVia((to, data) => tachi.call(to, data));

  const cache = new Map<string, { at: number; v: Promise<Record<string, unknown>> }>();
  const agent = (name: string) => {
    const c = cache.get(name);
    if (c && Date.now() - c.at < 30_000) return c.v;
    const v = agentView(name, ens, {
      nameChainId: sepolia.id,
      tokens,
      registry: (t) => ({ ownerOf: (id) => read<string>(t.registry, "ownerOf", [id]), tokenURI: (id) => read<string>(t.registry, "tokenURI", [id]) }),
    }) as Promise<Record<string, unknown>>;
    cache.set(name, { at: Date.now(), v });
    v.catch(() => cache.delete(name));
    return v;
  };

  const historyFile = join(ROOT, "deployments", "history.json");
  const history = existsSync(historyFile) ? JSON.parse(readFileSync(historyFile, "utf8")).jobs : undefined;
  const siteDir = join(ROOT, "site", "dist");

  let hire: WebDeps["hire"];
  const client = cfg.keys.clientDemo;
  if (client) {
    const me = createTachiChain({ client: new TachiClient({ baseUrl: cfg.tachi.rpc }), key: keyFromPrivate(client.privateKey()) });
    hire = {
      passcode: env.HIRE_PASSCODE,
      repos: (env.HIRE_REPOS ?? "https://github.com/OfficialAbhinavSingh/mergit-e2e-sandbox").split(",").map((x) => x.trim()).filter(Boolean),
      maxPerDay: Number(env.HIRE_MAX_PER_DAY ?? 5),
      run: (i) =>
        hireByName(i, {
          resolve: (name) => resolveAgent(name, ens, { nameChainId: sepolia.id }),
          call: (to, data) => me.call(to, data),
          send: (to, data) => me.send(to, data),
          address: () => me.address(),
          now: () => Math.floor(Date.now() / 1000),
          tiers: Object.fromEntries(Object.entries(cfg.tiers).map(([k, t]) => [k, t.tusd])),
        }),
    };
  }
  return { agent, plan: (uuid) => mergit.getPlan(uuid), hire, history, siteDir: existsSync(join(siteDir, "index.html")) ? siteDir : undefined };
}

if (import.meta.main) {
  const built = await buildDeps();
  const { cfg, deps, card } = built;
  const once = process.argv.includes("--once");
  // --web-only: serve the site and API without polling or writing to any chain (local previews).
  const webOnly = process.argv.includes("--web-only");
  if (!once) {
    const web = createWeb({
      store: deps.store,
      health: () => health(deps),
      links: { tachiExplorer: cfg.tachi.explorer, baseExplorer: cfg.base.explorer, mergitApp: cfg.mergit.app },
      card,
      ...siteDeps(built),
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
  if (!webOnly) {
    await tick();
    if (!once) setInterval(tick, cfg.jobs.pollMs);
  }
}
