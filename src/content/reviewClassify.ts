/**
 * T-086: classifier of the differences T-084 left unclassified
 * (plan-hibrido-2026-11-26, «Reglas de decisión», applied after T-084 rules 1–3).
 *
 *  2  Form only (spaces, quotes, bold, case, punctuation): ours, by code.
 *     Exception: a form whose before→after contradicts the English convention
 *     of that block type → grouped as a «form» the AI decides once per block type.
 *  3  Hyphen only, and the hyphenated word is a reduplication: ours, by code.
 *     A hyphen between different words (or a dash) → AI case.
 *  4  Different words, or one side empty → AI case.
 *
 * Script/test-only: not imported by the Worker.
 */
import { normalizeForCompare } from "./bahtrakuMerge.js";
import { blockTypeOf, caseKey, formKey } from "./reviewKeys.js";

export type ReviewRule =
  | "2:form"
  | "2:form-english"
  | "3:hyphen-reduplication"
  | "3:hyphen-other"
  | "4:words"
  | "4:empty-side"
  | "2:form-bold-anomaly";

export const REVIEW_RULES: Record<ReviewRule, string> = {
  "2:form": "Only spaces, quotes, bold, case or punctuation differ: ours (code).",
  "2:form-english":
    "Only form differs, and ours breaks the English convention of the block type that theirs follows: one «form» decision by the AI per block type.",
  "3:hyphen-reduplication": "Only a reduplication hyphen differs (same root on both sides): ours (code).",
  "3:hyphen-other": "A hyphen between different words or a dash: AI case.",
  "4:words": "Different words: AI case (theirs only when it fixes an evident error of ours).",
  "4:empty-side": "One side empty: AI case.",
  "2:form-bold-anomaly":
    "Form only, in a translation question whose bold term is wrong (differs from theirs, or a bold anomaly): not signed `ours` by code; the anomaly of that unit decides (an AI case when there is none).",
};

export interface DiffInput {
  story: number;
  part: string;
  block: string;
  unit: number;
  ours: string;
  theirs: string;
}

export interface ClassifiedDiff extends DiffInput {
  key: string;
  blockType: string;
  rule: ReviewRule;
  by: "code" | "ai" | "anomaly";
  /** Code decision (`ours`) when `by` is code. */
  decision?: "ours";
  /** Form keys (only for `2:form-english`). */
  forms: string[];
  /** `2:form-bold-anomaly`: the anomalies of our unit that decide it. */
  anomalyKeys?: string[];
}

/* ------------------------------------------------------------------ */
/* Words                                                               */
/* ------------------------------------------------------------------ */

/** Lower-case words; hyphens inside words kept, dashes and other marks dropped. */
export function wordTokens(text: string): string[] {
  return normalizeForCompare(text)
    .toLowerCase()
    .replace(/-{2,}|[—–]/g, " ")
    .replace(/[^\p{L}\p{N}\s-]/gu, " ")
    .split(/\s+/)
    .map((w) => w.replace(/^-+|-+$/g, ""))
    .filter(Boolean);
}

const CLITIC = /^(?:nya|ku|mu|lah|kah|pun)$/i;
const SUFFIXES = ["nya", "an", "kan", "i", "lah", "kah", "pun", "ku", "mu", "annya", "kannya"];

/** Same root on both sides of the hyphen (`burung-burung`, `saudara-saudaranya`, `murid-murid-Nya`). */
export function isReduplication(word: string): boolean {
  if (/[—–]/.test(word)) return false;
  const parts = word.toLowerCase().split("-").filter(Boolean);
  while (parts.length > 2 && CLITIC.test(parts[parts.length - 1]!)) parts.pop();
  if (parts.length !== 2) return false;
  const [a, b] = parts as [string, string];
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (long.startsWith(short) && SUFFIXES.includes(long.slice(short.length))) return true;
  return false;
}

/* ------------------------------------------------------------------ */
/* Form features                                                       */
/* ------------------------------------------------------------------ */

