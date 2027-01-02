/**
 * Central Agent Gateway & Coordinator for StudyWeb.
 *
 * Single execution path for every agent capability:
 *   User request
 *     → Gemini selects registered tool(s)
 *     → Agent Gateway validates arguments & checks forbidden names
 *     → Permission check (`read` / `ordinary_write` / `high_impact`)
 *     → Read executes immediately OR write generates immutable preview
 *     → Explicit user approval (never Gemini) unlocks write execution
 *     → Existing StudyWeb service executes & verifies
 *     → Action Journal records result + previous snapshot
 *
 * Protections:
 * - Max-step loop guard (`DEFAULT_MAX_STEPS = 8`)
 * - Duplicate tool-call guard within a turn (prevents wasted loops & API calls)
 * - Stateless step replay (`store: false` server-side)
 */

import { AgentActionJournal } from './actionJournal.ts';
import { buildOrganizePreviewAndSteps, OrganizeResourcesArgs } from './actionPlanner.ts';
import {
  AgentApprovalToken,
  AgentPermissionManager,
  AgentPermissionPolicy,
  computeCanonicalArgsHash,
  isForbiddenAgentToolName,
  makeActionId,
} from './permissions.ts';
import { evaluateAdaptiveThinkingEscalation, type ThinkingSelectionSource } from '../assistant/modelOrchestrator.ts';
import type { AssistantModelDescriptor, GeminiThinkingLevel } from '../assistant/modelCapabilities.ts';
import { AgentToolRegistry } from './toolRegistry.ts';
import { registerDefaultStudyWebTools } from './workspaceTools.ts';
import type {
  AgentActivityItem,
  AgentExecutionLimits,
  AgentFunctionCall,
  AgentModelStep,
  AgentPendingAction,
  AgentPlanStepStatusItem,
  AgentToolCategory,
  AgentToolDeclaration,
  AgentToolExecutionResult,
  AgentWorkspaceAccess,
} from './types.ts';

export interface AgentStepRequestPayload {
  model: string;
  input: AgentModelStep[] | string;
  systemInstruction?: string;
  tools: AgentToolDeclaration[];
  thinkingLevel?: GeminiThinkingLevel | null;
  signal?: AbortSignal;
}

export interface AgentStepResponsePayload {
  id?: string;
  status?: string;
  outputText: string;
  steps: AgentModelStep[];
  functionCalls: AgentFunctionCall[];
  usage: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    thoughtTokens?: number;
  };
}

export type AgentModelStepFn = (
  req: AgentStepRequestPayload
) => Promise<AgentStepResponsePayload>;

export type AgentLimitReason =
  | 'max_steps'
  | 'max_tool_calls'
  | 'max_affected_resources'
  | 'timeout'
  | 'token_budget';

export interface AgentTurnCheckpoint {
  conversationSteps: AgentModelStep[];
  executedSignatures: string[];
  readCacheEntries: Array<[string, Record<string, unknown>]>;
  activities: AgentActivityItem[];
  pendingActions: AgentPendingAction[];
  totalCalls: number;
  totalAffected: number;
  executedReadCount: number;
  toolErrorCount: number;
  stepCount: number;
  apiCallCount: number;
  usage: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    thoughtTokens: number;
  };
  thinkingLevelUsed: GeminiThinkingLevel | null;
  thinkingEscalated: boolean;
  escalationReason?: string;
}

export interface AgentRunResult {
  finalText: string;
  activities: AgentActivityItem[];
  pendingActions: AgentPendingAction[];
  executedReadCount: number;
  stepCount: number;
  apiCallCount: number;
  endpointAttempts: number;
  retryAttempts: number;
  failedCalls: number;
  thinkingLevelUsed: GeminiThinkingLevel | null;
  thinkingEscalated: boolean;
  escalationReason?: string;
  usage: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    thoughtTokens: number;
  };
  hitLoopLimit: boolean;
  limitReason?: AgentLimitReason;
  canResume?: boolean;
  checkpoint?: AgentTurnCheckpoint;
}

export class AgentTurnError extends Error {
  readonly causeError: unknown;
  readonly apiCallCount: number;
  readonly endpointAttempts: number;
  readonly retryAttempts: number;
  readonly failedCalls: number;
  readonly partialUsage: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    thoughtTokens: number;
  };
  readonly activities: AgentActivityItem[];
  readonly pendingActions: AgentPendingAction[];

  constructor(params: {
    message: string;
    name?: string;
    causeError?: unknown;
    apiCallCount: number;
    endpointAttempts: number;
    retryAttempts: number;
    failedCalls: number;
    partialUsage: {
      inputTokens: number;
      outputTokens: number;
      totalTokens: number;
      thoughtTokens: number;
    };
    activities: AgentActivityItem[];
    pendingActions: AgentPendingAction[];
  }) {
    super(params.message);
    this.name = params.name || 'AgentTurnError';
    this.causeError = params.causeError;
    this.apiCallCount = params.apiCallCount;
    this.endpointAttempts = params.endpointAttempts;
    this.retryAttempts = params.retryAttempts;
    this.failedCalls = params.failedCalls;
    this.partialUsage = params.partialUsage;
    this.activities = params.activities;
    this.pendingActions = params.pendingActions;
  }
}

export const DEFAULT_AGENT_MAX_STEPS = 8;
export const DEFAULT_MAX_TOOL_CALLS_PER_TURN = 16;
export const DEFAULT_MAX_AFFECTED_RESOURCES = 10;
export const DEFAULT_MAX_EXECUTION_TIME_MS = 90_000;
export const DEFAULT_MAX_TOTAL_TOKENS = 60_000;
export const DEFAULT_MIN_STEP_HEADROOM_MS = 6_500;

export const DEFAULT_AGENT_EXECUTION_LIMITS: Required<AgentExecutionLimits> = {
  maxSteps: DEFAULT_AGENT_MAX_STEPS,
  maxToolCalls: DEFAULT_MAX_TOOL_CALLS_PER_TURN,
  maxAffectedResources: DEFAULT_MAX_AFFECTED_RESOURCES,
  maxExecutionTimeMs: DEFAULT_MAX_EXECUTION_TIME_MS,
  maxTotalTokens: DEFAULT_MAX_TOTAL_TOKENS,
};

/**
 * Compact older bulky `function_result` payloads outside the recent step window
 * while keeping `user_input`, `thought` signatures, and `function_call` steps
 * intact so stateless Interactions API replay stays strictly valid and lean.
 */
