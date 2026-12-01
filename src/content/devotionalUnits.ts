/**
 * Indonesian Community Study packaging into obs-devotionals-unit-N.md
 * (English en_obs_tf shape). Map is fixed/reviewed data — not inferred at runtime.
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

export const AI_TRANSLATION_COMMENT =
  "<!-- Diterjemahkan oleh AI (Claude Opus 5.5) dari bahasa Inggris; perlu ditinjau oleh penutur asli -->";

export const PAGE_BREAK = "<!-- page break -->";

export interface DevotionalUnitMapEntry {
  unit: number;
  stories: number[];
  titleEn?: string;
}

export function loadDevotionalUnitsMap(
  mapPath = path.join(ROOT, "data", "devotional-units.json"),
): DevotionalUnitMapEntry[] {
  return JSON.parse(readFileSync(mapPath, "utf8")) as DevotionalUnitMapEntry[];
}

export function unitForStory(
  storyNum: number,
  map: DevotionalUnitMapEntry[] = loadDevotionalUnitsMap(),
): number | null {
  for (const entry of map) {
    if (entry.stories.includes(storyNum)) return entry.unit;
  }
  return null;
}

/** Parse `# Unit N: …` + following paragraph from AI headers file. */
export function parseUnitHeaders(
  headersMd: string,
): Map<number, { titleLine: string; introLine: string }> {
  const out = new Map<number, { titleLine: string; introLine: string }>();
  const parts = headersMd.replace(/\r\n/g, "\n").split(/^# Unit /m);
  for (const part of parts) {
    if (!part.trim()) continue;
    const m = /^(\d+):\s*([^\n]+)\n+([^\n]+)/.exec(part.trim());
    if (!m) continue;
    const unit = Number.parseInt(m[1]!, 10);
    out.set(unit, {
      titleLine: `# Unit ${unit}: ${m[2]!.trim()}`,
      introLine: m[3]!.trim(),
    });
  }
  return out;
}

/**
 * Format Community Study body toward English shape: meta bullets + blockquotes.
 * Activity ### headings and numbered activity lists are preserved.
 */
export function formatCommunityStudyBody(body: string): string {
  const lines = body.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  let metaDone = false;
  let metaCount = 0;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!;
    const t = raw.trim();
    if (!t) {
      out.push("");
      continue;
    }
    if (/^#{1,6}\s+/.test(t)) {
      metaDone = true;
      // Source with a literal `###` before a whole paragraph (story 27):
      // `### Berdoa kepada Allah (5 menit) Setelah…` → heading + paragraph.
      const glued = /^(#{1,6}\s+[^\n]*?\(\s*\d[^)]*\))\s+(\p{Lu}[^\n]{20,})$/u.exec(t);
      if (glued) {
        out.push(glued[1]!, glued[2]!);
        continue;
      }
      out.push(t); // keep level as given (activity ### from the converter)
      continue;
    }

    if (!metaDone && metaCount < 3) {
      // Bold may cover only part of the label (`Pokok Pikiran **Utama:**`)
      const plain = t.replace(/\*\*/g, "");
      const meta = plain.match(
        /^(?:\d+\.\s*|[•·▪]\s*)?(Pokok Pikiran Utama|Gagasan Utama|Ayat(?:-ayat)? [Kk]unci|Key Passage|Sesi Utama|Main Session)\s*:?\s*(.+)$/i,
      );
      if (meta) {
        const label = meta[1]!.replace(/\s+/g, " ").trim();
        const value = meta[2]!.trim();
        out.push(`- **${label}**: ${value}`);
        metaCount++;
        if (metaCount >= 3) metaDone = true;
        continue;
      }
    }

    // Study step written as a bold (numbered) paragraph → `###` like English
    const step =
      /^(?:\d+\.\s+)?\*\*\s*(?:\d+(?:\.\d+)?\s+)?([^*]+?\(\s*\d[^)]*\)(?:\s*\([^)]*\))?)\s*\*\*\s*$/.exec(
        t,
      );
    if (step) {
      metaDone = true;
      out.push(`### ${step[1]!.trim()}`);
      continue;
    }

    // Scripture-like quotes → blockquote (English devotionals use >)
    if (
      !t.startsWith(">") &&
      !t.startsWith("- ") &&
      !/^\d+\.\s+/.test(t) &&
      // Only a verse: opens with a quote mark or ENDS with its reference
      // ("… Yohanes 15:5"). A book name inside an instruction ("Allah selalu
      // memenuhi janji…", story 3) is not a quote.
      (/^[“"]/.test(t) ||
        /\b(?:Kejadian|Keluaran|Imamat|Bilangan|Ulangan|Yosua|Samuel|Raja-raja|Yesaya|Yeremia|Wahyu|Mazmur|Yohanes|Matius|Markus|Lukas|Kisah Para Rasul|Roma|Korintus|Galatia|Efesus|Filipi|Kolose|Tesalonika|Timotius|Ibrani|Yakobus|Petrus|Yudas)\s+\d+\s*:\s*\d+[\d\s\-–,.:;]*\.?\)?$/i.test(
          t,
        )) &&
      t.length > 40
    ) {
      out.push(`> ${t.replace(/^[“"]|[”"]$/g, (ch) => ch)}`);
      continue;
    }

    out.push(t);
  }

  return spaceMarkdownBlocks(out.join("\n"));
}

