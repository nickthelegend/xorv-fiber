// CKB testnet helpers: full-format address <-> lock script, and a few read-only CKB RPC calls.

import { CONFIG } from "../config.js";
import type { Script } from "../fiber/types.js";

const CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const BECH32M_CONST = 0x2bc830a3;
export const SECP256K1_CODE_HASH = "0x9bd7e06f3ecf4be0f2fcd2188b23f1b9fcc88e5d4b65a8637b17723bbda3cce8";

function polymod(values: number[]): number {
  const gen = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) {
    const b = chk >>> 25;
    chk = (((chk & 0x1ffffff) << 5) ^ v) >>> 0;
    for (let i = 0; i < 5; i++) if ((b >>> i) & 1) chk = (chk ^ gen[i]) >>> 0;
  }
  return chk;
}

function hrpExpand(hrp: string): number[] {
  return [...[...hrp].map((c) => c.charCodeAt(0) >> 5), 0, ...[...hrp].map((c) => c.charCodeAt(0) & 31)];
}

function convertBits(data: Uint8Array | number[], from: number, to: number, pad: boolean): number[] {
  let acc = 0;
  let bits = 0;
  const out: number[] = [];
  const maxv = (1 << to) - 1;
  for (const value of data) {
    acc = (acc << from) | value;
    bits += from;
    while (bits >= to) {
      bits -= to;
      out.push((acc >> bits) & maxv);
    }
  }
  if (pad && bits) out.push((acc << (to - bits)) & maxv);
  return out;
}

const hashTypeByte: Record<Script["hash_type"], number> = { data: 0, type: 1, data1: 2, data2: 4 };

export function scriptToAddress(script: Script, hrp = "ckt"): string {
  const code = Buffer.from(script.code_hash.slice(2), "hex");
  const args = Buffer.from(script.args.slice(2), "hex");
  const payload = Buffer.concat([Buffer.from([0x00]), code, Buffer.from([hashTypeByte[script.hash_type]]), args]);
  const data = convertBits(payload, 8, 5, true);
  const pm = polymod([...hrpExpand(hrp), ...data, 0, 0, 0, 0, 0, 0]) ^ BECH32M_CONST;
  const checksum = [0, 1, 2, 3, 4, 5].map((i) => (pm >>> (5 * (5 - i))) & 31);
  return hrp + "1" + [...data, ...checksum].map((d) => CHARSET[d]).join("");
}

export function addressToScript(address: string): Script {
  const lower = address.toLowerCase();
  const pos = lower.lastIndexOf("1");
  const hrp = lower.slice(0, pos);
  const data = [...lower.slice(pos + 1)].map((c) => {
    const i = CHARSET.indexOf(c);
    if (i < 0) throw new Error("bad address character");
    return i;
  });
  if (polymod([...hrpExpand(hrp), ...data]) !== BECH32M_CONST) throw new Error("bad address checksum");
  const payload = Buffer.from(convertBits(data.slice(0, -6), 5, 8, false));
  if (payload[0] !== 0x00) throw new Error("only full-format (0x00) addresses are supported");
  const code_hash = "0x" + payload.subarray(1, 33).toString("hex");
  const ht = payload[33];
  const hash_type = (Object.entries(hashTypeByte).find(([, b]) => b === ht)?.[0] ?? "type") as Script["hash_type"];
  const args = "0x" + payload.subarray(34).toString("hex");
  return { code_hash, hash_type, args };
}

export function secpLock(args: string): Script {
  return { code_hash: SECP256K1_CODE_HASH, hash_type: "type", args };
}

async function ckbRpc<T>(method: string, params: unknown[]): Promise<T> {
  const res = await fetch(CONFIG.ckbRpc, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(15_000),
  });
  const json = (await res.json()) as { result?: T; error?: { message: string } };
  if (json.error) throw new Error(`CKB RPC ${method}: ${json.error.message}`);
  return json.result as T;
}

/** Live capacity (CKB) of all cells locked by `script`. */
export async function cellsCapacityCkb(script: Script): Promise<number> {
  const r = await ckbRpc<{ capacity: string } | null>("get_cells_capacity", [{ script, script_type: "lock" }]);
  return r ? Number(BigInt(r.capacity)) / 1e8 : 0;
}

export async function txStatus(hash: string): Promise<"pending" | "proposed" | "committed" | "unknown" | "rejected"> {
  const r = await ckbRpc<{ tx_status: { status: string } } | null>("get_transaction", [hash, "0x1"]);
  return (r?.tx_status.status ?? "unknown") as never;
}

/** Sum (CKB) of a transaction's outputs locked by `script`; null if the tx can't be read yet. */
export async function outputsToLockCkb(hash: string, script: Script): Promise<number | null> {
  const r = await ckbRpc<{ transaction: { outputs: { capacity: string; lock: Script }[] } | null } | null>("get_transaction", [hash]).catch(() => null);
  if (!r?.transaction) return null;
  const same = (l: Script) => l.code_hash === script.code_hash && l.hash_type === script.hash_type && l.args.toLowerCase() === script.args.toLowerCase();
  return r.transaction.outputs.filter((o) => same(o.lock)).reduce((s, o) => s + Number(BigInt(o.capacity)), 0) / 1e8;
}

/** Most recent transactions touching cells with this lock (newest first). */
export async function recentTxs(script: Script, limit = 10): Promise<{ tx_hash: string; block_number: string; io_type: string }[]> {
  const r = await ckbRpc<{ objects: { tx_hash: string; block_number: string; io_type: string }[] }>("get_transactions", [
    { script, script_type: "lock" },
    "desc",
    "0x" + limit.toString(16),
  ]);
  return r.objects;
}
