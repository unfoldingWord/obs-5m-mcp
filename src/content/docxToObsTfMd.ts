/**
 * Convert Indonesian OBS 5M .docx (real heading styles) → en_obs_tf-shaped markdown.
 * Reuses convertPdfTextToObsTfMd for packaging; does not fork output logic.
 *
 * Prefer Word HeadingN / outlineLvl styles. When a file lacks those (some later
 * stories only bold the titles), fall back to numbered section ids and known
 * Indonesian section titles so locateStructureSections still works.
 */

import { unzipSync } from "fflate";
import {
  convertPdfTextToObsTfMd,
  type ConvertPdfOptions,
  type ConvertPdfResult,
} from "./pdfToObsTfMd.js";
import { locateStructureSections } from "./sectionLocator.js";
import {
  loadStructureMap,
  type StructureMap,
  type StructureSection,
} from "./structureMap.js";

export interface ConvertDocxOptions {
  language?: string;
  storyNum: number;
  docxBytes: Uint8Array;
  /** Optional DCS en_obs_tf markdown for frame/image hints */
  dcsReferenceMd?: string;
  structureMap?: StructureMap;
}

export interface MissingHeading {
  key: string;
  id: string;
  enTitle: string;
}

export interface ConvertDocxResult extends ConvertPdfResult {
  /** Structure-map slots not found in the docx plain text. */
  missingHeadings: MissingHeading[];
  /** Intermediate markdown-ish text fed to the PDF converter. */
  plainText: string;
}

/** Unescape Word markdown escapes seen in some exports (`\!`, `\[`, `\]`). */
export function unescapeDocxText(text: string): string {
  return text.replace(/\\([![\]])/g, "$1");
}

/** Normalize whitespace for coverage comparisons. */
export function normalizeCoverageText(text: string): string {
  return unescapeDocxText(text)
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Visible non-empty paragraph texts from a .docx (order preserved).
 * Used by the convert script's coverage check.
 */
export function extractDocxParagraphTexts(docxBytes: Uint8Array): string[] {
  let parts: Record<string, Uint8Array>;
  try {
    parts = unzipSync(docxBytes);
  } catch {
    return [];
  }
  const docEntry = parts["word/document.xml"] ?? parts["word\\document.xml"];
  if (!docEntry) return [];
  const xml = new TextDecoder().decode(docEntry);
  const out: string[] = [];
  for (const p of xml.matchAll(/<w:p\b[\s\S]*?<\/w:p>/g)) {
    const text = normalizeCoverageText(paragraphVisibleText(p[0]!));
    if (text) out.push(text);
  }
  return out;
}

/** Coverage key: ignore markdown bold and most punctuation (TX reformats terms). */
function coverageKey(text: string): string {
  return normalizeCoverageText(text)
    .replace(/\*\*/g, "")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/** True when paragraph content is represented in output (exact or reflowed). */
function paragraphAppearsInOutput(raw: string, blob: string): boolean {
  const key = coverageKey(raw);
  if (!key) return true;
  if (blob.includes(key)) return true;
  const withoutNum = coverageKey(raw.replace(/^\d+(?:\.\d+)?\s+/, ""));
  if (withoutNum && withoutNum !== key && blob.includes(withoutNum)) {
    return true;
  }
  // Cover titles like "12. Peristiwa Keluaran" → front-matter subtitle
  const withoutStoryNum = coverageKey(raw.replace(/^\d{1,2}\.\s+/, ""));
  if (withoutStoryNum && withoutStoryNum !== key && blob.includes(withoutStoryNum)) {
    return true;
  }
  const words = key.split(" ").filter(Boolean);
  // Translation terms / glued Q&A are split and bolded — require sliding
  // word-window hits so reformatted content still counts as placed.
  if (words.length >= 8) {
    const window = 8;
    let hits = 0;
    let windows = 0;
    for (let i = 0; i + window <= words.length; i += window) {
      windows += 1;
      if (blob.includes(words.slice(i, i + window).join(" "))) hits += 1;
    }
    if (windows > 0 && hits / windows >= 0.5) return true;
  }
  if (words.length >= 4) {
    const head = words.slice(0, Math.min(8, words.length)).join(" ");
    if (blob.includes(head)) return true;
  }
  return false;
}

/**
 * Paragraphs from the docx that do not appear (even as a title fragment) in
 * the combined story + transclusion output, minus the fixed intentional list.
 */
export function findUnplacedParagraphs(
  paragraphs: string[],
  outputBlob: string,
  intentionalOmissions: readonly string[],
): string[] {
  const blob = coverageKey(outputBlob);
  const intentional = new Set(
    intentionalOmissions.map((s) => coverageKey(s)).filter(Boolean),
  );
  const unplaced: string[] = [];
  for (const raw of paragraphs) {
    const key = coverageKey(raw);
    if (!key) continue;
    if (intentional.has(key)) continue;
    if (paragraphAppearsInOutput(raw, blob)) continue;
    unplaced.push(raw);
  }
  return unplaced;
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) =>
      String.fromCodePoint(Number.parseInt(h, 16)),
    )
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)));
}

