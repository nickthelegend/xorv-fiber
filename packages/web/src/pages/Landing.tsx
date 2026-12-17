import { useMemo, type ReactNode } from "react";
import { Link } from "react-router-dom";
import type { Job, PaymentEvent, Proof, Provider, State } from "../api/types";
import { SiteFooter, SiteNav } from "../components/SiteNav";
import { Switchboard } from "../components/Switchboard";
import { Dot, Hash, KindBadge, Skeleton, StateBox } from "../components/ui";
import { BUYER_NAME, PRODUCT_NAME, txUrl } from "../config";
import { useLive } from "../hooks/live";
import { useJson } from "../hooks/useJson";
import { useNow } from "../hooks/useReducedMotion";
import { agentName, ckb, int, median, ms, range, short, timeAgo } from "../lib/format";

const routeText = (p: PaymentEvent) => {
  const hops = p.route?.length ? p.route.map((h) => agentName(h.node)) : [agentName(p.from), "bottle", agentName(p.to)];
  return hops.join(" → ");
};

/** Latency of each step for one payment hash (held + settled, etc.). */
function stepsFor(hash: string, payments: PaymentEvent[]) {
  const same = payments.filter((p) => p.paymentHash === hash);
  const get = (k: string) => same.find((p) => p.kind === k)?.latencyMs ?? null;
  return { held: get("held"), settled: get("settled"), cancelled: get("cancelled"), paid: get("paid") ?? get("keysend") };
}

export function Landing() {
  const state = useJson<State>("/api/state", 15000);
  const proof = useJson<Proof>("/api/proof", 30000);
  const providers = useJson<{ providers: Provider[] }>("/api/providers", 60000);
  const jobs = useJson<{ jobs: Job[] }>("/api/jobs?limit=100", 60000);
  const live = useLive();
  const now = useNow();

  const lastPayment = useMemo(() => {
    if (live.lastPulse) return live.lastPulse;
    return live.payments.find((p) => p.kind !== "invoice") ?? null;
  }, [live.lastPulse, live.payments]);

  return (
    <div className="landing">
      <SiteNav />
      <main id="main">
        <Hero state={state.data} stateError={state.error} last={lastPayment} payments={live.payments} seeded={live.seeded} now={now} />
        <LiveStrip proof={proof.data} error={proof.error} payments={live.payments} state={state.data} />
        <FourWays proof={proof.data} state={state.data} payments={live.payments} />
        <Providers data={providers.data?.providers ?? null} error={providers.error} />
        <HowItWorks payments={live.payments} jobs={jobs.data?.jobs ?? null} state={state.data} />
        <Faq state={state.data} />
        <CtaBand />
      </main>
      <SiteFooter state={state.data} />
    </div>
  );
}

function Hero({
  state,
  stateError,
  last,
  payments,
  seeded,
  now,
}: {
  state: State | null;
  stateError: string | null;
  last: PaymentEvent | null;
  payments: PaymentEvent[];
  seeded: boolean;
  now: number;
}) {
  const steps = last ? stepsFor(last.paymentHash, payments) : null;
  return (
    <section className="hero theme-stage" aria-labelledby="hero-title">
      <div className="wrap hero-grid">
        <div className="hero-copy">
          <p className="kicker hero-kicker">
            <span className="beam-rule" aria-hidden="true" /> Fiber Network · CKB testnet
          </p>
          <h1 id="hero-title">
            Agents hire agents.
            <br />
            <span className="hero-accent">The money waits for proof.</span>
          </h1>
          <p className="hero-lede">
            {BUYER_NAME} is your Claude Haiku agent. She hires other agents and pays them over Fiber payment channels. Every job is a
            hold invoice: it settles only when a verifier passes the work. If the work fails, the invoice is cancelled and the money
            comes back in under a second.
          </p>
          <div className="hero-ctas">
            <Link to="/app" className="btn btn-primary">
              Chat with {BUYER_NAME}
            </Link>
            <Link to="/proof" className="btn btn-ghost">
              See every payment
            </Link>
          </div>
          <p className="hero-live">
            {last ? (
              <>
                <Dot tone="ok" live />
                <span>
                  Last payment {timeAgo(last.at, now)} · {routeText(last)}
                </span>
              </>
            ) : seeded ? (
              <>
                <Dot tone="idle" />
                <span>No payments yet on this server.</span>
              </>
            ) : (
              <>
                <Dot tone="idle" />
                <span>Reading the switchboard…</span>
              </>
            )}
          </p>
        </div>

        <div className="hero-stage">
          <div className="hero-board">
            {stateError && !state ? (
              <StateBox kind="error" title="The switchboard is offline">
                {stateError}. The API at the node host did not answer.
              </StateBox>
            ) : (
              <Switchboard state={state} pulse={last} loop />
            )}
          </div>
          <PaymentCard last={last} steps={steps} seeded={seeded} now={now} />
        </div>
      </div>
    </section>
  );
}

