/**
 * T-086: cards for the AI (batches per story, forms, the response schema, a
 * retry batch) and the final review report (plan-hibrido-2026-11-26).
 *
 * Only what has no decision yet goes into the cards («solo los casos nuevos
 * vuelven a la IA»). Everything is deterministic (no dates) so a rerun with the
 * same inputs writes the same files.
 *
 * Script/test-only: not imported by the Worker.
 */
import { segment, type Block, type Unit } from "./bahtrakuMerge.js";
import { ANOMALY_RULES, englishToIdHeadings, type Anomaly } from "./reviewAnomalies.js";
import { leadingTerm, REVIEW_RULES, type ClassifiedDiff } from "./reviewClassify.js";
import { BOLD_FIX_RULES } from "./reviewDecisions.js";
import type { Problem, Resolution, ReviewDecision } from "./reviewDecisions.js";
import { normalizeForKey } from "./reviewKeys.js";

/* ------------------------------------------------------------------ */
/* Response schema                                                     */
/* ------------------------------------------------------------------ */

export const RESPONSE_INSTRUCTIONS = [
  "Answer every card of the batch with one item of `answers`: its `key`, a `decision` and a short `reason` (English or Spanish).",
  "General rule: by default ours (the team's Word) wins. Never change style: style, synonyms and different wording stay ours.",
  "CASES (`cases[]`, a difference between ours and Bahtraku's text): `theirs` only when Bahtraku fixes an evident error of ours " +
    "(typo, a word missing or extra that breaks the sentence, text cut or glued). Style, synonym or other wording: `ours`. " +
    "Not sure: `human`. `edit` (with `text`) when the right text mixes both: `text` is the whole new unit, in the same form as " +
    "`ours` (same lines and line marks), every word taken from ours or theirs, at most 3 words changed from ours.",
  "FORMS (`forms.json`): one decision for the whole block type: `theirs` = the code applies theirs's value of that feature " +
    "to every case of the form, in that block type only; `ours` = keep; `human` = ask a person. No `edit`.",
  "ANOMALIES (`anomalies[].findings[]`, something wrong in both versions or made by the converter): `ours` = not an error, keep; " +
    "`edit` with `text` = the corrected `excerpt` (only the excerpt, not the whole unit): at most 2 characters per word and 3 " +
    "words changed, marks free; for `word-sentence-missing`, `text` = the excerpt with the Word sentence (`source`) " +
    "inserted, nothing else; `human` = needs a native speaker. Every anomaly edit is listed for a native speaker.",
  "BOLD: no answer may take away one of our bolds (`**`): not `theirs`, not an `edit`. A bold may be added. Only a finding " +
    "about the bold itself (`trans-term-cut`, `trans-term-glued`, `trans-term-too-long`, `trans-question-bold-period`, " +
    "`trans-no-leading-bold`) may move it, and a paragraph that opens with a bold term keeps one; `asterisks-unbalanced` may " +
    "fix broken marks. Otherwise the answer is rejected.",
  "KEYS: answer with the card's `key` as given (short keys `c|…`, `a|…` are fine). A case with `alsoIn` is the same " +
    "difference in other places: one answer covers them all.",
  "An answer that does not validate comes back once in `retry.json` with the reason; wrong again, it becomes `human` with our text.",
].join("\n");

export const RESPONSE_SCHEMA = {
  $schema: "http://json-schema.org/draft-07/schema#",
  title: "T-086 hybrid review answers",
  description: RESPONSE_INSTRUCTIONS,
  type: "object",
  additionalProperties: false,
  required: ["answers"],
  properties: {
    answers: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["key", "decision", "reason"],
        properties: {
          key: { type: "string", description: "The card's key, unchanged." },
          decision: { enum: ["ours", "theirs", "edit", "human"] },
          text: { type: "string", description: "Only with `edit` (required then)." },
          reason: { type: "string", minLength: 1 },
        },
      },
    },
  },
} as const;

/* ------------------------------------------------------------------ */
/* Compact JSON                                                        */
/* ------------------------------------------------------------------ */

