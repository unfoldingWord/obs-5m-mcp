import { describe, expect, it } from "vitest";
import { parseObsTfReference } from "../../src/content/obsTfReference.js";
import {
  buildStudyManualPayload,
  type StudyManualPayload,
} from "../../src/content/studyManual.js";
import {
  buildStudyManualRelayBlocks,
  formatTranslationRelayText,
  type RelayBlock,
} from "../../src/content/studyManualRelay.js";
import { loadStory1 } from "../fixtures/loadStory1.js";

const DISTINCTIVE_ANSWER = "DISTINCTIVE_ANSWER_NEVER_IN_RELAY_ζύγος";

function syntheticPayload(
  overrides: Partial<StudyManualPayload> = {},
): StudyManualPayload {
  const base = buildStudyManualPayload(loadStory1(), {
    ref: parseObsTfReference("1:5")!,
    part: "full",
  });
  return {
    ...base,
    frames: [
      {
        id: "01-05",
        index: 5,
        imageRef: "image6.jpeg",
        text: "On the third day God created trees and plants — café, naïve, «guillemets».",
      },
    ],
    movements: [
      {
        id: 1,
        title: "Biblical Interpretation",
        observation: [
          {
            frameId: "01-05",
            items: [
              {
                question: "¿Qué creó Dios el tercer día?",
                answer: DISTINCTIVE_ANSWER,
              },
              {
                question: 'He said, "Let the earth produce…"?',
                answer: `${DISTINCTIVE_ANSWER}-2`,
              },
            ],
          },
        ],
      },
    ],
    ...overrides,
  };
}

describe("formatTranslationRelayText", () => {
  it("gains one byte vs the previous single-space separator", () => {
    const term = "God";
    const guidance =
      "The term **God** refers to the eternal being who created the universe out of nothing.";
    const prior = `**${term}** ${guidance}`;
    const next = formatTranslationRelayText(term, guidance)!;
    expect(next.length - prior.length).toBe(1);
    expect(next).toBe(`**${term}**\n\n${guidance}`);
  });

  it("gains two bytes vs the previous glued punctuation separator", () => {
    const term = "Aku akan menjadi Allah mereka";
    const guidance = ". Ini berarti Allah akan menyertai umat-Nya.";
    const prior = `**${term}**${guidance}`;
    const next = formatTranslationRelayText(term, guidance)!;
    expect(next.length - prior.length).toBe(2);
    expect(next).toBe(`**${term}**\n\n${guidance}`);
  });
});

