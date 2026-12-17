// Ava: the owner's buyer agent. Claude Haiku with tools; every tool call and its RPC result is streamed to the client.

import Anthropic from "@anthropic-ai/sdk";
import { CONFIG, PROVIDER_IDS, type ProviderId } from "../config.js";
import { anthropic } from "../llm.js";
import { id as newId } from "../crypto.js";
import { GuardError, getBudget } from "../flows/budget.js";
import {
  checkJob,
  getJob,
  onJob,
  openJob,
  quote,
  releasePayment,
  verifyJob,
  withholdPayment,
  type Job,
  type Service,
} from "../flows/jobs.js";
import { buyResult } from "../flows/buy.js";
import { startSubscription, stopSubscription } from "../flows/subscriptions.js";
import { onPayment, type PaymentEvent } from "../flows/payments.js";
import { listProviders } from "../providersView.js";

const SYSTEM = `You are Ava, an AI agent working for your owner. You hire other AI agents (providers) to get work done and you pay them over Fiber Network payment channels on CKB testnet. Every payment is real.

How you buy:
- Job (pay on verified result): get_quote, then open_job. open_job locks the price in a hold invoice: the money is held in flight, not paid. Then check_job to get the result, verify_result to run the verifier, then EITHER release_payment (only if the verifier passed) OR withhold_payment (if it failed: the provider cancels and the money comes back to you).
- Buy a result (atomic): buy_result pays an invoice whose preimage is the decryption key of a finished report.
- Subscription: start_subscription for Scout's page watch, paid per update; stop_subscription to stop paying.
- budget shows your channel balance and limits.

Rules:
- Be thrifty: when several providers offer the same service, quote them and hire the cheapest one first. If its work fails verification, withhold the payment and hire the next one.
- Never release a payment without a passing verify_result. Never try to get around the per-job cap, the daily cap or the channel balance; if a tool refuses, tell the owner why in one sentence.
- After each money step, say in one short line what happened with the number that matters (amount, latency in ms, hash prefix). Keep replies short and plain. Quote facts from results, never invent them.
- Hazy is a deliberately weak provider (disclosed); treat it like any other cheap provider and let the verifier decide.`;

type ToolDef = Anthropic.Tool;

const providerEnum = { type: "string", enum: PROVIDER_IDS };

const TOOLS: ToolDef[] = [
  { name: "list_providers", description: "List provider agents, their services, prices and catalog items.", input_schema: { type: "object", properties: {}, additionalProperties: false } },
  {
    name: "get_quote",
    description: "Price, routing fee estimate (send_payment dry_run) and cap checks for a job, without paying.",
    input_schema: {
      type: "object",
      properties: { provider: providerEnum, service: { type: "string", enum: ["extract", "translate"] }, input: { type: "object", description: "extract: {url, instructions}; translate: {text, targetLanguage}" } },
      required: ["provider", "service"],
      additionalProperties: false,
    },
  },
  {
    name: "open_job",
    description: "Hire a provider: you make a secret, the provider issues a hold invoice on its hash, you pay and the money is held in flight until you release or withhold. Returns the job with paymentHash and held latency.",
    input_schema: {
      type: "object",
      properties: {
        provider: providerEnum,
        service: { type: "string", enum: ["extract", "translate"] },
        input: { type: "object", description: "extract: {url, instructions}; translate: {text, targetLanguage}" },
        maxPriceCkb: { type: "number" },
      },
      required: ["provider", "service", "input"],
      additionalProperties: false,
    },
  },
  { name: "check_job", description: "Wait for the provider's result (up to 60 s) and return the job.", input_schema: { type: "object", properties: { jobId: { type: "string" } }, required: ["jobId"], additionalProperties: false } },
  { name: "verify_result", description: "Run the verifier on a delivered job: deterministic checks (schema, quotes on the page, bounds, links) then a rubric. Returns pass/fail with reasons.", input_schema: { type: "object", properties: { jobId: { type: "string" } }, required: ["jobId"], additionalProperties: false } },
  { name: "release_payment", description: "Give the provider your secret so it can settle the held payment. Only after verify_result passed.", input_schema: { type: "object", properties: { jobId: { type: "string" } }, required: ["jobId"], additionalProperties: false } },
  { name: "withhold_payment", description: "Keep your secret: the provider cancels the held invoice and the money returns to you.", input_schema: { type: "object", properties: { jobId: { type: "string" }, reason: { type: "string" } }, required: ["jobId", "reason"], additionalProperties: false } },
  { name: "buy_result", description: "Buy a finished result from a provider's catalog. The payment preimage is the AES key; you decrypt the moment you pay.", input_schema: { type: "object", properties: { provider: providerEnum, itemId: { type: "string" } }, required: ["provider", "itemId"], additionalProperties: false } },
  {
    name: "start_subscription",
    description: "Subscribe to Scout's page watch: Scout re-reads the URL every intervalS seconds and you pay 1 CKB per update (mode invoice = one invoice per update; keysend = spontaneous payment per update).",
    input_schema: {
      type: "object",
      properties: { provider: providerEnum, url: { type: "string" }, intervalS: { type: "number" }, maxUpdates: { type: "number" }, mode: { type: "string", enum: ["invoice", "keysend"] } },
      required: ["provider", "url"],
      additionalProperties: false,
    },
  },
  { name: "stop_subscription", description: "Stop paying for a subscription.", input_schema: { type: "object", properties: { subscriptionId: { type: "string" } }, required: ["subscriptionId"], additionalProperties: false } },
  { name: "budget", description: "Your budget channel: spendable balance, caps, today's spend, owner address.", input_schema: { type: "object", properties: {}, additionalProperties: false } },
];

