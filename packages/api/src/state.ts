// /api/state (switchboard) and /api/proof (everything a judge can check).
// Both are stale-while-revalidate snapshots: a request gets the last snapshot at once (with updatedAt and ageMs) and,
// if it is 3 s old or more, starts one background refresh. No request ever waits on an fnn or CKB RPC, except the very
// first one after a start when there is no snapshot yet. A refresh fans out to every node in parallel with a short
// per-call timeout; a node that does not answer in time keeps its last view, marked stale.

import { listSubscriptions } from "./flows/subscriptions.js";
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

const RPC_TIMEOUT_MS = 1500;
const REFRESH_EVERY_MS = 3000;

class Timeout extends Error {}
function within<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let t: NodeJS.Timeout;
  return Promise.race([p, new Promise<never>((_, rej) => (t = setTimeout(() => rej(new Timeout(`${what} did not answer within ${ms} ms`)), ms)))]).finally(() => clearTimeout(t));
}

/** Stale-while-revalidate holder: get() never waits once a value exists; at most one refresh runs at a time. */
function swr<T>(name: string, build: () => Promise<T>, everyMs: number) {
  let value: T | null = null;
  let at = 0;
  let inflight: Promise<T> | null = null;
  const refresh = (): Promise<T> => {
    if (!inflight) {
      const t0 = performance.now();
      inflight = build()
        .then((v) => {
          value = v;
          at = Date.now();
          const ms = Math.round(performance.now() - t0);
          if (ms > 2500) console.warn(`${name} refresh took ${ms} ms`);
          return v;
        })
        .finally(() => (inflight = null));
    }
    return inflight;
  };
  return {
    async get(): Promise<{ value: T; at: number; refreshing: boolean }> {
      if (value === null) await refresh(); // first request after a start
      else if (Date.now() - at >= everyMs) void refresh().catch((e) => console.error(`${name} refresh:`, (e as Error).message));
      return { value: value as T, at, refreshing: inflight !== null };
    },
    kick(): void {
      void refresh().catch((e) => console.error(`${name} refresh:`, (e as Error).message));
    },
  };
}

let capCache: { at: number; map: Map<string, bigint> } | null = null;
let capRefreshing = false;

/** Channel capacities from the graph: changes rarely, so refreshed in the background at most once a minute. */
async function capacities(): Promise<Map<string, bigint>> {
  if (capCache) {
    if (Date.now() - capCache.at >= 60_000 && !capRefreshing) {
      capRefreshing = true;
      void loadCapacities()
        .catch(() => undefined)
        .finally(() => (capRefreshing = false));
    }
    return capCache.map;
  }
  return within(loadCapacities(), RPC_TIMEOUT_MS, "graph_channels").catch(() => new Map<string, bigint>());
}

async function loadCapacities(): Promise<Map<string, bigint>> {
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
  const prev = ownerCapCache?.address === address ? ownerCapCache.ckb : null;
  const ckb = await within(cellsCapacityCkb(addressToScript(address)), RPC_TIMEOUT_MS, "CKB indexer").catch(() => prev);
  ownerCapCache = { at: Date.now(), address, ckb };
  return ckb;
}

type NodeView = Awaited<ReturnType<typeof freshNodeView>> & { stale?: boolean; staleSince?: string | null; error?: string };
const lastNodeView = new Map<AgentId, NodeView>();

/** A node that does not answer within RPC_TIMEOUT_MS keeps its last view, marked stale, instead of holding up the snapshot. */
async function nodeView(id: AgentId, caps: Map<string, bigint>): Promise<NodeView> {
  try {
    const v = await within(freshNodeView(id, caps), RPC_TIMEOUT_MS, `${NODES[id].name}'s node`);
    lastNodeView.set(id, v);
    return v;
  } catch (e) {
    const prev = lastNodeView.get(id);
    if (prev) return { ...prev, stale: true, staleSince: prev.stale ? (prev.staleSince ?? null) : prev.updatedAt, error: (e as Error).message };
    const meta = NODES[id];
    return { id, name: meta.name, role: meta.role, nodeName: null, pubkey: null, address: null, addressUrl: null, version: null, online: false, peers: 0, channels: [], updatedAt: new Date().toISOString(), stale: false, error: (e as Error).message };
  }
}

