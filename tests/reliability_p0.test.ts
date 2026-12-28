import assert from 'node:assert/strict';
import test from 'node:test';
import {
  insertBlocksIntoList,
  migrateNoteToV2,
  rollbackNoteMigration,
  rollbackNoteMigrationAsync,
} from '../src/lib/noteSchema.ts';
import { decideManifestPublish } from '../src/lib/syncProtocol.ts';
import type { StructuredNoteData } from '../src/types.ts';

test('P0: large-note (>100KB) backup stores complete content without truncation and restores identically', async () => {
  const largePoints = Array.from(
    { length: 600 },
    (_, i) => `Point ${i + 1}: ` + 'Detailed revision content for large note backup verification. '.repeat(3)
  );
  const bigHtml = `<div>${'<p>Original HTML paragraph preserved verbatim.</p>'.repeat(1200)}</div>`;
  const largeNote: StructuredNoteData = {
    summary: 'Large document summary',
    sections: [
      { id: 'sec_big_1', heading: 'Chapter 1', points: largePoints.slice(0, 300) },
      { id: 'sec_big_2', heading: 'Chapter 2', points: largePoints.slice(300) },
    ],
    keyTerms: [{ id: 'kt_big', term: 'Completeness', definition: 'No truncation allowed.' }],
    examTip: 'Always verify backups.',
    workedExample: '600 points across 2 sections.',
    originalHtml: bigHtml,
    preferOriginalFormat: false,
    updatedAt: '2026-03-01T10:00:00.000Z',
  };

  const mig = migrateNoteToV2(largeNote, { preserveUpdatedAt: true });
  assert.equal(mig.status, 'migrated');
  assert.ok(mig.note.originalBackup?.externalBackupId, 'should persist full backup externally');
  assert.ok((mig.note.originalBackup?.fullByteLength || 0) > 100_000);

  // Simulate destructive edit after migration
  const mutated: StructuredNoteData = {
    ...mig.note,
    summary: 'Accidentally wiped',
    sections: [],
    originalHtml: undefined,
  };

  const restoredSync = rollbackNoteMigration(mutated);
  assert.ok(restoredSync, 'sync rollback should restore from in-session cache');
  assert.equal(restoredSync!.summary, 'Large document summary');
  assert.equal(restoredSync!.sections.length, 2);
  assert.equal(restoredSync!.sections[0].points.length, 300);
  assert.equal(restoredSync!.sections[1].points.length, 300);
  assert.equal(restoredSync!.sections[1].points[299], largePoints[599]);
  assert.equal(restoredSync!.originalHtml, bigHtml);

  const restoredAsync = await rollbackNoteMigrationAsync(mutated);
  assert.ok(restoredAsync);
  assert.equal(restoredAsync!.sections[1].points.length, 300);
  assert.equal(restoredAsync!.originalHtml, bigHtml);
});

test('P0: failed migration never overwrites or blanks out original note data', () => {
  const corrupt = 'not-an-object' as unknown;
  const res = migrateNoteToV2(corrupt);
  assert.equal(res.status, 'failed');
  assert.equal(res.changed, false);
  assert.equal(res.note, corrupt);

  const nullRes = migrateNoteToV2(null);
  assert.equal(nullRes.status, 'failed');
  assert.equal(nullRes.changed, false);
  assert.equal(nullRes.note, null);
});

test('P0: manifest compare-and-swap blocks concurrent device revision overwrites', () => {
  // No remote manifest yet -> allow first publish
  assert.deepEqual(
    decideManifestPublish({
      remoteManifest: null,
      expectedBaseRevId: null,
      localDeviceId: 'dev_a',
    }),
    { allowed: true }
  );

  // Expected base matches live remote revId -> allow publish
  assert.deepEqual(
    decideManifestPublish({
      remoteManifest: { revId: 'rev_1', deviceId: 'dev_b' },
      expectedBaseRevId: 'rev_1',
      localDeviceId: 'dev_a',
    }),
    { allowed: true }
  );

  // Another device advanced remote revId since we synced -> BLOCK overwrite!
  assert.deepEqual(
    decideManifestPublish({
      remoteManifest: { revId: 'rev_2', deviceId: 'dev_b' },
      expectedBaseRevId: 'rev_1',
      localDeviceId: 'dev_a',
    }),
    { allowed: false, reason: 'remote-advanced', remoteRevId: 'rev_2' }
  );

  // Fresh device with null expectedBaseRevId must NOT overwrite existing remote device revision!
  assert.deepEqual(
    decideManifestPublish({
      remoteManifest: { revId: 'rev_2', deviceId: 'dev_b' },
      expectedBaseRevId: null,
      localDeviceId: 'dev_a',
    }),
    { allowed: false, reason: 'remote-advanced', remoteRevId: 'rev_2' }
  );
});

test('Notes Studio: insertBlocksIntoList inserts cleanly at cursor, beginning, or end with unique IDs', () => {
  const existing = [
    { id: 'b1', type: 'paragraph' as const, text: 'First' },
    { id: 'b2', type: 'paragraph' as const, text: 'Second' },
    { id: 'b3', type: 'paragraph' as const, text: 'Third' },
  ];
  const incoming = [
    { id: 'b2', type: 'paragraph' as const, text: 'Inserted' }, // collides with b2
  ];

  const textOf = (b: (typeof atCursor)[number]) => ('text' in b ? b.text : '');
  const atCursor = insertBlocksIntoList(existing, incoming, 'cursor', 'b1');
  assert.equal(atCursor.length, 4);
  assert.equal(textOf(atCursor[0]), 'First');
  assert.equal(textOf(atCursor[1]), 'Inserted');
  assert.notEqual(atCursor[1].id, 'b2', 'should deduplicate colliding block IDs');
  assert.equal(textOf(atCursor[2]), 'Second');

  const atStart = insertBlocksIntoList(existing, incoming, 'beginning');
  assert.equal(textOf(atStart[0]), 'Inserted');
  assert.equal(textOf(atStart[1]), 'First');

  const atEnd = insertBlocksIntoList(existing, incoming, 'end');
  assert.equal(textOf(atEnd[3]), 'Inserted');
});

