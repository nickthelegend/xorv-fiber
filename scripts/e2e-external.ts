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
// 8. Restore the operator's budget channel and sweep the test key's CKB to the operator so nothing is stranded.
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
    return { channelId, fundingTx: r.json.fundingTx, submitMs: r.json.submitMs };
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
    return { jobId: j.id, paymentHash: r.paymentHash, heldMs: getJob(j.id).timings.heldMs, settleMs: r.settleMs, channelBalanceBefore: fundedBalance, channelBalanceAfter: after, spentFromThisChannel: spent };
  });

  let closeTx = "";
  let toOwner = 0;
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

  await step("restore the operator's budget channel", async () => {
    const token = process.env.XORV_OWNER_TOKEN;
    assert(token, "XORV_OWNER_TOKEN not in env");
    const r = await api("POST", "/api/budget/open", { amountCkb: 600 }, { authorization: `Bearer ${token}` });
    assert(r.status === 202, `open ${r.status} ${JSON.stringify(r.json)}`);
    const t0 = Date.now();
    let b: any = null;
    while (Date.now() - t0 < 5 * 60_000) {
      b = (await api("GET", "/api/budget")).json;
      if (b.channelId === r.json.channelId && b.status === "active") break;
      await sleep(5000);
    }
    assert(b?.status === "active", `restored budget is ${b?.status}`);
    return { channelId: r.json.channelId, fundingTx: r.json.fundingTx, ownerKind: b.ownerKind };
  });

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
