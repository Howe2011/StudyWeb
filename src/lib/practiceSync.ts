import { getByokConfig } from './byokStore';
import { McqBackendMode, persistMcqDeckApi } from './mcqDeckApi';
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
    cards: Array<{ question: string; answer: string }>;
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
    const a = String(c.answer || '').trim();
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
