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
import { spaceMarkdownBlocks, unitForStory } from "./devotionalUnits.js";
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
  /** Override English-shape packaging (default on for language=id). */
  communityStudyPackaging?: "inline" | "transclusion";
  pageBreaks?: boolean;
  forcedDocTitle?: string;
  devotionalUnit?: number;
  /** English keeps the creedal reference on its own line for this story. */
  creedalReferenceOwnLine?: boolean;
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

/** One unzip per docx buffer (convert reads the same bytes several times). */
const unzipCache = new WeakMap<Uint8Array, Record<string, Uint8Array>>();
function unzipDocx(bytes: Uint8Array): Record<string, Uint8Array> {
  const hit = unzipCache.get(bytes);
  if (hit) return hit;
  const parts = unzipSync(bytes);
  unzipCache.set(bytes, parts);
  return parts;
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
    parts = unzipDocx(docxBytes);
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

/**
 * Paragraph properties WITHOUT the paragraph-mark run properties
 * (`w:pPr/w:rPr`): a bold pilcrow (story 50) does not make the text bold.
 */
function paragraphProps(pXml: string): string {
  const pPr = /<w:pPr\b[^>]*>([\s\S]*?)<\/w:pPr>/.exec(pXml)?.[1] ?? "";
  return pPr.replace(/<w:rPr\b[\s\S]*?<\/w:rPr>/g, "");
}

/** True when the paragraph's visible text is bold (pPr or every text run). */
function paragraphIsBold(pXml: string): boolean {
  const pPr = paragraphProps(pXml);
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
  const id = canonicalIdFromTitleText(text);
  // A dotted source number never names a major section: the study step
  // "1.4 Refleksi Pribadi (5–10 menit)" (story 21) is not "4 Refleksi Pribadi".
  const num = /^\s*(?:#{1,9}\s*)?(\d+(?:\.\d+)?)\s/.exec(text)?.[1];
  if (id && num?.includes(".") && !id.includes(".")) return null;
  return id;
}

function canonicalIdFromTitleText(text: string): string | null {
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
  // "Naskah asli" is a known typo for "Naskah awal" (story 40)
  if (/^Naskah (?:Awal|Asli)(?:\s+Terjemahan)?/i.test(t)) return "3.3";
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
  // Non-structure numbered heading (community activities, etc.) → always ###
  if (/^\d+\.\d+\s+\S/.test(t) && !/\d+\s*:\s*\d+/.test(t)) {
    const title = titleWithoutSectionNumber(t);
    return `### ${title}`;
  }
  if (isNumberedSectionHeading(t)) {
    const id = /^(\d+(?:\.\d+)?)/.exec(t)?.[1] ?? "0";
    const lvl = levelForSectionId(id, sections);
    return `${"#".repeat(lvl)} ${t}`;
  }
  return `${"#".repeat(fallbackLevel)} ${t}`;
}

function stripOuterBoldMarkers(text: string): string {
  // Whole-paragraph emphasis, optionally with trailing punctuation after the close mark
  // (Word sometimes yields `**1 Studi Komunitas…**.`).
  return text
    .replace(/^\*\*(.+?)\*\*([.,;:!?…]?)\s*$/s, "$1$2")
    .replace(/^\*(.+?)\*([.,;:!?…]?)\s*$/s, "$1$2")
    .trim();
}

/**
 * Heading cue text: drop emphasis marks that Word splits across runs
 * (`**5 ** **Praktik Pelayanan…**` → `5 Praktik Pelayanan…`).
 */
function plainHeadingCue(text: string): string {
  return stripOuterBoldMarkers(text)
    .replace(/\*+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function emitParagraph(
  text: string,
  style: string,
  level: number | null,
  isBold: boolean,
  sections: StructureSection[],
): string {
  // Strip a lone leading "*" left over from Word/markdown (story 33 etc.)
  let t = text.trim().replace(/^\*(?!\*)(?![^*]*\*)/, "").trim();
  if (!t) return "";
  if (/^(Title|Subtitle)$/i.test(style)) return stripOuterBoldMarkers(t);
  const plainForCue = plainHeadingCue(t);
  if (/^\d{2}-\d{2}$/.test(plainForCue)) return plainForCue;

  // Heading style: only known section headings become markdown headings.
  // Verse / body paragraphs wrongly tagged HeadingN stay as plain text.
  if (level != null) {
    if (
      isNumberedSectionHeading(plainForCue) ||
      canonicalSectionIdFromTitle(plainForCue)
    ) {
      return emitCanonicalHeading(plainForCue, level, sections);
    }
    // HeadingN + "1.1 …" activity lines: keep as headings even when the
    // activity title lacks a keyword cue (still reject verse citations).
    if (/^\d+\.\d+\s+\S/.test(plainForCue) && !/\d+\s*:\s*\d+/.test(plainForCue)) {
      return emitCanonicalHeading(plainForCue, level, sections);
    }
    // Heading4+ subheads inside drafting/checking/ministry (TX)
    if (level >= 4) {
      return `#### ${titleWithoutSectionNumber(plainForCue)}`;
    }
    return t;
  }

  // Plain / bold fallback: numbered structure headings
  if (isNumberedSectionHeading(plainForCue)) {
    return emitCanonicalHeading(plainForCue, 2, sections);
  }

  // Unnumbered titles (common when Heading styles were lost; require bold)
  const inferredId = inferUnnumberedSectionId(plainForCue);
  if (inferredId && isBold) {
    return emitCanonicalHeading(
      plainForCue,
      levelForSectionId(inferredId, sections),
      sections,
    );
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

function wItalicIsOn(tagXml: string): boolean {
  const m = /<w:i\b([^>]*?)\s*\/>/.exec(tagXml);
  if (!m) return false;
  const attrs = m[1] ?? "";
  const val = /\bw:val="([^"]*)"/i.exec(attrs)?.[1]?.toLowerCase();
  if (val === "0" || val === "false" || val === "off") return false;
  return true;
}

/**
 * Visible text with markdown emphasis from run properties (`**bold**`, `*italic*`).
 * Tabs → space; soft breaks → newline.
 */
function paragraphRichText(pXml: string): string {
  let out = "";
  // Open emphasis marks, outermost first ("**" bold, "*" italic). Closing a
  // mark closes only what was opened inside it, so an italic sentence with a
  // bold term stays `*… **term** …*` (one italic span).
  const stack: string[] = [];
  // Whitespace at a run edge is held back so emphasis marks hug the words
  // (`**term.** guidance`, never `**term. **guidance`).
  let pendingWs = "";
  const flushWs = () => {
    out += pendingWs;
    pendingWs = "";
  };
  const closeMarks = () => {
    while (stack.length) out += stack.pop();
    flushWs();
  };
  const setMarks = (wantBold: boolean, wantItalic: boolean) => {
    const want = (mark: string) => (mark === "**" ? wantBold : wantItalic);
    const firstUnwanted = stack.findIndex((m) => !want(m));
    if (firstUnwanted >= 0) {
      while (stack.length > firstUnwanted) out += stack.pop();
    }
    flushWs();
    if (wantBold && !stack.includes("**")) {
      out += "**";
      stack.push("**");
    }
    if (wantItalic && !stack.includes("*")) {
      out += "*";
      stack.push("*");
    }
  };

  for (const m of pXml.matchAll(/<w:r\b[\s\S]*?<\/w:r>/g)) {
    const piece = m[0]!;
    const rPr = /<w:rPr\b[^>]*>([\s\S]*?)<\/w:rPr>/.exec(piece)?.[1] ?? "";
    const isBold = xmlHasEnabledBold(rPr);
    const isItalic = [...rPr.matchAll(/<w:i\b[^>]*\/>/g)].some((x) =>
      wItalicIsOn(x[0]!),
    );
    let text = "";
    for (const tm of piece.matchAll(
      /<w:tab\b[^>]*\/>|<w:br\b[^>]*\/>|<w:t\b[^>]*>([^<]*)<\/w:t>/g,
    )) {
      const full = tm[0]!;
      if (full.startsWith("<w:tab")) text += " ";
      else if (full.startsWith("<w:br")) text += "\n";
      else text += decodeXmlEntities(tm[1] ?? "");
    }
    if (!text) continue;
    const chunks = text.split("\n");
    for (let i = 0; i < chunks.length; i++) {
      if (i > 0) {
        closeMarks();
        out += "\n";
      }
      const chunk = chunks[i]!;
      if (!chunk) continue;
      const edge = /^(\s*)([\s\S]*?)(\s*)$/.exec(chunk)!;
      pendingWs += edge[1]!;
      if (!edge[2]) continue; // whitespace-only run: no emphasis of its own
      setMarks(isBold, isItalic);
      out += edge[2]!;
      pendingWs = edge[3]!;
    }
  }
  closeMarks();
  const trimmed = out.trim();
  // Never wrap bare frame ids — parseFrameBlocks needs plain NN-NN lines.
  if (/^\d{2}-\d{2}$/.test(stripOuterBoldMarkers(trimmed))) {
    return stripOuterBoldMarkers(trimmed);
  }
  const pPr = paragraphProps(pXml);
  if (pPr && xmlHasEnabledBold(pPr) && !/\*\*/.test(out) && trimmed) {
    out = `**${trimmed}**`;
  }
  return out;
}

function paragraphHasNumPr(pXml: string): { numId: string } | null {
  if (!/<w:numPr\b/.test(pXml)) return null;
  const numId = /w:numId[^>]*w:val="([^"]+)"/.exec(pXml)?.[1] ?? "0";
  return { numId };
}

/** True when this paragraph text should become a structure/activity heading. */
function wouldEmitAsHeading(
  text: string,
  style: string,
  level: number | null,
  isBold: boolean,
  _sections: StructureSection[],
): boolean {
  const plain = plainHeadingCue(text);
  if (!plain) return false;
  if (/^(Title|Subtitle)$/i.test(style)) return false;
  if (/^\d{2}-\d{2}$/.test(plain)) return false;
  if (level != null) {
    if (isNumberedSectionHeading(plain) || canonicalSectionIdFromTitle(plain)) {
      return true;
    }
    if (/^\d+\.\d+\s+\S/.test(plain) && !/\d+\s*:\s*\d+/.test(plain)) {
      return true;
    }
    if (level >= 4) return true;
    return false;
  }
  if (isNumberedSectionHeading(plain)) return true;
  const inferred = inferUnnumberedSectionId(plain);
  if (inferred && isBold) return true;
  return false;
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
    parts = unzipDocx(docxBytes);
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
  const listCounters = new Map<string, number>();
  /** Structure id of the section being read (from the last canonical heading). */
  let currentSection = "";
  for (const p of xml.matchAll(/<w:p\b[\s\S]*?<\/w:p>/g)) {
    const block = p[0]!;
    const style = /w:pStyle\s+w:val="([^"]+)"/.exec(block)?.[1] ?? "";
    const outlineOnP = /w:outlineLvl\s+w:val="(\d+)"/.exec(block);
    const texts = paragraphRichText(block);
    if (!texts.trim()) continue;
    let level = headingLevelForStyle(style, outlineMap);
    if (level == null && outlineOnP) {
      level = Number.parseInt(outlineOnP[1]!, 10) + 1;
    }
    const isBold = paragraphIsBold(block);
    const numPr = paragraphHasNumPr(block);
    // Observation / translation questions: a Heading4+ style on a question or
    // a translation term is Word noise (story 42), not a subheading — only
    // the frame ids are headings there.
    const inQuestionSection =
      currentSection === "2.1" || currentSection === "2.2";
    if (
      level != null &&
      level >= 4 &&
      inQuestionSection &&
      !/^\d{2}-\d{2}\b/.test(plainHeadingCue(texts)) &&
      !wouldEmitAsHeadingIgnoringLevel4(texts)
    ) {
      level = null;
    }
    // Community study: Word marks verses / sentence frames only by a block
    // indent on both sides; English writes those as `>` quotes.
    const blockQuote =
      currentSection === "1" && !numPr && level == null && hasBlockIndent(block);
    // Soft breaks inside a paragraph become separate logical lines
    let afterFrameId = false;
    for (const chunk of texts.split(/\n/)) {
      let chunkText = chunk;
      // `23-08<br>Apa…?`: text after a bare frame id is body, not a heading
      const chunkLevel = afterFrameId ? null : level;
      if (
        numPr &&
        chunkText.trim() &&
        !wouldEmitAsHeading(chunkText, style, chunkLevel, isBold, sections) &&
        !/^\d+\.\s+/.test(plainHeadingCue(chunkText))
      ) {
        const n = (listCounters.get(numPr.numId) ?? 0) + 1;
        listCounters.set(numPr.numId, n);
        const trimmed = chunkText.trimStart();
        const leadWs = chunkText.slice(0, chunkText.length - trimmed.length);
        chunkText = `${leadWs}${n}. ${trimmed}`;
      }
      const emitted = emitParagraphLines(
        chunkText,
        style,
        chunkLevel,
        isBold,
        sections,
      );
      for (const line of emitted) {
        if (line) {
          lines.push(
            blockQuote && !/^#{1,9}\s/.test(line) ? `> ${line}` : line,
          );
          if (/^\d{2}-\d{2}$/.test(line)) afterFrameId = true;
          // Headings separate lists — avoid carrying a numId across sections
          // when Word reuses ids (or when tests share one id).
          if (/^#{1,9}\s+/.test(line)) {
            listCounters.clear();
            const id = /^#{1,9}\s+(\d(?:\.\d+)?)\s/.exec(line)?.[1];
            if (id && canonicalSectionIdFromTitle(line)) currentSection = id;
          }
        }
      }
    }
  }
  return ensureJournalSection(lines.join("\n") + "\n");
}

