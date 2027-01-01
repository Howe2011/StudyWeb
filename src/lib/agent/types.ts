/**
 * Core type contracts for StudyWeb's modular client-side Agent Gateway.
 *
 * Security & data boundary invariants:
 * - Decrypted workspace data and mutations ALWAYS execute client-side using
 *   existing StudyWeb domain services.
 * - Model-supplied tool calls are treated strictly as untrusted proposals and
 *   validated independently before execution or approval preview creation.
 * - Credentials, API keys, encryption keys, and security/permission settings
 *   are permanently off-limits to the agent.
 */

import type { QuizDeckSummary, WorkspaceData } from '../../types.ts';

export type AgentPermissionTier = 'read' | 'ordinary_write' | 'high_impact';

export type AgentToolCategory =
  | 'workspace'
  | 'search'
  | 'notes'
  | 'organization'
  | 'meta';

export interface AgentJsonSchemaProperty {
  type: 'string' | 'number' | 'integer' | 'boolean' | 'array' | 'object';
  description: string;
  enum?: readonly string[];
  items?: {
    type: 'string' | 'number' | 'integer' | 'boolean' | 'object';
    enum?: readonly string[];
    properties?: Record<string, AgentJsonSchemaProperty>;
    required?: readonly string[];
  };
  properties?: Record<string, AgentJsonSchemaProperty>;
  required?: readonly string[];
}

export interface AgentToolParametersSchema {
  type: 'object';
  properties: Record<string, AgentJsonSchemaProperty>;
  required?: readonly string[];
}

/** Function declaration shape forwarded to Gemini Interactions API (`type: 'function'`). */
export interface AgentToolDeclaration {
  type: 'function';
  name: string;
  description: string;
  parameters: AgentToolParametersSchema;
}

export interface AgentActionDiffItem {
  label: string;
  before?: string;
  after: string;
}

export interface AgentActionPreview {
  title: string;
  summary: string;
  targetLabel: string;
  resourceType: 'note' | 'subject' | 'note_folder' | 'mcq_deck' | 'workspace';
  resourceId?: string;
  changes: AgentActionDiffItem[];
  warnings?: string[];
  destructive?: boolean;
}

export interface AgentAffectedResourceRef {
  type: 'note' | 'subject' | 'note_folder' | 'flashcard_deck' | 'mcq_deck';
  id: string;
  title: string;
}

export interface AgentToolValidationOk<TArgs = Record<string, unknown>> {
  ok: true;
  args: TArgs;
}

export interface AgentToolValidationError {
  ok: false;
  error: string;
  code?: 'invalid_arguments' | 'not_found' | 'forbidden' | 'conflict';
}

export type AgentToolValidationResult<TArgs = Record<string, unknown>> =
  | AgentToolValidationOk<TArgs>
  | AgentToolValidationError;

export interface AgentWorkspaceAccess {
  getWorkspace: () => WorkspaceData;
  getMcqDecks: () => QuizDeckSummary[];
  /** Apply a functional update through StudyWeb's existing persistence/sync pipeline. */
  updateWorkspace: (updater: (prev: WorkspaceData) => WorkspaceData) => void;
  /** Optional MCQ metadata rename hook using existing mcqDeckApi service. */
  renameMcqDeck?: (deckId: string, newTitle: string) => Promise<{ ok: boolean; error?: string }>;
  uid?: string | null;
}

export interface AgentToolExecutionResult {
  ok: boolean;
  /** Structured JSON-safe data returned to Gemini or logged for verification. */
  data?: Record<string, unknown>;
  summary: string;
  affectedResources?: AgentAffectedResourceRef[];
  /** Optional pre-change snapshot stored in Action Journal for recovery/undo foundation. */
  previousSnapshot?: Record<string, unknown> | null;
  /** Post-execution verification details confirming state actually persisted. */
  verification?: {
    verified: boolean;
    message: string;
    newVersion?: string;
  };
  error?: string;
  errorCode?: 'invalid_arguments' | 'not_found' | 'forbidden' | 'conflict' | 'execution_error';
}

export interface AgentToolDefinition<TArgs = Record<string, unknown>> {
  name: string;
  description: string;
  category: AgentToolCategory;
  /** Static default permission tier; can also be escalated dynamically per call. */
  permissionTier: AgentPermissionTier;
  parameters: AgentToolParametersSchema;
  /** Optionally escalate permission tier based on validated args (e.g., destructive replace -> high_impact). */
  classifyPermission?: (args: TArgs, ctx: AgentWorkspaceAccess) => AgentPermissionTier;
  /** Independent server-grade validation of untrusted Gemini arguments against live state. */
  validate: (rawArgs: unknown, ctx: AgentWorkspaceAccess) => AgentToolValidationResult<TArgs>;
  /** Compute an optimistic concurrency version fingerprint for write targets. */
  getExpectedVersion?: (args: TArgs, ctx: AgentWorkspaceAccess) => string | undefined;
  /** Generate a human-readable preview for approval-gated actions. */
  buildPreview?: (args: TArgs, ctx: AgentWorkspaceAccess) => AgentActionPreview;
  /** Execute the tool via existing StudyWeb services. */
  execute: (
    args: TArgs,
    ctx: AgentWorkspaceAccess,
    opts?: { expectedVersion?: string }
  ) => Promise<AgentToolExecutionResult> | AgentToolExecutionResult;
}

export type AgentPendingActionStatus =
  | 'pending'
  | 'approved'
  | 'executing'
  | 'executed'
  | 'rejected'
  | 'conflict'
  | 'failed';

export interface AgentPendingAction {
  actionId: string;
  conversationId?: string;
  toolName: string;
  permissionTier: Exclude<AgentPermissionTier, 'read'>;
  /** Exact validated arguments approved by the user — never substituted post-approval. */
  validatedArgs: Record<string, unknown>;
  /** Deterministic fingerprint over toolName + canonical args + expectedVersion. */
  argsHash: string;
  expectedVersion?: string;
  preview: AgentActionPreview;
  status: AgentPendingActionStatus;
  createdAt: number;
  updatedAt: number;
  approvedAt?: number;
  executedAt?: number;
  resultSummary?: string;
  verificationMessage?: string;
  error?: string;
}

export type AgentJournalStatus =
  | 'executed'
  | 'rejected'
  | 'conflict'
  | 'failed'
  | 'blocked';

export interface AgentJournalEntry {
  id: string;
  timestamp: number;
  actionId?: string;
  toolName: string;
  permissionTier: AgentPermissionTier;
  status: AgentJournalStatus;
  summary: string;
  affectedResources: AgentAffectedResourceRef[];
  previousSnapshot?: Record<string, unknown> | null;
  verification?: {
    verified: boolean;
    message: string;
    newVersion?: string;
  };
  error?: string;
}

export type AgentActivityPhase =
  | 'inspecting'
  | 'searching'
  | 'preparing'
  | 'awaiting_approval'
  | 'executing'
  | 'verifying'
  | 'completed'
  | 'rejected'
  | 'failed';

export interface AgentActivityItem {
  id: string;
  phase: AgentActivityPhase;
  label: string;
  detail?: string;
  timestamp: number;
}

/** Provider-neutral stateless turn step shape replayed to `/api/assistant/agent/step`. */
export interface AgentModelStep {
  type: string;
  id?: string;
  name?: string;
  arguments?: Record<string, unknown>;
  call_id?: string;
  result?: string;
  content?: Array<{ type: string; text?: string }>;
  summary?: Array<{ type: string; text?: string }>;
  signature?: string;
  [key: string]: unknown;
}

export interface AgentFunctionCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}
