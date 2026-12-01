/**
 * Per-story parser figures (T-084): what `parseObsTfStoryMarkdown` reads from
 * a story. Used to build `data/structure-maps/id-parser-baseline.json` and to
 * check that a later parser/merge change never moves an Indonesian figure
 * further from English. Script/test-only: not imported by the Worker.
 */

import { parseObsTfStoryMarkdown } from "./obsTfParser.js";

export const PARSER_FIGURE_FIELDS = [
  "frames",
  "observationFrames",
  "observationQuestions",
  "translationFrames",
  "translationTerms",
  "discourse",
  "theological",
  "journal",
  "summary",
  "bibleLine",
] as const;

export type ParserFigureField = (typeof PARSER_FIGURE_FIELDS)[number];
export type ParserFigures = Record<ParserFigureField, number>;

/** Counts the parser yields today. `summary` / `bibleLine` are 1 when read, else 0. */
export function parserFigures(md: string): ParserFigures {
  const s = parseObsTfStoryMarkdown(md);
  const m1 = s.movements.find((m) => m.id === 1);
  const m2 = s.movements.find((m) => m.id === 2);
  const m3 = s.movements.find((m) => m.id === 3);
  const obs = m1?.observation ?? [];
  const tr = m1?.translation ?? [];
  return {
    frames: s.frames.length,
    observationFrames: obs.length,
    observationQuestions: obs.reduce((n, f) => n + f.items.length, 0),
    translationFrames: tr.length,
    translationTerms: tr.reduce((n, f) => n + f.terms.length, 0),
    discourse: m2?.discourse?.length ?? 0,
    theological: m2?.theological?.length ?? 0,
    journal: m3?.journal?.length ?? 0,
    summary: s.intro.metanarrative.trim() ? 1 : 0,
    bibleLine: s.bibleSource ? 1 : 0,
  };
}

export interface RemainingDiff {
  story: number;
  field: ParserFigureField;
  id: number;
  en: number;
  /** Per frame (observation / translation): computed facts behind `reason`. */
  frames?: FrameGap[];
  /** Whole-story cause (discourse), e.g. `source-count`. */
  cause?: string;
  reason: string;
}

export interface GapLine {
  /** First 60 characters of our line. */
  text: string;
  cause: string;
}

export interface FrameGap {
  frame: string;
  id: number;
  /** English figure for the frame, measured once from en_obs-tf. */
  en: number;
  /** Non-empty lines in our frame block. */
  idLines: number;
  /** Non-empty lines in the English frame block (measured once). */
  enLines: number;
  /** Observation: `glued` (a question shares a line with other text) or `source-count`. */
  cause?: string;
  /** Translation: our lines without a line-start bold term, and why. */
  unbolded?: GapLine[];
  /** Entries for this frame block in the merge report (any rule or unclassified). */
  mergeEntries?: number;
  /**
   * Translation frames with fewer lines than English: what Bahtraku shows
   * (`fewerLinesCause`, computed with the clone; checked by a clone test).
   */
  lineCause?: "glued" | "missing" | "glued+missing" | "missing-also-in-theirs";
}

