/**
 * T-086: review decisions — file contract, the three validations of the plan
 * («Aplicador y validador»), the single retry, answers import and the merge hook.
 */
import { describe, expect, it } from "vitest";
import { mergeBahtrakuStory } from "../../src/content/bahtrakuMerge.js";
import { anomalyKey, caseKey } from "../../src/content/reviewKeys.js";
import {
  applyAnomalyEdits,
  applyForm,
  createReviewApplier,
  importAnswers,
  parseDecisionsFile,
  resolveDecisions,
  stringifyDecisionsFile,
  structureSignature,
  transplantTheirs,
  validateAnomaly,
  validateCase,
  type ReviewDecision,
} from "../../src/content/reviewDecisions.js";

const ai = (key: string, decision: ReviewDecision["decision"], extra: Partial<ReviewDecision> = {}): ReviewDecision => ({
  key,
  decision,
  reason: "test",
  by: "ai",
  date: "2026-11-26",
  ...extra,
});

describe("decisions file", () => {
  it("round-trips, sorted by key, one decision per line", () => {
    const text = stringifyDecisionsFile({
      note: "n",
      decisions: [ai("case|2|b|x|y", "ours"), ai("case|1|b|x|y", "edit", { text: "t" })],
    });
    expect(text.split("\n").filter((l) => l.startsWith("  {")).length).toBe(2);
    const back = parseDecisionsFile(text);
    expect(back.decisions.map((d) => d.key)).toEqual(["case|1|b|x|y", "case|2|b|x|y"]);
  });
  it("rejects a decision with an unknown value or `text` outside `edit`", () => {
    expect(() => parseDecisionsFile(JSON.stringify({ note: "", decisions: [{ ...ai("k", "ours"), decision: "maybe" }] }))).toThrow();
    expect(() => parseDecisionsFile(JSON.stringify({ note: "", decisions: [ai("k", "ours", { text: "x" })] }))).toThrow();
    expect(() => parseDecisionsFile(JSON.stringify({ note: "", decisions: [ai("k", "edit")] }))).toThrow();
  });
});

describe("validation of a difference (case)", () => {
  const ours = "Ia berkata bahwa penyakitnya tidak akan dipikrikan lagi.";
  const theirs = "Ia berkata bahwa penyakitnya tidak akan dipikirkan lagi.";
  const t = { key: caseKey(1, "b", ours, theirs), ours, theirs };
  it("`ours` and `theirs`: the text of that source", () => {
    expect(validateCase(ai(t.key, "ours"), t)).toEqual({ ok: true, text: null });
    expect(validateCase(ai(t.key, "theirs"), t)).toEqual({ ok: true, text: theirs });
  });
  it("`theirs` cannot empty our unit or add a block", () => {
    expect(validateCase(ai(t.key, "theirs"), { ...t, theirs: "" }).ok).toBe(false);
    expect(validateCase(ai(t.key, "theirs"), { ...t, ours: "" }).ok).toBe(false);
  });
  it("`edit`: every word from ours or theirs, at most 3 words changed", () => {
    expect(validateCase(ai(t.key, "edit", { text: "Ia berkata bahwa penyakitnya tidak akan dipikirkan." }), t).ok).toBe(true);
  });
  it("`edit` that brings in a word from neither version is rejected", () => {
    const r = validateCase(ai(t.key, "edit", { text: "Ia berkata bahwa sakitnya tidak akan dipikirkan lagi." }), t);
    expect(r.ok).toBe(false);
    expect(r.ok ? "" : r.reason).toContain("sakitnya");
  });
  it("`edit` changing more than 3 words is rejected", () => {
    const r = validateCase(ai(t.key, "edit", { text: "Ia lagi penyakitnya tidak dipikirkan berkata bahwa akan." }), t);
    expect(r.ok).toBe(false);
  });
  it("structure (lines and their marks) must not change", () => {
    const o = "> Saya tahu Allah berkuasa...\n\n> Karena Allah berkuasa...";
    const th = "> Saya tahu Allah berkuasa...\n>\n> Karena Allah berkuasa...";
    expect(structureSignature(o)).not.toBe(structureSignature("Saya tahu Allah berkuasa... Karena Allah berkuasa..."));
    expect(validateCase(ai("k", "edit", { text: "Saya tahu Allah berkuasa... Karena Allah berkuasa..." }), { key: "k", ours: o, theirs: th }).ok).toBe(false);
  });
  it("`theirs` keeps our line marks (heading, quote, list)", () => {
    expect(transplantTheirs("1. Apa arti cerita ini?", "1\\. Apa makna cerita ini?")).toBe("1. Apa makna cerita ini?");
    expect(transplantTheirs("> a\n> b", "> a")).toBeNull();
  });
  it("AI comments are kept", () => {
    const o = "Teks satu. <!-- Diterjemahkan oleh AI -->";
    const r = validateCase(ai("k", "edit", { text: "Teks satu." }), { key: "k", ours: o, theirs: "Teks satu" });
    expect(r.ok).toBe(false);
  });
});

