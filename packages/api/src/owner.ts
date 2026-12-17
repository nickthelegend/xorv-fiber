// The owner's wallet: a CKB testnet key generated on the server (root-only file, never printed). It funds Ava's
// budget channel through fnn's external funding (the node builds the funding tx, this key signs only the owner's
// inputs) and receives the leftover when the channel is closed.

import { readFileSync } from "node:fs";
import { ccc } from "@ckb-ccc/core";
import { CONFIG } from "./config.js";
import type { CkbTransaction, Script } from "./fiber/types.js";
import { scriptToAddress } from "./ckb/chain.js";

let signer: ccc.SignerCkbPrivateKey | null = null;
let lock: Script | null = null;

function cccClient(): ccc.Client {
  return new ccc.ClientPublicTestnet({ url: CONFIG.ckbRpc });
}

export async function ownerSigner(): Promise<ccc.SignerCkbPrivateKey> {
  if (signer) return signer;
  const raw = readFileSync(CONFIG.ownerKeyFile, "utf8").trim();
  const key = raw.startsWith("0x") ? raw : "0x" + raw;
  signer = new ccc.SignerCkbPrivateKey(cccClient(), key);
  return signer;
}

export async function ownerLock(): Promise<Script> {
  if (lock) return lock;
  const s = await ownerSigner();
  const addr = await s.getRecommendedAddressObj();
  lock = { code_hash: addr.script.codeHash, hash_type: addr.script.hashType as Script["hash_type"], args: addr.script.args };
  return lock;
}

export async function ownerAddress(): Promise<string> {
  return scriptToAddress(await ownerLock());
}

type RpcScript = { code_hash: string; hash_type: string; args: string };

function toCccScript(s: RpcScript): ccc.ScriptLike {
  return { codeHash: s.code_hash, hashType: s.hash_type as ccc.HashTypeLike, args: s.args };
}

/** fnn returns ckb_jsonrpc_types::Transaction (snake_case); CCC wants its own TransactionLike. */
function toCccTx(tx: CkbTransaction): ccc.TransactionLike {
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

/** Signs the owner's inputs of an fnn external-funding tx; every other field is returned untouched. */
export async function signFundingTx(unsigned: CkbTransaction): Promise<CkbTransaction> {
  const s = await ownerSigner();
  const signed = await s.signOnlyTransaction(ccc.Transaction.from(toCccTx(unsigned)));
  return { ...unsigned, witnesses: signed.witnesses.map((w) => ccc.hexFrom(w)) };
}
