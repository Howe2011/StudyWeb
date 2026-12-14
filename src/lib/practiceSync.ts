import { getByokConfig } from './byokStore';
import { stripInlineRichTags } from './inlineRichText';
import { McqBackendMode, persistMcqDeckApi } from './mcqDeckApi';
import { normalizeForFastCheck, smartSemanticFallbackCheck, stemToken } from './quizGrader';
import { makeId } from './workspaceStore';
import { QuizDeckSummary, StudyFlashcard, StudySubject, WorkspaceData } from '../types';

const SUBJECT_PALETTE = ['#2563eb', '#16a34a', '#9333ea', '#d97706', '#e11d48', '#0891b2'];

export class ByokRequiredError extends Error {
  readonly requiresByok = true;
  constructor(
    message = 'Add your own AI API key (Gemini, Grok, or OpenAI-compatible) to convert flashcards into multiple-choice questions.'
  ) {
    super(message);
    this.name = 'ByokRequiredError';
  }
}

export function isByokRequiredError(err: unknown): boolean {
  if (!err) return false;
  if (err instanceof ByokRequiredError) return true;
  if (typeof err === 'object' && 'requiresByok' in err && (err as { requiresByok?: boolean }).requiresByok) {
    return true;
  }
  return false;
}

/**
 * Automatically converts saved or imported Multiple Choice Quiz questions into
 * Flashcards (Q = question prompt, A = correct answer) in the matching Subject and Deck.
 */
export function syncMcqToFlashcards(
  prev: WorkspaceData,
  params: {
    subjectName: string;
    deckTitle: string;
    cards: Array<{ question: string; answer: string; options?: string[]; correctIndex?: number }>;
  }
): { workspace: WorkspaceData; addedCount: number; subjectId: string } {
  const cleanSubjectName = (params.subjectName || 'General').trim() || 'General';
  const cleanDeckTitle = (params.deckTitle || 'Imported Quiz').trim() || 'Imported Quiz';
  const nowIso = new Date().toISOString();
  const nowTs = Date.now();

  let targetSubj: StudySubject | undefined = prev.subjects.find(
    (s) => s.name.trim().toLowerCase() === cleanSubjectName.toLowerCase()
  );
  const nextSubjects = [...prev.subjects];

  if (!targetSubj) {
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

  const targetSubjId = targetSubj.id;
  const existingQuestionKeys = new Set(
    prev.flashcards
      .filter(
        (fc) =>
          fc.subjectId === targetSubjId &&
          (fc.sectionName || 'Core Deck').trim().toLowerCase() === cleanDeckTitle.toLowerCase()
      )
      .map((fc) => fc.q.trim().toLowerCase())
  );

  const created: StudyFlashcard[] = [];
  for (const c of params.cards) {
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
    const key = q.toLowerCase();
    if (existingQuestionKeys.has(key)) continue;
    existingQuestionKeys.add(key);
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
    });
  }

  const nextMcqSubjects =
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

/**
 * Converts a Flashcards deck into a 4-option Multiple Choice Quiz using the
 * user's own imported BYOK API key (`POST /api/ai/flashcards-to-mcq`),
 * then saves the resulting MCQ deck via persistMcqDeckApi.
 */
export async function convertFlashcardsToMcqViaApi(params: {
  deckTitle: string;
  subjectName: string;
  cards: Array<{ id?: string; q: string; a: string; sectionName?: string }>;
  backendMode: McqBackendMode;
}): Promise<{ deck: QuizDeckSummary; mode: McqBackendMode; model: string }> {
  const byok = getByokConfig();
  if (!byok || !byok.apiKey?.trim()) {
    throw new ByokRequiredError();
  }

  const validCards = params.cards
    .map((c) => ({
      q: String(c.q || '').trim(),
      a: String(c.a || '').trim(),
      sectionName: String(c.sectionName || params.deckTitle || 'General').trim(),
    }))
    .filter((c) => c.q && c.a);

  if (validCards.length === 0) {
    throw new Error('This flashcard deck has no valid cards to convert.');
  }

  const cleanSubject = (params.subjectName || 'General').trim() || 'General';
  const cleanTitle = (params.deckTitle || 'Converted Quiz').trim() || 'Converted Quiz';

  const res = await fetch('/api/ai/flashcards-to-mcq', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      byok,
      deckTitle: cleanTitle,
      subjectName: cleanSubject,
      cards: validCards,
    }),
  });

  const rawText = await res.text();
  let data: {
    ok?: boolean;
    requiresByok?: boolean;
    model?: string;
    cards?: Array<{ question: string; answer: string; section?: string; options?: string[] }>;
    error?: string;
  } = {};
  try {
    data = JSON.parse(rawText);
  } catch {
    throw new Error(`Could not convert flashcards (HTTP ${res.status}).`);
  }

  if (res.status === 401 || data.requiresByok) {
    throw new ByokRequiredError(data.error || 'Import your personal AI API key to generate MCQs.');
  }
  if (!res.ok || !Array.isArray(data.cards) || data.cards.length === 0) {
    throw new Error(data.error || `AI MCQ generation failed (HTTP ${res.status}).`);
  }

  const normalizedCards = data.cards.map((c) => ({
    question: c.question,
    answer: c.answer,
    section: c.section || cleanTitle,
    ...(Array.isArray(c.options) && c.options.length >= 2 ? { options: c.options } : {}),
  }));

  const { deck, mode } = await persistMcqDeckApi(params.backendMode, cleanTitle, {
    subject: cleanSubject,
    cards: normalizedCards,
  });

  return {
    deck,
    mode,
    model: data.model || byok.provider,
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