function buildStyleOutlineMap(stylesXml: string | undefined): Map<string, number> {
  const map = new Map<string, number>();
  if (!stylesXml) return map;
  for (const m of stylesXml.matchAll(
    /<w:style\b[^>]*w:styleId="([^"]+)"[^>]*>([\s\S]*?)<\/w:style>/g,
  )) {
    const id = m[1]!;
    const body = m[2]!;
    const outline = /w:outlineLvl w:val="(\d+)"/.exec(body);
    if (outline) {
      map.set(id, Number.parseInt(outline[1]!, 10));
    }
  }
  return map;
}

function headingLevelForStyle(
  style: string,
  outlineMap: Map<string, number>,
): number | null {
  if (!style) return null;
  const named = /^Heading(\d+)$/i.exec(style);
  if (named) return Number.parseInt(named[1]!, 10);
  if (outlineMap.has(style)) {
    return outlineMap.get(style)! + 1;
  }
  return null;
}

function levelForSectionId(
  id: string,
  sections: StructureSection[],
): number {
  const hit = sections.find((s) => s.id === id);
  if (hit) return hit.level;
  if (id.includes(".")) return 3;
  return 2;
}

/** True when a `<w:b …/>` enables bold (absent/1/true); `val="0"|"false"` disables. */
function wBoldIsOn(tagXml: string): boolean {
  const m = /<w:b\b([^>]*?)\s*\/>/.exec(tagXml);
  if (!m) return false;
  const attrs = m[1] ?? "";
  const val = /\bw:val="([^"]*)"/i.exec(attrs)?.[1]?.toLowerCase();
  if (val === "0" || val === "false" || val === "off") return false;
  return true;
}

function xmlHasEnabledBold(fragment: string): boolean {
  for (const m of fragment.matchAll(/<w:b\b[^>]*\/>/g)) {
    if (wBoldIsOn(m[0]!)) return true;
  }
  return false;
}

/** True when the paragraph's visible text is bold (pPr or every text run). */
function paragraphIsBold(pXml: string): boolean {
  const pPr = /<w:pPr\b[^>]*>([\s\S]*?)<\/w:pPr>/.exec(pXml)?.[1] ?? "";
  if (pPr && xmlHasEnabledBold(pPr)) return true;
  const runs = [...pXml.matchAll(/<w:r\b[\s\S]*?<\/w:r>/g)];
  const textRuns = runs.filter((r) => /<w:t\b/.test(r[0]));
  if (!textRuns.length) return false;
  return textRuns.every((r) => xmlHasEnabledBold(r[0]!));
}

/** Title cues that must appear at the *start* of a major section title. */
const MAJOR_TITLE_START_RE =
  /^(?:Pengantar|Studi\s+Komunitas|Penafsiran|Interpretasi|Dialog|Percakapan|Refleksi|Praktik(?:\s+Pelayanan)?|Penjangkauan(?:\s+Misi)?|Kesimpulan|Naskah|Pemeriksaan|Pengecekan)\b/i;

/**
 * Map Indonesian title text (with or without a leading number) to the
 * structure-map id. Title wins over whatever number the Word template used
 * (old 0–6 packs, unnumbered chrome, "Pengecekan Tim", etc.).
 */
