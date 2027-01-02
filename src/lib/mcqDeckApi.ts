import {
  CloudQuizCard,
  deleteCloudDeck,
  getCachedCloudDeckCards,
  getDeckOwnerKey,
  invalidateInflightCloudDecksLoad,
  loadCloudDecks,
  loadSingleCloudDeck,
  readCachedCloudDecks,
  saveCloudDeck,
  updateCloudDeckFull,
  updateCloudDeckMeta,
} from './liveQuizCloud';
import { parseQuizInputText } from './quizMcq';
import { QuizDeckSummary } from '../types';

export type McqBackendMode = 'server' | 'cloud';

let serverBlockedUntil = 0;
let inflightDecksFetch: Promise<{ decks: QuizDeckSummary[]; mode: McqBackendMode }> | null = null;
let inflightDecksOwnerKey: string | null = null;
let lastDecksResult: {
  decks: QuizDeckSummary[];
  mode: McqBackendMode;
  ownerKey: string;
  ts: number;
} | null = null;
const DECKS_CACHE_TTL_MS = 2500;

export function isServerReachable(): boolean {
  return Date.now() >= serverBlockedUntil;
}

export function markServerUnavailable() {
  serverBlockedUntil = Date.now() + 45_000;
}

export function invalidateMcqDecksCache() {
  lastDecksResult = null;
  inflightDecksFetch = null;
  inflightDecksOwnerKey = null;
  invalidateInflightCloudDecksLoad();
}

export function getStoredMcqBackendMode(): McqBackendMode {
  if (typeof window === 'undefined') return 'server';
  try {
    const saved = window.localStorage.getItem('studyweb_mcq_backend_mode');
    if (saved === 'cloud' || saved === 'server') return saved;
  } catch {
    // ignore storage errors
  }
  return 'server';
}

export function notifyMcqDecksUpdated() {
  invalidateMcqDecksCache();
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('studyweb:mcq-decks-updated'));
  }
}

function resolveTransportMode(): McqBackendMode {
  return isServerReachable() ? 'server' : 'cloud';
}

export interface EditableMcqCardDraft {
  id?: string;
  question: string;
  answer: string;
  section: string;
  options: string[];
  correctIndex: number;
}

export interface SanitizedMcqCard {
  id?: string;
  question: string;
  answer: string;
  section: string;
  options?: string[];
  correctIndex?: number;
  cardId?: string;
  learningItemId?: string;
  explanation?: string;
  difficulty?: 'easy' | 'medium' | 'hard';
}

export function validateMcqEditorCards(
  drafts: EditableMcqCardDraft[],
  defaultSection = 'General'
): { ok: true; cards: SanitizedMcqCard[] } | { ok: false; message: string } {
  const cards: SanitizedMcqCard[] = [];
  const fallbackSection = defaultSection.trim() || 'General';

  for (let i = 0; i < drafts.length; i++) {
    const c = drafts[i];
    const qText = String(c.question || '').trim();
    const indexed = (Array.isArray(c.options) ? c.options : [])
      .map((o, idx) => ({ text: String(o || '').trim(), idx }))
      .filter((x) => Boolean(x.text));
    const cleanOpts = indexed.map((x) => x.text);
    const rawAnswer = String(c.answer || '').trim();

    if (!qText && cleanOpts.length === 0 && !rawAnswer) {
      continue;
    }
    if (!qText) {
      return { ok: false, message: `Question ${i + 1} needs a question prompt before saving.` };
    }
    if (cleanOpts.length === 0 && !rawAnswer) {
      return { ok: false, message: `Question ${i + 1} needs an answer before saving.` };
    }

    const baseId = typeof c.id === 'string' && c.id.trim() ? { id: c.id.trim() } : {};
    const section = String(c.section || '').trim() || fallbackSection;

    if (cleanOpts.length >= 2) {
      const selectedPos = indexed.findIndex((x) => x.idx === c.correctIndex);
      if (selectedPos === -1) {
        return {
          ok: false,
          message: `Question ${i + 1}: select a non-empty option as the correct answer.`,
        };
      }
      cards.push({
        ...baseId,
        question: qText,
        answer: cleanOpts[selectedPos],
        section,
        options: cleanOpts,
        correctIndex: selectedPos,
      });
    } else {
      cards.push({
        ...baseId,
        question: qText,
        answer: cleanOpts[0] || rawAnswer,
        section,
      });
    }
  }

  if (!cards.length) {
    return { ok: false, message: 'Keep at least one valid question with an answer.' };
  }
  return { ok: true, cards };
}

