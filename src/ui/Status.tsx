import { TriangleAlert } from "lucide-react";

export type StatusKind = "listening" | "working" | "idle" | "problem";

/** A status is told apart by its shape as well as its colour; the words sit next to it. */
export function StatusShape({ kind }: { kind: StatusKind }) {
  if (kind === "problem") {
    return <TriangleAlert size={13} aria-hidden="true" className="flex-none text-bad" data-status={kind} />;
  }
  const colour = kind === "listening" ? "text-ok" : kind === "working" ? "text-accent" : "text-muted";
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true" data-status={kind}
      className={`flex-none ${colour}`}>
      {kind === "listening" && <circle cx="12" cy="12" r="7" fill="currentColor" />}
      {kind === "working" && [4, 12, 20].map((x) => <circle key={x} cx={x} cy="12" r="2.8" fill="currentColor" />)}
      {kind === "idle" && <circle cx="12" cy="12" r="7" fill="none" stroke="currentColor" strokeWidth="2.4" />}
    </svg>
  );
}
