import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { HttpError, postSse } from "../api/client";
import type { CreditsState, Job, PaymentEvent, State } from "../api/types";
import { BudgetCard, OwnerControls, WalletFunding, RestoreNote, isRestoring } from "../components/BudgetPanel";
import { Markdown } from "../components/chat/Markdown";
import { ToolCard, type ToolPart } from "../components/chat/ToolCard";
import { Wordmark } from "../components/Mark";
import { LedgerItem, PaymentLine } from "../components/PaymentRow";
import { NetworkPill } from "../components/SiteNav";
import { Switchboard } from "../components/Switchboard";
import { GiftsFromMaya, KaiCreditsCard, KaiJobs, PassItOnPanel, PersonaSwitch, RequestsSent } from "../components/PassItOn";
import { JobBadge, StateBox } from "../components/ui";
import { PERSONAS, PRODUCT_NAME, SESSION_KEY, type Persona } from "../config";
import { pushPayment, useLive } from "../hooks/live";
import { useJson } from "../hooks/useJson";
import { useNow } from "../hooks/useReducedMotion";
import { agentName, ckb, timeAgo } from "../lib/format";

type Part =
  | { kind: "text"; text: string }
  | ToolPart
  | { kind: "payment"; p: PaymentEvent }
  | { kind: "error"; error: string; code?: string };

type Item =
  | { type: "user"; id: string; text: string; at: string }
  | { type: "ava"; id: string; parts: Part[]; done: boolean; usage?: { inputTokens: number; outputTokens: number } | null };

const TRANSCRIPT_KEY = "xorv.chatTranscript";

type Prompt = { kicker: string; label: string; text: string };

const PROMPTS: Prompt[] = [
  {
    kicker: "Hold invoice",
    label: "Key facts from a page, verified",
    text: "Get me the key facts from https://en.wikipedia.org/wiki/Lightning_Network, verified. Use the cheapest provider that passes.",
  },
  {
    kicker: "Atomic key",
    label: "Buy Lexi's finished report",
    text: "Buy Lexi's report on payment channels in Spanish and tell me what it says.",
  },
  {
    kicker: "Per-update invoice",
    label: "Watch a page, pay per update",
    text: "Watch https://en.wikipedia.org/wiki/Lightning_Network for 2 updates, every 20 seconds, then stop and tell me what it cost.",
  },
  {
    kicker: "Budget",
    label: "What can you buy for me?",
    text: "What can you buy for me, and what is my budget?",
  },
  {
    kicker: "Pass it on",
    label: "Give Ben 40 CKB",
    text: "Give Ben 40 CKB of credits.",
  },
  {
    kicker: "Pass it on",
    label: "Hand my page watch to Ben",
    text: "Watch https://github.com/nervosnetwork/fiber/releases every 30 seconds for 6 updates, then give the watch to Ben. I'll keep paying.",
  },
];

const KAI_PROMPTS: Prompt[] = [
  {
    kicker: "Hold invoice",
    label: "Fiber docs in Hindi, verified",
    text: "Translate the key facts from https://en.wikipedia.org/wiki/Lightning_Network into Hindi. Use the cheapest providers that pass.",
  },
  {
    kicker: "Ask a friend",
    label: "Ask Maya for 40 CKB",
    text: "Ask Maya for 40 CKB.",
  },
  {
    kicker: "Credits",
    label: "How much can you spend?",
    text: "How many credits do you have, and who gave them?",
  },
  {
    kicker: "Passed on",
    label: "Take over Maya's watch",
    text: "I'll take it from here: pay for the page watch Maya passed on to me.",
  },
];

const uid = () => Math.random().toString(36).slice(2, 10);

function loadTranscript(key: string): Item[] {
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return [];
    const items = JSON.parse(raw) as Item[];
    // a reload mid-stream leaves a turn open; close it honestly
    return items.map((it) => (it.type === "ava" && !it.done ? { ...it, done: true, parts: [...it.parts, { kind: "error", error: "The page reloaded before this turn finished." }] } : it));
  } catch {
    return [];
  }
}