/**
 * en_obs-tf block spacing (devotionals and shared transclusions): a blank
 * line between blocks, a heading directly followed by its first paragraph,
 * consecutive list items (`-` / `1.`) kept together.
 */
export function spaceMarkdownBlocks(md: string): string {
  const lines = md
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trimEnd())
    .filter((l) => l.trim() !== "");
  const isList = (l: string) => /^(?:\d+\.|-)\s/.test(l.trim());
  const isHeading = (l: string) => /^#{1,9}\s/.test(l);
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const prev = lines[i - 1];
    if (prev !== undefined) {
      const together =
        (isList(prev) && isList(line)) ||
        (isHeading(prev) &&
          !isHeading(line) &&
          !isList(line) &&
          !line.startsWith(">"));
      if (!together) out.push("");
    }
    out.push(line);
  }
  return out.join("\n").trim();
}

/** Build `## Studi Komunitas: …` section for a unit file. */
export function buildCommunityStudySection(
  communityTitle: string,
  body: string,
): { anchorTitle: string; markdown: string } {
  const title = communityTitle
    .replace(/^Studi\s+Komunitas:\s*/i, "")
    .replace(/\s+/g, " ")
    .trim();
  const anchorTitle = `Studi Komunitas: ${title}`;
  const formatted = formatCommunityStudyBody(body);
  const markdown = `## ${anchorTitle}\n\n${formatted}\n`;
  return { anchorTitle, markdown };
}

/**
 * Unit files need unique `## Studi Komunitas: …` anchors. When a Word file
 * repeats another story's study title (32 reuses 31's; the content is a
 * different study), suffix ` (OBS N)` to the later story's heading and
 * point its marker there. Deterministic: stories are processed in order.
 */
export function dedupeCommunityAnchor(options: {
  storyNum: number;
  anchor: string;
  sectionMarkdown: string;
  storyMarkdown: string;
  /** anchor → story that owns it (updated in place) */
  seen: Map<string, number>;
}): { anchor: string; sectionMarkdown: string; storyMarkdown: string } {
  const { storyNum, anchor, seen } = options;
  const owner = seen.get(anchor);
  if (owner === undefined || owner === storyNum) {
    seen.set(anchor, storyNum);
    return {
      anchor,
      sectionMarkdown: options.sectionMarkdown,
      storyMarkdown: options.storyMarkdown,
    };
  }
  const unique = `${anchor} (OBS ${storyNum})`;
  seen.set(unique, storyNum);
  return {
    anchor: unique,
    sectionMarkdown: options.sectionMarkdown.replace(
      `## ${anchor}`,
      `## ${unique}`,
    ),
    storyMarkdown: options.storyMarkdown.replace(
      `#${anchor}]]`,
      `#${unique}]]`,
    ),
  };
}

export function communityStudyTransclusionLink(
  unit: number,
  anchorTitle: string,
): string {
  return `![[obs-devotionals-unit-${unit}#${anchorTitle}]]`;
}

export function buildDevotionalUnitFile(options: {
  unit: number;
  headerTitleLine: string;
  headerIntroLine: string;
  /** Sections in English map order */
  sections: string[];
}): string {
  const parts = [
    options.headerTitleLine.trimEnd(),
    "",
    options.headerIntroLine.trimEnd(),
    "",
    // Blank line between story sections (`…text\n\n## Studi Komunitas: …`)
    ...options.sections.flatMap((s) => [s.trimEnd(), ""]),
  ];
  return `${parts.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd()}\n`;
}

/** Landmark after each page break — used to mirror English skeleton positions. */
export function pageBreakLandmarks(md: string): string[] {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!/<!--\s*page break\s*-->/i.test(lines[i]!)) continue;
    for (let j = i + 1; j < lines.length; j++) {
      const t = lines[j]!.trim();
      if (!t) continue;
      if (/^!\[\[obs-devotionals-unit-/i.test(t)) {
        out.push("devotionalTx");
      } else if (/^!\[\[movement_4\]\]/.test(t)) {
        out.push("movement4");
      } else if (/^!\[\[movement_5\]\]/.test(t)) {
        out.push("movement5");
      } else if (/^!\[\[conclusion\]\]/.test(t)) {
        out.push("conclusion");
      } else if (
        /^###\s+(?:Open Bible Story|Cerita Alkitab(?:\s+Terbuka)?)\b/i.test(t)
      ) {
        out.push("storyFrames");
      } else if (
        /^##\s+(?:Biblical Interpretation|Penafsiran Alkitab|Interpretasi Alkitab)/i.test(
          t,
        )
      ) {
        out.push("biblicalInterpretation");
      } else if (
        /^##\s+(?:Theological Dialogue|Dialog Teologis|Percakapan Teologis)/i.test(
          t,
        )
      ) {
        out.push("theologicalDialogue");
      } else if (
        /^###\s+(?:Theological Questions|Pertanyaan[- ]*pertanyaan\s+Teologis)/i.test(
          t,
        )
      ) {
        out.push("theologicalQuestions");
      } else if (/^##\s+(?:Personal Reflection|Refleksi Pribadi)/i.test(t)) {
        out.push("personalReflection");
      } else {
        out.push("other");
      }
      break;
    }
  }
  return out;
}

