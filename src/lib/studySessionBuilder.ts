import {
  AdaptiveMemoryRecord,
  AdaptiveQueueItem,
  AdaptiveStage,
  computeMasteryScore,
  computeRetrievability,
  extractKeyPhraseChallenge,
  findAdaptiveRecord,
  KeyPhraseChallenge,
  loadAdaptiveMemoryMap,
  PracticeItemInput,
  resolveCurrentStage,
} from './adaptivePractice';
import { stripInlineRichTags } from './inlineRichText';
import { MonsterArchetypeId } from './monsterAssets';
import { buildMcqChoices, cryptoShuffle } from './quizMcq';

export type StudySessionStyle = 'varied' | 'deep' | 'challenge' | 'mcq-only';

export type StudyActivityFormat =
  | 'flashcard'
  | 'mcq'
  | 'blank'
  | 'typed'
  | 'monster';

export interface StudySessionEntry extends AdaptiveQueueItem {
  format: StudyActivityFormat;
  supportedFormats: StudyActivityFormat[];
  monsterArchetypeId?: MonsterArchetypeId;
  monsterAttackFormat?: 'mcq' | 'blank' | 'typed';
  isFollowUpVerification?: boolean;
}

export interface StudySessionPlan {
  style: StudySessionStyle;
  queue: StudySessionEntry[];
  remainingItemCount: number;
  availableFormats: StudyActivityFormat[];
  summary: {
    totalCandidates: number;
    dueCount: number;
    weakCount: number;
    masteredCount: number;
    formatBreakdown: Record<StudyActivityFormat, number>;
  };
}

export const SESSION_STYLE_META: Record<
  StudySessionStyle,
  {
    id: StudySessionStyle;
    label: string;
    shortDesc: string;
  }
> = {
  varied: {
    id: 'varied',
    label: 'Varied',
    shortDesc: 'Alternates automatically across available recall, choice & challenge formats',
  },
  deep: {
    id: 'deep',
    label: 'Deep Understanding',
    shortDesc: 'Targets weaker concepts and re-tests them across different question formats',
  },
  challenge: {
    id: 'challenge',
    label: 'Challenge',
    shortDesc: 'Prioritises difficult & previously missed items using no-choice recall',
  },
  'mcq-only': {
    id: 'mcq-only',
    label: 'Pure MCQ',
    shortDesc: 'Multiple Choice only, strictly using your inputted MCQ choices & distractors',
  },
};

export const ACTIVITY_FORMAT_LABEL: Record<StudyActivityFormat, string> = {
  flashcard: 'Flashcard Recall',
  mcq: 'Multiple Choice',
  blank: 'Fill in the Blank',
  typed: 'Typed Recall',
  monster: 'Monster Challenge',
};

const MONSTER_POOL: MonsterArchetypeId[] = [
  'slime',
  'imp',
  'golem',
  'stalker',
  'drake',
  'titan',
];

function cleanPlainText(raw: string): string {
  return stripInlineRichTags(String(raw || ''))
    .replace(/\s+/g, ' ')
    .trim();
}

