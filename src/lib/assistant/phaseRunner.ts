/**
 * Safe, cancellable execution runner for StudyWeb's phase-based multi-model plans.
 *
 * - Runs phases sequentially with a shared `AbortSignal`.
 * - Passes ONLY model-independent `SafePhaseCheckpoint` objects across model
 *   switches (never replays opaque thought signatures or continuation tokens).
 * - Preserves partial usage, durations, model switches, verification calls, and
 *   failed/aborted phase records even when stopped mid-turn.
 */

import type {
  AssistantMessageModelSwitch,
  AssistantMessagePhaseRecord,
} from '../assistantStore.ts';
import {
  buildSafePhaseCheckpoint,
  type OrchestrationPhase,
  type OrchestrationSourceRef,
  type PhasedExecutionPlan,
  type SafePhaseCheckpoint,
} from './modelOrchestrator.ts';

export interface PhaseExecutionOutput {
  summary: string;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  thoughtTokens?: number;
  verificationStatus?: string;
  artifactsSummary?: string[];
  toolResultsSummary?: string[];
  pendingApprovalCount?: number;
  skipRemaining?: boolean;
  /** Optional override for actual model used (e.g., if runtime fell back). */
  actualModelId?: string;
  actualModelLabel?: string;
  fallbackNotice?: string;
}

export interface PhasedRunResult {
  completed: boolean;
  aborted: boolean;
  failedPhaseId?: string;
  error?: string;
  phases: AssistantMessagePhaseRecord[];
  modelSwitches: AssistantMessageModelSwitch[];
  verificationCalls: number;
  usage: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    thoughtTokens: number;
  };
  finalCheckpoint?: SafePhaseCheckpoint;
  totalDurationMs: number;
}

