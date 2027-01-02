import React, { useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Calendar,
  Check,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  FolderOpen,
  HelpCircle,
  Layers,
  ListChecks,
  Loader2,
  PencilLine,
  Search,
  ShieldAlert,
  Sparkles,
  Target,
  X,
  XCircle,
} from 'lucide-react';
import type { AgentActivityItem, AgentPendingAction } from '../../lib/agent/types';
import type {
  AssistantMessageModelSwitch,
  AssistantMessagePhaseRecord,
  ModelExecutionStrategy,
} from '../../lib/assistantStore';

function targetIcon(resourceType: AgentPendingAction['preview']['resourceType']) {
  if (
    resourceType === 'subject' ||
    resourceType === 'note_folder' ||
    resourceType === 'flashcard_folder' ||
    resourceType === 'mcq_folder'
  ) {
    return FolderOpen;
  }
  if (resourceType === 'spec_topic') return Target;
  if (resourceType === 'flashcard') return Layers;
  if (resourceType === 'mcq_question') return HelpCircle;
  if (resourceType === 'mcq_deck' || resourceType === 'flashcard_deck') return ListChecks;
  if (resourceType === 'task') return CheckSquare;
  if (resourceType === 'calendar_block' || resourceType === 'schedule_plan') return Calendar;
  if (resourceType === 'note') return BookOpen;
  return PencilLine;
}

function summarizeActivities(items: AgentActivityItem[], active: boolean): string {
  if (items.length === 0) return active ? 'Working on your request…' : '';
  const last = items[items.length - 1];
  if (active) return `${last.label}…`;

  const counts = {
    inspected: 0,
    searched: 0,
    prepared: 0,
    failed: 0,
  };
  for (const item of items) {
    if (item.phase === 'searching') counts.searched += 1;
    else if (item.phase === 'preparing' || item.phase === 'awaiting_approval') counts.prepared += 1;
    else if (item.phase === 'failed') counts.failed += 1;
    else counts.inspected += 1;
  }

  const parts: string[] = [];
  if (counts.inspected > 0) {
    parts.push(`Checked ${counts.inspected} workspace ${counts.inspected === 1 ? 'item' : 'items'}`);
  }
  if (counts.searched > 0) {
    parts.push(`Searched ${counts.searched} ${counts.searched === 1 ? 'time' : 'times'}`);
  }
  if (counts.prepared > 0) {
    parts.push(`Prepared ${counts.prepared} ${counts.prepared === 1 ? 'change' : 'changes'}`);
  }
  if (counts.failed > 0) {
    parts.push(`${counts.failed} ${counts.failed === 1 ? 'step' : 'steps'} blocked or unavailable`);
  }
  return parts.join(' · ') || last.label;
}

function phaseIcon(phase: AgentActivityItem['phase']) {
  switch (phase) {
    case 'searching':
      return Search;
    case 'preparing':
    case 'awaiting_approval':
      return PencilLine;
    case 'completed':
      return CheckCircle2;
    case 'rejected':
    case 'failed':
      return AlertTriangle;
    default:
      return Sparkles;
  }
}

