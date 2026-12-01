/**
 * T-086: AI cards (batches per story, forms, schema) and the final review report.
 */
import { describe, expect, it } from "vitest";
import { classifyDiff, measureEnglishConventions } from "../../src/content/reviewClassify.js";
import { buildCards, buildReviewReport, codeDecisions, RESPONSE_SCHEMA } from "../../src/content/reviewCards.js";
import type { Anomaly } from "../../src/content/reviewAnomalies.js";
import type { ReviewDecision } from "../../src/content/reviewDecisions.js";

const conv = measureEnglishConventions(
  Array.from({ length: 10 }, () => ({
    blockType: "trans",
    text: "**asleep** When. How would you express **asleep** as?",
  })),
);

const storyMd = [
  "---",
  "title: X",
  "---",
  "## Pengantar",
  "Paragraf sebelum.",
  "",
  "Ini sama seperrti melintasi laut.",
  "",
  "Paragraf sesudah.",
  "",
  "### Pertanyaan-Pertanyaan Penerjemahan",
  "Gunakan.",
  "",
  "#### 12-01  ",
  "**tertidur** Ketika. Bagaimana Anda mengungkapkan tertidur sebagai?",
  "",
].join("\n");

const diffs = [
  classifyDiff({ story: 12, part: "story", block: "intro", unit: 2, ours: "Ini sama seperrti melintasi laut.", theirs: "Ini sama seperti melintasi laut." }, conv),
  classifyDiff({ story: 12, part: "story", block: "intro", unit: 1, ours: "Paragraf sebelum.", theirs: "Paragraf  sebelum" }, conv),
  ...Array.from({ length: 7 }, (_, i) =>
    classifyDiff(
      {
        story: 12,
        part: "story",
        block: "trans:12-01",
        unit: 1,
        ours: `**tertidur${i}** Ketika. Bagaimana Anda mengungkapkan tertidur${i} sebagai?`,
        theirs: `**tertidur${i}** Ketika. Bagaimana Anda mengungkapkan **tertidur${i}** sebagai?`,
      },
      conv,
    ),
  ),
];

const anomaly: Anomaly = {
  key: "anomaly|12|intro|spelling-near-frequent|aaa|bbb",
  rule: "spelling-near-frequent",
  story: 12,
  part: "story",
  block: "intro",
  blockType: "intro",
  unitText: "Ini sama seperrti melintasi laut.",
  excerpt: "Ini sama seperrti melintasi laut.",
  detail: "«seperrti» (1×) vs «seperti».",
};

const sources = new Map([[12, { story: storyMd, community: null as string | null, enStory: null as string | null, enCommunity: null as string | null }]]);

describe("code decisions", () => {
  it("one `ours` decision by code per code-classified difference, keeping an earlier date", () => {
    const prev: ReviewDecision[] = [{ key: diffs[1]!.key, decision: "ours", reason: "2:form", by: "code", date: "2026-11-01" }];
    const out = codeDecisions(diffs, prev, "2026-11-26");
    expect(out.map((d) => [d.key, d.decision, d.by, d.reason, d.date])).toEqual([[diffs[1]!.key, "ours", "code", "2:form", "2026-11-01"]]);
  });
});

describe("cards", () => {
  const cards = buildCards({ diffs, anomalies: [anomaly], decisions: [], sources, unresolved: [] });
  it("a batch per story with cases (key, block type, both texts, English, neighbours) and anomalies", () => {
    const s = JSON.parse(cards.files.get("story-12.json")!);
    expect(s.cases).toHaveLength(1);
    expect(s.cases[0]).toMatchObject({
      key: `c|${diffs[0]!.key.split("|").slice(3).join("|")}`,
      rule: "4:words",
      blockType: "intro",
      ours: "Ini sama seperrti melintasi laut.",
      theirs: "Ini sama seperti melintasi laut.",
      before: "Paragraf sebelum.",
      after: "Paragraf sesudah.",
    });
    expect(s.cases[0]).toHaveProperty("english");
    expect(s.anomalies[0].findings[0]).toMatchObject({ key: "a|aaa|bbb", rule: anomaly.rule, excerpt: anomaly.excerpt });
  });
  it("forms: one card per form with up to 5 examples", () => {
    const f = JSON.parse(cards.files.get("forms.json")!);
    expect(f.forms).toHaveLength(1);
    expect(f.forms[0].key).toBe("form|trans|repeat-bold|plain>bold");
    expect(f.forms[0].cases).toBe(7);
    expect(f.forms[0].examples).toHaveLength(5);
  });
  it("includes the response schema and counts the characters", () => {
    expect(JSON.parse(cards.files.get("response-schema.json")!)).toEqual(RESPONSE_SCHEMA);
    expect(cards.chars).toBe([...cards.files.values()].reduce((n, s) => n + s.length, 0));
  });
  it("decided items do not go back to the AI", () => {
    const decided: ReviewDecision[] = [
      { key: diffs[0]!.key, decision: "theirs", reason: "errata", by: "ai", date: "2026-11-26" },
      { key: "form|trans|repeat-bold|plain>bold", decision: "theirs", reason: "en", by: "ai", date: "2026-11-26" },
    ];
    const c = buildCards({ diffs, anomalies: [], decisions: decided, sources, unresolved: [] });
    expect(c.files.has("story-12.json")).toBe(false);
    expect(JSON.parse(c.files.get("forms.json")!).forms).toEqual([]);
  });
  it("an unresolved decision goes back once, with the reason", () => {
    const c = buildCards({
      diffs,
      anomalies: [],
      decisions: [{ key: diffs[0]!.key, decision: "edit", text: "x", reason: "r", by: "ai", date: "2026-11-26" }],
      sources,
      unresolved: [{ key: diffs[0]!.key, reason: "word(s) in neither version: «x»", attempt: 1 }],
    });
    const r = JSON.parse(c.files.get("retry.json")!);
    expect(r.retry[0]).toMatchObject({ key: diffs[0]!.key, reason: "word(s) in neither version: «x»", previous: { decision: "edit", text: "x" } });
  });
});

