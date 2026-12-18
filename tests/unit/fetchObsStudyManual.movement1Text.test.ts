import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { StudyManualPayload } from "../../src/content/studyManual.js";
import { fetchObsStudyManualTool } from "../../src/mcp/tools/fetchObsStudyManual.js";
import { emptyEnv, restoreFetch, stubDcsFetch } from "../helpers/mockDcsFetch.js";

type RelayBlock = { id: string; text: string };
type Args = Parameters<typeof fetchObsStudyManualTool.handler>[0];

interface MasterCase {
  md: string;
  bibleSource: string | null;
  frames: unknown[];
  sections: Record<string, unknown>;
  relay: RelayBlock[] | null;
}

/** Captured from origin/master (f936702) before the Movement 1 frame-text change. */
const master = JSON.parse(
  readFileSync(
    path.join(
      path.dirname(fileURLToPath(import.meta.url)),
      "..",
      "fixtures",
      "studyManual.master.json",
    ),
    "utf8",
  ),
) as Record<string, MasterCase>;

const SENTENCE_01_01 = "This is how God made everything in the beginning.";

/** The fixture story has CRLF under Windows autocrlf and LF in CI. */
function lf<T>(value: T): T {
  return JSON.parse(JSON.stringify(value ?? null).replace(/\\r\\n/g, "\\n"));
}

function call(args: Record<string, unknown>) {
  return fetchObsStudyManualTool.handler(
    { language: "en", format: "json", ...args } as Args,
    emptyEnv(),
    "m1-text",
  );
}

async function payloadOf(args: Record<string, unknown>) {
  const result = await call({ ...args, format: "json" });
  return lf(result.structuredContent as unknown as StudyManualPayload);
}

/** Full md/text render (content[0] is capped at 2000 characters). */
async function renderOf(
  args: Record<string, unknown>,
  format: "md" | "text",
): Promise<string> {
  const result = await call({ ...args, format });
  return lf((result.structuredContent as { content: string }).content);
}

function relayOf(result: { _meta?: Record<string, unknown> }): RelayBlock[] {
  return lf((result._meta?.["bt/relay"] as RelayBlock[] | undefined) ?? []);
}

