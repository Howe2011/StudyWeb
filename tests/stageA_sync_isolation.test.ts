import test from 'node:test';
import assert from 'node:assert/strict';

import {
  encryptText,
  generateDataEncryptionKey,
  sha256Hex,
} from '../src/lib/crypto';
import {
  ADAPTIVE_V1_CHUNK_KEY,
  resolveSyncedDocsFromGroups,
  splitTextByUtf8Bytes,
  WORKSPACE_MANIFEST_CHUNK_KEY,
  WORKSPACE_REV_CHUNK_PREFIX,
  WORKSPACE_V2_CHUNK_KEY,
  type SyncChunkGroup,
  type WorkspaceSyncManifest,
} from '../src/lib/syncProtocol';
import {
  createEmptyWorkspace,
  dismissLocalConflictBackup,
  loadLocalConflictBackups,
  mergeWorkspacesThreeWay,
  normalizeWorkspace,
  recordDeletedTombstones,
  saveLocalConflictBackup,
} from '../src/lib/workspaceStore';
import {
  loadAdaptiveMemoryMap,
  mergeAdaptiveMemoryMaps,
  parseAdaptiveSyncEnvelope,
  saveAdaptiveMemoryMap,
  saveAdaptiveResetMap,
  serializeAdaptiveSyncEnvelope,
  setAdaptiveAccountScope,
  type AdaptiveMemoryRecord,
} from '../src/lib/adaptivePractice';
import type { StudyFlashcard, StudySubject, WorkspaceConflictRecord, WorkspaceData } from '../src/types';

function installMemoryLocalStorage() {
  const store = new Map<string, string>();
  const mockStorage: Storage = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
  Object.defineProperty(globalThis, 'localStorage', {
    value: mockStorage,
    configurable: true,
    writable: true,
  });
  return mockStorage;
}

async function makeEncryptedGroup(params: {
  app: 'revision' | 'planner';
  chunkKey: string;
  plaintext: string;
  dek: CryptoKey;
  deviceId: string;
  chunkMaxBytes?: number;
  omitChunkIndex?: number;
  overrideChecksum?: string;
}): Promise<SyncChunkGroup> {
  const slices = splitTextByUtf8Bytes(params.plaintext, params.chunkMaxBytes ?? 220_000);
  const checksum = params.overrideChecksum ?? (await sha256Hex(params.plaintext));
  const chunks = new Map<
    number,
    { ciphertext: string; iv: string; totalChunks: number; checksum: string; deviceId: string }
  >();
  const docIds = new Set<string>();

  for (let i = 0; i < slices.length; i++) {
    if (params.omitChunkIndex === i) continue;
    const { ciphertext, iv } = await encryptText(slices[i], params.dek);
    docIds.add(`${params.app}_${params.chunkKey}_c${i}`);
    chunks.set(i, {
      ciphertext,
      iv,
      totalChunks: slices.length,
      checksum,
      deviceId: params.deviceId,
    });
  }

  return {
    app: params.app,
    chunkKey: params.chunkKey,
    docIds,
    chunks,
  };
}

function makeSubject(id: string, name: string): StudySubject {
  return {
    id,
    name,
    color: '#3b82f6',
    examBoard: 'Edexcel',
    examDate: '',
    weight: 2,
    createdAt: '2026-01-01T10:00:00.000Z',
  };
}

function makeFlashcard(id: string, subjectId: string, q: string, a: string, lastReviewedAt = 0): StudyFlashcard {
  return {
    id,
    subjectId,
    sectionName: 'Core Deck',
    q,
    a,
    box: 1,
    dueAt: 0,
    flagged: false,
    createdAt: '2026-01-01T10:00:00.000Z',
    ...(lastReviewedAt ? { lastReviewedAt } : {}),
  };
}

function wsWith(partial: Partial<WorkspaceData>): WorkspaceData {
  return normalizeWorkspace({
    ...createEmptyWorkspace(),
    ...partial,
  });
}

