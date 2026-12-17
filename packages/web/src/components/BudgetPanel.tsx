import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { getJson, HttpError, postJson } from "../api/client";
import type { Budget, BudgetFacts, PaymentEvent, State } from "../api/types";
import { addressUrl, OWNER_TOKEN_KEY, txUrl } from "../config";
import { agentName, ckb, clock, ms, short, timeUntil } from "../lib/format";
import type { StoredKey } from "../lib/ownerKey";
import { Dot, Hash, StateBox } from "./ui";

const errText = (e: unknown) =>
  e instanceof HttpError ? `${e.message}${e.code ? ` (${e.code})` : ""}${e.retryAfterS ? ` · retry in ${e.retryAfterS} s` : ""}` : e instanceof Error ? e.message : String(e);

const STATUS_TONE: Record<string, string> = { active: "ok", opening: "held", closing: "held", revoked: "refund", none: "neutral" };

const RESTORE_REASON: Record<string, string> = {
  browser_revoke: "a visitor revoked their budget",
  owner_revoke: "the operator revoked the last budget",
  expired: "a visitor's 15-minute budget ended",
  handover: "a newer budget took over",
  closed: "the last budget channel closed",
  no_budget: "no budget was open",
  open_failed: "the last open failed",
  restart: "the server restarted",
};

export const isRestoring = (b: Budget | null | undefined) => !!b?.restore && (b.restore.state === "restoring" || b.restore.state === "waiting_funds");

