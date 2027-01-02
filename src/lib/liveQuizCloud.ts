import { signInAnonymously } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from '../firebase';
import { buildApiHeaders } from './apiAuthHeaders';
import {
  buildSafeBlankPrompt,
  decodeQuizSubmission,
  encodeQuizSubmission,
  extractKeyPhraseChallenge,
  gradeKeyPhraseAttempt,
  type QuizAnswerMode,
} from './adaptivePractice';
import { normalizeBrawlDifficulty } from './brawlDifficulty';
import { getByokConfig } from './byokStore';
import { fastLocalQuizCheck, smartSemanticFallbackCheck } from './quizGrader';
import {
  buildMcqChoices,
  cryptoShuffle,
  isMcqSelectionCorrect,
  shuffleMcqChoices,
  type BrawlPlayMode,
  type QuizGameMode,
  type QuizQuestionFormat,
} from './quizMcq';
import {
  BrawlDifficulty,
  QuizBrawlQuestion,
  QuizBrawlStats,
  QuizDeckSummary,
  QuizPlayerState,
  QuizRoomState,
} from '../types';

export interface CloudQuizCard {
  id: string;
  question: string;
  answer: string;
  section: string;
  position: number;
  options?: string[];
  correctIndex?: number;
  choices?: string[];
  cardId?: string;
  learningItemId?: string;
  explanation?: string;
  difficulty?: 'easy' | 'medium' | 'hard';
}

export interface CloudQuizDeck extends QuizDeckSummary {
  cards: CloudQuizCard[];
  ownerId?: string;
  updatedAt?: string;
  pendingSync?: boolean;
}

export interface CloudPlayerDoc {
  id: string;
  uid: string;
  nickname: string;
  isHost: boolean;
  score: number;
  streak: number;
  bestStreak: number;
  correctCount: number;
  connected: boolean;
  hasSubmitted: boolean;
  gradingStatus: 'grading' | 'done' | null;
  pendingAnswer?: string;
  pendingSubmittedAt?: number;
  pendingQuestionIndex?: number;
  pendingRoundId?: string;
  lastSubmissionJson?: string | null;
  brawlStatsJson?: string | null;
}

const LEGACY_LOCAL_DECKS_KEY = 'studydeck_cloud_quiz_decks_v1';
const LOCAL_DECKS_KEY_PREFIX = 'studydeck_cloud_quiz_decks_v2:';
const LEGACY_MIGRATED_PREFIX = 'studydeck_cloud_quiz_decks_v2_migrated:';
const ROOM_CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';

