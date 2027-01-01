import { DragEvent, FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Calendar,
  CalendarPlus,
  Check,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Edit3,
  FilePlus2,
  FolderInput,
  GripVertical,
  Layers,
  LayoutGrid,
  ListChecks,
  ListTree,
  Minus,
  MoreHorizontal,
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
  deleteTopicsPromotingChildren,
  getEffectiveNoteParentId,
  getTopicDescendantIds,
  makeId,
  moveTopicInList,
  moveTopicsToParent,
  snapshotSubjectNoteLayout,
  TopicDropPosition,
  TopicTreeNode,
} from '../lib/workspaceStore';
import {
  computeTopicRollups,
  getParentTopicIdSet,
  getTopicConfidenceLevel,
  parseBulkSpecLines,
  recomputeAncestorConfidence,
  TopicRollupStats,
} from '../lib/subjectSpecHelpers';
import {
  deleteMcqDeckApi,
  fetchMcqDecksApi,
  getStoredMcqBackendMode,
  notifyMcqDecksUpdated,
} from '../lib/mcqDeckApi';
import { SpecHierarchyPasteBox } from './SpecHierarchyPasteBox';
import { SubjectResourcesPanel } from './SubjectResourcesPanel';
import { SubjectTasksPanel } from './SubjectTasksPanel';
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
  onNavigate: (tab: WorkspaceTab, opts?: { plannerTab?: 'todo' | 'calendar' | 'timer' }) => void;
  sidebarOpen?: boolean;
}

type SubjectSectionTab = 'specification' | 'resources' | 'tasks';
type TopicConfFilter = 'all' | 'needs-work' | 0 | 1 | 2 | 3;
type TopicGroupMode = 'tree' | 'confidence';

const CONFIDENCE_META: Record<
  0 | 1 | 2 | 3,
  { label: string; short: string; color: string }
> = {
  0: { label: 'Not started', short: 'New', color: 'var(--line)' },
  1: { label: 'Weak', short: 'Weak', color: 'var(--bad)' },
  2: { label: 'OK', short: 'OK', color: 'var(--e2)' },
  3: { label: 'Done', short: 'Done', color: 'var(--ok)' },
};

const getTopicConfidence = getTopicConfidenceLevel;

