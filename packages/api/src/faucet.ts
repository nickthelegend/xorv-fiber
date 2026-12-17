// Testnet CKB for a fresh browser key, so a visitor can fund Ava's budget from a key that only exists in their browser.
// Uses the public Nervos testnet faucet API (plain POST, no CAPTCHA). 1 claim per address per hour, global daily cap.

import { CONFIG } from "./config.js";
import { db, kvGet, kvSet, nowIso } from "./db.js";
import { GuardError } from "./errors.js";
import { addressToScript, cellsCapacityCkb, scriptToAddress } from "./ckb/chain.js";
import { isSecpLock } from "./ckb/ccc.js";
import type { Script } from "./fiber/types.js";

function parseAddress(address: unknown): { address: string; lock: Script } {
  if (typeof address !== "string" || !address.startsWith("ckt1")) throw new GuardError("bad_address", "address must be a CKB testnet address (ckt1…)");
  let lock: Script;
  try {
    lock = addressToScript(address.trim());
  } catch (e) {
    throw new GuardError("bad_address", `not a CKB address: ${(e as Error).message}`);
  }
  if (!isSecpLock(lock)) throw new GuardError("bad_address", "only secp256k1_blake160 (default lock) testnet addresses are supported");
  return { address: scriptToAddress(lock), lock };
}

export async function claimFaucet(body: { address?: unknown }) {
  const { address } = parseAddress(body.address);
  const last = Number(kvGet(`faucet:addr:${address}`) ?? 0);
  const waitS = Math.ceil(CONFIG.faucetPerAddressS - (Date.now() - last) / 1000);
  if (last && waitS > 0) throw new GuardError("rate_limited", `This address already got a faucet claim; try again in ${waitS} s.`);
  const day = nowIso().slice(0, 10);
  const count = Number(kvGet(`faucet:day:${day}`) ?? 0);
  if (count >= CONFIG.faucetPerDay) throw new GuardError("faucet_daily_cap", `The demo's faucet cap (${CONFIG.faucetPerDay} claims per day) is used up; try again tomorrow (UTC) or use https://faucet.nervos.org/.`);
  const { claimId, status } = await postFaucetClaim(address);
  kvSet(`faucet:addr:${address}`, String(Date.now()));
  kvSet(`faucet:day:${day}`, String(count + 1));
  db.prepare("INSERT OR IGNORE INTO kv(key, value) VALUES(?, ?)").run(`faucet:log:${Date.now()}`, address);
  return { address, amountCkb: 10000, claimId, status, note: "The faucet sends in a batch; it usually lands within a few minutes. Poll GET /api/balance?address=…" };
}

/** One claim of 10,000 testnet CKB from the public Nervos faucet. No local limits here; callers apply them. */
export async function postFaucetClaim(address: string): Promise<{ claimId: string | null; status: string | null }> {
  const res = await fetch(CONFIG.faucetUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ claim_event: { address_hash: address, amount: "10000" } }),
    signal: AbortSignal.timeout(20_000),
  }).catch((e: Error) => {
    throw new GuardError("faucet_error", `faucet unreachable: ${e.message}`);
  });
  const text = await res.text();
  if (!res.ok) throw new GuardError("faucet_error", `faucet answered ${res.status}: ${text.slice(0, 200)}`);
  try {
    const j = JSON.parse(text) as { data?: { id?: string; attributes?: { status?: string } } };
    return { claimId: j.data?.id ?? null, status: j.data?.attributes?.status ?? null };
  } catch {
    return { claimId: null, status: null }; // 2xx with a non-JSON body
  }
}

const balCache = new Map<string, { at: number; ckb: number }>();
export async function balance(address: unknown) {
  const { address: addr, lock } = parseAddress(address);
  const c = balCache.get(addr);
  if (c && Date.now() - c.at < 5000) return { address: addr, onchainCkb: c.ckb, lock };
  const ckb = await cellsCapacityCkb(lock);
  balCache.set(addr, { at: Date.now(), ckb });
  return { address: addr, onchainCkb: ckb, lock };
}
