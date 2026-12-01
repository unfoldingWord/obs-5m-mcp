/**
 * T-086: `review-decisions.json` (plan-hibrido-2026-11-26) — the decisions of
 * the hybrid review, their validation and their application.
 *
 * One entry per case, form or anomaly: `key`, `decision` (`ours`, `theirs`,
 * `edit`, `human`), `text` only for `edit`, `reason`, `by` (`code`, `ai`,
 * `abel`) and `date`. Two optional fields: `attempt` (2 for the answer to a
 * retry) and, for anomaly edits, `excerpt`/`source` copied from the card by the
 * importer (the code needs them to place the edit).
 *
 * Validation («Aplicador y validador»):
 *  - `ours`/`theirs`: the text of that source; `theirs` keeps our line marks
 *    and cannot empty our unit or add a block.
 *  - `edit` on a difference: every word of the result is in ours or theirs, at
 *    most 3 words changed from ours.
 *  - `edit` on an anomaly: at most 2 characters per word and 3 words changed
 *    (a missing Word sentence may be restored, nothing else); marked for a
 *    native speaker.
 *  - Block structure (lines and their marks) unchanged, AI comments kept.
 * An invalid decision goes back to the AI once with the reason; invalid again,
 * it becomes `human` with our text (by code). A run fails while an invalid
 * decision is unresolved.
 *
 * Script/test-only: not imported by the Worker.
 */
import { z } from "zod";
import { segment, type MergeReviewHook, type Unit } from "./bahtrakuMerge.js";
import { formFeatures, isHeadingUnit, isReduplication, leadingTerm, wordTokens } from "./reviewClassify.js";
import { blockTypeOf, caseKey, fingerprint, keyKind } from "./reviewKeys.js";
import { applyKbbiSpelling } from "./spelling.js";

/* ------------------------------------------------------------------ */
/* File contract                                                       */
/* ------------------------------------------------------------------ */

const DecisionSchema = z
  .object({
    key: z.string().min(1),
    decision: z.enum(["ours", "theirs", "edit", "human"]),
    text: z.string().optional(),
    reason: z.string(),
    by: z.enum(["code", "ai", "abel"]),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    attempt: z.number().int().min(1).max(2).optional(),
    excerpt: z.string().optional(),
    source: z.string().optional(),
    /** Native review (27 nov): validated with the native limits (see `validateNativeWords`). Still by the AI. */
    review: z.literal("native").optional(),
  })
  .strict()
  .refine((d) => (d.decision === "edit") === (d.text != null), {
    message: "`text` is given if and only if the decision is `edit`",
  });

export type ReviewDecision = z.infer<typeof DecisionSchema>;
export type DecisionValue = ReviewDecision["decision"];

const FileSchema = z.object({ note: z.string(), decisions: z.array(DecisionSchema) }).strict();
export type DecisionsFile = z.infer<typeof FileSchema>;

export const DECISIONS_NOTE =
  "T-086 hybrid review decisions (plan-hibrido-2026-11-26). key = case|story|block|fp(ours)|fp(theirs), " +
  "form|blockType|feature|from>to, or anomaly|story|block|rule|fp(unit)|fp(excerpt); fingerprints on text " +
  "normalized for spaces, quotes and bold. by: code (classifier), ai or abel. Entries whose key is gone are " +
  "obsolete and listed in review-report.json.";

export function parseDecisionsFile(text: string): DecisionsFile {
  return FileSchema.parse(JSON.parse(text));
}

/** One decision per line, sorted by key (reviewable diffs). */
export function stringifyDecisionsFile(f: DecisionsFile): string {
  const sorted = [...f.decisions].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const lines = sorted.map((d, i) => `  ${JSON.stringify(d)}${i < sorted.length - 1 ? "," : ""}`);
  return `{\n "note": ${JSON.stringify(f.note)},\n "decisions": [\n${lines.join("\n")}${lines.length ? "\n" : ""} ]\n}\n`;
}

/* ------------------------------------------------------------------ */
/* Text helpers                                                        */
/* ------------------------------------------------------------------ */

const WORD_RE = /[\p{L}\p{N}]+/gu;
const words = (s: string): string[] => (s.replace(/<!--[\s\S]*?-->/g, " ").toLowerCase().match(WORD_RE) ?? []) as string[];
const comments = (s: string): string[] => (s.match(/<!--[\s\S]*?-->/g) ?? []).sort();