test('Stage A.1: atomic manifest pointer rejects incomplete uploads & preserves legacy sync compatibility', async () => {
  const dek = await generateDataEncryptionKey();
  const committedPayload = JSON.stringify({ marker: 'committed-v2', subjects: ['Biology'] });
  const partialPayload = JSON.stringify({ marker: 'partial-v3-unfinished', subjects: ['Chemistry'] });
  const adaptivePayload = JSON.stringify({ version: 1, updatedAt: '2026-02-01T00:00:00.000Z', records: {} });

  const committedRevKey = `${WORKSPACE_REV_CHUNK_PREFIX}rev100`;
  const partialRevKey = `${WORKSPACE_REV_CHUNK_PREFIX}rev101`;
  const committedChecksum = await sha256Hex(committedPayload);

  const manifest: WorkspaceSyncManifest = {
    v: 1,
    revId: 'rev100',
    baseRevId: null,
    chunkKey: committedRevKey,
    checksum: committedChecksum,
    totalChunks: 2,
    byteLength: new TextEncoder().encode(committedPayload).length,
    updatedAt: '2026-02-01T12:00:00.000Z',
    deviceId: 'device-remote',
  };

  const groups = new Map<string, SyncChunkGroup>();
  groups.set(
    `revision::${committedRevKey}`,
    await makeEncryptedGroup({
      app: 'revision',
      chunkKey: committedRevKey,
      plaintext: committedPayload,
      dek,
      deviceId: 'device-remote',
      chunkMaxBytes: 24,
    })
  );
  // Partial / interrupted unreferenced upload missing chunk 1
  groups.set(
    `revision::${partialRevKey}`,
    await makeEncryptedGroup({
      app: 'revision',
      chunkKey: partialRevKey,
      plaintext: partialPayload,
      dek,
      deviceId: 'device-remote-2',
      chunkMaxBytes: 20,
      omitChunkIndex: 1,
    })
  );
  groups.set(
    `revision::${WORKSPACE_MANIFEST_CHUNK_KEY}`,
    await makeEncryptedGroup({
      app: 'revision',
      chunkKey: WORKSPACE_MANIFEST_CHUNK_KEY,
      plaintext: JSON.stringify(manifest),
      dek,
      deviceId: 'device-remote',
    })
  );
  // Legacy unmanifested workspace-v2 should be superseded once committed manifest resolves
  groups.set(
    `revision::${WORKSPACE_V2_CHUNK_KEY}`,
    await makeEncryptedGroup({
      app: 'revision',
      chunkKey: WORKSPACE_V2_CHUNK_KEY,
      plaintext: JSON.stringify({ marker: 'stale-legacy-v2' }),
      dek,
      deviceId: 'device-legacy',
    })
  );
  groups.set(
    `revision::${ADAPTIVE_V1_CHUNK_KEY}`,
    await makeEncryptedGroup({
      app: 'revision',
      chunkKey: ADAPTIVE_V1_CHUNK_KEY,
      plaintext: adaptivePayload,
      dek,
      deviceId: 'device-remote',
    })
  );

  const res = await resolveSyncedDocsFromGroups({
    groups,
    dek,
    localDeviceId: 'device-local',
  });

  assert.equal(res.decryptFailed, false);
  assert.equal(res.committedRevId, 'rev100');
  assert.equal(res.workspaceV2Json, committedPayload);
  assert.equal(res.adaptiveV1Json, adaptivePayload);
  assert.equal(res.workspaceFromRemoteDevice, true);

  // Legacy-only fallback test (no manifest present)
  const legacyOnly = new Map<string, SyncChunkGroup>();
  const legacyJson = JSON.stringify({ version: 2, subjects: [{ id: 's1', name: 'History' }] });
  legacyOnly.set(
    `revision::${WORKSPACE_V2_CHUNK_KEY}`,
    await makeEncryptedGroup({
      app: 'revision',
      chunkKey: WORKSPACE_V2_CHUNK_KEY,
      plaintext: legacyJson,
      dek,
      deviceId: 'device-old',
    })
  );
  legacyOnly.set(
    'planner::todos',
    await makeEncryptedGroup({
      app: 'planner',
      chunkKey: 'todos',
      plaintext: '[{"id":"td1","title":"Essay"}]',
      dek,
      deviceId: 'device-old',
    })
  );

  const legacyRes = await resolveSyncedDocsFromGroups({
    groups: legacyOnly,
    dek,
    localDeviceId: 'device-local',
  });
  assert.equal(legacyRes.workspaceV2Json, legacyJson);
  assert.equal(legacyRes.planner.todos, '[{"id":"td1","title":"Essay"}]');

  // Corrupted revision checksum must fall back safely rather than applying tampered payload
  const tamperedGroups = new Map<string, SyncChunkGroup>();
  tamperedGroups.set(
    `revision::${committedRevKey}`,
    await makeEncryptedGroup({
      app: 'revision',
      chunkKey: committedRevKey,
      plaintext: committedPayload,
      dek,
      deviceId: 'device-remote',
      overrideChecksum: 'deadbeef_wrong_checksum',
    })
  );
  tamperedGroups.set(
    `revision::${WORKSPACE_MANIFEST_CHUNK_KEY}`,
    await makeEncryptedGroup({
      app: 'revision',
      chunkKey: WORKSPACE_MANIFEST_CHUNK_KEY,
      plaintext: JSON.stringify(manifest),
      dek,
      deviceId: 'device-remote',
    })
  );
  const tamperedRes = await resolveSyncedDocsFromGroups({
    groups: tamperedGroups,
    dek,
    localDeviceId: 'device-local',
  });
  assert.equal(tamperedRes.workspaceV2Json, null);
});

