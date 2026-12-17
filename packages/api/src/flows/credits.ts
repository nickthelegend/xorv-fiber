// Pass it on: credits move between agents over Fiber.
//   Kai (Ben's agent) has one channel, opened and funded by his peer node, so he starts with 0 CKB to spend: his
//   credits are exactly what others have sent him, read from his node (local balance), never an app number.
//   Ask for credits = Kai's node issues a normal Fiber invoice. Give credits = Ava pays it from Maya's budget channel
//   (through spendGuard, so the budget, the daily cap and the gift cap all apply). Return = Kai keysends what is left
//   back to Ava's node, which lands in Maya's budget channel.

import { CONFIG, OWNER_OF, addressUrl, txUrl } from "../config.js";
import { bus } from "../bus.js";
import { db, nowIso } from "../db.js";
import { bigToHex, ckbToShannons, hexToBig, money } from "../fiber/amount.js";
import { avaPay, identity, kaiClient, routeFor } from "../nodes.js";
import { id as newId } from "../crypto.js";
import { invalidateChannels, rawChannels, viewChannel } from "../channels.js";
import { onPayment, recordPayment, waitPayment, rowToEvent, type PaymentEvent } from "./payments.js";
import { GuardError, getBudget, spendGuard } from "./budget.js";
import { outpointTxHash } from "../fiber/client.js";

const REQUEST_EXPIRY_S = 3600;

interface ReqRow {
  id: string;
  from_agent: string;
  to_owner: string;
  amount_shannons: string;
  note: string | null;
  invoice: string;
  payment_hash: string;
  expires_at: string;
  status: string;
  paid_at: string | null;
  latency_ms: number | null;
  fee_shannons: string | null;
  error: string | null;
  created_at: string;
  updated_at: string;
}

function expireOld(): void {
  db.prepare("UPDATE credit_requests SET status = 'expired', updated_at = ? WHERE status = 'open' AND expires_at < ?").run(nowIso(), nowIso());
}

function reqView(r: ReqRow) {
  return {
    requestId: r.id,
    askedBy: r.from_agent === "kai" ? "kai" : "ava",
    kind: r.from_agent === "kai" ? ("asked" as const) : ("offered" as const),
    from: "kai" as const,
    fromOwner: OWNER_OF.kai,
    toOwner: r.to_owner,
    amountCkb: money(BigInt(r.amount_shannons)).ckb,
    note: r.note,
    invoice: r.invoice,
    paymentHash: r.payment_hash,
    expiresAt: r.expires_at,
    status: r.status as "open" | "paid" | "expired" | "failed",
    paidAt: r.paid_at,
    latencyMs: r.latency_ms,
    feeCkb: r.fee_shannons ? money(BigInt(r.fee_shannons)).ckb : null,
    error: r.error,
    createdAt: r.created_at,
  };
}

function reqRow(id: string): ReqRow {
  const r = db.prepare("SELECT * FROM credit_requests WHERE id = ?").get(id) as ReqRow | undefined;
  if (!r) throw new GuardError("not_found", `no such credit request: ${id}`);
  return r;
}

export function listRequests(limit = 20) {
  expireOld();
  return (db.prepare("SELECT * FROM credit_requests ORDER BY created_at DESC LIMIT ?").all(limit) as unknown as ReqRow[]).map(reqView);
}

/** Kai's credits, read from his node: what he can spend (local), what he can still receive (remote), his channel. */
export async function kaiWallet() {
  const chans = await rawChannels("kai", false, 800);
  const ready = chans.filter((c) => c.state.state_name === "ChannelReady");
  const local = ready.reduce((s, c) => s + hexToBig(c.local_balance), 0n);
  const remote = ready.reduce((s, c) => s + hexToBig(c.remote_balance), 0n);
  const inflight = ready.reduce((s, c) => s + hexToBig(c.offered_tlc_balance), 0n);
  const ident = identity("kai");
  const ch = chans[0];
  const fundingTx = ch ? outpointTxHash(ch.channel_outpoint) : null;
  return {
    agent: "kai" as const,
    owner: OWNER_OF.kai,
    spendableCkb: money(local).ckb,
    spendableShannons: local.toString(),
    canReceiveCkb: money(remote).ckb,
    inFlightCkb: money(inflight).ckb,
    perJobCapCkb: CONFIG.kaiPerJobCapCkb,
    channel: ch
      ? {
          ...viewChannel("kai", ch),
          openedBy: CONFIG.kaiPeer,
          fundingTx,
          fundingTxUrl: fundingTx ? txUrl(fundingTx) : null,
        }
      : null,
    channelState: ch?.state.state_name ?? "none",
    pubkey: ident.pubkey,
    address: ident.address,
    addressUrl: addressUrl(ident.address),
  };
}