export async function runPhasedOrchestration(params: {
  plan: PhasedExecutionPlan;
  originalRequest: string;
  sourceRefs?: OrchestrationSourceRef[];
  signal?: AbortSignal;
  shouldSkipPhase?: (phase: OrchestrationPhase, prevCheckpoint?: SafePhaseCheckpoint) => boolean;
  executePhase: (
    phase: OrchestrationPhase,
    checkpoint: SafePhaseCheckpoint | undefined,
    signal?: AbortSignal
  ) => Promise<PhaseExecutionOutput>;
  onPhaseUpdate?: (records: AssistantMessagePhaseRecord[]) => void;
}): Promise<PhasedRunResult> {
  const startedAll = Date.now();
  const records: AssistantMessagePhaseRecord[] = [];
  const modelSwitches: AssistantMessageModelSwitch[] = [];
  let checkpoint: SafePhaseCheckpoint | undefined;
  let verificationCalls = 0;
  let totalInput = 0;
  let totalOutput = 0;
  let totalTokens = 0;
  let totalThought = 0;
  let lastCompletedRecord: AssistantMessagePhaseRecord | undefined;

  for (const phase of params.plan.phases) {
    if (params.signal?.aborted) {
      records.push({
        phaseId: phase.id,
        phaseType: phase.type,
        objective: phase.objective,
        modelId: phase.modelId,
        modelLabel: phase.modelLabel,
        thinkingLevel: phase.thinkingLevel,
        status: 'aborted',
        durationMs: 0,
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        selectionReason: phase.selectionReason,
        ...(phase.fallbackNotice ? { fallbackNotice: phase.fallbackNotice } : {}),
      });
      params.onPhaseUpdate?.([...records]);
      return {
        completed: false,
        aborted: true,
        failedPhaseId: phase.id,
        error: 'Response stopped before starting next phase.',
        phases: records,
        modelSwitches,
        verificationCalls,
        usage: {
          inputTokens: totalInput,
          outputTokens: totalOutput,
          totalTokens,
          thoughtTokens: totalThought,
        },
        finalCheckpoint: checkpoint,
        totalDurationMs: Date.now() - startedAll,
      };
    }

    if (params.shouldSkipPhase?.(phase, checkpoint)) {
      records.push({
        phaseId: phase.id,
        phaseType: phase.type,
        objective: phase.objective,
        modelId: phase.modelId,
        modelLabel: phase.modelLabel,
        thinkingLevel: phase.thinkingLevel,
        status: 'skipped',
        durationMs: 0,
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        selectionReason: 'Skipped (unnecessary for this request)',
      });
      params.onPhaseUpdate?.([...records]);
      continue;
    }

    const phaseStart = Date.now();
    if (phase.type === 'qa_verification') {
      verificationCalls += 1;
    }

    try {
      const out = await params.executePhase(phase, checkpoint, params.signal);
      const durationMs = Date.now() - phaseStart;
      const usedModelId = out.actualModelId || phase.modelId;
      const usedModelLabel = out.actualModelLabel || phase.modelLabel;
      const phaseTotal = out.totalTokens || out.inputTokens + out.outputTokens;
      totalInput += out.inputTokens;
      totalOutput += out.outputTokens;
      totalTokens += phaseTotal;
      if (out.thoughtTokens) totalThought += out.thoughtTokens;

      const rec: AssistantMessagePhaseRecord = {
        phaseId: phase.id,
        phaseType: phase.type,
        objective: phase.objective,
        modelId: usedModelId,
        modelLabel: usedModelLabel,
        thinkingLevel: phase.thinkingLevel,
        status: 'completed',
        durationMs,
        inputTokens: out.inputTokens,
        outputTokens: out.outputTokens,
        totalTokens: phaseTotal,
        ...(out.thoughtTokens ? { thoughtTokens: out.thoughtTokens } : {}),
        selectionReason: phase.selectionReason,
        ...(out.fallbackNotice || phase.fallbackNotice
          ? { fallbackNotice: out.fallbackNotice || phase.fallbackNotice }
          : {}),
        ...(out.verificationStatus ? { verificationStatus: out.verificationStatus } : {}),
      };

      if (lastCompletedRecord && lastCompletedRecord.modelId !== usedModelId) {
        modelSwitches.push({
          fromPhaseId: lastCompletedRecord.phaseId,
          toPhaseId: phase.id,
          fromModelId: lastCompletedRecord.modelId,
          toModelId: usedModelId,
          reason: phase.selectionReason,
        });
      }

      lastCompletedRecord = rec;
      records.push(rec);
      params.onPhaseUpdate?.([...records]);

      checkpoint = buildSafePhaseCheckpoint({
        originalRequest: params.originalRequest,
        fromPhaseId: phase.id,
        fromPhaseType: phase.type,
        structuredSummary: out.summary,
        sourceRefs: params.sourceRefs,
        artifactsSummary: out.artifactsSummary,
        toolResultsSummary: out.toolResultsSummary,
        pendingApprovalCount: out.pendingApprovalCount,
      });

      if (out.skipRemaining) break;
    } catch (err) {
      const durationMs = Date.now() - phaseStart;
      const isAbort =
        params.signal?.aborted ||
        (err instanceof Error && (err.name === 'AbortError' || /aborted/i.test(err.message)));
      records.push({
        phaseId: phase.id,
        phaseType: phase.type,
        objective: phase.objective,
        modelId: phase.modelId,
        modelLabel: phase.modelLabel,
        thinkingLevel: phase.thinkingLevel,
        status: isAbort ? 'aborted' : 'failed',
        durationMs,
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        selectionReason: phase.selectionReason,
        ...(phase.fallbackNotice ? { fallbackNotice: phase.fallbackNotice } : {}),
      });
      params.onPhaseUpdate?.([...records]);
      return {
        completed: false,
        aborted: isAbort,
        failedPhaseId: phase.id,
        error: isAbort
          ? 'Response stopped.'
          : err instanceof Error
            ? err.message
            : 'Phase execution failed.',
        phases: records,
        modelSwitches,
        verificationCalls,
        usage: {
          inputTokens: totalInput,
          outputTokens: totalOutput,
          totalTokens,
          thoughtTokens: totalThought,
        },
        finalCheckpoint: checkpoint,
        totalDurationMs: Date.now() - startedAll,
      };
    }
  }

  return {
    completed: true,
    aborted: false,
    phases: records,
    modelSwitches,
    verificationCalls,
    usage: {
      inputTokens: totalInput,
      outputTokens: totalOutput,
      totalTokens,
      thoughtTokens: totalThought,
    },
    finalCheckpoint: checkpoint,
    totalDurationMs: Date.now() - startedAll,
  };
}
