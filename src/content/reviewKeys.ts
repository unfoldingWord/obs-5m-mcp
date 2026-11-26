/**
 * T-086: keys of the hybrid review (plan-hibrido-2026-11-26, `review-decisions.json`).
 *
 * A key names a case (story + block + fingerprint of ours + fingerprint of
 * theirs), a form (block type + feature + before>after) or an anomaly (story +
 * block + rule + fingerprint of the unit + fingerprint of the excerpt). The
 * fingerprints are taken on text normalized for spaces, quotes and bold, so an
 * innocent regeneration keeps the decision. The unit position is never used.
 *
 * Script/test-only (node:crypto): not imported by the Worker.
 */
import { createHash } from "node:crypto";

/** Spaces, quotes, bold and HTML comments normalized; case and other marks kept. */
export function normalizeForKey(text: string): string {
  return text
    .replace(/\r/g, "")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/\*\*/g, "")
    .replace(/[“”„‟″]/g, '"')
    .replace(/[‘’‚‛′]/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

/** 12 hex chars of SHA-1 over the normalized text. */
export function fingerprint(text: string): string {
  return createHash("sha1").update(normalizeForKey(text), "utf8").digest("hex").slice(0, 12);
}

export function caseKey(story: number, block: string, ours: string, theirs: string): string {
  return `case|${story}|${block}|${fingerprint(ours)}|${fingerprint(theirs)}`;
}

export function formKey(blockType: string, feature: string, from: string, to: string): string {
  return `form|${blockType}|${feature}|${from}>${to}`;
}

/** `story` is 0 for the shared transclusions (block `shared:<file>`). */
export function anomalyKey(
  story: number,
  block: string,
  rule: string,
  unitText: string,
  excerpt: string,
): string {
  return `anomaly|${story}|${block}|${rule}|${fingerprint(unitText)}|${fingerprint(excerpt)}`;
}

export type KeyKind = "case" | "form" | "anomaly";

export function keyKind(key: string): KeyKind | null {
  const k = key.split("|")[0];
  return k === "case" || k === "form" || k === "anomaly" ? k : null;
}

/**
 * Block type of a merge block key: the part before `:` (`trans:37-02` → `trans`,
 * `cs:3` → `cs`, `obs:h0` → `obs`, `shared:movement_4.md` → `shared`).
 */
export function blockTypeOf(block: string): string {
  return block.split(":")[0]!;
}
