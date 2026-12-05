import { useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Icon } from "@mergit/components/Icon";
import { Segmented } from "@mergit/components/Segmented";
import { api, ApiError, useApi, type Overview } from "../api";

const TIERS = ["small", "medium"] as const;
const TIER_LABEL: Record<(typeof TIERS)[number], string> = { small: "1 tUSD · 3 USDC Mergit budget", medium: "2 tUSD · 5 USDC Mergit budget" };
const GOAL_LIMIT = 300;

export function Hire() {
  const [params] = useSearchParams();
  const nav = useNavigate();
  const { data } = useApi<Overview>("/api/overview");
  const [name, setName] = useState(params.get("name") ?? "mergit-contractor.mergit.eth");
  const [goal, setGoal] = useState("");
  const [repo, setRepo] = useState("");
  const [tier, setTier] = useState<(typeof TIERS)[number]>("small");
  const [passcode, setPasscode] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const repos = data?.repos ?? [];
  const chosenRepo = repo || repos[0] || "";

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setProblem(null);
    if (goal.trim().length < 10) return setProblem("Describe the fix in at least 10 characters.");
    if (!passcode) return setProblem("Enter the demo passcode.");
    setBusy(true);
    try {
      const r = await api<{ jobId: string }>("/api/hire", { method: "POST", body: JSON.stringify({ name, goal, repo: chosenRepo, tier, passcode }) });
      nav(`/jobs/${r.jobId}`);
    } catch (err) {
      setProblem(err instanceof ApiError ? err.message : "The hire could not be sent. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="nr">
      <div className="nr-hero rise">
        <span className="nr-eyebrow">
          <Icon name="sparkle" size={13} /> Hire by ENS name, pay from Bitcoin
        </span>
        <h1 className="nr-title">
          What should be <span className="nr-grad">true</span> when the job is done?
        </h1>
        <p className="c2">
          The site resolves the agent's name, refuses to pay if its records don't match the Tachi registry, then escrows tUSD on Tachi. The bridge takes it from there.
        </p>
      </div>

      <form className="nr-box rise" style={{ animationDelay: "60ms" }} onSubmit={onSubmit} noValidate>
        <label className="sr-only" htmlFor="hire-goal">
          Goal
        </label>
        <textarea
          id="hire-goal"
          className="nr-goal"
          value={goal}
          maxLength={GOAL_LIMIT}
          placeholder="In fulfilment/orders.py a cancelled order can still move to SHIPPED. Make cancellation terminal and add a regression test."
          onChange={(e) => setGoal(e.target.value)}
        />
        <div className="nr-tools">
          <label className="nr-budget mk-tool" title="The agent to hire, by ENS name">
            <Icon name="search" size={15} />
            <input aria-label="ENS name" className="mk-wide" value={name} spellCheck={false} onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="nr-budget mk-tool" title="Demo hires are open on this repository">
            <Icon name="repo" size={15} />
            <select aria-label="Repository" className="mk-select" value={chosenRepo} onChange={(e) => setRepo(e.target.value)}>
              {repos.map((r) => (
                <option key={r} value={r}>
                  {r.replace("https://github.com/", "")}
                </option>
              ))}
            </select>
          </label>
          <span className="grow" />
          <span className="small c3 nr-count">{goal.length > 0 ? `${goal.length} / ${GOAL_LIMIT}` : ""}</span>
        </div>
        <div className="nr-tools mk-tools-2">
          <Segmented options={TIERS} value={tier} onChange={setTier} label="Tier" />
          <span className="small c3">{TIER_LABEL[tier]}</span>
          <span className="grow" />
          <label className="nr-budget mk-tool" title="Hiring from this page needs the demo passcode">
            <Icon name="shield" size={15} />
            <input aria-label="Passcode" className="mk-mid" type="password" placeholder="Passcode" value={passcode} onChange={(e) => setPasscode(e.target.value)} autoComplete="off" />
          </label>
          <button type="submit" className="nr-send" disabled={busy || data?.hireOpen === false}>
            {busy ? "Escrowing on Bitcoin…" : "Hire"}
            {!busy && <Icon name="arrowRight" size={16} />}
          </button>
        </div>
      </form>

      {problem && (
        <ul className="lr-problems" role="alert">
          <li>{problem}</li>
        </ul>
      )}
      {data?.hireOpen === false && <p className="small c3 nr-center">Hiring from this page is turned off right now. Anyone can still hire with the client in the repository.</p>}

      <ol className="mk-howto">
        <li>
          <span className="mono-s c3">1</span> Resolve <span className="mono-s">{name || "the name"}</span> on ENS and check it against the Tachi registry.
        </li>
        <li>
          <span className="mono-s c3">2</span> Escrow {tier === "small" ? "1" : "2"} tUSD in JobEscrow on Tachi, from the demo client's wallet.
        </li>
        <li>
          <span className="mono-s c3">3</span> Follow the job live: Uniswap swap, Mergit run, receipts, settlement on Bitcoin. About three minutes.
        </li>
      </ol>
      <p className="small c3 nr-center">
        Want to hire without this page? <Link className="link" to="/agents">Look the agent up</Link> and use <span className="mono-s">examples/hire.ts</span> with your own Tachi key.
      </p>
    </section>
  );
}
