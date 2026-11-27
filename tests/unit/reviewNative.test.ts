/**
 * Native review (Abel, 27 nov): decisions marked `review: "native"` may fix what the plain AI edit limits do not
 * allow (a doubled word, an English word, glued question and answer), with their own checks. They are still
 * `by: "ai"`; a real native speaker's list is kept apart.
 */
import { describe, expect, it } from "vitest";
import { anomalyKey } from "../../src/content/reviewKeys.js";
import {
  applyAnomalyEdits,
  importAnswers,
  locateNativeFix,
  nativeFixTargets,
  parseDecisionsFile,
  stringifyDecisionsFile,
  validateAnomaly,
  validateCase,
  type ReviewDecision,
  type Targets,
} from "../../src/content/reviewDecisions.js";

const native = (key: string, text: string, extra: Partial<ReviewDecision> = {}): ReviewDecision => ({
  key,
  decision: "edit",
  text,
  reason: "native",
  by: "ai",
  date: "2026-11-27",
  review: "native",
  ...extra,
});
const t = (unitText: string, rule: string, excerpt = unitText, source?: string) => ({ key: "k", rule, unitText, excerpt, source });

describe("native anomaly edits", () => {
  it("delete a doubled word (plain AI edit: rejected)", () => {
    const u = "Allah Allah berfirman kepada Musa.";
    expect(validateAnomaly(native("k", "Allah berfirman kepada Musa."), t(u, "repeated-word")).ok).toBe(true);
    expect(validateAnomaly({ ...native("k", "Allah berfirman kepada Musa."), review: undefined }, t(u, "repeated-word")).ok).toBe(false);
  });
  it("«minutes» → «menit» through the glossary", () => {
    expect(validateAnomaly(native("k", "Diskusikan (5 menit)."), t("Diskusikan (5 minutes).", "english-residual")).ok).toBe(true);
  });
  it("a word from nowhere is rejected", () => {
    const r = validateAnomaly(native("k", "Allah berbicara kepada Musa."), t("Allah Allah berfirman kepada Musa.", "repeated-word"));
    expect(r.ok).toBe(false);
  });
  it("more than 6 changed words is rejected", () => {
    const u = "satu dua tiga empat lima enam tujuh delapan sembilan sepuluh";
    expect(validateAnomaly(native("k", "sepuluh"), t(u, "repeated-word")).ok).toBe(false);
  });
  it("glued question and answer may be split into two lines with the same words", () => {
    const u = "Siapa yang datang? Musa yang datang.";
    expect(validateAnomaly(native("k", "Siapa yang datang?\nMusa yang datang."), t(u, "qa-glued")).ok).toBe(true);
  });
  it("two glued notes may become two paragraphs (blank line) for native-fix and qa-glued, not elsewhere", () => {
    const u = "**benih** Penjelasan pertama. **tanah** Penjelasan kedua.";
    const fixed = "**benih** Penjelasan pertama.\n\n**tanah** Penjelasan kedua.";
    expect(validateAnomaly(native("k", fixed), t(u, "native-fix")).ok).toBe(true);
    expect(validateAnomaly(native("k", fixed), t(u, "qa-glued")).ok).toBe(true);
    expect(validateAnomaly(native("k", fixed), t(u, "quote-lines-vs-english")).ok).toBe(false);
  });
  it("a prayer on one quoted line may become six lines, as in English (15 cs:5)", () => {
    const u = "> Satu doa. Dua doa. Tiga doa. Empat doa. Lima doa. Enam doa.";
    const fixed = "> Satu doa.\n> Dua doa.\n> Tiga doa.\n> Empat doa.\n> Lima doa.\n> Enam doa.";
    expect(validateAnomaly(native("k", fixed), t(u, "quote-lines-vs-english")).ok).toBe(true);
  });
  it("in an observation block, a split question line gets the two trailing spaces English has (32-04)", () => {
    const u = "Di manakah orang itu tinggal?  \nOrang itu tinggal di kuburan. Bagaimana orang itu bertindak? Ia berteriak.";
    const r = validateAnomaly(
      native("k", "Orang itu tinggal di kuburan.\n\nBagaimana orang itu bertindak?\nIa berteriak."),
      { key: "anomaly|32|obs:32-04|qa-glued|x|y", rule: "qa-glued", unitText: u, excerpt: "Orang itu tinggal di kuburan. Bagaimana orang itu bertindak? Ia berteriak." },
    );
    expect(r.ok).toBe(true);
    expect(r.ok ? r.text : "").toContain("Bagaimana orang itu bertindak?  \nIa berteriak.");
  });
  it("…and a question right after an answer is separated by a blank line, as in English (48-04)", () => {
    const u = "Apa yang Allah lakukan?  \nAllah mencipta. Apa yang dipikirkan Allah? Itu baik.";
    const r = validateAnomaly(
      native("k", "Allah mencipta.\nApa yang dipikirkan Allah?\nItu baik."),
      { key: "anomaly|48|obs:48-01|qa-glued|x|y", rule: "qa-glued", unitText: u, excerpt: "Allah mencipta. Apa yang dipikirkan Allah? Itu baik." },
    );
    expect(r.ok).toBe(true);
    expect(r.ok ? r.text : "").toBe("Apa yang Allah lakukan?  \nAllah mencipta.\n\nApa yang dipikirkan Allah?  \nItu baik.");
  });
  it("the line breaks are set on the whole unit: the answer may lie after the excerpt (32-04)", () => {
    const exc = "Di manakah orang itu tinggal? Orang itu tinggal di kuburan. Bagaimana orang itu bertindak?";
    const u = `${exc} Ia berteriak sepanjang hari.`;
    const r = validateAnomaly(
      native("k", "Di manakah orang itu tinggal?\nOrang itu tinggal di kuburan.\nBagaimana orang itu bertindak?\nIa"),
      { key: "anomaly|32|obs:32-04|qa-glued|x|y", rule: "qa-glued", unitText: u, excerpt: `${exc} Ia` },
    );
    expect(r.ok ? r.text : r.reason).toBe(
      "Di manakah orang itu tinggal?  \nOrang itu tinggal di kuburan.\n\nBagaimana orang itu bertindak?  \nIa berteriak sepanjang hari.",
    );
    const r2 = validateAnomaly(native("k", "Di manakah orang itu tinggal?\nOrang itu tinggal di kuburan.\n\nBagaimana orang itu bertindak?"), {
      key: "anomaly|32|obs:32-04|native-fix|x|y",
      rule: "native-fix",
      unitText: `${exc}\nIa berteriak sepanjang hari.`,
      excerpt: exc,
    });
    expect(r2.ok ? r2.text : r2.reason).toContain("Bagaimana orang itu bertindak?  \nIa berteriak sepanjang hari.");
  });
  it("when a line is split, the unit's closing hard break goes to its new last line (48-xx)", () => {
    const u = "Allah memerintahkan Abraham. Apakah Abraham mengorbankan Ishak?";
    const md = `---\ntitle: X\n---\n## Pengantar\n${u}  \n\nAllah menyediakan domba.\n`;
    const k = anomalyKey(48, "intro", "native-fix", u, u);
    const out = applyAnomalyEdits({ story: 48, part: "story", markdown: md }, [
      native(k, "Allah memerintahkan Abraham.\n\nApakah Abraham mengorbankan Ishak?", { excerpt: u }),
    ]);
    expect(out.markdown).toContain("Allah memerintahkan Abraham.\n\nApakah Abraham mengorbankan Ishak?  \n\nAllah menyediakan");
  });
  it("observation: every line that opens a paragraph ends with two spaces, the others with none (32, 34, 48)", () => {
    const exc = "Apa yang mereka lakukan? Mereka takut. Apa kata Yesus?";
    const r = validateAnomaly(native("k", "Apa yang mereka lakukan?\n\nMereka takut.\n\nApa kata Yesus?"), {
      key: "anomaly|32|obs:32-08|qa-glued|x|y",
      rule: "qa-glued",
      unitText: exc,
      excerpt: exc,
    });
    expect(r.ok ? r.text : r.reason).toBe("Apa yang mereka lakukan?  \n\nMereka takut.  \n\nApa kata Yesus?  ");
  });
  it("five glued question/answer pairs may become five pairs (blank lines do not count toward the line limit)", () => {
    const u = "Q1? A1. Q2? A2. Q3? A3. Q4? A4. Q5? A5.";
    const fixed = "Q1?\nA1.\nQ2?\nA2.\nQ3?\nA3.\nQ4?\nA4.\nQ5?\nA5.";
    const r = validateAnomaly(native("k", fixed), { key: "anomaly|50|obs:50-01|qa-glued|x|y", rule: "qa-glued", unitText: u, excerpt: u });
    expect(r.ok).toBe(true);
  });
  it("code review: an excerpt that appears more than once in the unit is refused", () => {
    const u = "Allah Allah berfirman. Allah Allah berkata.";
    expect(validateAnomaly(native("k", "Allah"), t(u, "repeated-word", "Allah Allah")).ok).toBe(false);
  });
  it("code review: a quote or list mark may not be lost", () => {
    expect(validateAnomaly(native("k", "Satu doa.\nDua doa."), t("> Satu doa. Dua doa.", "quote-lines-vs-english")).ok).toBe(false);
    expect(validateAnomaly(native("k", "Satu\nDua"), t("- Satu\n- Dua", "native-fix")).ok).toBe(false);
    expect(validateAnomaly(native("k", "> Satu doa.\n> Dua doa."), t("> Satu doa. Dua doa.", "quote-lines-vs-english")).ok).toBe(true);
  });
  it("code review: observation line breaks only touch plain lines", () => {
    const u = "A B? Jawab.\n- Apa ini?\nJawab lagi.";
    const r = validateAnomaly(native("k", "A B?\nJawab."), { key: "anomaly|9|obs:09-01|qa-glued|x|y", rule: "qa-glued", unitText: u, excerpt: "A B? Jawab." });
    expect(r.ok ? r.text : r.reason).toBe("A B?  \nJawab.\n- Apa ini?\nJawab lagi.");
  });
  it("…but no heading may be created, and other rules keep the structure", () => {
    const u = "Siapa yang datang? Musa yang datang.";
    expect(validateAnomaly(native("k", "## Siapa yang datang?\nMusa yang datang."), t(u, "qa-glued")).ok).toBe(false);
    expect(validateAnomaly(native("k", "Siapa yang datang?\nMusa yang datang."), t(u, "repeated-word")).ok).toBe(false);
  });
  it("our bolds are still never taken away", () => {
    const u = "**Allah Allah** berfirman.";
    expect(validateAnomaly(native("k", "Allah berfirman."), t(u, "repeated-word")).ok).toBe(false);
  });
});

