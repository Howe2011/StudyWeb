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

test('buildContentLibraryItems exposes folder path adapters and provenance across notes, flashcards, and MCQs', () => {
  const { workspace, mcqs } = makeFixture();
  workspace.deckGroups = [
    {
      id: 'dg_1',
      name: 'Unit 1 / Cells',
      subjectId: 'subj_bio',
      sectionNames: ['Cell Transport'],
      createdAt: '2026-01-01T00:00:00.000Z',
    },
  ];
  workspace.mcqFolders = [
    {
      id: 'mf_1',
      name: 'Paper 2',
      subject: 'Geography',
      deckIds: ['mcq_1'],
      createdAt: '2026-01-01T00:00:00.000Z',
    },
  ];
  const items = buildContentLibraryItems(workspace, mcqs);
  const note = items.find((i) => i.type === 'note')!;
  const fc = items.find((i) => i.type === 'flashcards' && i.title === 'Cell Transport')!;
  const mcq = items.find((i) => i.type === 'mcq')!;

  assert.equal(note.folderPath, 'Paper 1');
  assert.equal(note.folderSourceLabel, 'Note folder');
  assert.equal(fc.folderPath, 'Unit 1 / Cells');
  assert.equal(fc.folderSourceLabel, 'Flashcard folder');
  assert.deepEqual(fc.flashcardIds, ['fc_1']);
  assert.equal(mcq.folderPath, 'Paper 2');
  assert.equal(mcq.folderSourceLabel, 'MCQ folder');
});

test('moveNoteToSubjectPreservingData preserves ID, content, formatting, and mirrors/reuses folder hierarchies safely', () => {
  const { workspace } = makeFixture();
  workspace.noteFolders!.push({
    id: 'fld_p1_sub',
    subjectId: 'subj_bio',
    parentFolderId: 'fld_p1',
    name: 'Cell Biology',
    order: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
  });
  workspace.topics = workspace.topics.map((t) =>
    t.id === 'top_osmosis'
      ? {
          ...t,
          noteFolderId: 'fld_p1_sub',
          noteParentTopicId: 'top_other_bio',
          notes: {
            ...t.notes,
            originalBackup: {
              savedAt: '2026-05-01T00:00:00.000Z',
              reason: 'smart-clean',
              summary: 'Original backup',
              sections: [],
              keyTerms: [],
              examTip: '',
              workedExample: '',
            },
          },
        }
      : t
  );

  // 1. Same-subject move without explicit folder is a no-op
  const sameSubj = moveNoteToSubjectPreservingData(workspace, 'top_osmosis', 'subj_bio');
  assert.equal(sameSubj, workspace);

  // 2. Cross-subject move mirrors nested folder hierarchy without deleting/mutating source folder
  const before = workspace.topics.find((t) => t.id === 'top_osmosis')!;
  const afterWs = moveNoteToSubjectPreservingData(workspace, 'top_osmosis', 'subj_geo');
  const after = afterWs.topics.find((t) => t.id === 'top_osmosis')!;

  assert.equal(after.id, before.id);
  assert.equal(after.subjectId, 'subj_geo');
  assert.deepEqual(after.notes, before.notes);
  assert.ok(after.noteFolderId && after.noteFolderId !== 'fld_p1_sub');

  const mirroredLeaf = afterWs.noteFolders!.find((f) => f.id === after.noteFolderId)!;
  assert.equal(mirroredLeaf.subjectId, 'subj_geo');
  assert.equal(mirroredLeaf.name, 'Cell Biology');
  const mirroredRoot = afterWs.noteFolders!.find((f) => f.id === mirroredLeaf.parentFolderId)!;
  assert.equal(mirroredRoot.subjectId, 'subj_geo');
  assert.equal(mirroredRoot.name, 'Paper 1');
  // Original source folders remain intact
  assert.ok(afterWs.noteFolders!.some((f) => f.id === 'fld_p1' && f.subjectId === 'subj_bio'));
  assert.ok(afterWs.noteFolders!.some((f) => f.id === 'fld_p1_sub' && f.subjectId === 'subj_bio'));

  // 3. Moving another note with same path reuses the existing destination folders instead of duplicating
  const folderCountBefore = afterWs.noteFolders!.length;
  const secondMove = moveNoteToSubjectPreservingData(
    {
      ...afterWs,
      topics: [
        ...afterWs.topics,
        {
          ...before,
          id: 'top_second',
          subjectId: 'subj_bio',
          noteFolderId: 'fld_p1_sub',
        },
      ],
    },
    'top_second',
    'subj_geo'
  );
  assert.equal(secondMove.noteFolders!.length, folderCountBefore);
  assert.equal(secondMove.topics.find((t) => t.id === 'top_second')!.noteFolderId, after.noteFolderId);

  // 4. Explicit targetFolderId: null moves note cleanly to destination root
  const toRoot = moveNoteToSubjectPreservingData(afterWs, 'top_osmosis', 'subj_geo', {
    targetFolderId: null,
  });
  assert.equal(toRoot.topics.find((t) => t.id === 'top_osmosis')!.noteFolderId, '');

  // 5. Orphaned/empty noteFolderId stays safely at root
  const orphanWs = moveNoteToSubjectPreservingData(
    {
      ...workspace,
      topics: workspace.topics.map((t) =>
        t.id === 'top_osmosis' ? { ...t, noteFolderId: 'missing_folder_id' } : t
      ),
    },
    'top_osmosis',
    'subj_geo'
  );
  assert.equal(orphanWs.topics.find((t) => t.id === 'top_osmosis')!.noteFolderId, '');
});

test('moveFlashcardDeckPreservingHistory preserves card ID, linkage, history, and updates deckGroups', () => {
  const { workspace } = makeFixture();
  workspace.deckGroups = [
    {
      id: 'dg_bio',
      name: 'Exam Prep',
      subjectId: 'subj_bio',
      sectionNames: ['Cell Transport'],
      createdAt: '2026-01-01T00:00:00.000Z',
    },
  ];
  workspace.flashcards[0] = {
    ...workspace.flashcards[0],
    sourceMcqDeckId: 'mcq_src',
    sourceMcqCardId: 'q_src',
    learningItemId: 'li:mcq_src:q_src',
  };
  const before = workspace.flashcards.find((c) => c.id === 'fc_1')!;
  const afterWs = moveFlashcardDeckPreservingHistory(
    workspace,
    'subj_bio',
    'Cell Transport',
    'subj_geo',
    'top_spec_only',
    { cardIds: ['fc_1'], preserveFolder: true }
  );
  const after = afterWs.flashcards.find((c) => c.id === 'fc_1')!;

  assert.equal(after.id, before.id);
  assert.equal(after.subjectId, 'subj_geo');
  assert.equal(after.topicId, 'top_spec_only');
  assert.equal(after.sourceMcqDeckId, 'mcq_src');
  assert.equal(after.sourceMcqCardId, 'q_src');
  assert.equal(after.learningItemId, 'li:mcq_src:q_src');
  assert.equal(after.box, before.box);
  assert.equal(after.ease, before.ease);
  assert.equal(after.intervalDays, before.intervalDays);
  assert.equal(after.reps, before.reps);
  assert.equal(after.lapses, before.lapses);
  assert.equal(after.lastReviewedAt, before.lastReviewedAt);
  assert.equal(
    afterWs.deckGroups!.some(
      (g) => g.subjectId === 'subj_geo' && g.name === 'Exam Prep' && g.sectionNames.includes('Cell Transport')
    ),
    true
  );
});
