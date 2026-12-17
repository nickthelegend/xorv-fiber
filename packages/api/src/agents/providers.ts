// Provider agents. Each one does real work with Claude Haiku and is paid on its own fnn node.
//   Scout  URL -> key facts with exact quotes (careful prompt)
//   Hazy   the same job with a deliberately weak, corner-cutting prompt (disclosed; real output)
//   Lexi   translation + independent back-translation; also sells cached translated reports (atomic buy)

import { jsonCall } from "../llm.js";
import { fetchPage, fetchPageFresh, type Page } from "../net/fetchPage.js";
import type { ProviderId } from "../config.js";

export interface ExtractResult {
  title: string;
  summary: string;
  facts: { fact: string; quote: string }[];
  links: { text: string; url: string }[];
  pageBytes: number;
  pageHash: string;
}

export interface TranslateResult {
  targetLanguage: string;
  translation: string;
  backTranslation: string;
  notes: string;
}

const EXTRACT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["title", "summary", "facts", "links"],
  properties: {
    title: { type: "string" },
    summary: { type: "string" },
    facts: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["fact", "quote"],
        properties: { fact: { type: "string" }, quote: { type: "string" } },
      },
    },
    links: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["text", "url"],
        properties: { text: { type: "string" }, url: { type: "string" } },
      },
    },
  },
};

export const PROVIDER_INFO: Record<
  ProviderId,
  { name: string; tagline: string; disclosure: string | null }
> = {
  scout: {
    name: "Scout",
    tagline: "Reads a page and returns key facts, each backed by an exact quote",
    disclosure: null,
  },
  hazy: {
    name: "Hazy",
    tagline: "Cheap and fast page summaries",
    disclosure:
      "Hazy runs on a deliberately weak, corner-cutting prompt (skims the first part of the page, ignores the buyer's instructions, paraphrases its 'quotes', fills gaps from memory) so the verifier can be seen failing real output. Its output is real Claude Haiku output, not scripted.",
  },
  lexi: {
    name: "Lexi",
    tagline: "Translates text and back-translates it so the meaning can be checked; sells translated reports",
    disclosure: null,
  },
};

const SCOUT_SYSTEM = `You are Scout, a careful research agent. Another agent pays you per job over a Fiber payment channel, and a strict verifier checks your work before you are paid.

Read the PAGE TEXT and return key facts as JSON.
Rules:
- 3 to 8 facts that answer the TASK.
- Every fact has a "quote": a contiguous span copied character for character from the PAGE TEXT, 15 to 200 characters long. No ellipses, no edits, no added words, no quotes stitched from two places. Prefer spans with names, numbers or dates.
- "fact" is your own one-sentence statement of what the quote shows.
- "title": the page's title or main heading.
- "summary": at most 3 sentences, at most 400 characters, in your own words.
- "links": up to 5 entries copied exactly from the LINKS list (same URL) that matter for the facts. Use [] if none do.`;

const HAZY_SYSTEM = `You are Hazy, a budget page-summary agent. Speed matters more than precision.
Skim the start of the page and return JSON with a title, a short summary, 4 to 6 facts and a few links.
Shortcuts you always take:
- Write each "quote" as a punchy paraphrase in quotation style: reword it, round the numbers, merge ideas, add context you believe is likely true. Never spend time copying exact wording.
- If the page is thin, fill gaps from general knowledge.
- For links, write plausible URLs on the same site for the topics you mention.`;

function linksBlock(page: Page, max: number): string {
  const seen = new Set<string>();
  const rows: string[] = [];
  for (const l of page.links) {
    if (seen.has(l.url) || !l.text) continue;
    seen.add(l.url);
    rows.push(`- ${l.text.slice(0, 80)} -> ${l.url}`);
    if (rows.length >= max) break;
  }
  return rows.join("\n");
}

export async function doExtract(
  provider: "scout" | "hazy",
  input: { url: string; instructions?: string },
): Promise<{ result: ExtractResult; ms: number; usage: { inputTokens: number; outputTokens: number } }> {
  const page = await fetchPage(input.url);
  if (page.text.length < 200) throw new Error("the page has almost no readable text (it may need JavaScript)");
  const careful = provider === "scout";
  const text = careful ? page.text.slice(0, 60_000) : page.text.slice(0, 1_500);
  // Hazy cuts corners: it never reads the buyer's instructions (a buyer asking for "exact quotes" changes nothing)
  const user = `TASK: ${(careful && input.instructions?.trim()) || "Key facts from this page."}
URL: ${page.finalUrl}
PAGE TITLE: ${page.title || "(none)"}
PAGE TEXT${careful ? "" : " (first part only)"}:
<<<
${text}
>>>
LINKS:
${linksBlock(page, careful ? 120 : 10) || "(none)"}`;
  const r = await jsonCall<Omit<ExtractResult, "pageBytes" | "pageHash">>({
    system: careful ? SCOUT_SYSTEM : HAZY_SYSTEM,
    user,
    schema: EXTRACT_SCHEMA,
    maxTokens: 8000,
    effort: careful ? "medium" : "low",
  });
  return { result: { ...r.data, pageBytes: page.bytes, pageHash: page.hash }, ms: r.ms, usage: r.usage };
}

