/**
 * Convert extracted PDF plain text / font-aware plain MD → en_obs_tf-shaped markdown.
 */

import {
  cueRegex,
  loadStructureMap,
  type StructureCueKey,
  type StructureMap,
  type StructureMapCues,
} from "./structureMap.js";
import {
  bodyBetweenLocated,
  headingFromLocated,
  locateStructureSections,
  stripSectionIdsFromHeadings,
  type LocatedSection,
} from "./sectionLocator.js";
import {
  buildCommunityStudySection,
  communityStudyTransclusionLink,
  PAGE_BREAK,
} from "./devotionalUnits.js";

export interface ConvertPdfOptions {
  language?: string;
  storyNum: number;
  pdfText: string;
  /** Optional DCS en_obs_tf markdown for frame/image hints */
  dcsReferenceMd?: string;
  structureMap?: StructureMap;
  /**
   * Strip bare / trailing page numbers (PDF noise). Default true.
   * Docx input has no page-number artifacts; leave false so trailing
   * digits in headings/body (e.g. "Aktivitas 4", "Kejadian 1") survive.
   */
  scrubPageNumbers?: boolean;
  /**
   * When `transclusion`, Community Study is returned separately and the story
   * gets `![[obs-devotionals-unit-N#…]]` (English shape). Default `inline`
   * keeps PDF-pipeline behavior.
   */
  communityStudyPackaging?: "inline" | "transclusion";
  /** Unit number for obs-devotionals-unit-N (required when packaging=transclusion). */
  devotionalUnit?: number;
  /** Force front-matter title (Indonesian docx → "Cerita Alkitab Terbuka"). */
  forcedDocTitle?: string;
  /** Insert `<!-- page break -->` at English skeleton positions. */
  pageBreaks?: boolean;
  /** Front-matter subtitle (story title) when the caller knows it (docx). */
  forcedSubtitle?: string;
  /**
   * `docx`: one source paragraph per line with real emphasis, so paragraph
   * structure, bold terms and Heading-styled discourse questions can be
   * trusted. Default `pdf` keeps the PDF pipeline unchanged.
   */
  sourceKind?: "pdf" | "docx";
}

export interface ConvertPdfResult {
  storyMarkdown: string;
  transclusions: Record<string, string>;
  subtitle: string;
  storyNum: number;
  language: string;
  /** Present when communityStudyPackaging === "transclusion". */
  communityStudyMarkdown?: string;
  communityStudyAnchor?: string;
}

type CueKey = StructureCueKey;

/** Language-aware boilerplate when PDF section blurbs cannot be sliced. */
const FALLBACKS = {
  en: {
    docTitle: "Open Bible Stories",
    observationIntro:
      "Answer the following observation questions to gain a basic understanding of the story. Read the story as a community and answer these questions as a group.",
    translationIntro:
      "Use the following translation questions to understand specific details of the passage. Discuss how you might translate these specific elements of the story.",
    discourseIntro:
      "Use the following discourse questions to understand the meaning of the story. Pay attention to how the story itself addresses each question or theme.",
    biblicalIntro:
      "After reading the crafted biblical story, answer the following questions to familiarize yourself with the details of the story.",
    theologicalIntro:
      "Take time to explore the meaning of this story together as a community. Use the following discussions as a way to grasp what truth the story teaches.",
    personalReflectionIntro:
      "Take a moment to allow this story to evaluate your own life and to consider how God would have you respond.",
    headings: {
      intro: "Introduction",
      keyIdea: "Key Idea",
      creedalVerse: "Creedal Verse",
      metanarrative: "Metanarrative Summary",
      storyFrames: "Open Bible Story",
      biblicalInterpretation:
        "Biblical Interpretation: Observing the Details of the Story",
      observation: "Observation Questions",
      translation: "Translation Questions",
      theologicalDialogue:
        "Theological Dialogue: Discussing the Meaning of the Story",
      discourse: "Discourse Questions",
      theological: "Theological Questions",
      personalReflection:
        "Personal Reflection: Following the Teaching of the Story",
      journal: "Journal Reflection",
      drafting: "Movement 2 Drafting",
      checking: "Movement 3 Checking",
      ministry: "Ministry Practice",
      missional: "Missional Outreach",
      conclusion: "Conclusion",
      communityStudy: "Community Study",
    },
  },
  id: {
    docTitle: "Cerita Alkitab Terbuka",
    observationIntro:
      "Jawablah pertanyaan-pertanyaan observasi berikut untuk memahami dasar cerita. Bacalah cerita bersama komunitas dan jawab pertanyaan-pertanyaan ini sebagai kelompok.",
    translationIntro:
      "Gunakan pertanyaan-pertanyaan penerjemahan berikut untuk memahami detail spesifik dari bagian ini. Diskusikan bagaimana Anda mungkin menerjemahkan unsur-unsur khusus dari cerita.",
    discourseIntro:
      "Gunakan pertanyaan-pertanyaan diskursus berikut untuk memahami makna cerita. Perhatikan bagaimana cerita itu sendiri menangani setiap pertanyaan atau tema.",
    biblicalIntro:
      "Setelah membaca cerita Alkitab yang disusun, jawablah pertanyaan-pertanyaan berikut untuk mengenal detail cerita.",
    theologicalIntro:
      "Luangkan waktu untuk menjelajahi makna cerita ini bersama sebagai komunitas. Gunakan diskusi berikut untuk memahami kebenaran yang diajarkan cerita.",
    personalReflectionIntro:
      "Luangkan waktu sejenak agar cerita ini mengevaluasi hidup Anda sendiri dan pertimbangkan bagaimana Allah ingin Anda merespons.",
    headings: {
      intro: "Pengantar",
      keyIdea: "Pokok Pikiran Utama",
      creedalVerse: "Ayat Pengakuan Iman",
      metanarrative: "Rangkuman Metanarasi",
      storyFrames: "Cerita Alkitab Terbuka",
      biblicalInterpretation: "Penafsiran Alkitabiah: Mengamati Detail Cerita",
      observation: "Pertanyaan-Pertanyaan Observasi",
      translation: "Pertanyaan-Pertanyaan Penerjemahan",
      theologicalDialogue: "Dialog Teologis: Membahas Makna dari Cerita",
      discourse: "Pertanyaan-pertanyaan Diskursus",
      theological: "Pertanyaan-pertanyaan Teologis",
      personalReflection: "Refleksi Pribadi: Mengikuti Pengajaran dari Cerita",
      journal: "Refleksi Jurnal",
      drafting: "Naskah Awal Terjemahan",
      checking: "Pemeriksaan Tim",
      ministry: "Praktik Pelayanan",
      missional: "Penjangkauan Misi",
      conclusion: "Kesimpulan",
      communityStudy: "Studi Komunitas",
    },
  },
} as const;

type FallbackPack = (typeof FALLBACKS)[keyof typeof FALLBACKS];

function fallbacksFor(language: string): FallbackPack {
  return language === "id" ? FALLBACKS.id : FALLBACKS.en;
}

/**
 * Front-matter scalar: plain when YAML reads it back unchanged (English
 * `subtitle: The Creation`), otherwise a double-quoted (JSON-compatible) string.
 */
