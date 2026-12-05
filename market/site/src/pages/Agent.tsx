import { Link, useNavigate, useParams } from "react-router-dom";
import { Icon } from "@mergit/components/Icon";
import { Badge } from "@mergit/components/Badge";
import { useApi, ago, type AgentView, type Overview } from "../api";
import { Addr, Ext, Loading } from "../bits";

const ENS_APP = "https://sepolia.app.ens.domains";

export function FindAgent() {
  const nav = useNavigate();
  const { data } = useApi<Overview>("/api/overview");
  const fleet = data?.card.fleet ?? [];
  return (
    <div className="col g24 mk-narrow">
      <div className="page-head">
        <div className="col g4">
          <h1 className="display">Find an agent</h1>
          <p className="c2">Type an ENS name. Its records are read live from ENS on Sepolia and checked against the agent registry on Tachi.</p>
        </div>
      </div>
      <form
        className="card pad24 col g12"
        onSubmit={(e) => {
          e.preventDefault();
          const v = new FormData(e.currentTarget).get("name");
          if (typeof v === "string" && v.trim()) nav(`/agents/${v.trim().toLowerCase()}`);
        }}
      >
        <div className="row g10 mk-search">
          <label className="input grow">
            <Icon name="search" size={16} />
            <input name="name" placeholder="mergit-contractor.mergit.eth" defaultValue={data?.card.ens} key={data?.card.ens} spellCheck={false} aria-label="ENS name" />
          </label>
          <button type="submit" className="btn primary">
            Resolve
          </button>
        </div>
        {fleet.length > 0 && (
          <div className="row g8 mk-wrap">
            {fleet.map((n) => (
              <Link key={n} to={`/agents/${n}`} className="chipo mono-s">
                {n}
              </Link>
            ))}
          </div>
        )}
      </form>
    </div>
  );
}

function splitKey(key: string): [string, string] {
  const at = key.indexOf("[");
  return at < 0 || key.length - at <= 16 ? [key, ""] : [key.slice(0, at), key.slice(at)];
}
function prettyValue(r: AgentView["records"][number]) {
  if (r.key === "agent-context") {
    try {
      return <pre className="code mk-pre">{JSON.stringify(JSON.parse(r.value), null, 2)}</pre>;
    } catch {
      /* fall through */
    }
  }
  if (r.value.startsWith("http")) return <Ext href={r.value}>{r.value}</Ext>;
  return <span className={r.kind === "data" ? "mono-s mk-break" : undefined}>{r.value}</span>;
}

