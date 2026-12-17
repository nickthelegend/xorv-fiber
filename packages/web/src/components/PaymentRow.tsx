import { Link } from "react-router-dom";
import type { PaymentEvent } from "../api/types";
import { agentName, ckb, ms, short } from "../lib/format";
import { KindBadge } from "./ui";

export const routeOf = (p: PaymentEvent) =>
  (p.route?.length ? p.route.map((h) => agentName(h.node)) : [agentName(p.from), "bottle", agentName(p.to)]).join(" → ");

const VERB: Record<string, string> = {
  invoice: "Invoice issued",
  held: "Held in flight",
  settled: "Settled",
  cancelled: "Cancelled, refunded",
  paid: "Paid",
  keysend: "Keysend paid",
  failed: "Failed",
};

/** Gifts and returns read as what they are, not as a generic "Paid". */
export const verbOf = (p: Pick<PaymentEvent, "kind" | "flow">) =>
  p.flow === "gift" && p.kind === "paid"
    ? "Gift paid"
    : p.flow === "gift" && p.kind === "invoice"
      ? "Credits asked"
      : p.flow === "return" && p.kind === "keysend"
        ? "Credits returned"
        : (VERB[p.kind] ?? p.kind);

/** One money movement inline in the chat: state, amount, route, measured ms, hash. */
export function PaymentLine({ p }: { p: PaymentEvent }) {
  return (
    <div className={`pay-line k-${p.kind}`}>
      <KindBadge kind={p.kind} />
      <span className="pay-line-main">
        <span className="pay-line-verb">{verbOf(p)}</span>
        <span className="money num">{ckb(p.amountCkb)} CKB</span>
        <span className="muted">{routeOf(p)}</span>
      </span>
      <span className="pay-line-meta mono">
        {p.latencyMs != null && <span className="live">{ms(p.latencyMs)}</span>}
        <span className="muted" title={p.paymentHash}>
          {short(p.paymentHash, 6, 4)}
        </span>
        {p.error && <span className="muted">{p.error}</span>}
      </span>
    </div>
  );
}

/** Compact ledger row for the right panel. */
export function LedgerItem({ p, now }: { p: PaymentEvent; now: number }) {
  const ago = Math.max(0, Math.round((now - Date.parse(p.at)) / 1000));
  const agoText = ago < 60 ? `${ago}s` : ago < 3600 ? `${Math.round(ago / 60)}m` : `${Math.round(ago / 3600)}h`;
  const body = (
    <>
      <span className="ledger-kind">
        <KindBadge kind={p.kind} />
      </span>
      <span className="ledger-mid">
        <span className="ledger-to">
          {agentName(p.from)} → {agentName(p.to)} <span className="muted">· {p.flow}</span>
        </span>
        <span className="mono muted ledger-hash">{short(p.paymentHash, 6, 4)}</span>
      </span>
      <span className="ledger-right">
        <span className="num ledger-amt">{ckb(p.amountCkb)}</span>
        <span className="mono muted">{p.latencyMs != null ? ms(p.latencyMs) : agoText}</span>
      </span>
    </>
  );
  return p.jobId ? (
    <Link className="ledger-item" to={`/jobs/${p.jobId}`} aria-label={`${p.kind} ${ckb(p.amountCkb)} CKB to ${agentName(p.to)}, open job`}>
      {body}
    </Link>
  ) : (
    <div className="ledger-item">{body}</div>
  );
}