const LINE_PREFIX = /^(\s*(?:#{1,9}\s+|>\s?)?(?:[-*+]\s+|\d+\\?\.\s+)?)/;

function prefixClass(line: string): string {
  if (!line.trim()) return "";
  const t = line.trim();
  const h = /^(#{1,9})\s/.exec(t);
  if (h) return h[1]!;
  let c = "";
  let r = t;
  if (/^>/.test(r)) {
    c += ">";
    r = r.replace(/^>\s?/, "");
  }
  if (/^[-*+]\s/.test(r)) c += "-";
  else if (/^\d+\\?\.\s/.test(r)) c += "1.";
  return c || "p";
}

/** Lines and their block marks (heading, quote, list); blank lines count. */
export function structureSignature(text: string): string {
  return text.replace(/\r/g, "").replace(/\s+$/, "").split("\n").map(prefixClass).join("|");
}

/** Their text with our line marks (same number of lines, blank lines aligned), or null. */
export function transplantTheirs(ours: string, theirs: string): string | null {
  const o = ours.replace(/\r/g, "").replace(/\s+$/, "").split("\n");
  const t = theirs.replace(/\r/g, "").replace(/\s+$/, "").split("\n");
  if (o.length !== t.length) return null;
  const out: string[] = [];
  for (let i = 0; i < o.length; i++) {
    const ob = !o[i]!.trim();
    const tb = !t[i]!.trim();
    if (ob !== tb) return null;
    if (ob) {
      out.push("");
      continue;
    }
    const op = LINE_PREFIX.exec(o[i]!)![1]!;
    const tp = LINE_PREFIX.exec(t[i]!)![1]!;
    if (prefixClass(o[i]!) === "p" && prefixClass(t[i]!) !== "p") return null;
    out.push(op + t[i]!.slice(tp.length).replace(/\s+$/, ""));
  }
  return out.join("\n");
}

/** Word-level edit distance. */
export function wordsChanged(a: string[], b: string[]): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length]!;
}

function charDistance(a: string, b: string): number {
  return wordsChanged([...a], [...b]);
}

/** Anomaly edit cost: substitutions within 2 characters, insert/delete only words of ≤ 2 characters. */
function anomalyEditCost(a: string[], b: string[]): number {
  const INF = 1e9;
  const short = (w: string): number => (w.length <= 2 ? 1 : INF);
  // T[i][j]: cost of turning a[0..i) into b[0..j). Phase 4: splitting one word in two («rumahNya» →
  // «rumah-Nya», «apapun» → «apa pun») or joining two is one character, so it costs one changed word.
  const T: number[][] = [[0]];
  for (let j = 1; j <= b.length; j++) T[0]![j] = T[0]![j - 1]! + short(b[j - 1]!);
  for (let i = 1; i <= a.length; i++) {
    const row: number[] = [T[i - 1]![0]! + short(a[i - 1]!)];
    for (let j = 1; j <= b.length; j++) {
      const sub = a[i - 1] === b[j - 1] ? 0 : charDistance(a[i - 1]!, b[j - 1]!) <= 2 ? 1 : INF;
      let best = Math.min(T[i - 1]![j - 1]! + sub, T[i - 1]![j]! + short(a[i - 1]!), row[j - 1]! + short(b[j - 1]!));
      if (j >= 2 && a[i - 1] === b[j - 2]! + b[j - 1]!) best = Math.min(best, T[i - 1]![j - 2]! + 1);
      if (i >= 2 && a[i - 2]! + a[i - 1]! === b[j - 1]) best = Math.min(best, T[i - 2]![j - 1]! + 1);
      row[j] = best;
    }
    T[i] = row;
  }
  return T[a.length]![b.length]!;
}

/* ------------------------------------------------------------------ */
/* Validation                                                          */
/* ------------------------------------------------------------------ */

export type Validation = { ok: true; text: string | null; native?: true } | { ok: false; reason: string };

export interface CaseTarget {
  key: string;
  ours: string;
  theirs: string;
}

export interface AnomalyTarget {
  key: string;
  rule: string;
  unitText: string;
  excerpt: string;
  source?: string;
}

function sameStructure(ours: string, text: string): string | null {
  if (structureSignature(ours) !== structureSignature(text)) {
    return `structure changes (lines/marks «${structureSignature(ours)}» → «${structureSignature(text)}»)`;
  }
  if (comments(ours).join("\n") !== comments(text).join("\n")) return "an AI comment (<!-- … -->) is lost or changed";
  return null;
}

/** Findings that are about the bold itself: there the edit may move it (and broken asterisks may lose marks). */
export const BOLD_FIX_RULES = new Set([
  "trans-term-cut",
  "trans-term-glued",
  "trans-term-too-long",
  "trans-question-bold-period",
  "trans-no-leading-bold",
  "trans-repeat-bold-mismatch",
]);

/**
 * Correction 1, item 1: no decision takes away one of our bolds. The result has
 * at least as many `**` as ours, and every paragraph that opened with a bold
 * term still does. A finding about the bold itself may move it (count free);
 * broken asterisks may also lose marks.
 */
export function boldGuard(ours: string, result: string, rule?: string): string | null {
  if (rule === "asterisks-unbalanced") return null;
  const opens = (t: string) => t.split(/\n\s*\n/).map((p) => /^\s*(?:>\s*)?(?:[-*+]\s+|\d+\\?\.\s+)?\*\*/.test(p));
  const before = opens(ours);
  const after = opens(result);
  if (before.some((b, i) => b && !after[i])) return "a paragraph loses the bold term it opens with (our bolds are never taken away)";
  if (rule && BOLD_FIX_RULES.has(rule)) return null;
  const n = (t: string) => (t.match(/\*\*/g) ?? []).length;
  if (n(result) < n(ours)) return `fewer bold marks than ours (${n(result)} < ${n(ours)}): our bolds are never taken away`;
  return null;
}

/* ------------------------------------------------------------------ */
/* Native review (Abel, 27 nov)                                        */
/* ------------------------------------------------------------------ */

/** English words left in the Indonesian text and their fix (the only new words a native edit may bring). */
export const NATIVE_GLOSSARY: Record<string, string> = { minutes: "menit", minute: "menit" };
/** Rules where a native edit may split or join lines (glued question and answer, prayer lines, a fix outside the cards). */
export const NATIVE_STRUCTURE_RULES = new Set(["qa-glued", "quote-lines-vs-english", "native-fix"]);
const NATIVE_MAX = 6;

/**
 * Native word check: at most 6 changed words. A word may be deleted (a doubled word), replaced by a word within 3
 * characters, by its glossary fix, or by a word of the vocabulary (our unit, theirs, the Word sentence); a word may
 * be inserted only from the vocabulary; splitting or joining a word costs one.
 */
export function nativeWordCost(a: string[], b: string[], vocab: Set<string>): number {
  const INF = 1e9;
  const ins = (w: string) => (vocab.has(w) ? 1 : INF);
  const T: number[][] = [[0]];
  for (let j = 1; j <= b.length; j++) T[0]![j] = T[0]![j - 1]! + ins(b[j - 1]!);
  for (let i = 1; i <= a.length; i++) {
    const row: number[] = [T[i - 1]![0]! + 1];
    for (let j = 1; j <= b.length; j++) {
      const x = a[i - 1]!;
      const y = b[j - 1]!;
      const sub = x === y ? 0 : NATIVE_GLOSSARY[x] === y || vocab.has(y) || charDistance(x, y) <= 3 ? 1 : INF;
      let best = Math.min(T[i - 1]![j - 1]! + sub, T[i - 1]![j]! + 1, row[j - 1]! + ins(y));
      if (j >= 2 && x === b[j - 2]! + y) best = Math.min(best, T[i - 1]![j - 2]! + 1);
      if (i >= 2 && a[i - 2]! + x === y) best = Math.min(best, T[i - 2]![j - 1]! + 1);
      row[j] = best;
    }
    T[i] = row;
  }
  return T[a.length]![b.length]!;
}

/** Structure for a native edit: same lines and marks, or (structure rules) extra plain lines and no new heading. */
function nativeStructure(ours: string, text: string, rule: string): string | null {
  if (!NATIVE_STRUCTURE_RULES.has(rule)) return sameStructure(ours, text);
  if (comments(ours).join("\n") !== comments(text).join("\n")) return "an AI comment (<!-- … -->) is lost or changed";
  // Code review: a line mark (quote, list, heading) may be repeated by a split, never lost
  const count = (s: string) => {
    const c = new Map<string, number>();
    for (const m of structureSignature(s).split("|")) if (m && m !== "p") c.set(m, (c.get(m) ?? 0) + 1);
    return c;
  };
  const cb = count(ours);
  const ca = count(text);
  const lost = [...cb].filter(([m, n]) => (ca.get(m) ?? 0) < n).map(([m]) => m);
  if (lost.length) return `line marks lost («${lost.join("», «")}»): a native edit may only split or join lines`;
  const marks = (s: string) => new Set(structureSignature(s).split("|"));
  const before = marks(ours);
  // A blank line (two paragraphs out of two glued notes) only where notes or Q/A are glued, not in a quoted prayer
  const blankOk = rule === "native-fix" || rule === "qa-glued";
  const added = [...marks(text)].filter((m) => !before.has(m) && m !== "p" && !(blankOk && m === ""));
  if (added.length) return `new line marks («${added.join("», «")}»): a native edit may only split or join plain lines`;
  // Lines with text (blank separators between question/answer pairs do not count)
  const lineCount = (s: string) => s.replace(/\r/g, "").split("\n").filter((l) => l.trim()).length;
  const nb = lineCount(text);
  const na = lineCount(ours);
  if (Math.abs(nb - na) > 12) return `too many lines added or removed (${na} → ${nb})`;
  return null;
}

/**
 * Observation block, as in English: «question  ⏎ answer», pairs separated by a blank line. A question line followed
 * by its answer ends with two spaces; a question right after an answer line gets a blank line before it.
 */
function observationLineBreaks(text: string): string {
  // The format check of English: a line that opens a paragraph ends with two spaces; a line inside one, with none.
  // A question may end in a closing quote («…?”»).
  // Code review: only plain lines (no quote, list or heading mark) are touched.
  const isQ = (l: string) => /\?[”"’»)]*\s*$/.test(l);
  const plain = (l: string) => prefixClass(l) === "p";
  const out: string[] = [];
  for (const raw of text.split("\n")) {
    const l = plain(raw) ? raw.replace(/\s+$/, "") : raw;
    const prev = out[out.length - 1];
    if (plain(l) && isQ(l) && prev != null && plain(prev) && !isQ(prev)) out.push("");
    out.push(l);
  }
  return out
    .map((l, i) => (plain(l) && (i === 0 || !out[i - 1]!.trim()) ? `${l}  ` : l))
    .join("\n");
}

function validateNativeAnomaly(d: ReviewDecision, t: AnomalyTarget): Validation {
  if (!t.unitText.includes(t.excerpt)) return { ok: false, reason: "the excerpt is no longer in the unit" };
  // Code review: the cost is measured on one excerpt, so it must be replaced in one place only
  const times = t.unitText.split(t.excerpt).length - 1;
  if (times > 1) return { ok: false, reason: `the excerpt appears ${times} times in the unit: give a longer one` };
  const replacement = d.text!.replace(/\r/g, "");
  let text = t.unitText.split(t.excerpt).join(replacement);
  // On the whole unit: the answer of a split question may lie after the excerpt (32-04)
  if (/\|obs:/.test(t.key) && replacement.includes("\n")) text = observationLineBreaks(text);
  const s = nativeStructure(t.unitText, text, t.rule) ?? boldGuard(t.unitText, text, t.rule);
  if (s) return { ok: false, reason: s };
  const vocab = new Set([...words(t.unitText), ...words(t.source ?? "")]);
  const cost = nativeWordCost(words(t.excerpt), words(d.text!), vocab);
  if (cost > NATIVE_MAX) return { ok: false, reason: `native edit: more than ${NATIVE_MAX} words changed, or a word from nowhere` };
  return { ok: true, text, native: true };
}

function validateNativeCase(d: ReviewDecision, t: CaseTarget): Validation {
  const text = d.text!.replace(/\r/g, "");
  const s = sameStructure(t.ours, text) ?? boldGuard(t.ours, text);
  if (s) return { ok: false, reason: s };
  // Words from ours or theirs, a spelling fix within 3 letters, or the glossary: the cost decides (as in anomalies)
  const vocab = new Set([...words(t.ours), ...words(t.theirs)]);
  const cost = nativeWordCost(words(t.ours), words(text), vocab);
  if (cost > NATIVE_MAX) return { ok: false, reason: `native edit: more than ${NATIVE_MAX} words changed from ours, or a word in neither version` };
  return { ok: true, text, native: true };
}

export function validateCase(d: ReviewDecision, t: CaseTarget): Validation {
  if (d.decision !== "edit" && d.text != null) return { ok: false, reason: "`text` only with `edit`" };
  if (d.decision === "ours" || d.decision === "human") return { ok: true, text: null };
  if (d.decision === "edit" && d.review === "native") return validateNativeCase(d, t);
  if (d.decision === "theirs") {
    if (!words(t.ours).length) return { ok: false, reason: "ours is empty here: taking theirs would add a block (structure)" };
    if (!words(t.theirs).length) return { ok: false, reason: "theirs is empty: it would remove our text (structure)" };
    const text = transplantTheirs(t.ours, t.theirs);
    if (text == null) return { ok: false, reason: "theirs has another line structure than ours" };
    const s = sameStructure(t.ours, text) ?? boldGuard(t.ours, text);
    if (s) return { ok: false, reason: s };
    return { ok: true, text };
  }
  const text = d.text!.replace(/\r/g, "");
  const s = sameStructure(t.ours, text) ?? boldGuard(t.ours, text);
  if (s) return { ok: false, reason: s };
  const vocab = new Set([...words(t.ours), ...words(t.theirs)]);
  const foreign = [...new Set(words(text).filter((w) => !vocab.has(w)))];
  if (foreign.length) return { ok: false, reason: `word(s) in neither version: «${foreign.join("», «")}»` };
  const n = wordsChanged(words(t.ours), words(text));
  if (n > 3) return { ok: false, reason: `${n} words changed from ours (max 3)` };
  return { ok: true, text };
}

export function validateAnomaly(d: ReviewDecision, t: AnomalyTarget): Validation {
  if (d.decision !== "edit" && d.text != null) return { ok: false, reason: "`text` only with `edit`" };
  if (d.decision === "ours" || d.decision === "human") return { ok: true, text: null };
  if (d.decision === "theirs") return { ok: false, reason: "an anomaly has no «theirs»: use edit, ours or human" };
  if (d.review === "native" && t.rule !== "word-sentence-missing") return validateNativeAnomaly(d, t);
  if (!t.unitText.includes(t.excerpt)) return { ok: false, reason: "the excerpt is no longer in the unit" };
  const text = t.unitText.split(t.excerpt).join(d.text!.replace(/\r/g, ""));
  const s = sameStructure(t.unitText, text) ?? boldGuard(t.unitText, text, t.rule);
  if (s) return { ok: false, reason: s };
  const a = words(t.unitText);
  const b = words(text);
  if (t.rule === "word-sentence-missing") {
    const src = words(t.source ?? "");
    if (!src.length) return { ok: false, reason: "no Word sentence to restore" };
    if (b.length !== a.length + src.length) return { ok: false, reason: "only the missing Word sentence may be added" };
    for (let i = 0; i <= a.length; i++) {
      if (
        a.slice(0, i).join(" ") === b.slice(0, i).join(" ") &&
        b.slice(i, i + src.length).join(" ") === src.join(" ") &&
        a.slice(i).join(" ") === b.slice(i + src.length).join(" ")
      ) {
        return { ok: true, text, native: true };
      }
    }
    return { ok: false, reason: "the added words are not exactly the missing Word sentence" };
  }
  const cost = anomalyEditCost(a, b);
  if (cost > 3) return { ok: false, reason: "more than 3 words changed, or a word changed by more than 2 characters" };
  return { ok: true, text, native: true };
}

export function validateForm(d: ReviewDecision): Validation {
  if (d.decision === "edit") return { ok: false, reason: "a form is decided ours, theirs or human (no edit)" };
  return { ok: true, text: null };
}

/* ------------------------------------------------------------------ */
/* Forms applied by code                                               */
/* ------------------------------------------------------------------ */

const MARK: Record<string, string> = { period: ".", question: "?", exclaim: "!", colon: ":", none: "" };

function setFinal(text: string, to: string): string | null {
  if (!(to in MARK)) return null;
  const m = /^([\s\S]*?)([.?!:]?)((?:[*_"'”’»]|\s)*)$/u.exec(text);
  if (!m) return null;
  return m[1] + MARK[to] + m[3];
}

function setTermClose(text: string, to: string): string | null {
  const t = leadingTerm(text);
  if (!t) return null;
  const inner = t.inner.replace(/\.\s*$/, "");
  const after = t.after.replace(/^\./, "");
  let head: string;
  if (to === "none") head = `**${inner}**`;
  else if (to === "inside-period") head = `**${inner}.**`;
  else if (to === "outside-period") head = `**${inner}**.`;
  else return null;
  const at = text.indexOf(t.raw);
  return text.slice(0, at) + head + after + text.slice(at + t.raw.length + t.after.length);
}

function setTermCase(text: string, to: string): string | null {
  const t = leadingTerm(text);
  if (!t) return null;
  const at = text.indexOf(t.raw) + 2;
  const m = /\p{L}/u.exec(text.slice(at));
  if (!m) return null;
  const i = at + m.index;
  const c = to === "upper" ? text[i]!.toUpperCase() : to === "lower" ? text[i]!.toLowerCase() : null;
  return c == null ? null : text.slice(0, i) + c + text.slice(i + 1);
}

function boldRepeat(text: string): string | null {
  const t = leadingTerm(text);
  if (!t) return null;
  const tw = words(t.inner);
  if (!tw.length) return null;
  const start = text.indexOf(t.raw) + t.raw.length;
  const q = /\b(?:Bagaimana|How|What)\b/i.exec(text.slice(start));
  if (!q) return null;
  const from = start + q.index;
  const esc = tw.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const re = new RegExp(`(?<![\\p{L}\\p{N}*])${esc.join("[^\\p{L}\\p{N}*]+")}(?![\\p{L}\\p{N}])`, "iu");
  const m = re.exec(text.slice(from));
  if (!m) return null;
  const i = from + m.index;
  return `${text.slice(0, i)}**${m[0]}**${text.slice(i + m[0].length)}`;
}

function setQuotes(text: string, to: string): string | null {
  if (to === "straight") return text.replace(/[“”]/g, '"');
  if (to === "curly") {
    let open = true;
    return text.replace(/"/g, () => {
      const q = open ? "“" : "”";
      open = !open;
      return q;
    });
  }
  return null;
}

/**
 * Their bold layout on our text (same words: a form-only difference). Our
 * marks and spacing stay; only the `**` move to the word boundaries where
 * theirs has them. Null when the words do not match.
 */
export function transplantBold(ours: string, theirs: string): string | null {
  const plain = ours.replace(/\*\*/g, "");
  const oRuns = [...plain.matchAll(WORD_RE)].map((m) => ({ start: m.index!, end: m.index! + m[0].length, w: m[0].toLowerCase() }));
  const tRuns = [...theirs.matchAll(WORD_RE)].map((m) => ({ start: m.index!, end: m.index! + m[0].length, w: m[0].toLowerCase() }));
  if (oRuns.length !== tRuns.length || oRuns.some((r, i) => r.w !== tRuns[i]!.w)) return null;
  const markers = [...theirs.matchAll(/\*\*/g)].map((m) => m.index!);
  if (markers.length % 2) return null;
  const inserts: number[] = [];
  markers.forEach((at, i) => {
    const before = tRuns.filter((r) => r.end <= at).length;
    if (i % 2 === 0) {
      // Opening: before the next word
      inserts.push(before < oRuns.length ? oRuns[before]!.start : plain.length);
    } else {
      // Closing: after the previous word, and after the marks theirs closes over
      const prev = oRuns[before - 1];
      let pos = prev ? prev.end : 0;
      const closedOver = before ? theirs.slice(tRuns[before - 1]!.end, at) : "";
      if (/[.?!,;:…]/.test(closedOver)) {
        while (pos < plain.length && /[.?!,;:…]/.test(plain[pos]!)) pos++;
      }
      inserts.push(pos);
    }
  });
  let out = plain;
  for (const p of [...inserts].sort((a, b) => b - a)) out = `${out.slice(0, p)}**${out.slice(p)}`;
  return out;
}

/**
 * Phase 4: the repeat-bold form is about the term and its repetition in the question. From theirs's layout it
 * keeps, in each paragraph, the bold that opens it, the first bold after «Bagaimana», and any bold ours already
 * had there; other bolds of theirs (the term again in the explanation or later in the question) are dropped.
 */
function keepTermAndFirstRepeat(out: string, ours: string): string {
  const oursBolds = (p: string) => new Set([...p.matchAll(/\*\*([^*]+)\*\*/g)].map((m) => m[1]!.trim().toLowerCase()));
  const oParas = ours.split(/(\n\s*\n)/);
  return out
    .split(/(\n\s*\n)/)
    .map((p, i) => {
      if (/^\n\s*\n$/.test(p)) return p;
      const had = oursBolds(oParas[i] ?? "");
      const q = p.search(/\bBagaimana\b/);
      let firstInQ = true;
      let moveTo: { from: number; inner: string } | null = null;
      const kept = p.replace(/\*\*([^*]+)\*\*/g, (m, inner: string, at: number) => {
        if (at === p.search(/\S/)) return m;
        if (q >= 0 && at > q && firstInQ) {
          firstInQ = false;
          // Theirs bolded a later occurrence: the bold goes to the first one after «Bagaimana» (English convention)
          const earlier = p.slice(q, at).toLowerCase().indexOf(inner.toLowerCase());
          if (earlier >= 0) {
            moveTo = { from: q + earlier, inner };
            return inner;
          }
          return m;
        }
        return had.has(inner.trim().toLowerCase()) ? m : inner;
      });
      if (!moveTo) return kept;
      const { inner } = moveTo as { from: number; inner: string };
      // Looked for again in `kept` (bolds dropped before it shift positions)
      const kq = kept.search(/\bBagaimana\b/);
      const from = kept.toLowerCase().indexOf(inner.toLowerCase(), kq);
      if (kq < 0 || from < 0) return kept;
      return `${kept.slice(0, from)}**${kept.slice(from, from + inner.length)}**${kept.slice(from + inner.length)}`;
    })
    .join("");
}

/**
 * A form decided `theirs` applied to our text: only that feature changes, only
 * in the form's block type, and only when ours has the form's «from» value.
 * Null when it does not apply or cannot be applied safely. `repeat-bold` takes
 * the bold layout of theirs (given) or, without it, bolds the repetition.
 */
export function applyForm(
  formKey: string,
  blockType: string,
  text: string,
  isHeading = false,
  theirs?: string,
): string | null {
  const [, bt, feature, pair] = formKey.split("|");
  if (bt !== blockType || !feature || !pair) return null;
  const [from, to] = pair.split(">") as [string, string];
  if (formFeatures(blockType, text, isHeading)[feature] !== from) return null;
  let out: string | null = null;
  if (feature === "repeat-bold" && to === "bold") {
    const t = theirs != null ? transplantBold(text, theirs) : from === "plain" ? boldRepeat(text) : null;
    out = t == null ? null : keepTermAndFirstRepeat(t, text);
  }
  else if (feature === "final-punct") out = setFinal(text, to);
  else if (feature === "term-close") out = setTermClose(text, to);
  else if (feature === "term-case") out = setTermCase(text, to);
  else if (feature === "quotes") out = setQuotes(text, to);
  if (out == null || out === text) return null;
  if (words(out).join(" ") !== words(text).join(" ") || structureSignature(out) !== structureSignature(text)) return null;
  // Our bolds are never taken away (T-084 rule 1): as many `**`, and every paragraph that opened with a bold term still does
  const opens = (t: string) => t.split(/\n\s*\n/).map((p) => /^\s*(?:>\s*)?(?:[-*+]\s+|\d+\\?\.\s+)?\*\*/.test(p));
  const before = opens(text);
  const after = opens(out);
  if (before.some((b, i) => b && !after[i])) return null;
  if ((out.match(/\*\*/g) ?? []).length < (text.match(/\*\*/g) ?? []).length) return null;
  if (formFeatures(blockType, out, isHeading)[feature] !== to) return null;
  return out;
}

/* ------------------------------------------------------------------ */
/* Resolution (validate the file against the current targets)          */
/* ------------------------------------------------------------------ */

export interface Targets {
  cases: Map<string, CaseTarget>;
  forms: Set<string>;
  anomalies: Map<string, AnomalyTarget>;
  /** Group decisions (`group:<name>`), approved only by Abel. */
  groups?: Set<string>;
}

export interface GroupItem {
  /** The anomaly key of the unit. */
  key: string;
  excerpt: string;
  text: string;
}

/**
 * Correction 1, item 10: a group (`group:<name>`) applies its listed edits only
 * when `review-decisions.json` has Abel's `theirs` for it. Off otherwise; an AI
 * entry is not enough. The edits are applied (in memory) as anomaly edits.
 */
export function groupEditDecisions(decisions: ReviewDecision[], groups: Record<string, GroupItem[]>): ReviewDecision[] {
  const out: ReviewDecision[] = [];
  for (const [name, items] of Object.entries(groups)) {
    const ok = decisions.find((d) => d.key === name && d.by === "abel" && d.decision === "theirs");
    if (!ok) continue;
    for (const it of items) {
      out.push({ key: it.key, decision: "edit", text: it.text, excerpt: it.excerpt, reason: `${name} approved by Abel`, by: "abel", date: ok.date });
    }
  }
  return out;
}

export interface Problem {
  key: string;
  reason: string;
  attempt: number;
}

export interface Resolution {
  /** The file after resolution (twice-invalid answers turned `human` by code). */
  decisions: ReviewDecision[];
  obsolete: ReviewDecision[];
  /** Invalid, first attempt: back to the AI; the run fails. */
  unresolved: Problem[];
  /** Invalid twice: now `human` with our text. */
  humanAfterRetry: Problem[];
}

export function validateDecision(d: ReviewDecision, targets: Targets): Validation | null {
  if (d.key.startsWith("group:")) {
    if (!(targets.groups ?? new Set()).has(d.key)) return null;
    if (d.by !== "abel") return { ok: false, reason: "only Abel approves a group decision" };
    if (d.decision === "edit") return { ok: false, reason: "a group is decided theirs (apply), ours or human" };
    return { ok: true, text: null };
  }
  const kind = keyKind(d.key);
  if (kind === "case") {
    const t = targets.cases.get(d.key);
    return t ? validateCase(d, t) : null;
  }
  if (kind === "form") return targets.forms.has(d.key) ? validateForm(d) : null;
  if (kind === "anomaly") {
    const t = targets.anomalies.get(d.key);
    return t ? validateAnomaly(d, { ...t, excerpt: d.excerpt ?? t.excerpt, source: d.source ?? t.source }) : null;
  }
  return { ok: false, reason: "unknown key kind" };
}

export function resolveDecisions(decisions: ReviewDecision[], targets: Targets, date: string): Resolution {
  const out: ReviewDecision[] = [];
  const res: Resolution = { decisions: out, obsolete: [], unresolved: [], humanAfterRetry: [] };
  for (const d of decisions) {
    const v = validateDecision(d, targets);
    if (v == null) {
      res.obsolete.push(d);
      out.push(d);
      continue;
    }
    if (v.ok || d.by === "code") {
      out.push(d);
      continue;
    }
    const attempt = d.attempt ?? 1;
    if (attempt >= 2) {
      res.humanAfterRetry.push({ key: d.key, reason: v.reason, attempt });
      out.push({
        key: d.key,
        decision: "human",
        reason: `Rejected twice (${v.reason}); ours kept. Last answer by ${d.by}: ${d.decision}${d.text != null ? ` «${d.text}»` : ""}.`,
        by: "code",
        date,
      });
      continue;
    }
    res.unresolved.push({ key: d.key, reason: v.reason, attempt });
    out.push(d);
  }
  return res;
}

/* ------------------------------------------------------------------ */
/* Answers import                                                      */
/* ------------------------------------------------------------------ */

const AnswersSchema = z
  .object({
    answers: z.array(
      z
        .object({
          key: z.string().min(1),
          decision: z.enum(["ours", "theirs", "edit", "human"]),
          text: z.string().optional(),
          reason: z.string().min(1),
        })
        .strict()
        .refine((a) => (a.decision === "edit") === (a.text != null), {
          message: "`text` is given if and only if the decision is `edit`",
        }),
    ),
  })
  .strict();

export interface ImportResult {
  decisions: ReviewDecision[];
  rejected: Array<{ key: string; reason: string }>;
}

/**
 * Answers (response-schema.json) → decisions. Throws on JSON that does not
 * follow the schema; answers to keys no current card has are rejected. Valid
 * JSON with an invalid content is stored (it is validated, and sent back once).
 */
export function importAnswers(
  answers: unknown,
  targets: Targets,
  existing: ReviewDecision[],
  by: "ai" | "abel",
  date: string,
  /** Native review (27 nov): every imported answer is checked with the native limits. */
  review?: "native",
): ImportResult {
  const parsed = AnswersSchema.parse(answers);
  const byKey = new Map(existing.map((d) => [d.key, d]));
  const rejected: ImportResult["rejected"] = [];
  const expand = (key: string): string[] => {
    // Short keys of the cards: `c|fp(ours)|fp(theirs)`, `a|fp(unit)|fp(excerpt)`
    const short = /^([ca])\|([0-9a-f]{12}\|[0-9a-f]{12})$/.exec(key);
    if (short) {
      const pool = short[1] === "c" ? [...targets.cases.keys()] : [...targets.anomalies.keys()];
      return pool.filter((k) => k.endsWith(`|${short[2]}`));
    }
    const kind = keyKind(key);
    if (kind === "case" && targets.cases.has(key)) {
      // Identical differences in other stories or blocks get the same answer
      const fps = key.split("|").slice(3).join("|");
      return [...targets.cases.keys()].filter((k) => k.endsWith(`|${fps}`));
    }
    if ((kind === "form" && targets.forms.has(key)) || (kind === "anomaly" && targets.anomalies.has(key))) return [key];
    return [];
  };
  const expanded: typeof parsed.answers = [];
  for (const a of parsed.answers) {
    if (a.key.startsWith("group:")) {
      rejected.push({ key: a.key, reason: "group decisions are Abel's (written by him, not imported)" });
      continue;
    }
    const keys = expand(a.key);
    if (!keys.length) rejected.push({ key: a.key, reason: "no current card has this key" });
    for (const k of keys) expanded.push({ ...a, key: k });
  }
  for (const a of expanded) {
    const kind = keyKind(a.key);
    const prev = byKey.get(a.key);
    const prevInvalid = prev && prev.by !== "code" && (() => {
      const v = validateDecision(prev, targets);
      return v != null && !v.ok;
    })();
    const d: ReviewDecision = { key: a.key, decision: a.decision, reason: a.reason, by, date };
    if (a.text != null) d.text = a.text;
    if (review && a.decision === "edit") d.review = review;
    if (prevInvalid) d.attempt = 2;
    if (kind === "anomaly" && a.decision === "edit") {
      const t = targets.anomalies.get(a.key)!;
      d.excerpt = t.excerpt;
      if (t.source) d.source = t.source;
    }
    byKey.set(a.key, d);
  }
  return {
    decisions: [...byKey.values()].sort((x, y) => (x.key < y.key ? -1 : x.key > y.key ? 1 : 0)),
    rejected,
  };
}

/* ------------------------------------------------------------------ */
/* Application (convert:id:docx)                                       */
/* ------------------------------------------------------------------ */

export interface ReviewApplier {
  mergeHook(): MergeReviewHook;
  /** Decisions that did not validate here (not applied: ours kept). */
  problems(): Problem[];
  /** Forms decided `theirs` that could not be applied to a case (ours kept). */
  skippedForms(): Array<{ key: string; caseKey: string }>;
  applied(): string[];
}

/**
 * Applies AI/Abel decisions: case decisions by key first, then forms decided
 * `theirs` in their block type. Code decisions (`ours`) change nothing.
 */
export function createReviewApplier(decisions: ReviewDecision[]): ReviewApplier {
  const byKey = new Map(decisions.filter((d) => d.by !== "code" || d.decision !== "ours").map((d) => [d.key, d]));
  const forms = decisions.filter((d) => d.key.startsWith("form|") && d.decision === "theirs" && d.by !== "code");
  const problems: Problem[] = [];
  const skipped: Array<{ key: string; caseKey: string }> = [];
  const applied: string[] = [];
  return {
    mergeHook: () => ({
      decide(x) {
        const key = caseKey(x.story, x.block, x.ours, x.theirs);
        const d = byKey.get(key);
        if (d) {
          const v = validateCase(d, { key, ours: x.ours, theirs: x.theirs });
          if (!v.ok) {
            if ((d.attempt ?? 1) < 2) problems.push({ key, reason: v.reason, attempt: d.attempt ?? 1 });
            return null;
          }
          if (v.text != null) applied.push(key);
          return v.text;
        }
        let text = x.ours;
        const bt = blockTypeOf(x.block);
        // Correction 1, item 3: a form never touches a difference of words (4:*, 3:hyphen-other)
        const wo = wordTokens(x.ours);
        const wt = wordTokens(x.theirs);
        if (!wo.length || !wt.length || wo.join(" ").replace(/-/g, " ") !== wt.join(" ").replace(/-/g, " ")) return null;
        const so = new Set(wo);
        const st = new Set(wt);
        if ([...wo.filter((w) => w.includes("-") && !st.has(w)), ...wt.filter((w) => w.includes("-") && !so.has(w))].some((w) => !isReduplication(w))) {
          return null;
        }
        for (const f of forms) {
          if (!f.key.startsWith(`form|${bt}|`)) continue;
          const [, , feature, pair] = f.key.split("|");
          const [from, to] = pair!.split(">");
          const fo = formFeatures(bt, x.ours, isHeadingUnit(x.block, x.unit))[feature!];
          const ft = formFeatures(bt, x.theirs, isHeadingUnit(x.block, x.unit))[feature!];
          if (fo !== from || ft !== to) continue;
          const next = applyForm(f.key, bt, text, isHeadingUnit(x.block, x.unit), x.theirs);
          if (next == null) {
            skipped.push({ key: f.key, caseKey: key });
            continue;
          }
          text = next;
          applied.push(`${f.key} @ ${key}`);
        }
        return text === x.ours ? null : text;
      },
    }),
    problems: () => problems,
    skippedForms: () => skipped,
    applied: () => applied,
  };
}

function partBlocks(part: "story" | "community" | "shared", md: string) {
  const blocks = segment(md).blocks;
  if (part === "community") return blocks.filter((b) => b.key === "cs" || b.key.startsWith("cs:"));
  if (part === "story") return blocks.filter((b) => b.key !== "cs" && !b.key.startsWith("cs:"));
  return blocks;
}

/* ------------------------------------------------------------------ */
/* Native fixes outside the cards (Abel, 27 nov)                       */
/* ------------------------------------------------------------------ */

export interface NativePart {
  story: number;
  part: "story" | "community" | "shared";
  markdown: string;
  /** Shared transclusion file name (part `shared`, story 0). */
  name?: string;
}

export interface NativeFixRequest {
  story: number;
  excerpt: string;
  text: string;
  reason: string;
}

const blockKeyOf = (p: NativePart, blockKey: string) => (p.part === "shared" ? `shared:${p.name}#${blockKey}` : blockKey);

/**
 * A fix seen outside the cards becomes an anomaly decision with rule `native-fix`: the excerpt must be in exactly
 * one unit of the story's parts (story 0: the shared files). Validated like any native edit.
 */
export function locateNativeFix(
  parts: NativePart[],
  fix: NativeFixRequest,
  date = "2026-11-27",
): { ok: true; decision: ReviewDecision } | { ok: false; reason: string } {
  const hits: Array<{ p: NativePart; block: string; unit: string }> = [];
  for (const p of parts.filter((x) => x.story === fix.story)) {
    for (const b of partBlocks(p.part, p.markdown)) {
      for (const u of b.units) if (u.text.includes(fix.excerpt)) hits.push({ p, block: blockKeyOf(p, b.key), unit: u.text });
    }
  }
  if (!hits.length) return { ok: false, reason: "excerpt not found in the story" };
  if (hits.length > 1) return { ok: false, reason: `excerpt found in ${hits.length} units: give a longer excerpt` };
  const h = hits[0]!;
  const key = `anomaly|${fix.story}|${h.block}|native-fix|${fingerprint(h.unit)}|${fingerprint(fix.excerpt)}`;
  const decision: ReviewDecision = {
    key,
    decision: "edit",
    text: fix.text,
    excerpt: fix.excerpt,
    reason: fix.reason,
    by: "ai",
    date,
    review: "native",
  };
  const v = validateAnomaly(decision, { key, rule: "native-fix", unitText: h.unit, excerpt: fix.excerpt });
  return v.ok ? { ok: true, decision } : { ok: false, reason: v.reason };
}

/** Targets for `native-fix` decisions whose unit (by fingerprint) is in the current output. */
export function nativeFixTargets(decisions: ReviewDecision[], parts: NativePart[]): Map<string, AnomalyTarget> {
  const out = new Map<string, AnomalyTarget>();
  for (const d of decisions) {
    const [, story, block, rule, unitFp] = d.key.split("|");
    if (rule !== "native-fix" || d.excerpt == null) continue;
    for (const p of parts.filter((x) => x.story === Number(story))) {
      for (const b of partBlocks(p.part, p.markdown)) {
        if (blockKeyOf(p, b.key) !== block) continue;
        const u = b.units.find((x) => fingerprint(x.text) === unitFp);
        // A bold-only fix keeps the fingerprint: once applied (excerpt gone, its text there) it is not a target
        if (u && !u.text.includes(d.excerpt) && d.text != null && u.text.includes(d.text)) continue;
        if (u) out.set(d.key, { key: d.key, rule: "native-fix", unitText: u.text, excerpt: d.excerpt });
      }
    }
  }
  return out;
}

/**
 * Anomaly edits (AI/Abel, `edit`) of one part, applied to its final markdown.
 * The key names the unit by fingerprint; the excerpt inside it is replaced.
 */
export function applyAnomalyEdits(
  input: { story: number; part: "story" | "community" | "shared"; markdown: string; name?: string },
  decisions: ReviewDecision[],
  /** Keys review:id lists as obsolete: one that no longer fits was superseded by a later decision (phase 4). */
  obsolete: ReadonlySet<string> = new Set(),
): { markdown: string; applied: string[]; problems: Problem[]; notFound: string[]; redundant: string[]; superseded: string[] } {
  const prefix = `anomaly|${input.story}|`;
  const mine = decisions.filter((d) => d.key.startsWith(prefix) && d.decision === "edit" && d.by !== "code");
  const result = {
    markdown: input.markdown,
    applied: [] as string[],
    problems: [] as Problem[],
    notFound: [] as string[],
    redundant: [] as string[],
    superseded: [] as string[],
  };
  if (!mine.length) return result;
  const { lines, blocks } = segment(input.markdown);
  const inPart = partBlocks(input.part, input.markdown);
  const replacements = new Map<Unit, string>();
  // Phase 3, second round: a key may name the unit as another edit left it (the detector ran on the
  // output). A unit is found by its text before or after the edits already made; passes repeat until
  // nothing more is found, so the order of the decisions does not matter.
  // `spell`: the key was taken on the output, where the KBBI spelling (applied after these edits) is already in
  type Found = { d: ReviewDecision; unit: Unit; rule: string; spell?: boolean };
  let pending = mine;
  const take = (d: ReviewDecision): Found | null | "skip" => {
    const [, , blockKey, rule, unitFp] = d.key.split("|");
    const bk = input.part === "shared" ? blockKey!.replace(/^shared:[^#]*#/, "") : blockKey!;
    if (input.part === "shared" && !blockKey!.startsWith(`shared:${input.name}#`)) return "skip";
    const block = inPart.find((b) => b.key === bk);
    if (!block) return "skip";
    const now = (u: Unit) => replacements.get(u) ?? u.text;
    const unit =
      block.units.find((u) => fingerprint(u.text) === unitFp) ??
      block.units.find((u) => replacements.has(u) && fingerprint(replacements.get(u)!) === unitFp);
    if (unit) return { d, unit, rule: rule! };
    const spelled = block.units.find((u) => now(u) !== applyKbbiSpelling(now(u)) && fingerprint(applyKbbiSpelling(now(u))) === unitFp);
    return spelled ? { d, unit: spelled, rule: rule!, spell: true } : null;
  };
  const deferred: Found[] = [];
  for (let progress = true; progress && pending.length; ) {
    progress = false;
    const next: ReviewDecision[] = [];
    for (const d of pending) {
      const f = take(d);
      if (f === "skip") continue;
      if (f == null) {
        next.push(d);
        continue;
      }
      progress = true;
      apply(f, false);
    }
    pending = next;
  }
  result.notFound.push(...pending.map((d) => d.key));
  // A decision that did not fit is judged again on the unit as all the other edits left it.
  for (const f of deferred) apply(f, true);
  function apply({ d, unit, rule, spell }: Found, last: boolean): void {
    const current = spell ? applyKbbiSpelling(replacements.get(unit) ?? unit.text) : (replacements.get(unit) ?? unit.text);
    const v = validateAnomaly(d, { key: d.key, rule: rule!, unitText: current, excerpt: d.excerpt ?? "", source: d.source });
    // Phase 3: another decision on this unit (a sibling finding, the approved group) already gave this text.
    if (!v.ok && !current.includes(d.excerpt ?? "") && alreadyGiven(unit.text, current, d.excerpt ?? "", d.text ?? "")) {
      result.redundant.push(d.key);
      return;
    }
    if (!v.ok && !last) {
      deferred.push({ d, unit, rule, spell });
      return;
    }
    if (!v.ok && obsolete.has(d.key)) {
      result.superseded.push(d.key);
      return;
    }
    if (!v.ok) {
      if ((d.attempt ?? 1) < 2) result.problems.push({ key: d.key, reason: v.reason, attempt: d.attempt ?? 1 });
      return;
    }
    replacements.set(unit, v.text!);
    result.applied.push(d.key);
  }
  if (!replacements.size) return result;
  void blocks;
  const out = [...lines];
  for (const [u, text] of [...replacements.entries()].sort((a, b) => b[0].start - a[0].start)) {
    const span = out.slice(u.start, u.end + 1);
    let newLines: string[];
    if (u.headingPrefix) newLines = [`${u.headingPrefix}${text.trim()}${u.trailing ?? ""}`];
    else {
      const tl = text.split("\n");
      // Keep our hard breaks (`  `) line by line; when the edit changed the number of lines (native split), only
      // the unit's closing break moves, to its new last line
      const keep = (l: string, orig: string | undefined) => (/ {2}$/.test(orig ?? "") && !/ {2}$/.test(l) && l.trim() ? `${l}  ` : l);
      newLines =
        tl.length === span.length
          ? tl.map((l, i) => keep(l, span[i]))
          : tl.map((l, i) => (i === tl.length - 1 && (i === 0 || !tl[i - 1]!.trim()) ? keep(l, span[span.length - 1]) : l));
    }
    out.splice(u.start, u.end - u.start + 1, ...newLines);
  }
  result.markdown = out.join("\n");
  return result;
}

/**
 * The words of `text` are already in `unit`, in that order: the same fix was given by another decision,
 * maybe with the bold or a mark placed differently. Bold marks, punctuation and spacing are ignored.
 */
function containsText(unit: string, text: string): boolean {
  const n = (x: string): string =>
    x
      .replace(/\*\*/g, "")
      .replace(/[^\p{L}\p{N}\s-]/gu, " ")
      .replace(/\s+/g, " ")
      .trim();
  return n(text) !== "" && ` ${n(unit)} `.includes(` ${n(text)} `);
}

/**
 * Code review: the fix counts as already given only where the excerpt was. The text is looked for with up to 3
 * words of the original unit on each side of the excerpt. When the excerpt is not in the original unit either,
 * only a text of 4 words or more counts, so a short fix («apa pun») found in another sentence does not.
 */
function alreadyGiven(original: string, current: string, excerpt: string, text: string): boolean {
  const at = excerpt ? original.indexOf(excerpt) : -1;
  // A marks-only edit (same words as the excerpt: bold or a period moved) is anchored by the excerpt's own words.
  const plainWords = (x: string) => (x.toLowerCase().match(WORD_RE) ?? []).join(" ");
  // Marks are compared too (rev-4: ignoring them took any bold fix as done); only a mark inside or outside the
  // closing `**` («.**» / «**.») and spacing are tolerated.
  const withMarks = (x: string) => x.replace(/\s+/g, " ").replace(/([.!?,;:]+)\*\*/g, "**$1").trim();
  if (plainWords(text) !== "" && plainWords(text) === plainWords(excerpt)) return withMarks(current).includes(withMarks(text));
  if (at < 0) return text.trim().split(/\s+/).length >= 4 && containsText(current, text);
  const before = original.slice(0, at).trim().split(/\s+/).filter(Boolean).slice(-3).join(" ");
  const after = original.slice(at + excerpt.length).trim().split(/\s+/).filter(Boolean).slice(0, 3).join(" ");
  return containsText(current, `${before} ${text} ${after}`) || (text.trim().split(/\s+/).length >= 4 && containsText(current, text) && containsText(current, `${before} ${text}`));
}

/**
 * Correction 1, item 4: anomaly edits of one part that are already in the
 * output. An edit counts as applied only in its own unit: undoing the edits
 * present in a unit of that block must give back the unit the key names.
 */
export function appliedAnomalyEditKeys(
  input: { story: number; part: "story" | "community" | "shared"; markdown: string; name?: string },
  decisions: ReviewDecision[],
): string[] {
  const prefix = `anomaly|${input.story}|`;
  const edits = decisions.filter((d) => d.key.startsWith(prefix) && d.decision === "edit" && d.text != null && d.excerpt != null);
  const out: string[] = [];
  const byUnit = new Map<string, ReviewDecision[]>();
  for (const d of edits) {
    const [, , blockKey, , unitFp] = d.key.split("|");
    if (input.part === "shared" && !blockKey!.startsWith(`shared:${input.name}#`)) continue;
    const k = `${blockKey}|${unitFp}`;
    (byUnit.get(k) ?? byUnit.set(k, []).get(k)!).push(d);
  }
  const blocks = partBlocks(input.part, input.markdown);
  for (const [k, ds] of byUnit) {
    const [blockKey, unitFp] = k.split("|") as [string, string];
    const bk = input.part === "shared" ? blockKey.replace(/^shared:[^#]*#/, "") : blockKey;
    const block = blocks.find((b) => b.key === bk);
    if (!block) continue;
    for (const u of block.units) {
      let t = u.text;
      const present = ds.filter((d) => t.includes(d.text!));
      if (!present.length) continue;
      for (const d of present) t = t.split(d.text!).join(d.excerpt!);
      if (fingerprint(t) === unitFp) {
        out.push(...present.map((d) => d.key));
        break;
      }
    }
  }
  return out.sort();
}

/**
 * A group's list after a rerun of review:id: once Abel approved it and convert
 * applied it, the fixed units are no longer detected, so they would drop out
 * and the next conversion would undo them. Keep the previous items that are
 * applied in the output (previous order), add the new ones, drop the gone ones.
 */
export function keepAppliedGroupItems<T extends GroupItem>(previous: T[], current: T[], appliedKeys: Set<string>): T[] {
  const now = new Map(current.map((c) => [c.key, c]));
  const out: T[] = [];
  for (const p of previous) {
    if (now.has(p.key)) {
      out.push(now.get(p.key)!);
      now.delete(p.key);
    } else if (appliedKeys.has(p.key)) out.push(p);
  }
  return [...out, ...now.values()];
}
