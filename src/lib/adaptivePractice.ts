import { stripInlineRichTags } from './inlineRichText';
import { buildMcqChoices, cryptoShuffle } from './quizMcq';
import { smartSemanticFallbackCheck, stemToken } from './quizGrader';

export type AdaptiveStage = 1 | 2 | 3 | 4;
// Stage 1 = Recognition (Multiple Choice)
// Stage 2 = Cued Recall (Complete Key Phrase / Scaffolded Fill-in)
// Stage 3 = Free Recall (Type Full Answer)
// Stage 4 = Mastered (Spaced Stability Verified)

export interface PracticeItemInput {
  id: string;
  question: string;
  answer: string;
  section: string;
  subjectName: string;
  subjectId: string;
  options?: string[];
  flashcardBox?: 1 | 2 | 3 | 4 | 5;
  flashcardDueAt?: number;
}

export interface AdaptiveMemoryRecord {
  key: string;
  stage: AdaptiveStage;
  stabilityHours: number;
  difficulty: number; // 0.15 .. 0.95 (FSRS-style difficulty estimate)
  streak: number;
  lapses: number;
  reps: number;
  lastSeenAt: number;
  nextDueAt: number;
  avgLatencyMs: number;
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
  letterCount?: number;
  firstLetter?: string;
}

export interface AdaptiveQueueItem {
  item: PracticeItemInput;
  key: string;
  sessionStage: AdaptiveStage; // 1 | 2 | 3 (graduated at 4)
  mcqChoices: string[];
  keyPhraseChallenge: KeyPhraseChallenge;
  attemptsInSession: number;
  missedInSession: boolean;
}

const STORAGE_KEY = 'studydeck_adaptive_v1';

const COMMON_FILLER = new Set([
  'the', 'a', 'an', 'of', 'in', 'on', 'at', 'to', 'for', 'and', 'or', 'by', 'is', 'are',
  'was', 'were', 'be', 'being', 'been', 'it', 'its', 'with', 'from', 'that', 'this',
  'these', 'those', 'as', 'into', 'between', 'which', 'who', 'what', 'when', 'where',
  'why', 'how', 'their', 'they', 'them', 'then', 'than', 'also', 'very', 'more', 'most',
  'some', 'such', 'because', 'due', 'so', 'thus', 'called', 'known', 'means', 'refers',
  'used', 'using', 'made', 'make', 'makes', 'have', 'has', 'had', 'can', 'could', 'would',
  'will', 'may', 'about', 'around', 'only', 'both', 'each', 'other', 'through', 'during',
]);

export function makeAdaptiveItemKey(subjectName: string, section: string, question: string): string {
  const s = (subjectName || 'general').trim().toLowerCase();
  const sec = (section || 'deck').trim().toLowerCase();
  const q = (question || '').trim().toLowerCase().replace(/\s+/g, ' ');
  return `${s}::${sec}::${q}`;
}

export function loadAdaptiveMemoryMap(): Record<string, AdaptiveMemoryRecord> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, AdaptiveMemoryRecord>) : {};
  } catch {
    return {};
  }
}

export function saveAdaptiveMemoryMap(map: Record<string, AdaptiveMemoryRecord>): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
}

export function resetAdaptiveDeckProgress(items: PracticeItemInput[]): void {
  const map = loadAdaptiveMemoryMap();
  for (const item of items) {
    const key = makeAdaptiveItemKey(item.subjectName, item.section, item.question);
    delete map[key];
  }
  saveAdaptiveMemoryMap(map);
}

/**
 * Computes FSRS power-law retrievability R(t) = (1 + t / (9 * S))^-1 in (0, 1].
 * Accurately models spaced long-tail memory decay; lower R => higher study urgency.
 */
export function computeRetrievability(rec: AdaptiveMemoryRecord | undefined, nowMs = Date.now()): number {
  if (!rec || !rec.lastSeenAt) return 0;
  const elapsedHours = Math.max(0.05, (nowMs - rec.lastSeenAt) / 3600000);
  const stability = Math.max(1, rec.stabilityHours || 6);
  return Math.pow(1 + elapsedHours / (9 * stability), -1);
}

