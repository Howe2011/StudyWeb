import { ChangeEvent, DragEvent, FormEvent, lazy, memo, ReactNode, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpDown,
  BookOpen,
  Brain,
  Check,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Copy,
  Download,
  Edit3,
  FileSpreadsheet,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  Gamepad2,
  GitMerge,
  GripVertical,
  KeyRound,
  Layers,
  ListChecks,
  MoreHorizontal,
  MoveRight,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Square,
  Trash2,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import {
  ADAPTIVE_UPDATED_EVENT,
  AdaptiveMemoryRecord,
  AdaptiveStage,
  findAdaptiveRecord,
  loadAdaptiveMemoryMap,
  PracticeItemInput,
  resetAdaptiveDeckProgress,
} from '../lib/adaptivePractice';
import { useByokConfig } from '../lib/byokStore';
import { getCachedCloudDeckCards, readCachedCloudDecks } from '../lib/liveQuizCloud';
import {
  deleteMcqDeckApi,
  fetchMcqDecksApi,
  loadMcqDeckCardsApi,
  McqBackendMode,
  notifyMcqDecksUpdated,
  persistMcqDeckApi,
  updateMcqDeckFullApi,
  updateMcqDeckMetaApi,
  validateMcqEditorCards,
} from '../lib/mcqDeckApi';
import {
  dedupeExactCards,
  dedupeExactFlashcards,
  detachFlashcardsFromDeletedMcq,
  syncMcqToFlashcards,
} from '../lib/practiceSync';
import {
  ExportableDeckPayload,
  formatDecksAsBoldMcqText,
  formatDecksAsFlashcardsCsv,
  formatDecksAsJsonPack,
  formatDecksAsMcqCsv,
  sanitizeFileSlug,
  triggerTextDownload,
} from '../lib/practiceExport';
import {
  BOLD_MCQ_TEMPLATE,
  groupImportedMcqDecks,
  ParsedQuizCardInput,
  parseQuizInputText,
  SAMPLE_MCQ_CSV,
  SAMPLE_MCQ_TEXT,
} from '../lib/quizMcq';
import {
  assignDeckInWorkspaceFolders,
  isSameOrDescendantPath,
  nestFolderIntoTargetPath,
  normalizeFolderPath,
  partitionDecksByMcqFolders,
  renameFolderPathInWorkspace,
} from '../lib/folderTreeOps';
import {
  buildSubjectImportRegistry,
  createBatchFolderResolver,
  makeUniqueCopyName,
  resolveNonMergingFlashcardImportBatch,
  resolveNonMergingMcqImportGroups,
} from '../lib/importConflictOps';
import { extractExplicitHighlightSpans, stripInlineRichTags } from '../lib/inlineRichText';
import { parseUniversalStudyImport } from '../lib/smartImporter';
import { SESSION_STYLE_META, StudySessionStyle } from '../lib/studySessionBuilder';
import { applyFlashcardReview, makeId, upsertActiveStudyMinute } from '../lib/workspaceStore';
import type { AppNavigateFn, PracticeRouteMode } from '../app/navigation';
import {
  buildPracticeSubjectCatalog,
  buildUnifiedDecksForSubjectOption,
  filterUnifiedDecksByActivity,
  isUncategorizedSubjectId,
  PracticeActivityFilter,
  SubjectOptionItem,
  UNCATEGORIZED_SUBJECT_ID,
  UNCATEGORIZED_SUBJECT_LABEL,
  UnifiedDeckEntry,
} from '../features/practice/practiceCatalog';
import {
  deriveFlashcardSrsRating,
  makeLearningItemAdaptiveKey,
  PracticeOutcomeFormat,
  resolveFlashcardForPracticeItem,
} from '../domain/learning';
import { resolveSourceNoteForDeck } from '../domain/resources';
import {
  DeckSnapshot,
  McqFolderGroup,
  QuizDeckSummary,
  SharedStudyItem,
  StudyFlashcard,
  StudySubject,
  WorkspaceData,
  WorkspaceTab,
} from '../types';
import { ByokQuickModal } from './ByokQuickModal';
import type { QuizLaunchRequest } from './QuizView';

const LazyFlashcardsView = lazy(() =>
  import('./FlashcardsView').then((m) => ({ default: m.FlashcardsView }))
);
const LazyLiveQuizView = lazy(() =>
  import('./LiveQuizView').then((m) => ({ default: m.LiveQuizView }))
);
const LazyProgressivePracticePlayer = lazy(() =>
  import('./ProgressivePracticePlayer').then((m) => ({ default: m.ProgressivePracticePlayer }))
);
const MemoFlashcardsView = memo(LazyFlashcardsView);

function PracticePlayerFallback({ label }: { label: string }) {
  return (
    <div
      className="flex h-full min-h-[240px] w-full items-center justify-center p-8 text-xs font-medium text-[var(--muted)]"
      role="status"
      aria-live="polite"
    >
      <div className="flex items-center gap-2.5">
        <span className="h-4 w-4 animate-spin rounded-full border-2 border-[var(--line)] border-t-[var(--brand)]" />
        <span>{label}</span>
      </div>
    </div>
  );
}

const PRACTICE_DRAG_MIME = 'application/x-studyweb-practice-drag';

export type PracticeSubMode = PracticeRouteMode;

type InternalPracticeMode = 'library' | 'flashcards' | 'live';

function toInternalPracticeMode(m?: PracticeSubMode): InternalPracticeMode {
  if (m === 'flashcards') return 'flashcards';
  if (m === 'live') return 'live';
  return 'library';
}

export interface PracticeDeckLaunchRequest {
  deckId?: string;
  itemId?: string;
  mode: PracticeSubMode;
  subjectId?: string;
  nonce: number;
}

interface PracticeViewProps {
  workspace: WorkspaceData;
  selectedSubjectId: string;
  onSelectSubjectId: (id: string) => void;
  onUpdateWorkspace: (updater: (prev: WorkspaceData) => WorkspaceData) => void;
  onOpenImport: () => void;
  onShareDeck: (subjectId: string, sectionName: string, topicId?: string) => void;
  getExistingDeckShare?: (
    subjectId: string,
    sectionName?: string,
    topicId?: string
  ) => SharedStudyItem | null;
  onPublishDeckChanges?: (
    subjectId: string,
    sectionName?: string,
    topicId?: string
  ) => Promise<{ ok: boolean; shareCode?: string; error?: string }>;
  launchTopicFilter?: { topicId: string; autoStart?: boolean; nonce: number } | null;
  onConsumeLaunchTopic?: () => void;
  launchDeckRequest?: PracticeDeckLaunchRequest | null;
  onConsumeLaunchDeck?: () => void;
  onActiveDeckChange?: (deckId: string | null) => void;
  deckSnapshot: DeckSnapshot;
  defaultNickname: string;
  initialMode?: PracticeSubMode;
  modeNonce?: number;
  onModeChange?: (mode: PracticeSubMode) => void;
  isActiveTab?: boolean;
  pendingQuizLaunch?: QuizLaunchRequest | null;
  onConsumeQuizLaunch?: () => void;
  onNavigate: AppNavigateFn;
  onReturnToLastNotes?: () => void;
  sidebarOpen?: boolean;
  onLibrarySidebarActiveChange?: (active: boolean) => void;
}

const SUBJECT_PALETTE = ['#2F5F8A', '#0D9488', '#D97706', '#9333EA', '#DC2626', '#2563EB'];

function PracticeViewInner({
  workspace,
  selectedSubjectId,
  onSelectSubjectId,
  onUpdateWorkspace,
  onOpenImport,
  onShareDeck,
  getExistingDeckShare,
  onPublishDeckChanges,
  launchTopicFilter,
  onConsumeLaunchTopic,
  launchDeckRequest,
  onConsumeLaunchDeck,
  onActiveDeckChange,
  deckSnapshot,
  defaultNickname,
  initialMode = 'library',
  modeNonce = 0,
  onModeChange,
  isActiveTab = true,
  pendingQuizLaunch,
  onConsumeQuizLaunch,
  onNavigate,
  onReturnToLastNotes,
  sidebarOpen = true,
  onLibrarySidebarActiveChange,
}: PracticeViewProps) {
  const byokConfig = useByokConfig();

  const [mode, setMode] = useState<InternalPracticeMode>(() => {
    try {
      if (sessionStorage.getItem('studydeck_live_quiz_session')) return 'live';
    } catch {
      // ignore
    }
    return toInternalPracticeMode(initialMode);
  });
  const [liveMounted, setLiveMounted] = useState<boolean>(() => {
    try {
      return Boolean(sessionStorage.getItem('studydeck_live_quiz_session')) || initialMode === 'live';
    } catch {
      return initialMode === 'live';
    }
  });
  const [localQuizLaunch, setLocalQuizLaunch] = useState<QuizLaunchRequest | null>(null);
  const [mcqRefreshNonce, setMcqRefreshNonce] = useState(0);
  const [liveResetNonce, setLiveResetNonce] = useState(0);

  const [fcExternalLaunch, setFcExternalLaunch] = useState<{
    subjectId: string;
    deckKey?: string;
    sourceMcqDeckId?: string;
    cardIds?: string[];
    initialItemId?: string;
    deckName?: string;
    deckNames?: string[];
    screen?: 'setup' | 'play' | 'manage';
    manageSubTab?: 'browse' | 'add';
    algo?: 'smart' | 'cram';
    nonce: number;
  } | null>(null);

  // Sync external navigation triggers into PracticeView
  const lastModeNonceRef = useRef<number>(modeNonce);
  useEffect(() => {
    if (modeNonce !== lastModeNonceRef.current) {
      lastModeNonceRef.current = modeNonce;
      setProgressiveSession(null);
      const nextInternal = toInternalPracticeMode(initialMode);
      setMode(nextInternal);
      if (nextInternal === 'live') {
        setLiveMounted(true);
        if (!pendingQuizLaunch) {
          setLiveResetNonce((n) => n + 1);
        }
      }
    }
  }, [initialMode, modeNonce, pendingQuizLaunch]);

  useEffect(() => {
    if (launchTopicFilter?.topicId) {
      setProgressiveSession(null);
      setMode('flashcards');
    }
  }, [launchTopicFilter]);

  useEffect(() => {
    if (pendingQuizLaunch) {
      setProgressiveSession(null);
      setLiveMounted(true);
      setMode('live');
    }
  }, [pendingQuizLaunch]);

  useEffect(() => {
    if (mode === 'live') setLiveMounted(true);
    if (isActiveTab) {
      onModeChange?.(mode);
    }
  }, [mode, isActiveTab, onModeChange]);

  // MCQ Decks backend state (seeded synchronously from local cache for instant render)
  const [mcqDecks, setMcqDecks] = useState<QuizDeckSummary[]>(() => readCachedCloudDecks());
  const [backendMode, setBackendMode] = useState<McqBackendMode>('server');
  const [loadingMcqs, setLoadingMcqs] = useState(() => readCachedCloudDecks().length === 0);
  const backendModeRef = useRef<McqBackendMode>(backendMode);
  backendModeRef.current = backendMode;
  const mcqDecksRef = useRef<QuizDeckSummary[]>(mcqDecks);
  mcqDecksRef.current = mcqDecks;

  const refreshMcqDecks = useCallback(
    async (modeOverride?: McqBackendMode, opts?: { force?: boolean }) => {
      const target = modeOverride ?? backendModeRef.current;
      if (mcqDecksRef.current.length === 0) {
        setLoadingMcqs(true);
      }
      try {
        const { decks: loaded, mode: resolvedMode } = await fetchMcqDecksApi(target, opts);
        setMcqDecks(loaded);
        setBackendMode(resolvedMode);
      } catch {
        // non-fatal; user still sees flashcards
      } finally {
        setLoadingMcqs(false);
      }
    },
    []
  );

  useEffect(() => {
    void refreshMcqDecks();
  }, [refreshMcqDecks]);

  useEffect(() => {
    const onMcqUpdated = () => {
      setMcqDecks(readCachedCloudDecks());
      void refreshMcqDecks(undefined, { force: true });
    };
    window.addEventListener('studyweb:mcq-decks-updated', onMcqUpdated);
    return () => window.removeEventListener('studyweb:mcq-decks-updated', onMcqUpdated);
  }, [refreshMcqDecks]);

  // Feedback banners
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!infoMsg) return;
    const t = window.setTimeout(() => setInfoMsg(null), 5000);
    return () => window.clearTimeout(t);
  }, [infoMsg]);

  // BYOK Quick Modal (used for AI grading key setup)
  const [byokModalOpen, setByokModalOpen] = useState(false);
  const [byokReason, setByokReason] = useState<string | undefined>(undefined);
  const [creatingFlashcardsKey, setCreatingFlashcardsKey] = useState<string | null>(null);

  // Export modal state
  const [exportModalState, setExportModalState] = useState<{
    label: string;
    payloads: ExportableDeckPayload[];
    loading: boolean;
    copied: boolean;
  } | null>(null);

  // Varied Adaptive Practice Session
  const [sessionStyle, setSessionStyle] = useState<StudySessionStyle>('varied');
  const [progressiveSession, setProgressiveSession] = useState<{
    title: string;
    items: PracticeItemInput[];
    entries: UnifiedDeckEntry[];
    style: StudySessionStyle;
    initialItemId?: string;
  } | null>(null);
  const [loadingProgressiveKey, setLoadingProgressiveKey] = useState<string | null>(null);
  const [adaptiveMemoryTick, setAdaptiveMemoryTick] = useState(0);

  // Library navigation, selection & search
  const [searchQuery, setSearchQuery] = useState('');
  const [activityFilter, setActivityFilter] = useState<PracticeActivityFilter>('all');
  const [deckSortMode, setDeckSortMode] = useState<'default' | 'alpha' | 'due' | 'weakest' | 'size'>('default');
  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(new Set());
  const [selectedDeckKeys, setSelectedDeckKeys] = useState<Set<string>>(new Set());
  const [showMergeModal, setShowMergeModal] = useState(false);
  const [mergeSourceEntries, setMergeSourceEntries] = useState<UnifiedDeckEntry[]>([]);
  const [mergeSubjectSnapshot, setMergeSubjectSnapshot] = useState<SubjectOptionItem | null>(null);
  const [mergeTitleDraft, setMergeTitleDraft] = useState('');
  const [mergingDecks, setMergingDecks] = useState(false);
  const [confirmBatchDelete, setConfirmBatchDelete] = useState(false);
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchMoveOpen, setBatchMoveOpen] = useState(false);

  const adaptiveMapSnapshot = useMemo(() => {
    void adaptiveMemoryTick;
    return loadAdaptiveMemoryMap();
  }, [adaptiveMemoryTick]);

  // Immediately refresh deck mastery & progress bars when Flashcards, Live Quiz, Monster Brawl,
  // or Practice updates global adaptive records (no page refresh needed).
  useEffect(() => {
    const bump = () => setAdaptiveMemoryTick((n) => n + 1);
    const onStorage = (e: StorageEvent) => {
      if (!e.key || e.key.startsWith('studydeck_adaptive_')) bump();
    };
    window.addEventListener(ADAPTIVE_UPDATED_EVENT, bump);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(ADAPTIVE_UPDATED_EVENT, bump);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const countMasteredForEntry = useCallback(
    (entry: UnifiedDeckEntry, map: Record<string, AdaptiveMemoryRecord>): number => {
      const total = Math.max(entry.flashcards.length, entry.mcqDeck?.cardCount || 0);
      if (total === 0) return 0;
      const seenQ = new Set<string>();
      const normQ = (q: string) =>
        stripInlineRichTags(q).replace(/\s+/g, ' ').trim().toLowerCase();
      let mastered = 0;

      for (const fc of entry.flashcards) {
        const key = fc.learningItemId || normQ(fc.q);
        if (key) seenQ.add(key);
        if (normQ(fc.q)) seenQ.add(normQ(fc.q));
        const rec = findAdaptiveRecord(
          {
            learningItemId: fc.learningItemId,
            sourceMcqDeckId: fc.sourceMcqDeckId,
            sourceMcqCardId: fc.sourceMcqCardId,
            subjectName: entry.subjectName,
            section: entry.title,
            question: fc.q,
          },
          map
        ).rec;
        if (rec ? rec.stage >= 4 : fc.box >= 4) mastered += 1;
      }

      if (entry.mcqDeck) {
        const cachedCards = getCachedCloudDeckCards(entry.mcqDeck.id);
        if (cachedCards && cachedCards.length > 0) {
          for (const mc of cachedCards) {
            const mcLid =
              mc.learningItemId?.trim() ||
              (entry.mcqDeck.id && mc.cardId ? `li:${entry.mcqDeck.id}:${mc.cardId}` : '');
            const key = mcLid || normQ(mc.question);
            if (!key || seenQ.has(key) || (mcLid && seenQ.has(mcLid)) || seenQ.has(normQ(mc.question))) {
              continue;
            }
            seenQ.add(key);
            if (normQ(mc.question)) seenQ.add(normQ(mc.question));
            const rec = findAdaptiveRecord(
              {
                learningItemId: mcLid || undefined,
                sourceMcqDeckId: entry.mcqDeck.id,
                sourceMcqCardId: mc.cardId,
                subjectName: entry.subjectName,
                section: mc.section || entry.title,
                question: mc.question,
              },
              map
            ).rec;
            if (rec && rec.stage >= 4) mastered += 1;
          }
        } else if (entry.flashcards.length === 0) {
          const subjLower = entry.subjectName.trim().toLowerCase();
          const secLower = entry.title.trim().toLowerCase();
          let fallbackMastered = 0;
          for (const rec of Object.values(map)) {
            if (
              rec.stage >= 4 &&
              (rec.subjectName || '').trim().toLowerCase() === subjLower &&
              (rec.section || '').trim().toLowerCase() === secLower
            ) {
              fallbackMastered += 1;
            }
          }
          mastered = Math.min(total, fallbackMastered);
        }
      }

      return Math.min(total, mastered);
    },
    []
  );

  useEffect(() => {
    onLibrarySidebarActiveChange?.(!progressiveSession && mode !== 'live');
  }, [mode, progressiveSession, onLibrarySidebarActiveChange]);

  // Unified Subject directory combining workspace.subjects, extra MCQ subjects, and Uncategorized items
  const subjectCatalog = useMemo<SubjectOptionItem[]>(
    () =>
      buildPracticeSubjectCatalog(
        workspace.subjects,
        workspace.mcqSubjects,
        workspace.flashcards,
        mcqDecks
      ),
    [workspace.subjects, workspace.mcqSubjects, workspace.flashcards, mcqDecks]
  );

  // Active dedicated subject (supports real subjects, MCQ-only virtual subjects, and Uncategorized)
  const activeSubject = useMemo<SubjectOptionItem | null>(() => {
    if (selectedSubjectId && selectedSubjectId !== 'ALL') {
      const byId = subjectCatalog.find((s) => s.id === selectedSubjectId);
      if (byId) return byId;
    }
    const withContent = subjectCatalog.find(
      (s) => buildUnifiedDecksForSubjectOption(s, workspace.flashcards, mcqDecks).length > 0
    );
    return withContent || subjectCatalog[0] || null;
  }, [subjectCatalog, selectedSubjectId, workspace.flashcards, mcqDecks]);

  useEffect(() => {
    if (
      activeSubject &&
      (activeSubject.isRegisteredSubject || activeSubject.isUncategorized) &&
      selectedSubjectId !== activeSubject.id
    ) {
      onSelectSubjectId(activeSubject.id);
    }
  }, [activeSubject, selectedSubjectId, onSelectSubjectId]);

  useEffect(() => {
    setSelectedDeckKeys(new Set());
  }, [activeSubject?.id]);

  const ensureWorkspaceSubjectId = useCallback(
    (subjNameRaw: string): string => {
      const clean = (subjNameRaw || '').trim();
      if (!clean || clean.toLowerCase() === 'uncategorized') return '';
      const existing = workspace.subjects.find(
        (s) => s.name.trim().toLowerCase() === clean.toLowerCase()
      );
      if (existing) return existing.id;
      const newId = makeId('subj');
      const nowIso = new Date().toISOString();
      const newSubj: StudySubject = {
        id: newId,
        name: clean,
        examBoard: 'Revision',
        color: SUBJECT_PALETTE[workspace.subjects.length % SUBJECT_PALETTE.length],
        examDate: '',
        weight: 2,
        createdAt: nowIso,
      };
      onUpdateWorkspace((prev) => ({
        ...prev,
        subjects: [...prev.subjects, newSubj],
        updatedAt: nowIso,
      }));
      return newId;
    },
    [workspace.subjects, onUpdateWorkspace]
  );

  // Full sorted unified decks for the active subject
  const unifiedSubjectDecks = useMemo<UnifiedDeckEntry[]>(() => {
    const list = buildUnifiedDecksForSubjectOption(activeSubject, workspace.flashcards, mcqDecks);
    const computeMasteryRatio = (entry: UnifiedDeckEntry): number => {
      const count = Math.max(entry.flashcards.length, entry.mcqDeck?.cardCount || 0);
      if (count === 0) return 0;
      return countMasteredForEntry(entry, adaptiveMapSnapshot) / count;
    };

    return [...list].sort((a, b) => {
      if (deckSortMode === 'due') {
        if (b.dueCount !== a.dueCount) return b.dueCount - a.dueCount;
      } else if (deckSortMode === 'weakest') {
        const diff = computeMasteryRatio(a) - computeMasteryRatio(b);
        if (Math.abs(diff) > 0.001) return diff;
      } else if (deckSortMode === 'size') {
        const sa = Math.max(a.flashcards.length, a.mcqDeck?.cardCount || 0);
        const sb = Math.max(b.flashcards.length, b.mcqDeck?.cardCount || 0);
        if (sb !== sa) return sb - sa;
      }
      return a.title.localeCompare(b.title);
    });
  }, [
    activeSubject,
    workspace.flashcards,
    mcqDecks,
    deckSortMode,
    adaptiveMapSnapshot,
    countMasteredForEntry,
  ]);

  const filteredSubjectDecks = useMemo<UnifiedDeckEntry[]>(
    () =>
      filterUnifiedDecksByActivity(unifiedSubjectDecks, {
        query: searchQuery,
        activityFilter,
      }),
    [unifiedSubjectDecks, searchQuery, activityFilter]
  );

  // MCQ / Practice folders for active subject (strictly isolated from Flashcards deckGroups)
  const subjectFolderBundles = useMemo(() => {
    if (!activeSubject) {
      return {
        folders: [] as Array<{ id: string; name: string; source: 'fc' | 'mcq'; decks: UnifiedDeckEntry[] }>,
        unfoldered: [] as UnifiedDeckEntry[],
      };
    }

    const activeSubjLower = activeSubject.name.trim().toLowerCase();
    const mcqFolders = (workspace.mcqFolders || []).filter((f) => {
      const fSubj = (f.subject || '').trim().toLowerCase();
      if (activeSubject.isUncategorized) {
        return fSubj === '' || fSubj === 'uncategorized';
      }
      return fSubj === activeSubjLower;
    });

    const isFiltered = Boolean(searchQuery.trim() || activityFilter !== 'all');
    const { bundles, unfoldered } = partitionDecksByMcqFolders(
      mcqFolders,
      filteredSubjectDecks,
      (d) => ({ key: d.key, title: d.title, mcqId: d.mcqDeck?.id })
    );

    const visibleBundles = isFiltered
      ? bundles.filter((b) => b.decks.length > 0)
      : bundles;

    return {
      folders: visibleBundles.map(({ folder, decks }) => ({
        id: folder.id,
        name: folder.name,
        source: 'mcq' as const,
        decks,
      })),
      unfoldered,
    };
  }, [activeSubject, workspace.mcqFolders, filteredSubjectDecks, searchQuery, activityFilter]);

  interface PracticeFolderTreeNode {
    nodeKey: string;
    segment: string;
    fullPath: string;
    bundle?: { id: string; name: string; source: 'fc' | 'mcq'; decks: UnifiedDeckEntry[] };
    children: PracticeFolderTreeNode[];
    allDecks: UnifiedDeckEntry[];
    allMcqIds: string[];
    totalCards: number;
  }

  const folderTreeNodes = useMemo<PracticeFolderTreeNode[]>(() => {
    const roots: PracticeFolderTreeNode[] = [];
    const nodeByKey = new Map<string, PracticeFolderTreeNode>();

    for (const bundle of subjectFolderBundles.folders) {
      const segments = bundle.name
        .split(/\s*\/\s*/)
        .map((s) => s.trim())
        .filter(Boolean);
      const effectiveSegs = segments.length ? segments : [bundle.name.trim() || 'Folder'];
      let parentChildren = roots;
      let pathParts: string[] = [];

      effectiveSegs.forEach((seg, idx) => {
        pathParts = [...pathParts, seg];
        const fullPath = pathParts.join(' / ');
        const nodeKey = fullPath.toLowerCase();
        let node = nodeByKey.get(nodeKey);
        if (!node) {
          node = {
            nodeKey,
            segment: seg,
            fullPath,
            children: [],
            allDecks: [],
            allMcqIds: [],
            totalCards: 0,
          };
          nodeByKey.set(nodeKey, node);
          parentChildren.push(node);
        }
        if (idx === effectiveSegs.length - 1) {
          node.bundle = bundle;
        }
        parentChildren = node.children;
      });
    }

    const finalize = (node: PracticeFolderTreeNode) => {
      const deckMap = new Map<string, UnifiedDeckEntry>();
      for (const d of node.bundle?.decks || []) {
        deckMap.set(d.key, d);
      }
      for (const child of node.children) {
        finalize(child);
        for (const d of child.allDecks) {
          deckMap.set(d.key, d);
        }
      }
      node.allDecks = Array.from(deckMap.values());
      node.allMcqIds = node.allDecks.map((d) => d.mcqDeck?.id).filter(Boolean) as string[];
      node.totalCards = node.allDecks.reduce((sum, d) => sum + d.flashcards.length, 0);
    };

    roots.forEach(finalize);
    return roots;
  }, [subjectFolderBundles.folders]);

  // Subject counts helper for sidebar (counts canonical unified entries without collapsing unrelated same-title decks)
  const subjectStatsMap = useMemo(() => {
    const map = new Map<string, { decks: number; cards: number; mcqs: number }>();
    for (const s of subjectCatalog) {
      const entries = buildUnifiedDecksForSubjectOption(s, workspace.flashcards, mcqDecks);
      let cards = 0;
      let mcqs = 0;
      for (const e of entries) {
        cards += e.flashcards.length;
        if (e.mcqDeck) mcqs += 1;
      }
      map.set(s.id, { decks: entries.length, cards, mcqs });
    }
    return map;
  }, [subjectCatalog, workspace.flashcards, mcqDecks]);

  // Subject & Folder Modals state
  const [showNewSubjectModal, setShowNewSubjectModal] = useState(false);
  const [newSubjectDraft, setNewSubjectDraft] = useState('');
  const [renamingSubjectId, setRenamingSubjectId] = useState<string | null>(null);
  const [renameSubjectDraft, setRenameSubjectDraft] = useState('');
  const [confirmDeleteSubject, setConfirmDeleteSubject] = useState<SubjectOptionItem | null>(null);
  const [deletingSubjectBusy, setDeletingSubjectBusy] = useState(false);

  const [inlineNewFolderOpen, setInlineNewFolderOpen] = useState(false);
  const [inlineNewFolderName, setInlineNewFolderName] = useState('');
  const [renamingFolderKey, setRenamingFolderKey] = useState<string | null>(null);
  const [renameFolderDraft, setRenameFolderDraft] = useState('');
  const [addingSubfolderForKey, setAddingSubfolderForKey] = useState<string | null>(null);
  const [subfolderDraft, setSubfolderDraft] = useState('');
  const [confirmDeleteFolderKey, setConfirmDeleteFolderKey] = useState<string | null>(null);

  // Deck Actions: Quick Move Popover / Delete / Rename / Actions Menu
  const [quickMoveEntryKey, setQuickMoveEntryKey] = useState<string | null>(null);
  const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null);
  const [renamingEntryKey, setRenamingEntryKey] = useState<string | null>(null);
  const [renameEntryDraft, setRenameEntryDraft] = useState('');
  const [deckMenuKey, setDeckMenuKey] = useState<string | null>(null);

  useEffect(() => {
    if (!deckMenuKey) return;
    const closeMenu = () => setDeckMenuKey(null);
    window.addEventListener('click', closeMenu);
    return () => window.removeEventListener('click', closeMenu);
  }, [deckMenuKey]);

  useEffect(() => {
    if (selectedDeckKeys.size === 0) {
      setConfirmBatchDelete(false);
      setBatchMoveOpen(false);
    }
  }, [selectedDeckKeys.size]);

  // Unified Create Deck Modal (MCQ Quiz OR Flashcards OR Paste/CSV)
  const [showMcqCreator, setShowMcqCreator] = useState(false);
  const [creatorTab, setCreatorTab] = useState<'builder' | 'flashcards' | 'paste'>('builder');
  const [savingMcq, setSavingMcq] = useState(false);
  const [builderTitle, setBuilderTitle] = useState('');
  const [builderSubject, setBuilderSubject] = useState('General');
  const [builderFolderId, setBuilderFolderId] = useState('');
  const [builderNewFolderName, setBuilderNewFolderName] = useState('');
  const [builderQ, setBuilderQ] = useState('');
  const [builderOpts, setBuilderOpts] = useState<string[]>(['', '', '', '']);
  const [builderCorrectIdx, setBuilderCorrectIdx] = useState(0);
  const [builderCards, setBuilderCards] = useState<
    Array<{
      id: string;
      question: string;
      answer: string;
      section: string;
      options: string[];
      correctIndex: number;
    }>
  >([]);

  // Flashcard creation tab inside + New Deck modal
  const [fcDeckTitle, setFcDeckTitle] = useState('');
  const [fcDeckSubject, setFcDeckSubject] = useState('General');
  const [fcDeckFolderId, setFcDeckFolderId] = useState('');
  const [fcDeckNewFolderName, setFcDeckNewFolderName] = useState('');
  const [fcSingleQ, setFcSingleQ] = useState('');
  const [fcSingleA, setFcSingleA] = useState('');
  const [fcBatchLines, setFcBatchLines] = useState('');

  const [importTitle, setImportTitle] = useState('');
  const [importSubject, setImportSubject] = useState('General');
  const [importFolderId, setImportFolderId] = useState('');
  const [importNewFolderName, setImportNewFolderName] = useState('');
  const [csvText, setCsvText] = useState('');
  const [autoConvertToFlashcards, setAutoConvertToFlashcards] = useState(true);
  const [templateCopied, setTemplateCopied] = useState(false);
  const csvFileRef = useRef<HTMLInputElement | null>(null);

  const csvParsed = useMemo(() => {
    if (!csvText.trim()) return { cards: [] as ParsedQuizCardInput[], mcqCount: 0 };
    return parseQuizInputText(csvText);
  }, [csvText]);

  const csvStructure = useMemo(() => {
    const plan = groupImportedMcqDecks({
      cards: csvParsed.cards,
      defaultSubject: importSubject,
      importTitle,
    });
    const sections = new Set<string>();
    for (const c of csvParsed.cards) {
      const hasSec =
        c.hasExplicitSection !== undefined
          ? c.hasExplicitSection
          : Boolean(c.section && c.section !== 'General');
      if (hasSec && c.section?.trim()) sections.add(c.section.trim());
    }
    return {
      folders: plan.distinctFolders,
      decks: plan.distinctDecks,
      sections: Array.from(sections),
      subjects: plan.distinctSubjects.filter((s) => s !== 'General'),
      hasSubDecks: plan.hasSubDecks,
      hasStructure:
        plan.hasSubDecks ||
        plan.distinctFolders.length > 0 ||
        plan.distinctSubjects.some((s) => s !== (importSubject.trim() || 'General')),
    };
  }, [csvParsed.cards, importSubject, importTitle]);

  const fcBatchParsed = useMemo(() => {
    if (!fcBatchLines.trim()) {
      return {
        cards: [] as Array<{
          q: string;
          a: string;
          sectionName?: string;
          deck?: string;
          hasExplicitDeck?: boolean;
          folder?: string;
          subfolder?: string;
          subject?: string;
        }>,
        mcqCards: [] as ParsedQuizCardInput[],
        folders: [] as string[],
        decks: [] as string[],
        sections: [] as string[],
        subjects: [] as string[],
        hasSubDecks: false,
        hasStructure: false,
      };
    }
    const parsed = parseUniversalStudyImport(fcBatchLines, { deckDelimiter: 'auto' });
    const cards = parsed.cards.filter((c) => c.q.trim() && c.a.trim());
    const mcqCards = (parsed.mcqCards || []).filter((c) => c.question.trim() && c.answer.trim());
    const folders = new Set<string>();
    const decks = new Set<string>();
    const sections = new Set<string>();
    const subjects = new Set<string>();
    let hasSubDecks = false;
    if (mcqCards.length > 0) {
      const plan = groupImportedMcqDecks({
        cards: mcqCards,
        defaultSubject: fcDeckSubject,
        importTitle: fcDeckTitle,
      });
      hasSubDecks = plan.hasSubDecks;
      plan.distinctFolders.forEach((f) => folders.add(f));
      plan.distinctDecks.forEach((d) => decks.add(d));
      plan.distinctSubjects.filter((s) => s !== 'General').forEach((s) => subjects.add(s));
      for (const m of mcqCards) {
        if (m.section && m.section !== 'General') {
          sections.add(m.section.trim());
        }
      }
    } else {
      for (const c of cards) {
        const f = (c.folder || '').trim();
        const sf = (c.subfolder || '').trim();
        const fol = f && sf && sf.toLowerCase() !== f.toLowerCase() ? `${f} / ${sf}` : f || sf;
        if (fol) folders.add(fol);
        if (c.subject?.trim()) subjects.add(c.subject.trim());
        if (
          c.sectionName &&
          c.sectionName !== 'Imported Deck' &&
          c.sectionName !== 'Imported MCQ Quiz' &&
          c.sectionName !== 'Imported Quiz' &&
          c.sectionName !== 'General'
        ) {
          decks.add(c.sectionName);
        }
      }
      hasSubDecks = decks.size >= 2;
    }
    return {
      cards,
      mcqCards,
      folders: Array.from(folders),
      decks: Array.from(decks),
      sections: Array.from(sections),
      subjects: Array.from(subjects),
      hasSubDecks,
      hasStructure: hasSubDecks || folders.size > 0 || decks.size > 0 || subjects.size > 0,
    };
  }, [fcBatchLines, fcDeckSubject, fcDeckTitle]);

  // Inline Edit MCQ Deck Modal
  const [editingMcqDeck, setEditingMcqDeck] = useState<QuizDeckSummary | null>(null);
  const [editMcqTitle, setEditMcqTitle] = useState('');
  const [editMcqSubject, setEditMcqSubject] = useState('General');
  const [editMcqCards, setEditMcqCards] = useState<
    Array<{
      id: string;
      question: string;
      answer: string;
      section: string;
      options: string[];
      correctIndex: number;
    }>
  >([]);
  const [loadingEditMcq, setLoadingEditMcq] = useState(false);
  const [savingEditMcq, setSavingEditMcq] = useState(false);

  // Drag & drop state (backed by ref + rAF so dragstart never cancels on synchronous re-render)
  type PracticeDragPayload =
    | { type: 'deck'; entry: UnifiedDeckEntry }
    | {
        type: 'folder';
        folderId?: string;
        source?: 'fc' | 'mcq';
        fullPath: string;
        subjectId: string;
        subjectName: string;
      };
  const [dragPayload, setDragPayload] = useState<PracticeDragPayload | null>(null);
  const dragPayloadRef = useRef<PracticeDragPayload | null>(null);
  const dragRafRef = useRef<number | null>(null);
  const [dropTargetKey, setDropTargetKey] = useState<string | null>(null);

  const startPracticeDrag = (
    e: DragEvent<HTMLElement>,
    payload: PracticeDragPayload,
    label: string
  ) => {
    if (dragRafRef.current !== null) {
      cancelAnimationFrame(dragRafRef.current);
      dragRafRef.current = null;
    }
    dragPayloadRef.current = payload;
    e.dataTransfer.effectAllowed = 'move';
    try {
      e.dataTransfer.setData(
        PRACTICE_DRAG_MIME,
        JSON.stringify(
          payload.type === 'deck'
            ? { type: 'deck', key: payload.entry.key }
            : { type: 'folder', fullPath: payload.fullPath }
        )
      );
    } catch {
      // Ignore environments disallowing custom MIME types
    }
    e.dataTransfer.setData('text/plain', label);
    dragRafRef.current = requestAnimationFrame(() => {
      dragRafRef.current = null;
      if (dragPayloadRef.current === payload) {
        setDragPayload(payload);
      }
    });
  };

  const clearPracticeDrag = () => {
    if (dragRafRef.current !== null) {
      cancelAnimationFrame(dragRafRef.current);
      dragRafRef.current = null;
    }
    dragPayloadRef.current = null;
    setDragPayload(null);
    setDropTargetKey(null);
  };

  const toggleFolder = (folderId: string) => {
    setCollapsedFolders((prev) => {
      const next = new Set(prev);
      if (next.has(folderId)) next.delete(folderId);
      else next.add(folderId);
      return next;
    });
  };

  const handleCreateSubject = (e: FormEvent) => {
    e.preventDefault();
    const clean = newSubjectDraft.trim();
    if (!clean) return;
    const id = ensureWorkspaceSubjectId(clean);
    onSelectSubjectId(id);
    setNewSubjectDraft('');
    setShowNewSubjectModal(false);
    setInfoMsg(`Opened subject "${clean}".`);
  };

  const handleRenameSubject = async (subj: SubjectOptionItem, nextRaw: string) => {
    const nextName = nextRaw.trim();
    setRenamingSubjectId(null);
    if (!nextName || nextName === subj.name) return;

    const matchingMcqs = mcqDecks.filter(
      (d) => ((d.subject || 'General').trim() || 'General').toLowerCase() === subj.name.toLowerCase()
    );
    try {
      let latestMode = backendMode;
      for (const d of matchingMcqs) {
        latestMode = await updateMcqDeckMetaApi(latestMode, d.id, { subject: nextName });
      }
      if (latestMode !== backendMode) setBackendMode(latestMode);

      onUpdateWorkspace((prev) => ({
        ...prev,
        subjects: prev.subjects.map((s) =>
          s.id === subj.id ? { ...s, name: nextName } : s
        ),
        mcqSubjects: (prev.mcqSubjects || []).map((s) =>
          s.toLowerCase() === subj.name.toLowerCase() ? nextName : s
        ),
        mcqFolders: (prev.mcqFolders || []).map((f) =>
          f.subject.toLowerCase() === subj.name.toLowerCase() ? { ...f, subject: nextName } : f
        ),
        updatedAt: new Date().toISOString(),
      }));

      await refreshMcqDecks(latestMode);
      setMcqRefreshNonce((n) => n + 1);
      setInfoMsg(`Renamed subject to "${nextName}".`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not rename subject.');
    }
  };

  const handleDeleteSubject = async (subj: SubjectOptionItem) => {
    if (deletingSubjectBusy) return;
    setDeletingSubjectBusy(true);
    setErrorMsg(null);
    const subjLower = subj.name.trim().toLowerCase();
    const matchingMcqs = mcqDecks.filter(
      (d) => ((d.subject || 'General').trim() || 'General').toLowerCase() === subjLower
    );
    const nextRemaining = subjectCatalog.filter(
      (item) => item.id !== subj.id && item.name.trim().toLowerCase() !== subjLower
    );

    try {
      let latestMode = backendMode;
      if (matchingMcqs.length > 0) {
        const modes = await Promise.all(
          matchingMcqs.map((d) =>
            deleteMcqDeckApi(backendMode, d.id, { suppressEvent: true }).catch(() => backendMode)
          )
        );
        latestMode = modes[modes.length - 1] ?? backendMode;
        if (latestMode !== backendMode) setBackendMode(latestMode);
        notifyMcqDecksUpdated();
      }

      onUpdateWorkspace((prev) => ({
        ...prev,
        subjects: prev.subjects.filter(
          (s) => s.id !== subj.id && s.name.trim().toLowerCase() !== subjLower
        ),
        topics: prev.topics.filter((t) => t.subjectId !== subj.id),
        flashcards: prev.flashcards.filter((c) => c.subjectId !== subj.id),
        deckGroups: (prev.deckGroups || []).filter((g) => g.subjectId !== subj.id),
        mcqSubjects: (prev.mcqSubjects || []).filter((n) => n.trim().toLowerCase() !== subjLower),
        mcqFolders: (prev.mcqFolders || []).filter(
          (f) => ((f.subject || 'General').trim() || 'General').toLowerCase() !== subjLower
        ),
        sharedFlashcardRefs: (prev.sharedFlashcardRefs || []).filter((r) => r.subjectId !== subj.id),
        paperScores: (prev.paperScores || []).filter((p) => p.subjectId !== subj.id),
        todos: prev.todos.map((td) =>
          td.subjectId === subj.id ? { ...td, subjectId: undefined } : td
        ),
        calendarBlocks: prev.calendarBlocks.filter((b) => b.subjectId !== subj.id),
        updatedAt: new Date().toISOString(),
      }));

      await refreshMcqDecks(latestMode);
      setMcqRefreshNonce((n) => n + 1);
      setSelectedDeckKeys(new Set());
      setConfirmDeleteSubject(null);
      if (activeSubject?.id === subj.id) {
        const fallback = nextRemaining[0];
        onSelectSubjectId(fallback ? fallback.id : '');
      }
      setInfoMsg(`Deleted subject "${subj.name}".`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not delete subject.');
    } finally {
      setDeletingSubjectBusy(false);
    }
  };

  const handleQuickCreateFolder = (e: FormEvent) => {
    e.preventDefault();
    if (!activeSubject) return;
    const cleanName = normalizeFolderPath(inlineNewFolderName);
    if (!cleanName) return;

    const folderSubjName = activeSubject.isUncategorized ? '' : activeSubject.name;
    const activeSubjLower = folderSubjName.trim().toLowerCase();
    const existing = (workspace.mcqFolders || []).find((f) => {
      const fSubj = (f.subject || '').trim().toLowerCase();
      return (
        (activeSubject.isUncategorized ? fSubj === '' || fSubj === 'uncategorized' : fSubj === activeSubjLower) &&
        normalizeFolderPath(f.name).toLowerCase() === cleanName.toLowerCase()
      );
    });
    if (existing) {
      setInlineNewFolderOpen(false);
      setInlineNewFolderName('');
      setCollapsedFolders((prev) => {
        const next = new Set(prev);
        next.delete(existing.id);
        return next;
      });
      setInfoMsg(`Folder "${cleanName}" is ready — drag decks into it anytime.`);
      return;
    }

    const folder: McqFolderGroup = {
      id: makeId('mfol'),
      name: cleanName,
      subject: folderSubjName,
      deckIds: [],
      createdAt: new Date().toISOString(),
    };

    onUpdateWorkspace((prev) => ({
      ...prev,
      mcqFolders: [...(prev.mcqFolders || []), folder],
      mcqFoldersInitialized: true,
      updatedAt: new Date().toISOString(),
    }));

    setInlineNewFolderOpen(false);
    setInlineNewFolderName('');
    setInfoMsg(`Created folder "${cleanName}". Drag decks into it anytime.`);
  };

  const handleInlineRenameFolder = (oldFullPath: string, nextRaw: string) => {
    setRenamingFolderKey(null);
    if (!activeSubject) return;
    const nextNorm = normalizeFolderPath(nextRaw);
    if (!nextNorm || nextNorm.toLowerCase() === normalizeFolderPath(oldFullPath).toLowerCase()) {
      return;
    }
    const resolvedSubjId = activeSubject.isUncategorized
      ? ''
      : activeSubject.isRegisteredSubject
      ? activeSubject.id
      : ensureWorkspaceSubjectId(activeSubject.name);

    onUpdateWorkspace((prev) =>
      renameFolderPathInWorkspace(prev, {
        subjectId: resolvedSubjId,
        subjectName: activeSubject.isUncategorized ? '' : activeSubject.name,
        oldPath: oldFullPath,
        newPath: nextNorm,
      })
    );
    setInfoMsg(`Renamed folder to "${nextNorm}".`);
  };

  const handleNestFolder = (sourcePath: string, targetParentPath: string | null) => {
    if (!activeSubject) return;
    const resolvedSubjId = activeSubject.isUncategorized
      ? ''
      : activeSubject.isRegisteredSubject
      ? activeSubject.id
      : ensureWorkspaceSubjectId(activeSubject.name);
    if (targetParentPath && isSameOrDescendantPath(targetParentPath, sourcePath)) {
      return;
    }
    onUpdateWorkspace((prev) =>
      nestFolderIntoTargetPath(prev, {
        subjectId: resolvedSubjId,
        subjectName: activeSubject.isUncategorized ? '' : activeSubject.name,
        sourcePath,
        targetParentPath,
      })
    );
    const leaf = sourcePath.split(/\s*\/\s*/).pop() || sourcePath;
    setInfoMsg(
      targetParentPath
        ? `Moved folder "${leaf}" inside "${targetParentPath}".`
        : `Moved folder "${leaf}" to top level.`
    );
  };

  const handleCreateSubfolder = (parentPath: string, childNameRaw: string) => {
    if (!activeSubject) return;
    const cleanChild = normalizeFolderPath(childNameRaw);
    if (!cleanChild) return;
    const fullPath = normalizeFolderPath(`${parentPath} / ${cleanChild}`);
    const folderSubjName = activeSubject.isUncategorized ? '' : activeSubject.name;
    const activeSubjLower = folderSubjName.trim().toLowerCase();

    const existing = (workspace.mcqFolders || []).find((f) => {
      const fSubj = (f.subject || '').trim().toLowerCase();
      return (
        (activeSubject.isUncategorized ? fSubj === '' || fSubj === 'uncategorized' : fSubj === activeSubjLower) &&
        normalizeFolderPath(f.name).toLowerCase() === fullPath.toLowerCase()
      );
    });
    if (!existing) {
      const folder: McqFolderGroup = {
        id: makeId('mfol'),
        name: fullPath,
        subject: folderSubjName,
        deckIds: [],
        createdAt: new Date().toISOString(),
      };
      onUpdateWorkspace((prev) => ({
        ...prev,
        mcqFolders: [...(prev.mcqFolders || []), folder],
        mcqFoldersInitialized: true,
        updatedAt: new Date().toISOString(),
      }));
    }
    setAddingSubfolderForKey(null);
    setSubfolderDraft('');
    setInfoMsg(`Created subfolder "${fullPath}".`);
  };

  const handleDeleteFolder = async (
    node: PracticeFolderTreeNode,
    deleteDecksInside = false
  ) => {
    if (!activeSubject) return;
    setConfirmDeleteFolderKey(null);
    const normPathLower = normalizeFolderPath(node.fullPath).toLowerCase();
    const prefixLower = `${normPathLower} / `;
    const activeSubjLower = activeSubject.isUncategorized ? '' : activeSubject.name.trim().toLowerCase();

    if (deleteDecksInside && node.allDecks.length > 0) {
      await handleMassDeleteEntries(node.allDecks, `folder "${node.segment}"`, {
        removeFolderPaths: [normPathLower],
      });
      return;
    }

    onUpdateWorkspace((prev) => ({
      ...prev,
      mcqFolders: (prev.mcqFolders || []).filter((f) => {
        const fSubjRaw = (f.subject || '').trim().toLowerCase();
        const fSubjLower = fSubjRaw === 'uncategorized' ? '' : fSubjRaw;
        if (fSubjLower !== activeSubjLower) return true;
        const fLower = normalizeFolderPath(f.name).toLowerCase();
        return fLower !== normPathLower && !fLower.startsWith(prefixLower);
      }),
      mcqFoldersInitialized: true,
      updatedAt: new Date().toISOString(),
    }));
    setInfoMsg(`Removed folder "${node.segment}" (decks kept safe).`);
  };

  const assignEntryToFolder = async (
    entry: UnifiedDeckEntry,
    targetFolderId: string | null,
    targetSubj?: SubjectOptionItem,
    targetFolderPath?: string | null
  ) => {
    const destSubj = targetSubj || activeSubject;
    if (!destSubj) return;
    const destSubjId = destSubj.isUncategorized
      ? ''
      : destSubj.isRegisteredSubject
      ? destSubj.id
      : ensureWorkspaceSubjectId(destSubj.name);
    const destSubjName = destSubj.isUncategorized ? '' : destSubj.name;
    const sameSubject = destSubjId === (entry.subjectId || '');

    setErrorMsg(null);
    try {
      // 1. Move MCQ set if moving across subjects
      if (!sameSubject && entry.mcqDeck) {
        const nextMode = await updateMcqDeckMetaApi(backendMode, entry.mcqDeck.id, {
          subject: destSubjName,
        });
        if (nextMode !== backendMode) setBackendMode(nextMode);
        setMcqDecks((prev) =>
          prev.map((d) => (d.id === entry.mcqDeck!.id ? { ...d, subject: destSubjName } : d))
        );
        setMcqRefreshNonce((n) => n + 1);
      }

      // 2. Update MCQ/Practice folders cleanly in workspace (Flashcards deckGroups stay independent)
      onUpdateWorkspace((prev) =>
        assignDeckInWorkspaceFolders(prev, {
          entryTitle: entry.title,
          entrySubjectId: entry.subjectId,
          entrySubjectName: entry.subjectId ? entry.subjectName : '',
          entryMcqId: entry.mcqDeck?.id,
          destSubjectId: destSubjId,
          destSubjectName: destSubjName,
          targetFolderId,
          targetFolderPath,
        })
      );

      if (!sameSubject) {
        setInfoMsg(`Moved "${entry.title}" to ${destSubj.name}.`);
      } else if (targetFolderId || targetFolderPath) {
        const fName =
          targetFolderPath ||
          subjectFolderBundles.folders.find((f) => f.id === targetFolderId)?.name;
        setInfoMsg(`Moved "${entry.title}" into "${fName || 'folder'}".`);
      } else {
        setInfoMsg(`Removed "${entry.title}" from folder.`);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not move deck.');
    }
  };

  const moveFolderToSubject = async (
    folderPath: string,
    fromSubjId: string,
    fromSubjName: string,
    destSubj: SubjectOptionItem
  ) => {
    const cleanFromId = isUncategorizedSubjectId(fromSubjId) ? '' : fromSubjId;
    const destSubjId = destSubj.isUncategorized
      ? ''
      : destSubj.isRegisteredSubject
      ? destSubj.id
      : ensureWorkspaceSubjectId(destSubj.name);
    if (destSubjId === cleanFromId) return;
    const destSubjName = destSubj.isUncategorized ? '' : destSubj.name;

    const normPathLower = normalizeFolderPath(folderPath).toLowerCase();
    const prefixLower = `${normPathLower} / `;
    const matchingBundles = subjectFolderBundles.folders.filter((b) => {
      const bLower = normalizeFolderPath(b.name).toLowerCase();
      return bLower === normPathLower || bLower.startsWith(prefixLower);
    });
    const memberEntries = matchingBundles.flatMap((b) => b.decks);
    const flashcardOnlyTitlesLower = new Set(
      memberEntries.filter((d) => !d.mcqDeck).map((d) => d.title.trim().toLowerCase())
    );
    const memberMcqIds = Array.from(
      new Set(memberEntries.map((d) => d.mcqDeck?.id).filter(Boolean) as string[])
    );

    try {
      let latestMode = backendMode;
      for (const mId of memberMcqIds) {
        latestMode = await updateMcqDeckMetaApi(latestMode, mId, { subject: destSubjName });
      }
      if (latestMode !== backendMode) setBackendMode(latestMode);
      await refreshMcqDecks(latestMode);
      setMcqRefreshNonce((n) => n + 1);

      const fromSubjRawLower = fromSubjName.trim().toLowerCase();
      const fromSubjLower =
        cleanFromId === '' || fromSubjRawLower === 'uncategorized' ? '' : fromSubjRawLower;
      onUpdateWorkspace((prev) => ({
        ...prev,
        flashcards:
          flashcardOnlyTitlesLower.size > 0
            ? prev.flashcards.map((c) => {
                if (
                  (c.subjectId || '') === cleanFromId &&
                  flashcardOnlyTitlesLower.has(
                    ((c.sectionName || 'Core Deck').trim() || 'Core Deck').toLowerCase()
                  )
                ) {
                  return { ...c, subjectId: destSubjId };
                }
                return c;
              })
            : prev.flashcards,
        ...(flashcardOnlyTitlesLower.size > 0
          ? {
              deckGroups: (prev.deckGroups || []).map((g) => {
                if ((g.subjectId || '') !== cleanFromId) return g;
                const without = g.sectionNames.filter(
                  (n) => !flashcardOnlyTitlesLower.has((n || '').trim().toLowerCase())
                );
                return without.length === g.sectionNames.length
                  ? g
                  : { ...g, sectionNames: without };
              }),
            }
          : {}),
        mcqFolders: (prev.mcqFolders || []).map((f) => {
          const fSubjRaw = (f.subject || '').trim().toLowerCase();
          const fSubjLower = fSubjRaw === 'uncategorized' ? '' : fSubjRaw;
          if (fSubjLower !== fromSubjLower) return f;
          const fLower = normalizeFolderPath(f.name).toLowerCase();
          if (fLower === normPathLower || fLower.startsWith(prefixLower)) {
            return { ...f, subject: destSubjName };
          }
          return f;
        }),
        mcqFoldersInitialized: true,
        updatedAt: new Date().toISOString(),
      }));
      setInfoMsg(`Moved folder "${folderPath}" from ${fromSubjName} to ${destSubj.name}.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not move folder.');
    }
  };

  const handleRenameEntry = async (entry: UnifiedDeckEntry, nextTitleRaw: string) => {
    const clean = nextTitleRaw.trim();
    setRenamingEntryKey(null);
    if (!clean || clean === entry.title) return;

    try {
      if (entry.mcqDeck) {
        const nextMode = await updateMcqDeckMetaApi(backendMode, entry.mcqDeck.id, { title: clean });
        if (nextMode !== backendMode) setBackendMode(nextMode);
        await refreshMcqDecks(nextMode);
        setMcqRefreshNonce((n) => n + 1);
      }

      const normSubj = (v?: string | null) => {
        const cleanSubj = (v || '').trim().toLowerCase();
        return !cleanSubj || cleanSubj === 'uncategorized' ? '' : cleanSubj;
      };
      const entrySubjLower = entry.subjectId ? normSubj(entry.subjectName) : '';
      const oldTitleLower = entry.title.trim().toLowerCase();
      onUpdateWorkspace((prev) => ({
        ...prev,
        flashcards: prev.flashcards.map((c) => {
          if (
            c.subjectId === entry.subjectId &&
            ((c.sectionName || 'Core Deck').trim() || 'Core Deck') === entry.title
          ) {
            return { ...c, sectionName: clean };
          }
          return c;
        }),
        deckGroups: (prev.deckGroups || []).map((g) => {
          if (g.subjectId !== entry.subjectId) return g;
          return {
            ...g,
            sectionNames: g.sectionNames.map((n) => (n === entry.title ? clean : n)),
          };
        }),
        mcqFolders: (prev.mcqFolders || []).map((f) => {
          const fSubjLower = normSubj(f.subject);
          if (fSubjLower !== entrySubjLower || !f.deckTitles?.length) return f;
          let touched = false;
          const seen = new Set<string>();
          const nextTitles: string[] = [];
          for (const t of f.deckTitles) {
            const tClean = (t || '').trim();
            if (!tClean) continue;
            const isMatch = tClean.toLowerCase() === oldTitleLower;
            if (isMatch) touched = true;
            const candidate = isMatch ? clean : tClean;
            const key = candidate.toLowerCase();
            if (seen.has(key)) continue;
            seen.add(key);
            nextTitles.push(candidate);
          }
          return touched ? { ...f, deckTitles: nextTitles } : f;
        }),
        updatedAt: new Date().toISOString(),
      }));
      setInfoMsg(`Renamed "${entry.title}" to "${clean}".`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to rename deck.');
    }
  };

  const handleDeleteEntry = async (entry: UnifiedDeckEntry) => {
    setConfirmDeleteKey(null);
    try {
      if (entry.mcqDeck) {
        const nextMode = await deleteMcqDeckApi(backendMode, entry.mcqDeck.id);
        if (nextMode !== backendMode) setBackendMode(nextMode);
        await refreshMcqDecks(nextMode);
        setMcqRefreshNonce((n) => n + 1);
      }
      const entryTitleLower = entry.title.trim().toLowerCase();
      const normSubj = (v?: string | null) => {
        const cleanSubj = (v || '').trim().toLowerCase();
        return !cleanSubj || cleanSubj === 'uncategorized' ? '' : cleanSubj;
      };
      const entrySubjLower = entry.subjectId ? normSubj(entry.subjectName) : '';
      const entryCardIdSet = new Set(entry.flashcards.map((fc) => fc.id));
      onUpdateWorkspace((prev) => {
        let base = prev;
        if (entry.mcqDeck) {
          // Non-destructively detach any linked flashcards referencing this MCQ deck
          // rather than wiping out flashcards or unrelated same-title decks.
          base = detachFlashcardsFromDeletedMcq(base, entry.mcqDeck.id).workspace;
        }
        return {
          ...base,
          flashcards:
            entry.mcqDeck && entry.flashcards.length === 0
              ? base.flashcards
              : base.flashcards.filter((c) => !entryCardIdSet.has(c.id)),
          deckGroups: (base.deckGroups || []).map((g) =>
          g.subjectId === entry.subjectId
            ? {
                ...g,
                sectionNames: g.sectionNames.filter(
                  (n) => (n || '').trim().toLowerCase() !== entryTitleLower
                ),
              }
            : g
        ),
        mcqFolders: (base.mcqFolders || []).map((f) => {
          const fSubjLower = normSubj(f.subject);
          const nextIds = entry.mcqDeck
            ? (f.deckIds || []).filter((id) => id !== entry.mcqDeck!.id)
            : f.deckIds || [];
          const nextTitles =
            fSubjLower === entrySubjLower && f.deckTitles?.length
              ? f.deckTitles.filter((t) => (t || '').trim().toLowerCase() !== entryTitleLower)
              : f.deckTitles;
          const idsChanged = nextIds.length !== (f.deckIds || []).length;
          const titlesChanged = (nextTitles?.length || 0) !== (f.deckTitles?.length || 0);
          if (!idsChanged && !titlesChanged) return f;
          return {
            ...f,
            deckIds: nextIds,
            deckTitles: nextTitles && nextTitles.length > 0 ? nextTitles : undefined,
          };
        }),
        updatedAt: new Date().toISOString(),
        };
      });
      setSelectedDeckKeys((prev) => {
        if (!prev.has(entry.key)) return prev;
        const next = new Set(prev);
        next.delete(entry.key);
        return next;
      });
      setInfoMsg(`Deleted "${entry.title}".`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not delete deck.');
    }
  };

  const handleMassDeleteEntries = async (
    entries: UnifiedDeckEntry[],
    contextLabel?: string,
    opts?: { removeFolderPaths?: string[] }
  ) => {
    if (!entries.length || batchBusy) return;
    setBatchBusy(true);
    setConfirmBatchDelete(false);
    setErrorMsg(null);
    try {
      const mcqEntries = entries.map((e) => e.mcqDeck).filter(Boolean) as QuizDeckSummary[];
      let latestMode = backendMode;
      if (mcqEntries.length > 0) {
        const modes = await Promise.all(
          mcqEntries.map((md) =>
            deleteMcqDeckApi(backendMode, md.id, { suppressEvent: true }).catch(() => backendMode)
          )
        );
        latestMode = modes[modes.length - 1] ?? backendMode;
        if (latestMode !== backendMode) setBackendMode(latestMode);
        notifyMcqDecksUpdated();
      }

      const deletedPairs = new Set(
        entries.map((e) => `${e.subjectId}:::${e.title.trim().toLowerCase()}`)
      );
      const deletedMcqIds = new Set(mcqEntries.map((m) => m.id));
      const deletedTitleLowerSet = new Set(entries.map((e) => e.title.trim().toLowerCase()));
      const affectedSubjectIds = new Set(entries.map((e) => e.subjectId));
      const removePaths = opts?.removeFolderPaths || [];
      const normSubj = (v?: string | null) => {
        const cleanSubj = (v || '').trim().toLowerCase();
        return !cleanSubj || cleanSubj === 'uncategorized' ? '' : cleanSubj;
      };
      const activeSubjLower = activeSubject?.isUncategorized ? '' : normSubj(activeSubject?.name);

      const affectedSubjectNamesLower = new Set(
        entries.map((e) => (e.subjectId ? normSubj(e.subjectName) : ''))
      );

      onUpdateWorkspace((prev) => ({
        ...prev,
        flashcards: prev.flashcards.filter((c) => {
          const secLower = ((c.sectionName || 'Core Deck').trim() || 'Core Deck').toLowerCase();
          return !deletedPairs.has(`${c.subjectId}:::${secLower}`);
        }),
        deckGroups: (prev.deckGroups || []).map((g) =>
          affectedSubjectIds.has(g.subjectId)
            ? {
                ...g,
                sectionNames: g.sectionNames.filter(
                  (n) => !deletedTitleLowerSet.has((n || '').trim().toLowerCase())
                ),
              }
            : g
        ),
        mcqFolders: (prev.mcqFolders || [])
          .filter((f) => {
            if (!removePaths.length) return true;
            const fSubjLower = normSubj(f.subject);
            if (fSubjLower !== activeSubjLower) return true;
            const fLower = normalizeFolderPath(f.name).toLowerCase();
            return !removePaths.some((rp) => fLower === rp || fLower.startsWith(`${rp} / `));
          })
          .map((f) => {
            const fSubjLower = normSubj(f.subject);
            const nextIds = (f.deckIds || []).filter((id) => !deletedMcqIds.has(id));
            const nextTitles =
              affectedSubjectNamesLower.has(fSubjLower) && f.deckTitles?.length
                ? f.deckTitles.filter(
                    (t) => !deletedTitleLowerSet.has((t || '').trim().toLowerCase())
                  )
                : f.deckTitles;
            return {
              ...f,
              deckIds: nextIds,
              ...(nextTitles && nextTitles.length > 0
                ? { deckTitles: nextTitles }
                : { deckTitles: undefined }),
            };
          }),
        ...(removePaths.length > 0 ? { mcqFoldersInitialized: true } : {}),
        updatedAt: new Date().toISOString(),
      }));

      await refreshMcqDecks(latestMode);
      setMcqRefreshNonce((n) => n + 1);
      const deletedKeySet = new Set(entries.map((e) => e.key));
      setSelectedDeckKeys((prev) => {
        const next = new Set(prev);
        deletedKeySet.forEach((k) => next.delete(k));
        return next;
      });
      setInfoMsg(
        contextLabel
          ? `Deleted ${contextLabel} and ${entries.length} deck${entries.length === 1 ? '' : 's'}.`
          : `Deleted ${entries.length} deck${entries.length === 1 ? '' : 's'}.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not delete selected decks.');
    } finally {
      setBatchBusy(false);
    }
  };

  const handleDuplicateEntry = async (entry: UnifiedDeckEntry, currentFolderId: string | null) => {
    setDeckMenuKey(null);
    setErrorMsg(null);
    try {
      const persistedSubjName = entry.subjectId ? entry.subjectName : '';
      const registry = buildSubjectImportRegistry(workspace, mcqDecks);
      const copyTitle = makeUniqueCopyName(
        `${entry.title} (Copy)`,
        registry.getUsedDecksLower(persistedSubjName)
      );

      let newMcqId: string | undefined;
      if (entry.mcqDeck) {
        const cards = await loadMcqDeckCardsApi(backendMode, entry.mcqDeck.id);
        if (cards.length > 0) {
          const res = await persistMcqDeckApi(backendMode, copyTitle, {
            subject: persistedSubjName,
            cards: cards.map((c) => ({
              question: c.question,
              answer: c.answer,
              section: copyTitle,
              ...(c.options?.length ? { options: c.options } : {}),
              ...(typeof c.correctIndex === 'number' ? { correctIndex: c.correctIndex } : {}),
            })),
          });
          newMcqId = res.deck.id;
          if (res.mode !== backendMode) setBackendMode(res.mode);
          await refreshMcqDecks(res.mode);
          setMcqRefreshNonce((n) => n + 1);
        }
      }

      const now = Date.now();
      const nowIso = new Date(now).toISOString();
      const currentFolderPath = currentFolderId
        ? subjectFolderBundles.folders.find((f) => f.id === currentFolderId)?.name
        : undefined;

      onUpdateWorkspace((prev) => {
        const clonedCards: StudyFlashcard[] = entry.flashcards.map((fc, idx) => ({
          ...fc,
          id: makeId(`fc_cp_${idx}`),
          sectionName: copyTitle,
          box: 1,
          dueAt: now,
          reps: 0,
          lapses: 0,
          intervalDays: 0,
          ease: 2.5,
          createdAt: nowIso,
        }));
        let nextWs: WorkspaceData = {
          ...prev,
          flashcards: [...prev.flashcards, ...clonedCards],
          updatedAt: nowIso,
        };
        if (currentFolderId || currentFolderPath) {
          nextWs = assignDeckInWorkspaceFolders(nextWs, {
            entryTitle: copyTitle,
            entrySubjectId: entry.subjectId,
            entrySubjectName: persistedSubjName,
            entryMcqId: newMcqId,
            destSubjectId: entry.subjectId,
            destSubjectName: persistedSubjName,
            targetFolderId: currentFolderId,
            targetFolderPath: currentFolderPath,
          });
        }
        return nextWs;
      });

      setInfoMsg(`Duplicated "${entry.title}" as "${copyTitle}".`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not duplicate deck.');
    }
  };

  const handleResetEntriesProgress = async (entries: UnifiedDeckEntry[]) => {
    if (!entries.length) return;
    setDeckMenuKey(null);
    setBatchBusy(true);
    try {
      const itemsToReset: PracticeItemInput[] = [];
      for (const entry of entries) {
        for (const fc of entry.flashcards) {
          itemsToReset.push({
            id: fc.id,
            question: fc.q,
            answer: fc.a,
            section: entry.title,
            subjectName: entry.subjectName,
            subjectId: entry.subjectId,
          });
        }
      }
      const mcqEntries = entries.filter((e) => Boolean(e.mcqDeck));
      if (mcqEntries.length > 0) {
        const loaded = await Promise.all(
          mcqEntries.map(async (e) => ({
            entry: e,
            cards: await loadMcqDeckCardsApi(backendMode, e.mcqDeck!.id).catch(() => []),
          }))
        );
        for (const row of loaded) {
          for (const mc of row.cards) {
            itemsToReset.push({
              id: mc.id || 'reset',
              question: mc.question,
              answer: mc.answer,
              section: row.entry.title,
              subjectName: row.entry.subjectName,
              subjectId: row.entry.subjectId,
            });
          }
        }
      }
      resetAdaptiveDeckProgress(itemsToReset);
      setAdaptiveMemoryTick((n) => n + 1);

      const now = Date.now();
      const targetPairs = new Set(
        entries.map((e) => `${e.subjectId}:::${e.title.trim().toLowerCase()}`)
      );
      onUpdateWorkspace((prev) => ({
        ...prev,
        flashcards: prev.flashcards.map((fc) => {
          const secLower = ((fc.sectionName || 'Core Deck').trim() || 'Core Deck').toLowerCase();
          if (!targetPairs.has(`${fc.subjectId}:::${secLower}`)) return fc;
          return {
            ...fc,
            box: 1,
            dueAt: now,
            reps: 0,
            lapses: 0,
            intervalDays: 0,
            ease: 2.5,
          };
        }),
        updatedAt: new Date().toISOString(),
      }));
      setInfoMsg(
        `Reset mastery progress for ${
          entries.length === 1 ? `"${entries[0].title}"` : `${entries.length} decks`
        }.`
      );
    } finally {
      setBatchBusy(false);
    }
  };

  const handleBatchMakeFlashcards = async (entries: UnifiedDeckEntry[]) => {
    const targets = entries.filter(
      (e) => e.mcqDeck && e.flashcards.length < e.mcqDeck.cardCount
    );
    if (!targets.length || batchBusy) return;
    setBatchBusy(true);
    setErrorMsg(null);
    try {
      const loaded = await Promise.all(
        targets.map(async (entry) => ({
          entry,
          cards: await loadMcqDeckCardsApi(backendMode, entry.mcqDeck!.id),
        }))
      );
      let totalAdded = 0;
      onUpdateWorkspace((prev) => {
        let ws = prev;
        for (const { entry, cards } of loaded) {
          if (!cards.length) continue;
          const res = syncMcqToFlashcards(ws, {
            subjectName: entry.subjectId ? entry.subjectName : '',
            deckTitle: entry.title,
            deckId: entry.mcqDeck?.id,
            cards: cards.map((c) => ({
              id: c.id,
              question: c.question,
              answer: c.answer,
              options: c.options,
              correctIndex: c.correctIndex,
            })),
          });
          totalAdded += res.addedCount;
          ws = res.workspace;
        }
        return ws;
      });
      setInfoMsg(
        totalAdded > 0
          ? `Synced ${totalAdded} flashcard${totalAdded === 1 ? '' : 's'} across ${targets.length} deck${targets.length === 1 ? '' : 's'}.`
          : 'All selected MCQ questions already have matching flashcards.'
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not sync flashcards.');
    } finally {
      setBatchBusy(false);
    }
  };

  const handleBatchMoveEntries = async (
    entries: UnifiedDeckEntry[],
    targetFolderId: string | null,
    targetSubj?: SubjectOptionItem
  ) => {
    const destSubj = targetSubj || activeSubject;
    if (!destSubj || !entries.length || batchBusy) return;
    setBatchBusy(true);
    setErrorMsg(null);
    try {
      const destSubjId = destSubj.isUncategorized
        ? ''
        : destSubj.isRegisteredSubject
        ? destSubj.id
        : ensureWorkspaceSubjectId(destSubj.name);
      const destSubjName = destSubj.isUncategorized ? '' : destSubj.name;

      const crossSubjectMcqs = entries.filter(
        (e) => (e.subjectId || '') !== destSubjId && Boolean(e.mcqDeck)
      );
      if (crossSubjectMcqs.length > 0) {
        const modes = await Promise.all(
          crossSubjectMcqs.map((e) =>
            updateMcqDeckMetaApi(backendMode, e.mcqDeck!.id, { subject: destSubjName })
          )
        );
        const latest = modes[modes.length - 1];
        if (latest && latest !== backendMode) setBackendMode(latest);
        await refreshMcqDecks(latest || backendMode);
        setMcqRefreshNonce((n) => n + 1);
      }

      onUpdateWorkspace((prev) => {
        let ws = prev;
        for (const entry of entries) {
          ws = assignDeckInWorkspaceFolders(ws, {
            entryTitle: entry.title,
            entrySubjectId: entry.subjectId,
            entrySubjectName: entry.subjectId ? entry.subjectName : '',
            entryMcqId: entry.mcqDeck?.id,
            destSubjectId: destSubjId,
            destSubjectName: destSubjName,
            targetFolderId,
          });
        }
        return ws;
      });

      setBatchMoveOpen(false);
      if (targetSubj && targetSubj.id !== activeSubject?.id) {
        setSelectedDeckKeys(new Set());
        setInfoMsg(`Moved ${entries.length} deck${entries.length === 1 ? '' : 's'} to ${destSubj.name}.`);
      } else if (targetFolderId) {
        const fName = subjectFolderBundles.folders.find((f) => f.id === targetFolderId)?.name;
        setInfoMsg(
          `Moved ${entries.length} deck${entries.length === 1 ? '' : 's'} into "${fName || 'folder'}".`
        );
      } else {
        setInfoMsg(`Moved ${entries.length} deck${entries.length === 1 ? '' : 's'} to Unfoldered.`);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not move selected decks.');
    } finally {
      setBatchBusy(false);
    }
  };

  // 1-Click Create Flashcards (Zero AI: Front = Question, Back = Correct Answer)
  const handleCreateFlashcardsFromMcqEntry = async (entry: UnifiedDeckEntry) => {
    if (!entry.mcqDeck || creatingFlashcardsKey) return;
    setCreatingFlashcardsKey(entry.key);
    setErrorMsg(null);
    try {
      const mcqCards = await loadMcqDeckCardsApi(backendMode, entry.mcqDeck.id);
      if (!mcqCards.length) {
        setErrorMsg('This MCQ deck has no questions to convert.');
        return;
      }
      let addedCount = 0;
      onUpdateWorkspace((prev) => {
        const res = syncMcqToFlashcards(prev, {
          subjectName: entry.subjectId ? entry.subjectName : '',
          deckTitle: entry.title,
          deckId: entry.mcqDeck!.id,
          cards: mcqCards.map((c) => ({
            id: c.id,
            question: c.question,
            answer: c.answer,
            options: c.options,
            correctIndex: c.correctIndex,
          })),
        });
        addedCount = res.addedCount;
        return res.workspace;
      });
      setInfoMsg(
        addedCount > 0
          ? `Created ${addedCount} Flashcard${addedCount === 1 ? '' : 's'} from "${entry.title}" (Front = Question, Back = Correct Answer).`
          : `All ${mcqCards.length} Flashcards for "${entry.title}" are already created.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not create flashcards from MCQ.');
    } finally {
      setCreatingFlashcardsKey(null);
    }
  };

  // Visual Builder: Add Q & Save MCQ
  const handleAddBuilderQ = () => {
    const q = builderQ.trim();
    const mappedOpts = builderOpts.map((o) => o.trim());
    const nonEmptyPairs = mappedOpts
      .map((val, origIdx) => ({ val, origIdx }))
      .filter((x) => Boolean(x.val));
    if (!q) {
      setErrorMsg('Enter a question prompt.');
      return;
    }
    if (nonEmptyPairs.length < 2) {
      setErrorMsg('Enter at least 2 answer options.');
      return;
    }
    const cleanOpts = nonEmptyPairs.map((x) => x.val);
    const chosenOrig = mappedOpts[builderCorrectIdx];
    const resolvedIdx = Math.max(
      0,
      nonEmptyPairs.findIndex((x) => x.origIdx === builderCorrectIdx && Boolean(chosenOrig))
    );
    setErrorMsg(null);
    setBuilderCards((prev) => [
      ...prev,
      {
        id: `bq_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        question: q,
        answer: cleanOpts[resolvedIdx] || cleanOpts[0],
        section: builderTitle.trim() || 'General',
        options: cleanOpts,
        correctIndex: resolvedIdx,
      },
    ]);
    setBuilderQ('');
    setBuilderOpts(builderOpts.map(() => ''));
    setBuilderCorrectIdx(0);
  };

  const finalizeMcqAndSyncFlashcards = async (
    title: string,
    subjectName: string,
    folderId: string,
    cards: Array<{
      question: string;
      answer: string;
      section?: string;
      options?: string[];
      correctIndex?: number;
    }>,
    rawText?: string,
    shouldConvertToFlashcards = true,
    newFolderName?: string,
    alreadyResolved = false
  ) => {
    const rawSubject = subjectName.trim();
    const isUncat = !rawSubject || rawSubject.toLowerCase() === 'uncategorized';
    const cleanSubject = isUncat ? '' : rawSubject;
    let cleanTitle = title.trim();
    let cleanNewFol = (newFolderName || '').trim();
    if (!alreadyResolved) {
      const registry = buildSubjectImportRegistry(workspace, mcqDecks);
      cleanTitle = makeUniqueCopyName(cleanTitle || 'Imported Quiz', registry.getUsedDecksLower(cleanSubject));
      if (cleanNewFol) {
        const resolveFol = createBatchFolderResolver(registry);
        cleanNewFol = resolveFol(cleanSubject, cleanNewFol, false);
      }
    }

    const { deck: newDeck, mode: savedMode } = await persistMcqDeckApi(backendMode, cleanTitle, {
      subject: cleanSubject,
      ...(rawText ? { rawText } : {}),
      cards: cards.map((c) => ({
        ...c,
        section: cleanTitle || c.section || 'Core Deck',
      })),
    });
    if (savedMode !== backendMode) setBackendMode(savedMode);

    let syncedCount = 0;
    let resolvedSubjId = isUncat
      ? UNCATEGORIZED_SUBJECT_ID
      : workspace.subjects.find(
          (s) => s.name.trim().toLowerCase() === cleanSubject.toLowerCase()
        )?.id || '';

    onUpdateWorkspace((prev) => {
      let nextWorkspace = prev;
      let nextSubjId = isUncat
        ? ''
        : prev.subjects.find(
            (s) => s.name.trim().toLowerCase() === cleanSubject.toLowerCase()
          )?.id || '';
      const nowIso = new Date().toISOString();

      if (shouldConvertToFlashcards) {
        const synced = syncMcqToFlashcards(prev, {
          subjectName: cleanSubject,
          deckTitle: cleanTitle,
          deckId: newDeck.id,
          cards: cards.map((c) => ({
            question: c.question,
            answer: c.answer,
            options: c.options,
            correctIndex: c.correctIndex,
          })),
        });
        syncedCount = synced.addedCount;
        nextSubjId = synced.subjectId;
        nextWorkspace = synced.workspace;
      } else if (!isUncat && !nextSubjId) {
        const createdSubj: StudySubject = {
          id: makeId('subj'),
          name: cleanSubject,
          examBoard: 'Revision',
          color: SUBJECT_PALETTE[prev.subjects.length % SUBJECT_PALETTE.length],
          examDate: '',
          weight: 2,
          createdAt: nowIso,
        };
        nextSubjId = createdSubj.id;
        nextWorkspace = {
          ...prev,
          subjects: [...prev.subjects, createdSubj],
        };
      }

      if (isUncat) {
        resolvedSubjId = UNCATEGORIZED_SUBJECT_ID;
      } else if (nextSubjId) {
        resolvedSubjId = nextSubjId;
      }

      let nextDeckGroups = [...(nextWorkspace.deckGroups || [])];
      let nextMcqFolders = [...(nextWorkspace.mcqFolders || [])];

      const resolvedFolderName =
        cleanNewFol ||
        nextDeckGroups.find((g) => g.id === folderId)?.name ||
        nextMcqFolders.find((f) => f.id === folderId)?.name ||
        '';

      if (resolvedFolderName) {
        if (shouldConvertToFlashcards && nextSubjId) {
          const existingFcGroup = nextDeckGroups.find(
            (g) =>
              g.id === folderId ||
              (g.subjectId === nextSubjId &&
                (g.name || '').trim().toLowerCase() === resolvedFolderName.toLowerCase())
          );
          if (existingFcGroup) {
            const exists = existingFcGroup.sectionNames.some(
              (n) => (n || '').trim().toLowerCase() === cleanTitle.toLowerCase()
            );
            if (!exists) {
              nextDeckGroups = nextDeckGroups.map((g) =>
                g.id === existingFcGroup.id
                  ? { ...g, sectionNames: [...g.sectionNames, cleanTitle] }
                  : g
              );
            }
          } else {
            nextDeckGroups.push({
              id: makeId('grp'),
              name: resolvedFolderName,
              subjectId: nextSubjId,
              sectionNames: [cleanTitle],
              createdAt: nowIso,
            });
          }
        }

        const existingMcqFol = nextMcqFolders.find(
          (f) =>
            f.id === folderId ||
            (((f.subject || 'General').trim() || 'General').toLowerCase() === cleanSubject.toLowerCase() &&
              (f.name || '').trim().toLowerCase() === resolvedFolderName.toLowerCase())
        );
        if (existingMcqFol) {
          nextMcqFolders = nextMcqFolders.map((f) =>
            f.id === existingMcqFol.id
              ? { ...f, deckIds: Array.from(new Set([...(f.deckIds || []), newDeck.id])) }
              : f
          );
        } else {
          nextMcqFolders.push({
            id: makeId('mcq_fol'),
            name: resolvedFolderName,
            subject: cleanSubject,
            deckIds: [newDeck.id],
            createdAt: nowIso,
          });
        }
      }

      const nextMcqSubjects =
        !isUncat &&
        cleanSubject !== 'General' &&
        !(nextWorkspace.mcqSubjects || []).some(
          (s) => s.toLowerCase() === cleanSubject.toLowerCase()
        )
          ? [...(nextWorkspace.mcqSubjects || []), cleanSubject]
          : nextWorkspace.mcqSubjects;

      return {
        ...nextWorkspace,
        deckGroups: nextDeckGroups,
        mcqFolders: nextMcqFolders,
        mcqFoldersInitialized: true,
        ...(nextMcqSubjects !== nextWorkspace.mcqSubjects
          ? { mcqSubjects: nextMcqSubjects }
          : {}),
        updatedAt: nowIso,
      };
    });

    if (resolvedSubjId) onSelectSubjectId(resolvedSubjId);
    await refreshMcqDecks(savedMode);
    setMcqRefreshNonce((n) => n + 1);
    setInfoMsg(
      shouldConvertToFlashcards
        ? `Saved MCQ Quiz "${newDeck.title}" (${newDeck.cardCount} Qs) and created ${syncedCount} Flashcard${
            syncedCount === 1 ? '' : 's'
          }!`
        : `Saved MCQ Quiz "${newDeck.title}" (${newDeck.cardCount} Qs, MCQ only).`
    );
  };

  const handleSaveBuilder = async (e: FormEvent) => {
    e.preventDefault();
    const title = builderTitle.trim();
    if (!title) {
      setErrorMsg('Enter a Quiz Deck Name.');
      return;
    }
    if (builderFolderId === '__new__' && !builderNewFolderName.trim()) {
      setErrorMsg('Enter a name for the new folder.');
      return;
    }
    const cards = [...builderCards];
    const lastMapped = builderOpts.map((o) => o.trim());
    const lastNonEmpty = lastMapped
      .map((val, origIdx) => ({ val, origIdx }))
      .filter((x) => Boolean(x.val));
    if (builderQ.trim() && lastNonEmpty.length >= 2) {
      const cleanOpts = lastNonEmpty.map((x) => x.val);
      const chosenOrig = lastMapped[builderCorrectIdx];
      const resolvedIdx = Math.max(
        0,
        lastNonEmpty.findIndex((x) => x.origIdx === builderCorrectIdx && Boolean(chosenOrig))
      );
      cards.push({
        id: 'bq_last',
        question: builderQ.trim(),
        answer: cleanOpts[resolvedIdx] || cleanOpts[0],
        section: title,
        options: cleanOpts,
        correctIndex: resolvedIdx,
      });
    }
    if (!cards.length) {
      setErrorMsg('Add at least 1 multiple-choice question.');
      return;
    }
    setSavingMcq(true);
    setErrorMsg(null);
    try {
      await finalizeMcqAndSyncFlashcards(
        title,
        builderSubject,
        builderFolderId === '__new__' ? '' : builderFolderId,
        cards.map((c) => ({
          question: c.question,
          answer: c.answer,
          section: c.section,
          options: c.options,
          correctIndex: c.correctIndex,
        })),
        undefined,
        autoConvertToFlashcards,
        builderFolderId === '__new__' ? builderNewFolderName.trim() : undefined
      );
      setShowMcqCreator(false);
      setBuilderTitle('');
      setBuilderFolderId('');
      setBuilderNewFolderName('');
      setBuilderCards([]);
      setBuilderQ('');
      setBuilderOpts(['', '', '', '']);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save MCQ Quiz.');
    } finally {
      setSavingMcq(false);
    }
  };

  const handleSaveFlashcardDeck = async (e: FormEvent) => {
    e.preventDefault();
    if (fcDeckFolderId === '__new__' && !fcDeckNewFolderName.trim()) {
      setErrorMsg('Enter a name for the new folder.');
      return;
    }
    const rawSubjName = (
      fcDeckSubject ||
      (activeSubject && !activeSubject.isUncategorized ? activeSubject.name : '')
    ).trim();
    const defaultSubjName = rawSubjName.toLowerCase() === 'uncategorized' ? '' : rawSubjName;
    const defaultTitle = fcDeckTitle.trim();
    const now = Date.now();
    const nowIso = new Date(now).toISOString();

    // If pasted content is an MCQ quiz, store it as an MCQ deck FIRST and convert it into flashcards!
    if (fcBatchParsed.mcqCards.length > 0) {
      const selectedExistingFolderName =
        fcDeckFolderId && fcDeckFolderId !== '__new__'
          ? workspace.deckGroups?.find((g) => g.id === fcDeckFolderId)?.name ||
            workspace.mcqFolders?.find((f) => f.id === fcDeckFolderId)?.name ||
            ''
          : '';
      const manualFolderName =
        fcDeckFolderId === '__new__'
          ? fcDeckNewFolderName.trim()
          : selectedExistingFolderName;

      if (!defaultTitle && !fcBatchParsed.hasStructure && !manualFolderName) {
        setErrorMsg('Enter a Deck Title or include Folder / Deck lines in your paste.');
        return;
      }

      setSavingMcq(true);
      setErrorMsg(null);
      try {
        const { groups: rawGroups } = groupImportedMcqDecks({
          cards: fcBatchParsed.mcqCards,
          defaultSubject: defaultSubjName,
          importTitle: defaultTitle,
          manualFolder: manualFolderName,
        });
        const groups = resolveNonMergingMcqImportGroups({
          groups: rawGroups,
          workspace,
          mcqDecks,
          preserveExplicitFolder: Boolean(selectedExistingFolderName),
        });
        let latestMode = backendMode;
        const savedDecks: Array<{
          id: string;
          title: string;
          subject: string;
          folder: string;
          cards: ParsedQuizCardInput[];
        }> = [];

        const results = await Promise.all(
          groups.map(async (g) => {
            const res = await persistMcqDeckApi(
              backendMode,
              g.title,
              {
                subject: g.subject,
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
            return { ...g, id: res.deck.id, mode: res.mode };
          })
        );
        for (const r of results) {
          latestMode = r.mode;
          savedDecks.push({
            id: r.id,
            title: r.title,
            subject: r.subject,
            folder: r.folder,
            cards: r.cards,
          });
        }
        if (latestMode !== backendMode) setBackendMode(latestMode);
        notifyMcqDecksUpdated();

        let totalSyncedFlashcards = 0;
        let primarySubjId = '';
        const folderSet = new Set<string>();

        onUpdateWorkspace((prev) => {
          let nextWorkspace = { ...prev, subjects: [...prev.subjects] };
          const ensureSubjInWs = (nameRaw: string): StudySubject | null => {
            const clean = (nameRaw || '').trim();
            if (!clean || clean.toLowerCase() === 'uncategorized') return null;
            const existing = nextWorkspace.subjects.find(
              (s) => s.name.trim().toLowerCase() === clean.toLowerCase()
            );
            if (existing) return existing;
            const created: StudySubject = {
              id: makeId('subj'),
              name: clean,
              examBoard: 'Revision',
              color: SUBJECT_PALETTE[nextWorkspace.subjects.length % SUBJECT_PALETTE.length],
              examDate: '',
              weight: 2,
              createdAt: nowIso,
            };
            nextWorkspace.subjects.push(created);
            return created;
          };

          const touchedSubjects = new Set<string>();
          for (const sd of savedDecks) {
            const subj = ensureSubjInWs(sd.subject);
            const resolvedId = subj ? subj.id : UNCATEGORIZED_SUBJECT_ID;
            const resolvedName = subj ? subj.name : '';
            if (!primarySubjId) primarySubjId = resolvedId;
            touchedSubjects.add(resolvedName || 'Uncategorized');
            const synced = syncMcqToFlashcards(nextWorkspace, {
              subjectName: resolvedName,
              deckTitle: sd.title,
              deckId: sd.id,
              cards: sd.cards.map((c) => ({
                question: c.question,
                answer: c.answer,
                options: c.options,
                correctIndex: c.correctIndex,
              })),
            });
            totalSyncedFlashcards += synced.addedCount;
            nextWorkspace = synced.workspace;
          }

          if (fcSingleQ.trim() && fcSingleA.trim()) {
            const singleTargetDeck = savedDecks[0]?.title || defaultTitle || 'Core Deck';
            const syncedSingle = syncMcqToFlashcards(nextWorkspace, {
              subjectName: defaultSubjName,
              deckTitle: singleTargetDeck,
              cards: [{ question: fcSingleQ.trim(), answer: fcSingleA.trim() }],
            });
            totalSyncedFlashcards += syncedSingle.addedCount;
            nextWorkspace = syncedSingle.workspace;
          }

          let nextDeckGroups = [...(nextWorkspace.deckGroups || [])];
          let nextMcqFolders = [...(nextWorkspace.mcqFolders || [])];

          for (const sd of savedDecks) {
            if (!sd.folder) continue;
            folderSet.add(sd.folder);
            const subj = ensureSubjInWs(sd.subject);
            const resolvedSubjId = subj ? subj.id : '';
            const resolvedSubjName = subj ? subj.name : '';
            const resolvedSubjLower = resolvedSubjName.toLowerCase();
            const existingFcGroup = nextDeckGroups.find(
              (g) =>
                g.subjectId === resolvedSubjId &&
                (g.name || '').trim().toLowerCase() === sd.folder.toLowerCase()
            );
            if (existingFcGroup) {
              if (
                !existingFcGroup.sectionNames.some(
                  (n) => n.trim().toLowerCase() === sd.title.toLowerCase()
                )
              ) {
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
                subjectId: resolvedSubjId,
                sectionNames: [sd.title],
                createdAt: nowIso,
              });
            }

            const existingMcqFol = nextMcqFolders.find((f) => {
              const rawSubj = (f.subject || '').trim().toLowerCase();
              const fSubjLower = !rawSubj || rawSubj === 'uncategorized' ? '' : rawSubj;
              return (
                fSubjLower === resolvedSubjLower &&
                (f.name || '').trim().toLowerCase() === sd.folder.toLowerCase()
              );
            });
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
                subject: resolvedSubjName,
                deckIds: [sd.id],
                createdAt: nowIso,
              });
            }
          }

          const existingMcqSubsLower = new Set(
            (nextWorkspace.mcqSubjects || []).map((s) => s.toLowerCase())
          );
          const addedMcqSubs = Array.from(touchedSubjects).filter(
            (name) => name !== 'General' && !existingMcqSubsLower.has(name.toLowerCase())
          );

          return {
            ...nextWorkspace,
            deckGroups: nextDeckGroups,
            mcqFolders: nextMcqFolders,
            mcqFoldersInitialized: true,
            ...(addedMcqSubs.length
              ? { mcqSubjects: [...(nextWorkspace.mcqSubjects || []), ...addedMcqSubs] }
              : {}),
            updatedAt: nowIso,
          };
        });

        if (primarySubjId) onSelectSubjectId(primarySubjId);
        await refreshMcqDecks(latestMode);
        setMcqRefreshNonce((n) => n + 1);
        setShowMcqCreator(false);
        setFcDeckTitle('');
        setFcDeckFolderId('');
        setFcDeckNewFolderName('');
        setFcSingleQ('');
        setFcSingleA('');
        setFcBatchLines('');
        setErrorMsg(null);
        setInfoMsg(
          `Saved ${fcBatchParsed.mcqCards.length} MCQ question${
            fcBatchParsed.mcqCards.length === 1 ? '' : 's'
          } into ${savedDecks.length} quiz deck${
            savedDecks.length === 1 ? '' : 's'
          }${
            folderSet.size > 0
              ? ` across ${folderSet.size} folder${folderSet.size === 1 ? '' : 's'}`
              : ''
          } and converted ${totalSyncedFlashcards} flashcard${
            totalSyncedFlashcards === 1 ? '' : 's'
          }!`
        );
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Failed to save MCQ quiz.');
      } finally {
        setSavingMcq(false);
      }
      return;
    }

    const parsedCards: Array<{
      q: string;
      a: string;
      sectionName: string;
      folder?: string;
      subject?: string;
    }> = [];

    if (fcSingleQ.trim() && fcSingleA.trim()) {
      parsedCards.push({
        q: fcSingleQ.trim(),
        a: fcSingleA.trim(),
        sectionName: defaultTitle || 'Core Deck',
        subject: defaultSubjName,
      });
    }

    if (fcBatchLines.trim()) {
      const seenBatchQs = new Set<string>();
      for (const c of fcBatchParsed.cards) {
        const f = (c.folder || '').trim();
        const sf = (c.subfolder || '').trim();
        const combinedFolder =
          f && sf && sf.toLowerCase() !== f.toLowerCase() ? `${f} / ${sf}` : f || sf;
        const hasExplicitSec =
          c.sectionName &&
          c.sectionName !== 'Imported Deck' &&
          c.sectionName !== 'Imported MCQ Quiz' &&
          c.sectionName !== 'Imported Quiz' &&
          c.sectionName !== 'General';
        const resolvedSec =
          (c.hasExplicitDeck && c.deck?.trim()) ||
          (hasExplicitSec ? c.sectionName : '') ||
          defaultTitle ||
          combinedFolder ||
          'Core Deck';
        const qClean = c.q.trim();
        const aClean = c.a.trim();
        if (qClean && aClean) {
          seenBatchQs.add(qClean.toLowerCase());
          parsedCards.push({
            q: qClean,
            a: aClean,
            sectionName: resolvedSec,
            ...(combinedFolder ? { folder: combinedFolder } : {}),
            ...(c.subject?.trim() ? { subject: c.subject.trim() } : {}),
          });
        }
      }

      // Catch remaining simple delimiter lines (e.g. "Term - Def", "Term -> Def") without breaking structured Q&A/MCQ pastes
      if (fcBatchParsed.cards.length === 0 || /(?:->|→|\s-\s)/.test(fcBatchLines)) {
        const lines = fcBatchLines
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
        let curFolder = '';
        let curSubfolder = '';
        let curDeck = defaultTitle;
        let curSubject = defaultSubjName;
        for (const line of lines) {
          const sm = line.match(/^(?:subject|course)\s*:\s*(.+)$/i);
          if (sm) {
            curSubject = sm[1].trim();
            continue;
          }
          const fm = line.match(/^(?:folder|group|parent\s*folder|unit)\s*:\s*(.+)$/i);
          if (fm) {
            curFolder = fm[1].trim();
            curSubfolder = '';
            continue;
          }
          const sfm = line.match(/^(?:subfolder|sub-folder|sub\s*folder|subtopic|nested\s*folder)\s*:\s*(.+)$/i);
          if (sfm) {
            curSubfolder = sfm[1].trim();
            continue;
          }
          const dm = line.match(/^(?:deck|set|section)\s*:\s*(.+)$/i);
          if (dm) {
            curDeck = dm[1].trim();
            continue;
          }
          if (
            /^(?:[-•]\s*)?(?:\*\*)?(?:q(?:uestion)?\s*\d*\s*[:.)-]|(?:\([A-F]\)|[A-F][.):])|(?:answer|ans|correct(?:\s*(?:answer|option|choice))?)\s*[:=-]|#)/i.test(
              line
            )
          ) {
            continue;
          }
          let parts: string[] = [];
          if (line.includes('\t')) parts = line.split('\t');
          else if (line.includes('::')) parts = line.split('::');
          else if (line.includes('|')) parts = line.split('|');
          else if (line.includes('→')) parts = line.split('→');
          else if (line.includes('->')) parts = line.split('->');
          else if (line.includes(' - ')) parts = line.split(' - ');
          if (parts.length >= 2) {
            const q = parts[0].replace(/^(?:[-*•]\s*)/, '').trim();
            const a = parts.slice(1).join(' ').trim();
            const combinedFolder =
              curFolder && curSubfolder && curSubfolder.toLowerCase() !== curFolder.toLowerCase()
                ? `${curFolder} / ${curSubfolder}`
                : curFolder || curSubfolder;
            if (q && a && !seenBatchQs.has(q.toLowerCase())) {
              seenBatchQs.add(q.toLowerCase());
              parsedCards.push({
                q,
                a,
                sectionName: curDeck || combinedFolder || 'Core Deck',
                ...(combinedFolder ? { folder: combinedFolder } : {}),
                subject: curSubject,
              });
            }
          }
        }
      }
    }

    if (!parsedCards.length) {
      setErrorMsg(
        'Enter at least one Question & Answer or paste lines (supports MCQ quizzes, CSV, Folder:/Deck: headings, |, ::, or Tab).'
      );
      return;
    }

    const selectedFolderObj =
      fcDeckFolderId && fcDeckFolderId !== '__new__'
        ? (workspace.deckGroups || []).find((g) => g.id === fcDeckFolderId) ||
          (workspace.mcqFolders || []).find((f) => f.id === fcDeckFolderId)
        : undefined;
    const manualFolderName =
      fcDeckFolderId === '__new__'
        ? fcDeckNewFolderName.trim()
        : selectedFolderObj?.name || '';

    const resolvedCards = resolveNonMergingFlashcardImportBatch({
      cards: parsedCards,
      defaultSubject: defaultSubjName,
      manualFolder: manualFolderName,
      preserveExplicitFolder: Boolean(
        fcDeckFolderId && fcDeckFolderId !== '__new__' && selectedFolderObj
      ),
      workspace,
      mcqDecks,
    });

    let primarySelectedSubjId = '';
    const uniqueDecks = new Set<string>();
    const uniqueFolders = new Set<string>();

    onUpdateWorkspace((prev) => {
      const nextSubjects = [...prev.subjects];
      const ensureSubj = (nameRaw: string): StudySubject | null => {
        const clean = (nameRaw || '').trim();
        if (!clean || clean.toLowerCase() === 'uncategorized') return null;
        const existing = nextSubjects.find(
          (s) => s.name.trim().toLowerCase() === clean.toLowerCase()
        );
        if (existing) return existing;
        const created: StudySubject = {
          id: makeId('subj'),
          name: clean,
          examBoard: 'Revision',
          color: SUBJECT_PALETTE[nextSubjects.length % SUBJECT_PALETTE.length],
          examDate: '',
          weight: 2,
          createdAt: nowIso,
        };
        nextSubjects.push(created);
        return created;
      };

      const defaultSubj = ensureSubj(defaultSubjName);
      primarySelectedSubjId = defaultSubj ? defaultSubj.id : UNCATEGORIZED_SUBJECT_ID;

      let nextDeckGroups = [...(prev.deckGroups || [])];
      const newCards: StudyFlashcard[] = [];
      const folderDeckPairs = new Map<
        string,
        { subjectId: string; folderName: string; decks: Set<string> }
      >();

      resolvedCards.forEach((c, idx) => {
        const cardSubj = ensureSubj(c.subject || defaultSubjName);
        const cardSubjId = cardSubj ? cardSubj.id : '';
        if (!primarySelectedSubjId) primarySelectedSubjId = cardSubjId || UNCATEGORIZED_SUBJECT_ID;
        uniqueDecks.add(c.sectionName);
        newCards.push({
          id: makeId(`fc_${idx}`),
          subjectId: cardSubjId,
          topicId: '',
          sectionName: c.sectionName,
          q: c.q,
          a: c.a,
          box: 1,
          dueAt: now,
          flagged: false,
          createdAt: nowIso,
        });
        const folName = (c.folder || '').trim();
        if (folName) {
          uniqueFolders.add(folName);
          const fKey = `${cardSubjId}:::${folName.toLowerCase()}`;
          if (!folderDeckPairs.has(fKey)) {
            folderDeckPairs.set(fKey, {
              subjectId: cardSubjId,
              folderName: folName,
              decks: new Set(),
            });
          }
          folderDeckPairs.get(fKey)!.decks.add(c.sectionName);
        }
      });

      for (const { subjectId, folderName, decks } of folderDeckPairs.values()) {
        const existingGroup = nextDeckGroups.find(
          (g) =>
            g.subjectId === subjectId &&
            g.name.trim().toLowerCase() === folderName.toLowerCase()
        );
        const deckArr = Array.from(decks);
        if (existingGroup) {
          const merged = Array.from(new Set([...existingGroup.sectionNames, ...deckArr]));
          nextDeckGroups = nextDeckGroups.map((g) =>
            g.id === existingGroup.id ? { ...g, sectionNames: merged } : g
          );
        } else {
          nextDeckGroups.push({
            id: makeId('grp'),
            name: folderName,
            subjectId,
            sectionNames: deckArr,
            createdAt: nowIso,
          });
        }
      }

      return {
        ...prev,
        subjects: nextSubjects,
        flashcards: [...prev.flashcards, ...newCards],
        deckGroups: nextDeckGroups,
        updatedAt: nowIso,
      };
    });

    if (primarySelectedSubjId) onSelectSubjectId(primarySelectedSubjId);
    setShowMcqCreator(false);
    setFcDeckTitle('');
    setFcDeckFolderId('');
    setFcDeckNewFolderName('');
    setFcSingleQ('');
    setFcSingleA('');
    setFcBatchLines('');
    setErrorMsg(null);
    setInfoMsg(
      uniqueDecks.size > 1 || uniqueFolders.size > 0
        ? `Added ${parsedCards.length} flashcards across ${uniqueDecks.size} deck${
            uniqueDecks.size === 1 ? '' : 's'
          }${
            uniqueFolders.size > 0
              ? ` in ${uniqueFolders.size} folder${uniqueFolders.size === 1 ? '' : 's'}`
              : ''
          }.`
        : `Added ${parsedCards.length} flashcard${parsedCards.length === 1 ? '' : 's'} to "${
            Array.from(uniqueDecks)[0] || defaultTitle || 'Core Deck'
          }".`
    );
  };

  const handleSavePaste = async (e: FormEvent) => {
    e.preventDefault();
    if (!csvParsed.cards.length) {
      setErrorMsg('Paste questions or upload a CSV first.');
      return;
    }
    if (importFolderId === '__new__' && !importNewFolderName.trim()) {
      setErrorMsg('Enter a name for the new folder.');
      return;
    }

    const manualTitle = importTitle.trim();
    const rawImportSubj = importSubject.trim();
    const defaultSubj = rawImportSubj.toLowerCase() === 'uncategorized' ? '' : rawImportSubj;
    const selectedExistingFolderName =
      importFolderId && importFolderId !== '__new__'
        ? workspace.deckGroups?.find((g) => g.id === importFolderId)?.name ||
          workspace.mcqFolders?.find((f) => f.id === importFolderId)?.name ||
          ''
        : '';
    const manualFolderName =
      importFolderId === '__new__'
        ? importNewFolderName.trim()
        : selectedExistingFolderName;

    if (!manualTitle && !csvStructure.hasStructure && !manualFolderName) {
      setErrorMsg('Enter a Deck Title or include Folder / Deck columns in your import.');
      return;
    }

    setSavingMcq(true);
    setErrorMsg(null);
    try {
      const { groups: rawGroups } = groupImportedMcqDecks({
        cards: csvParsed.cards,
        defaultSubject: defaultSubj,
        importTitle: manualTitle,
        manualFolder: manualFolderName,
      });
      const groups = resolveNonMergingMcqImportGroups({
        groups: rawGroups,
        workspace,
        mcqDecks,
        preserveExplicitFolder: Boolean(selectedExistingFolderName),
      });

      // Fast path for single flat deck with no hierarchy overrides
      if (groups.length === 1 && !groups[0].folder && groups[0].subject === defaultSubj) {
        await finalizeMcqAndSyncFlashcards(
          groups[0].title,
          defaultSubj,
          '',
          groups[0].cards,
          csvText,
          autoConvertToFlashcards,
          undefined,
          true
        );
      } else {
        let latestMode = backendMode;
        const savedDecks: Array<{
          id: string;
          title: string;
          subject: string;
          folder: string;
          cards: ParsedQuizCardInput[];
        }> = [];

        const results = await Promise.all(
          groups.map(async (g) => {
            const res = await persistMcqDeckApi(
              backendMode,
              g.title,
              {
                subject: g.subject,
                ...(groups.length === 1 && csvText ? { rawText: csvText } : {}),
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
            return { ...g, id: res.deck.id, mode: res.mode };
          })
        );

        for (const r of results) {
          latestMode = r.mode;
          savedDecks.push({
            id: r.id,
            title: r.title,
            subject: r.subject,
            folder: r.folder,
            cards: r.cards,
          });
        }
        if (latestMode !== backendMode) setBackendMode(latestMode);
        notifyMcqDecksUpdated();

        let totalSyncedFlashcards = 0;
        let primarySubjId = '';
        const folderSet = new Set<string>();
        const nowIso = new Date().toISOString();

        onUpdateWorkspace((prev) => {
          let nextWorkspace = { ...prev, subjects: [...prev.subjects] };

          const ensureSubjInWs = (nameRaw: string): StudySubject | null => {
            const clean = (nameRaw || '').trim();
            if (!clean || clean.toLowerCase() === 'uncategorized') return null;
            const existing = nextWorkspace.subjects.find(
              (s) => s.name.trim().toLowerCase() === clean.toLowerCase()
            );
            if (existing) return existing;
            const created: StudySubject = {
              id: makeId('subj'),
              name: clean,
              examBoard: 'Revision',
              color: SUBJECT_PALETTE[nextWorkspace.subjects.length % SUBJECT_PALETTE.length],
              examDate: '',
              weight: 2,
              createdAt: nowIso,
            };
            nextWorkspace.subjects.push(created);
            return created;
          };

          const touchedSubjects = new Set<string>();
          for (const sd of savedDecks) {
            const subj = ensureSubjInWs(sd.subject);
            if (!primarySubjId) primarySubjId = subj ? subj.id : UNCATEGORIZED_SUBJECT_ID;
            if (subj) touchedSubjects.add(subj.name);

            if (autoConvertToFlashcards) {
              const synced = syncMcqToFlashcards(nextWorkspace, {
                subjectName: subj ? subj.name : '',
                deckTitle: sd.title,
                deckId: sd.id,
                cards: sd.cards.map((c) => ({
                  question: c.question,
                  answer: c.answer,
                  options: c.options,
                  correctIndex: c.correctIndex,
                })),
              });
              totalSyncedFlashcards += synced.addedCount;
              nextWorkspace = synced.workspace;
            }
          }

          let nextDeckGroups = [...(nextWorkspace.deckGroups || [])];
          let nextMcqFolders = [...(nextWorkspace.mcqFolders || [])];

          for (const sd of savedDecks) {
            if (!sd.folder) continue;
            folderSet.add(sd.folder);
            const subj = ensureSubjInWs(sd.subject);
            const subjIdForFol = subj ? subj.id : '';
            const subjNameForFol = subj ? subj.name : '';

            if (autoConvertToFlashcards) {
              const existingFcGroup = nextDeckGroups.find(
                (g) =>
                  (g.subjectId || '') === subjIdForFol &&
                  (g.name || '').trim().toLowerCase() === sd.folder.toLowerCase()
              );
              if (existingFcGroup) {
                const hasDeck = existingFcGroup.sectionNames.some(
                  (n) => (n || '').trim().toLowerCase() === sd.title.toLowerCase()
                );
                if (!hasDeck) {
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
                  subjectId: subjIdForFol,
                  sectionNames: [sd.title],
                  createdAt: nowIso,
                });
              }
            }

            const existingMcqFol = nextMcqFolders.find(
              (f) =>
                ((f.subject || '').trim().toLowerCase() === subjNameForFol.toLowerCase()) &&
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
                subject: subjNameForFol,
                deckIds: [sd.id],
                createdAt: nowIso,
              });
            }
          }

          const existingMcqSubsLower = new Set(
            (nextWorkspace.mcqSubjects || []).map((s) => s.toLowerCase())
          );
          const addedMcqSubs = Array.from(touchedSubjects).filter(
            (n) => n !== 'General' && !existingMcqSubsLower.has(n.toLowerCase())
          );

          return {
            ...nextWorkspace,
            deckGroups: nextDeckGroups,
            mcqFolders: nextMcqFolders,
            mcqFoldersInitialized: true,
            ...(addedMcqSubs.length
              ? { mcqSubjects: [...(nextWorkspace.mcqSubjects || []), ...addedMcqSubs] }
              : {}),
            updatedAt: nowIso,
          };
        });

        if (primarySubjId) onSelectSubjectId(primarySubjId);
        await refreshMcqDecks(latestMode);
        setMcqRefreshNonce((n) => n + 1);
        setInfoMsg(
          `Imported ${csvParsed.cards.length} Qs into ${savedDecks.length} deck${
            savedDecks.length === 1 ? '' : 's'
          }${
            folderSet.size > 0
              ? ` across ${folderSet.size} folder${folderSet.size === 1 ? '' : 's'}`
              : ''
          }${
            autoConvertToFlashcards
              ? ` (${totalSyncedFlashcards} flashcards created)`
              : ''
          }!`
        );
      }

      setShowMcqCreator(false);
      setImportTitle('');
      setImportFolderId('');
      setImportNewFolderName('');
      setCsvText('');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to import MCQ Quiz.');
    } finally {
      setSavingMcq(false);
    }
  };

  const handleCsvUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      setCsvText(text);
      const quickParsed = parseQuizInputText(text);
      const hasFileHierarchy = quickParsed.cards.some(
        (c) =>
          c.folder ||
          c.subfolder ||
          c.hasExplicitDeck ||
          Boolean(c.deck)
      );
      if (!importTitle.trim() && !hasFileHierarchy) {
        setImportTitle(file.name.replace(/\.[^.]+$/, ''));
      }
      setErrorMsg(null);
    } catch {
      setErrorMsg('Could not read CSV file.');
    }
  };

  // Inline MCQ Editor
  const handleOpenEditMcq = async (deck: QuizDeckSummary) => {
    setLoadingEditMcq(true);
    setEditingMcqDeck(deck);
    setEditMcqTitle(deck.title);
    setEditMcqSubject((deck.subject || '').trim());
    setErrorMsg(null);
    try {
      const cards = await loadMcqDeckCardsApi(backendMode, deck.id);
      if ((deck.cardCount || 0) > 0 && cards.length === 0) {
        setErrorMsg('Could not load this quiz’s questions right now. Please try again.');
        setEditingMcqDeck(null);
        return;
      }
      setEditMcqCards(
        cards.map((c) => {
          const opts = Array.isArray(c.options) && c.options.length > 0 ? [...c.options] : [c.answer];
          while (opts.length < 4) opts.push('');
          const resolvedCorrectIdx =
            typeof c.correctIndex === 'number' &&
            Number.isInteger(c.correctIndex) &&
            c.correctIndex >= 0 &&
            c.correctIndex < opts.length
              ? c.correctIndex
              : Math.max(0, opts.findIndex((o) => o === c.answer));
          return {
            id: c.id || makeId('mc'),
            question: c.question,
            answer: opts[resolvedCorrectIdx] || c.answer,
            section: c.section || deck.title,
            options: opts,
            correctIndex: resolvedCorrectIdx,
          };
        })
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not load quiz questions.');
      setEditingMcqDeck(null);
    } finally {
      setLoadingEditMcq(false);
    }
  };

  const handleSaveEditMcq = async () => {
    if (!editingMcqDeck || savingEditMcq || loadingEditMcq) return;
    const title = editMcqTitle.trim();
    if (!title) {
      setErrorMsg('Quiz title cannot be empty.');
      return;
    }
    const validation = validateMcqEditorCards(editMcqCards, title);
    if (!validation.ok) {
      setErrorMsg(validation.message);
      return;
    }
    const validCards = validation.cards;

    setSavingEditMcq(true);
    setErrorMsg(null);
    try {
      const deckId = editingMcqDeck.id;
      const oldTitle = editingMcqDeck.title;
      const oldSubject = (editingMcqDeck.subject || '').trim();
      const rawTargetSub = editMcqSubject.trim();
      const targetSub = rawTargetSub.toLowerCase() === 'uncategorized' ? '' : rawTargetSub;
      const subjectChanged = targetSub.toLowerCase() !== oldSubject.toLowerCase();
      const { deck: updatedDeck, mode: savedMode, pendingSync } = await updateMcqDeckFullApi(
        backendMode,
        deckId,
        {
          title,
          subject: targetSub,
          cards: validCards,
        }
      );
      if (savedMode !== backendMode) setBackendMode(savedMode);

      let syncedCount = 0;
      onUpdateWorkspace((prev) => {
        let next = prev;
        if (subjectChanged) {
          const oldSubjLower = oldSubject.toLowerCase();
          const oldTitleLower = oldTitle.trim().toLowerCase();
          const nextMcqFolders = (prev.mcqFolders || []).map((f) => {
            const fSubjLower = (f.subject || '').trim().toLowerCase();
            if (fSubjLower !== oldSubjLower) return f;
            const filteredIds = (f.deckIds || []).filter((id) => id !== deckId);
            const filteredTitles = (f.deckTitles || []).filter(
              (t) => t.trim().toLowerCase() !== oldTitleLower
            );
            if (
              filteredIds.length === (f.deckIds || []).length &&
              filteredTitles.length === (f.deckTitles || []).length
            ) {
              return f;
            }
            return { ...f, deckIds: filteredIds, deckTitles: filteredTitles };
          });
          const hasTargetSubject =
            !targetSub ||
            targetSub.toLowerCase() === 'general' ||
            prev.subjects.some((s) => s.name.trim().toLowerCase() === targetSub.toLowerCase()) ||
            (prev.mcqSubjects || []).some((s) => s.trim().toLowerCase() === targetSub.toLowerCase());
          next = {
            ...prev,
            mcqFolders: nextMcqFolders,
            ...(hasTargetSubject
              ? {}
              : { mcqSubjects: [...(prev.mcqSubjects || []), targetSub] }),
            updatedAt: new Date().toISOString(),
          };
        }

        const subjObj = next.subjects.find(
          (s) => s.name.trim().toLowerCase() === targetSub.toLowerCase()
        );
        const hasExistingLinkedCards = Boolean(
          next.flashcards.some(
            (fc) =>
              fc.sourceMcqDeckId === deckId ||
              (!fc.sourceMcqDeckId &&
                subjObj &&
                fc.subjectId === subjObj.id &&
                ((fc.sectionName || '').trim().toLowerCase() === oldTitle.toLowerCase() ||
                  (fc.sectionName || '').trim().toLowerCase() === title.toLowerCase()))
          )
        );
        if (!hasExistingLinkedCards) return next;
        const synced = syncMcqToFlashcards(next, {
          subjectName: targetSub,
          deckTitle: title,
          deckId,
          cards: validCards.map((c) => ({
            id: c.id,
            question: c.question,
            answer: c.answer,
            options: c.options,
            correctIndex: c.correctIndex,
          })),
        });
        syncedCount = synced.addedCount;
        const survivingIds = validCards
          .map((c) => c.id?.trim())
          .filter((id): id is string => Boolean(id));
        const detached = detachFlashcardsFromDeletedMcq(
          synced.workspace,
          deckId,
          survivingIds
        );
        return detached.workspace;
      });

      setMcqDecks(readCachedCloudDecks());
      await refreshMcqDecks(savedMode);
      setMcqRefreshNonce((n) => n + 1);
      setEditingMcqDeck(null);
      const savedTitle = updatedDeck?.title || title;
      const savedCount = updatedDeck?.cardCount ?? validCards.length;
      setInfoMsg(
        `Updated "${savedTitle}" (${savedCount} Qs)${
          syncedCount > 0 ? ` and added ${syncedCount} Flashcard${syncedCount === 1 ? '' : 's'}` : ''
        }.${pendingSync ? ' Saved locally — will sync when online.' : ''}`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save changes.');
    } finally {
      setSavingEditMcq(false);
    }
  };

  // Launch helpers from Library
  const handleStartProgressivePractice = async (
    entries: UnifiedDeckEntry[],
    sessionTitle: string,
    loadingKey: string,
    styleOverride?: StudySessionStyle,
    initialItemId?: string
  ) => {
    if (!entries.length || loadingProgressiveKey) return;
    setLoadingProgressiveKey(loadingKey);
    setErrorMsg(null);
    try {
      const collected: PracticeItemInput[] = [];
      const seenKeys = new Set<string>();

      const mcqEntries = entries.filter((e) => Boolean(e.mcqDeck));
      const loadedCardsList = await Promise.all(
        mcqEntries.map(async (entry) => ({
          entry,
          mcqCards: await loadMcqDeckCardsApi(backendMode, entry.mcqDeck!.id),
        }))
      );

      const loadedByEntryKey = new Map(
        loadedCardsList.map((row) => [row.entry.key, row.mcqCards])
      );

      const normPlain = (s: string) =>
        stripInlineRichTags(s).replace(/\s+/g, ' ').trim().toLowerCase();

      const fcByLearningId = new Map<string, StudyFlashcard>();
      const fcBySourcePair = new Map<string, StudyFlashcard>();
      const unlinkedFcBySubjAndQ = new Map<string, StudyFlashcard>();
      for (const fc of workspace.flashcards) {
        if (fc.learningItemId?.trim()) {
          fcByLearningId.set(fc.learningItemId.trim(), fc);
        }
        if (fc.sourceMcqDeckId?.trim() && fc.sourceMcqCardId?.trim()) {
          fcBySourcePair.set(`${fc.sourceMcqDeckId.trim()}::${fc.sourceMcqCardId.trim()}`, fc);
        }
        if (!fc.sourceMcqDeckId?.trim()) {
          unlinkedFcBySubjAndQ.set(`${fc.subjectId}::${normPlain(fc.q)}`, fc);
        }
      }

      for (const entry of entries) {
        const entryDeckId = entry.mcqDeck?.id?.trim();
        const fcByLowerQ = new Map<string, StudyFlashcard>();
        const fcByCardId = new Map<string, StudyFlashcard>();
        for (const fc of entry.flashcards) {
          fcByLowerQ.set(normPlain(fc.q), fc);
          if (fc.sourceMcqCardId?.trim()) {
            fcByCardId.set(fc.sourceMcqCardId.trim(), fc);
          }
        }

        const mcqCards = loadedByEntryKey.get(entry.key) || [];
        for (const mc of mcqCards) {
          const qClean = String(mc.question || '').trim();
          const aClean = String(mc.answer || '').trim();
          if (!qClean || !aClean) continue;
          const qNorm = normPlain(qClean);
          const mcCardId = mc.id?.trim() || undefined;
          const canonicalLearningId =
            mc.learningItemId?.trim() ||
            (entryDeckId && mcCardId ? `li:${entryDeckId}:${mcCardId}` : undefined);
          const k = canonicalLearningId
            ? `item::${canonicalLearningId}`
            : `${entry.subjectName.toLowerCase()}::${entry.key}::${qNorm}`;
          if (seenKeys.has(k)) continue;
          seenKeys.add(k);
          const matchedFc =
            (canonicalLearningId ? fcByLearningId.get(canonicalLearningId) : undefined) ||
            (entryDeckId && mcCardId ? fcBySourcePair.get(`${entryDeckId}::${mcCardId}`) : undefined) ||
            (mcCardId ? fcByCardId.get(mcCardId) : undefined) ||
            fcByLowerQ.get(qNorm) ||
            (!entryDeckId ? unlinkedFcBySubjAndQ.get(`${entry.subjectId}::${qNorm}`) : undefined);
          const aTier = extractExplicitHighlightSpans(aClean).tier;
          const fcTier = matchedFc ? extractExplicitHighlightSpans(matchedFc.a).tier : 'none';
          const resolvedAnswer =
            matchedFc &&
            normPlain(matchedFc.a) === normPlain(aClean) &&
            ((aTier === 'none' && fcTier !== 'none') || (aTier !== 'mark' && fcTier === 'mark'))
              ? matchedFc.a.trim()
              : aClean;
          const mcChoicesRaw = Array.isArray(mc.options)
            ? mc.options
            : Array.isArray((mc as { choices?: string[] }).choices)
            ? (mc as { choices?: string[] }).choices
            : undefined;
          collected.push({
            id: mc.id || `pr_${collected.length}`,
            question: qClean,
            answer: resolvedAnswer,
            section: entry.title,
            subjectName: entry.subjectName,
            subjectId: entry.subjectId,
            options: mcChoicesRaw,
            flashcardId: matchedFc?.id,
            flashcardBox: matchedFc?.box,
            flashcardDueAt: matchedFc?.dueAt,
            flashcardReps: matchedFc?.reps,
            flashcardEase: matchedFc?.ease,
            flashcardLapses: matchedFc?.lapses,
            flashcardIntervalDays: matchedFc?.intervalDays,
            learningItemId: canonicalLearningId,
            sourceMcqDeckId: entryDeckId,
            sourceMcqCardId: mcCardId,
          });
        }

        // Add any flashcards not already added from MCQ cards
        for (const fc of entry.flashcards) {
          const qClean = fc.q.trim();
          const aClean = fc.a.trim();
          if (!qClean || !aClean) continue;
          const fcLearningId =
            fc.learningItemId?.trim() ||
            (fc.sourceMcqDeckId?.trim() && fc.sourceMcqCardId?.trim()
              ? `li:${fc.sourceMcqDeckId.trim()}:${fc.sourceMcqCardId.trim()}`
              : undefined);
          const k = fcLearningId
            ? `item::${fcLearningId}`
            : `${entry.subjectName.toLowerCase()}::${entry.key}::${normPlain(qClean)}`;
          if (seenKeys.has(k)) continue;
          seenKeys.add(k);
          collected.push({
            id: fc.id,
            question: qClean,
            answer: aClean,
            section: entry.title,
            subjectName: entry.subjectName,
            subjectId: entry.subjectId,
            flashcardId: fc.id,
            flashcardBox: fc.box,
            flashcardDueAt: fc.dueAt,
            flashcardReps: fc.reps,
            flashcardEase: fc.ease,
            flashcardLapses: fc.lapses,
            flashcardIntervalDays: fc.intervalDays,
            learningItemId: fcLearningId,
            sourceMcqDeckId: fc.sourceMcqDeckId,
            sourceMcqCardId: fc.sourceMcqCardId,
          });
        }
      }

      if (!collected.length) {
        setErrorMsg('Add at least one card or question to practice.');
        return;
      }

      if (entries.length === 1) {
        onActiveDeckChange?.(entries[0].mcqDeck?.id || entries[0].title);
      }

      setProgressiveSession({
        title: sessionTitle,
        items: collected,
        entries,
        style: styleOverride || sessionStyle,
        ...(initialItemId ? { initialItemId } : {}),
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not open practice session.');
    } finally {
      setLoadingProgressiveKey(null);
    }
  };

  // Handle resource-specific deep links (?tab=practice&mode=flashcards|mcq|mixed&deck=ID&item=ID)
  const lastLaunchDeckNonceRef = useRef<number>(0);
  useEffect(() => {
    if (!launchDeckRequest || launchDeckRequest.nonce === lastLaunchDeckNonceRef.current) return;
    const { deckId, itemId: reqItemId, mode: reqMode, subjectId: reqSubjId } = launchDeckRequest;
    // Wait until MCQ decks finish initial fetch before failing a deckId lookup
    if (loadingMcqs && deckId && (reqMode === 'mcq' || reqMode === 'mixed' || reqMode === 'live')) {
      return;
    }

    lastLaunchDeckNonceRef.current = launchDeckRequest.nonce;

    const findMatchingEntry = (targetId: string): { subj: SubjectOptionItem; entry: UnifiedDeckEntry } | null => {
      const needle = targetId.trim();
      const needleLower = needle.toLowerCase();
      for (const subj of subjectCatalog) {
        const list = buildUnifiedDecksForSubjectOption(subj, workspace.flashcards, mcqDecks);
        const exact = list.find(
          (e) =>
            e.mcqDeck?.id === needle ||
            e.key === needle ||
            e.flashcards.some(
              (fc) =>
                fc.id === needle ||
                fc.sourceMcqDeckId === needle ||
                fc.learningItemId === needle
            )
        );
        if (exact) return { subj, entry: exact };
      }
      for (const subj of subjectCatalog) {
        const list = buildUnifiedDecksForSubjectOption(subj, workspace.flashcards, mcqDecks);
        const byTitle = list.find((e) => e.title.trim().toLowerCase() === needleLower);
        if (byTitle) return { subj, entry: byTitle };
      }
      return null;
    };

    if (deckId) {
      const found = findMatchingEntry(deckId);
      if (!found) {
        setMode('library');
        setProgressiveSession(null);
        setErrorMsg(`Could not find deck "${deckId}". Showing Practice library instead.`);
        onConsumeLaunchDeck?.();
        return;
      }
      if (reqMode === 'flashcards') {
        setProgressiveSession(null);
        onSelectSubjectId(found.subj.id);
        setFcExternalLaunch({
          subjectId: found.entry.subjectId || UNCATEGORIZED_SUBJECT_ID,
          deckKey: found.entry.key,
          sourceMcqDeckId: found.entry.mcqDeck?.id,
          cardIds: found.entry.flashcards.map((fc) => fc.id),
          initialItemId: reqItemId || undefined,
          deckName: found.entry.title,
          deckNames: [found.entry.title],
          screen: 'play',
          nonce: Date.now(),
        });
        setMode('flashcards');
        onActiveDeckChange?.(found.entry.mcqDeck?.id || found.entry.key);
      } else if (reqMode === 'live' && found.entry.mcqDeck) {
        setLocalQuizLaunch({
          deckIds: [found.entry.mcqDeck.id],
          subjectId: found.entry.subjectId || undefined,
          gameMode: 'classic',
          subject: found.entry.subjectName,
          sourceMode: 'custom',
          nonce: Date.now(),
        });
        setLiveMounted(true);
        setProgressiveSession(null);
        setMode('live');
      } else {
        const targetStyle: StudySessionStyle = reqMode === 'mcq' ? 'mcq-only' : 'varied';
        onSelectSubjectId(found.subj.id);
        setMode('library');
        void handleStartProgressivePractice(
          [found.entry],
          found.entry.title,
          `deeplink:${found.entry.key}`,
          targetStyle,
          reqItemId || undefined
        );
      }
      onConsumeLaunchDeck?.();
      return;
    }

    if (reqMode === 'mixed') {
      const targetSubj =
        (reqSubjId && subjectCatalog.find((s) => s.id === reqSubjId)) ||
        activeSubject;
      if (targetSubj) {
        const list = buildUnifiedDecksForSubjectOption(targetSubj, workspace.flashcards, mcqDecks);
        if (list.length > 0) {
          onSelectSubjectId(targetSubj.id);
          setMode('library');
          void handleStartProgressivePractice(
            list,
            `${targetSubj.name} · Mixed Practice`,
            `deeplink:mixed:${targetSubj.id}`,
            'varied'
          );
        } else {
          setErrorMsg(`No practice decks found in ${targetSubj.name} yet.`);
        }
      }
      onConsumeLaunchDeck?.();
    }
  }, [
    launchDeckRequest,
    loadingMcqs,
    subjectCatalog,
    workspace.flashcards,
    mcqDecks,
    activeSubject,
    onSelectSubjectId,
    onConsumeLaunchDeck,
    onActiveDeckChange,
  ]);

  const handleSyncAdaptiveItemMastery = useCallback(
    (
      item: PracticeItemInput,
      result: {
        passed: boolean;
        mastered: boolean;
        stageAfter: AdaptiveStage;
        flashcardRating?: 1 | 2 | 3 | 4;
        format?: PracticeOutcomeFormat;
      }
    ) => {
      setAdaptiveMemoryTick((n) => n + 1);
      const normPlain = (s: string) =>
        stripInlineRichTags(s).replace(/\s+/g, ' ').trim().toLowerCase();
      // Keep canonical item key accessible for telemetry/logging
      void makeLearningItemAdaptiveKey(item);

      onUpdateWorkspace((prev) => {
        const matched = resolveFlashcardForPracticeItem(prev.flashcards, item, normPlain);
        if (!matched) return prev;
        const idx = prev.flashcards.findIndex((c) => c.id === matched.id);
        if (idx < 0) return prev;
        const rating = deriveFlashcardSrsRating({
          format: result.format ?? 'flashcard',
          passed: result.passed,
          mastered: result.mastered,
          explicitRating: result.flashcardRating,
        });
        if (rating === null) return prev;
        const updatedCard = applyFlashcardReview(prev.flashcards[idx], rating);
        const nextCards = [...prev.flashcards];
        nextCards[idx] = updatedCard;
        return {
          ...prev,
          flashcards: nextCards,
          updatedAt: new Date().toISOString(),
        };
      });
    },
    [onUpdateWorkspace]
  );

  const handleStudyFlashcardsEntries = (entries: UnifiedDeckEntry[]) => {
    if (!entries.length) return;
    const subjId = entries[0].subjectId || UNCATEGORIZED_SUBJECT_ID;
    const names = entries.map((e) => e.title);
    const cardIds = entries.flatMap((e) => e.flashcards.map((fc) => fc.id));
    setProgressiveSession(null);
    setFcExternalLaunch({
      subjectId: subjId,
      deckKey: entries.length === 1 ? entries[0].key : undefined,
      sourceMcqDeckId: entries.length === 1 ? entries[0].mcqDeck?.id : undefined,
      cardIds,
      deckName: names.length === 1 ? names[0] : undefined,
      deckNames: names,
      screen: 'play',
      nonce: Date.now(),
    });
    setMode('flashcards');
  };

  const handleEditEntry = (entry: UnifiedDeckEntry) => {
    if (entry.mcqDeck) {
      void handleOpenEditMcq(entry.mcqDeck);
    } else {
      setFcExternalLaunch({
        subjectId: entry.subjectId || UNCATEGORIZED_SUBJECT_ID,
        deckKey: entry.key,
        cardIds: entry.flashcards.map((fc) => fc.id),
        deckName: entry.title,
        screen: 'manage',
        manageSubTab: 'browse',
        nonce: Date.now(),
      });
      setMode('flashcards');
    }
  };

  const handleLaunchLive = (
    deckIds: string[],
    gameMode: 'classic' | 'monster-brawl',
    subjectName?: string,
    flashcardSectionNames?: string[],
    subjectId?: string,
    sourceMode?: 'custom' | 'flashcards'
  ) => {
    setLocalQuizLaunch({
      deckIds,
      flashcardSectionNames,
      subjectId,
      gameMode,
      subject: subjectName,
      sourceMode,
      nonce: Date.now(),
    });
    setLiveMounted(true);
    setProgressiveSession(null);
    setMode('live');
  };

  const handleLaunchLiveForEntries = (
    entries: UnifiedDeckEntry[],
    gameMode: 'classic' | 'monster-brawl' = 'classic'
  ) => {
    if (!entries.length) return;
    const mcqIds = entries.map((e) => e.mcqDeck?.id).filter(Boolean) as string[];
    const fcNames = entries
      .filter((e) => e.flashcards.length > 0)
      .map((e) => e.title);
    const subjName = entries[0].subjectId
      ? entries[0].subjectName
      : activeSubject && !activeSubject.isUncategorized
      ? activeSubject.name
      : '';
    const subjId = entries[0].subjectId || activeSubject?.id;
    handleLaunchLive(
      mcqIds,
      gameMode,
      subjName,
      fcNames,
      subjId,
      mcqIds.length > 0 && mcqIds.length === entries.length ? 'custom' : 'flashcards'
    );
  };

  const openMcqCreatorModal = (defaultTab: 'builder' | 'flashcards' | 'paste' = 'builder') => {
    const cleanSubj =
      activeSubject && !activeSubject.isUncategorized
        ? activeSubject.name
        : workspace.subjects[0]?.name || '';
    setBuilderSubject(cleanSubj);
    setImportSubject(cleanSubj);
    setFcDeckSubject(cleanSubj);
    setBuilderFolderId('');
    setImportFolderId('');
    setFcDeckFolderId('');
    setBuilderNewFolderName('');
    setImportNewFolderName('');
    setFcDeckNewFolderName('');
    setCreatorTab(defaultTab);
    setErrorMsg(null);
    setShowMcqCreator(true);
  };

  const selectedDeckEntries = useMemo(
    () => unifiedSubjectDecks.filter((d) => selectedDeckKeys.has(d.key)),
    [unifiedSubjectDecks, selectedDeckKeys]
  );

  const toggleSelectDeckKey = (key: string) => {
    setSelectedDeckKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const closeMergeModal = () => {
    if (mergingDecks) return;
    setShowMergeModal(false);
    setMergeSourceEntries([]);
    setMergeSubjectSnapshot(null);
    setMergeTitleDraft('');
  };

  const handleMergeSelectedDecks = async (e: FormEvent) => {
    e.preventDefault();
    const entries = mergeSourceEntries.length >= 2 ? mergeSourceEntries : selectedDeckEntries;
    const subjectSnapshot = mergeSubjectSnapshot || activeSubject;
    if (entries.length < 2 || !subjectSnapshot || mergingDecks) return;
    const targetTitle = mergeTitleDraft.trim();
    if (!targetTitle) {
      setErrorMsg('Enter a name for the merged deck.');
      return;
    }

    setMergingDecks(true);
    setErrorMsg(null);
    try {
      const isUncatTarget = Boolean(subjectSnapshot.isUncategorized);
      const cleanSubjName = isUncatTarget ? '' : (subjectSnapshot.name || '').trim();
      const cleanSubjLower = cleanSubjName.toLowerCase();
      const sourceTitleSet = new Set(entries.map((d) => d.title.trim().toLowerCase()));
      const sourceMcqs = entries
        .map((d) => d.mcqDeck)
        .filter((d): d is QuizDeckSummary => Boolean(d));
      const sourceMcqIdSet = new Set(sourceMcqs.map((d) => d.id));

      let createdMcqDeck: QuizDeckSummary | null = null;
      let mcqKeptCount = 0;
      let mcqSkippedCount = 0;
      let nextMode = backendModeRef.current;

      // 1. Combine MCQ decks (preserving options + correctIndex) and remove exact duplicate cards
      if (sourceMcqs.length > 0) {
        const loadedSources = await Promise.all(
          sourceMcqs.map(async (md) => ({
            meta: md,
            cards: await loadMcqDeckCardsApi(nextMode, md.id),
          }))
        );
        const missingSource = loadedSources.find(
          (item) => item.meta.cardCount > 0 && item.cards.length === 0
        );
        if (missingSource) {
          throw new Error(
            `Could not load questions from "${missingSource.meta.title}". Nothing was deleted.`
          );
        }

        const rawMcqCards: Array<{
          question: string;
          answer: string;
          section: string;
          options?: string[];
          correctIndex?: number;
        }> = [];
        for (const item of loadedSources) {
          for (const c of item.cards) {
            rawMcqCards.push({
              question: c.question,
              answer: c.answer,
              section: targetTitle,
              ...(c.options?.length
                ? {
                    options: c.options,
                    ...(typeof c.correctIndex === 'number'
                      ? { correctIndex: c.correctIndex }
                      : {}),
                  }
                : {}),
            });
          }
        }

        const dedupedMcq = dedupeExactCards(rawMcqCards);
        mcqKeptCount = dedupedMcq.kept.length;
        mcqSkippedCount = dedupedMcq.skippedCount;

        if (dedupedMcq.kept.length > 0) {
          const res = await persistMcqDeckApi(
            nextMode,
            targetTitle,
            {
              subject: cleanSubjName,
              cards: dedupedMcq.kept,
            },
            { suppressEvent: true }
          );
          createdMcqDeck = res.deck;
          nextMode = res.mode;
        }

        const idsToDelete = sourceMcqs
          .map((md) => md.id)
          .filter((id) => !createdMcqDeck || id !== createdMcqDeck.id);
        if (idsToDelete.length > 0) {
          const delModes = await Promise.all(
            idsToDelete.map((id) => deleteMcqDeckApi(nextMode, id, { suppressEvent: true }))
          );
          nextMode = delModes[delModes.length - 1];
        }
      }

      // 2. Snapshot exact source flashcards and remove exact duplicates synchronously
      const sourceFlashcards = entries.flatMap((d) => d.flashcards);
      const sourceCardIds = new Set(sourceFlashcards.map((c) => c.id));
      const dedupedFc = dedupeExactFlashcards(sourceFlashcards);
      const keepFcIds = new Set(dedupedFc.kept.map((c) => c.id));
      const fcKeptCount = dedupedFc.kept.length;
      const fcSkippedCount = dedupedFc.skippedCount;

      const distinctTopicIds = new Set(
        dedupedFc.kept.map((c) => c.topicId).filter((id): id is string => Boolean(id))
      );
      const sharedTopicId =
        distinctTopicIds.size === 1 && dedupedFc.kept.every((c) => Boolean(c.topicId))
          ? Array.from(distinctTopicIds)[0]
          : undefined;

      // 3. Apply flashcard + folder (both deckGroups & mcqFolders) updates atomically
      const existingSubjMatch = isUncatTarget
        ? undefined
        : workspace.subjects.find(
            (s) =>
              (subjectSnapshot.isRegisteredSubject && s.id === subjectSnapshot.id) ||
              s.name.trim().toLowerCase() === cleanSubjLower
          );
      const fallbackNewSubjId = isUncatTarget
        ? ''
        : existingSubjMatch
        ? existingSubjMatch.id
        : makeId('subj');
      const needsRegisteredSubject = !isUncatTarget && !existingSubjMatch && fcKeptCount > 0;
      const resolvedSubjId = isUncatTarget
        ? ''
        : existingSubjMatch
        ? existingSubjMatch.id
        : fallbackNewSubjId;

      onUpdateWorkspace((prev) => {
        const nowIso = new Date().toISOString();
        let nextSubjects = prev.subjects;
        let targetSubjId = resolvedSubjId;
        const foundInPrev = isUncatTarget
          ? undefined
          : prev.subjects.find(
              (s) =>
                (subjectSnapshot.isRegisteredSubject && s.id === subjectSnapshot.id) ||
                s.name.trim().toLowerCase() === cleanSubjLower
            );
        if (isUncatTarget) {
          targetSubjId = '';
        } else if (foundInPrev) {
          targetSubjId = foundInPrev.id;
        } else if (fcKeptCount > 0) {
          const newSubj: StudySubject = {
            id: fallbackNewSubjId,
            name: cleanSubjName,
            examBoard: 'Revision',
            color: SUBJECT_PALETTE[prev.subjects.length % SUBJECT_PALETTE.length],
            examDate: '',
            weight: 2,
            createdAt: nowIso,
          };
          nextSubjects = [...prev.subjects, newSubj];
          targetSubjId = fallbackNewSubjId;
        }

        const nextFlashcards =
          sourceCardIds.size > 0
            ? prev.flashcards
                .filter((c) => !sourceCardIds.has(c.id) || keepFcIds.has(c.id))
                .map((c) =>
                  keepFcIds.has(c.id)
                    ? {
                        ...c,
                        subjectId: targetSubjId,
                        sectionName: targetTitle,
                        topicId: sharedTopicId,
                      }
                    : c
                )
            : prev.flashcards;

        let insertedFcFolder = false;
        const nextGroups =
          sourceCardIds.size > 0
            ? (prev.deckGroups || []).map((g) => {
                if (g.subjectId !== targetSubjId) return g;
                const hadMatch = g.sectionNames.some((n) =>
                  sourceTitleSet.has(n.trim().toLowerCase())
                );
                const cleaned = g.sectionNames.filter(
                  (n) => !sourceTitleSet.has(n.trim().toLowerCase())
                );
                if (hadMatch && !insertedFcFolder && fcKeptCount > 0) {
                  insertedFcFolder = true;
                  if (!cleaned.some((n) => n.trim().toLowerCase() === targetTitle.toLowerCase())) {
                    cleaned.push(targetTitle);
                  }
                }
                return { ...g, sectionNames: cleaned };
              })
            : prev.deckGroups;

        let insertedMcqFolder = false;
        const nextMcqFolders =
          sourceMcqIdSet.size > 0 || sourceCardIds.size > 0
            ? (prev.mcqFolders || []).map((f) => {
                const rawFSubj = (f.subject || '').trim().toLowerCase();
                const fSubjLower = !rawFSubj || rawFSubj === 'uncategorized' ? '' : rawFSubj;
                const deckIds = f.deckIds || [];
                const deckTitles = f.deckTitles || [];
                const hadIdMatch = deckIds.some((id) => sourceMcqIdSet.has(id));
                const hadTitleMatch =
                  fSubjLower === cleanSubjLower &&
                  deckTitles.some((t) => sourceTitleSet.has((t || '').trim().toLowerCase()));
                if (!hadIdMatch && !hadTitleMatch) return f;
                const cleanedIds = deckIds.filter((id) => !sourceMcqIdSet.has(id));
                const cleanedTitles =
                  fSubjLower === cleanSubjLower
                    ? deckTitles.filter((t) => !sourceTitleSet.has((t || '').trim().toLowerCase()))
                    : [...deckTitles];
                if (!insertedMcqFolder && fSubjLower === cleanSubjLower) {
                  if (createdMcqDeck) {
                    insertedMcqFolder = true;
                    if (!cleanedIds.includes(createdMcqDeck.id)) {
                      cleanedIds.push(createdMcqDeck.id);
                    }
                  } else if (fcKeptCount > 0) {
                    insertedMcqFolder = true;
                    if (
                      !cleanedTitles.some(
                        (t) => t.trim().toLowerCase() === targetTitle.toLowerCase()
                      )
                    ) {
                      cleanedTitles.push(targetTitle);
                    }
                  }
                }
                return {
                  ...f,
                  deckIds: cleanedIds,
                  deckTitles: cleanedTitles.length > 0 ? cleanedTitles : undefined,
                };
              })
            : prev.mcqFolders;

        return {
          ...prev,
          subjects: nextSubjects,
          flashcards: nextFlashcards,
          ...(nextGroups !== prev.deckGroups ? { deckGroups: nextGroups } : {}),
          ...(nextMcqFolders !== prev.mcqFolders
            ? { mcqFolders: nextMcqFolders, mcqFoldersInitialized: true }
            : {}),
          updatedAt: nowIso,
        };
      });

      if (needsRegisteredSubject) {
        onSelectSubjectId(resolvedSubjId);
      }

      if (sourceMcqs.length > 0) {
        notifyMcqDecksUpdated();
        if (nextMode !== backendModeRef.current) setBackendMode(nextMode);
        await refreshMcqDecks(nextMode, { force: true });
        setMcqRefreshNonce((n) => n + 1);
      }

      const totalKept =
        mcqKeptCount > 0 && fcKeptCount > 0
          ? Math.max(mcqKeptCount, fcKeptCount)
          : mcqKeptCount + fcKeptCount;
      const duplicatesRemoved =
        mcqKeptCount > 0 && fcKeptCount > 0
          ? Math.max(mcqSkippedCount, fcSkippedCount)
          : mcqSkippedCount + fcSkippedCount;

      setSelectedDeckKeys(new Set());
      setShowMergeModal(false);
      setMergeSourceEntries([]);
      setMergeSubjectSnapshot(null);
      setMergeTitleDraft('');
      setInfoMsg(
        `Merged ${entries.length} decks into "${targetTitle}" (${totalKept} card${
          totalKept === 1 ? '' : 's'
        }${
          duplicatesRemoved > 0
            ? ` · ${duplicatesRemoved} duplicate${duplicatesRemoved === 1 ? '' : 's'} removed`
            : ''
        }).`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not merge decks.');
    } finally {
      setMergingDecks(false);
    }
  };

  const openExportModal = useCallback(
    async (entries: UnifiedDeckEntry[], label: string) => {
      if (!entries.length) return;
      const folderByDeckKey = new Map<string, string>();
      subjectFolderBundles.folders.forEach((f) => {
        f.decks.forEach((d) => folderByDeckKey.set(d.key, f.name));
      });
      setExportModalState({ label, payloads: [], loading: true, copied: false });
      try {
        const payloads: ExportableDeckPayload[] = await Promise.all(
          entries.map(async (entry) => {
            const mcqCards = entry.mcqDeck
              ? await loadMcqDeckCardsApi(backendMode, entry.mcqDeck.id)
              : [];
            return {
              title: entry.title,
              subjectName: entry.subjectName,
              folderName: folderByDeckKey.get(entry.key),
              mcqCards: mcqCards.map((c) => ({
                question: c.question,
                answer: c.answer,
                section: c.section || entry.title,
                options: c.options,
              })),
              flashcards: entry.flashcards,
            };
          })
        );
        setExportModalState((prev) =>
          prev && prev.label === label ? { ...prev, payloads, loading: false } : prev
        );
      } catch (err) {
        setExportModalState(null);
        setErrorMsg(err instanceof Error ? err.message : 'Could not prepare deck export.');
      }
    },
    [backendMode, subjectFolderBundles.folders]
  );

  // Overall stats
  const totalDeckCount = useMemo(() => {
    let sum = 0;
    subjectStatsMap.forEach((v) => {
      sum += v.decks;
    });
    return sum;
  }, [subjectStatsMap]);

  const effectiveLiveLaunch = localQuizLaunch || pendingQuizLaunch || null;
  const consumeLiveLaunch = useCallback(() => {
    setLocalQuizLaunch(null);
    onConsumeQuizLaunch?.();
  }, [onConsumeQuizLaunch]);

  const handleRequestDecksForLive = useCallback(() => {
    void refreshMcqDecks();
  }, [refreshMcqDecks]);

  const handleOpenDecksFromLive = useCallback(() => {
    setProgressiveSession(null);
    setMode('library');
  }, []);

  const handleConsumeExternalFcLaunch = useCallback(() => {
    setFcExternalLaunch(null);
  }, []);

  const handleMcqDeckCreatedFromFc = useCallback(() => {
    void refreshMcqDecks();
    setMcqRefreshNonce((n) => n + 1);
  }, [refreshMcqDecks]);

  const handleNavigateFromFlashcards = useCallback(
    (tab: WorkspaceTab) => {
      if (tab === 'mcq') {
        setProgressiveSession(null);
        setMode('library');
      } else if (tab === 'quiz') {
        setProgressiveSession(null);
        setLiveMounted(true);
        setLiveResetNonce((n) => n + 1);
        setMode('live');
      } else {
        onNavigate(tab);
      }
    },
    [onNavigate]
  );

  // Subject quick-study stats
  const activeSubjectSummary = useMemo(() => {
    let totalItems = 0;
    let totalDue = 0;
    let totalMastered = 0;
    const dueOrWeakEntries: UnifiedDeckEntry[] = [];
    for (const entry of unifiedSubjectDecks) {
      const count = Math.max(entry.flashcards.length, entry.mcqDeck?.cardCount || 0);
      totalItems += count;
      totalDue += entry.dueCount;
      const m = countMasteredForEntry(entry, adaptiveMapSnapshot);
      totalMastered += m;
      if (entry.dueCount > 0 || m < count) {
        dueOrWeakEntries.push(entry);
      }
    }
    const pct = totalItems > 0 ? Math.round((totalMastered / totalItems) * 100) : 0;
    return {
      totalItems,
      totalDue,
      totalMastered,
      pct,
      dueOrWeakEntries: dueOrWeakEntries.length > 0 ? dueOrWeakEntries : unifiedSubjectDecks,
    };
  }, [unifiedSubjectDecks, adaptiveMapSnapshot, countMasteredForEntry]);

  // Render Unified Deck Card (clean, simple, integrated MCQ + Flashcards + Live)
  const renderDeckCard = (entry: UnifiedDeckEntry, currentFolderId: string | null) => {
    const isLaunching = loadingProgressiveKey === entry.key;
    const isDragging = dragPayload?.type === 'deck' && dragPayload.entry.key === entry.key;
    const isSelected = selectedDeckKeys.has(entry.key);

    const itemCount = Math.max(entry.flashcards.length, entry.mcqDeck?.cardCount || 0);
    const adaptiveMastered = countMasteredForEntry(entry, adaptiveMapSnapshot);
    const pct = itemCount > 0 ? Math.round((adaptiveMastered / itemCount) * 100) : 0;
    const sourceNote = resolveSourceNoteForDeck(workspace, {
      deckTitle: entry.title,
      subjectId: entry.subjectId,
      flashcards: entry.flashcards,
    });

    if (renamingEntryKey === entry.key) {
      return (
        <form
          key={entry.key}
          onSubmit={(e) => {
            e.preventDefault();
            void handleRenameEntry(entry, renameEntryDraft);
          }}
          className="sd-card flex flex-col justify-between gap-2.5 p-3.5"
        >
          <input
            type="text"
            autoFocus
            value={renameEntryDraft}
            onChange={(e) => setRenameEntryDraft(e.target.value)}
            placeholder="Deck name…"
            className="sd-input py-1.5 text-xs font-bold"
          />
          <div className="flex justify-end gap-1.5">
            <button
              type="button"
              onClick={() => setRenamingEntryKey(null)}
              className="sd-btn px-2.5 py-1 text-[11px]"
            >
              Cancel
            </button>
            <button type="submit" className="sd-btn-pri px-3 py-1 text-[11px]">
              Save
            </button>
          </div>
        </form>
      );
    }

    return (
      <div
        key={entry.key}
        draggable
        onDragStart={(e: DragEvent<HTMLDivElement>) => {
          e.stopPropagation();
          startPracticeDrag(e, { type: 'deck', entry }, entry.title);
        }}
        onDragEnd={() => {
          clearPracticeDrag();
        }}
        className={`group flex flex-col justify-between rounded-xl border p-4 transition-[border-color,background-color,opacity] duration-100 ${
          isSelected
            ? 'border-[var(--e3)] bg-[color-mix(in_srgb,var(--e3)_6%,var(--card))]'
            : 'border-[var(--line)] bg-[var(--card)] hover:border-[var(--mute)]'
        } ${isDragging ? 'opacity-40' : ''}`}
      >
        <div>
          <div className="flex items-start justify-between gap-2">
            <div className="flex min-w-0 flex-1 items-start gap-2">
              <button
                type="button"
                onClick={() => toggleSelectDeckKey(entry.key)}
                aria-label={isSelected ? `Deselect ${entry.title}` : `Select ${entry.title}`}
                className={`mt-0.5 shrink-0 cursor-pointer transition-colors ${
                  isSelected
                    ? 'text-[var(--e3)]'
                    : 'text-[var(--mute)]/45 hover:text-[var(--ink)] group-hover:text-[var(--mute)]'
                }`}
              >
                {isSelected ? (
                  <CheckSquare className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <Square className="h-4 w-4" aria-hidden="true" />
                )}
              </button>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1">
                  <GripVertical
                    className="h-3.5 w-3.5 shrink-0 cursor-grab text-[var(--mute)]/40 group-hover:text-[var(--mute)] active:cursor-grabbing"
                    aria-hidden="true"
                  />
                  <h3
                    className="truncate font-display text-sm font-bold text-[var(--ink)]"
                    title={entry.title}
                  >
                    {entry.title}
                  </h3>
                </div>
                <div className="font-mono-num mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[var(--mute)] tabular-nums">
                  <span>
                    <strong className="font-semibold text-[var(--ink)]">{itemCount}</strong>{' '}
                    item{itemCount === 1 ? '' : 's'}
                  </span>
                  {entry.mcqDeck && entry.flashcards.length > 0 && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-medium text-[var(--e3)]">MCQ + Cards</span>
                    </>
                  )}
                  {itemCount > 0 && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>{pct}% mastered</span>
                    </>
                  )}
                </div>
              </div>
            </div>

            <div className="relative flex shrink-0 items-center gap-0.5">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setDeckMenuKey((prev) => (prev === entry.key ? null : entry.key));
                }}
                title="Deck options"
                aria-label={`Options for ${entry.title}`}
                aria-expanded={deckMenuKey === entry.key}
                className={`cursor-pointer rounded-md p-1.5 transition-colors ${
                  deckMenuKey === entry.key
                    ? 'bg-[var(--bg)] text-[var(--ink)]'
                    : 'text-[var(--mute)] hover:bg-[var(--bg)] hover:text-[var(--ink)]'
                }`}
              >
                <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
              </button>

              {deckMenuKey === entry.key && (
                <div
                  onClick={(e) => e.stopPropagation()}
                  className="sd-card absolute right-0 top-8 z-30 w-48 space-y-0.5 p-1.5 shadow-lg"
                >
                  <button
                    type="button"
                    onClick={() => {
                      setDeckMenuKey(null);
                      handleEditEntry(entry);
                    }}
                    className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-[var(--ink)] hover:bg-[var(--bg)]"
                  >
                    <Edit3 className="h-3.5 w-3.5 text-[var(--mute)]" aria-hidden="true" />
                    <span>{entry.mcqDeck ? 'Edit Questions' : 'Edit Flashcards'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setDeckMenuKey(null);
                      setRenamingEntryKey(entry.key);
                      setRenameEntryDraft(entry.title);
                    }}
                    className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-[var(--ink)] hover:bg-[var(--bg)]"
                  >
                    <Pencil className="h-3.5 w-3.5 text-[var(--mute)]" aria-hidden="true" />
                    <span>Rename Deck</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDuplicateEntry(entry, currentFolderId)}
                    className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-[var(--ink)] hover:bg-[var(--bg)]"
                  >
                    <Copy className="h-3.5 w-3.5 text-[var(--mute)]" aria-hidden="true" />
                    <span>Duplicate Deck</span>
                  </button>
                  {sourceNote && (
                    <button
                      type="button"
                      onClick={() => {
                        setDeckMenuKey(null);
                        onNavigate('notes', {
                          subjectId: sourceNote.subjectId || UNCATEGORIZED_SUBJECT_ID,
                          topicId: sourceNote.id,
                        });
                      }}
                      className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-[var(--e3)] hover:bg-[var(--bg)]"
                    >
                      <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Open Source Note</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setDeckMenuKey(null);
                      setQuickMoveEntryKey((prev) => (prev === entry.key ? null : entry.key));
                    }}
                    className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-[var(--ink)] hover:bg-[var(--bg)]"
                  >
                    <MoveRight className="h-3.5 w-3.5 text-[var(--mute)]" aria-hidden="true" />
                    <span>Move to Folder</span>
                  </button>
                  {entry.mcqDeck && entry.flashcards.length < entry.mcqDeck.cardCount && (
                    <button
                      type="button"
                      onClick={() => {
                        setDeckMenuKey(null);
                        void handleCreateFlashcardsFromMcqEntry(entry);
                      }}
                      className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-[var(--ok)] hover:bg-[var(--bg)]"
                    >
                      <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>
                        {entry.flashcards.length === 0 ? 'Make Flashcards' : 'Sync Flashcards'}
                      </span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleResetEntriesProgress([entry])}
                    className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-[var(--ink)] hover:bg-[var(--bg)]"
                  >
                    <RotateCcw className="h-3.5 w-3.5 text-[var(--mute)]" aria-hidden="true" />
                    <span>Reset Progress</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setDeckMenuKey(null);
                      void openExportModal([entry], entry.title);
                    }}
                    className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-[var(--ink)] hover:bg-[var(--bg)]"
                  >
                    <Download className="h-3.5 w-3.5 text-[var(--mute)]" aria-hidden="true" />
                    <span>Export Deck</span>
                  </button>
                  <div className="my-1 h-px bg-[var(--line)]" />
                  <button
                    type="button"
                    onClick={() => {
                      setDeckMenuKey(null);
                      setConfirmDeleteKey(entry.key);
                    }}
                    className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-semibold text-[var(--bad)] hover:bg-[color-mix(in_srgb,var(--bad)_10%,var(--bg))]"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Delete Deck</span>
                  </button>
                </div>
              )}
            </div>
          </div>

          {itemCount > 0 && (
            <div className="mt-2.5 h-1 w-full overflow-hidden rounded-full bg-[var(--line)]/60">
              <div
                className="h-full rounded-full transition-[width] duration-200"
                style={{
                  width: `${pct}%`,
                  backgroundColor: entry.subjectColor || 'var(--ok)',
                }}
              />
            </div>
          )}

          {/* Inline Delete Deck Confirmation */}
          {confirmDeleteKey === entry.key && (
            <div className="mt-2.5 flex items-center justify-between gap-2 rounded-xl border border-[var(--bad)]/40 bg-[color-mix(in_srgb,var(--bad)_8%,var(--bg))] px-2.5 py-2 text-xs">
              <span className="truncate font-semibold text-[var(--bad)]">Delete this deck?</span>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void handleDeleteEntry(entry)}
                  className="cursor-pointer rounded-md bg-[var(--bad)] px-2.5 py-1 text-[11px] font-bold text-white hover:opacity-90"
                >
                  Delete
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDeleteKey(null)}
                  className="sd-btn px-2 py-1 text-[11px]"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {/* Inline 1-Tap Quick Move Drawer (replaces rigid Move Modal & supports touch devices) */}
          {quickMoveEntryKey === entry.key && (
            <div className="mt-3 space-y-2 rounded-xl border border-[var(--e3)]/35 bg-[var(--bg)] p-2.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-bold text-[var(--ink)]">Move to folder</span>
                <button
                  type="button"
                  onClick={() => setQuickMoveEntryKey(null)}
                  className="cursor-pointer p-0.5 text-[var(--mute)] hover:text-[var(--ink)]"
                  aria-label="Close move menu"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
              <div className="flex flex-wrap gap-1">
                <button
                  type="button"
                  onClick={() => {
                    void assignEntryToFolder(entry, null);
                    setQuickMoveEntryKey(null);
                  }}
                  className={`cursor-pointer rounded-md border px-2 py-1 text-[11px] transition-colors ${
                    !currentFolderId
                      ? 'border-[var(--e3)] bg-[var(--e3)] font-semibold text-white'
                      : 'border-[var(--line)] bg-[var(--card)] text-[var(--mute)] hover:border-[var(--mute)] hover:text-[var(--ink)]'
                  }`}
                >
                  Unfoldered
                </button>
                {subjectFolderBundles.folders.map((f) => {
                  const isHere = currentFolderId === f.id;
                  return (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => {
                        void assignEntryToFolder(entry, f.id);
                        setQuickMoveEntryKey(null);
                      }}
                      className={`cursor-pointer rounded-md border px-2 py-1 text-[11px] transition-colors ${
                        isHere
                          ? 'border-[var(--e3)] bg-[var(--e3)] font-semibold text-white'
                          : 'border-[var(--line)] bg-[var(--card)] text-[var(--ink)] hover:border-[var(--e3)]'
                      }`}
                    >
                      {f.name}
                    </button>
                  );
                })}
              </div>
              {subjectCatalog.length > 1 && (
                <div className="flex items-center gap-2 border-t border-[var(--line)]/60 pt-2">
                  <span className="shrink-0 text-[11px] text-[var(--mute)]">Subject:</span>
                  <select
                    aria-label={`Move ${entry.title} to subject`}
                    value={entry.subjectId || UNCATEGORIZED_SUBJECT_ID}
                    onChange={(e) => {
                      const dest = subjectCatalog.find((s) => s.id === e.target.value);
                      if (dest && dest.id !== (entry.subjectId || UNCATEGORIZED_SUBJECT_ID)) {
                        void assignEntryToFolder(entry, null, dest);
                        setQuickMoveEntryKey(null);
                      }
                    }}
                    className="sd-input py-1 text-[11px]"
                  >
                    {subjectCatalog.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Clean Integrated Action Row */}
        <div className="mt-3.5 flex flex-wrap items-center gap-1.5 border-t border-[var(--line)]/70 pt-3">
          <button
            type="button"
            disabled={isLaunching || itemCount === 0}
            onClick={() => void handleStartProgressivePractice([entry], entry.title, entry.key)}
            title={`${SESSION_STYLE_META[sessionStyle].label} Practice: ${SESSION_STYLE_META[sessionStyle].shortDesc}`}
            className="sd-btn-pri flex-1 px-3 py-1.5 text-xs whitespace-nowrap"
          >
            {isLaunching ? (
              <RefreshCw className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Brain className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>{isLaunching ? 'Loading…' : 'Practice'}</span>
          </button>

          {entry.flashcards.length > 0 && (
            <button
              type="button"
              onClick={() => handleStudyFlashcardsEntries([entry])}
              title="Study as Flashcards"
              className="sd-btn px-2.5 py-1.5 text-xs whitespace-nowrap"
            >
              <Layers className="h-3.5 w-3.5 text-[var(--mute)]" aria-hidden="true" />
              <span>Flashcards</span>
            </button>
          )}

          {entry.mcqDeck && entry.flashcards.length < entry.mcqDeck.cardCount && (
            <button
              type="button"
              disabled={creatingFlashcardsKey === entry.key}
              onClick={() => void handleCreateFlashcardsFromMcqEntry(entry)}
              title="Create Flashcards from MCQ (Front = Question, Back = Correct Answer)"
              className="sd-btn px-2.5 py-1.5 text-xs font-semibold text-[var(--ok)] whitespace-nowrap disabled:opacity-50"
            >
              {creatingFlashcardsKey === entry.key ? (
                <RefreshCw className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>{entry.flashcards.length === 0 ? 'Make Flashcards' : 'Sync Flashcards'}</span>
            </button>
          )}

          {itemCount > 0 && (
            <button
              type="button"
              onClick={() => handleLaunchLiveForEntries([entry], 'classic')}
              title="Play in Live Arena"
              className="sd-btn px-2.5 py-1.5 text-xs font-semibold text-[var(--e3)] whitespace-nowrap"
            >
              <Gamepad2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Live</span>
            </button>
          )}
          {sourceNote && (
            <button
              type="button"
              onClick={() =>
                onNavigate('notes', {
                  subjectId: sourceNote.subjectId || UNCATEGORIZED_SUBJECT_ID,
                  topicId: sourceNote.id,
                })
              }
              title={`Open linked note: ${sourceNote.name}`}
              className="sd-btn px-2 py-1.5 text-xs text-[var(--mute)] hover:text-[var(--ink)] whitespace-nowrap"
            >
              <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">Note</span>
            </button>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[var(--bg)]">
      {/* Unified Practice Header Bar */}
      <div className="shrink-0 border-b border-[var(--line)] bg-[var(--card)] px-4 py-3 sm:px-6">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
            <h1 className="font-display text-xl font-extrabold tracking-tight text-[var(--ink)] sm:text-2xl">
              Practice
            </h1>
            <span className="font-mono-num text-xs font-medium text-[var(--mute)] tabular-nums">
              {totalDeckCount} deck{totalDeckCount === 1 ? '' : 's'} ·{' '}
              {Math.max(workspace.flashcards.length, mcqDecks.reduce((s, d) => s + d.cardCount, 0))} items
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="sd-seg" role="tablist" aria-label="Practice mode">
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'library'}
                aria-pressed={mode === 'library'}
                onClick={() => {
                  setProgressiveSession(null);
                  setMode('library');
                }}
                className="sd-seg-btn whitespace-nowrap"
              >
                <FolderOpen className="mr-1 -mt-0.5 inline h-3.5 w-3.5" aria-hidden="true" />
                Overview
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'flashcards'}
                aria-pressed={mode === 'flashcards'}
                onClick={() => {
                  setProgressiveSession(null);
                  setMode('flashcards');
                }}
                className="sd-seg-btn whitespace-nowrap"
              >
                <Layers className="mr-1 -mt-0.5 inline h-3.5 w-3.5" aria-hidden="true" />
                Flashcards
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'live'}
                aria-pressed={mode === 'live'}
                onClick={() => {
                  setProgressiveSession(null);
                  setLiveMounted(true);
                  setMode('live');
                }}
                className="sd-seg-btn whitespace-nowrap"
              >
                <Gamepad2 className="mr-1 -mt-0.5 inline h-3.5 w-3.5" aria-hidden="true" />
                Live Arena
              </button>
            </div>

            <button
              type="button"
              onClick={() => openMcqCreatorModal('builder')}
              className="sd-btn-pri px-3 py-1.5 text-xs whitespace-nowrap"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>New Deck</span>
            </button>

            <button
              type="button"
              onClick={onOpenImport}
              className="sd-btn px-2.5 py-1.5 text-xs whitespace-nowrap"
            >
              <Upload className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Import</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setByokReason(undefined);
                setByokModalOpen(true);
              }}
              title={
                byokConfig
                  ? `API Key active (${byokConfig.provider})`
                  : 'Import your personal AI API key'
              }
              className={`sd-btn px-2.5 py-1.5 text-xs whitespace-nowrap ${
                byokConfig
                  ? 'border-[var(--ok)]/50 text-[var(--ok)]'
                  : 'border-[var(--e2)]/50 text-[var(--e2)]'
              }`}
            >
              <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                {byokConfig
                  ? byokConfig.provider === 'gemini'
                    ? 'Gemini Key'
                    : byokConfig.provider === 'grok'
                    ? 'Grok Key'
                    : 'API Key'
                  : 'API Key'}
              </span>
            </button>
          </div>
        </div>
      </div>

      {/* Mode 1: Progressive Practice Player OR Unified Practice Workspace (Overview + Flashcards sharing one sidebar) */}
      {mode === 'library' && progressiveSession ? (
        <Suspense fallback={<PracticePlayerFallback label="Loading practice session…" />}>
        <LazyProgressivePracticePlayer
          title={progressiveSession.title}
          items={progressiveSession.items}
          isActive={Boolean(isActiveTab && mode === 'library' && progressiveSession)}
          subjectId={activeSubject?.isUncategorized ? undefined : activeSubject?.id}
          initialStyle={progressiveSession.style}
          initialItemId={progressiveSession.initialItemId}
          onStyleChange={(st) => {
            setSessionStyle(st);
            setProgressiveSession((prev) => (prev ? { ...prev, style: st } : prev));
          }}
          onRecordStudyMinute={(sessionId, minutes, meta) => {
            onUpdateWorkspace((prev) =>
              upsertActiveStudyMinute(prev, sessionId, minutes, {
                subjectId: meta.subjectId || (activeSubject?.isUncategorized ? undefined : activeSubject?.id),
                kind: 'recall',
                note: meta.note,
              })
            );
          }}
          onClose={() => setProgressiveSession(null)}
          onOpenFlashcards={() => handleStudyFlashcardsEntries(progressiveSession.entries)}
          onOpenLiveArena={() => handleLaunchLiveForEntries(progressiveSession.entries, 'classic')}
          onOpenMonsterBrawl={() =>
            handleLaunchLiveForEntries(progressiveSession.entries, 'monster-brawl')
          }
          onSyncItemMastery={handleSyncAdaptiveItemMastery}
        />
        </Suspense>
      ) : (mode === 'library' || mode === 'flashcards') && (
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-6">
          <div className="mx-auto max-w-7xl space-y-4">
            {errorMsg && (
              <div
                role="alert"
                className="flex items-center justify-between gap-2 rounded-xl border border-[var(--bad)]/40 bg-[color-mix(in_srgb,var(--bad)_10%,var(--card))] px-4 py-2.5 text-xs font-medium text-[var(--bad)]"
              >
                <div className="flex items-center gap-2">
                  <XCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{errorMsg}</span>
                </div>
                <button type="button" onClick={() => setErrorMsg(null)} className="p-0.5">
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            )}

            {infoMsg && (
              <div
                role="status"
                className="flex items-center justify-between gap-2 rounded-xl border border-[var(--ok)]/40 bg-[color-mix(in_srgb,var(--ok)_9%,var(--card))] px-4 py-2.5 text-xs font-medium text-[var(--ink)]"
              >
                <div className="flex items-center gap-2">
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--ok)]" aria-hidden="true" />
                  <span>{infoMsg}</span>
                </div>
                <button type="button" onClick={() => setInfoMsg(null)} className="p-0.5">
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            )}

            <div className="flex flex-col lg:flex-row lg:items-start">
              {/* Shared Subject Sidebar across Overview & Flashcards */}
              <aside
                aria-hidden={!sidebarOpen}
                className={`grid shrink-0 transition-[grid-template-rows,width,opacity,transform,margin] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] lg:block lg:overflow-hidden ${
                  sidebarOpen
                    ? 'mb-4 grid-rows-[1fr] opacity-100 translate-y-0 lg:mb-0 lg:mr-6 lg:w-[248px] lg:translate-x-0 lg:translate-y-0'
                    : 'pointer-events-none mb-0 grid-rows-[0fr] opacity-0 -translate-y-1.5 lg:mr-0 lg:w-0 lg:-translate-x-2 lg:translate-y-0'
                }`}
              >
                <div className="min-h-0 overflow-hidden">
                  <div className="sd-card w-full p-3 lg:w-[248px]">
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--mute)]">
                        Subjects
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setNewSubjectDraft('');
                          setShowNewSubjectModal(true);
                        }}
                        title="Create Subject"
                        className="sd-btn h-6 w-6 p-0 text-[var(--e3)]"
                      >
                        <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>

                    <nav className="mt-2.5 space-y-1" aria-label="Practice subjects">
                    {subjectCatalog.map((s) => {
                      const isActive = activeSubject?.id === s.id;
                      const stats = subjectStatsMap.get(s.id) || { decks: 0, cards: 0, mcqs: 0 };
                      const dropKey = `subj:${s.id}`;
                      const isDrop = dropTargetKey === dropKey;

                      if (!s.isUncategorized && renamingSubjectId === s.id) {
                        return (
                          <form
                            key={s.id}
                            onSubmit={(e) => {
                              e.preventDefault();
                              void handleRenameSubject(s, renameSubjectDraft);
                            }}
                            className="flex items-center gap-1 py-0.5"
                          >
                            <input
                              type="text"
                              autoFocus
                              value={renameSubjectDraft}
                              onChange={(e) => setRenameSubjectDraft(e.target.value)}
                              className="sd-input flex-1 py-1 text-xs"
                            />
                            <button type="submit" className="sd-btn-pri h-6 w-6 p-0">
                              <Check className="h-3 w-3" aria-hidden="true" />
                            </button>
                          </form>
                        );
                      }

                      return (
                        <div
                          key={s.id}
                          onDragEnter={(e) => {
                            if (!dragPayloadRef.current && !dragPayload) return;
                            e.preventDefault();
                            e.dataTransfer.dropEffect = 'move';
                            if (dropTargetKey !== dropKey) setDropTargetKey(dropKey);
                          }}
                          onDragOver={(e) => {
                            if (!dragPayloadRef.current && !dragPayload) return;
                            e.preventDefault();
                            e.dataTransfer.dropEffect = 'move';
                            if (dropTargetKey !== dropKey) setDropTargetKey(dropKey);
                          }}
                          onDragLeave={(e) => {
                            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                              if (dropTargetKey === dropKey) setDropTargetKey(null);
                            }
                          }}
                          onDrop={(e) => {
                            e.preventDefault();
                            const activeDrag = dragPayloadRef.current || dragPayload;
                            clearPracticeDrag();
                            if (!activeDrag) return;
                            if (activeDrag.type === 'deck') {
                              void assignEntryToFolder(activeDrag.entry, null, s);
                            } else if (activeDrag.type === 'folder') {
                              void moveFolderToSubject(
                                activeDrag.fullPath,
                                activeDrag.subjectId,
                                activeDrag.subjectName,
                                s
                              );
                            }
                          }}
                          className={`group flex items-center justify-between rounded-lg transition-colors ${
                            isDrop
                              ? 'ring-2 ring-[var(--e3)] bg-[color-mix(in_srgb,var(--e3)_12%,var(--card))]'
                              : isActive
                              ? 'bg-[var(--ink)] text-[var(--bg)]'
                              : 'hover:bg-[var(--bg)]'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => {
                              const resolvedId = s.isUncategorized
                                ? UNCATEGORIZED_SUBJECT_ID
                                : s.isRegisteredSubject
                                ? s.id
                                : ensureWorkspaceSubjectId(s.name);
                              onSelectSubjectId(resolvedId);
                            }}
                            className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 px-2.5 py-2 text-left text-xs font-semibold"
                          >
                            <span
                              className="h-2.5 w-2.5 shrink-0 rounded-full"
                              style={{ backgroundColor: s.color }}
                              aria-hidden="true"
                            />
                            <span className="truncate">{s.name}</span>
                            <span
                              className={`font-mono-num ml-auto shrink-0 text-[10px] tabular-nums ${
                                isActive ? 'opacity-75' : 'text-[var(--mute)]'
                              }`}
                            >
                              {stats.decks}
                            </span>
                          </button>
                          {!s.isUncategorized && (
                            <div className="flex shrink-0 items-center pr-1">
                              <button
                                type="button"
                                onClick={() => {
                                  setRenamingSubjectId(s.id);
                                  setRenameSubjectDraft(s.name);
                                }}
                                title={`Rename ${s.name}`}
                                aria-label={`Rename ${s.name}`}
                                className={`cursor-pointer rounded p-1 transition-opacity ${
                                  isActive
                                    ? 'text-[var(--bg)]/80 opacity-85 hover:opacity-100'
                                    : 'text-[var(--mute)] opacity-0 group-hover:opacity-100 focus:opacity-100'
                                }`}
                              >
                                <Pencil className="h-3 w-3" aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteSubject(s)}
                                title={`Delete ${s.name}`}
                                aria-label={`Delete ${s.name}`}
                                className={`cursor-pointer rounded p-1 transition-opacity ${
                                  isActive
                                    ? 'text-[var(--bg)]/80 opacity-85 hover:text-[var(--bad)] hover:opacity-100'
                                    : 'text-[var(--mute)] opacity-0 hover:text-[var(--bad)] group-hover:opacity-100 focus:opacity-100'
                                }`}
                              >
                                <Trash2 className="h-3 w-3" aria-hidden="true" />
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                    </nav>
                  </div>
                </div>
              </aside>

              {/* Right Pane: Flashcards Studio OR Unified Practice Overview */}
              {mode === 'flashcards' ? (
                <div className="min-w-0 flex-1">
                  <Suspense fallback={<PracticePlayerFallback label="Loading flashcards…" />}>
                  <MemoFlashcardsView
                    workspace={workspace}
                    selectedSubjectId={selectedSubjectId}
                    onSelectSubjectId={onSelectSubjectId}
                    onUpdateWorkspace={onUpdateWorkspace}
                    onOpenImport={onOpenImport}
                    onShareDeck={onShareDeck}
                    getExistingDeckShare={getExistingDeckShare}
                    onPublishDeckChanges={onPublishDeckChanges}
                    launchTopicFilter={launchTopicFilter}
                    onConsumeLaunchTopic={onConsumeLaunchTopic}
                    externalDeckLaunch={fcExternalLaunch}
                    onConsumeExternalDeckLaunch={handleConsumeExternalFcLaunch}
                    onMcqDeckCreated={handleMcqDeckCreatedFromFc}
                    onLaunchProgressive={(sectionNames, label) => {
                      const matching = unifiedSubjectDecks.filter((d) =>
                        sectionNames.includes(d.title)
                      );
                      const targets = matching.length > 0 ? matching : unifiedSubjectDecks;
                      setMode('library');
                      void handleStartProgressivePractice(targets, label || 'Practice', '__fc_bridge__');
                    }}
                    onLaunchLiveArena={(sectionNames, subjectName, subjectId) => {
                      const matching = unifiedSubjectDecks.filter((d) =>
                        sectionNames.includes(d.title)
                      );
                      const mcqIds = matching.map((d) => d.mcqDeck?.id).filter(Boolean) as string[];
                      handleLaunchLive(
                        mcqIds,
                        'classic',
                        subjectName || (activeSubject?.isUncategorized ? '' : activeSubject?.name),
                        sectionNames,
                        subjectId || (activeSubject?.isUncategorized ? '' : activeSubject?.id),
                        mcqIds.length > 0 && mcqIds.length === matching.length ? 'custom' : 'flashcards'
                      );
                    }}
                    embedded
                    isActiveTab={Boolean(isActiveTab && mode === 'flashcards')}
                    onNavigate={handleNavigateFromFlashcards}
                  />
                  </Suspense>
                </div>
              ) : (
              <div className="min-w-0 flex-1 space-y-5">
                {/* Subject Bar + Search + Quick Actions */}
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--line)] pb-3">
                  <div className="flex items-center gap-2.5">
                    {activeSubject && (
                      <span
                        className="h-3 w-3 shrink-0 rounded-full"
                        style={{ backgroundColor: activeSubject.color }}
                        aria-hidden="true"
                      />
                    )}
                    <h2 className="font-display text-xl font-extrabold text-[var(--ink)]">
                      {activeSubject?.name || 'Select a Subject'}
                    </h2>
                    <span className="font-mono-num text-xs text-[var(--mute)] tabular-nums">
                      {unifiedSubjectDecks.length} deck{unifiedSubjectDecks.length === 1 ? '' : 's'}
                      {loadingMcqs ? ' · loading…' : ''}
                    </span>
                    {activeSubject && !activeSubject.isUncategorized && (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteSubject(activeSubject)}
                        title={`Delete subject ${activeSubject.name}`}
                        aria-label={`Delete subject ${activeSubject.name}`}
                        className="sd-btn h-7 w-7 p-0 text-[var(--mute)] hover:border-[var(--bad)] hover:text-[var(--bad)]"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <div className="relative">
                      <Search
                        className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--mute)]"
                        aria-hidden="true"
                      />
                      <input
                        type="search"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="Filter decks…"
                        className="sd-input w-40 py-1.5 pl-8 text-xs"
                      />
                    </div>
                    {unifiedSubjectDecks.length > 1 && (
                      <div className="relative flex items-center">
                        <ArrowUpDown
                          className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-[var(--mute)]"
                          aria-hidden="true"
                        />
                        <select
                          aria-label="Sort decks"
                          value={deckSortMode}
                          onChange={(e) =>
                            setDeckSortMode(
                              e.target.value as 'default' | 'alpha' | 'due' | 'weakest' | 'size'
                            )
                          }
                          className="sd-input w-auto py-1.5 pl-7 pr-2 text-xs font-medium"
                        >
                          <option value="default">Sort: A–Z</option>
                          <option value="due">Most due</option>
                          <option value="weakest">Lowest mastery</option>
                          <option value="size">Most items</option>
                        </select>
                      </div>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setInlineNewFolderOpen((v) => !v);
                        setInlineNewFolderName('');
                      }}
                      className="sd-btn px-2.5 py-1.5 text-xs whitespace-nowrap"
                    >
                      <FolderPlus className="h-3.5 w-3.5 text-[var(--e3)]" aria-hidden="true" />
                      <span>+ Folder</span>
                    </button>
                    {subjectFolderBundles.folders.length > 0 && (
                      <>
                        <button
                          type="button"
                          onClick={() => setCollapsedFolders(new Set())}
                          title="Expand all folders"
                          className="sd-btn px-2.5 py-1.5 text-xs whitespace-nowrap"
                        >
                          <ChevronsUpDown className="h-3.5 w-3.5 text-[var(--mute)]" aria-hidden="true" />
                          <span>Expand</span>
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setCollapsedFolders(
                              new Set([
                                ...subjectFolderBundles.folders.map((f) => f.id),
                                ...folderTreeNodes.map((n) => `tree:${n.nodeKey}`),
                              ])
                            )
                          }
                          title="Collapse all folders"
                          className="sd-btn px-2.5 py-1.5 text-xs whitespace-nowrap"
                        >
                          <ChevronsDownUp className="h-3.5 w-3.5 text-[var(--mute)]" aria-hidden="true" />
                          <span>Collapse</span>
                        </button>
                      </>
                    )}
                    {unifiedSubjectDecks.length > 0 && (
                      <>
                        <button
                          type="button"
                          onClick={() =>
                            void openExportModal(
                              unifiedSubjectDecks,
                              activeSubject?.name || 'Subject Decks'
                            )
                          }
                          title="Export all decks in this subject"
                          className="sd-btn px-2.5 py-1.5 text-xs whitespace-nowrap"
                        >
                          <Download className="h-3.5 w-3.5 text-[var(--e3)]" aria-hidden="true" />
                          <span>Export</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            if (selectedDeckKeys.size === unifiedSubjectDecks.length) {
                              setSelectedDeckKeys(new Set());
                            } else {
                              setSelectedDeckKeys(new Set(unifiedSubjectDecks.map((d) => d.key)));
                            }
                          }}
                          className="sd-btn px-2.5 py-1.5 text-xs whitespace-nowrap"
                        >
                          <span>
                            {selectedDeckKeys.size === unifiedSubjectDecks.length
                              ? 'Clear'
                              : 'Select all'}
                          </span>
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {/* Activity Launchers & Summary OR Contextual Batch Action Bar */}
                {selectedDeckEntries.length > 0 ? (
                  <div className="space-y-2.5 rounded-xl border border-[var(--e3)]/45 bg-[color-mix(in_srgb,var(--e3)_7%,var(--card))] px-4 py-3">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="font-mono-num text-xs font-semibold text-[var(--ink)] tabular-nums">
                        {selectedDeckEntries.length} deck{selectedDeckEntries.length === 1 ? '' : 's'} selected
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={loadingProgressiveKey === '__batch__' || batchBusy}
                          onClick={() =>
                            void handleStartProgressivePractice(
                              selectedDeckEntries,
                              selectedDeckEntries.length === 1
                                ? selectedDeckEntries[0].title
                                : `${activeSubject?.name || 'Study'} (${selectedDeckEntries.length} decks)`,
                              '__batch__'
                            )
                          }
                          className="sd-btn-pri px-3 py-1.5 text-xs whitespace-nowrap"
                        >
                          <Brain className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Practice</span>
                        </button>
                        {selectedDeckEntries.some((d) => d.flashcards.length > 0) && (
                          <button
                            type="button"
                            disabled={batchBusy}
                            onClick={() => handleStudyFlashcardsEntries(selectedDeckEntries)}
                            className="sd-btn px-3 py-1.5 text-xs whitespace-nowrap"
                          >
                            <Layers className="h-3.5 w-3.5 text-[var(--mute)]" aria-hidden="true" />
                            <span>Flashcards</span>
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={batchBusy}
                          onClick={() => handleLaunchLiveForEntries(selectedDeckEntries, 'classic')}
                          className="sd-btn px-3 py-1.5 text-xs font-semibold text-[var(--e3)] whitespace-nowrap"
                        >
                          <Gamepad2 className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Live</span>
                        </button>
                        <button
                          type="button"
                          disabled={batchBusy}
                          onClick={() => {
                            setConfirmBatchDelete(false);
                            setBatchMoveOpen((v) => !v);
                          }}
                          className={`sd-btn px-3 py-1.5 text-xs whitespace-nowrap ${
                            batchMoveOpen ? 'border-[var(--e3)] text-[var(--e3)]' : ''
                          }`}
                        >
                          <MoveRight className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Move</span>
                        </button>
                        {selectedDeckEntries.some(
                          (e) => e.mcqDeck && e.flashcards.length < e.mcqDeck.cardCount
                        ) && (
                          <button
                            type="button"
                            disabled={batchBusy}
                            onClick={() => void handleBatchMakeFlashcards(selectedDeckEntries)}
                            className="sd-btn px-3 py-1.5 text-xs font-semibold text-[var(--ok)] whitespace-nowrap"
                          >
                            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Sync Cards</span>
                          </button>
                        )}
                        {selectedDeckEntries.length >= 2 && (
                          <button
                            type="button"
                            disabled={batchBusy}
                            onClick={() => {
                              const snapshot = [...selectedDeckEntries];
                              setMergeSourceEntries(snapshot);
                              setMergeSubjectSnapshot(activeSubject || null);
                              setMergeTitleDraft(
                                snapshot.length === 2
                                  ? `${snapshot[0].title} + ${snapshot[1].title}`
                                  : `${snapshot[0].title} + ${snapshot.length - 1} more`
                              );
                              setShowMergeModal(true);
                            }}
                            className="sd-btn px-3 py-1.5 text-xs whitespace-nowrap"
                          >
                            <GitMerge className="h-3.5 w-3.5 text-[var(--e2)]" aria-hidden="true" />
                            <span>Merge ({selectedDeckEntries.length})</span>
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={batchBusy}
                          onClick={() => void handleResetEntriesProgress(selectedDeckEntries)}
                          title="Reset mastery & due progress for selected decks"
                          className="sd-btn px-3 py-1.5 text-xs whitespace-nowrap"
                        >
                          <RotateCcw className="h-3.5 w-3.5 text-[var(--mute)]" aria-hidden="true" />
                          <span>Reset</span>
                        </button>
                        <button
                          type="button"
                          disabled={batchBusy}
                          onClick={() =>
                            void openExportModal(
                              selectedDeckEntries,
                              selectedDeckEntries.length === 1
                                ? selectedDeckEntries[0].title
                                : `${activeSubject?.name || 'Study'} (${selectedDeckEntries.length} decks)`
                            )
                          }
                          className="sd-btn px-3 py-1.5 text-xs whitespace-nowrap"
                        >
                          <Download className="h-3.5 w-3.5 text-[var(--e3)]" aria-hidden="true" />
                          <span>Export</span>
                        </button>
                        <button
                          type="button"
                          disabled={batchBusy}
                          onClick={() => {
                            setBatchMoveOpen(false);
                            setConfirmBatchDelete((v) => !v);
                          }}
                          className="sd-btn border-[var(--bad)]/45 px-3 py-1.5 text-xs font-semibold text-[var(--bad)] hover:border-[var(--bad)] whitespace-nowrap"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Delete ({selectedDeckEntries.length})</span>
                        </button>
                        <button
                          type="button"
                          disabled={batchBusy}
                          onClick={() => setSelectedDeckKeys(new Set())}
                          className="sd-btn px-2.5 py-1.5 text-xs"
                        >
                          Clear
                        </button>
                      </div>
                    </div>

                    {batchMoveOpen && (
                      <div className="flex flex-wrap items-center gap-2 border-t border-[var(--line)] pt-2.5 text-xs">
                        <span className="font-semibold text-[var(--mute)]">Move selected to:</span>
                        <button
                          type="button"
                          disabled={batchBusy}
                          onClick={() => void handleBatchMoveEntries(selectedDeckEntries, null)}
                          className="sd-btn px-2.5 py-1 text-[11px]"
                        >
                          Unfoldered
                        </button>
                        {subjectFolderBundles.folders.map((f) => (
                          <button
                            key={f.id}
                            type="button"
                            disabled={batchBusy}
                            onClick={() => void handleBatchMoveEntries(selectedDeckEntries, f.id)}
                            className="sd-btn px-2.5 py-1 text-[11px]"
                          >
                            {f.name}
                          </button>
                        ))}
                        {subjectCatalog.length > 1 && (
                          <select
                            aria-label="Move selected decks to subject"
                            defaultValue=""
                            disabled={batchBusy}
                            onChange={(e) => {
                              const dest = subjectCatalog.find((s) => s.id === e.target.value);
                              if (dest && dest.id !== activeSubject?.id) {
                                void handleBatchMoveEntries(selectedDeckEntries, null, dest);
                              }
                            }}
                            className="sd-input ml-auto w-auto py-1 text-[11px]"
                          >
                            <option value="" disabled>
                              Move to another subject…
                            </option>
                            {subjectCatalog
                              .filter((s) => s.id !== activeSubject?.id)
                              .map((s) => (
                                <option key={s.id} value={s.id}>
                                  {s.name}
                                </option>
                              ))}
                          </select>
                        )}
                      </div>
                    )}

                    {confirmBatchDelete && (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--bad)]/45 bg-[color-mix(in_srgb,var(--bad)_10%,var(--card))] px-3 py-2 text-xs">
                        <span className="font-semibold text-[var(--bad)]">
                          Permanently delete {selectedDeckEntries.length} selected deck
                          {selectedDeckEntries.length === 1 ? '' : 's'} and all their cards &amp; quizzes?
                        </span>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={batchBusy}
                            onClick={() => setConfirmBatchDelete(false)}
                            className="sd-btn px-3 py-1 text-xs"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={batchBusy}
                            onClick={() => void handleMassDeleteEntries(selectedDeckEntries)}
                            className="sd-btn border-[var(--bad)] bg-[var(--bad)] px-3.5 py-1 text-xs font-bold text-white hover:opacity-90 disabled:opacity-50 whitespace-nowrap"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>
                              {batchBusy
                                ? 'Deleting…'
                                : `Confirm Delete (${selectedDeckEntries.length})`}
                            </span>
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                ) : unifiedSubjectDecks.length > 0 && activeSubjectSummary.totalItems > 0 ? (
                  <div className="space-y-3">
                    {/* Practice Mode Launchers + Subject Mastery Summary */}
                    <div className="sd-card space-y-3 p-4">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="space-y-0.5">
                          <div className="font-mono-num flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-[var(--mute)] tabular-nums">
                            <span className="font-semibold text-[var(--ink)]">
                              {activeSubjectSummary.pct}% mastered
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>{activeSubjectSummary.totalDue} due</span>
                            <span aria-hidden="true">·</span>
                            <span>{activeSubjectSummary.totalItems} items</span>
                          </div>
                          <p className="text-[11px] text-[var(--mute)]">
                            Launch a focused session in {activeSubject?.name || 'this subject'} or pick specific decks below.
                          </p>
                        </div>
                        <button
                          type="button"
                          disabled={loadingProgressiveKey === '__subject__'}
                          onClick={() =>
                            void handleStartProgressivePractice(
                              activeSubjectSummary.dueOrWeakEntries,
                              `${activeSubject?.name || 'Subject'} Review`,
                              '__subject__'
                            )
                          }
                          className="sd-btn-pri px-3.5 py-1.5 text-xs whitespace-nowrap"
                        >
                          <Play className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>
                            {activeSubjectSummary.totalDue > 0
                              ? `Practice Due (${activeSubjectSummary.totalDue})`
                              : 'Start Practice'}
                          </span>
                        </button>
                      </div>

                      <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-5">
                        <button
                          type="button"
                          disabled={loadingProgressiveKey === '__mode_mixed__'}
                          onClick={() =>
                            void handleStartProgressivePractice(
                              activeSubjectSummary.dueOrWeakEntries,
                              `${activeSubject?.name || 'Subject'} · Mixed Practice`,
                              '__mode_mixed__',
                              'varied'
                            )
                          }
                          className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-[var(--line)] bg-[var(--bg)]/60 px-3 py-2 text-left transition-colors hover:border-[var(--e3)] hover:bg-[var(--card)]"
                        >
                          <Brain className="h-4 w-4 shrink-0 text-[var(--e3)]" aria-hidden="true" />
                          <div className="min-w-0">
                            <div className="truncate text-xs font-bold text-[var(--ink)]">
                              Mixed Practice
                            </div>
                            <div className="truncate text-[10px] text-[var(--mute)]">
                              Adaptive varied recall
                            </div>
                          </div>
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            setProgressiveSession(null);
                            setMode('flashcards');
                          }}
                          className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-[var(--line)] bg-[var(--bg)]/60 px-3 py-2 text-left transition-colors hover:border-[var(--e3)] hover:bg-[var(--card)]"
                        >
                          <Layers className="h-4 w-4 shrink-0 text-[var(--e2)]" aria-hidden="true" />
                          <div className="min-w-0">
                            <div className="truncate text-xs font-bold text-[var(--ink)]">
                              Flashcards
                            </div>
                            <div className="truncate text-[10px] text-[var(--mute)]">
                              Spaced repetition flip
                            </div>
                          </div>
                        </button>

                        <button
                          type="button"
                          disabled={loadingProgressiveKey === '__mode_mcq__'}
                          onClick={() =>
                            void handleStartProgressivePractice(
                              activeSubjectSummary.dueOrWeakEntries,
                              `${activeSubject?.name || 'Subject'} · MCQ Quiz`,
                              '__mode_mcq__',
                              'mcq-only'
                            )
                          }
                          className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-[var(--line)] bg-[var(--bg)]/60 px-3 py-2 text-left transition-colors hover:border-[var(--e3)] hover:bg-[var(--card)]"
                        >
                          <ListChecks className="h-4 w-4 shrink-0 text-[var(--ok)]" aria-hidden="true" />
                          <div className="min-w-0">
                            <div className="truncate text-xs font-bold text-[var(--ink)]">
                              MCQ Quiz
                            </div>
                            <div className="truncate text-[10px] text-[var(--mute)]">
                              Multiple choice drill
                            </div>
                          </div>
                        </button>

                        <button
                          type="button"
                          disabled={loadingProgressiveKey === '__mode_recall__'}
                          onClick={() =>
                            void handleStartProgressivePractice(
                              activeSubjectSummary.dueOrWeakEntries,
                              `${activeSubject?.name || 'Subject'} · Recall & Cloze`,
                              '__mode_recall__',
                              'deep'
                            )
                          }
                          className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-[var(--line)] bg-[var(--bg)]/60 px-3 py-2 text-left transition-colors hover:border-[var(--e3)] hover:bg-[var(--card)]"
                        >
                          <Edit3 className="h-4 w-4 shrink-0 text-[var(--e3)]" aria-hidden="true" />
                          <div className="min-w-0">
                            <div className="truncate text-xs font-bold text-[var(--ink)]">
                              Recall &amp; Cloze
                            </div>
                            <div className="truncate text-[10px] text-[var(--mute)]">
                              Fill-in-blank &amp; typing
                            </div>
                          </div>
                        </button>

                        <button
                          type="button"
                          onClick={() => handleLaunchLiveForEntries(unifiedSubjectDecks, 'classic')}
                          className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-[var(--line)] bg-[var(--bg)]/60 px-3 py-2 text-left transition-colors hover:border-[var(--e3)] hover:bg-[var(--card)]"
                        >
                          <Gamepad2 className="h-4 w-4 shrink-0 text-[var(--e3)]" aria-hidden="true" />
                          <div className="min-w-0">
                            <div className="truncate text-xs font-bold text-[var(--ink)]">
                              Live Arena
                            </div>
                            <div className="truncate text-[10px] text-[var(--mute)]">
                              Classic &amp; Monster Brawl
                            </div>
                          </div>
                        </button>
                      </div>
                    </div>

                    {/* Activity Filter Pills */}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="sd-seg" role="group" aria-label="Filter decks by activity type">
                        {(
                          [
                            { id: 'all', label: `All (${unifiedSubjectDecks.length})` },
                            {
                              id: 'flashcards',
                              label: `Flashcards (${unifiedSubjectDecks.filter((d) => d.flashcards.length > 0).length})`,
                            },
                            {
                              id: 'mcq',
                              label: `MCQs (${unifiedSubjectDecks.filter((d) => Boolean(d.mcqDeck)).length})`,
                            },
                            {
                              id: 'due',
                              label: `Due (${unifiedSubjectDecks.filter((d) => d.dueCount > 0).length})`,
                            },
                          ] as const
                        ).map((pill) => (
                          <button
                            key={pill.id}
                            type="button"
                            aria-pressed={activityFilter === pill.id}
                            onClick={() => setActivityFilter(pill.id)}
                            className="sd-seg-btn px-3 py-1 text-[11px] whitespace-nowrap"
                          >
                            {pill.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                ) : null}

                {/* Inline Quick-Create Folder Bar (zero modal, drag decks straight in) */}
                {inlineNewFolderOpen && (
                  <form
                    onSubmit={handleQuickCreateFolder}
                    className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--e3)]/45 bg-[var(--card)] p-3"
                  >
                    <FolderPlus className="h-4 w-4 shrink-0 text-[var(--e3)]" aria-hidden="true" />
                    <input
                      type="text"
                      autoFocus
                      value={inlineNewFolderName}
                      onChange={(e) => setInlineNewFolderName(e.target.value)}
                      placeholder="Folder name (or Folder / Subfolder)…"
                      className="sd-input min-w-[180px] flex-1 py-1.5 text-xs"
                    />
                    <button
                      type="submit"
                      disabled={!inlineNewFolderName.trim()}
                      className="sd-btn-pri px-3.5 py-1.5 text-xs whitespace-nowrap disabled:opacity-45"
                    >
                      Create Folder
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setInlineNewFolderOpen(false);
                        setInlineNewFolderName('');
                      }}
                      className="sd-btn px-2.5 py-1.5 text-xs"
                    >
                      Cancel
                    </button>
                  </form>
                )}

                {/* Empty state if subject has no decks */}
                {unifiedSubjectDecks.length === 0 && subjectFolderBundles.folders.length === 0 ? (
                  <div className="sd-card p-8 text-center">
                    <BookOpen className="mx-auto h-9 w-9 text-[var(--e3)]" aria-hidden="true" />
                    <h3 className="font-display mt-3 text-lg font-bold text-[var(--ink)]">
                      No decks in {activeSubject?.name || 'this subject'} yet
                    </h3>
                    <p className="mx-auto mt-1.5 max-w-md text-xs leading-relaxed text-[var(--mute)]">
                      Create or paste a Multiple Choice Quiz and StudyWeb will automatically generate matching Flashcards — or add Flashcards directly.
                    </p>
                    <div className="mt-5 flex flex-wrap justify-center gap-2.5">
                      <button
                        type="button"
                        onClick={() => openMcqCreatorModal('builder')}
                        className="sd-btn-pri px-4 py-2 text-xs whitespace-nowrap"
                      >
                        <ListChecks className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>New MCQ Quiz</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => openMcqCreatorModal('flashcards')}
                        className="sd-btn px-4 py-2 text-xs whitespace-nowrap"
                      >
                        <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>New Flashcards</span>
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-4">
                    {/* Structured Nested Folders with Universal Drag & Drop */}
                    {(() => {
                      const renderFolderNode = (
                        node: PracticeFolderTreeNode,
                        depth = 0
                      ): ReactNode => {
                        const folder = node.bundle;
                        const collapseKey = folder?.id || `tree:${node.nodeKey}`;
                        const isCollapsed = collapsedFolders.has(collapseKey);
                        const folderDropKey = `folder:${node.nodeKey}`;
                        const canAcceptDeck = dragPayload?.type === 'deck';
                        const canAcceptFolder =
                          dragPayload?.type === 'folder' &&
                          !isSameOrDescendantPath(node.fullPath, dragPayload.fullPath);
                        const isFolderDrop =
                          dropTargetKey === folderDropKey && (canAcceptDeck || canAcceptFolder);
                        const isThisFolderDragging =
                          dragPayload?.type === 'folder' &&
                          normalizeFolderPath(dragPayload.fullPath).toLowerCase() ===
                            normalizeFolderPath(node.fullPath).toLowerCase();
                        const isRenamingThis = renamingFolderKey === node.nodeKey;

                        return (
                          <div
                            key={node.nodeKey}
                            draggable={!isRenamingThis}
                            onDragStart={(e) => {
                              if (!activeSubject || isRenamingThis) return;
                              e.stopPropagation();
                              startPracticeDrag(
                                e,
                                {
                                  type: 'folder',
                                  folderId: folder?.id,
                                  source: folder?.source,
                                  fullPath: node.fullPath,
                                  subjectId: activeSubject.id,
                                  subjectName: activeSubject.isUncategorized ? '' : activeSubject.name,
                                },
                                node.fullPath
                              );
                            }}
                            onDragEnd={() => {
                              clearPracticeDrag();
                            }}
                            onDragEnter={(e) => {
                              const current = dragPayloadRef.current || dragPayload;
                              if (!current) return;
                              const ok =
                                current.type === 'deck' ||
                                (current.type === 'folder' &&
                                  !isSameOrDescendantPath(node.fullPath, current.fullPath));
                              if (!ok) return;
                              e.preventDefault();
                              e.stopPropagation();
                              e.dataTransfer.dropEffect = 'move';
                              if (dropTargetKey !== folderDropKey) setDropTargetKey(folderDropKey);
                            }}
                            onDragOver={(e) => {
                              const current = dragPayloadRef.current || dragPayload;
                              if (!current) return;
                              const ok =
                                current.type === 'deck' ||
                                (current.type === 'folder' &&
                                  !isSameOrDescendantPath(node.fullPath, current.fullPath));
                              if (!ok) return;
                              e.preventDefault();
                              e.stopPropagation();
                              e.dataTransfer.dropEffect = 'move';
                              if (dropTargetKey !== folderDropKey) setDropTargetKey(folderDropKey);
                            }}
                            onDragLeave={(e) => {
                              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                                if (dropTargetKey === folderDropKey) setDropTargetKey(null);
                              }
                            }}
                            onDrop={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              const current = dragPayloadRef.current || dragPayload;
                              clearPracticeDrag();
                              if (!current) return;
                              if (current.type === 'deck') {
                                void assignEntryToFolder(
                                  current.entry,
                                  folder?.id || null,
                                  undefined,
                                  folder ? undefined : node.fullPath
                                );
                                if (isCollapsed) toggleFolder(collapseKey);
                              } else if (
                                current.type === 'folder' &&
                                !isSameOrDescendantPath(node.fullPath, current.fullPath)
                              ) {
                                handleNestFolder(current.fullPath, node.fullPath);
                                if (isCollapsed) toggleFolder(collapseKey);
                              }
                            }}
                            className={`rounded-2xl border p-4 transition-colors ${
                              isThisFolderDragging ? 'opacity-45' : ''
                            } ${
                              isFolderDrop
                                ? 'border-[var(--e3)] bg-[color-mix(in_srgb,var(--e3)_9%,var(--card))] ring-2 ring-[var(--e3)]'
                                : depth > 0
                                ? 'border-[var(--line)] bg-[var(--card)]/75'
                                : 'border-[var(--line)] bg-[var(--bg)]/60'
                            }`}
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              {isRenamingThis ? (
                                <form
                                  onSubmit={(e) => {
                                    e.preventDefault();
                                    handleInlineRenameFolder(node.fullPath, renameFolderDraft);
                                  }}
                                  className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5"
                                >
                                  <Folder className="h-4 w-4 shrink-0 text-[var(--e3)]" aria-hidden="true" />
                                  <input
                                    type="text"
                                    autoFocus
                                    value={renameFolderDraft}
                                    onChange={(e) => setRenameFolderDraft(e.target.value)}
                                    placeholder="Folder path…"
                                    className="sd-input min-w-[160px] flex-1 py-1 text-xs font-bold"
                                  />
                                  <button type="submit" className="sd-btn-pri px-2.5 py-1 text-[11px]">
                                    Save
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setRenamingFolderKey(null)}
                                    className="sd-btn px-2 py-1 text-[11px]"
                                  >
                                    Cancel
                                  </button>
                                </form>
                              ) : (
                                <div className="flex min-w-0 items-center gap-1.5">
                                  <GripVertical
                                    className="h-4 w-4 shrink-0 cursor-grab text-[var(--mute)]/50 hover:text-[var(--ink)] active:cursor-grabbing"
                                    aria-hidden="true"
                                  />
                                  <div
                                    role="button"
                                    tabIndex={0}
                                    onClick={() => toggleFolder(collapseKey)}
                                    onKeyDown={(e) => {
                                      if (e.key === 'Enter' || e.key === ' ') {
                                        e.preventDefault();
                                        toggleFolder(collapseKey);
                                      }
                                    }}
                                    className="flex min-w-0 cursor-pointer select-none items-center gap-2 text-left"
                                  >
                                    {isCollapsed ? (
                                      <ChevronRight className="h-4 w-4 shrink-0 text-[var(--mute)]" aria-hidden="true" />
                                    ) : (
                                      <ChevronDown className="h-4 w-4 shrink-0 text-[var(--mute)]" aria-hidden="true" />
                                    )}
                                    <Folder className="h-4 w-4 shrink-0 text-[var(--e3)]" aria-hidden="true" />
                                    <span className="truncate font-display text-sm font-bold text-[var(--ink)]">
                                      {node.segment}
                                    </span>
                                    <span className="font-mono-num shrink-0 text-xs text-[var(--mute)] tabular-nums">
                                      {node.allDecks.length} deck{node.allDecks.length === 1 ? '' : 's'}
                                      {node.children.length > 0
                                        ? ` · ${node.children.length} subfolder${node.children.length === 1 ? '' : 's'}`
                                        : ''}
                                      {node.totalCards > 0 ? ` · ${node.totalCards} cards` : ''}
                                    </span>
                                    {isFolderDrop && (
                                      <span className="shrink-0 text-xs font-bold text-[var(--e3)]">
                                        {dragPayload?.type === 'folder'
                                          ? `· Nest inside ${node.segment}`
                                          : '· Drop deck here'}
                                      </span>
                                    )}
                                  </div>
                                </div>
                              )}

                              {!isRenamingThis && (() => {
                                const allNodeSelected =
                                  node.allDecks.length > 0 &&
                                  node.allDecks.every((d) => selectedDeckKeys.has(d.key));
                                return (
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    {node.allDecks.length > 0 && (
                                      <>
                                        <button
                                          type="button"
                                          disabled={loadingProgressiveKey === collapseKey}
                                          onClick={() =>
                                            void handleStartProgressivePractice(
                                              node.allDecks,
                                              node.fullPath,
                                              collapseKey
                                            )
                                          }
                                          className="sd-btn-pri px-2.5 py-1 text-[11px] whitespace-nowrap"
                                        >
                                          <Brain className="h-3 w-3" aria-hidden="true" />
                                          <span>
                                            {loadingProgressiveKey === collapseKey
                                              ? 'Loading…'
                                              : 'Practice Folder'}
                                          </span>
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => {
                                            setSelectedDeckKeys((prev) => {
                                              const next = new Set(prev);
                                              if (allNodeSelected) {
                                                node.allDecks.forEach((d) => next.delete(d.key));
                                              } else {
                                                node.allDecks.forEach((d) => next.add(d.key));
                                              }
                                              return next;
                                            });
                                          }}
                                          title={
                                            allNodeSelected
                                              ? 'Deselect decks in this folder'
                                              : 'Select all decks in this folder for batch actions'
                                          }
                                          className={`sd-btn px-2 py-1 text-[11px] whitespace-nowrap ${
                                            allNodeSelected
                                              ? 'border-[var(--e3)] text-[var(--e3)]'
                                              : ''
                                          }`}
                                        >
                                          <CheckSquare className="h-3 w-3" aria-hidden="true" />
                                          <span>{allNodeSelected ? 'Selected' : 'Select'}</span>
                                        </button>
                                      </>
                                    )}
                                    {node.allMcqIds.length > 0 && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          handleLaunchLive(
                                            node.allMcqIds,
                                            'classic',
                                            activeSubject?.name
                                          )
                                        }
                                        className="sd-btn px-2.5 py-1 text-[11px] font-semibold text-[var(--e3)]"
                                      >
                                        <Gamepad2 className="h-3 w-3" aria-hidden="true" />
                                        <span>Live</span>
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setAddingSubfolderForKey((cur) =>
                                          cur === node.nodeKey ? null : node.nodeKey
                                        );
                                        setSubfolderDraft('');
                                        if (isCollapsed) toggleFolder(collapseKey);
                                      }}
                                      title="Add subfolder inside this folder"
                                      aria-label={`Add subfolder inside ${node.segment}`}
                                      className="sd-btn h-7 w-7 p-0 text-[var(--mute)] hover:text-[var(--e3)]"
                                    >
                                      <FolderPlus className="h-3.5 w-3.5" aria-hidden="true" />
                                    </button>
                                    {node.allDecks.length > 0 && (
                                      <button
                                        type="button"
                                        onClick={() => void openExportModal(node.allDecks, node.fullPath)}
                                        title="Export Folder Decks"
                                        className="sd-btn h-7 w-7 p-0 text-[var(--mute)] hover:text-[var(--e3)]"
                                      >
                                        <Download className="h-3.5 w-3.5" aria-hidden="true" />
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setRenamingFolderKey(node.nodeKey);
                                        setRenameFolderDraft(node.fullPath);
                                      }}
                                      title="Rename Folder"
                                      aria-label={`Rename folder ${node.segment}`}
                                      className="sd-btn h-7 w-7 p-0 text-[var(--mute)] hover:text-[var(--ink)]"
                                    >
                                      <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setConfirmDeleteFolderKey((cur) =>
                                          cur === node.nodeKey ? null : node.nodeKey
                                        )
                                      }
                                      title="Delete Folder"
                                      aria-label={`Delete folder ${node.segment}`}
                                      className="sd-btn h-7 w-7 p-0 text-[var(--mute)] hover:border-[var(--bad)] hover:text-[var(--bad)]"
                                    >
                                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                                    </button>
                                  </div>
                                );
                              })()}
                            </div>

                            {addingSubfolderForKey === node.nodeKey && (
                              <form
                                onSubmit={(e) => {
                                  e.preventDefault();
                                  handleCreateSubfolder(node.fullPath, subfolderDraft);
                                }}
                                className="mt-2.5 flex flex-wrap items-center gap-2 rounded-xl border border-[var(--e3)]/40 bg-[var(--card)] p-2.5 text-xs"
                              >
                                <FolderPlus className="h-3.5 w-3.5 shrink-0 text-[var(--e3)]" aria-hidden="true" />
                                <input
                                  type="text"
                                  autoFocus
                                  value={subfolderDraft}
                                  onChange={(e) => setSubfolderDraft(e.target.value)}
                                  placeholder={`New subfolder inside ${node.segment}…`}
                                  className="sd-input min-w-[160px] flex-1 py-1 text-xs"
                                />
                                <button
                                  type="submit"
                                  disabled={!subfolderDraft.trim()}
                                  className="sd-btn-pri px-3 py-1 text-[11px] disabled:opacity-45"
                                >
                                  Create
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setAddingSubfolderForKey(null);
                                    setSubfolderDraft('');
                                  }}
                                  className="sd-btn px-2.5 py-1 text-[11px]"
                                >
                                  Cancel
                                </button>
                              </form>
                            )}

                            {confirmDeleteFolderKey === node.nodeKey && (
                              <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--bad)]/40 bg-[color-mix(in_srgb,var(--bad)_8%,var(--card))] px-3 py-2 text-xs">
                                <span className="font-semibold text-[var(--ink)]">
                                  Remove &ldquo;{node.segment}&rdquo;?
                                </span>
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <button
                                    type="button"
                                    disabled={batchBusy}
                                    onClick={() => void handleDeleteFolder(node, false)}
                                    className="sd-btn px-2.5 py-1 text-[11px] whitespace-nowrap"
                                  >
                                    Folder only (keep decks)
                                  </button>
                                  {node.allDecks.length > 0 && (
                                    <button
                                      type="button"
                                      disabled={batchBusy}
                                      onClick={() => void handleDeleteFolder(node, true)}
                                      className="sd-btn border-[var(--bad)] bg-[var(--bad)] px-2.5 py-1 text-[11px] font-bold text-white hover:opacity-90 disabled:opacity-50 whitespace-nowrap"
                                    >
                                      Delete folder &amp; {node.allDecks.length} deck
                                      {node.allDecks.length === 1 ? '' : 's'}
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteFolderKey(null)}
                                    className="sd-btn px-2 py-1 text-[11px]"
                                  >
                                    Cancel
                                  </button>
                                </div>
                              </div>
                            )}

                            {!isCollapsed && (
                              <div className="mt-3 space-y-3">
                                {node.children.length > 0 && (
                                  <div className="space-y-3 pl-4">
                                    {node.children.map((child) => renderFolderNode(child, depth + 1))}
                                  </div>
                                )}
                                {folder && folder.decks.length > 0 && (
                                  <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                                    {folder.decks.map((d) => renderDeckCard(d, folder.id))}
                                  </div>
                                )}
                                {(!folder || folder.decks.length === 0) && node.children.length === 0 && (
                                  <div className="rounded-xl border border-dashed border-[var(--line)] px-4 py-5 text-center text-xs text-[var(--mute)]">
                                    Drag any deck or folder here to add it to &ldquo;{node.segment}&rdquo;.
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      };

                      return folderTreeNodes.map((rootNode) => renderFolderNode(rootNode, 0));
                    })()}

                    {/* Unfoldered Decks & Top-Level Folder Drop Zone */}
                    {(() => {
                      const draggingNestedFolder =
                        dragPayload?.type === 'folder' && dragPayload.fullPath.includes(' / ');
                      return (
                        <div
                          onDragEnter={(e) => {
                            const current = dragPayloadRef.current || dragPayload;
                            const ok =
                              current?.type === 'deck' ||
                              (current?.type === 'folder' && current.fullPath.includes(' / '));
                            if (!ok) return;
                            e.preventDefault();
                            e.dataTransfer.dropEffect = 'move';
                            if (dropTargetKey !== 'unfoldered') setDropTargetKey('unfoldered');
                          }}
                          onDragOver={(e) => {
                            const current = dragPayloadRef.current || dragPayload;
                            const ok =
                              current?.type === 'deck' ||
                              (current?.type === 'folder' && current.fullPath.includes(' / '));
                            if (!ok) return;
                            e.preventDefault();
                            e.dataTransfer.dropEffect = 'move';
                            if (dropTargetKey !== 'unfoldered') setDropTargetKey('unfoldered');
                          }}
                          onDragLeave={(e) => {
                            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                              if (dropTargetKey === 'unfoldered') setDropTargetKey(null);
                            }
                          }}
                          onDrop={(e) => {
                            e.preventDefault();
                            const current = dragPayloadRef.current || dragPayload;
                            clearPracticeDrag();
                            if (!current) return;
                            if (current.type === 'deck') {
                              void assignEntryToFolder(current.entry, null);
                            } else if (current.type === 'folder' && current.fullPath.includes(' / ')) {
                              handleNestFolder(current.fullPath, null);
                            }
                          }}
                          className={`space-y-3 rounded-2xl transition-colors ${
                            dropTargetKey === 'unfoldered'
                              ? 'bg-[color-mix(in_srgb,var(--e3)_6%,var(--bg))] p-3 ring-2 ring-[var(--e3)]'
                              : draggingNestedFolder
                              ? 'border border-dashed border-[var(--line)] p-3'
                              : ''
                          }`}
                        >
                          {(subjectFolderBundles.folders.length > 0 || draggingNestedFolder) && (
                            <div className="flex items-center justify-between text-xs font-bold uppercase tracking-wider text-[var(--mute)]">
                              <span>Unfoldered Decks ({subjectFolderBundles.unfoldered.length})</span>
                              {dragPayload?.type === 'deck' && (
                                <span className="text-[11px] font-medium normal-case text-[var(--e3)]">
                                  Drop here to remove from folder
                                </span>
                              )}
                              {draggingNestedFolder && (
                                <span className="text-[11px] font-medium normal-case text-[var(--e3)]">
                                  Drop here to move folder to top level
                                </span>
                              )}
                            </div>
                          )}
                          {subjectFolderBundles.unfoldered.length > 0 && (
                            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                              {subjectFolderBundles.unfoldered.map((d) => renderDeckCard(d, null))}
                            </div>
                          )}
                        </div>
                      );
                    })()}
                    {/* Empty state when activity filter or search yields no matches */}
                    {filteredSubjectDecks.length === 0 && (searchQuery.trim() || activityFilter !== 'all') && (
                      <div className="sd-card flex flex-wrap items-center justify-between gap-3 p-5 text-xs">
                        <span className="text-[var(--mute)]">
                          No decks match your current filter in {activeSubject?.name || 'this subject'}.
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setSearchQuery('');
                            setActivityFilter('all');
                          }}
                          className="sd-btn px-3 py-1 text-xs"
                        >
                          Show all decks
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Mode 3: Live Arena (Synced with Decks & Flashcards) */}
      {liveMounted && (
        <div className={mode === 'live' ? 'min-h-0 flex-1 overflow-hidden' : 'hidden'}>
          <Suspense fallback={<PracticePlayerFallback label="Loading live arena…" />}>
          <LazyLiveQuizView
            isActiveTab={Boolean(isActiveTab && mode === 'live')}
            embedded
            externalRefreshNonce={mcqRefreshNonce}
            resetSubTabNonce={liveResetNonce}
            deckSnapshot={deckSnapshot}
            defaultNickname={defaultNickname}
            workspace={workspace}
            onUpdateWorkspace={onUpdateWorkspace}
            activeSubjectId={activeSubject?.id}
            activeSubjectName={activeSubject?.name}
            onSelectSubjectId={onSelectSubjectId}
            onOpenDecks={handleOpenDecksFromLive}
            onRequestDecks={handleRequestDecksForLive}
            launchRequest={effectiveLiveLaunch}
            onConsumeLaunchRequest={consumeLiveLaunch}
            onReturnToLastNotes={onReturnToLastNotes}
          />
          </Suspense>
        </div>
      )}

      {/* Modal: Unified New Deck Creator (MCQ Quiz | Flashcards | Paste / CSV) */}
      {showMcqCreator && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Create New Deck"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowMcqCreator(false);
          }}
        >
          <div className="sd-card flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden">
            <div className="flex items-center justify-between gap-3 border-b border-[var(--line)] px-5 py-4">
              <div>
                <h2 className="font-display text-lg font-bold text-[var(--ink)]">
                  Create New Deck
                </h2>
                <p className="mt-0.5 text-xs text-[var(--mute)]">
                  {creatorTab === 'flashcards'
                    ? 'Add Flashcards directly or paste Term | Definition lines.'
                    : 'Every Multiple Choice question also creates a matching Flashcard automatically.'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowMcqCreator(false)}
                className="sd-btn h-8 w-8 p-0"
                aria-label="Close modal"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
              {errorMsg && (
                <div
                  role="alert"
                  className="flex items-center justify-between gap-2 rounded-xl border border-[var(--bad)]/40 bg-[color-mix(in_srgb,var(--bad)_10%,var(--card))] px-3.5 py-2.5 text-xs font-medium text-[var(--bad)]"
                >
                  <div className="flex items-center gap-2">
                    <XCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>{errorMsg}</span>
                  </div>
                  <button type="button" onClick={() => setErrorMsg(null)} className="p-0.5">
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              )}

              <div className="sd-seg w-fit">
                <button
                  type="button"
                  aria-pressed={creatorTab === 'builder'}
                  onClick={() => {
                    setErrorMsg(null);
                    setCreatorTab('builder');
                  }}
                  className="sd-seg-btn"
                >
                  MCQ Quiz
                </button>
                <button
                  type="button"
                  aria-pressed={creatorTab === 'flashcards'}
                  onClick={() => {
                    setErrorMsg(null);
                    setCreatorTab('flashcards');
                  }}
                  className="sd-seg-btn"
                >
                  Flashcards
                </button>
                <button
                  type="button"
                  aria-pressed={creatorTab === 'paste'}
                  onClick={() => {
                    setErrorMsg(null);
                    setCreatorTab('paste');
                  }}
                  className="sd-seg-btn"
                >
                  Paste / CSV
                </button>
              </div>

              {creatorTab === 'builder' ? (
                <form onSubmit={(e) => void handleSaveBuilder(e)} className="space-y-4">
                  <div className="grid gap-3 sm:grid-cols-3">
                    <label className="block text-xs font-semibold text-[var(--mute)] sm:col-span-2">
                      Deck Title *
                      <input
                        type="text"
                        required
                        value={builderTitle}
                        onChange={(e) => setBuilderTitle(e.target.value)}
                        placeholder="e.g. Cell Organelles Quiz"
                        className="sd-input mt-1 text-xs"
                      />
                    </label>
                    <label className="block text-xs font-semibold text-[var(--mute)]">
                      Subject
                      <select
                        value={builderSubject}
                        onChange={(e) => {
                          setBuilderSubject(e.target.value);
                          setBuilderFolderId('');
                        }}
                        className="sd-input mt-1 text-xs"
                      >
                        {subjectCatalog
                          .filter((s) => !s.isUncategorized)
                          .map((s) => (
                            <option key={s.id} value={s.name}>
                              {s.name}
                            </option>
                          ))}
                        <option value="">{UNCATEGORIZED_SUBJECT_LABEL}</option>
                      </select>
                    </label>
                  </div>

                  {/* Folder selector matching selected subject + inline new folder */}
                  {(() => {
                    const subjLower = builderSubject.trim().toLowerCase();
                    const availFolders = (workspace.mcqFolders || [])
                      .filter(
                        (mf) => (mf.subject || '').trim().toLowerCase() === subjLower
                      )
                      .map((f) => ({ id: f.id, name: f.name }));
                    return (
                      <div className="grid gap-3 sm:grid-cols-2">
                        <label className="block text-xs font-semibold text-[var(--mute)]">
                          Folder (Optional)
                          <select
                            value={builderFolderId}
                            onChange={(e) => setBuilderFolderId(e.target.value)}
                            className="sd-input mt-1 text-xs"
                          >
                            <option value="">No folder (top-level deck)</option>
                            {availFolders.map((f) => (
                              <option key={f.id} value={f.id}>
                                {f.name}
                              </option>
                            ))}
                            <option value="__new__">+ Create new folder…</option>
                          </select>
                        </label>
                        {builderFolderId === '__new__' && (
                          <label className="block text-xs font-semibold text-[var(--mute)]">
                            New Folder Name *
                            <input
                              type="text"
                              value={builderNewFolderName}
                              onChange={(e) => setBuilderNewFolderName(e.target.value)}
                              placeholder="e.g. Paper 1: Cell Biology"
                              className="sd-input mt-1 text-xs"
                            />
                          </label>
                        )}
                      </div>
                    );
                  })()}

                  <div className="space-y-3 rounded-xl border border-[var(--line)] bg-[var(--bg)]/60 p-4">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-[var(--ink)]">Add Question</span>
                      <span className="font-mono-num text-[11px] text-[var(--mute)]">
                        {builderCards.length} queued
                      </span>
                    </div>
                    <input
                      type="text"
                      value={builderQ}
                      onChange={(e) => setBuilderQ(e.target.value)}
                      placeholder="Question prompt…"
                      className="sd-input text-xs font-medium"
                    />
                    <div className="grid gap-2 sm:grid-cols-2">
                      {builderOpts.map((opt, idx) => {
                        const active = builderCorrectIdx === idx;
                        return (
                          <div
                            key={idx}
                            className={`flex items-center gap-2 rounded-lg border p-1.5 ${
                              active
                                ? 'border-[var(--ok)] bg-[color-mix(in_srgb,var(--ok)_9%,var(--card))]'
                                : 'border-[var(--line)] bg-[var(--card)]'
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => setBuilderCorrectIdx(idx)}
                              title="Mark as correct option"
                              className={`font-mono-num flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded text-[11px] font-bold ${
                                active
                                  ? 'bg-[var(--ok)] text-white'
                                  : 'bg-[var(--bg)] text-[var(--mute)]'
                              }`}
                            >
                              {String.fromCharCode(65 + idx)}
                            </button>
                            <input
                              type="text"
                              value={opt}
                              onChange={(e) => {
                                const next = [...builderOpts];
                                next[idx] = e.target.value;
                                setBuilderOpts(next);
                              }}
                              placeholder={`Option ${String.fromCharCode(65 + idx)}`}
                              className="min-w-0 flex-1 bg-transparent text-xs text-[var(--ink)] outline-none"
                            />
                            {builderOpts.length > 2 && (
                              <button
                                type="button"
                                onClick={() => {
                                  const next = builderOpts.filter((_, j) => j !== idx);
                                  setBuilderOpts(next);
                                  if (builderCorrectIdx === idx) setBuilderCorrectIdx(0);
                                  else if (builderCorrectIdx > idx) setBuilderCorrectIdx(builderCorrectIdx - 1);
                                }}
                                title="Remove option"
                                className="p-0.5 text-[var(--mute)] hover:text-[var(--bad)]"
                              >
                                <X className="h-3 w-3" aria-hidden="true" />
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <div className="flex items-center gap-2">
                        <span className="text-[11px] text-[var(--mute)]">
                          Click option letter to set the correct answer.
                        </span>
                        {builderOpts.length < 6 && (
                          <button
                            type="button"
                            onClick={() => setBuilderOpts((prev) => [...prev, ''])}
                            className="text-[11px] font-semibold text-[var(--e3)] hover:underline"
                          >
                            + Add Option
                          </button>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={handleAddBuilderQ}
                        className="sd-btn px-3 py-1.5 text-xs"
                      >
                        <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Add to Quiz</span>
                      </button>
                    </div>
                  </div>

                  {builderCards.length > 0 && (
                    <div className="max-h-40 space-y-1.5 overflow-y-auto rounded-xl border border-[var(--line)] p-2.5">
                      {builderCards.map((c, idx) => (
                        <div
                          key={c.id}
                          className="flex items-center justify-between gap-2 rounded-lg bg-[var(--bg)] px-3 py-2 text-xs"
                        >
                          <div className="min-w-0 flex-1 truncate">
                            <span className="font-mono-num mr-2 font-bold text-[var(--e3)]">
                              Q{idx + 1}.
                            </span>
                            <span className="font-medium text-[var(--ink)]">{c.question}</span>
                            <span className="ml-2 text-[var(--ok)]">→ {c.answer}</span>
                          </div>
                          <button
                            type="button"
                            onClick={() =>
                              setBuilderCards((prev) => prev.filter((_, i) => i !== idx))
                            }
                            className="text-[var(--bad)] hover:opacity-75"
                          >
                            <X className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  <label className="sd-sw rounded-xl border border-[var(--line)] bg-[var(--bg)]/60 px-3.5 py-2.5">
                    <div>
                      <div className="text-xs font-semibold text-[var(--ink)]">
                        Automatically convert into Flashcards
                      </div>
                      <div className="text-[11px] text-[var(--mute)]">
                        Creates Q&amp;A flashcards for every question in this quiz
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={autoConvertToFlashcards}
                      onChange={(e) => setAutoConvertToFlashcards(e.target.checked)}
                    />
                    <span className="sd-sw-track" />
                  </label>

                  <div className="flex justify-end gap-2 border-t border-[var(--line)] pt-3">
                    <button
                      type="button"
                      onClick={() => setShowMcqCreator(false)}
                      className="sd-btn px-3 py-1.5 text-xs"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={savingMcq}
                      className="sd-btn-pri px-4 py-1.5 text-xs"
                    >
                      <Check className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>
                        {savingMcq
                          ? 'Saving…'
                          : autoConvertToFlashcards
                          ? 'Save Quiz & Create Flashcards'
                          : 'Save MCQ Quiz'}
                      </span>
                    </button>
                  </div>
                </form>
              ) : creatorTab === 'flashcards' ? (
                <form onSubmit={(e) => void handleSaveFlashcardDeck(e)} className="space-y-4">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="block text-xs font-semibold text-[var(--mute)]">
                      {fcBatchParsed.hasStructure || fcDeckFolderId
                        ? 'Default Deck Title (Optional)'
                        : 'Deck Title *'}
                      <input
                        type="text"
                        required={!fcBatchParsed.hasStructure && !fcDeckFolderId}
                        value={fcDeckTitle}
                        onChange={(e) => setFcDeckTitle(e.target.value)}
                        placeholder={
                          fcBatchParsed.hasStructure
                            ? 'Auto-detected from Folder / Deck lines'
                            : 'e.g. Organic Reactions'
                        }
                        className="sd-input mt-1 text-xs"
                      />
                    </label>
                    <label className="block text-xs font-semibold text-[var(--mute)]">
                      Subject
                      <select
                        value={fcDeckSubject}
                        onChange={(e) => {
                          setFcDeckSubject(e.target.value);
                          setFcDeckFolderId('');
                        }}
                        className="sd-input mt-1 text-xs"
                      >
                        {subjectCatalog
                          .filter((s) => !s.isUncategorized)
                          .map((s) => (
                            <option key={s.id} value={s.name}>
                              {s.name}
                            </option>
                          ))}
                        <option value="">{UNCATEGORIZED_SUBJECT_LABEL}</option>
                      </select>
                    </label>
                  </div>

                  {(() => {
                    const matchedSubj = workspace.subjects.find(
                      (s) => s.name.trim().toLowerCase() === fcDeckSubject.trim().toLowerCase()
                    );
                    const availFolders = (
                      matchedSubj
                        ? (workspace.deckGroups || []).filter((g) => g.subjectId === matchedSubj.id)
                        : []
                    ).map((f) => ({ id: f.id, name: f.name }));
                    return (
                      <div className="grid gap-3 sm:grid-cols-2">
                        <label className="block text-xs font-semibold text-[var(--mute)]">
                          Folder (Optional)
                          <select
                            value={fcDeckFolderId}
                            onChange={(e) => setFcDeckFolderId(e.target.value)}
                            className="sd-input mt-1 text-xs"
                          >
                            <option value="">
                              {fcBatchParsed.folders.length
                                ? 'Use folders detected from text / CSV'
                                : 'No folder (top-level deck)'}
                            </option>
                            {availFolders.map((f) => (
                              <option key={f.id} value={f.id}>
                                {f.name}
                              </option>
                            ))}
                            <option value="__new__">+ Create new folder…</option>
                          </select>
                        </label>
                        {fcDeckFolderId === '__new__' && (
                          <label className="block text-xs font-semibold text-[var(--mute)]">
                            New Folder Name *
                            <input
                              type="text"
                              value={fcDeckNewFolderName}
                              onChange={(e) => setFcDeckNewFolderName(e.target.value)}
                              placeholder="e.g. Unit 1: Biochemistry"
                              className="sd-input mt-1 text-xs"
                            />
                          </label>
                        )}
                      </div>
                    );
                  })()}

                  <div className="grid gap-3 rounded-xl border border-[var(--line)] bg-[var(--bg)]/60 p-3.5 sm:grid-cols-2">
                    <label className="block text-xs font-semibold text-[var(--mute)]">
                      Single Card Front
                      <input
                        type="text"
                        value={fcSingleQ}
                        onChange={(e) => setFcSingleQ(e.target.value)}
                        placeholder="Question / Term"
                        className="sd-input mt-1 text-xs"
                      />
                    </label>
                    <label className="block text-xs font-semibold text-[var(--mute)]">
                      Single Card Back
                      <input
                        type="text"
                        value={fcSingleA}
                        onChange={(e) => setFcSingleA(e.target.value)}
                        placeholder="Answer / Definition"
                        className="sd-input mt-1 text-xs"
                      />
                    </label>
                  </div>

                  <label className="block text-xs font-semibold text-[var(--mute)]">
                    Or Paste Batch Lines / MCQ Quiz / CSV / Folders (supports Q:/A) B), Folder:, Deck:, CSV, |, ::, Tab)
                    <textarea
                      rows={5}
                      value={fcBatchLines}
                      onChange={(e) => setFcBatchLines(e.target.value)}
                      placeholder={'Folder: Cell Biology\nDeck: Organelles\nMitochondria | Site of aerobic respiration\nRibosome | Site of protein synthesis'}
                      className="sd-input font-mono-num mt-1 text-xs leading-relaxed"
                    />
                  </label>

                  {(fcBatchParsed.mcqCards.length > 0 || fcBatchParsed.cards.length > 0) && (
                    <div className="text-xs font-medium text-[var(--e3)]">
                      {fcBatchParsed.mcqCards.length > 0 ? (
                        <>
                          Detected {fcBatchParsed.mcqCards.length} MCQ question
                          {fcBatchParsed.mcqCards.length === 1 ? '' : 's'}
                          {fcBatchParsed.sections.length > 1
                            ? ` across ${fcBatchParsed.sections.length} sections`
                            : ''}
                          {fcBatchParsed.decks.length > 1
                            ? ` (${fcBatchParsed.decks.length} decks)`
                            : ''}
                          {' — saves as MCQ Quiz & converts to '}
                          {fcBatchParsed.mcqCards.length} Flashcard
                          {fcBatchParsed.mcqCards.length === 1 ? '' : 's'}
                        </>
                      ) : (
                        <>
                          Detected {fcBatchParsed.cards.length} card
                          {fcBatchParsed.cards.length === 1 ? '' : 's'}
                          {fcBatchParsed.folders.length > 0
                            ? ` · Folders: ${fcBatchParsed.folders.slice(0, 3).join(', ')}${
                                fcBatchParsed.folders.length > 3
                                  ? ` +${fcBatchParsed.folders.length - 3}`
                                  : ''
                              }`
                            : ''}
                          {fcBatchParsed.decks.length > 0
                            ? ` · ${fcBatchParsed.decks.length} deck${
                                fcBatchParsed.decks.length === 1 ? '' : 's'
                              }`
                            : ''}
                        </>
                      )}
                    </div>
                  )}

                  <div className="flex justify-end gap-2 border-t border-[var(--line)] pt-3">
                    <button
                      type="button"
                      onClick={() => setShowMcqCreator(false)}
                      className="sd-btn px-3 py-1.5 text-xs"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={savingMcq}
                      className="sd-btn-pri px-4 py-1.5 text-xs"
                    >
                      <Check className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>
                        {savingMcq
                          ? 'Saving…'
                          : fcBatchParsed.mcqCards.length > 0
                          ? 'Save Quiz & Convert Flashcards'
                          : 'Save Flashcards Deck'}
                      </span>
                    </button>
                  </div>
                </form>
              ) : (
                <form onSubmit={(e) => void handleSavePaste(e)} className="space-y-4">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="block text-xs font-semibold text-[var(--mute)]">
                      {csvStructure.hasSubDecks
                        ? 'Folder Title (contains imported sub-decks)'
                        : csvStructure.hasStructure || importFolderId
                        ? 'Default Deck Title (Optional)'
                        : 'Deck Title *'}
                      <input
                        type="text"
                        required={!csvStructure.hasStructure && !importFolderId}
                        value={importTitle}
                        onChange={(e) => setImportTitle(e.target.value)}
                        placeholder={
                          csvStructure.hasSubDecks
                            ? 'Optional — becomes parent Folder for sub-decks'
                            : csvStructure.hasStructure
                            ? 'Auto-detected from CSV / Folder headings'
                            : 'e.g. Weimar Republic MCQ'
                        }
                        className="sd-input mt-1 text-xs"
                      />
                    </label>
                    <label className="block text-xs font-semibold text-[var(--mute)]">
                      Subject
                      <select
                        value={importSubject}
                        onChange={(e) => {
                          setImportSubject(e.target.value);
                          setImportFolderId('');
                        }}
                        className="sd-input mt-1 text-xs"
                      >
                        {subjectCatalog
                          .filter((s) => !s.isUncategorized)
                          .map((s) => (
                            <option key={s.id} value={s.name}>
                              {s.name}
                            </option>
                          ))}
                        <option value="">{UNCATEGORIZED_SUBJECT_LABEL}</option>
                      </select>
                    </label>
                  </div>

                  {(() => {
                    const subjLower = importSubject.trim().toLowerCase();
                    const availFolders = (workspace.mcqFolders || [])
                      .filter(
                        (mf) => (mf.subject || '').trim().toLowerCase() === subjLower
                      )
                      .map((f) => ({ id: f.id, name: f.name }));
                    return (
                      <div className="grid gap-3 sm:grid-cols-2">
                        <label className="block text-xs font-semibold text-[var(--mute)]">
                          Folder (Optional)
                          <select
                            value={importFolderId}
                            onChange={(e) => setImportFolderId(e.target.value)}
                            className="sd-input mt-1 text-xs"
                          >
                            <option value="">
                              {csvStructure.folders.length
                                ? 'Use folders detected from CSV / text'
                                : 'No folder (top-level deck)'}
                            </option>
                            {availFolders.map((f) => (
                              <option key={f.id} value={f.id}>
                                {f.name}
                              </option>
                            ))}
                            <option value="__new__">+ Create new folder…</option>
                          </select>
                        </label>
                        {importFolderId === '__new__' && (
                          <label className="block text-xs font-semibold text-[var(--mute)]">
                            New Folder Name *
                            <input
                              type="text"
                              value={importNewFolderName}
                              onChange={(e) => setImportNewFolderName(e.target.value)}
                              placeholder="e.g. Unit 2: Weimar Germany"
                              className="sd-input mt-1 text-xs"
                            />
                          </label>
                        )}
                      </div>
                    );
                  })()}

                  <div className="space-y-2 rounded-xl border border-[var(--line)] bg-[var(--bg)]/60 p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] text-[var(--mute)]">
                        CSV template: <code className="font-mono-num font-bold text-[var(--ink)]">Question,A,B,C,D,Correct,Section</code> — add trailing <code className="font-mono-num font-bold text-[var(--ink)]">folder,subfolder,deck</code> cells under <code className="font-mono-num font-bold text-[var(--ink)]">Section</code> (last cell = sub-deck; Title becomes parent folder).
                      </span>
                      <div className="flex flex-wrap gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setCsvText(BOLD_MCQ_TEMPLATE);
                            if (!importTitle.trim()) setImportTitle('Bold Keyword MCQ');
                          }}
                          className="sd-btn px-2 py-1 text-[11px] font-semibold text-[var(--e3)]"
                        >
                          Bold Template
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            void navigator.clipboard?.writeText(BOLD_MCQ_TEMPLATE);
                            setTemplateCopied(true);
                            window.setTimeout(() => setTemplateCopied(false), 2000);
                          }}
                          className="sd-btn px-2 py-1 text-[11px]"
                        >
                          <Copy className="h-3 w-3" aria-hidden="true" />
                          <span>{templateCopied ? 'Copied!' : 'Copy Template'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setCsvText(SAMPLE_MCQ_TEXT);
                          }}
                          className="sd-btn px-2 py-1 text-[11px]"
                        >
                          Sample Text
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setCsvText(SAMPLE_MCQ_CSV);
                          }}
                          className="sd-btn px-2 py-1 text-[11px]"
                        >
                          Sample CSV
                        </button>
                        <button
                          type="button"
                          onClick={() => csvFileRef.current?.click()}
                          className="sd-btn px-2.5 py-1 text-[11px]"
                        >
                          <FileSpreadsheet className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Upload CSV</span>
                        </button>
                        <input
                          ref={csvFileRef}
                          type="file"
                          accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values,text/plain,application/vnd.ms-excel"
                          className="hidden"
                          onChange={(e) => void handleCsvUpload(e)}
                        />
                      </div>
                    </div>
                  </div>

                  <textarea
                    rows={7}
                    value={csvText}
                    onChange={(e) => setCsvText(e.target.value)}
                    placeholder={`Question,A,B,C,D,Correct,Section\n"Powerhouse of eukaryotic cells?","Ribosome","Mitochondrion","Nucleolus","Vacuole",B,"Science","Biology","Cell Biology"`}
                    className="sd-input font-mono-num text-xs leading-relaxed"
                  />

                  <label className="sd-sw rounded-xl border border-[var(--line)] bg-[var(--bg)]/60 px-3.5 py-2.5">
                    <div>
                      <div className="text-xs font-semibold text-[var(--ink)]">
                        Automatically convert into Flashcards
                      </div>
                      <div className="text-[11px] text-[var(--mute)]">
                        Turn off to save only the Multiple Choice Quiz deck
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={autoConvertToFlashcards}
                      onChange={(e) => setAutoConvertToFlashcards(e.target.checked)}
                    />
                    <span className="sd-sw-track" />
                  </label>

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--line)] pt-3">
                    <div className="space-y-0.5">
                      <span className="font-mono-num block text-xs font-semibold text-[var(--e3)] tabular-nums">
                        Detected: {csvParsed.cards.length}{' '}
                        {'mcqCount' in csvParsed && csvParsed.mcqCount > 0 ? 'MCQ question' : 'Q&A question'}
                        {csvParsed.cards.length === 1 ? '' : 's'}
                        {csvStructure.decks.length > 1
                          ? ` across ${csvStructure.decks.length} decks`
                          : csvStructure.sections.length > 1
                          ? ` across ${csvStructure.sections.length} sections`
                          : ''}
                        {autoConvertToFlashcards
                          ? ` → ${csvParsed.cards.length} flashcard${csvParsed.cards.length === 1 ? '' : 's'}`
                          : ' (MCQ only)'}
                      </span>
                      {(csvStructure.folders.length > 0 || csvStructure.subjects.length > 0) && (
                        <span className="block text-[11px] text-[var(--mute)]">
                          {csvStructure.folders.length > 0
                            ? `Folders: ${csvStructure.folders.slice(0, 3).join(', ')}${
                                csvStructure.folders.length > 3 ? ` +${csvStructure.folders.length - 3}` : ''
                              }`
                            : ''}
                          {csvStructure.folders.length > 0 && csvStructure.subjects.length > 0 ? ' · ' : ''}
                          {csvStructure.subjects.length > 0
                            ? `Subjects: ${csvStructure.subjects.join(', ')}`
                            : ''}
                        </span>
                      )}
                    </div>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => setShowMcqCreator(false)}
                        className="sd-btn px-3 py-1.5 text-xs"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        disabled={savingMcq || !csvParsed.cards.length}
                        className="sd-btn-pri px-4 py-1.5 text-xs"
                      >
                        <Check className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>
                          {savingMcq
                            ? 'Importing…'
                            : autoConvertToFlashcards
                            ? 'Save Quiz & Create Flashcards'
                            : 'Save MCQ Quiz'}
                        </span>
                      </button>
                    </div>
                  </div>
                </form>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Modal: Edit MCQ Quiz Questions */}
      {editingMcqDeck && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Edit MCQ Quiz"
          onClick={(e) => {
            if (e.target === e.currentTarget && !savingEditMcq) {
              setEditingMcqDeck(null);
              setErrorMsg(null);
            }
          }}
        >
          <div className="sd-card flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden">
            <div className="flex items-center justify-between gap-3 border-b border-[var(--line)] px-5 py-4">
              <div>
                <h2 className="font-display text-base font-bold text-[var(--ink)]">
                  Edit Multiple Choice Questions
                </h2>
                <p className="mt-0.5 text-xs text-[var(--mute)]">
                  Any new questions are also synced into your Flashcards deck.
                </p>
              </div>
              <button
                type="button"
                disabled={savingEditMcq}
                onClick={() => {
                  if (!savingEditMcq) {
                    setEditingMcqDeck(null);
                    setErrorMsg(null);
                  }
                }}
                className="sd-btn h-8 w-8 p-0 disabled:opacity-50"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            {loadingEditMcq ? (
              <div className="flex items-center justify-center py-12 text-xs text-[var(--mute)]">
                <RefreshCw className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
                Loading questions…
              </div>
            ) : (
              <>
                {errorMsg && (
                  <div
                    role="alert"
                    className="mx-5 mt-3 flex shrink-0 items-center justify-between gap-2 rounded-xl border border-[var(--bad)]/40 bg-[color-mix(in_srgb,var(--bad)_10%,var(--card))] px-3.5 py-2.5 text-xs font-medium text-[var(--bad)]"
                  >
                    <div className="flex items-center gap-2">
                      <XCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                      <span>{errorMsg}</span>
                    </div>
                    <button type="button" onClick={() => setErrorMsg(null)} className="p-0.5">
                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                )}
                <div className="flex-1 space-y-3 overflow-y-auto px-5 py-4">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="block text-xs font-semibold text-[var(--mute)]">
                      Deck Title
                      <input
                        type="text"
                        value={editMcqTitle}
                        onChange={(e) => setEditMcqTitle(e.target.value)}
                        className="sd-input mt-1 text-xs"
                      />
                    </label>
                    <label className="block text-xs font-semibold text-[var(--mute)]">
                      Subject
                      <select
                        value={editMcqSubject}
                        onChange={(e) => setEditMcqSubject(e.target.value)}
                        className="sd-input mt-1 text-xs"
                      >
                        {editMcqSubject &&
                          !subjectCatalog.some((s) => !s.isUncategorized && s.name === editMcqSubject) && (
                            <option value={editMcqSubject}>{editMcqSubject}</option>
                          )}
                        {subjectCatalog
                          .filter((s) => !s.isUncategorized)
                          .map((s) => (
                            <option key={s.id} value={s.name}>
                              {s.name}
                            </option>
                          ))}
                        <option value="">{UNCATEGORIZED_SUBJECT_LABEL}</option>
                      </select>
                    </label>
                  </div>

                  {editMcqCards.map((c, cardIdx) => (
                    <div
                      key={c.id}
                      className="space-y-2 rounded-xl border border-[var(--line)] bg-[var(--bg)]/60 p-3"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono-num text-xs font-bold text-[var(--e3)]">
                          Q{cardIdx + 1}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setEditMcqCards((prev) => prev.filter((_, i) => i !== cardIdx))
                          }
                          className="text-[11px] font-semibold text-[var(--bad)] hover:underline"
                        >
                          Remove
                        </button>
                      </div>
                      <input
                        type="text"
                        value={c.question}
                        onChange={(e) =>
                          setEditMcqCards((prev) =>
                            prev.map((item, i) =>
                              i === cardIdx ? { ...item, question: e.target.value } : item
                            )
                          )
                        }
                        placeholder="Question prompt"
                        className="sd-input text-xs font-medium"
                      />
                      <div className="grid gap-1.5 sm:grid-cols-2">
                        {c.options.map((opt, optIdx) => {
                          const isCorrect = c.correctIndex === optIdx;
                          return (
                            <div
                              key={optIdx}
                              className={`flex items-center gap-1.5 rounded-lg border p-1.5 ${
                                isCorrect
                                  ? 'border-[var(--ok)] bg-[color-mix(in_srgb,var(--ok)_9%,var(--card))]'
                                  : 'border-[var(--line)] bg-[var(--card)]'
                              }`}
                            >
                              <button
                                type="button"
                                onClick={() =>
                                  setEditMcqCards((prev) =>
                                    prev.map((item, i) =>
                                      i === cardIdx
                                        ? {
                                            ...item,
                                            correctIndex: optIdx,
                                            answer: item.options[optIdx] || '',
                                          }
                                        : item
                                    )
                                  )
                                }
                                title="Set as correct answer"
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
                                  setEditMcqCards((prev) =>
                                    prev.map((item, i) => {
                                      if (i !== cardIdx) return item;
                                      const nextOpts = [...item.options];
                                      nextOpts[optIdx] = val;
                                      return {
                                        ...item,
                                        options: nextOpts,
                                        answer: item.correctIndex === optIdx ? val : item.answer,
                                      };
                                    })
                                  );
                                }}
                                placeholder={`Option ${String.fromCharCode(65 + optIdx)}`}
                                className="min-w-0 flex-1 bg-transparent text-xs text-[var(--ink)] outline-none"
                              />
                              {c.options.length > 2 && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setEditMcqCards((prev) =>
                                      prev.map((item, i) => {
                                        if (i !== cardIdx) return item;
                                        const nextOpts = item.options.filter((_, j) => j !== optIdx);
                                        const nextIdx =
                                          item.correctIndex === optIdx
                                            ? 0
                                            : item.correctIndex > optIdx
                                            ? item.correctIndex - 1
                                            : item.correctIndex;
                                        return {
                                          ...item,
                                          options: nextOpts,
                                          correctIndex: nextIdx,
                                          answer: nextOpts[nextIdx] || '',
                                        };
                                      })
                                    )
                                  }
                                  title="Remove option"
                                  className="p-0.5 text-[var(--mute)] hover:text-[var(--bad)]"
                                >
                                  <X className="h-3 w-3" aria-hidden="true" />
                                </button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                      {c.options.length < 6 && (
                        <button
                          type="button"
                          onClick={() =>
                            setEditMcqCards((prev) =>
                              prev.map((item, i) =>
                                i === cardIdx ? { ...item, options: [...item.options, ''] } : item
                              )
                            )
                          }
                          className="text-[11px] font-semibold text-[var(--e3)] hover:underline"
                        >
                          + Add Option
                        </button>
                      )}
                    </div>
                  ))}
                </div>

                <div className="flex items-center justify-between border-t border-[var(--line)] px-5 py-3.5">
                  <button
                    type="button"
                    onClick={() =>
                      setEditMcqCards((prev) => [
                        ...prev,
                        {
                          id: makeId('mc'),
                          question: '',
                          answer: '',
                          section: editMcqTitle.trim() || 'General',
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
                      disabled={savingEditMcq}
                      onClick={() => {
                        if (!savingEditMcq) {
                          setEditingMcqDeck(null);
                          setErrorMsg(null);
                        }
                      }}
                      className="sd-btn px-3 py-1.5 text-xs disabled:opacity-50"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={savingEditMcq || loadingEditMcq}
                      onClick={() => void handleSaveEditMcq()}
                      className="sd-btn-pri px-4 py-1.5 text-xs disabled:opacity-50"
                    >
                      <Check className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{savingEditMcq ? 'Saving…' : 'Save Changes'}</span>
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* Modal: New Subject */}
      {showNewSubjectModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Create Subject"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowNewSubjectModal(false);
          }}
        >
          <div className="sd-card w-full max-w-sm space-y-4 p-5">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-sm font-bold text-[var(--ink)]">Create Subject</h3>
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
                  value={newSubjectDraft}
                  onChange={(e) => setNewSubjectDraft(e.target.value)}
                  placeholder="e.g. Biology, History, Chemistry"
                  className="sd-input mt-1 text-xs"
                />
              </label>
              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setShowNewSubjectModal(false)}
                  className="sd-btn px-3 py-1.5 text-xs"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={!newSubjectDraft.trim()}
                  className="sd-btn-pri px-4 py-1.5 text-xs"
                >
                  Create Subject
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Merge Selected Decks */}
      {showMergeModal && mergeSourceEntries.length >= 2 && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Merge Selected Decks"
          onClick={(e) => {
            if (e.target === e.currentTarget) closeMergeModal();
          }}
        >
          <div className="sd-card w-full max-w-sm space-y-4 p-5">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-sm font-bold text-[var(--ink)]">
                Merge {mergeSourceEntries.length} Decks
              </h3>
              <button
                type="button"
                disabled={mergingDecks}
                onClick={closeMergeModal}
                className="p-1 text-[var(--mute)] hover:text-[var(--ink)] disabled:opacity-40"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
            <form onSubmit={(e) => void handleMergeSelectedDecks(e)} className="space-y-3">
              <p className="text-xs text-[var(--mute)]">
                Combines the selected decks into one and removes duplicate cards.
              </p>
              <div className="max-h-28 space-y-1 overflow-y-auto rounded-lg border border-[var(--line)] bg-[var(--bg)] px-2.5 py-2 text-[11px] text-[var(--ink)]">
                {mergeSourceEntries.map((entry) => (
                  <div key={entry.key} className="flex items-center justify-between gap-2">
                    <span className="truncate font-medium">{entry.title}</span>
                    <span className="font-mono-num shrink-0 text-[var(--mute)]">
                      {Math.max(entry.flashcards.length, entry.mcqDeck?.cardCount || 0)}
                    </span>
                  </div>
                ))}
              </div>
              <label className="block text-xs font-semibold text-[var(--mute)]">
                Merged Deck Name *
                <input
                  type="text"
                  autoFocus
                  required
                  disabled={mergingDecks}
                  value={mergeTitleDraft}
                  onChange={(e) => setMergeTitleDraft(e.target.value)}
                  className="sd-input mt-1 text-xs"
                />
              </label>
              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={mergingDecks}
                  onClick={closeMergeModal}
                  className="sd-btn px-3 py-1.5 text-xs"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={mergingDecks || !mergeTitleDraft.trim()}
                  className="sd-btn-pri px-4 py-1.5 text-xs"
                >
                  {mergingDecks ? 'Merging…' : 'Merge'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Quick API Key Modal */}
      <ByokQuickModal
        open={byokModalOpen}
        onClose={() => {
          setByokModalOpen(false);
          setByokReason(undefined);
        }}
        reason={byokReason}
        onSaved={() => {
          setByokModalOpen(false);
          setByokReason(undefined);
        }}
      />

      {/* Export Decks Modal */}
      {exportModalState && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Export Decks"
          onClick={(e) => {
            if (e.target === e.currentTarget) setExportModalState(null);
          }}
        >
          <div className="sd-card w-full max-w-md space-y-4 p-5">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <h3 className="truncate font-display text-base font-bold text-[var(--ink)]">
                  Export · {exportModalState.label}
                </h3>
                <p className="mt-0.5 text-xs text-[var(--mute)]">
                  Download ready-to-reimport Multiple Choice quizzes, Flashcards, or deck JSON packs.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setExportModalState(null)}
                className="p-1 text-[var(--mute)] hover:text-[var(--ink)]"
                aria-label="Close export modal"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            {exportModalState.loading ? (
              <div className="flex items-center justify-center py-8 text-xs text-[var(--mute)]">
                <RefreshCw className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
                Preparing deck contents…
              </div>
            ) : (
              (() => {
                const { payloads, label, copied } = exportModalState;
                const slug = sanitizeFileSlug(label, 'practice-decks');
                const dateStr = new Date().toISOString().slice(0, 10);
                const totalMcqs = payloads.reduce((s, d) => s + d.mcqCards.length, 0);
                const totalFcs = payloads.reduce((s, d) => s + d.flashcards.length, 0);
                const hasItems = totalMcqs > 0 || totalFcs > 0;

                return (
                  <div className="space-y-3">
                    <div className="font-mono-num flex flex-wrap items-center gap-2 rounded-xl border border-[var(--line)] bg-[var(--bg)] px-3.5 py-2.5 text-xs text-[var(--mute)] tabular-nums">
                      <span className="font-semibold text-[var(--ink)]">
                        {payloads.length} deck{payloads.length === 1 ? '' : 's'}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{totalMcqs} MCQ questions</span>
                      <span aria-hidden="true">·</span>
                      <span>{totalFcs} Flashcards</span>
                    </div>

                    <div className="grid gap-2 sm:grid-cols-2">
                      <button
                        type="button"
                        disabled={!hasItems}
                        onClick={() => {
                          const txt = formatDecksAsBoldMcqText(payloads);
                          triggerTextDownload(
                            `${slug}-mcq-${dateStr}.txt`,
                            txt,
                            'text/plain;charset=utf-8'
                          );
                          setInfoMsg(`Exported "${label}" as MCQ Text (.txt).`);
                          setExportModalState(null);
                        }}
                        className="sd-btn-pri flex items-center justify-start gap-2 px-3 py-2.5 text-left text-xs disabled:opacity-50"
                      >
                        <FileText className="h-4 w-4 shrink-0" aria-hidden="true" />
                        <div>
                          <div className="font-bold">MCQ Study Text (.txt)</div>
                          <div className="text-[10px] opacity-80">Preserves **bold** keywords</div>
                        </div>
                      </button>

                      <button
                        type="button"
                        disabled={!hasItems}
                        onClick={() => {
                          const csv = formatDecksAsMcqCsv(payloads);
                          triggerTextDownload(
                            `${slug}-mcq-${dateStr}.csv`,
                            csv,
                            'text/csv;charset=utf-8'
                          );
                          setInfoMsg(`Exported "${label}" as MCQ Quiz CSV.`);
                          setExportModalState(null);
                        }}
                        className="sd-btn flex items-center justify-start gap-2 px-3 py-2.5 text-left text-xs disabled:opacity-50"
                      >
                        <FileSpreadsheet className="h-4 w-4 shrink-0 text-[var(--e3)]" aria-hidden="true" />
                        <div>
                          <div className="font-bold text-[var(--ink)]">MCQ Quiz (.csv)</div>
                          <div className="text-[10px] text-[var(--mute)]">A/B/C/D columns</div>
                        </div>
                      </button>

                      <button
                        type="button"
                        disabled={!hasItems}
                        onClick={() => {
                          const csv = formatDecksAsFlashcardsCsv(payloads);
                          triggerTextDownload(
                            `${slug}-flashcards-${dateStr}.csv`,
                            csv,
                            'text/csv;charset=utf-8'
                          );
                          setInfoMsg(`Exported "${label}" as Flashcards CSV.`);
                          setExportModalState(null);
                        }}
                        className="sd-btn flex items-center justify-start gap-2 px-3 py-2.5 text-left text-xs disabled:opacity-50"
                      >
                        <FileSpreadsheet className="h-4 w-4 shrink-0 text-[var(--ok)]" aria-hidden="true" />
                        <div>
                          <div className="font-bold text-[var(--ink)]">Flashcards (.csv)</div>
                          <div className="text-[10px] text-[var(--mute)]">Quizlet / Anki ready</div>
                        </div>
                      </button>

                      <button
                        type="button"
                        disabled={!hasItems}
                        onClick={() => {
                          const json = formatDecksAsJsonPack(payloads);
                          triggerTextDownload(
                            `${slug}-pack-${dateStr}.json`,
                            json,
                            'application/json'
                          );
                          setInfoMsg(`Exported "${label}" as JSON Deck Pack.`);
                          setExportModalState(null);
                        }}
                        className="sd-btn flex items-center justify-start gap-2 px-3 py-2.5 text-left text-xs disabled:opacity-50"
                      >
                        <Download className="h-4 w-4 shrink-0 text-[var(--e2)]" aria-hidden="true" />
                        <div>
                          <div className="font-bold text-[var(--ink)]">Deck Pack (.json)</div>
                          <div className="text-[10px] text-[var(--mute)]">Full MCQ + Cards data</div>
                        </div>
                      </button>
                    </div>

                    <div className="flex items-center justify-between border-t border-[var(--line)] pt-3">
                      <button
                        type="button"
                        disabled={!hasItems}
                        onClick={() => {
                          const txt = formatDecksAsBoldMcqText(payloads);
                          void navigator.clipboard?.writeText(txt).then(() => {
                            setExportModalState((prev) =>
                              prev ? { ...prev, copied: true } : prev
                            );
                          });
                        }}
                        className="sd-btn px-3 py-1.5 text-xs disabled:opacity-50"
                      >
                        {copied ? (
                          <Check className="h-3.5 w-3.5 text-[var(--ok)]" aria-hidden="true" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        <span>{copied ? 'Copied MCQ Text' : 'Copy MCQ Text'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setExportModalState(null)}
                        className="sd-btn px-3 py-1.5 text-xs"
                      >
                        Close
                      </button>
                    </div>
                  </div>
                );
              })()
            )}
          </div>
        </div>
      )}
      {/* Modal: Confirm Delete Subject */}
      {confirmDeleteSubject && (() => {
        const stats = subjectStatsMap.get(confirmDeleteSubject.id) || { decks: 0, cards: 0, mcqs: 0 };
        const topicCount = workspace.topics.filter(
          (t) => t.subjectId === confirmDeleteSubject.id
        ).length;
        return (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
            role="dialog"
            aria-modal="true"
            aria-label={`Delete ${confirmDeleteSubject.name}`}
            onClick={(e) => {
              if (!deletingSubjectBusy && e.target === e.currentTarget) {
                setConfirmDeleteSubject(null);
              }
            }}
          >
            <div className="sd-card w-full max-w-sm space-y-4 p-5">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <span
                    className="h-3 w-3 shrink-0 rounded-full"
                    style={{ backgroundColor: confirmDeleteSubject.color }}
                    aria-hidden="true"
                  />
                  <h3 className="font-display text-base font-bold text-[var(--ink)]">
                    Delete {confirmDeleteSubject.name}?
                  </h3>
                </div>
                <button
                  type="button"
                  disabled={deletingSubjectBusy}
                  onClick={() => setConfirmDeleteSubject(null)}
                  className="p-1 text-[var(--mute)] hover:text-[var(--ink)]"
                  aria-label="Close"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
              <p className="text-xs leading-relaxed text-[var(--mute)]">
                This permanently removes <strong className="text-[var(--ink)]">{confirmDeleteSubject.name}</strong> and all{' '}
                <span className="font-mono-num text-[var(--ink)]">
                  {stats.decks} deck{stats.decks === 1 ? '' : 's'}
                </span>
                ,{' '}
                <span className="font-mono-num text-[var(--ink)]">
                  {stats.cards} flashcard{stats.cards === 1 ? '' : 's'}
                </span>
                {topicCount > 0 ? (
                  <>
                    , and{' '}
                    <span className="font-mono-num text-[var(--ink)]">
                      {topicCount} syllabus topic{topicCount === 1 ? '' : 's'}
                    </span>
                  </>
                ) : null}
                .
              </p>
              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={deletingSubjectBusy}
                  onClick={() => setConfirmDeleteSubject(null)}
                  className="sd-btn px-3.5 py-1.5 text-xs"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={deletingSubjectBusy}
                  onClick={() => void handleDeleteSubject(confirmDeleteSubject)}
                  className="sd-btn border-[var(--bad)] bg-[var(--bad)] px-4 py-1.5 text-xs font-bold text-white hover:opacity-90 disabled:opacity-50 whitespace-nowrap"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{deletingSubjectBusy ? 'Deleting…' : 'Delete Subject'}</span>
                </button>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
}

export const PracticeView = memo(PracticeViewInner);
