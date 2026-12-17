// Shapes from docs/API.md (xorv-api HTTP contract).

export type AgentId = "ava" | "kai" | "scout" | "lexi" | "hazy" | "bottle" | string;
export type BuyerId = "ava" | "kai";

export interface Channel {
  channelId: string;
  node: AgentId;
  peer: { pubkey: string; name: string };
  state: string;
  public: boolean;
  localCkb: number;
  remoteCkb: number;
  capacityCkb: number | null;
  inFlightCkb: number;
  pendingTlcs: number;
  fundingTx: string | null;
  fundingTxUrl: string | null;
  closeTx: string | null;
  closeTxUrl: string | null;
  fundedBy: "node" | "owner";
  isBudget: boolean;
  createdAt: string;
}

export interface NodeInfo {
  id: AgentId;
  name: string;
  role: "buyer" | "provider";
  nodeName: string;
  pubkey: string;
  address: string;
  addressUrl: string;
  version: string;
  online: boolean;
  peers: number;
  channels: Channel[];
}

export interface JobsPaid {
  count: number;
  totalCkb: number;
  lastPaymentHash: string | null;
  lastKind: string | null;
  lastAt: string | null;
}

export type RevokeReason = "owner_revoke" | "browser_revoke" | "expired" | "handover" | "closed" | null;

/** Everything a reloaded UI needs to redraw one budget (Budget.history[] and GET /api/budget/:channelId). */
export interface BudgetFacts {
  channelId: string;
  status: string;
  isCurrent?: boolean;
  fundedBy?: string;
  ownerKind?: string;
  openedReason?: string | null;
  closeTo?: string;
  fundingAmountCkb?: number | null;
  fundingTx: string | null;
  fundingTxUrl?: string | null;
  openedAt: string | null;
  readyAt?: string | null;
  expiresAt?: string | null;
  revokedAt?: string | null;
  revokeReason?: RevokeReason | string;
  closeTx: string | null;
  closeTxUrl?: string | null;
  closedAt: string | null;
  jobsPaid?: JobsPaid;
  /** only from GET /api/budget/:channelId */
  spendableCkb?: number | null;
  restore?: Restore;
}
export type BudgetHistory = BudgetFacts;

export interface Restore {
  state: "idle" | "restoring" | "ready" | "waiting_funds" | "failed" | "off" | string;
  message: string | null;
  reason: string | null;
  channelId: string | null;
  fundingTx: string | null;
  amountCkb?: number;
  startedAt?: string | null;
  readyAt: string | null;
  error?: string | null;
  nextAttemptAt?: string | null;
  enabled?: boolean;
}

export interface Budget {
  status: "none" | "opening" | "active" | "closing" | "revoked" | string;
  channelId: string | null;
  fundedBy: "owner" | "node" | null;
  fundingAmountCkb: number | null;
  spendableCkb: number | null;
  inFlightCkb: number | null;
  perJobCapCkb: number;
  dailyCapCkb: number;
  spentTodayCkb: number;
  fundingTx: string | null;
  fundingTxUrl: string | null;
  closeTx: string | null;
  closeTxUrl: string | null;
  closeTo: string | null;
  ownerKind?: "browser" | "server" | null;
  pendingExternal?: { channelId: string; ownerAddress: string; amountCkb: number; expiresAt: string } | null;
  avaToken?: { enabled?: boolean; active: boolean; expiresAt: string | null; revokedAt?: string | null };
  openedReason?: string | null;
  openedAt?: string | null;
  readyAt?: string | null;
  expiresAt?: string | null;
  revokedAt?: string | null;
  revokeReason?: RevokeReason | string;
  closedAt?: string | null;
  jobsPaid?: JobsPaid;
  browserBudgetMinutes?: number;
  restore?: Restore;
  history?: BudgetHistory[];
}

export interface AuthToken {
  holder: string;
  scope: string[];
  ttlS?: number;
  active: boolean;
  expiresAt: string | null;
  revocationId?: string | null;
  revokedAt?: string | null;
}

export interface State {
  network: string;
  updatedAt: string;
  explorer: string;
  hub: { id: string; name: string; pubkey: string; label: string };
  nodes: NodeInfo[];
  owner: { kind?: "browser" | "server"; address: string; addressUrl: string; onchainCkb: number | null };
  budget: Budget;
  auth: { enabled: boolean; node?: string; publicKey: string; tokens: AuthToken[] };
  limits: {
    perJobCapCkb: number;
    dailyCapCkb: number;
    spentTodayCkb: number;
    chatPerIpPer10Min: number;
    ceiling?: { perJobCapCkb: number; dailyCapCkb: number };
  };
}

export type PaymentKind = "invoice" | "held" | "settled" | "cancelled" | "paid" | "keysend" | "failed";
export type Flow = "job" | "buy" | "subscription" | "gift" | "return";

export interface RouteHop {
  node: AgentId;
  pubkey: string;
}

export interface PaymentEvent {
  id: number;
  kind: PaymentKind;
  flow: Flow;
  paymentHash: string;
  from: AgentId;
  to: AgentId;
  amountCkb: number;
  amountShannons?: string;
  feeCkb: number;
  feeShannons?: string;
  route?: RouteHop[];
  routeSource?: string;
  latencyMs: number | null;
  jobId: string | null;
  subscriptionId: string | null;
  itemId: string | null;
  requestId?: string | null;
  status?: string;
  error: string | null;
  at: string;
}

export interface Check {
  name: string;
  pass: boolean;
  detail: string;
  missing?: string[];
}

