/**
 * T-086: hybrid review of id_obs-tf (plan-hibrido-2026-11-26).
 *
 * Usage:
 *   npm run review:id
 *   npm run review:id -- --answers=<answers.json> [--by=abel]
 *   npm run review:id -- --answers=<answers.json> --review=native   (native review: native limits)
 *   npm run review:id -- --native-fixes=<fixes.json>                ({"fixes":[{story, excerpt, text, reason}]})
 *   npm run review:id -- --native-cards                             (cards for what is still human)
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
import {
  buildCorpus,
  detectAnomalies,
  outputWordsOf,
  splitRepeatBoldSafe,
  type Anomaly,
  type DetectPart,
} from "../src/content/reviewAnomalies.js";
import { classifyDiff, REVIEW_RULES, type ClassifiedDiff } from "../src/content/reviewClassify.js";
import { communityRef, EN_COMMIT, EN_REPO, englishConventions, loadEnglishClone, storySources } from "../src/content/reviewSources.js";
import {
  appliedAnomalyEditKeys,
  DECISIONS_NOTE,
  groupEditDecisions,
  keepAppliedGroupItems,
  importAnswers,
  locateNativeFix,
  nativeFixTargets,
  type NativeFixRequest,
  type NativePart,
  parseDecisionsFile,
  resolveDecisions,
  stringifyDecisionsFile,
  type ReviewDecision,
  type Targets,
} from "../src/content/reviewDecisions.js";
import {
  buildCards,
  buildConsistencyList,
  buildReviewReport,
  CARD_EXCLUDED_RULES,
  codeDecisions,
  deferBoldForms,
  stringifyCompact,
} from "../src/content/reviewCards.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT_DIR = path.join(ROOT, "data", "obs-tf-md", "id");
const BUNDLE = path.join(OUT_DIR, "bundle.json");
const MERGE_REPORT = path.join(OUT_DIR, "bahtraku-merge-report.json");
export const DECISIONS_PATH = path.join(OUT_DIR, "review-decisions.json");
const REPORT_PATH = path.join(OUT_DIR, "review-report.json");
const CARDS_DIR = path.join(OUT_DIR, "review-cards");
const NATIVE_CARDS_DIR = path.join(OUT_DIR, "review-cards-native");
export const GROUPS_PATH = path.join(OUT_DIR, "review-groups.json");
const CONSISTENCY_PATH = path.join(OUT_DIR, "review-consistency.json");
const SAFE_GROUP = "group:repeat-bold-safe";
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
  const classified: ClassifiedDiff[] = merge.unclassified.map((d) => classifyDiff(d, conv));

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
    // Correction 1, item 6: «elsewhere in the story» = the story, its whole unit file, its variants and the shared files
    const ref = communityRef(s.story);
    const variants = Object.entries(bundle.transclusions)
      .filter(([f]) => f.endsWith(`_story_${n}.md`))
      .map(([, t]) => t);
    const outputWords = outputWordsOf([s.story, ref ? bundle.transclusions[ref.file] ?? "" : s.community ?? "", ...variants, ...shared]);
    const parts: DetectPart[] = [{ story: n, part: "story", markdown: s.story, english: s.enStory }];
    if (s.community) parts.push({ story: n, part: "community", markdown: s.community, english: s.enCommunity });
    for (const p of parts) anomalies.push(...detectAnomalies(p, { corpus, wordParagraphs, outputWords }));
  }
  for (const f of SHARED) {
    const md = bundle.transclusions[f];
    if (!md) continue;
    anomalies.push(...detectAnomalies({ story: 0, part: "shared", name: f, markdown: md, english: en.tx.get(f) ?? null }, { corpus }));
  }

  // Correction 1, item 8: form-only differences whose bold term is wrong wait for their anomaly
  const diffs = deferBoldForms(classified, anomalies);
  // Correction 1, item 10: safe repetitions without bold → a group only Abel can switch on
  const { safe, rest } = splitRepeatBoldSafe(anomalies);
  const safeNow = safe.map((a) => ({ key: a.key, story: a.story, part: a.part, block: a.block, excerpt: a.excerpt, text: a.text }));
  // Items already applied by convert (approved group) are no longer detected: keep them, or the next convert drops them
  type Item = (typeof safeNow)[number];
  const previousItems: Item[] = existsSync(GROUPS_PATH)
    ? ((JSON.parse(readFileSync(GROUPS_PATH, "utf8")) as Record<string, Item[]>)[SAFE_GROUP] ?? [])
    : [];
  const asEdits = previousItems.map((it) => ({
    key: it.key,
    decision: "edit" as const,
    text: it.text,
    excerpt: it.excerpt,
    reason: SAFE_GROUP,
    by: "abel" as const,
    date: TODAY,
  }));
  const appliedGroup = new Set<string>();
  for (let n = 1; n <= 50; n++) {
    const s = sources.get(n)!;
    for (const k of appliedAnomalyEditKeys({ story: n, part: "story", markdown: s.story }, asEdits)) appliedGroup.add(k);
    if (s.community) for (const k of appliedAnomalyEditKeys({ story: n, part: "community", markdown: s.community }, asEdits)) appliedGroup.add(k);
  }
  const groupItems = keepAppliedGroupItems(previousItems, safeNow, appliedGroup);
  writeFileSync(
    GROUPS_PATH,
    stringifyCompact({
      note:
        "T-086 group decisions. `group:repeat-bold-safe`: translation questions whose only finding is the term repeated " +
        "without bold, the term once after «Bagaimana…». Applied by convert:id:docx only when review-decisions.json has " +
        "an entry with this key, `by: \"abel\"`, `decision: \"theirs\"`. Off until then.",
      [SAFE_GROUP]: groupItems,
    }),
    "utf8",
  );
  writeFileSync(CONSISTENCY_PATH, stringifyCompact(buildConsistencyList(anomalies)), "utf8");

  // 3. Decisions: previous file, answers, code decisions, validation
  let previous: ReviewDecision[] = [];
  if (existsSync(DECISIONS_PATH)) previous = parseDecisionsFile(readFileSync(DECISIONS_PATH, "utf8")).decisions;
  const targets: Targets = {
    cases: new Map(diffs.map((d) => [d.key, { key: d.key, ours: d.ours, theirs: d.theirs }])),
    forms: new Set(diffs.flatMap((d) => d.forms)),
    anomalies: new Map(anomalies.map((a) => [a.key, { key: a.key, rule: a.rule, unitText: a.unitText, excerpt: a.excerpt, source: a.source }])),
    groups: new Set([SAFE_GROUP]),
  };
  let kept = previous.filter((d) => !(d.by === "code" && d.reason in REVIEW_RULES));
  // Native review (27 nov): fixes outside the cards (rule native-fix) are targets while their unit is in the output
  const nativeParts: NativePart[] = [];
  for (let n = 1; n <= 50; n++) {
    const s = sources.get(n)!;
    nativeParts.push({ story: n, part: "story", markdown: s.story });
    if (s.community) nativeParts.push({ story: n, part: "community", markdown: s.community });
  }
  for (const f of SHARED) if (bundle.transclusions[f]) nativeParts.push({ story: 0, part: "shared", name: f, markdown: bundle.transclusions[f]! });
  for (const [k, t] of nativeFixTargets(previous, nativeParts)) targets.anomalies.set(k, t);
  const fixesFile = arg("--native-fixes");
  if (fixesFile) {
    const { fixes } = JSON.parse(readFileSync(fixesFile, "utf8")) as { fixes: NativeFixRequest[] };
    let added = 0;
    for (const f of fixes) {
      const r = locateNativeFix(nativeParts, f, TODAY);
      if (!r.ok) {
        console.log(`  native fix refused (story ${f.story}, «${f.excerpt.slice(0, 60)}»): ${r.reason}`);
        continue;
      }
      kept = [...kept.filter((d) => d.key !== r.decision.key), r.decision];
      for (const [k, t] of nativeFixTargets([r.decision], nativeParts)) targets.anomalies.set(k, t);
      added++;
    }
    console.log(`Native fixes ${fixesFile}: ${added} added, ${fixes.length - added} refused`);
  }
  const answersFile = arg("--answers");
  if (answersFile) {
    const by = arg("--by") === "abel" ? "abel" : "ai";
    const review = arg("--review") === "native" ? "native" : undefined;
    const imp = importAnswers(JSON.parse(readFileSync(answersFile, "utf8")), targets, kept, by, TODAY, review);
    kept = imp.decisions;
    console.log(`Imported ${answersFile}${review ? " (native review)" : ""}: ${imp.rejected.length} answer(s) rejected`);
    for (const r of imp.rejected) console.log(`  rejected ${r.key}: ${r.reason}`);
  }
  // Anomaly edits already applied by convert: their unit changed, so the key is gone. Correction 1, item 4:
  // counted as applied only when undoing them in their own unit gives back the unit the key names.
  const gone = kept.filter((d) => d.key.startsWith("anomaly|") && d.decision === "edit" && !targets.anomalies.has(d.key));
  const appliedSet = new Set<string>();
  for (let n = 1; n <= 50; n++) {
    const s = sources.get(n)!;
    for (const k of appliedAnomalyEditKeys({ story: n, part: "story", markdown: s.story }, gone)) appliedSet.add(k);
    if (s.community) for (const k of appliedAnomalyEditKeys({ story: n, part: "community", markdown: s.community }, gone)) appliedSet.add(k);
  }
  for (const f of SHARED) {
    for (const k of appliedAnomalyEditKeys({ story: 0, part: "shared", name: f, markdown: bundle.transclusions[f] ?? "" }, gone)) appliedSet.add(k);
  }
  const appliedAnomalyEdits = [...appliedSet].sort();
  const pendingCheck = kept.filter((d) => !appliedSet.has(d.key));
  const overridden = new Set(kept.map((d) => d.key));
  const code = codeDecisions(diffs, previous, TODAY).filter((d) => !overridden.has(d.key));
  const resolution = resolveDecisions([...code, ...pendingCheck], targets, TODAY);
  const finalDecisions = [...resolution.decisions, ...kept.filter((d) => appliedAnomalyEdits.includes(d.key))];
  writeFileSync(DECISIONS_PATH, stringifyDecisionsFile({ note: DECISIONS_NOTE, decisions: finalDecisions }), "utf8");

  // 4. Cards (only what is undecided) and report
  const cards = buildCards({ diffs, anomalies: rest, decisions: finalDecisions, sources, unresolved: resolution.unresolved });
  rmSync(CARDS_DIR, { recursive: true, force: true });
  mkdirSync(CARDS_DIR, { recursive: true });
  for (const [name, content] of cards.files) writeFileSync(path.join(CARDS_DIR, name), content, "utf8");
  // Native review (27 nov): cards for what is still `human`, in their own folder
  if (process.argv.includes("--native-cards")) {
    const nativeCards = buildCards({
      diffs,
      anomalies: rest,
      decisions: finalDecisions.filter((d) => d.decision !== "human"),
      sources,
      unresolved: [],
    });
    rmSync(NATIVE_CARDS_DIR, { recursive: true, force: true });
    mkdirSync(NATIVE_CARDS_DIR, { recursive: true });
    for (const [name, content] of nativeCards.files) writeFileSync(path.join(NATIVE_CARDS_DIR, name), content, "utf8");
    console.log(`Native cards (decisions still human): ${NATIVE_CARDS_DIR} (${nativeCards.chars} chars)`);
  }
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
  const approved = groupEditDecisions(finalDecisions, { [SAFE_GROUP]: groupItems }).length > 0;
  const cardAnomalies = rest.filter((a) => !CARD_EXCLUDED_RULES.has(a.rule));
  const cardsByRule: Record<string, number> = {};
  for (const a of cardAnomalies) cardsByRule[a.rule] = (cardsByRule[a.rule] ?? 0) + 1;
  const extended = {
    ...report,
    totals: {
      ...report.totals,
      anomaliesInCards: cardAnomalies.length,
      anomaliesInCardsByRule: Object.fromEntries(Object.entries(cardsByRule).sort(([a], [b]) => (a < b ? -1 : 1))),
      repeatBoldSafe: groupItems.length,
      consistencyForAbel: anomalies.filter((a) => CARD_EXCLUDED_RULES.has(a.rule)).length,
      deferredToAnomaly: diffs.filter((d) => d.rule === "2:form-bold-anomaly" && d.by === "anomaly").length,
    },
    groups: { [SAFE_GROUP]: { units: groupItems.length, approvedByAbel: approved } },
    deferredToAnomaly: diffs
      .filter((d) => d.rule === "2:form-bold-anomaly")
      .map((d) => ({ key: d.key, anomalyKeys: d.anomalyKeys ?? [] })),
  };
  writeFileSync(REPORT_PATH, stringifyCompact(extended as unknown as Record<string, unknown>), "utf8");

  const t = report.totals;
  console.log(
    `${t.differences} differences: ${Object.entries(t.byRule).map(([k, v]) => `${k} ${v}`).join(", ")}\n` +
      `code decisions ${t.decidedByCode}; AI cases ${t.aiCases}; forms ${t.forms} (${t.formCases} cases); anomalies ${t.anomalies}\n` +
      `pending: ${t.pending.cases} cases, ${t.pending.forms} forms, ${t.pending.anomalies} anomalies; cards ${t.cardsChars} chars\n` +
      `in cards: ${extended.totals.anomaliesInCards} anomalies; repeat-bold safe ${groupItems.length} (${SAFE_GROUP}: ${approved ? "ON, approved by Abel" : "off until Abel approves"}); ` +
      `consistency list ${extended.totals.consistencyForAbel}; deferred to anomaly ${extended.totals.deferredToAnomaly}\n` +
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
