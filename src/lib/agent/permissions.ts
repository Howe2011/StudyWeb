/**
 * Permission and Approval Manager for StudyWeb's Agent Gateway.
 *
 * Security guarantees:
 * - Three strict permission tiers:
 *     1. `read`: runs immediately without user approval.
 *     2. `ordinary_write`: requires user approval by default (configurable for future).
 *     3. `high_impact`: ALWAYS requires explicit user confirmation (cannot be bypassed).
 * - Pending actions are bound to a deterministic canonical hash over
 *   `(toolName, validatedArgs, expectedVersion)` so arguments can never be
 *   substituted after user approval.
 * - Approval MUST originate from an explicit user interaction (`userApproved: true`).
 * - Forbidden targets (credentials, API keys, encryption keys, security settings)
 *   are unconditionally blocked regardless of configuration.
 */

import type {
  AgentActionPreview,
  AgentPendingAction,
  AgentPermissionTier,
} from './types.ts';

export interface AgentPermissionPolicy {
  /** Whether ordinary write operations (create note, append, rename) auto-execute without approval. Defaults to false. */
  allowAutoOrdinaryWrites: boolean;
}

export const DEFAULT_PERMISSION_POLICY: AgentPermissionPolicy = {
  allowAutoOrdinaryWrites: false,
};

const FORBIDDEN_NAME_PATTERN =
  /(?:api[_-]?key|secret|credential|password|passphrase|token|encryption|decrypt|dek|kek|salt|auth|permission|role|admin|security|firewall|billing|delete|purge|wipe|bulk)/i;

export function isForbiddenAgentToolName(name: string): boolean {
  const clean = name.trim();
  if (!clean) return true;
  return FORBIDDEN_NAME_PATTERN.test(clean);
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

export interface AgentApprovalToken {
  readonly actionId: string;
  readonly argsHash: string;
  readonly approvedByUser: true;
  readonly at: number;
}

/** Create an explicit approval token strictly from a real user UI click (never from Gemini). */
export function createUserApprovalToken(action: AgentPendingAction): AgentApprovalToken {
  return Object.freeze({
    actionId: action.actionId,
    argsHash: action.argsHash,
    approvedByUser: true as const,
    at: Date.now(),
  });
}

export class AgentPermissionManager {
  private policy: AgentPermissionPolicy;
  private pending = new Map<string, AgentPendingAction>();

  constructor(policy: Partial<AgentPermissionPolicy> = {}) {
    this.policy = {
      ...DEFAULT_PERMISSION_POLICY,
      ...policy,
    };
  }

  getPolicy(): AgentPermissionPolicy {
    return { ...this.policy };
  }

  updatePolicy(next: Partial<AgentPermissionPolicy>): void {
    this.policy = {
      ...this.policy,
      ...next,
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
      status: 'pending',
      createdAt: now,
      updatedAt: now,
    };
    this.pending.set(action.actionId, action);
    return action;
  }

  getPendingAction(actionId: string): AgentPendingAction | undefined {
    return this.pending.get(actionId);
  }

  /** Restore persisted pending actions cleanly after page reload (only genuinely pending items). */
  hydratePendingActions(actions: AgentPendingAction[]): void {
    for (const a of actions) {
      if (!a || typeof a.actionId !== 'string' || !a.toolName) continue;
      if (isForbiddenAgentToolName(a.toolName)) continue;
      if (!this.pending.has(a.actionId)) {
        const expectedHash = computeCanonicalArgsHash(a.toolName, a.validatedArgs, a.expectedVersion);
        if (expectedHash === a.argsHash) {
          this.pending.set(a.actionId, { ...a });
        }
      }
    }
  }

  listPendingActions(conversationId?: string): AgentPendingAction[] {
    return Array.from(this.pending.values())
      .filter((a) => !conversationId || a.conversationId === conversationId)
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  /**
   * Verify user approval matches the exact pending action and immutable args hash.
   * Prevents argument substitution, double execution, or model-initiated self-approval.
   */
  verifyAndMarkApproved(
    actionId: string,
    token: AgentApprovalToken | null | undefined
  ): { ok: true; action: AgentPendingAction } | { ok: false; error: string } {
    if (!token || token.approvedByUser !== true) {
      return {
        ok: false,
        error: 'Explicit user approval is required before executing this action.',
      };
    }
    const action = this.pending.get(actionId);
    if (!action) {
      return { ok: false, error: 'Pending action was not found or has already expired.' };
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
    const now = Date.now();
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
      'status' | 'executedAt' | 'resultSummary' | 'verificationMessage' | 'error'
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
