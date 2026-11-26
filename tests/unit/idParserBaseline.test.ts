import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { textsEqual } from "../../src/content/bahtrakuMerge.js";
import { parseObsTfStoryMarkdown } from "../../src/content/obsTfParser.js";
import {
  PARSER_FIGURE_FIELDS,
  fewerLinesCause,
  observationFrameFacts,
  parserFigures,
  reasonFromFacts,
  regressionsVsBaseline,
  sectionFrameLines,
  translationFrameFacts,
  type MergeReportView,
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

  it("each remaining difference: frames, facts and reason are recomputed from the data", () => {
    const report = JSON.parse(
      readFileSync(path.join(ROOT, "data/obs-tf-md/id/bahtraku-merge-report.json"), "utf8"),
    ) as MergeReportView;
    for (const r of baseline.remainingDifferences) {
      const md = bundle.stories[String(r.story)]!;
      const where = `${r.story} ${r.field}`;
      if (r.field === "translationTerms" || r.field === "observationQuestions") {
        const m1 = parseObsTfStoryMarkdown(md).movements[0]!;
        const idPerFrame = new Map<string, number>(
          r.field === "translationTerms"
            ? (m1.translation ?? []).map((f) => [f.frameId, f.terms.length])
            : (m1.observation ?? []).map((f) => [f.frameId, f.items.length]),
        );
        const frames = r.frames ?? [];
        expect(frames.length, where).toBeGreaterThan(0);
        // The listed frames explain the whole story gap
        expect(frames.reduce((n, f) => n + (f.en - f.id), 0), where).toBe(r.en - r.id);
        for (const f of frames) {
          expect(idPerFrame.get(f.frame) ?? 0, `${where} ${f.frame}`).toBe(f.id);
          const facts =
            r.field === "translationTerms"
              ? translationFrameFacts(r.story, md, f.frame, report)
              : observationFrameFacts(r.story, md, f.frame, report);
          expect({ ...f, ...facts }, `${where} ${f.frame}`).toEqual(f);
          // A gap needs a computed cause: fewer lines, or a cause per frame/line
          const explained =
            f.idLines < f.enLines || Boolean(f.cause) || (f.unbolded?.length ?? 0) >= f.en - f.id;
          expect(explained, `${where} ${f.frame}`).toBe(true);
        }
      } else {
        expect(r.field, where).toBe("discourse");
        expect(r.cause, where).toBe("source-count");
      }
      expect(r.reason, where).toBe(reasonFromFacts(r));
    }
  });

  const CLONE = path.join(ROOT, "data", "incoming-bahtraku");
  it.skipIf(!existsSync(path.join(CLONE, ".git")))(
    "what the reasons say about Bahtraku holds in the clone",
    () => {
      const theirs = (n: number) => readFileSync(path.join(CLONE, `obs_story_${n}.md`), "utf8");
      for (const r of baseline.remainingDifferences) {
        const md = bundle.stories[String(r.story)]!;
        if (r.field === "discourse") {
          const count = (s: string) =>
            [...(s.split(/^###\s+Pertanyaan.*Diskur.*$/im)[1] ?? "").split(/^###\s|^##\s/m)[0]!.matchAll(/^#{4,5}\s+\S/gm)].length;
          expect(count(theirs(r.story)), `${r.story} discourse`).toBe(count(md));
          continue;
        }
        for (const f of r.frames ?? []) {
          if (r.field === "translationTerms" && f.idLines < f.enLines) {
            const ol = sectionFrameLines(md, "translation").get(f.frame) ?? [];
            const tl = sectionFrameLines(theirs(r.story), "translation").get(f.frame) ?? [];
            expect(f.lineCause, `${r.story} ${f.frame} lineCause`).toBe(fewerLinesCause(ol, tl));
          }
          if (f.cause === "source-count") {
            const tl = sectionFrameLines(theirs(r.story), "observation").get(f.frame) ?? [];
            expect(tl.length, `${r.story} ${f.frame}`).toBe(f.idLines);
          }
          for (const u of f.unbolded ?? []) {
            if (u.cause !== "theirs-no-bold") continue;
            const ours = (sectionFrameLines(md, "translation").get(f.frame) ?? []).find((l) => l.startsWith(u.text))!;
            const twin = (sectionFrameLines(theirs(r.story), "translation").get(f.frame) ?? []).find((l) =>
              textsEqual(l, ours),
            );
            expect(twin, `${r.story} ${f.frame}: same line in Bahtraku`).toBeDefined();
            expect(/^\*\*[^*]*\p{L}[^*]*\*\*/u.test(twin!), `${r.story} ${f.frame}: Bahtraku bold`).toBe(false);
          }
        }
      }
    },
  );
});

describe("fewerLinesCause", () => {
  it("says whether a missing item is glued to another line or missing", async () => {
    const { fewerLinesCause } = await import("../../src/content/parserBaseline.js");
    const ours = ["**Satu.** Teks satu. Dua kata yang lain sekali di sini."];
    expect(fewerLinesCause(ours, ["**Satu**. Teks satu.", "**Dua kata yang lain sekali di sini**."])).toBe("glued");
    expect(fewerLinesCause(ours, ["**Satu**. Teks satu. Dua kata yang lain sekali di sini.", "**Tiga**. Baru sama sekali tidak ada."])).toBe("missing");
    expect(fewerLinesCause(ours, ["**Satu**. Teks satu. Dua kata yang lain sekali di sini."])).toBe("missing-also-in-theirs");
  });
});
