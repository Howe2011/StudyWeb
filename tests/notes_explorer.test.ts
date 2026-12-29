import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canMoveFolderInto,
  cleanupBlankNotes,
  deleteFolderPromotingChildren,
  getFolderBreadcrumbLabel,
  getImmediateFolderChildren,
  isNoteGenuinelyBlank,
  migrateLegacyHierarchyToFolders,
  moveFolderSafe,
  moveNoteSafe,
  sanitizeNoteFolders,
  searchAllNotes,
} from '../src/lib/notesExplorer.ts';
import { createEmptyStructuredNote, isNoteEmpty } from '../src/lib/noteFormat.ts';
import { blocksToStructuredNote } from '../src/lib/noteSchema.ts';
import { createEmptyWorkspace } from '../src/lib/workspaceStore.ts';
import type { NoteFolder, StructuredNoteData, StudySubject, StudyTopic, WorkspaceData } from '../src/types.ts';

function emptyNote(updatedAt = '2025-01-01T00:00:00.000Z'): StructuredNoteData {
  return {
    summary: '',
    sections: [],
    keyTerms: [],
    examTip: '',
    workedExample: '',
    updatedAt,
  };
}

function noteWithText(text: string, updatedAt = '2025-01-01T00:00:00.000Z'): StructuredNoteData {
  return {
    ...emptyNote(updatedAt),
    blocks: [{ id: 'b1', type: 'paragraph', text }],
  };
}

test('isNoteGenuinelyBlank detects empty markup and preserves meaningful content', () => {
  assert.equal(isNoteGenuinelyBlank(undefined), true);
  assert.equal(isNoteGenuinelyBlank(emptyNote()), true);
  assert.equal(
    isNoteGenuinelyBlank({
      ...emptyNote(),
      legacyHtml: '<p><br></p><p>&nbsp;  \u200B </p>',
    }),
    true
  );
  assert.equal(
    isNoteGenuinelyBlank({
      ...emptyNote(),
      blocks: [{ id: 'p1', type: 'paragraph', text: '   \u00A0\u200B  ' }],
    }),
    true
  );

  // New empty note starts with no placeholder Core Concepts section
  const brandNew = createEmptyStructuredNote();
  assert.deepEqual(brandNew.sections, []);
  assert.equal(isNoteGenuinelyBlank(brandNew), true);
  assert.equal(isNoteEmpty(brandNew), true);

  // Notes with only a "Core Concepts" heading are blank
  const coreOnlyBlocks: StructuredNoteData = {
    ...emptyNote(),
    blocks: [{ id: 'h1', type: 'heading', level: 2, text: 'Core Concepts' }],
  };
  assert.equal(isNoteGenuinelyBlank(coreOnlyBlocks), true);
  assert.equal(isNoteEmpty(coreOnlyBlocks), true);

  const coreOnlySection: StructuredNoteData = {
    ...emptyNote(),
    sections: [{ id: 's1', heading: 'Core Concepts', points: [] }],
  };
  assert.equal(isNoteGenuinelyBlank(coreOnlySection), true);
  assert.equal(isNoteEmpty(coreOnlySection), true);

  const coreOnlyHtml: StructuredNoteData = {
    ...emptyNote(),
    legacyHtml: '<h2>Core Concepts</h2><p><br></p>',
  };
  assert.equal(isNoteGenuinelyBlank(coreOnlyHtml), true);
  assert.equal(isNoteEmpty(coreOnlyHtml), true);

  // Core Concepts heading WITH real content is preserved
  const coreWithBody: StructuredNoteData = {
    ...emptyNote(),
    blocks: [
      { id: 'h1', type: 'heading', level: 2, text: 'Core Concepts' },
      { id: 'p1', type: 'paragraph', text: 'Plate tectonics shapes Earth.' },
    ],
  };
  assert.equal(isNoteGenuinelyBlank(coreWithBody), false);
  assert.equal(isNoteEmpty(coreWithBody), false);

  // Empty headings/paragraphs do not emit ghost sections in blocksToStructuredNote
  const emptied = blocksToStructuredNote([
    { id: 'h_empty', type: 'heading', level: 2, text: '   ' },
    { id: 'p_empty', type: 'paragraph', text: '' },
  ]);
  assert.deepEqual(emptied.sections, []);
  assert.equal(isNoteGenuinelyBlank(emptied), true);
  assert.equal(isNoteEmpty(emptied), true);

  // Preserve meaningful blocks and metadata
  assert.equal(isNoteGenuinelyBlank(noteWithText('Plate boundaries cause earthquakes')), false);
  assert.equal(
    isNoteGenuinelyBlank({
      ...emptyNote(),
      blocks: [{ id: 'i1', type: 'image', src: 'data:image/png;base64,abc', alt: 'Diagram' }],
    }),
    false
  );
  assert.equal(
    isNoteGenuinelyBlank({
      ...emptyNote(),
      blocks: [{ id: 't1', type: 'table', headers: ['A'], rows: [['1']] }],
    }),
    false
  );
  assert.equal(
    isNoteGenuinelyBlank({
      ...emptyNote(),
      blocks: [{ id: 'm1', type: 'math', latex: 'E=mc^2' }],
    }),
    false
  );
  assert.equal(
    isNoteGenuinelyBlank({
      ...emptyNote(),
      blocks: [{ id: 'c1', type: 'code', language: 'ts', code: 'const x = 1;' }],
    }),
    false
  );
  assert.equal(
    isNoteGenuinelyBlank({
      ...emptyNote(),
      blocks: [{ id: 'k1', type: 'callout', tone: 'tip', title: 'Tip', body: 'Check units' }],
    }),
    false
  );
  assert.equal(
    isNoteGenuinelyBlank({
      ...emptyNote(),
      blocks: [{ id: 'l1', type: 'link', label: 'BBC Bitesize', url: 'https://bbc.co.uk' }],
    }),
    false
  );
  assert.equal(
    isNoteGenuinelyBlank({
      ...emptyNote(),
      blocks: [{ id: 'f1', type: 'flow', steps: ['Input', 'Output'] }],
    }),
    false
  );
  assert.equal(
    isNoteGenuinelyBlank({
      ...emptyNote(),
      keyTerms: [{ id: 'kt1', term: 'Erosion', definition: 'Wearing away' }],
    }),
    false
  );
  assert.equal(
    isNoteGenuinelyBlank({
      ...emptyNote(),
      legacyHtml: '<p><img src="data:image/png;base64,xyz" /></p>',
    }),
    false
  );
});

