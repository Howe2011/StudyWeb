import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Brain,
  Check,
  CheckCircle2,
  Eye,
  Gamepad2,
  Layers,
  Lightbulb,
  RotateCcw,
  Shuffle,
  SkipForward,
  Sparkles,
  Swords,
  XCircle,
} from 'lucide-react';
import {
  ADAPTIVE_STAGE_META,
  ADAPTIVE_UPDATED_EVENT,
  AdaptiveMemoryRecord,
  AdaptiveStage,
  computeMasteryScore,
  containsNumericToken,
  formatWordCountUnderscores,
  getAdaptiveAccountScope,
  gradeKeyPhraseAttempt,
  loadAdaptiveMemoryMap,
  PracticeItemInput,
  reinsertWithMicroSpacing,
  resetAdaptiveDeckProgress,
  resolveCurrentStage,
  saveAdaptiveMemoryMap,
  updateAdaptiveRecord,
} from '../lib/adaptivePractice';
import { deriveFlashcardSrsRating, PracticeOutcomeFormat } from '../domain/learning';
import { stripInlineRichTags, renderRichInline } from '../lib/inlineRichText';
import { MONSTER_ARCHETYPES } from '../lib/monsterAssets';
import { isMcqSelectionCorrect, shuffleMcqChoices } from '../lib/quizMcq';
import {
  ACTIVITY_FORMAT_LABEL,
  buildVariedStudySession,
  describeNextQueueStep,
  pickRecoveryFormatForEntry,
  SESSION_STYLE_META,
  shouldKeepEntryInSessionQueue,
  StudyActivityFormat,
  StudySessionEntry,
  StudySessionStyle,
} from '../lib/studySessionBuilder';
import { formatStudyDurationShort, useActiveStudyTracker } from '../lib/useActiveStudyTracker';

const ACTIVE_SESSION_STORAGE_PREFIX = 'studydeck_active_practice_session_v2_';
const LEGACY_ACTIVE_SESSION_STORAGE_KEY = 'studydeck_active_practice_session_v1';

function getActiveSessionStorageKey(): string {
  return `${ACTIVE_SESSION_STORAGE_PREFIX}${getAdaptiveAccountScope()}`;
}

interface SavedPracticeSessionSnapshot {
  sig: string;
  accountScope?: string;
  style: StudySessionStyle;
  filterMode: 'adaptive' | 'cram';
  queue: StudySessionEntry[];
  waveTotalItems: number;
  completedStepCount: number;
  graduatedKeys: string[];
  leveledUpKeys: string[];
  remainingAfterWave: number;
  completedFormats: Record<StudyActivityFormat, number>;
  totalAttempts: number;
  correctAttempts: number;
  skippedCount: number;
  latenciesMs: number[];
  lapsedIds: string[];
  seenKeys: string[];
  missedKeysAfterFeedback: string[];
  savedAt: number;
}

function loadSavedPracticeSnapshot(): SavedPracticeSessionSnapshot | null {
  if (typeof window === 'undefined') return null;
  try {
    const scopeNow = getAdaptiveAccountScope();
    const raw = window.localStorage.getItem(getActiveSessionStorageKey());
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SavedPracticeSessionSnapshot;
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.queue)) return null;
    if (parsed.accountScope && parsed.accountScope !== scopeNow) return null;
    // Expire snapshots older than 12 hours so stale sessions naturally start fresh
    if (typeof parsed.savedAt === 'number' && Date.now() - parsed.savedAt > 12 * 60 * 60 * 1000) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function savePracticeSnapshot(snapshot: SavedPracticeSessionSnapshot | null): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(LEGACY_ACTIVE_SESSION_STORAGE_KEY);
    if (!snapshot || snapshot.queue.length === 0) {
      window.localStorage.removeItem(getActiveSessionStorageKey());
    } else {
      window.localStorage.setItem(getActiveSessionStorageKey(), JSON.stringify(snapshot));
    }
  } catch {
    // ignore storage quota failures
  }
}

interface ProgressivePracticePlayerProps {
  title: string;
  items: PracticeItemInput[];
  isActive?: boolean;
  subjectId?: string;
  initialStyle?: StudySessionStyle;
  initialItemId?: string;
  onStyleChange?: (style: StudySessionStyle) => void;
  onRecordStudyMinute?: (
    sessionId: string,
    minutes: number,
    meta: { subjectId?: string; note?: string }
  ) => void;
  onClose: () => void;
  onOpenFlashcards?: (itemsToStudy: PracticeItemInput[]) => void;
  onOpenLiveArena?: () => void;
  onOpenMonsterBrawl?: () => void;
  onSyncItemMastery?: (
    item: PracticeItemInput,
    result: {
      passed: boolean;
      mastered: boolean;
      stageAfter: AdaptiveStage;
      flashcardRating?: 1 | 2 | 3 | 4;
      format?: PracticeOutcomeFormat;
    }
  ) => void;
}

type StudyFilterMode = 'adaptive' | 'cram';

interface AnswerFeedbackState {
  correct: boolean;
  usedHint: boolean;
  selectedChoice?: string;
  typedTexts?: string[];
  headline: string;
  detail: string;
  canOverride?: boolean;
  wasOverrideApplied?: boolean;
  nextAction: 'promote' | 'hold' | 'demote' | 'graduate';
  answeredFormat: StudyActivityFormat;
  upNextLabel: string;
  isFinalCardDone: boolean;
}

function getEffectiveInputMode(
  entry: StudySessionEntry | null
): 'flashcard' | 'mcq' | 'blank' {
  if (!entry) return 'mcq';
  if (entry.format === 'monster') {
    return entry.monsterAttackFormat === 'blank' ? 'blank' : 'mcq';
  }
  return entry.format === 'flashcard' || entry.format === 'blank' ? entry.format : 'mcq';
}

function buildFlashcardHint(answerRaw: string, hintLevel: number): string {
  const plain = stripInlineRichTags(answerRaw).replace(/\s+/g, ' ').trim();
  if (!plain) return '';
  const words = plain.split(/\s+/).filter(Boolean);
  if (words.length > 1 && hintLevel === 1) {
    return `${words.length} words (${words.map((w) => formatWordCountUnderscores(w)).join(' ')})`;
  }
  return words
    .map((w) => {
      if (containsNumericToken(w)) return '____';
      const reveal = Math.min(w.length, hintLevel === 1 ? 1 : hintLevel);
      return `${w.slice(0, reveal)}${w.length > reveal ? '…' : ''}`;
    })
    .join(' ');
}

function renderFormatIcon(format: StudyActivityFormat) {
  if (format === 'flashcard') return <Layers className="h-4 w-4 shrink-0" aria-hidden="true" />;
  if (format === 'monster') return <Swords className="h-4 w-4 shrink-0" aria-hidden="true" />;
  return <Brain className="h-4 w-4 shrink-0" aria-hidden="true" />;
}