export function compactReplaySteps(
  steps: readonly AgentModelStep[],
  keepRecentTailSteps = 8
): AgentModelStep[] {
  if (steps.length <= keepRecentTailSteps + 1) return [...steps];
  const cutoffIdx = Math.max(1, steps.length - keepRecentTailSteps);
  return steps.map((step, idx) => {
    if (idx >= cutoffIdx || step.type !== 'function_result' || typeof step.result !== 'string') {
      return step;
    }
    if (step.result.length <= 900) return step;
    try {
      const parsed = JSON.parse(step.result) as Record<string, unknown>;
      const compact: Record<string, unknown> = {
        ok: parsed.ok !== false,
        compactedFromEarlierStep: true,
        ...(typeof parsed.id === 'string' ? { id: parsed.id } : {}),
        ...(typeof parsed.title === 'string' ? { title: parsed.title } : {}),
        ...(typeof parsed.name === 'string' ? { name: parsed.name } : {}),
        ...(typeof parsed.version === 'string' ? { version: parsed.version } : {}),
        ...(typeof parsed.summary === 'string' ? { summary: parsed.summary } : {}),
        ...(typeof parsed.error === 'string' ? { error: parsed.error } : {}),
        ...(typeof parsed.status === 'string' ? { status: parsed.status } : {}),
        ...(typeof parsed.actionId === 'string' ? { actionId: parsed.actionId } : {}),
        ...(typeof parsed.totalMatches === 'number' ? { totalMatches: parsed.totalMatches } : {}),
        ...(typeof parsed.returnedCount === 'number' ? { returnedCount: parsed.returnedCount } : {}),
        ...(Array.isArray(parsed.results)
          ? {
              matchedRefs: parsed.results
                .slice(0, 8)
                .map((r: unknown) => {
                  const item = (r && typeof r === 'object' ? r : {}) as Record<string, unknown>;
                  return {
                    type: item.type,
                    id: item.id,
                    title: item.title,
                    ...(typeof item.version === 'string' ? { version: item.version } : {}),
                  };
                }),
            }
          : {}),
      };
      return {
        ...step,
        result: JSON.stringify(compact),
      };
    } catch {
      return {
        ...step,
        result: JSON.stringify({
          ok: true,
          compactedFromEarlierStep: true,
          preview: step.result.slice(0, 400),
        }),
      };
    }
  });
}

function buildLimitExhaustedText(
  reason: AgentLimitReason | undefined,
  pendingCount: number,
  executedReadCount: number
): string {
  if (pendingCount > 0) {
    return 'I prepared the proposed action(s) below for your review before reaching the turn limit. Approve or reject them above, or continue from where I left off.';
  }
  const progressNote =
    executedReadCount > 0
      ? `Completed ${executedReadCount} workspace inspection step(s) before pausing.`
      : '';
  switch (reason) {
    case 'token_budget':
      return `${progressNote ? `${progressNote} ` : ''}Paused because the turn token budget was reached. You can click Continue to resume without repeating completed work, or narrow your query.`;
    case 'max_tool_calls':
      return `${progressNote ? `${progressNote} ` : ''}Paused after reaching the tool-call limit for this turn. You can click Continue to proceed from the saved checkpoint.`;
    case 'max_affected_resources':
      return `${progressNote ? `${progressNote} ` : ''}Paused because this request reached the per-turn affected-resource limit. Break large edits into smaller batches.`;
    case 'timeout':
      return `${progressNote ? `${progressNote} ` : ''}Paused at the execution time limit before starting another step. You can click Continue to resume safely from where it stopped.`;
    case 'max_steps':
    default:
      return `${progressNote ? `${progressNote} ` : ''}Paused after reaching the step limit for this turn. You can click Continue to finish the remaining work.`;
  }
}

function friendlyPhaseForTool(toolName: string): {
  phase: AgentActivityItem['phase'];
  label: string;
} {
  switch (toolName) {
    case 'get_workspace_overview':
      return { phase: 'inspecting', label: 'Inspecting workspace overview' };
    case 'get_subject_structure':
      return { phase: 'inspecting', label: 'Inspecting subject structure' };
    case 'list_folders':
      return { phase: 'inspecting', label: 'Inspecting folders' };
    case 'search_resources':
      return { phase: 'searching', label: 'Searching your resources' };
    case 'get_resource':
      return { phase: 'inspecting', label: 'Reading resource' };
    case 'get_resource_relationships':
      return { phase: 'inspecting', label: 'Checking resource links' };
    case 'get_app_capabilities':
      return { phase: 'inspecting', label: 'Checking available capabilities' };
    case 'create_note':
      return { phase: 'preparing', label: 'Preparing new note' };
    case 'append_to_note':
      return { phase: 'preparing', label: 'Preparing note addition' };
    case 'update_note':
      return { phase: 'preparing', label: 'Preparing note update' };
    case 'create_folder':
      return { phase: 'preparing', label: 'Preparing new folder' };
    case 'move_resource':
      return { phase: 'preparing', label: 'Preparing move' };
    case 'rename_resource':
      return { phase: 'preparing', label: 'Preparing rename' };
    case 'organize_resources':
      return { phase: 'preparing', label: 'Preparing organization plan' };
    case 'list_subjects':
      return { phase: 'inspecting', label: 'Listing subjects' };
    case 'inspect_specification':
      return { phase: 'inspecting', label: 'Inspecting specification' };
    case 'compare_spec_coverage':
      return { phase: 'inspecting', label: 'Checking specification coverage' };
    case 'update_topic_progress':
      return { phase: 'preparing', label: 'Preparing topic progress update' };
    case 'add_spec_topic':
      return { phase: 'preparing', label: 'Preparing new specification topic' };
    case 'update_spec_topic':
      return { phase: 'preparing', label: 'Preparing specification update' };
    case 'list_flashcards':
      return { phase: 'inspecting', label: 'Inspecting flashcards' };
    case 'analyze_flashcards':
      return { phase: 'inspecting', label: 'Analyzing flashcard progress' };
    case 'create_flashcards':
      return { phase: 'preparing', label: 'Preparing new flashcards' };
    case 'update_flashcard':
      return { phase: 'preparing', label: 'Preparing flashcard edit' };
    case 'move_flashcards':
      return { phase: 'preparing', label: 'Preparing flashcard move' };
    case 'merge_duplicate_flashcards':
      return { phase: 'preparing', label: 'Preparing flashcard merge' };
    case 'delete_flashcards':
      return { phase: 'preparing', label: 'Preparing flashcard deletion' };
    case 'list_mcq_decks':
      return { phase: 'inspecting', label: 'Listing MCQ decks' };
    case 'inspect_mcq_deck':
      return { phase: 'inspecting', label: 'Inspecting MCQ deck' };
    case 'search_mcq_questions':
      return { phase: 'searching', label: 'Searching MCQ questions' };
    case 'create_mcq_deck':
      return { phase: 'preparing', label: 'Preparing new MCQ deck' };
    case 'append_mcq_questions':
      return { phase: 'preparing', label: 'Preparing new MCQ questions' };
    case 'update_mcq_question':
      return { phase: 'preparing', label: 'Preparing MCQ question edit' };
    case 'reorder_mcq_questions':
      return { phase: 'preparing', label: 'Preparing MCQ reorder' };
    case 'merge_mcq_decks':
      return { phase: 'preparing', label: 'Preparing MCQ deck merge' };
    case 'delete_mcq_questions':
      return { phase: 'preparing', label: 'Preparing MCQ question deletion' };
    case 'delete_mcq_deck':
      return { phase: 'preparing', label: 'Preparing MCQ deck deletion' };
    case 'list_tasks':
      return { phase: 'inspecting', label: 'Inspecting planner tasks' };
    case 'create_task':
      return { phase: 'preparing', label: 'Preparing new task' };
    case 'update_task':
      return { phase: 'preparing', label: 'Preparing task update' };
    case 'delete_task':
      return { phase: 'preparing', label: 'Preparing task deletion' };
    case 'list_calendar_blocks':
      return { phase: 'inspecting', label: 'Inspecting calendar schedule' };
    case 'create_calendar_block':
      return { phase: 'preparing', label: 'Preparing calendar session' };
    case 'update_calendar_block':
      return { phase: 'preparing', label: 'Preparing calendar update' };
    case 'delete_calendar_block':
      return { phase: 'preparing', label: 'Preparing calendar deletion' };
    case 'propose_revision_schedule':
      return { phase: 'inspecting', label: 'Building conflict-free revision schedule' };
    case 'analyze_weak_areas':
      return { phase: 'inspecting', label: 'Analyzing weak areas' };
    default:
      return { phase: 'inspecting', label: 'Working on request' };
  }
}

