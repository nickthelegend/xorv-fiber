import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import type { Job, Verification } from "../../api/types";
import { agentName, ckb, ms } from "../../lib/format";
import { Hash, JobBadge } from "../ui";

export interface ToolPart {
  kind: "tool";
  id: string;
  name: string;
  input: Record<string, unknown>;
  done: boolean;
  ok?: boolean;
  ms?: number | null;
  result?: unknown;
  error?: string | null;
}

type Obj = Record<string, unknown>;
const obj = (x: unknown): Obj => (x && typeof x === "object" && !Array.isArray(x) ? (x as Obj) : {});
const str = (x: unknown): string | null => (typeof x === "string" && x ? x : null);
const num = (x: unknown): number | null => (typeof x === "number" && Number.isFinite(x) ? x : null);

const META: Record<string, { verb: string; group: string }> = {
  list_providers: { verb: "List providers", group: "look" },
  get_quote: { verb: "Get a quote", group: "look" },
  open_job: { verb: "Hire", group: "hire" },
  check_job: { verb: "Check the work", group: "look" },
  verify_result: { verb: "Verify", group: "verify" },
  release_payment: { verb: "Release the key · settle", group: "pay" },
  withhold_payment: { verb: "Withhold the key · cancel", group: "refund" },
  buy_result: { verb: "Buy a result", group: "pay" },
  start_subscription: { verb: "Subscribe", group: "pay" },
  stop_subscription: { verb: "Stop subscription", group: "look" },
  budget: { verb: "Read the budget", group: "look" },
  list_credit_requests: { verb: "Read Ben's requests", group: "look" },
  give_credits: { verb: "Give credits · Kai", group: "pay" },
  pass_on_subscription: { verb: "Pass the watch on · Ben", group: "hire" },
  my_credits: { verb: "Read my credits", group: "look" },
  ask_for_credits: { verb: "Ask Maya for credits", group: "hire" },
  take_over_subscription: { verb: "Take over the watch", group: "pay" },
  return_credits: { verb: "Return credits · Maya", group: "refund" },
};

const who = (b: unknown) => (b === "kai" ? "Ben (Kai)" : b === "ava" ? "Maya (Ava)" : "—");

function title(p: ToolPart): string {
  const m = META[p.name];
  const who = str(p.input.provider);
  const base = m?.verb ?? p.name;
  if (who && (p.name === "open_job" || p.name === "get_quote" || p.name === "buy_result" || p.name === "start_subscription")) {
    return `${base} · ${agentName(who)}`;
  }
  return base;
}

export function ToolCard({ part }: { part: ToolPart }) {
  const status = !part.done ? "running" : part.ok ? "ok" : "failed";
  const group = META[part.name]?.group ?? "look";
  return (
    <div className={`tool-card g-${group} s-${status}`}>
      <div className="tool-head">
        <span className={`tool-icon g-${group}`} aria-hidden="true">
          <ToolGlyph group={group} />
        </span>
        <span className="tool-title">
          <span className="tool-verb">{title(part)}</span>
          <span className="tool-name mono">{part.name}</span>
        </span>
        <span className="tool-state">
          {status === "running" ? (
            <span className="tool-running">
              <span className="spinner" aria-hidden="true" /> running
            </span>
          ) : status === "ok" ? (
            <span className="tool-ok mono">{part.ms != null ? ms(part.ms) : "done"}</span>
          ) : (
            <span className="tool-failed">refused</span>
          )}
        </span>
      </div>
      {part.done && <ToolBody part={part} />}
      {part.done && (
        <details className="tool-raw">
          <summary>Raw call and result</summary>
          <pre className="json">{JSON.stringify({ input: part.input, result: part.result ?? null, error: part.error ?? null }, null, 2)}</pre>
        </details>
      )}
    </div>
  );
}

