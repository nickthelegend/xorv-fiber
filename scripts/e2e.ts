// End-to-end run of the film story against Fiber testnet (real nodes, real payments, real Claude Haiku work).
// Runs on the VPS next to the nodes:  node --experimental-wasm-modules dist/e2e.js [--url <page>] [--revoke]
// Writes runs/e2e-<timestamp>.json with every payment hash and latency. Exits 1 if any step fails.
//
// Story: Hazy's job fails verification -> withheld, invoice cancelled, money back to Ava.
//        Scout's job passes -> key released, invoice settled.
//        Ava buys Lexi's cached report: the payment preimage is the AES key; she decrypts it.
//        Scout's page watch: 3 keysend ticks, then 2 invoice ticks.
//        Biscuit: Ava's token cannot list or close channels.
//        (--revoke) owner funds a throwaway channel by external funding, then it is closed to the owner's address.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AGENT_IDS } from "../packages/api/src/config.js";
import { auth } from "../packages/api/src/auth/biscuit.js";
import { avaPay, avaView, loadIdentity, providerClient } from "../packages/api/src/nodes.js";
import { getBudget, initBudget, openOwnerFundedChannel, closeToOwner } from "../packages/api/src/flows/budget.js";
import { checkJob, getJob, openJob, releasePayment, verifyJob, withholdPayment } from "../packages/api/src/flows/jobs.js";
import { buyResult, catalog } from "../packages/api/src/flows/buy.js";
import { getSubscription, startSubscription, subscriptionDone } from "../packages/api/src/flows/subscriptions.js";
import { onPayment, type PaymentEvent } from "../packages/api/src/flows/payments.js";
import { FiberRpcError, outpointTxHash } from "../packages/api/src/fiber/client.js";
import { ownerAddress } from "../packages/api/src/owner.js";

const args = process.argv.slice(2);
const URL_ARG = args.includes("--url") ? args[args.indexOf("--url") + 1] : "https://en.wikipedia.org/wiki/Lightning_Network";
const INSTRUCTIONS = "Key facts: what it is, how payments move, and its main limits.";
const REVOKE = args.includes("--revoke");

interface Step {
  name: string;
  ok: boolean;
  ms: number;
  detail: Record<string, unknown>;
  error?: string;
}

const steps: Step[] = [];
const payments: PaymentEvent[] = [];
onPayment((p) => payments.push(p));

