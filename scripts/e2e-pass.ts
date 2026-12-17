// End-to-end run of the "Pass it on" story against Fiber testnet (real nodes, real payments, real Claude Haiku work).
// Runs on the VPS next to the nodes:  deploy/vps-run.sh e2e-pass [--url <page>]
// Writes runs/e2e-pass-<timestamp>.json with every payment hash and latency. Exits 1 if any step fails.
//
// Story: Kai (Ben's agent) has 0 CKB and refuses a job.  Kai asks Maya for 40 CKB: his node issues a Fiber invoice.
//        Ava pays it from Maya's budget (gift).  Kai hires Hazy: held, verifier fails, cancelled, refunded.
//        Kai hires Scout (direct channel) and Lexi (through bottle): held, verified, settled.
//        Maya's page watch is passed on to Ben: ticks paid by Ava, delivered to Kai; Ben takes over: ticks paid by Kai.
//        Kai returns what is left to Maya (keysend into her budget channel).

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AGENT_IDS, CONFIG } from "../packages/api/src/config.js";
import { kaiClient, avaPay, loadIdentity, providerClient } from "../packages/api/src/nodes.js";
import { getBudget, initBudget, spentTodayShannons } from "../packages/api/src/flows/budget.js";
import { checkJob, getJob, openJob, releasePayment, verifyJob, withholdPayment } from "../packages/api/src/flows/jobs.js";
import { getSubscription, passOnSubscription, startSubscription, stopSubscription, subscriptionDone, takeOverSubscription } from "../packages/api/src/flows/subscriptions.js";
import { askForCredits, giveCredits, kaiWallet, returnCredits } from "../packages/api/src/flows/credits.js";
import { invalidateChannels } from "../packages/api/src/channels.js";
import { onPayment, type PaymentEvent } from "../packages/api/src/flows/payments.js";
import { GuardError } from "../packages/api/src/errors.js";

const args = process.argv.slice(2);
const URL_ARG = args.includes("--url") ? args[args.indexOf("--url") + 1] : "https://en.wikipedia.org/wiki/Lightning_Network";
const INSTRUCTIONS = "Key facts: what it is, how payments move, and its main limits.";
const GIFT_CKB = 40;
const HINDI_TEXT =
  "The Lightning Network is a payment protocol layered on top of Bitcoin. Two parties open a payment channel and can then send each other many payments off-chain; only opening and closing the channel are recorded on the blockchain.";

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
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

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

async function credits(): Promise<number> {
  invalidateChannels();
  return (await kaiWallet()).spendableCkb;
}

/** Waits until Kai's balance satisfies `ok` (the node updates its channel a moment after a payment settles). */
async function creditsUntil(ok: (c: number) => boolean, ms = 4000): Promise<number> {
  const until = Date.now() + ms;
  let c = await credits();
  while (!ok(c) && Date.now() < until) {
    await sleep(200);
    c = await credits();
  }
  return c;
}

async function runJob(provider: "hazy" | "scout" | "lexi", service: "extract" | "translate", input: Record<string, string>, expectPass: boolean) {
  const before = await credits();
  const j = await openJob({ buyer: "kai", provider, service, input });
  assert(["held", "working"].includes(j.status), `status ${j.status}`);
  const inv = await providerClient[provider].getInvoice(j.paymentHash!);
  const pay = await kaiClient.getPayment(j.paymentHash!);
  assert(inv.status === "Received", `${provider} invoice is ${inv.status}`);
  assert(pay.status === "Inflight", `Kai's payment is ${pay.status}`);
  const done = await checkJob(j.id, 120_000);
  assert(done.status === "delivered", `status ${done.status} ${done.error ?? ""}`);
  const v = await verifyJob(j.id);
  if (expectPass) assert(v.pass, `${provider} failed verification: ${v.reasons.join("; ")}`);
  else assert(!v.pass, `${provider}'s corner-cutting output passed verification`);
  const r = v.pass ? await releasePayment(j.id) : await withholdPayment(j.id, "verification failed");
  const after = await creditsUntil((c) => (v.pass ? c < before - getJob(j.id).priceCkb + 0.5 : c > before - 0.5));
  const finalInv = await providerClient[provider].getInvoice(j.paymentHash!);
  const finalPay = await kaiClient.getPayment(j.paymentHash!);
  return {
    jobId: j.id,
    provider,
    paymentHash: j.paymentHash,
    route: payments.find((p) => p.paymentHash === j.paymentHash && p.kind === "held")?.route.map((h) => h.node).join(" → "),
    heldMs: j.timings.heldMs,
    workMs: getJob(j.id).timings.workMs,
    verify: { pass: v.pass, reasons: v.reasons, checks: v.checks.map((c) => ({ name: c.name, pass: c.pass, detail: c.detail })) },
    outcome: r,
    invoiceStatus: finalInv.status,
    payerStatus: finalPay.status,
    kaiCreditsBefore: before,
    kaiCreditsAfter: after,
  };
}

