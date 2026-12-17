// Ava's budget IS a channel: Ava can only spend what is in her outbound channel to bottle (hard cap), plus the app's
// per-job and daily caps (soft). The owner funds it from the owner's address (fnn external funding) and revokes it by
// closing it: the channel's shutdown/close script is the owner's lock, so the leftover lands at the owner's address.
// Revoke also stops Ava's Biscuit payment token, so her runtime cannot call send_payment on the node any more.

import { CONFIG, HUB, txUrl } from "../config.js";
import { auth } from "../auth/biscuit.js";
import { bus } from "../bus.js";
import { db, kvGet, kvSet, nowIso, recordOnchain } from "../db.js";
import { bigToHex, ckbToShannons, hexToBig, money } from "../fiber/amount.js";
import { outpointTxHash } from "../fiber/client.js";
import type { Channel } from "../fiber/types.js";
import { avaOwner, avaView } from "../nodes.js";
import { invalidateChannels, rawChannels } from "../channels.js";
import { ccc } from "@ckb-ccc/core";
import type { CkbTransaction, Script } from "../fiber/types.js";
import { ownerLock, signFundingTx } from "../owner.js";
import { addressToScript, cellsCapacityCkb, outputsToLockCkb, scriptToAddress, txStatus } from "../ckb/chain.js";
import { anyToCccTx, cccClient, isSecpLock, lockArgsFromPubkey, toCccScript, toCccTx } from "../ckb/ccc.js";

interface BudgetRow {
  channel_id: string;
  funded_by: "owner" | "node";
  funding_amount_shannons: string;
  funding_tx: string | null;
  close_tx: string | null;
  close_to: string | null;
  status: string;
  opened_at: string;
  closed_at: string | null;
  is_current: number;
  owner_lock: string | null; // JSON Script the channel was opened with: funding + shutdown script, and where revoke sends the leftover
  owner_kind: "server" | "browser" | null;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class GuardError extends Error {
  constructor(public code: string, message: string) {
    super(message);
    this.name = "GuardError";
  }
}

function currentRow(): BudgetRow | undefined {
  return db.prepare("SELECT * FROM budget_channels WHERE is_current = 1").get() as BudgetRow | undefined;
}

function rowByChannel(channelId: string): BudgetRow | undefined {
  return db.prepare("SELECT * FROM budget_channels WHERE channel_id = ?").get(channelId) as BudgetRow | undefined;
}

/** The owner lock stored with the channel. Revoke always closes to this, never to a server default. */
function rowLock(row: BudgetRow): Script {
  const lock = row.owner_lock ? (JSON.parse(row.owner_lock) as Script) : null;
  if (!isSecpLock(lock)) throw new GuardError("no_owner_lock", `No owner lock is recorded for channel ${row.channel_id}; refusing to guess where the leftover should go.`);
  return lock;
}

function rowOwnerAddress(row: BudgetRow | undefined): string | null {
  try {
    return row ? scriptToAddress(rowLock(row)) : null;
  } catch {
    return null;
  }
}

export function todayStartIso(): string {
  const d = new Date();
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())).toISOString();
}

/** Spent today = settled jobs + atomic buys + keysends, plus money held in open jobs right now. */
export function spentTodayShannons(): bigint {
  const paid = db
    .prepare("SELECT amount_shannons FROM payments WHERE from_agent = 'ava' AND kind IN ('settled','paid','keysend') AND at >= ?")
    .all(todayStartIso()) as { amount_shannons: string }[];
  const held = db
    .prepare("SELECT price_shannons FROM jobs WHERE status IN ('held','working','delivered','verifying','passed','failed_verification')")
    .all() as { price_shannons: string }[];
  return [...paid.map((r) => r.amount_shannons), ...held.map((r) => r.price_shannons)].reduce((s, v) => s + BigInt(v), 0n);
}

function statusFor(c: Channel | undefined, row: BudgetRow): string {
  if (!c) return row.status === "revoked" ? "revoked" : row.status;
  const s = c.state.state_name;
  if (s === "ChannelReady") return "active";
  if (s === "ShuttingDown") return "closing";
  if (s === "Closed") return "revoked";
  return "opening";
}

async function budgetChannel(row: BudgetRow): Promise<Channel | undefined> {
  const all = await rawChannels("ava", true, 1500);
  return all.find((c) => c.channel_id === row.channel_id);
}

