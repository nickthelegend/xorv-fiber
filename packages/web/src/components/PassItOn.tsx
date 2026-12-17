import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import type { CreditRequest, CreditsState, Job, PaymentEvent, Subscription, Tick } from "../api/types";
import { PERSONAS, ownerOf, type Persona } from "../config";
import { agentName, ckb, ms, short, timeAgo } from "../lib/format";
import { Hash, JobBadge, StateBox } from "./ui";

/* "Pass it on": Ben's agent Kai asks Maya for credits (a Fiber invoice from Kai's node), Ava pays it from Maya's
   budget, and Maya can hand a running page watch to Ben. Everything here is read from the API, nothing is local. */

/** Maya · Ava | Ben · Kai. Plain links, so each person's screen has its own URL (/app and /app?as=ben). */
export function PersonaSwitch({ persona, className = "" }: { persona: Persona; className?: string }) {
  return (
    <nav className={`persona-switch ${className}`} aria-label="Whose screen">
      {(Object.keys(PERSONAS) as Persona[]).map((p) => (
        <Link key={p} to={p === "ben" ? "/app?as=ben" : "/app"} className="persona-opt" aria-current={p === persona ? "page" : undefined}>
          <span className={`persona-dot ${PERSONAS[p].agent}`} aria-hidden="true">
            {PERSONAS[p].letter}
          </span>
          <span>
            {PERSONAS[p].owner} · {PERSONAS[p].agentName}
          </span>
        </Link>
      ))}
    </nav>
  );
}

const REQ_TONE: Record<string, string> = { open: "held", paid: "ok", expired: "neutral", failed: "bad" };
const REQ_LABEL: Record<string, string> = { open: "waiting", paid: "paid", expired: "expired", failed: "failed" };

function ReqBadge({ status }: { status: string }) {
  return <span className={`badge tone-${REQ_TONE[status] ?? "neutral"}`}>{REQ_LABEL[status] ?? status}</span>;
}

function host(url: string): string {
  try {
    const u = new URL(url);
    return `${u.hostname.replace(/^www\./, "")}${u.pathname.length > 1 ? u.pathname : ""}`;
  } catch {
    return url;
  }
}

/* ---------- Ben's side ---------- */

export function KaiCreditsCard({ credits, error }: { credits: CreditsState | null; error: string | null }) {
  const k = credits?.kai ?? null;
  if (!k) {
    return (
      <section className="panel side-panel" aria-labelledby="kai-credits-title">
        <div className="panel-head">
          <h2 className="panel-title" id="kai-credits-title">
            Kai's credits
          </h2>
        </div>
        <div className="panel-body">
          {error || credits?.kaiError ? (
            <StateBox kind="error" title="Kai's node unavailable">
              {error ?? credits?.kaiError}
            </StateBox>
          ) : (
            <StateBox kind="loading" title="Reading Kai's channel…" />
          )}
        </div>
      </section>
    );
  }
  const ch = k.channel;
  return (
    <section className="panel side-panel" aria-labelledby="kai-credits-title">
      <div className="panel-head">
        <h2 className="panel-title" id="kai-credits-title">
          Kai's credits
        </h2>
        <span className={`badge tone-${k.channelState === "ChannelReady" ? "ok" : "held"}`}>{k.channelState === "ChannelReady" ? "ready" : k.channelState}</span>
      </div>
      <div className="panel-body budget-body">
        <div className="budget-big">
          <span className="kicker">Spendable</span>
          <span className="budget-amt" aria-live="polite">
            <span className="money num">{ckb(k.spendableCkb, 3)}</span>
            <span className="unit">CKB</span>
          </span>
          <span className="muted budget-note">Kai's side of the channel Scout opened to him. Only what someone sends him.</span>
        </div>
        <dl className="kv">
          <dt>From Maya</dt>
          <dd className="num">
            {ckb(credits?.totals.giftedCkb ?? 0, 2)} CKB in {credits?.totals.gifts ?? 0} gifts
          </dd>
          <dt>In flight</dt>
          <dd className="num">{ckb(k.inFlightCkb)} CKB held</dd>
          <dt>Per job cap</dt>
          <dd className="num">{ckb(k.perJobCapCkb, 0)} CKB</dd>
          <dt>Channel</dt>
          <dd>{ch?.fundingTx ? <Hash value={ch.fundingTx} head={8} tail={6} href={ch.fundingTxUrl} /> : `opened by ${agentName(ch?.openedBy)}`}</dd>
        </dl>
      </div>
    </section>
  );
}

