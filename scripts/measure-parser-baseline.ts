/**
 * Write data/structure-maps/id-parser-baseline.json (T-084 step 1): parser
 * figures per story for the Indonesian bundle as it is today, next to the
 * same figures measured once from a local clone of unfoldingWord/en_obs-tf.
 *
 * Usage:
 *   npx tsx scripts/measure-parser-baseline.ts --en=<path to en_obs-tf clone> [--en-commit=<sha>]
 *
 * Run once before changing the parser; the file is then fixed, reviewed data.
 */

import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parserFigures } from "../src/content/parserBaseline.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BUNDLE = path.join(ROOT, "data", "obs-tf-md", "id", "bundle.json");
const OUT = path.join(ROOT, "data", "structure-maps", "id-parser-baseline.json");

function arg(flag: string): string | undefined {
  const hit = process.argv.find((a) => a.startsWith(`${flag}=`));
  return hit ? hit.slice(flag.length + 1) : undefined;
}

const enDir = arg("--en");
if (!enDir) {
  console.error("Missing --en=<path to en_obs-tf clone>");
  process.exit(1);
}
const enCommit = arg("--en-commit") ?? "unknown";
const idCommit = arg("--id-commit") ?? "unknown";

const bundle = JSON.parse(readFileSync(BUNDLE, "utf8")) as {
  stories: Record<string, string>;
};

const stories: Record<string, { id: unknown; en: unknown }> = {};
for (let n = 1; n <= 50; n++) {
  const idMd = bundle.stories[String(n)];
  if (!idMd) throw new Error(`bundle.json has no story ${n}`);
  const enMd = readFileSync(path.join(enDir, `obs_story_${n}.md`), "utf8");
  stories[String(n)] = { id: parserFigures(idMd), en: parserFigures(enMd) };
}

const out = {
  note:
    "T-084 baseline: what src/content/obsTfParser.ts read per story BEFORE the T-084 parser and merge changes. " +
    "`id` = data/obs-tf-md/id/bundle.json at the commit named in idSource; `en` = unfoldingWord/en_obs-tf measured once at enSource. " +
    "summary/bibleLine are 1 when the parser reads them, else 0. Fixed data: never regenerate from later output.",
  idSource: `obs-5m-mcp feat/docx-converter ${idCommit} data/obs-tf-md/id/bundle.json`,
  enSource: `https://git.door43.org/unfoldingWord/en_obs-tf master ${enCommit}`,
  stories,
};
// One line per story and language so the file stays reviewable.
const storyLines = Object.entries(stories).map(
  ([n, v]) =>
    `  ${JSON.stringify(n)}: {\n   "id": ${JSON.stringify(v.id)},\n   "en": ${JSON.stringify(v.en)}\n  }`,
);
const text =
  "{\n" +
  ` "note": ${JSON.stringify(out.note)},\n` +
  ` "idSource": ${JSON.stringify(out.idSource)},\n` +
  ` "enSource": ${JSON.stringify(out.enSource)},\n` +
  ` "stories": {\n${storyLines.join(",\n")}\n }\n}\n`;
JSON.parse(text);
writeFileSync(OUT, text, "utf8");
console.log(`Wrote ${OUT}`);