/**
 * Block indent used for quotes: `<w:ind w:left="480" w:right="480"/>` or a
 * left-only indent (`w:left="1440" w:firstLine="0"`), never a hanging
 * (list) indent.
 */
function hasBlockIndent(pXml: string): boolean {
  const pPr = /<w:pPr\b[^>]*>([\s\S]*?)<\/w:pPr>/.exec(pXml)?.[1] ?? "";
  const ind = /<w:ind\b([^>]*)\/>/.exec(pPr)?.[1] ?? "";
  const val = (name: string) =>
    Number.parseInt(new RegExp(`w:${name}="(-?\\d+)"`).exec(ind)?.[1] ?? "0", 10);
  if (val("hanging") > 0) return false;
  const left = val("left") || val("start");
  if (left >= 480) return true;
  if (left >= 360) {
    // Small indents are also used on instructions (47 "Ayat di bawah ini…"):
    // only verses (leading verse number / quote mark / `Kitab 1:2` ending)
    // and open sentence frames (`…` / `...`) count as quotes there.
    const text = normalizeCoverageText(paragraphVisibleText(pXml));
    return (
      /^(?:\d+(?::\d+)?\s|[“"])/.test(text) ||
      /\d+\s*:\s*\d+[\d\-–,.\s]*$/.test(text) ||
      /(?:\.\.\.|…)$/.test(text)
    );
  }
  // Sentence frames indented by a first-line indent or a leading tab (45)
  if (val("firstLine") >= 720) return true;
  const body = pXml.replace(/<w:pPr\b[\s\S]*?<\/w:pPr>/, "");
  return /^(?:(?!<w:t\b)[\s\S])*?<w:tab\/>/.test(body);
}

/** Section/activity headings that must stay headings even inside 2.1/2.2. */
function wouldEmitAsHeadingIgnoringLevel4(text: string): boolean {
  const plain = plainHeadingCue(text);
  return isNumberedSectionHeading(plain) || canonicalSectionIdFromTitle(plain) != null;
}

const BRAND_TITLE_RE = /^(?:Cerita Alkitab Terbuka|A?lkitab Bergambar(?: Untuk Semua)?)$/i;

/**
 * Story title for the front-matter `subtitle:` (English: `subtitle: The
 * Creation`). The docx header's second line (Subtitle style, or the first
 * line after the brand Title), else the text after `0.4 Cerita Alkitab
 * (Terbuka):`. A leading story number (`12. `) is dropped.
 */
export function docxStoryTitle(docxBytes: Uint8Array): string | null {
  let parts: Record<string, Uint8Array>;
  try {
    parts = unzipDocx(docxBytes);
  } catch {
    return null;
  }
  const docEntry = parts["word/document.xml"] ?? parts["word\\document.xml"];
  if (!docEntry) return null;
  const xml = new TextDecoder().decode(docEntry);
  const clean = (t: string) =>
    normalizeCoverageText(t)
      .replace(/\*+/g, "")
      .replace(/^\d{1,2}\.\s+/, "")
      .trim();
  let headerLine: string | null = null;
  let fromStoryHeading: string | null = null;
  let inHeader = true;
  for (const p of xml.matchAll(/<w:p\b[\s\S]*?<\/w:p>/g)) {
    const block = p[0]!;
    const text = clean(paragraphVisibleText(block));
    if (!text) continue;
    const style = /w:pStyle\s+w:val="([^"]+)"/.exec(block)?.[1] ?? "";
    if (inHeader) {
      if (/^(?:0\s+)?Pengantar$/i.test(text)) {
        inHeader = false;
      } else if (/^Subtitle$/i.test(style)) {
        headerLine ??= text;
      } else if (!/^Title$/i.test(style) && !BRAND_TITLE_RE.test(text)) {
        headerLine ??= text;
      }
    }
    const story = /^(?:0\.4\s+)?Cerita Alkitab(?:\s+Terbuka)?\s*:\s*(.+)$/i.exec(
      text,
    );
    if (story && !fromStoryHeading) {
      fromStoryHeading = story[1]!.trim();
      break;
    }
  }
  // English `subtitle:` always equals the `### Open Bible Story: …` title, so
  // the 0.4 heading wins; the header line is only a fallback (review 5).
  return fromStoryHeading || headerLine;
}