/** The automatic operator-budget restore: shown while it runs, and for 3 minutes after it is ready. */
export function RestoreNote({ budget, compact = false }: { budget: Budget | null; compact?: boolean }) {
  const r = budget?.restore;
  if (!budget || !r) return null;
  const restoring = isRestoring(budget);
  const recentReady = r.state === "ready" && r.readyAt && Date.now() - Date.parse(r.readyAt) < 3 * 60_000;
  const failed = r.state === "failed";
  if (!restoring && !recentReady && !failed) return null;
  const zero = budget.status !== "active" || (budget.spendableCkb ?? 0) <= 0;
  const reason = r.reason ? RESTORE_REASON[r.reason] ?? r.reason.replace(/_/g, " ") : null;
  return (
    <div className={`restore-note ${restoring ? "is-restoring" : failed ? "is-failed" : "is-ready"} ${compact ? "is-compact" : ""}`} role="status">
      <p className="restore-line">
        {restoring ? <span className="spinner" aria-hidden="true" /> : <Dot tone={failed ? "bad" : "ok"} />}
        <span>{restoring ? r.message ?? "Restoring Ava's budget…" : failed ? "Restoring Ava's budget failed" : r.message ?? "Ava's budget is ready again."}</span>
      </p>
      {!compact && reason && restoring && <p className="muted restore-sub">Because {reason}, the server is opening a new {r.amountCkb ? `${ckb(r.amountCkb, 0)} CKB ` : ""}operator budget.</p>}
      {r.state === "waiting_funds" && <p className="muted restore-sub">The operator wallet was low: a faucet claim went out and it retries every 30 s.</p>}
      {failed && (
        <p className="muted restore-sub">
          {r.error ?? "The open failed."}
          {r.nextAttemptAt ? ` Next try at ${clock(r.nextAttemptAt)}.` : ""}
        </p>
      )}
      <p className="restore-sub">
        {r.fundingTx ? (
          <>
            Funding tx <Hash value={r.fundingTx} head={8} tail={6} href={txUrl(r.fundingTx)} />
          </>
        ) : restoring ? (
          <span className="muted">Funding tx comes first, then ChannelReady (about 60–90 s).</span>
        ) : null}
      </p>
      {restoring && zero && !compact && <p className="restore-zero">Ava has 0 CKB to spend until it is ready. You can still chat; she will say she can't pay yet.</p>}
    </div>
  );
}

export function BudgetCard({ budget, state, error }: { budget: Budget | null; state: State | null; error: string | null }) {
  if (!budget) {
    return (
      <section className="panel side-panel" aria-labelledby="budget-title">
        <div className="panel-head">
          <h2 className="panel-title" id="budget-title">
            Budget
          </h2>
        </div>
        <div className="panel-body">{error ? <StateBox kind="error" title="Budget unavailable">{error}</StateBox> : <StateBox kind="loading" title="Reading Ava's channel…" />}</div>
      </section>
    );
  }
  const spentPct = budget.dailyCapCkb ? Math.min(100, (budget.spentTodayCkb / budget.dailyCapCkb) * 100) : 0;
  return (
    <section className="panel side-panel" aria-labelledby="budget-title">
      <div className="panel-head">
        <h2 className="panel-title" id="budget-title">
          Budget
        </h2>
        {isRestoring(budget) ? <span className="badge tone-held">restoring</span> : <span className={`badge tone-${STATUS_TONE[budget.status] ?? "neutral"}`}>{budget.status}</span>}
      </div>
      <div className="panel-body budget-body">
        <RestoreNote budget={budget} />
        <div className="budget-big">
          <span className="kicker">Spendable</span>
          <span className="budget-amt">
            <span className="money num">{budget.spendableCkb != null ? ckb(budget.spendableCkb, 3) : "—"}</span>
            <span className="unit">CKB</span>
          </span>
          <span className="muted budget-note">Ava's side of her channel. She can never spend more.</span>
        </div>
        <dl className="kv">
          <dt>In flight</dt>
          <dd className="num">{ckb(budget.inFlightCkb ?? 0)} CKB held</dd>
          <dt>Per job cap</dt>
          <dd className="num">{ckb(budget.perJobCapCkb, 0)} CKB</dd>
          <dt>Today</dt>
          <dd>
            <span className="num">
              {ckb(budget.spentTodayCkb, 2)} of {ckb(budget.dailyCapCkb, 0)} CKB
            </span>
            <span className="meter" aria-hidden="true">
              <span style={{ width: `${spentPct}%` }} />
            </span>
          </dd>
          <dt>Funded by</dt>
          <dd>
            {budget.fundingAmountCkb != null ? `${ckb(budget.fundingAmountCkb, 0)} CKB · ` : ""}
            {budget.ownerKind === "browser" ? "owner's browser key" : budget.fundedBy === "owner" ? "owner key (server)" : budget.fundedBy ?? "—"}
          </dd>
          <dt>Funding tx</dt>
          <dd>{budget.fundingTx ? <Hash value={budget.fundingTx} head={8} tail={6} href={budget.fundingTxUrl ?? txUrl(budget.fundingTx)} /> : "—"}</dd>
          {budget.closeTx && (
            <>
              <dt>Close tx</dt>
              <dd>
                <Hash value={budget.closeTx} head={8} tail={6} href={budget.closeTxUrl ?? txUrl(budget.closeTx)} />
              </dd>
            </>
          )}
          <dt>Revoke pays</dt>
          <dd>{budget.closeTo ? <Hash value={budget.closeTo} head={10} tail={6} href={addressUrl(budget.closeTo)} /> : "—"}</dd>
          <dt>Ava's token</dt>
          <dd>
            <Dot tone={budget.avaToken?.active ? "ok" : "idle"} />{" "}
            {budget.avaToken?.active ? `payments only${budget.avaToken.expiresAt ? ` · ${timeUntil(budget.avaToken.expiresAt)}` : ""}` : "inactive"}
          </dd>
        </dl>
        {state?.auth?.tokens?.length ? (
          <p className="muted budget-foot">
            Biscuit scope on Ava's node: <span className="mono">{state.auth.tokens.find((t) => t.holder === "ava")?.scope.join(" ") ?? "—"}</span>
          </p>
        ) : null}
      </div>
    </section>
  );
}

/* ---------- Owner controls (operator token) ---------- */

export function OwnerControls({ state, onChange }: { state: State | null; onChange: () => void }) {
  const [token, setToken] = useState<string>(() => sessionStorage.getItem(OWNER_TOKEN_KEY) ?? "");
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ tone: "ok" | "bad"; text: string; hash?: string | null; href?: string | null } | null>(null);
  const [perJob, setPerJob] = useState<string>("");
  const [daily, setDaily] = useState<string>("");
  const [amount, setAmount] = useState<string>("600");
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const [revoking, setRevoking] = useState<string | null>(null);

  useEffect(() => {
    if (state && perJob === "" && daily === "") {
      setPerJob(String(state.limits.perJobCapCkb));
      setDaily(String(state.limits.dailyCapCkb));
    }
  }, [state, perJob, daily]);

  const save = (e: FormEvent) => {
    e.preventDefault();
    const t = draft.trim();
    if (!t) return;
    sessionStorage.setItem(OWNER_TOKEN_KEY, t);
    setToken(t);
    setDraft("");
    setMsg(null);
  };
  const forget = () => {
    sessionStorage.removeItem(OWNER_TOKEN_KEY);
    setToken("");
    setMsg(null);
  };

  async function run(label: string, fn: () => Promise<void>) {
    setBusy(label);
    setMsg(null);
    try {
      await fn();
      onChange();
    } catch (e) {
      if (e instanceof HttpError && e.status === 401) setMsg({ tone: "bad", text: "The server refused this owner token (401). Check it and paste it again." });
      else setMsg({ tone: "bad", text: errText(e) });
    } finally {
      setBusy(null);
    }
  }

  const ceiling = state?.limits.ceiling;
  const budget = state?.budget;

  return (
    <section className="panel side-panel" aria-labelledby="owner-title">
      <div className="panel-head">
        <h2 className="panel-title" id="owner-title">
          Owner controls
        </h2>
        {token ? <span className="badge tone-ok">token set</span> : <span className="badge">Owner only</span>}
      </div>
      <div className="panel-body owner-body">
        {!token ? (
          <>
            <p className="muted owner-lock">
              Revoke, caps and opening a budget need the owner token. It stays in this tab only (sessionStorage) and is sent only to xorv-api.
            </p>
            <form className="token-form" onSubmit={save}>
              <label className="field">
                Owner token
                <input
                  className="input mono"
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  placeholder="Paste XORV_OWNER_TOKEN"
                />
              </label>
              <button className="btn btn-ghost btn-sm" type="submit" disabled={!draft.trim()}>
                Use token
              </button>
            </form>
          </>
        ) : (
          <>
            <form
              className="owner-form"
              onSubmit={(e) => {
                e.preventDefault();
                void run("limits", async () => {
                  const r = await postJson<{ perJobCapCkb: number; dailyCapCkb: number }>(
                    "/api/budget/limits",
                    { perJobCapCkb: Number(perJob), dailyCapCkb: Number(daily) },
                    token,
                  );
                  setMsg({ tone: "ok", text: `Caps set: ${ckb(r.perJobCapCkb, 0)} CKB per job, ${ckb(r.dailyCapCkb, 0)} CKB per day.` });
                });
              }}
            >
              <p className="owner-sub">Caps</p>
              <div className="owner-row">
                <label className="field">
                  Per job (CKB)
                  <input className="input num" type="number" inputMode="decimal" min={1} max={ceiling?.perJobCapCkb ?? 20} value={perJob} onChange={(e) => setPerJob(e.target.value)} />
                </label>
                <label className="field">
                  Per day (CKB)
                  <input className="input num" type="number" inputMode="decimal" min={1} max={ceiling?.dailyCapCkb ?? 150} value={daily} onChange={(e) => setDaily(e.target.value)} />
                </label>
              </div>
              {ceiling && (
                <p className="muted owner-hint">
                  Server ceiling: {ckb(ceiling.perJobCapCkb, 0)} per job, {ckb(ceiling.dailyCapCkb, 0)} per day.
                </p>
              )}
              <button className="btn btn-ghost btn-sm" type="submit" disabled={!!busy}>
                {busy === "limits" ? "Saving…" : "Save caps"}
              </button>
            </form>

            <form
              className="owner-form"
              onSubmit={(e) => {
                e.preventDefault();
                void run("open", async () => {
                  const r = await postJson<{ channelId: string; status: string; fundingTx: string | null; fundingTxUrl: string | null; openMs: number }>(
                    "/api/budget/open",
                    { amountCkb: Number(amount) },
                    token,
                  );
                  setMsg({ tone: "ok", text: `Opening ${ckb(Number(amount), 0)} CKB channel (${ms(r.openMs)}). ChannelReady in about 60 s.`, hash: r.fundingTx, href: r.fundingTxUrl });
                });
              }}
            >
              <p className="owner-sub">Open and fund a budget (server-held owner key)</p>
              <div className="owner-row">
                <label className="field">
                  Amount (CKB, 500–1000)
                  <input className="input num" type="number" min={500} max={1000} step={10} value={amount} onChange={(e) => setAmount(e.target.value)} />
                </label>
                <button className="btn btn-ghost btn-sm owner-inline-btn" type="submit" disabled={!!busy || budget?.status === "opening"}>
                  {busy === "open" ? "Opening…" : "Open"}
                </button>
              </div>
            </form>

            <div className="owner-form">
              <p className="owner-sub">Revoke</p>
              <p className="muted owner-hint">
                Withdraws Ava's payment token, cancels held jobs and closes the channel. The rest lands at{" "}
                {budget?.closeTo ? <span className="mono">{short(budget.closeTo, 10, 6)}</span> : "the owner's address"} on chain.
              </p>
              {!confirmRevoke ? (
                <button className="btn btn-danger btn-sm" type="button" disabled={!!busy || budget?.status !== "active"} onClick={() => setConfirmRevoke(true)}>
                  Revoke Ava's budget
                </button>
              ) : (
                <div className="owner-row">
                  <button
                    className="btn btn-danger btn-sm"
                    type="button"
                    disabled={!!busy}
                    onClick={() =>
                      void run("revoke", async () => {
                        setConfirmRevoke(false);
                        const r = await postJson<RevokeResult>("/api/budget/revoke", {}, token);
                        setMsg(revokeMsg(r));
                        if (!r.closeTx) setRevoking(r.channelId);
                      })
                    }
                  >
                    {busy === "revoke" ? "Closing…" : "Yes, close the channel"}
                  </button>
                  <button className="btn btn-ghost btn-sm" type="button" onClick={() => setConfirmRevoke(false)}>
                    Keep it
                  </button>
                </div>
              )}
            </div>
            <button className="link-btn" type="button" onClick={forget}>
              Forget the token in this tab
            </button>
          </>
        )}
        {msg && <OpMessage msg={msg} />}
        {revoking && <ClosingWatch channelId={revoking} budget={budget ?? null} />}
      </div>
    </section>
  );
}

