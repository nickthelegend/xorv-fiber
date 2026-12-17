import { useEffect, useMemo } from "react";
import { Link, useParams } from "react-router-dom";
import type { ExtractResult, Job, PaymentEvent, State, TimelineStep, TranslateResult, Verification } from "../api/types";
import { routeOf } from "../components/PaymentRow";
import { SiteFooter, SiteNav } from "../components/SiteNav";
import { Switchboard } from "../components/Switchboard";
import { Hash, JobBadge, KindBadge, StateBox } from "../components/ui";
import { ownerOf } from "../config";
import { useLive } from "../hooks/live";
import { useJson } from "../hooks/useJson";
import { agentName, ckb, clock, dateTime, ms } from "../lib/format";

const STEP_LABEL: Record<string, string> = {
  invoice_created: "Hold invoice created on {buyer}'s hash",
  payment_sent: "{buyer} paid the invoice",
  held: "Held in flight",
  work_started: "Provider started the work",
  delivered: "Result delivered",
  verifying: "Verifier started",
  verified: "Verifier checked the result",
  passed: "Verification passed",
  failed_verification: "Verification failed",
  settled: "Settled: {buyer} released the key",
  cancelled: "Cancelled: money back to {buyer}",
  error: "Error",
};

const STEP_TONE: Record<string, string> = {
  held: "held",
  settled: "ok",
  passed: "ok",
  cancelled: "refund",
  failed_verification: "bad",
  error: "bad",
};

const isFinal = (s: string) => s === "settled" || s === "cancelled" || s === "error";

export default function JobPage() {
  const { id = "" } = useParams();
  const job = useJson<Job>(`/api/jobs/${encodeURIComponent(id)}`, 0);
  const state = useJson<State>("/api/state", 0);
  const live = useLive();
  const liveJob = live.jobs[id];
  const j = liveJob && job.data && Date.parse(liveJob.updatedAt) > Date.parse(job.data.updatedAt) ? { ...job.data, ...liveJob, timeline: liveJob.timeline ?? job.data.timeline } : job.data;
  const payments = useMemo(() => live.payments.filter((p) => p.jobId === id).sort((a, b) => a.id - b.id), [live.payments, id]);
  const pulse = [...payments].reverse().find((p) => p.kind !== "invoice") ?? null;

  // poll while the job is still moving
  const refresh = job.refresh;
  const moving = j && !isFinal(j.status);
  useEffect(() => {
    if (!moving) return;
    const t = window.setTimeout(refresh, 4000);
    return () => window.clearTimeout(t);
  }, [moving, refresh, j?.updatedAt]);

  return (
    <div className="doc-page">
      <SiteNav />
      <main id="main" className="theme-light doc-main">
        <div className="wrap">
          <nav className="crumbs" aria-label="Breadcrumb">
            <Link to="/proof">Payments</Link>
            <span aria-hidden="true">/</span>
            <span>Jobs</span>
            <span aria-hidden="true">/</span>
            <span className="mono">{id}</span>
          </nav>
          {job.error && !job.data ? (
            <StateBox kind="error" title={job.status === 404 ? "No such job" : "Couldn't load this job"} action={<Link className="btn btn-ghost btn-sm" to="/proof">See every payment</Link>}>
              {job.status === 404 ? `The server has no job with id ${id}.` : job.error}
            </StateBox>
          ) : !j ? (
            <StateBox kind="loading" title="Loading the job…" />
          ) : (
            <JobDetail j={j} payments={payments} pulse={pulse} state={state.data} />
          )}
        </div>
      </main>
      <SiteFooter state={state.data} />
    </div>
  );
}