function estimateAffectedResourceCount(
  toolName: string,
  validatedArgs: Record<string, unknown>
): number {
  if (toolName === 'organize_resources' && Array.isArray(validatedArgs.steps)) {
    return Math.max(1, validatedArgs.steps.length);
  }
  if (
    (toolName === 'create_flashcards' || toolName === 'append_mcq_questions') &&
    Array.isArray(validatedArgs.cards || validatedArgs.questions)
  ) {
    const arr = (validatedArgs.cards || validatedArgs.questions) as unknown[];
    return Math.max(1, arr.length);
  }
  if (
    (toolName === 'move_flashcards' ||
      toolName === 'delete_flashcards' ||
      toolName === 'delete_mcq_questions') &&
    Array.isArray(validatedArgs.cardIds || validatedArgs.questionIds)
  ) {
    const arr = (validatedArgs.cardIds || validatedArgs.questionIds) as unknown[];
    return Math.max(1, arr.length);
  }
  if (toolName === 'create_mcq_deck' && Array.isArray(validatedArgs.questions)) {
    return Math.max(1, validatedArgs.questions.length);
  }
  return 1;
}

export interface CreateAgentGatewayOptions {
  workspaceAccess: AgentWorkspaceAccess;
  permissionPolicy?: Partial<AgentPermissionPolicy>;
  limits?: AgentExecutionLimits;
  registerDefaults?: boolean;
}

export class StudyWebAgentGateway {
  readonly registry: AgentToolRegistry;
  readonly permissions: AgentPermissionManager;
  readonly journal: AgentActionJournal;
  private workspaceAccess: AgentWorkspaceAccess;
  private limits: Required<AgentExecutionLimits>;

  constructor(opts: CreateAgentGatewayOptions) {
    this.workspaceAccess = opts.workspaceAccess;
    this.registry = new AgentToolRegistry();
    this.permissions = new AgentPermissionManager(opts.permissionPolicy);
    this.journal = new AgentActionJournal(opts.workspaceAccess.uid);
    this.limits = {
      maxSteps: Math.max(1, Math.min(20, opts.limits?.maxSteps ?? DEFAULT_AGENT_MAX_STEPS)),
      maxToolCalls: Math.max(1, Math.min(60, opts.limits?.maxToolCalls ?? DEFAULT_MAX_TOOL_CALLS_PER_TURN)),
      maxAffectedResources: Math.max(
        1,
        Math.min(50, opts.limits?.maxAffectedResources ?? DEFAULT_MAX_AFFECTED_RESOURCES)
      ),
      maxExecutionTimeMs: Math.max(
        10,
        Math.min(300_000, opts.limits?.maxExecutionTimeMs ?? DEFAULT_MAX_EXECUTION_TIME_MS)
      ),
      maxTotalTokens: Math.max(
        1,
        Math.min(500_000, opts.limits?.maxTotalTokens ?? DEFAULT_MAX_TOTAL_TOKENS)
      ),
    };
    if (opts.registerDefaults !== false) {
      registerDefaultStudyWebTools(this.registry);
    }
  }

  getExecutionLimits(): Required<AgentExecutionLimits> {
    return { ...this.limits };
  }

  updateExecutionLimits(next: AgentExecutionLimits): void {
    this.limits = {
      maxSteps:
        next.maxSteps !== undefined
          ? Math.max(1, Math.min(20, next.maxSteps))
          : this.limits.maxSteps,
      maxToolCalls:
        next.maxToolCalls !== undefined
          ? Math.max(1, Math.min(60, next.maxToolCalls))
          : this.limits.maxToolCalls,
      maxAffectedResources:
        next.maxAffectedResources !== undefined
          ? Math.max(1, Math.min(50, next.maxAffectedResources))
          : this.limits.maxAffectedResources,
      maxExecutionTimeMs:
        next.maxExecutionTimeMs !== undefined
          ? Math.max(10, Math.min(300_000, next.maxExecutionTimeMs))
          : this.limits.maxExecutionTimeMs,
      maxTotalTokens:
        next.maxTotalTokens !== undefined
          ? Math.max(1, Math.min(500_000, next.maxTotalTokens))
          : this.limits.maxTotalTokens,
    };
  }

