import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildContentLibraryItems,
  filterAndSortLibraryItems,
  moveFlashcardDeckPreservingHistory,
  moveNoteToSubjectPreservingData,
} from '../src/lib/contentLibrary';
import { createEmptyStructuredNote } from '../src/lib/noteFormat';
import { createEmptyWorkspace } from '../src/lib/workspaceStore';
import type { QuizDeckSummary, WorkspaceData } from '../src/types';

function makeFixture(): { workspace: WorkspaceData; mcqs: QuizDeckSummary[] } {
  const ws = createEmptyWorkspace();
  ws.subjects = [
    {
      id: 'subj_bio',
      name: 'Biology',
      examBoard: 'AQA',
      color: '#2F5F8A',
      examDate: '2027-05-14',
      weight: 2,
      createdAt: '2026-01-01T00:00:00.000Z',
    },
    {
      id: 'subj_geo',
      name: 'Geography',
      examBoard: 'Edexcel',
      color: '#4D6B2A',
      examDate: '2027-06-02',
      weight: 2,
      createdAt: '2026-01-01T00:00:00.000Z',
    },
  ];
  ws.noteFolders = [
    {
      id: 'fld_p1',
      subjectId: 'subj_bio',
      name: 'Paper 1',
      order: 0,
      createdAt: '2026-01-01T00:00:00.000Z',
    },
  ];
  const bioNote = createEmptyStructuredNote();
  bioNote.sections = [
    {
      id: 'sec_1',
      heading: 'Osmosis',
      points: ['Net movement of water across a partially permeable membrane.'],
    },
  ];
  bioNote.updatedAt = '2026-05-10T10:00:00.000Z';

  ws.topics = [
    {
      id: 'top_osmosis',
      subjectId: 'subj_bio',
      name: 'Osmosis Notes',
      noteFolderId: 'fld_p1',
      completed: false,
      notes: bioNote,
      createdAt: '2026-05-01T00:00:00.000Z',
    },
    {
      id: 'top_spec_only',
      subjectId: 'subj_geo',
      name: 'Spec Only Row',
      taskOnly: true,
      completed: false,
      notes: createEmptyStructuredNote(),
      createdAt: '2026-05-01T00:00:00.000Z',
    },
  ];

  const now = Date.now();
  ws.flashcards = [
    {
      id: 'fc_1',
      subjectId: 'subj_bio',
      sectionName: 'Cell Transport',
      topicId: 'top_osmosis',
      q: 'What is osmosis?',
      a: 'Diffusion of water',
      box: 3,
      dueAt: now - 3600_000,
      flagged: false,
      reps: 4,
      ease: 2.6,
      lapses: 1,
      intervalDays: 6,
      lastReviewedAt: now - 86_400_000,
      createdAt: '2026-05-02T00:00:00.000Z',
    },
    {
      id: 'fc_2',
      subjectId: '',
      sectionName: 'Standalone Terms',
      q: 'Independent card?',
      a: 'Works without a subject',
      box: 1,
      dueAt: now + 86_400_000,
      flagged: false,
      reps: 0,
      createdAt: '2026-05-03T00:00:00.000Z',
    },
  ];

  const mcqs: QuizDeckSummary[] = [
    {
      id: 'mcq_1',
      title: 'Plate Tectonics Quiz',
      subject: 'Geography',
      cardCount: 15,
      sections: [{ name: 'Tectonics', count: 15 }],
      createdAt: '2026-05-04T00:00:00.000Z',
    },
  ];

  return { workspace: ws, mcqs };
}

test('buildContentLibraryItems aggregates notes, flashcards, and MCQs without duplicating storage', () => {
  const { workspace, mcqs } = makeFixture();
  const items = buildContentLibraryItems(workspace, mcqs);

  // taskOnly topic must not appear as a note; 1 note + 2 flashcard decks + 1 mcq deck = 4
  assert.equal(items.length, 4);
  assert.ok(items.some((i) => i.type === 'note' && i.title === 'Osmosis Notes' && i.folderPath === 'Paper 1'));
  assert.ok(items.some((i) => i.type === 'flashcards' && i.title === 'Cell Transport' && i.dueCount === 1));
  assert.ok(items.some((i) => i.type === 'flashcards' && i.title === 'Standalone Terms' && i.subjectName === 'Unassigned'));
  assert.ok(items.some((i) => i.type === 'mcq' && i.title === 'Plate Tectonics Quiz' && i.subjectId === 'subj_geo'));
});

test('filterAndSortLibraryItems supports type, subject, unassigned, search, and sort modes', () => {
  const { workspace, mcqs } = makeFixture();
  const items = buildContentLibraryItems(workspace, mcqs);

  assert.equal(
    filterAndSortLibraryItems(items, { typeFilter: 'flashcards', subjectFilter: 'all', query: '', sort: 'updated' }).length,
    2
  );
  assert.equal(
    filterAndSortLibraryItems(items, { typeFilter: 'all', subjectFilter: 'unassigned', query: '', sort: 'title' }).length,
    1
  );
  assert.equal(
    filterAndSortLibraryItems(items, { typeFilter: 'all', subjectFilter: 'all', query: 'tectonics', sort: 'title' })[0].mcqDeckId,
    'mcq_1'
  );
  assert.equal(
    filterAndSortLibraryItems(items, { typeFilter: 'all', subjectFilter: 'all', query: '', sort: 'due' })[0].flashcardSectionName,
    'Cell Transport'
  );
});

test('moveNoteToSubjectPreservingData preserves ID, content, and formatting', () => {
  const { workspace } = makeFixture();
  const before = workspace.topics.find((t) => t.id === 'top_osmosis')!;
  const afterWs = moveNoteToSubjectPreservingData(workspace, 'top_osmosis', 'subj_geo');
  const after = afterWs.topics.find((t) => t.id === 'top_osmosis')!;

  assert.equal(after.id, before.id);
  assert.equal(after.subjectId, 'subj_geo');
  assert.equal(after.noteFolderId, '');
  assert.deepEqual(after.notes, before.notes);
});

test('moveFlashcardDeckPreservingHistory preserves card ID, ease, interval, lapses, and reps', () => {
  const { workspace } = makeFixture();
  const before = workspace.flashcards.find((c) => c.id === 'fc_1')!;
  const afterWs = moveFlashcardDeckPreservingHistory(
    workspace,
    'subj_bio',
    'Cell Transport',
    'subj_geo',
    'top_spec_only'
  );
  const after = afterWs.flashcards.find((c) => c.id === 'fc_1')!;

  assert.equal(after.id, before.id);
  assert.equal(after.subjectId, 'subj_geo');
  assert.equal(after.topicId, 'top_spec_only');
  assert.equal(after.box, before.box);
  assert.equal(after.ease, before.ease);
  assert.equal(after.intervalDays, before.intervalDays);
  assert.equal(after.reps, before.reps);
  assert.equal(after.lapses, before.lapses);
  assert.equal(after.lastReviewedAt, before.lastReviewedAt);
});
