import { FormEvent, useMemo, useState } from 'react';
import {
  ArrowUpRight,
  Calendar,
  CalendarCheck,
  CalendarPlus,
  Check,
  Edit3,
  Plus,
  Search,
  Star,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import { makeId } from '../lib/workspaceStore';
import { StudySubject, StudyTopic, TodoTaskItem, WorkspaceData } from '../types';

interface SubjectTasksPanelProps {
  subject: StudySubject;
  topics: StudyTopic[];
  todos: TodoTaskItem[];
  onUpdateWorkspace: (updater: (prev: WorkspaceData) => WorkspaceData) => void;
  onOpenPlanner: () => void;
  showToast: (msg: string) => void;
}

type TaskStatusFilter = 'active' | 'done' | 'all';
type TaskSourceFilter = 'all' | 'subject' | 'planner';

function getTodayIso(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function addDaysIso(baseIso: string, days: number): string {
  const d = new Date(`${baseIso}T12:00:00`);
  d.setDate(d.getDate() + days);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function formatDueLabel(
  dueDate: string,
  todayIso: string,
  done: boolean
): { text: string; tone: 'bad' | 'accent' | 'mute' } | null {
  if (!dueDate || !/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) return null;
  const target = new Date(`${dueDate}T00:00:00`);
  const today = new Date(`${todayIso}T00:00:00`);
  if (Number.isNaN(target.getTime())) return null;
  const diff = Math.round((target.getTime() - today.getTime()) / 86400000);
  if (done) {
    return {
      text: target.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }),
      tone: 'mute',
    };
  }
  if (diff < 0) {
    return { text: diff === -1 ? 'Overdue · 1d' : `Overdue · ${Math.abs(diff)}d`, tone: 'bad' };
  }
  if (diff === 0) return { text: 'Due today', tone: 'accent' };
  if (diff === 1) return { text: 'Tomorrow', tone: 'accent' };
  if (diff <= 6) {
    return {
      text: target.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric' }),
      tone: 'mute',
    };
  }
  return {
    text: target.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }),
    tone: 'mute',
  };
}

