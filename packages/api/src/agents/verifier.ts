// The verifier Ava uses before releasing a payment. Deterministic checks first (schema, every quote must appear in the
// fetched page, bounds, links on the page); only if all pass does a Claude Haiku rubric score relevance and support.

import { CONFIG } from "../config.js";
import { jsonCall } from "../llm.js";
import { fetchPage, normalizeForMatch } from "../net/fetchPage.js";
import type { ExtractResult, TranslateResult } from "./providers.js";

export interface Check {
  name: string;
  pass: boolean;
  detail: string;
  missing?: string[];
}

export interface Verification {
  pass: boolean;
  checks: Check[];
  rubric: { ran: boolean; score: number | null; reasons: string[]; model: string };
  reasons: string[];
  ms: number;
}

const RUBRIC_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["score", "reasons"],
  properties: { score: { type: "integer" }, reasons: { type: "array", items: { type: "string" } } },
};

function str(v: unknown): v is string {
  return typeof v === "string";
}

function normUrl(u: string): string {
  try {
    const x = new URL(u);
    x.hash = "";
    return x.toString().replace(/\/$/, "");
  } catch {
    return u;
  }
}

export async function verifyExtract(input: { url: string; instructions?: string }, out: unknown): Promise<Verification> {
  const t0 = performance.now();
  const checks: Check[] = [];
  const r = out as Partial<ExtractResult>;

  // 1. schema
  const facts = Array.isArray(r?.facts) ? r.facts : null;
  const links = Array.isArray(r?.links) ? r.links : null;
  const schemaOk =
    !!r && str(r.title) && r.title.trim().length > 0 && str(r.summary) && !!facts && !!links &&
    facts.every((f) => f && str(f.fact) && str(f.quote)) && links.every((l) => l && str(l.text) && str(l.url));
  checks.push({
    name: "schema",
    pass: schemaOk,
    detail: schemaOk ? `title, summary, ${facts!.length} facts, ${links!.length} links` : "missing or mistyped fields (title, summary, facts[{fact,quote}], links[{text,url}])",
  });
  if (!schemaOk) return finish(checks, null, t0);

  // 2. every quote must be on the page (the same page text the provider was given, fetched independently here)
  const page = await fetchPage(input.url);
  const hay = normalizeForMatch(page.text);
  const missing = facts!.map((f) => f.quote).filter((q) => !hay.includes(normalizeForMatch(q.replace(/^["'“”‘’]+|["'“”‘’]+$/g, ""))));
  checks.push({
    name: "quotes_on_page",
    pass: missing.length === 0,
    detail: missing.length === 0 ? `all ${facts!.length} quotes found in the fetched page` : `${missing.length} of ${facts!.length} quotes not found in the fetched page`,
    ...(missing.length ? { missing } : {}),
  });

  // 3. bounds
  const badLen = facts!.filter((f) => f.quote.length < 12 || f.quote.length > 300).length;
  const boundsOk = facts!.length >= 3 && facts!.length <= 8 && badLen === 0 && r.summary!.length <= 600 && r.title!.length <= 300;
  checks.push({
    name: "bounds",
    pass: boundsOk,
    detail: boundsOk
      ? `${facts!.length} facts (3–8), quotes 12–300 chars, summary ${r.summary!.length} chars`
      : `need 3–8 facts with quotes of 12–300 chars and a summary ≤ 600 chars (got ${facts!.length} facts, ${badLen} quotes out of range, summary ${r.summary!.length})`,
  });

  // 4. links must be links the page actually has
  const pageLinks = new Set([normUrl(page.finalUrl), normUrl(page.url), ...page.links.map((l) => normUrl(l.url))]);
  const foreign = links!.filter((l) => !pageLinks.has(normUrl(l.url)));
  checks.push({
    name: "links_on_page",
    pass: foreign.length === 0,
    detail: foreign.length === 0 ? `${links!.length} of ${links!.length} links appear on the page` : `${foreign.length} of ${links!.length} links do not appear on the page`,
    ...(foreign.length ? { missing: foreign.map((l) => l.url) } : {}),
  });

  if (!checks.every((c) => c.pass)) return finish(checks, null, t0);

  // 5. rubric (Haiku)
  const rub = await jsonCall<{ score: number; reasons: string[] }>({
    system:
      "You are a strict reviewer. Score 0–10 how well the FACTS answer the TASK for this page, and whether each fact is actually supported by its quote. 8–10: relevant and fully supported. 5–7: mostly fine. 0–4: off-task or facts that overstate their quotes. Give 1–3 short reasons.",
    user: `TASK: ${input.instructions?.trim() || "Key facts from this page."}
PAGE TITLE: ${page.title}
PAGE START:
${page.text.slice(0, 12_000)}

RESULT:
${JSON.stringify({ title: r.title, summary: r.summary, facts: r.facts }, null, 1)}`,
    schema: RUBRIC_SCHEMA,
    maxTokens: 3000,
  });
  return finish(checks, rub.data, t0, 6);
}

const SCRIPT_CHECKS: Record<string, RegExp> = {
  japanese: /[぀-ヿ一-鿿]/,
  chinese: /[一-鿿]/,
  korean: /[가-힯]/,
  russian: /[Ѐ-ӿ]/,
  ukrainian: /[Ѐ-ӿ]/,
  greek: /[Ͱ-Ͽ]/,
  hebrew: /[֐-׿]/,
  arabic: /[؀-ۿ]/,
  hindi: /[ऀ-ॿ]/,
  telugu: /[ఀ-౿]/,
  thai: /[฀-๿]/,
};

export async function verifyTranslate(input: { text: string; targetLanguage: string }, out: unknown): Promise<Verification> {
  const t0 = performance.now();
  const checks: Check[] = [];
  const r = out as Partial<TranslateResult>;
  const schemaOk = !!r && str(r.translation) && r.translation.trim().length > 0 && str(r.backTranslation) && r.backTranslation.trim().length > 0;
  checks.push({ name: "schema", pass: schemaOk, detail: schemaOk ? "translation and back-translation present" : "translation or back-translation missing" });
  if (!schemaOk) return finish(checks, null, t0);
  const ratio = r.translation!.length / Math.max(1, input.text.length);
  const lang = input.targetLanguage.trim().toLowerCase();
  const script = SCRIPT_CHECKS[lang];
  const copied = normalizeForMatch(r.translation!) === normalizeForMatch(input.text);
  const boundsOk = ratio >= 0.2 && ratio <= 4 && !copied;
  checks.push({
    name: "bounds",
    pass: boundsOk,
    detail: copied ? "the translation is the source text unchanged" : `length ratio ${ratio.toFixed(2)} (0.2–4)`,
  });
  if (script) {
    const ok = script.test(r.translation!);
    checks.push({ name: "target_script", pass: ok, detail: ok ? `${input.targetLanguage} script present` : `no ${input.targetLanguage} script in the translation` });
  }
  if (!checks.every((c) => c.pass)) return finish(checks, null, t0);
  const rub = await jsonCall<{ score: number; reasons: string[] }>({
    system:
      "You compare a SOURCE text with a BACK-TRANSLATION (the translation turned back into English by someone who never saw the source). Score 0–10 how fully the meaning survived: 9–10 identical meaning, 7–8 minor drift, 4–6 something important lost or changed, 0–3 different meaning. Give 1–3 short reasons.",
    user: `SOURCE:\n${input.text}\n\nBACK-TRANSLATION:\n${r.backTranslation}`,
    schema: RUBRIC_SCHEMA,
    maxTokens: 3000,
  });
  return finish(checks, rub.data, t0, 7);
}

function finish(checks: Check[], rubric: { score: number; reasons: string[] } | null, t0: number, threshold = 6): Verification {
  const detPass = checks.every((c) => c.pass);
  const rubricPass = rubric ? rubric.score >= threshold : false;
  const reasons = checks.filter((c) => !c.pass).map((c) => c.detail);
  if (rubric && !rubricPass) reasons.push(`rubric score ${rubric.score}/10 is below ${threshold}`);
  return {
    pass: detPass && rubricPass,
    checks,
    rubric: { ran: !!rubric, score: rubric?.score ?? null, reasons: rubric?.reasons ?? [], model: CONFIG.model },
    reasons,
    ms: Math.round(performance.now() - t0),
  };
}
