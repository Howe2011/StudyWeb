import {
  cacheLocalQuizDeck,
  CloudQuizCard,
  CloudQuizDeck,
  deleteCloudDeck,
  getCachedCloudDeckCards,
  loadCloudDecks,
  readCachedCloudDecks,
  saveCloudDeck,
  updateCloudDeckFull,
  updateCloudDeckMeta,
} from './liveQuizCloud';
import { parseQuizInputText } from './quizMcq';
import { QuizDeckDetail, QuizDeckSummary } from '../types';

export type McqBackendMode = 'server' | 'cloud';

let serverBlockedUntil = 0;
let inflightDecksFetch: Promise<{ decks: QuizDeckSummary[]; mode: McqBackendMode }> | null = null;
let lastDecksResult: { decks: QuizDeckSummary[]; mode: McqBackendMode; ts: number } | null = null;
const DECKS_CACHE_TTL_MS = 2500;

export function isServerReachable(): boolean {
  return Date.now() >= serverBlockedUntil;
}

export function markServerUnavailable() {
  serverBlockedUntil = Date.now() + 45_000;
}

export function invalidateMcqDecksCache() {
  lastDecksResult = null;
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs = 2500
): Promise<Response> {
  const controller = new AbortController();
  const timer =
    typeof window !== 'undefined'
      ? window.setTimeout(() => controller.abort(), timeoutMs)
      : setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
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

export async function fetchMcqDecksApi(
  preferredMode: McqBackendMode = 'server',
  opts?: { force?: boolean }
): Promise<{ decks: QuizDeckSummary[]; mode: McqBackendMode }> {
  const now = Date.now();
  if (!opts?.force && lastDecksResult && now - lastDecksResult.ts < DECKS_CACHE_TTL_MS) {
    return { decks: lastDecksResult.decks, mode: lastDecksResult.mode };
  }
  if (!opts?.force && inflightDecksFetch) {
    return inflightDecksFetch;
  }

  const run = async (): Promise<{ decks: QuizDeckSummary[]; mode: McqBackendMode }> => {
    if (preferredMode === 'cloud' || !isServerReachable()) {
      const cloudList = await loadCloudDecks();
      return { decks: cloudList, mode: 'cloud' };
    }
    try {
      const [res, cloudList] = await Promise.all([
        fetchWithTimeout('/api/quiz/decks', {}, 1800),
        loadCloudDecks().catch(() => readCachedCloudDecks()),
      ]);
      const contentType = res.headers.get('content-type') || '';
      if (!contentType.includes('application/json') || res.status >= 500 || res.status === 404) {
        markServerUnavailable();
        return { decks: cloudList, mode: 'cloud' };
      }
      const data = (await res.json()) as { decks?: QuizDeckSummary[]; error?: string };
      if (!res.ok) throw new Error(data.error || 'Could not load decks.');
      const serverDecks = Array.isArray(data.decks) ? data.decks : [];
      const byId = new Map<string, QuizDeckSummary>();
      for (const d of cloudList) {
        if (d && d.id) byId.set(d.id, d);
      }
      for (const d of serverDecks) {
        if (d && d.id) byId.set(d.id, d);
      }
      const merged = Array.from(byId.values()).sort((a, b) =>
        a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0
      );
      return { decks: merged, mode: 'server' };
    } catch {
      markServerUnavailable();
      const cloudList = await loadCloudDecks().catch(() => readCachedCloudDecks());
      return { decks: cloudList, mode: 'cloud' };
    }
  };

  const promise = run()
    .then((result) => {
      lastDecksResult = { ...result, ts: Date.now() };
      return result;
    })
    .finally(() => {
      if (inflightDecksFetch === promise) {
        inflightDecksFetch = null;
      }
    });

  inflightDecksFetch = promise;
  return promise;
}

export async function persistMcqDeckApi(
  mode: McqBackendMode,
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

  const cleanCards = rawCards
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

  if (!cleanCards.length) {
    throw new Error(
      'No valid questions found. Add or paste at least 1 question with an answer.'
    );
  }

  if (mode === 'server' && isServerReachable()) {
    try {
      const res = await fetchWithTimeout(
        '/api/quiz/decks',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: cleanTitle,
            subject: cleanSubject,
            cards: cleanCards,
          }),
        },
        3000
      );
      const contentType = res.headers.get('content-type') || '';
      if (res.ok && contentType.includes('application/json')) {
        const data = (await res.json()) as { deck?: QuizDeckDetail };
        if (data.deck) {
          cacheLocalQuizDeck({
            ...data.deck,
            cards: Array.isArray(data.deck.cards) ? data.deck.cards : [],
            updatedAt: new Date().toISOString(),
            pendingSync: false,
          });
          if (!options?.suppressEvent) notifyMcqDecksUpdated();
          return { deck: data.deck, mode: 'server' };
        }
      }
      markServerUnavailable();
    } catch {
      markServerUnavailable();
    }
  }

  const deck = await saveCloudDeck(cleanTitle, cleanCards, cleanSubject);
  if (!options?.suppressEvent) notifyMcqDecksUpdated();
  return { deck, mode: 'cloud' };
}

