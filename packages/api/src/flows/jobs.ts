// Job = pay on verified result, with a hold invoice and a buyer-held preimage.
//   Ava makes P and sends only H = sha256(P). The provider issues a hold invoice on H (hash_algorithm sha256).
//   Ava pays: the money is locked in flight (provider invoice "Received", Ava's payment "Inflight").
//   The provider works; Ava's verifier checks the result.
//   Pass: Ava hands P to the provider, which calls settle_invoice and is paid.
//   Fail: Ava keeps P; the provider cancels the held invoice (cooperative) and the money flows back to Ava.
//         If a provider never cancelled, the payment would still fail back at the invoice/TLC expiry.

import { CONFIG, PRICES, txUrl, type BuyerId, type ProviderId } from "../config.js";
import { bus } from "../bus.js";
import { db, nowIso, parseJson } from "../db.js";
import { bigToHex, ckbToShannons, hexToBig, money } from "../fiber/amount.js";
import { FiberRpcError } from "../fiber/client.js";
import { identity, payClient, providerClient } from "../nodes.js";
import { id as newId, random32, sha256Hex } from "../crypto.js";
import { recordPayment, waitInvoice, waitPayment } from "./payments.js";
import { GuardError, spendGuard } from "./budget.js";
import { providerInbound, rawChannels } from "../channels.js";
import { kaiGuard } from "./credits.js";
import { doExtract, doTranslate } from "../agents/providers.js";
import { verifyExtract, verifyTranslate, type Verification } from "../agents/verifier.js";

void txUrl;

export type JobStatus =
  | "opening"
  | "held"
  | "working"
  | "delivered"
  | "verifying"
  | "passed"
  | "failed_verification"
  | "settled"
  | "cancelled"
  | "error";

export type Service = "extract" | "translate";

export interface TimelineStep {
  step: string;
  at: string;
  ms?: number;
  detail?: string;
}

