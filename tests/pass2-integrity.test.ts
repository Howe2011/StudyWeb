import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildSearchFromNavigation,
  parseNavigationFromSearch,
  resolveNavigationTarget,
} from '../src/app/navigation.ts';
import {
  buildUnifiedLearningItems,
  deriveFlashcardSrsRating,
  makeLearningItemAdaptiveKey,
  recordPracticeOutcome,
  resolveFlashcardForPracticeItem,
} from '../src/domain/learning.ts';
import {
  buildUnifiedDecksForSubjectOption,
  type SubjectOptionItem,
} from '../src/features/practice/practiceCatalog.ts';
import {
  findAdaptiveRecord,
  makeAdaptiveItemKey,
  makeCanonicalAdaptiveKey,
  migrateAdaptiveMemoryToCanonicalIds,
  recordGlobalQuizOutcome,
  resolveCardGlobalStage,
  syncFlashcardReviewToAdaptive,
  updateAdaptiveRecord,
  loadAdaptiveMemoryMap,
  type AdaptiveMemoryRecord,
} from '../src/lib/adaptivePractice.ts';
import {
  detachFlashcardsFromDeletedMcq,
  syncMcqToFlashcards,
} from '../src/lib/practiceSync.ts';
import { buildVariedStudySession } from '../src/lib/studySessionBuilder.ts';
import { mergeWorkspacesThreeWay } from '../src/lib/workspaceStore.ts';
import type { QuizDeckSummary, StudyFlashcard, WorkspaceData } from '../src/types.ts';

