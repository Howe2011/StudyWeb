import {
  cleanPlainPreservingSpaces,
  extractExplicitHighlightSpans,
  stripInlineRichTags,
} from './inlineTextUtils.ts';
import { buildMcqChoices, cryptoRandomInt, cryptoShuffle } from './quizMcq.ts';
import { smartSemanticFallbackCheck, stemToken } from './quizGrader.ts';
import type { StudyFlashcard } from '../types.ts';

export type AdaptiveStage = 1 | 2 | 3 | 4;
// Stage 1 = Recognition (Multiple Choice)
// Stage 2 = Cued Recall (Complete Key Phrase / Highlighted Fill-in)
// Stage 3 = Unaided / Active Recall (Live Quiz / Legacy Stage 3)
// Stage 4 = Mastered (Separate-Occasion Spaced Stability Verified)

export interface PracticeItemInput {
  id: string;
  question: string;
  answer: string;
  section: string;
  subjectName: string;
  subjectId: string;
  options?: string[];
  flashcardId?: string;
  flashcardBox?: 1 | 2 | 3 | 4 | 5;
  flashcardDueAt?: number;
  flashcardReps?: number;
  flashcardEase?: number;
  flashcardLapses?: number;
  flashcardIntervalDays?: number;
  learningItemId?: string;
  sourceMcqDeckId?: string;
  sourceMcqCardId?: string;
}

export type AdaptiveSource = 'practice' | 'live-quiz' | 'monster-brawl' | 'flashcards';
export type QuizAnswerMode = 'mcq' | 'blank' | 'typed';

export interface AdaptiveMemoryRecord {
  key: string;
  stage: AdaptiveStage;
  stabilityHours: number;
  difficulty: number; // 0.15 .. 0.95 (custom spaced-stability difficulty estimate)
  streak: number;
  lapses: number;
  reps: number;
  lastSeenAt: number;
  nextDueAt: number;
  avgLatencyMs: number;
  score?: number; // 0 .. 100 global mastery score
  correctCount?: number;
  lastSource?: AdaptiveSource;
  lastResult?: 'correct' | 'wrong' | 'hint';
  questionPreview?: string;
  subjectName?: string;
  section?: string;
  lastAttemptId?: string;
  learningItemId?: string;
  sourceMcqDeckId?: string;
  sourceMcqCardId?: string;
}

export interface AdaptiveOutcomeDelta {
  key: string;
  prevScore: number;
  nextScore: number;
  delta: number;
  prevStage: AdaptiveStage;
  nextStage: AdaptiveStage;
  record: AdaptiveMemoryRecord;
}

export interface SafeBlankPrompt {
  mode: 'phrase-cloze' | 'word-scaffold';
  segments: Array<{ text: string; isBlank: boolean; blankIndex?: number }>;
  blankCount: number;
  wordCount?: number;
  isNumeric?: boolean;
}

export interface ClozeSegment {
  text: string;
  isBlank: boolean;
  blankIndex?: number;
  expected?: string;
}

export interface KeyPhraseChallenge {
  mode: 'phrase-cloze' | 'word-scaffold';
  segments: ClozeSegment[];
  blanks: string[];
  scaffoldDisplay?: string;
  wordCount?: number;
  isNumeric?: boolean;
}

export interface AdaptiveQueueItem {
  item: PracticeItemInput;
  key: string;
  sessionStage: AdaptiveStage; // 1 | 2 in Practice (graduated at 4)
  mcqChoices: string[];
  keyPhraseChallenge: KeyPhraseChallenge;
  attemptsInSession: number;
  missedInSession: boolean;
}

export const ADAPTIVE_UPDATED_EVENT = 'studydeck-adaptive-updated';
export const MIN_SPACED_OCCASION_MS = 4 * 60 * 60 * 1000;

export const ADAPTIVE_STAGE_META: Record<
  AdaptiveStage,
  { box: AdaptiveStage; short: string; label: string; minScore: number }
> = {
  1: { box: 1, short: 'MCQ', label: 'Box 1 · Multiple Choice', minScore: 0 },
  2: { box: 2, short: 'Blank', label: 'Box 2 · Fill in the Blank', minScore: 35 },
  3: { box: 3, short: 'Recall', label: 'Box 3 · Active Recall', minScore: 65 },
  4: { box: 4, short: 'Mastered', label: 'Box 4 · Mastered', minScore: 90 },
};

export function getAdaptiveStageLabel(stage: AdaptiveStage, twoStep = false): string {
  if (twoStep) {
    if (stage <= 1) return 'Box 1 · Multiple Choice';
    if (stage <= 3) return 'Box 2 · Fill in the Blank';
    return 'Mastered';
  }
  return ADAPTIVE_STAGE_META[stage].label;
}

const COMMON_FILLER = new Set([
  'the', 'a', 'an', 'of', 'in', 'on', 'at', 'to', 'for', 'and', 'or', 'by', 'is', 'are',
  'was', 'were', 'be', 'being', 'been', 'it', 'its', 'with', 'from', 'that', 'this',
  'these', 'those', 'as', 'into', 'between', 'which', 'who', 'what', 'when', 'where',
  'why', 'how', 'their', 'they', 'them', 'then', 'than', 'also', 'very', 'more', 'most',
  'some', 'such', 'because', 'due', 'so', 'thus', 'called', 'known', 'means', 'refers',
  'used', 'using', 'made', 'make', 'makes', 'have', 'has', 'had', 'can', 'could', 'would',
  'will', 'may', 'about', 'around', 'only', 'both', 'each', 'other', 'through', 'during',
]);

export function containsNumericToken(text: string): boolean {
  return /\d/.test(stripInlineRichTags(String(text || '')));
}

/**
 * Formats blank underscores strictly by space-separated word count (e.g. "November 1917" -> "____ ____", "1917" -> "____").
 * Never reveals partial digits or partial letters upfront.
 */
export function formatWordCountUnderscores(text: string): string {
  const plain = stripInlineRichTags(String(text || '')).replace(/\s+/g, ' ').trim();
  if (!plain) return '____';
  const words = plain.split(/\s+/).filter(Boolean);
  return (words.length > 0 ? words : [plain]).map(() => '____').join(' ');
}

export function normalizeAdaptiveQuestion(question: string): string {
  return stripInlineRichTags(String(question || ''))
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function makeLegacyAdaptiveItemKey(subjectName: string, section: string, question: string): string {
  const s = (subjectName || 'general').trim().toLowerCase();
  const sec = (section || 'deck').trim().toLowerCase();
  const q = (question || '').trim().toLowerCase().replace(/\s+/g, ' ');
  return `${s}::${sec}::${q}`;
}

export function makeAdaptiveItemKey(subjectName: string, section: string, question: string): string {
  const s = (subjectName || 'general').trim().toLowerCase();
  const sec = (section || 'deck').trim().toLowerCase();
  const q = normalizeAdaptiveQuestion(question);
  return `${s}::${sec}::${q}`;
}

export function resolveCanonicalItemId(item: {
  learningItemId?: string;
  sourceMcqDeckId?: string;
  sourceMcqCardId?: string;
  deckId?: string;
  cardId?: string;
}): string | undefined {
  const explicit = item.learningItemId?.trim();
  if (explicit) return explicit;
  const deckId = (item.sourceMcqDeckId || item.deckId || '').trim();
  const cardId = (item.sourceMcqCardId || item.cardId || '').trim();
  if (deckId && cardId) return `li:${deckId}:${cardId}`;
  return undefined;
}

export function makeCanonicalAdaptiveKey(item: {
  learningItemId?: string;
  sourceMcqDeckId?: string;
  sourceMcqCardId?: string;
  deckId?: string;
  cardId?: string;
  subjectName?: string;
  section?: string;
  question: string;
}): string {
  const canonicalId = resolveCanonicalItemId(item);
  if (canonicalId) return `item::${canonicalId}`;
  return makeAdaptiveItemKey(item.subjectName || 'general', item.section || 'deck', item.question);
}

export function stageFromScore(score: number): AdaptiveStage {
  const clamped = Math.max(0, Math.min(100, Math.round(score || 0)));
  if (clamped >= 90) return 4;
  if (clamped >= 65) return 3;
  if (clamped >= 35) return 2;
  return 1;
}

export function computeMasteryScore(
  rec: AdaptiveMemoryRecord | undefined,
  flashcardBox?: 1 | 2 | 3 | 4 | 5
): number {
  if (rec && typeof rec.score === 'number' && Number.isFinite(rec.score)) {
    return Math.max(0, Math.min(100, Math.round(rec.score)));
  }
  if (rec) {
    const baseByStage = rec.stage === 4 ? 94 : rec.stage === 3 ? 76 : rec.stage === 2 ? 48 : 20;
    const lapsePenalty = Math.min(18, (rec.lapses || 0) * 6);
    const streakBonus = Math.min(6, (rec.streak || 0) * 2);
    return Math.max(5, Math.min(100, baseByStage - lapsePenalty + streakBonus));
  }
  if (flashcardBox && flashcardBox >= 1) {
    const byBox = [0, 28, 52, 78, 95][flashcardBox - 1] ?? 0;
    return byBox;
  }
  return 0;
}

export function formatDueLabel(nextDueAt: number | undefined, reps: number, nowMs = Date.now()): string {
  if (!reps || !nextDueAt) return 'New';
  const diffMs = nextDueAt - nowMs;
  if (diffMs <= 60_000) return 'Due now';
  const mins = Math.round(diffMs / 60_000);
  if (mins < 60) return `In ${mins}m`;
  const hours = Math.round(diffMs / 3_600_000);
  if (hours < 24) return `In ${hours}h`;
  const days = Math.round(diffMs / 86_400_000);
  if (days < 30) return `In ${days}d`;
  const months = Math.round(days / 30);
  return `In ${months}mo`;
}

const LEGACY_STORAGE_KEY = 'studydeck_adaptive_v1';
const SCOPED_STORAGE_PREFIX = 'studydeck_adaptive_v2_';
const SCOPED_RESETS_PREFIX = 'studydeck_adaptive_resets_v2_';
const LEGACY_CLAIMED_BY_KEY = 'studydeck_adaptive_legacy_claimed_by';
const MIGRATED_FLAG_PREFIX = 'studydeck_adaptive_v2_migrated_';

let activeAdaptiveScope = 'guest';

function normalizeScope(uid?: string | null): string {
  const clean = typeof uid === 'string' ? uid.trim() : '';
  return clean || 'guest';
}

export function getAdaptiveAccountScope(): string {
  return activeAdaptiveScope;
}

export function getAdaptiveStorageKey(uid?: string | null): string {
  return `${SCOPED_STORAGE_PREFIX}${normalizeScope(uid ?? activeAdaptiveScope)}`;
}

function getAdaptiveResetsStorageKey(uid?: string | null): string {
  return `${SCOPED_RESETS_PREFIX}${normalizeScope(uid ?? activeAdaptiveScope)}`;
}

function dispatchAdaptiveUpdated(): void {
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent(ADAPTIVE_UPDATED_EVENT));
  }
}