export interface Job {
  id: string;
  sessionId: string | null;
  /** Who hired and pays: Ava (from Maya's budget) or Kai (from Ben's credits). */
  buyer: BuyerId;
  provider: ProviderId;
  service: Service;
  input: Record<string, string>;
  priceCkb: number;
  priceShannons: string;
  status: JobStatus;
  paymentHash: string | null;
  hashAlgorithm: "sha256";
  invoice: string | null;
  preimage: string | null;
  feeCkb: number | null;
  result: unknown;
  verification: Verification | null;
  timeline: TimelineStep[];
  timings: Record<string, number | null>;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

interface Row {
  id: string;
  session_id: string | null;
  buyer: BuyerId | null;
  provider: ProviderId;
  service: Service;
  input: string;
  price_shannons: string;
  status: JobStatus;
  payment_hash: string | null;
  preimage: string | null;
  preimage_public: number;
  invoice: string | null;
  fee_shannons: string | null;
  result: string | null;
  verification: string | null;
  timeline: string;
  timings: string;
  error: string | null;
  created_at: string;
  updated_at: string;
}

function toJob(r: Row): Job {
  return {
    id: r.id,
    sessionId: r.session_id,
    buyer: r.buyer === "kai" ? "kai" : "ava",
    provider: r.provider,
    service: r.service,
    input: parseJson(r.input, {}),
    priceCkb: money(BigInt(r.price_shannons)).ckb,
    priceShannons: r.price_shannons,
    status: r.status,
    paymentHash: r.payment_hash,
    hashAlgorithm: "sha256",
    invoice: r.invoice,
    preimage: r.preimage_public ? r.preimage : null,
    feeCkb: r.fee_shannons ? money(BigInt(r.fee_shannons)).ckb : null,
    result: parseJson(r.result, null),
    verification: parseJson(r.verification, null),
    timeline: parseJson(r.timeline, []),
    timings: parseJson(r.timings, {}),
    error: r.error,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function row(id: string): Row {
  const r = db.prepare("SELECT * FROM jobs WHERE id = ?").get(id) as Row | undefined;
  if (!r) throw new GuardError("not_found", `no such job: ${id}`);
  return r;
}

export function getJob(id: string): Job {
  return toJob(row(id));
}

export function listJobs(limit = 50, buyer?: BuyerId): Job[] {
  const rows = buyer
    ? db.prepare("SELECT * FROM jobs WHERE buyer = ? ORDER BY created_at DESC LIMIT ?").all(buyer, Math.min(200, limit))
    : db.prepare("SELECT * FROM jobs ORDER BY created_at DESC LIMIT ?").all(Math.min(200, limit));
  return (rows as unknown as Row[]).map(toJob);
}

/** Spend checks for a buyer: Ava = budget channel + caps; Kai = his per-job cap + his real channel balance. */
async function guardFor(buyer: BuyerId, amount: bigint, kind: "job" | "tick"): Promise<void> {
  if (buyer === "kai") return kaiGuard(amount, kind);
  return spendGuard(amount, kind);
}

/** How much more a provider can receive from this buyer: Kai pays his peer directly over their channel. */
async function inboundFor(provider: ProviderId, buyer: BuyerId): Promise<bigint> {
  if (buyer === "kai" && provider === CONFIG.kaiPeer) {
    const chans = await rawChannels(provider, false, 1000);
    const kaiPub = identity("kai").pubkey;
    return chans.filter((c) => c.state.state_name === "ChannelReady" && c.pubkey === kaiPub).reduce((s, c) => s + hexToBig(c.remote_balance), 0n);
  }
  return providerInbound(provider);
}

function update(id: string, patch: Partial<Omit<Row, "id">>, step?: TimelineStep, timing?: Record<string, number | null>): Job {
  const r = row(id);
  const timeline = parseJson<TimelineStep[]>(r.timeline, []);
  if (step) timeline.push(step);
  const timings = { ...parseJson<Record<string, number | null>>(r.timings, {}), ...(timing ?? {}) };
  const next = { ...r, ...patch, timeline: JSON.stringify(timeline), timings: JSON.stringify(timings), updated_at: nowIso() };
  db.prepare(
    `UPDATE jobs SET status=?, payment_hash=?, preimage=?, preimage_public=?, invoice=?, fee_shannons=?, result=?, verification=?,
      timeline=?, timings=?, error=?, updated_at=? WHERE id=?`,
  ).run(
    next.status,
    next.payment_hash,
    next.preimage,
    next.preimage_public,
    next.invoice,
    next.fee_shannons,
    next.result,
    next.verification,
    next.timeline,
    next.timings,
    next.error,
    next.updated_at,
    id,
  );
  const job = toJob(next as Row);
  bus.publish({ type: "job", data: job });
  jobListeners.forEach((fn) => fn(job));
  return job;
}

const jobListeners = new Set<(j: Job) => void>();
export function onJob(fn: (j: Job) => void): () => void {
  jobListeners.add(fn);
  return () => jobListeners.delete(fn);
}

export const SERVICES: Record<ProviderId, Partial<Record<Service, number>>> = {
  scout: { extract: PRICES.scout.extract },
  hazy: { extract: PRICES.hazy.extract },
  lexi: { translate: PRICES.lexi.translate },
};

export function priceOf(provider: ProviderId, service: Service): number {
  const p = SERVICES[provider]?.[service];
  if (p === undefined) throw new GuardError("no_service", `${provider} does not offer "${service}". Offers: ${Object.keys(SERVICES[provider] ?? {}).join(", ") || "none"}`);
  return p;
}

export function validateInput(service: Service, input: Record<string, unknown>): Record<string, string> {
  if (service === "extract") {
    const url = String(input.url ?? "").trim();
    if (!/^https?:\/\//i.test(url)) throw new GuardError("bad_input", "extract needs input.url (an http or https URL)");
    const instructions = String(input.instructions ?? "Key facts from this page.").slice(0, 500);
    return { url, instructions };
  }
  const text = String(input.text ?? "").trim();
  const targetLanguage = String(input.targetLanguage ?? "").trim();
  if (!text) throw new GuardError("bad_input", "translate needs input.text");
  if (text.length > 4000) throw new GuardError("bad_input", "translate input.text is limited to 4000 characters");
  if (!targetLanguage || targetLanguage.length > 40) throw new GuardError("bad_input", "translate needs input.targetLanguage (e.g. Spanish)");
  return { text, targetLanguage };
}

/** Pre-flight shared by get_quote and open_job: price, caps, budget, provider liquidity and a dry-run route check. */
export async function quote(provider: ProviderId, service: Service, buyer: BuyerId = "ava") {
  const priceCkb = priceOf(provider, service);
  const amount = ckbToShannons(priceCkb);
  const reasons: string[] = [];
  let withinCaps = true;
  try {
    await guardFor(buyer, amount, "job");
  } catch (e) {
    withinCaps = false;
    reasons.push((e as Error).message);
  }
  const inbound = await inboundFor(provider, buyer);
  if (inbound < amount) reasons.push(`${provider} can only receive ${money(inbound).ckb} CKB more right now (inbound liquidity)`);
  let feeEstimate: bigint | null = null;
  let routeOk = false;
  try {
    const dry = await payClient(buyer).sendPayment({ target_pubkey: identity(provider).pubkey, amount: bigToHex(amount), keysend: true, dry_run: true });
    feeEstimate = hexToBig(dry.fee);
    routeOk = true;
  } catch (e) {
    reasons.push(`no route right now: ${(e as Error).message}`);
  }
  return {
    buyer,
    provider,
    service,
    priceCkb,
    feeEstimateCkb: feeEstimate !== null ? money(feeEstimate).ckb : null,
    routeOk,
    withinCaps,
    providerInboundCkb: money(inbound).ckb,
    ok: routeOk && withinCaps && inbound >= amount,
    reasons,
  };
}

const work = new Map<string, Promise<void>>();

export async function openJob(opts: {
  sessionId?: string | null;
  buyer?: BuyerId;
  provider: ProviderId;
  service: Service;
  input: Record<string, unknown>;
  maxPriceCkb?: number;
}): Promise<Job> {
  const priceCkb = priceOf(opts.provider, opts.service);
  if (opts.maxPriceCkb !== undefined && priceCkb > opts.maxPriceCkb) {
    throw new GuardError("over_max_price", `${opts.provider} charges ${priceCkb} CKB, above the max price of ${opts.maxPriceCkb} CKB`);
  }
  const input = validateInput(opts.service, opts.input);
  const amount = ckbToShannons(priceCkb);
  const buyer: BuyerId = opts.buyer ?? "ava";
  const pay = payClient(buyer);
  await guardFor(buyer, amount, "job");
  const inbound = await inboundFor(opts.provider, buyer);
  if (inbound < amount) {
    throw new GuardError("provider_liquidity", `${opts.provider} can only receive ${money(inbound).ckb} CKB more right now; its channel is full.`);
  }

  const id = newId("job");
  const preimage = random32(); // P stays with the buyer
  const hash = sha256Hex(Buffer.from(preimage.slice(2), "hex")); // H = sha256(P)
  const now = nowIso();
  db.prepare(
    `INSERT INTO jobs(id, session_id, provider, service, input, price_shannons, status, payment_hash, preimage, timeline, timings, created_at, updated_at, buyer)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(id, opts.sessionId ?? null, opts.provider, opts.service, JSON.stringify(input), amount.toString(), "opening", hash, preimage, "[]", "{}", now, now, buyer);

  const prov = providerClient[opts.provider];
  try {
    // 1. provider issues a hold invoice on H only
    const inv = await prov.timed<{ invoice_address: string }>("new_invoice", {
      amount: bigToHex(amount),
      currency: CONFIG.currency,
      description: `xorv job ${id}: ${opts.service}`,
      payment_hash: hash,
      hash_algorithm: "sha256",
      expiry: bigToHex(BigInt(CONFIG.jobInvoiceExpiryS)),
      final_expiry_delta: bigToHex(BigInt(CONFIG.jobFinalExpiryDeltaMs)),
    });
    update(id, { invoice: inv.result.invoice_address }, { step: "invoice_created", at: nowIso(), ms: inv.ms, detail: `hold invoice on H, expiry ${CONFIG.jobInvoiceExpiryS} s` }, { invoiceMs: inv.ms });
    recordPayment({ kind: "invoice", flow: "job", paymentHash: hash, from: buyer, to: opts.provider, amount, latencyMs: inv.ms, jobId: id, status: "Open" });

    // 2. the buyer pays; money is locked in flight until settle or cancel
    const t0 = performance.now();
    const sent = await pay.sendPayment({ invoice: inv.result.invoice_address, max_fee_amount: bigToHex(amount / 100n), max_fee_rate: "0xa" });
    update(id, {}, { step: "payment_sent", at: nowIso(), ms: Math.round(performance.now() - t0), detail: `send_payment → ${sent.status}` });
    const held = await waitInvoice(prov, hash, ["Received"], t0, pay);
    const payerSide = await pay.getPayment(hash);
    const fee = hexToBig(payerSide.fee || sent.fee);
    update(id, { status: "held", fee_shannons: fee.toString() }, { step: "held", at: nowIso(), ms: held.ms, detail: `provider sees Received, ${buyer === "kai" ? "Kai" : "Ava"} sees ${payerSide.status}` }, { heldMs: held.ms });
    recordPayment({ kind: "held", flow: "job", paymentHash: hash, from: buyer, to: opts.provider, amount, fee, latencyMs: held.ms, jobId: id, status: payerSide.status });
  } catch (e) {
    const msg = e instanceof FiberRpcError ? e.message : (e as Error).message;
    // make sure nothing stays locked
    await prov.cancelInvoice(hash).catch(() => {});
    update(id, { status: "error", error: msg }, { step: "error", at: nowIso(), detail: msg });
    recordPayment({ kind: "failed", flow: "job", paymentHash: hash, from: buyer, to: opts.provider, amount, jobId: id, status: "Failed", error: msg });
    throw new GuardError("payment_failed", `could not lock the payment: ${msg}`);
  }

  // 3. provider works in the background; check_job waits for it
  work.set(id, runWork(id));
  return getJob(id);
}

async function runWork(id: string): Promise<void> {
  const j = getJob(id);
  update(id, { status: "working" }, { step: "work_started", at: nowIso(), detail: `${j.provider} is working (Claude Haiku)` });
  const t0 = performance.now();
  try {
    const out =
      j.service === "extract"
        ? (await doExtract(j.provider as "scout" | "hazy", j.input as { url: string; instructions?: string })).result
        : (await doTranslate(j.input as { text: string; targetLanguage: string })).result;
    const ms = Math.round(performance.now() - t0);
    update(id, { status: "delivered", result: JSON.stringify(out) }, { step: "delivered", at: nowIso(), ms }, { workMs: ms });
  } catch (e) {
    const ms = Math.round(performance.now() - t0);
    const msg = (e as Error).message;
    update(id, { status: "error", error: `provider could not deliver: ${msg}` }, { step: "work_failed", at: nowIso(), ms, detail: msg }, { workMs: ms });
    await cancelHeld(id, `provider could not deliver: ${msg}`).catch(() => {});
  }
}

export async function checkJob(id: string, waitMs = 60_000): Promise<Job> {
  const p = work.get(id);
  if (p) await Promise.race([p, new Promise((r) => setTimeout(r, waitMs))]);
  return getJob(id);
}

export async function verifyJob(id: string): Promise<Verification> {
  await checkJob(id, 90_000);
  const j = getJob(id);
  if (j.status === "working") throw new GuardError("not_ready", "the provider has not delivered yet; call check_job again");
  if (!["delivered", "passed", "failed_verification"].includes(j.status)) {
    throw new GuardError("bad_state", `job is ${j.status}; only a delivered result can be verified`);
  }
  update(id, { status: "verifying" }, { step: "verifying", at: nowIso() });
  try {
    const v =
      j.service === "extract"
        ? await verifyExtract(j.input as { url: string; instructions?: string }, j.result)
        : await verifyTranslate(j.input as { text: string; targetLanguage: string }, j.result);
    update(
      id,
      { status: v.pass ? "passed" : "failed_verification", verification: JSON.stringify(v) },
      { step: "verified", at: nowIso(), ms: v.ms, detail: v.pass ? `pass${v.rubric.score !== null ? `, rubric ${v.rubric.score}/10` : ""}` : `fail: ${v.reasons.join("; ")}` },
      { verifyMs: v.ms },
    );
    return v;
  } catch (e) {
    update(id, { status: "delivered" }, { step: "verify_error", at: nowIso(), detail: (e as Error).message });
    throw e;
  }
}

export async function releasePayment(id: string) {
  const j = getJob(id);
  const r = row(id);
  if (j.status === "settled") throw new GuardError("already_settled", "this job is already paid");
  if (j.status !== "passed") {
    throw new GuardError("not_verified", `The key is only released after the verifier passes the result (job is ${j.status})`);
  }
  const prov = providerClient[j.provider];
  const pay = payClient(j.buyer);
  const amount = BigInt(r.price_shannons);
  // The buyer hands P to the provider; the provider settles its hold invoice with it.
  const t0 = performance.now();
  await prov.settleInvoice(r.payment_hash!, r.preimage!);
  const done = await waitPayment(pay, r.payment_hash!, ["Success", "Failed"], t0);
  if (done.payment.status !== "Success") {
    const msg = done.payment.failed_error ?? "unknown";
    update(id, { status: "error", error: `settle did not complete: ${msg}` }, { step: "settle_failed", at: nowIso(), ms: done.ms, detail: msg });
    recordPayment({ kind: "failed", flow: "job", paymentHash: r.payment_hash!, from: j.buyer, to: j.provider, amount, latencyMs: done.ms, jobId: id, status: "Failed", error: msg });
    throw new GuardError("settle_failed", `settlement failed: ${msg}`);
  }
  const fee = hexToBig(done.payment.fee);
  const learned = done.payment.payment_preimage;
  update(
    id,
    { status: "settled", preimage_public: 1, fee_shannons: fee.toString() },
    { step: "settled", at: nowIso(), ms: done.ms, detail: `${j.buyer === "kai" ? "Kai" : "Ava"}'s payment Success; preimage on the payment ${learned === r.preimage ? "matches P" : "differs"}` },
    { settleMs: done.ms },
  );
  recordPayment({ kind: "settled", flow: "job", paymentHash: r.payment_hash!, from: j.buyer, to: j.provider, amount, fee, latencyMs: done.ms, jobId: id, status: "Success" });
  return { jobId: id, status: "settled", paymentHash: r.payment_hash, preimage: r.preimage, preimageMatches: learned === r.preimage, settleMs: done.ms, feeCkb: money(fee).ckb, paidCkb: money(amount).ckb };
}

async function cancelHeld(id: string, reason: string) {
  const r = row(id);
  const j = toJob(r);
  const prov = providerClient[j.provider];
  const pay = payClient(j.buyer);
  const amount = BigInt(r.price_shannons);
  const t0 = performance.now();
  await prov.cancelInvoice(r.payment_hash!);
  const done = await waitPayment(pay, r.payment_hash!, ["Failed", "Success"], t0);
  if (done.payment.status === "Success") throw new GuardError("already_settled", "the payment had already settled");
  const failedError = done.payment.failed_error ?? null;
  update(
    id,
    { status: "cancelled", error: j.status === "error" ? r.error : null },
    { step: "cancelled", at: nowIso(), ms: done.ms, detail: `${failedError ?? "Failed"}; ${money(amount).ckb} CKB back to ${j.buyer === "kai" ? "Kai" : "Ava"}. Reason: ${reason}` },
    { cancelMs: done.ms },
  );
  recordPayment({ kind: "cancelled", flow: "job", paymentHash: r.payment_hash!, from: j.buyer, to: j.provider, amount, fee: 0n, latencyMs: done.ms, jobId: id, status: "Failed", error: failedError });
  return { jobId: id, status: "cancelled", paymentHash: r.payment_hash, cancelMs: done.ms, refundedCkb: money(amount).ckb, failedError, reason };
}

export async function withholdPayment(id: string, reason: string) {
  const j = getJob(id);
  if (j.status === "settled") throw new GuardError("already_settled", "this job is already paid; nothing to withhold");
  if (j.status === "cancelled") throw new GuardError("already_cancelled", "this job was already cancelled and refunded");
  if (["opening", "error"].includes(j.status) && !j.invoice) throw new GuardError("bad_state", `job is ${j.status}; nothing is held`);
  // Ava keeps P. The provider cancels its held invoice (it can never settle without P), and the money flows back.
  return cancelHeld(id, reason || "verification failed");
}

/** Cancel every job that still holds money (used before revoke and on restart). */
export async function cancelAllHeld(reason: string, buyer?: BuyerId): Promise<number> {
  const q = "SELECT id FROM jobs WHERE status IN ('held','working','delivered','verifying','passed','failed_verification','opening')";
  const open = (buyer ? db.prepare(`${q} AND buyer = ?`).all(buyer) : db.prepare(q).all()) as { id: string }[];
  let n = 0;
  for (const { id } of open) {
    try {
      await cancelHeld(id, reason);
      n++;
    } catch (e) {
      update(id, { status: "error", error: (e as Error).message }, { step: "cancel_failed", at: nowIso(), detail: (e as Error).message });
    }
  }
  return n;
}

/** Jobs nobody decided on within 10 minutes are withheld (money back to Ava). */
export function startJobReaper(): void {
  setInterval(async () => {
    const cutoff = new Date(Date.now() - 10 * 60_000).toISOString();
    const stale = db
      .prepare("SELECT id FROM jobs WHERE status IN ('held','delivered','passed','failed_verification') AND updated_at < ?")
      .all(cutoff) as { id: string }[];
    for (const { id } of stale) await cancelHeld(id, "no decision within 10 minutes").catch((e) => console.error("reaper", id, (e as Error).message));
  }, 60_000).unref();
}