export function detectSupportedFormats(params: {
  item: PracticeItemInput;
  mcqChoices: string[];
  hasAuthoredMcq: boolean;
  deckHasAuthoredMcqs: boolean;
  distinctPoolAnswerCount: number;
  challenge: KeyPhraseChallenge;
  poolSize: number;
  allowMonster: boolean;
}): StudyActivityFormat[] {
  const {
    item,
    mcqChoices,
    hasAuthoredMcq,
    deckHasAuthoredMcqs,
    distinctPoolAnswerCount,
    challenge,
    poolSize,
    allowMonster,
  } = params;
  const plainAnswer = cleanPlainText(item.answer);
  const words = plainAnswer ? plainAnswer.split(/\s+/).filter(Boolean) : [];
  const formats: StudyActivityFormat[] = [];

  // Flashcard recall requires genuine flashcard origin (or explicit Leitner card metadata)
  if (Boolean(item.flashcardId) || typeof item.flashcardBox === 'number') {
    if (plainAnswer.length > 0) {
      formats.push('flashcard');
    }
  }

  // Strictly honor authored MCQ options/distractors when provided;
  // for non-authored cards, never mix synthetic MCQs when deck already has authored MCQs,
  // and never invent generic filler distractors on tiny decks (< 4 real distinct pool answers).
  if (hasAuthoredMcq && mcqChoices.length >= 2) {
    formats.push('mcq');
  } else if (!deckHasAuthoredMcqs && distinctPoolAnswerCount >= 4 && mcqChoices.length >= 2) {
    formats.push('mcq');
  }

  // Fill-in-the-blank ONLY when the answer actually contains highlighted word(s)
  if (challenge.blanks.length > 0) {
    formats.push('blank');
  }

  // Typed free recall only for concise answers (1..10 words, <= 85 chars)
  if (
    plainAnswer.length >= 1 &&
    plainAnswer.length <= 85 &&
    words.length >= 1 &&
    words.length <= 10 &&
    !/\n/.test(String(item.answer || '').trim())
  ) {
    formats.push('typed');
  }

  // Monster Challenge checkpoint when deck/subject has >= 4 items and at least one gradable answer format
  const hasMcq = formats.includes('mcq');
  const hasBlank = formats.includes('blank');
  const hasTyped = formats.includes('typed');
  if (allowMonster && poolSize >= 4 && (hasMcq || hasBlank || hasTyped)) {
    formats.push('monster');
  }

  // Safety fallback if none matched (e.g. single long non-highlighted card without authored MCQ)
  if (formats.length === 0) {
    if (mcqChoices.length >= 2 && (hasAuthoredMcq || distinctPoolAnswerCount >= 4)) {
      formats.push('mcq');
    } else if (plainAnswer.length > 0) {
      formats.push('flashcard');
    }
  }

  return formats;
}

function pickBestMonsterAttackFormat(
  supported: StudyActivityFormat[],
  style: StudySessionStyle
): 'mcq' | 'blank' | 'typed' {
  const hasTyped = supported.includes('typed');
  const hasBlank = supported.includes('blank');
  const hasMcq = supported.includes('mcq');

  if (style === 'challenge') {
    if (hasTyped) return 'typed';
    if (hasBlank) return 'blank';
    if (hasMcq) return 'mcq';
  }
  if (style === 'deep') {
    if (hasBlank) return 'blank';
    if (hasTyped) return 'typed';
    if (hasMcq) return 'mcq';
  }
  if (hasMcq) return 'mcq';
  if (hasBlank) return 'blank';
  return 'typed';
}

function pickFormatWithoutBackToBack(
  supported: StudyActivityFormat[],
  preferredOrder: StudyActivityFormat[],
  prevFormat: StudyActivityFormat | null,
  recentFormats: StudyActivityFormat[],
  allowMonsterNow: boolean
): StudyActivityFormat {
  const eligible = supported.filter((fmt) => fmt !== 'monster' || allowMonsterNow);
  const candidates = eligible.length > 0 ? eligible : supported;

  const prioritized = preferredOrder.filter((f) => candidates.includes(f));
  for (const f of candidates) {
    if (!prioritized.includes(f)) prioritized.push(f);
  }

  const lastTwo = recentFormats.slice(-2);
  const varied = prioritized.find(
    (f) => f !== prevFormat && lastTwo.filter((x) => x === f).length === 0
  );
  if (varied) return varied;

  const nonRepeat = prioritized.find((f) => f !== prevFormat);
  if (nonRepeat) return nonRepeat;

  return prioritized[0];
}