describe("buildStudyManualRelayBlocks", () => {
  it("omits every answer string from observation block text", () => {
    const blocks = buildStudyManualRelayBlocks(syntheticPayload());
    const obs = blocks.find((b) => b.id.endsWith("-observation"));
    expect(obs).toBeDefined();
    expect(obs!.text).not.toContain(DISTINCTIVE_ANSWER);
    expect(obs!.text).not.toContain(`${DISTINCTIVE_ANSWER}-2`);
  });

  it("keeps each question and frame text byte-identical, including non-ASCII", () => {
    const payload = syntheticPayload();
    const blocks = buildStudyManualRelayBlocks(payload);
    const text = blocks.find((b) => b.id === "obs-en-01-05-text");
    const obs = blocks.find((b) => b.id === "obs-en-01-05-observation");
    expect(text!.text).toBe(payload.frames[0].text);
    expect(obs!.text).toBe(
      [
        "- ¿Qué creó Dios el tercer día?",
        '- He said, "Let the earth produce…"?',
      ].join("\n"),
    );
  });

  it("emits stable unique ids; whole story has one observation block per framed questions", () => {
    const payload = buildStudyManualPayload(loadStory1(), {
      ref: parseObsTfReference("1")!,
      part: "full",
    });
    const blocks = buildStudyManualRelayBlocks(payload);
    const ids = blocks.map((b) => b.id);
    expect(new Set(ids).size).toBe(ids.length);
    const obsIds = ids.filter((id) => id.endsWith("-observation"));
    expect(obsIds).toHaveLength(16);
    expect(obsIds[0]).toBe("obs-en-01-01-observation");
    expect(obsIds[15]).toBe("obs-en-01-16-observation");
    for (const id of ids) {
      expect(id).toMatch(/^[A-Za-z0-9._-]{1,128}$/);
    }
  });

  it("orders story order with text before observation for the same frame", () => {
    const blocks = buildStudyManualRelayBlocks(
      syntheticPayload({
        movements: [
          {
            id: 1,
            title: "Biblical Interpretation",
            observation: [
              {
                frameId: "01-05",
                items: [
                  {
                    question: "What else did God create?",
                    answer: DISTINCTIVE_ANSWER,
                  },
                ],
              },
            ],
            translation: [
              {
                frameId: "01-05",
                terms: [
                  {
                    term: "trees and plants",
                    guidance:
                      "How would you say **trees and plants** in your language?",
                  },
                ],
              },
            ],
          },
        ],
      }),
    );
    expect(blocks.map((b) => b.id)).toEqual([
      "obs-en-01-05-text",
      "obs-en-01-05-observation",
      "obs-en-01-05-translation-1",
    ]);
  });

  it("uses one translation block per term and keeps markdown emphasis", () => {
    const payload = syntheticPayload({
      movements: [
        {
          id: 1,
          title: "Biblical Interpretation",
          observation: [],
          translation: [
            {
              frameId: "01-05",
              terms: [
                { term: "term one", guidance: "First **guidance** sentence." },
                { term: "term two", guidance: "Second sentence?" },
              ],
            },
          ],
        },
      ],
    });
    const blocks = buildStudyManualRelayBlocks(payload).filter((b) =>
      b.id.includes("-translation-"),
    );
    expect(blocks.map((b) => b.id)).toEqual([
      "obs-en-01-05-translation-1",
      "obs-en-01-05-translation-2",
    ]);
    expect(blocks.map((b) => b.text)).toEqual([
      "**term one**\n\nFirst **guidance** sentence.",
      "**term two**\n\nSecond sentence?",
    ]);
  });

  it("keeps source punctuation when guidance starts with punctuation", () => {
    const payload = syntheticPayload({
      movements: [
        {
          id: 1,
          title: "Biblical Interpretation",
          observation: [],
          translation: [
            {
              frameId: "01-05",
              terms: [{ term: "Aku akan menjadi Allah mereka", guidance: ". Ini berarti Allah akan menyertai umat-Nya." }],
            },
          ],
        },
      ],
    });
    const blocks = buildStudyManualRelayBlocks(payload).filter((b) =>
      b.id.includes("-translation-"),
    );
    expect(blocks).toHaveLength(1);
    expect(blocks[0].text).toBe(
      "**Aku akan menjadi Allah mereka**\n\n. Ini berarti Allah akan menyertai umat-Nya.",
    );
  });

  it("strips html comments from translation guidance", () => {
    const payload = syntheticPayload({
      movements: [
        {
          id: 1,
          title: "Biblical Interpretation",
          observation: [],
          translation: [
            {
              frameId: "01-05",
              terms: [{ term: "made it holy", guidance: "God set it apart.\n\n<!-- page break -->" }],
            },
          ],
        },
      ],
    });
    const blocks = buildStudyManualRelayBlocks(payload).filter((b) =>
      b.id.includes("-translation-"),
    );
    expect(blocks).toHaveLength(1);
    expect(blocks[0].text).toBe("**made it holy**\n\nGod set it apart.");
    expect(blocks[0].text).not.toContain("<!--");
  });

  it("omits translation relay for a frame when any term entry is malformed", () => {
    const payload = syntheticPayload({
      movements: [
        {
          id: 1,
          title: "Biblical Interpretation",
          observation: [],
          translation: [
            {
              frameId: "01-05",
              terms: [
                { term: "valid", guidance: "Valid guidance." },
                { term: "", guidance: "Missing term must reject frame block." },
              ],
            },
          ],
        },
      ],
    });
    const blocks = buildStudyManualRelayBlocks(payload);
    expect(blocks.some((b) => b.id.includes("-translation-"))).toBe(false);
  });

  it("omits all translation relay entries for a duplicated frame when one duplicate block is malformed", () => {
    const payload = syntheticPayload({
      movements: [
        {
          id: 1,
          title: "Biblical Interpretation",
          observation: [],
          translation: [
            {
              frameId: "01-05",
              terms: [{ term: "valid", guidance: "Valid guidance." }],
            },
            {
              frameId: "01-05",
              terms: [{ term: "", guidance: "Malformed duplicate must reject frame." }],
            },
          ],
        },
      ],
    });
    const blocks = buildStudyManualRelayBlocks(payload);
    expect(blocks.some((b) => b.id.includes("-translation-"))).toBe(false);
  });

  it("part=movement1 yields observation blocks only", () => {
    const payload = buildStudyManualPayload(loadStory1(), {
      ref: parseObsTfReference("1")!,
      part: "movement1",
    });
    const blocks = buildStudyManualRelayBlocks(payload);
    expect(blocks.length).toBeGreaterThan(0);
    expect(blocks.every((b) => b.id.endsWith("-observation"))).toBe(true);
  });

  it("part=frames yields text blocks only", () => {
    const payload = buildStudyManualPayload(loadStory1(), {
      ref: parseObsTfReference("1")!,
      part: "frames",
    });
    const blocks = buildStudyManualRelayBlocks(payload);
    expect(blocks).toHaveLength(16);
    expect(blocks.every((b) => b.id.endsWith("-text"))).toBe(true);
    expect(blocks[0].text).toBe(payload.frames[0].text);
  });

  it("part=intro yields no blocks", () => {
    const payload = buildStudyManualPayload(loadStory1(), {
      ref: parseObsTfReference("1")!,
      part: "intro",
    });
    expect(buildStudyManualRelayBlocks(payload)).toEqual([]);
  });

  it("skips a block when the language would break the id pattern", () => {
    const blocks = buildStudyManualRelayBlocks(
      syntheticPayload({ language: "en bad" }),
    );
    expect(blocks).toEqual([]);
  });

  it("skips a frame with no observation questions", () => {
    const payload = syntheticPayload({
      frames: [
        {
          id: "01-03",
          index: 3,
          imageRef: "x.jpeg",
          text: "Sky only.",
        },
      ],
      movements: [
        {
          id: 1,
          title: "Biblical Interpretation",
          observation: [{ frameId: "01-03", items: [] }],
        },
      ],
      part: "full",
    });
    const blocks = buildStudyManualRelayBlocks(payload);
    expect(blocks.map((b: RelayBlock) => b.id)).toEqual(["obs-en-01-03-text"]);
  });

  it("omits observation when multi-line answers would leak as questions", () => {
    // Same pairing parseFrameQaBlocks would make from:
    // Q1?\nA1 line one\nA1 line two\nQ2?\nA2
    const payload = syntheticPayload({
      movements: [
        {
          id: 1,
          title: "Biblical Interpretation",
          observation: [
            {
              frameId: "01-05",
              items: [
                { question: "Q1?", answer: "A1 line one" },
                { question: "A1 line two", answer: "Q2?" },
                { question: "A2", answer: "" },
              ],
            },
          ],
        },
      ],
    });
    const blocks = buildStudyManualRelayBlocks(payload);
    expect(blocks.find((b) => b.id.endsWith("-observation"))).toBeUndefined();
    expect(blocks.map((b) => b.id)).toEqual(["obs-en-01-05-text"]);
    expect(blocks.some((b) => b.text.includes("A1 line two"))).toBe(false);
  });

  it("omits observation when a question has no answer", () => {
    const payload = syntheticPayload({
      movements: [
        {
          id: 1,
          title: "Biblical Interpretation",
          observation: [
            {
              frameId: "01-05",
              items: [{ question: "What did God create?", answer: "" }],
            },
          ],
        },
      ],
    });
    const blocks = buildStudyManualRelayBlocks(payload);
    expect(blocks.find((b) => b.id.endsWith("-observation"))).toBeUndefined();
  });

  it("merges repeated frame headers then applies the trust guard", () => {
    const payload = syntheticPayload({
      movements: [
        {
          id: 1,
          title: "Biblical Interpretation",
          observation: [
            {
              frameId: "01-05",
              items: [
                {
                  question: "¿Qué creó Dios el tercer día?",
                  answer: DISTINCTIVE_ANSWER,
                },
              ],
            },
            {
              frameId: "01-05",
              items: [
                {
                  question: 'He said, "Let the earth produce…"?',
                  answer: `${DISTINCTIVE_ANSWER}-2`,
                },
              ],
            },
          ],
        },
      ],
    });
    const obs = buildStudyManualRelayBlocks(payload).find((b) =>
      b.id.endsWith("-observation"),
    );
    expect(obs!.text).toBe(
      [
        "- ¿Qué creó Dios el tercer día?",
        '- He said, "Let the earth produce…"?',
      ].join("\n"),
    );
  });

  it("keeps the first text block when the same frame id repeats", () => {
    const payload = syntheticPayload({
      frames: [
        {
          id: "01-05",
          index: 5,
          imageRef: "a.jpeg",
          text: "First copy of the frame text.",
        },
        {
          id: "01-05",
          index: 5,
          imageRef: "b.jpeg",
          text: "Second copy must not replace the first.",
        },
      ],
      movements: [
        {
          id: 1,
          title: "Biblical Interpretation",
          observation: [],
        },
      ],
    });
    const textBlocks = buildStudyManualRelayBlocks(payload).filter((b) =>
      b.id.endsWith("-text"),
    );
    expect(textBlocks).toHaveLength(1);
    expect(textBlocks[0].text).toBe("First copy of the frame text.");
  });

  it("uses payload.language for ids, not a request override", () => {
    const payload = syntheticPayload({ language: "id" });
    const blocks = buildStudyManualRelayBlocks(payload);
    expect(blocks.map((b) => b.id)).toEqual([
      "obs-id-01-05-text",
      "obs-id-01-05-observation",
    ]);
  });

  it("skips a frame whose text is empty or only whitespace", () => {
    const payload = syntheticPayload({
      frames: [
        {
          id: "01-05",
          index: 5,
          imageRef: "x.jpeg",
          text: "   \n\t  ",
        },
      ],
      movements: [
        {
          id: 1,
          title: "Biblical Interpretation",
          observation: [
            {
              frameId: "01-05",
              items: [
                {
                  question: "¿Qué creó Dios el tercer día?",
                  answer: DISTINCTIVE_ANSWER,
                },
              ],
            },
          ],
        },
      ],
    });
    const blocks = buildStudyManualRelayBlocks(payload);
    expect(blocks.map((b) => b.id)).toEqual(["obs-en-01-05-observation"]);
  });

  it("trusts from source movements when the payload stripped answers", () => {
    const trusted = syntheticPayload({ includeAnswers: true });
    const stripped = syntheticPayload({
      includeAnswers: false,
      movements: [
        {
          id: 1,
          title: "Biblical Interpretation",
          observation: [
            {
              frameId: "01-05",
              items: [
                { question: "¿Qué creó Dios el tercer día?" },
                { question: 'He said, "Let the earth produce…"?' },
              ],
            },
          ],
        },
      ],
    });
    // Without a trust source, stripped answers make the guard reject the frame.
    expect(
      buildStudyManualRelayBlocks(stripped).find((b) =>
        b.id.endsWith("-observation"),
      ),
    ).toBeUndefined();

    const withTrust = buildStudyManualRelayBlocks(stripped, {
      trustMovements: trusted.movements,
    });
    const withAnswers = buildStudyManualRelayBlocks(trusted);
    expect(withTrust.find((b) => b.id.endsWith("-observation"))).toEqual(
      withAnswers.find((b) => b.id.endsWith("-observation")),
    );
    expect(withTrust.find((b) => b.id.endsWith("-observation"))!.text).not.toContain(
      DISTINCTIVE_ANSWER,
    );
  });

  it("include_answers-stripped multi-line fixture still yields no observation block", () => {
    const leaky = [
      { question: "Q1?", answer: "A1 line one" },
      { question: "A1 line two", answer: "Q2?" },
      { question: "A2", answer: "" },
    ];
    const trustedSource = syntheticPayload({
      includeAnswers: true,
      movements: [
        {
          id: 1,
          title: "Biblical Interpretation",
          observation: [{ frameId: "01-05", items: leaky }],
        },
      ],
    });
    const stripped = syntheticPayload({
      includeAnswers: false,
      movements: [
        {
          id: 1,
          title: "Biblical Interpretation",
          observation: [
            {
              frameId: "01-05",
              items: leaky.map((i) => ({ question: i.question })),
            },
          ],
        },
      ],
    });
    const blocks = buildStudyManualRelayBlocks(stripped, {
      trustMovements: trustedSource.movements,
    });
    expect(blocks.find((b) => b.id.endsWith("-observation"))).toBeUndefined();
    expect(blocks.some((b) => b.text.includes("A1 line two"))).toBe(false);
  });
});
