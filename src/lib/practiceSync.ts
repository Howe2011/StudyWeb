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

/**
 * Automatically converts saved or imported Multiple Choice Quiz questions into
 * linked Flashcards (Q = question prompt, A = correct answer) in the matching Subject and Deck.
 * Deduplicates by explicit IDs first (`learningItemId`, `sourceMcqDeckId` + `sourceMcqCardId`)
 * so unrelated decks that happen to share a title never overwrite or steal each other's cards.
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
): { workspace: WorkspaceData; addedCount: number; subjectId: string } {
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

  const existingByLearningItemId = new Set<string>();
  const existingBySourcePair = new Set<string>();
  const existingQuestionKeys = new Set<string>();
  for (const fc of prev.flashcards) {
    if (fc.learningItemId?.trim()) {
      existingByLearningItemId.add(fc.learningItemId.trim());
    }
    if (fc.sourceMcqDeckId?.trim() && fc.sourceMcqCardId?.trim()) {
      existingBySourcePair.add(`${fc.sourceMcqDeckId.trim()}::${fc.sourceMcqCardId.trim()}`);
    }
    // Only consider question-text match within the same deck lineage so two unrelated
    // decks sharing a title never collide or suppress derived cards.
    const fcDeckId = fc.sourceMcqDeckId?.trim();
    const sameSubject = (fc.subjectId || '').trim() === targetSubjId;
    const sameSection =
      (fc.sectionName || 'Core Deck').trim().toLowerCase() === cleanDeckTitle.toLowerCase();
    const lineageCompatible = cleanDeckId
      ? fcDeckId === cleanDeckId
      : !fcDeckId && sameSection;
    if (sameSubject && lineageCompatible && (cleanDeckId || sameSection)) {
      existingQuestionKeys.add(fc.q.trim().toLowerCase());
    }
  }

  const created: StudyFlashcard[] = [];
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

    const sourceCardId = (c.cardId || c.id || '').trim() || undefined;
    const learningItemId =
      getCanonicalLearningItemId({
        learningItemId: c.learningItemId,
        sourceMcqDeckId: cleanDeckId,
        sourceMcqCardId: sourceCardId,
      }) || (cleanDeckId ? `li:${cleanDeckId}:q${i}` : undefined);

    if (learningItemId && existingByLearningItemId.has(learningItemId)) continue;
    if (cleanDeckId && sourceCardId && existingBySourcePair.has(`${cleanDeckId}::${sourceCardId}`)) {
      continue;
    }

    const qKey = q.toLowerCase();
    // Skip text-duplicate only when lineage matches (same sourceMcqDeckId or both unlinked same deck)
    if (!sourceCardId && existingQuestionKeys.has(qKey)) continue;
    if (sourceCardId && !cleanDeckId && existingQuestionKeys.has(qKey)) continue;

    if (learningItemId) existingByLearningItemId.add(learningItemId);
    if (cleanDeckId && sourceCardId) {
      existingBySourcePair.add(`${cleanDeckId}::${sourceCardId}`);
    }
    existingQuestionKeys.add(qKey);

    created.push({
      id: makeId('fc'),
      subjectId: targetSubjId,
      sectionName: cleanDeckTitle,
      q,
      a,
      box: 1,
      dueAt: nowTs,
      flagged: false,
      createdAt: nowIso,
      ...(learningItemId ? { learningItemId } : {}),
      ...(cleanDeckId ? { sourceMcqDeckId: cleanDeckId } : {}),
      ...(sourceCardId ? { sourceMcqCardId: sourceCardId } : {}),
    });
  }

  const nextMcqSubjects =
    !isUncat &&
    cleanSubjectName !== 'General' &&
    !(prev.mcqSubjects || []).some((s) => s.toLowerCase() === cleanSubjectName.toLowerCase())
      ? [...(prev.mcqSubjects || []), cleanSubjectName]
      : prev.mcqSubjects;

  if (created.length === 0 && nextSubjects.length === prev.subjects.length && nextMcqSubjects === prev.mcqSubjects) {
    return { workspace: prev, addedCount: 0, subjectId: targetSubjId };
  }

  return {
    workspace: {
      ...prev,
      subjects: nextSubjects,
      ...(nextMcqSubjects !== prev.mcqSubjects ? { mcqSubjects: nextMcqSubjects } : {}),
      flashcards: created.length > 0 ? [...created, ...prev.flashcards] : prev.flashcards,
      updatedAt: nowIso,
    },
    addedCount: created.length,
    subjectId: targetSubjId,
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

/**
 * Fast O(n) exact duplicate removal for flashcards ({ q, a }). When two cards
 * have the same question and answer, keeps the copy with higher Leitner box
 * mastery (or richer formatting/answer on a tie).
 */
export function dedupeExactFlashcards<T extends { q: string; a: string; box?: number }>(
  cards: T[]
): { kept: T[]; skippedCount: number } {
  const kept: T[] = [];
  const indexByKey = new Map<string, number>();
  let skippedCount = 0;

  for (const candidate of cards) {
    const q = String(candidate.q || '').trim();
    const a = String(candidate.a || '').trim();
    if (!q || !a) continue;

    const key = exactCardKey(q, a);
    const existingIdx = indexByKey.get(key);
    if (existingIdx === undefined) {
      indexByKey.set(key, kept.length);
      kept.push(candidate);
    } else {
      skippedCount += 1;
      const existing = kept[existingIdx];
      const candBox = typeof candidate.box === 'number' ? candidate.box : 1;
      const existBox = typeof existing.box === 'number' ? existing.box : 1;
      if (
        candBox > existBox ||
        (candBox === existBox &&
          cardRichnessScore({ question: q, answer: a }) >
            cardRichnessScore({ question: existing.q, answer: existing.a }))
      ) {
        kept[existingIdx] = candidate;
      }
    }
  }

  return { kept, skippedCount };
}


