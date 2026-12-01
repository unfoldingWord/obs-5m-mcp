/**
 * T-086: anomaly detector of the hybrid review (plan-hibrido-2026-11-26,
 * «Detector de anomalías», plus the rules added after the calibration of
 * stories 12, 33 and 37). It looks for errors present in both versions or made
 * by the converter, in our final output. Each finding is a card for the AI.
 *
 * Every rule is mechanical and conservative: it reports, it never changes text.
 * Script/test-only: not imported by the Worker.
 */
import { normalizeForCompare, segment, type Block, type Unit } from "./bahtrakuMerge.js";
import { isReduplication, leadingTerm, repeatBold } from "./reviewClassify.js";
import { anomalyKey, blockTypeOf } from "./reviewKeys.js";

/* ------------------------------------------------------------------ */
/* Types                                                               */
/* ------------------------------------------------------------------ */

export interface DetectPart {
  /** 0 for the shared transclusions. */
  story: number;
  part: "story" | "community" | "shared";
  /** Shared transclusion file name (part `shared`). */
  name?: string;
  markdown: string;
  /** English of the same part (raw en_obs-tf markdown; headings are mapped here). */
  english: string | null;
}

export interface Corpus {
  /** Lower-case word → count in our output. */
  idCounts: Map<string, number>;
  /** English words (lower case, ≥ 4 letters, ≥ 3 times in en_obs-tf). */
  enVocab: Set<string>;
  /** Words seen ≥ FREQUENT times in our output. */
  frequent: Set<string>;
  /** One-deletion variant → frequent words. */
  delIndex: Map<string, string[]>;
}

export interface DetectContext {
  corpus?: Corpus;
  /** Paragraph texts of this story's Word file. */
  wordParagraphs?: string[];
  /** Normalized words of all output text of the story (story, its study, shared files); for missing Word sentences. */
  outputWords?: string;
}

export interface Anomaly {
  key: string;
  rule: AnomalyRule;
  story: number;
  part: DetectPart["part"];
  block: string;
  blockType: string;
  /** Unit text (as the merge segments it; headings without `#`). */
  unitText: string;
  /** Exact substring of `unitText` the finding is about; an `edit` replaces it. */
  excerpt: string;
  detail: string;
  /** Word sentence (missing-sentence rule) or Word text around the mark. */
  source?: string;
  /** English of the same unit, when it aligns. */
  english?: string;
}

export const ANOMALY_RULES = {
  "trans-no-leading-bold": "Translation question that does not start with a bold term.",
  "trans-repeat-not-bold": "The term is repeated in the «Bagaimana…» question without bold (English bolds it).",
  "trans-question-no-bold": "The «Bagaimana…» question has no bold and does not repeat the term.",
  "trans-term-glued": "The repetition in the question is a proper prefix of the bold term: the term is glued to its explanation.",
  "trans-term-cut": "The bold term is a proper prefix of the repetition and the explanation goes on with it: the bold is cut short.",
  "trans-term-too-long": "Bold term longer than any English term.",
  "trans-term-close-minority": "The term closes (period or none) unlike the rest of the story.",
  "trans-explanation-lowercase": "The explanation after the term starts in lower case.",
  "trans-question-bold-period": "A bold inside the question ends in a period and the question goes on.",
  "trans-repeat-bold-mismatch": "The bold repetition in the question covers more or fewer words than the bold term.",
  "asterisks-unbalanced": "Unbalanced `*`/`**` or `**.***`.",
  "quotes-unbalanced": "Unbalanced quotes, a closing quote that opens, or a straight quote among curly ones.",
  "double-space": "Two spaces inside a line.",
  "heading-hyphen-space": "Heading with a hyphen followed by a space («Pertanyaan- Pertanyaan», «Guru- Meninggalkan»).",
  "punct-before-letter": "A mark glued to the next letter (`?d`).",
  "escaped-list-number": "Escaped list number (`1\\.`).",
  "hyphen-near-reduplication": "Hyphen between two almost equal sides (`Detai-detail`).",
  "spelling-near-frequent": "Word seen once, one letter away from a frequent word of the corpus.",
  "repeated-word": "The same word twice in a row.",
  "nya-without-hyphen": "`-Nya` glued to the word without a hyphen.",
  "nonstandard-spelling": "`disini`, `disana`, `disitu`, `apapun`.",
  "anda-lowercase": "«anda» in lower case.",
  "english-residual": "English word left in the text.",
  "quote-lines-vs-english": "Number of `>` lines differs from English (examples joined or split).",
  "hyphen-where-english-dash": "Hyphen between different words (or a spaced hyphen) where English has a dash.",
  "final-punct-vs-english": "Paragraph without a final mark where English has one.",
  "ref-punct": "Discourse reference `(NN-NN)` without the period English has before it, or with an extra period after it.",
  "bibleref-period": "Bible reference closing a line with a period English does not have.",
  "punct-vs-word": "`.`, `!` or `?` lost or added against the Word.",
  "word-sentence-missing": "A Word sentence is missing from the output (its paragraph is otherwise there).",
  "qa-glued": "Observation question and answer glued in one line.",
  "frame-empty-or-repeated": "Story frame empty or equal to the previous one.",
  "duplicate-paragraph": "The same paragraph twice in the part.",
} as const;

export type AnomalyRule = keyof typeof ANOMALY_RULES;

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