test('Stage A.2: 3-way merge protects local offline edits, propagates deletions via tombstones, and detects conflicts', () => {
  installMemoryLocalStorage();

  const bio = makeSubject('subj_bio', 'Biology');
  const cardKeep = makeFlashcard('fc_1', bio.id, 'What is ATP?', 'Cellular energy currency', 1000);
  const cardToDeleteLocally = makeFlashcard('fc_del_local', bio.id, 'Delete me locally', 'Old', 1000);
  const cardToDeleteRemotely = makeFlashcard('fc_del_remote', bio.id, 'Delete me remotely', 'Old', 1000);
  const cardOverlap = makeFlashcard('fc_overlap', bio.id, 'Original question', 'Original answer', 1000);

  const base = wsWith({
    subjects: [bio],
    flashcards: [cardKeep, cardToDeleteLocally, cardToDeleteRemotely, cardOverlap],
    updatedAt: '2026-02-01T10:00:00.000Z',
  });

  // Device A (offline local): deletes fc_del_local, edits cardKeep text, adds fc_local_new, edits fc_overlap
  const localRaw = wsWith({
    subjects: [bio],
    flashcards: [
      { ...cardKeep, a: 'Adenosine triphosphate (updated text)' },
      cardToDeleteRemotely,
      { ...cardOverlap, q: 'Local edited Q', a: 'Local answer' },
      makeFlashcard('fc_local_new', bio.id, 'Offline created Q', 'Offline A', 2000),
    ],
    updatedAt: '2026-02-01T11:00:00.000Z',
  });
  const local = recordDeletedTombstones(base, localRaw, '2026-02-01T11:00:00.000Z');

  // Device B (remote): deletes fc_del_remote, reviews cardKeep SRS box/interval, adds fc_remote_new, edits fc_overlap differently
  const remoteRaw = wsWith({
    subjects: [bio],
    flashcards: [
      { ...cardKeep, box: 3, lastReviewedAt: 5000, reps: 4, intervalDays: 3 },
      cardToDeleteLocally,
      { ...cardOverlap, q: 'Remote edited Q', a: 'Remote answer' },
      makeFlashcard('fc_remote_new', bio.id, 'Remote created Q', 'Remote A', 3000),
    ],
    updatedAt: '2026-02-01T12:00:00.000Z',
  });
  const remote = recordDeletedTombstones(base, remoteRaw, '2026-02-01T12:00:00.000Z');

  const result = mergeWorkspacesThreeWay(base, local, remote);

  // Deletions from BOTH sides must stay deleted (no additive resurrection)
  const mergedIds = new Set(result.merged.flashcards.map((c) => c.id));
  assert.equal(mergedIds.has('fc_del_local'), false);
  assert.equal(mergedIds.has('fc_del_remote'), false);

  // Concurrent additions from BOTH devices must be preserved with original IDs
  assert.equal(mergedIds.has('fc_local_new'), true);
  assert.equal(mergedIds.has('fc_remote_new'), true);

  // Non-overlapping text edit + SRS review on same card must combine without conflict
  const mergedKeep = result.merged.flashcards.find((c) => c.id === 'fc_1');
  assert.equal(mergedKeep?.a, 'Adenosine triphosphate (updated text)');
  assert.equal(mergedKeep?.box, 3);
  assert.equal(mergedKeep?.reps, 4);

  // True overlapping text edit on fc_overlap must raise conflict flag
  assert.equal(result.hadConflict, true);
  assert.ok(result.conflictSummary.some((s) => s.includes('Original question') || s.includes('Local edited Q')));

  // Recoverable conflict backup persistence
  const backup: WorkspaceConflictRecord = {
    id: 'conf_1',
    createdAt: '2026-02-01T12:05:00.000Z',
    reason: 'Overlapping offline edits detected on reconnect',
    itemsSummary: result.conflictSummary,
    localSnapshot: local,
    remoteSnapshot: remote,
  };
  saveLocalConflictBackup('user_A', backup);
  assert.equal(loadLocalConflictBackups('user_A').length, 1);
  assert.equal(loadLocalConflictBackups('user_B').length, 0);
  dismissLocalConflictBackup('user_A', 'conf_1');
  assert.equal(loadLocalConflictBackups('user_A').length, 0);
});