export function canonicalSectionIdFromTitle(text: string): string | null {
  const t = text
    .trim()
    .replace(/^#{1,9}\s*/, "")
    .replace(/^\d+(?:\.\d+)?\s+/, "")
    .trim();
  if (!t || t.length > 160) return null;
  // More specific first
  if (/^Pemeriksaan Tim\b/i.test(t) || /^Pengecekan Tim\b/i.test(t)) {
    return "4.2";
  }
  if (/^Naskah Awal(?:\s+Terjemahan)?/i.test(t)) return "3.3";
  if (/^Refleksi Jurnal\b/i.test(t)) return "4.1";
  if (/^Refleksi Pribadi\b/i.test(t)) return "4";
  if (/^Praktik Pelayanan\b/i.test(t)) return "5";
  if (/^Penjangkauan Misi\b/i.test(t)) return "6";
  if (/^Kesimpulan\s*$/i.test(t)) return "7";
  if (/^Pengantar\s*$/i.test(t)) return "0";
  if (/^Pokok Pikiran Utama\s*$/i.test(t)) return "0.1";
  if (/^Ayat Pengakuan Iman\s*$/i.test(t)) return "0.2";
  if (/^(?:Rangkuman|Ringkasan)\s+Metanarasi\s*$/i.test(t)) return "0.3";
  if (/^Cerita Alkitab(?:\s+Terbuka)?\s*:/i.test(t)) return "0.4";
  if (/^Studi Komunitas\s*:/i.test(t)) return "1";
  if (/^(?:Penafsiran|Interpretasi)\s+Alkitab/i.test(t)) return "2";
  if (/^Pertanyaan[- ]*pertanyaan\s+(?:Observasi|Pengamatan)\b/i.test(t)) {
    return "2.1";
  }
  if (/^Pertanyaan[- ]*pertanyaan\s+(?:Penerjemahan|Terjemahan)\b/i.test(t)) {
    return "2.2";
  }
  if (/^(?:Dialog|Percakapan)\s+Teologis/i.test(t)) return "3";
  // "Diskurus" typo in some Word files (e.g. story 7)
  if (/^Pertanyaan[- ]*pertanyaan\s+Diskur(?:sus|us)/i.test(t)) return "3.1";
  if (/^Pertanyaan[- ]*pertanyaan\s+Teologis/i.test(t)) return "3.2";
  return null;
}

/**
 * Numbered lines that are real structure headings (not bible refs like
 * "1 Korintus 1:10-13", mid-paragraph "3 Berdoa…", or "1.5 juta orang").
 */
export function isNumberedSectionHeading(text: string): boolean {
  const t = text.trim();
  if (/^\d{2}-\d{2}$/.test(t)) return false;
  // Verse refs (allow spaces around the colon: "Kolose 4 :2-6")
  if (/\d+\s*:\s*\d+/.test(t)) return false;
  if (/^\d+\.\d+\s+\S/.test(t)) {
    if (/^\d+\.\d+\s+(?:juta|ribu|persen|%|orang|meter|km)\b/i.test(t)) {
      return false;
    }
    // Long prose starting with N.N is not a heading
    const rest = t.replace(/^\d+\.\d+\s+/, "");
    if (rest.length > 120) return false;
    return true;
  }
  const major = /^([0-7])\s+(\S.*)$/.exec(t);
  if (!major) return false;
  const after = major[2]!;
  // Title cue at the start only — "2 Bertekunlah… 3 Berdoa…" must not match
  // just because "Berdoa" appears later in the verse.
  if (MAJOR_TITLE_START_RE.test(after)) return true;
  return canonicalSectionIdFromTitle(t) != null;
}

/**
 * Unnumbered Indonesian titles used when Heading styles were dropped but the
 * line is still bold (or short). Returns the structure-map id to prepend.
 */
export function inferUnnumberedSectionId(text: string): string | null {
  const t = text.trim();
  if (!t || t.length > 160) return null;
  if (/^\d+(?:\.\d+)?\b/.test(t)) return null; // already numbered
  return canonicalSectionIdFromTitle(t);
}

/** Title text with any leading section number removed. */
function titleWithoutSectionNumber(text: string): string {
  return text.trim().replace(/^\d+(?:\.\d+)?\s+/, "").trim();
}

/**
 * Emit zero or more plain/heading lines for one paragraph's text.
 * Splits a glued/tab-joined `NN-NN` + body onto separate lines.
 */
function emitParagraphLines(
  text: string,
  style: string,
  level: number | null,
  isBold: boolean,
  sections: StructureSection[],
): string[] {
  const raw = unescapeDocxText(text).trim();
  if (!raw) return [];
  // Frame id alone, or frame id + following body (tab/space/glued)
  const frameSplit = /^(\d{2}-\d{2})(?:\s+|(?=\S))([\s\S]*)$/.exec(raw);
  if (frameSplit) {
    const id = frameSplit[1]!;
    const rest = frameSplit[2]!.trim();
    if (!rest) return [id];
    return [id, ...emitParagraphLines(rest, style, null, false, sections)];
  }
  const line = emitParagraph(raw, style, level, isBold, sections);
  return line ? [line] : [];
}

/**
 * Emit a structure heading using the canonical map id when the title is known
 * (so old 0–6 templates still locate drafting/checking/ministry/…). Unknown
 * numbered lines (e.g. "4.1 Pelayanan Gereja") keep a heading but drop the
 * colliding source number.
 */
function emitCanonicalHeading(
  text: string,
  fallbackLevel: number,
  sections: StructureSection[],
): string {
  const t = text.trim();
  const canonical = canonicalSectionIdFromTitle(t);
  if (canonical) {
    const lvl = levelForSectionId(canonical, sections);
    const title = titleWithoutSectionNumber(t);
    return `${"#".repeat(lvl)} ${canonical} ${title}`;
  }
  // Non-structure numbered heading (ministry sub-activities, etc.)
  if (/^\d+\.\d+\s+\S/.test(t) && !/\d+\s*:\s*\d+/.test(t)) {
    const title = titleWithoutSectionNumber(t);
    return `${"#".repeat(fallbackLevel || 3)} ${title}`;
  }
  if (isNumberedSectionHeading(t)) {
    const id = /^(\d+(?:\.\d+)?)/.exec(t)?.[1] ?? "0";
    const lvl = levelForSectionId(id, sections);
    return `${"#".repeat(lvl)} ${t}`;
  }
  return `${"#".repeat(fallbackLevel)} ${t}`;
}

function emitParagraph(
  text: string,
  style: string,
  level: number | null,
  isBold: boolean,
  sections: StructureSection[],
): string {
  const t = text.trim();
  if (!t) return "";
  if (/^(Title|Subtitle)$/i.test(style)) return t;
  if (/^\d{2}-\d{2}$/.test(t)) return t;

  // Heading style: only known section headings become markdown headings.
  // Verse / body paragraphs wrongly tagged HeadingN stay as plain text.
  if (level != null) {
    if (isNumberedSectionHeading(t) || canonicalSectionIdFromTitle(t)) {
      return emitCanonicalHeading(t, level, sections);
    }
    // HeadingN + "1.1 …" activity lines: keep as headings even when the
    // activity title lacks a keyword cue (still reject verse citations).
    if (/^\d+\.\d+\s+\S/.test(t) && !/\d+\s*:\s*\d+/.test(t)) {
      return emitCanonicalHeading(t, level, sections);
    }
    return t;
  }

  // Plain / bold fallback: numbered structure headings
  if (isNumberedSectionHeading(t)) {
    return emitCanonicalHeading(t, 2, sections);
  }

  // Unnumbered titles (common when Heading styles were lost; require bold)
  const inferredId = inferUnnumberedSectionId(t);
  if (inferredId && isBold) {
    return emitCanonicalHeading(t, levelForSectionId(inferredId, sections), sections);
  }

  return t;
}

/** Collect visible text from a `<w:p>`, turning tab/br into space/newline. */
function paragraphVisibleText(pXml: string): string {
  let out = "";
  const tokenRe = /<w:tab\b[^>]*\/>|<w:br\b[^>]*\/>|<w:t\b[^>]*>([^<]*)<\/w:t>/g;
  for (const m of pXml.matchAll(tokenRe)) {
    const full = m[0]!;
    if (full.startsWith("<w:tab")) {
      out += " ";
    } else if (full.startsWith("<w:br")) {
      out += "\n";
    } else {
      out += decodeXmlEntities(m[1] ?? "");
    }
  }
  return out;
}

/**
 * When Word omits "4.1 Refleksi Jurnal" but still has journal questions
 * between personal reflection and checking, insert the canonical heading so
 * convertPdfTextToObsTfMd packages them under Jurnal (stories 46 etc.).
 */
export function ensureJournalSection(plainText: string): string {
  if (
    /^(#{1,9}\s*)?4\.1\b/m.test(plainText) ||
    /^(#{1,9}\s*)?[^\n]*Refleksi Jurnal\b/im.test(plainText)
  ) {
    return plainText;
  }
  const reflRe =
    /^(#{1,9}\s*)?4(?!\.\d)\s+.*Refleksi Pribadi.*$/im;
  const refl = reflRe.exec(plainText);
  if (!refl || refl.index === undefined) return plainText;
  const afterStart = refl.index + refl[0].length;
  const after = plainText.slice(afterStart);
  const checkRe = /^(#{1,9}\s*)?4\.2\b.*$/im;
  const check = checkRe.exec(after);
  if (!check || check.index === undefined) return plainText;
  const between = after.slice(0, check.index);
  const bodyLines = between
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  // Need more than the personal-reflection intro blurb
  if (bodyLines.length < 2) return plainText;
  // Insert after the first non-empty line (intro), before journal questions
  let seen = 0;
  let insertAt = -1;
  const betweenStart = afterStart;
  for (let i = 0; i < between.length; i++) {
    if (between[i] === "\n") {
      const lineStart =
        between.lastIndexOf("\n", i - 1) + 1;
      const line = between.slice(lineStart, i).trim();
      if (line) {
        seen += 1;
        if (seen === 1) {
          insertAt = betweenStart + i + 1;
          break;
        }
      }
    }
  }
  if (insertAt < 0) {
    // Intro has no trailing newline before checking — insert before checking
    insertAt = afterStart + check.index;
  }
  return (
    plainText.slice(0, insertAt) +
    "### 4.1 Refleksi Jurnal\n" +
    plainText.slice(insertAt)
  );
}

/**
 * Extract plain / lightly-marked text from .docx bytes using paragraph styles.
 * Images and drawings are ignored (target MD uses DCS image lines only).
 */
export function extractDocxPlainText(
  docxBytes: Uint8Array,
  structureMap?: StructureMap,
): string {
  let parts: Record<string, Uint8Array>;
  try {
    parts = unzipSync(docxBytes);
  } catch (err) {
    throw new Error(
      `Invalid docx (not a zip): ${err instanceof Error ? err.message : err}`,
    );
  }
  const docEntry = parts["word/document.xml"] ?? parts["word\\document.xml"];
  if (!docEntry) {
    throw new Error("docx missing word/document.xml");
  }
  const stylesEntry = parts["word/styles.xml"] ?? parts["word\\styles.xml"];
  const xml = new TextDecoder().decode(docEntry);
  const stylesXml = stylesEntry
    ? new TextDecoder().decode(stylesEntry)
    : undefined;
  const outlineMap = buildStyleOutlineMap(stylesXml);
  const sections =
    structureMap?.sections ?? loadStructureMap("id").sections;

  const lines: string[] = [];
  for (const p of xml.matchAll(/<w:p\b[\s\S]*?<\/w:p>/g)) {
    const block = p[0];
    const style = /w:pStyle\s+w:val="([^"]+)"/.exec(block)?.[1] ?? "";
    const outlineOnP = /w:outlineLvl\s+w:val="(\d+)"/.exec(block);
    const texts = paragraphVisibleText(block);
    if (!texts.trim()) continue;
    let level = headingLevelForStyle(style, outlineMap);
    if (level == null && outlineOnP) {
      level = Number.parseInt(outlineOnP[1]!, 10) + 1;
    }
    const isBold = paragraphIsBold(block);
    // Soft breaks inside a paragraph become separate logical lines
    for (const chunk of texts.split(/\n/)) {
      const emitted = emitParagraphLines(
        chunk,
        style,
        level,
        isBold,
        sections,
      );
      for (const line of emitted) {
        if (line) lines.push(line);
      }
    }
  }
  return ensureJournalSection(lines.join("\n") + "\n");
}

function findMissingHeadings(
  plainText: string,
  map: StructureMap,
): MissingHeading[] {
  const located = locateStructureSections(plainText, map.sections);
  const missing: MissingHeading[] = [];
  for (const sec of map.sections) {
    if (!located.has(sec.key)) {
      missing.push({
        key: sec.key,
        id: sec.id,
        enTitle: sec.enTitle,
      });
    }
  }
  return missing;
}

export function convertDocxToObsTfMd(
  options: ConvertDocxOptions,
): ConvertDocxResult {
  const language = options.language ?? "id";
  const map = options.structureMap ?? loadStructureMap(language);
  const plainText = extractDocxPlainText(options.docxBytes, map);
  const missingHeadings = findMissingHeadings(plainText, map);
  const pdfOpts: ConvertPdfOptions = {
    language,
    storyNum: options.storyNum,
    pdfText: plainText,
    dcsReferenceMd: options.dcsReferenceMd,
    structureMap: map,
    scrubPageNumbers: false,
  };
  const converted = convertPdfTextToObsTfMd(pdfOpts);
  return {
    ...converted,
    missingHeadings,
    plainText,
  };
}
