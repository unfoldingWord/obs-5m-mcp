/**
 * T-086: classifier of the unclassified T-084 differences (plan «Reglas de
 * decisión» 1–4) and the review keys.
 */
import { describe, expect, it } from "vitest";
import {
  blockTypeOf,
  caseKey,
  fingerprint,
  formKey,
  normalizeForKey,
} from "../../src/content/reviewKeys.js";
import {
  classifyDiff,
  formFeatures,
  isReduplication,
  measureEnglishConventions,
  type EnglishConventions,
} from "../../src/content/reviewClassify.js";

/** English convention used by the tests: trans repetitions are bold, terms end in nothing. */
const CONV: EnglishConventions = measureEnglishConventions([
  ...Array.from({ length: 10 }, () => ({
    blockType: "trans",
    text: "**has fallen asleep** When a person dies it looks like sleep. How would you express **has fallen asleep** as a polite way?",
  })),
  ...Array.from({ length: 10 }, () => ({
    blockType: "obs",
    text: "Who came to Jesus?  \nMary came to Jesus.",
  })),
]);

const d = (block: string, ours: string, theirs: string, unit = 1) => ({
  story: 37,
  part: "story" as const,
  block,
  unit,
  ours,
  theirs,
});

describe("review keys", () => {
  it("normalizes spaces, quotes and bold before hashing", () => {
    expect(normalizeForKey("**Kata**  “satu”\n dua")).toBe(normalizeForKey('Kata "satu" dua'));
    expect(fingerprint("**Kata**  satu")).toBe(fingerprint("Kata satu"));
    expect(fingerprint("Kata satu")).not.toBe(fingerprint("Kata dua"));
  });
  it("case key: story + block + both fingerprints, no unit position", () => {
    const k = caseKey(37, "trans:37-02", "a  b", "c");
    expect(k).toBe(`case|37|trans:37-02|${fingerprint("a b")}|${fingerprint("c")}`);
    expect(k).not.toContain("|1|");
    expect(formKey("trans", "repeat-bold", "plain", "bold")).toBe("form|trans|repeat-bold|plain>bold");
  });
  it("block type from the block key", () => {
    expect(blockTypeOf("trans:37-02")).toBe("trans");
    expect(blockTypeOf("frame:01-02")).toBe("frame");
    expect(blockTypeOf("cs:3")).toBe("cs");
    expect(blockTypeOf("cs")).toBe("cs");
    expect(blockTypeOf("disc:1")).toBe("disc");
    expect(blockTypeOf("m1")).toBe("m1");
    expect(blockTypeOf("obs:h0")).toBe("obs");
    expect(blockTypeOf("other:2")).toBe("other");
  });
});

describe("isReduplication", () => {
  it("same root on both sides of the hyphen", () => {
    expect(isReduplication("burung-burung")).toBe(true);
    expect(isReduplication("saudara-saudaranya")).toBe(true);
    expect(isReduplication("murid-murid-Nya")).toBe(true);
    expect(isReduplication("Detail-detail")).toBe(true);
  });
  it("different words or a dash are not", () => {
    expect(isReduplication("Ribka-Allah")).toBe(false);
    expect(isReduplication("hipotesis-apa")).toBe(false);
    expect(isReduplication("Allah—Kuasa")).toBe(false);
  });
});

describe("classifyDiff (plan rules 2–4)", () => {
  it("rule 2: only spaces, quotes, case or punctuation → ours, by code", () => {
    const c = classifyDiff(d("m2", "Membahas Makna dari Cerita Tersebut", "Membahas makna dari cerita tersebut", 0), CONV);
    expect(c.rule).toBe("2:form");
    expect(c.by).toBe("code");
    expect(c.decision).toBe("ours");
    expect(classifyDiff(d("frame:37-01", "Ia  berkata, “Ya.”", 'Ia berkata, "Ya"'), CONV).rule).toBe("2:form");
  });
  it("rule 3: reduplication hyphen only → ours, by code", () => {
    const c = classifyDiff(d("frame:01-07", "burung-burung terbang", "burung burung terbang"), CONV);
    expect(c.rule).toBe("3:hyphen-reduplication");
    expect(c.by).toBe("code");
  });
  it("rule 3: hyphen between different words → AI case", () => {
    const c = classifyDiff(d("m1", "Tanpa Kuasa Allah-Kuasa Allah", "Tanpa Kuasa Allah—Kuasa Allah", 0), CONV);
    expect(c.rule).toBe("3:hyphen-other");
    expect(c.by).toBe("ai");
  });
  it("rule 4: different words → AI case; one side empty → AI case", () => {
    expect(classifyDiff(d("cs:3", "dipikrikan", "dipikirkan"), CONV).rule).toBe("4:words");
    expect(classifyDiff(d("cs:3", "Sesuatu ada di sini.", ""), CONV).rule).toBe("4:empty-side");
    expect(classifyDiff(d("cs:3", "", "Sesuatu ada di sini."), CONV).rule).toBe("4:empty-side");
  });
  it("rule 2 exception: a form that contradicts the English convention of the block type → form for the AI", () => {
    const c = classifyDiff(
      d(
        "trans:37-02",
        "**telah tertidur** Ketika seseorang meninggal. Bagaimana Anda mengungkapkan telah tertidur sebagai cara?",
        "**telah tertidur** Ketika seseorang meninggal. Bagaimana Anda mengungkapkan **telah tertidur** sebagai cara?",
      ),
      CONV,
    );
    expect(c.rule).toBe("2:form-english");
    expect(c.by).toBe("ai");
    expect(c.forms).toEqual(["form|trans|repeat-bold|plain>bold"]);
  });
  it("a form where ours already follows English stays ours, by code", () => {
    const c = classifyDiff(
      d(
        "trans:37-02",
        "**telah tertidur** Ketika. Bagaimana Anda mengungkapkan **telah tertidur** sebagai cara?",
        "**Telah tertidur**. Ketika. Bagaimana Anda mengungkapkan **telah tertidur** sebagai cara?",
      ),
      CONV,
    );
    expect(c.rule).toBe("2:form");
    expect(c.forms).toEqual([]);
  });
  it("forms are only looked for in the block type whose convention they break", () => {
    // obs block: English ends answers with a period; ours has none, theirs has it
    const c = classifyDiff(d("obs:37-01", "Siapa datang?  \nMaria datang", "Siapa datang?  \nMaria datang."), CONV);
    expect(c.rule).toBe("2:form-english");
    expect(c.forms).toEqual(["form|obs|final-punct|none>period"]);
  });
});

describe("formFeatures", () => {
  it("reads the translation-question shape", () => {
    const f = formFeatures(
      "trans",
      "**Lazarus, keluarlah** Yesus berbicara. Bagaimana Anda akan mengekspresikan Lazarus, keluarlah! sebagai perintah?",
    );
    expect(f["term-close"]).toBe("none");
    expect(f["repeat-bold"]).toBe("plain");
    expect(f["term-case"]).toBe("upper");
  });
  it("term closing forms", () => {
    expect(formFeatures("trans", "**kata.** Penjelasan.")["term-close"]).toBe("inside-period");
    expect(formFeatures("trans", "**Kata**. Penjelasan.")["term-close"]).toBe("outside-period");
    expect(formFeatures("trans", "**Kata!** Penjelasan.")["term-close"]).toBe("inside-other");
    expect(formFeatures("trans", "Kata penjelasan.")["term-close"]).toBe("no-term");
  });
});
