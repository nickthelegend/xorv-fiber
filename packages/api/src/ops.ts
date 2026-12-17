// Operator CLI (runs on the VPS next to the nodes, with the same env file as the API).
//   node dist/ops.js biscuit-keygen <private-key-out-file>   writes the root key (0600), prints only the public key
//   node dist/ops.js status                                  nodes, channels, budget
//   node dist/ops.js open-budget <ckb>                       owner-funded budget channel (external funding)
//   node dist/ops.js close-channel <node> <channelId> [owner|node]   cooperative close (leftover to owner or the node wallet)
//   node dist/ops.js open-hub-channel <node> <ckb>           node-funded public channel to bottle
//   node dist/ops.js rebalance <provider> <ckb>              provider keysends back to Ava to free inbound liquidity
//   node dist/ops.js pending | abandon <node> <channelId>    list / drop channels that never finished opening
//   node dist/ops.js kai-reset                               before a film take: Kai returns his credits to Maya (keysend via
//                                                            Scout → bottle → Ava); the routing-fee dust left over goes to Scout
//                                                            over their direct channel (no fee), so Kai shows exactly 0 CKB
// No command prints a secret.

import { writeFileSync, existsSync } from "node:fs";
import { AGENT_IDS, HUB, type AgentId, type ProviderId } from "./config.js";
import { newRootKey } from "./auth/biscuit.js";
import { avaOwner, identity, kaiClient, loadIdentity, providerClient, viewClient } from "./nodes.js";
import { hexToBig, bigToHex, ckbToShannons, money } from "./fiber/amount.js";
import { outpointTxHash, type FiberClient } from "./fiber/client.js";
import { getBudget, initBudget, openBudget } from "./flows/budget.js";
import { ownerLock } from "./owner.js";
import { waitPayment } from "./flows/payments.js";
import { db, recordOnchain } from "./db.js";
import { kaiWallet, returnCredits } from "./flows/credits.js";
import { invalidateChannels } from "./channels.js";
import { CONFIG } from "./config.js";

function writer(id: AgentId): FiberClient {
  if (id === "ava") return avaOwner;
  if (id === "kai") return kaiClient;
  return providerClient[id];
}