/** Top-level keys on their own lines; arrays one item per line; objects one entry per line. */
export function stringifyCompact(obj: Record<string, unknown>): string {
  const out: string[] = ["{"];
  const entries = Object.entries(obj);
  entries.forEach(([k, v], idx) => {
    const comma = idx < entries.length - 1 ? "," : "";
    if (Array.isArray(v)) {
      if (!v.length) {
        out.push(` ${JSON.stringify(k)}: []${comma}`);
        return;
      }
      out.push(` ${JSON.stringify(k)}: [`);
      v.forEach((item, i) => out.push(`  ${JSON.stringify(item)}${i < v.length - 1 ? "," : ""}`));
      out.push(` ]${comma}`);
    } else if (v && typeof v === "object") {
      const sub = Object.entries(v as Record<string, unknown>);
      if (!sub.length) {
        out.push(` ${JSON.stringify(k)}: {}${comma}`);
        return;
      }
      out.push(` ${JSON.stringify(k)}: {`);
      sub.forEach(([sk, sv], i) => out.push(`  ${JSON.stringify(sk)}: ${JSON.stringify(sv)}${i < sub.length - 1 ? "," : ""}`));
      out.push(` }${comma}`);
    } else {
      out.push(` ${JSON.stringify(k)}: ${JSON.stringify(v)}${comma}`);
    }
  });
  out.push("}");
  return out.join("\n") + "\n";
}

/* ------------------------------------------------------------------ */
/* Code decisions                                                      */
/* ------------------------------------------------------------------ */

/** `ours` by code for every code-classified difference; an earlier entry keeps its date. */
export function codeDecisions(diffs: ClassifiedDiff[], previous: ReviewDecision[], date: string): ReviewDecision[] {
  const prev = new Map(previous.filter((d) => d.by === "code").map((d) => [d.key, d]));
  const out = new Map<string, ReviewDecision>();
  for (const d of diffs) {
    if (d.by !== "code" || out.has(d.key)) continue;
    const p = prev.get(d.key);
    out.set(d.key, {
      key: d.key,
      decision: "ours",
      reason: d.rule,
      by: "code",
      date: p && p.decision === "ours" && p.reason === d.rule ? p.date : date,
    });
  }
  return [...out.values()];
}

/* ------------------------------------------------------------------ */
/* Cards                                                               */
/* ------------------------------------------------------------------ */

