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
  reason: string;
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
