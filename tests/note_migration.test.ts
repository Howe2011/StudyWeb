import assert from 'node:assert/strict';
import test from 'node:test';
import {
  blocksToStructuredNote,
  encodeCollapsiblePoint,
  encodeLinkPoint,
  extractPlainTextFromNote,
  migrateNoteToV2,
  migrateWorkspaceNotes,
  NOTE_SCHEMA_VERSION,
  pushTransformSnapshot,
  restoreTransformSnapshot,
  rollbackNoteMigration,
  structuredNoteToBlocks,
  validateStructuredNote,
} from '../src/lib/noteSchema.ts';
import { encodeCalloutPoint, encodeCodePoint, encodeMathPoint } from '../src/lib/noteFormat.ts';
import { encodeNoteImagePoint } from '../src/lib/imageUtils.ts';
import type { StructuredNoteData, WorkspaceData } from '../src/types.ts';

test('migrates legacy structured note with all block types losslessly and preserves updatedAt', () => {
  const originalUpdatedAt = '2026-01-15T10:20:30.000Z';
  const legacyNote: StructuredNoteData = {
    summary: 'Photosynthesis converts light energy into chemical energy.',
    sections: [
      {
        id: 'sec_1',
        heading: 'Core Equation',
        accentColor: 'blue',
        partRole: 'core',
        points: [
          '### Light-dependent stage',
          '¶ Occurs in the thylakoid membranes.',
          'Chlorophyll absorbs light energy.',
          '↳ Electrons become excited.',
          encodeMathPoint('6CO_2 + 6H_2O \\rightarrow C_6H_{12}O_6 + 6O_2', 'Balanced Equation'),
          encodeCalloutPoint('warning', 'Do not confuse respiration with photosynthesis.', 'Exam Trap'),
          encodeCalloutPoint('tip', 'Always state both reactants and conditions.'),
          encodeCalloutPoint('important', 'Autotroph: produces its own food.', 'Definition'),
          encodeCodePoint('if (light > 0) rate++;', 'js'),
          encodeNoteImagePoint({ src: 'data:image/png;base64,AAA', caption: 'Chloroplast diagram' }),
          encodeCollapsiblePoint('Extra reading', 'Detailed cyclic photophosphorylation notes.', false),
          encodeLinkPoint('BBC Bitesize', 'https://www.bbc.co.uk/bitesize', 'Revision guide'),
          '@table-color:purple',
          '@table-caption:Comparison of stages',
          '| Stage | Location |',
          '| --- | --- |',
          '| Light-dependent | Thylakoid |',
          '| Calvin cycle | Stroma |',
          '⇒ Light absorbed → ATP formed → Sugar made',
          '@ol:1|First step',
          '@check:1|Review diagram',
          '@divider',
          '📌 [color:green] Key Fact | ATP is the energy currency.',
        ],
      },
    ],
    keyTerms: [{ id: 'kt_1', term: 'Stroma', definition: 'Fluid-filled matrix in chloroplasts' }],
    examTip: 'Mention limiting factors.',
    workedExample: 'At low light intensity, light is the limiting factor.',
    updatedAt: originalUpdatedAt,
  };

  const res = migrateNoteToV2(legacyNote, { preserveUpdatedAt: true });
  assert.equal(res.status, 'migrated');
  assert.equal(res.changed, true);
  assert.equal(res.note.schemaVersion, NOTE_SCHEMA_VERSION);
  assert.equal(res.note.updatedAt, originalUpdatedAt);
  assert.ok(res.note.originalBackup, 'should store recoverable original backup');
  assert.ok(Array.isArray(res.note.blocks) && res.note.blocks.length >= 16);

  // Verify callout tones are preserved round-trip (previously broken in NotionTopicEditor!)
  const warningBlock = res.note.blocks!.find((b) => b.type === 'callout' && b.tone === 'warning');
  const tipBlock = res.note.blocks!.find((b) => b.type === 'callout' && b.tone === 'tip');
  const defBlock = res.note.blocks!.find((b) => b.type === 'callout' && b.tone === 'definition');
  const mathBlock = res.note.blocks!.find((b) => b.type === 'math');
  const collapsibleBlock = res.note.blocks!.find((b) => b.type === 'collapsible');
  const linkBlock = res.note.blocks!.find((b) => b.type === 'link');
  const tableBlock = res.note.blocks!.find((b) => b.type === 'table');
  const flowBlock = res.note.blocks!.find((b) => b.type === 'flow');

  assert.ok(warningBlock, 'warning callout tone preserved');
  assert.ok(tipBlock, 'tip callout tone preserved');
  assert.ok(defBlock, 'definition callout tone preserved');
  assert.ok(mathBlock && mathBlock.label === 'Balanced Equation', 'math block preserved');
  assert.ok(collapsibleBlock && collapsibleBlock.title === 'Extra reading', 'collapsible preserved');
  assert.ok(linkBlock && linkBlock.url === 'https://www.bbc.co.uk/bitesize', 'link preserved');
  assert.ok(
    tableBlock && tableBlock.caption === 'Comparison of stages' && tableBlock.accentColor === 'purple',
    'table caption and color preserved'
  );
  assert.ok(flowBlock && flowBlock.steps.length === 3, 'flowchart steps preserved');

  // Round-trip back to StructuredNoteData and confirm warning/tip/definition stay intact
  const roundTripped = blocksToStructuredNote(res.note.blocks!, res.note);
  const blocksAgain = structuredNoteToBlocks(roundTripped);
  assert.ok(blocksAgain.some((b) => b.type === 'callout' && b.tone === 'warning'));
  assert.ok(blocksAgain.some((b) => b.type === 'callout' && b.tone === 'tip'));
  assert.ok(blocksAgain.some((b) => b.type === 'callout' && b.tone === 'definition'));
  assert.ok(blocksAgain.some((b) => b.type === 'collapsible' && b.title === 'Extra reading'));

  // Idempotency: migrating an already-v2 note is a strict no-op
  const second = migrateNoteToV2(res.note);
  assert.equal(second.status, 'already-current');
  assert.equal(second.changed, false);
});