/**
 * Updates memory stability, difficulty, and next stage using FSRS-calibrated spacing + retrieval effort:
 * - Successful unassisted recall gains more stability when retrievability had faded (desirable difficulty).
 * - Fast zero-lapse Stage 1 recognition can advance straight to Stage 2/3 cleanly.
 * - Assisted (hint) holds stage steady with modest stability gain.
 * - Lapse demotes stage by 1 (minimum 1), increases difficulty, and decays stability cleanly.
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
  }
): AdaptiveMemoryRecord {
  const now = Date.now();
  const baseDifficulty = prev?.difficulty ?? 0.45;
  const baseStability =
    prev?.stabilityHours ??
    (outcome.flashcardBox && outcome.flashcardBox >= 4 ? 72 : outcome.flashcardBox === 3 ? 24 : 4);

  const latencySec = Math.max(0.5, Math.min(45, outcome.latencyMs / 1000));
  const speedBonus = latencySec <= 3.5 ? 1.28 : latencySec <= 6 ? 1.14 : latencySec <= 13 ? 1.0 : 0.85;
  const prevR = prev ? computeRetrievability(prev, now) : 0.4;
  // Desirable difficulty: recalling an item near its threshold boosts memory trace up to +45%
  const desirableDifficultyBoost = 1 + Math.max(0, 1 - prevR) * 0.45;

  if (!outcome.correct) {
    const nextStage = Math.max(1, outcome.stageTested - 1) as AdaptiveStage;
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
      lastSeenAt: now,
      nextDueAt: now + 4 * 60 * 1000,
      avgLatencyMs: prev?.avgLatencyMs
        ? Math.round(prev.avgLatencyMs * 0.7 + outcome.latencyMs * 0.3)
        : outcome.latencyMs,
    };
  }

  if (outcome.usedHint) {
    const nextStability = Math.min(24 * 60, Math.max(2, baseStability * 1.25));
    return {
      key,
      stage: outcome.stageTested,
      stabilityHours: nextStability,
      difficulty: Math.min(0.95, baseDifficulty + 0.03),
      streak: prev?.streak || 0,
      lapses: prev?.lapses || 0,
      reps: (prev?.reps || 0) + 1,
      lastSeenAt: now,
      nextDueAt: now + nextStability * 3600000,
      avgLatencyMs: prev?.avgLatencyMs
        ? Math.round(prev.avgLatencyMs * 0.7 + outcome.latencyMs * 0.3)
        : outcome.latencyMs,
    };
  }

  const stageMultiplier =
    outcome.stageTested >= 3 ? 2.45 : outcome.stageTested === 2 ? 1.8 : 1.4;
  const difficultyDamping = 1.28 - baseDifficulty * 0.58;
  const nextStability = Math.min(
    24 * 120,
    Math.max(
      4,
      baseStability * stageMultiplier * difficultyDamping * speedBonus * desirableDifficultyBoost
    )
  );
  // Fast confident mastery jump: instant recall on Stage 1 with existing streak >= 1 & 0 lapses jumps to Stage 3
  const fastTrackStage3 =
    outcome.stageTested === 1 &&
    latencySec <= 3.2 &&
    (prev?.lapses || 0) === 0 &&
    (prev?.streak || 0) >= 1;
  const nextStage = Math.min(
    4,
    fastTrackStage3 ? 3 : outcome.stageTested + 1
  ) as AdaptiveStage;
  const nextDifficulty = Math.max(0.15, baseDifficulty - (latencySec <= 6 ? 0.08 : 0.03));

  return {
    key,
    stage: nextStage,
    stabilityHours: nextStability,
    difficulty: nextDifficulty,
    streak: (prev?.streak || 0) + 1,
    lapses: prev?.lapses || 0,
    reps: (prev?.reps || 0) + 1,
    lastSeenAt: now,
    nextDueAt: now + nextStability * 3600000,
    avgLatencyMs: prev?.avgLatencyMs
      ? Math.round(prev.avgLatencyMs * 0.7 + outcome.latencyMs * 0.3)
      : outcome.latencyMs,
  };
}

/**
 * Resolves the starting adaptive stage from persisted adaptive state and synced Leitner box.
 */
export function resolveCurrentStage(
  item: PracticeItemInput,
  memoryMap: Record<string, AdaptiveMemoryRecord>
): AdaptiveStage {
  const key = makeAdaptiveItemKey(item.subjectName, item.section, item.question);
  const rec = memoryMap[key];
  if (rec) return rec.stage;
  if (item.flashcardBox && item.flashcardBox >= 5) return 4;
  if (item.flashcardBox && item.flashcardBox >= 3) return 2;
  return 1;
}

/**
 * Extracts a Gizmo-style Key Phrase Completion or Letter-Scaffolded Cued Recall prompt.
 */
