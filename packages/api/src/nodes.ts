// One FiberClient per agent node. Ava's node may require Biscuit tokens; each caller role gets its own client.

import { CONFIG, NODES, HUB, type AgentId, type BuyerId, type ProviderId } from "./config.js";
import { FiberClient } from "./fiber/client.js";
import { auth } from "./auth/biscuit.js";
import { scriptToAddress } from "./ckb/chain.js";
import type { Script } from "./fiber/types.js";

/** Ava's payment client: only send_payment / get_payment rights when Biscuit is on. */
export const avaPay = new FiberClient("ava", NODES.ava.rpc, () => auth.token("ava"));
/** Owner client on Ava's node: open/close channels. */
export const avaOwner = new FiberClient("ava(owner)", NODES.ava.rpc, () => auth.token("owner"));
/** Read-only client on Ava's node for the switchboard. */
export const avaView = new FiberClient("ava(view)", NODES.ava.rpc, () => auth.token("switchboard"));

export const providerClient: Record<ProviderId, FiberClient> = {
  scout: new FiberClient("scout", NODES.scout.rpc),
  lexi: new FiberClient("lexi", NODES.lexi.rpc),
  hazy: new FiberClient("hazy", NODES.hazy.rpc),
};

/** Kai's node (Ben's agent). No Biscuit: Kai can only ever spend what is in his channel, which others filled. */
export const kaiClient = new FiberClient("kai", NODES.kai.rpc);

/** The client a buyer agent pays with. */
export function payClient(b: BuyerId): FiberClient {
  return b === "kai" ? kaiClient : avaPay;
}

/** Client used for read-only views of any node. */
export function viewClient(id: AgentId): FiberClient {
  if (id === "ava") return avaView;
  if (id === "kai") return kaiClient;
  return providerClient[id];
}

export interface NodeIdentity {
  id: AgentId;
  pubkey: string;
  nodeName: string | null;
  version: string;
  lock: Script;
  address: string;
}

const identities = new Map<AgentId, NodeIdentity>();

export async function loadIdentity(id: AgentId): Promise<NodeIdentity> {
  const cached = identities.get(id);
  if (cached) return cached;
  const info = await viewClient(id).nodeInfo();
  const ident: NodeIdentity = {
    id,
    pubkey: info.pubkey,
    nodeName: info.node_name,
    version: info.version,
    lock: info.default_funding_lock_script,
    address: scriptToAddress(info.default_funding_lock_script),
  };
  identities.set(id, ident);
  return ident;
}

export function identity(id: AgentId): NodeIdentity {
  const i = identities.get(id);
  if (!i) throw new Error(`node ${id} identity not loaded yet (is its fnn node running?)`);
  return i;
}

export function nameForPubkey(pubkey: string): string {
  if (pubkey === HUB.pubkey) return HUB.name;
  for (const i of identities.values()) if (i.pubkey === pubkey) return i.id;
  return pubkey.slice(0, 10) + "…";
}

/** Path from a node to the hub: every node has a channel with bottle, except Kai, whose only channel is with kaiPeer. */
function toHub(id: AgentId): string[] {
  return id === "kai" ? ["kai", CONFIG.kaiPeer, HUB.id] : [id, HUB.id];
}

/** The route a payment takes, from our topology (fnn 0.10.1 get_payment returns no route). */
export function routeFor(from: AgentId, to: AgentId) {
  let path: string[];
  if (from === "kai" && to === CONFIG.kaiPeer) path = ["kai", to];
  else if (from === CONFIG.kaiPeer && to === "kai") path = [from, "kai"];
  else {
    const a = toHub(from);
    const b = toHub(to).reverse();
    path = [...a, ...b.slice(1)];
  }
  return path.map((n) => ({ node: n, pubkey: n === HUB.id ? HUB.pubkey : (identities.get(n as AgentId)?.pubkey ?? null) }));
}