export async function getBudget() {
  const row = currentRow();
  const history = (db.prepare("SELECT * FROM budget_channels ORDER BY opened_at DESC LIMIT 20").all() as unknown as BudgetRow[]).map((r) => ({
    channelId: r.channel_id,
    status: r.status,
    fundedBy: r.funded_by,
    ownerKind: r.owner_kind,
    closeTo: rowOwnerAddress(r),
    fundingTx: r.funding_tx,
    fundingTxUrl: r.funding_tx ? txUrl(r.funding_tx) : null,
    closeTx: r.close_tx,
    closeTxUrl: r.close_tx ? txUrl(r.close_tx) : null,
    openedAt: r.opened_at,
    closedAt: r.closed_at,
  }));
  const spent = spentTodayShannons();
  const avaTok = auth.describe().tokens.find((t) => t.holder === "ava");
  const base = {
    perJobCapCkb: limits().perJobCapCkb,
    dailyCapCkb: limits().dailyCapCkb,
    spentTodayCkb: money(spent).ckb,
    closeTo: rowOwnerAddress(row),
    ownerKind: row?.owner_kind ?? null,
    pendingExternal: pendingView(),
    avaToken: { enabled: auth.enabled, active: auth.enabled ? auth.avaActive : null, expiresAt: avaTok?.expiresAt ?? null, revokedAt: auth.avaRevokedAt },
    history,
  };
  if (!row) {
    return { status: "none", channelId: null, fundedBy: null, fundingAmountCkb: null, spendableCkb: 0, inFlightCkb: 0, fundingTx: null, fundingTxUrl: null, closeTx: null, closeTxUrl: null, ...base };
  }
  const c = await budgetChannel(row);
  const status = statusFor(c, row);
  const fundingTx = row.funding_tx ?? outpointTxHash(c?.channel_outpoint ?? null);
  const closeTx = c?.shutdown_transaction_hash ?? row.close_tx;
  return {
    status,
    channelId: row.channel_id,
    fundedBy: row.funded_by,
    fundingAmountCkb: money(BigInt(row.funding_amount_shannons)).ckb,
    spendableCkb: status === "active" && c ? money(hexToBig(c.local_balance)).ckb : 0,
    inFlightCkb: c ? money(hexToBig(c.offered_tlc_balance)).ckb : 0,
    fundingTx,
    fundingTxUrl: fundingTx ? txUrl(fundingTx) : null,
    closeTx: closeTx ?? null,
    closeTxUrl: closeTx ? txUrl(closeTx) : null,
    ...base,
  };
}

/** Throws a GuardError (shown to Ava and in chat) unless Ava may spend `amount` now. */
/** Spend caps. The owner can lower them (or restore them) at run time; the server config is the ceiling. */
export function limits(): { perJobCapCkb: number; dailyCapCkb: number; ceiling: { perJobCapCkb: number; dailyCapCkb: number } } {
  const j = Number(kvGet("perJobCapCkb"));
  const d = Number(kvGet("dailyCapCkb"));
  return {
    perJobCapCkb: j > 0 ? Math.min(j, CONFIG.perJobCapCkb) : CONFIG.perJobCapCkb,
    dailyCapCkb: d > 0 ? Math.min(d, CONFIG.dailyCapCkb) : CONFIG.dailyCapCkb,
    ceiling: { perJobCapCkb: CONFIG.perJobCapCkb, dailyCapCkb: CONFIG.dailyCapCkb },
  };
}

export async function setLimits(p: { perJobCapCkb?: unknown; dailyCapCkb?: unknown }) {
  const check = (v: unknown, name: string, max: number) => {
    if (v === undefined) return null;
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0.001 || v > max) throw new GuardError("bad_limit", `${name} must be a number from 0.001 to ${max} CKB`);
    return v;
  };
  const j = check(p.perJobCapCkb, "perJobCapCkb", CONFIG.perJobCapCkb);
  const d = check(p.dailyCapCkb, "dailyCapCkb", CONFIG.dailyCapCkb);
  if (j === null && d === null) throw new GuardError("bad_limit", "send perJobCapCkb and/or dailyCapCkb");
  if (j !== null) kvSet("perJobCapCkb", String(j));
  if (d !== null) kvSet("dailyCapCkb", String(d));
  const b = await getBudget();
  bus.publish({ type: "budget", data: b });
  return limits();
}