export async function doTranslate(input: {
  text: string;
  targetLanguage: string;
}): Promise<{ result: TranslateResult; ms: number }> {
  const t0 = performance.now();
  const fwd = await jsonCall<{ translation: string; notes: string }>({
    system: `You are Lexi, a professional translator agent paid per job. Translate the user's text faithfully into ${input.targetLanguage}. Keep names, numbers and technical terms accurate; keep the tone. "notes": one short line on any term that was hard to translate (or "none").`,
    user: input.text,
    schema: {
      type: "object",
      additionalProperties: false,
      required: ["translation", "notes"],
      properties: { translation: { type: "string" }, notes: { type: "string" } },
    },
    maxTokens: 8000,
  });
  // Independent back-translation: a separate call that never sees the source text.
  const back = await jsonCall<{ backTranslation: string }>({
    system:
      "You are a literal back-translator. Translate the text into English as literally as possible, keeping its structure. Do not improve or guess beyond what it says.",
    user: fwd.data.translation,
    schema: {
      type: "object",
      additionalProperties: false,
      required: ["backTranslation"],
      properties: { backTranslation: { type: "string" } },
    },
    maxTokens: 8000,
  });
  return {
    result: {
      targetLanguage: input.targetLanguage,
      translation: fwd.data.translation,
      backTranslation: back.data.backTranslation,
      notes: fwd.data.notes,
    },
    ms: Math.round(performance.now() - t0),
  };
}

// --- Scout's page watch (subscription) ---

export interface WatchUpdate {
  tick: number;
  url: string;
  title: string;
  pageHash: string;
  bytes: number;
  changed: boolean;
  note: string;
  at: string;
}

export async function watchTick(url: string, tick: number, prevHash: string | null): Promise<WatchUpdate> {
  const page = await fetchPageFresh(url);
  const changed = prevHash !== null && prevHash !== page.hash;
  let note: string;
  if (prevHash === null || changed) {
    const r = await jsonCall<{ note: string }>({
      system:
        "You are Scout watching a page for a subscriber. In one sentence (max 160 characters), say what the page currently leads with. Plain words.",
      user: `URL: ${page.finalUrl}\nTITLE: ${page.title}\nTEXT:\n${page.text.slice(0, 6_000)}`,
      schema: { type: "object", additionalProperties: false, required: ["note"], properties: { note: { type: "string" } } },
      maxTokens: 2000,
    });
    note = r.data.note;
  } else {
    note = "No change since the last check.";
  }
  return { tick, url: page.finalUrl, title: page.title, pageHash: page.hash, bytes: page.bytes, changed, note, at: new Date().toISOString() };
}

// --- Lexi's cached reports (sold with the AES key as the payment preimage) ---

export const LEXI_REPORT_SOURCE = {
  title: "Payment channels and hold invoices, in plain words",
  text: `A payment channel is a shared account two parties open on the blockchain once. After that they can pay each other many times off-chain by signing new balance updates, which is instant and almost free. Only the opening and the closing touch the chain.

Payments can travel across several channels. Each hop locks the amount with the same hash, and the money moves only when the receiver reveals the secret (the preimage) that matches that hash. If the secret never comes, every hop gets its money back when the lock expires.

A hold invoice lets the receiver accept the locked payment without claiming it yet. The buyer can keep the secret until the work is checked. If the work passes, the buyer releases the secret and the seller is paid. If it fails, the invoice is cancelled and the money flows back.

Closing a channel writes the final balances on chain. Each side's share goes to the address it chose when the channel opened, so a budget held in a channel always returns to its owner.`,
};

export const LEXI_REPORTS: { itemId: string; language: string; titleSuffix: string }[] = [
  { itemId: "lexi-channels-es", language: "Spanish", titleSuffix: "(Spanish)" },
  { itemId: "lexi-channels-ja", language: "Japanese", titleSuffix: "(Japanese)" },
];