function sanitizeIncomingCards(
  rawCards: Array<{
    id?: string;
    question: string;
    answer: string;
    section: string;
    options?: string[];
    correctIndex?: number;
    cardId?: string;
    learningItemId?: string;
    explanation?: string;
    difficulty?: 'easy' | 'medium' | 'hard';
  }>
): SanitizedMcqCard[] {
  return rawCards
    .map((c) => {
      const opts = Array.isArray(c.options)
        ? c.options.map((x) => String(x || '').trim()).filter(Boolean)
        : undefined;
      const validIdx =
        opts &&
        opts.length >= 2 &&
        typeof c.correctIndex === 'number' &&
        Number.isInteger(c.correctIndex) &&
        c.correctIndex >= 0 &&
        c.correctIndex < opts.length
          ? c.correctIndex
          : opts && opts.length >= 2
          ? Math.max(0, opts.findIndex((o) => o === String(c.answer || '').trim()))
          : undefined;
      const resolvedAnswer =
        opts && opts.length >= 2 && typeof validIdx === 'number'
          ? opts[validIdx]
          : opts && opts.length === 1
          ? opts[0]
          : String(c.answer || '').trim();
      const baseId = typeof c.id === 'string' && c.id.trim() ? { id: c.id.trim() } : {};
      return {
        ...baseId,
        question: String(c.question || '').trim(),
        answer: resolvedAnswer,
        section: String(c.section || '').trim() || 'General',
        ...(opts && opts.length >= 2 ? { options: opts, correctIndex: validIdx ?? 0 } : {}),
        ...(typeof c.cardId === 'string' && c.cardId.trim() ? { cardId: c.cardId.trim() } : {}),
        ...(typeof c.learningItemId === 'string' && c.learningItemId.trim()
          ? { learningItemId: c.learningItemId.trim() }
          : {}),
        ...(typeof c.explanation === 'string' && c.explanation.trim()
          ? { explanation: c.explanation.trim() }
          : {}),
        ...(c.difficulty === 'easy' || c.difficulty === 'medium' || c.difficulty === 'hard'
          ? { difficulty: c.difficulty }
          : {}),
      };
    })
    .filter((c) => c.question && c.answer);
}

/**
 * Decks are always stored privately per account in Firestore + user-scoped
 * localStorage (never in the shared unauthenticated server SQLite table).
 * We still return `mode: 'server'` whenever the server is reachable so
 * Live Quiz keeps using the fast `/ws/quiz` WebSocket transport.
 */
export async function fetchMcqDecksApi(
  _preferredMode: McqBackendMode = 'server',
  opts?: { force?: boolean }
): Promise<{ decks: QuizDeckSummary[]; mode: McqBackendMode }> {
  const ownerKey = getDeckOwnerKey();
  const now = Date.now();
  if (
    !opts?.force &&
    lastDecksResult &&
    lastDecksResult.ownerKey === ownerKey &&
    now - lastDecksResult.ts < DECKS_CACHE_TTL_MS
  ) {
    return { decks: lastDecksResult.decks, mode: lastDecksResult.mode };
  }
  if (!opts?.force && inflightDecksFetch && inflightDecksOwnerKey === ownerKey) {
    return inflightDecksFetch;
  }

  let promise: Promise<{ decks: QuizDeckSummary[]; mode: McqBackendMode }>;
  promise = loadCloudDecks()
    .catch(() => readCachedCloudDecks())
    .then((decks) => {
      const mode = resolveTransportMode();
      const result = { decks, mode };
      const resolvedOwnerKey = getDeckOwnerKey();
      lastDecksResult = { ...result, ownerKey: resolvedOwnerKey, ts: Date.now() };
      return result;
    })
    .finally(() => {
      if (inflightDecksFetch === promise) {
        inflightDecksFetch = null;
        inflightDecksOwnerKey = null;
      }
    });

  inflightDecksFetch = promise;
  inflightDecksOwnerKey = ownerKey;
  return promise;
}

