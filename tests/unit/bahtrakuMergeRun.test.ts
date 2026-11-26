/**
 * T-084: a fresh conversion + merge must reproduce the versioned merge report.
 * Fails when an unclassified difference appears, disappears or changes.
 * Needs the (unversioned) Word files and the bahtraku clone: skipped without them.
 */
import { execFileSync } from "node:child_process";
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
    () => {
      const dir = mkdtempSync(path.join(os.tmpdir(), "t084-"));
      const out = path.join(dir, "report.json");
      try {
        execFileSync(
          process.execPath,
          [
            path.join(ROOT, "node_modules", "tsx", "dist", "cli.mjs"),
            path.join(ROOT, "scripts", "convert-docx-to-md.ts"),
            "--offline",
            "--no-unzip",
            "--dry-run",
            `--merge-report=${out}`,
          ],
          { cwd: ROOT, stdio: "pipe", timeout: 280_000 },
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
