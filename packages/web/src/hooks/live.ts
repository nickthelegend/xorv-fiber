import { useEffect, useSyncExternalStore } from "react";
import { apiUrl, getJson } from "../api/client";
import type { Budget, CreditsState, Job, PaymentEvent, Subscription } from "../api/types";

/**
 * One shared EventSource on /api/events for the whole tab. Seeds the payment list from
 * GET /api/payments, then appends live `payment` events (deduplicated by id).
 */
export interface LiveState {
  connected: "connecting" | "open" | "error";
  payments: PaymentEvent[]; // newest first
  lastPulse: PaymentEvent | null; // the latest payment that arrived live (drives the pulse)
  budget: Budget | null;
  jobs: Record<string, Job>;
  /** latest "Pass it on" snapshot pushed by the server (credits, requests, gifts) */
  credits: CreditsState | null;
  subs: Record<string, Subscription>;
  seeded: boolean;
  seedError: string | null;
}

let state: LiveState = {
  connected: "connecting",
  payments: [],
  lastPulse: null,
  budget: null,
  jobs: {},
  credits: null,
  subs: {},
  seeded: false,
  seedError: null,
};
const listeners = new Set<() => void>();
let es: EventSource | null = null;
let users = 0;
let retry: number | undefined;

function set(patch: Partial<LiveState>) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}

function addPayments(list: PaymentEvent[], live: boolean) {
  const byId = new Map<number, PaymentEvent>();
  for (const p of state.payments) byId.set(p.id, p);
  let newest: PaymentEvent | null = null;
  for (const p of list) {
    if (!byId.has(p.id) && (!newest || p.id > newest.id)) newest = p;
    byId.set(p.id, p);
  }
  const payments = [...byId.values()].sort((a, b) => b.id - a.id).slice(0, 400);
  set({ payments, ...(live && newest && newest.kind !== "invoice" ? { lastPulse: newest } : {}) });
}

async function seed() {
  try {
    const r = await getJson<{ payments: PaymentEvent[] }>("/api/payments");
    addPayments(r.payments, false);
    set({ seeded: true, seedError: null });
  } catch (e) {
    set({ seeded: true, seedError: e instanceof Error ? e.message : String(e) });
  }
}

function open() {
  if (es) return;
  const since = state.payments[0]?.id;
  es = new EventSource(apiUrl(`/api/events${since ? `?since=${since}` : ""}`));
  set({ connected: "connecting" });
  es.addEventListener("open", () => set({ connected: "open" }));
  es.addEventListener("error", () => {
    set({ connected: "error" });
    // EventSource retries by itself; if the browser gave up (CLOSED), reopen after a pause.
    if (es && es.readyState === EventSource.CLOSED) {
      es = null;
      window.clearTimeout(retry);
      retry = window.setTimeout(() => users > 0 && open(), 5000);
    }
  });
  es.addEventListener("hello", () => set({ connected: "open" }));
  es.addEventListener("payment", (ev) => {
    try {
      addPayments([JSON.parse((ev as MessageEvent).data) as PaymentEvent], true);
    } catch {
      /* ignore malformed */
    }
  });
  es.addEventListener("budget", (ev) => {
    try {
      set({ budget: JSON.parse((ev as MessageEvent).data) as Budget });
    } catch {
      /* ignore */
    }
  });
  es.addEventListener("credits", (ev) => {
    try {
      set({ credits: JSON.parse((ev as MessageEvent).data) as CreditsState });
    } catch {
      /* ignore */
    }
  });
  es.addEventListener("subscription", (ev) => {
    try {
      const s = JSON.parse((ev as MessageEvent).data) as Subscription;
      set({ subs: { ...state.subs, [s.subscriptionId]: s } });
    } catch {
      /* ignore */
    }
  });
  es.addEventListener("job", (ev) => {
    try {
      const j = JSON.parse((ev as MessageEvent).data) as Job;
      set({ jobs: { ...state.jobs, [j.id]: j } });
    } catch {
      /* ignore */
    }
  });
}

function acquire() {
  users += 1;
  if (users === 1) {
    if (!state.seeded) void seed().then(() => users > 0 && open());
    else open();
  }
}

function release() {
  users = Math.max(0, users - 1);
  if (users === 0) {
    window.clearTimeout(retry);
    // keep the connection a moment so route changes don't reconnect
    window.setTimeout(() => {
      if (users === 0 && es) {
        es.close();
        es = null;
      }
    }, 3000);
  }
}

/** Feed payments seen elsewhere (e.g. the chat stream) into the shared list so every view agrees. */
export function pushPayment(p: PaymentEvent) {
  addPayments([p], true);
}

export function useLive(): LiveState {
  useEffect(() => {
    acquire();
    return release;
  }, []);
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
    () => state,
  );
}
