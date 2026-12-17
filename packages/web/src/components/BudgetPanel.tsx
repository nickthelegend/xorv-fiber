import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { getJson, HttpError, postJson } from "../api/client";
import type { Budget, PaymentEvent, State } from "../api/types";
import { addressUrl, OWNER_TOKEN_KEY, txUrl } from "../config";
import { agentName, ckb, ms, short, timeUntil } from "../lib/format";
import type { StoredKey } from "../lib/ownerKey";
import { Dot, Hash, StateBox } from "./ui";

const errText = (e: unknown) =>
  e instanceof HttpError ? `${e.message}${e.code ? ` (${e.code})` : ""}${e.retryAfterS ? ` · retry in ${e.retryAfterS} s` : ""}` : e instanceof Error ? e.message : String(e);

const STATUS_TONE: Record<string, string> = { active: "ok", opening: "held", closing: "held", revoked: "refund", none: "neutral" };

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
        <span className={`badge tone-${STATUS_TONE[budget.status] ?? "neutral"}`}>{budget.status}</span>
      </div>
      <div className="panel-body budget-body">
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
}

type StepState = "todo" | "doing" | "done" | "error";

const FLOW_KEY = "xorv.walletFlow";
interface Flow {
  prep: Prepared | null;
  submitted: { fundingTx: string; fundingTxUrl: string | null; submitMs: number } | null;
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
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());

  const setFlow = (f: (x: Flow) => Flow) =>
    setFlowState((old) => {
      const next = f(old);
      sessionStorage.setItem(FLOW_KEY, JSON.stringify(next));
      return next;
    });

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

  useEffect(() => {
    if (!flow.prep || flow.submitted) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [flow.prep, flow.submitted]);

  const mine = !!key && !!budget && budget.ownerKind === "browser" && budget.closeTo === key.address;
  const myChannel = flow.prep?.channelId ?? (mine ? budget?.channelId ?? null : null);
  const ready = !!budget && !!myChannel && budget.channelId === myChannel && budget.status === "active";

  // remember when the channel became ready, so "Ava paid a job from it" can be checked
  useEffect(() => {
    if (ready && !flow.readyAt) setFlow((f) => ({ ...f, readyAt: new Date().toISOString() }));
  }, [ready, flow.readyAt]);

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

  const prep = flow.prep;
  const submitted = flow.submitted;
  const expiresIn = prep ? Math.max(0, Math.round((Date.parse(prep.expiresAt) - now) / 1000)) : 0;
  const paidJob = flow.readyAt
    ? payments.find((p) => p.from === "ava" && (p.kind === "held" || p.kind === "settled" || p.kind === "paid" || p.kind === "keysend") && Date.parse(p.at) > Date.parse(flow.readyAt!))
    : null;
  const revokedId = flow.revoke?.channelId ?? (mine && (budget?.status === "closing" || budget?.status === "revoked") ? budget?.channelId ?? null : null);
  const closeTx =
    flow.revoke?.result?.closeTx ??
    (revokedId ? budget?.history?.find((h) => h.channelId === revokedId)?.closeTx ?? (budget?.channelId === revokedId ? budget?.closeTx : null) ?? null : null);
  const closeTxUrl = closeTx ? flow.revoke?.result?.closeTxUrl ?? budget?.history?.find((h) => h.closeTx === closeTx)?.closeTxUrl ?? txUrl(closeTx) : null;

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
      state: !key ? "todo" : (balance ?? 0) >= need || submitted || mine ? "done" : faucet ? "doing" : "todo",
      body: key ? (
        <div className="wstep-detail">
          <span>
            Balance <span className="num money">{balance != null ? ckb(balance, 2) : "…"} CKB</span>
            {!submitted && !mine && <span className="muted"> · needs {ckb(need, 0)}</span>}
          </span>
          {waitingForFaucet && (
            <span className="muted">
              Faucet claim {faucet?.claimId ? `#${faucet.claimId} ` : ""}
              {faucet?.status ?? "sent"}. Testnet CKB usually lands in 1–3 minutes.
            </span>
          )}
          {(balance ?? 0) < need && !submitted && !mine && (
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
      state: prep || mine ? "done" : busy === "prepare" ? "doing" : "todo",
      body:
        key && (balance ?? 0) >= need && !prep && !mine ? (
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
        ) : prep ? (
          <div className="wstep-detail">
            <span>
              Channel <span className="mono">{short(prep.channelId, 8, 6)}</span> · {ckb(prep.amountCkb, 0)} CKB · built in {ms(prep.prepareMs)}
            </span>
            <span>
              Tx <Hash value={prep.txHash} head={10} tail={6} />
            </span>
            {!submitted && <span className="muted">{expiresIn > 0 ? `Sign within ${expiresIn} s (fnn drops unsigned funding at 300 s).` : "Expired. Prepare again."}</span>}
            {!submitted && expiresIn === 0 && (
              <button className="link-btn" type="button" onClick={() => setFlow(() => emptyFlow)}>
                Start over
              </button>
            )}
          </div>
        ) : null,
    },
    {
      title: "Sign here, submit",
      state: submitted || mine ? "done" : busy === "sign" ? "doing" : "todo",
      body:
        prep && !submitted ? (
          <button
            className="btn btn-primary btn-sm"
            type="button"
            disabled={!!busy || expiresIn === 0}
            onClick={() =>
              void step("sign", async () => {
                const m = await import("../lib/ownerKey");
                const signed = await m.signFunding(key!, prep.unsignedTxCcc, prep.txHash);
                const r = await postJson<{ fundingTx: string; fundingTxUrl: string | null; submitMs: number }>("/api/budget/external/submit", {
                  channelId: prep.channelId,
                  signedTx: { witnesses: signed.witnesses },
                });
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
              Funding tx <Hash value={submitted.fundingTx} head={10} tail={6} href={submitted.fundingTxUrl ?? txUrl(submitted.fundingTx)} />
            </span>
            <span className="muted">Submitted in {ms(submitted.submitMs)}. Same hash as prepared: only the witness changed.</span>
          </div>
        ) : mine && budget?.fundingTx ? (
          <div className="wstep-detail">
            <span>
              Funding tx <Hash value={budget.fundingTx} head={10} tail={6} href={budget.fundingTxUrl ?? txUrl(budget.fundingTx)} />
            </span>
          </div>
        ) : null,
    },
    {
      title: "Channel ready: Ava's new budget",
      state: ready || revokedId ? "done" : submitted ? "doing" : "todo",
      body: ready ? (
        <div className="wstep-detail">
          <span>
            Ava spends from your channel: <span className="money num">{ckb(budget?.spendableCkb ?? null, 2)} CKB</span> spendable.
          </span>
        </div>
      ) : submitted && !revokedId ? (
        <div className="wstep-detail">
          <span className="muted">Waiting for ChannelReady on bottle (about 60 s). A budget event switches Ava over.</span>
        </div>
      ) : null,
    },
    {
      title: "Ava pays a job from it",
      state: paidJob ? "done" : "todo",
      body: paidJob ? (
        <div className="wstep-detail">
          <span>
            {paidJob.kind === "settled" ? "Settled" : paidJob.kind === "held" ? "Held" : "Paid"} <span className="money num">{ckb(paidJob.amountCkb)} CKB</span> to {agentName(paidJob.to)} in {ms(paidJob.latencyMs)}
          </span>
          <span>
            {paidJob.jobId ? (
              <Link to={`/jobs/${paidJob.jobId}`} className="hash-link mono">
                {short(paidJob.paymentHash, 8, 4)}
              </Link>
            ) : (
              <span className="mono">{short(paidJob.paymentHash, 8, 4)}</span>
            )}
          </span>
        </div>
      ) : ready ? (
        <button className="btn btn-ghost btn-sm" type="button" onClick={() => onAsk(JOB_PROMPT)}>
          Ask Ava for a verified job
        </button>
      ) : null,
    },
    {
      title: "Revoke back to this key",
      state: closeTx ? "done" : revokedId ? "doing" : "todo",
      body: revokedId ? (
        <div className="wstep-detail">
          {flow.revoke?.result?.leftoverCkb != null && (
            <span>
              Leftover <span className="money num">{ckb(flow.revoke.result.leftoverCkb)} CKB</span>
              {flow.revoke.result.toOwnerCkb != null && <span className="muted"> · {ckb(flow.revoke.result.toOwnerCkb)} CKB to this key with the reserve</span>}
            </span>
          )}
          {closeTx ? (
            <span>
              Close tx <Hash value={closeTx} head={10} tail={6} href={closeTxUrl} />
            </span>
          ) : (
            <span className="closing">
              <span className="spinner" aria-hidden="true" /> Closing… the hub is co-signing; the close tx arrives as a budget event.
            </span>
          )}
        </div>
      ) : ready ? (
        <button
          className="btn btn-danger btn-sm"
          type="button"
          disabled={!!busy}
          onClick={() =>
            void step("revoke", async () => {
              const m = await import("../lib/ownerKey");
              const channelId = budget!.channelId!;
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
      ) : null,
    },
  ];

  return (
    <section className="panel side-panel" aria-labelledby="wallet-title">
      <div className="panel-head">
        <h2 className="panel-title" id="wallet-title">
          Fund from your wallet
        </h2>
        <span className="badge tone-money">testnet</span>
      </div>
      <div className="panel-body">
        <p className="muted wallet-lede">Fund Ava's budget from a key that exists only in this browser. Revoke with a signature; the rest comes back to this key's address.</p>
        {budget?.pendingExternal && !prep && (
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
        {(closeTx || (flow.prep && !flow.submitted && expiresIn === 0)) && (
          <button className="link-btn" type="button" onClick={() => setFlow(() => emptyFlow)}>
            Fund another budget
          </button>
        )}
        {error && <OpMessage msg={{ tone: "bad", text: error }} />}
      </div>
    </section>
  );
}
