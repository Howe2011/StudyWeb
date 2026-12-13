import {
  CloudQuizCard,
  deleteCloudDeck,
  getCachedCloudDeckCards,
  loadCloudDecks,
  readCachedCloudDecks,
  saveCloudDeck,
  updateCloudDeckMeta,
} from './liveQuizCloud';
import { parseQuizInputText } from './quizMcq';
import { QuizDeckSummary } from '../types';

export type McqBackendMode = 'server' | 'cloud';

let serverBlockedUntil = 0;

function isServerReachable(): boolean {
  return Date.now() >= serverBlockedUntil;
}

function markServerUnavailable() {
  serverBlockedUntil = Date.now() + 45_000;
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
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('studyweb:mcq-decks-updated'));
  }
}

export async function fetchMcqDecksApi(
  preferredMode: McqBackendMode = 'server'
): Promise<{ decks: QuizDeckSummary[]; mode: McqBackendMode }> {
  if (preferredMode === 'cloud' || !isServerReachable()) {
    const cloudList = await loadCloudDecks();
    return { decks: cloudList, mode: 'cloud' };
  }
  try {
    const [res, cloudList] = await Promise.all([
      fetchWithTimeout('/api/quiz/decks', {}, 2500),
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
}

export async function persistMcqDeckApi(
  mode: McqBackendMode,
  title: string,
  payload: {
    subject?: string;
    csvText?: string;
    rawText?: string;
    cards?: Array<{ question: string; answer: string; section: string; options?: string[] }>;
  },
  options?: { suppressEvent?: boolean }
): Promise<{ deck: QuizDeckSummary; mode: McqBackendMode }> {
  const cleanSubject = String(payload.subject || '').trim() || 'General';
  if (mode === 'server' && isServerReachable()) {
    try {
      const res = await fetchWithTimeout(
        '/api/quiz/decks',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title, ...payload, subject: cleanSubject }),
        },
        3000
      );
      const contentType = res.headers.get('content-type') || '';
      if (contentType.includes('application/json') && res.status < 500 && res.status !== 404) {
        const data = (await res.json()) as { deck?: QuizDeckSummary; error?: string };
        if (!res.ok || !data.deck) throw new Error(data.error || 'Failed to save set.');
        if (!options?.suppressEvent) notifyMcqDecksUpdated();
        return { deck: data.deck, mode: 'server' };
      }
      markServerUnavailable();
    } catch (err) {
      if (err instanceof Error && err.name !== 'AbortError' && !(err instanceof TypeError)) {
        throw err;
      }
      markServerUnavailable();
    }
  }
  const rawSource = payload.rawText ?? payload.csvText;
  const cards =
    payload.cards && payload.cards.length > 0
      ? payload.cards
      : rawSource
      ? parseQuizInputText(rawSource).cards
      : [];
  const deck = await saveCloudDeck(title, cards, cleanSubject);
  if (!options?.suppressEvent) notifyMcqDecksUpdated();
  return { deck, mode: 'cloud' };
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
      if (contentType.includes('application/json') && res.status < 500) {
        if (res.ok) {
          await updateCloudDeckMeta(deckId, updates).catch(() => null);
          notifyMcqDecksUpdated();
          return 'server';
        }
        if (res.status === 404) {
          await updateCloudDeckMeta(deckId, updates);
          notifyMcqDecksUpdated();
          return 'server';
        }
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error || 'Failed to update set.');
      }
      markServerUnavailable();
    } catch (err) {
      if (err instanceof Error && err.name !== 'AbortError' && !(err instanceof TypeError)) {
        throw err;
      }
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
  if (mode === 'cloud' || !isServerReachable()) {
    if (localCards) return localCards;
    const cloudList = await loadCloudDecks();
    return cloudList.find((d) => d.id === deckId)?.cards || [];
  }

  if (localCards) {
    return localCards;
  }

  try {
    const res = await fetchWithTimeout(`/api/quiz/decks/${encodeURIComponent(deckId)}`, {}, 2200);
    const contentType = res.headers.get('content-type') || '';
    if (res.ok && contentType.includes('application/json')) {
      const data = (await res.json()) as { deck?: { cards?: CloudQuizCard[] } };
      if (data.deck && Array.isArray(data.deck.cards)) {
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
  deckId: string
): Promise<McqBackendMode> {
  if (mode === 'server' && isServerReachable()) {
    try {
      const res = await fetchWithTimeout(
        `/api/quiz/decks/${encodeURIComponent(deckId)}`,
        { method: 'DELETE' },
        2500
      );
      const contentType = res.headers.get('content-type') || '';
      if (contentType.includes('application/json') && res.status < 500) {
        if (res.ok || res.status === 404) {
          await deleteCloudDeck(deckId);
          notifyMcqDecksUpdated();
          return 'server';
        }
        throw new Error('Delete failed.');
      }
      markServerUnavailable();
    } catch (err) {
      if (err instanceof Error && err.name !== 'AbortError' && !(err instanceof TypeError)) {
        throw err;
      }
      markServerUnavailable();
    }
  }
  await deleteCloudDeck(deckId);
  notifyMcqDecksUpdated();
  return 'cloud';
}