/** Throws a GuardError unless Kai can pay `amount` now (per-job cap for jobs; his real channel balance always). */
export async function kaiGuard(amount: bigint, kind: "job" | "tick"): Promise<void> {
  if (kind === "job" && amount > ckbToShannons(CONFIG.kaiPerJobCapCkb)) {
    throw new GuardError("over_job_cap", `${money(amount).ckb} CKB is above Kai's per-job cap of ${CONFIG.kaiPerJobCapCkb} CKB.`);
  }
  const w = await kaiWallet();
  if (w.channelState !== "ChannelReady") throw new GuardError("no_channel", `Kai's channel is ${w.channelState}; he cannot pay yet.`);
  const local = BigInt(w.spendableShannons);
  const fee = amount / 250n + 1n; // up to two routing hops (Kai's peer and bottle) at 0.1% each, plus headroom
  if (amount + fee > local) {
    throw new GuardError(
      "out_of_credits",
      `Kai is out of credits: ${money(local).ckb} CKB to spend, and this needs ${money(amount).ckb} CKB plus fees. Ben can ask ${OWNER_OF.ava} for credits (ask_for_credits).`,
    );
  }
}

function publishCredits(): void {
  invalidateChannels();
  void creditsState()
    .then((c) => bus.publish({ type: "credits", data: c }))
    .catch((e) => console.error("credits publish:", (e as Error).message));
}

/**
 * Push a fresh credits snapshot after any payment that moves Kai's balance (his jobs, his ticks, gifts, returns),
 * once soon and once after the nodes have settled the channel update, so Ben's screen shows the real balance.
 */
export function startCreditsWatch(): void {
  let t1: NodeJS.Timeout | undefined;
  let t2: NodeJS.Timeout | undefined;
  onPayment((p) => {
    if (p.kind === "invoice" || (p.from !== "kai" && p.to !== "kai")) return;
    clearTimeout(t1);
    clearTimeout(t2);
    t1 = setTimeout(publishCredits, 900);
    t2 = setTimeout(publishCredits, 3000);
  });
}

/** Kai asks Maya for credits: the request IS a Fiber invoice from Kai's node. */
export async function askForCredits(p: { amountCkb?: unknown; note?: unknown }) {
  const amountCkb = typeof p.amountCkb === "number" ? p.amountCkb : Number(p.amountCkb);
  if (!Number.isFinite(amountCkb) || amountCkb < 1 || amountCkb > CONFIG.giftCapCkb) {
    throw new GuardError("bad_amount", `ask for 1 to ${CONFIG.giftCapCkb} CKB (the gift cap)`);
  }
  const amount = ckbToShannons(amountCkb);
  const w = await kaiWallet();
  if (w.channelState !== "ChannelReady") throw new GuardError("no_channel", `Kai's channel is ${w.channelState}; he cannot receive yet.`);
  if (BigInt(Math.round(w.canReceiveCkb * 1e8)) < amount) throw new GuardError("no_inbound", `Kai's channel can only receive ${w.canReceiveCkb} CKB more right now.`);
  expireOld();
  const open = db.prepare("SELECT COUNT(*) AS n FROM credit_requests WHERE status = 'open'").get() as { n: number };
  if (Number(open.n) >= 5) throw new GuardError("too_many_requests", "There are already 5 open credit requests; wait for Maya to answer them.");
  const note = typeof p.note === "string" ? p.note.trim().slice(0, 140) : "";
  const t0 = performance.now();
  const inv = await kaiClient.newInvoice({
    amount: bigToHex(amount),
    currency: CONFIG.currency,
    description: `Credits for Kai (${OWNER_OF.kai}'s agent)${note ? `: ${note}` : ""}`,
    expiry: bigToHex(BigInt(REQUEST_EXPIRY_S)),
  });
  const ms = Math.round(performance.now() - t0);
  const id = newId("cr");
  const now = nowIso();
  const hash = inv.invoice.data.payment_hash;
  db.prepare(
    "INSERT INTO credit_requests(id, from_agent, to_owner, amount_shannons, note, invoice, payment_hash, expires_at, status, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
  ).run(id, "kai", OWNER_OF.ava, amount.toString(), note || null, inv.invoice_address, hash, new Date(Date.now() + REQUEST_EXPIRY_S * 1000).toISOString(), "open", now, now);
  recordPayment({ kind: "invoice", flow: "gift", paymentHash: hash, from: "ava", to: "kai", amount, latencyMs: ms, requestId: id, status: "Open" });
  publishCredits();
  return { ...reqView(reqRow(id)), invoiceMs: ms, kaiCreditsCkb: w.spendableCkb };
}

