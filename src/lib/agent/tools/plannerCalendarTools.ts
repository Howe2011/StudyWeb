/**
 * Planner Tasks & Calendar Scheduling Agent Tools for StudyWeb.
 *
 * Planner tools:
 * - `list_tasks` (`read`)
 * - `create_task` (`ordinary_write`)
 * - `update_task` (`ordinary_write`)
 * - `delete_task` (`high_impact`, allowlisted)
 *
 * Calendar tools:
 * - `list_calendar_blocks` (`read`)
 * - `create_calendar_block` (`ordinary_write`) — overlap conflict detection + `todoId` dedup
 * - `update_calendar_block` (`ordinary_write`) — overlap conflict detection
 * - `delete_calendar_block` (`high_impact`, allowlisted)
 * - `propose_revision_schedule` (`read`) — generates conflict-free schedule proposal using
 *   `PlannerSchedulePrefs`, existing blocks, upcoming exams, weak spec topics, and due cards.
 *
 * Domain invariants:
 * - Strictly preserves `subjectOnly` distinction between Subject-only tasks and Planner tasks.
 * - Never silently creates overlapping calendar blocks or duplicates a `todoId`.
 */

import { makeId } from '../../workspaceStore.ts';
import {
  buildLinkedBlockMap,
  createCanonicalTask,
  deleteCanonicalTask,
  moveOrUpdateCalendarBlock,
  removeCalendarBlockAndUnscheduleTask,
  resolveEffectiveCalendarDate,
  updateCanonicalTask,
} from '../../plannerCalendarSync.ts';
import {
  computeCalendarBlockVersion,
  computePlannerPrefsVersion,
  computeTaskVersion,
} from '../versioning.ts';
import type { AgentToolRegistry } from '../toolRegistry.ts';
import type { AgentToolDefinition } from '../types.ts';
import type {
  CalendarStudyBlock,
  PlannerSchedulePrefs,
  StudySubject,
  TodoStepItem,
  TodoTaskItem,
  WorkspaceData,
} from '../../../types.ts';

function asObj(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
}

function asTrimmed(value: unknown, maxLen = 300): string {
  return typeof value === 'string' ? value.trim().slice(0, maxLen) : '';
}

