import { Link, useNavigate } from "react-router-dom";
import { Icon } from "@mergit/components/Icon";
import { useApi, ago, type JobView } from "../api";
import { Loading, StepBadge, Ext } from "../bits";

export function Jobs() {
  const { data, error } = useApi<{ jobs: JobView[] }>("/api/jobs", 10_000);
  const nav = useNavigate();
  return (
    <div className="col g24">
      <div className="page-head">
        <div className="col g4">
          <h1 className="display">Jobs</h1>
          <p className="c2">Every job escrowed with mergit-contractor on Tachi, as the bridge sees it.</p>
        </div>
        <div className="row g10 page-actions">
          <Link to="/hire" className="btn primary">
            <Icon name="plus" size={16} />
            Hire
          </Link>
        </div>
      </div>
      <section className="card col">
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
                  <th scope="col">Mergit</th>
                  <th scope="col">Settlement</th>
                  <th scope="col">Updated</th>
                </tr>
              </thead>
              <tbody>
                {data.jobs.map((j) => (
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
                    <td onClick={(e) => e.stopPropagation()}>{j.links.mergitRun ? <Ext href={j.links.mergitRun}>Run</Ext> : <span className="c3">–</span>}</td>
                    <td onClick={(e) => e.stopPropagation()}>{j.links.settle ? <Ext href={j.links.settle}>Tachi tx</Ext> : <span className="c3">–</span>}</td>
                    <td className="small c3">{ago(j.updatedAt)}</td>
                  </tr>
                ))}
                {data.jobs.length === 0 && (
                  <tr>
                    <td colSpan={7} className="c2">
                      No jobs yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
