/**
 * T-084: merge text improvements from the Indonesian team's repo
 * (https://git.door43.org/bahtraku/id_obs_tf, commit 1992881) into our
 * docx-derived, uW-shaped Indonesian OBS-TF stories.
 *
 * Our version is the base: structure, front matter, heading levels,
 * transclusions, units, images and page breaks stay ours. Their repo only
 * contributes text, headings and term bolds, under the fixed rules of T-084:
 *
 *  1. Same text → ours stays; their term bold is added in a translation
 *     question when our line has no bold (never removes or moves ours).
 *  2. Different text → theirs wins only in the listed cases.
 *  3. Listed places where ours always wins.
 *  Anything else that differs is "unclassified": ours wins and the merge
 *  report lists it with both texts. No other rules are applied here.
 *
 * Alignment: by section role and frame id; inside a block, by position.
 * Script/test-only: not imported by the Worker.
 */

/* ------------------------------------------------------------------ */
/* Types                                                               */
/* ------------------------------------------------------------------ */

export type MergeWinner = "ours" | "theirs";

export interface MergeDiff {
  story: number;
  /** Section role key, e.g. `trans:11-02`, `obs`, `disc:1`, `cs:3`. */
  block: string;
  /** Unit index inside the block (0 = heading when the block has one); -1 = whole block. */
  unit: number;
  rule: string;
  winner: MergeWinner;
  ours: string;
  theirs: string;
}

export interface BoldDecision {
  story: number;
  block: string;
  unit: number;
  term: string;
  action: "added" | "rejected";
  reason?: BoldRejectReason;
}

export type BoldRejectReason =
  | "no-letters"
  | "whole-line"
  | "repeated-label"
  | "term-not-at-start-of-ours";

/**
 * T-086: review decisions applied at the end of the merge. Called once per
 * unclassified difference; returns the replacement for our text (same form as
 * `ours`: headings without `#`) or null to keep ours. The merge report part of
 * the result (diffs, bolds, counts) never changes: only `markdown` does.
 */
export interface MergeReviewHook {
  decide(d: {
    story: number;
    part: "story" | "community";
    block: string;
    unit: number;
    ours: string;
    theirs: string;
  }): string | null;
}

export interface StoryMergeResult {
  story: number;
  /** `story` file or `community` study section. */
  part: "story" | "community";
  markdown: string;
  diffs: MergeDiff[];
  bolds: BoldDecision[];
  /** Their line-start term bold skipped because our line already has a bold. */
  oursAlreadyBold: number;
  boldBefore: number;
  boldAfter: number;
}

/* ------------------------------------------------------------------ */
/* Normalization                                                       */
/* ------------------------------------------------------------------ */

const LIST_PREFIX = /^(?:[-*+]\s+|\d+\\?\.\s+)/;

