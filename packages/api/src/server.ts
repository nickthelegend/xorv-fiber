// HTTP API (node:http). JSON routes + SSE streams. See docs/API.md for the contract.

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { AGENT_IDS, CONFIG } from "./config.js";
import { bus } from "./bus.js";
import { buildProof, buildState, stateCacheBust } from "./state.js";
import { listProviders } from "./providersView.js";
import { chat, type ChatEvent } from "./agents/ava.js";
import { getJob, listJobs } from "./flows/jobs.js";
import { listPayments } from "./flows/payments.js";
import { listSubscriptions } from "./flows/subscriptions.js";
import { creditsState } from "./flows/credits.js";
import { GuardError, getBudget, getBudgetFacts, openBudget, prepareExternal, revokeBudget, setLimits, submitExternal, verifyRevokeProof, waitCommitted } from "./flows/budget.js";
import { balance, claimFaucet } from "./faucet.js";
import { viewClient } from "./nodes.js";
import { db, recordOnchain } from "./db.js";

// --- helpers ---

function clientIp(req: IncomingMessage): string {
  const xff = req.headers["x-forwarded-for"];
  const first = (Array.isArray(xff) ? xff[0] : xff)?.split(",")[0]?.trim();
  return first || req.socket.remoteAddress || "unknown";
}

function allowedOrigin(origin: string | undefined): string | null {
  if (!origin) return null;
  if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return origin;
  if (/^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)*\.vercel\.app$/.test(origin)) return origin;
  if (origin === `https://${CONFIG.publicHost}`) return origin;
  if (CONFIG.corsExtraOrigins.includes(origin)) return origin;
  return null;
}

function cors(req: IncomingMessage, res: ServerResponse): void {
  const o = allowedOrigin(req.headers.origin);
  if (o) {
    res.setHeader("access-control-allow-origin", o);
    res.setHeader("vary", "origin");
    res.setHeader("access-control-allow-methods", "GET, POST, OPTIONS");
    res.setHeader("access-control-allow-headers", "content-type, authorization");
    res.setHeader("access-control-max-age", "600");
  }
}

function json(res: ServerResponse, status: number, body: unknown): void {
  const s = JSON.stringify(body, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(s);
}

function fail(res: ServerResponse, status: number, code: string, error: string, extra: object = {}): void {
  json(res, status, { error, code, ...extra });
}

async function readBody(req: IncomingMessage, max = 64_000): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > max) throw new GuardError("too_large", "request body too large");
    chunks.push(c as Buffer);
  }
  if (!chunks.length) return {};
  try {
    const v = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    return v && typeof v === "object" ? v : {};
  } catch {
    throw new GuardError("bad_json", "body is not valid JSON");
  }
}

function sseStart(res: ServerResponse): void {
  res.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache, no-transform",
    connection: "keep-alive",
    "x-accel-buffering": "no",
  });
  res.write(": open\n\n");
}

