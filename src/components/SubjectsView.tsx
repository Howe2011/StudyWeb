import { DragEvent, FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowUpRight,
  BookOpen,
  Calendar,
  CalendarPlus,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  CornerDownRight,
  Edit3,
  FilePlus2,
  FileText,
  FolderInput,
  GripVertical,
  Layers,
  LayoutGrid,
  ListChecks,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  Pause,
  Play,
  Plus,
  Search,
  Share2,
  Timer,
  Trash2,
  X,
} from 'lucide-react';
import { createEmptyStructuredNote, isNoteEmpty, makeNoteId } from '../lib/noteFormat';
import {
  CatalogSubjectTemplate,
  QUICK_ADD_SUBJECT_CATALOG,
  SUBJECT_CATEGORIES,
  SUBJECT_COLOR_SWATCHES,
} from '../lib/subjectCatalog';
import {
  buildTopicTreeList,
  deleteTopicPromotingChildren,
  getTopicDescendantIds,
  makeId,
  moveTopicInList,
  TopicDropPosition,
  TopicTreeNode,
} from '../lib/workspaceStore';
import {
  StopwatchState,
  StudySubject,
  StudyTopic,
  WorkspaceData,
  WorkspaceTab,
} from '../types';

interface SubjectsViewProps {
  workspace: WorkspaceData;
  selectedSubjectId?: string;
  onSelectSubjectId?: (id: string) => void;
  initialQuickAddOpen?: boolean;
  stopwatch?: StopwatchState;
  onStartStopwatch?: (ctx: {
    subjectId: string;
    subjectName: string;
    topicId?: string;
    topicName?: string;
  }) => void;
  onUpdateWorkspace: (updater: (prev: WorkspaceData) => WorkspaceData) => void;
  onOpenSubjectNotes: (subjectId: string, topicId?: string) => void;
  onOpenSubjectCards: (subjectId: string) => void;
  onOpenTopicCards?: (subjectId: string, topicId: string) => void;
  onShareSubject: (subjectId: string) => void;
  onNavigate: (tab: WorkspaceTab) => void;
}

type TopicScopeFilter = 'all' | 'notes' | 'tasks';
type TopicConfFilter = 'all' | 'needs-work' | 0 | 1 | 2 | 3;
type TopicGroupMode = 'tree' | 'confidence' | 'kind';

const CONFIDENCE_META: Record<
  0 | 1 | 2 | 3,
  { label: string; short: string; color: string }
> = {
  0: { label: 'Not started', short: 'New', color: 'var(--line)' },
  1: { label: 'Weak — needs review', short: 'Weak', color: 'var(--bad)' },
  2: { label: 'Alright — getting there', short: 'OK', color: 'var(--e2)' },
  3: { label: 'Mastered', short: 'Done', color: 'var(--ok)' },
};

function getTopicConfidence(t: StudyTopic): 0 | 1 | 2 | 3 {
  if (t.confidence === 0 || t.confidence === 1 || t.confidence === 2 || t.confidence === 3) {
    return t.confidence;
  }
  return t.completed ? 3 : 0;
}

function topicHasRealNotes(t: StudyTopic): boolean {
  if (t.taskOnly) return false;
  return !isNoteEmpty(t.notes) || (t.timelineEvents?.length ?? 0) > 0;
}

function getPopulatedSectionHeadings(t: StudyTopic): string[] {
  if (t.taskOnly) return [];
  return (t.notes.sections || [])
    .filter((s) => s.heading.trim() || s.points.length > 0)
    .map((s) => s.heading.replace(/\s*\[[A-Za-z0-9 /&-]{2,14}\]\s*$/, '').trim() || 'Key points');
}

function isHistoryName(name: string): boolean {
  return /\bhistory\b/i.test(name.trim());
}