const QUESTION_MARK_WORD = /\b(?:Bagaimana|How|What)\b/i;

function lettersOnly(s: string): string {
  return s
    .replace(/\*\*/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function firstContentLine(text: string): string {
  const line = text.replace(/\r/g, "").split("\n").find((l) => l.trim()) ?? "";
  return line
    .trim()
    .replace(/^>\s?/, "")
    .replace(/^(?:[-*+]\s+|\d+\\?\.\s+)/, "");
}

/** The line-start bold term: inner text and what follows the closing `**`. */
export function leadingTerm(text: string): { inner: string; after: string; raw: string } | null {
  const line = firstContentLine(text);
  const m = /^\*\*([^*]+)\*\*/.exec(line);
  if (!m || !/\p{L}/u.test(m[1]!)) return null;
  return { inner: m[1]!, after: line.slice(m[0].length), raw: m[0] };
}

function termClose(text: string): string {
  const t = leadingTerm(text);
  if (!t) return "no-term";
  const inner = t.inner.trimEnd();
  if (inner.endsWith(".")) return "inside-period";
  if (/[?!:]$/.test(inner)) return "inside-other";
  if (/^\./.test(t.after)) return "outside-period";
  if (/^[:?!]/.test(t.after)) return "outside-other";
  return "none";
}

function termCase(text: string): string {
  const t = leadingTerm(text);
  if (!t) return "-";
  const c = /\p{L}/u.exec(t.inner)?.[0] ?? "";
  return c && c === c.toUpperCase() && c !== c.toLowerCase() ? "upper" : "lower";
}

/** Is the term repeated after the question word, and in bold? */
export function repeatBold(text: string): "bold" | "plain" | "absent" | "-" {
  const t = leadingTerm(text);
  if (!t) return "-";
  const termKey = lettersOnly(t.inner);
  if (!termKey) return "-";
  const body = text.slice(text.indexOf(t.raw) + t.raw.length);
  const q = QUESTION_MARK_WORD.exec(body);
  if (!q) return "absent";
  const after = body.slice(q.index);
  for (const m of after.matchAll(/\*\*([^*]+)\*\*/g)) {
    const k = lettersOnly(m[1]!);
    if (k && (k === termKey || ` ${termKey} `.includes(` ${k} `) || ` ${k} `.includes(` ${termKey} `))) {
      return "bold";
    }
  }
  return ` ${lettersOnly(after)} `.includes(` ${termKey} `) ? "plain" : "absent";
}

function finalPunct(text: string): string {
  const t = text
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/[\s*_"'”’»]+$/u, "");
  if (!t) return "-";
  if (/(?:\.\.\.|…)$/.test(t)) return "ellipsis";
  const c = t[t.length - 1]!;
  if (c === ".") return "period";
  if (c === "?") return "question";
  if (c === "!") return "exclaim";
  if (c === ":") return "colon";
  if (c === ")") return "paren";
  if (/[\p{L}\p{N}]/u.test(c)) return "none";
  return "other";
}

function quotes(text: string): string {
  const curly = /[“”]/.test(text);
  const straight = /"/.test(text);
  if (curly && straight) return "mixed";
  if (curly) return "curly";
  if (straight) return "straight";
  return "none";
}

/** Form features of a unit (headings have none). */
export function formFeatures(blockType: string, text: string, isHeading = false): Record<string, string> {
  if (isHeading || !text.trim()) return {};
  const f: Record<string, string> = {
    "final-punct": finalPunct(text),
    quotes: quotes(text),
  };
  if (blockType === "trans") {
    f["term-close"] = termClose(text);
    f["term-case"] = termCase(text);
    f["repeat-bold"] = repeatBold(text);
  }
  return f;
}

/* ------------------------------------------------------------------ */
/* English conventions                                                 */
/* ------------------------------------------------------------------ */

/** `blockType|feature` → value → share (0–1), plus the number of units measured. */
export type EnglishConventions = Record<string, { n: number; shares: Record<string, number> }>;

export function measureEnglishConventions(
  units: Array<{ blockType: string; text: string; isHeading?: boolean }>,
): EnglishConventions {
  const counts = new Map<string, Map<string, number>>();
  for (const u of units) {
    for (const [feat, value] of Object.entries(formFeatures(u.blockType, u.text, u.isHeading))) {
      const k = `${u.blockType}|${feat}`;
      const m = counts.get(k) ?? new Map<string, number>();
      m.set(value, (m.get(value) ?? 0) + 1);
      counts.set(k, m);
    }
  }
  const out: EnglishConventions = {};
  for (const k of [...counts.keys()].sort()) {
    const m = counts.get(k)!;
    const n = [...m.values()].reduce((a, b) => a + b, 0);
    const shares: Record<string, number> = {};
    for (const v of [...m.keys()].sort()) shares[v] = Math.round((m.get(v)! / n) * 1000) / 1000;
    out[k] = { n, shares };
  }
  return out;
}

/** A convention is followed when at least this share of English units has the value… */
export const CONVENTION_STRONG = 0.8;
/** …and broken when at most this share has it. */
export const CONVENTION_WEAK = 0.2;
/** Fewer English units than this: no convention. */
export const CONVENTION_MIN_UNITS = 5;

function contradicts(conv: EnglishConventions, blockType: string, feature: string, ours: string, theirs: string) {
  const c = conv[`${blockType}|${feature}`];
  if (!c || c.n < CONVENTION_MIN_UNITS) return false;
  return (c.shares[theirs] ?? 0) >= CONVENTION_STRONG && (c.shares[ours] ?? 0) <= CONVENTION_WEAK;
}

/* ------------------------------------------------------------------ */
/* Classifier                                                          */
/* ------------------------------------------------------------------ */

/** Unit 0 of a block with a heading (all blocks but the loose ones, the Bible line and the front matter). */
export function isHeadingUnit(block: string, unit: number): boolean {
  return unit === 0 && block !== "bibleLine" && block !== "frontMatter" && !/:loose\d*$/.test(block);
}

export function classifyDiff(d: DiffInput, conv: EnglishConventions): ClassifiedDiff {
  const blockType = blockTypeOf(d.block);
  const base = { ...d, key: caseKey(d.story, d.block, d.ours, d.theirs), blockType, forms: [] as string[] };
  const wo = wordTokens(d.ours);
  const wt = wordTokens(d.theirs);
  if (!wo.length || !wt.length) return { ...base, rule: "4:empty-side", by: "ai" };
  const jo = wo.join(" ");
  const jt = wt.join(" ");
  if (jo !== jt) {
    if (jo.replace(/-/g, " ") !== jt.replace(/-/g, " ")) return { ...base, rule: "4:words", by: "ai" };
    const so = new Set(wo);
    const st = new Set(wt);
    const changed = [...wo.filter((w) => w.includes("-") && !st.has(w)), ...wt.filter((w) => w.includes("-") && !so.has(w))];
    if (!changed.every(isReduplication)) return { ...base, rule: "3:hyphen-other", by: "ai" };
  }
  const heading = isHeadingUnit(d.block, d.unit);
  const fo = formFeatures(blockType, d.ours, heading);
  const ft = formFeatures(blockType, d.theirs, heading);
  const forms: string[] = [];
  for (const feat of Object.keys(fo).sort()) {
    const a = fo[feat]!;
    const b = ft[feat];
    if (b == null || a === b) continue;
    if (contradicts(conv, blockType, feat, a, b)) forms.push(formKey(blockType, feat, a, b));
  }
  if (forms.length) return { ...base, rule: "2:form-english", by: "ai", forms };
  if (jo !== jt) return { ...base, rule: "3:hyphen-reduplication", by: "code", decision: "ours" };
  return { ...base, rule: "2:form", by: "code", decision: "ours" };
}
