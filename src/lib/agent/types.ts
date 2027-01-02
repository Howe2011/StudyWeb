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
  | 'subjects'
  | 'flashcards'
  | 'mcq'
  | 'planner'
  | 'calendar'
  | 'analysis'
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
  resourceType:
    | 'note'
    | 'subject'
    | 'spec_topic'
    | 'note_folder'
    | 'flashcard'
    | 'flashcard_deck'
    | 'flashcard_folder'
    | 'mcq_question'
    | 'mcq_deck'
    | 'mcq_folder'
    | 'task'
    | 'calendar_block'
    | 'schedule_plan'
    | 'workspace';
  resourceId?: string;
  changes: AgentActionDiffItem[];
  warnings?: string[];
  destructive?: boolean;
}

export interface AgentAffectedResourceRef {
  type:
    | 'note'
    | 'subject'
    | 'spec_topic'
    | 'note_folder'
    | 'flashcard'
    | 'flashcard_deck'
    | 'flashcard_folder'
    | 'mcq_question'
    | 'mcq_deck'
    | 'mcq_folder'
    | 'task'
    | 'calendar_block'
    | 'schedule_plan'
    | 'workspace';
  id: string;
  title: string;
}

export interface AgentPlanStepStatusItem {
  stepIndex: number;
  action: 'create_folder' | 'move_resource' | 'rename_resource';
  label: string;
  resourceType: string;
  resourceId?: string;
  status: 'pending' | 'executed' | 'conflict' | 'failed' | 'skipped';
  summary?: string;
  error?: string;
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

export type McqDeckCoverageStatus = 'complete' | 'partial' | 'unloaded' | 'unavailable';

export interface AgentMcqHydrationResult {
  hydratedCount: number;
  unloadedDeckIds: string[];
  partialDeckIds?: string[];
  completeDeckIds?: string[];
  fetchFailed?: boolean;
  note?: string;
}

export interface AgentMcqCardInput {
  id?: string;
  question: string;
  answer: string;
  section: string;
  options?: string[];
  correctIndex?: number;
  cardId?: string;
  learningItemId?: string;
  explanation?: string;
  difficulty?: 'easy' | 'medium' | 'hard';
}

export interface AgentMcqDeckDetail {
  id: string;
  title: string;
  subject: string;
  cardCount: number;
  sections: QuizDeckSummary['sections'];
  cards: AgentMcqCardInput[];
}

export interface AgentWorkspaceAccess {
  getWorkspace: () => WorkspaceData;
  getMcqDecks: () => QuizDeckSummary[];
  /** Apply a functional update through StudyWeb's existing persistence/sync pipeline. */
  updateWorkspace: (updater: (prev: WorkspaceData) => WorkspaceData) => void;
  /** Optional MCQ metadata rename hook using existing mcqDeckApi service. */
  renameMcqDeck?: (deckId: string, newTitle: string) => Promise<{ ok: boolean; error?: string }>;
  /** Optional MCQ metadata subject update hook using existing mcqDeckApi service. */
  moveMcqDeckSubject?: (
    deckId: string,
    newSubjectName: string
  ) => Promise<{ ok: boolean; error?: string }>;
  /** Optional hook to hydrate MCQ deck questions/options/explanations before search or inspection. */
  ensureMcqDecksHydrated?: (
    deckIds?: string[],
    opts?: { signal?: AbortSignal }
  ) => Promise<AgentMcqHydrationResult>;
  /** Canonical MCQ CRUD hooks powered by `mcqDeckApi.ts` / `liveQuizCloud.ts`. */
  loadMcqDeckDetail?: (
    deckId: string,
    opts?: { signal?: AbortSignal }
  ) => Promise<AgentMcqDeckDetail | null>;
  createMcqDeck?: (
    params: {
      title: string;
      subject: string;
      cards: AgentMcqCardInput[];
    },
    opts?: { signal?: AbortSignal }
  ) => Promise<{
    ok: boolean;
    deck?: QuizDeckSummary;
    readBackDeck?: AgentMcqDeckDetail | null;
    verified?: boolean;
    verificationStatus?: 'verified' | 'saved_unverified' | 'partially_completed' | 'failed' | 'conflict';
    verificationMessage?: string;
    verificationMismatches?: string[];
    error?: string;
    aborted?: boolean;
  }>;
  updateMcqDeck?: (
    params: {
      deckId: string;
      title?: string;
      subject?: string;
      cards?: AgentMcqCardInput[];
      deletedQuestionIds?: string[];
    },
    opts?: { signal?: AbortSignal }
  ) => Promise<{
    ok: boolean;
    deck?: QuizDeckSummary | null;
    readBackDeck?: AgentMcqDeckDetail | null;
    pendingSync?: boolean;
    verified?: boolean;
    verificationStatus?: 'verified' | 'saved_unverified' | 'partially_completed' | 'failed' | 'conflict';
    verificationMessage?: string;
    verificationMismatches?: string[];
    error?: string;
    aborted?: boolean;
  }>;
  deleteMcqDeck?: (
    deckId: string,
    opts?: { signal?: AbortSignal }
  ) => Promise<{
    ok: boolean;
    verified?: boolean;
    verificationStatus?: 'verified' | 'saved_unverified' | 'partially_completed' | 'failed' | 'conflict';
    verificationMessage?: string;
    error?: string;
    aborted?: boolean;
  }>;
  uid?: string | null;
}

export type AgentVerificationStatus =
  | 'verified'
  | 'saved_unverified'
  | 'partially_completed'
  | 'failed'
  | 'conflict';

export interface AgentToolExecutionResult {
  ok: boolean;
  /** Optional granular outcome when a multi-step plan succeeds partially. */
  partialStatus?: 'partially_completed';
  /** Structured JSON-safe data returned to Gemini or logged for verification. */
  data?: Record<string, unknown>;
  summary: string;
  affectedResources?: AgentAffectedResourceRef[];
  planSteps?: AgentPlanStepStatusItem[];
  /** Optional pre-change snapshot stored strictly in memory for active session audit/undo foundation. */
  previousSnapshot?: Record<string, unknown> | null;
  /** Post-execution verification details confirming state actually persisted. */
  verification?: {
    verified: boolean;
    status?: AgentVerificationStatus;
    message: string;
    newVersion?: string;
    mismatches?: string[];
  };
  error?: string;
  errorCode?:
    | 'invalid_arguments'
    | 'not_found'
    | 'forbidden'
    | 'conflict'
    | 'execution_error'
    | 'aborted'
    | 'timeout';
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
  validate: (
    rawArgs: unknown,
    ctx: AgentWorkspaceAccess,
    opts?: { preserveExistingIds?: boolean }
  ) => AgentToolValidationResult<TArgs>;
  /** Compute an optimistic concurrency version fingerprint for write targets. */
  getExpectedVersion?: (args: TArgs, ctx: AgentWorkspaceAccess) => string | undefined;
  /** Generate a human-readable preview for approval-gated actions. */
  buildPreview?: (args: TArgs, ctx: AgentWorkspaceAccess) => AgentActionPreview;
  /** Execute the tool via existing StudyWeb services. */
  execute: (
    args: TArgs,
    ctx: AgentWorkspaceAccess,
    opts?: { expectedVersion?: string; signal?: AbortSignal }
  ) => Promise<AgentToolExecutionResult> | AgentToolExecutionResult;
}

export type AgentPendingActionStatus =
  | 'pending'
  | 'approved'
  | 'executing'
  | 'executed'
  | 'saved_unverified'
  | 'partially_completed'
  | 'rejected'
  | 'expired'
  | 'conflict'
  | 'failed'
  | 'aborted';

export interface AgentPendingAction {
  actionId: string;
  conversationId?: string;
  toolName: string;
  permissionTier: Exclude<AgentPermissionTier, 'read'>;
  /** Exact validated arguments approved by the user — kept in memory only, never persisted to localStorage. */
  validatedArgs: Record<string, unknown>;
  /** Deterministic fingerprint over toolName + canonical args + expectedVersion. */
  argsHash: string;
  expectedVersion?: string;
  preview: AgentActionPreview;
  planSteps?: AgentPlanStepStatusItem[];
  status: AgentPendingActionStatus;
  createdAt: number;
  updatedAt: number;
  expiresAt?: number;
  approvedAt?: number;
  executedAt?: number;
  resultSummary?: string;
  verificationStatus?: AgentVerificationStatus;
  verificationMessage?: string;
  error?: string;
}

export type AgentJournalStatus =
  | 'executed'
  | 'saved_unverified'
  | 'partially_completed'
  | 'rejected'
  | 'conflict'
  | 'failed'
  | 'blocked'
  | 'aborted';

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
    status?: AgentVerificationStatus;
    message: string;
    newVersion?: string;
    mismatches?: string[];
  };
  error?: string;
}

export interface AgentExecutionLimits {
  maxSteps?: number;
  maxToolCalls?: number;
  maxAffectedResources?: number;
  maxExecutionTimeMs?: number;
  maxTotalTokens?: number;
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