describe("native case edits", () => {
  const ours = "Musa pergi ke Mesir dan dan berbicara kepada Firaun.";
  const theirs = "Musa pergi ke Mesir dan berbicara dengan Firaun.";
  it("words from ours or theirs, up to 6 changed", () => {
    expect(validateCase(native("k", "Musa pergi ke Mesir dan berbicara dengan Firaun."), { key: "k", ours, theirs }).ok).toBe(true);
  });
  it("a spelling fix of one of ours's words (within 3 letters) is allowed, as in anomalies (17-07)", () => {
    const o = "Firaun tidak mengijinkannya pergi.";
    expect(validateCase(native("k", "Firaun tidak mengizinkannya pergi."), { key: "k", ours: o, theirs: o }).ok).toBe(true);
  });
  it("a foreign word is rejected", () => {
    expect(validateCase(native("k", "Musa pergi ke Mesir dan bercakap dengan Firaun."), { key: "k", ours, theirs }).ok).toBe(false);
  });
});

describe("native fixes outside the cards", () => {
  const md = `---\ntitle: X\n---\n## Pengantar\nAda orang Sakit dan orang Yahudi datang.\n\nYang lain pergi.\n`;
  it("are located by their excerpt in one unit, keyed as rule native-fix", () => {
    const fix = locateNativeFix([{ story: 18, part: "story", markdown: md }], { story: 18, excerpt: "orang Sakit", text: "orang Skit", reason: "Kolose 3:11" });
    expect(fix.ok).toBe(true);
    if (!fix.ok) return;
    expect(fix.decision.key).toBe(anomalyKey(18, "intro", "native-fix", "Ada orang Sakit dan orang Yahudi datang.", "orang Sakit"));
    expect(fix.decision.review).toBe("native");
    expect(fix.decision.by).toBe("ai");
  });
  it("an excerpt found nowhere, or in two units, is refused", () => {
    expect(locateNativeFix([{ story: 18, part: "story", markdown: md }], { story: 18, excerpt: "tidak ada", text: "x", reason: "r" }).ok).toBe(false);
    const md2 = `${md}\nOrang Sakit lagi.\n`;
    expect(locateNativeFix([{ story: 18, part: "story", markdown: md2 }], { story: 18, excerpt: "Sakit", text: "Skit", reason: "r" }).ok).toBe(false);
  });
  it("a bold-only fix already applied (same fingerprint, excerpt gone, text there) is not a target any more", () => {
    const before = `---\ntitle: X\n---\n## Pengantar\n**taman. Taman** ini adalah kebun.\n`;
    const fix = locateNativeFix([{ story: 2, part: "story", markdown: before }], { story: 2, excerpt: "**taman. Taman**", text: "**taman.** Taman", reason: "r" });
    if (!fix.ok) throw new Error(fix.reason);
    const after = applyAnomalyEdits({ story: 2, part: "story", markdown: before }, [fix.decision]).markdown;
    expect(nativeFixTargets([fix.decision], [{ story: 2, part: "story", markdown: after }]).size).toBe(0);
  });
  it("are targets while their unit is in the output, and are applied", () => {
    const fix = locateNativeFix([{ story: 18, part: "story", markdown: md }], { story: 18, excerpt: "orang Sakit", text: "orang Skit", reason: "r" });
    if (!fix.ok) throw new Error(fix.reason);
    const targets = nativeFixTargets([fix.decision], [{ story: 18, part: "story", markdown: md }]);
    expect(targets.get(fix.decision.key)?.excerpt).toBe("orang Sakit");
    const out = applyAnomalyEdits({ story: 18, part: "story", markdown: md }, [fix.decision]);
    expect(out.markdown).toContain("Ada orang Skit dan orang Yahudi datang.");
  });
});

describe("file and import", () => {
  it("`review: native` round-trips in the decisions file", () => {
    const d = native("anomaly|3|intro|repeated-word|aaaaaaaaaaaa|bbbbbbbbbbbb", "x", { excerpt: "y" });
    const back = parseDecisionsFile(stringifyDecisionsFile({ note: "n", decisions: [d] }));
    expect(back.decisions[0]!.review).toBe("native");
  });
  it("answers imported as native carry the mark", () => {
    const u = "Allah Allah berfirman.";
    const key = anomalyKey(3, "intro", "repeated-word", u, u);
    const targets: Targets = { cases: new Map(), forms: new Set(), anomalies: new Map([[key, { key, rule: "repeated-word", unitText: u, excerpt: u }]]) };
    const r = importAnswers({ answers: [{ key, decision: "edit", text: "Allah berfirman.", reason: "doubled" }] }, targets, [], "ai", "2026-11-27", "native");
    expect(r.decisions[0]!.review).toBe("native");
  });
});