function interleaveSections<T extends { item: PracticeItemInput }>(list: T[]): T[] {
  if (list.length <= 2) return list;
  const buckets = new Map<string, T[]>();
  for (const entry of list) {
    const key = (entry.item.section || 'General').trim().toLowerCase();
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key)!.push(entry);
  }
  const queues = Array.from(buckets.values());
  const out: T[] = [];
  while (queues.some((q) => q.length > 0)) {
    for (const q of queues) {
      const next = q.shift();
      if (next) out.push(next);
    }
  }
  return out;
}

interface CandidateMeta {
  item: PracticeItemInput;
  key: string;
  rec: AdaptiveMemoryRecord | undefined;
  stage: AdaptiveStage;
  score: number;
  retrievability: number;
  isDue: boolean;
  isWeak: boolean;
  isHard: boolean;
  hasAuthoredMcq: boolean;
  mcqChoices: string[];
  challenge: KeyPhraseChallenge;
  supportedFormats: StudyActivityFormat[];
  baseUrgency: number;
}

export function buildVariedStudySession(
  allItems: PracticeItemInput[],
  options?: {
    style?: StudySessionStyle;
    filterMode?: 'adaptive' | 'cram';
    waveSize?: number;
    memoryMap?: Record<string, AdaptiveMemoryRecord>;
    nowMs?: number;
  }
): StudySessionPlan {
  const style: StudySessionStyle = options?.style || 'varied';
  const filterMode = options?.filterMode || 'adaptive';
  const waveSize = options?.waveSize ?? (style === 'deep' ? 10 : 12);
  const now = options?.nowMs ?? Date.now();
  const memoryMap = options?.memoryMap || loadAdaptiveMemoryMap();

  const choicePool = allItems.map((it) => ({
    question: it.question,
    answer: it.answer,
    section: it.section,
    options: it.options,
  }));
  const indexById = new Map<string, number>();
  allItems.forEach((it, i) => indexById.set(it.id, i));

  const deckHasAuthoredMcqs = allItems.some(
    (it) => Array.isArray(it.options) && it.options.filter((o) => String(o || '').trim()).length >= 2
  );
  const distinctPoolAnswerCount = new Set(
    allItems.map((it) => cleanPlainText(it.answer).toLowerCase()).filter(Boolean)
  ).size;

  let dueCount = 0;
  let weakCount = 0;
  let masteredCount = 0;
  const availableFormatSet = new Set<StudyActivityFormat>();

  const candidates: CandidateMeta[] = allItems.map((item, rawIdx) => {
    const { key, rec } = findAdaptiveRecord(item, memoryMap);
    const stage = resolveCurrentStage(item, memoryMap);
    const score = computeMasteryScore(rec, item.flashcardBox);
    const r = computeRetrievability(rec, now);
    const isDue = rec
      ? rec.nextDueAt <= now
      : typeof item.flashcardDueAt === 'number'
      ? item.flashcardDueAt <= now
      : stage < 4;
    const isWeak =
      stage < 4 &&
      (score < 65 ||
        (rec?.lapses || 0) > 0 ||
        (typeof item.flashcardBox === 'number' && item.flashcardBox <= 2) ||
        rec?.lastResult === 'wrong');
    const difficulty = rec?.difficulty ?? 0.45;
    const isHard =
      difficulty >= 0.5 ||
      (rec?.lapses || 0) > 0 ||
      rec?.lastResult === 'wrong' ||
      score < 55;

    if (isDue || stage < 4) dueCount += 1;
    if (isWeak) weakCount += 1;
    if (stage >= 4) masteredCount += 1;

    const poolIdx = indexById.get(item.id) ?? rawIdx;
    const authoredOpts = Array.isArray(item.options)
      ? item.options.map((o) => String(o || '').trim()).filter(Boolean)
      : [];
    const hasAuthoredMcq = authoredOpts.length >= 2;
    const mcqChoices = hasAuthoredMcq
      ? cryptoShuffle(authoredOpts)
      : buildMcqChoices(choicePool, poolIdx);

    // Strictly blank out only explicitly highlighted words for Fill in the Blank
    const challenge = extractKeyPhraseChallenge(item.answer, { highlightedOnly: true });

    const supportedFormats = detectSupportedFormats({
      item,
      mcqChoices,
      hasAuthoredMcq,
      deckHasAuthoredMcqs,
      distinctPoolAnswerCount,
      challenge,
      poolSize: allItems.length,
      allowMonster: style !== 'deep' && style !== 'mcq-only',
    });

    for (const fmt of supportedFormats) {
      availableFormatSet.add(fmt);
    }

    const baseUrgency =
      (stage < 4 ? 10 : 0) +
      (isDue ? 5.5 : 0) +
      (1 - r) * 4.5 +
      (rec?.lapses || 0) * 1.8 +
      (rec?.lastResult === 'wrong' ? 3.5 : 0);

    return {
      item,
      key,
      rec,
      stage,
      score,
      retrievability: r,
      isDue,
      isWeak,
      isHard,
      hasAuthoredMcq,
      mcqChoices,
      challenge,
      supportedFormats,
      baseUrgency,
    };
  });

  // Filter eligible items based on filterMode & style
  let pool =
    filterMode === 'cram'
      ? candidates
      : candidates.filter((c) => c.stage < 4 || c.isDue);

  if (style === 'mcq-only') {
    pool = pool.filter((c) => c.supportedFormats.includes('mcq'));
    if (filterMode === 'adaptive' && pool.length === 0) {
      pool = candidates.filter((c) => c.supportedFormats.includes('mcq'));
    }
  } else if (filterMode === 'adaptive' && pool.length === 0 && style !== 'varied') {
    pool = candidates;
  }

  let selected: CandidateMeta[] = [];
  let remainingItemCount = 0;

  if (style === 'deep') {
    const deepSorted = cryptoShuffle(pool).sort((a, b) => {
      const aDeep =
        (a.isWeak ? 20 : 0) +
        (100 - a.score) * 0.25 +
        (a.rec?.lapses || 0) * 4 +
        (a.isDue ? 4 : 0) +
        (1 - a.retrievability) * 3;
      const bDeep =
        (b.isWeak ? 20 : 0) +
        (100 - b.score) * 0.25 +
        (b.rec?.lapses || 0) * 4 +
        (b.isDue ? 4 : 0) +
        (1 - b.retrievability) * 3;
      return bDeep - aDeep;
    });
    const maxUnique = Math.min(waveSize >= 8 ? 7 : waveSize, deepSorted.length);
    selected = interleaveSections(deepSorted.slice(0, maxUnique));
    remainingItemCount = Math.max(0, deepSorted.length - selected.length);
  } else if (style === 'challenge') {
    const challengeSorted = cryptoShuffle(pool).sort((a, b) => {
      const aDiff =
        (a.rec?.difficulty ?? 0.45) * 14 +
        (a.rec?.lapses || 0) * 4.5 +
        (a.rec?.lastResult === 'wrong' ? 8 : 0) +
        (100 - a.score) * 0.14 +
        (a.isDue ? 3 : 0);
      const bDiff =
        (b.rec?.difficulty ?? 0.45) * 14 +
        (b.rec?.lapses || 0) * 4.5 +
        (b.rec?.lastResult === 'wrong' ? 8 : 0) +
        (100 - b.score) * 0.14 +
        (b.isDue ? 3 : 0);
      return bDiff - aDiff;
    });
    const maxCount = Math.min(waveSize, challengeSorted.length);
    selected = interleaveSections(challengeSorted.slice(0, maxCount));
    remainingItemCount = Math.max(0, challengeSorted.length - selected.length);
  } else if (style === 'mcq-only') {
    const mcqSorted = cryptoShuffle(pool).sort((a, b) => {
      if (a.hasAuthoredMcq !== b.hasAuthoredMcq) {
        return a.hasAuthoredMcq ? -1 : 1;
      }
      return b.baseUrgency - a.baseUrgency;
    });
    const maxCount =
      filterMode === 'cram' && mcqSorted.length <= 15
        ? mcqSorted.length
        : Math.min(waveSize, mcqSorted.length);
    selected = interleaveSections(mcqSorted.slice(0, maxCount));
    remainingItemCount = Math.max(0, mcqSorted.length - selected.length);
  } else {
    const variedSorted = cryptoShuffle(pool).sort((a, b) => b.baseUrgency - a.baseUrgency);
    const maxCount =
      filterMode === 'cram' && variedSorted.length <= 15
        ? variedSorted.length
        : Math.min(waveSize, variedSorted.length);
    selected = interleaveSections(variedSorted.slice(0, maxCount));
    remainingItemCount = Math.max(0, variedSorted.length - selected.length);
  }

  const queue: StudySessionEntry[] = [];
  const recentFormats: StudyActivityFormat[] = [];
  let monsterUsed = 0;
  const maxMonsters =
    style === 'mcq-only' || style === 'deep'
      ? 0
      : allItems.length >= 4 && selected.length >= 4
      ? style === 'challenge'
        ? 2
        : 1
      : 0;

  const monsterTargetIndices = new Set<number>();
  if (maxMonsters === 1 && selected.length >= 4) {
    monsterTargetIndices.add(Math.min(selected.length - 1, Math.floor(selected.length * 0.68)));
  } else if (maxMonsters === 2 && selected.length >= 5) {
    monsterTargetIndices.add(Math.floor(selected.length * 0.45));
    monsterTargetIndices.add(Math.min(selected.length - 1, Math.floor(selected.length * 0.85)));
  }

  const pickMonsterArchetype = (idx: number, diff: number): MonsterArchetypeId => {
    if (style === 'challenge' || diff >= 0.65) {
      return idx % 2 === 0 ? 'drake' : 'titan';
    }
    return MONSTER_POOL[idx % MONSTER_POOL.length];
  };

  selected.forEach((cand, idx) => {
    if (style === 'mcq-only') {
      queue.push({
        item: cand.item,
        key: cand.key,
        sessionStage: 1,
        mcqChoices: cand.mcqChoices,
        keyPhraseChallenge: cand.challenge,
        attemptsInSession: 0,
        missedInSession: false,
        format: 'mcq',
        supportedFormats: ['mcq'],
      });
      return;
    }

    const prevFormat = queue.length > 0 ? queue[queue.length - 1].format : null;
    const progressRatio = selected.length > 1 ? idx / (selected.length - 1) : 0;
    const allowMonsterHere = monsterTargetIndices.has(idx) && monsterUsed < maxMonsters;

    let preferredOrder: StudyActivityFormat[];

    if (style === 'challenge') {
      preferredOrder = allowMonsterHere
        ? ['monster', 'typed', 'blank', 'flashcard', 'mcq']
        : cand.stage >= 2 || cand.score >= 40
        ? ['typed', 'blank', 'flashcard', 'mcq']
        : ['blank', 'typed', 'flashcard', 'mcq'];
    } else if (style === 'deep') {
      preferredOrder =
        cand.stage <= 1
          ? ['flashcard', 'mcq', 'blank', 'typed']
          : progressRatio < 0.4
          ? ['flashcard', 'blank', 'mcq', 'typed']
          : ['blank', 'typed', 'flashcard', 'mcq'];
    } else {
      if (allowMonsterHere) {
        preferredOrder = ['monster', 'blank', 'typed', 'mcq', 'flashcard'];
      } else if (idx === 0) {
        preferredOrder =
          cand.stage >= 2
            ? ['flashcard', 'blank', 'mcq', 'typed']
            : ['flashcard', 'mcq', 'blank', 'typed'];
      } else if (progressRatio < 0.4) {
        preferredOrder = ['mcq', 'flashcard', 'blank', 'typed'];
      } else if (progressRatio < 0.78) {
        preferredOrder = ['blank', 'typed', 'flashcard', 'mcq'];
      } else {
        preferredOrder = ['typed', 'blank', 'flashcard', 'mcq'];
      }
    }

    const chosenFormat = pickFormatWithoutBackToBack(
      cand.supportedFormats,
      preferredOrder,
      prevFormat,
      recentFormats,
      allowMonsterHere
    );

    if (chosenFormat === 'monster') monsterUsed += 1;
    recentFormats.push(chosenFormat);

    const attackFormat =
      chosenFormat === 'monster'
        ? pickBestMonsterAttackFormat(cand.supportedFormats, style)
        : undefined;

    const sessionStage: AdaptiveStage =
      chosenFormat === 'typed' || attackFormat === 'typed'
        ? 3
        : chosenFormat === 'blank' || attackFormat === 'blank'
        ? 2
        : 1;

    queue.push({
      item: cand.item,
      key: cand.key,
      sessionStage,
      mcqChoices: cand.mcqChoices,
      keyPhraseChallenge: cand.challenge,
      attemptsInSession: 0,
      missedInSession: false,
      format: chosenFormat,
      supportedFormats: cand.supportedFormats,
      ...(chosenFormat === 'monster'
        ? {
            monsterArchetypeId: pickMonsterArchetype(idx, cand.rec?.difficulty ?? 0.45),
            monsterAttackFormat: attackFormat,
          }
        : {}),
    });
  });

  // For Deep Understanding: schedule cross-format verification passes for top 2..3 weakest multi-format items
  if (style === 'deep' && queue.length >= 2) {
    const baseEntries = [...queue];
    const followUpCandidates = baseEntries.filter(
      (entry) => entry.supportedFormats.filter((f) => f !== 'monster').length >= 2
    );
    const maxFollowUps = Math.min(3, Math.max(1, Math.floor(baseEntries.length / 2)), followUpCandidates.length);
    const chosenFollowUps = followUpCandidates.slice(0, maxFollowUps);

    chosenFollowUps.forEach((orig, fIdx) => {
      const nonMonsterFormats: StudyActivityFormat[] = orig.supportedFormats.filter(
        (f): f is StudyActivityFormat => f !== 'monster'
      );
      const altCandidates: StudyActivityFormat[] = nonMonsterFormats.filter(
        (f) => f !== orig.format
      );
      if (altCandidates.length === 0) return;

      const altOrder: StudyActivityFormat[] = ['typed', 'blank', 'mcq', 'flashcard'];
      const preferredAlt = altOrder.find((f) => altCandidates.includes(f)) || altCandidates[0];

      const origPos = queue.findIndex((q) => q.key === orig.key && !q.isFollowUpVerification);
      const minInsertPos = origPos >= 0 ? Math.min(queue.length, origPos + 3 + fIdx) : queue.length;
      let insertPos = Math.min(queue.length, minInsertPos);
      while (
        insertPos < queue.length &&
        (queue[insertPos - 1]?.format === preferredAlt || queue[insertPos]?.format === preferredAlt)
      ) {
        insertPos += 1;
      }

      const prevFmt = queue[insertPos - 1]?.format ?? null;
      const nextFmt = queue[insertPos]?.format ?? null;
      const finalAlt =
        preferredAlt !== prevFmt && preferredAlt !== nextFmt
          ? preferredAlt
          : altCandidates.find((f) => f !== prevFmt && f !== nextFmt) ||
            altCandidates.find((f) => f !== prevFmt) ||
            preferredAlt;

      const verifyStage: AdaptiveStage =
        finalAlt === 'typed' ? 3 : finalAlt === 'blank' ? 2 : 1;

      queue.splice(insertPos, 0, {
        ...orig,
        sessionStage: verifyStage,
        format: finalAlt,
        isFollowUpVerification: true,
        attemptsInSession: 0,
        missedInSession: false,
      });
    });
  }

  // Final anti-repetition smoothing pass (skipped for pure mcq-only)
  if (style !== 'mcq-only') {
    for (let i = 1; i < queue.length; i++) {
      const cur = queue[i];
      const prev = queue[i - 1];
      if (cur.format === prev.format && cur.format !== 'monster') {
        const nextFmt = queue[i + 1]?.format ?? null;
        const alt =
          cur.supportedFormats.find(
            (f) => f !== 'monster' && f !== prev.format && f !== nextFmt
          ) || cur.supportedFormats.find((f) => f !== 'monster' && f !== prev.format);
        if (alt) {
          cur.format = alt;
          cur.sessionStage = alt === 'typed' ? 3 : alt === 'blank' ? 2 : 1;
        }
      }
    }
  }

  const formatBreakdown: Record<StudyActivityFormat, number> = {
    flashcard: 0,
    mcq: 0,
    blank: 0,
    typed: 0,
    monster: 0,
  };
  for (const q of queue) {
    formatBreakdown[q.format] += 1;
  }

  return {
    style,
    queue,
    remainingItemCount,
    availableFormats: Array.from(availableFormatSet),
    summary: {
      totalCandidates: candidates.length,
      dueCount,
      weakCount,
      masteredCount,
      formatBreakdown,
    },
  };
}

