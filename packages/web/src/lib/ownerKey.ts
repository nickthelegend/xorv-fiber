/**
 * The owner's own CKB key, made and kept in this browser (IndexedDB). It never leaves the page:
 * the server only ever sees the address, the lock script, signatures and public key.
 * CCC is loaded on demand so the rest of the app stays light.
 */
const DB = "xorv-owner";
const STORE = "keys";
const KEY = "owner";

export interface StoredKey {
  privateKey: string; // 0x… 32 bytes, stays in IndexedDB
  address: string;
  lock: { code_hash: string; hash_type: string; args: string };
  publicKey: string;
  createdAt: string;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  return new Promise<T>((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const req = fn(t.objectStore(STORE));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }).finally(() => db.close());
}

export const loadKey = () => tx<StoredKey | undefined>("readonly", (s) => s.get(KEY) as IDBRequest<StoredKey | undefined>);
const saveKey = (k: StoredKey) => tx("readwrite", (s) => s.put(k, KEY));
export const forgetKey = () => tx("readwrite", (s) => s.delete(KEY));

export const loadCcc = () => import("@ckb-ccc/core").then((m) => m.ccc);

let clientPromise: Promise<unknown> | null = null;
async function client() {
  const ccc = await loadCcc();
  if (!clientPromise) clientPromise = Promise.resolve(new ccc.ClientPublicTestnet());
  return clientPromise as Promise<InstanceType<typeof ccc.ClientPublicTestnet>>;
}

export async function signerFor(k: StoredKey) {
  const ccc = await loadCcc();
  return new ccc.SignerCkbPrivateKey(await client(), k.privateKey);
}

export async function createKey(): Promise<StoredKey> {
  const ccc = await loadCcc();
  const privateKey = ccc.hexFrom(crypto.getRandomValues(new Uint8Array(32)));
  const signer = new ccc.SignerCkbPrivateKey(await client(), privateKey);
  const { script } = await signer.getRecommendedAddressObj();
  const k: StoredKey = {
    privateKey,
    address: await signer.getRecommendedAddress(),
    lock: { code_hash: script.codeHash, hash_type: script.hashType, args: script.args },
    publicKey: signer.publicKey,
    createdAt: new Date().toISOString(),
  };
  await saveKey(k);
  return k;
}

/** Sign the funding tx Ava's node prepared. Only witnesses change, so the hash must stay the same. */
export async function signFunding(k: StoredKey, unsignedTxCcc: unknown, expectedHash: string) {
  const ccc = await loadCcc();
  const signer = await signerFor(k);
  const tx = ccc.Transaction.from(unsignedTxCcc as Parameters<typeof ccc.Transaction.from>[0]);
  const signed = await signer.signOnlyTransaction(tx);
  const hash = signed.hash();
  if (hash !== expectedHash) throw new Error(`Signing changed the transaction hash (${hash}); refusing to submit.`);
  return { hash, witnesses: signed.witnesses.map((w) => ccc.hexFrom(w)) };
}

/** Key proof for POST /api/budget/revoke without the operator token. */
export async function revokeProof(k: StoredKey, channelId: string) {
  const signer = await signerFor(k);
  const message = `xorv:revoke:${channelId.toLowerCase()}:${Math.floor(Date.now() / 1000)}`;
  return { message, signature: await signer.signMessageRaw(message), publicKey: signer.publicKey };
}
