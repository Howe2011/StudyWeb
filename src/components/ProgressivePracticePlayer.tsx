import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Brain,
  Check,
  CheckCircle2,
  Eye,
  Gamepad2,
  HelpCircle,
  Layers,
  Lightbulb,
  Loader2,
  RotateCcw,
  SkipForward,
  Sparkles,
  XCircle,
} from 'lucide-react';
import {
  AdaptiveMemoryRecord,
  AdaptiveQueueItem,
  AdaptiveStage,
  buildAdaptiveWaveQueue,
  containsNumericToken,
  formatWordCountUnderscores,
  gradeFreeRecallLocal,
  gradeKeyPhraseAttempt,
  loadAdaptiveMemoryMap,
  PracticeItemInput,
  reinsertWithMicroSpacing,
  resetAdaptiveDeckProgress,
  resolveCurrentStage,
  saveAdaptiveMemoryMap,
  updateAdaptiveRecord,
} from '../lib/adaptivePractice';
import { useByokConfig } from '../lib/byokStore';
import { gradeAnswerViaVercelOrLocal } from '../lib/liveQuizCloud';
import { renderRichInline, stripInlineRichTags } from '../lib/inlineRichText';
import { isMcqSelectionCorrect, shuffleMcqChoices } from '../lib/quizMcq';
import { formatStudyDurationShort, useActiveStudyTracker } from '../lib/useActiveStudyTracker';

