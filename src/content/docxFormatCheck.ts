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
import { hasUnboldedTranslationTerm } from "./pdfToObsTfMd.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

export interface EnglishStorySkeleton {
  subtitle?: string;
  theologicalCount: number;
  journalCount: number;
  discourseCount: number;
  hasPersonalReflection: boolean;
  markers: string[];
  /** `![[imageN.jpeg]]` lines in order (21-13 has two in one frame). */
  images?: string[];
  /** Creedal verse reference on its own line (stories 13, 15–18, …). */
  creedalRefOwnLine?: boolean;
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

function sectionLines(md: string, startRe: RegExp, endRe: RegExp): string[] | null {
  const lines = md.split("\n");
  const start = lines.findIndex((l) => startRe.test(l));
  if (start < 0) return null;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (endRe.test(lines[i]!)) {
      end = i;
      break;
    }
  }
  return lines.slice(start, end);
}

/** English en_obs-tf line format of the observation / translation blocks. */
export function questionLinesLikeEnglish(md: string): boolean {
  const blocks: Array<[string[] | null, boolean]> = [
    [
      sectionLines(
        md,
        /^###\s+Pertanyaan[- ]*Pertanyaan\s+(?:Observasi|Pengamatan)/i,
        /^(?:#{1,3}\s|<!--)/,
      ),
      true,
    ],
    [
      sectionLines(
        md,
        /^###\s+Pertanyaan[- ]*Pertanyaan\s+(?:Penerjemahan|Terjemahan)/i,
        /^(?:#{1,3}\s|<!--)/,
      ),
      false,
    ],
  ];
  for (const [lines, observation] of blocks) {
    if (!lines) continue;
    if (!(lines[1] ?? "").trim()) return false; // heading then its intro
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i]!;
      const prev = lines[i - 1]!;
      if (/^####\s/.test(line)) {
        if (!/^#### \d{2}-\d{2}  $/.test(line)) return false;
        if (!(lines[i + 1] ?? "").trim()) return false;
        continue;
      }
      if (!line.trim()) continue;
      const pairStart = /^#### /.test(prev) || !prev.trim();
      if (observation && pairStart) {
        if (!/\S  $/.test(line)) return false;
      } else if (/\s$/.test(line)) {
        return false;
      }
      // An answer that runs into the next question ("…Mesias Apa yang…?",
      // story 40). English only has bare questions there (no answer given).
      if (
        observation &&
        !pairStart &&
        /\?\s*$/.test(line) &&
        !INTERROGATIVE.test(line.replace(/^\*+/, ""))
      ) {
        return false;
      }
    }
  }
  return true;
}

const INTERROGATIVE =
  /^(?:Bagaimana|Bagaimanakah|Apa|Apakah|Mengapa|Siapa|Siapakah|Di\s*mana(?:kah)?|Ke\s*mana|Kapan|Kapankah|Berapa|Seperti apa(?:kah)?|Dari mana|Untuk apa|Menurut|Dengan cara apa)\b/i;

/** Unit-file deviations (obs-devotionals-unit-N.md) from the English shape. */
export function unitFileDeviations(md: string): string[] {
  const d: string[] = [];
  const text = md.replace(/\r\n/g, "\n");
  const h2 = [...text.matchAll(/^## (.+?)\s*$/gm)].map((m) => m[1]!);
  if (new Set(h2).size !== h2.length) d.push("duplicateH2");
  if (h2.some((t) => !/^Studi Komunitas:/.test(t))) d.push("strayH2");
  // A whole paragraph turned into a heading (`### Title (5 menit) Setelah…`)
  if (/^###[ \t]+[^\n]*\)[ \t]+\p{Lu}[^\n]{40,}$/mu.test(text)) {
    d.push("paragraphAsHeading");
  }
  // Study step left as a bold list item instead of `###`
  if (/^\d+\.[ \t]+\*\*[^*\n]*\([ \t]*\d[^)\n]*\)[ \t]*\*\*[ \t]*$/m.test(text)) {
    d.push("studyStepAsList");
  }
  return d;
}

function quoteKey(text: string): string {
  return text
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\*+/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 40);
}

/**
 * `>` lines of a Community Study that Word did not mark as a quote: no
 * block indent on that paragraph (`quoteSources`, from the docx) and not a
 * verse ending with its reference. English quotes exactly those; an
 * instruction quoted by mistake ("> Berdoalah agar…", story 43) is caught.
 */
export function quotesWithoutWordSource(
  communityMd: string,
  quoteSources: readonly string[],
): string[] {
  const sources = quoteSources
    .map((s) => s.replace(/\*+/g, "").replace(/\s+/g, " ").trim())
    .filter(Boolean);
  const out: string[] = [];
  for (const m of communityMd.matchAll(/^> (.+)$/gm)) {
    const key = quoteKey(m[1]!);
    const verse =
      /\p{Lu}[\p{L}-]*\s+\d+\s*:\s*\d+[\d\s\-–,.:;]*\.?\)?$/u.test(m[1]!.trim());
    if (key && !verse && !sources.some((s) => s.includes(key))) {
      out.push(m[1]!);
    }
  }
  return out;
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

  // 6. Observation / translation line format exactly as English:
  //    `### …` then its intro, `#### NN-NN  ` (two trailing spaces) followed
  //    directly by text, observation questions ending in two spaces.
  if (!questionLinesLikeEnglish(text)) d.push("questionLineFormat");

  // 7. Empty headings (e.g. `#### 23-08` followed directly by another heading
  //    inside the question sections is fine; a heading with no text is not).
  if (/^#{1,9}\s*$/m.test(text)) d.push("emptyHeading");

  // 8. Story frames: Word paragraph-mark bold must not bold the text (50).
  const frames = sectionLines(text, /^###\s+(?:Cerita|Kisah)\s+Alkitab/i, /^(?:#{1,3}\s|<!--)|Alkitab dari:/i);
  if (frames?.some((l) => /^\*\*[^*][\s\S]*\*\*$/.test(l.trim()))) {
    d.push("boldFrameText");
  }

  // 9. Every Translation Question item opens with its bold term.
  const tq = sectionLines(
    text,
    /^###\s+Pertanyaan[- ]*Pertanyaan\s+(?:Penerjemahan|Terjemahan)/i,
    /^(?:#{1,3}\s|<!--)/,
  );
  if (tq) {
    for (let i = 2; i < tq.length; i++) {
      const line = tq[i]!;
      const prev = tq[i - 1]!;
      if (!line.trim() || /^#/.test(line)) continue;
      const itemStart = /^#### /.test(prev) || !prev.trim();
      // A delimited term (`Term. guidance`, `Term? guidance`) must be bold;
      // periodless terms without any Word mark are source gaps (42, 50…).
      if (itemStart && hasUnboldedTranslationTerm(line)) {
        d.push("translationTermNotBold");
        break;
      }
    }
  }

  // 10. Discourse / theological / journal headings as in English:
  //     `### Discourse Questions` + intro, `##### Q` + answer,
  //     `### Theological Questions  ` / `### Journal Reflection  ` + intro.
  const ls = text.split("\n");
  const headingOk = ls.every((l, i) => {
    const next = ls[i + 1] ?? "";
    if (/^###\s+Pertanyaan[- ]*pertanyaan\s+Diskur/i.test(l) || /^##### /.test(l)) {
      return next.trim() !== "";
    }
    if (/^###\s+(?:Pertanyaan[- ]*pertanyaan\s+Teologis|Refleksi Jurnal)/i.test(l)) {
      return /\S  $/.test(l) && next.trim() !== "";
    }
    return true;
  });
  if (!headingOk) d.push("sectionHeadingFormat");

  if (opts.english) {
    // 11. Journal list, transclusion markers, images and creedal layout.
    const jBlock = blockAfter(text, /^###\s+Refleksi Jurnal.*$/im);
    const journal = jBlock == null ? 0 : [...jBlock.matchAll(/^\d+\.\s/gm)].length;
    if (journal !== opts.english.journalCount) d.push("journalCountMismatch");
    const markers = [
      ...text.matchAll(/^!\[\[((?:movement_\d[^\]]*|conclusion|obs-devotionals-unit-\d+)[^\]#]*)/gm),
    ].map((m) => m[1]!);
    if (markers.join("|") !== opts.english.markers.join("|")) d.push("markerMismatch");
    if (opts.english.images) {
      const images = [...text.matchAll(/^!\[\[(image[^\]]+)\]\]/gm)].map((m) => m[1]!);
      if (images.join("|") !== opts.english.images.join("|")) d.push("imageMismatch");
    }
    if (opts.english.creedalRefOwnLine !== undefined) {
      const creed = (blockAfter(text, /^###\s+Ayat Pengakuan Iman.*$/im) ?? "")
        .split("\n")
        .filter((l) => l.trim()).length;
      if (creed !== (opts.english.creedalRefOwnLine ? 2 : 1)) {
        d.push("creedalReferenceLayout");
      }
    }
  }

  return d;
}