describe("fetch_obs_study_manual Movement 1 frame text (#462)", () => {
  beforeEach(() => stubDcsFetch());
  afterEach(() => restoreFetch());

  it("json 1:1 movement1: the first text block carries the 01-01 OBS text", async () => {
    const result = await call({ reference: "1:1", part: "movement1" });
    expect(result.content[0]?.text).toContain(SENTENCE_01_01);
  });

  it("1:1 movement1 has no Bible-source line or bibleSource", async () => {
    const payload = await payloadOf({ reference: "1:1", part: "movement1" });
    expect(payload.bibleSource).toBeNull();
    expect(payload.sections.frames).toBeNull();
    for (const format of ["md", "text"] as const) {
      const rendered = await renderOf(
        { reference: "1:1", part: "movement1" },
        format,
      );
      expect(rendered).toContain(SENTENCE_01_01);
      expect(rendered, format).not.toContain("A Bible story from");
    }
  });

  it("1:1-3 movement1 md/text: each frame's text sits before its own questions and after the previous frame's", async () => {
    const args = { reference: "1:1-3", part: "movement1" };
    const payload = await payloadOf(args);
    const m1 = payload.movements[0];
    expect(payload.frames.map((f) => f.id)).toEqual(["01-01", "01-02", "01-03"]);

    // Expected reading order: text, observation questions, translation terms, per frame.
    const sequence = payload.frames.flatMap((f) => [
      f.text,
      ...(m1.observation ?? [])
        .filter((b) => b.frameId === f.id)
        .flatMap((b) => b.items.map((i) => i.question)),
      ...(m1.translation ?? [])
        .filter((b) => b.frameId === f.id)
        .flatMap((b) => b.terms.map((t) => t.guidance)),
    ]);
    for (const f of payload.frames) {
      expect(m1.observation?.some((b) => b.frameId === f.id)).toBe(true);
      expect(m1.translation?.some((b) => b.frameId === f.id)).toBe(true);
    }

    for (const format of ["md", "text"] as const) {
      const rendered = await renderOf(args, format);
      for (const f of payload.frames) {
        expect(rendered.split(f.text).length - 1, `${format} ${f.id}`).toBe(1);
      }
      // The text format drops **bold** markers, also inside the guidance.
      const pieces =
        format === "text"
          ? sequence.map((s) => s.replace(/\*\*([^*]+)\*\*/g, "$1"))
          : sequence;
      let cursor = 0;
      for (const piece of pieces) {
        const at = rendered.indexOf(piece, cursor);
        expect(at, `${format}: ${piece.slice(0, 60)}`).toBeGreaterThanOrEqual(cursor);
        cursor = at + piece.length;
      }
    }
  });

  it("1:0 movement1 keeps frames empty and has no frame-text block", async () => {
    const result = await call({ reference: "1:0", part: "movement1" });
    const payload = lf(result.structuredContent as unknown as StudyManualPayload);
    expect(payload.frames).toEqual([]);
    expect(relayOf(result).some((b) => b.id.endsWith("-text"))).toBe(false);
  });

  it("1:15-99 movement1 returns the frames that exist, with their text", async () => {
    const result = await call({ reference: "1:15-99", part: "movement1" });
    const payload = lf(result.structuredContent as unknown as StudyManualPayload);
    expect(payload.frames.map((f) => f.id)).toEqual(["01-15", "01-16"]);
    expect(payload.bibleSource).toBeNull();
    const relay = relayOf(result);
    expect(relay.filter((b) => b.id.endsWith("-text")).map((b) => b.id)).toEqual([
      "obs-en-01-15-text",
      "obs-en-01-16-text",
    ]);
    for (const f of payload.frames) {
      expect(relay.find((b) => b.id === `obs-en-${f.id}-text`)?.text).toBe(f.text);
    }
    const md = await renderOf({ reference: "1:15-99", part: "movement1" }, "md");
    for (const f of payload.frames) expect(md).toContain(f.text);
  });

  it("legacy movement: 1 with 1:1 returns the same as part movement1", async () => {
    for (const format of ["json", "md", "text"] as const) {
      const legacy = lf(await call({ reference: "1:1", movement: 1, format }));
      const part = lf(await call({ reference: "1:1", part: "movement1", format }));
      expect(legacy, format).toEqual(part);
    }
    const payload = await payloadOf({ reference: "1:1", movement: 1 });
    expect(payload.frames.map((f) => f.id)).toEqual(["01-01"]);
  });

  describe("unchanged from origin/master", () => {
    const cases = Object.keys(master).filter((key) => key !== "full@1:1");

    it("covers the parts the task lists", () => {
      expect(cases).toEqual(
        expect.arrayContaining([
          "movement2@1:1",
          "drafting@1:1",
          "checking@1:1",
          "community@1:1",
          "intro@1:1",
          "movement1@1",
          "movement1@1:0",
        ]),
      );
    });

    it.each(cases)("%s: md, bibleSource, sections, frames and relay", async (key) => {
      const [part, reference] = key.split("@");
      const want = master[key];
      const json = await call({ reference, part });
      const payload = lf(json.structuredContent as unknown as StudyManualPayload);
      expect(await renderOf({ reference, part }, "md")).toBe(want.md);
      expect(lf(json.content[0]?.text)).toBe(want.md);
      expect(payload.bibleSource).toBe(want.bibleSource);
      expect(payload.sections).toEqual(want.sections);
      expect(payload.frames).toEqual(want.frames);
      expect(lf(json._meta?.["bt/relay"] ?? null)).toEqual(want.relay);
    });

    it("full@1:1 keeps prior content but now adds one translation relay block per term", async () => {
      const key = "full@1:1";
      const want = master[key];
      const json = await call({ reference: "1:1", part: "full" });
      const payload = lf(json.structuredContent as unknown as StudyManualPayload);
      expect(await renderOf({ reference: "1:1", part: "full" }, "md")).toBe(want.md);
      expect(lf(json.content[0]?.text)).toBe(want.md);
      expect(payload.bibleSource).toBe(want.bibleSource);
      expect(payload.sections).toEqual(want.sections);
      expect(payload.frames).toEqual(want.frames);
      expect(relayOf(json).map((b) => b.id)).toEqual([
        "obs-en-01-01-text",
        "obs-en-01-01-observation",
        "obs-en-01-01-translation-1",
        "obs-en-01-01-translation-2",
        "obs-en-01-01-translation-3",
        "obs-en-01-01-translation-4",
        "obs-en-01-01-translation-5",
      ]);
    });
  });
});
