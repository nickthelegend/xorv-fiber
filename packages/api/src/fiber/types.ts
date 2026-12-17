// Shapes of the fnn v0.10.1 JSON-RPC responses we use (see the fnn RPC README for the full list).
// u128/u64 values arrive as 0x-prefixed hex strings.

export type Hex = string;

export interface Script {
  code_hash: Hex;
  hash_type: "type" | "data" | "data1" | "data2";
  args: Hex;
}

export interface OutPoint {
  tx_hash: Hex;
  index: Hex;
}

export interface NodeInfo {
  version: string;
  commit_hash: string;
  pubkey: Hex;
  node_name: string | null;
  addresses: string[];
  chain_hash: Hex;
  default_funding_lock_script: Script;
  tlc_expiry_delta: Hex;
  tlc_min_value: Hex;
  tlc_fee_proportional_millionths: Hex;
  channel_count: Hex;
  pending_channel_count: Hex;
  peers_count: Hex;
  open_channel_auto_accept_min_ckb_funding_amount: Hex;
  auto_accept_channel_ckb_funding_amount: Hex;
}

export interface ChannelState {
  state_name: string;
  state_flags: unknown;
}

export interface Channel {
  channel_id: Hex;
  is_public: boolean;
  is_acceptor: boolean;
  is_one_way?: boolean;
  channel_outpoint: Hex | OutPoint | null;
  pubkey: Hex;
  funding_udt_type_script: Script | null;
  state: ChannelState;
  local_balance: Hex;
  offered_tlc_balance: Hex;
  remote_balance: Hex;
  received_tlc_balance: Hex;
  pending_tlcs: unknown[];
  latest_commitment_transaction_hash: Hex | null;
  created_at: Hex;
  enabled: boolean;
  tlc_expiry_delta: Hex;
  tlc_fee_proportional_millionths: Hex;
  shutdown_transaction_hash: Hex | null;
  failure_detail?: string | null;
}

export type PaymentStatus = "Created" | "Inflight" | "Success" | "Failed";

export interface Payment {
  payment_hash: Hex;
  payment_preimage: Hex | null;
  status: PaymentStatus;
  created_at: Hex;
  last_updated_at: Hex;
  failed_error: string | null;
  fee: Hex;
  custom_records: Record<string, Hex> | null;
  routers?: { nodes: { pubkey: Hex; amount: Hex; channel_outpoint: Hex | OutPoint }[] }[];
}

export type InvoiceStatus = "Open" | "Cancelled" | "Expired" | "Received" | "Paid";

export interface CkbInvoice {
  currency: string;
  amount: Hex | null;
  signature: string | null;
  data: {
    timestamp: Hex;
    payment_hash: Hex;
    attrs: Record<string, unknown>[];
  };
}

export interface InvoiceResult {
  invoice_address: string;
  invoice: CkbInvoice;
  status?: InvoiceStatus;
}

export interface NewInvoiceParams {
  amount: Hex;
  currency: "Fibt";
  description?: string;
  payment_preimage?: Hex;
  payment_hash?: Hex;
  hash_algorithm?: "ckb_hash" | "sha256";
  expiry?: Hex;
  final_expiry_delta?: Hex;
  allow_mpp?: boolean;
}

export interface SendPaymentParams {
  target_pubkey?: Hex;
  amount?: Hex;
  payment_hash?: Hex;
  invoice?: string;
  keysend?: boolean;
  dry_run?: boolean;
  max_fee_amount?: Hex;
  max_fee_rate?: Hex;
  timeout?: Hex;
  custom_records?: Record<string, Hex>;
}

export interface Peer {
  pubkey: Hex;
  address: string;
}

export interface GraphChannel {
  channel_outpoint: Hex | OutPoint;
  node1: Hex;
  node2: Hex;
  capacity: Hex;
  created_timestamp: Hex;
}

export interface CkbTransaction {
  version: Hex;
  cell_deps: unknown[];
  header_deps: Hex[];
  inputs: unknown[];
  outputs: unknown[];
  outputs_data: Hex[];
  witnesses: Hex[];
}
