import { FormEvent, useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  Brain,
  CalendarDays,
  CalendarPlus,
  Check,
  CheckSquare,
  Flag,
  Palette,
  Play,
  Plus,
  SlidersHorizontal,
  Star,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import type { AppNavigateFn } from '../app/navigation';
import { getVisibleNoteTopics, normalizeSubjectRef, UNCATEGORIZED_SUBJECT_ID } from '../domain/resources';
import {
  buildLinkedBlockMap,
  createCanonicalTask,
  deleteCanonicalTask,
  isValidIsoDate,
  isValidTimeHHMM,
  resolveEffectiveCalendarDate,
  scheduleTaskOnCalendar,
  unscheduleTaskFromCalendar,
  updateCanonicalTask,
} from '../lib/plannerCalendarSync';
import {
  EXAM_GROUP_STYLE,
  isExamOrTestTask,
  isExamTitle,
  normalizePlannerGroups,
  PLANNER_GROUP_SWATCHES,
  resolveTaskGroupInfo,
  sanitizeHexColor,
} from '../lib/plannerGroups';
import { makeId } from '../lib/workspaceStore';
import {
  CalendarStudyBlock,
  PlannerGroupItem,
  StudySubject,
  TodoTaskItem,
  WorkspaceData,
} from '../types';

interface PlannerViewProps {
  workspace: WorkspaceData;
  onUpdateWorkspace: (updater: (prev: WorkspaceData) => WorkspaceData) => void;
  onStartStudySession?: (subjectName?: string) => void;
  onOpenCalendar?: (dateIso?: string) => void;
  onNavigate?: AppNavigateFn;
  sidebarOpen?: boolean;
}

type TodoViewFilter = 'all' | 'star' | 'today' | 'done' | string; // `g:<groupId>` or `'g:exam'`
type TodoGroupMode = 'due' | 'cat' | 'sub' | 'pri' | 'none';
type TodoSortMode = 'due' | 'pri' | 'new' | 'az';

const PRI_LABELS: Record<0 | 1 | 2 | 3, string> = {
  0: 'No priority',
  1: 'Low',
  2: 'Medium',
  3: 'High',
};

const SUBJ_ALIASES: Record<string, string> = {
  chem: 'chemistry',
  bio: 'biology',
  phys: 'physics',
  cs: 'computer',
  comp: 'computer',
  geo: 'geography',
  math: 'maths',
  eng: 'english',
  hist: 'history',
  fr: 'french',
  sp: 'spanish',
};

function getLocalTodayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate()
  ).padStart(2, '0')}`;
}

function addDaysIso(baseIso: string, days: number): string {
  const dt = new Date(`${baseIso}T12:00:00`);
  dt.setDate(dt.getDate() + days);
  return dt.toISOString().slice(0, 10);
}

function dowMon0(iso: string): number {
  return (new Date(`${iso}T12:00:00`).getDay() + 6) % 7;
}

function dayDiff(fromIso: string, toIso: string): number {
  const a = new Date(`${fromIso}T12:00:00`).getTime();
  const b = new Date(`${toIso}T12:00:00`).getTime();
  return Math.round((b - a) / (24 * 3600 * 1000));
}

function formatShortDate(iso: string): string {
  return new Date(`${iso}T12:00:00`).toLocaleDateString('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  });
}

function parseSmartTodo(
  raw: string,
  todayStr: string,
  subjects: StudySubject[],
  groups: PlannerGroupItem[]
): {
  title: string;
  dueDate: string;
  priority: 0 | 1 | 2 | 3;
  tags: string[];
  estMins: number;
  category: string;
  subjectId?: string;
} {
  let r = ` ${raw} `;
  let dueDate = '';
  let priority: 0 | 1 | 2 | 3 = 0;

  const bangMatch = r.match(/(!{1,3})(?=\s)/);
  if (bangMatch) {
    priority = Math.min(3, bangMatch[1].length) as 1 | 2 | 3;
    r = r.replace(bangMatch[0], ' ');
  }
  if (/\b(urgent|asap)\b/i.test(r)) priority = 3;

  const tags: string[] = [];
  r = r.replace(/(^|\s)#([\w-]+)/g, (_full, _sp, tag) => {
    tags.push(String(tag).toLowerCase());
    return ' ';
  });

  let estMins = 0;
  const estMatch = r.match(/\s~(\d+)\s?(h|hr|m|min)?(?=\s)/i);
  if (estMatch) {
    estMins = Number(estMatch[1]) * (/^h/i.test(estMatch[2] || '') ? 60 : 1);
    r = r.replace(estMatch[0], ' ');
  }

  const WD =
    'monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tues|tue|wed|thurs|thu|fri|sat|sun';
  const todayMatch = r.match(/\s(?:on |by |due )?(today|tonight)\s/i);
  const tmrMatch = r.match(/\s(?:on |by |due )?(tomorrow|tmrw|tmr)\s/i);
  const inDaysMatch = r.match(/\sin (\d+) days?\s/i);
  const nextWkMatch = r.match(/\s(?:by |due )?next week\s/i);
  const wdMatch = r.match(new RegExp(`\\s(?:(?:on|by|due|next|this) )?(${WD})\\s`, 'i'));

  if (todayMatch) {
    dueDate = todayStr;
    r = r.replace(todayMatch[0], ' ');
  } else if (tmrMatch) {
    dueDate = addDaysIso(todayStr, 1);
    r = r.replace(tmrMatch[0], ' ');
  } else if (inDaysMatch) {
    dueDate = addDaysIso(todayStr, Number(inDaysMatch[1]));
    r = r.replace(inDaysMatch[0], ' ');
  } else if (nextWkMatch) {
    dueDate = addDaysIso(todayStr, 7 - dowMon0(todayStr));
    r = r.replace(nextWkMatch[0], ' ');
  } else if (wdMatch) {
    const idx = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].indexOf(
      wdMatch[1].slice(0, 3).toLowerCase()
    );
    const delta = (idx - dowMon0(todayStr) + 7) % 7;
    dueDate = addDaysIso(todayStr, delta || 7);
    r = r.replace(wdMatch[0], ' ');
  }

  const lower = raw.toLowerCase();
  const words: string[] = lower.match(/[a-z0-9]+/g) || [];
  let category = 'oth';
  if (isExamTitle(raw)) {
    category = 'exam';
  } else if (
    words.some((w) =>
      [
        'hw',
        'homework',
        'assignment',
        'worksheet',
        'handin',
        'essay',
        'coursework',
        'project',
      ].includes(w)
    )
  ) {
    category = groups.find((g) => g.id === 'hw')?.id || groups[0]?.id || 'hw';
  } else {
    const customMatched = groups.find(
      (g) => g.name.length >= 3 && words.includes(g.name.toLowerCase())
    );
    if (customMatched) category = customMatched.id;
  }

  let subjectId: string | undefined;
  for (const tok of lower.match(/[a-z]+/g) || []) {
    const key = SUBJ_ALIASES[tok] || tok;
    if (key.length < 4) continue;
    const found = subjects.find((s) => s.name.toLowerCase().includes(key));
    if (found) {
      subjectId = found.id;
      break;
    }
  }

  const title =
    r
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/\s+(on|by|due|for|at)$/i, '') || raw.trim();

  return { title, dueDate, priority, tags, estMins, category, subjectId };
}

export function PlannerView({
  workspace,
  onUpdateWorkspace,
  onStartStudySession,
  onOpenCalendar,
  onNavigate,
  sidebarOpen = true,
}: PlannerViewProps) {
  const linkableNotes = useMemo(() => getVisibleNoteTopics(workspace), [workspace]);
  const todayStr = useMemo(() => getLocalTodayIso(), []);
  const plannerGroups = useMemo(
    () => normalizePlannerGroups(workspace.plannerGroups),
    [workspace.plannerGroups]
  );

  // Quick add state
  const [quickInput, setQuickInput] = useState('');
  const [manualDue, setManualDue] = useState('');
  const [manualGroupId, setManualGroupId] = useState<string>('auto');
  const [addToCalendar, setAddToCalendar] = useState(false);

  const viewPrefs = workspace.plannerViewPrefs;
  const compactLayout = Boolean(viewPrefs?.compactLayout);
  const showCompletedTasks = viewPrefs?.showCompletedTasks !== false;

  // Filter & group state
  const [viewFilter, setViewFilter] = useState<TodoViewFilter>('all');
  const [showFiltersPanel, setShowFiltersPanel] = useState(false);
  const [searchQ, setSearchQ] = useState('');
  const [subjFilter, setSubjFilter] = useState('');
  const [priFilter, setPriFilter] = useState('');
  const [dueFilter, setDueFilter] = useState('');
  const [groupMode, setGroupMode] = useState<TodoGroupMode>(
    () => viewPrefs?.defaultGroupMode || 'due'
  );
  const [sortMode, setSortMode] = useState<TodoSortMode>(
    () => viewPrefs?.defaultSortMode || 'due'
  );

  useEffect(() => {
    if (viewPrefs?.defaultGroupMode) setGroupMode(viewPrefs.defaultGroupMode);
  }, [viewPrefs?.defaultGroupMode]);

  useEffect(() => {
    if (viewPrefs?.defaultSortMode) setSortMode(viewPrefs.defaultSortMode);
  }, [viewPrefs?.defaultSortMode]);

  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [newStepText, setNewStepText] = useState('');
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [undoSnapshot, setUndoSnapshot] = useState<{
    label: string;
    todos: TodoTaskItem[];
    calendarBlocks?: CalendarStudyBlock[];
  } | null>(null);

  // Groups & Colors modal state
  const [groupsModalOpen, setGroupsModalOpen] = useState(false);
  const [newGroupName, setNewGroupName] = useState('');
  const [newGroupColor, setNewGroupColor] = useState(PLANNER_GROUP_SWATCHES[2]);

  // Quick calendar schedule popover state (defaults to date-only — no invented 17:00 or 45m)
  const [scheduleTodo, setScheduleTodo] = useState<TodoTaskItem | null>(null);
  const [schedDate, setSchedDate] = useState(todayStr);
  const [schedTimed, setSchedTimed] = useState(false);
  const [schedTime, setSchedTime] = useState('');
  const [schedMins, setSchedMins] = useState('');
  const [schedError, setSchedError] = useState<string | null>(null);

  const subjById = useMemo(
    () => new Map(workspace.subjects.map((s) => [s.id, s])),
    [workspace.subjects]
  );

  const linkedBlockByTodoId = useMemo(
    () => buildLinkedBlockMap(workspace.calendarBlocks),
    [workspace.calendarBlocks]
  );

  const parsedPreview = useMemo(
    () => parseSmartTodo(quickInput, todayStr, workspace.subjects, plannerGroups),
    [quickInput, todayStr, workspace.subjects, plannerGroups]
  );

  const activeFilterCount =
    (searchQ.trim() ? 1 : 0) + (subjFilter ? 1 : 0) + (priFilter !== '' ? 1 : 0) + (dueFilter ? 1 : 0);

  const commitTodoChange = (
    label: string | null,
    updater: (todos: TodoTaskItem[]) => TodoTaskItem[]
  ) => {
    if (label) {
      setUndoSnapshot({ label, todos: workspace.todos });
    }
    onUpdateWorkspace((prev) => ({
      ...prev,
      todos: updater(prev.todos),
      updatedAt: new Date().toISOString(),
    }));
  };

  const handleAddSmartTodo = (e: FormEvent) => {
    e.preventDefault();
    if (!quickInput.trim()) return;
    const p = parsedPreview;
    const activeGroupFilter = viewFilter.startsWith('g:') ? viewFilter.slice(2) : '';
    const resolvedCategory =
      manualGroupId !== 'auto'
        ? manualGroupId
        : p.category !== 'oth'
        ? p.category
        : activeGroupFilter || 'oth';

    const dueDate = manualDue || p.dueDate || (viewFilter === 'today' ? todayStr : '');
    // Separate deadline (dueDate) from scheduling (calendarDate); date-only by default (NO invented 17:00/45m).
    const calendarDate: string | null = addToCalendar
      ? dueDate || todayStr
      : dueDate
      ? dueDate
      : null;

    const item = createCanonicalTask({
      title: p.title,
      subjectId: p.subjectId,
      dueDate,
      calendarDate,
      priority: p.priority,
      done: false,
      category: resolvedCategory,
      starred: viewFilter === 'star',
      addedToday: viewFilter === 'today' ? todayStr : '',
      tags: p.tags,
      estMins: p.estMins || undefined,
      steps: [],
      note: '',
      repeat: '',
    });

    onUpdateWorkspace((prev) => ({
      ...prev,
      todos: [item, ...prev.todos],
      updatedAt: new Date().toISOString(),
    }));
    setQuickInput('');
    setManualDue('');
    setAddToCalendar(false);
  };

  const handleToggleDone = (td: TodoTaskItem) => {
    const markingDone = !td.done;
    setUndoSnapshot(markingDone ? { label: `"${td.title}" completed`, todos: workspace.todos } : null);
    onUpdateWorkspace((prev) => {
      const synced = updateCanonicalTask(prev, td.id, {
        done: markingDone,
        doneAt: markingDone ? todayStr : undefined,
      });
      if (markingDone && td.repeat) {
        const base = td.dueDate || todayStr;
        let nextDue = base;
        if (td.repeat === 'daily') nextDue = addDaysIso(base, 1);
        else if (td.repeat === 'weekly') nextDue = addDaysIso(base, 7);
        else if (td.repeat === 'weekdays') {
          const dw = dowMon0(base);
          nextDue = addDaysIso(base, dw >= 4 ? 7 - dw : 1);
        } else if (td.repeat === 'monthly') {
          const dt = new Date(`${base}T12:00:00`);
          dt.setMonth(dt.getMonth() + 1);
          nextDue = dt.toISOString().slice(0, 10);
        }
        const repeated = createCanonicalTask({
          ...td,
          id: makeId('todo'),
          dueDate: nextDue,
          calendarDate: td.calendarDate !== undefined ? (td.calendarDate ? nextDue : null) : undefined,
          done: false,
          steps: (td.steps || []).map((st) => ({ ...st, done: false })),
        });
        return {
          ...synced,
          todos: [repeated, ...synced.todos],
          updatedAt: new Date().toISOString(),
        };
      }
      return synced;
    });
  };

  const handleUpdateTask = (id: string, patch: Partial<TodoTaskItem>) => {
    onUpdateWorkspace((prev) => updateCanonicalTask(prev, id, patch));
  };

  const autoPlannedCount = useMemo(
    () =>
      workspace.calendarBlocks.filter(
        (b) => !b.manual && !b.done && b.kind !== 'busy' && b.kind !== 'exam'
      ).length,
    [workspace.calendarBlocks]
  );

  const handleDeleteTask = (id: string) => {
    setUndoSnapshot({
      label: 'Task deleted',
      todos: workspace.todos,
      calendarBlocks: workspace.calendarBlocks,
    });
    onUpdateWorkspace((prev) => deleteCanonicalTask(prev, id));
    if (expandedId === id) setExpandedId(null);
  };

  const handleDeleteSelectedTasks = (ids: string[]) => {
    if (ids.length === 0) return;
    const idSet = new Set(ids);
    setUndoSnapshot({
      label: `Deleted ${ids.length} task${ids.length === 1 ? '' : 's'}`,
      todos: workspace.todos,
      calendarBlocks: workspace.calendarBlocks,
    });
    onUpdateWorkspace((prev) => {
      let next = prev;
      for (const id of ids) {
        next = deleteCanonicalTask(next, id);
      }
      return next;
    });
    if (expandedId && idSet.has(expandedId)) setExpandedId(null);
    setSelectedIds(new Set());
    setSelectMode(false);
  };

  const handleMarkSelectedDone = (ids: string[]) => {
    if (ids.length === 0) return;
    setUndoSnapshot({
      label: `Completed ${ids.length} task${ids.length === 1 ? '' : 's'}`,
      todos: workspace.todos,
      calendarBlocks: workspace.calendarBlocks,
    });
    onUpdateWorkspace((prev) => {
      let next = prev;
      for (const id of ids) {
        next = updateCanonicalTask(next, id, { done: true, doneAt: todayStr });
      }
      return next;
    });
    setSelectedIds(new Set());
    setSelectMode(false);
  };

  const handleClearAutoPlannedBlocks = () => {
    if (autoPlannedCount === 0) return;
    setUndoSnapshot({
      label: `Cleared ${autoPlannedCount} auto-planned session${autoPlannedCount === 1 ? '' : 's'}`,
      todos: workspace.todos,
      calendarBlocks: workspace.calendarBlocks,
    });
    onUpdateWorkspace((prev) => ({
      ...prev,
      calendarBlocks: prev.calendarBlocks.filter(
        (b) => b.manual || b.done || b.kind === 'busy' || b.kind === 'exam'
      ),
      updatedAt: new Date().toISOString(),
    }));
  };

  const handleClearCompleted = () => {
    commitTodoChange('Completed tasks cleared', (todos) => todos.filter((t) => !t.done || t.subjectOnly));
  };

  const handleUndo = () => {
    if (!undoSnapshot) return;
    const restored = undoSnapshot.todos;
    const restoredBlocks = undoSnapshot.calendarBlocks;
    setUndoSnapshot(null);
    onUpdateWorkspace((prev) => {
      const subjectOnlyNow = prev.todos.filter((t) => t.subjectOnly);
      const restoredPlanner = restored.filter((t) => !t.subjectOnly);
      return {
        ...prev,
        todos: [...restoredPlanner, ...subjectOnlyNow],
        ...(restoredBlocks ? { calendarBlocks: restoredBlocks } : {}),
        updatedAt: new Date().toISOString(),
      };
    });
  };

  // Custom group management
  const handleCreateGroup = (e: FormEvent) => {
    e.preventDefault();
    const clean = newGroupName.trim().slice(0, 32);
    if (!clean) return;
    if (clean.toLowerCase() === 'exam' || clean.toLowerCase() === 'exams') return;
    const created: PlannerGroupItem = {
      id: makeId('grp'),
      name: clean,
      color: sanitizeHexColor(newGroupColor),
    };
    onUpdateWorkspace((prev) => ({
      ...prev,
      plannerGroups: [...normalizePlannerGroups(prev.plannerGroups), created],
      updatedAt: new Date().toISOString(),
    }));
    setNewGroupName('');
    setNewGroupColor(
      PLANNER_GROUP_SWATCHES[(plannerGroups.length + 1) % PLANNER_GROUP_SWATCHES.length]
    );
  };

  const handleUpdateGroup = (groupId: string, patch: Partial<PlannerGroupItem>) => {
    onUpdateWorkspace((prev) => ({
      ...prev,
      plannerGroups: normalizePlannerGroups(prev.plannerGroups).map((g) =>
        g.id === groupId
          ? {
              ...g,
              ...(patch.name !== undefined ? { name: patch.name.slice(0, 32) } : {}),
              ...(patch.color !== undefined ? { color: sanitizeHexColor(patch.color, g.color) } : {}),
            }
          : g
      ),
      updatedAt: new Date().toISOString(),
    }));
  };

  const handleDeleteGroup = (groupId: string) => {
    if (plannerGroups.length <= 1) return;
    const fallbackGroup = plannerGroups.find((g) => g.id !== groupId)?.id || 'oth';
    onUpdateWorkspace((prev) => ({
      ...prev,
      plannerGroups: normalizePlannerGroups(prev.plannerGroups).filter((g) => g.id !== groupId),
      todos: prev.todos.map((t) => (t.category === groupId ? { ...t, category: fallbackGroup } : t)),
      calendarBlocks: prev.calendarBlocks.map((b) =>
        b.groupId === groupId ? { ...b, groupId: fallbackGroup } : b
      ),
      updatedAt: new Date().toISOString(),
    }));
    if (viewFilter === `g:${groupId}`) setViewFilter('all');
  };

  const openScheduleModal = (td: TodoTaskItem) => {
    const existing = linkedBlockByTodoId.get(td.id);
    const effCal = resolveEffectiveCalendarDate(td);
    setScheduleTodo(td);
    setSchedDate(existing?.date || effCal || (isValidIsoDate(td.dueDate) ? td.dueDate : todayStr));
    setSchedTimed(Boolean(existing));
    setSchedTime(existing?.startTime || '');
    setSchedMins(existing ? String(existing.durationMins) : '');
    setSchedError(null);
  };

  const handleUnscheduleTodo = (todoId: string) => {
    onUpdateWorkspace((prev) => unscheduleTaskFromCalendar(prev, todoId));
    setScheduleTodo(null);
    setSchedError(null);
  };

  const handleConfirmSchedule = (e: FormEvent) => {
    e.preventDefault();
    if (!scheduleTodo || !isValidIsoDate(schedDate)) return;
    if (schedTimed) {
      const dur = Number(schedMins);
      if (!isValidTimeHHMM(schedTime) || !Number.isFinite(dur) || dur < 5) {
        setSchedError('Enter a valid start time and duration (at least 5 minutes).');
        return;
      }
      const targetId = scheduleTodo.id;
      onUpdateWorkspace((prev) =>
        scheduleTaskOnCalendar(prev, {
          todoId: targetId,
          date: schedDate,
          timed: true,
          startTime: schedTime,
          durationMins: Math.round(dur),
        })
      );
    } else {
      const targetId = scheduleTodo.id;
      onUpdateWorkspace((prev) =>
        scheduleTaskOnCalendar(prev, {
          todoId: targetId,
          date: schedDate,
          timed: false,
        })
      );
    }
    setSchedError(null);
    setScheduleTodo(null);
  };

  const plannerTodos = useMemo(
    () => workspace.todos.filter((t) => !t.subjectOnly),
    [workspace.todos]
  );

  const counts = useMemo(() => {
    const allOpen = plannerTodos.filter((t) => !t.done);
    const byGroup: Record<string, number> = { exam: 0 };
    const bySubject: Record<string, number> = {};
    for (const g of plannerGroups) byGroup[g.id] = 0;

    for (const t of allOpen) {
      const info = resolveTaskGroupInfo(t, plannerGroups);
      byGroup[info.id] = (byGroup[info.id] || 0) + 1;
      if (t.subjectId) {
        bySubject[t.subjectId] = (bySubject[t.subjectId] || 0) + 1;
      }
    }

    return {
      all: allOpen.length,
      star: allOpen.filter((t) => t.starred).length,
      today: allOpen.filter((t) => t.addedToday === todayStr || t.dueDate === todayStr).length,
      done: plannerTodos.filter((t) => t.done).length,
      byGroup,
      bySubject,
    };
  }, [plannerTodos, plannerGroups, todayStr]);

  const filteredTodos = useMemo(() => {
    const q = searchQ.trim().toLowerCase();
    return plannerTodos
      .filter((t) => {
        if (viewFilter === 'done') {
          if (!t.done) return false;
        } else {
          if (t.done && !(showCompletedTasks && viewFilter === 'all' && dueFilter === '')) {
            // Keep default open-task list clean while respecting explicit preference when toggled
            return false;
          }
          if (t.done && !showCompletedTasks) return false;
          if (t.done && viewFilter !== 'all') return false;
          if (viewFilter === 'star' && !t.starred) return false;
          if (
            viewFilter === 'today' &&
            !(
              t.addedToday === todayStr ||
              t.dueDate === todayStr ||
              resolveEffectiveCalendarDate(t) === todayStr
            )
          ) {
            return false;
          }
          if (viewFilter.startsWith('g:')) {
            const targetGroupId = viewFilter.slice(2);
            const info = resolveTaskGroupInfo(t, plannerGroups);
            if (info.id !== targetGroupId) return false;
          }
        }
        if (q && !(t.title + ' ' + (t.note || '')).toLowerCase().includes(q)) return false;
        if (subjFilter && (t.subjectId || '') !== subjFilter) return false;
        if (priFilter !== '' && String(t.priority) !== priFilter) return false;
        if (dueFilter) {
          const diff = t.dueDate ? dayDiff(todayStr, t.dueDate) : null;
          if (dueFilter === 'over' && !(diff !== null && diff < 0)) return false;
          if (dueFilter === 'today' && diff !== 0) return false;
          if (dueFilter === 'week' && !(diff !== null && diff >= 0 && diff <= 7)) return false;
          if (dueFilter === 'none' && Boolean(t.dueDate)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        const da = a.dueDate || '9999';
        const db = b.dueDate || '9999';
        if (sortMode === 'az') return a.title.localeCompare(b.title);
        if (sortMode === 'new') return b.createdAt.localeCompare(a.createdAt);
        if (sortMode === 'pri') return b.priority - a.priority || da.localeCompare(db);
        return da.localeCompare(db) || b.priority - a.priority;
      });
  }, [
    plannerTodos,
    viewFilter,
    plannerGroups,
    searchQ,
    subjFilter,
    priFilter,
    dueFilter,
    sortMode,
    todayStr,
  ]);

  const groupedTodos = useMemo(() => {
    if (groupMode === 'none' || viewFilter === 'done') {
      return [['Tasks', filteredTodos]] as Array<[string, TodoTaskItem[]]>;
    }
    const groups = new Map<string, TodoTaskItem[]>();
    const addToGroup = (label: string, item: TodoTaskItem) => {
      const list = groups.get(label) || [];
      list.push(item);
      groups.set(label, list);
    };

    for (const t of filteredTodos) {
      if (groupMode === 'due') {
        if (!t.dueDate) addToGroup('No date', t);
        else {
          const diff = dayDiff(todayStr, t.dueDate);
          if (diff < 0) addToGroup('Overdue', t);
          else if (diff === 0) addToGroup('Today', t);
          else if (diff === 1) addToGroup('Tomorrow', t);
          else if (diff <= 6 - dowMon0(todayStr)) addToGroup('This week', t);
          else addToGroup('Later', t);
        }
      } else if (groupMode === 'cat') {
        const info = resolveTaskGroupInfo(t, plannerGroups);
        addToGroup(info.name, t);
      } else if (groupMode === 'sub') {
        const s = t.subjectId ? subjById.get(t.subjectId) : undefined;
        addToGroup(s?.name || 'No subject', t);
      } else if (groupMode === 'pri') {
        addToGroup(PRI_LABELS[t.priority], t);
      }
    }

    const orderHint: Record<string, string[]> = {
      due: ['Overdue', 'Today', 'Tomorrow', 'This week', 'Later', 'No date'],
      cat: ['Exam', ...plannerGroups.map((g) => g.name)],
      pri: ['High', 'Medium', 'Low', 'No priority'],
    };
    const order = orderHint[groupMode];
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
  }, [filteredTodos, groupMode, viewFilter, todayStr, subjById, plannerGroups]);

  const doneTodayCount = plannerTodos.filter((t) => t.done && t.doneAt === todayStr).length;
  const leftTodayCount = plannerTodos.filter(
    (t) => !t.done && ((t.dueDate && t.dueDate <= todayStr) || t.addedToday === todayStr)
  ).length;
  const overdueCount = plannerTodos.filter(
    (t) => !t.done && t.dueDate && t.dueDate < todayStr
  ).length;
  const nextExamTask = plannerTodos
    .filter((t) => !t.done && isExamOrTestTask(t) && t.dueDate && t.dueDate >= todayStr)
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate))[0];

  const previewGroupInfo = useMemo(() => {
    if (manualGroupId !== 'auto') {
      if (manualGroupId === 'exam') {
        return { id: 'exam', name: 'Exam', color: EXAM_GROUP_STYLE.accent, isExam: true };
      }
      const matched = plannerGroups.find((g) => g.id === manualGroupId);
      if (matched) return { id: matched.id, name: matched.name, color: matched.color, isExam: false };
    }
    return resolveTaskGroupInfo({ category: parsedPreview.category, title: parsedPreview.title }, plannerGroups);
  }, [manualGroupId, parsedPreview, plannerGroups]);

  const activeViewLabel = useMemo(() => {
    if (viewFilter === 'today') return 'Today';
    if (viewFilter === 'star') return 'Important';
    if (viewFilter === 'done') return 'Completed';
    if (viewFilter === 'g:exam') return 'Exam / Test';
    if (viewFilter.startsWith('g:')) {
      const gid = viewFilter.slice(2);
      return plannerGroups.find((g) => g.id === gid)?.name || 'Group';
    }
    return 'All Open Tasks';
  }, [viewFilter, plannerGroups]);

  const activeSubjectObj = subjFilter ? subjById.get(subjFilter) : undefined;

  return (
    <div className="h-full overflow-y-auto bg-[var(--bg)]">
      <div className="mx-auto max-w-6xl space-y-4 px-4 py-5 sm:px-6">
        {/* Clean Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--line)] pb-3.5">
          <div className="flex flex-wrap items-baseline gap-3">
            <h1 className="font-display text-2xl font-extrabold tracking-tight text-[var(--ink)]">
              Planner
            </h1>
            <span className="font-mono-num text-[13px] font-medium text-[var(--mute)] tabular-nums">
              {counts.all} open · {counts.done} done
              {overdueCount > 0 ? ` · ${overdueCount} overdue` : ''}
            </span>
          </div>

          <div className="flex items-center gap-2">
            {undoSnapshot && (
              <button
                type="button"
                onClick={handleUndo}
                className="sd-btn px-3 py-1.5 text-[13px] text-[var(--e3)]"
              >
                <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Undo</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setGroupsModalOpen(true)}
              className="sd-btn px-3 py-1.5 text-[13px]"
            >
              <Palette className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Groups &amp; Colors</span>
            </button>
            {onOpenCalendar && (
              <button
                type="button"
                onClick={() => onOpenCalendar()}
                className="sd-btn px-3 py-1.5 text-[13px] font-semibold"
              >
                <CalendarDays className="h-3.5 w-3.5 text-[var(--e3)]" aria-hidden="true" />
                <span>Calendar</span>
                <ArrowRight className="h-3 w-3 opacity-60" aria-hidden="true" />
              </button>
            )}
          </div>
        </div>

        <div className="flex flex-col lg:flex-row lg:items-start">
          {/* Smooth Drop-In Planner Sidebar (toggled by TopBar three-line button) */}
          <aside
            aria-hidden={!sidebarOpen}
            className={`grid shrink-0 transition-[grid-template-rows,width,opacity,transform,margin] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] lg:block lg:overflow-hidden ${
              sidebarOpen
                ? 'mb-4 grid-rows-[1fr] opacity-100 translate-y-0 lg:mb-0 lg:mr-5 lg:w-[252px] lg:translate-x-0 lg:translate-y-0'
                : 'pointer-events-none mb-0 grid-rows-[0fr] opacity-0 -translate-y-1.5 lg:mr-0 lg:w-0 lg:-translate-x-2 lg:translate-y-0'
            }`}
          >
            <div className="min-h-0 overflow-hidden">
              <div className="sd-card w-full p-3.5 lg:w-[252px]">
                <div className="mb-2.5 flex items-center justify-between px-1">
                  <span className="text-xs font-bold uppercase tracking-wider text-[var(--mute)]">
                    Views
                  </span>
                </div>

                <div className="space-y-4">
                  {/* Views */}
                  <nav className="space-y-1" aria-label="Planner views">
                    {(
                      [
                        ['all', 'All Open', counts.all],
                        ['today', 'Today', counts.today],
                        ['star', 'Important ★', counts.star],
                        ['done', 'Completed', counts.done],
                      ] as const
                    ).map(([v, label, cnt]) => {
                      const active = viewFilter === v;
                      return (
                        <button
                          key={v}
                          type="button"
                          onClick={() => {
                            setViewFilter(v);
                            setExpandedId(null);
                          }}
                          className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-[13.5px] transition-colors ${
                            active
                              ? 'bg-[var(--ink)] font-bold text-[var(--bg)]'
                              : 'font-medium text-[var(--ink)] hover:bg-[var(--bg)]'
                          }`}
                        >
                          <span className="truncate">{label}</span>
                          <span
                            className={`font-mono-num text-xs tabular-nums ${
                              active ? 'text-[var(--bg)]/80' : 'text-[var(--mute)]'
                            }`}
                          >
                            {cnt}
                          </span>
                        </button>
                      );
                    })}
                  </nav>

                  {/* Groups & Synced Colors */}
                  <div className="border-t border-[var(--line)] pt-3">
                    <div className="mb-2 flex items-center justify-between px-1">
                      <span className="text-xs font-bold uppercase tracking-wider text-[var(--mute)]">
                        Groups
                      </span>
                      <button
                        type="button"
                        onClick={() => setGroupsModalOpen(true)}
                        title="Manage groups & colors"
                        className="cursor-pointer text-xs font-semibold text-[var(--e3)] hover:underline"
                      >
                        + Edit
                      </button>
                    </div>

                    <div className="space-y-1">
                      {/* Always-Yellow-Black Exam Filter */}
                      <button
                        type="button"
                        onClick={() => {
                          setViewFilter(viewFilter === 'g:exam' ? 'all' : 'g:exam');
                          setExpandedId(null);
                        }}
                        className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-[13.5px] font-extrabold transition-all ${
                          viewFilter === 'g:exam'
                            ? 'border-[#111827] bg-[#FDE047] text-[#111827] ring-2 ring-[#111827]/25'
                            : 'border-[#111827]/70 bg-[#FDE047]/85 text-[#111827] hover:bg-[#FDE047]'
                        }`}
                      >
                        <span className="flex items-center gap-2 truncate">
                          <span className="rounded bg-[#111827] px-1.5 py-0.5 text-[10px] font-black text-[#FDE047]">
                            EXAM
                          </span>
                          <span className="truncate">Exams &amp; Tests</span>
                        </span>
                        <span className="font-mono-num text-xs tabular-nums">
                          {counts.byGroup.exam || 0}
                        </span>
                      </button>

                      {plannerGroups.map((g) => {
                        const active = viewFilter === `g:${g.id}`;
                        return (
                          <button
                            key={g.id}
                            type="button"
                            onClick={() => {
                              setViewFilter(active ? 'all' : `g:${g.id}`);
                              setExpandedId(null);
                            }}
                            style={
                              active
                                ? {
                                    backgroundColor: `color-mix(in srgb, ${g.color} 15%, var(--bg))`,
                                    borderColor: g.color,
                                  }
                                : undefined
                            }
                            className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-[13.5px] transition-colors ${
                              active
                                ? 'font-bold text-[var(--ink)]'
                                : 'border-transparent font-medium text-[var(--ink)] hover:bg-[var(--bg)]'
                            }`}
                          >
                            <span className="flex min-w-0 items-center gap-2">
                              <span
                                className="h-3 w-3 shrink-0 rounded-full"
                                style={{ backgroundColor: g.color }}
                              />
                              <span className="truncate">{g.name}</span>
                            </span>
                            <span className="font-mono-num text-xs text-[var(--mute)] tabular-nums">
                              {counts.byGroup[g.id] || 0}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Subjects */}
                  {workspace.subjects.length > 0 && (
                    <div className="border-t border-[var(--line)] pt-3">
                      <div className="mb-2 flex items-center justify-between px-1">
                        <span className="text-xs font-bold uppercase tracking-wider text-[var(--mute)]">
                          Subjects
                        </span>
                        {subjFilter && (
                          <button
                            type="button"
                            onClick={() => setSubjFilter('')}
                            className="cursor-pointer text-xs font-semibold text-[var(--e3)] hover:underline"
                          >
                            Clear
                          </button>
                        )}
                      </div>
                      <div className="space-y-1">
                        <button
                          type="button"
                          onClick={() => setSubjFilter('')}
                          className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-[13.5px] transition-colors ${
                            !subjFilter
                              ? 'bg-[var(--bg)] font-bold text-[var(--ink)]'
                              : 'font-medium text-[var(--mute)] hover:bg-[var(--bg)] hover:text-[var(--ink)]'
                          }`}
                        >
                          <span>All Subjects</span>
                        </button>
                        {workspace.subjects.map((s) => {
                          const active = subjFilter === s.id;
                          const openCnt = counts.bySubject[s.id] || 0;
                          return (
                            <button
                              key={s.id}
                              type="button"
                              onClick={() => {
                                setSubjFilter(active ? '' : s.id);
                                if (!active && viewFilter === 'done') setViewFilter('all');
                              }}
                              className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-[13.5px] transition-colors ${
                                active
                                  ? 'bg-[var(--ink)] font-bold text-[var(--bg)]'
                                  : 'font-medium text-[var(--ink)] hover:bg-[var(--bg)]'
                              }`}
                            >
                              <span className="flex min-w-0 items-center gap-2">
                                <span
                                  className="h-2.5 w-2.5 shrink-0 rounded-full"
                                  style={{ backgroundColor: s.color }}
                                />
                                <span className="truncate">{s.name}</span>
                              </span>
                              <span
                                className={`font-mono-num text-xs tabular-nums ${
                                  active ? 'text-[var(--bg)]/80' : 'text-[var(--mute)]'
                                }`}
                              >
                                {openCnt}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </aside>

          {/* Main Focused Workspace */}
          <div className="min-w-0 flex-1 space-y-4">
            {/* Compact Today Progress Strip */}
            <div className="sd-card flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
              <div className="min-w-0 flex-1 space-y-2">
                <div className="flex flex-wrap items-center gap-2.5 text-[13px] text-[var(--mute)]">
                  <span className="font-bold text-[var(--ink)]">Today</span>
                  <span className="font-mono-num tabular-nums">
                    {doneTodayCount} done · {leftTodayCount} remaining
                  </span>
                  {nextExamTask && (
                    <button
                      type="button"
                      onClick={() => onOpenCalendar?.(nextExamTask.dueDate)}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded border border-[#111827] bg-[#FDE047] px-2.5 py-0.5 text-xs font-bold text-[#111827]"
                    >
                      <span className="font-mono-num rounded bg-[#111827] px-1.5 py-px text-[10px] font-black text-[#FDE047] tabular-nums">
                        EXAM · {formatShortDate(nextExamTask.dueDate)}
                      </span>
                      <span className="max-w-[180px] truncate">{nextExamTask.title}</span>
                    </button>
                  )}
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--line)]">
                  <div
                    className="h-full rounded-full bg-[var(--e3)] transition-[width] duration-300"
                    style={{
                      width: `${
                        doneTodayCount + leftTodayCount > 0
                          ? Math.round((doneTodayCount / (doneTodayCount + leftTodayCount)) * 100)
                          : 0
                      }%`,
                    }}
                  />
                </div>
              </div>
            </div>

            {/* Smart Add Form */}
            <form onSubmit={handleAddSmartTodo} className="sd-card space-y-2.5 p-4">
              <div className="flex flex-wrap items-center gap-2.5">
                <input
                  type="text"
                  value={quickInput}
                  onChange={(e) => setQuickInput(e.target.value)}
                  placeholder="Add task (e.g. chem essay friday !! ~45m)"
                  className="sd-input min-w-0 w-full sm:min-w-[210px] sm:flex-1 py-2.5 text-[15px]"
                />
                <select
                  aria-label="Group"
                  value={manualGroupId}
                  onChange={(e) => setManualGroupId(e.target.value)}
                  className="sd-input min-w-0 flex-1 sm:w-auto sm:flex-none py-2.5 text-[13px] font-semibold"
                >
                  <option value="auto">Group: Auto</option>
                  <option value="exam">Exam / Test (Yellow)</option>
                  {plannerGroups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                </select>
                <input
                  type="date"
                  value={manualDue}
                  onChange={(e) => setManualDue(e.target.value)}
                  aria-label="Due date"
                  className="sd-input min-w-0 flex-1 sm:w-auto sm:flex-none py-2.5 text-[13px]"
                />
                <label
                  title="Also add directly to Calendar with matching group color"
                  className="flex cursor-pointer items-center gap-2 rounded-lg border border-[var(--line)] bg-[var(--bg)] px-3 py-2.5 text-[13px] font-semibold text-[var(--ink)] whitespace-nowrap"
                >
                  <input
                    type="checkbox"
                    checked={addToCalendar}
                    onChange={(e) => setAddToCalendar(e.target.checked)}
                    className="accent-[var(--e3)]"
                  />
                  <span>+ Calendar</span>
                </label>
                <button type="submit" className="sd-btn-pri flex-1 sm:flex-none px-4 py-2.5 text-[13px] whitespace-nowrap">
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  <span>Add</span>
                </button>
              </div>

              {quickInput.trim() && (
                <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--mute)]">
                  <span>Preview:</span>
                  {previewGroupInfo.isExam ? (
                    <span className="rounded border border-[#111827] bg-[#FDE047] px-2 py-0.5 text-[11px] font-black text-[#111827]">
                      EXAM
                    </span>
                  ) : (
                    <span
                      className="inline-flex items-center gap-1.5 rounded border border-[var(--line)] px-2 py-0.5 font-semibold"
                      style={{ color: previewGroupInfo.color }}
                    >
                      <span
                        className="h-2.5 w-2.5 rounded-full"
                        style={{ backgroundColor: previewGroupInfo.color }}
                      />
                      {previewGroupInfo.name}
                    </span>
                  )}
                  {parsedPreview.subjectId && subjById.get(parsedPreview.subjectId) && (
                    <span className="rounded border border-[var(--line)] px-2 py-0.5 font-semibold text-[var(--ink)]">
                      {subjById.get(parsedPreview.subjectId)!.name}
                    </span>
                  )}
                  {(manualDue || parsedPreview.dueDate) && (
                    <span className="rounded border border-[var(--line)] px-2 py-0.5 font-semibold text-[var(--e3)]">
                      {formatShortDate(manualDue || parsedPreview.dueDate)}
                    </span>
                  )}
                  {parsedPreview.priority > 0 && (
                    <span className="rounded border border-[var(--line)] px-2 py-0.5 font-semibold text-[var(--bad)]">
                      ⚑ {PRI_LABELS[parsedPreview.priority]}
                    </span>
                  )}
                </div>
              )}
            </form>

            {/* Slim Active View Header + Collapsible Filter & Sort */}
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
                <div className="flex flex-wrap items-center gap-2.5">
                  <h2 className="font-display text-lg font-bold text-[var(--ink)]">
                    {activeViewLabel}
                  </h2>
                  {activeSubjectObj && (
                    <button
                      type="button"
                      onClick={() => setSubjFilter('')}
                      title="Clear subject filter"
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--line)] bg-[var(--card)] px-2.5 py-1 text-xs font-semibold text-[var(--ink)] hover:border-[var(--bad)]"
                    >
                      <span
                        className="h-2.5 w-2.5 rounded-full"
                        style={{ backgroundColor: activeSubjectObj.color }}
                      />
                      <span>{activeSubjectObj.name}</span>
                      <X className="h-3 w-3 text-[var(--mute)]" aria-hidden="true" />
                    </button>
                  )}
                  <span className="font-mono-num text-[13px] font-medium text-[var(--mute)] tabular-nums">
                    {filteredTodos.length} task{filteredTodos.length === 1 ? '' : 's'}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {autoPlannedCount > 0 && (
                    <button
                      type="button"
                      onClick={handleClearAutoPlannedBlocks}
                      title="Mass-delete auto-planned calendar sessions (keeps manual tasks and exams)"
                      className="sd-btn px-3 py-1.5 text-[13px] text-[var(--bad)] whitespace-nowrap"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Clear auto ({autoPlannedCount})</span>
                    </button>
                  )}
                  {filteredTodos.length > 0 && (
                    <button
                      type="button"
                      aria-pressed={selectMode}
                      onClick={() => {
                        setSelectMode((v) => !v);
                        setSelectedIds(new Set());
                      }}
                      className={`sd-btn px-3 py-1.5 text-[13px] whitespace-nowrap ${
                        selectMode ? 'border-[var(--e3)] text-[var(--e3)]' : ''
                      }`}
                    >
                      <CheckSquare className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{selectMode ? 'Done selecting' : 'Select'}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setShowFiltersPanel((v) => !v)}
                    className={`sd-btn px-3 py-1.5 text-[13px] whitespace-nowrap ${
                      showFiltersPanel || activeFilterCount > 0
                        ? 'border-[var(--e3)] text-[var(--e3)]'
                        : ''
                    }`}
                  >
                    <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Filter &amp; Sort</span>
                    {activeFilterCount > 0 && (
                      <span className="font-mono-num rounded bg-[var(--e3)] px-1.5 text-[11px] font-bold text-white tabular-nums">
                        {activeFilterCount}
                      </span>
                    )}
                  </button>
                </div>
              </div>

              {selectMode && filteredTodos.length > 0 && (() => {
                const shownIds = filteredTodos.map((t) => t.id);
                const selectedShown = shownIds.filter((id) => selectedIds.has(id));
                const allShownSelected =
                  shownIds.length > 0 && selectedShown.length === shownIds.length;
                return (
                  <div className="sd-card flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-xs">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <button
                        type="button"
                        onClick={() =>
                          setSelectedIds(
                            allShownSelected ? new Set() : new Set(shownIds)
                          )
                        }
                        className="cursor-pointer font-semibold text-[var(--e3)] hover:underline"
                      >
                        {allShownSelected
                          ? 'Deselect all'
                          : `Select all shown (${shownIds.length})`}
                      </button>
                      <span className="font-mono-num text-[var(--mute)] tabular-nums">
                        · {selectedShown.length} selected
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={selectedShown.length === 0}
                        onClick={() => handleMarkSelectedDone(selectedShown)}
                        className="sd-btn px-2.5 py-1 text-xs disabled:opacity-40 whitespace-nowrap"
                      >
                        <Check className="h-3.5 w-3.5 text-[var(--ok)]" aria-hidden="true" />
                        <span>Mark done ({selectedShown.length})</span>
                      </button>
                      <button
                        type="button"
                        disabled={selectedShown.length === 0}
                        onClick={() => handleDeleteSelectedTasks(selectedShown)}
                        className="sd-btn px-2.5 py-1 text-xs text-[var(--bad)] disabled:opacity-40 whitespace-nowrap"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Delete selected ({selectedShown.length})</span>
                      </button>
                    </div>
                  </div>
                );
              })()}

              {showFiltersPanel && (
                <div className="sd-card flex flex-wrap items-center gap-2.5 p-3.5">
                  <input
                    type="text"
                    value={searchQ}
                    onChange={(e) => setSearchQ(e.target.value)}
                    placeholder="Search tasks…"
                    className="sd-input min-w-0 w-full sm:min-w-[160px] sm:flex-1 py-2 text-[13px]"
                  />
                  <select
                    aria-label="Filter by subject"
                    value={subjFilter}
                    onChange={(e) => setSubjFilter(e.target.value)}
                    className="sd-input w-auto py-2 text-[13px]"
                  >
                    <option value="">All subjects</option>
                    {workspace.subjects.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="Filter by priority"
                    value={priFilter}
                    onChange={(e) => setPriFilter(e.target.value)}
                    className="sd-input w-auto py-2 text-[13px]"
                  >
                    <option value="">Any priority</option>
                    <option value="3">High</option>
                    <option value="2">Medium</option>
                    <option value="1">Low</option>
                  </select>
                  <select
                    aria-label="Filter by due date"
                    value={dueFilter}
                    onChange={(e) => setDueFilter(e.target.value)}
                    className="sd-input w-auto py-2 text-[13px]"
                  >
                    <option value="">Any date</option>
                    <option value="over">Overdue</option>
                    <option value="today">Today</option>
                    <option value="week">Next 7 days</option>
                    <option value="none">No date</option>
                  </select>
                  <select
                    aria-label="Group tasks"
                    value={groupMode}
                    onChange={(e) => setGroupMode(e.target.value as TodoGroupMode)}
                    className="sd-input w-auto py-2 text-[13px]"
                  >
                    <option value="due">Group: due date</option>
                    <option value="cat">Group: group color</option>
                    <option value="sub">Group: subject</option>
                    <option value="pri">Group: priority</option>
                    <option value="none">No grouping</option>
                  </select>
                  <select
                    aria-label="Sort tasks"
                    value={sortMode}
                    onChange={(e) => setSortMode(e.target.value as TodoSortMode)}
                    className="sd-input w-auto py-2 text-[13px]"
                  >
                    <option value="due">Sort: due date</option>
                    <option value="pri">Sort: priority</option>
                    <option value="new">Sort: newest</option>
                    <option value="az">Sort: A to Z</option>
                  </select>
                  {activeFilterCount > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setSearchQ('');
                        setSubjFilter('');
                        setPriFilter('');
                        setDueFilter('');
                      }}
                      className="cursor-pointer text-[13px] font-semibold text-[var(--bad)] hover:underline"
                    >
                      Clear
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* Main Focused Task List */}
            <div className="sd-card p-4 sm:p-5">
              {filteredTodos.length === 0 ? (
                <div className="py-14 text-center text-sm text-[var(--mute)]">
                  <CheckSquare className="mx-auto mb-2.5 h-8 w-8 text-[var(--ok)]" aria-hidden="true" />
                  {plannerTodos.length === 0
                    ? 'No tasks yet. Type one above and press Enter.'
                    : 'Nothing matches the selected view.'}
                </div>
              ) : (
                <div className="space-y-5">
                  {groupedTodos.map(([groupLabel, items]) => (
                    <div key={groupLabel} className="space-y-2">
                      {groupMode !== 'none' && viewFilter !== 'done' && (
                        <div
                          className={`text-[13px] font-bold uppercase tracking-wider ${
                            groupLabel === 'Overdue' ? 'text-[var(--bad)]' : 'text-[var(--mute)]'
                          }`}
                        >
                          {groupLabel} · {items.length}
                        </div>
                      )}

                      <div className="divide-y divide-[var(--line)] rounded-xl border border-[var(--line)] bg-[var(--bg)]">
                        {items.map((td) => {
                          const subj = td.subjectId ? subjById.get(td.subjectId) : undefined;
                          const groupInfo = resolveTaskGroupInfo(td, plannerGroups, subj);
                          const isExamItem = groupInfo.isExam;
                          const isTestWord =
                            /\b(test|tests|quiz|quizzes)\b/i.test(td.title || '') &&
                            !/\b(exam|exams|mock|finals)\b/i.test(td.title || '');
                          const examBadgeText = isTestWord ? 'TEST' : 'EXAM';
                          const diff = td.dueDate ? dayDiff(todayStr, td.dueDate) : null;
                          const isExpanded = expandedId === td.id;
                          const linkedBlock = linkedBlockByTodoId.get(td.id);
                          const effCalDate = linkedBlock?.date || resolveEffectiveCalendarDate(td);

                          return (
                            <div
                              key={td.id}
                              style={
                                !isExamItem && !td.done
                                  ? {
                                      backgroundColor: `color-mix(in srgb, ${groupInfo.color} 4%, transparent)`,
                                    }
                                  : undefined
                              }
                              className={`${compactLayout ? 'p-2.5 sm:p-3' : 'p-3.5 sm:p-4'} transition-colors ${
                                isExamItem && !td.done ? 'bg-[#FDE047]/15' : ''
                              }`}
                            >
                              <div className="flex items-start gap-3">
                                {selectMode ? (
                                  <input
                                    type="checkbox"
                                    aria-label={`Select ${td.title}`}
                                    checked={selectedIds.has(td.id)}
                                    onChange={(e) => {
                                      setSelectedIds((prev) => {
                                        const next = new Set(prev);
                                        if (e.target.checked) next.add(td.id);
                                        else next.delete(td.id);
                                        return next;
                                      });
                                    }}
                                    className="mt-1 h-4 w-4 shrink-0 cursor-pointer accent-[var(--e3)]"
                                  />
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => handleToggleDone(td)}
                                    aria-label="Complete task"
                                    style={{
                                      borderColor: td.done
                                        ? 'var(--ok)'
                                        : isExamItem
                                        ? '#111827'
                                        : groupInfo.color,
                                      backgroundColor: !td.done && isExamItem ? '#FDE047' : undefined,
                                    }}
                                    className={`mt-0.5 flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-full border-2 ${
                                      td.done ? 'bg-[var(--ok)] text-white' : 'bg-transparent text-transparent'
                                    }`}
                                  >
                                    {td.done && <Check className="h-3.5 w-3.5" aria-hidden="true" />}
                                  </button>
                                )}

                                <button
                                  type="button"
                                  onClick={() => setExpandedId(isExpanded ? null : td.id)}
                                  className="min-w-0 flex-1 cursor-pointer text-left"
                                >
                                  <div className="flex flex-wrap items-center gap-2">
                                    {isExamItem ? (
                                      <span
                                        className={`font-mono-num inline-flex shrink-0 items-center gap-1 rounded border border-[#111827] bg-[#FDE047] px-2 py-0.5 text-[11px] font-black tracking-wide text-[#111827] tabular-nums ${
                                          td.done ? 'opacity-60' : ''
                                        }`}
                                      >
                                        <span className="rounded bg-[#111827] px-1 py-px text-[10px] text-[#FDE047]">
                                          {examBadgeText}
                                        </span>
                                        {td.dueDate && <span>{formatShortDate(td.dueDate)}</span>}
                                      </span>
                                    ) : (
                                      <span
                                        className="inline-flex shrink-0 items-center gap-1.5 rounded border px-2 py-0.5 text-[11px] font-bold"
                                        style={{
                                          borderColor: `color-mix(in srgb, ${groupInfo.color} 45%, var(--line))`,
                                          backgroundColor: `color-mix(in srgb, ${groupInfo.color} 14%, var(--card))`,
                                          color: 'var(--ink)',
                                        }}
                                      >
                                        <span
                                          className="h-2 w-2 rounded-full"
                                          style={{ backgroundColor: groupInfo.color }}
                                        />
                                        <span>{groupInfo.name}</span>
                                      </span>
                                    )}
                                    <span
                                      className={`text-[15.5px] sm:text-base font-semibold leading-snug ${
                                        td.done
                                          ? 'line-through text-[var(--mute)]'
                                          : isExamItem
                                          ? 'font-bold text-[var(--ink)]'
                                          : 'text-[var(--ink)]'
                                      }`}
                                    >
                                      {td.title}
                                    </span>
                                  </div>

                                  <div className="mt-1.5 flex flex-wrap items-center gap-2.5 text-xs sm:text-[13px] text-[var(--mute)]">
                                    {subj && (
                                      <span className="font-semibold" style={{ color: subj.color }}>
                                        {subj.name}
                                      </span>
                                    )}
                                    {diff !== null && (
                                      <span
                                        className={
                                          diff < 0 && !td.done
                                            ? 'font-bold text-[var(--bad)]'
                                            : diff === 0
                                            ? 'font-bold text-[var(--e3)]'
                                            : diff <= 2
                                            ? 'font-semibold text-[var(--e2)]'
                                            : ''
                                        }
                                      >
                                        {diff < 0 && !td.done
                                          ? `Overdue · ${formatShortDate(td.dueDate)}`
                                          : diff === 0
                                          ? 'Due today'
                                          : diff === 1
                                          ? 'Due tomorrow'
                                          : `Due ${formatShortDate(td.dueDate)}`}
                                      </span>
                                    )}
                                    {!effCalDate && !td.done && (
                                      <span className="text-[var(--mute)]">Unscheduled</span>
                                    )}
                                    {td.priority > 0 && (
                                      <span
                                        className="inline-flex items-center gap-0.5 font-semibold"
                                        style={{
                                          color:
                                            td.priority === 3
                                              ? 'var(--bad)'
                                              : td.priority === 2
                                              ? 'var(--e2)'
                                              : 'var(--e3)',
                                        }}
                                      >
                                        <Flag className="h-3.5 w-3.5" aria-hidden="true" />
                                        {PRI_LABELS[td.priority]}
                                      </span>
                                    )}
                                    {td.steps && td.steps.length > 0 && (
                                      <span className="font-mono-num tabular-nums">
                                        {td.steps.filter((s) => s.done).length}/{td.steps.length} steps
                                      </span>
                                    )}
                                    {td.repeat && <span>↻ {td.repeat}</span>}
                                    {td.estMins && (
                                      <span className="font-mono-num tabular-nums" title="Estimated effort">
                                        est. {td.estMins}m
                                      </span>
                                    )}
                                  </div>
                                </button>

                                <div className="flex shrink-0 items-center gap-1.5">
                                  {linkedBlock ? (
                                    <button
                                      type="button"
                                      onClick={() => onOpenCalendar?.(linkedBlock.date)}
                                      title="Open timed entry on Calendar"
                                      className="sd-btn font-mono-num h-8 px-2.5 text-xs text-[var(--e3)] whitespace-nowrap tabular-nums"
                                    >
                                      <CalendarDays className="h-3.5 w-3.5" aria-hidden="true" />
                                      <span>
                                        {formatShortDate(linkedBlock.date)} · {linkedBlock.startTime}
                                      </span>
                                    </button>
                                  ) : effCalDate ? (
                                    <button
                                      type="button"
                                      onClick={() => onOpenCalendar?.(effCalDate)}
                                      title="Open all-day task on Calendar"
                                      className="sd-btn font-mono-num h-8 px-2.5 text-xs text-[var(--e3)] whitespace-nowrap tabular-nums"
                                    >
                                      <CalendarDays className="h-3.5 w-3.5" aria-hidden="true" />
                                      <span>{formatShortDate(effCalDate)} · all-day</span>
                                    </button>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => openScheduleModal(td)}
                                      title="Schedule on Calendar"
                                      className="sd-btn h-8 px-2.5 text-xs text-[var(--mute)] hover:text-[var(--ink)] whitespace-nowrap"
                                    >
                                      <CalendarPlus className="h-3.5 w-3.5" aria-hidden="true" />
                                      <span className="hidden sm:inline">Schedule</span>
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleUpdateTask(td.id, { starred: !td.starred })
                                    }
                                    aria-label={td.starred ? 'Remove important' : 'Mark important'}
                                    className={`sd-btn h-8 w-8 p-0 ${
                                      td.starred ? 'text-[var(--e2)]' : 'text-[var(--mute)]'
                                    }`}
                                  >
                                    <Star
                                      className="h-4 w-4"
                                      fill={td.starred ? 'currentColor' : 'none'}
                                      aria-hidden="true"
                                    />
                                  </button>
                                </div>
                              </div>

                              {/* Expanded Task Editor */}
                              {isExpanded && (
                                <div className="mt-3.5 space-y-3 border-t border-[var(--line)] pt-3.5">
                                  <input
                                    type="text"
                                    value={td.title}
                                    onChange={(e) =>
                                      handleUpdateTask(td.id, { title: e.target.value })
                                    }
                                    className="sd-input text-[15px] font-semibold"
                                  />

                              <div className="grid gap-2.5 sm:grid-cols-3 lg:grid-cols-7">
                                <label className="text-[11px] font-semibold text-[var(--mute)]">
                                  Due date
                                  <input
                                    type="date"
                                    value={td.dueDate || ''}
                                    onChange={(e) =>
                                      handleUpdateTask(td.id, { dueDate: e.target.value })
                                    }
                                    className="sd-input mt-1 py-1 text-xs"
                                  />
                                </label>
                                <label className="text-[11px] font-semibold text-[var(--mute)]">
                                  Calendar date
                                  <input
                                    type="date"
                                    value={effCalDate || ''}
                                    onChange={(e) => {
                                      const val = e.target.value;
                                      if (!val) {
                                        handleUnscheduleTodo(td.id);
                                      } else if (linkedBlock) {
                                        handleUpdateTask(td.id, { calendarDate: val });
                                      } else {
                                        onUpdateWorkspace((prev) =>
                                          scheduleTaskOnCalendar(prev, {
                                            todoId: td.id,
                                            date: val,
                                            timed: false,
                                          })
                                        );
                                      }
                                    }}
                                    className="sd-input mt-1 py-1 text-xs"
                                  />
                                </label>
                                <label className="text-[11px] font-semibold text-[var(--mute)]">
                                  Group &amp; Color
                                  <select
                                    value={groupInfo.id}
                                    onChange={(e) =>
                                      handleUpdateTask(td.id, { category: e.target.value })
                                    }
                                    className="sd-input mt-1 py-1 text-xs"
                                  >
                                    <option value="exam">Exam / Test (Yellow)</option>
                                    {plannerGroups.map((g) => (
                                      <option key={g.id} value={g.id}>
                                        {g.name}
                                      </option>
                                    ))}
                                  </select>
                                </label>
                                <label className="text-[11px] font-semibold text-[var(--mute)]">
                                  Subject
                                  <select
                                    value={td.subjectId || ''}
                                    onChange={(e) =>
                                      handleUpdateTask(td.id, {
                                        subjectId: e.target.value || undefined,
                                      })
                                    }
                                    className="sd-input mt-1 py-1 text-xs"
                                  >
                                    <option value="">No subject</option>
                                    {workspace.subjects.map((s) => (
                                      <option key={s.id} value={s.id}>
                                        {s.name}
                                      </option>
                                    ))}
                                  </select>
                                </label>
                                <label className="text-[11px] font-semibold text-[var(--mute)]">
                                  Linked Note
                                  <select
                                    value={td.topicId || ''}
                                    onChange={(e) =>
                                      handleUpdateTask(td.id, {
                                        topicId: e.target.value || undefined,
                                      })
                                    }
                                    className="sd-input mt-1 py-1 text-xs"
                                  >
                                    <option value="">None</option>
                                    {linkableNotes
                                      .filter(
                                        (n) =>
                                          !td.subjectId ||
                                          normalizeSubjectRef(n.subjectId) === td.subjectId
                                      )
                                      .map((n) => (
                                        <option key={n.id} value={n.id}>
                                          {n.name}
                                        </option>
                                      ))}
                                  </select>
                                </label>
                                <label className="text-[11px] font-semibold text-[var(--mute)]">
                                  Priority
                                  <select
                                    value={td.priority}
                                    onChange={(e) =>
                                      handleUpdateTask(td.id, {
                                        priority: Number(e.target.value) as 0 | 1 | 2 | 3,
                                      })
                                    }
                                    className="sd-input mt-1 py-1 text-xs"
                                  >
                                    <option value={0}>None</option>
                                    <option value={1}>Low</option>
                                    <option value={2}>Medium</option>
                                    <option value={3}>High</option>
                                  </select>
                                </label>
                                <label className="text-[11px] font-semibold text-[var(--mute)]">
                                  Repeat
                                  <select
                                    value={td.repeat || ''}
                                    onChange={(e) =>
                                      handleUpdateTask(td.id, {
                                        repeat: e.target.value as TodoTaskItem['repeat'],
                                      })
                                    }
                                    className="sd-input mt-1 py-1 text-xs"
                                  >
                                    <option value="">Never</option>
                                    <option value="daily">Daily</option>
                                    <option value="weekdays">Weekdays</option>
                                    <option value="weekly">Weekly</option>
                                    <option value="monthly">Monthly</option>
                                  </select>
                                </label>
                                <label className="text-[11px] font-semibold text-[var(--mute)]">
                                  Minutes
                                  <input
                                    type="number"
                                    min={0}
                                    value={td.estMins || ''}
                                    onChange={(e) =>
                                      handleUpdateTask(td.id, {
                                        estMins: Number(e.target.value) || undefined,
                                      })
                                    }
                                    className="sd-input mt-1 py-1 text-xs"
                                  />
                                </label>
                              </div>

                              {/* Checklist Steps */}
                              <div className="space-y-1.5">
                                {(td.steps || []).map((st, idx) => (
                                  <div key={idx} className="flex items-center gap-2 text-xs">
                                    <input
                                      type="checkbox"
                                      checked={st.done}
                                      onChange={() => {
                                        const nextSteps = (td.steps || []).map((x, i) =>
                                          i === idx ? { ...x, done: !x.done } : x
                                        );
                                        handleUpdateTask(td.id, { steps: nextSteps });
                                      }}
                                      className="accent-[var(--ok)]"
                                    />
                                    <span
                                      className={`flex-1 ${
                                        st.done ? 'line-through text-[var(--mute)]' : ''
                                      }`}
                                    >
                                      {st.text}
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        const nextSteps = (td.steps || []).filter(
                                          (_, i) => i !== idx
                                        );
                                        handleUpdateTask(td.id, { steps: nextSteps });
                                      }}
                                      aria-label="Remove step"
                                      className="cursor-pointer text-[var(--mute)] hover:text-[var(--bad)]"
                                    >
                                      ✕
                                    </button>
                                  </div>
                                ))}
                                <input
                                  type="text"
                                  value={newStepText}
                                  onChange={(e) => setNewStepText(e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter' && newStepText.trim()) {
                                      e.preventDefault();
                                      handleUpdateTask(td.id, {
                                        steps: [
                                          ...(td.steps || []),
                                          { text: newStepText.trim(), done: false },
                                        ],
                                      });
                                      setNewStepText('');
                                    }
                                  }}
                                  placeholder="+ Add a checklist step (Enter)"
                                  className="sd-input py-1 text-xs"
                                />
                              </div>

                              <textarea
                                rows={2}
                                value={td.note || ''}
                                onChange={(e) =>
                                  handleUpdateTask(td.id, { note: e.target.value })
                                }
                                placeholder="Task notes…"
                                className="sd-input text-xs"
                              />

                                <div className="flex flex-wrap items-center gap-2">
                                  <button
                                    type="button"
                                    onClick={() => onStartStudySession?.(subj?.name)}
                                    className="sd-btn-pri px-3 py-1.5 text-[13px]"
                                  >
                                    <Play className="h-3.5 w-3.5" aria-hidden="true" />
                                    <span>Start study session</span>
                                  </button>
                                  {onNavigate &&
                                    td.topicId &&
                                    linkableNotes.some((n) => n.id === td.topicId) && (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          const note = linkableNotes.find(
                                            (n) => n.id === td.topicId
                                          );
                                          if (!note) return;
                                          onNavigate('notes', {
                                            subjectId:
                                              note.subjectId || UNCATEGORIZED_SUBJECT_ID,
                                            topicId: note.id,
                                          });
                                        }}
                                        className="sd-btn px-3 py-1.5 text-[13px]"
                                      >
                                        <BookOpen className="h-3.5 w-3.5 text-[var(--e3)]" aria-hidden="true" />
                                        <span>Open Note</span>
                                      </button>
                                    )}
                                  {onNavigate && (td.subjectId || td.topicId) && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        onNavigate('practice', {
                                          subjectId: td.subjectId || UNCATEGORIZED_SUBJECT_ID,
                                          practiceMode: 'library',
                                          ...(td.topicId ? { topicId: td.topicId } : {}),
                                        })
                                      }
                                      className="sd-btn px-3 py-1.5 text-[13px]"
                                    >
                                      <Brain className="h-3.5 w-3.5 text-[var(--e3)]" aria-hidden="true" />
                                      <span>Practice</span>
                                    </button>
                                  )}
                                  {effCalDate && (
                                    <button
                                      type="button"
                                      onClick={() => handleUnscheduleTodo(td.id)}
                                      className="sd-btn px-3 py-1.5 text-[13px] text-[var(--mute)] hover:text-[var(--bad)]"
                                    >
                                      <span>Remove from Calendar</span>
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => openScheduleModal(td)}
                                    className="sd-btn px-3 py-1.5 text-[13px]"
                                  >
                                    <CalendarPlus className="h-3.5 w-3.5" aria-hidden="true" />
                                    <span>
                                      {effCalDate ? 'Reschedule / Time' : 'Schedule on Calendar'}
                                    </span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleDeleteTask(td.id)}
                                    className="sd-btn px-3 py-1.5 text-[13px] text-[var(--bad)]"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                                    <span>Delete</span>
                                  </button>
                                </div>
                              </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {viewFilter === 'done' && counts.done > 0 && (
                <div className="flex justify-end pt-3">
                  <button
                    type="button"
                    onClick={handleClearCompleted}
                    className="sd-btn px-3 py-1.5 text-[13px] text-[var(--bad)]"
                  >
                    Clear completed
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Manage Groups & Synced Colors Modal */}
      {groupsModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          role="dialog"
          aria-modal="true"
          onClick={() => setGroupsModalOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="sd-card flex max-h-[85dvh] w-full max-w-md flex-col overflow-hidden"
          >
            <div className="flex items-center justify-between border-b border-[var(--line)] px-5 py-4">
              <div>
                <h2 className="font-display text-lg font-bold text-[var(--ink)]">
                  Planner &amp; Calendar Groups
                </h2>
                <p className="mt-0.5 text-xs text-[var(--mute)]">
                  Group colors sync directly between Planner and Calendar.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setGroupsModalOpen(false)}
                aria-label="Close"
                className="sd-btn h-8 w-8 p-0"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 py-4">
              {/* Locked Exam Group */}
              <div className="flex items-center justify-between rounded-lg border border-[#111827] bg-[#FDE047] px-3 py-2 text-[#111827]">
                <div className="flex items-center gap-2">
                  <span className="rounded bg-[#111827] px-1.5 py-0.5 text-[10px] font-black text-[#FDE047]">
                    EXAM
                  </span>
                  <span className="text-xs font-extrabold">Exam / Test</span>
                </div>
                <span className="text-[11px] font-bold opacity-80">Locked yellow &amp; black</span>
              </div>

              {/* Editable Custom Groups */}
              <div className="space-y-2">
                {plannerGroups.map((grp) => (
                  <div
                    key={grp.id}
                    className="flex items-center gap-2 rounded-lg border border-[var(--line)] bg-[var(--bg)] px-2.5 py-2"
                  >
                    <input
                      type="color"
                      aria-label={`${grp.name} color`}
                      value={grp.color}
                      onChange={(e) => handleUpdateGroup(grp.id, { color: e.target.value })}
                      className="h-7 w-7 shrink-0 cursor-pointer rounded border border-[var(--line)] bg-transparent p-0.5"
                    />
                    <input
                      type="text"
                      value={grp.name}
                      onChange={(e) => handleUpdateGroup(grp.id, { name: e.target.value })}
                      className="sd-input flex-1 py-1 text-xs font-semibold"
                    />
                    {plannerGroups.length > 1 && (
                      <button
                        type="button"
                        onClick={() => handleDeleteGroup(grp.id)}
                        aria-label={`Delete ${grp.name}`}
                        className="sd-btn h-7 w-7 p-0 text-[var(--mute)] hover:text-[var(--bad)]"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                ))}
              </div>

              {/* Add New Group */}
              <form
                onSubmit={handleCreateGroup}
                className="space-y-2.5 rounded-xl border border-dashed border-[var(--line)] bg-[var(--bg)]/60 p-3"
              >
                <div className="text-xs font-bold text-[var(--ink)]">Create new group</div>
                <div className="flex items-center gap-2">
                  <input
                    type="color"
                    aria-label="New group color"
                    value={newGroupColor}
                    onChange={(e) => setNewGroupColor(e.target.value)}
                    className="h-8 w-8 shrink-0 cursor-pointer rounded border border-[var(--line)] bg-transparent p-0.5"
                  />
                  <input
                    type="text"
                    value={newGroupName}
                    onChange={(e) => setNewGroupName(e.target.value)}
                    placeholder="e.g. Lab Report, Essay, Reading"
                    className="sd-input flex-1 py-1.5 text-xs"
                  />
                  <button
                    type="submit"
                    disabled={!newGroupName.trim()}
                    className="sd-btn-pri px-3 py-1.5 text-xs disabled:opacity-45"
                  >
                    Add
                  </button>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {PLANNER_GROUP_SWATCHES.map((sw) => (
                    <button
                      key={sw}
                      type="button"
                      onClick={() => setNewGroupColor(sw)}
                      aria-label={`Choose ${sw}`}
                      style={{ backgroundColor: sw }}
                      className={`h-5 w-5 cursor-pointer rounded-full border-2 transition-transform ${
                        newGroupColor.toLowerCase() === sw.toLowerCase()
                          ? 'scale-110 border-[var(--ink)]'
                          : 'border-transparent'
                      }`}
                    />
                  ))}
                </div>
              </form>
            </div>
          </div>
        </div>
      )}

      {/* Schedule Task to Calendar Modal */}
      {scheduleTodo && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          role="dialog"
          aria-modal="true"
          onClick={() => setScheduleTodo(null)}
        >
          <form
            onSubmit={handleConfirmSchedule}
            onClick={(e) => e.stopPropagation()}
            className="sd-card w-full max-w-sm space-y-4 p-5"
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="font-display text-base font-bold text-[var(--ink)]">
                  Schedule on Calendar
                </h2>
                <p className="mt-0.5 truncate text-xs text-[var(--mute)]">
                  {scheduleTodo.title}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setScheduleTodo(null)}
                aria-label="Close"
                className="sd-btn h-8 w-8 p-0"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <label className="block text-xs font-semibold text-[var(--mute)]">
              Calendar date
              <input
                type="date"
                required
                value={schedDate}
                onChange={(e) => setSchedDate(e.target.value)}
                className="sd-input mt-1 text-xs"
              />
            </label>

            <div className="space-y-2.5 rounded-lg border border-[var(--line)] bg-[var(--bg)]/60 p-3">
              <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-[var(--ink)]">
                <input
                  type="checkbox"
                  checked={schedTimed}
                  onChange={(e) => {
                    setSchedTimed(e.target.checked);
                    setSchedError(null);
                  }}
                  className="accent-[var(--e3)]"
                />
                <span>Add specific time (optional)</span>
              </label>

              {schedTimed ? (
                <div className="grid grid-cols-2 gap-2">
                  <label className="text-xs font-semibold text-[var(--mute)]">
                    Start time
                    <input
                      type="time"
                      required
                      value={schedTime}
                      onChange={(e) => {
                        setSchedTime(e.target.value);
                        setSchedError(null);
                      }}
                      className="sd-input mt-1 text-xs"
                    />
                  </label>
                  <label className="text-xs font-semibold text-[var(--mute)]">
                    Duration (min)
                    <input
                      type="number"
                      required
                      min={5}
                      max={720}
                      placeholder="e.g. 30"
                      value={schedMins}
                      onChange={(e) => {
                        setSchedMins(e.target.value);
                        setSchedError(null);
                      }}
                      className="sd-input mt-1 text-xs"
                    />
                  </label>
                </div>
              ) : (
                <p className="text-[11px] text-[var(--mute)]">
                  Appears in the All-day / Tasks area without blocking a time slot.
                </p>
              )}

              {schedError && (
                <p className="text-[11px] font-semibold text-[var(--bad)]">{schedError}</p>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--line)] pt-3">
              {linkedBlockByTodoId.has(scheduleTodo.id) ||
              resolveEffectiveCalendarDate(scheduleTodo) !== null ? (
                <button
                  type="button"
                  onClick={() => handleUnscheduleTodo(scheduleTodo.id)}
                  className="sd-btn px-3 py-1.5 text-xs text-[var(--bad)]"
                >
                  Remove from Calendar
                </button>
              ) : (
                <span />
              )}
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setScheduleTodo(null)}
                  className="sd-btn px-3 py-1.5 text-xs"
                >
                  Cancel
                </button>
                <button type="submit" className="sd-btn-pri px-4 py-1.5 text-xs">
                  Save to Calendar
                </button>
              </div>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