export async function updateMcqDeckFullApi(
  mode: McqBackendMode,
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
    ? updates.cards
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
        .filter((c) => c.question && c.answer)
    : undefined;

  if (mode === 'server' && isServerReachable()) {
    try {
      const res = await fetchWithTimeout(
        `/api/quiz/decks/${encodeURIComponent(deckId)}`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...(typeof updates.title === 'string' ? { title: updates.title } : {}),
            ...(typeof updates.subject === 'string' ? { subject: updates.subject } : {}),
            ...(cleanCards ? { cards: cleanCards } : {}),
          }),
        },
        3000
      );
      const contentType = res.headers.get('content-type') || '';
      if (res.ok && contentType.includes('application/json')) {
        const data = (await res.json()) as { deck?: QuizDeckDetail };
        if (data.deck) {
          cacheLocalQuizDeck({
            ...data.deck,
            cards: Array.isArray(data.deck.cards) ? data.deck.cards : [],
            updatedAt: new Date().toISOString(),
            pendingSync: false,
          });
          notifyMcqDecksUpdated();
          return { deck: data.deck, mode: 'server' };
        }
      }
      if (res.status !== 404) {
        markServerUnavailable();
      }
    } catch {
      markServerUnavailable();
    }
  }

  const updated = await updateCloudDeckFull(deckId, {
    ...(typeof updates.title === 'string' ? { title: updates.title } : {}),
    ...(typeof updates.subject === 'string' ? { subject: updates.subject } : {}),
    ...(cleanCards ? { cards: cleanCards } : {}),
  });
  notifyMcqDecksUpdated();
  return { deck: updated, mode: 'cloud' };
}

export async function updateMcqDeckMetaApi(
  mode: McqBackendMode,
  deckId: string,
  updates: { title?: string; subject?: string }
): Promise<McqBackendMode> {
  if (mode === 'server' && isServerReachable()) {
    try {
      const res = await fetchWithTimeout(
        `/api/quiz/decks/${encodeURIComponent(deckId)}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(updates),
        },
        2500
      );
      const contentType = res.headers.get('content-type') || '';
      if (contentType.includes('application/json') && (res.ok || res.status === 404)) {
        await updateCloudDeckMeta(deckId, updates).catch(() => null);
        notifyMcqDecksUpdated();
        return 'server';
      }
      markServerUnavailable();
    } catch {
      markServerUnavailable();
    }
  }
  await updateCloudDeckMeta(deckId, updates);
  notifyMcqDecksUpdated();
  return 'cloud';
}

export async function loadMcqDeckCardsApi(
  mode: McqBackendMode,
  deckId: string
): Promise<CloudQuizCard[]> {
  // Fast local cache check (instant 0ms load when deck is cached locally)
  const localCards = getCachedCloudDeckCards(deckId);
  if (localCards && localCards.length > 0) {
    return localCards;
  }

  if (mode === 'cloud' || !isServerReachable()) {
    const cloudList = await loadCloudDecks();
    return cloudList.find((d) => d.id === deckId)?.cards || [];
  }

  try {
    const res = await fetchWithTimeout(`/api/quiz/decks/${encodeURIComponent(deckId)}`, {}, 1500);
    const contentType = res.headers.get('content-type') || '';
    if (res.ok && contentType.includes('application/json')) {
      const data = (await res.json()) as { deck?: CloudQuizDeck };
      if (data.deck && Array.isArray(data.deck.cards)) {
        cacheLocalQuizDeck({
          ...data.deck,
          updatedAt: new Date().toISOString(),
          pendingSync: false,
        });
        return data.deck.cards;
      }
    } else if (res.status >= 500 || !contentType.includes('application/json')) {
      markServerUnavailable();
    }
  } catch {
    markServerUnavailable();
  }
  const cloudList = await loadCloudDecks();
  const found = cloudList.find((d) => d.id === deckId);
  return found?.cards || [];
}

export async function deleteMcqDeckApi(
  mode: McqBackendMode,
  deckId: string,
  options?: { suppressEvent?: boolean }
): Promise<McqBackendMode> {
  if (mode === 'server' && isServerReachable()) {
    try {
      const res = await fetchWithTimeout(
        `/api/quiz/decks/${encodeURIComponent(deckId)}`,
        { method: 'DELETE' },
        2500
      );
      const contentType = res.headers.get('content-type') || '';
      if (contentType.includes('application/json') && (res.ok || res.status === 404)) {
        await deleteCloudDeck(deckId);
        if (!options?.suppressEvent) notifyMcqDecksUpdated();
        return 'server';
      }
      markServerUnavailable();
    } catch {
      markServerUnavailable();
    }
  }
  await deleteCloudDeck(deckId);
  if (!options?.suppressEvent) notifyMcqDecksUpdated();
  return 'cloud';
}
