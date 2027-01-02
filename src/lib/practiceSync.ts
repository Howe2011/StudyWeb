import { stripInlineRichTags } from './inlineRichText';
import { normalizeForFastCheck, smartSemanticFallbackCheck, stemToken } from './quizGrader';
import { makeId } from './workspaceStore';
import { StudyFlashcard, StudySubject, WorkspaceData } from '../types';

const SUBJECT_PALETTE = ['#2563eb', '#16a34a', '#9333ea', '#d97706', '#e11d48', '#0891b2'];

export function getCanonicalLearningItemId(item: {
  learningItemId?: string;
  sourceMcqDeckId?: string;
  sourceMcqCardId?: string;
  deckId?: string;
  cardId?: string;
  id?: string;
}): string | undefined {
  const explicit = item.learningItemId?.trim();
  if (explicit) return explicit;
  const deckId = (item.sourceMcqDeckId || item.deckId || '').trim();
  const cardId = (item.sourceMcqCardId || item.cardId || '').trim();
  if (deckId && cardId) return `li:${deckId}:${cardId}`;
  return undefined;
}

export interface McqSyncCardAssignment {
  index: number;
  sourceMcqCardId: string;
  learningItemId: string;
}

export interface SyncMcqToFlashcardsResult {
  workspace: WorkspaceData;
  addedCount: number;
  updatedCount: number;
  conflictCount: number;
  subjectId: string;
  cardAssignments: McqSyncCardAssignment[];
}

function hasUserDivergedFromSnapshot(fc: StudyFlashcard): boolean {
  if (fc.userEdited) return true;
  if (
    fc.sourceQuestionSnapshot !== undefined &&
    fc.sourceAnswerSnapshot !== undefined &&
    (fc.q !== fc.sourceQuestionSnapshot || fc.a !== fc.sourceAnswerSnapshot)
  ) {
    return true;
  }
  return false;
}

/**
 * Automatically converts saved or imported Multiple Choice Quiz questions into
 * linked Flashcards (Q = question prompt, A = correct answer) in the matching Subject and Deck.
 *
 * Guarantees:
 * - Idempotent: repeated sync never duplicates cards.
 * - Update-aware: editing MCQ question/answer updates linked flashcards unless manually diverged.
 * - Identity-preserving: never uses array-index fallback IDs (`:q${i}`) or breaks `learningItemId`.
 * - History-preserving: never resets SRS scheduling fields (`box`, `dueAt`, `ease`, `intervalDays`,
 *   `reps`, `lapses`, `lastReviewedAt`, `flagged`, `createdAt`).
 * - Safe with manual edits: marks `sourceSyncConflict` instead of clobbering user-edited cards.
 */
