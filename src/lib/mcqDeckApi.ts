import {
  CloudQuizCard,
  deleteCloudDeck,
  loadCloudDecks,
  saveCloudDeck,
  updateCloudDeckMeta,
} from './liveQuizCloud';
import { parseQuizInputText } from './quizMcq';
import { QuizDeckSummary } from '../types';

export type McqBackendMode = 'server' | 'cloud';

export async function fetchMcqDecksApi(
  preferredMode: McqBackendMode = 'server'
): Promise<{ decks: QuizDeckSummary[]; mode: McqBackendMode }> {
  if (preferredMode === 'cloud') {
    const cloudList = await loadCloudDecks();
    return { decks: cloudList, mode: 'cloud' };
  }
  try {
    const res = await fetch('/api/quiz/decks');
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      const cloudList = await loadCloudDecks();
      return { decks: cloudList, mode: 'cloud' };
    }
    const data = (await res.json()) as { decks?: QuizDeckSummary[]; error?: string };
    if (!res.ok) throw new Error(data.error || 'Could not load decks.');
    return { decks: Array.isArray(data.decks) ? data.decks : [], mode: 'server' };
  } catch {
    const cloudList = await loadCloudDecks();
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
  }
): Promise<{ deck: QuizDeckSummary; mode: McqBackendMode }> {
  const cleanSubject = String(payload.subject || '').trim() || 'General';
  if (mode === 'server') {
    const res = await fetch('/api/quiz/decks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title, ...payload, subject: cleanSubject }),
    });
    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      const data = (await res.json()) as { deck?: QuizDeckSummary; error?: string };
      if (!res.ok || !data.deck) throw new Error(data.error || 'Failed to save set.');
      return { deck: data.deck, mode: 'server' };
    }
  }
  const rawSource = payload.rawText ?? payload.csvText;
  const cards = rawSource ? parseQuizInputText(rawSource).cards : payload.cards || [];
  const deck = await saveCloudDeck(title, cards, cleanSubject);
  return { deck, mode: 'cloud' };
}

export async function updateMcqDeckMetaApi(
  mode: McqBackendMode,
  deckId: string,
  updates: { title?: string; subject?: string }
): Promise<McqBackendMode> {
  if (mode === 'server') {
    try {
      const res = await fetch(`/api/quiz/decks/${encodeURIComponent(deckId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(updates),
      });
      const contentType = res.headers.get('content-type') || '';
      if (contentType.includes('application/json')) {
        if (res.ok) return 'server';
        if (res.status === 404) {
          const cloudUpdated = await updateCloudDeckMeta(deckId, updates);
          if (cloudUpdated) return 'cloud';
        }
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error || 'Failed to update set.');
      }
    } catch (err) {
      if (err instanceof TypeError) {
        const cloudUpdated = await updateCloudDeckMeta(deckId, updates);
        if (cloudUpdated) return 'cloud';
      }
      throw err;
    }
  }
  await updateCloudDeckMeta(deckId, updates);
  return 'cloud';
}

export async function loadMcqDeckCardsApi(
  mode: McqBackendMode,
  deckId: string
): Promise<CloudQuizCard[]> {
  if (mode === 'server') {
    try {
      const res = await fetch(`/api/quiz/decks/${encodeURIComponent(deckId)}`);
      const contentType = res.headers.get('content-type') || '';
      if (res.ok && contentType.includes('application/json')) {
        const data = (await res.json()) as { deck?: { cards?: CloudQuizCard[] } };
        if (data.deck && Array.isArray(data.deck.cards)) {
          return data.deck.cards;
        }
      }
    } catch {
      // fallback to cloud
    }
  }
  const cloudList = await loadCloudDecks();
  const found = cloudList.find((d) => d.id === deckId);
  return found?.cards || [];
}

export async function deleteMcqDeckApi(
  mode: McqBackendMode,
  deckId: string
): Promise<McqBackendMode> {
  if (mode === 'server') {
    const res = await fetch(`/api/quiz/decks/${encodeURIComponent(deckId)}`, { method: 'DELETE' });
    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      if (res.ok) return 'server';
      if (res.status === 404) {
        await deleteCloudDeck(deckId);
        return 'cloud';
      }
      throw new Error('Delete failed.');
    }
  }
  await deleteCloudDeck(deckId);
  return 'cloud';
}