export function RequestsSent({ credits }: { credits: CreditsState | null }) {
  const list = (credits?.requests ?? []).filter((r) => r.askedBy === "kai").slice(0, 5);
  return (
    <section className="panel side-panel" aria-labelledby="req-sent-title">
      <div className="panel-head">
        <h2 className="panel-title" id="req-sent-title">
          Requests sent
        </h2>
        <span className="muted mono pass-count">to Maya</span>
      </div>
      {!credits ? (
        <div className="panel-body">
          <StateBox kind="loading" title="Loading requests…" />
        </div>
      ) : list.length === 0 ? (
        <div className="panel-body">
          <StateBox kind="empty" title="No requests yet">
            Ask Kai to ask Maya for credits.
          </StateBox>
        </div>
      ) : (
        <ul className="pass-list">
          {list.map((r) => (
            <RequestRow key={r.requestId} r={r} />
          ))}
        </ul>
      )}
    </section>
  );
}

function RequestRow({ r, action }: { r: CreditRequest; action?: ReactNode }) {
  return (
    <li className={`pass-item req-${r.status}`}>
      <div className="pass-top">
        <span className="money num pass-amt">{ckb(r.amountCkb)} CKB</span>
        <ReqBadge status={r.status} />
      </div>
      {r.note && <p className="pass-note">{r.note}</p>}
      <div className="pass-meta mono">
        {r.status === "paid" ? (
          <>
            <span className="live">{ms(r.latencyMs)}</span>
            <span title={r.paymentHash}>{short(r.paymentHash, 6, 4)}</span>
            <span className="muted">{timeAgo(r.paidAt)}</span>
          </>
        ) : (
          <>
            <span className="muted">invoice</span>
            <Hash value={r.invoice} head={10} tail={6} />
            <span className="muted">{timeAgo(r.createdAt)}</span>
          </>
        )}
      </div>
      {action}
    </li>
  );
}

function GiftRow({ g }: { g: PaymentEvent }) {
  return (
    <li className="pass-item">
      <div className="pass-top">
        <span className="money num pass-amt">{ckb(g.amountCkb)} CKB</span>
        <span className={`badge tone-${g.kind === "failed" ? "bad" : "ok"}`}>{g.kind === "failed" ? "failed" : g.flow === "return" ? "returned" : "gift"}</span>
      </div>
      <div className="pass-meta mono">
        {g.latencyMs != null && <span className="live">{ms(g.latencyMs)}</span>}
        <span className="muted">{g.route?.length ? g.route.map((h) => agentName(h.node)).join(" → ") : `${agentName(g.from)} → ${agentName(g.to)}`}</span>
        <span title={g.paymentHash}>{short(g.paymentHash, 6, 4)}</span>
        <span className="muted">{timeAgo(g.at)}</span>
      </div>
    </li>
  );
}

function TickList({ ticks }: { ticks: Tick[] }) {
  const last = ticks.slice(-6).reverse();
  if (last.length === 0) return <p className="muted pass-note">No updates paid yet.</p>;
  return (
    <ol className="tick-list" aria-label="Updates, newest first">
      {last.map((t) => (
        <li key={t.tick} className={`tick payer-${t.payer}`}>
          <span className="mono tick-n">#{t.tick}</span>
          <span className="tick-who">
            paid by <strong>{ownerOf(t.payer)}</strong>
            <span className="muted"> · to {ownerOf(t.recipient)}</span>
          </span>
          <span className="mono muted tick-hash" title={t.paymentHash}>
            {ms(t.ms)} · {short(t.paymentHash, 6, 4)}
          </span>
        </li>
      ))}
    </ol>
  );
}

function PassedSub({ s }: { s: Subscription }) {
  const ticks = s.ticks ?? [];
  return (
    <li className="pass-item">
      <div className="pass-top">
        <span className="pass-sub-title">
          {agentName(s.provider)} watch <span className="muted mono">· {host(s.url)}</span>
        </span>
        <span className={`badge tone-${s.status === "running" ? "held" : s.status === "error" ? "bad" : "neutral"}`}>{s.status}</span>
      </div>
      <p className="pass-note">
        {ownerOf(s.recipient)} gets the updates · {ownerOf(s.payer)} pays {ckb(s.priceCkb)} CKB each · {s.updates}/{s.maxUpdates} paid
      </p>
      <TickList ticks={ticks} />
    </li>
  );
}