export function extractKeyPhraseChallenge(answerRaw: string): KeyPhraseChallenge {
  const answer = String(answerRaw || '').trim();
  const plainAnswer = stripInlineRichTags(answer).replace(/\s+/g, ' ').trim() || answer;
  const cleanForWords = plainAnswer.replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim() || plainAnswer;

  // Short 1-word answers (or crisp 2-char formulas): use first-letter length scaffold like Gizmo
  const plainWordList = cleanForWords.split(/\s+/).filter(Boolean);
  if (plainWordList.length <= 1) {
    const core = cleanForWords.replace(/^["'‘“(]+|[.,;:!?"'’”)]+$/g, '');
    const first = core[0] || '';
    let scaffold = '';
    if (core.length <= 2) {
      scaffold = `${first} _`;
    } else if (/^\d{4}$/.test(core)) {
      scaffold = `${core.slice(0, 2)} _ _`;
    } else {
      const revealSecond = core.length >= 9 ? core[1] : '';
      const restLen = Math.max(1, core.length - (revealSecond ? 2 : 1));
      scaffold = `${first}${revealSecond ? ` ${revealSecond}` : ''} ${Array(Math.min(restLen, 10)).fill('_').join(' ')}`;
    }
    return {
      mode: 'word-scaffold',
      segments: [{ text: scaffold, isBlank: true, blankIndex: 0, expected: core || plainAnswer }],
      blanks: [core || plainAnswer],
      scaffoldDisplay: scaffold,
      letterCount: core.length,
      firstLetter: first,
    };
  }

  // Prefer author-highlighted **bold** or ==marked== spans as the exact fill-in-the-blank targets
  const explicitMatches: Array<{ start: number; end: number; inner: string }> = [];
  const markerRe = /(\*\*([^*\n]+)\*\*|==([^=\n]+)==|<mark(?:\s+style="[^"]*")?>([\s\S]*?)<\/mark>)/gi;
  let m: RegExpExecArray | null;
  while ((m = markerRe.exec(answer)) !== null) {
    const rawInner = (m[2] ?? m[3] ?? m[4] ?? '').trim();
    const cleanInner = stripInlineRichTags(rawInner).replace(/^["'‘“(]+|[.,;:!?"'’”)]+$/g, '').trim();
    if (cleanInner.length >= 2) {
      explicitMatches.push({
        start: m.index,
        end: m.index + m[0].length,
        inner: cleanInner,
      });
    }
  }

  // Use explicit bold/highlight blanks when they leave surrounding context words visible
  if (explicitMatches.length > 0) {
    const explicitWordSum = explicitMatches.reduce(
      (sum, sp) => sum + sp.inner.split(/\s+/).filter(Boolean).length,
      0
    );
    if (explicitWordSum < plainWordList.length) {
      const pickedExplicit = explicitMatches.slice(0, 2);
      const segments: ClozeSegment[] = [];
      const blanks: string[] = [];
      let cursor = 0;
      pickedExplicit.forEach((sp, blankIndex) => {
        if (sp.start > cursor) {
          segments.push({ text: answer.slice(cursor, sp.start), isBlank: false });
        }
        segments.push({
          text: sp.inner,
          isBlank: true,
          blankIndex,
          expected: sp.inner,
        });
        blanks.push(sp.inner);
        cursor = sp.end;
      });
      if (cursor < answer.length) {
        segments.push({ text: answer.slice(cursor), isBlank: false });
      }
      return {
        mode: 'phrase-cloze',
        segments,
        blanks,
      };
    }
  }

  const tokens = answer.split(/(\s+)/);
  const wordTokens: Array<{ tokenIdx: number; raw: string; core: string; score: number }> = [];
  let realWordCount = 0;

  tokens.forEach((tok, idx) => {
    if (!tok.trim()) return;
    realWordCount += 1;
    const strippedTok = stripInlineRichTags(tok);
    const core = strippedTok.replace(/^["'‘“(]+|[.,;:!?"'’”)]+$/g, '');
    if (!core || core.length < 2) return;
    const lw = core.toLowerCase();
    let score = 0;
    if (/\d/.test(core)) {
      score = 12; // Numbers, formulas, years are crisp anchor facts
    } else if (/^[A-ZÀ-Ý][a-zà-ÿ0-9-]+$/.test(core) && realWordCount > 1) {
      score = 8; // Proper nouns / named terms
    } else if (/^[A-Z0-9]{2,}$/.test(core)) {
      score = 9; // Acronyms (ATP, DNA, USSR)
    } else if (!COMMON_FILLER.has(lw)) {
      score = 3 + Math.min(7, core.length * 0.75);
    }
    if (/\*\*|==|<mark/i.test(tok)) {
      score += 6;
    }
    if (score > 0) {
      wordTokens.push({ tokenIdx: idx, raw: tok, core, score });
    }
  });

  // Multi-word (2..3 words): blank the highest-scoring core word or short noun phrase
  if (realWordCount <= 3) {
    const best =
      wordTokens.slice().sort((a, b) => b.score - a.score || b.core.length - a.core.length)[0] ||
      wordTokens[wordTokens.length - 1];

    if (!best) {
      return {
        mode: 'word-scaffold',
        segments: [{ text: plainAnswer, isBlank: true, blankIndex: 0, expected: plainAnswer }],
        blanks: [plainAnswer],
        scaffoldDisplay: `${plainAnswer[0] || ''}${' _'.repeat(Math.min(8, plainAnswer.length - 1))}`,
        letterCount: plainAnswer.length,
        firstLetter: plainAnswer[0] || '',
      };
    }

    const segments: ClozeSegment[] = [];
    tokens.forEach((tok, idx) => {
      if (idx === best.tokenIdx) {
        const plainTok = stripInlineRichTags(tok);
        const leadingPunct = plainTok.match(/^["'‘“(]+/)?.[0] || '';
        const trailingPunct = plainTok.match(/[.,;:!?"'’”)]+$/)?.[0] || '';
        if (leadingPunct) segments.push({ text: leadingPunct, isBlank: false });
        segments.push({ text: best.core, isBlank: true, blankIndex: 0, expected: best.core });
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

  // Longer sentences (>= 4 words): pick 1–2 contiguous high-signal key phrases (1–3 words each)
  const wordPosByTokenIdx = new Map<number, number>();
  const scoredByTokenIdx = new Map<number, { core: string; score: number }>();
  wordTokens.forEach((wt, pos) => {
    wordPosByTokenIdx.set(wt.tokenIdx, pos);
    scoredByTokenIdx.set(wt.tokenIdx, { core: wt.core, score: wt.score });
  });

  // Group adjacent high-signal tokens into candidate key phrases of length 1..2 words
  const candidateSpans: Array<{ startIdx: number; endIdx: number; phrase: string; score: number }> = [];
  for (let i = 0; i < wordTokens.length; i++) {
    const cur = wordTokens[i];
    const next = wordTokens[i + 1];
    // Adjacent in tokens[] means separated only by single whitespace token (cur.tokenIdx + 2 === next.tokenIdx)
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
    // Keep blanks well-separated by at least 2 words so sentence scaffolding stays helpful
    const overlaps = chosenSpans.some(
      (s) => !(cand.endIdx + 3 < s.startIdx || cand.startIdx > s.endIdx + 3)
    );
    if (!overlaps) {
      chosenSpans.push(cand);
    }
  }

  chosenSpans.sort((a, b) => a.startIdx - b.startIdx);

  if (chosenSpans.length === 0) {
    return {
      mode: 'word-scaffold',
      segments: [{ text: answer, isBlank: true, blankIndex: 0, expected: answer }],
      blanks: [answer],
      scaffoldDisplay: `${answer[0] || ''}${' _'.repeat(Math.min(8, answer.length - 1))}`,
      letterCount: answer.length,
      firstLetter: answer[0] || '',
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
      text: span.phrase,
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
    const key = makeAdaptiveItemKey(item.subjectName, item.section, item.question);
    const rec = memoryMap[key];
    const stage = resolveCurrentStage(item, memoryMap);
    const isDue = !rec || rec.nextDueAt <= now;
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
  if (options.mode === 'due-only') {
    candidates = scored.filter((s) => s.isDue || s.stage < 4);
  }

  // Sort by urgency descending, with slight random tie-breaking, then take a focused wave
  const ordered = cryptoShuffle(candidates).sort((a, b) => b.urgency - a.urgency);
  const picked = options.mode === 'cram' && ordered.length <= 15 ? ordered : ordered.slice(0, waveSize);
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

  // Build MCQ choices against full deck pool with similarity-matched distractors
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
    const sessionStage: AdaptiveStage =
      options.mode === 'cram' && entry.stage === 4
        ? 2
        : entry.stage >= 4
        ? 3 // Mastered verification tests Free Recall directly
        : entry.stage;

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
export function reinsertWithMicroSpacing(
  restQueue: AdaptiveQueueItem[],
  updatedCard: AdaptiveQueueItem,
  wasWrong: boolean
): AdaptiveQueueItem[] {
  if (restQueue.length === 0) return [updatedCard];
  const targetOffset = wasWrong
    ? Math.min(3, Math.max(1, restQueue.length >= 4 ? 3 : 2))
    : Math.min(5, Math.max(2, restQueue.length >= 6 ? 5 : 4));
  const insertIdx = Math.min(restQueue.length, Math.max(1, targetOffset));
  const next = [...restQueue];
  next.splice(insertIdx, 0, updatedCard);
  return next;
}