export function syncMcqToFlashcards(
  prev: WorkspaceData,
  params: {
    subjectName: string;
    deckTitle: string;
    deckId?: string;
    cards: Array<{
      id?: string;
      cardId?: string;
      learningItemId?: string;
      question: string;
      answer: string;
      options?: string[];
      correctIndex?: number;
    }>;
  }
): SyncMcqToFlashcardsResult {
  const rawSubj = (params.subjectName || '').trim();
  const isUncat = !rawSubj || rawSubj.toLowerCase() === 'uncategorized';
  const cleanSubjectName = isUncat ? '' : rawSubj;
  const cleanDeckTitle = (params.deckTitle || 'Imported Quiz').trim() || 'Imported Quiz';
  const cleanDeckId = params.deckId?.trim() || undefined;
  const nowIso = new Date().toISOString();
  const nowTs = Date.now();

  let targetSubj: StudySubject | undefined = isUncat
    ? undefined
    : prev.subjects.find(
        (s) => s.name.trim().toLowerCase() === cleanSubjectName.toLowerCase()
      );
  const nextSubjects = [...prev.subjects];

  if (!isUncat && !targetSubj) {
    targetSubj = {
      id: makeId('subj'),
      name: cleanSubjectName,
      examBoard: 'Revision',
      color: SUBJECT_PALETTE[nextSubjects.length % SUBJECT_PALETTE.length],
      examDate: '',
      weight: 2,
      createdAt: nowIso,
    };
    nextSubjects.push(targetSubj);
  }

  const targetSubjId = isUncat ? '' : targetSubj!.id;

  const fcIndexByLearningItemId = new Map<string, number>();
  const fcIndexBySourcePair = new Map<string, number>();
  const fcIndexByLineageQuestion = new Map<string, number>();
  const nextFlashcards = [...prev.flashcards];

  for (let idx = 0; idx < nextFlashcards.length; idx += 1) {
    const fc = nextFlashcards[idx];
    const lid = fc.learningItemId?.trim();
    if (lid) {
      fcIndexByLearningItemId.set(lid, idx);
    }
    const fcDeckId = fc.sourceMcqDeckId?.trim();
    const fcCardId = fc.sourceMcqCardId?.trim();
    if (fcDeckId && fcCardId) {
      fcIndexBySourcePair.set(`${fcDeckId}::${fcCardId}`, idx);
    }
    // Only consider question-text match within the same deck lineage so two unrelated
    // decks sharing a title never collide or suppress derived cards.
    const sameSubject = (fc.subjectId || '').trim() === targetSubjId;
    const sameSection =
      (fc.sectionName || 'Core Deck').trim().toLowerCase() === cleanDeckTitle.toLowerCase();
    const lineageCompatible = cleanDeckId
      ? fcDeckId === cleanDeckId
      : !fcDeckId && sameSection;
    if (sameSubject && lineageCompatible && (cleanDeckId || sameSection)) {
      fcIndexByLineageQuestion.set(fc.q.trim().toLowerCase(), idx);
    }
  }

  const created: StudyFlashcard[] = [];
  const cardAssignments: McqSyncCardAssignment[] = [];
  let updatedCount = 0;
  let conflictCount = 0;
  let existingModified = false;

  for (let i = 0; i < params.cards.length; i += 1) {
    const c = params.cards[i];
    const q = String(c.question || '').trim();
    const resolvedCorrect =
      Array.isArray(c.options) &&
      c.options.length >= 2 &&
      typeof c.correctIndex === 'number' &&
      Number.isInteger(c.correctIndex) &&
      c.correctIndex >= 0 &&
      c.correctIndex < c.options.length
        ? String(c.options[c.correctIndex] || '').trim()
        : String(c.answer || '').trim();
    const a = resolvedCorrect;
    if (!q || !a) continue;

    const providedCardId = (c.cardId || c.id || '').trim() || undefined;
    const providedLearningId = c.learningItemId?.trim() || undefined;

    // 1. Find existing linked flashcard by explicit identity first.
    let existingIdx: number | undefined;
    if (providedLearningId && fcIndexByLearningItemId.has(providedLearningId)) {
      existingIdx = fcIndexByLearningItemId.get(providedLearningId);
    }
    if (
      existingIdx === undefined &&
      cleanDeckId &&
      providedCardId &&
      fcIndexBySourcePair.has(`${cleanDeckId}::${providedCardId}`)
    ) {
      existingIdx = fcIndexBySourcePair.get(`${cleanDeckId}::${providedCardId}`);
    }
    const qKey = q.toLowerCase();
    // Safe lineage text fallback ONLY when card lacks explicit IDs (legacy imports).
    if (existingIdx === undefined && !providedLearningId && (!providedCardId || !cleanDeckId)) {
      existingIdx = fcIndexByLineageQuestion.get(qKey);
    }

    if (existingIdx !== undefined) {
      const existing = nextFlashcards[existingIdx];
      const stableCardId = providedCardId || existing.sourceMcqCardId || makeId('mcqc');
      const stableLearningId =
        providedLearningId ||
        existing.learningItemId ||
        (cleanDeckId ? `li:${cleanDeckId}:${stableCardId}` : undefined);

      if (stableLearningId) {
        cardAssignments.push({
          index: i,
          sourceMcqCardId: stableCardId,
          learningItemId: stableLearningId,
        });
      }

      const contentChanged = existing.q !== q || existing.a !== a;
      const wasDetached = Boolean(existing.sourceDetached || existing.sourceDeletedAt);
      const missingLink = Boolean(
        (cleanDeckId && !existing.sourceMcqDeckId) ||
          (stableCardId && !existing.sourceMcqCardId) ||
          (stableLearningId && !existing.learningItemId)
      );
      const missingSnapshot =
        existing.sourceQuestionSnapshot === undefined ||
        existing.sourceAnswerSnapshot === undefined;

      if (!contentChanged && !wasDetached && !missingLink && !missingSnapshot && !existing.sourceSyncConflict) {
        continue;
      }

      if (contentChanged && hasUserDivergedFromSnapshot(existing)) {
        // Preserve manual user edits; record conflict & latest source snapshots safely.
        nextFlashcards[existingIdx] = {
          ...existing,
          ...(stableLearningId ? { learningItemId: stableLearningId } : {}),
          ...(cleanDeckId ? { sourceMcqDeckId: cleanDeckId } : {}),
          ...(stableCardId ? { sourceMcqCardId: stableCardId } : {}),
          sourceQuestionSnapshot: q,
          sourceAnswerSnapshot: a,
          sourceSyncConflict: true,
          sourceDetached: false,
          sourceDeletedAt: undefined,
        };
        conflictCount += 1;
        existingModified = true;
      } else {
        // Safe update: propagate Q/A + link metadata without resetting SRS scheduling fields.
        nextFlashcards[existingIdx] = {
          ...existing,
          q,
          a,
          ...(stableLearningId ? { learningItemId: stableLearningId } : {}),
          ...(cleanDeckId ? { sourceMcqDeckId: cleanDeckId } : {}),
          ...(stableCardId ? { sourceMcqCardId: stableCardId } : {}),
          sourceQuestionSnapshot: q,
          sourceAnswerSnapshot: a,
          sourceSyncConflict: false,
          sourceDetached: false,
          sourceDeletedAt: undefined,
        };
        if (contentChanged) updatedCount += 1;
        existingModified = true;
      }

      if (stableLearningId) fcIndexByLearningItemId.set(stableLearningId, existingIdx);
      if (cleanDeckId && stableCardId) {
        fcIndexBySourcePair.set(`${cleanDeckId}::${stableCardId}`, existingIdx);
      }
      fcIndexByLineageQuestion.set(qKey, existingIdx);
      continue;
    }

    // 2. Create a new derived flashcard with a stable non-index card ID & learningItemId.
    const stableCardId = providedCardId || (cleanDeckId ? makeId('mcqc') : undefined);
    const stableLearningId =
      providedLearningId ||
      getCanonicalLearningItemId({
        sourceMcqDeckId: cleanDeckId,
        sourceMcqCardId: stableCardId,
      });

    if (stableCardId && stableLearningId) {
      cardAssignments.push({
        index: i,
        sourceMcqCardId: stableCardId,
        learningItemId: stableLearningId,
      });
    }

    const newCard: StudyFlashcard = {
      id: makeId('fc'),
      subjectId: targetSubjId,
      sectionName: cleanDeckTitle,
      q,
      a,
      box: 1,
      dueAt: nowTs,
      flagged: false,
      createdAt: nowIso,
      ...(stableLearningId ? { learningItemId: stableLearningId } : {}),
      ...(cleanDeckId ? { sourceMcqDeckId: cleanDeckId } : {}),
      ...(stableCardId ? { sourceMcqCardId: stableCardId } : {}),
      ...(cleanDeckId ? { sourceQuestionSnapshot: q, sourceAnswerSnapshot: a } : {}),
    };

    const insertPos = created.length;
    created.push(newCard);
    // Track newly created cards against duplicates inside the same batch
    if (stableLearningId) fcIndexByLearningItemId.set(stableLearningId, -1 - insertPos);
    if (cleanDeckId && stableCardId) {
      fcIndexBySourcePair.set(`${cleanDeckId}::${stableCardId}`, -1 - insertPos);
    }
    fcIndexByLineageQuestion.set(qKey, -1 - insertPos);
  }

  const nextMcqSubjects =
    !isUncat &&
    cleanSubjectName !== 'General' &&
    !(prev.mcqSubjects || []).some((s) => s.toLowerCase() === cleanSubjectName.toLowerCase())
      ? [...(prev.mcqSubjects || []), cleanSubjectName]
      : prev.mcqSubjects;

  if (
    created.length === 0 &&
    !existingModified &&
    nextSubjects.length === prev.subjects.length &&
    nextMcqSubjects === prev.mcqSubjects
  ) {
    return {
      workspace: prev,
      addedCount: 0,
      updatedCount: 0,
      conflictCount: 0,
      subjectId: targetSubjId,
      cardAssignments,
    };
  }

  return {
    workspace: {
      ...prev,
      subjects: nextSubjects,
      ...(nextMcqSubjects !== prev.mcqSubjects ? { mcqSubjects: nextMcqSubjects } : {}),
      flashcards:
        created.length > 0
          ? [...created, ...nextFlashcards]
          : existingModified
          ? nextFlashcards
          : prev.flashcards,
      updatedAt: nowIso,
    },
    addedCount: created.length,
    updatedCount,
    conflictCount,
    subjectId: targetSubjId,
    cardAssignments,
  };
}