/** /app is Maya's screen (Ava); /app?as=ben is Ben's (Kai). Each keeps its own chat in this tab. */
export default function AppPage() {
  const [params] = useSearchParams();
  const persona: Persona = params.get("as") === "ben" ? "ben" : "maya";
  return <AppView key={persona} persona={persona} />;
}

/** The newer of the pushed credits snapshot and the polled one. */
function newest(a: CreditsState | null, b: CreditsState | null): CreditsState | null {
  if (!a) return b;
  if (!b) return a;
  return Date.parse(a.updatedAt) >= Date.parse(b.updatedAt) ? a : b;
}

function AppView({ persona }: { persona: Persona }) {
  const P = PERSONAS[persona];
  const agent = P.agent;
  const isBen = persona === "ben";
  const BUYER_NAME = P.agentName;
  const transcriptKey = isBen ? `${TRANSCRIPT_KEY}.ben` : TRANSCRIPT_KEY;
  const sessionKey = isBen ? `${SESSION_KEY}.ben` : SESSION_KEY;
  const state = useJson<State>("/api/state", 15000);
  const jobs = useJson<{ jobs: Job[] }>(`/api/jobs?limit=12&buyer=${agent}`, 30000);
  const creditsPoll = useJson<CreditsState>("/api/credits", 20000);
  const live = useLive();
  const now = useNow(10000);
  const [items, setItems] = useState<Item[]>(() => loadTranscript(transcriptKey));
  const [sessionId, setSessionId] = useState<string | null>(() => sessionStorage.getItem(sessionKey));
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [view, setView] = useState<"chat" | "live">("chat");
  const abortRef = useRef<AbortController | null>(null);
  const threadRef = useRef<HTMLDivElement | null>(null);
  const stick = useRef(true);
  const taRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    sessionStorage.setItem(transcriptKey, JSON.stringify(items.slice(-60)));
  }, [items, transcriptKey]);

  // keep the switchboard, budget and job list in step with the live feed
  const refreshState = state.refresh;
  const refreshJobs = jobs.refresh;
  const refreshCredits = creditsPoll.refresh;
  useEffect(() => {
    if (!live.budget) return;
    refreshState();
    // /api/state is cached up to 3 s: read it again so a close tx in this event isn't missed
    const t = window.setTimeout(refreshState, 4000);
    return () => window.clearTimeout(t);
  }, [live.budget, refreshState]);
  useEffect(() => {
    if (!live.lastPulse) return;
    const t = window.setTimeout(() => {
      refreshState();
      refreshJobs();
      refreshCredits();
    }, 1200);
    return () => window.clearTimeout(t);
  }, [live.lastPulse, refreshState, refreshJobs, refreshCredits]);

  useEffect(() => {
    const el = threadRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [items]);

  const onScroll = () => {
    const el = threadRef.current;
    if (!el) return;
    stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
  };

  const patchAva = useCallback((id: string, fn: (it: Extract<Item, { type: "ava" }>) => Extract<Item, { type: "ava" }>) => {
    setItems((list) => list.map((it) => (it.type === "ava" && it.id === id ? fn(it) : it)));
  }, []);

  const send = useCallback(
    async (text: string) => {
      const message = text.trim();
      if (!message || streaming) return;
      const avaId = uid();
      setItems((l) => [...l, { type: "user", id: uid(), text: message, at: new Date().toISOString() }, { type: "ava", id: avaId, parts: [], done: false }]);
      setInput("");
      setStreaming(true);
      stick.current = true;
      const ctl = new AbortController();
      abortRef.current = ctl;
      try {
        await postSse(
          "/api/chat",
          sessionId ? { message, sessionId, agent } : { message, agent },
          ({ event, data }) => {
            const d = (data ?? {}) as Record<string, unknown>;
            switch (event) {
              case "session":
                if (typeof d.sessionId === "string") {
                  setSessionId(d.sessionId);
                  sessionStorage.setItem(sessionKey, d.sessionId);
                }
                break;
              case "text":
                patchAva(avaId, (it) => {
                  const parts = [...it.parts];
                  const last = parts[parts.length - 1];
                  if (last && last.kind === "text") parts[parts.length - 1] = { kind: "text", text: last.text + String(d.delta ?? "") };
                  else parts.push({ kind: "text", text: String(d.delta ?? "") });
                  return { ...it, parts };
                });
                break;
              case "tool_call":
                patchAva(avaId, (it) => ({
                  ...it,
                  parts: [...it.parts, { kind: "tool", id: String(d.id), name: String(d.name), input: (d.input as Record<string, unknown>) ?? {}, done: false }],
                }));
                break;
              case "tool_result":
                patchAva(avaId, (it) => ({
                  ...it,
                  parts: it.parts.map((p) =>
                    p.kind === "tool" && p.id === d.id
                      ? { ...p, done: true, ok: d.ok !== false, ms: (d.ms as number) ?? null, result: d.result, error: (d.error as string) ?? null }
                      : p,
                  ),
                }));
                break;
              case "payment":
                pushPayment(d as unknown as PaymentEvent);
                if ((d as unknown as PaymentEvent).kind !== "invoice")
                  patchAva(avaId, (it) => ({ ...it, parts: [...it.parts, { kind: "payment", p: d as unknown as PaymentEvent }] }));
                break;
              case "error":
                patchAva(avaId, (it) => ({ ...it, parts: [...it.parts, { kind: "error", error: String(d.error ?? "Something failed"), code: d.code as string | undefined }] }));
                break;
              case "done":
                patchAva(avaId, (it) => ({ ...it, done: true, usage: (d.usage as { inputTokens: number; outputTokens: number }) ?? null }));
                if (typeof d.sessionId === "string") {
                  setSessionId(d.sessionId);
                  sessionStorage.setItem(sessionKey, d.sessionId);
                }
                break;
            }
          },
          ctl.signal,
        );
      } catch (e) {
        const aborted = ctl.signal.aborted;
        const msg = aborted
          ? `Stopped. Anything ${BUYER_NAME} already paid for is on the ledger.`
          : e instanceof HttpError && e.status === 429
            ? `Rate limited: ${e.message}${e.retryAfterS ? ` Try again in ${e.retryAfterS} s.` : ""}`
            : e instanceof Error
              ? `Couldn't reach ${BUYER_NAME}: ${e.message}`
              : String(e);
        patchAva(avaId, (it) => ({ ...it, parts: [...it.parts, { kind: "error", error: msg }] }));
      } finally {
        patchAva(avaId, (it) => ({ ...it, done: true, parts: it.parts.map((p) => (p.kind === "tool" && !p.done ? { ...p, done: true, ok: false, error: "No result: the stream ended first." } : p)) }));
        setStreaming(false);
        abortRef.current = null;
        refreshState();
        refreshJobs();
        refreshCredits();
      }
    },
    [streaming, sessionId, patchAva, refreshState, refreshJobs, refreshCredits, agent, sessionKey, BUYER_NAME],
  );

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void send(input);
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send(input);
    }
  };
  useEffect(() => {
    const ta = taRef.current;
    if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = `${Math.min(ta.scrollHeight, 180)}px`;
  }, [input]);

  const newChat = () => {
    if (streaming) abortRef.current?.abort();
    setItems([]);
    setSessionId(null);
    sessionStorage.removeItem(sessionKey);
    sessionStorage.removeItem(transcriptKey);
    setView("chat");
    window.setTimeout(() => taRef.current?.focus(), 0);
  };

  const pulse = useMemo(() => live.lastPulse ?? live.payments.find((p) => p.kind !== "invoice") ?? null, [live.lastPulse, live.payments]);
  const budget = state.data?.budget ?? null;
  const ledger = live.payments.filter((p) => p.kind !== "invoice" && (!isBen || p.from === "kai" || p.to === "kai")).slice(0, 8);
  const recentJobs = jobs.data?.jobs ?? null;
  const credits = newest(live.credits, creditsPoll.data);
  const kaiCkb = credits?.kai?.spendableCkb ?? null;
  const ask = (t: string) => {
    setView("chat");
    void send(t);
  };

  return (
    <div className="app theme-stage">
      <aside className="rail" aria-label="Sessions and pages">
        <div className="rail-top">
          <Link to="/" className="brand-link" aria-label={`${PRODUCT_NAME} home`}>
            <Wordmark size={24} />
          </Link>
          <PersonaSwitch persona={persona} className="persona-rail" />
          <button type="button" className="btn btn-ghost btn-sm rail-new" onClick={newChat}>
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M8 3v10M3 8h10" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
            New chat
          </button>
        </div>
        <nav className="rail-group" aria-label="Pages">
          <p className="rail-head">Pages</p>
          <Link to="/" className="rail-link">
            Overview
          </Link>
          <Link to="/proof" className="rail-link">
            Proof and ledger
          </Link>
        </nav>
        <div className="rail-group rail-jobs">
          <p className="rail-head">Recent jobs</p>
          {!recentJobs ? (
            jobs.error ? (
              <p className="rail-empty">Jobs unavailable</p>
            ) : (
              <p className="rail-empty">Loading…</p>
            )
          ) : recentJobs.length === 0 ? (
            <p className="rail-empty">No jobs yet. Ask {BUYER_NAME} for one.</p>
          ) : (
            recentJobs.map((j) => {
              const lj = live.jobs[j.id] ?? j;
              return (
                <Link key={j.id} to={`/jobs/${j.id}`} className="rail-job">
                  <span className="rail-job-top">
                    <span>
                      {agentName(lj.provider)} · {ckb(lj.priceCkb)} CKB
                    </span>
                    <JobBadge status={lj.status} />
                  </span>
                  <span className="rail-job-sub mono">
                    {lj.service} · {timeAgo(lj.createdAt, now)}
                  </span>
                </Link>
              );
            })
          )}
        </div>
        <div className="rail-foot">
          <NetworkPill />
          <p className="muted rail-note">{state.data ? `${state.data.limits.chatPerIpPer10Min} messages per 10 min per visitor` : "Public demo, rate limited"}</p>
        </div>
      </aside>

      <header className="thread-head">
        <Link to="/" className="brand-link thread-brand" aria-label={`${PRODUCT_NAME} home`}>
          <Wordmark size={22} />
        </Link>
        <div className="thread-who">
          <span className={`ava-dot ${agent}`} aria-hidden="true">
            {P.letter}
          </span>
          <div>
            <p className="thread-name">{BUYER_NAME}</p>
            <p className="thread-sub mono">claude-haiku-5-5 · works for {P.owner}</p>
          </div>
        </div>
        <PersonaSwitch persona={persona} className="persona-head" />
        <div className="thread-head-right">
          {isBen && (
            <span className="head-chip" title="Kai's spendable channel balance, read from his node">
              <span className="money num">{kaiCkb != null ? ckb(kaiCkb, 2) : "—"}</span> CKB credits
            </span>
          )}
          {!isBen && budget && (
            <span className="head-chip" title="Ava's spendable channel balance">
              <span className="money num">{budget.spendableCkb != null ? ckb(budget.spendableCkb, 2) : "—"}</span> CKB{" "}
              {isRestoring(budget) && budget.status !== "active" ? "· restoring…" : budget.status === "active" ? "to spend" : budget.status}
            </span>
          )}
          <div className="view-tabs" role="tablist" aria-label="View">
            <button role="tab" type="button" aria-selected={view === "chat"} className="view-tab" onClick={() => setView("chat")}>
              Chat
            </button>
            <button role="tab" type="button" aria-selected={view === "live"} className="view-tab" onClick={() => setView("live")}>
              Live
            </button>
          </div>
          <button type="button" className="icon-btn thread-new" onClick={newChat} aria-label="New chat">
            <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M8 3v10M3 8h10" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
          </button>
        </div>
      </header>

      <main id="main" className={`thread-col view-${view}`}>

        <div className="thread" ref={threadRef} onScroll={onScroll}>
          <div className="thread-inner" aria-live="polite" aria-busy={streaming}>
            {items.length === 0 ? (
              <EmptyThread persona={persona} onPick={(t) => void send(t)} disabled={streaming} />
            ) : (
              items.map((it) =>
                it.type === "user" ? (
                  <div key={it.id} className="msg-user">
                    <p>{it.text}</p>
                  </div>
                ) : (
                  <AvaTurn key={it.id} item={it} name={BUYER_NAME} letter={P.letter} agent={agent} />
                ),
              )
            )}
          </div>
        </div>

        <form className="composer" onSubmit={onSubmit}>
          {!isBen && isRestoring(budget) && (budget?.status !== "active" || (budget?.spendableCkb ?? 0) <= 0) && (
            <p className="composer-note" role="status">
              <span className="spinner" aria-hidden="true" />
              <span>Restoring Ava's budget: she has 0 CKB to spend for about a minute. You can still ask; she can't pay anyone yet.</span>
            </p>
          )}
          <div className="composer-box">
            <label htmlFor="composer-input" className="sr-only">
              Message {BUYER_NAME}
            </label>
            <textarea
              id="composer-input"
              ref={taRef}
              rows={1}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={onKey}
              placeholder={`Ask ${BUYER_NAME} to hire an agent…`}
              maxLength={2000}
            />
            {streaming ? (
              <button type="button" className="send-btn stop" onClick={() => abortRef.current?.abort()} aria-label="Stop">
                <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
                  <rect x="3" y="3" width="8" height="8" rx="1.5" fill="currentColor" />
                </svg>
              </button>
            ) : (
              <button type="submit" className="send-btn" disabled={!input.trim()} aria-label="Send">
                <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
                  <path d="M8 13V3M3.5 7.5 8 3l4.5 4.5" stroke="currentColor" strokeWidth="1.8" fill="none" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
            )}
          </div>
          <p className="composer-hint">
            <kbd>Enter</kbd> to send · <kbd>Shift</kbd>+<kbd>Enter</kbd> new line · every payment is real CKB testnet
          </p>
        </form>
      </main>

      <aside className={`side view-${view}`} aria-label="Live switchboard, budget and ledger">
        <section className="panel side-panel board-panel" aria-labelledby="board-title">
          <div className="panel-head">
            <h2 className="panel-title" id="board-title">
              Switchboard
            </h2>
            <span className="stream-state mono">
              <span className={`dot ${live.connected === "open" ? "dot-ok is-live" : live.connected === "error" ? "dot-bad" : "dot-idle"}`} aria-hidden="true" />
              {live.connected === "open" ? "live" : live.connected === "error" ? "reconnecting" : "connecting"}
            </span>
          </div>
          <div className="board-wrap">
            {state.error && !state.data ? (
              <StateBox kind="error" title="Switchboard offline">
                {state.error}
              </StateBox>
            ) : (
              <Switchboard state={state.data} pulse={pulse} compact kaiCreditsCkb={kaiCkb} />
            )}
          </div>
          <div className="board-last">
            {pulse ? <PaymentLine p={pulse} /> : <p className="muted">{live.seeded ? "No payments yet." : "Loading payments…"}</p>}
            <RestoreNote budget={budget} compact />
          </div>
        </section>

        {isBen ? (
          <>
            <KaiCreditsCard credits={credits} error={creditsPoll.error} />
            <GiftsFromMaya credits={credits} />
            <RequestsSent credits={credits} />
            <KaiJobs jobs={recentJobs} live={live.jobs} now={now} />
          </>
        ) : (
          <>
            <PassItOnPanel credits={credits} error={creditsPoll.error} onSend={ask} busy={streaming} />
            <BudgetCard budget={budget} state={state.data} error={state.error} />
            <OwnerControls state={state.data} onChange={refreshState} />
            <WalletFunding budget={budget} probeAddress={state.data?.owner.address ?? null} payments={live.payments} onChange={refreshState} onAsk={ask} />
          </>
        )}

        <section className="panel side-panel" aria-labelledby="ledger-title">
          <div className="panel-head">
            <h2 className="panel-title" id="ledger-title">
              Ledger
            </h2>
            <Link to="/proof" className="panel-link">
              All payments
            </Link>
          </div>
          <div className="ledger">
            {ledger.length === 0 ? (
              <div className="panel-body">
                {live.seedError ? <StateBox kind="error" title="Ledger unavailable">{live.seedError}</StateBox> : live.seeded ? <StateBox kind="empty" title="No payments yet" /> : <StateBox kind="loading" title="Loading payments…" />}
              </div>
            ) : (
              ledger.map((p) => <LedgerItem key={p.id} p={p} now={now} />)
            )}
          </div>
        </section>
      </aside>
    </div>
  );
}

