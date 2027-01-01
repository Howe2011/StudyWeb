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
  updateAdaptiveRecord,
} from '../lib/adaptivePractice';
import { applyFlashcardReview } from '../lib/workspaceStore';
import type { StudyFlashcard } from '../types';

export type PracticeOutcomeFormat = 'mcq' | 'blank' | 'typed' | 'flashcard' | 'monster';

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
 * Computes the honest Flashcard SRS rating (1..4) for a learning event, or null when
 * the activity should NOT alter Flashcard Leitner scheduling.
 *
 * - Explicit flashcard reviews always honor the learner's chosen rating (1..4).
 * - Missed items in any mode return `1` (Again) so weak cards resurface in Flashcards.
 * - Recognition-only MCQ passes cap at `3` (Good) — never `4` (Easy) — so passive
 *   multiple-choice hits cannot over-inflate spaced-repetition flashcard intervals.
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

  // Recognition-only MCQ should never jump a card directly to Easy (4).
  if (params.format === 'mcq') {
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

  const adaptiveRecord = updateAdaptiveRecord(prevAdaptive, key, {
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