/**
 * Non-destructively detaches linked flashcards when their source MCQ deck or specific source
 * MCQ cards are deleted. Preserves all flashcards, SRS history, and adaptive identity.
 */
export function detachFlashcardsFromDeletedMcq(
  prev: WorkspaceData,
  deckId: string,
  survivingCardIds?: string[]
): { workspace: WorkspaceData; detachedCount: number } {
  const cleanDeckId = (deckId || '').trim();
  if (!cleanDeckId) return { workspace: prev, detachedCount: 0 };
  const survivingSet =
    Array.isArray(survivingCardIds) ? new Set(survivingCardIds.map((id) => id.trim()).filter(Boolean)) : null;
  const nowIso = new Date().toISOString();
  let detachedCount = 0;

  const nextFlashcards = prev.flashcards.map((fc) => {
    if ((fc.sourceMcqDeckId || '').trim() !== cleanDeckId) return fc;
    if (survivingSet && fc.sourceMcqCardId && survivingSet.has(fc.sourceMcqCardId.trim())) {
      return fc;
    }
    if (fc.sourceDetached) return fc;
    detachedCount += 1;
    return {
      ...fc,
      sourceDetached: true,
      sourceDeletedAt: nowIso,
    };
  });

  if (detachedCount === 0) return { workspace: prev, detachedCount: 0 };
  return {
    workspace: {
      ...prev,
      flashcards: nextFlashcards,
      updatedAt: nowIso,
    },
    detachedCount,
  };
}