describe("validation of an anomaly (wrong in both)", () => {
  const unitText = "**Lazarus, keluarlah** Yesus berbicara kepada Lazarus. Ia ada disini.";
  const excerpt = "Ia ada disini.";
  const key = anomalyKey(37, "trans:37-09", "nonstandard-spelling", unitText, excerpt);
  const target = { key, rule: "nonstandard-spelling", unitText, excerpt };
  it("an edit of at most 2 characters per word and 3 words is accepted and marked for a native speaker", () => {
    const r = validateAnomaly(ai(key, "edit", { text: "Ia ada di sini." }), target);
    expect(r).toEqual({ ok: true, text: "**Lazarus, keluarlah** Yesus berbicara kepada Lazarus. Ia ada di sini.", native: true });
  });
  it("an edit that rewrites a word is rejected", () => {
    expect(validateAnomaly(ai(key, "edit", { text: "Ia berada di tempat ini." }), target).ok).toBe(false);
  });
  it("marks are free and bold may be added (no word changes)", () => {
    const k2 = anomalyKey(37, "trans:37-09", "punct-vs-word", unitText, "**Lazarus, keluarlah** Yesus");
    const r = validateAnomaly(ai(k2, "edit", { text: "**Lazarus, keluarlah!** Yesus" }), { key: k2, rule: "punct-vs-word", unitText, excerpt: "**Lazarus, keluarlah** Yesus" });
    expect(r.ok).toBe(true);
  });
  it("a missing Word sentence may be restored, and only that sentence", () => {
    const u = "**Mereka tidak lagi menjadi budak.** Ketika mereka di Mesir.";
    const ex = "**Mereka tidak lagi menjadi budak.**";
    const k = anomalyKey(12, "trans:12-11", "word-sentence-missing", u, ex);
    const tgt = { key: k, rule: "word-sentence-missing", unitText: u, excerpt: ex, source: "Bangsa Israel bukan lagi budak." };
    expect(validateAnomaly(ai(k, "edit", { text: `${ex} Bangsa Israel bukan lagi budak.` }), tgt).ok).toBe(true);
    expect(validateAnomaly(ai(k, "edit", { text: `${ex} Bangsa Israel sudah merdeka.` }), tgt).ok).toBe(false);
  });
  it("`theirs` does not exist for an anomaly", () => {
    expect(validateAnomaly(ai(key, "theirs"), target).ok).toBe(false);
  });
});

describe("resolution: one retry, then human with our text", () => {
  const ours = "kata satu dua";
  const theirs = "kata satu tiga";
  const key = caseKey(5, "b", ours, theirs);
  const targets = { cases: new Map([[key, { key, ours, theirs }]]), forms: new Set<string>(), anomalies: new Map() };
  it("first invalid answer: unresolved and sent back with the reason", () => {
    const r = resolveDecisions([ai(key, "edit", { text: "kata satu empat" })], targets, "2026-11-26");
    expect(r.unresolved.map((x) => x.key)).toEqual([key]);
    expect(r.unresolved[0]!.reason).toContain("empat");
  });
  it("second invalid answer: human with our text, by code", () => {
    const r = resolveDecisions([ai(key, "edit", { text: "kata satu empat", attempt: 2 })], targets, "2026-11-26");
    expect(r.unresolved).toEqual([]);
    expect(r.decisions[0]).toMatchObject({ key, decision: "human", by: "code" });
  });
  it("a decision whose key no longer exists is obsolete, not invalid", () => {
    const r = resolveDecisions([ai("case|5|b|zzz|yyy", "theirs")], targets, "2026-11-26");
    expect(r.obsolete.map((x) => x.key)).toEqual(["case|5|b|zzz|yyy"]);
    expect(r.unresolved).toEqual([]);
  });
});

describe("answers of a sample batch", () => {
  const ours = "Penyakit ini tidak akan dipikrikan.";
  const theirs = "Penyakit ini tidak akan dipikirkan.";
  const key = caseKey(11, "cs:3", ours, theirs);
  const targets = { cases: new Map([[key, { key, ours, theirs }]]), forms: new Set(["form|trans|repeat-bold|plain>bold"]), anomalies: new Map() };
  it("loads valid answers as AI decisions and rejects unknown keys and bad JSON", () => {
    const batch = {
      answers: [
        { key, decision: "theirs", reason: "errata «dipikrikan»" },
        { key: "form|trans|repeat-bold|plain>bold", decision: "theirs", reason: "English bolds the repetition" },
        { key: "case|99|x|a|b", decision: "ours", reason: "?" },
      ],
    };
    const r = importAnswers(batch, targets, [], "ai", "2026-11-26");
    expect(r.decisions.map((d) => [d.key, d.decision, d.by])).toEqual([
      [key, "theirs", "ai"],
      ["form|trans|repeat-bold|plain>bold", "theirs", "ai"],
    ]);
    expect(r.rejected.map((x) => x.key)).toEqual(["case|99|x|a|b"]);
    expect(() => importAnswers({ answers: [{ key, decision: "yes" }] }, targets, [], "ai", "2026-11-26")).toThrow();
  });
  it("an answer to a key whose previous answer was invalid is attempt 2", () => {
    const prev = ai(key, "edit", { text: "Penyakit ini tidak akan dilupakan." });
    const r = importAnswers({ answers: [{ key, decision: "theirs", reason: "retry" }] }, targets, [prev], "ai", "2026-11-26");
    expect(r.decisions.find((d) => d.key === key)!.attempt).toBe(2);
  });
});

