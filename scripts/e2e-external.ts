// End-to-end proof that the owner's key never has to touch the server.
// Runs on the VPS next to the API:  deploy/vps-run.sh e2e-external
//
// 1. A fresh secp256k1 key is generated in memory (never written, never printed). Only its address is shown.
// 2. POST /api/faucet funds that address; we wait until the CKB lands.
// 3. POST /api/budget/external/prepare → Ava's node builds the funding tx with funding + shutdown script = that key's lock.
//    Negative checks: a tampered tx and an unsigned tx are refused by /submit.
// 4. The key signs in this process with CCC (SignerCkbPrivateKey.signOnlyTransaction); POST /submit.
// 5. The channel becomes Ava's budget (handover); the previous budget channel closes to its own owner.
// 6. Ava pays one Scout job through the new channel (hold invoice, verifier, settle).
// 7. Revoke with a signature from the key (no owner token); the leftover must land at the key's address on chain.
// 8. Nobody reopens anything: the server restores an operator budget by itself (budget events: restoring → ready).
// 9. GET /api/budget/<channel> still tells the whole story of the browser budget (what a reloaded UI needs).
// 10. (--expiry) The same key funds a second budget and never revokes: at expiresAt (15 min) the server closes it
//     back to the key and restores the operator budget again.
// 11. Sweep the test key's CKB to the operator so nothing is stranded.
// Writes runs/e2e-external-<time>.json. Exits 1 on any failure.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { AGENT_IDS, CONFIG } from "../packages/api/src/config.js";
import { auth } from "../packages/api/src/auth/biscuit.js";
import { avaView, loadIdentity } from "../packages/api/src/nodes.js";
import { checkJob, getJob, openJob, releasePayment, verifyJob } from "../packages/api/src/flows/jobs.js";
import { ccc, cccClient, fromCccScript } from "../packages/api/src/ckb/ccc.js";
import { cellsCapacityCkb, outputsToLockCkb, scriptToAddress, txStatus } from "../packages/api/src/ckb/chain.js";
import { ownerLock as operatorLock } from "../packages/api/src/owner.js";
import { hexToBig, money } from "../packages/api/src/fiber/amount.js";

const API = process.env.XORV_API_URL ?? `http://${CONFIG.host}:${CONFIG.port}`;
const URL_ARG = "https://en.wikipedia.org/wiki/Lightning_Network";
const EXPIRY = process.argv.includes("--expiry");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Step {
  name: string;
  ok: boolean;
  ms: number;
  detail: Record<string, unknown>;
  error?: string;
}
const steps: Step[] = [];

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

async function api(method: "GET" | "POST", path: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; json: any }> {
  const res = await fetch(API + path, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(180_000),
  });
  const text = await res.text();
  let json: unknown = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text.slice(0, 300) };
  }
  return { status: res.status, json };
}

/** Collects the `budget` events the UI would see on /api/events. */
function watchBudgetEvents() {
  const seen: { at: string; channelId: string | null; status: string; ownerKind: string | null; restore: string | null }[] = [];
  const ctrl = new AbortController();
  void (async () => {
    try {
      const res = await fetch(API + "/api/events", { signal: ctrl.signal });
      const reader = res.body!.getReader();
      const dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i: number;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const chunk = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const ev = /^event: (.+)$/m.exec(chunk)?.[1];
          const data = /^data: (.+)$/m.exec(chunk)?.[1];
          if (ev !== "budget" || !data) continue;
          const b = JSON.parse(data);
          seen.push({ at: new Date().toISOString(), channelId: b.channelId, status: b.status, ownerKind: b.ownerKind, restore: b.restore?.state ?? null });
        }
      }
    } catch {
      /* aborted */
    }
  })();
  return { seen, stop: () => ctrl.abort() };
}

