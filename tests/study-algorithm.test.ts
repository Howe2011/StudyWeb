import test from 'node:test';
import assert from 'node:assert/strict';

import {
  reinsertWithMicroSpacing,
  updateAdaptiveRecord,
  type AdaptiveMemoryRecord,
  type PracticeItemInput,
} from '../src/lib/adaptivePractice';
import {
  areNearDuplicateConcepts,
  buildVariedStudySession,
  describeNextQueueStep,
  MAX_SESSION_ATTEMPTS_PER_ITEM,
  shouldKeepEntryInSessionQueue,
  type StudySessionEntry,
  type StudySessionStyle,
} from '../src/lib/studySessionBuilder';

function makeItems(count: number): PracticeItemInput[] {
  return Array.from({ length: count }, (_, idx) => ({
    id: `alg_${idx + 1}`,
    question: `What causes **phenomenon ${idx + 1}** in region ${idx + 1}?`,
    answer: `Process **Mechanism${idx + 1}** drives outcome ${idx + 1}`,
    section: idx % 2 === 0 ? 'Topic A' : 'Topic B',
    subjectName: 'Geography',
    subjectId: 'subj_geo',
    options: [
      `Process **Mechanism${idx + 1}** drives outcome ${idx + 1}`,
      `Alternative A${idx + 1}`,
      `Alternative B${idx + 1}`,
      `Alternative C${idx + 1}`,
    ],
    flashcardId: `alg_${idx + 1}`,
    flashcardBox: 2,
    flashcardReps: 1,
  }));
}

test('No duplicate cards appear inside a session across all styles including Deep Understanding', () => {
  const items = makeItems(8);
  const styles: StudySessionStyle[] = ['varied', 'deep', 'challenge', 'mcq-only'];

  for (const style of styles) {
    const plan = buildVariedStudySession(items, {
      style,
      filterMode: 'cram',
      waveSize: 10,
      memoryMap: {},
    });

    const keys = plan.queue.map((e) => e.key);
    const uniqueKeys = new Set(keys);
    assert.equal(
      uniqueKeys.size,
      keys.length,
      `Session style "${style}" must never include the same card twice in the initial queue`
    );
    assert.equal(
      plan.queue.some((e) => e.isFollowUpVerification),
      false,
      `Session style "${style}" must not inject unconditional follow-up duplicates`
    );
  }
});

test('Near-duplicate concept detection removes essentially identical questions from a single session', () => {
  assert.equal(
    areNearDuplicateConcepts(
      {
        question: 'What is coastal longshore drift transport along beaches?',
        answer: 'Zigzag movement of sediment driven by swash and backwash',
      },
      {
        question: 'Explain coastal longshore drift transport along beaches',
        answer: 'Zigzag movement of sediment driven by swash and backwash',
      }
    ),
    true
  );

  assert.equal(
    areNearDuplicateConcepts(
      {
        question: 'What is longshore drift?',
        answer: 'Movement of sediment along a coastline by prevailing waves',
      },
      {
        question: 'What is hydraulic action?',
        answer: 'Air trapped in cliff cracks compressed by breaking waves',
      }
    ),
    false
  );

  const items: PracticeItemInput[] = [
    {
      id: 'dup_1',
      question: 'What is coastal longshore drift transport along beaches?',
      answer: 'Zigzag movement of sediment driven by swash and backwash',
      section: 'Coasts',
      subjectName: 'Geography',
      subjectId: 'subj_geo',
      flashcardId: 'dup_1',
      flashcardBox: 1,
    },
    {
      id: 'dup_2',
      question: 'Explain coastal longshore drift transport along beaches',
      answer: 'Zigzag movement of sediment driven by swash and backwash',
      section: 'Coasts Duplicate',
      subjectName: 'Geography',
      subjectId: 'subj_geo',
      flashcardId: 'dup_2',
      flashcardBox: 1,
    },
    {
      id: 'distinct_1',
      question: 'What is hydraulic action inside sea cliff fissures?',
      answer: 'Pressurised air forced into cracks shattering the rock face',
      section: 'Coasts',
      subjectName: 'Geography',
      subjectId: 'subj_geo',
      flashcardId: 'distinct_1',
      flashcardBox: 1,
    },
  ];

  const plan = buildVariedStudySession(items, {
    style: 'varied',
    filterMode: 'cram',
    memoryMap: {},
  });

  assert.equal(plan.queue.length, 2, 'Near-duplicate concept must be filtered to 1 entry in the session');
  assert.ok(plan.queue.some((e) => e.item.id === 'distinct_1'));
});

