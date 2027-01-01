import test from 'node:test';
import assert from 'node:assert/strict';

import {
  findPracticeDecksForTopic,
  getNotesForSubject,
  getSubjectResourceSummary,
  getTasksForSubject,
  hasUncategorizedNotesOrFolders,
  normalizeSubjectRef,
  resolveSourceNoteForDeck,
  UNCATEGORIZED_SUBJECT_ID,
} from '../src/domain/resources';
import { createEmptyStructuredNote } from '../src/lib/noteFormat';
import { moveFolderSafe, moveNoteSafe, sanitizeNoteFolders } from '../src/lib/notesExplorer';
import { createEmptyWorkspace } from '../src/lib/workspaceStore';
import { QuizDeckSummary, StudyTopic } from '../src/types';

function makeTopic(overrides: Partial<StudyTopic> & { id: string; name: string }): StudyTopic {
  return {
    subjectId: '',
    completed: false,
    notes: createEmptyStructuredNote(),
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeMcq(overrides: Partial<QuizDeckSummary> & { id: string; title: string }): QuizDeckSummary {
  return {
    subject: '',
    cardCount: 4,
    sections: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

test('resources domain selectors handle uncategorized notes, tasks, flashcards, and MCQs without creating dummy subjects', () => {
  const ws = createEmptyWorkspace();
  ws.subjects = [
    {
      id: 'subj_bio',
      name: 'Biology',
      examBoard: 'AQA',
      color: '#16a34a',
      examDate: '',
      weight: 2,
      createdAt: '2026-01-01T00:00:00.000Z',
    },
  ];
  ws.topics = [
    makeTopic({ id: 'top_enz', subjectId: 'subj_bio', name: 'Enzymes', confidence: 1 }),
    makeTopic({ id: 'top_loose', subjectId: '', name: 'Quick Revision Plan', noteOnly: true }),
    makeTopic({ id: 'top_spec', subjectId: 'subj_bio', name: 'Cell Spec', taskOnly: true, confidence: 1 }),
  ];
  ws.flashcards = [
    {
      id: 'fc_1',
      subjectId: 'subj_bio',
      topicId: 'top_enz',
      sectionName: 'Enzymes',
      q: 'What lowers activation energy?',
      a: 'An enzyme.',
      box: 1,
      dueAt: 500,
      flagged: false,
      createdAt: '2026-01-01T00:00:00.000Z',
    },
    {
      id: 'fc_2',
      subjectId: '',
      sectionName: 'Loose',
      q: 'Loose Q',
      a: 'Loose A',
      box: 1,
      dueAt: 500,
      flagged: false,
      createdAt: '2026-01-01T00:00:00.000Z',
    },
  ];
  ws.todos = [
    {
      id: 'td_1',
      title: 'Revise enzymes',
      subjectId: 'subj_bio',
      dueDate: '',
      priority: 2,
      done: false,
      createdAt: '2026-01-01T00:00:00.000Z',
    },
    {
      id: 'td_2',
      title: 'Buy highlighters',
      dueDate: '',
      priority: 1,
      done: false,
      createdAt: '2026-01-01T00:00:00.000Z',
    },
  ];

  const mcqs = [
    makeMcq({ id: 'mcq_enz', title: 'Enzymes', subject: 'Biology', cardCount: 6 }),
    makeMcq({ id: 'mcq_misc', title: 'Misc Quiz', subject: '', cardCount: 3 }),
  ];

  assert.equal(normalizeSubjectRef(UNCATEGORIZED_SUBJECT_ID), '');
  assert.equal(hasUncategorizedNotesOrFolders(ws), true);
  assert.deepEqual(
    getNotesForSubject(ws, UNCATEGORIZED_SUBJECT_ID).map((t) => t.id),
    ['top_loose']
  );
  assert.deepEqual(
    getTasksForSubject(ws, '').map((t) => t.id),
    ['td_2']
  );

  const bioSummary = getSubjectResourceSummary(ws, mcqs, 'subj_bio', 1000);
  assert.deepEqual(bioSummary, {
    noteCount: 1,
    flashcardCount: 1,
    dueFlashcardCount: 1,
    mcqCount: 1,
    openTaskCount: 1,
    weakTopicCount: 2,
  });

  const uncatSummary = getSubjectResourceSummary(ws, mcqs, UNCATEGORIZED_SUBJECT_ID, 1000);
  assert.deepEqual(uncatSummary, {
    noteCount: 1,
    flashcardCount: 1,
    dueFlashcardCount: 1,
    mcqCount: 1,
    openTaskCount: 1,
    weakTopicCount: 0,
  });
});

test('resolveSourceNoteForDeck and findPracticeDecksForTopic establish bidirectional note <-> practice links', () => {
  const ws = createEmptyWorkspace();
  ws.subjects = [
    {
      id: 'subj_bio',
      name: 'Biology',
      examBoard: 'AQA',
      color: '#16a34a',
      examDate: '',
      weight: 2,
      createdAt: '2026-01-01T00:00:00.000Z',
    },
  ];
  const enzNote = makeTopic({ id: 'top_enz', subjectId: 'subj_bio', name: 'Enzymes', noteOnly: true });
  const osmNote = makeTopic({ id: 'top_osm', subjectId: 'subj_bio', name: 'Osmosis', noteOnly: true });
  ws.topics = [enzNote, osmNote];
  ws.flashcards = [
    {
      id: 'fc_1',
      subjectId: 'subj_bio',
      topicId: 'top_enz',
      sectionName: 'Enzyme Kinetics',
      q: 'Q1',
      a: 'A1',
      box: 1,
      dueAt: 500,
      flagged: false,
      createdAt: '2026-01-01T00:00:00.000Z',
    },
  ];
  const mcqs = [
    makeMcq({ id: 'mcq_osm', title: 'Osmosis', subject: 'Biology', cardCount: 8 }),
  ];

  // Explicit topicId link on flashcard resolves note even when deck title differs
  const linkedByCard = resolveSourceNoteForDeck(ws, {
    deckTitle: 'Enzyme Kinetics',
    subjectId: 'subj_bio',
    flashcards: ws.flashcards,
  });
  assert.equal(linkedByCard?.id, 'top_enz');

  // Same-subject title match resolves source note for MCQ-only deck
  const linkedByTitle = resolveSourceNoteForDeck(ws, {
    deckTitle: 'Osmosis',
    subjectId: 'subj_bio',
  });
  assert.equal(linkedByTitle?.id, 'top_osm');

  // Reverse direction from note -> practice decks
  const enzPractice = findPracticeDecksForTopic(ws, mcqs, enzNote, 1000);
  assert.equal(enzPractice.flashcardDecks.length, 1);
  assert.equal(enzPractice.flashcardDecks[0].sectionName, 'Enzyme Kinetics');

  const osmPractice = findPracticeDecksForTopic(ws, mcqs, osmNote, 1000);
  assert.equal(osmPractice.mcqDecks.length, 1);
  assert.equal(osmPractice.mcqDecks[0].id, 'mcq_osm');
});

test('sanitizeNoteFolders and moveFolderSafe / moveNoteSafe preserve uncategorized folders and IDs', () => {
  const validSubjects = new Set(['subj_bio']);
  const sanitized = sanitizeNoteFolders(
    [
      { id: 'nf_uncat', subjectId: '', name: 'Scratch', createdAt: '2026-01-01T00:00:00.000Z' },
      { id: 'nf_bio', subjectId: 'subj_bio', name: 'Unit 1', createdAt: '2026-01-01T00:00:00.000Z' },
      { id: 'nf_orphan', subjectId: 'subj_deleted', name: 'Old', createdAt: '2026-01-01T00:00:00.000Z' },
    ],
    validSubjects
  );

  assert.deepEqual(
    sanitized.map((f) => f.id),
    ['nf_uncat', 'nf_bio']
  );

  const note = makeTopic({ id: 'top_n1', subjectId: 'subj_bio', name: 'Cell Cycle', noteFolderId: 'nf_bio' });
  const movedToUncat = moveNoteSafe([note], sanitized, 'top_n1', 'nf_uncat', '', 'inside', null);
  assert.equal(movedToUncat.moved, true);
  assert.equal(movedToUncat.topics[0].id, 'top_n1');
  assert.equal(movedToUncat.topics[0].subjectId, '');
  assert.equal(movedToUncat.topics[0].noteFolderId, 'nf_uncat');

  const folderMoved = moveFolderSafe(
    sanitized,
    movedToUncat.topics,
    'nf_uncat',
    null,
    'subj_bio',
    'inside',
    null
  );
  assert.equal(folderMoved.moved, true);
  assert.equal(folderMoved.folders.find((f) => f.id === 'nf_uncat')?.subjectId, 'subj_bio');
  assert.equal(folderMoved.topics[0].subjectId, 'subj_bio');
});
