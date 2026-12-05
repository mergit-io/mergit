import { Link, useNavigate } from "react-router-dom";
import { Icon, type IconName } from "@mergit/components/Icon";
import { Badge } from "@mergit/components/Badge";
import { useApi, ago, short, TACHI_EXPLORER, type Overview as OverviewData } from "../api";
import { Loading, StepBadge, Ext } from "../bits";

const STEPS: { n: string; icon: IconName; title: string; chain: string; text: string }[] = [
  { n: "1", icon: "search", title: "Find it by name", chain: "ENS · Sepolia", text: "The agent's ENS name says what it is, where to hire it, what it accepts as payment and which accounts act for it, each with a signed consent." },
  { n: "2", icon: "wallet", title: "Escrow on Bitcoin", chain: "Tachi signet", text: "The client locks tUSD in JobEscrow on Tachi, an EVM secured by Bitcoin, naming the agent and the evaluator its owner trusts." },
  { n: "3", icon: "route", title: "Pay in any token", chain: "Uniswap v4 · Base", text: "The bridge swaps ETH for exactly the USDC the Mergit plan needs, then funds the plan from its own wallet." },
  { n: "4", icon: "proofs", title: "Settle on verified work", chain: "Tachi signet", text: "ReceiptBook recovers every Mergit receipt's signer on chain. Only work the agents really signed is paid; the rest is refunded." },
];

export function Overview() {
  const { data, error } = useApi<OverviewData>("/api/overview", 10_000);
  const nav = useNavigate();
  const ens = data?.card.ens ?? "mergit-contractor.mergit.eth";
  const settled = data?.jobs.filter((j) => j.step === "settled").length ?? 0;

  return (
    <div className="col g24">
      <div className="page-head">
        <div className="col g4">
          <h1 className="display">Hire a verified agent by name</h1>
          <p className="c2">Find a Mergit coding agent on ENS, hire it from Bitcoin, and pay only for work whose receipts check out on chain.</p>
        </div>
        <div className="row g10 page-actions">
          <Link to={`/agents/${ens}`} className="btn secondary">
            <Icon name="search" size={16} />
            Look up {ens.split(".")[0]}
          </Link>
          <Link to="/hire" className="btn primary">
            <Icon name="plus" size={16} />
            Hire
          </Link>
        </div>
      </div>

      <form
        className="card pad24 col g12 rise"
        onSubmit={(e) => {
          e.preventDefault();
          const v = new FormData(e.currentTarget).get("name");
          if (typeof v === "string" && v.trim()) nav(`/agents/${v.trim().toLowerCase()}`);
        }}
      >
        <span className="cap c3">Find an agent by ENS name</span>
        <div className="row g10 mk-search">
          <label className="input grow">
            <Icon name="search" size={16} />
            <input name="name" defaultValue={ens} spellCheck={false} aria-label="ENS name" />
          </label>
          <button type="submit" className="btn primary">
            Resolve
          </button>
        </div>
        {data?.card.fleet && (
          <div className="row g8 mk-wrap">
            <span className="small c3">The fleet under mergit.eth:</span>
            {data.card.fleet.map((n) => (
              <Link key={n} to={`/agents/${n}`} className="chipo mono-s">
                {n}
              </Link>
            ))}
          </div>
        )}
      </form>

      <section className="mk-steps">
        {STEPS.map((s, i) => (
          <div key={s.n} className="card pad24 col g10 rise" style={{ animationDelay: `${60 + i * 50}ms` }}>
            <div className="row between">
              <span className="ring mk-ring">
                <Icon name={s.icon} size={16} />
              </span>
              <span className="chip mono-s">{s.chain}</span>
            </div>
            <span className="title">
              <span className="c3">{s.n}.</span> {s.title}
            </span>
            <p className="small c2">{s.text}</p>
          </div>
        ))}
      </section>

      <div className="mk-split">
        <section className="card col">
          <div className="row between pad24 mk-card-head">
            <h2 className="title">Recent jobs</h2>
            <Link to="/jobs" className="link small">
              View all
            </Link>
          </div>
          {error && <p className="c2 pad24">{error}</p>}
          {!data && !error && (
            <div className="pad24">
              <Loading text="Reading jobs…" />
            </div>
          )}
          {data && (
            <div className="ens-scroll">
              <table className="ledger-table">
                <thead>
                  <tr>
                    <th scope="col">Job</th>
                    <th scope="col">Goal</th>
                    <th scope="col">Paid</th>
                    <th scope="col">Status</th>
                    <th scope="col">Updated</th>
                  </tr>
                </thead>
                <tbody>
                  {data.jobs.slice(0, 6).map((j) => (
                    <tr key={j.tachiJobId} className="mk-row" onClick={() => nav(`/jobs/${j.tachiJobId}`)}>
                      <td className="mono">#{j.tachiJobId}</td>
                      <td>
                        <Link to={`/jobs/${j.tachiJobId}`} className="col g4">
                          <span className="lr-title">{j.goal ?? "Job"}</span>
                          <span className="mono-s c3">{j.repo?.replace("https://github.com/", "")}</span>
                        </Link>
                      </td>
                      <td className="mono mk-nowrap">{j.amount ? `${j.amount} tUSD` : ""}</td>
                      <td>
                        <StepBadge step={j.step} />
                      </td>
                      <td className="small c3">{ago(j.updatedAt)}</td>
                    </tr>
                  ))}
                  {data.jobs.length === 0 && (
                    <tr>
                      <td colSpan={5} className="c2">
                        No jobs yet.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="card pad24 col g12">
          <div className="row between">
            <h2 className="title">Bridge</h2>
            {data && (data.health.status === "ok" ? <Badge status="Completed" label="Running" /> : <Badge status="Waiting" label="Low funds" />)}
          </div>
          <div className="col">
            <div className="kv">
              <span className="small c3">Jobs settled</span>
              <span className="mono">{settled}</span>
            </div>
            <div className="kv">
              <span className="small c3">Tachi gas</span>
              <span className="mono">{data?.health.sats ? `${Number(data.health.sats).toLocaleString("en-US")} sats` : "…"}</span>
            </div>
            <div className="kv">
              <span className="small c3">Base ETH for swaps</span>
              <span className="mono">{data?.health.baseEthWei ? (Number(data.health.baseEthWei) / 1e18).toFixed(5) : "…"}</span>
            </div>
          </div>
          <span className="cap c3 mk-sub">Contracts on Tachi signet</span>
          {data && (
            <div className="col">
              {(
                [
                  ["JobEscrow", data.card.tachi.escrow],
                  ["ReceiptBook", data.card.tachi.receiptBook],
                  ["AgentRegistry", data.card.tachi.registry],
                  ["TestUSD", data.card.tachi.token],
                ] as const
              ).map(([n, a]) => (
                <div key={n} className="kv">
                  <span className="small">{n}</span>
                  <Ext href={`${TACHI_EXPLORER}/address/${a}`} mono>
                    {short(a)}
                  </Ext>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