function ToolGlyph({ group }: { group: string }) {
  const d: Record<string, string> = {
    look: "M7 2.5a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9ZM10.5 10.5 14 14",
    hire: "M2 8h9M8 4.5 11.5 8 8 11.5M13.5 3v10",
    verify: "M3 8.5 6.5 12 13 4",
    pay: "M8 2v12M11.5 4.5H6.25a2 2 0 0 0 0 4h3.5a2 2 0 0 1 0 4H4",
    refund: "M5 5 2 8l3 3M2 8h8a4 4 0 0 1 0 8",
  };
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <path d={d[group] ?? d.look} stroke="currentColor" strokeWidth="1.6" fill="none" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function Row({ k, children }: { k: string; children: ReactNode }) {
  return (
    <div className="tool-row">
      <span className="tool-k">{k}</span>
      <span className="tool-v">{children}</span>
    </div>
  );
}

function ToolBody({ part }: { part: ToolPart }) {
  if (!part.ok) {
    const r = obj(part.result);
    const reasons = Array.isArray(r.reasons) ? (r.reasons as unknown[]).map(String) : [];
    return (
      <div className="tool-body">
        <p className="tool-error">{part.error || str(r.error) || "The tool refused."}</p>
        {reasons.length > 0 && (
          <ul className="tool-reasons">
            {reasons.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
        )}
      </div>
    );
  }
  const r = obj(part.result);
  switch (part.name) {
    case "list_providers": {
      const list = Array.isArray(r.providers) ? (r.providers as Obj[]) : [];
      return (
        <div className="tool-body">
          <div className="tool-chips">
            {list.map((p) => {
              const services = Array.isArray(p.services) ? (p.services as Obj[]) : [];
              return (
                <span className="tool-chip" key={String(p.id)}>
                  {String(p.name ?? p.id)}{" "}
                  <span className="muted">
                    {services.map((s) => `${String(s.id)} ${ckb(num(s.priceCkb))}`).join(" · ")} CKB
                  </span>
                </span>
              );
            })}
          </div>
        </div>
      );
    }
    case "get_quote": {
      const reasons = Array.isArray(r.reasons) ? (r.reasons as unknown[]).map(String) : [];
      return (
        <div className="tool-body">
          <Row k="Price">
            <span className="money num">{ckb(num(r.priceCkb))} CKB</span>
            {num(r.feeEstimateCkb) != null && <span className="muted"> + ~{ckb(num(r.feeEstimateCkb))} CKB route fee</span>}
          </Row>
          <Row k="Route">{r.routeOk === false ? <span className="bad">no route</span> : <span>Ava → bottle → {agentName(str(r.provider))} (dry run ok)</span>}</Row>
          <Row k="Caps">{r.withinCaps === false ? <span className="bad">over a cap</span> : <span className="ok">within the owner's caps</span>}</Row>
          {reasons.length > 0 && (
            <ul className="tool-reasons">
              {reasons.map((x) => (
                <li key={x}>{x}</li>
              ))}
            </ul>
          )}
        </div>
      );
    }
    case "open_job":
    case "check_job": {
      const j = r as unknown as Job;
      const res = obj(j.result);
      const facts = Array.isArray(res.facts) ? res.facts.length : null;
      return (
        <div className="tool-body">
          <Row k="Job">
            <Link to={`/jobs/${j.id}`} className="tool-link mono">
              {j.id}
            </Link>{" "}
            <JobBadge status={j.status} />
          </Row>
          <Row k="Amount">
            <span className="money num">{ckb(j.priceCkb)} CKB</span> <span className="muted">to {agentName(j.provider)}</span>
          </Row>
          {part.name === "open_job" && (
            <>
              <Row k="Hold invoice">
                <Hash value={j.paymentHash} head={10} tail={6} />
              </Row>
              {j.timings?.heldMs != null && (
                <Row k="Held in flight">
                  <span className="live mono">{ms(j.timings.heldMs)}</span>
                </Row>
              )}
            </>
          )}
          {part.name === "check_job" && str(res.title) && (
            <Row k="Delivered">
              {str(res.title)}
              {facts != null && <span className="muted"> · {facts} facts</span>}
            </Row>
          )}
          {part.name === "check_job" && str(res.translation) && <Row k="Delivered">{String(res.translation).slice(0, 140)}…</Row>}
        </div>
      );
    }
    case "verify_result": {
      const v = r as unknown as Verification;
      return (
        <div className="tool-body">
          <p className={`verdict ${v.pass ? "pass" : "fail"}`}>{v.pass ? "Passed" : "Failed"} verification</p>
          <ul className="checks">
            {(v.checks ?? []).map((c) => (
              <li key={c.name} className={c.pass ? "pass" : "fail"}>
                <span className="check-mark" aria-label={c.pass ? "pass" : "fail"}>
                  {c.pass ? "✓" : "✕"}
                </span>
                <span className="mono check-name">{c.name}</span>
                <span className="check-detail">{c.detail}</span>
              </li>
            ))}
            {v.rubric?.ran && (
              <li className={v.pass ? "pass" : "fail"}>
                <span className="check-mark">{(v.rubric.score ?? 0) >= 6 ? "✓" : "✕"}</span>
                <span className="mono check-name">rubric</span>
                <span className="check-detail">
                  {v.rubric.score}/10 by Haiku{v.rubric.reasons?.[0] ? ` · ${v.rubric.reasons[0]}` : ""}
                </span>
              </li>
            )}
          </ul>
        </div>
      );
    }
    case "release_payment":
      return (
        <div className="tool-body">
          <Row k="Settled">
            <span className="live mono">{ms(num(r.settleMs))}</span> <span className="muted">· fee {ckb(num(r.feeCkb))} CKB</span>
          </Row>
          <Row k="Key P revealed">
            <Hash value={str(r.preimage)} head={10} tail={6} />
          </Row>
          {str(r.jobId) && (
            <Row k="Job">
              <Link to={`/jobs/${String(r.jobId)}`} className="tool-link mono">
                {String(r.jobId)}
              </Link>
            </Row>
          )}
        </div>
      );
    case "withhold_payment":
      return (
        <div className="tool-body">
          <Row k="Cancelled">
            <span className="live mono">{ms(num(r.cancelMs))}</span> <span className="muted">· {str(r.failedError) ?? "InvoiceCancelled"}</span>
          </Row>
          <Row k="Back to Ava">
            <span className="money num">{ckb(num(r.refundedCkb))} CKB</span>
          </Row>
          <Row k="Key P">kept by Ava, never revealed</Row>
        </div>
      );
    case "buy_result": {
      const text = str(r.plaintext);
      return (
        <div className="tool-body">
          <Row k="Paid + key">
            <span className="live mono">{ms(num(r.paidMs))}</span> <span className="muted">· fee {ckb(num(r.feeCkb))} CKB</span>
          </Row>
          <Row k="Payment hash">
            <Hash value={str(r.paymentHash)} head={10} tail={6} />
          </Row>
          <Row k="Key = preimage">
            <Hash value={str(r.key)} head={10} tail={6} />
          </Row>
          {text && (
            <details className="tool-plain">
              <summary>Decrypted result ({text.length} chars)</summary>
              <p>{text}</p>
            </details>
          )}
        </div>
      );
    }
    case "start_subscription":
    case "stop_subscription": {
      const first = obj(r.firstUpdate);
      return (
        <div className="tool-body">
          <Row k="Subscription">
            <span className="mono">{str(r.subscriptionId)}</span> <span className="muted">· {str(r.status)}</span>
            {str(r.mode) && <span className="muted"> · {str(r.mode)} mode</span>}
          </Row>
          {num(r.updates) != null && (
            <Row k="Paid">
              {num(r.updates)} updates · <span className="money num">{ckb(num(r.paidCkb))} CKB</span>
            </Row>
          )}
          {str(first.title) && <Row k="First update">{str(first.title)}</Row>}
        </div>
      );
    }
    case "budget":
      return (
        <div className="tool-body">
          <Row k="Spendable">
            <span className="money num">{ckb(num(r.spendableCkb), 2)} CKB</span> <span className="muted">· {str(r.status)}</span>
          </Row>
          <Row k="Caps">
            {ckb(num(r.perJobCapCkb), 0)} CKB per job · {ckb(num(r.spentTodayCkb), 2)} of {ckb(num(r.dailyCapCkb), 0)} CKB today
          </Row>
        </div>
      );
    case "my_credits":
      return (
        <div className="tool-body">
          <Row k="Spendable">
            <span className="money num">{ckb(num(r.spendableCkb), 3)} CKB</span> <span className="muted">· {str(r.channelState)}</span>
          </Row>
          <Row k="Can receive">
            {ckb(num(r.canReceiveCkb), 0)} CKB · channel opened by {agentName(str(r.channelOpenedBy))}
          </Row>
          <Row k="Per job cap">{ckb(num(r.perJobCapCkb), 0)} CKB</Row>
        </div>
      );
    case "ask_for_credits":
      return (
        <div className="tool-body">
          <Row k="Asked">
            <span className="money num">{ckb(num(r.amountCkb))} CKB</span> <span className="muted">from {str(r.toOwner) ?? "Maya"}</span>
          </Row>
          {str(r.note) && <Row k="For">{str(r.note)}</Row>}
          <Row k="Invoice">
            <Hash value={str(r.invoice)} head={14} tail={8} />
          </Row>
          <Row k="Hash">
            <Hash value={str(r.paymentHash)} />
            {num(r.invoiceMs) != null && <span className="muted"> · issued in {ms(num(r.invoiceMs))}</span>}
          </Row>
        </div>
      );
    case "list_credit_requests": {
      const list = Array.isArray(r.requests) ? (r.requests as Obj[]) : [];
      const open = list.filter((x) => x.status === "open");
      return (
        <div className="tool-body">
          <Row k="Open">
            {open.length === 0
              ? "none"
              : open.map((x) => (
                  <span key={String(x.requestId)} className="tool-line">
                    <span className="money num">{ckb(num(x.amountCkb))} CKB</span>
                    {str(x.note) ? <span className="muted"> · {str(x.note)}</span> : null}
                  </span>
                ))}
          </Row>
          <Row k="All">{list.length} requests</Row>
        </div>
      );
    }
    case "give_credits":
      return (
        <div className="tool-body">
          <Row k="Gift">
            <span className="money num">{ckb(num(r.amountCkb))} CKB</span> <span className="muted">· {str(r.status)}</span>
          </Row>
          <Row k="Route">{str(r.route)}</Row>
          <Row k="Paid in">
            {ms(num(r.ms))} · fee {ckb(num(r.feeCkb))} CKB
          </Row>
          <Row k="Balances">
            Kai {ckb(num(r.kaiCreditsCkb), 2)} CKB · Ava {ckb(num(r.avaSpendableCkb), 2)} CKB
          </Row>
          <Row k="Hash">
            <Hash value={str(r.paymentHash)} />
          </Row>
        </div>
      );
    case "return_credits":
      return (
        <div className="tool-body">
          <Row k="Returned">
            <span className="money num">{ckb(num(r.returnedCkb))} CKB</span> <span className="muted">to Maya</span>
          </Row>
          <Row k="Route">{str(r.route)}</Row>
          <Row k="Paid in">
            {ms(num(r.ms))} · fee {ckb(num(r.feeCkb))} CKB
          </Row>
          <Row k="Hash">
            <Hash value={str(r.paymentHash)} />
          </Row>
        </div>
      );
    case "pass_on_subscription":
    case "take_over_subscription":
      return (
        <div className="tool-body">
          <Row k="Watch">
            <span className="mono">{str(r.subscriptionId)}</span> <span className="muted">· {str(r.status)}</span>
          </Row>
          <Row k="Receives">{who(r.recipient)}</Row>
          <Row k="Pays">
            {who(r.payer)} · <span className="money num">{ckb(num(r.priceCkb))} CKB</span> per update
          </Row>
          {str(r.note) && <Row k="From now">{str(r.note)}</Row>}
        </div>
      );
    default:
      return null;
  }
}
