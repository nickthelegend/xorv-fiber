// Subscription (metered): Scout re-reads a page every N seconds and Ava pays per update. Stopping is instant: Ava
// simply stops paying. Two payment modes:
//   invoice (default)  Scout issues a fresh invoice per update; the receiver can attribute every payment to the
//                      subscription (fnn keysend custom_records are not readable over RPC on the receiving node).
//   keysend            Ava pushes a keysend per update (spontaneous payment, no invoice round trip): the streaming beat.

import { CONFIG, OWNER_OF, type BuyerId, type ProviderId } from "../config.js";
import { bus } from "../bus.js";
import { db, nowIso, parseJson } from "../db.js";
import { bigToHex, ckbToShannons, hexToBig, money } from "../fiber/amount.js";
import { identity, payClient, providerClient } from "../nodes.js";
import { id as newId } from "../crypto.js";
import { recordPayment, waitPayment } from "./payments.js";
import { GuardError, spendGuard } from "./budget.js";
import { kaiGuard } from "./credits.js";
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
  payer: BuyerId | null;
  recipient: BuyerId | null;
  ticks: string | null;
  passed_at: string | null;
  taken_over_at: string | null;
}

/** One paid update: who paid it (its route starts at that node) and who received the update. */
export interface Tick {
  tick: number;
  payer: BuyerId;
  recipient: BuyerId;
  paymentHash: string;
  ms: number;
  feeCkb: number;
  at: string;
}

const asBuyer = (v: unknown): BuyerId => (v === "kai" ? "kai" : "ava");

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
    /** Who pays each update now, and who receives the updates (Ava = Maya, Kai = Ben). */
    payer: asBuyer(r.payer),
    recipient: asBuyer(r.recipient),
    payerOwner: OWNER_OF[asBuyer(r.payer)],
    recipientOwner: OWNER_OF[asBuyer(r.recipient)],
    passedAt: r.passed_at,
    takenOverAt: r.taken_over_at,
    ticks: parseJson<Tick[]>(r.ticks, []),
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

async function payTick(sub: Row, tick: number, mode: SubMode): Promise<{ hash: string; ms: number; fee: bigint; payer: BuyerId }> {
  const amount = BigInt(sub.price_shannons);
  const payer = asBuyer(sub.payer);
  if (payer === "kai") await kaiGuard(amount, "tick");
  else await spendGuard(amount, "tick");
  const pay = payClient(payer);
  const prov = providerClient[sub.provider];
  if (mode === "keysend") {
    const t0 = performance.now();
    const sent = await pay.sendPayment({ target_pubkey: identity(sub.provider).pubkey, amount: bigToHex(amount), keysend: true, max_fee_amount: bigToHex(amount / 100n), max_fee_rate: "0xa" });
    const done = await waitPayment(pay, sent.payment_hash, ["Success", "Failed"], t0);
    if (done.payment.status !== "Success") throw new Error(`keysend failed: ${done.payment.failed_error ?? "unknown"}`);
    const fee = hexToBig(done.payment.fee);
    recordPayment({ kind: "keysend", flow: "subscription", paymentHash: sent.payment_hash, from: payer, to: sub.provider, amount, fee, latencyMs: done.ms, subscriptionId: sub.id, status: "Success" });
    return { hash: sent.payment_hash, ms: done.ms, fee, payer };
  }
  const inv = await prov.newInvoice({
    amount: bigToHex(amount),
    currency: CONFIG.currency,
    description: `xorv subscription ${sub.id} update ${tick}`,
    expiry: bigToHex(300n),
  });
  const hash = inv.invoice.data.payment_hash;
  const t0 = performance.now();
  await pay.sendPayment({ invoice: inv.invoice_address, max_fee_amount: bigToHex(amount / 100n), max_fee_rate: "0xa" });
  const done = await waitPayment(pay, hash, ["Success", "Failed"], t0);
  if (done.payment.status !== "Success") {
    await prov.cancelInvoice(hash).catch(() => {});
    throw new Error(`payment for update ${tick} failed: ${done.payment.failed_error ?? "unknown"}`);
  }
  const fee = hexToBig(done.payment.fee);
  recordPayment({ kind: "paid", flow: "subscription", paymentHash: hash, from: payer, to: sub.provider, amount, fee, latencyMs: done.ms, subscriptionId: sub.id, status: "Success" });
  return { hash, ms: done.ms, fee, payer };
}

async function oneTick(id: string, tick: number): Promise<void> {
  const sub = row(id);
  const prev = parseJson<WatchUpdate | null>(sub.last_update, null);
  const update = await watchTick(sub.url, tick, prev?.pageHash ?? null);
  const pay = await payTick(sub, tick, sub.mode);
  // re-read: the subscription may have been passed on while this update was being paid
  const cur = row(id);
  const payments = [...parseJson<string[]>(cur.payments, []), pay.hash];
  const ticks: Tick[] = [
    ...parseJson<Tick[]>(cur.ticks, []),
    { tick, payer: pay.payer, recipient: asBuyer(cur.recipient), paymentHash: pay.hash, ms: pay.ms, feeCkb: money(pay.fee).ckb, at: nowIso() },
  ];
  db.prepare("UPDATE subscriptions SET updates = ?, paid_shannons = ?, payments = ?, ticks = ?, last_update = ?, updated_at = ? WHERE id = ?").run(
    tick,
    (BigInt(cur.paid_shannons) + BigInt(cur.price_shannons)).toString(),
    JSON.stringify(payments),
    JSON.stringify(ticks),
    JSON.stringify(update),
    nowIso(),
    id,
  );
  publish(id);
}