/** After a revoke that returned closeTx: null, wait for the budget event that carries the real close tx. */
function ClosingWatch({ channelId, budget }: { channelId: string; budget: Budget | null }) {
  const h = budget?.history?.find((x) => x.channelId === channelId);
  const closeTx = h?.closeTx ?? (budget?.channelId === channelId ? budget.closeTx : null);
  return closeTx ? (
    <div className="op-msg ok" role="status">
      <p>Close tx seen on chain.</p>
      <Hash value={closeTx} head={10} tail={6} href={h?.closeTxUrl ?? txUrl(closeTx)} />
    </div>
  ) : (
    <p className="closing" role="status">
      <span className="spinner" aria-hidden="true" /> Closing… the close tx arrives as a budget event.
    </p>
  );
}

interface RevokeResult {
  channelId: string;
  status: string;
  closeTo: string;
  closeTx: string | null;
  closeTxUrl: string | null;
  leftoverCkb: number | null;
  toOwnerCkb: number | null;
  shutdownMs: number | null;
  closeTxMs: number | null;
}

function revokeMsg(r: RevokeResult) {
  return {
    tone: "ok" as const,
    text: `Revoked: ${r.leftoverCkb != null ? `${ckb(r.leftoverCkb)} CKB leftover` : "channel closing"}${r.toOwnerCkb != null ? `, ${ckb(r.toOwnerCkb)} CKB to the owner` : ""}${r.closeTxMs != null ? ` · close tx in ${ms(r.closeTxMs)}` : r.closeTx ? "" : " · closing"}.`,
    hash: r.closeTx,
    href: r.closeTxUrl,
  };
}

