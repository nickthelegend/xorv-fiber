// Fetch a public web page for Scout/Hazy and the verifier. Refuses private/loopback addresses (the fnn RPC ports live
// on 127.0.0.1), non-http(s) schemes and odd ports, caps size and time, and turns HTML into plain text + links.

import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { sha256Hex } from "../crypto.js";

export interface Page {
  url: string;
  finalUrl: string;
  title: string;
  text: string;
  links: { text: string; url: string }[];
  bytes: number;
  hash: string;
  fetchedMs: number;
}

const MAX_BYTES = 2_000_000;
const cache = new Map<string, { page: Page; at: number }>();
const CACHE_MS = 10 * 60 * 1000;

function privateV4(ip: string): boolean {
  const [a, b] = ip.split(".").map(Number);
  return (
    a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19)) || a >= 224
  );
}

function privateV6(ip: string): boolean {
  const l = ip.toLowerCase();
  if (l === "::1" || l === "::") return true;
  if (l.startsWith("fc") || l.startsWith("fd") || l.startsWith("fe8") || l.startsWith("fe9") || l.startsWith("fea") || l.startsWith("feb")) return true;
  const m = l.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  return m ? privateV4(m[1]) : false;
}

async function assertPublic(u: URL): Promise<void> {
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error("only http(s) URLs can be fetched");
  if (u.port && u.port !== "80" && u.port !== "443") throw new Error("only ports 80 and 443 can be fetched");
  if (u.username || u.password) throw new Error("URLs with credentials are refused");
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".internal")) throw new Error("private hosts are refused");
  const addrs = isIP(host) ? [{ address: host, family: isIP(host) }] : await lookup(host, { all: true });
  for (const a of addrs) {
    if (a.family === 4 ? privateV4(a.address) : privateV6(a.address)) throw new Error("that host resolves to a private address; refused");
  }
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", mdash: "—", ndash: "–", hellip: "…", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", copy: "©", reg: "®", trade: "™" };

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

export function htmlToText(html: string): { title: string; text: string; links: { text: string; url: string }[] } {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? decodeEntities(titleMatch[1].replace(/\s+/g, " ").trim()) : "";
  const links: { text: string; url: string }[] = [];
  const cleaned = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|svg|template|iframe)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<head[\s\S]*?<\/head>/i, " ");
  for (const m of cleaned.matchAll(/<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const text = decodeEntities(m[2].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim());
    links.push({ text, url: decodeEntities(m[1]) });
  }
  const text = decodeEntities(
    cleaned
      .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/section|\/article|\/header|\/footer)[^>]*>/gi, "\n")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/[ \t\f\v\r]+/g, " ")
    .replace(/\n\s*/g, "\n")
    .replace(/\n{2,}/g, "\n")
    .trim();
  return { title, text, links };
}

export async function fetchPage(rawUrl: string): Promise<Page> {
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    throw new Error(`not a valid URL: ${rawUrl}`);
  }
  const key = u.toString();
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.page;
  const t0 = performance.now();
  let current = u;
  let res: Response | null = null;
  for (let hop = 0; hop < 5; hop++) {
    await assertPublic(current);
    res = await fetch(current, {
      redirect: "manual",
      headers: { "user-agent": "XorvScout/0.1 (+fiber hackathon demo)", accept: "text/html,text/plain;q=0.9,*/*;q=0.5" },
      signal: AbortSignal.timeout(12_000),
    });
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      current = new URL(res.headers.get("location")!, current);
      continue;
    }
    break;
  }
  if (!res) throw new Error("fetch failed");
  if (!res.ok) throw new Error(`the page answered HTTP ${res.status}`);
  const ctype = res.headers.get("content-type") ?? "";
  if (!/text\/html|text\/plain|application\/xhtml/.test(ctype)) throw new Error(`not a web page (content-type ${ctype || "unknown"})`);
  const reader = res.body!.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel();
      break;
    }
    chunks.push(value);
  }
  const body = Buffer.concat(chunks).toString("utf8");
  const parsed = /text\/plain/.test(ctype) ? { title: "", text: body.trim(), links: [] } : htmlToText(body);
  const links = parsed.links
    .map((l) => {
      try {
        return { text: l.text, url: new URL(l.url, current).toString() };
      } catch {
        return null;
      }
    })
    .filter((l): l is { text: string; url: string } => !!l && /^https?:/.test(l.url));
  const page: Page = {
    url: key,
    finalUrl: current.toString(),
    title: parsed.title,
    text: parsed.text,
    links,
    bytes: size,
    hash: sha256Hex(parsed.text),
    fetchedMs: Math.round(performance.now() - t0),
  };
  cache.set(key, { page, at: Date.now() });
  if (cache.size > 200) cache.delete(cache.keys().next().value!);
  return page;
}

/** Fresh fetch (for subscriptions: no cache). */
export async function fetchPageFresh(rawUrl: string): Promise<Page> {
  cache.delete(new URL(rawUrl).toString());
  return fetchPage(rawUrl);
}

/** Normalization used by both the providers' prompts and the verifier's quote check. */
export function normalizeForMatch(s: string): string {
  return s
    .normalize("NFKC")
    .replace(/[‘’‚‛′]/g, "'")
    .replace(/[“”„‟″]/g, '"')
    .replace(/[‐-―−]/g, "-")
    .replace(/…/g, "...")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}