const MERGE_STOP_WORDS = new Set([
  'the', 'a', 'an', 'of', 'in', 'on', 'at', 'to', 'for', 'and', 'or', 'by', 'is', 'are',
  'was', 'were', 'be', 'being', 'been', 'it', 'its', 'with', 'from', 'that', 'this', 'these',
  'those', 'as', 'into', 'which', 'who', 'whom', 'whose', 'what', 'when', 'where', 'why',
  'how', 'does', 'do', 'did', 'can', 'could', 'would', 'will', 'should', 'may', 'might',
  'called', 'known', 'means', 'refers', 'explain', 'define', 'describe', 'name', 'state',
  'identify', 'give', 'tell', 'one', 'main', 'most', 'used', 'using', 'between', 'during',
]);

function factTokens(text: string): string[] {
  const norm = normalizeForFastCheck(stripInlineRichTags(text));
  if (!norm) return [];
  return norm
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !MERGE_STOP_WORDS.has(w))
    .map((w) => (/^\d+$/.test(w) ? w : stemToken(w)));
}

function tokenDiceSimilarity(aTokens: string[], bTokens: string[]): number {
  if (!aTokens.length || !bTokens.length) return 0;
  const setA = new Set(aTokens);
  const setB = new Set(bTokens);
  let shared = 0;
  for (const t of setA) {
    if (setB.has(t)) shared += 1;
  }
  return (2 * shared) / (setA.size + setB.size);
}

/**
 * Checks whether two study cards represent essentially the same fact
 * (exact duplicate OR the same fact phrased slightly differently).
 */