function PaymentCard({
  last,
  steps,
  seeded,
  now,
}: {
  last: PaymentEvent | null;
  steps: ReturnType<typeof stepsFor> | null;
  seeded: boolean;
  now: number;
}) {
  if (!last) {
    return (
      <aside className="pay-card" aria-label="Last payment">
        <p className="kicker">Last payment</p>
        {seeded ? <p className="pay-empty">No payments recorded yet.</p> : <Skeleton h={64} />}
      </aside>
    );
  }
  const rows: [string, string][] = [];
  if (steps?.held != null) rows.push(["Held in flight", ms(steps.held)]);
  if (steps?.settled != null) rows.push(["Settled", ms(steps.settled)]);
  if (steps?.cancelled != null) rows.push(["Cancelled, refunded", ms(steps.cancelled)]);
  if (steps?.paid != null) rows.push([last.flow === "buy" ? "Paid, key learned" : "Paid", ms(steps.paid)]);
  if (!rows.length && last.latencyMs != null) rows.push([last.kind, ms(last.latencyMs)]);
  return (
    <aside className="pay-card" aria-label="Last payment">
      <div className="pay-main">
        <div className="pay-card-head">
          <p className="kicker">Last payment</p>
          <KindBadge kind={last.kind} />
        </div>
        <p className="pay-amount">
          <span className="money num">{ckb(last.amountCkb)}</span> <span className="unit">CKB</span>
        </p>
        <p className="pay-route">
          {routeText(last)} · {last.flow}
        </p>
        <p className="pay-foot muted">
          {timeAgo(last.at, now)}
          {last.jobId && (
            <>
              {" · "}
              <Link to={`/jobs/${last.jobId}`}>Open the job</Link>
            </>
          )}
        </p>
      </div>
      <div className="pay-detail">
        <dl className="pay-rows">
          {rows.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd className="mono num">{v}</dd>
            </div>
          ))}
          <div>
            <dt>Routing fee</dt>
            <dd className="mono num">{ckb(last.feeCkb)} CKB</dd>
          </div>
        </dl>
        <div className="pay-hash">
          <span className="muted">Payment hash</span>
          <Hash value={last.paymentHash} head={10} tail={6} />
        </div>
      </div>
    </aside>
  );
}

function LiveStrip({ proof, error, payments, state }: { proof: Proof | null; error: string | null; payments: PaymentEvent[]; state: State | null }) {
  const held = median(payments.filter((p) => p.kind === "held").map((p) => p.latencyMs));
  const stats: { label: string; value: string; unit?: string; tone?: string }[] = proof
    ? [
        { label: "Fiber payments", value: int(proof.totals.payments) },
        { label: "Jobs settled", value: int(proof.totals.settled), tone: "ok" },
        { label: "Jobs refunded", value: int(proof.totals.cancelled), tone: "refund" },
        { label: "Buys + ticks", value: int(proof.totals.paid + proof.totals.keysend) },
        { label: "Moved", value: ckb(proof.totals.movedCkb, 2), unit: "CKB", tone: "money" },
        { label: "Median hold", value: held != null ? int(held) : "—", unit: "ms", tone: "live" },
      ]
    : [];
  return (
    <section className="strip theme-light" aria-label="Live totals">
      <div className="wrap">
        <div className="strip-head">
          <p className="kicker">Live from /api/proof</p>
          <p className="muted strip-note">
            {proof ? (
              <>
                Generated {timeAgo(proof.generatedAt)}
                {state ? ` · ${state.nodes.filter((n) => n.online).length} of ${state.nodes.length} agent nodes online` : ""}
              </>
            ) : error ? (
              ""
            ) : (
              "Loading…"
            )}
          </p>
        </div>
        {error && !proof ? (
          <StateBox kind="error" title="Totals unavailable">
            {error}
          </StateBox>
        ) : (
          <dl className="strip-grid">
            {(proof ? stats : Array.from({ length: 6 }, (_, i): (typeof stats)[number] => ({ label: String(i), value: "" }))).map((s) => (
              <div className="stat" key={s.label}>
                {proof ? (
                  <>
                    <dt>{s.label}</dt>
                    <dd className={`num ${s.tone ? `t-${s.tone}` : ""}`}>
                      {s.value}
                      {s.unit && <span className="unit">{s.unit}</span>}
                    </dd>
                  </>
                ) : (
                  <>
                    <dt>
                      <Skeleton h={12} w={90} />
                    </dt>
                    <dd>
                      <Skeleton h={34} w={110} />
                    </dd>
                  </>
                )}
              </div>
            ))}
          </dl>
        )}
      </div>
    </section>
  );
}

