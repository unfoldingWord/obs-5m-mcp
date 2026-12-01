/**
 * Convert Indonesian OBS 5M .docx → en_obs_tf-shaped markdown.
 *
 * Usage:
 *   npm run convert:id:docx
 *   npm run convert:id:docx -- --story=2
 *   npm run convert:id:docx -- --offline
 *   npm run convert:id:docx -- --no-unzip
 *   npm run convert:id:docx -- --offline --dry-run --merge-report=<file>
 *
 * Merge (T-084): each converted story and its Community Study are merged with
 * the Indonesian team's repo cloned at data/incoming-bahtraku/ (commit
 * BAHTRAKU_COMMIT; content is data only). Rules: src/content/bahtrakuMerge.ts.
 * Report: data/obs-tf-md/id/bahtraku-merge-report.json.
 * `--dry-run` writes nothing except the merge report given by `--merge-report`.
 *
 * Review (T-086): the decisions in data/obs-tf-md/id/review-decisions.json
 * (`npm run review:id`) are applied at the end of the merge (cases and forms)
 * and to the final text (anomaly edits). Code decisions change nothing. The run
 * exits 1 while a decision is invalid and unresolved (ours is kept for it).
 */

import { existsSync, readFileSync } from "node:fs";
import {
  mkdir,
  readFile,
  readdir,
  unlink,
  writeFile,
} from "node:fs/promises";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { unzipSync } from "fflate";
import {
  buildMergeReport,
  extractTheirCommunityStudy,
  mergeBahtrakuCommunity,
  mergeBahtrakuStory,
  stringifyMergeReport,
  type StoryMergeResult,
} from "../src/content/bahtrakuMerge.js";
import {
  applyAnomalyEdits,
  createReviewApplier,
  groupEditDecisions,
  parseDecisionsFile,
  type GroupItem,
  type Problem,
} from "../src/content/reviewDecisions.js";
import {
  convertDocxToObsTfMd,
  extractDocxParagraphTexts,
  findUnplacedParagraphs,
  docxQuoteSources,
  pickSharedVariant,
} from "../src/content/docxToObsTfMd.js";
import { DOCX_INTENTIONAL_OMISSIONS } from "../src/content/docxIntentionalOmissions.js";
import { applyKbbiSpelling } from "../src/content/spelling.js";
import {
  applyStory47AiFill,
  buildDevotionalUnitFile,
  dedupeCommunityAnchor,
  ENGLISH_STORY1_PAGE_BREAK_LANDMARKS,
  loadDevotionalUnitsMap,
  pageBreakLandmarks,
  parseUnitHeaders,
  unitForStory,
} from "../src/content/devotionalUnits.js";
import { countTranslationTerms } from "../src/content/pdfToObsTfMd.js";
import {
  loadEnglishSkeleton,
  quotesWithoutWordSource,
  storyFormatDeviations,
  unitFileDeviations,
} from "../src/content/docxFormatCheck.js";
import {
  buildDcsStructureProfile,
  loadStructureMap,
} from "../src/content/structureMap.js";
import { parseObsTfStoryMarkdown } from "../src/content/obsTfParser.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const LANG = "id";
const IN_DIR = path.join(ROOT, "data", "incoming-docx");
const OUT_DIR = path.join(ROOT, "data", "obs-tf-md", LANG);
const TRANS_DIR = path.join(OUT_DIR, "transclusions");
const BUNDLE_PATH = path.join(OUT_DIR, "bundle.json");
const REPORT_PATH = path.join(OUT_DIR, "structure-report.json");
const COMPARE_PATH = path.join(OUT_DIR, "docx-compare-report.json");
const ALLOWED_DIFFS_PATH = path.join(
  OUT_DIR,
  "docx-allowed-heading-diffs.json",
);
const ALLOWED_FORMAT_GAPS_PATH = path.join(
  OUT_DIR,
  "docx-allowed-format-gaps.json",
);
const DEVOTIONAL_UNITS_PATH = path.join(ROOT, "data", "devotional-units.json");
const AI_HEADERS_PATH = path.join(
  ROOT,
  "data",
  "ai-translations",
  "devotionals-unit-headers.md",
);
const AI_STORY47_PATH = path.join(
  ROOT,
  "data",
  "ai-translations",
  "story-47-missing.md",
);
const FIXTURE_STORY1 = path.join(
  ROOT,
  "tests",
  "fixtures",
  "en_obs_tf",
  "obs_story_1.md",
);

const BAHTRAKU_DIR = path.join(ROOT, "data", "incoming-bahtraku");
const BAHTRAKU_REPO = "https://git.door43.org/bahtraku/id_obs_tf";
/** The commit T-084 merges from (24 Nov, «add obs story 11-50»). */
const BAHTRAKU_COMMIT = "1992881978d90e3a408fadbbf5322cfd162149da";
const MERGE_REPORT_PATH = path.join(OUT_DIR, "bahtraku-merge-report.json");
const REVIEW_DECISIONS_PATH = path.join(OUT_DIR, "review-decisions.json");
const REVIEW_GROUPS_PATH = path.join(OUT_DIR, "review-groups.json");

const DOCX_BASENAME = /^OBS (\d+) \(Indonesia\)\.docx$/i;
const SHARED_TX = new Set([
  "movement_2_drafting.md",
  "movement_3_checking.md",
  "movement_4.md",
  "movement_5.md",
  "conclusion.md",
]);
const SHARED_TX_OVERRIDE_THRESHOLD = 0.99;

const DRY_RUN = process.argv.includes("--dry-run");

/** All output goes through these so `--dry-run` writes nothing. */
async function writeOut(file: string, content: string | Uint8Array): Promise<void> {
  if (DRY_RUN) return;
  await writeFile(file, content, typeof content === "string" ? "utf8" : undefined);
}
async function removeOut(file: string): Promise<void> {
  if (DRY_RUN) return;
  await unlink(file);
}

interface BahtrakuRepo {
  stories: Map<number, string>;
  /** basename → their `obs-devotionals-unit/*.md` */
  unitFiles: Map<string, string>;
}