describe("forms applied by code, only in their block type", () => {
  it("bolds the repetition in the question", () => {
    const t = "**telah tertidur** Ketika. Bagaimana Anda mengungkapkan telah tertidur sebagai cara?";
    expect(applyForm("form|trans|repeat-bold|plain>bold", "trans", t)).toBe(
      "**telah tertidur** Ketika. Bagaimana Anda mengungkapkan **telah tertidur** sebagai cara?",
    );
    expect(applyForm("form|trans|repeat-bold|plain>bold", "obs", t)).toBeNull();
  });
  it("a glued term takes their bold layout; our marks stay", () => {
    const ours = "**Allah tidak akan melihat dosa itu lagi karena** Allah mengetahui. Bagaimana Anda menjelaskan bahwa Allah tidak akan melihat dosa itu lagi berarti?";
    const theirs = "**Allah tidak akan melihat dosa itu lagi**. Karena Allah mengetahui. Bagaimana Anda menjelaskan bahwa **Allah tidak akan melihat dosa itu lagi** berarti?";
    expect(applyForm("form|trans|repeat-bold|absent>bold", "trans", ours, false, theirs)).toBe(
      "**Allah tidak akan melihat dosa itu lagi** karena Allah mengetahui. Bagaimana Anda menjelaskan bahwa **Allah tidak akan melihat dosa itu lagi** berarti?",
    );
  });
  it("never takes away one of our bolds (09-08: theirs fused two items and lost the second term's bold)", () => {
    const ours = "**Sudah besar** Musa dewasa. Bagaimana Anda mengungkapkan sudah besar yang berarti?\n\n**Teman sebangsanya** Musa juga. Bagaimana Anda mengungkapkan teman sebangsanya yang berarti?";
    const theirs = "**Sudah besar**. Musa dewasa. Bagaimana Anda mengungkapkan **sudah besar** yang berarti? Teman sebangsanya. Musa juga. Bagaimana Anda mengungkapkan teman sebangsanya yang berarti?";
    expect(applyForm("form|trans|repeat-bold|plain>bold", "trans", ours, false, theirs)).toBeNull();
  });
  it("adds the final mark", () => {
    expect(applyForm("form|obs|final-punct|none>period", "obs", "Siapa datang?  \nMaria datang")).toBe("Siapa datang?  \nMaria datang.");
  });
});

describe("merge hook: decisions applied at the end of the merge", () => {
  const ours = `---\ntitle: X\n---\n## Pengantar\nIni sama seperrti melintasi laut.\n`;
  const theirs = `---\ntitle: X\n---\n## Pengantar\nIni sama seperti melintasi laut.\n`;
  it("without decisions the merge output is unchanged", () => {
    const plain = mergeBahtrakuStory(ours, theirs, 3);
    const applier = createReviewApplier([]);
    const hooked = mergeBahtrakuStory(ours, theirs, 3, applier.mergeHook());
    expect(hooked.markdown).toBe(plain.markdown);
    expect(hooked.diffs).toEqual(plain.diffs);
  });
  it("an AI `theirs` decision replaces our unit; the merge report part does not change", () => {
    const key = caseKey(3, "intro", "Ini sama seperrti melintasi laut.", "Ini sama seperti melintasi laut.");
    const applier = createReviewApplier([ai(key, "theirs")]);
    const r = mergeBahtrakuStory(ours, theirs, 3, applier.mergeHook());
    expect(r.markdown).toContain("Ini sama seperti melintasi laut.");
    expect(r.diffs).toEqual(mergeBahtrakuStory(ours, theirs, 3).diffs);
    expect(r.boldAfter).toBe(mergeBahtrakuStory(ours, theirs, 3).boldAfter);
    expect(applier.problems()).toEqual([]);
  });
  it("an invalid decision is not applied and is reported", () => {
    const key = caseKey(3, "intro", "Ini sama seperrti melintasi laut.", "Ini sama seperti melintasi laut.");
    const applier = createReviewApplier([ai(key, "edit", { text: "Ini sama seperti menyeberangi laut." })]);
    const r = mergeBahtrakuStory(ours, theirs, 3, applier.mergeHook());
    expect(r.markdown).toContain("seperrti");
    expect(applier.problems().map((p) => p.key)).toEqual([key]);
  });
  it("code decisions change nothing", () => {
    const key = caseKey(3, "intro", "Ini sama seperrti melintasi laut.", "Ini sama seperti melintasi laut.");
    const applier = createReviewApplier([{ ...ai(key, "ours"), by: "code" }]);
    expect(mergeBahtrakuStory(ours, theirs, 3, applier.mergeHook()).markdown).toBe(mergeBahtrakuStory(ours, theirs, 3).markdown);
  });
});

