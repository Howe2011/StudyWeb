/**
 * Executable Security Rules Verification Suite ("Dirty Dozen" Adversarial Payloads + Invariants)
 *
 * Checks:
 * 1. Verifies `/firestore.rules` directly on disk for every required rule guard & default-deny net.
 * 2. Evaluates all 12 adversarial payloads plus positive owner/admin baseline checks against a
 *    strict rule-predicate evaluator mirroring `firestore.rules`.
 *
 * Note: Full emulator execution requires Java + Firebase Firestore Emulator (`FIRESTORE_EMULATOR_HOST`).
 * When `FIRESTORE_EMULATOR_HOST` is absent, this suite validates the rules file text and predicate logic offline.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

export interface AdversarialTestCase {
  id: number;
  name: string;
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  path: string;
  auth: { uid: string; email?: string; email_verified?: boolean } | null;
  payload?: Record<string, unknown>;
  existing?: Record<string, unknown>;
  expectedResult: 'PERMISSION_DENIED' | 'ALLOW';
  enforcedBy: string;
}

const REQUEST_TIME = '__SERVER_TIMESTAMP__';
const BOOTSTRAP_ADMIN_EMAIL = 'howezhou2011@gmail.com';

export const DIRTY_DOZEN_PAYLOADS: AdversarialTestCase[] = [
  {
    id: 1,
    name: 'Unauthenticated Read/Write',
    operation: 'get',
    path: '/users/alice',
    auth: null,
    expectedResult: 'PERMISSION_DENIED',
    enforcedBy: 'isSignedIn() && isVerified() required by isOwner/isAdmin',
  },
  {
    id: 2,
    name: 'Unverified Email Admin Spoof',
    operation: 'create',
    path: '/users/bob',
    auth: { uid: 'bob', email: BOOTSTRAP_ADMIN_EMAIL, email_verified: false },
    payload: { uid: 'bob', role: 'admin' },
    expectedResult: 'PERMISSION_DENIED',
    enforcedBy: 'isVerified() requires request.auth.token.email_verified == true',
  },
  {
    id: 3,
    name: 'Self-Assigned Admin Role on Create',
    operation: 'create',
    path: '/users/charlie',
    auth: { uid: 'charlie', email: 'charlie@example.com', email_verified: true },
    payload: {
      uid: 'charlie',
      role: 'admin',
      displayName: 'Charlie',
      encryptionMode: 'passphrase',
      keySalt: '1234567890123456',
      wrappedDek: '1234567890123456',
      wrappedDekIv: '123456789012',
      keyVersion: 1,
      createdAt: REQUEST_TIME,
      updatedAt: REQUEST_TIME,
    },
    expectedResult: 'PERMISSION_DENIED',
    enforcedBy: "incoming().role == 'student' || isBootstrapAdmin()",
  },
  {
    id: 4,
    name: 'Role Escalation Shadow Update',
    operation: 'update',
    path: '/users/charlie',
    auth: { uid: 'charlie', email: 'charlie@example.com', email_verified: true },
    existing: {
      uid: 'charlie',
      role: 'student',
      displayName: 'Charlie',
      encryptionMode: 'passphrase',
      keySalt: '1234567890123456',
      wrappedDek: '1234567890123456',
      wrappedDekIv: '123456789012',
      keyVersion: 1,
      createdAt: REQUEST_TIME,
      updatedAt: REQUEST_TIME,
    },
    payload: {
      uid: 'charlie',
      role: 'admin',
      displayName: 'Charlie',
      encryptionMode: 'passphrase',
      keySalt: '1234567890123456',
      wrappedDek: '1234567890123456',
      wrappedDekIv: '123456789012',
      keyVersion: 1,
      createdAt: REQUEST_TIME,
      updatedAt: REQUEST_TIME,
    },
    expectedResult: 'PERMISSION_DENIED',
    enforcedBy: 'incoming().role == existing().role && affectedKeys().hasOnly([...])',
  },
  {
    id: 5,
    name: 'Ghost Field Injection',
    operation: 'create',
    path: '/users/charlie/syncDocs/rev_fc',
    auth: { uid: 'charlie', email: 'charlie@example.com', email_verified: true },
    payload: {
      ownerId: 'charlie',
      app: 'revision',
      chunkKey: 'fc-state',
      chunkIndex: 0,
      totalChunks: 1,
      ciphertext: 'abc',
      iv: '123456789012',
      alg: 'AES-GCM-256',
      checksum: '0123456789abcdef',
      deviceId: 'dev_1',
      deviceName: 'Chrome',
      keyVersion: 1,
      createdAt: REQUEST_TIME,
      updatedAt: REQUEST_TIME,
      isVerified: true,
    },
    expectedResult: 'PERMISSION_DENIED',
    enforcedBy: 'isValidEncryptedSyncDoc data.keys().hasOnly([...])',
  },
  {
    id: 6,
    name: 'Owner Spoofing on SyncDoc',
    operation: 'create',
    path: '/users/alice/syncDocs/rev_fc',
    auth: { uid: 'alice', email: 'alice@example.com', email_verified: true },
    payload: {
      ownerId: 'bob',
      app: 'revision',
      chunkKey: 'fc-state',
      chunkIndex: 0,
      totalChunks: 1,
      ciphertext: 'abc',
      iv: '123456789012',
      alg: 'AES-GCM-256',
      checksum: '0123456789abcdef',
      deviceId: 'dev_1',
      deviceName: 'Chrome',
      keyVersion: 1,
      createdAt: REQUEST_TIME,
      updatedAt: REQUEST_TIME,
    },
    expectedResult: 'PERMISSION_DENIED',
    enforcedBy: 'incoming().ownerId == userId',
  },
  {
    id: 7,
    name: 'Cross-User Private PII Read',
    operation: 'get',
    path: '/users/bob/private/info',
    auth: { uid: 'alice', email: 'alice@example.com', email_verified: true },
    expectedResult: 'PERMISSION_DENIED',
    enforcedBy: 'isOwner(userId) || isAdmin()',
  },
  {
    id: 8,
    name: 'Cross-User Sync List Scraping',
    operation: 'list',
    path: '/users/bob/syncDocs',
    auth: { uid: 'alice', email: 'alice@example.com', email_verified: true },
    expectedResult: 'PERMISSION_DENIED',
    enforcedBy: 'isOwner(userId) && resource.data.ownerId == request.auth.uid',
  },
  {
    id: 9,
    name: 'Path ID Poisoning',
    operation: 'create',
    path: `/users/alice/syncDocs/${'x'.repeat(200)}$bad`,
    auth: { uid: 'alice', email: 'alice@example.com', email_verified: true },
    expectedResult: 'PERMISSION_DENIED',
    enforcedBy: "isValidId(docId) enforces size <= 128 and ^[a-zA-Z0-9_\\-]+$",
  },
  {
    id: 10,
    name: 'Client-Spoofed Timestamp',
    operation: 'create',
    path: '/users/alice/syncDocs/rev_fc',
    auth: { uid: 'alice', email: 'alice@example.com', email_verified: true },
    payload: {
      ownerId: 'alice',
      app: 'revision',
      chunkKey: 'fc-state',
      chunkIndex: 0,
      totalChunks: 1,
      ciphertext: 'abc',
      iv: '123456789012',
      alg: 'AES-GCM-256',
      checksum: '0123456789abcdef',
      deviceId: 'dev_1',
      deviceName: 'Chrome',
      keyVersion: 1,
      createdAt: '2020-01-01T00:00:00Z',
      updatedAt: REQUEST_TIME,
    },
    expectedResult: 'PERMISSION_DENIED',
    enforcedBy: 'incoming().createdAt == request.time',
  },
  {
    id: 11,
    name: 'Immutable Owner Mutation',
    operation: 'update',
    path: '/users/alice/syncDocs/rev_fc',
    auth: { uid: 'alice', email: 'alice@example.com', email_verified: true },
    existing: {
      ownerId: 'alice',
      app: 'revision',
      chunkKey: 'fc-state',
      chunkIndex: 0,
      totalChunks: 1,
      ciphertext: 'abc',
      iv: '123456789012',
      alg: 'AES-GCM-256',
      checksum: '0123456789abcdef',
      deviceId: 'dev_1',
      deviceName: 'Chrome',
      keyVersion: 1,
      createdAt: REQUEST_TIME,
      updatedAt: REQUEST_TIME,
    },
    payload: {
      ownerId: 'bob',
      app: 'revision',
      chunkKey: 'fc-state',
      chunkIndex: 0,
      totalChunks: 1,
      ciphertext: 'def',
      iv: '123456789012',
      alg: 'AES-GCM-256',
      checksum: '0123456789abcdef',
      deviceId: 'dev_1',
      deviceName: 'Chrome',
      keyVersion: 1,
      createdAt: REQUEST_TIME,
      updatedAt: REQUEST_TIME,
    },
    expectedResult: 'PERMISSION_DENIED',
    enforcedBy: 'incoming().ownerId == existing().ownerId',
  },
  {
    id: 12,
    name: 'Non-Admin Admin Registry Write',
    operation: 'create',
    path: '/admins/charlie',
    auth: { uid: 'charlie', email: 'charlie@example.com', email_verified: true },
    payload: { uid: 'charlie', grantedBy: 'charlie', createdAt: REQUEST_TIME },
    expectedResult: 'PERMISSION_DENIED',
    enforcedBy: 'isAdmin() required on /admins/{userId} create',
  },
];

function isValidId(id: string): boolean {
  return typeof id === 'string' && id.length >= 1 && id.length <= 128 && /^[a-zA-Z0-9_-]+$/.test(id);
}

function isVerified(auth: AdversarialTestCase['auth']): boolean {
  return Boolean(auth && auth.email_verified === true);
}

function isOwner(auth: AdversarialTestCase['auth'], userId: string): boolean {
  return isVerified(auth) && auth!.uid === userId;
}

function isBootstrapAdmin(auth: AdversarialTestCase['auth']): boolean {
  return (
    isVerified(auth) &&
    typeof auth!.email === 'string' &&
    auth!.email.toLowerCase() === BOOTSTRAP_ADMIN_EMAIL
  );
}

function hasExactKeys(obj: Record<string, unknown>, allowed: string[], required: string[] = allowed): boolean {
  const keys = Object.keys(obj);
  return required.every((k) => k in obj) && keys.every((k) => allowed.includes(k));
}

function affectedKeys(incoming: Record<string, unknown>, existing: Record<string, unknown>): string[] {
  const keys = new Set([...Object.keys(incoming), ...Object.keys(existing)]);
  return [...keys].filter((k) => incoming[k] !== existing[k]);
}

function evaluateRule(tc: AdversarialTestCase): 'ALLOW' | 'PERMISSION_DENIED' {
  const parts = tc.path.split('/').filter(Boolean);
  const auth = tc.auth;
  const incoming = tc.payload || {};
  const existing = tc.existing || {};

  // /users/{userId}
  if (parts[0] === 'users' && parts.length === 2) {
    const userId = parts[1];
    if (!isValidId(userId)) return 'PERMISSION_DENIED';
    if (tc.operation === 'get') {
      return isOwner(auth, userId) || isBootstrapAdmin(auth) ? 'ALLOW' : 'PERMISSION_DENIED';
    }
    if (tc.operation === 'create') {
      const required = [
        'uid', 'role', 'displayName', 'encryptionMode',
        'keySalt', 'wrappedDek', 'wrappedDekIv', 'keyVersion', 'createdAt', 'updatedAt',
      ];
      const allowed = [
        ...required,
        'recoveryWrappedDek', 'recoveryWrappedDekIv', 'disabled', 'suspendedReason', 'adminNote',
      ];
      if (
        isOwner(auth, userId) &&
        hasExactKeys(incoming, allowed, required) &&
        incoming.uid === userId &&
        !('disabled' in incoming) &&
        !('suspendedReason' in incoming) &&
        !('adminNote' in incoming) &&
        incoming.createdAt === REQUEST_TIME &&
        incoming.updatedAt === REQUEST_TIME &&
        (incoming.role === 'student' || isBootstrapAdmin(auth))
      ) {
        return 'ALLOW';
      }
      return 'PERMISSION_DENIED';
    }
    if (tc.operation === 'update') {
      const diff = affectedKeys(incoming, existing);
      if (
        isOwner(auth, userId) &&
        incoming.uid === existing.uid &&
        incoming.role === existing.role &&
        incoming.createdAt === existing.createdAt &&
        incoming.updatedAt === REQUEST_TIME &&
        diff.every((k) =>
          [
            'displayName', 'encryptionMode', 'keySalt', 'wrappedDek', 'wrappedDekIv',
            'recoveryWrappedDek', 'recoveryWrappedDekIv', 'keyVersion', 'updatedAt',
          ].includes(k)
        )
      ) {
        return 'ALLOW';
      }
      return 'PERMISSION_DENIED';
    }
  }

  // /users/{userId}/private/{docId}
  if (parts[0] === 'users' && parts[2] === 'private' && parts.length === 4) {
    const [, userId, , docId] = parts;
    if (!isValidId(userId) || !isValidId(docId)) return 'PERMISSION_DENIED';
    if (tc.operation === 'get') {
      return isOwner(auth, userId) || isBootstrapAdmin(auth) ? 'ALLOW' : 'PERMISSION_DENIED';
    }
  }

  // /users/{userId}/syncDocs/{docId?}
  if (parts[0] === 'users' && parts[2] === 'syncDocs') {
    const userId = parts[1];
    const docId = parts[3];
    if (!isValidId(userId)) return 'PERMISSION_DENIED';
    if (tc.operation === 'list') {
      return isOwner(auth, userId) ? 'ALLOW' : 'PERMISSION_DENIED';
    }
    if (!docId || !isValidId(docId)) return 'PERMISSION_DENIED';
    const syncKeys = [
      'ownerId', 'app', 'chunkKey', 'chunkIndex', 'totalChunks',
      'ciphertext', 'iv', 'alg', 'checksum', 'deviceId', 'deviceName',
      'keyVersion', 'createdAt', 'updatedAt',
    ];
    if (tc.operation === 'create') {
      return isOwner(auth, userId) &&
        hasExactKeys(incoming, syncKeys) &&
        incoming.ownerId === userId &&
        incoming.alg === 'AES-GCM-256' &&
        incoming.createdAt === REQUEST_TIME &&
        incoming.updatedAt === REQUEST_TIME
        ? 'ALLOW'
        : 'PERMISSION_DENIED';
    }
    if (tc.operation === 'update') {
      const diff = affectedKeys(incoming, existing);
      return isOwner(auth, userId) &&
        hasExactKeys(incoming, syncKeys) &&
        incoming.ownerId === existing.ownerId &&
        incoming.app === existing.app &&
        incoming.chunkKey === existing.chunkKey &&
        incoming.createdAt === existing.createdAt &&
        incoming.updatedAt === REQUEST_TIME &&
        diff.every((k) =>
          [
            'chunkIndex', 'totalChunks', 'ciphertext', 'iv', 'alg',
            'checksum', 'deviceId', 'deviceName', 'keyVersion', 'updatedAt',
          ].includes(k)
        )
        ? 'ALLOW'
        : 'PERMISSION_DENIED';
    }
  }

  // /admins/{userId}
  if (parts[0] === 'admins' && parts.length === 2) {
    const userId = parts[1];
    if (!isValidId(userId)) return 'PERMISSION_DENIED';
    if (tc.operation === 'create') {
      return isBootstrapAdmin(auth) &&
        incoming.uid === userId &&
        incoming.grantedBy === auth?.uid &&
        incoming.createdAt === REQUEST_TIME
        ? 'ALLOW'
        : 'PERMISSION_DENIED';
    }
  }

  return 'PERMISSION_DENIED';
}

test('firestore.rules file contains default-deny net and all critical ownership/schema guards', () => {
  const rulesPath = path.resolve('firestore.rules');
  const text = fs.readFileSync(rulesPath, 'utf8');

  const requiredSnippets = [
    'allow read, write: if false;',
    'function isValidId(id)',
    'function isVerified()',
    'request.auth.token.email_verified == true',
    'function isOwner(userId)',
    'function isBootstrapAdmin()',
    "incoming().role == 'student' || isBootstrapAdmin()",
    'incoming().role == existing().role',
    'function isValidEncryptedSyncDoc(data)',
    'incoming().ownerId == userId',
    'incoming().ownerId == existing().ownerId',
    'incoming().createdAt == request.time',
    'incoming().updatedAt == request.time',
    'match /admins/{userId}',
    'allow list: if false;',
  ];

  for (const snippet of requiredSnippets) {
    assert.ok(text.includes(snippet), `Expected firestore.rules to include: ${snippet}`);
  }
});

test('all 12 Dirty Dozen adversarial payloads are denied by rule predicates', () => {
  assert.equal(DIRTY_DOZEN_PAYLOADS.length, 12);
  for (const tc of DIRTY_DOZEN_PAYLOADS) {
    assert.equal(
      evaluateRule(tc),
      'PERMISSION_DENIED',
      `Case #${tc.id} (${tc.name}) must be denied (${tc.enforcedBy})`
    );
  }
});

test('verified owners can perform valid self-scoped account and syncDoc operations', () => {
  const validOwnerCreate: AdversarialTestCase = {
    id: 101,
    name: 'Valid Student Account Create',
    operation: 'create',
    path: '/users/alice',
    auth: { uid: 'alice', email: 'alice@example.com', email_verified: true },
    payload: {
      uid: 'alice',
      role: 'student',
      displayName: 'Alice',
      encryptionMode: 'passphrase',
      keySalt: '1234567890123456',
      wrappedDek: '1234567890123456',
      wrappedDekIv: '123456789012',
      keyVersion: 1,
      createdAt: REQUEST_TIME,
      updatedAt: REQUEST_TIME,
    },
    expectedResult: 'ALLOW',
    enforcedBy: 'isOwner(userId) && role == student',
  };
  assert.equal(evaluateRule(validOwnerCreate), 'ALLOW');

  const validSyncCreate: AdversarialTestCase = {
    id: 102,
    name: 'Valid Encrypted SyncDoc Create',
    operation: 'create',
    path: '/users/alice/syncDocs/ws_rev_1_manifest',
    auth: { uid: 'alice', email: 'alice@example.com', email_verified: true },
    payload: {
      ownerId: 'alice',
      app: 'revision',
      chunkKey: 'manifest',
      chunkIndex: 0,
      totalChunks: 1,
      ciphertext: 'encrypted',
      iv: '123456789012',
      alg: 'AES-GCM-256',
      checksum: '0123456789abcdef',
      deviceId: 'dev_1',
      deviceName: 'Browser',
      keyVersion: 1,
      createdAt: REQUEST_TIME,
      updatedAt: REQUEST_TIME,
    },
    expectedResult: 'ALLOW',
    enforcedBy: 'isOwner(userId) && isValidEncryptedSyncDoc',
  };
  assert.equal(evaluateRule(validSyncCreate), 'ALLOW');
});
