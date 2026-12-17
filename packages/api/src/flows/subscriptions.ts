// Subscription (metered): Scout re-reads a page every N seconds and Ava pays per update. Stopping is instant: Ava
// simply stops paying. Two payment modes:
//   invoice (default)  Scout issues a fresh invoice per update; the receiver can attribute every payment to the
//                      subscription (fnn keysend custom_records are not readable over RPC on the receiving node).
//   keysend            Ava pushes a keysend per update (spontaneous payment, no invoice round trip): the streaming beat.

import { CONFIG, type ProviderId } from "../config.js";
import { bus } from "../bus.js";
import { db, nowIso, parseJson } from "../db.js";
import { bigToHex, ckbToShannons, hexToBig, money } from "../fiber/amount.js";
import { avaPay, identity, providerClient } from "../nodes.js";
import { id as newId } from "../crypto.js";
import { recordPayment, waitPayment } from "./payments.js";
import { GuardError, spendGuard } from "./budget.js";
import { watchTick, type WatchUpdate } from "../agents/providers.js";
import { PRICES } from "../config.js";

export type SubMode = "invoice" | "keysend";

interface Row {
  id: string;
  session_id: string | null;
  provider: ProviderId;
  url: string;
  status: string;
  interval_s: number;
  max_updates: number;
  price_shannons: string;
  mode: SubMode;
  updates: number;
  paid_shannons: string;
  payments: string;
  last_update: string | null;
  error: string | null;
  created_at: string;
  updated_at: string;
}

function view(r: Row) {
  return {
    subscriptionId: r.id,
    provider: r.provider,
    url: r.url,
    status: r.status,
    mode: r.mode,
    intervalS: r.interval_s,
    maxUpdates: r.max_updates,
    priceCkb: money(BigInt(r.price_shannons)).ckb,
    updates: r.updates,
    paidCkb: money(BigInt(r.paid_shannons)).ckb,
    payments: parseJson<string[]>(r.payments, []),
    lastUpdate: parseJson<WatchUpdate | null>(r.last_update, null),
    error: r.error,
    createdAt: r.created_at,
  };
}

const stopFlags = new Set<string>();

function row(id: string): Row {
  const r = db.prepare("SELECT * FROM subscriptions WHERE id = ?").get(id) as Row | undefined;
  if (!r) throw new GuardError("not_found", `no such subscription: ${id}`);
  return r;
}

export function getSubscription(id: string) {
  return view(row(id));
}

export function listSubscriptions(limit = 50) {
  return (db.prepare("SELECT * FROM subscriptions ORDER BY created_at DESC LIMIT ?").all(limit) as unknown as Row[]).map(view);
}