export function yamlScalar(value: string): string {
  const v = value.replace(/\s+/g, " ").trim();
  const plainSafe =
    v.length > 0 &&
    !/^[-?:,[\]{}#&*!|>'"%@`]/.test(v) &&
    !/:\s|:$|\s#/.test(v) &&
    !/^(?:true|false|yes|no|on|off|null|~|[-+]?\d[\d_.,eE+-]*)$/i.test(v) &&
    !/[\u0000-\u001f\\]/.test(v);
  return plainSafe ? v : JSON.stringify(v);
}

/** Strip YAML frontmatter from font-aware plain MD inputs. */
export function stripYamlFrontmatter(md: string): string {
  const text = md.replace(/^\uFEFF/, "");
  if (!text.startsWith("---")) return text;
  const end = text.indexOf("\n---", 3);
  if (end < 0) return text;
  return text.slice(end + 4).replace(/^\s*\n/, "");
}

/**
 * Remove PDF page-number noise: bare lines (`8`) and trailing line-end
 * numbers (`…keluarganya. 8`) so they cannot collide with structure cues
 * or pollute content coverage windows.
 */
export function scrubBarePageNumbers(text: string): string {
  return text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.replace(/\s+\d{1,3}\s*$/u, "").trimEnd())
    .filter((line) => !/^\s*\d{1,3}\s*$/u.test(line))
    .join("\n");
}

function sliceByCues(
  text: string,
  cues: StructureMapCues,
  start: CueKey,
  end?: CueKey | CueKey[],
): string {
  const startRe = cueRegex(cues[start]);
  const startMatch = startRe.exec(text);
  if (!startMatch || startMatch.index === undefined) return "";
  // Skip remainder of the heading line (e.g. " Alkitabiah: …") so body starts clean
  let from = startMatch.index + startMatch[0].length;
  const nl = text.indexOf("\n", from);
  if (nl >= from) from = nl + 1;
  let to = text.length;
  if (end) {
    const ends = Array.isArray(end) ? end : [end];
    let best: number | null = null;
    const rest = text.slice(from);
    for (const e of ends) {
      const endRe = cueRegex(cues[e]);
      const endMatch = endRe.exec(rest);
      if (endMatch && endMatch.index !== undefined) {
        if (best === null || endMatch.index < best) best = endMatch.index;
      }
    }
    if (best !== null) to = from + best;
  }
  return text.slice(from, to).trim();
}

function firstLineMatch(text: string, cue: string): string | null {
  const m = cueRegex(cue).exec(text);
  if (!m) return null;
  const lineStart = text.lastIndexOf("\n", m.index) + 1;
  const lineEnd = text.indexOf("\n", m.index);
  return text.slice(lineStart, lineEnd < 0 ? undefined : lineEnd).trim();
}

function reflow(text: string): string {
  return text
    .replace(/\r\n/g, "\n")
    // Join soft-wrapped hyphens / frame ids across line breaks
    .replace(/(\d{2})-\s*\n\s*(\d{2})/g, "$1-$2")
    .replace(/([A-Za-zÀ-ÿ])-\s*\n\s*([A-Za-zÀ-ÿ])/g, "$1-$2")
    .replace(/(ke)-\s*\n\s*(\d)/gi, "$1-$2")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .join(" ")
    .replace(/\s+/g, " ")
    .replace(/(\d{2})-\s+(\d{2})/g, "$1-$2")
    .replace(/(ke)-\s+(\d)/gi, "$1-$2")
    .trim();
}

