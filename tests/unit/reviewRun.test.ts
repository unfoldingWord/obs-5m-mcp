/**
 * T-086 on the real data: the classifier reproduces the 939 unclassified
 * differences of T-084 with the versioned figures per rule, and the detector
 * finds the calibration errors of stories 12, 33 and 37 that the task calls
 * detectable. Needs the (unversioned) en_obs-tf clone and Word files: skipped
 * without them.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { extractDocxParagraphTexts } from "../../src/content/docxToObsTfMd.js";
import { buildCorpus, detectAnomalies, outputWordsOf, type Anomaly } from "../../src/content/reviewAnomalies.js";
import { classifyDiff } from "../../src/content/reviewClassify.js";
import { groupEditDecisions, parseDecisionsFile, type GroupItem, type ReviewDecision } from "../../src/content/reviewDecisions.js";
import { englishConventions, loadEnglishClone, storySources } from "../../src/content/reviewSources.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const OUT = path.join(ROOT, "data", "obs-tf-md", "id");
const EN = path.join(ROOT, "data", "incoming-en");
const DOCX = path.join(ROOT, "data", "incoming-docx");
const haveEn = existsSync(path.join(EN, ".git"));
const haveDocx = existsSync(DOCX) && readdirSync(DOCX).filter((f) => /^OBS \d+ \(Indonesia\)\.docx$/i.test(f)).length === 50;

const load = () => {
  const bundle = JSON.parse(readFileSync(path.join(OUT, "bundle.json"), "utf8"));
  const sources = storySources(bundle, loadEnglishClone(EN));
  return { bundle, sources };
};

// Correction 1, item 5: say so when these tests do not run
if (!haveEn) console.warn(`reviewRun: SKIPPED — no en_obs-tf clone in ${EN} (clone it at 59f74b7 to run the real-data checks)`);
if (!haveDocx) console.warn(`reviewRun: SKIPPED (calibration) — the 50 Word files are not in ${DOCX}`);

describe.skipIf(!haveEn)("classifier on the T-084 merge report", () => {
  it("classifies the unclassified differences with fixed figures per rule (not read from a generated report)", () => {
    const { sources } = load();
    const conv = englishConventions(sources);
    const merge = JSON.parse(readFileSync(path.join(OUT, "bahtraku-merge-report.json"), "utf8"));
    const diffs = merge.unclassified.map((d: Parameters<typeof classifyDiff>[0]) => classifyDiff(d, conv));
    // 939 before correction 1; item 9 joined «Pertanyaan- Pertanyaan» (8, 45, 46, 48) and «Detail- detail» (49): 4 fewer
    expect(diffs.length).toBe(935);
    const byRule: Record<string, number> = {};
    for (const d of diffs) byRule[d.rule] = (byRule[d.rule] ?? 0) + 1;
    expect(byRule).toEqual({
      "2:form": 317,
      "2:form-english": 346,
      "3:hyphen-other": 35,
      "3:hyphen-reduplication": 31,
      "4:empty-side": 9,
      "4:words": 197,
    });
    // Every code decision in the versioned file is one the classifier makes now (item 8 holds some back)
    const code = new Set(diffs.filter((d: { by: string }) => d.by === "code").map((d: { key: string }) => d.key));
    const file = parseDecisionsFile(readFileSync(path.join(OUT, "review-decisions.json"), "utf8"));
    const codeInFile = file.decisions.filter((d) => d.by === "code" && d.decision === "ours");
    expect(codeInFile.every((d) => code.has(d.key))).toBe(true);
    // 326 before the AI decisions were applied. +1: 21-08 unit 3 was held back as 2:form-bold-anomaly (its bold
    // glued the explanation); the applied AI edits anomaly|21|trans:21-08|trans-term-glued|67c4ff73c305|ec358d75f197
    // (and the same text for trans-term-too-long) fixed that bold, so the case is plain 2:form and code signs it ours
    // (2:form 295 → 296, 2:form-bold-anomaly 22 → 21 in the review run).
    // +2 (327 → 329) from the native review (review: "native"): two cases held back as 2:form-bold-anomaly are plain
    // 2:form now that native edits rewrote their unit, so code signs them ours:
    // - case|14|trans:14-08|8184af04880e|31cce55f5778 (held back by …|trans-term-glued|8184af04880e|aca485c7ca47):
    //   anomaly|14|trans:14-08|trans-question-no-bold|8184af04880e|17e423d578d9 bolded the term in the question;
    // - case|34|trans:34-10|177e5d780b14|0a0f091ed54e (held back by …|trans-question-bold-period|…|257d30bfb86d):
    //   anomaly|34|trans:34-10|native-fix|177e5d780b14|28461ce6d5ff split the glued notes and fixed «t**etapi».
    expect(codeInFile.length).toBe(329);
    expect(codeInFile.find((d) => d.key === "case|14|trans:14-08|8184af04880e|31cce55f5778")?.reason).toBe("2:form");
    expect(codeInFile.find((d) => d.key === "case|34|trans:34-10|177e5d780b14|0a0f091ed54e")?.reason).toBe("2:form");
    expect(codeInFile.find((d) => d.key === "case|21|trans:21-08|67c4ff73c305|a540f25f5e5e")?.reason).toBe("2:form");
  });
});

describe.skipIf(!haveEn || !haveDocx)("detector on the calibration stories (12, 33, 37)", () => {
  it("finds the errors the calibration marked detectable, or they are fixed by an approved decision", { timeout: 120_000 }, () => {
    const { bundle, sources } = load();
    const en = loadEnglishClone(EN);
    const corpus = buildCorpus(
      [...Object.values(bundle.stories as Record<string, string>), ...Object.values(bundle.transclusions as Record<string, string>)],
      [...en.stories.values(), ...en.tx.values()],
    );
    const shared = ["movement_2_drafting.md", "movement_3_checking.md", "movement_4.md", "movement_5.md", "conclusion.md"].map(
      (f) => bundle.transclusions[f] as string,
    );
    // Approved anomaly edits (AI/Abel edits and approved groups) already in the output. A calibration error they
    // fixed is handled if the detector still finds it in the text with those edits undone.
    const decisions: ReviewDecision[] = parseDecisionsFile(readFileSync(path.join(OUT, "review-decisions.json"), "utf8")).decisions;
    const groupsFile = path.join(OUT, "review-groups.json");
    const groups = existsSync(groupsFile)
      ? (Object.fromEntries(
          Object.entries(JSON.parse(readFileSync(groupsFile, "utf8")) as Record<string, unknown>).filter(([k]) => k.startsWith("group:")),
        ) as Record<string, GroupItem[]>)
      : {};
    const approved = [
      ...groupEditDecisions(decisions, groups),
      ...decisions.filter((d) => d.key.startsWith("anomaly|") && d.decision === "edit" && d.by !== "code"),
    ].filter((d) => d.text != null && d.excerpt != null);
    const undo = (story: number, md: string) =>
      approved
        .filter((d) => d.key.startsWith(`anomaly|${story}|`))
        .reduce((t, d) => t.split(d.text!).join(d.excerpt!), md);
    const found: Anomaly[] = [];
    const foundUndone: Anomaly[] = [];
    for (const n of [12, 33, 37]) {
      const s = sources.get(n)!;
      const wordParagraphs = extractDocxParagraphTexts(new Uint8Array(readFileSync(path.join(DOCX, `OBS ${n} (Indonesia).docx`))));
      const outputWords = outputWordsOf([s.story, s.community ?? "", ...shared]);
      const ctx = { corpus, wordParagraphs, outputWords };
      found.push(...detectAnomalies({ story: n, part: "story", markdown: s.story, english: s.enStory }, ctx));
      found.push(...detectAnomalies({ story: n, part: "community", markdown: s.community!, english: s.enCommunity }, ctx));
      foundUndone.push(...detectAnomalies({ story: n, part: "story", markdown: undo(n, s.story), english: s.enStory }, ctx));
      foundUndone.push(...detectAnomalies({ story: n, part: "community", markdown: undo(n, s.community!), english: s.enCommunity }, ctx));
    }
    // Fixed by an approved decision: found before the edit, the key is approved and its text is in the output
    const fixedByDecision = foundUndone.filter((a) => {
      const d = approved.find((x) => x.key === a.key);
      const s = sources.get(a.story)!;
      return Boolean(d) && `${s.story}\n${s.community ?? ""}`.includes(d!.text!);
    });
    const handled = () => [...found, ...fixedByDecision];
    found.push(
      ...detectAnomalies(
        { story: 0, part: "shared", name: "movement_3_checking.md", markdown: bundle.transclusions["movement_3_checking.md"], english: en.tx.get("movement_3_checking.md")! },
        { corpus },
      ),
    );
    const has = (story: number, rule: string, test: (a: Anomaly) => boolean = () => true) =>
      handled().some((a) => a.story === story && a.rule === rule && test(a));
    const txt = (s: string) => (a: Anomaly) => `${a.excerpt} ${a.unitText} ${a.source ?? ""}`.includes(s);
    // Calibration errors fixed in the output by an applied AI decision that the undo above cannot replay (a case
    // edit, a shared file, or a unit whose hash moved with other edits). Each names the decision(s) and what must
    // be gone from the output; the decision must be an applied edit/theirs (by "ai" or "abel") whose text is there.
    // Spaces squashed; a period at the end of a bold term compared outside the bold, because the code applies the
    // term-close form after the edits (37-02: the edit wrote «hari.**», the output has «hari**.»)
    const squash = (s: string) => s.replace(/\s+/g, " ").replace(/\.\*\*/g, "**.").trim();
    const byKey = new Map(decisions.map((d) => [d.key, d]));
    // Story text plus its community section (in a devotionals transclusion), as the detector reads them
    const outputOf = (story: number) => {
      if (story === 0) return bundle.transclusions["movement_3_checking.md"] as string;
      const s = sources.get(story)!;
      return `${s.story}\n${s.community ?? ""}`;
    };
    const FIXED_BY: Record<string, { story: number; keys: string[]; gone: RegExp }> = {
      // Typo fixed in the confession-of-faith quote (the edit also drops the period after the reference)
      "12 E8 seperrti": { story: 12, keys: ["anomaly|12|cs:0|bibleref-period|88760e511402|88760e511402"], gone: /seperrti/ },
      // «minutes» → «menit» in both community-section headings (case edits)
      "12 E9/E10 minutes": {
        story: 12,
        keys: ["case|12|cs:1|9bb9033df934|b0567d64709b", "case|12|cs:3|4bb2177382eb|25df19165075"],
        gone: /minutes/,
      },
      // «apapun» → «apa pun» (phase 4: a word split is one character for the validator, then re-asked)
      "37 E21 apapun": { story: 37, keys: ["anomaly|37|disc:2|nonstandard-spelling|cff56b6ea190|de91d1f118f2"], gone: /apapun/ },
      // The double-space anomaly (anomaly|12|cs:1|double-space|…) is "covered by" this edit of the same paragraph
      "12 E12 double space": { story: 12, keys: ["anomaly|12|cs:1|bibleref-period|9131241fb303|9131241fb303"], gone: /\S {2,}\S/ },
      // Shared movement_3_checking.md: unbalanced «**.***» rewritten
      "E17 **.***": {
        story: 0,
        keys: ["anomaly|0|shared:movement_3_checking.md#pre:h1|asterisks-unbalanced|616fc70def36|616fc70def36"],
        gone: /\*\*\.\*\*\*/,
      },
      // Explanation after **terhimpit** capitalized (case edit)
      "33 E1 terhimpit": { story: 33, keys: ["case|33|trans:33-04|be50a4ca4c97|a18b72279f4c"], gone: /^\*\*terhimpit\*\* \p{Ll}/mu },
      // The glued-term anomaly of 37-01 is "covered by" this edit (bold now ends at the term)
      "37 E01 glued": {
        story: 37,
        keys: ["anomaly|37|trans:37-01|repeated-word|3b45471ecc64|c4d7e99ded2a"],
        gone: /Lazarus Lazarus sangat sakit\*\*/,
      },
      "37 E02 cut": {
        story: 37,
        keys: ["anomaly|37|trans:37-02|trans-term-cut|a6289d4b2df9|dc2afaf951ea"],
        gone: /\*\*tetapi Dia menunggu di mana\*\* Dia/,
      },
      // Hyphen → dash in 37-04 (the calibration error) and the same sentence in 37-06
      "37 E17 hipotesis-apa": {
        story: 37,
        keys: [
          "anomaly|37|trans:37-04|hyphen-where-english-dash|4889eaffa31d|258c91157f57",
          "anomaly|37|trans:37-06|hyphen-where-english-dash|e50a1342d7a5|a63d13c9cc7b",
        ],
        gone: /hipotesis-apa/,
      },
    };
    const fixedBy = (name: string) => {
      const f = FIXED_BY[name]!;
      const out = squash(outputOf(f.story));
      const applied = f.keys.every((k) => {
        const d = byKey.get(k);
        return (
          d != null &&
          (d.by === "ai" || d.by === "abel") &&
          (d.decision === "edit" || d.decision === "theirs") &&
          d.text != null &&
          out.includes(squash(d.text))
        );
      });
      return applied && !f.gone.test(outputOf(f.story));
    };
    // 37 E13: repetitions now bolded by applied edits (AI anomaly edits and Abel's group:repeat-bold-safe) count as handled
    const repeatBoldApplied = new Set(
      approved
        .filter((d) => d.key.startsWith("anomaly|37|") && d.key.includes("|trans-repeat-not-bold|"))
        .filter((d) => squash(outputOf(37)).includes(squash(d.text!)))
        .map((d) => d.key),
    );
    const repeatFound = handled().filter((a) => a.story === 37 && a.rule === "trans-repeat-not-bold");
    const repeatHandled = repeatFound.length + [...repeatBoldApplied].filter((k) => !repeatFound.some((a) => a.key === k)).length;
    const expected: Array<[string, boolean]> = [
      ["12 E2 straight quote", has(12, "quotes-unbalanced", (a) => a.block === "frame:12-05")],
      ["12 E3 Detai-detail", has(12, "hyphen-near-reduplication", txt("Detai-detail"))],
      ["12 E4 lost sentence", has(12, "word-sentence-missing", (a) => (a.source ?? "").includes("bukan lagi budak"))],
      ["12 E5 glued term", has(12, "trans-term-glued", (a) => a.block === "trans:12-01")],
      ["12 E6 repetition without bold", has(12, "trans-repeat-not-bold", txt("Tiang awan yang tinggi"))],
      ["12 E7 lost sentence", has(12, "word-sentence-missing", (a) => (a.source ?? "").includes("Air laut kembali"))],
      ["12 E8 seperrti", has(12, "spelling-near-frequent", txt("seperrti")) || fixedBy("12 E8 seperrti")],
      ["12 E9/E10 minutes", has(12, "english-residual", txt("minutes")) || fixedBy("12 E9/E10 minutes")],
      ["12 E11 quote lines", has(12, "quote-lines-vs-english")],
      ["12 E12 double space", has(12, "double-space") || fixedBy("12 E12 double space")],
      ["12 E13 reference period", has(12, "bibleref-period")],
      ["12 E14 spaced dash", has(12, "hyphen-where-english-dash", txt("Saleh"))],
      ["E17 **.***", has(0, "asterisks-unbalanced", txt("**.***")) || fixedBy("E17 **.***")],
      ["33 E1 terhimpit", has(33, "trans-explanation-lowercase", txt("terhimpit")) || fixedBy("33 E1 terhimpit")],
      ["33 E2 repetition without bold", has(33, "trans-repeat-not-bold", txt("cukup ruang"))],
      ["33 E3 bold period in question", has(33, "trans-question-bold-period")],
      ["33 E4 double space", has(33, "double-space")],
      ["33 E5 anda", has(33, "anda-lowercase")],
      ["33 E6 (33-09).", has(33, "ref-punct", txt("33-09"))],
      ["33 E7 quotes", has(33, "quotes-unbalanced", (a) => a.part === "community")],
      ["33 E8 Kolose 1:10.", has(33, "bibleref-period", txt("1:10"))],
      ["37 E01 glued", has(37, "trans-term-glued", (a) => a.block === "trans:37-01") || fixedBy("37 E01 glued")],
      ["37 E01 Lazarus Lazarus", has(37, "repeated-word", (a) => a.block === "trans:37-01")],
      ["37 E02 cut", has(37, "trans-term-cut", (a) => a.block === "trans:37-02") || fixedBy("37 E02 cut")],
      ["37 E03 Engkau!", has(37, "punct-vs-word", txt("Engkau"))],
      ["37 E04 glued", has(37, "trans-term-glued", (a) => a.block === "trans:37-03")],
      ["37 E05 no bold", has(37, "trans-no-leading-bold", (a) => a.block === "trans:37-04")],
      ["37 E06 cut", has(37, "trans-term-cut", (a) => a.block === "trans:37-08")],
      ["37 E07 glued", has(37, "trans-term-glued", (a) => a.block === "trans:37-09")],
      ["37 E08 keluarlah!", has(37, "punct-vs-word", (a) => a.block === "trans:37-09")],
      ["37 E09 keluarlah!", has(37, "punct-vs-word", (a) => a.block === "trans:37-10")],
      ["37 E10 cut", has(37, "trans-term-cut", (a) => a.block === "trans:37-10")],
      ["37 E11 mati.**", has(37, "trans-term-close-minority", txt("mati.**"))],
      ["37 E12 kafan.**", has(37, "trans-term-close-minority", txt("kafan.**"))],
      ["37 E13 repetition without bold", repeatHandled >= 20],
      ["37 E14 sahabatNya", has(37, "nya-without-hyphen")],
      ["37 E15 ”beberapa", has(37, "quotes-unbalanced", (a) => a.block === "frame:37-02")],
      ["37 E16 disini", has(37, "nonstandard-spelling", txt("disini"))],
      ["37 E17 hipotesis-apa", has(37, "hyphen-where-english-dash", txt("hipotesis-apa")) || fixedBy("37 E17 hipotesis-apa")],
      ["37 E18 final period", has(37, "final-punct-vs-english", (a) => a.block === "m1")],
      ["37 E19 (37-04)", has(37, "ref-punct", txt("37-04"))],
      ["37 E20 Allah-Kuasa", has(37, "hyphen-where-english-dash", txt("Allah-Kuasa"))],
      ["37 E21 apapun", has(37, "nonstandard-spelling", txt("apapun")) || fixedBy("37 E21 apapun")],
    ];
    expect(expected.filter(([, ok]) => !ok).map(([name]) => name)).toEqual([]);
    // Every listed exception still holds (its decisions are applied and the error is gone)
    expect(Object.keys(FIXED_BY).filter((name) => !fixedBy(name))).toEqual([]);
  });
});