function makeId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function makeRoundId(index: number): string {
  return `r_${index}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

function generateCandidateCode(): string {
  let code = '';
  for (let i = 0; i < 4; i++) {
    code += ROOM_CODE_CHARS[Math.floor(Math.random() * ROOM_CODE_CHARS.length)];
  }
  return code;
}

export function shuffleCards<T>(arr: T[]): T[] {
  return cryptoShuffle(arr);
}

export function prepareFreshCloudQuestions(
  questions: CloudQuizCard[],
  opts?: { preserveOrder?: boolean }
): CloudQuizCard[] {
  const ordered = opts?.preserveOrder ? [...questions] : shuffleCards(questions);
  return ordered.map((q) => {
    const baseChoices =
      Array.isArray(q.options) && q.options.length >= 2
        ? q.options
        : q.choices && q.choices.length >= 2
        ? q.choices
        : null;
    return baseChoices
      ? { ...q, choices: shuffleMcqChoices(baseChoices, q.choices) }
      : q;
  });
}

export function calculateQuizPoints(
  elapsedMs: number,
  timerSeconds: number,
  newStreak: number
): { basePoints: number; streakBonus: number; total: number } {
  const totalMs = Math.max(1000, timerSeconds * 1000);
  const clampedElapsed = Math.max(0, Math.min(totalMs, elapsedMs));
  const remainingRatio = (totalMs - clampedElapsed) / totalMs;
  const basePoints = 500 + Math.round(500 * remainingRatio);
  const streakBonus = newStreak >= 2 ? Math.min(300, (newStreak - 1) * 100) : 0;
  return {
    basePoints,
    streakBonus,
    total: basePoints + streakBonus,
  };
}

export async function gradeAnswerViaVercelOrLocal(
  question: string,
  officialAnswer: string,
  studentAnswer: string
): Promise<{ correct: boolean; source: 'local' | 'ai' | 'fallback'; reason?: string }> {
  const trimmed = String(studentAnswer || '').trim();
  if (!trimmed) {
    return { correct: false, source: 'local' };
  }
  if (fastLocalQuizCheck(trimmed, officialAnswer)) {
    return { correct: true, source: 'local' };
  }

  const byok = getByokConfig();
  if (!byok?.apiKey) {
    return {
      correct: smartSemanticFallbackCheck(trimmed, officialAnswer),
      source: 'fallback',
    };
  }

  const controller = new AbortController();
  const abortTimer = window.setTimeout(() => controller.abort(), 8500);
  try {
    const res = await fetch('/api/quiz/grade', {
      method: 'POST',
      headers: await buildApiHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        question,
        officialAnswer,
        studentAnswer: trimmed,
        byok,
      }),
      signal: controller.signal,
    });
    const contentType = res.headers.get('content-type') || '';
    if (!res.ok || !contentType.includes('application/json')) {
      return {
        correct: smartSemanticFallbackCheck(trimmed, officialAnswer),
        source: 'fallback',
      };
    }
    const data = (await res.json()) as {
      correct?: boolean;
      source?: 'local' | 'ai' | 'fallback';
      reason?: string;
    };
    return {
      correct: Boolean(data.correct),
      source: data.source || 'ai',
      reason: typeof data.reason === 'string' ? data.reason : undefined,
    };
  } catch {
    return {
      correct: smartSemanticFallbackCheck(trimmed, officialAnswer),
      source: 'fallback',
    };
  } finally {
    window.clearTimeout(abortTimer);
  }
}

function rejectAfter<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer =
      typeof window !== 'undefined'
        ? window.setTimeout(() => {
            if (!settled) {
              settled = true;
              reject(new Error(message));
            }
          }, ms)
        : setTimeout(() => {
            if (!settled) {
              settled = true;
              reject(new Error(message));
            }
          }, ms);
    promise
      .then((val) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(val);
        }
      })
      .catch((err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(err);
        }
      });
  });
}

export async function ensureQuizAuthUid(): Promise<string> {
  const readUid = (): string | undefined => auth.currentUser?.uid;
  const existingUid = readUid();
  if (existingUid) {
    return existingUid;
  }
  await withTimeout(auth.authStateReady().catch(() => undefined), 2200, undefined);
  const readyUid = readUid();
  if (readyUid) {
    return readyUid;
  }
  try {
    const cred = await rejectAfter(
      signInAnonymously(auth),
      4500,
      'Timed out signing in for multiplayer. Please try again or sign in with Google.'
    );
    return cred.user.uid;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(
      `Sign in with Google (top right) to host or join multiplayer rooms (${msg}).`
    );
  }
}

let memoryDecksCache: CloudQuizDeck[] | null = null;
let memoryDecksOwnerKey: string | null = null;
let inflightLoadCloudDecks: Promise<CloudQuizDeck[]> | null = null;
let inflightLoadOwnerKey: string | null = null;
const pendingDeleteIds = new Set<string>();
let decksMutationEpoch = 0;
const deckMutationEpochById = new Map<string, number>();
const deckDeletedEpochById = new Map<string, number>();

export const DECK_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;
export const MAX_DECK_CARDS = 5000;
export const MAX_SECTIONS_JSON_SIZE = 50_000;
export const MAX_CARDS_JSON_SIZE = 650_000;
const DECK_WRITE_TIMEOUT_MS = 6000;
const AUTH_READY_TIMEOUT_MS = 1500;
const TIMEOUT_SENTINEL = '__STUDYWEB_TIMEOUT__';

function bumpDeckMutationEpoch(deckId: string): number {
  decksMutationEpoch += 1;
  deckMutationEpochById.set(deckId, decksMutationEpoch);
  return decksMutationEpoch;
}

export function getSignedInDeckUid(): string | null {
  const user = auth.currentUser;
  return user && !user.isAnonymous ? user.uid : null;
}

export function getDeckOwnerKey(): string {
  return getSignedInDeckUid() || 'guest';
}

async function waitForDeckOwnerKey(): Promise<string> {
  if (!auth.currentUser) {
    await withTimeout(auth.authStateReady().catch(() => undefined), AUTH_READY_TIMEOUT_MS, undefined);
  }
  return getDeckOwnerKey();
}

function getLocalDecksStorageKey(ownerKey: string): string {
  return `${LOCAL_DECKS_KEY_PREFIX}${ownerKey}`;
}

export function invalidateInflightCloudDecksLoad(): void {
  inflightLoadCloudDecks = null;
  inflightLoadOwnerKey = null;
}

export function resetCloudDecksCache(): void {
  memoryDecksCache = null;
  memoryDecksOwnerKey = null;
  inflightLoadCloudDecks = null;
  inflightLoadOwnerKey = null;
  deckMutationEpochById.clear();
  deckDeletedEpochById.clear();
}

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise<T>((resolve) => {
    let settled = false;
    const timer =
      typeof window !== 'undefined'
        ? window.setTimeout(() => {
            if (!settled) {
              settled = true;
              resolve(fallback);
            }
          }, ms)
        : setTimeout(() => {
            if (!settled) {
              settled = true;
              resolve(fallback);
            }
          }, ms);
    promise
      .then((val) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(val);
        }
      })
      .catch(() => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(fallback);
        }
      });
  });
}

function readLocalDecksFor(ownerKey: string): CloudQuizDeck[] {
  if (memoryDecksCache && memoryDecksOwnerKey === ownerKey) {
    return memoryDecksCache;
  }
  try {
    const raw = localStorage.getItem(getLocalDecksStorageKey(ownerKey));
    const parsed = raw ? JSON.parse(raw) : [];
    const list = Array.isArray(parsed)
      ? (parsed as CloudQuizDeck[]).filter(
          (d) => d && d.id && !pendingDeleteIds.has(d.id) && (!d.ownerId || d.ownerId === ownerKey)
        )
      : [];
    if (getDeckOwnerKey() === ownerKey) {
      memoryDecksCache = list;
      memoryDecksOwnerKey = ownerKey;
    }
    return list;
  } catch {
    return [];
  }
}

function writeLocalDecksFor(ownerKey: string, decks: CloudQuizDeck[]): boolean {
  if (getDeckOwnerKey() === ownerKey) {
    memoryDecksCache = decks;
    memoryDecksOwnerKey = ownerKey;
  }
  try {
    localStorage.setItem(getLocalDecksStorageKey(ownerKey), JSON.stringify(decks));
    return true;
  } catch {
    return false;
  }
}

function readLocalDecks(): CloudQuizDeck[] {
  return readLocalDecksFor(getDeckOwnerKey());
}

function writeLocalDecks(decks: CloudQuizDeck[]): boolean {
  return writeLocalDecksFor(getDeckOwnerKey(), decks);
}

function clearPendingSyncIfUnchanged(
  ownerKey: string,
  deckId: string,
  expectedUpdatedAt: string
): void {
  if (getDeckOwnerKey() !== ownerKey) return;
  const current = readLocalDecksFor(ownerKey);
  let changed = false;
  const next = current.map((d) => {
    if (d.id === deckId && d.pendingSync && d.updatedAt === expectedUpdatedAt) {
      changed = true;
      return { ...d, pendingSync: false };
    }
    return d;
  });
  if (changed) {
    writeLocalDecksFor(ownerKey, next);
  }
}

function revertLocalDeckIfEpochMatches(
  ownerKey: string,
  deckId: string,
  expectedEpoch: number,
  previousDeck: CloudQuizDeck | null
): void {
  if (deckMutationEpochById.get(deckId) !== expectedEpoch) return;
  const current = readLocalDecksFor(ownerKey).filter((d) => d.id !== deckId);
  const restored = previousDeck ? [previousDeck, ...current] : current;
  writeLocalDecksFor(ownerKey, sortDecksNewestFirst(restored));
}

function migrateLegacyLocalDecksOnce(ownerKey: string): void {
  try {
    const flagKey = `${LEGACY_MIGRATED_PREFIX}${ownerKey}`;
    if (localStorage.getItem(flagKey)) return;
    const raw = localStorage.getItem(LEGACY_LOCAL_DECKS_KEY);
    if (!raw) {
      localStorage.setItem(flagKey, '1');
      return;
    }
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0) {
      localStorage.removeItem(LEGACY_LOCAL_DECKS_KEY);
      localStorage.setItem(flagKey, '1');
      return;
    }
    // Only carry over decks explicitly awaiting upload (`pendingSync: true`) so
    // cached decks from other accounts or the old shared server never leak in.
    const toMigrate: CloudQuizDeck[] = [];
    const remaining: CloudQuizDeck[] = [];
    for (const item of parsed as CloudQuizDeck[]) {
      if (
        item &&
        item.id &&
        item.pendingSync === true &&
        (!item.ownerId || item.ownerId === ownerKey)
      ) {
        toMigrate.push({ ...item, ownerId: ownerKey });
      } else if (item && item.id && item.pendingSync === true) {
        remaining.push(item);
      }
    }
    if (toMigrate.length > 0) {
      const existing = readLocalDecksFor(ownerKey);
      const existingIds = new Set(existing.map((d) => d.id));
      const additions = toMigrate.filter((d) => !existingIds.has(d.id));
      if (additions.length > 0) {
        writeLocalDecksFor(ownerKey, [...additions, ...existing]);
      }
    }
    if (remaining.length > 0) {
      localStorage.setItem(LEGACY_LOCAL_DECKS_KEY, JSON.stringify(remaining));
    } else {
      localStorage.removeItem(LEGACY_LOCAL_DECKS_KEY);
    }
    localStorage.setItem(flagKey, '1');
  } catch {
    // ignore migration errors
  }
}

export function readCachedCloudDecks(): CloudQuizDeck[] {
  return readLocalDecks();
}

export function cacheLocalQuizDeck(deck: CloudQuizDeck): void {
  const ownerKey = getDeckOwnerKey();
  pendingDeleteIds.delete(deck.id);
  const existing = readLocalDecksFor(ownerKey);
  const tagged: CloudQuizDeck = { ...deck, ownerId: ownerKey };
  const nextList = [tagged, ...existing.filter((d) => d.id !== deck.id)];
  writeLocalDecksFor(ownerKey, nextList);
}

export function removeCachedQuizDeck(deckId: string): void {
  const remaining = readLocalDecks().filter((d) => d.id !== deckId);
  writeLocalDecks(remaining);
}

export function getCachedCloudDeckCards(deckId: string): CloudQuizCard[] | null {
  const found = readLocalDecks().find((d) => d.id === deckId);
  return found && Array.isArray(found.cards) && found.cards.length > 0 ? found.cards : null;
}

function buildSectionsFromCards(cards: CloudQuizCard[]): Array<{ name: string; count: number }> {
  const map = new Map<string, number>();
  cards.forEach((c) => {
    const sec = (c.section || 'General').trim() || 'General';
    map.set(sec, (map.get(sec) || 0) + 1);
  });
  return Array.from(map.entries()).map(([name, count]) => ({ name, count }));
}

function utf8Length(value: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(value).length;
  }
  return value.length;
}

export function getFirestoreErrorCode(err: unknown): string {
  if (!err) return '';
  if (err instanceof Error && err.message === TIMEOUT_SENTINEL) {
    return 'deadline-exceeded';
  }
  const raw = (err as { code?: unknown }).code;
  if (typeof raw !== 'string') return '';
  return raw.trim().toLowerCase().replace(/^[a-z-]+\//, '');
}

export function isTransientFirestoreError(err: unknown): boolean {
  const code = getFirestoreErrorCode(err);
  if (
    code === 'unavailable' ||
    code === 'deadline-exceeded' ||
    code === 'aborted' ||
    code === 'internal' ||
    code === 'unknown' ||
    code === 'cancelled' ||
    code === 'network-request-failed'
  ) {
    return true;
  }
  if (!code && err instanceof Error) {
    const msg = err.message.toLowerCase();
    return (
      msg.includes('network') ||
      msg.includes('offline') ||
      msg.includes('timed out') ||
      msg.includes('timeout') ||
      msg.includes('failed to fetch')
    );
  }
  return false;
}

function describeFirestoreWriteError(err: unknown): string {
  const code = getFirestoreErrorCode(err);
  if (code === 'permission-denied' || code === 'unauthenticated') {
    return 'Permission denied while saving to cloud sync. Make sure you are signed in to the account that owns this quiz and try again.';
  }
  if (code === 'resource-exhausted') {
    return 'Cloud storage quota was reached while saving this quiz. Please try again later.';
  }
  if (code === 'invalid-argument' || code === 'failed-precondition') {
    return 'This quiz could not be saved because its data is invalid or too large. Try shortening or splitting it into two decks.';
  }
  if (code === 'unavailable' || code === 'deadline-exceeded') {
    return 'Could not reach the server. Please check your connection and try again.';
  }
  return err instanceof Error && err.message
    ? err.message
    : 'Could not save quiz changes to cloud sync.';
}

export interface IncomingQuizCard {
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

export function normalizeDeckCards(rawCards: IncomingQuizCard[]): CloudQuizCard[] {
  const seenIds = new Set<string>();
  return rawCards
    .map((c, idx) => {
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
      const rawId = typeof c.id === 'string' ? c.id.trim().slice(0, 128) : '';
      let cardId = rawId && DECK_ID_RE.test(rawId) && !seenIds.has(rawId) ? rawId : makeId('card');
      while (seenIds.has(cardId)) {
        cardId = makeId('card');
      }
      seenIds.add(cardId);
      return {
        id: cardId,
        question: String(c.question || '').trim(),
        answer: resolvedAnswer,
        section: String(c.section || '').trim() || 'General',
        position: idx,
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

function resolveDeckSerialization(deck: CloudQuizDeck) {
  const cleanTitle = String(deck.title || 'Untitled Deck').trim().slice(0, 140) || 'Untitled Deck';
  const cleanSubject = String(deck.subject || 'General').trim().slice(0, 100) || 'General';
  const cards = Array.isArray(deck.cards) ? deck.cards : [];
  const sections =
    Array.isArray(deck.sections) && deck.sections.length > 0
      ? deck.sections
      : buildSectionsFromCards(cards);
  return {
    cleanTitle,
    cleanSubject,
    cardCount: cards.length,
    sectionsJson: JSON.stringify(sections),
    cardsJson: JSON.stringify(cards),
  };
}

export function validateFirestoreDeckLimits(
  deck: CloudQuizDeck
): { ok: true; sectionsJson: string; cardsJson: string } | { ok: false; message: string } {
  if (!deck.id || !DECK_ID_RE.test(deck.id)) {
    return { ok: false, message: 'This quiz has an invalid ID and cannot be synced.' };
  }
  const { cardCount, sectionsJson, cardsJson } = resolveDeckSerialization(deck);
  if (cardCount < 0 || cardCount > MAX_DECK_CARDS) {
    return {
      ok: false,
      message: `A quiz can have at most ${MAX_DECK_CARDS.toLocaleString()} questions. Split it into smaller decks and try again.`,
    };
  }
  const sectionsSize = Math.max(sectionsJson.length, utf8Length(sectionsJson));
  if (sectionsSize < 2 || sectionsSize > MAX_SECTIONS_JSON_SIZE) {
    return {
      ok: false,
      message: 'This quiz has too many or overly long section names to save. Shorten the section names and try again.',
    };
  }
  const cardsSize = Math.max(cardsJson.length, utf8Length(cardsJson));
  if (cardsSize < 2 || cardsSize > MAX_CARDS_JSON_SIZE) {
    return {
      ok: false,
      message: 'This quiz is too large to save to cloud sync (max ~650 KB). Split it into two smaller decks and try again.',
    };
  }
  return { ok: true, sectionsJson, cardsJson };
}

export function buildFirestoreDeckPayload(uid: string, deck: CloudQuizDeck) {
  const { cleanTitle, cleanSubject, cardCount, sectionsJson, cardsJson } =
    resolveDeckSerialization(deck);
  return {
    id: deck.id,
    ownerId: uid,
    title: cleanTitle,
    subject: cleanSubject,
    cardCount,
    sectionsJson,
    cardsJson,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
}

export function buildFirestoreDeckUpdatePayload(deck: CloudQuizDeck) {
  const { cleanTitle, cleanSubject, cardCount, sectionsJson, cardsJson } =
    resolveDeckSerialization(deck);
  return {
    title: cleanTitle,
    subject: cleanSubject,
    cardCount,
    sectionsJson,
    cardsJson,
    updatedAt: serverTimestamp(),
  };
}

async function upsertFirestoreDeck(
  uid: string,
  deck: CloudQuizDeck,
  knownExists?: boolean
): Promise<void> {
  const ref = doc(db, 'quizDecks', deck.id);
  if (knownExists === false) {
    try {
      await setDoc(ref, buildFirestoreDeckPayload(uid, deck));
      return;
    } catch (err) {
      const code = getFirestoreErrorCode(err);
      if (code === 'already-exists' || code === 'permission-denied') {
        await updateDoc(ref, buildFirestoreDeckUpdatePayload(deck));
        return;
      }
      throw err;
    }
  }
  try {
    await updateDoc(ref, buildFirestoreDeckUpdatePayload(deck));
  } catch (err) {
    if (getFirestoreErrorCode(err) === 'not-found') {
      await setDoc(ref, buildFirestoreDeckPayload(uid, deck));
      return;
    }
    throw err;
  }
}

function parseFirestoreDeckDoc(docId: string, d: Record<string, unknown>): CloudQuizDeck | null {
  try {
    const cards = JSON.parse(String(d.cardsJson || '[]')) as CloudQuizCard[];
    const sections = JSON.parse(String(d.sectionsJson || '[]')) as Array<{
      name: string;
      count: number;
    }>;
    const createdAtTs = d.createdAt as { toDate?: () => Date } | undefined;
    const updatedAtTs = d.updatedAt as { toDate?: () => Date } | undefined;
    const createdAt =
      createdAtTs && typeof createdAtTs.toDate === 'function'
        ? createdAtTs.toDate().toISOString()
        : new Date().toISOString();
    const updatedAt =
      updatedAtTs && typeof updatedAtTs.toDate === 'function'
        ? updatedAtTs.toDate().toISOString()
        : createdAt;
    return {
      id: docId,
      ownerId: String(d.ownerId || '') || undefined,
      title: String(d.title || 'Untitled Deck'),
      subject: String(d.subject || 'General').trim() || 'General',
      cardCount: Number(d.cardCount || cards.length),
      sections: Array.isArray(sections) ? sections : buildSectionsFromCards(cards),
      cards: Array.isArray(cards) ? cards : [],
      createdAt,
      updatedAt,
    };
  } catch {
    return null;
  }
}

function sortDecksNewestFirst(decks: CloudQuizDeck[]): CloudQuizDeck[] {
  return decks.sort((a, b) =>
    a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0
  );
}

export async function loadSingleCloudDeck(deckId: string): Promise<CloudQuizDeck | null> {
  if (!deckId || pendingDeleteIds.has(deckId)) return null;
  const ownerKey = await waitForDeckOwnerKey();
  const cached = readLocalDecksFor(ownerKey).find((d) => d.id === deckId) || null;
  const cachedExpected = cached ? Math.max(0, Number(cached.cardCount || 0)) : 0;
  const cachedComplete =
    cached &&
    Array.isArray(cached.cards) &&
    cached.cards.length > 0 &&
    (cachedExpected === 0 || cached.cards.length >= cachedExpected);
  if (cachedComplete) {
    return cached;
  }
  const uid = getSignedInDeckUid();
  if (!uid || uid !== ownerKey || !DECK_ID_RE.test(deckId)) {
    return cached;
  }
  const loadStartEpoch = decksMutationEpoch;
  try {
    const snap = await withTimeout(getDoc(doc(db, 'quizDecks', deckId)), 5000, null);
    if (!snap || !snap.exists()) return cached;
    if (getDeckOwnerKey() !== uid || pendingDeleteIds.has(deckId)) return null;
    if ((deckDeletedEpochById.get(deckId) ?? 0) > loadStartEpoch) return null;
    const parsed = parseFirestoreDeckDoc(snap.id, snap.data() as Record<string, unknown>);
    if (!parsed || (parsed.ownerId && parsed.ownerId !== uid)) return null;
    const latestLocal = readLocalDecksFor(uid).find((d) => d.id === deckId) || null;
    if (
      latestLocal &&
      (latestLocal.pendingSync === true || (deckMutationEpochById.get(deckId) ?? 0) > loadStartEpoch)
    ) {
      return latestLocal;
    }
    const tagged: CloudQuizDeck = { ...parsed, ownerId: uid, pendingSync: false };
    const rest = readLocalDecksFor(uid).filter((d) => d.id !== deckId);
    writeLocalDecksFor(uid, sortDecksNewestFirst([tagged, ...rest]));
    return tagged;
  } catch {
    return cached;
  }
}

export async function loadCloudDecks(): Promise<CloudQuizDeck[]> {
  const initialOwnerKey = getDeckOwnerKey();
  if (inflightLoadCloudDecks && inflightLoadOwnerKey === initialOwnerKey) {
    return inflightLoadCloudDecks;
  }

  let promise: Promise<CloudQuizDeck[]>;
  promise = (async () => {
    const ownerKey = await waitForDeckOwnerKey();
    const uid = ownerKey === 'guest' ? null : ownerKey;
    inflightLoadOwnerKey = ownerKey;
    migrateLegacyLocalDecksOnce(ownerKey);

    if (!uid) {
      const localList = readLocalDecksFor('guest');
      const guestDecks = sortDecksNewestFirst(
        localList
          .filter((d) => d && d.id && !pendingDeleteIds.has(d.id) && (!d.ownerId || d.ownerId === 'guest'))
          .map((d) => ({
            ...d,
            ownerId: 'guest',
            subject: String(d.subject || 'General').trim() || 'General',
          }))
      );
      if (getDeckOwnerKey() !== 'guest') return readLocalDecks();
      writeLocalDecksFor('guest', guestDecks);
      return guestDecks;
    }

    const loadStartEpoch = decksMutationEpoch;
    const byId = new Map<string, CloudQuizDeck>();
    const remoteIds = new Set<string>();
    let snap = null;
    try {
      const q = query(collection(db, 'quizDecks'), where('ownerId', '==', uid));
      snap = await withTimeout(getDocs(q), 3500, null);
    } catch {
      snap = null;
    }

    if (getDeckOwnerKey() !== uid) {
      return readLocalDecks();
    }

    const latestLocalList = readLocalDecksFor(uid);

    if (snap) {
      // Firestore is authoritative for signed-in users: never re-upload stale
      // local decks that were deleted elsewhere or belonged to another account.
      snap.forEach((docSnap) => {
        if (pendingDeleteIds.has(docSnap.id)) return;
        if ((deckDeletedEpochById.get(docSnap.id) ?? 0) > loadStartEpoch) return;
        const parsed = parseFirestoreDeckDoc(
          docSnap.id,
          docSnap.data() as Record<string, unknown>
        );
        if (!parsed) return;
        if (parsed.ownerId && parsed.ownerId !== uid) return;
        remoteIds.add(docSnap.id);
        byId.set(docSnap.id, { ...parsed, ownerId: uid, pendingSync: false });
      });

      for (const localDeck of latestLocalList) {
        if (!localDeck || !localDeck.id || pendingDeleteIds.has(localDeck.id)) continue;
        if (localDeck.ownerId !== uid) continue;
        const mutatedDuringLoad = (deckMutationEpochById.get(localDeck.id) ?? 0) > loadStartEpoch;
        if (localDeck.pendingSync === true || mutatedDuringLoad) {
          byId.set(localDeck.id, {
            ...localDeck,
            ownerId: uid,
            subject: String(localDeck.subject || 'General').trim() || 'General',
          });
        }
      }

      const toSync = Array.from(byId.values()).filter(
        (d) => d.pendingSync === true && d.ownerId === uid
      );
      if (toSync.length > 0) {
        void (async () => {
          const CONCURRENCY = 5;
          for (let i = 0; i < toSync.length; i += CONCURRENCY) {
            if (getSignedInDeckUid() !== uid) return;
            const chunk = toSync.slice(i, i + CONCURRENCY);
            await Promise.all(
              chunk.map(async (localDeck) => {
                if (getSignedInDeckUid() !== uid || pendingDeleteIds.has(localDeck.id)) return;
                const check = validateFirestoreDeckLimits(localDeck);
                if (!check.ok) {
                  console.warn('[liveQuizCloud] Skipping invalid pending deck:', localDeck.id, check.message);
                  return;
                }
                const expectedUpdatedAt = localDeck.updatedAt || '';
                try {
                  await rejectAfter(
                    upsertFirestoreDeck(uid, localDeck, remoteIds.has(localDeck.id)),
                    DECK_WRITE_TIMEOUT_MS,
                    TIMEOUT_SENTINEL
                  );
                  clearPendingSyncIfUnchanged(uid, localDeck.id, expectedUpdatedAt);
                } catch (err) {
                  console.warn('[liveQuizCloud] Pending deck sync deferred:', localDeck.id, getFirestoreErrorCode(err));
                }
              })
            );
          }
        })();
      }
    } else {
      // Offline / timed out: fall back strictly to this user's latest local cache
      for (const localDeck of latestLocalList) {
        if (
          localDeck &&
          localDeck.id &&
          !pendingDeleteIds.has(localDeck.id) &&
          (!localDeck.ownerId || localDeck.ownerId === uid)
        ) {
          byId.set(localDeck.id, {
            ...localDeck,
            ownerId: uid,
            subject: String(localDeck.subject || 'General').trim() || 'General',
          });
        }
      }
    }

    const merged = sortDecksNewestFirst(Array.from(byId.values()));
    if (getDeckOwnerKey() !== uid) return readLocalDecks();
    writeLocalDecksFor(uid, merged);
    return merged;
  })().finally(() => {
    if (inflightLoadCloudDecks === promise) {
      inflightLoadCloudDecks = null;
      inflightLoadOwnerKey = null;
    }
  });

  inflightLoadCloudDecks = promise;
  inflightLoadOwnerKey = initialOwnerKey;
  return promise;
}

export async function saveCloudDeck(
  title: string,
  rawCards: IncomingQuizCard[],
  subject = 'General'
): Promise<CloudQuizDeck> {
  const ownerKey = await waitForDeckOwnerKey();
  const cleanTitle = title.trim().slice(0, 140) || 'Untitled Deck';
  const cleanSubject = String(subject || '').trim().slice(0, 100) || 'General';
  const deckId = makeId('deck');
  const cards = normalizeDeckCards(rawCards);
  const sections = buildSectionsFromCards(cards);
  const nowIso = new Date().toISOString();
  const deck: CloudQuizDeck = {
    id: deckId,
    ownerId: ownerKey,
    title: cleanTitle,
    subject: cleanSubject,
    cardCount: cards.length,
    sections,
    cards,
    createdAt: nowIso,
    updatedAt: nowIso,
    pendingSync: ownerKey !== 'guest',
  };

  if (ownerKey !== 'guest') {
    const check = validateFirestoreDeckLimits(deck);
    if (!check.ok) {
      throw new Error(check.message);
    }
  }

  pendingDeleteIds.delete(deckId);
  deckDeletedEpochById.delete(deckId);
  const myEpoch = bumpDeckMutationEpoch(deckId);
  const existing = readLocalDecksFor(ownerKey);
  const localSaved = writeLocalDecksFor(ownerKey, [deck, ...existing]);

  if (ownerKey === 'guest') {
    if (!localSaved) {
      revertLocalDeckIfEpochMatches(ownerKey, deckId, myEpoch, null);
      throw new Error('Could not save quiz because browser storage is full.');
    }
    return deck;
  }

  const uid = getSignedInDeckUid();
  if (!uid || uid !== ownerKey) {
    if (!localSaved) {
      revertLocalDeckIfEpochMatches(ownerKey, deckId, myEpoch, null);
      throw new Error('Could not save quiz because browser storage is full.');
    }
    return deck;
  }

  try {
    await rejectAfter(upsertFirestoreDeck(uid, deck, false), DECK_WRITE_TIMEOUT_MS, TIMEOUT_SENTINEL);
    clearPendingSyncIfUnchanged(ownerKey, deckId, nowIso);
    return { ...deck, pendingSync: false };
  } catch (err) {
    if (isTransientFirestoreError(err)) {
      if (!localSaved) {
        revertLocalDeckIfEpochMatches(ownerKey, deckId, myEpoch, null);
        throw new Error(
          'Could not reach the server and browser storage is full. Please try again when online.'
        );
      }
      console.warn('[liveQuizCloud] saveCloudDeck queued locally:', deckId, getFirestoreErrorCode(err));
      return deck;
    }
    console.error('[liveQuizCloud] saveCloudDeck failed:', err);
    revertLocalDeckIfEpochMatches(ownerKey, deckId, myEpoch, null);
    throw new Error(describeFirestoreWriteError(err));
  }
}

export async function updateCloudDeckMeta(
  deckId: string,
  updates: { title?: string; subject?: string }
): Promise<CloudQuizDeck | null> {
  const ownerKey = await waitForDeckOwnerKey();
  const existing = readLocalDecksFor(ownerKey);
  let previousDeck = existing.find((d) => d.id === deckId) || null;
  if (!previousDeck && ownerKey !== 'guest') {
    previousDeck = await loadSingleCloudDeck(deckId);
  }
  if (!previousDeck) return null;

  const nowIso = new Date().toISOString();
  const nextTitle =
    typeof updates.title === 'string' && updates.title.trim()
      ? updates.title.trim().slice(0, 140)
      : previousDeck.title;
  const nextSubject =
    typeof updates.subject === 'string'
      ? updates.subject.trim().slice(0, 100) || 'General'
      : previousDeck.subject || 'General';
  const updatedDeck: CloudQuizDeck = {
    ...previousDeck,
    ownerId: ownerKey,
    title: nextTitle,
    subject: nextSubject,
    updatedAt: nowIso,
    pendingSync: ownerKey !== 'guest',
  };

  if (ownerKey !== 'guest' && !DECK_ID_RE.test(deckId)) {
    throw new Error('This quiz has an invalid ID and cannot be synced.');
  }

  pendingDeleteIds.delete(deckId);
  deckDeletedEpochById.delete(deckId);
  const myEpoch = bumpDeckMutationEpoch(deckId);
  const currentList = readLocalDecksFor(ownerKey).filter((d) => d.id !== deckId);
  const localSaved = writeLocalDecksFor(ownerKey, sortDecksNewestFirst([updatedDeck, ...currentList]));

  if (ownerKey === 'guest') {
    if (!localSaved) {
      revertLocalDeckIfEpochMatches(ownerKey, deckId, myEpoch, previousDeck);
      throw new Error('Could not save changes because browser storage is full.');
    }
    return updatedDeck;
  }

  const uid = getSignedInDeckUid();
  if (!uid || uid !== ownerKey) {
    if (!localSaved) {
      revertLocalDeckIfEpochMatches(ownerKey, deckId, myEpoch, previousDeck);
      throw new Error('Could not save changes because browser storage is full.');
    }
    return updatedDeck;
  }

  const payload: Record<string, unknown> = { updatedAt: serverTimestamp() };
  if (typeof updates.title === 'string' && updates.title.trim()) {
    payload.title = nextTitle;
  }
  if (typeof updates.subject === 'string') {
    payload.subject = nextSubject;
  }

  try {
    await rejectAfter(
      (async () => {
        try {
          await updateDoc(doc(db, 'quizDecks', deckId), payload);
        } catch (err) {
          if (getFirestoreErrorCode(err) === 'not-found') {
            const check = validateFirestoreDeckLimits(updatedDeck);
            if (!check.ok) throw new Error(check.message);
            await setDoc(doc(db, 'quizDecks', deckId), buildFirestoreDeckPayload(uid, updatedDeck));
            return;
          }
          throw err;
        }
      })(),
      DECK_WRITE_TIMEOUT_MS,
      TIMEOUT_SENTINEL
    );
    clearPendingSyncIfUnchanged(ownerKey, deckId, nowIso);
    return { ...updatedDeck, pendingSync: false };
  } catch (err) {
    if (isTransientFirestoreError(err)) {
      if (!localSaved) {
        revertLocalDeckIfEpochMatches(ownerKey, deckId, myEpoch, previousDeck);
        throw new Error(
          'Could not reach the server and browser storage is full. Please try again when online.'
        );
      }
      console.warn('[liveQuizCloud] updateCloudDeckMeta queued locally:', deckId, getFirestoreErrorCode(err));
      return updatedDeck;
    }
    console.error('[liveQuizCloud] updateCloudDeckMeta failed:', err);
    revertLocalDeckIfEpochMatches(ownerKey, deckId, myEpoch, previousDeck);
    throw new Error(describeFirestoreWriteError(err));
  }
}

export async function updateCloudDeckFull(
  deckId: string,
  updates: {
    title?: string;
    subject?: string;
    cards?: IncomingQuizCard[];
  }
): Promise<CloudQuizDeck | null> {
  const ownerKey = await waitForDeckOwnerKey();
  let found = readLocalDecksFor(ownerKey).find((d) => d.id === deckId) || null;
  if (!found && !Array.isArray(updates.cards) && ownerKey !== 'guest') {
    found = await loadSingleCloudDeck(deckId);
  }
  if (!found && !Array.isArray(updates.cards)) {
    throw new Error('Quiz deck not found.');
  }

  const nowIso = new Date().toISOString();
  const nextTitle =
    typeof updates.title === 'string' && updates.title.trim()
      ? updates.title.trim().slice(0, 140)
      : found?.title || 'Untitled Deck';
  const nextSubject =
    typeof updates.subject === 'string'
      ? updates.subject.trim().slice(0, 100) || 'General'
      : found?.subject || 'General';

  const nextCards = Array.isArray(updates.cards)
    ? normalizeDeckCards(updates.cards)
    : found?.cards || [];

  const updatedDeck: CloudQuizDeck = {
    id: deckId,
    ownerId: ownerKey,
    title: nextTitle,
    subject: nextSubject,
    cardCount: nextCards.length,
    sections: buildSectionsFromCards(nextCards),
    cards: nextCards,
    createdAt: found?.createdAt || nowIso,
    updatedAt: nowIso,
    pendingSync: ownerKey !== 'guest',
  };

  if (ownerKey !== 'guest') {
    const check = validateFirestoreDeckLimits(updatedDeck);
    if (!check.ok) {
      throw new Error(check.message);
    }
  }

  pendingDeleteIds.delete(deckId);
  deckDeletedEpochById.delete(deckId);
  const myEpoch = bumpDeckMutationEpoch(deckId);
  const latestWithout = readLocalDecksFor(ownerKey).filter((d) => d.id !== deckId);
  const localSaved = writeLocalDecksFor(ownerKey, sortDecksNewestFirst([updatedDeck, ...latestWithout]));

  if (ownerKey === 'guest') {
    if (!localSaved) {
      revertLocalDeckIfEpochMatches(ownerKey, deckId, myEpoch, found);
      throw new Error('Could not save changes because browser storage is full.');
    }
    return updatedDeck;
  }

  const uid = getSignedInDeckUid();
  if (!uid || uid !== ownerKey) {
    if (!localSaved) {
      revertLocalDeckIfEpochMatches(ownerKey, deckId, myEpoch, found);
      throw new Error('Could not save changes because browser storage is full.');
    }
    return updatedDeck;
  }

  try {
    await rejectAfter(upsertFirestoreDeck(uid, updatedDeck), DECK_WRITE_TIMEOUT_MS, TIMEOUT_SENTINEL);
    clearPendingSyncIfUnchanged(ownerKey, deckId, nowIso);
    return { ...updatedDeck, pendingSync: false };
  } catch (err) {
    if (isTransientFirestoreError(err)) {
      if (!localSaved) {
        revertLocalDeckIfEpochMatches(ownerKey, deckId, myEpoch, found);
        throw new Error(
          'Could not reach the server and browser storage is full. Please try again when online.'
        );
      }
      console.warn('[liveQuizCloud] updateCloudDeckFull queued locally:', deckId, getFirestoreErrorCode(err));
      return updatedDeck;
    }
    console.error('[liveQuizCloud] updateCloudDeckFull failed:', err);
    revertLocalDeckIfEpochMatches(ownerKey, deckId, myEpoch, found);
    throw new Error(describeFirestoreWriteError(err));
  }
}

export async function deleteCloudDeck(deckId: string): Promise<void> {
  const ownerKey = await waitForDeckOwnerKey();
  pendingDeleteIds.add(deckId);
  const delEpoch = bumpDeckMutationEpoch(deckId);
  deckDeletedEpochById.set(deckId, delEpoch);
  const remaining = readLocalDecksFor(ownerKey).filter((d) => d.id !== deckId);
  writeLocalDecksFor(ownerKey, remaining);

  try {
    const uid = getSignedInDeckUid();
    if (uid && uid === ownerKey && DECK_ID_RE.test(deckId)) {
      await withTimeout(
        deleteDoc(doc(db, 'quizDecks', deckId)).catch(() => null),
        3500,
        null
      );
    }
  } finally {
    pendingDeleteIds.delete(deckId);
  }
}

function serializeBrawlDeckBounded(
  input: CloudQuizCard[]
): { cards: CloudQuizCard[]; json: string } {
  const serialize = (list: CloudQuizCard[]) =>
    JSON.stringify(
      list.map((q) => ({
        id: q.id,
        question: q.question,
        section: q.section,
        answer: q.answer,
        ...(q.cardId ? { cardId: q.cardId } : {}),
        ...(Array.isArray(q.options) && q.options.length >= 2 ? { hasAuthoredOptions: true } : {}),
        ...(q.choices ? { choices: q.choices } : {}),
      }))
    );
  let cards = input.slice(0, 1000);
  let json = serialize(cards);
  if (json.length > 390_000) {
    const ratio = 370_000 / json.length;
    cards = cards.slice(0, Math.max(10, Math.floor(cards.length * ratio)));
    json = serialize(cards);
    while (cards.length > 1 && json.length > 395_000) {
      cards = cards.slice(0, Math.max(1, Math.floor(cards.length * 0.85)));
      json = serialize(cards);
    }
  }
  return { cards, json };
}

function serializeCurrentQuestionBounded(
  card: CloudQuizCard,
  blankPrompt?: ReturnType<typeof buildSafeBlankPrompt>
): string {
  const raw = JSON.stringify({
    id: card.id,
    question: card.question,
    section: card.section,
    ...(card.choices ? { choices: card.choices } : {}),
    ...(blankPrompt ? { blankPrompt } : {}),
    ...(card.cardId ? { cardId: card.cardId } : {}),
  });
  if (raw.length <= 48_000) return raw;
  return JSON.stringify({
    id: card.id,
    question: card.question.slice(0, 2000),
    section: card.section.slice(0, 120),
    ...(card.choices ? { choices: card.choices.map((c) => c.slice(0, 400)) } : {}),
    ...(card.cardId ? { cardId: card.cardId } : {}),
  });
}

export async function createCloudRoom(params: {
  deckId: string;
  deckTitle: string;
  selectedSections: string[];
  timerSeconds: 15 | 20 | 30;
  gameMode?: QuizGameMode;
  questionFormat?: QuizQuestionFormat;
  brawlDifficulty?: BrawlDifficulty;
  brawlMode?: BrawlPlayMode;
  nickname: string;
  preserveOrder?: boolean;
  cards: Array<{ question: string; answer: string; section: string; options?: string[]; cardId?: string }>;
}): Promise<{
  code: string;
  playerId: string;
  questions: CloudQuizCard[];
  initialRoom: QuizRoomState;
}> {
  const uid = await ensureQuizAuthUid();
  const cleanNickname = params.nickname.trim().slice(0, 40);
  if (!cleanNickname) throw new Error('Enter your host nickname first.');
  if (!params.cards.length) throw new Error('Select at least one question to start.');

  // Generate 3 distinct 4-letter codes (331,776 space; collision probability is negligible).
  // Commit directly in 1 RTT instead of waiting on a pre-flight getDoc round-trip; retry on collision.
  const candidateSet = new Set<string>();
  while (candidateSet.size < 3) {
    candidateSet.add(generateCandidateCode());
  }
  const candidates = Array.from(candidateSet);

  const gameMode: QuizGameMode = params.gameMode === 'monster-brawl' ? 'monster-brawl' : 'classic';
  const questionFormat: QuizQuestionFormat =
    params.questionFormat === 'mcq'
      ? 'mcq'
      : params.questionFormat === 'adaptive'
      ? 'adaptive'
      : 'typed';
  const brawlDifficulty: BrawlDifficulty = normalizeBrawlDifficulty(params.brawlDifficulty);
  const brawlMode: BrawlPlayMode = params.brawlMode === 'compete' ? 'compete' : 'collab';

  const mappedCards = params.cards.map((c, idx) => ({
    id: makeId('q'),
    question: c.question.trim().slice(0, 1200),
    answer: c.answer.trim().slice(0, 800),
    section: (c.section.trim() || 'General').slice(0, 120),
    position: idx,
    ...(Array.isArray(c.options) && c.options.length >= 2
      ? { options: c.options.map((o) => String(o).slice(0, 400)) }
      : {}),
    ...(c.cardId ? { cardId: c.cardId } : {}),
  }));
  const baseShuffled = (params.preserveOrder ? mappedCards : shuffleCards(mappedCards)).slice(0, 1000);

  let questions: CloudQuizCard[] = baseShuffled.map((q, idx) => ({
    ...q,
    ...(questionFormat === 'mcq' || questionFormat === 'adaptive'
      ? {
          choices: buildMcqChoices(baseShuffled, idx),
        }
      : {}),
  }));

  const timerSeconds: 15 | 20 | 30 =
    params.timerSeconds === 15 || params.timerSeconds === 30 ? params.timerSeconds : 20;

  // Respect Firestore rule size bounds (brawlDeckJson <= 400_000, selectedSectionsJson <= 50_000, currentQuestionJson <= 50_000)
  let brawlDeckJsonStr: string | undefined;
  if (gameMode === 'monster-brawl') {
    const bounded = serializeBrawlDeckBounded(questions);
    questions = bounded.cards;
    brawlDeckJsonStr = bounded.json;
  }

  const activeSections = Array.from(new Set(questions.map((q) => q.section)));
  let selectedSectionsJson = JSON.stringify(activeSections);
  if (selectedSectionsJson.length > 48_000) {
    selectedSectionsJson = JSON.stringify(activeSections.slice(0, 100));
  }

  const firstBlankPrompt =
    questionFormat === 'adaptive' && gameMode !== 'monster-brawl'
      ? buildSafeBlankPrompt(questions[0].answer)
      : undefined;
  const currentQuestionJson = serializeCurrentQuestionBounded(questions[0], firstBlankPrompt);

  const playerId = makeId('p');
  const initialRoundId = makeRoundId(-1);
  const safeDeckId = (params.deckId || '').trim().slice(0, 128) || 'inline_deck';
  const safeDeckTitle = (params.deckTitle || '').trim().slice(0, 140) || 'Live Flashcards';

  let code = candidates[0];
  let lastErr: unknown = null;
  for (let attempt = 0; attempt < candidates.length; attempt++) {
    code = candidates[attempt];
    try {
      const batch = writeBatch(db);
      batch.set(doc(db, 'quizRooms', code), {
        code,
        hostUid: uid,
        deckId: safeDeckId,
        deckTitle: safeDeckTitle,
        selectedSectionsJson,
        timerSeconds,
        gameMode,
        questionFormat,
        brawlDifficulty,
        brawlMode,
        status: 'lobby',
        totalQuestions: questions.length,
        currentIndex: 0,
        roundId: initialRoundId,
        questionStartedAt: null,
        questionEndsAt: null,
        currentQuestionJson,
        ...(gameMode === 'monster-brawl' && brawlDeckJsonStr
          ? { brawlDeckJson: brawlDeckJsonStr }
          : {}),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      batch.set(doc(db, 'quizRooms', code, 'players', playerId), {
        id: playerId,
        uid,
        nickname: cleanNickname,
        isHost: true,
        score: 0,
        streak: 0,
        bestStreak: 0,
        correctCount: 0,
        connected: true,
        hasSubmitted: false,
        gradingStatus: null,
        pendingAnswer: '',
        pendingSubmittedAt: 0,
        pendingQuestionIndex: -1,
        pendingRoundId: '',
        lastSubmissionJson: null,
        brawlStatsJson: null,
        updatedAt: serverTimestamp(),
      });

      await rejectAfter(
        batch.commit(),
        6500,
        'Timed out creating room. Check your internet connection and try again.'
      );
      lastErr = null;
      break;
    } catch (err) {
      lastErr = err;
      const errCode = getFirestoreErrorCode(err);
      if (errCode === 'permission-denied' && attempt + 1 < candidates.length) {
        continue;
      }
      break;
    }
  }

  if (lastErr) {
    handleFirestoreError(lastErr, OperationType.CREATE, `quizRooms/${code}`);
  }

  const initialBrawlDeck: QuizBrawlQuestion[] | undefined =
    gameMode === 'monster-brawl'
      ? questions.map((q) => ({
          id: q.id,
          question: q.question,
          section: q.section,
          answer: q.answer,
          ...(q.cardId ? { cardId: q.cardId } : {}),
          ...(Array.isArray(q.options) && q.options.length >= 2 ? { hasAuthoredOptions: true } : {}),
          ...(q.choices ? { choices: q.choices } : {}),
        }))
      : undefined;

  const initialRoom: QuizRoomState = {
    code,
    deckId: safeDeckId,
    deckTitle: safeDeckTitle,
    selectedSections: activeSections,
    timerSeconds,
    gameMode,
    questionFormat,
    brawlDifficulty,
    brawlMode,
    status: 'lobby',
    totalQuestions: questions.length,
    currentIndex: 0,
    roundId: initialRoundId,
    questionStartedAt: null,
    questionEndsAt: null,
    serverNow: Date.now(),
    currentQuestion: {
      id: questions[0].id,
      question: questions[0].question,
      section: questions[0].section,
      ...(questions[0].choices ? { choices: questions[0].choices } : {}),
      ...(firstBlankPrompt ? { blankPrompt: firstBlankPrompt } : {}),
      ...(questions[0].cardId ? { cardId: questions[0].cardId } : {}),
    },
    ...(initialBrawlDeck ? { brawlDeck: initialBrawlDeck } : {}),
    players: [
      {
        id: playerId,
        nickname: cleanNickname,
        isHost: true,
        score: 0,
        streak: 0,
        bestStreak: 0,
        correctCount: 0,
        connected: true,
        hasSubmitted: false,
        gradingStatus: null,
        lastSubmission: null,
      },
    ],
  };

  return { code, playerId, questions, initialRoom };
}

export async function joinCloudRoom(params: {
  code: string;
  nickname?: string;
  prevPlayerId?: string;
}): Promise<{
  code: string;
  playerId: string;
  isHost: boolean;
}> {
  const uid = await ensureQuizAuthUid();
  const cleanCode = params.code.trim().toUpperCase();
  if (!cleanCode || cleanCode.length < 4) {
    throw new Error('Enter the 4-letter room code.');
  }

  const roomSnap = await rejectAfter(
    getDoc(doc(db, 'quizRooms', cleanCode)),
    5000,
    'Timed out looking up quiz room. Please try again.'
  );
  if (!roomSnap.exists()) {
    throw new Error(`No active quiz room found with code "${cleanCode}".`);
  }

  const playersSnap = await rejectAfter(
    getDocs(collection(db, 'quizRooms', cleanCode, 'players')),
    5000,
    'Timed out loading room players. Please try again.'
  );
  const players = playersSnap.docs.map((d) => d.data() as CloudPlayerDoc);

  if (params.prevPlayerId) {
    const existing = players.find((p) => p.id === params.prevPlayerId && p.uid === uid);
    if (existing) {
      await updateDoc(doc(db, 'quizRooms', cleanCode, 'players', existing.id), {
        connected: true,
        ...(params.nickname?.trim()
          ? { nickname: params.nickname.trim().slice(0, 40) }
          : {}),
        updatedAt: serverTimestamp(),
      });
      return { code: cleanCode, playerId: existing.id, isHost: existing.isHost };
    }
  }

  const cleanNickname = (params.nickname || '').trim().slice(0, 40);
  if (!cleanNickname) {
    throw new Error('Enter your nickname to join.');
  }

  const sameUidPlayer = players.find((p) => p.uid === uid);
  if (sameUidPlayer) {
    await updateDoc(doc(db, 'quizRooms', cleanCode, 'players', sameUidPlayer.id), {
      nickname: cleanNickname,
      connected: true,
      updatedAt: serverTimestamp(),
    });
    return {
      code: cleanCode,
      playerId: sameUidPlayer.id,
      isHost: sameUidPlayer.isHost,
    };
  }

  const duplicateName = players.some(
    (p) => p.connected && p.nickname.toLowerCase() === cleanNickname.toLowerCase()
  );
  if (duplicateName) {
    throw new Error(`Nickname "${cleanNickname}" is already taken in room ${cleanCode}.`);
  }

  const playerId = makeId('p');
  try {
    await setDoc(doc(db, 'quizRooms', cleanCode, 'players', playerId), {
      id: playerId,
      uid,
      nickname: cleanNickname,
      isHost: false,
      score: 0,
      streak: 0,
      bestStreak: 0,
      correctCount: 0,
      connected: true,
      hasSubmitted: false,
      gradingStatus: null,
      pendingAnswer: '',
      pendingSubmittedAt: 0,
      pendingQuestionIndex: -1,
      pendingRoundId: '',
      lastSubmissionJson: null,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `quizRooms/${cleanCode}/players/${playerId}`);
  }

  return { code: cleanCode, playerId, isHost: false };
}

export function subscribeCloudRoom(
  code: string,
  viewerId: string,
  onUpdate: (room: QuizRoomState, rawPlayers: CloudPlayerDoc[]) => void,
  onMissing: () => void,
  onError: (msg: string) => void
): () => void {
  let latestRoomData: Record<string, unknown> | null = null;
  let latestPlayers: CloudPlayerDoc[] = [];

  // Cache parsed JSON payloads across player/room snapshot updates to avoid re-parsing 400KB decks
  let cachedSectionsRaw = '';
  let cachedSections: string[] = [];
  let cachedQuestionRaw = '';
  let cachedQuestionStatus = '';
  let cachedQuestion: QuizRoomState['currentQuestion'] = null;
  let cachedBrawlDeckRaw = '';
  let cachedBrawlDeck: QuizBrawlQuestion[] | undefined;
  const cachedBrawlStatsByPlayer = new Map<string, { raw: string; val: QuizBrawlStats | undefined }>();

  const emit = () => {
    if (!latestRoomData) return;
    const status = String(latestRoomData.status || 'lobby') as QuizRoomState['status'];
    const currentIndex = Number(latestRoomData.currentIndex || 0);
    const roundId = String(latestRoomData.roundId || `r_${currentIndex}`);

    const sectionsRaw = String(latestRoomData.selectedSectionsJson || '[]');
    if (sectionsRaw !== cachedSectionsRaw) {
      cachedSectionsRaw = sectionsRaw;
      try {
        cachedSections = JSON.parse(sectionsRaw) as string[];
      } catch {
        cachedSections = [];
      }
    }
    const selectedSections = cachedSections;

    const questionRaw = String(latestRoomData.currentQuestionJson || 'null');
    if (questionRaw !== cachedQuestionRaw || status !== cachedQuestionStatus) {
      cachedQuestionRaw = questionRaw;
      cachedQuestionStatus = status;
      cachedQuestion = null;
      try {
        const parsed = JSON.parse(questionRaw);
        if (parsed && typeof parsed === 'object') {
          cachedQuestion = {
            id: String(parsed.id || ''),
            question: String(parsed.question || ''),
            section: String(parsed.section || 'General'),
            ...(Array.isArray(parsed.choices) ? { choices: parsed.choices.map(String) } : {}),
            ...(parsed.blankPrompt &&
            typeof parsed.blankPrompt === 'object' &&
            Array.isArray(parsed.blankPrompt.segments)
              ? { blankPrompt: parsed.blankPrompt }
              : {}),
            ...(typeof parsed.cardId === 'string' && parsed.cardId
              ? { cardId: parsed.cardId }
              : {}),
            officialAnswer:
              status === 'reveal' || status === 'finished'
                ? String(parsed.officialAnswer || '')
                : undefined,
          };
        }
      } catch {
        cachedQuestion = null;
      }
    }
    const currentQuestion = cachedQuestion;

    const brawlRaw = latestRoomData.brawlDeckJson ? String(latestRoomData.brawlDeckJson) : '';
    if (brawlRaw !== cachedBrawlDeckRaw) {
      cachedBrawlDeckRaw = brawlRaw;
      cachedBrawlDeck = undefined;
      if (brawlRaw) {
        try {
          const parsedDeck = JSON.parse(brawlRaw);
          if (Array.isArray(parsedDeck)) {
            cachedBrawlDeck = parsedDeck as QuizBrawlQuestion[];
          }
        } catch {
          cachedBrawlDeck = undefined;
        }
      }
    }
    const brawlDeck = cachedBrawlDeck;

    const mappedPlayers: QuizPlayerState[] = latestPlayers
      .map((p) => {
        const forThisRound =
          Boolean(p.pendingRoundId)
            ? p.pendingRoundId === roundId
            : p.pendingQuestionIndex === currentIndex;
        const effectiveHasSubmitted = Boolean(p.hasSubmitted && forThisRound);
        const effectiveGradingStatus = forThisRound ? p.gradingStatus : null;

        let parsedSub: QuizPlayerState['lastSubmission'] = null;
        if (forThisRound && p.lastSubmissionJson) {
          try {
            const rawSub = JSON.parse(p.lastSubmissionJson);
            if (status === 'reveal' || status === 'finished') {
              parsedSub = rawSub;
            } else if (p.id === viewerId) {
              parsedSub = {
                answer: String(rawSub.answer || p.pendingAnswer || ''),
                correct: false,
                gradingSource: rawSub.gradingSource || 'ai',
                pointsAwarded: 0,
                streakBonus: 0,
                elapsedMs: Number(rawSub.elapsedMs || 0),
              };
            }
          } catch {
            parsedSub = null;
          }
        }

        let brawlStats: QuizBrawlStats | undefined;
        if (p.brawlStatsJson) {
          const prev = cachedBrawlStatsByPlayer.get(p.id);
          if (prev && prev.raw === p.brawlStatsJson) {
            brawlStats = prev.val;
          } else {
            try {
              brawlStats = JSON.parse(p.brawlStatsJson) as QuizBrawlStats;
            } catch {
              brawlStats = undefined;
            }
            cachedBrawlStatsByPlayer.set(p.id, { raw: p.brawlStatsJson, val: brawlStats });
          }
        }

        return {
          id: p.id,
          nickname: p.nickname,
          isHost: p.isHost,
          score: p.score,
          streak: p.streak,
          bestStreak: p.bestStreak,
          correctCount: p.correctCount,
          connected: p.connected,
          hasSubmitted: effectiveHasSubmitted,
          gradingStatus: effectiveGradingStatus,
          lastSubmission: parsedSub,
          ...(brawlStats ? { brawlStats } : {}),
        };
      })
      .sort((a, b) => {
        if (
          latestRoomData?.gameMode === 'monster-brawl' &&
          latestRoomData?.brawlMode === 'compete'
        ) {
          const aAlive = a.brawlStats ? a.brawlStats.alive !== false && a.brawlStats.hp > 0 : true;
          const bAlive = b.brawlStats ? b.brawlStats.alive !== false && b.brawlStats.hp > 0 : true;
          if (aAlive !== bAlive) return bAlive ? 1 : -1;
          const aSurv = a.brawlStats?.survivedSec ?? 0;
          const bSurv = b.brawlStats?.survivedSec ?? 0;
          if (bSurv !== aSurv) return bSurv - aSurv;
          const aXp = a.brawlStats?.xp ?? 0;
          const bXp = b.brawlStats?.xp ?? 0;
          if (bXp !== aXp) return bXp - aXp;
        }
        return b.score - a.score || b.correctCount - a.correctCount;
      });

    onUpdate(
      {
        code: String(latestRoomData.code || code),
        deckId: String(latestRoomData.deckId || ''),
        deckTitle: String(latestRoomData.deckTitle || 'Live Quiz'),
        selectedSections,
        timerSeconds: Number(latestRoomData.timerSeconds || 20) as 15 | 20 | 30,
        gameMode:
          latestRoomData.gameMode === 'monster-brawl' ? 'monster-brawl' : 'classic',
        questionFormat:
          latestRoomData.questionFormat === 'mcq'
            ? 'mcq'
            : latestRoomData.questionFormat === 'adaptive'
            ? 'adaptive'
            : 'typed',
        brawlDifficulty: normalizeBrawlDifficulty(latestRoomData.brawlDifficulty),
        brawlMode: latestRoomData.brawlMode === 'compete' ? 'compete' : 'collab',
        status,
        totalQuestions: Number(latestRoomData.totalQuestions || 0),
        currentIndex,
        roundId,
        questionStartedAt:
          typeof latestRoomData.questionStartedAt === 'number'
            ? latestRoomData.questionStartedAt
            : null,
        questionEndsAt:
          typeof latestRoomData.questionEndsAt === 'number'
            ? latestRoomData.questionEndsAt
            : null,
        serverNow: Date.now(),
        currentQuestion,
        ...(brawlDeck ? { brawlDeck } : {}),
        players: mappedPlayers,
      },
      latestPlayers
    );
  };

  const unsubRoom = onSnapshot(
    doc(db, 'quizRooms', code),
    (snap) => {
      if (!snap.exists()) {
        onMissing();
        return;
      }
      latestRoomData = snap.data() as Record<string, unknown>;
      emit();
    },
    (err) => {
      onError(err instanceof Error ? err.message : 'Room sync failed.');
    }
  );

  const unsubPlayers = onSnapshot(
    collection(db, 'quizRooms', code, 'players'),
    (snap) => {
      latestPlayers = snap.docs.map((d) => d.data() as CloudPlayerDoc);
      emit();
    },
    (err) => {
      onError(err instanceof Error ? err.message : 'Player sync failed.');
    }
  );

  return () => {
    unsubRoom();
    unsubPlayers();
  };
}

export async function submitCloudAnswer(params: {
  code: string;
  playerId: string;
  questionIndex: number;
  roundId: string;
  questionStartedAt: number | null;
  answer: string;
  isMcq?: boolean;
  answerMode?: QuizAnswerMode;
  blankParts?: string[];
}): Promise<void> {
  const submittedAt = Date.now();
  const elapsedMs = Math.max(0, submittedAt - (params.questionStartedAt || submittedAt));
  const cleanDisplay = params.answer.trim().slice(0, 900);
  const encodedPending = params.answerMode
    ? encodeQuizSubmission(
        params.answerMode,
        params.answerMode === 'blank' && params.blankParts ? params.blankParts : cleanDisplay
      ).slice(0, 1000)
    : cleanDisplay;
  const isInstantLocal =
    params.answerMode === 'mcq' ||
    params.answerMode === 'blank' ||
    Boolean(params.isMcq) ||
    !cleanDisplay;

  await updateDoc(doc(db, 'quizRooms', params.code, 'players', params.playerId), {
    hasSubmitted: true,
    gradingStatus: 'grading',
    pendingAnswer: encodedPending,
    pendingSubmittedAt: submittedAt,
    pendingQuestionIndex: params.questionIndex,
    pendingRoundId: params.roundId,
    lastSubmissionJson: JSON.stringify({
      answer: cleanDisplay,
      correct: false,
      gradingSource: isInstantLocal ? 'local' : 'ai',
      pointsAwarded: 0,
      streakBonus: 0,
      elapsedMs,
    }),
    updatedAt: serverTimestamp(),
  });
}

export async function hostApplyPlayerGrade(params: {
  code: string;
  player: CloudPlayerDoc;
  questionIndex: number;
  roundId: string;
  questionStartedAt: number | null;
  timerSeconds: number;
  correct: boolean;
  source: 'local' | 'ai' | 'fallback';
}): Promise<void> {
  const playerRef = doc(db, 'quizRooms', params.code, 'players', params.player.id);
  const roomRef = doc(db, 'quizRooms', params.code);

  await runTransaction(db, async (tx) => {
    const [roomSnap, playerSnap] = await Promise.all([tx.get(roomRef), tx.get(playerRef)]);
    if (!roomSnap.exists() || !playerSnap.exists()) return;
    const roomData = roomSnap.data() as { status?: string; roundId?: string; currentIndex?: number };
    const latestP = playerSnap.data() as CloudPlayerDoc;

    // Only apply grade if we are still in the exact same round (during question OR final reveal wait)
    if (
      (roomData.roundId && roomData.roundId !== params.roundId) ||
      latestP.pendingQuestionIndex !== params.questionIndex ||
      (latestP.pendingRoundId && latestP.pendingRoundId !== params.roundId)
    ) {
      return;
    }

    const submittedAt = latestP.pendingSubmittedAt || Date.now();
    const elapsedMs = Math.max(0, submittedAt - (params.questionStartedAt || submittedAt));
    const answer = decodeQuizSubmission(latestP.pendingAnswer || '').answer;

    let nextStreak = 0;
    let nextBestStreak = latestP.bestStreak;
    let nextCorrectCount = latestP.correctCount;
    let nextScore = latestP.score;
    let pointsAwarded = 0;
    let streakBonus = 0;

    if (params.correct) {
      nextStreak = latestP.streak + 1;
      nextBestStreak = Math.max(nextBestStreak, nextStreak);
      nextCorrectCount += 1;
      const pts = calculateQuizPoints(elapsedMs, params.timerSeconds, nextStreak);
      pointsAwarded = pts.total;
      streakBonus = pts.streakBonus;
      nextScore += pts.total;
    }

    tx.update(playerRef, {
      score: nextScore,
      streak: nextStreak,
      bestStreak: nextBestStreak,
      correctCount: nextCorrectCount,
      gradingStatus: 'done',
      lastSubmissionJson: JSON.stringify({
        answer,
        correct: params.correct,
        gradingSource: params.source,
        pointsAwarded,
        streakBonus,
        elapsedMs,
      }),
      updatedAt: serverTimestamp(),
    });
  });
}

export async function hostStartCloudQuestion(params: {
  code: string;
  questions: CloudQuizCard[];
  index: number;
  expectedRoundId?: string;
  timerSeconds: 15 | 20 | 30;
  players: CloudPlayerDoc[];
  questionFormat?: QuizQuestionFormat;
}): Promise<boolean> {
  const roomRef = doc(db, 'quizRooms', params.code);
  const nextRoundId = makeRoundId(params.index);

  const committed = await runTransaction(db, async (tx) => {
    const roomSnap = await tx.get(roomRef);
    if (!roomSnap.exists()) return false;
    const roomData = roomSnap.data() as {
      status?: string;
      roundId?: string;
      currentIndex?: number;
    };

    // Guard against stale clicks / duplicate transitions:
    // Can only start index 0 from 'lobby', or index N+1 from 'reveal' with matching roundId
    if (params.expectedRoundId && roomData.roundId && roomData.roundId !== params.expectedRoundId) {
      return false;
    }
    if (params.index === 0) {
      if (roomData.status !== 'lobby') return false;
    } else {
      if (roomData.status !== 'reveal' || Number(roomData.currentIndex) !== params.index - 1) {
        return false;
      }
    }

    if (params.index >= params.questions.length) {
      const lastCard = params.questions[params.questions.length - 1];
      tx.update(roomRef, {
        status: 'finished',
        roundId: nextRoundId,
        questionStartedAt: null,
        questionEndsAt: null,
        ...(lastCard
          ? {
              currentQuestionJson: JSON.stringify({
                id: lastCard.id,
                question: lastCard.question,
                section: lastCard.section,
                officialAnswer: lastCard.answer,
                ...(lastCard.cardId ? { cardId: lastCard.cardId } : {}),
              }),
            }
          : {}),
        updatedAt: serverTimestamp(),
      });
      return true;
    }

    const card = params.questions[params.index];
    const now = Date.now();
    for (const p of params.players) {
      tx.update(doc(db, 'quizRooms', params.code, 'players', p.id), {
        hasSubmitted: false,
        gradingStatus: null,
        pendingAnswer: '',
        pendingSubmittedAt: 0,
        pendingQuestionIndex: -1,
        pendingRoundId: '',
        lastSubmissionJson: null,
        updatedAt: serverTimestamp(),
      });
    }

    const blankPrompt =
      params.questionFormat === 'adaptive' ? buildSafeBlankPrompt(card.answer) : undefined;
    tx.update(roomRef, {
      status: 'question',
      currentIndex: params.index,
      roundId: nextRoundId,
      questionStartedAt: now,
      questionEndsAt: now + params.timerSeconds * 1000,
      currentQuestionJson: serializeCurrentQuestionBounded(card, blankPrompt),
      updatedAt: serverTimestamp(),
    });
    return true;
  });

  return committed;
}

export async function hostStartCloudBrawl(
  code: string,
  questions?: CloudQuizCard[],
  opts?: { preserveOrder?: boolean }
): Promise<CloudQuizCard[] | undefined> {
  const fresh =
    questions && questions.length > 0
      ? prepareFreshCloudQuestions(questions, opts)
      : undefined;
  const bounded = fresh && fresh.length > 0 ? serializeBrawlDeckBounded(fresh) : undefined;
  const reshuffled = bounded?.cards;
  const first = reshuffled?.[0];
  await updateDoc(doc(db, 'quizRooms', code), {
    status: 'question',
    currentIndex: 0,
    roundId: makeRoundId(0),
    questionStartedAt: Date.now(),
    questionEndsAt: null,
    ...(first
      ? {
          currentQuestionJson: serializeCurrentQuestionBounded(first),
        }
      : {}),
    ...(bounded
      ? {
          totalQuestions: bounded.cards.length,
          brawlDeckJson: bounded.json,
        }
      : {}),
    updatedAt: serverTimestamp(),
  });
  return reshuffled;
}

export async function hostFinishCloudBrawl(code: string): Promise<void> {
  await updateDoc(doc(db, 'quizRooms', code), {
    status: 'finished',
    questionEndsAt: Date.now(),
    updatedAt: serverTimestamp(),
  });
}

export async function submitCloudBrawlProgress(params: {
  code: string;
  playerId: string;
  stats: QuizBrawlStats;
  score: number;
  correctCount?: number;
  streak?: number;
  bestStreak?: number;
}): Promise<void> {
  await updateDoc(doc(db, 'quizRooms', params.code, 'players', params.playerId), {
    score: params.score,
    ...(typeof params.correctCount === 'number' ? { correctCount: params.correctCount } : {}),
    ...(typeof params.streak === 'number' ? { streak: params.streak } : {}),
    ...(typeof params.bestStreak === 'number' ? { bestStreak: params.bestStreak } : {}),
    brawlStatsJson: JSON.stringify(params.stats),
    updatedAt: serverTimestamp(),
  });
}

export function gradeBrawlAnswerLocalOrCloud(params: {
  question: string;
  officialAnswer: string;
  studentAnswer: string;
  isMcq: boolean;
  answerMode?: QuizAnswerMode;
  blankParts?: string[];
}): Promise<{ correct: boolean; source: 'local' | 'ai' | 'fallback' }> {
  const decoded = decodeQuizSubmission(params.studentAnswer);
  const mode: QuizAnswerMode | null = params.answerMode ?? decoded.mode;
  const display = decoded.answer;
  const parts = params.blankParts && params.blankParts.length ? params.blankParts : decoded.parts;

  if (!display) {
    return Promise.resolve({ correct: false, source: 'local' });
  }
  if (mode === 'blank') {
    const ch = extractKeyPhraseChallenge(params.officialAnswer, { highlightedOnly: true });
    const passed =
      gradeKeyPhraseAttempt(parts, ch) || fastLocalQuizCheck(display, params.officialAnswer);
    return Promise.resolve({ correct: passed, source: 'local' });
  }
  if (mode === 'mcq' || (mode === null && params.isMcq)) {
    return Promise.resolve({
      correct: isMcqSelectionCorrect(display, params.officialAnswer),
      source: 'local',
    });
  }
  if (
    fastLocalQuizCheck(display, params.officialAnswer) ||
    smartSemanticFallbackCheck(display, params.officialAnswer)
  ) {
    return Promise.resolve({ correct: true, source: 'local' });
  }
  return gradeAnswerViaVercelOrLocal(
    params.question,
    params.officialAnswer,
    display
  );
}

export async function hostRevealCloudRound(params: {
  code: string;
  questions: CloudQuizCard[];
  currentIndex: number;
  expectedRoundId: string;
  players: CloudPlayerDoc[];
}): Promise<boolean> {
  const roomRef = doc(db, 'quizRooms', params.code);
  const card = params.questions[params.currentIndex];

  const committed = await runTransaction(db, async (tx) => {
    const roomSnap = await tx.get(roomRef);
    if (!roomSnap.exists()) return false;
    const roomData = roomSnap.data() as {
      status?: string;
      roundId?: string;
      currentIndex?: number;
    };

    // Transactional lock: ONLY reveal if the room is STILL in 'question' state for THIS exact roundId & currentIndex!
    if (
      roomData.status !== 'question' ||
      Number(roomData.currentIndex) !== params.currentIndex ||
      (roomData.roundId && roomData.roundId !== params.expectedRoundId)
    ) {
      return false;
    }

    for (const p of params.players) {
      const submittedThisRound =
        p.hasSubmitted &&
        (p.pendingRoundId ? p.pendingRoundId === params.expectedRoundId : p.pendingQuestionIndex === params.currentIndex);
      if (!submittedThisRound && p.streak !== 0) {
        tx.update(doc(db, 'quizRooms', params.code, 'players', p.id), {
          streak: 0,
          updatedAt: serverTimestamp(),
        });
      }
    }

    tx.update(roomRef, {
      status: 'reveal',
      questionEndsAt: Date.now(),
      ...(card
        ? {
            currentQuestionJson: JSON.stringify({
              id: card.id,
              question: card.question,
              section: card.section,
              officialAnswer: card.answer,
              ...(card.cardId ? { cardId: card.cardId } : {}),
            }),
          }
        : {}),
      updatedAt: serverTimestamp(),
    });
    return true;
  });

  return committed;
}

export async function hostRestartCloudRoom(params: {
  code: string;
  questions: CloudQuizCard[];
  players: CloudPlayerDoc[];
}): Promise<CloudQuizCard[]> {
  const reshuffled = shuffleCards(params.questions).map((q) => {
    const baseChoices =
      Array.isArray(q.options) && q.options.length >= 2
        ? q.options
        : q.choices && q.choices.length >= 2
        ? q.choices
        : null;
    return baseChoices
      ? { ...q, choices: shuffleMcqChoices(baseChoices, q.choices) }
      : q;
  });
  const first = reshuffled[0];
  const batch = writeBatch(db);

  for (const p of params.players) {
    batch.update(doc(db, 'quizRooms', params.code, 'players', p.id), {
      score: 0,
      streak: 0,
      bestStreak: 0,
      correctCount: 0,
      hasSubmitted: false,
      gradingStatus: null,
      pendingAnswer: '',
      pendingSubmittedAt: 0,
      pendingQuestionIndex: -1,
      pendingRoundId: '',
      lastSubmissionJson: null,
      updatedAt: serverTimestamp(),
    });
  }

  batch.update(doc(db, 'quizRooms', params.code), {
    status: 'lobby',
    currentIndex: 0,
    roundId: makeRoundId(-1),
    questionStartedAt: null,
    questionEndsAt: null,
    currentQuestionJson: first
      ? JSON.stringify({
          id: first.id,
          question: first.question,
          section: first.section,
          ...(first.choices ? { choices: first.choices } : {}),
        })
      : '{}',
    ...(reshuffled.length > 0
      ? {
          brawlDeckJson: JSON.stringify(
            reshuffled.map((q) => ({
              id: q.id,
              question: q.question,
              section: q.section,
              answer: q.answer,
              ...(Array.isArray(q.options) && q.options.length >= 2
                ? { hasAuthoredOptions: true }
                : {}),
              ...(q.choices ? { choices: q.choices } : {}),
            }))
          ),
        }
      : {}),
    updatedAt: serverTimestamp(),
  });

  await batch.commit();
  return reshuffled;
}

export async function leaveCloudRoom(
  code: string,
  playerId: string,
  isHost: boolean
): Promise<void> {
  try {
    if (isHost) {
      await deleteDoc(doc(db, 'quizRooms', code));
    } else {
      await updateDoc(doc(db, 'quizRooms', code, 'players', playerId), {
        connected: false,
        updatedAt: serverTimestamp(),
      });
    }
  } catch {
    // ignore cleanup errors on leave
  }
}