export async function spendGuard(amount: bigint, kind: "job" | "buy" | "tick"): Promise<void> {
  const row = currentRow();
  if (!row) throw new GuardError("no_budget", "Ava has no budget channel. The owner has to open one first.");
  const c = await budgetChannel(row);
  const status = statusFor(c, row);
  if (status !== "active") throw new GuardError("budget_" + status, `Ava's budget channel is ${status}; she cannot pay.`);
  if (auth.enabled && !auth.avaActive) throw new GuardError("token_revoked", "Ava's payment token was revoked by the owner.");
  const lim = limits();
  if (kind !== "tick" && amount > ckbToShannons(lim.perJobCapCkb)) {
    throw new GuardError("over_job_cap", `${money(amount).ckb} CKB is above the per-job cap of ${lim.perJobCapCkb} CKB set by the owner.`);
  }
  const spent = spentTodayShannons();
  if (spent + amount > ckbToShannons(lim.dailyCapCkb)) {
    throw new GuardError("over_daily_cap", `Today's spend would reach ${money(spent + amount).ckb} CKB, above the daily cap of ${lim.dailyCapCkb} CKB. Try again tomorrow (UTC).`);
  }
  const local = c ? hexToBig(c.local_balance) : 0n;
  const fee = amount / 500n + 1n; // 0.2% headroom for routing fees
  if (amount + fee > local) {
    throw new GuardError("over_channel_balance", `The budget channel holds ${money(local).ckb} CKB; ${money(amount).ckb} CKB plus fees does not fit.`);
  }
}

/** On start: adopt Ava's existing channel to bottle as the budget if none is recorded; turn on Ava's token if active. */
export async function initBudget(opts: { watch?: boolean } = {}): Promise<void> {
  let row = currentRow();
  if (!row) {
    const chans = (await avaView.listChannels()).channels.filter((c) => c.pubkey === HUB.pubkey && c.state.state_name === "ChannelReady");
    chans.sort((a, b) => Number(hexToBig(b.local_balance) - hexToBig(a.local_balance)));
    const c = chans[0];
    if (c) {
      const local = hexToBig(c.local_balance);
      db.prepare(
        "INSERT OR IGNORE INTO budget_channels(channel_id, funded_by, funding_amount_shannons, funding_tx, status, opened_at, is_current) VALUES(?,?,?,?,?,?,1)",
      ).run(c.channel_id, "node", local.toString(), outpointTxHash(c.channel_outpoint), "active", nowIso());
      row = currentRow();
    }
  }
  await backfillOwnerLocks();
  if (row) {
    const c = await budgetChannel(row);
    if (statusFor(c, row) === "active") auth.enableAva();
  }
  if (opts.watch !== false) void watchLoop();
}

/** Rows written before owner locks were stored were all opened (or adopted) by the operator's server key. */
async function backfillOwnerLocks(): Promise<void> {
  const n = (db.prepare("SELECT COUNT(*) AS n FROM budget_channels WHERE owner_lock IS NULL").get() as { n: number }).n;
  if (!n) return;
  const lock = await ownerLock();
  db.prepare("UPDATE budget_channels SET owner_lock = ?, owner_kind = 'server', close_to = COALESCE(close_to, ?) WHERE owner_lock IS NULL").run(JSON.stringify(lock), scriptToAddress(lock));
}

let lastStatus = "";
async function watchLoop(): Promise<void> {
  for (;;) {
    try {
      invalidateChannels();
      await advancePending();
      await settleClosing();
      const row = currentRow();
      if (row) {
        const c = await budgetChannel(row);
        const status = statusFor(c, row);
        if (status === "active" && row.status !== "active" && !auth.avaRevokedAt) {
          db.prepare("UPDATE budget_channels SET status = 'active' WHERE channel_id = ?").run(row.channel_id);
          auth.enableAva();
        }
        if (c?.shutdown_transaction_hash && !row.close_tx) {
          db.prepare("UPDATE budget_channels SET close_tx = ? WHERE channel_id = ?").run(c.shutdown_transaction_hash, row.channel_id);
          recordOnchain(c.shutdown_transaction_hash, "budget channel close → owner");
        }
        if (status === "revoked" && row.status !== "revoked") {
          db.prepare("UPDATE budget_channels SET status = 'revoked', closed_at = ? WHERE channel_id = ?").run(nowIso(), row.channel_id);
        }
        const key = `${row.channel_id}:${status}:${c?.shutdown_transaction_hash ?? ""}`;
        if (key !== lastStatus) {
          lastStatus = key;
          bus.publish({ type: "budget", data: await getBudget() });
        }
      }
    } catch (e) {
      console.error("budget watch:", (e as Error).message);
    }
    await sleep(5000);
  }
}

/** A browser-funded channel waits (is_current = 0, status opening) until ChannelReady, then takes over as Ava's budget. */
async function advancePending(): Promise<void> {
  const rows = db.prepare("SELECT * FROM budget_channels WHERE is_current = 0 AND status = 'opening'").all() as unknown as BudgetRow[];
  for (const r of rows) {
    const c = await budgetChannel(r);
    if (c?.state.state_name === "ChannelReady") {
      await handover(r);
    } else if (c?.state.state_name === "Closed" || (!c && Date.now() - Date.parse(r.opened_at) > 15 * 60_000)) {
      db.prepare("UPDATE budget_channels SET status = 'failed', closed_at = ? WHERE channel_id = ?").run(nowIso(), r.channel_id);
      bus.publish({ type: "budget", data: await getBudget() });
    }
  }
}

