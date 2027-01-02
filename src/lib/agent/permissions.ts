/**
 * Permission and Approval Manager for StudyWeb's Agent Gateway.
 *
 * Security & trust model:
 * - Browser approval tokens represent an **application-level confirmation boundary**
 *   (requiring an explicit client UI user gesture tied to an in-memory action ID
 *   and canonical argument hash). Because all decrypted StudyWeb workspace state
 *   lives client-side in the user's browser, this is NOT a cryptographic
 *   authorization secret against a compromised client runtime; rather, it strictly
 *   prevents autonomous/model-initiated writes, silent argument substitution,
 *   stale execution, or post-reload execution of redacted previews.
 * - Three strict permission tiers:
 *     1. `read`: runs immediately without user approval.
 *     2. `ordinary_write`: requires user approval by default (configurable for future).
 *     3. `high_impact`: ALWAYS requires explicit user confirmation (cannot be bypassed).
 * - Pending actions expire automatically after `approvalTtlMs` (default 15 min)
 *   and also expire across browser reloads whenever validated arguments were
 *   redacted from persistent storage.
 * - Forbidden targets (credentials, API keys, encryption keys, security settings)
 *   are unconditionally blocked regardless of configuration.
 */

import type {
  AgentActionPreview,
  AgentPendingAction,
  AgentPermissionTier,
} from './types.ts';

export const DEFAULT_APPROVAL_TTL_MS = 15 * 60 * 1000;

export interface AgentPermissionPolicy {
  /** Whether ordinary write operations (create note, append, rename) auto-execute without approval. Defaults to false. */
  allowAutoOrdinaryWrites: boolean;
  /** Time-to-live (ms) before an unapproved preview expires cleanly. */
  approvalTtlMs: number;
}

export const DEFAULT_PERMISSION_POLICY: AgentPermissionPolicy = {
  allowAutoOrdinaryWrites: false,
  approvalTtlMs: DEFAULT_APPROVAL_TTL_MS,
};

/**
 * Explicitly allowlisted narrowly scoped study-resource deletion tools.
 * Every allowlisted tool MUST carry `permissionTier: 'high_impact'`, require exact
 * target IDs and preview counts, and undergo explicit user confirmation.
 * Broad/inferred deletion, purge, wipe, and bulk-editing remain permanently blocked.
 */
export const ALLOWED_RESOURCE_DELETE_TOOLS: ReadonlySet<string> = new Set([
  'delete_flashcards',
  'delete_mcq_questions',
  'delete_mcq_deck',
  'delete_task',
  'delete_calendar_block',
]);

const FORBIDDEN_SECURITY_PATTERN =
  /(?:api[_-]?key|secret|credential|password|passphrase|token|encryption|decrypt|dek|kek|salt|auth|permission|role|admin|security|firewall|billing|purge|wipe|bulk|sql|db_|exec|eval|fs_|config)/i;

const FORBIDDEN_DELETE_PATTERN = /delete/i;

export function isForbiddenAgentToolName(name: string): boolean {
  const clean = name.trim();
  if (!clean) return true;
  if (FORBIDDEN_SECURITY_PATTERN.test(clean)) return true;
  if (FORBIDDEN_DELETE_PATTERN.test(clean) && !ALLOWED_RESOURCE_DELETE_TOOLS.has(clean)) {
    return true;
  }
  return false;
}

