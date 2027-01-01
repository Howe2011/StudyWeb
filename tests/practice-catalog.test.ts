import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildPracticeSubjectCatalog,
  buildUnifiedDecksForSubjectOption,
  filterUnifiedDecksByActivity,
  UNCATEGORIZED_SUBJECT_ID,
  UNCATEGORIZED_SUBJECT_LABEL,
} from '../src/features/practice/practiceCatalog';
import { assignDeckInWorkspaceFolders } from '../src/lib/folderTreeOps';
import { syncMcqToFlashcards } from '../src/lib/practiceSync';
import { createEmptyWorkspace } from '../src/lib/workspaceStore';
import { QuizDeckSummary, StudyFlashcard, StudySubject } from '../src/types';

function makeSubject(id: string, name: string): StudySubject {
  return {
    id,
    name,
    examBoard: 'AQA',
    color: '#2F5F8A',
    examDate: '',
    weight: 2,
    createdAt: '2026-01-01T00:00:00.000Z',
  };
}

function makeCard(overrides: Partial<StudyFlashcard> & { id: string }): StudyFlashcard {
  return {
    subjectId: '',
    sectionName: 'Core Deck',
    q: 'Question?',
    a: 'Answer.',
    box: 1,
    dueAt: 1000,
    flagged: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeMcqDeck(overrides: Partial<QuizDeckSummary> & { id: string; title: string }): QuizDeckSummary {
  return {
    subject: '',
    cardCount: 5,
    sections: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

test('buildPracticeSubjectCatalog groups uncategorized items under Uncategorized without inventing General', () => {
  const subjects = [makeSubject('subj_bio', 'Biology')];
  const flashcards = [
    makeCard({ id: 'fc_1', subjectId: '', sectionName: 'Loose Cards' }),
    makeCard({ id: 'fc_2', subjectId: 'subj_bio', sectionName: 'Enzymes' }),
  ];
  const mcqDecks = [
    makeMcqDeck({ id: 'mcq_1', title: 'Random Quiz', subject: '' }),
    makeMcqDeck({ id: 'mcq_2', title: 'Genetics', subject: 'Chemistry' }),
  ];

  const catalog = buildPracticeSubjectCatalog(subjects, ['Uncategorized'], flashcards, mcqDecks);
  assert.deepEqual(
    catalog.map((s) => ({ id: s.id, name: s.name, isUncat: Boolean(s.isUncategorized) })),
    [
      { id: 'subj_bio', name: 'Biology', isUncat: false },
      { id: '__mcq_subj__:Chemistry', name: 'Chemistry', isUncat: false },
      { id: UNCATEGORIZED_SUBJECT_ID, name: UNCATEGORIZED_SUBJECT_LABEL, isUncat: true },
    ]
  );
});

test('buildPracticeSubjectCatalog preserves an explicit user-created subject named General', () => {
  const subjects = [makeSubject('subj_gen', 'General'), makeSubject('subj_bio', 'Biology')];
  const catalog = buildPracticeSubjectCatalog(subjects, [], [], []);
  assert.equal(catalog.some((s) => s.id === 'subj_gen' && s.name === 'General'), true);
  assert.equal(catalog.some((s) => s.isUncategorized), false);
});

test('buildUnifiedDecksForSubjectOption never merges unrelated decks by title and combines only explicit links', () => {
  const bioOption = buildPracticeSubjectCatalog(
    [makeSubject('subj_bio', 'Biology')],
    [],
    [],
    []
  )[0];

  const flashcards = [
    makeCard({ id: 'fc_due', subjectId: 'subj_bio', sectionName: 'Enzymes', dueAt: 500, box: 1 }),
    makeCard({ id: 'fc_unlinked_cells', subjectId: 'subj_bio', sectionName: 'Cells', dueAt: 999999999, box: 4 }),
    makeCard({
      id: 'fc_linked_genetics',
      subjectId: 'subj_bio',
      sectionName: 'Genetics Quiz',
      sourceMcqDeckId: 'mcq_genetics',
      sourceMcqCardId: 'q1',
      learningItemId: 'li:mcq_genetics:q1',
      dueAt: 500,
      box: 2,
    }),
    makeCard({
      id: 'fc_orphan_linked',
      subjectId: 'subj_bio',
      sectionName: 'Old Quiz',
      sourceMcqDeckId: 'mcq_deleted_legacy',
      dueAt: 500,
    }),
  ];
  const mcqDecks = [
    makeMcqDeck({ id: 'mcq_cells_1', title: 'Cells', subject: 'Biology' }),
    makeMcqDeck({ id: 'mcq_cells_2', title: 'Cells', subject: 'Biology' }),
    makeMcqDeck({ id: 'mcq_genetics', title: 'Genetics Quiz', subject: 'Biology' }),
  ];

  const entries = buildUnifiedDecksForSubjectOption(bioOption, flashcards, mcqDecks, 1000);

  // 2 distinct same-title MCQ 'Cells' + 1 linked 'Genetics Quiz' + 1 unlinked FC 'Cells' + 1 FC 'Enzymes' + 1 orphan linked = 6
  assert.equal(entries.length, 6);
  assert.equal(entries.filter((e) => e.title === 'Cells' && e.mcqDeck).length, 2);
  assert.equal(entries.filter((e) => e.title === 'Cells' && !e.mcqDeck).length, 1);

  const linked = entries.find((e) => e.mcqDeck?.id === 'mcq_genetics');
  assert.ok(linked);
  assert.equal(linked.flashcards.length, 1);
  assert.equal(linked.flashcards[0].id, 'fc_linked_genetics');

  assert.deepEqual(
    filterUnifiedDecksByActivity(entries, { activityFilter: 'flashcards' }).length,
    4
  );
  assert.deepEqual(
    filterUnifiedDecksByActivity(entries, { activityFilter: 'mcq' }).map((e) => e.mcqDeck?.id),
    ['mcq_cells_1', 'mcq_cells_2', 'mcq_genetics']
  );
  assert.equal(
    filterUnifiedDecksByActivity(entries, { activityFilter: 'due' }).length,
    3
  );
  assert.deepEqual(
    filterUnifiedDecksByActivity(entries, { query: 'gene' }).map((e) => e.title),
    ['Genetics Quiz']
  );

  // Uncategorized decks sharing a title stay separate unless explicitly linked
  const uncatCatalog = buildPracticeSubjectCatalog(
    [],
    [],
    [makeCard({ id: 'fc_uncat', subjectId: '', sectionName: 'Loose Deck', dueAt: 500 })],
    [makeMcqDeck({ id: 'mcq_uncat', title: 'Loose Deck', subject: '' })]
  );
  const uncat = uncatCatalog.find((s) => s.id === UNCATEGORIZED_SUBJECT_ID)!;
  const uncatEntries = buildUnifiedDecksForSubjectOption(
    uncat,
    [makeCard({ id: 'fc_uncat', subjectId: '', sectionName: 'Loose Deck', dueAt: 500 })],
    [makeMcqDeck({ id: 'mcq_uncat', title: 'Loose Deck', subject: '' })],
    1000
  );
  assert.equal(uncatEntries.length, 2);
  assert.equal(uncatEntries.some((e) => e.mcqDeck?.id === 'mcq_uncat' && e.flashcards.length === 0), true);
  assert.equal(uncatEntries.some((e) => !e.mcqDeck && e.flashcards.length === 1), true);
});

test('syncMcqToFlashcards and assignDeckInWorkspaceFolders keep uncategorized items without creating General subjects', () => {
  const ws = createEmptyWorkspace();
  const synced = syncMcqToFlashcards(ws, {
    subjectName: '',
    deckTitle: 'Quick Mixed',
    cards: [{ question: 'Capital of France?', answer: 'Paris' }],
  });

  assert.equal(synced.addedCount, 1);
  assert.equal(synced.subjectId, '');
  assert.equal(synced.workspace.subjects.length, 0);
  assert.equal(synced.workspace.flashcards[0].subjectId, '');

  const wsWithFolder = {
    ...synced.workspace,
    mcqFolders: [
      {
        id: 'mf_uncat',
        subject: '',
        name: 'Inbox',
        deckIds: [],
        deckTitles: [],
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ],
  };

  const assigned = assignDeckInWorkspaceFolders(wsWithFolder, {
    entryTitle: 'Quick Mixed',
    entrySubjectId: '',
    entrySubjectName: '',
    entryMcqId: 'mcq_qm',
    destSubjectId: '',
    destSubjectName: '',
    targetFolderId: 'mf_uncat',
  });

  assert.equal(assigned.subjects.length, 0);
  assert.deepEqual(assigned.mcqFolders?.[0]?.deckIds, ['mcq_qm']);
  assert.equal(assigned.mcqFolders?.[0]?.deckTitles, undefined);

  const assignedFlashcardsOnly = assignDeckInWorkspaceFolders(wsWithFolder, {
    entryTitle: 'Quick Mixed',
    entrySubjectId: '',
    entrySubjectName: '',
    destSubjectId: '',
    destSubjectName: '',
    targetFolderId: 'mf_uncat',
  });
  assert.deepEqual(assignedFlashcardsOnly.mcqFolders?.[0]?.deckTitles, ['Quick Mixed']);
});