/** Ava pays Kai from Maya's budget: an open request (its invoice), or a fresh invoice Kai's node issues for the gift. */
export async function giveCredits(p: { requestId?: unknown; amountCkb?: unknown; note?: unknown }) {
  expireOld();
  let r: ReqRow;
  if (typeof p.requestId === "string" && p.requestId) {
    r = reqRow(p.requestId);
  } else if (p.amountCkb !== undefined && p.amountCkb !== null) {
    const amountCkb = typeof p.amountCkb === "number" ? p.amountCkb : Number(p.amountCkb);
    if (!Number.isFinite(amountCkb) || amountCkb < 1 || amountCkb > CONFIG.giftCapCkb) throw new GuardError("over_gift_cap", `a gift is 1 to ${CONFIG.giftCapCkb} CKB`);
    // no request: Kai's node issues the invoice for the gift (that's how Ava learns where to pay)
    const amount = ckbToShannons(amountCkb);
    const note = typeof p.note === "string" ? p.note.trim().slice(0, 140) : "";
    const inv = await kaiClient.newInvoice({ amount: bigToHex(amount), currency: CONFIG.currency, description: `Gift from ${OWNER_OF.ava} for Kai${note ? `: ${note}` : ""}`, expiry: bigToHex(BigInt(REQUEST_EXPIRY_S)) });
    const id = newId("cr");
    const now = nowIso();
    db.prepare(
      "INSERT INTO credit_requests(id, from_agent, to_owner, amount_shannons, note, invoice, payment_hash, expires_at, status, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
    ).run(id, "ava", OWNER_OF.ava, amount.toString(), note || null, inv.invoice_address, inv.invoice.data.payment_hash, new Date(Date.now() + REQUEST_EXPIRY_S * 1000).toISOString(), "open", now, now);
    r = reqRow(id);
  } else {
    const open = db.prepare("SELECT * FROM credit_requests WHERE status = 'open' ORDER BY created_at DESC").all() as unknown as ReqRow[];
    if (open.length === 0) throw new GuardError("no_request", "There is no open credit request. Pass amountCkb to give credits without one.");
    if (open.length > 1) throw new GuardError("which_request", `There are ${open.length} open requests (${open.map((o) => `${o.id}: ${money(BigInt(o.amount_shannons)).ckb} CKB`).join(", ")}); pass requestId.`);
    r = open[0];
  }
  if (r.status === "paid") throw new GuardError("already_paid", "this request is already paid");
  if (r.status !== "open") throw new GuardError("request_" + r.status, `this request is ${r.status}`);
  const amount = BigInt(r.amount_shannons);
  if (amount > ckbToShannons(CONFIG.giftCapCkb)) throw new GuardError("over_gift_cap", `${money(amount).ckb} CKB is above the gift cap of ${CONFIG.giftCapCkb} CKB.`);
  await spendGuard(amount, "gift");
  const before = await getBudget().catch(() => null);

  const t0 = performance.now();
  try {
    await avaPay.sendPayment({ invoice: r.invoice, max_fee_amount: bigToHex(amount / 100n), max_fee_rate: "0xa" });
  } catch (e) {
    const msg = (e as Error).message;
    db.prepare("UPDATE credit_requests SET error = ?, updated_at = ? WHERE id = ?").run(msg, nowIso(), r.id);
    recordPayment({ kind: "failed", flow: "gift", paymentHash: r.payment_hash, from: "ava", to: "kai", amount, requestId: r.id, status: "Failed", error: msg });
    publishCredits();
    throw new GuardError("gift_failed", `could not send the gift: ${msg}`);
  }
  const done = await waitPayment(avaPay, r.payment_hash, ["Success", "Failed"], t0);
  if (done.payment.status !== "Success") {
    const msg = done.payment.failed_error ?? "unknown";
    db.prepare("UPDATE credit_requests SET error = ?, updated_at = ? WHERE id = ?").run(msg, nowIso(), r.id);
    recordPayment({ kind: "failed", flow: "gift", paymentHash: r.payment_hash, from: "ava", to: "kai", amount, latencyMs: done.ms, requestId: r.id, status: "Failed", error: msg });
    publishCredits();
    throw new GuardError("gift_failed", `the gift payment failed: ${msg}`);
  }
  const fee = hexToBig(done.payment.fee);
  db.prepare("UPDATE credit_requests SET status = 'paid', paid_at = ?, latency_ms = ?, fee_shannons = ?, error = NULL, updated_at = ? WHERE id = ?").run(
    nowIso(),
    done.ms,
    fee.toString(),
    nowIso(),
    r.id,
  );
  const ev = recordPayment({ kind: "paid", flow: "gift", paymentHash: r.payment_hash, from: "ava", to: "kai", amount, fee, latencyMs: done.ms, requestId: r.id, status: "Success" });
  // both nodes update their channel a moment after the payment succeeds: read until the gift shows (max ~3 s)
  let w: Awaited<ReturnType<typeof kaiWallet>> | null = null;
  let b: Awaited<ReturnType<typeof getBudget>> | null = null;
  for (let i = 0; i < 15; i++) {
    invalidateChannels();
    [w, b] = await Promise.all([kaiWallet().catch(() => null), getBudget().catch(() => null)]);
    const kaiMoved = w !== null && BigInt(w.spendableShannons) >= amount;
    const avaMoved = !before || before.spendableCkb == null || (b?.spendableCkb ?? before.spendableCkb) < before.spendableCkb;
    if (kaiMoved && avaMoved) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  publishCredits();
  if (b) bus.publish({ type: "budget", data: b });
  return {
    requestId: r.id,
    status: "paid",
    paymentHash: r.payment_hash,
    amountCkb: money(amount).ckb,
    feeCkb: money(fee).ckb,
    ms: done.ms,
    route: ev.route.map((h) => h.node).join(" → "),
    kaiCreditsCkb: w?.spendableCkb ?? null,
    avaSpendableCkb: b?.spendableCkb ?? null,
  };
}

/** Kai sends what he has left (or part of it) back to Maya: a keysend to Ava's node, into Maya's budget channel. */
export async function returnCredits(p: { amountCkb?: unknown } = {}) {
  const target = identity("ava").pubkey;
  let fixed: bigint | null = null;
  if (p.amountCkb !== undefined && p.amountCkb !== null) {
    const n = typeof p.amountCkb === "number" ? p.amountCkb : Number(p.amountCkb);
    if (!Number.isFinite(n) || n <= 0) throw new GuardError("bad_amount", "amountCkb must be a positive number");
    fixed = ckbToShannons(n);
  }
  const t0 = performance.now();
  let sent: Awaited<ReturnType<typeof kaiClient.sendPayment>> | null = null;
  let amount = 0n;
  let local = 0n;
  let lastErr: Error | null = null;
  // Kai's node updates his channel balance a moment after a payment settles: read it fresh, and on a path-finding
  // miss (nothing was sent) read again and retry with a slightly smaller amount.
  for (let attempt = 0; attempt < 4 && !sent; attempt++) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, 700));
    invalidateChannels();
    const w = await kaiWallet();
    if (w.channelState !== "ChannelReady") throw new GuardError("no_channel", `Kai's channel is ${w.channelState}.`);
    local = BigInt(w.spendableShannons) - BigInt(Math.round(w.inFlightCkb * 1e8));
    let tries: bigint[];
    if (fixed !== null) tries = [fixed];
    else {
      // everything that is left minus routing fees (dry run), so Kai ends at ~0
      let fee = local / 250n + 1n;
      const dry = await kaiClient.sendPayment({ target_pubkey: target, amount: bigToHex(local - fee), keysend: true, dry_run: true }).catch(() => null);
      if (dry) fee = hexToBig(dry.fee) + 1n;
      tries = [local - fee - fee / 4n, local - fee * 2n, local - fee * 3n - 1_000_000n];
    }
    if (tries[0] < 100_000_000n) throw new GuardError("nothing_to_return", `Kai has ${money(local).ckb} CKB; there is nothing (≥ 1 CKB) to return.`);
    if (tries[0] > local) throw new GuardError("out_of_credits", `Kai has ${money(local).ckb} CKB; he cannot return ${money(tries[0]).ckb} CKB plus fees.`);
    for (const a of tries) {
      amount = a;
      try {
        sent = await kaiClient.sendPayment({ target_pubkey: target, amount: bigToHex(a), keysend: true, max_fee_amount: bigToHex(a / 100n + 1n), max_fee_rate: "0xa" });
        break;
      } catch (e) {
        lastErr = e as Error;
        if (!/no path found|Insufficient balance/i.test(lastErr.message)) throw e; // anything else is a real error
      }
    }
  }
  if (!sent) throw new GuardError("return_failed", `returning credits failed: ${lastErr?.message ?? "no route"}`);
  const done = await waitPayment(kaiClient, sent.payment_hash, ["Success", "Failed"], t0);
  if (done.payment.status !== "Success") {
    const msg = done.payment.failed_error ?? "unknown";
    recordPayment({ kind: "failed", flow: "return", paymentHash: sent.payment_hash, from: "kai", to: "ava", amount, latencyMs: done.ms, status: "Failed", error: msg });
    publishCredits();
    throw new GuardError("return_failed", `returning credits failed: ${msg}`);
  }
  const fee = hexToBig(done.payment.fee);
  recordPayment({ kind: "keysend", flow: "return", paymentHash: sent.payment_hash, from: "kai", to: "ava", amount, fee, latencyMs: done.ms, status: "Success" });
  let w2: Awaited<ReturnType<typeof kaiWallet>> | null = null;
  for (let i = 0; i < 15; i++) {
    invalidateChannels();
    w2 = await kaiWallet().catch(() => null);
    if (w2 && BigInt(w2.spendableShannons) <= local - amount) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  publishCredits();
  const b = await getBudget().catch(() => null);
  if (b) bus.publish({ type: "budget", data: b });
  return { paymentHash: sent.payment_hash, returnedCkb: money(amount).ckb, feeCkb: money(fee).ckb, ms: done.ms, route: routeFor("kai", "ava").map((h) => h.node).join(" → "), kaiCreditsCkb: w2?.spendableCkb ?? null };
}