function readRawJsonRecord<T>(key: string): Record<string, T> {
  if (typeof localStorage === 'undefined') return {};
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, T>)
      : {};
  } catch {
    return {};
  }
}

export function loadAdaptiveMemoryMap(uidOverride?: string | null): Record<string, AdaptiveMemoryRecord> {
  if (typeof localStorage === 'undefined') return {};
  const scope = normalizeScope(uidOverride !== undefined ? uidOverride : activeAdaptiveScope);
  const scopedKey = `${SCOPED_STORAGE_PREFIX}${scope}`;
  const raw = localStorage.getItem(scopedKey);
  if (raw !== null) {
    return readRawJsonRecord<AdaptiveMemoryRecord>(scopedKey);
  }
  // If guest scope is read on initial boot before setAdaptiveAccountScope runs, transparently check legacy key
  if (scope === 'guest' && !localStorage.getItem(`${MIGRATED_FLAG_PREFIX}guest`)) {
    const claimedBy = localStorage.getItem(LEGACY_CLAIMED_BY_KEY);
    if (!claimedBy || claimedBy === 'guest') {
      return readRawJsonRecord<AdaptiveMemoryRecord>(LEGACY_STORAGE_KEY);
    }
  }
  return {};
}

export function saveAdaptiveMemoryMap(
  map: Record<string, AdaptiveMemoryRecord>,
  uidOverride?: string | null
): void {
  if (typeof localStorage === 'undefined') return;
  const scope = normalizeScope(uidOverride !== undefined ? uidOverride : activeAdaptiveScope);
  try {
    localStorage.setItem(`${SCOPED_STORAGE_PREFIX}${scope}`, JSON.stringify(map));
    if (scope === normalizeScope(activeAdaptiveScope)) {
      dispatchAdaptiveUpdated();
    }
  } catch {
    // ignore storage quota errors
  }
}

export function loadAdaptiveResetMap(uidOverride?: string | null): Record<string, number> {
  if (typeof localStorage === 'undefined') return {};
  return readRawJsonRecord<number>(
    getAdaptiveResetsStorageKey(uidOverride !== undefined ? uidOverride : activeAdaptiveScope)
  );
}

export function saveAdaptiveResetMap(
  resets: Record<string, number>,
  uidOverride?: string | null
): void {
  if (typeof localStorage === 'undefined') return;
  const scope = normalizeScope(uidOverride !== undefined ? uidOverride : activeAdaptiveScope);
  try {
    // Prune very old reset timestamps (> 180 days) and bound size cleanly
    const entries = Object.entries(resets)
      .filter(([, ts]) => typeof ts === 'number' && Number.isFinite(ts) && ts > 0)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 1500);
    localStorage.setItem(`${SCOPED_RESETS_PREFIX}${scope}`, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // ignore storage quota errors
  }
}

/**
 * Sets the active user scope ('guest' or signed-in uid) for adaptive memory.
 * Safely migrates legacy `studydeck_adaptive_v1` at most once into its owning scope
 * so signing out or switching accounts never leaks one user's mastery records into another.
 */
export function setAdaptiveAccountScope(
  uid: string | null,
  opts?: { allowLegacyMigration?: boolean; mergeFromGuest?: boolean }
): Record<string, AdaptiveMemoryRecord> {
  const nextScope = normalizeScope(uid);
  activeAdaptiveScope = nextScope;

  if (typeof localStorage === 'undefined') return {};

  const scopedKey = `${SCOPED_STORAGE_PREFIX}${nextScope}`;
  const migratedFlagKey = `${MIGRATED_FLAG_PREFIX}${nextScope}`;
  const existingScopedRaw = localStorage.getItem(scopedKey);
  const alreadyMigrated = localStorage.getItem(migratedFlagKey) === '1';

  if (existingScopedRaw === null && !alreadyMigrated) {
    const claimedBy = localStorage.getItem(LEGACY_CLAIMED_BY_KEY);
    const legacyMap = readRawJsonRecord<AdaptiveMemoryRecord>(LEGACY_STORAGE_KEY);
    const hasLegacy = Object.keys(legacyMap).length > 0;
    const canClaimLegacy =
      hasLegacy &&
      (!claimedBy || claimedBy === nextScope) &&
      (nextScope === 'guest' || Boolean(opts?.allowLegacyMigration));

    if (canClaimLegacy) {
      localStorage.setItem(LEGACY_CLAIMED_BY_KEY, nextScope);
      localStorage.setItem(scopedKey, JSON.stringify(legacyMap));
    } else if (existingScopedRaw === null) {
      localStorage.setItem(scopedKey, JSON.stringify({}));
    }
    localStorage.setItem(migratedFlagKey, '1');
  }

  if (opts?.mergeFromGuest && nextScope !== 'guest') {
    const guestMap = loadAdaptiveMemoryMap('guest');
    if (Object.keys(guestMap).length > 0) {
      const merged = mergeAdaptiveMemoryMaps(loadAdaptiveMemoryMap(nextScope), guestMap);
      localStorage.setItem(scopedKey, JSON.stringify(merged.records));
    }
  }

  const loaded = loadAdaptiveMemoryMap(nextScope);
  dispatchAdaptiveUpdated();
  return loaded;
}

export function clearAdaptiveMemoryForScope(uid?: string | null): void {
  const scope = normalizeScope(uid ?? activeAdaptiveScope);
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(`${SCOPED_STORAGE_PREFIX}${scope}`, JSON.stringify({}));
    localStorage.setItem(`${SCOPED_RESETS_PREFIX}${scope}`, JSON.stringify({}));
    if (scope === normalizeScope(activeAdaptiveScope)) {
      dispatchAdaptiveUpdated();
    }
  } catch {
    // ignore
  }
}

export interface AdaptiveSyncEnvelope {
  version: 1;
  updatedAt: string;
  records: Record<string, AdaptiveMemoryRecord>;
  resets?: Record<string, number>;
}

export function serializeAdaptiveSyncEnvelope(uid?: string | null): string {
  const scope = normalizeScope(uid !== undefined ? uid : activeAdaptiveScope);
  const envelope: AdaptiveSyncEnvelope = {
    version: 1,
    updatedAt: new Date().toISOString(),
    records: loadAdaptiveMemoryMap(scope),
    resets: loadAdaptiveResetMap(scope),
  };
  return JSON.stringify(envelope);
}

