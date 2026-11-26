import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  PARSER_FIGURE_FIELDS,
  parserFigures,
  regressionsVsBaseline,
  type ParserFigures,
  type RemainingDiff,
} from "../../src/content/parserBaseline.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const baseline = JSON.parse(
  readFileSync(path.join(ROOT, "data/structure-maps/id-parser-baseline.json"), "utf8"),
) as {
  stories: Record<string, { id: ParserFigures; en: ParserFigures }>;
  remainingDifferences: RemainingDiff[];
};
const bundle = JSON.parse(
  readFileSync(path.join(ROOT, "data/obs-tf-md/id/bundle.json"), "utf8"),
) as { stories: Record<string, string> };

const current = new Map<number, ParserFigures>();
for (let n = 1; n <= 50; n++) current.set(n, parserFigures(bundle.stories[String(n)]!));

describe("Indonesian parser figures vs the T-084 baseline", () => {
  it("no figure is further from English than in the baseline", () => {
    const worse: string[] = [];
    for (let n = 1; n <= 50; n++) {
      const b = baseline.stories[String(n)]!;
      for (const f of regressionsVsBaseline(current.get(n)!, b.id, b.en)) {
        worse.push(`${n} ${f}: ${current.get(n)![f]} (baseline ${b.id[f]}, en ${b.en[f]})`);
      }
    }
    expect(worse).toEqual([]);
  });

  it("reads observation in 30–32, the summary in 32, 33 and 39 and the Bible line in 11–14", () => {
    for (const n of [30, 31, 32]) {
      expect(current.get(n)!.observationFrames).toBe(baseline.stories[String(n)]!.en.observationFrames);
    }
    for (const n of [32, 33, 39]) expect(current.get(n)!.summary).toBe(1);
    for (const n of [11, 12, 13, 14]) expect(current.get(n)!.bibleLine).toBe(1);
  });

  it("every remaining difference from English is listed with its figure and a reason", () => {
    const live: string[] = [];
    for (let n = 1; n <= 50; n++) {
      const en = baseline.stories[String(n)]!.en;
      for (const f of PARSER_FIGURE_FIELDS) {
        if (current.get(n)![f] !== en[f]) live.push(`${n} ${f} ${current.get(n)![f]}/${en[f]}`);
      }
    }
    const listed = baseline.remainingDifferences.map((r) => `${r.story} ${r.field} ${r.id}/${r.en}`);
    expect(listed.sort()).toEqual(live.sort());
    for (const r of baseline.remainingDifferences) expect(r.reason.length).toBeGreaterThan(20);
  });
});