/** The new owner's channel becomes Ava's budget; the previous budget channel is closed to ITS owner's lock. */
async function handover(next: BudgetRow): Promise<void> {
  const prev = currentRow();
  db.prepare("UPDATE budget_channels SET is_current = 0").run();
  db.prepare("UPDATE budget_channels SET is_current = 1, status = 'active' WHERE channel_id = ?").run(next.channel_id);
  auth.avaRevokedAt = null;
  auth.enableAva();
  lastStatus = "";
  console.log(`budget handover → ${next.channel_id} (${next.owner_kind} owner ${rowOwnerAddress(next)})`);
  bus.publish({ type: "budget", data: await getBudget() });
  if (prev && prev.channel_id !== next.channel_id) {
    const pc = await budgetChannel(prev);
    if (pc?.state.state_name === "ChannelReady") {
      db.prepare("UPDATE budget_channels SET status = 'closing' WHERE channel_id = ?").run(prev.channel_id);
      await beforeRevoke();
      await closeToOwner(prev.channel_id, rowLock(prev)).catch((e) => console.error(`handover close of ${prev.channel_id}:`, (e as Error).message));
    } else if (prev.status === "active" || prev.status === "opening") {
      db.prepare("UPDATE budget_channels SET status = ? WHERE channel_id = ?").run(pc?.state.state_name === "Closed" ? "revoked" : "closing", prev.channel_id);
    }
    bus.publish({ type: "budget", data: await getBudget() });
  }
}

/** Earlier budget channels that are closing: record their close tx and mark them revoked once closed. */
async function settleClosing(): Promise<void> {
  const rows = db.prepare("SELECT * FROM budget_channels WHERE is_current = 0 AND status = 'closing'").all() as unknown as BudgetRow[];
  for (const r of rows) {
    const c = await budgetChannel(r);
    if (c?.shutdown_transaction_hash && !r.close_tx) {
      db.prepare("UPDATE budget_channels SET close_tx = ? WHERE channel_id = ?").run(c.shutdown_transaction_hash, r.channel_id);
      recordOnchain(c.shutdown_transaction_hash, `budget channel ${r.channel_id.slice(0, 10)}… closed → its owner`);
    }
    if (c?.state.state_name === "Closed") db.prepare("UPDATE budget_channels SET status = 'revoked', closed_at = ? WHERE channel_id = ?").run(nowIso(), r.channel_id);
  }
}

/** Opens a public channel Ava ↔ bottle funded from the owner's address. Returns once the funding tx is submitted. */
/** 100 CKB of every V2 channel is reserve; the hub auto-accepts only when funding minus reserve reaches its advertised minimum. */
const CHANNEL_RESERVE_CKB = 100;

export async function hubAutoAcceptMinCkb(): Promise<number | null> {
  let after: string | undefined;
  for (let page = 0; page < 10; page++) {
    const r = await avaView.graphNodes({ limit: "0x200", ...(after ? { after } : {}) });
    const n = r.nodes.find((x) => x.pubkey === HUB.pubkey);
    if (n) return Number(hexToBig(n.auto_accept_min_ckb_funding_amount)) / 1e8;
    if (!r.last_cursor || r.nodes.length === 0) return null;
    after = r.last_cursor;
  }
  return null;
}

async function checkAmount(amountCkb: number): Promise<void> {
  if (!(amountCkb >= 100 && amountCkb <= 1000)) throw new GuardError("bad_amount", "amountCkb must be 100–1000");
  const min = await hubAutoAcceptMinCkb().catch(() => null);
  if (min !== null && amountCkb - CHANNEL_RESERVE_CKB < min) {
    throw new GuardError(
      "below_hub_minimum",
      `${HUB.name} auto-accepts channels with at least ${min} CKB spendable; ${amountCkb} CKB leaves ${amountCkb - CHANNEL_RESERVE_CKB} after the ${CHANNEL_RESERVE_CKB} CKB reserve. Use at least ${min + CHANNEL_RESERVE_CKB} CKB.`,
    );
  }
}