export interface StorySources {
  story: string;
  community: string | null;
  enStory: string | null;
  enCommunity: string | null;
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

function partBlocks(part: string, md: string): Block[] {
  const blocks = segment(md).blocks;
  if (part === "community") return blocks.filter((b) => b.key === "cs" || b.key.startsWith("cs:"));
  return blocks.filter((b) => b.key !== "cs" && !b.key.startsWith("cs:"));
}

const unitText = (u: Unit) => (u.headingPrefix ? `${u.headingPrefix}${u.text}` : u.text);

interface Located {
  before: string | null;
  after: string | null;
  english: string | null;
}

function locate(d: { part: string; block: string; ours: string }, src: StorySources | undefined): Located {
  const none: Located = { before: null, after: null, english: null };
  if (!src) return none;
  const md = d.part === "community" ? src.community : src.story;
  if (!md) return none;
  const blocks = partBlocks(d.part, md);
  const flat = blocks.flatMap((b) => b.units.map((u) => ({ b, u })));
  const paras = d.ours.split(/\n\n+/);
  const first = normalizeForKey(paras[0] ?? "");
  let i = flat.findIndex((x) => x.b.key === d.block && normalizeForKey(x.u.text) === first);
  let n = paras.length;
  if (i < 0 && first) {
    i = flat.findIndex((x) => x.b.key === d.block && normalizeForKey(x.u.text).includes(first));
    n = 1;
  }
  const en = d.part === "community" ? src.enCommunity : src.enStory;
  let english: string | null = null;
  if (en) {
    const enB = partBlocks(d.part, englishToIdHeadings(en)).find((b) => b.key === d.block);
    const oB = blocks.find((b) => b.key === d.block);
    if (enB) {
      const at = i >= 0 && oB ? oB.units.indexOf(flat[i]!.u) : -1;
      // Correction 1, item 11: the English of the same unit only (by position when the blocks do not align)
      english =
        at >= 0 && enB.units[at]
          ? clip(enB.units.slice(at, at + n).map(unitText).join("\n\n"), 1500)
          : /^(?:trans|cs)$/.test(d.block.split(":")[0]!)
            ? null
            : clip(enB.units.map(unitText).join("\n\n"), 1500);
    }
  }
  if (i < 0) return { ...none, english };
  return {
    before: i > 0 ? clip(unitText(flat[i - 1]!.u), 500) : null,
    after: i + n < flat.length ? clip(unitText(flat[i + n]!.u), 500) : null,
    english,
  };
}

export interface CardsInput {
  diffs: ClassifiedDiff[];
  anomalies: Anomaly[];
  decisions: ReviewDecision[];
  sources: Map<number, StorySources>;
  unresolved: Problem[];
}

export interface Cards {
  /** File name (in review-cards/) → content. */
  files: Map<string, string>;
  chars: number;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** Card key without story, block and rule (they are on the card): `c|fp|fp` or `a|fp|fp`. */
export function shortKey(key: string): string {
  const parts = key.split("|");
  if (parts[0] === "case") return `c|${parts.slice(3).join("|")}`;
  if (parts[0] === "anomaly") return `a|${parts.slice(4).join("|")}`;
  return key;
}

/** Correction 1, item 7: consistency findings go to a list for Abel, not to the AI cards. */
export const CARD_EXCLUDED_RULES = new Set(["trans-term-close-minority"]);

export function buildConsistencyList(anomalies: Anomaly[]) {
  return {
    note:
      "T-086: term-closing consistency (the term ends with a period or not, unlike the rest of the story). Not an error: " +
      "for Abel to decide a rule; not sent to the AI.",
    items: anomalies
      .filter((a) => CARD_EXCLUDED_RULES.has(a.rule))
      .map((a) => ({ key: a.key, story: a.story, part: a.part, block: a.block, excerpt: a.excerpt, detail: a.detail })),
  };
}

const termWords = (t: string) => {
  const term = leadingTerm(t);
  return term ? term.inner.toLowerCase().match(/[\p{L}\p{N}]+/gu)?.join(" ") ?? "" : "";
};

/**
 * Correction 1, item 8: a form-only difference (`2:form`) in a translation
 * question whose bold term is wrong is not signed `ours` by code: its bold term
 * covers other words than theirs, or its unit has a bold anomaly. The anomaly
 * decides it; without one it becomes an AI case.
 */
export function deferBoldForms(diffs: ClassifiedDiff[], anomalies: Anomaly[]): ClassifiedDiff[] {
  const norm = (t: string) => normalizeForKey(t);
  return diffs.map((d) => {
    if (d.rule !== "2:form" || d.blockType !== "trans") return d;
    const paras = d.ours.split(/\n\n+/);
    const termDiffers = termWords(paras[0] ?? "") !== termWords(d.theirs.split(/\n\n+/)[0] ?? "");
    const units = new Set(paras.map(norm));
    const hits = anomalies.filter(
      (a) => a.story === d.story && a.block === d.block && BOLD_FIX_RULES.has(a.rule) && units.has(norm(a.unitText)),
    );
    if (!termDiffers && !hits.length) return d;
    const { decision: _drop, ...rest } = d;
    void _drop;
    return hits.length
      ? { ...rest, rule: "2:form-bold-anomaly" as const, by: "anomaly" as const, anomalyKeys: hits.map((a) => a.key) }
      : { ...rest, rule: "2:form-bold-anomaly" as const, by: "ai" as const, anomalyKeys: [] };
  });
}

export function buildCards(input: CardsInput): Cards {
  const decided = new Set(input.decisions.filter((d) => d.by !== "code" || d.decision !== "ours").map((d) => d.key));
  const files = new Map<string, string>();
  files.set("response-schema.json", `${JSON.stringify(RESPONSE_SCHEMA, null, 1)}\n`);

  // Forms
  const formCases = new Map<string, ClassifiedDiff[]>();
  for (const d of input.diffs) for (const f of d.forms) (formCases.get(f) ?? formCases.set(f, []).get(f)!).push(d);
  const forms = [...formCases.keys()]
    .sort()
    .filter((k) => !decided.has(k))
    .map((k) => {
      const [, blockType, feature, pair] = k.split("|");
      const [from, to] = pair!.split(">");
      const cs = formCases.get(k)!;
      return {
        key: k,
        blockType,
        feature,
        from,
        to,
        cases: cs.length,
        examples: cs.slice(0, 5).map((d) => ({
          story: d.story,
          block: d.block,
          ours: clip(d.ours, 900),
          theirs: clip(d.theirs, 900),
          english: locate(d, input.sources.get(d.story)).english,
        })),
      };
    });
  files.set(
    "forms.json",
    stringifyCompact({
      note: "One decision per form, for its block type only (see response-schema.json). `cases` = differences that have this form.",
      forms,
    }),
  );

  // Per-story batches
  const stories = new Set<number>([...input.diffs.map((d) => d.story), ...input.anomalies.map((a) => a.story)]);
  // Identical differences (same texts) anywhere: one card, in the first place, with `alsoIn`
  const aiCases = input.diffs.filter((d) => d.by === "ai" && d.rule !== "2:form-english" && !decided.has(d.key));
  const byTexts = new Map<string, ClassifiedDiff[]>();
  for (const d of aiCases) {
    const k = shortKey(d.key);
    const arr = byTexts.get(k) ?? byTexts.set(k, []).get(k)!;
    if (!arr.some((x) => x.key === d.key)) arr.push(d);
  }
  const firstOf = new Set([...byTexts.values()].map((arr) => arr[0]!.key));
  for (const s of [...stories].sort((a, b) => a - b)) {
    const cases = aiCases
      .filter((d) => d.story === s && firstOf.has(d.key))
      .filter((d, i, arr) => arr.findIndex((x) => x.key === d.key) === i)
      .map((d) => {
        const loc = locate(d, input.sources.get(s));
        const also = byTexts.get(shortKey(d.key))!.slice(1).map((x) => `${x.story} ${x.block}`);
        return {
          key: shortKey(d.key),
          ...(also.length ? { alsoIn: also } : {}),
          rule: d.rule,
          part: d.part,
          block: d.block,
          blockType: d.blockType,
          ours: d.ours,
          theirs: d.theirs,
          english: loc.english,
          before: loc.before,
          after: loc.after,
        };
      });
    const pending = input.anomalies.filter((a) => a.story === s && !decided.has(a.key) && !CARD_EXCLUDED_RULES.has(a.rule));
    const byUnit = new Map<string, Anomaly[]>();
    for (const a of pending) {
      const k = `${a.part}\u0000${a.block}\u0000${a.unitText}`;
      (byUnit.get(k) ?? byUnit.set(k, []).get(k)!).push(a);
    }
    const anomalies = [...byUnit.values()].map((group) => {
      const a = group[0]!;
      return {
        part: a.part,
        block: a.block,
        text: a.unitText,
        english: a.english ?? null,
        findings: group.map((x) => ({
          key: shortKey(x.key),
          rule: x.rule,
          excerpt: x.excerpt,
          detail: x.detail,
          ...(x.source ? { source: x.source } : {}),
        })),
      };
    });
    if (!cases.length && !anomalies.length) continue;
    files.set(
      s === 0 ? "shared.json" : `story-${pad(s)}.json`,
      stringifyCompact({
        story: s,
        note: "Cards for the AI; answer with response-schema.json. Anomalies are grouped by unit (`text`).",
        cases,
        anomalies,
      }),
    );
  }

  // Retry
  if (input.unresolved.length) {
    const byKey = new Map(input.decisions.map((d) => [d.key, d]));
    files.set(
      "retry.json",
      stringifyCompact({
        note: "Answers that did not validate: answer these keys once more (a second invalid answer becomes human with our text).",
        retry: input.unresolved.map((p) => {
          const prev = byKey.get(p.key);
          return {
            key: p.key,
            reason: p.reason,
            previous: prev ? { decision: prev.decision, ...(prev.text != null ? { text: prev.text } : {}) } : null,
          };
        }),
      }),
    );
  }
  const chars = [...files.values()].reduce((n, t) => n + t.length, 0);
  return { files, chars };
}

/* ------------------------------------------------------------------ */
/* Report                                                              */
/* ------------------------------------------------------------------ */

export interface ReviewReportInput {
  diffs: ClassifiedDiff[];
  anomalies: Anomaly[];
  decisions: ReviewDecision[];
  resolution: Resolution;
  cardsChars: number;
  source: { mergeReport: string; english: string; word: string };
  appliedAnomalyEdits: string[];
}

function inc(m: Record<string, number>, k: string, n = 1) {
  m[k] = (m[k] ?? 0) + n;
}

function sortObj(m: Record<string, number>): Record<string, number> {
  return Object.fromEntries(Object.entries(m).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

export function buildReviewReport(input: ReviewReportInput) {
  const { diffs, anomalies, decisions } = input;
  const byKey = new Map(decisions.map((d) => [d.key, d]));
  const humanDecided = (k: string) => {
    const d = byKey.get(k);
    return Boolean(d && !(d.by === "code" && d.decision === "ours"));
  };
  const byRule: Record<string, number> = {};
  for (const d of diffs) inc(byRule, d.rule);
  const anomaliesByRule: Record<string, number> = {};
  for (const a of anomalies) inc(anomaliesByRule, a.rule);
  const formKeys = new Map<string, number>();
  for (const d of diffs) for (const f of d.forms) formKeys.set(f, (formKeys.get(f) ?? 0) + 1);
  const decidedByAi: Record<string, number> = {};
  const decidedByAbel: Record<string, number> = {};
  let decidedByCode = 0;
  let human = 0;
  for (const d of decisions) {
    if (d.decision === "human") human++;
    if (d.by === "ai") inc(decidedByAi, d.decision);
    else if (d.by === "abel") inc(decidedByAbel, d.decision);
    else if (d.decision === "ours") decidedByCode++;
  }
  const aiCases = diffs.filter((d) => d.by === "ai" && d.rule !== "2:form-english");
  const caseKeys = [...new Set(aiCases.map((d) => d.key))];
  const pending = {
    cases: caseKeys.filter((k) => !humanDecided(k)).length,
    forms: [...formKeys.keys()].filter((k) => !humanDecided(k)).length,
    anomalies: anomalies.filter((a) => !humanDecided(a.key)).length,
  };
  const stories: Record<string, Record<string, unknown>> = {};
  const storyNums = [...new Set([...diffs.map((d) => d.story), ...anomalies.map((a) => a.story)])].sort((a, b) => a - b);
  for (const s of storyNums) {
    const sd = diffs.filter((d) => d.story === s);
    const sa = anomalies.filter((a) => a.story === s);
    const r: Record<string, number> = {};
    for (const d of sd) inc(r, d.rule);
    const ar: Record<string, number> = {};
    for (const a of sa) inc(ar, a.rule);
    stories[s === 0 ? "shared" : String(s)] = {
      differences: sd.length,
      byRule: sortObj(r),
      cases: sd.filter((d) => d.by === "ai" && d.rule !== "2:form-english").length,
      formCases: sd.filter((d) => d.rule === "2:form-english").length,
      anomalies: sa.length,
      anomaliesByRule: sortObj(ar),
    };
  }
  const nativeReview = decisions
    .filter((d) => d.key.startsWith("anomaly|") && d.decision === "edit" && d.by !== "code")
    .map((d) => d.key);
  return {
    note:
      "T-086 hybrid review report: what the classifier decided by code, what the AI (or Abel) decided, what is human " +
      "or pending. Generated by `npm run review:id` (no dates; rerun gives the same file).",
    source: input.source,
    rules: { ...REVIEW_RULES },
    anomalyRules: { ...ANOMALY_RULES },
    totals: {
      differences: diffs.length,
      byRule: sortObj(byRule),
      decidedByCode,
      aiCases: caseKeys.length,
      forms: formKeys.size,
      formCases: diffs.filter((d) => d.rule === "2:form-english").length,
      anomalies: anomalies.length,
      anomaliesByRule: sortObj(anomaliesByRule),
      decidedByAi: sortObj(decidedByAi),
      decidedByAbel: sortObj(decidedByAbel),
      human,
      pending,
      obsolete: input.resolution.obsolete.length,
      unresolved: input.resolution.unresolved.length,
      humanAfterRetry: input.resolution.humanAfterRetry.length,
      nativeReview: nativeReview.length,
      cardsChars: input.cardsChars,
    },
    stories,
    forms: [...formKeys.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, cases]) => ({
      key,
      cases,
      decision: byKey.get(key)?.decision ?? null,
    })),
    obsolete: input.resolution.obsolete.map((d) => ({ key: d.key, decision: d.decision, by: d.by })),
    unresolved: input.resolution.unresolved,
    humanAfterRetry: input.resolution.humanAfterRetry,
    nativeReview,
    appliedAnomalyEdits: input.appliedAnomalyEdits,
  };
}

export type ReviewReport = ReturnType<typeof buildReviewReport>;