test('Stage A.3: account-isolated adaptive memory prevents cross-account leakage and syncs safely', () => {
  const ls = installMemoryLocalStorage();

  // Seed legacy pre-v2 adaptive storage before first login
  const legacyRecord: AdaptiveMemoryRecord = {
    key: 'biology::cells::what is mitosis?',
    stage: 3,
    stabilityHours: 24,
    difficulty: 0.4,
    streak: 3,
    lapses: 0,
    reps: 4,
    lastSeenAt: 10_000,
    nextDueAt: 50_000,
    avgLatencyMs: 2500,
    score: 78,
  };
  ls.setItem(
    'studydeck_adaptive_v1',
    JSON.stringify({ [legacyRecord.key]: legacyRecord })
  );

  // User A unlocks and claims legacy once
  const userAMap = setAdaptiveAccountScope('uid_A', { allowLegacyMigration: true });
  assert.ok(userAMap[legacyRecord.key]);
  assert.equal(userAMap[legacyRecord.key].score, 78);

  // Switching to Guest (sign-out) must NOT expose User A's records or re-claim legacy
  const guestMap = setAdaptiveAccountScope(null);
  assert.equal(Object.keys(guestMap).length, 0);

  // Signing in as User B must stay completely isolated from User A
  const userBMap = setAdaptiveAccountScope('uid_B', { allowLegacyMigration: true });
  assert.equal(Object.keys(userBMap).length, 0);

  // Add User B specific record and verify User A does not see it
  saveAdaptiveMemoryMap({
    'chemistry::atoms::what is an isotope?': {
      ...legacyRecord,
      key: 'chemistry::atoms::what is an isotope?',
      score: 62,
      lastSeenAt: 20_000,
    },
  });
  const backToUserA = setAdaptiveAccountScope('uid_A');
  assert.ok(backToUserA[legacyRecord.key]);
  assert.equal(backToUserA['chemistry::atoms::what is an isotope?'], undefined);

  // Reset tombstone suppresses stale remote record in mergeAdaptiveMemoryMaps
  saveAdaptiveResetMap({ [legacyRecord.key]: 25_000 }, 'uid_A');
  saveAdaptiveMemoryMap({}, 'uid_A');

  const envelopeJson = serializeAdaptiveSyncEnvelope('uid_A');
  const parsedEnv = parseAdaptiveSyncEnvelope(envelopeJson);
  assert.ok(parsedEnv);
  assert.equal(parsedEnv!.resets?.[legacyRecord.key], 25_000);

  const staleRemoteRecord = { ...legacyRecord, lastSeenAt: 15_000 };
  const mergedResetWins = mergeAdaptiveMemoryMaps(
    {},
    { [legacyRecord.key]: staleRemoteRecord },
    parsedEnv!.resets,
    {}
  );
  assert.equal(mergedResetWins.records[legacyRecord.key], undefined);

  // Newer post-reset remote review DOES survive reset tombstone
  const newerRemoteRecord = { ...legacyRecord, lastSeenAt: 30_000, score: 88 };
  const mergedNewerWins = mergeAdaptiveMemoryMaps(
    {},
    { [legacyRecord.key]: newerRemoteRecord },
    parsedEnv!.resets,
    {}
  );
  assert.equal(mergedNewerWins.records[legacyRecord.key]?.score, 88);
});