function findSubject(ws: WorkspaceData, idOrName: string): StudySubject | undefined {
  const q = idOrName.trim();
  if (!q) return undefined;
  return (
    (ws.subjects || []).find((s) => s.id === q) ||
    (ws.subjects || []).find((s) => s.name.trim().toLowerCase() === q.toLowerCase())
  );
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

function parseTimeMins(hhmm: string): number {
  const m = TIME_RE.exec(hhmm.trim());
  if (!m) return -1;
  return Number(m[1]) * 60 + Number(m[2]);
}

function formatMinsToTime(totalMins: number): string {
  const clamped = Math.max(0, Math.min(23 * 60 + 59, Math.round(totalMins)));
  const h = String(Math.floor(clamped / 60)).padStart(2, '0');
  const m = String(clamped % 60).padStart(2, '0');
  return `${h}:${m}`;
}

function blockRange(b: CalendarStudyBlock): { start: number; end: number } | null {
  const start = parseTimeMins(b.startTime);
  if (start < 0) return null;
  if (b.endTime && TIME_RE.test(b.endTime)) {
    const end = parseTimeMins(b.endTime);
    if (end > start) return { start, end };
  }
  const dur = Math.max(5, Math.min(720, Math.round(b.durationMins || 30)));
  return { start, end: start + dur };
}

function findOverlappingBlocks(
  blocks: CalendarStudyBlock[],
  date: string,
  startMins: number,
  durationMins: number,
  excludeId?: string
): CalendarStudyBlock[] {
  const endMins = startMins + durationMins;
  return blocks.filter((b) => {
    if (b.id === excludeId || b.date !== date) return false;
    const r = blockRange(b);
    if (!r) return false;
    return startMins < r.end && r.start < endMins;
  });
}

function addDaysIso(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

function isoWeekdayIndexMon0(dateStr: string): number {
  const [y, m, d] = dateStr.split('-').map(Number);
  const day = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0=Sun..6=Sat
  return (day + 6) % 7; // 0=Mon..6=Sun
}

function todayIso(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function sanitizeSteps(raw: unknown): TodoStepItem[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: TodoStepItem[] = [];
  for (const s of raw.slice(0, 20)) {
    const obj = asObj(s);
    const text = asTrimmed(obj.text, 200);
    if (!text) continue;
    out.push({ text, done: Boolean(obj.done) });
  }
  return out;
}

// ============================================================================
// Planner Task Tools
// ============================================================================

export const listTasksTool: AgentToolDefinition<{
  subjectId?: string;
  includeDone: boolean;
  includeSubjectOnly: boolean;
}> = {
  name: 'list_tasks',
  description:
    'List Planner tasks (and optionally Subject-only tasks) with IDs, due dates, priority (0–3), completion state, `subjectOnly` flag, steps, repeat rules, and version fingerprints.',
  category: 'planner',
  permissionTier: 'read',
  parameters: {
    type: 'object',
    properties: {
      subjectId: { type: 'string', description: 'Optional subject ID or name.' },
      includeDone: { type: 'boolean', description: 'Include completed tasks (default false).' },
      includeSubjectOnly: { type: 'boolean', description: 'Include subjectOnly tasks (default true).' },
    },
  },
  validate(rawArgs, ctx) {
    const obj = asObj(rawArgs);
    let subjectId: string | undefined;
    if (typeof obj.subjectId === 'string' && obj.subjectId.trim()) {
      const s = findSubject(ctx.getWorkspace(), obj.subjectId);
      if (!s) return { ok: false, code: 'not_found', error: `Subject "${obj.subjectId}" not found.` };
      subjectId = s.id;
    }
    return {
      ok: true,
      args: {
        ...(subjectId ? { subjectId } : {}),
        includeDone: Boolean(obj.includeDone),
        includeSubjectOnly: obj.includeSubjectOnly !== false,
      },
    };
  },
  execute(args, ctx) {
    const ws = ctx.getWorkspace();
    const subjectNames = new Map(ws.subjects.map((s) => [s.id, s.name]));
    const linkedBlockMap = buildLinkedBlockMap(ws.calendarBlocks || []);
    const tasks = (ws.todos || [])
      .filter((t) => {
        if (args.subjectId && t.subjectId !== args.subjectId) return false;
        if (!args.includeDone && t.done) return false;
        if (!args.includeSubjectOnly && t.subjectOnly) return false;
        return true;
      })
      .slice(0, 80)
      .map((t) => {
        const linkedBlock = linkedBlockMap.get(t.id);
        return {
          id: t.id,
          title: t.title,
          subjectId: t.subjectId || undefined,
          subjectName: t.subjectId ? subjectNames.get(t.subjectId) : undefined,
          topicId: t.topicId || undefined,
          subjectOnly: Boolean(t.subjectOnly),
          dueDate: t.dueDate || undefined,
          calendarDate: t.calendarDate === undefined ? undefined : t.calendarDate,
          effectiveCalendarDate: resolveEffectiveCalendarDate(t),
          hasTimedBlock: Boolean(linkedBlock),
          ...(linkedBlock
            ? {
                linkedBlockId: linkedBlock.id,
                scheduledStartTime: linkedBlock.startTime,
                scheduledDurationMins: linkedBlock.durationMins,
              }
            : {}),
          priority: t.priority,
          done: Boolean(t.done),
          estMins: t.estMins,
          repeat: t.repeat || undefined,
          steps: t.steps || [],
          tags: t.tags || [],
          note: t.note || undefined,
          version: computeTaskVersion(t),
        };
      });

    return {
      ok: true,
      summary: `Listed ${tasks.length} task${tasks.length === 1 ? '' : 's'}`,
      data: {
        tasks,
        totalCount: tasks.length,
        plannerTaskCount: tasks.filter((t) => !t.subjectOnly).length,
        subjectOnlyTaskCount: tasks.filter((t) => t.subjectOnly).length,
      },
    };
  },
};

export const createTaskTool: AgentToolDefinition<{
  title: string;
  subjectId?: string;
  topicId?: string;
  subjectOnly: boolean;
  dueDate: string;
  calendarDate?: string | null;
  priority: 0 | 1 | 2 | 3;
  estMins?: number;
  repeat?: '' | 'daily' | 'weekdays' | 'weekly' | 'monthly';
  steps?: TodoStepItem[];
  note?: string;
}> = {
  name: 'create_task',
  description:
    'Create a canonical Planner task (or a Subject-only task when `subjectOnly: true`) with optional dueDate (deadline), optional separate calendarDate (YYYY-MM-DD or null for unscheduled — never invents a start time or duration), priority (0–3), estimated effort minutes, repeat rule, and sub-steps.',
  category: 'planner',
  permissionTier: 'ordinary_write',
  parameters: {
    type: 'object',
    properties: {
      title: { type: 'string', description: 'Task title.' },
      subjectId: { type: 'string', description: 'Optional subject ID or name.' },
      topicId: { type: 'string', description: 'Optional linked topic ID.' },
      subjectOnly: { type: 'boolean', description: 'True for Subject Tasks only; false (default) for main Planner.' },
      dueDate: { type: 'string', description: 'Optional deadline date (YYYY-MM-DD).' },
      calendarDate: {
        type: 'string',
        description: 'Optional scheduled Calendar date (YYYY-MM-DD) or null/empty string to explicitly leave unscheduled. Separate from dueDate.',
      },
      priority: { type: 'integer', description: '0=None, 1=Low, 2=Normal, 3=High.' },
      estMins: { type: 'integer', description: 'Optional estimated effort minutes (does not set a timed calendar block).' },
      repeat: { type: 'string', enum: ['', 'daily', 'weekdays', 'weekly', 'monthly'], description: 'Optional repeat rule.' },
      steps: {
        type: 'array',
        description: 'Optional sub-steps.',
        items: {
          type: 'object',
          properties: {
            text: { type: 'string', description: 'Step description.' },
            done: { type: 'boolean', description: 'Step completion.' },
          },
          required: ['text'],
        },
      },
      note: { type: 'string', description: 'Optional short note.' },
    },
    required: ['title'],
  },
  validate(rawArgs, ctx) {
    const obj = asObj(rawArgs);
    const title = asTrimmed(obj.title, 180);
    if (!title) return { ok: false, code: 'invalid_arguments', error: 'Task title is required.' };
    const ws = ctx.getWorkspace();
    let subjectId: string | undefined;
    if (typeof obj.subjectId === 'string' && obj.subjectId.trim()) {
      const s = findSubject(ws, obj.subjectId);
      if (!s) return { ok: false, code: 'not_found', error: `Subject "${obj.subjectId}" not found.` };
      subjectId = s.id;
    }
    const dueDate = asTrimmed(obj.dueDate, 10);
    if (dueDate && !DATE_RE.test(dueDate)) {
      return { ok: false, code: 'invalid_arguments', error: 'dueDate must use YYYY-MM-DD format.' };
    }
    let calendarDate: string | null | undefined;
    if (obj.calendarDate === null) {
      calendarDate = null;
    } else if (typeof obj.calendarDate === 'string') {
      const cd = asTrimmed(obj.calendarDate, 10);
      if (cd === '') {
        calendarDate = null;
      } else if (!DATE_RE.test(cd)) {
        return { ok: false, code: 'invalid_arguments', error: 'calendarDate must use YYYY-MM-DD format or null.' };
      } else {
        calendarDate = cd;
      }
    }
    const priorityRaw = Number(obj.priority);
    const priority = (priorityRaw === 1 || priorityRaw === 2 || priorityRaw === 3 ? priorityRaw : 0) as 0 | 1 | 2 | 3;
    const estMins =
      typeof obj.estMins === 'number' && Number.isFinite(obj.estMins)
        ? Math.max(5, Math.min(480, Math.round(obj.estMins)))
        : undefined;
    const repeat =
      obj.repeat === 'daily' ||
      obj.repeat === 'weekdays' ||
      obj.repeat === 'weekly' ||
      obj.repeat === 'monthly'
        ? obj.repeat
        : undefined;
    const topicId = asTrimmed(obj.topicId, 160) || undefined;
    return {
      ok: true,
      args: {
        title,
        ...(subjectId ? { subjectId } : {}),
        ...(topicId ? { topicId } : {}),
        subjectOnly: Boolean(obj.subjectOnly),
        dueDate: dueDate || '',
        ...(calendarDate !== undefined ? { calendarDate } : {}),
        priority,
        ...(estMins !== undefined ? { estMins } : {}),
        ...(repeat ? { repeat } : {}),
        ...(obj.steps !== undefined ? { steps: sanitizeSteps(obj.steps) } : {}),
        ...(asTrimmed(obj.note, 500) ? { note: asTrimmed(obj.note, 500) } : {}),
      },
    };
  },
  buildPreview(args, ctx) {
    const subj = args.subjectId
      ? ctx.getWorkspace().subjects.find((s) => s.id === args.subjectId)?.name
      : undefined;
    return {
      title: 'Create task',
      summary: `Add "${args.title}" to ${args.subjectOnly ? `${subj || 'subject'} Tasks` : 'Planner'}.`,
      targetLabel: subj || (args.subjectOnly ? 'Subject Tasks' : 'Planner'),
      resourceType: 'task',
      changes: [
        { label: 'Task', after: args.title },
        ...(args.dueDate ? [{ label: 'Due date', after: args.dueDate }] : []),
        ...(args.calendarDate !== undefined
          ? [{ label: 'Calendar date', after: args.calendarDate || 'Unscheduled' }]
          : []),
        { label: 'Scope', after: args.subjectOnly ? 'Subject-only task' : 'Planner task' },
        ...(args.estMins ? [{ label: 'Estimated time', after: `${args.estMins} min` }] : []),
      ],
    };
  },
  execute(args, ctx) {
    const nowIso = new Date().toISOString();
    const id = makeId('todo');
    const newTask: TodoTaskItem = createCanonicalTask({
      id,
      title: args.title,
      ...(args.subjectId ? { subjectId: args.subjectId } : {}),
      ...(args.topicId ? { topicId: args.topicId } : {}),
      ...(args.subjectOnly ? { subjectOnly: true } : {}),
      dueDate: args.dueDate,
      ...(args.calendarDate !== undefined ? { calendarDate: args.calendarDate } : {}),
      priority: args.priority,
      done: false,
      ...(args.estMins !== undefined ? { estMins: args.estMins } : {}),
      ...(args.repeat ? { repeat: args.repeat } : {}),
      ...(args.steps ? { steps: args.steps } : {}),
      ...(args.note ? { note: args.note } : {}),
      createdAt: nowIso,
    });

    ctx.updateWorkspace((prev) => ({
      ...prev,
      todos: [newTask, ...(prev.todos || [])],
      updatedAt: nowIso,
    }));

    const after = (ctx.getWorkspace().todos || []).find((t) => t.id === id);
    const verified = Boolean(after);
    return {
      ok: verified,
      summary: `Created task "${args.title}"`,
      affectedResources: [{ type: 'task', id, title: args.title }],
      verification: {
        verified,
        message: verified ? 'Saved and verified task.' : 'Task could not be verified.',
        ...(after ? { newVersion: computeTaskVersion(after) } : {}),
      },
      data: { taskId: id, subjectOnly: Boolean(after?.subjectOnly) },
    };
  },
};

export const updateTaskTool: AgentToolDefinition<{
  taskId: string;
  title?: string;
  dueDate?: string;
  calendarDate?: string | null;
  priority?: 0 | 1 | 2 | 3;
  done?: boolean;
  subjectOnly?: boolean;
  estMins?: number;
  repeat?: '' | 'daily' | 'weekdays' | 'weekly' | 'monthly';
  steps?: TodoStepItem[];
  note?: string;
}> = {
  name: 'update_task',
  description:
    'Update an existing canonical Planner or Subject task by exact taskId and sync safe metadata to any linked calendar block. Setting `calendarDate` never changes `dueDate`; setting `calendarDate: null` unschedules without deleting.',
  category: 'planner',
  permissionTier: 'ordinary_write',
  parameters: {
    type: 'object',
    properties: {
      taskId: { type: 'string', description: 'Exact TodoTaskItem ID.' },
      title: { type: 'string', description: 'Updated title.' },
      dueDate: { type: 'string', description: 'Updated deadline date (YYYY-MM-DD or ""). Does not move linked blocks.' },
      calendarDate: {
        type: 'string',
        description: 'Updated scheduled Calendar date (YYYY-MM-DD) or null/empty string to unschedule without deleting the task.',
      },
      priority: { type: 'integer', description: 'Updated priority (0–3).' },
      done: { type: 'boolean', description: 'Updated completion state.' },
      subjectOnly: { type: 'boolean', description: 'Explicitly toggle Subject-only vs Planner visibility.' },
      estMins: { type: 'integer', description: 'Updated estimated effort minutes (does not alter block durationMins).' },
      repeat: { type: 'string', description: 'Updated repeat cadence (or "" to clear).', enum: ['', 'daily', 'weekdays', 'weekly', 'monthly'] },
      steps: {
        type: 'array',
        description: 'Replacement sub-steps array.',
        items: {
          type: 'object',
          properties: {
            text: { type: 'string', description: 'Step text.' },
            done: { type: 'boolean', description: 'Step done.' },
          },
          required: ['text'],
        },
      },
      note: { type: 'string', description: 'Updated note.' },
    },
    required: ['taskId'],
  },
  validate(rawArgs, ctx) {
    const obj = asObj(rawArgs);
    const taskId = asTrimmed(obj.taskId, 160);
    if (!taskId) return { ok: false, code: 'invalid_arguments', error: 'taskId is required.' };
    if (!(ctx.getWorkspace().todos || []).some((t) => t.id === taskId)) {
      return { ok: false, code: 'not_found', error: `Task "${taskId}" not found.` };
    }
    const patch: Record<string, unknown> = {};
    if (typeof obj.title === 'string') {
      const t = asTrimmed(obj.title, 180);
      if (!t) return { ok: false, code: 'invalid_arguments', error: 'Task title cannot be empty.' };
      patch.title = t;
    }
    if (typeof obj.dueDate === 'string') {
      const d = asTrimmed(obj.dueDate, 10);
      if (d && !DATE_RE.test(d)) {
        return { ok: false, code: 'invalid_arguments', error: 'dueDate must use YYYY-MM-DD format.' };
      }
      patch.dueDate = d;
    }
    if (obj.calendarDate === null) {
      patch.calendarDate = null;
    } else if (typeof obj.calendarDate === 'string') {
      const cd = asTrimmed(obj.calendarDate, 10);
      if (cd === '') {
        patch.calendarDate = null;
      } else if (!DATE_RE.test(cd)) {
        return { ok: false, code: 'invalid_arguments', error: 'calendarDate must use YYYY-MM-DD format or null.' };
      } else {
        patch.calendarDate = cd;
      }
    }
    if (obj.priority === 0 || obj.priority === 1 || obj.priority === 2 || obj.priority === 3) {
      patch.priority = obj.priority;
    }
    if (typeof obj.done === 'boolean') patch.done = obj.done;
    if (typeof obj.subjectOnly === 'boolean') patch.subjectOnly = obj.subjectOnly;
    if (typeof obj.estMins === 'number' && Number.isFinite(obj.estMins)) {
      patch.estMins = Math.max(5, Math.min(480, Math.round(obj.estMins)));
    }
    if (
      obj.repeat === '' ||
      obj.repeat === 'daily' ||
      obj.repeat === 'weekdays' ||
      obj.repeat === 'weekly' ||
      obj.repeat === 'monthly'
    ) {
      patch.repeat = obj.repeat;
    }
    if (obj.steps !== undefined) patch.steps = sanitizeSteps(obj.steps);
    if (typeof obj.note === 'string') patch.note = asTrimmed(obj.note, 500);

    if (Object.keys(patch).length === 0) {
      return { ok: false, code: 'invalid_arguments', error: 'Provide at least one field to update.' };
    }
    return { ok: true, args: { taskId, ...patch } };
  },
  getExpectedVersion(args, ctx) {
    const t = (ctx.getWorkspace().todos || []).find((x) => x.id === args.taskId);
    return t ? computeTaskVersion(t) : undefined;
  },
  buildPreview(args, ctx) {
    const t = (ctx.getWorkspace().todos || []).find((x) => x.id === args.taskId);
    const changes: Array<{ label: string; before?: string; after: string }> = [];
    if (args.title !== undefined) changes.push({ label: 'Title', before: t?.title, after: args.title });
    if (args.dueDate !== undefined) changes.push({ label: 'Due date', before: t?.dueDate || '(none)', after: args.dueDate || '(none)' });
    if (args.calendarDate !== undefined) {
      changes.push({
        label: 'Calendar date',
        before: t ? (resolveEffectiveCalendarDate(t) || 'Unscheduled') : '(none)',
        after: args.calendarDate || 'Unscheduled',
      });
    }
    if (args.done !== undefined) changes.push({ label: 'Status', before: t?.done ? 'Done' : 'Open', after: args.done ? 'Done' : 'Open' });
    if (args.priority !== undefined) changes.push({ label: 'Priority', before: String(t?.priority ?? 0), after: String(args.priority) });
    if (args.subjectOnly !== undefined) {
      changes.push({
        label: 'Scope',
        before: t?.subjectOnly ? 'Subject-only' : 'Planner',
        after: args.subjectOnly ? 'Subject-only' : 'Planner',
      });
    }
    return {
      title: 'Update task',
      summary: `Update "${t?.title || args.taskId}".`,
      targetLabel: t?.title || args.taskId,
      resourceType: 'task',
      resourceId: args.taskId,
      changes,
    };
  },
  execute(args, ctx, opts) {
    const t = (ctx.getWorkspace().todos || []).find((x) => x.id === args.taskId);
    if (!t) return { ok: false, errorCode: 'not_found', error: 'Task no longer exists.', summary: 'Task not found' };
    if (opts?.expectedVersion && computeTaskVersion(t) !== opts.expectedVersion) {
      return { ok: false, errorCode: 'conflict', error: 'Task changed since preview generation.', summary: 'Skipped due to conflict' };
    }
    const previousSnapshot = { ...t };
    const nowIso = new Date().toISOString();

    const patch: Partial<TodoTaskItem> = {
      ...(args.title !== undefined ? { title: args.title } : {}),
      ...(args.dueDate !== undefined ? { dueDate: args.dueDate } : {}),
      ...(args.calendarDate !== undefined ? { calendarDate: args.calendarDate } : {}),
      ...(args.priority !== undefined ? { priority: args.priority } : {}),
      ...(args.done !== undefined
        ? { done: args.done, doneAt: args.done ? nowIso : undefined }
        : {}),
      ...(args.subjectOnly !== undefined ? { subjectOnly: args.subjectOnly } : {}),
      ...(args.estMins !== undefined ? { estMins: args.estMins } : {}),
      ...(args.repeat !== undefined ? { repeat: args.repeat } : {}),
      ...(args.steps !== undefined ? { steps: args.steps } : {}),
      ...(args.note !== undefined ? { note: args.note } : {}),
    };

    ctx.updateWorkspace((prev) => updateCanonicalTask(prev, args.taskId, patch));

    const after = (ctx.getWorkspace().todos || []).find((x) => x.id === args.taskId);
    const verified = Boolean(after);
    return {
      ok: verified,
      summary: `Updated task "${after?.title || t.title}"`,
      affectedResources: [{ type: 'task', id: t.id, title: after?.title || t.title }],
      previousSnapshot,
      verification: {
        verified,
        message: verified ? 'Saved and verified task update.' : 'Update could not be verified.',
        ...(after ? { newVersion: computeTaskVersion(after) } : {}),
      },
      data: { taskId: t.id, done: Boolean(after?.done), subjectOnly: Boolean(after?.subjectOnly) },
    };
  },
};

export const deleteTaskTool: AgentToolDefinition<{ taskId: string }> = {
  name: 'delete_task',
  description:
    'High-impact permanent deletion of one exact Planner or Subject task by taskId. Always requires explicit user confirmation.',
  category: 'planner',
  permissionTier: 'high_impact',
  parameters: {
    type: 'object',
    properties: {
      taskId: { type: 'string', description: 'Exact TodoTaskItem ID to delete.' },
    },
    required: ['taskId'],
  },
  validate(rawArgs, ctx) {
    const taskId = asTrimmed(asObj(rawArgs).taskId, 160);
    if (!taskId) return { ok: false, code: 'invalid_arguments', error: 'taskId is required.' };
    if (!(ctx.getWorkspace().todos || []).some((t) => t.id === taskId)) {
      return { ok: false, code: 'not_found', error: `Task "${taskId}" not found.` };
    }
    return { ok: true, args: { taskId } };
  },
  getExpectedVersion(args, ctx) {
    const t = (ctx.getWorkspace().todos || []).find((x) => x.id === args.taskId);
    return t ? computeTaskVersion(t) : undefined;
  },
  buildPreview(args, ctx) {
    const t = (ctx.getWorkspace().todos || []).find((x) => x.id === args.taskId);
    return {
      title: `Delete task "${t?.title || args.taskId}"`,
      summary: 'Permanently delete this task.',
      targetLabel: t?.title || args.taskId,
      resourceType: 'task',
      resourceId: args.taskId,
      destructive: true,
      warnings: ['This removes the task and its sub-steps from StudyWeb.'],
      changes: [{ label: 'Task to delete', before: t?.title || args.taskId, after: 'Permanently deleted after confirmation.' }],
    };
  },
  execute(args, ctx, opts) {
    const t = (ctx.getWorkspace().todos || []).find((x) => x.id === args.taskId);
    if (!t) return { ok: false, errorCode: 'not_found', error: 'Task no longer exists.', summary: 'Task not found' };
    if (opts?.expectedVersion && computeTaskVersion(t) !== opts.expectedVersion) {
      return { ok: false, errorCode: 'conflict', error: 'Task changed since preview generation.', summary: 'Skipped due to conflict' };
    }
    const previousSnapshot = { ...t };
    ctx.updateWorkspace((prev) => deleteCanonicalTask(prev, args.taskId));
    const verified = !(ctx.getWorkspace().todos || []).some((x) => x.id === args.taskId);
    return {
      ok: verified,
      summary: `Deleted task "${t.title}"`,
      affectedResources: [{ type: 'task', id: t.id, title: t.title }],
      previousSnapshot,
      verification: {
        verified,
        message: verified ? 'Verified task removed.' : 'Deletion could not be verified.',
      },
      data: { deletedTaskId: t.id },
    };
  },
};

// ============================================================================
// Calendar Block & Schedule Proposal Tools
// ============================================================================

export const listCalendarBlocksTool: AgentToolDefinition<{
  startDate?: string;
  endDate?: string;
}> = {
  name: 'list_calendar_blocks',
  description:
    'List scheduled calendar study/exam/busy blocks (optionally bounded by YYYY-MM-DD startDate/endDate) plus current PlannerSchedulePrefs availability.',
  category: 'calendar',
  permissionTier: 'read',
  parameters: {
    type: 'object',
    properties: {
      startDate: { type: 'string', description: 'Optional inclusive start date (YYYY-MM-DD).' },
      endDate: { type: 'string', description: 'Optional inclusive end date (YYYY-MM-DD).' },
    },
  },
  validate(rawArgs) {
    const obj = asObj(rawArgs);
    const startDate = asTrimmed(obj.startDate, 10) || undefined;
    const endDate = asTrimmed(obj.endDate, 10) || undefined;
    if (startDate && !DATE_RE.test(startDate)) {
      return { ok: false, code: 'invalid_arguments', error: 'startDate must use YYYY-MM-DD.' };
    }
    if (endDate && !DATE_RE.test(endDate)) {
      return { ok: false, code: 'invalid_arguments', error: 'endDate must use YYYY-MM-DD.' };
    }
    return { ok: true, args: { ...(startDate ? { startDate } : {}), ...(endDate ? { endDate } : {}) } };
  },
  execute(args, ctx) {
    const ws = ctx.getWorkspace();
    const subjectNames = new Map(ws.subjects.map((s) => [s.id, s.name]));
    const blocks = (ws.calendarBlocks || [])
      .filter((b) => {
        if (args.startDate && b.date < args.startDate) return false;
        if (args.endDate && b.date > args.endDate) return false;
        return true;
      })
      .sort((a, b) => `${a.date} ${a.startTime}`.localeCompare(`${b.date} ${b.startTime}`))
      .slice(0, 100)
      .map((b) => ({
        id: b.id,
        date: b.date,
        startTime: b.startTime,
        durationMins: b.durationMins,
        endTime: b.endTime || undefined,
        title: b.title,
        kind: b.kind,
        done: Boolean(b.done),
        manual: Boolean(b.manual),
        subjectId: b.subjectId || undefined,
        subjectName: b.subjectId ? subjectNames.get(b.subjectId) : undefined,
        topicId: b.topicId || undefined,
        todoId: b.todoId || undefined,
        version: computeCalendarBlockVersion(b),
      }));

    return {
      ok: true,
      summary: `Listed ${blocks.length} calendar block${blocks.length === 1 ? '' : 's'}`,
      data: {
        blocks,
        totalCount: blocks.length,
        plannerPrefs: ws.plannerPrefs || {
          weekdayStart: '16:30',
          weekendStart: '10:00',
          availHours: [2, 2, 2, 2, 2, 4, 4],
        },
        plannerPrefsVersion: computePlannerPrefsVersion(ws.plannerPrefs),
      },
    };
  },
};

export const createCalendarBlockTool: AgentToolDefinition<{
  title: string;
  date: string;
  startTime: string;
  durationMins: number;
  kind: CalendarStudyBlock['kind'];
  subjectId?: string;
  topicId?: string;
  todoId?: string;
}> = {
  name: 'create_calendar_block',
  description:
    'Create a calendar study/exam/busy block. Checks for time overlaps and duplicate `todoId` links before proposing — never silently overlaps existing events.',
  category: 'calendar',
  permissionTier: 'ordinary_write',
  parameters: {
    type: 'object',
    properties: {
      title: { type: 'string', description: 'Block title.' },
      date: { type: 'string', description: 'Date (YYYY-MM-DD).' },
      startTime: { type: 'string', description: 'Start time in 24h HH:mm format.' },
      durationMins: { type: 'integer', description: 'Duration in minutes (15 to 480).' },
      kind: { type: 'string', description: 'Study block category.', enum: ['revision', 'exam', 'past-paper', 'flashcards', 'busy'] },
      subjectId: { type: 'string', description: 'Optional subject ID or name.' },
      topicId: { type: 'string', description: 'Optional linked topic ID.' },
      todoId: { type: 'string', description: 'Optional linked Planner task ID (checked for duplicates).' },
    },
    required: ['title', 'date', 'startTime', 'durationMins'],
  },
  validate(rawArgs, ctx) {
    const obj = asObj(rawArgs);
    const title = asTrimmed(obj.title, 160);
    const date = asTrimmed(obj.date, 10);
    const startTime = asTrimmed(obj.startTime, 5);
    const durationMins = Math.round(Number(obj.durationMins));
    if (!title) return { ok: false, code: 'invalid_arguments', error: 'title is required.' };
    if (!DATE_RE.test(date)) return { ok: false, code: 'invalid_arguments', error: 'date must use YYYY-MM-DD.' };
    const startMins = parseTimeMins(startTime);
    if (startMins < 0) return { ok: false, code: 'invalid_arguments', error: 'startTime must use HH:mm (24h).' };
    if (!Number.isFinite(durationMins) || durationMins < 15 || durationMins > 480) {
      return { ok: false, code: 'invalid_arguments', error: 'durationMins must be between 15 and 480.' };
    }
    const kind: CalendarStudyBlock['kind'] =
      obj.kind === 'exam' ||
      obj.kind === 'past-paper' ||
      obj.kind === 'flashcards' ||
      obj.kind === 'busy'
        ? obj.kind
        : 'revision';

    const ws = ctx.getWorkspace();
    let subjectId: string | undefined;
    if (typeof obj.subjectId === 'string' && obj.subjectId.trim()) {
      const s = findSubject(ws, obj.subjectId);
      if (!s) return { ok: false, code: 'not_found', error: `Subject "${obj.subjectId}" not found.` };
      subjectId = s.id;
    }

    const todoId = asTrimmed(obj.todoId, 160) || undefined;
    if (todoId && (ws.calendarBlocks || []).some((b) => b.todoId === todoId)) {
      return {
        ok: false,
        code: 'conflict',
        error: `Task "${todoId}" is already scheduled on the calendar. Update the existing block instead of duplicating it.`,
      };
    }

    const overlaps = findOverlappingBlocks(ws.calendarBlocks || [], date, startMins, durationMins);
    if (overlaps.length > 0) {
      const desc = overlaps.map((o) => `"${o.title}" (${o.startTime})`).join(', ');
      return {
        ok: false,
        code: 'conflict',
        error: `Time slot ${date} ${startTime} (${durationMins}m) overlaps existing block(s): ${desc}. Choose a different slot.`,
      };
    }

    return {
      ok: true,
      args: {
        title,
        date,
        startTime,
        durationMins,
        kind,
        ...(subjectId ? { subjectId } : {}),
        ...(asTrimmed(obj.topicId, 160) ? { topicId: asTrimmed(obj.topicId, 160) } : {}),
        ...(todoId ? { todoId } : {}),
      },
    };
  },
  buildPreview(args) {
    const end = formatMinsToTime(parseTimeMins(args.startTime) + args.durationMins);
    return {
      title: 'Schedule calendar block',
      summary: `Add "${args.title}" on ${args.date} from ${args.startTime} to ${end}.`,
      targetLabel: `${args.date} · ${args.startTime}–${end}`,
      resourceType: 'calendar_block',
      changes: [
        { label: 'Title', after: args.title },
        { label: 'Type', after: args.kind },
        { label: 'Time slot', after: `${args.date} ${args.startTime}–${end} (${args.durationMins} min)` },
      ],
    };
  },
  execute(args, ctx) {
    const ws = ctx.getWorkspace();
    const startMins = parseTimeMins(args.startTime);
    const overlaps = findOverlappingBlocks(ws.calendarBlocks || [], args.date, startMins, args.durationMins);
    if (overlaps.length > 0) {
      return {
        ok: false,
        errorCode: 'conflict',
        error: `Slot now overlaps with "${overlaps[0].title}". Nothing was scheduled.`,
        summary: 'Skipped due to time conflict',
      };
    }
    if (args.todoId && (ws.calendarBlocks || []).some((b) => b.todoId === args.todoId)) {
      return {
        ok: false,
        errorCode: 'conflict',
        error: 'This task is already scheduled on the calendar.',
        summary: 'Skipped duplicate task block',
      };
    }

    const id = makeId('blk');
    const newBlock: CalendarStudyBlock = {
      id,
      date: args.date,
      startTime: args.startTime,
      durationMins: args.durationMins,
      title: args.title,
      kind: args.kind,
      done: false,
      manual: true,
      ...(args.subjectId ? { subjectId: args.subjectId } : {}),
      ...(args.topicId ? { topicId: args.topicId } : {}),
      ...(args.todoId ? { todoId: args.todoId } : {}),
    };

    ctx.updateWorkspace((prev) => ({
      ...prev,
      todos: args.todoId
        ? (prev.todos || []).map((t) =>
            t.id === args.todoId ? { ...t, calendarDate: args.date } : t
          )
        : prev.todos || [],
      calendarBlocks: [...(prev.calendarBlocks || []), newBlock],
      updatedAt: new Date().toISOString(),
    }));

    const after = (ctx.getWorkspace().calendarBlocks || []).find((b) => b.id === id);
    const verified = Boolean(after);
    return {
      ok: verified,
      summary: `Scheduled "${args.title}" (${args.date} ${args.startTime})`,
      affectedResources: [{ type: 'calendar_block', id, title: args.title }],
      verification: {
        verified,
        message: verified ? 'Scheduled and verified (no overlaps).' : 'Block could not be verified.',
        ...(after ? { newVersion: computeCalendarBlockVersion(after) } : {}),
      },
      data: { blockId: id, date: args.date, startTime: args.startTime, durationMins: args.durationMins },
    };
  },
};

export const updateCalendarBlockTool: AgentToolDefinition<{
  blockId: string;
  title?: string;
  date?: string;
  startTime?: string;
  durationMins?: number;
  done?: boolean;
}> = {
  name: 'update_calendar_block',
  description:
    'Reschedule or update an existing calendar block by blockId, checking for overlap conflicts before moving.',
  category: 'calendar',
  permissionTier: 'ordinary_write',
  parameters: {
    type: 'object',
    properties: {
      blockId: { type: 'string', description: 'Exact CalendarStudyBlock ID.' },
      title: { type: 'string', description: 'Updated block title.' },
      date: { type: 'string', description: 'New date (YYYY-MM-DD).' },
      startTime: { type: 'string', description: 'New start time (HH:mm).' },
      durationMins: { type: 'integer', description: 'New duration in minutes.' },
      done: { type: 'boolean', description: 'Updated completion state.' },
    },
    required: ['blockId'],
  },
  validate(rawArgs, ctx) {
    const obj = asObj(rawArgs);
    const blockId = asTrimmed(obj.blockId, 160);
    if (!blockId) return { ok: false, code: 'invalid_arguments', error: 'blockId is required.' };
    const ws = ctx.getWorkspace();
    const existing = (ws.calendarBlocks || []).find((b) => b.id === blockId);
    if (!existing) return { ok: false, code: 'not_found', error: `Calendar block "${blockId}" not found.` };

    const nextDate = typeof obj.date === 'string' && obj.date.trim() ? asTrimmed(obj.date, 10) : existing.date;
    const nextStart =
      typeof obj.startTime === 'string' && obj.startTime.trim()
        ? asTrimmed(obj.startTime, 5)
        : existing.startTime;
    const nextDur =
      typeof obj.durationMins === 'number' && Number.isFinite(obj.durationMins)
        ? Math.max(15, Math.min(480, Math.round(obj.durationMins)))
        : existing.durationMins;

    if (!DATE_RE.test(nextDate)) return { ok: false, code: 'invalid_arguments', error: 'date must use YYYY-MM-DD.' };
    const startMins = parseTimeMins(nextStart);
    if (startMins < 0) return { ok: false, code: 'invalid_arguments', error: 'startTime must use HH:mm.' };

    const overlaps = findOverlappingBlocks(ws.calendarBlocks || [], nextDate, startMins, nextDur, blockId);
    if (overlaps.length > 0) {
      return {
        ok: false,
        code: 'conflict',
        error: `New time slot overlaps existing block "${overlaps[0].title}" (${overlaps[0].startTime}).`,
      };
    }

    return {
      ok: true,
      args: {
        blockId,
        ...(typeof obj.title === 'string' && obj.title.trim() ? { title: asTrimmed(obj.title, 160) } : {}),
        ...(obj.date !== undefined ? { date: nextDate } : {}),
        ...(obj.startTime !== undefined ? { startTime: nextStart } : {}),
        ...(obj.durationMins !== undefined ? { durationMins: nextDur } : {}),
        ...(typeof obj.done === 'boolean' ? { done: obj.done } : {}),
      },
    };
  },
  getExpectedVersion(args, ctx) {
    const b = (ctx.getWorkspace().calendarBlocks || []).find((x) => x.id === args.blockId);
    return b ? computeCalendarBlockVersion(b) : undefined;
  },
  buildPreview(args, ctx) {
    const b = (ctx.getWorkspace().calendarBlocks || []).find((x) => x.id === args.blockId);
    const changes: Array<{ label: string; before?: string; after: string }> = [];
    if (args.title) changes.push({ label: 'Title', before: b?.title, after: args.title });
    if (args.date || args.startTime || args.durationMins) {
      changes.push({
        label: 'Time slot',
        before: b ? `${b.date} ${b.startTime} (${b.durationMins}m)` : undefined,
        after: `${args.date || b?.date} ${args.startTime || b?.startTime} (${args.durationMins || b?.durationMins}m)`,
      });
    }
    if (args.done !== undefined) changes.push({ label: 'Status', before: b?.done ? 'Done' : 'Scheduled', after: args.done ? 'Done' : 'Scheduled' });
    return {
      title: 'Update calendar block',
      summary: `Update "${b?.title || args.blockId}".`,
      targetLabel: b?.title || args.blockId,
      resourceType: 'calendar_block',
      resourceId: args.blockId,
      changes,
    };
  },
  execute(args, ctx, opts) {
    const ws = ctx.getWorkspace();
    const existing = (ws.calendarBlocks || []).find((b) => b.id === args.blockId);
    if (!existing) return { ok: false, errorCode: 'not_found', error: 'Block no longer exists.', summary: 'Block not found' };
    if (opts?.expectedVersion && computeCalendarBlockVersion(existing) !== opts.expectedVersion) {
      return { ok: false, errorCode: 'conflict', error: 'Block changed since preview generation.', summary: 'Skipped due to conflict' };
    }
    const nextDate = args.date ?? existing.date;
    const nextStart = args.startTime ?? existing.startTime;
    const nextDur = args.durationMins ?? existing.durationMins;
    const overlaps = findOverlappingBlocks(ws.calendarBlocks || [], nextDate, parseTimeMins(nextStart), nextDur, args.blockId);
    if (overlaps.length > 0) {
      return { ok: false, errorCode: 'conflict', error: `Overlaps "${overlaps[0].title}".`, summary: 'Skipped due to time conflict' };
    }

    const previousSnapshot = { ...existing };
    const patch: Partial<CalendarStudyBlock> = {
      ...(args.title !== undefined ? { title: args.title } : {}),
      date: nextDate,
      startTime: nextStart,
      durationMins: nextDur,
      ...(args.done !== undefined ? { done: args.done } : {}),
    };
    ctx.updateWorkspace((prev) => moveOrUpdateCalendarBlock(prev, args.blockId, patch));
    const after = (ctx.getWorkspace().calendarBlocks || []).find((b) => b.id === args.blockId);
    const verified = Boolean(after);
    return {
      ok: verified,
      summary: `Updated calendar block "${after?.title || existing.title}"`,
      affectedResources: [{ type: 'calendar_block', id: existing.id, title: after?.title || existing.title }],
      previousSnapshot,
      verification: {
        verified,
        message: verified ? 'Saved and verified without overlaps.' : 'Update could not be verified.',
        ...(after ? { newVersion: computeCalendarBlockVersion(after) } : {}),
      },
      data: { blockId: existing.id, date: nextDate, startTime: nextStart, durationMins: nextDur },
    };
  },
};

export const deleteCalendarBlockTool: AgentToolDefinition<{ blockId: string }> = {
  name: 'delete_calendar_block',
  description:
    'High-impact permanent deletion of one exact calendar block by blockId. Always requires explicit user confirmation.',
  category: 'calendar',
  permissionTier: 'high_impact',
  parameters: {
    type: 'object',
    properties: {
      blockId: { type: 'string', description: 'Exact CalendarStudyBlock ID.' },
    },
    required: ['blockId'],
  },
  validate(rawArgs, ctx) {
    const blockId = asTrimmed(asObj(rawArgs).blockId, 160);
    if (!blockId) return { ok: false, code: 'invalid_arguments', error: 'blockId is required.' };
    if (!(ctx.getWorkspace().calendarBlocks || []).some((b) => b.id === blockId)) {
      return { ok: false, code: 'not_found', error: `Calendar block "${blockId}" not found.` };
    }
    return { ok: true, args: { blockId } };
  },
  getExpectedVersion(args, ctx) {
    const b = (ctx.getWorkspace().calendarBlocks || []).find((x) => x.id === args.blockId);
    return b ? computeCalendarBlockVersion(b) : undefined;
  },
  buildPreview(args, ctx) {
    const b = (ctx.getWorkspace().calendarBlocks || []).find((x) => x.id === args.blockId);
    return {
      title: `Delete calendar block "${b?.title || args.blockId}"`,
      summary: `Remove "${b?.title || args.blockId}" (${b?.date || ''} ${b?.startTime || ''}).`,
      targetLabel: b ? `${b.date} · ${b.startTime}` : args.blockId,
      resourceType: 'calendar_block',
      resourceId: args.blockId,
      destructive: true,
      warnings: ['This permanently removes this session from your calendar.'],
      changes: [{ label: 'Block to delete', before: b?.title || args.blockId, after: 'Permanently deleted after confirmation.' }],
    };
  },
  execute(args, ctx, opts) {
    const b = (ctx.getWorkspace().calendarBlocks || []).find((x) => x.id === args.blockId);
    if (!b) return { ok: false, errorCode: 'not_found', error: 'Block no longer exists.', summary: 'Block not found' };
    if (opts?.expectedVersion && computeCalendarBlockVersion(b) !== opts.expectedVersion) {
      return { ok: false, errorCode: 'conflict', error: 'Block changed since preview generation.', summary: 'Skipped due to conflict' };
    }
    const previousSnapshot = { ...b };
    ctx.updateWorkspace((prev) => removeCalendarBlockAndUnscheduleTask(prev, args.blockId));
    const verified = !(ctx.getWorkspace().calendarBlocks || []).some((x) => x.id === args.blockId);
    return {
      ok: verified,
      summary: `Deleted calendar block "${b.title}"`,
      affectedResources: [{ type: 'calendar_block', id: b.id, title: b.title }],
      previousSnapshot,
      verification: { verified, message: verified ? 'Verified block removed.' : 'Deletion could not be verified.' },
      data: { deletedBlockId: b.id },
    };
  },
};

export const proposeRevisionScheduleTool: AgentToolDefinition<{
  startDate?: string;
  days: number;
  sessionMins: number;
}> = {
  name: 'propose_revision_schedule',
  description:
    'Generate a read-only, conflict-free revision schedule proposal using PlannerSchedulePrefs availability, existing calendar blocks (never overlapping), upcoming exams, weak specification topics, and due flashcards. Does NOT write blocks until the user approves individual create_calendar_block actions.',
  category: 'calendar',
  permissionTier: 'read',
  parameters: {
    type: 'object',
    properties: {
      startDate: { type: 'string', description: 'Optional start date (YYYY-MM-DD, defaults to today).' },
      days: { type: 'integer', description: 'Number of days to plan (1 to 14, default 7).' },
      sessionMins: { type: 'integer', description: 'Preferred session length in minutes (30 to 90, default 45).' },
    },
  },
  validate(rawArgs) {
    const obj = asObj(rawArgs);
    const startDate = asTrimmed(obj.startDate, 10) || todayIso();
    if (!DATE_RE.test(startDate)) {
      return { ok: false, code: 'invalid_arguments', error: 'startDate must use YYYY-MM-DD.' };
    }
    const days = Math.max(1, Math.min(14, Math.floor(Number(obj.days) || 7)));
    const sessionMins = Math.max(30, Math.min(90, Math.floor(Number(obj.sessionMins) || 45)));
    return { ok: true, args: { startDate, days, sessionMins } };
  },
  execute(args, ctx) {
    const ws = ctx.getWorkspace();
    const prefs: PlannerSchedulePrefs = ws.plannerPrefs || {
      weekdayStart: '16:30',
      weekendStart: '10:00',
      availHours: [2, 2, 2, 2, 2, 4, 4],
    };
    const existingBlocks = ws.calendarBlocks || [];
    const nowTs = Date.now();
    const referenceDate = args.startDate || todayIso();
    const refMs = Date.parse(`${referenceDate}T00:00:00Z`);

    const daysUntil = (isoDate?: string): number | null => {
      if (!isoDate || !DATE_RE.test(isoDate)) return null;
      const ms = Date.parse(`${isoDate}T00:00:00Z`);
      if (!Number.isFinite(ms) || !Number.isFinite(refMs)) return null;
      return Math.round((ms - refMs) / 86_400_000);
    };

    const subjectMap = new Map(ws.subjects.map((s) => [s.id, s]));
    const examBoostFor = (subjectId?: string): { boost: number; label: string | null } => {
      if (!subjectId) return { boost: 0, label: null };
      const subj = subjectMap.get(subjectId);
      const d = daysUntil(subj?.examDate);
      if (d === null || d < 0) return { boost: 0, label: null };
      if (d <= 7) return { boost: 35, label: `exam in ${d}d` };
      if (d <= 14) return { boost: 25, label: `exam in ${d}d` };
      if (d <= 30) return { boost: 15, label: `exam in ${d}d` };
      if (d <= 60) return { boost: 8, label: `exam ${subj?.examDate}` };
      return { boost: 3, label: `exam ${subj?.examDate}` };
    };

    const priorityItems: Array<{
      title: string;
      kind: CalendarStudyBlock['kind'];
      subjectId?: string;
      topicId?: string;
      todoId?: string;
      priorityScore: number;
      scoreBreakdown: Record<string, number>;
      reason: string;
    }> = [];

    const scheduledTodoIds = new Set(
      existingBlocks.map((b) => b.todoId).filter((x): x is string => Boolean(x))
    );

    // 1. Open unscheduled Planner tasks (scored by priority, overdue, due proximity, exam proximity)
    for (const t of (ws.todos || []).filter((x) => !x.done && !x.subjectOnly && !scheduledTodoIds.has(x.id))) {
      const breakdown: Record<string, number> = { base: 20 };
      const reasons: string[] = [];

      const prioBonus = t.priority === 3 ? 30 : t.priority === 2 ? 15 : t.priority === 1 ? 5 : 0;
      breakdown.taskPriority = prioBonus;
      if (t.priority === 3) reasons.push('High priority task');
      else if (t.priority === 2) reasons.push('Medium priority task');
      else if (t.priority === 1) reasons.push('Low priority task');
      else reasons.push('General task');

      const dDue = daysUntil(t.dueDate);
      if (dDue !== null) {
        if (dDue < 0) {
          breakdown.overdue = 45;
          reasons.push(`overdue by ${Math.abs(dDue)}d`);
        } else if (dDue === 0) {
          breakdown.dueProximity = 35;
          reasons.push('due today');
        } else if (dDue <= 3) {
          breakdown.dueProximity = 28;
          reasons.push(`due in ${dDue}d`);
        } else if (dDue <= 7) {
          breakdown.dueProximity = 18;
          reasons.push(`due in ${dDue}d`);
        } else if (dDue <= 14) {
          breakdown.dueProximity = 8;
          reasons.push(`due ${t.dueDate}`);
        }
      }

      const exam = examBoostFor(t.subjectId);
      if (exam.boost > 0) {
        breakdown.examProximity = exam.boost;
        if (exam.label) reasons.push(exam.label);
      }

      const total = Object.values(breakdown).reduce((acc, v) => acc + v, 0);
      priorityItems.push({
        title: t.title,
        kind: 'revision',
        subjectId: t.subjectId,
        topicId: t.topicId,
        todoId: t.id,
        priorityScore: total,
        scoreBreakdown: breakdown,
        reason: reasons.join(' · '),
      });
    }

    // 2. Specification topics (unassessed 0, weak 1, partial/developing 2, plus incomplete topics)
    const specTopics = (ws.topics || []).filter(
      (t) => !t.noteOnly && ((t.confidence ?? 0) <= 2 || !t.completed)
    );
    for (const t of specTopics) {
      const breakdown: Record<string, number> = {};
      const reasons: string[] = [];
      const conf = t.confidence ?? 0;

      if (conf === 1) {
        breakdown.confidence = 40;
        reasons.push('Weak confidence (1/3)');
      } else if (conf === 2) {
        breakdown.confidence = 22;
        reasons.push('Developing confidence (2/3)');
      } else if (conf === 0) {
        breakdown.confidence = 18;
        reasons.push('Unassessed confidence');
      } else {
        breakdown.confidence = 5;
      }

      if (!t.completed) {
        breakdown.incomplete = 12;
        reasons.push('not completed');
      }

      const exam = examBoostFor(t.subjectId);
      if (exam.boost > 0) {
        breakdown.examProximity = exam.boost;
        if (exam.label) reasons.push(exam.label);
      }

      const total = Object.values(breakdown).reduce((acc, v) => acc + v, 0);
      priorityItems.push({
        title: `Revise: ${t.name}`,
        kind: 'revision',
        subjectId: t.subjectId,
        topicId: t.id,
        priorityScore: total,
        scoreBreakdown: breakdown,
        reason: reasons.join(' · '),
      });
    }

    // 3. Subjects with due flashcards (weighted by due card backlog + exam proximity)
    for (const subj of ws.subjects || []) {
      const dueCount = (ws.flashcards || []).filter(
        (c) => c.subjectId === subj.id && c.dueAt <= nowTs
      ).length;
      if (dueCount > 0) {
        const breakdown: Record<string, number> = {
          dueFlashcards: Math.min(40, 10 + dueCount * 2),
        };
        const reasons = [`${dueCount} due flashcard${dueCount === 1 ? '' : 's'}`];
        const exam = examBoostFor(subj.id);
        if (exam.boost > 0) {
          breakdown.examProximity = exam.boost;
          if (exam.label) reasons.push(exam.label);
        }
        const total = Object.values(breakdown).reduce((acc, v) => acc + v, 0);
        priorityItems.push({
          title: `${subj.name} Flashcards (${dueCount} due)`,
          kind: 'flashcards',
          subjectId: subj.id,
          priorityScore: total,
          scoreBreakdown: breakdown,
          reason: reasons.join(' · '),
        });
      }
    }

    // Sort deterministically by priorityScore desc, then title asc for reproducible ordering
    priorityItems.sort(
      (a, b) => b.priorityScore - a.priorityScore || a.title.localeCompare(b.title)
    );

    const proposals: Array<{
      date: string;
      startTime: string;
      durationMins: number;
      title: string;
      kind: CalendarStudyBlock['kind'];
      subjectId?: string;
      topicId?: string;
      todoId?: string;
      priorityScore: number;
      scoreBreakdown: Record<string, number>;
      reason: string;
    }> = [];
    const conflicts: string[] = [];
    const syntheticBlocks = [...existingBlocks];

    let itemIdx = 0;
    for (let dayOffset = 0; dayOffset < args.days && itemIdx < priorityItems.length; dayOffset += 1) {
      const date = addDaysIso(referenceDate, dayOffset);
      const monIdx = isoWeekdayIndexMon0(date);
      const availHrs = Number(prefs.availHours?.[monIdx] ?? (monIdx >= 5 ? 4 : 2));
      const maxMins = Math.max(0, Math.round(availHrs * 60));
      if (maxMins < args.sessionMins) continue;

      const baseStart = parseTimeMins(monIdx >= 5 ? prefs.weekendStart : prefs.weekdayStart);
      let cursor = baseStart >= 0 ? baseStart : 16 * 60 + 30;
      let scheduledMins = 0;

      while (scheduledMins + args.sessionMins <= maxMins && cursor + args.sessionMins <= 22 * 60 && itemIdx < priorityItems.length) {
        const overlaps = findOverlappingBlocks(syntheticBlocks, date, cursor, args.sessionMins);
        if (overlaps.length > 0) {
          const maxEnd = Math.max(...overlaps.map((o) => blockRange(o)?.end ?? cursor + 30));
          cursor = Math.max(cursor + 15, maxEnd + 10);
          continue;
        }
        const item = priorityItems[itemIdx++];
        const startTime = formatMinsToTime(cursor);
        proposals.push({
          date,
          startTime,
          durationMins: args.sessionMins,
          title: item.title,
          kind: item.kind,
          ...(item.subjectId ? { subjectId: item.subjectId } : {}),
          ...(item.topicId ? { topicId: item.topicId } : {}),
          ...(item.todoId ? { todoId: item.todoId } : {}),
          priorityScore: item.priorityScore,
          scoreBreakdown: item.scoreBreakdown,
          reason: item.reason,
        });
        syntheticBlocks.push({
          id: `proposal_${itemIdx}`,
          date,
          startTime,
          durationMins: args.sessionMins,
          title: item.title,
          kind: item.kind,
          done: false,
        });
        scheduledMins += args.sessionMins;
        cursor += args.sessionMins + 10;
      }
    }

    if (itemIdx < priorityItems.length) {
      conflicts.push(
        `${priorityItems.length - itemIdx} priority item(s) could not fit inside your available hours without overlapping existing blocks.`
      );
    }

    return {
      ok: true,
      summary: `Proposed ${proposals.length} conflict-free, priority-ranked revision session${proposals.length === 1 ? '' : 's'}`,
      data: {
        startDate: referenceDate,
        days: args.days,
        sessionMins: args.sessionMins,
        proposedSessions: proposals,
        unscheduledCount: Math.max(0, priorityItems.length - itemIdx),
        conflicts,
        note: 'Proposal only — nothing has been added to your calendar. Ask to schedule specific slots via create_calendar_block for approval.',
      },
    };
  },
};

export function registerPlannerCalendarTools(registry: AgentToolRegistry): void {
  registry.register(listTasksTool);
  registry.register(createTaskTool);
  registry.register(updateTaskTool);
  registry.register(deleteTaskTool);
  registry.register(listCalendarBlocksTool);
  registry.register(createCalendarBlockTool);
  registry.register(updateCalendarBlockTool);
  registry.register(deleteCalendarBlockTool);
  registry.register(proposeRevisionScheduleTool);
}