/** Read their clone as data (no code from it runs). Fails if the commit is not BAHTRAKU_COMMIT. */
async function loadBahtraku(dir: string): Promise<BahtrakuRepo> {
  let head = "";
  try {
    head = execFileSync("git", ["-C", dir, "rev-parse", "HEAD"], {
      encoding: "utf8",
    }).trim();
  } catch {
    throw new Error(
      `Missing ${dir}. Clone ${BAHTRAKU_REPO} there and check out ${BAHTRAKU_COMMIT.slice(0, 7)}.`,
    );
  }
  if (head !== BAHTRAKU_COMMIT) {
    throw new Error(
      `${dir} is at ${head.slice(0, 7)}; T-084 merges from ${BAHTRAKU_COMMIT.slice(0, 7)}. Run: git -C ${dir} checkout ${BAHTRAKU_COMMIT.slice(0, 7)}`,
    );
  }
  const stories = new Map<number, string>();
  for (const f of await readdir(dir)) {
    const m = /^obs_story_(\d+)\.md$/.exec(f);
    if (m) stories.set(Number(m[1]), await readFile(path.join(dir, f), "utf8"));
  }
  const unitFiles = new Map<string, string>();
  const unitDir = path.join(dir, "obs-devotionals-unit");
  try {
    for (const f of await readdir(unitDir)) {
      if (f.endsWith(".md")) unitFiles.set(f, await readFile(path.join(unitDir, f), "utf8"));
    }
  } catch {
    /* none */
  }
  return { stories, unitFiles };
}

function argValue(flag: string): string | undefined {
  const hit = process.argv.find((a) => a.startsWith(`${flag}=`));
  return hit ? hit.slice(flag.length + 1) : undefined;
}

function isUnsafeZipPath(name: string): boolean {
  if (!name || name.startsWith("/") || /^[A-Za-z]:[\\/]/.test(name)) return true;
  const parts = name.replace(/\\/g, "/").split("/");
  return parts.some((p) => p === "..");
}

/**
 * Extract every `OBS N (Indonesia).docx` from any `*.zip` under incoming-docx
 * into that folder (flat). Idempotent; ignores PDFs and other entries.
 */
export async function unzipIncomingDocx(dir: string): Promise<number> {
  let zips: string[] = [];
  try {
    zips = (await readdir(dir)).filter((f) => f.toLowerCase().endsWith(".zip"));
  } catch {
    return 0;
  }
  let extracted = 0;
  for (const zipName of zips) {
    const bytes = new Uint8Array(await readFile(path.join(dir, zipName)));
    let entries: Record<string, Uint8Array>;
    try {
      entries = unzipSync(bytes);
    } catch (err) {
      console.warn(`Skipping bad zip ${zipName}: ${err}`);
      continue;
    }
    for (const [entryName, data] of Object.entries(entries)) {
      if (isUnsafeZipPath(entryName)) {
        console.warn(`Refusing unsafe zip path: ${entryName}`);
        continue;
      }
      const base = path.basename(entryName.replace(/\\/g, "/"));
      if (!DOCX_BASENAME.test(base)) continue;
      if (!data?.length) continue;
      const dest = path.join(dir, base);
      // Idempotent overwrite with same name
      await writeFile(dest, data);
      extracted += 1;
      console.log(`Extracted ${base} ← ${zipName}`);
    }
  }
  return extracted;
}

async function discoverDocxFiles(dir: string): Promise<Map<number, string>> {
  const map = new Map<number, string>();
  const walk = async (d: string) => {
    let entries: string[] = [];
    try {
      entries = await readdir(d);
    } catch {
      return;
    }
    for (const name of entries) {
      const full = path.join(d, name);
      // Skip nested PDF folder; only look for our docx names
      if (name === "PDF OBS Indonesia") continue;
      const m = DOCX_BASENAME.exec(name);
      if (m) {
        map.set(Number.parseInt(m[1]!, 10), full);
        continue;
      }
      // One level of subfolders (post-Drive unzip layout)
      try {
        const nested = await readdir(full);
        for (const n of nested) {
          const nm = DOCX_BASENAME.exec(n);
          if (nm) map.set(Number.parseInt(nm[1]!, 10), path.join(full, n));
        }
      } catch {
        /* file */
      }
    }
  };
  await walk(dir);
  return map;
}

async function fetchDcsStory(
  storyNum: number,
  offline: boolean,
): Promise<string | null> {
  if (offline && storyNum === 1) {
    try {
      return await readFile(FIXTURE_STORY1, "utf8");
    } catch {
      return null;
    }
  }
  const url = `https://git.door43.org/unfoldingWord/en_obs_tf/raw/branch/master/obs_story_${storyNum}.md`;
  try {
    const res = await fetch(url);
    if (!res.ok) {
      if (storyNum === 1) {
        try {
          return await readFile(FIXTURE_STORY1, "utf8");
        } catch {
          return null;
        }
      }
      return null;
    }
    return await res.text();
  } catch {
    if (storyNum === 1) {
      try {
        return await readFile(FIXTURE_STORY1, "utf8");
      } catch {
        return null;
      }
    }
    return null;
  }
}

function skeletonFlags(storyMarkdown: string) {
  return {
    hasBiblicalInterpretation:
      /^## (?:Biblical Interpretation|Penafsiran Alkitab|Interpretasi Alkitab|2\b)/m.test(
        storyMarkdown,
      ),
    hasTheologicalDialogue:
      /^## (?:Theological Dialogue|Dialog Teologis|Percakapan Teologis|3\b)/m.test(
        storyMarkdown,
      ),
    hasPersonalReflection:
      /^## (?:Personal Reflection|Refleksi Pribadi|4\b)/m.test(storyMarkdown),
    hasCommunityStudyInline:
      /^#{1,2}\s+(?:Studi\s+Komunitas|Community\s+Study)/im.test(storyMarkdown),
    hasCommunityStudyTx:
      /!\[\[obs-devotionals-unit-\d+#Studi\s+Komunitas:/i.test(storyMarkdown),
    hasMovement2Tx: storyMarkdown.includes("![[movement_2_drafting]]"),
    hasMovement3Tx: storyMarkdown.includes("![[movement_3_checking]]"),
    hasMovement4Tx: storyMarkdown.includes("![[movement_4]]"),
    hasMovement5Tx: storyMarkdown.includes("![[movement_5]]"),
    hasConclusionTx: storyMarkdown.includes("![[conclusion]]"),
  };
}

