// Payment bookkeeping: poll fnn until a payment/invoice reaches a state, record PaymentEvents, publish them.

import type { AgentId } from "../config.js";
import { bus } from "../bus.js";
import { db, nowIso } from "../db.js";
import type { FiberClient } from "../fiber/client.js";
import type { InvoiceStatus, Payment, PaymentStatus } from "../fiber/types.js";
import { money } from "../fiber/amount.js";
import { routeFor } from "../nodes.js";

export type PaymentKind = "invoice" | "held" | "settled" | "cancelled" | "paid" | "keysend" | "failed";
export type Flow = "job" | "buy" | "subscription" | "gift" | "return";

export interface PaymentEvent {
  id: number;
  kind: PaymentKind;
  flow: Flow;
  paymentHash: string;
  from: AgentId;
  to: AgentId;
  amountCkb: number;
  amountShannons: string;
  feeCkb: number;
  feeShannons: string;
  route: { node: string; pubkey: string | null }[];
  routeSource: "topology";
  latencyMs: number | null;
  jobId: string | null;
  subscriptionId: string | null;
  itemId: string | null;
  requestId: string | null;
  status: string | null;
  error: string | null;
  at: string;
}

type Listener = (ev: PaymentEvent) => void;
const turnListeners = new Set<Listener>();

/** Chat turns subscribe here to echo the payments their tools cause. */
export function onPayment(fn: Listener): () => void {
  turnListeners.add(fn);
  return () => turnListeners.delete(fn);
}

export function recordPayment(p: {
  kind: PaymentKind;
  flow: Flow;
  paymentHash: string;
  from: AgentId;
  to: AgentId;
  amount: bigint;
  fee?: bigint;
  latencyMs?: number | null;
  jobId?: string | null;
  subscriptionId?: string | null;
  itemId?: string | null;
  requestId?: string | null;
  status?: string | null;
  error?: string | null;
}): PaymentEvent {
  const at = nowIso();
  const fee = p.fee ?? 0n;
  const route = routeFor(p.from, p.to);
  // Ava's budget channel when she paid, so each budget can count its own payments (jobsPaid)
  const budgetChannel =
    p.from === "ava" ? ((db.prepare("SELECT channel_id FROM budget_channels WHERE is_current = 1").get() as { channel_id: string } | undefined)?.channel_id ?? null) : null;
  const r = db
    .prepare(
      `INSERT INTO payments(kind, flow, payment_hash, from_agent, to_agent, amount_shannons, fee_shannons, latency_ms,
        job_id, subscription_id, item_id, status, error, route, at, budget_channel, request_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      p.kind,
      p.flow,
      p.paymentHash,
      p.from,
      p.to,
      p.amount.toString(),
      fee.toString(),
      p.latencyMs ?? null,
      p.jobId ?? null,
      p.subscriptionId ?? null,
      p.itemId ?? null,
      p.status ?? null,
      p.error ?? null,
      JSON.stringify(route),
      at,
      budgetChannel,
      p.requestId ?? null,
    );
  const ev: PaymentEvent = {
    id: Number(r.lastInsertRowid),
    kind: p.kind,
    flow: p.flow,
    paymentHash: p.paymentHash,
    from: p.from,
    to: p.to,
    amountCkb: money(p.amount).ckb,
    amountShannons: p.amount.toString(),
    feeCkb: money(fee).ckb,
    feeShannons: fee.toString(),
    route,
    routeSource: "topology",
    latencyMs: p.latencyMs ?? null,
    jobId: p.jobId ?? null,
    subscriptionId: p.subscriptionId ?? null,
    itemId: p.itemId ?? null,
    requestId: p.requestId ?? null,
    status: p.status ?? null,
    error: p.error ?? null,
    at,
  };
  bus.publish({ type: "payment", data: ev });
  for (const fn of turnListeners) fn(ev);
  return ev;
}

interface Row {
  id: number;
  kind: PaymentKind;
  flow: Flow;
  payment_hash: string;
  from_agent: AgentId;
  to_agent: AgentId;
  amount_shannons: string;
  fee_shannons: string;
  latency_ms: number | null;
  job_id: string | null;
  subscription_id: string | null;
  item_id: string | null;
  request_id?: string | null;
  status: string | null;
  error: string | null;
  route: string | null;
  at: string;
}

export function rowToEvent(r: Row): PaymentEvent {
  return {
    id: r.id,
    kind: r.kind,
    flow: r.flow,
    paymentHash: r.payment_hash,
    from: r.from_agent,
    to: r.to_agent,
    amountCkb: Number(BigInt(r.amount_shannons)) / 1e8,
    amountShannons: r.amount_shannons,
    feeCkb: Number(BigInt(r.fee_shannons)) / 1e8,
    feeShannons: r.fee_shannons,
    route: r.route ? JSON.parse(r.route) : [],
    routeSource: "topology",
    latencyMs: r.latency_ms,
    jobId: r.job_id,
    subscriptionId: r.subscription_id,
    itemId: r.item_id,
    requestId: r.request_id ?? null,
    status: r.status,
    error: r.error,
    at: r.at,
  };
}

export function listPayments(opts: { since?: number; limit?: number } = {}): PaymentEvent[] {
  const rows = (
    opts.since !== undefined
      ? db.prepare("SELECT * FROM payments WHERE id > ? ORDER BY id ASC LIMIT ?").all(opts.since, opts.limit ?? 500)
      : db.prepare("SELECT * FROM payments ORDER BY id DESC LIMIT ?").all(opts.limit ?? 500)
  ) as unknown as Row[];
  return rows.map(rowToEvent);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Polls get_payment every 20 ms until the status is one of `until`. Returns the payment and elapsed ms from `t0`. */
export async function waitPayment(
  client: FiberClient,
  hash: string,
  until: PaymentStatus[],
  t0: number,
  timeoutMs = 60_000,
): Promise<{ payment: Payment; ms: number }> {
  const deadline = performance.now() + timeoutMs;
  let last: Payment | null = null;
  while (performance.now() < deadline) {
    last = await client.getPayment(hash);
    if (until.includes(last.status)) return { payment: last, ms: Math.round(performance.now() - t0) };
    await sleep(20);
  }
  throw new Error(`payment ${hash.slice(0, 12)}… still ${last?.status ?? "unknown"} after ${timeoutMs} ms`);
}

/** Polls get_invoice every 20 ms until the invoice status is one of `until` (or the payment fails first). */
export async function waitInvoice(
  provider: FiberClient,
  hash: string,
  until: InvoiceStatus[],
  t0: number,
  payer?: FiberClient,
  timeoutMs = 60_000,
): Promise<{ status: InvoiceStatus; ms: number }> {
  const deadline = performance.now() + timeoutMs;
  let last: InvoiceStatus | undefined;
  let n = 0;
  while (performance.now() < deadline) {
    const inv = await provider.getInvoice(hash);
    last = inv.status;
    if (last && until.includes(last)) return { status: last, ms: Math.round(performance.now() - t0) };
    if (payer && ++n % 5 === 0) {
      const p = await payer.getPayment(hash);
      if (p.status === "Failed") throw new Error(`payment failed before the provider saw it: ${p.failed_error ?? "unknown error"}`);
    }
    await sleep(20);
  }
  throw new Error(`invoice ${hash.slice(0, 12)}… still ${last ?? "unknown"} after ${timeoutMs} ms`);
}