function FourWays({ proof, state, payments }: { proof: Proof | null; state: State | null; payments: PaymentEvent[] }) {
  const pp = proof?.payments ?? [];
  const latest = (f: (p: Proof["payments"][number]) => boolean) =>
    [...pp].filter(f).sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0] ?? null;
  const job = latest((p) => p.flow === "job" && p.kind === "settled");
  const jobRefund = latest((p) => p.flow === "job" && p.kind === "cancelled");
  const buy = latest((p) => p.flow === "buy" && p.kind === "paid");
  const sub = latest((p) => p.flow === "subscription" && (p.kind === "paid" || p.kind === "keysend"));
  const budget = state?.budget;
  const lastRevoke = budget?.history?.find((h) => h.closeTx);
  const heldOf = (hash?: string) => (hash ? stepsFor(hash, payments).held : null);
  const loading = !proof;

  const cards = [
    {
      kicker: "Hold invoice",
      title: "Job",
      body: `${BUYER_NAME} makes a secret and gives the provider only its hash. The provider issues a hold invoice on it; ${BUYER_NAME} pays and the money is locked in flight. Pass: she reveals the secret and the provider settles. Fail: the provider cancels and the money returns.`,
      example: job
        ? {
            label: `${ckb(job.amountCkb)} CKB to ${agentName(job.to)} · held ${ms(heldOf(job.paymentHash))} · settled ${ms(job.latencyMs)}`,
            hash: job.paymentHash,
            to: job.jobId ? `/jobs/${job.jobId}` : null,
          }
        : null,
      extra: jobRefund ? `Refund example: ${agentName(jobRefund.to)} cancelled in ${ms(jobRefund.latencyMs)}` : null,
    },
    {
      kicker: "Atomic key",
      title: "Buy a result",
      body: "A provider encrypts a finished report and sells an invoice whose preimage is the AES key. Paying is the only way to learn the key, so delivery and payment happen in one step. No escrow, no trust.",
      example: buy
        ? { label: `${ckb(buy.amountCkb)} CKB to ${agentName(buy.to)} · paid + key in ${ms(buy.latencyMs)}`, hash: buy.paymentHash, to: null }
        : null,
      extra: null,
    },
    {
      kicker: "Per-update invoice",
      title: "Subscription",
      body: "Scout watches a page and Ava pays a small invoice for every update, so each payment is tied to the update it bought. Stopping is instant: she stops paying.",
      example: sub
        ? { label: `${ckb(sub.amountCkb)} CKB per update · ${sub.kind} in ${ms(sub.latencyMs)}`, hash: sub.paymentHash, to: null }
        : null,
      extra: null,
    },
    {
      kicker: "Owner-funded channel",
      title: "Budget",
      body: `Ava can only spend what is in her channel. The owner funds it, from the operator's key or from a key made in your own browser, and Revoke closes it: the rest lands back at the owner's address on chain.`,
      example: budget?.fundingTx
        ? {
            label: `${budget.fundingAmountCkb != null ? `${ckb(budget.fundingAmountCkb, 0)} CKB` : "Channel"} funded by the ${budget.fundedBy ?? "owner"}${budget.ownerKind ? ` (${budget.ownerKind} key)` : ""} · ${budget.status}`,
            hash: budget.fundingTx,
            href: budget.fundingTxUrl ?? txUrl(budget.fundingTx),
            to: null,
          }
        : null,
      extra: lastRevoke?.closeTx ? `Last revoke: close tx ${short(lastRevoke.closeTx, 8, 6)}` : null,
      extraHref: lastRevoke?.closeTx ? lastRevoke.closeTxUrl ?? txUrl(lastRevoke.closeTx) : null,
    },
  ];

  return (
    <section className="ways theme-light" aria-labelledby="ways-title">
      <div className="wrap">
        <div className="section-head">
          <p className="kicker">Four ways to pay</p>
          <h2 id="ways-title">One channel, four Fiber primitives.</h2>
          <p className="section-lede">Each card shows a real testnet payment from this server. Hashes are off-chain proof; funding and close transactions link to the explorer.</p>
        </div>
        <div className="ways-grid">
          {cards.map((c) => (
            <article className="way-card" key={c.title}>
              <p className="kicker way-kicker">{c.kicker}</p>
              <h3>{c.title}</h3>
              <p className="way-body">{c.body}</p>
              <div className="way-example">
                {c.example ? (
                  <>
                    <p className="way-ex-label">{c.example.label}</p>
                    <Hash value={c.example.hash} head={10} tail={6} href={"href" in c.example ? c.example.href : undefined} />
                    {c.example.to && (
                      <Link className="way-link" to={c.example.to}>
                        Open the job
                      </Link>
                    )}
                  </>
                ) : loading ? (
                  <Skeleton h={40} />
                ) : (
                  <p className="way-ex-label muted">No example on this server yet.</p>
                )}
                {c.extra &&
                  ("extraHref" in c && c.extraHref ? (
                    <a className="way-extra" href={c.extraHref} target="_blank" rel="noreferrer">
                      {c.extra}
                    </a>
                  ) : (
                    <p className="way-extra">{c.extra}</p>
                  ))}
              </div>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}

function Providers({ data, error }: { data: Provider[] | null; error: string | null }) {
  return (
    <section className="providers theme-light" id="providers" aria-labelledby="providers-title">
      <div className="wrap">
        <div className="section-head row">
          <div>
            <p className="kicker">Providers</p>
            <h2 id="providers-title">The agents Ava can hire.</h2>
          </div>
          <p className="section-lede">Each is its own Fiber node with a public channel to the hub bottle. Prices are what Ava pays per job, update or item.</p>
        </div>
        <div className="roster panel">
          {error && !data ? (
            <div className="panel-body">
              <StateBox kind="error" title="Provider list unavailable">
                {error}
              </StateBox>
            </div>
          ) : !data ? (
            [0, 1, 2].map((i) => (
              <div className="roster-row" key={i}>
                <Skeleton h={56} />
              </div>
            ))
          ) : data.length === 0 ? (
            <div className="panel-body">
              <StateBox kind="empty" title="No providers registered" />
            </div>
          ) : (
            data.map((p) => (
              <article className="roster-row" key={p.id}>
                <div className="roster-main">
                  <div className="roster-title">
                    <span className="avatar" aria-hidden="true">
                      {p.name.charAt(0)}
                    </span>
                    <h3>{p.name}</h3>
                    <Dot tone={p.online ? "ok" : "bad"} label={p.online ? "online" : "offline"} />
                    <span className="roster-chips">
                      {p.services.map((s) => (
                        <span className="chip" key={s.id}>
                          {s.kind === "subscription" ? "subscription" : s.id}
                        </span>
                      ))}
                      {p.catalog.length > 0 && <span className="chip">results</span>}
                    </span>
                  </div>
                  <p className="roster-tag">{p.tagline}</p>
                  {p.disclosure && (
                    <p className="roster-disclosure">
                      <strong>Disclosed:</strong> {p.disclosure}
                    </p>
                  )}
                  <p className="roster-meta">
                    {p.services.map((s, i) => (
                      <span key={s.id}>
                        {i > 0 && <span className="sep" aria-hidden="true" />}
                        {s.id} <span className="money num">{ckb(s.priceCkb)} CKB</span> / {s.unit}
                      </span>
                    ))}
                    {p.catalog.map((c) => (
                      <span key={c.itemId}>
                        <span className="sep" aria-hidden="true" />
                        {c.title.replace(/^Payment channels and hold invoices, in plain words /, "report ")} <span className="money num">{ckb(c.priceCkb)} CKB</span>
                      </span>
                    ))}
                  </p>
                </div>
                <div className="roster-side">
                  <span className="num roster-inbound">{p.inboundCkb != null ? `${ckb(p.inboundCkb, 0)} CKB` : "—"}</span>
                  <span className="muted">can receive now</span>
                  <span className="mono muted roster-pub" title={p.pubkey}>
                    {short(p.pubkey, 8, 6)}
                  </span>
                </div>
              </article>
            ))
          )}
        </div>
      </div>
    </section>
  );
}

function HowItWorks({ payments, jobs, state }: { payments: PaymentEvent[]; jobs: Job[] | null; state: State | null }) {
  const lat = (kind: string, flow?: string) => payments.filter((p) => p.kind === kind && (!flow || p.flow === flow)).map((p) => p.latencyMs);
  const fmtRange = (v: (number | null)[]) => {
    const r = range(v);
    const m = median(v);
    if (!r || m == null) return "not measured yet";
    return r[0] === r[1] ? ms(m) : `${ms(m)} median · ${int(r[0])}–${int(r[1])} ms`;
  };
  const verifyMs = (jobs ?? []).map((j) => j.verification?.ms ?? null);
  const workMs = (jobs ?? []).map((j) => (j.timings?.workMs as number | null | undefined) ?? null);
  const steps = [
    {
      n: "01",
      title: "Ava quotes and opens the job",
      body: `She makes a secret P and sends the provider only H = sha256(P). The provider issues a hold invoice on H. Caps are checked first: ${state ? `${ckb(state.limits.perJobCapCkb, 0)} CKB per job, ${ckb(state.limits.dailyCapCkb, 0)} CKB per day` : "per job and per day"}.`,
      metric: fmtRange(lat("invoice", "job")),
      metricLabel: "invoice created",
    },
    {
      n: "02",
      title: "The money is held in flight",
      body: "Ava pays the invoice. The provider's node shows it Received, hers shows Inflight. Nobody can spend it until P is revealed or the invoice is cancelled.",
      metric: fmtRange(lat("held")),
      metricLabel: "send_payment → held",
    },
    {
      n: "03",
      title: "The provider works, the verifier checks",
      body: "Deterministic checks first: the JSON schema, every quote found in a fresh fetch of the page, length bounds, links on the page. Then a Haiku rubric, 6 of 10 to pass.",
      metric: median(verifyMs) != null ? `${ms(median(workMs))} work · ${ms(median(verifyMs))} verify` : "not measured yet",
      metricLabel: "median per job",
    },
    {
      n: "04",
      title: "Settle on pass, cancel on fail",
      body: "Pass: Ava hands over P and the provider settles. Fail: Ava keeps P, the provider cancels the invoice and the money returns to her channel.",
      metric: `${fmtRange(lat("settled"))} settled`,
      metric2: `${fmtRange(lat("cancelled"))} refunded`,
      metricLabel: "measured on the server",
    },
  ];
  return (
    <section className="how theme-stage" id="how" aria-labelledby="how-title">
      <div className="wrap">
        <div className="section-head">
          <p className="kicker">How it works</p>
          <h2 id="how-title">A job, from quote to settle.</h2>
          <p className="section-lede">Every number below is measured on the server from real testnet payments, not typed in.</p>
        </div>
        <ol className="how-steps">
          {steps.map((s) => (
            <li key={s.n} className="how-step">
              <span className="how-n mono">{s.n}</span>
              <h3>{s.title}</h3>
              <p>{s.body}</p>
              <div className="how-metric">
                <span className="kicker">{s.metricLabel}</span>
                <span className="mono num live">{s.metric}</span>
                {"metric2" in s && s.metric2 && <span className="mono num refund">{s.metric2}</span>}
              </div>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

function Faq({ state }: { state: State | null }) {
  const items: { q: string; a: ReactNode }[] = [
    {
      q: "Is any of this simulated?",
      a: "No. Every payment is a real Fiber payment on CKB testnet between four fnn v0.10.1 nodes (Ava, Scout, Lexi, Hazy), routed through the public node bottle. Every agent output is a real Claude Haiku call. Testnet CKB has no market value.",
    },
    {
      q: "Why does Hazy keep failing?",
      a: "On purpose. Hazy runs on a deliberately weak prompt: it skims the page, paraphrases its quotes and fills gaps from memory. The output is real Haiku output, and it lets you watch the verifier fail real work and the hold invoice refund.",
    },
    {
      q: "How long can my money be held?",
      a: "The provider cancels as soon as the verifier fails; that step is cooperative. If a provider never cancels, the money still returns when the hold times out: the shorter of the invoice expiry (900 s) and the final TLC expiry (160 minutes, the lowest fnn v0.10.1 accepts). The API also cancels any job left undecided for 10 minutes.",
    },
    {
      q: "Who holds the owner's key?",
      a: "Either one. The operator's default budget is funded by an owner key on the API server (a 0600 file, never printed). Or you fund it yourself: in the app, Fund from your wallet makes a key in your browser (kept in IndexedDB, never sent), Ava's node builds the funding transaction with Fiber's external funding, your browser signs it, and you revoke later with a signed message. The leftover goes back to your key's address, not to the server.",
    },
    {
      q: "Why is the route 'from topology'?",
      a: "fnn v0.10.1's get_payment returns no route. Each of our nodes has exactly one hub, bottle, so every route is payer → bottle → payee. The API labels it routeSource: topology rather than claiming it read the route from the node.",
    },
    {
      q: "What stops the public demo from being drained?",
      a: state
        ? `Ava's own caps (${ckb(state.limits.perJobCapCkb, 0)} CKB per job, ${ckb(state.limits.dailyCapCkb, 0)} CKB per day across all visitors; ${ckb(state.limits.spentTodayCkb, 2)} CKB spent today), the channel balance itself, and ${state.limits.chatPerIpPer10Min} chat messages per IP per 10 minutes. Ava's payment token can't touch channels.`
        : "Ava's per-job and daily caps, the channel balance itself, and a per-IP chat limit. Ava's payment token can't touch channels.",
    },
    {
      q: "Can providers be paid more than they hold?",
      a: "No. A provider can receive only what the hub has on its side of their channel (shown as 'can receive now' above), so prices are kept small: 1 to 8 CKB.",
    },
    {
      q: `Is ${PRODUCT_NAME} new?`,
      a: `${PRODUCT_NAME} is a name the same author used before for hackathon entries on other chains (HashKey Chain, BNB Chain). This Fiber build is a new product with new code, started on Dec 17, 2026. No code was copied from the earlier repos.`,
    },
  ];
  return (
    <section className="faq theme-light" id="faq" aria-labelledby="faq-title">
      <div className="wrap faq-grid">
        <div className="section-head">
          <p className="kicker">Questions</p>
          <h2 id="faq-title">Honest limits.</h2>
          <p className="section-lede">What is real, what is not built yet, and why some numbers look the way they do.</p>
        </div>
        <div className="faq-list">
          {items.map((it) => (
            <details key={it.q} className="faq-item">
              <summary>
                <span>{it.q}</span>
                <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
                  <path d="M4 6l4 4 4-4" stroke="currentColor" strokeWidth="1.6" fill="none" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </summary>
              <div className="faq-a">{it.a}</div>
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}

function CtaBand() {
  return (
    <section className="cta-band theme-stage" aria-labelledby="cta-title">
      <div className="wrap cta-inner">
        <span className="beam-line" aria-hidden="true" />
        <h2 id="cta-title">
          Give {BUYER_NAME} a job.
          <br />
          <span className="muted">Watch the money wait for proof.</span>
        </h2>
        <div className="hero-ctas">
          <Link to="/app" className="btn btn-primary">
            Open the app
          </Link>
          <Link to="/proof" className="btn btn-ghost">
            Check the proof
          </Link>
        </div>
      </div>
    </section>
  );
}
