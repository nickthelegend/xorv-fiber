// Typed JSON-RPC client for one fnn node. Plain HTTP POST to the node's 127.0.0.1 RPC port.
// When the node has Biscuit auth on, `token()` returns the bearer token for the caller's role.

import type {
  Channel,
  CkbTransaction,
  GraphChannel,
  InvoiceResult,
  NewInvoiceParams,
  NodeInfo,
  Payment,
  Peer,
  Script,
  SendPaymentParams,
} from "./types.js";

export class FiberRpcError extends Error {
  constructor(
    public node: string,
    public method: string,
    public rpcCode: number | null,
    message: string,
  ) {
    super(`${node}.${method}: ${message}`);
    this.name = "FiberRpcError";
  }
}

export type TokenSource = () => string | null;

let rpcId = 1;

export class FiberClient {
  constructor(
    public readonly label: string,
    private readonly url: string,
    private readonly token: TokenSource = () => null,
  ) {}

  /** Same node, different credentials (e.g. Ava's narrow payment token vs the owner's channel token). */
  withToken(label: string, token: TokenSource): FiberClient {
    return new FiberClient(label, this.url, token);
  }

  async call<T>(method: string, params?: object, timeoutMs = 30_000): Promise<T> {
    const body = JSON.stringify({ jsonrpc: "2.0", id: rpcId++, method, params: params === undefined ? [] : [params] });
    const headers: Record<string, string> = { "content-type": "application/json" };
    const tok = this.token();
    if (tok) headers.authorization = `Bearer ${tok}`;
    let res: Response;
    try {
      res = await fetch(this.url, { method: "POST", headers, body, signal: AbortSignal.timeout(timeoutMs) });
    } catch (e) {
      throw new FiberRpcError(this.label, method, null, `node unreachable (${(e as Error).message})`);
    }
    const text = await res.text();
    if (!res.ok) {
      throw new FiberRpcError(this.label, method, res.status, `HTTP ${res.status}: ${text.slice(0, 300)}`);
    }
    let json: { result?: T; error?: { code: number; message: string; data?: unknown } };
    try {
      json = JSON.parse(text);
    } catch {
      throw new FiberRpcError(this.label, method, null, `bad JSON from node: ${text.slice(0, 200)}`);
    }
    if (json.error) {
      const data = json.error.data ? ` (${typeof json.error.data === "string" ? json.error.data : JSON.stringify(json.error.data)})` : "";
      throw new FiberRpcError(this.label, method, json.error.code, `${json.error.message}${data}`);
    }
    return json.result as T;
  }

  /** Runs an RPC and measures its round trip. */
  async timed<T>(method: string, params?: object, timeoutMs?: number): Promise<{ result: T; ms: number }> {
    const t0 = performance.now();
    const result = await this.call<T>(method, params, timeoutMs);
    return { result, ms: Math.round(performance.now() - t0) };
  }

  nodeInfo() {
    return this.call<NodeInfo>("node_info", undefined, 3_000);
  }
  listPeers() {
    return this.call<{ peers: Peer[] }>("list_peers");
  }
  connectPeer(address: string, save = true) {
    return this.call<null>("connect_peer", { address, save });
  }
  listChannels(opts: { pubkey?: string; include_closed?: boolean } = {}) {
    return this.call<{ channels: Channel[] }>("list_channels", opts);
  }
  openChannel(p: { pubkey: string; funding_amount: string; public?: boolean; shutdown_script?: Script }) {
    return this.call<{ temporary_channel_id: string }>("open_channel", p);
  }
  openChannelWithExternalFunding(p: {
    pubkey: string;
    funding_amount: string;
    public?: boolean;
    shutdown_script: Script;
    funding_lock_script: Script;
  }) {
    return this.call<{ channel_id: string; unsigned_funding_tx: CkbTransaction }>("open_channel_with_external_funding", p, 120_000);
  }
  submitSignedFundingTx(channel_id: string, signed_funding_tx: CkbTransaction) {
    return this.call<{ channel_id: string; funding_tx_hash: string }>("submit_signed_funding_tx", { channel_id, signed_funding_tx }, 60_000);
  }
  abandonChannel(channel_id: string) {
    return this.call<null>("abandon_channel", { channel_id });
  }
  shutdownChannel(p: { channel_id: string; close_script?: Script; fee_rate?: string; force?: boolean }) {
    return this.call<null>("shutdown_channel", p, 60_000);
  }
  newInvoice(p: NewInvoiceParams) {
    return this.call<InvoiceResult>("new_invoice", p);
  }
  getInvoice(payment_hash: string) {
    return this.call<InvoiceResult>("get_invoice", { payment_hash });
  }
  parseInvoice(invoice: string) {
    return this.call<{ invoice: InvoiceResult["invoice"] }>("parse_invoice", { invoice });
  }
  cancelInvoice(payment_hash: string) {
    return this.call<InvoiceResult>("cancel_invoice", { payment_hash });
  }
  settleInvoice(payment_hash: string, payment_preimage: string) {
    return this.call<null>("settle_invoice", { payment_hash, payment_preimage });
  }
  sendPayment(p: SendPaymentParams) {
    return this.call<Payment>("send_payment", p, 60_000);
  }
  getPayment(payment_hash: string) {
    return this.call<Payment>("get_payment", { payment_hash });
  }
  listPayments(p: { status?: string; limit?: string; after?: string } = {}) {
    return this.call<{ payments: Payment[]; last_cursor: string | null }>("list_payments", p);
  }
  graphNodes(p: { limit?: string; after?: string } = {}) {
    return this.call<{ nodes: { pubkey: string; node_name: string; version?: string; auto_accept_min_ckb_funding_amount: string }[]; last_cursor: string | null }>("graph_nodes", p, 20_000);
  }
  graphChannels(p: { limit?: string; after?: string } = {}) {
    return this.call<{ channels: GraphChannel[]; last_cursor: string | null }>("graph_channels", p, 20_000);
  }
}

/** Funding tx hash from a channel outpoint (fnn returns either a 36-byte hex string or an {tx_hash, index} object). */
export function outpointTxHash(op: Channel["channel_outpoint"]): string | null {
  if (!op) return null;
  if (typeof op === "string") return op.length >= 66 ? op.slice(0, 66) : null;
  return op.tx_hash ?? null;
}

export function outpointKey(op: Channel["channel_outpoint"]): string | null {
  if (!op) return null;
  if (typeof op === "string") return op.toLowerCase();
  return `${op.tx_hash}:${op.index}`.toLowerCase();
}