function paymentsOfFlow(flow: "gift" | "return", limit = 30): PaymentEvent[] {
  return (db.prepare("SELECT * FROM payments WHERE flow = ? AND kind != 'invoice' ORDER BY id DESC LIMIT ?").all(flow, limit) as never[]).map(rowToEvent);
}

/** Everything both screens need: Kai's live credits, requests, gifts, returns, and the subscriptions passed on. */
export async function creditsState() {
  const { listSubscriptions } = await import("./subscriptions.js");
  let kai: Awaited<ReturnType<typeof kaiWallet>> | null = null;
  let kaiError: string | null = null;
  try {
    kai = await kaiWallet();
  } catch (e) {
    kaiError = (e as Error).message;
  }
  const gifts = paymentsOfFlow("gift");
  const giftedCkb = gifts.filter((g) => g.kind === "paid").reduce((s, g) => s + g.amountCkb, 0);
  return {
    updatedAt: nowIso(),
    owners: OWNER_OF,
    kai,
    kaiError,
    limits: { giftCapCkb: CONFIG.giftCapCkb, kaiPerJobCapCkb: CONFIG.kaiPerJobCapCkb },
    requests: listRequests(20),
    gifts,
    returns: paymentsOfFlow("return"),
    totals: { giftedCkb: Math.round(giftedCkb * 1e8) / 1e8, gifts: gifts.filter((g) => g.kind === "paid").length },
    passedSubscriptions: listSubscriptions(30).filter((s) => s.recipient === "kai" || s.payer === "kai"),
  };
}
