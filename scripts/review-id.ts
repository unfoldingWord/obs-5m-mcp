/**
 * T-086: hybrid review of id_obs-tf (plan-hibrido-2026-11-26).
 *
 * Usage:
 *   npm run review:id
 *   npm run review:id -- --answers=<answers.json> [--by=abel]
 *
 * Reads (never writes) the output: data/obs-tf-md/id/bundle.json and
 * bahtraku-merge-report.json. Inputs that are not versioned (data only, nothing
 * from them runs): the Word files in data/incoming-docx/ and a clone of
 * unfoldingWord/en_obs-tf at EN_COMMIT in data/incoming-en/.
 *
 * Writes:
 *   data/obs-tf-md/id/review-decisions.json   code decisions (+ AI/Abel ones kept or imported)
 *   data/obs-tf-md/id/review-cards/*.json     what is still undecided, for the AI
 *   data/obs-tf-md/id/review-report.json      counts by rule, decision, story
 * The output itself does not change: `npm run convert:id:docx -- --offline`
 * applies the decisions. Exits 1 while a decision is invalid and unresolved.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { extractDocxParagraphTexts } from "../src/content/docxToObsTfMd.js";
import { buildCorpus, detectAnomalies, outputWordsOf, type Anomaly, type DetectPart } from "../src/content/reviewAnomalies.js";
import { classifyDiff, REVIEW_RULES, type ClassifiedDiff } from "../src/content/reviewClassify.js";
import { EN_COMMIT, EN_REPO, englishConventions, loadEnglishClone, storySources } from "../src/content/reviewSources.js";
import {
  DECISIONS_NOTE,
  importAnswers,
  parseDecisionsFile,
  resolveDecisions,
  stringifyDecisionsFile,
  type ReviewDecision,
  type Targets,
} from "../src/content/reviewDecisions.js";
import { buildCards, buildReviewReport, codeDecisions, stringifyCompact } from "../src/content/reviewCards.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT_DIR = path.join(ROOT, "data", "obs-tf-md", "id");
const BUNDLE = path.join(OUT_DIR, "bundle.json");
const MERGE_REPORT = path.join(OUT_DIR, "bahtraku-merge-report.json");
export const DECISIONS_PATH = path.join(OUT_DIR, "review-decisions.json");
const REPORT_PATH = path.join(OUT_DIR, "review-report.json");
const CARDS_DIR = path.join(OUT_DIR, "review-cards");
const DOCX_DIR = path.join(ROOT, "data", "incoming-docx");
const SHARED = ["movement_2_drafting.md", "movement_3_checking.md", "movement_4.md", "movement_5.md", "conclusion.md"];

function arg(flag: string): string | undefined {
  const hit = process.argv.find((a) => a.startsWith(`${flag}=`));
  return hit ? hit.slice(flag.length + 1) : undefined;
}

const EN_DIR = arg("--en") ?? path.join(ROOT, "data", "incoming-en");
const TODAY = arg("--date") ?? new Date().toISOString().slice(0, 10);

function docxParagraphs(story: number): string[] | undefined {
  const f = path.join(DOCX_DIR, `OBS ${story} (Indonesia).docx`);
  if (!existsSync(f)) return undefined;
  return extractDocxParagraphTexts(new Uint8Array(readFileSync(f)));
}

function main() {
  const bundle = JSON.parse(readFileSync(BUNDLE, "utf8")) as { stories: Record<string, string>; transclusions: Record<string, string> };
  const merge = JSON.parse(readFileSync(MERGE_REPORT, "utf8")) as {
    unclassified: Array<{ story: number; part: string; block: string; unit: number; ours: string; theirs: string }>;
  };
  const en = loadEnglishClone(EN_DIR);

  // Sources per story (ours from the bundle, English from the clone) and English conventions
  const sources = storySources(bundle, en);
  const conv = englishConventions(sources);

  // 1. Classifier
  const diffs: ClassifiedDiff[] = merge.unclassified.map((d) => classifyDiff(d, conv));

  // 2. Detector
  const corpus = buildCorpus(
    [...Object.values(bundle.stories), ...Object.values(bundle.transclusions)],
    [...en.stories.values(), ...en.tx.values()],
  );
  const shared = SHARED.map((f) => bundle.transclusions[f] ?? "");
  const anomalies: Anomaly[] = [];
  let wordStories = 0;
  for (let n = 1; n <= 50; n++) {
    const s = sources.get(n)!;
    const wordParagraphs = docxParagraphs(n);
    if (wordParagraphs) wordStories++;
    const outputWords = outputWordsOf([s.story, s.community ?? "", ...shared]);
    const parts: DetectPart[] = [{ story: n, part: "story", markdown: s.story, english: s.enStory }];
    if (s.community) parts.push({ story: n, part: "community", markdown: s.community, english: s.enCommunity });
    for (const p of parts) anomalies.push(...detectAnomalies(p, { corpus, wordParagraphs, outputWords }));
  }
  for (const f of SHARED) {
    const md = bundle.transclusions[f];
    if (!md) continue;
    anomalies.push(...detectAnomalies({ story: 0, part: "shared", name: f, markdown: md, english: en.tx.get(f) ?? null }, { corpus }));
  }

  // 3. Decisions: previous file, answers, code decisions, validation
  let previous: ReviewDecision[] = [];
  if (existsSync(DECISIONS_PATH)) previous = parseDecisionsFile(readFileSync(DECISIONS_PATH, "utf8")).decisions;
  const targets: Targets = {
    cases: new Map(diffs.map((d) => [d.key, { key: d.key, ours: d.ours, theirs: d.theirs }])),
    forms: new Set(diffs.flatMap((d) => d.forms)),
    anomalies: new Map(anomalies.map((a) => [a.key, { key: a.key, rule: a.rule, unitText: a.unitText, excerpt: a.excerpt, source: a.source }])),
  };
  let kept = previous.filter((d) => !(d.by === "code" && d.reason in REVIEW_RULES));
  const answersFile = arg("--answers");
  if (answersFile) {
    const by = arg("--by") === "abel" ? "abel" : "ai";
    const imp = importAnswers(JSON.parse(readFileSync(answersFile, "utf8")), targets, kept, by, TODAY);
    kept = imp.decisions;
    console.log(`Imported ${answersFile}: ${imp.rejected.length} answer(s) rejected`);
    for (const r of imp.rejected) console.log(`  rejected ${r.key}: ${r.reason}`);
  }
  // Anomaly edits already applied by convert: their unit changed, so the key is gone; the edited text is there.
  const appliedAnomalyEdits: string[] = [];
  const pendingCheck = kept.filter((d) => {
    if (!d.key.startsWith("anomaly|") || d.decision !== "edit" || targets.anomalies.has(d.key)) return true;
    const story = Number(d.key.split("|")[1]);
    const texts = story === 0 ? shared : [sources.get(story)?.story ?? "", sources.get(story)?.community ?? ""];
    if (texts.some((t) => t.includes(d.text!))) {
      appliedAnomalyEdits.push(d.key);
      return false;
    }
    return true;
  });
  const overridden = new Set(kept.map((d) => d.key));
  const code = codeDecisions(diffs, previous, TODAY).filter((d) => !overridden.has(d.key));
  const resolution = resolveDecisions([...code, ...pendingCheck], targets, TODAY);
  const finalDecisions = [...resolution.decisions, ...kept.filter((d) => appliedAnomalyEdits.includes(d.key))];
  writeFileSync(DECISIONS_PATH, stringifyDecisionsFile({ note: DECISIONS_NOTE, decisions: finalDecisions }), "utf8");

  // 4. Cards (only what is undecided) and report
  const cards = buildCards({ diffs, anomalies, decisions: finalDecisions, sources, unresolved: resolution.unresolved });
  rmSync(CARDS_DIR, { recursive: true, force: true });
  mkdirSync(CARDS_DIR, { recursive: true });
  for (const [name, content] of cards.files) writeFileSync(path.join(CARDS_DIR, name), content, "utf8");
  const report = buildReviewReport({
    diffs,
    anomalies,
    decisions: finalDecisions,
    resolution,
    cardsChars: cards.chars,
    source: {
      mergeReport: "data/obs-tf-md/id/bahtraku-merge-report.json (unclassified)",
      english: `${EN_REPO} ${EN_COMMIT.slice(0, 7)} (data/incoming-en)`,
      word: `data/incoming-docx: ${wordStories} of 50 Word files`,
    },
    appliedAnomalyEdits,
  });
  writeFileSync(REPORT_PATH, stringifyCompact(report as unknown as Record<string, unknown>), "utf8");

  const t = report.totals;
  console.log(
    `${t.differences} differences: ${Object.entries(t.byRule).map(([k, v]) => `${k} ${v}`).join(", ")}\n` +
      `code decisions ${t.decidedByCode}; AI cases ${t.aiCases}; forms ${t.forms} (${t.formCases} cases); anomalies ${t.anomalies}\n` +
      `pending: ${t.pending.cases} cases, ${t.pending.forms} forms, ${t.pending.anomalies} anomalies; cards ${t.cardsChars} chars\n` +
      `obsolete ${t.obsolete}; unresolved ${t.unresolved}; human after retry ${t.humanAfterRetry}`,
  );
  if (wordStories < 50) console.warn(`Only ${wordStories} of 50 Word files in ${DOCX_DIR}: the Word rules ran on those only.`);
  if (resolution.unresolved.length) {
    for (const p of resolution.unresolved) console.error(`invalid (attempt ${p.attempt}): ${p.key}: ${p.reason}`);
    console.error("Invalid decisions unresolved: see review-cards/retry.json.");
    process.exit(1);
  }
}

main();