export interface Verification {
  pass: boolean;
  checks: Check[];
  rubric: { ran: boolean; score: number | null; reasons: string[]; model?: string };
  reasons: string[];
  ms: number;
}

export interface TimelineStep {
  step: string;
  at: string;
  ms?: number | null;
  detail?: string | null;
}

export interface ExtractResult {
  title: string;
  summary: string;
  facts: { fact: string; quote: string }[];
  links: { text: string; url: string }[];
  pageBytes?: number;
  pageHash?: string;
}

export interface TranslateResult {
  targetLanguage: string;
  translation: string;
  backTranslation: string;
  notes?: string;
}

export interface Job {
  id: string;
  sessionId: string | null;
  buyer?: BuyerId;
  provider: AgentId;
  service: string;
  input: Record<string, unknown>;
  priceCkb: number;
  status: string;
  paymentHash: string;
  hashAlgorithm?: string;
  invoice?: string;
  preimage: string | null;
  feeCkb: number | null;
  result: (ExtractResult | TranslateResult | Record<string, unknown>) | null;
  verification: Verification | null;
  timeline?: TimelineStep[];
  timings?: Record<string, number | null>;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Service {
  id: string;
  kind: string;
  priceCkb: number;
  unit: string;
  description: string;
}

export interface CatalogItem {
  itemId: string;
  provider?: string;
  title: string;
  priceCkb: number;
  kind: string;
  bytes: number;
  contentHash: string;
}

export interface Provider {
  id: AgentId;
  name: string;
  tagline: string;
  pubkey: string;
  online: boolean;
  inboundCkb: number | null;
  disclosure: string | null;
  services: Service[];
  catalog: CatalogItem[];
}

export interface Subscription {
  subscriptionId: string;
  provider: AgentId;
  url: string;
  status: string;
  mode: string;
  intervalS: number;
  maxUpdates: number;
  priceCkb: number;
  updates: number;
  paidCkb: number;
  payments: string[];
  lastUpdate: Record<string, unknown> | null;
  error: string | null;
  createdAt: string;
  payer?: BuyerId;
  recipient?: BuyerId;
  payerOwner?: string;
  recipientOwner?: string;
  passedAt?: string | null;
  takenOverAt?: string | null;
  ticks?: Tick[];
}

/** One paid update of a page watch: who paid it and who received it. */
export interface Tick {
  tick: number;
  payer: BuyerId;
  recipient: BuyerId;
  paymentHash: string;
  ms: number;
  feeCkb: number;
  at: string;
}

/** Kai asks Maya for credits: a Fiber invoice issued by Kai's node. */
export interface CreditRequest {
  requestId: string;
  askedBy: BuyerId;
  kind: "asked" | "offered";
  from: "kai";
  fromOwner: string;
  toOwner: string;
  amountCkb: number;
  note: string | null;
  invoice: string;
  paymentHash: string;
  expiresAt: string;
  status: "open" | "paid" | "expired" | "failed";
  paidAt: string | null;
  latencyMs: number | null;
  feeCkb: number | null;
  error: string | null;
  createdAt: string;
}

export interface KaiWallet {
  agent: "kai";
  owner: string;
  spendableCkb: number;
  canReceiveCkb: number;
  inFlightCkb: number;
  perJobCapCkb: number;
  channel: (Channel & { openedBy: string; fundingTx: string | null; fundingTxUrl: string | null }) | null;
  channelState: string;
  pubkey: string;
  address: string;
  addressUrl: string;
}

export interface CreditsState {
  updatedAt: string;
  owners: Record<BuyerId, string>;
  kai: KaiWallet | null;
  kaiError: string | null;
  limits: { giftCapCkb: number; kaiPerJobCapCkb: number };
  requests: CreditRequest[];
  gifts: PaymentEvent[];
  returns: PaymentEvent[];
  totals: { giftedCkb: number; gifts: number };
  passedSubscriptions: Subscription[];
}

export interface ProofPayment {
  paymentHash: string;
  kind: PaymentKind;
  flow: Flow;
  from: AgentId;
  to: AgentId;
  amountCkb: number;
  feeCkb: number;
  latencyMs: number | null;
  jobId: string | null;
  subscriptionId?: string | null;
  itemId?: string | null;
  requestId?: string | null;
  route?: string[];
  error?: string | null;
  at: string;
}

export interface PassedOn {
  subscriptionId: string;
  provider: string;
  url: string;
  status: string;
  priceCkb: number;
  passedAt: string | null;
  takenOverAt: string | null;
  payer: BuyerId;
  recipient: BuyerId;
  ticks: Tick[];
}

export interface Proof {
  network: string;
  generatedAt: string;
  nodes: { id: string; name: string; pubkey: string; address: string; addressUrl: string }[];
  owner: { address: string; addressUrl: string };
  channels: {
    node: string;
    channelId: string;
    peer: string;
    state: string;
    fundedBy: string;
    fundingTx: string | null;
    fundingTxUrl: string | null;
    closeTx: string | null;
    closeTxUrl: string | null;
  }[];
  onchain: { label: string; txHash: string; url: string; at?: string }[];
  payments: ProofPayment[];
  passedOn?: PassedOn[];
  totals: {
    payments: number;
    held?: number;
    settled: number;
    cancelled: number;
    paid: number;
    keysend: number;
    failed?: number;
    gifts?: number;
    returns?: number;
    movedCkb: number;
    feesCkb: number;
  };
}

export interface ApiError {
  error: string;
  code?: string;
  retryAfterS?: number;
}