export function parseAdaptiveSyncEnvelope(rawJson: string): AdaptiveSyncEnvelope | null {
  try {
    const parsed = JSON.parse(rawJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    if (
      (parsed as AdaptiveSyncEnvelope).version === 1 &&
      (parsed as AdaptiveSyncEnvelope).records &&
      typeof (parsed as AdaptiveSyncEnvelope).records === 'object'
    ) {
      const env = parsed as AdaptiveSyncEnvelope;
      return {
        version: 1,
        updatedAt: typeof env.updatedAt === 'string' ? env.updatedAt : new Date().toISOString(),
        records: env.records || {},
        resets: env.resets && typeof env.resets === 'object' ? env.resets : {},
      };
    }
    return {
      version: 1,
      updatedAt: new Date().toISOString(),
      records: parsed as Record<string, AdaptiveMemoryRecord>,
      resets: {},
    };
  } catch {
    return null;
  }
}

export function mergeAdaptiveMemoryMaps(
  localMap: Record<string, AdaptiveMemoryRecord>,
  remoteMap: Record<string, AdaptiveMemoryRecord>,
  localResets: Record<string, number> = {},
  remoteResets: Record<string, number> = {}
): { records: Record<string, AdaptiveMemoryRecord>; resets: Record<string, number> } {
  const mergedResets: Record<string, number> = {};
  for (const key of new Set([...Object.keys(localResets), ...Object.keys(remoteResets)])) {
    const ts = Math.max(Number(localResets[key]) || 0, Number(remoteResets[key]) || 0);
    if (ts > 0) mergedResets[key] = ts;
  }

  const merged: Record<string, AdaptiveMemoryRecord> = {};
  const allKeys = new Set([...Object.keys(localMap), ...Object.keys(remoteMap)]);

  for (const key of allKeys) {
    const lRec = localMap[key];
    const rRec = remoteMap[key];
    const resetAt = mergedResets[key] || 0;

    const lValid = lRec && typeof lRec === 'object' && (!resetAt || (lRec.lastSeenAt || 0) > resetAt);
    const rValid = rRec && typeof rRec === 'object' && (!resetAt || (rRec.lastSeenAt || 0) > resetAt);

    if (lValid && !rValid) {
      merged[key] = lRec;
    } else if (!lValid && rValid) {
      merged[key] = rRec;
    } else if (lValid && rValid) {
      const lSeen = Number(lRec.lastSeenAt) || 0;
      const rSeen = Number(rRec.lastSeenAt) || 0;
      if (Math.abs(lSeen - rSeen) > 500) {
        merged[key] = lSeen >= rSeen ? lRec : rRec;
      } else {
        const lReps = Number(lRec.reps) || 0;
        const rReps = Number(rRec.reps) || 0;
        merged[key] = lReps >= rReps ? lRec : rRec;
      }
    }
  }

  return { records: merged, resets: mergedResets };
}

export function resetAdaptiveDeckProgress(items: PracticeItemInput[]): void {
  const now = Date.now();
  const map = loadAdaptiveMemoryMap();
  const resets = loadAdaptiveResetMap();
  for (const item of items) {
    const { key } = findAdaptiveRecord(item, map);
    const canonicalId = resolveCanonicalItemId(item);
    const canonicalIdKey = canonicalId ? `item::${canonicalId}` : '';
    const pairKey =
      item.sourceMcqDeckId?.trim() && item.sourceMcqCardId?.trim()
        ? `item::li:${item.sourceMcqDeckId.trim()}:${item.sourceMcqCardId.trim()}`
        : '';
    const textKey = makeAdaptiveItemKey(item.subjectName, item.section, item.question);
    const legacyKey = makeLegacyAdaptiveItemKey(item.subjectName, item.section, item.question);
    for (const k of [key, canonicalIdKey, pairKey, textKey, legacyKey]) {
      if (!k) continue;
      delete map[k];
      resets[k] = now;
    }
  }
  saveAdaptiveResetMap(resets);
  saveAdaptiveMemoryMap(map);
}

/**
 * Computes power-law retrievability R(t) = (1 + t / (9 * S))^-1 in (0, 1].
 * Models spaced long-tail memory decay; lower R => higher study urgency.
 */
export function computeRetrievability(rec: AdaptiveMemoryRecord | undefined, nowMs = Date.now()): number {
  if (!rec || !rec.lastSeenAt) return 0;
  const elapsedHours = Math.max(0.05, (nowMs - rec.lastSeenAt) / 3600000);
  const stability = Math.max(1, rec.stabilityHours || 6);
  return Math.pow(1 + elapsedHours / (9 * stability), -1);
}

/**
 * Updates memory stability, difficulty, and next stage using StudyWeb's spaced-stability
 * and retrieval-effort algorithm:
 * - Successful unassisted recall gains more stability when retrievability had faded (desirable difficulty).
 * - Repeated lapse penalties demote stage cleanly and shrink intervals.
 * - Assisted (hint) holds stage steady with modest stability gain.
 */
export function updateAdaptiveRecord(
  prev: AdaptiveMemoryRecord | undefined,
  key: string,
  outcome: {
    correct: boolean;
    usedHint?: boolean;
    stageTested: AdaptiveStage;
    latencyMs: number;
    flashcardBox?: 1 | 2 | 3 | 4 | 5;
    flashcardReps?: number;
    flashcardIntervalDays?: number;
    source?: AdaptiveSource;
    twoStep?: boolean;
    sameSessionRepeat?: boolean;
    afterFeedback?: boolean;
    nowMs?: number;
    minSpacedOccasionMs?: number;
    subjectName?: string;
    section?: string;
    questionPreview?: string;
    attemptId?: string;
    learningItemId?: string;
    sourceMcqDeckId?: string;
    sourceMcqCardId?: string;
  }
): AdaptiveMemoryRecord {
  // Idempotent guard: never double-count the exact same attempt event.
  if (outcome.attemptId && prev && prev.lastAttemptId === outcome.attemptId) {
    return prev;
  }

  const now = outcome.nowMs ?? Date.now();
  const minSpacedMs = outcome.minSpacedOccasionMs ?? MIN_SPACED_OCCASION_MS;
  const baseDifficulty = prev?.difficulty ?? 0.45;
  const baseStability =
    prev?.stabilityHours ??
    (outcome.flashcardBox && outcome.flashcardBox >= 4 ? 48 : outcome.flashcardBox === 3 ? 18 : 4);

  const latencySec = Math.max(0.5, Math.min(45, outcome.latencyMs / 1000));
  const speedBonus = latencySec <= 3.5 ? 1.25 : latencySec <= 6 ? 1.12 : latencySec <= 13 ? 1.0 : 0.85;
  const prevR = prev ? computeRetrievability(prev, now) : 0.4;
  // Desirable difficulty: recalling an item near its threshold boosts memory trace up to +45%
  const desirableDifficultyBoost = 1 + Math.max(0, 1 - prevR) * 0.45;
  const prevScore = computeMasteryScore(prev, outcome.flashcardBox);
  const prevStage: AdaptiveStage = prev?.stage ?? stageFromScore(prevScore);
  const prevCorrect = prev?.correctCount ?? Math.max(0, (prev?.reps || 0) - (prev?.lapses || 0));
  const meta = {
    ...(outcome.source ? { lastSource: outcome.source } : prev?.lastSource ? { lastSource: prev.lastSource } : {}),
    ...(outcome.subjectName ? { subjectName: outcome.subjectName } : prev?.subjectName ? { subjectName: prev.subjectName } : {}),
    ...(outcome.section ? { section: outcome.section } : prev?.section ? { section: prev.section } : {}),
    ...(outcome.questionPreview
      ? { questionPreview: outcome.questionPreview.slice(0, 180) }
      : prev?.questionPreview
      ? { questionPreview: prev.questionPreview }
      : {}),
    ...(outcome.attemptId ? { lastAttemptId: outcome.attemptId } : prev?.lastAttemptId ? { lastAttemptId: prev.lastAttemptId } : {}),
    ...(outcome.learningItemId
      ? { learningItemId: outcome.learningItemId }
      : prev?.learningItemId
      ? { learningItemId: prev.learningItemId }
      : {}),
    ...(outcome.sourceMcqDeckId
      ? { sourceMcqDeckId: outcome.sourceMcqDeckId }
      : prev?.sourceMcqDeckId
      ? { sourceMcqDeckId: prev.sourceMcqDeckId }
      : {}),
    ...(outcome.sourceMcqCardId
      ? { sourceMcqCardId: outcome.sourceMcqCardId }
      : prev?.sourceMcqCardId
      ? { sourceMcqCardId: prev.sourceMcqCardId }
      : {}),
  };

  if (!outcome.correct) {
    // Drastic score drop on mistakes so weak items immediately drop boxes and repeat soon
    const nextScore = Math.max(0, Math.round(prevScore * 0.45) - 6);
    const demotedCap = Math.max(1, outcome.stageTested - 1) as AdaptiveStage;
    const nextStage = Math.max(1, Math.min(demotedCap, stageFromScore(nextScore))) as AdaptiveStage;
    const nextDifficulty = Math.min(0.95, baseDifficulty + 0.14);
    const nextStability = Math.max(1, Math.pow(baseStability, 0.45) * 0.75);
    return {
      key,
      stage: nextStage,
      stabilityHours: nextStability,
      difficulty: nextDifficulty,
      streak: 0,
      lapses: (prev?.lapses || 0) + 1,
      reps: (prev?.reps || 0) + 1,
      correctCount: prevCorrect,
      score: nextScore,
      lastResult: 'wrong',
      lastSeenAt: now,
      nextDueAt: now + 4 * 60 * 1000,
      avgLatencyMs: prev?.avgLatencyMs
        ? Math.round(prev.avgLatencyMs * 0.7 + outcome.latencyMs * 0.3)
        : outcome.latencyMs,
      ...meta,
    };
  }

  if (outcome.usedHint) {
    const nextStability = Math.min(24 * 30, Math.max(2, baseStability * 1.2));
    const nextScore = Math.min(78, prevScore + 5);
    const cappedStage = Math.min(2, Math.max(1, prevStage, outcome.stageTested)) as AdaptiveStage;
    return {
      key,
      stage: cappedStage,
      stabilityHours: nextStability,
      difficulty: Math.min(0.95, baseDifficulty + 0.03),
      streak: prev?.streak || 0,
      lapses: prev?.lapses || 0,
      reps: (prev?.reps || 0) + 1,
      correctCount: prevCorrect + 1,
      score: nextScore,
      lastResult: 'hint',
      lastSeenAt: now,
      nextDueAt: now + nextStability * 3600000,
      avgLatencyMs: prev?.avgLatencyMs
        ? Math.round(prev.avgLatencyMs * 0.7 + outcome.latencyMs * 0.3)
        : outcome.latencyMs,
      ...meta,
    };
  }

  // Post-feedback attempt in the same session: record recovery step without inflating mastery
  if (outcome.afterFeedback) {
    const nextStability = Math.min(18, Math.max(4, baseStability * 1.15));
    const nextScore = Math.min(58, prevScore + 9);
    const cappedStage = Math.min(2, Math.max(1, prevStage)) as AdaptiveStage;
    return {
      key,
      stage: cappedStage,
      stabilityHours: nextStability,
      difficulty: Math.min(0.95, Math.max(0.2, baseDifficulty + 0.01)),
      streak: Math.min(1, (prev?.streak || 0) + 1),
      lapses: prev?.lapses || 0,
      reps: (prev?.reps || 0) + 1,
      correctCount: prevCorrect + 1,
      score: nextScore,
      lastResult: 'correct',
      lastSeenAt: now,
      nextDueAt: now + nextStability * 3600000,
      avgLatencyMs: prev?.avgLatencyMs
        ? Math.round(prev.avgLatencyMs * 0.7 + outcome.latencyMs * 0.3)
        : outcome.latencyMs,
      ...meta,
    };
  }

  // Same-session non-error verification (e.g. Deep Understanding format switch):
  // Reinforces stability modestly but never graduates directly to Mastered in one sitting.
  if (outcome.sameSessionRepeat) {
    const nextStability = Math.min(24, Math.max(6, baseStability * 1.25));
    const nextScore = Math.min(84, prevScore + 8);
    const cappedStage = Math.min(
      3,
      Math.max(prevStage >= 4 ? 3 : prevStage, Math.min(2, outcome.stageTested))
    ) as AdaptiveStage;
    return {
      key,
      stage: prevStage >= 4 ? 4 : cappedStage,
      stabilityHours: nextStability,
      difficulty: Math.max(0.15, baseDifficulty - 0.02),
      streak: (prev?.streak || 0) + 1,
      lapses: prev?.lapses || 0,
      reps: (prev?.reps || 0) + 1,
      correctCount: prevCorrect + 1,
      score: prevStage >= 4 ? Math.max(90, prevScore) : nextScore,
      lastResult: 'correct',
      lastSeenAt: now,
      nextDueAt: now + nextStability * 3600000,
      avgLatencyMs: prev?.avgLatencyMs
        ? Math.round(prev.avgLatencyMs * 0.7 + outcome.latencyMs * 0.3)
        : outcome.latencyMs,
      ...meta,
    };
  }

  const isPracticeTwoStep = outcome.twoStep ?? outcome.source === 'practice';
  const stageMultiplier =
    outcome.stageTested >= 3 || (isPracticeTwoStep && outcome.stageTested >= 2)
      ? 2.35
      : outcome.stageTested === 2
      ? 1.75
      : 1.4;
  const difficultyDamping = 1.28 - baseDifficulty * 0.58;
  const nextStability = Math.min(
    24 * 120,
    Math.max(
      6,
      baseStability * stageMultiplier * difficultyDamping * speedBonus * desirableDifficultyBoost
    )
  );

  // Separate-occasion spaced verification required before graduating to Mastered (Stage 4)
  const hasSpacedPriorFromMemory = Boolean(
    prev &&
      prev.lastSeenAt > 0 &&
      now - prev.lastSeenAt >= minSpacedMs &&
      prev.lastResult !== 'wrong' &&
      prevCorrect >= 1
  );
  const hasSpacedPriorFromFlashcard = Boolean(
    (!prev || prev.lastSeenAt === 0 || now - prev.lastSeenAt >= minSpacedMs) &&
      (outcome.flashcardReps ?? 0) >= 2 &&
      (outcome.flashcardIntervalDays ?? 0) >= 1 &&
      prev?.lastResult !== 'wrong'
  );
  const hasSpacedPrior = !outcome.sameSessionRepeat && (hasSpacedPriorFromMemory || hasSpacedPriorFromFlashcard);
  const recoveredSinceLastWrong =
    prev?.lastResult !== 'wrong' && ((prev?.lapses || 0) === 0 || (prev?.streak || 0) >= 1);
  const canGraduateMastered = hasSpacedPrior && prevCorrect >= 1 && recoveredSinceLastWrong;

  const speedPts = latencySec <= 4 ? 4 : latencySec <= 9 ? 2 : 0;
  const streakPts = Math.min(4, prev?.streak || 0);
  let nextScore = prevScore;
  let nextStage: AdaptiveStage = prevStage;

  if (outcome.stageTested === 1) {
    if (prevStage <= 1) {
      // Promote from Box 1 (MCQ) -> Box 2 (Fill in the Blank / Recall)
      nextStage = 2;
      nextScore = Math.min(56, Math.max(36, prevScore + 18 + speedPts + streakPts));
    } else {
      // Recognition review alone reinforces gently without graduating an unmastered item to Mastered
      nextScore = prevStage >= 4 ? Math.min(100, prevScore + 3) : Math.min(82, prevScore + 7 + Math.round(speedPts / 2));
      nextStage = prevStage >= 4 ? 4 : (Math.max(prevStage, 2) as AdaptiveStage);
    }
  } else if (outcome.stageTested === 2) {
    if (canGraduateMastered && (isPracticeTwoStep || prevStage >= 3 || prevScore >= 65)) {
      nextStage = 4;
      nextScore = Math.min(100, Math.max(92, prevScore + 22 + speedPts + streakPts));
    } else if (prevStage >= 4) {
      nextStage = 4;
      nextScore = Math.min(100, Math.max(92, prevScore + 5 + speedPts));
    } else {
      nextStage = isPracticeTwoStep ? 2 : 3;
      nextScore = Math.min(84, Math.max(64, prevScore + 18 + speedPts + streakPts));
    }
  } else if (outcome.stageTested === 3) {
    if (canGraduateMastered) {
      nextStage = 4;
      nextScore = Math.min(100, Math.max(92, prevScore + 22 + speedPts + streakPts));
    } else {
      nextStage = prevStage >= 4 ? 4 : 3;
      nextScore = prevStage >= 4 ? Math.min(100, Math.max(92, prevScore + 5)) : Math.min(84, Math.max(70, prevScore + 18 + speedPts + streakPts));
    }
  } else {
    nextStage = 4;
    nextScore = Math.min(100, Math.max(92, prevScore + 6 + speedPts));
  }

  const nextDifficulty = Math.max(0.15, baseDifficulty - (latencySec <= 6 ? 0.08 : 0.03));

  return {
    key,
    stage: nextStage,
    stabilityHours: nextStability,
    difficulty: nextDifficulty,
    streak: (prev?.streak || 0) + 1,
    lapses: prev?.lapses || 0,
    reps: (prev?.reps || 0) + 1,
    correctCount: prevCorrect + 1,
    score: nextScore,
    lastResult: 'correct',
    lastSeenAt: now,
    nextDueAt: now + nextStability * 3600000,
    avgLatencyMs: prev?.avgLatencyMs
      ? Math.round(prev.avgLatencyMs * 0.7 + outcome.latencyMs * 0.3)
      : outcome.latencyMs,
    ...meta,
  };
}

function extractNormalizedTail(storageKey: string): string {
  const firstSep = storageKey.indexOf('::');
  if (firstSep < 0) return normalizeAdaptiveQuestion(storageKey);
  const secondSep = storageKey.indexOf('::', firstSep + 2);
  if (secondSep < 0) return normalizeAdaptiveQuestion(storageKey.slice(firstSep + 2));
  return normalizeAdaptiveQuestion(storageKey.slice(secondSep + 2));
}

export function findAdaptiveRecordByText(
  memoryMap: Record<string, AdaptiveMemoryRecord>,
  query: { subjectName?: string; section?: string; question: string }
): { key: string; rec: AdaptiveMemoryRecord | undefined } {
  const subject = query.subjectName || 'general';
  const section = query.section || 'deck';
  const primaryKey = makeAdaptiveItemKey(subject, section, query.question);
  if (memoryMap[primaryKey]) return { key: primaryKey, rec: memoryMap[primaryKey] };

  const legacyKey = makeLegacyAdaptiveItemKey(subject, section, query.question);
  if (memoryMap[legacyKey]) return { key: legacyKey, rec: memoryMap[legacyKey] };

  const normQ = normalizeAdaptiveQuestion(query.question);
  if (!normQ) return { key: primaryKey, rec: undefined };

  const s = subject.trim().toLowerCase();
  const hasSpecificSubject = s !== '' && s !== 'general';
  const prefix = `${s}::`;
  let fallbackMatch: { key: string; rec: AdaptiveMemoryRecord } | null = null;

  for (const [k, rec] of Object.entries(memoryMap)) {
    // Never match a canonical ID record (`item::...`) by question text tail.
    if (k.startsWith('item::')) continue;
    const tail = extractNormalizedTail(k);
    if (tail !== normQ) continue;
    if (hasSpecificSubject && k.startsWith(prefix)) {
      return { key: k, rec };
    }
    if (
      !fallbackMatch ||
      (rec.lastSeenAt || 0) > (fallbackMatch.rec.lastSeenAt || 0)
    ) {
      fallbackMatch = { key: k, rec };
    }
  }

  if (fallbackMatch && (normQ.length >= 6 || !hasSpecificSubject)) {
    return fallbackMatch;
  }
  return { key: primaryKey, rec: undefined };
}

export function findAdaptiveRecord(
  item: {
    learningItemId?: string;
    sourceMcqDeckId?: string;
    sourceMcqCardId?: string;
    deckId?: string;
    cardId?: string;
    subjectName?: string;
    section?: string;
    question: string;
  },
  memoryMap: Record<string, AdaptiveMemoryRecord>
): { key: string; rec: AdaptiveMemoryRecord | undefined } {
  const canonicalId = resolveCanonicalItemId(item);
  if (canonicalId) {
    const canonicalKey = `item::${canonicalId}`;
    if (memoryMap[canonicalKey]) {
      return { key: canonicalKey, rec: memoryMap[canonicalKey] };
    }
    // Also check explicit sourceMcqDeckId + sourceMcqCardId pair key in case caller supplied a custom learningItemId
    const deckId = (item.sourceMcqDeckId || item.deckId || '').trim();
    const cardId = (item.sourceMcqCardId || item.cardId || '').trim();
    if (deckId && cardId) {
      const pairKey = `item::li:${deckId}:${cardId}`;
      if (pairKey !== canonicalKey && memoryMap[pairKey]) {
        return { key: pairKey, rec: memoryMap[pairKey] };
      }
    }
    // Legacy compatibility: exact subject+section+question match only (never cross-deck tail fallback
    // when an item declares a canonical identity so unrelated decks with identical wording never collide).
    const exactTextKey = makeAdaptiveItemKey(
      item.subjectName || 'general',
      item.section || 'deck',
      item.question
    );
    if (memoryMap[exactTextKey]) {
      return { key: canonicalKey, rec: memoryMap[exactTextKey] };
    }
    const legacyExactKey = makeLegacyAdaptiveItemKey(
      item.subjectName || 'general',
      item.section || 'deck',
      item.question
    );
    if (memoryMap[legacyExactKey]) {
      return { key: canonicalKey, rec: memoryMap[legacyExactKey] };
    }
    return { key: canonicalKey, rec: undefined };
  }

  return findAdaptiveRecordByText(memoryMap, {
    subjectName: item.subjectName,
    section: item.section,
    question: item.question,
  });
}

/**
 * Safely and idempotently migrates legacy text-keyed adaptive records to canonical `item::...` keys.
 * - Migrates a legacy key ONLY when exactly one canonical item maps to that exact legacy key.
 * - Leaves ambiguous keys (shared by 2+ items) untouched in place so progress is never wrongly merged.
 * - Never deletes or resets records.
 */
export function migrateAdaptiveMemoryToCanonicalIds(
  memoryMap: Record<string, AdaptiveMemoryRecord>,
  items: Array<{
    learningItemId?: string;
    sourceMcqDeckId?: string;
    sourceMcqCardId?: string;
    deckId?: string;
    cardId?: string;
    subjectName?: string;
    section?: string;
    question: string;
  }>
): { map: Record<string, AdaptiveMemoryRecord>; migratedCount: number; skippedAmbiguousCount: number } {
  const candidatesByLegacyKey = new Map<string, Set<string>>();
  const metaByCanonicalKey = new Map<
    string,
    { learningItemId: string; sourceMcqDeckId?: string; sourceMcqCardId?: string }
  >();

  for (const item of items) {
    const canonicalId = resolveCanonicalItemId(item);
    if (!canonicalId) continue;
    const canonicalKey = `item::${canonicalId}`;
    metaByCanonicalKey.set(canonicalKey, {
      learningItemId: canonicalId,
      ...(item.sourceMcqDeckId || item.deckId
        ? { sourceMcqDeckId: (item.sourceMcqDeckId || item.deckId || '').trim() }
        : {}),
      ...(item.sourceMcqCardId || item.cardId
        ? { sourceMcqCardId: (item.sourceMcqCardId || item.cardId || '').trim() }
        : {}),
    });

    const textKey = makeAdaptiveItemKey(
      item.subjectName || 'general',
      item.section || 'deck',
      item.question
    );
    const legacyKey = makeLegacyAdaptiveItemKey(
      item.subjectName || 'general',
      item.section || 'deck',
      item.question
    );
    for (const lk of new Set([textKey, legacyKey])) {
      if (!candidatesByLegacyKey.has(lk)) candidatesByLegacyKey.set(lk, new Set());
      candidatesByLegacyKey.get(lk)!.add(canonicalKey);
    }
  }

  let migratedCount = 0;
  let skippedAmbiguousCount = 0;
  const next: Record<string, AdaptiveMemoryRecord> = { ...memoryMap };

  for (const [legacyKey, canonicalSet] of candidatesByLegacyKey.entries()) {
    const rec = next[legacyKey];
    if (!rec || legacyKey.startsWith('item::')) continue;
    if (canonicalSet.size !== 1) {
      skippedAmbiguousCount += 1;
      continue;
    }
    const [canonicalKey] = Array.from(canonicalSet);
    const meta = metaByCanonicalKey.get(canonicalKey);
    if (!next[canonicalKey]) {
      next[canonicalKey] = {
        ...rec,
        key: canonicalKey,
        ...(meta?.learningItemId ? { learningItemId: meta.learningItemId } : {}),
        ...(meta?.sourceMcqDeckId ? { sourceMcqDeckId: meta.sourceMcqDeckId } : {}),
        ...(meta?.sourceMcqCardId ? { sourceMcqCardId: meta.sourceMcqCardId } : {}),
      };
      delete next[legacyKey];
      migratedCount += 1;
    }
  }

  return { map: next, migratedCount, skippedAmbiguousCount };
}

/**
 * Probability [0..1] that a flashcard's progression warrants Fill-in-the-Blank recall over Stage 1 MCQ.
 * Better-known flashcards (higher Leitner box, more reps, fewer lapses, higher ease) are progressively
 * more likely to challenge the learner with Fill-in-the-Blank active recall.
 */
export function computeFlashcardBlankProbability(item: {
  flashcardBox?: 1 | 2 | 3 | 4 | 5;
  flashcardReps?: number;
  flashcardEase?: number;
  flashcardLapses?: number;
  flashcardIntervalDays?: number;
}): number {
  const box = item.flashcardBox ?? 0;
  if (box <= 1) return 0;
  const reps = item.flashcardReps ?? 0;
  const ease = item.flashcardEase ?? 2.3;
  const lapses = item.flashcardLapses ?? 0;
  const intervalDays = item.flashcardIntervalDays ?? 0;

  if (box >= 5) return 1.0;

  let base = 0.35;
  if (box === 3) base = 0.7;
  else if (box === 4) base = 0.9;

  const repBonus = reps >= 3 ? 0.08 : reps >= 2 ? 0.04 : 0;
  const easeBonus = ease >= 2.5 ? 0.05 : ease < 2.0 ? -0.06 : 0;
  const intervalBonus = intervalDays >= 6 ? 0.05 : 0;
  const lapsePenalty = Math.min(0.25, lapses * 0.08);

  return Math.max(0.15, Math.min(0.98, base + repBonus + easeBonus + intervalBonus - lapsePenalty));
}

/**
 * Syncs a Flashcards rating (1=Again, 2=Hard, 3=Good, 4=Easy) into Adaptive Quiz memory so
 * Flashcard mastery directly drives MCQ vs Fill-in-the-Blank progression.
 */
export function syncFlashcardReviewToAdaptive(
  card: StudyFlashcard,
  subjectName: string,
  rating: 1 | 2 | 3 | 4,
  opts?: {
    prevLastReviewedAt?: number;
    prevReps?: number;
    prevIntervalDays?: number;
    sameSessionRepeat?: boolean;
    attemptId?: string;
    nowMs?: number;
    minSpacedOccasionMs?: number;
  }
): void {
  const section = (card.sectionName || 'Core Deck').trim() || 'Core Deck';
  const map = loadAdaptiveMemoryMap();
  const { key: targetKey, rec: prev } = findAdaptiveRecord(
    {
      learningItemId: card.learningItemId,
      sourceMcqDeckId: card.sourceMcqDeckId,
      sourceMcqCardId: card.sourceMcqCardId,
      subjectName,
      section,
      question: card.q,
    },
    map
  );
  if (opts?.attemptId && prev && prev.lastAttemptId === opts.attemptId) {
    return;
  }
  const resolvedCanonicalId = resolveCanonicalItemId(card);

  const now = opts?.nowMs ?? Date.now();
  const minSpacedMs = opts?.minSpacedOccasionMs ?? MIN_SPACED_OCCASION_MS;
  const box = card.box ?? 1;
  const prevScore = computeMasteryScore(prev, box);
  const prevStage: AdaptiveStage = prev?.stage ?? stageFromScore(prevScore);
  const prevCorrect = prev?.correctCount ?? Math.max(0, (prev?.reps || 0) - (prev?.lapses || 0));
  const lastTouch = opts?.prevLastReviewedAt ?? prev?.lastSeenAt ?? 0;
  const hasSpacedPrior =
    !opts?.sameSessionRepeat &&
    prev?.lastResult !== 'wrong' &&
    ((lastTouch > 0 && now - lastTouch >= minSpacedMs && (prevCorrect >= 1 || (opts?.prevReps ?? 0) >= 1)) ||
      ((opts?.prevReps ?? 0) >= 2 && (opts?.prevIntervalDays ?? 0) >= 1));

  let nextScore = prevScore;
  let nextStage: AdaptiveStage = prevStage;
  if (rating === 1) {
    nextScore = Math.min(28, Math.max(0, Math.round(prevScore * 0.45) - 6));
    nextStage = 1;
  } else if (rating === 2) {
    nextScore = Math.min(60, Math.max(prevScore + 6, box >= 3 ? 40 : 20));
    nextStage = Math.min(2, Math.max(1, stageFromScore(nextScore))) as AdaptiveStage;
  } else if (rating === 3) {
    const boxFloor = hasSpacedPrior
      ? box >= 5
        ? 94
        : box >= 4
        ? 76
        : box >= 3
        ? 58
        : 38
      : Math.min(78, box >= 3 ? 58 : 38);
    nextScore = hasSpacedPrior
      ? Math.min(100, Math.max(boxFloor, prevScore + 18))
      : Math.min(82, Math.max(boxFloor, prevScore + 16));
    nextStage = hasSpacedPrior
      ? (Math.max(prevStage, stageFromScore(nextScore)) as AdaptiveStage)
      : (Math.min(3, Math.max(prevStage >= 4 ? 4 : prevStage, stageFromScore(nextScore))) as AdaptiveStage);
  } else {
    const boxFloor = hasSpacedPrior
      ? box >= 5
        ? 98
        : box >= 4
        ? 92
        : box >= 3
        ? 70
        : 46
      : Math.min(82, box >= 3 ? 68 : 46);
    nextScore = hasSpacedPrior
      ? Math.min(100, Math.max(boxFloor, prevScore + 24))
      : Math.min(84, Math.max(boxFloor, prevScore + 20));
    nextStage = hasSpacedPrior
      ? (Math.max(prevStage, stageFromScore(nextScore)) as AdaptiveStage)
      : (Math.min(3, Math.max(prevStage >= 4 ? 4 : prevStage, stageFromScore(nextScore))) as AdaptiveStage);
  }

  const stabilityHours = Math.max(
    rating === 1 ? 1 : 6,
    (card.intervalDays || (rating === 1 ? 0.1 : 1)) * 24
  );

  map[targetKey] = {
    key: targetKey,
    stage: nextStage,
    stabilityHours,
    difficulty:
      rating === 1
        ? Math.min(0.95, (prev?.difficulty ?? 0.45) + 0.12)
        : rating === 4
        ? Math.max(0.15, (prev?.difficulty ?? 0.45) - 0.08)
        : prev?.difficulty ?? 0.4,
    streak: rating === 1 ? 0 : (prev?.streak || 0) + 1,
    lapses: rating === 1 ? (prev?.lapses || 0) + 1 : prev?.lapses || 0,
    reps: Math.max((prev?.reps || 0) + 1, card.reps || 1),
    correctCount: rating === 1 ? prevCorrect : prevCorrect + 1,
    score: nextScore,
    lastSource: 'flashcards',
    lastResult: rating === 1 ? 'wrong' : rating === 2 ? 'hint' : 'correct',
    questionPreview: stripInlineRichTags(card.q || '').slice(0, 180),
    subjectName,
    section,
    lastSeenAt: now,
    nextDueAt: rating === 1 ? now + 4 * 60 * 1000 : card.dueAt || now + stabilityHours * 3600000,
    avgLatencyMs: prev?.avgLatencyMs || 3500,
    ...(opts?.attemptId ? { lastAttemptId: opts.attemptId } : prev?.lastAttemptId ? { lastAttemptId: prev.lastAttemptId } : {}),
    ...(resolvedCanonicalId ? { learningItemId: resolvedCanonicalId } : prev?.learningItemId ? { learningItemId: prev.learningItemId } : {}),
    ...(card.sourceMcqDeckId ? { sourceMcqDeckId: card.sourceMcqDeckId } : prev?.sourceMcqDeckId ? { sourceMcqDeckId: prev.sourceMcqDeckId } : {}),
    ...(card.sourceMcqCardId ? { sourceMcqCardId: card.sourceMcqCardId } : prev?.sourceMcqCardId ? { sourceMcqCardId: prev.sourceMcqCardId } : {}),
  };

  saveAdaptiveMemoryMap(map);
}

/**
 * Records a Live Quiz, Monster Brawl, or Practice outcome into the single global adaptive memory map
 * and returns the before/after mastery score & box delta for immediate UI feedback.
 */
export function recordGlobalQuizOutcome(params: {
  question: string;
  subjectName?: string;
  section?: string;
  learningItemId?: string;
  sourceMcqDeckId?: string;
  sourceMcqCardId?: string;
  deckId?: string;
  cardId?: string;
  attemptId?: string;
  correct: boolean;
  usedHint?: boolean;
  stageTested: AdaptiveStage;
  latencyMs: number;
  source: AdaptiveSource;
  twoStep?: boolean;
  flashcardBox?: 1 | 2 | 3 | 4 | 5;
  flashcardReps?: number;
  flashcardIntervalDays?: number;
  sameSessionRepeat?: boolean;
  afterFeedback?: boolean;
  nowMs?: number;
}): AdaptiveOutcomeDelta {
  const map = loadAdaptiveMemoryMap();
  const { key, rec: prev } = findAdaptiveRecord(
    {
      learningItemId: params.learningItemId,
      sourceMcqDeckId: params.sourceMcqDeckId,
      sourceMcqCardId: params.sourceMcqCardId,
      deckId: params.deckId,
      cardId: params.cardId,
      subjectName: params.subjectName,
      section: params.section,
      question: params.question,
    },
    map
  );
  const prevScore = computeMasteryScore(prev, params.flashcardBox);
  const prevStage: AdaptiveStage = prev?.stage ?? stageFromScore(prevScore);
  const nextRec = updateAdaptiveRecord(prev, key, {
    correct: params.correct,
    usedHint: params.usedHint,
    stageTested: params.stageTested,
    latencyMs: params.latencyMs,
    flashcardBox: params.flashcardBox,
    flashcardReps: params.flashcardReps,
    flashcardIntervalDays: params.flashcardIntervalDays,
    source: params.source,
    twoStep: params.twoStep,
    sameSessionRepeat: params.sameSessionRepeat,
    afterFeedback: params.afterFeedback,
    nowMs: params.nowMs,
    subjectName: params.subjectName,
    section: params.section,
    questionPreview: stripInlineRichTags(params.question || ''),
    attemptId: params.attemptId,
    learningItemId: resolveCanonicalItemId(params),
    sourceMcqDeckId: params.sourceMcqDeckId || params.deckId,
    sourceMcqCardId: params.sourceMcqCardId || params.cardId,
  });
  map[key] = nextRec;
  saveAdaptiveMemoryMap(map);
  const nextScore = computeMasteryScore(nextRec, params.flashcardBox);
  return {
    key,
    prevScore,
    nextScore,
    delta: nextScore - prevScore,
    prevStage,
    nextStage: nextRec.stage,
    record: nextRec,
  };
}

/**
 * Builds a client-safe Fill-in-the-Blank prompt containing ONLY underscore placeholders
 * and surrounding context — never leaks expected answer strings.
 */
export function buildSafeBlankPrompt(answerRaw: string): SafeBlankPrompt {
  const ch = extractKeyPhraseChallenge(answerRaw, { highlightedOnly: true });
  return {
    mode: ch.mode,
    segments: ch.segments.map((s) => ({
      text: s.text,
      isBlank: s.isBlank,
      ...(typeof s.blankIndex === 'number' ? { blankIndex: s.blankIndex } : {}),
    })),
    blankCount: ch.blanks.length,
    ...(typeof ch.wordCount === 'number' ? { wordCount: ch.wordCount } : {}),
    ...(typeof ch.isNumeric === 'boolean' ? { isNumeric: ch.isNumeric } : {}),
  };
}

const ANSWER_MODE_PREFIX = '__SDMODE__:';
const BLANK_PARTS_SEP = ' ||| ';

export function encodeQuizSubmission(mode: QuizAnswerMode, value: string | string[]): string {
  const joined = Array.isArray(value)
    ? value.map((v) => String(v || '').trim()).join(BLANK_PARTS_SEP)
    : String(value || '').trim();
  return `${ANSWER_MODE_PREFIX}${mode}:${joined}`;
}

export function decodeQuizSubmission(raw: string): {
  mode: QuizAnswerMode | null;
  answer: string;
  parts: string[];
} {
  const str = String(raw || '');
  if (str.startsWith(ANSWER_MODE_PREFIX)) {
    const rest = str.slice(ANSWER_MODE_PREFIX.length);
    const colonIdx = rest.indexOf(':');
    if (colonIdx > 0) {
      const tag = rest.slice(0, colonIdx);
      const body = rest.slice(colonIdx + 1);
      if (tag === 'mcq' || tag === 'blank' || tag === 'typed') {
        const parts = tag === 'blank' ? body.split(BLANK_PARTS_SEP).map((p) => p.trim()) : [body.trim()];
        const display = tag === 'blank' ? parts.filter(Boolean).join(' / ') : body.trim();
        return { mode: tag, answer: display, parts };
      }
    }
  }
  const clean = str.trim();
  return { mode: null, answer: clean, parts: [clean] };
}

/**
 * Resolves the effective mastery stage for a single card in Live Quiz / Monster Brawl,
 * factoring in both adaptive memory and any matching StudyFlashcard Leitner box.
 */
export function resolveCardGlobalStage(params: {
  question: string;
  subjectName?: string;
  section?: string;
  learningItemId?: string;
  sourceMcqDeckId?: string;
  sourceMcqCardId?: string;
  deckId?: string;
  cardId?: string;
  flashcardBox?: 1 | 2 | 3 | 4 | 5;
  memoryMap?: Record<string, AdaptiveMemoryRecord>;
}): { stage: AdaptiveStage; score: number; rec: AdaptiveMemoryRecord | undefined } {
  const map = params.memoryMap || loadAdaptiveMemoryMap();
  const { rec } = findAdaptiveRecord(
    {
      learningItemId: params.learningItemId,
      sourceMcqDeckId: params.sourceMcqDeckId,
      sourceMcqCardId: params.sourceMcqCardId,
      deckId: params.deckId,
      cardId: params.cardId,
      subjectName: params.subjectName,
      section: params.section,
      question: params.question,
    },
    map
  );
  const score = computeMasteryScore(rec, params.flashcardBox);
  if (rec) {
    if (rec.stage === 1 && rec.lapses === 0 && (params.flashcardBox ?? 0) >= 3) {
      return { stage: 2, score: Math.max(score, 40), rec };
    }
    return { stage: rec.stage, score, rec };
  }
  return { stage: stageFromScore(score), score, rec: undefined };
}

/**
 * Orders quiz cards so weak/lapsed and due items appear first, unseen items next,
 * learning items in the middle, and fresh mastered items last — with light shuffling
 * and section interleaving inside each tier so sessions stay varied.
 */
export function rankCardsByAdaptivePriority<
  T extends {
    question: string;
    section?: string;
    cardId?: string;
    deckId?: string;
    learningItemId?: string;
    sourceMcqDeckId?: string;
    sourceMcqCardId?: string;
  }
>(
  cards: T[],
  options?: {
    subjectName?: string;
    memoryMap?: Record<string, AdaptiveMemoryRecord>;
    flashcards?: StudyFlashcard[];
    nowMs?: number;
  }
): T[] {
  if (cards.length <= 1) return [...cards];
  const now = options?.nowMs ?? Date.now();
  const memoryMap = options?.memoryMap || loadAdaptiveMemoryMap();
  const fcById = new Map<string, StudyFlashcard>();
  const fcByCanonicalId = new Map<string, StudyFlashcard>();
  const fcByNormQ = new Map<string, StudyFlashcard>();
  if (options?.flashcards) {
    for (const fc of options.flashcards) {
      fcById.set(fc.id, fc);
      const cid = resolveCanonicalItemId(fc);
      if (cid) fcByCanonicalId.set(cid, fc);
      const nq = normalizeAdaptiveQuestion(fc.q);
      if (nq && !fcByNormQ.has(nq)) fcByNormQ.set(nq, fc);
    }
  }

  // Priority tiers:
  // 0: Overdue + weak mastery or repeated mistakes
  // 1: Currently due for review (stage < 4)
  // 2: Previously missed items needing another retrieval pass
  // 3: New / untested items for breadth coverage
  // 4: In-progress learning items not yet due
  // 5: Mastered items due for periodic spaced maintenance
  // 6: Established mastered items not yet due
  const tiers: Array<Array<{ card: T; score: number; r: number }>> = [[], [], [], [], [], [], []];
  for (const card of cards) {
    const cid = resolveCanonicalItemId(card);
    const fc =
      (card.cardId ? fcById.get(card.cardId) : undefined) ||
      (cid ? fcByCanonicalId.get(cid) : undefined) ||
      fcByNormQ.get(normalizeAdaptiveQuestion(card.question));
    const { rec } = findAdaptiveRecord(
      {
        learningItemId: card.learningItemId || fc?.learningItemId,
        sourceMcqDeckId: card.sourceMcqDeckId || card.deckId || fc?.sourceMcqDeckId,
        sourceMcqCardId: card.sourceMcqCardId || card.cardId || fc?.sourceMcqCardId,
        subjectName: options?.subjectName,
        section: card.section,
        question: card.question,
      },
      memoryMap
    );
    const score = computeMasteryScore(rec, fc?.box);
    const stage = rec ? rec.stage : stageFromScore(score);
    const r = computeRetrievability(rec, now);
    const isDue = rec
      ? rec.nextDueAt <= now
      : fc
      ? fc.dueAt <= now && (fc.reps || 0) > 0
      : false;
    const hasMistakeHistory = Boolean(
      (rec && (rec.lapses > 0 || rec.lastResult === 'wrong')) ||
        (fc && (fc.lapses || 0) > 0)
    );
    const isWeak = Boolean(stage < 4 && (score < 60 || hasMistakeHistory));
    const isUnseen = !rec && (!fc || (fc.reps || 0) === 0);

    let tier = 4;
    if (isDue && isWeak) tier = 0;
    else if (isDue && stage < 4) tier = 1;
    else if (hasMistakeHistory && stage < 4) tier = 2;
    else if (isUnseen) tier = 3;
    else if (stage < 4) tier = 4;
    else if (isDue) tier = 5;
    else tier = 6;

    tiers[tier].push({ card, score, r });
  }

  const result: T[] = [];
  for (const tierItems of tiers) {
    if (!tierItems.length) continue;
    // Fisher-Yates shuffle inside each priority group, then interleave across sections cleanly
    const shuffled = cryptoShuffle(tierItems);
    const bySec = new Map<string, T[]>();
    for (const entry of shuffled) {
      const sk = (entry.card.section || 'general').trim().toLowerCase();
      if (!bySec.has(sk)) bySec.set(sk, []);
      bySec.get(sk)!.push(entry.card);
    }
    const queues = cryptoShuffle(Array.from(bySec.values()));
    while (queues.some((q) => q.length > 0)) {
      for (const q of queues) {
        const next = q.shift();
        if (next) result.push(next);
      }
    }
  }
  return result;
}

/**
 * Resolves the starting adaptive stage from persisted adaptive state and synced Leitner box.
 */
export function resolveCurrentStage(
  item: PracticeItemInput,
  memoryMap: Record<string, AdaptiveMemoryRecord>
): AdaptiveStage {
  const { rec } = findAdaptiveRecord(item, memoryMap);
  if (rec) {
    // Allow newer high flashcard box progression to promote a Stage 1 adaptive item if un-lapsed
    if (rec.stage === 1 && rec.lapses === 0 && (item.flashcardBox ?? 0) >= 3) {
      return 2;
    }
    return rec.stage;
  }
  if (item.flashcardBox && item.flashcardBox >= 5) return 4;
  if (item.flashcardBox && item.flashcardBox >= 3) return 2;
  return 1;
}

/**
 * Extracts a clean Fill-in-the-Blank challenge without leaking partial digits or letters.
 * - Single-word or single-number answers blank the entire token as a single space-word underscore ("____").
 * - Multi-word answers show space-separated word underscores (e.g. "____ ____" for 2 words).
 * - Numeric tokens are always blanked as full whole numbers (never "19 _ _").
 */
export function extractKeyPhraseChallenge(
  answerRaw: string,
  options?: { highlightedOnly?: boolean }
): KeyPhraseChallenge {
  const raw = String(answerRaw || '').trim();
  const plainAnswer = stripInlineRichTags(raw).replace(/\s+/g, ' ').trim() || raw;
  const cleanForWords = plainAnswer.replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim() || plainAnswer;

  // Prioritize explicit author-highlighted spans (<mark>/==...== first, then **bold**, then colored text)
  const { spans: explicitMatches, tier: highlightTier } = extractExplicitHighlightSpans(raw);
  if (explicitMatches.length > 0) {
    const pickedExplicit = explicitMatches.slice(0, 8);
    const segments: ClozeSegment[] = [];
    const blanks: string[] = [];
    let cursor = 0;
    let hasVisibleContext = false;

    const pushPlain = (chunk: string) => {
      if (!chunk) return;
      if (chunk.replace(/["'‘“.,;:!?’”)\s]+/g, '').length > 0) {
        hasVisibleContext = true;
      }
      segments.push({ text: chunk, isBlank: false });
    };

    pickedExplicit.forEach((sp, blankIndex) => {
      if (sp.start > cursor) {
        pushPlain(cleanPlainPreservingSpaces(raw.slice(cursor, sp.start)));
      }
      if (sp.leadingPrefix) pushPlain(sp.leadingPrefix);
      segments.push({
        text: formatWordCountUnderscores(sp.core),
        isBlank: true,
        blankIndex,
        expected: sp.core,
      });
      blanks.push(sp.core);
      if (sp.trailingSuffix) pushPlain(sp.trailingSuffix);
      cursor = sp.end;
    });
    if (cursor < raw.length) {
      pushPlain(cleanPlainPreservingSpaces(raw.slice(cursor)));
    }

    if (hasVisibleContext || pickedExplicit.length > 1) {
      return {
        mode: 'phrase-cloze',
        segments,
        blanks,
      };
    }

    const onlyCore = pickedExplicit[0].core;
    const onlyWords = onlyCore.split(/\s+/).filter(Boolean).length;
    // If an entire long sentence was wrapped in **bold**, fall through so Stage 2 stays a cue instead of full recall.
    if (!(highlightTier === 'bold' && onlyWords >= 6)) {
      const scaffold = formatWordCountUnderscores(onlyCore);
      return {
        mode: 'word-scaffold',
        segments: [{ text: scaffold, isBlank: true, blankIndex: 0, expected: onlyCore }],
        blanks: [onlyCore],
        scaffoldDisplay: scaffold,
        wordCount: Math.max(1, onlyWords),
        isNumeric: containsNumericToken(onlyCore),
      };
    }
    if (options?.highlightedOnly) {
      return { mode: 'phrase-cloze', segments: [], blanks: [] };
    }
  } else if (options?.highlightedOnly) {
    return { mode: 'phrase-cloze', segments: [], blanks: [] };
  }

  // Single-word / single-number answer: require full recall without digit or letter leaks
  const plainWordList = cleanForWords.split(/\s+/).filter(Boolean);
  if (plainWordList.length <= 1) {
    const core = cleanForWords.replace(/^["'‘“(]+|[.,;:!?"'’”)]+$/g, '') || plainAnswer;
    const scaffold = formatWordCountUnderscores(core);
    return {
      mode: 'word-scaffold',
      segments: [{ text: scaffold, isBlank: true, blankIndex: 0, expected: core }],
      blanks: [core],
      scaffoldDisplay: scaffold,
      wordCount: Math.max(1, core.split(/\s+/).filter(Boolean).length),
      isNumeric: containsNumericToken(core),
    };
  }

  // Tokenize normalized plainAnswer (zero stray markdown markers!) strictly on whitespace so whole numbers stay intact
  const tokens = plainAnswer.split(/(\s+)/);
  const wordTokens: Array<{ tokenIdx: number; raw: string; core: string; score: number }> = [];
  let realWordCount = 0;

  tokens.forEach((tok, idx) => {
    if (!tok.trim()) return;
    realWordCount += 1;
    const core = tok.replace(/^["'‘“(]+|[.,;:!?"'’”)]+$/g, '');
    if (!core || core.length < 1) return;
    const hasDigit = /\d/.test(core);
    if (!hasDigit && core.length < 2) return;
    const lw = core.toLowerCase();
    let score = 0;
    if (hasDigit) {
      score = 15; // Numbers, years, quantities must always be tested intact
    } else if (/^[A-ZÀ-Ý][a-zà-ÿ0-9-]+$/.test(core) && realWordCount > 1) {
      score = 8;
    } else if (/^[A-Z0-9]{2,}$/.test(core)) {
      score = 9;
    } else if (!COMMON_FILLER.has(lw)) {
      score = 3 + Math.min(7, core.length * 0.75);
    }
    if (score > 0) {
      wordTokens.push({ tokenIdx: idx, raw: tok, core, score });
    }
  });

  // Short multi-word answers (2..3 words): blank the highest-scoring token (number/term) while keeping rest as cue
  if (realWordCount <= 3) {
    const best =
      wordTokens.slice().sort((a, b) => b.score - a.score || b.core.length - a.core.length)[0] ||
      wordTokens[wordTokens.length - 1];

    if (!best) {
      const scaffold = formatWordCountUnderscores(plainAnswer);
      return {
        mode: 'word-scaffold',
        segments: [{ text: scaffold, isBlank: true, blankIndex: 0, expected: plainAnswer }],
        blanks: [plainAnswer],
        scaffoldDisplay: scaffold,
        wordCount: plainAnswer.split(/\s+/).filter(Boolean).length,
        isNumeric: containsNumericToken(plainAnswer),
      };
    }

    const segments: ClozeSegment[] = [];
    tokens.forEach((tok, idx) => {
      if (idx === best.tokenIdx) {
        const leadingPunct = tok.match(/^["'‘“(]+/)?.[0] || '';
        const trailingPunct = tok.match(/[.,;:!?"'’”)]+$/)?.[0] || '';
        if (leadingPunct) segments.push({ text: leadingPunct, isBlank: false });
        segments.push({
          text: formatWordCountUnderscores(best.core),
          isBlank: true,
          blankIndex: 0,
          expected: best.core,
        });
        if (trailingPunct) segments.push({ text: trailingPunct, isBlank: false });
      } else {
        segments.push({ text: tok, isBlank: false });
      }
    });

    return {
      mode: 'phrase-cloze',
      segments,
      blanks: [best.core],
    };
  }

  // Longer sentences (>= 4 words): group adjacent high-signal tokens into 1..2 word key phrases
  const candidateSpans: Array<{ startIdx: number; endIdx: number; phrase: string; score: number }> = [];
  for (let i = 0; i < wordTokens.length; i++) {
    const cur = wordTokens[i];
    const next = wordTokens[i + 1];
    if (next && next.tokenIdx === cur.tokenIdx + 2 && cur.score >= 3 && next.score >= 3) {
      const combinedScore = cur.score + next.score + 3;
      const phrase = `${cur.core} ${next.core}`;
      candidateSpans.push({
        startIdx: cur.tokenIdx,
        endIdx: next.tokenIdx,
        phrase,
        score: combinedScore,
      });
    }
    candidateSpans.push({
      startIdx: cur.tokenIdx,
      endIdx: cur.tokenIdx,
      phrase: cur.core,
      score: cur.score,
    });
  }

  candidateSpans.sort((a, b) => b.score - a.score || a.startIdx - b.startIdx);

  const chosenSpans: Array<{ startIdx: number; endIdx: number; phrase: string }> = [];
  const maxBlanks = realWordCount >= 11 ? 2 : 1;

  for (const cand of candidateSpans) {
    if (chosenSpans.length >= maxBlanks) break;
    const overlaps = chosenSpans.some(
      (s) => !(cand.endIdx + 3 < s.startIdx || cand.startIdx > s.endIdx + 3)
    );
    if (!overlaps) {
      chosenSpans.push(cand);
    }
  }

  chosenSpans.sort((a, b) => a.startIdx - b.startIdx);

  if (chosenSpans.length === 0) {
    const scaffold = formatWordCountUnderscores(plainAnswer);
    return {
      mode: 'word-scaffold',
      segments: [{ text: scaffold, isBlank: true, blankIndex: 0, expected: plainAnswer }],
      blanks: [plainAnswer],
      scaffoldDisplay: scaffold,
      wordCount: plainAnswer.split(/\s+/).filter(Boolean).length,
      isNumeric: containsNumericToken(plainAnswer),
    };
  }

  const segments: ClozeSegment[] = [];
  const blanks: string[] = [];
  let cursor = 0;

  chosenSpans.forEach((span, blankIndex) => {
    while (cursor < span.startIdx) {
      segments.push({ text: tokens[cursor], isBlank: false });
      cursor++;
    }
    const firstTok = tokens[span.startIdx];
    const lastTok = tokens[span.endIdx];
    const leadingPunct = firstTok.match(/^["'‘“(]+/)?.[0] || '';
    const trailingPunct = lastTok.match(/[.,;:!?"'’”)]+$/)?.[0] || '';

    if (leadingPunct) segments.push({ text: leadingPunct, isBlank: false });
    segments.push({
      text: formatWordCountUnderscores(span.phrase),
      isBlank: true,
      blankIndex,
      expected: span.phrase,
    });
    blanks.push(span.phrase);
    if (trailingPunct) segments.push({ text: trailingPunct, isBlank: false });
    cursor = span.endIdx + 1;
  });

  while (cursor < tokens.length) {
    segments.push({ text: tokens[cursor], isBlank: false });
    cursor++;
  }

  return {
    mode: 'phrase-cloze',
    segments,
    blanks,
  };
}

/**
 * Grades a Stage 2 Key-Phrase Completion response across all blanks.
 * Handles exact matches, stems, plural/tense tolerance, UK/US spelling, and single-char typos.
 */
export function gradeKeyPhraseAttempt(inputs: string[], challenge: KeyPhraseChallenge): boolean {
  if (!challenge.blanks.length) return false;
  return challenge.blanks.every((expected, idx) => {
    const userVal = String(inputs[idx] || '').trim();
    if (!userVal) return false;
    if (smartSemanticFallbackCheck(userVal, expected)) return true;
    const expWords = expected.trim().split(/\s+/);
    const usrWords = userVal.trim().split(/\s+/);
    if (
      expWords.length === usrWords.length &&
      expWords.every((ew, wi) => stemToken(ew) === stemToken(usrWords[wi]))
    ) {
      return true;
    }
    return false;
  });
}

/**
 * Grades a Stage 3 Free-Recall Typed Answer locally in 0ms.
 */
export function gradeFreeRecallLocal(studentAnswer: string, officialAnswer: string): boolean {
  const s = String(studentAnswer || '').trim();
  const o = String(officialAnswer || '').trim();
  if (!s || !o) return false;
  return smartSemanticFallbackCheck(s, o);
}

/**
 * Builds an interleaved adaptive study wave (default up to 8 items per focused wave)
 * prioritizing due / low-stability / unseen cards first while weaving mastered review checks.
 */
export function buildAdaptiveWaveQueue(
  allItems: PracticeItemInput[],
  options: {
    mode: 'adaptive' | 'due-only' | 'cram';
    waveSize?: number;
    memoryMap?: Record<string, AdaptiveMemoryRecord>;
  }
): {
  waveQueue: AdaptiveQueueItem[];
  remainingItemCount: number;
  summary: { stage1: number; stage2: number; stage3: number; mastered: number; dueNow: number };
} {
  const now = Date.now();
  const memoryMap = options.memoryMap || loadAdaptiveMemoryMap();
  const waveSize = options.waveSize ?? 12;

  let stage1 = 0;
  let stage2 = 0;
  let stage3 = 0;
  let mastered = 0;
  let dueNow = 0;

  const scored = allItems.map((item) => {
    const { key, rec } = findAdaptiveRecord(item, memoryMap);
    const stage = resolveCurrentStage(item, memoryMap);
    const isDue = rec
      ? rec.nextDueAt <= now
      : typeof item.flashcardDueAt === 'number'
      ? item.flashcardDueAt <= now
      : stage < 4;
    if (stage === 1) stage1 += 1;
    else if (stage === 2) stage2 += 1;
    else if (stage === 3) stage3 += 1;
    else mastered += 1;
    if (isDue || stage < 4) dueNow += 1;

    // Priority: lowest retrievability & unmastered items come first
    const r = computeRetrievability(rec, now);
    const urgency =
      (stage < 4 ? 10 : 0) +
      (isDue ? 5 : 0) +
      (1 - r) * 4 +
      (rec?.lapses || 0) * 1.5;

    return { item, key, rec, stage, isDue, urgency };
  });

  let candidates = scored;
  if (options.mode === 'adaptive') {
    candidates = scored.filter((s) => s.stage < 4);
  } else if (options.mode === 'due-only') {
    candidates = scored.filter((s) => s.stage < 4 || s.isDue);
  }

  // Sort by urgency descending, with slight random tie-breaking, then take up to waveSize (never padding)
  const ordered = cryptoShuffle(candidates).sort((a, b) => b.urgency - a.urgency);
  const picked =
    options.mode === 'cram' && ordered.length <= 15
      ? ordered
      : ordered.slice(0, Math.min(waveSize, ordered.length));
  const remainingItemCount = Math.max(0, ordered.length - picked.length);

  // Interleave selected cards across sections (round-robin) to eliminate topic clustering
  const bucketsBySec = new Map<string, typeof picked>();
  for (const entry of cryptoShuffle(picked)) {
    const secKey = (entry.item.section || 'General').trim().toLowerCase();
    if (!bucketsBySec.has(secKey)) bucketsBySec.set(secKey, []);
    bucketsBySec.get(secKey)!.push(entry);
  }
  const interleaved: typeof picked = [];
  const bucketQueues = cryptoShuffle(Array.from(bucketsBySec.values()));
  while (bucketQueues.some((b) => b.length > 0)) {
    for (const bucket of bucketQueues) {
      const nextItem = bucket.shift();
      if (nextItem) interleaved.push(nextItem);
    }
  }

  // Build MCQ choices against full deck pool with similarity-matched distractors (authored options stay exact)
  const choicePool = allItems.map((i) => ({
    question: i.question,
    answer: i.answer,
    section: i.section,
    options: i.options,
  }));
  const indexById = new Map<string, number>();
  allItems.forEach((it, idx) => indexById.set(it.id, idx));

  const queueItems: AdaptiveQueueItem[] = interleaved.map((entry) => {
    const poolIdx = indexById.get(entry.item.id) ?? 0;
    const rawChoices = buildMcqChoices(choicePool, poolIdx);

    // Practice uses a 2-step flow (MCQ -> Fill in the Blank), never Stage 3 free-recall typing.
    // Better-known flashcards are progressively more likely to present as Stage 2 Fill-in-the-Blank.
    let sessionStage: AdaptiveStage = entry.stage >= 2 ? 2 : 1;

    const blankProb = computeFlashcardBlankProbability(entry.item);
    if (sessionStage === 1 && blankProb > 0 && (!entry.rec || entry.rec.lapses === 0)) {
      if (cryptoRandomInt(100) < Math.round(blankProb * 100)) {
        sessionStage = 2;
      }
    }

    return {
      item: entry.item,
      key: entry.key,
      sessionStage,
      mcqChoices: rawChoices,
      keyPhraseChallenge: extractKeyPhraseChallenge(entry.item.answer),
      attemptsInSession: 0,
      missedInSession: false,
    };
  });

  return {
    waveQueue: queueItems,
    remainingItemCount,
    summary: { stage1, stage2, stage3, mastered, dueNow },
  };
}

/**
 * Inserts a re-queued card back into the queue with scientifically spaced micro-interleaving
 * (2..6 positions ahead depending on lapse vs verification—never back-to-back).
 */
export function reinsertWithMicroSpacing<T extends AdaptiveQueueItem>(
  restQueue: T[],
  updatedCard: T,
  wasWrong: boolean
): T[] {
  // Never create duplicate entries for the same concept key inside the active queue.
  const dedupedRest = restQueue.filter((entry) => entry.key !== updatedCard.key);
  if (dedupedRest.length === 0) return [updatedCard];
  const targetOffset = wasWrong
    ? Math.min(3, Math.max(1, dedupedRest.length >= 4 ? 3 : 2))
    : Math.min(5, Math.max(2, dedupedRest.length >= 6 ? 5 : 4));
  const insertIdx = Math.min(dedupedRest.length, Math.max(1, targetOffset));
  const next = [...dedupedRest];
  next.splice(insertIdx, 0, updatedCard);
  return next;
}
