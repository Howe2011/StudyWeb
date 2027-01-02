/**
 * Shared canonical synchronization layer for Planner tasks and Calendar entries.
 *
 * Core invariants:
 * 1. `TodoTaskItem` is the single canonical task record across Planner, Calendar, and Home.
 * 2. Deadlines (`dueDate`) and scheduling (`calendarDate`) are strictly separate:
 *    - `calendarDate === undefined`: legacy compatibility — falls back to `dueDate`.
 *    - `calendarDate === 'YYYY-MM-DD'`: explicitly scheduled on that date.
 *    - `calendarDate === null`: explicitly unscheduled from Calendar without deleting the task.
 * 3. Newly created tasks have NO invented startTime, NO invented durationMins, NO invented
 *    17:00 or 45m defaults. `estMins` (estimated effort) stays separate from scheduled duration.
 * 4. A task can have at most ONE linked `CalendarStudyBlock` (`todoId`).
 * 5. Moving a linked block updates `calendarDate` and block `date`, NEVER `dueDate`.
 * 6. Removing a linked block unschedules the task (`calendarDate: null`) without deleting it.
 * 7. Deleting a task removes its linked block(s).
 */

import {
  isExamCalendarBlock,
  isExamOrTestTask,
  normalizePlannerGroups,
  resolveTaskGroupInfo,
} from './plannerGroups.ts';
import type {
  CalendarStudyBlock,
  PlannerGroupItem,
  StudySubject,
  TodoStepItem,
  TodoTaskItem,
  WorkspaceData,
} from '../types.ts';

export const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const TIME_HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function isValidIsoDate(value: unknown): value is string {
  return typeof value === 'string' && ISO_DATE_RE.test(value.trim());
}

export function isValidTimeHHMM(value: unknown): value is string {
  return typeof value === 'string' && TIME_HHMM_RE.test(value.trim());
}

/**
 * Generates a deterministic unique ID without relying on React/browser-only APIs.
 */
function makeSyncId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

/**
 * Resolves the effective Calendar date for a task:
 * - `null`: explicitly unscheduled (never falls back to `dueDate`)
 * - valid `YYYY-MM-DD`: explicit `calendarDate`
 * - `undefined`: legacy fallback to `dueDate` if it is a valid `YYYY-MM-DD`
 */
export function resolveEffectiveCalendarDate(
  task: Pick<TodoTaskItem, 'dueDate' | 'calendarDate'>
): string | null {
  if (task.calendarDate === null) return null;
  if (typeof task.calendarDate === 'string') {
    const trimmed = task.calendarDate.trim();
    return isValidIsoDate(trimmed) ? trimmed : null;
  }
  const fallback = typeof task.dueDate === 'string' ? task.dueDate.trim() : '';
  return isValidIsoDate(fallback) ? fallback : null;
}

/**
 * Returns the single canonical linked `CalendarStudyBlock` for a task ID, if any.
 */
export function getLinkedBlockForTodo(
  blocks: readonly CalendarStudyBlock[],
  todoId: string
): CalendarStudyBlock | undefined {
  if (!todoId) return undefined;
  return blocks.find((b) => b.todoId === todoId);
}

/**
 * Builds a map of `todoId -> CalendarStudyBlock`, keeping only the first block per `todoId`.
 */
export function buildLinkedBlockMap(
  blocks: readonly CalendarStudyBlock[]
): Map<string, CalendarStudyBlock> {
  const map = new Map<string, CalendarStudyBlock>();
  for (const blk of blocks) {
    if (blk.todoId && !map.has(blk.todoId)) {
      map.set(blk.todoId, blk);
    }
  }
  return map;
}

/**
 * Enforces the invariant that a single `todoId` cannot have multiple linked blocks.
 * Keeps the first (preferring manual over auto-planned if duplicated).
 */
export function deduplicateLinkedCalendarBlocks(
  blocks: readonly CalendarStudyBlock[]
): CalendarStudyBlock[] {
  const chosenByTodo = new Map<string, CalendarStudyBlock>();
  for (const blk of blocks) {
    if (!blk.todoId) continue;
    const existing = chosenByTodo.get(blk.todoId);
    if (!existing) {
      chosenByTodo.set(blk.todoId, blk);
    } else if (!existing.manual && blk.manual) {
      chosenByTodo.set(blk.todoId, blk);
    }
  }
  const seenTodoIds = new Set<string>();
  const out: CalendarStudyBlock[] = [];
  for (const blk of blocks) {
    if (!blk.todoId) {
      out.push(blk);
      continue;
    }
    if (seenTodoIds.has(blk.todoId)) continue;
    const chosen = chosenByTodo.get(blk.todoId);
    if (chosen && chosen.id === blk.id) {
      seenTodoIds.add(blk.todoId);
      out.push(blk);
    }
  }
  return out;
}