export function ProgressivePracticePlayer({
  title,
  items,
  isActive = true,
  subjectId,
  initialStyle = 'varied',
  initialItemId,
  onStyleChange,
  onRecordStudyMinute,
  onClose,
  onOpenFlashcards,
  onOpenLiveArena,
  onOpenMonsterBrawl,
  onSyncItemMastery,
}: ProgressivePracticePlayerProps) {
  const [sessionStyle, setSessionStyle] = useState<StudySessionStyle>(initialStyle);
  const [filterMode, setFilterMode] = useState<StudyFilterMode>('adaptive');
  const [memoryMap, setMemoryMap] = useState<Record<string, AdaptiveMemoryRecord>>(() =>
    loadAdaptiveMemoryMap()
  );
  const [queue, setQueue] = useState<StudySessionEntry[]>([]);
  const [waveTotalItems, setWaveTotalItems] = useState<number>(0);
  const [completedStepCount, setCompletedStepCount] = useState<number>(0);
  const [graduatedKeys, setGraduatedKeys] = useState<Set<string>>(new Set());
  const [leveledUpKeys, setLeveledUpKeys] = useState<Set<string>>(new Set());
  const [remainingAfterWave, setRemainingAfterWave] = useState<number>(0);
  const [waveComplete, setWaveComplete] = useState<boolean>(false);
  const [completedFormats, setCompletedFormats] = useState<Record<StudyActivityFormat, number>>({
    flashcard: 0,
    mcq: 0,
    blank: 0,
    monster: 0,
  });

  // Wave telemetry
  const [totalAttempts, setTotalAttempts] = useState<number>(0);
  const [correctAttempts, setCorrectAttempts] = useState<number>(0);
  const [skippedCount, setSkippedCount] = useState<number>(0);
  const [latenciesMs, setLatenciesMs] = useState<number[]>([]);
  const [lapsedItemsMap, setLapsedItemsMap] = useState<Map<string, PracticeItemInput>>(new Map());

  // Active interaction state
  const [mcqPicked, setMcqPicked] = useState<string | null>(null);
  const [phraseInputs, setPhraseInputs] = useState<string[]>([]);
  const [flashcardFlipped, setFlashcardFlipped] = useState<boolean>(false);
  const [hintRevealedCount, setHintRevealedCount] = useState<number>(0);
  const [feedback, setFeedback] = useState<AnswerFeedbackState | null>(null);
  const [confirmReset, setConfirmReset] = useState<boolean>(false);
  const [monsterSecondsLeft, setMonsterSecondsLeft] = useState<number>(0);
  const [formatTransitionNote, setFormatTransitionNote] = useState<string | null>(null);
  const [cardRenderNonce, setCardRenderNonce] = useState<number>(0);
  const [stageAnim, setStageAnim] = useState<
    'idle' | 'enter-fwd' | 'enter-activity' | 'exit-fwd' | 'exit-activity'
  >('enter-activity');

  const cardStartTimeRef = useRef<number>(Date.now());
  const phraseInputRefs = useRef<Array<HTMLInputElement | null>>([]);
  const prevDeckSigRef = useRef<string>('');
  const prevFormatRef = useRef<StudyActivityFormat | null>(null);
  const transitionTimerRef = useRef<number | null>(null);
  const isTransitioningRef = useRef<boolean>(false);
  const submittingRef = useRef<boolean>(false);
  const seenKeysInSessionRef = useRef<Set<string>>(new Set());
  const missedKeysAfterFeedbackRef = useRef<Set<string>>(new Set());
  const [accountScope, setAccountScope] = useState<string>(() => getAdaptiveAccountScope());

  useEffect(() => {
    return () => {
      if (transitionTimerRef.current !== null) {
        window.clearTimeout(transitionTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const onAdaptiveUpdated = () => {
      const nextScope = getAdaptiveAccountScope();
      setMemoryMap(loadAdaptiveMemoryMap());
      setAccountScope((prev) => (prev === nextScope ? prev : nextScope));
    };
    window.addEventListener(ADAPTIVE_UPDATED_EVENT, onAdaptiveUpdated);
    return () => window.removeEventListener(ADAPTIVE_UPDATED_EVENT, onAdaptiveUpdated);
  }, []);

  const [missingItemNotice, setMissingItemNotice] = useState<string | null>(null);

  const deckSignature = useMemo(() => {
    const idSummary = items.map((i) => i.id).sort().join(',');
    return `${accountScope}::${subjectId || items[0]?.subjectId || 'subj'}::${title}::${initialItemId || ''}::${idSummary}`;
  }, [accountScope, title, subjectId, initialItemId, items]);

  const startNewWave = useCallback(
    (
      styleOverride?: StudySessionStyle,
      modeOverride?: StudyFilterMode,
      customItems?: PracticeItemInput[]
    ) => {
      const sourceItems = customItems || items;
      const resolvedStyle = styleOverride || sessionStyle;
      const resolvedMode = modeOverride || filterMode;
      const latestMap = loadAdaptiveMemoryMap();
      setMemoryMap(latestMap);
      savePracticeSnapshot(null);

      const plan = buildVariedStudySession(sourceItems, {
        style: resolvedStyle,
        filterMode: resolvedMode,
        waveSize: resolvedStyle === 'deep' ? 10 : 12,
        memoryMap: latestMap,
      });

      const needle = (initialItemId || '').trim();
      let finalQueue = plan.queue;
      if (needle) {
        const matchesItem = (it: PracticeItemInput) =>
          it.id === needle ||
          it.flashcardId === needle ||
          it.learningItemId === needle ||
          it.sourceMcqCardId === needle ||
          `item::${it.learningItemId || ''}` === needle;
        const targetItem = sourceItems.find(matchesItem);
        if (!targetItem) {
          setMissingItemNotice(
            `The linked item ("${needle}") could not be found in this deck. It may have been deleted or moved.`
          );
          finalQueue = [];
        } else {
          setMissingItemNotice(null);
          const qIdx = plan.queue.findIndex((entry) => matchesItem(entry.item));
          if (qIdx > 0) {
            finalQueue = [
              plan.queue[qIdx],
              ...plan.queue.slice(0, qIdx),
              ...plan.queue.slice(qIdx + 1),
            ];
          } else if (qIdx === -1) {
            // Item was outside adaptive wave (e.g. already mastered); build a single-item plan containing it first
            const cramPlan = buildVariedStudySession([targetItem], {
              style: resolvedStyle,
              filterMode: 'cram',
              waveSize: 1,
              memoryMap: latestMap,
            });
            finalQueue = [...cramPlan.queue, ...plan.queue];
          }
        }
      } else {
        setMissingItemNotice(null);
      }

      if (transitionTimerRef.current !== null) {
        window.clearTimeout(transitionTimerRef.current);
        transitionTimerRef.current = null;
      }
      isTransitioningRef.current = false;
      submittingRef.current = false;
      prevFormatRef.current = null;
      seenKeysInSessionRef.current = new Set();
      missedKeysAfterFeedbackRef.current = new Set();

      setQueue(finalQueue);
      setWaveTotalItems(finalQueue.length);
      setCompletedStepCount(0);
      setGraduatedKeys(new Set());
      setLeveledUpKeys(new Set());
      setRemainingAfterWave(plan.remainingItemCount);
      setWaveComplete(finalQueue.length === 0);
      setCompletedFormats({
        flashcard: 0,
        mcq: 0,
        blank: 0,
        monster: 0,
      });
      setTotalAttempts(0);
      setCorrectAttempts(0);
      setSkippedCount(0);
      setLatenciesMs([]);
      setLapsedItemsMap(new Map());
      setMcqPicked(null);
      setPhraseInputs([]);
      setFlashcardFlipped(false);
      setHintRevealedCount(0);
      setFeedback(null);
      setFormatTransitionNote(null);
      setStageAnim('enter-activity');
      setCardRenderNonce((n) => n + 1);
      cardStartTimeRef.current = Date.now();
    },
    [items, sessionStyle, filterMode, initialItemId]
  );

  // Sync external initialStyle if changed before/between sessions
  useEffect(() => {
    setSessionStyle(initialStyle);
  }, [initialStyle]);

  // Initialize wave when deck items change — restore in-progress snapshot if same deck/session (never reshuffle mid-session),
  // otherwise generate a fresh Fisher-Yates prioritized wave.
  useEffect(() => {
    if (deckSignature !== prevDeckSigRef.current) {
      prevDeckSigRef.current = deckSignature;
      const saved = loadSavedPracticeSnapshot();
      const itemById = new Map(items.map((it) => [it.id, it]));
      if (
        saved &&
        saved.sig === deckSignature &&
        saved.queue.length > 0 &&
        saved.queue.some((q) => itemById.has(q.item.id))
      ) {
        const restoredQueue: StudySessionEntry[] = [];
        for (const q of saved.queue) {
          const freshItem = itemById.get(q.item.id);
          if (!freshItem) continue;
          // Normalize legacy saved entries safely
          const safeFormat: StudyActivityFormat =
            (q.format as string) === 'typed' ? 'blank' : q.format;
          const safeAttack =
            (q.monsterAttackFormat as string) === 'typed' ? 'mcq' : q.monsterAttackFormat;
          restoredQueue.push({
            ...q,
            item: freshItem,
            format: safeFormat,
            ...(safeAttack ? { monsterAttackFormat: safeAttack } : {}),
            supportedFormats: q.supportedFormats.filter(
              (f): f is StudyActivityFormat => (f as string) !== 'typed'
            ),
          });
        }
        if (restoredQueue.length > 0) {
          const lapsed = new Map<string, PracticeItemInput>();
          for (const id of saved.lapsedIds || []) {
            const it = itemById.get(id);
            if (it) lapsed.set(id, it);
          }
          seenKeysInSessionRef.current = new Set(saved.seenKeys || []);
          missedKeysAfterFeedbackRef.current = new Set(saved.missedKeysAfterFeedback || []);
          setSessionStyle(saved.style);
          setFilterMode(saved.filterMode);
          setMemoryMap(loadAdaptiveMemoryMap());
          setQueue(restoredQueue);
          setWaveTotalItems(saved.waveTotalItems || restoredQueue.length);
          setCompletedStepCount(saved.completedStepCount || 0);
          setGraduatedKeys(new Set(saved.graduatedKeys || []));
          setLeveledUpKeys(new Set(saved.leveledUpKeys || []));
          setRemainingAfterWave(saved.remainingAfterWave || 0);
          setWaveComplete(false);
          setCompletedFormats({
            flashcard: saved.completedFormats?.flashcard || 0,
            mcq: saved.completedFormats?.mcq || 0,
            blank: saved.completedFormats?.blank || 0,
            monster: saved.completedFormats?.monster || 0,
          });
          setTotalAttempts(saved.totalAttempts || 0);
          setCorrectAttempts(saved.correctAttempts || 0);
          setSkippedCount(saved.skippedCount || 0);
          setLatenciesMs(saved.latenciesMs || []);
          setLapsedItemsMap(lapsed);
          setStageAnim('enter-activity');
          setCardRenderNonce((n) => n + 1);
          return;
        }
      }
      startNewWave(initialStyle, filterMode, items);
    }
  }, [deckSignature, items, initialStyle, filterMode, startNewWave]);

  // Persist active wave state so reloads or tab switches never reset or reshuffle mid-session
  useEffect(() => {
    if (!deckSignature || prevDeckSigRef.current !== deckSignature) return;
    if (waveComplete || queue.length === 0) {
      savePracticeSnapshot(null);
      return;
    }
    savePracticeSnapshot({
      sig: deckSignature,
      accountScope: getAdaptiveAccountScope(),
      style: sessionStyle,
      filterMode,
      queue,
      waveTotalItems,
      completedStepCount,
      graduatedKeys: Array.from(graduatedKeys),
      leveledUpKeys: Array.from(leveledUpKeys),
      remainingAfterWave,
      completedFormats,
      totalAttempts,
      correctAttempts,
      skippedCount,
      latenciesMs,
      lapsedIds: Array.from(lapsedItemsMap.values()).map((it) => it.id),
      seenKeys: Array.from(seenKeysInSessionRef.current),
      missedKeysAfterFeedback: Array.from(missedKeysAfterFeedbackRef.current),
      savedAt: Date.now(),
    });
  }, [
    deckSignature,
    sessionStyle,
    filterMode,
    queue,
    waveTotalItems,
    completedStepCount,
    graduatedKeys,
    leveledUpKeys,
    remainingAfterWave,
    completedFormats,
    totalAttempts,
    correctAttempts,
    skippedCount,
    latenciesMs,
    lapsedItemsMap,
    waveComplete,
  ]);

  const currentEntry = queue[0] || null;
  const activeInputMode = getEffectiveInputMode(currentEntry);

  const commitStudyMinute = useCallback(
    (sid: string, mins: number, meta: { subjectId?: string; note?: string }) => {
      onRecordStudyMinute?.(sid, mins, meta);
    },
    [onRecordStudyMinute]
  );

  const studyTracker = useActiveStudyTracker({
    enabled: Boolean(isActive && !waveComplete && currentEntry),
    sessionKey: `practice_${sessionStyle}_${title}_${subjectId || items[0]?.subjectId || ''}`,
    subjectId: currentEntry?.item.subjectId || subjectId || items[0]?.subjectId,
    note: `${SESSION_STYLE_META[sessionStyle].label} Practice · ${title}`,
    onCommitMinutes: commitStudyMinute,
  });

  // Reset per-card inputs, focus, and smooth transition note whenever top card changes
  useEffect(() => {
    if (!currentEntry) return;
    submittingRef.current = false;
    cardStartTimeRef.current = Date.now();
    setMcqPicked(null);
    setFlashcardFlipped(false);
    setHintRevealedCount(0);
    setFeedback(null);

    if (prevFormatRef.current && prevFormatRef.current !== currentEntry.format) {
      setFormatTransitionNote(`Switched to ${ACTIVITY_FORMAT_LABEL[currentEntry.format]}`);
    } else {
      setFormatTransitionNote(null);
    }
    prevFormatRef.current = currentEntry.format;

    const blankCount = Math.max(1, currentEntry.keyPhraseChallenge.blanks.length);
    setPhraseInputs(Array(blankCount).fill(''));

    const monsterTimeLimit =
      currentEntry.format === 'monster'
        ? sessionStyle === 'challenge'
          ? 16
          : 22
        : 0;
    setMonsterSecondsLeft(monsterTimeLimit);

    const timer = window.setTimeout(() => {
      const modeNow = getEffectiveInputMode(currentEntry);
      if (modeNow === 'blank') {
        phraseInputRefs.current[0]?.focus();
      }
    }, 40);
    return () => window.clearTimeout(timer);
  }, [
    currentEntry?.key,
    currentEntry?.format,
    currentEntry?.sessionStage,
    currentEntry?.attemptsInSession,
    currentEntry?.isFollowUpVerification,
    sessionStyle,
  ]);

  // Calm countdown timer only during active Monster Challenge encounter
  useEffect(() => {
    if (
      !currentEntry ||
      currentEntry.format !== 'monster' ||
      feedback ||
      waveComplete ||
      monsterSecondsLeft <= 0
    ) {
      return;
    }
    const timer = window.setInterval(() => {
      setMonsterSecondsLeft((s) => Math.max(0, s - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [currentEntry, feedback, waveComplete, monsterSecondsLeft]);

  // Overall deck stage breakdown synced cleanly with adaptive memoryMap
  const deckStats = useMemo(() => {
    let s1 = 0;
    let s2 = 0;
    let s4 = 0;
    for (const it of items) {
      const st = resolveCurrentStage(it, memoryMap);
      if (st === 1) s1 += 1;
      else if (st < 4) s2 += 1;
      else s4 += 1;
    }
    const total = Math.max(1, items.length);
    const weightedScore = s2 * 0.5 + s4 * 1.0;
    const masteryPct = Math.round((weightedScore / total) * 100);
    return { s1, s2, s4, masteryPct };
  }, [items, memoryMap]);
  const unmasteredCount = deckStats.s1 + deckStats.s2;
  const allMastered = items.length > 0 && unmasteredCount === 0;

  const recordOutcomeAndShowFeedback = useCallback(
    (params: {
      correct: boolean;
      usedHint: boolean;
      selectedChoice?: string;
      typedTexts?: string[];
      canOverride?: boolean;
      flashcardRating?: 1 | 2 | 3 | 4;
    }) => {
      if (!currentEntry || submittingRef.current) return;
      submittingRef.current = true;
      const elapsed = Math.max(300, Date.now() - cardStartTimeRef.current);
      setTotalAttempts((n) => n + 1);
      if (params.correct) setCorrectAttempts((n) => n + 1);
      setLatenciesMs((prev) => [...prev, elapsed]);

      const alreadySeenInSession =
        seenKeysInSessionRef.current.has(currentEntry.key) ||
        currentEntry.attemptsInSession > 0 ||
        Boolean(currentEntry.isFollowUpVerification);
      const afterFeedback =
        missedKeysAfterFeedbackRef.current.has(currentEntry.key) ||
        currentEntry.missedInSession;

      seenKeysInSessionRef.current.add(currentEntry.key);
      if (!params.correct) {
        missedKeysAfterFeedbackRef.current.add(currentEntry.key);
        setLapsedItemsMap((prev) => {
          const next = new Map(prev);
          next.set(currentEntry.key, currentEntry.item);
          return next;
        });
      }

      const stageTested: AdaptiveStage = activeInputMode === 'blank' ? 2 : 1;

      const prevRec = memoryMap[currentEntry.key];
      const attemptId = `${currentEntry.key}:a${currentEntry.attemptsInSession}:${cardStartTimeRef.current}`;
      const outcomeFormatPre: PracticeOutcomeFormat =
        currentEntry.format === 'monster'
          ? currentEntry.monsterAttackFormat === 'blank'
            ? 'blank'
            : 'mcq'
          : currentEntry.format;
      let nextRec = updateAdaptiveRecord(prevRec, currentEntry.key, {
        correct: params.correct,
        usedHint: params.usedHint,
        stageTested,
        latencyMs: elapsed,
        flashcardBox: currentEntry.item.flashcardBox,
        flashcardReps: currentEntry.item.flashcardReps,
        flashcardIntervalDays: currentEntry.item.flashcardIntervalDays,
        sameSessionRepeat: alreadySeenInSession,
        afterFeedback,
        source: currentEntry.format === 'monster' ? 'monster-brawl' : 'practice',
        twoStep: sessionStyle === 'varied' && stageTested <= 2,
        subjectName: currentEntry.item.subjectName,
        section: currentEntry.item.section,
        questionPreview: currentEntry.item.question,
        attemptId,
        learningItemId: currentEntry.item.learningItemId,
        sourceMcqDeckId: currentEntry.item.sourceMcqDeckId,
        sourceMcqCardId: currentEntry.item.sourceMcqCardId,
      });
      if (
        outcomeFormatPre === 'mcq' &&
        params.correct &&
        (prevRec?.reps ?? 0) === 0 &&
        nextRec.stage >= 4
      ) {
        nextRec = {
          ...nextRec,
          stage: 2,
          score: Math.min(nextRec.score ?? 50, 55),
        };
      }

      const nextMap = { ...memoryMap, [currentEntry.key]: nextRec };
      setMemoryMap(nextMap);
      saveAdaptiveMemoryMap(nextMap);

      const nextAction: AnswerFeedbackState['nextAction'] = !params.correct
        ? 'demote'
        : params.usedHint || params.flashcardRating === 2 || afterFeedback
        ? 'hold'
        : nextRec.stage >= 4
        ? 'graduate'
        : 'promote';
      let headline = '';
      let detail = '';

      const nextStep = describeNextQueueStep(queue, nextAction, sessionStyle);
      const willRetryInSession = shouldKeepEntryInSessionQueue(
        currentEntry,
        nextAction,
        Math.max(0, queue.length - 1)
      );

      const outcomeFormat: PracticeOutcomeFormat =
        currentEntry.format === 'monster'
          ? currentEntry.monsterAttackFormat === 'blank'
            ? 'blank'
            : 'mcq'
          : currentEntry.format;
      const derivedRating =
        deriveFlashcardSrsRating({
          format: outcomeFormat,
          source: currentEntry.format === 'monster' ? 'monster-brawl' : 'practice',
          passed: params.correct,
          mastered: nextAction === 'graduate',
          usedHint: params.usedHint,
          sameSessionRepeat: alreadySeenInSession,
          afterFeedback,
          explicitRating: params.flashcardRating,
        }) ?? undefined;

      if (!params.correct) {
        headline =
          currentEntry.format === 'monster'
            ? 'Monster Blocked Your Strike'
            : currentEntry.format === 'flashcard'
            ? willRetryInSession
              ? 'Marked for One Quick Re-Check'
              : 'Saved for Your Next Session'
            : 'Not quite';
        detail = willRetryInSession
          ? `We'll bring this back once later in this round · Up next: ${nextStep.label}.`
          : nextStep.isRoundComplete
          ? 'Saved to review again next session — round complete.'
          : `Saved to review again next session · Up next: ${nextStep.label}.`;
        onSyncItemMastery?.(currentEntry.item, {
          passed: false,
          mastered: false,
          stageAfter: nextRec.stage,
          flashcardRating: derivedRating ?? 1,
          format: outcomeFormat,
        });
      } else if (nextAction === 'hold') {
        headline =
          params.flashcardRating === 2 ? 'Saved · Hard Rating' : 'Correct with Hint';
        detail = nextStep.isRoundComplete
          ? 'Scheduled for an earlier future review — round complete!'
          : `Scheduled for an earlier future review · Up next: ${nextStep.label}.`;
        onSyncItemMastery?.(currentEntry.item, {
          passed: true,
          mastered: false,
          stageAfter: nextRec.stage,
          flashcardRating: derivedRating,
          format: outcomeFormat,
        });
      } else if (nextAction === 'graduate') {
        headline =
          currentEntry.format === 'monster'
            ? 'Monster Defeated · Concept Mastered'
            : 'Concept Mastered';
        detail = nextStep.isRoundComplete
          ? 'Strong recall across spaced checks — round complete!'
          : `Scheduled for long-term review · Up next: ${nextStep.label}.`;
        onSyncItemMastery?.(currentEntry.item, {
          passed: true,
          mastered: true,
          stageAfter: 4,
          flashcardRating: derivedRating,
          format: outcomeFormat,
        });
      } else {
        headline =
          currentEntry.format === 'monster'
            ? 'Direct Strike · Concept Advanced'
            : nextStep.isRoundComplete
            ? 'Progress Saved · Final Card Complete'
            : `Progress Saved · Next: ${nextStep.label}`;
        detail = nextStep.isRoundComplete
          ? 'Adaptive mastery updated across flashcards and quizzes.'
          : `Adaptive mastery updated · Up next: ${nextStep.label}.`;
        onSyncItemMastery?.(currentEntry.item, {
          passed: true,
          mastered: false,
          stageAfter: nextRec.stage,
          flashcardRating: derivedRating,
          format: outcomeFormat,
        });
      }

      setFeedback({
        correct: params.correct,
        usedHint: params.usedHint,
        selectedChoice: params.selectedChoice,
        typedTexts: params.typedTexts,
        headline,
        detail,
        canOverride: params.canOverride,
        nextAction,
        answeredFormat: currentEntry.format,
        upNextLabel: nextStep.label,
        isFinalCardDone: nextStep.isRoundComplete,
      });
    },
    [currentEntry, activeInputMode, memoryMap, sessionStyle, queue, onSyncItemMastery]
  );

  const runStageTransition = useCallback(
    (isActivitySwitch: boolean, applySwap: () => void) => {
      if (isTransitioningRef.current) return;
      isTransitioningRef.current = true;
      const prefersReduced =
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (prefersReduced) {
        applySwap();
        setCardRenderNonce((n) => n + 1);
        setStageAnim('idle');
        isTransitioningRef.current = false;
        return;
      }
      setStageAnim(isActivitySwitch ? 'exit-activity' : 'exit-fwd');
      transitionTimerRef.current = window.setTimeout(() => {
        transitionTimerRef.current = null;
        applySwap();
        setCardRenderNonce((n) => n + 1);
        setStageAnim(isActivitySwitch ? 'enter-activity' : 'enter-fwd');
        isTransitioningRef.current = false;
      }, 115);
    },
    []
  );

  const handleAdvanceNext = useCallback(() => {
    if (!currentEntry || !feedback || isTransitioningRef.current) return;
    studyTracker.pingActivity();
    const rest = queue.slice(1);
    const keepInQueue = shouldKeepEntryInSessionQueue(
      currentEntry,
      feedback.nextAction,
      rest.length
    );

    const nextStepPreview = describeNextQueueStep(queue, feedback.nextAction, sessionStyle);
    const isActivitySwitch =
      nextStepPreview.isRoundComplete ||
      (nextStepPreview.nextFormat !== null && nextStepPreview.nextFormat !== currentEntry.format);

    runStageTransition(isActivitySwitch, () => {
      if (!keepInQueue) {
        setCompletedStepCount((n) => n + 1);
        setCompletedFormats((prev) => ({
          ...prev,
          [currentEntry.format]: (prev[currentEntry.format] || 0) + 1,
        }));
        if (feedback.nextAction === 'graduate' || feedback.nextAction === 'promote') {
          setLeveledUpKeys((prev) => {
            const next = new Set(prev);
            next.add(currentEntry.key);
            return next;
          });
        }
        if (feedback.nextAction === 'graduate') {
          setGraduatedKeys((prev) => {
            const next = new Set(prev);
            next.add(currentEntry.key);
            return next;
          });
        }
        setQueue(rest);
        if (rest.length === 0) {
          setWaveComplete(true);
        }
        return;
      }

      const prevNeighbourFormat =
        rest.length >= 3 ? rest[2]?.format ?? null : rest[rest.length - 1]?.format ?? null;
      const recoveryFormat = pickRecoveryFormatForEntry(
        currentEntry,
        prevNeighbourFormat,
        sessionStyle
      );
      const nextStage: AdaptiveStage = recoveryFormat === 'blank' ? 2 : 1;

      const updatedItem: StudySessionEntry = {
        ...currentEntry,
        format: recoveryFormat,
        sessionStage: nextStage,
        mcqChoices:
          recoveryFormat === 'mcq'
            ? shuffleMcqChoices(currentEntry.mcqChoices, currentEntry.mcqChoices)
            : currentEntry.mcqChoices,
        attemptsInSession: currentEntry.attemptsInSession + 1,
        missedInSession: true,
      };

      const nextQueue = reinsertWithMicroSpacing(rest, updatedItem, true);
      setQueue(nextQueue);
    });
  }, [currentEntry, feedback, queue, sessionStyle, studyTracker, runStageTransition]);

  // Override false negative on Blank / Monster recall
  const handleOverrideAsCorrect = () => {
    if (!currentEntry || !feedback || feedback.wasOverrideApplied) return;
    const elapsed = Math.max(300, Date.now() - cardStartTimeRef.current);
    const stageTested: AdaptiveStage = activeInputMode === 'blank' ? 2 : 1;
    const prevRec = memoryMap[currentEntry.key];
    const alreadySeenInSession =
      currentEntry.attemptsInSession > 0 || Boolean(currentEntry.isFollowUpVerification);
    const nextRec = updateAdaptiveRecord(prevRec, currentEntry.key, {
      correct: true,
      usedHint: feedback.usedHint,
      stageTested,
      latencyMs: elapsed,
      flashcardBox: currentEntry.item.flashcardBox,
      flashcardReps: currentEntry.item.flashcardReps,
      flashcardIntervalDays: currentEntry.item.flashcardIntervalDays,
      sameSessionRepeat: alreadySeenInSession,
      source: currentEntry.format === 'monster' ? 'monster-brawl' : 'practice',
      twoStep: sessionStyle === 'varied' && stageTested <= 2,
      subjectName: currentEntry.item.subjectName,
      section: currentEntry.item.section,
      questionPreview: currentEntry.item.question,
      attemptId: `${currentEntry.key}:override:${cardStartTimeRef.current}`,
      learningItemId: currentEntry.item.learningItemId,
      sourceMcqDeckId: currentEntry.item.sourceMcqDeckId,
      sourceMcqCardId: currentEntry.item.sourceMcqCardId,
    });
    const nextMap = { ...memoryMap, [currentEntry.key]: nextRec };
    setMemoryMap(nextMap);
    saveAdaptiveMemoryMap(nextMap);
    missedKeysAfterFeedbackRef.current.delete(currentEntry.key);
    setCorrectAttempts((n) => n + 1);
    setLapsedItemsMap((prev) => {
      const next = new Map(prev);
      next.delete(currentEntry.key);
      return next;
    });

    const isGrad = !feedback.usedHint && nextRec.stage >= 4;
    const nextAction: AnswerFeedbackState['nextAction'] = feedback.usedHint
      ? 'hold'
      : isGrad
      ? 'graduate'
      : 'promote';
    const nextStep = describeNextQueueStep(queue, nextAction, sessionStyle);

    const overrideFormat: PracticeOutcomeFormat =
      currentEntry.format === 'monster'
        ? currentEntry.monsterAttackFormat === 'blank'
          ? 'blank'
          : 'mcq'
        : currentEntry.format;
    const overrideRating =
      deriveFlashcardSrsRating({
        format: overrideFormat,
        source: currentEntry.format === 'monster' ? 'monster-brawl' : 'practice',
        passed: true,
        mastered: isGrad,
        usedHint: feedback.usedHint,
        sameSessionRepeat: alreadySeenInSession,
      }) ?? undefined;

    onSyncItemMastery?.(currentEntry.item, {
      passed: true,
      mastered: isGrad,
      stageAfter: nextRec.stage,
      flashcardRating: overrideRating,
      format: overrideFormat,
    });

    setFeedback({
      ...feedback,
      correct: true,
      wasOverrideApplied: true,
      canOverride: false,
      nextAction,
      headline: isGrad ? 'Marked Correct · Mastered' : 'Marked Correct',
      detail: nextStep.isRoundComplete
        ? 'Counted as recalled cleanly · Final card complete.'
        : `Saved to adaptive mastery · Up next: ${nextStep.label}.`,
      upNextLabel: nextStep.label,
      isFinalCardDone: nextStep.isRoundComplete,
    });
  };

  // Flashcard rating handler (1=Again, 2=Hard, 3=Good, 4=Easy)
  const handleFlashcardRate = useCallback(
    (rating: 1 | 2 | 3 | 4) => {
      if (!currentEntry || currentEntry.format !== 'flashcard' || feedback) return;
      studyTracker.pingActivity();
      recordOutcomeAndShowFeedback({
        correct: rating >= 2,
        usedHint: rating === 2 || hintRevealedCount > 0,
        flashcardRating: rating,
      });
    },
    [currentEntry, feedback, hintRevealedCount, recordOutcomeAndShowFeedback, studyTracker]
  );

  // Pick Multiple Choice option (regular MCQ or MCQ-backed Monster Challenge)
  const handlePickMcq = useCallback(
    (choice: string) => {
      if (!currentEntry || activeInputMode !== 'mcq' || feedback) return;
      studyTracker.pingActivity();
      const isRight = isMcqSelectionCorrect(choice, currentEntry.item.answer);
      setMcqPicked(choice);
      recordOutcomeAndShowFeedback({
        correct: isRight,
        usedHint: false,
        selectedChoice: choice,
      });
    },
    [currentEntry, activeInputMode, feedback, recordOutcomeAndShowFeedback, studyTracker]
  );

  // Submit Fill in the Blank
  const handleSubmitKeyPhrase = (e?: FormEvent) => {
    e?.preventDefault();
    if (!currentEntry || activeInputMode !== 'blank' || feedback) return;
    studyTracker.pingActivity();
    const filled = phraseInputs.map((v) => v.trim());
    if (filled.every((v) => !v)) return;
    const passed = gradeKeyPhraseAttempt(filled, currentEntry.keyPhraseChallenge);
    recordOutcomeAndShowFeedback({
      correct: passed,
      usedHint: hintRevealedCount > 0,
      typedTexts: filled,
      canOverride: !passed,
    });
  };

  // Show hint helper across Flashcard and Fill in the Blank
  const handleTriggerHint = () => {
    if (!currentEntry || feedback) return;
    studyTracker.pingActivity();
    const nextHintLevel = hintRevealedCount + 1;
    setHintRevealedCount(nextHintLevel);

    if (activeInputMode === 'blank') {
      const blanks = currentEntry.keyPhraseChallenge.blanks;
      setPhraseInputs((prev) =>
        blanks.map((expected, idx) => {
          if (containsNumericToken(expected)) {
            return prev[idx] || '';
          }
          const cur = prev[idx] || '';
          const revealLen = Math.min(expected.length, nextHintLevel * 2);
          if (cur.length >= revealLen) return cur;
          return expected.slice(0, revealLen);
        })
      );
      phraseInputRefs.current[0]?.focus();
    }
  };

  // Reveal answer cleanly without guessing
  const handleRevealGiveUp = () => {
    if (!currentEntry || feedback) return;
    studyTracker.pingActivity();
    recordOutcomeAndShowFeedback({
      correct: false,
      usedHint: false,
      typedTexts: phraseInputs,
      canOverride: false,
    });
  };

  // Skip current card without affecting mastery or accuracy
  const handleSkipQuestion = useCallback(() => {
    if (!currentEntry || feedback || isTransitioningRef.current) return;
    studyTracker.pingActivity();
    const rest = queue.slice(1);
    const nextEntry = rest[0];
    const isActivitySwitch = !nextEntry || nextEntry.format !== currentEntry.format;

    runStageTransition(isActivitySwitch, () => {
      setSkippedCount((n) => n + 1);
      setMcqPicked(null);
      setFlashcardFlipped(false);
      setHintRevealedCount(0);
      setFeedback(null);
      setPhraseInputs(
        nextEntry ? Array(Math.max(1, nextEntry.keyPhraseChallenge.blanks.length)).fill('') : []
      );
      cardStartTimeRef.current = Date.now();
      setQueue(rest);
      if (rest.length === 0) {
        setWaveComplete(true);
      }
    });
  }, [currentEntry, feedback, queue, studyTracker, runStageTransition]);

  // Keyboard shortcuts: Space to flip flashcard, 1-4 to rate flipped flashcard, 1-6/A-F for MCQ, Enter to advance
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (waveComplete || !currentEntry) return;
      const target = e.target as HTMLElement | null;
      const inInput =
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);

      if (feedback) {
        if (e.key === 'Enter' || (e.key === ' ' && !inInput)) {
          e.preventDefault();
          handleAdvanceNext();
        }
        return;
      }

      if (activeInputMode === 'flashcard' && !inInput) {
        if (e.key === ' ' || e.key === 'Enter') {
          e.preventDefault();
          setFlashcardFlipped((v) => !v);
          return;
        }
        if (flashcardFlipped && ['1', '2', '3', '4'].includes(e.key)) {
          e.preventDefault();
          handleFlashcardRate(Number(e.key) as 1 | 2 | 3 | 4);
          return;
        }
      }

      if (activeInputMode === 'mcq' && !inInput) {
        const numIdx = ['1', '2', '3', '4', '5', '6'].indexOf(e.key);
        const letterIdx = ['a', 'b', 'c', 'd', 'e', 'f'].indexOf(e.key.toLowerCase());
        const idx = numIdx >= 0 ? numIdx : letterIdx;
        if (idx >= 0 && currentEntry.mcqChoices[idx]) {
          e.preventDefault();
          handlePickMcq(currentEntry.mcqChoices[idx]);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    waveComplete,
    currentEntry,
    activeInputMode,
    flashcardFlipped,
    feedback,
    handleAdvanceNext,
    handleFlashcardRate,
    handlePickMcq,
  ]);

  const waveAccuracyPct = totalAttempts > 0 ? Math.round((correctAttempts / totalAttempts) * 100) : 100;
  const avgSec =
    latenciesMs.length > 0
      ? (latenciesMs.reduce((s, x) => s + x, 0) / latenciesMs.length / 1000).toFixed(1)
      : '0.0';

  const completedFormatParts = (
    ['flashcard', 'mcq', 'blank', 'monster'] as StudyActivityFormat[]
  )
    .filter((fmt) => completedFormats[fmt] > 0)
    .map((fmt) => `${completedFormats[fmt]} ${ACTIVITY_FORMAT_LABEL[fmt]}`);

  const monsterInfo =
    currentEntry?.format === 'monster'
      ? MONSTER_ARCHETYPES[currentEntry.monsterArchetypeId || 'slime']
      : null;

  const activeCardRecord = currentEntry ? memoryMap[currentEntry.key] : undefined;
  const activeCardStage = currentEntry ? resolveCurrentStage(currentEntry.item, memoryMap) : 1;
  const activeCardScore = currentEntry
    ? computeMasteryScore(activeCardRecord, currentEntry.item.flashcardBox)
    : 0;

  return (
    <div className="min-h-0 flex-1 overflow-y-auto bg-[var(--bg)] px-4 py-5 sm:px-6">
      <div className="mx-auto max-w-3xl space-y-4">
        {/* Top Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => {
                if (totalAttempts === 0 && skippedCount === 0) {
                  savePracticeSnapshot(null);
                }
                onClose();
              }}
              className="sd-btn h-9 px-3 text-xs whitespace-nowrap"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Decks</span>
            </button>
            <div className="min-w-0">
              <h2 className="truncate font-display text-base font-bold text-[var(--ink)] sm:text-lg">
                {title}
              </h2>
              <p className="font-mono-num text-[11px] text-[var(--mute)] tabular-nums">
                {completedStepCount}/{waveTotalItems} done
                {skippedCount > 0 ? ` · ${skippedCount} skipped` : ''} · {deckStats.masteryPct}% deck mastery
                {studyTracker.activeSeconds > 0 && (
                  <>
                    {' · '}
                    {studyTracker.pausedReason === 'idle'
                      ? 'Paused (idle)'
                      : `Studied ${formatStudyDurationShort(studyTracker.activeSeconds)}`}
                  </>
                )}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Lightweight Session Styles (Varied = Default, plus Pure MCQ) */}
            <div className="sd-seg" role="group" aria-label="Session style">
              {(['varied', 'deep', 'challenge', 'mcq-only'] as StudySessionStyle[]).map((styleId) => {
                const meta = SESSION_STYLE_META[styleId];
                return (
                  <button
                    key={styleId}
                    type="button"
                    aria-pressed={sessionStyle === styleId}
                    title={meta.shortDesc}
                    onClick={() => {
                      setSessionStyle(styleId);
                      onStyleChange?.(styleId);
                      startNewWave(styleId, filterMode);
                    }}
                    className="sd-seg-btn px-2.5 py-1 text-[11px] whitespace-nowrap"
                  >
                    {meta.label}
                  </button>
                );
              })}
            </div>

            <div className="sd-seg" role="group" aria-label="Card scope">
              {(
                [
                  ['adaptive', 'Due'],
                  ['cram', 'All'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={filterMode === id}
                  onClick={() => {
                    setFilterMode(id);
                    startNewWave(sessionStyle, id);
                  }}
                  className="sd-seg-btn px-2.5 py-1 text-[11px]"
                >
                  {label}
                </button>
              ))}
            </div>

            {confirmReset ? (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => {
                    resetAdaptiveDeckProgress(items);
                    setConfirmReset(false);
                    startNewWave(sessionStyle, filterMode);
                  }}
                  className="cursor-pointer rounded-lg bg-[var(--bad)] px-2.5 py-1 text-[11px] font-bold text-white"
                >
                  Reset Progress
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmReset(false)}
                  className="sd-btn px-2 py-1 text-[11px]"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => startNewWave(sessionStyle, filterMode)}
                  title="Start a freshly shuffled session order"
                  className="sd-btn h-8 w-8 p-0 text-[var(--mute)] hover:text-[var(--ink)]"
                >
                  <Shuffle className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmReset(true)}
                  title="Reset mastery levels for this deck"
                  className="sd-btn h-8 w-8 p-0 text-[var(--mute)] hover:text-[var(--ink)]"
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Multi-Stage Progress Strip */}
        <div className="space-y-1.5">
          <div className="flex h-2 w-full overflow-hidden rounded-full bg-[var(--line)]">
            <div
              className="h-full bg-[var(--ok)] transition-[width] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]"
              style={{
                width: `${
                  waveTotalItems > 0
                    ? Math.min(100, Math.round((completedStepCount / waveTotalItems) * 100))
                    : 100
                }%`,
              }}
            />
            {skippedCount > 0 && waveTotalItems > 0 && (
              <div
                className="h-full bg-[var(--mute)]/35 transition-[width] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]"
                style={{
                  width: `${Math.min(100, Math.round((skippedCount / waveTotalItems) * 100))}%`,
                }}
              />
            )}
          </div>
          <div className="font-mono-num flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--mute)] tabular-nums">
            <span>
              {SESSION_STYLE_META[sessionStyle].label} · {deckStats.s1} learning · {deckStats.s2}{' '}
              active recall · <strong className="text-[var(--ok)]">{deckStats.s4} mastered</strong>
            </span>
            {!waveComplete && <span>{queue.length} left in session</span>}
          </div>
        </div>

        {/* Wave Complete / Empty State */}
        {waveComplete ? (
          <div className="sd-card sd-complete-enter space-y-5 p-6 text-center sm:p-8">
            <CheckCircle2 className="sd-check-pop mx-auto h-10 w-10 text-[var(--ok)]" aria-hidden="true" />
            <div>
              <h3 className="font-display text-2xl font-extrabold text-[var(--ink)]">
                {missingItemNotice
                  ? 'Linked Item Not Found'
                  : allMastered && !(waveTotalItems === 0 && sessionStyle === 'mcq-only')
                  ? 'All Concepts Mastered'
                  : waveTotalItems === 0 && sessionStyle === 'mcq-only'
                  ? 'No MCQ Questions Available'
                  : waveTotalItems === 0
                  ? 'Everything Caught Up'
                  : `${SESSION_STYLE_META[sessionStyle].label} Session Complete`}
              </h3>
              <p className="mt-1 text-xs text-[var(--mute)]">
                {missingItemNotice
                  ? missingItemNotice
                  : waveTotalItems === 0 && sessionStyle === 'mcq-only'
                  ? 'This selection does not contain authored MCQ questions with distractors yet. Switch to Varied to study these cards.'
                  : allMastered
                  ? `You've demonstrated recall across ${items.length === 1 ? 'this concept' : `all ${items.length} concepts`} in this deck.`
                  : waveTotalItems === 0
                  ? 'No due concepts right now. Switch to All Cards or try Challenge mode anytime.'
                  : `${skippedCount > 0 ? `${skippedCount} skipped · ` : ''}Progress synced — ${unmasteredCount} ${unmasteredCount === 1 ? 'concept remains' : 'concepts remain'} to master.`}
              </p>
            </div>

            {waveTotalItems > 0 && (
              <div className="mx-auto grid max-w-md grid-cols-3 gap-3">
                <div className="rounded-xl bg-[var(--bg)] p-3">
                  <div className="font-mono-num text-xl font-extrabold text-[var(--ok)] tabular-nums">
                    {totalAttempts > 0 ? `${waveAccuracyPct}%` : '—'}
                  </div>
                  <div className="text-[11px] text-[var(--mute)]">Accuracy</div>
                </div>
                <div className="rounded-xl bg-[var(--bg)] p-3">
                  <div className="font-mono-num text-xl font-extrabold text-[var(--e3)] tabular-nums">
                    {completedStepCount}
                  </div>
                  <div className="text-[11px] text-[var(--mute)]">
                    Steps Done{graduatedKeys.size > 0 ? ` (${graduatedKeys.size} mastered)` : ''}
                  </div>
                </div>
                <div className="rounded-xl bg-[var(--bg)] p-3">
                  <div className="font-mono-num text-xl font-extrabold text-[var(--ink)] tabular-nums">
                    {latenciesMs.length > 0 ? `${avgSec}s` : '—'}
                  </div>
                  <div className="text-[11px] text-[var(--mute)]">Avg Recall</div>
                </div>
              </div>
            )}

            {completedFormatParts.length > 0 && (
              <p className="font-mono-num text-xs text-[var(--mute)] tabular-nums">
                Activity mix: {completedFormatParts.join(' · ')}
              </p>
            )}

            {lapsedItemsMap.size > 0 && (
              <div className="mx-auto max-w-lg rounded-xl border border-[var(--line)] bg-[var(--bg)] p-3.5 text-left">
                <div className="text-xs font-bold text-[var(--ink)]">
                  Needs Extra Reinforcement ({lapsedItemsMap.size})
                </div>
                <ul className="mt-2 space-y-1.5 text-xs">
                  {Array.from(lapsedItemsMap.values()).map((it) => (
                    <li
                      key={it.id}
                      className="flex flex-col gap-0.5 border-t border-[var(--line)]/50 pt-1.5 first:border-t-0 first:pt-0"
                    >
                      <span className="font-semibold text-[var(--ink)]">
                        {renderRichInline(it.question, { hideHighlights: true })}
                      </span>
                      <span className="text-[var(--ok)]">
                        {renderRichInline(it.answer, { hideHighlights: true })}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className="flex flex-wrap justify-center gap-2.5 pt-1">
              {allMastered && !(waveTotalItems === 0 && sessionStyle === 'mcq-only') ? (
                <>
                  <button
                    type="button"
                    onClick={onClose}
                    className="sd-btn-pri px-5 py-2.5 text-xs"
                  >
                    Back to Decks
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setFilterMode('cram');
                      startNewWave('challenge', 'cram');
                    }}
                    className="sd-btn px-4 py-2.5 text-xs"
                  >
                    <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Challenge Review</span>
                  </button>
                </>
              ) : waveTotalItems === 0 && sessionStyle === 'mcq-only' ? (
                <>
                  {items.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setSessionStyle('varied');
                        onStyleChange?.('varied');
                        startNewWave('varied', filterMode);
                      }}
                      className="sd-btn-pri px-5 py-2.5 text-xs"
                    >
                      <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Switch to Varied</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={onClose}
                    className="sd-btn px-4 py-2.5 text-xs"
                  >
                    Back to Decks
                  </button>
                </>
              ) : (
                <>
                  {remainingAfterWave > 0 ? (
                    <button
                      type="button"
                      onClick={() => startNewWave(sessionStyle, filterMode)}
                      className="sd-btn-pri px-5 py-2.5 text-xs"
                    >
                      <span>
                        Continue ({Math.min(12, remainingAfterWave)}{' '}
                        {Math.min(12, remainingAfterWave) === 1 ? 'card' : 'cards'})
                      </span>
                      <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  ) : unmasteredCount > 0 || waveTotalItems === 0 ? (
                    <button
                      type="button"
                      onClick={() =>
                        startNewWave(
                          sessionStyle,
                          waveTotalItems === 0 ? 'cram' : filterMode
                        )
                      }
                      className="sd-btn-pri px-5 py-2.5 text-xs"
                    >
                      <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>
                        {waveTotalItems === 0
                          ? `Practice All (${Math.min(12, items.length)})`
                          : `Next ${SESSION_STYLE_META[sessionStyle].label} Round`}
                      </span>
                    </button>
                  ) : null}
                  {sessionStyle !== 'challenge' && items.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setSessionStyle('challenge');
                        onStyleChange?.('challenge');
                        startNewWave('challenge', filterMode);
                      }}
                      className="sd-btn px-4 py-2.5 text-xs"
                    >
                      <Swords className="h-3.5 w-3.5 text-[var(--e2)]" aria-hidden="true" />
                      <span>Try Challenge</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={onClose}
                    className="sd-btn px-4 py-2.5 text-xs"
                  >
                    Back to Decks
                  </button>
                </>
              )}
              {onOpenFlashcards && (
                <button
                  type="button"
                  onClick={() =>
                    onOpenFlashcards(
                      lapsedItemsMap.size > 0 ? Array.from(lapsedItemsMap.values()) : items
                    )
                  }
                  className="sd-btn px-4 py-2.5 text-xs"
                >
                  <Layers className="h-3.5 w-3.5 text-[var(--e3)]" aria-hidden="true" />
                  <span>
                    {lapsedItemsMap.size > 0
                      ? `Flashcards (${lapsedItemsMap.size} missed)`
                      : 'Flashcards Studio'}
                  </span>
                </button>
              )}
              {onOpenMonsterBrawl && items.length >= 3 && (
                <button
                  type="button"
                  onClick={onOpenMonsterBrawl}
                  className="sd-btn px-4 py-2.5 text-xs"
                >
                  <Swords className="h-3.5 w-3.5 text-[var(--e1)]" aria-hidden="true" />
                  <span>Monster Brawl</span>
                </button>
              )}
              {onOpenLiveArena && (
                <button
                  type="button"
                  onClick={onOpenLiveArena}
                  className="sd-btn px-4 py-2.5 text-xs"
                >
                  <Gamepad2 className="h-3.5 w-3.5 text-[var(--e2)]" aria-hidden="true" />
                  <span>Live Arena</span>
                </button>
              )}
            </div>
          </div>
        ) : currentEntry ? (
          /* Persistent Card Shell — inner stage animates smoothly without flashing blank voids */
          <div className="sd-card sd-q-stage-wrap p-4 sm:p-7">
            <div
              key={cardRenderNonce}
              className={`sd-q-stage space-y-5 sm:space-y-6 ${
                stageAnim === 'exit-activity'
                  ? 'sd-q-exit-activity'
                  : stageAnim === 'exit-fwd'
                  ? 'sd-q-exit-fwd'
                  : stageAnim === 'enter-fwd'
                  ? 'sd-q-enter-fwd'
                  : stageAnim === 'enter-activity'
                  ? 'sd-q-enter-activity'
                  : ''
              }`}
            >
              {/* Quiet Activity Header (zero pills, clean typography) */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--line)] pb-3 text-xs">
                <div className="flex flex-wrap items-center gap-2 font-semibold text-[var(--e3)]">
                  {renderFormatIcon(currentEntry.format)}
                  <span>{ACTIVITY_FORMAT_LABEL[currentEntry.format]}</span>
                  {currentEntry.isFollowUpVerification && (
                    <span className="font-normal text-[var(--mute)]">· Format Switch Check</span>
                  )}
                  {!currentEntry.isFollowUpVerification && formatTransitionNote && (
                    <span className="font-normal text-[var(--mute)]">· {formatTransitionNote}</span>
                  )}
                </div>
                <div className="font-mono-num flex items-center gap-2 text-[var(--mute)] tabular-nums">
                  <span>{renderRichInline(currentEntry.item.section, { hideHighlights: true })}</span>
                  <span aria-hidden="true">·</span>
                  <span className={activeCardStage >= 4 ? 'font-bold text-[var(--ok)]' : ''}>
                    {ADAPTIVE_STAGE_META[activeCardStage].short} {activeCardScore}%
                  </span>
                  {currentEntry.attemptsInSession > 0 && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>Try {currentEntry.attemptsInSession + 1}</span>
                    </>
                  )}
                </div>
              </div>

              {/* Monster Challenge Opponent Header (compact, distraction-free) */}
              {monsterInfo && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--line)] bg-[var(--bg)] p-3">
                  <div className="flex items-center gap-3">
                    <img
                      src={monsterInfo.imageUrl}
                      alt={monsterInfo.name}
                      className="h-12 w-12 rounded-xl object-cover border border-[var(--line)] shrink-0"
                    />
                    <div>
                      <div className="font-display text-sm font-bold text-[var(--ink)]">
                        {monsterInfo.name}
                      </div>
                      <div className="text-[11px] text-[var(--mute)]">
                        Answer cleanly via {ACTIVITY_FORMAT_LABEL[activeInputMode]} to defeat
                      </div>
                    </div>
                  </div>
                  <div className="w-full sm:w-40 space-y-1">
                    <div className="font-mono-num flex justify-between text-[11px] text-[var(--mute)] tabular-nums">
                      <span>Focus timer</span>
                      <span>{monsterSecondsLeft > 0 ? `${monsterSecondsLeft}s` : 'Elapsed'}</span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--line)]">
                      <div
                        className="h-full transition-[width] duration-300"
                        style={{
                          backgroundColor: monsterInfo.auraColor,
                          width: `${Math.min(
                            100,
                            Math.round(
                              (monsterSecondsLeft / (sessionStyle === 'challenge' ? 16 : 22)) * 100
                            )
                          )}%`,
                        }}
                      />
                    </div>
                  </div>
                </div>
              )}

              {/* Question Stem (skip external duplicate stem on Flashcard because card front already displays it) */}
              {activeInputMode !== 'flashcard' && (
                <div>
                  <h3 className="font-display text-xl font-bold leading-snug text-[var(--ink)] sm:text-2xl">
                    {renderRichInline(currentEntry.item.question, { hideHighlights: true })}
                  </h3>
                </div>
              )}

              {/* FORMAT A: FLASHCARD RECALL (3D flip + honest Leitner self-rating) */}
              {activeInputMode === 'flashcard' && (
                <div className="space-y-4">
                  <div
                    tabIndex={0}
                    role="button"
                    aria-label="Flashcard. Press Space to flip"
                    aria-pressed={flashcardFlipped}
                    style={{ '--fc-accent': 'var(--e3)' } as React.CSSProperties}
                    className={`fc3 ${flashcardFlipped ? 'fc3-flipped' : ''}`}
                    onClick={() => {
                      if (feedback || stageAnim.startsWith('exit')) return;
                      if (typeof window !== 'undefined' && window.getSelection()?.toString().trim()) {
                        return;
                      }
                      studyTracker.pingActivity();
                      setFlashcardFlipped((v) => !v);
                    }}
                  >
                    <div className="fc3-inner">
                    {/* Front */}
                    <div className="fc3-face">
                      <div className="flex items-center justify-between gap-2 text-xs text-[var(--mute)]">
                        <span className="font-bold uppercase tracking-wider text-[var(--e3)]">
                          Prompt
                        </span>
                        <span className="font-mono-num tabular-nums">
                          {currentEntry.item.flashcardBox
                            ? `Box ${currentEntry.item.flashcardBox}/5`
                            : 'Active Recall'}
                        </span>
                      </div>
                      <div className="my-auto py-4 text-center">
                        <div className="font-display text-xl font-bold leading-snug text-[var(--ink)] sm:text-2xl">
                          {renderRichInline(currentEntry.item.question, { hideHighlights: true })}
                        </div>
                        {hintRevealedCount > 0 && (
                          <p className="mt-3 font-mono-num text-xs text-[var(--mute)]">
                            Hint: {buildFlashcardHint(currentEntry.item.answer, hintRevealedCount)}
                          </p>
                        )}
                      </div>
                      <div className="text-center text-xs text-[var(--mute)]">
                        Recall the answer mentally, then tap or press Space to flip
                      </div>
                    </div>

                    {/* Back */}
                    <div className="fc3-face fc3-back">
                      <div className="flex items-center justify-between gap-2 text-xs text-[var(--mute)]">
                        <span className="font-bold uppercase tracking-wider text-[var(--e3)]">
                          Answer
                        </span>
                        <span className="font-mono-num tabular-nums">
                          Rate recall honestly below
                        </span>
                      </div>
                      <p className="mt-3 text-center text-sm text-[var(--mute)]">
                        {renderRichInline(currentEntry.item.question, { hideHighlights: true })}
                      </p>
                      <div className="my-auto py-4 text-center">
                        <div className="font-display text-xl font-bold leading-snug text-[var(--ink)] sm:text-2xl">
                          {renderRichInline(currentEntry.item.answer, { hideHighlights: true })}
                        </div>
                      </div>
                      <div className="text-center text-xs text-[var(--mute)]">
                        Tap card to flip back · Keys 1–4 rate
                      </div>
                    </div>
                  </div>
                </div>

                {!feedback && (
                  !flashcardFlipped ? (
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={handleTriggerHint}
                        className="sd-btn px-3 py-2 text-xs"
                      >
                        <Lightbulb className="h-3.5 w-3.5 text-[var(--e2)]" aria-hidden="true" />
                        <span>Hint</span>
                      </button>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={handleSkipQuestion}
                          className="sd-btn px-3 py-2 text-xs text-[var(--mute)] hover:text-[var(--ink)]"
                        >
                          <span>Skip</span>
                          <SkipForward className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            studyTracker.pingActivity();
                            setFlashcardFlipped(true);
                          }}
                          className="sd-btn-pri px-4 py-2 text-xs"
                        >
                          <span>Show Answer</span>
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                      <button
                        type="button"
                        onClick={() => handleFlashcardRate(1)}
                        className="sd-btn sd-rate-btn border-[var(--bad)]/45 py-2.5 text-xs font-bold text-[var(--bad)]"
                      >
                        1 · Again
                      </button>
                      <button
                        type="button"
                        onClick={() => handleFlashcardRate(2)}
                        className="sd-btn sd-rate-btn border-[var(--e2)]/45 py-2.5 text-xs font-bold text-[var(--e2)]"
                      >
                        2 · Hard
                      </button>
                      <button
                        type="button"
                        onClick={() => handleFlashcardRate(3)}
                        className="sd-btn sd-rate-btn border-[var(--ok)]/45 py-2.5 text-xs font-bold text-[var(--ok)]"
                      >
                        3 · Good
                      </button>
                      <button
                        type="button"
                        onClick={() => handleFlashcardRate(4)}
                        className="sd-btn-pri sd-rate-btn py-2.5 text-xs font-bold"
                      >
                        4 · Easy
                      </button>
                    </div>
                  )
                )}
              </div>
            )}

            {/* FORMAT B: MULTIPLE CHOICE */}
            {activeInputMode === 'mcq' && (
              <div className="space-y-3">
                <div className="grid gap-2.5 sm:grid-cols-2">
                  {currentEntry.mcqChoices.map((choice, idx) => {
                    const isPicked = mcqPicked === choice;
                    const isRightOpt = isMcqSelectionCorrect(choice, currentEntry.item.answer);
                    let cls =
                      'border-[var(--line)] bg-[var(--bg)] hover:border-[var(--e3)] text-[var(--ink)]';
                    let animCls = '';
                    if (feedback) {
                      if (isRightOpt) {
                        cls =
                          'border-[var(--ok)] bg-[color-mix(in_srgb,var(--ok)_12%,var(--card))] text-[var(--ink)]';
                        if (isPicked) animCls = 'sd-choice-picked-ok';
                      } else if (isPicked && !isRightOpt) {
                        cls =
                          'border-[var(--bad)] bg-[color-mix(in_srgb,var(--bad)_12%,var(--card))] text-[var(--bad)]';
                        animCls = 'sd-shake';
                      } else {
                        cls = 'border-[var(--line)] bg-[var(--bg)] opacity-55 text-[var(--mute)]';
                      }
                    }

                    return (
                      <button
                        key={`${choice}-${idx}`}
                        type="button"
                        disabled={Boolean(feedback)}
                        onClick={() => handlePickMcq(choice)}
                        className={`sd-choice-btn flex min-h-[52px] cursor-pointer items-center gap-3 rounded-xl border p-3.5 text-left text-sm font-medium ${cls} ${animCls}`}
                      >
                        <span
                          className={`font-mono-num flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border text-xs font-bold transition-colors duration-150 ${
                            feedback && isRightOpt
                              ? 'border-[var(--ok)] bg-[var(--ok)] text-white'
                              : feedback && isPicked && !isRightOpt
                              ? 'border-[var(--bad)] bg-[var(--bad)] text-white'
                              : 'border-[var(--line)] bg-[var(--card)] text-[var(--mute)]'
                          }`}
                        >
                          {String.fromCharCode(65 + idx)}
                        </span>
                        <span className="flex-1 leading-snug">
                          {renderRichInline(choice, { hideHighlights: true })}
                        </span>
                        {feedback && isRightOpt && (
                          <CheckCircle2 className="sd-check-pop h-4 w-4 shrink-0 text-[var(--ok)]" aria-hidden="true" />
                        )}
                        {feedback && isPicked && !isRightOpt && (
                          <XCircle className="h-4 w-4 shrink-0 text-[var(--bad)]" aria-hidden="true" />
                        )}
                      </button>
                    );
                  })}
                </div>
                {!feedback && (
                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={handleSkipQuestion}
                      title="Skip this question without affecting your mastery"
                      className="sd-btn min-h-[42px] sm:min-h-0 px-3 py-2 text-xs text-[var(--mute)] hover:text-[var(--ink)] whitespace-nowrap"
                    >
                      <span>Skip</span>
                      <SkipForward className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* FORMAT C: FILL IN THE BLANK */}
            {activeInputMode === 'blank' && (
              <form onSubmit={handleSubmitKeyPhrase} className="space-y-4">
                {currentEntry.keyPhraseChallenge.mode === 'phrase-cloze' ? (
                  <div className="space-y-2 rounded-xl border border-[var(--line)] bg-[var(--bg)] p-4">
                    <div className="text-base leading-loose text-[var(--ink)] sm:text-lg">
                      {currentEntry.keyPhraseChallenge.segments.map((seg, idx) => {
                        if (!seg.isBlank) {
                          return (
                            <span key={idx}>{renderRichInline(seg.text, { hideHighlights: true })}</span>
                          );
                        }
                        const bIdx = seg.blankIndex ?? 0;
                        const expected = seg.expected || seg.text;
                        const val = phraseInputs[bIdx] || '';
                        const wordMask = formatWordCountUnderscores(expected);
                        const chWidth = Math.min(34, Math.max(8, wordMask.length + 2, expected.length + 2));

                        return (
                          <span key={idx} className="inline-flex items-baseline align-baseline mx-1">
                            <input
                              ref={(el) => {
                                phraseInputRefs.current[bIdx] = el;
                              }}
                              type="text"
                              disabled={Boolean(feedback)}
                              value={val}
                              onChange={(e) => {
                                studyTracker.pingActivity();
                                const nextVal = e.target.value;
                                setPhraseInputs((prev) => {
                                  const copy = [...prev];
                                  copy[bIdx] = nextVal;
                                  return copy;
                                });
                              }}
                              placeholder={
                                hintRevealedCount > 0 && !containsNumericToken(expected)
                                  ? `${expected.slice(0, hintRevealedCount * 2)}…`
                                  : wordMask
                              }
                              style={{ width: `${chWidth}ch` }}
                              className={`rounded-lg border px-2.5 py-0.5 text-sm font-bold outline-none transition-colors sm:text-base ${
                                feedback
                                  ? feedback.correct
                                    ? 'border-[var(--ok)] bg-[color-mix(in_srgb,var(--ok)_12%,var(--card))] text-[var(--ok)]'
                                    : 'border-[var(--bad)] bg-[color-mix(in_srgb,var(--bad)_10%,var(--card))] text-[var(--bad)]'
                                  : 'border-[var(--e3)] bg-[var(--card)] text-[var(--ink)] focus:ring-2 focus:ring-[var(--e3)]/35'
                              }`}
                            />
                          </span>
                        );
                      })}
                    </div>
                    <p className="font-mono-num text-[11px] text-[var(--mute)]">
                      Underscores indicate word count (separated by spaces)
                      {currentEntry.keyPhraseChallenge.blanks.some((b) => containsNumericToken(b))
                        ? ' · Type whole numbers'
                        : ''}
                    </p>
                  </div>
                ) : (
                  <div className="space-y-3 rounded-xl border border-[var(--line)] bg-[var(--bg)] p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono-num text-sm font-bold tracking-widest text-[var(--e3)] sm:text-base">
                        {currentEntry.keyPhraseChallenge.scaffoldDisplay ||
                          formatWordCountUnderscores(currentEntry.keyPhraseChallenge.blanks[0] || '')}
                      </span>
                      <span className="font-mono-num text-xs text-[var(--mute)] tabular-nums">
                        {currentEntry.keyPhraseChallenge.wordCount || 1}{' '}
                        {(currentEntry.keyPhraseChallenge.wordCount || 1) === 1 ? 'word' : 'words'}
                        {currentEntry.keyPhraseChallenge.isNumeric ? ' · Whole number' : ''}
                      </span>
                    </div>
                    <input
                      ref={(el) => {
                        phraseInputRefs.current[0] = el;
                      }}
                      type="text"
                      disabled={Boolean(feedback)}
                      value={phraseInputs[0] || ''}
                      onChange={(e) => {
                        studyTracker.pingActivity();
                        setPhraseInputs([e.target.value]);
                      }}
                      placeholder={
                        currentEntry.keyPhraseChallenge.isNumeric
                          ? 'Type the whole number…'
                          : currentEntry.keyPhraseChallenge.scaffoldDisplay || '____'
                      }
                      className="sd-input text-sm font-semibold"
                    />
                  </div>
                )}

                {!feedback && (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={handleTriggerHint}
                        className="sd-btn min-h-[42px] sm:min-h-0 px-3 py-2 text-xs"
                      >
                        <Lightbulb className="h-3.5 w-3.5 text-[var(--e2)]" aria-hidden="true" />
                        <span>Hint</span>
                      </button>
                      <button
                        type="button"
                        onClick={handleRevealGiveUp}
                        className="sd-btn min-h-[42px] sm:min-h-0 px-3 py-2 text-xs text-[var(--mute)]"
                      >
                        <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Show Answer</span>
                      </button>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={handleSkipQuestion}
                        title="Skip this question without affecting your mastery"
                        className="sd-btn min-h-[42px] sm:min-h-0 px-3 py-2 text-xs text-[var(--mute)] hover:text-[var(--ink)] whitespace-nowrap"
                      >
                        <span>Skip</span>
                        <SkipForward className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                      <button
                        type="submit"
                        disabled={phraseInputs.every((v) => !v.trim())}
                        className="sd-btn-pri min-h-[42px] sm:min-h-0 px-5 py-2 text-xs disabled:opacity-45"
                      >
                        <Check className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Check Answer</span>
                      </button>
                    </div>
                  </div>
                )}
              </form>
            )}

            {/* Answer Feedback Banner + Continue */}
            {feedback && (
              <div
                role="status"
                className={`space-y-3 rounded-xl border p-4 transition-colors duration-150 ${
                  feedback.correct
                    ? 'sd-fb-correct border-[var(--ok)]/50 bg-[color-mix(in_srgb,var(--ok)_9%,var(--card))]'
                    : 'sd-fb-wrong border-[var(--bad)]/50 bg-[color-mix(in_srgb,var(--bad)_8%,var(--card))]'
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex items-start gap-2.5">
                    {feedback.correct ? (
                      <CheckCircle2 className="sd-check-pop mt-0.5 h-5 w-5 shrink-0 text-[var(--ok)]" aria-hidden="true" />
                    ) : (
                      <XCircle className="sd-shake mt-0.5 h-5 w-5 shrink-0 text-[var(--bad)]" aria-hidden="true" />
                    )}
                    <div>
                      <div
                        className={`font-display text-sm font-bold ${
                          feedback.correct ? 'text-[var(--ok)]' : 'text-[var(--bad)]'
                        }`}
                      >
                        {feedback.headline}
                      </div>
                      <p className="mt-0.5 text-xs text-[var(--mute)]">{feedback.detail}</p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {feedback.canOverride && !feedback.wasOverrideApplied && (
                      <button
                        type="button"
                        onClick={handleOverrideAsCorrect}
                        className="sd-btn px-3 py-1.5 text-xs font-semibold text-[var(--ink)]"
                      >
                        I got it right
                      </button>
                    )}
                    <button
                      type="button"
                      autoFocus
                      onClick={handleAdvanceNext}
                      className="sd-btn-pri px-4 py-2 text-xs whitespace-nowrap"
                    >
                      <span>{feedback.isFinalCardDone ? 'Finish Round' : 'Continue'}</span>
                      <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>

                {(!feedback.correct || activeInputMode === 'blank') && (
                  <div className="border-t border-[var(--line)]/60 pt-2.5 text-xs">
                    <span className="font-semibold text-[var(--mute)]">Official Answer: </span>
                    <span className="font-bold text-[var(--ink)]">
                      {renderRichInline(currentEntry.item.answer, { hideHighlights: true })}
                    </span>
                  </div>
                )}
              </div>
            )}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