async function main() {
  const [cmd, ...args] = process.argv.slice(2);
  switch (cmd) {
    case "biscuit-keygen": {
      const out = args[0];
      if (!out) throw new Error("usage: biscuit-keygen <out-file>");
      if (existsSync(out)) throw new Error(`${out} exists; refusing to overwrite`);
      const k = newRootKey();
      writeFileSync(out, k.privateKey + "\n", { mode: 0o600 });
      console.log(k.publicKey);
      return;
    }
    case "status": {
      for (const id of AGENT_IDS) {
        const i = await loadIdentity(id);
        const ch = await viewClient(id).listChannels({ include_closed: true });
        console.log(`${id} ${i.nodeName} ${i.pubkey} ${i.address}`);
        for (const c of ch.channels) {
          console.log(
            `   ${c.channel_id} ${c.state.state_name.padEnd(22)} local ${money(hexToBig(c.local_balance)).ckb} remote ${money(hexToBig(c.remote_balance)).ckb} peer ${c.pubkey === HUB.pubkey ? "bottle" : c.pubkey.slice(0, 10)} funding ${outpointTxHash(c.channel_outpoint)} close ${c.shutdown_transaction_hash ?? "-"}`,
          );
        }
      }
      console.log(JSON.stringify(await getBudget(), null, 1));
      return;
    }
    case "open-budget": {
      for (const id of AGENT_IDS) await loadIdentity(id);
      console.log(JSON.stringify(await openBudget(Number(args[0] ?? 600)), null, 1));
      return;
    }
    case "close-channel": {
      const [node, channelId, to = "node"] = args as [AgentId, string, string];
      const close_script = to === "owner" ? await ownerLock() : undefined;
      await writer(node).shutdownChannel({ channel_id: channelId, ...(close_script ? { close_script } : {}), fee_rate: "0x3e8" });
      for (let i = 0; i < 120; i++) {
        const c = (await viewClient(node).listChannels({ include_closed: true })).channels.find((x) => x.channel_id === channelId);
        if (c?.shutdown_transaction_hash) {
          console.log(`close tx ${c.shutdown_transaction_hash} (${c.state.state_name})`);
          recordOnchain(c.shutdown_transaction_hash, `${node} channel ${channelId.slice(0, 10)}… closed → ${to}`);
          db.prepare("UPDATE budget_channels SET is_current = 0, status = 'revoked', close_tx = ? WHERE channel_id = ?").run(c.shutdown_transaction_hash, channelId);
          return;
        }
        await new Promise((r) => setTimeout(r, 500));
      }
      console.log("shutdown requested; no close tx yet");
      return;
    }
    case "open-hub-channel": {
      const [node, ckb] = args as [AgentId, string];
      await writer(node).connectPeer(HUB.address, true).catch(() => null);
      const r = await writer(node).openChannel({ pubkey: HUB.pubkey, funding_amount: bigToHex(ckbToShannons(Number(ckb))), public: true });
      console.log(JSON.stringify(r));
      return;
    }
    case "abandon": {
      // drop a channel that never finished opening (e.g. external funding the hub did not accept)
      const [node, channelId] = args as [AgentId, string];
      await writer(node).abandonChannel(channelId);
      console.log(`abandoned ${channelId}`);
      return;
    }
    case "pending": {
      for (const id of AGENT_IDS) {
        const ch = await viewClient(id).listChannels({});
        for (const c of ch.channels) if (c.state.state_name !== "ChannelReady") console.log(`${id} ${c.channel_id} ${c.state.state_name} ${JSON.stringify(c.state.state_flags ?? "")}`);
      }
      return;
    }
    case "rebalance": {
      const [p, ckb] = args as [ProviderId, string];
      for (const id of AGENT_IDS) await loadIdentity(id);
      await initBudget({ watch: false });
      const amount = ckbToShannons(Number(ckb));
      const t0 = performance.now();
      const sent = await providerClient[p].sendPayment({ target_pubkey: identity("ava").pubkey, amount: bigToHex(amount), keysend: true });
      const done = await waitPayment(providerClient[p], sent.payment_hash, ["Success", "Failed"], t0);
      console.log(`${p} → ava keysend ${ckb} CKB: ${done.payment.status} in ${done.ms} ms, hash ${sent.payment_hash}, fee ${money(hexToBig(done.payment.fee)).ckb}`);
      return;
    }
    case "kai-reset": {
      for (const id of AGENT_IDS) await loadIdentity(id);
      await initBudget({ watch: false });
      invalidateChannels();
      let w = await kaiWallet();
      console.log(`kai has ${w.spendableCkb} CKB`);
      if (w.spendableCkb >= 1) {
        const r = await returnCredits();
        console.log(`kai → ava keysend ${r.returnedCkb} CKB in ${r.ms} ms, fee ${r.feeCkb}, hash ${r.paymentHash}, route ${r.route}`);
      }
      // the node updates the channel a moment after the payment; then send the dust to Kai's peer directly
      for (let i = 0; i < 20; i++) {
        await new Promise((res) => setTimeout(res, 300));
        invalidateChannels();
        w = await kaiWallet();
        if (w.inFlightCkb === 0) break;
      }
      const dust = BigInt(w.spendableShannons);
      if (dust > 0n) {
        const peer = CONFIG.kaiPeer;
        const t0 = performance.now();
        const sent = await kaiClient.sendPayment({ target_pubkey: identity(peer).pubkey, amount: bigToHex(dust), keysend: true });
        const done = await waitPayment(kaiClient, sent.payment_hash, ["Success", "Failed"], t0);
        console.log(`kai → ${peer} keysend ${money(dust).ckb} CKB dust (direct, no fee): ${done.payment.status} in ${done.ms} ms, hash ${sent.payment_hash}`);
        if (done.payment.status !== "Success") throw new Error(`dust keysend failed: ${done.payment.failed_error ?? "unknown"}`);
      }
      for (let i = 0; i < 20; i++) {
        await new Promise((res) => setTimeout(res, 300));
        invalidateChannels();
        w = await kaiWallet();
        if (w.spendableCkb === 0) break;
      }
      console.log(`kai now has ${w.spendableCkb} CKB`);
      if (w.spendableCkb !== 0) throw new Error("Kai is not at 0 CKB yet; run kai-reset again in a few seconds");
      return;
    }
    default:
      console.log("commands: biscuit-keygen | status | pending | open-budget | close-channel | abandon | open-hub-channel | rebalance | kai-reset");
  }
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error(`error: ${(e as Error).message}`);
    process.exit(1);
  });