/** Waits until the server has restored an operator budget (not `notChannel`) and it is active. */
async function waitRestored(notChannel: string, events: ReturnType<typeof watchBudgetEvents>) {
  const t0 = Date.now();
  let b: any = null;
  while (Date.now() - t0 < 6 * 60_000) {
    b = (await api("GET", "/api/budget")).json;
    if (b.channelId && b.channelId !== notChannel && b.status === "active" && b.ownerKind === "server") break;
    await sleep(3000);
  }
  assert(b?.channelId !== notChannel && b?.status === "active" && b?.ownerKind === "server", `budget after the browser budget ended: ${b?.channelId} ${b?.status} ${b?.ownerKind} restore=${JSON.stringify(b?.restore)}`);
  assert(b.openedReason === "auto_restore", `the new operator budget was opened by ${b.openedReason}, not auto_restore`);
  for (let i = 0; i < 30 && !events.seen.some((e) => e.restore === "ready"); i++) await sleep(1000); // the watcher publishes ready on its next pass
  const states = events.seen.map((e) => e.restore);
  assert(states.includes("restoring") && states.includes("ready"), `budget events did not show restoring → ready: ${JSON.stringify(states)}`);
  return {
    channelId: b.channelId,
    fundingTx: b.fundingTx,
    openedAt: b.openedAt,
    readyAt: b.readyAt,
    restoredAfterS: Math.round((Date.now() - t0) / 1000),
    restoreReason: b.restore?.reason,
    events: events.seen.map((e) => `${e.at.slice(11, 19)} ${e.channelId?.slice(0, 10)} ${e.status} ${e.ownerKind} restore=${e.restore}`),
  };
}

async function channelOf(id: string) {
  return (await avaView.listChannels({ include_closed: true })).channels.find((c) => c.channel_id === id);
}

