// CCC helpers shared by the server-held owner signer, the browser-key external funding flow and the e2e scripts.

import { ccc } from "@ckb-ccc/core";

export { ccc };
import { CONFIG } from "../config.js";
import type { CkbTransaction, Script } from "../fiber/types.js";

export const SECP256K1_BLAKE160 = "0x9bd7e06f3ecf4be0f2fcd2188b23f1b9fcc88e5d4b65a8637b17723bbda3cce8";

let client: ccc.Client | null = null;
export function cccClient(): ccc.Client {
  client ??= new ccc.ClientPublicTestnet({ url: CONFIG.ckbRpc });
  return client;
}

type RpcScript = { code_hash: string; hash_type: string; args: string };

export function toCccScript(s: RpcScript): ccc.ScriptLike {
  return { codeHash: s.code_hash, hashType: s.hash_type as ccc.HashTypeLike, args: s.args };
}

export function fromCccScript(s: ccc.ScriptLike): Script {
  const x = ccc.Script.from(s);
  return { code_hash: x.codeHash, hash_type: x.hashType as Script["hash_type"], args: x.args };
}

/** fnn returns ckb_jsonrpc_types::Transaction (snake_case); CCC wants its own TransactionLike (camelCase, JSON-safe strings). */
export function toCccTx(tx: CkbTransaction): ccc.TransactionLike {
  const t = tx as unknown as {
    version: string;
    cell_deps: { out_point: { tx_hash: string; index: string }; dep_type: string }[];
    header_deps: string[];
    inputs: { previous_output: { tx_hash: string; index: string }; since: string }[];
    outputs: { capacity: string; lock: RpcScript; type?: RpcScript | null }[];
    outputs_data: string[];
    witnesses: string[];
  };
  return {
    version: t.version,
    cellDeps: t.cell_deps.map((d) => ({
      outPoint: { txHash: d.out_point.tx_hash, index: d.out_point.index },
      depType: d.dep_type === "dep_group" ? "depGroup" : "code",
    })),
    headerDeps: t.header_deps,
    inputs: t.inputs.map((i) => ({ previousOutput: { txHash: i.previous_output.tx_hash, index: i.previous_output.index }, since: i.since })),
    outputs: t.outputs.map((o) => ({ capacity: o.capacity, lock: toCccScript(o.lock), type: o.type ? toCccScript(o.type) : undefined })),
    outputsData: t.outputs_data,
    witnesses: t.witnesses ?? [],
  };
}

/** Accepts a tx in fnn snake_case or CCC camelCase. */
export function anyToCccTx(tx: unknown): ccc.Transaction {
  if (!tx || typeof tx !== "object") throw new Error("transaction must be an object");
  const o = tx as Record<string, unknown>;
  return ccc.Transaction.from("cell_deps" in o || "outputs_data" in o ? toCccTx(tx as CkbTransaction) : (tx as ccc.TransactionLike));
}

export function isSecpLock(s: Script | null | undefined): s is Script {
  return !!s && s.code_hash?.toLowerCase() === SECP256K1_BLAKE160 && s.hash_type === "type" && /^0x[0-9a-fA-F]{40}$/.test(s.args ?? "");
}

export function sameScript(a: Script, b: Script): boolean {
  return a.code_hash.toLowerCase() === b.code_hash.toLowerCase() && a.hash_type === b.hash_type && a.args.toLowerCase() === b.args.toLowerCase();
}

/** secp256k1_blake160 lock args for a compressed public key. */
export function lockArgsFromPubkey(publicKey: string): string {
  return ccc.hashCkbShort(publicKey).toLowerCase();
}
