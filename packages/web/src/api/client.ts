import { API_BASE } from "../config";
import type { ApiError } from "./types";

export class HttpError extends Error {
  status: number;
  code?: string;
  retryAfterS?: number;
  constructor(status: number, body: Partial<ApiError> | null, fallback: string) {
    super(body?.error || fallback);
    this.status = status;
    this.code = body?.code;
    this.retryAfterS = body?.retryAfterS;
  }
}

export const apiUrl = (path: string) => `${API_BASE}${path}`;

async function readError(res: Response): Promise<HttpError> {
  let body: Partial<ApiError> | null = null;
  try {
    body = (await res.json()) as Partial<ApiError>;
  } catch {
    body = null;
  }
  return new HttpError(res.status, body, `${res.status} ${res.statusText || "request failed"}`);
}

export async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(apiUrl(path), { signal, headers: { accept: "application/json" } });
  if (!res.ok) throw await readError(res);
  return (await res.json()) as T;
}

export async function postJson<T>(path: string, body: unknown, token?: string, signal?: AbortSignal): Promise<T> {
  const headers: Record<string, string> = { "content-type": "application/json", accept: "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(apiUrl(path), { method: "POST", headers, body: JSON.stringify(body ?? {}), signal });
  if (!res.ok) throw await readError(res);
  return (await res.json()) as T;
}

export interface SseMessage {
  event: string;
  data: unknown;
}

/** POST that answers with text/event-stream (POST /api/chat). Calls onMessage per event. */
export async function postSse(
  path: string,
  body: unknown,
  onMessage: (m: SseMessage) => void,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch(apiUrl(path), {
    method: "POST",
    headers: { "content-type": "application/json", accept: "text/event-stream" },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok || !res.body) throw await readError(res);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let idx: number;
    while ((idx = buf.search(/\r?\n\r?\n/)) >= 0) {
      const raw = buf.slice(0, idx);
      buf = buf.slice(idx).replace(/^\r?\n\r?\n/, "");
      const msg = parseBlock(raw);
      if (msg) onMessage(msg);
    }
  }
  const tail = parseBlock(buf);
  if (tail) onMessage(tail);
}

function parseBlock(raw: string): SseMessage | null {
  let event = "message";
  const data: string[] = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line || line.startsWith(":")) continue;
    const i = line.indexOf(":");
    const field = i < 0 ? line : line.slice(0, i);
    const value = i < 0 ? "" : line.slice(i + 1).replace(/^ /, "");
    if (field === "event") event = value;
    else if (field === "data") data.push(value);
  }
  if (!data.length) return null;
  const text = data.join("\n");
  try {
    return { event, data: JSON.parse(text) };
  } catch {
    return { event, data: text };
  }
}