async function freshNodeView(id: AgentId, caps: Map<string, bigint>) {
  const meta = NODES[id];
  const ident = await loadIdentity(id);
  const [info, chans] = await Promise.all([viewClient(id).nodeInfo(), rawChannels(id, true, 2000)]);
  const visible = chans.filter((c) => c.state.state_name !== "Closed" || db.prepare("SELECT 1 FROM budget_channels WHERE channel_id = ?").get(c.channel_id));
  const channels: ChannelView[] = visible.map((c) => viewChannel(id, c, caps.get(outpointKey(c.channel_outpoint) ?? "") ?? null));
  return {
    id,
    name: meta.name,
    role: meta.role,
    nodeName: ident.nodeName as string | null,
    pubkey: ident.pubkey as string | null,
    address: ident.address as string | null,
    addressUrl: addressUrl(ident.address) as string | null,
    version: ident.version as string | null,
    online: true,
    peers: Number(hexToBig(info.peers_count)),
    channels,
    updatedAt: new Date().toISOString(),
    stale: false,
  };
}

type BudgetView = Awaited<ReturnType<typeof getBudget>> & { stale?: boolean; error?: string };
let lastBudget: BudgetView | null = null;

async function budgetView(): Promise<BudgetView> {
  try {
    lastBudget = await within(getBudget(), RPC_TIMEOUT_MS + 500, "budget");
    return lastBudget;
  } catch (e) {
    if (lastBudget) return { ...lastBudget, stale: true, error: (e as Error).message };
    throw e;
  }
}

async function freshState() {
  const caps = await capacities();
  // everything in parallel: four nodes, the budget, and (once the budget is known) the owner's on-chain balance
  const [nodes, budget] = await Promise.all([Promise.all(AGENT_IDS.map((id) => nodeView(id, caps))), budgetView()]);
  const addr = budget.closeTo; // the owner of Ava's current budget channel (browser key or the operator's server key)
  const value = {
    network: "testnet",
    updatedAt: new Date().toISOString(),
    explorer: CONFIG.explorer,
    hub: { id: HUB.id, name: HUB.name, pubkey: HUB.pubkey, label: HUB.label },
    nodes,
    stale: nodes.some((n) => n.stale) || Boolean(budget.stale),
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
  return value;
}

const stateSnap = swr("state", freshState, REFRESH_EVERY_MS);
const proofSnap = swr("proof", freshProof, REFRESH_EVERY_MS);

/** After a budget change: refresh in the background now (the request that changed it does not wait). */
export function stateCacheBust(): void {
  stateSnap.kick();
}

/** Start building the first snapshots right after boot so no visitor waits for them. */
export function warmSnapshots(): void {
  stateSnap.kick();
  proofSnap.kick();
}

export async function buildState() {
  const s = await stateSnap.get();
  return { ...s.value, ageMs: Date.now() - s.at, refreshing: s.refreshing };
}

export async function buildProof() {
  const s = await proofSnap.get();
  return { ...s.value, updatedAt: new Date(s.at).toISOString(), ageMs: Date.now() - s.at, refreshing: s.refreshing };
}

async function freshProof() {
  const st = (await stateSnap.get()).value;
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
      requestId: p.requestId,
      route: p.route.map((h) => h.node),
      error: p.error,
      at: p.at,
    })),
    // watches Maya passed on to Ben: every paid update with who paid it (its route starts at the payer's node)
    passedOn: listSubscriptions(200)
      .filter((x) => x.passedAt)
      .map((x) => ({
        subscriptionId: x.subscriptionId,
        provider: x.provider,
        url: x.url,
        status: x.status,
        priceCkb: x.priceCkb,
        passedAt: x.passedAt,
        takenOverAt: x.takenOverAt,
        payer: x.payer,
        recipient: x.recipient,
        ticks: x.ticks,
      })),
    totals: {
      payments: payments.length,
      held: sum("held"),
      settled: sum("settled"),
      cancelled: sum("cancelled"),
      paid: sum("paid"),
      keysend: sum("keysend"),
      failed: sum("failed"),
      gifts: payments.filter((p) => p.flow === "gift" && p.kind === "paid").length,
      returns: payments.filter((p) => p.flow === "return" && p.kind === "keysend").length,
      movedCkb: Math.round(moved.reduce((s, p) => s + p.amountCkb, 0) * 1e8) / 1e8,
      feesCkb: Math.round(moved.reduce((s, p) => s + p.feeCkb, 0) * 1e8) / 1e8,
    },
  };
}
