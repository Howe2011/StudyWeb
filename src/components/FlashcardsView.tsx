import { DragEvent, FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowLeftRight,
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
  Eye,
  Flag,
  Folder,
  FolderOpen,
  FolderPlus,
  Gamepad2,
  GitMerge,
  GripVertical,
  Layers,
  MoreHorizontal,
  MoveRight,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Share2,
  Shuffle,
  Square,
  Trash2,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import {
  formatDueLabel,
  formatWordCountUnderscores,
  syncFlashcardReviewToAdaptive,
} from '../lib/adaptivePractice';
import { getByokConfig } from '../lib/byokStore';
import { gradeAnswerViaVercelOrLocal } from '../lib/liveQuizCloud';
import { smartSemanticFallbackCheck } from '../lib/quizGrader';
import { cryptoRandomInt, cryptoShuffle } from '../lib/quizMcq';
import { dedupeExactFlashcards } from '../lib/practiceSync';
import { formatStudyDurationShort, useActiveStudyTracker } from '../lib/useActiveStudyTracker';
import { applyFlashcardReview, makeId, upsertActiveStudyMinute } from '../lib/workspaceStore';
import {
  isUncategorizedSubjectId,
  UNCATEGORIZED_SUBJECT_ID,
  UNCATEGORIZED_SUBJECT_LABEL,
} from '../features/practice/practiceCatalog';
import {
  DeckGroup,
  SharedStudyItem,
  StudyFlashcard,
  WorkspaceData,
  WorkspaceTab,
} from '../types';
import {
  cleanPlainPreservingSpaces,
  extractExplicitHighlightSpans,
  renderRichInline,
  stripInlineRichTags,
} from '../lib/inlineRichText';

const SUBJECT_PALETTE = ['#2F5F8A', '#0D9488', '#D97706', '#9333EA', '#DC2626', '#2563EB'];

const FC_DRAG_MIME = 'application/x-studyweb-fc-drag';
const normDeckName = (s: string | undefined | null) => (s || '').trim().toLowerCase();

type FcDragItem =
  | { type: 'deck'; subjectId: string; deckName: string; cardIds?: string[]; sourceMcqDeckId?: string }
  | { type: 'folder'; folderId: string; subjectId: string };

interface FlashcardsViewProps {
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
  externalDeckLaunch?: {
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
  } | null;
  onConsumeExternalDeckLaunch?: () => void;
  onMcqDeckCreated?: () => void;
  onLaunchProgressive?: (sectionNames: string[], label?: string) => void;
  onLaunchLiveArena?: (sectionNames: string[], subjectName?: string, subjectId?: string) => void;
  embedded?: boolean;
  isActiveTab?: boolean;
  onNavigate: (tab: WorkspaceTab) => void;
}

type ViewScreen = 'setup' | 'play' | 'summary' | 'manage';
type StudyAlgo = 'smart' | 'cram';
type CardCategory = 'date' | 'stat' | 'person' | 'cause' | 'term';

const STOP_WORDS = new Set(
  'the and with from that this were was for have has had been into over about around more than only their they them then also each which what when where while after before under between across during through other such some many most much very just like even still both either'.split(
    ' '
  )
);

function detectCardCategory(card: StudyFlashcard): CardCategory {
  const q = card.q.trim();
  if (
    /^(how (many|much|large|long|far|big|high)|what (percentage|share|proportion)|by how much|by what (percentage|margin)|(roughly|about|approximately) how|how did [a-z ]+ change)/i.test(
      q
    )
  ) {
    return 'stat';
  }
  if (/^(when|on what (date|day)|in what (year|month)|in which (year|month)|what year|by what year|on which date)/i.test(q)) {
    return 'date';
  }
  if (
    /^who\b|^which ([a-z-]+ ){0,3}(leader|president|politician|senator|general|commander|secretary|minister|teacher|chancellor|king|queen)\b/i.test(
      q
    )
  ) {
    return 'person';
  }
  if (
    /\b(why|trigger(ed)?|spark(ed)?|led to|what led|cause[ds]?|aim of|purpose|effect|results?|resulted|condition)\b/i.test(
      q
    )
  ) {
    return 'cause';
  }
  return 'term';
}

function hintOf(text: string): string {
  return stripInlineRichTags(text)
    .split(/(\s+)/)
    .map((tok) => {
      if (!tok.trim()) return tok;
      if (/\d/.test(tok)) return '____';
      return tok.replace(/[A-Za-zÀ-ÿ]+/g, (w) => w[0] + '_'.repeat(Math.min(w.length - 1, 6)));
    })
    .join('');
}

interface ClozePart {
  text: string;
  isBlank: boolean;
}

function buildClozeParts(answer: string): ClozePart[] | null {
  // 1. Prioritize explicit highlighted (<mark> / ==term==) then bold (**term**) then colored-text keywords
  const { spans: richSpans } = extractExplicitHighlightSpans(answer);
  if (richSpans.length > 0) {
    const picked = richSpans.slice(0, 8);
    const out: ClozePart[] = [];
    let cursor = 0;
    for (const sp of picked) {
      if (sp.start > cursor) {
        const prefix = cleanPlainPreservingSpaces(answer.slice(cursor, sp.start));
        if (prefix) out.push({ text: prefix, isBlank: false });
      }
      if (sp.leadingPrefix) out.push({ text: sp.leadingPrefix, isBlank: false });
      out.push({ text: sp.core, isBlank: true });
      if (sp.trailingSuffix) out.push({ text: sp.trailingSuffix, isBlank: false });
      cursor = sp.end;
    }
    if (cursor < answer.length) {
      const suffix = cleanPlainPreservingSpaces(answer.slice(cursor));
      if (suffix) out.push({ text: suffix, isBlank: false });
    }
    return out.filter((p) => p.text.length > 0);
  }

  // 2. Fallback heuristic on longer answers without bold/highlight tags
  const parts = answer.split(/(\s+)/);
  const cand: Array<{ i: number; sc: number; core: string }> = [];
  let words = 0;

  parts.forEach((p, i) => {
    if (!p.trim()) return;
    words += 1;
    const plain = stripInlineRichTags(p);
    const core = plain.replace(/^[("'‘“]+|[.,;:)"'’”!?]+$/g, '');
    if (!core) return;
    const lw = core.toLowerCase();
    let sc = 0;
    if (/\d/.test(core)) sc = 10;
    else if (STOP_WORDS.has(lw)) sc = 0;
    else if (/^[A-ZÀ-Ý]/.test(core) && i > 0) sc = 6;
    else if (core.length >= 7) sc = 3 + core.length / 20;
    if (sc > 0) cand.push({ i, sc, core });
  });

  const caps = parts.filter((p) =>
    /^[A-ZÀ-Ý]/.test(stripInlineRichTags(p).replace(/^[("'‘“]+/, ''))
  ).length;
  if (words < 4 || cand.length === 0 || caps * 2 >= words) return null;

  const nums = cand.filter((x) => x.sc === 10).length;
  const n = Math.min(3, Math.max(words <= 7 ? 1 : words <= 14 ? 2 : 3, nums));
  const pickedIndices = new Set(
    cand
      .slice()
      .sort((a, b) => b.sc - a.sc || a.i - b.i)
      .slice(0, n)
      .map((x) => x.i)
  );

  return parts.map((p, i) => ({
    text: pickedIndices.has(i) ? stripInlineRichTags(p) : p,
    isBlank: pickedIndices.has(i),
  }));
}

function shuffleIds(ids: string[]): string[] {
  return cryptoShuffle(ids);
}

function nextIntervalLabel(box: number, rating: 1 | 2 | 3 | 4, mode: StudyAlgo): string {
  if (mode === 'cram') {
    return rating === 1 ? 'repeat soon' : 'covered';
  }
  if (rating === 1) return 'repeat soon';
  if (rating === 2) return '12 hours';
  if (rating === 3) {
    const nb = Math.min(5, box + 1);
    const d = [1, 2, 4, 8, 16][nb - 1] || 2;
    return `${d} day${d === 1 ? '' : 's'}`;
  }
  const nb = Math.min(5, box + 2);
  const d = [2, 4, 7, 14, 30][nb - 1] || 7;
  return `${d} days`;
}

export function FlashcardsView({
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
  externalDeckLaunch,
  onConsumeExternalDeckLaunch,
  onLaunchProgressive,
  onLaunchLiveArena,
  embedded = false,
  isActiveTab = true,
  onNavigate,
}: FlashcardsViewProps) {
  const [screen, setScreen] = useState<ViewScreen>('setup');

  // Setup filters & study options
  const [selectedTopicFilter, setSelectedTopicFilter] = useState<string>('ALL');
  const [selectedSections, setSelectedSections] = useState<string[]>([]);
  const [studyAlgo, setStudyAlgo] = useState<StudyAlgo>('smart');
  const [sessionLimit, setSessionLimit] = useState<number>(0); // 0 = All
  const [selectedCategories, setSelectedCategories] = useState<CardCategory[]>([]);
  const [optShuffle, setOptShuffle] = useState<boolean>(true);
  const [optReverse, setOptReverse] = useState<boolean>(false);
  const [optCloze, setOptCloze] = useState<boolean>(false);
  const [optTypeFirst, setOptTypeFirst] = useState<boolean>(false);
  const [optStarredOnly, setOptStarredOnly] = useState<boolean>(false);
  const [optWeakOnly, setOptWeakOnly] = useState<boolean>(false);
  const [optionsOpen, setOptionsOpen] = useState<boolean>(true);

  // Active player state
  const [queue, setQueue] = useState<string[]>([]);
  const [totalInRound, setTotalInRound] = useState<number>(0);
  const [doneCount, setDoneCount] = useState<number>(0);
  const [goodCount, setGoodCount] = useState<number>(0);
  const [easyCount, setEasyCount] = useState<number>(0);
  const [againIds, setAgainIds] = useState<string[]>([]);
  const [flipped, setFlipped] = useState<boolean>(false);
  const [seenAnswer, setSeenAnswer] = useState<boolean>(false);
  const [showHint, setShowHint] = useState<boolean>(false);
  const [typedAnswer, setTypedAnswer] = useState<string>('');
  const [writtenSnapshot, setWrittenSnapshot] = useState<string>('');
  const [typedCorrect, setTypedCorrect] = useState<boolean | null>(null);
  const [typedChecking, setTypedChecking] = useState<boolean>(false);
  const [typedReason, setTypedReason] = useState<string | null>(null);
  const gradeSeqRef = useRef<number>(0);
  const stepTimerRef = useRef<number | null>(null);
  const ratingInFlightRef = useRef<boolean>(false);
  const retryCountsRef = useRef<Map<string, number>>(new Map());
  const [animPhase, setAnimPhase] = useState<'in' | 'in-l' | 'in-r' | 'out-l' | 'out-r' | 'idle'>('in');
  const [busy, setBusy] = useState<boolean>(false);

  useEffect(() => {
    return () => {
      if (stepTimerRef.current !== null) {
        window.clearTimeout(stepTimerRef.current);
      }
    };
  }, []);
  const [menuOpen, setMenuOpen] = useState<boolean>(false);
  const [shuffleToast, setShuffleToast] = useState<boolean>(false);
  const [hasPausedSession, setHasPausedSession] = useState<boolean>(false);

  // Quick edit card modal inside player or manage
  const [editModalCardId, setEditModalCardId] = useState<string | null>(null);
  const [editQ, setEditQ] = useState<string>('');
  const [editA, setEditA] = useState<string>('');
  const [editTopicId, setEditTopicId] = useState<string>('');
  const [editSectionName, setEditSectionName] = useState<string>('');

  // Manage / Add form state (standalone decks by default; Study Notes link is optional)
  const [manageSubTab, setManageSubTab] = useState<'browse' | 'add'>('browse');
  const [manageLayout, setManageLayout] = useState<'grouped' | 'flat'>('grouped');
  const [manageSort, setManageSort] = useState<'orig' | 'box-asc' | 'box-desc' | 'due' | 'az'>('orig');
  const [manageSectionFilter, setManageSectionFilter] = useState<string>('ALL');
  const [collapsedManageGroups, setCollapsedManageGroups] = useState<Set<string>>(new Set());
  const [selectedManageIds, setSelectedManageIds] = useState<Set<string>>(new Set());
  const [confirmBulkDelete, setConfirmBulkDelete] = useState<boolean>(false);
  const [renamingSectionKey, setRenamingSectionKey] = useState<string | null>(null);
  const [renameSectionDraft, setRenameSectionDraft] = useState<string>('');
  const [addSubjectId, setAddSubjectId] = useState<string>('');
  const [newTopicId, setNewTopicId] = useState<string>(''); // '' = Separate from Study Notes (default)
  const [newQ, setNewQ] = useState('');
  const [newA, setNewA] = useState('');
  const [newSec, setNewSec] = useState('Core Deck');
  const [quickBatchRaw, setQuickBatchRaw] = useState('');
  const [manageSearch, setManageSearch] = useState('');
  const [manageTopicFilter, setManageTopicFilter] = useState<string>('ALL');
  const [manageFilter, setManageFilter] = useState<'all' | 'due' | 'weak' | 'mid' | 'flagged' | 'mastered'>('all');
  const [moveTargetSubjectId, setMoveTargetSubjectId] = useState<string>('__keep__');
  const [moveTargetTopicId, setMoveTargetTopicId] = useState<string>('__keep__');
  const [moveTargetSection, setMoveTargetSection] = useState<string>('');
  const [moveFeedback, setMoveFeedback] = useState<string | null>(null);
  const [deckPublishBusyKey, setDeckPublishBusyKey] = useState<string | null>(null);
  const [deckPublishNotice, setDeckPublishNotice] = useState<{
    ok: boolean;
    text: string;
  } | null>(null);

  // Folder / Deck Group management state (inline creation & drag-and-drop)
  const [inlineNewFolderOpen, setInlineNewFolderOpen] = useState<boolean>(false);
  const [inlineNewFolderName, setInlineNewFolderName] = useState<string>('');
  const [inlineNewFolderSubjectId, setInlineNewFolderSubjectId] = useState<string>('');
  const [quickMoveDeckKey, setQuickMoveDeckKey] = useState<string | null>(null);
  const [manageFolderFilter, setManageFolderFilter] = useState<string>('ALL');
  const [expandedSetupFolders, setExpandedSetupFolders] = useState<Set<string>>(() => new Set());
  const [collapsedManageFolders, setCollapsedManageFolders] = useState<Set<string>>(() => new Set());
  const [renamingFolderId, setRenamingFolderId] = useState<string | null>(null);
  const [renameFolderDraft, setRenameFolderDraft] = useState<string>('');

  // Flashcards Subject directory create / rename state
  const [showNewSubjectModal, setShowNewSubjectModal] = useState(false);
  const [newSubjectNameDraft, setNewSubjectNameDraft] = useState('');
  const [renamingSubjectId, setRenamingSubjectId] = useState<string | null>(null);
  const [renameSubjectDraft, setRenameSubjectDraft] = useState('');

  // Minimal Edit Rollout + Merge Decks + Copy From Deck + Right-click Drag Select
  const [manageEditOpen, setManageEditOpen] = useState<boolean>(false);
  const [manageOrganizeOpen, setManageOrganizeOpen] = useState<boolean>(false);
  const [mergeModalOpen, setMergeModalOpen] = useState<boolean>(false);
  const [mergeSelectedDeckKeys, setMergeSelectedDeckKeys] = useState<Set<string>>(new Set());
  const [mergeTargetSubjectId, setMergeTargetSubjectId] = useState<string>('');
  const [mergeTargetDeckName, setMergeTargetDeckName] = useState<string>('');

  const [copyModalOpen, setCopyModalOpen] = useState<boolean>(false);
  const [copySourceDeckKey, setCopySourceDeckKey] = useState<string>('');
  const [copySelectedCardIds, setCopySelectedCardIds] = useState<Set<string>>(new Set());
  const [copySearch, setCopySearch] = useState<string>('');
  const [copyTargetSubjectId, setCopyTargetSubjectId] = useState<string>('');
  const [copyTargetDeckName, setCopyTargetDeckName] = useState<string>('');

  const dragSelectRef = useRef<{
    active: boolean;
    anchorId: string | null;
    dragged: boolean;
    mode: 'select' | 'deselect';
    preSelection: Set<string>;
    justDragged: boolean;
    startX: number;
    startY: number;
  }>({
    active: false,
    anchorId: null,
    dragged: false,
    mode: 'select',
    preSelection: new Set(),
    justDragged: false,
    startX: 0,
    startY: 0,
  });

  useEffect(() => {
    const applyDragRange = (targetId: string) => {
      const ds = dragSelectRef.current;
      if (!ds.anchorId) return;
      const nodes = Array.from(document.querySelectorAll<HTMLElement>('[data-fc-card-id]'));
      const orderedIds = nodes
        .map((n) => n.getAttribute('data-fc-card-id') || '')
        .filter(Boolean);
      const startIdx = orderedIds.indexOf(ds.anchorId);
      const endIdx = orderedIds.indexOf(targetId);
      if (startIdx === -1 || endIdx === -1) return;
      const lo = Math.min(startIdx, endIdx);
      const hi = Math.max(startIdx, endIdx);
      const next = new Set(ds.preSelection);
      for (let i = lo; i <= hi; i++) {
        if (ds.mode === 'select') next.add(orderedIds[i]);
        else next.delete(orderedIds[i]);
      }
      setSelectedManageIds(next);
    };

    const handlePointerMove = (e: PointerEvent) => {
      const ds = dragSelectRef.current;
      if (!ds.active || !ds.anchorId) return;
      const movedDist = Math.hypot(e.clientX - ds.startX, e.clientY - ds.startY);
      const elUnder = document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null;
      const rowEl = elUnder?.closest('[data-fc-card-id]') as HTMLElement | null;
      const hoverId = rowEl?.getAttribute('data-fc-card-id') || null;

      if (!ds.dragged) {
        if (movedDist < 5 && (!hoverId || hoverId === ds.anchorId)) return;
        ds.dragged = true;
        ds.justDragged = true;
        window.getSelection()?.removeAllRanges();
        applyDragRange(hoverId || ds.anchorId);
      } else if (hoverId) {
        applyDragRange(hoverId);
      }
    };

    const endLeftDrag = () => {
      const ds = dragSelectRef.current;
      if (!ds.active) return;
      const didDrag = ds.dragged;
      ds.active = false;
      ds.anchorId = null;
      ds.dragged = false;
      if (didDrag) {
        window.setTimeout(() => {
          dragSelectRef.current.justDragged = false;
        }, 120);
      }
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', endLeftDrag);
    window.addEventListener('pointercancel', endLeftDrag);
    window.addEventListener('blur', endLeftDrag);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', endLeftDrag);
      window.removeEventListener('pointercancel', endLeftDrag);
      window.removeEventListener('blur', endLeftDrag);
    };
  }, []);

  // Unselect all selected cards when user presses anywhere else on the screen
  useEffect(() => {
    if (screen !== 'manage' || selectedManageIds.size === 0) return;
    const handleScreenPress = (e: MouseEvent) => {
      if (dragSelectRef.current.justDragged) return;
      const el = e.target as HTMLElement | null;
      if (!el) return;
      if (
        el.closest(
          '[data-fc-keep-selection="true"], [data-fc-card-checkbox="true"], [role="dialog"], button, a, input, select, textarea, label'
        )
      ) {
        return;
      }
      setSelectedManageIds(new Set());
      setConfirmBulkDelete(false);
    };
    window.addEventListener('click', handleScreenPress);
    return () => window.removeEventListener('click', handleScreenPress);
  }, [screen, selectedManageIds.size]);

  const menuRef = useRef<HTMLDivElement | null>(null);
  const prevSubjectIdRef = useRef<string>(selectedSubjectId);
  const skipNextAutoClearRef = useRef<boolean>(false);
  const prevResetSubjectRef = useRef<string>(selectedSubjectId);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const pointerStartRef = useRef<{ x: number; y: number } | null>(null);
  const swipeLockRef = useRef<boolean>(false);

  const cardById = useMemo(
    () => new Map(workspace.flashcards.map((c) => [c.id, c])),
    [workspace.flashcards]
  );

  const subjById = useMemo(
    () => new Map(workspace.subjects.map((s) => [s.id, s])),
    [workspace.subjects]
  );

  const topicById = useMemo(
    () => new Map(workspace.topics.map((t) => [t.id, t])),
    [workspace.topics]
  );

  const sortedSubjects = useMemo(
    () => [...workspace.subjects].sort((a, b) => a.name.localeCompare(b.name)),
    [workspace.subjects]
  );

  // Resolve a single dedicated subject (or explicit Uncategorized scope)
  const effectiveSubjectId = useMemo(() => {
    if (selectedSubjectId === UNCATEGORIZED_SUBJECT_ID) {
      return UNCATEGORIZED_SUBJECT_ID;
    }
    if (selectedSubjectId && selectedSubjectId !== 'ALL' && subjById.has(selectedSubjectId)) {
      return selectedSubjectId;
    }
    const withCards = sortedSubjects.find((s) =>
      workspace.flashcards.some((c) => c.subjectId === s.id)
    );
    if (withCards) return withCards.id;
    if (sortedSubjects[0]) return sortedSubjects[0].id;
    if (workspace.flashcards.some((c) => !(c.subjectId || '').trim())) {
      return UNCATEGORIZED_SUBJECT_ID;
    }
    return '';
  }, [selectedSubjectId, subjById, sortedSubjects, workspace.flashcards]);

  const isUncategorizedActive = isUncategorizedSubjectId(effectiveSubjectId);

  const activeSubjectObj = useMemo(() => {
    if (isUncategorizedActive) {
      return {
        id: UNCATEGORIZED_SUBJECT_ID,
        name: UNCATEGORIZED_SUBJECT_LABEL,
        examBoard: '',
        color: '#64748B',
        examDate: '',
        weight: 1,
        createdAt: '',
      };
    }
    return effectiveSubjectId ? subjById.get(effectiveSubjectId) : undefined;
  }, [isUncategorizedActive, effectiveSubjectId, subjById]);

  useEffect(() => {
    if (effectiveSubjectId && selectedSubjectId !== effectiveSubjectId) {
      onSelectSubjectId(effectiveSubjectId);
    }
  }, [effectiveSubjectId, selectedSubjectId, onSelectSubjectId]);

  const handleCreateFlashcardSubject = (e?: FormEvent) => {
    if (e) e.preventDefault();
    const clean = newSubjectNameDraft.trim();
    if (!clean) return;
    const existing = workspace.subjects.find((s) => s.name.toLowerCase() === clean.toLowerCase());
    if (existing) {
      onSelectSubjectId(existing.id);
      setNewSubjectNameDraft('');
      setShowNewSubjectModal(false);
      return;
    }
    const newId = makeId('subj');
    const color = SUBJECT_PALETTE[workspace.subjects.length % SUBJECT_PALETTE.length];
    const nowIso = new Date().toISOString();
    onUpdateWorkspace((prev) => ({
      ...prev,
      subjects: [
        ...prev.subjects,
        {
          id: newId,
          name: clean,
          examBoard: 'Revision',
          color,
          examDate: '',
          weight: 2,
          createdAt: nowIso,
        },
      ],
      updatedAt: nowIso,
    }));
    onSelectSubjectId(newId);
    setNewSubjectNameDraft('');
    setShowNewSubjectModal(false);
    setMoveFeedback(`Created subject "${clean}".`);
  };

  const handleRenameFlashcardSubject = (subjectId: string, nextNameRaw: string) => {
    const clean = nextNameRaw.trim();
    if (!clean) {
      setRenamingSubjectId(null);
      return;
    }
    onUpdateWorkspace((prev) => ({
      ...prev,
      subjects: prev.subjects.map((s) => (s.id === subjectId ? { ...s, name: clean } : s)),
      updatedAt: new Date().toISOString(),
    }));
    setRenamingSubjectId(null);
    setRenameSubjectDraft('');
    setMoveFeedback(`Renamed subject to "${clean}".`);
  };

  const handleDeleteEmptyFlashcardSubject = (subjectId: string, subjectName: string) => {
    const hasCards = workspace.flashcards.some((c) => c.subjectId === subjectId);
    const hasFolders = (workspace.deckGroups || []).some((g) => g.subjectId === subjectId);
    const hasTopics = workspace.topics.some((t) => t.subjectId === subjectId);
    if (hasCards || hasFolders || hasTopics) return;
    onUpdateWorkspace((prev) => ({
      ...prev,
      subjects: prev.subjects.filter((s) => s.id !== subjectId),
      updatedAt: new Date().toISOString(),
    }));
    if (effectiveSubjectId === subjectId) {
      const next = sortedSubjects.find((s) => s.id !== subjectId);
      if (next) onSelectSubjectId(next.id);
    }
    setMoveFeedback(`Removed empty subject "${subjectName}".`);
  };

  const subjectCards = useMemo(() => {
    if (!effectiveSubjectId) return [];
    if (isUncategorizedActive) {
      return workspace.flashcards.filter((c) => !(c.subjectId || '').trim());
    }
    return workspace.flashcards.filter((c) => c.subjectId === effectiveSubjectId);
  }, [workspace.flashcards, effectiveSubjectId, isUncategorizedActive]);

  const subjectTopicsList = useMemo(() => {
    if (!effectiveSubjectId || isUncategorizedActive) return [];
    return workspace.topics.filter((t) => t.subjectId === effectiveSubjectId);
  }, [workspace.topics, effectiveSubjectId, isUncategorizedActive]);

  const addSubjectTopicsList = useMemo(() => {
    const activeAddSubj = effectiveSubjectId || addSubjectId || workspace.subjects[0]?.id || '';
    if (!activeAddSubj || isUncategorizedSubjectId(activeAddSubj)) return [];
    return workspace.topics.filter((t) => t.subjectId === activeAddSubj);
  }, [workspace.topics, workspace.subjects, effectiveSubjectId, addSubjectId]);

  const subjectDeckSuggestions = useMemo(() => {
    const activeSubj = effectiveSubjectId || addSubjectId || '';
    const isUncat = isUncategorizedSubjectId(activeSubj);
    const set = new Set<string>();
    workspace.flashcards.forEach((c) => {
      if (isUncat) {
        if ((c.subjectId || '').trim()) return;
      } else if (activeSubj && c.subjectId !== activeSubj) {
        return;
      }
      const sec = (c.sectionName || '').trim();
      if (sec) set.add(sec);
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [workspace.flashcards, effectiveSubjectId, addSubjectId]);

  const activeSubjectDeckGroups = useMemo(() => {
    const all = workspace.deckGroups || [];
    if (!effectiveSubjectId) return [];
    if (isUncategorizedActive) {
      return all.filter((g) => !(g.subjectId || '').trim());
    }
    return all.filter((g) => g.subjectId === effectiveSubjectId);
  }, [workspace.deckGroups, effectiveSubjectId, isUncategorizedActive]);

  const handleOpenCreateFolder = (presetSubjectId?: string) => {
    const sId =
      presetSubjectId ||
      effectiveSubjectId ||
      (selectedSubjectId && selectedSubjectId !== 'ALL'
        ? selectedSubjectId
        : workspace.subjects[0]?.id || '');
    setInlineNewFolderSubjectId(sId);
    setInlineNewFolderName('');
    setInlineNewFolderOpen(true);
  };

  const handleQuickCreateFolder = (e: FormEvent) => {
    e.preventDefault();
    const cleanName = inlineNewFolderName.trim();
    const rawTargetSubjId =
      inlineNewFolderSubjectId ||
      effectiveSubjectId ||
      (selectedSubjectId && selectedSubjectId !== 'ALL'
        ? selectedSubjectId
        : workspace.subjects[0]?.id || '');
    if (!cleanName || !rawTargetSubjId) return;
    const targetSubjId = isUncategorizedSubjectId(rawTargetSubjId) ? '' : rawTargetSubjId;

    const newId = makeId('grp');
    onUpdateWorkspace((prev) => ({
      ...prev,
      deckGroups: [
        ...(prev.deckGroups || []),
        {
          id: newId,
          name: cleanName,
          subjectId: targetSubjId,
          sectionNames: [],
          createdAt: new Date().toISOString(),
        },
      ],
      updatedAt: new Date().toISOString(),
    }));

    setExpandedSetupFolders((prev) => {
      const next = new Set(prev);
      next.add(newId);
      return next;
    });
    setInlineNewFolderOpen(false);
    setInlineNewFolderName('');
    setMoveFeedback(`Created folder "${cleanName}". Drag decks into it anytime.`);
  };

  const handleRenameFolder = (folderId: string, nextName: string) => {
    const clean = nextName.trim();
    if (!clean) {
      setRenamingFolderId(null);
      return;
    }
    onUpdateWorkspace((prev) => ({
      ...prev,
      deckGroups: (prev.deckGroups || []).map((g) =>
        g.id === folderId ? { ...g, name: clean } : g
      ),
      updatedAt: new Date().toISOString(),
    }));
    setRenamingFolderId(null);
    setRenameFolderDraft('');
    setMoveFeedback(`Renamed folder to "${clean}".`);
  };

  const handleSetFolderLinkedTopic = (folderId: string, topicId: string) => {
    const targetFolder = (workspace.deckGroups || []).find((g) => g.id === folderId);
    const topicName = topicId ? topicById.get(topicId)?.name || 'Study Note' : '';
    onUpdateWorkspace((prev) => {
      const grp = (prev.deckGroups || []).find((g) => g.id === folderId);
      if (!grp) return prev;
      const prevIds = new Set(grp.linkedTopicIds || []);
      const secSet = new Set(grp.sectionNames);
      const nextGroups = (prev.deckGroups || []).map((g) => {
        if (g.id !== folderId) return g;
        return { ...g, linkedTopicIds: topicId ? [topicId] : [] };
      });
      const updatedCards = prev.flashcards.map((c) => {
        if (c.subjectId !== grp.subjectId) return c;
        const sec = (c.sectionName || 'Core Deck').trim() || 'Core Deck';
        if (!secSet.has(sec)) return c;
        if (topicId) return { ...c, topicId };
        return c.topicId && prevIds.has(c.topicId) ? { ...c, topicId: undefined } : c;
      });
      return {
        ...prev,
        deckGroups: nextGroups,
        flashcards: updatedCards,
        updatedAt: new Date().toISOString(),
      };
    });
    if (targetFolder) {
      setMoveFeedback(
        topicId
          ? `Linked folder "${targetFolder.name}" to note "${topicName}".`
          : `Unlinked Study Notes from folder "${targetFolder.name}".`
      );
    }
  };

  const handleDeleteDeckFolder = (folderId: string) => {
    onUpdateWorkspace((prev) => ({
      ...prev,
      deckGroups: (prev.deckGroups || []).filter((g) => g.id !== folderId),
      updatedAt: new Date().toISOString(),
    }));
    if (manageFolderFilter === folderId) setManageFolderFilter('ALL');
    setMoveFeedback('Folder removed (cards and decks remain safe).');
  };

  const handleMoveDeckToFolder = (
    subjectId: string,
    deckName: string,
    targetFolderId: string | null,
    sourceSubjectId?: string
  ) => {
    const cleanDeck = (deckName || '').trim() || 'Core Deck';
    const deckKey = normDeckName(cleanDeck);
    const fromSubjectId = sourceSubjectId || subjectId;
    const isCrossSubject = Boolean(fromSubjectId && subjectId && fromSubjectId !== subjectId);
    const targetFolder = targetFolderId
      ? (workspace.deckGroups || []).find((g) => g.id === targetFolderId)
      : null;
    onUpdateWorkspace((prev) => ({
      ...prev,
      ...(isCrossSubject
        ? {
            flashcards: prev.flashcards.map((c) => {
              const sec = (c.sectionName || 'Core Deck').trim() || 'Core Deck';
              if (c.subjectId === fromSubjectId && normDeckName(sec) === deckKey) {
                const { topicId: _dropTopic, ...rest } = c;
                return { ...rest, subjectId };
              }
              return c;
            }),
          }
        : {}),
      deckGroups: (prev.deckGroups || []).map((g) => {
        if (g.subjectId !== subjectId && (!isCrossSubject || g.subjectId !== fromSubjectId)) {
          return g;
        }
        const without = g.sectionNames.filter((s) => normDeckName(s) !== deckKey);
        if (g.subjectId === subjectId && targetFolderId && g.id === targetFolderId) {
          return { ...g, sectionNames: [...without, cleanDeck] };
        }
        return without.length === g.sectionNames.length ? g : { ...g, sectionNames: without };
      }),
      updatedAt: new Date().toISOString(),
    }));
    if (isCrossSubject) {
      setSelectedSections((prev) => prev.filter((k) => !k.startsWith(`${fromSubjectId}::`)));
    }
    setMoveFeedback(
      targetFolder
        ? `Moved deck "${cleanDeck}" into folder "${targetFolder.name}".`
        : `Removed deck "${cleanDeck}" from folders.`
    );
  };

  const [fcSidebarCollapsed, setFcSidebarCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('studydeck_flashcards_sidebar_collapsed') === '1';
    } catch {
      return false;
    }
  });
  const toggleFcSidebar = () => {
    setFcSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('studydeck_flashcards_sidebar_collapsed', next ? '1' : '0');
      } catch {
        // ignore
      }
      return next;
    });
  };

  const [fcDragItem, setFcDragItem] = useState<FcDragItem | null>(null);
  const fcDragItemRef = useRef<FcDragItem | null>(null);
  const fcDragRafRef = useRef<number | null>(null);
  const [fcDropTarget, setFcDropTarget] = useState<string | null>(null);

  useEffect(() => {
    return () => {
      if (fcDragRafRef.current !== null) {
        cancelAnimationFrame(fcDragRafRef.current);
      }
    };
  }, []);

  const startFcDrag = (e: DragEvent<HTMLElement>, item: FcDragItem, label: string) => {
    if (fcDragRafRef.current !== null) {
      cancelAnimationFrame(fcDragRafRef.current);
      fcDragRafRef.current = null;
    }
    fcDragItemRef.current = item;
    e.dataTransfer.effectAllowed = 'move';
    try {
      e.dataTransfer.setData(FC_DRAG_MIME, JSON.stringify(item));
    } catch {
      // Ignore browsers/iframes restricting custom MIME types
    }
    e.dataTransfer.setData('text/plain', label);
    fcDragRafRef.current = requestAnimationFrame(() => {
      fcDragRafRef.current = null;
      if (fcDragItemRef.current === item) {
        setFcDragItem(item);
      }
    });
  };

  const readFcDragItem = (e: DragEvent<HTMLElement>): FcDragItem | null => {
    if (fcDragItemRef.current) return fcDragItemRef.current;
    try {
      const raw = e.dataTransfer.getData(FC_DRAG_MIME);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<FcDragItem>;
        if (
          parsed.type === 'deck' &&
          typeof parsed.subjectId === 'string' &&
          typeof parsed.deckName === 'string'
        ) {
          return {
            type: 'deck',
            subjectId: parsed.subjectId,
            deckName: parsed.deckName,
            ...(Array.isArray(parsed.cardIds) ? { cardIds: parsed.cardIds } : {}),
            ...(typeof parsed.sourceMcqDeckId === 'string'
              ? { sourceMcqDeckId: parsed.sourceMcqDeckId }
              : {}),
          };
        }
        if (
          parsed.type === 'folder' &&
          typeof parsed.folderId === 'string' &&
          typeof parsed.subjectId === 'string'
        ) {
          return { type: 'folder', folderId: parsed.folderId, subjectId: parsed.subjectId };
        }
      }
    } catch {
      // Ignore inaccessible or malformed drag data
    }
    return fcDragItem;
  };

  const hasFcDrag = (e: DragEvent<HTMLElement>): boolean => {
    if (fcDragItemRef.current || fcDragItem) return true;
    try {
      return Array.from(e.dataTransfer.types || []).includes(FC_DRAG_MIME);
    } catch {
      return false;
    }
  };

  const clearFcDrag = () => {
    if (fcDragRafRef.current !== null) {
      cancelAnimationFrame(fcDragRafRef.current);
      fcDragRafRef.current = null;
    }
    fcDragItemRef.current = null;
    setFcDragItem(null);
    setFcDropTarget(null);
  };

  const handleMoveDeckToSubject = (
    sourceSubjectId: string,
    deckName: string,
    targetSubjectId: string,
    opts?: { cardIds?: string[]; sourceMcqDeckId?: string }
  ) => {
    if (!targetSubjectId || sourceSubjectId === targetSubjectId) return;
    const deckKey = normDeckName((deckName || '').trim() || 'Core Deck');
    const explicitCardIds =
      opts?.cardIds && opts.cardIds.length > 0 ? new Set(opts.cardIds) : null;
    const explicitSourceDeckId = opts?.sourceMcqDeckId?.trim() || undefined;
    const targetSubj = subjById.get(targetSubjectId);
    onUpdateWorkspace((prev) => ({
      ...prev,
      flashcards: prev.flashcards.map((c) => {
        const matchesExplicit = explicitCardIds
          ? explicitCardIds.has(c.id)
          : explicitSourceDeckId
          ? c.sourceMcqDeckId === explicitSourceDeckId
          : c.subjectId === sourceSubjectId &&
            normDeckName((c.sectionName || 'Core Deck').trim() || 'Core Deck') === deckKey;
        if (matchesExplicit) {
          const { topicId: _dropTopic, ...rest } = c;
          return { ...rest, subjectId: targetSubjectId };
        }
        return c;
      }),
      deckGroups: (prev.deckGroups || []).map((g) =>
        g.subjectId === sourceSubjectId && !explicitSourceDeckId
          ? { ...g, sectionNames: g.sectionNames.filter((s) => normDeckName(s) !== deckKey) }
          : g
      ),
      updatedAt: new Date().toISOString(),
    }));
    setSelectedSections((prev) => prev.filter((k) => !k.startsWith(`${sourceSubjectId}::`)));
    setMoveFeedback(`Moved deck "${deckName}" to ${targetSubj?.name || 'subject'}.`);
  };

  const handleMoveFolderToSubject = (folderId: string, targetSubjectId: string) => {
    const folder = (workspace.deckGroups || []).find((g) => g.id === folderId);
    if (!folder || !targetSubjectId || folder.subjectId === targetSubjectId) return;
    const targetSubj = subjById.get(targetSubjectId);
    const memberSet = new Set(folder.sectionNames.map((n) => normDeckName(n)).filter(Boolean));
    onUpdateWorkspace((prev) => ({
      ...prev,
      flashcards: prev.flashcards.map((c) => {
        const sec = (c.sectionName || 'Core Deck').trim() || 'Core Deck';
        if (c.subjectId === folder.subjectId && memberSet.has(normDeckName(sec))) {
          const { topicId: _dropTopic, ...rest } = c;
          return { ...rest, subjectId: targetSubjectId };
        }
        return c;
      }),
      deckGroups: (prev.deckGroups || []).map((g) => {
        if (g.id === folderId) {
          return { ...g, subjectId: targetSubjectId, linkedTopicIds: [] };
        }
        if (g.subjectId === folder.subjectId) {
          return {
            ...g,
            sectionNames: g.sectionNames.filter((s) => !memberSet.has(normDeckName(s))),
          };
        }
        return g;
      }),
      updatedAt: new Date().toISOString(),
    }));
    setSelectedSections([]);
    setMoveFeedback(`Moved folder "${folder.name}" to ${targetSubj?.name || 'subject'}.`);
  };

  const handleReorderDeckFolder = (sourceFolderId: string, targetFolderId: string) => {
    if (!sourceFolderId || !targetFolderId || sourceFolderId === targetFolderId) return;
    onUpdateWorkspace((prev) => {
      const list = [...(prev.deckGroups || [])];
      const fromIdx = list.findIndex((g) => g.id === sourceFolderId);
      const toIdx = list.findIndex((g) => g.id === targetFolderId);
      if (fromIdx === -1 || toIdx === -1) return prev;
      const [moved] = list.splice(fromIdx, 1);
      list.splice(toIdx, 0, moved);
      return {
        ...prev,
        deckGroups: list,
        updatedAt: new Date().toISOString(),
      };
    });
  };

  // Reset filters only when dedicated subject changes
  useEffect(() => {
    const subjectChanged = prevResetSubjectRef.current !== effectiveSubjectId;
    prevResetSubjectRef.current = effectiveSubjectId;
    if (subjectChanged) {
      if (!launchTopicFilter?.topicId) {
        setSelectedTopicFilter('ALL');
      }
      setManageTopicFilter('ALL');
      setManageSectionFilter('ALL');
      setManageFolderFilter('ALL');
      setSelectedManageIds(new Set());
      setConfirmBulkDelete(false);
      setMoveFeedback(null);
      setNewTopicId('');
      setMoveTargetTopicId('__keep__');
      setMoveTargetSubjectId('__keep__');
    }
    if (effectiveSubjectId) {
      setAddSubjectId(effectiveSubjectId);
    } else if (!addSubjectId || !workspace.subjects.some((s) => s.id === addSubjectId)) {
      setAddSubjectId(workspace.subjects[0]?.id || '');
    }
  }, [effectiveSubjectId, workspace.subjects, addSubjectId, launchTopicFilter]);

  // Ensure optional newTopicId stays valid for chosen subject, defaulting to '' (unlinked)
  useEffect(() => {
    if (newTopicId && !addSubjectTopicsList.some((t) => t.id === newTopicId)) {
      setNewTopicId('');
    }
  }, [addSubjectTopicsList, newTopicId]);

  const folderLinkedTopicsByDeckKey = useMemo(() => {
    const map = new Map<string, Set<string>>();
    (workspace.deckGroups || []).forEach((g) => {
      if (!g.linkedTopicIds || g.linkedTopicIds.length === 0) return;
      g.sectionNames.forEach((secName) => {
        const key = `${g.subjectId}:::${secName}`;
        let set = map.get(key);
        if (!set) {
          set = new Set<string>();
          map.set(key, set);
        }
        g.linkedTopicIds!.forEach((tid) => set!.add(tid));
      });
    });
    return map;
  }, [workspace.deckGroups]);

  const cardEffectiveTopicIds = useCallback(
    (card: StudyFlashcard): string[] => {
      const ids = new Set<string>();
      if (card.topicId && topicById.has(card.topicId)) {
        ids.add(card.topicId);
      }
      const secName = (card.sectionName || 'Core Deck').trim() || 'Core Deck';
      const folderSet = folderLinkedTopicsByDeckKey.get(`${card.subjectId}:::${secName}`);
      if (folderSet) {
        folderSet.forEach((tid) => {
          if (topicById.has(tid)) ids.add(tid);
        });
      }
      return Array.from(ids);
    },
    [topicById, folderLinkedTopicsByDeckKey]
  );

  const linkedTopicsSummary = useMemo(() => {
    const counts = new Map<string, number>();
    let unlinkedCount = 0;
    for (const c of subjectCards) {
      const effIds = cardEffectiveTopicIds(c);
      if (effIds.length > 0) {
        effIds.forEach((tid) => counts.set(tid, (counts.get(tid) || 0) + 1));
      } else {
        unlinkedCount += 1;
      }
    }
    const items = subjectTopicsList
      .map((t) => ({
        topicId: t.id,
        topicName: t.name,
        subjectName: subjById.get(t.subjectId)?.name || 'General',
        color: subjById.get(t.subjectId)?.color || '#2F5F8A',
        count: counts.get(t.id) || 0,
      }))
      .filter((x) => x.count > 0);
    return { items, unlinkedCount };
  }, [subjectCards, subjectTopicsList, subjById, cardEffectiveTopicIds]);

  const topicFilteredCards = useMemo(() => {
    if (selectedTopicFilter === 'ALL') return subjectCards;
    if (selectedTopicFilter === '__unlinked__') {
      return subjectCards.filter((c) => cardEffectiveTopicIds(c).length === 0);
    }
    return subjectCards.filter((c) => cardEffectiveTopicIds(c).includes(selectedTopicFilter));
  }, [subjectCards, selectedTopicFilter, cardEffectiveTopicIds]);

  const sectionBuckets = useMemo(() => {
    const map = new Map<
      string,
      {
        key: string;
        name: string;
        subjectId: string;
        subjectName: string;
        color: string;
        linkedTopicNames: string[];
        cards: StudyFlashcard[];
      }
    >();

    for (const c of topicFilteredCards) {
      const s = subjById.get(c.subjectId);
      const t = c.topicId ? topicById.get(c.topicId) : undefined;
      const secName = (c.sectionName || 'Core Deck').trim() || 'Core Deck';
      const key = `${c.subjectId}:::${secName}`;
      const existing = map.get(key);
      if (existing) {
        existing.cards.push(c);
        if (t && !existing.linkedTopicNames.includes(t.name)) {
          existing.linkedTopicNames.push(t.name);
        }
      } else {
        map.set(key, {
          key,
          name: secName,
          subjectId: c.subjectId,
          subjectName: s?.name || UNCATEGORIZED_SUBJECT_LABEL,
          color: s?.color || '#64748B',
          linkedTopicNames: t ? [t.name] : [],
          cards: [c],
        });
      }
    }
    return Array.from(map.values()).sort(
      (a, b) => a.subjectName.localeCompare(b.subjectName) || a.name.localeCompare(b.name)
    );
  }, [topicFilteredCards, subjById, topicById]);

  // Start unselected by default and only prune decks that no longer exist
  useEffect(() => {
    const validKeys = new Set(sectionBuckets.map((b) => b.key));
    const subjectChanged = prevSubjectIdRef.current !== effectiveSubjectId;
    prevSubjectIdRef.current = effectiveSubjectId;
    setSelectedSections((prev) => {
      if (subjectChanged) {
        if (skipNextAutoClearRef.current) {
          skipNextAutoClearRef.current = false;
          return prev.filter((k) => validKeys.has(k));
        }
        return [];
      }
      return prev.filter((k) => validKeys.has(k));
    });
  }, [sectionBuckets, effectiveSubjectId]);

  // Base pool of cards matching selected decks + filters
  const basePool = useMemo(() => {
    const selSet = new Set(selectedSections);
    if (selSet.size === 0) return [];
    return topicFilteredCards.filter((c) => {
      const secName = (c.sectionName || 'Core Deck').trim() || 'Core Deck';
      const key = `${c.subjectId}:::${secName}`;
      if (!selSet.has(key)) return false;
      if (optStarredOnly && !c.flagged) return false;
      if (optWeakOnly && c.box > 2) return false;
      if (selectedCategories.length > 0 && !selectedCategories.includes(detectCardCategory(c))) {
        return false;
      }
      return true;
    });
  }, [topicFilteredCards, selectedSections, optStarredOnly, optWeakOnly, selectedCategories]);

  const categoryCounts = useMemo(() => {
    const selSet = new Set(selectedSections);
    const counts: Record<CardCategory, number> = {
      date: 0,
      stat: 0,
      person: 0,
      cause: 0,
      term: 0,
    };
    if (selSet.size === 0) return counts;
    topicFilteredCards.forEach((c) => {
      const secName = (c.sectionName || 'Core Deck').trim() || 'Core Deck';
      const key = `${c.subjectId}:::${secName}`;
      if (!selSet.has(key)) return;
      counts[detectCardCategory(c)] += 1;
    });
    return counts;
  }, [topicFilteredCards, selectedSections]);

  const nowMs = Date.now();
  const duePool = useMemo(() => basePool.filter((c) => c.dueAt <= nowMs), [basePool, nowMs]);
  const effectiveReadyPool = studyAlgo === 'smart' ? duePool : basePool;
  const sessionStartCount =
    sessionLimit > 0 ? Math.min(effectiveReadyPool.length, sessionLimit) : effectiveReadyPool.length;

  const currentCard: StudyFlashcard | null =
    queue.length > 0 ? cardById.get(queue[0]) || null : null;

  const commitFlashcardStudyMinute = useCallback(
    (sessionId: string, minutes: number, meta: { subjectId?: string; note?: string }) => {
      onUpdateWorkspace((prev) =>
        upsertActiveStudyMinute(prev, sessionId, minutes, {
          subjectId: meta.subjectId,
          kind: 'recall',
          note: meta.note,
        })
      );
    },
    [onUpdateWorkspace]
  );

  const studyTracker = useActiveStudyTracker({
    enabled: Boolean(isActiveTab && screen === 'play' && currentCard),
    sessionKey: `fc_${effectiveSubjectId}_${selectedSections.slice().sort().join('|')}`,
    subjectId:
      currentCard?.subjectId ||
      (effectiveSubjectId && effectiveSubjectId !== 'ALL' ? effectiveSubjectId : undefined),
    note: `Flashcards · ${currentCard?.sectionName || activeSubjectObj?.name || 'Study'}`,
    onCommitMinutes: commitFlashcardStudyMinute,
  });

  // Close dropdown menu on outside click or Escape
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  const resetCardFaceForCurrent = useCallback(() => {
    gradeSeqRef.current += 1;
    setFlipped(false);
    setSeenAnswer(false);
    setShowHint(false);
    setTypedAnswer('');
    setWrittenSnapshot('');
    setTypedCorrect(null);
    setTypedChecking(false);
    setTypedReason(null);
  }, []);

  const launchSession = useCallback(
    (cards: StudyFlashcard[]) => {
      if (cards.length === 0) return;
      const seenCardIds = new Set<string>();
      const uniqueCards = cards.filter((c) => {
        if (!c?.id || seenCardIds.has(c.id)) return false;
        seenCardIds.add(c.id);
        return true;
      });
      if (uniqueCards.length === 0) return;
      let ids = uniqueCards.map((c) => c.id);
      if (optShuffle) {
        ids = shuffleIds(ids);
      } else if (studyAlgo === 'smart') {
        const now = Date.now();
        const DAY = 24 * 3600 * 1000;
        const urgencyOf = (c: StudyFlashcard) => {
          const intervalMs = Math.max(DAY * 0.5, (c.intervalDays ?? [0.5, 1, 2, 4, 8][c.box - 1] ?? 1) * DAY);
          const overdueRatio = Math.max(-0.5, (now - c.dueAt) / intervalMs);
          const lapseWeight = (c.lapses || 0) * 1.1;
          const easePenalty = Math.max(0, 2.5 - (c.ease ?? 2.5)) * 1.4;
          const boxWeight = (6 - c.box) * 0.7;
          const flagWeight = c.flagged ? 0.6 : 0;
          return overdueRatio * 2.2 + lapseWeight + easePenalty + boxWeight + flagWeight;
        };
        const sorted = [...uniqueCards].sort((a, b) => urgencyOf(b) - urgencyOf(a));
        ids = sorted.map((c) => c.id);
      }
      if (sessionLimit > 0) {
        ids = ids.slice(0, sessionLimit);
      }
      if (stepTimerRef.current !== null) {
        window.clearTimeout(stepTimerRef.current);
        stepTimerRef.current = null;
      }
      setQueue(ids);
      setTotalInRound(ids.length);
      setDoneCount(0);
      setGoodCount(0);
      setEasyCount(0);
      setAgainIds([]);
      retryCountsRef.current.clear();
      setHasPausedSession(false);
      resetCardFaceForCurrent();
      setAnimPhase('in');
      ratingInFlightRef.current = false;
      setBusy(false);
      setScreen('play');
    },
    [optShuffle, studyAlgo, sessionLimit, resetCardFaceForCurrent]
  );

  // Launch linked flashcards directly when navigated from Notes
  useEffect(() => {
    if (!launchTopicFilter?.topicId) return;
    const tid = launchTopicFilter.topicId;
    const linkedTopicObj = topicById.get(tid);
    const topicSubjId = linkedTopicObj?.subjectId || effectiveSubjectId;
    if (topicSubjId && topicSubjId !== effectiveSubjectId) {
      onSelectSubjectId(topicSubjId);
    }
    setSelectedTopicFilter(tid);
    const matching = workspace.flashcards.filter((c) => {
      if (topicSubjId && c.subjectId !== topicSubjId) {
        return false;
      }
      return cardEffectiveTopicIds(c).includes(tid);
    });
    const keys = Array.from(
      new Set(
        matching.map(
          (c) => `${c.subjectId}:::${(c.sectionName || 'Core Deck').trim() || 'Core Deck'}`
        )
      )
    );
    if (keys.length > 0) {
      if (topicSubjId && topicSubjId !== effectiveSubjectId) {
        skipNextAutoClearRef.current = true;
      }
      setSelectedSections(keys);
    }
    if (launchTopicFilter.autoStart && matching.length > 0) {
      const now = Date.now();
      const due = matching.filter((c) => c.dueAt <= now);
      if (due.length > 0) {
        setStudyAlgo('smart');
        launchSession(due);
      } else {
        setStudyAlgo('cram');
        launchSession(matching);
      }
    } else if (launchTopicFilter.autoStart) {
      setScreen('setup');
    }
    onConsumeLaunchTopic?.();
  }, [
    launchTopicFilter,
    workspace.flashcards,
    topicById,
    effectiveSubjectId,
    onSelectSubjectId,
    cardEffectiveTopicIds,
    launchSession,
    onConsumeLaunchTopic,
  ]);

  // Handle external deep-launch from PracticeView
  useEffect(() => {
    if (!externalDeckLaunch) return;
    if (externalDeckLaunch.subjectId && externalDeckLaunch.subjectId !== effectiveSubjectId) {
      onSelectSubjectId(externalDeckLaunch.subjectId);
    }
    setSelectedTopicFilter('ALL');

    const targetSubjId = externalDeckLaunch.subjectId || effectiveSubjectId;
    const rawCardSubjId = isUncategorizedSubjectId(targetSubjId) ? '' : targetSubjId;
    const rawNames =
      externalDeckLaunch.deckNames && externalDeckLaunch.deckNames.length > 0
        ? externalDeckLaunch.deckNames.map((n) => n.trim()).filter(Boolean)
        : externalDeckLaunch.deckName?.trim()
        ? [externalDeckLaunch.deckName.trim()]
        : [];
    const nameSet = new Set(rawNames);

    if (rawNames.length > 0) {
      if (externalDeckLaunch.subjectId && externalDeckLaunch.subjectId !== effectiveSubjectId) {
        skipNextAutoClearRef.current = true;
      }
      setSelectedSections(rawNames.map((n) => `${rawCardSubjId}:::${n}`));
      if (rawNames.length === 1) {
        setManageSectionFilter(rawNames[0]);
        setNewSec(rawNames[0]);
      } else {
        setManageSectionFilter('ALL');
      }
    } else {
      setManageSectionFilter('ALL');
    }

    if (externalDeckLaunch.manageSubTab) {
      setManageSubTab(externalDeckLaunch.manageSubTab);
    }
    if (targetSubjId) {
      setAddSubjectId(targetSubjId);
    }

    if (externalDeckLaunch.screen === 'play') {
      const explicitCardIdSet =
        externalDeckLaunch.cardIds && externalDeckLaunch.cardIds.length > 0
          ? new Set(externalDeckLaunch.cardIds)
          : null;
      const explicitSourceMcqDeckId = externalDeckLaunch.sourceMcqDeckId?.trim() || undefined;
      const itemNeedle = externalDeckLaunch.initialItemId?.trim() || undefined;

      const matching = explicitCardIdSet
        ? workspace.flashcards.filter((c) => explicitCardIdSet.has(c.id))
        : explicitSourceMcqDeckId
        ? workspace.flashcards.filter((c) => c.sourceMcqDeckId === explicitSourceMcqDeckId)
        : workspace.flashcards.filter(
            (c) =>
              (isUncategorizedSubjectId(targetSubjId)
                ? !(c.subjectId || '').trim()
                : !targetSubjId || c.subjectId === targetSubjId) &&
              (nameSet.size === 0 || nameSet.has((c.sectionName || 'Core Deck').trim() || 'Core Deck'))
          );

      if (itemNeedle) {
        const matchesItem = (c: StudyFlashcard) =>
          c.id === itemNeedle ||
          c.learningItemId === itemNeedle ||
          c.sourceMcqCardId === itemNeedle ||
          `item::${c.learningItemId || ''}` === itemNeedle;
        const targetCard = matching.find(matchesItem);
        if (!targetCard) {
          setMoveFeedback(
            `Could not find flashcard "${itemNeedle}" in this deck. It may have been deleted or moved.`
          );
          setScreen('setup');
        } else {
          const ordered = [targetCard, ...matching.filter((c) => c.id !== targetCard.id)];
          setStudyAlgo('cram');
          launchSession(ordered);
        }
      } else if (matching.length > 0) {
        const now = Date.now();
        const due = matching.filter((c) => c.dueAt <= now);
        if (externalDeckLaunch.algo === 'cram' || due.length === 0) {
          setStudyAlgo('cram');
          launchSession(matching);
        } else {
          setStudyAlgo('smart');
          launchSession(due);
        }
      } else {
        setScreen('setup');
      }
    } else if (externalDeckLaunch.screen) {
      setScreen(externalDeckLaunch.screen);
    } else {
      setScreen('setup');
    }
    onConsumeExternalDeckLaunch?.();
  }, [
    externalDeckLaunch,
    effectiveSubjectId,
    onSelectSubjectId,
    workspace.flashcards,
    launchSession,
    onConsumeExternalDeckLaunch,
  ]);

  const flipCard = useCallback(() => {
    if (screen !== 'play' || busy || !currentCard) return;
    studyTracker.pingActivity();
    setFlipped((prevFlipped) => {
      const next = !prevFlipped;
      if (next && !seenAnswer) {
        setSeenAnswer(true);
        const trimmed = typedAnswer.trim();
        setWrittenSnapshot(trimmed);
        setTypedReason(null);
        if (optTypeFirst && trimmed) {
          const targetAns = optReverse ? currentCard.q : currentCard.a;
          const promptQ = optReverse ? currentCard.a : currentCard.q;
          const activeCloze = !optReverse && optCloze ? buildClozeParts(currentCard.a) : null;
          const blankWords = activeCloze
            ? activeCloze.filter((p) => p.isBlank).map((p) => p.text)
            : [];
          const clozeTarget = blankWords.join(' ');
          const clozeSplitHit =
            blankWords.length > 1 &&
            (() => {
              const userParts = trimmed
                .split(/[\n,;/]+/)
                .map((s) => s.trim())
                .filter(Boolean);
              return (
                userParts.length === blankWords.length &&
                blankWords.every((bw, idx) => smartSemanticFallbackCheck(userParts[idx], bw))
              );
            })();
          const localHit =
            smartSemanticFallbackCheck(trimmed, targetAns) ||
            (clozeTarget.length > 0 && smartSemanticFallbackCheck(trimmed, clozeTarget)) ||
            clozeSplitHit;
          if (localHit) {
            setTypedCorrect(true);
            setTypedChecking(false);
          } else if (getByokConfig()?.apiKey) {
            const seq = ++gradeSeqRef.current;
            setTypedCorrect(null);
            setTypedChecking(true);
            void gradeAnswerViaVercelOrLocal(promptQ, clozeTarget || targetAns, trimmed)
              .then((outcome) => {
                if (gradeSeqRef.current !== seq) return;
                setTypedCorrect(outcome.correct);
                setTypedReason(outcome.reason || null);
                setTypedChecking(false);
              })
              .catch(() => {
                if (gradeSeqRef.current !== seq) return;
                setTypedCorrect(false);
                setTypedChecking(false);
              });
          } else {
            setTypedCorrect(false);
            setTypedChecking(false);
          }
        } else {
          setTypedCorrect(null);
          setTypedChecking(false);
        }
      }
      return next;
    });
  }, [screen, busy, currentCard, seenAnswer, typedAnswer, optTypeFirst, optReverse, optCloze, studyTracker]);

  const stepCard = useCallback(
    (dir: 1 | -1) => {
      if (screen !== 'play' || busy || queue.length < 2) return;
      studyTracker.pingActivity();
      const prefersReduced =
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const applyStep = () => {
        setQueue((prev) => {
          if (prev.length < 2) return prev;
          if (dir > 0) return [...prev.slice(1), prev[0]];
          return [prev[prev.length - 1], ...prev.slice(0, prev.length - 1)];
        });
        resetCardFaceForCurrent();
        setAnimPhase(dir > 0 ? 'in-r' : 'in-l');
        setBusy(false);
      };
      if (prefersReduced) {
        applyStep();
        return;
      }
      setBusy(true);
      setAnimPhase(dir > 0 ? 'out-l' : 'out-r');
      stepTimerRef.current = window.setTimeout(() => {
        stepTimerRef.current = null;
        applyStep();
      }, 165);
    },
    [screen, busy, queue.length, resetCardFaceForCurrent, studyTracker]
  );

  const rateCurrentCard = useCallback(
    (rating: 1 | 2 | 3 | 4) => {
      if (screen !== 'play' || !seenAnswer || busy || ratingInFlightRef.current || !currentCard) {
        return;
      }
      ratingInFlightRef.current = true;
      studyTracker.pingActivity();
      const prefersReduced =
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;

      const updated = applyFlashcardReview(currentCard, rating);
      const subjectName = subjById.get(updated.subjectId)?.name || 'General';
      syncFlashcardReviewToAdaptive(updated, subjectName, rating, {
        prevLastReviewedAt: currentCard.lastReviewedAt,
        prevReps: currentCard.reps,
        prevIntervalDays: currentCard.intervalDays,
        sameSessionRepeat: againIds.includes(currentCard.id),
      });

      onUpdateWorkspace((prev) => ({
        ...prev,
        flashcards: prev.flashcards.map((c) => (c.id === updated.id ? updated : c)),
        updatedAt: new Date().toISOString(),
      }));

      const finishRate = () => {
        const priorRetries = retryCountsRef.current.get(currentCard.id) || 0;
        const rest = queue.slice(1).filter((id) => id !== currentCard.id);
        // Cap "Again" re-queues to at most 1 per card per sitting and never back-to-back on the last card
        const willRequeue = rating === 1 && priorRetries < 1 && rest.length > 0;
        const roundFinished = !willRequeue && rest.length === 0;

        if (willRequeue) {
          retryCountsRef.current.set(currentCard.id, priorRetries + 1);
          const insertIdx = Math.min(3, Math.max(1, rest.length));
          const nextQ = [...rest];
          nextQ.splice(insertIdx, 0, currentCard.id);
          setQueue(nextQ);
        } else {
          setQueue(rest);
        }

        if (rating === 1) {
          setAgainIds((prev) => (prev.includes(currentCard.id) ? prev : [...prev, currentCard.id]));
          if (!willRequeue) {
            setDoneCount((d) => d + 1);
          }
        } else {
          setDoneCount((d) => d + 1);
          if (rating === 4) setEasyCount((e) => e + 1);
          else setGoodCount((g) => g + 1);
        }

        if (roundFinished) {
          setHasPausedSession(false);
          setScreen('summary');
        }

        resetCardFaceForCurrent();
        setAnimPhase(willRequeue ? 'in-r' : 'in');
        ratingInFlightRef.current = false;
        setBusy(false);
      };

      if (prefersReduced) {
        finishRate();
        return;
      }

      setBusy(true);
      setAnimPhase(rating === 1 ? 'out-l' : 'out-r');
      stepTimerRef.current = window.setTimeout(() => {
        stepTimerRef.current = null;
        finishRate();
      }, 170);
    },
    [screen, seenAnswer, busy, currentCard, queue, againIds, subjById, onUpdateWorkspace, resetCardFaceForCurrent, studyTracker]
  );

  // Keyboard shortcuts matching original revision.html
  useEffect(() => {
    if (screen !== 'play' || editModalCardId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && /INPUT|TEXTAREA|SELECT/.test(target.tagName)) return;

      if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        flipCard();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        stepCard(1);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        stepCard(-1);
      } else if (seenAnswer && (e.key === '1' || e.key === '2' || e.key === '3' || e.key === '4')) {
        e.preventDefault();
        rateCurrentCard(Number(e.key) as 1 | 2 | 3 | 4);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [screen, editModalCardId, flipCard, stepCard, seenAnswer, rateCurrentCard]);

  const handleShuffleDeckInPlayer = () => {
    if (queue.length < 2) return;
    setQueue((prev) => {
      const shuffled = shuffleIds(prev);
      if (shuffled.length >= 2 && shuffled[0] === prev[0]) {
        const swapIdx = 1 + cryptoRandomInt(shuffled.length - 1);
        [shuffled[0], shuffled[swapIdx]] = [shuffled[swapIdx], shuffled[0]];
      }
      return shuffled;
    });
    resetCardFaceForCurrent();
    setAnimPhase('in');
    setMenuOpen(false);
    setShuffleToast(true);
    window.setTimeout(() => setShuffleToast(false), 1100);
  };

  const toggleFlagCard = (cardId: string) => {
    onUpdateWorkspace((prev) => ({
      ...prev,
      flashcards: prev.flashcards.map((c) =>
        c.id === cardId ? { ...c, flagged: !c.flagged } : c
      ),
      updatedAt: new Date().toISOString(),
    }));
  };

  const saveEditModal = (e: FormEvent) => {
    e.preventDefault();
    if (!editModalCardId || !editQ.trim() || !editA.trim()) return;
    const nextQ = editQ.trim();
    const nextA = editA.trim();
    onUpdateWorkspace((prev) => ({
      ...prev,
      flashcards: prev.flashcards.map((c) => {
        if (c.id !== editModalCardId) return c;
        const resolvedTopic = editTopicId ? prev.topics.find((t) => t.id === editTopicId) : undefined;
        const textChanged = nextQ !== c.q || nextA !== c.a;
        const isLinked = Boolean(c.learningItemId || c.sourceMcqDeckId || c.sourceMcqCardId);
        return {
          ...c,
          q: nextQ,
          a: nextA,
          topicId: resolvedTopic ? resolvedTopic.id : undefined,
          subjectId: resolvedTopic ? resolvedTopic.subjectId : c.subjectId,
          sectionName: editSectionName.trim() || c.sectionName,
          ...(textChanged && isLinked ? { userEdited: true, sourceSyncConflict: false } : {}),
        };
      }),
      updatedAt: new Date().toISOString(),
    }));
    setEditModalCardId(null);
  };

  const resolveTargetSubject = (
    prev: WorkspaceData,
    fallbackSubjId: string
  ): { nextSubjs: WorkspaceData['subjects']; subjId: string } => {
    if (isUncategorizedSubjectId(fallbackSubjId) || fallbackSubjId === '') {
      return { nextSubjs: prev.subjects, subjId: '' };
    }
    if (fallbackSubjId && prev.subjects.some((s) => s.id === fallbackSubjId)) {
      return { nextSubjs: prev.subjects, subjId: fallbackSubjId };
    }
    if (prev.subjects.length > 0) {
      return { nextSubjs: prev.subjects, subjId: prev.subjects[0].id };
    }
    return { nextSubjs: prev.subjects, subjId: '' };
  };

  const handleAddSingleCard = (e: FormEvent) => {
    e.preventDefault();
    if (!newQ.trim() || !newA.trim()) return;
    const requestedSubjId =
      selectedSubjectId === UNCATEGORIZED_SUBJECT_ID
        ? ''
        : selectedSubjectId && selectedSubjectId !== 'ALL'
        ? selectedSubjectId
        : addSubjectId === UNCATEGORIZED_SUBJECT_ID
        ? ''
        : addSubjectId || workspace.subjects[0]?.id || '';

    onUpdateWorkspace((prev) => {
      const linkedTopic = newTopicId ? prev.topics.find((t) => t.id === newTopicId) : undefined;
      const { nextSubjs, subjId } = resolveTargetSubject(
        prev,
        linkedTopic ? linkedTopic.subjectId : requestedSubjId
      );
      const card: StudyFlashcard = {
        id: makeId('fc'),
        subjectId: subjId,
        topicId: linkedTopic ? linkedTopic.id : undefined,
        sectionName: newSec.trim() || 'Core Deck',
        q: newQ.trim(),
        a: newA.trim(),
        box: 1,
        dueAt: Date.now(),
        flagged: false,
        createdAt: new Date().toISOString(),
      };
      return {
        ...prev,
        subjects: nextSubjs,
        flashcards: [card, ...prev.flashcards],
        updatedAt: new Date().toISOString(),
      };
    });
    setNewQ('');
    setNewA('');
  };

  const handleQuickBatchPaste = (e: FormEvent) => {
    e.preventDefault();
    const lines = quickBatchRaw
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (!lines.length) return;
    const requestedSubjId =
      selectedSubjectId === UNCATEGORIZED_SUBJECT_ID
        ? ''
        : selectedSubjectId && selectedSubjectId !== 'ALL'
        ? selectedSubjectId
        : addSubjectId === UNCATEGORIZED_SUBJECT_ID
        ? ''
        : addSubjectId || workspace.subjects[0]?.id || '';

    const splitOnce = (line: string, sep: string): [string, string] | null => {
      const idx = line.indexOf(sep);
      if (idx === -1) return null;
      const left = line.slice(0, idx).trim();
      const right = line.slice(idx + sep.length).trim();
      return left && right ? [left, right] : null;
    };

    const parsed: Array<{ q: string; a: string }> = [];
    for (const line of lines) {
      const pair =
        splitOnce(line, '\t') ||
        splitOnce(line, '|') ||
        splitOnce(line, '::') ||
        splitOnce(line, ' -> ') ||
        splitOnce(line, ' → ');
      if (pair) {
        parsed.push({ q: pair[0], a: pair[1] });
      }
    }
    if (!parsed.length) return;

    onUpdateWorkspace((prev) => {
      const linkedTopic = newTopicId ? prev.topics.find((t) => t.id === newTopicId) : undefined;
      const { nextSubjs, subjId } = resolveTargetSubject(
        prev,
        linkedTopic ? linkedTopic.subjectId : requestedSubjId
      );
      const added: StudyFlashcard[] = parsed.map((p) => ({
        id: makeId('fc'),
        subjectId: subjId,
        topicId: linkedTopic ? linkedTopic.id : undefined,
        sectionName: newSec.trim() || 'Core Deck',
        q: p.q,
        a: p.a,
        box: 1,
        dueAt: Date.now(),
        flagged: false,
        createdAt: new Date().toISOString(),
      }));
      return {
        ...prev,
        subjects: nextSubjs,
        flashcards: [...added, ...prev.flashcards],
        updatedAt: new Date().toISOString(),
      };
    });
    setQuickBatchRaw('');
  };

  const deleteCard = (cardId: string) => {
    onUpdateWorkspace((prev) => ({
      ...prev,
      flashcards: prev.flashcards.filter((c) => c.id !== cardId),
      updatedAt: new Date().toISOString(),
    }));
    setQueue((prev) => prev.filter((id) => id !== cardId));
    setSelectedManageIds((prev) => {
      if (!prev.has(cardId)) return prev;
      const next = new Set(prev);
      next.delete(cardId);
      return next;
    });
  };

  const manageAvailableSections = useMemo(() => {
    const set = new Set<string>();
    subjectCards.forEach((c) => {
      const effIds = cardEffectiveTopicIds(c);
      if (manageTopicFilter === '__unlinked__' && effIds.length > 0) return;
      if (
        manageTopicFilter !== 'ALL' &&
        manageTopicFilter !== '__unlinked__' &&
        !effIds.includes(manageTopicFilter)
      ) {
        return;
      }
      set.add((c.sectionName || 'Core Deck').trim() || 'Core Deck');
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [subjectCards, manageTopicFilter, cardEffectiveTopicIds]);

  const manageFilteredCards = useMemo(() => {
    const q = manageSearch.trim().toLowerCase();
    const now = Date.now();
    const list = subjectCards.filter((c) => {
      const effIds = cardEffectiveTopicIds(c);
      if (manageTopicFilter === '__unlinked__' && effIds.length > 0) return false;
      if (
        manageTopicFilter !== 'ALL' &&
        manageTopicFilter !== '__unlinked__' &&
        !effIds.includes(manageTopicFilter)
      ) {
        return false;
      }
      const sec = (c.sectionName || 'Core Deck').trim() || 'Core Deck';
      if (manageSectionFilter !== 'ALL' && sec !== manageSectionFilter) return false;
      if (manageFolderFilter !== 'ALL') {
        const allGroups = workspace.deckGroups || [];
        const secNorm = normDeckName(sec);
        if (manageFolderFilter === '__unfoldered__') {
          const inAnyGroup = allGroups.some(
            (g) =>
              g.subjectId === c.subjectId &&
              g.sectionNames.some((n) => normDeckName(n) === secNorm)
          );
          if (inAnyGroup) return false;
        } else {
          const targetGroup = allGroups.find((g) => g.id === manageFolderFilter);
          if (!targetGroup) return false;
          if (
            c.subjectId !== targetGroup.subjectId ||
            !targetGroup.sectionNames.some((n) => normDeckName(n) === secNorm)
          ) {
            return false;
          }
        }
      }
      if (manageFilter === 'due' && c.dueAt > now) return false;
      if (manageFilter === 'weak' && c.box > 2) return false;
      if (manageFilter === 'mid' && c.box !== 3) return false;
      if (manageFilter === 'flagged' && !c.flagged) return false;
      if (manageFilter === 'mastered' && c.box < 4) return false;
      if (q) {
        const sName = subjById.get(c.subjectId)?.name || '';
        const tName = (c.topicId ? topicById.get(c.topicId)?.name : undefined) || '';
        if (!(c.q + ' ' + c.a + ' ' + c.sectionName + ' ' + sName + ' ' + tName).toLowerCase().includes(q)) {
          return false;
        }
      }
      return true;
    });

    const sorted = [...list];
    if (manageSort === 'box-asc') {
      sorted.sort((a, b) => a.box - b.box || a.dueAt - b.dueAt);
    } else if (manageSort === 'box-desc') {
      sorted.sort((a, b) => b.box - a.box || b.dueAt - a.dueAt);
    } else if (manageSort === 'due') {
      sorted.sort((a, b) => a.dueAt - b.dueAt || a.box - b.box);
    } else if (manageSort === 'az') {
      sorted.sort((a, b) => a.q.localeCompare(b.q));
    } else {
      sorted.sort((a, b) => {
        const sa = subjById.get(a.subjectId)?.name || 'General';
        const sb = subjById.get(b.subjectId)?.name || 'General';
        return sa.localeCompare(sb) || a.sectionName.localeCompare(b.sectionName);
      });
    }
    return sorted;
  }, [
    subjectCards,
    manageSearch,
    manageTopicFilter,
    manageSectionFilter,
    manageFolderFilter,
    workspace.deckGroups,
    manageFilter,
    manageSort,
    subjById,
    topicById,
    cardEffectiveTopicIds,
  ]);

  const manageGroupedTree = useMemo(() => {
    const subjMap = new Map<
      string,
      {
        subjectId: string;
        subjectName: string;
        color: string;
        totalCards: number;
        dueCards: number;
        sections: Map<
          string,
          {
            key: string;
            sectionName: string;
            subjectId: string;
            linkedTopicIds: string[];
            linkedTopicNames: string[];
            cards: StudyFlashcard[];
          }
        >;
      }
    >();
    const now = Date.now();
    for (const c of manageFilteredCards) {
      const s = subjById.get(c.subjectId);
      const t = c.topicId ? topicById.get(c.topicId) : undefined;
      const secName = (c.sectionName || 'Core Deck').trim() || 'Core Deck';
      const secKey = `${c.subjectId}:::${secName}`;

      let sGroup = subjMap.get(c.subjectId);
      if (!sGroup) {
        sGroup = {
          subjectId: c.subjectId,
          subjectName: s?.name || UNCATEGORIZED_SUBJECT_LABEL,
          color: s?.color || '#64748B',
          totalCards: 0,
          dueCards: 0,
          sections: new Map(),
        };
        subjMap.set(c.subjectId, sGroup);
      }
      sGroup.totalCards += 1;
      if (c.dueAt <= now) sGroup.dueCards += 1;

      let secBucket = sGroup.sections.get(secKey);
      if (!secBucket) {
        secBucket = {
          key: secKey,
          sectionName: secName,
          subjectId: c.subjectId,
          linkedTopicIds: t ? [t.id] : [],
          linkedTopicNames: t ? [t.name] : [],
          cards: [],
        };
        sGroup.sections.set(secKey, secBucket);
      } else if (t) {
        if (!secBucket.linkedTopicIds.includes(t.id)) secBucket.linkedTopicIds.push(t.id);
        if (!secBucket.linkedTopicNames.includes(t.name)) secBucket.linkedTopicNames.push(t.name);
      }
      secBucket.cards.push(c);
    }

    return Array.from(subjMap.values())
      .sort((a, b) => a.subjectName.localeCompare(b.subjectName))
      .map((sg) => ({
        ...sg,
        sectionList: Array.from(sg.sections.values()).sort((a, b) =>
          a.sectionName.localeCompare(b.sectionName)
        ),
      }));
  }, [manageFilteredCards, subjById, topicById]);

  const manageFolderTree = useMemo(() => {
    const allGroups = workspace.deckGroups || [];
    const bySubjectId = new Map(manageGroupedTree.map((sg) => [sg.subjectId, sg]));

    // Ensure subjects with folders (even if empty) appear when not filtering tightly
    const showEmptyFolders =
      !manageSearch.trim() &&
      manageSectionFilter === 'ALL' &&
      manageTopicFilter === 'ALL' &&
      manageFilter === 'all' &&
      manageFolderFilter !== '__unfoldered__';

    const subjectIds = new Set<string>(manageGroupedTree.map((sg) => sg.subjectId));
    if (showEmptyFolders) {
      allGroups.forEach((g) => {
        if (effectiveSubjectId) {
          if (isUncategorizedActive) {
            if ((g.subjectId || '').trim()) return;
          } else if (g.subjectId !== effectiveSubjectId) {
            return;
          }
        }
        if (manageFolderFilter !== 'ALL' && g.id !== manageFolderFilter) return;
        subjectIds.add(g.subjectId);
      });
    }

    const result: Array<{
      subjectId: string;
      subjectName: string;
      color: string;
      totalCards: number;
      dueCards: number;
      allSectionsCount: number;
      subjectFolders: DeckGroup[];
      folders: Array<{
        folder: DeckGroup;
        sections: (typeof manageGroupedTree)[number]['sectionList'];
        totalCards: number;
        dueCards: number;
      }>;
      unfolderedSections: (typeof manageGroupedTree)[number]['sectionList'];
    }> = [];

    const now = Date.now();
    subjectIds.forEach((subjId) => {
      const existingSg = bySubjectId.get(subjId);
      const subjObj = subjById.get(subjId);
      const sectionList = existingSg?.sectionList || [];
      const subjectFolders = allGroups.filter((g) => g.subjectId === subjId);
      const filteredSubjectFolders =
        manageFolderFilter === '__unfoldered__'
          ? []
          : manageFolderFilter !== 'ALL'
          ? subjectFolders.filter((g) => g.id === manageFolderFilter)
          : subjectFolders;

      const assignedSectionNames = new Set<string>();
      const folderEntries = filteredSubjectFolders
        .map((folder) => {
          const nameSet = new Set(folder.sectionNames.map((n) => normDeckName(n)).filter(Boolean));
          const memberSections = sectionList.filter((sec) => {
            const key = normDeckName(sec.sectionName);
            return !assignedSectionNames.has(key) && nameSet.has(key);
          });
          memberSections.forEach((sec) => assignedSectionNames.add(normDeckName(sec.sectionName)));
          const totalCards = memberSections.reduce((sum, sec) => sum + sec.cards.length, 0);
          const dueCards = memberSections.reduce(
            (sum, sec) => sum + sec.cards.filter((c) => c.dueAt <= now).length,
            0
          );
          return {
            folder,
            sections: memberSections,
            totalCards,
            dueCards,
          };
        })
        .filter((entry) => entry.sections.length > 0 || showEmptyFolders);

      const unfolderedSections =
        manageFolderFilter !== 'ALL' && manageFolderFilter !== '__unfoldered__'
          ? []
          : sectionList.filter((sec) => !assignedSectionNames.has(normDeckName(sec.sectionName)));

      if (folderEntries.length === 0 && unfolderedSections.length === 0) return;

      result.push({
        subjectId: subjId,
        subjectName: existingSg?.subjectName || subjObj?.name || UNCATEGORIZED_SUBJECT_LABEL,
        color: existingSg?.color || subjObj?.color || '#64748B',
        totalCards: existingSg?.totalCards || 0,
        dueCards: existingSg?.dueCards || 0,
        allSectionsCount: sectionList.length,
        subjectFolders,
        folders: folderEntries,
        unfolderedSections,
      });
    });

    return result.sort((a, b) => a.subjectName.localeCompare(b.subjectName));
  }, [
    manageGroupedTree,
    workspace.deckGroups,
    subjById,
    effectiveSubjectId,
    isUncategorizedActive,
    manageSearch,
    manageSectionFilter,
    manageTopicFilter,
    manageFilter,
    manageFolderFilter,
  ]);

  const targetBulkCardIds = useMemo(() => {
    if (selectedManageIds.size > 0) {
      return manageFilteredCards.filter((c) => selectedManageIds.has(c.id)).map((c) => c.id);
    }
    return manageFilteredCards.map((c) => c.id);
  }, [selectedManageIds, manageFilteredCards]);

  const handleMoveTargetCards = () => {
    if (targetBulkCardIds.length === 0) return;
    const cleanNewSec = moveTargetSection.trim();
    const changeSubj = moveTargetSubjectId !== '__keep__';
    const changeTopic = moveTargetTopicId !== '__keep__';
    if (!cleanNewSec && !changeSubj && !changeTopic) return;

    const idsToMove = new Set(targetBulkCardIds);
    const chosenTopicObj =
      moveTargetTopicId !== '__keep__' && moveTargetTopicId !== '__unlink__'
        ? workspace.topics.find((t) => t.id === moveTargetTopicId)
        : undefined;

    onUpdateWorkspace((prev) => ({
      ...prev,
      flashcards: prev.flashcards.map((c) => {
        if (!idsToMove.has(c.id)) return c;
        let nextSubjectId = c.subjectId;
        let nextTopicId = c.topicId;

        if (moveTargetSubjectId !== '__keep__' && prev.subjects.some((s) => s.id === moveTargetSubjectId)) {
          nextSubjectId = moveTargetSubjectId;
          if (nextTopicId) {
            const linkedT = prev.topics.find((t) => t.id === nextTopicId);
            if (!linkedT || linkedT.subjectId !== nextSubjectId) {
              nextTopicId = undefined;
            }
          }
        }
        if (moveTargetTopicId === '__unlink__') {
          nextTopicId = undefined;
        } else if (chosenTopicObj) {
          nextTopicId = chosenTopicObj.id;
          nextSubjectId = chosenTopicObj.subjectId;
        }

        return {
          ...c,
          subjectId: nextSubjectId,
          topicId: nextTopicId,
          ...(cleanNewSec ? { sectionName: cleanNewSec } : {}),
        };
      }),
      updatedAt: new Date().toISOString(),
    }));

    const parts: string[] = [];
    if (cleanNewSec) parts.push(`deck "${cleanNewSec}"`);
    if (moveTargetTopicId === '__unlink__') parts.push('unlinked from Study Notes');
    else if (chosenTopicObj) parts.push(`linked to "${chosenTopicObj.name}"`);
    else if (changeSubj) {
      const sName = subjById.get(moveTargetSubjectId)?.name;
      if (sName) parts.push(`subject "${sName}"`);
    }

    setMoveFeedback(
      `Updated ${idsToMove.size} card${idsToMove.size === 1 ? '' : 's'}${parts.length ? ` (${parts.join(', ')})` : ''}.`
    );
    setSelectedManageIds(new Set());
    if (cleanNewSec) setMoveTargetSection('');
  };

  const handleBulkBoxUpdate = (action: 'reset' | 'master' | 'flag' | 'unflag' | 'swap') => {
    if (targetBulkCardIds.length === 0) return;
    const ids = new Set(targetBulkCardIds);
    const now = Date.now();
    onUpdateWorkspace((prev) => ({
      ...prev,
      flashcards: prev.flashcards.map((c) => {
        if (!ids.has(c.id)) return c;
        if (action === 'reset') return { ...c, box: 1, dueAt: now };
        if (action === 'master') {
          return { ...c, box: 5, dueAt: now + 16 * 86400000, lastReviewedAt: now };
        }
        if (action === 'flag') return { ...c, flagged: true };
        if (action === 'unflag') return { ...c, flagged: false };
        return { ...c, q: c.a, a: c.q };
      }),
      updatedAt: new Date().toISOString(),
    }));
    const verb =
      action === 'reset'
        ? 'Reset to Box 1 (due now)'
        : action === 'master'
        ? 'Marked mastered (Box 5)'
        : action === 'flag'
        ? 'Flagged'
        : action === 'unflag'
        ? 'Unflagged'
        : 'Swapped Front ↔ Back on';
    setMoveFeedback(`${verb} ${ids.size} card${ids.size === 1 ? '' : 's'}.`);
  };

  const handleBulkDeleteSelected = () => {
    if (selectedManageIds.size === 0) return;
    const ids = new Set(selectedManageIds);
    onUpdateWorkspace((prev) => ({
      ...prev,
      flashcards: prev.flashcards.filter((c) => !ids.has(c.id)),
      updatedAt: new Date().toISOString(),
    }));
    setQueue((prev) => prev.filter((id) => !ids.has(id)));
    setSelectedManageIds(new Set());
    setConfirmBulkDelete(false);
    setMoveFeedback(`Deleted ${ids.size} selected card${ids.size === 1 ? '' : 's'}.`);
  };

  // All distinct decks across workspace for Merge & Copy-from-Deck modals
  const allWorkspaceDeckBuckets = useMemo(() => {
    const map = new Map<
      string,
      { key: string; subjectId: string; subjectName: string; sectionName: string; cards: StudyFlashcard[] }
    >();
    for (const c of workspace.flashcards) {
      const sec = (c.sectionName || 'Core Deck').trim() || 'Core Deck';
      const key = `${c.subjectId}::${sec}`;
      const existing = map.get(key);
      if (existing) {
        existing.cards.push(c);
      } else {
        map.set(key, {
          key,
          subjectId: c.subjectId,
          subjectName: subjById.get(c.subjectId)?.name || UNCATEGORIZED_SUBJECT_LABEL,
          sectionName: sec,
          cards: [c],
        });
      }
    }
    return Array.from(map.values()).sort(
      (a, b) => a.subjectName.localeCompare(b.subjectName) || a.sectionName.localeCompare(b.sectionName)
    );
  }, [workspace.flashcards, subjById]);

  const openMergeDecksModal = (presetKeys?: string[]) => {
    const initial =
      presetKeys && presetKeys.length > 0
        ? presetKeys
        : selectedSections.length >= 2
        ? selectedSections
        : allWorkspaceDeckBuckets.slice(0, 2).map((b) => b.key);
    const chosen = allWorkspaceDeckBuckets.filter((b) => initial.includes(b.key));
    const firstBucket = chosen[0] || allWorkspaceDeckBuckets[0];
    setMergeSelectedDeckKeys(new Set(initial));
    setMergeTargetSubjectId(
      firstBucket?.subjectId ||
        (selectedSubjectId !== 'ALL' ? selectedSubjectId : workspace.subjects[0]?.id || '')
    );
    setMergeTargetDeckName(
      chosen.length === 2
        ? `${chosen[0].sectionName} + ${chosen[1].sectionName}`
        : firstBucket
        ? `${firstBucket.sectionName} (Merged)`
        : 'Merged Deck'
    );
    setMergeModalOpen(true);
  };

  const handleConfirmMergeDecks = (e: FormEvent) => {
    e.preventDefault();
    const targetSec = mergeTargetDeckName.trim();
    const chosenBuckets = allWorkspaceDeckBuckets.filter((b) => mergeSelectedDeckKeys.has(b.key));
    const resolvedSubjectId =
      mergeTargetSubjectId || chosenBuckets[0]?.subjectId || workspace.subjects[0]?.id || '';
    if (!targetSec || chosenBuckets.length < 2 || !resolvedSubjectId) return;

    const sourceCards = chosenBuckets.flatMap((b) => b.cards);
    if (sourceCards.length === 0) return;

    const sourceCardIdSet = new Set(sourceCards.map((c) => c.id));
    const { kept: filteredSourceCards, skippedCount } = dedupeExactFlashcards(sourceCards);
    const keepIds = new Set(filteredSourceCards.map((c) => c.id));

    const distinctTopicIds = new Set(
      filteredSourceCards.map((c) => c.topicId).filter((id): id is string => Boolean(id))
    );
    const sharedTopicId =
      distinctTopicIds.size === 1 && filteredSourceCards.every((c) => Boolean(c.topicId))
        ? Array.from(distinctTopicIds)[0]
        : undefined;

    onUpdateWorkspace((prev) => {
      const nextFlashcards = prev.flashcards
        .filter((c) => !sourceCardIdSet.has(c.id) || keepIds.has(c.id))
        .map((c) =>
          keepIds.has(c.id)
            ? {
                ...c,
                subjectId: resolvedSubjectId,
                sectionName: targetSec,
                topicId: sharedTopicId,
              }
            : c
        );

      let insertedIntoFolder = false;
      const nextDeckGroups = (prev.deckGroups || []).map((g) => {
        const removedNames = new Set(
          chosenBuckets
            .filter((b) => b.subjectId === g.subjectId)
            .map((b) => b.sectionName.trim().toLowerCase())
        );
        if (removedNames.size === 0) return g;
        const hadMatch = g.sectionNames.some((s) => removedNames.has(s.trim().toLowerCase()));
        const updatedNames = g.sectionNames.filter((s) => !removedNames.has(s.trim().toLowerCase()));
        if (hadMatch && !insertedIntoFolder && g.subjectId === resolvedSubjectId) {
          insertedIntoFolder = true;
          if (!updatedNames.some((s) => s.trim().toLowerCase() === targetSec.toLowerCase())) {
            updatedNames.push(targetSec);
          }
        }
        return { ...g, sectionNames: updatedNames };
      });

      return {
        ...prev,
        flashcards: nextFlashcards,
        deckGroups: nextDeckGroups,
        updatedAt: new Date().toISOString(),
      };
    });

    const newKey = `${resolvedSubjectId}::${targetSec}`;
    setSelectedSections((prev) => {
      const cleaned = prev.filter((k) => !mergeSelectedDeckKeys.has(k));
      return cleaned.includes(newKey) ? cleaned : [...cleaned, newKey];
    });
    setMergeModalOpen(false);
    const dedupeMsg =
      skippedCount > 0
        ? ` · ${skippedCount} duplicate${skippedCount === 1 ? '' : 's'} removed`
        : '';
    const msg = `Merged ${chosenBuckets.length} decks into "${targetSec}" (${filteredSourceCards.length} card${
      filteredSourceCards.length === 1 ? '' : 's'
    }${dedupeMsg}).`;
    setMoveFeedback(msg);
    setDeckPublishNotice({ ok: true, text: msg });
    window.setTimeout(() => setDeckPublishNotice(null), 5000);
  };

  const openCopyFromDeckModal = (presetCards?: StudyFlashcard[]) => {
    if (presetCards && presetCards.length > 0) {
      const first = presetCards[0];
      const srcKey = `${first.subjectId}::${(first.sectionName || 'Core Deck').trim()}`;
      setCopySourceDeckKey(srcKey);
      setCopySelectedCardIds(new Set(presetCards.map((c) => c.id)));
      const fallbackSubj =
        (selectedSubjectId && selectedSubjectId !== 'ALL' ? selectedSubjectId : first.subjectId) ||
        workspace.subjects[0]?.id ||
        '';
      setCopyTargetSubjectId(fallbackSubj);
      setCopyTargetDeckName('');
    } else {
      const firstDeck = allWorkspaceDeckBuckets[0];
      setCopySourceDeckKey(firstDeck?.key || '');
      setCopySelectedCardIds(new Set(firstDeck ? firstDeck.cards.map((c) => c.id) : []));
      const targetSubj =
        selectedSubjectId && selectedSubjectId !== 'ALL'
          ? selectedSubjectId
          : workspace.subjects[0]?.id || '';
      setCopyTargetSubjectId(targetSubj);
      setCopyTargetDeckName('');
    }
    setCopySearch('');
    setCopyModalOpen(true);
  };

  const handleConfirmCopyFromDeck = (e: FormEvent) => {
    e.preventDefault();
    const targetSec = copyTargetDeckName.trim();
    if (!targetSec || !copyTargetSubjectId || copySelectedCardIds.size === 0) return;

    const toCopy = workspace.flashcards.filter((c) => copySelectedCardIds.has(c.id));
    if (toCopy.length === 0) return;

    const now = Date.now();
    const clones: StudyFlashcard[] = toCopy.map((c) => ({
      ...c,
      id: makeId('fc'),
      subjectId: copyTargetSubjectId,
      sectionName: targetSec,
      box: 1,
      dueAt: now,
      flagged: false,
      createdAt: new Date().toISOString(),
    }));

    onUpdateWorkspace((prev) => ({
      ...prev,
      flashcards: [...prev.flashcards, ...clones],
      updatedAt: new Date().toISOString(),
    }));

    const newKey = `${copyTargetSubjectId}::${targetSec}`;
    setSelectedSections((prev) => (prev.includes(newKey) ? prev : [...prev, newKey]));
    setCopyModalOpen(false);
    setMoveFeedback(`Copied ${clones.length} card${clones.length === 1 ? '' : 's'} into "${targetSec}".`);
    setDeckPublishNotice({
      ok: true,
      text: `Copied ${clones.length} card${clones.length === 1 ? '' : 's'} to deck "${targetSec}".`,
    });
    window.setTimeout(() => setDeckPublishNotice(null), 5000);
  };

  const handleDuplicateSelectedCards = () => {
    if (targetBulkCardIds.length === 0) return;
    const idSet = new Set(targetBulkCardIds);
    const now = Date.now();
    const clones: StudyFlashcard[] = workspace.flashcards
      .filter((c) => idSet.has(c.id))
      .map((c) => ({
        ...c,
        id: makeId('fc'),
        box: 1,
        dueAt: now,
        flagged: false,
        createdAt: new Date().toISOString(),
      }));
    if (clones.length === 0) return;
    onUpdateWorkspace((prev) => ({
      ...prev,
      flashcards: [...prev.flashcards, ...clones],
      updatedAt: new Date().toISOString(),
    }));
    setMoveFeedback(`Duplicated ${clones.length} card${clones.length === 1 ? '' : 's'}.`);
  };

  const handleRenameSection = (
    cardIds: string[],
    nextName: string,
    subjectId?: string,
    oldName?: string
  ) => {
    const clean = nextName.trim();
    if (!clean || cardIds.length === 0) {
      setRenamingSectionKey(null);
      return;
    }
    const idSet = new Set(cardIds);
    onUpdateWorkspace((prev) => ({
      ...prev,
      flashcards: prev.flashcards.map((c) =>
        idSet.has(c.id) ? { ...c, sectionName: clean } : c
      ),
      deckGroups:
        subjectId && oldName
          ? (prev.deckGroups || []).map((g) => {
              const oldKey = normDeckName(oldName);
              if (
                g.subjectId !== subjectId ||
                !g.sectionNames.some((s) => normDeckName(s) === oldKey)
              ) {
                return g;
              }
              const seen = new Set<string>();
              const nextNames: string[] = [];
              for (const s of g.sectionNames) {
                const candidate = normDeckName(s) === oldKey ? clean : (s || '').trim();
                const key = normDeckName(candidate);
                if (!key || seen.has(key)) continue;
                seen.add(key);
                nextNames.push(candidate);
              }
              return { ...g, sectionNames: nextNames };
            })
          : prev.deckGroups,
      updatedAt: new Date().toISOString(),
    }));
    setRenamingSectionKey(null);
    setRenameSectionDraft('');
    setMoveFeedback(`Renamed section to "${clean}" (${cardIds.length} cards).`);
  };

  const handleExportVisibleTsv = () => {
    if (manageFilteredCards.length === 0) return;
    const rows = manageFilteredCards.map((c) => {
      const clean = (s: string) => s.replace(/\t|\r?\n/g, ' ').trim();
      return `${clean(c.q)}\t${clean(c.a)}\t${clean(c.sectionName || 'Core Deck')}`;
    });
    const blob = new Blob([rows.join('\n')], { type: 'text/tab-separated-values;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `studyweb-cards-${new Date().toISOString().slice(0, 10)}.tsv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    setMoveFeedback(`Exported ${manageFilteredCards.length} cards as TSV.`);
  };

  const clozeParts = useMemo(() => {
    if (!currentCard || optReverse || !optCloze) return null;
    return buildClozeParts(currentCard.a);
  }, [currentCard, optReverse, optCloze]);

  const currentSubjectColor = currentCard
    ? subjById.get(currentCard.subjectId)?.color || 'var(--e3)'
    : 'var(--e3)';

  const againCards = useMemo(
    () => againIds.map((id) => cardById.get(id)).filter((c): c is StudyFlashcard => Boolean(c)),
    [againIds, cardById]
  );

  const isWideWorkspace = screen === 'setup' || screen === 'manage';

  const renderSubjectSidebar = () => {
    if (fcSidebarCollapsed) {
      return (
        <aside className="flex flex-row items-center gap-1.5 overflow-x-auto rounded-xl border border-[var(--line)] bg-[var(--card)] p-1.5 lg:sticky lg:top-4 lg:flex-col lg:overflow-visible">
          <button
            type="button"
            onClick={toggleFcSidebar}
            title="Expand subjects sidebar"
            aria-label="Expand subjects sidebar"
            className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-[var(--mute)] transition-colors hover:bg-[var(--bg)] hover:text-[var(--ink)]"
          >
            <PanelLeftOpen className="h-4 w-4" aria-hidden="true" />
          </button>
          <div className="hidden h-px w-6 bg-[var(--line)] lg:block" />
          {sortedSubjects.map((subj) => {
            const isActive = effectiveSubjectId === subj.id;
            const dropKey = `subj:${subj.id}`;
            const isDropOver =
              fcDropTarget === dropKey && fcDragItem && fcDragItem.subjectId !== subj.id;
            return (
              <button
                key={subj.id}
                type="button"
                title={subj.name}
                aria-label={subj.name}
                onClick={() => {
                  onSelectSubjectId(subj.id);
                  setSelectedTopicFilter('ALL');
                }}
                onDragEnter={(e: DragEvent<HTMLButtonElement>) => {
                  const dragged = readFcDragItem(e);
                  if (!dragged) {
                    if (!hasFcDrag(e)) return;
                  } else if (dragged.subjectId === subj.id) {
                    return;
                  }
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  if (fcDropTarget !== dropKey) setFcDropTarget(dropKey);
                }}
                onDragOver={(e: DragEvent<HTMLButtonElement>) => {
                  const dragged = readFcDragItem(e);
                  if (!dragged) {
                    if (!hasFcDrag(e)) return;
                  } else if (dragged.subjectId === subj.id) {
                    return;
                  }
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  if (fcDropTarget !== dropKey) setFcDropTarget(dropKey);
                }}
                onDragLeave={() => {
                  if (fcDropTarget === dropKey) setFcDropTarget(null);
                }}
                onDrop={(e: DragEvent<HTMLButtonElement>) => {
                  e.preventDefault();
                  const dragged = readFcDragItem(e);
                  clearFcDrag();
                  if (!dragged || dragged.subjectId === subj.id) return;
                  if (dragged.type === 'deck') {
                    handleMoveDeckToSubject(dragged.subjectId, dragged.deckName, subj.id, {
                      cardIds: dragged.cardIds,
                      sourceMcqDeckId: dragged.sourceMcqDeckId,
                    });
                  } else {
                    handleMoveFolderToSubject(dragged.folderId, subj.id);
                  }
                }}
                className={`flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg transition-all ${
                  isDropOver
                    ? 'scale-110 ring-2 ring-[var(--e3)] bg-[color-mix(in_srgb,var(--e3)_15%,var(--card))]'
                    : isActive
                    ? 'bg-[var(--ink)] text-[var(--bg)]'
                    : 'hover:bg-[var(--bg)]'
                }`}
              >
                <span
                  className="h-3 w-3 rounded-full"
                  style={{ backgroundColor: subj.color || '#2F5F8A' }}
                />
              </button>
            );
          })}
        </aside>
      );
    }

    return (
      <aside className="rounded-xl border border-[var(--line)] bg-[var(--card)] p-3 lg:sticky lg:top-4">
        <div className="mb-2 flex items-center justify-between px-1.5">
          <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--mute)]">
            Subjects
          </span>
          <div className="flex items-center gap-0.5">
            <button
              type="button"
              onClick={() => {
                setNewSubjectNameDraft('');
                setShowNewSubjectModal(true);
              }}
              title="Create new subject"
              className="cursor-pointer rounded p-1 text-[var(--mute)] hover:bg-[var(--bg)] hover:text-[var(--ink)]"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={toggleFcSidebar}
              title="Collapse subjects sidebar"
              aria-label="Collapse subjects sidebar"
              className="cursor-pointer rounded p-1 text-[var(--mute)] hover:bg-[var(--bg)] hover:text-[var(--ink)]"
            >
              <PanelLeftClose className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>

        <nav className="space-y-0.5" aria-label="Flashcard Subject directory">
          {sortedSubjects.map((subj) => {
            const cardCount = workspace.flashcards.filter((c) => c.subjectId === subj.id).length;
            const folderCount = (workspace.deckGroups || []).filter(
              (f) => f.subjectId === subj.id
            ).length;
            const topicCount = workspace.topics.filter((t) => t.subjectId === subj.id).length;
            const isActive = effectiveSubjectId === subj.id;
            const isRenaming = renamingSubjectId === subj.id;
            const isEmpty = cardCount === 0 && folderCount === 0 && topicCount === 0;
            const dropKey = `subj:${subj.id}`;
            const canDropHere = Boolean(fcDragItem && fcDragItem.subjectId !== subj.id);
            const isDropOver = canDropHere && fcDropTarget === dropKey;

            if (isRenaming) {
              return (
                <div key={subj.id} className="flex items-center gap-1 px-1 py-1">
                  <input
                    type="text"
                    autoFocus
                    value={renameSubjectDraft}
                    onChange={(e) => setRenameSubjectDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleRenameFlashcardSubject(subj.id, renameSubjectDraft);
                      } else if (e.key === 'Escape') {
                        setRenamingSubjectId(null);
                      }
                    }}
                    className="sd-input min-w-0 flex-1 py-1 text-xs"
                  />
                  <button
                    type="button"
                    onClick={() => handleRenameFlashcardSubject(subj.id, renameSubjectDraft)}
                    className="sd-btn-pri p-1"
                    title="Save"
                  >
                    <Check className="h-3 w-3" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setRenamingSubjectId(null)}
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
                key={subj.id}
                onDragEnter={(e: DragEvent<HTMLDivElement>) => {
                  const dragged = readFcDragItem(e);
                  if (!dragged) {
                    if (!hasFcDrag(e)) return;
                  } else if (dragged.subjectId === subj.id) {
                    return;
                  }
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  if (fcDropTarget !== dropKey) setFcDropTarget(dropKey);
                }}
                onDragOver={(e: DragEvent<HTMLDivElement>) => {
                  const dragged = readFcDragItem(e);
                  if (!dragged) {
                    if (!hasFcDrag(e)) return;
                  } else if (dragged.subjectId === subj.id) {
                    return;
                  }
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  if (fcDropTarget !== dropKey) setFcDropTarget(dropKey);
                }}
                onDragLeave={(e: DragEvent<HTMLDivElement>) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                    if (fcDropTarget === dropKey) setFcDropTarget(null);
                  }
                }}
                onDrop={(e: DragEvent<HTMLDivElement>) => {
                  e.preventDefault();
                  const dragged = readFcDragItem(e);
                  clearFcDrag();
                  if (!dragged || dragged.subjectId === subj.id) return;
                  if (dragged.type === 'deck') {
                    handleMoveDeckToSubject(dragged.subjectId, dragged.deckName, subj.id, {
                      cardIds: dragged.cardIds,
                      sourceMcqDeckId: dragged.sourceMcqDeckId,
                    });
                  } else {
                    handleMoveFolderToSubject(dragged.folderId, subj.id);
                  }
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
                  onClick={() => {
                    onSelectSubjectId(subj.id);
                    setSelectedTopicFilter('ALL');
                  }}
                  className="flex min-w-0 flex-1 cursor-pointer items-center justify-between gap-2 py-0.5 text-left"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <span
                      className="h-2 w-2 shrink-0 rounded-full"
                      style={{ backgroundColor: subj.color || '#2F5F8A' }}
                      aria-hidden="true"
                    />
                    <span className="truncate">{subj.name}</span>
                  </span>
                  <span
                    className={`font-mono-num shrink-0 text-[11px] tabular-nums ${
                      isDropOver
                        ? 'font-bold text-[var(--e3)]'
                        : isActive
                        ? 'text-[var(--bg)]/80'
                        : 'text-[var(--mute)]'
                    }`}
                  >
                    {isDropOver ? 'Drop' : cardCount}
                  </span>
                </button>

                <div
                  className={`flex shrink-0 items-center gap-0.5 ${
                    isActive
                      ? 'opacity-100'
                      : 'opacity-0 group-hover:opacity-100 focus-within:opacity-100'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setRenamingSubjectId(subj.id);
                      setRenameSubjectDraft(subj.name);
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
                      onClick={() => handleDeleteEmptyFlashcardSubject(subj.id, subj.name)}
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
              </div>
            );
          })}
        </nav>

        {fcDragItem && (
          <p className="mt-2.5 border-t border-[var(--line)] pt-2 text-[11px] font-medium text-[var(--e3)]">
            Drop onto a subject to move this {fcDragItem.type}.
          </p>
        )}
      </aside>
    );
  };

  return (
    <div className={embedded ? 'bg-[var(--bg)]' : 'h-full overflow-y-auto bg-[var(--bg)]'}>
      <div
        className={
          embedded
            ? 'space-y-5'
            : `mx-auto space-y-5 px-4 py-6 sm:px-6 ${
                isWideWorkspace ? 'max-w-7xl' : 'max-w-4xl'
              }`
        }
      >
        {/* SETUP SCREEN (2-Pane Subject Directory + Dedicated Subject Decks & Options) */}
        {screen === 'setup' && (
          <>
            {!embedded && (
            <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[var(--line)] pb-4">
              <div>
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  <h1 className="font-display text-2xl font-extrabold tracking-tight text-[var(--ink)] sm:text-3xl">
                    Flashcards
                  </h1>
                  <span className="font-mono-num text-xs font-medium text-[var(--mute)]">
                    {workspace.flashcards.length} cards · {sortedSubjects.length} subject
                    {sortedSubjects.length === 1 ? '' : 's'}
                  </span>
                </div>
                <p className="mt-1 text-sm text-[var(--mute)]">
                  Select a subject on the left to open its dedicated decks, Smart review or Cram session, and 3D active recall.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {linkedTopicsSummary.items.length > 0 && (
                  <select
                    aria-label="Filter by optional linked note topic"
                    value={selectedTopicFilter}
                    onChange={(e) => {
                      setSelectedTopicFilter(e.target.value);
                      setSelectedSections([]);
                    }}
                    className="sd-input w-auto max-w-[230px] py-1.5 text-xs font-semibold"
                  >
                    <option value="ALL">All Decks ({subjectCards.length})</option>
                    {linkedTopicsSummary.unlinkedCount > 0 && (
                      <option value="__unlinked__">
                        Standalone Decks ({linkedTopicsSummary.unlinkedCount})
                      </option>
                    )}
                    {linkedTopicsSummary.items.map((tp) => (
                      <option key={tp.topicId} value={tp.topicId}>
                        Linked: {tp.topicName} ({tp.count})
                      </option>
                    ))}
                  </select>
                )}
                <button
                  type="button"
                  onClick={() => handleOpenCreateFolder(effectiveSubjectId)}
                  className="sd-btn px-3 py-1.5 text-xs whitespace-nowrap shrink-0"
                >
                  <FolderPlus className="h-3.5 w-3.5 text-[var(--e3)]" aria-hidden="true" />
                  <span>+ Folder</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setNewSubjectNameDraft('');
                    setShowNewSubjectModal(true);
                  }}
                  className="sd-btn px-3 py-1.5 text-xs whitespace-nowrap shrink-0"
                >
                  <Plus className="h-3.5 w-3.5 text-[var(--e2)]" aria-hidden="true" />
                  <span>+ Subject</span>
                </button>
                <button
                  type="button"
                  onClick={() => setScreen('manage')}
                  className="sd-btn px-3 py-1.5 text-xs whitespace-nowrap shrink-0"
                >
                  <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Browse &amp; Manage</span>
                </button>
                <button
                  type="button"
                  onClick={onOpenImport}
                  className="sd-btn px-3 py-1.5 text-xs whitespace-nowrap shrink-0"
                >
                  <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Import</span>
                </button>
                {subjectCards.length > 0 && (() => {
                  const shareSubjId = effectiveSubjectId;
                  const scopeTopicId =
                    selectedTopicFilter !== 'ALL' && selectedTopicFilter !== '__unlinked__'
                      ? selectedTopicFilter
                      : 'ALL';
                  const existingShare =
                    shareSubjId && getExistingDeckShare
                      ? getExistingDeckShare(shareSubjId, 'ALL', scopeTopicId)
                      : null;
                  const topBusy = deckPublishBusyKey === 'setup-top';

                  return (
                    <>
                      {existingShare && onPublishDeckChanges && (
                        <button
                          type="button"
                          disabled={topBusy}
                          onClick={() => {
                            setDeckPublishBusyKey('setup-top');
                            setDeckPublishNotice(null);
                            void onPublishDeckChanges(shareSubjId, 'ALL', scopeTopicId).then(
                              (res) => {
                                setDeckPublishBusyKey(null);
                                if (res.ok) {
                                  setDeckPublishNotice({
                                    ok: true,
                                    text: `Published deck updates to shared link #${res.shareCode || existingShare.shareCode}.`,
                                  });
                                  window.setTimeout(() => setDeckPublishNotice(null), 5000);
                                } else if (res.error) {
                                  setDeckPublishNotice({ ok: false, text: res.error });
                                }
                              }
                            );
                          }}
                          title={`Update Community Share #${existingShare.shareCode} with your newest flashcards`}
                          className="sd-btn-pri px-3 py-1.5 text-xs whitespace-nowrap shrink-0"
                        >
                          <RefreshCw
                            className={`h-3.5 w-3.5 ${topBusy ? 'animate-spin' : ''}`}
                            aria-hidden="true"
                          />
                          <span>{topBusy ? 'Publishing…' : 'Publish Changes'}</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onShareDeck(shareSubjId, 'ALL', scopeTopicId)}
                        className="sd-btn px-3 py-1.5 text-xs whitespace-nowrap shrink-0"
                      >
                        <Share2 className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>
                          {existingShare
                            ? `Share #${existingShare.shareCode}`
                            : scopeTopicId !== 'ALL'
                            ? 'Share Linked'
                            : 'Share'}
                        </span>
                      </button>
                    </>
                  );
                })()}
              </div>
            </div>
            )}

            {embedded && (
              <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-[var(--line)] pb-3">
                <div className="flex flex-wrap items-center gap-2.5">
                  {activeSubjectObj && (
                    <span
                      className="h-3 w-3 shrink-0 rounded-full"
                      style={{ backgroundColor: activeSubjectObj.color || '#64748B' }}
                      aria-hidden="true"
                    />
                  )}
                  <h2 className="font-display text-xl font-extrabold text-[var(--ink)]">
                    {activeSubjectObj?.name || UNCATEGORIZED_SUBJECT_LABEL}
                  </h2>
                  <span className="font-mono-num text-xs text-[var(--mute)] tabular-nums">
                    {sectionBuckets.length} deck{sectionBuckets.length === 1 ? '' : 's'} ·{' '}
                    {subjectCards.length} card{subjectCards.length === 1 ? '' : 's'}
                  </span>
                  {linkedTopicsSummary.items.length > 0 && (
                    <select
                      aria-label="Filter by optional linked note topic"
                      value={selectedTopicFilter}
                      onChange={(e) => {
                        setSelectedTopicFilter(e.target.value);
                        setSelectedSections([]);
                      }}
                      className="sd-input w-auto max-w-[200px] py-1.5 text-xs font-semibold"
                    >
                      <option value="ALL">All Decks ({subjectCards.length})</option>
                      {linkedTopicsSummary.unlinkedCount > 0 && (
                        <option value="__unlinked__">
                          Standalone ({linkedTopicsSummary.unlinkedCount})
                        </option>
                      )}
                      {linkedTopicsSummary.items.map((tp) => (
                        <option key={tp.topicId} value={tp.topicId}>
                          {tp.topicName} ({tp.count})
                        </option>
                      ))}
                    </select>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleOpenCreateFolder(effectiveSubjectId)}
                    className="sd-btn px-3 py-1.5 text-xs whitespace-nowrap shrink-0"
                  >
                    <FolderPlus className="h-3.5 w-3.5 text-[var(--e3)]" aria-hidden="true" />
                    <span>+ Folder</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setManageSubTab('add');
                      setScreen('manage');
                    }}
                    className="sd-btn px-3 py-1.5 text-xs whitespace-nowrap shrink-0"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Add Cards</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setManageSubTab('browse');
                      setScreen('manage');
                    }}
                    className="sd-btn px-3 py-1.5 text-xs whitespace-nowrap shrink-0"
                  >
                    <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Manage Cards</span>
                  </button>
                  {subjectCards.length > 0 && effectiveSubjectId && !isUncategorizedActive && (
                    <button
                      type="button"
                      onClick={() =>
                        onShareDeck(
                          effectiveSubjectId,
                          'ALL',
                          selectedTopicFilter !== 'ALL' && selectedTopicFilter !== '__unlinked__'
                            ? selectedTopicFilter
                            : 'ALL'
                        )
                      }
                      className="sd-btn px-3 py-1.5 text-xs whitespace-nowrap shrink-0"
                    >
                      <Share2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Share</span>
                    </button>
                  )}
                </div>
              </div>
            )}

            {deckPublishNotice && (
              <div
                role="status"
                className={`flex items-center justify-between gap-2 rounded-xl border px-4 py-2.5 text-xs font-semibold ${
                  deckPublishNotice.ok
                    ? 'border-[var(--ok)] bg-[color-mix(in_srgb,var(--ok)_9%,var(--card))] text-[var(--ink)]'
                    : 'border-[var(--bad)] bg-[var(--card)] text-[var(--bad)]'
                }`}
              >
                <span>{deckPublishNotice.text}</span>
                <button
                  type="button"
                  onClick={() => setDeckPublishNotice(null)}
                  aria-label="Dismiss publish status"
                  className="cursor-pointer text-[var(--mute)] hover:text-[var(--ink)]"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            )}

            <div
              className={
                embedded
                  ? 'space-y-5'
                  : `grid items-start gap-6 transition-all ${
                      fcSidebarCollapsed ? 'lg:grid-cols-[44px_1fr]' : 'lg:grid-cols-[248px_1fr]'
                    }`
              }
            >
              {!embedded && renderSubjectSidebar()}

              {/* Dedicated Page for Selected Subject Only */}
              <div className="min-w-0 space-y-5">
                {!embedded && (
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--line)] pb-3">
                    <div className="flex flex-wrap items-center gap-2.5">
                      {activeSubjectObj && (
                        <span
                          className="h-2.5 w-2.5 shrink-0 rounded-full"
                          style={{ backgroundColor: activeSubjectObj.color || '#2F5F8A' }}
                          aria-hidden="true"
                        />
                      )}
                      <h2 className="font-display text-lg font-bold text-[var(--ink)]">
                        {activeSubjectObj?.name || 'Subject'}
                      </h2>
                      <span className="font-mono-num text-xs text-[var(--mute)]">
                        {sectionBuckets.length} deck{sectionBuckets.length === 1 ? '' : 's'} ·{' '}
                        {subjectCards.length} card{subjectCards.length === 1 ? '' : 's'}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setManageSubTab('add');
                          setScreen('manage');
                        }}
                        className="sd-btn px-3 py-1 text-xs whitespace-nowrap shrink-0"
                      >
                        <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Add Cards to {activeSubjectObj?.name || 'Subject'}</span>
                      </button>
                    </div>
                  </div>
                )}

                {subjectCards.length === 0 ? (
                  <div className="sd-card p-8 text-center">
                    <Layers className="mx-auto h-9 w-9 text-[var(--e3)]" aria-hidden="true" />
                    <h2 className="font-display mt-3 text-xl font-bold text-[var(--ink)]">
                      No flashcards in {activeSubjectObj?.name || 'this subject'} yet
                    </h2>
                    <p className="mx-auto mt-1 max-w-md text-xs leading-relaxed text-[var(--mute)]">
                      Add cards manually to {activeSubjectObj?.name || 'this subject'}, paste Quizlet TSV/CSV sets in Import, or copy decks from Community Share.
                    </p>
                    <div className="mt-5 flex flex-wrap justify-center gap-2.5">
                      <button
                        type="button"
                        onClick={() => {
                          setManageSubTab('add');
                          setScreen('manage');
                        }}
                        className="sd-btn-pri px-4 py-2 text-xs whitespace-nowrap"
                      >
                        <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Add Cards</span>
                      </button>
                      <button
                        type="button"
                        onClick={onOpenImport}
                        className="sd-btn px-4 py-2 text-xs whitespace-nowrap"
                      >
                        <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Paste Quizlet / CSV</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onNavigate('quiz')}
                        className="sd-btn px-4 py-2 text-xs whitespace-nowrap"
                      >
                        <Gamepad2 className="h-3.5 w-3.5 text-[var(--e2)]" aria-hidden="true" />
                        <span>Live Quiz</span>
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    {/* Clean Quick Study Launcher Bar */}
                    <div className="sd-card flex flex-wrap items-center justify-between gap-4 p-4 sm:p-5">
                      <div>
                        <div className="font-display text-lg font-extrabold text-[var(--ink)]">
                          {basePool.length} card{basePool.length === 1 ? '' : 's'} ready in{' '}
                          {activeSubjectObj?.name || 'deck'}
                        </div>
                        <div className="font-mono-num mt-0.5 text-xs text-[var(--mute)] tabular-nums">
                          {selectedSections.length} deck{selectedSections.length === 1 ? '' : 's'} ·{' '}
                          {basePool.filter((c) => c.box >= 4).length} mastered ·{' '}
                          {duePool.length} due now
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <div className="sd-seg" role="radiogroup" aria-label="Study mode">
                          <button
                            type="button"
                            role="radio"
                            aria-checked={studyAlgo === 'smart'}
                            onClick={() => setStudyAlgo('smart')}
                            className="sd-seg-btn px-3 py-1.5 text-xs whitespace-nowrap"
                          >
                            Due ({duePool.length})
                          </button>
                          <button
                            type="button"
                            role="radio"
                            aria-checked={studyAlgo === 'cram'}
                            onClick={() => setStudyAlgo('cram')}
                            className="sd-seg-btn px-3 py-1.5 text-xs whitespace-nowrap"
                          >
                            All ({basePool.length})
                          </button>
                        </div>

                        {hasPausedSession && queue.length > 0 && (
                          <button
                            type="button"
                            onClick={() => {
                              setAnimPhase('in');
                              setScreen('play');
                            }}
                            className="sd-btn px-3.5 py-2 text-xs font-bold whitespace-nowrap"
                          >
                            Resume · {queue.length} left
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={sessionStartCount === 0}
                          onClick={() => launchSession(effectiveReadyPool)}
                          className="sd-btn-pri px-5 py-2 text-sm whitespace-nowrap"
                        >
                          {selectedSections.length === 0
                            ? 'Select decks'
                            : sessionStartCount > 0
                            ? `Study · ${sessionStartCount}`
                            : 'Nothing due'}
                        </button>
                        {onLaunchProgressive && basePool.length > 0 && (
                          <button
                            type="button"
                            onClick={() => {
                              const pickedNames = sectionBuckets
                                .filter((b) => selectedSections.includes(b.key))
                                .map((b) => b.name);
                              const names = pickedNames.length > 0 ? pickedNames : sectionBuckets.map((b) => b.name);
                              onLaunchProgressive(names, activeSubjectObj?.name || 'Flashcards');
                            }}
                            title="Run progressive Recall + Typing practice on selected decks"
                            className="sd-btn px-3 py-2 text-xs font-semibold whitespace-nowrap"
                          >
                            <Brain className="h-3.5 w-3.5 text-[var(--e3)]" aria-hidden="true" />
                            <span>Practice</span>
                          </button>
                        )}
                        {onLaunchLiveArena && basePool.length > 0 && (
                          <button
                            type="button"
                            onClick={() => {
                              const pickedNames = sectionBuckets
                                .filter((b) => selectedSections.includes(b.key))
                                .map((b) => b.name);
                              const names = pickedNames.length > 0 ? pickedNames : sectionBuckets.map((b) => b.name);
                              onLaunchLiveArena(names, activeSubjectObj?.name, effectiveSubjectId);
                            }}
                            title="Host selected decks in Live Arena"
                            className="sd-btn px-3 py-2 text-xs font-semibold text-[var(--e3)] whitespace-nowrap"
                          >
                            <Gamepad2 className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Live Arena</span>
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Decks & Folders for Dedicated Subject */}
                    <div className="sd-card space-y-4 p-5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <h2 className="font-display text-base font-bold text-[var(--ink)]">
                            {activeSubjectObj?.name || 'Subject'} Decks
                          </h2>
                          <p className="text-xs text-[var(--mute)]">
                            Pick decks to study or drag into folders ·{' '}
                            <button
                              type="button"
                              onClick={() => setScreen('manage')}
                              className="cursor-pointer font-semibold text-[var(--e3)] hover:underline"
                            >
                              Browse &amp; Edit Cards
                            </button>
                          </p>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {activeSubjectDeckGroups.length > 0 && (
                            <>
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedSetupFolders(
                                    new Set([
                                      ...activeSubjectDeckGroups.map((f) => f.id),
                                      `unfoldered:${effectiveSubjectId}`,
                                    ])
                                  )
                                }
                                className="sd-btn px-2.5 py-1 text-xs font-semibold whitespace-nowrap"
                              >
                                <ChevronsUpDown className="h-3.5 w-3.5 text-[var(--mute)]" aria-hidden="true" />
                                <span>Expand all</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => setExpandedSetupFolders(new Set())}
                                className="sd-btn px-2.5 py-1 text-xs font-semibold whitespace-nowrap"
                              >
                                <ChevronsDownUp className="h-3.5 w-3.5 text-[var(--mute)]" aria-hidden="true" />
                                <span>Collapse all</span>
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            onClick={() => handleOpenCreateFolder(effectiveSubjectId)}
                            className="sd-btn px-2.5 py-1 text-xs font-semibold whitespace-nowrap"
                          >
                            <FolderPlus className="h-3.5 w-3.5 text-[var(--e3)]" aria-hidden="true" />
                            <span>+ Folder</span>
                          </button>
                          {selectedSections.length >= 2 && (
                            <button
                              type="button"
                              onClick={() => openMergeDecksModal(selectedSections)}
                              className="sd-btn-pri px-3 py-1 text-xs whitespace-nowrap"
                            >
                              <GitMerge className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Merge ({selectedSections.length})</span>
                            </button>
                          )}
                          {selectedSections.length > 0 ? (
                            <button
                              type="button"
                              onClick={() => setSelectedSections([])}
                              className="sd-btn px-2.5 py-1 text-xs whitespace-nowrap"
                            >
                              Clear
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setSelectedSections(sectionBuckets.map((b) => b.key))}
                              className="sd-btn px-2.5 py-1 text-xs whitespace-nowrap"
                            >
                              Select all
                            </button>
                          )}
                        </div>
                      </div>

                      {inlineNewFolderOpen && (
                        <form
                          onSubmit={handleQuickCreateFolder}
                          className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--e3)]/45 bg-[var(--bg)] p-2.5"
                        >
                          <FolderPlus className="h-4 w-4 shrink-0 text-[var(--e3)]" aria-hidden="true" />
                          <input
                            type="text"
                            autoFocus
                            value={inlineNewFolderName}
                            onChange={(e) => setInlineNewFolderName(e.target.value)}
                            placeholder="New folder name…"
                            className="sd-input min-w-[160px] flex-1 py-1.5 text-xs"
                          />
                          <button
                            type="submit"
                            disabled={!inlineNewFolderName.trim()}
                            className="sd-btn-pri px-3 py-1.5 text-xs whitespace-nowrap disabled:opacity-45"
                          >
                            Create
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

                      {moveFeedback && (
                        <div className="flex items-center justify-between gap-2 rounded-lg border border-[var(--e3)]/40 bg-[color-mix(in_srgb,var(--e3)_8%,var(--card))] px-3 py-2 text-xs font-medium text-[var(--ink)]">
                          <span>{moveFeedback}</span>
                          <div className="flex items-center gap-2">
                            {(moveFeedback.startsWith('Created MCQ Quiz set')) && (
                              <button
                                type="button"
                                onClick={() => onNavigate('mcq')}
                                className="cursor-pointer font-bold text-[var(--e3)] hover:underline whitespace-nowrap"
                              >
                                View Quiz Set →
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => setMoveFeedback(null)}
                              aria-label="Dismiss notification"
                              className="cursor-pointer text-[var(--mute)] hover:text-[var(--ink)]"
                            >
                              <X className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          </div>
                        </div>
                      )}

                      {/* Dedicated Subject's Folders & Decks */}
                      <div className="space-y-3">
                        {(() => {
                          const assignedDeckNames = new Set<string>();
                          const folderBundles = activeSubjectDeckGroups
                            .map((folder) => {
                              const nameSet = new Set(
                                folder.sectionNames.map((n) => normDeckName(n)).filter(Boolean)
                              );
                              const memberBuckets = sectionBuckets.filter((b) => {
                                const key = normDeckName(b.name);
                                return !assignedDeckNames.has(key) && nameSet.has(key);
                              });
                              memberBuckets.forEach((b) =>
                                assignedDeckNames.add(normDeckName(b.name))
                              );
                              return { folder, buckets: memberBuckets };
                            })
                            .filter(
                              (fb) => selectedTopicFilter === 'ALL' || fb.buckets.length > 0
                            );

                          const unfolderedBuckets = sectionBuckets.filter(
                            (b) => !assignedDeckNames.has(normDeckName(b.name))
                          );

                          const renderSetupDeckCard = (b: (typeof sectionBuckets)[number]) => {
                            const active = selectedSections.includes(b.key);
                            const mastered = b.cards.filter((c) => c.box >= 4).length;
                            const pct = Math.round(
                              (mastered / Math.max(1, b.cards.length)) * 100
                            );
                            const isRenamingDeck = renamingSectionKey === b.key;

                            if (isRenamingDeck) {
                              return (
                                <form
                                  key={b.key}
                                  onSubmit={(e) => {
                                    e.preventDefault();
                                    handleRenameSection(
                                      b.cards.map((c) => c.id),
                                      renameSectionDraft,
                                      b.subjectId,
                                      b.name
                                    );
                                  }}
                                  className="flex flex-col justify-between gap-2 rounded-xl border border-[var(--e3)] bg-[var(--bg)] p-3"
                                >
                                  <input
                                    type="text"
                                    autoFocus
                                    value={renameSectionDraft}
                                    onChange={(e) => setRenameSectionDraft(e.target.value)}
                                    className="sd-input py-1 text-xs font-bold"
                                    placeholder="Deck name…"
                                  />
                                  <div className="flex items-center justify-end gap-1.5">
                                    <button
                                      type="button"
                                      onClick={() => setRenamingSectionKey(null)}
                                      className="sd-btn px-2 py-1 text-[11px]"
                                    >
                                      Cancel
                                    </button>
                                    <button type="submit" className="sd-btn-pri px-2.5 py-1 text-[11px]">
                                      Save
                                    </button>
                                  </div>
                                </form>
                              );
                            }

                            const isBeingDragged =
                              fcDragItem?.type === 'deck' &&
                              fcDragItem.subjectId === b.subjectId &&
                              fcDragItem.deckName === b.name;

                            return (
                              <div
                                key={b.key}
                                draggable
                                onDragStart={(e: DragEvent<HTMLDivElement>) => {
                                  e.stopPropagation();
                                  startFcDrag(
                                    e,
                                    {
                                      type: 'deck',
                                      subjectId: b.subjectId,
                                      deckName: b.name,
                                      cardIds: b.cards.map((c) => c.id),
                                      ...(b.cards.length > 0 &&
                                      b.cards[0].sourceMcqDeckId &&
                                      b.cards.every(
                                        (c) => c.sourceMcqDeckId === b.cards[0].sourceMcqDeckId
                                      )
                                        ? { sourceMcqDeckId: b.cards[0].sourceMcqDeckId }
                                        : {}),
                                    },
                                    b.name
                                  );
                                }}
                                onDragEnd={() => {
                                  clearFcDrag();
                                }}
                                style={{
                                  borderColor: active ? b.color : undefined,
                                  backgroundColor: active
                                    ? `color-mix(in srgb, ${b.color} 9%, var(--card))`
                                    : undefined,
                                }}
                                className={`group relative cursor-grab overflow-hidden rounded-xl border border-[var(--line)] bg-[var(--bg)] transition-[border-color,background-color,opacity] hover:border-[var(--mute)] active:cursor-grabbing ${
                                  isBeingDragged ? 'opacity-40' : ''
                                }`}
                              >
                                <div
                                  role="button"
                                  tabIndex={0}
                                  aria-pressed={active}
                                  onClick={() =>
                                    setSelectedSections((prev) =>
                                      prev.includes(b.key)
                                        ? prev.filter((x) => x !== b.key)
                                        : [...prev, b.key]
                                    )
                                  }
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter' || e.key === ' ') {
                                      e.preventDefault();
                                      setSelectedSections((prev) =>
                                        prev.includes(b.key)
                                          ? prev.filter((x) => x !== b.key)
                                          : [...prev, b.key]
                                      );
                                    }
                                  }}
                                  className="flex w-full cursor-grab select-none items-start gap-2 px-3 py-3 pb-4 pr-16 text-left active:cursor-grabbing"
                                >
                                  <GripVertical
                                    className="mt-0.5 h-4 w-4 shrink-0 text-[var(--mute)]/50 transition-colors group-hover:text-[var(--mute)]"
                                    aria-hidden="true"
                                  />
                                  <div className="min-w-0 flex-1">
                                    <div className="truncate text-sm font-bold text-[var(--ink)]" title={b.name}>
                                      {b.name}
                                    </div>
                                    <div className="font-mono-num mt-1 text-xs text-[var(--mute)] tabular-nums">
                                      {b.cards.length} cards · {mastered} mastered
                                    </div>
                                  </div>
                                </div>
                                <div className="absolute right-2.5 top-2.5 flex items-center gap-1">
                                  <button
                                    type="button"
                                    draggable={false}
                                    onMouseDown={(e) => e.stopPropagation()}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setQuickMoveDeckKey((prev) => (prev === b.key ? null : b.key));
                                    }}
                                    title={`Move ${b.name} to a folder`}
                                    aria-label={`Move ${b.name} to a folder`}
                                    className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-md border border-[var(--line)] bg-[var(--card)] text-[var(--mute)] sm:opacity-0 transition-opacity hover:border-[var(--e3)] hover:text-[var(--e3)] group-hover:opacity-100 focus:opacity-100"
                                  >
                                    <MoveRight className="h-3 w-3" aria-hidden="true" />
                                  </button>
                                  <button
                                    type="button"
                                    draggable={false}
                                    onMouseDown={(e) => e.stopPropagation()}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setRenamingSectionKey(b.key);
                                      setRenameSectionDraft(b.name);
                                    }}
                                    title={`Rename deck ${b.name}`}
                                    aria-label={`Rename deck ${b.name}`}
                                    className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-md border border-[var(--line)] bg-[var(--card)] text-[var(--mute)] sm:opacity-0 transition-opacity hover:border-[var(--e3)] hover:text-[var(--ink)] group-hover:opacity-100 focus:opacity-100"
                                  >
                                    <Edit3 className="h-3 w-3" aria-hidden="true" />
                                  </button>
                                  {active && (
                                    <span
                                      className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-bold text-white"
                                      style={{ backgroundColor: b.color }}
                                    >
                                      ✓
                                    </span>
                                  )}
                                </div>
                                {quickMoveDeckKey === b.key && (
                                  <div
                                    draggable={false}
                                    onMouseDown={(e) => e.stopPropagation()}
                                    onClick={(e) => e.stopPropagation()}
                                    className="border-t border-[var(--line)] bg-[var(--card)] px-3 py-2 text-xs"
                                  >
                                    <div className="mb-1.5 flex items-center justify-between text-[11px] font-semibold text-[var(--mute)]">
                                      <span>Move to folder</span>
                                      <button
                                        type="button"
                                        onClick={() => setQuickMoveDeckKey(null)}
                                        className="cursor-pointer hover:text-[var(--ink)]"
                                      >
                                        <X className="h-3 w-3" aria-hidden="true" />
                                      </button>
                                    </div>
                                    <div className="flex flex-wrap gap-1">
                                      <button
                                        type="button"
                                        onClick={() => {
                                          handleMoveDeckToFolder(b.subjectId, b.name, null);
                                          setQuickMoveDeckKey(null);
                                        }}
                                        className="cursor-pointer rounded-md border border-[var(--line)] px-2 py-1 text-[11px] text-[var(--mute)] hover:border-[var(--mute)] hover:text-[var(--ink)]"
                                      >
                                        Unfoldered
                                      </button>
                                      {activeSubjectDeckGroups.map((f) => {
                                        const isMember = f.sectionNames.some(
                                          (n) => normDeckName(n) === normDeckName(b.name)
                                        );
                                        return (
                                          <button
                                            key={f.id}
                                            type="button"
                                            onClick={() => {
                                              handleMoveDeckToFolder(b.subjectId, b.name, f.id);
                                              setQuickMoveDeckKey(null);
                                            }}
                                            className={`cursor-pointer rounded-md border px-2 py-1 text-[11px] transition-colors ${
                                              isMember
                                                ? 'border-[var(--e3)] bg-[var(--e3)] font-semibold text-white'
                                                : 'border-[var(--line)] text-[var(--ink)] hover:border-[var(--e3)]'
                                            }`}
                                          >
                                            {f.name}
                                          </button>
                                        );
                                      })}
                                    </div>
                                  </div>
                                )}
                                <div className="absolute inset-x-0 bottom-0 h-1 bg-[var(--line)]">
                                  <div
                                    className="h-full bg-[var(--ok)] transition-[width] duration-300"
                                    style={{ width: `${pct}%` }}
                                  />
                                </div>
                              </div>
                            );
                          };

                          const unfolderedDropKey = `unfoldered:${effectiveSubjectId}`;
                          const isUnfolderedExpanded =
                            folderBundles.length === 0 || expandedSetupFolders.has(unfolderedDropKey);

                          return (
                            <>
                              {folderBundles.map(({ folder, buckets: memberBuckets }) => {
                                const isExpanded = expandedSetupFolders.has(folder.id);
                                const memberKeys = memberBuckets.map((b) => b.key);
                                const selectedInFolder = memberKeys.filter((k) =>
                                  selectedSections.includes(k)
                                ).length;
                                const allFolderSelected =
                                  memberKeys.length > 0 && selectedInFolder === memberKeys.length;
                                const someFolderSelected =
                                  selectedInFolder > 0 && selectedInFolder < memberKeys.length;
                                const folderCards = memberBuckets.flatMap((b) => b.cards);
                                const folderMastered = folderCards.filter((c) => c.box >= 4).length;
                                const folderPct = Math.round(
                                  (folderMastered / Math.max(1, folderCards.length)) * 100
                                );

                                const folderDropKey = `folder:${folder.id}`;
                                const isDeckHoveringFolder =
                                  fcDropTarget === folderDropKey && fcDragItem?.type === 'deck';
                                const isFolderHoveringFolder =
                                  fcDropTarget === folderDropKey &&
                                  fcDragItem?.type === 'folder' &&
                                  fcDragItem.folderId !== folder.id;
                                const isFolderDragged =
                                  fcDragItem?.type === 'folder' &&
                                  fcDragItem.folderId === folder.id;

                                return (
                                  <div
                                    key={folder.id}
                                    onDragEnter={(e: DragEvent<HTMLDivElement>) => {
                                      const dragged = readFcDragItem(e);
                                      if (!dragged) {
                                        if (!hasFcDrag(e)) return;
                                      } else if (
                                        dragged.type === 'folder' &&
                                        dragged.folderId === folder.id
                                      ) {
                                        return;
                                      }
                                      e.preventDefault();
                                      e.dataTransfer.dropEffect = 'move';
                                      if (fcDropTarget !== folderDropKey) {
                                        setFcDropTarget(folderDropKey);
                                      }
                                    }}
                                    onDragOver={(e: DragEvent<HTMLDivElement>) => {
                                      const dragged = readFcDragItem(e);
                                      if (!dragged) {
                                        if (!hasFcDrag(e)) return;
                                      } else if (
                                        dragged.type === 'folder' &&
                                        dragged.folderId === folder.id
                                      ) {
                                        return;
                                      }
                                      e.preventDefault();
                                      e.dataTransfer.dropEffect = 'move';
                                      if (fcDropTarget !== folderDropKey) {
                                        setFcDropTarget(folderDropKey);
                                      }
                                    }}
                                    onDragLeave={(e: DragEvent<HTMLDivElement>) => {
                                      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                                        if (fcDropTarget === folderDropKey) setFcDropTarget(null);
                                      }
                                    }}
                                    onDrop={(e: DragEvent<HTMLDivElement>) => {
                                      e.preventDefault();
                                      e.stopPropagation();
                                      const dragged = readFcDragItem(e);
                                      clearFcDrag();
                                      if (!dragged) return;
                                      if (dragged.type === 'deck') {
                                        handleMoveDeckToFolder(
                                          folder.subjectId,
                                          dragged.deckName,
                                          folder.id,
                                          dragged.subjectId
                                        );
                                        setExpandedSetupFolders((prev) => {
                                          const next = new Set(prev);
                                          next.add(folder.id);
                                          return next;
                                        });
                                      } else if (
                                        dragged.type === 'folder' &&
                                        dragged.folderId !== folder.id
                                      ) {
                                        handleReorderDeckFolder(dragged.folderId, folder.id);
                                      }
                                    }}
                                    className={`relative overflow-hidden rounded-xl border transition-[border-color,background-color,opacity,box-shadow] ${
                                      isFolderDragged ? 'opacity-40' : ''
                                    } ${
                                      isDeckHoveringFolder || isFolderHoveringFolder
                                        ? 'border-[var(--e3)] bg-[color-mix(in_srgb,var(--e3)_10%,var(--card))] ring-2 ring-[var(--e3)]'
                                        : allFolderSelected
                                        ? 'border-[var(--e3)] bg-[color-mix(in_srgb,var(--e3)_6%,var(--card))]'
                                        : 'border-[var(--line)] bg-[var(--bg)]'
                                    }`}
                                  >
                                    <div
                                      draggable={renamingFolderId !== folder.id}
                                      onDragStart={(e: DragEvent<HTMLDivElement>) => {
                                        e.stopPropagation();
                                        startFcDrag(
                                          e,
                                          {
                                            type: 'folder',
                                            folderId: folder.id,
                                            subjectId: folder.subjectId,
                                          },
                                          folder.name
                                        );
                                      }}
                                      onDragEnd={() => {
                                        clearFcDrag();
                                      }}
                                      className="flex cursor-grab flex-wrap items-center justify-between gap-2 px-3 py-3 active:cursor-grabbing"
                                    >
                                      {renamingFolderId === folder.id ? (
                                        <form
                                          onSubmit={(e) => {
                                            e.preventDefault();
                                            handleRenameFolder(folder.id, renameFolderDraft);
                                          }}
                                          className="flex min-w-0 flex-1 items-center gap-1.5"
                                        >
                                          <Folder className="h-4 w-4 shrink-0 text-[var(--e3)]" aria-hidden="true" />
                                          <input
                                            type="text"
                                            autoFocus
                                            value={renameFolderDraft}
                                            onChange={(e) => setRenameFolderDraft(e.target.value)}
                                            className="sd-input w-48 py-1 text-xs font-bold"
                                          />
                                          <button type="submit" className="sd-btn-pri px-2.5 py-1 text-[11px]">
                                            Save
                                          </button>
                                          <button
                                            type="button"
                                            onClick={() => setRenamingFolderId(null)}
                                            className="sd-btn px-2 py-1 text-[11px]"
                                          >
                                            Cancel
                                          </button>
                                        </form>
                                      ) : (
                                        <div className="flex min-w-0 flex-1 items-center gap-2">
                                          <GripVertical
                                            className="h-4 w-4 shrink-0 text-[var(--mute)]/60 hover:text-[var(--ink)]"
                                            aria-hidden="true"
                                          />
                                          <div
                                            role="button"
                                            tabIndex={0}
                                            onClick={() =>
                                              setExpandedSetupFolders((prev) => {
                                                const next = new Set(prev);
                                                if (next.has(folder.id)) next.delete(folder.id);
                                                else next.add(folder.id);
                                                return next;
                                              })
                                            }
                                            onKeyDown={(e) => {
                                              if (e.key === 'Enter' || e.key === ' ') {
                                                e.preventDefault();
                                                setExpandedSetupFolders((prev) => {
                                                  const next = new Set(prev);
                                                  if (next.has(folder.id)) next.delete(folder.id);
                                                  else next.add(folder.id);
                                                  return next;
                                                });
                                              }
                                            }}
                                            aria-expanded={isExpanded}
                                            className="flex min-w-0 flex-1 cursor-grab select-none items-center gap-2.5 text-left active:cursor-grabbing"
                                          >
                                            {isExpanded ? (
                                              <ChevronDown className="h-4 w-4 shrink-0 text-[var(--e3)]" aria-hidden="true" />
                                            ) : (
                                              <ChevronRight className="h-4 w-4 shrink-0 text-[var(--mute)]" aria-hidden="true" />
                                            )}
                                            {isExpanded ? (
                                              <FolderOpen className="h-4 w-4 shrink-0 text-[var(--e3)]" aria-hidden="true" />
                                            ) : (
                                              <Folder className="h-4 w-4 shrink-0 text-[var(--e3)]" aria-hidden="true" />
                                            )}
                                            <div className="min-w-0">
                                              <div className="flex items-center gap-2">
                                                <span className="truncate text-sm font-bold text-[var(--ink)]">
                                                  {folder.name}
                                                </span>
                                                {isDeckHoveringFolder && (
                                                  <span className="text-[11px] font-bold text-[var(--e3)]">
                                                    Drop deck here
                                                  </span>
                                                )}
                                              </div>
                                              <div className="font-mono-num text-[11px] text-[var(--mute)] tabular-nums">
                                                {memberBuckets.length} deck{memberBuckets.length === 1 ? '' : 's'} ·{' '}
                                                {folderCards.length} cards · {folderMastered} mastered
                                              </div>
                                            </div>
                                          </div>
                                        </div>
                                      )}

                                      <div className="flex shrink-0 items-center gap-1.5">
                                        {renamingFolderId !== folder.id && (
                                          <>
                                            <button
                                              type="button"
                                              onClick={() => {
                                                setRenamingFolderId(folder.id);
                                                setRenameFolderDraft(folder.name);
                                              }}
                                              title={`Rename folder ${folder.name}`}
                                              aria-label={`Rename folder ${folder.name}`}
                                              className="sd-btn h-7 w-7 p-0 text-[var(--mute)] hover:text-[var(--ink)]"
                                            >
                                              <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                                            </button>
                                            <button
                                              type="button"
                                              onClick={() => handleDeleteDeckFolder(folder.id)}
                                              title={`Remove folder ${folder.name} (keeps decks)`}
                                              aria-label={`Remove folder ${folder.name}`}
                                              className="sd-btn h-7 w-7 p-0 text-[var(--mute)] hover:text-[var(--bad)]"
                                            >
                                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                                            </button>
                                          </>
                                        )}
                                        {memberBuckets.length > 0 && (
                                          <button
                                            type="button"
                                            onClick={() => {
                                              if (allFolderSelected) {
                                                setSelectedSections((prev) =>
                                                  prev.filter((k) => !memberKeys.includes(k))
                                                );
                                              } else {
                                                setSelectedSections((prev) =>
                                                  Array.from(new Set([...prev, ...memberKeys]))
                                                );
                                              }
                                            }}
                                            className={`cursor-pointer rounded-lg border px-2.5 py-1 text-xs font-semibold transition-colors whitespace-nowrap ${
                                              allFolderSelected
                                                ? 'border-[var(--e3)] bg-[var(--e3)] text-white'
                                                : someFolderSelected
                                                ? 'border-[var(--e3)] bg-[color-mix(in_srgb,var(--e3)_12%,var(--card))] text-[var(--e3)]'
                                                : 'border-[var(--line)] bg-[var(--card)] text-[var(--ink)] hover:border-[var(--mute)]'
                                            }`}
                                          >
                                            {allFolderSelected
                                              ? 'Selected ✓'
                                              : someFolderSelected
                                              ? `${selectedInFolder}/${memberBuckets.length}`
                                              : 'Select Folder'}
                                          </button>
                                        )}
                                      </div>
                                    </div>

                                    {isExpanded && (
                                      <div className="border-t border-[var(--line)] bg-[var(--card)] p-3">
                                        {memberBuckets.length === 0 ? (
                                          <div className="rounded-lg border border-dashed border-[var(--line)] py-5 text-center text-xs text-[var(--mute)]">
                                            Drag &amp; drop decks here to add them to this folder
                                          </div>
                                        ) : (
                                          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                                            {memberBuckets.map((b) => renderSetupDeckCard(b))}
                                          </div>
                                        )}
                                      </div>
                                    )}

                                    <div className="h-1 w-full bg-[var(--line)]">
                                      <div
                                        className="h-full bg-[var(--ok)] transition-[width] duration-300"
                                        style={{ width: `${folderPct}%` }}
                                      />
                                    </div>
                                  </div>
                                );
                              })}

                              {(unfolderedBuckets.length > 0 ||
                                (folderBundles.length > 0 && fcDragItem?.type === 'deck')) && (
                                folderBundles.length > 0 ? (
                                  <div
                                    onDragEnter={(e: DragEvent<HTMLDivElement>) => {
                                      const dragged = readFcDragItem(e);
                                      if (!dragged) {
                                        if (!hasFcDrag(e)) return;
                                      } else if (dragged.type !== 'deck') {
                                        return;
                                      }
                                      e.preventDefault();
                                      e.dataTransfer.dropEffect = 'move';
                                      if (fcDropTarget !== unfolderedDropKey) {
                                        setFcDropTarget(unfolderedDropKey);
                                      }
                                    }}
                                    onDragOver={(e: DragEvent<HTMLDivElement>) => {
                                      const dragged = readFcDragItem(e);
                                      if (!dragged) {
                                        if (!hasFcDrag(e)) return;
                                      } else if (dragged.type !== 'deck') {
                                        return;
                                      }
                                      e.preventDefault();
                                      e.dataTransfer.dropEffect = 'move';
                                      if (fcDropTarget !== unfolderedDropKey) {
                                        setFcDropTarget(unfolderedDropKey);
                                      }
                                    }}
                                    onDragLeave={(e: DragEvent<HTMLDivElement>) => {
                                      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                                        if (fcDropTarget === unfolderedDropKey) {
                                          setFcDropTarget(null);
                                        }
                                      }
                                    }}
                                    onDrop={(e: DragEvent<HTMLDivElement>) => {
                                      e.preventDefault();
                                      const dragged = readFcDragItem(e);
                                      clearFcDrag();
                                      if (dragged?.type === 'deck') {
                                        handleMoveDeckToFolder(
                                          effectiveSubjectId,
                                          dragged.deckName,
                                          null,
                                          dragged.subjectId
                                        );
                                        setExpandedSetupFolders((prev) => {
                                          const next = new Set(prev);
                                          next.add(unfolderedDropKey);
                                          return next;
                                        });
                                      }
                                    }}
                                    className={`overflow-hidden rounded-xl border transition-all ${
                                      fcDropTarget === unfolderedDropKey
                                        ? 'border-[var(--e3)] bg-[color-mix(in_srgb,var(--e3)_10%,var(--card))] ring-2 ring-[var(--e3)]'
                                        : 'border-[var(--line)] bg-[var(--bg)]'
                                    }`}
                                  >
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setExpandedSetupFolders((prev) => {
                                          const next = new Set(prev);
                                          if (next.has(unfolderedDropKey)) next.delete(unfolderedDropKey);
                                          else next.add(unfolderedDropKey);
                                          return next;
                                        })
                                      }
                                      aria-expanded={isUnfolderedExpanded}
                                      className="flex w-full cursor-pointer items-center justify-between gap-2 px-3.5 py-2.5 text-left"
                                    >
                                      <span className="flex items-center gap-2 text-xs font-bold text-[var(--mute)]">
                                        {isUnfolderedExpanded ? (
                                          <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                                        ) : (
                                          <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                                        )}
                                        <Layers className="h-3.5 w-3.5" aria-hidden="true" />
                                        <span>Other Decks ({unfolderedBuckets.length})</span>
                                        {fcDropTarget === unfolderedDropKey && (
                                          <span className="font-bold text-[var(--e3)]">
                                            · Drop to remove from folder
                                          </span>
                                        )}
                                      </span>
                                      <span className="font-mono-num text-[11px] text-[var(--mute)] tabular-nums">
                                        {unfolderedBuckets.reduce((s, b) => s + b.cards.length, 0)} cards
                                      </span>
                                    </button>
                                    {isUnfolderedExpanded && (
                                      <div className="border-t border-[var(--line)] bg-[var(--card)] p-3">
                                        {unfolderedBuckets.length === 0 ? (
                                          <div className="rounded-lg border border-dashed border-[var(--line)] py-4 text-center text-xs text-[var(--mute)]">
                                            Drop a deck here to move it out of its folder
                                          </div>
                                        ) : (
                                          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                                            {unfolderedBuckets.map((b) => renderSetupDeckCard(b))}
                                          </div>
                                        )}
                                      </div>
                                    )}
                                  </div>
                                ) : (
                                  <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                                    {unfolderedBuckets.map((b) => renderSetupDeckCard(b))}
                                  </div>
                                )
                              )}

                              {(folderBundles.length > 0 || unfolderedBuckets.length > 0) && (
                                <p className="pt-1 text-[11px] text-[var(--mute)]">
                                  Tip: Drag decks into folders, out to Other Decks, or onto another subject in the sidebar. Drag folders to reorder.
                                </p>
                              )}
                            </>
                          );
                        })()}
                      </div>
                    </div>
                  </>
                )}
              </div>
            </div>
          </>
        )}

        {/* ACTIVE FLASHCARD PLAYER (Original 3D Flip + Three-dots Menu + Type/Cloze/Shuffle) */}
        {screen === 'play' && currentCard && (
          <div className="space-y-4">
            {/* Top Bar (.ftop) */}
            <div className="flex items-center gap-3">
              <button
                type="button"
                aria-label="Back to decks"
                onClick={() => {
                  setHasPausedSession(queue.length > 0);
                  setMenuOpen(false);
                  setScreen('setup');
                }}
                className="sd-btn h-10 w-10 shrink-0 rounded-full p-0"
              >
                <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              </button>

              <span
                className={`text-xs font-semibold whitespace-nowrap ${
                  studyAlgo === 'cram' ? 'text-[var(--e2)]' : 'text-[var(--e3)]'
                }`}
              >
                {studyAlgo === 'smart' ? 'Smart review' : 'Cram'}
              </span>

              <div className="font-mono-num flex-1 text-center text-sm font-semibold text-[var(--mute)] tabular-nums">
                {shuffleToast
                  ? 'Shuffled!'
                  : `${Math.min(doneCount + 1, totalInRound)} of ${totalInRound}`}
                {!shuffleToast && studyTracker.activeSeconds > 0 && (
                  <span className="ml-2 text-xs font-normal text-[var(--mute)]">
                    ·{' '}
                    {studyTracker.pausedReason === 'idle'
                      ? 'Paused (idle)'
                      : `Studied ${formatStudyDurationShort(studyTracker.activeSeconds)}`}
                  </span>
                )}
              </div>

              {/* Three-dots Actions Dropdown (.menuw) */}
              <div className="relative" ref={menuRef}>
                <button
                  type="button"
                  aria-haspopup="true"
                  aria-expanded={menuOpen}
                  aria-label="More actions"
                  onClick={() => setMenuOpen((v) => !v)}
                  className="sd-btn h-10 w-10 shrink-0 rounded-full p-0"
                >
                  <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
                </button>

                {menuOpen && (
                  <div
                    role="menu"
                    className="sd-card absolute right-0 top-12 z-40 w-64 space-y-1 p-2 shadow-xl"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setFlipped(false);
                        setShowHint(true);
                        setMenuOpen(false);
                      }}
                      className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-left text-sm font-medium text-[var(--ink)] hover:bg-[var(--bg)]"
                    >
                      <Eye className="h-3.5 w-3.5 text-[var(--e3)]" aria-hidden="true" />
                      <span>Show hint</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        toggleFlagCard(currentCard.id);
                        setMenuOpen(false);
                      }}
                      className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-left text-sm font-medium text-[var(--ink)] hover:bg-[var(--bg)]"
                    >
                      <Flag
                        className={`h-3.5 w-3.5 ${currentCard.flagged ? 'text-[var(--e2)]' : 'text-[var(--mute)]'}`}
                        aria-hidden="true"
                      />
                      <span>{currentCard.flagged ? 'Unflag card' : 'Flag card'}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setEditModalCardId(currentCard.id);
                        setEditQ(currentCard.q);
                        setEditA(currentCard.a);
                        setEditTopicId(currentCard.topicId || '');
                        setEditSectionName(currentCard.sectionName || 'Core Deck');
                        setMenuOpen(false);
                      }}
                      className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-left text-sm font-medium text-[var(--ink)] hover:bg-[var(--bg)]"
                    >
                      <Edit3 className="h-3.5 w-3.5 text-[var(--mute)]" aria-hidden="true" />
                      <span>Edit card</span>
                    </button>

                    <div className="mt-1 border-t border-[var(--line)] px-3 pt-2 pb-1 text-[11px] font-bold uppercase tracking-wider text-[var(--mute)]">
                      Study options
                    </div>

                    <button
                      type="button"
                      disabled={queue.length < 2}
                      onClick={handleShuffleDeckInPlayer}
                      className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-left text-sm font-medium text-[var(--ink)] hover:bg-[var(--bg)] disabled:opacity-40"
                    >
                      <Shuffle className="h-3.5 w-3.5 text-[var(--e3)]" aria-hidden="true" />
                      <span>Shuffle all cards</span>
                    </button>

                    <label className="sd-sw rounded-lg px-3 py-2 text-sm font-medium text-[var(--ink)] hover:bg-[var(--bg)]">
                      <span>Reverse cards</span>
                      <input
                        type="checkbox"
                        checked={optReverse}
                        onChange={(e) => setOptReverse(e.target.checked)}
                      />
                      <span className="sd-sw-track" aria-hidden="true" />
                    </label>

                    <label className="sd-sw rounded-lg px-3 py-2 text-sm font-medium text-[var(--ink)] hover:bg-[var(--bg)]">
                      <span>Type answer first</span>
                      <input
                        type="checkbox"
                        checked={optTypeFirst}
                        onChange={(e) => setOptTypeFirst(e.target.checked)}
                      />
                      <span className="sd-sw-track" aria-hidden="true" />
                    </label>

                    <label className="sd-sw rounded-lg px-3 py-2 text-sm font-medium text-[var(--ink)] hover:bg-[var(--bg)]">
                      <span>Fill in the blank</span>
                      <input
                        type="checkbox"
                        checked={optCloze}
                        onChange={(e) => setOptCloze(e.target.checked)}
                      />
                      <span className="sd-sw-track" aria-hidden="true" />
                    </label>
                  </div>
                )}
              </div>
            </div>

            {/* Session Progress Bar (.bar2) */}
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--line)]">
              <div
                className="h-full rounded-full transition-[width] duration-500"
                style={{
                  width: `${Math.round((doneCount / Math.max(1, totalInRound)) * 100)}%`,
                  backgroundColor: studyAlgo === 'cram' ? 'var(--e2)' : 'var(--ok)',
                }}
              />
            </div>

            {/* 3D Flip Card Stage (.fc3) */}
            <div
              ref={cardRef}
              tabIndex={0}
              role="button"
              aria-label="Flashcard. Press Space to flip"
              aria-pressed={flipped}
              style={{ '--fc-accent': currentSubjectColor } as React.CSSProperties}
              className={`fc3 ${flipped ? 'fc3-flipped' : ''} ${
                animPhase === 'in'
                  ? 'fc3-in'
                  : animPhase === 'in-r'
                  ? 'fc3-in-r'
                  : animPhase === 'in-l'
                  ? 'fc3-in-l'
                  : animPhase === 'out-l'
                  ? 'fc3-out-l'
                  : animPhase === 'out-r'
                  ? 'fc3-out-r'
                  : ''
              }`}
              onPointerDown={(e) => {
                pointerStartRef.current = { x: e.clientX, y: e.clientY };
              }}
              onPointerUp={(e) => {
                const start = pointerStartRef.current;
                pointerStartRef.current = null;
                if (!start) return;
                const dx = e.clientX - start.x;
                const dy = e.clientY - start.y;
                if (Math.abs(dx) > 50 && Math.abs(dy) < 45 && queue.length >= 2) {
                  swipeLockRef.current = true;
                  window.setTimeout(() => {
                    swipeLockRef.current = false;
                  }, 100);
                  stepCard(dx < 0 ? 1 : -1);
                }
              }}
              onPointerCancel={() => {
                pointerStartRef.current = null;
              }}
              onClick={() => {
                if (swipeLockRef.current) {
                  swipeLockRef.current = false;
                  return;
                }
                if (typeof window !== 'undefined' && window.getSelection()?.toString().trim()) {
                  return;
                }
                flipCard();
              }}
            >
              <div className="fc3-inner">
                {/* Front Face */}
                <div className="fc3-face">
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className="text-xs font-bold uppercase tracking-wider"
                      style={{ color: 'var(--fc-accent)' }}
                    >
                      {currentCard.sectionName || 'Core Deck'}
                    </span>
                    <span className="font-mono-num text-xs text-[var(--mute)]">
                      {currentCard.flagged ? '⚑ Flagged · ' : ''}Box {currentCard.box}/5
                    </span>
                  </div>

                  {clozeParts ? (
                    <div className="my-auto py-3 text-center">
                      <p className="mb-2 text-sm text-[var(--mute)]">{renderRichInline(currentCard.q, { hideHighlights: true })}</p>
                      <div className="font-display text-lg font-semibold leading-relaxed text-[var(--ink)] sm:text-xl">
                        {clozeParts.map((part, idx) => {
                          if (!part.isBlank) {
                            return <span key={idx}>{renderRichInline(part.text, { hideHighlights: true })}</span>;
                          }
                          const blankUnderscores = formatWordCountUnderscores(part.text);
                          return (
                            <span
                              key={idx}
                              className="sd-cloze-gap font-mono-num"
                              style={{
                                minWidth: `${Math.max(4, Math.min(blankUnderscores.length + 1, 18))}ch`,
                              }}
                            >
                              {showHint ? hintOf(part.text) : blankUnderscores}
                            </span>
                          );
                        })}
                      </div>
                    </div>
                  ) : (
                    <div className="my-auto py-4 text-center">
                      <div className="font-display text-xl font-bold leading-snug text-[var(--ink)] sm:text-2xl">
                        {renderRichInline(optReverse ? currentCard.a : currentCard.q, { hideHighlights: true })}
                      </div>
                      {showHint && (
                        <p className="mt-3 font-display text-sm tracking-wider text-[var(--mute)]">
                          Hint: {hintOf(optReverse ? currentCard.q : currentCard.a)}
                        </p>
                      )}
                    </div>
                  )}

                  <div className="text-center text-xs text-[var(--mute)]">
                    {showHint
                      ? 'Hint shown · Tap to flip'
                      : clozeParts
                      ? 'Fill in the blank · Tap to flip'
                      : 'Tap or press Space to flip'}
                  </div>
                </div>

                {/* Back Face */}
                <div className="fc3-face fc3-back">
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className="text-xs font-bold uppercase tracking-wider"
                      style={{ color: 'var(--fc-accent)' }}
                    >
                      {currentCard.sectionName || 'Core Deck'} · Answer
                    </span>
                    <span className="font-mono-num text-xs text-[var(--mute)]">
                      Box {currentCard.box}/5
                    </span>
                  </div>

                  <p className="mt-3 text-center text-sm text-[var(--mute)]">
                    {renderRichInline(optReverse ? currentCard.a : currentCard.q, { hideHighlights: true })}
                  </p>

                  <div className="my-auto py-3 text-center">
                    {clozeParts ? (
                      <div className="font-display text-lg font-bold leading-relaxed text-[var(--ink)] sm:text-xl">
                        {clozeParts.map((part, idx) =>
                          part.isBlank ? (
                            <span
                              key={idx}
                              className="underline decoration-2 underline-offset-4 decoration-[var(--fc-accent)] font-extrabold"
                            >
                              {part.text}
                            </span>
                          ) : (
                            <span key={idx}>{renderRichInline(part.text, { hideHighlights: true })}</span>
                          )
                        )}
                      </div>
                    ) : (
                      <div className="font-display text-xl font-bold leading-snug text-[var(--ink)] sm:text-2xl">
                        {renderRichInline(optReverse ? currentCard.q : currentCard.a, { hideHighlights: true })}
                      </div>
                    )}

                    {writtenSnapshot && (
                      <div className="mt-3 flex flex-col items-center gap-1">
                        <div
                          className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold ${
                            typedChecking
                              ? 'border-[var(--e3)] text-[var(--e3)]'
                              : typedCorrect === true
                              ? 'border-[var(--ok)] text-[var(--ok)]'
                              : typedCorrect === false
                              ? 'border-[var(--bad)] text-[var(--bad)]'
                              : 'border-[var(--line)] text-[var(--mute)]'
                          }`}
                        >
                          {typedCorrect === true ? (
                            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                          ) : typedCorrect === false ? (
                            <XCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                          ) : null}
                          <span>
                            {typedChecking
                              ? `Checking answer: ${writtenSnapshot}…`
                              : `You wrote: ${writtenSnapshot}`}
                          </span>
                        </div>
                        {typedReason && !typedChecking && (
                          <p className="max-w-md text-center text-[11px] text-[var(--mute)]">
                            {typedReason}
                          </p>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="text-center text-xs text-[var(--mute)]">
                    Rate below to schedule next review
                  </div>
                </div>
              </div>
            </div>

            {/* Prev / Next Navigation Row */}
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                disabled={queue.length < 2 || busy}
                onClick={() => stepCard(-1)}
                className="sd-btn rounded-full px-4 py-2 text-xs whitespace-nowrap"
              >
                ‹ Prev
              </button>
              <span className="hidden text-center text-xs text-[var(--mute)] sm:inline">
                Swipe or use ← → to flick through · 1–4 to rate
              </span>
              <button
                type="button"
                disabled={queue.length < 2 || busy}
                onClick={() => stepCard(1)}
                className="sd-btn rounded-full px-4 py-2 text-xs whitespace-nowrap"
              >
                Next ›
              </button>
            </div>

            {/* Type Answer First Input */}
            {optTypeFirst && !seenAnswer && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  flipCard();
                }}
                className="space-y-2"
              >
                <textarea
                  rows={2}
                  value={typedAnswer}
                  onChange={(e) => {
                    studyTracker.pingActivity();
                    setTypedAnswer(e.target.value);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      flipCard();
                    }
                  }}
                  placeholder={
                    clozeParts
                      ? 'Type the missing word(s), then press Enter to flip'
                      : 'Type your answer from memory, then press Enter to flip'
                  }
                  className="sd-input text-sm"
                />
              </form>
            )}

            {/* Flip / Rating Action Buttons */}
            {!seenAnswer ? (
              <button
                type="button"
                onClick={flipCard}
                className="sd-btn-pri w-full rounded-2xl py-3.5 text-base font-bold"
              >
                Show answer
              </button>
            ) : (
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => rateCurrentCard(1)}
                  className="sd-btn sd-rate-btn flex-col rounded-2xl border-[var(--bad)] py-2.5 text-xs"
                >
                  <span className="text-sm font-bold text-[var(--bad)]">1 · Again</span>
                  <span className="text-[11px] font-normal text-[var(--mute)]">
                    {nextIntervalLabel(currentCard.box, 1, studyAlgo)}
                  </span>
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => rateCurrentCard(2)}
                  className="sd-btn sd-rate-btn flex-col rounded-2xl border-[var(--e2)] py-2.5 text-xs"
                >
                  <span className="text-sm font-bold text-[var(--e2)]">2 · Hard</span>
                  <span className="text-[11px] font-normal text-[var(--mute)]">
                    {nextIntervalLabel(currentCard.box, 2, studyAlgo)}
                  </span>
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => rateCurrentCard(3)}
                  className="sd-btn sd-rate-btn flex-col rounded-2xl border-[var(--e3)] py-2.5 text-xs"
                >
                  <span className="text-sm font-bold text-[var(--e3)]">3 · Good</span>
                  <span className="text-[11px] font-normal text-[var(--mute)]">
                    {nextIntervalLabel(currentCard.box, 3, studyAlgo)}
                  </span>
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => rateCurrentCard(4)}
                  className="sd-btn sd-rate-btn flex-col rounded-2xl border-[var(--ok)] py-2.5 text-xs"
                >
                  <span className="text-sm font-bold text-[var(--ok)]">4 · Easy</span>
                  <span className="text-[11px] font-normal text-[var(--mute)]">
                    {nextIntervalLabel(currentCard.box, 4, studyAlgo)}
                  </span>
                </button>
              </div>
            )}
          </div>
        )}

        {/* SESSION COMPLETE SUMMARY SCREEN */}
        {screen === 'summary' && (
          <div className="space-y-5">
            <div className="sd-card sd-complete-enter p-7 text-center">
              <CheckCircle2 className="sd-check-pop mx-auto h-10 w-10 text-[var(--ok)]" aria-hidden="true" />
              <h2 className="font-display mt-3 text-2xl font-extrabold text-[var(--ink)]">
                Session complete
              </h2>
              <div className="mt-5 grid grid-cols-3 gap-3">
                <div className="rounded-xl bg-[var(--bg)] p-3">
                  <div className="font-display text-2xl font-extrabold text-[var(--e3)]">
                    {goodCount}
                  </div>
                  <div className="text-xs text-[var(--mute)]">Good / Hard</div>
                </div>
                <div className="rounded-xl bg-[var(--bg)] p-3">
                  <div className="font-display text-2xl font-extrabold text-[var(--ok)]">
                    {easyCount}
                  </div>
                  <div className="text-xs text-[var(--mute)]">Easy</div>
                </div>
                <div className="rounded-xl bg-[var(--bg)] p-3">
                  <div className="font-display text-2xl font-extrabold text-[var(--bad)]">
                    {againCards.length}
                  </div>
                  <div className="text-xs text-[var(--mute)]">Needed retries</div>
                </div>
              </div>

              <div className="mt-6 flex flex-wrap justify-center gap-2.5">
                {againCards.length > 0 && (
                  <button
                    type="button"
                    onClick={() => launchSession(againCards)}
                    className="sd-btn-pri px-4 py-2 text-xs"
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Redo missed cards ({againCards.length})</span>
                  </button>
                )}
                {onLaunchProgressive && basePool.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      const pickedNames = sectionBuckets
                        .filter((b) => selectedSections.includes(b.key))
                        .map((b) => b.name);
                      const names = pickedNames.length > 0 ? pickedNames : sectionBuckets.map((b) => b.name);
                      onLaunchProgressive(names, activeSubjectObj?.name || 'Flashcards');
                    }}
                    className="sd-btn px-4 py-2 text-xs font-semibold"
                  >
                    <Brain className="h-3.5 w-3.5 text-[var(--e3)]" aria-hidden="true" />
                    <span>
                      {againCards.length > 0
                        ? `Practice Missed (${againCards.length})`
                        : 'Practice Deck'}
                    </span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => launchSession(basePool)}
                  className="sd-btn px-4 py-2 text-xs"
                >
                  Study Deck Again
                </button>
                <button
                  type="button"
                  onClick={() => setScreen('setup')}
                  className="sd-btn px-4 py-2 text-xs"
                >
                  Back to decks
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (onLaunchLiveArena) {
                      const pickedNames = sectionBuckets
                        .filter((b) => selectedSections.includes(b.key))
                        .map((b) => b.name);
                      const names = pickedNames.length > 0 ? pickedNames : sectionBuckets.map((b) => b.name);
                      onLaunchLiveArena(names, activeSubjectObj?.name, effectiveSubjectId);
                    } else {
                      onNavigate('quiz');
                    }
                  }}
                  className="sd-btn px-4 py-2 text-xs"
                >
                  <Gamepad2 className="h-3.5 w-3.5 text-[var(--e2)]" aria-hidden="true" />
                  <span>Live Arena</span>
                </button>
              </div>
            </div>

            {againCards.length > 0 && (
              <div className="sd-card p-5">
                <h3 className="font-display text-base font-bold text-[var(--ink)]">
                  Cards that needed another go
                </h3>
                <div className="mt-3 divide-y divide-[var(--line)]">
                  {againCards.map((c) => (
                    <div key={c.id} className="py-2.5 text-sm">
                      <div className="font-semibold text-[var(--ink)]">{renderRichInline(c.q, { hideHighlights: true })}</div>
                      <div className="text-xs text-[var(--mute)]">{renderRichInline(c.a, { hideHighlights: true })}</div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* BROWSE & MANAGE SCREEN (Original Tree Browser + Multi-Select + Quick Add) */}
        {screen === 'manage' && (() => {
          const allVisibleSelected =
            manageFilteredCards.length > 0 &&
            manageFilteredCards.every((c) => selectedManageIds.has(c.id));
          const nowMsManage = Date.now();
          const activeSelCount = selectedManageIds.size;

          const renderManageCardRow = (card: StudyFlashcard, showDeckMeta = true) => {
            const subjName = subjById.get(card.subjectId)?.name || 'General';
            const checked = selectedManageIds.has(card.id);
            const dueLabel = formatDueLabel(card.dueAt, Math.max(1, card.reps || 0), nowMsManage);
            const boxDotColor =
              card.box >= 4 ? 'var(--ok)' : card.box <= 2 ? 'var(--e2)' : 'var(--e3)';

            return (
              <div
                key={card.id}
                data-fc-card-row="true"
                data-fc-card-id={card.id}
                onPointerDown={(e) => {
                  if (e.button !== 0) return;
                  const targetEl = e.target as HTMLElement | null;
                  if (targetEl?.closest('button, a, input, select, textarea, label')) return;
                  dragSelectRef.current = {
                    active: true,
                    anchorId: card.id,
                    dragged: false,
                    mode: selectedManageIds.has(card.id) ? 'deselect' : 'select',
                    preSelection: new Set(selectedManageIds),
                    justDragged: false,
                    startX: e.clientX,
                    startY: e.clientY,
                  };
                }}
                className={`group flex select-none items-start justify-between gap-4 px-4 py-3.5 transition-colors hover:bg-[var(--bg)]/55 ${
                  checked ? 'bg-[color-mix(in_srgb,var(--e3)_8%,var(--card))]' : ''
                }`}
              >
                <div className="flex min-w-0 flex-1 items-start gap-3">
                  <button
                    type="button"
                    data-fc-card-checkbox="true"
                    onClick={() =>
                      setSelectedManageIds((prev) => {
                        const next = new Set(prev);
                        if (next.has(card.id)) next.delete(card.id);
                        else next.add(card.id);
                        return next;
                      })
                    }
                    aria-label={checked ? 'Deselect card' : 'Select card'}
                    className={`mt-0.5 shrink-0 cursor-pointer transition-opacity ${
                      checked
                        ? 'text-[var(--e3)] opacity-100'
                        : 'text-[var(--mute)] opacity-45 hover:text-[var(--e3)] group-hover:opacity-100'
                    }`}
                  >
                    {checked ? (
                      <CheckSquare className="h-4 w-4" aria-hidden="true" />
                    ) : (
                      <Square className="h-4 w-4" aria-hidden="true" />
                    )}
                  </button>

                  <div className="grid min-w-0 flex-1 gap-1.5 sm:grid-cols-2 sm:gap-5">
                    <div className="min-w-0">
                      <div className="text-[13.5px] font-semibold leading-snug text-[var(--ink)]">
                        {card.q}
                      </div>
                      <div className="font-mono-num mt-1 flex flex-wrap items-center gap-x-2 text-[11px] text-[var(--mute)] tabular-nums">
                        <span className="inline-flex items-center gap-1">
                          <span
                            className="h-1.5 w-1.5 rounded-full"
                            style={{ backgroundColor: boxDotColor }}
                          />
                          Box {card.box}/5
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{dueLabel}</span>
                        {showDeckMeta && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="truncate">{card.sectionName || subjName}</span>
                          </>
                        )}
                        {card.flagged && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-semibold text-[var(--e2)]">Flagged</span>
                          </>
                        )}
                      </div>
                    </div>
                    <div className="min-w-0 text-[13px] leading-relaxed text-[var(--ink)]/80 sm:border-l sm:border-[var(--line)]/60 sm:pl-4">
                      {card.a}
                    </div>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-1 opacity-70 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                  <button
                    type="button"
                    onClick={() => toggleFlagCard(card.id)}
                    aria-label="Toggle flag"
                    title="Flag card"
                    className={`flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg transition-colors hover:bg-[var(--bg)] ${
                      card.flagged ? 'text-[var(--e2)]' : 'text-[var(--mute)] hover:text-[var(--ink)]'
                    }`}
                  >
                    <Flag className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setEditModalCardId(card.id);
                      setEditQ(card.q);
                      setEditA(card.a);
                      setEditTopicId('');
                      setEditSectionName(card.sectionName || 'Core Deck');
                    }}
                    aria-label="Edit card"
                    title="Edit card"
                    className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-[var(--mute)] transition-colors hover:bg-[var(--bg)] hover:text-[var(--ink)]"
                  >
                    <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={() => deleteCard(card.id)}
                    aria-label="Delete card"
                    title="Delete card"
                    className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-[var(--mute)] transition-colors hover:bg-[var(--bg)] hover:text-[var(--bad)]"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              </div>
            );
          };

          const activeAddSubjId = effectiveSubjectId || addSubjectId || workspace.subjects[0]?.id || '';

          return (
            <div className="space-y-5">
              {/* Top Manage Header */}
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--line)] pb-3.5">
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => setScreen('setup')}
                    className="sd-btn h-9 w-9 rounded-full p-0"
                    aria-label="Back to flashcards"
                  >
                    <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                  </button>
                  {embedded ? (
                    <div className="flex flex-wrap items-center gap-2.5">
                      {activeSubjectObj && (
                        <span
                          className="h-2.5 w-2.5 shrink-0 rounded-full"
                          style={{ backgroundColor: activeSubjectObj.color || '#64748B' }}
                          aria-hidden="true"
                        />
                      )}
                      <h2 className="font-display text-lg font-extrabold text-[var(--ink)]">
                        {activeSubjectObj?.name || UNCATEGORIZED_SUBJECT_LABEL} — Cards &amp; Folders
                      </h2>
                      <span className="font-mono-num text-xs text-[var(--mute)] tabular-nums">
                        {subjectCards.length} cards
                      </span>
                    </div>
                  ) : (
                    <div>
                      <h1 className="font-display text-xl font-extrabold text-[var(--ink)] sm:text-2xl">
                        {activeSubjectObj?.name || 'Subject'} — Cards &amp; Folders
                      </h1>
                      <p className="text-xs text-[var(--mute)]">
                        Browse, edit, and organize cards inside {activeSubjectObj?.name || 'this subject'}.
                      </p>
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="sd-seg" role="tablist" aria-label="Manage mode">
                    <button
                      type="button"
                      aria-pressed={manageSubTab === 'browse'}
                      onClick={() => setManageSubTab('browse')}
                      className="sd-seg-btn"
                    >
                      Browse ({subjectCards.length})
                    </button>
                    <button
                      type="button"
                      aria-pressed={manageSubTab === 'add'}
                      onClick={() => setManageSubTab('add')}
                      className="sd-seg-btn"
                    >
                      + Add Cards
                    </button>
                  </div>

                  {!embedded && (
                    <button
                      type="button"
                      onClick={() => handleOpenCreateFolder()}
                      className="sd-btn px-3 py-1.5 text-xs whitespace-nowrap"
                    >
                      <FolderPlus className="h-3.5 w-3.5 text-[var(--e3)]" aria-hidden="true" />
                      <span>+ New Folder</span>
                    </button>
                  )}

                  {manageFilteredCards.length > 0 && (
                    <button
                      type="button"
                      onClick={handleExportVisibleTsv}
                      className="sd-btn px-3 py-1.5 text-xs whitespace-nowrap"
                    >
                      <Download className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Export TSV</span>
                    </button>
                  )}

                  {!embedded && (() => {
                    const manageSubjId =
                      selectedSubjectId && selectedSubjectId !== 'ALL'
                        ? selectedSubjectId
                        : subjectCards[0]?.subjectId || workspace.subjects[0]?.id || '';
                    const manageSec =
                      manageSectionFilter !== 'ALL' ? manageSectionFilter : 'ALL';
                    const manageTopic =
                      manageTopicFilter !== 'ALL' && manageTopicFilter !== '__unlinked__'
                        ? manageTopicFilter
                        : 'ALL';
                    const manageShare =
                      manageSubjId && getExistingDeckShare
                        ? getExistingDeckShare(manageSubjId, manageSec, manageTopic)
                        : null;
                    const busyKey = 'manage-top';
                    const isBusy = deckPublishBusyKey === busyKey;
                    if (!manageShare || !onPublishDeckChanges) return null;
                    return (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => {
                          setDeckPublishBusyKey(busyKey);
                          void onPublishDeckChanges(manageSubjId, manageSec, manageTopic).then(
                            (res) => {
                              setDeckPublishBusyKey(null);
                              if (res.ok) {
                                setMoveFeedback(
                                  `Published updated deck to Community Share #${
                                    res.shareCode || manageShare.shareCode
                                  }.`
                                );
                              } else if (res.error) {
                                setMoveFeedback(res.error);
                              }
                            }
                          );
                        }}
                        title={`Update Community Share #${manageShare.shareCode}`}
                        className="sd-btn-pri px-3 py-1.5 text-xs whitespace-nowrap"
                      >
                        <RefreshCw
                          className={`h-3.5 w-3.5 ${isBusy ? 'animate-spin' : ''}`}
                          aria-hidden="true"
                        />
                        <span>{isBusy ? 'Publishing…' : 'Publish Changes'}</span>
                      </button>
                    );
                  })()}

                  {embedded ? (
                    <button
                      type="button"
                      onClick={() => handleOpenCreateFolder()}
                      className="sd-btn px-3 py-1.5 text-xs whitespace-nowrap"
                    >
                      <FolderPlus className="h-3.5 w-3.5 text-[var(--e3)]" aria-hidden="true" />
                      <span>+ Folder</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={onOpenImport}
                      className="sd-btn px-3.5 py-1.5 text-xs whitespace-nowrap"
                    >
                      <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Full Importer</span>
                    </button>
                  )}
                </div>
              </div>

              {inlineNewFolderOpen && (
                <form
                  onSubmit={handleQuickCreateFolder}
                  className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--e3)]/45 bg-[var(--card)] p-3"
                >
                  <FolderPlus className="h-4 w-4 shrink-0 text-[var(--e3)]" aria-hidden="true" />
                  {sortedSubjects.length > 1 && (
                    <select
                      aria-label="Folder subject"
                      value={inlineNewFolderSubjectId || activeAddSubjId}
                      onChange={(e) => setInlineNewFolderSubjectId(e.target.value)}
                      className="sd-input w-auto max-w-[180px] py-1.5 text-xs font-semibold"
                    >
                      {sortedSubjects.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </select>
                  )}
                  <input
                    type="text"
                    autoFocus
                    value={inlineNewFolderName}
                    onChange={(e) => setInlineNewFolderName(e.target.value)}
                    placeholder="New folder name…"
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
                    className="sd-btn px-3 py-1.5 text-xs"
                  >
                    Cancel
                  </button>
                </form>
              )}

              {moveFeedback && (
                <div
                  role="status"
                  className="flex items-center justify-between gap-2 rounded-xl border border-[var(--ok)] bg-[color-mix(in_srgb,var(--ok)_9%,var(--card))] px-4 py-2.5 text-xs font-semibold text-[var(--ink)]"
                >
                  <span>{moveFeedback}</span>
                  <div className="flex items-center gap-2">
                    {moveFeedback.startsWith('Created MCQ Quiz set') && (
                      <button
                        type="button"
                        onClick={() => onNavigate('mcq')}
                        className="cursor-pointer font-bold text-[var(--e3)] hover:underline whitespace-nowrap"
                      >
                        View Quiz Set →
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setMoveFeedback(null)}
                      aria-label="Dismiss message"
                      className="cursor-pointer text-[var(--mute)] hover:text-[var(--ink)]"
                    >
                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              )}

              <div
                className={
                  embedded
                    ? 'space-y-4'
                    : `grid items-start gap-6 transition-all ${
                        fcSidebarCollapsed ? 'lg:grid-cols-[44px_1fr]' : 'lg:grid-cols-[248px_1fr]'
                      }`
                }
              >
                {!embedded && renderSubjectSidebar()}

                <div className="min-w-0 space-y-4">
              {/* ADD CARDS TAB */}
              {manageSubTab === 'add' && (
                <div className="grid gap-5 lg:grid-cols-2">
                  <form onSubmit={handleAddSingleCard} className="sd-card space-y-3 p-5">
                    <h2 className="font-display text-lg font-bold text-[var(--ink)]">
                      Add Single Card to {activeSubjectObj?.name || 'Subject'}
                    </h2>
                    <div className="grid gap-2 sm:grid-cols-2">
                      {!effectiveSubjectId && workspace.subjects.length > 0 && (
                        <label className="block text-xs font-semibold text-[var(--mute)] sm:col-span-2">
                          Subject
                          <select
                            value={activeAddSubjId}
                            onChange={(e) => {
                              setAddSubjectId(e.target.value);
                              setNewTopicId('');
                            }}
                            className="sd-input mt-1 text-xs"
                          >
                            {workspace.subjects.map((s) => (
                              <option key={s.id} value={s.id}>
                                {s.name}
                              </option>
                            ))}
                          </select>
                        </label>
                      )}
                      <label className="block text-xs font-semibold text-[var(--mute)] sm:col-span-2">
                        Deck Name *
                        <input
                          type="text"
                          list="fc-deck-suggestions"
                          value={newSec}
                          onChange={(e) => setNewSec(e.target.value)}
                          placeholder="e.g. Cell Division, Wall Street Crash"
                          className="sd-input mt-1 text-xs"
                        />
                        <datalist id="fc-deck-suggestions">
                          {subjectDeckSuggestions.map((sec) => (
                            <option key={sec} value={sec} />
                          ))}
                        </datalist>
                      </label>
                    </div>
                    <label className="block text-xs font-semibold text-[var(--mute)]">
                      Question / Front *
                      <input
                        type="text"
                        required
                        value={newQ}
                        onChange={(e) => setNewQ(e.target.value)}
                        placeholder="Define osmosis"
                        className="sd-input mt-1 text-sm"
                      />
                    </label>
                    <label className="block text-xs font-semibold text-[var(--mute)]">
                      Answer / Back *
                      <textarea
                        rows={3}
                        required
                        value={newA}
                        onChange={(e) => setNewA(e.target.value)}
                        placeholder="Net movement of water molecules..."
                        className="sd-input mt-1 text-sm"
                      />
                    </label>
                    <button type="submit" className="sd-btn-pri px-4 py-2 text-xs">
                      <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Add Card</span>
                    </button>
                  </form>

                  <form onSubmit={handleQuickBatchPaste} className="sd-card space-y-3 p-5">
                    <h2 className="font-display text-lg font-bold text-[var(--ink)]">
                      Quick Batch Add (Quizlet / Pipe / Tab)
                    </h2>
                    <p className="text-xs text-[var(--mute)]">
                      Saves into Deck <strong>{newSec.trim() || 'Core Deck'}</strong> (never creates Study Notes pages). Paste one card per line separated by{' '}
                      <code>|</code>, <code>::</code>, <code>→</code>, or Tab.
                    </p>
                    <textarea
                      rows={8}
                      value={quickBatchRaw}
                      onChange={(e) => setQuickBatchRaw(e.target.value)}
                      placeholder={
                        'Mitochondria | Site of aerobic respiration\nRibosome | Site of protein synthesis'
                      }
                      className="sd-input font-mono-num text-xs"
                    />
                    <button type="submit" className="sd-btn-pri px-4 py-2 text-xs">
                      <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Add All Lines</span>
                    </button>
                  </form>
                </div>
              )}

              {/* BROWSE & ORGANIZE TAB */}
              {manageSubTab === 'browse' && (
                <div className="space-y-4">
                  {/* Clean Simple Search & Filter Bar */}
                  <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-[var(--line)] bg-[var(--card)] p-3">
                    <div className="relative min-w-[180px] flex-1">
                      <Search
                        className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--mute)]"
                        aria-hidden="true"
                      />
                      <input
                        type="text"
                        value={manageSearch}
                        onChange={(e) => setManageSearch(e.target.value)}
                        placeholder="Search questions or answers…"
                        className="sd-input py-1.5 pl-9 text-xs"
                      />
                    </div>

                    <select
                      aria-label="Filter by deck"
                      value={manageSectionFilter}
                      onChange={(e) => setManageSectionFilter(e.target.value)}
                      className="sd-input w-auto max-w-[170px] py-1.5 text-xs font-medium"
                    >
                      <option value="ALL">All decks ({manageAvailableSections.length})</option>
                      {manageAvailableSections.map((sec) => (
                        <option key={sec} value={sec}>
                          {sec}
                        </option>
                      ))}
                    </select>

                    <select
                      aria-label="Filter by card status"
                      value={manageFilter}
                      onChange={(e) =>
                        setManageFilter(
                          e.target.value as 'all' | 'due' | 'weak' | 'mid' | 'flagged' | 'mastered'
                        )
                      }
                      className="sd-input w-auto py-1.5 text-xs"
                    >
                      <option value="all">All status</option>
                      <option value="due">Due now</option>
                      <option value="weak">Learning (Box 1–2)</option>
                      <option value="mid">Reviewing (Box 3)</option>
                      <option value="mastered">Mastered (Box 4–5)</option>
                      <option value="flagged">Flagged</option>
                    </select>

                    <select
                      aria-label="Sort cards"
                      value={manageSort}
                      onChange={(e) =>
                        setManageSort(
                          e.target.value as 'orig' | 'box-asc' | 'box-desc' | 'due' | 'az'
                        )
                      }
                      className="sd-input w-auto py-1.5 text-xs"
                    >
                      <option value="orig">Default order</option>
                      <option value="box-asc">Weakest first</option>
                      <option value="box-desc">Strongest first</option>
                      <option value="due">Due soonest</option>
                      <option value="az">A → Z</option>
                    </select>

                    <div className="sd-seg shrink-0" role="group" aria-label="Browser layout">
                      <button
                        type="button"
                        aria-pressed={manageLayout === 'grouped'}
                        onClick={() => setManageLayout('grouped')}
                        className="sd-seg-btn px-2.5 py-1 text-xs"
                      >
                        Grouped
                      </button>
                      <button
                        type="button"
                        aria-pressed={manageLayout === 'flat'}
                        onClick={() => setManageLayout('flat')}
                        className="sd-seg-btn px-2.5 py-1 text-xs"
                      >
                        List
                      </button>
                    </div>
                  </div>

                  {/* Subtle meta line + Contextual Bulk Bar (only shown when cards are selected) */}
                  {activeSelCount > 0 ? (
                    <div
                      data-fc-keep-selection="true"
                      className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[var(--e3)]/40 bg-[color-mix(in_srgb,var(--e3)_8%,var(--card))] px-4 py-2.5 text-xs"
                    >
                      <div className="flex items-center gap-2">
                        <span className="font-mono-num font-bold text-[var(--ink)] tabular-nums">
                          {activeSelCount} selected
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            allVisibleSelected
                              ? setSelectedManageIds(new Set())
                              : setSelectedManageIds(new Set(manageFilteredCards.map((c) => c.id)))
                          }
                          className="cursor-pointer font-semibold text-[var(--e3)] hover:underline"
                        >
                          {allVisibleSelected ? 'Clear all' : `Select all ${manageFilteredCards.length}`}
                        </button>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleBulkBoxUpdate('reset')}
                          className="sd-btn px-2.5 py-1 text-[11px] whitespace-nowrap"
                        >
                          <RotateCcw className="h-3 w-3" aria-hidden="true" />
                          <span>Reset</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleBulkBoxUpdate('master')}
                          className="sd-btn px-2.5 py-1 text-[11px] whitespace-nowrap"
                        >
                          <CheckCircle2 className="h-3 w-3 text-[var(--ok)]" aria-hidden="true" />
                          <span>Master</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleBulkBoxUpdate('swap')}
                          className="sd-btn px-2.5 py-1 text-[11px] whitespace-nowrap"
                        >
                          <ArrowLeftRight className="h-3 w-3" aria-hidden="true" />
                          <span>Swap Q↔A</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setManageOrganizeOpen((v) => !v)}
                          className={`sd-btn px-2.5 py-1 text-[11px] whitespace-nowrap ${
                            manageOrganizeOpen ? 'border-[var(--e3)] text-[var(--e3)]' : ''
                          }`}
                        >
                          <span>Move</span>
                        </button>
                        {confirmBulkDelete ? (
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={handleBulkDeleteSelected}
                              className="sd-btn border-[var(--bad)] bg-[var(--bad)] px-2.5 py-1 text-[11px] text-white whitespace-nowrap"
                            >
                              Delete ({activeSelCount})
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmBulkDelete(false)}
                              className="sd-btn px-2 py-1 text-[11px]"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmBulkDelete(true)}
                            className="sd-btn border-[var(--bad)]/60 px-2.5 py-1 text-[11px] text-[var(--bad)] whitespace-nowrap"
                          >
                            <Trash2 className="h-3 w-3" aria-hidden="true" />
                            <span>Delete</span>
                          </button>
                        )}
                      </div>

                      {manageOrganizeOpen && (
                        <div className="flex w-full flex-wrap items-center gap-2 border-t border-[var(--line)] pt-2">
                          <input
                            type="text"
                            list="fc-move-deck-suggestions"
                            value={moveTargetSection}
                            onChange={(e) => setMoveTargetSection(e.target.value)}
                            placeholder="Move to deck name…"
                            className="sd-input w-48 py-1 text-xs"
                          />
                          <datalist id="fc-move-deck-suggestions">
                            {manageAvailableSections.map((sec) => (
                              <option key={sec} value={sec} />
                            ))}
                          </datalist>
                          {workspace.subjects.length > 1 && (
                            <select
                              aria-label="Destination subject"
                              value={moveTargetSubjectId}
                              onChange={(e) => setMoveTargetSubjectId(e.target.value)}
                              className="sd-input w-auto max-w-[170px] py-1 text-xs"
                            >
                              <option value="__keep__">Same subject</option>
                              {workspace.subjects.map((s) => (
                                <option key={s.id} value={s.id}>
                                  {s.name}
                                </option>
                              ))}
                            </select>
                          )}
                          <button
                            type="button"
                            disabled={!moveTargetSection.trim() && moveTargetSubjectId === '__keep__'}
                            onClick={handleMoveTargetCards}
                            className="sd-btn-pri px-3 py-1 text-xs whitespace-nowrap"
                          >
                            Move {activeSelCount}
                          </button>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-xs text-[var(--mute)]">
                      <span className="font-mono-num tabular-nums">
                        {manageFilteredCards.length} of {subjectCards.length} cards · Drag decks into folders or subjects
                      </span>
                      {manageLayout === 'grouped' && manageFolderTree.length > 0 && (
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setCollapsedManageFolders(new Set());
                              setCollapsedManageGroups(new Set());
                            }}
                            className="cursor-pointer font-semibold text-[var(--e3)] hover:underline"
                          >
                            Expand all
                          </button>
                          <span aria-hidden="true">·</span>
                          <button
                            type="button"
                            onClick={() => {
                              const allFolderKeys = new Set<string>();
                              const allDeckKeys = new Set<string>();
                              manageFolderTree.forEach((sg) => {
                                sg.folders.forEach((f) => {
                                  allFolderKeys.add(f.folder.id);
                                  f.sections.forEach((sec) => allDeckKeys.add(sec.key));
                                });
                                sg.unfolderedSections.forEach((sec) => allDeckKeys.add(sec.key));
                              });
                              setCollapsedManageFolders(allFolderKeys);
                              setCollapsedManageGroups(allDeckKeys);
                            }}
                            className="cursor-pointer font-semibold hover:text-[var(--ink)]"
                          >
                            Collapse all
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  {/* FOLDER HIERARCHY VIEW (Subject -> Folder Dropdown -> Deck Dropdown -> Individual Cards) */}
                  {manageFolderTree.length === 0 ? (
                    <div className="sd-card p-8 text-center text-xs text-[var(--mute)]">
                      No cards or folders match your current filter. Try clearing search or switching to + Add Cards.
                    </div>
                  ) : manageLayout === 'grouped' ? (
                    <div className="space-y-4">
                      {manageFolderTree.map((sg) => {
                        const renderManageDeckBlock = (
                          sec: (typeof manageGroupedTree)[number]['sectionList'][number],
                          currentFolderId: string | null,
                          nestedInFolder: boolean
                        ) => {
                          const isCollapsed = collapsedManageGroups.has(sec.key);
                          const secCardIds = sec.cards.map((c) => c.id);
                          const secAllSelected =
                            secCardIds.length > 0 &&
                            secCardIds.every((id) => selectedManageIds.has(id));
                          const masteredCnt = sec.cards.filter((c) => c.box >= 4).length;
                          const masteryPct = Math.round(
                            (masteredCnt / Math.max(1, sec.cards.length)) * 100
                          );
                          const isRenaming = renamingSectionKey === sec.key;

                          const isDeckDragged =
                            fcDragItem?.type === 'deck' &&
                            fcDragItem.subjectId === sec.subjectId &&
                            fcDragItem.deckName === sec.sectionName;

                          return (
                            <div
                              key={`${currentFolderId || 'unfoldered'}::${sec.key}`}
                              className={nestedInFolder ? 'bg-[var(--card)]' : ''}
                            >
                              <div
                                draggable={!isRenaming}
                                onDragStart={(e: DragEvent<HTMLDivElement>) => {
                                  if (isRenaming) return;
                                  e.stopPropagation();
                                  startFcDrag(
                                    e,
                                    {
                                      type: 'deck',
                                      subjectId: sec.subjectId,
                                      deckName: sec.sectionName,
                                      cardIds: sec.cards.map((c) => c.id),
                                      ...(sec.cards.length > 0 &&
                                      sec.cards[0].sourceMcqDeckId &&
                                      sec.cards.every(
                                        (c) => c.sourceMcqDeckId === sec.cards[0].sourceMcqDeckId
                                      )
                                        ? { sourceMcqDeckId: sec.cards[0].sourceMcqDeckId }
                                        : {}),
                                    },
                                    sec.sectionName
                                  );
                                }}
                                onDragEnd={() => {
                                  clearFcDrag();
                                }}
                                className={`flex cursor-grab flex-wrap items-center justify-between gap-2 px-4 py-2.5 transition-opacity active:cursor-grabbing ${
                                  isDeckDragged ? 'opacity-40' : ''
                                } ${
                                  nestedInFolder
                                    ? 'bg-[color-mix(in_srgb,var(--bg)_35%,var(--card))] pl-7'
                                    : 'bg-[color-mix(in_srgb,var(--bg)_45%,var(--card))]'
                                }`}
                              >
                                <div className="flex min-w-0 flex-1 items-center gap-2">
                                  <GripVertical
                                    className="h-4 w-4 shrink-0 text-[var(--mute)]/50 hover:text-[var(--ink)]"
                                    aria-hidden="true"
                                  />
                                  <div
                                    role="button"
                                    tabIndex={0}
                                    onClick={() =>
                                      setCollapsedManageGroups((prev) => {
                                        const next = new Set(prev);
                                        if (next.has(sec.key)) next.delete(sec.key);
                                        else next.add(sec.key);
                                        return next;
                                      })
                                    }
                                    onKeyDown={(e) => {
                                      if (e.key === 'Enter' || e.key === ' ') {
                                        e.preventDefault();
                                        setCollapsedManageGroups((prev) => {
                                          const next = new Set(prev);
                                          if (next.has(sec.key)) next.delete(sec.key);
                                          else next.add(sec.key);
                                          return next;
                                        });
                                      }
                                    }}
                                    aria-expanded={!isCollapsed}
                                    className="flex min-w-0 cursor-grab select-none items-center gap-1.5 text-left active:cursor-grabbing"
                                  >
                                    {isCollapsed ? (
                                      <ChevronRight className="h-4 w-4 shrink-0 text-[var(--mute)]" aria-hidden="true" />
                                    ) : (
                                      <ChevronDown className="h-4 w-4 shrink-0 text-[var(--mute)]" aria-hidden="true" />
                                    )}
                                    <Layers className="h-3.5 w-3.5 shrink-0 text-[var(--mute)]" aria-hidden="true" />
                                    {!isRenaming && (
                                      <span className="truncate text-sm font-bold text-[var(--ink)]">
                                        {sec.sectionName}
                                      </span>
                                    )}
                                  </div>

                                  {isRenaming ? (
                                    <form
                                      onSubmit={(e) => {
                                        e.preventDefault();
                                        handleRenameSection(
                                          secCardIds,
                                          renameSectionDraft,
                                          sec.subjectId,
                                          sec.sectionName
                                        );
                                      }}
                                      className="flex items-center gap-1.5"
                                    >
                                      <input
                                        type="text"
                                        autoFocus
                                        value={renameSectionDraft}
                                        onChange={(e) => setRenameSectionDraft(e.target.value)}
                                        className="sd-input w-48 py-1 text-xs font-bold"
                                      />
                                      <button type="submit" className="sd-btn-pri px-2.5 py-1 text-[11px]">
                                        Save
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setRenamingSectionKey(null)}
                                        className="sd-btn px-2 py-1 text-[11px]"
                                      >
                                        Cancel
                                      </button>
                                    </form>
                                  ) : (
                                    <span className="font-mono-num text-[11px] text-[var(--mute)] whitespace-nowrap tabular-nums">
                                      {sec.cards.length} cards · {masteryPct}% mastered
                                    </span>
                                  )}
                                </div>

                                <div className="flex flex-wrap items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => launchSession(sec.cards)}
                                    className="sd-btn px-2.5 py-1 text-[11px] whitespace-nowrap"
                                  >
                                    <Play className="h-3 w-3 text-[var(--e3)]" aria-hidden="true" />
                                    <span>Study</span>
                                  </button>
                                  {onLaunchProgressive && sec.cards.length > 0 && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        onLaunchProgressive([sec.sectionName], sec.sectionName)
                                      }
                                      title="Progressive Recall & Typing practice"
                                      className="sd-btn px-2.5 py-1 text-[11px] whitespace-nowrap"
                                    >
                                      <Brain className="h-3 w-3 text-[var(--e3)]" aria-hidden="true" />
                                      <span>Practice</span>
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setAddSubjectId(sec.subjectId);
                                      setNewSec(sec.sectionName);
                                      setNewTopicId('');
                                      setManageSubTab('add');
                                    }}
                                    title="Add card to this deck"
                                    className="sd-btn h-7 w-7 p-0 text-[var(--mute)] hover:text-[var(--ink)]"
                                  >
                                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setRenamingSectionKey(sec.key);
                                      setRenameSectionDraft(sec.sectionName);
                                    }}
                                    title="Rename deck"
                                    className="sd-btn h-7 w-7 p-0 text-[var(--mute)] hover:text-[var(--ink)]"
                                  >
                                    <Edit3 className="h-3 w-3" aria-hidden="true" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setSelectedManageIds((prev) => {
                                        const next = new Set(prev);
                                        if (secAllSelected) {
                                          secCardIds.forEach((id) => next.delete(id));
                                        } else {
                                          secCardIds.forEach((id) => next.add(id));
                                        }
                                        return next;
                                      })
                                    }
                                    className="sd-btn px-2 py-1 text-[11px] text-[var(--mute)] hover:text-[var(--ink)] whitespace-nowrap"
                                  >
                                    {secAllSelected ? 'Unselect' : 'Select'}
                                  </button>
                                </div>
                              </div>

                              {!isCollapsed && (
                                <div
                                  className={`divide-y divide-[var(--line)] ${
                                    nestedInFolder ? 'pl-4' : ''
                                  }`}
                                >
                                  {sec.cards.map((card) => renderManageCardRow(card, false))}
                                </div>
                              )}
                            </div>
                          );
                        };

                        return (
                          <div key={sg.subjectId} className="sd-card overflow-hidden">
                            {/* Subject Group Header */}
                            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--line)] bg-[var(--bg)] px-5 py-3">
                              <div className="flex items-center gap-2.5">
                                <span
                                  className="h-2.5 w-2.5 shrink-0 rounded-full"
                                  style={{ backgroundColor: sg.color }}
                                  aria-hidden="true"
                                />
                                <span className="font-display text-base font-bold text-[var(--ink)]">
                                  {sg.subjectName}
                                </span>
                                <span className="font-mono-num text-xs text-[var(--mute)]">
                                  · {sg.folders.length} folder{sg.folders.length === 1 ? '' : 's'} ·{' '}
                                  {sg.allSectionsCount} deck{sg.allSectionsCount === 1 ? '' : 's'} ·{' '}
                                  {sg.totalCards} cards · {sg.dueCards} due
                                </span>
                              </div>
                              <button
                                type="button"
                                onClick={() => handleOpenCreateFolder(sg.subjectId)}
                                className="sd-btn px-2.5 py-1 text-xs whitespace-nowrap"
                              >
                                <FolderPlus className="h-3.5 w-3.5 text-[var(--e3)]" aria-hidden="true" />
                                <span>+ New Folder</span>
                              </button>
                            </div>

                            {/* Folders & Decks Inside Subject */}
                            <div className="divide-y divide-[var(--line)]">
                              {sg.folders.map(({ folder, sections: folderSections, totalCards, dueCards }) => {
                                const folderCollapsed = collapsedManageFolders.has(folder.id);
                                const folderCardIds = folderSections.flatMap((s) =>
                                  s.cards.map((c) => c.id)
                                );
                                const folderAllSelected =
                                  folderCardIds.length > 0 &&
                                  folderCardIds.every((id) => selectedManageIds.has(id));

                                return (
                                  <div
                                    key={folder.id}
                                    onDragEnter={(e: DragEvent<HTMLDivElement>) => {
                                      const dragged = readFcDragItem(e);
                                      if (!dragged) {
                                        if (!hasFcDrag(e)) return;
                                      } else if (
                                        dragged.type === 'folder' &&
                                        dragged.folderId === folder.id
                                      ) {
                                        return;
                                      }
                                      e.preventDefault();
                                      e.dataTransfer.dropEffect = 'move';
                                      if (fcDropTarget !== `mfolder:${folder.id}`) {
                                        setFcDropTarget(`mfolder:${folder.id}`);
                                      }
                                    }}
                                    onDragOver={(e: DragEvent<HTMLDivElement>) => {
                                      const dragged = readFcDragItem(e);
                                      if (!dragged) {
                                        if (!hasFcDrag(e)) return;
                                      } else if (
                                        dragged.type === 'folder' &&
                                        dragged.folderId === folder.id
                                      ) {
                                        return;
                                      }
                                      e.preventDefault();
                                      e.dataTransfer.dropEffect = 'move';
                                      if (fcDropTarget !== `mfolder:${folder.id}`) {
                                        setFcDropTarget(`mfolder:${folder.id}`);
                                      }
                                    }}
                                    onDragLeave={(e: DragEvent<HTMLDivElement>) => {
                                      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                                        if (fcDropTarget === `mfolder:${folder.id}`) setFcDropTarget(null);
                                      }
                                    }}
                                    onDrop={(e: DragEvent<HTMLDivElement>) => {
                                      e.preventDefault();
                                      e.stopPropagation();
                                      const dragged = readFcDragItem(e);
                                      clearFcDrag();
                                      if (!dragged) return;
                                      if (dragged.type === 'deck') {
                                        handleMoveDeckToFolder(
                                          folder.subjectId,
                                          dragged.deckName,
                                          folder.id,
                                          dragged.subjectId
                                        );
                                        setCollapsedManageFolders((prev) => {
                                          const next = new Set(prev);
                                          next.delete(folder.id);
                                          return next;
                                        });
                                      } else if (dragged.folderId !== folder.id) {
                                        handleReorderDeckFolder(dragged.folderId, folder.id);
                                      }
                                    }}
                                    className={
                                      fcDropTarget === `mfolder:${folder.id}`
                                        ? 'ring-2 ring-inset ring-[var(--e3)]'
                                        : ''
                                    }
                                  >
                                    {/* Folder Dropdown Header */}
                                    <div
                                      draggable={renamingFolderId !== folder.id}
                                      onDragStart={(e: DragEvent<HTMLDivElement>) => {
                                        e.stopPropagation();
                                        startFcDrag(
                                          e,
                                          {
                                            type: 'folder',
                                            folderId: folder.id,
                                            subjectId: folder.subjectId,
                                          },
                                          folder.name
                                        );
                                      }}
                                      onDragEnd={() => {
                                        clearFcDrag();
                                      }}
                                      className="flex cursor-grab flex-wrap items-center justify-between gap-2 bg-[color-mix(in_srgb,var(--e3)_6%,var(--card))] px-4 py-3 active:cursor-grabbing"
                                    >
                                      <div className="flex min-w-0 flex-1 items-center gap-2">
                                        {renamingFolderId === folder.id ? (
                                          <form
                                            onSubmit={(e) => {
                                              e.preventDefault();
                                              handleRenameFolder(folder.id, renameFolderDraft);
                                            }}
                                            className="flex items-center gap-1.5"
                                          >
                                            <FolderOpen className="h-4 w-4 shrink-0 text-[var(--e3)]" aria-hidden="true" />
                                            <input
                                              type="text"
                                              autoFocus
                                              value={renameFolderDraft}
                                              onChange={(e) => setRenameFolderDraft(e.target.value)}
                                              className="sd-input w-48 py-1 text-xs font-bold"
                                            />
                                            <button type="submit" className="sd-btn-pri px-2.5 py-1 text-[11px]">
                                              Save
                                            </button>
                                            <button
                                              type="button"
                                              onClick={() => setRenamingFolderId(null)}
                                              className="sd-btn px-2 py-1 text-[11px]"
                                            >
                                              Cancel
                                            </button>
                                          </form>
                                        ) : (
                                          <>
                                            <GripVertical
                                              className="h-4 w-4 shrink-0 text-[var(--mute)]/55"
                                              aria-hidden="true"
                                            />
                                            <div
                                              role="button"
                                              tabIndex={0}
                                              onClick={() =>
                                                setCollapsedManageFolders((prev) => {
                                                  const next = new Set(prev);
                                                  if (next.has(folder.id)) next.delete(folder.id);
                                                  else next.add(folder.id);
                                                  return next;
                                                })
                                              }
                                              onKeyDown={(e) => {
                                                if (e.key === 'Enter' || e.key === ' ') {
                                                  e.preventDefault();
                                                  setCollapsedManageFolders((prev) => {
                                                    const next = new Set(prev);
                                                    if (next.has(folder.id)) next.delete(folder.id);
                                                    else next.add(folder.id);
                                                    return next;
                                                  });
                                                }
                                              }}
                                              aria-expanded={!folderCollapsed}
                                              className="flex min-w-0 flex-1 cursor-grab select-none items-center gap-2 text-left active:cursor-grabbing"
                                            >
                                              {folderCollapsed ? (
                                                <ChevronRight className="h-4 w-4 shrink-0 text-[var(--e3)]" aria-hidden="true" />
                                              ) : (
                                                <ChevronDown className="h-4 w-4 shrink-0 text-[var(--e3)]" aria-hidden="true" />
                                              )}
                                              {folderCollapsed ? (
                                                <Folder className="h-4 w-4 shrink-0 text-[var(--e3)]" aria-hidden="true" />
                                              ) : (
                                                <FolderOpen className="h-4 w-4 shrink-0 text-[var(--e3)]" aria-hidden="true" />
                                              )}
                                              <span className="truncate font-display text-sm font-extrabold text-[var(--ink)]">
                                                {folder.name}
                                              </span>
                                              <span className="font-mono-num text-[11px] text-[var(--mute)] whitespace-nowrap tabular-nums">
                                                {folder.sectionNames.length} deck
                                                {folder.sectionNames.length === 1 ? '' : 's'} · {totalCards} cards
                                                {dueCards > 0 ? ` · ${dueCards} due` : ''}
                                              </span>
                                            </div>
                                          </>
                                        )}
                                      </div>

                                      <div className="flex flex-wrap items-center gap-1">
                                        {totalCards > 0 && (
                                          <button
                                            type="button"
                                            onClick={() =>
                                              launchSession(folderSections.flatMap((s) => s.cards))
                                            }
                                            className="sd-btn px-2.5 py-1 text-[11px] whitespace-nowrap"
                                          >
                                            <Play className="h-3 w-3 text-[var(--e3)]" aria-hidden="true" />
                                            <span>Study</span>
                                          </button>
                                        )}
                                        <button
                                          type="button"
                                          onClick={() => {
                                            setRenamingFolderId(folder.id);
                                            setRenameFolderDraft(folder.name);
                                          }}
                                          title="Rename folder"
                                          className="sd-btn h-7 w-7 p-0 text-[var(--mute)] hover:text-[var(--ink)]"
                                        >
                                          <Edit3 className="h-3 w-3" aria-hidden="true" />
                                        </button>
                                        {folderCardIds.length > 0 && (
                                          <button
                                            type="button"
                                            onClick={() =>
                                              setSelectedManageIds((prev) => {
                                                const next = new Set(prev);
                                                if (folderAllSelected) {
                                                  folderCardIds.forEach((id) => next.delete(id));
                                                } else {
                                                  folderCardIds.forEach((id) => next.add(id));
                                                }
                                                return next;
                                              })
                                            }
                                            className="sd-btn px-2 py-1 text-[11px] text-[var(--mute)] hover:text-[var(--ink)] whitespace-nowrap"
                                          >
                                            {folderAllSelected ? 'Unselect' : 'Select'}
                                          </button>
                                        )}
                                        <button
                                          type="button"
                                          onClick={() => handleDeleteDeckFolder(folder.id)}
                                          title="Delete folder (keeps decks & cards safe)"
                                          aria-label={`Delete folder ${folder.name}`}
                                          className="sd-btn h-7 w-7 p-0 text-[var(--mute)] hover:text-[var(--bad)]"
                                        >
                                          <Trash2 className="h-3 w-3" aria-hidden="true" />
                                        </button>
                                      </div>
                                    </div>

                                    {/* Nested Decks Inside Folder */}
                                    {!folderCollapsed && (
                                      <div className="divide-y divide-[var(--line)] border-t border-[var(--line)]">
                                        {folderSections.length === 0 ? (
                                          <div className="bg-[var(--card)] px-8 py-5 text-center text-xs text-[var(--mute)]">
                                            Drag &amp; drop a deck here to add it to this folder.
                                          </div>
                                        ) : (
                                          folderSections.map((sec) =>
                                            renderManageDeckBlock(sec, folder.id, true)
                                          )
                                        )}
                                      </div>
                                    )}
                                  </div>
                                );
                              })}

                              {/* Unfoldered / Standalone Decks (also a drop zone to remove from folder) */}
                              {(sg.unfolderedSections.length > 0 ||
                                (sg.folders.length > 0 && fcDragItem?.type === 'deck')) && (
                                <div
                                  onDragEnter={(e: DragEvent<HTMLDivElement>) => {
                                    if (sg.folders.length === 0) return;
                                    const dragged = readFcDragItem(e);
                                    if (!dragged) {
                                      if (!hasFcDrag(e)) return;
                                    } else if (dragged.type !== 'deck') {
                                      return;
                                    }
                                    e.preventDefault();
                                    e.dataTransfer.dropEffect = 'move';
                                    if (fcDropTarget !== `munfoldered:${sg.subjectId}`) {
                                      setFcDropTarget(`munfoldered:${sg.subjectId}`);
                                    }
                                  }}
                                  onDragOver={(e: DragEvent<HTMLDivElement>) => {
                                    if (sg.folders.length === 0) return;
                                    const dragged = readFcDragItem(e);
                                    if (!dragged) {
                                      if (!hasFcDrag(e)) return;
                                    } else if (dragged.type !== 'deck') {
                                      return;
                                    }
                                    e.preventDefault();
                                    e.dataTransfer.dropEffect = 'move';
                                    if (fcDropTarget !== `munfoldered:${sg.subjectId}`) {
                                      setFcDropTarget(`munfoldered:${sg.subjectId}`);
                                    }
                                  }}
                                  onDragLeave={(e: DragEvent<HTMLDivElement>) => {
                                    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                                      if (fcDropTarget === `munfoldered:${sg.subjectId}`) {
                                        setFcDropTarget(null);
                                      }
                                    }
                                  }}
                                  onDrop={(e: DragEvent<HTMLDivElement>) => {
                                    if (sg.folders.length === 0) return;
                                    e.preventDefault();
                                    const dragged = readFcDragItem(e);
                                    clearFcDrag();
                                    if (dragged?.type !== 'deck') return;
                                    handleMoveDeckToFolder(
                                      sg.subjectId,
                                      dragged.deckName,
                                      null,
                                      dragged.subjectId
                                    );
                                  }}
                                  className={
                                    fcDropTarget === `munfoldered:${sg.subjectId}`
                                      ? 'divide-y divide-[var(--line)] ring-2 ring-inset ring-[var(--e3)]'
                                      : 'divide-y divide-[var(--line)]'
                                  }
                                >
                                  {sg.folders.length > 0 && (
                                    <div className="bg-[var(--bg)] px-4 py-1.5 text-[11px] font-bold uppercase tracking-wider text-[var(--mute)]">
                                      Other Decks ({sg.unfolderedSections.length})
                                      {fcDropTarget === `munfoldered:${sg.subjectId}` && (
                                        <span className="ml-2 text-[var(--e3)]">· Drop to unfolder</span>
                                      )}
                                    </div>
                                  )}
                                  {sg.unfolderedSections.length === 0 ? (
                                    <div className="px-4 py-4 text-center text-xs text-[var(--mute)]">
                                      Drop a deck here to remove it from its folder.
                                    </div>
                                  ) : (
                                    sg.unfolderedSections.map((sec) =>
                                      renderManageDeckBlock(sec, null, false)
                                    )
                                  )}
                                </div>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    /* FLAT LIST VIEW */
                    <div className="sd-card divide-y divide-[var(--line)] overflow-hidden">
                      {manageFilteredCards.map((card) => renderManageCardRow(card, false))}
                    </div>
                  )}
                </div>
              )}
                </div>
              </div>
            </div>
          );
        })()}
      </div>

      {/* Inline Edit Card Modal (works during Play OR Manage without losing session state) */}
      {editModalCardId && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Edit flashcard"
        >
          <form onSubmit={saveEditModal} className="sd-card w-full max-w-md space-y-4 p-5">
            <div className="flex items-center justify-between border-b border-[var(--line)] pb-3">
              <h2 className="font-display text-lg font-bold text-[var(--ink)]">Edit flashcard</h2>
              <button
                type="button"
                onClick={() => setEditModalCardId(null)}
                aria-label="Close"
                className="sd-btn h-8 w-8 p-0"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
            <label className="block text-xs font-semibold text-[var(--mute)]">
              Deck Name
              <input
                type="text"
                value={editSectionName}
                onChange={(e) => setEditSectionName(e.target.value)}
                className="sd-input mt-1 text-xs"
              />
            </label>
            <label className="block text-xs font-semibold text-[var(--mute)]">
              Question
              <textarea
                rows={2}
                required
                value={editQ}
                onChange={(e) => setEditQ(e.target.value)}
                className="sd-input mt-1 text-sm"
              />
            </label>
            <label className="block text-xs font-semibold text-[var(--mute)]">
              Answer
              <textarea
                rows={3}
                required
                value={editA}
                onChange={(e) => setEditA(e.target.value)}
                className="sd-input mt-1 text-sm"
              />
            </label>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setEditModalCardId(null)}
                className="sd-btn px-4 py-2 text-xs"
              >
                Cancel
              </button>
              <button type="submit" className="sd-btn-pri px-4 py-2 text-xs">
                Save changes
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Merge Decks Modal */}
      {mergeModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-3 sm:p-5"
          role="dialog"
          aria-modal="true"
          aria-label="Merge flashcard decks"
          onClick={(e) => {
            if (e.target === e.currentTarget) setMergeModalOpen(false);
          }}
        >
          <form
            onSubmit={handleConfirmMergeDecks}
            className="sd-card flex max-h-[88dvh] w-full max-w-lg flex-col overflow-hidden shadow-2xl"
          >
            <div className="flex items-center justify-between gap-3 border-b border-[var(--line)] px-5 py-4">
              <div>
                <h2 className="font-display flex items-center gap-2 text-lg font-bold text-[var(--ink)]">
                  <GitMerge className="h-4 w-4 text-[var(--e3)]" aria-hidden="true" />
                  <span>Merge Flashcard Decks</span>
                </h2>
                <p className="mt-0.5 text-xs text-[var(--mute)]">
                  Pick 2 or more decks to merge into a single deck.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setMergeModalOpen(false)}
                className="sd-btn h-8 w-8 rounded-full p-0"
                aria-label="Close"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5 text-xs">
              <div>
                <div className="mb-1.5 flex items-center justify-between font-bold text-[var(--ink)]">
                  <span>Select Decks to Merge ({mergeSelectedDeckKeys.size} chosen)</span>
                  <button
                    type="button"
                    onClick={() => setMergeSelectedDeckKeys(new Set())}
                    className="cursor-pointer font-semibold text-[var(--mute)] hover:text-[var(--ink)]"
                  >
                    Clear
                  </button>
                </div>
                <div className="max-h-52 space-y-1 overflow-y-auto rounded-xl border border-[var(--line)] p-2">
                  {allWorkspaceDeckBuckets.map((b) => {
                    const checked = mergeSelectedDeckKeys.has(b.key);
                    return (
                      <label
                        key={b.key}
                        className={`flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-2 transition-colors ${
                          checked
                            ? 'bg-[color-mix(in_srgb,var(--e3)_10%,var(--card))] font-semibold text-[var(--ink)]'
                            : 'hover:bg-[var(--bg)] text-[var(--ink)]'
                        }`}
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => {
                              const next = new Set(mergeSelectedDeckKeys);
                              if (e.target.checked) next.add(b.key);
                              else next.delete(b.key);
                              setMergeSelectedDeckKeys(next);
                            }}
                            className="h-4 w-4 rounded accent-[var(--e3)]"
                          />
                          <span className="truncate">
                            {b.subjectName} — {b.sectionName}
                          </span>
                        </span>
                        <span className="font-mono-num shrink-0 text-[11px] text-[var(--mute)]">
                          {b.cards.length} cards
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block font-semibold text-[var(--mute)]">
                  Target Subject
                  <select
                    value={mergeTargetSubjectId}
                    onChange={(e) => setMergeTargetSubjectId(e.target.value)}
                    className="sd-input mt-1 text-xs"
                  >
                    {workspace.subjects.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block font-semibold text-[var(--mute)]">
                  Merged Deck Name *
                  <input
                    type="text"
                    required
                    value={mergeTargetDeckName}
                    onChange={(e) => setMergeTargetDeckName(e.target.value)}
                    placeholder="e.g. Paper 1 Combined"
                    className="sd-input mt-1 text-xs"
                  />
                </label>
              </div>

              <div className="rounded-xl border border-[var(--line)] bg-[var(--bg)] p-3 text-xs text-[var(--mute)]">
                Combines the selected decks into one and removes duplicate cards.
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-[var(--line)] bg-[var(--bg)] px-5 py-3 text-xs">
              <button
                type="button"
                onClick={() => setMergeModalOpen(false)}
                className="sd-btn px-3.5 py-1.5 text-xs"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={mergeSelectedDeckKeys.size < 2 || !mergeTargetDeckName.trim()}
                className="sd-btn-pri px-4 py-1.5 text-xs font-bold"
              >
                Merge {mergeSelectedDeckKeys.size} Decks
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Copy Cards From Another Deck Modal */}
      {copyModalOpen && (() => {
        const sourceBucket =
          allWorkspaceDeckBuckets.find((b) => b.key === copySourceDeckKey) ||
          allWorkspaceDeckBuckets[0];
        const q = copySearch.trim().toLowerCase();
        const visibleSourceCards = (sourceBucket?.cards || []).filter(
          (c) => !q || c.q.toLowerCase().includes(q) || c.a.toLowerCase().includes(q)
        );
        const existingTargetDecks = allWorkspaceDeckBuckets
          .filter((b) => b.subjectId === copyTargetSubjectId)
          .map((b) => b.sectionName);

        return (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-3 sm:p-5"
            role="dialog"
            aria-modal="true"
            aria-label="Copy cards from deck"
            onClick={(e) => {
              if (e.target === e.currentTarget) setCopyModalOpen(false);
            }}
          >
            <form
              onSubmit={handleConfirmCopyFromDeck}
              className="sd-card flex max-h-[88dvh] w-full max-w-2xl flex-col overflow-hidden shadow-2xl"
            >
              <div className="flex items-center justify-between gap-3 border-b border-[var(--line)] px-5 py-4">
                <div>
                  <h2 className="font-display flex items-center gap-2 text-lg font-bold text-[var(--ink)]">
                    <Copy className="h-4 w-4 text-[var(--e3)]" aria-hidden="true" />
                    <span>Copy Cards from Another Deck</span>
                  </h2>
                  <p className="mt-0.5 text-xs text-[var(--mute)]">
                    Choose cards from any existing deck and copy them into an existing or new deck.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setCopyModalOpen(false)}
                  className="sd-btn h-8 w-8 rounded-full p-0"
                  aria-label="Close"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5 text-xs">
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="block font-semibold text-[var(--mute)]">
                    Source Deck
                    <select
                      value={sourceBucket?.key || ''}
                      onChange={(e) => {
                        const key = e.target.value;
                        setCopySourceDeckKey(key);
                        const nextB = allWorkspaceDeckBuckets.find((b) => b.key === key);
                        setCopySelectedCardIds(new Set(nextB ? nextB.cards.map((c) => c.id) : []));
                      }}
                      className="sd-input mt-1 text-xs"
                    >
                      {allWorkspaceDeckBuckets.map((b) => (
                        <option key={b.key} value={b.key}>
                          {b.subjectName} — {b.sectionName} ({b.cards.length})
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block font-semibold text-[var(--mute)]">
                    Filter Cards
                    <input
                      type="text"
                      value={copySearch}
                      onChange={(e) => setCopySearch(e.target.value)}
                      placeholder="Search questions or answers…"
                      className="sd-input mt-1 text-xs"
                    />
                  </label>
                </div>

                <div>
                  <div className="mb-1.5 flex items-center justify-between font-bold text-[var(--ink)]">
                    <span>
                      Select Cards ({copySelectedCardIds.size} of {sourceBucket?.cards.length || 0})
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          setCopySelectedCardIds(new Set(visibleSourceCards.map((c) => c.id)))
                        }
                        className="cursor-pointer font-semibold text-[var(--e3)] hover:underline"
                      >
                        Select visible
                      </button>
                      <span className="text-[var(--line)]">·</span>
                      <button
                        type="button"
                        onClick={() => setCopySelectedCardIds(new Set())}
                        className="cursor-pointer font-semibold text-[var(--mute)] hover:text-[var(--ink)]"
                      >
                        Clear
                      </button>
                    </div>
                  </div>

                  <div className="max-h-56 divide-y divide-[var(--line)] overflow-y-auto rounded-xl border border-[var(--line)]">
                    {visibleSourceCards.map((c) => {
                      const checked = copySelectedCardIds.has(c.id);
                      return (
                        <label
                          key={c.id}
                          className={`flex cursor-pointer items-start gap-2.5 px-3 py-2 transition-colors ${
                            checked
                              ? 'bg-[color-mix(in_srgb,var(--e3)_8%,var(--card))]'
                              : 'hover:bg-[var(--bg)]'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => {
                              const next = new Set(copySelectedCardIds);
                              if (e.target.checked) next.add(c.id);
                              else next.delete(c.id);
                              setCopySelectedCardIds(next);
                            }}
                            className="mt-0.5 h-4 w-4 rounded accent-[var(--e3)]"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="font-semibold text-[var(--ink)]">{c.q}</div>
                            <div className="truncate text-[11px] text-[var(--mute)]">{c.a}</div>
                          </div>
                        </label>
                      );
                    })}
                    {visibleSourceCards.length === 0 && (
                      <div className="p-4 text-center text-[var(--mute)]">
                        No cards match your filter.
                      </div>
                    )}
                  </div>
                </div>

                <div className="grid gap-3 border-t border-[var(--line)] pt-3 sm:grid-cols-2">
                  <label className="block font-semibold text-[var(--mute)]">
                    Copy Into Subject
                    <select
                      value={copyTargetSubjectId}
                      onChange={(e) => setCopyTargetSubjectId(e.target.value)}
                      className="sd-input mt-1 text-xs"
                    >
                      {workspace.subjects.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block font-semibold text-[var(--mute)]">
                    Destination Deck Name (new or existing) *
                    <input
                      type="text"
                      required
                      list="fc-copy-target-decks"
                      value={copyTargetDeckName}
                      onChange={(e) => setCopyTargetDeckName(e.target.value)}
                      placeholder="Type new deck name or pick existing…"
                      className="sd-input mt-1 text-xs"
                    />
                    <datalist id="fc-copy-target-decks">
                      {existingTargetDecks.map((sec) => (
                        <option key={sec} value={sec} />
                      ))}
                    </datalist>
                  </label>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 border-t border-[var(--line)] bg-[var(--bg)] px-5 py-3 text-xs">
                <button
                  type="button"
                  onClick={() => setCopyModalOpen(false)}
                  className="sd-btn px-3.5 py-1.5 text-xs"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={copySelectedCardIds.size === 0 || !copyTargetDeckName.trim()}
                  className="sd-btn-pri px-4 py-1.5 text-xs font-bold"
                >
                  Copy {copySelectedCardIds.size} Card{copySelectedCardIds.size === 1 ? '' : 's'}
                </button>
              </div>
            </form>
          </div>
        );
      })()}

      {/* New Subject Modal (Flashcards) */}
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
              <h3 className="font-display text-sm font-bold text-[var(--ink)]">
                Create Subject
              </h3>
              <button
                type="button"
                onClick={() => setShowNewSubjectModal(false)}
                className="p-1 text-[var(--mute)] hover:text-[var(--ink)]"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
            <form onSubmit={handleCreateFlashcardSubject} className="space-y-3">
              <label className="block text-xs font-semibold text-[var(--mute)]">
                Subject Name *
                <input
                  type="text"
                  autoFocus
                  value={newSubjectNameDraft}
                  onChange={(e) => setNewSubjectNameDraft(e.target.value)}
                  placeholder="e.g. Biology, History, Chemistry"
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
                  disabled={!newSubjectNameDraft.trim()}
                  className="sd-btn-pri px-4 py-1.5 text-xs"
                >
                  Create Subject
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

    </div>
  );
}
