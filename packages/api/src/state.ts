// /api/state (switchboard) and /api/proof (everything a judge can check).

import { AGENT_IDS, CONFIG, HUB, NODES, addressUrl, txUrl, type AgentId } from "./config.js";
import { auth } from "./auth/biscuit.js";
import { db } from "./db.js";
import { hexToBig } from "./fiber/amount.js";
import { outpointKey } from "./fiber/client.js";
import { avaView, identity, loadIdentity, viewClient } from "./nodes.js";
import { rawChannels, viewChannel, type ChannelView } from "./channels.js";
import { getBudget, limits, spentTodayShannons } from "./flows/budget.js";
import { listPayments } from "./flows/payments.js";
import { addressToScript, cellsCapacityCkb } from "./ckb/chain.js";

let capCache: { at: number; map: Map<string, bigint> } | null = null;

async function capacities(): Promise<Map<string, bigint>> {
  if (capCache && Date.now() - capCache.at < 60_000) return capCache.map;
  const map = new Map<string, bigint>();
  const ours = new Set<string>();
  for (const id of AGENT_IDS) {
    try {
      ours.add(identity(id).pubkey);
    } catch {
      /* node down */
    }
  }
  let after: string | undefined;
  for (let page = 0; page < 10; page++) {
    const r = await avaView.graphChannels({ limit: "0x200", ...(after ? { after } : {}) });
    for (const c of r.channels) {
      if (ours.has(c.node1) || ours.has(c.node2)) {
        const k = outpointKey(c.channel_outpoint);
        if (k) map.set(k, hexToBig(c.capacity));
      }
    }
    if (!r.last_cursor || r.channels.length === 0) break;
    after = r.last_cursor;
  }
  capCache = { at: Date.now(), map };
  return map;
}

let ownerCapCache: { at: number; address: string; ckb: number | null } | null = null;
async function ownerOnchain(address: string | null): Promise<number | null> {
  if (!address) return null;
  if (ownerCapCache && ownerCapCache.address === address && Date.now() - ownerCapCache.at < 15_000) return ownerCapCache.ckb;
  const ckb = await cellsCapacityCkb(addressToScript(address)).catch(() => null);
  ownerCapCache = { at: Date.now(), address, ckb };
  return ckb;
}

async function nodeView(id: AgentId, caps: Map<string, bigint>) {
  const meta = NODES[id];
  try {
    const ident = await loadIdentity(id);
    const info = await viewClient(id).nodeInfo();
    const chans = await rawChannels(id, true, 2000);
    const visible = chans.filter((c) => c.state.state_name !== "Closed" || db.prepare("SELECT 1 FROM budget_channels WHERE channel_id = ?").get(c.channel_id));
    const channels: ChannelView[] = visible.map((c) => viewChannel(id, c, caps.get(outpointKey(c.channel_outpoint) ?? "") ?? null));
    return {
      id,
      name: meta.name,
      role: meta.role,
      nodeName: ident.nodeName,
      pubkey: ident.pubkey,
      address: ident.address,
      addressUrl: addressUrl(ident.address),
      version: ident.version,
      online: true,
      peers: Number(hexToBig(info.peers_count)),
      channels,
    };
  } catch (e) {
    return { id, name: meta.name, role: meta.role, nodeName: null, pubkey: null, address: null, addressUrl: null, version: null, online: false, peers: 0, channels: [], error: (e as Error).message };
  }
}

let stateCache: { at: number; value: unknown } | null = null;
export function stateCacheBust(): void {
  stateCache = null;
}

export async function buildState() {
  if (stateCache && Date.now() - stateCache.at < 3000) return stateCache.value;
  const caps = await capacities().catch(() => new Map<string, bigint>());
  const nodes = await Promise.all(AGENT_IDS.map((id) => nodeView(id, caps)));
  const budget = await getBudget();
  const addr = budget.closeTo; // the owner of Ava's current budget channel (browser key or the operator's server key)
  const value = {
    network: "testnet",
    updatedAt: new Date().toISOString(),
    explorer: CONFIG.explorer,
    hub: { id: HUB.id, name: HUB.name, pubkey: HUB.pubkey, label: HUB.label },
    nodes,
    owner: { kind: budget.ownerKind, address: addr, addressUrl: addr ? addressUrl(addr) : null, onchainCkb: await ownerOnchain(addr) },
    budget,
    auth: auth.describe(),
    limits: {
      perJobCapCkb: limits().perJobCapCkb,
      dailyCapCkb: limits().dailyCapCkb,
      ceiling: limits().ceiling,
      spentTodayCkb: Number(spentTodayShannons()) / 1e8,
      chatPerIpPer10Min: CONFIG.chatPerIpPer10Min,
    },
  };
  stateCache = { at: Date.now(), value };
  return value;
}

export async function buildProof() {
  const st = (await buildState()) as { nodes: Awaited<ReturnType<typeof nodeView>>[]; owner: { kind: string | null; address: string | null } };
  const payments = listPayments({ limit: 2000 }).filter((p) => p.kind !== "invoice");
  const onchain = (db.prepare("SELECT tx_hash, label, at FROM onchain ORDER BY at ASC").all() as { tx_hash: string; label: string; at: string }[]).map((r) => ({
    label: r.label,
    txHash: r.tx_hash,
    url: txUrl(r.tx_hash),
    at: r.at,
  }));
  const channels = st.nodes.flatMap((n) =>
    n.channels.map((c) => ({
      node: n.id,
      channelId: c.channelId,
      peer: c.peer.name,
      state: c.state,
      fundedBy: c.fundedBy,
      isBudget: c.isBudget,
      fundingTx: c.fundingTx,
      fundingTxUrl: c.fundingTxUrl,
      closeTx: c.closeTx,
      closeTxUrl: c.closeTxUrl,
    })),
  );
  const sum = (k: string) => payments.filter((p) => p.kind === k).length;
  const moved = payments.filter((p) => ["settled", "paid", "keysend"].includes(p.kind));
  const addr = st.owner.address;
  return {
    network: "testnet",
    generatedAt: new Date().toISOString(),
    nodes: st.nodes.map((n) => ({ id: n.id, name: n.name, pubkey: n.pubkey, address: n.address, addressUrl: n.addressUrl })),
    hub: { id: HUB.id, pubkey: HUB.pubkey, label: HUB.label },
    owner: { kind: st.owner.kind, address: addr, addressUrl: addr ? addressUrl(addr) : null },
    channels,
    onchain,
    payments: payments.map((p) => ({
      paymentHash: p.paymentHash,
      kind: p.kind,
      flow: p.flow,
      from: p.from,
      to: p.to,
      amountCkb: p.amountCkb,
      feeCkb: p.feeCkb,
      latencyMs: p.latencyMs,
      jobId: p.jobId,
      subscriptionId: p.subscriptionId,
      itemId: p.itemId,
      error: p.error,
      at: p.at,
    })),
    totals: {
      payments: payments.length,
      held: sum("held"),
      settled: sum("settled"),
      cancelled: sum("cancelled"),
      paid: sum("paid"),
      keysend: sum("keysend"),
      failed: sum("failed"),
      movedCkb: Math.round(moved.reduce((s, p) => s + p.amountCkb, 0) * 1e8) / 1e8,
      feesCkb: Math.round(moved.reduce((s, p) => s + p.feeCkb, 0) * 1e8) / 1e8,
    },
  };
}