export function pickRecoveryFormatForEntry(
  entry: StudySessionEntry,
  prevFormat: StudyActivityFormat | null,
  style: StudySessionStyle
): StudyActivityFormat {
  if (style === 'mcq-only') return 'mcq';
  const nonMonster: StudyActivityFormat[] = entry.supportedFormats.filter(
    (f): f is StudyActivityFormat => f !== 'monster'
  );
  const stepBackOrder: StudyActivityFormat[] =
    style === 'challenge'
      ? ['blank', 'flashcard', 'mcq', 'typed']
      : ['flashcard', 'mcq', 'blank', 'typed'];

  const alt = stepBackOrder.find(
    (f) => nonMonster.includes(f) && f !== entry.format && f !== prevFormat
  );
  if (alt) return alt;

  const fallback = stepBackOrder.find(
    (f) => nonMonster.includes(f) && f !== prevFormat
  );
  return fallback || nonMonster[0] || entry.format;
}

export interface NextQueueStepInfo {
  isRoundComplete: boolean;
  nextFormat: StudyActivityFormat | null;
  label: string;
}

/**
 * Computes the exact next card / activity the player will display after pressing Continue,
 * matching handleAdvanceNext + reinsertWithMicroSpacing 1:1.
 */
export function describeNextQueueStep(
  queue: StudySessionEntry[],
  nextAction: 'promote' | 'hold' | 'demote' | 'graduate',
  style: StudySessionStyle
): NextQueueStepInfo {
  const currentEntry = queue[0];
  if (!currentEntry) {
    return { isRoundComplete: true, nextFormat: null, label: 'Round Complete' };
  }

  const nextEntry = queue[1];
  if (nextEntry) {
    return {
      isRoundComplete: false,
      nextFormat: nextEntry.format,
      label: ACTIVITY_FORMAT_LABEL[nextEntry.format],
    };
  }

  const needsReverifyAfterLapse =
    nextAction === 'promote' &&
    currentEntry.missedInSession &&
    currentEntry.attemptsInSession < 4;

  const staysInQueue =
    nextAction === 'demote' || nextAction === 'hold' || needsReverifyAfterLapse;

  if (!staysInQueue) {
    return { isRoundComplete: true, nextFormat: null, label: 'Round Complete' };
  }

  const recoveryFormat = pickRecoveryFormatForEntry(currentEntry, null, style);
  return {
    isRoundComplete: false,
    nextFormat: recoveryFormat,
    label: ACTIVITY_FORMAT_LABEL[recoveryFormat],
  };
}