function publish(id: string) {
  bus.publish({ type: "subscription", data: getSubscription(id) });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function payTick(sub: Row, tick: number, mode: SubMode): Promise<{ hash: string; ms: number; fee: bigint }> {
  const amount = BigInt(sub.price_shannons);
  await spendGuard(amount, "tick");
  const prov = providerClient[sub.provider];
  if (mode === "keysend") {
    const t0 = performance.now();
    const sent = await avaPay.sendPayment({ target_pubkey: identity(sub.provider).pubkey, amount: bigToHex(amount), keysend: true, max_fee_amount: bigToHex(amount / 100n), max_fee_rate: "0xa" });
    const done = await waitPayment(avaPay, sent.payment_hash, ["Success", "Failed"], t0);
    if (done.payment.status !== "Success") throw new Error(`keysend failed: ${done.payment.failed_error ?? "unknown"}`);
    const fee = hexToBig(done.payment.fee);
    recordPayment({ kind: "keysend", flow: "subscription", paymentHash: sent.payment_hash, from: "ava", to: sub.provider, amount, fee, latencyMs: done.ms, subscriptionId: sub.id, status: "Success" });
    return { hash: sent.payment_hash, ms: done.ms, fee };
  }
  const inv = await prov.newInvoice({
    amount: bigToHex(amount),
    currency: CONFIG.currency,
    description: `xorv subscription ${sub.id} update ${tick}`,
    expiry: bigToHex(300n),
  });
  const hash = inv.invoice.data.payment_hash;
  const t0 = performance.now();
  await avaPay.sendPayment({ invoice: inv.invoice_address, max_fee_amount: bigToHex(amount / 100n), max_fee_rate: "0xa" });
  const done = await waitPayment(avaPay, hash, ["Success", "Failed"], t0);
  if (done.payment.status !== "Success") {
    await prov.cancelInvoice(hash).catch(() => {});
    throw new Error(`payment for update ${tick} failed: ${done.payment.failed_error ?? "unknown"}`);
  }
  const fee = hexToBig(done.payment.fee);
  recordPayment({ kind: "paid", flow: "subscription", paymentHash: hash, from: "ava", to: sub.provider, amount, fee, latencyMs: done.ms, subscriptionId: sub.id, status: "Success" });
  return { hash, ms: done.ms, fee };
}

async function oneTick(id: string, tick: number): Promise<void> {
  const sub = row(id);
  const prev = parseJson<WatchUpdate | null>(sub.last_update, null);
  const update = await watchTick(sub.url, tick, prev?.pageHash ?? null);
  const pay = await payTick(sub, tick, sub.mode);
  const payments = [...parseJson<string[]>(sub.payments, []), pay.hash];
  db.prepare("UPDATE subscriptions SET updates = ?, paid_shannons = ?, payments = ?, last_update = ?, updated_at = ? WHERE id = ?").run(
    tick,
    (BigInt(sub.paid_shannons) + BigInt(sub.price_shannons)).toString(),
    JSON.stringify(payments),
    JSON.stringify(update),
    nowIso(),
    id,
  );
  publish(id);
}

async function loop(id: string): Promise<void> {
  const sub = row(id);
  for (let tick = sub.updates + 1; tick <= sub.max_updates; tick++) {
    if (stopFlags.has(id)) break;
    try {
      await oneTick(id, tick);
    } catch (e) {
      db.prepare("UPDATE subscriptions SET status = 'stopped', error = ?, updated_at = ? WHERE id = ?").run((e as Error).message, nowIso(), id);
      publish(id);
      return;
    }
    if (tick < sub.max_updates) {
      const until = Date.now() + sub.interval_s * 1000;
      while (Date.now() < until && !stopFlags.has(id)) await sleep(250);
    }
  }
  db.prepare("UPDATE subscriptions SET status = 'stopped', updated_at = ? WHERE id = ?").run(nowIso(), id);
  publish(id);
}

export async function startSubscription(opts: {
  sessionId?: string | null;
  provider: ProviderId;
  url: string;
  intervalS?: number;
  maxUpdates?: number;
  mode?: SubMode;
  minIntervalS?: number;
}) {
  if (opts.provider !== "scout") throw new GuardError("no_service", "only Scout offers a page watch (subscription)");
  if (!/^https?:\/\//i.test(opts.url)) throw new GuardError("bad_input", "url must be http(s)");
  const intervalS = Math.max(opts.minIntervalS ?? 10, Math.min(120, Math.round(opts.intervalS ?? 15)));
  const maxUpdates = Math.max(1, Math.min(10, Math.round(opts.maxUpdates ?? 3)));
  const mode: SubMode = opts.mode === "keysend" ? "keysend" : "invoice";
  const price = ckbToShannons(PRICES.scout.watch);
  await spendGuard(price * BigInt(maxUpdates), "tick");
  const id = newId("sub");
  const now = nowIso();
  db.prepare(
    "INSERT INTO subscriptions(id, session_id, provider, url, status, interval_s, max_updates, price_shannons, mode, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
  ).run(id, opts.sessionId ?? null, opts.provider, opts.url, "running", intervalS, maxUpdates, price.toString(), mode, now, now);
  publish(id);
  // first update + payment inline, so the caller sees it; the rest run in the background
  try {
    await oneTick(id, 1);
  } catch (e) {
    db.prepare("UPDATE subscriptions SET status = 'stopped', error = ?, updated_at = ? WHERE id = ?").run((e as Error).message, nowIso(), id);
    publish(id);
    throw new GuardError("subscription_failed", `first update failed: ${(e as Error).message}`);
  }
  const done = maxUpdates > 1 ? loop(id) : Promise.resolve().then(() => {
    db.prepare("UPDATE subscriptions SET status = 'stopped', updated_at = ? WHERE id = ?").run(nowIso(), id);
    publish(id);
  });
  running.set(id, done);
  return { ...getSubscription(id), firstUpdate: getSubscription(id).lastUpdate };
}

const running = new Map<string, Promise<void>>();

/** Resolves when the subscription's background loop ends (used by the e2e script). */
export function subscriptionDone(id: string): Promise<void> {
  return running.get(id) ?? Promise.resolve();
}

export async function stopSubscription(id: string) {
  const r = row(id);
  stopFlags.add(id);
  if (r.status === "running") {
    db.prepare("UPDATE subscriptions SET status = 'stopped', updated_at = ? WHERE id = ?").run(nowIso(), id);
    publish(id);
  }
  return getSubscription(id);
}

export async function stopAllSubscriptions(): Promise<void> {
  const ids = db.prepare("SELECT id FROM subscriptions WHERE status = 'running'").all() as { id: string }[];
  for (const { id } of ids) await stopSubscription(id);
}