/** Ben's "Gifts from Maya": credits she sent and the watches she passed on, with who paid each update. */
export function GiftsFromMaya({ credits }: { credits: CreditsState | null }) {
  const gifts = (credits?.gifts ?? []).filter((g) => g.kind === "paid").slice(0, 3);
  const subs = (credits?.passedSubscriptions ?? []).slice(0, 2);
  return (
    <section className="panel side-panel" aria-labelledby="gifts-title">
      <div className="panel-head">
        <h2 className="panel-title" id="gifts-title">
          Gifts from Maya
        </h2>
        {credits && <span className="muted mono pass-count">{ckb(credits.totals.giftedCkb, 2)} CKB</span>}
      </div>
      {!credits ? (
        <div className="panel-body">
          <StateBox kind="loading" title="Loading gifts…" />
        </div>
      ) : gifts.length === 0 && subs.length === 0 ? (
        <div className="panel-body">
          <StateBox kind="empty" title="Nothing yet" />
        </div>
      ) : (
        <>
          {subs.length > 0 && (
            <>
              <p className="pass-group">Watches passed on</p>
              <ul className="pass-list">
                {subs.map((s) => (
                  <PassedSub key={s.subscriptionId} s={s} />
                ))}
              </ul>
            </>
          )}
          {gifts.length > 0 && (
            <>
              <p className="pass-group">Credits</p>
              <ul className="pass-list">
                {gifts.map((g) => (
                  <GiftRow key={g.id} g={g} />
                ))}
              </ul>
            </>
          )}
        </>
      )}
    </section>
  );
}

export function KaiJobs({ jobs, live, now }: { jobs: Job[] | null; live: Record<string, Job>; now: number }) {
  return (
    <section className="panel side-panel" aria-labelledby="kai-jobs-title">
      <div className="panel-head">
        <h2 className="panel-title" id="kai-jobs-title">
          Kai's jobs
        </h2>
      </div>
      {!jobs ? (
        <div className="panel-body">
          <StateBox kind="loading" title="Loading jobs…" />
        </div>
      ) : jobs.length === 0 ? (
        <div className="panel-body">
          <StateBox kind="empty" title="No jobs yet" />
        </div>
      ) : (
        <div className="ledger">
          {jobs.slice(0, 6).map((j0) => {
            const j = live[j0.id] ?? j0;
            return (
              <Link key={j.id} to={`/jobs/${j.id}`} className="ledger-item job-item">
                <span className="ledger-kind">
                  <JobBadge status={j.status} />
                </span>
                <span className="ledger-mid">
                  <span className="ledger-to">
                    {agentName(j.provider)} <span className="muted">· {j.service}</span>
                  </span>
                  <span className="mono muted ledger-hash">{short(j.paymentHash, 6, 4)}</span>
                </span>
                <span className="ledger-right">
                  <span className="num ledger-amt">{ckb(j.priceCkb)}</span>
                  <span className="mono muted">{timeAgo(j.createdAt, now)}</span>
                </span>
              </Link>
            );
          })}
        </div>
      )}
    </section>
  );
}

/* ---------- Maya's side ---------- */

/** Maya's "Pass it on": Ben's requests (Send asks Ava in the chat), gifts sent, watches passed on. */
export function PassItOnPanel({ credits, error, onSend, busy }: { credits: CreditsState | null; error: string | null; onSend: (text: string) => void; busy: boolean }) {
  const requests = (credits?.requests ?? []).filter((r) => r.askedBy === "kai");
  const open = requests.filter((r) => r.status === "open");
  const lastPaid = requests.find((r) => r.status === "paid");
  const gifts = (credits?.gifts ?? []).filter((g) => g.kind === "paid").slice(0, 3);
  const subs = (credits?.passedSubscriptions ?? []).slice(0, 2);
  return (
    <section className={`panel side-panel pass-panel ${open.length ? "has-open" : ""}`} aria-labelledby="pass-title">
      <div className="panel-head">
        <h2 className="panel-title" id="pass-title">
          Pass it on
        </h2>
        <Link to="/app?as=ben" className="panel-link">
          Ben's screen
        </Link>
      </div>
      {!credits ? (
        <div className="panel-body">{error ? <StateBox kind="error" title="Requests unavailable">{error}</StateBox> : <StateBox kind="loading" title="Loading requests…" />}</div>
      ) : (
        <>
          <p className="pass-group">Requests from Ben</p>
          {open.length === 0 && !lastPaid ? (
            <p className="pass-empty muted">No requests.</p>
          ) : (
            <ul className="pass-list" aria-live="polite">
              {open.map((r) => (
                <RequestRow
                  key={r.requestId}
                  r={r}
                  action={
                    <button type="button" className="btn btn-primary btn-sm pass-send" onClick={() => onSend("Send it")} disabled={busy}>
                      Send {ckb(r.amountCkb)} CKB
                    </button>
                  }
                />
              ))}
              {open.length === 0 && lastPaid && <RequestRow r={lastPaid} />}
            </ul>
          )}
          {gifts.length > 0 && (
            <>
              <p className="pass-group">Gifts sent</p>
              <ul className="pass-list">
                {gifts.map((g) => (
                  <GiftRow key={g.id} g={g} />
                ))}
              </ul>
            </>
          )}
          {subs.length > 0 && (
            <>
              <p className="pass-group">Watches passed on</p>
              <ul className="pass-list">
                {subs.map((s) => (
                  <PassedSub key={s.subscriptionId} s={s} />
                ))}
              </ul>
            </>
          )}
        </>
      )}
    </section>
  );
}