function lowWords(s: string): string[] {
  return s
    .replace(/\*\*/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter(Boolean);
}

/**
 * Why our frame has fewer translation lines, seen from Bahtraku's lines of
 * the same frame: an extra line of theirs whose first words sit inside one of
 * our lines (not at its start) is glued there; one whose first words are
 * nowhere in our frame is missing. When theirs has no more lines than ours,
 * the item is missing in both.
 */
export function fewerLinesCause(
  ours: string[],
  theirs: string[],
): "glued" | "missing" | "glued+missing" | "missing-also-in-theirs" {
  if (theirs.length <= ours.length) return "missing-also-in-theirs";
  const ourWords = ours.map(lowWords);
  let glued = 0;
  let missing = 0;
  for (const t of theirs) {
    const w = lowWords(t).slice(0, 6);
    if (!w.length) continue;
    const probe = ` ${w.join(" ")} `;
    let atStart = false;
    let inside = false;
    for (const ow of ourWords) {
      const s = ` ${ow.join(" ")} `;
      const at = s.indexOf(probe);
      if (at === 0) atStart = true;
      else if (at > 0) inside = true;
    }
    if (atStart) continue;
    if (inside) glued++;
    else missing++;
  }
  if (glued && missing) return "glued+missing";
  if (glued) return "glued";
  if (missing) return "missing";
  return "missing-also-in-theirs";
}

const LINE_CAUSE_TEXT: Record<string, string> = {
  glued: "en nuestra salida el término que falta va pegado dentro de otra línea (Bahtraku lo tiene aparte)",
  missing: "el término que falta no está en nuestra salida; Bahtraku sí lo tiene",
  "glued+missing": "en nuestra salida un término va pegado a otra línea y otro no está; Bahtraku tiene los dos",
  "missing-also-in-theirs": "Bahtraku tampoco tiene la línea que falta",
};

/** Non-empty lines per frame id inside the observation or translation section. */
export function sectionFrameLines(
  md: string,
  section: "observation" | "translation",
): Map<string, string[]> {
  const start =
    section === "translation"
      ? /^###\s+(?:Pertanyaan.*(?:Penerjemahan|terjemahan)|Translation Questions)/i
      : /^###\s+(?:Pertanyaan.*(?:Observasi|Pengamatan)|Observation Questions)/i;
  const out = new Map<string, string[]>();
  let inside = false;
  let cur: string | null = null;
  for (const l of md.replace(/\r\n/g, "\n").split("\n")) {
    if (start.test(l)) {
      inside = true;
      continue;
    }
    if (!inside) continue;
    if (/^#{2,3}\s/.test(l) && !/^#{2,3}\s+\d{2}-\d{2}\s*$/.test(l)) break;
    const m = /^#{3,9}\s+(\d{2}-\d{2})\s*$/.exec(l);
    if (m) {
      cur = m[1]!;
      out.set(cur, []);
      continue;
    }
    if (cur && l.trim() && !/^<!--.*-->$/.test(l.trim())) out.get(cur)!.push(l.trim());
  }
  return out;
}

const LEADING_TERM = /^\*\*[^*]*\p{L}[^*]*\*\*/u;

/** Merge-report pieces read here (see bahtrakuMerge.ts MergeReport). */
export interface MergeReportView {
  stories: Record<string, { boldRejected: Array<{ block: string; term: string; reason: string }> }>;
  theirsWon: Array<{ story: number; block: string; rule: string; ours: string }>;
  oursKept: Array<{ story: number; block: string; rule: string }>;
  unclassified: Array<{ story: number; part: string; block: string; ours: string }>;
}

function squash(s: string): string {
  return s.replace(/\*\*/g, "").replace(/\s+/g, " ").trim();
}

/**
 * Why a translation line of ours has no line-start bold term after the merge,
 * computed from the merge report. `theirs-no-bold` is what is left: the line
 * was paired with the same text and Bahtraku has no bold term there either.
 */
export function unboldedLineCause(
  story: number,
  frame: string,
  line: string,
  report: MergeReportView,
): string {
  const block = `trans:${frame}`;
  const l = squash(line);
  if (report.unclassified.some((u) => u.story === story && u.part === "story" && u.block === block && squash(u.ours).includes(l))) {
    return "unclassified";
  }
  const won = report.theirsWon.find((u) => u.story === story && u.block === block && squash(u.ours).includes(l));
  if (won) return `rule:${won.rule}`;
  const kept = report.oursKept.find((u) => u.story === story && u.block === block);
  if (kept) return `rule:${kept.rule}`;
  const rej = report.stories[String(story)]?.boldRejected.find((b) => b.block === block && l.startsWith(squash(b.term)));
  if (rej) return `bold-rejected:${rej.reason}`;
  return "theirs-no-bold";
}

/** Computed id side of the per-frame facts (en figures come from the stored baseline). */
export function mergeEntriesFor(story: number, block: string, report: MergeReportView): number {
  const hit = (u: { story: number; block: string }) => u.story === story && u.block === block;
  return (
    report.unclassified.filter((u) => u.part === "story" && hit(u)).length +
    report.theirsWon.filter(hit).length +
    report.oursKept.filter(hit).length
  );
}

export function translationFrameFacts(
  story: number,
  idMd: string,
  frame: string,
  report: MergeReportView,
): { idLines: number; unbolded: GapLine[]; mergeEntries: number } {
  const lines = sectionFrameLines(idMd, "translation").get(frame) ?? [];
  return {
    idLines: lines.length,
    mergeEntries: mergeEntriesFor(story, `trans:${frame}`, report),
    unbolded: lines
      .filter((l) => !LEADING_TERM.test(l))
      .map((l) => ({ text: l.slice(0, 60), cause: unboldedLineCause(story, frame, l, report) })),
  };
}

/** Observation: does a question share its line with other text in our frame? */
export function observationFrameFacts(
  story: number,
  idMd: string,
  frame: string,
  report: MergeReportView,
): { idLines: number; cause: string; mergeEntries: number } {
  const lines = sectionFrameLines(idMd, "observation").get(frame) ?? [];
  const glued = lines.some((l) => /\?\s+\S/.test(l.replace(/\s+$/, "")));
  return {
    idLines: lines.length,
    cause: glued ? "glued" : "source-count",
    mergeEntries: mergeEntriesFor(story, `obs:${frame}`, report),
  };
}

const CAUSE_TEXT: Record<string, string> = {
  unclassified: "diferencia no clasificada con Bahtraku (queda la nuestra)",
  "theirs-no-bold": "Bahtraku tampoco tiene negrita al inicio",
  glued: "una pregunta comparte línea con otro texto",
  "source-count": "ninguna pregunta pegada a otro texto en nuestra salida; Bahtraku tiene las mismas líneas",
};

function causeText(c: string): string {
  if (c.startsWith("rule:")) return `regla ${c.slice(5)}`;
  if (c.startsWith("bold-rejected:")) return `negrita de Bahtraku rechazada (${c.slice(14)})`;
  return CAUSE_TEXT[c] ?? c;
}

/** Reason text written from the computed facts (so it cannot drift from them). */
export function reasonFromFacts(r: Pick<RemainingDiff, "story" | "field" | "frames" | "cause">): string {
  if (r.field === "discourse") {
    return r.cause === "source-count"
      ? "Nuestra salida y Bahtraku tienen el mismo número de preguntas de discurso; el inglés otro. Diferencia de la fuente."
      : `Causa: ${r.cause}`;
  }
  const parts = (r.frames ?? []).map((f) => {
    const bits: string[] = [];
    if (f.idLines < f.enLines) {
      bits.push(
        `${f.idLines} líneas frente a ${f.enLines} en inglés` +
          (f.lineCause ? ` (${LINE_CAUSE_TEXT[f.lineCause]})` : ""),
      );
    }
    if (f.cause) bits.push(r.story >= 48 && f.cause === "glued" ? "preguntas y respuestas fundidas como en el Word (regla 3)" : causeText(f.cause));
    const byCause = new Map<string, number>();
    for (const u of f.unbolded ?? []) byCause.set(u.cause, (byCause.get(u.cause) ?? 0) + 1);
    for (const [c, n] of byCause) bits.push(`${n} línea(s) sin negrita al inicio: ${causeText(c)}`);
    if (f.mergeEntries != null) {
      bits.push(
        f.mergeEntries
          ? `la fusión lista ${f.mergeEntries} diferencia(s) con Bahtraku en este cuadro`
          : "sin diferencias con Bahtraku en este cuadro",
      );
    }
    return `${f.frame} (${f.id}/${f.en}: ${bits.join("; ") || "sin causa calculada"})`;
  });
  return parts.join(", ") + ".";
}

/**
 * Fields where `current` is further from English than `baseline` was
 * (|current − en| > |baseline − en|).
 */
export function regressionsVsBaseline(
  current: ParserFigures,
  baseline: ParserFigures,
  en: ParserFigures,
): ParserFigureField[] {
  return PARSER_FIGURE_FIELDS.filter(
    (f) => Math.abs(current[f] - en[f]) > Math.abs(baseline[f] - en[f]),
  );
}