export function SubjectTasksPanel({
  subject,
  topics,
  todos,
  onUpdateWorkspace,
  onOpenPlanner,
  showToast,
}: SubjectTasksPanelProps) {
  const todayIso = getTodayIso();

  // Quick-add form
  const [newTitle, setNewTitle] = useState('');
  const [newDueDate, setNewDueDate] = useState('');
  const [newPriority, setNewPriority] = useState<1 | 2 | 3>(2);
  const [addToPlanner, setAddToPlanner] = useState(false);

  // Filters
  const [statusFilter, setStatusFilter] = useState<TaskStatusFilter>('active');
  const [sourceFilter, setSourceFilter] = useState<TaskSourceFilter>('all');
  const [searchQ, setSearchQ] = useState('');

  // Inline "Push to Planner" picker
  const [pushingTaskId, setPushingTaskId] = useState<string | null>(null);
  const [pushDueDate, setPushDueDate] = useState('');

  // Inline editor
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editDueDate, setEditDueDate] = useState('');
  const [editPriority, setEditPriority] = useState<0 | 1 | 2 | 3>(2);
  const [editNote, setEditNote] = useState('');
  const [editTopicId, setEditTopicId] = useState('');

  const topicById = useMemo(() => new Map(topics.map((t) => [t.id, t])), [topics]);

  const counts = useMemo(() => {
    let active = 0;
    let done = 0;
    let inPlannerOpen = 0;
    let subjectOnlyOpen = 0;
    for (const t of todos) {
      if (t.done) {
        done += 1;
      } else {
        active += 1;
        if (t.subjectOnly) subjectOnlyOpen += 1;
        else inPlannerOpen += 1;
      }
    }
    return { active, done, inPlannerOpen, subjectOnlyOpen };
  }, [todos]);

  const filteredTasks = useMemo(() => {
    const q = searchQ.trim().toLowerCase();
    return todos
      .filter((t) => {
        if (statusFilter === 'active' && t.done) return false;
        if (statusFilter === 'done' && !t.done) return false;
        if (sourceFilter === 'subject' && !t.subjectOnly) return false;
        if (sourceFilter === 'planner' && t.subjectOnly) return false;
        if (q) {
          const linkedTopic = t.topicId ? topicById.get(t.topicId)?.name || '' : '';
          const hay = `${t.title} ${t.note || ''} ${linkedTopic}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (a.done !== b.done) return a.done ? 1 : -1;
        if (a.done && b.done) {
          return (b.doneAt || b.createdAt).localeCompare(a.doneAt || a.createdAt);
        }
        if (Boolean(a.starred) !== Boolean(b.starred)) return a.starred ? -1 : 1;
        const da = a.dueDate || '9999-99-99';
        const db = b.dueDate || '9999-99-99';
        if (da !== db) return da.localeCompare(db);
        if (a.priority !== b.priority) return b.priority - a.priority;
        return b.createdAt.localeCompare(a.createdAt);
      });
  }, [todos, statusFilter, sourceFilter, searchQ, topicById]);

  const handleAddTask = (e: FormEvent) => {
    e.preventDefault();
    const clean = newTitle.trim();
    if (!clean) return;
    const isPlanner = addToPlanner;
    const item: TodoTaskItem = {
      id: makeId('todo'),
      title: clean,
      subjectId: subject.id,
      ...(isPlanner ? {} : { subjectOnly: true }),
      dueDate: newDueDate,
      priority: newPriority,
      done: false,
      category: 'exam',
      ...(isPlanner && newDueDate === todayIso ? { addedToday: todayIso } : {}),
      createdAt: new Date().toISOString(),
    };
    onUpdateWorkspace((prev) => ({
      ...prev,
      todos: [item, ...prev.todos],
      updatedAt: new Date().toISOString(),
    }));
    setNewTitle('');
    setNewDueDate('');
    setNewPriority(2);
    if (statusFilter === 'done') setStatusFilter('active');
    showToast(isPlanner ? 'Added task to subject & Planner' : 'Added subject task');
  };

  const handleToggleDone = (td: TodoTaskItem) => {
    const markingDone = !td.done;
    onUpdateWorkspace((prev) => ({
      ...prev,
      todos: prev.todos.map((x) =>
        x.id === td.id
          ? { ...x, done: markingDone, doneAt: markingDone ? todayIso : undefined }
          : x
      ),
      calendarBlocks: prev.calendarBlocks.map((b) =>
        b.todoId === td.id ? { ...b, done: markingDone } : b
      ),
      updatedAt: new Date().toISOString(),
    }));
  };

  const handleToggleStar = (td: TodoTaskItem) => {
    onUpdateWorkspace((prev) => ({
      ...prev,
      todos: prev.todos.map((x) => (x.id === td.id ? { ...x, starred: !x.starred } : x)),
      updatedAt: new Date().toISOString(),
    }));
  };

  const handleStartPush = (td: TodoTaskItem) => {
    setEditingId(null);
    setPushingTaskId(td.id);
    setPushDueDate(td.dueDate || '');
  };

  const handleConfirmPush = (td: TodoTaskItem, e?: FormEvent) => {
    if (e) e.preventDefault();
    const chosenDate = pushDueDate.trim();
    onUpdateWorkspace((prev) => ({
      ...prev,
      todos: prev.todos.map((x) => {
        if (x.id !== td.id) return x;
        const { subjectOnly: _drop, ...rest } = x;
        return {
          ...rest,
          dueDate: chosenDate,
          ...(chosenDate === todayIso ? { addedToday: todayIso } : {}),
        };
      }),
      updatedAt: new Date().toISOString(),
    }));
    setPushingTaskId(null);
    setPushDueDate('');
    showToast(chosenDate ? `Pushed to Planner (due ${chosenDate})` : 'Pushed to Planner');
  };

  const handleRemoveFromPlanner = (td: TodoTaskItem) => {
    onUpdateWorkspace((prev) => ({
      ...prev,
      todos: prev.todos.map((x) => {
        if (x.id !== td.id) return x;
        return { ...x, subjectOnly: true, addedToday: undefined };
      }),
      updatedAt: new Date().toISOString(),
    }));
    showToast('Moved back to subject tasks');
  };

  const handleStartEdit = (td: TodoTaskItem) => {
    setPushingTaskId(null);
    setEditingId(td.id);
    setEditTitle(td.title);
    setEditDueDate(td.dueDate || '');
    setEditPriority(td.priority);
    setEditNote(td.note || '');
    setEditTopicId(td.topicId || '');
  };

  const handleSaveEdit = (td: TodoTaskItem, e: FormEvent) => {
    e.preventDefault();
    const clean = editTitle.trim();
    if (!clean) {
      setEditingId(null);
      return;
    }
    const validDue = /^\d{4}-\d{2}-\d{2}$/.test(editDueDate) ? editDueDate : '';
    onUpdateWorkspace((prev) => ({
      ...prev,
      todos: prev.todos.map((x) => {
        if (x.id !== td.id) return x;
        return {
          ...x,
          title: clean,
          dueDate: validDue,
          priority: editPriority,
          note: editNote.trim() || undefined,
          topicId: editTopicId || undefined,
        };
      }),
      calendarBlocks: prev.calendarBlocks.map((b) => {
        if (b.todoId !== td.id) return b;
        return {
          ...b,
          title: clean,
          ...(validDue ? { date: validDue } : {}),
        };
      }),
      updatedAt: new Date().toISOString(),
    }));
    setEditingId(null);
  };

  const handleDeleteTask = (td: TodoTaskItem) => {
    onUpdateWorkspace((prev) => ({
      ...prev,
      todos: prev.todos.filter((x) => x.id !== td.id),
      calendarBlocks: prev.calendarBlocks.filter((b) => b.todoId !== td.id),
      updatedAt: new Date().toISOString(),
    }));
    if (editingId === td.id) setEditingId(null);
    if (pushingTaskId === td.id) setPushingTaskId(null);
    showToast('Task deleted');
  };

  const handleClearCompleted = () => {
    const doneIds = new Set(todos.filter((t) => t.done).map((t) => t.id));
    if (doneIds.size === 0) return;
    onUpdateWorkspace((prev) => ({
      ...prev,
      todos: prev.todos.filter((x) => !doneIds.has(x.id)),
      calendarBlocks: prev.calendarBlocks.filter((b) => !b.todoId || !doneIds.has(b.todoId)),
      updatedAt: new Date().toISOString(),
    }));
    showToast(`Cleared ${doneIds.size} completed task${doneIds.size === 1 ? '' : 's'}`);
  };

  const renderTaskRow = (td: TodoTaskItem) => {
    const isInPlanner = !td.subjectOnly;
    const isPushing = pushingTaskId === td.id;
    const isEditing = editingId === td.id;
    const dueInfo = formatDueLabel(td.dueDate, todayIso, td.done);
    const linkedTopic = td.topicId ? topicById.get(td.topicId) : undefined;

    if (isEditing) {
      return (
        <form
          key={td.id}
          onSubmit={(e) => handleSaveEdit(td, e)}
          className="space-y-2 bg-[var(--bg)]/65 px-4 py-3"
        >
          <div className="flex flex-wrap gap-2">
            <input
              type="text"
              autoFocus
              value={editTitle}
              onChange={(e) => setEditTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') setEditingId(null);
              }}
              placeholder="Task title"
              className="sd-input min-w-[200px] flex-1 py-1.5 text-sm"
            />
            <input
              type="date"
              aria-label="Due date"
              value={editDueDate}
              onChange={(e) => setEditDueDate(e.target.value)}
              className="sd-input w-auto py-1.5 text-xs"
            />
            <select
              aria-label="Priority"
              value={editPriority}
              onChange={(e) => setEditPriority(Number(e.target.value) as 0 | 1 | 2 | 3)}
              className="sd-input w-auto py-1.5 text-xs"
            >
              <option value={1}>Low priority</option>
              <option value={2}>Normal</option>
              <option value={3}>High priority</option>
            </select>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={editNote}
              onChange={(e) => setEditNote(e.target.value)}
              placeholder="Optional note…"
              className="sd-input min-w-[160px] flex-1 py-1 text-xs"
            />
            {topics.length > 0 && (
              <select
                aria-label="Linked spec point"
                value={editTopicId}
                onChange={(e) => setEditTopicId(e.target.value)}
                className="sd-input max-w-[220px] py-1 text-xs"
              >
                <option value="">No spec point linked</option>
                {topics.map((tp) => (
                  <option key={tp.id} value={tp.id}>
                    {tp.specCode ? `${tp.specCode} ` : ''}
                    {tp.name}
                  </option>
                ))}
              </select>
            )}
            <div className="ml-auto flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setEditingId(null)}
                className="sd-btn px-2.5 py-1 text-xs"
              >
                Cancel
              </button>
              <button type="submit" className="sd-btn-pri px-3 py-1 text-xs">
                Save
              </button>
            </div>
          </div>
        </form>
      );
    }

    return (
      <div key={td.id} className="group transition-colors hover:bg-[var(--bg)]/50">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-3.5 py-2.5 sm:flex-nowrap sm:px-4">
          <div className="flex min-w-0 flex-1 items-start gap-2.5">
            <button
              type="button"
              onClick={() => handleToggleDone(td)}
              aria-label={td.done ? `Mark "${td.title}" incomplete` : `Mark "${td.title}" complete`}
              className="mt-0.5 flex h-4.5 w-4.5 shrink-0 cursor-pointer items-center justify-center rounded-full border transition-colors"
              style={{
                borderColor: td.done ? 'var(--ok)' : 'var(--line)',
                backgroundColor: td.done ? 'var(--ok)' : 'transparent',
              }}
            >
              {td.done && <Check className="h-2.5 w-2.5 text-white" strokeWidth={3} aria-hidden="true" />}
            </button>

            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onDoubleClick={() => handleStartEdit(td)}
                  onClick={() => handleToggleDone(td)}
                  className={`min-w-0 cursor-pointer text-left text-sm leading-snug font-medium transition-colors ${
                    td.done ? 'text-[var(--mute)] line-through' : 'text-[var(--ink)]'
                  }`}
                >
                  {td.title}
                </button>
              </div>

              {(dueInfo ||
                td.priority === 3 ||
                td.priority === 1 ||
                linkedTopic ||
                isInPlanner ||
                td.note) && (
                <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[var(--mute)]">
                  {dueInfo && (
                    <span
                      className={`font-mono-num tabular-nums ${
                        dueInfo.tone === 'bad'
                          ? 'font-semibold text-[var(--bad)]'
                          : dueInfo.tone === 'accent'
                          ? 'font-semibold text-[var(--e3)]'
                          : ''
                      }`}
                    >
                      {dueInfo.text}
                    </span>
                  )}
                  {td.priority === 3 && !td.done && (
                    <>
                      {dueInfo && <span aria-hidden="true">·</span>}
                      <span className="font-semibold text-[var(--bad)]">High</span>
                    </>
                  )}
                  {td.priority === 1 && !td.done && (
                    <>
                      {dueInfo && <span aria-hidden="true">·</span>}
                      <span>Low</span>
                    </>
                  )}
                  {isInPlanner && (
                    <>
                      {(dueInfo || (!td.done && (td.priority === 3 || td.priority === 1))) && (
                        <span aria-hidden="true">·</span>
                      )}
                      <span className="inline-flex items-center gap-1 text-[var(--e3)]">
                        <CalendarCheck className="h-3 w-3" aria-hidden="true" />
                        <span>Planner</span>
                      </span>
                    </>
                  )}
                  {linkedTopic && (
                    <>
                      {(dueInfo ||
                        isInPlanner ||
                        (!td.done && (td.priority === 3 || td.priority === 1))) && (
                        <span aria-hidden="true">·</span>
                      )}
                      <span className="truncate max-w-[220px]">
                        {linkedTopic.specCode ? `${linkedTopic.specCode} ` : ''}
                        {linkedTopic.name}
                      </span>
                    </>
                  )}
                  {td.note && (
                    <>
                      {(dueInfo ||
                        isInPlanner ||
                        linkedTopic ||
                        (!td.done && (td.priority === 3 || td.priority === 1))) && (
                        <span aria-hidden="true">·</span>
                      )}
                      <span className="truncate max-w-[240px]">{td.note}</span>
                    </>
                  )}
                </div>
              )}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1 pl-7 sm:pl-0">
            {!td.done && !isInPlanner && (
              <button
                type="button"
                onClick={() => (isPushing ? setPushingTaskId(null) : handleStartPush(td))}
                className={`sd-btn px-2.5 py-1 text-[11px] font-semibold whitespace-nowrap shrink-0 ${
                  isPushing
                    ? 'border-[var(--e3)] text-[var(--e3)]'
                    : 'text-[var(--ink)] hover:border-[var(--e3)] hover:text-[var(--e3)]'
                }`}
              >
                <CalendarPlus className="h-3 w-3" aria-hidden="true" />
                <span>Push to Planner</span>
              </button>
            )}

            {!td.done && isInPlanner && (
              <button
                type="button"
                onClick={() => handleRemoveFromPlanner(td)}
                title="Remove from Planner (keeps task in this subject)"
                aria-label={`Remove "${td.title}" from Planner`}
                className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-[var(--mute)] opacity-70 transition-opacity hover:bg-[var(--card)] hover:opacity-100 focus:opacity-100 sm:opacity-0 sm:group-hover:opacity-100"
              >
                <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}

            {!td.done && (
              <button
                type="button"
                onClick={() => handleToggleStar(td)}
                title={td.starred ? 'Unstar task' : 'Star task'}
                aria-label={td.starred ? `Unstar "${td.title}"` : `Star "${td.title}"`}
                className={`flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg transition-colors hover:bg-[var(--card)] ${
                  td.starred
                    ? 'text-[var(--e2)]'
                    : 'text-[var(--mute)]/70 opacity-70 focus:opacity-100 sm:opacity-0 sm:group-hover:opacity-100 hover:text-[var(--ink)]'
                }`}
              >
                <Star className="h-3.5 w-3.5" fill={td.starred ? 'currentColor' : 'none'} aria-hidden="true" />
              </button>
            )}

            <button
              type="button"
              onClick={() => handleStartEdit(td)}
              title="Edit task"
              aria-label={`Edit "${td.title}"`}
              className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-[var(--mute)] opacity-70 transition-opacity hover:bg-[var(--card)] hover:opacity-100 focus:opacity-100 sm:opacity-0 sm:group-hover:opacity-100"
            >
              <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
            </button>

            <button
              type="button"
              onClick={() => handleDeleteTask(td)}
              title="Delete task"
              aria-label={`Delete "${td.title}"`}
              className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-[var(--mute)] opacity-70 transition-opacity hover:bg-[var(--card)] hover:text-[var(--bad)] hover:opacity-100 focus:opacity-100 sm:opacity-0 sm:group-hover:opacity-100"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Inline Push-to-Planner Due Date Row */}
        {isPushing && (
          <form
            onSubmit={(e) => handleConfirmPush(td, e)}
            className="flex flex-wrap items-center gap-2 border-t border-[var(--line)]/70 bg-[var(--bg)]/80 px-4 py-2.5 pl-11 text-xs"
          >
            <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--ink)] whitespace-nowrap">
              <Calendar className="h-3.5 w-3.5 text-[var(--e3)]" aria-hidden="true" />
              Due date:
            </span>
            <input
              type="date"
              autoFocus
              aria-label="Planner due date"
              value={pushDueDate}
              onChange={(e) => setPushDueDate(e.target.value)}
              className="sd-input w-auto py-1 text-xs"
            />
            <div className="flex items-center gap-1">
              {[
                { label: 'Today', date: todayIso },
                { label: 'Tomorrow', date: addDaysIso(todayIso, 1) },
                { label: '+1 week', date: addDaysIso(todayIso, 7) },
              ].map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => setPushDueDate(preset.date)}
                  className={`cursor-pointer rounded-md border px-2 py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
                    pushDueDate === preset.date
                      ? 'border-[var(--e3)] text-[var(--e3)]'
                      : 'border-[var(--line)] bg-[var(--card)] text-[var(--mute)] hover:text-[var(--ink)]'
                  }`}
                >
                  {preset.label}
                </button>
              ))}
            </div>
            <div className="ml-auto flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setPushingTaskId(null)}
                className="sd-btn px-2.5 py-1 text-xs"
              >
                Cancel
              </button>
              <button type="submit" className="sd-btn-pri px-3 py-1 text-xs whitespace-nowrap">
                Push to Planner
              </button>
            </div>
          </form>
        )}
      </div>
    );
  };

  const plannerItems = filteredTasks.filter((t) => !t.subjectOnly);
  const subjectOnlyItems = filteredTasks.filter((t) => t.subjectOnly);
  const showGrouped =
    sourceFilter === 'all' && plannerItems.length > 0 && subjectOnlyItems.length > 0;

  return (
    <>
      {/* Quick-Add Subject Task Bar */}
      <div className="border-b border-[var(--line)] bg-[var(--bg)]/45 p-3.5 sm:p-4">
        <form onSubmit={handleAddTask} className="space-y-2">
          <div className="flex flex-wrap gap-2">
            <input
              type="text"
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              placeholder={`Add a task for ${subject.name}…`}
              className="sd-input min-w-[200px] flex-1 py-1.5 text-sm"
            />
            <input
              type="date"
              aria-label="Due date (optional)"
              value={newDueDate}
              onChange={(e) => setNewDueDate(e.target.value)}
              className="sd-input w-auto py-1.5 text-xs"
            />
            <select
              aria-label="Task priority"
              value={newPriority}
              onChange={(e) => setNewPriority(Number(e.target.value) as 1 | 2 | 3)}
              className="sd-input w-auto py-1.5 text-xs font-medium"
            >
              <option value={1}>Low</option>
              <option value={2}>Normal</option>
              <option value={3}>High</option>
            </select>
            <button
              type="submit"
              disabled={!newTitle.trim()}
              className="sd-btn-pri px-3.5 py-1.5 text-xs whitespace-nowrap shrink-0 disabled:opacity-45"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Add Task</span>
            </button>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--mute)]">
            <label className="inline-flex cursor-pointer items-center gap-1.5 select-none">
              <input
                type="checkbox"
                checked={addToPlanner}
                onChange={(e) => setAddToPlanner(e.target.checked)}
                className="accent-[var(--e3)]"
              />
              <span>Also add to Planner</span>
            </label>
            <span className="font-mono-num text-[11px] tabular-nums">
              {counts.inPlannerOpen} in Planner · {counts.subjectOnlyOpen} subject-only
            </span>
          </div>
        </form>
      </div>

      {/* Filters & Search */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--line)] px-3.5 py-2 sm:px-4">
        <div className="flex flex-wrap items-center gap-2">
          <div
            className="flex items-center gap-1 text-xs"
            role="group"
            aria-label="Task status filter"
          >
            {(
              [
                ['active', `Active (${counts.active})`],
                ['done', `Done (${counts.done})`],
                ['all', 'All'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setStatusFilter(key)}
                className={`cursor-pointer rounded-md px-2 py-1 text-xs font-semibold transition-colors whitespace-nowrap ${
                  statusFilter === key
                    ? 'bg-[var(--bg)] text-[var(--ink)]'
                    : 'text-[var(--mute)] hover:text-[var(--ink)]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <select
            aria-label="Filter by source"
            value={sourceFilter}
            onChange={(e) => setSourceFilter(e.target.value as TaskSourceFilter)}
            className="sd-input w-auto py-1 text-xs font-medium"
          >
            <option value="all">All sources</option>
            <option value="subject">Subject only</option>
            <option value="planner">In Planner</option>
          </select>
        </div>

        <div className="flex w-full items-center gap-2 sm:w-auto">
          <div className="relative flex-1 sm:w-44">
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--mute)]"
              aria-hidden="true"
            />
            <input
              type="text"
              value={searchQ}
              onChange={(e) => setSearchQ(e.target.value)}
              placeholder="Search tasks…"
              className="sd-input py-1 pl-8 pr-7 text-xs"
            />
            {searchQ && (
              <button
                type="button"
                onClick={() => setSearchQ('')}
                aria-label="Clear search"
                className="absolute right-2 top-1/2 -translate-y-1/2 cursor-pointer text-[var(--mute)] hover:text-[var(--ink)]"
              >
                <X className="h-3 w-3" aria-hidden="true" />
              </button>
            )}
          </div>
          {counts.done > 0 && statusFilter !== 'active' && (
            <button
              type="button"
              onClick={handleClearCompleted}
              className="cursor-pointer text-xs font-semibold text-[var(--mute)] hover:text-[var(--bad)] whitespace-nowrap shrink-0"
            >
              Clear done
            </button>
          )}
          <button
            type="button"
            onClick={onOpenPlanner}
            className="inline-flex cursor-pointer items-center gap-0.5 text-xs font-semibold text-[var(--e3)] hover:underline whitespace-nowrap shrink-0"
          >
            <span>Planner</span>
            <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Task List Body */}
      {filteredTasks.length === 0 ? (
        <div className="px-6 py-12 text-center">
          <p className="text-sm font-medium text-[var(--ink)]">
            {todos.length === 0
              ? `No tasks for ${subject.name} yet`
              : 'No tasks match your filter'}
          </p>
          <p className="mt-1 text-xs text-[var(--mute)]">
            {todos.length === 0
              ? `Add a task above, or assign a task to ${subject.name} in the Planner to see it here automatically.`
              : 'Try switching status or clearing your search.'}
          </p>
        </div>
      ) : showGrouped ? (
        <div>
          <div className="border-b border-[var(--line)]">
            <div className="flex items-center justify-between bg-[var(--bg)]/60 px-4 py-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--mute)]">
              <span>Subject tasks</span>
              <span className="font-mono-num tabular-nums">{subjectOnlyItems.length}</span>
            </div>
            <div className="divide-y divide-[var(--line)]/70">
              {subjectOnlyItems.map(renderTaskRow)}
            </div>
          </div>
          <div>
            <div className="flex items-center justify-between bg-[var(--bg)]/60 px-4 py-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--mute)]">
              <span>In Planner</span>
              <span className="font-mono-num tabular-nums">{plannerItems.length}</span>
            </div>
            <div className="divide-y divide-[var(--line)]/70">
              {plannerItems.map(renderTaskRow)}
            </div>
          </div>
        </div>
      ) : (
        <div className="divide-y divide-[var(--line)]/70">{filteredTasks.map(renderTaskRow)}</div>
      )}
    </>
  );
}