interface ProgressivePracticePlayerProps {
  title: string;
  items: PracticeItemInput[];
  isActive?: boolean;
  subjectId?: string;
  onRecordStudyMinute?: (
    sessionId: string,
    minutes: number,
    meta: { subjectId?: string; note?: string }
  ) => void;
  onClose: () => void;
  onOpenFlashcards?: (itemsToStudy: PracticeItemInput[]) => void;
  onOpenLiveArena?: () => void;
  onSyncItemMastery?: (
    item: PracticeItemInput,
    result: { passed: boolean; mastered: boolean; stageAfter: AdaptiveStage }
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
  aiReason?: string;
  canOverride?: boolean;
  wasOverrideApplied?: boolean;
  nextAction: 'promote' | 'hold' | 'demote' | 'graduate';
}

function hintWordMask(text: string): string {
  const plain = stripInlineRichTags(text);
  // Mask non-numeric words with first letter; never reveal partial digits of a number
  return plain
    .split(/(\s+)/)
    .map((tok) => {
      if (!tok.trim()) return tok;
      if (/\d/.test(tok)) return '____';
      return tok.replace(/[A-Za-zÀ-ÿ]+/g, (w) => w[0] + '_'.repeat(Math.min(w.length - 1, 6)));
    })
    .join('');
}

const STAGE_LABEL: Record<AdaptiveStage, string> = {
  1: 'Step 1 of 3 · Multiple Choice',
  2: 'Step 2 of 3 · Complete Key Phrase',
  3: 'Step 3 of 3 · Type Full Answer',
  4: 'Mastered',
};

export function ProgressivePracticePlayer({
  title,
  items,
  isActive = true,
  subjectId,
  onRecordStudyMinute,
  onClose,
  onOpenFlashcards,
  onOpenLiveArena,
  onSyncItemMastery,
}: ProgressivePracticePlayerProps) {
  const byokConfig = useByokConfig();

  const [filterMode, setFilterMode] = useState<StudyFilterMode>('adaptive');
  const [memoryMap, setMemoryMap] = useState<Record<string, AdaptiveMemoryRecord>>(() =>
    loadAdaptiveMemoryMap()
  );
  const [queue, setQueue] = useState<AdaptiveQueueItem[]>([]);
  const [waveTotalItems, setWaveTotalItems] = useState<number>(0);
  const [graduatedKeys, setGraduatedKeys] = useState<Set<string>>(new Set());
  const [leveledUpKeys, setLeveledUpKeys] = useState<Set<string>>(new Set());
  const [remainingAfterWave, setRemainingAfterWave] = useState<number>(0);
  const [waveComplete, setWaveComplete] = useState<boolean>(false);

  // Wave telemetry
  const [totalAttempts, setTotalAttempts] = useState<number>(0);
  const [correctAttempts, setCorrectAttempts] = useState<number>(0);
  const [skippedCount, setSkippedCount] = useState<number>(0);
  const [latenciesMs, setLatenciesMs] = useState<number[]>([]);
  const [lapsedItemsMap, setLapsedItemsMap] = useState<Map<string, PracticeItemInput>>(new Map());

  // Active question interaction state
  const [mcqPicked, setMcqPicked] = useState<string | null>(null);
  const [phraseInputs, setPhraseInputs] = useState<string[]>([]);
  const [freeRecallText, setFreeRecallText] = useState<string>('');
  const [hintRevealedCount, setHintRevealedCount] = useState<number>(0);
  const [checkingAi, setCheckingAi] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<AnswerFeedbackState | null>(null);
  const [confirmReset, setConfirmReset] = useState<boolean>(false);

  const cardStartTimeRef = useRef<number>(Date.now());
  const phraseInputRefs = useRef<Array<HTMLInputElement | null>>([]);
  const freeRecallInputRef = useRef<HTMLTextAreaElement | null>(null);
  const prevDeckSigRef = useRef<string>('');

  const startNewWave = useCallback(
    (modeOverride?: StudyFilterMode, customItems?: PracticeItemInput[]) => {
      const sourceItems = customItems || items;
      const resolvedMode = modeOverride || filterMode;
      const latestMap = loadAdaptiveMemoryMap();
      setMemoryMap(latestMap);

      const { waveQueue, remainingItemCount } = buildAdaptiveWaveQueue(sourceItems, {
        mode: resolvedMode,
        waveSize: 12,
        memoryMap: latestMap,
      });

      setQueue(waveQueue);
      setWaveTotalItems(waveQueue.length);
      setGraduatedKeys(new Set());
      setLeveledUpKeys(new Set());
      setRemainingAfterWave(remainingItemCount);
      setWaveComplete(waveQueue.length === 0);
      setTotalAttempts(0);
      setCorrectAttempts(0);
      setSkippedCount(0);
      setLatenciesMs([]);
      setLapsedItemsMap(new Map());
      setMcqPicked(null);
      setPhraseInputs([]);
      setFreeRecallText('');
      setHintRevealedCount(0);
      setFeedback(null);
      cardStartTimeRef.current = Date.now();
    },
    [items, filterMode]
  );

  // Initialize wave when deck items change
  useEffect(() => {
    const sig = `${title}::${items.map((i) => i.id).join(',')}`;
    if (sig !== prevDeckSigRef.current) {
      prevDeckSigRef.current = sig;
      startNewWave(filterMode, items);
    }
  }, [title, items, filterMode, startNewWave]);

  const currentEntry = queue[0] || null;

  const commitStudyMinute = useCallback(
    (sid: string, mins: number, meta: { subjectId?: string; note?: string }) => {
      onRecordStudyMinute?.(sid, mins, meta);
    },
    [onRecordStudyMinute]
  );

  const studyTracker = useActiveStudyTracker({
    enabled: Boolean(isActive && !waveComplete && currentEntry),
    sessionKey: `mcq_${title}_${subjectId || items[0]?.subjectId || ''}`,
    subjectId: currentEntry?.item.subjectId || subjectId || items[0]?.subjectId,
    note: `MCQ Practice · ${title}`,
    onCommitMinutes: commitStudyMinute,
  });

  // Reset per-card inputs & focus whenever top card shifts
  useEffect(() => {
    if (!currentEntry) return;
    cardStartTimeRef.current = Date.now();
    setMcqPicked(null);
    setHintRevealedCount(0);
    setFreeRecallText('');
    setFeedback(null);
    setCheckingAi(false);

    const blankCount = Math.max(1, currentEntry.keyPhraseChallenge.blanks.length);
    setPhraseInputs(Array(blankCount).fill(''));

    const timer = window.setTimeout(() => {
      if (currentEntry.sessionStage === 2) {
        phraseInputRefs.current[0]?.focus();
      } else if (currentEntry.sessionStage === 3) {
        freeRecallInputRef.current?.focus();
      }
    }, 30);
    return () => window.clearTimeout(timer);
  }, [currentEntry?.key, currentEntry?.sessionStage, currentEntry?.attemptsInSession]);

  // Overall deck stage breakdown synced cleanly with adaptive memoryMap
  const deckStats = useMemo(() => {
    let s1 = 0;
    let s2 = 0;
    let s3 = 0;
    let s4 = 0;
    for (const it of items) {
      const st = resolveCurrentStage(it, memoryMap);
      if (st === 1) s1 += 1;
      else if (st === 2) s2 += 1;
      else if (st === 3) s3 += 1;
      else s4 += 1;
    }
    const total = Math.max(1, items.length);
    const weightedScore = s2 * 0.35 + s3 * 0.7 + s4 * 1.0;
    const masteryPct = Math.round((weightedScore / total) * 100);
    return { s1, s2, s3, s4, masteryPct };
  }, [items, memoryMap]);
  const unmasteredCount = deckStats.s1 + deckStats.s2 + deckStats.s3;
  const allMastered = items.length > 0 && unmasteredCount === 0;

  const recordOutcomeAndShowFeedback = useCallback(
    (params: {
      correct: boolean;
      usedHint: boolean;
      selectedChoice?: string;
      typedTexts?: string[];
      aiReason?: string;
      canOverride?: boolean;
    }) => {
      if (!currentEntry) return;
      const elapsed = Math.max(300, Date.now() - cardStartTimeRef.current);
      setTotalAttempts((n) => n + 1);
      if (params.correct) setCorrectAttempts((n) => n + 1);
      setLatenciesMs((prev) => [...prev, elapsed]);

      if (!params.correct) {
        setLapsedItemsMap((prev) => {
          const next = new Map(prev);
          next.set(currentEntry.key, currentEntry.item);
          return next;
        });
      }

      const prevRec = memoryMap[currentEntry.key];
      const nextRec = updateAdaptiveRecord(prevRec, currentEntry.key, {
        correct: params.correct,
        usedHint: params.usedHint,
        stageTested: currentEntry.sessionStage,
        latencyMs: elapsed,
        flashcardBox: currentEntry.item.flashcardBox,
        source: 'practice',
        subjectName: currentEntry.item.subjectName,
        section: currentEntry.item.section,
        questionPreview: currentEntry.item.question,
      });

      const nextMap = { ...memoryMap, [currentEntry.key]: nextRec };
      setMemoryMap(nextMap);
      saveAdaptiveMemoryMap(nextMap);

      let nextAction: AnswerFeedbackState['nextAction'];
      let headline = '';
      let detail = '';

      if (!params.correct) {
        nextAction = 'demote';
        const droppedStage = Math.max(1, currentEntry.sessionStage - 1) as AdaptiveStage;
        headline = 'Not quite';
        detail =
          currentEntry.sessionStage > 1
            ? `Stepping back to ${droppedStage === 1 ? 'Multiple Choice' : 'Key Phrase'} in 3 cards to rebuild recall.`
            : 'Re-queued in 3 cards to reinforce recognition.';
        onSyncItemMastery?.(currentEntry.item, {
          passed: false,
          mastered: false,
          stageAfter: droppedStage,
        });
      } else if (params.usedHint) {
        nextAction = 'hold';
        headline = 'Correct with hint';
        detail = "You'll see this again in 4 cards to confirm without hints.";
        onSyncItemMastery?.(currentEntry.item, {
          passed: true,
          mastered: false,
          stageAfter: currentEntry.sessionStage,
        });
      } else if (currentEntry.sessionStage >= 3) {
        nextAction = 'graduate';
        headline = 'Concept Mastered';
        detail = 'Recalled freely from memory — scheduled for spaced long-term review.';
        onSyncItemMastery?.(currentEntry.item, {
          passed: true,
          mastered: true,
          stageAfter: 4,
        });
      } else {
        nextAction = 'promote';
        const nextStage = Math.min(3, nextRec.stage) as AdaptiveStage;
        headline =
          nextStage === 2
            ? 'Leveled Up · Next: Key Phrase'
            : 'Leveled Up · Next: Type Full Answer';
        detail = currentEntry.missedInSession && currentEntry.attemptsInSession < 4
          ? 'Passed! Re-queued shortly to confirm recall cleanly.'
          : 'Progress saved across sessions — this concept advances in your next session.';
        onSyncItemMastery?.(currentEntry.item, {
          passed: true,
          mastered: false,
          stageAfter: nextStage,
        });
      }

      setFeedback({
        correct: params.correct,
        usedHint: params.usedHint,
        selectedChoice: params.selectedChoice,
        typedTexts: params.typedTexts,
        headline,
        detail,
        aiReason: params.aiReason,
        canOverride: params.canOverride,
        nextAction,
      });
    },
    [currentEntry, memoryMap, onSyncItemMastery]
  );

  const handleAdvanceNext = useCallback(() => {
    if (!currentEntry || !feedback) return;
    studyTracker.pingActivity();
    const rest = queue.slice(1);
    const needsReverifyAfterLapse =
      feedback.nextAction === 'promote' &&
      currentEntry.missedInSession &&
      currentEntry.attemptsInSession < 4;

    if (
      feedback.nextAction === 'graduate' ||
      (feedback.nextAction === 'promote' && !needsReverifyAfterLapse)
    ) {
      setLeveledUpKeys((prev) => {
        const next = new Set(prev);
        next.add(currentEntry.key);
        return next;
      });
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

    const savedStage = memoryMap[currentEntry.key]?.stage;
    const nextStage: AdaptiveStage =
      feedback.nextAction === 'demote'
        ? (Math.max(1, currentEntry.sessionStage - 1) as AdaptiveStage)
        : needsReverifyAfterLapse
        ? ((savedStage && savedStage <= 3 ? savedStage : Math.min(3, currentEntry.sessionStage + 1)) as AdaptiveStage)
        : currentEntry.sessionStage;

    const updatedItem: AdaptiveQueueItem = {
      ...currentEntry,
      sessionStage: nextStage,
      mcqChoices:
        nextStage === 1
          ? shuffleMcqChoices(currentEntry.mcqChoices, currentEntry.mcqChoices)
          : currentEntry.mcqChoices,
      attemptsInSession: currentEntry.attemptsInSession + 1,
      missedInSession: feedback.nextAction === 'demote' ? true : false,
    };

    const nextQueue = reinsertWithMicroSpacing(rest, updatedItem, feedback.nextAction === 'demote');
    setQueue(nextQueue);
  }, [currentEntry, feedback, queue, memoryMap]);

  // Override false negative on Stage 2 / Stage 3
  const handleOverrideAsCorrect = () => {
    if (!currentEntry || !feedback || feedback.wasOverrideApplied) return;
    const elapsed = Math.max(300, Date.now() - cardStartTimeRef.current);
    const prevRec = memoryMap[currentEntry.key];
    const nextRec = updateAdaptiveRecord(prevRec, currentEntry.key, {
      correct: true,
      usedHint: feedback.usedHint,
      stageTested: currentEntry.sessionStage,
      latencyMs: elapsed,
      flashcardBox: currentEntry.item.flashcardBox,
      source: 'practice',
      subjectName: currentEntry.item.subjectName,
      section: currentEntry.item.section,
      questionPreview: currentEntry.item.question,
    });
    const nextMap = { ...memoryMap, [currentEntry.key]: nextRec };
    setMemoryMap(nextMap);
    saveAdaptiveMemoryMap(nextMap);
    setCorrectAttempts((n) => n + 1);
    setLapsedItemsMap((prev) => {
      const next = new Map(prev);
      next.delete(currentEntry.key);
      return next;
    });

    const isGrad = !feedback.usedHint && currentEntry.sessionStage >= 3;
    const nextAction: AnswerFeedbackState['nextAction'] = feedback.usedHint
      ? 'hold'
      : isGrad
      ? 'graduate'
      : 'promote';
    const stageAfter: AdaptiveStage = feedback.usedHint
      ? currentEntry.sessionStage
      : isGrad
      ? 4
      : ((currentEntry.sessionStage + 1) as AdaptiveStage);

    onSyncItemMastery?.(currentEntry.item, {
      passed: true,
      mastered: isGrad,
      stageAfter,
    });

    setFeedback({
      ...feedback,
      correct: true,
      wasOverrideApplied: true,
      canOverride: false,
      nextAction,
      headline: isGrad
        ? 'Marked Correct · Mastered'
        : nextAction === 'promote'
        ? `Marked Correct · Saved Step ${stageAfter}`
        : 'Marked Correct',
      detail: isGrad
        ? 'Counted as recalled cleanly.'
        : 'Saved for your next practice session at the harder recall level.',
    });
  };

  // Stage 1: Pick Multiple Choice option
  const handlePickMcq = useCallback(
    (choice: string) => {
      if (!currentEntry || currentEntry.sessionStage !== 1 || feedback) return;
      studyTracker.pingActivity();
      const isRight = isMcqSelectionCorrect(choice, currentEntry.item.answer);
      setMcqPicked(choice);
      recordOutcomeAndShowFeedback({
        correct: isRight,
        usedHint: false,
        selectedChoice: choice,
      });
    },
    [currentEntry, feedback, recordOutcomeAndShowFeedback, studyTracker]
  );

  // Stage 2: Submit Key-Phrase Completion
  const handleSubmitKeyPhrase = (e?: FormEvent) => {
    e?.preventDefault();
    if (!currentEntry || currentEntry.sessionStage !== 2 || feedback) return;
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

  // Stage 3: Submit Free Recall Full Answer
  const handleSubmitFreeRecall = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!currentEntry || currentEntry.sessionStage !== 3 || feedback || checkingAi) return;
    studyTracker.pingActivity();
    const val = freeRecallText.trim();
    if (!val) return;

    const localOk = gradeFreeRecallLocal(val, currentEntry.item.answer);
    if (localOk) {
      recordOutcomeAndShowFeedback({
        correct: true,
        usedHint: hintRevealedCount > 0,
        typedTexts: [val],
      });
      return;
    }

    // If user imported personal BYOK API key and answer is multi-word, check semantic meaning with AI
    if (byokConfig?.apiKey && val.length >= 4) {
      setCheckingAi(true);
      try {
        const aiRes = await gradeAnswerViaVercelOrLocal(
          currentEntry.item.question,
          currentEntry.item.answer,
          val
        );
        setCheckingAi(false);
        recordOutcomeAndShowFeedback({
          correct: aiRes.correct,
          usedHint: hintRevealedCount > 0,
          typedTexts: [val],
          aiReason: aiRes.reason,
          canOverride: !aiRes.correct,
        });
        return;
      } catch {
        setCheckingAi(false);
      }
    }

    recordOutcomeAndShowFeedback({
      correct: false,
      usedHint: hintRevealedCount > 0,
      typedTexts: [val],
      canOverride: true,
    });
  };

  // Show hint helper for Stage 2 & 3
  const handleTriggerHint = () => {
    if (!currentEntry || feedback) return;
    studyTracker.pingActivity();
    const nextHintLevel = hintRevealedCount + 1;
    setHintRevealedCount(nextHintLevel);

    if (currentEntry.sessionStage === 2) {
      const blanks = currentEntry.keyPhraseChallenge.blanks;
      setPhraseInputs((prev) =>
        blanks.map((expected, idx) => {
          // Do not auto-type partial digits for numeric blanks (whole numbers must be recalled)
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
    } else if (currentEntry.sessionStage === 3) {
      freeRecallInputRef.current?.focus();
    }
  };

  // Reveal answer ("I don't know") cleanly without guessing
  const handleRevealGiveUp = () => {
    if (!currentEntry || feedback || checkingAi) return;
    studyTracker.pingActivity();
    recordOutcomeAndShowFeedback({
      correct: false,
      usedHint: false,
      typedTexts: currentEntry.sessionStage === 3 ? [freeRecallText] : phraseInputs,
      canOverride: false,
    });
  };

  // Skip current question for this session without affecting mastery or accuracy
  const handleSkipQuestion = useCallback(() => {
    if (!currentEntry || feedback || checkingAi) return;
    studyTracker.pingActivity();
    const rest = queue.slice(1);
    setSkippedCount((n) => n + 1);
    setMcqPicked(null);
    setFreeRecallText('');
    setHintRevealedCount(0);
    setFeedback(null);
    const nextEntry = rest[0];
    setPhraseInputs(
      nextEntry ? Array(Math.max(1, nextEntry.keyPhraseChallenge.blanks.length)).fill('') : []
    );
    cardStartTimeRef.current = Date.now();
    setQueue(rest);
    if (rest.length === 0) {
      setWaveComplete(true);
    }
  }, [currentEntry, feedback, checkingAi, queue, studyTracker]);

  // Keyboard shortcuts: 1-6 or A-F for MCQ, Enter to advance after feedback
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (waveComplete || !currentEntry) return;
      const target = e.target as HTMLElement | null;
      const inInput =
        target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);

      if (feedback) {
        if (e.key === 'Enter' || (e.key === ' ' && !inInput)) {
          e.preventDefault();
          handleAdvanceNext();
        }
        return;
      }

      if (currentEntry.sessionStage === 1 && !inInput) {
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
  }, [waveComplete, currentEntry, feedback, handleAdvanceNext, handlePickMcq]);

  const waveAccuracyPct = totalAttempts > 0 ? Math.round((correctAttempts / totalAttempts) * 100) : 100;
  const avgSec =
    latenciesMs.length > 0
      ? (latenciesMs.reduce((s, x) => s + x, 0) / latenciesMs.length / 1000).toFixed(1)
      : '0.0';

  return (
    <div className="min-h-0 flex-1 overflow-y-auto bg-[var(--bg)] px-4 py-5 sm:px-6">
      <div className="mx-auto max-w-3xl space-y-5">
        {/* Top Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={onClose}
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
                {leveledUpKeys.size}/{waveTotalItems} completed this session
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
            <div className="sd-seg" role="group" aria-label="Study mode">
              {(
                [
                  ['adaptive', 'Adaptive'],
                  ['cram', 'Cram All'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={filterMode === id}
                  onClick={() => {
                    setFilterMode(id);
                    startNewWave(id);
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
                    startNewWave(filterMode);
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
              <button
                type="button"
                onClick={() => setConfirmReset(true)}
                title="Reset mastery levels for this deck"
                className="sd-btn h-8 w-8 p-0 text-[var(--mute)] hover:text-[var(--ink)]"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}
          </div>
        </div>

        {/* Multi-Stage Progress Distribution Strip */}
        <div className="space-y-1.5">
          <div className="flex h-2 w-full overflow-hidden rounded-full bg-[var(--line)]">
            <div
              className="h-full bg-[var(--ok)] transition-[width] duration-300"
              style={{
                width: `${
                  waveTotalItems > 0
                    ? Math.round((leveledUpKeys.size / waveTotalItems) * 100)
                    : 100
                }%`,
              }}
            />
            {skippedCount > 0 && waveTotalItems > 0 && (
              <div
                className="h-full bg-[var(--mute)]/35 transition-[width] duration-300"
                style={{
                  width: `${Math.round((skippedCount / waveTotalItems) * 100)}%`,
                }}
              />
            )}
          </div>
          <div className="font-mono-num flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--mute)] tabular-nums">
            <span>
              Deck stages: {deckStats.s1} MCQ · {deckStats.s2} Key Phrase · {deckStats.s3} Type ·{' '}
              <strong className="text-[var(--ok)]">{deckStats.s4} Mastered</strong>
            </span>
            {!waveComplete && <span>{queue.length} left in session</span>}
          </div>
        </div>

        {/* Wave Complete / Empty State */}
        {waveComplete ? (
          <div className="sd-card space-y-5 p-7 text-center">
            <CheckCircle2 className="mx-auto h-10 w-10 text-[var(--ok)]" aria-hidden="true" />
            <div>
              <h3 className="font-display text-2xl font-extrabold text-[var(--ink)]">
                {allMastered
                  ? 'All Cards Mastered'
                  : waveTotalItems === 0
                  ? 'Everything Caught Up'
                  : 'Session Complete'}
              </h3>
              <p className="mt-1 text-xs text-[var(--mute)]">
                {allMastered
                  ? `You've mastered ${items.length === 1 ? 'this card' : `all ${items.length} cards`} in this deck.`
                  : waveTotalItems === 0
                  ? 'No cards to review right now. Start a Cram All session anytime to practice again.'
                  : `${skippedCount > 0 ? `${skippedCount} skipped · ` : ''}Your progress is saved — ${unmasteredCount} ${unmasteredCount === 1 ? 'card remains' : 'cards remain'} to master.`}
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
                    {leveledUpKeys.size}
                  </div>
                  <div className="text-[11px] text-[var(--mute)]">
                    Leveled Up{graduatedKeys.size > 0 ? ` (${graduatedKeys.size} mastered)` : ''}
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

            {lapsedItemsMap.size > 0 && (
              <div className="mx-auto max-w-lg rounded-xl border border-[var(--line)] bg-[var(--bg)] p-3.5 text-left">
                <div className="text-xs font-bold text-[var(--ink)]">
                  Needs Extra Reinforcement ({lapsedItemsMap.size})
                </div>
                <ul className="mt-2 space-y-1.5 text-xs">
                  {Array.from(lapsedItemsMap.values()).map((it) => (
                    <li key={it.id} className="flex flex-col gap-0.5 border-t border-[var(--line)]/50 pt-1.5 first:border-t-0 first:pt-0">
                      <span className="font-semibold text-[var(--ink)]">{renderRichInline(it.question, { hideHighlights: true })}</span>
                      <span className="text-[var(--ok)]">{renderRichInline(it.answer, { hideHighlights: true })}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className="flex flex-wrap justify-center gap-2.5 pt-1">
              {allMastered ? (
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
                      startNewWave('cram');
                    }}
                    className="sd-btn px-4 py-2.5 text-xs"
                  >
                    <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Review Again</span>
                  </button>
                </>
              ) : (
                <>
                  {remainingAfterWave > 0 ? (
                    <button
                      type="button"
                      onClick={() => startNewWave(filterMode)}
                      className="sd-btn-pri px-5 py-2.5 text-xs"
                    >
                      <span>
                        Continue ({Math.min(12, remainingAfterWave)}{' '}
                        {Math.min(12, remainingAfterWave) === 1 ? 'card' : 'cards'})
                      </span>
                      <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  ) : unmasteredCount > 0 ? (
                    <button
                      type="button"
                      onClick={() => startNewWave(filterMode === 'cram' ? 'cram' : 'adaptive')}
                      className="sd-btn-pri px-5 py-2.5 text-xs"
                    >
                      <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>
                        {waveTotalItems === 0 || (skippedCount > 0 && leveledUpKeys.size === 0)
                          ? `Practice Remaining (${Math.min(12, unmasteredCount)})`
                          : `Start Next Stage (${Math.min(12, unmasteredCount)} ${
                              Math.min(12, unmasteredCount) === 1 ? 'card' : 'cards'
                            })`}
                      </span>
                    </button>
                  ) : null}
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
                      : 'Study as Flashcards'}
                  </span>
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
          /* Active Question Stage Card */
          <div className="sd-card space-y-5 p-4 sm:space-y-6 sm:p-7">
            {/* Quiet Typographic Stage Header (zero pill enclosures) */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--line)] pb-3 text-xs">
              <div className="flex items-center gap-2 font-semibold text-[var(--e3)]">
                <Brain className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{STAGE_LABEL[currentEntry.sessionStage]}</span>
              </div>
              <div className="font-mono-num flex items-center gap-2 text-[var(--mute)] tabular-nums">
                <span>{renderRichInline(currentEntry.item.section, { hideHighlights: true })}</span>
                {currentEntry.attemptsInSession > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>Try {currentEntry.attemptsInSession + 1}</span>
                  </>
                )}
              </div>
            </div>

            {/* Question Stem */}
            <div>
              <h3 className="font-display text-xl font-bold leading-snug text-[var(--ink)] sm:text-2xl">
                {renderRichInline(currentEntry.item.question, { hideHighlights: true })}
              </h3>
            </div>

            {/* STAGE 1: MULTIPLE CHOICE (RECOGNITION) */}
            {currentEntry.sessionStage === 1 && (
              <div className="space-y-3">
                <div className="grid gap-2.5 sm:grid-cols-2">
                  {currentEntry.mcqChoices.map((choice, idx) => {
                    const isPicked = mcqPicked === choice;
                    const isRightOpt = isMcqSelectionCorrect(choice, currentEntry.item.answer);
                    let cls =
                      'border-[var(--line)] bg-[var(--bg)] hover:border-[var(--e3)] text-[var(--ink)]';
                    if (feedback) {
                      if (isRightOpt) {
                        cls =
                          'border-[var(--ok)] bg-[color-mix(in_srgb,var(--ok)_12%,var(--card))] text-[var(--ink)]';
                      } else if (isPicked && !isRightOpt) {
                        cls =
                          'border-[var(--bad)] bg-[color-mix(in_srgb,var(--bad)_12%,var(--card))] text-[var(--bad)]';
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
                        className={`flex min-h-[52px] cursor-pointer items-center gap-3 rounded-xl border p-3.5 text-left text-sm font-medium transition-colors ${cls}`}
                      >
                        <span
                          className={`font-mono-num flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border text-xs font-bold ${
                            feedback && isRightOpt
                              ? 'border-[var(--ok)] bg-[var(--ok)] text-white'
                              : feedback && isPicked && !isRightOpt
                              ? 'border-[var(--bad)] bg-[var(--bad)] text-white'
                              : 'border-[var(--line)] bg-[var(--card)] text-[var(--mute)]'
                          }`}
                        >
                          {String.fromCharCode(65 + idx)}
                        </span>
                        <span className="flex-1 leading-snug">{renderRichInline(choice, { hideHighlights: true })}</span>
                        {feedback && isRightOpt && (
                          <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--ok)]" aria-hidden="true" />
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

            {/* STAGE 2: FILL IN THE BLANK (ACTIVE RECALL WITH WORD-COUNT UNDERSCORES) */}
            {currentEntry.sessionStage === 2 && (
              <form onSubmit={handleSubmitKeyPhrase} className="space-y-4">
                {currentEntry.keyPhraseChallenge.mode === 'phrase-cloze' ? (
                  <div className="space-y-2 rounded-xl border border-[var(--line)] bg-[var(--bg)] p-4">
                    <div className="text-base leading-loose text-[var(--ink)] sm:text-lg">
                      {currentEntry.keyPhraseChallenge.segments.map((seg, idx) => {
                        if (!seg.isBlank) {
                          return <span key={idx}>{renderRichInline(seg.text, { hideHighlights: true })}</span>;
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
                  /* Single-word / Formula / Whole-number active recall (underscores show word count only) */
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

            {/* STAGE 3: TYPE FULL ANSWER (FREE RECALL) */}
            {currentEntry.sessionStage === 3 && (
              <form onSubmit={(e) => void handleSubmitFreeRecall(e)} className="space-y-4">
                <div className="space-y-2">
                  <textarea
                    ref={freeRecallInputRef}
                    rows={2}
                    disabled={Boolean(feedback) || checkingAi}
                    value={freeRecallText}
                    onChange={(e) => {
                      studyTracker.pingActivity();
                      setFreeRecallText(e.target.value);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        void handleSubmitFreeRecall();
                      }
                    }}
                    placeholder="Type the answer from memory (Enter to check)…"
                    className="sd-input text-sm font-medium leading-relaxed"
                  />
                  {hintRevealedCount > 0 && !feedback && (
                    <p className="font-mono-num text-xs tracking-wide text-[var(--mute)]">
                      Hint: {hintWordMask(currentEntry.item.answer)}
                    </p>
                  )}
                </div>

                {!feedback && (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={handleTriggerHint}
                        className="sd-btn px-3 py-2 text-xs"
                      >
                        <HelpCircle className="h-3.5 w-3.5 text-[var(--e2)]" aria-hidden="true" />
                        <span>Hint</span>
                      </button>
                      <button
                        type="button"
                        onClick={handleRevealGiveUp}
                        className="sd-btn px-3 py-2 text-xs text-[var(--mute)]"
                      >
                        <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Show Answer</span>
                      </button>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={checkingAi}
                        onClick={handleSkipQuestion}
                        title="Skip this question without affecting your mastery"
                        className="sd-btn px-3 py-2 text-xs text-[var(--mute)] hover:text-[var(--ink)] whitespace-nowrap disabled:opacity-45"
                      >
                        <span>Skip</span>
                        <SkipForward className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                      <button
                        type="submit"
                        disabled={!freeRecallText.trim() || checkingAi}
                        className="sd-btn-pri px-5 py-2 text-xs disabled:opacity-45"
                      >
                        {checkingAi ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                        ) : (
                          <Check className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        <span>{checkingAi ? 'Checking…' : 'Check Answer'}</span>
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
                className={`space-y-3 rounded-xl border p-4 ${
                  feedback.correct
                    ? 'border-[var(--ok)]/50 bg-[color-mix(in_srgb,var(--ok)_9%,var(--card))]'
                    : 'border-[var(--bad)]/50 bg-[color-mix(in_srgb,var(--bad)_8%,var(--card))]'
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex items-start gap-2.5">
                    {feedback.correct ? (
                      <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-[var(--ok)]" aria-hidden="true" />
                    ) : (
                      <XCircle className="mt-0.5 h-5 w-5 shrink-0 text-[var(--bad)]" aria-hidden="true" />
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
                      {feedback.aiReason && (
                        <p className="mt-1 text-xs font-medium text-[var(--ink)]">{feedback.aiReason}</p>
                      )}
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
                      <span>Continue</span>
                      <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>

                {(!feedback.correct || currentEntry.sessionStage >= 2) && (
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
        ) : null}
      </div>
    </div>
  );
}