/** Operator path: the server-held owner key funds and signs. */
export async function openOwnerFundedChannel(amountCkb: number): Promise<{ channelId: string; fundingTx: string; openMs: number; ownerLock: Script }> {
  await checkAmount(amountCkb);
  const lock = await ownerLock();
  const t0 = performance.now();
  const opened = await avaOwner.openChannelWithExternalFunding({
    pubkey: HUB.pubkey,
    funding_amount: bigToHex(ckbToShannons(amountCkb)),
    public: true,
    shutdown_script: lock,
    funding_lock_script: lock,
  });
  const signed = await signFundingTx(opened.unsigned_funding_tx);
  const sub = await avaOwner.submitSignedFundingTx(opened.channel_id, signed);
  const openMs = Math.round(performance.now() - t0);
  recordOnchain(sub.funding_tx_hash, `owner-funded channel ${opened.channel_id.slice(0, 10)}… (Ava ↔ bottle)`);
  invalidateChannels();
  return { channelId: sub.channel_id ?? opened.channel_id, fundingTx: sub.funding_tx_hash, openMs, ownerLock: lock };
}

export async function openBudget(amountCkb: number) {
  const row = currentRow();
  if (row) {
    const c = await budgetChannel(row);
    const st = statusFor(c, row);
    if (st === "active" || st === "opening") throw new GuardError("budget_exists", `Ava already has a budget channel (${st}). Revoke it first.`);
  }
  const r = await openOwnerFundedChannel(amountCkb);
  db.prepare("UPDATE budget_channels SET is_current = 0").run();
  db.prepare(
    "INSERT INTO budget_channels(channel_id, funded_by, funding_amount_shannons, funding_tx, close_to, status, opened_at, is_current, owner_lock, owner_kind) VALUES(?,?,?,?,?,?,?,1,?,?)",
  ).run(r.channelId, "owner", ckbToShannons(amountCkb).toString(), r.fundingTx, scriptToAddress(r.ownerLock), "opening", nowIso(), JSON.stringify(r.ownerLock), "server");
  // a new budget is a new grant from the owner: Ava gets a fresh token once the channel is ready (watchLoop)
  auth.avaRevokedAt = null;
  lastStatus = "";
  bus.publish({ type: "budget", data: await getBudget() });
  return { channelId: r.channelId, status: "opening", fundingTx: r.fundingTx, fundingTxUrl: txUrl(r.fundingTx), openMs: r.openMs };
}

/** Cooperative close with close_script = owner's lock; waits up to `waitMs` for the close tx hash. */
export async function closeToOwner(channelId: string, lock: Script, waitMs = 60_000) {
  if (!isSecpLock(lock)) throw new GuardError("no_owner_lock", "close needs the owner's secp256k1 lock");
  const before = (await avaOwner.listChannels({ include_closed: true })).channels.find((c) => c.channel_id === channelId);
  if (!before) throw new GuardError("not_found", `Ava's node has no channel ${channelId}`);
  const leftover = hexToBig(before.local_balance);
  const t0 = performance.now();
  await avaOwner.shutdownChannel({ channel_id: channelId, close_script: lock, fee_rate: "0x3e8" });
  const shutdownMs = Math.round(performance.now() - t0);
  let closeTx: string | null = null;
  let closeTxMs: number | null = null;
  const deadline = performance.now() + waitMs;
  while (performance.now() < deadline) {
    const c = (await avaOwner.listChannels({ include_closed: true })).channels.find((x) => x.channel_id === channelId);
    if (c?.shutdown_transaction_hash) {
      closeTx = c.shutdown_transaction_hash;
      closeTxMs = Math.round(performance.now() - t0);
      break;
    }
    await sleep(250);
  }
  if (closeTx) {
    recordOnchain(closeTx, `channel ${channelId.slice(0, 10)}… closed → owner`);
    db.prepare("UPDATE budget_channels SET close_tx = ? WHERE channel_id = ?").run(closeTx, channelId);
  }
  invalidateChannels();
  // what actually lands at the owner's address: Ava's balance + her side's reserve - the close fee (read from the close tx)
  let toOwnerCkb: number | null = null;
  for (let i = 0; closeTx && toOwnerCkb === null && i < 8; i++) {
    toOwnerCkb = await outputsToLockCkb(closeTx, lock);
    if (toOwnerCkb === null) await sleep(1000);
  }
  return { channelId, closeTo: scriptToAddress(lock), closeTx, closeTxUrl: closeTx ? txUrl(closeTx) : null, leftoverCkb: money(leftover).ckb, toOwnerCkb, shutdownMs, closeTxMs };
}

type BeforeRevoke = () => Promise<void>;
let beforeRevoke: BeforeRevoke = async () => {};
export function setBeforeRevoke(fn: BeforeRevoke): void {
  beforeRevoke = fn;
}