describe("anomaly edits applied to the final text", () => {
  it("replaces the excerpt in the unit the key names", () => {
    const md = `---\ntitle: X\n---\n## Pengantar\nYesus ada disini bersama mereka.\n`;
    const unitText = "Yesus ada disini bersama mereka.";
    const key = anomalyKey(3, "intro", "nonstandard-spelling", unitText, unitText);
    const out = applyAnomalyEdits(
      { story: 3, part: "story", markdown: md },
      [ai(key, "edit", { text: "Yesus ada di sini bersama mereka.", excerpt: unitText })],
    );
    expect(out.markdown).toContain("Yesus ada di sini bersama mereka.");
    expect(out.problems).toEqual([]);
  });
});

describe("T-086 correction 1, item 1: no decision takes away one of our bolds", () => {
  const ours = "**Lazarus, keluarlah** Yesus berbicara kepada Lazarus.";
  it("`theirs` without our bold is rejected", () => {
    const r = validateCase(ai("k", "theirs"), { key: "k", ours, theirs: "Lazarus, keluarlah! Yesus berbicara kepada Lazarus." });
    expect(r.ok).toBe(false);
    expect(r.ok ? "" : r.reason).toMatch(/bold/);
  });
  it("a case `edit` without our bold is rejected", () => {
    expect(validateCase(ai("k", "edit", { text: "Lazarus, keluarlah Yesus berbicara kepada Lazarus." }), { key: "k", ours, theirs: ours }).ok).toBe(false);
  });
  it("an anomaly `edit` without our bold is rejected…", () => {
    const t = { key: "k", rule: "punct-vs-word", unitText: ours, excerpt: ours };
    expect(validateAnomaly(ai("k", "edit", { text: "Lazarus, keluarlah! Yesus berbicara kepada Lazarus." }), t).ok).toBe(false);
  });
  it("…unless the finding is that bold itself (cut or glued term): it may move", () => {
    const u = "**tetapi Dia menunggu di mana** Dia berada selama dua hari. Yesus mengasihi.";
    const t = { key: "k", rule: "trans-term-cut", unitText: u, excerpt: "**tetapi Dia menunggu di mana** Dia berada selama dua hari." };
    expect(validateAnomaly(ai("k", "edit", { text: "**tetapi Dia menunggu di mana Dia berada selama dua hari.**" }), t).ok).toBe(true);
  });
  it("broken asterisks may lose marks", () => {
    const u = "Jika ada bagian *perlu dibuat, buatlah penyesuaian ini**.***";
    const t = { key: "k", rule: "asterisks-unbalanced", unitText: u, excerpt: u };
    expect(validateAnomaly(ai("k", "edit", { text: "*Jika ada bagian perlu dibuat, buatlah penyesuaian ini.*" }), t).ok).toBe(true);
  });
});

describe("T-086 correction 1, item 2: an anomaly edit whose unit is gone", () => {
  it("is reported as not found", () => {
    const md = `---\ntitle: X\n---\n## Pengantar\nYesus ada di sana.\n`;
    const out = applyAnomalyEdits({ story: 3, part: "story", markdown: md }, [
      ai("anomaly|3|intro|nonstandard-spelling|000000000000|111111111111", "edit", { text: "x", excerpt: "y" }),
    ]);
    expect(out.notFound).toEqual(["anomaly|3|intro|nonstandard-spelling|000000000000|111111111111"]);
  });
});

