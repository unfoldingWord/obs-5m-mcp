/**
 * Verbatim relay blocks for fetch_obs_study_manual (bt-servant-worker#462).
 * Built from the study-manual payload so md/text (no movements in data) still
 * get the same blocks as json.
 */

import type { StudyManualPayload } from "./studyManual.js";

export interface RelayBlock {
  id: string;
  text: string;
}

const RELAY_ID = /^[A-Za-z0-9._-]{1,128}$/;
const QUESTION_MARK = /[?？؟]$/;
const HTML_COMMENT = /<!--[\s\S]*?-->/g;

/** One paragraph break between the bold term heading and its guidance (relay transport). */
export function formatTranslationRelayText(
  term: string,
  guidance: string,
): string | null {
  const head = term.trim();
  const body = guidance.replace(HTML_COMMENT, "").trim();
  if (!head || !body) return null;
  return `**${head}**\n\n${body}`;
}

type ObsItem = { question: string; answer?: string };
type TranslationTerm = { term: string; guidance: string };

function relayId(
  language: string,
  frameId: string,
  kind: "text" | "observation" | "translation",
  position?: number,
): string | null {
  const suffix =
    kind === "translation" ? `translation-${position ?? 0}` : kind;
  const id = `obs-${language}-${frameId}-${suffix}`;
  return RELAY_ID.test(id) ? id : null;
}

/**
 * Keep source wording verbatim from the parsed term/guidance pair.
 * If one entry is malformed (missing term or guidance), skip that frame block
 * to avoid fabricating a partial relay id sequence.
 */
function translationEntries(terms: TranslationTerm[]): string[] | null {
  if (terms.length === 0) return null;
  const out: string[] = [];
  for (const term of terms) {
    const block = formatTranslationRelayText(term.term, term.guidance);
    if (!block) return null;
    out.push(block);
  }
  return out;
}

/**
 * Trust a frame only when every item still looks like a real Q/A pair.
 * Multi-line answers make parseFrameQaBlocks promote answer lines to
 * `question`, so those frames must not become relay blocks.
 */
export function isTrustedObservation(items: ObsItem[]): boolean {
  if (items.length === 0) return false;
  return items.every((item) => {
    const question = item.question.trim();
    const answer = item.answer?.trim() ?? "";
    return answer.length > 0 && QUESTION_MARK.test(question);
  });
}

export interface StudyManualRelayOptions {
  /**
   * Parsed movements that still carry answers (before include_answers stripping).
   * Trust and observation block text come from here when set; the client payload
   * may have answers removed and must not be used for the trust decision.
   */
  trustMovements?: StudyManualPayload["movements"];
}

/**
 * Observation and frame-text blocks for the worker relay path.
 * Order: story order; for the same frame, text before observation.
 * Omit a block when its id would be invalid (e.g. a language code with spaces).
 */
export function buildStudyManualRelayBlocks(
  payload: StudyManualPayload,
  options?: StudyManualRelayOptions,
): RelayBlock[] {
  const language = payload.language;
  const wantText = payload.frames.length > 0;
  const wantTranslation = payload.frame !== null && payload.frame > 0;

  // Prefer the answer-bearing source so include_answers:false still relays.
  const observationMovements = options?.trustMovements ?? payload.movements;
  const translationMovements = options?.trustMovements ?? payload.movements;

  const obsByFrame = new Map<string, ObsItem[]>();
  for (const m of observationMovements) {
    if (m.id !== 1 || !m.observation) continue;
    for (const block of m.observation) {
      if (block.items.length === 0) continue;
      const prev = obsByFrame.get(block.frameId);
      obsByFrame.set(
        block.frameId,
        prev ? [...prev, ...block.items] : [...block.items],
      );
    }
  }

  const translationByFrame = new Map<string, string[]>();
  const rejectedTranslationFrames = new Set<string>();
  for (const m of translationMovements) {
    if (m.id !== 1 || !m.translation) continue;
    for (const block of m.translation) {
      if (rejectedTranslationFrames.has(block.frameId)) continue;
      const entries = translationEntries(block.terms);
      if (!entries?.length) {
        rejectedTranslationFrames.add(block.frameId);
        translationByFrame.delete(block.frameId);
        continue;
      }
      const prev = translationByFrame.get(block.frameId);
      translationByFrame.set(
        block.frameId,
        prev ? [...prev, ...entries] : [...entries],
      );
    }
  }

  const blocks: RelayBlock[] = [];
  const seenObs = new Set<string>();
  const seenText = new Set<string>();
  const seenTranslation = new Set<string>();

  const pushText = (frameId: string, text: string) => {
    if (!wantText) return;
    if (!text.trim()) return;
    const id = relayId(language, frameId, "text");
    if (!id || seenText.has(id)) return;
    seenText.add(id);
    blocks.push({ id, text });
  };

  const pushObs = (frameId: string) => {
    const items = obsByFrame.get(frameId);
    if (!items?.length || seenObs.has(frameId)) return;
    if (!isTrustedObservation(items)) return;
    const id = relayId(language, frameId, "observation");
    if (!id) return;
    seenObs.add(frameId);
    blocks.push({
      id,
      text: items.map((item) => `- ${item.question}`).join("\n"),
    });
  };

  const pushTranslation = (frameId: string) => {
    if (!wantTranslation) return;
    const entries = translationByFrame.get(frameId);
    if (!entries?.length) return;
    for (let i = 0; i < entries.length; i += 1) {
      const id = relayId(language, frameId, "translation", i + 1);
      if (!id || seenTranslation.has(id)) continue;
      seenTranslation.add(id);
      blocks.push({ id, text: entries[i] });
    }
  };

  if (wantText) {
    for (const frame of payload.frames) {
      pushText(frame.id, frame.text);
      pushObs(frame.id);
      pushTranslation(frame.id);
    }
  }

  // Observation without a frame in payload.frames (e.g. whole-story movement1).
  for (const frameId of obsByFrame.keys()) {
    pushObs(frameId);
  }

  return blocks;
}