function sseSend(res: ServerResponse, event: string, data: unknown, id?: number): void {
  if (res.writableEnded) return;
  res.write(`${id !== undefined ? `id: ${id}\n` : ""}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function ownerOk(req: IncomingMessage): boolean {
  const h = req.headers.authorization ?? "";
  const tok = h.startsWith("Bearer ") ? h.slice(7).trim() : "";
  if (!CONFIG.ownerToken || !tok) return false;
  const a = Buffer.from(tok);
  const b = Buffer.from(CONFIG.ownerToken);
  return a.length === b.length && timingSafeEqual(a, b);
}

// --- rate limits ---

const hits = new Map<string, number[]>();
function limited(key: string, max: number, windowMs: number): number | null {
  const now = Date.now();
  const arr = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
  if (arr.length >= max) {
    hits.set(key, arr);
    return Math.ceil((windowMs - (now - arr[0])) / 1000);
  }
  arr.push(now);
  hits.set(key, arr);
  return null;
}
setInterval(() => {
  const now = Date.now();
  for (const [k, arr] of hits) if (arr.every((t) => now - t > 24 * 3600 * 1000)) hits.delete(k);
}, 10 * 60_000).unref();

let chatDay = "";
let chatCount = 0;

// --- routes ---

async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
  cors(req, res);
  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }
  const url = new URL(req.url ?? "/", "http://x");
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const ip = clientIp(req);

  if (path !== "/api/events") {
    const wait = limited(`req:${ip}`, CONFIG.requestsPerIpPerMin, 60_000);
    if (wait !== null) return fail(res, 429, "rate_limited", "too many requests", { retryAfterS: wait });
  }

  if (req.method === "GET" && (path === "/api/health" || path === "/health")) {
    const nodes: Record<string, boolean> = {};
    await Promise.all(
      AGENT_IDS.map(async (id) => {
        nodes[id] = await viewClient(id)
          .nodeInfo()
          .then(() => true)
          .catch(() => false);
      }),
    );
    return json(res, 200, { ok: Object.values(nodes).every(Boolean), nodes, version: "0.1.0", commit: CONFIG.commit });
  }
  if (req.method === "GET" && path === "/api/state") return json(res, 200, await buildState());
  if (req.method === "GET" && path === "/api/budget") return json(res, 200, await getBudget());
  if (req.method === "GET" && /^\/api\/budget\/0x[0-9a-fA-F]{64}$/.test(path)) return json(res, 200, await getBudgetFacts(path.slice("/api/budget/".length)));
  if (req.method === "GET" && path === "/api/providers") return json(res, 200, { providers: await listProviders() });
  if (req.method === "GET" && path === "/api/jobs") {
    const limit = Math.min(200, Number(url.searchParams.get("limit") ?? 50) || 50);
    const buyer = url.searchParams.get("buyer");
    return json(res, 200, { jobs: listJobs(limit, buyer === "kai" || buyer === "ava" ? buyer : undefined) });
  }
  if (req.method === "GET" && path.startsWith("/api/jobs/")) {
    const id = decodeURIComponent(path.slice("/api/jobs/".length));
    try {
      return json(res, 200, getJob(id));
    } catch {
      return fail(res, 404, "not_found", "no such job");
    }
  }
  if (req.method === "GET" && path === "/api/subscriptions") return json(res, 200, { subscriptions: listSubscriptions() });
  if (req.method === "GET" && path === "/api/payments") {
    const since = url.searchParams.get("since");
    return json(res, 200, { payments: listPayments(since ? { since: Number(since) } : { limit: 200 }) });
  }
  if (req.method === "GET" && path === "/api/proof") return json(res, 200, await buildProof());
  if (req.method === "GET" && path === "/api/credits") return json(res, 200, await creditsState());

  if (req.method === "GET" && path === "/api/events") {
    sseStart(res);
    const since = url.searchParams.get("since") ?? (req.headers["last-event-id"] as string | undefined);
    const last = (db.prepare("SELECT MAX(id) AS m FROM payments").get() as { m: number | null }).m ?? 0;
    sseSend(res, "hello", { serverTime: new Date().toISOString(), lastId: last });
    if (since !== undefined && since !== null && since !== "") {
      for (const p of listPayments({ since: Number(since), limit: 500 })) sseSend(res, "payment", p, p.id);
    }
    const off = bus.subscribe((ev) => sseSend(res, ev.type, ev.data, ev.type === "payment" ? (ev.data as { id: number }).id : undefined));
    const ping = setInterval(() => res.write(": ping\n\n"), 20_000);
    req.on("close", () => {
      off();
      clearInterval(ping);
    });
    return;
  }

  if (req.method === "POST" && path === "/api/chat") {
    const body = await readBody(req);
    const message = typeof body.message === "string" ? body.message.trim() : "";
    if (!message) return fail(res, 400, "bad_input", "message is required");
    const wait = limited(`chat:${ip}`, CONFIG.chatPerIpPer10Min, 10 * 60_000);
    if (wait !== null) return fail(res, 429, "rate_limited", `chat limit: ${CONFIG.chatPerIpPer10Min} messages per 10 minutes`, { retryAfterS: wait });
    const day = new Date().toISOString().slice(0, 10);
    if (day !== chatDay) {
      chatDay = day;
      chatCount = 0;
    }
    if (++chatCount > CONFIG.chatPerDay) return fail(res, 429, "daily_chat_cap", "the public demo reached today's message cap; try again tomorrow (UTC)");
    sseStart(res);
    let closed = false;
    req.on("close", () => (closed = true));
    const ping = setInterval(() => !closed && res.write(": ping\n\n"), 15_000);
    const agent = body.agent === "kai" ? "kai" : "ava";
    await chat(
      message,
      typeof body.sessionId === "string" ? body.sessionId : undefined,
      (ev: ChatEvent) => {
        if (!closed) sseSend(res, ev.type, ev.data);
      },
      agent,
    );
    clearInterval(ping);
    res.end();
    return;
  }

  if (req.method === "GET" && path === "/api/balance") return json(res, 200, await balance(url.searchParams.get("address")));
  if (req.method === "POST" && path === "/api/faucet") {
    const wait = limited(`faucet:${ip}`, 3, 3600_000);
    if (wait !== null) return fail(res, 429, "rate_limited", "faucet limit: 3 claims per IP per hour", { retryAfterS: wait });
    return json(res, 200, await claimFaucet(await readBody(req)));
  }
  if (req.method === "POST" && path === "/api/budget/external/prepare") {
    const wait = limited(`prepare:${ip}`, 6, 10 * 60_000);
    if (wait !== null) return fail(res, 429, "rate_limited", "prepare limit: 6 per IP per 10 minutes", { retryAfterS: wait });
    return json(res, 200, await prepareExternal(await readBody(req, 16_000)));
  }
  if (req.method === "POST" && path === "/api/budget/external/submit") {
    stateCacheBust();
    return json(res, 202, await submitExternal(await readBody(req, 256_000)));
  }

  if (req.method === "POST" && path === "/api/budget/revoke") {
    const body = await readBody(req);
    let channelId = typeof body.channelId === "string" ? body.channelId.toLowerCase() : undefined;
    const operator = ownerOk(req);
    if (!operator) {
      // a browser owner proves they hold the key the channel was funded from
      if (!body.proof) return fail(res, 401, "unauthorized", "owner token (Authorization: Bearer …) or an owner key proof {proof: {message, signature, publicKey}} is required");
      channelId = verifyRevokeProof(channelId, body.proof);
    }
    stateCacheBust();
    // only the operator may switch auto-restore off (restore: false); a visitor's revoke always brings the operator budget back
    const r = await revokeBudget(channelId, { reason: operator ? "owner_revoke" : "browser_revoke", restore: operator && body.restore === false ? false : undefined });
    if (r.closeTx) {
      const closeTx = r.closeTx;
      void waitCommitted(closeTx).then(async (s) => {
        if (s === "committed") recordOnchain(closeTx, "budget channel close → owner (committed)");
        bus.publish({ type: "budget", data: { ...(await getBudget()), closeTxStatus: s } });
      });
    }
    return json(res, 200, r);
  }
  if (req.method === "POST" && path === "/api/budget/limits") {
    if (!ownerOk(req)) return fail(res, 401, "unauthorized", "owner token required (Authorization: Bearer …)");
    const body = await readBody(req);
    stateCacheBust();
    return json(res, 200, await setLimits(body));
  }
  if (req.method === "POST" && path === "/api/budget/open") {
    if (!ownerOk(req)) return fail(res, 401, "unauthorized", "owner token required (Authorization: Bearer …)");
    const body = await readBody(req);
    const amount = typeof body.amountCkb === "number" ? body.amountCkb : 600;
    return json(res, 202, await openBudget(amount));
  }

  return fail(res, 404, "not_found", `no route ${req.method} ${path}`);
}

const GUARD_STATUS: Record<string, number> = {
  not_found: 404,
  bad_proof: 401,
  unauthorized: 401,
  rate_limited: 429,
  faucet_daily_cap: 429,
  prepare_pending: 409,
  budget_opening: 409,
  budget_exists: 409,
  budget_closing: 409,
  prepare_expired: 410,
  faucet_error: 502,
};

export function startServer(): void {
  const server = createServer((req, res) => {
    route(req, res).catch((e: Error) => {
      const status = e instanceof GuardError ? (GUARD_STATUS[e.code] ?? 400) : 500;
      const code = e instanceof GuardError ? e.code : "server_error";
      if (status === 500) console.error(`${req.method} ${req.url}:`, e.message);
      if (!res.headersSent) fail(res, status, code, e.message);
      else res.end();
    });
  });
  server.requestTimeout = 0;
  server.headersTimeout = 30_000;
  server.listen(CONFIG.port, CONFIG.host, () => console.log(`xorv-api listening on http://${CONFIG.host}:${CONFIG.port}`));
}
