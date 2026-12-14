import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Env } from "../../src/mcp/agent.js";
import { registerTools } from "../../src/mcp/registerTools.js";
import { fetchObsStudyManualTool } from "../../src/mcp/tools/fetchObsStudyManual.js";
import * as studyManualRelay from "../../src/content/studyManualRelay.js";
import {
  emptyEnv,
  loadFixture,
  restoreFetch,
  stubIndonesianDcsFetch,
  stubDcsFetch,
} from "../helpers/mockDcsFetch.js";

type RelayBlock = { id: string; text: string };

function relayOf(result: {
  _meta?: Record<string, unknown>;
  structuredContent?: Record<string, unknown>;
}): RelayBlock[] | undefined {
  return result._meta?.["bt/relay"] as RelayBlock[] | undefined;
}

function expectQuestionOnlyObservationText(blocks: RelayBlock[]): void {
  for (const block of blocks.filter((b) => b.id.endsWith("-observation"))) {
    const lines = block.text.split("\n");
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(line).toMatch(/^- /);
      expect(line.endsWith("?") || line.endsWith("？") || line.endsWith("؟")).toBe(
        true,
      );
    }
  }
}

function sourceTranslationEntriesForFrame(frameId: string): string[] {
  const md = loadFixture("obs_story_1.md").replace(/\r\n/g, "\n");
  const transSection = md.split("### Translation Questions")[1];
  expect(transSection).toBeDefined();
  const frameBlock = new RegExp(
    `####\\s+${frameId}\\s+[\\s\\S]*?(?=\\n####\\s+\\d{2}-\\d{2}\\s|$)`,
  ).exec(transSection);
  expect(frameBlock).not.toBeNull();
  const body = frameBlock![0].replace(/^####[^\n]*\n/, "").trim();
  return body
    .split(/\n\s*\n/)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

/** Story 1 with a leaky multi-line answer on frame 01-05; 01-06 stays well-formed. */
function storyWithLeakyFrame05(): string {
  const base = loadFixture("obs_story_1.md");
  // Match the fixture's own ending (CRLF under Windows autocrlf, LF in git/CI).
  const nl = base.includes("\r\n") ? "\r\n" : "\n";
  const nlRe = nl === "\r\n" ? "\\r\\n" : "\\n";
  const leaky = [
    "#### 01-05  ",
    "Q1?  ",
    "A1 line one  ",
    "A1 line two  ",
    "Q2?  ",
    "A2",
    "",
    "",
  ].join(nl);
  const pattern = new RegExp(
    [
      "#### 01-05  ",
      "What else did God create on the third day\\?  ",
      "On the third day, God also created trees and plants\\.",
      "",
      "What was God's response to the trees and plants he created on the third day\\?  ",
      "He said they were good\\.",
      "",
      "",
    ].join(nlRe),
  );
  const replaced = base.replace(pattern, leaky);
  expect(replaced).not.toBe(base);
  return replaced;
}

describe("fetch_obs_study_manual relay blocks", () => {
  beforeEach(() => {
    stubDcsFetch();
  });
  afterEach(() => {
    restoreFetch();
    vi.restoreAllMocks();
  });

  it("json, md and text return the same bt/relay blocks", async () => {
    const args = {
      reference: "1:5",
      language: "en",
      part: "full" as const,
    };
    const results = await Promise.all(
      (["json", "md", "text"] as const).map((format) =>
        fetchObsStudyManualTool.handler(
          { ...args, format },
          emptyEnv(),
          `relay-${format}`,
        ),
      ),
    );
    const relays = results.map(relayOf);
    expect(relays[0]).toBeDefined();
    expect(relays[0]!.length).toBeGreaterThan(0);
    expect(relays[1]).toEqual(relays[0]);
    expect(relays[2]).toEqual(relays[0]);
  });

  it("does not put bt/relay into structuredContent or content text", async () => {
    const result = await fetchObsStudyManualTool.handler(
      { reference: "1:5", language: "en", format: "json" },
      emptyEnv(),
      "relay-sc",
    );
    expect(relayOf(result)).toBeDefined();
    expect(result.structuredContent).not.toHaveProperty("bt/relay");
    const scMeta = result.structuredContent?._meta as
      | Record<string, unknown>
      | undefined;
    expect(scMeta).not.toHaveProperty("bt/relay");
    for (const block of result.content) {
      expect(block.text).not.toContain("bt/relay");
      expect(block.text).not.toContain("obs-en-01-05-observation");
    }
  });

  it("part=intro omits the bt/relay key", async () => {
    const result = await fetchObsStudyManualTool.handler(
      { reference: "1", language: "en", part: "intro", format: "json" },
      emptyEnv(),
      "relay-intro",
    );
    expect(result._meta).toBeUndefined();
  });

  it("not-available responses have no bt/relay", async () => {
    const result = await fetchObsStudyManualTool.handler(
      { reference: "1", language: "xx", format: "json" },
      emptyEnv(),
      "relay-na",
    );
    expect(result.structuredContent?.available).toBe(false);
    expect(result._meta).toBeUndefined();
  });

  it.each([
    { label: "part=full", args: { reference: "1", part: "full" as const } },
    {
      label: "part=movement1",
      args: { reference: "1", part: "movement1" as const },
    },
    { label: "movement=1", args: { reference: "1", movement: 1 } },
    {
      label: "section=observation",
      args: { reference: "1", section: "observation" as const },
    },
    {
      label: "section=translation",
      args: { reference: "1", section: "translation" as const },
    },
  ])(
    "include_answers true and false yield the same bt/relay ($label)",
    async ({ label, args }) => {
      const base = { language: "en", format: "json" as const, ...args };
      const withAnswers = await fetchObsStudyManualTool.handler(
        { ...base, include_answers: true },
        emptyEnv(),
        `relay-eq-true-${args.reference}`,
      );
      const withoutAnswers = await fetchObsStudyManualTool.handler(
        { ...base, include_answers: false },
        emptyEnv(),
        `relay-eq-false-${args.reference}`,
      );
      expect(relayOf(withoutAnswers)).toEqual(relayOf(withAnswers));
      const obs =
        relayOf(withoutAnswers)?.filter((b) => b.id.endsWith("-observation")) ??
        [];
      if (label !== "section=translation") {
        expect(obs.length).toBeGreaterThan(0);
      }
      expectQuestionOnlyObservationText(obs);
    },
  );

  it("section=translation with include_answers:false has no observation relay block", async () => {
    const result = await fetchObsStudyManualTool.handler(
      {
        reference: "1",
        language: "en",
        section: "translation",
        include_answers: false,
        format: "json",
      },
      emptyEnv(),
      "relay-trans-no-obs",
    );
    const relay = relayOf(result);
    if (relay === undefined) {
      expect(result._meta).toBeUndefined();
    } else {
      expect(relay).toEqual(expect.any(Array));
      expect(relay.some((b) => b.id.endsWith("-observation"))).toBe(false);
    }
  });

  it("frame-filtered reference yields the same relay for include_answers and only that frame", async () => {
    const args = {
      reference: "1:5",
      language: "en",
      part: "movement1" as const,
      format: "json" as const,
    };
    const withAnswers = await fetchObsStudyManualTool.handler(
      { ...args, include_answers: true },
      emptyEnv(),
      "relay-frame-true",
    );
    const withoutAnswers = await fetchObsStudyManualTool.handler(
      { ...args, include_answers: false },
      emptyEnv(),
      "relay-frame-false",
    );
    expect(relayOf(withoutAnswers)).toEqual(relayOf(withAnswers));
    const blocks = relayOf(withoutAnswers) ?? [];
    expect(blocks.map((b) => b.id)).toEqual([
      "obs-en-01-05-text",
      "obs-en-01-05-observation",
      "obs-en-01-05-translation-1",
    ]);
    for (const block of blocks) {
      expect(block.id).toMatch(/-01-05-/);
    }
  });

  it("movement1 1:1 emits one translation relay block per source term entry in order", async () => {
    const result = await fetchObsStudyManualTool.handler(
      {
        reference: "1:1",
        language: "en",
        part: "movement1",
        format: "json",
      },
      emptyEnv(),
      "relay-m1-translation-1-1",
    );
    const relay = relayOf(result) ?? [];
    expect(relay.map((b) => b.id)).toEqual([
      "obs-en-01-01-text",
      "obs-en-01-01-observation",
      "obs-en-01-01-translation-1",
      "obs-en-01-01-translation-2",
      "obs-en-01-01-translation-3",
      "obs-en-01-01-translation-4",
      "obs-en-01-01-translation-5",
    ]);
    const source = sourceTranslationEntriesForFrame("01-01");
    expect(source).toHaveLength(5);
    const translated = relay
      .filter((b) => b.id.includes("-translation-"))
      .map((b) => b.text);
    expect(translated).toEqual(source);
    expect(translated.join("\n\n")).toBe(source.join("\n\n"));
  });

  it("translation relay ids stay stable across movement1 aliases and include_answers values", async () => {
    const variants = [
      {
        label: "part movement1",
        args: { reference: "1:1", language: "en", part: "movement1" as const },
      },
      {
        label: "movement alias",
        args: { reference: "1:1", language: "en", movement: 1 },
      },
      {
        label: "section translation",
        args: { reference: "1:1", language: "en", section: "translation" as const },
      },
      {
        label: "frame in range",
        args: { reference: "1:1-2", language: "en", part: "movement1" as const },
      },
    ] as const;

    const expected = [
      "obs-en-01-01-translation-1",
      "obs-en-01-01-translation-2",
      "obs-en-01-01-translation-3",
      "obs-en-01-01-translation-4",
      "obs-en-01-01-translation-5",
    ];

    for (const variant of variants) {
      for (const include_answers of [true, false] as const) {
        const result = await fetchObsStudyManualTool.handler(
          {
            ...variant.args,
            include_answers,
            format: "json",
          },
          emptyEnv(),
          `relay-stable-${variant.label}-${include_answers ? "answers" : "no-answers"}`,
        );
        const ids =
          (relayOf(result) ?? [])
            .map((b) => b.id)
            .filter((id) => id.startsWith("obs-en-01-01-translation-")) ?? [];
        expect(ids, `${variant.label} ${include_answers}`).toEqual(expected);
      }
    }
  });

  it("movement1 with 1:1 includes frame text in payload, md/text, and relay before observation", async () => {
    const args = {
      reference: "1:1",
      language: "en",
      part: "movement1" as const,
    };
    const sentence = "This is how God made everything in the beginning.";

    const json = await fetchObsStudyManualTool.handler(
      { ...args, format: "json" },
      emptyEnv(),
      "relay-m1-1-1-json",
    );
    const payload = json.structuredContent as {
      frames: Array<{ id: string; text: string }>;
    };
    expect(payload.frames).toHaveLength(1);
    expect(payload.frames[0].id).toBe("01-01");
    expect(payload.frames[0].text).toContain(sentence);

    const relay = relayOf(json) ?? [];
    expect(relay.map((b) => b.id)).toEqual([
      "obs-en-01-01-text",
      "obs-en-01-01-observation",
      "obs-en-01-01-translation-1",
      "obs-en-01-01-translation-2",
      "obs-en-01-01-translation-3",
      "obs-en-01-01-translation-4",
      "obs-en-01-01-translation-5",
    ]);
    expect(relay[0].text).toBe(payload.frames[0].text);

    for (const format of ["md", "text"] as const) {
      const result = await fetchObsStudyManualTool.handler(
        { ...args, format },
        emptyEnv(),
        `relay-m1-1-1-${format}`,
      );
      const rendered = result.content[0]?.text ?? "";
      expect(rendered).toContain(sentence);
      expect(rendered).toContain("Translation Questions");
      expect(rendered.indexOf(sentence)).toBeLessThan(
        rendered.indexOf("Translation Questions"),
      );
    }
  });

  it("movement1 frame range 1:1-3 keeps frames in order and emits one text block per frame", async () => {
    const result = await fetchObsStudyManualTool.handler(
      {
        reference: "1:1-3",
        language: "en",
        part: "movement1",
        format: "json",
      },
      emptyEnv(),
      "relay-m1-1-3",
    );
    const payload = result.structuredContent as {
      frames: Array<{ id: string }>;
    };
    expect(payload.frames.map((f) => f.id)).toEqual(["01-01", "01-02", "01-03"]);

    const relay = relayOf(result) ?? [];
    expect(relay.filter((b) => b.id.endsWith("-text")).map((b) => b.id)).toEqual([
      "obs-en-01-01-text",
      "obs-en-01-02-text",
      "obs-en-01-03-text",
    ]);
  });

  it("section=translation with 1:2 includes frame text in payload, md, and relay", async () => {
    const json = await fetchObsStudyManualTool.handler(
      {
        reference: "1:2",
        language: "en",
        section: "translation",
        format: "json",
      },
      emptyEnv(),
      "relay-section-translation-1-2-json",
    );
    const payload = json.structuredContent as {
      frames: Array<{ id: string; text: string }>;
    };
    expect(payload.frames).toHaveLength(1);
    expect(payload.frames[0].id).toBe("01-02");
    expect(payload.frames[0].text.length).toBeGreaterThan(20);
    expect(payload.frames[0].text).toContain("Then God said");

    const md = await fetchObsStudyManualTool.handler(
      {
        reference: "1:2",
        language: "en",
        section: "translation",
        format: "md",
      },
      emptyEnv(),
      "relay-section-translation-1-2-md",
    );
    const mdText = md.content[0]?.text ?? "";
    expect(mdText).toContain(payload.frames[0].text);
    expect(mdText).toContain("Translation Questions");

    const relay = relayOf(json) ?? [];
    expect(relay.map((b) => b.id)).toContain("obs-en-01-02-text");
  });

  it("whole-story movement1 keeps frames empty and has no frame-text relay blocks", async () => {
    const result = await fetchObsStudyManualTool.handler(
      {
        reference: "1",
        language: "en",
        part: "movement1",
        format: "json",
      },
      emptyEnv(),
      "relay-m1-whole-story",
    );
    const payload = result.structuredContent as {
      frames: Array<{ id: string }>;
    };
    expect(payload.frames).toEqual([]);
    const relay = relayOf(result) ?? [];
    expect(relay.some((b) => b.id.endsWith("-text"))).toBe(false);
    expect(relay.some((b) => b.id.includes("-translation-"))).toBe(false);
  });

  it("movement2/drafting/checking/community/intro with 1:1 stay unchanged: no payload frames and no text relay", async () => {
    for (const part of [
      "movement2",
      "drafting",
      "checking",
      "community",
      "intro",
    ] as const) {
      const result = await fetchObsStudyManualTool.handler(
        {
          reference: "1:1",
          language: "en",
          part,
          format: "json",
        },
        emptyEnv(),
        `relay-no-text-${part}`,
      );
      const payload = result.structuredContent as {
        frames: Array<{ id: string }>;
      };
      expect(payload.frames, part).toEqual([]);
      const relay = relayOf(result) ?? [];
      expect(relay.some((b) => b.id.endsWith("-text")), part).toBe(false);
      expect(relay.some((b) => b.id.includes("-translation-")), part).toBe(false);
    }
  });

  it("non-English languages keep per-term translation ids with their language code", async () => {
    stubIndonesianDcsFetch();
    const result = await fetchObsStudyManualTool.handler(
      {
        reference: "1:1",
        language: "id",
        part: "movement1",
        format: "json",
      },
      emptyEnv(),
      "relay-id-translation-1-1",
    );
    const relay = relayOf(result) ?? [];
    expect(relay.some((b) => b.id === "obs-id-01-01-translation-1")).toBe(true);
    expect(relay.some((b) => b.id === "obs-id-01-01-translation-5")).toBe(true);
  });

  it("movement1 1:1 keeps frame text when include_answers=false", async () => {
    const result = await fetchObsStudyManualTool.handler(
      {
        reference: "1:1",
        language: "en",
        part: "movement1",
        include_answers: false,
        format: "json",
      },
      emptyEnv(),
      "relay-m1-1-1-no-answers",
    );
    const payload = result.structuredContent as {
      frames: Array<{ id: string; text: string }>;
    };
    expect(payload.frames).toHaveLength(1);
    expect(payload.frames[0].id).toBe("01-01");
    expect(payload.frames[0].text).toContain(
      "This is how God made everything in the beginning.",
    );
    const relay = relayOf(result) ?? [];
    expect(relay.map((b) => b.id)).toContain("obs-en-01-01-text");
  });

  it("include_answers:false on a leaky frame omits it but keeps a trusted frame in the same story", async () => {
    stubDcsFetch({
      storyMarkdownByRepo: { en_obs_tf: storyWithLeakyFrame05() },
    });
    const result = await fetchObsStudyManualTool.handler(
      {
        reference: "1",
        language: "en",
        part: "movement1",
        include_answers: false,
        format: "json",
      },
      emptyEnv(),
      "relay-leaky-story",
    );
    const blocks = relayOf(result) ?? [];
    expect(blocks.some((b) => b.id === "obs-en-01-05-observation")).toBe(
      false,
    );
    expect(blocks.some((b) => b.text.includes("A1 line two"))).toBe(false);
    expect(blocks.some((b) => b.id === "obs-en-01-06-observation")).toBe(true);
    expectQuestionOnlyObservationText(blocks);
  });

  it("include_answers:false content and structuredContent do not depend on relay blocks", async () => {
    const args = {
      reference: "1:5",
      language: "en",
      part: "movement1" as const,
      include_answers: false as const,
      format: "json" as const,
    };
    const real = await fetchObsStudyManualTool.handler(
      args,
      emptyEnv(),
      "relay-sc-real",
    );
    const spy = vi
      .spyOn(studyManualRelay, "buildStudyManualRelayBlocks")
      .mockReturnValue([]);
    const mocked = await fetchObsStudyManualTool.handler(
      args,
      emptyEnv(),
      "relay-sc-mock",
    );
    expect(mocked.content).toEqual(real.content);
    expect(mocked.structuredContent).toEqual(real.structuredContent);
    expect(relayOf(mocked)).toBeUndefined();
    expect(relayOf(real)?.length).toBeGreaterThan(0);
    spy.mockRestore();
  });
});

describe("fetch_obs_study_manual relay over registerTools", () => {
  let client: Client | undefined;

  beforeEach(async () => {
    stubDcsFetch();
    const server = new McpServer({ name: "obs-5m-relay-test", version: "0.0.0" });
    registerTools(server, () => emptyEnv() as Env);
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    const send = serverTransport.send.bind(serverTransport);
    serverTransport.send = (message, ...rest) =>
      send(JSON.parse(JSON.stringify(message)), ...rest);
    client = new Client({ name: "relay-client", version: "0.0.0" });
    await Promise.all([
      server.connect(serverTransport),
      client.connect(clientTransport),
    ]);
    await client.listTools();
  });

  afterEach(async () => {
    restoreFetch();
    await client?.close();
    client = undefined;
  });

  it("delivers top-level _meta bt/relay and keeps structuredContent valid", async () => {
    const result = await client!.callTool({
      name: "fetch_obs_study_manual",
      arguments: { reference: "1:5", language: "en", format: "json" },
    });
    expect(result.isError).toBeFalsy();
    const meta = (result as { _meta?: Record<string, unknown> })._meta;
    const blocks = meta?.["bt/relay"] as RelayBlock[] | undefined;
    expect(blocks).toBeDefined();
    expect(blocks!.some((b) => b.id === "obs-en-01-05-observation")).toBe(true);
    expect(blocks!.some((b) => b.id === "obs-en-01-05-text")).toBe(true);

    const sc = result.structuredContent as Record<string, unknown>;
    expect(sc).not.toHaveProperty("bt/relay");
    const shape = Object.fromEntries(
      Object.entries(fetchObsStudyManualTool.outputSchema!).map(([k, v]) => [
        k,
        v,
      ]),
    );
    const schema = z.object(shape).passthrough();
    expect(schema.safeParse(sc).success).toBe(true);
  });
});