/** Known shared-section subheadings (English `####` positions). */
const TX_SUBHEADS: RegExp[] = [
  /^Membuat Pertanyaan Pemeriksaan$/i,
  /^Contoh Pertanyaan (?:Penerjemahan|Pemeriksaan) \d+$/i,
  /^Pendekatan Pemeriksaan$/i,
  /^Mencatat Umpan Balik(?:\/Masukan)?$/i,
  /^Diskusikan dan Revisi$/i,
  /^Mencatat Keputusan Terjemahan$/i,
  /^Membuat Naskah Awal Terjemahan$/i,
  /^Menyusun Rangkuman Refleksi$/i,
  /^Pertanyaan-Pertanyaan (?:Pemeriksaan|Pengecekan) Tim$/i,
];

/** Bold field labels of the ministry/missional blocks (English `**Label**:`). */
const TX_LABEL_RE =
  /^(?:\*\*)?((?:Persiapan|Penerapan|Refleksi) (?:Pelayanan|Kesaksian))(?:\*\*)?\s*:\s*(?:\*\*)?\s*/i;


/**
 * Shared transclusion (drafting/checking/ministry/missional/conclusion):
 * restore the English `####` subheads and `**Label**:` fields that Word
 * only styled as italic/plain, then space blocks like English.
 */