describe("phase 4: the repeat-bold form takes only the term's bold and its first repetition in the question", () => {
  const FORM = "form|trans|repeat-bold|plain>bold";
  it("46-xx: theirs also bolds «pergi» in the explanation; that bold is not taken", () => {
    const ours = "**Pergi!** Yesus menyuruh Ananias. Bagaimana Anda mengungkapkan Pergi! sebagai perintah agar Ananias pergi kepada Saulus?";
    const theirs = "**Pergi!** Yesus menyuruh Ananias. Bagaimana Anda mengungkapkan **Pergi**! sebagai perintah agar Ananias **pergi** kepada Saulus?";
    const out = applyForm(FORM, "trans", ours, false, theirs);
    expect(out).toBe("**Pergi!** Yesus menyuruh Ananias. Bagaimana Anda mengungkapkan **Pergi**! sebagai perintah agar Ananias pergi kepada Saulus?");
  });
  it("46-xx: theirs bolds a later occurrence in the question; the bold goes to the first one", () => {
    const ours = '**mengutus mereka** Orang percaya mengutus Barnabas. Bagaimana Anda mengekspresikan "mengutus mereka" untuk berarti orang-orang percaya mengutus mereka dalam perjalanan?';
    const theirs = '**mengutus mereka** Orang percaya mengutus Barnabas. Bagaimana Anda mengekspresikan "mengutus mereka" untuk berarti orang-orang percaya **mengutus mereka** dalam perjalanan?';
    expect(applyForm(FORM, "trans", ours, false, theirs)).toBe(
      '**mengutus mereka** Orang percaya mengutus Barnabas. Bagaimana Anda mengekspresikan "**mengutus mereka**" untuk berarti orang-orang percaya mengutus mereka dalam perjalanan?',
    );
  });
  it("a bold theirs puts in the explanation before «Bagaimana» is not taken either", () => {
    const ours = "**Yesus hidup!** Mereka melihat Yesus hidup. Bagaimana Anda mengungkapkan Yesus hidup! sebagai seruan?";
    const theirs = "**Yesus hidup!** Mereka melihat **Yesus hidup**. Bagaimana Anda mengungkapkan **Yesus hidup**! sebagai seruan?";
    expect(applyForm(FORM, "trans", ours, false, theirs)).toBe(
      "**Yesus hidup!** Mereka melihat Yesus hidup. Bagaimana Anda mengungkapkan **Yesus hidup**! sebagai seruan?",
    );
  });
});

describe("phase 4 (code review): a short fix found elsewhere in the unit is not «already given»", () => {
  it("a marks-only edit (bold moved) is already given when its words are in the unit with the bold already moved", () => {
    // 19-03: a case moved the bold before the anomaly edit ran; the fingerprint ignores bold, so the unit still matches
    const u = "**kemana Allah menuntunnya**. Allah menyuruh Elia pergi.";
    const md = `---\ntitle: X\n---\n## Pengantar\n${u}\n`;
    const k = anomalyKey(3, "intro", "trans-term-cut", u, "**kemana** Allah menuntunnya.");
    const out = applyAnomalyEdits({ story: 3, part: "story", markdown: md }, [
      ai(k, "edit", { text: "**kemana Allah menuntunnya.**", excerpt: "**kemana** Allah menuntunnya." }),
    ]);
    expect(out.problems).toEqual([]);
    expect(out.redundant).toEqual([k]);
  });
  it("a marks-only edit whose bold is NOT in the unit is not already given (10-01, rev-4)", () => {
    // The bold «**Tetapi**» in the question comes from an older edit of the same unit, applied later in the run
    const u = "**Tetapi Firaun tidak mendengarkan**. Penjelasan. Bagaimana Anda mengungkapkan Tetapi Firaun tidak mendengarkan yang berarti itu?";
    const md = `---\ntitle: X\n---\n## Pengantar\n${u}\n`;
    const older = ai(anomalyKey(3, "intro", "trans-repeat-not-bold", u, "Bagaimana Anda mengungkapkan Tetapi"), "edit", {
      text: "Bagaimana Anda mengungkapkan **Tetapi**",
      excerpt: "Bagaimana Anda mengungkapkan Tetapi",
    });
    const exc = "Bagaimana Anda mengungkapkan **Tetapi** Firaun tidak mendengarkan yang berarti itu?";
    const k = anomalyKey(3, "intro", "trans-repeat-bold-mismatch", u, exc);
    const out = applyAnomalyEdits({ story: 3, part: "story", markdown: md }, [
      ai(k, "edit", { text: "Bagaimana Anda mengungkapkan **Tetapi Firaun tidak mendengarkan** yang berarti itu?", excerpt: exc }),
      older,
    ]);
    expect(out.problems).toEqual([]);
    expect(out.redundant).toEqual([]);
    expect(out.markdown).toContain("mengungkapkan **Tetapi Firaun tidak mendengarkan** yang");
  });
  it("an obsolete decision (review:id lists it) that no longer fits is superseded, not invalid", () => {
    const u = "**raja pertama Israel**. Saul. Bagaimana Anda mengungkapkan **raja pertama Israel** sebagai?";
    const md = `---\ntitle: X\n---\n## Pengantar\n${u}\n`;
    const k = anomalyKey(3, "intro", "trans-repeat-not-bold", u, "Bagaimana Anda mengungkapkan raja pertama");
    const d = ai(k, "edit", { text: "Bagaimana Anda mengungkapkan **raja pertama**", excerpt: "Bagaimana Anda mengungkapkan raja pertama" });
    const out = applyAnomalyEdits({ story: 3, part: "story", markdown: md }, [d], new Set([k]));
    expect(out.problems).toEqual([]);
    expect(out.superseded).toEqual([k]);
    // without the obsolete list it is still reported
    expect(applyAnomalyEdits({ story: 3, part: "story", markdown: md }, [d]).problems.map((p) => p.key)).toEqual([k]);
  });
  it("«apa pun» present in another sentence does not make the edit redundant", () => {
    const u = "Mereka boleh makan apa pun. Mereka melakukan apapun yang diminta.";
    const md = `---\ntitle: X\n---\n## Pengantar\n${u}\n`;
    const k = anomalyKey(3, "intro", "nonstandard-spelling", u, "melakukan apapun");
    const out = applyAnomalyEdits({ story: 3, part: "story", markdown: md }, [
      ai(k, "edit", { text: "apa pun", excerpt: "apapun yang dimaksud" }),
    ]);
    expect(out.notFound).toEqual([]);
    expect(out.redundant).toEqual([]);
    expect(out.problems.map((p) => p.key)).toEqual([k]);
  });
});