export interface CreateCanonicalTaskInput {
  id?: string;
  title: string;
  subjectId?: string;
  topicId?: string;
  subjectOnly?: boolean;
  dueDate?: string;
  calendarDate?: string | null;
  priority?: 0 | 1 | 2 | 3;
  done?: boolean;
  category?: string;
  starred?: boolean;
  addedToday?: string;
  tags?: string[];
  estMins?: number;
  repeat?: '' | 'daily' | 'weekdays' | 'weekly' | 'monthly';
  steps?: TodoStepItem[];
  note?: string;
  createdAt?: string;
}

/**
 * Creates a canonical `TodoTaskItem` with strictly optional timing:
 * - Never invents a start time (`17:00`) or scheduled duration (`45` min).
 * - Keeps `estMins` strictly as estimated effort.
 */
export function createCanonicalTask(input: CreateCanonicalTaskInput): TodoTaskItem {
  const dueDate = input.dueDate && isValidIsoDate(input.dueDate) ? input.dueDate.trim() : '';
  const hasExplicitCalendarDate = input.calendarDate !== undefined;
  const calendarDate: string | null | undefined = hasExplicitCalendarDate
    ? input.calendarDate === null
      ? null
      : isValidIsoDate(input.calendarDate)
      ? input.calendarDate.trim()
      : null
    : undefined;

  const task: TodoTaskItem = {
    id: input.id || makeSyncId('todo'),
    title: input.title.trim(),
    ...(input.subjectId ? { subjectId: input.subjectId } : {}),
    ...(input.topicId ? { topicId: input.topicId } : {}),
    ...(input.subjectOnly ? { subjectOnly: true } : {}),
    dueDate,
    ...(hasExplicitCalendarDate ? { calendarDate } : {}),
    priority: input.priority ?? 0,
    done: Boolean(input.done),
    ...(input.category ? { category: input.category } : {}),
    ...(input.starred !== undefined ? { starred: input.starred } : {}),
    ...(input.addedToday !== undefined ? { addedToday: input.addedToday } : {}),
    ...(input.tags ? { tags: input.tags } : {}),
    ...(typeof input.estMins === 'number' && Number.isFinite(input.estMins) && input.estMins > 0
      ? { estMins: Math.round(input.estMins) }
      : {}),
    ...(input.repeat !== undefined ? { repeat: input.repeat } : {}),
    ...(input.steps ? { steps: input.steps } : {}),
    ...(input.note !== undefined ? { note: input.note } : {}),
    createdAt: input.createdAt || new Date().toISOString(),
  };

  return task;
}

function buildLinkedBlockForTask(
  task: TodoTaskItem,
  dateIso: string,
  startTime: string,
  durationMins: number,
  plannerGroups?: PlannerGroupItem[],
  subjects?: StudySubject[],
  existingId?: string
): CalendarStudyBlock {
  const isExam = isExamOrTestTask(task);
  const subj = task.subjectId && subjects ? subjects.find((s) => s.id === task.subjectId) : undefined;
  const grp = resolveTaskGroupInfo(task, plannerGroups, subj);
  return {
    id: existingId || makeSyncId('blk'),
    date: dateIso,
    startTime,
    durationMins: Math.max(5, Math.min(720, Math.round(durationMins))),
    title: task.title,
    ...(task.subjectId ? { subjectId: task.subjectId } : {}),
    ...(task.topicId ? { topicId: task.topicId } : {}),
    groupId: isExam ? 'exam' : grp.id,
    todoId: task.id,
    kind: isExam ? 'exam' : 'revision',
    done: task.done,
    manual: true,
  };
}

export interface ScheduleTaskParams {
  todoId: string;
  date: string;
  /**
   * When false (default), schedules as a date-only task: sets `calendarDate = date`
   * and removes any timed block — NO invented startTime or duration.
   * When true, requires explicit `startTime` and `durationMins`.
   */
  timed?: boolean;
  startTime?: string;
  durationMins?: number;
}

/**
 * Schedules or reschedules a task on Calendar WITHOUT altering `dueDate`.
 * Enforces the single-block-per-`todoId` invariant.
 */