test('shouldKeepEntryInSessionQueue exits immediately on correct/hard and strictly caps retries on wrong', () => {
  // Successfully recalled items ALWAYS leave the session pool even if previously missed
  assert.equal(shouldKeepEntryInSessionQueue({ attemptsInSession: 0 }, 'promote', 5), false);
  assert.equal(shouldKeepEntryInSessionQueue({ attemptsInSession: 1 }, 'promote', 5), false);
  assert.equal(shouldKeepEntryInSessionQueue({ attemptsInSession: 0 }, 'graduate', 5), false);
  // Hard / hinted items exit the sitting and rely on future spaced repetition instead of looping
  assert.equal(shouldKeepEntryInSessionQueue({ attemptsInSession: 0 }, 'hold', 5), false);

  // Wrong answer on first attempt WITH remaining cards -> allows 1 spaced retry
  assert.equal(shouldKeepEntryInSessionQueue({ attemptsInSession: 0 }, 'demote', 3), true);
  // Wrong answer on last card (no buffer left) -> exits cleanly to prevent back-to-back repeat
  assert.equal(shouldKeepEntryInSessionQueue({ attemptsInSession: 0 }, 'demote', 0), false);
  // Wrong answer on second attempt -> exits cleanly (capped at MAX_SESSION_ATTEMPTS_PER_ITEM)
  assert.equal(
    shouldKeepEntryInSessionQueue({ attemptsInSession: MAX_SESSION_ATTEMPTS_PER_ITEM - 1 }, 'demote', 5),
    false
  );
});

test('Session ALWAYS terminates cleanly even when every card is answered incorrectly repeatedly', () => {
  const items = makeItems(5);
  const plan = buildVariedStudySession(items, {
    style: 'varied',
    filterMode: 'cram',
    memoryMap: {},
  });

  let queue: StudySessionEntry[] = [...plan.queue];
  let steps = 0;
  let lastKey: string | null = null;
  const maxSafeSteps = items.length * MAX_SESSION_ATTEMPTS_PER_ITEM;

  while (queue.length > 0 && steps < 100) {
    const current = queue[0];
    if (lastKey !== null) {
      assert.notEqual(current.key, lastKey, 'Never serve the exact same card back-to-back');
    }
    lastKey = current.key;

    const rest = queue.slice(1);
    const keep = shouldKeepEntryInSessionQueue(current, 'demote', rest.length);
    if (keep) {
      queue = reinsertWithMicroSpacing(
        rest,
        {
          ...current,
          attemptsInSession: current.attemptsInSession + 1,
          missedInSession: true,
        },
        true
      );
    } else {
      queue = rest;
    }
    steps += 1;
  }

  assert.equal(queue.length, 0, 'Session queue must reach empty state cleanly');
  assert.ok(steps <= maxSafeSteps, `Expected <= ${maxSafeSteps} steps, got ${steps}`);
});

test('reinsertWithMicroSpacing never duplicates keys already in the queue', () => {
  const plan = buildVariedStudySession(makeItems(4), {
    style: 'varied',
    filterMode: 'cram',
    memoryMap: {},
  });
  const [first, ...rest] = plan.queue;
  const pollutedRest = [...rest, { ...first }];
  const next = reinsertWithMicroSpacing(pollutedRest, { ...first, attemptsInSession: 1 }, true);
  const occurrences = next.filter((e) => e.key === first.key).length;
  assert.equal(occurrences, 1, 'reinsertWithMicroSpacing must keep at most one copy of a card key');
});

test('describeNextQueueStep matches bounded completion rule on the final card', () => {
  const single = buildVariedStudySession(makeItems(1), {
    style: 'varied',
    filterMode: 'cram',
    memoryMap: {},
  }).queue;
  assert.equal(describeNextQueueStep(single, 'demote', 'varied').isRoundComplete, true);
  assert.equal(describeNextQueueStep(single, 'hold', 'varied').isRoundComplete, true);
  assert.equal(describeNextQueueStep(single, 'promote', 'varied').isRoundComplete, true);
});

test('Adaptive memory preserves backward compatibility and penalizes lapses / elapsed time properly', () => {
  const t0 = 1_750_000_000_000;
  const legacyRec: AdaptiveMemoryRecord = {
    key: 'geo::coasts::longshore drift',
    stage: 2,
    stabilityHours: 24,
    difficulty: 0.4,
    streak: 2,
    lapses: 0,
    reps: 2,
    lastSeenAt: t0,
    nextDueAt: t0 + 86_400_000,
    avgLatencyMs: 2200,
    score: 62,
    lastResult: 'correct',
  };

  // Correct review after elapsed spacing increases stability
  const afterGood = updateAdaptiveRecord(legacyRec, legacyRec.key, {
    correct: true,
    stageTested: 2,
    latencyMs: 2100,
    source: 'practice',
    twoStep: true,
    nowMs: t0 + 30 * 3_600_000,
  });
  assert.ok(afterGood.stabilityHours > legacyRec.stabilityHours);

  // Lapse drops stability, increments lapses, resets streak, and pulls nextDueAt closer
  const afterMiss = updateAdaptiveRecord(afterGood, legacyRec.key, {
    correct: false,
    stageTested: 2,
    latencyMs: 5000,
    source: 'practice',
    twoStep: true,
    nowMs: afterGood.lastSeenAt + 3_600_000,
  });
  assert.equal(afterMiss.lapses, 1);
  assert.equal(afterMiss.streak, 0);
  assert.ok(afterMiss.stabilityHours < afterGood.stabilityHours);
});
