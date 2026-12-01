/**
 * T-084: a fresh conversion + merge must reproduce the versioned merge report.
 * Fails when an unclassified difference appears, disappears or changes.
 * Needs the (unversioned) Word files and the bahtraku clone: skipped without them.
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const DOCX_DIR = path.join(ROOT, "data", "incoming-docx");
const CLONE = path.join(ROOT, "data", "incoming-bahtraku");
const REPORT = path.join(ROOT, "data", "obs-tf-md", "id", "bahtraku-merge-report.json");

const haveInputs =
  existsSync(path.join(CLONE, ".git")) &&
  existsSync(DOCX_DIR) &&
  readdirSync(DOCX_DIR).filter((f) => /^OBS \d+ \(Indonesia\)\.docx$/i.test(f)).length === 50;

describe.skipIf(!haveInputs)("bahtraku merge run vs versioned report", () => {
  it(
    "reproduces bahtraku-merge-report.json (same unclassified list)",
    async () => {
      const dir = mkdtempSync(path.join(os.tmpdir(), "t084-"));
      const out = path.join(dir, "report.json");
      try {
        // Async (27 nov): a synchronous run of ~60 s blocked the worker and Vitest timed out on "onTaskUpdate"
        await promisify(execFile)(
          process.execPath,
          [
            path.join(ROOT, "node_modules", "tsx", "dist", "cli.mjs"),
            path.join(ROOT, "scripts", "convert-docx-to-md.ts"),
            "--offline",
            "--no-unzip",
            "--dry-run",
            `--merge-report=${out}`,
          ],
          { cwd: ROOT, timeout: 280_000, maxBuffer: 64 * 1024 * 1024 },
        );
        const run = JSON.parse(readFileSync(out, "utf8"));
        const versioned = JSON.parse(readFileSync(REPORT, "utf8"));
        expect(run.unclassified).toEqual(versioned.unclassified);
        expect(run).toEqual(versioned);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    300_000,
  );
});

describe.skipIf(!existsSync(path.join(CLONE, ".git")))("translation questions of 11 and 12 vs Bahtraku", () => {
  it("every translation frame of 11 and 12 in the output has Bahtraku's text", async () => {
    const { normalizeForCompare } = await import("../../src/content/bahtrakuMerge.js");
    const { sectionFrameLines } = await import("../../src/content/parserBaseline.js");
    const bundle = JSON.parse(
      readFileSync(path.join(ROOT, "data", "obs-tf-md", "id", "bundle.json"), "utf8"),
    ) as { stories: Record<string, string> };
    // Applied review decisions that add text Bahtraku does not have (the plan allows restoring a Word sentence).
    // 12-11: the AI restored «Air laut kembali menutupi tempat di mana jalan itu berada.» from the Word file.
    // Compared with that edit undone, the frame must still be Bahtraku's text.
    const decisions = new Map(
      (
        JSON.parse(readFileSync(path.join(ROOT, "data", "obs-tf-md", "id", "review-decisions.json"), "utf8")) as {
          decisions: Array<{ key: string; decision: string; by: string; text?: string; excerpt?: string }>;
        }
      ).decisions.map((d) => [d.key, d]),
    );
    const RESTORED: Record<string, string[]> = {
      "12-11": ["anomaly|12|trans:12-11|word-sentence-missing|a1c2216a4257|251e6a39a3fd"],
    };
    const differ: string[] = [];
    for (const n of [11, 12]) {
      const ours = sectionFrameLines(bundle.stories[String(n)]!, "translation");
      const theirs = sectionFrameLines(readFileSync(path.join(CLONE, `obs_story_${n}.md`), "utf8"), "translation");
      for (const [frame, tl] of theirs) {
        let ol = ours.get(frame) ?? [];
        for (const key of RESTORED[frame] ?? []) {
          const d = decisions.get(key);
          expect(d?.decision, key).toBe("edit");
          expect(d?.by, key).toBe("ai");
          // The edit is in the output, and only it differs
          expect(ol.some((l) => l.includes(d!.text!)), key).toBe(true);
          ol = ol.map((l) => l.split(d!.text!).join(d!.excerpt!));
        }
        if (JSON.stringify(ol.map(normalizeForCompare)) !== JSON.stringify(tl.map(normalizeForCompare))) differ.push(frame);
      }
    }
    // No rule-3 exception applies to these frames (no <sup>, <u> or `1\.` in them)
    expect(differ).toEqual([]);
  });
});