test('migrateLegacyHierarchyToFolders converts legacy parent topics without losing content and is idempotent', () => {
  const topics: StudyTopic[] = [
    {
      id: 't_paper1',
      subjectId: 'geo',
      name: 'Paper 1',
      notes: noteWithText('Overview of Paper 1'),
      createdAt: '2025-01-01T00:00:00.000Z',
    },
    {
      id: 't_plates',
      subjectId: 'geo',
      parentTopicId: 't_paper1',
      name: 'Plate boundaries',
      noteOnly: true,
      notes: noteWithText('Divergent and convergent'),
      createdAt: '2025-01-02T00:00:00.000Z',
    },
    {
      id: 't_spec',
      subjectId: 'geo',
      name: 'Spec Point 1.1',
      taskOnly: true,
      notes: emptyNote(),
      createdAt: '2025-01-03T00:00:00.000Z',
    },
  ];

  const first = migrateLegacyHierarchyToFolders(topics, []);
  assert.equal(first.changed, true);
  assert.equal(first.folders.length, 1);
  assert.equal(first.folders[0].id, 'nf_mig_t_paper1');
  assert.equal(first.folders[0].name, 'Paper 1');
  assert.equal(first.folders[0].specTopicId, 't_paper1');

  const migratedParent = first.topics.find((t) => t.id === 't_paper1');
  const migratedChild = first.topics.find((t) => t.id === 't_plates');
  const specPoint = first.topics.find((t) => t.id === 't_spec');

  // Legacy parent topic content is preserved inside its own folder!
  assert.equal(migratedParent?.noteFolderId, 'nf_mig_t_paper1');
  assert.equal(migratedParent?.notes.blocks?.[0].type, 'paragraph');
  assert.equal(migratedChild?.noteFolderId, 'nf_mig_t_paper1');
  assert.equal(specPoint?.taskOnly, true);
  assert.equal(specPoint?.noteFolderId, undefined);

  // Re-running migration is completely idempotent
  const second = migrateLegacyHierarchyToFolders(first.topics, first.folders);
  assert.equal(second.changed, false);
  assert.equal(second.folders.length, 1);
});

