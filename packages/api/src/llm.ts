// Anthropic client shared by every agent. Model: claude-haiku-5-5 (cheap, fast). The key comes from ANTHROPIC_API_KEY
// in the root-only env file; it is never logged.

import Anthropic from "@anthropic-ai/sdk";
import { CONFIG } from "./config.js";

let client: Anthropic | null = null;

export function anthropic(): Anthropic {
  if (!process.env.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY is not set on the server");
  client ??= new Anthropic({ maxRetries: 2, timeout: 90_000 });
  return client;
}

export interface JsonCallResult<T> {
  data: T;
  ms: number;
  usage: { inputTokens: number; outputTokens: number };
}

/** One structured-output call: the reply is JSON that matches `schema`. */
export async function jsonCall<T>(opts: {
  system: string;
  user: string;
  schema: Record<string, unknown>;
  maxTokens?: number;
  effort?: "low" | "medium" | "high";
}): Promise<JsonCallResult<T>> {
  const t0 = performance.now();
  const msg = await anthropic().messages.create({
    model: CONFIG.model,
    max_tokens: opts.maxTokens ?? 6000,
    system: opts.system,
    messages: [{ role: "user", content: opts.user }],
    output_config: { effort: opts.effort ?? "low", format: { type: "json_schema", schema: opts.schema } },
  });
  if (msg.stop_reason === "refusal") throw new Error("the model declined this request");
  if (msg.stop_reason === "max_tokens") throw new Error("the model ran out of output tokens");
  const text = msg.content
    .filter((b): b is Anthropic.TextBlock => b.type === "text")
    .map((b) => b.text)
    .join("");
  let data: T;
  try {
    data = JSON.parse(text) as T;
  } catch {
    throw new Error(`the model returned text that is not JSON: ${text.slice(0, 120)}`);
  }
  return {
    data,
    ms: Math.round(performance.now() - t0),
    usage: { inputTokens: msg.usage.input_tokens, outputTokens: msg.usage.output_tokens },
  };
}