  updateWorkspaceAccess(next: AgentWorkspaceAccess): void {
    this.workspaceAccess = next;
  }

  getToolDeclarations(filter?: {
    categories?: readonly AgentToolCategory[];
    includeWrites?: boolean;
    names?: readonly string[];
  }): AgentToolDeclaration[] {
    return this.registry.getDeclarations(filter);
  }

  /**
   * Process a single untrusted Gemini function call through the unified gateway:
   * validate → permission check → execute (read) OR build pending preview (write).
   */
  async processToolCall(
    call: AgentFunctionCall,
    opts?: { conversationId?: string; remainingAffectedBudget?: number; signal?: AbortSignal }
  ): Promise<{
    resultForModel: Record<string, unknown>;
    activity: AgentActivityItem;
    pendingAction?: AgentPendingAction;
    wasRead: boolean;
    affectedCount?: number;
    aborted?: boolean;
  }> {
    if (opts?.signal?.aborted) {
      return {
        wasRead: false,
        aborted: true,
        activity: {
          id: makeActionId('actv'),
          phase: 'failed',
          label: 'Stopped before running action',
          timestamp: Date.now(),
        },
        resultForModel: {
          ok: false,
          code: 'aborted',
          error: 'Operation stopped before starting.',
        },
      };
    }
    const now = Date.now();
    const friendly = friendlyPhaseForTool(call.name);

    if (isForbiddenAgentToolName(call.name)) {
      this.journal.record({
        toolName: call.name,
        permissionTier: 'high_impact',
        status: 'blocked',
        summary: `Blocked forbidden tool call "${call.name}"`,
        affectedResources: [],
        error: 'Tool is prohibited by security policy.',
      });
      return {
        wasRead: false,
        activity: {
          id: makeActionId('actv'),
          phase: 'failed',
          label: 'Blocked restricted action',
          timestamp: now,
        },
        resultForModel: {
          ok: false,
          error: 'This operation is blocked by StudyWeb security policy.',
        },
      };
    }

    const tool = this.registry.get(call.name);
    if (!tool) {
      return {
        wasRead: false,
        activity: {
          id: makeActionId('actv'),
          phase: 'failed',
          label: 'Unavailable action requested',
          timestamp: now,
        },
        resultForModel: {
          ok: false,
          error: `Tool "${call.name}" is not available. Call get_app_capabilities to see supported tools.`,
        },
      };
    }

    // Independent validation against live decrypted workspace state
    const validation = tool.validate(call.arguments, this.workspaceAccess);
    if (!validation.ok) {
      return {
        wasRead: tool.permissionTier === 'read',
        activity: {
          id: makeActionId('actv'),
          phase: 'failed',
          label: friendly.label,
          detail: validation.error,
          timestamp: now,
        },
        resultForModel: {
          ok: false,
          code: validation.code || 'invalid_arguments',
          error: validation.error,
        },
      };
    }

    const effectiveTier = tool.classifyPermission
      ? tool.classifyPermission(validation.args, this.workspaceAccess)
      : tool.permissionTier;

    // Read operations execute immediately
    if (effectiveTier === 'read') {
      try {
        const res = await tool.execute(
          validation.args,
          this.workspaceAccess,
          opts?.signal ? { signal: opts.signal } : undefined
        );
        const wasAborted = res.errorCode === 'aborted' || opts?.signal?.aborted;
        return {
          wasRead: true,
          ...(wasAborted ? { aborted: true } : {}),
          activity: {
            id: makeActionId('actv'),
            phase: res.ok ? friendly.phase : 'failed',
            label: res.ok ? res.summary : friendly.label,
            ...(res.error ? { detail: res.error } : {}),
            timestamp: now,
          },
          resultForModel: res.ok
            ? { ok: true, ...(res.data || {}) }
            : { ok: false, code: res.errorCode || 'execution_error', error: res.error || res.summary },
        };
      } catch (err) {
        const isAbort =
          opts?.signal?.aborted ||
          (err instanceof Error && (err.name === 'AbortError' || /aborted/i.test(err.message)));
        const message = isAbort
          ? 'Operation stopped.'
          : err instanceof Error
            ? err.message
            : 'Unable to inspect workspace.';
        return {
          wasRead: true,
          ...(isAbort ? { aborted: true } : {}),
          activity: {
            id: makeActionId('actv'),
            phase: 'failed',
            label: isAbort ? 'Stopped' : friendly.label,
            detail: message,
            timestamp: now,
          },
          resultForModel: {
            ok: false,
            code: isAbort ? 'aborted' : 'execution_error',
            error: message,
          },
        };
      }
    }

    // Enforce maxAffectedResources budget before proposing or auto-executing write operations
    const estimatedAffected = estimateAffectedResourceCount(tool.name, validation.args);
    const remainingBudget = opts?.remainingAffectedBudget ?? this.limits.maxAffectedResources;
    if (estimatedAffected > remainingBudget) {
      const limitErr = `Action touches ${estimatedAffected} item(s), which exceeds the remaining per-turn resource limit (${remainingBudget}).`;
      return {
        wasRead: false,
        activity: {
          id: makeActionId('actv'),
          phase: 'failed',
          label: 'Resource limit reached',
          detail: limitErr,
          timestamp: now,
        },
        resultForModel: {
          ok: false,
          code: 'limit_reached',
          error: limitErr,
        },
      };
    }

    // Write operations require approval (unless future policy explicitly allows ordinary_write)
    const expectedVersion = tool.getExpectedVersion
      ? tool.getExpectedVersion(validation.args, this.workspaceAccess)
      : undefined;

    if (this.permissions.needsApproval(effectiveTier)) {
      let planSteps: AgentPlanStepStatusItem[] | undefined;
      if (tool.name === 'organize_resources') {
        planSteps = buildOrganizePreviewAndSteps(
          validation.args as unknown as OrganizeResourcesArgs,
          this.workspaceAccess
        ).planSteps;
      }

      const preview = tool.buildPreview
        ? tool.buildPreview(validation.args, this.workspaceAccess)
        : {
            title: friendly.label,
            summary: 'Review this proposed change before applying.',
            targetLabel: 'Workspace',
            resourceType: 'workspace' as const,
            changes: [],
          };

      const pendingAction = this.permissions.createPendingAction({
        toolName: tool.name,
        permissionTier: effectiveTier,
        validatedArgs: validation.args,
        expectedVersion,
        preview,
        ...(planSteps && planSteps.length > 0 ? { planSteps } : {}),
        conversationId: opts?.conversationId,
      });

      return {
        wasRead: false,
        affectedCount: estimatedAffected,
        pendingAction,
        activity: {
          id: makeActionId('actv'),
          phase: 'awaiting_approval',
          label: `Awaiting your approval: ${preview.title}`,
          timestamp: now,
        },
        resultForModel: {
          ok: true,
          status: 'awaiting_user_approval',
          actionId: pendingAction.actionId,
          permissionTier: pendingAction.permissionTier,
          previewTitle: preview.title,
          message:
            'Proposed action created and shown to the user for review. Do NOT claim the change is saved yet — briefly summarize what is ready and invite the user to approve or reject it.',
        },
      };
    }

    // Explicit auto-allowed ordinary_write path (OFF by default)
    const res = await this.executeToolWithJournal(
      tool,
      validation.args,
      expectedVersion,
      undefined,
      opts?.signal
    );
    return {
      wasRead: false,
      affectedCount: estimatedAffected,
      ...(res.errorCode === 'aborted' ? { aborted: true } : {}),
      activity: {
        id: makeActionId('actv'),
        phase: res.ok ? 'completed' : 'failed',
        label: res.summary,
        ...(res.error ? { detail: res.error } : {}),
        timestamp: now,
      },
      resultForModel: res.ok
        ? { ok: true, verification: res.verification, ...(res.data || {}) }
        : { ok: false, code: res.errorCode, error: res.error },
    };
  }

