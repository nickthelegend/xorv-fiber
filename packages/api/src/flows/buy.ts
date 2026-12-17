// Buy a result atomically: the provider encrypts a finished result with a fresh AES-256-GCM key K and issues an invoice
// whose payment preimage IS K. Paying the invoice is the only way to learn K; Ava decrypts the moment get_payment
// returns the preimage. She can also check that sha256(K) equals the invoice's payment hash and that the plaintext
// matches the content hash the provider advertised.

import { CONFIG, type ProviderId } from "../config.js";
import { db, nowIso } from "../db.js";
import { bigToHex, hexToBig, money } from "../fiber/amount.js";
import { avaPay, providerClient } from "../nodes.js";
import { aesGcmDecrypt, aesGcmEncrypt, random32, sha256Hex } from "../crypto.js";
import { recordPayment, waitPayment } from "./payments.js";
import { GuardError, spendGuard } from "./budget.js";
import { providerInbound } from "../channels.js";
import { doTranslate, LEXI_REPORTS, LEXI_REPORT_SOURCE } from "../agents/providers.js";

export interface CatalogItem {
  itemId: string;
  provider: ProviderId;
  title: string;
  priceCkb: number;
  kind: "result";
  bytes: number;
  contentHash: string;
}

interface Row {
  item_id: string;
  provider: ProviderId;
  title: string;
  price_shannons: string;
  plaintext: string;
  created_at: string;
}

function toItem(r: Row): CatalogItem {
  return {
    itemId: r.item_id,
    provider: r.provider,
    title: r.title,
    priceCkb: money(BigInt(r.price_shannons)).ckb,
    kind: "result",
    bytes: Buffer.byteLength(r.plaintext),
    contentHash: sha256Hex(r.plaintext),
  };
}

export function catalog(provider?: ProviderId): CatalogItem[] {
  const rows = (provider
    ? db.prepare("SELECT * FROM catalog WHERE provider = ? ORDER BY item_id").all(provider)
    : db.prepare("SELECT * FROM catalog ORDER BY item_id").all()) as unknown as Row[];
  return rows.map(toItem);
}

/** Lexi produces her cached reports once (real translation work), then sells them. */
export async function seedCatalog(): Promise<void> {
  for (const r of LEXI_REPORTS) {
    const exists = db.prepare("SELECT 1 FROM catalog WHERE item_id = ?").get(r.itemId);
    if (exists) continue;
    try {
      const t = await doTranslate({ text: LEXI_REPORT_SOURCE.text, targetLanguage: r.language });
      const plaintext = `${LEXI_REPORT_SOURCE.title} ${r.titleSuffix}\n\n${t.result.translation}`;
      db.prepare("INSERT INTO catalog(item_id, provider, title, price_shannons, plaintext, created_at) VALUES(?,?,?,?,?,?)").run(
        r.itemId,
        "lexi",
        `${LEXI_REPORT_SOURCE.title} ${r.titleSuffix}`,
        (4n * 100_000_000n).toString(),
        plaintext,
        nowIso(),
      );
      console.log(`catalog: Lexi produced ${r.itemId} in ${t.ms} ms`);
    } catch (e) {
      console.error(`catalog: could not produce ${r.itemId}: ${(e as Error).message}`);
    }
  }
}

export async function buyResult(opts: { provider: ProviderId; itemId: string }) {
  const r = db.prepare("SELECT * FROM catalog WHERE item_id = ? AND provider = ?").get(opts.itemId, opts.provider) as Row | undefined;
  if (!r) throw new GuardError("not_found", `${opts.provider} has no item ${opts.itemId}. Catalog: ${catalog(opts.provider).map((i) => i.itemId).join(", ") || "empty"}`);
  const amount = BigInt(r.price_shannons);
  await spendGuard(amount, "buy");
  if ((await providerInbound(opts.provider)) < amount) throw new GuardError("provider_liquidity", `${opts.provider}'s channel cannot receive ${money(amount).ckb} CKB right now`);

  // Provider side: fresh key K per sale, ciphertext published, invoice preimage = K.
  const key = random32();
  const sealed = aesGcmEncrypt(key, r.plaintext);
  const prov = providerClient[opts.provider];
  const inv = await prov.timed<{ invoice_address: string; invoice: { data: { payment_hash: string } } }>("new_invoice", {
    amount: bigToHex(amount),
    currency: CONFIG.currency,
    description: `xorv result ${opts.itemId}`,
    payment_preimage: key,
    hash_algorithm: "sha256",
    expiry: bigToHex(600n),
  });
  const hash = inv.result.invoice.data.payment_hash;
  recordPayment({ kind: "invoice", flow: "buy", paymentHash: hash, from: "ava", to: opts.provider, amount, latencyMs: inv.ms, itemId: opts.itemId, status: "Open" });
  const advertised = toItem(r).contentHash;

  // Ava pays; the preimage she gets back is the key.
  const t0 = performance.now();
  await avaPay.sendPayment({ invoice: inv.result.invoice_address, max_fee_amount: bigToHex(amount / 100n), max_fee_rate: "0xa" });
  const done = await waitPayment(avaPay, hash, ["Success", "Failed"], t0);
  if (done.payment.status !== "Success" || !done.payment.payment_preimage) {
    const msg = done.payment.failed_error ?? "unknown";
    await prov.cancelInvoice(hash).catch(() => {});
    recordPayment({ kind: "failed", flow: "buy", paymentHash: hash, from: "ava", to: opts.provider, amount, latencyMs: done.ms, itemId: opts.itemId, status: "Failed", error: msg });
    throw new GuardError("payment_failed", `payment failed: ${msg}`);
  }
  const fee = hexToBig(done.payment.fee);
  recordPayment({ kind: "paid", flow: "buy", paymentHash: hash, from: "ava", to: opts.provider, amount, fee, latencyMs: done.ms, itemId: opts.itemId, status: "Success" });
  const learnedKey = done.payment.payment_preimage;
  const t1 = performance.now();
  const plaintext = aesGcmDecrypt(learnedKey, sealed);
  const decryptMs = Math.round(performance.now() - t1);
  return {
    itemId: opts.itemId,
    title: r.title,
    provider: opts.provider,
    paymentHash: hash,
    invoice: inv.result.invoice_address,
    ciphertext: sealed.ciphertext,
    iv: sealed.iv,
    tag: sealed.tag,
    key: learnedKey,
    keyMatchesPaymentHash: sha256Hex(Buffer.from(learnedKey.slice(2), "hex")) === hash,
    contentHashMatches: sha256Hex(plaintext) === advertised,
    plaintext,
    paidMs: done.ms,
    decryptMs,
    paidCkb: money(amount).ckb,
    feeCkb: money(fee).ckb,
  };
}
