import { Link, useParams } from "react-router-dom";
import { Icon } from "@mergit/components/Icon";
import { Badge } from "@mergit/components/Badge";
import { useApi, short, TERMINAL, type JobDetail } from "../api";
import { Loading, StepBadge, Ext, Fact } from "../bits";

const DOT: Record<string, string> = { done: "ok", active: "run", pending: "wait", skipped: "skip", failed: "bad" };

export function Job() {
  const { id = "" } = useParams();
  const { data: j, error } = useApi<JobDetail>(`/api/jobs/${id}`, 4000, (d) => !TERMINAL.has(d.step));

  if (error) return <p className="c2">{error === "no such job" ? `There is no job #${id}.` : error}</p>;
  if (!j) return <Loading text="Reading the job…" />;

  return (
    <div className="col g24">
      <div className="page-head">
        <div className="col g6">
          <Link to="/jobs" className="row g6 small c3 crumb">
            <Icon name="chevronLeft" size={14} />
            Jobs
            <span className="mono-s">/ #{j.tachiJobId}</span>
          </Link>
          <div className="row g12 mk-wrap">
            <h1 className="heading lr-title mk-title">{j.goal ?? `Job #${j.tachiJobId}`}</h1>
            <StepBadge step={j.step} />
          </div>
          <p className="c2">
            {j.repo ? <Ext href={j.repo}>{j.repo.replace("https://github.com/", "")}</Ext> : null}
            {j.amount ? ` · ${j.amount} tUSD escrowed on Bitcoin` : ""}
            {j.hiredByName ? ` · hired by name: ${j.hiredByName}` : ""}
          </p>
        </div>
        <div className="row g10 page-actions">
          {j.links.mergitRun && (
            <a className="btn secondary" href={j.links.mergitRun} target="_blank" rel="noreferrer">
              <Icon name="external" size={16} />
              Mergit run
            </a>
          )}
          {j.links.settle && (
            <a className="btn primary" href={j.links.settle} target="_blank" rel="noreferrer">
              <Icon name="proofs" size={16} />
              Settlement on Tachi
            </a>
          )}
        </div>
      </div>

      <div className="mk-split">
        <section className="card pad24 col g16" aria-labelledby="mk-tl">
          <div className="row between">
            <h2 id="mk-tl" className="title">
              From Bitcoin to Base and back
            </h2>
            {!TERMINAL.has(j.step) && <span className="small c3">Updates every few seconds</span>}
          </div>
          <ol className="mk-timeline">
            {j.timeline.map((t) => (
              <li key={t.key} className={`mk-tl ${DOT[t.state]}`}>
                <span className="mk-dot" aria-hidden="true">
                  {t.state === "done" && <Icon name="tick" size={12} stroke={2.6} />}
                  {t.state === "failed" && <Icon name="x" size={12} stroke={2.6} />}
                  {t.state === "active" && <Icon name="running" size={12} stroke={2.4} className="spin" />}
                </span>
                <div className="col g4 min0">
                  <div className="row between g12 mk-wrap">
                    <span className="strong">{t.title}</span>
                    {t.link && (
                      <Ext href={t.link}>
                        <span className="small">{t.linkLabel ?? "Open"}</span>
                      </Ext>
                    )}
                  </div>
                  {t.detail && <span className="small c2">{t.detail}</span>}
                  {t.state === "skipped" && <span className="mono-s c3">skipped</span>}
                </div>
              </li>
            ))}
          </ol>
        </section>

        <div className="col g16">
          <section className="card pad24 col g8">
            <h2 className="title">Job</h2>
            <div className="col">
              <Fact label="Tachi job">#{j.tachiJobId}</Fact>
              <Fact label="Client">{j.client ? <span className="mono">{short(j.client)}</span> : <span className="c3">…</span>}</Fact>
              <Fact label="Tier">{j.tier ?? "…"}</Fact>
              <Fact label="Mergit budget">{j.budgetUsdc ? `${j.budgetUsdc} USDC` : <span className="c3">–</span>}</Fact>
              <Fact label="Expires">{j.expiry ? new Date(j.expiry).toLocaleString() : "…"}</Fact>
              <Fact label="Outcome">{j.verdict ?? <span className="c3">pending</span>}</Fact>
            </div>
            {j.lastError && j.step !== "settled" && <p className="small c3">{j.lastError}</p>}
          </section>

          <section className="card pad24 col g8">
            <h2 className="title">Mergit tasks</h2>
            {!j.tasks && <p className="small c2">{j.planUuid ? "Reading the plan from Mergit…" : "Mergit has not planned this job yet."}</p>}
            {j.tasks && (
              <div className="col">
                {j.tasks.map((t) => (
                  <div key={t.index} className="kv mk-task">
                    <span className="col g4 min0">
                      <span className="small lr-title">{t.title}</span>
                      <span className="mono-s c3">
                        task {t.index}
                        {t.agentId ? ` · mergit-coder-${Number(t.agentId) - 1}` : ""}
                        {t.attempts > 1 ? ` · ${t.attempts} attempts` : ""}
                      </span>
                      <span className="row g8 small">
                        {t.receipt && <Ext href={t.receipt}>receipt</Ext>}
                        {t.verdictTx && <Ext href={t.verdictTx}>verdict</Ext>}
                      </span>
                    </span>
                    {t.verdict === "pass" ? <Badge status="Verified" label="Pass" /> : t.verdict ? <Badge status="Failed" label={t.verdict} /> : <Badge status="Running" label={t.status ?? "Working"} />}
                  </div>
                ))}
              </div>
            )}
            <p className="small c3">Receipts are EIP-712 signatures by each agent's runtime key, committed on Base. The settlement on Tachi re-checks every one.</p>
          </section>
        </div>
      </div>
    </div>
  );
}
