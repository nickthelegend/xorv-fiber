// The server-held owner wallet (the operator's path; browser owners use /api/budget/external/*): a CKB testnet key generated on the server (root-only file, never printed). It funds Ava's
// budget channel through fnn's external funding (the node builds the funding tx, this key signs only the owner's
// inputs) and receives the leftover when the channel is closed.

import { readFileSync } from "node:fs";
import { ccc } from "@ckb-ccc/core";
import { CONFIG } from "./config.js";
import type { CkbTransaction, Script } from "./fiber/types.js";
import { scriptToAddress } from "./ckb/chain.js";
import { cccClient, toCccTx } from "./ckb/ccc.js";

let signer: ccc.SignerCkbPrivateKey | null = null;
let lock: Script | null = null;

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

/** Signs the owner's inputs of an fnn external-funding tx; every other field is returned untouched. */
export async function signFundingTx(unsigned: CkbTransaction): Promise<CkbTransaction> {
  const s = await ownerSigner();
  const signed = await s.signOnlyTransaction(ccc.Transaction.from(toCccTx(unsigned)));
  return { ...unsigned, witnesses: signed.witnesses.map((w) => ccc.hexFrom(w)) };
}
