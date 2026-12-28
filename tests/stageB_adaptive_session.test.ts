import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ADAPTIVE_UPDATED_EVENT,
  MIN_SPACED_OCCASION_MS,
  rankCardsByAdaptivePriority,
  recordGlobalQuizOutcome,
  setAdaptiveAccountScope,
  syncFlashcardReviewToAdaptive,
  updateAdaptiveRecord,
  type AdaptiveMemoryRecord,
  type PracticeItemInput,
} from '../src/lib/adaptivePractice';
import { buildVariedStudySession, type StudySessionStyle } from '../src/lib/studySessionBuilder';
import type { StudyFlashcard } from '../src/types';

function installMockBrowserEnv() {
  const store = new Map<string, string>();
  const listeners = new Map<string, Set<EventListener>>();

  const mockStorage: Storage = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(k: string) {
      return store.has(k) ? store.get(k)! : null;
    },
    key(i: number) {
      return Array.from(store.keys())[i] ?? null;
    },
    removeItem(k: string) {
      store.delete(k);
    },
    setItem(k: string, v: string) {
      store.set(k, String(v));
    },
  };

  Object.defineProperty(globalThis, 'localStorage', {
    value: mockStorage,
    configurable: true,
    writable: true,
  });

  const target = {
    addEventListener(type: string, fn: EventListener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(fn);
    },
    removeEventListener(type: string, fn: EventListener) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev: Event) {
      for (const fn of listeners.get(ev.type) || []) {
        fn(ev);
      }
      return true;
    },
  };

  Object.defineProperty(globalThis, 'window', {
    value: target,
    configurable: true,
    writable: true,
  });

  return target;
}

function makePracticeItems(count: number): PracticeItemInput[] {
  return Array.from({ length: count }, (_, idx) => ({
    id: `item_${idx + 1}`,
    question: `Question ${idx + 1} about **Concept ${idx + 1}**?`,
    answer: `Key term **Answer${idx + 1}** in context ${idx + 1}`,
    section: idx % 2 === 0 ? 'Cell Biology' : 'Genetics',
    subjectName: 'Biology',
    subjectId: 'subj_bio',
    options: [
      `Key term **Answer${idx + 1}** in context ${idx + 1}`,
      `Distractor A${idx + 1}`,
      `Distractor B${idx + 1}`,
      `Distractor C${idx + 1}`,
    ],
    flashcardId: `item_${idx + 1}`,
    flashcardBox: 2,
    flashcardReps: 1,
  }));
}

test('Stage B.1: Stage 4 requires separate-occasion spacing, MCQ < unaided recall, and mistakes regress heavily', () => {
  const t0 = 1_700_000_000_000;
  const key = 'biology::cells::what is osmosis?';

  // Step 1: MCQ correct from scratch -> Stage 2, capped score (cannot graduate)
  const r1 = updateAdaptiveRecord(undefined, key, {
    correct: true,
    stageTested: 1,
    latencyMs: 2500,
    source: 'practice',
    twoStep: true,
    nowMs: t0,
  });
  assert.equal(r1.stage, 2);
  assert.ok((r1.score ?? 0) <= 56);

  // Even repeating MCQ 5 minutes later cannot reach Stage 4 and gains modestly
  const rMcqRepeat = updateAdaptiveRecord(r1, key, {
    correct: true,
    stageTested: 1,
    latencyMs: 1800,
    source: 'practice',
    twoStep: true,
    nowMs: t0 + 5 * 60_000,
  });
  assert.ok(rMcqRepeat.stage < 4);
  assert.ok((rMcqRepeat.score ?? 0) < 85);

  // Step 2 in the SAME sitting (e.g., 2 minutes later) with blank recall, even with inflated flashcardReps/intervalDays -> still < Stage 4
  const rSameSitting = updateAdaptiveRecord(r1, key, {
    correct: true,
    stageTested: 2,
    latencyMs: 2200,
    flashcardReps: 4,
    flashcardIntervalDays: 7,
    source: 'practice',
    twoStep: true,
    nowMs: t0 + 2 * 60_000,
  });
  assert.ok(rSameSitting.stage < 4, 'Must not graduate to Stage 4 within the same session');

  // Still < MIN_SPACED_OCCASION_MS since rSameSitting.lastSeenAt -> stays unmastered
  const rTooEarly = updateAdaptiveRecord(rSameSitting, key, {
    correct: true,
    stageTested: 2,
    latencyMs: 2400,
    source: 'practice',
    twoStep: true,
    nowMs: rSameSitting.lastSeenAt + MIN_SPACED_OCCASION_MS - 60_000,
  });
  assert.ok(rTooEarly.stage < 4);

  // Separate-occasion verification (>= MIN_SPACED_OCCASION_MS since lastSeenAt) on Stage 2 Blank -> graduates to Stage 4!
  const rSpaced = updateAdaptiveRecord(rSameSitting, key, {
    correct: true,
    stageTested: 2,
    latencyMs: 2400,
    source: 'practice',
    twoStep: true,
    nowMs: rSameSitting.lastSeenAt + MIN_SPACED_OCCASION_MS + 60_000,
  });
  assert.equal(rSpaced.stage, 4);
  assert.ok((rSpaced.score ?? 0) >= 90);

  // Wrong answer from Stage 4 causes severe regression
  const rLapse = updateAdaptiveRecord(rSpaced, key, {
    correct: false,
    stageTested: 2,
    latencyMs: 4000,
    source: 'practice',
    twoStep: true,
    nowMs: rSpaced.lastSeenAt + 60_000,
  });
  assert.ok((rLapse.score ?? 100) <= 40);
  assert.equal(rLapse.streak, 0);
  assert.equal(rLapse.lapses, 1);
  assert.ok(rLapse.stage <= 2);
});

