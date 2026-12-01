/**
 * T-086: the parts of the output the hybrid review reads (story, its Community
 * Study section) and the English units that set the block-type conventions.
 * Script/test-only: not imported by the Worker.
 */
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { segment } from "./bahtrakuMerge.js";
import { englishToIdHeadings } from "./reviewAnomalies.js";
import { isHeadingUnit, measureEnglishConventions, type EnglishConventions } from "./reviewClassify.js";
import { blockTypeOf } from "./reviewKeys.js";
import type { StorySources } from "./reviewCards.js";

/** `![[obs-devotionals-unit-N#Anchor]]` of a story → its unit file and anchor. */
export function communityRef(md: string): { file: string; anchor: string } | null {
  const m = /!\[\[(obs-devotionals-unit-\d+)#([^\]]+)\]\]/.exec(md);
  return m ? { file: `${m[1]}.md`, anchor: m[2]!.trim() } : null;
}

/** The `## Anchor` section of a unit file, up to the next `#`/`##` heading. */
export function sectionOf(md: string | undefined, anchor: string): string | null {
  if (!md) return null;
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const at = lines.findIndex((l) => /^##\s+/.test(l) && l.replace(/^##\s+/, "").trim() === anchor);
  if (at < 0) return null;
  let end = lines.length;
  for (let i = at + 1; i < lines.length; i++) {
    if (/^#{1,2}\s/.test(lines[i]!)) {
      end = i;
      break;
    }
  }
  return lines.slice(at, end).join("\n").trim() + "\n";
}

/** Story and study sections of ours (bundle) and English (en_obs-tf clone), stories 1–50. */
export function storySources(
  bundle: { stories: Record<string, string>; transclusions: Record<string, string> },
  en: { stories: Map<number, string>; tx: Map<string, string> },
): Map<number, StorySources> {
  const sources = new Map<number, StorySources>();
  for (let n = 1; n <= 50; n++) {
    const story = bundle.stories[String(n)];
    if (!story) throw new Error(`bundle.json has no story ${n}`);
    const ref = communityRef(story);
    const enStory = en.stories.get(n) ?? null;
    const enRef = enStory ? communityRef(enStory) : null;
    sources.set(n, {
      story,
      community: ref ? sectionOf(bundle.transclusions[ref.file], ref.anchor) : null,
      enStory,
      enCommunity: enRef ? sectionOf(en.tx.get(enRef.file), enRef.anchor) : null,
    });
  }
  return sources;
}

/** Block-type conventions measured on every English unit of the stories and their studies. */
export function englishConventions(sources: Map<number, StorySources>): EnglishConventions {
  const units: Array<{ blockType: string; text: string; isHeading: boolean }> = [];
  for (const s of sources.values()) {
    for (const md of [s.enStory, s.enCommunity]) {
      if (!md) continue;
      for (const b of segment(englishToIdHeadings(md)).blocks) {
        b.units.forEach((u, i) =>
          units.push({ blockType: blockTypeOf(b.key), text: u.text, isHeading: isHeadingUnit(b.key, i) && Boolean(u.headingPrefix) }),
        );
      }
    }
  }
  return measureEnglishConventions(units);
}

export const EN_REPO = "https://git.door43.org/unfoldingWord/en_obs-tf";
/** en_obs-tf master measured for T-084 (also the parser baseline). */
export const EN_COMMIT = "59f74b7cc87815bd2991aa0db8b42a9606c5ce13";

/** The en_obs-tf clone (data only: nothing from it runs). Fails unless it is at EN_COMMIT. */
export function loadEnglishClone(dir: string): { stories: Map<number, string>; tx: Map<string, string> } {
  let head = "";
  try {
    head = execFileSync("git", ["-C", dir, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  } catch {
    throw new Error(`Missing ${dir}. Clone ${EN_REPO} there and check out ${EN_COMMIT.slice(0, 7)} (data only).`);
  }
  if (head !== EN_COMMIT) {
    throw new Error(`${dir} is at ${head.slice(0, 7)}; T-086 reads ${EN_COMMIT.slice(0, 7)}. Run: git -C ${dir} checkout ${EN_COMMIT.slice(0, 7)}`);
  }
  const stories = new Map<number, string>();
  for (let n = 1; n <= 50; n++) stories.set(n, readFileSync(path.join(dir, `obs_story_${n}.md`), "utf8"));
  const tx = new Map<string, string>();
  for (const f of readdirSync(path.join(dir, "transclusions"))) {
    if (f.endsWith(".md")) tx.set(f, readFileSync(path.join(dir, "transclusions", f), "utf8"));
  }
  return { stories, tx };
}