async function main() {
  const startedAt = new Date().toISOString();
  console.log(`xorv e2e-external ${startedAt}  api=${API}`);
  for (const id of AGENT_IDS) await loadIdentity(id);

  // the key lives only in this variable
  const signer = new ccc.SignerCkbPrivateKey(cccClient(), ccc.hexFrom(randomBytes(32)));
  const lock = fromCccScript((await signer.getRecommendedAddressObj()).script);
  const address = scriptToAddress(lock);
  console.log(`fresh browser-style owner: ${address}`);

  let prevBudget: { channelId: string | null; ownerKind: string | null } = { channelId: null, ownerKind: null };
  let channelId = "";
  let fundedBalance = 0;
  let ownerAfterFunding = 0; // the key's on-chain CKB once the funding tx is committed

  await step("faucet funds the fresh address", async () => {
    const r = await api("POST", "/api/faucet", { address });
    assert(r.status === 200, `faucet ${r.status} ${JSON.stringify(r.json)}`);
    const again = await api("POST", "/api/faucet", { address });
    assert(again.status === 429, `second claim for the same address was not rate-limited (${again.status})`);
    const t0 = Date.now();
    let bal = 0;
    while (Date.now() - t0 < 15 * 60_000) {
      bal = (await api("GET", `/api/balance?address=${address}`)).json.onchainCkb ?? 0;
      if (bal >= 1000) break;
      await sleep(10_000);
    }
    assert(bal >= 1000, `faucet CKB did not arrive within 15 min (balance ${bal})`);
    return { claimId: r.json.claimId, arrivedAfterS: Math.round((Date.now() - t0) / 1000), balanceCkb: bal, secondClaim: again.json.code };
  });

  await step("prepare: Ava's node builds the funding tx for the owner's lock", async () => {
    const b = await api("GET", "/api/budget");
    prevBudget = { channelId: b.json.channelId, ownerKind: b.json.ownerKind };
    const bad = await api("POST", "/api/budget/external/prepare", { ownerLock: { ...lock, args: "0x1234" }, amountCkb: 500 });
    assert(bad.status === 400 && bad.json.code === "bad_owner_lock", `bad lock not refused: ${bad.status}`);
    const low = await api("POST", "/api/budget/external/prepare", { ownerLock: lock, amountCkb: 300 });
    assert(low.status === 400 && low.json.code === "below_hub_minimum", `300 CKB not refused: ${low.status} ${low.json.code}`);
    const r = await api("POST", "/api/budget/external/prepare", { ownerLock: lock, amountCkb: 500 });
    assert(r.status === 200, `prepare ${r.status} ${JSON.stringify(r.json)}`);
    channelId = r.json.channelId;
    (globalThis as any).__prep = r.json;
    assert(r.json.ownerAddress === address, "prepare echoed a different owner address");
    assert(r.json.sign?.message && r.json.sign.ownerInputs.length > 0, "no sign info / owner inputs");
    // the unsigned tx must pay nothing to anyone but the channel and the owner's change
    return {
      channelId,
      txHash: r.json.txHash,
      signMessage: r.json.sign.message,
      witnessIndex: r.json.sign.witnessIndex,
      ownerInputs: r.json.sign.ownerInputs,
      prepareMs: r.json.prepareMs,
      previousBudget: prevBudget,
      refused: { badLock: bad.json.code, below500: low.json.code },
    };
  });

  await step("submit refuses a tampered tx and an unsigned tx", async () => {
    const prep = (globalThis as any).__prep;
    const tampered = JSON.parse(JSON.stringify(prep.unsignedTxCcc));
    tampered.outputs[tampered.outputs.length - 1].capacity = "0x1";
    const t = await api("POST", "/api/budget/external/submit", { channelId, signedTx: tampered });
    assert(t.status === 400 && t.json.code === "tx_changed", `tampered tx: ${t.status} ${t.json.code}`);
    const u = await api("POST", "/api/budget/external/submit", { channelId, signedTx: { witnesses: prep.unsignedTxCcc.witnesses } });
    assert(u.status === 400 && u.json.code === "unsigned", `unsigned tx: ${u.status} ${u.json.code}`);
    return { tampered: t.json.code, unsigned: u.json.code };
  });

  await step("owner signs in-process (CCC) and submits", async () => {
    const prep = (globalThis as any).__prep;
    const tx = ccc.Transaction.from(prep.unsignedTxCcc);
    const signed = await signer.signOnlyTransaction(tx);
    assert(signed.hash() === prep.txHash, "signing changed the tx hash");
    const r = await api("POST", "/api/budget/external/submit", { channelId, signedTx: { witnesses: signed.witnesses.map((w) => ccc.hexFrom(w)) } });
    assert(r.status === 202, `submit ${r.status} ${JSON.stringify(r.json)}`);
    channelId = r.json.channelId;
    const boxMin = (Date.parse(r.json.expiresAt) - Date.parse(r.json.openedAt)) / 60_000;
    assert(Math.abs(boxMin - r.json.budgetMinutes) < 0.1 && r.json.budgetMinutes === 15, `expiresAt is ${boxMin} min after openedAt (budgetMinutes ${r.json.budgetMinutes})`);
    return { channelId, fundingTx: r.json.fundingTx, submitMs: r.json.submitMs, openedAt: r.json.openedAt, expiresAt: r.json.expiresAt };
  });

  await step("handover: the new channel becomes Ava's budget", async () => {
    const t0 = Date.now();
    let b: any = null;
    while (Date.now() - t0 < 5 * 60_000) {
      b = (await api("GET", "/api/budget")).json;
      if (b.channelId === channelId && b.status === "active") break;
      await sleep(3000);
    }
    assert(b?.channelId === channelId && b.status === "active", `budget is ${b?.channelId} ${b?.status}`);
    assert(b.ownerKind === "browser" && b.closeTo === address, `owner is ${b.ownerKind} ${b.closeTo}`);
    const readyMs = Date.now() - t0;
    let prevState = "none";
    if (prevBudget.channelId && prevBudget.channelId !== channelId) {
      const t1 = Date.now();
      while (Date.now() - t1 < 3 * 60_000) {
        prevState = (await channelOf(prevBudget.channelId))?.state.state_name ?? "missing";
        if (prevState !== "ChannelReady") break;
        await sleep(3000);
      }
      assert(prevState !== "ChannelReady", "previous budget channel still open after 3 min");
    }
    const c = await channelOf(channelId);
    fundedBalance = c ? Number(hexToBig(c.local_balance)) / 1e8 : 0;
    ownerAfterFunding = await cellsCapacityCkb(lock); // ChannelReady implies the funding tx is committed
    return { ownerBalanceAfterFunding: ownerAfterFunding, readyAfterMs: readyMs, spendableCkb: fundedBalance, previousChannel: prevBudget.channelId, previousState: prevState };
  });

  let jobPaymentHash = "";
  await step("Ava pays a Scout job through the browser-funded channel", async () => {
    auth.enableAva();
    const j = await openJob({ provider: "scout", service: "extract", input: { url: URL_ARG, instructions: "Key facts: what it is, how payments move, and its main limits." } });
    const done = await checkJob(j.id, 120_000);
    assert(done.status === "delivered", `job ${done.status} ${done.error ?? ""}`);
    const v = await verifyJob(j.id);
    assert(v.pass, `verifier failed Scout: ${v.reasons.join("; ")}`);
    const r = await releasePayment(j.id);
    // the payer's local_balance drops once the fulfilled TLC is removed from the commitment, shortly after Success
    let after = fundedBalance;
    let spent = 0;
    const t0 = Date.now();
    while (Date.now() - t0 < 20_000) {
      const c = await channelOf(channelId);
      after = c ? Number(hexToBig(c.local_balance)) / 1e8 : 0;
      spent = Math.round((fundedBalance - after) * 1e8) / 1e8;
      if (spent >= 8) break;
      await sleep(500);
    }
    assert(spent >= 8 && spent < 8.1, `the new channel's balance moved by ${spent} CKB, expected 8 + fee`);
    jobPaymentHash = r.paymentHash ?? "";
    return { jobId: j.id, paymentHash: r.paymentHash, heldMs: getJob(j.id).timings.heldMs, settleMs: r.settleMs, channelBalanceBefore: fundedBalance, channelBalanceAfter: after, spentFromThisChannel: spent };
  });

  let closeTx = "";
  let toOwner = 0;
  const events = watchBudgetEvents();
  await step("revoke signed by the owner key (no owner token)", async () => {
    const none = await api("POST", "/api/budget/revoke", { channelId });
    assert(none.status === 401, `revoke without auth: ${none.status}`);
    const stranger = new ccc.SignerCkbPrivateKey(cccClient(), ccc.hexFrom(randomBytes(32)));
    const m0 = `xorv:revoke:${channelId}:${Math.floor(Date.now() / 1000)}`;
    const wrong = await api("POST", "/api/budget/revoke", { channelId, proof: { message: m0, signature: await stranger.signMessageRaw(m0), publicKey: stranger.publicKey } });
    assert(wrong.status === 401 && wrong.json.code === "bad_proof", `stranger's proof: ${wrong.status} ${wrong.json.code}`);
    const message = `xorv:revoke:${channelId}:${Math.floor(Date.now() / 1000)}`;
    const r = await api("POST", "/api/budget/revoke", { channelId, proof: { message, signature: await signer.signMessageRaw(message), publicKey: signer.publicKey } });
    assert(r.status === 200, `revoke ${r.status} ${JSON.stringify(r.json)}`);
    assert(r.json.closeTo === address, `closed to ${r.json.closeTo}, not the owner key's address`);
    assert(r.json.reason === "browser_revoke", `revoke reason ${r.json.reason}`);
    closeTx = r.json.closeTx ?? "";
    // the API waits 60 s for the cooperative close; if bottle is slower, the close tx shows up on the channel later
    const t0 = Date.now();
    while (!closeTx && Date.now() - t0 < 5 * 60_000) {
      await sleep(3000);
      closeTx = (await channelOf(channelId))?.shutdown_transaction_hash ?? "";
    }
    assert(closeTx, "no close tx 5 min after revoke");
    toOwner = r.json.toOwnerCkb;
    return { closeTx, closeTxFromApi: r.json.closeTx, closeTo: r.json.closeTo, leftoverCkb: r.json.leftoverCkb, toOwnerCkb: r.json.toOwnerCkb, closeTxMs: r.json.closeTxMs, refused: { noAuth: none.json.code, strangerKey: wrong.json.code } };
  });

  if (closeTx) {
    await step("leftover landed at the owner key's address on chain", async () => {
      const before = ownerAfterFunding;
      const t0 = Date.now();
      let s = "unknown";
      while (Date.now() - t0 < 10 * 60_000) {
        s = await txStatus(closeTx).catch(() => "unknown");
        if (s === "committed") break;
        await sleep(5000);
      }
      assert(s === "committed", `close tx is ${s} after 10 min`);
      const paid = await outputsToLockCkb(closeTx, lock);
      assert(paid && paid > 0, "close tx has no output to the owner's lock");
      let after = before;
      for (let i = 0; i < 12 && after < before + paid - 0.001; i++) {
        await sleep(5000);
        after = await cellsCapacityCkb(lock);
      }
      assert(after >= before + paid - 0.001, `owner balance ${before} → ${after}, expected +${paid}`);
      return { closeTx, status: s, toOwnerCkb: paid, reportedByApi: toOwner, ownerBalanceBefore: before, ownerBalanceAfter: after, committedAfterS: Math.round((Date.now() - t0) / 1000) };
    });
  }

  await step("the server restores an operator budget by itself", async () => waitRestored(channelId, events));

  await step("GET /api/budget/<channel> tells the browser budget's whole story", async () => {
    const r = await api("GET", `/api/budget/${channelId}`);
    assert(r.status === 200, `facts ${r.status} ${JSON.stringify(r.json)}`);
    const f = r.json;
    assert(f.ownerKind === "browser" && f.openedReason === "browser_fund" && f.closeTo === address, `owner ${f.ownerKind} ${f.openedReason} ${f.closeTo}`);
    assert(f.openedAt && f.readyAt && f.expiresAt && f.revokedAt, `missing times: ${JSON.stringify({ o: f.openedAt, r: f.readyAt, e: f.expiresAt, v: f.revokedAt })}`);
    assert(Date.parse(f.openedAt) <= Date.parse(f.readyAt) && Date.parse(f.readyAt) <= Date.parse(f.revokedAt), "times out of order");
    assert(f.revokeReason === "browser_revoke", `revokeReason ${f.revokeReason}`);
    assert(f.jobsPaid?.count >= 1 && f.jobsPaid.lastPaymentHash === jobPaymentHash, `jobsPaid ${JSON.stringify(f.jobsPaid)} (job paid ${jobPaymentHash})`);
    assert(f.closeTx === closeTx, `closeTx ${f.closeTx} vs ${closeTx}`);
    const unknown = await api("GET", `/api/budget/0x${"0".repeat(64)}`);
    assert(unknown.status === 404, `unknown channel: ${unknown.status}`);
    return { facts: f };
  });

  if (EXPIRY) {
    let second = "";
    await step("expiry: a second budget from the same key, never revoked", async () => {
      events.seen.length = 0;
      const p = await api("POST", "/api/budget/external/prepare", { ownerLock: lock, amountCkb: 500 });
      assert(p.status === 200, `prepare ${p.status} ${JSON.stringify(p.json)}`);
      const signed = await signer.signOnlyTransaction(ccc.Transaction.from(p.json.unsignedTxCcc));
      const r = await api("POST", "/api/budget/external/submit", { channelId: p.json.channelId, signedTx: { witnesses: signed.witnesses.map((w) => ccc.hexFrom(w)) } });
      assert(r.status === 202, `submit ${r.status} ${JSON.stringify(r.json)}`);
      second = r.json.channelId;
      const t0 = Date.now();
      let b: any = null;
      while (Date.now() - t0 < 5 * 60_000) {
        b = (await api("GET", "/api/budget")).json;
        if (b.channelId === second && b.status === "active") break;
        await sleep(3000);
      }
      assert(b?.channelId === second && b.status === "active", `second budget is ${b?.channelId} ${b?.status}`);
      return { channelId: second, fundingTx: r.json.fundingTx, expiresAt: r.json.expiresAt, readyAt: b.readyAt };
    });
    if (second) {
      await step("expiry: the server closes it back to the key at expiresAt, then restores the operator budget", async () => {
        const f0 = (await api("GET", `/api/budget/${second}`)).json;
        const before = await cellsCapacityCkb(lock);
        const t0 = Date.now();
        let f: any = f0;
        while (Date.now() < Date.parse(f0.expiresAt) + 3 * 60_000) {
          f = (await api("GET", `/api/budget/${second}`)).json;
          if (f.revokedAt) break;
          await sleep(5000);
        }
        assert(f.revokeReason === "expired" && f.revokedAt, `not auto-revoked: ${JSON.stringify({ status: f.status, revokedAt: f.revokedAt, reason: f.revokeReason })}`);
        const lateS = Math.round((Date.parse(f.revokedAt) - Date.parse(f0.expiresAt)) / 1000);
        assert(lateS >= 0 && lateS < 60, `auto-revoke ${lateS} s after expiresAt`);
        const restored = await waitRestored(second, events);
        let tx = "";
        while (!tx && Date.now() - t0 < 25 * 60_000) {
          tx = (await channelOf(second))?.shutdown_transaction_hash ?? "";
          if (!tx) await sleep(5000);
        }
        assert(tx, "no close tx for the expired budget");
        let s = "unknown";
        while (Date.now() - t0 < 30 * 60_000) {
          s = await txStatus(tx).catch(() => "unknown");
          if (s === "committed") break;
          await sleep(5000);
        }
        assert(s === "committed", `expiry close tx is ${s}`);
        const paid = await outputsToLockCkb(tx, lock);
        assert(paid && paid > 0, "expiry close tx pays nothing to the key");
        let after = before;
        for (let i = 0; i < 12 && after < before + paid - 0.001; i++) {
          await sleep(5000);
          after = await cellsCapacityCkb(lock);
        }
        assert(after >= before + paid - 0.001, `key balance ${before} → ${after}, expected +${paid}`);
        return { channelId: second, expiresAt: f0.expiresAt, revokedAt: f.revokedAt, revokedLateS: lateS, closeTx: tx, toOwnerCkb: paid, keyBalanceBefore: before, keyBalanceAfter: after, restored };
      });
    }
  }
  events.stop();

  await step("sweep the test key's CKB to the operator (nothing stranded)", async () => {
    const op = await operatorLock();
    const tx = ccc.Transaction.from({ outputs: [{ lock: { codeHash: op.code_hash, hashType: op.hash_type, args: op.args } }] });
    await tx.completeInputsAll(signer);
    await tx.completeFeeChangeToOutput(signer, 0);
    const hash = await signer.sendTransaction(tx);
    return { sweepTx: hash, amountCkb: money(tx.outputs[0].capacity).ckb, to: scriptToAddress(op) };
  });

  const ok = steps.every((s) => s.ok);
  const out = { ok, startedAt, finishedAt: new Date().toISOString(), ownerAddress: address, steps };
  const dir = process.env.XORV_RUNS_DIR ?? join(process.cwd(), "../../runs");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `e2e-external-${startedAt.replace(/[:.]/g, "-")}.json`);
  writeFileSync(file, JSON.stringify(out, null, 1));
  console.log(`\n${ok ? "PASS" : "FAIL"}  ${steps.filter((s) => s.ok).length}/${steps.length} steps  -> ${file}`);
  process.exit(ok ? 0 : 1);
}

main().catch((e) => {
  console.error((e as Error).message);
  process.exit(1);
});
