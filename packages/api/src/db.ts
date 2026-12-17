// SQLite store (node:sqlite, no native addon). One file: jobs, payments, subscriptions, catalog, budget channels.

import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { CONFIG } from "./config.js";

mkdirSync(CONFIG.dataDir, { recursive: true });
export const db = new DatabaseSync(join(CONFIG.dataDir, "xorv.sqlite"));
db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");

db.exec(`
CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL, flow TEXT NOT NULL, payment_hash TEXT NOT NULL,
  from_agent TEXT NOT NULL, to_agent TEXT NOT NULL,
  amount_shannons TEXT NOT NULL, fee_shannons TEXT NOT NULL,
  latency_ms INTEGER, job_id TEXT, subscription_id TEXT, item_id TEXT,
  status TEXT, error TEXT, route TEXT, at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS payments_hash ON payments(payment_hash);
CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY, session_id TEXT, provider TEXT NOT NULL, service TEXT NOT NULL,
  input TEXT NOT NULL, price_shannons TEXT NOT NULL, status TEXT NOT NULL,
  payment_hash TEXT, preimage TEXT, preimage_public INTEGER NOT NULL DEFAULT 0,
  invoice TEXT, fee_shannons TEXT, result TEXT, verification TEXT,
  timeline TEXT NOT NULL, timings TEXT NOT NULL, error TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS subscriptions (
  id TEXT PRIMARY KEY, session_id TEXT, provider TEXT NOT NULL, url TEXT NOT NULL, status TEXT NOT NULL,
  interval_s INTEGER NOT NULL, max_updates INTEGER NOT NULL, price_shannons TEXT NOT NULL, mode TEXT NOT NULL DEFAULT 'invoice',
  updates INTEGER NOT NULL DEFAULT 0, paid_shannons TEXT NOT NULL DEFAULT '0',
  payments TEXT NOT NULL DEFAULT '[]', last_update TEXT, error TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS catalog (
  item_id TEXT PRIMARY KEY, provider TEXT NOT NULL, title TEXT NOT NULL,
  price_shannons TEXT NOT NULL, plaintext TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS budget_channels (
  channel_id TEXT PRIMARY KEY, funded_by TEXT NOT NULL, funding_amount_shannons TEXT NOT NULL,
  funding_tx TEXT, close_tx TEXT, close_to TEXT, status TEXT NOT NULL,
  opened_at TEXT NOT NULL, closed_at TEXT, is_current INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS onchain (
  tx_hash TEXT PRIMARY KEY, label TEXT NOT NULL, at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS credit_requests (
  id TEXT PRIMARY KEY, from_agent TEXT NOT NULL, to_owner TEXT NOT NULL, amount_shannons TEXT NOT NULL, note TEXT,
  invoice TEXT NOT NULL, payment_hash TEXT NOT NULL, expires_at TEXT NOT NULL, status TEXT NOT NULL,
  paid_at TEXT, latency_ms INTEGER, fee_shannons TEXT, error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
`);

// columns added after the first deploy
for (const sql of [
  "ALTER TABLE budget_channels ADD COLUMN owner_lock TEXT",
  "ALTER TABLE budget_channels ADD COLUMN owner_kind TEXT",
  "ALTER TABLE budget_channels ADD COLUMN opened_reason TEXT",
  "ALTER TABLE budget_channels ADD COLUMN ready_at TEXT",
  "ALTER TABLE budget_channels ADD COLUMN expires_at TEXT",
  "ALTER TABLE budget_channels ADD COLUMN revoked_at TEXT",
  "ALTER TABLE budget_channels ADD COLUMN revoke_reason TEXT",
  "ALTER TABLE payments ADD COLUMN budget_channel TEXT",
  // pass it on: who pays (buyer / payer) and who receives (recipient)
  "ALTER TABLE jobs ADD COLUMN buyer TEXT NOT NULL DEFAULT 'ava'",
  "ALTER TABLE subscriptions ADD COLUMN payer TEXT NOT NULL DEFAULT 'ava'",
  "ALTER TABLE subscriptions ADD COLUMN recipient TEXT NOT NULL DEFAULT 'ava'",
  "ALTER TABLE subscriptions ADD COLUMN ticks TEXT NOT NULL DEFAULT '[]'",
  "ALTER TABLE subscriptions ADD COLUMN passed_at TEXT",
  "ALTER TABLE subscriptions ADD COLUMN taken_over_at TEXT",
  "ALTER TABLE payments ADD COLUMN request_id TEXT",
]) {
  try {
    db.exec(sql);
  } catch {
    /* already there */
  }
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function kvGet(key: string): string | null {
  const r = db.prepare("SELECT value FROM kv WHERE key = ?").get(key) as { value: string } | undefined;
  return r?.value ?? null;
}

export function kvSet(key: string, value: string): void {
  db.prepare("INSERT INTO kv(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
}

export function recordOnchain(txHash: string, label: string): void {
  db.prepare("INSERT OR IGNORE INTO onchain(tx_hash, label, at) VALUES(?, ?, ?)").run(txHash, label, nowIso());
}

export function parseJson<T>(s: string | null | undefined, fallback: T): T {
  if (!s) return fallback;
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
}
