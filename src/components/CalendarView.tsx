import { DragEvent, FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  Brain,
  CalendarDays,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  ListTodo,
  Play,
  Plus,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type { AppNavigateFn } from '../app/navigation';
import { getVisibleNoteTopics, normalizeSubjectRef, UNCATEGORIZED_SUBJECT_ID } from '../domain/resources';
import {
  isExamCalendarBlock,
  isExamTitle,
  normalizePlannerGroups,
  resolveCalendarBlockColor,
  resolveTaskGroupInfo,
} from '../lib/plannerGroups';
import {
  buildLinkedBlockMap,
  createCanonicalTask,
  deduplicateLinkedCalendarBlocks,
  getCalendarItemsForDate,
  isValidIsoDate,
  isValidTimeHHMM,
  moveOrUpdateCalendarBlock,
  removeCalendarBlockAndUnscheduleTask,
  resolveEffectiveCalendarDate,
  scheduleTaskOnCalendar,
  unscheduleTaskFromCalendar,
  updateCanonicalTask,
} from '../lib/plannerCalendarSync';
import {
  autoGenerateStudySchedule,
  DEFAULT_PLANNER_PREFS,
  getUnifiedExamsForWorkspace,
  makeId,
  UnifiedExamItem,
} from '../lib/workspaceStore';
import { CalendarStudyBlock, TodoTaskItem, WorkspaceData } from '../types';

interface CalendarViewProps {
  workspace: WorkspaceData;
  onUpdateWorkspace: (updater: (prev: WorkspaceData) => WorkspaceData) => void;
  onStartSession: (subjectName: string) => void;
  onOpenPlanner?: () => void;
  onNavigate?: AppNavigateFn;
  focusDate?: string | null;
  sidebarOpen?: boolean;
}

type CalViewMode = 'month' | 'week' | 'day' | 'agenda';
type QuickAddTab = 'task' | 'session' | 'exam' | 'busy';

const DAYS_SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const DURATION_OPTIONS = [15, 25, 30, 45, 60, 75, 90, 120];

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

function getMondayIso(iso: string): string {
  return addDaysIso(iso, -dowMon0(iso));
}

function addMinutesToTime(start: string, mins: number): string {
  const [h, m] = (start || '09:00').split(':').map(Number);
  const tot =
    (((Number.isFinite(h) ? h : 9) * 60 + (Number.isFinite(m) ? m : 0) + mins) % (24 * 60) +
      24 * 60) %
    (24 * 60);
  return `${String(Math.floor(tot / 60)).padStart(2, '0')}:${String(tot % 60).padStart(2, '0')}`;
}

function timeToMins(t: string): number {
  const [h, m] = (t || '00:00').split(':').map(Number);
  return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
}

function formatDate(iso: string, opts: Intl.DateTimeFormatOptions): string {
  return new Date(`${iso}T12:00:00`).toLocaleDateString('en-GB', opts);
}

function formatShortExamDate(iso: string): string {
  return formatDate(iso, { day: 'numeric', month: 'short' });
}

function daysBetweenIso(fromIso: string, toIso: string): number {
  const a = new Date(`${fromIso}T12:00:00`).getTime();
  const b = new Date(`${toIso}T12:00:00`).getTime();
  return Math.round((b - a) / 86400000);
}

const KIND_LABELS: Record<CalendarStudyBlock['kind'], string> = {
  revision: 'Revision',
  flashcards: 'Flashcards',
  'past-paper': 'Exam practice',
  exam: 'Exam',
  busy: 'Busy',
};

export function CalendarView({
  workspace,
  onUpdateWorkspace,
  onStartSession,
  onOpenPlanner,
  onNavigate,
  focusDate,
  sidebarOpen = true,
}: CalendarViewProps) {
  const todayStr = useMemo(() => getLocalTodayIso(), []);
  const calPrefs = workspace.calendarPrefs;
  const compactLayout = Boolean(calPrefs?.compactLayout);
  const showCompletedTasks = calPrefs?.showCompletedTasks !== false;
  const [calMode, setCalMode] = useState<CalViewMode>(
    () => calPrefs?.defaultView || 'week'
  );
  const [refDate, setRefDate] = useState<string>(() => focusDate || todayStr);

  useEffect(() => {
    if (calPrefs?.defaultView) {
      setCalMode(calPrefs.defaultView);
    }
  }, [calPrefs?.defaultView]);

  useEffect(() => {
    if (focusDate && isValidIsoDate(focusDate)) {
      setRefDate(focusDate);
    }
  }, [focusDate]);

  const linkableNotes = useMemo(() => getVisibleNoteTopics(workspace), [workspace]);

  // Active modals / popovers & integrated sidebar state
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const [quickAddTab, setQuickAddTab] = useState<QuickAddTab>('session');
  const [autoPlanOpen, setAutoPlanOpen] = useState(false);
  const [sidebarTaskFilter, setSidebarTaskFilter] = useState<'unscheduled' | 'all'>('unscheduled');
  const [sidebarQuickTitle, setSidebarQuickTitle] = useState('');
  const [sidebarQuickDue, setSidebarQuickDue] = useState('');
  const [editingBlockId, setEditingBlockId] = useState<string | null>(null);
  const [editingFallbackExam, setEditingFallbackExam] = useState<UnifiedExamItem | null>(null);
  const [editingTodoId, setEditingTodoId] = useState<string | null>(null);

  // Drag-and-drop rescheduling blocks OR scheduling Planner tasks onto days
  const [dragBlockId, setDragBlockId] = useState<string | null>(null);
  const [dragTodoId, setDragTodoId] = useState<string | null>(null);
  const [dragOverDate, setDragOverDate] = useState<string | null>(null);

  // Subtle toast notification
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const showToast = (msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToastMsg(null), 2800);
  };
  useEffect(() => {
    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  // Close modals on Escape
  useEffect(() => {
    if (
      !quickAddOpen &&
      !autoPlanOpen &&
      !editingBlockId &&
      !editingFallbackExam &&
      !editingTodoId
    ) {
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setQuickAddOpen(false);
        setAutoPlanOpen(false);
        setEditingBlockId(null);
        setEditingFallbackExam(null);
        setEditingTodoId(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [quickAddOpen, autoPlanOpen, editingBlockId, editingFallbackExam, editingTodoId]);

  // Quick-Add form state
  const [qaSubjId, setQaSubjId] = useState<string>(() => workspace.subjects[0]?.id || '');
  const [qaGroupId, setQaGroupId] = useState<string>('');
  const [qaDate, setQaDate] = useState<string>(todayStr);
  const [qaDueDate, setQaDueDate] = useState<string>('');
  const [qaTime, setQaTime] = useState<string>('17:00');
  const [qaEndTime, setQaEndTime] = useState<string>('18:00');
  const [qaMins, setQaMins] = useState<number>(45);
  const [qaKind, setQaKind] = useState<'revision' | 'flashcards' | 'past-paper'>('revision');
  const [qaTitle, setQaTitle] = useState<string>('');
  const [qaTaskTimed, setQaTaskTimed] = useState<boolean>(false);

  // Opt-in timed scheduling state for Edit Task modal
  const [taskEditTimed, setTaskEditTimed] = useState<boolean>(false);
  const [taskEditCalDate, setTaskEditCalDate] = useState<string>('');
  const [taskEditTime, setTaskEditTime] = useState<string>('');
  const [taskEditDur, setTaskEditDur] = useState<string>('');

  // Auto-Plan modal state (subject-only!)
  const prefs = workspace.plannerPrefs || DEFAULT_PLANNER_PREFS;
  const [apStartDate, setApStartDate] = useState<string>(todayStr);
  const [apDaysAhead, setApDaysAhead] = useState<number>(14);
  const [apDuration, setApDuration] = useState<number>(45);
  const [apBreakMins, setApBreakMins] = useState<number>(10);
  const [apBoostExams, setApBoostExams] = useState<boolean>(true);
  const [apAvoidBackToBack, setApAvoidBackToBack] = useState<boolean>(true);
  const [apShowDayHours, setApShowDayHours] = useState<boolean>(false);
  const [apSelectedSubjIds, setApSelectedSubjIds] = useState<string[]>(() =>
    workspace.subjects.map((s) => s.id)
  );
  const [apWeights, setApWeights] = useState<Record<string, 1 | 2 | 3>>(() => {
    const out: Record<string, 1 | 2 | 3> = {};
    for (const s of workspace.subjects) out[s.id] = s.weight || 2;
    return out;
  });

  // Fallback exam edit fields
  const [fbDate, setFbDate] = useState<string>('');
  const [fbTime, setFbTime] = useState<string>('09:00');
  const [fbMins, setFbMins] = useState<number>(90);
  const [fbTitle, setFbTitle] = useState<string>('');

  const subjById = useMemo(
    () => new Map(workspace.subjects.map((s) => [s.id, s])),
    [workspace.subjects]
  );

  const allExams = useMemo(
    () => getUnifiedExamsForWorkspace(workspace.subjects, workspace.calendarBlocks),
    [workspace.subjects, workspace.calendarBlocks]
  );

  const upcomingExams = useMemo(
    () => allExams.filter((ex) => ex.date >= todayStr),
    [allExams, todayStr]
  );

  const examsByDate = useMemo(() => {
    const map = new Map<string, UnifiedExamItem[]>();
    for (const ex of allExams) {
      const list = map.get(ex.date) || [];
      list.push(ex);
      map.set(ex.date, list);
    }
    return map;
  }, [allExams]);

  const dedupedBlocks = useMemo(
    () => deduplicateLinkedCalendarBlocks(workspace.calendarBlocks),
    [workspace.calendarBlocks]
  );

  const blocksByDate = useMemo(() => {
    const map = new Map<string, CalendarStudyBlock[]>();
    for (const b of dedupedBlocks) {
      if (isExamCalendarBlock(b)) continue;
      if (!showCompletedTasks && b.done && b.todoId) continue;
      const list = map.get(b.date) || [];
      list.push(b);
      map.set(b.date, list);
    }
    map.forEach((arr) => arr.sort((a, b) => a.startTime.localeCompare(b.startTime)));
    return map;
  }, [dedupedBlocks, showCompletedTasks]);

  const plannerGroups = useMemo(
    () => normalizePlannerGroups(workspace.plannerGroups),
    [workspace.plannerGroups]
  );

  const linkedBlockByTodoId = useMemo(
    () => buildLinkedBlockMap(dedupedBlocks),
    [dedupedBlocks]
  );

  const openTodos = useMemo(
    () =>
      workspace.todos
        .filter((t) => !t.done && !t.subjectOnly)
        .sort((a, b) => {
          const da = resolveEffectiveCalendarDate(a) || a.dueDate || '9999';
          const db = resolveEffectiveCalendarDate(b) || b.dueDate || '9999';
          return da.localeCompare(db) || b.priority - a.priority;
        }),
    [workspace.todos]
  );

  const unscheduledTodos = useMemo(
    () =>
      openTodos.filter(
        (t) => !linkedBlockByTodoId.has(t.id) && resolveEffectiveCalendarDate(t) === null
      ),
    [openTodos, linkedBlockByTodoId]
  );

  const todosByDate = useMemo(() => {
    const map = new Map<string, TodoTaskItem[]>();
    const candidateDates = new Set<string>();
    for (const t of workspace.todos) {
      const eff = resolveEffectiveCalendarDate(t);
      if (eff) candidateDates.add(eff);
    }
    for (const iso of candidateDates) {
      const { dateOnlyTasks } = getCalendarItemsForDate(
        workspace.todos,
        dedupedBlocks,
        iso,
        examsByDate.get(iso)
      );
      const filtered = showCompletedTasks
        ? dateOnlyTasks
        : dateOnlyTasks.filter((t) => !t.done);
      if (filtered.length > 0) {
        map.set(iso, filtered);
      }
    }
    return map;
  }, [workspace.todos, dedupedBlocks, examsByDate, showCompletedTasks]);

  const editingBlock = useMemo(
    () => workspace.calendarBlocks.find((b) => b.id === editingBlockId) || null,
    [workspace.calendarBlocks, editingBlockId]
  );

  const editingTodo = useMemo(
    () => workspace.todos.find((t) => t.id === editingTodoId) || null,
    [workspace.todos, editingTodoId]
  );

  useEffect(() => {
    if (!editingTodo) return;
    const linked = linkedBlockByTodoId.get(editingTodo.id);
    const effCal = linked?.date || resolveEffectiveCalendarDate(editingTodo) || '';
    setTaskEditCalDate(effCal);
    setTaskEditTimed(Boolean(linked));
    setTaskEditTime(linked?.startTime || '');
    setTaskEditDur(linked ? String(linked.durationMins) : '');
  }, [editingTodo?.id]);

  const autoPlannedCount = useMemo(
    () =>
      workspace.calendarBlocks.filter(
        (b) => !b.manual && !b.done && b.kind !== 'busy' && b.kind !== 'exam'
      ).length,
    [workspace.calendarBlocks]
  );

  const plannedStudyCount = useMemo(
    () => workspace.calendarBlocks.filter((b) => b.kind !== 'busy' && b.kind !== 'exam').length,
    [workspace.calendarBlocks]
  );

  const completedStudyCount = useMemo(
    () =>
      workspace.calendarBlocks.filter((b) => b.kind !== 'busy' && b.kind !== 'exam' && b.done)
        .length,
    [workspace.calendarBlocks]
  );

  const openQuickAddForDate = (dateIso: string, tab: QuickAddTab = 'session') => {
    const existing = blocksByDate.get(dateIso) || [];
    let suggestedStart = dowMon0(dateIso) >= 5 ? prefs.weekendStart || '10:00' : prefs.weekdayStart || '16:30';
    if (tab === 'exam') {
      suggestedStart = '09:00';
    } else if (existing.length > 0) {
      const last = existing[existing.length - 1];
      const lastEnd = last.endTime || addMinutesToTime(last.startTime, last.durationMins);
      if (timeToMins(lastEnd) < 21 * 60) {
        suggestedStart = addMinutesToTime(lastEnd, 10);
      }
    }
    setQuickAddTab(tab);
    setQaDate(dateIso);
    setQaDueDate('');
    setQaTaskTimed(false);
    setQaTime(suggestedStart);
    setQaEndTime(addMinutesToTime(suggestedStart, 60));
    setQaMins(tab === 'exam' ? 90 : 45);
    setQaKind('revision');
    setQaGroupId('');
    setQaTitle('');
    if (!qaSubjId && workspace.subjects[0]) {
      setQaSubjId(workspace.subjects[0].id);
    }
    setQuickAddOpen(true);
  };

  const openAutoPlanModal = () => {
    setApStartDate(todayStr);
    const validIds = apSelectedSubjIds.filter((id) => subjById.has(id));
    setApSelectedSubjIds(validIds.length > 0 ? validIds : workspace.subjects.map((s) => s.id));
    const nextW: Record<string, 1 | 2 | 3> = { ...apWeights };
    for (const s of workspace.subjects) {
      if (!nextW[s.id]) nextW[s.id] = s.weight || 2;
    }
    setApWeights(nextW);
    setAutoPlanOpen(true);
  };

  const openExamEditor = (ex: UnifiedExamItem) => {
    if (ex.blockId) {
      setEditingBlockId(ex.blockId);
    } else {
      setEditingFallbackExam(ex);
      setFbDate(ex.date);
      setFbTime(ex.startTime || '09:00');
      setFbMins(ex.durationMins || 90);
      setFbTitle(ex.displayLabel);
    }
  };

  const handleSaveFallbackExam = (e: FormEvent) => {
    e.preventDefault();
    if (!editingFallbackExam || !fbDate) return;
    const subjId = editingFallbackExam.subjectId;
    const isCustomTimeOrTitle =
      fbTime !== '09:00' ||
      fbMins !== 90 ||
      fbTitle.trim() !== editingFallbackExam.displayLabel;

    onUpdateWorkspace((prev) => {
      const nextSubjects = subjId
        ? prev.subjects.map((s) => (s.id === subjId ? { ...s, examDate: fbDate } : s))
        : prev.subjects;
      const nextBlocks = isCustomTimeOrTitle
        ? [
            ...prev.calendarBlocks,
            {
              id: makeId('blk'),
              date: fbDate,
              startTime: fbTime || '09:00',
              durationMins: fbMins || 90,
              title: fbTitle.trim() || editingFallbackExam.displayLabel,
              subjectId: subjId,
              kind: 'exam' as const,
              done: false,
              manual: true,
            },
          ]
        : prev.calendarBlocks;
      return {
        ...prev,
        subjects: nextSubjects,
        calendarBlocks: nextBlocks,
        updatedAt: new Date().toISOString(),
      };
    });
    setEditingFallbackExam(null);
    showToast('Exam date updated');
  };

  const handleRemoveFallbackExam = () => {
    if (!editingFallbackExam?.subjectId) return;
    const subjId = editingFallbackExam.subjectId;
    onUpdateWorkspace((prev) => ({
      ...prev,
      subjects: prev.subjects.map((s) => (s.id === subjId ? { ...s, examDate: '' } : s)),
      updatedAt: new Date().toISOString(),
    }));
    setEditingFallbackExam(null);
    showToast('Exam date removed');
  };

  const stepPeriod = (dir: -1 | 1) => {
    if (calMode === 'month') {
      const dt = new Date(`${refDate.slice(0, 8)}01T12:00:00`);
      dt.setMonth(dt.getMonth() + dir);
      setRefDate(dt.toISOString().slice(0, 10));
    } else if (calMode === 'week') {
      setRefDate(addDaysIso(refDate, dir * 7));
    } else if (calMode === 'day') {
      setRefDate(addDaysIso(refDate, dir));
    } else {
      setRefDate(addDaysIso(refDate, dir * 14));
    }
  };

  const periodTitle = useMemo(() => {
    if (calMode === 'month') {
      return formatDate(refDate, { month: 'long', year: 'numeric' });
    }
    if (calMode === 'week') {
      const wk = getMondayIso(refDate);
      return `${formatDate(wk, { day: 'numeric', month: 'short' })} – ${formatDate(
        addDaysIso(wk, 6),
        { day: 'numeric', month: 'short', year: 'numeric' }
      )}`;
    }
    if (calMode === 'day') {
      return formatDate(refDate, { weekday: 'long', day: 'numeric', month: 'long' });
    }
    return `Next 14 days from ${formatDate(refDate, { day: 'numeric', month: 'short' })}`;
  }, [calMode, refDate]);

  const weekDayList = useMemo(() => {
    if (calMode === 'day') return [refDate];
    const monday = getMondayIso(refDate);
    return Array.from({ length: 7 }, (_, i) => addDaysIso(monday, i));
  }, [calMode, refDate]);

  const monthCells = useMemo(() => {
    const first = `${refDate.slice(0, 8)}01`;
    const startGrid = addDaysIso(first, -dowMon0(first));
    const currentYm = refDate.slice(0, 7);
    const out: Array<{ iso: string; outside: boolean }> = [];
    for (let k = 0; k < 42; k++) {
      const d = addDaysIso(startGrid, k);
      const outside = d.slice(0, 7) !== currentYm;
      if (k >= 35 && outside && dowMon0(d) === 0) break;
      out.push({ iso: d, outside });
    }
    return out;
  }, [refDate]);

  const agendaDays = useMemo(() => {
    const out: string[] = [];
    for (let k = 0; k < 14; k++) {
      const d = addDaysIso(refDate, k);
      if (
        (blocksByDate.get(d)?.length || 0) > 0 ||
        (examsByDate.get(d)?.length || 0) > 0 ||
        (todosByDate.get(d)?.length || 0) > 0
      ) {
        out.push(d);
      }
    }
    return out;
  }, [refDate, blocksByDate, examsByDate, todosByDate]);

  const updatePrefs = (patch: Partial<typeof prefs>) => {
    onUpdateWorkspace((prev) => ({
      ...prev,
      plannerPrefs: {
        ...(prev.plannerPrefs || DEFAULT_PLANNER_PREFS),
        ...patch,
      },
      updatedAt: new Date().toISOString(),
    }));
  };

  const applyPacePreset = (weekdayHrs: number, weekendHrs: number) => {
    updatePrefs({
      availHours: [
        weekdayHrs,
        weekdayHrs,
        weekdayHrs,
        weekdayHrs,
        weekdayHrs,
        weekendHrs,
        weekendHrs,
      ],
    });
  };

  const handleAvailChange = (idx: number, val: number) => {
    const clamped = Math.max(0, Math.min(12, Number(val) || 0));
    const next = [...prefs.availHours];
    next[idx] = clamped;
    updatePrefs({ availHours: next });
  };

  // Live Auto-Plan preview count (without mutating state)
  const autoPlanPreviewCount = useMemo(() => {
    if (!autoPlanOpen || apSelectedSubjIds.length === 0) return 0;
    const simulated = autoGenerateStudySchedule(workspace, {
      startDate: apStartDate,
      daysAhead: apDaysAhead,
      durationMins: apDuration,
      breakMins: apBreakMins,
      weekdayStart: prefs.weekdayStart,
      weekendStart: prefs.weekendStart,
      availHours: prefs.availHours,
      subjectIds: apSelectedSubjIds,
      subjectWeights: apWeights,
      boostCloseExams: apBoostExams,
      avoidBackToBack: apAvoidBackToBack,
    });
    const keptCount = workspace.calendarBlocks.filter(
      (b) =>
        b.done ||
        b.kind === 'exam' ||
        b.kind === 'busy' ||
        b.manual ||
        b.date < apStartDate
    ).length;
    return Math.max(0, simulated.length - keptCount);
  }, [
    autoPlanOpen,
    workspace,
    apStartDate,
    apDaysAhead,
    apDuration,
    apBreakMins,
    prefs.weekdayStart,
    prefs.weekendStart,
    prefs.availHours,
    apSelectedSubjIds,
    apWeights,
    apBoostExams,
    apAvoidBackToBack,
  ]);

  const handleRunAutoPlan = () => {
    if (apSelectedSubjIds.length === 0) return;
    let added = 0;
    onUpdateWorkspace((prev) => {
      const keptCount = prev.calendarBlocks.filter(
        (b) =>
          b.done ||
          b.kind === 'exam' ||
          b.kind === 'busy' ||
          b.manual ||
          b.date < apStartDate
      ).length;
      const nextBlocks = autoGenerateStudySchedule(prev, {
        startDate: apStartDate,
        daysAhead: apDaysAhead,
        durationMins: apDuration,
        breakMins: apBreakMins,
        weekdayStart: prefs.weekdayStart,
        weekendStart: prefs.weekendStart,
        availHours: prefs.availHours,
        subjectIds: apSelectedSubjIds,
        subjectWeights: apWeights,
        boostCloseExams: apBoostExams,
        avoidBackToBack: apAvoidBackToBack,
      });
      added = Math.max(0, nextBlocks.length - keptCount);
      return {
        ...prev,
        calendarBlocks: nextBlocks,
        updatedAt: new Date().toISOString(),
      };
    });
    setAutoPlanOpen(false);
    showToast(`Planned ${added} subject block${added === 1 ? '' : 's'}. Exams & manual blocks kept.`);
  };

  // Clears ONLY auto-planned study blocks — NEVER touches exam dates, busy blocks, done or manual blocks!
  const handleClearAutoPlanned = () => {
    onUpdateWorkspace((prev) => ({
      ...prev,
      calendarBlocks: prev.calendarBlocks.filter(
        (b) => b.manual || b.done || b.kind === 'busy' || b.kind === 'exam'
      ),
      updatedAt: new Date().toISOString(),
    }));
    showToast('Cleared auto-planned sessions. Exam dates & manual blocks kept.');
  };

  const handleQuickAddSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!qaDate) return;

    if (quickAddTab === 'task') {
      const clean = qaTitle.trim();
      if (!clean) return;
      const isExam = isExamTitle(clean);
      const task = createCanonicalTask({
        title: clean,
        subjectId: qaSubjId || undefined,
        dueDate: qaDueDate || '',
        calendarDate: qaDate,
        category: isExam ? 'exam' : qaGroupId || plannerGroups[0]?.id || 'oth',
        priority: 0,
        done: false,
        addedToday: qaDate === todayStr ? todayStr : '',
      });
      onUpdateWorkspace((prev) => {
        const withTask: WorkspaceData = {
          ...prev,
          todos: [task, ...prev.todos],
          updatedAt: new Date().toISOString(),
        };
        if (qaTaskTimed && isValidTimeHHMM(qaTime) && qaMins >= 5) {
          return scheduleTaskOnCalendar(withTask, {
            todoId: task.id,
            date: qaDate,
            timed: true,
            startTime: qaTime,
            durationMins: qaMins,
          });
        }
        return withTask;
      });
      setQuickAddOpen(false);
      showToast(`Added task "${clean}" on ${formatShortExamDate(qaDate)}`);
      return;
    }

    if (quickAddTab === 'busy') {
      const sMins = timeToMins(qaTime);
      const eMins = timeToMins(qaEndTime);
      const dur = eMins > sMins ? eMins - sMins : 60;
      const endStr = eMins > sMins ? qaEndTime : addMinutesToTime(qaTime, 60);
      const blk: CalendarStudyBlock = {
        id: makeId('blk'),
        date: qaDate,
        startTime: qaTime || '10:00',
        endTime: endStr,
        durationMins: dur,
        title: qaTitle.trim() || 'Busy',
        kind: 'busy',
        done: false,
        manual: true,
      };
      onUpdateWorkspace((prev) => ({
        ...prev,
        calendarBlocks: [...prev.calendarBlocks, blk],
        updatedAt: new Date().toISOString(),
      }));
      setQuickAddOpen(false);
      showToast(`Added busy time on ${formatShortExamDate(qaDate)}`);
      return;
    }

    const subj = qaSubjId ? subjById.get(qaSubjId) : undefined;
    if (quickAddTab === 'exam') {
      const title = qaTitle.trim() || (subj ? `${subj.name} Exam` : 'Exam');
      const blk: CalendarStudyBlock = {
        id: makeId('blk'),
        date: qaDate,
        startTime: qaTime || '09:00',
        durationMins: qaMins || 90,
        title,
        subjectId: subj?.id,
        kind: 'exam',
        done: false,
        manual: true,
      };
      onUpdateWorkspace((prev) => ({
        ...prev,
        // If subject has no exam date yet, also sync it cleanly
        subjects:
          subj && !subj.examDate
            ? prev.subjects.map((s) => (s.id === subj.id ? { ...s, examDate: qaDate } : s))
            : prev.subjects,
        calendarBlocks: [...prev.calendarBlocks, blk],
        updatedAt: new Date().toISOString(),
      }));
      setQuickAddOpen(false);
      showToast(`Added exam: ${title} (${formatShortExamDate(qaDate)})`);
      return;
    }

    // Study session (subject-focused clean title + synced group color)
    const fallbackTitle = subj ? subj.name : KIND_LABELS[qaKind];
    const blk: CalendarStudyBlock = {
      id: makeId('blk'),
      date: qaDate,
      startTime: qaTime || '17:00',
      durationMins: qaMins || 45,
      title: qaTitle.trim() || fallbackTitle,
      subjectId: subj?.id,
      groupId: qaGroupId || undefined,
      kind: qaKind,
      done: false,
      manual: true,
    };
    onUpdateWorkspace((prev) => ({
      ...prev,
      calendarBlocks: [...prev.calendarBlocks, blk],
      updatedAt: new Date().toISOString(),
    }));
    setQuickAddOpen(false);
    showToast(`Added ${blk.title} on ${formatShortExamDate(qaDate)}`);
  };

  const handlePatchBlock = (id: string, patch: Partial<CalendarStudyBlock>) => {
    onUpdateWorkspace((prev) => {
      const target = prev.calendarBlocks.find((b) => b.id === id);
      const normalizedPatch: Partial<CalendarStudyBlock> = { ...patch };
      if (
        target?.kind === 'busy' &&
        (patch.startTime !== undefined || patch.durationMins !== undefined)
      ) {
        normalizedPatch.endTime = addMinutesToTime(
          patch.startTime ?? target.startTime,
          patch.durationMins ?? target.durationMins
        );
      }
      return moveOrUpdateCalendarBlock(prev, id, normalizedPatch);
    });
  };

  const handleDuplicateBlock = (blk: CalendarStudyBlock) => {
    const nextDate = addDaysIso(blk.date, 1);
    const copy: CalendarStudyBlock = {
      ...blk,
      id: makeId('blk'),
      todoId: undefined,
      date: nextDate,
      done: false,
      manual: true,
    };
    onUpdateWorkspace((prev) => ({
      ...prev,
      calendarBlocks: [...prev.calendarBlocks, copy],
      updatedAt: new Date().toISOString(),
    }));
    setEditingBlockId(copy.id);
    showToast(`Duplicated to ${formatShortExamDate(nextDate)}`);
  };

  const handleDeleteBlock = (id: string) => {
    const target = workspace.calendarBlocks.find((b) => b.id === id);
    onUpdateWorkspace((prev) => removeCalendarBlockAndUnscheduleTask(prev, id));
    if (editingBlockId === id) setEditingBlockId(null);
    if (target?.todoId) {
      showToast('Removed from Calendar — task kept in Planner');
    }
  };

  const handleToggleTodo = (todoId: string) => {
    onUpdateWorkspace((prev) => {
      const target = prev.todos.find((t) => t.id === todoId);
      const nextDone = target ? !target.done : true;
      return updateCanonicalTask(prev, todoId, {
        done: nextDone,
        doneAt: nextDone ? todayStr : undefined,
      });
    });
  };

  const handleUpdateTodo = (todoId: string, patch: Partial<TodoTaskItem>) => {
    onUpdateWorkspace((prev) => updateCanonicalTask(prev, todoId, patch));
  };

  const handleSidebarAddTodo = (e: FormEvent) => {
    e.preventDefault();
    const clean = sidebarQuickTitle.trim();
    if (!clean) return;
    const isExam = isExamTitle(clean);
    const matchedSubj = workspace.subjects.find(
      (s) => s.name && clean.toLowerCase().includes(s.name.toLowerCase())
    );
    const item = createCanonicalTask({
      title: clean,
      subjectId: matchedSubj?.id,
      dueDate: sidebarQuickDue || '',
      calendarDate: sidebarQuickDue ? sidebarQuickDue : null,
      priority: 0,
      done: false,
      category: isExam ? 'exam' : plannerGroups[0]?.id || 'oth',
      starred: false,
      addedToday: sidebarQuickDue === todayStr ? todayStr : '',
      tags: [],
      steps: [],
      note: '',
      repeat: '',
    });
    onUpdateWorkspace((prev) => ({
      ...prev,
      todos: [item, ...prev.todos],
      updatedAt: new Date().toISOString(),
    }));
    setSidebarQuickTitle('');
    setSidebarQuickDue('');
    showToast(`Added "${clean}" to Planner`);
  };

  const handleScheduleTodoToCalendar = (td: TodoTaskItem, targetDate?: string) => {
    const dateIso =
      targetDate && isValidIsoDate(targetDate)
        ? targetDate
        : isValidIsoDate(td.dueDate)
        ? td.dueDate
        : refDate;
    onUpdateWorkspace((prev) =>
      scheduleTaskOnCalendar(prev, { todoId: td.id, date: dateIso, timed: false })
    );
    showToast(`Added "${td.title}" to ${formatShortExamDate(dateIso)} (all-day)`);
  };

  const handleUnscheduleTodo = (todoId: string) => {
    onUpdateWorkspace((prev) => unscheduleTaskFromCalendar(prev, todoId));
    setTaskEditCalDate('');
    setTaskEditTimed(false);
    setTaskEditTime('');
    setTaskEditDur('');
    showToast('Removed from Calendar — task kept in Planner');
  };

  const handleDropOnDay = (targetIso: string) => {
    if (dragTodoId) {
      const td = workspace.todos.find((t) => t.id === dragTodoId);
      setDragTodoId(null);
      setDragBlockId(null);
      setDragOverDate(null);
      if (td) handleScheduleTodoToCalendar(td, targetIso);
      return;
    }
    if (!dragBlockId) return;
    const blk = workspace.calendarBlocks.find((b) => b.id === dragBlockId);
    setDragBlockId(null);
    setDragOverDate(null);
    if (!blk || blk.date === targetIso) return;
    handlePatchBlock(blk.id, { date: targetIso });
    showToast(`Moved "${blk.title}" to ${formatShortExamDate(targetIso)}`);
  };

  const blockAccentColor = (b: CalendarStudyBlock): string =>
    resolveCalendarBlockColor(b, plannerGroups, b.subjectId ? subjById.get(b.subjectId) : undefined);

  const daysUntilLastExam = useMemo(() => {
    if (upcomingExams.length === 0) return null;
    const last = upcomingExams[upcomingExams.length - 1];
    return Math.max(1, Math.min(90, daysBetweenIso(apStartDate, last.date) + 1));
  }, [upcomingExams, apStartDate]);

  return (
    <div className="h-full overflow-y-auto bg-[var(--bg)]">
      {toastMsg && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-16 right-3 z-50 rounded-lg border border-[var(--line)] bg-[var(--ink)] px-3.5 py-2 text-xs font-semibold text-[var(--bg)] shadow-lg md:bottom-5 md:right-5"
        >
          {toastMsg}
        </div>
      )}

      <div className="mx-auto max-w-7xl space-y-4 px-4 py-5 sm:px-6">
        {/* Clean Compact Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--line)] pb-4">
          <div>
            <h1 className="font-display text-2xl font-extrabold tracking-tight text-[var(--ink)]">
              Calendar
            </h1>
            <p className="font-mono-num mt-0.5 text-xs text-[var(--mute)] tabular-nums">
              {plannedStudyCount} sessions · {completedStudyCount} done · {upcomingExams.length}{' '}
              upcoming exam{upcomingExams.length === 1 ? '' : 's'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {onOpenPlanner && (
              <button
                type="button"
                onClick={onOpenPlanner}
                className="sd-btn px-3 py-1.5 text-xs font-semibold whitespace-nowrap"
              >
                <ListTodo className="h-3.5 w-3.5 text-[var(--e3)]" aria-hidden="true" />
                <span>Planner</span>
                {openTodos.length > 0 && (
                  <span className="font-mono-num rounded bg-[var(--e3)]/15 px-1.5 py-px text-[10px] font-bold text-[var(--e3)] tabular-nums">
                    {openTodos.length}
                  </span>
                )}
                <ArrowRight className="h-3 w-3 opacity-60" aria-hidden="true" />
              </button>
            )}
            {autoPlannedCount > 0 && (
              <button
                type="button"
                onClick={handleClearAutoPlanned}
                title="Remove auto-planned sessions only (keeps all exam dates, manual sessions, and busy blocks)"
                className="sd-btn px-3 py-1.5 text-xs text-[var(--mute)] hover:text-[var(--bad)] whitespace-nowrap"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Clear auto ({autoPlannedCount})</span>
              </button>
            )}
            <button
              type="button"
              onClick={openAutoPlanModal}
              disabled={workspace.subjects.length === 0}
              className="sd-btn px-3.5 py-1.5 text-xs font-semibold whitespace-nowrap disabled:opacity-45"
            >
              <Sparkles className="h-3.5 w-3.5 text-[var(--e3)]" aria-hidden="true" />
              <span>Auto-Plan</span>
            </button>
            <button
              type="button"
              onClick={() => openQuickAddForDate(calMode === 'day' ? refDate : todayStr, 'session')}
              className="sd-btn-pri px-3.5 py-1.5 text-xs whitespace-nowrap"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Add to Calendar</span>
            </button>
          </div>
        </div>

        {/* Always-Visible Upcoming Exam Dates Bar (EXAM label always shows date) */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--line)] bg-[var(--card)] px-3.5 py-2.5">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
            <span className="text-xs font-semibold text-[var(--mute)] whitespace-nowrap">
              Exam dates:
            </span>
            {upcomingExams.length === 0 ? (
              <span className="text-xs text-[var(--mute)]">None scheduled yet</span>
            ) : (
              upcomingExams.slice(0, 8).map((ex) => {
                const dLeft = daysBetweenIso(todayStr, ex.date);
                return (
                  <button
                    key={ex.id}
                    type="button"
                    onClick={() => {
                      setRefDate(ex.date);
                      if (calMode === 'month') setCalMode('week');
                    }}
                    title={`Jump to ${ex.displayLabel} on ${formatShortExamDate(ex.date)} (${ex.startTime})`}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-[#111827] bg-[#FDE047] px-2.5 py-1 text-xs font-bold text-[#111827] transition-opacity hover:opacity-90 whitespace-nowrap"
                  >
                    <span className="font-mono-num rounded bg-[#111827] px-1.5 py-0.5 text-[10px] font-black tracking-wide text-[#FDE047] tabular-nums">
                      EXAM · {formatShortExamDate(ex.date)}
                    </span>
                    <span className="max-w-[160px] truncate">{ex.displayLabel}</span>
                    <span className="font-mono-num text-[11px] font-bold text-[#111827]/80 tabular-nums">
                      {dLeft === 0 ? 'today' : `${dLeft}d`}
                    </span>
                  </button>
                );
              })
            )}
            {upcomingExams.length > 8 && (
              <span className="font-mono-num text-[11px] text-[var(--mute)] tabular-nums">
                +{upcomingExams.length - 8} more
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => openQuickAddForDate(refDate, 'exam')}
            className="sd-btn px-2.5 py-1 text-[11px] font-semibold whitespace-nowrap shrink-0"
          >
            <Plus className="h-3 w-3" aria-hidden="true" />
            <span>Add Exam</span>
          </button>
        </div>

        {/* Main Workspace: Smooth Drop-In Planner Tasks Sidebar + Calendar Surface */}
        <div className="flex flex-col lg:flex-row lg:items-start">
          {/* Smooth Drop-In Tasks Sidebar (toggled by TopBar three-line button) */}
          <aside
            aria-hidden={!sidebarOpen}
            className={`grid shrink-0 transition-[grid-template-rows,width,opacity,transform,margin] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] lg:block lg:overflow-hidden ${
              sidebarOpen
                ? 'mb-4 grid-rows-[1fr] opacity-100 translate-y-0 lg:mb-0 lg:mr-5 lg:w-[272px] lg:translate-x-0 lg:translate-y-0'
                : 'pointer-events-none mb-0 grid-rows-[0fr] opacity-0 -translate-y-1.5 lg:mr-0 lg:w-0 lg:-translate-x-2 lg:translate-y-0'
            }`}
          >
            <div className="min-h-0 overflow-hidden">
              <div className="sd-card flex w-full flex-col gap-3 p-3.5 lg:w-[272px]">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <ListTodo className="h-4 w-4 text-[var(--e3)]" aria-hidden="true" />
                    <span className="text-xs font-bold uppercase tracking-wider text-[var(--mute)]">
                      Tasks
                    </span>
                    <span className="font-mono-num rounded bg-[var(--bg)] px-1.5 py-0.5 text-[11px] font-bold text-[var(--ink)] tabular-nums">
                      {sidebarTaskFilter === 'unscheduled' ? unscheduledTodos.length : openTodos.length}
                    </span>
                  </div>
                  {onOpenPlanner && (
                    <button
                      type="button"
                      onClick={onOpenPlanner}
                      className="cursor-pointer text-[11px] font-semibold text-[var(--e3)] hover:underline whitespace-nowrap"
                    >
                      All in Planner →
                    </button>
                  )}
                </div>

                {/* Segmented Filter */}
                <div className="grid grid-cols-2 gap-1 rounded-lg border border-[var(--line)] bg-[var(--bg)] p-0.5">
                  <button
                    type="button"
                    onClick={() => setSidebarTaskFilter('unscheduled')}
                    className={`cursor-pointer rounded-md py-1 text-[11px] font-semibold transition-colors ${
                      sidebarTaskFilter === 'unscheduled'
                        ? 'bg-[var(--card)] text-[var(--ink)] shadow-xs'
                        : 'text-[var(--mute)] hover:text-[var(--ink)]'
                    }`}
                  >
                    To Schedule ({unscheduledTodos.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setSidebarTaskFilter('all')}
                    className={`cursor-pointer rounded-md py-1 text-[11px] font-semibold transition-colors ${
                      sidebarTaskFilter === 'all'
                        ? 'bg-[var(--card)] text-[var(--ink)] shadow-xs'
                        : 'text-[var(--mute)] hover:text-[var(--ink)]'
                    }`}
                  >
                    All Open ({openTodos.length})
                  </button>
                </div>

                {/* Quick-Add Planner Task */}
                <form onSubmit={handleSidebarAddTodo} className="space-y-1.5">
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={sidebarQuickTitle}
                      onChange={(e) => setSidebarQuickTitle(e.target.value)}
                      placeholder="Quick add task…"
                      className="sd-input min-w-0 flex-1 py-1.5 text-xs"
                    />
                    <button
                      type="submit"
                      aria-label="Add task"
                      className="sd-btn-pri h-8 w-8 shrink-0 p-0"
                    >
                      <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                  {sidebarQuickTitle.trim() && (
                    <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--mute)]">
                      <span>Due date:</span>
                      <input
                        type="date"
                        value={sidebarQuickDue}
                        onChange={(e) => setSidebarQuickDue(e.target.value)}
                        aria-label="Task due date"
                        className="sd-input w-auto py-0.5 text-[11px]"
                      />
                    </div>
                  )}
                </form>

                {/* Task Queue (draggable onto any day cell) */}
                <div className="max-h-[430px] space-y-1.5 overflow-y-auto pr-0.5">
                  {(() => {
                    const list =
                      sidebarTaskFilter === 'unscheduled' ? unscheduledTodos : openTodos;
                    if (list.length === 0) {
                      return (
                        <div className="rounded-lg border border-dashed border-[var(--line)] bg-[var(--bg)]/50 px-3 py-5 text-center text-xs text-[var(--mute)]">
                          {sidebarTaskFilter === 'unscheduled'
                            ? 'All open tasks are on your calendar.'
                            : 'No open Planner tasks yet.'}
                        </div>
                      );
                    }
                    return list.map((td) => {
                      const subj = td.subjectId ? subjById.get(td.subjectId) : undefined;
                      const grp = resolveTaskGroupInfo(td, plannerGroups, subj);
                      const linkedBlk = linkedBlockByTodoId.get(td.id);
                      const effCal = linkedBlk?.date || resolveEffectiveCalendarDate(td);
                      const isOverdue = Boolean(td.dueDate && td.dueDate < todayStr);
                      return (
                        <div
                          key={td.id}
                          draggable
                          onDragStart={(e: DragEvent<HTMLDivElement>) => {
                            setDragTodoId(td.id);
                            setDragBlockId(null);
                            e.dataTransfer.effectAllowed = 'move';
                            e.dataTransfer.setData('text/plain', td.id);
                          }}
                          onDragEnd={() => {
                            setDragTodoId(null);
                            setDragOverDate(null);
                          }}
                          style={{
                            borderColor: grp.isExam
                              ? '#111827'
                              : `color-mix(in srgb, ${grp.color} 35%, var(--line))`,
                            backgroundColor: grp.isExam
                              ? 'color-mix(in srgb, #FDE047 22%, var(--card))'
                              : `color-mix(in srgb, ${grp.color} 6%, var(--card))`,
                          }}
                          className={`group flex cursor-grab items-start gap-2 rounded-lg border p-2 transition-colors hover:border-[var(--ink)]/45 active:cursor-grabbing ${
                            dragTodoId === td.id ? 'opacity-40' : ''
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => handleToggleTodo(td.id)}
                            aria-label="Mark task done"
                            style={{
                              borderColor: grp.isExam ? '#111827' : grp.color,
                              backgroundColor: grp.isExam ? '#FDE047' : 'transparent',
                            }}
                            className="mt-0.5 flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded-full border-2"
                          />
                          <div className="min-w-0 flex-1">
                            <button
                              type="button"
                              onClick={() => setEditingTodoId(td.id)}
                              className="w-full cursor-pointer text-left"
                            >
                              <div className="line-clamp-2 text-xs font-semibold leading-snug text-[var(--ink)]">
                                {td.title}
                              </div>
                            </button>
                            <div className="mt-1 flex flex-wrap items-center justify-between gap-1.5">
                              <span
                                className={`text-[10px] font-medium ${
                                  isOverdue ? 'font-bold text-[var(--bad)]' : 'text-[var(--mute)]'
                                }`}
                              >
                                {grp.isExam ? 'EXAM' : grp.name}
                                {td.dueDate ? ` · due ${formatShortExamDate(td.dueDate)}` : ''}
                              </span>
                              {effCal ? (
                                <button
                                  type="button"
                                  onClick={() => setRefDate(effCal)}
                                  title={
                                    linkedBlk
                                      ? `Jump to timed block (${linkedBlk.startTime})`
                                      : 'Jump to scheduled all-day task'
                                  }
                                  className="font-mono-num cursor-pointer rounded bg-[var(--e3)]/12 px-1.5 py-0.5 text-[10px] font-bold text-[var(--e3)] tabular-nums hover:bg-[var(--e3)]/20"
                                >
                                  {formatShortExamDate(effCal)}
                                  {linkedBlk ? ` · ${linkedBlk.startTime}` : ''}
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleScheduleTodoToCalendar(td, td.dueDate || refDate)
                                  }
                                  className="cursor-pointer rounded border border-[var(--line)] bg-[var(--card)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--e3)] hover:border-[var(--e3)]"
                                >
                                  + Pin
                                </button>
                              )}
                            </div>
                          </div>
                        </div>
                      );
                    });
                  })()}
                </div>

                <p className="text-[10.5px] leading-snug text-[var(--mute)]">
                  Drag any task onto a day or click <strong>+ Pin</strong> to schedule it.
                </p>
              </div>
            </div>
          </aside>

          {/* Main Calendar Surface */}
          <section className="sd-card min-w-0 flex-1 space-y-4 p-4 sm:p-5">
          {/* Top Controls: View Mode + Period Title + Navigation */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <div className="sd-seg" role="tablist" aria-label="Calendar view mode">
                {(
                  [
                    ['week', 'Week'],
                    ['month', 'Month'],
                    ['day', 'Day'],
                    ['agenda', 'Agenda'],
                  ] as const
                ).map(([mode, label]) => (
                  <button
                    key={mode}
                    type="button"
                    aria-pressed={calMode === mode}
                    onClick={() => setCalMode(mode)}
                    className="sd-seg-btn"
                  >
                    {label}
                  </button>
                ))}
              </div>
              <h2 className="font-display text-lg font-bold text-[var(--ink)] sm:text-xl">
                {periodTitle}
              </h2>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => stepPeriod(-1)}
                aria-label="Previous period"
                className="sd-btn h-8 w-8 p-0"
              >
                <ChevronLeft className="h-4 w-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => setRefDate(todayStr)}
                className="sd-btn px-3 py-1.5 text-xs whitespace-nowrap"
              >
                Today
              </button>
              <button
                type="button"
                onClick={() => stepPeriod(1)}
                aria-label="Next period"
                className="sd-btn h-8 w-8 p-0"
              >
                <ChevronRight className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </div>

          {/* WEEK & DAY VIEWS */}
          {(calMode === 'week' || calMode === 'day') && (
            <div
              className={`grid gap-2.5 ${
                calMode === 'day' ? 'grid-cols-1' : 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-7'
              }`}
            >
              {weekDayList.map((iso) => {
                const isToday = iso === todayStr;
                const blocks = blocksByDate.get(iso) || [];
                const exams = examsByDate.get(iso) || [];
                const dayTodos = todosByDate.get(iso) || [];
                const studyBlocks = blocks.filter((b) => b.kind !== 'busy');
                const totalMins = studyBlocks.reduce((acc, b) => acc + (b.durationMins || 0), 0);
                const oneDay = calMode === 'day';
                const isDropHere = dragOverDate === iso;

                return (
                  <div
                    key={iso}
                    onDragOver={(e: DragEvent<HTMLDivElement>) => {
                      if (!dragBlockId && !dragTodoId) return;
                      e.preventDefault();
                      if (dragOverDate !== iso) setDragOverDate(iso);
                    }}
                    onDragLeave={(e: DragEvent<HTMLDivElement>) => {
                      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                        setDragOverDate((cur) => (cur === iso ? null : cur));
                      }
                    }}
                    onDrop={(e: DragEvent<HTMLDivElement>) => {
                      e.preventDefault();
                      handleDropOnDay(iso);
                    }}
                    className={`flex flex-col rounded-xl border transition-colors ${
                      compactLayout ? 'min-h-[190px] gap-1.5 p-2' : 'min-h-[240px] gap-2 p-2.5'
                    } ${
                      isDropHere
                        ? 'border-[var(--e3)] bg-[color-mix(in_srgb,var(--e3)_10%,var(--bg))] ring-1 ring-[var(--e3)]'
                        : isToday
                        ? 'border-[var(--e3)] bg-[color-mix(in_srgb,var(--e3)_5%,var(--bg))]'
                        : 'border-[var(--line)] bg-[var(--bg)]/60'
                    }`}
                  >
                    {/* Day Header with instant + Add button */}
                    <div className="flex items-center justify-between gap-1 border-b border-[var(--line)] pb-2">
                      <button
                        type="button"
                        onClick={() => {
                          setRefDate(iso);
                          setCalMode(oneDay ? 'week' : 'day');
                        }}
                        className="flex cursor-pointer items-baseline gap-1.5 text-left"
                        title={oneDay ? 'Back to week view' : `Focus on ${formatShortExamDate(iso)}`}
                      >
                        <span className="text-xs font-bold text-[var(--ink)]/75">
                          {DAYS_SHORT[dowMon0(iso)]}
                        </span>
                        <span
                          className={`font-display font-mono-num text-xl font-extrabold tabular-nums ${
                            isToday ? 'text-[var(--e3)]' : 'text-[var(--ink)]'
                          }`}
                        >
                          {Number(iso.slice(8))}
                        </span>
                      </button>

                      <div className="flex items-center gap-1">
                        {totalMins > 0 && (
                          <span className="font-mono-num text-[11px] font-semibold text-[var(--ink)]/70 tabular-nums">
                            {totalMins >= 60
                              ? `${(totalMins / 60).toFixed(totalMins % 60 === 0 ? 0 : 1)}h`
                              : `${totalMins}m`}
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={() => openQuickAddForDate(iso, 'session')}
                          title={`Add session to ${formatShortExamDate(iso)}`}
                          aria-label={`Add session to ${formatShortExamDate(iso)}`}
                          className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-md border border-transparent text-[var(--mute)] transition-colors hover:border-[var(--line)] hover:bg-[var(--card)] hover:text-[var(--ink)]"
                        >
                          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    </div>

                    {/* Exam labels (always keep date inside the EXAM badge) */}
                    {exams.map((ex) => (
                      <button
                        key={ex.id}
                        type="button"
                        onClick={() => openExamEditor(ex)}
                        className={`flex w-full cursor-pointer flex-col gap-1 rounded-lg border border-[#111827] bg-[#FDE047] text-left text-[#111827] transition-opacity hover:opacity-90 ${
                          oneDay ? 'p-3.5' : 'p-2.5'
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-1">
                          <span className="font-mono-num rounded bg-[#111827] px-1.5 py-0.5 text-[10px] font-black tracking-wide text-[#FDE047] tabular-nums">
                            EXAM · {formatShortExamDate(ex.date)}
                          </span>
                          <span className="font-mono-num text-[11px] font-bold text-[#111827]/85 tabular-nums">
                            {ex.startTime}
                          </span>
                        </div>
                        <span
                          className={`font-extrabold leading-snug text-[#111827] ${
                            oneDay ? 'text-base' : 'text-[13px]'
                          }`}
                        >
                          {ex.displayLabel}
                        </span>
                      </button>
                    ))}

                    <div className="flex-1 space-y-2">
                      {/* All-day / Date-only Tasks Section (distinct from timed events) */}
                      {dayTodos.length > 0 && (
                        <div className="space-y-1.5 rounded-lg border border-dashed border-[var(--line)] bg-[var(--card)]/65 p-1.5">
                          <div className="px-0.5 text-[10px] font-semibold text-[var(--mute)]">
                            All-day · Tasks ({dayTodos.length})
                          </div>
                          {dayTodos.map((td) => {
                            const subj = td.subjectId ? subjById.get(td.subjectId) : undefined;
                            const grpInfo = resolveTaskGroupInfo(td, plannerGroups, subj);
                            if (grpInfo.isExam) {
                              return (
                                <div
                                  key={td.id}
                                  draggable
                                  onDragStart={(e: DragEvent<HTMLDivElement>) => {
                                    setDragTodoId(td.id);
                                    setDragBlockId(null);
                                    e.dataTransfer.effectAllowed = 'move';
                                  }}
                                  onDragEnd={() => {
                                    setDragTodoId(null);
                                    setDragOverDate(null);
                                  }}
                                  className={`flex cursor-grab items-start gap-1.5 rounded-md border border-[#111827] bg-[#FDE047] text-[#111827] active:cursor-grabbing ${
                                    oneDay ? 'p-2.5' : 'p-1.5'
                                  } ${td.done ? 'opacity-55' : ''}`}
                                >
                                  <button
                                    type="button"
                                    onClick={() => handleToggleTodo(td.id)}
                                    aria-label={td.done ? 'Mark incomplete' : 'Mark complete'}
                                    className={`mt-0.5 flex h-3.5 w-3.5 shrink-0 cursor-pointer items-center justify-center rounded border border-[#111827] ${
                                      td.done ? 'bg-[#111827] text-[#FDE047]' : 'bg-transparent'
                                    }`}
                                  >
                                    {td.done && <Check className="h-2.5 w-2.5" aria-hidden="true" />}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setEditingTodoId(td.id)}
                                    className="min-w-0 flex-1 cursor-pointer text-left"
                                  >
                                    <span className="font-mono-num mr-1 rounded bg-[#111827] px-1 py-px text-[9px] font-black text-[#FDE047] tabular-nums">
                                      EXAM{td.dueDate ? ` · ${formatShortExamDate(td.dueDate)}` : ''}
                                    </span>
                                    <span
                                      className={`line-clamp-2 font-extrabold leading-snug text-[#111827] ${
                                        oneDay ? 'text-[14px]' : 'text-[12px]'
                                      } ${td.done ? 'line-through' : ''}`}
                                    >
                                      {td.title}
                                    </span>
                                  </button>
                                </div>
                              );
                            }
                            return (
                              <div
                                key={td.id}
                                draggable
                                onDragStart={(e: DragEvent<HTMLDivElement>) => {
                                  setDragTodoId(td.id);
                                  setDragBlockId(null);
                                  e.dataTransfer.effectAllowed = 'move';
                                }}
                                onDragEnd={() => {
                                  setDragTodoId(null);
                                  setDragOverDate(null);
                                }}
                                style={{
                                  backgroundColor: `color-mix(in srgb, ${grpInfo.color} 7%, var(--card))`,
                                  borderColor: `color-mix(in srgb, ${grpInfo.color} 34%, var(--line))`,
                                }}
                                className={`flex cursor-grab items-start gap-1.5 rounded-md border active:cursor-grabbing ${
                                  oneDay ? 'p-2.5' : 'p-1.5'
                                } ${td.done ? 'opacity-55' : ''}`}
                              >
                                <button
                                  type="button"
                                  onClick={() => handleToggleTodo(td.id)}
                                  aria-label={td.done ? 'Mark incomplete' : 'Mark complete'}
                                  style={{
                                    borderColor: td.done ? 'var(--ok)' : grpInfo.color,
                                    backgroundColor: td.done ? 'var(--ok)' : 'transparent',
                                  }}
                                  className={`mt-0.5 flex h-3.5 w-3.5 shrink-0 cursor-pointer items-center justify-center rounded border ${
                                    td.done ? 'text-white' : ''
                                  }`}
                                >
                                  {td.done && <Check className="h-2.5 w-2.5" aria-hidden="true" />}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setEditingTodoId(td.id)}
                                  className="min-w-0 flex-1 cursor-pointer text-left"
                                >
                                  <div
                                    className={`line-clamp-2 font-semibold leading-snug text-[var(--ink)] ${
                                      oneDay ? 'text-[14px]' : 'text-[12px]'
                                    } ${td.done ? 'line-through' : ''}`}
                                    title={td.title}
                                  >
                                    {td.title}
                                  </div>
                                  <div className="mt-0.5 flex items-center gap-1 text-[10.5px] font-medium text-[var(--mute)]">
                                    <span
                                      className="h-1.5 w-1.5 shrink-0 rounded-full"
                                      style={{ backgroundColor: grpInfo.color }}
                                    />
                                    <span className="truncate">
                                      {subj ? subj.name : grpInfo.name}
                                    </span>
                                  </div>
                                </button>
                              </div>
                            );
                          })}
                        </div>
                      )}

                      {/* Timed Study & Busy Blocks */}
                      {blocks.map((b) => {
                        const col = blockAccentColor(b);
                        const isBusy = b.kind === 'busy';
                        const endLabel =
                          b.endTime || addMinutesToTime(b.startTime, b.durationMins);
                        return (
                          <div
                            key={b.id}
                            draggable
                            onDragStart={(e: DragEvent<HTMLDivElement>) => {
                              setDragBlockId(b.id);
                              e.dataTransfer.effectAllowed = 'move';
                              e.dataTransfer.setData('text/plain', b.id);
                            }}
                            onDragEnd={() => {
                              setDragBlockId(null);
                              setDragOverDate(null);
                            }}
                            style={{
                              backgroundColor: isBusy
                                ? 'var(--card)'
                                : `color-mix(in srgb, ${col} 8%, var(--card))`,
                              borderColor: isBusy
                                ? 'var(--line)'
                                : `color-mix(in srgb, ${col} 38%, var(--line))`,
                            }}
                            className={`group flex cursor-grab items-start gap-2 rounded-lg border transition-colors hover:border-[var(--ink)]/45 active:cursor-grabbing ${
                              oneDay ? 'p-3.5' : 'p-2.5'
                            } ${b.done ? 'opacity-55' : ''} ${
                              dragBlockId === b.id ? 'opacity-35' : ''
                            }`}
                          >
                            {!isBusy ? (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handlePatchBlock(b.id, { done: !b.done });
                                }}
                                aria-label={b.done ? 'Mark not done' : 'Mark done'}
                                className="mt-0.5 flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded-full border-2 transition-transform hover:scale-110"
                                style={{
                                  borderColor: b.done ? 'var(--ok)' : col,
                                  backgroundColor: b.done ? 'var(--ok)' : 'transparent',
                                }}
                              >
                                {b.done && (
                                  <Check className="h-2.5 w-2.5 text-white" strokeWidth={3} />
                                )}
                              </button>
                            ) : (
                              <Clock
                                className="mt-0.5 h-4 w-4 shrink-0 text-[var(--mute)]"
                                aria-hidden="true"
                              />
                            )}
                            <button
                              type="button"
                              onClick={() => setEditingBlockId(b.id)}
                              className="min-w-0 flex-1 cursor-pointer text-left"
                            >
                              <div
                                className={`line-clamp-2 font-bold leading-snug text-[var(--ink)] ${
                                  oneDay ? 'text-[15px]' : 'text-[13px]'
                                } ${b.done ? 'line-through' : ''}`}
                                title={b.title}
                              >
                                {b.title}
                              </div>
                              <div className="font-mono-num mt-0.5 text-[11px] font-medium text-[var(--ink)]/75 tabular-nums">
                                {oneDay ? `${b.startTime}–${endLabel}` : b.startTime} ·{' '}
                                {b.durationMins}m
                                {!isBusy && b.kind !== 'revision'
                                  ? ` · ${KIND_LABELS[b.kind]}`
                                  : ''}
                              </div>
                            </button>
                          </div>
                        );
                      })}

                      {blocks.length === 0 && dayTodos.length === 0 && exams.length === 0 && (
                        <button
                          type="button"
                          onClick={() => openQuickAddForDate(iso, 'session')}
                          className="flex h-full min-h-[120px] w-full cursor-pointer items-center justify-center rounded-lg border border-dashed border-transparent text-[11px] text-[var(--mute)]/70 transition-colors hover:border-[var(--line)] hover:text-[var(--ink)]"
                        >
                          + Add session
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* MONTH VIEW */}
          {calMode === 'month' && (
            <div className="grid grid-cols-7 gap-1">
              {DAYS_SHORT.map((d) => (
                <div
                  key={d}
                  className="py-1 text-center text-xs font-semibold text-[var(--mute)]"
                >
                  {d}
                </div>
              ))}
              {monthCells.map(({ iso, outside }) => {
                const isToday = iso === todayStr;
                const blocks = blocksByDate.get(iso) || [];
                const exams = examsByDate.get(iso) || [];
                const dayTodos = todosByDate.get(iso) || [];
                const combinedCount = blocks.length + dayTodos.length;
                const visibleBlocks = blocks.slice(0, 3);
                const visibleTodos = dayTodos.slice(0, Math.max(0, 3 - visibleBlocks.length));
                const shownCount = visibleBlocks.length + visibleTodos.length;
                const isDropHere = dragOverDate === iso;

                return (
                  <div
                    key={iso}
                    onDragOver={(e: DragEvent<HTMLDivElement>) => {
                      if (!dragBlockId && !dragTodoId) return;
                      e.preventDefault();
                      if (dragOverDate !== iso) setDragOverDate(iso);
                    }}
                    onDragLeave={(e: DragEvent<HTMLDivElement>) => {
                      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                        setDragOverDate((cur) => (cur === iso ? null : cur));
                      }
                    }}
                    onDrop={(e: DragEvent<HTMLDivElement>) => {
                      e.preventDefault();
                      handleDropOnDay(iso);
                    }}
                    onClick={() => {
                      setRefDate(iso);
                      setCalMode('day');
                    }}
                    className={`group flex min-h-[70px] cursor-pointer flex-col gap-1 rounded-lg border p-1 sm:min-h-[116px] sm:gap-1.5 sm:p-2 transition-colors ${
                      isDropHere
                        ? 'border-[var(--e3)] bg-[color-mix(in_srgb,var(--e3)_12%,var(--bg))]'
                        : isToday
                        ? 'border-[var(--e3)] bg-[color-mix(in_srgb,var(--e3)_6%,var(--bg))]'
                        : 'border-[var(--line)] bg-[var(--bg)]/50 hover:border-[var(--mute)]'
                    } ${outside ? 'opacity-45' : ''}`}
                  >
                    <div className="flex items-center justify-between">
                      <span
                        className={`font-mono-num text-xs sm:text-[13px] font-bold tabular-nums ${
                          isToday ? 'text-[var(--e3)]' : 'text-[var(--ink)]'
                        }`}
                      >
                        {Number(iso.slice(8))}
                      </span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          openQuickAddForDate(iso, 'session');
                        }}
                        title={`Add to ${formatShortExamDate(iso)}`}
                        aria-label={`Add to ${formatShortExamDate(iso)}`}
                        className="flex h-6 w-6 sm:h-5 sm:w-5 cursor-pointer items-center justify-center rounded text-[var(--mute)] opacity-75 sm:opacity-0 transition-opacity hover:bg-[var(--card)] hover:text-[var(--ink)] group-hover:opacity-100"
                      >
                        <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>

                    {exams.map((ex) => (
                      <button
                        key={ex.id}
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          openExamEditor(ex);
                        }}
                        className="flex w-full cursor-pointer items-center gap-1 truncate rounded border border-[#111827] bg-[#FDE047] px-1.5 py-0.5 text-left text-[11px] font-extrabold text-[#111827]"
                        title={`EXAM · ${formatShortExamDate(ex.date)} · ${ex.displayLabel} (${ex.startTime})`}
                      >
                        <span className="font-mono-num shrink-0 rounded bg-[#111827] px-1 py-px text-[9px] font-black text-[#FDE047] tabular-nums">
                          EXAM · {formatShortExamDate(ex.date)}
                        </span>
                        <span className="truncate">{ex.displayLabel}</span>
                      </button>
                    ))}

                    {visibleBlocks.map((b) => {
                      const col = blockAccentColor(b);
                      return (
                        <button
                          key={b.id}
                          type="button"
                          draggable
                          onDragStart={(e: DragEvent<HTMLButtonElement>) => {
                            e.stopPropagation();
                            setDragBlockId(b.id);
                            e.dataTransfer.effectAllowed = 'move';
                          }}
                          onDragEnd={() => {
                            setDragBlockId(null);
                            setDragOverDate(null);
                          }}
                          onClick={(e) => {
                            e.stopPropagation();
                            setEditingBlockId(b.id);
                          }}
                          style={{
                            backgroundColor:
                              b.kind === 'busy'
                                ? 'var(--card)'
                                : `color-mix(in srgb, ${col} 10%, var(--card))`,
                            borderColor:
                              b.kind === 'busy'
                                ? 'var(--line)'
                                : `color-mix(in srgb, ${col} 35%, var(--line))`,
                          }}
                          className={`flex w-full cursor-pointer items-center gap-1.5 truncate rounded border px-1.5 py-0.5 text-left text-[11px] font-semibold text-[var(--ink)] ${
                            b.done ? 'line-through opacity-55' : ''
                          }`}
                        >
                          <span
                            className="h-2 w-2 shrink-0 rounded-full"
                            style={{ backgroundColor: col }}
                          />
                          <span className="truncate">{b.title}</span>
                        </button>
                      );
                    })}

                    {visibleTodos.map((td) => {
                      const grpInfo = resolveTaskGroupInfo(
                        td,
                        plannerGroups,
                        td.subjectId ? subjById.get(td.subjectId) : undefined
                      );
                      if (grpInfo.isExam) {
                        return (
                          <button
                            key={td.id}
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setEditingTodoId(td.id);
                            }}
                            className={`flex w-full cursor-pointer items-center gap-1 truncate rounded border border-[#111827] bg-[#FDE047] px-1.5 py-0.5 text-left text-[11px] font-extrabold text-[#111827] ${
                              td.done ? 'line-through opacity-55' : ''
                            }`}
                          >
                            <span className="rounded bg-[#111827] px-1 py-px text-[9px] font-black text-[#FDE047]">
                              EXAM
                            </span>
                            <span className="truncate">{td.title}</span>
                          </button>
                        );
                      }
                      return (
                        <button
                          key={td.id}
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setEditingTodoId(td.id);
                          }}
                          style={{
                            borderColor: `color-mix(in srgb, ${grpInfo.color} 35%, var(--line))`,
                            backgroundColor: `color-mix(in srgb, ${grpInfo.color} 8%, var(--card))`,
                          }}
                          className={`flex w-full cursor-pointer items-center gap-1.5 truncate rounded border px-1.5 py-0.5 text-left text-[11px] font-semibold text-[var(--ink)] ${
                            td.done ? 'line-through opacity-55' : ''
                          }`}
                        >
                          <span
                            className="h-2 w-2 shrink-0 rounded-full"
                            style={{ backgroundColor: grpInfo.color }}
                          />
                          <span className="truncate">{td.title}</span>
                        </button>
                      );
                    })}

                    {combinedCount > shownCount && (
                      <span className="font-mono-num text-[11px] font-medium text-[var(--ink)]/70 tabular-nums">
                        +{combinedCount - shownCount} more
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* AGENDA VIEW */}
          {calMode === 'agenda' && (
            <div className="space-y-4">
              {agendaDays.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[var(--line)] bg-[var(--bg)]/50 p-8 text-center">
                  <p className="text-sm font-semibold text-[var(--ink)]">
                    Nothing scheduled in the next 14 days
                  </p>
                  <p className="mt-1 text-xs text-[var(--mute)]">
                    Add sessions manually or run Auto-Plan to spread your subjects across the week.
                  </p>
                  <div className="mt-3 flex flex-wrap justify-center gap-2">
                    <button
                      type="button"
                      onClick={() => openQuickAddForDate(todayStr, 'session')}
                      className="sd-btn-pri px-3.5 py-1.5 text-xs"
                    >
                      <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Add Session</span>
                    </button>
                    {workspace.subjects.length > 0 && (
                      <button
                        type="button"
                        onClick={openAutoPlanModal}
                        className="sd-btn px-3.5 py-1.5 text-xs"
                      >
                        <Sparkles className="h-3.5 w-3.5 text-[var(--e3)]" aria-hidden="true" />
                        <span>Auto-Plan</span>
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                agendaDays.map((d) => {
                  const blocks = blocksByDate.get(d) || [];
                  const exams = examsByDate.get(d) || [];
                  const dayTodos = todosByDate.get(d) || [];
                  return (
                    <div key={d} className="space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--line)] pb-1.5">
                        <div className="flex flex-wrap items-center gap-2 text-sm font-bold text-[var(--ink)]">
                          <span>
                            {formatDate(d, { weekday: 'short', day: 'numeric', month: 'short' })}
                            {d === todayStr ? ' · Today' : ''}
                          </span>
                          {exams.map((ex) => (
                            <button
                              key={ex.id}
                              type="button"
                              onClick={() => openExamEditor(ex)}
                              className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-[#111827] bg-[#FDE047] px-2 py-0.5 text-xs font-extrabold text-[#111827]"
                            >
                              <span className="font-mono-num rounded bg-[#111827] px-1 text-[9px] font-black text-[#FDE047] tabular-nums">
                                EXAM · {formatShortExamDate(ex.date)}
                              </span>
                              <span>{ex.displayLabel}</span>
                              <span className="font-mono-num text-[11px] font-semibold text-[#111827]/75 tabular-nums">
                                {ex.startTime} · {ex.durationMins}m
                              </span>
                            </button>
                          ))}
                        </div>
                        <button
                          type="button"
                          onClick={() => openQuickAddForDate(d, 'session')}
                          className="cursor-pointer text-xs font-semibold text-[var(--e3)] hover:underline"
                        >
                          + Add
                        </button>
                      </div>

                      <div className="divide-y divide-[var(--line)]/60 rounded-lg border border-[var(--line)] bg-[var(--card)]">
                        {dayTodos.map((td) => (
                          <div
                            key={td.id}
                            className={`flex items-center justify-between gap-3 bg-[var(--bg)]/45 text-sm ${
                              compactLayout ? 'px-3 py-1.5' : 'px-4 py-2.5'
                            } ${td.done ? 'opacity-55' : ''}`}
                          >
                            <div className="flex min-w-0 flex-1 items-center gap-2.5">
                              <button
                                type="button"
                                onClick={() => handleToggleTodo(td.id)}
                                className={`flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded border ${
                                  td.done
                                    ? 'border-[var(--ok)] bg-[var(--ok)] text-white'
                                    : 'border-[var(--mute)]'
                                }`}
                              >
                                {td.done && <Check className="h-2.5 w-2.5" aria-hidden="true" />}
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditingTodoId(td.id)}
                                className={`cursor-pointer truncate text-left font-semibold text-[var(--ink)] ${
                                  td.done ? 'line-through' : ''
                                }`}
                              >
                                {td.title}
                              </button>
                            </div>
                            <span className="shrink-0 text-xs font-medium text-[var(--mute)]">
                              All-day · Task
                              {td.subjectId && subjById.get(td.subjectId)
                                ? ` · ${subjById.get(td.subjectId)?.name}`
                                : ''}
                            </span>
                          </div>
                        ))}

                        {blocks.map((b) => {
                          const col = blockAccentColor(b);
                          const isBusy = b.kind === 'busy';
                          return (
                            <div
                              key={b.id}
                              className={`flex items-center justify-between gap-3 px-4 py-2.5 text-sm ${
                                b.done ? 'opacity-55' : ''
                              }`}
                            >
                              <div className="flex min-w-0 flex-1 items-center gap-2.5">
                                {!isBusy ? (
                                  <button
                                    type="button"
                                    onClick={() => handlePatchBlock(b.id, { done: !b.done })}
                                    className="flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded-full border-2"
                                    style={{
                                      borderColor: b.done ? 'var(--ok)' : col,
                                      backgroundColor: b.done ? 'var(--ok)' : 'transparent',
                                    }}
                                  >
                                    {b.done && (
                                      <Check className="h-2.5 w-2.5 text-white" strokeWidth={3} />
                                    )}
                                  </button>
                                ) : (
                                  <Clock className="h-4 w-4 shrink-0 text-[var(--mute)]" />
                                )}
                                <button
                                  type="button"
                                  onClick={() => setEditingBlockId(b.id)}
                                  className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-left"
                                >
                                  <span className="font-mono-num shrink-0 text-xs font-semibold text-[var(--ink)]/75 tabular-nums">
                                    {b.startTime}
                                  </span>
                                  <span
                                    className={`truncate font-semibold text-[var(--ink)] ${
                                      b.done ? 'line-through' : ''
                                    }`}
                                  >
                                    {b.title}
                                  </span>
                                </button>
                              </div>
                              <span className="font-mono-num shrink-0 text-xs font-medium text-[var(--ink)]/70 tabular-nums">
                                {b.durationMins}m · {KIND_LABELS[b.kind]}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          )}

          <p className="text-xs text-[var(--mute)]">
            Drag any session or task onto a day to schedule/move it · click <strong>+</strong> on any day to add · click an item to edit or start a timer.
          </p>
        </section>
        </div>
      </div>

      {/* =================================================================== */}
      {/* QUICK-ADD MODAL (Study Session / Exam Date / Busy Time)              */}
      {/* =================================================================== */}
      {quickAddOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          role="dialog"
          aria-modal="true"
          onClick={() => setQuickAddOpen(false)}
        >
          <form
            onSubmit={handleQuickAddSubmit}
            onClick={(e) => e.stopPropagation()}
            className="sd-card w-full max-w-md space-y-4 p-5"
          >
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-bold text-[var(--ink)]">Add to Calendar</h2>
              <button
                type="button"
                onClick={() => setQuickAddOpen(false)}
                aria-label="Close"
                className="sd-btn h-8 w-8 p-0"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="grid grid-cols-4 gap-1 rounded-lg border border-[var(--line)] bg-[var(--bg)] p-0.5">
              {(
                [
                  ['task', 'Task'],
                  ['session', 'Study'],
                  ['exam', 'Exam'],
                  ['busy', 'Busy'],
                ] as const
              ).map(([tab, label]) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => {
                    setQuickAddTab(tab);
                    if (tab === 'exam') {
                      setQaTime('09:00');
                      setQaMins(90);
                    } else if (tab === 'session' && qaMins === 90) {
                      setQaMins(45);
                    }
                  }}
                  className={`cursor-pointer rounded-md py-1.5 text-xs font-semibold transition-colors ${
                    quickAddTab === tab
                      ? 'bg-[var(--card)] text-[var(--ink)] shadow-xs'
                      : 'text-[var(--mute)] hover:text-[var(--ink)]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {quickAddTab !== 'busy' && (
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="text-xs font-semibold text-[var(--mute)]">
                  Subject
                  <select
                    value={qaSubjId}
                    onChange={(e) => setQaSubjId(e.target.value)}
                    className="sd-input mt-1 text-xs"
                  >
                    <option value="">General</option>
                    {workspace.subjects.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </label>

                {quickAddTab === 'session' || quickAddTab === 'task' ? (
                  <label className="text-xs font-semibold text-[var(--mute)]">
                    Group &amp; Color
                    <select
                      value={qaGroupId}
                      onChange={(e) => setQaGroupId(e.target.value)}
                      className="sd-input mt-1 text-xs"
                    >
                      <option value="">Subject color</option>
                      {plannerGroups.map((g) => (
                        <option key={g.id} value={g.id}>
                          {g.name}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : (
                  <div className="flex flex-col justify-end">
                    <span className="font-mono-num inline-flex items-center justify-center rounded-lg border border-[#111827] bg-[#FDE047] px-2 py-2 text-[11px] font-black text-[#111827] tabular-nums">
                      EXAM · {qaDate ? formatShortExamDate(qaDate) : 'Date'}
                    </span>
                  </div>
                )}
              </div>
            )}

            {quickAddTab === 'session' && (
              <label className="block text-xs font-semibold text-[var(--mute)]">
                Session Type
                <select
                  value={qaKind}
                  onChange={(e) =>
                    setQaKind(e.target.value as 'revision' | 'flashcards' | 'past-paper')
                  }
                  className="sd-input mt-1 text-xs"
                >
                  <option value="revision">Revision</option>
                  <option value="flashcards">Flashcards</option>
                  <option value="past-paper">Exam practice</option>
                </select>
              </label>
            )}

            {quickAddTab === 'task' ? (
              <div className="space-y-3">
                <label className="block text-xs font-semibold text-[var(--mute)]">
                  Task title
                  <input
                    type="text"
                    required
                    value={qaTitle}
                    onChange={(e) => setQaTitle(e.target.value)}
                    placeholder="e.g. Finish Biology worksheet"
                    className="sd-input mt-1 text-xs"
                  />
                </label>

                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="text-xs font-semibold text-[var(--mute)]">
                    Calendar date
                    <input
                      type="date"
                      required
                      value={qaDate}
                      onChange={(e) => setQaDate(e.target.value)}
                      className="sd-input mt-1 text-xs"
                    />
                  </label>
                  <label className="text-xs font-semibold text-[var(--mute)]">
                    Due date (optional)
                    <input
                      type="date"
                      value={qaDueDate}
                      onChange={(e) => setQaDueDate(e.target.value)}
                      className="sd-input mt-1 text-xs"
                    />
                  </label>
                </div>

                <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-[var(--ink)]">
                  <input
                    type="checkbox"
                    checked={qaTaskTimed}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setQaTaskTimed(next);
                      if (!next) {
                        setQaTime('');
                      }
                    }}
                    className="accent-[var(--e3)]"
                  />
                  <span>Schedule specific time (optional — defaults to all-day task)</span>
                </label>

                {qaTaskTimed && (
                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="text-xs font-semibold text-[var(--mute)]">
                      Start time
                      <input
                        type="time"
                        required
                        value={qaTime}
                        onChange={(e) => setQaTime(e.target.value)}
                        className="sd-input mt-1 text-xs"
                      />
                    </label>
                    <label className="text-xs font-semibold text-[var(--mute)]">
                      Duration
                      <select
                        value={qaMins}
                        onChange={(e) => setQaMins(Number(e.target.value))}
                        className="sd-input mt-1 text-xs"
                      >
                        {DURATION_OPTIONS.map((m) => (
                          <option key={m} value={m}>
                            {m} min
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                )}
              </div>
            ) : (
              <>
                <div className="grid gap-3 sm:grid-cols-3">
                  <label className="text-xs font-semibold text-[var(--mute)]">
                    Date
                    <input
                      type="date"
                      required
                      value={qaDate}
                      onChange={(e) => setQaDate(e.target.value)}
                      className="sd-input mt-1 text-xs"
                    />
                  </label>
                  <label className="text-xs font-semibold text-[var(--mute)]">
                    {quickAddTab === 'busy' ? 'From' : 'Start'}
                    <input
                      type="time"
                      required
                      value={qaTime}
                      onChange={(e) => setQaTime(e.target.value)}
                      className="sd-input mt-1 text-xs"
                    />
                  </label>
                  {quickAddTab === 'busy' ? (
                    <label className="text-xs font-semibold text-[var(--mute)]">
                      Until
                      <input
                        type="time"
                        required
                        value={qaEndTime}
                        onChange={(e) => setQaEndTime(e.target.value)}
                        className="sd-input mt-1 text-xs"
                      />
                    </label>
                  ) : (
                    <label className="text-xs font-semibold text-[var(--mute)]">
                      Length
                      <select
                        value={qaMins}
                        onChange={(e) => setQaMins(Number(e.target.value))}
                        className="sd-input mt-1 text-xs"
                      >
                        {DURATION_OPTIONS.map((m) => (
                          <option key={m} value={m}>
                            {m} min
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                </div>

                <label className="block text-xs font-semibold text-[var(--mute)]">
                  {quickAddTab === 'busy'
                    ? 'Label'
                    : quickAddTab === 'exam'
                    ? 'Paper / Label (optional)'
                    : 'Custom label (optional — defaults to subject name)'}
                  <input
                    type="text"
                    value={qaTitle}
                    onChange={(e) => setQaTitle(e.target.value)}
                    placeholder={
                      quickAddTab === 'busy'
                        ? 'e.g. Football match, appointment'
                        : quickAddTab === 'exam'
                        ? 'e.g. Paper 1: Non-Calculator'
                        : subjById.get(qaSubjId)?.name || 'Revision'
                    }
                    className="sd-input mt-1 text-xs"
                  />
                </label>
              </>
            )}

            <div className="flex justify-end gap-2 border-t border-[var(--line)] pt-3">
              <button
                type="button"
                onClick={() => setQuickAddOpen(false)}
                className="sd-btn px-3.5 py-1.5 text-xs"
              >
                Cancel
              </button>
              <button type="submit" className="sd-btn-pri px-4 py-1.5 text-xs">
                {quickAddTab === 'task'
                  ? 'Add Task'
                  : quickAddTab === 'exam'
                  ? 'Save Exam Date'
                  : quickAddTab === 'busy'
                  ? 'Block Time'
                  : 'Add Session'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* =================================================================== */}
      {/* SUBJECT-ONLY AUTO-PLAN MODAL                                         */}
      {/* =================================================================== */}
      {autoPlanOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          role="dialog"
          aria-modal="true"
          onClick={() => setAutoPlanOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="sd-card flex max-h-[90dvh] w-full max-w-lg flex-col overflow-hidden"
          >
            <div className="flex items-center justify-between border-b border-[var(--line)] px-5 py-4">
              <div>
                <h2 className="font-display flex items-center gap-2 text-lg font-bold text-[var(--ink)]">
                  <Sparkles className="h-4 w-4 text-[var(--e3)]" aria-hidden="true" />
                  <span>Auto-Plan Subjects</span>
                </h2>
                <p className="mt-0.5 text-xs text-[var(--mute)]">
                  Plans clean subject blocks only (no subtopics). Always keeps exam dates, manual sessions, and busy time.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAutoPlanOpen(false)}
                aria-label="Close"
                className="sd-btn h-8 w-8 p-0"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
              {/* Pace Presets */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs font-semibold text-[var(--mute)]">
                  <span>Daily study pace</span>
                  <button
                    type="button"
                    onClick={() => setApShowDayHours((v) => !v)}
                    className="cursor-pointer text-[var(--e3)] hover:underline"
                  >
                    {apShowDayHours ? 'Hide per-day hours' : 'Customise Mon–Sun'}
                  </button>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  {(
                    [
                      ['Light', 1.5, 2],
                      ['Balanced', 2.5, 3.5],
                      ['Intense', 4, 5],
                    ] as const
                  ).map(([label, wd, we]) => {
                    const matches =
                      prefs.availHours[0] === wd &&
                      prefs.availHours[5] === we;
                    return (
                      <button
                        key={label}
                        type="button"
                        onClick={() => applyPacePreset(wd, we)}
                        className={`cursor-pointer rounded-lg border px-3 py-2 text-left transition-colors ${
                          matches
                            ? 'border-[var(--e3)] bg-[color-mix(in_srgb,var(--e3)_10%,var(--bg))]'
                            : 'border-[var(--line)] bg-[var(--bg)] hover:border-[var(--mute)]'
                        }`}
                      >
                        <div className="text-xs font-bold text-[var(--ink)]">{label}</div>
                        <div className="font-mono-num text-[10px] text-[var(--mute)] tabular-nums">
                          {wd}h wk · {we}h wknd
                        </div>
                      </button>
                    );
                  })}
                </div>

                {apShowDayHours && (
                  <div className="grid grid-cols-7 gap-1.5 pt-2">
                    {DAYS_SHORT.map((dayName, idx) => (
                      <label key={dayName} className="text-center text-[10px] font-semibold text-[var(--mute)]">
                        {dayName}
                        <input
                          type="number"
                          min={0}
                          max={12}
                          step={0.5}
                          value={prefs.availHours[idx] ?? 2}
                          onChange={(e) => handleAvailChange(idx, Number(e.target.value))}
                          className="sd-input font-mono-num mt-1 px-1 py-1 text-center text-xs tabular-nums"
                        />
                      </label>
                    ))}
                  </div>
                )}
              </div>

              {/* Dates & Session Length */}
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                <label className="text-xs font-semibold text-[var(--mute)]">
                  Start date
                  <input
                    type="date"
                    value={apStartDate}
                    onChange={(e) => setApStartDate(e.target.value)}
                    className="sd-input mt-1 py-1.5 text-xs"
                  />
                </label>
                <label className="text-xs font-semibold text-[var(--mute)]">
                  Plan ahead
                  <select
                    value={apDaysAhead}
                    onChange={(e) => setApDaysAhead(Number(e.target.value))}
                    className="sd-input mt-1 py-1.5 text-xs"
                  >
                    <option value={7}>7 days</option>
                    <option value={14}>14 days</option>
                    <option value={21}>21 days</option>
                    <option value={28}>28 days</option>
                    {daysUntilLastExam &&
                      ![7, 14, 21, 28].includes(daysUntilLastExam) && (
                        <option value={daysUntilLastExam}>
                          Until last exam ({daysUntilLastExam}d)
                        </option>
                      )}
                  </select>
                </label>
                <label className="text-xs font-semibold text-[var(--mute)]">
                  Block length
                  <select
                    value={apDuration}
                    onChange={(e) => setApDuration(Number(e.target.value))}
                    className="sd-input mt-1 py-1.5 text-xs"
                  >
                    <option value={30}>30 min</option>
                    <option value={45}>45 min</option>
                    <option value={60}>60 min</option>
                    <option value={90}>90 min</option>
                  </select>
                </label>
                <label className="text-xs font-semibold text-[var(--mute)]">
                  Weekday start
                  <input
                    type="time"
                    value={prefs.weekdayStart}
                    onChange={(e) => updatePrefs({ weekdayStart: e.target.value })}
                    className="sd-input mt-1 py-1.5 text-xs"
                  />
                </label>
                <label className="text-xs font-semibold text-[var(--mute)]">
                  Weekend start
                  <input
                    type="time"
                    value={prefs.weekendStart}
                    onChange={(e) => updatePrefs({ weekendStart: e.target.value })}
                    className="sd-input mt-1 py-1.5 text-xs"
                  />
                </label>
                <label className="text-xs font-semibold text-[var(--mute)]">
                  Break between
                  <select
                    value={apBreakMins}
                    onChange={(e) => setApBreakMins(Number(e.target.value))}
                    className="sd-input mt-1 py-1.5 text-xs"
                  >
                    <option value={0}>No break</option>
                    <option value={5}>5 min</option>
                    <option value={10}>10 min</option>
                    <option value={15}>15 min</option>
                  </select>
                </label>
              </div>

              {/* Subjects to include + weight */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs font-semibold text-[var(--mute)]">
                  <span>Subjects &amp; priority ({apSelectedSubjIds.length}/{workspace.subjects.length})</span>
                  <button
                    type="button"
                    onClick={() =>
                      setApSelectedSubjIds(
                        apSelectedSubjIds.length === workspace.subjects.length
                          ? []
                          : workspace.subjects.map((s) => s.id)
                      )
                    }
                    className="cursor-pointer text-[var(--e3)] hover:underline"
                  >
                    {apSelectedSubjIds.length === workspace.subjects.length
                      ? 'Clear all'
                      : 'Select all'}
                  </button>
                </div>
                <div className="divide-y divide-[var(--line)]/60 rounded-lg border border-[var(--line)] bg-[var(--bg)]">
                  {workspace.subjects.map((s) => {
                    const checked = apSelectedSubjIds.includes(s.id);
                    const w = apWeights[s.id] ?? s.weight ?? 2;
                    return (
                      <div
                        key={s.id}
                        className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
                      >
                        <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setApSelectedSubjIds((prev) =>
                                checked ? prev.filter((id) => id !== s.id) : [...prev, s.id]
                              )
                            }
                            className="accent-[var(--e3)]"
                          />
                          <span
                            className="h-2.5 w-2.5 shrink-0 rounded-full"
                            style={{ backgroundColor: s.color }}
                          />
                          <span className="truncate font-semibold text-[var(--ink)]">{s.name}</span>
                          {s.examDate && (
                            <span className="font-mono-num shrink-0 text-[10px] text-[var(--mute)] tabular-nums">
                              · {formatShortExamDate(s.examDate)}
                            </span>
                          )}
                        </label>
                        {checked && (
                          <button
                            type="button"
                            onClick={() =>
                              setApWeights((prev) => ({
                                ...prev,
                                [s.id]: ((w % 3) + 1) as 1 | 2 | 3,
                              }))
                            }
                            title="Click to cycle priority weight"
                            className="font-mono-num cursor-pointer rounded border border-[var(--line)] bg-[var(--card)] px-2 py-0.5 text-[10px] font-semibold text-[var(--ink)] hover:border-[var(--e3)] tabular-nums"
                          >
                            {w === 3 ? 'High ×3' : w === 1 ? 'Low ×1' : 'Normal ×2'}
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Smart toggles */}
              <div className="flex flex-wrap gap-4 text-xs text-[var(--ink)]">
                <label className="flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={apBoostExams}
                    onChange={(e) => setApBoostExams(e.target.checked)}
                    className="accent-[var(--e3)]"
                  />
                  <span>Boost closer exams</span>
                </label>
                <label className="flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={apAvoidBackToBack}
                    onChange={(e) => setApAvoidBackToBack(e.target.checked)}
                    className="accent-[var(--e3)]"
                  />
                  <span>Avoid back-to-back same subject</span>
                </label>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--line)] bg-[var(--bg)]/50 px-5 py-3.5">
              <span className="font-mono-num text-xs text-[var(--mute)] tabular-nums">
                Will place ~<strong className="text-[var(--ink)]">{autoPlanPreviewCount}</strong>{' '}
                blocks
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setAutoPlanOpen(false)}
                  className="sd-btn px-3 py-1.5 text-xs"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={apSelectedSubjIds.length === 0}
                  onClick={handleRunAutoPlan}
                  className="sd-btn-pri px-4 py-1.5 text-xs whitespace-nowrap disabled:opacity-45"
                >
                  <CalendarDays className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Generate Plan</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* =================================================================== */}
      {/* EDIT BLOCK MODAL (Session / Busy / Exam Block)                       */}
      {/* =================================================================== */}
      {editingBlock && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          role="dialog"
          aria-modal="true"
          onClick={() => setEditingBlockId(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="sd-card w-full max-w-md space-y-4 p-5"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                {editingBlock.kind === 'exam' && (
                  <span className="font-mono-num mb-1 inline-flex rounded border border-[#111827] bg-[#FDE047] px-1.5 py-0.5 text-[10px] font-black text-[#111827] tabular-nums">
                    EXAM · {formatShortExamDate(editingBlock.date)}
                  </span>
                )}
                <h2 className="font-display truncate text-lg font-bold text-[var(--ink)]">
                  Edit {KIND_LABELS[editingBlock.kind]}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setEditingBlockId(null)}
                aria-label="Close"
                className="sd-btn h-8 w-8 p-0"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="space-y-3">
              <label className="block text-xs font-semibold text-[var(--mute)]">
                Title
                <input
                  type="text"
                  value={editingBlock.title}
                  onChange={(e) => handlePatchBlock(editingBlock.id, { title: e.target.value })}
                  className="sd-input mt-1 text-sm"
                />
              </label>

              {editingBlock.kind !== 'busy' && (
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="text-xs font-semibold text-[var(--mute)]">
                    Subject
                    <select
                      value={editingBlock.subjectId || ''}
                      onChange={(e) => {
                        const nextId = e.target.value || undefined;
                        const nextSubj = nextId ? subjById.get(nextId) : undefined;
                        const prevSubj = editingBlock.subjectId
                          ? subjById.get(editingBlock.subjectId)
                          : undefined;
                        const shouldUpdateTitle =
                          editingBlock.kind !== 'exam' &&
                          nextSubj &&
                          (!editingBlock.title.trim() ||
                            editingBlock.title === prevSubj?.name);
                        handlePatchBlock(editingBlock.id, {
                          subjectId: nextId,
                          ...(shouldUpdateTitle ? { title: nextSubj.name } : {}),
                        });
                      }}
                      className="sd-input mt-1 text-xs"
                    >
                      <option value="">General</option>
                      {workspace.subjects.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="text-xs font-semibold text-[var(--mute)]">
                    Linked Note
                    <select
                      value={editingBlock.topicId || ''}
                      onChange={(e) =>
                        handlePatchBlock(editingBlock.id, {
                          topicId: e.target.value || undefined,
                        })
                      }
                      className="sd-input mt-1 text-xs"
                    >
                      <option value="">None</option>
                      {linkableNotes
                        .filter(
                          (n) =>
                            !editingBlock.subjectId ||
                            normalizeSubjectRef(n.subjectId) === editingBlock.subjectId
                        )
                        .map((n) => (
                          <option key={n.id} value={n.id}>
                            {n.name}
                          </option>
                        ))}
                    </select>
                  </label>

                  {editingBlock.kind !== 'exam' && (
                    <label className="text-xs font-semibold text-[var(--mute)] sm:col-span-2">
                      Group &amp; Color
                      <select
                        value={editingBlock.groupId || ''}
                        onChange={(e) =>
                          handlePatchBlock(editingBlock.id, {
                            groupId: e.target.value || undefined,
                          })
                        }
                        className="sd-input mt-1 text-xs"
                      >
                        <option value="">Subject color</option>
                        {plannerGroups.map((g) => (
                          <option key={g.id} value={g.id}>
                            {g.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                </div>
              )}

              <div className="grid grid-cols-3 gap-2.5">
                <label className="text-xs font-semibold text-[var(--mute)]">
                  Date
                  <input
                    type="date"
                    value={editingBlock.date}
                    onChange={(e) => handlePatchBlock(editingBlock.id, { date: e.target.value })}
                    className="sd-input mt-1 text-xs"
                  />
                </label>
                <label className="text-xs font-semibold text-[var(--mute)]">
                  Start
                  <input
                    type="time"
                    value={editingBlock.startTime}
                    onChange={(e) =>
                      handlePatchBlock(editingBlock.id, { startTime: e.target.value })
                    }
                    className="sd-input mt-1 text-xs"
                  />
                </label>
                <label className="text-xs font-semibold text-[var(--mute)]">
                  Length
                  <select
                    value={editingBlock.durationMins}
                    onChange={(e) =>
                      handlePatchBlock(editingBlock.id, { durationMins: Number(e.target.value) })
                    }
                    className="sd-input mt-1 text-xs"
                  >
                    {DURATION_OPTIONS.includes(editingBlock.durationMins)
                      ? null
                      : [editingBlock.durationMins].map((m) => (
                          <option key={m} value={m}>
                            {m} min
                          </option>
                        ))}
                    {DURATION_OPTIONS.map((m) => (
                      <option key={m} value={m}>
                        {m} min
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              {/* Quick shift / duplicate actions */}
              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                <button
                  type="button"
                  onClick={() =>
                    handlePatchBlock(editingBlock.id, {
                      date: addDaysIso(editingBlock.date, -1),
                    })
                  }
                  className="sd-btn px-2.5 py-1 text-xs"
                >
                  −1 day
                </button>
                <button
                  type="button"
                  onClick={() =>
                    handlePatchBlock(editingBlock.id, {
                      date: addDaysIso(editingBlock.date, 1),
                    })
                  }
                  className="sd-btn px-2.5 py-1 text-xs"
                >
                  +1 day
                </button>
                {editingBlock.kind !== 'exam' && (
                  <button
                    type="button"
                    onClick={() => handleDuplicateBlock(editingBlock)}
                    className="sd-btn px-2.5 py-1 text-xs"
                  >
                    <Copy className="h-3 w-3" aria-hidden="true" />
                    <span>Duplicate</span>
                  </button>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--line)] pt-3">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleDeleteBlock(editingBlock.id)}
                  className="sd-btn px-3 py-1.5 text-xs text-[var(--bad)]"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{editingBlock.todoId ? 'Remove from Calendar' : 'Delete'}</span>
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {onNavigate &&
                  editingBlock.topicId &&
                  linkableNotes.some((n) => n.id === editingBlock.topicId) && (
                    <button
                      type="button"
                      onClick={() => {
                        const note = linkableNotes.find((n) => n.id === editingBlock.topicId);
                        if (!note) return;
                        setEditingBlockId(null);
                        onNavigate('notes', {
                          subjectId: note.subjectId || UNCATEGORIZED_SUBJECT_ID,
                          topicId: note.id,
                        });
                      }}
                      className="sd-btn px-2.5 py-1.5 text-xs"
                    >
                      <BookOpen className="h-3.5 w-3.5 text-[var(--e3)]" aria-hidden="true" />
                      <span>Note</span>
                    </button>
                  )}
                {onNavigate &&
                  editingBlock.kind !== 'busy' &&
                  (editingBlock.subjectId || editingBlock.topicId) && (
                    <button
                      type="button"
                      onClick={() => {
                        const subjId = editingBlock.subjectId || UNCATEGORIZED_SUBJECT_ID;
                        const tId = editingBlock.topicId;
                        setEditingBlockId(null);
                        onNavigate('practice', {
                          subjectId: subjId,
                          practiceMode: 'library',
                          ...(tId ? { topicId: tId } : {}),
                        });
                      }}
                      className="sd-btn px-2.5 py-1.5 text-xs"
                    >
                      <Brain className="h-3.5 w-3.5 text-[var(--e3)]" aria-hidden="true" />
                      <span>Practice</span>
                    </button>
                  )}
                {editingBlock.kind !== 'busy' && editingBlock.kind !== 'exam' && (
                  <>
                    <button
                      type="button"
                      onClick={() =>
                        handlePatchBlock(editingBlock.id, { done: !editingBlock.done })
                      }
                      className="sd-btn px-3 py-1.5 text-xs"
                    >
                      <Check className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{editingBlock.done ? 'Undo done' : 'Done'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const subjName =
                          (editingBlock.subjectId &&
                            subjById.get(editingBlock.subjectId)?.name) ||
                          editingBlock.title ||
                          'General Study';
                        setEditingBlockId(null);
                        onStartSession(subjName);
                      }}
                      className="sd-btn-pri px-3 py-1.5 text-xs"
                    >
                      <Play className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Start</span>
                    </button>
                  </>
                )}
                {(editingBlock.kind === 'busy' || editingBlock.kind === 'exam') && (
                  <button
                    type="button"
                    onClick={() => setEditingBlockId(null)}
                    className="sd-btn-pri px-4 py-1.5 text-xs"
                  >
                    Done
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* =================================================================== */}
      {/* EDIT SUBJECT FALLBACK EXAM MODAL                                     */}
      {/* =================================================================== */}
      {editingFallbackExam && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          role="dialog"
          aria-modal="true"
          onClick={() => setEditingFallbackExam(null)}
        >
          <form
            onSubmit={handleSaveFallbackExam}
            onClick={(e) => e.stopPropagation()}
            className="sd-card w-full max-w-md space-y-4 p-5"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <span className="font-mono-num mb-1 inline-flex rounded border border-[#111827] bg-[#FDE047] px-1.5 py-0.5 text-[10px] font-black text-[#111827] tabular-nums">
                  EXAM · {fbDate ? formatShortExamDate(fbDate) : ''}
                </span>
                <h2 className="font-display text-lg font-bold text-[var(--ink)]">Edit Exam Date</h2>
              </div>
              <button
                type="button"
                onClick={() => setEditingFallbackExam(null)}
                aria-label="Close"
                className="sd-btn h-8 w-8 p-0"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <label className="block text-xs font-semibold text-[var(--mute)]">
              Exam Label
              <input
                type="text"
                value={fbTitle}
                onChange={(e) => setFbTitle(e.target.value)}
                className="sd-input mt-1 text-sm"
              />
            </label>

            <div className="grid grid-cols-3 gap-2.5">
              <label className="text-xs font-semibold text-[var(--mute)]">
                Date
                <input
                  type="date"
                  required
                  value={fbDate}
                  onChange={(e) => setFbDate(e.target.value)}
                  className="sd-input mt-1 text-xs"
                />
              </label>
              <label className="text-xs font-semibold text-[var(--mute)]">
                Start
                <input
                  type="time"
                  value={fbTime}
                  onChange={(e) => setFbTime(e.target.value)}
                  className="sd-input mt-1 text-xs"
                />
              </label>
              <label className="text-xs font-semibold text-[var(--mute)]">
                Length
                <select
                  value={fbMins}
                  onChange={(e) => setFbMins(Number(e.target.value))}
                  className="sd-input mt-1 text-xs"
                >
                  {DURATION_OPTIONS.map((m) => (
                    <option key={m} value={m}>
                      {m} min
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="flex items-center justify-between gap-2 border-t border-[var(--line)] pt-3">
              <button
                type="button"
                onClick={handleRemoveFallbackExam}
                className="sd-btn px-3 py-1.5 text-xs text-[var(--bad)]"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Remove</span>
              </button>
              <button type="submit" className="sd-btn-pri px-4 py-1.5 text-xs">
                Save Exam
              </button>
            </div>
          </form>
        </div>
      )}

      {/* =================================================================== */}
      {/* EDIT DUE TASK MODAL (Full Two-Way Planner Sync)                      */}
      {/* =================================================================== */}
      {editingTodo && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          role="dialog"
          aria-modal="true"
          onClick={() => setEditingTodoId(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="sd-card w-full max-w-md space-y-4 p-5"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--e3)]">
                  <ListTodo className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Planner Task</span>
                </div>
                <h2 className="font-display mt-0.5 text-base font-bold text-[var(--ink)]">
                  Edit Task
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setEditingTodoId(null)}
                aria-label="Close"
                className="sd-btn h-8 w-8 p-0"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="space-y-3">
              <label className="block text-xs font-semibold text-[var(--mute)]">
                Title
                <input
                  type="text"
                  value={editingTodo.title}
                  onChange={(e) => handleUpdateTodo(editingTodo.id, { title: e.target.value })}
                  className="sd-input mt-1 text-sm"
                />
              </label>

              <div className="grid grid-cols-2 gap-2.5">
                <label className="text-xs font-semibold text-[var(--mute)]">
                  Group &amp; Color
                  <select
                    value={resolveTaskGroupInfo(editingTodo, plannerGroups).id}
                    onChange={(e) => handleUpdateTodo(editingTodo.id, { category: e.target.value })}
                    className="sd-input mt-1 text-xs"
                  >
                    <option value="exam">Exam / Test (Yellow)</option>
                    {plannerGroups.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.name}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="text-xs font-semibold text-[var(--mute)]">
                  Subject
                  <select
                    value={editingTodo.subjectId || ''}
                    onChange={(e) =>
                      handleUpdateTodo(editingTodo.id, { subjectId: e.target.value || undefined })
                    }
                    className="sd-input mt-1 text-xs"
                  >
                    <option value="">No subject</option>
                    {workspace.subjects.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <label className="text-xs font-semibold text-[var(--mute)]">
                  Due date (deadline)
                  <input
                    type="date"
                    value={editingTodo.dueDate}
                    onChange={(e) => handleUpdateTodo(editingTodo.id, { dueDate: e.target.value })}
                    className="sd-input mt-1 text-xs"
                  />
                </label>
                <label className="text-xs font-semibold text-[var(--mute)]">
                  Calendar date
                  <input
                    type="date"
                    value={taskEditCalDate}
                    onChange={(e) => {
                      const nextDate = e.target.value;
                      setTaskEditCalDate(nextDate);
                      if (!nextDate) {
                        handleUnscheduleTodo(editingTodo.id);
                      } else if (taskEditTimed && isValidTimeHHMM(taskEditTime) && Number(taskEditDur) >= 5) {
                        onUpdateWorkspace((prev) =>
                          scheduleTaskOnCalendar(prev, {
                            todoId: editingTodo.id,
                            date: nextDate,
                            timed: true,
                            startTime: taskEditTime,
                            durationMins: Number(taskEditDur),
                          })
                        );
                      } else {
                        onUpdateWorkspace((prev) =>
                          scheduleTaskOnCalendar(prev, {
                            todoId: editingTodo.id,
                            date: nextDate,
                            timed: false,
                          })
                        );
                      }
                    }}
                    className="sd-input mt-1 text-xs"
                  />
                </label>
              </div>

              <div className="space-y-2 rounded-lg border border-[var(--line)] bg-[var(--bg)]/60 p-2.5">
                <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-[var(--ink)]">
                  <input
                    type="checkbox"
                    checked={taskEditTimed}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      setTaskEditTimed(checked);
                      if (!checked && taskEditCalDate) {
                        onUpdateWorkspace((prev) =>
                          scheduleTaskOnCalendar(prev, {
                            todoId: editingTodo.id,
                            date: taskEditCalDate,
                            timed: false,
                          })
                        );
                      }
                    }}
                    className="accent-[var(--e3)]"
                  />
                  <span>Schedule specific time</span>
                </label>
                {taskEditTimed && (
                  <div className="grid grid-cols-2 gap-2">
                    <label className="text-[11px] font-semibold text-[var(--mute)]">
                      Start time
                      <input
                        type="time"
                        value={taskEditTime}
                        onChange={(e) => {
                          const val = e.target.value;
                          setTaskEditTime(val);
                          const dur = Number(taskEditDur);
                          const dateIso = taskEditCalDate || editingTodo.dueDate || refDate;
                          if (isValidIsoDate(dateIso) && isValidTimeHHMM(val) && dur >= 5) {
                            setTaskEditCalDate(dateIso);
                            onUpdateWorkspace((prev) =>
                              scheduleTaskOnCalendar(prev, {
                                todoId: editingTodo.id,
                                date: dateIso,
                                timed: true,
                                startTime: val,
                                durationMins: dur,
                              })
                            );
                          }
                        }}
                        className="sd-input mt-1 text-xs"
                      />
                    </label>
                    <label className="text-[11px] font-semibold text-[var(--mute)]">
                      Duration (min)
                      <input
                        type="number"
                        min={5}
                        max={720}
                        placeholder="e.g. 45"
                        value={taskEditDur}
                        onChange={(e) => {
                          const val = e.target.value;
                          setTaskEditDur(val);
                          const dur = Number(val);
                          const dateIso = taskEditCalDate || editingTodo.dueDate || refDate;
                          if (
                            isValidIsoDate(dateIso) &&
                            isValidTimeHHMM(taskEditTime) &&
                            Number.isFinite(dur) &&
                            dur >= 5
                          ) {
                            setTaskEditCalDate(dateIso);
                            onUpdateWorkspace((prev) =>
                              scheduleTaskOnCalendar(prev, {
                                todoId: editingTodo.id,
                                date: dateIso,
                                timed: true,
                                startTime: taskEditTime,
                                durationMins: dur,
                              })
                            );
                          }
                        }}
                        className="sd-input mt-1 text-xs"
                      />
                    </label>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <label className="text-xs font-semibold text-[var(--mute)]">
                  Priority
                  <select
                    value={editingTodo.priority}
                    onChange={(e) =>
                      handleUpdateTodo(editingTodo.id, {
                        priority: Number(e.target.value) as 0 | 1 | 2 | 3,
                      })
                    }
                    className="sd-input mt-1 text-xs"
                  >
                    <option value={0}>None</option>
                    <option value={1}>Low</option>
                    <option value={2}>Medium</option>
                    <option value={3}>High</option>
                  </select>
                </label>

                <label className="block text-xs font-semibold text-[var(--mute)]">
                  Linked Note
                  <select
                    value={editingTodo.topicId || ''}
                    onChange={(e) =>
                      handleUpdateTodo(editingTodo.id, { topicId: e.target.value || undefined })
                    }
                    className="sd-input mt-1 text-xs"
                  >
                    <option value="">None</option>
                    {linkableNotes
                      .filter(
                        (n) =>
                          !editingTodo.subjectId ||
                          normalizeSubjectRef(n.subjectId) === editingTodo.subjectId
                      )
                      .map((n) => (
                        <option key={n.id} value={n.id}>
                          {n.name}
                        </option>
                      ))}
                  </select>
                </label>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--line)] pt-3">
              {taskEditCalDate || linkedBlockByTodoId.has(editingTodo.id) ? (
                <button
                  type="button"
                  onClick={() => handleUnscheduleTodo(editingTodo.id)}
                  className="sd-btn px-3 py-1.5 text-xs text-[var(--bad)]"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Remove from Calendar</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    const target = editingTodo;
                    setEditingTodoId(null);
                    handleScheduleTodoToCalendar(target, target.dueDate || refDate);
                  }}
                  className="sd-btn px-3 py-1.5 text-xs"
                >
                  <CalendarDays className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Add to Calendar</span>
                </button>
              )}
              <div className="flex flex-wrap items-center gap-2">
                {onNavigate &&
                  editingTodo.topicId &&
                  linkableNotes.some((n) => n.id === editingTodo.topicId) && (
                    <button
                      type="button"
                      onClick={() => {
                        const note = linkableNotes.find((n) => n.id === editingTodo.topicId);
                        if (!note) return;
                        setEditingTodoId(null);
                        onNavigate('notes', {
                          subjectId: note.subjectId || UNCATEGORIZED_SUBJECT_ID,
                          topicId: note.id,
                        });
                      }}
                      className="sd-btn px-2.5 py-1.5 text-xs"
                    >
                      <BookOpen className="h-3.5 w-3.5 text-[var(--e3)]" aria-hidden="true" />
                      <span>Note</span>
                    </button>
                  )}
                {onNavigate && (editingTodo.subjectId || editingTodo.topicId) && (
                  <button
                    type="button"
                    onClick={() => {
                      const subjId = editingTodo.subjectId || UNCATEGORIZED_SUBJECT_ID;
                      const tId = editingTodo.topicId;
                      setEditingTodoId(null);
                      onNavigate('practice', {
                        subjectId: subjId,
                        practiceMode: 'library',
                        ...(tId ? { topicId: tId } : {}),
                      });
                    }}
                    className="sd-btn px-2.5 py-1.5 text-xs"
                  >
                    <Brain className="h-3.5 w-3.5 text-[var(--e3)]" aria-hidden="true" />
                    <span>Practice</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => handleToggleTodo(editingTodo.id)}
                  className="sd-btn px-3 py-1.5 text-xs"
                >
                  <Check className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{editingTodo.done ? 'Incomplete' : 'Done'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const subjName =
                      (editingTodo.subjectId && subjById.get(editingTodo.subjectId)?.name) ||
                      'General Study';
                    setEditingTodoId(null);
                    onStartSession(subjName);
                  }}
                  className="sd-btn-pri px-3 py-1.5 text-xs"
                >
                  <Play className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Start</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