async function step(name: string, fn: () => Promise<Record<string, unknown>>): Promise<Record<string, unknown> | null> {
  const t0 = performance.now();
  process.stdout.write(`- ${name} … `);
  try {
    const detail = await fn();
    const ms = Math.round(performance.now() - t0);
    steps.push({ name, ok: true, ms, detail });
    console.log(`ok (${ms} ms)`);
    return detail;
  } catch (e) {
    const ms = Math.round(performance.now() - t0);
    steps.push({ name, ok: false, ms, detail: {}, error: (e as Error).message });
    console.log(`FAILED (${ms} ms): ${(e as Error).message}`);
    return null;
  }
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

async function main() {
  const startedAt = new Date().toISOString();
  console.log(`xorv e2e ${startedAt}  url=${URL_ARG}${REVOKE ? "  +revoke" : ""}`);

  await step("nodes online", async () => {
    const ids: Record<string, string> = {};
    for (const id of AGENT_IDS) ids[id] = (await loadIdentity(id)).pubkey;
    await initBudget({ watch: false }); // the API server process runs the budget watcher
    const b = await getBudget();
    assert(b.status === "active", `budget is ${b.status}`);
    return { pubkeys: ids, budget: { channelId: b.channelId, spendableCkb: b.spendableCkb, fundedBy: b.fundedBy }, owner: await ownerAddress() };
  });

  await step("biscuit: Ava's token is payments-only", async () => {
    assert(auth.enabled, "Biscuit auth is not enabled on Ava's node");
    const denied: Record<string, string> = {};
    for (const [method, params] of [
      ["list_channels", {}],
      ["shutdown_channel", { channel_id: "0x" + "00".repeat(32) }],
      ["open_channel", { pubkey: "0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798", funding_amount: "0x174876e800" }],
    ] as const) {
      try {
        await avaPay.call(method, params);
        throw new Error(`${method} was allowed with Ava's token`);
      } catch (e) {
        assert(e instanceof FiberRpcError && /Unauthorized/i.test(e.message), `${method}: unexpected error ${(e as Error).message}`);
        denied[method] = e.message;
      }
    }
    // and a call with no token at all
    let noToken = "";
    try {
      await avaView.withToken("anonymous", () => null).call("node_info");
    } catch (e) {
      noToken = (e as Error).message;
    }
    assert(/Unauthorized/i.test(noToken), "node_info without a token was allowed");
    const scope = auth.describe().tokens;
    return { denied, noToken, scope };
  });

  // --- Hazy: cheap, fails verification, money comes back ---
  let hazyJob = "";
  await step("hazy job: hold invoice paid, money held", async () => {
    const j = await openJob({ provider: "hazy", service: "extract", input: { url: URL_ARG, instructions: INSTRUCTIONS } });
    hazyJob = j.id;
    assert(["held", "working"].includes(j.status), `status ${j.status}`); // the provider starts work right after the hold
    const inv = await providerClient.hazy.getInvoice(j.paymentHash!);
    const pay = await avaPay.getPayment(j.paymentHash!);
    assert(inv.status === "Received", `hazy invoice is ${inv.status}`);
    assert(pay.status === "Inflight", `Ava's payment is ${pay.status}`);
    return { jobId: j.id, paymentHash: j.paymentHash, heldMs: j.timings.heldMs, invoiceStatus: inv.status, payerStatus: pay.status, priceCkb: j.priceCkb };
  });
  await step("hazy job: delivered and verified (expect FAIL)", async () => {
    const j = await checkJob(hazyJob, 90_000);
    assert(j.status === "delivered", `status ${j.status} ${j.error ?? ""}`);
    const v = await verifyJob(hazyJob);
    assert(!v.pass, "Hazy's corner-cutting output passed verification");
    return { workMs: getJob(hazyJob).timings.workMs, verifyMs: v.ms, reasons: v.reasons, checks: v.checks.map((c) => ({ name: c.name, pass: c.pass, detail: c.detail })) };
  });
  await step("hazy job: withheld -> cancelled, refunded", async () => {
    const r = await withholdPayment(hazyJob, "verification failed");
    const inv = await providerClient.hazy.getInvoice(r.paymentHash!);
    const pay = await avaPay.getPayment(r.paymentHash!);
    assert(pay.status === "Failed", `Ava's payment is ${pay.status}`);
    assert(inv.status === "Cancelled", `invoice is ${inv.status}`);
    return { ...r, invoiceStatus: inv.status, payerStatus: pay.status, payerError: pay.failed_error };
  });

  // --- Scout: careful, passes, gets paid ---
  let scoutJob = "";
  await step("scout job: hold invoice paid, money held", async () => {
    const j = await openJob({ provider: "scout", service: "extract", input: { url: URL_ARG, instructions: INSTRUCTIONS } });
    scoutJob = j.id;
    assert(["held", "working"].includes(j.status), `status ${j.status}`);
    const inv = await providerClient.scout.getInvoice(j.paymentHash!);
    const pay = await avaPay.getPayment(j.paymentHash!);
    assert(inv.status === "Received", `scout invoice is ${inv.status}`);
    assert(pay.status === "Inflight", `Ava's payment is ${pay.status}`);
    return { jobId: j.id, paymentHash: j.paymentHash, heldMs: j.timings.heldMs, invoiceStatus: inv.status, payerStatus: pay.status, priceCkb: j.priceCkb };
  });
  await step("scout job: delivered and verified (expect PASS)", async () => {
    const j = await checkJob(scoutJob, 120_000);
    assert(j.status === "delivered", `status ${j.status} ${j.error ?? ""}`);
    const v = await verifyJob(scoutJob);
    assert(v.pass, `Scout failed verification: ${v.reasons.join("; ")}`);
    const res = getJob(scoutJob).result as { facts: unknown[] };
    return { workMs: getJob(scoutJob).timings.workMs, verifyMs: v.ms, rubric: v.rubric, facts: res.facts.length };
  });
  await step("scout job: key released -> settled", async () => {
    const r = await releasePayment(scoutJob);
    const inv = await providerClient.scout.getInvoice(r.paymentHash!);
    assert(inv.status === "Paid", `invoice is ${inv.status}`);
    assert(r.preimageMatches, "preimage on Ava's payment does not match P");
    return { ...r, invoiceStatus: inv.status };
  });

  // --- Atomic buy ---
  await step("atomic buy: preimage = AES key, decrypts", async () => {
    const item = catalog("lexi")[0];
    assert(item, "Lexi has no catalog items yet");
    const r = await buyResult({ provider: "lexi", itemId: item.itemId });
    assert(r.keyMatchesPaymentHash, "sha256(key) != payment hash");
    assert(r.contentHashMatches, "plaintext does not match the advertised content hash");
    return {
      itemId: r.itemId,
      paymentHash: r.paymentHash,
      paidMs: r.paidMs,
      decryptMs: r.decryptMs,
      feeCkb: r.feeCkb,
      ciphertextPreview: r.ciphertext.slice(0, 66) + "…",
      key: r.key,
      plaintextPreview: r.plaintext.slice(0, 160),
    };
  });

  // --- Subscription ticks ---
  await step("subscription: 3 keysend ticks", async () => {
    const s = await startSubscription({ provider: "scout", url: URL_ARG, intervalS: 2, maxUpdates: 3, mode: "keysend", minIntervalS: 1 });
    await subscriptionDone(s.subscriptionId);
    const done = getSubscription(s.subscriptionId);
    assert(done.updates === 3, `only ${done.updates} updates (${done.error ?? ""})`);
    const ticks = payments.filter((p) => p.subscriptionId === s.subscriptionId);
    return { subscriptionId: s.subscriptionId, payments: ticks.map((p) => ({ hash: p.paymentHash, kind: p.kind, latencyMs: p.latencyMs })), paidCkb: done.paidCkb };
  });
  await step("subscription: 2 invoice ticks (attributable)", async () => {
    const s = await startSubscription({ provider: "scout", url: URL_ARG, intervalS: 2, maxUpdates: 2, mode: "invoice", minIntervalS: 1 });
    await subscriptionDone(s.subscriptionId);
    const done = getSubscription(s.subscriptionId);
    assert(done.updates === 2, `only ${done.updates} updates (${done.error ?? ""})`);
    const ticks = payments.filter((p) => p.subscriptionId === s.subscriptionId && p.kind === "paid");
    return { subscriptionId: s.subscriptionId, payments: ticks.map((p) => ({ hash: p.paymentHash, kind: p.kind, latencyMs: p.latencyMs })), paidCkb: done.paidCkb };
  });

  // --- Optional: owner-funded throwaway channel, closed to the owner ---
  if (REVOKE) {
    let channelId = "";
    let lock: Awaited<ReturnType<typeof openOwnerFundedChannel>>["ownerLock"] | null = null;
    await step("owner funds a channel (external funding)", async () => {
      const r = await openOwnerFundedChannel(500);
      lock = r.ownerLock;
      channelId = r.channelId;
      const t0 = Date.now();
      for (;;) {
        const c = (await avaView.listChannels({ include_closed: true })).channels.find((x) => x.channel_id === channelId || outpointTxHash(x.channel_outpoint) === r.fundingTx);
        if (c) channelId = c.channel_id;
        if (c?.state.state_name === "ChannelReady") break;
        if (Date.now() - t0 > 5 * 60_000) throw new Error(`channel still ${c?.state.state_name ?? "missing"} after 5 min`);
        await new Promise((res) => setTimeout(res, 3000));
      }
      return { ...r, channelId, readyAfterMs: Date.now() - t0 };
    });
    if (channelId) {
      await step("revoke: close to the owner's address", async () => {
        const r = await closeToOwner(channelId, lock!, 90_000);
        assert(r.closeTx, "no close tx within 90 s");
        return r;
      });
    }
  }

  const finishedAt = new Date().toISOString();
  const ok = steps.every((s) => s.ok);
  const out = {
    ok,
    startedAt,
    finishedAt,
    url: URL_ARG,
    steps,
    payments: payments.map((p) => ({ kind: p.kind, flow: p.flow, from: p.from, to: p.to, amountCkb: p.amountCkb, feeCkb: p.feeCkb, latencyMs: p.latencyMs, paymentHash: p.paymentHash, jobId: p.jobId, subscriptionId: p.subscriptionId, itemId: p.itemId, error: p.error, at: p.at })),
  };
  const dir = process.env.XORV_RUNS_DIR ?? join(process.cwd(), "../../runs");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `e2e-${startedAt.replace(/[:.]/g, "-")}.json`);
  writeFileSync(file, JSON.stringify(out, null, 1));
  console.log(`\n${ok ? "PASS" : "FAIL"}  ${steps.filter((s) => s.ok).length}/${steps.length} steps  ${payments.length} payment events  -> ${file}`);
  process.exit(ok ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
