// Channel views shared by the API, the budget and the guardrails.

import { HUB, txUrl, type AgentId, type ProviderId } from "./config.js";
import { outpointTxHash } from "./fiber/client.js";
import type { Channel } from "./fiber/types.js";
import { hexToBig, money } from "./fiber/amount.js";
import { nameForPubkey, viewClient } from "./nodes.js";
import { db } from "./db.js";

export interface ChannelView {
  channelId: string;
  node: AgentId;
  peer: { pubkey: string; name: string };
  state: string;
  public: boolean;
  localCkb: number;
  localShannons: string;
  remoteCkb: number;
  remoteShannons: string;
  capacityCkb: number | null;
  capacityShannons: string | null;
  inFlightCkb: number;
  pendingTlcs: number;
  fundingTx: string | null;
  fundingTxUrl: string | null;
  closeTx: string | null;
  closeTxUrl: string | null;
  fundedBy: "node" | "owner";
  isBudget: boolean;
  createdAt: string | null;
}

const cache = new Map<string, { at: number; channels: Channel[] }>();

export async function rawChannels(id: AgentId, includeClosed = false, maxAgeMs = 1000): Promise<Channel[]> {
  const key = `${id}:${includeClosed}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < maxAgeMs) return hit.channels;
  const r = await viewClient(id).listChannels(includeClosed ? { include_closed: true } : {});
  cache.set(key, { at: Date.now(), channels: r.channels });
  return r.channels;
}

export function invalidateChannels(): void {
  cache.clear();
}

function budgetRow(channelId: string): { funded_by: string; is_current: number; close_tx: string | null } | undefined {
  return db.prepare("SELECT funded_by, is_current, close_tx FROM budget_channels WHERE channel_id = ?").get(channelId) as never;
}

export function viewChannel(node: AgentId, c: Channel, capacity: bigint | null = null): ChannelView {
  const local = hexToBig(c.local_balance);
  const remote = hexToBig(c.remote_balance);
  const inflight = hexToBig(c.offered_tlc_balance) + hexToBig(c.received_tlc_balance);
  const funding = outpointTxHash(c.channel_outpoint);
  const row = budgetRow(c.channel_id);
  const closeTx = c.shutdown_transaction_hash ?? row?.close_tx ?? null;
  return {
    channelId: c.channel_id,
    node,
    peer: { pubkey: c.pubkey, name: nameForPubkey(c.pubkey) },
    state: c.state.state_name,
    public: c.is_public,
    localCkb: money(local).ckb,
    localShannons: local.toString(),
    remoteCkb: money(remote).ckb,
    remoteShannons: remote.toString(),
    capacityCkb: capacity !== null ? money(capacity).ckb : null,
    capacityShannons: capacity !== null ? capacity.toString() : null,
    inFlightCkb: money(inflight).ckb,
    pendingTlcs: Array.isArray(c.pending_tlcs) ? c.pending_tlcs.length : 0,
    fundingTx: funding,
    fundingTxUrl: funding ? txUrl(funding) : null,
    closeTx,
    closeTxUrl: closeTx ? txUrl(closeTx) : null,
    fundedBy: row?.funded_by === "owner" ? "owner" : "node",
    isBudget: node === "ava" && row?.is_current === 1,
    createdAt: c.created_at ? new Date(Number(hexToBig(c.created_at))).toISOString() : null,
  };
}

/** How much more a provider can receive through bottle right now (sum of remote balances on ready hub channels). */
export async function providerInbound(p: ProviderId): Promise<bigint> {
  const chans = await rawChannels(p);
  return chans
    .filter((c) => c.state.state_name === "ChannelReady" && c.pubkey === HUB.pubkey)
    .reduce((s, c) => s + hexToBig(c.remote_balance), 0n);
}
