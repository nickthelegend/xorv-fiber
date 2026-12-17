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
import { ownerAddress, ownerLock, signFundingTx } from "../owner.js";
import { outputsToLockCkb, txStatus } from "../ckb/chain.js";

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
    closeTo: await ownerAddress().catch(() => null),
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
export async function initBudget(): Promise<void> {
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
  if (row) {
    const c = await budgetChannel(row);
    if (statusFor(c, row) === "active") auth.enableAva();
  }
  void watchLoop();
}

let lastStatus = "";
async function watchLoop(): Promise<void> {
  for (;;) {
    try {
      const row = currentRow();
      if (row) {
        invalidateChannels();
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

export async function openOwnerFundedChannel(amountCkb: number): Promise<{ channelId: string; fundingTx: string; openMs: number }> {
  if (!(amountCkb >= 100 && amountCkb <= 1000)) throw new GuardError("bad_amount", "amountCkb must be 100–1000");
  const min = await hubAutoAcceptMinCkb().catch(() => null);
  if (min !== null && amountCkb - CHANNEL_RESERVE_CKB < min) {
    throw new GuardError(
      "below_hub_minimum",
      `${HUB.name} auto-accepts channels with at least ${min} CKB spendable; ${amountCkb} CKB leaves ${amountCkb - CHANNEL_RESERVE_CKB} after the ${CHANNEL_RESERVE_CKB} CKB reserve. Use at least ${min + CHANNEL_RESERVE_CKB} CKB.`,
    );
  }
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
  return { channelId: sub.channel_id ?? opened.channel_id, fundingTx: sub.funding_tx_hash, openMs };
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
    "INSERT INTO budget_channels(channel_id, funded_by, funding_amount_shannons, funding_tx, close_to, status, opened_at, is_current) VALUES(?,?,?,?,?,?,?,1)",
  ).run(r.channelId, "owner", ckbToShannons(amountCkb).toString(), r.fundingTx, await ownerAddress(), "opening", nowIso());
  // a new budget is a new grant from the owner: Ava gets a fresh token once the channel is ready (watchLoop)
  auth.avaRevokedAt = null;
  lastStatus = "";
  bus.publish({ type: "budget", data: await getBudget() });
  return { channelId: r.channelId, status: "opening", fundingTx: r.fundingTx, fundingTxUrl: txUrl(r.fundingTx), openMs: r.openMs };
}

/** Cooperative close with close_script = owner's lock; waits up to `waitMs` for the close tx hash. */
export async function closeToOwner(channelId: string, waitMs = 60_000) {
  const lock = await ownerLock();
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
  return { channelId, closeTo: await ownerAddress(), closeTx, closeTxUrl: closeTx ? txUrl(closeTx) : null, leftoverCkb: money(leftover).ckb, toOwnerCkb, shutdownMs, closeTxMs };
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
  const tokenRevokedAt = auth.revokeAva();
  if (target === row?.channel_id) db.prepare("UPDATE budget_channels SET status = 'closing' WHERE channel_id = ?").run(target);
  await beforeRevoke(); // cancel held jobs and stop subscriptions so no TLC blocks the close
  const r = await closeToOwner(target);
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
