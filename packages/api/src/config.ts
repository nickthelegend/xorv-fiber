// Runtime configuration. Everything secret comes from the environment (root-only env file on the VPS);
// nothing here is a secret.

export type AgentId = "ava" | "scout" | "lexi" | "hazy" | "kai";
export type ProviderId = "scout" | "lexi" | "hazy";
/** Buyer agents: Ava works for Maya (budget = an owner-funded channel); Kai works for Ben (credits = what others sent him). */
export type BuyerId = "ava" | "kai";

function env(name: string, fallback?: string): string {
  const v = process.env[name];
  if (v === undefined || v === "") {
    if (fallback === undefined) throw new Error(`missing env ${name}`);
    return fallback;
  }
  return v;
}

function num(name: string, fallback: number): number {
  const v = process.env[name];
  if (!v) return fallback;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`env ${name} is not a number: ${v}`);
  return n;
}

export const NODES: Record<AgentId, { name: string; role: "buyer" | "provider"; rpc: string }> = {
  ava: { name: "Ava", role: "buyer", rpc: env("XORV_RPC_AVA", "http://127.0.0.1:8237") },
  scout: { name: "Scout", role: "provider", rpc: env("XORV_RPC_SCOUT", "http://127.0.0.1:8227") },
  lexi: { name: "Lexi", role: "provider", rpc: env("XORV_RPC_LEXI", "http://127.0.0.1:8247") },
  hazy: { name: "Hazy", role: "provider", rpc: env("XORV_RPC_HAZY", "http://127.0.0.1:8257") },
  kai: { name: "Kai", role: "buyer", rpc: env("XORV_RPC_KAI", "http://127.0.0.1:8287") },
};

export const AGENT_IDS: AgentId[] = ["ava", "scout", "lexi", "hazy", "kai"];
export const BUYER_IDS: BuyerId[] = ["ava", "kai"];
/** Who each buyer agent works for (the two people in the demo). */
export const OWNER_OF: Record<BuyerId, string> = { ava: "Maya", kai: "Ben" };
export const PROVIDER_IDS: ProviderId[] = ["scout", "lexi", "hazy"];

// The public testnet routing node every one of our nodes has a channel with.
export const HUB = {
  id: "bottle",
  name: "bottle",
  pubkey: "02b6d4e3ab86a2ca2fad6fae0ecb2e1e559e0b911939872a90abdda6d20302be71",
  address: "/ip4/18.162.235.225/tcp/8119/p2p/QmXen3eUHhywmutEzydCsW4hXBoeVmdET2FJvMX69XJ1Eo",
  label: "CkbaNode-1, public Fiber testnet node",
};

export const CONFIG = {
  port: num("XORV_PORT", 8790),
  host: env("XORV_HOST", "127.0.0.1"),
  dataDir: env("XORV_DATA_DIR", "./data"),
  ckbRpc: env("XORV_CKB_RPC", "https://testnet.ckbapp.dev/"),
  explorer: "https://testnet.explorer.nervos.org",
  currency: "Fibt" as const,
  model: env("XORV_MODEL", "claude-haiku-5-5"),
  // money limits
  perJobCapCkb: num("XORV_PER_JOB_CAP_CKB", 20),
  dailyCapCkb: num("XORV_DAILY_CAP_CKB", 150),
  // Pass it on: Kai's credits are his real outbound balance; gifts come out of Ava's budget (and count toward its caps)
  kaiPerJobCapCkb: num("XORV_KAI_PER_JOB_CAP_CKB", 10),
  giftCapCkb: num("XORV_GIFT_CAP_CKB", 50),
  /** The node Kai's only channel is with (that node funded it, so Kai starts with 0 CKB to spend). */
  kaiPeer: env("XORV_KAI_PEER", "scout") as ProviderId,
  // public demo limits
  chatPerIpPer10Min: num("XORV_CHAT_PER_IP_PER_10MIN", 12),
  chatPerDay: num("XORV_CHAT_PER_DAY", 400),
  requestsPerIpPerMin: num("XORV_REQ_PER_IP_PER_MIN", 120),
  faucetPerDay: num("XORV_FAUCET_PER_DAY", 30),
  faucetPerAddressS: num("XORV_FAUCET_PER_ADDRESS_S", 3600),
  faucetUrl: env("XORV_FAUCET_URL", "https://faucet-api.nervos.org/claim_events"),
  // Ava is never left without a budget: when the live budget ends, the operator's key opens a new one.
  autoRestore: env("XORV_AUTO_RESTORE", "1") !== "0",
  restoreCkb: num("XORV_RESTORE_CKB", 600),
  restoreMaxPerHour: num("XORV_RESTORE_MAX_PER_HOUR", 6),
  // A visitor's browser-funded budget is closed back to the visitor's key after this many minutes (from submit).
  browserBudgetMinutes: num("XORV_BROWSER_BUDGET_MIN", 15),
  // Hold invoices: a held payment lasts at most min(invoice expiry, final TLC expiry). Keep both short so a job's money
  // can never be stuck long: invoice expiry 15 min, final_expiry_delta 160 min (the minimum fnn 0.10.1 release accepts).
  jobInvoiceExpiryS: num("XORV_JOB_INVOICE_EXPIRY_S", 900),
  jobFinalExpiryDeltaMs: num("XORV_JOB_FINAL_EXPIRY_MS", 160 * 60 * 1000),
  // secrets: paths and tokens (values never logged)
  ownerToken: process.env.XORV_OWNER_TOKEN ?? "",
  ownerKeyFile: env("XORV_OWNER_KEY_FILE", "/opt/hk/xorv-fiber/secrets/owner.key"),
  biscuitRootKeyFile: process.env.XORV_BISCUIT_ROOT_KEY_FILE ?? "",
  avaTokenTtlS: num("XORV_AVA_TOKEN_TTL_S", 900),
  corsExtraOrigins: (process.env.XORV_CORS_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean),
  publicHost: env("XORV_PUBLIC_HOST", "xorv-fiber.201-18-198-162.sslip.io"),
  commit: process.env.XORV_COMMIT ?? "dev",
};

export const PRICES = {
  scout: { extract: 8, watch: 1 },
  hazy: { extract: 3 },
  lexi: { translate: 5 },
};

export function txUrl(hash: string): string {
  return `${CONFIG.explorer}/transaction/${hash}`;
}
export function addressUrl(addr: string): string {
  return `${CONFIG.explorer}/address/${addr}`;
}