export function scheduleTaskOnCalendar(
  ws: WorkspaceData,
  params: ScheduleTaskParams
): WorkspaceData {
  if (!isValidIsoDate(params.date)) return ws;
  const target = (ws.todos || []).find((t) => t.id === params.todoId);
  if (!target) return ws;

  const dateIso = params.date.trim();
  const nextTodos = ws.todos.map((t) =>
    t.id === params.todoId ? { ...t, calendarDate: dateIso } : t
  );

  // Date-only scheduling: remove any linked timed block and rely on canonical TodoTaskItem
  if (!params.timed) {
    const nextBlocks = (ws.calendarBlocks || []).filter((b) => b.todoId !== params.todoId);
    return {
      ...ws,
      todos: nextTodos,
      calendarBlocks: nextBlocks,
      updatedAt: new Date().toISOString(),
    };
  }

  // Timed scheduling requires explicit valid startTime and durationMins
  if (
    !isValidTimeHHMM(params.startTime) ||
    typeof params.durationMins !== 'number' ||
    !Number.isFinite(params.durationMins) ||
    params.durationMins < 5
  ) {
    throw new Error('Timed calendar scheduling requires an explicit valid startTime (HH:mm) and durationMins (>= 5).');
  }

  const startTime = params.startTime.trim();
  const durationMins = Math.round(params.durationMins);
  const existing = getLinkedBlockForTodo(ws.calendarBlocks || [], params.todoId);
  const updatedTask = nextTodos.find((t) => t.id === params.todoId)!;
  const nextBlock = buildLinkedBlockForTask(
    updatedTask,
    dateIso,
    startTime,
    durationMins,
    normalizePlannerGroups(ws.plannerGroups),
    ws.subjects,
    existing?.id
  );

  const withoutTaskBlocks = (ws.calendarBlocks || []).filter((b) => b.todoId !== params.todoId);
  const nextBlocks = existing
    ? deduplicateLinkedCalendarBlocks(
        ws.calendarBlocks.map((b) => (b.id === existing.id ? nextBlock : b)).filter(
          (b) => b.todoId !== params.todoId || b.id === existing.id
        )
      )
    : [...withoutTaskBlocks, nextBlock];

  return {
    ...ws,
    todos: nextTodos,
    calendarBlocks: nextBlocks,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Unschedules a task from Calendar (`calendarDate: null`) and removes any linked block,
 * WITHOUT deleting the task from Planner and WITHOUT altering `dueDate`.
 */
export function unscheduleTaskFromCalendar(ws: WorkspaceData, todoId: string): WorkspaceData {
  const exists = (ws.todos || []).some((t) => t.id === todoId);
  const nextBlocks = (ws.calendarBlocks || []).filter((b) => b.todoId !== todoId);
  if (!exists) {
    return nextBlocks.length === (ws.calendarBlocks || []).length
      ? ws
      : { ...ws, calendarBlocks: nextBlocks, updatedAt: new Date().toISOString() };
  }
  return {
    ...ws,
    todos: ws.todos.map((t) => (t.id === todoId ? { ...t, calendarDate: null } : t)),
    calendarBlocks: nextBlocks,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Moves/updates a `CalendarStudyBlock`. If linked to a task (`todoId`), syncs
 * `title`, `subjectId`, `category`/`groupId`, `done`, and `calendarDate` (= block `date`).
 * NEVER alters the task's `dueDate` deadline or `estMins` effort estimate.
 */
export function moveOrUpdateCalendarBlock(
  ws: WorkspaceData,
  blockId: string,
  patch: Partial<CalendarStudyBlock>
): WorkspaceData {
  const existing = (ws.calendarBlocks || []).find((b) => b.id === blockId);
  if (!existing) return ws;

  const nextBlock: CalendarStudyBlock = {
    ...existing,
    ...patch,
    kind: isExamCalendarBlock(existing) ? 'exam' : patch.kind ?? existing.kind,
    manual: patch.manual ?? true,
  };

  const nextBlocks = deduplicateLinkedCalendarBlocks(
    (ws.calendarBlocks || []).map((b) => (b.id === blockId ? nextBlock : b))
  );

  let nextTodos = ws.todos || [];
  if (nextBlock.todoId) {
    const todayStr = new Date().toISOString().slice(0, 10);
    nextTodos = nextTodos.map((t) => {
      if (t.id !== nextBlock.todoId) return t;
      return {
        ...t,
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        ...(patch.subjectId !== undefined ? { subjectId: patch.subjectId } : {}),
        ...(patch.groupId !== undefined ? { category: patch.groupId } : {}),
        ...(patch.date !== undefined && isValidIsoDate(patch.date)
          ? { calendarDate: patch.date }
          : {}),
        ...(patch.done !== undefined
          ? { done: patch.done, doneAt: patch.done ? todayStr : undefined }
          : {}),
      };
    });
  }

  return {
    ...ws,
    todos: nextTodos,
    calendarBlocks: nextBlocks,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Updates a canonical `TodoTaskItem` and propagates safe metadata to any linked block:
 * - Syncs `title`, `subjectId`, `category`/`groupId`, `kind` (exam vs revision), and `done`.
 * - Syncs `calendarDate` to block `date` ONLY when `calendarDate` is explicitly patched.
 * - Changing `dueDate` does NOT move a linked block or overwrite an explicit `calendarDate`.
 * - Changing `estMins` does NOT overwrite a linked block's scheduled `durationMins`.
 * - Setting `calendarDate: null` removes any linked block cleanly without deleting the task.
 */
export function updateCanonicalTask(
  ws: WorkspaceData,
  todoId: string,
  patch: Partial<TodoTaskItem>
): WorkspaceData {
  const existing = (ws.todos || []).find((t) => t.id === todoId);
  if (!existing) return ws;

  const updatedTask: TodoTaskItem = { ...existing, ...patch };
  const nextTodos = ws.todos.map((t) => (t.id === todoId ? updatedTask : t));

  // Explicit unschedule clears any linked block
  if (patch.calendarDate === null) {
    return {
      ...ws,
      todos: nextTodos,
      calendarBlocks: (ws.calendarBlocks || []).filter((b) => b.todoId !== todoId),
      updatedAt: new Date().toISOString(),
    };
  }

  const plannerGroups = normalizePlannerGroups(ws.plannerGroups);
  const subj = updatedTask.subjectId
    ? ws.subjects.find((s) => s.id === updatedTask.subjectId)
    : undefined;
  const grp = resolveTaskGroupInfo(updatedTask, plannerGroups, subj);
  const isExam = isExamOrTestTask(updatedTask);

  const explicitCalDate =
    patch.calendarDate !== undefined && isValidIsoDate(patch.calendarDate)
      ? patch.calendarDate.trim()
      : undefined;

  const nextBlocks = deduplicateLinkedCalendarBlocks(
    (ws.calendarBlocks || []).map((b) => {
      if (b.todoId !== todoId) return b;
      return {
        ...b,
        title: updatedTask.title,
        subjectId: updatedTask.subjectId,
        topicId: updatedTask.topicId,
        groupId: isExam ? 'exam' : grp.id,
        kind: isExam ? ('exam' as const) : b.kind === 'exam' ? ('revision' as const) : b.kind,
        done: updatedTask.done,
        ...(explicitCalDate ? { date: explicitCalDate } : {}),
      };
    })
  );

  return {
    ...ws,
    todos: nextTodos,
    calendarBlocks: nextBlocks,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Deletes a canonical `TodoTaskItem` and removes all linked `CalendarStudyBlock` entries.
 */
export function deleteCanonicalTask(ws: WorkspaceData, todoId: string): WorkspaceData {
  return {
    ...ws,
    todos: (ws.todos || []).filter((t) => t.id !== todoId),
    calendarBlocks: (ws.calendarBlocks || []).filter((b) => b.todoId !== todoId),
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Deletes a `CalendarStudyBlock`. If linked to a task (`todoId`), unschedules that task
 * (`calendarDate: null`) WITHOUT deleting the task from Planner!
 */
export function removeCalendarBlockAndUnscheduleTask(
  ws: WorkspaceData,
  blockId: string
): WorkspaceData {
  const target = (ws.calendarBlocks || []).find((b) => b.id === blockId);
  if (!target) return ws;
  const nextBlocks = (ws.calendarBlocks || []).filter((b) => b.id !== blockId);
  const nextTodos = target.todoId
    ? (ws.todos || []).map((t) =>
        t.id === target.todoId ? { ...t, calendarDate: null } : t
      )
    : ws.todos;
  return {
    ...ws,
    todos: nextTodos,
    calendarBlocks: nextBlocks,
    updatedAt: new Date().toISOString(),
  };
}

export interface CalendarDateItems {
  timedBlocks: CalendarStudyBlock[];
  dateOnlyTasks: TodoTaskItem[];
}

/**
 * Computes deduplicated timed blocks and date-only tasks for a specific date.
 * Never double-renders a task that already has a linked `CalendarStudyBlock` on any date.
 */
export function getCalendarItemsForDate(
  todos: readonly TodoTaskItem[],
  calendarBlocks: readonly CalendarStudyBlock[],
  dateIso: string,
  dayExams?: ReadonlyArray<{ subjectId?: string; title?: string; displayLabel?: string }>
): CalendarDateItems {
  const dedupedBlocks = deduplicateLinkedCalendarBlocks(calendarBlocks);
  const linkedTodoIds = new Set<string>();
  const timedBlocks: CalendarStudyBlock[] = [];

  for (const b of dedupedBlocks) {
    if (b.todoId) linkedTodoIds.add(b.todoId);
    if (b.date !== dateIso) continue;
    if (isExamCalendarBlock(b)) continue;
    timedBlocks.push(b);
  }
  timedBlocks.sort((a, b) => a.startTime.localeCompare(b.startTime));

  const dateOnlyTasks: TodoTaskItem[] = [];
  for (const t of todos) {
    if (t.subjectOnly) continue;
    if (linkedTodoIds.has(t.id)) continue;
    if (resolveEffectiveCalendarDate(t) !== dateIso) continue;
    if (dayExams && dayExams.length > 0 && isExamOrTestTask(t)) {
      const normTitle = t.title.toLowerCase().trim();
      const matchesExam = dayExams.some(
        (ex) =>
          (t.subjectId && ex.subjectId === t.subjectId) ||
          (ex.title || '').toLowerCase().trim() === normTitle ||
          (ex.displayLabel || '').toLowerCase().trim() === normTitle
      );
      if (matchesExam) continue;
    }
    dateOnlyTasks.push(t);
  }
  dateOnlyTasks.sort((a, b) => Number(a.done) - Number(b.done) || b.priority - a.priority);

  return { timedBlocks, dateOnlyTasks };
}

/**
 * Checks whether a task is overdue relative to `todayStr` based strictly on its `dueDate`.
 */
export function isTaskOverdue(task: Pick<TodoTaskItem, 'dueDate' | 'done'>, todayStr: string): boolean {
  return !task.done && isValidIsoDate(task.dueDate) && task.dueDate < todayStr;
}

/**
 * Checks whether a task should appear in a "Today" view (due today, overdue, scheduled today, or explicitly added today).
 */
export function isTaskActiveForToday(
  task: Pick<TodoTaskItem, 'dueDate' | 'calendarDate' | 'addedToday' | 'done' | 'doneAt' | 'subjectOnly'>,
  todayStr: string
): boolean {
  if (task.subjectOnly) return false;
  const effCal = resolveEffectiveCalendarDate(task);
  if (task.done) {
    return (
      task.dueDate === todayStr ||
      effCal === todayStr ||
      task.addedToday === todayStr ||
      (task.doneAt || '').slice(0, 10) === todayStr
    );
  }
  return (
    effCal === todayStr ||
    task.addedToday === todayStr ||
    (isValidIsoDate(task.dueDate) && task.dueDate <= todayStr)
  );
}

function isoDayDiff(fromIso: string, toIso: string): number {
  const a = new Date(`${fromIso}T12:00:00`).getTime();
  const b = new Date(`${toIso}T12:00:00`).getTime();
  return Math.round((b - a) / (24 * 3600 * 1000));
}

function isoDowMon0(iso: string): number {
  return (new Date(`${iso}T12:00:00`).getDay() + 6) % 7;
}

const PLANNER_PRIORITY_LABELS: Record<0 | 1 | 2 | 3, string> = {
  0: 'No priority',
  1: 'Low',
  2: 'Medium',
  3: 'High',
};

export function filterPlannerTasks(params: {
  todos: readonly TodoTaskItem[];
  viewFilter: string;
  showCompletedTasks: boolean;
  plannerGroups: readonly PlannerGroupItem[];
  searchQ: string;
  subjFilter: string;
  priFilter: string;
  dueFilter: string;
  sortMode: 'due' | 'pri' | 'new' | 'az';
  todayStr: string;
}): TodoTaskItem[] {
  const q = params.searchQ.trim().toLowerCase();
  return params.todos
    .filter((t) => {
      if (params.viewFilter === 'done') {
        if (!t.done) return false;
      } else {
        if (t.done && !(params.showCompletedTasks && params.viewFilter === 'all' && params.dueFilter === '')) {
          return false;
        }
        if (t.done && !params.showCompletedTasks) return false;
        if (t.done && params.viewFilter !== 'all') return false;
        if (params.viewFilter === 'star' && !t.starred) return false;
        if (
          params.viewFilter === 'today' &&
          !(
            t.addedToday === params.todayStr ||
            t.dueDate === params.todayStr ||
            resolveEffectiveCalendarDate(t) === params.todayStr
          )
        ) {
          return false;
        }
        if (params.viewFilter.startsWith('g:')) {
          const targetGroupId = params.viewFilter.slice(2);
          const info = resolveTaskGroupInfo(t, [...params.plannerGroups]);
          if (info.id !== targetGroupId) return false;
        }
      }
      if (q && !(t.title + ' ' + (t.note || '')).toLowerCase().includes(q)) return false;
      if (params.subjFilter && (t.subjectId || '') !== params.subjFilter) return false;
      if (params.priFilter !== '' && String(t.priority) !== params.priFilter) return false;
      if (params.dueFilter) {
        const diff = t.dueDate ? isoDayDiff(params.todayStr, t.dueDate) : null;
        if (params.dueFilter === 'over' && (t.done || !(diff !== null && diff < 0))) return false;
        if (params.dueFilter === 'today' && diff !== 0) return false;
        if (params.dueFilter === 'week' && !(diff !== null && diff >= 0 && diff <= 7)) return false;
        if (params.dueFilter === 'none' && Boolean(t.dueDate)) return false;
      }
      return true;
    })
    .sort((a, b) => {
      const da = a.dueDate || '9999';
      const db = b.dueDate || '9999';
      if (params.sortMode === 'az') return a.title.localeCompare(b.title);
      if (params.sortMode === 'new') return b.createdAt.localeCompare(a.createdAt);
      if (params.sortMode === 'pri') return b.priority - a.priority || da.localeCompare(db);
      return da.localeCompare(db) || b.priority - a.priority;
    });
}

export function groupPlannerTasks(params: {
  filteredTodos: readonly TodoTaskItem[];
  groupMode: 'due' | 'cat' | 'sub' | 'pri' | 'none';
  viewFilter: string;
  todayStr: string;
  subjById: ReadonlyMap<string, StudySubject>;
  plannerGroups: readonly PlannerGroupItem[];
}): Array<[string, TodoTaskItem[]]> {
  if (params.groupMode === 'none' || params.viewFilter === 'done') {
    return [['Tasks', [...params.filteredTodos]]];
  }
  const groups = new Map<string, TodoTaskItem[]>();
  const addToGroup = (label: string, item: TodoTaskItem) => {
    const list = groups.get(label) || [];
    list.push(item);
    groups.set(label, list);
  };

  for (const t of params.filteredTodos) {
    if (params.groupMode === 'due') {
      if (t.done) {
        addToGroup('Completed', t);
      } else if (!t.dueDate) {
        addToGroup('No date', t);
      } else {
        const diff = isoDayDiff(params.todayStr, t.dueDate);
        if (diff < 0) addToGroup('Overdue', t);
        else if (diff === 0) addToGroup('Today', t);
        else if (diff === 1) addToGroup('Tomorrow', t);
        else if (diff <= 6 - isoDowMon0(params.todayStr)) addToGroup('This week', t);
        else addToGroup('Later', t);
      }
    } else if (params.groupMode === 'cat') {
      const info = resolveTaskGroupInfo(t, [...params.plannerGroups]);
      addToGroup(info.name, t);
    } else if (params.groupMode === 'sub') {
      const s = t.subjectId ? params.subjById.get(t.subjectId) : undefined;
      addToGroup(s?.name || 'No subject', t);
    } else if (params.groupMode === 'pri') {
      addToGroup(PLANNER_PRIORITY_LABELS[t.priority], t);
    }
  }

  const orderHint: Record<string, string[]> = {
    due: ['Overdue', 'Today', 'Tomorrow', 'This week', 'Later', 'No date', 'Completed'],
    cat: ['Exam', ...params.plannerGroups.map((g) => g.name)],
    pri: ['High', 'Medium', 'Low', 'No priority'],
  };
  const order = orderHint[params.groupMode];
  if (!order) return Array.from(groups.entries());
  const out: Array<[string, TodoTaskItem[]]> = [];
  order.forEach((lbl) => {
    const list = groups.get(lbl);
    if (list) out.push([lbl, list]);
  });
  groups.forEach((list, lbl) => {
    if (!order.includes(lbl)) out.push([lbl, list]);
  });
  return out;
}