function trimJob(j: Job) {
  return {
    jobId: j.id,
    provider: j.provider,
    service: j.service,
    status: j.status,
    priceCkb: j.priceCkb,
    feeCkb: j.feeCkb,
    paymentHash: j.paymentHash,
    timings: j.timings,
    result: j.result,
    verification: j.verification,
    error: j.error,
  };
}

function asProvider(v: unknown): ProviderId {
  if (typeof v !== "string" || !PROVIDER_IDS.includes(v as ProviderId)) throw new GuardError("bad_input", `unknown provider ${String(v)}`);
  return v as ProviderId;
}

async function runTool(name: string, input: Record<string, unknown>, sessionId: string): Promise<unknown> {
  switch (name) {
    case "list_providers":
      return { providers: await listProviders() };
    case "get_quote":
      return quote(asProvider(input.provider), String(input.service) as Service);
    case "open_job": {
      const j = await openJob({
        sessionId,
        provider: asProvider(input.provider),
        service: String(input.service) as Service,
        input: (input.input as Record<string, unknown>) ?? {},
        maxPriceCkb: typeof input.maxPriceCkb === "number" ? input.maxPriceCkb : undefined,
      });
      return { ...trimJob(j), note: "money is held in flight; call check_job next" };
    }
    case "check_job":
      return trimJob(await checkJob(String(input.jobId)));
    case "verify_result": {
      const v = await verifyJob(String(input.jobId));
      return { jobId: input.jobId, ...v };
    }
    case "release_payment":
      return releasePayment(String(input.jobId));
    case "withhold_payment":
      return withholdPayment(String(input.jobId), String(input.reason ?? "verification failed"));
    case "buy_result":
      return buyResult({ provider: asProvider(input.provider), itemId: String(input.itemId) });
    case "start_subscription":
      return startSubscription({
        sessionId,
        provider: asProvider(input.provider),
        url: String(input.url),
        intervalS: typeof input.intervalS === "number" ? input.intervalS : undefined,
        maxUpdates: typeof input.maxUpdates === "number" ? input.maxUpdates : undefined,
        mode: input.mode === "keysend" ? "keysend" : "invoice",
      });
    case "stop_subscription":
      return stopSubscription(String(input.subscriptionId));
    case "budget":
      return getBudget();
    default:
      throw new GuardError("unknown_tool", `unknown tool ${name}`);
  }
}

// --- sessions ---

interface Session {
  id: string;
  messages: Anthropic.MessageParam[];
  lastUsed: number;
  busy: boolean;
}

const sessions = new Map<string, Session>();
const SESSION_TTL = 2 * 3600 * 1000;

setInterval(() => {
  const now = Date.now();
  for (const [k, s] of sessions) if (now - s.lastUsed > SESSION_TTL) sessions.delete(k);
}, 60_000).unref();

export type ChatEvent =
  | { type: "session"; data: { sessionId: string } }
  | { type: "text"; data: { delta: string } }
  | { type: "tool_call"; data: { id: string; name: string; input: unknown } }
  | { type: "tool_result"; data: { id: string; name: string; ok: boolean; ms: number; result: unknown; error: string | null; code?: string } }
  | { type: "payment"; data: PaymentEvent }
  | { type: "job"; data: Job }
  | { type: "error"; data: { error: string; code: string } }
  | { type: "done"; data: { sessionId: string; stopReason: string; usage: { inputTokens: number; outputTokens: number } } };

