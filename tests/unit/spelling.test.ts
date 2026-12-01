/**
 * Abel, 1 dic: one KBBI spelling across the Indonesian text: «mukjizat» and «apa pun».
 */
import { describe, expect, it } from "vitest";
import { applyAnomalyEdits } from "../../src/content/reviewDecisions.js";
import { anomalyKey } from "../../src/content/reviewKeys.js";
import { applyKbbiSpelling } from "../../src/content/spelling.js";

describe("anomaly edits keyed on the spelled output (the spelling runs after the edits)", () => {
  it("a decision keyed on «mukjizat» finds and edits the unit that still says «mujizat»", () => {
    const before = "Bagaimana Anda mengungkapkan mujizat yang besar itu?";
    const spelled = applyKbbiSpelling(before);
    const md = `---\ntitle: X\n---\n## Pengantar\n${before}\n`;
    const k = anomalyKey(3, "intro", "trans-repeat-not-bold", spelled, "mengungkapkan mukjizat");
    const out = applyAnomalyEdits({ story: 3, part: "story", markdown: md }, [
      { key: k, decision: "edit", text: "mengungkapkan **mukjizat**", excerpt: "mengungkapkan mukjizat", reason: "r", by: "ai", date: "2026-12-01" },
    ]);
    expect(out.problems).toEqual([]);
    expect(applyKbbiSpelling(out.markdown)).toContain("Bagaimana Anda mengungkapkan **mukjizat** yang besar itu?");
  });
});

describe("KBBI spelling (Abel, 1 dic)", () => {
  it("mujizat → mukjizat, keeping case, reduplication and -Nya", () => {
    expect(applyKbbiSpelling("Mujizat-mujizat itu dan mujizat-Nya; Mujizat besar.")).toBe(
      "Mukjizat-mukjizat itu dan mukjizat-Nya; Mukjizat besar.",
    );
  });
  it("apapun → apa pun, keeping case", () => {
    expect(applyKbbiSpelling("Apapun yang terjadi, lakukan apapun.")).toBe("Apa pun yang terjadi, lakukan apa pun.");
  });
  it("leaves bold marks, HTML comments and other words alone", () => {
    expect(applyKbbiSpelling("**mujizat** <!-- mujizat apapun --> apapunlah kemujizatan")).toBe(
      "**mukjizat** <!-- mujizat apapun --> apapunlah kemujizatan",
    );
  });
  it("is idempotent", () => {
    const once = applyKbbiSpelling("mujizat apapun");
    expect(applyKbbiSpelling(once)).toBe(once);
  });
});