test('preserves originalHtml / legacyHtml documents verbatim without destructive rewrite', () => {
  const htmlNote: StructuredNoteData = {
    summary: '',
    sections: [],
    keyTerms: [],
    examTip: '',
    workedExample: '',
    originalHtml: '<div class="gdoc"><h1>Treaty of Versailles</h1><table><tr><td>1919</td></tr></table></div>',
    preferOriginalFormat: true,
    updatedAt: '2026-02-01T12:00:00.000Z',
  };

  const res = migrateNoteToV2(htmlNote);
  assert.equal(res.status, 'preserved-legacy');
  assert.equal(res.note.originalHtml, htmlNote.originalHtml);
  assert.equal(res.note.preferOriginalFormat, true);
  assert.equal(res.note.migrationMeta?.preservedOriginal, true);
});

test('handles malformed/partial notes gracefully and never crashes', () => {
  const bad = migrateNoteToV2(null);
  assert.equal(bad.status, 'failed');
  assert.equal(bad.note.schemaVersion, NOTE_SCHEMA_VERSION);
  assert.equal(validateStructuredNote(bad.note).valid, true);

  const dupIds = migrateNoteToV2({
    summary: 'Partial',
    sections: [
      { id: 'same', heading: 'One', points: ['A'] },
      { id: 'same', heading: 'Two', points: ['B'] },
      null as unknown as { id: string; heading: string; points: string[] },
    ],
    updatedAt: '2026-02-02T00:00:00.000Z',
  });
  assert.equal(dupIds.status, 'migrated');
  assert.equal(dupIds.note.sections.length, 2);
  assert.notEqual(dupIds.note.sections[0].id, dupIds.note.sections[1].id);
  assert.ok(dupIds.warnings.length >= 2);
});

test('rollbackNoteMigration and transform snapshots restore prior state accurately', () => {
  const original: StructuredNoteData = {
    summary: 'Original summary',
    sections: [{ id: 's1', heading: 'Intro', points: ['Original point'] }],
    keyTerms: [],
    examTip: '',
    workedExample: '',
    updatedAt: '2026-02-03T00:00:00.000Z',
  };
  const mig = migrateNoteToV2(original).note;
  const withSnap = pushTransformSnapshot(mig, 'Before Smart Structure', 'smart-clean');
  const modified: StructuredNoteData = {
    ...withSnap,
    summary: 'Changed summary',
    sections: [{ id: 's1', heading: 'Intro', points: ['Changed point'] }],
  };

  const undone = restoreTransformSnapshot(modified);
  assert.ok(undone);
  assert.equal(undone!.summary, 'Original summary');
  assert.deepEqual(undone!.sections[0].points, ['Original point']);

  const rolledBack = rollbackNoteMigration(modified);
  assert.ok(rolledBack);
  assert.equal(rolledBack!.summary, 'Original summary');
  assert.deepEqual(rolledBack!.sections[0].points, ['Original point']);
});

test('migrateWorkspaceNotes produces accurate report across mixed note formats', () => {
  const ws = {
    version: 2,
    subjects: [{ id: 'sub1', name: 'Biology', color: '#4D6B2A', createdAt: '' }],
    topics: [
      {
        id: 't1',
        subjectId: 'sub1',
        name: 'Legacy Note',
        createdAt: '',
        notes: {
          summary: 'S',
          sections: [{ id: 's1', heading: 'H', points: ['P'] }],
          keyTerms: [],
          examTip: '',
          workedExample: '',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
      },
      {
        id: 't2',
        subjectId: 'sub1',
        name: 'HTML Doc',
        createdAt: '',
        notes: {
          summary: '',
          sections: [],
          keyTerms: [],
          examTip: '',
          workedExample: '',
          legacyHtml: '<p>Legacy</p>',
          preferOriginalFormat: true,
          updatedAt: '2026-01-02T00:00:00.000Z',
        },
      },
    ],
    flashcards: [],
    deckGroups: [],
    todos: [],
    calendarBlocks: [],
    plannerPrefs: { weekdayStart: '16:00', weekendStart: '09:00', availHours: {} },
    studyMinutesLogged: 0,
    studyStreakDays: 0,
    lastStudyDate: '',
    dailyGoalMinutes: 60,
    scratchpad: '',
    studyLog: [],
    paperScores: [],
    customCountdowns: [],
    updatedAt: '',
  } as unknown as WorkspaceData;

  const first = migrateWorkspaceNotes(ws);
  assert.equal(first.report.totalTopics, 2);
  assert.equal(first.report.migratedCount, 1);
  assert.equal(first.report.preservedLegacyCount, 1);

  const plain = extractPlainTextFromNote(first.workspace.topics[0].notes);
  assert.ok(plain.includes('S') && plain.includes('H') && plain.includes('P'));
});
