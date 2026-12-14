import { stripInlineRichTags } from './inlineRichText';
import { buildMcqChoices, cryptoRandomInt, cryptoShuffle } from './quizMcq';
import { smartSemanticFallbackCheck, stemToken } from './quizGrader';
import type { StudyFlashcard } from '../types';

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
  flashcardId?: string;
  flashcardBox?: 1 | 2 | 3 | 4 | 5;
  flashcardDueAt?: number;
  flashcardReps?: number;
  flashcardEase?: number;
  flashcardLapses?: number;
  flashcardIntervalDays?: number;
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
  wordCount?: number;
  isNumeric?: boolean;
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

export function findAdaptiveRecord(
  item: PracticeItemInput,
  memoryMap: Record<string, AdaptiveMemoryRecord>
): { key: string; rec: AdaptiveMemoryRecord | undefined } {
  const primaryKey = makeAdaptiveItemKey(item.subjectName, item.section, item.question);
  if (memoryMap[primaryKey]) return { key: primaryKey, rec: memoryMap[primaryKey] };
  const s = (item.subjectName || 'general').trim().toLowerCase();
  const q = (item.question || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const prefix = `${s}::`;
  const suffix = `::${q}`;
  for (const [k, rec] of Object.entries(memoryMap)) {
    if (k.startsWith(prefix) && k.endsWith(suffix)) {
      return { key: k, rec };
    }
  }
  return { key: primaryKey, rec: undefined };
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
 * Flashcard mastery directly drives MCQ vs Fill-in-the-Blank vs Free Recall progression.
 */
export function syncFlashcardReviewToAdaptive(
  card: StudyFlashcard,
  subjectName: string,
  rating: 1 | 2 | 3 | 4
): void {
  const section = (card.sectionName || 'Core Deck').trim() || 'Core Deck';
  const primaryKey = makeAdaptiveItemKey(subjectName, section, card.q);
  const map = loadAdaptiveMemoryMap();

  // Reuse an existing key if this question also lives under another deck title within the same subject
  let targetKey = primaryKey;
  if (!map[targetKey]) {
    const s = (subjectName || 'general').trim().toLowerCase();
    const q = (card.q || '').trim().toLowerCase().replace(/\s+/g, ' ');
    const matchedKey = Object.keys(map).find((k) => k.startsWith(`${s}::`) && k.endsWith(`::${q}`));
    if (matchedKey) targetKey = matchedKey;
  }

  const prev = map[targetKey];
  const now = Date.now();
  const prevStage: AdaptiveStage = prev?.stage ?? 1;
  const box = card.box ?? 1;

  let nextStage: AdaptiveStage = prevStage;
  if (rating === 1) {
    nextStage = 1;
  } else if (rating === 2) {
    nextStage = box >= 3 ? Math.max(2, Math.min(prevStage, 2)) as AdaptiveStage : 1;
  } else if (rating === 3) {
    const target = box >= 5 ? 4 : box >= 4 ? 3 : box >= 2 ? 2 : 1;
    nextStage = Math.max(prevStage, target) as AdaptiveStage;
  } else {
    const target = box >= 4 ? 4 : box >= 3 ? 3 : 2;
    nextStage = Math.max(prevStage, target) as AdaptiveStage;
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
    lastSeenAt: now,
    nextDueAt: card.dueAt || now + stabilityHours * 3600000,
    avgLatencyMs: prev?.avgLatencyMs || 3500,
  };

  saveAdaptiveMemoryMap(map);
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
export function extractKeyPhraseChallenge(answerRaw: string): KeyPhraseChallenge {
  const raw = String(answerRaw || '').trim();
  const plainAnswer = stripInlineRichTags(raw).replace(/\s+/g, ' ').trim() || raw;
  const cleanForWords = plainAnswer.replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim() || plainAnswer;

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

  // Prefer author-highlighted **bold** or ==marked== spans when they leave context words visible
  const explicitMatches: Array<{ start: number; end: number; inner: string }> = [];
  const markerRe = /(\*\*([^*\n]+)\*\*|==([^=\n]+)==|<mark(?:\s+style="[^"]*")?>([\s\S]*?)<\/mark>)/gi;
  let m: RegExpExecArray | null;
  while ((m = markerRe.exec(raw)) !== null) {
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
          const prefixPlain = stripInlineRichTags(raw.slice(cursor, sp.start));
          if (prefixPlain) segments.push({ text: prefixPlain, isBlank: false });
        }
        segments.push({
          text: formatWordCountUnderscores(sp.inner),
          isBlank: true,
          blankIndex,
          expected: sp.inner,
        });
        blanks.push(sp.inner);
        cursor = sp.end;
      });
      if (cursor < raw.length) {
        const suffixPlain = stripInlineRichTags(raw.slice(cursor));
        if (suffixPlain) segments.push({ text: suffixPlain, isBlank: false });
      }
      return {
        mode: 'phrase-cloze',
        segments,
        blanks,
      };
    }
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
    const isDue =
      !rec ||
      rec.nextDueAt <= now ||
      (typeof item.flashcardDueAt === 'number' && item.flashcardDueAt <= now);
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

    // Connect flashcard mastery probabilistically to Fill-in-the-Blank presentation:
    // Better-known flashcards are progressively more likely to present as Stage 2 Fill-in-the-Blank.
    let sessionStage: AdaptiveStage =
      options.mode === 'cram' && entry.stage === 4
        ? 2
        : entry.stage >= 4
        ? 3
        : entry.stage;

    const blankProb = computeFlashcardBlankProbability(entry.item);
    if (sessionStage === 1 && blankProb > 0 && (!entry.rec || entry.rec.lapses === 0)) {
      if (cryptoRandomInt(100) < Math.round(blankProb * 100)) {
        sessionStage = 2;
      }
    } else if (entry.stage >= 4 && entry.item.flashcardBox === 5 && options.mode !== 'cram') {
      // Box-5 flashcards mix Stage 2 Fill-in-the-Blank (~45%) and Stage 3 Free Recall (~55%)
      sessionStage = cryptoRandomInt(100) < 45 ? 2 : 3;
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