function OpMessage({ msg }: { msg: { tone: "ok" | "bad"; text: string; hash?: string | null; href?: string | null } }) {
  return (
    <div className={`op-msg ${msg.tone}`} role={msg.tone === "bad" ? "alert" : "status"}>
      <p>{msg.text}</p>
      {msg.hash && <Hash value={msg.hash} head={10} tail={6} href={msg.href ?? txUrl(msg.hash)} />}
    </div>
  );
}

/* ---------- Fund from your wallet (browser-held owner key) ---------- */

interface Prepared {
  channelId: string;
  amountCkb: number;
  ownerAddress: string;
  expiresAt: string;
  expiresInS: number;
  txHash: string;
  unsignedTxCcc: unknown;
  prepareMs: number;
  budgetMinutes?: number;
  budgetNote?: string;
}

interface Submitted {
  fundingTx: string;
  fundingTxUrl: string | null;
  submitMs: number;
  openedAt?: string;
  expiresAt?: string;
  budgetMinutes?: number;
  note?: string;
}

type StepState = "todo" | "doing" | "done" | "error";

const FLOW_KEY = "xorv.walletFlow";
/** the channel this browser funded; survives a reload so the stepper can be redrawn from GET /api/budget/:channelId */
const CHANNEL_KEY = "xorv.walletChannel";
interface Flow {
  prep: Prepared | null;
  submitted: Submitted | null;
  readyAt: string | null;
  revoke: { channelId: string; result: RevokeResult | null; at: string } | null;
}
const emptyFlow: Flow = { prep: null, submitted: null, readyAt: null, revoke: null };
function loadFlow(): Flow {
  try {
    return { ...emptyFlow, ...(JSON.parse(sessionStorage.getItem(FLOW_KEY) ?? "null") ?? {}) };
  } catch {
    return emptyFlow;
  }
}

const JOB_PROMPT = "Get me the key facts from https://en.wikipedia.org/wiki/Lightning_Network, verified. Use the cheapest provider that passes.";

const REVOKE_REASON: Record<string, string> = {
  browser_revoke: "Revoked with your key",
  expired: "The 15-minute budget ran out: the server closed it to your key",
  owner_revoke: "The operator revoked it",
  handover: "A newer budget took over; it closed to your key",
  closed: "The channel closed",
};

