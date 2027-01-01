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

/** Maximum total attempts allowed for a single item inside one sitting (1 initial + 1 spaced retry). */
export const MAX_SESSION_ATTEMPTS_PER_ITEM = 2;

/** Maximum times a missed flashcard can be re-queued inside the same flashcard round. */
export const MAX_FLASHCARD_SESSION_RETRIES = 1;

export type StudyActivityFormat =
  | 'flashcard'
  | 'mcq'
  | 'blank'
  | 'monster';

export interface StudySessionEntry extends AdaptiveQueueItem {
  format: StudyActivityFormat;
  supportedFormats: StudyActivityFormat[];
  monsterArchetypeId?: MonsterArchetypeId;
  monsterAttackFormat?: 'mcq' | 'blank';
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
    shortDesc: 'Prioritises difficult & previously missed items using key-phrase recall & boss fights',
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

const CONCEPT_STOP_WORDS = new Set([
  'the', 'and', 'for', 'that', 'this', 'with', 'from', 'what', 'which', 'when',
  'where', 'who', 'whom', 'whose', 'why', 'how', 'are', 'was', 'were', 'been',
  'being', 'have', 'has', 'had', 'does', 'did', 'into', 'about', 'over', 'after',
  'before', 'between', 'under', 'than', 'then', 'they', 'them', 'their', 'your',
  'our', 'its', 'can', 'could', 'would', 'should', 'will', 'define', 'explain',
  'describe', 'state', 'name', 'give', 'list', 'identify', 'meaning', 'term',
]);

export function normalizeConceptStemTokens(raw: string): string[] {
  const cleaned = cleanPlainText(raw)
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return [];
  return cleaned
    .split(' ')
    .filter((tok) => tok.length >= 2 && !CONCEPT_STOP_WORDS.has(tok));
}

function tokenJaccardSimilarity(a: string[], b: string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const setA = new Set(a);
  const setB = new Set(b);
  let intersection = 0;
  for (const tok of setA) {
    if (setB.has(tok)) intersection += 1;
  }
  const union = setA.size + setB.size - intersection;
  return union > 0 ? intersection / union : 0;
}

/**
 * Detects whether two study items test essentially the same question/concept so a single
 * session never asks near-identical cards back-to-back or in the same sitting.
 */
export function areNearDuplicateConcepts(
  a: Pick<PracticeItemInput, 'question' | 'answer'>,
  b: Pick<PracticeItemInput, 'question' | 'answer'>
): boolean {
  const qA = cleanPlainText(a.question).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const qB = cleanPlainText(b.question).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  if (!qA || !qB) return false;
  if (qA === qB) return true;

  const ansA = cleanPlainText(a.answer).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const ansB = cleanPlainText(b.answer).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

  const qTokensA = normalizeConceptStemTokens(a.question);
  const qTokensB = normalizeConceptStemTokens(b.question);
  const qSim = tokenJaccardSimilarity(qTokensA, qTokensB);

  const aTokensA = normalizeConceptStemTokens(a.answer);
  const aTokensB = normalizeConceptStemTokens(b.answer);
  const aSim = tokenJaccardSimilarity(aTokensA, aTokensB);

  // Near-identical question stems testing the exact same answer (e.g. "What is X?" vs "Explain what X is")
  if (qTokensA.length >= 3 && qTokensB.length >= 3 && qSim >= 0.8 && (ansA === ansB || aSim >= 0.5)) {
    return true;
  }

  // Same exact short concept prompt with nearly identical wording
  if (qTokensA.length >= 4 && qTokensB.length >= 4 && qSim >= 0.9) {
    return true;
  }

  // Different phrasing with identical substantive answer and substantial stem overlap
  if (ansA && ansA === ansB && qTokensA.length >= 3 && qTokensB.length >= 3 && qSim >= 0.65) {
    return true;
  }

  return false;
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

  // Monster Challenge checkpoint when deck/subject has >= 4 items and at least one gradable answer format
  const hasMcq = formats.includes('mcq');
  const hasBlank = formats.includes('blank');
  if (allowMonster && poolSize >= 4 && (hasMcq || hasBlank)) {
    formats.push('monster');
  }

  // Safety fallback if none matched (e.g. single non-highlighted card without authored MCQ)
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
): 'mcq' | 'blank' {
  const hasBlank = supported.includes('blank');
  const hasMcq = supported.includes('mcq');

  if (style === 'challenge' || style === 'deep') {
    if (hasBlank) return 'blank';
    if (hasMcq) return 'mcq';
  }
  if (hasMcq) return 'mcq';
  if (hasBlank) return 'blank';
  return 'mcq';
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
    const subj = (entry.item.subjectName || '').trim().toLowerCase();
    const sec = (entry.item.section || 'General').trim().toLowerCase();
    const key = subj ? `${subj}::${sec}` : sec;
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key)!.push(entry);
  }
  // Shuffle subject+section bucket order as well so repeated sessions do not start from the same group
  const queues = cryptoShuffle(Array.from(buckets.values()));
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
  isNewItem: boolean;
  hasMissedHistory: boolean;
  priorityTier: number;
  hasAuthoredMcq: boolean;
  mcqChoices: string[];
  challenge: KeyPhraseChallenge;
  supportedFormats: StudyActivityFormat[];
  baseUrgency: number;
}