describe("phase 4: splitting or joining a word is one character (plan: ≤ 2 per word)", () => {
  const t = (u: string, rule: string) => ({ key: "k", rule, unitText: u, excerpt: u });
  it("«terangNya» → «terang-Nya», «menentangNya» and «hamba-hambaNya» together", () => {
    const u = "Biarlah terangNya bersinar bagi yang menentangNya dan hamba-hambaNya.";
    const fixed = "Biarlah terang-Nya bersinar bagi yang menentang-Nya dan hamba-hamba-Nya.";
    expect(validateAnomaly(ai("k", "edit", { text: fixed }), t(u, "nya-without-hyphen")).ok).toBe(true);
  });
  it("«apapun» → «apa pun» and «disini» → «di sini»", () => {
    const u = "Apapun yang terjadi, tinggallah disini.";
    expect(validateAnomaly(ai("k", "edit", { text: "Apa pun yang terjadi, tinggallah di sini." }), t(u, "nonstandard-spelling")).ok).toBe(true);
  });
  it("still rejected: a doubled word deleted, an English word replaced, a split into other letters", () => {
    expect(validateAnomaly(ai("k", "edit", { text: "Allah berfirman." }), t("Allah Allah berfirman.", "repeated-word")).ok).toBe(false);
    expect(validateAnomaly(ai("k", "edit", { text: "(5 menit)" }), t("(5 minutes)", "english-residual")).ok).toBe(false);
    expect(validateAnomaly(ai("k", "edit", { text: "rumah besar-Nya" }), t("rumahNya", "nya-without-hyphen")).ok).toBe(false);
  });
});

describe("phase 3: two decisions with the same fix in one unit", () => {
  // 05-09: the spelling finding and the question finding share the excerpt and give the same text.
  const unitText = "Bagaimana Anda mengungkapkan dengan senang hati memepersembahkan untuk mengartikan itu?";
  const fixed = "Bagaimana Anda mengungkapkan **dengan senang hati mempersembahkan** untuk mengartikan itu?";
  const md = `---\ntitle: X\n---\n## Pengantar\n${unitText}\n`;
  const k1 = anomalyKey(3, "intro", "spelling-near-frequent", unitText, unitText);
  const k2 = anomalyKey(3, "intro", "trans-question-no-bold", unitText, unitText);
  it("the second is redundant, not invalid: its text is already in the unit", () => {
    const out = applyAnomalyEdits({ story: 3, part: "story", markdown: md }, [
      ai(k1, "edit", { text: fixed, excerpt: unitText }),
      ai(k2, "edit", { text: fixed, excerpt: unitText }),
    ]);
    expect(out.markdown).toContain(fixed);
    expect(out.problems).toEqual([]);
    expect(out.applied).toEqual([k1]);
    expect(out.redundant).toEqual([k2]);
  });
  it("also when the other decision placed the bold or the period differently (same words)", () => {
    // 06-07: a case decision already gave «**Anak sulung... anak bungsu**.»; the anomaly answer wanted the period inside.
    const u = "**Anak sulung..** anak bungsu. Bayi-bayi itu kembar.";
    const md2 = `---\ntitle: X\n---\n## Pengantar\n${u}\n`;
    const ka = anomalyKey(3, "intro", "trans-term-cut", u, "**Anak sulung..** anak bungsu.");
    const kb = anomalyKey(3, "intro", "punct-vs-word", u, "**Anak sulung..** anak bungsu.");
    const out = applyAnomalyEdits({ story: 3, part: "story", markdown: md2 }, [
      ai(ka, "edit", { text: "**Anak sulung... anak bungsu**.", excerpt: "**Anak sulung..** anak bungsu." }),
      ai(kb, "edit", { text: "**Anak sulung... anak bungsu.**", excerpt: "**Anak sulung..** anak bungsu." }),
    ]);
    expect(out.markdown).toContain("**Anak sulung... anak bungsu**. Bayi-bayi");
    expect(out.problems).toEqual([]);
    expect(out.redundant).toEqual([kb]);
  });
  it("a second edit whose excerpt is gone and whose text is not there stays invalid", () => {
    const out = applyAnomalyEdits({ story: 3, part: "story", markdown: md }, [
      ai(k1, "edit", { text: fixed, excerpt: unitText }),
      ai(k2, "edit", { text: unitText.replace("itu?", "hal itu?"), excerpt: unitText }),
    ]);
    expect(out.problems.map((p) => p.key)).toEqual([k2]);
    expect(out.redundant).toEqual([]);
  });
});