async function main() {
  const startedAt = new Date().toISOString();
  console.log(`xorv e2e-pass ${startedAt}  url=${URL_ARG}`);

  await step("nodes online, Kai's channel ready", async () => {
    const ids: Record<string, string> = {};
    for (const id of AGENT_IDS) ids[id] = (await loadIdentity(id)).pubkey;
    await initBudget({ watch: false }); // the API server process runs the budget watcher
    const b = await getBudget();
    assert(b.status === "active", `budget is ${b.status}`);
    const w = await kaiWallet();
    assert(w.channelState === "ChannelReady", `Kai's channel is ${w.channelState}`);
    return { pubkeys: ids, budget: { channelId: b.channelId, spendableCkb: b.spendableCkb }, kai: { channelId: w.channel?.channelId, openedBy: CONFIG.kaiPeer, fundingTx: w.channel?.fundingTx, spendableCkb: w.spendableCkb, canReceiveCkb: w.canReceiveCkb } };
  });

  await step("reset: Kai returns anything left from an earlier run", async () => {
    const c = await credits();
    if (c < 1) return { kaiCreditsCkb: c, returned: null };
    const r = await returnCredits();
    return { kaiCreditsBefore: c, returned: r };
  });

  await step("Kai at 0 CKB refuses a job (out_of_credits)", async () => {
    const c = await credits();
    assert(c < 1, `Kai has ${c} CKB`);
    try {
      await openJob({ buyer: "kai", provider: "hazy", service: "extract", input: { url: URL_ARG, instructions: INSTRUCTIONS } });
    } catch (e) {
      assert(e instanceof GuardError && e.code === "out_of_credits", `unexpected refusal: ${(e as Error).message}`);
      return { kaiCreditsCkb: c, code: e.code, message: e.message };
    }
    throw new Error("Kai opened a job with no credits");
  });

  let requestId = "";
  await step(`Kai asks Maya for ${GIFT_CKB} CKB: his node issues a Fiber invoice`, async () => {
    const r = await askForCredits({ amountCkb: GIFT_CKB, note: "e2e: Lightning facts in Hindi" });
    requestId = r.requestId;
    const inv = await kaiClient.getInvoice(r.paymentHash);
    assert(inv.status === "Open", `invoice is ${inv.status}`);
    return { requestId, paymentHash: r.paymentHash, invoice: r.invoice.slice(0, 40) + "…", invoiceMs: r.invoiceMs, invoiceStatus: inv.status };
  });

  await step("Ava gives the credits from Maya's budget (gift)", async () => {
    const b0 = await getBudget();
    const spent0 = Number(spentTodayShannons()) / 1e8;
    const r = await giveCredits({ requestId });
    const inv = await kaiClient.getInvoice(r.paymentHash);
    const pay = await avaPay.getPayment(r.paymentHash);
    assert(inv.status === "Paid", `Kai's invoice is ${inv.status}`);
    assert(pay.status === "Success", `Ava's payment is ${pay.status}`);
    const c = await creditsUntil((x) => x >= GIFT_CKB - 0.01);
    assert(c >= GIFT_CKB - 0.01, `Kai has ${c} CKB after the gift`);
    const spent1 = Number(spentTodayShannons()) / 1e8;
    assert(Math.abs(spent1 - spent0 - GIFT_CKB) < 0.001, `daily spend moved by ${spent1 - spent0}`);
    return { ...r, invoiceStatus: inv.status, payerStatus: pay.status, avaSpendableBefore: b0.spendableCkb, kaiCreditsAfter: c, spentTodayBefore: spent0, spentTodayAfter: spent1 };
  });

  await step("Kai hires Hazy: held, verifier FAILS, cancelled, refunded", async () => {
    const r = await runJob("hazy", "extract", { url: URL_ARG, instructions: INSTRUCTIONS }, false);
    assert(r.payerStatus === "Failed" && r.invoiceStatus === "Cancelled", `payer ${r.payerStatus}, invoice ${r.invoiceStatus}`);
    return r;
  });

  await step("Kai hires Scout over their direct channel: held, PASS, settled", async () => {
    const r = await runJob("scout", "extract", { url: URL_ARG, instructions: INSTRUCTIONS }, true);
    assert(r.payerStatus === "Success" && r.invoiceStatus === "Paid", `payer ${r.payerStatus}, invoice ${r.invoiceStatus}`);
    return r;
  });

  await step("Kai hires Lexi through bottle: held, PASS, settled", async () => {
    const r = await runJob("lexi", "translate", { text: HINDI_TEXT, targetLanguage: "Hindi" }, true);
    assert(r.payerStatus === "Success" && r.invoiceStatus === "Paid", `payer ${r.payerStatus}, invoice ${r.invoiceStatus}`);
    return r;
  });

  let subId = "";
  await step("Maya's watch passed on to Ben: ticks paid by Ava, received by Kai", async () => {
    const s = await startSubscription({ provider: "scout", url: URL_ARG, intervalS: 3, maxUpdates: 6, mode: "invoice", minIntervalS: 1 });
    subId = s.subscriptionId;
    const p = await passOnSubscription({ subscriptionId: subId, to: "kai", payer: "ava" });
    assert(p.recipient === "kai" && p.payer === "ava", `recipient ${p.recipient}, payer ${p.payer}`);
    const until = Date.now() + 60_000;
    while (getSubscription(subId).updates < 3 && Date.now() < until) await sleep(250);
    const v = getSubscription(subId);
    assert(v.updates >= 3, `only ${v.updates} updates (${v.error ?? ""})`);
    const passed = v.ticks.filter((t) => t.tick > 1);
    assert(passed.length >= 2 && passed.every((t) => t.recipient === "kai" && t.payer === "ava"), `ticks after the pass: ${JSON.stringify(passed)}`);
    const pays = payments.filter((x) => x.subscriptionId === subId && x.kind === "paid");
    assert(pays.every((x) => x.from === "ava"), "a tick before the take-over was not paid by Ava");
    return { subscriptionId: subId, passedAt: v.passedAt, ticks: v.ticks, routes: pays.map((x) => x.route.map((h) => h.node).join(" → ")) };
  });

  await step("Ben takes over: next ticks paid by Kai from his credits", async () => {
    const before = getSubscription(subId).updates;
    const t = await takeOverSubscription({ subscriptionId: subId });
    assert(t.payer === "kai", `payer ${t.payer}`);
    await subscriptionDone(subId);
    const v = getSubscription(subId);
    const after = v.ticks.filter((x) => x.tick > before + 1); // the tick in flight at take-over time may still be Ava's
    assert(after.length >= 1 && after.every((x) => x.payer === "kai"), `ticks after take-over: ${JSON.stringify(v.ticks)}`);
    const kaiPays = payments.filter((x) => x.subscriptionId === subId && x.kind === "paid" && x.from === "kai");
    assert(kaiPays.length >= 1, "no tick payment from Kai's node");
    return { subscriptionId: subId, takenOverAt: v.takenOverAt, updates: v.updates, ticks: v.ticks, kaiTickRoutes: kaiPays.map((x) => x.route.map((h) => h.node).join(" → ")), error: v.error };
  });

  await step("Kai returns what is left to Maya (keysend into her budget channel)", async () => {
    const c = await credits();
    const r = await returnCredits();
    const left = await creditsUntil((x) => x < 0.5);
    assert(left < 0.5, `Kai still has ${left} CKB`); // all but a routing-fee margin
    return { kaiCreditsBefore: c, ...r, kaiCreditsAfter: left };
  });

  if (subId) await stopSubscription(subId).catch(() => null);
  const finishedAt = new Date().toISOString();
  const ok = steps.every((s) => s.ok);
  const out = {
    ok,
    startedAt,
    finishedAt,
    url: URL_ARG,
    steps,
    payments: payments.map((p) => ({ kind: p.kind, flow: p.flow, from: p.from, to: p.to, amountCkb: p.amountCkb, feeCkb: p.feeCkb, latencyMs: p.latencyMs, paymentHash: p.paymentHash, route: p.route.map((h) => h.node).join(" → "), jobId: p.jobId, subscriptionId: p.subscriptionId, requestId: p.requestId, error: p.error, at: p.at })),
  };
  const dir = process.env.XORV_RUNS_DIR ?? join(process.cwd(), "../../runs");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `e2e-pass-${startedAt.replace(/[:.]/g, "-")}.json`);
  writeFileSync(file, JSON.stringify(out, null, 1));
  console.log(`\n${ok ? "PASS" : "FAIL"}  ${steps.filter((s) => s.ok).length}/${steps.length} steps  ${payments.length} payment events  -> ${file}`);
  process.exit(ok ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