/** Deterministic canonical JSON serialization with sorted object keys. */
export function canonicalStableStringify(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalStableStringify(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys
    .map((k) => `${JSON.stringify(k)}:${canonicalStableStringify(obj[k])}`)
    .join(',')}}`;
}

/** Fast deterministic 64-bit-style hex hash (two FNV-1a lanes) for action/argument binding. */
export function computeCanonicalArgsHash(
  toolName: string,
  validatedArgs: Record<string, unknown>,
  expectedVersion?: string
): string {
  const payload = `${toolName}|${expectedVersion ?? ''}|${canonicalStableStringify(validatedArgs)}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < payload.length; i++) {
    const ch = payload.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

export function requiresUserApproval(
  tier: AgentPermissionTier,
  policy: AgentPermissionPolicy = DEFAULT_PERMISSION_POLICY
): boolean {
  if (tier === 'read') return false;
  if (tier === 'high_impact') return true; // High-impact ALWAYS requires explicit confirmation
  return !policy.allowAutoOrdinaryWrites;
}

export function makeActionId(prefix = 'act'): string {
  const rand =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID().slice(0, 10)
      : Math.random().toString(36).slice(2, 12);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

/** Application-level confirmation proof generated exclusively by UI click handlers. */
export interface AgentApprovalToken {
  readonly actionId: string;
  readonly argsHash: string;
  readonly approvedByUser: true;
  readonly at: number;
  readonly signal?: AbortSignal;
}

/** Create an explicit confirmation token strictly from a real user UI click (never from Gemini). */
export function createUserApprovalToken(
  action: AgentPendingAction,
  opts?: { signal?: AbortSignal }
): AgentApprovalToken {
  return Object.freeze({
    actionId: action.actionId,
    argsHash: action.argsHash,
    approvedByUser: true as const,
    at: Date.now(),
    ...(opts?.signal ? { signal: opts.signal } : {}),
  });
}

export class AgentPermissionManager {
  private policy: AgentPermissionPolicy;
  private pending = new Map<string, AgentPendingAction>();

  constructor(policy: Partial<AgentPermissionPolicy> = {}) {
    this.policy = {
      ...DEFAULT_PERMISSION_POLICY,
      ...policy,
      approvalTtlMs:
        typeof policy.approvalTtlMs === 'number' && policy.approvalTtlMs > 0
          ? policy.approvalTtlMs
          : DEFAULT_APPROVAL_TTL_MS,
    };
  }

  getPolicy(): AgentPermissionPolicy {
    return { ...this.policy };
  }

  updatePolicy(next: Partial<AgentPermissionPolicy>): void {
    this.policy = {
      ...this.policy,
      ...next,
      approvalTtlMs:
        typeof next.approvalTtlMs === 'number' && next.approvalTtlMs > 0
          ? next.approvalTtlMs
          : this.policy.approvalTtlMs,
    };
  }

  needsApproval(tier: AgentPermissionTier): boolean {
    return requiresUserApproval(tier, this.policy);
  }

  createPendingAction(params: {
    toolName: string;
    permissionTier: Exclude<AgentPermissionTier, 'read'>;
    validatedArgs: Record<string, unknown>;
    expectedVersion?: string;
    preview: AgentActionPreview;
    planSteps?: AgentPendingAction['planSteps'];
    conversationId?: string;
  }): AgentPendingAction {
    if (isForbiddenAgentToolName(params.toolName)) {
      throw new Error(`Action "${params.toolName}" is blocked by security policy.`);
    }
    const now = Date.now();
    const normalizedArgs = JSON.parse(
      JSON.stringify(params.validatedArgs)
    ) as Record<string, unknown>;
    const argsHash = computeCanonicalArgsHash(
      params.toolName,
      normalizedArgs,
      params.expectedVersion
    );
    const action: AgentPendingAction = {
      actionId: makeActionId('act'),
      ...(params.conversationId ? { conversationId: params.conversationId } : {}),
      toolName: params.toolName,
      permissionTier: params.permissionTier,
      validatedArgs: normalizedArgs,
      argsHash,
      ...(params.expectedVersion ? { expectedVersion: params.expectedVersion } : {}),
      preview: params.preview,
      ...(params.planSteps ? { planSteps: params.planSteps } : {}),
      status: 'pending',
      createdAt: now,
      updatedAt: now,
      expiresAt: now + this.policy.approvalTtlMs,
    };
    this.pending.set(action.actionId, action);
    return action;
  }

  getPendingAction(actionId: string): AgentPendingAction | undefined {
    this.expireStaleActions();
    return this.pending.get(actionId);
  }

  expireStaleActions(now = Date.now()): AgentPendingAction[] {
    const expired: AgentPendingAction[] = [];
    for (const [id, action] of this.pending.entries()) {
      if (action.status !== 'pending') continue;
      const ttlDeadline = action.expiresAt ?? action.createdAt + this.policy.approvalTtlMs;
      if (now > ttlDeadline) {
        const next: AgentPendingAction = {
          ...action,
          status: 'expired',
          updatedAt: now,
          error: 'Approval preview expired — ask StudyWeb AI to prepare a fresh preview.',
        };
        this.pending.set(id, next);
        expired.push(next);
      }
    }
    return expired;
  }

  /**
   * Restore persisted action cards cleanly after reload.
   * Because validated arguments containing workspace content are redacted from
   * localStorage, any previously-pending action whose full arguments are absent or
   * whose TTL lapsed transitions cleanly to `expired` rather than staying actionable.
   */
  hydratePendingActions(actions: AgentPendingAction[]): void {
    const now = Date.now();
    for (const a of actions) {
      if (!a || typeof a.actionId !== 'string' || !a.toolName) continue;
      if (isForbiddenAgentToolName(a.toolName)) continue;
      if (this.pending.has(a.actionId)) continue;

      const expectedHash = computeCanonicalArgsHash(a.toolName, a.validatedArgs ?? {}, a.expectedVersion);
      const deadline = a.expiresAt ?? a.createdAt + this.policy.approvalTtlMs;
      const argsIntact = expectedHash === a.argsHash;

      if (a.status === 'pending' && (!argsIntact || now > deadline)) {
        this.pending.set(a.actionId, {
          ...a,
          status: 'expired',
          updatedAt: now,
          error:
            a.error ||
            (!argsIntact
              ? 'Approval preview expired across reload — ask StudyWeb AI to prepare a fresh preview.'
              : 'Approval preview expired — ask StudyWeb AI to prepare a fresh preview.'),
        });
      } else if (argsIntact || a.status !== 'pending') {
        this.pending.set(a.actionId, { ...a });
      }
    }
  }

  listPendingActions(conversationId?: string): AgentPendingAction[] {
    this.expireStaleActions();
    return Array.from(this.pending.values())
      .filter((a) => !conversationId || a.conversationId === conversationId)
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  /**
   * Verify user confirmation matches the exact pending action, live TTL, and immutable args hash.
   * Prevents argument substitution, double execution, expired approval execution, or self-approval.
   */
  verifyAndMarkApproved(
    actionId: string,
    token: AgentApprovalToken | null | undefined
  ): { ok: true; action: AgentPendingAction } | { ok: false; error: string; code?: 'expired' } {
    if (!token || token.approvedByUser !== true) {
      return {
        ok: false,
        error: 'Explicit user approval is required before executing this action.',
      };
    }
    const action = this.pending.get(actionId);
    if (!action) {
      return { ok: false, error: 'Pending action was not found or has already expired.', code: 'expired' };
    }
    const now = Date.now();
    const ttlDeadline = action.expiresAt ?? action.createdAt + this.policy.approvalTtlMs;
    if (action.status === 'pending' && now > ttlDeadline) {
      const expiredAction: AgentPendingAction = {
        ...action,
        status: 'expired',
        updatedAt: now,
        error: 'Approval preview expired — ask StudyWeb AI to prepare a fresh preview.',
      };
      this.pending.set(actionId, expiredAction);
      return {
        ok: false,
        code: 'expired',
        error: 'Approval preview expired — ask StudyWeb AI to prepare a fresh preview.',
      };
    }
    if (action.status === 'expired') {
      return {
        ok: false,
        code: 'expired',
        error: 'Approval preview expired — ask StudyWeb AI to prepare a fresh preview.',
      };
    }
    if (action.status !== 'pending') {
      return {
        ok: false,
        error: `This action cannot be approved because its status is "${action.status}".`,
      };
    }
    if (token.actionId !== action.actionId || token.argsHash !== action.argsHash) {
      return {
        ok: false,
        error: 'Approval signature does not match the exact action arguments.',
      };
    }
    const recomputed = computeCanonicalArgsHash(
      action.toolName,
      action.validatedArgs,
      action.expectedVersion
    );
    if (recomputed !== action.argsHash) {
      return {
        ok: false,
        error: 'Action arguments changed after preview generation; approval rejected for safety.',
      };
    }
    const updated: AgentPendingAction = {
      ...action,
      status: 'executing',
      approvedAt: now,
      updatedAt: now,
    };
    this.pending.set(actionId, updated);
    return { ok: true, action: updated };
  }

  finalizeAction(
    actionId: string,
    patch: Pick<
      AgentPendingAction,
      'status' | 'executedAt' | 'resultSummary' | 'verificationMessage' | 'error' | 'planSteps'
    >
  ): AgentPendingAction | undefined {
    const existing = this.pending.get(actionId);
    if (!existing) return undefined;
    const updated: AgentPendingAction = {
      ...existing,
      ...patch,
      updatedAt: Date.now(),
    };
    this.pending.set(actionId, updated);
    return updated;
  }

  rejectAction(actionId: string): AgentPendingAction | undefined {
    const existing = this.pending.get(actionId);
    if (!existing || existing.status !== 'pending') return undefined;
    const updated: AgentPendingAction = {
      ...existing,
      status: 'rejected',
      updatedAt: Date.now(),
    };
    this.pending.set(actionId, updated);
    return updated;
  }
}