function topicHasRealNotes(t: StudyTopic): boolean {
  if (t.taskOnly) return false;
  return !isNoteEmpty(t.notes) || (t.timelineEvents?.length ?? 0) > 0;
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
  onNavigate,
  sidebarOpen = true,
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
        setBulkImportSubjOpen(false);
      }
    }
  }, [selectedSubjectId, workspace.subjects]);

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

  // Multi-subject hierarchy paste import
  const [bulkImportSubjOpen, setBulkImportSubjOpen] = useState(false);
  const [bulkImportSubjText, setBulkImportSubjText] = useState('');
  const [bulkImportSubjBoard, setBulkImportSubjBoard] = useState('');

  // Inline subject edit
  const [editingSubjId, setEditingSubjId] = useState<string | null>(null);
  const [editForm, setEditForm] = useState<Partial<StudySubject>>({});
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Active subject section (Specification vs Tasks) & filters
  const [activeSection, setActiveSection] = useState<SubjectSectionTab>('specification');
  const [topicFilterConf, setTopicFilterConf] = useState<TopicConfFilter>('all');
  const [groupMode, setGroupMode] = useState<TopicGroupMode>('tree');
  const [topicSearch, setTopicSearch] = useState('');

  // Add spec point state
  const [newSubtopicName, setNewSubtopicName] = useState('');
  const [newSubtopicSpec, setNewSubtopicSpec] = useState('');
  const [bulkTopicsOpen, setBulkTopicsOpen] = useState(false);
  const [bulkTopicsText, setBulkTopicsText] = useState('');
  const [bulkPasteParentId, setBulkPasteParentId] = useState('');
  const addInputRef = useRef<HTMLInputElement | null>(null);

  // Inline sub-point add directly under any row
  const [inlineAddParentId, setInlineAddParentId] = useState<string | null>(null);
  const [inlineAddName, setInlineAddName] = useState('');
  const [inlineAddSpec, setInlineAddSpec] = useState('');

  // Brief highlight when jumping to a spec point from "Focus next"
  const [highlightedTopicId, setHighlightedTopicId] = useState<string | null>(null);
  const highlightTimerRef = useRef<number | null>(null);

  // Row interaction state
  const [editingTopicId, setEditingTopicId] = useState<string | null>(null);
  const [editingTopicName, setEditingTopicName] = useState('');
  const [editingTopicSpec, setEditingTopicSpec] = useState('');
  const [collapsedParentIds, setCollapsedParentIds] = useState<Set<string>>(() => new Set());
  const [openMenuTopicId, setOpenMenuTopicId] = useState<string | null>(null);
  const [movingTopicId, setMovingTopicId] = useState<string | null>(null);
  const menuContainerRef = useRef<HTMLDivElement | null>(null);

  // Mass-action selection mode (Specification tab)
  const [selectTopicsMode, setSelectTopicsMode] = useState(false);
  const [selectedTopicIds, setSelectedTopicIds] = useState<Set<string>>(() => new Set());
  const [confirmBulkDeleteTopics, setConfirmBulkDeleteTopics] = useState(false);
  const [bulkActionMenu, setBulkActionMenu] = useState<null | 'move' | 'status'>(null);
  const [bulkMoveTarget, setBulkMoveTarget] = useState<string>('');
  const [bulkNewFolderName, setBulkNewFolderName] = useState('');
  const lastSelectedTopicIdRef = useRef<string | null>(null);

  const exitSelectTopicsMode = () => {
    setSelectTopicsMode(false);
    setSelectedTopicIds(new Set());
    setConfirmBulkDeleteTopics(false);
    setBulkActionMenu(null);
    setBulkMoveTarget('');
    setBulkNewFolderName('');
    lastSelectedTopicIdRef.current = null;
  };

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
      if (highlightTimerRef.current) window.clearTimeout(highlightTimerRef.current);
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

  // Close open bulk popover or exit mass-action selection mode on Escape
  useEffect(() => {
    if (!selectTopicsMode || openMenuTopicId || editingTopicId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (bulkActionMenu || confirmBulkDeleteTopics) {
        setBulkActionMenu(null);
        setConfirmBulkDeleteTopics(false);
        return;
      }
      exitSelectTopicsMode();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectTopicsMode, openMenuTopicId, editingTopicId, bulkActionMenu, confirmBulkDeleteTopics]);

  const selectSubject = (subjId: string | null) => {
    setActiveSubjId(subjId);
    if (subjId && onSelectSubjectId) {
      onSelectSubjectId(subjId);
    }
    setActiveSection('specification');
    setTopicFilterConf('all');
    setTopicSearch('');
    setInlineAddParentId(null);
    setInlineAddName('');
    setInlineAddSpec('');
    setHighlightedTopicId(null);
    setBulkTopicsOpen(false);
    setBulkPasteParentId('');
    setOpenMenuTopicId(null);
    setMovingTopicId(null);
    setEditingTopicId(null);
    setEditingSubjId(null);
    setConfirmDeleteId(null);
    exitSelectTopicsMode();
    if (subjId) {
      setQuickAddOpen(false);
      setCustomOpen(false);
      setBulkImportSubjOpen(false);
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
        leafTotal: number;
        withNotes: number;
        openTasks: number;
        confCounts: [number, number, number, number];
        readinessPct: number;
        cardsCount: number;
      }
    >();
    const openTasksBySubj = new Map<string, number>();
    for (const td of workspace.todos) {
      if (!td.done && td.subjectId) {
        openTasksBySubj.set(td.subjectId, (openTasksBySubj.get(td.subjectId) || 0) + 1);
      }
    }
    const cardsBySubj = new Map<string, number>();
    for (const c of workspace.flashcards) {
      cardsBySubj.set(c.subjectId, (cardsBySubj.get(c.subjectId) || 0) + 1);
    }

    for (const s of workspace.subjects) {
      const allSubjTopics = workspace.topics.filter((t) => t.subjectId === s.id);
      const sTopics = allSubjTopics.filter((t) => !t.noteOnly);
      const parentSet = getParentTopicIdSet(sTopics);
      const leaves = sTopics.filter((t) => !parentSet.has(t.id));
      const confCounts: [number, number, number, number] = [0, 0, 0, 0];
      let sum = 0;
      let withNotes = 0;
      for (const t of allSubjTopics) {
        if (topicHasRealNotes(t)) withNotes += 1;
      }
      for (const t of leaves) {
        const c = getTopicConfidence(t);
        confCounts[c] += 1;
        sum += c;
      }
      const readinessPct = leaves.length > 0 ? Math.round((sum / (leaves.length * 3)) * 100) : 0;
      map.set(s.id, {
        total: sTopics.length,
        leafTotal: leaves.length,
        withNotes,
        openTasks: openTasksBySubj.get(s.id) || 0,
        confCounts,
        readinessPct,
        cardsCount: cardsBySubj.get(s.id) || 0,
      });
    }
    return map;
  }, [workspace.subjects, workspace.topics, workspace.flashcards, workspace.todos]);

  const globalTotals = useMemo(() => {
    let totalLeaves = 0;
    let totalWeak = 0;
    let totalDone = 0;
    let totalOpenTasks = 0;
    let confSum = 0;
    subjectStatsMap.forEach((st) => {
      totalLeaves += st.leafTotal;
      totalWeak += st.confCounts[1];
      totalDone += st.confCounts[3];
      totalOpenTasks += st.openTasks;
      confSum += st.confCounts[1] * 1 + st.confCounts[2] * 2 + st.confCounts[3] * 3;
    });
    return {
      totalLeaves,
      totalWeak,
      totalDone,
      totalOpenTasks,
      readinessPct: totalLeaves > 0 ? Math.round((confSum / (totalLeaves * 3)) * 100) : 0,
    };
  }, [subjectStatsMap]);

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
        prev.topics
          .filter((t) => t.subjectId === subjId && !t.noteOnly)
          .map((t) => t.name.toLowerCase())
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

    const parsedTopics = parseBulkSpecLines(customTopicsRaw, { splitSingleLineCommas: true });

    const newSubjId = makeId('subj');
    const nowIso = new Date().toISOString();
    onUpdateWorkspace((prev) => {
      const subj: StudySubject = {
        id: newSubjId,
        name: cleanName,
        examBoard: customBoard.trim() || 'Custom',
        color: customColor,
        examDate: customExamDate,
        weight: customWeight,
        hasTimeline: isHistoryName(cleanName),
        createdAt: nowIso,
      };
      const existingIdByKey = new Map<string, string>();
      const createdIdByIndex = new Map<number, string>();
      const topics: StudyTopic[] = [];
      parsedTopics.forEach((entry, idx) => {
        const key = `${(entry.specCode || '').toLowerCase()}::${entry.name.toLowerCase()}`;
        const existingId = existingIdByKey.get(key);
        if (existingId) {
          createdIdByIndex.set(idx, existingId);
          return;
        }
        const id = makeId('top');
        existingIdByKey.set(key, id);
        const parentTopicId =
          entry.parentIndex !== null ? createdIdByIndex.get(entry.parentIndex) : undefined;
        createdIdByIndex.set(idx, id);
        topics.push({
          id,
          subjectId: newSubjId,
          ...(parentTopicId ? { parentTopicId } : {}),
          name: entry.name,
          ...(entry.specCode ? { specCode: entry.specCode } : {}),
          taskOnly: true,
          completed: false,
          confidence: 0,
          notes: createEmptyStructuredNote(entry.summary),
          createdAt: nowIso,
        });
      });
      return {
        ...prev,
        subjects: [...prev.subjects, subj],
        topics: [...prev.topics, ...topics],
        updatedAt: nowIso,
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

  const [deletingSubjBusy, setDeletingSubjBusy] = useState(false);

  const handleDeleteSubject = async (subjId: string) => {
    const targetSubj = workspace.subjects.find((s) => s.id === subjId);
    const subjNameLower = (targetSubj?.name || '').trim().toLowerCase();
    const remaining = workspace.subjects.filter((s) => s.id !== subjId);

    setDeletingSubjBusy(true);
    try {
      if (subjNameLower) {
        const mode = getStoredMcqBackendMode();
        const { decks, mode: resolvedMode } = await fetchMcqDecksApi(mode).catch(() => ({
          decks: [],
          mode,
        }));
        const linkedDecks = decks.filter(
          (d) => (d.subject || '').trim().toLowerCase() === subjNameLower
        );
        if (linkedDecks.length > 0) {
          await Promise.all(
            linkedDecks.map((d) =>
              deleteMcqDeckApi(resolvedMode, d.id, { suppressEvent: true }).catch(() => resolvedMode)
            )
          );
          notifyMcqDecksUpdated();
        }
      }
    } finally {
      setDeletingSubjBusy(false);
    }

    onUpdateWorkspace((prev) => ({
      ...prev,
      subjects: prev.subjects.filter((s) => s.id !== subjId),
      topics: prev.topics.filter((t) => t.subjectId !== subjId),
      flashcards: prev.flashcards.filter((c) => c.subjectId !== subjId),
      deckGroups: (prev.deckGroups || []).filter((g) => g.subjectId !== subjId),
      mcqSubjects: subjNameLower
        ? (prev.mcqSubjects || []).filter((n) => n.trim().toLowerCase() !== subjNameLower)
        : prev.mcqSubjects,
      mcqFolders: subjNameLower
        ? (prev.mcqFolders || []).filter(
            (f) => (f.subject || '').trim().toLowerCase() !== subjNameLower
          )
        : prev.mcqFolders,
      sharedFlashcardRefs: (prev.sharedFlashcardRefs || []).filter((r) => r.subjectId !== subjId),
      paperScores: (prev.paperScores || []).filter((p) => p.subjectId !== subjId),
      todos: prev.todos
        .filter((td) => !(td.subjectOnly && td.subjectId === subjId))
        .map((td) =>
          td.subjectId === subjId ? { ...td, subjectId: undefined, topicId: undefined } : td
        ),
      calendarBlocks: prev.calendarBlocks.filter((b) => b.subjectId !== subjId),
      updatedAt: new Date().toISOString(),
    }));
    setConfirmDeleteId(null);
    setEditingSubjId(null);
    if (activeSubjId === subjId) {
      selectSubject(remaining[0]?.id || null);
    }
    showToast(targetSubj ? `Deleted "${targetSubj.name}"` : 'Subject deleted');
  };

  // Handlers: Specification points
  const handleSetTopicConfidence = (topicId: string, confidence: 0 | 1 | 2 | 3) => {
    onUpdateWorkspace((prev) => {
      const targetTopic = prev.topics.find((t) => t.id === topicId);
      if (!targetTopic) return prev;
      const subjTopics = prev.topics.filter((t) => t.subjectId === targetTopic.subjectId && !t.noteOnly);
      const descendantIds = getTopicDescendantIds(subjTopics, topicId);
      const updated = prev.topics.map((t) =>
        t.id === topicId || descendantIds.has(t.id)
          ? {
              ...t,
              confidence,
              completed: confidence === 3,
            }
          : t
      );
      return {
        ...prev,
        topics: recomputeAncestorConfidence(updated, targetTopic.subjectId, topicId),
        updatedAt: new Date().toISOString(),
      };
    });
  };

  const handleAddTopic = (e: FormEvent, subjId: string) => {
    e.preventDefault();
    const clean = newSubtopicName.trim();
    if (!clean) return;
    const created: StudyTopic = {
      id: makeId('top'),
      subjectId: subjId,
      name: clean,
      specCode: newSubtopicSpec.trim() || undefined,
      taskOnly: true,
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
    setNewSubtopicName('');
    setNewSubtopicSpec('');
  };

  const handleOpenInlineAddChild = (parentId: string) => {
    setGroupMode('tree');
    setCollapsedParentIds((prev) => {
      if (!prev.has(parentId)) return prev;
      const next = new Set(prev);
      next.delete(parentId);
      return next;
    });
    setInlineAddParentId(parentId);
    setInlineAddName('');
    setInlineAddSpec('');
    setOpenMenuTopicId(null);
  };

  const handleInlineAddChild = (e: FormEvent, subjId: string, parentId: string) => {
    e.preventDefault();
    const clean = inlineAddName.trim();
    if (!clean) return;
    const created: StudyTopic = {
      id: makeId('top'),
      subjectId: subjId,
      parentTopicId: parentId,
      name: clean,
      specCode: inlineAddSpec.trim() || undefined,
      taskOnly: true,
      completed: false,
      confidence: 0,
      notes: createEmptyStructuredNote(),
      createdAt: new Date().toISOString(),
    };
    onUpdateWorkspace((prev) => {
      const nextTopics = [...prev.topics, created];
      return {
        ...prev,
        topics: recomputeAncestorConfidence(nextTopics, subjId, created.id),
        updatedAt: new Date().toISOString(),
      };
    });
    setInlineAddName('');
    setInlineAddSpec('');
  };

  const handleAddNoteForTopic = (subjId: string, topic: StudyTopic) => {
    // Preserve access if this is an older legacy shared topic that already has notes attached
    if (!topic.taskOnly && topicHasRealNotes(topic)) {
      onOpenSubjectNotes(subjId, topic.id);
      return;
    }
    // Reuse an existing empty standalone note with the same title so accidental double-clicks do not create duplicates
    const lower = topic.name.trim().toLowerCase();
    const existingBlank = workspace.topics.find(
      (t) =>
        t.subjectId === subjId &&
        t.noteOnly &&
        t.name.trim().toLowerCase() === lower &&
        isNoteEmpty(t.notes) &&
        (t.timelineEvents?.length ?? 0) === 0
    );
    if (existingBlank) {
      onOpenSubjectNotes(subjId, existingBlank.id);
      return;
    }
    const newNoteId = makeId('top');
    const nowIso = new Date().toISOString();
    onUpdateWorkspace((prev) => ({
      ...prev,
      topics: [
        ...prev.topics,
        {
          id: newNoteId,
          subjectId: subjId,
          name: topic.name,
          noteOnly: true,
          completed: false,
          notes: createEmptyStructuredNote(),
          createdAt: nowIso,
        },
      ],
      updatedAt: nowIso,
    }));
    onOpenSubjectNotes(subjId, newNoteId);
  };

  const handleAddTopicToTasks = (
    subj: StudySubject,
    topic: StudyTopic,
    pushToPlanner: boolean
  ) => {
    const today = getTodayIso();
    const title = `Revise ${topic.name}`;
    const alreadyExists = workspace.todos.some(
      (td) =>
        !td.done &&
        td.subjectId === subj.id &&
        td.title.toLowerCase() === title.toLowerCase() &&
        Boolean(td.subjectOnly) === !pushToPlanner
    );
    if (alreadyExists) {
      showToast(
        pushToPlanner
          ? `"${topic.name}" is already in your Planner`
          : `"${topic.name}" is already in subject tasks`
      );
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
          topicId: topic.id,
          ...(pushToPlanner ? {} : { subjectOnly: true }),
          dueDate: pushToPlanner ? today : '',
          priority: conf === 1 ? 3 : 2,
          done: false,
          category: 'exam',
          ...(pushToPlanner ? { addedToday: today } : {}),
          estMins: 25,
          createdAt: new Date().toISOString(),
        },
        ...prev.todos,
      ],
      updatedAt: new Date().toISOString(),
    }));
    showToast(
      pushToPlanner
        ? `Added "${topic.name}" to Planner (today)`
        : `Added "${topic.name}" to ${subj.name} tasks`
    );
  };

  const handleBulkAddSubtopics = (e: FormEvent, subjId: string) => {
    e.preventDefault();
    const parsed = parseBulkSpecLines(bulkTopicsText);
    if (!parsed.length) return;

    const chosenParentId = bulkPasteParentId || undefined;
    const preExistingKeys = new Set(
      workspace.topics
        .filter((t) => t.subjectId === subjId && !t.noteOnly)
        .map((t) => `${(t.specCode || '').toLowerCase()}::${t.name.toLowerCase()}`)
    );
    let expectedAdded = 0;
    parsed.forEach((entry) => {
      const key = `${(entry.specCode || '').toLowerCase()}::${entry.name.toLowerCase()}`;
      if (!preExistingKeys.has(key)) {
        preExistingKeys.add(key);
        expectedAdded += 1;
      }
    });

    onUpdateWorkspace((prev) => {
      const existingIdByKey = new Map<string, string>();
      const preExistingIds = new Set<string>();
      prev.topics
        .filter((t) => t.subjectId === subjId && !t.noteOnly)
        .forEach((t) => {
          existingIdByKey.set(`${(t.specCode || '').toLowerCase()}::${t.name.toLowerCase()}`, t.id);
          preExistingIds.add(t.id);
        });
      const rootParentId =
        chosenParentId && preExistingIds.has(chosenParentId) ? chosenParentId : undefined;
      const added: StudyTopic[] = [];
      const createdIdByIndex = new Map<number, string>();
      const nowIso = new Date().toISOString();

      parsed.forEach((entry, idx) => {
        const key = `${(entry.specCode || '').toLowerCase()}::${entry.name.toLowerCase()}`;
        const existingId = existingIdByKey.get(key);
        if (existingId) {
          createdIdByIndex.set(idx, existingId);
          return;
        }
        const id = makeId('top');
        existingIdByKey.set(key, id);
        const parentTopicId =
          entry.parentIndex !== null ? createdIdByIndex.get(entry.parentIndex) : rootParentId;
        createdIdByIndex.set(idx, id);
        added.push({
          id,
          subjectId: subjId,
          ...(parentTopicId ? { parentTopicId } : {}),
          name: entry.name,
          ...(entry.specCode ? { specCode: entry.specCode } : {}),
          taskOnly: true,
          completed: false,
          confidence: 0,
          notes: createEmptyStructuredNote(entry.summary),
          createdAt: nowIso,
        });
      });

      if (!added.length) return prev;
      let nextTopics = [...prev.topics, ...added];
      const touchedParents = new Set<string>();
      for (const item of added) {
        if (item.parentTopicId && preExistingIds.has(item.parentTopicId) && !touchedParents.has(item.parentTopicId)) {
          touchedParents.add(item.parentTopicId);
          nextTopics = recomputeAncestorConfidence(nextTopics, subjId, item.id);
        }
      }
      return {
        ...prev,
        topics: nextTopics,
        updatedAt: nowIso,
      };
    });

    if (chosenParentId) {
      setCollapsedParentIds((prev) => {
        if (!prev.has(chosenParentId)) return prev;
        const next = new Set(prev);
        next.delete(chosenParentId);
        return next;
      });
    }
    setBulkTopicsText('');
    setBulkPasteParentId('');
    setBulkTopicsOpen(false);
    if (expectedAdded > 0) {
      showToast(`Added ${expectedAdded} spec point${expectedAdded === 1 ? '' : 's'}`);
    } else {
      showToast('All pasted spec points already exist');
    }
  };

  const handleBulkImportSubjects = (e: FormEvent) => {
    e.preventDefault();
    const parsed = parseBulkSpecLines(bulkImportSubjText);
    if (!parsed.length) return;

    const boardLabel = bulkImportSubjBoard.trim() || 'Custom';
    const nowIso = new Date().toISOString();

    // Pre-assign stable subject IDs & compute expected counts outside the state updater
    const preSubjIdByLower = new Map<string, string>();
    workspace.subjects.forEach((s) => preSubjIdByLower.set(s.name.trim().toLowerCase(), s.id));
    const preTopicKeysBySubj = new Map<string, Set<string>>();
    workspace.topics.forEach((t) => {
      if (t.noteOnly) return;
      let set = preTopicKeysBySubj.get(t.subjectId);
      if (!set) {
        set = new Set<string>();
        preTopicKeysBySubj.set(t.subjectId, set);
      }
      set.add(`${(t.specCode || '').toLowerCase()}::${t.name.toLowerCase()}`);
    });

    const plannedNewSubjIds = new Map<string, string>();
    const preSubjIdByIdx = new Map<number, string>();
    const touchedSubjIds = new Set<string>();
    let expectedNewSubjs = 0;
    let expectedNewTopics = 0;
    let firstSubjId: string | null = null;

    parsed.forEach((entry, idx) => {
      if (entry.parentIndex === null) {
        const clean = entry.name.trim();
        if (!clean) return;
        const lower = clean.toLowerCase();
        let subjId = preSubjIdByLower.get(lower);
        if (!subjId) {
          subjId = makeId('subj');
          preSubjIdByLower.set(lower, subjId);
          plannedNewSubjIds.set(lower, subjId);
          expectedNewSubjs += 1;
        }
        preSubjIdByIdx.set(idx, subjId);
        touchedSubjIds.add(subjId);
        if (!firstSubjId) firstSubjId = subjId;
      } else {
        const subjId = preSubjIdByIdx.get(entry.parentIndex);
        if (!subjId) return;
        preSubjIdByIdx.set(idx, subjId);
        let keys = preTopicKeysBySubj.get(subjId);
        if (!keys) {
          keys = new Set<string>();
          preTopicKeysBySubj.set(subjId, keys);
        }
        const key = `${(entry.specCode || '').toLowerCase()}::${entry.name.toLowerCase()}`;
        if (!keys.has(key)) {
          keys.add(key);
          expectedNewTopics += 1;
        }
      }
    });

    if (touchedSubjIds.size === 0) return;

    onUpdateWorkspace((prev) => {
      const subjIdByLower = new Map<string, string>();
      prev.subjects.forEach((s) => subjIdByLower.set(s.name.trim().toLowerCase(), s.id));

      const existingTopicIdBySubj = new Map<string, Map<string, string>>();
      const preExistingTopicIdsBySubj = new Map<string, Set<string>>();
      prev.topics.forEach((t) => {
        if (t.noteOnly) return;
        let map = existingTopicIdBySubj.get(t.subjectId);
        if (!map) {
          map = new Map<string, string>();
          existingTopicIdBySubj.set(t.subjectId, map);
        }
        map.set(`${(t.specCode || '').toLowerCase()}::${t.name.toLowerCase()}`, t.id);

        let idSet = preExistingTopicIdsBySubj.get(t.subjectId);
        if (!idSet) {
          idSet = new Set<string>();
          preExistingTopicIdsBySubj.set(t.subjectId, idSet);
        }
        idSet.add(t.id);
      });

      const addedSubjects: StudySubject[] = [];
      const addedTopics: StudyTopic[] = [];
      const subjectIdByIndex = new Map<number, string>();
      const topicIdByIndex = new Map<number, string>();

      parsed.forEach((entry, idx) => {
        if (entry.parentIndex === null) {
          const clean = entry.name.trim();
          if (!clean) return;
          const lower = clean.toLowerCase();
          let subjId = subjIdByLower.get(lower);
          if (!subjId) {
            subjId = plannedNewSubjIds.get(lower) || makeId('subj');
            subjIdByLower.set(lower, subjId);
            const colorIdx = (prev.subjects.length + addedSubjects.length) % SUBJECT_COLOR_SWATCHES.length;
            addedSubjects.push({
              id: subjId,
              name: clean,
              examBoard: boardLabel,
              color: SUBJECT_COLOR_SWATCHES[colorIdx],
              examDate: '',
              weight: 2,
              hasTimeline: isHistoryName(clean),
              createdAt: nowIso,
            });
          }
          subjectIdByIndex.set(idx, subjId);
          return;
        }

        const subjId = subjectIdByIndex.get(entry.parentIndex);
        if (!subjId) return;
        subjectIdByIndex.set(idx, subjId);

        let keyMap = existingTopicIdBySubj.get(subjId);
        if (!keyMap) {
          keyMap = new Map<string, string>();
          existingTopicIdBySubj.set(subjId, keyMap);
        }
        const key = `${(entry.specCode || '').toLowerCase()}::${entry.name.toLowerCase()}`;
        const existingId = keyMap.get(key);
        if (existingId) {
          topicIdByIndex.set(idx, existingId);
          return;
        }

        const id = makeId('top');
        keyMap.set(key, id);
        const parentTopicId = topicIdByIndex.get(entry.parentIndex);
        topicIdByIndex.set(idx, id);
        addedTopics.push({
          id,
          subjectId: subjId,
          ...(parentTopicId ? { parentTopicId } : {}),
          name: entry.name,
          ...(entry.specCode ? { specCode: entry.specCode } : {}),
          taskOnly: true,
          completed: false,
          confidence: 0,
          notes: createEmptyStructuredNote(entry.summary),
          createdAt: nowIso,
        });
      });

      if (!addedSubjects.length && !addedTopics.length) return prev;
      let nextTopics = [...prev.topics, ...addedTopics];
      const touchedExistingParents = new Set<string>();
      for (const item of addedTopics) {
        const preIds = preExistingTopicIdsBySubj.get(item.subjectId);
        if (
          item.parentTopicId &&
          preIds?.has(item.parentTopicId) &&
          !touchedExistingParents.has(item.parentTopicId)
        ) {
          touchedExistingParents.add(item.parentTopicId);
          nextTopics = recomputeAncestorConfidence(nextTopics, item.subjectId, item.id);
        }
      }
      return {
        ...prev,
        subjects: [...prev.subjects, ...addedSubjects],
        topics: nextTopics,
        updatedAt: nowIso,
      };
    });

    setBulkImportSubjText('');
    setBulkImportSubjBoard('');
    setBulkImportSubjOpen(false);

    if (touchedSubjIds.size === 1 && firstSubjId) {
      selectSubject(firstSubjId);
    }

    if (expectedNewSubjs === 0 && expectedNewTopics === 0) {
      showToast('All pasted subjects and spec points already exist');
    } else if (expectedNewSubjs > 0) {
      showToast(
        `Imported ${expectedNewSubjs} subject${expectedNewSubjs === 1 ? '' : 's'} and ${expectedNewTopics} spec point${expectedNewTopics === 1 ? '' : 's'}`
      );
    } else {
      showToast(
        `Added ${expectedNewTopics} spec point${expectedNewTopics === 1 ? '' : 's'} to ${touchedSubjIds.size} existing subject${touchedSubjIds.size === 1 ? '' : 's'}`
      );
    }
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

  const moveSpecTopic = (
    allTopics: StudyTopic[],
    subjId: string,
    dragId: string,
    targetId: string | null,
    position: TopicDropPosition
  ): StudyTopic[] => {
    const pinned = snapshotSubjectNoteLayout(allTopics, subjId);
    const specTopics = pinned.filter((t) => !t.noteOnly);
    const noteOnlyTopics = pinned.filter((t) => t.noteOnly);
    return [...moveTopicInList(specTopics, subjId, dragId, targetId, position), ...noteOnlyTopics];
  };

  const handleChangeTopicParent = (subjId: string, topicId: string, newParentId: string) => {
    onUpdateWorkspace((prev) => {
      const oldParentId = prev.topics.find((t) => t.id === topicId && !t.noteOnly)?.parentTopicId;
      let nextTopics = !newParentId
        ? moveSpecTopic(prev.topics, subjId, topicId, null, 'root-end')
        : newParentId !== topicId
        ? moveSpecTopic(prev.topics, subjId, topicId, newParentId, 'inside')
        : prev.topics;
      if (newParentId && newParentId !== topicId) {
        nextTopics = recomputeAncestorConfidence(nextTopics, subjId, topicId);
      }
      if (oldParentId && oldParentId !== newParentId) {
        const oldSub = nextTopics.find((t) => t.parentTopicId === oldParentId && !t.noteOnly);
        if (oldSub) {
          nextTopics = recomputeAncestorConfidence(nextTopics, subjId, oldSub.id);
        }
      }
      return {
        ...prev,
        topics: nextTopics,
        updatedAt: new Date().toISOString(),
      };
    });
    if (newParentId && newParentId !== topicId) {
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

  const removeSpecTopicsFromWorkspace = (
    prev: WorkspaceData,
    subjId: string,
    rawIdsToDelete: Set<string>
  ): WorkspaceData => {
    const hasValidDelete = Array.from(rawIdsToDelete).some((id) =>
      prev.topics.some((t) => t.id === id && t.subjectId === subjId && !t.noteOnly)
    );
    if (!hasValidDelete) return prev;

    const pinned = snapshotSubjectNoteLayout(prev.topics, subjId);
    const specTopics = pinned.filter((t) => !t.noteOnly);
    const noteOnlyTopics = pinned.filter((t) => t.noteOnly);
    const specById = new Map(specTopics.map((t) => [t.id, t]));
    const validDeleteIds = new Set<string>();
    const detachedNotes: StudyTopic[] = [];
    const permanentlyDeletedIds = new Set<string>();

    for (const id of rawIdsToDelete) {
      const target = specById.get(id);
      if (!target || target.subjectId !== subjId) continue;
      validDeleteIds.add(id);
      // Keep legacy shared topics' existing study notes (or note-side parent folders) safe by detaching them as standalone notes
      const hasNoteChildren =
        !target.taskOnly &&
        pinned.some(
          (n) =>
            n.subjectId === subjId &&
            !n.taskOnly &&
            n.id !== target.id &&
            (n.noteOnly || topicHasRealNotes(n)) &&
            getEffectiveNoteParentId(n) === target.id
        );
      if (!target.taskOnly && (topicHasRealNotes(target) || hasNoteChildren)) {
        const effNoteParent = getEffectiveNoteParentId(target) || '';
        const { parentTopicId: _drop, ...rest } = target;
        detachedNotes.push({
          ...rest,
          noteOnly: true,
          noteParentTopicId: effNoteParent,
        });
      } else {
        permanentlyDeletedIds.add(id);
      }
    }

    // Collect nearest surviving ancestor of each deleted topic so parent rollups recompute cleanly
    const affectedSurvivingParents = new Set<string>();
    for (const id of validDeleteIds) {
      let cur = specById.get(id)?.parentTopicId;
      const seen = new Set<string>();
      while (cur && !seen.has(cur)) {
        seen.add(cur);
        if (!validDeleteIds.has(cur)) {
          if (specById.get(cur)?.subjectId === subjId) affectedSurvivingParents.add(cur);
          break;
        }
        cur = specById.get(cur)?.parentTopicId;
      }
    }

    let nextSpec = deleteTopicsPromotingChildren(specTopics, validDeleteIds);
    for (const pid of affectedSurvivingParents) {
      const sibling = nextSpec.find((t) => t.subjectId === subjId && t.parentTopicId === pid);
      if (sibling) {
        nextSpec = recomputeAncestorConfidence(nextSpec, subjId, sibling.id);
      }
    }

    return {
      ...prev,
      topics: [...nextSpec, ...noteOnlyTopics, ...detachedNotes],
      flashcards: prev.flashcards.map((c) =>
        c.topicId && permanentlyDeletedIds.has(c.topicId) ? { ...c, topicId: undefined } : c
      ),
      todos: prev.todos.map((td) =>
        td.topicId && validDeleteIds.has(td.topicId) ? { ...td, topicId: undefined } : td
      ),
      calendarBlocks: prev.calendarBlocks.map((b) =>
        b.topicId && validDeleteIds.has(b.topicId) ? { ...b, topicId: undefined } : b
      ),
      updatedAt: new Date().toISOString(),
    };
  };

  const handleDeleteSubtopic = (topicId: string) => {
    const target = workspace.topics.find((t) => t.id === topicId && !t.noteOnly);
    if (!target) return;
    const keptNote = !target.taskOnly && topicHasRealNotes(target);
    onUpdateWorkspace((prev) => removeSpecTopicsFromWorkspace(prev, target.subjectId, new Set([topicId])));
    if (keptNote) {
      showToast(`Removed "${target.name}" (note kept in Study Notes)`);
    }
  };

  const handleBulkDeleteTopics = (subjId: string, idsToDelete: Set<string>) => {
    if (idsToDelete.size === 0) return;
    const targets = workspace.topics.filter(
      (t) => t.subjectId === subjId && !t.noteOnly && idsToDelete.has(t.id)
    );
    if (targets.length === 0) {
      exitSelectTopicsMode();
      return;
    }
    const keptNotesCount = targets.filter((t) => !t.taskOnly && topicHasRealNotes(t)).length;
    onUpdateWorkspace((prev) => removeSpecTopicsFromWorkspace(prev, subjId, idsToDelete));
    exitSelectTopicsMode();
    const base = `Deleted ${targets.length} topic${targets.length === 1 ? '' : 's'}`;
    showToast(
      keptNotesCount > 0
        ? `${base} (${keptNotesCount} note${keptNotesCount === 1 ? '' : 's'} kept in Study Notes)`
        : base
    );
  };

  const handleBulkMoveTopics = (
    subjId: string,
    idsToMove: Set<string>,
    rawTargetParentId: string,
    newFolderName?: string
  ) => {
    if (idsToMove.size === 0) return;
    const creatingNew = rawTargetParentId === '__new__';
    const cleanNewName = (newFolderName || '').trim();
    if (creatingNew && !cleanNewName) return;

    const newParentId = creatingNew ? makeId('top') : rawTargetParentId || null;
    const existingTarget = newParentId && !creatingNew
      ? workspace.topics.find((t) => t.id === newParentId && t.subjectId === subjId && !t.noteOnly)
      : null;

    let movedCount = 0;
    onUpdateWorkspace((prev) => {
      const pinned = snapshotSubjectNoteLayout(prev.topics, subjId);
      const specTopics = pinned.filter((t) => !t.noteOnly);
      const noteOnlyTopics = pinned.filter((t) => t.noteOnly);
      const specById = new Map(specTopics.map((t) => [t.id, t]));

      const validIds = new Set(
        Array.from(idsToMove).filter((id) => specById.get(id)?.subjectId === subjId)
      );
      if (validIds.size === 0) return prev;
      movedCount = validIds.size;

      const oldParents = new Set<string>();
      for (const id of validIds) {
        const pid = specById.get(id)?.parentTopicId;
        if (pid && !validIds.has(pid) && pid !== newParentId) {
          oldParents.add(pid);
        }
      }

      let workingSpec = specTopics;
      if (creatingNew && newParentId) {
        const createdParent: StudyTopic = {
          id: newParentId,
          subjectId: subjId,
          name: cleanNewName,
          taskOnly: true,
          completed: false,
          confidence: 0,
          notes: createEmptyStructuredNote(),
          createdAt: new Date().toISOString(),
        };
        workingSpec = [...workingSpec, createdParent];
      }

      let nextSpec = moveTopicsToParent(workingSpec, subjId, validIds, newParentId);

      if (newParentId) {
        const movedChild = nextSpec.find(
          (t) => t.subjectId === subjId && t.parentTopicId === newParentId
        );
        if (movedChild) {
          nextSpec = recomputeAncestorConfidence(nextSpec, subjId, movedChild.id);
        }
      }
      for (const oldPid of oldParents) {
        const remainingChild = nextSpec.find(
          (t) => t.subjectId === subjId && t.parentTopicId === oldPid
        );
        if (remainingChild) {
          nextSpec = recomputeAncestorConfidence(nextSpec, subjId, remainingChild.id);
        }
      }

      return {
        ...prev,
        topics: [...nextSpec, ...noteOnlyTopics],
        updatedAt: new Date().toISOString(),
      };
    });

    if (newParentId) {
      setCollapsedParentIds((prev) => {
        if (!prev.has(newParentId)) return prev;
        const next = new Set(prev);
        next.delete(newParentId);
        return next;
      });
    }
    exitSelectTopicsMode();
    const count = movedCount || idsToMove.size;
    const destLabel = creatingNew
      ? `"${cleanNewName}"`
      : existingTarget
      ? `"${existingTarget.name}"`
      : 'top level';
    showToast(`Moved ${count} topic${count === 1 ? '' : 's'} to ${destLabel}`);
  };

  const handleBulkSetConfidence = (
    subjId: string,
    idsToUpdate: Set<string>,
    confidence: 0 | 1 | 2 | 3
  ) => {
    if (idsToUpdate.size === 0) return;
    let updatedCount = 0;
    onUpdateWorkspace((prev) => {
      const targetIds = new Set(
        Array.from(idsToUpdate).filter((id) =>
          prev.topics.some((t) => t.id === id && t.subjectId === subjId && !t.noteOnly)
        )
      );
      if (targetIds.size === 0) return prev;
      updatedCount = targetIds.size;

      let nextTopics = prev.topics.map((t) =>
        targetIds.has(t.id)
          ? { ...t, confidence, completed: confidence === 3 }
          : t
      );
      const parents = new Set<string>();
      for (const t of nextTopics) {
        if (targetIds.has(t.id) && t.parentTopicId && !targetIds.has(t.parentTopicId)) {
          parents.add(t.parentTopicId);
        }
      }
      for (const pid of parents) {
        const child = nextTopics.find((t) => t.subjectId === subjId && t.parentTopicId === pid && !t.noteOnly);
        if (child) {
          nextTopics = recomputeAncestorConfidence(nextTopics, subjId, child.id);
        }
      }
      return {
        ...prev,
        topics: nextTopics,
        updatedAt: new Date().toISOString(),
      };
    });
    setBulkActionMenu(null);
    const label = confidence === 0 ? 'Not started' : CONFIDENCE_META[confidence].short;
    showToast(`Marked ${updatedCount || idsToUpdate.size} topic${(updatedCount || idsToUpdate.size) === 1 ? '' : 's'} as ${label}`);
  };

  const handleBulkAddToTasks = (subj: StudySubject, idsToAdd: Set<string>) => {
    if (idsToAdd.size === 0) return;
    const today = getTodayIso();
    const selectedTopics = workspace.topics.filter(
      (t) => t.subjectId === subj.id && !t.noteOnly && idsToAdd.has(t.id)
    );
    if (selectedTopics.length === 0) return;
    const toCreate = selectedTopics.filter((tp) => {
      const title = `Revise ${tp.name}`.toLowerCase();
      return !workspace.todos.some(
        (td) =>
          !td.done &&
          td.subjectId === subj.id &&
          (td.topicId === tp.id || td.title.trim().toLowerCase() === title)
      );
    });
    if (toCreate.length === 0) {
      showToast('Selected topics are already in tasks');
      return;
    }
    const nowIso = new Date().toISOString();
    onUpdateWorkspace((prev) => ({
      ...prev,
      todos: [
        ...toCreate.map((tp) => ({
          id: makeId('todo'),
          title: `Revise ${tp.name}`,
          subjectId: subj.id,
          topicId: tp.id,
          subjectOnly: true,
          dueDate: today,
          priority: 2 as const,
          done: false,
          createdAt: nowIso,
        })),
        ...prev.todos,
      ],
      updatedAt: nowIso,
    }));
    exitSelectTopicsMode();
    showToast(`Added ${toCreate.length} topic${toCreate.length === 1 ? '' : 's'} to ${subj.name} tasks`);
  };

  const toggleSelectTopic = (
    topicId: string,
    shiftKey: boolean,
    allSubjectTopics: StudyTopic[],
    visibleOrderIds: string[]
  ) => {
    setConfirmBulkDeleteTopics(false);
    setSelectedTopicIds((prev) => {
      const next = new Set(prev);
      const parentById = new Map(allSubjectTopics.map((t) => [t.id, t.parentTopicId]));

      if (shiftKey && lastSelectedTopicIdRef.current) {
        const a = visibleOrderIds.indexOf(lastSelectedTopicIdRef.current);
        const b = visibleOrderIds.indexOf(topicId);
        if (a !== -1 && b !== -1) {
          const shouldSelect = !prev.has(topicId);
          const [start, end] = a < b ? [a, b] : [b, a];
          for (let i = start; i <= end; i += 1) {
            const id = visibleOrderIds[i];
            if (shouldSelect) {
              next.add(id);
            } else {
              next.delete(id);
              let anc = parentById.get(id);
              const seen = new Set<string>();
              while (anc && !seen.has(anc)) {
                seen.add(anc);
                next.delete(anc);
                anc = parentById.get(anc);
              }
            }
          }
          lastSelectedTopicIdRef.current = topicId;
          return next;
        }
      }

      const descendants = getTopicDescendantIds(allSubjectTopics, topicId);
      const group = [topicId, ...descendants];
      const allChecked = group.every((id) => prev.has(id));
      if (allChecked) {
        for (const id of group) next.delete(id);
        let anc = parentById.get(topicId);
        const seen = new Set<string>();
        while (anc && !seen.has(anc)) {
          seen.add(anc);
          next.delete(anc);
          anc = parentById.get(anc);
        }
      } else {
        for (const id of group) next.add(id);
      }
      lastSelectedTopicIdRef.current = topicId;
      return next;
    });
  };

  const handleFocusTopic = (topicId: string, subjectTopics: StudyTopic[]) => {
    const byId = new Map(subjectTopics.map((t) => [t.id, t]));
    const ancestorsToOpen: string[] = [];
    let cur = byId.get(topicId)?.parentTopicId;
    const seen = new Set<string>();
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      ancestorsToOpen.push(cur);
      cur = byId.get(cur)?.parentTopicId;
    }
    if (ancestorsToOpen.length > 0) {
      setCollapsedParentIds((prev) => {
        const next = new Set(prev);
        ancestorsToOpen.forEach((id) => next.delete(id));
        return next;
      });
    }
    setActiveSection('specification');
    setGroupMode('tree');
    setTopicFilterConf('all');
    setTopicSearch('');
    setHighlightedTopicId(topicId);
    if (highlightTimerRef.current) window.clearTimeout(highlightTimerRef.current);
    highlightTimerRef.current = window.setTimeout(() => setHighlightedTopicId(null), 1800);
    window.setTimeout(() => {
      const el = document.querySelector(`[data-spec-topic-id="${CSS.escape(topicId)}"]`);
      if (el instanceof HTMLElement) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }, 60);
  };

  // Helper to render a single clean specification row (unit/parent or leaf spec point)
  const renderTopicRow = (
    node: TopicTreeNode,
    subj: StudySubject,
    allSubjectTopics: StudyTopic[],
    rollups: Map<string, TopicRollupStats>,
    subjectCardsCountByTopic: Map<string, number>,
    allowDrag: boolean,
    showIndent: boolean,
    visibleOrderIds: string[]
  ) => {
    const tp = node.topic;
    const conf = getTopicConfidence(tp);
    const cardsCount = subjectCardsCountByTopic.get(tp.id) || 0;
    const isParent = showIndent && node.childCount > 0;
    const isSelected = selectTopicsMode && selectedTopicIds.has(tp.id);
    const isIndeterminate =
      selectTopicsMode &&
      !isSelected &&
      isParent &&
      Array.from(getTopicDescendantIds(allSubjectTopics, tp.id)).some((id) =>
        selectedTopicIds.has(id)
      );
    const rollup = rollups.get(tp.id) || {
      leafTotal: 1,
      done: conf === 3 ? 1 : 0,
      ok: conf === 2 ? 1 : 0,
      weak: conf === 1 ? 1 : 0,
      unstarted: conf === 0 ? 1 : 0,
      pct: Math.round((conf / 3) * 100),
    };
    const isCollapsed = collapsedParentIds.has(tp.id);
    const isEditing = editingTopicId === tp.id;
    const isMenuOpen = openMenuTopicId === tp.id;
    const isMoving = movingTopicId === tp.id;
    const isInlineAdding = inlineAddParentId === tp.id;
    const isHighlighted = highlightedTopicId === tp.id;
    const isDragging = draggedTopicId === tp.id;
    const isDropHere = dropTarget?.targetId === tp.id;
    const dropPos = isDropHere ? dropTarget?.position : null;

    const canDropOn = (dragId: string) => {
      if (dragId === tp.id) return false;
      return !getTopicDescendantIds(allSubjectTopics, dragId).has(tp.id);
    };

    const visualDepth = showIndent ? Math.min(node.depth, 4) : 0;
    const indentStyle =
      visualDepth > 0 ? { paddingLeft: `${16 + visualDepth * 22}px` } : undefined;
    const childIndentStyle = { paddingLeft: `${16 + Math.min(visualDepth + 1, 5) * 22}px` };

    const parentOptions = isMoving
      ? (() => {
          const excluded = getTopicDescendantIds(allSubjectTopics, tp.id);
          excluded.add(tp.id);
          return buildTopicTreeList(allSubjectTopics).filter((n) => !excluded.has(n.topic.id));
        })()
      : [];

    const rowBgClass = isSelected
      ? 'bg-[color-mix(in_srgb,var(--e3)_8%,var(--card))] hover:bg-[color-mix(in_srgb,var(--e3)_11%,var(--card))]'
      : isHighlighted
      ? 'bg-[color-mix(in_srgb,var(--e3)_12%,var(--card))]'
      : dropPos === 'inside'
      ? 'bg-[color-mix(in_srgb,var(--e3)_10%,var(--card))] ring-1 ring-inset ring-[var(--e3)]'
      : isParent && node.depth === 0
      ? 'bg-[var(--bg)]/40 hover:bg-[var(--bg)]/65'
      : 'hover:bg-[var(--bg)]/45';

    const showMetaLine = (!showIndent && node.ancestors.length > 0) || cardsCount > 0;

    return (
      <div
        key={tp.id}
        data-spec-topic-id={tp.id}
        draggable={allowDrag && !selectTopicsMode && !isEditing && !isMoving && !isInlineAdding}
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
          onUpdateWorkspace((prev) => {
            const oldParentId = prev.topics.find((t) => t.id === dragId && !t.noteOnly)?.parentTopicId;
            let nextTopics = moveSpecTopic(prev.topics, subj.id, dragId, tp.id, pos);
            nextTopics = recomputeAncestorConfidence(nextTopics, subj.id, dragId);
            if (oldParentId) {
              const sib = nextTopics.find((t) => t.parentTopicId === oldParentId && !t.noteOnly);
              if (sib) nextTopics = recomputeAncestorConfidence(nextTopics, subj.id, sib.id);
            }
            return {
              ...prev,
              topics: nextTopics,
              updatedAt: new Date().toISOString(),
            };
          });
          if (pos === 'inside') {
            setCollapsedParentIds((prev) => {
              if (!prev.has(tp.id)) return prev;
              const next = new Set(prev);
              next.delete(tp.id);
              return next;
            });
          }
        }}
        className={`group relative transition-colors ${isDragging ? 'opacity-45' : ''} ${rowBgClass} ${
          dropPos === 'before'
            ? 'border-t-2 border-t-[var(--e3)]'
            : dropPos === 'after'
            ? 'border-b-2 border-b-[var(--e3)]'
            : ''
        }`}
      >
        {/* Subtle vertical hierarchy guide lines for nested levels */}
        {visualDepth > 0 &&
          Array.from({ length: visualDepth }).map((_, lvlIdx) => (
            <span
              key={lvlIdx}
              aria-hidden="true"
              className="pointer-events-none absolute top-0 bottom-0 w-px bg-[var(--line)]/70"
              style={{ left: `${24 + lvlIdx * 22}px` }}
            />
          ))}

        <div
          className={`flex flex-wrap items-center justify-between gap-x-3 gap-y-2 py-2.5 pr-3 sm:flex-nowrap sm:pr-4 ${
            visualDepth === 0 ? 'pl-3 sm:pl-4' : ''
          }`}
          style={indentStyle}
        >
          {/* Left: Drag, Collapse, Status Check, Spec Code & Title */}
          <div className="flex min-w-0 flex-1 items-start gap-2">
            {allowDrag && (
              <span
                title="Drag to reorder, or drop onto a row to nest"
                className="mt-0.5 hidden h-5 w-3 shrink-0 cursor-grab items-center justify-center text-[var(--mute)]/35 group-hover:text-[var(--mute)] active:cursor-grabbing sm:inline-flex"
                aria-hidden="true"
              >
                <GripVertical className="h-3.5 w-3.5" />
              </span>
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
                className="mt-0.5 flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded text-[var(--mute)] hover:text-[var(--ink)]"
              >
                {isCollapsed ? (
                  <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                )}
              </button>
            ) : null}

            {/* Selection checkbox (mass-delete mode) OR Quick Done/Reset Circle */}
            {selectTopicsMode ? (
              <button
                type="button"
                role="checkbox"
                aria-checked={isIndeterminate ? 'mixed' : isSelected}
                aria-label={isSelected ? `Deselect ${tp.name}` : `Select ${tp.name}`}
                onClick={(e) => toggleSelectTopic(tp.id, e.shiftKey, allSubjectTopics, visibleOrderIds)}
                className={`mt-0.5 flex h-4.5 w-4.5 shrink-0 cursor-pointer items-center justify-center rounded border transition-colors ${
                  isSelected || isIndeterminate
                    ? 'border-[var(--e3)] bg-[var(--e3)] text-white'
                    : 'border-[var(--line)] bg-[var(--card)] hover:border-[var(--e3)]'
                }`}
              >
                {isSelected ? (
                  <Check className="h-3 w-3" strokeWidth={3} aria-hidden="true" />
                ) : isIndeterminate ? (
                  <Minus className="h-3 w-3" strokeWidth={3} aria-hidden="true" />
                ) : null}
              </button>
            ) : (
              <button
                type="button"
                onClick={() =>
                  handleSetTopicConfidence(
                    tp.id,
                    isParent ? (rollup.done === rollup.leafTotal ? 0 : 3) : conf === 3 ? 0 : 3
                  )
                }
                title={
                  isParent
                    ? rollup.done === rollup.leafTotal
                      ? 'All done — click to reset section'
                      : 'Mark all points in section done'
                    : conf === 3
                    ? 'Done — click to reset'
                    : 'Mark done'
                }
                aria-label={`Toggle done for ${tp.name}`}
                className="mt-0.5 flex h-4.5 w-4.5 shrink-0 cursor-pointer items-center justify-center rounded-full border transition-colors"
                style={
                  isParent
                    ? {
                        borderColor:
                          rollup.done === rollup.leafTotal
                            ? 'var(--ok)'
                            : rollup.done + rollup.ok + rollup.weak > 0
                            ? 'var(--e2)'
                            : 'var(--line)',
                        backgroundColor:
                          rollup.done === rollup.leafTotal ? 'var(--ok)' : 'transparent',
                      }
                    : {
                        borderColor: conf === 0 ? 'var(--line)' : CONFIDENCE_META[conf].color,
                        backgroundColor: conf === 3 ? 'var(--ok)' : 'transparent',
                      }
                }
              >
                {(isParent ? rollup.done === rollup.leafTotal : conf === 3) ? (
                  <Check className="h-2.5 w-2.5 text-white" strokeWidth={3} aria-hidden="true" />
                ) : isParent && rollup.done + rollup.ok + rollup.weak > 0 ? (
                  <span className="h-1.5 w-1.5 rounded-full bg-[var(--e2)]" />
                ) : !isParent && conf > 0 ? (
                  <span
                    className="h-2 w-2 rounded-full"
                    style={{ backgroundColor: CONFIDENCE_META[conf].color }}
                  />
                ) : null}
              </button>
            )}

            {isEditing ? (
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                <input
                  type="text"
                  value={editingTopicSpec}
                  onChange={(e) => setEditingTopicSpec(e.target.value)}
                  placeholder="Code"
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
                  className="sd-input min-w-0 flex-1 py-1 text-sm"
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
                <div className="flex items-baseline gap-2">
                  {tp.specCode && (
                    <span className="font-mono-num shrink-0 text-xs font-semibold text-[var(--mute)] tabular-nums">
                      {tp.specCode}
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={(e) => {
                      if (selectTopicsMode) {
                        toggleSelectTopic(tp.id, e.shiftKey, allSubjectTopics, visibleOrderIds);
                      } else if (isParent) {
                        setCollapsedParentIds((prev) => {
                          const next = new Set(prev);
                          if (next.has(tp.id)) next.delete(tp.id);
                          else next.add(tp.id);
                          return next;
                        });
                      } else {
                        handleSetTopicConfidence(tp.id, conf === 3 ? 0 : 3);
                      }
                    }}
                    className={`min-w-0 cursor-pointer text-left leading-snug transition-colors ${
                      isParent
                        ? node.depth === 0
                          ? 'text-sm font-bold text-[var(--ink)]'
                          : 'text-[13.5px] font-semibold text-[var(--ink)]'
                        : conf === 3
                        ? 'text-[13.5px] font-medium text-[var(--mute)] line-through'
                        : 'text-[13.5px] font-medium text-[var(--ink)] hover:text-[var(--e3)]'
                    }`}
                  >
                    {tp.name}
                  </button>

                  {dropPos === 'inside' && (
                    <span className="shrink-0 text-[11px] font-semibold text-[var(--e3)]">
                      Nest inside
                    </span>
                  )}
                </div>

                {showMetaLine && (
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[var(--mute)]">
                    {!showIndent && node.ancestors.length > 0 && (
                      <span className="truncate max-w-[260px]">
                        {node.ancestors.map((a) => a.name).join(' › ')}
                      </span>
                    )}
                    {cardsCount > 0 && (
                      <>
                        {!showIndent && node.ancestors.length > 0 && (
                          <span aria-hidden="true">·</span>
                        )}
                        {onOpenTopicCards ? (
                          <button
                            type="button"
                            onClick={() => onOpenTopicCards(subj.id, tp.id)}
                            className="font-mono-num cursor-pointer tabular-nums hover:text-[var(--ink)] hover:underline"
                          >
                            {cardsCount} card{cardsCount === 1 ? '' : 's'}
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

          {/* Right: Rolled-up progress (parent) OR Weak/OK/Done toggle (leaf) + Overflow */}
          {!isEditing && (
            <div className="flex shrink-0 items-center gap-2 pl-6 sm:pl-0">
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

              {isParent ? (
                <div className="flex items-center gap-2.5">
                  {rollup.weak > 0 && (
                    <span className="font-mono-num hidden text-[11px] font-semibold text-[var(--bad)] tabular-nums sm:inline">
                      {rollup.weak} weak
                    </span>
                  )}
                  <span className="font-mono-num text-[11px] font-semibold text-[var(--mute)] tabular-nums whitespace-nowrap">
                    {rollup.done}/{rollup.leafTotal}
                  </span>
                  <div
                    className="flex h-1.5 w-16 overflow-hidden rounded-full bg-[var(--line)]"
                    title={`${rollup.done} done · ${rollup.ok} OK · ${rollup.weak} weak · ${rollup.unstarted} new`}
                  >
                    <div
                      style={{
                        width: `${(rollup.done / Math.max(1, rollup.leafTotal)) * 100}%`,
                        backgroundColor: 'var(--ok)',
                      }}
                    />
                    <div
                      style={{
                        width: `${(rollup.ok / Math.max(1, rollup.leafTotal)) * 100}%`,
                        backgroundColor: 'var(--e2)',
                      }}
                    />
                    <div
                      style={{
                        width: `${(rollup.weak / Math.max(1, rollup.leafTotal)) * 100}%`,
                        backgroundColor: 'var(--bad)',
                      }}
                    />
                  </div>
                  {!selectTopicsMode && (
                    <button
                      type="button"
                      onClick={() => handleOpenInlineAddChild(tp.id)}
                      title={`Add spec point under ${tp.name}`}
                      aria-label={`Add spec point under ${tp.name}`}
                      className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-[var(--mute)] opacity-75 transition-opacity hover:bg-[var(--card)] hover:text-[var(--ink)] hover:opacity-100 focus:opacity-100 sm:opacity-0 sm:group-hover:opacity-100"
                    >
                      <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  )}
                </div>
              ) : !selectTopicsMode ? (
                <div
                  className="flex items-center rounded-lg border border-[var(--line)] bg-[var(--bg)] p-0.5"
                  role="group"
                  aria-label={`Status for ${tp.name}`}
                >
                  {([1, 2, 3] as const).map((lvl) => {
                    const active = conf === lvl;
                    return (
                      <button
                        key={lvl}
                        type="button"
                        onClick={() => handleSetTopicConfidence(tp.id, active ? 0 : lvl)}
                        aria-pressed={active}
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
              ) : null}

              {/* Overflow menu (includes hidden Add note action) */}
              {!selectTopicsMode && (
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
                      onClick={() => handleOpenInlineAddChild(tp.id)}
                      className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-[var(--ink)] hover:bg-[var(--bg)]"
                    >
                      <Plus className="h-3.5 w-3.5 text-[var(--mute)]" aria-hidden="true" />
                      <span>Add sub-point</span>
                    </button>

                    {isParent && (
                      <>
                        <div className="my-1 h-px bg-[var(--line)]" />
                        <div className="flex items-center justify-between gap-1 px-2.5 py-1 text-[11px]">
                          <span className="font-medium text-[var(--mute)]">Set all:</span>
                          <div className="flex items-center gap-1">
                            {([1, 2, 3] as const).map((lvl) => (
                              <button
                                key={lvl}
                                type="button"
                                onClick={() => {
                                  handleSetTopicConfidence(tp.id, lvl);
                                  setOpenMenuTopicId(null);
                                }}
                                className="cursor-pointer rounded px-1.5 py-0.5 font-semibold hover:bg-[var(--bg)]"
                                style={{ color: CONFIDENCE_META[lvl].color }}
                              >
                                {CONFIDENCE_META[lvl].short}
                              </button>
                            ))}
                          </div>
                        </div>
                      </>
                    )}

                    <div className="my-1 h-px bg-[var(--line)]" />

                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        handleAddTopicToTasks(subj, tp, false);
                        setOpenMenuTopicId(null);
                      }}
                      className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-[var(--ink)] hover:bg-[var(--bg)]"
                    >
                      <CheckSquare className="h-3.5 w-3.5 text-[var(--mute)]" aria-hidden="true" />
                      <span>Add to tasks</span>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        handleAddTopicToTasks(subj, tp, true);
                        setOpenMenuTopicId(null);
                      }}
                      className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-[var(--ink)] hover:bg-[var(--bg)]"
                    >
                      <CalendarPlus className="h-3.5 w-3.5 text-[var(--mute)]" aria-hidden="true" />
                      <span>Add to Planner (today)</span>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setOpenMenuTopicId(null);
                        handleAddNoteForTopic(subj.id, tp);
                      }}
                      className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-[var(--ink)] hover:bg-[var(--bg)]"
                    >
                      <FilePlus2 className="h-3.5 w-3.5 text-[var(--mute)]" aria-hidden="true" />
                      <span>Add note</span>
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
                        <Timer className="h-3.5 w-3.5 text-[var(--mute)]" aria-hidden="true" />
                        <span>
                          {stopwatch?.topicId === tp.id
                            ? stopwatch.running
                              ? 'Pause timer'
                              : 'Resume timer'
                            : 'Start timer'}
                        </span>
                      </button>
                    )}

                    <div className="my-1 h-px bg-[var(--line)]" />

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
                      <span>Move under…</span>
                    </button>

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
                      <span>Rename / edit code</span>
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
                      <span>Delete</span>
                    </button>
                  </div>
                )}
              </div>
              )}
            </div>
          )}
        </div>

        {/* Inline Parent Mover Bar */}
        {isMoving && (
          <div
            className="flex flex-wrap items-center gap-2 border-t border-[var(--line)]/70 bg-[var(--bg)] py-2 pr-4 text-xs"
            style={childIndentStyle}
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
                  {opt.topic.specCode ? `${opt.topic.specCode} ` : ''}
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

        {/* Inline Add Sub-Point Bar */}
        {isInlineAdding && (
          <form
            onSubmit={(e) => handleInlineAddChild(e, subj.id, tp.id)}
            className="flex flex-wrap items-center gap-1.5 border-t border-[var(--line)]/70 bg-[var(--bg)]/70 py-2 pr-4"
            style={childIndentStyle}
          >
            <input
              type="text"
              value={inlineAddSpec}
              onChange={(e) => setInlineAddSpec(e.target.value)}
              placeholder="Code"
              aria-label="Sub-point code"
              className="sd-input w-20 py-1 text-xs"
            />
            <input
              type="text"
              autoFocus
              value={inlineAddName}
              onChange={(e) => setInlineAddName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  setInlineAddParentId(null);
                  setInlineAddName('');
                  setInlineAddSpec('');
                }
              }}
              placeholder={`Add sub-point under ${tp.name}…`}
              className="sd-input min-w-[160px] flex-1 py-1 text-xs"
            />
            <button
              type="submit"
              disabled={!inlineAddName.trim()}
              className="sd-btn-pri px-2.5 py-1 text-xs whitespace-nowrap disabled:opacity-45"
            >
              Add
            </button>
            <button
              type="button"
              onClick={() => {
                setInlineAddParentId(null);
                setInlineAddName('');
                setInlineAddSpec('');
              }}
              className="sd-btn px-2 py-1 text-xs whitespace-nowrap"
            >
              Done
            </button>
          </form>
        )}
      </div>
    );
  };

  // =========================================================================
  // MAIN 2-COLUMN WORKSPACE LAYOUT (Subjects Sidebar + Dedicated Subject Hub)
  // =========================================================================
  return (
    <div className="flex h-full flex-col overflow-hidden bg-[var(--bg)] lg:flex-row">
      {/* Smooth Drop-In Left Subjects Sidebar (toggled by TopBar three-line button) */}
      <aside
        aria-hidden={!sidebarOpen}
        className={`grid shrink-0 bg-[var(--card)] transition-[grid-template-rows,width,opacity,transform] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] lg:flex lg:flex-col lg:overflow-hidden ${
          sidebarOpen
            ? 'grid-rows-[1fr] border-b border-[var(--line)] opacity-100 translate-y-0 lg:w-[258px] lg:border-b-0 lg:border-r lg:translate-x-0 lg:translate-y-0'
            : 'pointer-events-none grid-rows-[0fr] border-b-0 border-r-0 opacity-0 -translate-y-1.5 lg:w-0 lg:-translate-x-2 lg:translate-y-0'
        }`}
      >
        <div className="min-h-0 overflow-hidden lg:flex lg:h-full lg:w-[258px] lg:flex-col">
          <div className="flex items-center justify-between gap-2 px-3.5 py-3 lg:border-b lg:border-[var(--line)]">
            <span className="font-display text-sm font-bold text-[var(--ink)]">Subjects</span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => {
                  setActiveSubjId(null);
                  setCustomOpen(false);
                  setBulkImportSubjOpen(false);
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
                  setBulkImportSubjOpen(false);
                  setCustomOpen(true);
                }}
                title="Create a custom subject"
                className="sd-btn-pri px-2 py-1 text-[11px] whitespace-nowrap"
              >
                <Plus className="h-3 w-3" aria-hidden="true" />
                <span>New</span>
              </button>
            </div>
          </div>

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
                setBulkImportSubjOpen(false);
              }}
              className={`flex shrink-0 cursor-pointer items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-left text-xs font-semibold transition-colors whitespace-nowrap lg:w-full ${
                !activeSubject && !quickAddOpen && !customOpen && !bulkImportSubjOpen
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
              const total = st?.leafTotal || 0;
              const done = st?.confCounts[3] || 0;
              const openTasks = st?.openTasks || 0;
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
                      {done}/{total} done
                      {openTasks > 0 ? ` · ${openTasks} task${openTasks === 1 ? '' : 's'}` : ''}
                    </span>
                    {countdown && (
                      <span className="font-mono-num shrink-0 tabular-nums">{countdown}</span>
                    )}
                  </div>
                  {total > 0 && (
                    <div className="hidden h-1 w-full overflow-hidden rounded-full bg-[var(--line)] lg:flex">
                      <div
                        style={{
                          width: `${(done / total) * 100}%`,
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
        </div>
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
            const topics = workspace.topics.filter((t) => t.subjectId === subj.id && !t.noteOnly);
            const subjectTodos = workspace.todos.filter((td) => td.subjectId === subj.id);
            const cards = workspace.flashcards.filter((c) => c.subjectId === subj.id);
            const cardsByTopic = new Map<string, number>();
            for (const c of cards) {
              if (c.topicId) {
                cardsByTopic.set(c.topicId, (cardsByTopic.get(c.topicId) || 0) + 1);
              }
            }

            const stats = subjectStatsMap.get(subj.id) || {
              total: 0,
              leafTotal: 0,
              withNotes: 0,
              openTasks: 0,
              confCounts: [0, 0, 0, 0] as [number, number, number, number],
              readinessPct: 0,
              cardsCount: 0,
            };
            const leafTotalSafe = Math.max(1, stats.leafTotal);
            const topicTree = buildTopicTreeList(topics);
            const rollups = computeTopicRollups(topics);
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
            const isSearchingOrFiltering = Boolean(q) || topicFilterConf !== 'all';

            const filteredNodes = topicTree.filter((node) => {
              const t = node.topic;
              const isLeaf = node.childCount === 0;
              const c = getTopicConfidence(t);

              if (groupMode === 'confidence' && !isLeaf) return false;

              if (topicFilterConf === 'needs-work') {
                if (!isLeaf || (c !== 0 && c !== 1)) return false;
              } else if (typeof topicFilterConf === 'number') {
                if (!isLeaf || c !== topicFilterConf) return false;
              }

              if (q) {
                return (
                  t.name.toLowerCase().includes(q) ||
                  (t.specCode || '').toLowerCase().includes(q)
                );
              }
              if (groupMode === 'tree' && !isSearchingOrFiltering && hasCollapsedAncestor(t.id)) {
                return false;
              }
              return true;
            });

            // Suggested next spec points: prioritise Weak (1) then New (0), leaf points only
            const parentSet = getParentTopicIdSet(topics);
            const suggestedNext = topics
              .filter((t) => {
                if (parentSet.has(t.id)) return false;
                const c = getTopicConfidence(t);
                return c === 1 || c === 0;
              })
              .sort((a, b) => {
                const ca = getTopicConfidence(a);
                const cb = getTopicConfidence(b);
                if (ca !== cb) return ca === 1 ? -1 : 1;
                return 0;
              })
              .slice(0, 3);

            const visibleTopicIds = filteredNodes.map((n) => n.topic.id);
            const topicIdSet = new Set(topics.map((t) => t.id));
            const validSelectedIds = new Set(
              Array.from(selectedTopicIds).filter((id) => topicIdSet.has(id))
            );
            const selectableIds = (isSearchingOrFiltering ? filteredNodes : topicTree).map(
              (n) => n.topic.id
            );
            const allSelectableSelected =
              selectableIds.length > 0 && selectableIds.every((id) => validSelectedIds.has(id));
            const canDragReorder = groupMode === 'tree' && !isSearchingOrFiltering && !selectTopicsMode;
            const isEditingSubj = editingSubjId === subj.id;
            const countdown = formatExamCountdown(subj.examDate);

            return (
              <div className="mx-auto max-w-5xl space-y-5 px-4 pt-5 pb-28 sm:px-6">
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
                            onClick={() => setConfirmDeleteId(subj.id)}
                            className="sd-btn px-3 py-1.5 text-xs text-[var(--bad)] whitespace-nowrap"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Delete Subject</span>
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
                              {stats.leafTotal} spec point{stats.leafTotal === 1 ? '' : 's'}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono-num tabular-nums">
                              {stats.openTasks} open task{stats.openTasks === 1 ? '' : 's'}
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
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(subj.id)}
                            title="Delete subject"
                            aria-label={`Delete ${subj.name}`}
                            className="sd-btn h-8 w-8 p-0 text-[var(--mute)] hover:border-[var(--bad)] hover:text-[var(--bad)]"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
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
                              onClick={() => {
                                setActiveSection('specification');
                                setTopicFilterConf((cur) => (cur === 3 ? 'all' : 3));
                              }}
                              className={`cursor-pointer font-semibold text-[var(--ok)] hover:underline ${
                                topicFilterConf === 3 && activeSection === 'specification'
                                  ? 'underline'
                                  : ''
                              }`}
                            >
                              {stats.confCounts[3]} done
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setActiveSection('specification');
                                setTopicFilterConf((cur) => (cur === 2 ? 'all' : 2));
                              }}
                              className={`cursor-pointer font-semibold text-[var(--e2)] hover:underline ${
                                topicFilterConf === 2 && activeSection === 'specification'
                                  ? 'underline'
                                  : ''
                              }`}
                            >
                              {stats.confCounts[2]} OK
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setActiveSection('specification');
                                setTopicFilterConf((cur) => (cur === 1 ? 'all' : 1));
                              }}
                              className={`cursor-pointer font-semibold text-[var(--bad)] hover:underline ${
                                topicFilterConf === 1 && activeSection === 'specification'
                                  ? 'underline'
                                  : ''
                              }`}
                            >
                              {stats.confCounts[1]} weak
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setActiveSection('specification');
                                setTopicFilterConf((cur) => (cur === 0 ? 'all' : 0));
                              }}
                              className={`cursor-pointer font-medium text-[var(--mute)] hover:underline ${
                                topicFilterConf === 0 && activeSection === 'specification'
                                  ? 'text-[var(--ink)] underline'
                                  : ''
                              }`}
                            >
                              {stats.confCounts[0]} new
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

                        {stats.leafTotal > 0 && (
                          <div className="flex h-2 w-full overflow-hidden rounded-full bg-[var(--line)]">
                            <div
                              style={{
                                width: `${(stats.confCounts[3] / leafTotalSafe) * 100}%`,
                                backgroundColor: 'var(--ok)',
                              }}
                              title={`${stats.confCounts[3]} Done`}
                            />
                            <div
                              style={{
                                width: `${(stats.confCounts[2] / leafTotalSafe) * 100}%`,
                                backgroundColor: 'var(--e2)',
                              }}
                              title={`${stats.confCounts[2]} OK`}
                            />
                            <div
                              style={{
                                width: `${(stats.confCounts[1] / leafTotalSafe) * 100}%`,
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

                {/* Focus Next Quick Strip (only shown on Specification when leaf points need work) */}
                {activeSection === 'specification' &&
                  suggestedNext.length > 0 &&
                  !isSearchingOrFiltering && (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--line)] bg-[var(--card)] px-4 py-2.5 text-xs">
                      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                        <span className="font-semibold text-[var(--mute)] whitespace-nowrap">
                          Focus next:
                        </span>
                        {suggestedNext.map((t, idx) => {
                          const c = getTopicConfidence(t);
                          return (
                            <span key={t.id} className="inline-flex items-center gap-1.5">
                              {idx > 0 && (
                                <span aria-hidden="true" className="text-[var(--line)]">
                                  ·
                                </span>
                              )}
                              <button
                                type="button"
                                onClick={() => handleFocusTopic(t.id, topics)}
                                className="cursor-pointer font-semibold text-[var(--ink)] hover:text-[var(--e3)] hover:underline"
                                title="Jump to spec point"
                              >
                                {t.specCode ? `${t.specCode} ` : ''}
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

                {/* Specification & Tasks Card */}
                <section className="sd-card">
                  {/* Top Bar: Specification / Tasks Selector */}
                  <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-[var(--line)] px-3.5 py-2.5 sm:px-4">
                    <div
                      className="flex items-center rounded-lg border border-[var(--line)] bg-[var(--bg)] p-0.5"
                      role="tablist"
                      aria-label="Subject section"
                    >
                      {(
                        [
                          ['specification', `Specification (${stats.leafTotal})`],
                          ['resources', 'Resources'],
                          ['tasks', `Tasks (${stats.openTasks})`],
                        ] as const
                      ).map(([key, label]) => (
                        <button
                          key={key}
                          type="button"
                          role="tab"
                          aria-selected={activeSection === key}
                          onClick={() => {
                            setActiveSection(key);
                            if (key !== 'specification') exitSelectTopicsMode();
                          }}
                          className={`cursor-pointer rounded-md px-3 py-1 text-xs font-semibold transition-colors whitespace-nowrap ${
                            activeSection === key
                              ? 'bg-[var(--card)] text-[var(--ink)] shadow-xs'
                              : 'text-[var(--mute)] hover:text-[var(--ink)]'
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>

                    {activeSection === 'specification' && (
                      <div className="flex w-full flex-wrap items-center gap-1.5 sm:w-auto">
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
                          aria-label="Filter by status"
                          className="sd-input w-auto py-1 text-xs font-medium"
                        >
                          <option value="all">All levels</option>
                          <option value="needs-work">
                            Needs work ({stats.confCounts[0] + stats.confCounts[1]})
                          </option>
                          <option value="1">Weak ({stats.confCounts[1]})</option>
                          <option value="0">New ({stats.confCounts[0]})</option>
                          <option value="2">OK ({stats.confCounts[2]})</option>
                          <option value="3">Done ({stats.confCounts[3]})</option>
                        </select>

                        <select
                          value={groupMode}
                          onChange={(e) => setGroupMode(e.target.value as TopicGroupMode)}
                          aria-label="View mode"
                          className="sd-input w-auto py-1 text-xs font-medium"
                        >
                          <option value="tree">Hierarchy</option>
                          <option value="confidence">Group by status</option>
                        </select>

                        {groupMode === 'tree' && parentIds.length > 0 && (
                          <button
                            type="button"
                            onClick={() =>
                              setCollapsedParentIds(allCollapsed ? new Set() : new Set(parentIds))
                            }
                            title={allCollapsed ? 'Expand all sections' : 'Collapse all sections'}
                            className="sd-btn h-[30px] px-2 text-xs text-[var(--mute)] hover:text-[var(--ink)] whitespace-nowrap"
                          >
                            {allCollapsed ? (
                              <ChevronsUpDown className="h-3.5 w-3.5" aria-hidden="true" />
                            ) : (
                              <ChevronsDownUp className="h-3.5 w-3.5" aria-hidden="true" />
                            )}
                          </button>
                        )}

                        {topics.length > 0 && (
                          <button
                            type="button"
                            onClick={() => {
                              if (selectTopicsMode) {
                                exitSelectTopicsMode();
                              } else {
                                setSelectTopicsMode(true);
                                setBulkTopicsOpen(false);
                                setInlineAddParentId(null);
                                setOpenMenuTopicId(null);
                                setEditingTopicId(null);
                                setMovingTopicId(null);
                              }
                            }}
                            className={`sd-btn h-[30px] px-2.5 text-xs whitespace-nowrap shrink-0 ${
                              selectTopicsMode
                                ? 'border-[var(--e3)] bg-[color-mix(in_srgb,var(--e3)_10%,var(--card))] font-semibold text-[var(--e3)]'
                                : 'text-[var(--mute)] hover:text-[var(--ink)]'
                            }`}
                          >
                            {selectTopicsMode ? 'Done' : 'Select'}
                          </button>
                        )}

                        <div className="relative flex-1 sm:w-44 sm:flex-none">
                          <Search
                            className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--mute)]"
                            aria-hidden="true"
                          />
                          <input
                            type="text"
                            value={topicSearch}
                            onChange={(e) => setTopicSearch(e.target.value)}
                            placeholder="Search spec…"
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
                    )}
                  </div>

                  {activeSection === 'resources' ? (
                    <div className="p-3.5 sm:p-4">
                      <SubjectResourcesPanel
                        workspace={workspace}
                        subject={subj}
                        onOpenSubjectNotes={onOpenSubjectNotes}
                        onOpenSubjectCards={onOpenSubjectCards}
                        onOpenTopicCards={onOpenTopicCards}
                        onNavigate={onNavigate}
                      />
                    </div>
                  ) : activeSection === 'tasks' ? (
                    <SubjectTasksPanel
                      key={subj.id}
                      subject={subj}
                      topics={topics}
                      todos={subjectTodos}
                      onUpdateWorkspace={onUpdateWorkspace}
                      onOpenPlanner={() => onNavigate('planner', { plannerTab: 'todo' })}
                      showToast={showToast}
                    />
                  ) : (
                    <>
                      {/* Mass-Action Selection Bar OR Specification Quick-Add Row */}
                      {selectTopicsMode && topics.length > 0 ? (() => {
                        const excludedMoveTargets = new Set<string>(validSelectedIds);
                        for (const id of validSelectedIds) {
                          for (const d of getTopicDescendantIds(topics, id)) {
                            excludedMoveTargets.add(d);
                          }
                        }
                        const bulkMoveOptions = topicTree.filter(
                          (n) => !excludedMoveTargets.has(n.topic.id)
                        );
                        const safeBulkMoveTarget =
                          bulkMoveTarget === '' ||
                          bulkMoveTarget === '__new__' ||
                          bulkMoveOptions.some((o) => o.topic.id === bulkMoveTarget)
                            ? bulkMoveTarget
                            : '';
                        return (
                        <div className="border-b border-[var(--line)] bg-[color-mix(in_srgb,var(--e3)_6%,var(--bg))] px-3.5 py-2.5 sm:px-4">
                          <div className="flex flex-wrap items-center justify-between gap-2.5">
                            <div className="flex flex-wrap items-center gap-2.5 text-xs">
                              <button
                                type="button"
                                onClick={() => {
                                  setConfirmBulkDeleteTopics(false);
                                  setBulkActionMenu(null);
                                  if (allSelectableSelected) {
                                    setSelectedTopicIds((prev) => {
                                      const next = new Set(prev);
                                      for (const id of selectableIds) next.delete(id);
                                      return next;
                                    });
                                  } else {
                                    setSelectedTopicIds((prev) => {
                                      const next = new Set(prev);
                                      for (const id of selectableIds) next.add(id);
                                      return next;
                                    });
                                  }
                                }}
                                className="inline-flex cursor-pointer items-center gap-2 font-semibold text-[var(--ink)] hover:text-[var(--e3)] whitespace-nowrap"
                              >
                                <span
                                  className={`flex h-4.5 w-4.5 items-center justify-center rounded border transition-colors ${
                                    allSelectableSelected || validSelectedIds.size > 0
                                      ? 'border-[var(--e3)] bg-[var(--e3)] text-white'
                                      : 'border-[var(--line)] bg-[var(--card)]'
                                  }`}
                                  aria-hidden="true"
                                >
                                  {allSelectableSelected ? (
                                    <Check className="h-3 w-3" strokeWidth={3} />
                                  ) : validSelectedIds.size > 0 ? (
                                    <Minus className="h-3 w-3" strokeWidth={3} />
                                  ) : null}
                                </span>
                                <span>
                                  {allSelectableSelected
                                    ? 'Deselect all'
                                    : isSearchingOrFiltering
                                    ? `Select matching (${selectableIds.length})`
                                    : `Select all (${selectableIds.length})`}
                                </span>
                              </button>
                              <span aria-hidden="true" className="text-[var(--line)]">
                                ·
                              </span>
                              <span className="font-mono-num text-[var(--mute)] tabular-nums">
                                {validSelectedIds.size > 0
                                  ? `${validSelectedIds.size} selected`
                                  : 'Shift-click for range'}
                              </span>
                            </div>

                            <div className="flex flex-wrap items-center gap-1.5">
                              {validSelectedIds.size > 0 && !confirmBulkDeleteTopics && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setSelectedTopicIds(new Set());
                                    setBulkActionMenu(null);
                                    lastSelectedTopicIdRef.current = null;
                                  }}
                                  className="sd-btn-ghost px-2 py-1 text-xs whitespace-nowrap shrink-0"
                                >
                                  Clear
                                </button>
                              )}

                              {!confirmBulkDeleteTopics && (
                                <>
                                  <button
                                    type="button"
                                    disabled={validSelectedIds.size === 0}
                                    aria-expanded={bulkActionMenu === 'move'}
                                    onClick={() => {
                                      setConfirmBulkDeleteTopics(false);
                                      setBulkActionMenu((cur) => (cur === 'move' ? null : 'move'));
                                    }}
                                    className={`${
                                      bulkActionMenu === 'move' ? 'sd-btn-soft' : 'sd-btn'
                                    } px-2.5 py-1 text-xs whitespace-nowrap shrink-0`}
                                  >
                                    <FolderInput className="h-3.5 w-3.5" aria-hidden="true" />
                                    <span>Move</span>
                                  </button>

                                  <div className="relative">
                                    <button
                                      type="button"
                                      disabled={validSelectedIds.size === 0}
                                      aria-expanded={bulkActionMenu === 'status'}
                                      onClick={() => {
                                        setConfirmBulkDeleteTopics(false);
                                        setBulkActionMenu((cur) =>
                                          cur === 'status' ? null : 'status'
                                        );
                                      }}
                                      className={`${
                                        bulkActionMenu === 'status' ? 'sd-btn-soft' : 'sd-btn'
                                      } px-2.5 py-1 text-xs whitespace-nowrap shrink-0`}
                                    >
                                      <span>Set status</span>
                                      <ChevronDown className="h-3 w-3 opacity-75" aria-hidden="true" />
                                    </button>
                                    {bulkActionMenu === 'status' && validSelectedIds.size > 0 && (
                                      <div
                                        role="menu"
                                        aria-label="Set status for selected topics"
                                        className="sd-card absolute right-0 top-[calc(100%+6px)] z-30 w-40 p-1 shadow-lg"
                                      >
                                        {([1, 2, 3, 0] as const).map((lvl) => (
                                          <button
                                            key={lvl}
                                            type="button"
                                            role="menuitem"
                                            onClick={() =>
                                              handleBulkSetConfidence(subj.id, validSelectedIds, lvl)
                                            }
                                            className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-semibold hover:bg-[var(--bg)]"
                                            style={{
                                              color:
                                                lvl === 0
                                                  ? 'var(--mute)'
                                                  : CONFIDENCE_META[lvl].color,
                                            }}
                                          >
                                            <span>
                                              {lvl === 0
                                                ? 'Not started'
                                                : CONFIDENCE_META[lvl].short}
                                            </span>
                                          </button>
                                        ))}
                                      </div>
                                    )}
                                  </div>

                                  <button
                                    type="button"
                                    disabled={validSelectedIds.size === 0}
                                    onClick={() => handleBulkAddToTasks(subj, validSelectedIds)}
                                    className="sd-btn px-2.5 py-1 text-xs whitespace-nowrap shrink-0"
                                  >
                                    <CheckSquare className="h-3.5 w-3.5" aria-hidden="true" />
                                    <span>Add to tasks</span>
                                  </button>
                                </>
                              )}

                              {confirmBulkDeleteTopics && validSelectedIds.size > 0 ? (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmBulkDeleteTopics(false)}
                                    className="sd-btn px-2.5 py-1 text-xs whitespace-nowrap shrink-0"
                                  >
                                    Cancel
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleBulkDeleteTopics(subj.id, validSelectedIds)}
                                    className="sd-btn border-[var(--bad)] bg-[var(--bad)] px-3 py-1 text-xs font-bold text-white hover:opacity-90 whitespace-nowrap shrink-0"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                                    <span className="font-mono-num tabular-nums">
                                      Confirm delete ({validSelectedIds.size})
                                    </span>
                                  </button>
                                </>
                              ) : (
                                <button
                                  type="button"
                                  disabled={validSelectedIds.size === 0}
                                  onClick={() => {
                                    setBulkActionMenu(null);
                                    setConfirmBulkDeleteTopics(true);
                                  }}
                                  className="sd-btn border-[var(--bad)]/45 px-3 py-1 text-xs font-semibold text-[var(--bad)] hover:border-[var(--bad)] hover:bg-[color-mix(in_srgb,var(--bad)_8%,var(--card))] whitespace-nowrap shrink-0 disabled:border-[var(--line)] disabled:text-[var(--mute)] disabled:opacity-45"
                                >
                                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                                  <span className="font-mono-num tabular-nums">
                                    {validSelectedIds.size > 0
                                      ? `Delete (${validSelectedIds.size})`
                                      : 'Delete'}
                                  </span>
                                </button>
                              )}
                            </div>
                          </div>

                          {/* Inline Bulk Move Bar */}
                          {bulkActionMenu === 'move' && validSelectedIds.size > 0 && (
                            <form
                              onSubmit={(e) => {
                                e.preventDefault();
                                handleBulkMoveTopics(
                                  subj.id,
                                  validSelectedIds,
                                  safeBulkMoveTarget,
                                  bulkNewFolderName
                                );
                              }}
                              className="mt-2.5 flex flex-wrap items-center gap-2 border-t border-[var(--line)]/70 pt-2.5 text-xs"
                            >
                              <span className="font-semibold text-[var(--ink)] whitespace-nowrap">
                                Move {validSelectedIds.size} under:
                              </span>
                              <select
                                value={safeBulkMoveTarget}
                                onChange={(e) => setBulkMoveTarget(e.target.value)}
                                aria-label="Destination parent topic"
                                className="sd-input min-w-[200px] max-w-xs flex-1 py-1 text-xs"
                              >
                                <option value="">Top-level (no parent)</option>
                                {bulkMoveOptions.map((opt) => (
                                  <option key={opt.topic.id} value={opt.topic.id}>
                                    {'\u00A0\u00A0'.repeat(opt.depth)}
                                    {opt.depth > 0 ? '↳ ' : ''}
                                    {opt.topic.specCode ? `${opt.topic.specCode} ` : ''}
                                    {opt.topic.name}
                                  </option>
                                ))}
                                <option value="__new__">+ Create new parent topic…</option>
                              </select>
                              {safeBulkMoveTarget === '__new__' && (
                                <input
                                  type="text"
                                  autoFocus
                                  value={bulkNewFolderName}
                                  onChange={(e) => setBulkNewFolderName(e.target.value)}
                                  placeholder="New section or folder name…"
                                  aria-label="New parent topic name"
                                  className="sd-input min-w-[180px] flex-1 py-1 text-xs"
                                />
                              )}
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="submit"
                                  disabled={safeBulkMoveTarget === '__new__' && !bulkNewFolderName.trim()}
                                  className="sd-btn-pri px-3 py-1 text-xs whitespace-nowrap shrink-0"
                                >
                                  Move here
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setBulkActionMenu(null);
                                    setBulkNewFolderName('');
                                  }}
                                  className="sd-btn px-2.5 py-1 text-xs whitespace-nowrap shrink-0"
                                >
                                  Cancel
                                </button>
                              </div>
                            </form>
                          )}
                        </div>
                        );
                      })() : (
                      <div className="border-b border-[var(--line)] bg-[var(--bg)]/45 p-3.5 sm:p-4">
                        <form
                          onSubmit={(e) => handleAddTopic(e, subj.id)}
                          className="flex flex-wrap gap-2"
                        >
                          <input
                            type="text"
                            value={newSubtopicSpec}
                            onChange={(e) => setNewSubtopicSpec(e.target.value)}
                            placeholder="Code"
                            aria-label="Specification code"
                            className="sd-input w-20 py-1.5 text-xs"
                          />
                          <input
                            ref={addInputRef}
                            type="text"
                            value={newSubtopicName}
                            onChange={(e) => setNewSubtopicName(e.target.value)}
                            placeholder={`Add a unit or spec point to ${subj.name}…`}
                            className="sd-input min-w-[180px] flex-1 py-1.5 text-sm"
                          />
                          <button
                            type="submit"
                            disabled={!newSubtopicName.trim()}
                            className="sd-btn-pri px-3.5 py-1.5 text-xs whitespace-nowrap shrink-0 disabled:opacity-45"
                          >
                            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Add</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setBulkTopicsOpen((v) => !v)}
                            className="sd-btn px-2.5 py-1.5 text-xs text-[var(--mute)] hover:text-[var(--ink)] whitespace-nowrap shrink-0"
                          >
                            {bulkTopicsOpen ? 'Close Paste' : 'Bulk Paste'}
                          </button>
                        </form>

                        {bulkTopicsOpen && (
                          <form
                            onSubmit={(e) => handleBulkAddSubtopics(e, subj.id)}
                            className="mt-3 space-y-2.5 border-t border-[var(--line)] pt-3"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="text-xs font-semibold text-[var(--mute)]">
                                Paste a specification hierarchy — indentation, bullets, # headings, Unit/Topic labels, and numbered codes nest automatically.
                              </span>
                              {topicTree.length > 0 && (
                                <label className="flex items-center gap-1.5 text-xs text-[var(--mute)]">
                                  <span className="shrink-0 font-semibold">Nest under:</span>
                                  <select
                                    value={bulkPasteParentId}
                                    onChange={(e) => setBulkPasteParentId(e.target.value)}
                                    className="sd-input max-w-[220px] py-1 text-xs"
                                  >
                                    <option value="">Top level</option>
                                    {topicTree.map((node) => (
                                      <option key={node.topic.id} value={node.topic.id}>
                                        {'— '.repeat(Math.min(node.depth, 4))}
                                        {node.topic.specCode ? `${node.topic.specCode} ` : ''}
                                        {node.topic.name}
                                      </option>
                                    ))}
                                  </select>
                                </label>
                              )}
                            </div>
                            <SpecHierarchyPasteBox
                              value={bulkTopicsText}
                              onChange={setBulkTopicsText}
                              rows={6}
                              ariaLabel={`Paste specification points for ${subj.name}`}
                              placeholder={
                                'Unit 1: Cell Biology\n  1.1 Cell structure\n    1.1.1 Eukaryotes and prokaryotes\n    1.1.2 Animal and plant cells\n  1.2 Cell division'
                              }
                            />
                            <div className="flex justify-end gap-2">
                              <button
                                type="button"
                                onClick={() => {
                                  setBulkTopicsOpen(false);
                                  setBulkPasteParentId('');
                                }}
                                className="sd-btn px-3 py-1.5 text-xs whitespace-nowrap shrink-0"
                              >
                                Cancel
                              </button>
                              <button
                                type="submit"
                                disabled={!bulkTopicsText.trim()}
                                className="sd-btn-pri px-3.5 py-1.5 text-xs whitespace-nowrap shrink-0 disabled:opacity-45"
                              >
                                Import Spec Points
                              </button>
                            </div>
                          </form>
                        )}
                      </div>
                      )}

                      {/* Specification List Body */}
                      {filteredNodes.length === 0 ? (
                        <div className="px-6 py-12 text-center">
                          <p className="text-sm font-medium text-[var(--ink)]">
                            {topics.length === 0
                              ? `No specification points in ${subj.name} yet`
                              : 'No spec points match your filter'}
                          </p>
                          <p className="mt-1 text-xs text-[var(--mute)]">
                            {topics.length === 0
                              ? 'Add a unit or spec point above, or paste your syllabus to build a hierarchy.'
                              : 'Try clearing your search or switching back to All levels.'}
                          </p>
                          {isSearchingOrFiltering && (
                            <button
                              type="button"
                              onClick={() => {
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
                              (n) => n.childCount === 0 && getTopicConfidence(n.topic) === lvl
                            );
                            if (groupItems.length === 0) return null;
                            return (
                              <div key={lvl} className="border-b border-[var(--line)] last:border-b-0">
                                <div className="flex items-center justify-between bg-[var(--bg)]/60 px-4 py-1.5 text-xs font-semibold">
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
                                    renderTopicRow(
                                      node,
                                      subj,
                                      topics,
                                      rollups,
                                      cardsByTopic,
                                      false,
                                      false,
                                      visibleTopicIds
                                    )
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
                              rollups,
                              cardsByTopic,
                              canDragReorder,
                              !isSearchingOrFiltering,
                              visibleTopicIds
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
                                onUpdateWorkspace((prev) => {
                                  const oldParentId = prev.topics.find(
                                    (t) => t.id === dragId && !t.noteOnly
                                  )?.parentTopicId;
                                  let nextTopics = moveSpecTopic(
                                    prev.topics,
                                    subj.id,
                                    dragId,
                                    null,
                                    'root-end'
                                  );
                                  if (oldParentId) {
                                    const sib = nextTopics.find(
                                      (t) => t.parentTopicId === oldParentId && !t.noteOnly
                                    );
                                    if (sib) {
                                      nextTopics = recomputeAncestorConfidence(
                                        nextTopics,
                                        subj.id,
                                        sib.id
                                      );
                                    }
                                  }
                                  return {
                                    ...prev,
                                    topics: nextTopics,
                                    updatedAt: new Date().toISOString(),
                                  };
                                });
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
                    </>
                  )}
                </section>

                {activeSection === 'specification' && canDragReorder && topics.length > 1 && (
                  <p className="text-center text-[11px] text-[var(--mute)]">
                    Drag any row to reorder or nest under a unit. Use the ⋯ menu on a row to add a sub-point, task, or note.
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
                    : bulkImportSubjOpen
                    ? 'Import Specification Hierarchy'
                    : 'All Subjects'}
                </h1>
                <p className="mt-1 text-xs text-[var(--mute)]">
                  {workspace.subjects.length > 0 ? (
                    <span className="font-mono-num tabular-nums">
                      {workspace.subjects.length} subjects · {globalTotals.readinessPct}% ready ·{' '}
                      {globalTotals.totalOpenTasks} open task{globalTotals.totalOpenTasks === 1 ? '' : 's'} ·{' '}
                      {globalTotals.totalWeak} weak
                    </span>
                  ) : (
                    'Add a subject from the library, create your own, or paste a specification hierarchy.'
                  )}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {(quickAddOpen || customOpen || bulkImportSubjOpen) && workspace.subjects.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setQuickAddOpen(false);
                      setCustomOpen(false);
                      setBulkImportSubjOpen(false);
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
                      setBulkImportSubjOpen(false);
                      setQuickAddOpen(true);
                    }}
                    className="sd-btn-pri px-3.5 py-1.5 text-xs whitespace-nowrap"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Quick-Add Library (22)</span>
                  </button>
                )}
                {!bulkImportSubjOpen && (
                  <button
                    type="button"
                    onClick={() => {
                      setQuickAddOpen(false);
                      setCustomOpen(false);
                      setBulkImportSubjOpen(true);
                    }}
                    className="sd-btn px-3.5 py-1.5 text-xs whitespace-nowrap"
                  >
                    <ListTree className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Import Spec</span>
                  </button>
                )}
                {!customOpen && (
                  <button
                    type="button"
                    onClick={() => {
                      setQuickAddOpen(false);
                      setBulkImportSubjOpen(false);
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

            {/* Multi-Subject Specification Hierarchy Import */}
            {bulkImportSubjOpen && (
              <form onSubmit={handleBulkImportSubjects} className="sd-card space-y-4 p-5">
                <div className="flex flex-wrap items-end justify-between gap-4">
                  <div className="min-w-[220px] flex-1">
                    <h2 className="text-sm font-bold text-[var(--ink)]">
                      Paste subjects and nested specification points
                    </h2>
                    <p className="mt-0.5 text-xs text-[var(--mute)]">
                      Top-level lines become subjects (matching existing ones are updated rather than duplicated). Indented lines underneath become units, topics, and spec points.
                    </p>
                  </div>
                  <label className="block w-full text-xs font-semibold text-[var(--mute)] sm:w-56">
                    Exam Board / Level (optional)
                    <input
                      type="text"
                      value={bulkImportSubjBoard}
                      onChange={(e) => setBulkImportSubjBoard(e.target.value)}
                      placeholder="e.g. GCSE AQA"
                      className="sd-input mt-1 text-sm"
                    />
                  </label>
                </div>

                <SpecHierarchyPasteBox
                  value={bulkImportSubjText}
                  onChange={setBulkImportSubjText}
                  rows={8}
                  topLevelAsSubjects
                  existingSubjectNamesLower={existingSubjectNames}
                  ariaLabel="Paste subjects and specification hierarchy"
                  placeholder={
                    'Biology\n  Unit 1: Cell Biology\n    1.1 Cell structure\n    1.2 Cell division\nChemistry\n  1.1 Atomic structure\n  1.2 The periodic table'
                  }
                />

                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setBulkImportSubjOpen(false)}
                    className="sd-btn px-3.5 py-2 text-xs whitespace-nowrap shrink-0"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={!bulkImportSubjText.trim()}
                    className="sd-btn-pri px-4 py-2 text-xs whitespace-nowrap shrink-0 disabled:opacity-45"
                  >
                    Import Specification
                  </button>
                </div>
              </form>
            )}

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

                <div className="space-y-1.5">
                  <span className="block text-xs font-semibold text-[var(--mute)]">
                    Initial Specification (optional — indented hierarchy or comma-separated)
                  </span>
                  <SpecHierarchyPasteBox
                    value={customTopicsRaw}
                    onChange={setCustomTopicsRaw}
                    rows={4}
                    splitSingleLineCommas
                    ariaLabel="Initial specification topics"
                    placeholder={
                      '1 Cell Biology\n  1.1 Cell structure\n  1.2 Cell division\n(or: Topic 1, Topic 2, Topic 3)'
                    }
                  />
                </div>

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
            {!quickAddOpen && !customOpen && !bulkImportSubjOpen && workspace.subjects.length > 0 && (
              <div className="grid gap-4 md:grid-cols-2">
                {workspace.subjects.map((subj) => {
                  const st = subjectStatsMap.get(subj.id)!;
                  const leafTotalSafe = Math.max(1, st.leafTotal);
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
                            {st.confCounts[3]}/{st.leafTotal} done
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>
                            {st.openTasks} task{st.openTasks === 1 ? '' : 's'}
                          </span>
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

                        {st.leafTotal > 0 && (
                          <div className="mt-2.5 flex h-1.5 w-full overflow-hidden rounded-full bg-[var(--line)]">
                            <div
                              style={{
                                width: `${(st.confCounts[3] / leafTotalSafe) * 100}%`,
                                backgroundColor: 'var(--ok)',
                              }}
                            />
                            <div
                              style={{
                                width: `${(st.confCounts[2] / leafTotalSafe) * 100}%`,
                                backgroundColor: 'var(--e2)',
                              }}
                            />
                            <div
                              style={{
                                width: `${(st.confCounts[1] / leafTotalSafe) * 100}%`,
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
                          <span>Specification</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onOpenSubjectCards(subj.id)}
                          className="sd-btn px-3 py-1.5 text-xs whitespace-nowrap"
                        >
                          <Layers className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Cards ({st.cardsCount})</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(subj.id)}
                          title={`Delete ${subj.name}`}
                          aria-label={`Delete ${subj.name}`}
                          className="sd-btn ml-auto h-8 w-8 p-0 text-[var(--mute)] hover:border-[var(--bad)] hover:text-[var(--bad)]"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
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

      {/* Confirm Delete Subject Modal */}
      {confirmDeleteId && (() => {
        const subj = workspace.subjects.find((s) => s.id === confirmDeleteId);
        if (!subj) return null;
        const st = subjectStatsMap.get(subj.id);
        return (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
            role="dialog"
            aria-modal="true"
            aria-label={`Delete ${subj.name}`}
            onClick={(e) => {
              if (!deletingSubjBusy && e.target === e.currentTarget) setConfirmDeleteId(null);
            }}
          >
            <div className="sd-card w-full max-w-sm space-y-4 p-5">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <span
                    className="h-3 w-3 shrink-0 rounded-full"
                    style={{ backgroundColor: subj.color }}
                    aria-hidden="true"
                  />
                  <h3 className="font-display text-base font-bold text-[var(--ink)]">
                    Delete {subj.name}?
                  </h3>
                </div>
                <button
                  type="button"
                  disabled={deletingSubjBusy}
                  onClick={() => setConfirmDeleteId(null)}
                  aria-label="Close"
                  className="p-1 text-[var(--mute)] hover:text-[var(--ink)]"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
              <p className="text-xs leading-relaxed text-[var(--mute)]">
                This permanently removes <strong className="text-[var(--ink)]">{subj.name}</strong> and its linked{' '}
                <span className="font-mono-num text-[var(--ink)]">
                  {st?.total || 0} topic{(st?.total || 0) === 1 ? '' : 's'}
                </span>
                ,{' '}
                <span className="font-mono-num text-[var(--ink)]">
                  {st?.withNotes || 0} note{(st?.withNotes || 0) === 1 ? '' : 's'}
                </span>
                , and{' '}
                <span className="font-mono-num text-[var(--ink)]">
                  {st?.cardsCount || 0} flashcard{(st?.cardsCount || 0) === 1 ? '' : 's'}
                </span>{' '}
                (plus any linked quizzes).
              </p>
              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={deletingSubjBusy}
                  onClick={() => setConfirmDeleteId(null)}
                  className="sd-btn px-3.5 py-1.5 text-xs"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={deletingSubjBusy}
                  onClick={() => void handleDeleteSubject(subj.id)}
                  className="sd-btn border-[var(--bad)] bg-[var(--bad)] px-4 py-1.5 text-xs font-bold text-white hover:opacity-90 disabled:opacity-50 whitespace-nowrap"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{deletingSubjBusy ? 'Deleting…' : 'Delete Subject'}</span>
                </button>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
}