function JobDetail({ j, payments, pulse, state }: { j: Job; payments: PaymentEvent[]; pulse: PaymentEvent | null; state: State | null }) {
  const kai = j.buyer === "kai";
  const BUYER_NAME = kai ? "Kai" : "Ava";
  const hops = kai ? ["Kai", agentName(j.provider) === "Scout" ? null : "Scout", agentName(j.provider) === "Scout" ? null : "bottle", agentName(j.provider)].filter(Boolean).join(" → ") : `Ava → bottle → ${agentName(j.provider)}`;
  const t = j.timings ?? {};
  const fee = j.feeCkb ?? payments.find((p) => p.feeCkb)?.feeCkb ?? null;
  const route = payments.find((p) => p.route?.length);
  const verification = j.verification;
  const metrics: [string, number | null | undefined, string?][] = [
    ["Invoice", t.invoiceMs],
    ["Held in flight", t.heldMs, "held"],
    ["Work", t.workMs],
    ["Verify", t.verifyMs ?? verification?.ms],
    j.status === "cancelled" ? ["Cancelled, refunded", t.cancelMs, "refund"] : ["Settled", t.settleMs, "ok"],
  ];
  return (
    <>
      <header className="job-head">
        <div>
          <p className="kicker">
            Job · {agentName(j.provider)} · {j.service}
          </p>
          <h1 className="job-amount">
            <span className="num">{ckb(j.priceCkb)}</span> <span className="unit">CKB</span> <JobBadge status={j.status} />
          </h1>
          <p className="job-sub">
            {hops} · {kai ? `for ${ownerOf("kai")}` : `for ${ownerOf("ava")}`} · created {dateTime(j.createdAt)}
          </p>
        </div>
      </header>

      <section className="job-stage theme-stage" aria-label="Route and timings">
        <div className="job-stage-board">
          {kai ? (
            <Switchboard state={state} pulse={pulse} showOwner={false} title={`Route: ${hops.replace(/ → /g, " to ")}`} />
          ) : (
            <Switchboard state={state} pulse={pulse} showOwner={false} only={j.provider as "scout" | "lexi" | "hazy"} title={`Route: ${BUYER_NAME} to bottle to ${agentName(j.provider)}`} />
          )}
        </div>
        <dl className="job-metrics">
          {metrics.map(([k, v, tone]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd className={`mono num ${tone ? `t-${tone}` : ""}`}>{v != null ? ms(v) : "—"}</dd>
            </div>
          ))}
        </dl>
      </section>

      <div className="job-grid">
        <div className="job-col">
          <section className="panel" aria-labelledby="tl-title">
            <div className="panel-head">
              <h2 className="panel-title" id="tl-title">
                Timeline
              </h2>
              <span className="muted small">server time, UTC</span>
            </div>
            <div className="panel-body">
              <Timeline steps={j.timeline ?? []} verification={verification} buyer={BUYER_NAME} />
            </div>
          </section>

          <section className="panel" aria-labelledby="vr-title">
            <div className="panel-head">
              <h2 className="panel-title" id="vr-title">
                Verifier report
              </h2>
              {verification ? <span className={`badge ${verification.pass ? "tone-ok" : "tone-bad"}`}>{verification.pass ? "Passed" : "Failed"}</span> : <span className="badge">Not run</span>}
            </div>
            <div className="panel-body">
              {verification ? <VerifierReport v={verification} /> : <StateBox kind="empty" title="No verification yet">{j.status === "cancelled" ? "The job ended before the verifier ran." : "The verifier runs once the provider delivers."}</StateBox>}
            </div>
          </section>

          <section className="panel" aria-labelledby="res-title">
            <div className="panel-head">
              <h2 className="panel-title" id="res-title">
                Result
              </h2>
              <span className="muted small">{j.service === "translate" ? "translation" : "key facts"}</span>
            </div>
            <div className="panel-body">
              <Result j={j} />
            </div>
          </section>
        </div>

        <aside className="job-col">
          <section className="panel" aria-labelledby="pd-title">
            <div className="panel-head">
              <h2 className="panel-title" id="pd-title">
                Payment details
              </h2>
            </div>
            <div className="panel-body">
              <dl className="kv">
                <dt>Amount</dt>
                <dd className="num">{ckb(j.priceCkb)} CKB</dd>
                <dt>Routing fee</dt>
                <dd className="num">{fee != null ? `${ckb(fee)} CKB` : "—"}</dd>
                <dt>Status</dt>
                <dd>
                  <JobBadge status={j.status} />
                </dd>
                <dt>Payment hash</dt>
                <dd>
                  <Hash value={j.paymentHash} head={10} tail={6} />
                </dd>
                <dt>Hash algorithm</dt>
                <dd className="mono">{j.hashAlgorithm ?? "sha256"}</dd>
                <dt>Preimage (key P)</dt>
                <dd>
                  {j.preimage ? (
                    <Hash value={j.preimage} head={10} tail={6} />
                  ) : j.status === "cancelled" ? (
                    <span className="muted">Withheld by {BUYER_NAME}, never revealed</span>
                  ) : (
                    <span className="muted">Held by {BUYER_NAME} until the verifier passes</span>
                  )}
                </dd>
                <dt>Invoice</dt>
                <dd>{j.invoice ? <Hash value={j.invoice} head={14} tail={6} /> : "—"}</dd>
                <dt>Route</dt>
                <dd>
                  {route ? routeOf(route) : hops}
                  <span className="route-src"> route from topology</span>
                </dd>
                <dt>Provider</dt>
                <dd>
                  {agentName(j.provider)} · <span className="mono">{j.service}</span>
                </dd>
                <dt>Input</dt>
                <dd>
                  <JobInput input={j.input} />
                </dd>
                <dt>Updated</dt>
                <dd>{dateTime(j.updatedAt)}</dd>
              </dl>
            </div>
          </section>

          <section className="panel" aria-labelledby="pe-title">
            <div className="panel-head">
              <h2 className="panel-title" id="pe-title">
                Fiber events
              </h2>
              <span className="muted small">{payments.length}</span>
            </div>
            {payments.length === 0 ? (
              <div className="panel-body">
                <StateBox kind="empty" title="No payment events in the last 200">
                  Older events are on the proof page.
                </StateBox>
              </div>
            ) : (
              <ul className="ev-list">
                {payments.map((p) => (
                  <li key={p.id}>
                    <KindBadge kind={p.kind} />
                    <span className="ev-mid">
                      <span>{p.status ?? p.kind}</span>
                      <span className="muted small">{clock(p.at)}</span>
                    </span>
                    <span className="mono num ev-ms">{p.latencyMs != null ? ms(p.latencyMs) : "—"}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <details className="panel raw-panel">
            <summary className="panel-head">
              <span className="panel-title">Raw job JSON</span>
              <span className="muted small">GET /api/jobs/{j.id}</span>
            </summary>
            <div className="panel-body">
              <pre className="json">{JSON.stringify(j, null, 2)}</pre>
            </div>
          </details>
        </aside>
      </div>
    </>
  );
}

function Timeline({ steps, verification, buyer = "Ava" }: { steps: TimelineStep[]; verification: Verification | null; buyer?: string }) {
  const BUYER_NAME = buyer;
  if (!steps.length) return <StateBox kind="empty" title="No steps recorded" />;
  return (
    <ol className="timeline">
      {steps.map((s, i) => {
        const failed = s.step === "verified" && /^fail/i.test(s.detail ?? "");
        const passed = s.step === "verified" && /^pass/i.test(s.detail ?? "");
        const tone = failed ? "bad" : passed ? "ok" : STEP_TONE[s.step] ?? "neutral";
        return (
          <li key={`${s.step}-${i}`} className={`tl-item tone-line-${tone}`}>
            <span className="tl-dot" aria-hidden="true" />
            <div className="tl-main">
              <div className="tl-top">
                <span className="tl-label">{(STEP_LABEL[s.step] ?? s.step.replace(/_/g, " ")).replace("{buyer}", BUYER_NAME)}</span>
                <span className="tl-time mono">
                  {clock(s.at)}
                  {s.ms != null && <span className="tl-ms"> · {ms(s.ms)}</span>}
                </span>
              </div>
              {s.detail && <p className="tl-detail">{s.detail}</p>}
              {s.step === "verified" && verification && (
                <ul className="tl-checks">
                  {verification.checks.map((c) => (
                    <li key={c.name} className={c.pass ? "pass" : "fail"}>
                      <span className="check-mark" aria-label={c.pass ? "pass" : "fail"}>
                        {c.pass ? "✓" : "✕"}
                      </span>
                      <span className="mono">{c.name}</span>
                    </li>
                  ))}
                  {verification.rubric?.ran && (
                    <li className={(verification.rubric.score ?? 0) >= 6 ? "pass" : "fail"}>
                      <span className="check-mark">{(verification.rubric.score ?? 0) >= 6 ? "✓" : "✕"}</span>
                      <span className="mono">rubric {verification.rubric.score}/10</span>
                    </li>
                  )}
                </ul>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

function VerifierReport({ v }: { v: Verification }) {
  return (
    <div className="vr">
      <ul className="vr-checks">
        {v.checks.map((c) => (
          <li key={c.name} className={c.pass ? "pass" : "fail"}>
            <span className="check-mark" aria-label={c.pass ? "pass" : "fail"}>
              {c.pass ? "✓" : "✕"}
            </span>
            <div>
              <p>
                <span className="mono vr-name">{c.name}</span> {c.detail}
              </p>
              {c.missing && c.missing.length > 0 && (
                <ul className="vr-missing">
                  {c.missing.map((m) => (
                    <li key={m}>“{m}”</li>
                  ))}
                </ul>
              )}
            </div>
          </li>
        ))}
        <li className={v.rubric?.ran ? ((v.rubric.score ?? 0) >= 6 ? "pass" : "fail") : "skip"}>
          <span className="check-mark">{v.rubric?.ran ? ((v.rubric.score ?? 0) >= 6 ? "✓" : "✕") : "–"}</span>
          <div>
            <p>
              <span className="mono vr-name">rubric</span>{" "}
              {v.rubric?.ran ? `${v.rubric.score}/10 by ${v.rubric.model ?? "Haiku"} (6 to pass)` : "not run: a deterministic check failed first"}
            </p>
            {v.rubric?.ran && v.rubric.reasons?.length > 0 && (
              <ul className="vr-reasons">
                {v.rubric.reasons.map((r) => (
                  <li key={r}>{r}</li>
                ))}
              </ul>
            )}
          </div>
        </li>
      </ul>
      <p className="muted small">Checked in {ms(v.ms)}.</p>
    </div>
  );
}

function Result({ j }: { j: Job }) {
  if (!j.result) return <StateBox kind="empty" title="No result">{j.error ? j.error : "The provider hasn't delivered anything for this job."}</StateBox>;
  if (j.service === "translate" || "translation" in j.result) {
    const r = j.result as TranslateResult;
    return (
      <div className="res">
        <p className="kicker">Translation · {r.targetLanguage}</p>
        <p className="res-text">{r.translation}</p>
        <p className="kicker">Back-translation (made without the source)</p>
        <p className="res-text muted">{r.backTranslation}</p>
        {r.notes && <p className="muted small">{r.notes}</p>}
      </div>
    );
  }
  const r = j.result as ExtractResult;
  const missing = new Set(j.verification?.checks.flatMap((c) => c.missing ?? []) ?? []);
  return (
    <div className="res">
      <p className="res-title">{r.title}</p>
      <p className="res-text">{r.summary}</p>
      <ol className="facts">
        {(r.facts ?? []).map((f, i) => {
          const miss = missing.has(f.quote);
          return (
            <li key={i} className={miss ? "miss" : ""}>
              <p>{f.fact}</p>
              <blockquote>
                “{f.quote}”{miss && <span className="miss-tag"> not on the page</span>}
              </blockquote>
            </li>
          );
        })}
      </ol>
      {r.links?.length > 0 && (
        <p className="res-links">
          {r.links.map((l) => (
            <a key={l.url} href={l.url} target="_blank" rel="noreferrer">
              {l.text}
            </a>
          ))}
        </p>
      )}
      {r.pageHash && (
        <p className="muted small">
          Page fetched: {r.pageBytes?.toLocaleString("en-US")} bytes · <span className="mono">{r.pageHash.slice(0, 18)}…</span>
        </p>
      )}
    </div>
  );
}

function JobInput({ input }: { input: Record<string, unknown> }) {
  const url = typeof input.url === "string" ? input.url : null;
  const text = typeof input.text === "string" ? input.text : null;
  return (
    <span className="job-input">
      {url && (
        <a href={url} target="_blank" rel="noreferrer">
          {url.replace(/^https?:\/\//, "")}
        </a>
      )}
      {text && <span>“{text.length > 120 ? `${text.slice(0, 120)}…` : text}”</span>}
      {typeof input.targetLanguage === "string" && <span className="muted"> → {input.targetLanguage}</span>}
      {typeof input.instructions === "string" && <span className="muted small">{input.instructions}</span>}
    </span>
  );
}