export async function revokeBudget(channelId?: string) {
  const row = currentRow();
  const target = channelId ?? row?.channel_id;
  if (!target) throw new GuardError("no_budget", "There is no budget channel to revoke.");
  const targetRow = rowByChannel(target);
  if (!targetRow) throw new GuardError("not_found", `${target} is not one of Ava's budget channels.`);
  const lock = rowLock(targetRow);
  const tokenRevokedAt = auth.revokeAva();
  if (target === row?.channel_id) db.prepare("UPDATE budget_channels SET status = 'closing' WHERE channel_id = ?").run(target);
  await beforeRevoke(); // cancel held jobs and stop subscriptions so no TLC blocks the close
  const r = await closeToOwner(target, lock);
  lastStatus = "";
  bus.publish({ type: "budget", data: await getBudget() });
  return { ...r, status: r.closeTx ? "closing" : "closing", tokenRevokedAt };
}

/** Background: wait for a close tx to commit, then mark it. */
export async function waitCommitted(txHash: string, timeoutMs = 10 * 60_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const s = await txStatus(txHash).catch(() => "unknown" as const);
    if (s === "committed" || Date.now() > deadline) return s;
    await sleep(4000);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Browser-held owner key: the server never sees it.
//   1. prepare: Ava's node calls open_channel_with_external_funding with funding_lock_script = shutdown_script =
//      the owner's lock and returns the unsigned funding tx + the exact sighash message the owner signs.
//   2. the owner's browser signs its own inputs (CCC SignerCkbPrivateKey.signOnlyTransaction, or raw secp256k1).
//   3. submit: the server checks that nothing but witnesses changed and calls submit_signed_funding_tx.
//   4. once ChannelReady the channel becomes Ava's budget (handover); revoke closes it to that owner's lock.
// ---------------------------------------------------------------------------------------------------------------

interface PendingExternal {
  channelId: string;
  unsigned: CkbTransaction; // with the owner's 65-byte witness placeholder in place
  txHash: string;
  ownerLock: Script;
  amountCkb: number;
  witnessIndex: number;
  createdAt: number;
  expiresAt: number;
}

let pending: PendingExternal | null = null;
const PREPARE_TTL_MS = 280_000; // fnn aborts after external_funding_timeout_seconds (300 s)

function pendingLive(): PendingExternal | null {
  if (pending && Date.now() > pending.expiresAt) pending = null;
  return pending;
}

function pendingView() {
  const p = pendingLive();
  return p ? { channelId: p.channelId, ownerAddress: scriptToAddress(p.ownerLock), amountCkb: p.amountCkb, expiresAt: new Date(p.expiresAt).toISOString() } : null;
}

function parseOwnerLock(body: { ownerLock?: unknown; ownerAddress?: unknown }): Script {
  let lock: Script | null = null;
  if (typeof body.ownerAddress === "string" && body.ownerAddress) {
    try {
      lock = addressToScript(body.ownerAddress.trim());
    } catch (e) {
      throw new GuardError("bad_owner_lock", `ownerAddress is not a CKB address: ${(e as Error).message}`);
    }
  } else if (body.ownerLock && typeof body.ownerLock === "object") {
    const o = body.ownerLock as Record<string, unknown>;
    const code_hash = String(o.code_hash ?? o.codeHash ?? "").toLowerCase();
    const hash_type = String(o.hash_type ?? o.hashType ?? "");
    const args = String(o.args ?? "").toLowerCase();
    lock = { code_hash, hash_type: hash_type as Script["hash_type"], args };
  }
  if (!isSecpLock(lock)) {
    throw new GuardError(
      "bad_owner_lock",
      "ownerLock must be a secp256k1_blake160 lock {code_hash: 0x9bd7e06f…3cce8, hash_type: \"type\", args: 20-byte hex} (or send ownerAddress). fnn accepts only that lock as a close script.",
    );
  }
  return lock;
}

export async function prepareExternal(body: { ownerLock?: unknown; ownerAddress?: unknown; amountCkb?: unknown }) {
  const lock = parseOwnerLock(body);
  const amountCkb = body.amountCkb === undefined ? 500 : Number(body.amountCkb);
  await checkAmount(amountCkb);
  const p = pendingLive();
  if (p) throw new GuardError("prepare_pending", `Another owner is signing a funding tx right now; try again in ${Math.ceil((p.expiresAt - Date.now()) / 1000)} s.`);
  const opening = db.prepare("SELECT channel_id FROM budget_channels WHERE is_current = 0 AND status = 'opening'").get();
  if (opening) throw new GuardError("budget_opening", "A new budget channel is already opening; try again in about a minute.");
  const have = await cellsCapacityCkb(lock).catch(() => null);
  if (have !== null && have < amountCkb + 62) {
    throw new GuardError(
      "insufficient_funds",
      `The owner address holds ${have} CKB; funding ${amountCkb} CKB needs at least ${amountCkb + 62} (amount + a 61 CKB change cell + fee). Claim testnet CKB with POST /api/faucet and wait for it to land.`,
    );
  }
  const t0 = performance.now();
  const opened = await avaOwner.openChannelWithExternalFunding({
    pubkey: HUB.pubkey,
    funding_amount: bigToHex(ckbToShannons(amountCkb)),
    public: true,
    shutdown_script: lock,
    funding_lock_script: lock,
  });
  const openMs = Math.round(performance.now() - t0);
  let tx: ccc.Transaction;
  let info: { message: string; position: number } | undefined;
  const ownerInputs: number[] = [];
  try {
    tx = ccc.Transaction.from(toCccTx(opened.unsigned_funding_tx));
    await tx.prepareSighashAllWitness(toCccScript(lock), 65, cccClient());
    info = await tx.getSignHashInfo(toCccScript(lock), cccClient());
    for (const [i, input] of tx.inputs.entries()) {
      await input.completeExtraInfos(cccClient());
      if (input.cellOutput && ccc.Script.from(input.cellOutput.lock).eq(toCccScript(lock))) ownerInputs.push(i);
    }
  } catch (e) {
    await avaOwner.abandonChannel(opened.channel_id).catch(() => {});
    throw new GuardError("prepare_failed", `could not read the funding tx inputs: ${(e as Error).message}`);
  }
  if (!info) {
    await avaOwner.abandonChannel(opened.channel_id).catch(() => {});
    throw new GuardError("no_owner_inputs", "The funding tx has no input locked by the owner's lock.");
  }
  const unsignedCcc = cccTxJson(tx);
  const unsigned: CkbTransaction = { ...opened.unsigned_funding_tx, witnesses: unsignedCcc.witnesses } as CkbTransaction;
  const now = Date.now();
  pending = { channelId: opened.channel_id, unsigned, txHash: tx.hash(), ownerLock: lock, amountCkb, witnessIndex: info.position, createdAt: now, expiresAt: now + PREPARE_TTL_MS };
  return {
    channelId: opened.channel_id,
    amountCkb,
    ownerLock: lock,
    ownerAddress: scriptToAddress(lock),
    expiresAt: new Date(pending.expiresAt).toISOString(),
    expiresInS: Math.floor(PREPARE_TTL_MS / 1000),
    txHash: pending.txHash,
    unsignedTx: unsigned,
    unsignedTxCcc: unsignedCcc,
    sign: {
      scheme: "secp256k1_blake160_sighash_all",
      message: info.message,
      witnessIndex: info.position,
      ownerInputs,
      howTo:
        "With CCC: tx = ccc.Transaction.from(unsignedTxCcc); signed = await new ccc.SignerCkbPrivateKey(client, key).signOnlyTransaction(tx); POST /api/budget/external/submit {channelId, signedTx: {witnesses: signed.witnesses}}. Raw: sign `message` (32 bytes, no extra hashing) with recoverable secp256k1, put r|s|v (65 bytes) into WitnessArgs.lock of witnesses[witnessIndex]. Only witnesses may change.",
    },
    prepareMs: openMs,
  };
}

function cccTxJson(tx: ccc.Transaction) {
  return {
    version: ccc.numToHex(tx.version),
    cellDeps: tx.cellDeps.map((d) => ({ outPoint: { txHash: d.outPoint.txHash, index: ccc.numToHex(d.outPoint.index) }, depType: d.depType })),
    headerDeps: [...tx.headerDeps],
    inputs: tx.inputs.map((i) => ({ previousOutput: { txHash: i.previousOutput.txHash, index: ccc.numToHex(i.previousOutput.index) }, since: ccc.numToHex(i.since) })),
    outputs: tx.outputs.map((o) => ({
      capacity: ccc.numToHex(o.capacity),
      lock: { codeHash: o.lock.codeHash, hashType: o.lock.hashType, args: o.lock.args },
      type: o.type ? { codeHash: o.type.codeHash, hashType: o.type.hashType, args: o.type.args } : undefined,
    })),
    outputsData: [...tx.outputsData],
    witnesses: tx.witnesses.map((w) => ccc.hexFrom(w)),
  };
}

export async function submitExternal(body: { channelId?: unknown; signedTx?: unknown }) {
  const p = pendingLive();
  if (!p) throw new GuardError("prepare_expired", "No prepared funding tx is waiting (it expires after about 4.5 minutes). Call /api/budget/external/prepare again.");
  if (body.channelId !== undefined && body.channelId !== p.channelId) throw new GuardError("wrong_channel", `The prepared channel is ${p.channelId}.`);
  if (!body.signedTx || typeof body.signedTx !== "object") throw new GuardError("bad_input", "signedTx is required (the prepared tx with the owner's witness filled in; {witnesses} alone is enough)");
  const st = body.signedTx as Record<string, unknown>;
  let witnesses: string[];
  if (Array.isArray(st.witnesses) && !("inputs" in st)) {
    witnesses = (st.witnesses as unknown[]).map((w) => ccc.hexFrom(w as ccc.BytesLike));
  } else {
    let signed: ccc.Transaction;
    try {
      signed = anyToCccTx(st);
    } catch (e) {
      throw new GuardError("bad_input", `signedTx is not a transaction: ${(e as Error).message}`);
    }
    if (signed.hash() !== p.txHash) throw new GuardError("tx_changed", "signedTx differs from the prepared tx outside the witnesses; only witnesses may change.");
    witnesses = signed.witnesses.map((w) => ccc.hexFrom(w));
  }
  if (witnesses.length !== p.unsigned.witnesses.length) throw new GuardError("tx_changed", `expected ${p.unsigned.witnesses.length} witnesses, got ${witnesses.length}`);
  let lockBytes = 0;
  let allZero = true;
  try {
    const wa = ccc.WitnessArgs.fromBytes(witnesses[p.witnessIndex]);
    const b = wa.lock ? ccc.bytesFrom(wa.lock) : new Uint8Array();
    lockBytes = b.length;
    allZero = b.every((x) => x === 0);
  } catch {
    /* handled below */
  }
  if (lockBytes !== 65 || allZero) throw new GuardError("unsigned", `witnesses[${p.witnessIndex}] has no 65-byte owner signature yet.`);
  const finalTx = { ...p.unsigned, witnesses } as CkbTransaction;
  const t0 = performance.now();
  const sub = await avaOwner.submitSignedFundingTx(p.channelId, finalTx);
  const submitMs = Math.round(performance.now() - t0);
  const channelId = sub.channel_id ?? p.channelId;
  const addr = scriptToAddress(p.ownerLock);
  db.prepare(
    "INSERT OR REPLACE INTO budget_channels(channel_id, funded_by, funding_amount_shannons, funding_tx, close_to, status, opened_at, is_current, owner_lock, owner_kind) VALUES(?,?,?,?,?,?,?,0,?,?)",
  ).run(channelId, "owner", ckbToShannons(p.amountCkb).toString(), sub.funding_tx_hash, addr, "opening", nowIso(), JSON.stringify(p.ownerLock), "browser");
  recordOnchain(sub.funding_tx_hash, `browser-owner-funded channel ${channelId.slice(0, 10)}… (Ava ↔ bottle)`);
  pending = null;
  invalidateChannels();
  bus.publish({ type: "budget", data: await getBudget() });
  return {
    channelId,
    status: "opening",
    ownerAddress: addr,
    fundingTx: sub.funding_tx_hash,
    fundingTxUrl: txUrl(sub.funding_tx_hash),
    submitMs,
    note: "When the channel is ready (about a minute) it becomes Ava's budget and the previous budget channel is closed to its own owner.",
  };
}

/** Revoke proof from a browser owner: a CKB secp256k1 message signature over `xorv:revoke:<channelId>:<unixSeconds>`. */
export function verifyRevokeProof(channelId: string | undefined, proof: unknown): string {
  const target = channelId ?? currentRow()?.channel_id;
  if (!target) throw new GuardError("no_budget", "There is no budget channel to revoke.");
  const row = rowByChannel(target);
  if (!row) throw new GuardError("not_found", `${target} is not one of Ava's budget channels.`);
  const pr = (proof ?? {}) as { message?: unknown; signature?: unknown; publicKey?: unknown };
  const message = String(pr.message ?? "");
  const m = /^xorv:revoke:(0x[0-9a-f]{64}):(\d{10})$/.exec(message);
  if (!m || m[1] !== target.toLowerCase()) throw new GuardError("bad_proof", `proof.message must be exactly "xorv:revoke:${target}:<unix seconds>"`);
  if (Math.abs(Date.now() / 1000 - Number(m[2])) > 600) throw new GuardError("bad_proof", "proof.message timestamp is more than 10 minutes off");
  const publicKey = String(pr.publicKey ?? "");
  const signature = String(pr.signature ?? "");
  let ok = false;
  try {
    ok = ccc.verifyMessageCkbSecp256k1(message, signature, publicKey);
  } catch {
    ok = false;
  }
  if (!ok) throw new GuardError("bad_proof", "signature does not verify (CKB secp256k1 message signature, e.g. SignerCkbPrivateKey.signMessageRaw)");
  if (lockArgsFromPubkey(publicKey) !== rowLock(row).args.toLowerCase()) throw new GuardError("bad_proof", "this key is not the owner of that channel");
  return target;
}