export const ENGLISH_STORY1_PAGE_BREAK_LANDMARKS = [
  "storyFrames",
  "devotionalTx",
  "biblicalInterpretation",
  "theologicalDialogue",
  "theologicalQuestions",
  "personalReflection",
  "movement4",
  "movement5",
  "conclusion",
] as const;

/** True when a line carries the fixed AI-translation review comment. */
export function isAiTranslatedLine(line: string): boolean {
  return line.includes("Diterjemahkan oleh AI (Claude Opus 5.5)");
}

/**
 * Inject AI theological questions + drafting marker for story 47.
 * Misclassified drafting body under Teologis is moved into drafting TX.
 */
export function applyStory47AiFill(options: {
  storyMarkdown: string;
  transclusions: Record<string, string>;
  aiTheologicalMd: string;
}): { storyMarkdown: string; transclusions: Record<string, string> } {
  const { aiTheologicalMd } = options;
  let story = options.storyMarkdown.replace(/\r\n/g, "\n");
  const tx = { ...options.transclusions };

  const theoRe =
    /^###\s+Pertanyaan[- ]*pertanyaan\s+Teologis[^\n]*$/im;
  const reflectionRe =
    /^##\s+Refleksi Pribadi\b.*$/im;
  const theoMatch = theoRe.exec(story);
  const reflectionMatch = reflectionRe.exec(story);

  let rescuedDrafting = "";
  if (theoMatch && reflectionMatch && reflectionMatch.index! > theoMatch.index!) {
    const blockStart = theoMatch.index!;
    const blockEnd = reflectionMatch.index!;
    const oldBlock = story.slice(blockStart, blockEnd);
    // If old "theo" body looks like drafting template, rescue into TX
    const bodyOnly = oldBlock.replace(theoRe, "").trim();
    if (
      /Naskah Awal|Membuat Naskah|Diskusikan dan Revisi|Rangkuman Refleksi/i.test(
        bodyOnly,
      )
    ) {
      rescuedDrafting = bodyOnly
        .replace(/^###\s+Pertanyaan[- ]*pertanyaan\s+Teologis[^\n]*\n*/i, "")
        .trim();
    }

    const aiBlock = aiTheologicalMd.replace(/\r\n/g, "\n").trimEnd();
    // Keep English-shape page break before Personal Reflection
    const replacement = `${aiBlock}\n\n![[movement_2_drafting]]\n\n${PAGE_BREAK}\n\n`;
    story = story.slice(0, blockStart) + replacement + story.slice(blockEnd);
  } else if (!story.includes("![[movement_2_drafting]]")) {
    // No theo heading: insert before personal reflection
    const ref = reflectionRe.exec(story);
    const aiBlock = aiTheologicalMd.replace(/\r\n/g, "\n").trimEnd();
    const insertion = `${aiBlock}\n\n![[movement_2_drafting]]\n\n${PAGE_BREAK}\n\n`;
    if (ref) {
      story = story.slice(0, ref.index!) + insertion + story.slice(ref.index!);
    } else {
      story = `${story.trimEnd()}\n\n${insertion}`;
    }
  }

  if (rescuedDrafting && !tx["movement_2_drafting.md"]) {
    tx["movement_2_drafting.md"] =
      `### Naskah Awal Terjemahan\n\n${rescuedDrafting}\n`;
  } else if (rescuedDrafting) {
    // Keep as divergent candidate; convert script majority-picks shared TX
    tx["movement_2_drafting.md"] =
      tx["movement_2_drafting.md"] ||
      `### Naskah Awal Terjemahan\n\n${rescuedDrafting}\n`;
  }

  if (!story.includes("![[movement_2_drafting]]")) {
    const ref = reflectionRe.exec(story);
    const marker = `![[movement_2_drafting]]\n\n`;
    if (ref) {
      story = story.slice(0, ref.index!) + marker + story.slice(ref.index!);
    }
  }

  story = story.replace(/\n{3,}/g, "\n\n").replace(/\n+$/, "\n");
  // English: `### Theological Questions  ` (hard break) directly followed by
  // its intro; the AI comment on the heading stays as it is.
  story = story.replace(
    /^(###\s+Pertanyaan[- ]*pertanyaan\s+Teologis[^\n]*?)[ \t]*\n\n(?=\S)/im,
    "$1  \n",
  );
  return { storyMarkdown: story, transclusions: tx };
}
