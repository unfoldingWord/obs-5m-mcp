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

const SECTION_TITLE_RE =
  /Pengantar|Studi\s+Komunitas|Penafsiran|Interpretasi|Dialog|Percakapan|Refleksi|Praktik|Pelayanan|Penjangkauan|Kesimpulan|Naskah|Pemeriksaan|Teologis|Observasi|Pengamatan|Penerjemahan|Terjemahan|Diskur|Aktivitas|Pokok|Ayat|Rangkuman|Cerita\s+Alkitab|Kesaksian|Mengucapkan|Menggali|Menulis|Membaca|Mendiskusikan|Bertukar|Bernyanyi|Berdoa/i;

/**
 * Numbered lines that are real structure headings (not bible refs like
 * "1 Korintus 1:10-13" or quantities like "1.5 juta orang").
 */
export function isNumberedSectionHeading(text: string): boolean {
  const t = text.trim();
  if (/^\d{2}-\d{2}$/.test(t)) return false;
  if (/\d+:\d+/.test(t)) return false; // verse refs anywhere on the line
  if (/^\d+\.\d+\s+\S/.test(t)) {
    // Subsections (0.1, 1.4, 2.1, …): accept activity/structure titles;
    // reject quantity prose like "1.5 juta orang".
    if (/^\d+\.\d+\s+(?:juta|ribu|persen|%|orang|meter|km)\b/i.test(t)) {
      return false;
    }
    return true;
  }
  if (!/^[0-7]\s+\S/.test(t)) return false;
  return SECTION_TITLE_RE.test(t);
}

/**
 * Unnumbered Indonesian titles used when Heading styles were dropped but the
 * line is still bold (or short). Returns the structure-map id to prepend.
 */
export function inferUnnumberedSectionId(text: string): string | null {
  const t = text.trim();
  if (!t || t.length > 160) return null;
  if (/^\d+(?:\.\d+)?\b/.test(t)) return null; // already numbered
  if (/^Pokok Pikiran Utama\s*$/i.test(t)) return "0.1";
  if (/^Ayat Pengakuan Iman\s*$/i.test(t)) return "0.2";
  if (/^Rangkuman Metanarasi\s*$/i.test(t)) return "0.3";
  if (/^Cerita Alkitab(?:\s+Terbuka)?\s*:/i.test(t)) return "0.4";
  if (/^Studi Komunitas\s*:/i.test(t)) return "1";
  if (/^(?:Penafsiran|Interpretasi)\s+Alkitab/i.test(t)) return "2";
  if (/^Pertanyaan[- ]*pertanyaan\s+(?:Observasi|Pengamatan)\s*$/i.test(t)) {
    return "2.1";
  }
  if (/^Pertanyaan[- ]*pertanyaan\s+(?:Penerjemahan|Terjemahan)\s*$/i.test(t)) {
    return "2.2";
  }
  if (/^(?:Dialog|Percakapan)\s+Teologis/i.test(t)) return "3";
  // "Diskurus" appears as a typo in some Word files (e.g. story 7)
  if (/^Pertanyaan[- ]*pertanyaan\s+Diskur(?:sus|us)/i.test(t)) return "3.1";
  if (/^Pertanyaan[- ]*pertanyaan\s+Teologis/i.test(t)) return "3.2";
  if (/^Naskah Awal(?:\s+Terjemahan)?/i.test(t)) return "3.3";
  if (/^Refleksi Pribadi/i.test(t)) return "4";
  if (/^Refleksi Jurnal/i.test(t)) return "4.1";
  if (/^Pemeriksaan Tim/i.test(t)) return "4.2";
  if (/^Praktik Pelayanan/i.test(t)) return "5";
  if (/^Penjangkauan Misi/i.test(t)) return "6";
  if (/^Kesimpulan\s*$/i.test(t)) return "7";
  return null;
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
    if (isNumberedSectionHeading(t)) {
      return `${"#".repeat(level)} ${t}`;
    }
    // HeadingN + "1.1 …" activity lines: keep as headings even when the
    // activity title lacks a keyword cue (still reject verse citations).
    if (/^\d+\.\d+\s+\S/.test(t) && !/\d+:\d+/.test(t)) {
      return `${"#".repeat(level)} ${t}`;
    }
    const inferredId = inferUnnumberedSectionId(t);
    if (inferredId) {
      const lvl = levelForSectionId(inferredId, sections);
      if (t.startsWith(inferredId)) return `${"#".repeat(lvl)} ${t}`;
      return `${"#".repeat(lvl)} ${inferredId} ${t}`;
    }
    return t;
  }

  // Plain / bold fallback: numbered structure headings
  if (isNumberedSectionHeading(t)) {
    const id = /^(\d+(?:\.\d+)?)/.exec(t)?.[1] ?? "0";
    const lvl = levelForSectionId(id, sections);
    return `${"#".repeat(lvl)} ${t}`;
  }

  // Unnumbered titles (common when Heading styles were lost; require bold)
  const inferredId = inferUnnumberedSectionId(t);
  if (inferredId && isBold) {
    const lvl = levelForSectionId(inferredId, sections);
    // Prepend id so locateStructureSections can find the slot
    if (t.startsWith(inferredId)) {
      return `${"#".repeat(lvl)} ${t}`;
    }
    return `${"#".repeat(lvl)} ${inferredId} ${t}`;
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
  return lines.join("\n") + "\n";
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