  private async executeToolWithJournal(
    tool: ReturnType<AgentToolRegistry['get']>,
    validatedArgs: Record<string, unknown>,
    expectedVersion: string | undefined,
    actionId: string | undefined,
    signal?: AbortSignal
  ): Promise<AgentToolExecutionResult> {
    if (!tool) {
      return {
        ok: false,
        errorCode: 'execution_error',
        error: 'Tool is no longer registered.',
        summary: 'Execution failed',
      };
    }
    if (signal?.aborted) {
      return {
        ok: false,
        errorCode: 'aborted',
        error: 'Operation stopped before execution.',
        summary: 'Stopped',
      };
    }
    try {
      const result = await tool.execute(validatedArgs, this.workspaceAccess, {
        expectedVersion,
        ...(signal ? { signal } : {}),
      });
      const vStatus = result.verification?.status;
      const journalStatus =
        result.errorCode === 'aborted'
          ? 'aborted'
          : result.partialStatus === 'partially_completed' || vStatus === 'partially_completed'
            ? 'partially_completed'
            : result.ok && vStatus === 'saved_unverified'
              ? 'saved_unverified'
              : result.ok
                ? 'executed'
                : result.errorCode === 'conflict' || vStatus === 'conflict'
                  ? 'conflict'
                  : 'failed';
      this.journal.record({
        actionId,
        toolName: tool.name,
        permissionTier: tool.permissionTier,
        status: journalStatus,
        summary: result.summary,
        affectedResources: result.affectedResources || [],
        previousSnapshot: result.previousSnapshot ?? null,
        verification: result.verification,
        error: result.error,
      });
      return result;
    } catch (err) {
      const isAbort =
        signal?.aborted ||
        (err instanceof Error && (err.name === 'AbortError' || /aborted/i.test(err.message)));
      const message = isAbort
        ? 'Operation stopped.'
        : err instanceof Error
          ? err.message
          : 'Unexpected execution failure.';
      this.journal.record({
        actionId,
        toolName: tool.name,
        permissionTier: tool.permissionTier,
        status: isAbort ? 'aborted' : 'failed',
        summary: isAbort ? `Stopped: ${tool.name}` : `Failed: ${tool.name}`,
        affectedResources: [],
        error: message,
      });
      return {
        ok: false,
        errorCode: isAbort ? 'aborted' : 'execution_error',
        error: message,
        summary: isAbort ? 'Stopped' : 'Execution failed',
      };
    }
  }

  /**
   * Execute an approved pending action strictly from an explicit user approval token.
   */
  async approveAndExecute(
    actionId: string,
    approvalToken: AgentApprovalToken
  ): Promise<{
    ok: boolean;
    action?: AgentPendingAction;
    result?: AgentToolExecutionResult;
    error?: string;
  }> {
    const check = this.permissions.verifyAndMarkApproved(actionId, approvalToken);
    if (!check.ok) {
      const existingAfterCheck = this.permissions.getPendingAction(actionId);
      return {
        ok: false,
        ...(existingAfterCheck ? { action: existingAfterCheck } : {}),
        error: check.error,
      };
    }

    const action = check.action;
    const tool = this.registry.get(action.toolName);
    if (!tool) {
      const failed = this.permissions.finalizeAction(actionId, {
        status: 'failed',
        error: 'The requested action is no longer available.',
      });
      return { ok: false, action: failed, error: failed?.error };
    }

    // Re-validate args against LIVE workspace right before execution while preserving approved block/section IDs
    const revalidated = tool.validate(action.validatedArgs, this.workspaceAccess, {
      preserveExistingIds: true,
    });
    if (!revalidated.ok) {
      const status = revalidated.code === 'conflict' ? 'conflict' : 'failed';
      const finalized = this.permissions.finalizeAction(actionId, {
        status,
        error: revalidated.error,
      });
      this.journal.record({
        actionId,
        toolName: tool.name,
        permissionTier: action.permissionTier,
        status,
        summary: `Skipped "${action.preview.title}": ${revalidated.error}`,
        affectedResources: action.preview.resourceId
          ? [
              {
                type:
                  action.preview.resourceType === 'workspace'
                    ? 'note'
                    : action.preview.resourceType,
                id: action.preview.resourceId,
                title: action.preview.targetLabel,
              },
            ]
          : [],
        error: revalidated.error,
      });
      return { ok: false, action: finalized, error: revalidated.error };
    }

    const result = await this.executeToolWithJournal(
      tool,
      revalidated.args,
      action.expectedVersion,
      actionId,
      approvalToken.signal
    );

    const vStatus = result.verification?.status;
    const finalStatus: AgentPendingAction['status'] =
      result.errorCode === 'aborted'
        ? 'aborted'
        : result.partialStatus === 'partially_completed' || vStatus === 'partially_completed'
          ? 'partially_completed'
          : result.ok && vStatus === 'saved_unverified'
            ? 'saved_unverified'
            : result.ok
              ? 'executed'
              : result.errorCode === 'conflict' || vStatus === 'conflict'
                ? 'conflict'
                : 'failed';

    const finalized = this.permissions.finalizeAction(actionId, {
      status: finalStatus,
      ...(result.ok ||
      result.partialStatus === 'partially_completed' ||
      finalStatus === 'saved_unverified'
        ? { executedAt: Date.now() }
        : {}),
      resultSummary: result.summary,
      ...(vStatus ? { verificationStatus: vStatus } : {}),
      verificationMessage: result.verification?.message,
      ...(result.planSteps ? { planSteps: result.planSteps } : {}),
      error: result.error,
    });

    return { ok: result.ok, action: finalized, result, ...(result.error ? { error: result.error } : {}) };
  }