test('moveFolderSafe blocks self/descendant cycles and updates full subtree across subjects', () => {
  const folders: NoteFolder[] = [
    { id: 'f_p1', subjectId: 'geo', name: 'Paper 1', order: 0, createdAt: '2025-01-01T00:00:00.000Z' },
    { id: 'f_t4', subjectId: 'geo', parentFolderId: 'f_p1', name: 'Topic 4', order: 0, createdAt: '2025-01-01T00:00:00.000Z' },
    { id: 'f_other', subjectId: 'geo', name: 'Paper 2', order: 1, createdAt: '2025-01-01T00:00:00.000Z' },
  ];
  const topics: StudyTopic[] = [
    { id: 'n1', subjectId: 'geo', noteFolderId: 'f_t4', name: 'Earthquakes', noteOnly: true, notes: noteWithText('Seismic'), createdAt: '2025-01-01T00:00:00.000Z' },
  ];

  // Block cycle: self and descendant
  assert.equal(canMoveFolderInto(folders, 'f_p1', 'f_p1'), false);
  assert.equal(canMoveFolderInto(folders, 'f_p1', 'f_t4'), false);
  assert.equal(moveFolderSafe(folders, topics, 'f_p1', 'f_t4', 'geo', 'inside').moved, false);

  // Sibling reorder: move Paper 2 before Paper 1
  const reordered = moveFolderSafe(folders, topics, 'f_other', null, 'geo', 'before', 'f_p1');
  assert.equal(reordered.moved, true);
  const rootChildren = getImmediateFolderChildren('geo', null, reordered.folders, reordered.topics);
  assert.deepEqual(
    rootChildren.folders.map((f) => f.id),
    ['f_other', 'f_p1']
  );

  // Cross-subject subtree move: moves f_p1, f_t4, AND note n1 into 'hist'
  const cross = moveFolderSafe(folders, topics, 'f_p1', null, 'hist', 'inside');
  assert.equal(cross.moved, true);
  assert.equal(cross.folders.find((f) => f.id === 'f_p1')?.subjectId, 'hist');
  assert.equal(cross.folders.find((f) => f.id === 'f_t4')?.subjectId, 'hist');
  assert.equal(cross.topics.find((t) => t.id === 'n1')?.subjectId, 'hist');
});

test('moveNoteSafe reorders siblings and moves notes across folders and subjects', () => {
  const folders: NoteFolder[] = [
    { id: 'f1', subjectId: 'geo', name: 'Hazards', createdAt: '2025-01-01T00:00:00.000Z' },
    { id: 'f2', subjectId: 'hist', name: 'Cold War', createdAt: '2025-01-01T00:00:00.000Z' },
  ];
  const topics: StudyTopic[] = [
    { id: 'n1', subjectId: 'geo', noteFolderId: 'f1', noteOrder: 0, name: 'A', noteOnly: true, notes: noteWithText('a'), createdAt: '2025-01-01T00:00:00.000Z' },
    { id: 'n2', subjectId: 'geo', noteFolderId: 'f1', noteOrder: 1, name: 'B', noteOnly: true, notes: noteWithText('b'), createdAt: '2025-01-01T00:00:00.000Z' },
  ];

  const movedOrder = moveNoteSafe(topics, folders, 'n2', 'f1', 'geo', 'before', 'n1');
  assert.equal(movedOrder.moved, true);
  const children = getImmediateFolderChildren('geo', 'f1', folders, movedOrder.topics);
  assert.deepEqual(
    children.notes.map((n) => n.id),
    ['n2', 'n1']
  );

  const cross = moveNoteSafe(topics, folders, 'n1', 'f2', 'hist', 'inside');
  assert.equal(cross.moved, true);
  assert.equal(cross.topics.find((t) => t.id === 'n1')?.subjectId, 'hist');
  assert.equal(cross.topics.find((t) => t.id === 'n1')?.noteFolderId, 'f2');
});