function getTodayIso(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function formatExamCountdown(examDate?: string): string | null {
  if (!examDate) return null;
  const target = new Date(`${examDate}T00:00:00`);
  if (Number.isNaN(target.getTime())) return null;
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diffDays = Math.round((target.getTime() - today.getTime()) / 86400000);
  if (diffDays === 0) return 'Today';
  if (diffDays === 1) return '1d';
  if (diffDays > 1) return `${diffDays}d`;
  return 'Past';
}

export function SubjectsView({
  workspace,
  selectedSubjectId,
  onSelectSubjectId,
  initialQuickAddOpen = false,
  stopwatch,
  onStartStopwatch,
  onUpdateWorkspace,
  onOpenSubjectNotes,
  onOpenSubjectCards,
  onOpenTopicCards,
  onShareSubject,
}: SubjectsViewProps) {
  // Active subject view vs Overview ('overview' shows all subjects)
  const [activeSubjId, setActiveSubjId] = useState<string | null>(() => {
    if (initialQuickAddOpen || workspace.subjects.length === 0) return null;
    if (selectedSubjectId && workspace.subjects.some((s) => s.id === selectedSubjectId)) {
      return selectedSubjectId;
    }
    return workspace.subjects[0]?.id || null;
  });

  // Sync when parent explicitly navigates to a subject (e.g. from Study Notes)
  const prevPropSubjRef = useRef<string | undefined>(selectedSubjectId);
  useEffect(() => {
    if (selectedSubjectId !== prevPropSubjRef.current) {
      prevPropSubjRef.current = selectedSubjectId;
      if (selectedSubjectId && workspace.subjects.some((s) => s.id === selectedSubjectId)) {
        setActiveSubjId(selectedSubjectId);
        setQuickAddOpen(false);
        setCustomOpen(false);
      }
    }
  }, [selectedSubjectId, workspace.subjects]);

  // Collapsible Subjects sidebar (persisted)
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('studydeck_subjects_sidebar_collapsed') === '1';
    } catch {
      return false;
    }
  });
  const toggleSidebarCollapsed = () => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('studydeck_subjects_sidebar_collapsed', next ? '1' : '0');
      } catch {
        // ignore
      }
      return next;
    });
  };

  // Quick-add & custom subject dialogs/panels
  const [quickAddOpen, setQuickAddOpen] = useState(
    initialQuickAddOpen || workspace.subjects.length === 0
  );
  const [categoryFilter, setCategoryFilter] = useState<(typeof SUBJECT_CATEGORIES)[number]>('All');
  const [catalogSearch, setCatalogSearch] = useState('');
  const [selectedTemplate, setSelectedTemplate] = useState<CatalogSubjectTemplate | null>(null);
  const [selectedTopicNames, setSelectedTopicNames] = useState<string[]>([]);
  const [quickExamDate, setQuickExamDate] = useState('');
  const [quickBoard, setQuickBoard] = useState('');

  // Custom subject form
  const [customOpen, setCustomOpen] = useState(false);
  const [customName, setCustomName] = useState('');
  const [customBoard, setCustomBoard] = useState('GCSE / Edexcel');
  const [customExamDate, setCustomExamDate] = useState('');
  const [customWeight, setCustomWeight] = useState<1 | 2 | 3>(2);
  const [customColor, setCustomColor] = useState<string>(SUBJECT_COLOR_SWATCHES[0]);
  const [customTopicsRaw, setCustomTopicsRaw] = useState('');

  // Inline subject edit
  const [editingSubjId, setEditingSubjId] = useState<string | null>(null);
  const [editForm, setEditForm] = useState<Partial<StudySubject>>({});
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Topic filters & grouping
  const [scopeFilter, setScopeFilter] = useState<TopicScopeFilter>('all');
  const [topicFilterConf, setTopicFilterConf] = useState<TopicConfFilter>('all');
  const [groupMode, setGroupMode] = useState<TopicGroupMode>('tree');
  const [topicSearch, setTopicSearch] = useState('');

  // Add topic state
  const [newSubtopicName, setNewSubtopicName] = useState('');
  const [newSubtopicSpec, setNewSubtopicSpec] = useState('');
  const [newParentTopicId, setNewParentTopicId] = useState('');
  const [bulkTopicsOpen, setBulkTopicsOpen] = useState(false);
  const [bulkTopicsText, setBulkTopicsText] = useState('');
  const addInputRef = useRef<HTMLInputElement | null>(null);

  // Row interaction state
  const [editingTopicId, setEditingTopicId] = useState<string | null>(null);
  const [editingTopicName, setEditingTopicName] = useState('');
  const [editingTopicSpec, setEditingTopicSpec] = useState('');
  const [collapsedParentIds, setCollapsedParentIds] = useState<Set<string>>(() => new Set());
  const [expandedNoteSectionsIds, setExpandedNoteSectionsIds] = useState<Set<string>>(
    () => new Set()
  );
  const [openMenuTopicId, setOpenMenuTopicId] = useState<string | null>(null);
  const [movingTopicId, setMovingTopicId] = useState<string | null>(null);
  const menuContainerRef = useRef<HTMLDivElement | null>(null);

  // Drag-and-drop state (in Hierarchy / Tree mode)
  const [draggedTopicId, setDraggedTopicId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{
    targetId: string | 'root-end';
    position: TopicDropPosition;
  } | null>(null);

  // Lightweight action feedback toast
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const showToast = (msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToastMsg(null), 2600);
  };

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  // Close row overflow menu on outside click or Escape
  useEffect(() => {
    if (!openMenuTopicId) return;
    const onDown = (e: MouseEvent) => {
      if (menuContainerRef.current && !menuContainerRef.current.contains(e.target as Node)) {
        setOpenMenuTopicId(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenMenuTopicId(null);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [openMenuTopicId]);

  const selectSubject = (subjId: string | null) => {
    setActiveSubjId(subjId);
    if (subjId && onSelectSubjectId) {
      onSelectSubjectId(subjId);
    }
    setScopeFilter('all');
    setTopicFilterConf('all');
    setTopicSearch('');
    setNewParentTopicId('');
    setBulkTopicsOpen(false);
    setOpenMenuTopicId(null);
    setMovingTopicId(null);
    setEditingTopicId(null);
    setEditingSubjId(null);
    setConfirmDeleteId(null);
    if (subjId) {
      setQuickAddOpen(false);
      setCustomOpen(false);
    }
  };

  const existingSubjectNames = useMemo(
    () => new Set(workspace.subjects.map((s) => s.name.trim().toLowerCase())),
    [workspace.subjects]
  );

  const filteredCatalog = useMemo(() => {
    const q = catalogSearch.trim().toLowerCase();
    return QUICK_ADD_SUBJECT_CATALOG.filter((item) => {
      if (categoryFilter !== 'All' && item.category !== categoryFilter) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q) ||
        item.topics.some((t) => t.name.toLowerCase().includes(q))
      );
    });
  }, [categoryFilter, catalogSearch]);

  const subjectStatsMap = useMemo(() => {
    const map = new Map<
      string,
      {
        total: number;
        withNotes: number;
        tasksOnly: number;
        confCounts: [number, number, number, number];
        readinessPct: number;
        cardsCount: number;
      }
    >();
    for (const s of workspace.subjects) {
      const sTopics = workspace.topics.filter((t) => t.subjectId === s.id);
      const confCounts: [number, number, number, number] = [0, 0, 0, 0];
      let sum = 0;
      let withNotes = 0;
      for (const t of sTopics) {
        const c = getTopicConfidence(t);
        confCounts[c] += 1;
        sum += c;
        if (topicHasRealNotes(t)) withNotes += 1;
      }
      const readinessPct = sTopics.length > 0 ? Math.round((sum / (sTopics.length * 3)) * 100) : 0;
      const cardsCount = workspace.flashcards.filter((c) => c.subjectId === s.id).length;
      map.set(s.id, {
        total: sTopics.length,
        withNotes,
        tasksOnly: sTopics.length - withNotes,
        confCounts,
        readinessPct,
        cardsCount,
      });
    }
    return map;
  }, [workspace.subjects, workspace.topics, workspace.flashcards]);

  const globalTotals = useMemo(() => {
    let totalTopics = 0;
    let totalNotes = 0;
    let totalWeak = 0;
    let totalMastered = 0;
    let confSum = 0;
    for (const t of workspace.topics) {
      totalTopics += 1;
      const c = getTopicConfidence(t);
      confSum += c;
      if (c === 1) totalWeak += 1;
      if (c === 3) totalMastered += 1;
      if (topicHasRealNotes(t)) totalNotes += 1;
    }
    return {
      totalTopics,
      totalNotes,
      totalWeak,
      totalMastered,
      readinessPct: totalTopics > 0 ? Math.round((confSum / (totalTopics * 3)) * 100) : 0,
    };
  }, [workspace.topics]);

  const activeSubject = useMemo(
    () => (activeSubjId ? workspace.subjects.find((s) => s.id === activeSubjId) || null : null),
    [workspace.subjects, activeSubjId]
  );

  // Handlers: Subjects
  const openTemplatePicker = (tpl: CatalogSubjectTemplate) => {
    setSelectedTemplate(tpl);
    setSelectedTopicNames(tpl.topics.map((t) => t.name));
    setQuickBoard(tpl.examBoard);
    setQuickExamDate('');
  };

  const handleConfirmQuickAdd = (e: FormEvent) => {
    e.preventDefault();
    if (!selectedTemplate) return;
    const tpl = selectedTemplate;
    const chosenTopics = tpl.topics.filter((t) => selectedTopicNames.includes(t.name));
    let createdOrExistingId = '';

    onUpdateWorkspace((prev) => {
      const existing = prev.subjects.find((s) => s.name.toLowerCase() === tpl.name.toLowerCase());
      const subjId = existing ? existing.id : makeId('subj');
      createdOrExistingId = subjId;
      const nextSubjects = existing
        ? prev.subjects
        : [
            ...prev.subjects,
            {
              id: subjId,
              name: tpl.name,
              examBoard: quickBoard.trim() || tpl.examBoard,
              color: tpl.color,
              examDate: quickExamDate,
              weight: 2 as const,
              hasTimeline: isHistoryName(tpl.name),
              createdAt: new Date().toISOString(),
            },
          ];

      const newTopics: StudyTopic[] = [];
      const existingTopicNames = new Set(
        prev.topics.filter((t) => t.subjectId === subjId).map((t) => t.name.toLowerCase())
      );

      for (const ct of chosenTopics) {
        if (existingTopicNames.has(ct.name.toLowerCase())) continue;
        const note = createEmptyStructuredNote(ct.summary || '');
        if (ct.keyTerms && ct.keyTerms.length > 0) {
          note.keyTerms = ct.keyTerms.map((kt) => ({
            id: makeNoteId('term'),
            term: kt.term,
            definition: kt.definition,
          }));
        }
        newTopics.push({
          id: makeId('top'),
          subjectId: subjId,
          name: ct.name,
          specCode: ct.specCode,
          taskOnly: true,
          completed: false,
          confidence: 0,
          notes: note,
          createdAt: new Date().toISOString(),
        });
      }

      return {
        ...prev,
        subjects: nextSubjects,
        topics: [...prev.topics, ...newTopics],
        updatedAt: new Date().toISOString(),
      };
    });

    setSelectedTemplate(null);
    if (createdOrExistingId) {
      showToast(`Added ${tpl.name} (${chosenTopics.length} topics)`);
    }
  };

  const handleInstantAddCatalog = (tpl: CatalogSubjectTemplate) => {
    onUpdateWorkspace((prev) => {
      if (prev.subjects.some((s) => s.name.toLowerCase() === tpl.name.toLowerCase())) {
        return prev;
      }
      const subjId = makeId('subj');
      const subj: StudySubject = {
        id: subjId,
        name: tpl.name,
        examBoard: tpl.examBoard,
        color: tpl.color,
        examDate: '',
        weight: 2,
        hasTimeline: isHistoryName(tpl.name),
        createdAt: new Date().toISOString(),
      };
      const newTopics: StudyTopic[] = tpl.topics.map((ct) => {
        const note = createEmptyStructuredNote(ct.summary || '');
        if (ct.keyTerms && ct.keyTerms.length > 0) {
          note.keyTerms = ct.keyTerms.map((kt) => ({
            id: makeNoteId('term'),
            term: kt.term,
            definition: kt.definition,
          }));
        }
        return {
          id: makeId('top'),
          subjectId: subjId,
          name: ct.name,
          specCode: ct.specCode,
          taskOnly: true,
          completed: false,
          confidence: 0,
          notes: note,
          createdAt: new Date().toISOString(),
        };
      });
      return {
        ...prev,
        subjects: [...prev.subjects, subj],
        topics: [...prev.topics, ...newTopics],
        updatedAt: new Date().toISOString(),
      };
    });
    showToast(`Added ${tpl.name}`);
  };

  const handleCreateCustom = (e: FormEvent) => {
    e.preventDefault();
    const cleanName = customName.trim();
    if (!cleanName) return;

    const topicNames = customTopicsRaw
      .split(/[\n,]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    const newSubjId = makeId('subj');
    onUpdateWorkspace((prev) => {
      const subj: StudySubject = {
        id: newSubjId,
        name: cleanName,
        examBoard: customBoard.trim() || 'Custom',
        color: customColor,
        examDate: customExamDate,
        weight: customWeight,
        hasTimeline: isHistoryName(cleanName),
        createdAt: new Date().toISOString(),
      };
      const topics: StudyTopic[] = topicNames.map((tName) => ({
        id: makeId('top'),
        subjectId: newSubjId,
        name: tName,
        taskOnly: true,
        completed: false,
        confidence: 0,
        notes: createEmptyStructuredNote(),
        createdAt: new Date().toISOString(),
      }));
      return {
        ...prev,
        subjects: [...prev.subjects, subj],
        topics: [...prev.topics, ...topics],
        updatedAt: new Date().toISOString(),
      };
    });

    setCustomName('');
    setCustomTopicsRaw('');
    setCustomExamDate('');
    setCustomOpen(false);
    selectSubject(newSubjId);
    showToast(`Created ${cleanName}`);
  };

  const handleSaveEdit = (subjId: string) => {
    onUpdateWorkspace((prev) => ({
      ...prev,
      subjects: prev.subjects.map((s) =>
        s.id === subjId
          ? {
              ...s,
              name: (editForm.name || s.name).trim(),
              examBoard: (editForm.examBoard ?? s.examBoard).trim(),
              examDate: editForm.examDate ?? s.examDate,
              targetGrade: (editForm.targetGrade ?? s.targetGrade ?? '').trim(),
              weight: (editForm.weight as 1 | 2 | 3) || s.weight,
              color: editForm.color || s.color,
              hasTimeline: isHistoryName(editForm.name || s.name),
            }
          : s
      ),
      updatedAt: new Date().toISOString(),
    }));
    setEditingSubjId(null);
    showToast('Subject updated');
  };

  const handleDeleteSubject = (subjId: string) => {
    const remaining = workspace.subjects.filter((s) => s.id !== subjId);
    onUpdateWorkspace((prev) => ({
      ...prev,
      subjects: prev.subjects.filter((s) => s.id !== subjId),
      topics: prev.topics.filter((t) => t.subjectId !== subjId),
      flashcards: prev.flashcards.filter((c) => c.subjectId !== subjId),
      todos: prev.todos.map((td) =>
        td.subjectId === subjId ? { ...td, subjectId: undefined } : td
      ),
      calendarBlocks: prev.calendarBlocks.filter((b) => b.subjectId !== subjId),
      updatedAt: new Date().toISOString(),
    }));
    setConfirmDeleteId(null);
    if (activeSubjId === subjId) {
      selectSubject(remaining[0]?.id || null);
    }
  };

  // Handlers: Topics
  const handleSetTopicConfidence = (topicId: string, confidence: 0 | 1 | 2 | 3) => {
    onUpdateWorkspace((prev) => {
      const targetTopic = prev.topics.find((t) => t.id === topicId);
      const subjTopics = targetTopic
        ? prev.topics.filter((t) => t.subjectId === targetTopic.subjectId)
        : prev.topics;
      const descendantIds = getTopicDescendantIds(subjTopics, topicId);
      return {
        ...prev,
        topics: prev.topics.map((t) =>
          t.id === topicId || descendantIds.has(t.id)
            ? {
                ...t,
                confidence,
                completed: confidence === 3,
              }
            : t
        ),
        updatedAt: new Date().toISOString(),
      };
    });
  };

  const handleAddTopic = (e: FormEvent, subjId: string, asNote = false) => {
    e.preventDefault();
    const clean = newSubtopicName.trim();
    if (!clean) return;
    const validParent =
      newParentTopicId &&
      workspace.topics.some((t) => t.id === newParentTopicId && t.subjectId === subjId)
        ? newParentTopicId
        : undefined;
    const created: StudyTopic = {
      id: makeId('top'),
      subjectId: subjId,
      ...(validParent ? { parentTopicId: validParent } : {}),
      name: clean,
      specCode: newSubtopicSpec.trim() || undefined,
      taskOnly: !asNote,
      completed: false,
      confidence: 0,
      notes: createEmptyStructuredNote(),
      createdAt: new Date().toISOString(),
    };
    onUpdateWorkspace((prev) => ({
      ...prev,
      topics: [...prev.topics, created],
      updatedAt: new Date().toISOString(),
    }));
    if (validParent) {
      setCollapsedParentIds((prev) => {
        if (!prev.has(validParent)) return prev;
        const next = new Set(prev);
        next.delete(validParent);
        return next;
      });
    }
    setNewSubtopicName('');
    setNewSubtopicSpec('');
    if (asNote) {
      onOpenSubjectNotes(subjId, created.id);
    }
  };

  const handleStartNotesForTopic = (subjId: string, topic: StudyTopic) => {
    if (topic.taskOnly) {
      onUpdateWorkspace((prev) => ({
        ...prev,
        topics: prev.topics.map((t) => (t.id === topic.id ? { ...t, taskOnly: false } : t)),
        updatedAt: new Date().toISOString(),
      }));
    }
    onOpenSubjectNotes(subjId, topic.id);
  };

  const handleConvertToTaskOnly = (topicId: string) => {
    onUpdateWorkspace((prev) => ({
      ...prev,
      topics: prev.topics.map((t) => (t.id === topicId ? { ...t, taskOnly: true } : t)),
      updatedAt: new Date().toISOString(),
    }));
    showToast('Converted to checklist task');
  };

  const handleAddTopicToTodo = (subj: StudySubject, topic: StudyTopic) => {
    const today = getTodayIso();
    const title = `Revise ${topic.name}`;
    const alreadyExists = workspace.todos.some(
      (td) =>
        !td.done &&
        td.subjectId === subj.id &&
        td.title.toLowerCase() === title.toLowerCase()
    );
    if (alreadyExists) {
      showToast(`"${topic.name}" is already on your to-do list`);
      return;
    }
    const conf = getTopicConfidence(topic);
    onUpdateWorkspace((prev) => ({
      ...prev,
      todos: [
        {
          id: makeId('todo'),
          title,
          subjectId: subj.id,
          dueDate: today,
          priority: conf === 1 ? 3 : 2,
          done: false,
          category: 'exam',
          addedToday: today,
          estMins: 25,
          createdAt: new Date().toISOString(),
        },
        ...prev.todos,
      ],
      updatedAt: new Date().toISOString(),
    }));
    showToast(`Added "${topic.name}" to Today's To-Do`);
  };

  const handleBulkAddSubtopics = (e: FormEvent, subjId: string) => {
    e.preventDefault();
    const lines = bulkTopicsText
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (!lines.length) return;
    const validParent =
      newParentTopicId &&
      workspace.topics.some((t) => t.id === newParentTopicId && t.subjectId === subjId)
        ? newParentTopicId
        : undefined;
    let addedCount = 0;
    onUpdateWorkspace((prev) => {
      const existingNames = new Set(
        prev.topics.filter((t) => t.subjectId === subjId).map((t) => t.name.toLowerCase())
      );
      const added: StudyTopic[] = [];
      for (const line of lines) {
        const [rawName, ...rest] = line.split('|');
        const cleanName = (rawName || '').trim();
        if (!cleanName || existingNames.has(cleanName.toLowerCase())) continue;
        existingNames.add(cleanName.toLowerCase());
        const summary = rest.join('|').trim();
        added.push({
          id: makeId('top'),
          subjectId: subjId,
          ...(validParent ? { parentTopicId: validParent } : {}),
          name: cleanName,
          taskOnly: true,
          completed: false,
          confidence: 0,
          notes: createEmptyStructuredNote(summary),
          createdAt: new Date().toISOString(),
        });
      }
      addedCount = added.length;
      if (!added.length) return prev;
      return {
        ...prev,
        topics: [...prev.topics, ...added],
        updatedAt: new Date().toISOString(),
      };
    });
    setBulkTopicsText('');
    setBulkTopicsOpen(false);
    if (addedCount > 0) showToast(`Added ${addedCount} topic${addedCount === 1 ? '' : 's'}`);
  };

  const handleRenameSubtopic = (topicId: string) => {
    const clean = editingTopicName.trim();
    if (!clean) {
      setEditingTopicId(null);
      return;
    }
    onUpdateWorkspace((prev) => ({
      ...prev,
      topics: prev.topics.map((t) =>
        t.id === topicId
          ? { ...t, name: clean, specCode: editingTopicSpec.trim() || undefined }
          : t
      ),
      updatedAt: new Date().toISOString(),
    }));
    setEditingTopicId(null);
  };

  const handleChangeTopicParent = (subjId: string, topicId: string, newParentId: string) => {
    if (!newParentId) {
      onUpdateWorkspace((prev) => ({
        ...prev,
        topics: moveTopicInList(prev.topics, subjId, topicId, null, 'root-end'),
        updatedAt: new Date().toISOString(),
      }));
    } else if (newParentId !== topicId) {
      onUpdateWorkspace((prev) => ({
        ...prev,
        topics: moveTopicInList(prev.topics, subjId, topicId, newParentId, 'inside'),
        updatedAt: new Date().toISOString(),
      }));
      setCollapsedParentIds((prev) => {
        if (!prev.has(newParentId)) return prev;
        const next = new Set(prev);
        next.delete(newParentId);
        return next;
      });
    }
    setMovingTopicId(null);
    setOpenMenuTopicId(null);
  };

  const handleDeleteSubtopic = (topicId: string) => {
    onUpdateWorkspace((prev) => ({
      ...prev,
      topics: deleteTopicPromotingChildren(prev.topics, topicId),
      flashcards: prev.flashcards.map((c) =>
        c.topicId === topicId ? { ...c, topicId: undefined } : c
      ),
      updatedAt: new Date().toISOString(),
    }));
  };

  // Helper to render a single clean topic row
  const renderTopicRow = (
    node: TopicTreeNode,
    subj: StudySubject,
    allSubjectTopics: StudyTopic[],
    subjectCardsCountByTopic: Map<string, number>,
    allowDrag: boolean,
    showIndent: boolean
  ) => {
    const tp = node.topic;
    const conf = getTopicConfidence(tp);
    const hasNotes = topicHasRealNotes(tp);
    const sectionHeadings = getPopulatedSectionHeadings(tp);
    const cardsCount = subjectCardsCountByTopic.get(tp.id) || 0;
    const isParent = showIndent && node.childCount > 0;
    const isCollapsed = collapsedParentIds.has(tp.id);
    const isSectionsExpanded = expandedNoteSectionsIds.has(tp.id);
    const isEditing = editingTopicId === tp.id;
    const isMenuOpen = openMenuTopicId === tp.id;
    const isMoving = movingTopicId === tp.id;
    const isDragging = draggedTopicId === tp.id;
    const isDropHere = dropTarget?.targetId === tp.id;
    const dropPos = isDropHere ? dropTarget?.position : null;

    const canDropOn = (dragId: string) => {
      if (dragId === tp.id) return false;
      return !getTopicDescendantIds(allSubjectTopics, dragId).has(tp.id);
    };

    const indentClass = !showIndent
      ? 'pl-3 sm:pl-4'
      : node.depth === 0
      ? 'pl-3 sm:pl-4'
      : node.depth === 1
      ? 'pl-8 sm:pl-10'
      : 'pl-12 sm:pl-14';

    const parentOptions = isMoving
      ? (() => {
          const excluded = getTopicDescendantIds(allSubjectTopics, tp.id);
          excluded.add(tp.id);
          return buildTopicTreeList(allSubjectTopics).filter((n) => !excluded.has(n.topic.id));
        })()
      : [];

    return (
      <div
        key={tp.id}
        draggable={allowDrag && !isEditing && !isMoving}
        onDragStart={(e: DragEvent<HTMLDivElement>) => {
          if (!allowDrag) return;
          e.stopPropagation();
          setDraggedTopicId(tp.id);
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', tp.id);
        }}
        onDragEnd={() => {
          setDraggedTopicId(null);
          setDropTarget(null);
        }}
        onDragOver={(e: DragEvent<HTMLDivElement>) => {
          if (!allowDrag || !draggedTopicId || !canDropOn(draggedTopicId)) return;
          e.preventDefault();
          e.stopPropagation();
          const rect = e.currentTarget.getBoundingClientRect();
          const relY = (e.clientY - rect.top) / Math.max(1, rect.height);
          const nextPos: TopicDropPosition =
            relY < 0.28 ? 'before' : relY > 0.72 ? 'after' : 'inside';
          setDropTarget((cur) =>
            cur?.targetId === tp.id && cur.position === nextPos
              ? cur
              : { targetId: tp.id, position: nextPos }
          );
        }}
        onDragLeave={(e: DragEvent<HTMLDivElement>) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
            setDropTarget((cur) => (cur?.targetId === tp.id ? null : cur));
          }
        }}
        onDrop={(e: DragEvent<HTMLDivElement>) => {
          if (!allowDrag || !draggedTopicId || !canDropOn(draggedTopicId)) return;
          e.preventDefault();
          e.stopPropagation();
          const pos = dropTarget?.targetId === tp.id ? dropTarget.position : 'inside';
          const dragId = draggedTopicId;
          setDraggedTopicId(null);
          setDropTarget(null);
          onUpdateWorkspace((prev) => ({
            ...prev,
            topics: moveTopicInList(prev.topics, subj.id, dragId, tp.id, pos),
            updatedAt: new Date().toISOString(),
          }));
          if (pos === 'inside') {
            setCollapsedParentIds((prev) => {
              if (!prev.has(tp.id)) return prev;
              const next = new Set(prev);
              next.delete(tp.id);
              return next;
            });
          }
        }}
        className={`group relative transition-colors ${isDragging ? 'opacity-45' : ''} ${
          dropPos === 'inside'
            ? 'bg-[color-mix(in_srgb,var(--e3)_10%,var(--card))] ring-1 ring-inset ring-[var(--e3)]'
            : 'hover:bg-[var(--bg)]/60'
        } ${
          dropPos === 'before'
            ? 'border-t-2 border-t-[var(--e3)]'
            : dropPos === 'after'
            ? 'border-b-2 border-b-[var(--e3)]'
            : ''
        }`}
      >
        <div
          className={`flex flex-wrap items-center justify-between gap-x-3 gap-y-2 py-2.5 pr-3 sm:flex-nowrap sm:pr-4 ${indentClass}`}
        >
          {/* Left: Drag, Collapse, Check/Status, Title & Quiet Metadata */}
          <div className="flex min-w-0 flex-1 items-center gap-2">
            {allowDrag && (
              <span
                title="Drag to reorder, or drop onto a topic to nest as a sub-topic"
                className="hidden h-6 w-3.5 shrink-0 cursor-grab items-center justify-center text-[var(--mute)]/40 group-hover:text-[var(--mute)] active:cursor-grabbing sm:inline-flex"
                aria-hidden="true"
              >
                <GripVertical className="h-3.5 w-3.5" />
              </span>
            )}

            {showIndent && node.depth > 0 && (
              <CornerDownRight
                className="h-3.5 w-3.5 shrink-0 text-[var(--mute)]/70"
                aria-hidden="true"
              />
            )}

            {isParent ? (
              <button
                type="button"
                onClick={() =>
                  setCollapsedParentIds((prev) => {
                    const next = new Set(prev);
                    if (next.has(tp.id)) next.delete(tp.id);
                    else next.add(tp.id);
                    return next;
                  })
                }
                aria-expanded={!isCollapsed}
                aria-label={isCollapsed ? `Expand ${tp.name}` : `Collapse ${tp.name}`}
                className="flex h-6 w-5 shrink-0 cursor-pointer items-center justify-center rounded text-[var(--mute)] hover:text-[var(--ink)]"
              >
                {isCollapsed ? (
                  <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                )}
              </button>
            ) : (
              showIndent && node.depth === 0 && <span className="hidden w-1 shrink-0 sm:block" />
            )}

            {/* Quick Done/Cycle Checkbox */}
            <button
              type="button"
              onClick={() => handleSetTopicConfidence(tp.id, conf === 3 ? 0 : 3)}
              title={
                conf === 3
                  ? 'Mastered — click to reset'
                  : isParent
                  ? 'Mark topic & sub-topics mastered'
                  : 'Mark mastered'
              }
              aria-label={`Toggle mastered for ${tp.name}`}
              className="flex h-4.5 w-4.5 shrink-0 cursor-pointer items-center justify-center rounded-full border transition-transform hover:scale-110"
              style={{
                borderColor: conf === 0 ? 'var(--line)' : CONFIDENCE_META[conf].color,
                backgroundColor: conf === 3 ? 'var(--ok)' : 'transparent',
              }}
            >
              {conf === 3 ? (
                <Check className="h-2.5 w-2.5 text-white" strokeWidth={3} aria-hidden="true" />
              ) : conf > 0 ? (
                <span
                  className="h-2 w-2 rounded-full"
                  style={{ backgroundColor: CONFIDENCE_META[conf].color }}
                />
              ) : null}
            </button>

            {isEditing ? (
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                <input
                  type="text"
                  value={editingTopicSpec}
                  onChange={(e) => setEditingTopicSpec(e.target.value)}
                  placeholder="Spec"
                  className="sd-input w-20 py-1 text-xs"
                />
                <input
                  type="text"
                  autoFocus
                  value={editingTopicName}
                  onChange={(e) => setEditingTopicName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleRenameSubtopic(tp.id);
                    } else if (e.key === 'Escape') {
                      setEditingTopicId(null);
                    }
                  }}
                  className="sd-input min-w-[140px] flex-1 py-1 text-sm"
                />
                <button
                  type="button"
                  onClick={() => handleRenameSubtopic(tp.id)}
                  className="sd-btn-pri px-2.5 py-1 text-xs whitespace-nowrap"
                >
                  Save
                </button>
                <button
                  type="button"
                  onClick={() => setEditingTopicId(null)}
                  className="sd-btn px-2 py-1 text-xs whitespace-nowrap"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  {tp.specCode && (
                    <span className="font-mono-num shrink-0 text-xs font-semibold text-[var(--mute)] tabular-nums">
                      {tp.specCode}
                    </span>
                  )}
                  {hasNotes ? (
                    <button
                      type="button"
                      onClick={() => onOpenSubjectNotes(subj.id, tp.id)}
                      className={`min-w-0 cursor-pointer truncate text-left text-sm font-semibold transition-colors hover:text-[var(--e3)] ${
                        conf === 3 ? 'text-[var(--mute)]' : 'text-[var(--ink)]'
                      }`}
                      title={`Open Study Notes for ${tp.name}`}
                    >
                      {tp.name}
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => handleSetTopicConfidence(tp.id, conf === 3 ? 0 : 3)}
                      className={`min-w-0 cursor-pointer truncate text-left text-sm font-semibold transition-colors ${
                        conf === 3
                          ? 'text-[var(--mute)] line-through'
                          : 'text-[var(--ink)] hover:text-[var(--ok)]'
                      }`}
                      title={conf === 3 ? 'Mark incomplete' : 'Mark mastered'}
                    >
                      {tp.name}
                    </button>
                  )}

                  {dropPos === 'inside' && (
                    <span className="shrink-0 text-[11px] font-semibold text-[var(--e3)]">
                      Nest inside
                    </span>
                  )}
                </div>

                {/* Quiet unboxed metadata line */}
                {(hasNotes ||
                  (!showIndent && node.ancestors.length > 0) ||
                  node.childCount > 0 ||
                  cardsCount > 0) && (
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[var(--mute)]">
                    {!showIndent && node.ancestors.length > 0 && (
                      <>
                        <span className="truncate max-w-[200px]">
                          {node.ancestors.map((a) => a.name).join(' › ')}
                        </span>
                        <span aria-hidden="true">·</span>
                      </>
                    )}
                    {hasNotes ? (
                      sectionHeadings.length > 0 ? (
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedNoteSectionsIds((prev) => {
                              const next = new Set(prev);
                              if (next.has(tp.id)) next.delete(tp.id);
                              else next.add(tp.id);
                              return next;
                            })
                          }
                          className="inline-flex cursor-pointer items-center gap-1 font-medium text-[var(--e3)] hover:underline"
                        >
                          <FileText className="h-3 w-3" aria-hidden="true" />
                          <span className="font-mono-num tabular-nums">
                            {sectionHeadings.length} note section
                            {sectionHeadings.length === 1 ? '' : 's'}
                          </span>
                          {isSectionsExpanded ? (
                            <ChevronDown className="h-3 w-3" aria-hidden="true" />
                          ) : (
                            <ChevronRight className="h-3 w-3" aria-hidden="true" />
                          )}
                        </button>
                      ) : (
                        <span className="inline-flex items-center gap-1 font-medium text-[var(--e3)]">
                          <FileText className="h-3 w-3" aria-hidden="true" />
                          <span>Study note</span>
                        </span>
                      )
                    ) : (
                      <span>Checklist task</span>
                    )}

                    {node.childCount > 0 && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono-num tabular-nums">
                          {node.childCount} sub-topic{node.childCount === 1 ? '' : 's'}
                        </span>
                      </>
                    )}

                    {cardsCount > 0 && (
                      <>
                        <span aria-hidden="true">·</span>
                        {onOpenTopicCards ? (
                          <button
                            type="button"
                            onClick={() => onOpenTopicCards(subj.id, tp.id)}
                            className="font-mono-num cursor-pointer tabular-nums hover:text-[var(--ink)] hover:underline"
                          >
                            {cardsCount} flashcard{cardsCount === 1 ? '' : 's'}
                          </button>
                        ) : (
                          <span className="font-mono-num tabular-nums">
                            {cardsCount} card{cardsCount === 1 ? '' : 's'}
                          </span>
                        )}
                      </>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Right: Direct 1-click Confidence Bar + Note Action + Overflow */}
          {!isEditing && (
            <div className="flex shrink-0 items-center gap-1.5 pl-6 sm:pl-0">
              {onStartStopwatch && stopwatch?.topicId === tp.id && (
                <button
                  type="button"
                  onClick={() =>
                    onStartStopwatch({
                      subjectId: subj.id,
                      subjectName: subj.name,
                      topicId: tp.id,
                      topicName: tp.name,
                    })
                  }
                  className="sd-btn border-[var(--e3)] px-2 py-1 text-[11px] text-[var(--e3)] whitespace-nowrap"
                >
                  {stopwatch.running ? (
                    <Pause className="h-3 w-3" aria-hidden="true" />
                  ) : (
                    <Play className="h-3 w-3" aria-hidden="true" />
                  )}
                  <span className="font-mono-num tabular-nums">{stopwatch.text}</span>
                </button>
              )}

              {/* Direct 1-click Weak / OK / Done segmented control */}
              <div
                className="flex items-center rounded-lg border border-[var(--line)] bg-[var(--bg)] p-0.5"
                role="group"
                aria-label={`Confidence for ${tp.name}`}
              >
                {([1, 2, 3] as const).map((lvl) => {
                  const active = conf === lvl;
                  return (
                    <button
                      key={lvl}
                      type="button"
                      onClick={() => handleSetTopicConfidence(tp.id, active ? 0 : lvl)}
                      title={
                        isParent
                          ? `${CONFIDENCE_META[lvl].label} (also sets sub-topics)`
                          : CONFIDENCE_META[lvl].label
                      }
                      className={`cursor-pointer rounded-md px-2 py-0.5 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                        active ? 'text-white' : 'text-[var(--mute)] hover:text-[var(--ink)]'
                      }`}
                      style={active ? { backgroundColor: CONFIDENCE_META[lvl].color } : undefined}
                    >
                      {CONFIDENCE_META[lvl].short}
                    </button>
                  );
                })}
              </div>

              {/* Direct Study Note link / create */}
              {hasNotes ? (
                <button
                  type="button"
                  onClick={() => onOpenSubjectNotes(subj.id, tp.id)}
                  title={`Open Study Notes for ${tp.name}`}
                  className="sd-btn px-2.5 py-1 text-[11px] font-semibold text-[var(--e3)] whitespace-nowrap shrink-0"
                >
                  <span>Notes</span>
                  <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => handleStartNotesForTopic(subj.id, tp)}
                  title={`Start writing Study Notes for ${tp.name}`}
                  className="sd-btn px-2.5 py-1 text-[11px] font-medium text-[var(--mute)] hover:text-[var(--ink)] whitespace-nowrap shrink-0"
                >
                  <FilePlus2 className="h-3 w-3" aria-hidden="true" />
                  <span className="hidden md:inline">Add note</span>
                </button>
              )}

              {/* Overflow menu for secondary actions */}
              <div className="relative" ref={isMenuOpen ? menuContainerRef : undefined}>
                <button
                  type="button"
                  onClick={() => setOpenMenuTopicId((cur) => (cur === tp.id ? null : tp.id))}
                  aria-expanded={isMenuOpen}
                  aria-label={`More actions for ${tp.name}`}
                  className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg border border-transparent text-[var(--mute)] transition-colors hover:border-[var(--line)] hover:bg-[var(--card)] hover:text-[var(--ink)]"
                >
                  <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
                </button>

                {isMenuOpen && (
                  <div
                    role="menu"
                    className="absolute right-0 top-8 z-30 w-52 rounded-xl border border-[var(--line)] bg-[var(--card)] p-1 shadow-lg"
                  >
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setNewParentTopicId(tp.id);
                        setOpenMenuTopicId(null);
                        window.setTimeout(() => addInputRef.current?.focus(), 40);
                      }}
                      className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-[var(--ink)] hover:bg-[var(--bg)]"
                    >
                      <Plus className="h-3.5 w-3.5 text-[var(--mute)]" aria-hidden="true" />
                      <span>Add sub-topic</span>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMovingTopicId(tp.id);
                        setOpenMenuTopicId(null);
                      }}
                      className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-[var(--ink)] hover:bg-[var(--bg)]"
                    >
                      <FolderInput className="h-3.5 w-3.5 text-[var(--mute)]" aria-hidden="true" />
                      <span>Move / nest under…</span>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        handleAddTopicToTodo(subj, tp);
                        setOpenMenuTopicId(null);
                      }}
                      className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-[var(--ink)] hover:bg-[var(--bg)]"
                    >
                      <CalendarPlus className="h-3.5 w-3.5 text-[var(--mute)]" aria-hidden="true" />
                      <span>Add to Today&apos;s To-Do</span>
                    </button>

                    {onStartStopwatch && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          onStartStopwatch({
                            subjectId: subj.id,
                            subjectName: subj.name,
                            topicId: tp.id,
                            topicName: tp.name,
                          });
                          setOpenMenuTopicId(null);
                        }}
                        className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-[var(--ink)] hover:bg-[var(--bg)]"
                      >
                        <Timer className="h-3.5 w-3.5 text-[var(--e3)]" aria-hidden="true" />
                        <span>
                          {stopwatch?.topicId === tp.id
                            ? stopwatch.running
                              ? 'Pause stopwatch'
                              : 'Resume stopwatch'
                            : 'Start stopwatch'}
                        </span>
                      </button>
                    )}

                    {!tp.taskOnly && !hasNotes && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          handleConvertToTaskOnly(tp.id);
                          setOpenMenuTopicId(null);
                        }}
                        className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-[var(--ink)] hover:bg-[var(--bg)]"
                      >
                        <ListChecks className="h-3.5 w-3.5 text-[var(--mute)]" aria-hidden="true" />
                        <span>Keep as checklist task</span>
                      </button>
                    )}

                    <div className="my-1 h-px bg-[var(--line)]" />

                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setEditingTopicId(tp.id);
                        setEditingTopicName(tp.name);
                        setEditingTopicSpec(tp.specCode || '');
                        setOpenMenuTopicId(null);
                      }}
                      className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-[var(--ink)] hover:bg-[var(--bg)]"
                    >
                      <Edit3 className="h-3.5 w-3.5 text-[var(--mute)]" aria-hidden="true" />
                      <span>Rename / edit spec</span>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setOpenMenuTopicId(null);
                        handleDeleteSubtopic(tp.id);
                      }}
                      className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-[var(--bad)] hover:bg-[var(--bg)]"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Delete topic</span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Inline Parent Mover Bar */}
        {isMoving && (
          <div
            className={`flex flex-wrap items-center gap-2 border-t border-[var(--line)]/70 bg-[var(--bg)] py-2 pr-4 text-xs ${indentClass}`}
          >
            <span className="font-semibold text-[var(--mute)]">Move under:</span>
            <select
              defaultValue={tp.parentTopicId || ''}
              onChange={(e) => handleChangeTopicParent(subj.id, tp.id, e.target.value)}
              className="sd-input w-56 py-1 text-xs"
            >
              <option value="">Top-level (no parent)</option>
              {parentOptions.map((opt) => (
                <option key={opt.topic.id} value={opt.topic.id}>
                  {'\u00A0\u00A0'.repeat(opt.depth)}
                  {opt.depth > 0 ? '↳ ' : ''}
                  {opt.topic.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => setMovingTopicId(null)}
              className="sd-btn px-2.5 py-1 text-xs"
            >
              Cancel
            </button>
          </div>
        )}

        {/* Inline Expandable Study Note Sections Preview */}
        {isSectionsExpanded && sectionHeadings.length > 0 && (
          <div
            className={`border-t border-[var(--line)]/60 bg-[var(--bg)]/60 py-2 pr-4 ${
              showIndent
                ? node.depth === 0
                  ? 'pl-11 sm:pl-14'
                  : 'pl-14 sm:pl-20'
                : 'pl-10 sm:pl-12'
            }`}
          >
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
              <span className="font-semibold text-[var(--mute)]">Sections in note:</span>
              {sectionHeadings.map((heading, idx) => (
                <button
                  key={`${tp.id}-sec-${idx}`}
                  type="button"
                  onClick={() => onOpenSubjectNotes(subj.id, tp.id)}
                  className="inline-flex cursor-pointer items-center gap-1 text-[var(--ink)] hover:text-[var(--e3)] hover:underline"
                >
                  <span className="font-mono-num text-[10px] text-[var(--mute)] tabular-nums">
                    {idx + 1}.
                  </span>
                  <span>{heading}</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    );
  };

  // =========================================================================
  // MAIN 2-COLUMN WORKSPACE LAYOUT (Subjects Sidebar + Dedicated Subject Hub)
  // =========================================================================
  return (
    <div className="flex h-full flex-col overflow-hidden bg-[var(--bg)] lg:flex-row">
      {/* Persistent Collapsible Left Subjects Sidebar */}
      <aside
        className={`shrink-0 border-b border-[var(--line)] bg-[var(--card)] transition-[width] duration-150 lg:flex lg:flex-col lg:border-b-0 lg:border-r ${
          sidebarCollapsed ? 'lg:w-[58px]' : 'lg:w-[258px]'
        }`}
      >
        <div
          className={`flex items-center gap-2 py-3 lg:border-b lg:border-[var(--line)] ${
            sidebarCollapsed ? 'justify-between px-3.5 lg:justify-center lg:px-1.5' : 'justify-between px-3.5'
          }`}
        >
          <span
            className={`font-display text-sm font-bold text-[var(--ink)] ${
              sidebarCollapsed ? 'lg:hidden' : ''
            }`}
          >
            Subjects
          </span>
          <div className="flex items-center gap-1">
            {!sidebarCollapsed && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setActiveSubjId(null);
                    setCustomOpen(false);
                    setQuickAddOpen(true);
                  }}
                  title="Browse 22 preset subjects"
                  className="sd-btn px-2 py-1 text-[11px] whitespace-nowrap"
                >
                  <Plus className="h-3 w-3" aria-hidden="true" />
                  <span>Library</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setActiveSubjId(null);
                    setQuickAddOpen(false);
                    setCustomOpen(true);
                  }}
                  title="Create a custom subject"
                  className="sd-btn-pri px-2 py-1 text-[11px] whitespace-nowrap"
                >
                  <Plus className="h-3 w-3" aria-hidden="true" />
                  <span>New</span>
                </button>
              </>
            )}
            <button
              type="button"
              onClick={toggleSidebarCollapsed}
              title={sidebarCollapsed ? 'Expand subjects sidebar' : 'Collapse subjects sidebar'}
              aria-label={sidebarCollapsed ? 'Expand subjects sidebar' : 'Collapse subjects sidebar'}
              className="sd-btn hidden h-7 w-7 shrink-0 p-0 text-[var(--mute)] hover:text-[var(--ink)] lg:inline-flex"
            >
              {sidebarCollapsed ? (
                <PanelLeftOpen className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <PanelLeftClose className="h-3.5 w-3.5" aria-hidden="true" />
              )}
            </button>
          </div>
        </div>

        {sidebarCollapsed ? (
          <>
            {/* Compact Desktop Rail */}
            <nav
              aria-label="Subjects navigation"
              className="hidden min-h-0 flex-1 flex-col items-center gap-1.5 overflow-y-auto px-1.5 py-2.5 lg:flex"
            >
              <button
                type="button"
                onClick={() => {
                  selectSubject(null);
                  setQuickAddOpen(false);
                  setCustomOpen(false);
                }}
                title={`All Subjects (${workspace.subjects.length})`}
                aria-label="All Subjects"
                className={`flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-lg border transition-colors ${
                  !activeSubject && !quickAddOpen && !customOpen
                    ? 'border-[var(--e3)] bg-[color-mix(in_srgb,var(--e3)_12%,var(--bg))] text-[var(--e3)]'
                    : 'border-transparent text-[var(--mute)] hover:bg-[var(--bg)] hover:text-[var(--ink)]'
                }`}
              >
                <LayoutGrid className="h-4 w-4" aria-hidden="true" />
              </button>

              {workspace.subjects.length > 0 && (
                <div className="my-0.5 h-px w-6 bg-[var(--line)]" />
              )}

              {workspace.subjects.map((s) => {
                const st = subjectStatsMap.get(s.id);
                const selected = activeSubject?.id === s.id;
                const initials = s.name.trim().slice(0, 2).toUpperCase();
                return (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => selectSubject(s.id)}
                    title={`${s.name} · ${st?.readinessPct || 0}% ready (${st?.withNotes || 0} notes)`}
                    aria-label={s.name}
                    className={`relative flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-lg border text-[11px] font-bold transition-colors ${
                      selected
                        ? 'border-[var(--e3)] bg-[color-mix(in_srgb,var(--e3)_14%,var(--bg))] text-[var(--ink)]'
                        : 'border-transparent text-[var(--mute)] hover:bg-[var(--bg)] hover:text-[var(--ink)]'
                    }`}
                  >
                    <span
                      className="h-2.5 w-2.5 rounded-full"
                      style={{ backgroundColor: s.color }}
                      aria-hidden="true"
                    />
                    <span className="sr-only">{initials}</span>
                  </button>
                );
              })}

              <button
                type="button"
                onClick={() => {
                  setActiveSubjId(null);
                  setCustomOpen(false);
                  setQuickAddOpen(true);
                }}
                title="Add subject"
                aria-label="Add subject"
                className="sd-btn-pri mt-auto flex h-8 w-8 shrink-0 p-0"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </nav>

            {/* Mobile horizontal strip stays normal even if desktop rail collapsed */}
            <nav
              aria-label="Subjects navigation"
              className="flex gap-1.5 overflow-x-auto px-3 pb-2.5 lg:hidden"
            >
              <button
                type="button"
                onClick={() => {
                  selectSubject(null);
                  setQuickAddOpen(false);
                  setCustomOpen(false);
                }}
                className={`flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold whitespace-nowrap ${
                  !activeSubject && !quickAddOpen && !customOpen
                    ? 'border-[var(--e3)] bg-[color-mix(in_srgb,var(--e3)_10%,var(--bg))] text-[var(--ink)]'
                    : 'border-transparent text-[var(--mute)]'
                }`}
              >
                <LayoutGrid className="h-3.5 w-3.5" aria-hidden="true" />
                <span>All ({workspace.subjects.length})</span>
              </button>
              {workspace.subjects.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => selectSubject(s.id)}
                  className={`flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold whitespace-nowrap ${
                    activeSubject?.id === s.id
                      ? 'border-[var(--e3)] bg-[color-mix(in_srgb,var(--e3)_10%,var(--bg))] text-[var(--ink)]'
                      : 'border-transparent text-[var(--mute)]'
                  }`}
                >
                  <span
                    className="h-2 w-2 rounded-full"
                    style={{ backgroundColor: s.color }}
                    aria-hidden="true"
                  />
                  <span>{s.name}</span>
                </button>
              ))}
            </nav>
          </>
        ) : (
          <nav
            aria-label="Subjects navigation"
            className="flex gap-1.5 overflow-x-auto px-3 pb-2.5 lg:min-h-0 lg:flex-1 lg:flex-col lg:overflow-y-auto lg:overflow-x-visible lg:py-2.5"
          >
            <button
              type="button"
              onClick={() => {
                selectSubject(null);
                setQuickAddOpen(false);
                setCustomOpen(false);
              }}
              className={`flex shrink-0 cursor-pointer items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-left text-xs font-semibold transition-colors whitespace-nowrap lg:w-full ${
                !activeSubject && !quickAddOpen && !customOpen
                  ? 'border-[var(--e3)] bg-[color-mix(in_srgb,var(--e3)_10%,var(--bg))] text-[var(--ink)]'
                  : 'border-transparent text-[var(--mute)] hover:bg-[var(--bg)] hover:text-[var(--ink)]'
              }`}
            >
              <span className="flex items-center gap-2">
                <LayoutGrid className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>All Subjects</span>
              </span>
              <span className="font-mono-num text-[11px] text-[var(--mute)] tabular-nums">
                {workspace.subjects.length}
              </span>
            </button>

            {workspace.subjects.length > 0 && (
              <div className="my-1 hidden h-px bg-[var(--line)] lg:block" />
            )}

            {workspace.subjects.map((s) => {
              const st = subjectStatsMap.get(s.id);
              const selected = activeSubject?.id === s.id;
              const countdown = formatExamCountdown(s.examDate);
              const total = st?.total || 0;
              const pct = st?.readinessPct || 0;
              return (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => selectSubject(s.id)}
                  className={`flex shrink-0 cursor-pointer flex-col gap-1 rounded-lg border px-2.5 py-2 text-left transition-colors lg:w-full ${
                    selected
                      ? 'border-[var(--e3)] bg-[color-mix(in_srgb,var(--e3)_10%,var(--bg))]'
                      : 'border-transparent hover:bg-[var(--bg)]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex min-w-0 items-center gap-2">
                      <span
                        className="h-2.5 w-2.5 shrink-0 rounded-full"
                        style={{ backgroundColor: s.color }}
                        aria-hidden="true"
                      />
                      <span
                        className={`truncate text-xs ${
                          selected ? 'font-bold text-[var(--ink)]' : 'font-semibold text-[var(--ink)]'
                        }`}
                      >
                        {s.name}
                      </span>
                    </span>
                    <span className="font-mono-num shrink-0 text-[11px] text-[var(--mute)] tabular-nums">
                      {pct}%
                    </span>
                  </div>
                  <div className="hidden items-center justify-between gap-2 text-[10px] text-[var(--mute)] lg:flex">
                    <span className="font-mono-num tabular-nums">
                      {st?.withNotes || 0} notes · {total} topics
                    </span>
                    {countdown && (
                      <span className="font-mono-num shrink-0 tabular-nums">{countdown}</span>
                    )}
                  </div>
                  {total > 0 && (
                    <div className="hidden h-1 w-full overflow-hidden rounded-full bg-[var(--line)] lg:flex">
                      <div
                        style={{
                          width: `${((st?.confCounts[3] || 0) / total) * 100}%`,
                          backgroundColor: 'var(--ok)',
                        }}
                      />
                      <div
                        style={{
                          width: `${((st?.confCounts[2] || 0) / total) * 100}%`,
                          backgroundColor: 'var(--e2)',
                        }}
                      />
                      <div
                        style={{
                          width: `${((st?.confCounts[1] || 0) / total) * 100}%`,
                          backgroundColor: 'var(--bad)',
                        }}
                      />
                    </div>
                  )}
                </button>
              );
            })}
          </nav>
        )}
      </aside>

      {/* Main Content Area */}
      <div className="min-w-0 flex-1 overflow-y-auto">
        {/* Subtle feedback toast */}
        {toastMsg && (
          <div
            role="status"
            aria-live="polite"
            className="fixed bottom-5 right-5 z-40 rounded-lg border border-[var(--line)] bg-[var(--ink)] px-3.5 py-2 text-xs font-semibold text-[var(--bg)] shadow-lg"
          >
            {toastMsg}
          </div>
        )}

        {activeSubject ? (
          (() => {
            const subj = activeSubject;
            const topics = workspace.topics.filter((t) => t.subjectId === subj.id);
            const cards = workspace.flashcards.filter((c) => c.subjectId === subj.id);
            const cardsByTopic = new Map<string, number>();
            for (const c of cards) {
              if (c.topicId) {
                cardsByTopic.set(c.topicId, (cardsByTopic.get(c.topicId) || 0) + 1);
              }
            }

            const stats = subjectStatsMap.get(subj.id) || {
              total: 0,
              withNotes: 0,
              tasksOnly: 0,
              confCounts: [0, 0, 0, 0] as [number, number, number, number],
              readinessPct: 0,
              cardsCount: 0,
            };
            const topicTotal = Math.max(1, topics.length);
            const topicTree = buildTopicTreeList(topics);
            const parentIds = topicTree.filter((n) => n.childCount > 0).map((n) => n.topic.id);
            const allCollapsed =
              parentIds.length > 0 && parentIds.every((id) => collapsedParentIds.has(id));

            const parentLookup = new Map<string, string | undefined>();
            topics.forEach((t) => parentLookup.set(t.id, t.parentTopicId));
            const hasCollapsedAncestor = (topicId: string): boolean => {
              let cur = parentLookup.get(topicId);
              const seen = new Set<string>();
              while (cur && !seen.has(cur)) {
                seen.add(cur);
                if (collapsedParentIds.has(cur)) return true;
                cur = parentLookup.get(cur);
              }
              return false;
            };

            const q = topicSearch.trim().toLowerCase();
            const isSearchingOrFiltering =
              Boolean(q) || scopeFilter !== 'all' || topicFilterConf !== 'all';

            const filteredNodes = topicTree.filter((node) => {
              const t = node.topic;
              const hasN = topicHasRealNotes(t);
              if (scopeFilter === 'notes' && !hasN) return false;
              if (scopeFilter === 'tasks' && hasN) return false;

              const c = getTopicConfidence(t);
              if (topicFilterConf === 'needs-work' && c !== 0 && c !== 1) return false;
              if (typeof topicFilterConf === 'number' && c !== topicFilterConf) return false;

              if (q) {
                const secMatch = getPopulatedSectionHeadings(t).some((h) =>
                  h.toLowerCase().includes(q)
                );
                return (
                  t.name.toLowerCase().includes(q) ||
                  (t.specCode || '').toLowerCase().includes(q) ||
                  secMatch
                );
              }
              if (groupMode === 'tree' && !isSearchingOrFiltering && hasCollapsedAncestor(t.id)) {
                return false;
              }
              return true;
            });

            // Suggested next to revise: prioritise Weak (1) then Unstarted (0), preferring leaf topics or ones with notes
            const suggestedNext = topics
              .filter((t) => {
                const c = getTopicConfidence(t);
                return c === 1 || c === 0;
              })
              .sort((a, b) => {
                const ca = getTopicConfidence(a);
                const cb = getTopicConfidence(b);
                if (ca !== cb) return ca === 1 ? -1 : 1; // Weak before Unstarted
                const na = topicHasRealNotes(a) ? 1 : 0;
                const nb = topicHasRealNotes(b) ? 1 : 0;
                return nb - na;
              })
              .slice(0, 3);

            const canDragReorder = groupMode === 'tree' && !isSearchingOrFiltering;
            const isEditingSubj = editingSubjId === subj.id;
            const countdown = formatExamCountdown(subj.examDate);
            const activeParentTopic = newParentTopicId
              ? topics.find((t) => t.id === newParentTopicId) || null
              : null;

            return (
              <div className="mx-auto max-w-5xl space-y-5 px-4 py-5 sm:px-6">
                {/* Subject Header */}
                <section className="sd-card p-5">
                  {isEditingSubj ? (
                    <div className="space-y-3">
                      <div className="flex items-center justify-between">
                        <h2 className="font-display text-base font-bold text-[var(--ink)]">
                          Edit {subj.name}
                        </h2>
                        <button
                          type="button"
                          onClick={() => setEditingSubjId(null)}
                          aria-label="Cancel editing"
                          className="sd-btn h-8 w-8 p-0"
                        >
                          <X className="h-4 w-4" aria-hidden="true" />
                        </button>
                      </div>
                      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                        <label className="text-xs font-semibold text-[var(--mute)]">
                          Subject Name
                          <input
                            type="text"
                            value={editForm.name ?? subj.name}
                            onChange={(e) => setEditForm({ ...editForm, name: e.target.value })}
                            className="sd-input mt-1 text-xs"
                          />
                        </label>
                        <label className="text-xs font-semibold text-[var(--mute)]">
                          Exam Board
                          <input
                            type="text"
                            value={editForm.examBoard ?? subj.examBoard}
                            onChange={(e) =>
                              setEditForm({ ...editForm, examBoard: e.target.value })
                            }
                            className="sd-input mt-1 text-xs"
                          />
                        </label>
                        <label className="text-xs font-semibold text-[var(--mute)]">
                          Target Grade
                          <input
                            type="text"
                            value={editForm.targetGrade ?? subj.targetGrade ?? ''}
                            onChange={(e) =>
                              setEditForm({ ...editForm, targetGrade: e.target.value })
                            }
                            placeholder="e.g. Grade 9 / A*"
                            className="sd-input mt-1 text-xs"
                          />
                        </label>
                        <label className="text-xs font-semibold text-[var(--mute)]">
                          Planner Priority
                          <select
                            value={editForm.weight ?? subj.weight}
                            onChange={(e) =>
                              setEditForm({
                                ...editForm,
                                weight: Number(e.target.value) as 1 | 2 | 3,
                              })
                            }
                            className="sd-input mt-1 text-xs"
                          >
                            <option value={1}>Low priority</option>
                            <option value={2}>Standard priority</option>
                            <option value={3}>High priority</option>
                          </select>
                        </label>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {SUBJECT_COLOR_SWATCHES.map((col) => (
                            <button
                              key={col}
                              type="button"
                              aria-label={`Select color ${col}`}
                              onClick={() => setEditForm({ ...editForm, color: col })}
                              className={`h-5 w-5 cursor-pointer rounded-full border-2 ${
                                (editForm.color || subj.color) === col
                                  ? 'border-[var(--ink)]'
                                  : 'border-transparent'
                              }`}
                              style={{ backgroundColor: col }}
                            />
                          ))}
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              if (confirmDeleteId === subj.id) {
                                handleDeleteSubject(subj.id);
                              } else {
                                setConfirmDeleteId(subj.id);
                              }
                            }}
                            className="sd-btn px-3 py-1.5 text-xs text-[var(--bad)] whitespace-nowrap"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>
                              {confirmDeleteId === subj.id ? 'Confirm Delete' : 'Delete Subject'}
                            </span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleSaveEdit(subj.id)}
                            className="sd-btn-pri px-4 py-1.5 text-xs whitespace-nowrap"
                          >
                            Save Changes
                          </button>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="flex flex-wrap items-start justify-between gap-4">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2.5">
                            <span
                              className="h-3.5 w-3.5 shrink-0 rounded-full"
                              style={{ backgroundColor: subj.color }}
                              aria-hidden="true"
                            />
                            <h1 className="font-display truncate text-2xl font-extrabold tracking-tight text-[var(--ink)]">
                              {subj.name}
                            </h1>
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[var(--mute)]">
                            <span>{subj.examBoard || 'Revision'}</span>
                            {subj.targetGrade && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>Target {subj.targetGrade}</span>
                              </>
                            )}
                            <span aria-hidden="true">·</span>
                            <span className="font-mono-num tabular-nums">
                              {stats.withNotes} study note{stats.withNotes === 1 ? '' : 's'}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono-num tabular-nums">
                              {stats.tasksOnly} checklist task{stats.tasksOnly === 1 ? '' : 's'}
                            </span>
                            {countdown && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="font-mono-num tabular-nums">
                                  Exam {countdown === 'Today' || countdown === 'Past' ? countdown.toLowerCase() : `in ${countdown}`}
                                </span>
                              </>
                            )}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => onOpenSubjectNotes(subj.id)}
                            className="sd-btn-pri px-3.5 py-1.5 text-xs whitespace-nowrap shrink-0"
                          >
                            <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Study Notes ({stats.withNotes})</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => onOpenSubjectCards(subj.id)}
                            className="sd-btn px-3 py-1.5 text-xs whitespace-nowrap shrink-0"
                          >
                            <Layers className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Flashcards ({cards.length})</span>
                          </button>
                          {onStartStopwatch && (
                            <button
                              type="button"
                              onClick={() =>
                                onStartStopwatch({
                                  subjectId: subj.id,
                                  subjectName: subj.name,
                                })
                              }
                              className={`sd-btn px-3 py-1.5 text-xs whitespace-nowrap shrink-0 ${
                                stopwatch?.subjectId === subj.id && !stopwatch?.topicId
                                  ? 'border-[var(--e3)] text-[var(--e3)]'
                                  : ''
                              }`}
                            >
                              {stopwatch?.subjectId === subj.id && !stopwatch?.topicId ? (
                                stopwatch.running ? (
                                  <>
                                    <Pause className="h-3.5 w-3.5" aria-hidden="true" />
                                    <span className="font-mono-num tabular-nums">
                                      {stopwatch.text}
                                    </span>
                                  </>
                                ) : (
                                  <>
                                    <Play className="h-3.5 w-3.5" aria-hidden="true" />
                                    <span className="font-mono-num tabular-nums">
                                      {stopwatch.text}
                                    </span>
                                  </>
                                )
                              ) : (
                                <>
                                  <Timer className="h-3.5 w-3.5 text-[var(--e3)]" aria-hidden="true" />
                                  <span>Timer</span>
                                </>
                              )}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              setEditingSubjId(subj.id);
                              setEditForm({ ...subj });
                              setConfirmDeleteId(null);
                            }}
                            title="Edit subject details"
                            aria-label={`Edit ${subj.name}`}
                            className="sd-btn h-8 w-8 p-0"
                          >
                            <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            onClick={() => onShareSubject(subj.id)}
                            title="Share subject"
                            aria-label={`Share ${subj.name}`}
                            className="sd-btn h-8 w-8 p-0"
                          >
                            <Share2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      </div>

                      {/* Readiness bar + inline clickable breakdown + exam date */}
                      <div className="mt-4 space-y-2 border-t border-[var(--line)] pt-3.5">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                          <div className="font-mono-num flex flex-wrap items-center gap-x-3 gap-y-1 tabular-nums">
                            <span className="font-bold text-[var(--ink)]">
                              {stats.readinessPct}% ready
                            </span>
                            <span aria-hidden="true" className="text-[var(--line)]">
                              |
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                setTopicFilterConf((cur) => (cur === 3 ? 'all' : 3))
                              }
                              className={`cursor-pointer font-semibold text-[var(--ok)] hover:underline ${
                                topicFilterConf === 3 ? 'underline' : ''
                              }`}
                            >
                              {stats.confCounts[3]} mastered
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setTopicFilterConf((cur) => (cur === 2 ? 'all' : 2))
                              }
                              className={`cursor-pointer font-semibold text-[var(--e2)] hover:underline ${
                                topicFilterConf === 2 ? 'underline' : ''
                              }`}
                            >
                              {stats.confCounts[2]} alright
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setTopicFilterConf((cur) => (cur === 1 ? 'all' : 1))
                              }
                              className={`cursor-pointer font-semibold text-[var(--bad)] hover:underline ${
                                topicFilterConf === 1 ? 'underline' : ''
                              }`}
                            >
                              {stats.confCounts[1]} weak
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setTopicFilterConf((cur) => (cur === 0 ? 'all' : 0))
                              }
                              className={`cursor-pointer font-medium text-[var(--mute)] hover:underline ${
                                topicFilterConf === 0 ? 'text-[var(--ink)] underline' : ''
                              }`}
                            >
                              {stats.confCounts[0]} unstarted
                            </button>
                          </div>

                          <label className="flex items-center gap-1.5 text-xs text-[var(--mute)]">
                            <Calendar className="h-3.5 w-3.5" aria-hidden="true" />
                            <input
                              type="date"
                              aria-label="Exam date"
                              value={subj.examDate || ''}
                              onChange={(e) =>
                                onUpdateWorkspace((prev) => ({
                                  ...prev,
                                  subjects: prev.subjects.map((s) =>
                                    s.id === subj.id ? { ...s, examDate: e.target.value } : s
                                  ),
                                  updatedAt: new Date().toISOString(),
                                }))
                              }
                              className="sd-input w-auto py-1 text-xs"
                            />
                          </label>
                        </div>

                        {topics.length > 0 && (
                          <div className="flex h-2 w-full overflow-hidden rounded-full bg-[var(--line)]">
                            <div
                              style={{
                                width: `${(stats.confCounts[3] / topicTotal) * 100}%`,
                                backgroundColor: 'var(--ok)',
                              }}
                              title={`${stats.confCounts[3]} Mastered`}
                            />
                            <div
                              style={{
                                width: `${(stats.confCounts[2] / topicTotal) * 100}%`,
                                backgroundColor: 'var(--e2)',
                              }}
                              title={`${stats.confCounts[2]} Alright`}
                            />
                            <div
                              style={{
                                width: `${(stats.confCounts[1] / topicTotal) * 100}%`,
                                backgroundColor: 'var(--bad)',
                              }}
                              title={`${stats.confCounts[1]} Weak`}
                            />
                          </div>
                        )}
                      </div>
                    </>
                  )}
                </section>

                {/* Focus Next Quick Strip (only shown when topics need work) */}
                {suggestedNext.length > 0 && !isSearchingOrFiltering && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--line)] bg-[var(--card)] px-4 py-2.5 text-xs">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 min-w-0">
                      <span className="font-semibold text-[var(--mute)] whitespace-nowrap">
                        Focus next:
                      </span>
                      {suggestedNext.map((t, idx) => {
                        const c = getTopicConfidence(t);
                        const hasN = topicHasRealNotes(t);
                        return (
                          <span key={t.id} className="inline-flex items-center gap-1.5">
                            {idx > 0 && (
                              <span aria-hidden="true" className="text-[var(--line)]">
                                ·
                              </span>
                            )}
                            <button
                              type="button"
                              onClick={() => handleStartNotesForTopic(subj.id, t)}
                              className="cursor-pointer font-semibold text-[var(--ink)] hover:text-[var(--e3)] hover:underline"
                              title={hasN ? 'Open study note' : 'Start study note for this topic'}
                            >
                              {t.name}
                            </button>
                            <span
                              className="text-[10px] font-semibold"
                              style={{ color: c === 1 ? 'var(--bad)' : 'var(--mute)' }}
                            >
                              {c === 1 ? 'Weak' : 'New'}
                            </span>
                          </span>
                        );
                      })}
                    </div>
                    <button
                      type="button"
                      onClick={() => setTopicFilterConf('needs-work')}
                      className="cursor-pointer text-xs font-semibold text-[var(--e3)] hover:underline whitespace-nowrap shrink-0"
                    >
                      Show all ({stats.confCounts[0] + stats.confCounts[1]})
                    </button>
                  </div>
                )}

                {/* Unified Revision Checklist & Notes Sync Card */}
                <section className="sd-card overflow-hidden">
                  {/* Quick-Add Row */}
                  <div className="border-b border-[var(--line)] bg-[var(--bg)]/45 p-3.5 sm:p-4">
                    <form
                      onSubmit={(e) => handleAddTopic(e, subj.id, false)}
                      className="space-y-2"
                    >
                      {activeParentTopic && (
                        <div className="flex items-center justify-between gap-2 text-xs text-[var(--e3)]">
                          <span className="inline-flex items-center gap-1.5 font-semibold">
                            <CornerDownRight className="h-3.5 w-3.5" aria-hidden="true" />
                            Adding sub-topic under {activeParentTopic.name}
                          </span>
                          <button
                            type="button"
                            onClick={() => setNewParentTopicId('')}
                            className="cursor-pointer text-[var(--mute)] hover:text-[var(--ink)]"
                          >
                            Clear
                          </button>
                        </div>
                      )}

                      <div className="flex flex-wrap gap-2">
                        <input
                          type="text"
                          value={newSubtopicSpec}
                          onChange={(e) => setNewSubtopicSpec(e.target.value)}
                          placeholder="Spec (opt.)"
                          aria-label="Specification code"
                          className="sd-input w-24 py-1.5 text-xs"
                        />
                        <input
                          ref={addInputRef}
                          type="text"
                          value={newSubtopicName}
                          onChange={(e) => setNewSubtopicName(e.target.value)}
                          placeholder={
                            activeParentTopic
                              ? `Sub-topic name…`
                              : `Add a topic to ${subj.name}…`
                          }
                          className="sd-input min-w-[180px] flex-1 py-1.5 text-sm"
                        />
                        <button
                          type="submit"
                          className="sd-btn-pri px-3.5 py-1.5 text-xs whitespace-nowrap shrink-0"
                          title="Add as a revision checklist task (stays out of Study Notes until you add notes)"
                        >
                          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Add Task</span>
                        </button>
                        <button
                          type="button"
                          onClick={(e) => handleAddTopic(e, subj.id, true)}
                          disabled={!newSubtopicName.trim()}
                          className="sd-btn px-3 py-1.5 text-xs whitespace-nowrap shrink-0 disabled:opacity-45"
                          title="Create this topic and open it right away in Study Notes"
                        >
                          <FilePlus2 className="h-3.5 w-3.5 text-[var(--e3)]" aria-hidden="true" />
                          <span>+ New Note</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setBulkTopicsOpen((v) => !v)}
                          className="sd-btn px-2.5 py-1.5 text-xs text-[var(--mute)] hover:text-[var(--ink)] whitespace-nowrap shrink-0"
                        >
                          {bulkTopicsOpen ? 'Close Paste' : 'Bulk Paste'}
                        </button>
                      </div>
                    </form>

                    {bulkTopicsOpen && (
                      <form
                        onSubmit={(e) => handleBulkAddSubtopics(e, subj.id)}
                        className="mt-3 space-y-2 border-t border-[var(--line)] pt-3"
                      >
                        <label className="block text-xs font-semibold text-[var(--mute)]">
                          Paste one topic per line (added as checklist tasks; optional summary after |)
                          <textarea
                            rows={4}
                            value={bulkTopicsText}
                            onChange={(e) => setBulkTopicsText(e.target.value)}
                            placeholder={
                              'Cell Structure | Eukaryotes vs prokaryotes\nTransport in Cells | Diffusion, osmosis and active transport'
                            }
                            className="sd-input mt-1.5 text-xs"
                          />
                        </label>
                        <div className="flex justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => setBulkTopicsOpen(false)}
                            className="sd-btn px-3 py-1.5 text-xs"
                          >
                            Cancel
                          </button>
                          <button type="submit" className="sd-btn-pri px-3.5 py-1.5 text-xs">
                            Add All Tasks
                          </button>
                        </div>
                      </form>
                    )}
                  </div>

                  {/* Filters, Grouping & Search Bar */}
                  <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-[var(--line)] px-3.5 py-2.5 sm:px-4">
                    <div className="flex flex-wrap items-center gap-2">
                      {/* Scope Segmented Control */}
                      <div
                        className="flex items-center rounded-lg border border-[var(--line)] bg-[var(--bg)] p-0.5"
                        role="tablist"
                        aria-label="Filter by type"
                      >
                        {(
                          [
                            ['all', `All (${topics.length})`],
                            ['notes', `With Notes (${stats.withNotes})`],
                            ['tasks', `Tasks (${stats.tasksOnly})`],
                          ] as const
                        ).map(([key, label]) => (
                          <button
                            key={key}
                            type="button"
                            role="tab"
                            aria-selected={scopeFilter === key}
                            onClick={() => setScopeFilter(key)}
                            className={`cursor-pointer rounded-md px-2.5 py-1 text-xs font-semibold transition-colors whitespace-nowrap ${
                              scopeFilter === key
                                ? 'bg-[var(--card)] text-[var(--ink)] shadow-xs'
                                : 'text-[var(--mute)] hover:text-[var(--ink)]'
                            }`}
                          >
                            {label}
                          </button>
                        ))}
                      </div>

                      {/* Confidence Filter Select */}
                      <select
                        value={String(topicFilterConf)}
                        onChange={(e) => {
                          const v = e.target.value;
                          setTopicFilterConf(
                            v === 'all' || v === 'needs-work'
                              ? v
                              : (Number(v) as 0 | 1 | 2 | 3)
                          );
                        }}
                        aria-label="Filter by confidence"
                        className="sd-input w-auto py-1 text-xs font-medium"
                      >
                        <option value="all">All levels</option>
                        <option value="needs-work">
                          Needs work ({stats.confCounts[0] + stats.confCounts[1]})
                        </option>
                        <option value="1">Weak ({stats.confCounts[1]})</option>
                        <option value="0">Unstarted ({stats.confCounts[0]})</option>
                        <option value="2">Alright ({stats.confCounts[2]})</option>
                        <option value="3">Mastered ({stats.confCounts[3]})</option>
                      </select>

                      {/* Group Mode Select */}
                      <select
                        value={groupMode}
                        onChange={(e) => setGroupMode(e.target.value as TopicGroupMode)}
                        aria-label="Group topics by"
                        className="sd-input w-auto py-1 text-xs font-medium"
                      >
                        <option value="tree">View: Hierarchy</option>
                        <option value="confidence">Group: Confidence</option>
                        <option value="kind">Group: Notes vs Tasks</option>
                      </select>
                    </div>

                    <div className="flex items-center gap-1.5 w-full sm:w-auto">
                      {groupMode === 'tree' && parentIds.length > 0 && (
                        <button
                          type="button"
                          onClick={() =>
                            setCollapsedParentIds(allCollapsed ? new Set() : new Set(parentIds))
                          }
                          title={allCollapsed ? 'Expand all sub-topics' : 'Collapse all sub-topics'}
                          className="sd-btn h-[30px] px-2 text-xs text-[var(--mute)] hover:text-[var(--ink)] whitespace-nowrap"
                        >
                          {allCollapsed ? (
                            <ChevronsUpDown className="h-3.5 w-3.5" aria-hidden="true" />
                          ) : (
                            <ChevronsDownUp className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                        </button>
                      )}
                      <div className="relative flex-1 sm:w-48">
                        <Search
                          className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--mute)]"
                          aria-hidden="true"
                        />
                        <input
                          type="text"
                          value={topicSearch}
                          onChange={(e) => setTopicSearch(e.target.value)}
                          placeholder="Search topics or sections…"
                          className="sd-input py-1 pl-8 pr-7 text-xs"
                        />
                        {topicSearch && (
                          <button
                            type="button"
                            onClick={() => setTopicSearch('')}
                            aria-label="Clear search"
                            className="absolute right-2 top-1/2 -translate-y-1/2 cursor-pointer text-[var(--mute)] hover:text-[var(--ink)]"
                          >
                            <X className="h-3 w-3" aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Topic List Body */}
                  {filteredNodes.length === 0 ? (
                    <div className="px-6 py-12 text-center">
                      <p className="text-sm font-medium text-[var(--ink)]">
                        {topics.length === 0
                          ? `No topics in ${subj.name} yet`
                          : 'No topics match your filter'}
                      </p>
                      <p className="mt-1 text-xs text-[var(--mute)]">
                        {topics.length === 0
                          ? 'Add revision checklist tasks above, or click "+ New Note" to start writing Study Notes.'
                          : 'Try clearing your search or switching back to All levels.'}
                      </p>
                      {isSearchingOrFiltering && (
                        <button
                          type="button"
                          onClick={() => {
                            setScopeFilter('all');
                            setTopicFilterConf('all');
                            setTopicSearch('');
                          }}
                          className="sd-btn mt-3 px-3 py-1.5 text-xs"
                        >
                          Reset filters
                        </button>
                      )}
                    </div>
                  ) : groupMode === 'confidence' ? (
                    <div>
                      {([1, 0, 2, 3] as const).map((lvl) => {
                        const groupItems = filteredNodes.filter(
                          (n) => getTopicConfidence(n.topic) === lvl
                        );
                        if (groupItems.length === 0) return null;
                        return (
                          <div key={lvl} className="border-b border-[var(--line)] last:border-b-0">
                            <div className="flex items-center justify-between bg-[var(--bg)]/65 px-4 py-2 text-xs font-semibold">
                              <span
                                style={{
                                  color: lvl === 0 ? 'var(--mute)' : CONFIDENCE_META[lvl].color,
                                }}
                              >
                                {CONFIDENCE_META[lvl].label}
                              </span>
                              <span className="font-mono-num text-[var(--mute)] tabular-nums">
                                {groupItems.length}
                              </span>
                            </div>
                            <div className="divide-y divide-[var(--line)]/70">
                              {groupItems.map((node) =>
                                renderTopicRow(node, subj, topics, cardsByTopic, false, false)
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : groupMode === 'kind' ? (
                    <div>
                      {(
                        [
                          {
                            key: 'notes',
                            title: 'Linked Study Notes',
                            subtitle: 'Appears in your Study Notes sidebar',
                            items: filteredNodes.filter((n) => topicHasRealNotes(n.topic)),
                          },
                          {
                            key: 'tasks',
                            title: 'Revision Checklist Tasks',
                            subtitle: 'Stays here only until you add notes',
                            items: filteredNodes.filter((n) => !topicHasRealNotes(n.topic)),
                          },
                        ] as const
                      ).map((grp) => {
                        if (grp.items.length === 0) return null;
                        return (
                          <div
                            key={grp.key}
                            className="border-b border-[var(--line)] last:border-b-0"
                          >
                            <div className="flex items-center justify-between bg-[var(--bg)]/65 px-4 py-2 text-xs">
                              <div className="flex items-center gap-2">
                                <span className="font-semibold text-[var(--ink)]">
                                  {grp.title}
                                </span>
                                <span className="hidden text-[var(--mute)] sm:inline">
                                  · {grp.subtitle}
                                </span>
                              </div>
                              <span className="font-mono-num text-[var(--mute)] tabular-nums">
                                {grp.items.length}
                              </span>
                            </div>
                            <div className="divide-y divide-[var(--line)]/70">
                              {grp.items.map((node) =>
                                renderTopicRow(node, subj, topics, cardsByTopic, false, false)
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="divide-y divide-[var(--line)]/70">
                      {filteredNodes.map((node) =>
                        renderTopicRow(
                          node,
                          subj,
                          topics,
                          cardsByTopic,
                          canDragReorder,
                          !isSearchingOrFiltering
                        )
                      )}
                      {draggedTopicId && canDragReorder && (
                        <div
                          onDragOver={(e) => {
                            e.preventDefault();
                            setDropTarget({ targetId: 'root-end', position: 'root-end' });
                          }}
                          onDragLeave={() =>
                            setDropTarget((cur) => (cur?.targetId === 'root-end' ? null : cur))
                          }
                          onDrop={(e) => {
                            e.preventDefault();
                            const dragId = draggedTopicId;
                            setDraggedTopicId(null);
                            setDropTarget(null);
                            onUpdateWorkspace((prev) => ({
                              ...prev,
                              topics: moveTopicInList(
                                prev.topics,
                                subj.id,
                                dragId,
                                null,
                                'root-end'
                              ),
                              updatedAt: new Date().toISOString(),
                            }));
                          }}
                          className={`px-4 py-3 text-center text-xs font-semibold transition-colors ${
                            dropTarget?.targetId === 'root-end'
                              ? 'bg-[color-mix(in_srgb,var(--e3)_12%,var(--bg))] text-[var(--e3)]'
                              : 'text-[var(--mute)]'
                          }`}
                        >
                          Drop here to move to top level
                        </div>
                      )}
                    </div>
                  )}
                </section>

                {canDragReorder && topics.length > 1 && (
                  <p className="text-center text-[11px] text-[var(--mute)]">
                    Tip: Drag any row to reorder or drop it onto another topic to nest it. Checklist tasks stay out of Study Notes until you click &ldquo;Add note&rdquo;.
                  </p>
                )}
              </div>
            );
          })()
        ) : (
          /* ALL SUBJECTS OVERVIEW + QUICK-ADD LIBRARY + CUSTOM SUBJECT */
          <div className="mx-auto max-w-5xl space-y-6 px-4 py-6 sm:px-6">
            <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[var(--line)] pb-4">
              <div>
                <h1 className="font-display text-2xl font-extrabold tracking-tight text-[var(--ink)] sm:text-3xl">
                  {quickAddOpen
                    ? 'Quick-Add Subject Library'
                    : customOpen
                    ? 'Create Custom Subject'
                    : 'All Subjects'}
                </h1>
                <p className="mt-1 text-xs text-[var(--mute)]">
                  {workspace.subjects.length > 0 ? (
                    <span className="font-mono-num tabular-nums">
                      {workspace.subjects.length} subjects · {globalTotals.readinessPct}% ready ·{' '}
                      {globalTotals.totalNotes} study notes · {globalTotals.totalWeak} weak topics
                    </span>
                  ) : (
                    'Add a subject from the library or create your own to start organising revision.'
                  )}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {(quickAddOpen || customOpen) && workspace.subjects.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setQuickAddOpen(false);
                      setCustomOpen(false);
                    }}
                    className="sd-btn px-3 py-1.5 text-xs whitespace-nowrap"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Back to Overview</span>
                  </button>
                )}
                {!quickAddOpen && (
                  <button
                    type="button"
                    onClick={() => {
                      setCustomOpen(false);
                      setQuickAddOpen(true);
                    }}
                    className="sd-btn-pri px-3.5 py-1.5 text-xs whitespace-nowrap"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Quick-Add Library (22)</span>
                  </button>
                )}
                {!customOpen && (
                  <button
                    type="button"
                    onClick={() => {
                      setQuickAddOpen(false);
                      setCustomOpen(true);
                    }}
                    className="sd-btn px-3.5 py-1.5 text-xs whitespace-nowrap"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Custom Subject</span>
                  </button>
                )}
              </div>
            </div>

            {/* Custom Subject Form */}
            {customOpen && (
              <form onSubmit={handleCreateCustom} className="sd-card space-y-4 p-5">
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                  <label className="block text-xs font-semibold text-[var(--mute)]">
                    Subject Name *
                    <input
                      type="text"
                      required
                      autoFocus
                      value={customName}
                      onChange={(e) => setCustomName(e.target.value)}
                      placeholder="e.g. Drama, Mandarin"
                      className="sd-input mt-1 text-sm"
                    />
                  </label>

                  <label className="block text-xs font-semibold text-[var(--mute)]">
                    Exam Board / Level
                    <input
                      type="text"
                      value={customBoard}
                      onChange={(e) => setCustomBoard(e.target.value)}
                      placeholder="e.g. GCSE Edexcel"
                      className="sd-input mt-1 text-sm"
                    />
                  </label>

                  <label className="block text-xs font-semibold text-[var(--mute)]">
                    Next Exam Date
                    <input
                      type="date"
                      value={customExamDate}
                      onChange={(e) => setCustomExamDate(e.target.value)}
                      className="sd-input mt-1 text-sm"
                    />
                  </label>

                  <label className="block text-xs font-semibold text-[var(--mute)]">
                    Study Priority
                    <select
                      value={customWeight}
                      onChange={(e) => setCustomWeight(Number(e.target.value) as 1 | 2 | 3)}
                      className="sd-input mt-1 text-sm"
                    >
                      <option value={1}>Low priority</option>
                      <option value={2}>Standard</option>
                      <option value={3}>High priority</option>
                    </select>
                  </label>
                </div>

                <label className="block text-xs font-semibold text-[var(--mute)]">
                  Initial Syllabus Topics (comma or new-line separated · optional)
                  <textarea
                    rows={3}
                    value={customTopicsRaw}
                    onChange={(e) => setCustomTopicsRaw(e.target.value)}
                    placeholder="Topic 1, Topic 2, Topic 3"
                    className="sd-input mt-1 text-sm"
                  />
                </label>

                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <span className="text-xs font-semibold text-[var(--mute)]">Colour:</span>
                    {SUBJECT_COLOR_SWATCHES.map((col) => (
                      <button
                        key={col}
                        type="button"
                        aria-label={`Select color ${col}`}
                        onClick={() => setCustomColor(col)}
                        className={`h-6 w-6 cursor-pointer rounded-full border-2 transition-transform ${
                          customColor === col
                            ? 'scale-110 border-[var(--ink)]'
                            : 'border-transparent'
                        }`}
                        style={{ backgroundColor: col }}
                      />
                    ))}
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setCustomOpen(false)}
                      className="sd-btn px-3.5 py-2 text-xs"
                    >
                      Cancel
                    </button>
                    <button type="submit" className="sd-btn-pri px-4 py-2 text-xs">
                      Create Subject
                    </button>
                  </div>
                </div>
              </form>
            )}

            {/* Quick-Add Catalog Section */}
            {quickAddOpen && (
              <section className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap gap-1.5" role="group" aria-label="Categories">
                    {SUBJECT_CATEGORIES.map((cat) => (
                      <button
                        key={cat}
                        type="button"
                        onClick={() => setCategoryFilter(cat)}
                        className={`cursor-pointer rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                          categoryFilter === cat
                            ? 'border-[var(--ink)] bg-[var(--ink)] text-[var(--bg)]'
                            : 'border-[var(--line)] bg-[var(--card)] text-[var(--mute)] hover:text-[var(--ink)]'
                        }`}
                      >
                        {cat}
                      </button>
                    ))}
                  </div>

                  <div className="relative w-full sm:w-60">
                    <Search
                      className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--mute)]"
                      aria-hidden="true"
                    />
                    <input
                      type="text"
                      value={catalogSearch}
                      onChange={(e) => setCatalogSearch(e.target.value)}
                      placeholder="Search subjects or topics…"
                      className="sd-input py-1.5 pl-8 text-xs"
                    />
                  </div>
                </div>

                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {filteredCatalog.map((tpl) => {
                    const alreadyAdded = existingSubjectNames.has(tpl.name.toLowerCase());
                    return (
                      <div
                        key={tpl.key}
                        className="sd-card flex flex-col justify-between p-4"
                      >
                        <div>
                          <div className="flex items-center justify-between gap-2">
                            <span className="flex min-w-0 items-center gap-2 font-display text-sm font-bold text-[var(--ink)]">
                              <span
                                className="h-2.5 w-2.5 shrink-0 rounded-full"
                                style={{ backgroundColor: tpl.color }}
                              />
                              <span className="truncate">{tpl.name}</span>
                            </span>
                            <span className="font-mono-num shrink-0 text-[11px] text-[var(--mute)] tabular-nums">
                              {tpl.topics.length} topics
                            </span>
                          </div>
                          <div className="mt-1 text-[11px] text-[var(--mute)]">
                            {tpl.category} · {tpl.examBoard}
                          </div>
                          <p className="mt-2 text-xs leading-relaxed text-[var(--mute)]">
                            {tpl.description}
                          </p>
                        </div>

                        <div className="mt-3.5 flex flex-wrap items-center gap-2">
                          {alreadyAdded ? (
                            <button
                              type="button"
                              onClick={() => openTemplatePicker(tpl)}
                              className="sd-btn px-3 py-1.5 text-xs text-[var(--ok)] whitespace-nowrap"
                            >
                              <Check className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Added · Add Topics</span>
                            </button>
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={() => handleInstantAddCatalog(tpl)}
                                className="sd-btn-pri px-3 py-1.5 text-xs whitespace-nowrap"
                              >
                                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>Quick Add</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => openTemplatePicker(tpl)}
                                className="sd-btn px-3 py-1.5 text-xs whitespace-nowrap"
                              >
                                Pick Topics
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            {/* Active Subjects Grid (Overview) */}
            {!quickAddOpen && !customOpen && workspace.subjects.length > 0 && (
              <div className="grid gap-4 md:grid-cols-2">
                {workspace.subjects.map((subj) => {
                  const st = subjectStatsMap.get(subj.id)!;
                  const topicTotal = Math.max(1, st.total);
                  const countdown = formatExamCountdown(subj.examDate);

                  return (
                    <div
                      key={subj.id}
                      onClick={() => selectSubject(subj.id)}
                      className="sd-card flex cursor-pointer flex-col justify-between p-5 transition-colors hover:border-[var(--e3)]"
                    >
                      <div>
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span
                                className="h-3 w-3 shrink-0 rounded-full"
                                style={{ backgroundColor: subj.color }}
                              />
                              <h2 className="font-display truncate text-lg font-bold text-[var(--ink)]">
                                {subj.name}
                              </h2>
                            </div>
                            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[var(--mute)]">
                              <span>{subj.examBoard || 'Revision'}</span>
                              {subj.targetGrade && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span>Target {subj.targetGrade}</span>
                                </>
                              )}
                              {countdown && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span className="font-mono-num tabular-nums">
                                    Exam {countdown === 'Today' || countdown === 'Past' ? countdown.toLowerCase() : `in ${countdown}`}
                                  </span>
                                </>
                              )}
                            </div>
                          </div>

                          <span className="font-mono-num shrink-0 text-sm font-bold text-[var(--ink)] tabular-nums">
                            {st.readinessPct}%
                          </span>
                        </div>

                        <div className="font-mono-num mt-3 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-[var(--mute)] tabular-nums">
                          <span>
                            {st.confCounts[3]}/{st.total} mastered
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>{st.withNotes} notes</span>
                          <span aria-hidden="true">·</span>
                          <span>{st.cardsCount} cards</span>
                          {st.confCounts[1] > 0 && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-semibold text-[var(--bad)]">
                                {st.confCounts[1]} weak
                              </span>
                            </>
                          )}
                        </div>

                        {st.total > 0 && (
                          <div className="mt-2.5 flex h-1.5 w-full overflow-hidden rounded-full bg-[var(--line)]">
                            <div
                              style={{
                                width: `${(st.confCounts[3] / topicTotal) * 100}%`,
                                backgroundColor: 'var(--ok)',
                              }}
                            />
                            <div
                              style={{
                                width: `${(st.confCounts[2] / topicTotal) * 100}%`,
                                backgroundColor: 'var(--e2)',
                              }}
                            />
                            <div
                              style={{
                                width: `${(st.confCounts[1] / topicTotal) * 100}%`,
                                backgroundColor: 'var(--bad)',
                              }}
                            />
                          </div>
                        )}
                      </div>

                      <div
                        className="mt-4 flex flex-wrap items-center gap-2 border-t border-[var(--line)] pt-3"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          onClick={() => selectSubject(subj.id)}
                          className="sd-btn-pri px-3 py-1.5 text-xs whitespace-nowrap"
                        >
                          <ListChecks className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Organise Topics</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onOpenSubjectNotes(subj.id)}
                          className="sd-btn px-3 py-1.5 text-xs whitespace-nowrap"
                        >
                          <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Notes ({st.withNotes})</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onOpenSubjectCards(subj.id)}
                          className="sd-btn px-3 py-1.5 text-xs whitespace-nowrap"
                        >
                          <Layers className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Cards ({st.cardsCount})</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Topic Picker Modal for Catalog Templates */}
      {selectedTemplate && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
          role="dialog"
          aria-modal="true"
        >
          <form
            onSubmit={handleConfirmQuickAdd}
            className="sd-card flex max-h-[90dvh] w-full max-w-lg flex-col overflow-hidden"
          >
            <div className="flex items-center justify-between border-b border-[var(--line)] px-5 py-4">
              <div>
                <h2 className="font-display text-lg font-bold text-[var(--ink)]">
                  Configure {selectedTemplate.name}
                </h2>
                <p className="text-xs text-[var(--mute)]">
                  Choose syllabus topics and optional exam date.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedTemplate(null)}
                aria-label="Close modal"
                className="sd-btn h-8 w-8 p-0"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="text-xs font-semibold text-[var(--mute)]">
                  Exam Board
                  <input
                    type="text"
                    value={quickBoard}
                    onChange={(e) => setQuickBoard(e.target.value)}
                    className="sd-input mt-1 text-xs"
                  />
                </label>
                <label className="text-xs font-semibold text-[var(--mute)]">
                  Exam Date (Optional)
                  <input
                    type="date"
                    value={quickExamDate}
                    onChange={(e) => setQuickExamDate(e.target.value)}
                    className="sd-input mt-1 text-xs"
                  />
                </label>
              </div>

              <div>
                <div className="mb-2 flex items-center justify-between text-xs font-semibold text-[var(--mute)]">
                  <span className="font-mono-num tabular-nums">
                    Syllabus Topics ({selectedTopicNames.length})
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedTopicNames(
                        selectedTopicNames.length === selectedTemplate.topics.length
                          ? []
                          : selectedTemplate.topics.map((t) => t.name)
                      )
                    }
                    className="cursor-pointer text-[var(--e3)] hover:underline"
                  >
                    {selectedTopicNames.length === selectedTemplate.topics.length
                      ? 'Clear all'
                      : 'Select all'}
                  </button>
                </div>

                <div className="space-y-1.5">
                  {selectedTemplate.topics.map((tp) => {
                    const checked = selectedTopicNames.includes(tp.name);
                    return (
                      <label
                        key={tp.name}
                        className="flex cursor-pointer items-center gap-2.5 rounded-lg border border-[var(--line)] bg-[var(--bg)] px-3 py-2 text-xs text-[var(--ink)]"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setSelectedTopicNames((prev) =>
                              checked ? prev.filter((x) => x !== tp.name) : [...prev, tp.name]
                            )
                          }
                          className="accent-[var(--e3)]"
                        />
                        <span className="font-mono-num text-[var(--mute)] tabular-nums">
                          {tp.specCode || '·'}
                        </span>
                        <span className="font-semibold">{tp.name}</span>
                      </label>
                    );
                  })}
                </div>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-[var(--line)] px-5 py-3.5">
              <button
                type="button"
                onClick={() => setSelectedTemplate(null)}
                className="sd-btn px-3.5 py-2 text-xs"
              >
                Cancel
              </button>
              <button type="submit" className="sd-btn-pri px-4 py-2 text-xs whitespace-nowrap">
                Add {selectedTemplate.name}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