function makeEmptyWorkspace(overrides?: Partial<WorkspaceData>): WorkspaceData {
  return {
    version: 3,
    profile: { name: 'Tester', role: 'Student' },
    subjects: [
      {
        id: 'subj-hist',
        name: 'History',
        examBoard: 'AQA',
        color: '#2563eb',
        examDate: '',
        weight: 2,
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ],
    topics: [],
    notes: [],
    noteFolders: [],
    flashcards: [],
    deckGroups: [],
    mcqFolders: [],
    mcqSubjects: ['History'],
    todos: [],
    calendarBlocks: [],
    studyLogs: [],
    exams: [],
    plannerGroups: [],
    streak: 0,
    dailyGoalMinutes: 30,
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  } as WorkspaceData;
}

const normPlain = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');

test('1-3. Canonical learningItemId survives renames and question/answer edits', () => {
  const ws = makeEmptyWorkspace();
  const res = syncMcqToFlashcards(ws, {
    subjectName: 'History',
    deckTitle: 'Weimar Germany',
    deckId: 'deck-w1',
    cards: [
      {
        id: 'mcqc-101',
        question: 'When was the Treaty of Versailles signed?',
        answer: '1919',
        options: ['1918', '1919', '1920', '1923'],
        correctIndex: 1,
      },
    ],
  });
  assert.equal(res.addedCount, 1);
  const fc = res.workspace.flashcards[0];
  assert.equal(fc.learningItemId, 'li:deck-w1:mcqc-101');
  assert.equal(fc.sourceMcqDeckId, 'deck-w1');
  assert.equal(fc.sourceMcqCardId, 'mcqc-101');

  const keyBefore = makeCanonicalAdaptiveKey({
    learningItemId: fc.learningItemId,
    subjectName: 'History',
    section: 'Weimar Germany',
    question: fc.q,
  });
  assert.equal(keyBefore, 'item::li:deck-w1:mcqc-101');

  const rec = updateAdaptiveRecord(undefined, keyBefore, {
    correct: true,
    stageTested: 1,
    latencyMs: 3000,
    source: 'practice',
    subjectName: 'History',
    section: 'Weimar Germany',
    questionPreview: fc.q,
    learningItemId: fc.learningItemId,
    sourceMcqDeckId: fc.sourceMcqDeckId,
    sourceMcqCardId: fc.sourceMcqCardId,
    nowMs: 1_000_000,
  });
  const map: Record<string, AdaptiveMemoryRecord> = { [keyBefore]: rec };

  // Renamed subject, renamed section, edited wording — canonical ID still resolves exact record!
  const found = findAdaptiveRecord(
    {
      learningItemId: 'li:deck-w1:mcqc-101',
      sourceMcqDeckId: 'deck-w1',
      sourceMcqCardId: 'mcqc-101',
      subjectName: 'Modern European History',
      section: 'Renamed Deck',
      question: 'In which exact year was Versailles signed?',
    },
    map
  );
  assert.equal(found.key, keyBefore);
  assert.equal(found.rec?.reps, 1);
});

test('4. Identical question text in two unrelated decks never collides or shares progress', () => {
  const recA = updateAdaptiveRecord(undefined, 'item::li:deck-A:card-1', {
    correct: true,
    stageTested: 2,
    latencyMs: 2500,
    source: 'practice',
    subjectName: 'History',
    section: 'Same Title',
    questionPreview: 'Who was the leader?',
    learningItemId: 'li:deck-A:card-1',
    sourceMcqDeckId: 'deck-A',
    sourceMcqCardId: 'card-1',
    nowMs: 1_000_000,
  });
  const map: Record<string, AdaptiveMemoryRecord> = {
    'item::li:deck-A:card-1': recA,
  };

  const foundB = findAdaptiveRecord(
    {
      learningItemId: 'li:deck-B:card-1',
      sourceMcqDeckId: 'deck-B',
      sourceMcqCardId: 'card-1',
      subjectName: 'History',
      section: 'Same Title',
      question: 'Who was the leader?',
    },
    map
  );
  assert.equal(foundB.key, 'item::li:deck-B:card-1');
  assert.equal(foundB.rec, undefined);

  const stageB = resolveCardGlobalStage({
    learningItemId: 'li:deck-B:card-1',
    sourceMcqDeckId: 'deck-B',
    sourceMcqCardId: 'card-1',
    subjectName: 'History',
    section: 'Same Title',
    question: 'Who was the leader?',
    memoryMap: map,
  });
  assert.equal(stageB.rec, undefined);
  assert.equal(stageB.score, 0);
});

test('5-8. Outcome pipeline caps single MCQ, records weakness, stays conservative on hints/repeats, and deduplicates attemptId', () => {
  const fc: StudyFlashcard = {
    id: 'fc-1',
    subjectId: 'subj-hist',
    sectionName: 'Weimar',
    q: 'What year was the Munich Putsch?',
    a: '1923',
    box: 1,
    dueAt: 0,
    flagged: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    learningItemId: 'li:d1:c1',
    sourceMcqDeckId: 'd1',
    sourceMcqCardId: 'c1',
  };

  const firstKey = makeLearningItemAdaptiveKey({
    learningItemId: fc.learningItemId,
    subjectName: 'History',
    section: 'Weimar',
    question: fc.q,
  });
  const pass1 = recordPracticeOutcome({
    key: firstKey,
    flashcard: fc,
    outcome: {
      correct: true,
      format: 'mcq',
      source: 'practice',
      stageTested: 1,
      latencyMs: 2500,
    },
    nowMs: 1_000_000,
  });
  assert.ok(pass1.nextStage < 4, 'Single MCQ pass must never permanently master');
  assert.equal(pass1.derivedFlashcardRating, 3, 'Recognition MCQ pass must cap SRS at Good (3)');

  // Hint and same-session repeat stay conservative at Hard (2)
  assert.equal(
    deriveFlashcardSrsRating({ format: 'mcq', passed: true, usedHint: true }),
    2
  );
  assert.equal(
    deriveFlashcardSrsRating({ format: 'mcq', passed: true, sameSessionRepeat: true }),
    2
  );

  // Wrong answer records weakness
  const wrong = recordPracticeOutcome({
    key: firstKey,
    prevAdaptive: pass1.adaptiveRecord,
    flashcard: pass1.nextFlashcard,
    outcome: {
      correct: false,
      format: 'flashcard',
      source: 'flashcards',
      stageTested: 2,
      flashcardRating: 1,
    },
    nowMs: 2_000_000,
  });
  assert.equal(wrong.adaptiveRecord.lapses, 1);
  assert.equal(wrong.adaptiveRecord.lastResult, 'wrong');
  assert.equal(wrong.nextStage, 1);

  // Attempt deduplication prevents double-counting
  const once = updateAdaptiveRecord(undefined, firstKey, {
    correct: true,
    stageTested: 1,
    latencyMs: 2000,
    attemptId: 'att-xyz',
    nowMs: 3_000_000,
  });
  const twice = updateAdaptiveRecord(once, firstKey, {
    correct: true,
    stageTested: 1,
    latencyMs: 2000,
    attemptId: 'att-xyz',
    nowMs: 3_000_001,
  });
  assert.equal(twice.reps, 1);
  assert.equal(twice.correctCount, 1);
  assert.equal(twice.lastAttemptId, 'att-xyz');
});

test('9. Safe legacy adaptive migration migrates unambiguous keys and preserves ambiguous keys untouched', () => {
  const uniqueLegacyKey = makeAdaptiveItemKey('History', 'Chapter 1', 'When did WWI end?');
  const ambigLegacyKey = makeAdaptiveItemKey('History', 'Same Deck', 'Who won?');
  const map: Record<string, AdaptiveMemoryRecord> = {
    [uniqueLegacyKey]: {
      key: uniqueLegacyKey,
      stage: 3,
      stabilityHours: 48,
      difficulty: 0.35,
      streak: 3,
      lapses: 0,
      reps: 4,
      correctCount: 4,
      score: 76,
      lastSeenAt: 1_000_000,
      nextDueAt: 2_000_000,
      avgLatencyMs: 3200,
    },
    [ambigLegacyKey]: {
      key: ambigLegacyKey,
      stage: 2,
      stabilityHours: 12,
      difficulty: 0.5,
      streak: 1,
      lapses: 1,
      reps: 2,
      correctCount: 1,
      score: 45,
      lastSeenAt: 1_000_000,
      nextDueAt: 1_500_000,
      avgLatencyMs: 4000,
    },
  };

  const items = [
    {
      learningItemId: 'li:d1:unique',
      sourceMcqDeckId: 'd1',
      sourceMcqCardId: 'unique',
      subjectName: 'History',
      section: 'Chapter 1',
      question: 'When did WWI end?',
    },
    {
      learningItemId: 'li:d1:a1',
      sourceMcqDeckId: 'd1',
      sourceMcqCardId: 'a1',
      subjectName: 'History',
      section: 'Same Deck',
      question: 'Who won?',
    },
    {
      learningItemId: 'li:d2:a2',
      sourceMcqDeckId: 'd2',
      sourceMcqCardId: 'a2',
      subjectName: 'History',
      section: 'Same Deck',
      question: 'Who won?',
    },
  ];

  const migrated = migrateAdaptiveMemoryToCanonicalIds(map, items);
  assert.equal(migrated.migratedCount, 1);
  assert.equal(migrated.skippedAmbiguousCount, 1);
  assert.equal(migrated.map[uniqueLegacyKey], undefined);
  assert.equal(migrated.map['item::li:d1:unique']?.score, 76);
  // Ambiguous legacy record preserved untouched, neither candidate overwritten
  assert.equal(migrated.map[ambigLegacyKey]?.score, 45);
  assert.equal(migrated.map['item::li:d1:a1'], undefined);
  assert.equal(migrated.map['item::li:d2:a2'], undefined);

  // Repeatable / idempotent
  const migratedAgain = migrateAdaptiveMemoryToCanonicalIds(migrated.map, items);
  assert.equal(migratedAgain.migratedCount, 0);
});

test('10-15. syncMcqToFlashcards is idempotent, update-aware, history-preserving, non-index, edit-safe, and detaches on delete', () => {
  const ws0 = makeEmptyWorkspace();
  // Create without explicit card ID — must NOT produce `:q0` array-index fallback
  const sync1 = syncMcqToFlashcards(ws0, {
    subjectName: 'History',
    deckTitle: 'Cold War',
    deckId: 'deck-cw',
    cards: [
      {
        question: 'When was the Berlin Wall built?',
        answer: '1961',
      },
    ],
  });
  assert.equal(sync1.addedCount, 1);
  assert.equal(sync1.cardAssignments.length, 1);
  const assignedCardId = sync1.cardAssignments[0].sourceMcqCardId;
  const assignedLid = sync1.cardAssignments[0].learningItemId;
  assert.ok(!assignedLid.endsWith(':q0'), 'Must not fall back to array-index :q0');

  // Repeat sync is idempotent
  const syncRepeat = syncMcqToFlashcards(sync1.workspace, {
    subjectName: 'History',
    deckTitle: 'Cold War',
    deckId: 'deck-cw',
    cards: [
      {
        id: assignedCardId,
        learningItemId: assignedLid,
        question: 'When was the Berlin Wall built?',
        answer: '1961',
      },
    ],
  });
  assert.equal(syncRepeat.addedCount, 0);
  assert.equal(syncRepeat.updatedCount, 0);
  assert.equal(syncRepeat.workspace.flashcards.length, 1);

  // Simulate review history on the generated flashcard
  const reviewedWs: WorkspaceData = {
    ...syncRepeat.workspace,
    flashcards: syncRepeat.workspace.flashcards.map((fc) => ({
      ...fc,
      box: 4,
      reps: 5,
      lapses: 1,
      ease: 2.6,
      intervalDays: 14,
      dueAt: 9_999_999_999,
      lastReviewedAt: 1_234_567_890,
      flagged: true,
    })),
  };

  // Editing MCQ question & answer updates flashcard while preserving SRS history & learningItemId
  const syncEdit = syncMcqToFlashcards(reviewedWs, {
    subjectName: 'History',
    deckTitle: 'Cold War',
    deckId: 'deck-cw',
    cards: [
      {
        id: assignedCardId,
        learningItemId: assignedLid,
        question: 'In which year was the Berlin Wall erected?',
        answer: 'August 1961',
      },
    ],
  });
  assert.equal(syncEdit.updatedCount, 1);
  assert.equal(syncEdit.conflictCount, 0);
  const updatedFc = syncEdit.workspace.flashcards[0];
  assert.equal(updatedFc.q, 'In which year was the Berlin Wall erected?');
  assert.equal(updatedFc.a, 'August 1961');
  assert.equal(updatedFc.learningItemId, assignedLid);
  assert.equal(updatedFc.box, 4);
  assert.equal(updatedFc.reps, 5);
  assert.equal(updatedFc.lapses, 1);
  assert.equal(updatedFc.ease, 2.6);
  assert.equal(updatedFc.intervalDays, 14);
  assert.equal(updatedFc.dueAt, 9_999_999_999);
  assert.equal(updatedFc.lastReviewedAt, 1_234_567_890);
  assert.equal(updatedFc.flagged, true);

  // Manual user edit on flashcard is protected against overwrite
  const userEditedWs: WorkspaceData = {
    ...syncEdit.workspace,
    flashcards: syncEdit.workspace.flashcards.map((fc) => ({
      ...fc,
      q: 'Custom student phrasing?',
      a: 'Custom mnemonic answer',
      userEdited: true,
    })),
  };
  const syncConflict = syncMcqToFlashcards(userEditedWs, {
    subjectName: 'History',
    deckTitle: 'Cold War',
    deckId: 'deck-cw',
    cards: [
      {
        id: assignedCardId,
        learningItemId: assignedLid,
        question: 'Server updated phrasing?',
        answer: 'Server updated answer',
      },
    ],
  });
  assert.equal(syncConflict.updatedCount, 0);
  assert.equal(syncConflict.conflictCount, 1);
  const protectedFc = syncConflict.workspace.flashcards[0];
  assert.equal(protectedFc.q, 'Custom student phrasing?');
  assert.equal(protectedFc.a, 'Custom mnemonic answer');
  assert.equal(protectedFc.sourceSyncConflict, true);
  assert.equal(protectedFc.box, 4);

  // Deleting source MCQ detaches non-destructively, keeping card + history intact
  const detached = detachFlashcardsFromDeletedMcq(syncConflict.workspace, 'deck-cw');
  assert.equal(detached.detachedCount, 1);
  assert.equal(detached.workspace.flashcards.length, 1);
  assert.equal(detached.workspace.flashcards[0].sourceDetached, true);
  assert.ok(detached.workspace.flashcards[0].sourceDeletedAt);
  assert.equal(detached.workspace.flashcards[0].box, 4);
  assert.equal(detached.workspace.flashcards[0].reps, 5);
});

test('16-19. Same-title decks stay separated and exact-item URLs round-trip cleanly across all modes', () => {
  const subj: SubjectOptionItem = {
    id: 'subj-hist',
    name: 'History',
    color: '#2563eb',
    isUncategorized: false,
    isRegisteredSubject: true,
  };
  const mcqDecks: QuizDeckSummary[] = [
    {
      id: 'mcq-1',
      title: 'Chapter 1',
      subject: 'History',
      sections: [],
      cardCount: 2,
      createdAt: '2026-01-01T00:00:00.000Z',
    },
    {
      id: 'mcq-2',
      title: 'Chapter 1',
      subject: 'History',
      sections: [],
      cardCount: 3,
      createdAt: '2026-01-02T00:00:00.000Z',
    },
  ];
  const flashcards: StudyFlashcard[] = [
    {
      id: 'fc-standalone',
      subjectId: 'subj-hist',
      sectionName: 'Chapter 1',
      q: 'Standalone Q',
      a: 'Standalone A',
      box: 1,
      dueAt: 0,
      flagged: false,
      createdAt: '2026-01-01T00:00:00.000Z',
    },
  ];
  const catalog = buildUnifiedDecksForSubjectOption(subj, flashcards, mcqDecks);
  assert.equal(catalog.length, 3, 'Two same-title MCQ decks + one standalone deck stay distinct');

  // Round-trip all practice modes with deckId & itemId
  for (const mode of ['library', 'flashcards', 'mcq', 'mixed', 'live'] as const) {
    const search = buildSearchFromNavigation({
      activeTab: 'practice',
      selectedSubjectId: 'subj-hist',
      practiceMode: mode,
      selectedDeckId: 'mcq-2',
      selectedItemId: 'li:mcq-2:card-9',
    });
    const parsed = parseNavigationFromSearch(search);
    assert.equal(parsed.activeTab, 'practice');
    assert.equal(parsed.practiceMode, mode);
    assert.equal(parsed.deckId, 'mcq-2');
    assert.equal(parsed.itemId, 'li:mcq-2:card-9');
  }

  // Legacy URLs still resolve cleanly
  const legacyFc = parseNavigationFromSearch('?tab=flashcards');
  assert.equal(legacyFc.activeTab, 'practice');
  assert.equal(legacyFc.practiceMode, 'flashcards');
  const legacyFcTarget = resolveNavigationTarget('flashcards', { deckId: 'mcq-1', itemId: 'li:mcq-1:c1' });
  assert.equal(legacyFcTarget.activeTab, 'practice');
  assert.equal(legacyFcTarget.practiceMode, 'flashcards');
  assert.equal(legacyFcTarget.deckId, 'mcq-1');
  assert.equal(legacyFcTarget.itemId, 'li:mcq-1:c1');
  const legacyNote = parseNavigationFromSearch('?tab=notes&note=top-42');
  assert.equal(legacyNote.activeTab, 'notes');
  assert.equal(legacyNote.topicId, 'top-42');
});

test('20-22. mcq-only session style, standalone cards, and 3-way merge preserve link/sync metadata', () => {
  const items = [
    {
      id: 'c1',
      question: 'What is 2+2?',
      answer: '4',
      section: 'Math',
      subjectName: 'Math',
      subjectId: 'subj-m',
      options: ['3', '4', '5', '6'],
      learningItemId: 'li:m1:c1',
      sourceMcqDeckId: 'm1',
      sourceMcqCardId: 'c1',
    },
    {
      id: 'c2',
      question: 'Standalone card without options?',
      answer: 'Yes',
      section: 'Math',
      subjectName: 'Math',
      subjectId: 'subj-m',
    },
  ];
  const mcqOnlyPlan = buildVariedStudySession(items, {
    style: 'mcq-only',
    filterMode: 'cram',
    waveSize: 10,
    memoryMap: {},
  });
  assert.ok(mcqOnlyPlan.queue.length >= 1);
  assert.ok(mcqOnlyPlan.queue.every((e) => e.format === 'mcq'));

  const unified = buildUnifiedLearningItems(
    [
      {
        id: 'fc-stand',
        subjectId: 'subj-m',
        sectionName: 'Math',
        q: 'Standalone',
        a: 'Answer',
        box: 1,
        dueAt: 0,
        flagged: false,
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ],
    []
  );
  assert.equal(unified.length, 1);
  assert.equal(unified[0].source, 'flashcard-only');

  const resolved = resolveFlashcardForPracticeItem(
    [
      {
        id: 'fc-wrong-deck',
        subjectId: 'subj-m',
        sectionName: 'Same Title',
        q: 'Same Q',
        a: 'Wrong A',
        box: 1,
        dueAt: 0,
        flagged: false,
        createdAt: '2026-01-01T00:00:00.000Z',
        sourceMcqDeckId: 'deck-other',
        sourceMcqCardId: 'c99',
        learningItemId: 'li:deck-other:c99',
      },
    ],
    {
      id: 'c1',
      question: 'Same Q',
      answer: 'Right A',
      section: 'Same Title',
      subjectName: 'Math',
      subjectId: 'subj-m',
      sourceMcqDeckId: 'deck-mine',
      sourceMcqCardId: 'c1',
      learningItemId: 'li:deck-mine:c1',
    },
    normPlain
  );
  assert.equal(resolved, undefined, 'Must never cross-match a flashcard owned by another MCQ deck');

  // 3-way merge preserves learning link & sync metadata fields
  const baseCard: StudyFlashcard = {
    id: 'fc-sync',
    subjectId: 'subj-hist',
    sectionName: 'Weimar',
    q: 'Q1',
    a: 'A1',
    box: 2,
    dueAt: 1000,
    lastReviewedAt: 1000,
    flagged: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    learningItemId: 'li:d1:c1',
    sourceMcqDeckId: 'd1',
    sourceMcqCardId: 'c1',
    sourceQuestionSnapshot: 'Q1',
    sourceAnswerSnapshot: 'A1',
  };
  const baseWs = makeEmptyWorkspace({ flashcards: [baseCard] });
  const localWs = makeEmptyWorkspace({
    flashcards: [{ ...baseCard, q: 'Q1 edited', userEdited: true }],
    updatedAt: '2026-01-02T00:00:00.000Z',
  });
  const remoteWs = makeEmptyWorkspace({
    flashcards: [{ ...baseCard, box: 3, lastReviewedAt: 2000, sourceDetached: true }],
    updatedAt: '2026-01-02T00:01:00.000Z',
  });
  const merged = mergeWorkspacesThreeWay(baseWs, localWs, remoteWs).merged.flashcards[0];
  assert.equal(merged.q, 'Q1 edited');
  assert.equal(merged.box, 3);
  assert.equal(merged.learningItemId, 'li:d1:c1');
  assert.equal(merged.sourceMcqDeckId, 'd1');
  assert.equal(merged.sourceMcqCardId, 'c1');
  assert.equal(merged.userEdited, true);
  assert.equal(merged.sourceDetached, true);
  assert.equal(merged.sourceQuestionSnapshot, 'Q1');
  assert.equal(merged.sourceAnswerSnapshot, 'A1');

  // Sanity check that global helpers work cleanly in Node (no localStorage crash)
  const delta = recordGlobalQuizOutcome({
    question: 'Check global helper',
    subjectName: 'History',
    section: 'Weimar',
    learningItemId: 'li:d1:global',
    sourceMcqDeckId: 'd1',
    sourceMcqCardId: 'global',
    correct: true,
    stageTested: 1,
    latencyMs: 2500,
    source: 'live-quiz',
    nowMs: 1_000_000,
  });
  assert.equal(delta.key, 'item::li:d1:global');
  syncFlashcardReviewToAdaptive(
    { ...baseCard, learningItemId: 'li:d1:global', sourceMcqDeckId: 'd1', sourceMcqCardId: 'global' },
    'History',
    3,
    { nowMs: 1_100_000 }
  );
  const mem = loadAdaptiveMemoryMap();
  assert.ok(typeof mem === 'object');
});