describe("phase 3, second round: a decision keyed on a unit another edit already changed", () => {
  const first = "Bagaimana anda mengungkapkan setelah itu yang berarti orang-orang disitu menuangkan air?";
  const afterFirst = "Bagaimana Anda mengungkapkan setelah itu yang berarti orang-orang disitu menuangkan air?";
  const md = `---\ntitle: X\n---\n## Pengantar\n${first}\n`;
  const k1 = anomalyKey(3, "intro", "anda-lowercase", first, "Bagaimana anda");
  // round 2: the detector ran on the output, where the first edit had changed a word of the unit
  const k2 = anomalyKey(3, "intro", "nonstandard-spelling", afterFirst, "orang-orang disitu menuangkan");
  const d1 = ai(k1, "edit", { text: "Bagaimana Anda", excerpt: "Bagaimana anda" });
  const d2 = ai(k2, "edit", { text: "orang-orang di situ menuangkan", excerpt: "orang-orang disitu menuangkan" });
  it("is applied after the first edit, whatever their order", () => {
    for (const order of [[d1, d2], [d2, d1]]) {
      const out = applyAnomalyEdits({ story: 3, part: "story", markdown: md }, order);
      expect(out.markdown).toContain("Bagaimana Anda mengungkapkan setelah itu yang berarti orang-orang di situ menuangkan air?");
      expect(out.problems).toEqual([]);
      expect(out.notFound).toEqual([]);
      expect([...out.applied].sort()).toEqual([k1, k2].sort());
    }
  });
  it("an older answer that gave the same fix is redundant once the second-round edit is in, whatever the order", () => {
    // 19-09: a first-round answer wanted «di situ»; it is only met after the second-round edit runs.
    const older = ai(k1.replace("anda-lowercase", "nonstandard-spelling"), "edit", {
      text: "Bagaimana Anda mengungkapkan setelah itu yang berarti orang-orang di situ menuangkan air?",
      excerpt: "Bagaimana anda mengungkapkan setelah itu yang berarti orang-orang disitu menuangkan air?",
    });
    for (const order of [[d1, older, d2], [older, d2, d1], [d2, older, d1]]) {
      const out = applyAnomalyEdits({ story: 3, part: "story", markdown: md }, order);
      expect(out.problems).toEqual([]);
      expect(out.markdown).toContain("Bagaimana Anda mengungkapkan setelah itu yang berarti orang-orang di situ menuangkan air?");
    }
  });
  it("a key that matches no unit, before or after the edits, is still not found", () => {
    const k3 = anomalyKey(3, "intro", "nonstandard-spelling", "Teks lain.", "Teks lain.");
    const out = applyAnomalyEdits({ story: 3, part: "story", markdown: md }, [
      d1,
      ai(k3, "edit", { text: "x", excerpt: "Teks lain." }),
    ]);
    expect(out.notFound).toEqual([k3]);
  });
});

describe("T-086 correction 1, item 3: a form only touches form differences", () => {
  it("not a difference with other words", () => {
    const ours = "**tidur** Ketika. Bagaimana Anda mengungkapkan tidur sebagai cara?";
    const theirs = "**tidur** Waktu. Bagaimana Anda mengungkapkan **tidur** sebagai cara?";
    const applier = createReviewApplier([ai("form|trans|repeat-bold|plain>bold", "theirs")]);
    expect(applier.mergeHook().decide({ story: 1, part: "story", block: "trans:01-01", unit: 1, ours, theirs })).toBeNull();
  });
});

