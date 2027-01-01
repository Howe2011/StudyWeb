/**
 * Shared learning-outcome adapter for StudyWeb.
 *
 * Keeps two distinct pedagogical models cleanly separated while coordinating them:
 * 1. Adaptive Mastery (`updateAdaptiveRecord`) — cross-mode recall/stability tracking
 *    across MCQ, Fill-in-the-Blank, Active Recall, Monster Challenge, and Flashcards.
 * 2. Flashcard SRS (`applyFlashcardReview`) — SM-2/Leitner card scheduling used for
 *    explicit Flashcard reviews and surfacing missed items back into the due queue.
 *
 * Recognition-only MCQ passes never blindly award an "Easy" (4) Leitner jump.
 */

import {
  AdaptiveMemoryRecord,
  AdaptiveSource,
  AdaptiveStage,
  computeMasteryScore,
  makeAdaptiveItemKey,
  PracticeItemInput,
  updateAdaptiveRecord,
} from '../lib/adaptivePractice';
import { getCanonicalLearningItemId } from '../lib/practiceSync';
import { applyFlashcardReview } from '../lib/workspaceStore';
import type { QuizCardItem, StudyFlashcard } from '../types';

export type PracticeOutcomeFormat = 'mcq' | 'blank' | 'typed' | 'flashcard' | 'monster';

export interface CanonicalLearningItem {
  id: string;
  subjectId: string;
  sectionName: string;
  prompt: string;
  answer: string;
  mcqDeckId?: string;
  mcqCardId?: string;
  flashcardId?: string;
  flashcard?: StudyFlashcard;
  mcqCard?: QuizCardItem;
  source: 'linked' | 'mcq-only' | 'flashcard-only';
}

export interface PracticeOutcomeInput {
  correct: boolean;
  usedHint?: boolean;
  format: PracticeOutcomeFormat;
  source: AdaptiveSource;
  stageTested: AdaptiveStage;
  latencyMs?: number;
  sameSessionRepeat?: boolean;
  afterFeedback?: boolean;
  twoStep?: boolean;
  flashcardRating?: 1 | 2 | 3 | 4;
  subjectName?: string;
  section?: string;
  questionPreview?: string;
}

export interface PracticeOutcomeResult {
  adaptiveRecord: AdaptiveMemoryRecord;
  prevScore: number;
  nextScore: number;
  scoreDelta: number;
  prevStage: AdaptiveStage;
  nextStage: AdaptiveStage;
  shouldUpdateFlashcardSrs: boolean;
  derivedFlashcardRating: 1 | 2 | 3 | 4 | null;
  nextFlashcard: StudyFlashcard | null;
}

/**
 * Resolves the canonical adaptive key for a learning item.
 * Prefers stable explicit linkage (`learningItemId` / `sourceMcqDeckId`+`sourceMcqCardId`)
 * so renames or deck title collisions never corrupt mastery history, while preserving
 * backward compatibility with legacy text keys.
 */
export function makeLearningItemAdaptiveKey(item: {
  learningItemId?: string;
  sourceMcqDeckId?: string;
  sourceMcqCardId?: string;
  subjectName: string;
  section: string;
  question: string;
}): string {
  const canonicalId = getCanonicalLearningItemId({
    learningItemId: item.learningItemId,
    sourceMcqDeckId: item.sourceMcqDeckId,
    sourceMcqCardId: item.sourceMcqCardId,
  });
  if (canonicalId) return `item::${canonicalId}`;
  return makeAdaptiveItemKey(item.subjectName, item.section, item.question);
}

/**
 * Matches a PracticeItemInput to its corresponding StudyFlashcard using explicit
 * IDs first (`flashcardId`, `learningItemId`, `sourceMcqDeckId`+`sourceMcqCardId`),
 * only falling back to same-lineage question text when neither side declares a conflicting deck ID.
 */
