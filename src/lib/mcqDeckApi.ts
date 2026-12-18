import {
  CloudQuizCard,
  deleteCloudDeck,
  getCachedCloudDeckCards,
  getDeckOwnerKey,
  loadCloudDecks,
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

function sanitizeIncomingCards(
  rawCards: Array<{
    question: string;
    answer: string;
    section: string;
    options?: string[];
    correctIndex?: number;
  }>
) {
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
        opts && typeof validIdx === 'number' ? opts[validIdx] : String(c.answer || '').trim();
      return {
        question: String(c.question || '').trim(),
        answer: resolvedAnswer,
        section: String(c.section || '').trim() || 'General',
        ...(opts && opts.length >= 2 ? { options: opts, correctIndex: validIdx ?? 0 } : {}),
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
      question: string;
      answer: string;
      section: string;
      options?: string[];
      correctIndex?: number;
    }>;
  }
): Promise<{ deck: QuizDeckSummary | null; mode: McqBackendMode }> {
  const cleanCards = Array.isArray(updates.cards)
    ? sanitizeIncomingCards(updates.cards)
    : undefined;

  const updated = await updateCloudDeckFull(deckId, {
    ...(typeof updates.title === 'string' ? { title: updates.title } : {}),
    ...(typeof updates.subject === 'string' ? { subject: updates.subject } : {}),
    ...(cleanCards ? { cards: cleanCards } : {}),
  });
  notifyMcqDecksUpdated();
  return { deck: updated, mode: resolveTransportMode() };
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
  deckId: string
): Promise<CloudQuizCard[]> {
  const localCards = getCachedCloudDeckCards(deckId);
  if (localCards && localCards.length > 0) {
    return localCards;
  }
  const cloudList = await loadCloudDecks();
  return cloudList.find((d) => d.id === deckId)?.cards || [];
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
