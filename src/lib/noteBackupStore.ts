/**
 * Full, non-truncating backup store for oversized notes.
 * - Uses IndexedDB in browsers so large HTML/PDF/image backups never get truncated or blow localStorage quota.
 * - Falls back seamlessly to an in-memory Map in Node/test/SSR environments.
 */

export interface StoredFullNoteBackup {
  backupId: string;
  savedAt: string;
  payloadJson: string;
  checksum: string;
  byteLength: number;
}

const DB_NAME = 'studyweb_note_backups_v1';
const STORE_NAME = 'backups';
const memoryFallback = new Map<string, StoredFullNoteBackup>();

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined' && Boolean(indexedDB);
}

export function computeQuickChecksum(input: string): string {
  // Deterministic FNV-1a 64-bit-ish hex digest (sync, safe in browser & Node without WebCrypto delay)
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch ^ (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

function openBackupDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'backupId' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Could not open backup database.'));
  });
}

export function saveFullNoteBackupSync(record: StoredFullNoteBackup): void {
  // Always keep an immediate in-memory copy so synchronous rollback within the session works reliably
  memoryFallback.set(record.backupId, record);
  if (hasIndexedDb()) {
    void openBackupDb()
      .then((db) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).put(record);
      })
      .catch(() => {
        // Memory copy remains available for current session
      });
  }
}

export function getFullNoteBackupSync(backupId: string): StoredFullNoteBackup | null {
  return memoryFallback.get(backupId) || null;
}

export async function loadFullNoteBackup(backupId: string): Promise<StoredFullNoteBackup | null> {
  const cached = memoryFallback.get(backupId);
  if (cached) return cached;
  if (!hasIndexedDb()) return null;
  try {
    const db = await openBackupDb();
    return await new Promise<StoredFullNoteBackup | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(backupId);
      req.onsuccess = () => {
        const rec = (req.result as StoredFullNoteBackup | undefined) || null;
        if (rec) memoryFallback.set(backupId, rec);
        resolve(rec);
      };
      req.onerror = () => reject(req.error || new Error('Backup read failed.'));
    });
  } catch {
    return null;
  }
}