export function areCardsSimilarFact(
  cardA: { question: string; answer: string },
  cardB: { question: string; answer: string }
): boolean {
  const qa = normalizeForFastCheck(cardA.question);
  const qb = normalizeForFastCheck(cardB.question);
  const aa = normalizeForFastCheck(cardA.answer);
  const ab = normalizeForFastCheck(cardB.answer);

  if (!qa || !qb) return false;
  if (qa === qb) return true;

  // Never collapse cards whose explicit numbers/years conflict (e.g. 1919 vs 1923)
  const numsA = new Set(
    `${qa} ${aa}`.match(/\b\d+\b/g) || []
  );
  const numsB = new Set(
    `${qb} ${ab}`.match(/\b\d+\b/g) || []
  );
  if (numsA.size > 0 && numsB.size > 0) {
    const hasSharedNum = Array.from(numsA).some((n) => numsB.has(n));
    if (!hasSharedNum) return false;
  }

  const sameAnswer =
    (aa && ab && aa === ab) ||
    smartSemanticFallbackCheck(cardA.answer, cardB.answer) ||
    smartSemanticFallbackCheck(cardB.answer, cardA.answer);

  const qToksA = factTokens(cardA.question);
  const qToksB = factTokens(cardB.question);
  const qSim = tokenDiceSimilarity(qToksA, qToksB);

  if (sameAnswer) {
    if (
      qSim >= 0.5 ||
      smartSemanticFallbackCheck(cardA.question, cardB.question) ||
      smartSemanticFallbackCheck(cardB.question, cardA.question)
    ) {
      return true;
    }
  }

  // Fallback for rephrased Q+A pairs with matching answers and heavy concept overlap
  const combinedA = factTokens(`${cardA.question} ${cardA.answer}`);
  const combinedB = factTokens(`${cardB.question} ${cardB.answer}`);
  const setA = new Set(combinedA);
  const setB = new Set(combinedB);
  let shared = 0;
  for (const t of setA) {
    if (setB.has(t)) shared += 1;
  }
  const combinedSim = tokenDiceSimilarity(combinedA, combinedB);
  if (shared >= 3 && combinedSim >= 0.72 && (sameAnswer || tokenDiceSimilarity(factTokens(cardA.answer), factTokens(cardB.answer)) >= 0.6)) {
    return true;
  }

  return false;
}

function cardRichnessScore(card: { question: string; answer: string; options?: string[] }): number {
  let score = 0;
  if (Array.isArray(card.options) && card.options.length >= 2) score += 20;
  if (/\*\*|==|<mark/i.test(`${card.question} ${card.answer}`)) score += 8;
  score += Math.min(6, Math.floor(card.answer.length / 15));
  return score;
}

/**
 * Keeps only unique-fact cards from a list, keeping the richer representation
 * whenever exact or similarly-worded same-fact cards appear.
 */
export function dedupeSimilarCards<
  T extends { question: string; answer: string; options?: string[] }
>(items: T[]): { kept: T[]; skippedCount: number } {
  const kept: T[] = [];
  let skippedCount = 0;

  for (const candidate of items) {
    if (!String(candidate.question || '').trim() || !String(candidate.answer || '').trim()) {
      continue;
    }
    const matchIdx = kept.findIndex((existing) => areCardsSimilarFact(existing, candidate));
    if (matchIdx === -1) {
      kept.push(candidate);
    } else {
      skippedCount += 1;
      if (cardRichnessScore(candidate) > cardRichnessScore(kept[matchIdx])) {
        kept[matchIdx] = candidate;
      }
    }
  }

  return { kept, skippedCount };
}

/**
 * Convenience wrapper for StudyFlashcard records ({ q, a }).
 */
export function dedupeSimilarFlashcards<T extends { q: string; a: string }>(
  cards: T[]
): { kept: T[]; skippedCount: number } {
  const kept: T[] = [];
  let skippedCount = 0;

  for (const candidate of cards) {
    const q = String(candidate.q || '').trim();
    const a = String(candidate.a || '').trim();
    if (!q || !a) continue;

    const matchIdx = kept.findIndex((existing) =>
      areCardsSimilarFact({ question: existing.q, answer: existing.a }, { question: q, answer: a })
    );
    if (matchIdx === -1) {
      kept.push(candidate);
    } else {
      skippedCount += 1;
      if (
        cardRichnessScore({ question: q, answer: a }) >
        cardRichnessScore({ question: kept[matchIdx].q, answer: kept[matchIdx].a })
      ) {
        kept[matchIdx] = candidate;
      }
    }
  }

  return { kept, skippedCount };
}