test('deleteFolderPromotingChildren never destroys nested subfolders or notes', () => {
  const folders: NoteFolder[] = [
    { id: 'f_root', subjectId: 'geo', name: 'Paper 1', createdAt: '2025-01-01T00:00:00.000Z' },
    { id: 'f_mid', subjectId: 'geo', parentFolderId: 'f_root', name: 'Topic 4', createdAt: '2025-01-01T00:00:00.000Z' },
    { id: 'f_leaf', subjectId: 'geo', parentFolderId: 'f_mid', name: 'Case Studies', createdAt: '2025-01-01T00:00:00.000Z' },
  ];
  const topics: StudyTopic[] = [
    { id: 'n1', subjectId: 'geo', noteFolderId: 'f_mid', name: 'Volcanoes', noteOnly: true, notes: noteWithText('Lava'), createdAt: '2025-01-01T00:00:00.000Z' },
  ];

  const res = deleteFolderPromotingChildren(folders, topics, 'f_mid');
  assert.equal(res.folders.some((f) => f.id === 'f_mid'), false);
  assert.equal(res.folders.find((f) => f.id === 'f_leaf')?.parentFolderId, 'f_root');
  assert.equal(res.topics.find((t) => t.id === 'n1')?.noteFolderId, 'f_root');
});

test('sanitizeNoteFolders breaks cycles and strips invalid cross-subject parents', () => {
  const bad: NoteFolder[] = [
    { id: 'a', subjectId: 'geo', parentFolderId: 'b', name: 'A', createdAt: '2025-01-01T00:00:00.000Z' },
    { id: 'b', subjectId: 'geo', parentFolderId: 'a', name: 'B', createdAt: '2025-01-01T00:00:00.000Z' },
    { id: 'c', subjectId: 'hist', parentFolderId: 'a', name: 'C', createdAt: '2025-01-01T00:00:00.000Z' },
  ];
  const clean = sanitizeNoteFolders(bad);
  assert.equal(clean.find((f) => f.id === 'c')?.parentFolderId, undefined);
  assert.equal(getFolderBreadcrumbLabel('b', clean).length > 0, true);
});

test('searchAllNotes returns global results with exact subject and folder path', () => {
  const subjects: StudySubject[] = [
    { id: 'geo', name: 'Geography', examBoard: 'AQA', color: '#2563eb', examDate: '', weight: 1, createdAt: '2025-01-01T00:00:00.000Z' },
    { id: 'hist', name: 'History', examBoard: 'AQA', color: '#7c3aed', examDate: '', weight: 1, createdAt: '2025-01-01T00:00:00.000Z' },
  ];
  const folders: NoteFolder[] = [
    { id: 'f1', subjectId: 'geo', name: 'Paper 1', createdAt: '2025-01-01T00:00:00.000Z' },
    { id: 'f2', subjectId: 'geo', parentFolderId: 'f1', name: 'Topic 4', createdAt: '2025-01-01T00:00:00.000Z' },
  ];
  const topics: StudyTopic[] = [
    { id: 'n1', subjectId: 'geo', noteFolderId: 'f2', name: 'Earthquakes', noteOnly: true, notes: noteWithText('Tectonic plates shift along fault lines'), createdAt: '2025-01-01T00:00:00.000Z' },
    { id: 'n2', subjectId: 'hist', name: 'Treaty of Versailles', noteOnly: true, notes: noteWithText('Signed in 1919'), createdAt: '2025-01-01T00:00:00.000Z' },
    { id: 'spec1', subjectId: 'geo', name: 'Earthquakes Spec', taskOnly: true, notes: emptyNote(), createdAt: '2025-01-01T00:00:00.000Z' },
  ];

  const hits = searchAllNotes('fault lines', subjects, folders, topics);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].topic.id, 'n1');
  assert.equal(hits[0].subject?.name, 'Geography');
  assert.equal(hits[0].folderPathLabel, 'Paper 1 / Topic 4');
});