function computePriorityTier(params: {
  stage: AdaptiveStage;
  isDue: boolean;
  isWeak: boolean;
  isNewItem: boolean;
  hasMissedHistory: boolean;
}): number {
  const { stage, isDue, isWeak, isNewItem, hasMissedHistory } = params;
  // 0: Overdue + weak/mistake-prone items (previously attempted)
  if (!isNewItem && isDue && isWeak) return 0;
  // 1: Currently due items (learning / active recall)
  if (!isNewItem && isDue && stage < 4) return 1;
  // 2: Previously missed or lapsed items needing extra retrieval
  if (hasMissedHistory && stage < 4) return 2;
  // 3: New or untested items
  if (isNewItem && stage < 4) return 3;
  // 4: In-progress learning items not yet due
  if (stage < 4) return 4;
  // 5: Mastered items due for spaced maintenance
  if (isDue) return 5;
  // 6: Mastered items not yet due (cram / review all)
  return 6;
}

function orderByTieredShuffle(
  pool: CandidateMeta[],
  tierOrder?: number[],
  withinTierWeight?: (c: CandidateMeta) => number
): CandidateMeta[] {
  const order = tierOrder || [0, 1, 2, 3, 4, 5, 6];
  const byTier = new Map<number, CandidateMeta[]>();
  for (const cand of pool) {
    const t = cand.priorityTier;
    if (!byTier.has(t)) byTier.set(t, []);
    byTier.get(t)!.push(cand);
  }
  const ordered: CandidateMeta[] = [];
  for (const t of order) {
    const bucket = byTier.get(t);
    if (!bucket || bucket.length === 0) continue;
    // Always Fisher-Yates shuffle inside each priority tier first
    let shuffled = cryptoShuffle(bucket);
    // Optional sub-grouping inside a tier preserves randomness among equally urgent items
    if (withinTierWeight) {
      const jittered = shuffled.map((item) => ({
        item,
        rank: withinTierWeight(item),
      }));
      jittered.sort((a, b) => b.rank - a.rank);
      shuffled = jittered.map((x) => x.item);
    }
    ordered.push(...interleaveSections(shuffled));
  }
  return ordered;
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
  const seenKeys = new Set<string>();
  const acceptedConceptItems: Array<Pick<PracticeItemInput, 'question' | 'answer'>> = [];

  const candidates: CandidateMeta[] = [];
  allItems.forEach((item, rawIdx) => {
    const { key, rec } = findAdaptiveRecord(item, memoryMap);
    // Guarantee no exact duplicate item appears inside the candidate pool for the same session
    if (seenKeys.has(key)) return;
    // Also filter out near-duplicate cards testing essentially the same question/concept
    if (acceptedConceptItems.some((existing) => areNearDuplicateConcepts(existing, item))) {
      return;
    }
    seenKeys.add(key);
    acceptedConceptItems.push({ question: item.question, answer: item.answer });

    const stage = resolveCurrentStage(item, memoryMap);
    const score = computeMasteryScore(rec, item.flashcardBox);
    const r = computeRetrievability(rec, now);
    const isDue = rec
      ? rec.nextDueAt <= now
      : typeof item.flashcardDueAt === 'number' && (item.flashcardReps || 0) > 0
      ? item.flashcardDueAt <= now
      : false;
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
    const repsTotal = (rec?.reps ?? 0) + (item.flashcardReps ?? 0);
    const isNewItem = !rec && repsTotal === 0;
    const hasMissedHistory =
      (rec?.lapses || 0) > 0 || (item.flashcardLapses || 0) > 0 || rec?.lastResult === 'wrong';
    const priorityTier = computePriorityTier({
      stage,
      isDue,
      isWeak,
      isNewItem,
      hasMissedHistory,
    });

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

    candidates.push({
      item,
      key,
      rec,
      stage,
      score,
      retrievability: r,
      isDue,
      isWeak,
      isHard,
      isNewItem,
      hasMissedHistory,
      priorityTier,
      hasAuthoredMcq,
      mcqChoices,
      challenge,
      supportedFormats,
      baseUrgency,
    });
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
    // Weak & overdue first, then lapsed, due, unseen, learning, mastered maintenance; randomized inside each tier
    const deepOrdered = orderByTieredShuffle(pool, [0, 2, 1, 3, 4, 5, 6]);
    const maxUnique = Math.min(waveSize >= 8 ? 7 : waveSize, deepOrdered.length);
    selected = deepOrdered.slice(0, maxUnique);
    remainingItemCount = Math.max(0, deepOrdered.length - selected.length);
  } else if (style === 'challenge') {
    // Overdue weak & previously missed first, with randomized order inside each tier
    const challengeOrdered = orderByTieredShuffle(pool, [0, 2, 1, 3, 4, 5, 6]);
    const maxCount = Math.min(waveSize, challengeOrdered.length);
    selected = challengeOrdered.slice(0, maxCount);
    remainingItemCount = Math.max(0, challengeOrdered.length - selected.length);
  } else if (style === 'mcq-only') {
    const mcqOrdered = orderByTieredShuffle(
      pool,
      [0, 1, 2, 3, 4, 5, 6],
      (c) => (c.hasAuthoredMcq ? 1 : 0)
    );
    const maxCount =
      filterMode === 'cram' && mcqOrdered.length <= 15
        ? mcqOrdered.length
        : Math.min(waveSize, mcqOrdered.length);
    selected = mcqOrdered.slice(0, maxCount);
    remainingItemCount = Math.max(0, mcqOrdered.length - selected.length);
  } else {
    const variedOrdered = orderByTieredShuffle(pool, [0, 1, 2, 3, 4, 5, 6]);
    const maxCount =
      filterMode === 'cram' && variedOrdered.length <= 15
        ? variedOrdered.length
        : Math.min(waveSize, variedOrdered.length);
    selected = variedOrdered.slice(0, maxCount);
    remainingItemCount = Math.max(0, variedOrdered.length - selected.length);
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
        ? ['monster', 'blank', 'flashcard', 'mcq']
        : ['blank', 'flashcard', 'mcq'];
    } else if (style === 'deep') {
      preferredOrder =
        cand.stage <= 1
          ? ['flashcard', 'mcq', 'blank']
          : progressRatio < 0.4
          ? ['flashcard', 'blank', 'mcq']
          : ['blank', 'flashcard', 'mcq'];
    } else {
      if (allowMonsterHere) {
        preferredOrder = ['monster', 'blank', 'mcq', 'flashcard'];
      } else if (idx === 0) {
        preferredOrder =
          cand.stage >= 2
            ? ['flashcard', 'blank', 'mcq']
            : ['flashcard', 'mcq', 'blank'];
      } else if (progressRatio < 0.45) {
        preferredOrder = ['mcq', 'flashcard', 'blank'];
      } else {
        preferredOrder = ['blank', 'flashcard', 'mcq'];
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
      chosenFormat === 'blank' || attackFormat === 'blank' ? 2 : 1;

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

  // Deep Understanding now targets weaker/lapsed concepts with stronger active-recall formats
  // WITHOUT duplicating the same card back into the same sitting. Each concept appears once
  // initially and can be re-queued at most once if answered incorrectly.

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
          cur.sessionStage = alt === 'blank' ? 2 : 1;
        }
      }
    }
  }

  const formatBreakdown: Record<StudyActivityFormat, number> = {
    flashcard: 0,
    mcq: 0,
    blank: 0,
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
      ? ['blank', 'flashcard', 'mcq']
      : ['flashcard', 'mcq', 'blank'];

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
 * Single source of truth determining whether a completed card stays in the current session queue.
 * - Any card recalled correctly (promote / graduate) or rated Hard / hinted (hold) exits immediately
 *   and relies on spaced repetition across future sessions rather than repeating in-session.
 * - A missed card (demote) gets at most one spaced retry inside the same sitting, and never
 *   loops immediately back-to-back when no other cards remain in the queue.
 */
export function shouldKeepEntryInSessionQueue(
  entry: Pick<StudySessionEntry, 'attemptsInSession'>,
  nextAction: 'promote' | 'hold' | 'demote' | 'graduate',
  remainingQueueLength: number
): boolean {
  if (nextAction !== 'demote') return false;
  if (entry.attemptsInSession >= MAX_SESSION_ATTEMPTS_PER_ITEM - 1) return false;
  if (remainingQueueLength <= 0) return false;
  return true;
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

  const staysInQueue = shouldKeepEntryInSessionQueue(
    currentEntry,
    nextAction,
    Math.max(0, queue.length - 1)
  );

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

