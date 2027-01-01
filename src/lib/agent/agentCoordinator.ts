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
  };
}

export type AgentModelStepFn = (
  req: AgentStepRequestPayload
) => Promise<AgentStepResponsePayload>;

export interface AgentRunResult {
  finalText: string;
  activities: AgentActivityItem[];
  pendingActions: AgentPendingAction[];
  executedReadCount: number;
  stepCount: number;
  usage: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
  };
  hitLoopLimit: boolean;
  limitReason?: 'max_steps' | 'max_tool_calls' | 'max_affected_resources' | 'timeout';
}

export const DEFAULT_AGENT_MAX_STEPS = 8;
export const DEFAULT_MAX_TOOL_CALLS_PER_TURN = 16;
export const DEFAULT_MAX_AFFECTED_RESOURCES = 10;
export const DEFAULT_MAX_EXECUTION_TIME_MS = 90_000;

export const DEFAULT_AGENT_EXECUTION_LIMITS: Required<AgentExecutionLimits> = {
  maxSteps: DEFAULT_AGENT_MAX_STEPS,
  maxToolCalls: DEFAULT_MAX_TOOL_CALLS_PER_TURN,
  maxAffectedResources: DEFAULT_MAX_AFFECTED_RESOURCES,
  maxExecutionTimeMs: DEFAULT_MAX_EXECUTION_TIME_MS,
};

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
        500,
        Math.min(300_000, opts.limits?.maxExecutionTimeMs ?? DEFAULT_MAX_EXECUTION_TIME_MS)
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
          ? Math.max(500, Math.min(300_000, next.maxExecutionTimeMs))
          : this.limits.maxExecutionTimeMs,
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
    opts?: { conversationId?: string; remainingAffectedBudget?: number }
  ): Promise<{
    resultForModel: Record<string, unknown>;
    activity: AgentActivityItem;
    pendingAction?: AgentPendingAction;
    wasRead: boolean;
    affectedCount?: number;
  }> {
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
        const res = await tool.execute(validation.args, this.workspaceAccess);
        return {
          wasRead: true,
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
        const message = err instanceof Error ? err.message : 'Unable to inspect workspace.';
        return {
          wasRead: true,
          activity: {
            id: makeActionId('actv'),
            phase: 'failed',
            label: friendly.label,
            detail: message,
            timestamp: now,
          },
          resultForModel: { ok: false, error: message },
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
    const res = await this.executeToolWithJournal(tool, validation.args, expectedVersion, undefined);
    return {
      wasRead: false,
      affectedCount: estimatedAffected,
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
    actionId: string | undefined
  ): Promise<AgentToolExecutionResult> {
    if (!tool) {
      return {
        ok: false,
        errorCode: 'execution_error',
        error: 'Tool is no longer registered.',
        summary: 'Execution failed',
      };
    }
    try {
      const result = await tool.execute(validatedArgs, this.workspaceAccess, { expectedVersion });
      const journalStatus = result.ok
        ? 'executed'
        : result.partialStatus === 'partially_completed'
          ? 'partially_completed'
          : result.errorCode === 'conflict'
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
      const message = err instanceof Error ? err.message : 'Unexpected execution failure.';
      this.journal.record({
        actionId,
        toolName: tool.name,
        permissionTier: tool.permissionTier,
        status: 'failed',
        summary: `Failed: ${tool.name}`,
        affectedResources: [],
        error: message,
      });
      return {
        ok: false,
        errorCode: 'execution_error',
        error: message,
        summary: 'Execution failed',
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

    // Re-validate args against LIVE workspace right before execution (prevents stale target execution)
    const revalidated = tool.validate(action.validatedArgs, this.workspaceAccess);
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
      actionId
    );

    const finalStatus: AgentPendingAction['status'] = result.ok
      ? 'executed'
      : result.partialStatus === 'partially_completed'
        ? 'partially_completed'
        : result.errorCode === 'conflict'
          ? 'conflict'
          : 'failed';

    const finalized = this.permissions.finalizeAction(actionId, {
      status: finalStatus,
      ...(result.ok || result.partialStatus === 'partially_completed'
        ? { executedAt: Date.now() }
        : {}),
      resultSummary: result.summary,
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
   * step/tool/resource/timeout limits, and duplicate-call protection.
   */
  async runAgentTurn(params: {
    model: string;
    userPrompt: string;
    historyTranscript?: string;
    systemInstruction: string;
    conversationId?: string;
    callModelStep: AgentModelStepFn;
    maxSteps?: number;
    limits?: AgentExecutionLimits;
    includeWrites?: boolean;
    signal?: AbortSignal;
    onActivity?: (items: AgentActivityItem[]) => void;
    onPendingAction?: (action: AgentPendingAction) => void;
  }): Promise<AgentRunResult> {
    const effectiveLimits = {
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
        200,
        Math.min(300_000, params.limits?.maxExecutionTimeMs ?? this.limits.maxExecutionTimeMs)
      ),
    };

    const startedAt = Date.now();
    const tools = this.getToolDeclarations({ includeWrites: params.includeWrites !== false });

    const initialText = params.historyTranscript
      ? `${params.historyTranscript}\n\nUser: ${params.userPrompt}`
      : params.userPrompt;

    // Stateless replay buffer (`store: false` on every request)
    const conversationSteps: AgentModelStep[] = [
      { type: 'user_input', content: [{ type: 'text', text: initialText }] },
    ];

    const activities: AgentActivityItem[] = [];
    const pendingActions: AgentPendingAction[] = [];
    const executedSignatures = new Set<string>();
    let totalCalls = 0;
    let totalAffected = 0;
    let executedReadCount = 0;
    let stepCount = 0;
    let finalText = '';
    let limitReason: AgentRunResult['limitReason'];
    const usage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };

    while (stepCount < effectiveLimits.maxSteps) {
      if (params.signal?.aborted) {
        const err = new Error('Response stopped.');
        err.name = 'AbortError';
        throw err;
      }

      if (Date.now() - startedAt >= effectiveLimits.maxExecutionTimeMs) {
        limitReason = 'timeout';
        break;
      }

      stepCount += 1;
      const response = await params.callModelStep({
        model: params.model,
        input: conversationSteps,
        systemInstruction: params.systemInstruction,
        tools,
        signal: params.signal,
      });

      usage.inputTokens += response.usage.inputTokens;
      usage.outputTokens += response.usage.outputTokens;
      usage.totalTokens +=
        response.usage.totalTokens || response.usage.inputTokens + response.usage.outputTokens;

      if (Array.isArray(response.steps) && response.steps.length > 0) {
        conversationSteps.push(...response.steps);
      }

      const calls = response.functionCalls || [];
      if (calls.length === 0) {
        finalText = response.outputText || '';
        return {
          finalText,
          activities,
          pendingActions,
          executedReadCount,
          stepCount,
          usage,
          hitLoopLimit: Boolean(limitReason),
          ...(limitReason ? { limitReason } : {}),
        };
      }

      const resultSteps: AgentModelStep[] = [];
      for (const call of calls) {
        if (Date.now() - startedAt >= effectiveLimits.maxExecutionTimeMs) {
          limitReason = 'timeout';
          resultSteps.push({
            type: 'function_result',
            call_id: call.id,
            name: call.name,
            result: JSON.stringify({
              ok: false,
              error: 'Agent execution time limit reached for this turn. Summarize what is completed.',
            }),
          });
          continue;
        }

        totalCalls += 1;
        if (totalCalls > effectiveLimits.maxToolCalls) {
          limitReason = 'max_tool_calls';
          resultSteps.push({
            type: 'function_result',
            call_id: call.id,
            name: call.name,
            result: JSON.stringify({
              ok: false,
              error: 'Maximum tool calls reached for this turn. Summarize what you have so far.',
            }),
          });
          continue;
        }

        // Duplicate-call guard inside the same turn prevents wasted identical loops
        const callSig = computeCanonicalArgsHash(call.name, call.arguments || {});
        if (executedSignatures.has(callSig)) {
          resultSteps.push({
            type: 'function_result',
            call_id: call.id,
            name: call.name,
            result: JSON.stringify({
              ok: false,
              duplicate: true,
              error: 'Identical tool call already ran in this turn. Reuse the previous result instead of repeating it.',
            }),
          });
          continue;
        }
        executedSignatures.add(callSig);

        const outcome = await this.processToolCall(call, {
          conversationId: params.conversationId,
          remainingAffectedBudget: Math.max(0, effectiveLimits.maxAffectedResources - totalAffected),
        });
        activities.push(outcome.activity);
        params.onActivity?.([...activities]);

        if (outcome.wasRead) executedReadCount += 1;
        if (outcome.affectedCount) {
          totalAffected += outcome.affectedCount;
        } else if (outcome.resultForModel.code === 'limit_reached') {
          limitReason = 'max_affected_resources';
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

      conversationSteps.push(...resultSteps);
      if (limitReason === 'timeout') break;
    }

    if (!limitReason && stepCount >= effectiveLimits.maxSteps) {
      limitReason = 'max_steps';
    }

    return {
      finalText:
        finalText ||
        (pendingActions.length > 0
          ? 'I have prepared the requested action(s) below for your review and approval.'
          : limitReason === 'timeout'
            ? 'I stopped after reaching the turn time limit. Please try narrowing your request.'
            : 'I reached the step limit while inspecting your workspace. Please try narrowing your request.'),
      activities,
      pendingActions,
      executedReadCount,
      stepCount,
      usage,
      hitLoopLimit: true,
      ...(limitReason ? { limitReason } : {}),
    };
  }
}