describe("report", () => {
  it("counts code decisions by rule, AI decisions by value, human, pending and anomalies", () => {
    const decisions: ReviewDecision[] = [
      ...codeDecisions(diffs, [], "2026-11-26"),
      { key: diffs[0]!.key, decision: "theirs", reason: "errata", by: "ai", date: "2026-11-26" },
      { key: anomaly.key, decision: "human", reason: "?", by: "ai", date: "2026-11-26" },
    ];
    const r = buildReviewReport({
      diffs,
      anomalies: [anomaly],
      decisions,
      resolution: { decisions, obsolete: [], unresolved: [], humanAfterRetry: [] },
      cardsChars: 123,
      source: { mergeReport: "m", english: "e", word: "w" },
      appliedAnomalyEdits: [],
    });
    expect(r.totals.differences).toBe(9);
    expect(r.totals.byRule).toEqual({ "2:form": 1, "2:form-english": 7, "4:words": 1 });
    expect(r.totals.decidedByCode).toBe(1);
    expect(r.totals.decidedByAi).toEqual({ theirs: 1, human: 1 });
    expect(r.totals.human).toBe(1);
    expect(r.totals.pending).toEqual({ cases: 0, forms: 1, anomalies: 0 });
    expect(r.totals.anomaliesByRule).toEqual({ "spelling-near-frequent": 1 });
    expect(r.totals.cardsChars).toBe(123);
    expect(r.stories["12"]).toMatchObject({ differences: 9, cases: 1, anomalies: 1 });
  });
});

describe("T-086 correction 1", () => {
  it("item 7: term-closing consistency leaves the cards for a list for Abel", async () => {
    const { buildConsistencyList } = await import("../../src/content/reviewCards.js");
    const minority: Anomaly = { ...anomaly, key: "anomaly|12|trans:12-01|trans-term-close-minority|ccc|ddd", rule: "trans-term-close-minority", block: "trans:12-01", blockType: "trans" };
    const c = buildCards({ diffs: [], anomalies: [minority], decisions: [], sources, unresolved: [] });
    expect(c.files.has("story-12.json")).toBe(false);
    expect(buildConsistencyList([minority, anomaly]).items).toHaveLength(1);
  });
  it("item 8: a form-only difference in a translation question whose bold term differs waits for the anomaly", async () => {
    const { deferBoldForms } = await import("../../src/content/reviewCards.js");
    const d = classifyDiff(
      {
        story: 13,
        part: "story",
        block: "trans:13-11",
        unit: 2,
        ours: "**pengganti** Allah Bangsa itu menyembah. Bagaimana Anda mengungkapkan pengganti Allah yang berarti?",
        theirs: "**Pengganti Allah**. Bangsa itu menyembah. Bagaimana Anda mengungkapkan pengganti Allah yang berarti?",
      },
      conv,
    );
    expect(d.rule).toBe("2:form");
    const cut: Anomaly = { ...anomaly, key: "anomaly|13|trans:13-11|trans-term-cut|eee|fff", story: 13, rule: "trans-term-cut", block: "trans:13-11", blockType: "trans", unitText: d.ours };
    const [out] = deferBoldForms([d], [cut]);
    expect(out).toMatchObject({ rule: "2:form-bold-anomaly", by: "anomaly", anomalyKeys: [cut.key] });
    expect(codeDecisions([out!], [], "2026-11-26")).toEqual([]);
  });
  it("item 11: identical cases of several stories make one card; English of a question is that question only", () => {
    const a = classifyDiff({ story: 12, part: "story", block: "intro", unit: 2, ours: "Ini sama seperrti melintasi laut.", theirs: "Ini sama seperti melintasi laut." }, conv);
    const b = { ...a, story: 13, key: a.key.replace("case|12|", "case|13|") };
    const c = buildCards({ diffs: [a, b], anomalies: [], decisions: [], sources, unresolved: [] });
    const s12 = JSON.parse(c.files.get("story-12.json")!);
    expect(s12.cases[0].alsoIn).toEqual(["13 intro"]);
    expect(c.files.has("story-13.json")).toBe(false);
  });
});