const MAX_STEPS = 16;

export async function chat(message: string, sessionId: string | undefined, emit: (ev: ChatEvent) => void): Promise<void> {
  let s = sessionId ? sessions.get(sessionId) : undefined;
  if (!s) {
    s = { id: sessionId && /^s_[\w-]{4,40}$/.test(sessionId) ? sessionId : newId("s"), messages: [], lastUsed: Date.now(), busy: false };
    sessions.set(s.id, s);
  }
  const sess = s;
  emit({ type: "session", data: { sessionId: sess.id } });
  if (sess.busy) {
    emit({ type: "error", data: { error: "Ava is still working on your previous message in this session.", code: "busy" } });
    emit({ type: "done", data: { sessionId: sess.id, stopReason: "busy", usage: { inputTokens: 0, outputTokens: 0 } } });
    return;
  }
  sess.busy = true;
  sess.lastUsed = Date.now();
  const usage = { inputTokens: 0, outputTokens: 0 };
  let stopReason = "end_turn";
  let activeTool = false;
  // echo payments and job changes caused by this session's tools
  const offPay = onPayment((ev) => {
    if (ev.jobId) {
      try {
        if (getJob(ev.jobId).sessionId !== sess.id) return;
      } catch {
        return;
      }
    } else if (!activeTool) return;
    emit({ type: "payment", data: ev });
  });
  const offJob = onJob((j) => {
    if (j.sessionId === sess.id) emit({ type: "job", data: j });
  });
  try {
    sess.messages.push({ role: "user", content: message.slice(0, 4000) });
    for (let step = 0; step < MAX_STEPS; step++) {
      const stream = anthropic().messages.stream({
        model: CONFIG.model,
        max_tokens: 8000,
        system: SYSTEM,
        tools: TOOLS,
        messages: sess.messages,
        output_config: { effort: "low" },
      });
      stream.on("text", (delta) => emit({ type: "text", data: { delta } }));
      const msg = await stream.finalMessage();
      usage.inputTokens += msg.usage.input_tokens;
      usage.outputTokens += msg.usage.output_tokens;
      stopReason = msg.stop_reason ?? "end_turn";
      sess.messages.push({ role: "assistant", content: msg.content });
      if (msg.stop_reason === "refusal") {
        emit({ type: "error", data: { error: "The model declined this request.", code: "refusal" } });
        break;
      }
      const uses = msg.content.filter((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
      if (msg.stop_reason !== "tool_use" || uses.length === 0) break;
      const results: Anthropic.ToolResultBlockParam[] = [];
      for (const u of uses) {
        emit({ type: "tool_call", data: { id: u.id, name: u.name, input: u.input } });
        const t0 = performance.now();
        activeTool = true;
        try {
          const result = await runTool(u.name, (u.input ?? {}) as Record<string, unknown>, sess.id);
          const ms = Math.round(performance.now() - t0);
          emit({ type: "tool_result", data: { id: u.id, name: u.name, ok: true, ms, result, error: null } });
          results.push({ type: "tool_result", tool_use_id: u.id, content: JSON.stringify(result).slice(0, 30_000) });
        } catch (e) {
          const ms = Math.round(performance.now() - t0);
          const code = e instanceof GuardError ? e.code : "tool_error";
          const error = (e as Error).message;
          emit({ type: "tool_result", data: { id: u.id, name: u.name, ok: false, ms, result: null, error, code } });
          results.push({ type: "tool_result", tool_use_id: u.id, content: `Refused/failed (${code}): ${error}`, is_error: true });
        } finally {
          activeTool = false;
        }
      }
      sess.messages.push({ role: "user", content: results });
    }
  } catch (e) {
    const err = e as Error;
    const code = err instanceof Anthropic.APIError ? `anthropic_${err.status ?? "error"}` : "chat_error";
    emit({ type: "error", data: { error: err.message, code } });
    // keep the history valid: drop a dangling user turn with tool results if the model call failed
    stopReason = "error";
  } finally {
    offPay();
    offJob();
    sess.busy = false;
    sess.lastUsed = Date.now();
    emit({ type: "done", data: { sessionId: sess.id, stopReason, usage } });
  }
}