function normalizeExactField(text: string): string {
  return stripInlineRichTags(String(text || ''))
    .replace(/[\u2018\u2019\u201A\u2032]/g, "'")
    .replace(/[\u201C\u201D\u201E\u2033]/g, '"')
    .replace(/\u00A0/g, ' ')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function exactCardKey(question: string, answer: string): string {
  return `${normalizeExactField(question)}\u0000${normalizeExactField(answer)}`;
}

/**
 * Fast O(n) duplicate removal for deck merging: puts all cards together and
 * removes only cards with the exact same question and answer (ignoring case,
 * extra spaces, curly quotes, and inline formatting tags). Keeps the richer
 * MCQ copy when duplicates exist (preferring cards with authored options).
 */
export function dedupeExactCards<
  T extends { question: string; answer: string; options?: string[]; correctIndex?: number }
>(items: T[]): { kept: T[]; skippedCount: number } {
  const kept: T[] = [];
  const indexByKey = new Map<string, number>();
  let skippedCount = 0;

  for (const candidate of items) {
    const q = String(candidate.question || '').trim();
    const a = String(candidate.answer || '').trim();
    if (!q || !a) continue;

    const key = exactCardKey(q, a);
    const existingIdx = indexByKey.get(key);
    if (existingIdx === undefined) {
      indexByKey.set(key, kept.length);
      kept.push(candidate);
    } else {
      skippedCount += 1;
      const existing = kept[existingIdx];
      const existingHasOpts = Array.isArray(existing.options) && existing.options.length >= 2;
      const candidateHasOpts = Array.isArray(candidate.options) && candidate.options.length >= 2;
      const candidateBetterIdx =
        candidateHasOpts &&
        typeof candidate.correctIndex === 'number' &&
        !(existingHasOpts && typeof existing.correctIndex === 'number');
      if (
        (candidateHasOpts && !existingHasOpts) ||
        candidateBetterIdx ||
        (candidateHasOpts === existingHasOpts &&
          cardRichnessScore(candidate) > cardRichnessScore(existing))
      ) {
        kept[existingIdx] = candidate;
      }
    }
  }

  return { kept, skippedCount };
}

export interface FlashcardDedupeDecision {
  key: string;
  survivorId: string;
  removedId: string;
  reason: string;
  preservedUserEdited: boolean;
  preservedMcqLink: boolean;
  preservedLearningItemId?: string;
}

export interface FlashcardDedupeConflict {
  key: string;
  cardIds: string[];
  reason: string;
}

type DedupeCardLike = {
  id?: string;
  q: string;
  a: string;
  box?: number;
  dueAt?: number;
  lastReviewedAt?: number;
  intervalDays?: number;
  ease?: number;
  reps?: number;
  lapses?: number;
  userEdited?: boolean;
  sourceMcqDeckId?: string;
  sourceMcqCardId?: string;
  sourceQuestionSnapshot?: string;
  sourceAnswerSnapshot?: string;
  learningItemId?: string;
};

function cardSourcePairKey(c: DedupeCardLike): string | null {
  const deck = String(c.sourceMcqDeckId || '').trim();
  const card = String(c.sourceMcqCardId || '').trim();
  if (!deck && !card) return null;
  return `${deck}::${card}`;
}

function hasUnsafeIdentityConflict(a: DedupeCardLike, b: DedupeCardLike): string | null {
  const idA = String(a.learningItemId || '').trim();
  const idB = String(b.learningItemId || '').trim();
  if (idA && idB && idA !== idB) {
    return `Conflicting learningItemId ("${idA}" vs "${idB}")`;
  }
  const srcA = cardSourcePairKey(a);
  const srcB = cardSourcePairKey(b);
  if (srcA && srcB && srcA !== srcB) {
    return `Conflicting MCQ source relationship ("${srcA}" vs "${srcB}")`;
  }
  return null;
}

function srsStrengthTuple(c: DedupeCardLike): number[] {
  return [
    typeof c.box === 'number' ? c.box : 1,
    typeof c.reps === 'number' ? c.reps : 0,
    typeof c.intervalDays === 'number' ? c.intervalDays : 0,
    typeof c.ease === 'number' ? c.ease : 0,
    typeof c.lastReviewedAt === 'number' ? c.lastReviewedAt : 0,
    typeof c.dueAt === 'number' ? c.dueAt : 0,
    -(typeof c.lapses === 'number' ? c.lapses : 0),
  ];
}

function compareSrsStrength(a: DedupeCardLike, b: DedupeCardLike): number {
  const ta = srsStrengthTuple(a);
  const tb = srsStrengthTuple(b);
  for (let i = 0; i < ta.length; i += 1) {
    if (ta[i] !== tb[i]) return ta[i] - tb[i];
  }
  return 0;
}

function mergeSurvivorAndDonor<T extends DedupeCardLike>(
  existing: T,
  candidate: T
): { merged: T; survivorId: string; removedId: string; reason: string } {
  const existEdited = Boolean(existing.userEdited);
  const candEdited = Boolean(candidate.userEdited);
  const srsCmp = compareSrsStrength(candidate, existing);

  // Determine primary survivor: prefer userEdited, then strongest SRS history, then richer text
  let primary: T = existing;
  let secondary: T = candidate;
  let reason = 'Existing card retained (equivalent metadata and SRS history)';

  if (candEdited !== existEdited) {
    primary = candEdited ? candidate : existing;
    secondary = candEdited ? existing : candidate;
    reason = 'Preserved user-edited card over auto-generated duplicate';
  } else if (srsCmp !== 0) {
    primary = srsCmp > 0 ? candidate : existing;
    secondary = srsCmp > 0 ? existing : candidate;
    reason = 'Preserved card with stronger SRS review history';
  } else {
    const existRich = cardRichnessScore({ question: existing.q, answer: existing.a });
    const candRich = cardRichnessScore({ question: candidate.q, answer: candidate.a });
    if (candRich > existRich) {
      primary = candidate;
      secondary = existing;
      reason = 'Preserved richer formatted card copy';
    } else if (cardSourcePairKey(candidate) && !cardSourcePairKey(existing)) {
      primary = candidate;
      secondary = existing;
      reason = 'Preserved card with linked MCQ source relationship';
    } else if (candidate.learningItemId && !existing.learningItemId) {
      primary = candidate;
      secondary = existing;
      reason = 'Preserved card with canonical learningItemId';
    }
  }

  // Merge non-conflicting SRS maxima and missing lineage into the surviving ID
  const strongerSrs = compareSrsStrength(secondary, primary) > 0 ? secondary : primary;
  const merged: T = {
    ...primary,
    ...(primary.userEdited || secondary.userEdited ? { userEdited: true } : {}),
    ...(typeof strongerSrs.box === 'number' ? { box: Math.max(primary.box ?? 1, strongerSrs.box) } : {}),
    ...(typeof strongerSrs.reps === 'number' ? { reps: Math.max(primary.reps ?? 0, strongerSrs.reps) } : {}),
    ...(typeof strongerSrs.intervalDays === 'number'
      ? { intervalDays: Math.max(primary.intervalDays ?? 0, strongerSrs.intervalDays) }
      : {}),
    ...(typeof strongerSrs.ease === 'number' ? { ease: strongerSrs.ease } : {}),
    ...(typeof strongerSrs.lastReviewedAt === 'number'
      ? { lastReviewedAt: Math.max(primary.lastReviewedAt ?? 0, strongerSrs.lastReviewedAt) }
      : {}),
    ...(typeof strongerSrs.dueAt === 'number' ? { dueAt: strongerSrs.dueAt } : {}),
    ...(!primary.learningItemId && secondary.learningItemId
      ? { learningItemId: secondary.learningItemId }
      : {}),
    ...(!primary.sourceMcqDeckId && secondary.sourceMcqDeckId
      ? { sourceMcqDeckId: secondary.sourceMcqDeckId }
      : {}),
    ...(!primary.sourceMcqCardId && secondary.sourceMcqCardId
      ? { sourceMcqCardId: secondary.sourceMcqCardId }
      : {}),
    ...(!primary.sourceQuestionSnapshot && secondary.sourceQuestionSnapshot
      ? { sourceQuestionSnapshot: secondary.sourceQuestionSnapshot }
      : {}),
    ...(!primary.sourceAnswerSnapshot && secondary.sourceAnswerSnapshot
      ? { sourceAnswerSnapshot: secondary.sourceAnswerSnapshot }
      : {}),
  };

  return {
    merged,
    survivorId: String(primary.id || ''),
    removedId: String(secondary.id || ''),
    reason,
  };
}

/**
 * Safe exact duplicate removal for flashcards ({ q, a }).
 * - Preserves `userEdited` cards wherever possible.
 * - Preserves strongest SRS history (`box`, `reps`, `intervalDays`, `ease`,
 *   `lastReviewedAt`, `dueAt`, lower `lapses`).
 * - Preserves MCQ source links and canonical `learningItemId`.
 * - Detects conflicting `learningItemId` or conflicting MCQ source relationships
 *   and skips unsafe merges instead of guessing.
 */
export function dedupeExactFlashcards<T extends DedupeCardLike>(
  cards: T[]
): {
  kept: T[];
  skippedCount: number;
  removed: T[];
  decisions: FlashcardDedupeDecision[];
  skippedConflicts: FlashcardDedupeConflict[];
} {
  const kept: T[] = [];
  const removed: T[] = [];
  const decisions: FlashcardDedupeDecision[] = [];
  const skippedConflicts: FlashcardDedupeConflict[] = [];
  const indicesByKey = new Map<string, number[]>();
  let skippedCount = 0;

  for (const candidate of cards) {
    const q = String(candidate.q || '').trim();
    const a = String(candidate.a || '').trim();
    if (!q || !a) continue;

    const key = exactCardKey(q, a);
    const existingIndices = indicesByKey.get(key) || [];
    if (existingIndices.length === 0) {
      indicesByKey.set(key, [kept.length]);
      kept.push(candidate);
      continue;
    }

    // Look for a safe (non-conflicting) counterpart with the exact same Q/A
    let mergedIntoIdx: number | null = null;
    let lastConflictReason: string | null = null;
    const conflictIds: string[] = [];

    for (const idx of existingIndices) {
      const existing = kept[idx];
      const conflict = hasUnsafeIdentityConflict(existing, candidate);
      if (conflict) {
        lastConflictReason = conflict;
        if (existing.id) conflictIds.push(existing.id);
        continue;
      }
      mergedIntoIdx = idx;
      break;
    }

    if (mergedIntoIdx === null) {
      // Unsafe to merge: keep both cards intact and record conflict transparently
      if (candidate.id) conflictIds.push(candidate.id);
      skippedConflicts.push({
        key,
        cardIds: conflictIds,
        reason: lastConflictReason || 'Conflicting card identity metadata',
      });
      existingIndices.push(kept.length);
      indicesByKey.set(key, existingIndices);
      kept.push(candidate);
      continue;
    }

    const existing = kept[mergedIntoIdx];
    const outcome = mergeSurvivorAndDonor(existing, candidate);
    const removedCard = outcome.removedId && existing.id === outcome.removedId ? existing : candidate;
    kept[mergedIntoIdx] = outcome.merged;
    removed.push(removedCard);
    skippedCount += 1;
    decisions.push({
      key,
      survivorId: outcome.survivorId,
      removedId: outcome.removedId,
      reason: outcome.reason,
      preservedUserEdited: Boolean(outcome.merged.userEdited),
      preservedMcqLink: Boolean(outcome.merged.sourceMcqDeckId || outcome.merged.sourceMcqCardId),
      ...(outcome.merged.learningItemId ? { preservedLearningItemId: outcome.merged.learningItemId } : {}),
    });
  }

  return { kept, skippedCount, removed, decisions, skippedConflicts };
}