export function AgentActivityTrace({
  items,
  isActive = false,
}: {
  items: AgentActivityItem[];
  isActive?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  if (!items || items.length === 0) return null;

  const summary = summarizeActivities(items, isActive);

  return (
    <div className="rounded-lg border border-[color-mix(in_srgb,var(--line)_80%,transparent)] bg-[var(--card)]">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        className="flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-1.5 text-left text-[11.5px] text-[var(--mute)] transition-colors hover:text-[var(--ink)]"
      >
        <span className="flex min-w-0 items-center gap-2">
          {isActive ? (
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--e3)]" aria-hidden="true" />
          ) : (
            <Sparkles className="h-3.5 w-3.5 shrink-0 text-[var(--e3)]" aria-hidden="true" />
          )}
          <span className="truncate">{summary}</span>
        </span>
        {expanded ? (
          <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-70" aria-hidden="true" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 shrink-0 opacity-70" aria-hidden="true" />
        )}
      </button>

      {expanded && (
        <div className="space-y-1.5 border-t border-[color-mix(in_srgb,var(--line)_65%,transparent)] px-3 py-2">
          {items.map((item) => {
            const Icon = phaseIcon(item.phase);
            return (
              <div
                key={item.id}
                className="flex items-start gap-2 text-[11.5px] leading-snug text-[var(--mute)]"
              >
                <Icon
                  className={`mt-0.5 h-3 w-3 shrink-0 ${
                    item.phase === 'failed'
                      ? 'text-[#d97706]'
                      : item.phase === 'completed'
                        ? 'text-[var(--ok)]'
                        : 'text-[var(--e3)]'
                  }`}
                  aria-hidden="true"
                />
                <div className="min-w-0">
                  <span className="text-[var(--ink)]">{item.label}</span>
                  {item.detail && (
                    <span className="block text-[11px] text-[var(--mute)]">{item.detail}</span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function stepStatusDisplay(status: NonNullable<AgentPendingAction['planSteps']>[number]['status']) {
  switch (status) {
    case 'executed':
      return { text: 'Applied', cls: 'text-[var(--ok)]', Icon: CheckCircle2 };
    case 'conflict':
      return { text: 'Conflict', cls: 'text-[#d97706]', Icon: AlertTriangle };
    case 'failed':
      return { text: 'Failed', cls: 'text-[#d97706]', Icon: XCircle };
    case 'skipped':
      return { text: 'Skipped', cls: 'text-[var(--mute)]', Icon: X };
    default:
      return { text: 'Pending', cls: 'text-[var(--mute)]', Icon: ChevronRight };
  }
}

export function AgentActionCard({
  action,
  busy = false,
  onApprove,
  onReject,
}: {
  action: AgentPendingAction;
  busy?: boolean;
  onApprove: () => void;
  onReject: () => void;
}) {
  const [showDiff, setShowDiff] = useState(action.status === 'pending');
  const Icon = targetIcon(action.preview.resourceType);
  const isHighImpact = action.permissionTier === 'high_impact' || action.preview.destructive;
  const isExecuting = action.status === 'executing' || busy;
  const isWarningState =
    action.status === 'conflict' ||
    action.status === 'failed' ||
    action.status === 'partially_completed' ||
    action.status === 'saved_unverified';

  const borderStyle = isHighImpact && action.status === 'pending'
    ? 'border-[color-mix(in_srgb,#d97706_45%,var(--line))]'
    : action.status === 'executed'
      ? 'border-[color-mix(in_srgb,var(--ok)_40%,var(--line))]'
      : isWarningState
        ? 'border-[color-mix(in_srgb,#d97706_42%,var(--line))]'
        : 'border-[var(--line)]';

  const statusText =
    action.status === 'executed'
      ? 'Saved & verified'
      : action.status === 'saved_unverified'
        ? 'Saved · verification unavailable'
        : action.status === 'partially_completed'
          ? 'Partially applied'
          : action.status === 'aborted'
            ? 'Stopped'
            : action.status === 'expired'
              ? 'Preview expired'
              : action.status === 'rejected'
                ? 'Cancelled'
                : action.status === 'conflict'
                  ? 'Workspace changed — nothing overwritten'
                  : action.status === 'failed'
                    ? 'Could not apply'
                    : isExecuting
                      ? 'Applying…'
                      : isHighImpact
                        ? 'High impact · Confirm change'
                        : 'Approval required';

  return (
    <div className={`overflow-hidden rounded-xl border bg-[var(--card)] ${borderStyle}`}>
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-[color-mix(in_srgb,var(--line)_65%,transparent)] px-3.5 py-2.5">
        <div className="flex min-w-0 flex-1 items-start gap-2.5">
          <span
            className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${
              (isHighImpact && action.status === 'pending') || isWarningState
                ? 'bg-[color-mix(in_srgb,#d97706_12%,var(--bg))] text-[#d97706]'
                : action.status === 'executed'
                  ? 'bg-[color-mix(in_srgb,var(--ok)_12%,var(--bg))] text-[var(--ok)]'
                  : action.status === 'expired' || action.status === 'rejected'
                    ? 'bg-[var(--bg)] text-[var(--mute)]'
                    : 'bg-[color-mix(in_srgb,var(--e3)_12%,var(--bg))] text-[var(--e3)]'
            }`}
          >
            {action.status === 'executed' ? (
              <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
            ) : isWarningState ? (
              <AlertTriangle className="h-4 w-4" aria-hidden="true" />
            ) : isHighImpact && action.status === 'pending' ? (
              <ShieldAlert className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Icon className="h-4 w-4" aria-hidden="true" />
            )}
          </span>
          <div className="min-w-0">
            <div className="text-[13px] font-semibold leading-snug text-[var(--ink)]">
              {action.preview.title}
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11.5px] text-[var(--mute)]">
              <span className="truncate">{action.preview.targetLabel}</span>
              <span aria-hidden="true">·</span>
              <span
                className={
                  (isHighImpact && action.status === 'pending') || isWarningState
                    ? 'font-medium text-[#d97706]'
                    : action.status === 'executed'
                      ? 'font-medium text-[var(--ok)]'
                      : ''
                }
              >
                {statusText}
              </span>
            </div>
          </div>
        </div>

        {action.preview.changes.length > 0 && (
          <button
            type="button"
            onClick={() => setShowDiff((v) => !v)}
            className="cursor-pointer whitespace-nowrap rounded-md px-2 py-1 text-[11px] font-medium text-[var(--mute)] hover:bg-[var(--bg)] hover:text-[var(--ink)]"
          >
            {showDiff ? 'Hide preview' : 'Preview'}
          </button>
        )}
      </div>

      {/* Body */}
      <div className="space-y-2.5 px-3.5 py-2.5 text-[12.5px]">
        {action.preview.summary && (
          <p className="leading-relaxed text-[var(--ink)]">{action.preview.summary}</p>
        )}

        {action.preview.warnings && action.preview.warnings.length > 0 && action.status === 'pending' && (
          <div className="space-y-1 border-t border-[color-mix(in_srgb,#d97706_32%,var(--line))] pt-2 text-[11.5px] text-[var(--ink)]">
            {action.preview.warnings.map((w, idx) => (
              <div key={idx} className="flex items-start gap-1.5">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#d97706]" aria-hidden="true" />
                <span>{w}</span>
              </div>
            ))}
          </div>
        )}

        {action.planSteps && action.planSteps.length > 0 && (
          <div className="divide-y divide-[color-mix(in_srgb,var(--line)_60%,transparent)] border-t border-[color-mix(in_srgb,var(--line)_72%,transparent)] pt-1">
            {action.planSteps.map((step) => {
              const stepMeta = stepStatusDisplay(step.status);
              const StepIcon = stepMeta.Icon;
              return (
                <div
                  key={step.stepIndex}
                  className="flex items-start justify-between gap-3 py-1.5 text-[11.5px]"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline gap-2 text-[var(--ink)]">
                      <span className="font-mono text-[11px] tabular-nums text-[var(--mute)]">
                        {String(step.stepIndex + 1).padStart(2, '0')}.
                      </span>
                      <span className="truncate font-medium">{step.label}</span>
                    </div>
                    {(step.error || step.summary) && (
                      <div className="mt-0.5 pl-6 text-[11px] text-[var(--mute)]">
                        {step.error || step.summary}
                      </div>
                    )}
                  </div>
                  <span className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap font-medium ${stepMeta.cls}`}>
                    <StepIcon className="h-3 w-3" aria-hidden="true" />
                    <span>{stepMeta.text}</span>
                  </span>
                </div>
              );
            })}
          </div>
        )}

        {showDiff && action.preview.changes.length > 0 && (
          <div className="space-y-2 rounded-lg border border-[color-mix(in_srgb,var(--line)_72%,transparent)] bg-[var(--bg)] p-2.5">
            {action.preview.changes.map((change, idx) => (
              <div key={idx} className="space-y-1">
                <div className="text-[11px] font-semibold tracking-wide text-[var(--mute)]">
                  {change.label}
                </div>
                {typeof change.before === 'string' && change.before.length > 0 && (
                  <div className="max-h-28 overflow-y-auto whitespace-pre-wrap break-words rounded border border-[color-mix(in_srgb,var(--line)_70%,transparent)] bg-[var(--card)] px-2.5 py-1.5 text-[11.5px] leading-relaxed text-[var(--mute)] line-through decoration-[color-mix(in_srgb,var(--mute)_55%,transparent)]">
                    {change.before}
                  </div>
                )}
                <div className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words rounded border border-[color-mix(in_srgb,var(--e3)_30%,var(--line))] bg-[var(--card)] px-2.5 py-1.5 text-[12px] leading-relaxed text-[var(--ink)]">
                  {change.after}
                </div>
              </div>
            ))}
          </div>
        )}

        {action.status === 'executed' && action.verificationMessage && (
          <div className="flex items-start gap-1.5 text-[11.5px] text-[var(--ok)]">
            <Check className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{action.verificationMessage}</span>
          </div>
        )}

        {action.status === 'partially_completed' && (
          <div className="flex items-start gap-1.5 text-[11.5px] text-[#d97706]">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>
              {action.error || action.resultSummary || 'Some steps completed while later steps stopped.'}
            </span>
          </div>
        )}

        {action.status === 'expired' && (
          <div className="flex items-start gap-1.5 text-[11.5px] text-[var(--mute)]">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>
              {action.error ||
                'This preview expired after reload or inactivity. Ask StudyWeb AI to prepare a fresh preview.'}
            </span>
          </div>
        )}

        {(action.status === 'conflict' || action.status === 'failed') && action.error && (
          <div className="flex items-start gap-1.5 text-[11.5px] text-[#d97706]">
            <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{action.error}</span>
          </div>
        )}

        {action.status === 'pending' && (
          <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onReject}
              disabled={isExecuting}
              className="sd-btn gap-1.5 whitespace-nowrap rounded-lg px-3 py-1.5 text-[12px] font-medium disabled:opacity-50"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Reject</span>
            </button>
            <button
              type="button"
              onClick={onApprove}
              disabled={isExecuting}
              className={`sd-btn gap-1.5 whitespace-nowrap rounded-lg px-3 py-1.5 text-[12px] font-semibold disabled:opacity-50 ${
                isHighImpact
                  ? 'border border-[#d97706] bg-[#d97706] text-white hover:opacity-95'
                  : 'sd-btn-pri'
              }`}
            >
              {isExecuting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Check className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>{isHighImpact ? 'Confirm & apply' : 'Approve & apply'}</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function formatPhaseLabel(type: AssistantMessagePhaseRecord['phaseType']): string {
  switch (type) {
    case 'retrieval':
      return 'Retrieval';
    case 'analysis':
      return 'Analysis';
    case 'generation':
      return 'Generation';
    case 'qa_verification':
      return 'QA verification';
    case 'execution':
      return 'Execution';
    default:
      return type;
  }
}

function formatStrategyLabel(strategy?: ModelExecutionStrategy): string {
  if (strategy === 'single_model') return 'Single model';
  if (strategy === 'quality_first') return 'Quality-first multi-model';
  return 'Adaptive multi-model';
}

export function AssistantPhaseTrace({
  phases,
  modelSwitches,
  strategy,
}: {
  phases?: AssistantMessagePhaseRecord[];
  modelSwitches?: AssistantMessageModelSwitch[];
  strategy?: ModelExecutionStrategy;
}) {
  const [expanded, setExpanded] = useState(false);
  if (!phases || phases.length === 0) return null;

  const switchCount = modelSwitches?.length ?? 0;
  const completedCount = phases.filter((p) => p.status === 'completed').length;
  const hasWarning = phases.some(
    (p) => p.status === 'failed' || p.status === 'aborted' || Boolean(p.fallbackNotice)
  );
  const summaryParts = [
    formatStrategyLabel(strategy),
    `${completedCount}/${phases.length} ${phases.length === 1 ? 'stage' : 'stages'}`,
  ];
  if (switchCount > 0) {
    summaryParts.push(`${switchCount} model ${switchCount === 1 ? 'switch' : 'switches'}`);
  }

  return (
    <div className="rounded-lg border border-[color-mix(in_srgb,var(--line)_78%,transparent)] bg-[var(--card)]">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        className="flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-1.5 text-left text-[11px] text-[var(--mute)] transition-colors hover:text-[var(--ink)]"
      >
        <span className="flex min-w-0 items-center gap-2">
          {hasWarning ? (
            <AlertTriangle className="h-3 w-3 shrink-0 text-[#d97706]" aria-hidden="true" />
          ) : (
            <Layers className="h-3 w-3 shrink-0 text-[var(--e3)]" aria-hidden="true" />
          )}
          <span className="truncate">{summaryParts.join(' · ')}</span>
        </span>
        {expanded ? (
          <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-70" aria-hidden="true" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 shrink-0 opacity-70" aria-hidden="true" />
        )}
      </button>

      {expanded && (
        <div className="space-y-1.5 border-t border-[color-mix(in_srgb,var(--line)_65%,transparent)] px-3 py-2 text-[11px]">
          {phases.map((p) => {
            const statusCls =
              p.status === 'completed'
                ? 'text-[var(--ok)]'
                : p.status === 'skipped'
                  ? 'text-[var(--mute)]'
                  : 'text-[#d97706]';
            const statusText =
              p.status === 'completed'
                ? 'Done'
                : p.status === 'skipped'
                  ? 'Skipped'
                  : p.status === 'aborted'
                    ? 'Stopped'
                    : 'Failed';
            return (
              <div
                key={p.phaseId}
                className="flex items-start justify-between gap-2 border-b border-[color-mix(in_srgb,var(--line)_45%,transparent)] pb-1.5 last:border-b-0 last:pb-0"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-x-1.5 text-[var(--ink)]">
                    <span className="font-medium">{formatPhaseLabel(p.phaseType)}</span>
                    <span className="text-[var(--mute)]">·</span>
                    <span className="font-mono text-[10.5px] text-[var(--mute)]">
                      {p.modelLabel || p.modelId}
                    </span>
                    {p.thinkingLevel && (
                      <span className="text-[10.5px] text-[var(--mute)]">
                        · {p.thinkingLevel}
                      </span>
                    )}
                  </div>
                  <div className="text-[10.5px] text-[var(--mute)]">{p.selectionReason}</div>
                  {p.fallbackNotice && (
                    <div className="text-[10.5px] text-[#d97706]">{p.fallbackNotice}</div>
                  )}
                  {p.verificationStatus && (
                    <div className="text-[10.5px] text-[var(--mute)]">
                      Verification: {p.verificationStatus}
                    </div>
                  )}
                </div>
                <div className="shrink-0 text-right tabular-nums">
                  <div className={`font-medium ${statusCls}`}>{statusText}</div>
                  {p.totalTokens > 0 && (
                    <div className="text-[10px] text-[var(--mute)]">
                      ~{p.totalTokens.toLocaleString()} tok
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