function stripMdHeadingMarks(line: string): string {
  return line.replace(/^#{1,6}\s*/, "").trim();
}

/**
 * Locate a section by its PDF number (via cue), then emit the PDF's own
 * heading text at the given markdown level. Falls back to a language-local
 * label only when the numbered heading is missing.
 */
function headingFromCue(
  text: string,
  cue: string,
  level: number,
  fallback: string,
): string {
  const line = firstLineMatch(text, cue);
  if (!line) return `${"#".repeat(level)} ${fallback}`;
  const clean = stripMdHeadingMarks(line).replace(/\s+/g, " ").trim();
  return `${"#".repeat(level)} ${clean || fallback}`;
}

function extractDocTitle(text: string, language = "en"): string {
  // Prefer brand / series title (allow source typo "lkitab" without leading A;
  // ignore accidental **bold** wrappers from Word pPr).
  const brand =
    /^(?:#{1,6}\s*)?(?:\*\*)?(Cerita Alkitab Terbuka|A?lkitab Bergambar(?: Untuk Semua)?)(?:\*\*)?\s*$/im.exec(
      text,
    );
  if (brand?.[1]?.trim()) return brand[1].trim();

  // Do not take "# Studi Komunitas…" / community study as the document title
  const md = /^#\s+(.+)$/m.exec(text);
  if (
    md?.[1]?.trim() &&
    !/mengajarkan|Studi\s+Komunitas|Community\s+Study/i.test(md[1])
  ) {
    return md[1].trim();
  }

  for (const line of text.split("\n").map((l) => l.trim()).filter(Boolean)) {
    if (/^(?:\d+(?:\.\d+)?\b|#)/.test(line)) continue;
    if (/Cerita Alkitab Terbuka|A?lkitab Bergambar/i.test(line)) return line;
    // Skip key-idea / body sentences mistaken for titles
    if (/mengajarkan|berikut|cerita tentang|Studi\s+Komunitas/i.test(line)) {
      continue;
    }
    if (line.length >= 8 && line.length <= 60 && !/[.!?]$/.test(line)) {
      return line;
    }
  }
  return fallbacksFor(language).docTitle;
}

function extractSubtitle(
  text: string,
  cues: StructureMapCues,
  located?: Map<string, LocatedSection>,
): string {
  // Prefer the cover/story number line ("14. Mengembara…") — section 0.4
  // headings sometimes have PDF typos (e.g. Mengambara vs Mengembara).
  const numbered = /^(?:#{1,6}\s*)?\d{1,2}\.\s+(.+)$/m.exec(text);
  if (
    numbered?.[1] &&
    !/mengajarkan/i.test(numbered[1]) &&
    numbered[1].length <= 80
  ) {
    return numbered[1].trim();
  }
  const storyTitle = located?.get("storyFrames")?.sourceTitle;
  const storyLine = storyTitle || firstLineMatch(text, cues.storyFrames);
  if (storyLine) {
    const clean = stripMdHeadingMarks(storyLine);
    const m = /Cerita Alkitab(?:\s+Terbuka)?:\s*(.+)$/i.exec(clean);
    if (m) return m[1].trim();
  }
  // Font-aware plain MD often has "## Penciptaan" near the top
  const headingTitle = /^##\s+(?!0\b)(.+)$/m.exec(text);
  if (
    headingTitle?.[1] &&
    !/Cerita Alkitab|Alkitab Bergambar/i.test(headingTitle[1])
  ) {
    return headingTitle[1].trim();
  }
  const lines = text
    .split(/\n/)
    .map((l) => stripMdHeadingMarks(l.trim()))
    .filter(Boolean);
  if (lines[1] && !/^\d/.test(lines[1])) return lines[1];
  return "OBS Story";
}

function extractBibleSource(frameSection: string): string | null {
  const m =
    /Sebuah [Cc]erita Alkitab dari:\s*(.+)$/im.exec(frameSection) ||
    /A Bible story from:\s*(.+)$/im.exec(frameSection);
  return m ? m[1].trim().replace(/\*+$/, "").trim() : null;
}

/**
 * Docx reference line with the source wording (`Sebuah Cerita…`, `Cerita…`,
 * `Kisah Alkitab dari:`), emphasis and a trailing period removed.
 */
function extractDocxBibleLine(frameSection: string): string | null {
  const m =
    /^\**\s*((?:Sebuah\s+)?(?:Cerita|Kisah)\s+Alkitab\s+dari:)\s*(.+?)\s*$/im.exec(
      frameSection,
    );
  if (!m) return null;
  const ref = m[2]!.replace(/\*+/g, "").replace(/\.\s*$/, "").trim();
  return ref ? `${m[1]!.replace(/\s+/g, " ")} ${ref}` : null;
}

/** Strip the reference line (and anything after it) from frame text. */
const DOCX_BIBLE_LINE_RE =
  /\**\s*(?:Sebuah\s+)?(?:Cerita|Kisah)\s+Alkitab\s+dari:[\s\S]*$/i;

function extractCommunityTitle(
  text: string,
  cues: StructureMapCues,
  dcsMd?: string,
  located?: Map<string, LocatedSection>,
): string {
  // Prefer PDF/source heading (text after section id); DCS EN title last resort
  const line =
    located?.get("communityStudy")?.sourceTitle ||
    firstLineMatch(text, cues.communityStudy);
  if (line) {
    const clean = stripMdHeadingMarks(line)
      .replace(/^1\s+Studi Komunitas:\s*/i, "")
      .replace(/\s+/g, " ")
      .trim();
    if (clean) return clean;
  }
  return communityTitleFromDcs(dcsMd) || "Community Study";
}

function cleanCommunityBody(body: string): string {
  return body
    .replace(/^[:\s]*Praktik[^\n]*\n?/i, "")
    .replace(/^#{1,6}\s*1\s+Studi Komunitas:[^\n]*\n?/i, "")
    .trim();
}

interface FrameBlock {
  id: string;
  index: number;
  text: string;
  /** Source paragraphs (docx: one per line). */
  paragraphs: string[];
}

function frameMarkerRegex(storyNum: number): RegExp {
  const pad = String(storyNum).padStart(2, "0");
  // bare 01-01 or markdown **01-01** / *01-01*
  return new RegExp(
    `^(?:\\*\\*|\\*)?${pad}-(\\d{2})(?:\\*\\*|\\*)?\\s*$`,
    "gm",
  );
}

function parseFrameBlocks(
  section: string,
  storyNum: number,
  docx = false,
): FrameBlock[] {
  const pad = String(storyNum).padStart(2, "0");
  const re = frameMarkerRegex(storyNum);
  const matches = [...section.matchAll(re)];
  const frames: FrameBlock[] = [];
  for (let i = 0; i < matches.length; i++) {
    const m = matches[i]!;
    const index = Number.parseInt(m[1]!, 10);
    const start = (m.index ?? 0) + m[0].length;
    const end =
      i + 1 < matches.length
        ? (matches[i + 1]!.index ?? section.length)
        : section.length;
    let body = section.slice(start, end).trim();
    body = body
      .replace(docx ? DOCX_BIBLE_LINE_RE : /Sebuah [Cc]erita Alkitab dari:[\s\S]*$/i, "")
      .replace(/A Bible story from:[\s\S]*$/i, "")
      .trim();
    if (frames.some((f) => f.index === index)) continue;
    frames.push({
      id: `${pad}-${String(index).padStart(2, "0")}`,
      index,
      text: reflow(body),
      paragraphs: body
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean),
    });
  }
  return frames;
}

/** Prefatory blurb before the first frame marker in a section. */
function sectionIntroBeforeFrames(
  section: string,
  storyNum: number,
  fallback: string,
): string {
  const re = frameMarkerRegex(storyNum);
  re.lastIndex = 0;
  const m = re.exec(section);
  const preface = (m?.index !== undefined ? section.slice(0, m.index) : section)
    .trim();
  const cleaned = reflow(preface);
  if (cleaned && cleaned.length > 20 && cleaned.length < 500) return cleaned;
  return fallback;
}

function parseObservationMd(
  section: string,
  storyNum: number,
  heading = "### Observation Questions",
  language = "en",
  docx = false,
): string {
  const pad = String(storyNum).padStart(2, "0");
  const re = frameMarkerRegex(storyNum);
  const matches = [...section.matchAll(re)];
  if (!matches.length) return "";

  const intro = sectionIntroBeforeFrames(
    section,
    storyNum,
    fallbacksFor(language).observationIntro,
  );

  // Docx: English line format — heading then intro, `#### NN-NN  ` (hard
  // break) directly followed by `question  ` / answer pairs.
  const parts: string[] = docx ? [heading, intro, ""] : [heading, "", intro, ""];

  for (let i = 0; i < matches.length; i++) {
    const m = matches[i]!;
    const id = `${pad}-${m[1]}`;
    const start = (m.index ?? 0) + m[0].length;
    const end =
      i + 1 < matches.length
        ? (matches[i + 1]!.index ?? section.length)
        : section.length;
    const body = section.slice(start, end).trim();
    const qa = docx ? pairDocxQuestionsAnswers(body) : pairQuestionsAnswers(body);
    if (docx) parts.push(`#### ${id}  `);
    else parts.push(`#### ${id}`, "");
    if (!qa.length && body) {
      parts.push(reflow(body), "");
    } else {
      for (const { question, answer } of qa) {
        if (docx) {
          parts.push(`${question}  `);
          if (answer) parts.push(answer);
          parts.push("");
        } else {
          parts.push(question, answer, "");
        }
      }
    }
  }
  return parts.join("\n");
}

/**
 * Pair observation Q&A from frame body text.
 *
 * Important: do NOT scan `/[^?]+?\?/g` on a fully reflowed single line —
 * after the first "?", the next match starts at the answer and swallows
 * "answer + next question" until the following "?", dropping the first Q
 * (empty answer) and corrupting the second.
 *
 * Instead, soft-join wrapped lines into paragraphs, then treat each
 * paragraph ending in "?" as a full question and the following non-?
 * paragraph(s) as its answer. Never start a question at mid-phrase
 * Apa/Apakah (that truncated "Kehidupan seperti apa…", "Ke mana…").
 */
function pairQuestionsAnswers(
  body: string,
): Array<{ question: string; answer: string }> {
  const paragraphs = softJoinParagraphs(body);
  if (!paragraphs.length) return [];

  const items: Array<{ question: string; answer: string }> = [];
  let question: string | null = null;
  let answerParts: string[] = [];

  const flush = () => {
    // Keep questions even without an answer — a following "?" line (glued
    // Q+A in Word) used to drop the previous question entirely.
    if (question) {
      items.push({
        question,
        answer: answerParts.join(" ").replace(/\s+/g, " ").trim(),
      });
    }
    question = null;
    answerParts = [];
  };

  for (const p of paragraphs) {
    if (p.endsWith("?")) {
      flush();
      question = p;
    } else if (question) {
      answerParts.push(p);
    } else {
      // Word often glues "Question? Answer." onto one line ending in "."
      const glued = /^(.+\?)\s+(.+)$/u.exec(p);
      if (glued) {
        flush();
        items.push({
          question: glued[1]!.trim(),
          answer: glued[2]!.trim(),
        });
      }
    }
  }
  flush();
  return items;
}

/**
 * Docx observation Q&A: one Word paragraph per line, so lines are never
 * soft-joined (story 40: an answer without a final period swallowed the next
 * question). `Question?Answer` glued without a space is split.
 */
function pairDocxQuestionsAnswers(
  body: string,
): Array<{ question: string; answer: string }> {
  const lines = body
    .replace(/\r\n/g, "\n")
    .replace(/\?(?=\p{Lu})/gu, "?\n")
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  const items: Array<{ question: string; answer: string }> = [];
  let current: { question: string; answer: string } | null = null;
  for (const line of lines) {
    if (line.endsWith("?")) {
      current = { question: line, answer: "" };
      items.push(current);
      continue;
    }
    const glued = /^(.+\?)\s+(.+)$/u.exec(line);
    if (!current && glued) {
      items.push({ question: glued[1]!.trim(), answer: glued[2]!.trim() });
      continue;
    }
    if (!current) continue;
    current.answer = current.answer ? `${current.answer} ${line}` : line;
  }
  return items;
}

/** Soft-join PDF line wraps; keep breaks after sentence/.?/! terminators. */
function softJoinParagraphs(body: string): string[] {
  const lines = body
    .replace(/\r\n/g, "\n")
    .replace(/(\d{2})-\s*\n\s*(\d{2})/g, "$1-$2")
    .replace(/([A-Za-zÀ-ÿ])-\s*\n\s*([A-Za-zÀ-ÿ])/g, "$1-$2")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const out: string[] = [];
  let buf = "";
  for (const line of lines) {
    if (!buf) {
      buf = line;
      continue;
    }
    if (/[?.!…]["'”’)]*$/.test(buf)) {
      out.push(buf.replace(/\s+/g, " ").trim());
      buf = line;
    } else {
      buf = `${buf} ${line}`;
    }
  }
  if (buf) out.push(buf.replace(/\s+/g, " ").trim());
  return out;
}

function parseTranslationMd(
  section: string,
  storyNum: number,
  heading = "### Translation Questions",
  language = "en",
  docx = false,
): string {
  const pad = String(storyNum).padStart(2, "0");
  const re = frameMarkerRegex(storyNum);
  const matches = [...section.matchAll(re)];
  if (!matches.length) return "";

  const intro = sectionIntroBeforeFrames(
    section,
    storyNum,
    fallbacksFor(language).translationIntro,
  );

  const parts: string[] = docx ? [heading, intro, ""] : [heading, "", intro, ""];

  for (let i = 0; i < matches.length; i++) {
    const m = matches[i]!;
    const id = `${pad}-${m[1]}`;
    const start = (m.index ?? 0) + m[0].length;
    const end =
      i + 1 < matches.length
        ? (matches[i + 1]!.index ?? section.length)
        : section.length;
    const body = section.slice(start, end).trim();
    if (docx) parts.push(`#### ${id}  `);
    else parts.push(`#### ${id}`, "");
    const boldItems = docx ? docxBoldTermParagraphs(body) : null;
    if (boldItems) {
      for (const item of boldItems) parts.push(item, "");
      continue;
    }
    const terms = splitTranslationTerms(body);
    if (!terms.length && body) {
      parts.push(reflow(body), "");
    } else {
      for (const t of terms) {
        if (t.guidance) {
          parts.push(`**${t.term.replace(/\*\*/g, "")}** ${t.guidance}`, "");
        } else {
          // Docx: a whole-line item may still be `Term? guidance` (39)
          parts.push(docx ? boldTranslationTerm(t.term) : t.term, "");
        }
      }
    }
  }
  return parts.join("\n");
}

/**
 * Docx translation questions whose term is already bold in Word
 * (`[B]term.[/B] guidance…`): keep each paragraph as written — English shape
 * `**term** guidance` — instead of re-splitting (which produced `****`).
 * A paragraph that only continues the previous one (no bold start, previous
 * one not finished) is joined to it. Returns null when no paragraph starts
 * with a bold term (story 42: fall back to the term splitter).
 */
function docxBoldTermParagraphs(body: string): string[] | null {
  const lines = body
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  // Frames without any Word bold keep the PDF splitter, which joins a term
  // line with its guidance lines (13–16).
  if (!lines.some((l) => /^\*\*[^*]/.test(l))) return null;
  const items: string[] = [];
  for (const line of lines) {
    const prev = items[items.length - 1];
    const continues =
      prev !== undefined &&
      !/^\*\*/.test(line) &&
      (/^[a-zà-ÿ]/u.test(line) || !/[.?!…]["'”’)]*$/u.test(prev));
    if (continues) items[items.length - 1] = `${prev} ${line}`;
    // `[B]Allah[/B]. Istilah…` → `**Allah.** Istilah…` (term period inside)
    else items.push(line.replace(/^\*\*([^*]+?)\*\*([.!])(?=\s|$)/, "**$1$2**"));
  }
  // Every item opens with its bold term, also where Word left it plain
  // (stories 8, 12, 16, 18, 19, 24 mix bold and plain terms).
  return items.map(boldTranslationTerm);
}

/** Guidance sentences addressed to the translator, never a term. */
const GUIDANCE_LINE =
  /^(?:Bagaimana\s+(?:Anda|anda|kita|Kita)|Kata-kata apa|Apa kata|Apakah ada kata|Apakah Anda|Gunakan)\b/;

/** `Term. guidance` / `Term? guidance` / `Term! guidance` with a short term. */
export const TRANSLATION_TERM_INLINE =
  /^([^.!?*]{1,140}?)([.!?])\s+(\S[\s\S]*)$/u;

/**
 * `Term. guidance…` → `**Term.** guidance…` (also a quoted question term,
 * `Mengapa kamu takut? Yesus…` → `**Mengapa kamu takut?** Yesus…`, as English
 * bolds it). Lines already bold, guidance sentences and periodless lines
 * (no delimiter to find the term) stay as they are.
 */
export function boldTranslationTerm(line: string): string {
  if (/^\*\*/.test(line) || GUIDANCE_LINE.test(line)) return line;
  const inline = TRANSLATION_TERM_INLINE.exec(line);
  if (inline && inline[1]!.trim().split(/\s+/).length <= 12) {
    return `**${inline[1]!.trim()}${inline[2]}** ${inline[3]}`;
  }
  return line;
}

/** True when a plain Translation Question line has a delimited term left unbolded. */
export function hasUnboldedTranslationTerm(line: string): boolean {
  return boldTranslationTerm(line) !== line;
}

/** Capital words that typically open translation-term guidance (not title case in the term). */
const GUIDANCE_START =
  /^(Allah|Ini|Kata|Bagaimana|Jika|Yakin|Dalam|Bentuknya|Orang|Air|Hal|Mematuhi|Mereka|Ia|Dia|Sebuah|Sebagai|Perintah|Istilah|Awan|Api|Bangsa|Musa|Firaun|Nuh|Abraham|Setelah|Sebelum|Ketika|Kemudian|Maka|Lalu|Namun|Karena|Anak|Hewan|Binatang|Tiang|Pilar|Gunung|Laut|Tanah|Umat|Israel|Mesir|Firaun)\b/u;

/**
 * Split translation "term + guidance …?" blocks from a frame body.
 *
 * Indonesian PDFs often omit the period after the term:
 *   Taatilah Aku dan peliharalah perjanjian
 *   Allah memerintahkan … ?
 * Reflowing into one line then matching `Term.` drops those (first `.` is
 * deep in the guidance and exceeds the word cap). Keep soft line breaks
 * between a term line and the following capital-started guidance.
 */
export function splitTranslationTerms(
  body: string,
): Array<{ term: string; guidance: string }> {
  const lines = prepareTranslationLines(body);
  if (!lines.length) return [];

  const items: Array<{ term: string; guidance: string }> = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    // Prefer periodless "term CapitalGuidance" (incl. lowercase terms like
    // "menuntun mereka Allah…") before "Term. guidance" — otherwise the first
    // "." deep in the guidance exceeds the word cap and the term is dropped.
    // Require a guidance-starter capital so "Taatilah Aku…" is not split.
    const periodless =
      /^((?:[A-Za-zÀ-ÿ'’"“”\-]+(?:\s+[A-Za-zÀ-ÿ'’"“”\-]+){0,11}))\s+([A-ZÀ-Ÿ].+)$/u.exec(
        line,
      );
    const inline = /^(.+?)[.!]\s+(.+)$/u.exec(line);
    const periodlessOk =
      !!periodless &&
      !/[.!?]/u.test(periodless[1]!) &&
      periodless[1]!.trim().split(/\s+/).length <= 12 &&
      GUIDANCE_START.test(periodless[2]!);
    if (line.endsWith("?") && !periodlessOk && !inline) {
      // Word often glues term+guidance into one "?" line that is not a
      // clean Term. guidance split — keep the text instead of dropping it.
      items.push({ term: line, guidance: "" });
      i += 1;
      continue;
    }

    let term = "";
    const guidanceParts: string[] = [];
    if (periodlessOk && periodless) {
      term = periodless[1]!.trim();
      guidanceParts.push(periodless[2]!.trim());
      i += 1;
    } else if (inline) {
      term = inline[1]!.trim();
      guidanceParts.push(inline[2]!.trim());
      i += 1;
    } else {
      term = line.replace(/[.!]+$/u, "").trim();
      i += 1;
    }
    if (!term || term.split(/\s+/).length > 18 || term.length > 140) {
      // Not a clean term — preserve the source line (docx duplicates / long
      // phrases). Do not skip ahead to the next "?" (that ate real content).
      items.push({ term: line, guidance: "" });
      continue;
    }

    // Guidance may already be complete on the term line ("…?")
    const alreadyComplete = guidanceParts.some((p) => p.endsWith("?"));
    while (!alreadyComplete && i < lines.length) {
      const g = lines[i]!;
      guidanceParts.push(g);
      i += 1;
      if (g.endsWith("?")) break;
    }
    const guidance = guidanceParts.join(" ").replace(/\s+/g, " ").trim();
    items.push({ term, guidance });
  }
  return items;
}

/** Soft-join wrapped guidance; keep breaks before new capital-started lines. */
function prepareTranslationLines(body: string): string[] {
  const raw = body
    .replace(/\r\n/g, "\n")
    .replace(/(\d{2})-\s*\n\s*(\d{2})/g, "$1-$2")
    .replace(/([A-Za-zÀ-ÿ])-\s*\n\s*([A-Za-zÀ-ÿ])/g, "$1-$2")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

  const lines: string[] = [];
  for (const line of raw) {
    if (!lines.length) {
      lines.push(line);
      continue;
    }
    const prev = lines[lines.length - 1]!;
    const prevEnds = /[?.!…]["'”’)]*$/u.test(prev);
    const contLower = /^[a-zà-ÿ]/u.test(line);
    const contAfterComma = /[,;:]$/u.test(prev);
    if (!prevEnds && (contLower || contAfterComma)) {
      lines[lines.length - 1] = `${prev} ${line}`.replace(/\s+/g, " ");
    } else {
      lines.push(line);
    }
  }
  return lines;
}

/** Count `**term**` lines in converted translation markdown (for soft metrics). */
export function countTranslationTerms(storyMarkdown: string): {
  total: number;
  perFrame: Record<string, number>;
  fragmentedFrames: string[];
} {
  const perFrame: Record<string, number> = {};
  const translationBlock =
    /###\s+(?:Translation Questions|Pertanyaan[- ]*Pertanyaan(?:-)?\s*(?:Penerjemahan|terjemahan)|2\.2\b)([\s\S]*?)(?=\n## |\n!\[\[|$)/i.exec(
      storyMarkdown,
    )?.[1] ?? "";
  let current: string | null = null;
  for (const line of translationBlock.split("\n")) {
    const frame = /^####\s+(\d{2}-\d{2})\s*$/.exec(line);
    if (frame) {
      current = frame[1]!;
      perFrame[current] ??= 0;
      continue;
    }
    if (current && /^\*\*[^*]+\*\*\s+\S/.test(line)) {
      perFrame[current]! += 1;
    }
  }
  const total = Object.values(perFrame).reduce((a, b) => a + b, 0);
  // Suspiciously fragmented: many tiny bold fragments (heuristic: >12 terms/frame)
  const fragmentedFrames = Object.entries(perFrame)
    .filter(([, n]) => n === 0 || n > 12)
    .map(([id]) => id);
  return { total, perFrame, fragmentedFrames };
}

function stripMdEmphasis(text: string): string {
  return text
    .replace(/^#{1,9}\s+/, "")
    .replace(/^\*\*(.+)\*\*$/s, "$1")
    .replace(/^\*(.+)\*$/s, "$1")
    .trim();
}

function isDiscourseQuestionPara(p: string): boolean {
  const plain = stripMdEmphasis(p);
  return /\?\s*\([^)]*\d{2}-\d{2}[^)]*\)\s*$/.test(plain);
}

/** Split a glued intro+question paragraph (story 27 etc.). */
function splitDiscourseIntroFromQuestion(p: string): {
  intro?: string;
  question: string;
} {
  const plain = stripMdEmphasis(p);
  const m =
    /((?:Bagaimana|Apa|Apakah|Mengapa|Siapa|Siapakah|Hal-hal|What|How|Why|Who)\b[\s\S]*?\?\s*(?:[^?]{0,240}\?\s*)*\([^)]*\d{2}-\d{2}[^)]*\))\s*$/i.exec(
      plain,
    );
  if (!m || m.index === undefined || m.index < 15) {
    return { question: plain };
  }
  const preface = plain.slice(0, m.index).trim();
  if (
    preface.length > 15 &&
    /Gunakan pertanyaan|diskursus|Perhatikan|discourse/i.test(preface)
  ) {
    return { intro: preface, question: m[1]!.trim() };
  }
  return { question: plain };
}

function parseDiscourseMd(
  section: string,
  heading = "### Discourse Questions",
  language = "en",
): string {
  const fallbackIntro = fallbacksFor(language).discourseIntro;

  // Soft-wrapped frame refs like "(01-04, 01-\n05," → "(01-04, 01-05,"
  const fixed = section
    .replace(/\r\n/g, "\n")
    .replace(/(\d{2})-\s*\n\s*(\d{2})/g, "$1-$2")
    .replace(/\bke-\s*\n\s*(\d)/gi, "ke-$1")
    .replace(/\(\s+/g, "(")
    .replace(/\s+\)/g, ")");

  const paragraphs = fixed
    .split(/\n+/)
    .map((l) => l.trim())
    .filter(Boolean);

  const firstQIdx = paragraphs.findIndex(isDiscourseQuestionPara);

  // Paragraph-preserving path (docx): keep intro intact and one para per answer.
  if (firstQIdx >= 0) {
    const introParas = paragraphs.slice(0, firstQIdx);
    let intro: string = introParas.join(" ").trim() || fallbackIntro;
    intro = intro.replace(/\s+/g, " ").trim();
    const parts: string[] = [heading, "", intro, ""];
    let i = firstQIdx;
    const introSlot = 2; // index of intro line in parts
    while (i < paragraphs.length) {
      const split = splitDiscourseIntroFromQuestion(paragraphs[i]!);
      if (split.intro) {
        // Glued intro on first question — replace fallback/partial intro
        const currentIntro = parts[introSlot] ?? "";
        if (
          i === firstQIdx ||
          currentIntro === fallbackIntro ||
          currentIntro.length < split.intro.length
        ) {
          parts[introSlot] = split.intro;
        }
      }
      parts.push(`##### ${split.question}`, "");
      i += 1;
      while (i < paragraphs.length && !isDiscourseQuestionPara(paragraphs[i]!)) {
        parts.push(paragraphs[i]!, "");
        i += 1;
      }
    }
    return parts.join("\n");
  }

  // No frame-ref questions: emit body without inventing "##### Discourse"
  if (paragraphs.length) {
    let intro: string = fallbackIntro;
    let start = 0;
    const first = paragraphs[0]!;
    if (
      first.length > 20 &&
      (/Gunakan pertanyaan|diskursus|diskusi|discourse|Perhatikan/i.test(first) ||
        !/\?\s*$/.test(first))
    ) {
      intro = first;
      start = 1;
    }
    const parts: string[] = [heading, "", intro, ""];
    for (let i = start; i < paragraphs.length; i++) {
      parts.push(paragraphs[i]!, "");
    }
    return parts.join("\n");
  }

  // Legacy single-blob / PDF path
  let reflowed = reflow(section)
    .replace(/(\d{2})-\s+(\d{2})/g, "$1-$2")
    .replace(/\bke-\s+(\d)/gi, "ke-$1")
    .replace(/\(\s+/g, "(")
    .replace(/\s+\)/g, ")");

  let intro: string = fallbackIntro;
  const firstQ = reflowed.search(
    /(?:Bagaimana|Apa|Apakah|Mengapa|Siapa|Siapakah|Hal-hal|What|How|Why|Who)\b[\s\S]{0,320}?\?\s*(?:[^?]{0,240}\?\s*)*\(\d{2}-\d{2}/i,
  );
  if (firstQ > 0) {
    const preface = reflowed.slice(0, firstQ).trim();
    if (
      preface.length > 20 &&
      (preface.length < 600 ||
        /Gunakan pertanyaan|diskursus|diskusi|discourse/i.test(preface))
    ) {
      intro = preface;
    }
    reflowed = reflowed.slice(firstQ);
  }

  const parts: string[] = [heading, "", intro, ""];
  const qRe =
    /((?:[^?()]+?\?\s*)+\([^)]*\d{2}-\d{2}[^)]*\))\s*(.+?)(?=(?:[^?()]+?\?\s*)+\([^)]*\d{2}-\d{2}|$)/g;

  let matched = false;
  let m: RegExpExecArray | null;
  while ((m = qRe.exec(reflowed))) {
    matched = true;
    parts.push(`##### ${m[1]!.trim()}`, m[2]!.trim(), "");
  }
  if (!matched && reflowed.trim()) {
    // Still no frame-ref match — keep as body, do not invent ##### Discourse
    parts.push(reflowed.trim(), "");
  }
  return parts.join("\n");
}

/** Frame references like `(14-1, 14-2)` / `(33-05)` (one or two digits). */
const DISCOURSE_REF = String.raw`\(\s*\d{1,2}-\d{1,2}[^)]*\)`;
const INTERROGATIVE_START =
  /^(?:Bagaimana|Bagaimanakah|Apa|Apakah|Mengapa|Siapa|Siapakah|Di\s*manakah|Di\s*mana|Ke\s*mana|Kapan|Kapankah|Berapa|Peran\s+apakah|Dalam)\b/i;

/** Docx discourse question: Heading-styled, bold, `…?`, or `Question (refs)`. */
function isDocxDiscourseQuestion(p: string): boolean {
  const plain = stripMdEmphasis(p).trim();
  if (/^#{4,6}\s+\S/.test(p)) {
    // Heading5 on a declarative answer (story 8: "Yusuf adalah anak
    // kesayangan Yakub. … (08-01, 08-02)") is Word noise: English has text.
    return plain.includes("?") || INTERROGATIVE_START.test(plain);
  }
  const labelled = /^[^:?]{1,60}:\s/.test(plain);
  if (/^\*\*[\s\S]+\*\*$/.test(p.trim()) && /\?|\)\s*$/.test(plain)) {
    return !labelled;
  }
  if (labelled) return false;
  if (new RegExp(String.raw`\?\s*(?:${DISCOURSE_REF})?\s*$`).test(plain)) {
    return true;
  }
  // "Bagaimana murid-murid sejati berhubungan dengan Yesus (39-10)"
  return (
    INTERROGATIVE_START.test(plain) &&
    new RegExp(String.raw`[^.\s]\s*${DISCOURSE_REF}\s*$`).test(plain)
  );
}

/**
 * Docx discourse (one source paragraph per line): intro, then `#####` per
 * question and one paragraph per answer. Questions are recognised by their
 * Word style (Heading5 → `####` in the plain text), bold, a `?`, or an
 * interrogative line ending in frame refs; refs may use one-digit frames
 * (`14-1`). A ref-only line is joined to its question (47); an answer glued
 * after a ref (`(33-05)Buah:`) is split.
 */
function parseDiscourseDocx(
  section: string,
  heading: string,
  language: string,
): string {
  const fallbackIntro = fallbacksFor(language).discourseIntro;
  const fixed = section
    .replace(/\r\n/g, "\n")
    .replace(new RegExp(String.raw`(${DISCOURSE_REF})(?=\p{Lu})`, "gu"), "$1\n");
  const raw = fixed
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const paragraphs: string[] = [];
  for (const line of raw) {
    if (
      paragraphs.length &&
      new RegExp(String.raw`^${DISCOURSE_REF}\.?$`).test(line)
    ) {
      paragraphs[paragraphs.length - 1] += ` ${line}`;
    } else {
      paragraphs.push(line);
    }
  }
  const firstQ = paragraphs.findIndex(isDocxDiscourseQuestion);
  const introParas = firstQ >= 0 ? paragraphs.slice(0, firstQ) : paragraphs.slice(0, 1);
  let intro = introParas.join(" ").replace(/\s+/g, " ").trim() || fallbackIntro;
  // English: `### Discourse Questions` directly followed by its intro
  const parts: string[] = [heading, intro, ""];
  const start = firstQ >= 0 ? firstQ : introParas.length;
  for (let i = start; i < paragraphs.length; i++) {
    const para = paragraphs[i]!;
    if (isDocxDiscourseQuestion(para)) {
      let q = stripMdEmphasis(para).replace(/\*\*/g, "").trim();
      if (i === firstQ) {
        const split = splitDiscourseIntroFromQuestion(q);
        if (split.intro) {
          intro = split.intro;
          parts[1] = intro;
          q = split.question;
        }
      }
      // English: `##### Question` directly followed by its first answer
      parts.push(`##### ${q}`);
    } else {
      parts.push(para.replace(/^#{4,6}\s+/, ""), "");
    }
  }
  return parts.join("\n");
}

/** Keep TX subheads, numbered lists, bold, and paragraph breaks (no reflow). */
function formatTransclusionBody(body: string): string {
  return body
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function parseNumberedQuestionsMd(
  section: string,
  heading: string,
  docx = false,
): string {
  const collapsed = reflow(section);
  const headingLine = heading.startsWith("#") ? heading : `### ${heading}`;
  // Docx/English: `### Theological Questions  ` (hard break) then the intro
  const parts: string[] = docx ? [`${headingLine.trimEnd()}  `] : [headingLine, ""];
  const items = [
    ...collapsed.matchAll(/(?:^|\s)(\d+)\.\s+(.+?)(?=\s+\d+\.\s+|$)/g),
  ];
  if (!items.length) {
    if (collapsed) {
      parts.push(collapsed, "");
    }
    return parts.join("\n");
  }
  // Keep instructional preface before "1." (PDF section intros)
  const firstNum = /(?:^|\s)1\.\s+/.exec(collapsed);
  if (firstNum?.index !== undefined && firstNum.index > 0) {
    const preface = collapsed.slice(0, firstNum.index).trim();
    if (preface.length > 20) parts.push(preface, "");
  }
  for (const it of items) {
    parts.push(`${it[1]}. ${it[2]!.trim()}`);
  }
  parts.push("");
  return parts.join("\n");
}

function dcsFrameImageMap(dcsMd?: string): Map<string, string> {
  const map = new Map<string, string>();
  if (!dcsMd) return map;
  const re = /^#{6,9}\s+(\d{2}-\d{2})\s*\n!\[\[([^\]]+)\]\]/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(dcsMd))) {
    map.set(m[1]!, m[2]!);
  }
  return map;
}

/** Every image line inside each English frame, in order (21-13 has two). */
function dcsFrameAllImages(dcsMd?: string): Map<string, string[]> {
  const map = new Map<string, string[]>();
  if (!dcsMd) return map;
  const text = dcsMd.replace(/\r\n/g, "\n");
  const heads = [...text.matchAll(/^#{6,9}\s+(\d{2}-\d{2})\s*$/gm)];
  for (let i = 0; i < heads.length; i++) {
    const start = heads[i]!.index! + heads[i]![0].length;
    let end = i + 1 < heads.length ? heads[i + 1]!.index! : text.length;
    const stop = text.slice(start, end).search(/^#{1,5}\s|^\*A Bible story/m);
    if (stop >= 0) end = start + stop;
    const imgs = [
      ...text.slice(start, end).matchAll(/^!\[\[([^\]]+)\]\]\s*$/gm),
    ].map((m) => m[1]!);
    map.set(heads[i]![1]!, imgs);
  }
  return map;
}

function communityTitleFromDcs(dcsMd?: string): string | null {
  if (!dcsMd) return null;
  const m =
    /!\[\[([^#]+)#Community Study:\s*([^\]]+)\]\]/i.exec(dcsMd) ||
    /##\s+Community Study:\s*(.+)$/im.exec(dcsMd);
  return m ? (m[2] ?? m[1])!.trim() : null;
}

function biblicalIntro(
  text: string,
  located: Map<string, LocatedSection>,
  language = "en",
): string {
  const blurb = bodyBetweenLocated(
    text,
    located,
    "biblicalInterpretation",
    "observation",
  );
  const cleaned = reflow(blurb);
  if (cleaned && cleaned.length < 400) return cleaned;
  return fallbacksFor(language).biblicalIntro;
}

function theologicalIntro(
  text: string,
  located: Map<string, LocatedSection>,
  language = "en",
): string {
  const blurb = bodyBetweenLocated(
    text,
    located,
    "theologicalDialogue",
    "discourse",
  );
  const cleaned = reflow(blurb);
  if (cleaned && cleaned.length < 400) return cleaned;
  return fallbacksFor(language).theologicalIntro;
}

function personalReflectionIntro(
  text: string,
  located: Map<string, LocatedSection>,
  language = "en",
): string {
  // Also bound by checking/ministry so missing 4.1 does not swallow the rest.
  const blurb = bodyBetweenLocated(
    text,
    located,
    "personalReflection",
    ["journal", "checking", "ministry"],
  );
  const cleaned = reflow(blurb);
  if (cleaned && cleaned.length < 500) return cleaned;
  return fallbacksFor(language).personalReflectionIntro;
}

export function convertPdfTextToObsTfMd(
  options: ConvertPdfOptions,
): ConvertPdfResult {
  const language = options.language ?? "id";
  const fb = fallbacksFor(language);
  const map = options.structureMap ?? loadStructureMap(language);
  const { cues, sections } = map;
  const raw = stripYamlFrontmatter(options.pdfText).replace(/\r\n/g, "\n");
  const text =
    options.scrubPageNumbers === false ? raw : scrubBarePageNumbers(raw);
  // Section ids → English slots; text after each id = Indonesian title
  const located = locateStructureSections(text, sections);
  const storyNum = options.storyNum;
  const docx = options.sourceKind === "docx";
  const subtitle =
    options.forcedSubtitle?.trim() || extractSubtitle(text, cues, located);
  const images = dcsFrameImageMap(options.dcsReferenceMd);
  const allImages = dcsFrameAllImages(options.dcsReferenceMd);
  const communityTitle = extractCommunityTitle(
    text,
    cues,
    options.dcsReferenceMd,
    located,
  );
  const body = (start: CueKey, end?: CueKey | CueKey[]) =>
    bodyBetweenLocated(text, located, start, end);

  const keyIdea = reflow(body("keyIdea", "creedalVerse"));
  const creedalVerse = reflow(body("creedalVerse", "metanarrative"));
  const metanarrative = reflow(body("metanarrative", "storyFrames"));
  const frameSection = body("storyFrames", "communityStudy");
  const frames = parseFrameBlocks(frameSection, storyNum, docx);
  const bibleSource = extractBibleSource(frameSection);
  const docxBibleLine = docx ? extractDocxBibleLine(frameSection) : null;

  const communityBody = cleanCommunityBody(
    body("communityStudy", ["biblicalInterpretation", "observation"]),
  );

  const observationBody = body("observation", "translation");
  const translationBody = body("translation", "theologicalDialogue");
  const discourseBody = body("discourse", "theological");
  // Optional sections: always bound by the next present sibling too
  // Each body ends at the next section that exists (old 0–6 templates such
  // as story 33 lack drafting / personal reflection entirely).
  const theologicalBody = body("theological", [
    "drafting",
    "personalReflection",
    "journal",
    "checking",
    "ministry",
    "missional",
    "conclusion",
  ]);
  const draftingBody = body("drafting", [
    "personalReflection",
    "journal",
    "checking",
    "ministry",
    "missional",
    "conclusion",
  ]);
  const journalBody = body("journal", [
    "checking",
    "ministry",
    "missional",
    "conclusion",
  ]);
  const checkingBody = body("checking", ["ministry", "missional", "conclusion"]);
  const ministryBody = body("ministry", ["missional", "conclusion"]);
  const missionalBody = body("missional", "conclusion");
  /** Docx: English shape omits Personal Reflection when the source has none. */
  const hasPersonalReflection =
    !docx ||
    Boolean(located.get("personalReflection") || located.get("journal"));
  const conclusionBody = body("conclusion");

  // English level/position from map; title = Indonesian text after section id
  const hIntro = headingFromLocated(located.get("intro"), fb.headings.intro);
  const hKeyIdea = headingFromLocated(
    located.get("keyIdea"),
    fb.headings.keyIdea,
  );
  const hCreedal = headingFromLocated(
    located.get("creedalVerse"),
    fb.headings.creedalVerse,
  );
  const hMeta = headingFromLocated(
    located.get("metanarrative"),
    fb.headings.metanarrative,
  );
  const hStory = headingFromLocated(
    located.get("storyFrames"),
    `${fb.headings.storyFrames}: ${subtitle}`,
  );
  const hBiblical = headingFromLocated(
    located.get("biblicalInterpretation"),
    fb.headings.biblicalInterpretation,
  );
  const hObservation = headingFromLocated(
    located.get("observation"),
    fb.headings.observation,
  );
  const hTranslation = headingFromLocated(
    located.get("translation"),
    fb.headings.translation,
  );
  const hDialogue = headingFromLocated(
    located.get("theologicalDialogue"),
    fb.headings.theologicalDialogue,
  );
  const hDiscourse = headingFromLocated(
    located.get("discourse"),
    fb.headings.discourse,
  );
  const hTheological = headingFromLocated(
    located.get("theological"),
    fb.headings.theological,
  );
  const hReflection = headingFromLocated(
    located.get("personalReflection"),
    fb.headings.personalReflection,
  );
  const hJournal = headingFromLocated(
    located.get("journal"),
    fb.headings.journal,
  );
  const hDrafting = headingFromLocated(
    located.get("drafting"),
    fb.headings.drafting,
  );
  const hChecking = headingFromLocated(
    located.get("checking"),
    fb.headings.checking,
  );
  const hMinistry = headingFromLocated(
    located.get("ministry"),
    fb.headings.ministry,
  );
  const hMissional = headingFromLocated(
    located.get("missional"),
    fb.headings.missional,
  );
  const hConclusion = headingFromLocated(
    located.get("conclusion"),
    fb.headings.conclusion,
  );
  const hCommunity = headingFromLocated(
    located.get("communityStudy"),
    `${fb.headings.communityStudy}: ${communityTitle}`,
  );

  const observationMd = parseObservationMd(
    observationBody,
    storyNum,
    hObservation,
    language,
    docx,
  );
  const translationMd = parseTranslationMd(
    translationBody,
    storyNum,
    hTranslation,
    language,
    docx,
  );
  const discourseMd = docx
    ? parseDiscourseDocx(discourseBody, hDiscourse, language)
    : parseDiscourseMd(discourseBody, hDiscourse, language);
  const theologicalMd = parseNumberedQuestionsMd(
    theologicalBody,
    hTheological,
    docx,
  );
  const journalMd = parseNumberedQuestionsMd(journalBody, hJournal, docx);

  // Shared across stories → TX + wiki link (EN-style).
  // Story-unique (community study) → embedded in the story file.
  // Convert script inlines divergent movement/conclusion variants too.
  const draftingFile = "movement_2_drafting";
  const checkingFile = "movement_3_checking";
  const ministryFile = "movement_4";
  const missionalFile = "movement_5";
  const conclusionFile = "conclusion";

  const communityMd = communityBody.trim()
    ? `${hCommunity}\n\n${communityBody.trim()}\n`
    : "";

  const packCommunityAsTx =
    options.communityStudyPackaging === "transclusion" &&
    Boolean(communityBody.trim());
  const unit = options.devotionalUnit;
  let communityStudyMarkdown: string | undefined;
  let communityStudyAnchor: string | undefined;
  let communityTxLink = "";
  if (packCommunityAsTx) {
    // Prefer Indonesian title text after "Studi Komunitas:"
    const rawTitle =
      located.get("communityStudy")?.sourceTitle?.replace(
        /^#{1,6}\s*/,
        "",
      ) ||
      communityTitle;
    const titleForAnchor = rawTitle
      .replace(/^\d+\s+/, "")
      .replace(/^Studi\s+Komunitas:\s*/i, "")
      .replace(/\s+/g, " ")
      .trim() || communityTitle;
    const built = buildCommunityStudySection(titleForAnchor, communityBody);
    communityStudyMarkdown = built.markdown;
    communityStudyAnchor = built.anchorTitle;
    if (unit != null) {
      communityTxLink = communityStudyTransclusionLink(
        unit,
        built.anchorTitle,
      );
    }
  }

  const transclusions: Record<string, string> = {};
  if (draftingBody.trim()) {
    transclusions[`${draftingFile}.md`] =
      `${hDrafting}\n\n${formatTransclusionBody(draftingBody)}\n`;
  }
  if (checkingBody.trim()) {
    transclusions[`${checkingFile}.md`] =
      `${hChecking}\n\n${formatTransclusionBody(checkingBody)}\n`;
  }
  if (ministryBody.trim()) {
    transclusions[`${ministryFile}.md`] =
      `${hMinistry}\n\n${formatTransclusionBody(ministryBody)}\n`;
  }
  if (missionalBody.trim()) {
    transclusions[`${missionalFile}.md`] =
      `${hMissional}\n\n${formatTransclusionBody(missionalBody)}\n`;
  }
  if (conclusionBody.trim()) {
    transclusions[`${conclusionFile}.md`] =
      `${hConclusion}\n\n${formatTransclusionBody(conclusionBody)}\n`;
  }

  const frameLines: string[] = [];
  for (const f of frames) {
    frameLines.push(`######### ${f.id}`);
    const imgs = allImages.get(f.id) ?? [];
    if (docx && imgs.length > 1 && f.paragraphs.length >= imgs.length) {
      // English frame with several pictures (21-13): picture, paragraph, …
      const per = imgs.map((img, i) =>
        i < imgs.length - 1
          ? [f.paragraphs[i]!]
          : f.paragraphs.slice(imgs.length - 1),
      );
      imgs.forEach((img, i) => {
        frameLines.push(`![[${img}]]`, "");
        frameLines.push(reflow(per[i]!.join("\n")), "");
      });
      continue;
    }
    const img = images.get(f.id);
    if (img) frameLines.push(`![[${img}]]`);
    frameLines.push("", f.text, "");
  }

  const docTitle =
    options.forcedDocTitle?.trim() || extractDocTitle(text, language);
  const pb = options.pageBreaks === true;
  const lines: string[] = [
    "---",
    `title: ${yamlScalar(docTitle)}`,
    `subtitle: ${yamlScalar(subtitle)}`,
    "layout: obs_story",
    `story_num: ${storyNum}`,
    "---",
    hIntro,
    "",
    hKeyIdea,
    keyIdea,
    "",
    hCreedal,
    creedalVerse,
    "",
    hMeta,
    metanarrative,
    "",
  ];
  if (pb) lines.push(PAGE_BREAK, "");
  lines.push(hStory, "", ...frameLines);

  if (docx ? docxBibleLine : bibleSource) {
    lines.push(
      docx
        ? `*${docxBibleLine}*`
        : `*Sebuah Cerita Alkitab dari: ${bibleSource}*`,
      "",
    );
  }

  if (packCommunityAsTx && communityTxLink) {
    if (pb) lines.push(PAGE_BREAK, "");
    lines.push(communityTxLink, "");
    if (pb) lines.push(PAGE_BREAK, "");
  } else if (communityMd.trim()) {
    // Community Study is story-unique → embed (PDF pipeline / legacy)
    lines.push(communityMd.trim(), "");
  }

  lines.push(
    hBiblical,
    biblicalIntro(text, located, language),
    "",
    observationMd.trim(),
    "",
    translationMd.trim(),
    "",
  );
  if (pb) lines.push(PAGE_BREAK, "");
  lines.push(
    hDialogue,
    theologicalIntro(text, located, language),
    "",
    discourseMd.trim(),
    "",
  );
  if (pb) lines.push(PAGE_BREAK, "");
  lines.push(theologicalMd.trim(), "");

  if (transclusions[`${draftingFile}.md`]) {
    lines.push(`![[${draftingFile}]]`, "");
  }

  if (hasPersonalReflection) {
    if (pb) lines.push(PAGE_BREAK, "");
    lines.push(
      hReflection,
      personalReflectionIntro(text, located, language),
      "",
    );
  }
  // Do not invent an empty Refleksi Jurnal when the source lacks 4.1 (story 14)
  if (located.get("journal") || journalBody.trim()) {
    lines.push(journalMd.trim(), "");
  }

  if (transclusions[`${checkingFile}.md`]) {
    lines.push(`![[${checkingFile}]]`, "");
  }
  if (transclusions[`${ministryFile}.md`]) {
    if (pb) lines.push(PAGE_BREAK, "");
    lines.push(`![[${ministryFile}]]`, "");
  }
  if (transclusions[`${missionalFile}.md`]) {
    if (pb) lines.push(PAGE_BREAK, "");
    lines.push(`![[${missionalFile}]]`, "");
  }
  if (transclusions[`${conclusionFile}.md`]) {
    if (pb) lines.push(PAGE_BREAK, "");
    lines.push(`![[${conclusionFile}]]`, "");
  }

  const storyMarkdown = stripSectionIdsFromHeadings(
    lines.join("\n").replace(/\n{3,}/g, "\n\n").replace(/\n+$/, "\n"),
  );
  const cleanedTx: Record<string, string> = {};
  for (const [file, body] of Object.entries(transclusions)) {
    cleanedTx[file] = stripSectionIdsFromHeadings(body).replace(/\n+$/, "\n");
  }

  return {
    storyMarkdown,
    transclusions: cleanedTx,
    subtitle,
    storyNum,
    language,
    ...(communityStudyMarkdown
      ? { communityStudyMarkdown, communityStudyAnchor }
      : {}),
  };
}