/** Strip one line's block prefixes: heading marks, quote, list marker/number. */
function stripLinePrefix(line: string): string {
  let t = line.trim();
  t = t.replace(/^#{1,9}\s+/, "");
  t = t.replace(/^>\s?/, "");
  t = t.replace(LIST_PREFIX, "");
  return t;
}

/** `**term**.` / `**term.**` at the very start → `**term**` (closing `.`/`:` dropped). */
function dropLeadingTermPunct(t: string): string {
  return t
    .replace(/^\*\*([^*]*?\p{L}[^*]*?)\s*[.:]\s*\*\*/u, "**$1**")
    .replace(/^\*\*([^*]*?\p{L}[^*]*?)\*\*\s*[.:](?=\s|$)/u, "**$1**");
}

function normalizeLine(line: string): string {
  let t = stripLinePrefix(line);
  t = dropLeadingTermPunct(t);
  t = t.replace(/\*\*/g, "");
  // Italic wrappers (`*…*`, `_…_`) and markdown escapes
  t = t.replace(/(^|\s)[*_]+(?=\S)/g, "$1").replace(/(\S)[*_]+(?=\s|$)/g, "$1");
  t = t.replace(/\\([.\-*_#()[\]|])/g, "$1");
  return t;
}

/**
 * Compare form of a unit: no markdown marks, list numbers, quote marks, HTML
 * comments or `<sup>`/`<u>` tags; spaces joined; the `.`/`:` closing a
 * line-start bold term dropped. Case is kept.
 */
export function normalizeForCompare(text: string): string {
  const noComments = text
    .replace(/\r/g, "")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<\/?(?:sup|u)>/gi, "");
  return noComments
    .split("\n")
    .map(normalizeLine)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Line-start bold term (after list/quote prefix), without its closing `.`/`:`. */
function leadingBoldTerm(text: string): string | null {
  const first = stripLinePrefix(text.replace(/\r/g, "").split("\n")[0] ?? "");
  const m = /^\*\*([^*]+)\*\*/.exec(first);
  if (!m) return null;
  const term = m[1]!.replace(/\s*[.:]\s*$/, "").trim();
  return /\p{L}/u.test(term) ? term : null;
}

/**
 * Same text after normalization. When only one side bolds the line-start
 * term, a `.`/`:` right after that term on the other side is also ignored
 * (`**Term**. text` = `Term. text` = `Term text`).
 */
export function textsEqual(a: string, b: string): boolean {
  const na = normalizeForCompare(a);
  const nb = normalizeForCompare(b);
  if (na === nb) return true;
  for (const [x, nx, ny] of [
    [a, na, nb],
    [b, nb, na],
  ] as const) {
    const term = leadingBoldTerm(x);
    if (!term) continue;
    const L = normalizeForCompare(term).length;
    if (
      ny.slice(0, L) === nx.slice(0, L) &&
      (ny[L] === "." || ny[L] === ":")
    ) {
      const nyCut = (ny.slice(0, L) + ny.slice(L + 1)).replace(/\s+/g, " ").trim();
      if (nyCut === nx) return true;
    }
  }
  return false;
}

/* ------------------------------------------------------------------ */
/* Segmentation                                                        */
/* ------------------------------------------------------------------ */

export interface Unit {
  text: string;
  /** First and last line index (inclusive) in the source lines. */
  start: number;
  end: number;
  /** `#… ` prefix for heading units (with any trailing spaces kept separately). */
  headingPrefix?: string;
  trailing?: string;
}

export interface Block {
  key: string;
  units: Unit[];
}

const ROLE_HEADINGS: Array<{ re: RegExp; key: string; ctx: string }> = [
  { re: /^##\s+Pengantar\b/i, key: "intro", ctx: "intro" },
  // `##` or `###`: theirs uses `##` for some intro headings (story 7)
  { re: /^#{2,3}\s+Pokok\s+Pikiran\s+Utama\b/i, key: "keyIdea", ctx: "intro" },
  { re: /^#{2,3}\s+Ayat\s+Pengakuan\s+Iman\b/i, key: "creedal", ctx: "intro" },
  { re: /^#{2,3}\s+(?:Rangkuman|Ringkasan)\s+Metanarasi\b/i, key: "summary", ctx: "intro" },
  { re: /^#{2,3}\s+(?:Cerita|Kisah)\s+Alkitab(?:\s+Terbuka)?\s*:/i, key: "storyTitle", ctx: "story" },
  { re: /^##\s+Studi\s+Komunitas\b/i, key: "cs", ctx: "cs" },
  { re: /^##\s+(?:Penafsiran|Interpretasi)\s+Alkitab/i, key: "m1", ctx: "m1" },
  { re: /^###\s+Pertanyaan.*(?:Observasi|Pengamatan)/i, key: "obs", ctx: "obs" },
  { re: /^###\s+Pertanyaan.*(?:Penerjemahan|Terjemahan)/i, key: "trans", ctx: "trans" },
  { re: /^##\s+(?:Dialog|Percakapan)\s+Teologis/i, key: "m2", ctx: "m2" },
  { re: /^###\s+Pertanyaan.*Diskur/i, key: "disc", ctx: "disc" },
  { re: /^###\s+Pertanyaan.*Teolog/i, key: "theo", ctx: "theo" },
  { re: /^##\s+Refleksi\s+Pribadi\b/i, key: "m3", ctx: "m3" },
  { re: /^###\s+Refleksi\s+Jurnal\b/i, key: "journal", ctx: "journal" },
];

const BIBLE_LINE =
  /^[*_]\s*(?:Sebuah\s+)?(?:[Cc]erita|Kisah)\s+Alkitab\s+dari\s*:/;

function isIgnorableLine(t: string): boolean {
  const s = t.trim();
  return (
    /^<!--[\s\S]*-->$/.test(s) ||
    /^!\[\[[^\]]+\]\]$/.test(s) ||
    /^!\[[^\]]*\]\([^)]*\)$/.test(s)
  );
}

/** Blocks and units of a markdown file, keyed as in the merge (T-086 reads them too). */
export function segment(md: string): { lines: string[]; blocks: Block[] } {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const blocks: Block[] = [];
  let i = 0;
  if (lines[0]?.trim() === "---") {
    i = 1;
    while (i < lines.length && lines[i]!.trim() !== "---") i++;
    i++;
  }
  let ctx = "pre";
  let cur: Block | null = null;
  let para: { start: number; lines: string[] } | null = null;
  const counters = new Map<string, number>();
  const next = (name: string) => {
    const n = counters.get(name) ?? 0;
    counters.set(name, n + 1);
    return n;
  };
  const startBlock = (key: string) => {
    cur = { key, units: [] };
    blocks.push(cur);
  };
  const addUnit = (u: Unit) => {
    if (!cur) startBlock(`${ctx}:loose${next(`${ctx}:loose`)}`);
    cur!.units.push(u);
  };
  const flush = () => {
    if (!para) return;
    addUnit({
      text: para.lines.map((l) => l.replace(/\s+$/, "")).join("\n"),
      start: para.start,
      end: para.start + para.lines.length - 1,
    });
    para = null;
  };

  for (; i < lines.length; i++) {
    const raw = lines[i]!;
    const t = raw.replace(/\s+$/, "");
    if (!t.trim()) {
      flush();
      continue;
    }
    if (isIgnorableLine(t)) {
      flush();
      continue;
    }
    const h = /^(#{1,9})\s+(.*)$/.exec(t);
    if (h) {
      flush();
      const level = h[1]!.length;
      const text = h[2]!;
      const headingUnit: Unit = {
        text,
        start: i,
        end: i,
        headingPrefix: `${h[1]} `,
        trailing: raw.slice(t.length),
      };
      if (/^\[[^\]]*\]\([^)]*\)\s*$/.test(text)) {
        // Their `### [Title](./sources/x.md)` links: packaging, not text
        ctx = "link";
        cur = null;
        continue;
      }
      const frame = /^(\d{2}-\d{2})$/.exec(text.trim());
      // Frame ids at level 4–9; theirs also uses `###` in translation (story 7)
      if (frame && level >= 3) {
        const id = frame[1]!;
        const prefix =
          ctx === "story" ? "frame" : ctx === "obs" ? "obs" : ctx === "trans" ? "trans" : ctx;
        startBlock(`${prefix}:${id}`);
        cur!.units.push(headingUnit);
        continue;
      }
      const role = ROLE_HEADINGS.find((r) => r.re.test(t));
      if (role) {
        ctx = role.ctx;
        if (role.key === "disc") counters.set("disc", 0);
        if (role.key === "cs") counters.set("cs", 0);
        startBlock(role.key);
        cur!.units.push(headingUnit);
        continue;
      }
      if (ctx === "disc" && level >= 4) {
        startBlock(`disc:${next("disc")}`);
      } else if (ctx === "cs" && level >= 3) {
        startBlock(`cs:${next("cs")}`);
      } else if (level <= 2) {
        ctx = "other";
        startBlock(`other:${next("other")}`);
      } else {
        startBlock(`${ctx}:h${next(`${ctx}:h`)}`);
      }
      cur!.units.push(headingUnit);
      continue;
    }
    if (BIBLE_LINE.test(t.trim())) {
      // Its own line even when glued to the last frame paragraph (theirs, 9)
      flush();
      startBlock("bibleLine");
      cur!.units.push({ text: t, start: i, end: i });
      cur = null;
      continue;
    }
    if (LIST_PREFIX.test(t.trim()) || /^>\s*(?:[-*+]|\d+\\?\.)\s/.test(t.trim())) {
      flush();
      addUnit({ text: t, start: i, end: i });
      continue;
    }
    if (!para) para = { start: i, lines: [] };
    para.lines.push(raw);
  }
  flush();
  return { lines, blocks };
}

/* ------------------------------------------------------------------ */
/* Rules                                                               */
/* ------------------------------------------------------------------ */

const AI_MARK = /Diterjemahkan oleh AI/;

/** Text in 46–48 `<sup>`/`<u>` or `1\.` escapes: never copied (rule 3). */
const NOT_COPIED = /<\/?(?:sup|u)>|^\s*\d+\\\./m;

interface Ctx {
  story: number;
  part: "story" | "community";
  oursDiscCount: number;
  theirsDiscCount: number;
}

/** Rule 3 places (ours always wins), or null. */
function rule3For(c: Ctx, block: string, unit: number, theirs: string): string | null {
  const s = c.story;
  if (block === "frame:04-04" && s === 4) return "3:frame-04-04";
  if (block === "frame:45-04" && s === 45) return "3:frame-45-04";
  if (
    (s === 25 || s === 39) &&
    // The discourse items (and the section body they shift); not the section heading
    ((block === "disc" && unit !== 0) || block.startsWith("disc:")) &&
    c.oursDiscCount !== c.theirsDiscCount
  ) {
    return "3:discourse-headings-25-39";
  }
  if (
    s === 5 &&
    block.startsWith("disc:") &&
    /\b(?:the|and|was|did|God)\b/.test(theirs)
  ) {
    return "3:discourse-paragraph-5";
  }
  if (c.part === "community" && s === 32 && block === "cs" && unit === 0) {
    return "3:study-title-32";
  }
  if (c.part === "community" && (s === 1 || s === 2 || s === 6)) {
    return "3:community-1-2-6";
  }
  if (s === 47 && block === "theo") return "3:theological-47";
  if (s >= 48 && s <= 50 && block.startsWith("obs:")) return "3:observation-48-50";
  return null;
}

function caseKeepReplace(text: string, from: string, to: string): string {
  const cap = (w: string) => w[0]!.toUpperCase() + w.slice(1);
  return text.split(from).join(to).split(cap(from)).join(cap(to));
}

/** Their `**Term**. text` → our `**Term.** text`. */
function toOurTermForm(text: string): string {
  return text.replace(/^\*\*([^*]+?)\*\*([.:])(\s|$)/, (_m, term: string, p: string, sp: string) =>
    // A term that already ends in ? ! or . gets no extra period (review 2)
    /[?!.]$/.test(term.trim()) ? `**${term}**${sp}` : `**${term}${p}**${sp}`,
  );
}

function words(s: string): string[] {
  return normalizeForCompare(s)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter(Boolean);
}

/** Word overlap (Dice) of two units' compare texts. */
function wordDice(a: string, b: string): number {
  const wa = words(a);
  const wb = words(b);
  if (!wa.length && !wb.length) return 1;
  const m = new Map<string, number>();
  for (const w of wa) m.set(w, (m.get(w) ?? 0) + 1);
  let inter = 0;
  for (const w of wb) {
    const c = m.get(w) ?? 0;
    if (c) {
      inter++;
      m.set(w, c - 1);
    }
  }
  return (2 * inter) / (wa.length + wb.length);
}

/**
 * Two units paired by position are trusted only when they look alike (same
 * text, or at least 70 % of their words in common). Otherwise the pairing is
 * a shift and pairing goes by content instead (review 2).
 */
function looksAlike(a: string, b: string): boolean {
  return textsEqual(a, b) || wordDice(a, b) >= 0.7;
}

function allAlike(o: Unit[], t: Unit[]): boolean {
  return o.length === t.length && o.every((u, i) => looksAlike(u.text, t[i]!.text));
}

interface Decision {
  rule: string;
  winner: MergeWinner;
  /** Replacement text (without heading marks) when it differs from ours. */
  text?: string;
  /**
   * Word-level rule 2 applied, but the unit still differs elsewhere: that
   * rest is a separate unclassified difference (ours, after the word fix, wins).
   */
  residualUnclassified?: true;
}

function classify(c: Ctx, block: string, unit: number, ours: string, theirs: string): Decision {
  const r3 = rule3For(c, block, unit, theirs);
  if (r3) return { rule: r3, winner: "ours" };
  if (AI_MARK.test(ours)) return { rule: "3:ai-text", winner: "ours" };
  const s = c.story;
  if (c.part === "story") {
    if ((s === 11 || s === 12) && block.startsWith("trans:") && unit > 0) {
      if (NOT_COPIED.test(theirs)) return { rule: "3:html-or-list-number", winner: "ours" };
      return { rule: "2:translation-11-12", winner: "theirs", text: toOurTermForm(theirs) };
    }
    if ((s === 30 || s === 31 || s === 32) && block === "obs" && unit <= 1) {
      if (/pengamatan/i.test(ours) && /observasi/i.test(theirs) && !NOT_COPIED.test(theirs)) {
        return { rule: "2:observasi-30-32", winner: "theirs", text: theirs };
      }
    }
    if ((s === 32 || s === 33 || s === 39) && block === "summary" && unit === 0) {
      if (/^Rangkuman Metanarasi\s*$/.test(theirs.trim())) {
        return { rule: "2:summary-heading-32-33-39", winner: "theirs", text: theirs.trim() };
      }
    }
  }
  // Word-level fixes: only when theirs has the fixed word where ours has the typo
  if ((s === 6 || s === 19) && /[Kk]ebuAllah/.test(ours) && /[Kk]ebutuhan/.test(theirs)) {
    const fixed = caseKeepReplace(ours, "kebuAllah", "kebutuhan");
    return textsEqual(fixed, theirs)
      ? { rule: "2:kebutuhan", winner: "theirs", text: fixed }
      : { rule: "2:kebutuhan", winner: "theirs", text: fixed, residualUnclassified: true };
  }
  if ((s === 7 || (s >= 22 && s <= 29)) && /[Dd]iskurus/.test(ours) && /[Dd]iskursus/.test(theirs)) {
    const fixed = caseKeepReplace(ours, "diskurus", "diskursus");
    return textsEqual(fixed, theirs)
      ? { rule: "2:diskursus", winner: "theirs", text: fixed }
      : { rule: "2:diskursus", winner: "theirs", text: fixed, residualUnclassified: true };
  }
  // Review 1, item 6: typo in story 14 (subtitle and story heading)
  if (s === 14 && /Mengambara/.test(ours) && /Mengembara/.test(theirs)) {
    const fixed = ours.split("Mengambara").join("Mengembara");
    return textsEqual(fixed, theirs)
      ? { rule: "2:mengembara-14", winner: "theirs", text: fixed }
      : { rule: "2:mengembara-14", winner: "theirs", text: fixed, residualUnclassified: true };
  }
  return { rule: "unclassified", winner: "ours" };
}

/* ------------------------------------------------------------------ */
/* Merge                                                               */
/* ------------------------------------------------------------------ */

function blockText(b: Block): string {
  return b.units
    .map((u) => (u.headingPrefix ? `${u.headingPrefix}${u.text}` : u.text))
    .join("\n\n");
}

function isTermUnit(block: string, u: Unit): boolean {
  return block.startsWith("trans:") && !u.headingPrefix;
}

function countTermBolds(blocks: Block[], replaced: Map<Unit, string>): number {
  let n = 0;
  for (const b of blocks) {
    for (const u of b.units) {
      if (!isTermUnit(b.key, u)) continue;
      const text = replaced.get(u) ?? u.text;
      if (/^\*\*[^*]*\p{L}[^*]*\*\*/u.test(text.trim())) n++;
    }
  }
  return n;
}

/** Their line-start term bold for a same-text translation line (rule 1). */
function boldDecision(
  ours: string,
  theirs: string,
): { add?: string; term?: string; reason?: BoldRejectReason; oursHasBold?: true } | null {
  const m = /^\*\*([^*]+)\*\*/.exec(theirs.trim());
  if (!m) return null;
  if (ours.includes("**")) return { oursHasBold: true };
  const term = m[1]!.replace(/\s*[.:]\s*$/, "").trim();
  if (!/\p{L}/u.test(term)) return { term: m[1]!, reason: "no-letters" };
  const restTheirs = theirs.trim().slice(m[0].length).replace(/^\s*[.:]?\s*/, "");
  if (!restTheirs.trim()) return { term, reason: "whole-line" };
  const restNorm = normalizeForCompare(restTheirs);
  if (
    restNorm.toLocaleLowerCase("id").startsWith(term.toLocaleLowerCase("id")) &&
    !/\p{L}/u.test(restNorm[term.length] ?? "")
  ) {
    return { term, reason: "repeated-label" };
  }
  const o = ours.trim();
  if (!o.startsWith(term)) return { term, reason: "term-not-at-start-of-ours" };
  const after = o.slice(term.length);
  const pm = /^\s*([.:])?\s*/.exec(after)!;
  if (pm[0] === "" && after !== "") {
    // Term ends inside a word in our line
    return { term, reason: "term-not-at-start-of-ours" };
  }
  const rest = after.slice(pm[0].length);
  if (!rest.trim()) return { term, reason: "whole-line" };
  // A term ending in ? ! or . gets no added period (review 2)
  const close = pm[1] ?? (/[?!.]$/.test(term) ? "" : ".");
  return { term, add: `**${term}${close}** ${rest}` };
}

function renderReplacement(u: Unit, text: string, oursLines: string[]): string[] {
  if (u.headingPrefix) return [`${u.headingPrefix}${text.trim()}${u.trailing ?? ""}`];
  const theirLines = text.split("\n").map((l) => l.replace(/\s+$/, ""));
  const ourSpan = oursLines.slice(u.start, u.end + 1);
  const hardBreaks = ourSpan.length > 1 && ourSpan.slice(0, -1).every((l) => / {2}$/.test(l));
  if (hardBreaks && theirLines.length > 1) {
    return theirLines.map((l, i) => (i < theirLines.length - 1 ? `${l}  ` : l));
  }
  // A single line of ours keeps its hard break (`  `) when it had one
  if (ourSpan.length === 1 && theirLines.length === 1 && / {2}$/.test(ourSpan[0]!)) {
    return [`${theirLines[0]}  `];
  }
  return theirLines;
}

/** Translation frames of story 12 where their whole block is taken (review 1, item 4; 12-05: review 3). */
const TRANSLATION_BLOCKS_12 = new Set(["trans:12-05", "trans:12-08", "trans:12-10", "trans:12-13", "trans:12-14"]);

/** Every non-empty line of the units as its own unit (headings stay as they are). */
function toLineUnits(units: Unit[], src: string[]): Unit[] {
  const out: Unit[] = [];
  for (const u of units) {
    if (u.headingPrefix) {
      out.push(u);
      continue;
    }
    for (let k = u.start; k <= u.end; k++) {
      const l = (src[k] ?? "").replace(/\s+$/, "");
      if (l.trim()) out.push({ text: l, start: k, end: k });
    }
  }
  return out;
}

/**
 * Pair runs of units whose joined compare text is equal (ours split by hard
 * breaks, theirs by blank lines, or the other way round). Null as soon as the
 * texts diverge: then nothing is paired.
 */
function alignByText(
  o: Unit[],
  t: Unit[],
): Array<{ o: Unit[]; t: Unit[]; sameText: boolean }> {
  const groups: Array<{ o: Unit[]; t: Unit[]; sameText: boolean }> = [];
  let i = 0;
  let j = 0;
  const n = (u: Unit) => normalizeForCompare(u.text);
  /** Next pair (k, l) after a divergence where one unit of each side is the same text. */
  const resync = (i0: number, j0: number): [number, number] | null => {
    const max = o.length - i0 + t.length - j0;
    for (let d = 1; d <= max; d++) {
      for (let k = 0; k <= d; k++) {
        const l = d - k;
        if (i0 + k >= o.length || j0 + l >= t.length) continue;
        if (textsEqual(o[i0 + k]!.text, t[j0 + l]!.text)) return [i0 + k, j0 + l];
      }
    }
    return null;
  };
  while (i < o.length && j < t.length) {
    const i0 = i;
    const j0 = j;
    let so = n(o[i]!);
    let st = n(t[j]!);
    i++;
    j++;
    let same = true;
    while (so !== st) {
      if (st.startsWith(so) && i < o.length) {
        so = `${so} ${n(o[i]!)}`;
        i++;
      } else if (so.startsWith(st) && j < t.length) {
        st = `${st} ${n(t[j]!)}`;
        j++;
      } else if (i - i0 === 1 && j - j0 === 1 && textsEqual(o[i0]!.text, t[j0]!.text)) {
        break; // same unit text up to the term's closing `.`/`:`
      } else {
        same = false;
        break;
      }
    }
    if (same) {
      groups.push({ o: o.slice(i0, i), t: t.slice(j0, j), sameText: true });
      continue;
    }
    // Diverged: everything up to the next same-text pair is one difference
    const at = resync(i0, j0);
    const [ri, rj] = at ?? [o.length, t.length];
    groups.push({ o: o.slice(i0, ri), t: t.slice(j0, rj), sameText: false });
    i = ri;
    j = rj;
  }
  if (i < o.length || j < t.length) {
    groups.push({ o: o.slice(i), t: t.slice(j), sameText: false });
  }
  return groups;
}

/** `key: value` line inside the leading `---` front matter. */
function frontMatterLine(lines: string[], key: string): { line: number; value: string } | null {
  if (lines[0]?.trim() !== "---") return null;
  for (let i = 1; i < lines.length && lines[i]!.trim() !== "---"; i++) {
    const m = new RegExp(`^${key}:\\s*(.*)$`).exec(lines[i]!.trim());
    if (m) return { line: i, value: m[1]!.trim() };
  }
  return null;
}

function mergeSegments(
  story: number,
  part: "story" | "community",
  oursMd: string,
  theirsMd: string | null,
  include: (key: string) => boolean,
  hook?: MergeReviewHook,
): StoryMergeResult {
  const ours = segment(oursMd);
  const theirs = theirsMd == null ? { lines: [], blocks: [] as Block[] } : segment(theirsMd);
  const ob = ours.blocks.filter((b) => include(b.key));
  const tb = theirs.blocks.filter((b) => include(b.key));
  const theirsByKey = new Map<string, Block>();
  for (const b of tb) if (!theirsByKey.has(b.key)) theirsByKey.set(b.key, b);
  const oursKeys = new Set(ob.map((b) => b.key));
  const c: Ctx = {
    story,
    part,
    oursDiscCount: ob.filter((b) => b.key.startsWith("disc:")).length,
    theirsDiscCount: tb.filter((b) => b.key.startsWith("disc:")).length,
  };

  const diffs: MergeDiff[] = [];
  const bolds: BoldDecision[] = [];
  let oursAlreadyBold = 0;
  const replaced = new Map<Unit, string>();
  /** T-086: our span of each unclassified difference (null: nothing of ours to replace). */
  const unclassifiedSpans: Array<{ d: MergeDiff; span: Unit | null }> = [];
  const pushDiff = (d: MergeDiff, span: Unit | null) => {
    diffs.push(d);
    if (d.rule === "unclassified") unclassifiedSpans.push({ d, span });
  };

  const compareUnit = (key: string, i: number, ou: Unit, tu: Unit) => {
    if (textsEqual(ou.text, tu.text)) {
      if (!isTermUnit(key, ou)) return;
      const d = boldDecision(ou.text, tu.text);
      if (!d) return;
      if (d.oursHasBold) {
        oursAlreadyBold++;
        return;
      }
      if (d.add) {
        replaced.set(ou, d.add);
        bolds.push({ story, block: key, unit: i, term: d.term!, action: "added" });
      } else {
        bolds.push({ story, block: key, unit: i, term: d.term!, action: "rejected", reason: d.reason! });
      }
      return;
    }
    const dec = classify(c, key, i, ou.text, tu.text);
    pushDiff({ story, block: key, unit: i, rule: dec.rule, winner: dec.winner, ours: ou.text, theirs: tu.text }, ou);
    if (dec.winner === "theirs" && dec.text != null) replaced.set(ou, dec.text);
    if (dec.residualUnclassified) {
      pushDiff({ story, block: key, unit: i, rule: "unclassified", winner: "ours", ours: dec.text!, theirs: tu.text }, ou);
    }
  };

  // Front matter subtitle: only the listed rule-2 word (story 14)
  if (part === "story" && theirsMd != null) {
    const oSub = frontMatterLine(ours.lines, "subtitle");
    const tSub = frontMatterLine(theirs.lines, "subtitle");
    if (oSub && tSub && oSub.value !== tSub.value) {
      const dec = classify(c, "frontMatter", 0, oSub.value, tSub.value);
      if (dec.rule === "2:mengembara-14") {
        diffs.push({ story, block: "frontMatter", unit: 0, rule: dec.rule, winner: "theirs", ours: oSub.value, theirs: tSub.value });
        replaced.set({ text: oSub.value, start: oSub.line, end: oSub.line }, `subtitle: ${dec.text}`);
        if (dec.residualUnclassified) {
          diffs.push({ story, block: "frontMatter", unit: 0, rule: "unclassified", winner: "ours", ours: dec.text!, theirs: tSub.value });
        }
      }
      // Any other front-matter difference is structure: ours, not compared
    }
  }

  for (const o of ob) {
    const t = theirsByKey.get(o.key);
    const hasHeading = Boolean(t && o.units[0]?.headingPrefix && t.units[0]?.headingPrefix);
    const from = hasHeading ? 1 : 0;
    // Rule 2 (decision in review 1): their whole translation block in 12-08/10/13/14
    if (
      t &&
      part === "story" &&
      story === 12 &&
      TRANSLATION_BLOCKS_12.has(o.key) &&
      o.units.length > from &&
      t.units.length > from
    ) {
      const oBody = o.units.slice(from);
      const tBody = t.units.slice(from);
      const oText = oBody.map((u) => u.text).join("\n\n");
      const tText = tBody.map((u) => u.text).join("\n\n");
      if (normalizeForCompare(oText) !== normalizeForCompare(tText) && !NOT_COPIED.test(tText)) {
        if (hasHeading) compareUnit(o.key, 0, o.units[0]!, t.units[0]!);
        const span: Unit = { text: oText, start: oBody[0]!.start, end: oBody[oBody.length - 1]!.end };
        const theirsForm = tBody
          .map((u) => u.text.split("\n").map((l) => toOurTermForm(l.trim())).join("\n"))
          .join("\n\n");
        replaced.set(span, theirsForm);
        diffs.push({
          story,
          block: o.key,
          unit: -1,
          rule: "2:translation-12-blocks",
          winner: "theirs",
          ours: oText,
          theirs: tText,
        });
        continue;
      }
    }
    // By position only when every pair looks alike (no shifted pairs)
    if (t && t.units.length === o.units.length && allAlike(o.units.slice(from), t.units.slice(from))) {
      o.units.forEach((ou, i) => compareUnit(o.key, i, ou, t.units[i]!));
      continue;
    }
    // Paragraphs do not pair up. The heading (position 0 on both sides) still
    // aligns.
    if (hasHeading) compareUnit(o.key, 0, o.units[0]!, t!.units[0]!);
    if (t) {
      // 1) Line by line: our hard breaks (`  `) and their blank lines lay out
      //    the same lines differently. `unit` is then the line position.
      const oLines = toLineUnits(o.units.slice(from), ours.lines);
      const tLines = toLineUnits(t.units.slice(from), theirs.lines);
      if (allAlike(oLines, tLines)) {
        oLines.forEach((ou, i) => compareUnit(o.key, from + i, ou, tLines[i]!));
        continue;
      }
      // 2) Runs of paragraphs whose joined text is equal. One-to-one pairs are
      //    compared as usual (bolds). A run that joins or splits items is a
      //    fused item: one difference (ours kept), not merged.
      //    Where the texts diverge, the run up to the next pair with the same
      //    text is one difference, and pairing goes on after it.
      const groups = alignByText(o.units.slice(from), t.units.slice(from));
      {
        let nextAt = from;
        for (const g of groups) {
          const at = g.o.length ? o.units.indexOf(g.o[0]!) : nextAt;
          if (g.o.length) nextAt = o.units.indexOf(g.o[g.o.length - 1]!) + 1;
          if (g.sameText && g.o.length === 1 && g.t.length === 1) {
            compareUnit(o.key, at, g.o[0]!, g.t[0]!);
            continue;
          }
          if (g.o.length === 1 && g.t.length === 1 && looksAlike(g.o[0]!.text, g.t[0]!.text)) {
            // One unit each, alike but not equal: classified as any unit
            compareUnit(o.key, at, g.o[0]!, g.t[0]!);
            continue;
          }
          const oText = blockText({ key: o.key, units: g.o });
          const tText = blockText({ key: o.key, units: g.t });
          pushDiff(
            {
              story,
              block: o.key,
              unit: at,
              rule:
                rule3For(c, o.key, at, tText) ??
                (g.o.some((u) => AI_MARK.test(u.text)) ? "3:ai-text" : "unclassified"),
              winner: "ours",
              ours: oText,
              theirs: tText,
            },
            g.o.length ? { text: oText, start: g.o[0]!.start, end: g.o[g.o.length - 1]!.end } : null,
          );
        }
        continue;
      }
    }
    // Only reached when theirs has no such block
    const oursBody = { key: o.key, units: o.units.slice(from) };
    const theirsText = "";
    const rule =
      rule3For(c, o.key, -1, theirsText) ??
      (oursBody.units.some((u) => AI_MARK.test(u.text)) ? "3:ai-text" : "unclassified");
    pushDiff(
      {
        story,
        block: o.key,
        unit: -1,
        rule,
        winner: "ours",
        ours: blockText(oursBody),
        theirs: theirsText,
      },
      oursBody.units.length
        ? { text: blockText(oursBody), start: oursBody.units[0]!.start, end: oursBody.units[oursBody.units.length - 1]!.end }
        : null,
    );
  }
  // Blocks only in theirs: listed, nothing copied
  for (const t of tb) {
    if (oursKeys.has(t.key)) continue;
    const theirsText = blockText(t);
    pushDiff(
      {
        story,
        block: t.key,
        unit: -1,
        rule: rule3For(c, t.key, -1, theirsText) ?? "unclassified",
        winner: "ours",
        ours: "",
        theirs: theirsText,
      },
      null,
    );
  }

  const boldBefore = countTermBolds(ob, new Map());

  // Apply replacements bottom-up so line indexes stay valid
  const render = (map: Map<Unit, string>) => {
    const lines = [...ours.lines];
    const edits = [...map.entries()].sort((a, b) => b[0].start - a[0].start);
    for (const [u, text] of edits) {
      lines.splice(u.start, u.end - u.start + 1, ...renderReplacement(u, text, ours.lines));
    }
    return lines.join("\n");
  };
  let markdown = render(replaced);
  const boldAfter = countTermBolds(
    segment(markdown).blocks.filter((b) => include(b.key)),
    new Map(),
  );
  // T-086: review decisions at the end of the merge (the merge figures above stay the merge's)
  if (hook && unclassifiedSpans.length) {
    const reviewed = new Map(replaced);
    let changed = false;
    for (const { d, span } of unclassifiedSpans) {
      const text = hook.decide({ story, part, block: d.block, unit: d.unit, ours: d.ours, theirs: d.theirs });
      if (text == null || !span) continue;
      reviewed.set(span, text);
      changed = true;
    }
    if (changed) markdown = render(reviewed);
  }
  return {
    story,
    part,
    markdown,
    diffs,
    bolds,
    oursAlreadyBold,
    boldBefore,
    boldAfter,
  };
}

/** Merge their story file into ours (all sections except the community study). */
export function mergeBahtrakuStory(
  oursMd: string,
  theirsMd: string,
  storyNum: number,
  hook?: MergeReviewHook,
): StoryMergeResult {
  return mergeSegments(storyNum, "story", oursMd, theirsMd, (k) => k !== "cs" && !k.startsWith("cs:"), hook);
}

/** Merge their community study section (inline or resolved) into ours. */
export function mergeBahtrakuCommunity(
  oursSection: string,
  theirsSection: string | null,
  storyNum: number,
  hook?: MergeReviewHook,
): StoryMergeResult {
  return mergeSegments(
    storyNum,
    "community",
    oursSection,
    theirsSection,
    (k) => k === "cs" || k.startsWith("cs:"),
    hook,
  );
}

/* ------------------------------------------------------------------ */
/* Their community study                                               */
/* ------------------------------------------------------------------ */

function sectionFrom(lines: string[], start: number): string {
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^#{1,2}\s/.test(lines[i]!)) {
      end = i;
      break;
    }
  }
  return lines.slice(start, end).join("\n").trim();
}

function findStudyInUnits(
  title: string,
  preferred: string | null,
  unitFiles: Map<string, string>,
): string | null {
  const want = normalizeForCompare(title);
  const files = [
    ...(preferred && unitFiles.has(preferred) ? [preferred] : []),
    ...[...unitFiles.keys()].filter((k) => k !== preferred).sort(),
  ];
  for (const f of files) {
    const lines = unitFiles.get(f)!.replace(/\r\n/g, "\n").split("\n");
    const at = lines.findIndex(
      (l) => /^##\s+/.test(l) && normalizeForCompare(l) === want,
    );
    if (at >= 0) return sectionFrom(lines, at);
  }
  return null;
}

/**
 * Their Community Study for one story: inline `## Studi Komunitas` (11–50), or
 * the section a link / `![[…#…]]` points to in their unit files (1–10).
 * `unitFiles`: basename → content of their `obs-devotionals-unit/*.md`.
 */
export function extractTheirCommunityStudy(
  theirStory: string,
  unitFiles: Map<string, string>,
): string | null {
  const lines = theirStory.replace(/\r\n/g, "\n").split("\n");
  const inline = lines.findIndex((l) => /^##\s+Studi\s+Komunitas\b/i.test(l));
  if (inline >= 0) return sectionFrom(lines, inline);
  for (const l of lines) {
    const link = /^##\s+\[((?:Studi Komunitas|Community Study)[^\]]*)\]\(([^)]*)\)/i.exec(l);
    if (link) {
      const file = link[2]!.split("#")[0]!.split("/").pop() || null;
      return findStudyInUnits(`## ${link[1]}`, file, unitFiles);
    }
    const tx = /^!\[\[([^#\]]+)#((?:Studi Komunitas|Community Study)[^\]]*)\]\]/i.exec(l.trim());
    if (tx) {
      return findStudyInUnits(`## ${tx[2]}`, `${tx[1]!.trim()}.md`, unitFiles);
    }
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Report                                                              */
/* ------------------------------------------------------------------ */

export const MERGE_RULES: Record<string, string> = {
  "1:bold": "Same text: ours kept; their line-start term bold added in a translation question when our line has none (output **term.** text).",
  "2:translation-11-12": "Translation questions of stories 11 and 12: theirs wins (form **term.** text).",
  "2:translation-12-blocks": "Translation frames 12-05, 12-08, 12-10, 12-13 and 12-14: their whole block (review 1, item 4; 12-05 review 3).",
  "2:mengembara-14": "Mengambara → Mengembara in story 14: subtitle and story heading (review 1, item 6).",
  "2:kebutuhan": "kebuAllah → kebutuhan (stories 6 and 19).",
  "2:diskursus": "diskurus → diskursus, case kept (stories 7 and 22–29).",
  "2:observasi-30-32": "Pengamatan → Observasi: observation heading and intro of 30–32, theirs wins.",
  "2:summary-heading-32-33-39": "Summary heading of 32, 33 and 39 → «Rangkuman Metanarasi».",
  "3:frame-04-04": "Frame 04-04: ours (theirs repeats 04-03).",
  "3:frame-45-04": "Frame 45-04: ours (theirs is empty).",
  "3:discourse-headings-25-39": "Discourse of 25 and 39: ours (theirs lost a discourse heading).",
  "3:discourse-paragraph-5": "Discourse paragraph of 5: ours (theirs is English).",
  "3:community-1-2-6": "Community studies of 1, 2 and 6: ours.",
  "3:theological-47": "Theological questions of 47: ours (AI text, comment kept).",
  "3:ai-text": "Lines with an AI-translation comment: ours.",
  "3:study-title-32": "Study title of 32 with « (OBS 32)»: ours.",
  "3:observation-48-50": "Fused observation Q/A of 48–50: ours (as in Word).",
  "3:html-or-list-number": "<sup>, <u> and `1\\.` are never copied: ours.",
  unclassified: "Not in any rule: ours wins; listed with both texts for review.",
};

export interface MergeReport {
  note: string;
  source: { repo: string; commit: string };
  rules: Record<string, string>;
  totals: {
    differences: number;
    byRule: Record<string, number>;
    boldBefore: number;
    boldAfter: number;
    boldAdded: number;
    boldRejected: number;
    oursAlreadyBold: number;
  };
  stories: Record<
    string,
    {
      differences: number;
      byRule: Record<string, number>;
      winners: { ours: number; theirs: number };
      boldBefore: number;
      boldAfter: number;
      boldAdded: number;
      oursAlreadyBold: number;
      boldRejected: Array<{ block: string; unit: number; term: string; reason: string }>;
    }
  >;
  /** Every difference where theirs won (rule 2), with both texts. */
  theirsWon: Array<{ story: number; part: string; block: string; unit: number; rule: string; ours: string; theirs: string }>;
  /** Rule-3 differences (ours kept), without texts. */
  oursKept: Array<{ story: number; part: string; block: string; unit: number; rule: string }>;
  unclassified: Array<{ story: number; part: string; block: string; unit: number; ours: string; theirs: string }>;
}

function sortedCounts(m: Map<string, number>): Record<string, number> {
  return Object.fromEntries([...m.entries()].sort(([a], [b]) => a.localeCompare(b)));
}

export function buildMergeReport(input: {
  source: { repo: string; commit: string };
  stories: Array<{ story: number; results: StoryMergeResult[] }>;
}): MergeReport {
  const totalsByRule = new Map<string, number>();
  const report: MergeReport = {
    note:
      "T-084 merge of bahtraku/id_obs_tf into our docx-derived id_obs_tf. Ours is the base; " +
      "see `rules`. Unclassified differences keep ours and are listed with both texts. " +
      "Bold counts = translation-question lines that start with a bold term.",
    source: input.source,
    rules: MERGE_RULES,
    totals: {
      differences: 0,
      byRule: {},
      boldBefore: 0,
      boldAfter: 0,
      boldAdded: 0,
      boldRejected: 0,
      oursAlreadyBold: 0,
    },
    stories: {},
    theirsWon: [],
    oursKept: [],
    unclassified: [],
  };
  const sorted = [...input.stories].sort((a, b) => a.story - b.story);
  for (const { story, results } of sorted) {
    const byRule = new Map<string, number>();
    const winners = { ours: 0, theirs: 0 };
    let boldBefore = 0;
    let boldAfter = 0;
    let boldAdded = 0;
    let oursAlreadyBold = 0;
    const boldRejected: MergeReport["stories"][string]["boldRejected"] = [];
    let differences = 0;
    for (const r of results) {
      boldBefore += r.boldBefore;
      boldAfter += r.boldAfter;
      oursAlreadyBold += r.oursAlreadyBold;
      for (const b of r.bolds) {
        if (b.action === "added") boldAdded++;
        else boldRejected.push({ block: b.block, unit: b.unit, term: b.term, reason: b.reason! });
      }
      for (const d of r.diffs) {
        differences++;
        winners[d.winner]++;
        byRule.set(d.rule, (byRule.get(d.rule) ?? 0) + 1);
        totalsByRule.set(d.rule, (totalsByRule.get(d.rule) ?? 0) + 1);
        const where = { story, part: r.part, block: d.block, unit: d.unit };
        if (d.rule === "unclassified") {
          report.unclassified.push({ ...where, ours: d.ours, theirs: d.theirs });
        } else if (d.winner === "theirs") {
          report.theirsWon.push({ ...where, rule: d.rule, ours: d.ours, theirs: d.theirs });
        } else {
          report.oursKept.push({ ...where, rule: d.rule });
        }
      }
    }
    if (boldAdded) byRule.set("1:bold", boldAdded);
    report.stories[String(story)] = {
      differences,
      byRule: sortedCounts(byRule),
      winners,
      boldBefore,
      boldAfter,
      boldAdded,
      oursAlreadyBold,
      boldRejected,
    };
    report.totals.differences += differences;
    report.totals.boldBefore += boldBefore;
    report.totals.boldAfter += boldAfter;
    report.totals.boldAdded += boldAdded;
    report.totals.boldRejected += boldRejected.length;
    report.totals.oursAlreadyBold += oursAlreadyBold;
  }
  if (report.totals.boldAdded) totalsByRule.set("1:bold", report.totals.boldAdded);
  report.totals.byRule = sortedCounts(totalsByRule);
  return report;
}

/** JSON with one array item / story per line (compact but reviewable). */
export function stringifyMergeReport(report: MergeReport): string {
  const out: string[] = ["{"];
  const entries = Object.entries(report);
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
      out.push(` ${JSON.stringify(k)}: {`);
      sub.forEach(([sk, sv], i) =>
        out.push(`  ${JSON.stringify(sk)}: ${JSON.stringify(sv)}${i < sub.length - 1 ? "," : ""}`),
      );
      out.push(` }${comma}`);
    } else {
      out.push(` ${JSON.stringify(k)}: ${JSON.stringify(v)}${comma}`);
    }
  });
  out.push("}");
  return out.join("\n") + "\n";
}
