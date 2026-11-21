/**
 * Format checks for Indonesian docx output against the English en_obs-tf
 * shape (T-081 review 4). Used by `convert:id:docx` (fails the run on an
 * unexplained deviation) and by unit tests. Script/test-only: not imported
 * by the Worker.
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import { pageBreakLandmarks } from "./devotionalUnits.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

export interface EnglishStorySkeleton {
  subtitle?: string;
  theologicalCount: number;
  journalCount: number;
  discourseCount: number;
  hasPersonalReflection: boolean;
  markers: string[];
  pageBreakLandmarks: string[];
}

/** Fixed, reviewed English skeleton per story (measured once from en_obs-tf). */
export function loadEnglishSkeleton(
  file = path.join(ROOT, "data", "structure-maps", "en-story-skeleton.json"),
): Record<string, EnglishStorySkeleton> {
  const data = JSON.parse(readFileSync(file, "utf8")) as {
    stories: Record<string, EnglishStorySkeleton>;
  };
  return data.stories;
}

/** Raw YAML between the leading `---` fences ("" when absent). */
export function frontMatterOf(md: string): string {
  const m = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(md.replace(/\r\n/g, "\n"));
  return m ? m[1]! : "";
}

/** Title after `Cerita Alkitab (Terbuka):` in the story-frames heading. */
export function storyFramesTitle(md: string): string | null {
  const m = /^###\s+(?:Cerita|Kisah)\s+Alkitab(?:\s+Terbuka)?\s*:\s*(.+?)\s*$/m.exec(
    md,
  );
  return m ? m[1]!.trim() : null;
}

function blockAfter(md: string, headingRe: RegExp): string | null {
  const m = headingRe.exec(md);
  if (!m || m.index === undefined) return null;
  const rest = md.slice(m.index + m[0].length);
  const end = rest.search(/^(?:#{1,4} |!\[\[|<!--)/m);
  return end < 0 ? rest : rest.slice(0, end);
}

export function theologicalItemCount(md: string): number | null {
  const block = blockAfter(md, /^###\s+Pertanyaan[- ]*pertanyaan\s+Teologis.*$/im);
  return block == null ? null : [...block.matchAll(/^\d+\.\s/gm)].length;
}

export function discourseQuestionCount(md: string): number {
  const block =
    md.split(/^###\s+Pertanyaan[- ]*pertanyaan\s+Diskur(?:s|)us.*$/im)[1]?.split(
      /^(?:## |### |<!--)/m,
    )[0] ?? "";
  return [...block.matchAll(/^##### /gm)].length;
}

const BIBLE_REF_RE =
  /^\*(?:Sebuah\s+)?(?:Cerita|Kisah)\s+Alkitab\s+dari:\s+[^*\s][^*]*[^*\s]\*$/i;

/**
 * Deviations from the English shape. `english` (when known) enables the
 * per-story comparisons (theological count, discourse count, page breaks).
 */
export function storyFormatDeviations(
  md: string,
  opts: {
    englishTheologicalCount?: number;
    english?: EnglishStorySkeleton;
  },
): string[] {
  const d: string[] = [];
  const text = md.replace(/\r\n/g, "\n");

  // 1. Front matter must parse as YAML with the four English keys.
  let fm: Record<string, unknown> | null = null;
  try {
    const parsed = parseYaml(frontMatterOf(text)) as unknown;
    fm = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    fm = null;
  }
  if (
    !fm ||
    typeof fm.title !== "string" ||
    typeof fm.subtitle !== "string" ||
    fm.layout !== "obs_story" ||
    typeof fm.story_num !== "number"
  ) {
    d.push("invalidFrontMatterYaml");
  }

  // 2. Subtitle = story title (English: `subtitle: The Creation`).
  const storyTitle = storyFramesTitle(text);
  const subtitle = typeof fm?.subtitle === "string" ? fm.subtitle : null;
  if (!subtitle || !storyTitle || subtitle !== storyTitle) {
    d.push("subtitleNotStoryTitle");
  }

  // 3. No `****` (doubled bold markers).
  if (/\*{4}/.test(text)) d.push("quadrupleAsterisk");

  // 4. Bible reference line: `*… Alkitab dari: …*`, its own paragraph.
  const lines = text.split("\n");
  const refIdx = lines.findIndex((l) => /Alkitab dari:/i.test(l));
  if (
    refIdx < 0 ||
    !BIBLE_REF_RE.test(lines[refIdx]!.trim()) ||
    (lines[refIdx - 1] ?? "").trim() !== "" ||
    (lines[refIdx + 1] ?? "").trim() !== ""
  ) {
    d.push("malformedBibleReference");
  }

  // 5. Theological list count as in English.
  const expectedTheo =
    opts.englishTheologicalCount ?? opts.english?.theologicalCount;
  if (expectedTheo != null) {
    const got = theologicalItemCount(text);
    if (got !== expectedTheo) d.push("theologicalCountMismatch");
  }

  if (opts.english) {
    if (discourseQuestionCount(text) !== opts.english.discourseCount) {
      d.push("discourseCountMismatch");
    }
    const landmarks = pageBreakLandmarks(text);
    const en = opts.english.pageBreakLandmarks;
    if (
      landmarks.length !== en.length ||
      landmarks.some((l, i) => l !== en[i])
    ) {
      d.push("pageBreakLandmarkMismatchEnglish");
    }
  }

  // 6. Empty headings (e.g. `#### 23-08` followed directly by another heading
  //    inside the question sections is fine; a heading with no text is not).
  if (/^#{1,9}\s*$/m.test(text)) d.push("emptyHeading");

  return d;
}