const EN_HEADINGS: Array<[RegExp, string]> = [
  [/^##\s+Introduction\b/, "## Pengantar"],
  [/^###\s+Key Idea\b/, "### Pokok Pikiran Utama"],
  [/^###\s+Creedal Verse\b/, "### Ayat Pengakuan Iman"],
  [/^###\s+Metanarrative Summary\b/, "### Rangkuman Metanarasi"],
  [/^###\s+Open Bible Story\s*:/, "### Cerita Alkitab:"],
  [/^##\s+Community Study\b/, "## Studi Komunitas"],
  [/^##\s+Biblical Interpretation\b/, "## Penafsiran Alkitab"],
  [/^###\s+Observation Questions\b/, "### Pertanyaan Observasi"],
  [/^###\s+Translation Questions\b/, "### Pertanyaan Penerjemahan"],
  [/^##\s+Theological Dialogue\b/, "## Dialog Teologis"],
  [/^###\s+Discourse Questions\b/, "### Pertanyaan Diskursus"],
  [/^###\s+Theological Questions\b/, "### Pertanyaan Teologis"],
  [/^##\s+Personal Reflection\b/, "## Refleksi Pribadi"],
  [/^###\s+Journal Reflection\b/, "### Refleksi Jurnal"],
];

/** English role headings → the Indonesian ones the merge segmenter knows (rest of the line kept). */
export function englishToIdHeadings(md: string): string {
  return md
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => {
      for (const [re, id] of EN_HEADINGS) {
        const m = re.exec(line);
        if (m) return id + line.slice(m[0].length);
      }
      if (/^[*_]\s*A Bible story from\s*:/i.test(line.trim())) {
        return line.replace(/A Bible story from/i, "Sebuah Cerita Alkitab dari");
      }
      return line;
    })
    .join("\n");
}

const WORD_RE = /[\p{L}\p{N}]+/gu;

function words(s: string): string[] {
  return (s.toLowerCase().match(WORD_RE) ?? []) as string[];
}

/** Rule-2 word fixes of T-084: the Word spelling → the output spelling. */
const WORD_FIXES: Record<string, string> = {
  kebuallah: "kebutuhan",
  diskurus: "diskursus",
  mengambara: "mengembara",
  // Abel, 1 dic: the KBBI spelling of the output (src/content/spelling.ts); «apa pun» is handled by joinSplits
  mujizat: "mukjizat",
};

/**
 * Phase 4: the spelling fixes of the review split words the Word writes joined («umatNya» → «umat-Nya»,
 * «apapun» → «apa pun», «disana» → «di sana»). Joined again on both sides, a fixed sentence still matches
 * its Word sentence.
 */
const DI_PLACES = new Set(["sini", "sana", "situ", "atas", "mana"]);
function joinSplits(ws: string[]): string[] {
  const out: string[] = [];
  for (const w of ws) {
    const prev = out[out.length - 1];
    if (prev != null && (w === "nya" || (prev === "apa" && w === "pun") || (prev === "di" && DI_PLACES.has(w)))) {
      out[out.length - 1] = prev + w;
    } else out.push(w);
  }
  return out;
}

function fixWords(ws: string[]): string[] {
  return ws.map((w) => WORD_FIXES[w] ?? w);
}

export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length]!;
}

/** Regex that finds a word sequence in raw text (any marks or markup between words). */
function wordsRegex(ws: string[], flags = "iu"): RegExp {
  const esc = ws.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(`(?<![\\p{L}\\p{N}])${esc.join("[^\\p{L}\\p{N}]+")}(?![\\p{L}\\p{N}])`, flags);
}

/** The sentence of `text` around [start, end) (a raw substring), at most ~300 chars. */
export function sentenceAround(text: string, start: number, end: number): string {
  let s = start;
  while (s > 0) {
    const c = text[s - 1]!;
    if (c === "\n") break;
    if (/\s/.test(c) && s >= 2 && /[.?!]/.test(text[s - 2]!.replace(/[*”"’)]/, "."))) break;
    s--;
  }
  let e = end;
  while (e < text.length && text[e] !== "\n") {
    const c = text[e]!;
    e++;
    if (/[.?!]/.test(c) && (e >= text.length || /\s/.test(text[e]!))) break;
  }
  while (e < text.length && /[*”"’)]/.test(text[e]!)) e++;
  while (s < start && /\s/.test(text[s]!)) s++;
  if (e - s > 300) {
    s = Math.max(s, start - 120);
    e = Math.min(e, end + 120);
  }
  return text.slice(s, e).replace(/\s+$/, "");
}

const FREQUENT = 20;

export function buildCorpus(idTexts: string[], enTexts: string[] = []): Corpus {
  const idCounts = new Map<string, number>();
  for (const t of idTexts) for (const w of words(t)) idCounts.set(w, (idCounts.get(w) ?? 0) + 1);
  const enCounts = new Map<string, number>();
  for (const t of enTexts) for (const w of words(t)) enCounts.set(w, (enCounts.get(w) ?? 0) + 1);
  const enVocab = new Set([...enCounts].filter(([w, n]) => n >= 3 && w.length >= 4 && /^\p{L}+$/u.test(w)).map(([w]) => w));
  const frequent = new Set([...idCounts].filter(([w, n]) => n >= FREQUENT && /^\p{L}+$/u.test(w)).map(([w]) => w));
  const delIndex = new Map<string, string[]>();
  for (const f of frequent) {
    for (let i = 0; i < f.length; i++) {
      const k = f.slice(0, i) + f.slice(i + 1);
      const arr = delIndex.get(k) ?? [];
      arr.push(f);
      delIndex.set(k, arr);
    }
  }
  return { idCounts, enVocab, frequent, delIndex };
}

/**
 * Frequent words one inserted or deleted letter away from `w` (`seperrti`, `meletakan`). Substitutions are
 * left out: they mostly hit other real words (`patuh`/`jatuh`, `membebankan`/`membebaskan`).
 */
function frequentNeighbors(w: string, c: Corpus): string[] {
  const out = new Set<string>();
  for (let i = 0; i < w.length; i++) {
    const del = w.slice(0, i) + w.slice(i + 1);
    if (c.frequent.has(del)) out.add(del); // w has one extra letter
  }
  for (const f of c.delIndex.get(w) ?? []) out.add(f); // w lacks one letter
  out.delete(w);
  return [...out];
}

/** An English word seen more often than this in our text is taken as Indonesian usage. */
const ENGLISH_MAX_COUNT = 10;

/** English words that are also Indonesian (loans or shared spellings): never «residual». */
const SHARED_WORDS = new Set([
  "data", "dialog", "film", "video", "radio", "media", "status", "total", "normal", "final", "formal", "sosial",
  "global", "lokal", "moral", "metode", "model", "fakta", "pola", "mana", "main", "bank", "jaja", "lima",
  "spiritual", "individual", "superior", "manna", "personal", "natural", "material", "visual", "aktual",
]);

const TERM_CONNECTORS = new Set([
  "yang", "berarti", "sebagai", "apakah", "untuk", "agar", "dengan", "supaya", "adalah", "bahwa", "artinya",
  "menjadi", "dalam", "yaitu", "sehingga", "dan", "atau", "kepada", "di", "ke", "dari",
]);

const QUESTION_VERB =
  /\b(?:mengungkapkan|menjelaskan|mengekspresikan|menyatakan|menerjemahkan|mengatakan|menggambarkan|menyampaikan)\b(?:\s+(?:bahwa|kalimat|frasa|kata|ungkapan))?/i;

/**
 * Longest English term in en_obs-tf translation questions is about 25 words. Without the English
 * term of the same question, a longer term is reported; with it, a term over 1.6× + 3 its length.
 */
export const MAX_TERM_WORDS = 25;

/* ------------------------------------------------------------------ */
/* Detector                                                            */
/* ------------------------------------------------------------------ */

interface UnitCtx {
  block: Block;
  unit: Unit;
  index: number;
  heading: boolean;
  en: Unit | null;
  enBlock: Block | null;
}

function partBlocks(part: DetectPart["part"], md: string): Block[] {
  const blocks = segment(md).blocks;
  if (part === "community") return blocks.filter((b) => b.key === "cs" || b.key.startsWith("cs:"));
  if (part === "story") return blocks.filter((b) => b.key !== "cs" && !b.key.startsWith("cs:"));
  return blocks;
}

function termClass(text: string): "period" | "none" | "other" | null {
  const t = leadingTerm(text);
  if (!t) return null;
  const inner = t.inner.trimEnd();
  if (inner.endsWith(".") || /^\./.test(t.after)) return "period";
  if (/[?!:]$/.test(inner) || /^[:?!]/.test(t.after)) return "other";
  return "none";
}

function finalMark(text: string): string {
  const t = text.replace(/<!--[\s\S]*?-->/g, "").replace(/[\s*_"'”’»]+$/u, "");
  const c = t[t.length - 1] ?? "";
  if (/[.?!]/.test(c)) return c;
  if (/[\p{L}\p{N}]/u.test(c)) return "none";
  return "other";
}

const MARKS = (gap: string) => gap.replace(/\.{3}|…/g, "…").replace(/[^.?!…]/g, "");

interface Tok {
  w: string;
  start: number;
  end: number;
  gap: string;
}

function tokenize(text: string): Tok[] {
  const toks: Tok[] = [];
  for (const m of text.matchAll(WORD_RE)) toks.push({ w: m[0].toLowerCase(), start: m.index!, end: m.index! + m[0].length, gap: "" });
  for (let i = 0; i < toks.length; i++) toks[i]!.gap = text.slice(toks[i]!.end, i + 1 < toks.length ? toks[i + 1]!.start : text.length);
  return toks;
}

interface WordIndex {
  toks: Array<{ w: string; gap: string; paraEnd: boolean }>;
  byTrigram: Map<string, number[]>;
  paragraphs: string[];
  /** Token index → paragraph index. */
  para: number[];
}

function buildWordIndex(paragraphs: string[]): WordIndex {
  const toks: WordIndex["toks"] = [];
  const para: number[] = [];
  paragraphs.forEach((p, pi) => {
    const t = tokenize(p);
    t.forEach((x, i) => {
      toks.push({ w: WORD_FIXES[x.w] ?? x.w, gap: x.gap, paraEnd: i === t.length - 1 });
      para.push(pi);
    });
  });
  const byTrigram = new Map<string, number[]>();
  for (let i = 0; i + 2 < toks.length; i++) {
    const k = `${toks[i]!.w} ${toks[i + 1]!.w} ${toks[i + 2]!.w}`;
    const arr = byTrigram.get(k) ?? [];
    arr.push(i);
    byTrigram.set(k, arr);
  }
  return { toks, byTrigram, paragraphs, para };
}

function findInWord(idx: WordIndex, ws: string[]): number {
  if (ws.length < 3) return -1;
  for (const p of idx.byTrigram.get(`${ws[0]} ${ws[1]} ${ws[2]}`) ?? []) {
    let ok = true;
    for (let k = 3; k < ws.length; k++) {
      if (idx.toks[p + k]?.w !== ws[k]) {
        ok = false;
        break;
      }
    }
    if (ok) return p;
  }
  return -1;
}

function splitSentences(p: string): string[] {
  return p
    .split(/(?<=[.?!][”"’)]?)\s+(?=[\p{Lu}“"(])/u)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function detectAnomalies(part: DetectPart, ctx: DetectContext = {}): Anomaly[] {
  const out: Anomaly[] = [];
  const seen = new Set<string>();
  const blocks = partBlocks(part.part, part.markdown);
  const enBlocks = new Map<string, Block>();
  if (part.english) {
    for (const b of partBlocks(part.part, englishToIdHeadings(part.english))) if (!enBlocks.has(b.key)) enBlocks.set(b.key, b);
  }
  const blockKeyOf = (b: Block) => (part.part === "shared" ? `shared:${part.name ?? "?"}#${b.key}` : b.key);

  const add = (u: UnitCtx, rule: AnomalyRule, excerpt: string, detail: string, extra: Partial<Anomaly> = {}) => {
    if (!excerpt || !u.unit.text.includes(excerpt)) excerpt = u.unit.text;
    const block = blockKeyOf(u.block);
    const key = anomalyKey(part.story, block, rule, u.unit.text, excerpt);
    if (seen.has(key)) return;
    seen.add(key);
    out.push({
      key,
      rule,
      story: part.story,
      part: part.part,
      block,
      blockType: blockTypeOf(block),
      unitText: u.unit.text,
      excerpt,
      detail,
      ...(u.en ? { english: u.en.text } : {}),
      ...extra,
    });
  };

  const units: UnitCtx[] = [];
  for (const b of blocks) {
    const enB = enBlocks.get(b.key) ?? null;
    const aligned = enB && enB.units.length === b.units.length;
    b.units.forEach((u, i) => {
      units.push({
        block: b,
        unit: u,
        index: i,
        heading: Boolean(u.headingPrefix),
        en: aligned ? enB.units[i]! : enB && i === 0 && u.headingPrefix && enB.units[0]?.headingPrefix ? enB.units[0]! : null,
        enBlock: enB,
      });
    });
  }

  /* --- translation questions ---------------------------------------- */
  const transUnits = units.filter((u) => u.block.key.startsWith("trans:") && !u.heading);
  const closes = transUnits.map((u) => termClass(u.unit.text));
  const nPeriod = closes.filter((c) => c === "period").length;
  const nNone = closes.filter((c) => c === "none").length;
  const majority =
    nPeriod + nNone >= 4 ? (nPeriod / (nPeriod + nNone) >= 0.7 ? "period" : nNone / (nPeriod + nNone) >= 0.7 ? "none" : null) : null;

  transUnits.forEach((u, i) => {
    const text = u.unit.text;
    const term = leadingTerm(text);
    if (!term) {
      add(u, "trans-no-leading-bold", sentenceAround(text, 0, 1), "Starts without **term**.");
      return;
    }
    const tw = words(term.inner);
    const termEnd = text.indexOf(term.raw) + term.raw.length;
    const body = text.slice(termEnd);
    // Closing unlike the rest of the story
    const cls = closes[i];
    if (majority && (cls === "period" || cls === "none") && cls !== majority) {
      const enTerm = u.en ? leadingTerm(u.en.text) : null;
      const enHasPeriod = enTerm ? /\.$/.test(enTerm.inner.trim()) : false;
      if (!(cls === "period" && enHasPeriod)) {
        add(u, "trans-term-close-minority", term.raw + (/^\./.test(term.after) ? "." : ""), `Term closes «${cls}»; the story mostly «${majority}».`);
      }
    }
    if (/^[.:]?\s+\p{Ll}/u.test(term.after)) {
      add(u, "trans-explanation-lowercase", sentenceAround(text, termEnd, termEnd + 1), "Explanation starts in lower case.");
    }
    const enTerm = u.en ? leadingTerm(u.en.text) : null;
    const limit = enTerm ? Math.max(Math.ceil(words(enTerm.inner).length * 1.6) + 3, 8) : MAX_TERM_WORDS;
    if (tw.length > limit) {
      add(u, "trans-term-too-long", term.raw, `Term of ${tw.length} words${enTerm ? `; English ${words(enTerm.inner).length}` : ""}.`);
    }
    const qm = questionStart(body);
    if (!qm) return;
    const qStart = termEnd + qm.index;
    const qText = text.slice(qStart);
    const status = repeatBold(text);
    const qBolds = [...qText.matchAll(/\*\*([^*]+)\*\*/g)];
    const qExcerpt = sentenceAround(text, qStart, qStart + 1);
    if (status === "plain") {
      const m = wordsRegex(tw).exec(qText);
      add(u, "trans-repeat-not-bold", m ? text.slice(qStart, qStart + m.index + m[0].length) : qExcerpt, `«${term.inner.trim()}» repeated without bold.`);
    } else if (status === "absent" && !qBolds.length) {
      add(u, "trans-question-no-bold", qExcerpt, "Question without bold; the term is not repeated.");
    }
    for (const bm of qBolds) {
      if (/\.\s*$/.test(bm[1]!) && /^\s+\p{Lu}[^?]*\?/u.test(qText.slice(bm.index! + bm[0].length))) {
        add(u, "trans-question-bold-period", qExcerpt, "Bold ending in a period inside the question, text goes on.");
      }
    }
    // Phase 4: the bold repetition runs past the term or stops short of it (same words, other end)
    if (qBolds.length) {
      const rw = words(qBolds[0]![1]!);
      const prefix = (x: string[], y: string[]): boolean => x.length < y.length && x.every((w, k) => w === y[k]);
      if (prefix(tw, rw) || prefix(rw, tw)) {
        add(u, "trans-repeat-bold-mismatch", qExcerpt, `Bold repetition «${qBolds[0]![1]!.trim()}» ≠ term «${term.inner.trim()}».`);
      }
    }
    // Term vs repetition (word sequences)
    const vm = QUESTION_VERB.exec(qText);
    const pw = words(qText.slice(vm ? vm.index + vm[0].length : qm[0].length));
    if (tw.length < 1 || pw.length < 1) return;
    let best = 0;
    let at = 0;
    for (let p = 0; p < Math.min(4, pw.length); p++) {
      let c = 0;
      while (c < tw.length && p + c < pw.length && tw[c] === pw[p + c]) c++;
      if (c > best) {
        best = c;
        at = p;
      }
    }
    if (best === tw.length) {
      const next = words(term.after).slice(0, 2);
      const cont = pw.slice(at + best, at + best + 2);
      // Correction 1, item 8: one capitalized word is enough (13-11 `**pengganti** Allah Bangsa itu…`)
      const firstAfter = /^[.:]?\s*(\p{L}+)/u.exec(term.after)?.[1] ?? "";
      const oneCapital = next.length >= 1 && cont.length >= 1 && next[0] === cont[0] && /^\p{Lu}/u.test(firstAfter);
      const two = next.length === 2 && cont.length === 2 && next[0] === cont[0] && next[1] === cont[1];
      if ((two || oneCapital) && !TERM_CONNECTORS.has(cont[0]!)) {
        add(u, "trans-term-cut", sentenceAround(text, 0, termEnd), "The explanation continues the bold term as the question repeats it.");
      }
    } else if (best >= 2 && best < tw.length) {
      // Glued: the term runs on past the repeated words, and is longer than the English term of the same
      // question by 3+ words (without an aligned English term: 4+ words past the repetition).
      const ew = enTerm ? words(enTerm.inner).length : 0;
      if (enTerm ? tw.length >= ew + 3 : tw.length - best >= 4) {
        add(u, "trans-term-glued", term.raw, `The question repeats only the first ${best} of ${tw.length} words of the term${enTerm ? ` (English term: ${ew})` : ""}.`);
      }
    }
  });

  /* --- marks, typos, English residue (all units) --------------------- */
  const corpus = ctx.corpus;
  for (const u of units) {
    const text = u.unit.text;
    // Asterisks
    for (const rawLine of text.split("\n")) {
      const line = rawLine.replace(/\s+$/, "");
      const l = line.replace(/^\s*(?:>\s*)?(?:[-*+]\s+)/, "");
      const doubles = (l.match(/\*\*/g) ?? []).length;
      const singles = (l.replace(/\*\*/g, "").match(/\*/g) ?? []).length;
      if (l.includes("**.***") || doubles % 2 || singles % 2) {
        add(u, "asterisks-unbalanced", line.trim(), `${doubles} «**» and ${singles} «*».`);
        break;
      }
    }
    // Quotes
    {
      const issues: string[] = [];
      let pos = -1;
      const open = (text.match(/“/g) ?? []).length;
      const close = (text.match(/”/g) ?? []).length;
      if (open !== close) {
        issues.push(`${open} “ vs ${close} ”`);
        pos = text.search(/[“”]/);
      }
      const wrong = /(^|[\s(])”(?=\p{L})/u.exec(text);
      if (wrong) {
        issues.push("” opens a quote");
        pos = wrong.index;
      }
      const straight = (text.match(/"/g) ?? []).length;
      if (straight % 2) issues.push(`${straight} straight "`);
      if (straight && open + close) {
        issues.push('straight " among curly quotes');
        pos = text.indexOf('"');
      }
      const sOpen = (text.match(/(?:^|[\s(“"])['‘](?=\p{L})/gu) ?? []).length;
      const sClose = (text.match(/(?<=[\p{L}\p{N}.,!?;:])['’](?=[\s.,!?;:)”"]|$)/gu) ?? []).length;
      if (sOpen !== sClose) issues.push(`${sOpen} opening vs ${sClose} closing single quotes`);
      if (issues.length) {
        if (pos < 0) pos = Math.max(0, text.search(/['‘’"]/));
        add(u, "quotes-unbalanced", sentenceAround(text, pos, pos + 1), issues.join("; "));
      }
    }
    // Correction 1, item 9: «Pertanyaan- Pertanyaan» in a heading
    if (u.heading) {
      const hm = /\p{L}-\s+\p{L}/u.exec(text);
      if (hm) add(u, "heading-hyphen-space", text, `«${hm[0]}»`);
    }
    // Double space inside a line
    for (const m of text.matchAll(/\S( {2,})(?=\S)/g)) {
      add(u, "double-space", sentenceAround(text, m.index!, m.index! + 2), "Two spaces inside a line.");
      break;
    }
    // Mark glued to a letter
    for (const m of text.matchAll(/[?!;,](?=\p{L})|(?<=\p{Ll})\.(?=\p{Lu}\p{Ll})/gu)) {
      if (/https?:|www\./.test(text.slice(Math.max(0, m.index! - 40), m.index!))) continue;
      add(u, "punct-before-letter", sentenceAround(text, m.index!, m.index! + 1), `«${text.slice(m.index!, m.index! + 2)}»`);
    }
    if (/(?:^|\s)\d+\\\./.test(text)) {
      const m = /\d+\\\./.exec(text)!;
      add(u, "escaped-list-number", sentenceAround(text, m.index, m.index + 1), "Escaped list number.");
    }
    // Hyphen between almost equal sides
    for (const m of text.matchAll(/\p{L}+(?:-\p{L}+)+/gu)) {
      const parts = m[0].toLowerCase().split("-");
      while (parts.length > 1 && /^(?:nya|ku|mu|lah|kah|pun)$/.test(parts[parts.length - 1]!)) parts.pop();
      if (parts.length !== 2 || isReduplication(m[0])) continue;
      const [a, b] = parts as [string, string];
      const [s, l] = a.length <= b.length ? [a, b] : [b, a];
      const rest = l.slice(s.length);
      if (s.length >= 3 && l.startsWith(s) && rest.length >= 1 && rest.length <= 2 && !/^(?:i|an|ku|mu|nya|lah|kah)$/.test(rest)) {
        add(u, "hyphen-near-reduplication", sentenceAround(text, m.index!, m.index! + m[0].length), `«${m[0]}»`);
      }
    }
    // Repeated word (across bold/italic)
    {
      const plain = text.replace(/\*+|_+/g, "");
      for (const m of plain.matchAll(/(?<![\p{L}\p{N}])(\p{L}{2,})\s+\1(?![\p{L}\p{N}])/giu)) {
        const re = new RegExp(`(?<![\\p{L}\\p{N}])${m[1]}(?:[\\s*_]+)${m[1]}(?![\\p{L}\\p{N}])`, "giu");
        // `**Taat** Taat berarti…`: a term defined by its own word is not a repetition
        const r = [...text.matchAll(re)].find((x) => !x[0].includes("**"));
        if (!r) continue;
        add(u, "repeated-word", sentenceAround(text, r.index!, r.index! + r[0].length), `«${m[0]}»`);
      }
    }
    for (const m of text.matchAll(/\p{Ll}Nya(?![\p{L}])/gu)) {
      add(u, "nya-without-hyphen", sentenceAround(text, m.index!, m.index! + 4), "«-Nya» without hyphen.");
    }
    for (const m of text.matchAll(/(?<![\p{L}])(disini|disana|disitu|apapun)(?![\p{L}])/giu)) {
      add(u, "nonstandard-spelling", sentenceAround(text, m.index!, m.index! + m[0].length), `«${m[0]}»`);
    }
    for (const m of text.matchAll(/(?<![\p{L}])anda(?![\p{L}])/gu)) {
      add(u, "anda-lowercase", sentenceAround(text, m.index!, m.index! + 4), "«anda» in lower case.");
    }
    if (corpus) {
      for (const m of text.matchAll(/(?<![\p{L}\p{N}])\p{Ll}{4,}(?![\p{L}\p{N}])/gu)) {
        const w = m[0];
        const n = corpus.idCounts.get(w) ?? 0;
        if (corpus.enVocab.has(w) && n <= ENGLISH_MAX_COUNT && !SHARED_WORDS.has(w)) {
          add(u, "english-residual", sentenceAround(text, m.index!, m.index! + w.length), `«${w}» is English (${n}× in our text).`);
        } else if (w.length >= 5 && n <= 1) {
          const near = frequentNeighbors(w, corpus).filter(
            (f) => !(f.startsWith(w) || w.startsWith(f) || f.endsWith(w) || w.endsWith(f)),
          );
          if (near.length) {
            add(u, "spelling-near-frequent", sentenceAround(text, m.index!, m.index! + w.length), `«${w}» (1×) vs «${near.join("», «")}».`);
          }
        }
      }
    }
  }

  /* --- against the English skeleton ---------------------------------- */
  const quoteLines = (b: Block) =>
    b.units.flatMap((x) => x.text.split("\n")).filter((l) => /^>\s*\S/.test(l.trim())).length;
  for (const b of blocks) {
    const enB = enBlocks.get(b.key);
    if (!enB) continue;
    const o = quoteLines(b);
    const e = quoteLines(enB);
    if (o > 0 && e > 0 && o !== e) {
      const first = units.find((x) => x.block === b && /^>\s*\S/.test(x.unit.text.trim()))!;
      add(first, "quote-lines-vs-english", first.unit.text.split("\n")[0]!.trim(), `${o} «>» lines; English ${e}.`);
    }
  }
  for (const u of units) {
    const text = u.unit.text;
    const enText = u.en?.text ?? null;
    if (enText) {
      const enDash = /—|-{2,}|\s–\s/.test(enText);
      if (enDash) {
        for (const m of text.matchAll(/(\p{L}{2,})-(\p{L}{2,})(?![\p{L}-])/gu)) {
          if (isReduplication(m[0])) continue;
          if (/^(?:nya|ku|mu|lah|kah|pun)$/i.test(m[2]!)) continue;
          if (m[1]!.toLowerCase() === m[2]!.toLowerCase()) continue;
          add(u, "hyphen-where-english-dash", sentenceAround(text, m.index!, m.index! + m[0].length), `«${m[0]}»; English has a dash.`);
        }
        for (const m of text.matchAll(/\p{L}\s+[-–]\s+\p{L}/gu)) {
          add(u, "hyphen-where-english-dash", sentenceAround(text, m.index!, m.index! + m[0].length), "Spaced hyphen; English has «—».");
        }
      }
      if (!u.heading && finalMark(text) === "none" && /[.?!]/.test(finalMark(enText))) {
        const end = text.replace(/\s+$/, "").length;
        add(u, "final-punct-vs-english", sentenceAround(text, end - 1, end), `No final mark; English ends with «${finalMark(enText)}».`);
      }
      if (u.block.key.startsWith("disc:")) {
        for (const m of text.matchAll(/\((\d\d-\d\d)[^)]*\)/g)) {
          const before = text.slice(0, m.index!).replace(/\s+$/, "");
          const after = text.slice(m.index! + m[0].length);
          const em = new RegExp(`\\(${m[1]}[^)]*\\)`).exec(enText);
          if (!em) continue;
          const enBefore = enText.slice(0, em.index).replace(/\s+$/, "");
          const enAfter = enText.slice(em.index + em[0].length);
          if (/[\p{L}\p{N}]$/u.test(before) && /[.?!]$/.test(enBefore)) {
            add(u, "ref-punct", sentenceAround(text, m.index! - 1, m.index! + m[0].length), `No mark before «${m[0]}»; English has «${enBefore.slice(-1)}».`);
          } else if (/[.?!]$/.test(before) && /^\./.test(after) && !(/[.?!]$/.test(enBefore) && /^\./.test(enAfter))) {
            add(u, "ref-punct", sentenceAround(text, m.index!, m.index! + m[0].length + 1), `Period both before and after «${m[0]}»; English does not.`);
          }
        }
      }
    }
    const enScope = enText ?? (u.enBlock ? u.enBlock.units.map((x) => x.text).join("\n") : null);
    if (enScope) {
      for (const line of text.split("\n")) {
        const m = /(\d+:\d+(?:[-–]\d+)?)\.\s*$/.exec(line.replace(/[*_]+\s*$/, ""));
        if (!m) continue;
        const ref = m[1]!.replace("–", "-");
        const re = new RegExp(`${ref.replace(/[-]/g, "[-–]")}(?!\\.)(?!\\d)`);
        if (re.test(enScope) && !new RegExp(`${ref.replace(/[-]/g, "[-–]")}\\.`).test(enScope)) {
          add(u, "bibleref-period", line.trim(), `«${m[0].trim()}»: English has no period after the reference.`);
        }
      }
    }
  }

  /* --- against the Word ---------------------------------------------- */
  if (ctx.wordParagraphs?.length) {
    const idx = buildWordIndex(ctx.wordParagraphs);
    for (const u of units) {
      if (u.heading) continue;
      const text = u.unit.text;
      const toks = tokenize(text).map((t) => ({ ...t, w: WORD_FIXES[t.w] ?? t.w }));
      if (toks.length < 3) continue;
      // Whole unit first, else sentence by sentence
      const spans: Array<[number, number]> = [];
      let p0 = findInWord(idx, toks.map((t) => t.w));
      if (p0 >= 0) spans.push([0, toks.length - 1]);
      else {
        let s = 0;
        for (let i = 0; i < toks.length; i++) {
          if (/[.?!]/.test(toks[i]!.gap) || i === toks.length - 1) {
            if (i - s + 1 >= 4) spans.push([s, i]);
            s = i + 1;
          }
        }
      }
      const term = leadingTerm(text);
      const termEnd = term ? text.indexOf(term.raw) + term.raw.length : -1;
      for (const [a, z] of spans) {
        const p = spans.length === 1 && a === 0 && z === toks.length - 1 && p0 >= 0 ? p0 : findInWord(idx, toks.slice(a, z + 1).map((t) => t.w));
        if (p < 0) continue;
        for (let k = a; k <= z; k++) {
          const wt = idx.toks[p + (k - a)]!;
          if (wt.paraEnd && k < z) break;
          const isLast = k === toks.length - 1;
          if (k === z && !isLast) continue; // gap to the next sentence is compared inside its own span
          const ours = MARKS(toks[k]!.gap);
          const theirs = MARKS(wt.gap);
          if (ours === theirs) continue;
          if (isLast && wt.paraEnd && !theirs) continue;
          // T-084 form `**term.**`: the converter adds the period of the story's term form
          const atTermEnd = termEnd >= 0 && toks[k]!.end <= termEnd && (toks[k + 1]?.start ?? Infinity) >= termEnd;
          // At the end of the bold term only `!`/`?` count: the period there is the story's term form (T-084)
          if (atTermEnd && ours.replace(/\./g, "") === theirs.replace(/\./g, "")) continue;
          const word = text.slice(toks[k]!.start, toks[k]!.end);
          const s = sentenceAround(text, toks[k]!.start, toks[k]!.end);
          const wp = idx.paragraphs[idx.para[p + (k - a)]!]!;
          add(u, "punct-vs-word", s, `After «${word}»: ours «${ours || "∅"}», Word «${theirs || "∅"}».`, {
            source: wp.length > 400 ? undefined : wp,
          });
        }
      }
    }
    // Word sentences missing from the output
    {
      const blob = ` ${joinSplits((ctx.outputWords ?? outputWordsOf([part.markdown])).split(" ")).join(" ")} `;
      const has = (ws: string[]) => blob.includes(` ${joinSplits(ws).join(" ")} `);
      for (const p of ctx.wordParagraphs) {
        const sents = splitSentences(p).map((s) => ({ raw: s, ws: fixWords(words(s)) }));
        const long = sents.filter((s) => s.ws.length >= 4);
        if (long.length < 2) continue;
        const found = long.map((s) => has(s.ws));
        if (!found.some(Boolean)) continue;
        long.forEach((s, i) => {
          if (found[i]) return;
          const nb = [long[i - 1], long[i + 1]].filter((x, j) => x && found[j === 0 ? i - 1 : i + 1]);
          for (const n of nb) {
            const re = wordsRegex(n!.ws);
            for (const u of units) {
              const m = re.exec(u.unit.text);
              if (!m) continue;
              let e = m.index + m[0].length;
              while (e < u.unit.text.length && /[.?!*”"’)]/.test(u.unit.text[e]!)) e++;
              const counts = u.en ? ` English unit: ${sentenceCount(u.en.text)} sentences; ours: ${sentenceCount(u.unit.text)}.` : "";
              add(u, "word-sentence-missing", u.unit.text.slice(m.index, e), `Word sentence missing ${n === long[i - 1] ? "after" : "before"} this one.${counts}`, {
                source: s.raw,
              });
              return;
            }
          }
        });
      }
    }
  }

  /* --- structure (plan) ---------------------------------------------- */
  for (const u of units) {
    if (u.heading || !/^obs:\d/.test(u.block.key)) continue;
    for (const line of u.unit.text.split("\n")) {
      const l = line.trim();
      if (/\?\s+\S+\s+\S+/.test(l) || /[.!]\s+[^.!?]{3,}\?$/.test(l)) {
        add(u, "qa-glued", l, "Question and answer in one line.");
        break;
      }
    }
  }
  let prevFrame: string | null = null;
  for (const b of blocks) {
    if (!b.key.startsWith("frame:")) continue;
    const body = b.units.filter((x) => !x.headingPrefix);
    const norm = normalizeForCompare(body.map((x) => x.text).join("\n"));
    const head = units.find((x) => x.block === b)!;
    if (!norm) add(head, "frame-empty-or-repeated", head.unit.text, "Empty frame.");
    else if (norm === prevFrame) {
      const first = units.find((x) => x.block === b && !x.heading)!;
      add(first, "frame-empty-or-repeated", first.unit.text.split("\n")[0]!.trim(), "Same text as the previous frame.");
    }
    prevFrame = norm || prevFrame;
  }
  const seenPara = new Map<string, string>();
  for (const u of units) {
    if (u.heading) continue;
    const n = normalizeForCompare(u.unit.text).toLowerCase();
    if (n.split(" ").length < 8) continue;
    const prev = seenPara.get(n);
    if (prev) add(u, "duplicate-paragraph", u.unit.text.split("\n")[0]!.trim(), `Also in ${prev}.`);
    else seenPara.set(n, blockKeyOf(u.block));
  }
  return out;
}

/** Normalized words of texts (for `outputWords`). */
export function outputWordsOf(texts: string[]): string {
  // Correction 1, item 6: the T-084 spelling fixes on this side too
  return texts.map((t) => fixWords(words(normalizeForCompare(t))).join(" ")).join(" ");
}

/** Sentences of a unit after its leading bold term. */
function sentenceCount(text: string): number {
  const t = leadingTerm(text);
  const body = t ? text.slice(text.indexOf(t.raw) + t.raw.length) : text;
  return splitSentences(body.replace(/\*\*/g, "").replace(/^[.:]?\s*/, "")).filter((s) => words(s).length).length;
}

export interface SafeRepeat extends Anomaly {
  /** The excerpt with its last repetition of the term in bold. */
  text: string;
}

/**
 * Correction 1, item 10: `trans-repeat-not-bold` findings the code can fix
 * without a person: the only finding of their unit, and the term appears once
 * after «Bagaimana…». The fix bolds that repetition (no word changes).
 */
export function splitRepeatBoldSafe(anomalies: Anomaly[]): { safe: SafeRepeat[]; rest: Anomaly[] } {
  const perUnit = new Map<string, number>();
  const unitKey = (a: Anomaly) => `${a.story}\u0000${a.part}\u0000${a.block}\u0000${a.unitText}`;
  for (const a of anomalies) perUnit.set(unitKey(a), (perUnit.get(unitKey(a)) ?? 0) + 1);
  const safe: SafeRepeat[] = [];
  const rest: Anomaly[] = [];
  for (const a of anomalies) {
    const fix = a.rule === "trans-repeat-not-bold" && perUnit.get(unitKey(a)) === 1 ? safeRepeatFix(a) : null;
    if (fix) safe.push({ ...a, text: fix });
    else rest.push(a);
  }
  return { safe, rest };
}

/**
 * Phase 4: where the «Bagaimana…» question starts. A capital «Bagaimana» first (04-05: «Entah bagaimana,» in the
 * explanation is not the question), then «bagaimana Anda/kita/cara» in lower case, as some questions are written.
 */
function questionStart(s: string): { index: number; 0: string } | null {
  const m = /\bBagaimana\b/.exec(s) ?? /\bbagaimana(?=\s+(?:Anda|anda|kita|cara)\b)/.exec(s);
  return m ? { index: m.index, 0: m[0] } : null;
}

function safeRepeatFix(a: Anomaly): string | null {
  const term = leadingTerm(a.unitText);
  if (!term) return null;
  const tw = words(term.inner);
  if (!tw.length) return null;
  const start = a.unitText.indexOf(term.raw) + term.raw.length;
  const q = questionStart(a.unitText.slice(start));
  if (!q) return null;
  const qText = a.unitText.slice(start + q.index);
  if ([...qText.matchAll(new RegExp(wordsRegex(tw).source, "giu"))].length !== 1) return null;
  const ex = a.excerpt;
  if (a.unitText.split(ex).length !== 2) return null;
  const inEx = [...ex.matchAll(new RegExp(wordsRegex(tw).source, "giu"))];
  const m = inEx[inEx.length - 1];
  if (!m || ex.includes("**")) return null;
  return `${ex.slice(0, m.index!)}**${m[0]}**${ex.slice(m.index! + m[0].length)}`;
}
