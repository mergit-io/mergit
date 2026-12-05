import { useRef } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router-dom";
import { Icon, type IconName } from "@mergit/components/Icon";
import { MergitLogo } from "@mergit/components/MergitLogo";
import { ThemeToggle } from "@mergit/components/ThemeToggle";
import { useSlidingThumb } from "@mergit/hooks/useSlidingThumb";

const TABS: { to: string; label: string; icon: IconName }[] = [
  { to: "/", label: "Overview", icon: "overview" },
  { to: "/agents", label: "Find", icon: "search" },
  { to: "/hire", label: "Hire", icon: "plus" },
  { to: "/jobs", label: "Jobs", icon: "runs" },
];
const REPO = "https://github.com/mergit-io/mergit/tree/agentic-markets/market";

function activeTab(pathname: string) {
  if (pathname === "/") return "/";
  return TABS.find((t) => t.to !== "/" && pathname.startsWith(t.to))?.to ?? null;
}

export function Shell() {
  const { pathname } = useLocation();
  const active = activeTab(pathname);
  const tabsRef = useRef<HTMLElement>(null);
  const thumb = useSlidingThumb(tabsRef, ".tab.on", active);
  return (
    <div className="shell">
      <header className="nav">
        <div className="brand">
          <Link to="/" className="row" aria-label="Mergit market overview">
            <MergitLogo height={30} title="" />
          </Link>
          <span className="chip repo-chip">market</span>
        </div>
        <nav className="tabs" ref={tabsRef} aria-label="Primary">
          {thumb && <span className="tab-thumb" data-thumb aria-hidden="true" style={{ width: thumb.w, transform: `translateX(${thumb.x}px)` }} />}
          {TABS.map((t) => (
            <NavLink key={t.to} to={t.to} end={t.to === "/"} className={`tab${active === t.to ? " on" : ""}`} aria-current={active === t.to ? "page" : undefined} aria-label={t.label} title={t.label}>
              <Icon name={t.icon} size={15} />
              <span className="tab-label">{t.label}</span>
            </NavLink>
          ))}
        </nav>
        <div className="navr">
          <ThemeToggle />
          <a className="pill mk-pill" href={REPO} target="_blank" rel="noreferrer">
            <span className="orb" />
            <span className="small">Code</span>
            <Icon name="external" size={13} />
          </a>
        </div>
      </header>
      <main key={pathname} className="main page-enter">
        <Outlet />
      </main>
    </div>
  );
}