export function normalizeSharedTransclusion(md: string): string {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const out = lines.map((line) => {
    const t = line.trim();
    if (!t || /^#{1,9}\s/.test(t)) return line;
    const bare = t
      .replace(/^\*{1,2}(.+?)\*{1,2}$/, "$1")
      .replace(/:\s*$/, "")
      .trim();
    if (bare.length <= 60 && TX_SUBHEADS.some((re) => re.test(bare))) {
      return `#### ${bare}`;
    }
    const label = TX_LABEL_RE.exec(t);
    if (label) {
      return `**${label[1]}**: ${t.slice(label[0].length)}`;
    }
    // English: "**Example Sentences That Help…**" is its own paragraph
    const example = /^\*\*(Contoh Kalimat[^*]*?)\.?\*\*\.?\s+(\S.*)$/.exec(t);
    if (example) return `**${example[1]}**\n${example[2]}`;
    // `*…anda*.` → `*…anda.*` (period inside the italic sentence)
    if (/^\*[^*]/.test(t) && /[^*]\*\.$/.test(t)) {
      return `${t.slice(0, -2)}.*`;
    }
    // The Word text starts this instruction with a literal "*" (stripped as
    // a dangling mark); English shows it italic like the two before it.
    if (/^Perbarui keputusan penerjemahan\b[^*]*$/.test(t)) return `*${t}*`;
    return line;
  });
  return `${spaceMarkdownBlocks(out.join("\n")).trim()}\n`;
}

/** Emphasis spans: bold pairs + italic pairs (each counts once). */
function formatScore(md: string): number {
  const bold = (md.match(/\*\*/g) ?? []).length / 2;
  const italic = (md.replace(/\*\*/g, "").match(/\*/g) ?? []).length / 2;
  return bold + italic;
}

function wordKey(md: string): string[] {
  return md
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter(Boolean);
}

/** Dice similarity on word bags (formatting marks ignored). */
export function wordDice(a: string, b: string): number {
  const ta = wordKey(a);
  const tb = wordKey(b);
  if (!ta.length && !tb.length) return 1;
  const bag = new Map<string, number>();
  for (const w of ta) bag.set(w, (bag.get(w) ?? 0) + 1);
  let inter = 0;
  for (const w of tb) {
    const n = bag.get(w) ?? 0;
    if (n > 0) {
      inter += 1;
      bag.set(w, n - 1);
    }
  }
  return (2 * inter) / (ta.length + tb.length);
}

/**
 * Shared transclusion text from the per-story variants: the majority text,
 * then — among variants with the same words (Dice ≥ 0.99) — the one that
 * kept the most Word emphasis (bold terms / italic instructions like
 * English). Story 1's Word file lost the bold that stories 2 and 30 keep.
 */
export function pickSharedVariant(variants: string[]): string {
  const norm = variants.map((v) => v.replace(/\r\n/g, "\n"));
  const counts = new Map<string, number>();
  for (const v of norm) counts.set(v, (counts.get(v) ?? 0) + 1);
  let majority = norm[0]!;
  for (const [text, n] of counts) {
    const best = counts.get(majority)!;
    if (n > best || (n === best && text.length > majority.length)) {
      majority = text;
    }
  }
  let pick = majority;
  for (const [v, n] of counts) {
    if (wordDice(v, majority) < 0.99) continue;
    const better =
      formatScore(v) > formatScore(pick) ||
      (formatScore(v) === formatScore(pick) && n > counts.get(pick)!);
    if (better) pick = v;
  }
  return pick;
}

/**
 * Visible text of every paragraph Word marks as a quote (block indent, not a
 * list): what may legitimately become a `>` line in a Community Study.
 */
export function docxQuoteSources(docxBytes: Uint8Array): string[] {
  let parts: Record<string, Uint8Array>;
  try {
    parts = unzipDocx(docxBytes);
  } catch {
    return [];
  }
  const docEntry = parts["word/document.xml"] ?? parts["word\\document.xml"];
  if (!docEntry) return [];
  const xml = new TextDecoder().decode(docEntry);
  const out: string[] = [];
  for (const p of xml.matchAll(/<w:p\b[\s\S]*?<\/w:p>/g)) {
    const block = p[0]!;
    if (paragraphHasNumPr(block) || !hasBlockIndent(block)) continue;
    const text = normalizeCoverageText(paragraphVisibleText(block));
    if (text) out.push(text);
  }
  return out;
}

/**
 * Creedal verse with its reference on its own line, as English does for
 * stories 13, 15–18, 20–24, 26, 30, 33–35 (`…all of it.\nJames 2:10`).
 * The Word files keep both on one line; only the line break changes.
 */
export function splitCreedalReference(md: string): string {
  return md.replace(
    /^(###\s+Ayat Pengakuan Iman[^\n]*\n)([^\n]+)$/m,
    (whole, heading: string, line: string) => {
      const m =
        /^(.*?\S)\s+(\(?(?:\d\s)?\p{Lu}[\p{L}-]*(?:\s+\p{Lu}[\p{L}-]*)*\s+\d+\s*:\s*\d+[\d\s\-–,.:;]*\)?)$/u.exec(
          line,
        );
      return m ? `${heading}${m[1]}\n${m[2]}` : whole;
    },
  );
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

/**
 * T-086 (correction 1, item 9): a reduplication split by «- » in a heading
 * («Pertanyaan- Pertanyaan», stories 8, 45, 46, 48) is joined. Only heading
 * lines and only same-root words: «Guru- Meninggalkan» (a dash) is left for review.
 */
export function fixHeadingHyphenSpace(md: string): string {
  return md
    .split("\n")
    .map((line) =>
      /^#{1,9}\s/.test(line)
        ? line.replace(/(\p{L}+)-\s+(\p{L}+)/gu, (m, a: string, b: string) =>
            a.toLowerCase() === b.toLowerCase() ? `${a}-${b}` : m,
          )
        : line,
    )
    .join("\n");
}

export function convertDocxToObsTfMd(
  options: ConvertDocxOptions,
): ConvertDocxResult {
  const language = options.language ?? "id";
  const map = options.structureMap ?? loadStructureMap(language);
  const plainText = extractDocxPlainText(options.docxBytes, map);
  const missingHeadings = findMissingHeadings(plainText, map);
  const englishShape = language === "id";
  const packaging =
    options.communityStudyPackaging ??
    (englishShape ? "transclusion" : "inline");
  const unit =
    options.devotionalUnit ??
    (packaging === "transclusion" ? unitForStory(options.storyNum) : null);
  const pdfOpts: ConvertPdfOptions = {
    language,
    storyNum: options.storyNum,
    pdfText: plainText,
    dcsReferenceMd: options.dcsReferenceMd,
    structureMap: map,
    scrubPageNumbers: false,
    communityStudyPackaging: packaging,
    pageBreaks: options.pageBreaks ?? englishShape,
    forcedDocTitle:
      options.forcedDocTitle ??
      (englishShape ? "Cerita Alkitab Terbuka" : undefined),
    devotionalUnit: unit ?? undefined,
    forcedSubtitle: docxStoryTitle(options.docxBytes) ?? undefined,
    sourceKind: "docx",
  };
  const converted = convertPdfTextToObsTfMd(pdfOpts);
  const transclusions: Record<string, string> = {};
  for (const [file, body] of Object.entries(converted.transclusions)) {
    transclusions[file] = normalizeSharedTransclusion(body);
  }
  return {
    ...converted,
    storyMarkdown: fixHeadingHyphenSpace(
      options.creedalReferenceOwnLine
        ? splitCreedalReference(converted.storyMarkdown)
        : converted.storyMarkdown,
    ),
    ...(converted.communityStudyMarkdown
      ? { communityStudyMarkdown: fixHeadingHyphenSpace(converted.communityStudyMarkdown) }
      : {}),
    transclusions,
    missingHeadings,
    plainText,
  };
}