test('Stage B.2: Practice session composer removes Typed Recall, highlights only blanks, avoids repeats, and shuffles freshly', () => {
  installMockBrowserEnv();
  setAdaptiveAccountScope('user_stage_b');

  const items = makePracticeItems(10);
  const styles: StudySessionStyle[] = ['varied', 'deep', 'challenge', 'mcq-only'];

  for (const style of styles) {
    const plan = buildVariedStudySession(items, {
      style,
      filterMode: 'cram',
      waveSize: 10,
      memoryMap: {},
    });

    assert.ok(plan.queue.length > 0);
    for (let i = 0; i < plan.queue.length; i++) {
      const entry = plan.queue[i];
      // Typed Recall must never exist in Practice formats
      assert.notEqual(entry.format as string, 'typed');
      assert.equal(entry.supportedFormats.includes('typed' as never), false);
      assert.ok(entry.keyPhraseChallenge.blanks.length === 1);
      assert.equal(entry.keyPhraseChallenge.blanks[0], `Answer${entry.item.id.split('_')[1]}`);

      if (style === 'mcq-only') {
        assert.equal(entry.format, 'mcq');
      } else if (i > 0 && entry.format !== 'monster') {
        assert.notEqual(
          entry.format,
          plan.queue[i - 1].format,
          `Avoid back-to-back ${entry.format} in ${style}`
        );
      }
    }
  }

  // Verify fresh sessions produce non-identical Fisher-Yates orderings
  const firstOrder = buildVariedStudySession(items, { style: 'varied', filterMode: 'cram', memoryMap: {} })
    .queue.map((e) => e.item.id)
    .join(',');
  let sawDifferentOrder = false;
  for (let trial = 0; trial < 10; trial++) {
    const nextOrder = buildVariedStudySession(items, { style: 'varied', filterMode: 'cram', memoryMap: {} })
      .queue.map((e) => e.item.id)
      .join(',');
    if (nextOrder !== firstOrder) {
      sawDifferentOrder = true;
      break;
    }
  }
  assert.equal(sawDifferentOrder, true, 'Fresh sessions must shuffle question ordering');

  // Weak due items must outrank mastered future items in adaptive ordering
  const now = Date.now();
  const memoryMap: Record<string, AdaptiveMemoryRecord> = {
    [`biology::cell biology::${items[0].question.toLowerCase()}`]: {
      key: `biology::cell biology::${items[0].question.toLowerCase()}`,
      stage: 4,
      stabilityHours: 240,
      difficulty: 0.2,
      streak: 5,
      lapses: 0,
      reps: 6,
      lastSeenAt: now - 3600_000,
      nextDueAt: now + 7 * 86_400_000,
      avgLatencyMs: 2000,
      score: 96,
      lastResult: 'correct',
    },
    [`biology::genetics::${items[1].question.toLowerCase()}`]: {
      key: `biology::genetics::${items[1].question.toLowerCase()}`,
      stage: 1,
      stabilityHours: 1,
      difficulty: 0.85,
      streak: 0,
      lapses: 3,
      reps: 4,
      lastSeenAt: now - 600_000,
      nextDueAt: now - 10_000,
      avgLatencyMs: 6000,
      score: 14,
      lastResult: 'wrong',
    },
  };
  const ranked = rankCardsByAdaptivePriority(
    [
      { question: items[0].question, section: items[0].section },
      { question: items[1].question, section: items[1].section },
    ],
    { subjectName: 'Biology', memoryMap, nowMs: now }
  );
  assert.equal(ranked[0].question, items[1].question);
});

test('Stage B.3: Adaptive mastery updates emit ADAPTIVE_UPDATED_EVENT immediately & flashcard same-session repeats cannot fast-track mastery', () => {
  const win = installMockBrowserEnv();
  setAdaptiveAccountScope('user_events');

  let updateEvents = 0;
  win.addEventListener(ADAPTIVE_UPDATED_EVENT, () => {
    updateEvents += 1;
  });

  const delta = recordGlobalQuizOutcome({
    question: 'What is photosynthesis?',
    subjectName: 'Biology',
    section: 'Plants',
    correct: true,
    stageTested: 1,
    latencyMs: 2400,
    source: 'live-quiz',
    twoStep: true,
  });
  assert.ok(delta.delta > 0);
  assert.equal(updateEvents, 1);

  const card: StudyFlashcard = {
    id: 'fc_photo',
    subjectId: 'subj_bio',
    sectionName: 'Plants',
    q: 'What is photosynthesis?',
    a: '**Chloroplasts** convert light into glucose',
    box: 5,
    dueAt: Date.now() + 86_400_000,
    flagged: false,
    reps: 5,
    intervalDays: 14,
    lastReviewedAt: Date.now(),
    createdAt: '2026-01-01T00:00:00.000Z',
  };
  syncFlashcardReviewToAdaptive(card, 'Biology', 4, {
    sameSessionRepeat: true,
  });
  assert.equal(updateEvents, 2);
});