export function resolveFlashcardForPracticeItem(
  flashcards: StudyFlashcard[],
  item: PracticeItemInput,
  normPlain: (s: string) => string
): StudyFlashcard | undefined {
  if (item.flashcardId) {
    const byId = flashcards.find((c) => c.id === item.flashcardId);
    if (byId) return byId;
  }

  const canonicalId = getCanonicalLearningItemId({
    learningItemId: item.learningItemId,
    sourceMcqDeckId: item.sourceMcqDeckId,
    sourceMcqCardId: item.sourceMcqCardId,
  });
  if (canonicalId) {
    const byCanonical = flashcards.find(
      (c) =>
        getCanonicalLearningItemId({
          learningItemId: c.learningItemId,
          sourceMcqDeckId: c.sourceMcqDeckId,
          sourceMcqCardId: c.sourceMcqCardId,
        }) === canonicalId
    );
    if (byCanonical) return byCanonical;
  }

  if (item.sourceMcqDeckId && item.sourceMcqCardId) {
    const byPair = flashcards.find(
      (c) =>
        c.sourceMcqDeckId === item.sourceMcqDeckId &&
        c.sourceMcqCardId === item.sourceMcqCardId
    );
    if (byPair) return byPair;
  }

  const qKey = normPlain(item.question);
  const secKey = item.section.trim().toLowerCase();
  const itemDeckId = item.sourceMcqDeckId?.trim();

  // Never cross-match into a flashcard explicitly owned by a different MCQ deck.
  const compatible = flashcards.filter((c) => {
    const cardDeckId = c.sourceMcqDeckId?.trim();
    if (itemDeckId && cardDeckId && itemDeckId !== cardDeckId) return false;
    return c.subjectId === item.subjectId;
  });

  const sameSection = compatible.find(
    (c) =>
      ((c.sectionName || 'Core Deck').trim() || 'Core Deck').toLowerCase() === secKey &&
      normPlain(c.q) === qKey
  );
  if (sameSection) return sameSection;

  // Fallback only when the flashcard isn't explicitly scoped to another deck
  if (!itemDeckId) {
    return compatible.find((c) => !c.sourceMcqDeckId && normPlain(c.q) === qKey);
  }

  return undefined;
}

/**
 * Builds the canonical list of unified learning items across MCQ cards and flashcards.
 * Combines records ONLY via explicit ID linkage (`learningItemId`, `sourceMcqDeckId`+`sourceMcqCardId`).
 * Standalone flashcards remain intact as `flashcard-only` items.
 */
export function buildUnifiedLearningItems(
  flashcards: StudyFlashcard[],
  mcqCards: QuizCardItem[] = []
): CanonicalLearningItem[] {
  const result: CanonicalLearningItem[] = [];
  const usedFlashcardIds = new Set<string>();
  const fcByLearningId = new Map<string, StudyFlashcard>();
  const fcBySourcePair = new Map<string, StudyFlashcard>();

  for (const fc of flashcards) {
    const lid = getCanonicalLearningItemId({
      learningItemId: fc.learningItemId,
      sourceMcqDeckId: fc.sourceMcqDeckId,
      sourceMcqCardId: fc.sourceMcqCardId,
    });
    if (lid) fcByLearningId.set(lid, fc);
    if (fc.sourceMcqDeckId && fc.sourceMcqCardId) {
      fcBySourcePair.set(`${fc.sourceMcqDeckId}::${fc.sourceMcqCardId}`, fc);
    }
  }

  for (const mc of mcqCards) {
    const canonicalId =
      getCanonicalLearningItemId({
        learningItemId: mc.learningItemId,
        deckId: mc.deckId,
        cardId: mc.id,
      }) || `mcq:${mc.deckId}:${mc.id}`;
    const matchedFc =
      fcByLearningId.get(canonicalId) ||
      fcBySourcePair.get(`${mc.deckId}::${mc.id}`);
    if (matchedFc) {
      usedFlashcardIds.add(matchedFc.id);
    }
    result.push({
      id: canonicalId,
      subjectId: matchedFc?.subjectId || '',
      sectionName: matchedFc?.sectionName || mc.section || 'Core Deck',
      prompt: mc.question,
      answer: mc.answer,
      mcqDeckId: mc.deckId,
      mcqCardId: mc.id,
      flashcardId: matchedFc?.id,
      flashcard: matchedFc,
      mcqCard: mc,
      source: matchedFc ? 'linked' : 'mcq-only',
    });
  }

  for (const fc of flashcards) {
    if (usedFlashcardIds.has(fc.id)) continue;
    const canonicalId =
      getCanonicalLearningItemId({
        learningItemId: fc.learningItemId,
        sourceMcqDeckId: fc.sourceMcqDeckId,
        sourceMcqCardId: fc.sourceMcqCardId,
      }) || `fc:${fc.id}`;
    result.push({
      id: canonicalId,
      subjectId: fc.subjectId || '',
      sectionName: fc.sectionName || 'Core Deck',
      prompt: fc.q,
      answer: fc.a,
      mcqDeckId: fc.sourceMcqDeckId,
      mcqCardId: fc.sourceMcqCardId,
      flashcardId: fc.id,
      flashcard: fc,
      source: 'flashcard-only',
    });
  }

  return result;
}