  rejectPendingAction(actionId: string): AgentPendingAction | undefined {
    const rejected = this.permissions.rejectAction(actionId);
    if (!rejected) return undefined;
    this.journal.record({
      actionId: rejected.actionId,
      toolName: rejected.toolName,
      permissionTier: rejected.permissionTier,
      status: 'rejected',
      summary: `Rejected: ${rejected.preview.title}`,
      affectedResources: rejected.preview.resourceId
        ? [
            {
              type:
                rejected.preview.resourceType === 'workspace'
                  ? 'note'
                  : rejected.preview.resourceType,
              id: rejected.preview.resourceId,
              title: rejected.preview.targetLabel,
            },
          ]
        : [],
    });
    return rejected;
  }

  /**
   * Run a multi-step stateless Gemini agent loop with loop guard, configurable
   * step/tool/resource/time/token limits, duplicate-call protection, compact
   * replay, and immediate hard stop on any limit or budget exhaustion.
   */
  async runAgentTurn(params: {
    model: string;
    modelMeta?: AssistantModelDescriptor | null;
    thinkingLevel?: GeminiThinkingLevel | null;
    thinkingSource?: ThinkingSelectionSource;
    toolNames?: readonly string[];
    userPrompt: string;
    historyTranscript?: string;
    systemInstruction: string;
    conversationId?: string;
    callModelStep: AgentModelStepFn;
    maxSteps?: number;
    limits?: AgentExecutionLimits;
    includeWrites?: boolean;
    resumeCheckpoint?: AgentTurnCheckpoint;
    minStepHeadroomMs?: number;
    signal?: AbortSignal;
    onActivity?: (items: AgentActivityItem[]) => void;
    onPendingAction?: (action: AgentPendingAction) => void;
    getAttemptStats?: () => { endpointAttempts: number; retryAttempts: number; failedCalls?: number };
  }): Promise<AgentRunResult> {
    const effectiveLimits: Required<AgentExecutionLimits> = {
      maxSteps: Math.max(
        1,
        Math.min(20, params.limits?.maxSteps ?? params.maxSteps ?? this.limits.maxSteps)
      ),
      maxToolCalls: Math.max(
        1,
        Math.min(60, params.limits?.maxToolCalls ?? this.limits.maxToolCalls)
      ),
      maxAffectedResources: Math.max(
        1,
        Math.min(50, params.limits?.maxAffectedResources ?? this.limits.maxAffectedResources)
      ),
      maxExecutionTimeMs: Math.max(
        10,
        Math.min(300_000, params.limits?.maxExecutionTimeMs ?? this.limits.maxExecutionTimeMs)
      ),
      maxTotalTokens: Math.max(
        1,
        Math.min(500_000, params.limits?.maxTotalTokens ?? this.limits.maxTotalTokens)
      ),
    };

    const startedAt = Date.now();
    const tools = this.getToolDeclarations({
      includeWrites: params.includeWrites !== false,
      ...(params.toolNames && params.toolNames.length > 0 ? { names: params.toolNames } : {}),
    });

    const initialText = params.historyTranscript
      ? `${params.historyTranscript}\n\nUser: ${params.userPrompt}`
      : params.userPrompt;

    const cp = params.resumeCheckpoint;
    // Stateless replay buffer (`store: false` on every request)
    const conversationSteps: AgentModelStep[] = cp?.conversationSteps?.length
      ? [...cp.conversationSteps]
      : [{ type: 'user_input', content: [{ type: 'text', text: initialText }] }];

    const activities: AgentActivityItem[] = cp?.activities?.length ? [...cp.activities] : [];
    const pendingActions: AgentPendingAction[] = cp?.pendingActions?.length ? [...cp.pendingActions] : [];
    const executedSignatures = new Set<string>(cp?.executedSignatures || []);
    const readCache = new Map<string, Record<string, unknown>>(cp?.readCacheEntries || []);
    let totalCalls = 0;
    let totalAffected = cp?.totalAffected ?? 0;
    let executedReadCount = cp?.executedReadCount ?? 0;
    let toolErrorCount = cp?.toolErrorCount ?? 0;
    let stepCount = 0;
    let apiCallCount = 0;
    const baseStepOffset = cp?.stepCount ?? 0;
    const baseApiOffset = cp?.apiCallCount ?? 0;
    let failedCalls = 0;
    let finalText = '';
    let limitReason: AgentLimitReason | undefined;
    let currentThinkingLevel: GeminiThinkingLevel | null =
      cp?.thinkingLevelUsed !== undefined ? cp.thinkingLevelUsed : params.thinkingLevel ?? null;
    const thinkingSource: ThinkingSelectionSource = params.thinkingSource ?? 'omitted_unsupported';
    let thinkingEscalated = cp?.thinkingEscalated ?? false;
    let escalationReason: string | undefined = cp?.escalationReason;

    const usage = {
      inputTokens: cp?.usage.inputTokens ?? 0,
      outputTokens: cp?.usage.outputTokens ?? 0,
      totalTokens: cp?.usage.totalTokens ?? 0,
      thoughtTokens: cp?.usage.thoughtTokens ?? 0,
    };

    const minHeadroomMs =
      effectiveLimits.maxExecutionTimeMs >= 20_000
        ? Math.max(0, Math.min(params.minStepHeadroomMs ?? DEFAULT_MIN_STEP_HEADROOM_MS, 25_000))
        : 0;

    // Turn-level deadline AbortController combined with caller's external AbortSignal.
    const turnAbort = new AbortController();
    let deadlineExpired = false;
    let userAborted = Boolean(params.signal?.aborted);
    const onExternalAbort = () => {
      userAborted = true;
      turnAbort.abort();
    };
    if (params.signal) {
      if (params.signal.aborted) {
        userAborted = true;
        turnAbort.abort();
      } else {
        params.signal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }
    const deadlineTimer = globalThis.setTimeout(() => {
      deadlineExpired = true;
      turnAbort.abort();
    }, effectiveLimits.maxExecutionTimeMs);

    const readAttemptCounters = () => {
      const ext = params.getAttemptStats?.();
      const totalApiCalls = baseApiOffset + apiCallCount;
      const endpointAttempts = Math.max(totalApiCalls, ext?.endpointAttempts ?? totalApiCalls);
      const retryAttempts = Math.max(0, ext?.retryAttempts ?? 0);
      const totalFailed = Math.max(failedCalls, ext?.failedCalls ?? failedCalls);
      return { endpointAttempts, retryAttempts, failedCalls: totalFailed, totalApiCalls };
    };

    const buildCheckpointSnapshot = (): AgentTurnCheckpoint => ({
      conversationSteps: [...conversationSteps],
      executedSignatures: Array.from(executedSignatures),
      readCacheEntries: Array.from(readCache.entries()),
      activities: [...activities],
      pendingActions: [...pendingActions],
      totalCalls: (cp?.totalCalls ?? 0) + totalCalls,
      totalAffected,
      executedReadCount,
      toolErrorCount,
      stepCount: baseStepOffset + stepCount,
      apiCallCount: baseApiOffset + apiCallCount,
      usage: { ...usage },
      thinkingLevelUsed: currentThinkingLevel,
      thinkingEscalated,
      ...(escalationReason ? { escalationReason } : {}),
    });

    try {
      while (stepCount < effectiveLimits.maxSteps) {
        if (userAborted || params.signal?.aborted) {
          const stats = readAttemptCounters();
          throw new AgentTurnError({
            name: 'AbortError',
            message: 'Response stopped.',
            apiCallCount: stats.totalApiCalls,
            endpointAttempts: stats.endpointAttempts,
            retryAttempts: stats.retryAttempts,
            failedCalls: stats.failedCalls,
            partialUsage: { ...usage },
            activities: [...activities],
            pendingActions: [...pendingActions],
          });
        }

        const elapsedMs = Date.now() - startedAt;
        const remainingMs = effectiveLimits.maxExecutionTimeMs - elapsedMs;
        if (
          deadlineExpired ||
          remainingMs <= 0 ||
          (stepCount > 0 && minHeadroomMs > 0 && remainingMs < minHeadroomMs)
        ) {
          limitReason = 'timeout';
          break;
        }

        if (usage.totalTokens >= effectiveLimits.maxTotalTokens) {
          limitReason = 'token_budget';
          break;
        }

        stepCount += 1;
        apiCallCount += 1;
        const compactedInput = compactReplaySteps(conversationSteps);

        let response: AgentStepResponsePayload;
        try {
          response = await params.callModelStep({
            model: params.model,
            input: compactedInput,
            systemInstruction: params.systemInstruction,
            tools,
            ...(currentThinkingLevel ? { thinkingLevel: currentThinkingLevel } : {}),
            signal: turnAbort.signal,
          });
        } catch (stepErr) {
          if (userAborted || params.signal?.aborted) {
            const stats = readAttemptCounters();
            throw new AgentTurnError({
              name: 'AbortError',
              message: 'Response stopped.',
              causeError: stepErr,
              apiCallCount,
              endpointAttempts: stats.endpointAttempts,
              retryAttempts: stats.retryAttempts,
              failedCalls: stats.failedCalls,
              partialUsage: { ...usage },
              activities: [...activities],
              pendingActions: [...pendingActions],
            });
          }
          if (deadlineExpired || Date.now() - startedAt >= effectiveLimits.maxExecutionTimeMs) {
            limitReason = 'timeout';
            break;
          }
          failedCalls += 1;
          const stats = readAttemptCounters();
          const msg = stepErr instanceof Error ? stepErr.message : 'Unable to complete the agent step.';
          throw new AgentTurnError({
            name: stepErr instanceof Error ? stepErr.name : 'AgentTurnError',
            message: msg,
            causeError: stepErr,
            apiCallCount,
            endpointAttempts: stats.endpointAttempts,
            retryAttempts: stats.retryAttempts,
            failedCalls: stats.failedCalls,
            partialUsage: { ...usage },
            activities: [...activities],
            pendingActions: [...pendingActions],
          });
        }

        usage.inputTokens += response.usage.inputTokens;
        usage.outputTokens += response.usage.outputTokens;
        usage.totalTokens +=
          response.usage.totalTokens || response.usage.inputTokens + response.usage.outputTokens;
        if (typeof response.usage.thoughtTokens === 'number' && response.usage.thoughtTokens > 0) {
          usage.thoughtTokens += response.usage.thoughtTokens;
        }

        if (Array.isArray(response.steps) && response.steps.length > 0) {
          conversationSteps.push(...response.steps);
        }

        const calls = response.functionCalls || [];
        if (calls.length === 0) {
          finalText = response.outputText || '';
          const stats = readAttemptCounters();
          return {
            finalText,
            activities,
            pendingActions,
            executedReadCount,
            stepCount: baseStepOffset + stepCount,
            apiCallCount: stats.totalApiCalls,
            endpointAttempts: stats.endpointAttempts,
            retryAttempts: stats.retryAttempts,
            failedCalls: stats.failedCalls,
            thinkingLevelUsed: currentThinkingLevel,
            thinkingEscalated,
            ...(escalationReason ? { escalationReason } : {}),
            usage,
            hitLoopLimit: false,
          };
        }

        // Enforce token budget right after receiving model step before dispatching more tools/calls.
        if (usage.totalTokens >= effectiveLimits.maxTotalTokens) {
          limitReason = 'token_budget';
          break;
        }

        // Check if deadline expired while waiting for model response.
        if (deadlineExpired || Date.now() - startedAt >= effectiveLimits.maxExecutionTimeMs) {
          limitReason = 'timeout';
          break;
        }

        const resultSteps: AgentModelStep[] = [];
        let stopTurnNow = false;
        let hasMultiStepPlan = false;

        for (const call of calls) {
          if (userAborted || params.signal?.aborted) {
            const stats = readAttemptCounters();
            throw new AgentTurnError({
              name: 'AbortError',
              message: 'Response stopped.',
              apiCallCount,
              endpointAttempts: stats.endpointAttempts,
              retryAttempts: stats.retryAttempts,
              failedCalls: stats.failedCalls,
              partialUsage: { ...usage },
              activities: [...activities],
              pendingActions: [...pendingActions],
            });
          }

          if (deadlineExpired || Date.now() - startedAt >= effectiveLimits.maxExecutionTimeMs) {
            limitReason = 'timeout';
            stopTurnNow = true;
            break;
          }

          if (totalCalls >= effectiveLimits.maxToolCalls) {
            limitReason = 'max_tool_calls';
            stopTurnNow = true;
            break;
          }
          totalCalls += 1;

          const callSig = computeCanonicalArgsHash(call.name, call.arguments || {});
          if (executedSignatures.has(callSig)) {
            const cached = readCache.get(callSig);
            resultSteps.push({
              type: 'function_result',
              call_id: call.id,
              name: call.name,
              result: JSON.stringify(
                cached
                  ? {
                      ...cached,
                      cachedFromCurrentTurn: true,
                      note: 'Duplicate call avoided using cached result from earlier in this turn.',
                    }
                  : {
                      ok: false,
                      duplicate: true,
                      error:
                        'Identical tool call already ran in this turn. Reuse the previous result instead of repeating it.',
                    }
              ),
            });
          } else {
            executedSignatures.add(callSig);

            const outcome = await this.processToolCall(call, {
              conversationId: params.conversationId,
              remainingAffectedBudget: Math.max(0, effectiveLimits.maxAffectedResources - totalAffected),
              signal: turnAbort.signal,
            });
            activities.push(outcome.activity);
            params.onActivity?.([...activities]);

            // If user stopped or deadline expired during an async tool call, exit cleanly
            if (userAborted || params.signal?.aborted) {
              const stats = readAttemptCounters();
              throw new AgentTurnError({
                name: 'AbortError',
                message: 'Response stopped.',
                apiCallCount,
                endpointAttempts: stats.endpointAttempts,
                retryAttempts: stats.retryAttempts,
                failedCalls: stats.failedCalls,
                partialUsage: { ...usage },
                activities: [...activities],
                pendingActions: [...pendingActions],
              });
            }
            if (outcome.aborted && (deadlineExpired || Date.now() - startedAt >= effectiveLimits.maxExecutionTimeMs)) {
              limitReason = 'timeout';
              stopTurnNow = true;
              break;
            }

            if (outcome.wasRead) {
              executedReadCount += 1;
              if (outcome.resultForModel.ok) {
                readCache.set(callSig, outcome.resultForModel);
              }
            }
            if (outcome.resultForModel.ok === false) {
              toolErrorCount += 1;
            }
            if (call.name === 'organize_resources') {
              hasMultiStepPlan = true;
            }

            if (outcome.affectedCount) {
              totalAffected += outcome.affectedCount;
            } else if (outcome.resultForModel.code === 'limit_reached') {
              limitReason = 'max_affected_resources';
              stopTurnNow = true;
            }

            if (outcome.pendingAction) {
              pendingActions.push(outcome.pendingAction);
              params.onPendingAction?.(outcome.pendingAction);
            }

            resultSteps.push({
              type: 'function_result',
              call_id: call.id,
              name: call.name,
              result: JSON.stringify(outcome.resultForModel),
            });
          }

          // Exact-boundary hard stop: once the final allowed tool call, affected-resource
          // budget, or deadline is consumed, stop immediately so NO follow-up model call runs!
          if (totalCalls >= effectiveLimits.maxToolCalls) {
            limitReason = 'max_tool_calls';
            stopTurnNow = true;
            break;
          }
          if (totalAffected >= effectiveLimits.maxAffectedResources) {
            limitReason = 'max_affected_resources';
            stopTurnNow = true;
            break;
          }
          if (deadlineExpired || Date.now() - startedAt >= effectiveLimits.maxExecutionTimeMs) {
            limitReason = 'timeout';
            stopTurnNow = true;
            break;
          }
          if (stopTurnNow) break;
        }

        if (resultSteps.length > 0) {
          conversationSteps.push(...resultSteps);
        }

        // Immediately stop BOTH tool execution and further model calls when any limit/budget is hit!
        if (stopTurnNow || limitReason) {
          break;
        }

        // Mid-turn adaptive thinking escalation (zero extra API calls)
        if (!thinkingEscalated) {
          const escalation = evaluateAdaptiveThinkingEscalation({
            model: params.modelMeta ?? params.model,
            currentLevel: currentThinkingLevel,
            thinkingSource,
            stepCount,
            toolErrorCount,
            hasMultiStepPlan,
            readCount: executedReadCount,
          });
          if (escalation.shouldEscalate && escalation.nextLevel) {
            currentThinkingLevel = escalation.nextLevel;
            thinkingEscalated = true;
            escalationReason = escalation.reason;
          }
        }
      }
    } finally {
      globalThis.clearTimeout(deadlineTimer);
      if (params.signal) {
        params.signal.removeEventListener('abort', onExternalAbort);
      }
    }

    if (!limitReason && stepCount >= effectiveLimits.maxSteps) {
      limitReason = 'max_steps';
    }

    const stats = readAttemptCounters();
    const canResume =
      limitReason === 'timeout' ||
      limitReason === 'max_steps' ||
      limitReason === 'max_tool_calls' ||
      limitReason === 'token_budget';
    return {
      finalText: finalText || buildLimitExhaustedText(limitReason, pendingActions.length, executedReadCount),
      activities,
      pendingActions,
      executedReadCount,
      stepCount: baseStepOffset + stepCount,
      apiCallCount: stats.totalApiCalls,
      endpointAttempts: stats.endpointAttempts,
      retryAttempts: stats.retryAttempts,
      failedCalls: stats.failedCalls,
      thinkingLevelUsed: currentThinkingLevel,
      thinkingEscalated,
      ...(escalationReason ? { escalationReason } : {}),
      usage,
      hitLoopLimit: true,
      ...(limitReason ? { limitReason } : {}),
      canResume,
      checkpoint: buildCheckpointSnapshot(),
    };
  }
}
