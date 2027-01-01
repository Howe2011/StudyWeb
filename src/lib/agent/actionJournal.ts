/**
 * Persistent Action Journal for StudyWeb's Agent Gateway.
 *
 * Records executed operations, affected resource IDs, timestamps, verification
 * status, and previous-state snapshots (foundation for undo and audit history).
 * Strictly strips any credential-like fields and stays account-scoped locally.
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

export class AgentActionJournal {
  private storageKey: string;
  private entries: AgentJournalEntry[];

  constructor(uid?: string | null) {
    this.storageKey = `${JOURNAL_STORAGE_PREFIX}${uid || 'guest'}`;
    this.entries = this.load();
  }

  private load(): AgentJournalEntry[] {
    try {
      const raw = globalThis.localStorage?.getItem(this.storageKey);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed
        .filter(
          (item): item is AgentJournalEntry =>
            Boolean(
              item &&
                typeof item === 'object' &&
                typeof item.id === 'string' &&
                typeof item.toolName === 'string' &&
                typeof item.timestamp === 'number'
            )
        )
        .slice(0, MAX_JOURNAL_ENTRIES);
    } catch {
      return [];
    }
  }

  private save(): void {
    try {
      globalThis.localStorage?.setItem(
        this.storageKey,
        JSON.stringify(this.entries.slice(0, MAX_JOURNAL_ENTRIES))
      );
    } catch {
      // Ignore quota / storage failures gracefully
    }
  }

  record(entry: Omit<AgentJournalEntry, 'id' | 'timestamp'> & { timestamp?: number }): AgentJournalEntry {
    const cleanSnapshot = entry.previousSnapshot
      ? (stripSecretsDeep(entry.previousSnapshot) as Record<string, unknown>)
      : null;

    const full: AgentJournalEntry = {
      id: makeActionId('jrn'),
      timestamp: entry.timestamp ?? Date.now(),
      ...(entry.actionId ? { actionId: entry.actionId } : {}),
      toolName: entry.toolName,
      permissionTier: entry.permissionTier,
      status: entry.status,
      summary: entry.summary,
      affectedResources: entry.affectedResources.slice(0, 25),
      ...(cleanSnapshot ? { previousSnapshot: cleanSnapshot } : {}),
      ...(entry.verification ? { verification: entry.verification } : {}),
      ...(entry.error ? { error: entry.error } : {}),
    };

    this.entries = [full, ...this.entries].slice(0, MAX_JOURNAL_ENTRIES);
    this.save();
    return full;
  }

  list(limit = 50): AgentJournalEntry[] {
    return this.entries.slice(0, Math.max(0, limit));
  }

  getById(id: string): AgentJournalEntry | undefined {
    return this.entries.find((e) => e.id === id);
  }

  getByActionId(actionId: string): AgentJournalEntry | undefined {
    return this.entries.find((e) => e.actionId === actionId);
  }

  clear(): void {
    this.entries = [];
    this.save();
  }
}
