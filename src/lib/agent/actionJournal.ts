/**
 * Persistent Action Journal for StudyWeb's Agent Gateway.
 *
 * Security & privacy invariant:
 * - Persists ONLY non-sensitive audit metadata (IDs, timestamps, tool name,
 *   permission tier, status, short non-content summary, affected resource refs,
 *   and verification metadata) to localStorage.
 * - Full `previousSnapshot` payloads (decrypted workspace objects/note text) stay
 *   strictly in memory for the current active session and are NEVER serialized to
 *   browser localStorage.
 */

import type { AgentJournalEntry } from './types.ts';
import { makeActionId } from './permissions.ts';

const JOURNAL_STORAGE_PREFIX = 'studyweb_agent_journal_v1:';
const MAX_JOURNAL_ENTRIES = 200;

const SECRET_KEY_PATTERN = /(?:api[_-]?key|secret|token|password|passphrase|authorization|wrappeddek)/i;

function stripSecretsDeep(value: unknown, depth = 0): unknown {
  if (depth > 8 || value === null || value === undefined) return value;
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((v) => stripSecretsDeep(v, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (SECRET_KEY_PATTERN.test(k)) continue;
    out[k] = stripSecretsDeep(v, depth + 1);
  }
  return out;
}

function toPersistedMetadata(entry: AgentJournalEntry): Omit<AgentJournalEntry, 'previousSnapshot'> {
  return {
    id: entry.id,
    timestamp: entry.timestamp,
    ...(entry.actionId ? { actionId: entry.actionId } : {}),
    toolName: entry.toolName,
    permissionTier: entry.permissionTier,
    status: entry.status,
    summary: entry.summary.slice(0, 260),
    affectedResources: entry.affectedResources.slice(0, 25).map((ref) => ({
      type: ref.type,
      id: ref.id,
      title: ref.title.slice(0, 140),
    })),
    ...(entry.verification
      ? {
          verification: {
            verified: entry.verification.verified,
            message: entry.verification.message.slice(0, 260),
            ...(entry.verification.newVersion
              ? { newVersion: entry.verification.newVersion.slice(0, 120) }
              : {}),
          },
        }
      : {}),
    ...(entry.error ? { error: entry.error.slice(0, 300) } : {}),
  };
}

export class AgentActionJournal {
  private storageKey: string;
  private entries: Array<Omit<AgentJournalEntry, 'previousSnapshot'>>;
  /** Strictly in-memory pre-change snapshots for active session inspection/undo foundation. */
  private snapshotsById = new Map<string, Record<string, unknown>>();

  constructor(uid?: string | null) {
    this.storageKey = `${JOURNAL_STORAGE_PREFIX}${uid || 'guest'}`;
    this.entries = this.load();
  }

  private load(): Array<Omit<AgentJournalEntry, 'previousSnapshot'>> {
    try {
      const raw = globalThis.localStorage?.getItem(this.storageKey);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      let hadLegacySnapshot = false;
      const cleaned = parsed
        .filter(
          (item): item is Record<string, unknown> =>
            Boolean(
              item &&
                typeof item === 'object' &&
                typeof (item as Record<string, unknown>).id === 'string' &&
                typeof (item as Record<string, unknown>).toolName === 'string' &&
                typeof (item as Record<string, unknown>).timestamp === 'number'
            )
        )
        .map((item) => {
          if ('previousSnapshot' in item) {
            hadLegacySnapshot = true;
          }
          return toPersistedMetadata(item as unknown as AgentJournalEntry);
        })
        .slice(0, MAX_JOURNAL_ENTRIES);
      if (hadLegacySnapshot) {
        // Scrub any legacy unredacted snapshots stored prior to A1 hardening.
        try {
          globalThis.localStorage?.setItem(this.storageKey, JSON.stringify(cleaned));
        } catch {
          // Ignore storage write errors
        }
      }
      return cleaned;
    } catch {
      return [];
    }
  }

  private save(): void {
    try {
      const metadataOnly = this.entries
        .slice(0, MAX_JOURNAL_ENTRIES)
        .map((e) => toPersistedMetadata(e));
      globalThis.localStorage?.setItem(this.storageKey, JSON.stringify(metadataOnly));
    } catch {
      // Ignore quota / storage failures gracefully
    }
  }

  private attachInMemorySnapshot(entry: Omit<AgentJournalEntry, 'previousSnapshot'>): AgentJournalEntry {
    const snap = this.snapshotsById.get(entry.id);
    return snap ? { ...entry, previousSnapshot: snap } : { ...entry };
  }

  record(entry: Omit<AgentJournalEntry, 'id' | 'timestamp'> & { timestamp?: number }): AgentJournalEntry {
    const cleanSnapshot = entry.previousSnapshot
      ? (stripSecretsDeep(entry.previousSnapshot) as Record<string, unknown>)
      : null;

    const id = makeActionId('jrn');
    const metadata = toPersistedMetadata({
      id,
      timestamp: entry.timestamp ?? Date.now(),
      ...(entry.actionId ? { actionId: entry.actionId } : {}),
      toolName: entry.toolName,
      permissionTier: entry.permissionTier,
      status: entry.status,
      summary: entry.summary,
      affectedResources: entry.affectedResources.slice(0, 25),
      ...(entry.verification ? { verification: entry.verification } : {}),
      ...(entry.error ? { error: entry.error } : {}),
    });

    if (cleanSnapshot) {
      this.snapshotsById.set(id, cleanSnapshot);
      // Bound in-memory snapshots to journal cap
      if (this.snapshotsById.size > MAX_JOURNAL_ENTRIES) {
        const oldestKey = this.snapshotsById.keys().next().value;
        if (oldestKey) this.snapshotsById.delete(oldestKey);
      }
    }

    this.entries = [metadata, ...this.entries].slice(0, MAX_JOURNAL_ENTRIES);
    this.save();
    return this.attachInMemorySnapshot(metadata);
  }

  getPreviousSnapshot(entryId: string): Record<string, unknown> | undefined {
    return this.snapshotsById.get(entryId);
  }

  list(limit = 50): AgentJournalEntry[] {
    return this.entries
      .slice(0, Math.max(0, limit))
      .map((entry) => this.attachInMemorySnapshot(entry));
  }

  getById(id: string): AgentJournalEntry | undefined {
    const found = this.entries.find((e) => e.id === id);
    return found ? this.attachInMemorySnapshot(found) : undefined;
  }

  getByActionId(actionId: string): AgentJournalEntry | undefined {
    const found = this.entries.find((e) => e.actionId === actionId);
    return found ? this.attachInMemorySnapshot(found) : undefined;
  }

  clear(): void {
    this.entries = [];
    this.snapshotsById.clear();
    this.save();
  }
}