function EmptyThread({ persona, onPick, disabled }: { persona: Persona; onPick: (t: string) => void; disabled: boolean }) {
  const P = PERSONAS[persona];
  const ben = persona === "ben";
  return (
    <div className="empty-thread">
      <div className={`empty-orb ${P.agent}`} aria-hidden="true">
        <span>{P.letter}</span>
      </div>
      <h1>What should {P.agentName} get done?</h1>
      <p className="muted">
        {ben
          ? "Kai works for Ben. He pays from his own Fiber channel, and it only holds what someone sends him."
          : "She hires Scout, Lexi or Hazy and pays them over Fiber. Every job's money is held until a verifier passes the work."}
      </p>
      <div className="prompt-grid">
        {(ben ? KAI_PROMPTS : PROMPTS).map((p) => (
          <button key={p.label} type="button" className="prompt-card" onClick={() => onPick(p.text)} disabled={disabled}>
            <span className="kicker">{p.kicker}</span>
            <span className="prompt-label">{p.label}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

function AvaTurn({ item, name, letter, agent }: { item: Extract<Item, { type: "ava" }>; name: string; letter: string; agent: string }) {
  const BUYER_NAME = name;
  return (
    <div className="msg-ava">
      <span className={`msg-avatar ${agent}`} aria-hidden="true">
        {letter}
      </span>
      <div className="msg-body">
        {item.parts.length === 0 && !item.done && (
          <p className="thinking">
            <span className="spinner" aria-hidden="true" /> {BUYER_NAME} is thinking…
          </p>
        )}
        {item.parts.map((p, i) => {
          if (p.kind === "text") return p.text.trim() ? <div key={i} className="md"><Markdown text={p.text} /></div> : null;
          if (p.kind === "tool") return <ToolCard key={p.id} part={p} />;
          if (p.kind === "payment") return <PaymentLine key={`pay-${p.p.id}-${i}`} p={p.p} />;
          return (
            <div key={i} className="msg-error" role="alert">
              {p.error}
              {p.code ? <span className="mono muted"> · {p.code}</span> : null}
            </div>
          );
        })}
        {item.done && item.usage && (
          <p className="msg-usage mono">
            {item.usage.inputTokens.toLocaleString("en-US")} in · {item.usage.outputTokens.toLocaleString("en-US")} out tokens
          </p>
        )}
      </div>
    </div>
  );
}