test('cleanupBlankNotes removes blank standalone notes, demotes blank legacy topics, and keeps folders & meaningful notes', () => {
  const nowMs = Date.parse('2025-06-01T12:00:00.000Z');
  const oldIso = '2025-01-01T00:00:00.000Z';
  const freshIso = '2025-06-01T11:59:55.000Z';

  const ws: WorkspaceData = {
    ...createEmptyWorkspace(),
    noteFolders: [{ id: 'empty_folder', subjectId: 'geo', name: 'Keep Empty Folder', createdAt: oldIso }],
    topics: [
      { id: 'blank_old', subjectId: 'geo', name: 'Blank', noteOnly: true, notes: { ...emptyNote(oldIso), legacyHtml: '<p><br></p>' }, createdAt: oldIso },
      { id: 'blank_fresh', subjectId: 'geo', name: 'Just Created', noteOnly: true, notes: emptyNote(freshIso), createdAt: freshIso },
      { id: 'blank_protected', subjectId: 'geo', name: 'Open Note', noteOnly: true, notes: emptyNote(oldIso), createdAt: oldIso },
      { id: 'legacy_blank', subjectId: 'geo', name: 'Spec Shared', notes: emptyNote(oldIso), createdAt: oldIso },
      { id: 'with_text', subjectId: 'geo', name: 'Real Note', noteOnly: true, notes: noteWithText('Keep me', oldIso), createdAt: oldIso },
      {
        id: 'with_timeline',
        subjectId: 'hist',
        name: 'Timeline Note',
        noteOnly: true,
        notes: emptyNote(oldIso),
        timelineEvents: [{ id: 'ev1', date: '1918', title: 'Armistice', detail: 'End of WWI' }],
        createdAt: oldIso,
      },
      { id: 'already_task', subjectId: 'geo', name: 'Spec Item', taskOnly: true, notes: emptyNote(oldIso), createdAt: oldIso },
    ],
    updatedAt: oldIso,
  };

  const res = cleanupBlankNotes(ws, {
    protectTopicIds: new Set(['blank_protected']),
    graceMs: 30_000,
    nowMs,
  });

  assert.equal(res.changed, true);
  assert.deepEqual(res.removedIds, ['blank_old']);
  assert.deepEqual(res.demotedIds, ['legacy_blank']);

  // Empty folder is untouched
  assert.equal(res.workspace.noteFolders?.length, 1);
  // Fresh, protected, meaningful, timeline, and taskOnly items preserved
  const ids = new Set(res.workspace.topics.map((t) => t.id));
  assert.equal(ids.has('blank_old'), false);
  assert.equal(ids.has('blank_fresh'), true);
  assert.equal(ids.has('blank_protected'), true);
  assert.equal(ids.has('with_text'), true);
  assert.equal(ids.has('with_timeline'), true);
  assert.equal(ids.has('already_task'), true);
  // Legacy shared topic demoted safely to taskOnly: true
  assert.equal(res.workspace.topics.find((t) => t.id === 'legacy_blank')?.taskOnly, true);

  // Reload cleanup mode (graceMs: 0, maxUpdatedMs: bootMs) deletes even recently emptied Core Concepts-only notes
  // while still protecting notes created/edited after boot.
  const bootMs = Date.parse('2025-06-01T12:00:00.000Z');
  const reloadWs: WorkspaceData = {
    ...createEmptyWorkspace(),
    topics: [
      {
        id: 'core_just_emptied',
        subjectId: 'geo',
        name: 'Emptied Before Reload',
        noteOnly: true,
        notes: {
          ...emptyNote('2025-06-01T11:59:59.000Z'),
          blocks: [{ id: 'h1', type: 'heading', level: 2, text: 'Core Concepts' }],
        },
        createdAt: oldIso,
      },
      {
        id: 'created_after_boot',
        subjectId: 'geo',
        name: 'Brand New Post-Boot',
        noteOnly: true,
        notes: emptyNote('2025-06-01T12:00:00.500Z'),
        createdAt: '2025-06-01T12:00:00.500Z',
      },
    ],
    updatedAt: '2025-06-01T12:00:00.500Z',
  };
  const reloadRes = cleanupBlankNotes(reloadWs, {
    graceMs: 0,
    maxUpdatedMs: bootMs,
    nowMs: bootMs + 1000,
  });
  assert.deepEqual(reloadRes.removedIds, ['core_just_emptied']);
  assert.equal(reloadRes.workspace.topics.some((t) => t.id === 'created_after_boot'), true);
});