/**
 * Computes the honest Flashcard SRS rating (1..4) for a learning event, or null when
 * the activity should NOT alter Flashcard Leitner scheduling.
 *
 * - Explicit flashcard reviews always honor the learner's chosen rating (1..4).
 * - Missed items in any mode return `1` (Again) so weak cards resurface in Flashcards.
 * - Recognition-only MCQ passes cap at `3` (Good) — never `4` (Easy) — and same-session
 *   MCQ repeats cap at `2` (Hard) so passive repetition cannot inflate intervals.
 * - Blank / Active Recall / Monster passes return `4` only when graduated cleanly
 *   without hints or same-session repeats.
 */
export function deriveFlashcardSrsRating(params: {
  format: PracticeOutcomeFormat;
  source?: AdaptiveSource;
  passed: boolean;
  mastered?: boolean;
  usedHint?: boolean;
  sameSessionRepeat?: boolean;
  afterFeedback?: boolean;
  explicitRating?: 1 | 2 | 3 | 4;
}): 1 | 2 | 3 | 4 | null {
  const isFlashcardReview = params.source === 'flashcards' || params.format === 'flashcard';

  if (isFlashcardReview && params.explicitRating) {
    return params.explicitRating;
  }

  if (!params.passed) {
    return 1;
  }

  if (params.usedHint || params.afterFeedback) {
    return 2;
  }

  // Recognition-only MCQ should never jump a card directly to Easy (4),
  // and repeated same-session MCQ hits stay conservative at Hard (2).
  if (params.format === 'mcq') {
    if (params.sameSessionRepeat) return 2;
    return params.explicitRating && params.explicitRating < 3 ? params.explicitRating : 3;
  }

  // Same-session repeats shouldn't fast-track Leitner intervals to Easy either.
  if (params.sameSessionRepeat) {
    return 3;
  }

  if (params.mastered) {
    return 4;
  }

  return 3;
}

/**
 * Unified entry point for recording a study attempt against both Adaptive Mastery
 * and (when appropriate) Flashcard SRS without conflating the two data models.
 */
export function recordPracticeOutcome(params: {
  key: string;
  prevAdaptive?: AdaptiveMemoryRecord;
  flashcard?: StudyFlashcard | null;
  outcome: PracticeOutcomeInput;
  nowMs?: number;
}): PracticeOutcomeResult {
  const { key, prevAdaptive, flashcard, outcome, nowMs } = params;
  const prevStage: AdaptiveStage = prevAdaptive?.stage ?? 1;
  const prevScore = computeMasteryScore(prevAdaptive, flashcard?.box);

  let adaptiveRecord = updateAdaptiveRecord(prevAdaptive, key, {
    correct: outcome.correct,
    usedHint: outcome.usedHint,
    stageTested: outcome.stageTested,
    latencyMs: outcome.latencyMs ?? 0,
    flashcardBox: flashcard?.box,
    flashcardReps: flashcard?.reps,
    flashcardIntervalDays: flashcard?.intervalDays,
    sameSessionRepeat: outcome.sameSessionRepeat,
    afterFeedback: outcome.afterFeedback,
    source: outcome.source,
    twoStep: outcome.twoStep,
    subjectName: outcome.subjectName,
    section: outcome.section,
    questionPreview: outcome.questionPreview,
    nowMs,
  });

  // A single recognition-only MCQ pass must never permanently master an item.
  if (
    outcome.format === 'mcq' &&
    outcome.correct &&
    (prevAdaptive?.reps ?? 0) === 0 &&
    adaptiveRecord.stage >= 4
  ) {
    adaptiveRecord = {
      ...adaptiveRecord,
      stage: 2,
      score: Math.min(adaptiveRecord.score ?? 50, 55),
    };
  }

  const nextStage = adaptiveRecord.stage;
  const nextScore = computeMasteryScore(adaptiveRecord, flashcard?.box);

  const derivedFlashcardRating = deriveFlashcardSrsRating({
    format: outcome.format,
    source: outcome.source,
    passed: outcome.correct,
    mastered: adaptiveRecord.stage >= 4 && outcome.correct && !outcome.usedHint,
    usedHint: outcome.usedHint,
    sameSessionRepeat: outcome.sameSessionRepeat,
    afterFeedback: outcome.afterFeedback,
    explicitRating: outcome.flashcardRating,
  });

  const shouldUpdateFlashcardSrs = Boolean(flashcard && derivedFlashcardRating !== null);
  const nextFlashcard =
    flashcard && derivedFlashcardRating !== null
      ? applyFlashcardReview(flashcard, derivedFlashcardRating)
      : null;

  return {
    adaptiveRecord,
    prevScore,
    nextScore,
    scoreDelta: nextScore - prevScore,
    prevStage,
    nextStage,
    shouldUpdateFlashcardSrs,
    derivedFlashcardRating,
    nextFlashcard,
  };
}