async function loop(id: string): Promise<void> {
  const sub = row(id);
  for (let tick = sub.updates + 1; tick <= sub.max_updates; tick++) {
    // every update after the first waits one interval (update 1 is paid when the watch starts)
    if (tick > 1) {
      const until = Date.now() + sub.interval_s * 1000;
      while (Date.now() < until && !stopFlags.has(id)) await sleep(250);
    }
    if (stopFlags.has(id)) break;
    try {
      await oneTick(id, tick);
    } catch (e) {
      db.prepare("UPDATE subscriptions SET status = 'stopped', error = ?, updated_at = ? WHERE id = ?").run((e as Error).message, nowIso(), id);
      publish(id);
      return;
    }
  }
  db.prepare("UPDATE subscriptions SET status = 'stopped', updated_at = ? WHERE id = ?").run(nowIso(), id);
  publish(id);
}

export async function startSubscription(opts: {
  sessionId?: string | null;
  buyer?: BuyerId;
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
  const buyer: BuyerId = opts.buyer ?? "ava";
  if (buyer === "kai") await kaiGuard(price, "tick");
  else await spendGuard(price * BigInt(maxUpdates), "tick");
  const id = newId("sub");
  const now = nowIso();
  db.prepare(
    "INSERT INTO subscriptions(id, session_id, provider, url, status, interval_s, max_updates, price_shannons, mode, created_at, updated_at, payer, recipient) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
  ).run(id, opts.sessionId ?? null, opts.provider, opts.url, "running", intervalS, maxUpdates, price.toString(), mode, now, now, buyer, buyer);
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

export async function stopAllSubscriptions(payer?: BuyerId): Promise<void> {
  const ids = (
    payer ? db.prepare("SELECT id FROM subscriptions WHERE status = 'running' AND payer = ?").all(payer) : db.prepare("SELECT id FROM subscriptions WHERE status = 'running'").all()
  ) as { id: string }[];
  for (const { id } of ids) await stopSubscription(id);
}

/** The running subscription to act on: the given id, or the newest running one that matches. */
function pickRunning(id: unknown, where: (r: Row) => boolean, what: string): Row {
  if (typeof id === "string" && id) {
    const r = row(id);
    if (r.status !== "running") throw new GuardError("not_running", `subscription ${id} is ${r.status}; only a running watch can be ${what}`);
    return r;
  }
  const rs = (db.prepare("SELECT * FROM subscriptions WHERE status = 'running' ORDER BY created_at DESC").all() as unknown as Row[]).filter(where);
  if (rs.length === 0) throw new GuardError("no_subscription", `there is no running subscription that can be ${what}`);
  return rs[0];
}

/**
 * Maya passes her running watch on to Ben: from the next update on, Ben (Kai) receives the updates.
 * payer "ava" = a gift (Maya keeps paying per update from her budget); payer "kai" = Ben pays from his credits.
 */
export async function passOnSubscription(p: { subscriptionId?: unknown; to?: unknown; payer?: unknown }) {
  if (p.to !== undefined && p.to !== "kai") throw new GuardError("bad_input", "a subscription can be passed on to kai (Ben's agent)");
  const payer: BuyerId = p.payer === "kai" ? "kai" : "ava";
  const r = pickRunning(p.subscriptionId, (x) => asBuyer(x.recipient) === "ava" && asBuyer(x.payer) === "ava", "passed on");
  if (asBuyer(r.recipient) !== "ava" || asBuyer(r.payer) !== "ava") throw new GuardError("not_yours", "only a watch that Maya receives and pays for can be passed on");
  if (payer === "kai") await kaiGuard(BigInt(r.price_shannons), "tick");
  db.prepare("UPDATE subscriptions SET recipient = 'kai', payer = ?, passed_at = ?, updated_at = ? WHERE id = ?").run(payer, nowIso(), nowIso(), r.id);
  publish(r.id);
  const v = getSubscription(r.id);
  return {
    ...v,
    note:
      payer === "ava"
        ? `From update ${v.updates + 1} on, ${OWNER_OF.kai} receives the updates and ${OWNER_OF.ava} keeps paying ${v.priceCkb} CKB per update from her budget.`
        : `From update ${v.updates + 1} on, ${OWNER_OF.kai} receives the updates and pays ${v.priceCkb} CKB per update from his credits.`,
  };
}

/** Ben takes over paying for a watch that was passed on to him. */
export async function takeOverSubscription(p: { subscriptionId?: unknown }) {
  const r = pickRunning(p.subscriptionId, (x) => asBuyer(x.recipient) === "kai" && asBuyer(x.payer) === "ava", "taken over");
  if (asBuyer(r.recipient) !== "kai") throw new GuardError("not_yours", "this watch was not passed on to Ben");
  if (asBuyer(r.payer) === "kai") throw new GuardError("already_paying", "Kai already pays for this watch");
  await kaiGuard(BigInt(r.price_shannons), "tick");
  db.prepare("UPDATE subscriptions SET payer = 'kai', taken_over_at = ?, updated_at = ? WHERE id = ?").run(nowIso(), nowIso(), r.id);
  publish(r.id);
  const v = getSubscription(r.id);
  return { ...v, note: `From update ${v.updates + 1} on, Kai pays ${v.priceCkb} CKB per update from ${OWNER_OF.kai}'s credits.` };
}
