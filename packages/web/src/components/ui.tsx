import { useState, type ReactNode } from "react";
import type { PaymentKind } from "../api/types";
import { short } from "../lib/format";

const KIND_LABEL: Record<string, string> = {
  invoice: "Invoice",
  held: "Held",
  settled: "Settled",
  cancelled: "Cancelled",
  paid: "Paid",
  keysend: "Keysend",
  failed: "Failed",
};

const KIND_TONE: Record<string, string> = {
  invoice: "neutral",
  held: "held",
  settled: "ok",
  cancelled: "refund",
  paid: "ok",
  keysend: "ok",
  failed: "bad",
};

export function KindBadge({ kind }: { kind: PaymentKind | string }) {
  return <span className={`badge tone-${KIND_TONE[kind] ?? "neutral"}`}>{KIND_LABEL[kind] ?? kind}</span>;
}

const JOB_TONE: Record<string, string> = {
  held: "held",
  working: "held",
  delivered: "held",
  verifying: "held",
  passed: "ok",
  failed_verification: "bad",
  settled: "ok",
  cancelled: "refund",
  error: "bad",
};
const JOB_LABEL: Record<string, string> = {
  failed_verification: "Failed check",
};

export function JobBadge({ status }: { status: string }) {
  const label = JOB_LABEL[status] ?? status.charAt(0).toUpperCase() + status.slice(1).replace(/_/g, " ");
  return <span className={`badge tone-${JOB_TONE[status] ?? "neutral"}`}>{label}</span>;
}

export function Dot({ tone, live = false, label }: { tone: "ok" | "bad" | "warn" | "idle"; live?: boolean; label?: string }) {
  return <span className={`dot dot-${tone} ${live ? "is-live" : ""}`} role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true} />;
}

/** A hash: shortened for the eye, full value for screen readers and copy. */
export function Hash({ value, head = 8, tail = 6, href, copy = true }: { value: string | null | undefined; head?: number; tail?: number; href?: string | null; copy?: boolean }) {
  const [copied, setCopied] = useState(false);
  if (!value) return <span className="mono muted">—</span>;
  const text = <span className="mono hash-text" title={value}>{short(value, head, tail)}</span>;
  return (
    <span className="hash">
      {href ? (
        <a href={href} target="_blank" rel="noreferrer" className="hash-link" aria-label={`${value} on the CKB testnet explorer`}>
          {text}
          <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M4 2h6v6M10 2 3 9" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" /></svg>
        </a>
      ) : (
        text
      )}
      {copy && (
        <button
          type="button"
          className="copy-btn"
          aria-label={copied ? "Copied" : `Copy ${value}`}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            void navigator.clipboard?.writeText(value).then(() => {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1400);
            });
          }}
        >
          {copied ? (
            <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="m3 7.5 2.5 2.5L11 4.5" stroke="currentColor" strokeWidth="1.6" fill="none" strokeLinecap="round" strokeLinejoin="round" /></svg>
          ) : (
            <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><rect x="4.5" y="4.5" width="7" height="7" rx="1.5" stroke="currentColor" strokeWidth="1.3" fill="none" /><path d="M9.5 2.5h-6a1 1 0 0 0-1 1v6" stroke="currentColor" strokeWidth="1.3" fill="none" /></svg>
          )}
        </button>
      )}
    </span>
  );
}

export function StateBox({ kind, title, children, action }: { kind: "empty" | "loading" | "error"; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className={`statebox statebox-${kind}`} role={kind === "error" ? "alert" : "status"}>
      <span className={`statebox-icon`} aria-hidden="true">
        {kind === "loading" ? <span className="spinner" /> : kind === "error" ? "!" : "∅"}
      </span>
      <div>
        <p className="statebox-title">{title}</p>
        {children && <div className="statebox-body">{children}</div>}
        {action && <div className="statebox-action">{action}</div>}
      </div>
    </div>
  );
}

export function Skeleton({ h = 16, w = "100%" }: { h?: number; w?: number | string }) {
  return <span className="skeleton" style={{ height: h, width: w }} aria-hidden="true" />;
}

export function Ext({ href, children, className }: { href: string; children: ReactNode; className?: string }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className={className}>
      {children}
    </a>
  );
}