const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.max(0, s % 60)).padStart(2, "0")}`;
const hhmm = (iso: string) => clock(iso).replace(/:\d\d UTC$/, " UTC");

export function WalletFunding({
  budget,
  probeAddress,
  payments,
  onChange,
  onAsk,
}: {
  budget: Budget | null;
  probeAddress: string | null;
  payments: PaymentEvent[];
  onChange: () => void;
  onAsk: (prompt: string) => void;
}) {
  const [available, setAvailable] = useState<"checking" | "yes" | "no">("checking");
  const [key, setKey] = useState<StoredKey | null>(null);
  const [keyLoaded, setKeyLoaded] = useState(false);
  const [balance, setBalance] = useState<number | null>(null);
  const [faucet, setFaucet] = useState<{ claimId: string | null; status: string | null } | null>(null);
  const [amount, setAmount] = useState("500");
  const [flow, setFlowState] = useState<Flow>(loadFlow);
  const [storedChannel, setStoredChannel] = useState<string | null>(() => localStorage.getItem(CHANNEL_KEY));
  const [facts, setFacts] = useState<BudgetFacts | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());

  const setFlow = (f: (x: Flow) => Flow) =>
    setFlowState((old) => {
      const next = f(old);
      sessionStorage.setItem(FLOW_KEY, JSON.stringify(next));
      return next;
    });
  const rememberChannel = (id: string | null) => {
    if (id) localStorage.setItem(CHANNEL_KEY, id);
    else localStorage.removeItem(CHANNEL_KEY);
    setStoredChannel(id);
  };
  const reset = () => {
    setFlow(() => emptyFlow);
    rememberChannel(null);
    setFacts(null);
  };

  // Is browser funding deployed? GET /api/balance for a known address answers 200 if so, 404 if not.
  useEffect(() => {
    if (!probeAddress || available !== "checking") return;
    getJson(`/api/balance?address=${encodeURIComponent(probeAddress)}`)
      .then(() => setAvailable("yes"))
      .catch((e) => setAvailable(e instanceof HttpError && e.status === 404 ? "no" : "yes"));
  }, [probeAddress, available]);

  useEffect(() => {
    if (available !== "yes") return;
    import("../lib/ownerKey")
      .then((m) => m.loadKey())
      .then((k) => setKey(k ?? null))
      .catch(() => setKey(null))
      .finally(() => setKeyLoaded(true));
  }, [available]);

  const need = Number(amount) + 62;
  const waitingForFaucet = !!faucet && (balance ?? 0) < need;
  useEffect(() => {
    if (!key) return;
    let stop = false;
    const tick = () =>
      getJson<{ onchainCkb: number }>(`/api/balance?address=${encodeURIComponent(key.address)}`)
        .then((r) => !stop && setBalance(r.onchainCkb))
        .catch(() => undefined);
    tick();
    const id = window.setInterval(tick, waitingForFaucet || flow.revoke ? 8000 : 30000);
    return () => {
      stop = true;
      window.clearInterval(id);
    };
  }, [key, waitingForFaucet, flow.revoke]);

  const mine = !!key && !!budget && budget.ownerKind === "browser" && budget.closeTo === key.address;
  // the channel this browser funded: from this tab's flow, from localStorage after a reload, or the live budget if it is ours
  const myChannel = (flow.submitted ? flow.prep?.channelId : null) ?? storedChannel ?? (mine ? budget?.channelId ?? null : null);

  // per-budget facts (openedAt, readyAt, expiresAt, revoke, closeTx, jobsPaid); re-read on every budget change
  const closedForGood = !!facts?.closeTx && !!facts.closedAt;
  useEffect(() => {
    if (!myChannel || available !== "yes") return;
    let stop = false;
    const read = () =>
      getJson<BudgetFacts>(`/api/budget/${encodeURIComponent(myChannel)}`)
        .then((f) => !stop && setFacts(f))
        .catch((e) => {
          if (!stop && e instanceof HttpError && e.status === 404) {
            setFacts(null);
            if (!flow.prep) rememberChannel(null);
          }
        });
    read();
    const again = window.setTimeout(read, 4000); // /api/budget may trail the budget event by a beat (readyAt fills in ~5 s)
    const id = closedForGood ? 0 : window.setInterval(read, 15000);
    return () => {
      stop = true;
      window.clearTimeout(again);
      if (id) window.clearInterval(id);
    };
  }, [myChannel, available, budget?.status, budget?.channelId, budget?.closeTx, budget?.readyAt, budget?.restore?.state, closedForGood]);

  const live = !!budget && !!myChannel && budget.channelId === myChannel;
  const ready = (live && budget!.status === "active") || (!!facts?.isCurrent && facts.status === "active");
  const readyAt = facts?.readyAt ?? (live ? budget?.readyAt : null) ?? flow.readyAt;
  const expiresAt = facts?.expiresAt ?? (live ? budget?.expiresAt : null) ?? flow.submitted?.expiresAt ?? null;
  const fundingTx = flow.submitted?.fundingTx ?? facts?.fundingTx ?? (live ? budget?.fundingTx : null) ?? null;
  const fundingTxUrl = flow.submitted?.fundingTxUrl ?? facts?.fundingTxUrl ?? null;

  // remember when the channel became ready in this tab, as a fallback while readyAt is still null (~5 s)
  useEffect(() => {
    if (ready && !flow.readyAt) setFlow((f) => ({ ...f, readyAt: new Date().toISOString() }));
  }, [ready, flow.readyAt]);

  const revokedByFacts = !!facts && (!!facts.revokedAt || !!facts.closeTx || facts.status === "closing" || facts.status === "revoked");
  const revokedId = flow.revoke?.channelId ?? (revokedByFacts ? facts!.channelId : null) ?? (mine && (budget?.status === "closing" || budget?.status === "revoked") ? budget?.channelId ?? null : null);
  const closeTx =
    flow.revoke?.result?.closeTx ??
    facts?.closeTx ??
    (revokedId ? budget?.history?.find((h) => h.channelId === revokedId)?.closeTx ?? (budget?.channelId === revokedId ? budget?.closeTx : null) ?? null : null);
  const closeTxUrl = closeTx ? flow.revoke?.result?.closeTxUrl ?? facts?.closeTxUrl ?? budget?.history?.find((h) => h.closeTx === closeTx)?.closeTxUrl ?? txUrl(closeTx) : null;
  const revokeReason = facts?.revokeReason ?? (flow.revoke ? "browser_revoke" : null);

  // tick once a second while a deadline is on screen
  const ticking = (!!flow.prep && !flow.submitted) || (!!expiresAt && !revokedId);
  useEffect(() => {
    if (!ticking) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [ticking]);

  async function step(label: string, fn: () => Promise<void>) {
    setBusy(label);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(null);
    }
  }

  if (available !== "yes") {
    return (
      <section className="panel side-panel" aria-labelledby="wallet-title">
        <div className="panel-head">
          <h2 className="panel-title" id="wallet-title">
            Fund from your wallet
          </h2>
          <span className="badge">{available === "checking" ? "checking" : "Coming online"}</span>
        </div>
        <div className="panel-body">
          <p className="muted">
            {available === "checking"
              ? "Checking whether the API offers browser funding…"
              : "Coming online: the API does not offer browser funding yet. Nothing here is simulated, so this stays empty until it does."}
          </p>
        </div>
      </section>
    );
  }

  const minutes = flow.prep?.budgetMinutes ?? flow.submitted?.budgetMinutes ?? budget?.browserBudgetMinutes ?? 15;
  const prep = flow.prep;
  const submitted = !!fundingTx && !!myChannel;
  const signExpiresIn = prep && !flow.submitted ? Math.max(0, Math.round((Date.parse(prep.expiresAt) - now) / 1000)) : 0;
  const expiresIn = expiresAt ? Math.max(0, Math.round((Date.parse(expiresAt) - now) / 1000)) : null;

  // "Ava pays a job from it": the server's per-budget count first, then this tab's live feed
  const jp = facts?.jobsPaid && facts.jobsPaid.count > 0 ? facts.jobsPaid : null;
  const sinceReady = readyAt ?? flow.readyAt;
  const livePaid = sinceReady
    ? payments.find((p) => p.from === "ava" && (p.kind === "held" || p.kind === "settled" || p.kind === "paid" || p.kind === "keysend") && Date.parse(p.at) > Date.parse(sinceReady))
    : null;
  const paid = jp
    ? { kind: jp.lastKind ?? "settled", hash: jp.lastPaymentHash, count: jp.count, totalCkb: jp.totalCkb, to: null as string | null, latencyMs: null as number | null, jobId: payments.find((p) => p.paymentHash === jp.lastPaymentHash && p.jobId)?.jobId ?? null }
    : livePaid
      ? { kind: livePaid.kind, hash: livePaid.paymentHash, count: 1, totalCkb: livePaid.amountCkb, to: livePaid.to, latencyMs: livePaid.latencyMs, jobId: livePaid.jobId ?? null }
      : null;
  const kindLabel = (k: string) => (k === "settled" ? "Settled" : k === "held" ? "Held" : k === "keysend" ? "Keysend" : "Paid");

  const expiryLine =
    expiresAt && !revokedId ? (
      <span className="wallet-expiry">
        Returns to your key at <span className="mono">{hhmm(expiresAt)}</span>
        {expiresIn != null && <span className="mono num"> · {expiresIn > 0 ? `in ${mmss(expiresIn)}` : "now"}</span>}
      </span>
    ) : null;

  const steps: { title: string; state: StepState; body: ReactNode }[] = [
    {
      title: "Make a key in this browser",
      state: key ? "done" : busy === "key" ? "doing" : "todo",
      body: key ? (
        <div className="wstep-detail">
          <Hash value={key.address} head={12} tail={6} href={addressUrl(key.address)} />
          <span className="muted">Kept in IndexedDB on this device. Never sent anywhere.</span>
        </div>
      ) : (
        <button
          className="btn btn-ghost btn-sm"
          type="button"
          disabled={!keyLoaded || !!busy}
          onClick={() =>
            void step("key", async () => {
              const m = await import("../lib/ownerKey");
              setKey(await m.createKey());
            })
          }
        >
          {busy === "key" ? "Making a key…" : "Make a key"}
        </button>
      ),
    },
    {
      title: "Get testnet CKB",
      state: !key ? "todo" : (balance ?? 0) >= need || submitted ? "done" : faucet ? "doing" : "todo",
      body: key ? (
        <div className="wstep-detail">
          <span>
            Balance <span className="num money">{balance != null ? ckb(balance, 2) : "…"} CKB</span>
            {!submitted && <span className="muted"> · needs {ckb(need, 0)}</span>}
          </span>
          {waitingForFaucet && (
            <span className="muted">
              Faucet claim {faucet?.claimId ? `#${faucet.claimId} ` : ""}
              {faucet?.status ?? "sent"}. Testnet CKB usually lands in 1–3 minutes.
            </span>
          )}
          {(balance ?? 0) < need && !submitted && (
            <button
              className="btn btn-ghost btn-sm"
              type="button"
              disabled={!!busy || waitingForFaucet}
              onClick={() =>
                void step("faucet", async () => {
                  const r = await postJson<{ claimId: string | null; status: string | null }>("/api/faucet", { address: key.address });
                  setFaucet({ claimId: r.claimId, status: r.status });
                })
              }
            >
              {busy === "faucet" ? "Asking the faucet…" : waitingForFaucet ? "Waiting for the faucet…" : "Claim 10,000 testnet CKB"}
            </button>
          )}
        </div>
      ) : null,
    },
    {
      title: "Ava's node prepares the funding tx",
      state: prep || submitted ? "done" : busy === "prepare" ? "doing" : "todo",
      body:
        key && (balance ?? 0) >= need && !prep && !submitted ? (
          <div className="wstep-detail">
            <span className="muted">
              A visitor's budget lasts {minutes} minutes. Then the server closes it and the rest returns to this key; revoke sooner any time.
            </span>
            <form
              className="owner-row"
              onSubmit={(e) => {
                e.preventDefault();
                void step("prepare", async () => {
                  const r = await postJson<Prepared>("/api/budget/external/prepare", { ownerLock: key.lock, amountCkb: Number(amount) });
                  setFlow(() => ({ ...emptyFlow, prep: r }));
                });
              }}
            >
              <label className="field">
                Amount (CKB)
                <input className="input num" type="number" min={500} max={1000} step={10} value={amount} onChange={(e) => setAmount(e.target.value)} />
              </label>
              <button className="btn btn-ghost btn-sm owner-inline-btn" type="submit" disabled={!!busy || budget?.status === "opening" || !!budget?.pendingExternal}>
                {busy === "prepare" ? "Preparing…" : "Prepare"}
              </button>
            </form>
          </div>
        ) : prep && !flow.submitted ? (
          <div className="wstep-detail">
            <span>
              Channel <span className="mono">{short(prep.channelId, 8, 6)}</span> · {ckb(prep.amountCkb, 0)} CKB · built in {ms(prep.prepareMs)}
            </span>
            <span>
              Tx <Hash value={prep.txHash} head={10} tail={6} />
            </span>
            <span className="wallet-note">{prep.budgetNote ?? `This budget lasts ${minutes} minutes after you sign; then the rest returns to this key.`}</span>
            <span className="muted">{signExpiresIn > 0 ? `Sign within ${signExpiresIn} s (fnn drops unsigned funding at 300 s).` : "Expired. Prepare again."}</span>
            {signExpiresIn === 0 && (
              <button className="link-btn" type="button" onClick={reset}>
                Start over
              </button>
            )}
          </div>
        ) : submitted ? (
          <div className="wstep-detail">
            <span>
              Channel <span className="mono">{short(myChannel, 8, 6)}</span>
              {(prep?.amountCkb ?? facts?.fundingAmountCkb) != null && <> · {ckb(prep?.amountCkb ?? facts?.fundingAmountCkb ?? null, 0)} CKB</>}
              {prep && <> · built in {ms(prep.prepareMs)}</>}
            </span>
          </div>
        ) : null,
    },
    {
      title: "Sign here, submit",
      state: submitted ? "done" : busy === "sign" ? "doing" : "todo",
      body:
        prep && !flow.submitted && !submitted ? (
          <button
            className="btn btn-primary btn-sm"
            type="button"
            disabled={!!busy || signExpiresIn === 0}
            onClick={() =>
              void step("sign", async () => {
                const m = await import("../lib/ownerKey");
                const signed = await m.signFunding(key!, prep.unsignedTxCcc, prep.txHash);
                const r = await postJson<Submitted>("/api/budget/external/submit", {
                  channelId: prep.channelId,
                  signedTx: { witnesses: signed.witnesses },
                });
                rememberChannel(prep.channelId);
                setFlow((f) => ({ ...f, submitted: r }));
                onChange();
              })
            }
          >
            {busy === "sign" ? "Signing…" : "Sign and submit"}
          </button>
        ) : submitted ? (
          <div className="wstep-detail">
            <span>
              Funding tx <Hash value={fundingTx!} head={10} tail={6} href={fundingTxUrl ?? txUrl(fundingTx!)} />
            </span>
            {flow.submitted ? (
              <span className="muted">Submitted in {ms(flow.submitted.submitMs)}. Same hash as prepared: only the witness changed.</span>
            ) : facts?.openedAt ? (
              <span className="muted">Submitted {clock(facts.openedAt)}.</span>
            ) : null}
          </div>
        ) : null,
    },
    {
      title: "Channel ready: Ava's new budget",
      state: ready || readyAt || revokedId ? "done" : submitted ? "doing" : "todo",
      body: ready ? (
        <div className="wstep-detail">
          <span>
            Ava spends from your channel:{" "}
            <span className="money num">{ckb((live ? budget?.spendableCkb : facts?.spendableCkb) ?? null, 2)} CKB</span> spendable
            {readyAt && <span className="muted"> · ready {clock(readyAt)}</span>}
          </span>
          {expiryLine}
        </div>
      ) : readyAt ? (
        <div className="wstep-detail">
          <span className="muted">Ready {clock(readyAt)}.</span>
        </div>
      ) : submitted && !revokedId ? (
        <div className="wstep-detail">
          <span className="muted">Waiting for ChannelReady on bottle (about 60 s). A budget event switches Ava over.</span>
          {expiryLine}
        </div>
      ) : null,
    },
    {
      title: "Ava pays a job from it",
      state: paid ? "done" : "todo",
      body: paid ? (
        <div className="wstep-detail">
          <span>
            {paid.count > 1 ? `${paid.count} payments · ` : ""}
            {kindLabel(paid.kind)} <span className="money num">{ckb(paid.totalCkb)} CKB</span>
            {paid.to ? ` to ${agentName(paid.to)}` : ""}
            {paid.latencyMs != null ? ` in ${ms(paid.latencyMs)}` : ""}
          </span>
          {paid.hash && (
            <span>
              {paid.jobId ? (
                <Link to={`/jobs/${paid.jobId}`} className="hash-link mono">
                  {short(paid.hash, 8, 4)}
                </Link>
              ) : (
                <Hash value={paid.hash} head={8} tail={4} />
              )}
            </span>
          )}
        </div>
      ) : ready ? (
        <button className="btn btn-ghost btn-sm" type="button" onClick={() => onAsk(JOB_PROMPT)}>
          Ask Ava for a verified job
        </button>
      ) : revokedId ? (
        <div className="wstep-detail">
          <span className="muted">No payments from this budget.</span>
        </div>
      ) : null,
    },
    {
      title: "Revoke back to this key",
      state: closeTx ? "done" : revokedId ? "doing" : "todo",
      body: revokedId ? (
        <div className="wstep-detail">
          {revokeReason && (
            <span>
              {REVOKE_REASON[revokeReason] ?? revokeReason}
              {facts?.revokedAt ? <span className="muted"> · {clock(facts.revokedAt)}</span> : null}
            </span>
          )}
          {flow.revoke?.result?.leftoverCkb != null && (
            <span>
              Leftover <span className="money num">{ckb(flow.revoke.result.leftoverCkb)} CKB</span>
              {flow.revoke.result.toOwnerCkb != null && <span className="muted"> · {ckb(flow.revoke.result.toOwnerCkb)} CKB to this key with the reserve</span>}
            </span>
          )}
          {closeTx ? (
            <span>
              Close tx <Hash value={closeTx} head={10} tail={6} href={closeTxUrl} />
              {facts?.closedAt && <span className="muted"> · closed {clock(facts.closedAt)}</span>}
            </span>
          ) : (
            <span className="closing">
              <span className="spinner" aria-hidden="true" /> Closing… the hub is co-signing; the close tx arrives as a budget event.
            </span>
          )}
        </div>
      ) : ready ? (
        <div className="wstep-detail">
          <button
            className="btn btn-danger btn-sm"
            type="button"
            disabled={!!busy}
            onClick={() =>
              void step("revoke", async () => {
                const m = await import("../lib/ownerKey");
                const channelId = myChannel!;
                const proof = await m.revokeProof(key!, channelId);
                // show "Closing…" while the server stops Ava's token and asks the hub to co-sign
                setFlow((f) => ({ ...f, revoke: { channelId, result: null, at: new Date().toISOString() } }));
                try {
                  const r = await postJson<RevokeResult>("/api/budget/revoke", { channelId, proof });
                  setFlow((f) => ({ ...f, revoke: { channelId, result: r, at: f.revoke?.at ?? new Date().toISOString() } }));
                } catch (e) {
                  setFlow((f) => ({ ...f, revoke: null }));
                  throw e;
                } finally {
                  onChange();
                }
              })
            }
          >
            {busy === "revoke" ? "Signing the revoke…" : "Revoke with my key"}
          </button>
          {expiresAt && <span className="muted">Or wait: it returns by itself at {hhmm(expiresAt)}.</span>}
        </div>
      ) : null,
    },
  ];

  return (
    <section className="panel side-panel" aria-labelledby="wallet-title">
      <div className="panel-head">
        <h2 className="panel-title" id="wallet-title">
          Fund from your wallet
        </h2>
        {expiresIn != null && !revokedId && submitted ? (
          <span className="badge tone-held mono" title={`Returns to your key at ${clock(expiresAt)}`}>
            {mmss(expiresIn)} left
          </span>
        ) : (
          <span className="badge tone-money">testnet</span>
        )}
      </div>
      <div className="panel-body">
        <p className="muted wallet-lede">
          Fund Ava's budget from a key that exists only in this browser for {minutes} minutes. Revoke with a signature; the rest comes back to this key's address.
        </p>
        {budget?.pendingExternal && !prep && !submitted && (
          <p className="muted wallet-lede">Another owner is signing a funding tx right now; prepare opens again within 5 minutes.</p>
        )}
        <ol className="wsteps">
          {steps.map((s, i) => (
            <li key={s.title} className={`wstep st-${s.state}`}>
              <span className="wstep-n mono" aria-hidden="true">
                {s.state === "done" ? "✓" : i + 1}
              </span>
              <div className="wstep-main">
                <p className="wstep-title">
                  {s.title}
                  {s.state === "doing" && <span className="spinner wstep-spin" aria-label="in progress" />}
                </p>
                {s.body}
              </div>
            </li>
          ))}
        </ol>
        {(closeTx || (prep && !flow.submitted && signExpiresIn === 0)) && (
          <button className="link-btn" type="button" onClick={reset}>
            Fund another budget
          </button>
        )}
        {error && <OpMessage msg={{ tone: "bad", text: error }} />}
      </div>
    </section>
  );
}