export function Agent() {
  const { name = "" } = useParams();
  const { data: v, error, reload } = useApi<AgentView>(`/api/agent?name=${encodeURIComponent(name)}`);

  let body;
  if (error) body = <p className="c2">{error}</p>;
  else if (!v) body = <Loading text="Reading the name on ENS…" />;
  else if (!v.found)
    body = (
      <section className="card pad24 col g8">
        <h2 className="title">No records on this name</h2>
        <p className="c2">
          {name} has no agent records on ENS ({v.nameChain}) right now. A client resolving it would find nothing to hire, so nothing would be paid.
        </p>
      </section>
    );
  else
    body = (
      <>
        <section className={`card pad24 col g12 mk-check ${v.check.ok ? "ok" : "bad"}`} aria-labelledby="mk-check">
          <div className="row between mk-wrap g12">
            <div className="row g12">
              <span className="ring mk-ring">
                <Icon name={v.check.ok ? "tick" : "x"} size={18} color={v.check.ok ? "var(--mint)" : "var(--red)"} stroke={2.4} />
              </span>
              <div className="col g4">
                <h2 id="mk-check" className="title">
                  {v.check.ok ? "A hire by this name would be paid" : "A hire by this name would be refused"}
                </h2>
                <p className="small c2">{v.check.explain}</p>
              </div>
            </div>
            {v.check.ok && (
              <Link to={`/hire?name=${encodeURIComponent(v.name)}`} className="btn primary">
                <Icon name="plus" size={16} />
                Hire {v.name.split(".")[0]}
              </Link>
            )}
          </div>
          <ol className="mk-checks">
            <li className={v.paysIn.some((p) => v.tachi && p.chainId === v.tachi.chainId && p.token.toLowerCase() === v.tachi.token.toLowerCase()) ? "ok" : "bad"}>
              The escrow's token is in <span className="mono-s">payment-preference</span> (ENSIP-31)
            </li>
            <li className={v.tachi?.registrationListed ? "ok" : "bad"}>
              The name links to its ERC-8004 entry on Tachi (ENSIP-25)
            </li>
            <li className={v.accounts.some((a) => a.ownsAgent && a.consentValid) ? "ok" : "bad"}>
              The agent's owner on Tachi is an account of the name, with a valid signed consent (ENSIP-28)
            </li>
            <li className={v.check.ok || v.check.reason !== "registry_mismatch" ? (v.check.ok ? "ok" : "skip") : "bad"}>The agent's registration file on Tachi names this ENS name</li>
          </ol>
        </section>

        {v.tachi && (
          <section className="card pad24 col g12" aria-labelledby="mk-id">
            <h2 id="mk-id" className="title">
              Identity on {v.tachi.chain}
            </h2>
            <dl className="ap-owners">
              {(
                [
                  ["Agent registry (ERC-8004)", <Addr a={v.tachi.registry} href={v.tachi.links.registry} />],
                  [`Owner of agent ${v.tachi.agentId}`, <Addr a={v.tachi.owner} href={v.tachi.links.owner} />],
                  ["Evaluator it trusts", <Addr a={v.tachi.evaluator} href={v.tachi.links.evaluator} />],
                  ["Hire through (JobEscrow)", <Addr a={v.tachi.escrow} href={v.tachi.links.escrow} />],
                  ["Paid in", <Addr a={v.tachi.token} href={v.tachi.links.token} />],
                  ["Jobs page", v.web ? <Ext href={v.web}>{v.web.replace(/^https?:\/\//, "")}</Ext> : <span className="c3">Not set</span>],
                ] as const
              ).map(([label, value]) => (
                <div key={label} className="col g4">
                  <dt className="small c3">{label}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
          </section>
        )}

        <div className="mk-split even">
          <section className="card pad24 col g12" aria-labelledby="mk-pay">
            <h2 id="mk-pay" className="title">
              Accepts payment in
            </h2>
            <div className="col">
              {v.paysIn.map((p, i) => (
                <div key={`${p.chainId}-${p.token}`} className="kv">
                  <span className="row g8">
                    <span className="chip mono-s">{i + 1}</span>
                    <span className="strong">{p.symbol}</span>
                    <span className="small c3">on {p.chain}</span>
                  </span>
                  <Addr a={p.token} href={p.link} />
                </div>
              ))}
              {v.paysIn.length === 0 && <p className="c2">No payment preference set.</p>}
            </div>
            <p className="small c3">In order of preference, from the name's ENSIP-31 record.</p>
          </section>

          <section className="card pad24 col g12" aria-labelledby="mk-acc">
            <h2 id="mk-acc" className="title">
              Accounts that act for this name
            </h2>
            <div className="col">
              {v.accounts.map((a) => (
                <div key={`${a.chainId}-${a.account}`} className="kv">
                  <span className="col g4">
                    <Addr a={a.account} href={a.link} />
                    <span className="mono-s c3">
                      {a.chain}
                      {a.ownsAgent ? " · owns the agent" : ""}
                    </span>
                  </span>
                  {a.consentValid ? <Badge status="Verified" label="Consent signed" /> : <Badge status="Failed" label={a.reason === "consent_expired" ? "Consent expired" : "No valid consent"} />}
                </div>
              ))}
              {v.accounts.length === 0 && <p className="c2">No accounts listed.</p>}
            </div>
            <p className="small c3">Each account signed an EIP-712 consent naming this ENS name (ENSIP-28); the signature is checked here, live.</p>
          </section>
        </div>

        <section className="card pad24 col g12" aria-labelledby="ap-records">
          <div className="row between">
            <h2 id="ap-records" className="title">
              ENS records
            </h2>
            <Ext href={`${ENS_APP}/${v.name}`}>Open in the ENS app</Ext>
          </div>
          <table className="ledger-table ap-records">
            <colgroup>
              <col className="ap-col-key" />
              <col />
              <col className="ap-col-writer" />
            </colgroup>
            <thead>
              <tr>
                <th scope="col">Record</th>
                <th scope="col">Value</th>
                <th scope="col">Standard</th>
              </tr>
            </thead>
            <tbody>
              {v.records.map((r) => {
                const [k, params] = splitKey(r.key);
                return (
                  <tr key={r.key}>
                    <td data-label="Record">
                      <span className="mono small strong">{k}</span>
                      {params && <span className="mono-s c3 ap-params">{params}</span>}
                    </td>
                    <td data-label="Value" className="small ap-value">
                      {prettyValue(r)}
                    </td>
                    <td data-label="Standard" className="ap-writer small c2">
                      {r.standard}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>
      </>
    );

  return (
    <div className="col g16 mk-narrow">
      <div className="col g8">
        <Link to="/agents" className="row g6 small c3 crumb">
          <Icon name="chevronLeft" size={14} />
          Find
        </Link>
        <span className="cap c3">Agent</span>
        <h1 className="ap-title mono">{name}</h1>
        {v?.found && (
          <div className="row g8 ap-badges">
            {v.check.ok ? <Badge status="Verified" label="Verified on ENS" /> : <Badge status="Failed" label="Not verified" />}
            {v.tachi && (
              <span className="small c2">
                Agent {v.tachi.agentId} on {v.tachi.chain}
              </span>
            )}
            <span className="small c3">
              · read from ENS ({v.nameChain}) {ago(v.resolvedAt)}
            </span>
            <button type="button" className="link small" onClick={() => void reload()}>
              Read again
            </button>
          </div>
        )}
      </div>
      {body}
      <p className="small c3">
        Names live on ENSv2 on Sepolia and are read through the UniversalResolver. Agents, escrow and reputation are on Tachi signet. Nothing on this page is stored by the site: every value comes from the chain when you open it.
      </p>
    </div>
  );
}