type SharedTxCandidate = { storyNum: number; content: string };

/** Majority text, preferring the word-equivalent variant with Word emphasis. */
function pickBestSharedVariant(variants: string[]): string {
  return pickSharedVariant(variants);
}

function normalizeTxWords(text: string): string[] {
  return text
    .replace(/\r\n/g, "\n")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
}

function diceSimilarity(a: string, b: string): number {
  const ta = normalizeTxWords(a);
  const tb = normalizeTxWords(b);
  if (!ta.length && !tb.length) return 1;
  const count = (arr: string[]) => {
    const m = new Map<string, number>();
    for (const w of arr) m.set(w, (m.get(w) || 0) + 1);
    return m;
  };
  const A = count(ta);
  const B = count(tb);
  let inter = 0;
  for (const [w, n] of A) {
    if (B.has(w)) inter += Math.min(n, B.get(w)!);
  }
  return (2 * inter) / (ta.length + tb.length);
}

function headingList(md: string): string[] {
  return [...md.matchAll(/^#{1,9}\s+.+$/gm)].map((m) => m[0]!);
}

function frameIdsFromStory(md: string): string[] {
  return [...md.matchAll(/^#{6,9}\s+(\d{2}-\d{2})\s*$/gm)].map((m) => m[1]!);
}

function contiguousFrames(ids: string[]): boolean {
  if (!ids.length) return false;
  const nums = ids.map((id) => Number.parseInt(id.slice(3), 10));
  for (let i = 0; i < nums.length; i++) {
    if (nums[i] !== i + 1) return false;
  }
  return true;
}

function softMetrics(storyMarkdown: string, storyNum: number) {
  const converted = parseObsTfStoryMarkdown(storyMarkdown);
  const convProfile = buildDcsStructureProfile(storyMarkdown);
  const translationTerms = countTranslationTerms(storyMarkdown);
  return {
    frameCount: convProfile.frameCount,
    observationFrameCount: convProfile.observationFrameIds.length,
    translationFrameCount: convProfile.translationFrameIds.length,
    discourseCount: convProfile.discourseCount,
    theologicalCount: convProfile.theologicalCount,
    journalCount: convProfile.journalCount,
    hasInlineCommunityStudy: Boolean(converted.inlineCommunityStudy),
    translationTermTotal: translationTerms.total,
    skeleton: skeletonFlags(storyMarkdown),
    storyNum,
  };
}

/** English-skeleton format checks for Indonesian output (finding C4.5 / C5). */
function formatSkeletonDeviations(storyMarkdown: string): string[] {
  const d: string[] = [];
  const sk = skeletonFlags(storyMarkdown);
  if (!sk.hasBiblicalInterpretation) d.push("missingBiblicalInterpretation");
  if (!sk.hasTheologicalDialogue) d.push("missingTheologicalDialogue");
  if (!sk.hasPersonalReflection) d.push("missingPersonalReflection");
  // English shape: Community Study is a devotionals TX, not inline H1
  if (sk.hasCommunityStudyInline) d.push("communityStudyStillInline");
  if (!sk.hasCommunityStudyTx) d.push("missingCommunityStudyTx");
  if (!sk.hasMovement2Tx) d.push("missingDraftingMarker");
  if (!sk.hasMovement3Tx) d.push("missingCheckingMarker");
  if (!sk.hasMovement4Tx) d.push("missingMinistryMarker");
  if (!sk.hasMovement5Tx) d.push("missingMissionalMarker");
  if (!sk.hasConclusionTx) d.push("missingConclusionMarker");

  const hasTheoHead = /^###\s+Pertanyaan[- ]*pertanyaan\s+Teologis/im.test(
    storyMarkdown,
  );
  const theoBlock =
    storyMarkdown.split(/^###\s+Pertanyaan[- ]*pertanyaan\s+Teologis.*$/im)[1] ??
    "";
  const theoItems = [
    ...(theoBlock.split(/^##\s+|^!\[\[/m)[0] ?? "").matchAll(/^\d+\.\s+/gm),
  ];
  if (!hasTheoHead || theoItems.length === 0) d.push("missingTheological");

  const hasJournalHead = /^###\s+Refleksi Jurnal\s*$/im.test(storyMarkdown);
  const journalBlock =
    storyMarkdown.split(/^###\s+Refleksi Jurnal\s*$/im)[1] ?? "";
  const journalItems = [
    ...(journalBlock.split(/^##\s+|^!\[\[/m)[0] ?? "").matchAll(/^\d+\.\s+/gm),
  ];
  if (!hasJournalHead || journalItems.length === 0) d.push("missingJournal");

  // Glued intro fragment (lowercase start): "##### bagaimana cerita itu sendiri…"
  if (/^#####\s+bagaimana cerita itu sendiri/m.test(storyMarkdown)) {
    d.push("discourseIntroMerged");
  }
  if (/^#####\s+Discourse\s*$/im.test(storyMarkdown)) {
    d.push("inventedDiscourseHeading");
  }
  if (/\n\n$/.test(storyMarkdown)) d.push("trailingDoubleNewline");

  // Front-matter title normalized (Abel C)
  if (!/^title:\s*Cerita Alkitab Terbuka\s*$/m.test(storyMarkdown)) {
    d.push("titleNotNormalized");
  }

  // Page-break landmarks vs English story 1 skeleton (Abel B)
  const landmarks = pageBreakLandmarks(storyMarkdown);
  if (
    landmarks.length !== ENGLISH_STORY1_PAGE_BREAK_LANDMARKS.length ||
    landmarks.some((l, i) => l !== ENGLISH_STORY1_PAGE_BREAK_LANDMARKS[i])
  ) {
    // Stories missing optional sections may lack a landmark — still flag;
    // allowlist covers known source gaps.
    d.push("pageBreakLandmarkMismatch");
  }

  return d;
}

async function main() {
  const offline = process.argv.includes("--offline");
  const noUnzip = process.argv.includes("--no-unzip");
  const storyFilter = argValue("--story");
  const map = loadStructureMap(LANG);
  const bahtraku = await loadBahtraku(BAHTRAKU_DIR);
  // T-086 review decisions (none, or code-only: the output does not change)
  const reviewDecisions = existsSync(REVIEW_DECISIONS_PATH)
    ? parseDecisionsFile(readFileSync(REVIEW_DECISIONS_PATH, "utf8")).decisions
    : [];
  const reviewApplier = createReviewApplier(reviewDecisions);
  // Group decisions (e.g. group:repeat-bold-safe): applied only with Abel's approval in review-decisions.json
  const reviewGroups = existsSync(REVIEW_GROUPS_PATH)
    ? (Object.fromEntries(
        Object.entries(JSON.parse(readFileSync(REVIEW_GROUPS_PATH, "utf8")) as Record<string, unknown>).filter(([k]) =>
          k.startsWith("group:"),
        ),
      ) as Record<string, GroupItem[]>)
    : {};
  const anomalyDecisions = [...reviewDecisions, ...groupEditDecisions(reviewDecisions, reviewGroups)];
  const reviewProblems: Problem[] = [];
  const reviewAnomaliesApplied: string[] = [];
  const reviewNotFound: string[] = [];
  const reviewRedundant: string[] = [];
  const reviewSuperseded: string[] = [];
  // Phase 4: keys review:id listed as obsolete (their finding is gone after later decisions)
  const reviewReportPath = path.join(OUT_DIR, "review-report.json");
  const reviewObsolete = new Set<string>(
    existsSync(reviewReportPath)
      ? ((JSON.parse(readFileSync(reviewReportPath, "utf8")).obsolete ?? []) as Array<{ key: string }>).map((o) => o.key)
      : [],
  );
  const applyReviewAnomalies = (
    story: number,
    part: "story" | "community" | "shared",
    markdown: string,
    name?: string,
  ): string => {
    const r = applyAnomalyEdits({ story, part, markdown, name }, anomalyDecisions, reviewObsolete);
    reviewProblems.push(...r.problems);
    reviewAnomaliesApplied.push(...r.applied);
    reviewNotFound.push(...r.notFound);
    reviewRedundant.push(...r.redundant);
    reviewSuperseded.push(...r.superseded);
    // Abel, 1 dic: one KBBI spelling («mukjizat», «apa pun»), after the review decisions
    return applyKbbiSpelling(r.markdown);
  };
  const mergeByStory: Array<{ story: number; results: StoryMergeResult[] }> = [];
  const mergeReportPath = argValue("--merge-report") ?? MERGE_REPORT_PATH;
  if (DRY_RUN && !argValue("--merge-report")) {
    console.error("--dry-run needs --merge-report=<file> (nothing else is written)");
    process.exit(1);
  }

  await mkdir(IN_DIR, { recursive: true });
  if (!noUnzip) {
    const n = await unzipIncomingDocx(IN_DIR);
    if (n) console.log(`Unzipped ${n} docx entr(y/ies)`);
  }

  const docxByNum = await discoverDocxFiles(IN_DIR);
  if (!docxByNum.size) {
    console.error(
      "No OBS N (Indonesia).docx (and no usable zip) in data/incoming-docx/. " +
        "Place the Drive zip or the .docx files there and re-run.",
    );
    process.exit(1);
  }

  const storyNums = [...docxByNum.keys()]
    .sort((a, b) => a - b)
    .filter((n) => !storyFilter || n === Number.parseInt(storyFilter, 10));

  const missingNums = [];
  for (let i = 1; i <= 50; i++) {
    if (!docxByNum.has(i)) missingNums.push(i);
  }
  if (missingNums.length) {
    console.warn(
      `Missing docx for stories: ${missingNums.join(", ")} (${docxByNum.size} of 50 present)`,
    );
  }

  await mkdir(TRANS_DIR, { recursive: true });

  const unitMap = loadDevotionalUnitsMap(DEVOTIONAL_UNITS_PATH);
  let unitHeaders = new Map<number, { titleLine: string; introLine: string }>();
  try {
    unitHeaders = parseUnitHeaders(await readFile(AI_HEADERS_PATH, "utf8"));
  } catch {
    console.warn(`Missing ${AI_HEADERS_PATH}; unit files will lack AI headers`);
  }
  let story47Ai = "";
  try {
    story47Ai = await readFile(AI_STORY47_PATH, "utf8");
  } catch {
    console.warn(`Missing ${AI_STORY47_PATH}; story 47 AI fill skipped`);
  }

  const bundle = {
    language: LANG,
    stories: {} as Record<string, string>,
    transclusions: {} as Record<string, string>,
  };

  /** storyNum → Community Study section markdown for unit assembly */
  const communityByStory = new Map<number, string>();
  /** `Studi Komunitas: …` anchor → story that owns it (unique per unit). */
  const anchorOwners = new Map<string, number>();

  if (storyFilter) {
    try {
      const prev = JSON.parse(
        await readFile(BUNDLE_PATH, "utf8"),
      ) as typeof bundle;
      Object.assign(bundle.stories, prev.stories ?? {});
      Object.assign(bundle.transclusions, prev.transclusions ?? {});
    } catch {
      /* fresh */
    }
  }

  const report: {
    language: string;
    generatedAt: string;
    source: string;
    stories: Array<Record<string, unknown>>;
    missingDocx: number[];
  } = {
    language: LANG,
    generatedAt: new Date().toISOString(),
    source: "docx",
    stories: [],
    missingDocx: missingNums,
  };

  const compareReport: {
    generatedAt: string;
    note: string;
    stories: Array<Record<string, unknown>>;
    qualityFlags?: Array<Record<string, unknown>>;
    unplacedParagraphs?: Array<Record<string, unknown>>;
  } = {
    generatedAt: new Date().toISOString(),
    note: "Per-story heading diffs and frame counts: docx vs prior PDF-derived bundle (stories 1–16).",
    stories: [],
  };

  let priorBundle: typeof bundle | null = null;
  try {
    priorBundle = JSON.parse(await readFile(BUNDLE_PATH, "utf8")) as typeof bundle;
  } catch {
    priorBundle = null;
  }

  /** Preserve PDF heading baseline across re-runs once docx overwrites the bundle. */
  type PriorCompare = {
    stories?: Array<{
      story: number;
      pdfHeadings?: string[];
      pdfFrameCount?: number;
    }>;
    qualityFlags?: Array<Record<string, unknown>>;
  };
  let priorCompare: PriorCompare | null = null;
  try {
    priorCompare = JSON.parse(await readFile(COMPARE_PATH, "utf8")) as PriorCompare;
  } catch {
    priorCompare = null;
  }

  // --story=N must merge into prior reports, not wipe the other 49 stories.
  if (storyFilter && priorCompare?.stories?.length) {
    compareReport.stories = priorCompare.stories.map((s) => ({ ...s }));
  }
  type PriorStructure = {
    stories?: Array<Record<string, unknown>>;
  };
  let priorReport: PriorStructure | null = null;
  if (storyFilter) {
    try {
      priorReport = JSON.parse(
        await readFile(REPORT_PATH, "utf8"),
      ) as PriorStructure;
      if (priorReport.stories?.length) {
        report.stories = priorReport.stories.map((s) => ({ ...s }));
      }
    } catch {
      priorReport = null;
    }
  }

  /** Reviewed allowlist — never copied from the live headingDiffs of this run. */
  let allowedByStory: Record<string, string[]> = {};
  try {
    const allowFile = JSON.parse(
      await readFile(ALLOWED_DIFFS_PATH, "utf8"),
    ) as { stories?: Record<string, string[]> };
    allowedByStory = allowFile.stories ?? {};
  } catch {
    allowedByStory = {};
  }

  type FormatGapAllow = {
    stories?: Record<string, { checks?: string[]; reason?: string }>;
  };
  let formatGapAllow: FormatGapAllow = {};
  try {
    formatGapAllow = JSON.parse(
      await readFile(ALLOWED_FORMAT_GAPS_PATH, "utf8"),
    ) as FormatGapAllow;
  } catch {
    formatGapAllow = {};
  }
  const unexplainedFormat: Array<Record<string, unknown>> = [];
  /** Fixed English skeleton per story (subtitle, list counts, page breaks). */
  const englishSkeleton = loadEnglishSkeleton();

  const sharedTxCandidates: Record<string, SharedTxCandidate[]> = {};
  const qualityFlags: Array<Record<string, unknown>> = [];
  const unplacedByStory: Array<Record<string, unknown>> = [];
  /** Per-story coverage inputs (paragraphs + this story's own MD/TX before share-pick). */
  const coverageInputs = new Map<
    number,
    { paragraphs: string[]; outputBlob: string }
  >();

  for (const storyNum of storyNums) {
    const docxPath = docxByNum.get(storyNum)!;
    const bytes = new Uint8Array(await readFile(docxPath));
    const paragraphs = extractDocxParagraphTexts(bytes);
    const dcsMd = await fetchDcsStory(storyNum, offline);
    const converted = convertDocxToObsTfMd({
      language: LANG,
      storyNum,
      docxBytes: bytes,
      dcsReferenceMd: dcsMd ?? undefined,
      structureMap: map,
      devotionalUnit: unitForStory(storyNum, unitMap) ?? undefined,
      // English puts the creedal reference on its own line in some stories
      creedalReferenceOwnLine:
        englishSkeleton[String(storyNum)]?.creedalRefOwnLine === true,
    });
    let storyMarkdown = converted.storyMarkdown;
    let transclusions = converted.transclusions;
    if (converted.communityStudyMarkdown && converted.communityStudyAnchor) {
      // Unique `##` anchors per unit file (32 repeats 31's study title)
      const unique = dedupeCommunityAnchor({
        storyNum,
        anchor: converted.communityStudyAnchor,
        sectionMarkdown: converted.communityStudyMarkdown,
        storyMarkdown,
        seen: anchorOwners,
      });
      if (unique.anchor !== converted.communityStudyAnchor) {
        console.warn(
          `Story ${storyNum}: study title repeats story ${anchorOwners.get(converted.communityStudyAnchor)}'s; anchor → "${unique.anchor}"`,
        );
      }
      storyMarkdown = unique.storyMarkdown;
      communityByStory.set(storyNum, unique.sectionMarkdown);
    } else if (converted.communityStudyMarkdown) {
      communityByStory.set(storyNum, converted.communityStudyMarkdown);
    }

    // Story 47: AI theological questions + drafting marker (Abel C5 addendum)
    if (storyNum === 47 && story47Ai.trim()) {
      const filled = applyStory47AiFill({
        storyMarkdown,
        transclusions,
        aiTheologicalMd: story47Ai,
      });
      storyMarkdown = filled.storyMarkdown;
      transclusions = filled.transclusions;
      // Drafting was missing in source; marker now present
      converted.missingHeadings = converted.missingHeadings.filter(
        (h) => h.key !== "drafting",
      );
    }

    coverageInputs.set(storyNum, {
      paragraphs,
      outputBlob: [
        storyMarkdown,
        ...Object.values(transclusions),
        converted.communityStudyMarkdown ?? "",
      ].join("\n"),
    });

    // T-084 merge (after the Word-coverage input above: coverage checks the
    // conversion; the merge may then take their text in the listed cases).
    const theirStory = bahtraku.stories.get(storyNum);
    if (theirStory == null) {
      throw new Error(`No obs_story_${storyNum}.md in ${BAHTRAKU_DIR}`);
    }
    const storyMerge = mergeBahtrakuStory(storyMarkdown, theirStory, storyNum, reviewApplier.mergeHook());
    storyMarkdown = applyReviewAnomalies(storyNum, "story", storyMerge.markdown);
    const mergeResults: StoryMergeResult[] = [storyMerge];
    const ourStudy = communityByStory.get(storyNum);
    if (ourStudy) {
      const csMerge = mergeBahtrakuCommunity(
        ourStudy,
        extractTheirCommunityStudy(theirStory, bahtraku.unitFiles),
        storyNum,
        reviewApplier.mergeHook(),
      );
      communityByStory.set(storyNum, applyReviewAnomalies(storyNum, "community", csMerge.markdown));
      mergeResults.push(csMerge);
    }
    mergeByStory.push({ story: storyNum, results: mergeResults });

    await writeOut(path.join(OUT_DIR, `obs_story_${storyNum}.md`), storyMarkdown);
    for (const [file, content] of Object.entries(transclusions)) {
      if (SHARED_TX.has(file)) {
        (sharedTxCandidates[file] ??= []).push({ storyNum, content });
        continue;
      }
      await writeOut(path.join(TRANS_DIR, file), content);
      bundle.transclusions[file] = content;
    }
    bundle.stories[String(storyNum)] = storyMarkdown;

    const frames = frameIdsFromStory(storyMarkdown);
    // Frame coverage from #### markers. Do not use /## / lookahead — it matches ####.
    const obsStart =
      /^###\s+Pertanyaan[- ]*pertanyaan\s+(?:Observasi|Pengamatan|Observation).*$/im.exec(
        storyMarkdown,
      );
    const trStart =
      /^###\s+Pertanyaan[- ]*pertanyaan\s+(?:Penerjemahan|Terjemahan|Translation).*$/im.exec(
        storyMarkdown,
      );
    const dialogueStart =
      /^##\s+(?:Dialog|Percakapan|Theological)\b.*$/im.exec(storyMarkdown);
    const obsFrom = obsStart?.index ?? -1;
    const obsTo =
      trStart?.index ?? dialogueStart?.index ?? storyMarkdown.length;
    const trFrom = trStart?.index ?? -1;
    const trTo = dialogueStart?.index ?? storyMarkdown.length;
    const obsBlock =
      obsFrom >= 0 ? storyMarkdown.slice(obsFrom, Math.max(obsFrom, obsTo)) : "";
    const trBlock =
      trFrom >= 0 ? storyMarkdown.slice(trFrom, Math.max(trFrom, trTo)) : "";
    const obsIds = [
      ...obsBlock.matchAll(/^####\s+(\d{2}-\d{2})\s*$/gm),
    ].map((m) => m[1]!);
    const trIds = [
      ...trBlock.matchAll(/^####\s+(\d{2}-\d{2})\s*$/gm),
    ].map((m) => m[1]!);
    const missingObs = frames.filter((id) => !obsIds.includes(id));
    const missingTr = frames.filter((id) => !trIds.includes(id));
    const sectionIdsPresent = map.sections
      .filter((s) =>
        converted.missingHeadings.every((m) => m.key !== s.key),
      )
      .map((s) => s.id);
    const majors = ["0", "1", "2", "3", "4", "5", "6", "7"];
    const missingMajors = majors.filter(
      (id) =>
        converted.missingHeadings.some((m) => m.id === id) ||
        !sectionIdsPresent.includes(id),
    );

    const flags: Record<string, unknown> = {};
    if (!contiguousFrames(frames)) flags.nonContiguousFrames = frames;
    if (missingObs.length) flags.observationMissingFrames = missingObs;
    if (missingTr.length) flags.translationMissingFrames = missingTr;
    if (missingMajors.length) flags.missingMajorSections = missingMajors;
    if (converted.missingHeadings.length) {
      flags.missingHeadings = converted.missingHeadings;
    }
    if (Object.keys(flags).length) {
      qualityFlags.push({ story: storyNum, ...flags });
    }

    const metrics = softMetrics(storyMarkdown, storyNum);
    const english = englishSkeleton[String(storyNum)];
    const formatDevs = [
      ...formatSkeletonDeviations(storyMarkdown).filter(
        // Superseded by the per-story English comparison below
        (c) => !(english && c === "pageBreakLandmarkMismatch"),
      ),
      ...storyFormatDeviations(storyMarkdown, { english }),
      // `>` in the study only where Word marks a quote (indent) or a verse
      ...(converted.communityStudyMarkdown &&
      quotesWithoutWordSource(
        converted.communityStudyMarkdown,
        docxQuoteSources(bytes),
      ).length
        ? ["quoteNotInWord"]
        : []),
    ];
    const allowedFormat = new Set(
      formatGapAllow.stories?.[String(storyNum)]?.checks ?? [],
    );
    const unexpectedFormat = formatDevs.filter((c) => !allowedFormat.has(c));
    if (unexpectedFormat.length) {
      unexplainedFormat.push({
        story: storyNum,
        deviations: unexpectedFormat,
        allDeviations: formatDevs,
      });
    }
    // ok=false when theological/journal counts are 0 but the source had those
    // sections (parser saw the heading path) — unless allowlisted as source gap.
    const countsBroken =
      (metrics.theologicalCount === 0 &&
        !allowedFormat.has("missingTheological") &&
        /^###\s+Pertanyaan[- ]*pertanyaan\s+Teologis/im.test(storyMarkdown)) ||
      (metrics.journalCount === 0 &&
        !allowedFormat.has("missingJournal") &&
        /^###\s+Refleksi Jurnal\s*$/im.test(storyMarkdown));
    const storyRow = {
      story: storyNum,
      ok:
        converted.missingHeadings.length === 0 &&
        contiguousFrames(frames) &&
        !countsBroken &&
        unexpectedFormat.length === 0,
      inputSource: "docx",
      softMetrics: metrics,
      formatDeviations: formatDevs,
      missingHeadings: converted.missingHeadings,
      quality: flags,
    };
    if (storyFilter) {
      const idx = report.stories.findIndex((s) => s.story === storyNum);
      if (idx >= 0) report.stories[idx] = storyRow;
      else report.stories.push(storyRow);
    } else {
      report.stories.push(storyRow);
    }
    console.log(
      `Converted story ${storyNum} ← docx → obs_story_${storyNum}.md (${storyMarkdown.length} chars, ${frames.length} frames)`,
    );

    // Compare against prior PDF-derived markdown for stories 1–16
    if (storyNum <= 16) {
      const saved = priorCompare?.stories?.find((s) => s.story === storyNum);
      const pdfMd = priorBundle?.stories?.[String(storyNum)];
      const pdfHeads =
        saved?.pdfHeadings ?? (pdfMd ? headingList(pdfMd) : null);
      const pdfFrameCount =
        saved?.pdfFrameCount ??
        (pdfMd ? frameIdsFromStory(pdfMd).length : null);
      if (pdfHeads) {
        const docxHeads = headingList(storyMarkdown);
        const headingDiffs: string[] = [];
        const max = Math.max(pdfHeads.length, docxHeads.length);
        for (let i = 0; i < max; i++) {
          if (pdfHeads[i] !== docxHeads[i]) {
            headingDiffs.push(
              `${pdfHeads[i] ?? "(missing)"}↔${docxHeads[i] ?? "(missing)"}`,
            );
          }
        }
        const pdfCount = pdfFrameCount ?? pdfHeads.filter((h) =>
          /^#{6,9}\s+\d{2}-\d{2}/.test(h),
        ).length;
        const allowedHeadingDiffs = allowedByStory[String(storyNum)] ?? [];
        const compareRow = {
          story: storyNum,
          pdfFrameCount: pdfCount,
          docxFrameCount: frames.length,
          frameCountMatch: pdfCount === frames.length,
          pdfHeadings: pdfHeads,
          docxHeadings: docxHeads,
          headingDiffs,
          allowedHeadingDiffs,
          note:
            headingDiffs.length || pdfCount !== frames.length
              ? "Docx is the newer source; live diffs vs fixed allowlist (docx-allowed-heading-diffs.json)."
              : "Exact heading + frame-count match",
        };
        if (storyFilter) {
          const idx = compareReport.stories.findIndex(
            (s) => s.story === storyNum,
          );
          if (idx >= 0) compareReport.stories[idx] = compareRow;
          else compareReport.stories.push(compareRow);
        } else {
          compareReport.stories.push(compareRow);
        }
      }
    }
  }

  /** Divergent TX kept as files; story markers stay ![[shared]] (finding C4.11). */
  const divergentTx: Array<Record<string, unknown>> = [];
  for (const [file, variants] of Object.entries(sharedTxCandidates)) {
    const best = pickBestSharedVariant(variants.map((v) => v.content));
    // T-086 anomaly edits on the published shared text (variants compare with the unedited pick)
    const reviewed = applyReviewAnomalies(0, "shared", best, file);
    await writeOut(path.join(TRANS_DIR, file), reviewed);
    bundle.transclusions[file] = reviewed;
    const base = file.replace(/\.md$/i, "");
    console.log(
      `Shared TX ${file}: picked among ${variants.length} story variants (${best.length} chars)`,
    );
    for (const { storyNum, content } of variants) {
      const sim = diceSimilarity(content, best);
      if (sim >= SHARED_TX_OVERRIDE_THRESHOLD) continue;
      const variantName = `${base}_story_${storyNum}.md`;
      await writeOut(path.join(TRANS_DIR, variantName), content);
      bundle.transclusions[variantName] = content;
      divergentTx.push({
        story: storyNum,
        shared: file,
        variant: variantName,
        similarity: Number(sim.toFixed(4)),
      });
      console.log(
        `  kept divergent ${variantName} (Dice ${(sim * 100).toFixed(1)}%); marker ![[${base}]] unchanged`,
      );
    }
  }
  if (divergentTx.length) {
    console.log(
      `Preserved ${divergentTx.length} divergent shared-section variant(s) without replacing markers`,
    );
  }

  // Assemble obs-devotionals-unit-N.md (units with stories only; skip 1–2).
  const devotionalsWritten: string[] = [];
  for (const entry of unitMap) {
    if (!entry.stories.length) continue;
    const header = unitHeaders.get(entry.unit);
    if (!header) {
      console.warn(
        `No AI header for unit ${entry.unit}; skipping obs-devotionals-unit-${entry.unit}.md`,
      );
      continue;
    }
    const sections: string[] = [];
    for (const sn of entry.stories) {
      const section = communityByStory.get(sn);
      if (section) sections.push(section);
    }
    if (!sections.length) continue;
    const fileName = `obs-devotionals-unit-${entry.unit}.md`;
    const content = buildDevotionalUnitFile({
      unit: entry.unit,
      headerTitleLine: header.titleLine,
      headerIntroLine: header.introLine,
      sections,
    });
    await writeOut(path.join(TRANS_DIR, fileName), content);
    bundle.transclusions[fileName] = content;
    devotionalsWritten.push(fileName);
    const unitDevs = unitFileDeviations(content);
    if (unitDevs.length) {
      unexplainedFormat.push({
        story: `unit-${entry.unit}`,
        deviations: unitDevs,
        allDeviations: unitDevs,
      });
    }
    console.log(
      `Wrote ${fileName} (${sections.length} Community Study section(s))`,
    );
  }

  // Drop stale community_study_* / old variants; keep devotionals + this run's divergent files.
  try {
    const tFiles = await readdir(TRANS_DIR);
    const keepVariants = new Set(
      divergentTx.map((d) => String(d.variant ?? "")),
    );
    const keepDevotionals = new Set(devotionalsWritten);
    for (const f of tFiles) {
      if (!f.endsWith(".md")) continue;
      if (SHARED_TX.has(f)) continue;
      if (keepVariants.has(f)) continue;
      if (keepDevotionals.has(f)) continue;
      if (/^obs-devotionals-unit-\d+\.md$/i.test(f)) {
        // Stale unit file from a prior run with different set
        await removeOut(path.join(TRANS_DIR, f));
        continue;
      }
      if (f.startsWith("community_study_")) {
        await removeOut(path.join(TRANS_DIR, f));
        continue;
      }
      if (
        /^(movement_2_drafting|movement_3_checking|movement_4|movement_5|conclusion)_story_\d+\.md$/.test(
          f,
        )
      ) {
        await removeOut(path.join(TRANS_DIR, f));
      }
    }
  } catch {
    /* none */
  }

  // Refresh bundle from disk
  const mdFiles = await readdir(OUT_DIR);
  for (const f of mdFiles) {
    const m = /^obs_story_(\d+)\.md$/.exec(f);
    if (!m) continue;
    bundle.stories[m[1]!] = await readFile(path.join(OUT_DIR, f), "utf8");
  }
  try {
    const tFiles = await readdir(TRANS_DIR);
    bundle.transclusions = {};
    for (const f of tFiles) {
      if (!f.endsWith(".md")) continue;
      bundle.transclusions[f] = await readFile(path.join(TRANS_DIR, f), "utf8");
    }
  } catch {
    /* none */
  }

  // Coverage: every non-empty docx paragraph must appear in this story's
  // markdown or its own transclusions (before shared-TX majority pick),
  // unless listed in the fixed intentional-omissions allowlist.
  for (const storyNum of storyNums) {
    const input = coverageInputs.get(storyNum);
    if (!input) continue;
    const unplaced = findUnplacedParagraphs(
      input.paragraphs,
      input.outputBlob,
      DOCX_INTENTIONAL_OMISSIONS,
    );
    if (unplaced.length) {
      unplacedByStory.push({ story: storyNum, paragraphs: unplaced });
      console.error(
        `Story ${storyNum}: ${unplaced.length} unplaced paragraph(s):`,
      );
      for (const p of unplaced.slice(0, 8)) {
        console.error(`  - ${p.slice(0, 120)}${p.length > 120 ? "…" : ""}`);
      }
      if (unplaced.length > 8) {
        console.error(`  … and ${unplaced.length - 8} more`);
      }
    }
  }

  // Merge quality flags when converting a single story
  let mergedQualityFlags = qualityFlags;
  if (storyFilter && priorCompare?.qualityFlags?.length) {
    const n = Number.parseInt(storyFilter, 10);
    mergedQualityFlags = [
      ...priorCompare.qualityFlags.filter((f) => f.story !== n),
      ...qualityFlags,
    ].sort(
      (a, b) => Number(a.story ?? 0) - Number(b.story ?? 0),
    );
  }

  let mergedUnplaced = unplacedByStory;
  type PriorCompareFull = PriorCompare & {
    unplacedParagraphs?: Array<Record<string, unknown>>;
  };
  const priorCompareFull = priorCompare as PriorCompareFull | null;
  if (storyFilter && priorCompareFull?.unplacedParagraphs?.length) {
    const n = Number.parseInt(storyFilter, 10);
    mergedUnplaced = [
      ...priorCompareFull.unplacedParagraphs.filter((f) => f.story !== n),
      ...unplacedByStory,
    ].sort((a, b) => Number(a.story ?? 0) - Number(b.story ?? 0));
  }

  await writeOut(BUNDLE_PATH, JSON.stringify(bundle) + "\n");
  console.log(`Wrote ${BUNDLE_PATH}`);
  await writeOut(REPORT_PATH, JSON.stringify(report, null, 2) + "\n");
  console.log(`Wrote ${REPORT_PATH}`);
  await writeOut(
    COMPARE_PATH,
    JSON.stringify(
      {
        ...compareReport,
        qualityFlags: mergedQualityFlags,
        unplacedParagraphs: mergedUnplaced,
        divergentTransclusions: divergentTx,
        unexplainedFormatDeviations: unexplainedFormat,
      },
      null,
      2,
    ) + "\n");
  console.log(`Wrote ${COMPARE_PATH}`);

  // Merge report: whole runs only (a --story run would drop the other 49).
  if (storyFilter) {
    console.warn(`--story run: ${path.basename(mergeReportPath)} not rewritten`);
  } else {
    const mergeReport = buildMergeReport({
      source: { repo: BAHTRAKU_REPO, commit: BAHTRAKU_COMMIT },
      stories: mergeByStory,
    });
    await writeFile(mergeReportPath, stringifyMergeReport(mergeReport), "utf8");
    console.log(
      `Wrote ${mergeReportPath} (${mergeReport.totals.differences} differences, ` +
        `${mergeReport.unclassified.length} unclassified: ours kept)`,
    );
  }

  // T-086 review decisions
  {
    const applied = reviewApplier.applied().length + reviewAnomaliesApplied.length;
    if (applied) console.log(`Review decisions applied: ${applied} (see review-report.json)`);
    for (const s of reviewApplier.skippedForms()) {
      console.warn(`  form ${s.key} could not be applied to ${s.caseKey}: ours kept`);
    }
    // Correction 1, item 2: an anomaly edit whose unit is gone is skipped, said and counted
    for (const k of reviewNotFound) console.warn(`  anomaly edit ${k}: its unit is not in the output any more; not applied`);
    if (reviewRedundant.length) {
      console.log(`Review decisions already given by another decision on the same unit: ${reviewRedundant.length}`);
    }
    for (const k of reviewSuperseded) console.warn(`  anomaly edit ${k}: obsolete in review-report.json and no longer fits; superseded`);
    if (reviewSuperseded.length) console.log(`Review decisions superseded by later ones: ${reviewSuperseded.length}`);
    const skipped = reviewApplier.skippedForms().length + reviewNotFound.length;
    if (skipped) console.warn(`Review decisions skipped: ${skipped} (ours kept; run npm run review:id)`);
    const problems = [...reviewApplier.problems(), ...reviewProblems];
    if (problems.length) {
      for (const p of problems) console.error(`  invalid review decision ${p.key}: ${p.reason}`);
      console.error(`${problems.length} invalid review decision(s) unresolved: ours kept; run npm run review:id`);
      process.exitCode = 1;
    }
  }

  if (mergedQualityFlags.length) {
    console.warn(
      `${mergedQualityFlags.length} story(ies) with quality flags (see compare/structure report)`,
    );
  }
  if (divergentTx.length) {
    console.warn(
      `${divergentTx.length} divergent TX variant(s) preserved (markers kept; see compare report)`,
    );
  }
  if (unexplainedFormat.length) {
    console.error(
      `${unexplainedFormat.length} story(ies) with format deviations outside docx-allowed-format-gaps.json`,
    );
    for (const row of unexplainedFormat.slice(0, 12)) {
      console.error(
        `  story ${row.story}: ${(row.deviations as string[]).join(", ")}`,
      );
    }
    process.exitCode = 1;
  }
  if (mergedUnplaced.length) {
    console.error(
      `${mergedUnplaced.length} story(ies) with unplaced paragraphs outside the intentional-omissions list`,
    );
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