export async function persistMcqDeckApi(
  _mode: McqBackendMode,
  title: string,
  payload: {
    subject?: string;
    csvText?: string;
    rawText?: string;
    cards?: Array<{
      question: string;
      answer: string;
      section: string;
      options?: string[];
      correctIndex?: number;
      cardId?: string;
      learningItemId?: string;
      explanation?: string;
      difficulty?: 'easy' | 'medium' | 'hard';
    }>;
  },
  options?: { suppressEvent?: boolean }
): Promise<{ deck: QuizDeckSummary; mode: McqBackendMode }> {
  const cleanTitle = String(title || '').trim();
  if (!cleanTitle) {
    throw new Error('Deck title is required.');
  }
  const cleanSubject = String(payload.subject || '').trim() || 'General';
  const rawSource = payload.rawText ?? payload.csvText;
  const rawCards =
    payload.cards && payload.cards.length > 0
      ? payload.cards
      : rawSource
      ? parseQuizInputText(rawSource).cards
      : [];

  const cleanCards = sanitizeIncomingCards(rawCards);
  if (!cleanCards.length) {
    throw new Error(
      'No valid questions found. Add or paste at least 1 question with an answer.'
    );
  }

  const deck = await saveCloudDeck(cleanTitle, cleanCards, cleanSubject);
  invalidateMcqDecksCache();
  if (!options?.suppressEvent) notifyMcqDecksUpdated();
  return { deck, mode: resolveTransportMode() };
}

export async function updateMcqDeckFullApi(
  _mode: McqBackendMode,
  deckId: string,
  updates: {
    title?: string;
    subject?: string;
    cards?: Array<{
      id?: string;
      question: string;
      answer: string;
      section: string;
      options?: string[];
      correctIndex?: number;
      cardId?: string;
      learningItemId?: string;
      explanation?: string;
      difficulty?: 'easy' | 'medium' | 'hard';
    }>;
  }
): Promise<{ deck: QuizDeckSummary | null; mode: McqBackendMode; pendingSync?: boolean }> {
  const cleanCards = Array.isArray(updates.cards)
    ? sanitizeIncomingCards(updates.cards)
    : undefined;
  if (Array.isArray(updates.cards) && (!cleanCards || cleanCards.length === 0)) {
    throw new Error('Keep at least one valid question with an answer.');
  }

  const updated = await updateCloudDeckFull(deckId, {
    ...(typeof updates.title === 'string' ? { title: updates.title } : {}),
    ...(typeof updates.subject === 'string' ? { subject: updates.subject } : {}),
    ...(cleanCards ? { cards: cleanCards } : {}),
  });
  notifyMcqDecksUpdated();
  return { deck: updated, mode: resolveTransportMode(), pendingSync: Boolean(updated?.pendingSync) };
}

export async function updateMcqDeckMetaApi(
  _mode: McqBackendMode,
  deckId: string,
  updates: { title?: string; subject?: string }
): Promise<McqBackendMode> {
  await updateCloudDeckMeta(deckId, updates);
  notifyMcqDecksUpdated();
  return resolveTransportMode();
}

export async function loadMcqDeckCardsApi(
  _mode: McqBackendMode,
  deckId: string,
  opts?: { expectedCardCount?: number }
): Promise<CloudQuizCard[]> {
  const minExpected = Math.max(0, Number(opts?.expectedCardCount || 0));
  const localCards = getCachedCloudDeckCards(deckId);
  if (localCards && localCards.length > 0 && (minExpected === 0 || localCards.length >= minExpected)) {
    return localCards;
  }
  const singleDeck = await loadSingleCloudDeck(deckId);
  if (singleDeck && Array.isArray(singleDeck.cards) && singleDeck.cards.length > 0) {
    if (minExpected === 0 || singleDeck.cards.length >= minExpected) {
      return singleDeck.cards;
    }
    if (!localCards || singleDeck.cards.length >= localCards.length) {
      return singleDeck.cards;
    }
  }
  const cloudList = await loadCloudDecks();
  return cloudList.find((d) => d.id === deckId)?.cards || localCards || [];
}

export async function deleteMcqDeckApi(
  _mode: McqBackendMode,
  deckId: string,
  options?: { suppressEvent?: boolean }
): Promise<McqBackendMode> {
  await deleteCloudDeck(deckId);
  invalidateMcqDecksCache();
  if (!options?.suppressEvent) notifyMcqDecksUpdated();
  return resolveTransportMode();
}
