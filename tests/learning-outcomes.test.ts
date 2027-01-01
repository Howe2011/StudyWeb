import test from 'node:test';
import assert from 'node:assert/strict';

import {
  deriveFlashcardSrsRating,
  recordPracticeOutcome,
} from '../src/domain/learning';
import { PracticeItemInput } from '../src/lib/adaptivePractice';
import { buildVariedStudySession } from '../src/lib/studySessionBuilder';
import { StudyFlashcard } from '../src/types';

function makeFlashcard(overrides: Partial<StudyFlashcard> = {}): StudyFlashcard {
  return {
    id: 'fc_1',
    subjectId: 'subj_bio',
    sectionName: 'Cells',
    q: 'What organelle produces ATP?',
    a: 'Mitochondria',
    box: 2,
    dueAt: 1_700_000_000_000,
    reps: 2,
    ease: 2.5,
    lapses: 0,
    intervalDays: 3,
    flagged: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

test('deriveFlashcardSrsRating keeps recognition-only MCQ passes from jumping to Easy (4)', () => {
  assert.equal(
    deriveFlashcardSrsRating({
      format: 'mcq',
      source: 'practice',
      passed: true,
      mastered: true,
      explicitRating: 4,
    }),
    3
  );

  assert.equal(
    deriveFlashcardSrsRating({
      format: 'blank',
      source: 'practice',
      passed: true,
      mastered: true,
    }),
    4
  );

  assert.equal(
    deriveFlashcardSrsRating({
      format: 'blank',
      source: 'practice',
      passed: true,
      mastered: true,
      sameSessionRepeat: true,
    }),
    3
  );

  assert.equal(
    deriveFlashcardSrsRating({
      format: 'mcq',
      source: 'practice',
      passed: false,
    }),
    1
  );

  assert.equal(
    deriveFlashcardSrsRating({
      format: 'flashcard',
      source: 'flashcards',
      passed: true,
      explicitRating: 4,
    }),
    4
  );
});

test('recordPracticeOutcome updates Adaptive Mastery and Flashcard SRS distinctly while preserving history', () => {
  const now = 1_760_000_000_000;
  const card = makeFlashcard({ reps: 4, lapses: 1, box: 2, intervalDays: 2, ease: 2.4 });

  // MCQ correct pass should update adaptive mastery & keep SRS rating <= 3 (Good)
  const mcqResult = recordPracticeOutcome({
    key: 'biology::cells::what organelle produces atp?',
    flashcard: card,
    nowMs: now,
    outcome: {
      correct: true,
      format: 'mcq',
      source: 'practice',
      stageTested: 1,
      latencyMs: 2400,
      subjectName: 'Biology',
      section: 'Cells',
      questionPreview: card.q,
    },
  });

  assert.equal(mcqResult.derivedFlashcardRating, 3);
  assert.equal(mcqResult.shouldUpdateFlashcardSrs, true);
  assert.equal(mcqResult.nextFlashcard?.reps, 5);
  assert.equal(mcqResult.nextFlashcard?.lapses, 1);
  assert.equal(mcqResult.adaptiveRecord.reps, 1);

  // Missed item should record lapse on both models cleanly
  const missResult = recordPracticeOutcome({
    key: 'biology::cells::what organelle produces atp?',
    prevAdaptive: mcqResult.adaptiveRecord,
    flashcard: mcqResult.nextFlashcard,
    nowMs: now + 1000,
    outcome: {
      correct: false,
      format: 'blank',
      source: 'practice',
      stageTested: 2,
      latencyMs: 5000,
      subjectName: 'Biology',
      section: 'Cells',
      questionPreview: card.q,
    },
  });

  assert.equal(missResult.derivedFlashcardRating, 1);
  assert.equal(missResult.nextFlashcard?.box, 1);
  assert.equal(missResult.nextFlashcard?.lapses, 2);
  assert.equal(missResult.adaptiveRecord.lapses, 1);

  // Explicit Flashcard Easy review honors rating 4
  const fcResult = recordPracticeOutcome({
    key: 'biology::cells::what organelle produces atp?',
    prevAdaptive: missResult.adaptiveRecord,
    flashcard: missResult.nextFlashcard,
    nowMs: now + 86_400_000,
    outcome: {
      correct: true,
      format: 'flashcard',
      source: 'flashcards',
      stageTested: 2,
      flashcardRating: 4,
      subjectName: 'Biology',
      section: 'Cells',
      questionPreview: card.q,
    },
  });

  assert.equal(fcResult.derivedFlashcardRating, 4);
  assert.ok((fcResult.nextFlashcard?.intervalDays || 0) >= 1);
  // SM-2 resets reps to 0 on lapse (rating 1), so the next review increments reps to 1 while preserving total lapses.
  assert.equal(fcResult.nextFlashcard?.reps, 1);
  assert.equal(fcResult.nextFlashcard?.lapses, 2);
});

test('buildVariedStudySession interleaves across subjects and sections even when sections share the same name', () => {
  const bioPrompts = [
    ['Which organelle synthesizes ATP?', 'Mitochondria'],
    ['Where does transcription occur inside eukaryotic cells?', 'Nucleus'],
    ['What pigment absorbs light energy in chloroplasts?', 'Chlorophyll'],
    ['Which enzyme replicates DNA strands?', 'DNA polymerase'],
  ];
  const chemPrompts = [
    ['What bond forms when atoms share electrons?', 'Covalent bond'],
    ['Which subatomic particle carries a negative charge?', 'Electron'],
    ['What scale measures hydrogen ion concentration?', 'pH scale'],
    ['Which gas law relates pressure and volume inversely?', 'Boyle law'],
  ];
  const items: PracticeItemInput[] = [];
  for (let i = 0; i < 4; i++) {
    items.push({
      id: `bio_${i}`,
      question: bioPrompts[i][0],
      answer: bioPrompts[i][1],
      section: 'Overview',
      subjectName: 'Biology',
      subjectId: 'subj_bio',
      flashcardId: `bio_${i}`,
      flashcardBox: 1,
    });
    items.push({
      id: `chem_${i}`,
      question: chemPrompts[i][0],
      answer: chemPrompts[i][1],
      section: 'Overview',
      subjectName: 'Chemistry',
      subjectId: 'subj_chem',
      flashcardId: `chem_${i}`,
      flashcardBox: 1,
    });
  }

  const plan = buildVariedStudySession(items, {
    style: 'varied',
    filterMode: 'cram',
    waveSize: 8,
    memoryMap: {},
    nowMs: 1_760_000_000_000,
  });

  assert.equal(plan.queue.length, 8);
  let subjectSwitches = 0;
  for (let i = 1; i < plan.queue.length; i++) {
    if (plan.queue[i].item.subjectId !== plan.queue[i - 1].item.subjectId) {
      subjectSwitches += 1;
    }
  }
  // With subject+section interleaving across two 4-item groups, subjects alternate every step
  assert.equal(subjectSwitches, 7);
});

test('syncMcqToFlashcards attaches explicit learningItemId/sourceMcqDeckId/sourceMcqCardId and keeps same-title decks separate', async () => {
  const { syncMcqToFlashcards } = await import('../src/lib/practiceSync');
  const { createEmptyWorkspace } = await import('../src/lib/workspaceStore');
  const {
    buildUnifiedLearningItems,
    makeLearningItemAdaptiveKey,
    resolveFlashcardForPracticeItem,
  } = await import('../src/domain/learning');

  const ws0 = createEmptyWorkspace();
  ws0.subjects = [
    {
      id: 'subj_bio',
      name: 'Biology',
      examBoard: 'AQA',
      color: '#2F5F8A',
      examDate: '',
      weight: 2,
      createdAt: '2026-01-01T00:00:00.000Z',
    },
  ];

  // Two distinct MCQ decks sharing the exact same title and even question wording must produce separate linked flashcards
  const r1 = syncMcqToFlashcards(ws0, {
    subjectName: 'Biology',
    deckTitle: 'Revision Quiz',
    deckId: 'mcq_a',
    cards: [{ id: 'c1', question: 'What is ATP?', answer: 'Energy currency' }],
  });
  assert.equal(r1.addedCount, 1);
  const fcA = r1.workspace.flashcards[0];
  assert.equal(fcA.sourceMcqDeckId, 'mcq_a');
  assert.equal(fcA.sourceMcqCardId, 'c1');
  assert.equal(fcA.learningItemId, 'li:mcq_a:c1');

  const r2 = syncMcqToFlashcards(r1.workspace, {
    subjectName: 'Biology',
    deckTitle: 'Revision Quiz',
    deckId: 'mcq_b',
    cards: [{ id: 'c1', question: 'What is ATP?', answer: 'Adenosine triphosphate' }],
  });
  assert.equal(r2.addedCount, 1);
  assert.equal(r2.workspace.flashcards.length, 2);

  // Re-syncing deck A is idempotent (no duplicate created)
  const r1Again = syncMcqToFlashcards(r2.workspace, {
    subjectName: 'Biology',
    deckTitle: 'Revision Quiz',
    deckId: 'mcq_a',
    cards: [{ id: 'c1', question: 'What is ATP?', answer: 'Energy currency' }],
  });
  assert.equal(r1Again.addedCount, 0);

  // Canonical adaptive keys stay distinct by explicit ID even with identical titles/questions
  const keyA = makeLearningItemAdaptiveKey({
    learningItemId: fcA.learningItemId,
    subjectName: 'Biology',
    section: 'Revision Quiz',
    question: 'What is ATP?',
  });
  const keyB = makeLearningItemAdaptiveKey({
    sourceMcqDeckId: 'mcq_b',
    sourceMcqCardId: 'c1',
    subjectName: 'Biology',
    section: 'Revision Quiz',
    question: 'What is ATP?',
  });
  assert.notEqual(keyA, keyB);

  // resolveFlashcardForPracticeItem never cross-matches deck B onto deck A's flashcard
  const norm = (s: string) => s.trim().toLowerCase();
  const resolvedA = resolveFlashcardForPracticeItem(
    r2.workspace.flashcards,
    {
      id: 'c1',
      question: 'What is ATP?',
      answer: 'Energy currency',
      section: 'Revision Quiz',
      subjectName: 'Biology',
      subjectId: 'subj_bio',
      sourceMcqDeckId: 'mcq_a',
      sourceMcqCardId: 'c1',
    },
    norm
  );
  assert.equal(resolvedA?.sourceMcqDeckId, 'mcq_a');

  // buildUnifiedLearningItems links explicit MCQ+flashcard and preserves standalone cards separately
  const standaloneCard = makeFlashcard({
    id: 'fc_standalone',
    subjectId: 'subj_bio',
    sectionName: 'Revision Quiz',
    q: 'What is ATP?',
    a: 'Standalone note',
  });
  const unified = buildUnifiedLearningItems([...r2.workspace.flashcards, standaloneCard], [
    {
      id: 'c1',
      deckId: 'mcq_a',
      question: 'What is ATP?',
      answer: 'Energy currency',
      section: 'Revision Quiz',
      position: 0,
    },
  ]);
  assert.equal(unified.filter((u) => u.source === 'linked').length, 1);
  assert.equal(unified.filter((u) => u.source === 'flashcard-only').length, 2);
});

test('MCQ same-session repeat caps SRS rating at Hard (2) and first MCQ cannot permanently master', () => {
  assert.equal(
    deriveFlashcardSrsRating({
      format: 'mcq',
      source: 'practice',
      passed: true,
      sameSessionRepeat: true,
    }),
    2
  );

  const card = makeFlashcard({ reps: 0, box: 1, intervalDays: 0 });
  const outcome = recordPracticeOutcome({
    key: 'item::li:mcq_1:c1',
    flashcard: card,
    nowMs: 1_760_000_000_000,
    outcome: {
      correct: true,
      format: 'mcq',
      source: 'practice',
      stageTested: 4,
      latencyMs: 1200,
    },
  });
  assert.ok(outcome.nextStage < 4);
  assert.ok(outcome.nextScore < 90);
});
