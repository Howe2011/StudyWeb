/**
 * Persistent Action Journal for StudyWeb's Agent Gateway.
 *
 * Security & privacy invariants:
 * - Persists ONLY non-sensitive audit metadata (IDs, timestamps, tool name,
 *   permission tier, status, canonical non-content action labels, redacted
 *   resource refs with IDs/types only, and sanitized verification flags) to
 *   localStorage.
 * - Free-form user note titles, decrypted note excerpts, quoted text, and raw
 *   error payloads containing user text are NEVER persisted to localStorage.
 * - Full `previousSnapshot` payloads stay strictly in memory for the current
 *   active session only.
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

function redactFreeText(raw: string, fallback: string, maxLen = 140): string {
  const clean = String(raw || '').trim();
  if (!clean) return fallback;
  // Strip any quoted user strings, code blocks, newlines, or secret tokens.
  const withoutQuotes = clean
    .replace(/```[\s\S]*?```/g, '[redacted]')
    .replace(/"[^"]*"/g, '[redacted]')
    .replace(/'[^']*'/g, '[redacted]')
    .replace(/\s+/g, ' ')
    .trim();
  if (!withoutQuotes || withoutQuotes === '[redacted]') return fallback;
  return withoutQuotes.slice(0, maxLen);
}

const ALLOWED_JOURNAL_ERROR_CATEGORIES = new Set([
  'conflict',
  'validation_failed',
  'not_found',
  'storage_error',
  'permission_blocked',
  'limit_reached',
  'execution_error',
]);

function classifyJournalError(raw?: string): string {
  const text = String(raw || '').trim();
  if (!text) return 'execution_error';
  if (ALLOWED_JOURNAL_ERROR_CATEGORIES.has(text)) return text;
  const lower = text.toLowerCase();
  if (lower.includes('conflict') || lower.includes('changed since') || lower.includes('stale')) return 'conflict';
  if (lower.includes('not found') || lower.includes('missing') || lower.includes('no longer exists')) return 'not_found';
  if (lower.includes('security policy') || lower.includes('prohibited') || lower.includes('blocked') || lower.includes('forbidden')) return 'permission_blocked';
  if (lower.includes('limit') || lower.includes('exceeds') || lower.includes('budget')) return 'limit_reached';
  if (lower.includes('storage') || lower.includes('quota') || lower.includes('sync') || lower.includes('persist')) return 'storage_error';
  if (lower.includes('invalid') || lower.includes('required') || lower.includes('must be')) return 'validation_failed';
  return 'execution_error';
}

function buildSafeNonContentSummary(entry: Pick<AgentJournalEntry, 'toolName' | 'status' | 'summary' | 'affectedResources'>): string {
  const count = Array.isArray(entry.affectedResources) ? entry.affectedResources.length : 0;
  const suffix = count > 1 ? ` (${count} items)` : '';

  if (entry.status === 'blocked') {
    return `Blocked restricted tool (${entry.toolName})`;
  }
  if (entry.status === 'rejected') {
    return `Rejected proposed ${entry.toolName.replace(/_/g, ' ')}`;
  }
  if (entry.status === 'conflict') {
    return `Skipped ${entry.toolName.replace(/_/g, ' ')} due to version conflict`;
  }
  if (entry.status === 'failed') {
    return `Failed ${entry.toolName.replace(/_/g, ' ')}`;
  }
  if (entry.status === 'partially_completed') {
    return `Partially completed ${entry.toolName.replace(/_/g, ' ')}${suffix}`;
  }

  switch (entry.toolName) {
    case 'create_note':
      return 'Created note';
    case 'append_to_note':
      return 'Appended to note';
    case 'update_note':
      return 'Updated note';
    case 'create_folder':
      return 'Created folder';
    case 'move_resource':
      return 'Moved resource';
    case 'rename_resource':
      return 'Renamed resource';
    case 'organize_resources':
      return `Organized resources${suffix}`;
    case 'update_topic_progress':
      return 'Updated specification progress';
    case 'add_spec_topic':
      return 'Added specification topic';
    case 'update_spec_topic':
      return 'Updated specification topic';
    case 'create_flashcards':
      return `Created flashcards${suffix}`;
    case 'update_flashcard':
      return 'Updated flashcard';
    case 'move_flashcards':
      return `Moved flashcards${suffix}`;
    case 'merge_duplicate_flashcards':
      return 'Merged duplicate flashcards';
    case 'delete_flashcards':
      return `Deleted flashcards${suffix}`;
    case 'create_mcq_deck':
      return 'Created MCQ deck';
    case 'append_mcq_questions':
      return `Added MCQ questions${suffix}`;
    case 'update_mcq_question':
      return 'Updated MCQ question';
    case 'reorder_mcq_questions':
      return 'Reordered MCQ questions';
    case 'merge_mcq_decks':
      return 'Merged MCQ decks';
    case 'delete_mcq_questions':
      return `Deleted MCQ questions${suffix}`;
    case 'delete_mcq_deck':
      return 'Deleted MCQ deck';
    case 'create_task':
      return 'Created task';
    case 'update_task':
      return 'Updated task';
    case 'delete_task':
      return 'Deleted task';
    case 'create_calendar_block':
      return 'Created calendar block';
    case 'update_calendar_block':
      return 'Updated calendar block';
    case 'delete_calendar_block':
      return 'Deleted calendar block';
    default:
      return redactFreeText(entry.summary, `Executed ${entry.toolName.replace(/_/g, ' ')}`, 120);
  }
}

function toPersistedMetadata(entry: AgentJournalEntry): Omit<AgentJournalEntry, 'previousSnapshot'> {
  return {
    id: entry.id,
    timestamp: entry.timestamp,
    ...(entry.actionId ? { actionId: entry.actionId } : {}),
    toolName: entry.toolName,
    permissionTier: entry.permissionTier,
    status: entry.status,
    summary: buildSafeNonContentSummary(entry),
    affectedResources: Array.isArray(entry.affectedResources)
      ? entry.affectedResources.slice(0, 25).map((ref) => ({
          type: ref.type,
          id: ref.id,
          // Never persist user-supplied titles into localStorage; keep non-content label + ID.
          title: `[${ref.type}]`,
        }))
      : [],
    ...(entry.verification
      ? {
          verification: {
            verified: Boolean(entry.verification.verified),
            message: entry.verification.verified ? 'Verified in workspace.' : 'Pending sync.',
            ...(entry.verification.newVersion
              ? { newVersion: String(entry.verification.newVersion).slice(0, 120) }
              : {}),
          },
        }
      : {}),
    ...(entry.error
      ? {
          error: classifyJournalError(entry.error),
        }
      : {}),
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
      let needsRewrite = false;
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
          const sanitized = toPersistedMetadata(item as unknown as AgentJournalEntry);
          if (JSON.stringify(item) !== JSON.stringify(sanitized)) {
            needsRewrite = true;
          }
          return sanitized;
        })
        .slice(0, MAX_JOURNAL_ENTRIES);
      if (cleaned.length !== parsed.length) {
        needsRewrite = true;
      }
      if (needsRewrite) {
        // Scrub any legacy snapshots, unredacted free-form titles/text, or raw errors from localStorage.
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
