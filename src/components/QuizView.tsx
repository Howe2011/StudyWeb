import { ChangeEvent, DragEvent, FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Database,
  Edit3,
  FileSpreadsheet,
  Folder,
  FolderOpen,
  FolderPlus,
  Gamepad2,
  GripVertical,
  HelpCircle,
  Layers,
  ListChecks,
  Merge,
  MoveRight,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Search,
  Swords,
  Trash2,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import {
  deleteMcqDeckApi,
  fetchMcqDecksApi,
  loadMcqDeckCardsApi,
  McqBackendMode,
  notifyMcqDecksUpdated,
  persistMcqDeckApi,
  updateMcqDeckFullApi,
  updateMcqDeckMetaApi,
} from '../lib/mcqDeckApi';
import {
  groupImportedMcqDecks,
  parseQuizInputText,
  SAMPLE_MCQ_CSV,
  SAMPLE_MCQ_TEXT,
} from '../lib/quizMcq';
import {
  convertFlashcardsToMcqViaApi,
  isByokRequiredError,
  syncMcqToFlashcards,
} from '../lib/practiceSync';
import { makeId } from '../lib/workspaceStore';
import {
  McqFolderGroup,
  QuizDeckSummary,
  StudyFlashcard,
  WorkspaceData,
  WorkspaceTab,
} from '../types';
import { ByokQuickModal } from './ByokQuickModal';

export interface QuizLaunchRequest {
  deckIds: string[];
  flashcardSectionNames?: string[];
  subjectId?: string;
  subject?: string;
  gameMode?: 'classic' | 'monster-brawl';
  sourceMode?: 'custom' | 'flashcards';
  nonce: number;
}

interface QuizViewProps {
  workspace: WorkspaceData;
  onUpdateWorkspace: (updater: (prev: WorkspaceData) => WorkspaceData) => void;
  onLaunchToLiveQuiz: (launch: QuizLaunchRequest) => void;
  onNavigate: (tab: WorkspaceTab) => void;
}

export function QuizView({
  workspace,
  onUpdateWorkspace,
  onLaunchToLiveQuiz,
  onNavigate,
}: QuizViewProps) {
  // Backend decks & status
  const [decks, setDecks] = useState<QuizDeckSummary[]>([]);
  const [backendMode, setBackendMode] = useState<McqBackendMode>('server');
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);
  const [infoActionTab, setInfoActionTab] = useState<WorkspaceTab | null>(null);
  const [showImportFcModal, setShowImportFcModal] = useState(false);
  const [fcImportSearch, setFcImportSearch] = useState('');
  const [importingFcKey, setImportingFcKey] = useState<string | null>(null);
  const [convertingDeckId, setConvertingDeckId] = useState<string | null>(null);
  const [byokModalOpen, setByokModalOpen] = useState(false);
  const [pendingFcGroup, setPendingFcGroup] = useState<{
    key: string;
    subjectName: string;
    sectionName: string;
    cards: StudyFlashcard[];
  } | null>(null);

  // Subject filtering & search (dedicated page per subject — no 'ALL' dump)
  const [activeSubjectFilter, setActiveSubjectFilter] = useState<string>(
    () =>
      workspace.subjects[0]?.name?.trim() ||
      workspace.mcqSubjects?.[0]?.trim() ||
      'General'
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(new Set());

  // Subject creation & renaming
  const [showNewSubjectModal, setShowNewSubjectModal] = useState(false);
  const [newSubjectName, setNewSubjectName] = useState('');
  const [renamingSubject, setRenamingSubject] = useState<string | null>(null);
  const [renameSubjectDraft, setRenameSubjectDraft] = useState('');

  // Folder creation & editing
  const [showFolderModal, setShowFolderModal] = useState(false);
  const [editingFolderId, setEditingFolderId] = useState<string | null>(null);
  const [folderFormName, setFolderFormName] = useState('');
  const [folderFormSubject, setFolderFormSubject] = useState('General');
  const [folderFormDeckIds, setFolderFormDeckIds] = useState<string[]>([]);
  const [confirmDeleteFolderId, setConfirmDeleteFolderId] = useState<string | null>(null);

  // Deck creation & import
  const [showCreator, setShowCreator] = useState(false);
  const [creatorTab, setCreatorTab] = useState<'builder' | 'paste'>('builder');
  const [savingDeck, setSavingDeck] = useState(false);

  // Visual Builder form
  const [builderTitle, setBuilderTitle] = useState('');
  const [builderSubject, setBuilderSubject] = useState('General');
  const [builderSection, setBuilderSection] = useState('General');
  const [builderQ, setBuilderQ] = useState('');
  const [builderOpts, setBuilderOpts] = useState<[string, string, string, string]>(['', '', '', '']);
  const [builderCorrectIdx, setBuilderCorrectIdx] = useState<number>(0);
  const [builderCards, setBuilderCards] = useState<Array<{
    id: string;
    question: string;
    answer: string;
    section: string;
    options: [string, string, string, string];
  }>>([]);

  // Paste / CSV form
  const [importTitle, setImportTitle] = useState('');
  const [importSubject, setImportSubject] = useState('General');
  const [csvText, setCsvText] = useState('');
  const [showFormatGuide, setShowFormatGuide] = useState(false);
  const csvFileRef = useRef<HTMLInputElement | null>(null);

  // Deck inline questions editor
  const [editingDeckId, setEditingDeckId] = useState<string | null>(null);
  const [editingDeckTitle, setEditingDeckTitle] = useState('');
  const [editingDeckSubject, setEditingDeckSubject] = useState('General');
  const [editingDeckCards, setEditingDeckCards] = useState<Array<{
    id: string;
    question: string;
    answer: string;
    section: string;
    options: string[];
    correctIndex: number;
  }>>([]);
  const [loadingEditDeck, setLoadingEditDeck] = useState(false);
  const [savingEditDeck, setSavingEditDeck] = useState(false);

  // Selection & Bulk actions
  const [selectedDeckIds, setSelectedDeckIds] = useState<string[]>([]);
  const [bulkTargetSubject, setBulkTargetSubject] = useState('');
  const [bulkTargetFolderId, setBulkTargetFolderId] = useState('');
  const [showMergeModal, setShowMergeModal] = useState(false);
  const [mergeTitle, setMergeTitle] = useState('');
  const [mergeSubject, setMergeSubject] = useState('General');
  const [mergeDeleteOriginals, setMergeDeleteOriginals] = useState(false);
  const [merging, setMerging] = useState(false);
  const [confirmBulkDelete, setConfirmBulkDelete] = useState(false);
  const [confirmDeleteDeckId, setConfirmDeleteDeckId] = useState<string | null>(null);
  const [movingDeckId, setMovingDeckId] = useState<string | null>(null);
  const [quickMoveSubject, setQuickMoveSubject] = useState('');
  const [quickMoveFolderId, setQuickMoveFolderId] = useState('');

  // Auto-dismiss info message
  useEffect(() => {
    if (!infoMsg) return;
    const t = window.setTimeout(() => setInfoMsg(null), 4000);
    return () => window.clearTimeout(t);
  }, [infoMsg]);

  // Load decks
  const refreshDecks = useCallback(
    async (modeOverride?: McqBackendMode) => {
      const targetMode = modeOverride ?? backendMode;
      setLoading(true);
      try {
        const { decks: loadedDecks, mode } = await fetchMcqDecksApi(targetMode);
        setDecks(loadedDecks);
        setBackendMode(mode);
        setErrorMsg(null);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Failed to load MCQ sets.');
      } finally {
        setLoading(false);
      }
    },
    [backendMode]
  );

  useEffect(() => {
    void refreshDecks();
  }, [refreshDecks]);

  // Derived subject list from workspace.mcqSubjects, workspace.subjects, decks, and folders
  const allSubjects = useMemo(() => {
    const set = new Set<string>(['General']);
    (workspace.mcqSubjects || []).forEach((s) => {
      if (s?.trim()) set.add(s.trim());
    });
    workspace.subjects.forEach((s) => {
      if (s.name?.trim()) set.add(s.name.trim());
    });
    decks.forEach((d) => {
      if (d.subject?.trim()) set.add(d.subject.trim());
    });
    (workspace.mcqFolders || []).forEach((f) => {
      if (f.subject?.trim()) set.add(f.subject.trim());
    });
    return Array.from(set).sort((a, b) => {
      if (a === 'General') return 1;
      if (b === 'General') return -1;
      return a.localeCompare(b);
    });
  }, [workspace.mcqSubjects, workspace.subjects, workspace.mcqFolders, decks]);

  // Helper to register a subject in workspace state immediately
  const ensureSubjectRegistered = useCallback(
    (rawName: string) => {
      const clean = rawName.trim();
      if (!clean || clean === 'General') return;
      onUpdateWorkspace((prev) => {
        if ((prev.mcqSubjects || []).some((s) => s.toLowerCase() === clean.toLowerCase())) {
          return prev;
        }
        return {
          ...prev,
          mcqSubjects: [...(prev.mcqSubjects || []), clean],
        };
      });
    },
    [onUpdateWorkspace]
  );

  // Parse preview cards and sub-deck structure from CSV / pasted text
  const csvParsed = useMemo(() => {
    if (!csvText.trim()) {
      return {
        cards: [],
        sections: [],
        groups: [],
        folders: [],
        hasSubDecks: false,
      };
    }
    const res = parseQuizInputText(csvText);
    const secMap = new Map<string, number>();
    res.cards.forEach((c) => {
      const s = c.section || 'General';
      secMap.set(s, (secMap.get(s) || 0) + 1);
    });
    const sections = Array.from(secMap.entries()).map(([name, count]) => ({ name, count }));
    const plan = groupImportedMcqDecks({
      cards: res.cards,
      defaultSubject: importSubject,
      importTitle,
    });
    return {
      cards: res.cards,
      sections,
      groups: plan.groups,
      folders: plan.distinctFolders,
      hasSubDecks: plan.hasSubDecks,
    };
  }, [csvText, importSubject, importTitle]);

  // Resolve valid dedicated subject (never 'ALL')
  const effectiveSubjectFilter = useMemo(() => {
    if (allSubjects.includes(activeSubjectFilter)) return activeSubjectFilter;
    return allSubjects.find((s) => s !== 'General') || allSubjects[0] || 'General';
  }, [allSubjects, activeSubjectFilter]);

  useEffect(() => {
    if (activeSubjectFilter !== effectiveSubjectFilter) {
      setActiveSubjectFilter(effectiveSubjectFilter);
    }
  }, [activeSubjectFilter, effectiveSubjectFilter]);

  // Filtered decks by active subject and search
  const filteredDecks = useMemo(() => {
    let list = decks.filter(
      (d) => ((d.subject || 'General').trim() || 'General') === effectiveSubjectFilter
    );
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase().trim();
      list = list.filter(
        (d) =>
          d.title.toLowerCase().includes(q) ||
          (d.subject || '').toLowerCase().includes(q) ||
          d.sections.some((s) => s.name.toLowerCase().includes(q))
      );
    }
    return list;
  }, [decks, effectiveSubjectFilter, searchQuery]);

  // Dedicated group for the active subject with its folders and unfoldered decks
  const subjectGroups = useMemo(() => {
    const subject = effectiveSubjectFilter;
    const subjectDecks = filteredDecks;
    const subjectFolders = (workspace.mcqFolders || []).filter(
      (f) => ((f.subject || 'General').trim() || 'General') === subject
    );

    const folderGroups = subjectFolders.map((folder) => {
      const folderDecks = subjectDecks.filter((d) => (folder.deckIds || []).includes(d.id));
      const totalCards = folderDecks.reduce((sum, d) => sum + d.cardCount, 0);
      return {
        folder,
        decks: folderDecks,
        totalCards,
      };
    });

    const folderedDeckIdSet = new Set(subjectFolders.flatMap((f) => f.deckIds || []));
    const unfolderedDecks = subjectDecks.filter((d) => !folderedDeckIdSet.has(d.id));
    const totalSubjectCards = subjectDecks.reduce((sum, d) => sum + d.cardCount, 0);

    return [
      {
        subject,
        folderGroups,
        unfolderedDecks,
        totalDecks: subjectDecks.length,
        totalCards: totalSubjectCards,
        isEmpty: subjectDecks.length === 0 && subjectFolders.length === 0,
      },
    ];
  }, [effectiveSubjectFilter, filteredDecks, workspace.mcqFolders]);

  // Total selected card count
  const selectedCardsCount = useMemo(() => {
    const set = new Set(selectedDeckIds);
    return decks.filter((d) => set.has(d.id)).reduce((sum, d) => sum + d.cardCount, 0);
  }, [selectedDeckIds, decks]);

  // Helper: Toggle folder collapse
  const toggleFolderCollapse = (folderId: string) => {
    setCollapsedFolders((prev) => {
      const next = new Set(prev);
      if (next.has(folderId)) next.delete(folderId);
      else next.add(folderId);
      return next;
    });
  };

  // Helper: Select / unselect all in subject
  const handleToggleSelectSubject = (subject: string) => {
    const subjectDeckIds = decks
      .filter((d) => ((d.subject || 'General').trim() || 'General') === subject)
      .map((d) => d.id);
    const allSelected = subjectDeckIds.length > 0 && subjectDeckIds.every((id) => selectedDeckIds.includes(id));
    if (allSelected) {
      setSelectedDeckIds((prev) => prev.filter((id) => !subjectDeckIds.includes(id)));
    } else {
      setSelectedDeckIds((prev) => Array.from(new Set([...prev, ...subjectDeckIds])));
    }
  };

  // Helper: Select / unselect folder
  const handleToggleSelectFolder = (folderDeckIds: string[]) => {
    const allSelected = folderDeckIds.length > 0 && folderDeckIds.every((id) => selectedDeckIds.includes(id));
    if (allSelected) {
      setSelectedDeckIds((prev) => prev.filter((id) => !folderDeckIds.includes(id)));
    } else {
      setSelectedDeckIds((prev) => Array.from(new Set([...prev, ...folderDeckIds])));
    }
  };

  // Launch Transport
  const handleLaunchDecks = (deckIds: string[], gameMode: 'classic' | 'monster-brawl' = 'classic', subject?: string) => {
    if (!deckIds.length) {
      setErrorMsg('No Multiple Choice sets selected to play.');
      return;
    }
    onLaunchToLiveQuiz({
      deckIds,
      subject,
      gameMode,
      nonce: Date.now(),
    });
  };

  // Action: Add new custom Subject
  const handleCreateSubject = (e?: FormEvent) => {
    if (e) e.preventDefault();
    const clean = newSubjectName.trim();
    if (!clean) return;
    if (allSubjects.some((s) => s.toLowerCase() === clean.toLowerCase())) {
      setErrorMsg(`Subject "${clean}" already exists.`);
      return;
    }
    onUpdateWorkspace((prev) => ({
      ...prev,
      mcqSubjects: Array.from(new Set([...(prev.mcqSubjects || []), clean])),
    }));
    setActiveSubjectFilter(clean);
    setNewSubjectName('');
    setShowNewSubjectModal(false);
    setInfoMsg(`Created subject "${clean}".`);
  };

  // Action: Rename Subject
  const handleRenameSubject = async (oldName: string, newNameRaw: string) => {
    const newName = newNameRaw.trim() || 'General';
    if (!newName || newName === oldName) {
      setRenamingSubject(null);
      return;
    }
    const matchingDecks = decks.filter(
      (d) => ((d.subject || 'General').trim() || 'General') === oldName
    );
    try {
      let latestMode = backendMode;
      for (const d of matchingDecks) {
        latestMode = await updateMcqDeckMetaApi(latestMode, d.id, { subject: newName });
      }
      if (latestMode !== backendMode) setBackendMode(latestMode);
      onUpdateWorkspace((prev) => ({
        ...prev,
        mcqSubjects: (prev.mcqSubjects || []).map((s) => (s === oldName ? newName : s)),
        mcqFolders: (prev.mcqFolders || []).map((f) =>
          f.subject === oldName ? { ...f, subject: newName } : f
        ),
      }));
      await refreshDecks(latestMode);
      if (activeSubjectFilter === oldName) setActiveSubjectFilter(newName);
      setRenamingSubject(null);
      setInfoMsg(`Renamed subject "${oldName}" to "${newName}".`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to rename subject.');
    }
  };

  // Action: Delete custom empty subject
  const handleDeleteEmptySubject = (subjectName: string) => {
    onUpdateWorkspace((prev) => ({
      ...prev,
      mcqSubjects: (prev.mcqSubjects || []).filter((s) => s !== subjectName),
    }));
    if (effectiveSubjectFilter === subjectName) {
      const nextSubj = allSubjects.find((s) => s !== subjectName) || 'General';
      setActiveSubjectFilter(nextSubj);
    }
    setInfoMsg(`Removed empty subject "${subjectName}".`);
  };

  // Action: Save or Update Folder
  const handleSaveFolder = (e: FormEvent) => {
    e.preventDefault();
    const cleanName = folderFormName.trim();
    if (!cleanName) {
      setErrorMsg('Folder name cannot be empty.');
      return;
    }
    const targetSubject = folderFormSubject.trim() || 'General';
    if (editingFolderId) {
      onUpdateWorkspace((prev) => ({
        ...prev,
        mcqFolders: (prev.mcqFolders || []).map((f) =>
          f.id === editingFolderId
            ? { ...f, name: cleanName, subject: targetSubject, deckIds: folderFormDeckIds }
            : f
        ),
      }));
      setInfoMsg(`Updated folder "${cleanName}".`);
    } else {
      const newFolder: McqFolderGroup = {
        id: makeId('mfol'),
        name: cleanName,
        subject: targetSubject,
        deckIds: folderFormDeckIds,
        createdAt: new Date().toISOString(),
      };
      onUpdateWorkspace((prev) => ({
        ...prev,
        mcqFolders: [...(prev.mcqFolders || []), newFolder],
      }));
      setInfoMsg(`Created folder "${cleanName}" in ${targetSubject}.`);
    }
    setShowFolderModal(false);
    setEditingFolderId(null);
    setFolderFormName('');
    setFolderFormDeckIds([]);
  };

  // Action: Delete Folder
  const handleDeleteFolder = (folderId: string) => {
    onUpdateWorkspace((prev) => ({
      ...prev,
      mcqFolders: (prev.mcqFolders || []).filter((f) => f.id !== folderId),
    }));
    setConfirmDeleteFolderId(null);
    setInfoMsg('Folder removed (MCQ sets kept).');
  };

  // Action: Remove deck from folder
  const handleRemoveDeckFromFolder = (folderId: string, deckId: string) => {
    onUpdateWorkspace((prev) => ({
      ...prev,
      mcqFolders: (prev.mcqFolders || []).map((f) =>
        f.id === folderId
          ? { ...f, deckIds: (f.deckIds || []).filter((id) => id !== deckId) }
          : f
      ),
    }));
  };

  // Action: Move deck to Subject / Folder
  const handleMoveDeck = async (deckId: string, newSubject: string, newFolderId?: string) => {
    const cleanSubject = newSubject.trim() || 'General';
    try {
      const nextMode = await updateMcqDeckMetaApi(backendMode, deckId, { subject: cleanSubject });
      if (nextMode !== backendMode) setBackendMode(nextMode);
      ensureSubjectRegistered(cleanSubject);
      onUpdateWorkspace((prev) => ({
        ...prev,
        mcqFolders: (prev.mcqFolders || []).map((f) => {
          const folderSubj = (f.subject || 'General').trim() || 'General';
          if (newFolderId && f.id === newFolderId && folderSubj === cleanSubject) {
            const ids = f.deckIds || [];
            return ids.includes(deckId) ? f : { ...f, deckIds: [...ids, deckId] };
          }
          if (newFolderId !== undefined || folderSubj !== cleanSubject) {
            return { ...f, deckIds: (f.deckIds || []).filter((id) => id !== deckId) };
          }
          return f;
        }),
      }));
      setDecks((prev) =>
        prev.map((d) => (d.id === deckId ? { ...d, subject: cleanSubject } : d))
      );
      setSelectedDeckIds((prev) => prev.filter((id) => id !== deckId));
      await refreshDecks(nextMode);
      setMovingDeckId(null);
      setQuickMoveFolderId('');
      setInfoMsg(`Moved set to ${cleanSubject}.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not move set.');
    }
  };

  const [quizSidebarCollapsed, setQuizSidebarCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('studydeck_quiz_sidebar_collapsed') === '1';
    } catch {
      return false;
    }
  });
  const toggleQuizSidebar = () => {
    setQuizSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('studydeck_quiz_sidebar_collapsed', next ? '1' : '0');
      } catch {
        // ignore
      }
      return next;
    });
  };

  const [quizDragItem, setQuizDragItem] = useState<
    | { type: 'deck'; deckId: string; subject: string }
    | { type: 'folder'; folderId: string; subject: string }
    | null
  >(null);
  const [quizDropTarget, setQuizDropTarget] = useState<string | null>(null);

  const handleAssignDeckToFolderFast = (
    deckId: string,
    sourceSubject: string,
    targetSubject: string,
    targetFolderId: string
  ) => {
    const cleanSource = (sourceSubject || 'General').trim() || 'General';
    const cleanTarget = (targetSubject || 'General').trim() || 'General';
    if (cleanSource !== cleanTarget) {
      void handleMoveDeck(deckId, cleanTarget, targetFolderId);
      return;
    }
    const targetFolder = targetFolderId
      ? (workspace.mcqFolders || []).find((f) => f.id === targetFolderId)
      : undefined;
    onUpdateWorkspace((prev) => ({
      ...prev,
      mcqFolders: (prev.mcqFolders || []).map((f) => {
        const folderSubj = (f.subject || 'General').trim() || 'General';
        if (folderSubj !== cleanTarget) return f;
        const without = (f.deckIds || []).filter((id) => id !== deckId);
        if (targetFolderId && f.id === targetFolderId) {
          return { ...f, deckIds: [...without, deckId] };
        }
        return { ...f, deckIds: without };
      }),
    }));
    setInfoMsg(
      targetFolder
        ? `Moved set into folder "${targetFolder.name}".`
        : 'Removed set from folder.'
    );
  };

  const handleMoveFolderToSubject = async (folderId: string, targetSubject: string) => {
    const cleanTarget = targetSubject.trim() || 'General';
    const folder = (workspace.mcqFolders || []).find((f) => f.id === folderId);
    if (!folder) return;
    const currentSubj = (folder.subject || 'General').trim() || 'General';
    if (currentSubj === cleanTarget) return;
    const memberIds = folder.deckIds || [];
    try {
      let latestMode = backendMode;
      for (const id of memberIds) {
        latestMode = await updateMcqDeckMetaApi(latestMode, id, { subject: cleanTarget });
      }
      if (latestMode !== backendMode) setBackendMode(latestMode);
      ensureSubjectRegistered(cleanTarget);
      const memberSet = new Set(memberIds);
      onUpdateWorkspace((prev) => ({
        ...prev,
        mcqFolders: (prev.mcqFolders || []).map((f) => {
          if (f.id === folderId) {
            return { ...f, subject: cleanTarget };
          }
          return { ...f, deckIds: (f.deckIds || []).filter((id) => !memberSet.has(id)) };
        }),
      }));
      setDecks((prev) =>
        prev.map((d) => (memberSet.has(d.id) ? { ...d, subject: cleanTarget } : d))
      );
      setSelectedDeckIds((prev) => prev.filter((id) => !memberSet.has(id)));
      await refreshDecks(latestMode);
      setInfoMsg(`Moved folder "${folder.name}" to ${cleanTarget}.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not move folder.');
    }
  };

  const handleReorderMcqFolder = (sourceFolderId: string, targetFolderId: string) => {
    if (!sourceFolderId || !targetFolderId || sourceFolderId === targetFolderId) return;
    onUpdateWorkspace((prev) => {
      const list = [...(prev.mcqFolders || [])];
      const fromIdx = list.findIndex((f) => f.id === sourceFolderId);
      const toIdx = list.findIndex((f) => f.id === targetFolderId);
      if (fromIdx === -1 || toIdx === -1) return prev;
      const [moved] = list.splice(fromIdx, 1);
      list.splice(toIdx, 0, moved);
      return {
        ...prev,
        mcqFolders: list,
      };
    });
  };

  // Action: Bulk Move
  const handleBulkMove = async () => {
    if (!selectedDeckIds.length) return;
    const cleanSubject = bulkTargetSubject.trim();
    const targetFolder = bulkTargetFolderId
      ? (workspace.mcqFolders || []).find((f) => f.id === bulkTargetFolderId)
      : undefined;
    const resolvedSubject =
      cleanSubject || (targetFolder ? (targetFolder.subject || 'General').trim() || 'General' : '');
    if (!resolvedSubject && !bulkTargetFolderId) {
      setErrorMsg('Choose a destination Subject or Folder.');
      return;
    }
    try {
      const movedIds = new Set(selectedDeckIds);
      let latestMode = backendMode;
      if (resolvedSubject) {
        ensureSubjectRegistered(resolvedSubject);
        for (const id of selectedDeckIds) {
          latestMode = await updateMcqDeckMetaApi(latestMode, id, { subject: resolvedSubject });
        }
        if (latestMode !== backendMode) setBackendMode(latestMode);
        setDecks((prev) =>
          prev.map((d) => (movedIds.has(d.id) ? { ...d, subject: resolvedSubject } : d))
        );
      }
      onUpdateWorkspace((prev) => ({
        ...prev,
        mcqFolders: (prev.mcqFolders || []).map((f) => {
          const folderSubj = (f.subject || 'General').trim() || 'General';
          if (bulkTargetFolderId && f.id === bulkTargetFolderId) {
            const combined = Array.from(new Set([...(f.deckIds || []), ...selectedDeckIds]));
            return { ...f, deckIds: combined };
          }
          if (bulkTargetFolderId || (resolvedSubject && folderSubj !== resolvedSubject)) {
            return {
              ...f,
              deckIds: (f.deckIds || []).filter((id) => !movedIds.has(id)),
            };
          }
          return f;
        }),
      }));
      await refreshDecks(latestMode);
      setSelectedDeckIds([]);
      setBulkTargetSubject('');
      setBulkTargetFolderId('');
      setInfoMsg(
        resolvedSubject
          ? `Moved ${movedIds.size} set${movedIds.size === 1 ? '' : 's'} to ${resolvedSubject}.`
          : `Updated ${movedIds.size} sets.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Bulk move failed.');
    }
  };

  // Action: Bulk Delete
  const handleBulkDelete = async () => {
    if (!selectedDeckIds.length) return;
    try {
      let latestMode = backendMode;
      for (const id of selectedDeckIds) {
        latestMode = await deleteMcqDeckApi(latestMode, id);
      }
      if (latestMode !== backendMode) setBackendMode(latestMode);
      // Remove from any folders
      onUpdateWorkspace((prev) => ({
        ...prev,
        mcqFolders: (prev.mcqFolders || []).map((f) => ({
          ...f,
          deckIds: (f.deckIds || []).filter((id) => !selectedDeckIds.includes(id)),
        })),
      }));
      await refreshDecks(latestMode);
      setSelectedDeckIds([]);
      setConfirmBulkDelete(false);
      setInfoMsg('Deleted selected sets.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Bulk delete failed.');
    }
  };

  // Action: Single Delete
  const handleDeleteDeck = async (id: string) => {
    try {
      const nextMode = await deleteMcqDeckApi(backendMode, id);
      if (nextMode !== backendMode) setBackendMode(nextMode);
      onUpdateWorkspace((prev) => ({
        ...prev,
        mcqFolders: (prev.mcqFolders || []).map((f) => ({
          ...f,
          deckIds: (f.deckIds || []).filter((did) => did !== id),
        })),
      }));
      setConfirmDeleteDeckId(null);
      setSelectedDeckIds((prev) => prev.filter((x) => x !== id));
      await refreshDecks(nextMode);
      setInfoMsg('Deleted set.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to delete set.');
    }
  };

  // Action: Bulk Merge
  const handleBulkMerge = async (e: FormEvent) => {
    e.preventDefault();
    if (selectedDeckIds.length < 2) return;
    const title = mergeTitle.trim();
    if (!title) {
      setErrorMsg('Enter a name for the merged set.');
      return;
    }
    setMerging(true);
    setErrorMsg(null);
    try {
      const allCards: Array<{ question: string; answer: string; section: string; options?: string[] }> = [];
      for (const id of selectedDeckIds) {
        const cards = await loadMcqDeckCardsApi(backendMode, id);
        cards.forEach((c) => {
          allCards.push({
            question: c.question,
            answer: c.answer,
            section: c.section || 'General',
            ...(c.options?.length ? { options: c.options } : {}),
          });
        });
      }
      if (!allCards.length) {
        setErrorMsg('Selected sets have no questions to merge.');
        return;
      }
      const targetSub = mergeSubject.trim() || 'General';
      let latestMode = backendMode;
      const { deck: newDeck, mode: savedMode } = await persistMcqDeckApi(latestMode, title, {
        subject: targetSub,
        cards: allCards,
      });
      latestMode = savedMode;

      if (mergeDeleteOriginals) {
        for (const id of selectedDeckIds) {
          latestMode = await deleteMcqDeckApi(latestMode, id);
        }
      }
      if (latestMode !== backendMode) setBackendMode(latestMode);

      await refreshDecks(latestMode);
      setSelectedDeckIds([newDeck.id]);
      setShowMergeModal(false);
      setMergeTitle('');
      setInfoMsg(`Merged ${allCards.length} questions into "${newDeck.title}".`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Merge failed.');
    } finally {
      setMerging(false);
    }
  };

  // Action: Add question in Visual Builder
  const handleAddBuilderQ = () => {
    const q = builderQ.trim();
    const opts = builderOpts.map((o) => o.trim()) as [string, string, string, string];
    if (!q) {
      setErrorMsg('Enter question prompt.');
      return;
    }
    if (opts.some((o) => !o)) {
      setErrorMsg('All 4 options (A, B, C, D) are required.');
      return;
    }
    setErrorMsg(null);
    setBuilderCards((prev) => [
      ...prev,
      {
        id: `bq_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        question: q,
        answer: opts[builderCorrectIdx] || opts[0],
        section: builderSection.trim() || 'General',
        options: opts,
      },
    ]);
    setBuilderQ('');
    setBuilderOpts(['', '', '', '']);
    setBuilderCorrectIdx(0);
  };

  // Action: Save set from Visual Builder
  const handleSaveBuilder = async (e: FormEvent) => {
    e.preventDefault();
    const title = builderTitle.trim();
    if (!title) {
      setErrorMsg('Enter a Set Name.');
      return;
    }
    let cards = [...builderCards];
    if (builderQ.trim() && builderOpts.every((o) => o.trim())) {
      cards.push({
        id: `bq_last`,
        question: builderQ.trim(),
        answer: builderOpts[builderCorrectIdx] || builderOpts[0],
        section: builderSection.trim() || 'General',
        options: builderOpts,
      });
    }
    if (!cards.length) {
      setErrorMsg('Add at least 1 question.');
      return;
    }
    setSavingDeck(true);
    setErrorMsg(null);
    try {
      const sub = builderSubject.trim() || 'General';
      const { deck: newDeck, mode: savedMode } = await persistMcqDeckApi(backendMode, title, {
        subject: sub,
        cards: cards.map((c) => ({
          question: c.question,
          answer: c.answer,
          section: c.section,
          options: c.options,
        })),
      });
      if (savedMode !== backendMode) setBackendMode(savedMode);
      let syncedCount = 0;
      onUpdateWorkspace((prev) => {
        const res = syncMcqToFlashcards(prev, {
          subjectName: sub,
          deckTitle: title,
          cards: cards.map((c) => ({ question: c.question, answer: c.answer })),
        });
        syncedCount = res.addedCount;
        return res.workspace;
      });
      await refreshDecks(savedMode);
      setShowCreator(false);
      setBuilderTitle('');
      setBuilderCards([]);
      setBuilderQ('');
      setBuilderOpts(['', '', '', '']);
      setInfoActionTab('flashcards');
      setInfoMsg(
        `Saved "${newDeck.title}" (${newDeck.cardCount} questions)${
          syncedCount > 0 ? ` + synced ${syncedCount} Flashcard${syncedCount === 1 ? '' : 's'}` : ''
        }.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Save failed.');
    } finally {
      setSavingDeck(false);
    }
  };

  // Action: Save set(s) from Paste / CSV (splits sub-decks automatically; Title becomes Folder)
  const handleSavePaste = async (e: FormEvent) => {
    e.preventDefault();
    if (!csvParsed.cards.length) {
      setErrorMsg('Paste questions or upload a CSV first.');
      return;
    }
    const title = importTitle.trim();
    const defaultSub = importSubject.trim() || 'General';
    const plan = groupImportedMcqDecks({
      cards: csvParsed.cards,
      defaultSubject: defaultSub,
      importTitle: title,
    });
    if (!title && !plan.hasSubDecks && plan.distinctFolders.length === 0) {
      setErrorMsg('Enter a Set Title (or include Section / Folder sub-decks in your import).');
      return;
    }

    setSavingDeck(true);
    setErrorMsg(null);
    try {
      let savedMode = backendMode;
      const savedDecks: Array<{
        id: string;
        title: string;
        subject: string;
        folder: string;
        cardCount: number;
        cards: typeof plan.groups[number]['cards'];
      }> = [];

      const results = await Promise.all(
        plan.groups.map(async (g) => {
          const res = await persistMcqDeckApi(
            backendMode,
            g.title,
            {
              subject: g.subject,
              ...(plan.groups.length === 1 && csvText ? { rawText: csvText } : {}),
              cards: g.cards.map((c) => ({
                question: c.question,
                answer: c.answer,
                section:
                  (c.section && c.section !== 'General' ? c.section : '') ||
                  g.title ||
                  'General',
                ...(c.options?.length ? { options: c.options } : {}),
                ...(typeof c.correctIndex === 'number' ? { correctIndex: c.correctIndex } : {}),
              })),
            },
            { suppressEvent: true }
          );
          return { ...g, deck: res.deck, mode: res.mode };
        })
      );

      for (const r of results) {
        savedMode = r.mode;
        savedDecks.push({
          id: r.deck.id,
          title: r.deck.title,
          subject: r.subject,
          folder: r.folder,
          cardCount: r.deck.cardCount,
          cards: r.cards,
        });
      }
      if (savedMode !== backendMode) setBackendMode(savedMode);
      notifyMcqDecksUpdated();

      let syncedCount = 0;
      const nowIso = new Date().toISOString();
      onUpdateWorkspace((prev) => {
        let nextWorkspace = prev;
        let nextDeckGroups = [...(prev.deckGroups || [])];
        let nextMcqFolders = [...(prev.mcqFolders || [])];
        const touchedSubjects = new Set<string>();

        for (const sd of savedDecks) {
          touchedSubjects.add(sd.subject);
          const res = syncMcqToFlashcards(nextWorkspace, {
            subjectName: sd.subject,
            deckTitle: sd.title,
            cards: sd.cards.map((c) => ({
              question: c.question,
              answer: c.answer,
              options: c.options,
              correctIndex: c.correctIndex,
            })),
          });
          syncedCount += res.addedCount;
          nextWorkspace = res.workspace;

          if (sd.folder) {
            const existingFcGroup = nextDeckGroups.find(
              (g) =>
                g.subjectId === res.subjectId &&
                (g.name || '').trim().toLowerCase() === sd.folder.toLowerCase()
            );
            if (existingFcGroup) {
              if (!existingFcGroup.sectionNames.some((n) => n.trim().toLowerCase() === sd.title.toLowerCase())) {
                nextDeckGroups = nextDeckGroups.map((g) =>
                  g.id === existingFcGroup.id
                    ? { ...g, sectionNames: [...g.sectionNames, sd.title] }
                    : g
                );
              }
            } else {
              nextDeckGroups.push({
                id: makeId('grp'),
                name: sd.folder,
                subjectId: res.subjectId,
                sectionNames: [sd.title],
                createdAt: nowIso,
              });
            }

            const existingMcqFol = nextMcqFolders.find(
              (f) =>
                ((f.subject || 'General').trim() || 'General').toLowerCase() === sd.subject.toLowerCase() &&
                (f.name || '').trim().toLowerCase() === sd.folder.toLowerCase()
            );
            if (existingMcqFol) {
              nextMcqFolders = nextMcqFolders.map((f) =>
                f.id === existingMcqFol.id
                  ? { ...f, deckIds: Array.from(new Set([...(f.deckIds || []), sd.id])) }
                  : f
              );
            } else {
              nextMcqFolders.push({
                id: makeId('mcq_fol'),
                name: sd.folder,
                subject: sd.subject,
                deckIds: [sd.id],
                createdAt: nowIso,
              });
            }
          }
        }

        const existingMcqSubsLower = new Set((nextWorkspace.mcqSubjects || []).map((s) => s.toLowerCase()));
        const addedMcqSubs = Array.from(touchedSubjects).filter(
          (n) => n !== 'General' && !existingMcqSubsLower.has(n.toLowerCase())
        );

        return {
          ...nextWorkspace,
          deckGroups: nextDeckGroups,
          mcqFolders: nextMcqFolders,
          ...(addedMcqSubs.length
            ? { mcqSubjects: [...(nextWorkspace.mcqSubjects || []), ...addedMcqSubs] }
            : {}),
          updatedAt: nowIso,
        };
      });

      await refreshDecks(savedMode);
      setShowCreator(false);
      setImportTitle('');
      setCsvText('');
      setInfoActionTab('flashcards');
      const totalQs = savedDecks.reduce((acc, d) => acc + d.cardCount, 0);
      setInfoMsg(
        savedDecks.length === 1
          ? `Saved "${savedDecks[0].title}" (${totalQs} questions)${
              syncedCount > 0 ? ` + synced ${syncedCount} Flashcard${syncedCount === 1 ? '' : 's'}` : ''
            }.`
          : `Saved ${savedDecks.length} sub-decks (${totalQs} questions)${
              plan.distinctFolders.length > 0 ? ` in ${plan.distinctFolders.length} folder(s)` : ''
            }${syncedCount > 0 ? ` + synced ${syncedCount} Flashcards` : ''}.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Import failed.');
    } finally {
      setSavingDeck(false);
    }
  };

  // Action: File upload for CSV
  const handleCsvFileUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      setCsvText(text);
      if (!importTitle.trim()) {
        setImportTitle(file.name.replace(/\.[^.]+$/, ''));
      }
      setErrorMsg(null);
    } catch {
      setErrorMsg('Could not read the selected CSV file.');
    }
  };

  // Action: Open inline editor for a deck
  const handleOpenEditDeck = async (deck: QuizDeckSummary) => {
    setLoadingEditDeck(true);
    setEditingDeckId(deck.id);
    setEditingDeckTitle(deck.title);
    setEditingDeckSubject(deck.subject || 'General');
    setErrorMsg(null);
    try {
      const cards = await loadMcqDeckCardsApi(backendMode, deck.id);
      setEditingDeckCards(
        cards.map((c, idx) => {
          const opts = Array.isArray(c.options) && c.options.length > 0 ? [...c.options] : [c.answer];
          while (opts.length < 4) opts.push('');
          const resolvedIdx =
            typeof c.correctIndex === 'number' &&
            Number.isInteger(c.correctIndex) &&
            c.correctIndex >= 0 &&
            c.correctIndex < opts.length
              ? c.correctIndex
              : Math.max(0, opts.findIndex((o) => o === c.answer));
          return {
            id: c.id || `mc_${idx}_${Date.now().toString(36)}`,
            question: c.question,
            answer: opts[resolvedIdx] || c.answer,
            section: c.section || 'General',
            options: opts,
            correctIndex: resolvedIdx,
          };
        })
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not load deck questions.');
      setEditingDeckId(null);
    } finally {
      setLoadingEditDeck(false);
    }
  };

  // Action: Save inline edited deck
  const handleSaveEditDeck = async () => {
    if (!editingDeckId) return;
    const title = editingDeckTitle.trim();
    if (!title) {
      setErrorMsg('Set title cannot be empty.');
      return;
    }
    const validCards = editingDeckCards
      .map((c) => {
        const indexed = c.options
          .map((o, idx) => ({ text: o.trim(), idx }))
          .filter((x) => Boolean(x.text));
        const cleanOpts = indexed.map((x) => x.text);
        const newCorrectIdx = Math.max(
          0,
          indexed.findIndex((x) => x.idx === c.correctIndex)
        );
        const ans =
          cleanOpts.length >= 2
            ? cleanOpts[newCorrectIdx] || cleanOpts[0]
            : c.answer.trim() || cleanOpts[0] || '';
        return {
          question: c.question.trim(),
          answer: ans,
          section: c.section.trim() || 'General',
          ...(cleanOpts.length >= 2 ? { options: cleanOpts, correctIndex: newCorrectIdx } : {}),
        };
      })
      .filter((c) => c.question && c.answer);

    if (!validCards.length) {
      setErrorMsg('Must have at least one valid question with an answer.');
      return;
    }

    setSavingEditDeck(true);
    setErrorMsg(null);
    try {
      const deckId = editingDeckId;
      const targetSub = editingDeckSubject.trim() || 'General';
      const { deck: updatedDeck, mode: savedMode } = await updateMcqDeckFullApi(backendMode, deckId, {
        title,
        subject: targetSub,
        cards: validCards,
      });
      if (savedMode !== backendMode) setBackendMode(savedMode);

      let syncedCount = 0;
      onUpdateWorkspace((prev) => {
        const synced = syncMcqToFlashcards(prev, {
          subjectName: targetSub,
          deckTitle: title,
          cards: validCards.map((c) => ({
            question: c.question,
            answer: c.answer,
            options: c.options,
            correctIndex: c.correctIndex,
          })),
        });
        syncedCount = synced.addedCount;
        return synced.workspace;
      });

      await refreshDecks(savedMode);
      setEditingDeckId(null);
      setInfoMsg(
        `Saved updates to "${updatedDeck?.title || title}" (${updatedDeck?.cardCount ?? validCards.length} questions)${
          syncedCount > 0 ? ` + synced ${syncedCount} new Flashcard${syncedCount === 1 ? '' : 's'}` : ''
        }.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save changes.');
    } finally {
      setSavingEditDeck(false);
    }
  };

  // Flashcard deck groups available to import into MCQ sets
  const flashcardDeckGroups = useMemo(() => {
    const subjById = new Map(workspace.subjects.map((s) => [s.id, s]));
    const map = new Map<
      string,
      {
        key: string;
        subjectId: string;
        subjectName: string;
        subjectColor: string;
        sectionName: string;
        cards: StudyFlashcard[];
      }
    >();
    for (const c of workspace.flashcards) {
      const subj = subjById.get(c.subjectId);
      const subjectName = subj?.name?.trim() || 'General';
      const subjectColor = subj?.color || '#3b82f6';
      const sectionName = (c.sectionName || 'General').trim() || 'General';
      const key = `${c.subjectId}::${sectionName}`;
      const existing = map.get(key);
      if (existing) {
        existing.cards.push(c);
      } else {
        map.set(key, {
          key,
          subjectId: c.subjectId,
          subjectName,
          subjectColor,
          sectionName,
          cards: [c],
        });
      }
    }
    const q = fcImportSearch.trim().toLowerCase();
    return Array.from(map.values())
      .filter(
        (g) =>
          !q ||
          g.sectionName.toLowerCase().includes(q) ||
          g.subjectName.toLowerCase().includes(q)
      )
      .sort((a, b) => {
        const aMatch = a.subjectName.toLowerCase() === effectiveSubjectFilter.toLowerCase() ? 0 : 1;
        const bMatch = b.subjectName.toLowerCase() === effectiveSubjectFilter.toLowerCase() ? 0 : 1;
        if (aMatch !== bMatch) return aMatch - bMatch;
        return a.subjectName.localeCompare(b.subjectName) || a.sectionName.localeCompare(b.sectionName);
      });
  }, [workspace.flashcards, workspace.subjects, fcImportSearch, effectiveSubjectFilter]);

  // Convert an MCQ Set -> Flashcards deck (1-click sync)
  const handleConvertMcqDeckToFlashcards = async (deck: QuizDeckSummary) => {
    setConvertingDeckId(deck.id);
    setErrorMsg(null);
    setInfoActionTab(null);
    try {
      const cards = await loadMcqDeckCardsApi(backendMode, deck.id);
      if (!cards.length) {
        setErrorMsg(`"${deck.title}" has no questions to convert.`);
        return;
      }

      const deckSubjName = (deck.subject || 'General').trim() || 'General';
      const deckSection = deck.title.trim() || 'Imported Quiz';
      let addedCount = 0;

      onUpdateWorkspace((prev) => {
        const nowIso = new Date().toISOString();
        const nowTs = Date.now();
        let targetSubj = prev.subjects.find(
          (s) => s.name.trim().toLowerCase() === deckSubjName.toLowerCase()
        );
        const nextSubjects = [...prev.subjects];
        if (!targetSubj) {
          const palette = ['#2563eb', '#16a34a', '#9333ea', '#d97706', '#e11d48', '#0891b2'];
          targetSubj = {
            id: makeId('sub'),
            name: deckSubjName,
            examBoard: '',
            color: palette[nextSubjects.length % palette.length],
            examDate: '',
            weight: 2,
            createdAt: nowIso,
          };
          nextSubjects.push(targetSubj);
        }

        const existingKeys = new Set(
          prev.flashcards
            .filter(
              (fc) =>
                fc.subjectId === targetSubj!.id &&
                (fc.sectionName || 'General').trim().toLowerCase() === deckSection.toLowerCase()
            )
            .map((fc) => `${fc.q.trim().toLowerCase()}|||${fc.a.trim().toLowerCase()}`)
        );

        const created: StudyFlashcard[] = [];
        for (const c of cards) {
          const q = String(c.question || '').trim();
          const a = String(c.answer || '').trim();
          if (!q || !a) continue;
          const dupKey = `${q.toLowerCase()}|||${a.toLowerCase()}`;
          if (existingKeys.has(dupKey)) continue;
          existingKeys.add(dupKey);
          created.push({
            id: makeId('fc'),
            subjectId: targetSubj.id,
            sectionName: deckSection,
            q,
            a,
            box: 1,
            dueAt: nowTs,
            flagged: false,
            createdAt: nowIso,
          });
        }
        addedCount = created.length;

        if (!created.length) return prev;
        return {
          ...prev,
          subjects: nextSubjects,
          flashcards: [...created, ...prev.flashcards],
        };
      });

      setInfoActionTab('flashcards');
      setInfoMsg(
        addedCount > 0
          ? `Sent ${addedCount} card${addedCount === 1 ? '' : 's'} from "${deck.title}" to Flashcards (${deckSubjName}).`
          : `All questions from "${deck.title}" are already in Flashcards (${deckSubjName}).`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to send set to Flashcards.');
    } finally {
      setConvertingDeckId(null);
    }
  };

  // Import a Flashcards deck -> MCQ Set using user's BYOK AI key
  const handleImportFlashcardDeckToMcq = async (group: {
    key: string;
    subjectName: string;
    sectionName: string;
    cards: StudyFlashcard[];
  }) => {
    const valid = group.cards.filter((c) => c.q.trim() && c.a.trim());
    if (!valid.length) return;
    setImportingFcKey(group.key);
    setErrorMsg(null);
    setInfoActionTab(null);
    try {
      const targetSub = group.subjectName.trim() || effectiveSubjectFilter || 'General';
      ensureSubjectRegistered(targetSub);
      const { deck: newDeck, mode: savedMode, model } = await convertFlashcardsToMcqViaApi({
        deckTitle: group.sectionName,
        subjectName: targetSub,
        cards: valid,
        backendMode,
      });
      if (savedMode !== backendMode) setBackendMode(savedMode);
      await refreshDecks(savedMode);
      setActiveSubjectFilter(targetSub);
      setShowImportFcModal(false);
      setInfoMsg(
        `AI created MCQ set "${newDeck.title}" (${newDeck.cardCount} questions via ${model}) from Flashcards.`
      );
    } catch (err) {
      if (isByokRequiredError(err)) {
        setPendingFcGroup(group);
        setByokModalOpen(true);
      } else {
        setErrorMsg(err instanceof Error ? err.message : 'Failed to import Flashcards deck.');
      }
    } finally {
      setImportingFcKey(null);
    }
  };

  return (
    <div className="flex h-full flex-col overflow-y-auto bg-[var(--bg)] p-4 sm:p-6 lg:p-8">
      {/* Header & Main Actions */}
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4 border-b border-[var(--line)] pb-4">
        <div>
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h1 className="font-display text-2xl font-bold tracking-tight text-[var(--ink)]">
              Multiple Choice Decks
            </h1>
            <span className="font-mono-num text-xs font-medium text-[var(--mute)]">
              {decks.length} sets · {decks.reduce((sum, d) => sum + d.cardCount, 0)} questions ·{' '}
              {allSubjects.length} subjects
            </span>
          </div>
          <p className="mt-1 text-xs text-[var(--mute)]">
            Organize MCQ sets by Subject and Folder, edit question banks, and launch straight into Live Quiz or Monster Brawl.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setFcImportSearch('');
              setShowImportFcModal(true);
            }}
            title="Convert any Flashcard deck into an MCQ Quiz set"
            className="sd-btn px-3 py-1.5 text-xs whitespace-nowrap shrink-0"
          >
            <Layers className="h-3.5 w-3.5 text-[var(--e2)]" aria-hidden="true" />
            <span>From Flashcards</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigate('quiz')}
            className="sd-btn px-3 py-1.5 text-xs whitespace-nowrap shrink-0 text-[var(--e3)]"
          >
            <Gamepad2 className="h-4 w-4" aria-hidden="true" />
            <span>Open Live Quiz</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setFolderFormName('');
              setFolderFormSubject(effectiveSubjectFilter);
              setFolderFormDeckIds(
                selectedDeckIds.filter((id) => {
                  const d = decks.find((x) => x.id === id);
                  return ((d?.subject || 'General').trim() || 'General') === effectiveSubjectFilter;
                })
              );
              setEditingFolderId(null);
              setShowFolderModal(true);
            }}
            className="sd-btn px-3 py-1.5 text-xs whitespace-nowrap shrink-0"
          >
            <FolderPlus className="h-4 w-4 text-[var(--e3)]" aria-hidden="true" />
            <span>+ Folder</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setNewSubjectName('');
              setShowNewSubjectModal(true);
            }}
            className="sd-btn px-3 py-1.5 text-xs whitespace-nowrap shrink-0"
          >
            <Plus className="h-4 w-4 text-[var(--e2)]" aria-hidden="true" />
            <span>+ Subject</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setBuilderSubject(effectiveSubjectFilter);
              setImportSubject(effectiveSubjectFilter);
              setShowCreator((v) => !v);
            }}
            className="sd-btn-pri px-3.5 py-1.5 text-xs whitespace-nowrap shrink-0"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span>{showCreator ? 'Close Builder' : '+ New MCQ Set'}</span>
          </button>
        </div>
      </div>

      {/* Notifications */}
      {errorMsg && (
        <div className="mb-4 flex items-center justify-between rounded-xl border border-[var(--bad)]/40 bg-[var(--bad)]/10 px-4 py-2.5 text-xs text-[var(--bad)]">
          <div className="flex items-center gap-2">
            <XCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{errorMsg}</span>
          </div>
          <button type="button" onClick={() => setErrorMsg(null)} className="p-0.5 hover:opacity-75">
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      )}
      {infoMsg && (
        <div className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-[var(--ok)]/40 bg-[var(--ok)]/10 px-4 py-2.5 text-xs text-[var(--ok)]">
          <div className="flex flex-wrap items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{infoMsg}</span>
            {infoActionTab === 'flashcards' && (
              <button
                type="button"
                onClick={() => {
                  setInfoMsg(null);
                  setInfoActionTab(null);
                  onNavigate('flashcards');
                }}
                className="cursor-pointer font-semibold underline underline-offset-2 hover:opacity-80"
              >
                Open Flashcards →
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={() => {
              setInfoMsg(null);
              setInfoActionTab(null);
            }}
            className="p-0.5 hover:opacity-75"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Collapsible New MCQ Set Creator */}
      {showCreator && (
        <div className="sd-card mb-6 space-y-4 p-5">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--line)] pb-3">
            <div className="sd-seg">
              <button
                type="button"
                aria-pressed={creatorTab === 'builder'}
                onClick={() => setCreatorTab('builder')}
                className="sd-seg-btn text-xs"
              >
                Visual Question Builder
              </button>
              <button
                type="button"
                aria-pressed={creatorTab === 'paste'}
                onClick={() => setCreatorTab('paste')}
                className="sd-seg-btn text-xs"
              >
                Paste MCQ Text / CSV
              </button>
            </div>
            <button
              type="button"
              onClick={() => setShowCreator(false)}
              className="sd-btn px-2.5 py-1 text-xs"
            >
              Cancel
            </button>
          </div>

          {creatorTab === 'builder' ? (
            <form onSubmit={(e) => void handleSaveBuilder(e)} className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-3">
                <label className="block text-xs font-semibold text-[var(--mute)]">
                  Set Title *
                  <input
                    type="text"
                    value={builderTitle}
                    onChange={(e) => setBuilderTitle(e.target.value)}
                    placeholder="e.g. Cell Biology Practice"
                    className="sd-input mt-1 text-xs"
                  />
                </label>
                <div className="text-xs font-semibold text-[var(--mute)]">
                  <span>Subject</span>
                  <div className="mt-1">
                    <SubjectSelectField
                      value={builderSubject}
                      onChange={setBuilderSubject}
                      subjects={allSubjects}
                      onCreateSubject={ensureSubjectRegistered}
                    />
                  </div>
                </div>
                <label className="block text-xs font-semibold text-[var(--mute)]">
                  Section Tag
                  <input
                    type="text"
                    value={builderSection}
                    onChange={(e) => setBuilderSection(e.target.value)}
                    placeholder="General"
                    className="sd-input mt-1 text-xs"
                  />
                </label>
              </div>

              <div className="space-y-2 rounded-xl border border-[var(--line)] bg-[var(--bg)] p-3.5">
                <label className="block text-xs font-semibold text-[var(--mute)]">
                  Question Prompt
                  <input
                    type="text"
                    value={builderQ}
                    onChange={(e) => setBuilderQ(e.target.value)}
                    placeholder="Which organelle is the site of aerobic respiration?"
                    className="sd-input mt-1 text-xs"
                  />
                </label>
                <div className="grid gap-2 sm:grid-cols-2">
                  {([0, 1, 2, 3] as const).map((optIdx) => {
                    const isCorrect = builderCorrectIdx === optIdx;
                    return (
                      <div
                        key={optIdx}
                        className={`flex items-center gap-2 rounded-lg border p-2 ${
                          isCorrect
                            ? 'border-[var(--ok)] bg-[color-mix(in_srgb,var(--ok)_10%,var(--bg))]'
                            : 'border-[var(--line)] bg-[var(--card)]'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => setBuilderCorrectIdx(optIdx)}
                          title="Click to mark as correct answer"
                          className={`font-mono-num flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md border text-xs font-bold ${
                            isCorrect
                              ? 'border-[var(--ok)] bg-[var(--ok)] text-white'
                              : 'border-[var(--line)] bg-[var(--bg)] text-[var(--mute)]'
                          }`}
                        >
                          {String.fromCharCode(65 + optIdx)}
                        </button>
                        <input
                          type="text"
                          value={builderOpts[optIdx]}
                          onChange={(e) => {
                            const next = [...builderOpts] as [string, string, string, string];
                            next[optIdx] = e.target.value;
                            setBuilderOpts(next);
                          }}
                          placeholder={`Option ${String.fromCharCode(65 + optIdx)}${
                            isCorrect ? ' (Correct Answer)' : ''
                          }`}
                          className="min-w-0 flex-1 bg-transparent text-xs text-[var(--ink)] outline-none"
                        />
                      </div>
                    );
                  })}
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <span className="text-[11px] text-[var(--mute)]">
                    Click an option letter to set the correct answer.
                  </span>
                  <button
                    type="button"
                    onClick={handleAddBuilderQ}
                    className="sd-btn px-3 py-1.5 text-xs"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Queue Question ({builderCards.length} in set)</span>
                  </button>
                </div>
              </div>

              {builderCards.length > 0 && (
                <div className="max-h-48 space-y-1.5 overflow-y-auto pr-1">
                  {builderCards.map((c, idx) => (
                    <div
                      key={c.id}
                      className="flex items-center justify-between gap-2 rounded-lg border border-[var(--line)] bg-[var(--card)] px-3 py-2 text-xs"
                    >
                      <div className="min-w-0 flex-1 truncate">
                        <span className="font-mono-num mr-1 text-[var(--mute)]">{idx + 1}.</span>
                        <strong className="text-[var(--ink)]">{c.question}</strong>{' '}
                        <span className="text-[var(--ok)]">({c.answer})</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setBuilderCards((prev) => prev.filter((x) => x.id !== c.id))}
                        className="text-[var(--bad)] hover:underline"
                      >
                        Remove
                      </button>
                    </div>
                  ))}
                </div>
              )}

              <div className="flex justify-end gap-2">
                <button
                  type="submit"
                  disabled={savingDeck}
                  className="sd-btn-pri px-4 py-2 text-xs"
                >
                  <Database className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{savingDeck ? 'Saving…' : 'Save Multiple Choice Set'}</span>
                </button>
              </div>
            </form>
          ) : (
            <form onSubmit={(e) => void handleSavePaste(e)} className="space-y-3">
              <div className="flex flex-wrap items-center gap-1.5">
                <input
                  ref={csvFileRef}
                  type="file"
                  accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values,text/plain,application/vnd.ms-excel"
                  className="hidden"
                  onChange={(e) => void handleCsvFileUpload(e)}
                />
                <button
                  type="button"
                  onClick={() => csvFileRef.current?.click()}
                  className="sd-btn px-2.5 py-1.5 text-xs"
                >
                  <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Upload .csv / .txt</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (!importTitle.trim()) setImportTitle('Sample Biology MCQ');
                    setCsvText(SAMPLE_MCQ_TEXT);
                  }}
                  className="sd-btn px-2.5 py-1.5 text-xs"
                >
                  <ListChecks className="h-3.5 w-3.5 text-[var(--e3)]" aria-hidden="true" />
                  <span>Load Sample Text</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setCsvText(SAMPLE_MCQ_CSV);
                  }}
                  className="sd-btn px-2.5 py-1.5 text-xs"
                >
                  <FileSpreadsheet className="h-3.5 w-3.5 text-[var(--e2)]" aria-hidden="true" />
                  <span>Load Sample CSV</span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowFormatGuide((v) => !v)}
                  className="sd-btn px-2.5 py-1.5 text-xs"
                >
                  <HelpCircle className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Format Guide</span>
                </button>
              </div>

              {showFormatGuide && (
                <div className="grid gap-3 rounded-xl border border-[var(--line)] bg-[var(--bg)] p-3 text-[11px] sm:grid-cols-2">
                  <div>
                    <div className="font-bold text-[var(--ink)]">1. Text Blocks</div>
                    <pre className="font-mono-num mt-1 whitespace-pre-wrap text-[var(--mute)]">
{`Section: Biology
Q: Organelle producing ATP?
A) Ribosome
B) Mitochondrion *
C) Lysosome
D) Vacuole`}
                    </pre>
                  </div>
                  <div>
                    <div className="font-bold text-[var(--ink)]">2. CSV Hierarchy Columns</div>
                    <pre className="font-mono-num mt-1 whitespace-pre-wrap text-[var(--mute)]">
{`Question,A,B,C,D,Correct,Section
"ATP organelle?","Ribosome","Mitochondrion","Lysosome","Vacuole",B,"Science","Biology","Cell Biology"
"Unit of resistance?","Volt","Ampere","Ohm","Watt",C,"Science","Electricity"
"78% of air?","O2","N2","CO2","Ar",B,"Chemistry"`}
                    </pre>
                  </div>
                </div>
              )}

              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block text-xs font-semibold text-[var(--mute)]">
                  {csvParsed.hasSubDecks
                    ? 'Folder Title (contains sub-decks)'
                    : 'Set Title *'}
                  <input
                    type="text"
                    value={importTitle}
                    onChange={(e) => setImportTitle(e.target.value)}
                    placeholder={
                      csvParsed.hasSubDecks
                        ? 'Optional — becomes parent Folder for sub-decks'
                        : 'e.g. Plant Biology Practice'
                    }
                    className="sd-input mt-1 text-xs"
                  />
                </label>
                <div className="text-xs font-semibold text-[var(--mute)]">
                  <span>Subject</span>
                  <div className="mt-1">
                    <SubjectSelectField
                      value={importSubject}
                      onChange={setImportSubject}
                      subjects={allSubjects}
                      onCreateSubject={ensureSubjectRegistered}
                    />
                  </div>
                </div>
              </div>

              <label className="block text-xs font-semibold text-[var(--mute)]">
                Paste MCQ Text or CSV *
                <textarea
                  rows={6}
                  value={csvText}
                  onChange={(e) => setCsvText(e.target.value)}
                  placeholder="Paste text blocks with Q: and A) B) C) D) or CSV: Question,A,B,C,D,Correct,Section"
                  className="sd-input font-mono-num mt-1 text-xs leading-relaxed"
                />
              </label>

              {csvParsed.cards.length > 0 && (
                <div className="rounded-xl border border-[var(--line)] bg-[var(--bg)] p-3 text-xs">
                  <div className="font-bold text-[var(--ink)]">
                    Parsed: {csvParsed.cards.length} questions across{' '}
                    {csvParsed.groups.length > 1
                      ? `${csvParsed.groups.length} sub-decks`
                      : `${csvParsed.sections.length} section(s)`}
                    {csvParsed.folders.length > 0 ? ` · Folders: ${csvParsed.folders.join(', ')}` : ''}
                  </div>
                </div>
              )}

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={savingDeck}
                  className="sd-btn-pri px-4 py-2 text-xs"
                >
                  <Database className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{savingDeck ? 'Saving…' : 'Save Imported Set'}</span>
                </button>
              </div>
            </form>
          )}
        </div>
      )}

      {/* 2-Pane Subject Directory + Workspace */}
      {loading ? (
        <div className="flex h-40 items-center justify-center text-xs text-[var(--mute)]">
          <RefreshCw className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
          Loading Multiple Choice sets…
        </div>
      ) : (
        <div
          className={`grid items-start gap-6 transition-all ${
            quizSidebarCollapsed ? 'lg:grid-cols-[44px_1fr]' : 'lg:grid-cols-[248px_1fr]'
          }`}
        >
          {/* Left Subject Directory Rail (Collapsible + Drop Target) */}
          {quizSidebarCollapsed ? (
            <aside className="flex flex-row items-center gap-1.5 overflow-x-auto rounded-xl border border-[var(--line)] bg-[var(--card)] p-1.5 lg:sticky lg:top-4 lg:flex-col lg:overflow-visible">
              <button
                type="button"
                onClick={toggleQuizSidebar}
                title="Expand subjects sidebar"
                aria-label="Expand subjects sidebar"
                className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-[var(--mute)] transition-colors hover:bg-[var(--bg)] hover:text-[var(--ink)]"
              >
                <PanelLeftOpen className="h-4 w-4" aria-hidden="true" />
              </button>
              <div className="hidden h-px w-6 bg-[var(--line)] lg:block" />
              {allSubjects.map((subjName) => {
                const isActive = effectiveSubjectFilter === subjName;
                const dropKey = `subj:${subjName}`;
                const canDropHere = Boolean(quizDragItem && quizDragItem.subject !== subjName);
                const isDropOver = canDropHere && quizDropTarget === dropKey;
                return (
                  <button
                    key={subjName}
                    type="button"
                    title={subjName}
                    aria-label={subjName}
                    onClick={() => setActiveSubjectFilter(subjName)}
                    onDragOver={(e: DragEvent<HTMLButtonElement>) => {
                      if (!canDropHere) return;
                      e.preventDefault();
                      e.dataTransfer.dropEffect = 'move';
                      if (quizDropTarget !== dropKey) setQuizDropTarget(dropKey);
                    }}
                    onDragLeave={() => {
                      if (quizDropTarget === dropKey) setQuizDropTarget(null);
                    }}
                    onDrop={(e: DragEvent<HTMLButtonElement>) => {
                      e.preventDefault();
                      setQuizDropTarget(null);
                      if (!quizDragItem || quizDragItem.subject === subjName) return;
                      if (quizDragItem.type === 'deck') {
                        void handleMoveDeck(quizDragItem.deckId, subjName, '');
                      } else {
                        void handleMoveFolderToSubject(quizDragItem.folderId, subjName);
                      }
                      setQuizDragItem(null);
                    }}
                    className={`flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-[11px] font-bold transition-all ${
                      isDropOver
                        ? 'scale-110 bg-[color-mix(in_srgb,var(--e3)_15%,var(--card))] text-[var(--e3)] ring-2 ring-[var(--e3)]'
                        : isActive
                        ? 'bg-[var(--ink)] text-[var(--bg)]'
                        : 'text-[var(--ink)] hover:bg-[var(--bg)]'
                    }`}
                  >
                    {subjName.slice(0, 2).toUpperCase()}
                  </button>
                );
              })}
            </aside>
          ) : (
            <aside className="rounded-xl border border-[var(--line)] bg-[var(--card)] p-3 lg:sticky lg:top-4">
              <div className="mb-2 flex items-center justify-between px-1.5">
                <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--mute)]">
                  Subjects
                </span>
                <div className="flex items-center gap-0.5">
                  <button
                    type="button"
                    onClick={() => {
                      setNewSubjectName('');
                      setShowNewSubjectModal(true);
                    }}
                    title="Create new subject"
                    className="cursor-pointer rounded p-1 text-[var(--mute)] hover:bg-[var(--bg)] hover:text-[var(--ink)]"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={toggleQuizSidebar}
                    title="Collapse subjects sidebar"
                    aria-label="Collapse subjects sidebar"
                    className="cursor-pointer rounded p-1 text-[var(--mute)] hover:bg-[var(--bg)] hover:text-[var(--ink)]"
                  >
                    <PanelLeftClose className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              </div>

              <nav className="space-y-0.5" aria-label="MCQ Subject directory">
                {allSubjects.map((subjName) => {
                  const count = decks.filter(
                    (d) => ((d.subject || 'General').trim() || 'General') === subjName
                  ).length;
                  const folderCount = (workspace.mcqFolders || []).filter(
                    (f) => ((f.subject || 'General').trim() || 'General') === subjName
                  ).length;
                  const isActive = effectiveSubjectFilter === subjName;
                  const isRenaming = renamingSubject === subjName;
                  const isEmpty = count === 0 && folderCount === 0;
                  const dropKey = `subj:${subjName}`;
                  const canDropHere = Boolean(quizDragItem && quizDragItem.subject !== subjName);
                  const isDropOver = canDropHere && quizDropTarget === dropKey;

                  if (isRenaming) {
                    return (
                      <div key={subjName} className="flex items-center gap-1 px-1 py-1">
                        <input
                          type="text"
                          autoFocus
                          value={renameSubjectDraft}
                          onChange={(e) => setRenameSubjectDraft(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              void handleRenameSubject(subjName, renameSubjectDraft);
                            } else if (e.key === 'Escape') {
                              setRenamingSubject(null);
                            }
                          }}
                          className="sd-input min-w-0 flex-1 py-1 text-xs"
                        />
                        <button
                          type="button"
                          onClick={() => void handleRenameSubject(subjName, renameSubjectDraft)}
                          className="sd-btn-pri p-1"
                          title="Save"
                        >
                          <Check className="h-3 w-3" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setRenamingSubject(null)}
                          className="sd-btn p-1"
                          title="Cancel"
                        >
                          <X className="h-3 w-3" aria-hidden="true" />
                        </button>
                      </div>
                    );
                  }

                  return (
                    <div
                      key={subjName}
                      onDragOver={(e: DragEvent<HTMLDivElement>) => {
                        if (!canDropHere) return;
                        e.preventDefault();
                        e.dataTransfer.dropEffect = 'move';
                        if (quizDropTarget !== dropKey) setQuizDropTarget(dropKey);
                      }}
                      onDragLeave={(e: DragEvent<HTMLDivElement>) => {
                        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                          if (quizDropTarget === dropKey) setQuizDropTarget(null);
                        }
                      }}
                      onDrop={(e: DragEvent<HTMLDivElement>) => {
                        e.preventDefault();
                        setQuizDropTarget(null);
                        if (!quizDragItem || quizDragItem.subject === subjName) return;
                        if (quizDragItem.type === 'deck') {
                          void handleMoveDeck(quizDragItem.deckId, subjName, '');
                        } else {
                          void handleMoveFolderToSubject(quizDragItem.folderId, subjName);
                        }
                        setQuizDragItem(null);
                      }}
                      className={`group flex items-center justify-between gap-1 rounded-lg px-2.5 py-1.5 text-xs transition-all ${
                        isDropOver
                          ? 'bg-[color-mix(in_srgb,var(--e3)_15%,var(--card))] text-[var(--ink)] font-semibold ring-2 ring-[var(--e3)]'
                          : isActive
                          ? 'bg-[var(--ink)] text-[var(--bg)] font-semibold'
                          : canDropHere
                          ? 'text-[var(--ink)] hover:bg-[var(--bg)] ring-1 ring-dashed ring-[var(--line)]'
                          : 'text-[var(--ink)] hover:bg-[var(--bg)]'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => setActiveSubjectFilter(subjName)}
                        className="flex min-w-0 flex-1 cursor-pointer items-center justify-between gap-2 py-0.5 text-left"
                      >
                        <span className="truncate">{subjName}</span>
                        <span
                          className={`font-mono-num shrink-0 text-[11px] tabular-nums ${
                            isDropOver
                              ? 'font-bold text-[var(--e3)]'
                              : isActive
                              ? 'text-[var(--bg)]/80'
                              : 'text-[var(--mute)]'
                          }`}
                        >
                          {isDropOver ? 'Drop' : count}
                        </span>
                      </button>

                      {subjName !== 'General' && (
                        <div
                          className={`flex shrink-0 items-center gap-0.5 ${
                            isActive ? 'opacity-100' : 'sm:opacity-0 sm:group-hover:opacity-100 sm:focus-within:opacity-100'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => {
                              setRenamingSubject(subjName);
                              setRenameSubjectDraft(subjName);
                            }}
                            title="Rename Subject"
                            className={`rounded p-1 ${
                              isActive
                                ? 'text-[var(--bg)]/80 hover:text-[var(--bg)]'
                                : 'text-[var(--mute)] hover:text-[var(--ink)]'
                            }`}
                          >
                            <Pencil className="h-3 w-3" aria-hidden="true" />
                          </button>
                          {isEmpty && (
                            <button
                              type="button"
                              onClick={() => handleDeleteEmptySubject(subjName)}
                              title="Delete Empty Subject"
                              className={`rounded p-1 ${
                                isActive
                                  ? 'text-[var(--bg)]/80 hover:text-[var(--bg)]'
                                  : 'text-[var(--bad)] hover:opacity-80'
                              }`}
                            >
                              <Trash2 className="h-3 w-3" aria-hidden="true" />
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </nav>

              {quizDragItem && (
                <p className="mt-2.5 border-t border-[var(--line)] pt-2 text-[11px] font-medium text-[var(--e3)]">
                  Drop onto a subject to move this {quizDragItem.type === 'deck' ? 'set' : 'folder'}.
                </p>
              )}
            </aside>
          )}

          {/* Dedicated Page for Selected Subject */}
          <div className="min-w-0 space-y-5">
            {/* Subject Header Toolbar */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--line)] pb-3">
              <div className="flex flex-wrap items-baseline gap-2.5">
                <h2 className="font-display text-lg font-bold text-[var(--ink)]">
                  {effectiveSubjectFilter}
                </h2>
                <span className="font-mono-num text-xs text-[var(--mute)]">
                  {filteredDecks.length} set{filteredDecks.length === 1 ? '' : 's'} ·{' '}
                  {filteredDecks.reduce((sum, d) => sum + d.cardCount, 0)} Qs
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {(() => {
                  const subIds = decks
                    .filter((d) => ((d.subject || 'General').trim() || 'General') === effectiveSubjectFilter)
                    .map((d) => d.id);
                  if (!subIds.length) return null;
                  const allSubSelected = subIds.every((id) => selectedDeckIds.includes(id));
                  return (
                    <>
                      <button
                        type="button"
                        onClick={() => handleToggleSelectSubject(effectiveSubjectFilter)}
                        className="cursor-pointer px-1.5 text-xs font-semibold text-[var(--e3)] hover:underline whitespace-nowrap shrink-0"
                      >
                        {allSubSelected ? 'Deselect All' : 'Select All'}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleLaunchDecks(subIds, 'classic', effectiveSubjectFilter)}
                        className="sd-btn px-2.5 py-1.5 text-xs text-[var(--e3)] whitespace-nowrap shrink-0"
                      >
                        <Play className="h-3 w-3" aria-hidden="true" />
                        <span>Play Subject</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleLaunchDecks(subIds, 'monster-brawl', effectiveSubjectFilter)}
                        className="sd-btn px-2.5 py-1.5 text-xs text-[var(--bad)] whitespace-nowrap shrink-0"
                      >
                        <Swords className="h-3 w-3" aria-hidden="true" />
                        <span>Brawl</span>
                      </button>
                    </>
                  );
                })()}

                <div className="relative w-full sm:w-56">
                  <Search
                    className="absolute left-2.5 top-2 h-3.5 w-3.5 text-[var(--mute)]"
                    aria-hidden="true"
                  />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder={`Search sets in ${effectiveSubjectFilter}…`}
                    className="sd-input w-full py-1.5 pl-8 pr-7 text-xs"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => setSearchQuery('')}
                      className="absolute right-2 top-2 text-[var(--mute)] hover:text-[var(--ink)]"
                    >
                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  )}
                </div>
              </div>
            </div>

            {/* Bulk Selection Bar */}
            {selectedDeckIds.length > 0 && (
              <div className="sticky top-0 z-20 rounded-xl border border-[var(--e3)]/45 bg-[var(--card)] p-3 shadow-md">
                <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-[var(--ink)] font-mono-num">
                      {selectedDeckIds.length} set{selectedDeckIds.length === 1 ? '' : 's'} ({selectedCardsCount} Qs)
                    </span>
                    <button
                      type="button"
                      onClick={() => setSelectedDeckIds([])}
                      className="cursor-pointer text-[var(--mute)] hover:text-[var(--ink)] hover:underline"
                    >
                      Clear
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleLaunchDecks(selectedDeckIds, 'classic')}
                      className="sd-btn-pri px-2.5 py-1 text-xs whitespace-nowrap shrink-0"
                    >
                      <Play className="h-3 w-3" aria-hidden="true" />
                      <span>Play Quiz</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleLaunchDecks(selectedDeckIds, 'monster-brawl')}
                      className="sd-btn-pri border-[var(--bad)] bg-[var(--bad)] px-2.5 py-1 text-xs whitespace-nowrap shrink-0 hover:bg-[var(--bad)]/90"
                    >
                      <Swords className="h-3 w-3" aria-hidden="true" />
                      <span>Brawl</span>
                    </button>

                    <div className="flex items-center gap-1">
                      <SubjectSelectField
                        value={bulkTargetSubject}
                        onChange={setBulkTargetSubject}
                        subjects={allSubjects}
                        onCreateSubject={ensureSubjectRegistered}
                        emptyLabel="Subject…"
                        compact
                      />
                      <button
                        type="button"
                        disabled={!bulkTargetSubject.trim()}
                        onClick={() => void handleBulkMove()}
                        className="sd-btn px-2 py-1 text-xs whitespace-nowrap shrink-0 disabled:opacity-40"
                      >
                        Move
                      </button>
                    </div>

                    {(workspace.mcqFolders || []).length > 0 && (
                      <div className="flex items-center gap-1">
                        <select
                          value={bulkTargetFolderId}
                          onChange={(e) => setBulkTargetFolderId(e.target.value)}
                          className="sd-input w-32 py-1 text-xs"
                        >
                          <option value="">Folder…</option>
                          {(workspace.mcqFolders || []).map((f) => (
                            <option key={f.id} value={f.id}>
                              {f.name} ({f.subject})
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          disabled={!bulkTargetFolderId}
                          onClick={() => void handleBulkMove()}
                          className="sd-btn px-2 py-1 text-xs whitespace-nowrap shrink-0 disabled:opacity-40"
                        >
                          Assign
                        </button>
                      </div>
                    )}

                    {selectedDeckIds.length >= 2 && (
                      <button
                        type="button"
                        onClick={() => {
                          const firstDeck = decks.find((d) => selectedDeckIds.includes(d.id));
                          setMergeTitle('');
                          setMergeSubject(firstDeck?.subject || 'General');
                          setShowMergeModal(true);
                        }}
                        className="sd-btn px-2.5 py-1 text-xs whitespace-nowrap shrink-0"
                      >
                        <Merge className="h-3 w-3 text-[var(--e3)]" aria-hidden="true" />
                        <span>Merge</span>
                      </button>
                    )}

                    {!confirmBulkDelete ? (
                      <button
                        type="button"
                        onClick={() => setConfirmBulkDelete(true)}
                        className="sd-btn px-2 py-1 text-xs text-[var(--bad)] whitespace-nowrap shrink-0"
                      >
                        <Trash2 className="h-3 w-3" aria-hidden="true" />
                        <span>Delete</span>
                      </button>
                    ) : (
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => void handleBulkDelete()}
                          className="sd-btn bg-[var(--bad)] px-2 py-1 text-xs font-bold text-white whitespace-nowrap shrink-0"
                        >
                          Confirm Delete
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmBulkDelete(false)}
                          className="sd-btn px-1.5 py-1 text-xs whitespace-nowrap shrink-0"
                        >
                          Cancel
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}

            {decks.length === 0 ? (
              <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-[var(--line)] bg-[var(--card)] p-12 text-center">
                <ListChecks className="h-10 w-10 text-[var(--mute)]" aria-hidden="true" />
                <h3 className="font-display mt-3 text-base font-bold text-[var(--ink)]">
                  No Multiple Choice Sets Yet
                </h3>
                <p className="mt-1 max-w-sm text-xs text-[var(--mute)]">
                  Create custom MCQ decks using the Visual Question Builder or paste CSV / question blocks.
                </p>
                <div className="mt-4 flex flex-wrap justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setCreatorTab('builder');
                      setShowCreator(true);
                    }}
                    className="sd-btn-pri px-4 py-2 text-xs whitespace-nowrap shrink-0"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Create New Set</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setFcImportSearch('');
                      setShowImportFcModal(true);
                    }}
                    className="sd-btn px-4 py-2 text-xs whitespace-nowrap shrink-0"
                  >
                    <Layers className="h-3.5 w-3.5 text-[var(--e2)]" aria-hidden="true" />
                    <span>Import from Flashcards</span>
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-6">
                {subjectGroups.map((group) => {
                  return (
                    <section key={group.subject} className="space-y-4">
                      <div className="space-y-5">
                          {/* Draggable & Droppable Folder Sections */}
                          {group.folderGroups.map(({ folder, decks: folderDecks, totalCards }) => {
                            const isFolderCollapsed = collapsedFolders.has(folder.id);
                            const folderDeckIds = folderDecks.map((d) => d.id);
                            const allFolderSelected =
                              folderDeckIds.length > 0 &&
                              folderDeckIds.every((id) => selectedDeckIds.includes(id));
                            const folderDropKey = `folder:${folder.id}`;
                            const isDeckHovering =
                              quizDropTarget === folderDropKey && quizDragItem?.type === 'deck';
                            const isFolderHovering =
                              quizDropTarget === folderDropKey &&
                              quizDragItem?.type === 'folder' &&
                              quizDragItem.folderId !== folder.id;
                            const isFolderDragged =
                              quizDragItem?.type === 'folder' &&
                              quizDragItem.folderId === folder.id;

                            return (
                              <div
                                key={folder.id}
                                onDragOver={(e: DragEvent<HTMLDivElement>) => {
                                  if (!quizDragItem) return;
                                  if (
                                    quizDragItem.type === 'folder' &&
                                    quizDragItem.folderId === folder.id
                                  ) {
                                    return;
                                  }
                                  e.preventDefault();
                                  e.dataTransfer.dropEffect = 'move';
                                  if (quizDropTarget !== folderDropKey) {
                                    setQuizDropTarget(folderDropKey);
                                  }
                                }}
                                onDragLeave={(e: DragEvent<HTMLDivElement>) => {
                                  if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                                    if (quizDropTarget === folderDropKey) setQuizDropTarget(null);
                                  }
                                }}
                                onDrop={(e: DragEvent<HTMLDivElement>) => {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  setQuizDropTarget(null);
                                  if (!quizDragItem) return;
                                  if (quizDragItem.type === 'deck') {
                                    handleAssignDeckToFolderFast(
                                      quizDragItem.deckId,
                                      quizDragItem.subject,
                                      folder.subject || group.subject,
                                      folder.id
                                    );
                                    if (isFolderCollapsed) toggleFolderCollapse(folder.id);
                                  } else if (
                                    quizDragItem.type === 'folder' &&
                                    quizDragItem.folderId !== folder.id
                                  ) {
                                    handleReorderMcqFolder(quizDragItem.folderId, folder.id);
                                  }
                                  setQuizDragItem(null);
                                }}
                                className={`overflow-hidden rounded-xl border transition-all ${
                                  isFolderDragged ? 'opacity-40' : ''
                                } ${
                                  isDeckHovering || isFolderHovering
                                    ? 'border-[var(--e3)] bg-[color-mix(in_srgb,var(--e3)_9%,var(--card))] ring-2 ring-[var(--e3)]'
                                    : 'border-[var(--line)] bg-[var(--bg)]/50'
                                }`}
                              >
                                <div
                                  draggable
                                  onDragStart={(e: DragEvent<HTMLDivElement>) => {
                                    setQuizDragItem({
                                      type: 'folder',
                                      folderId: folder.id,
                                      subject: (folder.subject || group.subject || 'General').trim() || 'General',
                                    });
                                    e.dataTransfer.effectAllowed = 'move';
                                    e.dataTransfer.setData('text/plain', folder.name);
                                  }}
                                  onDragEnd={() => {
                                    setQuizDragItem(null);
                                    setQuizDropTarget(null);
                                  }}
                                  className="flex cursor-grab flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 active:cursor-grabbing"
                                >
                                  <div className="flex min-w-0 items-center gap-2">
                                    <GripVertical
                                      className="h-4 w-4 shrink-0 text-[var(--mute)]/60 hover:text-[var(--ink)]"
                                      aria-hidden="true"
                                    />
                                    <button
                                      type="button"
                                      onClick={() => toggleFolderCollapse(folder.id)}
                                      className="flex min-w-0 cursor-pointer items-center gap-2 text-left"
                                    >
                                      {isFolderCollapsed ? (
                                        <ChevronRight className="h-4 w-4 shrink-0 text-[var(--mute)]" aria-hidden="true" />
                                      ) : (
                                        <ChevronDown className="h-4 w-4 shrink-0 text-[var(--e3)]" aria-hidden="true" />
                                      )}
                                      {isFolderCollapsed ? (
                                        <Folder className="h-4 w-4 shrink-0 text-[var(--e3)]" aria-hidden="true" />
                                      ) : (
                                        <FolderOpen className="h-4 w-4 shrink-0 text-[var(--e3)]" aria-hidden="true" />
                                      )}
                                      <span className="truncate text-sm font-bold text-[var(--ink)]">
                                        {folder.name}
                                      </span>
                                      <span className="font-mono-num shrink-0 text-xs text-[var(--mute)] tabular-nums">
                                        {folderDecks.length} set{folderDecks.length === 1 ? '' : 's'} ·{' '}
                                        {totalCards} Qs
                                      </span>
                                      {isDeckHovering && (
                                        <span className="text-xs font-bold text-[var(--e3)]">
                                          · Drop set here
                                        </span>
                                      )}
                                    </button>
                                  </div>

                                  <div className="flex items-center gap-1.5">
                                    {folderDecks.length > 0 && (
                                      <>
                                        <button
                                          type="button"
                                          onClick={() => handleToggleSelectFolder(folderDeckIds)}
                                          className="cursor-pointer text-[11px] font-semibold text-[var(--e3)] hover:underline whitespace-nowrap shrink-0"
                                        >
                                          {allFolderSelected ? 'Deselect' : 'Select Folder'}
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() =>
                                            handleLaunchDecks(folderDeckIds, 'classic', group.subject)
                                          }
                                          className="sd-btn px-2 py-0.5 text-[11px] text-[var(--e3)] whitespace-nowrap shrink-0"
                                        >
                                          <Play className="h-2.5 w-2.5" aria-hidden="true" />
                                          <span>Play</span>
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() =>
                                            handleLaunchDecks(folderDeckIds, 'monster-brawl', group.subject)
                                          }
                                          className="sd-btn px-2 py-0.5 text-[11px] text-[var(--bad)] whitespace-nowrap shrink-0"
                                        >
                                          <Swords className="h-2.5 w-2.5" aria-hidden="true" />
                                          <span>Brawl</span>
                                        </button>
                                      </>
                                    )}
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setFolderFormName(folder.name);
                                        setFolderFormSubject(folder.subject);
                                        setFolderFormDeckIds(folder.deckIds || []);
                                        setEditingFolderId(folder.id);
                                        setShowFolderModal(true);
                                      }}
                                      title="Edit Folder Members & Name"
                                      className="cursor-pointer rounded p-1 text-[var(--mute)] hover:bg-[var(--card)] hover:text-[var(--ink)]"
                                    >
                                      <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                                    </button>
                                    {confirmDeleteFolderId === folder.id ? (
                                      <div className="flex items-center gap-1">
                                        <button
                                          type="button"
                                          onClick={() => handleDeleteFolder(folder.id)}
                                          className="rounded bg-[var(--bad)] px-1.5 py-0.5 text-[10px] font-bold text-white"
                                        >
                                          Confirm
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => setConfirmDeleteFolderId(null)}
                                          className="text-[10px] text-[var(--mute)]"
                                        >
                                          Cancel
                                        </button>
                                      </div>
                                    ) : (
                                      <button
                                        type="button"
                                        onClick={() => setConfirmDeleteFolderId(folder.id)}
                                        title="Delete Folder"
                                        className="cursor-pointer rounded p-1 text-[var(--mute)] hover:bg-[var(--card)] hover:text-[var(--bad)]"
                                      >
                                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                                      </button>
                                    )}
                                  </div>
                                </div>

                                {!isFolderCollapsed && (
                                  <div className="border-t border-[var(--line)] bg-[var(--card)]/60 p-3">
                                    {folderDecks.length === 0 ? (
                                      <div className="rounded-lg border border-dashed border-[var(--line)] py-5 text-center text-xs text-[var(--mute)]">
                                        Drag &amp; drop sets here to add them to this folder
                                      </div>
                                    ) : (
                                      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                                        {folderDecks.map((deck) => (
                                          <McqDeckCard
                                            key={deck.id}
                                            deck={deck}
                                            isSelected={selectedDeckIds.includes(deck.id)}
                                            isDragging={
                                              quizDragItem?.type === 'deck' &&
                                              quizDragItem.deckId === deck.id
                                            }
                                            onDragStart={(e) => {
                                              e.stopPropagation();
                                              setQuizDragItem({
                                                type: 'deck',
                                                deckId: deck.id,
                                                subject:
                                                  (deck.subject || group.subject || 'General').trim() ||
                                                  'General',
                                              });
                                              e.dataTransfer.effectAllowed = 'move';
                                              e.dataTransfer.setData('text/plain', deck.id);
                                            }}
                                            onDragEnd={() => {
                                              setQuizDragItem(null);
                                              setQuizDropTarget(null);
                                            }}
                                            onToggleSelect={() =>
                                              setSelectedDeckIds((prev) =>
                                                prev.includes(deck.id)
                                                  ? prev.filter((id) => id !== deck.id)
                                                  : [...prev, deck.id]
                                              )
                                            }
                                            onPlayClassic={() =>
                                              handleLaunchDecks([deck.id], 'classic', group.subject)
                                            }
                                            onPlayBrawl={() =>
                                              handleLaunchDecks([deck.id], 'monster-brawl', group.subject)
                                            }
                                            onEdit={() => void handleOpenEditDeck(deck)}
                                            onSendToFlashcards={() =>
                                              void handleConvertMcqDeckToFlashcards(deck)
                                            }
                                            isConvertingToFlashcards={convertingDeckId === deck.id}
                                            onRemoveFromFolder={() =>
                                              handleRemoveDeckFromFolder(folder.id, deck.id)
                                            }
                                            isConfirmDeleting={confirmDeleteDeckId === deck.id}
                                            onSetConfirmDeleting={(conf) =>
                                              setConfirmDeleteDeckId(conf ? deck.id : null)
                                            }
                                            onDelete={() => void handleDeleteDeck(deck.id)}
                                            onOpenMove={() => {
                                              const existingFolder = (workspace.mcqFolders || []).find((f) =>
                                                (f.deckIds || []).includes(deck.id)
                                              );
                                              setMovingDeckId(deck.id);
                                              setQuickMoveSubject(deck.subject || 'General');
                                              setQuickMoveFolderId(existingFolder?.id || '');
                                            }}
                                          />
                                        ))}
                                      </div>
                                    )}
                                  </div>
                                )}
                              </div>
                            );
                          })}

                          {/* Unfoldered Decks (Drop zone to remove from folder) */}
                          {(group.unfolderedDecks.length > 0 ||
                            (group.folderGroups.length > 0 && quizDragItem?.type === 'deck')) && (() => {
                            const unfolderedKey = `unfoldered:${group.subject}`;
                            const isUnfolderedHover =
                              quizDropTarget === unfolderedKey && quizDragItem?.type === 'deck';
                            return (
                              <div
                                onDragOver={(e: DragEvent<HTMLDivElement>) => {
                                  if (quizDragItem?.type !== 'deck' || group.folderGroups.length === 0) {
                                    return;
                                  }
                                  e.preventDefault();
                                  e.dataTransfer.dropEffect = 'move';
                                  if (quizDropTarget !== unfolderedKey) {
                                    setQuizDropTarget(unfolderedKey);
                                  }
                                }}
                                onDragLeave={(e: DragEvent<HTMLDivElement>) => {
                                  if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                                    if (quizDropTarget === unfolderedKey) setQuizDropTarget(null);
                                  }
                                }}
                                onDrop={(e: DragEvent<HTMLDivElement>) => {
                                  if (quizDragItem?.type !== 'deck' || group.folderGroups.length === 0) {
                                    return;
                                  }
                                  e.preventDefault();
                                  setQuizDropTarget(null);
                                  handleAssignDeckToFolderFast(
                                    quizDragItem.deckId,
                                    quizDragItem.subject,
                                    group.subject,
                                    ''
                                  );
                                  setQuizDragItem(null);
                                }}
                                className={`space-y-2.5 rounded-xl transition-all ${
                                  group.folderGroups.length > 0
                                    ? isUnfolderedHover
                                      ? 'border border-[var(--e3)] bg-[color-mix(in_srgb,var(--e3)_8%,var(--card))] p-3 ring-2 ring-[var(--e3)]'
                                      : 'border border-dashed border-[var(--line)]/80 p-3'
                                    : ''
                                }`}
                              >
                                {group.folderGroups.length > 0 && (
                                  <div className="flex items-center justify-between text-xs font-bold text-[var(--mute)]">
                                    <span>
                                      Other Sets in {group.subject} ({group.unfolderedDecks.length})
                                    </span>
                                    {isUnfolderedHover && (
                                      <span className="text-[var(--e3)]">
                                        Drop to remove from folder
                                      </span>
                                    )}
                                  </div>
                                )}
                                {group.unfolderedDecks.length === 0 ? (
                                  <div className="py-4 text-center text-xs text-[var(--mute)]">
                                    Drop a set here to move it out of its folder
                                  </div>
                                ) : (
                                  <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                                    {group.unfolderedDecks.map((deck) => (
                                      <McqDeckCard
                                        key={deck.id}
                                        deck={deck}
                                        isSelected={selectedDeckIds.includes(deck.id)}
                                        isDragging={
                                          quizDragItem?.type === 'deck' &&
                                          quizDragItem.deckId === deck.id
                                        }
                                        onDragStart={(e) => {
                                          e.stopPropagation();
                                          setQuizDragItem({
                                            type: 'deck',
                                            deckId: deck.id,
                                            subject:
                                              (deck.subject || group.subject || 'General').trim() ||
                                              'General',
                                          });
                                          e.dataTransfer.effectAllowed = 'move';
                                          e.dataTransfer.setData('text/plain', deck.id);
                                        }}
                                        onDragEnd={() => {
                                          setQuizDragItem(null);
                                          setQuizDropTarget(null);
                                        }}
                                        onToggleSelect={() =>
                                          setSelectedDeckIds((prev) =>
                                            prev.includes(deck.id)
                                              ? prev.filter((id) => id !== deck.id)
                                              : [...prev, deck.id]
                                          )
                                        }
                                        onPlayClassic={() =>
                                          handleLaunchDecks([deck.id], 'classic', group.subject)
                                        }
                                        onPlayBrawl={() =>
                                          handleLaunchDecks([deck.id], 'monster-brawl', group.subject)
                                        }
                                        onEdit={() => void handleOpenEditDeck(deck)}
                                        onSendToFlashcards={() =>
                                          void handleConvertMcqDeckToFlashcards(deck)
                                        }
                                        isConvertingToFlashcards={convertingDeckId === deck.id}
                                        isConfirmDeleting={confirmDeleteDeckId === deck.id}
                                        onSetConfirmDeleting={(conf) =>
                                          setConfirmDeleteDeckId(conf ? deck.id : null)
                                        }
                                        onDelete={() => void handleDeleteDeck(deck.id)}
                                        onOpenMove={() => {
                                          const existingFolder = (workspace.mcqFolders || []).find((f) =>
                                            (f.deckIds || []).includes(deck.id)
                                          );
                                          setMovingDeckId(deck.id);
                                          setQuickMoveSubject(deck.subject || 'General');
                                          setQuickMoveFolderId(existingFolder?.id || '');
                                        }}
                                      />
                                    ))}
                                  </div>
                                )}
                              </div>
                            );
                          })()}

                          {!group.isEmpty && (
                            <p className="text-[11px] text-[var(--mute)]">
                              Tip: Drag sets into folders, out to Other Sets, or onto another subject in the sidebar. Drag folders to reorder.
                            </p>
                          )}

                          {group.isEmpty && (
                            <div className="rounded-xl border border-dashed border-[var(--line)] py-6 text-center text-xs text-[var(--mute)]">
                              No sets in {group.subject} yet.{' '}
                              <button
                                type="button"
                                onClick={() => {
                                  setBuilderSubject(group.subject);
                                  setImportSubject(group.subject);
                                  setShowCreator(true);
                                }}
                                className="cursor-pointer font-semibold text-[var(--e3)] hover:underline"
                              >
                                + Add MCQ Set
                              </button>
                            </div>
                          )}
                      </div>
                    </section>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* New Subject Modal */}
      {showNewSubjectModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="sd-card w-full max-w-sm space-y-4 p-5">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-sm font-bold text-[var(--ink)]">
                Create Subject Group
              </h3>
              <button
                type="button"
                onClick={() => setShowNewSubjectModal(false)}
                className="p-1 text-[var(--mute)] hover:text-[var(--ink)]"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
            <form onSubmit={handleCreateSubject} className="space-y-3">
              <label className="block text-xs font-semibold text-[var(--mute)]">
                Subject Name *
                <input
                  type="text"
                  autoFocus
                  value={newSubjectName}
                  onChange={(e) => setNewSubjectName(e.target.value)}
                  placeholder="e.g. Physics, History, Psychology"
                  className="sd-input mt-1 text-xs"
                />
              </label>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowNewSubjectModal(false)}
                  className="sd-btn px-3 py-1.5 text-xs"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={!newSubjectName.trim()}
                  className="sd-btn-pri px-4 py-1.5 text-xs"
                >
                  Create Subject
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Folder Create / Edit Modal */}
      {showFolderModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="sd-card w-full max-w-md space-y-4 p-5">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-sm font-bold text-[var(--ink)]">
                {editingFolderId ? 'Edit Folder' : 'New MCQ Folder'}
              </h3>
              <button
                type="button"
                onClick={() => setShowFolderModal(false)}
                className="p-1 text-[var(--mute)] hover:text-[var(--ink)]"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
            <form onSubmit={handleSaveFolder} className="space-y-3">
              <label className="block text-xs font-semibold text-[var(--mute)]">
                Folder Name *
                <input
                  type="text"
                  autoFocus
                  value={folderFormName}
                  onChange={(e) => setFolderFormName(e.target.value)}
                  placeholder="e.g. Unit 1 Revision, Mock Exam Pack"
                  className="sd-input mt-1 text-xs"
                />
              </label>
              <div className="text-xs font-semibold text-[var(--mute)]">
                <span>Subject</span>
                <div className="mt-1">
                  <SubjectSelectField
                    value={folderFormSubject}
                    onChange={setFolderFormSubject}
                    subjects={allSubjects}
                    onCreateSubject={ensureSubjectRegistered}
                  />
                </div>
              </div>

              {/* Set Membership Selector */}
              <div>
                <label className="block text-xs font-semibold text-[var(--mute)]">
                  Include Multiple Choice Sets
                </label>
                <div className="mt-1.5 max-h-48 space-y-1 overflow-y-auto rounded-lg border border-[var(--line)] bg-[var(--bg)] p-2">
                  {decks.length === 0 ? (
                    <div className="py-2 text-center text-xs text-[var(--mute)]">
                      No sets created yet.
                    </div>
                  ) : (
                    decks.map((d) => {
                      const checked = folderFormDeckIds.includes(d.id);
                      return (
                        <label
                          key={d.id}
                          className="flex cursor-pointer items-center justify-between gap-2 rounded-md p-1.5 text-xs hover:bg-[var(--card)]"
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) => {
                                if (e.target.checked) {
                                  setFolderFormDeckIds((prev) => [...prev, d.id]);
                                } else {
                                  setFolderFormDeckIds((prev) => prev.filter((id) => id !== d.id));
                                }
                              }}
                            />
                            <span className="truncate font-semibold text-[var(--ink)]">
                              {d.title}
                            </span>
                          </div>
                          <span className="font-mono-num text-[11px] text-[var(--mute)] shrink-0">
                            {d.subject || 'General'} · {d.cardCount} Qs
                          </span>
                        </label>
                      );
                    })
                  )}
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowFolderModal(false)}
                  className="sd-btn px-3 py-1.5 text-xs"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={!folderFormName.trim()}
                  className="sd-btn-pri px-4 py-1.5 text-xs"
                >
                  {editingFolderId ? 'Save Folder' : 'Create Folder'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Quick Move Deck Modal */}
      {movingDeckId && (() => {
        const targetSubjClean = quickMoveSubject.trim() || 'General';
        const matchingFolders = (workspace.mcqFolders || []).filter(
          (f) => ((f.subject || 'General').trim() || 'General') === targetSubjClean
        );
        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
            <div className="sd-card w-full max-w-sm space-y-4 p-5">
              <div className="flex items-center justify-between">
                <h3 className="font-display text-sm font-bold text-[var(--ink)]">
                  Move Set
                </h3>
                <button
                  type="button"
                  onClick={() => {
                    setMovingDeckId(null);
                    setQuickMoveFolderId('');
                  }}
                  className="p-1 text-[var(--mute)] hover:text-[var(--ink)]"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
              <div className="space-y-3">
                <div className="text-xs font-semibold text-[var(--mute)]">
                  <span>Target Subject</span>
                  <div className="mt-1">
                    <SubjectSelectField
                      value={quickMoveSubject || 'General'}
                      onChange={(nextSubj) => {
                        setQuickMoveSubject(nextSubj);
                        const nextClean = nextSubj.trim() || 'General';
                        setQuickMoveFolderId((prevId) => {
                          if (!prevId) return '';
                          const folder = (workspace.mcqFolders || []).find((f) => f.id === prevId);
                          const fSubj = ((folder?.subject || 'General').trim() || 'General');
                          return fSubj === nextClean ? prevId : '';
                        });
                      }}
                      subjects={allSubjects}
                      onCreateSubject={ensureSubjectRegistered}
                    />
                  </div>
                </div>

                {matchingFolders.length > 0 && (
                  <label className="block text-xs font-semibold text-[var(--mute)]">
                    Assign to Folder (Optional)
                    <select
                      value={quickMoveFolderId}
                      onChange={(e) => setQuickMoveFolderId(e.target.value)}
                      className="sd-input mt-1 text-xs"
                    >
                      <option value="">(No folder / unfoldered)</option>
                      {matchingFolders.map((f) => (
                        <option key={f.id} value={f.id}>
                          {f.name}
                        </option>
                      ))}
                    </select>
                  </label>
                )}

                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => {
                      setMovingDeckId(null);
                      setQuickMoveFolderId('');
                    }}
                    className="sd-btn px-3 py-1.5 text-xs"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleMoveDeck(movingDeckId, targetSubjClean, quickMoveFolderId)}
                    className="sd-btn-pri px-4 py-1.5 text-xs"
                  >
                    Save Location
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Merge Modal */}
      {showMergeModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="sd-card w-full max-w-sm space-y-4 p-5">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-sm font-bold text-[var(--ink)]">
                Merge {selectedDeckIds.length} MCQ Sets
              </h3>
              <button
                type="button"
                onClick={() => setShowMergeModal(false)}
                className="p-1 text-[var(--mute)] hover:text-[var(--ink)]"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
            <form onSubmit={(e) => void handleBulkMerge(e)} className="space-y-3">
              <label className="block text-xs font-semibold text-[var(--mute)]">
                Merged Set Name *
                <input
                  type="text"
                  autoFocus
                  value={mergeTitle}
                  onChange={(e) => setMergeTitle(e.target.value)}
                  placeholder="e.g. Combined Science MCQ"
                  className="sd-input mt-1 text-xs"
                />
              </label>
              <div className="text-xs font-semibold text-[var(--mute)]">
                <span>Subject</span>
                <div className="mt-1">
                  <SubjectSelectField
                    value={mergeSubject}
                    onChange={setMergeSubject}
                    subjects={allSubjects}
                    onCreateSubject={ensureSubjectRegistered}
                  />
                </div>
              </div>
              <label className="flex cursor-pointer items-center gap-2 text-xs text-[var(--mute)]">
                <input
                  type="checkbox"
                  checked={mergeDeleteOriginals}
                  onChange={(e) => setMergeDeleteOriginals(e.target.checked)}
                />
                <span>Delete source sets after merge</span>
              </label>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowMergeModal(false)}
                  className="sd-btn px-3 py-1.5 text-xs"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={merging || !mergeTitle.trim()}
                  className="sd-btn-pri px-4 py-1.5 text-xs"
                >
                  {merging ? 'Merging…' : 'Confirm Merge'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Inline Deck Question Editor Modal */}
      {editingDeckId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="sd-card flex h-[90vh] w-full max-w-3xl flex-col p-5">
            <div className="flex items-center justify-between border-b border-[var(--line)] pb-3">
              <div>
                <h3 className="font-display text-base font-bold text-[var(--ink)]">
                  Edit MCQ Questions
                </h3>
                <p className="text-xs text-[var(--mute)]">
                  Modify questions, options, or add new items to this set.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingDeckId(null)}
                className="p-1 text-[var(--mute)] hover:text-[var(--ink)]"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            {loadingEditDeck ? (
              <div className="flex flex-1 items-center justify-center text-xs text-[var(--mute)]">
                <RefreshCw className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
                Loading questions…
              </div>
            ) : (
              <div className="flex flex-1 flex-col overflow-hidden py-3">
                <div className="mb-3 grid gap-3 sm:grid-cols-2">
                  <label className="block text-xs font-semibold text-[var(--mute)]">
                    Set Title *
                    <input
                      type="text"
                      value={editingDeckTitle}
                      onChange={(e) => setEditingDeckTitle(e.target.value)}
                      className="sd-input mt-1 text-xs"
                    />
                  </label>
                  <div className="text-xs font-semibold text-[var(--mute)]">
                    <span>Subject</span>
                    <div className="mt-1">
                      <SubjectSelectField
                        value={editingDeckSubject}
                        onChange={setEditingDeckSubject}
                        subjects={allSubjects}
                        onCreateSubject={ensureSubjectRegistered}
                      />
                    </div>
                  </div>
                </div>

                <div className="flex-1 space-y-3 overflow-y-auto pr-1">
                  {editingDeckCards.map((card, cardIdx) => (
                    <div
                      key={card.id}
                      className="space-y-2 rounded-xl border border-[var(--line)] bg-[var(--bg)] p-3"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono-num text-xs font-bold text-[var(--e3)]">
                          Question #{cardIdx + 1}
                        </span>
                        <div className="flex items-center gap-2">
                          <input
                            type="text"
                            value={card.section}
                            onChange={(e) => {
                              const next = [...editingDeckCards];
                              next[cardIdx].section = e.target.value;
                              setEditingDeckCards(next);
                            }}
                            placeholder="Section tag"
                            className="sd-input w-28 py-0.5 text-[11px]"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              setEditingDeckCards((prev) => prev.filter((_, i) => i !== cardIdx))
                            }
                            className="text-[11px] text-[var(--bad)] hover:underline"
                          >
                            Remove
                          </button>
                        </div>
                      </div>

                      <input
                        type="text"
                        value={card.question}
                        onChange={(e) => {
                          const next = [...editingDeckCards];
                          next[cardIdx].question = e.target.value;
                          setEditingDeckCards(next);
                        }}
                        placeholder="Question prompt"
                        className="sd-input text-xs font-medium"
                      />

                      <div className="grid gap-1.5 sm:grid-cols-2">
                        {card.options.map((opt, optIdx) => {
                          const isCorrect = card.correctIndex === optIdx;
                          return (
                            <div
                              key={optIdx}
                              className={`flex items-center gap-1.5 rounded-lg border p-1.5 ${
                                isCorrect
                                  ? 'border-[var(--ok)] bg-[color-mix(in_srgb,var(--ok)_8%,var(--bg))]'
                                  : 'border-[var(--line)] bg-[var(--card)]'
                              }`}
                            >
                              <button
                                type="button"
                                onClick={() => {
                                  const next = [...editingDeckCards];
                                  next[cardIdx] = { ...next[cardIdx], correctIndex: optIdx, answer: opt };
                                  setEditingDeckCards(next);
                                }}
                                title="Click to set as correct answer"
                                className={`font-mono-num flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded text-[11px] font-bold ${
                                  isCorrect
                                    ? 'bg-[var(--ok)] text-white'
                                    : 'bg-[var(--bg)] text-[var(--mute)]'
                                }`}
                              >
                                {String.fromCharCode(65 + optIdx)}
                              </button>
                              <input
                                type="text"
                                value={opt}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  const next = [...editingDeckCards];
                                  const newOpts = [...next[cardIdx].options];
                                  newOpts[optIdx] = val;
                                  next[cardIdx] = {
                                    ...next[cardIdx],
                                    options: newOpts,
                                    answer: isCorrect ? val : next[cardIdx].answer,
                                  };
                                  setEditingDeckCards(next);
                                }}
                                placeholder={`Option ${String.fromCharCode(65 + optIdx)}`}
                                className="min-w-0 flex-1 bg-transparent text-xs text-[var(--ink)] outline-none"
                              />
                              {card.options.length > 2 && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    const next = [...editingDeckCards];
                                    const nextOpts = card.options.filter((_, j) => j !== optIdx);
                                    const nextIdx =
                                      card.correctIndex === optIdx
                                        ? 0
                                        : card.correctIndex > optIdx
                                        ? card.correctIndex - 1
                                        : card.correctIndex;
                                    next[cardIdx] = {
                                      ...card,
                                      options: nextOpts,
                                      correctIndex: nextIdx,
                                      answer: nextOpts[nextIdx] || '',
                                    };
                                    setEditingDeckCards(next);
                                  }}
                                  className="p-0.5 text-[var(--mute)] hover:text-[var(--bad)]"
                                  title="Remove option"
                                >
                                  <X className="h-3 w-3" aria-hidden="true" />
                                </button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                      {card.options.length < 6 && (
                        <button
                          type="button"
                          onClick={() => {
                            const next = [...editingDeckCards];
                            next[cardIdx] = { ...card, options: [...card.options, ''] };
                            setEditingDeckCards(next);
                          }}
                          className="text-[11px] font-semibold text-[var(--e3)] hover:underline"
                        >
                          + Add Option
                        </button>
                      )}
                    </div>
                  ))}
                </div>

                <div className="flex items-center justify-between border-t border-[var(--line)] pt-3">
                  <button
                    type="button"
                    onClick={() =>
                      setEditingDeckCards((prev) => [
                        ...prev,
                        {
                          id: `new_${Date.now().toString(36)}`,
                          question: '',
                          answer: '',
                          section: 'General',
                          options: ['', '', '', ''],
                          correctIndex: 0,
                        },
                      ])
                    }
                    className="sd-btn px-3 py-1.5 text-xs"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Add Question</span>
                  </button>

                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => setEditingDeckId(null)}
                      className="sd-btn px-3 py-1.5 text-xs"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={savingEditDeck}
                      onClick={() => void handleSaveEditDeck()}
                      className="sd-btn-pri px-4 py-1.5 text-xs"
                    >
                      <Check className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{savingEditDeck ? 'Saving…' : 'Save Changes'}</span>
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Import from Flashcards Modal */}
      {showImportFcModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm"
          onClick={() => setShowImportFcModal(false)}
        >
          <div
            className="flex max-h-[82vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--card)] shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-[var(--line)] px-5 py-4">
              <div>
                <h3 className="font-display text-base font-bold text-[var(--ink)]">
                  Import from Flashcards
                </h3>
                <p className="mt-0.5 text-xs text-[var(--mute)]">
                  Turn any flashcard deck into a 4-option multiple choice set.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowImportFcModal(false)}
                className="cursor-pointer rounded-lg p-1.5 text-[var(--mute)] hover:bg-[var(--bg)] hover:text-[var(--ink)]"
                aria-label="Close modal"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="border-b border-[var(--line)] px-5 py-3">
              <div className="relative">
                <Search
                  className="absolute left-3 top-2.5 h-3.5 w-3.5 text-[var(--mute)]"
                  aria-hidden="true"
                />
                <input
                  type="text"
                  value={fcImportSearch}
                  onChange={(e) => setFcImportSearch(e.target.value)}
                  placeholder="Search flashcard decks or subjects…"
                  className="sd-input pl-8 text-xs"
                  autoFocus
                />
              </div>
            </div>

            <div className="flex-1 overflow-y-auto px-5 py-3">
              {flashcardDeckGroups.length === 0 ? (
                <div className="py-10 text-center">
                  <Layers className="mx-auto h-8 w-8 text-[var(--mute)]/60" aria-hidden="true" />
                  <p className="mt-2 text-xs font-semibold text-[var(--ink)]">
                    No flashcard decks found
                  </p>
                  <p className="mt-0.5 text-[11px] text-[var(--mute)]">
                    {workspace.flashcards.length === 0
                      ? 'Add some flashcards first, then pull them in here with one click.'
                      : 'Try a different search term.'}
                  </p>
                </div>
              ) : (
                <div className="space-y-1.5">
                  {flashcardDeckGroups.map((group) => {
                    const isBusy = importingFcKey === group.key;
                    return (
                      <div
                        key={group.key}
                        className="flex items-center justify-between gap-3 rounded-xl border border-[var(--line)] bg-[var(--bg)]/50 px-3.5 py-2.5 transition-colors hover:border-[var(--mute)]"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span
                              className="h-2 w-2 shrink-0 rounded-full"
                              style={{ backgroundColor: group.subjectColor }}
                              aria-hidden="true"
                            />
                            <span className="truncate text-xs font-semibold text-[var(--ink)]">
                              {group.sectionName}
                            </span>
                          </div>
                          <div className="font-mono-num mt-0.5 pl-4 text-[11px] text-[var(--mute)] tabular-nums">
                            {group.subjectName} · {group.cards.length} card
                            {group.cards.length === 1 ? '' : 's'}
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={Boolean(importingFcKey)}
                          onClick={() => void handleImportFlashcardDeckToMcq(group)}
                          className="sd-btn-pri shrink-0 px-3 py-1.5 text-xs whitespace-nowrap disabled:opacity-50"
                        >
                          {isBusy ? (
                            <>
                              <RefreshCw className="h-3 w-3 animate-spin" aria-hidden="true" />
                              <span>Creating…</span>
                            </>
                          ) : (
                            <>
                              <Plus className="h-3 w-3" aria-hidden="true" />
                              <span>Import</span>
                            </>
                          )}
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      <ByokQuickModal
        open={byokModalOpen}
        onClose={() => {
          setByokModalOpen(false);
          setPendingFcGroup(null);
        }}
        reason="Converting flashcards to a Multiple Choice Quiz uses your personal AI API key."
        onSaved={() => {
          const pending = pendingFcGroup;
          setByokModalOpen(false);
          setPendingFcGroup(null);
          if (pending) {
            void handleImportFlashcardDeckToMcq(pending);
          }
        }}
      />
    </div>
  );
}

// Reusable Subject dropdown with inline "+ New subject…" option
interface SubjectSelectFieldProps {
  value: string;
  onChange: (next: string) => void;
  subjects: string[];
  onCreateSubject?: (name: string) => void;
  emptyLabel?: string;
  compact?: boolean;
}

function SubjectSelectField({
  value,
  onChange,
  subjects,
  onCreateSubject,
  emptyLabel,
  compact = false,
}: SubjectSelectFieldProps) {
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState('');
  const prevValueRef = useRef(value);

  const optionsList = useMemo(() => {
    const cleanVal = value.trim();
    if (cleanVal && !subjects.includes(cleanVal)) {
      return [...subjects, cleanVal];
    }
    return subjects;
  }, [subjects, value]);

  if (creating) {
    return (
      <div className="flex items-center gap-1">
        <input
          type="text"
          autoFocus
          value={draft}
          onChange={(e) => {
            const raw = e.target.value;
            setDraft(raw);
            const clean = raw.trim();
            if (clean) {
              onChange(clean);
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              const clean = draft.trim();
              if (clean) {
                onCreateSubject?.(clean);
                onChange(clean);
              }
              setDraft('');
              setCreating(false);
            } else if (e.key === 'Escape') {
              onChange(prevValueRef.current);
              setDraft('');
              setCreating(false);
            }
          }}
          placeholder="New subject…"
          className={`sd-input min-w-0 flex-1 text-xs ${compact ? 'w-28 py-1' : ''}`}
        />
        <button
          type="button"
          onClick={() => {
            const clean = draft.trim();
            if (clean) {
              onCreateSubject?.(clean);
              onChange(clean);
            }
            setDraft('');
            setCreating(false);
          }}
          className="sd-btn-pri p-1"
          title="Save subject"
        >
          <Check className="h-3 w-3" aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={() => {
            onChange(prevValueRef.current);
            setDraft('');
            setCreating(false);
          }}
          className="sd-btn p-1"
          title="Cancel"
        >
          <X className="h-3 w-3" aria-hidden="true" />
        </button>
      </div>
    );
  }

  return (
    <select
      value={value}
      onChange={(e) => {
        if (e.target.value === '__NEW__') {
          prevValueRef.current = value;
          setDraft('');
          setCreating(true);
        } else {
          onChange(e.target.value);
        }
      }}
      className={`sd-input text-xs ${compact ? 'w-32 py-1' : ''}`}
    >
      {emptyLabel !== undefined && <option value="">{emptyLabel}</option>}
      {optionsList.map((s) => (
        <option key={s} value={s}>
          {s}
        </option>
      ))}
      <option value="__NEW__">+ New subject…</option>
    </select>
  );
}

// Subcomponent: Individual MCQ Deck Card (single elevation, clean unboxed metadata)
interface McqDeckCardProps {
  deck: QuizDeckSummary;
  isSelected: boolean;
  isDragging?: boolean;
  onDragStart?: (e: DragEvent<HTMLDivElement>) => void;
  onDragEnd?: () => void;
  onToggleSelect: () => void;
  onPlayClassic: () => void;
  onPlayBrawl: () => void;
  onEdit: () => void;
  onSendToFlashcards?: () => void;
  isConvertingToFlashcards?: boolean;
  onRemoveFromFolder?: () => void;
  isConfirmDeleting: boolean;
  onSetConfirmDeleting: (confirm: boolean) => void;
  onDelete: () => void;
  onOpenMove: () => void;
}

function McqDeckCard({
  deck,
  isSelected,
  isDragging,
  onDragStart,
  onDragEnd,
  onToggleSelect,
  onPlayClassic,
  onPlayBrawl,
  onEdit,
  onSendToFlashcards,
  isConvertingToFlashcards,
  onRemoveFromFolder,
  isConfirmDeleting,
  onSetConfirmDeleting,
  onDelete,
  onOpenMove,
}: McqDeckCardProps) {
  return (
    <div
      draggable={Boolean(onDragStart)}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      className={`group flex flex-col justify-between rounded-xl border p-3.5 transition-all ${
        onDragStart ? 'cursor-grab active:cursor-grabbing' : ''
      } ${isDragging ? 'scale-[0.98] opacity-40' : ''} ${
        isSelected
          ? 'border-[var(--e3)] bg-[color-mix(in_srgb,var(--e3)_6%,var(--card))]'
          : 'border-[var(--line)] bg-[var(--card)] hover:border-[var(--mute)]'
      }`}
    >
      <div>
        <div className="flex items-start gap-2">
          {onDragStart && (
            <GripVertical
              className="mt-0.5 h-4 w-4 shrink-0 text-[var(--mute)]/45 transition-colors group-hover:text-[var(--mute)]"
              aria-hidden="true"
            />
          )}
          <input
            type="checkbox"
            checked={isSelected}
            onChange={onToggleSelect}
            className="mt-1 shrink-0 cursor-pointer"
            aria-label={`Select ${deck.title}`}
          />
          <div className="min-w-0 flex-1">
            <h3 className="truncate font-semibold text-sm text-[var(--ink)]" title={deck.title}>
              {deck.title}
            </h3>
            <div className="font-mono-num mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--mute)] tabular-nums">
              <span className="font-semibold text-[var(--ink)]">{deck.cardCount} Qs</span>
              <span aria-hidden="true">·</span>
              <span>
                {deck.sections.length} topic{deck.sections.length === 1 ? '' : 's'}
              </span>
            </div>
          </div>
        </div>

        {deck.sections.length > 0 && (
          <p
            className="mt-2 truncate pl-10 text-[11px] text-[var(--mute)]"
            title={deck.sections.map((s) => `${s.name} (${s.count})`).join(' · ')}
          >
            {deck.sections.map((s) => `${s.name} (${s.count})`).join(' · ')}
          </p>
        )}
      </div>

      {/* Card Actions Footer */}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-1.5 border-t border-[var(--line)]/60 pt-2.5 text-[11px]">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onPlayClassic}
            title="Play in Live Quiz"
            className="sd-btn px-2 py-1 text-xs text-[var(--e3)] whitespace-nowrap shrink-0"
          >
            <Play className="h-3 w-3" aria-hidden="true" />
            <span>Quiz</span>
          </button>
          <button
            type="button"
            onClick={onPlayBrawl}
            title="Play in Monster Brawl"
            className="sd-btn px-2 py-1 text-xs text-[var(--bad)] whitespace-nowrap shrink-0"
          >
            <Swords className="h-3 w-3" aria-hidden="true" />
            <span>Brawl</span>
          </button>
        </div>

        <div className="flex items-center gap-1">
          {onSendToFlashcards && (
            <button
              type="button"
              disabled={isConvertingToFlashcards}
              onClick={onSendToFlashcards}
              title="Send to Flashcards"
              aria-label={`Send ${deck.title} to Flashcards`}
              className="cursor-pointer rounded p-1 text-[var(--mute)] hover:text-[var(--e2)] disabled:opacity-40"
            >
              {isConvertingToFlashcards ? (
                <RefreshCw className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Layers className="h-3.5 w-3.5" aria-hidden="true" />
              )}
            </button>
          )}
          <button
            type="button"
            onClick={onOpenMove}
            title="Move to Subject / Folder"
            className="cursor-pointer rounded p-1 text-[var(--mute)] hover:text-[var(--ink)]"
          >
            <MoveRight className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={onEdit}
            title="Edit Questions"
            className="cursor-pointer rounded p-1 text-[var(--mute)] hover:text-[var(--ink)]"
          >
            <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          {onRemoveFromFolder && (
            <button
              type="button"
              onClick={onRemoveFromFolder}
              title="Remove from Folder"
              className="cursor-pointer rounded p-1 text-[var(--mute)] hover:text-[var(--bad)]"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}
          {isConfirmDeleting ? (
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={onDelete}
                className="rounded bg-[var(--bad)] px-1.5 py-0.5 text-[10px] font-bold text-white"
              >
                Delete
              </button>
              <button
                type="button"
                onClick={() => onSetConfirmDeleting(false)}
                className="text-[10px] text-[var(--mute)]"
              >
                No
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => onSetConfirmDeleting(true)}
              title="Delete set"
              className="cursor-pointer rounded p-1 text-[var(--mute)] hover:text-[var(--bad)]"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