describe("T-086 correction 1, item 4: anomaly edits counted as applied only in their unit", () => {
  const unit = "Yesus ada disini. Mereka ada disini juga.";
  const k1 = anomalyKey(3, "intro", "nonstandard-spelling", unit, "Yesus ada disini.");
  const k2 = anomalyKey(3, "intro", "nonstandard-spelling", unit, "Mereka ada disini juga.");
  const d1 = ai(k1, "edit", { text: "Yesus ada di sini.", excerpt: "Yesus ada disini." });
  const d2 = ai(k2, "edit", { text: "Mereka ada di sini juga.", excerpt: "Mereka ada disini juga." });
  it("both edits in the edited unit", async () => {
    const { appliedAnomalyEditKeys } = await import("../../src/content/reviewDecisions.js");
    const md = `---\ntitle: X\n---\n## Pengantar\nYesus ada di sini. Mereka ada di sini juga.\n`;
    expect(appliedAnomalyEditKeys({ story: 3, part: "story", markdown: md }, [d1, d2]).sort()).toEqual([k1, k2].sort());
  });
  it("not when the text only appears in another unit", async () => {
    const { appliedAnomalyEditKeys } = await import("../../src/content/reviewDecisions.js");
    const md = `---\ntitle: X\n---\n## Pengantar\n${unit}\n\n### Pokok Pikiran Utama\nYesus ada di sini.\n`;
    expect(appliedAnomalyEditKeys({ story: 3, part: "story", markdown: md }, [d1])).toEqual([]);
  });
});

describe("T-086 correction 1, item 10: group decision repeat-bold-safe", () => {
  const unit = "**tidur** Ketika. Bagaimana Anda mengungkapkan tidur sebagai cara?";
  const key = anomalyKey(3, "trans:03-01", "trans-repeat-not-bold", unit, "Bagaimana Anda mengungkapkan tidur");
  const group = [{ key, excerpt: "Bagaimana Anda mengungkapkan tidur", text: "Bagaimana Anda mengungkapkan **tidur**" }];
  it("is off without an approval by Abel (an AI entry is not enough)", async () => {
    const { groupEditDecisions } = await import("../../src/content/reviewDecisions.js");
    expect(groupEditDecisions([], { "group:repeat-bold-safe": group })).toEqual([]);
    expect(groupEditDecisions([ai("group:repeat-bold-safe", "theirs")], { "group:repeat-bold-safe": group })).toEqual([]);
  });
  it("with Abel's `theirs`, each listed unit gets its edit (applied as an anomaly edit)", async () => {
    const { groupEditDecisions } = await import("../../src/content/reviewDecisions.js");
    const approved = groupEditDecisions([{ ...ai("group:repeat-bold-safe", "theirs"), by: "abel" }], { "group:repeat-bold-safe": group });
    expect(approved).toMatchObject([{ key, decision: "edit", text: "Bagaimana Anda mengungkapkan **tidur**", excerpt: "Bagaimana Anda mengungkapkan tidur" }]);
    const md = `---\ntitle: X\n---\n### Pertanyaan-Pertanyaan Penerjemahan\nGunakan.\n\n#### 03-01  \n${unit}\n`;
    expect(applyAnomalyEdits({ story: 3, part: "story", markdown: md }, approved).markdown).toContain("mengungkapkan **tidur** sebagai");
  });
  it("a group key is a valid decision key", () => {
    expect(() => parseDecisionsFile(JSON.stringify({ note: "", decisions: [{ ...ai("group:repeat-bold-safe", "theirs"), by: "abel" }] }))).not.toThrow();
  });
});

describe("T-086 correction 1, item 11: short keys and identical cases", () => {
  const ours = "Penyakit ini tidak akan dipikrikan.";
  const theirs = "Penyakit ini tidak akan dipikirkan.";
  const k1 = caseKey(11, "cs:3", ours, theirs);
  const k2 = caseKey(12, "cs:1", ours, theirs);
  const targets = { cases: new Map([[k1, { key: k1, ours, theirs }], [k2, { key: k2, ours, theirs }]]), forms: new Set<string>(), anomalies: new Map() };
  it("a short key resolves and the answer covers the identical cases of other stories", () => {
    const short = `c|${k1.split("|").slice(3).join("|")}`;
    const r = importAnswers({ answers: [{ key: short, decision: "theirs", reason: "errata" }] }, targets, [], "ai", "2026-11-26");
    expect(r.rejected).toEqual([]);
    expect(r.decisions.map((d) => d.key).sort()).toEqual([k1, k2].sort());
  });
});

describe("approved group stays stable after it is applied", () => {
  it("keeps the items already applied in the output, adds new ones, drops the gone ones", async () => {
    const { keepAppliedGroupItems } = await import("../../src/content/reviewDecisions.js");
    const it1 = { key: "anomaly|1|t|r|aaa|bbb", excerpt: "x", text: "**x**" };
    const it2 = { key: "anomaly|2|t|r|ccc|ddd", excerpt: "y", text: "**y**" };
    const it3 = { key: "anomaly|3|t|r|eee|fff", excerpt: "z", text: "**z**" };
    // it1 applied (no longer detected), it2 gone (neither detected nor applied), it3 new
    expect(keepAppliedGroupItems([it1, it2], [it3], new Set([it1.key]))).toEqual([it1, it3]);
  });
});
