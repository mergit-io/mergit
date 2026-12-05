import type { ReactNode } from "react";
import { Badge } from "@mergit/components/Badge";
import { Icon } from "@mergit/components/Icon";
import { MergitLoader } from "@mergit/components/MergitLoader";
import { short } from "./api";

export function StepBadge({ step }: { step: string }) {
  if (step === "settled") return <Badge status="Completed" label="Settled" />;
  if (step === "refunded") return <Badge status="Failed" label="Refunded" />;
  if (step === "declined") return <Badge status="Failed" label="Declined" />;
  const label: Record<string, string> = { escrowed: "Escrowed", seen: "Picked up", planned: "Planned", funded: "Funded", running: "Agents working", verdicts: "Settling" };
  return <Badge status="Running" label={label[step] ?? step} />;
}

export const Loading = ({ text }: { text: string }) => (
  <div className="c2 row g12 mk-loading">
    <MergitLoader size={28} label={text} />
    <span>{text}</span>
  </div>
);

export function Ext({ href, children, mono }: { href?: string; children: ReactNode; mono?: boolean }) {
  if (!href) return <span className={mono ? "mono" : undefined}>{children}</span>;
  return (
    <a className={`link mk-ext${mono ? " mono" : ""}`} href={href} target="_blank" rel="noreferrer">
      {children}
      <Icon name="external" size={12} />
    </a>
  );
}

export const Addr = ({ a, href }: { a?: string; href?: string }) => (a ? <Ext href={href} mono>{short(a)}</Ext> : <span className="c3">Not known</span>);

export function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="kv">
      <span className="small c3">{label}</span>
      <span className="small text-right mk-fact">{children}</span>
    </div>
  );
}
