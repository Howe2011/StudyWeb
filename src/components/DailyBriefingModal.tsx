import { useEffect, useMemo } from 'react';
import { Check, Sparkles, X } from 'lucide-react';
import { normalizePlannerGroups, resolveTaskGroupInfo } from '../lib/plannerGroups';
import { getUnifiedExamsForWorkspace } from '../lib/workspaceStore';
import { WorkspaceData } from '../types';

export interface DailyBriefingModalProps {
  open: boolean;
  todayIso: string;
  workspace: WorkspaceData;
  displayName?: string;
  onDismiss: () => void;
  onToggleTodo: (todoId: string) => void;
  onToggleBlockDone: (blockId: string) => void;
  onOpenPlanner: () => void;
  onOpenCalendar: () => void;
  onOpenFlashcards: () => void;
}

const TEST_EXAM_RE = /\b(exam|exams|test|tests|mock|mocks|quiz|quizzes|assessment|finals|paper\s*\d+)\b/i;

function getGreeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

function formatCleanDate(iso: string): string {
  return new Date(`${iso}T12:00:00`).toLocaleDateString('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  });
}

function formatShortDate(iso: string): string {
  return new Date(`${iso}T12:00:00`).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
  });
}

export function DailyBriefingModal({
  open,
  todayIso,
  workspace,
  displayName,
  onDismiss,
  onToggleTodo,
  onOpenPlanner,
}: DailyBriefingModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onDismiss();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onDismiss]);

  const subjById = useMemo(
    () => new Map(workspace.subjects.map((s) => [s.id, s])),
    [workspace.subjects]
  );

  const plannerGroups = useMemo(
    () => normalizePlannerGroups(workspace.plannerGroups),
    [workspace.plannerGroups]
  );

  const todayExams = useMemo(() => {
    return getUnifiedExamsForWorkspace(workspace.subjects, workspace.calendarBlocks).filter(
      (ex) => ex.date === todayIso
    );
  }, [workspace.subjects, workspace.calendarBlocks, todayIso]);

  const tasks = useMemo(() => {
    const overdue = workspace.todos
      .filter(
        (t) =>
          !t.done &&
          !t.subjectOnly &&
          t.dueDate &&
          /^\d{4}-\d{2}-\d{2}$/.test(t.dueDate) &&
          t.dueDate < todayIso
      )
      .sort((a, b) => a.dueDate.localeCompare(b.dueDate))
      .map((t) => ({ item: t, isOverdue: true }));

    const today = workspace.todos
      .filter(
        (t) => !t.subjectOnly && (t.dueDate === todayIso || (t.addedToday === todayIso && !t.dueDate))
      )
      .sort((a, b) => Number(a.done) - Number(b.done) || b.priority - a.priority)
      .map((t) => ({ item: t, isOverdue: false }));

    return [...overdue, ...today];
  }, [workspace.todos, todayIso]);

  if (!open) return null;

  const firstName = displayName?.trim().split(/\s+/)[0] || '';
  const remainingCount = tasks.filter((x) => !x.item.done).length;
  const completedCount = tasks.filter((x) => x.item.done).length;
  const totalCount = tasks.length;
  const progressPct = totalCount > 0 ? Math.round((completedCount / totalCount) * 100) : 100;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-5 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="daily-briefing-title"
      onClick={onDismiss}
    >
      <div
        className="relative flex max-h-[82vh] w-full max-w-md flex-col overflow-hidden rounded-3xl border border-[var(--line)] bg-[var(--card)] shadow-[0_24px_70px_-15px_rgba(0,0,0,0.35)]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Subtle top gradient hairline */}
        <div
          className="h-1.5 w-full shrink-0"
          style={{
            background:
              'linear-gradient(90deg, var(--e3), color-mix(in srgb, var(--e2) 75%, var(--e3)))',
          }}
        />

        {/* Minimal airy header */}
        <div className="px-7 pb-5 pt-6">
          <div className="flex items-center justify-between gap-3">
            <span className="text-xs font-medium tracking-wide text-[var(--mute)]">
              {formatCleanDate(todayIso)}
            </span>
            <button
              type="button"
              onClick={onDismiss}
              aria-label="Close for today"
              className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full text-[var(--mute)] transition-colors hover:bg-[var(--bg)] hover:text-[var(--ink)]"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>

          <h2
            id="daily-briefing-title"
            className="font-display mt-2 text-[28px] font-extrabold leading-tight tracking-tight text-[var(--ink)]"
          >
            {getGreeting()}
            {firstName ? `, ${firstName}` : ''}.
          </h2>

          <p className="mt-1.5 text-sm text-[var(--mute)]">
            {remainingCount === 0 && todayExams.length === 0
              ? 'Nothing due today — take it at your own pace.'
              : remainingCount === 0
              ? 'All tasks checked off for today.'
              : `You have ${remainingCount} task${remainingCount === 1 ? '' : 's'} due today.`}
          </p>

          {totalCount > 0 && (
            <div className="mt-4 h-1 w-full overflow-hidden rounded-full bg-[var(--line)]/70">
              <div
                className="h-full rounded-full bg-[var(--ok)] transition-[width] duration-300"
                style={{ width: `${progressPct}%` }}
              />
            </div>
          )}
        </div>

        {/* Clean Task List */}
        <div className="flex-1 space-y-2.5 overflow-y-auto px-7 pb-6">
          {todayExams.map((ex) => (
            <div
              key={ex.id}
              className="flex items-center justify-between gap-3 rounded-2xl border border-[#111827] bg-[#FDE047] px-4 py-3 text-[#111827]"
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <span className="font-mono-num shrink-0 rounded bg-[#111827] px-1.5 py-0.5 text-[10px] font-black tracking-wide text-[#FDE047] tabular-nums">
                  EXAM · {formatShortDate(ex.date)}
                </span>
                <span className="truncate text-sm font-extrabold">{ex.displayLabel}</span>
              </div>
              <span className="font-mono-num shrink-0 text-xs font-bold tabular-nums">
                {ex.startTime}
              </span>
            </div>
          ))}

          {tasks.length === 0 && todayExams.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-2xl bg-[var(--bg)]/70 px-6 py-10 text-center">
              <Sparkles className="h-6 w-6 text-[var(--e3)]/80" aria-hidden="true" />
              <p className="mt-2.5 text-sm font-semibold text-[var(--ink)]">All clear</p>
              <p className="mt-0.5 text-xs text-[var(--mute)]">
                Enjoy the breathing room or add a task in Planner.
              </p>
            </div>
          ) : (
            <div className="space-y-1.5">
              {tasks.map(({ item: td, isOverdue }) => {
                const subj = td.subjectId ? subjById.get(td.subjectId) : undefined;
                const grp = resolveTaskGroupInfo(td, plannerGroups, subj);
                const isExamTask = grp.isExam || TEST_EXAM_RE.test(td.title);
                return (
                  <button
                    key={td.id}
                    type="button"
                    onClick={() => onToggleTodo(td.id)}
                    className={`group flex w-full cursor-pointer items-center gap-3.5 rounded-2xl px-3.5 py-3 text-left transition-colors hover:bg-[var(--bg)] ${
                      td.done ? 'opacity-45' : ''
                    }`}
                  >
                    <span
                      style={!td.done && !isOverdue && !isExamTask ? { borderColor: grp.color } : undefined}
                      className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2 transition-all ${
                        td.done
                          ? 'border-[var(--ok)] bg-[var(--ok)] text-white'
                          : isOverdue
                          ? 'border-[var(--bad)] group-hover:bg-[var(--bad)]/10'
                          : isExamTask
                          ? 'border-[#111827] bg-[#FDE047]'
                          : 'border-[var(--line)]'
                      }`}
                    >
                      {td.done && <Check className="h-3 w-3" strokeWidth={3} />}
                    </span>

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        {isExamTask && (
                          <span className="shrink-0 rounded border border-[#111827] bg-[#FDE047] px-1.5 py-px text-[9px] font-black tracking-wide text-[#111827]">
                            EXAM
                          </span>
                        )}
                        <span
                          className={`truncate text-[14px] font-semibold text-[var(--ink)] ${
                            td.done ? 'line-through' : ''
                          }`}
                        >
                          {td.title}
                        </span>
                      </div>
                      {(isOverdue || subj || !isExamTask) && (
                        <div className="font-mono-num mt-0.5 flex items-center gap-1.5 text-[11px] text-[var(--mute)] tabular-nums">
                          {!isExamTask && (
                            <span className="inline-flex items-center gap-1 font-semibold">
                              <span
                                className="h-1.5 w-1.5 rounded-full"
                                style={{ backgroundColor: grp.color }}
                              />
                              {grp.name}
                            </span>
                          )}
                          {!isExamTask && (isOverdue || subj) && <span aria-hidden="true">·</span>}
                          {isOverdue && (
                            <span className="font-semibold text-[var(--bad)]">
                              Due {formatShortDate(td.dueDate)}
                            </span>
                          )}
                          {isOverdue && subj && <span aria-hidden="true">·</span>}
                          {subj && (
                            <span className="inline-flex items-center gap-1">
                              <span
                                className="h-1.5 w-1.5 rounded-full"
                                style={{ backgroundColor: subj.color }}
                              />
                              {subj.name}
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Simple Footer */}
        <div className="flex items-center justify-between gap-3 border-t border-[var(--line)]/70 px-7 py-4">
          <button
            type="button"
            onClick={() => {
              onDismiss();
              onOpenPlanner();
            }}
            className="cursor-pointer text-xs font-semibold text-[var(--mute)] transition-colors hover:text-[var(--ink)]"
          >
            Open Planner →
          </button>
          <button
            type="button"
            onClick={onDismiss}
            className="sd-btn-pri rounded-xl px-5 py-2 text-xs font-bold whitespace-nowrap"
          >
            Got it
          </button>
        </div>
      </div>
    </div>
  );
}
