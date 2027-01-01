import { ChangeEvent, FormEvent, lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Award,
  Brain,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Clock,
  Copy,
  Database,
  FileSpreadsheet,
  Folder,
  FolderOpen,
  FolderPlus,
  Gamepad2,
  HelpCircle,
  KeyRound,
  Layers,
  ListChecks,
  Loader2,
  LogOut,
  Merge,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  SkipForward,
  Sparkles,
  Star,
  Swords,
  Trash2,
  Trophy,
  Upload,
  Users,
  Volume2,
  VolumeX,
  X,
  XCircle,
  Zap,
} from 'lucide-react';
import {
  type AdaptiveOutcomeDelta,
  type AdaptiveStage,
  extractKeyPhraseChallenge,
  getAdaptiveStageLabel,
  gradeFreeRecallLocal,
  gradeKeyPhraseAttempt,
  normalizeAdaptiveQuestion,
  type QuizAnswerMode,
  rankCardsByAdaptivePriority,
  recordGlobalQuizOutcome,
  resolveCardGlobalStage,
} from '../lib/adaptivePractice';
import { getByokConfig, useByokConfig } from '../lib/byokStore';
import { renderRichInline } from '../lib/inlineRichText';
import {
  CloudPlayerDoc,
  CloudQuizCard,
  createCloudRoom,
  gradeBrawlAnswerLocalOrCloud,
  hostApplyPlayerGrade,
  hostFinishCloudBrawl,
  hostRestartCloudRoom,
  hostRevealCloudRound,
  hostStartCloudBrawl,
  hostStartCloudQuestion,
  joinCloudRoom,
  leaveCloudRoom,
  prepareFreshCloudQuestions,
  readCachedCloudDecks,
  shuffleCards,
  submitCloudAnswer,
  submitCloudBrawlProgress,
  subscribeCloudRoom,
} from '../lib/liveQuizCloud';
import {
  deleteMcqDeckApi,
  fetchMcqDecksApi,
  isServerReachable,
  loadMcqDeckCardsApi,
  markServerUnavailable,
  McqBackendMode,
  notifyMcqDecksUpdated,
  persistMcqDeckApi,
  updateMcqDeckFullApi,
  updateMcqDeckMetaApi,
  validateMcqEditorCards,
} from '../lib/mcqDeckApi';
import { normalizeFolderPath, partitionDecksByMcqFolders } from '../lib/folderTreeOps';
import { dedupeExactCards, dedupeExactFlashcards, syncMcqToFlashcards } from '../lib/practiceSync';
import { applyFlashcardReview, makeId } from '../lib/workspaceStore';
import { BRAWL_DIFFICULTIES, BRAWL_DIFFICULTY_ORDER } from '../lib/brawlDifficulty';
import { ARENA_MAP_URL, MONSTER_ARCHETYPES, preloadMonsterAssets } from '../lib/monsterAssets';
import {
  BOLD_MCQ_TEMPLATE,
  type BrawlPlayMode,
  groupImportedMcqDecks,
  isMcqSelectionCorrect,
  parseQuizInputText,
  QuizGameMode,
  QuizQuestionFormat,
  SAMPLE_MCQ_CSV,
  SAMPLE_MCQ_TEXT,
} from '../lib/quizMcq';
import {
  BrawlCoopActionPacket,
  BrawlDifficulty,
  BrawlHeroPacket,
  BrawlWorldSnapshot,
  DeckFlashcard,
  DeckGroup,
  DeckSnapshot,
  QuizBrawlQuestion,
  QuizBrawlStats,
  QuizDeckSummary,
  QuizRoomState,
  StudyFlashcard,
  WorkspaceData,
} from '../types';
import { ByokQuickModal } from './ByokQuickModal';
import type {
  BrawlAnswerFeedback,
  BrawlCoopChannel,
} from './MonsterBrawlArena';

const LazyMonsterBrawlArena = lazy(() =>
  import('./MonsterBrawlArena').then((m) => ({ default: m.MonsterBrawlArena }))
);

import { QuizLaunchRequest } from './QuizView';

interface LiveQuizViewProps {
  isActiveTab?: boolean;
  embedded?: boolean;
  externalRefreshNonce?: number;
  deckSnapshot: DeckSnapshot;
  defaultNickname: string;
  onRequestDecks: () => void;
  workspace?: WorkspaceData;
  onUpdateWorkspace?: (updater: (prev: WorkspaceData) => WorkspaceData) => void;
  activeSubjectId?: string;
  activeSubjectName?: string;
  onSelectSubjectId?: (id: string) => void;
  onOpenDecks?: () => void;
  launchRequest?: QuizLaunchRequest | null;
  onConsumeLaunchRequest?: () => void;
  resetSubTabNonce?: number;
  onReturnToLastNotes?: () => void;
}

type QuizSubTab = 'flashcards' | 'multiple-choice' | 'join';
type FlashcardFilterMode = 'all' | 'due' | 'flagged' | 'weak';

interface SnapshotSectionGroup {
  secId: string;
  secName: string;
  topicId: string;
  topicName: string;
  subjId: string;
  subjName: string;
  cards: DeckFlashcard[];
}

interface SnapshotSubjectGroup {
  subjId: string;
  subjName: string;
  sections: SnapshotSectionGroup[];
  totalCards: number;
}

const SAMPLE_CSV = `Question,Answer,Section
"What triggered the Kiel Mutiny on 25 October 1918?","Sailors refused to fight Britain in a final suicidal naval battle",Weimar Germany
"When did Kaiser Wilhelm II abdicate?","9 November 1918",Weimar Germany
"What was the capital limit on Germany's army under the Treaty of Versailles?","100,000 men",Treaty of Versailles
"Which article of the Weimar Constitution allowed the President to rule by decree in an emergency?","Article 48",Weimar Constitution
"Which currency replaced the worthless mark in November 1923?","The Rentenmark",
`;

const SESSION_STORAGE_KEY = 'studydeck_live_quiz_session';

function formatMmSs(secRaw: number): string {
  const sec = Math.max(0, Math.floor(secRaw || 0));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function playQuizTone(kind: 'submit' | 'correct' | 'wrong' | 'finish', muted: boolean) {
  if (muted) return;
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const playNote = (freq: number, startOffset: number, duration: number, type: OscillatorType = 'sine') => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now + startOffset);
      gain.gain.setValueAtTime(0.06, now + startOffset);
      gain.gain.exponentialRampToValueAtTime(0.001, now + startOffset + duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + startOffset);
      osc.stop(now + startOffset + duration);
    };
    if (kind === 'submit') {
      playNote(520, 0, 0.09);
    } else if (kind === 'correct') {
      playNote(587.33, 0, 0.12);
      playNote(880, 0.09, 0.18);
    } else if (kind === 'wrong') {
      playNote(240, 0, 0.16, 'triangle');
      playNote(195, 0.11, 0.2, 'triangle');
    } else if (kind === 'finish') {
      playNote(523.25, 0, 0.14);
      playNote(659.25, 0.12, 0.14);
      playNote(783.99, 0.24, 0.28);
    }
    window.setTimeout(() => {
      void ctx.close().catch(() => {});
    }, 800);
  } catch {
    // ignore Web Audio failures
  }
}

function LiveQuizViewInner({
  isActiveTab = true,
  embedded = false,
  externalRefreshNonce,
  deckSnapshot,
  defaultNickname,
  onRequestDecks,
  workspace,
  onUpdateWorkspace,
  activeSubjectId,
  activeSubjectName,
  onSelectSubjectId,
  onOpenDecks,
  launchRequest,
  onConsumeLaunchRequest,
  resetSubTabNonce = 0,
  onReturnToLastNotes,
}: LiveQuizViewProps) {
  const byokConfig = useByokConfig();
  const [byokModalOpen, setByokModalOpen] = useState(false);
  const [subTab, setSubTab] = useState<QuizSubTab>('flashcards');
  const [decks, setDecks] = useState<QuizDeckSummary[]>(() => readCachedCloudDecks());
  const [loadingDecks, setLoadingDecks] = useState(() => readCachedCloudDecks().length === 0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);

  // Subject creation state
  const [showCreateMcqSubject, setShowCreateMcqSubject] = useState(false);
  const [newMcqSubjectName, setNewMcqSubjectName] = useState('');

  // Import / Builder MCQ form state
  const [importTitle, setImportTitle] = useState('');
  const [importSubject, setImportSubject] = useState('General');
  const [csvText, setCsvText] = useState('');
  const [savingDeck, setSavingDeck] = useState(false);
  const [confirmDeleteDeckId, setConfirmDeleteDeckId] = useState<string | null>(null);
  const [showFormatGuide, setShowFormatGuide] = useState(false);
  const csvFileRef = useRef<HTMLInputElement | null>(null);

  // Flashcards & Multiple Choice host setup state
  const [mcqSource, setMcqSource] = useState<'flashcards' | 'custom'>('custom');
  const [gameMode, setGameMode] = useState<QuizGameMode>('classic');
  const [questionFormat, setQuestionFormat] = useState<QuizQuestionFormat>('adaptive');
  const [brawlDifficulty, setBrawlDifficulty] = useState<BrawlDifficulty>('easy');
  const [brawlMode, setBrawlMode] = useState<BrawlPlayMode>('collab');
  const [selectedDeckId, setSelectedDeckId] = useState<string>('');
  const [selectedSections, setSelectedSections] = useState<string[]>([]);
  const [selectedCurrentSecIds, setSelectedCurrentSecIds] = useState<string[]>([]);
  const [flashcardFilter, setFlashcardFilter] = useState<FlashcardFilterMode>('all');
  const [currentQuizTitle, setCurrentQuizTitle] = useState('');
  const [timerSeconds, setTimerSeconds] = useState<15 | 20 | 30>(20);
  const [hostNickname, setHostNickname] = useState<string>(defaultNickname || 'Host');
  const [expandedQuizFolders, setExpandedQuizFolders] = useState<Set<string>>(() => new Set());
  const [activeFlashcardSubjectId, setActiveFlashcardSubjectId] = useState<string>('');
  const seenSecIdsRef = useRef<Set<string>>(new Set());

  // Flashcard workspace management state
  const [renamingSecId, setRenamingSecId] = useState<string | null>(null);
  const [renameSecDraft, setRenameSecDraft] = useState('');
  const [editingSecId, setEditingSecId] = useState<string | null>(null);
  const [editingCardId, setEditingCardId] = useState<string | null>(null);
  const [editCardQ, setEditCardQ] = useState('');
  const [editCardA, setEditCardA] = useState('');
  const [newCardQ, setNewCardQ] = useState('');
  const [newCardA, setNewCardA] = useState('');
  const [showFlashcardMergeBar, setShowFlashcardMergeBar] = useState(false);
  const [mergeFlashcardTargetName, setMergeFlashcardTargetName] = useState('');
  const [confirmBulkDeleteFlashcards, setConfirmBulkDeleteFlashcards] = useState(false);

  // Multiple Choice set management state
  const [selectedMcqDeckIds, setSelectedMcqDeckIds] = useState<string[]>([]);
  const [showMcqCreator, setShowMcqCreator] = useState(false);
  const [mcqCreatorTab, setMcqCreatorTab] = useState<'builder' | 'paste'>('builder');
  const [builderTitle, setBuilderTitle] = useState('');
  const [builderSubject, setBuilderSubject] = useState('General');
  const [builderSection, setBuilderSection] = useState('General');
  const [builderQ, setBuilderQ] = useState('');
  const [builderOpts, setBuilderOpts] = useState<[string, string, string, string]>(['', '', '', '']);
  const [builderCorrectIdx, setBuilderCorrectIdx] = useState<number>(0);
  const [builderCards, setBuilderCards] = useState<
    Array<{
      id: string;
      question: string;
      answer: string;
      section: string;
      options: [string, string, string, string];
    }>
  >([]);
  const [renamingMcqDeckId, setRenamingMcqDeckId] = useState<string | null>(null);
  const [renameMcqTitleDraft, setRenameMcqTitleDraft] = useState('');
  const [editingMcqDeckId, setEditingMcqDeckId] = useState<string | null>(null);
  const [editingMcqTitle, setEditingMcqTitle] = useState('');
  const [editingMcqSubject, setEditingMcqSubject] = useState('General');
  const [editingMcqCards, setEditingMcqCards] = useState<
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
  const [savingMcqEdit, setSavingMcqEdit] = useState(false);
  const [showMcqMergeBar, setShowMcqMergeBar] = useState(false);
  const [mergeMcqTitle, setMergeMcqTitle] = useState('');
  const [mergeMcqSubject, setMergeMcqSubject] = useState('General');
  const [mergingMcq, setMergingMcq] = useState(false);
  const [autoConvertToFlashcards, setAutoConvertToFlashcards] = useState(true);
  const [templateCopied, setTemplateCopied] = useState(false);
  const [showCreateLiveFolder, setShowCreateLiveFolder] = useState(false);
  const [newLiveFolderName, setNewLiveFolderName] = useState('');
  const [confirmBulkDeleteMcq, setConfirmBulkDeleteMcq] = useState(false);
  const [bulkMoveMcqSubject, setBulkMoveMcqSubject] = useState('');
  const [movingMcqBusy, setMovingMcqBusy] = useState(false);
  const [activeMcqSubjectFilter, setActiveMcqSubjectFilter] = useState<string>('');
  const [renamingMcqSubject, setRenamingMcqSubject] = useState<string | null>(null);
  const [renameMcqSubjectDraft, setRenameMcqSubjectDraft] = useState('');
  const [movingMcqDeckId, setMovingMcqDeckId] = useState<string | null>(null);
  const [moveMcqSubjectDraft, setMoveMcqSubjectDraft] = useState('');
  const prevSyncedSubjRef = useRef<string>('');
  const skipEmbeddedClearRef = useRef<boolean>(false);

  // Join setup state
  const [joinCode, setJoinCode] = useState('');
  const [joinNickname, setJoinNickname] = useState<string>(defaultNickname || '');

  // Live WebSocket room state
  const [wsConnected, setWsConnected] = useState(false);
  const [room, setRoom] = useState<QuizRoomState | null>(null);
  const [playerId, setPlayerId] = useState<string | null>(null);
  const [answerInput, setAnswerInput] = useState('');
  const [blankInputs, setBlankInputs] = useState<string[]>([]);
  const [lastMasteryDelta, setLastMasteryDelta] = useState<AdaptiveOutcomeDelta | null>(null);
  const [timeLeftMs, setTimeLeftMs] = useState(0);
  const [copiedCode, setCopiedCode] = useState(false);
  const [muted, setMuted] = useState(true);

  const [backendMode, setBackendMode] = useState<'server' | 'cloud'>('server');
  const [hostActionBusy, setHostActionBusy] = useState(false);
  const [creatingRoom, setCreatingRoom] = useState(false);
  const [joiningRoom, setJoiningRoom] = useState(false);

  const wsRef = useRef<WebSocket | null>(null);
  const wsConnectPromiseRef = useRef<Promise<WebSocket> | null>(null);
  const pendingRoomActionRef = useRef<{
    resolve: () => void;
    reject: (err: Error) => void;
    timer: number;
  } | null>(null);
  const clockOffsetRef = useRef<number>(0);
  const lastSoundStatusRef = useRef<string>('');
  const lastRoundKeyRef = useRef<string>('');
  const localDeadlineRef = useRef<{ key: string; endsAt: number }>({ key: '', endsAt: 0 });
  const reconnectAttemptedRef = useRef(false);
  const cloudUnsubRef = useRef<(() => void) | null>(null);
  const cloudQuestionsRef = useRef<CloudQuizCard[]>([]);
  const cloudPlayersRef = useRef<CloudPlayerDoc[]>([]);
  const cloudGradingLocksRef = useRef<Set<string>>(new Set());
  const cloudRevealingRoundRef = useRef<string | null>(null);
  const cloudRoundIndexRef = useRef<number>(-1);
  const cloudRoundIdRef = useRef<string>('');
  const cloudRoundStatusRef = useRef<string>('lobby');
  const hostActionPendingRef = useRef<boolean>(false);
  const brawlPendingResolversRef = useRef<Map<string, (res: BrawlAnswerFeedback) => void>>(
    new Map()
  );
  const lastSubmittedStageRef = useRef<{ roundKey: string; stage: AdaptiveStage } | null>(null);
  const lockedClassicRoundRef = useRef<{
    roundKey: string;
    format: QuizQuestionFormat;
    stage: AdaptiveStage;
    score: number;
    mode: QuizAnswerMode;
  } | null>(null);
  const onReturnToLastNotesRef = useRef(onReturnToLastNotes);
  onReturnToLastNotesRef.current = onReturnToLastNotes;
  const workspaceRef = useRef(workspace);
  workspaceRef.current = workspace;
  const brawlStatsTrackRef = useRef({
    correctCount: 0,
    streak: 0,
    bestStreak: 0,
    bonusPoints: 0,
    seenQuestionKeys: new Set<string>(),
    missedQuestionKeys: new Set<string>(),
  });
  const submittingClassicAnswerRef = useRef<boolean>(false);
  const brawlCoopListenersRef = useRef<{
    onWorld?: (world: BrawlWorldSnapshot) => void;
    onHero?: (hero: BrawlHeroPacket) => void;
    onAction?: (action: BrawlCoopActionPacket) => void;
  }>({});

  const wasActiveTabRef = useRef<boolean>(Boolean(isActiveTab));
  const onRequestDecksRef = useRef(onRequestDecks);
  onRequestDecksRef.current = onRequestDecks;
  const selectedDeckIdRef = useRef(selectedDeckId);
  selectedDeckIdRef.current = selectedDeckId;
  const snapshotCardCountRef = useRef(deckSnapshot.cards.length);
  snapshotCardCountRef.current = deckSnapshot.cards.length;
  const backendModeRef = useRef<'server' | 'cloud'>(backendMode);
  backendModeRef.current = backendMode;
  const decksRef = useRef<QuizDeckSummary[]>(decks);
  decksRef.current = decks;

  useEffect(() => {
    onRequestDecksRef.current();
  }, []);

  useEffect(() => {
    if (defaultNickname && defaultNickname !== 'Guest Student') {
      setHostNickname((prev) => (prev === 'Host' || !prev ? defaultNickname : prev));
      setJoinNickname((prev) => (!prev ? defaultNickname : prev));
    }
  }, [defaultNickname]);

  const applyFetchedDecks = useCallback((list: QuizDeckSummary[]) => {
    setDecks(list);
    const validIds = new Set(list.map((d) => d.id));
    setSelectedMcqDeckIds((prev) => {
      if (prev.length === 0) return prev;
      const filtered = prev.filter((id) => validIds.has(id));
      return filtered.length === prev.length ? prev : filtered;
    });
    const curSelected = selectedDeckIdRef.current;
    if (list.length > 0 && (!curSelected || !validIds.has(curSelected))) {
      setSelectedDeckId(list[0].id);
      setSelectedSections(list[0].sections.map((s) => s.name));
    }
    if (list.length === 0 && snapshotCardCountRef.current > 0) {
      setShowMcqCreator(true);
    }
  }, []);

  const fetchDecks = useCallback(
    async (modeOverride?: McqBackendMode, opts?: { force?: boolean }) => {
      const targetMode = modeOverride ?? backendModeRef.current;
      if (decksRef.current.length === 0) {
        setLoadingDecks(true);
      }
      try {
        const { decks: loadedDecks, mode } = await fetchMcqDecksApi(targetMode, opts);
        setBackendMode(mode);
        applyFetchedDecks(loadedDecks);
        setErrorMsg((prev) => (prev === 'Failed to fetch saved decks.' ? null : prev));
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Failed to fetch saved decks.');
      } finally {
        setLoadingDecks(false);
      }
    },
    [applyFetchedDecks]
  );

  useEffect(() => {
    void fetchDecks(undefined, externalRefreshNonce ? { force: true } : undefined);
  }, [fetchDecks, externalRefreshNonce]);

  useEffect(() => {
    const onMcqUpdated = () => {
      applyFetchedDecks(readCachedCloudDecks());
      void fetchDecks(undefined, { force: true });
    };
    window.addEventListener('studyweb:mcq-decks-updated', onMcqUpdated);
    return () => window.removeEventListener('studyweb:mcq-decks-updated', onMcqUpdated);
  }, [applyFetchedDecks, fetchDecks]);

  useEffect(() => {
    const wasActive = wasActiveTabRef.current;
    wasActiveTabRef.current = Boolean(isActiveTab);
    if (isActiveTab && !wasActive) {
      onRequestDecksRef.current();
      void fetchDecks();
    }
  }, [isActiveTab, fetchDecks]);

  const attachCloudSubscription = useCallback(
    (code: string, pId: string, hostQuestions?: CloudQuizCard[], initialRoom?: QuizRoomState) => {
      if (cloudUnsubRef.current) {
        cloudUnsubRef.current();
        cloudUnsubRef.current = null;
      }
      if (hostQuestions) {
        cloudQuestionsRef.current = hostQuestions;
      }
      cloudGradingLocksRef.current.clear();
      cloudRevealingRoundRef.current = null;
      setPlayerId(pId);
      setWsConnected(true);
      if (initialRoom) {
        clockOffsetRef.current = 0;
        cloudRoundIndexRef.current = initialRoom.currentIndex;
        cloudRoundIdRef.current = initialRoom.roundId || `r_${initialRoom.currentIndex}`;
        cloudRoundStatusRef.current = initialRoom.status;
        setRoom(initialRoom);
      }
      setErrorMsg(null);
      setInfoMsg(null);

      try {
        sessionStorage.setItem(
          SESSION_STORAGE_KEY,
          JSON.stringify({
            mode: 'cloud',
            code,
            playerId: pId,
            questions: hostQuestions || undefined,
          })
        );
      } catch {
        // ignore
      }

      cloudUnsubRef.current = subscribeCloudRoom(
        code,
        pId,
        (nextRoom, rawPlayers) => {
          const roundId = nextRoom.roundId || `r_${nextRoom.currentIndex}`;
          cloudPlayersRef.current = rawPlayers;
          cloudRoundIndexRef.current = nextRoom.currentIndex;
          cloudRoundIdRef.current = roundId;
          cloudRoundStatusRef.current = nextRoom.status;
          clockOffsetRef.current = 0;
          setRoom(nextRoom);

          // Host-authoritative grading on submit & auto-reveal when everyone is done for THIS roundId
          if (cloudQuestionsRef.current.length > 0 && nextRoom.status === 'question') {
            if (cloudRevealingRoundRef.current && cloudRevealingRoundRef.current !== roundId) {
              cloudRevealingRoundRef.current = null;
            }
            const qIdx = nextRoom.currentIndex;
            const card = cloudQuestionsRef.current[qIdx];
            if (card) {
              for (const p of rawPlayers) {
                const submittedForRound = p.pendingRoundId
                  ? p.pendingRoundId === roundId
                  : p.pendingQuestionIndex === qIdx;
                if (p.hasSubmitted && p.gradingStatus === 'grading' && submittedForRound) {
                  const lockKey = `${roundId}:${p.id}`;
                  if (!cloudGradingLocksRef.current.has(lockKey)) {
                    cloudGradingLocksRef.current.add(lockKey);
                    void (async () => {
                      const outcome = await gradeBrawlAnswerLocalOrCloud({
                        question: card.question,
                        officialAnswer: card.answer,
                        studentAnswer: p.pendingAnswer || '',
                        isMcq:
                          nextRoom.questionFormat === 'mcq' ||
                          (nextRoom.questionFormat !== 'adaptive' &&
                            ((card.choices?.length ?? 0) >= 2 || (card.options?.length ?? 0) >= 2)),
                      });
                      if (cloudRoundIdRef.current !== roundId) {
                        return;
                      }
                      await hostApplyPlayerGrade({
                        code: nextRoom.code,
                        player: p,
                        questionIndex: qIdx,
                        roundId,
                        questionStartedAt: nextRoom.questionStartedAt,
                        timerSeconds: nextRoom.timerSeconds,
                        correct: outcome.correct,
                        source: outcome.source,
                      });
                    })().catch(() => {
                      cloudGradingLocksRef.current.delete(lockKey);
                    });
                  }
                }
              }
            }

            const connected = rawPlayers.filter((p) => p.connected);
            const allDone =
              connected.length > 0 &&
              connected.every((p) => {
                const forRound = p.pendingRoundId
                  ? p.pendingRoundId === roundId
                  : p.pendingQuestionIndex === qIdx;
                return p.hasSubmitted && p.gradingStatus === 'done' && forRound;
              });
            if (allDone && cloudRevealingRoundRef.current !== roundId) {
              cloudRevealingRoundRef.current = roundId;
              void hostRevealCloudRound({
                code: nextRoom.code,
                questions: cloudQuestionsRef.current,
                currentIndex: qIdx,
                expectedRoundId: roundId,
                players: rawPlayers,
              });
            }
          } else if (nextRoom.status !== 'question') {
            cloudRevealingRoundRef.current = null;
          }
        },
        () => {
          if (cloudUnsubRef.current) {
            cloudUnsubRef.current();
            cloudUnsubRef.current = null;
          }
          cloudQuestionsRef.current = [];
          try {
            sessionStorage.removeItem(SESSION_STORAGE_KEY);
          } catch {
            // ignore
          }
          setRoom(null);
          setPlayerId(null);
          setErrorMsg('Quiz room closed by host.');
        },
        (msg) => {
          setErrorMsg(msg);
        }
      );
    },
    []
  );

  // Connect WebSocket once, sharing any in-flight handshake for instant room creation
  const connectWebSocket = useCallback((): Promise<WebSocket> => {
    const existing = wsRef.current;
    if (existing && existing.readyState === WebSocket.OPEN) {
      return Promise.resolve(existing);
    }
    if (wsConnectPromiseRef.current && existing && existing.readyState === WebSocket.CONNECTING) {
      return wsConnectPromiseRef.current;
    }
    if (!isServerReachable()) {
      return Promise.reject(new Error('Live Quiz server unreachable; using Cloud mode.'));
    }

    const promise = new Promise<WebSocket>((resolve, reject) => {
      let settled = false;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const url = `${proto}//${window.location.host}/ws/quiz`;
      const ws = new WebSocket(url);
      wsRef.current = ws;

      const clearInflight = () => {
        if (wsConnectPromiseRef.current === promise) {
          wsConnectPromiseRef.current = null;
        }
      };

      const timeout = window.setTimeout(() => {
        if (!settled && ws.readyState !== WebSocket.OPEN) {
          settled = true;
          clearInflight();
          markServerUnavailable();
          if (wsRef.current === ws) wsRef.current = null;
          try {
            ws.close();
          } catch {
            // ignore
          }
          reject(new Error('Timed out connecting to Live Quiz server.'));
        }
      }, 1500);

      ws.onopen = () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timeout);
        clearInflight();
        setWsConnected(true);
        resolve(ws);
      };

      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(String(ev.data)) as {
            type: string;
            code?: string;
            playerId?: string;
            room?: QuizRoomState;
            message?: string;
            requestId?: string;
            correct?: boolean;
            officialAnswer?: string;
            pointsAwarded?: number;
            streak?: number;
            world?: BrawlWorldSnapshot;
            hero?: BrawlHeroPacket;
            action?: BrawlCoopActionPacket;
          };

          if (msg.type === 'quiz:error') {
            if (pendingRoomActionRef.current) {
              const pending = pendingRoomActionRef.current;
              pendingRoomActionRef.current = null;
              window.clearTimeout(pending.timer);
              pending.reject(new Error(msg.message || 'Quiz error occurred.'));
            } else {
              setErrorMsg(msg.message || 'Quiz error occurred.');
            }
            return;
          }

          if (msg.type === 'quiz:brawl-world' && msg.world) {
            brawlCoopListenersRef.current.onWorld?.(msg.world);
            return;
          }

          if (msg.type === 'quiz:brawl-hero' && msg.hero) {
            brawlCoopListenersRef.current.onHero?.(msg.hero);
            return;
          }

          if (msg.type === 'quiz:brawl-action' && msg.action) {
            brawlCoopListenersRef.current.onAction?.(msg.action);
            return;
          }

          if (msg.type === 'quiz:brawl-graded' && msg.requestId) {
            const resolver = brawlPendingResolversRef.current.get(msg.requestId);
            if (resolver) {
              brawlPendingResolversRef.current.delete(msg.requestId);
              resolver({
                correct: Boolean(msg.correct),
                officialAnswer: String(msg.officialAnswer || ''),
                pointsAwarded: Number(msg.pointsAwarded || 0),
                streak: Number(msg.streak || 0),
              });
            }
            return;
          }

          if (msg.type === 'quiz:joined' && msg.room && msg.playerId) {
            clockOffsetRef.current = msg.room.serverNow - Date.now();
            setPlayerId(msg.playerId);
            setRoom(msg.room);
            setErrorMsg(null);
            setInfoMsg(null);
            if (pendingRoomActionRef.current) {
              const pending = pendingRoomActionRef.current;
              pendingRoomActionRef.current = null;
              window.clearTimeout(pending.timer);
              pending.resolve();
            }
            brawlStatsTrackRef.current = {
              correctCount: 0,
              streak: 0,
              bestStreak: 0,
              bonusPoints: 0,
              seenQuestionKeys: new Set<string>(),
              missedQuestionKeys: new Set<string>(),
            };
            try {
              sessionStorage.setItem(
                SESSION_STORAGE_KEY,
                JSON.stringify({ code: msg.room.code, playerId: msg.playerId })
              );
            } catch {
              // ignore
            }
            return;
          }

          if (msg.type === 'quiz:state' && msg.room) {
            clockOffsetRef.current = msg.room.serverNow - Date.now();
            const nextRoom = msg.room;
            setRoom((prev) =>
              prev && prev.code === nextRoom.code && nextRoom.brawlDeck === undefined && prev.brawlDeck
                ? { ...nextRoom, brawlDeck: prev.brawlDeck }
                : nextRoom
            );
          }
        } catch {
          // ignore malformed messages
        }
      };

      ws.onclose = () => {
        setWsConnected(false);
        clearInflight();
        if (wsRef.current === ws) {
          wsRef.current = null;
        }
        if (!settled) {
          settled = true;
          window.clearTimeout(timeout);
          reject(new Error('Live Quiz connection closed.'));
        }
        if (pendingRoomActionRef.current) {
          const pending = pendingRoomActionRef.current;
          pendingRoomActionRef.current = null;
          window.clearTimeout(pending.timer);
          pending.reject(new Error('Live Quiz connection closed.'));
        }
      };

      ws.onerror = () => {
        if (!settled) {
          settled = true;
          window.clearTimeout(timeout);
          clearInflight();
          markServerUnavailable();
          if (wsRef.current === ws) wsRef.current = null;
          setWsConnected(false);
          reject(new Error('WebSocket connection error.'));
        }
      };
    });
    wsConnectPromiseRef.current = promise;
    return promise;
  }, []);

  const sendWsAndWaitForJoin = useCallback(
    (ws: WebSocket, payload: Record<string, unknown>, timeoutMs = 2000): Promise<void> => {
      if (pendingRoomActionRef.current) {
        const prev = pendingRoomActionRef.current;
        pendingRoomActionRef.current = null;
        window.clearTimeout(prev.timer);
        prev.reject(new Error('Superseded by new request.'));
      }
      return new Promise<void>((resolve, reject) => {
        const timer = window.setTimeout(() => {
          if (pendingRoomActionRef.current) {
            pendingRoomActionRef.current = null;
          }
          markServerUnavailable();
          reject(new Error('Live Quiz server did not respond in time.'));
        }, timeoutMs);
        pendingRoomActionRef.current = { resolve, reject, timer };
        try {
          ws.send(JSON.stringify(payload));
        } catch (err) {
          window.clearTimeout(timer);
          pendingRoomActionRef.current = null;
          reject(err instanceof Error ? err : new Error('Failed to send room request.'));
        }
      });
    },
    []
  );

  // Reconnect if user refreshed inside an active room
  useEffect(() => {
    if (reconnectAttemptedRef.current) return;
    reconnectAttemptedRef.current = true;
    try {
      const raw = sessionStorage.getItem(SESSION_STORAGE_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw) as {
        mode?: 'server' | 'cloud';
        code?: string;
        playerId?: string;
        questions?: CloudQuizCard[];
      };
      if (!saved.code || !saved.playerId) return;

      if (saved.mode === 'cloud') {
        setBackendMode('cloud');
        void joinCloudRoom({ code: saved.code, prevPlayerId: saved.playerId })
          .then((res) => {
            attachCloudSubscription(
              res.code,
              res.playerId,
              Array.isArray(saved.questions) ? saved.questions : undefined
            );
          })
          .catch(() => {
            sessionStorage.removeItem(SESSION_STORAGE_KEY);
          });
        return;
      }

      void connectWebSocket()
        .then((ws) => {
          ws.send(
            JSON.stringify({
              type: 'quiz:join',
              code: saved.code,
              playerId: saved.playerId,
            })
          );
        })
        .catch(() => {
          sessionStorage.removeItem(SESSION_STORAGE_KEY);
        });
    } catch {
      // ignore
    }
  }, [connectWebSocket, attachCloudSubscription]);

  // Pre-warm WebSocket and Monster Brawl assets shortly after entering Live Quiz
  useEffect(() => {
    if (!isActiveTab) return;
    const timer = window.setTimeout(() => {
      if (backendModeRef.current === 'server' && isServerReachable()) {
        void connectWebSocket().catch(() => {});
      }
      void preloadMonsterAssets().catch(() => {});
    }, 200);
    return () => window.clearTimeout(timer);
  }, [isActiveTab, connectWebSocket]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      wsConnectPromiseRef.current = null;
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
      if (cloudUnsubRef.current) {
        cloudUnsubRef.current();
        cloudUnsubRef.current = null;
      }
    };
  }, []);

  const findMatchingFlashcard = useCallback(
    (cardId?: string, questionText?: string): StudyFlashcard | undefined => {
      const list = workspaceRef.current?.flashcards;
      if (!list?.length) return undefined;
      if (cardId) {
        const byId = list.find((fc) => fc.id === cardId);
        if (byId) return byId;
      }
      const normQ = questionText ? normalizeAdaptiveQuestion(questionText) : '';
      if (!normQ) return undefined;
      return list.find((fc) => normalizeAdaptiveQuestion(fc.q) === normQ);
    },
    []
  );

  const resolveSubjectNameForCard = useCallback(
    (matchedFc?: StudyFlashcard): string => {
      if (matchedFc) {
        const subj = workspaceRef.current?.subjects.find((s) => s.id === matchedFc.subjectId);
        if (subj?.name) return subj.name;
      }
      if (room?.deckId) {
        const d = decksRef.current.find((dk) => dk.id === room.deckId);
        if (d?.subject) return d.subject;
      }
      return activeSubjectName || 'General';
    },
    [activeSubjectName, room?.deckId]
  );

  const handleRecordLiveQuizOutcome = useCallback(
    (params: {
      cardId?: string;
      question: string;
      section?: string;
      correct: boolean;
      stageTested: AdaptiveStage;
      elapsedMs?: number;
      source: 'live-quiz' | 'monster-brawl';
      sameSessionRepeat?: boolean;
      afterFeedback?: boolean;
    }): AdaptiveOutcomeDelta | null => {
      const q = String(params.question || '').trim();
      if (!q) return null;
      const matchedFc = findMatchingFlashcard(params.cardId, q);
      const subjectName = resolveSubjectNameForCard(matchedFc);
      const isAdaptiveTwoStep = room?.questionFormat === 'adaptive';
      const delta = recordGlobalQuizOutcome({
        question: q,
        subjectName,
        section: params.section || matchedFc?.sectionName || room?.deckTitle || 'Deck',
        learningItemId: matchedFc?.learningItemId,
        sourceMcqDeckId: matchedFc?.sourceMcqDeckId || room?.deckId,
        sourceMcqCardId: matchedFc?.sourceMcqCardId || params.cardId,
        deckId: room?.deckId,
        cardId: params.cardId,
        correct: params.correct,
        stageTested: params.stageTested,
        latencyMs: Math.max(500, params.elapsedMs || 4500),
        source: params.source,
        twoStep: isAdaptiveTwoStep,
        flashcardBox: matchedFc?.box,
        flashcardReps: matchedFc?.reps,
        flashcardIntervalDays: matchedFc?.intervalDays,
        sameSessionRepeat: params.sameSessionRepeat,
        afterFeedback: params.afterFeedback,
      });

      if (onUpdateWorkspace) {
        const normQ = normalizeAdaptiveQuestion(q);
        onUpdateWorkspace((prev: WorkspaceData) => {
          let changed = false;
          const nextFlashcards = prev.flashcards.map((fc: StudyFlashcard) => {
            const matchesByExplicitId = Boolean(
              (matchedFc && fc.id === matchedFc.id) ||
                (params.cardId &&
                  (fc.id === params.cardId ||
                    (room?.deckId &&
                      fc.sourceMcqDeckId === room.deckId &&
                      fc.sourceMcqCardId === params.cardId)))
            );
            const matchesBySafeText =
              !matchedFc &&
              !fc.sourceMcqDeckId &&
              normalizeAdaptiveQuestion(fc.q) === normQ;
            if (!matchesByExplicitId && !matchesBySafeText) return fc;
            changed = true;
            const rating: 1 | 3 | 4 = !params.correct
              ? 1
              : delta.nextStage >= 4 &&
                (params.stageTested >= 3 || (isAdaptiveTwoStep && params.stageTested >= 2))
              ? 4
              : 3;
            return applyFlashcardReview(fc, rating);
          });
          return changed
            ? { ...prev, flashcards: nextFlashcards, updatedAt: new Date().toISOString() }
            : prev;
        });
      }

      return delta;
    },
    [
      findMatchingFlashcard,
      onUpdateWorkspace,
      resolveSubjectNameForCard,
      room?.deckTitle,
      room?.questionFormat,
    ]
  );

  // Clear answer input when advancing to a new round + record global mastery & audio cue on reveal/finish
  useEffect(() => {
    if (!room) {
      lastRoundKeyRef.current = '';
      lastSoundStatusRef.current = '';
      lastSubmittedStageRef.current = null;
      lockedClassicRoundRef.current = null;
      setLastMasteryDelta(null);
      return;
    }

    const roundKey = `${room.code}:${room.roundId || room.currentIndex}`;
    if (roundKey !== lastRoundKeyRef.current) {
      lastRoundKeyRef.current = roundKey;
      submittingClassicAnswerRef.current = false;
      setAnswerInput('');
      setBlankInputs([]);
      setLastMasteryDelta(null);
      lastSubmittedStageRef.current = null;
    }

    const stateKey = `${room.status}:${room.roundId || room.currentIndex}`;
    if (stateKey !== lastSoundStatusRef.current) {
      lastSoundStatusRef.current = stateKey;
      if (room.status === 'reveal' && playerId && room.gameMode !== 'monster-brawl') {
        const mePlayer = room.players.find((p) => p.id === playerId);
        const wasCorrect = Boolean(mePlayer?.lastSubmission?.correct);
        playQuizTone(wasCorrect ? 'correct' : 'wrong', muted);
        if (room.currentQuestion) {
          const lockedStage: AdaptiveStage =
            lastSubmittedStageRef.current?.roundKey === roundKey
              ? lastSubmittedStageRef.current.stage
              : lockedClassicRoundRef.current?.roundKey === roundKey
              ? lockedClassicRoundRef.current.mode === 'mcq'
                ? 1
                : lockedClassicRoundRef.current.mode === 'blank'
                ? 2
                : lockedClassicRoundRef.current.stage
              : room.questionFormat === 'mcq'
              ? 1
              : room.questionFormat === 'typed'
              ? 3
              : 1;
          const delta = handleRecordLiveQuizOutcome({
            cardId: room.currentQuestion.cardId,
            question: room.currentQuestion.question,
            section: room.currentQuestion.section,
            correct: wasCorrect,
            stageTested: lockedStage,
            elapsedMs: mePlayer?.lastSubmission?.elapsedMs || room.timerSeconds * 1000,
            source: 'live-quiz',
          });
          setLastMasteryDelta(delta);
        }
      } else if (room.status === 'finished') {
        playQuizTone('finish', muted);
      }
    }
  }, [room, playerId, muted, handleRecordLiveQuizOutcome]);

  // Escape hotkey returns to the exact last-visited Study Notes page when no modal/editor is open
  useEffect(() => {
    if (!isActiveTab) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.repeat) return;
      if (
        byokModalOpen ||
        showCreateMcqSubject ||
        showMcqCreator ||
        showFormatGuide ||
        Boolean(confirmDeleteDeckId) ||
        Boolean(renamingMcqDeckId) ||
        Boolean(renamingSecId) ||
        Boolean(editingCardId) ||
        Boolean(editingSecId) ||
        Boolean(editingMcqDeckId) ||
        Boolean(document.querySelector('[role="dialog"]'))
      ) {
        return;
      }
      const handler = onReturnToLastNotesRef.current;
      if (!handler) return;
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
      if (document.fullscreenElement && typeof document.exitFullscreen === 'function') {
        void document.exitFullscreen().catch(() => {});
      }
      e.preventDefault();
      handler();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    isActiveTab,
    byokModalOpen,
    showCreateMcqSubject,
    showMcqCreator,
    showFormatGuide,
    confirmDeleteDeckId,
    renamingMcqDeckId,
    renamingSecId,
    editingCardId,
    editingSecId,
    editingMcqDeckId,
  ]);

  // Clock-skew resilient countdown timer anchored per round
  useEffect(() => {
    if (!room || room.status !== 'question' || !room.questionEndsAt) {
      setTimeLeftMs(0);
      return;
    }

    const anchorKey = `${room.code}:${room.roundId || room.currentIndex}:question`;
    const timerMs = room.timerSeconds * 1000;
    if (localDeadlineRef.current.key !== anchorKey) {
      const estimatedNow = Date.now() + clockOffsetRef.current;
      const rawRemaining = room.questionEndsAt - estimatedNow;
      // If cross-device clock skew makes rawRemaining negative or way past timerMs, anchor cleanly to full timerMs from receipt
      const safeRemaining =
        rawRemaining > timerMs + 2500 || rawRemaining < 500
          ? timerMs
          : Math.min(timerMs, Math.max(1000, rawRemaining));
      localDeadlineRef.current = {
        key: anchorKey,
        endsAt: Date.now() + safeRemaining,
      };
    }

    let lastBucket = -1;
    const update = () => {
      const next = Math.max(0, localDeadlineRef.current.endsAt - Date.now());
      const bucket = next === 0 ? 0 : Math.ceil(next / 200);
      if (bucket !== lastBucket) {
        lastBucket = bucket;
        setTimeLeftMs(next);
      }
    };
    update();
    const id = window.setInterval(update, 250);
    return () => window.clearInterval(id);
  }, [room?.code, room?.status, room?.currentIndex, room?.roundId, room?.questionEndsAt, room?.timerSeconds]);

  // Host countdown auto-reveal timer when running in Cloud Mode (anchored by roundId, waits up to 6s for in-flight grades)
  useEffect(() => {
    if (
      backendMode !== 'cloud' ||
      !room ||
      room.status !== 'question' ||
      !room.questionEndsAt ||
      cloudQuestionsRef.current.length === 0
    ) {
      return;
    }

    const roomCode = room.code;
    const qIdx = room.currentIndex;
    const expectedRoundId = room.roundId || `r_${qIdx}`;
    const timerMs = room.timerSeconds * 1000;
    const rawRemaining = room.questionEndsAt - Date.now();
    const msRemaining =
      rawRemaining > timerMs + 2500 || rawRemaining < 1000
        ? timerMs
        : Math.min(timerMs, rawRemaining);

    let cancelled = false;
    let pollInterval: number | null = null;

    const timer = window.setTimeout(() => {
      if (
        cancelled ||
        cloudRevealingRoundRef.current === expectedRoundId ||
        cloudRoundIdRef.current !== expectedRoundId ||
        cloudRoundStatusRef.current !== 'question'
      ) {
        return;
      }
      cloudRevealingRoundRef.current = expectedRoundId;

      const waitStarted = Date.now();
      const attemptReveal = () => {
        if (
          cancelled ||
          cloudRoundIdRef.current !== expectedRoundId ||
          cloudRoundStatusRef.current !== 'question'
        ) {
          if (pollInterval !== null) {
            window.clearInterval(pollInterval);
            pollInterval = null;
          }
          return;
        }

        const hasPendingGrades = cloudPlayersRef.current.some((p) => {
          const forRound = p.pendingRoundId
            ? p.pendingRoundId === expectedRoundId
            : p.pendingQuestionIndex === qIdx;
          return p.hasSubmitted && forRound && p.gradingStatus === 'grading';
        });

        if (!hasPendingGrades || Date.now() - waitStarted >= 6000) {
          if (pollInterval !== null) {
            window.clearInterval(pollInterval);
            pollInterval = null;
          }
          void hostRevealCloudRound({
            code: roomCode,
            questions: cloudQuestionsRef.current,
            currentIndex: qIdx,
            expectedRoundId,
            players: cloudPlayersRef.current,
          });
        }
      };

      const hasPendingAtExpiry = cloudPlayersRef.current.some((p) => {
        const forRound = p.pendingRoundId
          ? p.pendingRoundId === expectedRoundId
          : p.pendingQuestionIndex === qIdx;
        return p.hasSubmitted && forRound && p.gradingStatus === 'grading';
      });

      if (!hasPendingAtExpiry) {
        attemptReveal();
      } else {
        pollInterval = window.setInterval(attemptReveal, 200);
      }
    }, msRemaining);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      if (pollInterval !== null) {
        window.clearInterval(pollInterval);
      }
    };
  }, [
    backendMode,
    room?.code,
    room?.status,
    room?.currentIndex,
    room?.roundId,
    room?.questionEndsAt,
    room?.timerSeconds,
  ]);

  const sendWs = useCallback(
    async (payload: Record<string, unknown>) => {
      setErrorMsg(null);
      try {
        const ws = await connectWebSocket();
        ws.send(JSON.stringify(payload));
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Unable to reach Live Quiz server.');
      }
    },
    [connectWebSocket]
  );

  const sendHostAction = useCallback(
    async (action: 'start' | 'reveal' | 'next' | 'restart' | 'finish-brawl') => {
      if (!room || hostActionPendingRef.current) return;
      hostActionPendingRef.current = true;
      setHostActionBusy(true);
      setErrorMsg(null);
      const currentRoundId = room.roundId || `r_${room.currentIndex}`;
      try {
        if (backendMode === 'server') {
          await sendWs({ type: `quiz:${action}`, roundId: room.roundId });
          window.setTimeout(() => {
            hostActionPendingRef.current = false;
            setHostActionBusy(false);
          }, 350);
          return;
        }
        if (action === 'start') {
          cloudRevealingRoundRef.current = null;
          const preserveOrder = room.questionFormat === 'adaptive';
          const freshlyShuffled = prepareFreshCloudQuestions(cloudQuestionsRef.current, {
            preserveOrder,
          });
          cloudQuestionsRef.current = freshlyShuffled;
          if (room.gameMode === 'monster-brawl') {
            await hostStartCloudBrawl(room.code, freshlyShuffled, { preserveOrder });
          } else {
            await hostStartCloudQuestion({
              code: room.code,
              questions: freshlyShuffled,
              index: 0,
              expectedRoundId: currentRoundId,
              timerSeconds: room.timerSeconds,
              players: cloudPlayersRef.current,
              questionFormat: room.questionFormat,
            });
          }
        } else if (action === 'finish-brawl') {
          await hostFinishCloudBrawl(room.code);
        } else if (action === 'reveal') {
          cloudRevealingRoundRef.current = currentRoundId;
          await hostRevealCloudRound({
            code: room.code,
            questions: cloudQuestionsRef.current,
            currentIndex: room.currentIndex,
            expectedRoundId: currentRoundId,
            players: cloudPlayersRef.current,
          });
        } else if (action === 'next') {
          if (room.status === 'question') {
            cloudRevealingRoundRef.current = currentRoundId;
            await hostRevealCloudRound({
              code: room.code,
              questions: cloudQuestionsRef.current,
              currentIndex: room.currentIndex,
              expectedRoundId: currentRoundId,
              players: cloudPlayersRef.current,
            });
          } else if (room.status === 'reveal') {
            cloudRevealingRoundRef.current = null;
            await hostStartCloudQuestion({
              code: room.code,
              questions: cloudQuestionsRef.current,
              index: room.currentIndex + 1,
              expectedRoundId: currentRoundId,
              timerSeconds: room.timerSeconds,
              players: cloudPlayersRef.current,
              questionFormat: room.questionFormat,
            });
          }
        } else if (action === 'restart') {
          cloudRevealingRoundRef.current = null;
          brawlStatsTrackRef.current = {
            correctCount: 0,
            streak: 0,
            bestStreak: 0,
            bonusPoints: 0,
            seenQuestionKeys: new Set<string>(),
            missedQuestionKeys: new Set<string>(),
          };
          const reshuffled = await hostRestartCloudRoom({
            code: room.code,
            questions: cloudQuestionsRef.current,
            players: cloudPlayersRef.current,
          });
          cloudQuestionsRef.current = reshuffled;
        }
        hostActionPendingRef.current = false;
        setHostActionBusy(false);
      } catch (err) {
        hostActionPendingRef.current = false;
        setHostActionBusy(false);
        setErrorMsg(err instanceof Error ? err.message : 'Failed to update Cloud quiz room.');
      }
    },
    [backendMode, room, sendWs]
  );

  // Parsed MCQ/CSV live preview
  const parsedImport = useMemo(() => parseQuizInputText(csvText), [csvText]);
  const csvPreviewCards = parsedImport.cards;
  const csvPreviewPlan = useMemo(
    () =>
      groupImportedMcqDecks({
        cards: csvPreviewCards,
        defaultSubject: importSubject,
        importTitle,
      }),
    [csvPreviewCards, importSubject, importTitle]
  );
  const csvPreviewSections = useMemo(() => {
    const map = new Map<string, number>();
    csvPreviewCards.forEach((c) => {
      map.set(c.section, (map.get(c.section) || 0) + 1);
    });
    return Array.from(map.entries()).map(([name, count]) => ({ name, count }));
  }, [csvPreviewCards]);

  // Current StudyWeb flashcards grouped by Subject -> Section
  const validSnapshotCards = useMemo(
    () => deckSnapshot.cards.filter((c) => c.q.trim().length > 0 && c.a.trim().length > 0),
    [deckSnapshot.cards]
  );

  const snapshotSubjectGroups = useMemo<SnapshotSubjectGroup[]>(() => {
    const subjMap = new Map<string, SnapshotSubjectGroup>();
    const secMap = new Map<string, SnapshotSectionGroup>();

    validSnapshotCards.forEach((card) => {
      const subjId = card.subjId || 'general_subj';
      const subjName = card.subjName || 'General';
      const secId = card.secId || `${subjId}__${card.topicId || 'topic'}__${card.secName || 'General'}`;
      const secName = card.secName || card.topicName || 'General';
      const topicId = card.topicId || '';
      const topicName = card.topicName || '';

      let subj = subjMap.get(subjId);
      if (!subj) {
        subj = { subjId, subjName, sections: [], totalCards: 0 };
        subjMap.set(subjId, subj);
      }

      let sec = secMap.get(secId);
      if (!sec) {
        sec = { secId, secName, topicId, topicName, subjId, subjName, cards: [] };
        secMap.set(secId, sec);
        subj.sections.push(sec);
      }
      sec.cards.push(card);
      subj.totalCards += 1;
    });

    return Array.from(subjMap.values());
  }, [validSnapshotCards]);

  const allSnapshotSecIds = useMemo(
    () => snapshotSubjectGroups.flatMap((g) => g.sections.map((s) => s.secId)),
    [snapshotSubjectGroups]
  );

  const deckGroupsBySubject = useMemo(() => {
    const map = new Map<string, DeckGroup[]>();
    (deckSnapshot.deckGroups || []).forEach((g) => {
      const arr = map.get(g.subjectId) || [];
      arr.push(g);
      map.set(g.subjectId, arr);
    });
    return map;
  }, [deckSnapshot.deckGroups]);

  const effectiveFlashcardSubjectId = useMemo(() => {
    if (
      activeFlashcardSubjectId &&
      snapshotSubjectGroups.some((g) => g.subjId === activeFlashcardSubjectId)
    ) {
      return activeFlashcardSubjectId;
    }
    return snapshotSubjectGroups[0]?.subjId || '';
  }, [activeFlashcardSubjectId, snapshotSubjectGroups]);

  const activeFlashcardSubjectGroup = useMemo(
    () =>
      snapshotSubjectGroups.find((g) => g.subjId === effectiveFlashcardSubjectId) || null,
    [snapshotSubjectGroups, effectiveFlashcardSubjectId]
  );

  const allQuizFolderKeys = useMemo(() => {
    if (!activeFlashcardSubjectGroup) return [];
    const subj = activeFlashcardSubjectGroup;
    const groups = deckGroupsBySubject.get(subj.subjId) || [];
    const keys = groups.map((g) => `folder:${g.id}`);
    const folderedSecNames = new Set(groups.flatMap((g) => g.sectionNames));
    const hasOther = subj.sections.some((s) => !folderedSecNames.has(s.secName));
    if (groups.length > 0 && hasOther) {
      keys.push(`other:${subj.subjId}`);
    }
    return keys;
  }, [activeFlashcardSubjectGroup, deckGroupsBySubject]);

  const toggleQuizFolder = useCallback((folderKey: string) => {
    setExpandedQuizFolders((prev) => {
      const next = new Set(prev);
      if (next.has(folderKey)) next.delete(folderKey);
      else next.add(folderKey);
      return next;
    });
  }, []);

  // Start unselected and only prune section IDs that no longer exist in snapshot
  useEffect(() => {
    allSnapshotSecIds.forEach((id) => seenSecIdsRef.current.add(id));
    const validSet = new Set(allSnapshotSecIds);
    setSelectedCurrentSecIds((prev) => prev.filter((id) => validSet.has(id)));
    if (editingSecId && !validSet.has(editingSecId)) {
      setEditingSecId(null);
    }
  }, [allSnapshotSecIds, editingSecId]);

  const snapshotFilterCounts = useMemo(() => {
    let due = 0;
    let flagged = 0;
    let weak = 0;
    validSnapshotCards.forEach((c) => {
      if (c.due) due++;
      if (c.flagged) flagged++;
      if (c.box <= 2) weak++;
    });
    return { all: validSnapshotCards.length, due, flagged, weak };
  }, [validSnapshotCards]);

  const cardMatchesFilter = useCallback(
    (card: DeckFlashcard) => {
      if (flashcardFilter === 'due') return card.due;
      if (flashcardFilter === 'flagged') return card.flagged;
      if (flashcardFilter === 'weak') return card.box <= 2;
      return true;
    },
    [flashcardFilter]
  );

  const selectedCurrentCards = useMemo(() => {
    const secSet = new Set(selectedCurrentSecIds);
    return validSnapshotCards.filter((c) => {
      const secId =
        c.secId || `${c.subjId || 'general_subj'}__${c.topicId || 'topic'}__${c.secName || 'General'}`;
      return secSet.has(secId) && cardMatchesFilter(c);
    });
  }, [validSnapshotCards, selectedCurrentSecIds, cardMatchesFilter]);

  const derivedCurrentQuizTitle = useMemo(() => {
    if (currentQuizTitle.trim()) return currentQuizTitle.trim();
    const secSet = new Set(selectedCurrentSecIds);
    const activeSubjects = snapshotSubjectGroups
      .filter((g) => g.sections.some((s) => secSet.has(s.secId)))
      .map((g) => g.subjName);
    if (activeSubjects.length === 1) return `StudyWeb · ${activeSubjects[0]}`;
    if (activeSubjects.length === 2) return `StudyWeb · ${activeSubjects.join(' & ')}`;
    if (activeSubjects.length > 2) return `StudyWeb · ${activeSubjects.length} Subjects`;
    return 'StudyWeb Flashcards';
  }, [currentQuizTitle, selectedCurrentSecIds, snapshotSubjectGroups]);

  const allSectionLookup = useMemo(() => {
    const map = new Map<string, SnapshotSectionGroup>();
    snapshotSubjectGroups.forEach((subj) => {
      subj.sections.forEach((sec) => {
        map.set(sec.secId, sec);
      });
    });
    return map;
  }, [snapshotSubjectGroups]);

  const editingSectionObj = useMemo(
    () => (editingSecId ? allSectionLookup.get(editingSecId) || null : null),
    [editingSecId, allSectionLookup]
  );

  const buildQuizCardsFromFlashcards = useCallback((cards: DeckFlashcard[]) => {
    // Disambiguate section labels if the same section name exists under multiple subjects/topics
    const secNameOrigins = new Map<string, Set<string>>();
    cards.forEach((c) => {
      const base = (c.secName || c.topicName || 'General').trim();
      const origin = `${c.subjName || ''}::${c.topicName || ''}`;
      if (!secNameOrigins.has(base)) secNameOrigins.set(base, new Set());
      secNameOrigins.get(base)?.add(origin);
    });

    const mapped = cards.map((c) => {
      const base = (c.secName || c.topicName || 'General').trim();
      const multi = (secNameOrigins.get(base)?.size || 0) > 1;
      const prefix = c.topicName && c.topicName !== base ? c.topicName : c.subjName;
      const section = multi && prefix ? `${prefix} · ${base}` : base;
      return {
        question: c.q.trim(),
        answer: c.a.trim(),
        section,
        cardId: c.id,
      };
    });
    // Always shuffle cards when starting
    return shuffleCards(mapped);
  }, []);

  // ---- Workspace Flashcard Management (Rename, Edit/Add/Delete Cards, Merge, Mass Delete) ----
  const handleRenameFlashcardSection = useCallback(
    (sec: SnapshotSectionGroup, nextNameRaw: string) => {
      const nextName = nextNameRaw.trim();
      if (!nextName || !onUpdateWorkspace) {
        setRenamingSecId(null);
        return;
      }
      if (nextName === sec.secName) {
        setRenamingSecId(null);
        return;
      }
      const cardIds = new Set(sec.cards.map((c) => c.id));
      onUpdateWorkspace((prev) => ({
        ...prev,
        flashcards: prev.flashcards.map((fc) =>
          cardIds.has(fc.id) ? { ...fc, sectionName: nextName } : fc
        ),
        deckGroups: (prev.deckGroups || []).map((g) => {
          if (g.subjectId !== sec.subjId) return g;
          if (!g.sectionNames.includes(sec.secName)) return g;
          const updatedNames = Array.from(
            new Set(g.sectionNames.map((n) => (n === sec.secName ? nextName : n)))
          );
          return { ...g, sectionNames: updatedNames };
        }),
      }));
      const nextSecId = `${sec.subjId}__${sec.topicId || 'deck'}__${nextName}`;
      setSelectedCurrentSecIds((prev) => prev.map((id) => (id === sec.secId ? nextSecId : id)));
      if (editingSecId === sec.secId) setEditingSecId(nextSecId);
      setRenamingSecId(null);
      setInfoMsg(`Renamed flashcard deck "${sec.secName}" to "${nextName}".`);
    },
    [onUpdateWorkspace, editingSecId]
  );

  const handleUpdateFlashcardItem = useCallback(
    (cardId: string, qRaw: string, aRaw: string) => {
      const q = qRaw.trim();
      const a = aRaw.trim();
      if (!q || !a || !onUpdateWorkspace) return;
      onUpdateWorkspace((prev) => ({
        ...prev,
        flashcards: prev.flashcards.map((fc) => (fc.id === cardId ? { ...fc, q, a } : fc)),
      }));
      setEditingCardId(null);
    },
    [onUpdateWorkspace]
  );

  const handleToggleFlashcardFlag = useCallback(
    (cardId: string) => {
      if (!onUpdateWorkspace) return;
      onUpdateWorkspace((prev) => ({
        ...prev,
        flashcards: prev.flashcards.map((fc) =>
          fc.id === cardId ? { ...fc, flagged: !fc.flagged } : fc
        ),
      }));
    },
    [onUpdateWorkspace]
  );

  const handleDeleteFlashcardItem = useCallback(
    (cardId: string) => {
      if (!onUpdateWorkspace) return;
      onUpdateWorkspace((prev) => ({
        ...prev,
        flashcards: prev.flashcards.filter((fc) => fc.id !== cardId),
      }));
      if (editingCardId === cardId) setEditingCardId(null);
    },
    [onUpdateWorkspace, editingCardId]
  );

  const handleAddFlashcardToSection = useCallback(
    (sec: SnapshotSectionGroup, qRaw: string, aRaw: string) => {
      const q = qRaw.trim();
      const a = aRaw.trim();
      if (!q || !a || !onUpdateWorkspace) return;
      const newCard: StudyFlashcard = {
        id: `fc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
        subjectId: sec.subjId,
        ...(sec.topicId ? { topicId: sec.topicId } : {}),
        sectionName: sec.secName,
        q,
        a,
        box: 1,
        dueAt: Date.now(),
        flagged: false,
        createdAt: new Date().toISOString(),
      };
      onUpdateWorkspace((prev) => ({
        ...prev,
        flashcards: [...prev.flashcards, newCard],
      }));
      setNewCardQ('');
      setNewCardA('');
    },
    [onUpdateWorkspace]
  );

  const handleMergeFlashcardSections = useCallback(
    (secIds: string[], targetNameRaw: string) => {
      if (!onUpdateWorkspace || secIds.length < 2) return;
      const sections = secIds
        .map((id) => allSectionLookup.get(id))
        .filter((s): s is SnapshotSectionGroup => Boolean(s));
      if (sections.length < 2) return;
      const targetAnchor = sections[0];
      const defaultName =
        sections.length === 2
          ? `${sections[0].secName} + ${sections[1].secName}`
          : `${targetAnchor.secName} + ${sections.length - 1} more`;
      const targetName = targetNameRaw.trim() || defaultName;
      const sourceCards = sections.flatMap((s) => s.cards);
      const cardIdsToMerge = new Set(sourceCards.map((c) => c.id));
      const { kept: dedupedCards, skippedCount } = dedupeExactFlashcards(sourceCards);
      const keepIds = new Set(dedupedCards.map((c) => c.id));
      const distinctTopicIds = new Set(
        dedupedCards.map((c) => c.topicId).filter((id): id is string => Boolean(id))
      );
      const sharedTopicId =
        distinctTopicIds.size === 1 && dedupedCards.every((c) => Boolean(c.topicId))
          ? Array.from(distinctTopicIds)[0]
          : undefined;
      const oldNamesBySubj = new Map<string, Set<string>>();
      sections.forEach((s) => {
        const set = oldNamesBySubj.get(s.subjId) || new Set<string>();
        set.add(s.secName.trim().toLowerCase());
        oldNamesBySubj.set(s.subjId, set);
      });

      onUpdateWorkspace((prev) => {
        let insertedIntoFolder = false;
        const nextGroups = (prev.deckGroups || []).map((g) => {
          const oldSet = oldNamesBySubj.get(g.subjectId);
          if (!oldSet) return g;
          const hadMatch = g.sectionNames.some((n) => oldSet.has(n.trim().toLowerCase()));
          const filtered = g.sectionNames.filter((n) => !oldSet.has(n.trim().toLowerCase()));
          if (hadMatch && !insertedIntoFolder && g.subjectId === targetAnchor.subjId) {
            insertedIntoFolder = true;
            if (!filtered.some((n) => n.trim().toLowerCase() === targetName.toLowerCase())) {
              filtered.push(targetName);
            }
          }
          return { ...g, sectionNames: filtered };
        });

        return {
          ...prev,
          flashcards: prev.flashcards
            .filter((fc) => !cardIdsToMerge.has(fc.id) || keepIds.has(fc.id))
            .map((fc) =>
              keepIds.has(fc.id)
                ? {
                    ...fc,
                    subjectId: targetAnchor.subjId,
                    topicId: sharedTopicId,
                    sectionName: targetName,
                  }
                : fc
            ),
          deckGroups: nextGroups,
          updatedAt: new Date().toISOString(),
        };
      });

      const mergedSecId = `${targetAnchor.subjId}__${sharedTopicId || 'deck'}__${targetName}`;
      setSelectedCurrentSecIds([mergedSecId]);
      setShowFlashcardMergeBar(false);
      setMergeFlashcardTargetName('');
      setEditingSecId(null);
      setInfoMsg(
        `Merged ${sections.length} flashcard decks (${keepIds.size} card${
          keepIds.size === 1 ? '' : 's'
        }${
          skippedCount > 0 ? `, ${skippedCount} duplicate${skippedCount === 1 ? '' : 's'} removed` : ''
        }) into "${targetName}".`
      );
    },
    [onUpdateWorkspace, allSectionLookup]
  );

  const handleBulkDeleteFlashcardSections = useCallback(
    (secIds: string[]) => {
      if (!onUpdateWorkspace || secIds.length === 0) return;
      const sections = secIds
        .map((id) => allSectionLookup.get(id))
        .filter((s): s is SnapshotSectionGroup => Boolean(s));
      if (!sections.length) return;
      const cardIdsToDelete = new Set(sections.flatMap((s) => s.cards.map((c) => c.id)));
      onUpdateWorkspace((prev) => {
        const remainingCards = prev.flashcards.filter((fc) => !cardIdsToDelete.has(fc.id));
        const remainingSecKeys = new Set(
          remainingCards.map((c) => `${c.subjectId}::${(c.sectionName || 'Core Deck').trim()}`)
        );
        return {
          ...prev,
          flashcards: remainingCards,
          deckGroups: (prev.deckGroups || []).map((g) => ({
            ...g,
            sectionNames: g.sectionNames.filter((n) => remainingSecKeys.has(`${g.subjectId}::${n}`)),
          })),
        };
      });
      setSelectedCurrentSecIds([]);
      setConfirmBulkDeleteFlashcards(false);
      if (editingSecId && secIds.includes(editingSecId)) setEditingSecId(null);
      setInfoMsg(`Deleted ${sections.length} flashcard deck${sections.length === 1 ? '' : 's'}.`);
    },
    [onUpdateWorkspace, allSectionLookup, editingSecId]
  );

  const selectedDeck = useMemo(
    () => decks.find((d) => d.id === selectedDeckId) || null,
    [decks, selectedDeckId]
  );

  const mcqSubjectSuggestions = useMemo(() => {
    const names = new Set<string>(['General']);
    (workspace?.mcqSubjects || []).forEach((s) => {
      if (s?.trim()) names.add(s.trim());
    });
    workspace?.subjects.forEach((s) => {
      if (s.name?.trim()) names.add(s.name.trim());
    });
    decks.forEach((d) => {
      const sub = (d.subject || '').trim();
      if (sub) names.add(sub);
    });
    (workspace?.mcqFolders || []).forEach((f) => {
      if (f.subject?.trim()) names.add(f.subject.trim());
    });
    return Array.from(names).sort((a, b) => {
      if (a === 'General') return 1;
      if (b === 'General') return -1;
      return a.localeCompare(b);
    });
  }, [workspace?.subjects, workspace?.mcqSubjects, workspace?.mcqFolders, decks]);

  const mcqSubjectGroups = useMemo(() => {
    const map = new Map<string, QuizDeckSummary[]>();
    (workspace?.mcqSubjects || []).forEach((s) => {
      if (s?.trim()) map.set(s.trim(), []);
    });
    (workspace?.mcqFolders || []).forEach((f) => {
      if (f.subject?.trim() && !map.has(f.subject.trim())) {
        map.set(f.subject.trim(), []);
      }
    });
    decks.forEach((d) => {
      const sub = (d.subject || 'General').trim() || 'General';
      const arr = map.get(sub) || [];
      arr.push(d);
      map.set(sub, arr);
    });
    return Array.from(map.entries())
      .map(([subject, groupDecks]) => ({
        subject,
        decks: groupDecks,
        totalCards: groupDecks.reduce((sum, d) => sum + d.cardCount, 0),
        isEmpty: groupDecks.length === 0,
      }))
      .sort((a, b) => {
        if (a.subject === 'General' && b.subject !== 'General') return 1;
        if (b.subject === 'General' && a.subject !== 'General') return -1;
        return a.subject.localeCompare(b.subject);
      });
  }, [decks, workspace?.mcqSubjects, workspace?.mcqFolders]);

  const effectiveMcqSubject = useMemo(() => {
    if (
      activeMcqSubjectFilter &&
      mcqSubjectGroups.some((g) => g.subject === activeMcqSubjectFilter)
    ) {
      return activeMcqSubjectFilter;
    }
    const withDecks = mcqSubjectGroups.find((g) => g.decks.length > 0);
    return withDecks?.subject || mcqSubjectGroups[0]?.subject || 'General';
  }, [activeMcqSubjectFilter, mcqSubjectGroups]);

  const activeMcqGroup = useMemo(
    () =>
      mcqSubjectGroups.find((g) => g.subject === effectiveMcqSubject) ||
      mcqSubjectGroups[0] || {
        subject: effectiveMcqSubject,
        decks: [],
        totalCards: 0,
        isEmpty: true,
      },
    [mcqSubjectGroups, effectiveMcqSubject]
  );

  const ensureMcqSubjectRegistered = useCallback(
    (rawName: string) => {
      const clean = rawName.trim();
      if (!clean || clean === 'General' || !onUpdateWorkspace) return;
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

  const selectedSectionCardCount = useMemo(() => {
    if (!selectedDeck) return 0;
    if (selectedSections.length === 0) return selectedDeck.cardCount;
    const set = new Set(selectedSections);
    return selectedDeck.sections
      .filter((s) => set.has(s.name))
      .reduce((sum, s) => sum + s.count, 0);
  }, [selectedDeck, selectedSections]);

  const selectedMcqCombinedCardCount = useMemo(() => {
    if (selectedMcqDeckIds.length === 0) return selectedSectionCardCount;
    const idSet = new Set(selectedMcqDeckIds);
    return decks.filter((d) => idSet.has(d.id)).reduce((sum, d) => sum + d.cardCount, 0);
  }, [selectedMcqDeckIds, decks, selectedSectionCardCount]);

  // Sync active subject from PracticeView when not in an active room
  useEffect(() => {
    if (!embedded || room) return;
    const key = `${activeSubjectId || ''}::${activeSubjectName || ''}`;
    const changed = prevSyncedSubjRef.current !== '' && prevSyncedSubjRef.current !== key;
    prevSyncedSubjRef.current = key;
    if (activeSubjectId) {
      setActiveFlashcardSubjectId(activeSubjectId);
    }
    if (activeSubjectName) {
      setActiveMcqSubjectFilter(activeSubjectName);
    }
    if (changed) {
      if (skipEmbeddedClearRef.current) {
        skipEmbeddedClearRef.current = false;
      } else {
        setSelectedMcqDeckIds([]);
        setSelectedCurrentSecIds([]);
      }
    }
  }, [embedded, room, activeSubjectId, activeSubjectName]);

  useEffect(() => {
    if (resetSubTabNonce > 0 && !room && !launchRequest) {
      setSubTab('flashcards');
    }
  }, [resetSubTabNonce, room, launchRequest]);

  // Listen for launch requests from Decks Hub / Flashcards / QuizView
  useEffect(() => {
    if (!launchRequest) return;
    if (embedded) {
      skipEmbeddedClearRef.current = true;
    }
    setSubTab(
      embedded
        ? 'flashcards'
        : launchRequest.sourceMode === 'flashcards'
        ? 'flashcards'
        : 'multiple-choice'
    );
    if (!embedded) {
      setMcqSource(launchRequest.sourceMode === 'flashcards' ? 'flashcards' : 'custom');
    }
    if (launchRequest.gameMode) {
      setGameMode(launchRequest.gameMode);
    }
    const targetSubjName = launchRequest.subject?.trim();
    if (targetSubjName) {
      setActiveMcqSubjectFilter(targetSubjName);
    }
    if (launchRequest.subjectId) {
      setActiveFlashcardSubjectId(launchRequest.subjectId);
    } else if (targetSubjName) {
      const byName = snapshotSubjectGroups.find(
        (g) => g.subjName.trim().toLowerCase() === targetSubjName.toLowerCase()
      );
      if (byName) setActiveFlashcardSubjectId(byName.subjId);
    }

    if (launchRequest.deckIds.length === 1) {
      const singleId = launchRequest.deckIds[0];
      setSelectedDeckId(singleId);
      setSelectedMcqDeckIds(embedded ? [singleId] : []);
      const found = decks.find((d) => d.id === singleId);
      if (found) {
        setSelectedSections(found.sections.map((s) => s.name));
      }
    } else if (launchRequest.deckIds.length > 1) {
      setSelectedMcqDeckIds(launchRequest.deckIds);
      setSelectedDeckId(launchRequest.deckIds[0]);
    } else if (embedded) {
      setSelectedMcqDeckIds([]);
    }

    if (launchRequest.flashcardSectionNames && launchRequest.flashcardSectionNames.length > 0) {
      const wanted = new Set(
        launchRequest.flashcardSectionNames.map((n) => n.trim().toLowerCase()).filter(Boolean)
      );
      const mcqTitles = new Set(
        launchRequest.deckIds
          .map((id) => decks.find((d) => d.id === id)?.title.trim().toLowerCase())
          .filter((t): t is string => Boolean(t))
      );
      const targetGroup =
        (launchRequest.subjectId
          ? snapshotSubjectGroups.find((g) => g.subjId === launchRequest.subjectId)
          : undefined) ||
        (targetSubjName
          ? snapshotSubjectGroups.find(
              (g) => g.subjName.trim().toLowerCase() === targetSubjName.toLowerCase()
            )
          : undefined);
      const candidateSections = targetGroup
        ? targetGroup.sections
        : snapshotSubjectGroups.flatMap((g) => g.sections);
      const matchedSecIds = candidateSections
        .filter((s) => {
          const secLower = s.secName.trim().toLowerCase();
          if (embedded && mcqTitles.has(secLower)) return false;
          return wanted.has(secLower);
        })
        .map((s) => s.secId);
      setSelectedCurrentSecIds(matchedSecIds);
    } else if (embedded && launchRequest.deckIds.length > 0) {
      setSelectedCurrentSecIds([]);
    }

    onConsumeLaunchRequest?.();
  }, [launchRequest, decks, snapshotSubjectGroups, embedded, onConsumeLaunchRequest]);

  const embeddedSubjectList = useMemo(() => {
    const map = new Map<string, { id: string; name: string }>();
    (workspace?.subjects || []).forEach((s) => {
      const clean = s.name.trim();
      if (clean) map.set(clean.toLowerCase(), { id: s.id, name: clean });
    });
    snapshotSubjectGroups.forEach((g) => {
      const clean = g.subjName.trim();
      if (clean && !map.has(clean.toLowerCase())) {
        map.set(clean.toLowerCase(), { id: g.subjId, name: clean });
      }
    });
    mcqSubjectGroups.forEach((g) => {
      const clean = g.subject.trim();
      if (clean && !map.has(clean.toLowerCase())) {
        map.set(clean.toLowerCase(), { id: `mcq_${clean}`, name: clean });
      }
    });
    return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name));
  }, [workspace?.subjects, snapshotSubjectGroups, mcqSubjectGroups]);

  const embeddedActiveSubjectName = useMemo(() => {
    if (activeMcqSubjectFilter) return activeMcqSubjectFilter;
    if (activeSubjectName) return activeSubjectName;
    const fcGroup = snapshotSubjectGroups.find((g) => g.subjId === effectiveFlashcardSubjectId);
    if (fcGroup) return fcGroup.subjName;
    return embeddedSubjectList[0]?.name || 'General';
  }, [
    activeMcqSubjectFilter,
    activeSubjectName,
    snapshotSubjectGroups,
    effectiveFlashcardSubjectId,
    embeddedSubjectList,
  ]);

  const embeddedUnifiedDecks = useMemo(() => {
    const cleanSubjLower = embeddedActiveSubjectName.trim().toLowerCase();
    const subjMcqs = decks.filter(
      (d) => ((d.subject || 'General').trim() || 'General').toLowerCase() === cleanSubjLower
    );
    const fcGroup =
      snapshotSubjectGroups.find(
        (g) =>
          g.subjName.trim().toLowerCase() === cleanSubjLower ||
          (activeFlashcardSubjectId && g.subjId === activeFlashcardSubjectId)
      ) || null;
    const fcSections = fcGroup?.sections || [];

    const byTitle = new Map<
      string,
      {
        key: string;
        title: string;
        mcqDeck: QuizDeckSummary | null;
        fcSec: SnapshotSectionGroup | null;
      }
    >();

    for (const d of subjMcqs) {
      const norm = d.title.trim().toLowerCase();
      byTitle.set(norm, {
        key: `mcq_${d.id}`,
        title: d.title,
        mcqDeck: d,
        fcSec: null,
      });
    }
    for (const sec of fcSections) {
      const norm = sec.secName.trim().toLowerCase();
      const existing = byTitle.get(norm);
      if (existing) {
        existing.fcSec = sec;
      } else {
        byTitle.set(norm, {
          key: `fc_${sec.secId}`,
          title: sec.secName,
          mcqDeck: null,
          fcSec: sec,
        });
      }
    }

    return Array.from(byTitle.values())
      .map((item) => {
        const matchingFcCount = item.fcSec
          ? item.fcSec.cards.filter(cardMatchesFilter).length
          : 0;
        const totalFcCount = item.fcSec ? item.fcSec.cards.length : 0;
        const selected = item.mcqDeck
          ? selectedMcqDeckIds.includes(item.mcqDeck.id) ||
            Boolean(item.fcSec && selectedCurrentSecIds.includes(item.fcSec.secId))
          : Boolean(item.fcSec && selectedCurrentSecIds.includes(item.fcSec.secId));
        return {
          ...item,
          matchingFcCount,
          totalFcCount,
          selected,
        };
      })
      .sort((a, b) => a.title.localeCompare(b.title));
  }, [
    embeddedActiveSubjectName,
    decks,
    snapshotSubjectGroups,
    activeFlashcardSubjectId,
    cardMatchesFilter,
    selectedMcqDeckIds,
    selectedCurrentSecIds,
  ]);

  const embeddedFolderBundles = useMemo(() => {
    const cleanLower = embeddedActiveSubjectName.trim().toLowerCase();
    const mcqFolders = (workspace?.mcqFolders || []).filter(
      (f) => ((f.subject || 'General').trim() || 'General').toLowerCase() === cleanLower
    );

    const { bundles, unfoldered } = partitionDecksByMcqFolders(
      mcqFolders,
      embeddedUnifiedDecks,
      (d) => ({ key: d.key, title: d.title, mcqId: d.mcqDeck?.id })
    );

    return {
      folders: bundles.map(({ folder, decks }) => ({
        id: folder.id,
        name: folder.name,
        source: 'mcq' as const,
        decks,
      })),
      unfoldered,
    };
  }, [embeddedActiveSubjectName, workspace?.mcqFolders, embeddedUnifiedDecks]);

  const embeddedAllFolderKeys = useMemo(() => {
    const keys = embeddedFolderBundles.folders.map((f) => `emb:${f.id}`);
    if (embeddedFolderBundles.folders.length > 0 && embeddedFolderBundles.unfoldered.length > 0) {
      keys.push('emb_other');
    }
    return keys;
  }, [embeddedFolderBundles]);

  const handleCreateLiveFolder = useCallback(
    (nameRaw: string, subjectNameOverride?: string) => {
      const clean = normalizeFolderPath(nameRaw);
      if (!clean || !onUpdateWorkspace) return;
      const subjName = (subjectNameOverride || embeddedActiveSubjectName || 'General').trim() || 'General';
      const subjLower = subjName.toLowerCase();
      const createdId = makeId('mfol');
      onUpdateWorkspace((prev) => {
        const existingMcq = (prev.mcqFolders || []).some(
          (f) =>
            ((f.subject || 'General').trim() || 'General').toLowerCase() === subjLower &&
            normalizeFolderPath(f.name).toLowerCase() === clean.toLowerCase()
        );
        if (existingMcq) return prev;
        return {
          ...prev,
          mcqFolders: [
            ...(prev.mcqFolders || []),
            {
              id: createdId,
              name: clean,
              subject: subjName,
              deckIds: [],
              createdAt: new Date().toISOString(),
            },
          ],
          mcqFoldersInitialized: true,
          updatedAt: new Date().toISOString(),
        };
      });
      setExpandedQuizFolders((prev) => {
        const next = new Set(prev);
        next.add(`emb:${createdId}`);
        next.add(`mcq_f:${createdId}`);
        return next;
      });
      setNewLiveFolderName('');
      setShowCreateLiveFolder(false);
      setInfoMsg(`Created folder "${clean}" in ${subjName}.`);
    },
    [onUpdateWorkspace, embeddedActiveSubjectName]
  );

  const handleAssignLiveDeckFolder = useCallback(
    (
      params: { subjectName: string; title: string; mcqDeckId?: string },
      targetFolderId: string
    ) => {
      if (!onUpdateWorkspace) return;
      const subjLower = (params.subjectName || 'General').trim().toLowerCase();
      const cleanTitle = (params.title || '').trim();
      const titleLower = cleanTitle.toLowerCase();
      onUpdateWorkspace((prev) => {
        const targetMcqFolder = (prev.mcqFolders || []).find((f) => f.id === targetFolderId);
        const targetNameLower = targetMcqFolder
          ? normalizeFolderPath(targetMcqFolder.name).toLowerCase()
          : '';

        const nextMcqFolders = (prev.mcqFolders || []).map((f) => {
          if (((f.subject || 'General').trim() || 'General').toLowerCase() !== subjLower) {
            return f;
          }
          const cleanedIds = params.mcqDeckId
            ? (f.deckIds || []).filter((id) => id !== params.mcqDeckId)
            : [...(f.deckIds || [])];
          const cleanedTitles = (f.deckTitles || []).filter(
            (t) => (t || '').trim().toLowerCase() !== titleLower
          );
          const isTarget = Boolean(
            targetFolderId &&
              (f.id === targetFolderId ||
                (targetNameLower && normalizeFolderPath(f.name).toLowerCase() === targetNameLower))
          );
          if (isTarget) {
            const nextIds = params.mcqDeckId ? [...cleanedIds, params.mcqDeckId] : cleanedIds;
            const nextTitles =
              !params.mcqDeckId && cleanTitle ? [...cleanedTitles, cleanTitle] : cleanedTitles;
            return {
              ...f,
              deckIds: nextIds,
              deckTitles: nextTitles.length > 0 ? nextTitles : undefined,
            };
          }
          const idsChanged = cleanedIds.length !== (f.deckIds || []).length;
          const titlesChanged = cleanedTitles.length !== (f.deckTitles || []).length;
          if (!idsChanged && !titlesChanged) return f;
          return {
            ...f,
            deckIds: cleanedIds,
            deckTitles: cleanedTitles.length > 0 ? cleanedTitles : undefined,
          };
        });

        return {
          ...prev,
          mcqFolders: nextMcqFolders,
          mcqFoldersInitialized: true,
          updatedAt: new Date().toISOString(),
        };
      });
    },
    [onUpdateWorkspace]
  );

  const embeddedSelectedQuestionCount = useMemo(() => {
    const mcqTotal = decks
      .filter((d) => selectedMcqDeckIds.includes(d.id))
      .reduce((sum, d) => sum + d.cardCount, 0);
    return mcqTotal + selectedCurrentCards.length;
  }, [decks, selectedMcqDeckIds, selectedCurrentCards.length]);

  const embeddedWeakCount = useMemo(() => {
    const cleanSubjLower = embeddedActiveSubjectName.trim().toLowerCase();
    const fcGroup = snapshotSubjectGroups.find(
      (g) => g.subjName.trim().toLowerCase() === cleanSubjLower
    );
    if (!fcGroup) return 0;
    return fcGroup.sections.reduce(
      (sum, s) => sum + s.cards.filter((c) => c.box <= 2).length,
      0
    );
  }, [embeddedActiveSubjectName, snapshotSubjectGroups]);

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

  const persistQuizDeck = async (
    title: string,
    payload: {
      subject?: string;
      csvText?: string;
      rawText?: string;
      cards?: Array<{
        question: string;
        answer: string;
        section: string;
        options?: string[];
        correctIndex?: number;
      }>;
    },
    modeOverride?: McqBackendMode
  ): Promise<{ deck: QuizDeckSummary; mode: McqBackendMode }> => {
    const res = await persistMcqDeckApi(modeOverride ?? backendMode, title, payload);
    if (res.mode !== backendMode) {
      setBackendMode(res.mode);
    }
    return res;
  };

  const updateQuizDeckMeta = async (
    deckId: string,
    updates: { title?: string; subject?: string },
    modeOverride?: McqBackendMode
  ): Promise<McqBackendMode> => {
    const usedMode = await updateMcqDeckMetaApi(modeOverride ?? backendMode, deckId, updates);
    if (usedMode !== backendMode) {
      setBackendMode(usedMode);
    }
    return usedMode;
  };

  const loadDeckCards = async (
    deckId: string,
    modeOverride?: McqBackendMode
  ): Promise<CloudQuizCard[]> => {
    return await loadMcqDeckCardsApi(modeOverride ?? backendMode, deckId);
  };

  const deleteDeckSilently = async (
    id: string,
    modeOverride?: McqBackendMode
  ): Promise<McqBackendMode> => {
    const usedMode = await deleteMcqDeckApi(modeOverride ?? backendMode, id);
    if (usedMode !== backendMode) {
      setBackendMode(usedMode);
    }
    return usedMode;
  };

  const handleSaveDeck = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);
    if (!csvPreviewCards.length) {
      setErrorMsg(
        'Paste MCQ text blocks (Q: / A) * / B) ...), MCQ CSV, or Question, Answer, Section CSV first.'
      );
      return;
    }

    const title = importTitle.trim();
    const chosenSubject = importSubject.trim() || 'General';
    const plan = groupImportedMcqDecks({
      cards: csvPreviewCards,
      defaultSubject: chosenSubject,
      importTitle: title,
    });
    if (!title && !plan.hasSubDecks && plan.distinctFolders.length === 0) {
      setErrorMsg('Enter a Set Title (or include Section / Folder sub-decks) before saving.');
      return;
    }

    setSavingDeck(true);
    try {
      let savedMode = backendMode;
      const savedDecks: Array<{
        deck: QuizDeckSummary;
        subject: string;
        folder: string;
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
          deck: r.deck,
          subject: r.subject,
          folder: r.folder,
          cards: r.cards,
        });
      }
      if (savedMode !== backendMode) {
        setBackendMode(savedMode);
      }
      notifyMcqDecksUpdated();
      await fetchDecks(savedMode);

      let syncedCount = 0;
      const nowIso = new Date().toISOString();
      if (onUpdateWorkspace) {
        onUpdateWorkspace((prev) => {
          let nextWorkspace = prev;
          let nextDeckGroups = [...(prev.deckGroups || [])];
          let nextMcqFolders = [...(prev.mcqFolders || [])];
          const touchedSubjects = new Set<string>();

          for (const sd of savedDecks) {
            touchedSubjects.add(sd.subject);
            let targetSubjId =
              nextWorkspace.subjects.find(
                (s) => s.name.trim().toLowerCase() === sd.subject.toLowerCase()
              )?.id || '';

            if (autoConvertToFlashcards) {
              const synced = syncMcqToFlashcards(nextWorkspace, {
                subjectName: sd.subject,
                deckTitle: sd.deck.title,
                deckId: sd.deck.id,
                cards: sd.cards.map((c) => ({
                  question: c.question,
                  answer: c.answer,
                  options: c.options,
                  correctIndex: c.correctIndex,
                })),
              });
              syncedCount += synced.addedCount;
              targetSubjId = synced.subjectId;
              nextWorkspace = synced.workspace;
            }

            if (sd.folder) {
              if (targetSubjId) {
                const existingFcGroup = nextDeckGroups.find(
                  (g) =>
                    g.subjectId === targetSubjId &&
                    (g.name || '').trim().toLowerCase() === sd.folder.toLowerCase()
                );
                if (existingFcGroup) {
                  if (
                    !existingFcGroup.sectionNames.some(
                      (n) => n.trim().toLowerCase() === sd.deck.title.toLowerCase()
                    )
                  ) {
                    nextDeckGroups = nextDeckGroups.map((g) =>
                      g.id === existingFcGroup.id
                        ? { ...g, sectionNames: [...g.sectionNames, sd.deck.title] }
                        : g
                    );
                  }
                } else {
                  nextDeckGroups.push({
                    id: makeId('grp'),
                    name: sd.folder,
                    subjectId: targetSubjId,
                    sectionNames: [sd.deck.title],
                    createdAt: nowIso,
                  });
                }
              }

              const existingMcqFol = nextMcqFolders.find(
                (f) =>
                  ((f.subject || 'General').trim() || 'General').toLowerCase() ===
                    sd.subject.toLowerCase() &&
                  (f.name || '').trim().toLowerCase() === sd.folder.toLowerCase()
              );
              if (existingMcqFol) {
                nextMcqFolders = nextMcqFolders.map((f) =>
                  f.id === existingMcqFol.id
                    ? { ...f, deckIds: Array.from(new Set([...(f.deckIds || []), sd.deck.id])) }
                    : f
                );
              } else {
                nextMcqFolders.push({
                  id: makeId('mcq_fol'),
                  name: sd.folder,
                  subject: sd.subject,
                  deckIds: [sd.deck.id],
                  createdAt: nowIso,
                });
              }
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
            ...(addedMcqSubs.length
              ? { mcqSubjects: [...(nextWorkspace.mcqSubjects || []), ...addedMcqSubs] }
              : {}),
            updatedAt: nowIso,
          };
        });
      }

      if (savedDecks.length === 1) {
        setSelectedDeckId(savedDecks[0].deck.id);
        setSelectedSections(savedDecks[0].deck.sections.map((s) => s.name));
        setSelectedMcqDeckIds([]);
      } else {
        setSelectedMcqDeckIds(savedDecks.map((d) => d.deck.id));
        setSelectedDeckId(savedDecks[0]?.deck.id || '');
      }
      setMcqSource('custom');
      setShowMcqCreator(false);
      setImportTitle('');
      setCsvText('');
      const totalQs = savedDecks.reduce((acc, d) => acc + d.deck.cardCount, 0);
      setInfoMsg(
        savedDecks.length === 1
          ? `Saved "${savedDecks[0].deck.title}" in ${savedDecks[0].subject} (${totalQs} questions)${
              syncedCount > 0 ? ` + synced ${syncedCount} Flashcard${syncedCount === 1 ? '' : 's'}` : ''
            }. Ready to play!`
          : `Saved ${savedDecks.length} sub-decks (${totalQs} questions)${
              plan.distinctFolders.length > 0 ? ` in ${plan.distinctFolders.length} folder(s)` : ''
            }${syncedCount > 0 ? ` + synced ${syncedCount} Flashcards` : ''}. Ready to play!`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save set.');
    } finally {
      setSavingDeck(false);
    }
  };

  const handleAddBuilderQuestion = () => {
    const q = builderQ.trim();
    const cleanedOpts = builderOpts.map((o) => o.trim()) as [string, string, string, string];
    if (!q) {
      setErrorMsg('Enter the question prompt first.');
      return;
    }
    if (cleanedOpts.some((o) => !o)) {
      setErrorMsg('Fill in all 4 options (A, B, C, D).');
      return;
    }
    setErrorMsg(null);
    setBuilderCards((prev) => [
      ...prev,
      {
        id: `bq_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        question: q,
        answer: cleanedOpts[builderCorrectIdx] || cleanedOpts[0],
        section: builderSection.trim() || 'General',
        options: cleanedOpts,
      },
    ]);
    setBuilderQ('');
    setBuilderOpts(['', '', '', '']);
    setBuilderCorrectIdx(0);
  };

  const handleSaveBuilderSet = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);
    const title = builderTitle.trim();
    if (!title) {
      setErrorMsg('Enter a Set Name before saving.');
      return;
    }
    let cardsToSave = [...builderCards];
    if (builderQ.trim() && builderOpts.every((o) => o.trim())) {
      const cleanedOpts = builderOpts.map((o) => o.trim()) as [string, string, string, string];
      cardsToSave.push({
        id: `bq_${Date.now().toString(36)}`,
        question: builderQ.trim(),
        answer: cleanedOpts[builderCorrectIdx] || cleanedOpts[0],
        section: builderSection.trim() || 'General',
        options: cleanedOpts,
      });
    }
    if (!cardsToSave.length) {
      setErrorMsg('Add at least 1 multiple-choice question before saving.');
      return;
    }
    const chosenSubject = builderSubject.trim() || 'General';
    setSavingDeck(true);
    try {
      const { deck, mode: savedMode } = await persistQuizDeck(title, {
        subject: chosenSubject,
        cards: cardsToSave.map((c) => ({
          question: c.question,
          answer: c.answer,
          section: c.section,
          options: c.options,
        })),
      });
      await fetchDecks(savedMode);
      let syncedCount = 0;
      if (autoConvertToFlashcards && onUpdateWorkspace) {
        onUpdateWorkspace((prev) => {
          const synced = syncMcqToFlashcards(prev, {
            subjectName: chosenSubject,
            deckTitle: deck.title,
            deckId: deck.id,
            cards: cardsToSave.map((c) => ({ id: c.id, question: c.question, answer: c.answer })),
          });
          syncedCount = synced.addedCount;
          return synced.workspace;
        });
      }
      setSelectedDeckId(deck.id);
      setSelectedSections(deck.sections.map((s) => s.name));
      setSelectedMcqDeckIds([]);
      setMcqSource('custom');
      setShowMcqCreator(false);
      setBuilderTitle('');
      setBuilderQ('');
      setBuilderOpts(['', '', '', '']);
      setBuilderCards([]);
      setInfoMsg(
        `Saved Multiple Choice set "${deck.title}" in ${deck.subject || chosenSubject} (${deck.cardCount} questions)${
          syncedCount > 0 ? ` + synced ${syncedCount} Flashcard${syncedCount === 1 ? '' : 's'}` : ''
        }.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save Multiple Choice set.');
    } finally {
      setSavingDeck(false);
    }
  };

  const handleDeleteDeck = async (id: string) => {
    try {
      const usedMode = await deleteDeckSilently(id);
      setConfirmDeleteDeckId(null);
      if (editingMcqDeckId === id) setEditingMcqDeckId(null);
      setSelectedMcqDeckIds((prev) => prev.filter((x) => x !== id));
      await fetchDecks(usedMode);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not delete set.');
    }
  };

  const handleRenameMcqDeck = async (deck: QuizDeckSummary, newTitleRaw: string) => {
    const newTitle = newTitleRaw.trim();
    if (!newTitle || newTitle === deck.title) {
      setRenamingMcqDeckId(null);
      return;
    }
    setErrorMsg(null);
    try {
      const usedMode = await updateQuizDeckMeta(deck.id, { title: newTitle });
      await fetchDecks(usedMode);
      setRenamingMcqDeckId(null);
      setInfoMsg(`Renamed "${deck.title}" to "${newTitle}".`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to rename set.');
    }
  };

  const handleMoveMcqDecksToSubject = async (deckIds: string[], subjectRaw: string) => {
    const targetSubject = subjectRaw.trim() || 'General';
    if (!deckIds.length) return;
    setMovingMcqBusy(true);
    setErrorMsg(null);
    ensureMcqSubjectRegistered(targetSubject);
    try {
      let latestMode = backendMode;
      for (const id of deckIds) {
        latestMode = await updateQuizDeckMeta(id, { subject: targetSubject }, latestMode);
      }
      const idSet = new Set(deckIds);
      setDecks((prev) =>
        prev.map((d) => (idSet.has(d.id) ? { ...d, subject: targetSubject } : d))
      );
      if (onUpdateWorkspace) {
        onUpdateWorkspace((prev) => ({
          ...prev,
          mcqFolders: (prev.mcqFolders || []).map((f) => {
            if (((f.subject || 'General').trim() || 'General') === targetSubject) return f;
            return {
              ...f,
              deckIds: (f.deckIds || []).filter((id) => !idSet.has(id)),
            };
          }),
        }));
      }
      await fetchDecks(latestMode);
      setActiveMcqSubjectFilter(targetSubject);
      setMovingMcqDeckId(null);
      setMoveMcqSubjectDraft('');
      setBulkMoveMcqSubject('');
      setInfoMsg(
        `Moved ${deckIds.length} Multiple Choice set${deckIds.length === 1 ? '' : 's'} to "${targetSubject}".`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not move sets to subject.');
    } finally {
      setMovingMcqBusy(false);
    }
  };

  const handleRenameMcqSubjectGroup = async (oldSubject: string, newSubjectRaw: string) => {
    const newSubject = newSubjectRaw.trim() || 'General';
    if (newSubject === oldSubject) {
      setRenamingMcqSubject(null);
      return;
    }
    const groupDecks = decks.filter(
      (d) => ((d.subject || 'General').trim() || 'General') === oldSubject
    );
    setMovingMcqBusy(true);
    setErrorMsg(null);
    try {
      let latestMode = backendMode;
      for (const d of groupDecks) {
        latestMode = await updateQuizDeckMeta(d.id, { subject: newSubject }, latestMode);
      }
      if (onUpdateWorkspace) {
        onUpdateWorkspace((prev) => ({
          ...prev,
          mcqSubjects: Array.from(
            new Set((prev.mcqSubjects || []).map((s) => (s === oldSubject ? newSubject : s)))
          ),
          mcqFolders: (prev.mcqFolders || []).map((f) =>
            f.subject === oldSubject ? { ...f, subject: newSubject } : f
          ),
        }));
      }
      await fetchDecks(latestMode);
      if (activeMcqSubjectFilter === oldSubject) {
        setActiveMcqSubjectFilter(newSubject);
      }
      setRenamingMcqSubject(null);
      setInfoMsg(
        groupDecks.length > 0
          ? `Moved ${groupDecks.length} set${groupDecks.length === 1 ? '' : 's'} from "${oldSubject}" to "${newSubject}".`
          : `Renamed subject "${oldSubject}" to "${newSubject}".`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to rename subject.');
    } finally {
      setMovingMcqBusy(false);
    }
  };

  const handleCreateMcqSubject = (subjectRaw: string) => {
    const clean = subjectRaw.trim();
    if (!clean) return;
    if (onUpdateWorkspace) {
      onUpdateWorkspace((prev) => ({
        ...prev,
        mcqSubjects: Array.from(new Set([...(prev.mcqSubjects || []), clean])),
      }));
    }
    setImportSubject(clean);
    setBuilderSubject(clean);
    setActiveMcqSubjectFilter(clean);
    setShowCreateMcqSubject(false);
    setNewMcqSubjectName('');
    setInfoMsg(`Created subject "${clean}".`);
  };

  const handleDeleteEmptyMcqSubject = (subjectName: string) => {
    if (onUpdateWorkspace) {
      onUpdateWorkspace((prev) => ({
        ...prev,
        mcqSubjects: (prev.mcqSubjects || []).filter((s) => s !== subjectName),
      }));
    }
    if (activeMcqSubjectFilter === subjectName) {
      setActiveMcqSubjectFilter('');
    }
    setInfoMsg(`Removed empty subject "${subjectName}".`);
  };

  const handleOpenEditMcqDeck = async (deck: QuizDeckSummary) => {
    setErrorMsg(null);
    setLoadingEditMcq(true);
    setEditingMcqDeckId(deck.id);
    setEditingMcqTitle(deck.title);
    setEditingMcqSubject((deck.subject || 'General').trim() || 'General');
    try {
      const cards = await loadDeckCards(deck.id);
      if ((deck.cardCount || 0) > 0 && cards.length === 0) {
        setErrorMsg('Could not load this quiz’s questions right now. Please try again.');
        setEditingMcqDeckId(null);
        return;
      }
      setEditingMcqCards(
        cards.map((c) => {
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
            id: c.id || makeId('mc'),
            question: c.question,
            answer: opts[resolvedIdx] || c.answer,
            section: c.section || 'General',
            options: opts,
            correctIndex: resolvedIdx,
          };
        })
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not load questions for editing.');
      setEditingMcqDeckId(null);
    } finally {
      setLoadingEditMcq(false);
    }
  };

  const handleSaveEditedMcqDeck = async () => {
    if (!editingMcqDeckId || savingMcqEdit || loadingEditMcq) return;
    const title = editingMcqTitle.trim();
    if (!title) {
      setErrorMsg('Enter a set name before saving.');
      return;
    }
    const validation = validateMcqEditorCards(editingMcqCards, 'General');
    if (!validation.ok) {
      setErrorMsg(validation.message);
      return;
    }
    const validCards = validation.cards;

    const targetSubject = editingMcqSubject.trim() || 'General';
    const deckId = editingMcqDeckId;
    const previousDeck = decks.find((d) => d.id === deckId) || null;
    const oldSubject = (previousDeck?.subject || 'General').trim() || 'General';
    const oldTitle = previousDeck?.title || '';
    const subjectChanged = targetSubject.toLowerCase() !== oldSubject.toLowerCase();

    setSavingMcqEdit(true);
    setErrorMsg(null);
    try {
      const { deck: updated, mode: savedMode, pendingSync } = await updateMcqDeckFullApi(
        backendMode,
        deckId,
        {
          title,
          subject: targetSubject,
          cards: validCards,
        }
      );
      if (savedMode !== backendMode) setBackendMode(savedMode);
      applyFetchedDecks(readCachedCloudDecks());
      await fetchDecks(savedMode);
      let syncedCount = 0;
      if (onUpdateWorkspace) {
        onUpdateWorkspace((prev) => {
          let next = prev;
          if (subjectChanged) {
            const oldSubjLower = oldSubject.toLowerCase();
            const oldTitleLower = oldTitle.trim().toLowerCase();
            const nextMcqFolders = (prev.mcqFolders || []).map((f) => {
              const fSubjLower = ((f.subject || 'General').trim() || 'General').toLowerCase();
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
              targetSubject.toLowerCase() === 'general' ||
              prev.subjects.some((s) => s.name.trim().toLowerCase() === targetSubject.toLowerCase()) ||
              (prev.mcqSubjects || []).some(
                (s) => s.trim().toLowerCase() === targetSubject.toLowerCase()
              );
            next = {
              ...prev,
              mcqFolders: nextMcqFolders,
              ...(hasTargetSubject
                ? {}
                : { mcqSubjects: [...(prev.mcqSubjects || []), targetSubject] }),
              updatedAt: new Date().toISOString(),
            };
          }
          const synced = syncMcqToFlashcards(next, {
            subjectName: targetSubject,
            deckTitle: updated?.title || title,
            deckId: updated?.id || deckId,
            cards: validCards.map((c) => ({
              id: c.id,
              question: c.question,
              answer: c.answer,
              options: c.options,
              correctIndex: c.correctIndex,
            })),
          });
          syncedCount = synced.addedCount;
          return synced.workspace;
        });
      }
      if (updated) {
        setSelectedDeckId(updated.id);
        setSelectedSections(updated.sections.map((s) => s.name));
      }
      setEditingMcqDeckId(null);
      setInfoMsg(
        `Saved updates to "${updated?.title || title}" in ${updated?.subject || targetSubject} (${updated?.cardCount ?? validCards.length} questions)${
          syncedCount > 0 ? ` + synced ${syncedCount} Flashcard${syncedCount === 1 ? '' : 's'}` : ''
        }.${pendingSync ? ' Saved locally — will sync when online.' : ''}`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not save changes.');
    } finally {
      setSavingMcqEdit(false);
    }
  };

  const handleMergeMcqDecks = async () => {
    if (mergingMcq || selectedMcqDeckIds.length < 2) return;
    const idsToMerge = [...selectedMcqDeckIds];
    const chosenDecks = decks.filter((d) => idsToMerge.includes(d.id));
    if (chosenDecks.length < 2) return;
    const targetTitle =
      mergeMcqTitle.trim() ||
      (chosenDecks.length === 2
        ? `${chosenDecks[0].title} + ${chosenDecks[1].title}`
        : `${chosenDecks[0].title} + ${chosenDecks.length - 1} more`);
    const targetSubject =
      mergeMcqSubject.trim() ||
      chosenDecks[0]?.subject?.trim() ||
      'General';

    setMergingMcq(true);
    setErrorMsg(null);
    try {
      const loadedGroups = await Promise.all(
        idsToMerge.map(async (id) => ({
          id,
          meta: chosenDecks.find((d) => d.id === id),
          cards: await loadDeckCards(id),
        }))
      );
      const missingSource = loadedGroups.find(
        (g) => g.meta && g.meta.cardCount > 0 && g.cards.length === 0
      );
      if (missingSource) {
        setErrorMsg(
          `Could not load questions from "${missingSource.meta?.title}". Nothing was deleted.`
        );
        return;
      }

      const combined: Array<{
        question: string;
        answer: string;
        section: string;
        options?: string[];
        correctIndex?: number;
      }> = [];
      for (const group of loadedGroups) {
        group.cards.forEach((c) => {
          combined.push({
            question: c.question,
            answer: c.answer,
            section: c.section || 'General',
            ...(c.options?.length
              ? {
                  options: c.options,
                  ...(typeof c.correctIndex === 'number' ? { correctIndex: c.correctIndex } : {}),
                }
              : {}),
          });
        });
      }
      if (!combined.length) {
        setErrorMsg('Selected sets have no questions to merge.');
        return;
      }

      const { kept: uniqueCards, skippedCount } = dedupeExactCards(combined);
      const { deck: created, mode: savedMode } = await persistMcqDeckApi(
        backendModeRef.current,
        targetTitle,
        {
          subject: targetSubject,
          cards: uniqueCards,
        },
        { suppressEvent: true }
      );

      let latestMode = savedMode;
      const deleteIds = idsToMerge.filter((id) => id !== created.id);
      if (deleteIds.length > 0) {
        const delModes = await Promise.all(
          deleteIds.map((id) => deleteMcqDeckApi(latestMode, id, { suppressEvent: true }))
        );
        latestMode = delModes[delModes.length - 1];
      }
      if (latestMode !== backendModeRef.current) setBackendMode(latestMode);
      notifyMcqDecksUpdated();
      await fetchDecks(latestMode, { force: true });

      setSelectedDeckId(created.id);
      setSelectedSections(created.sections.map((s) => s.name));
      setSelectedMcqDeckIds([]);
      setShowMcqMergeBar(false);
      setMergeMcqTitle('');
      setInfoMsg(
        `Merged into "${created.title}" (${created.cardCount} question${
          created.cardCount === 1 ? '' : 's'
        }${
          skippedCount > 0 ? `, ${skippedCount} duplicate${skippedCount === 1 ? '' : 's'} removed` : ''
        }).`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to merge MCQ sets.');
    } finally {
      setMergingMcq(false);
    }
  };

  const handleBulkDeleteMcqDecks = async () => {
    if (!selectedMcqDeckIds.length) return;
    setErrorMsg(null);
    try {
      let latestMode = backendMode;
      for (const id of selectedMcqDeckIds) {
        latestMode = await deleteDeckSilently(id, latestMode);
      }
      const count = selectedMcqDeckIds.length;
      setSelectedMcqDeckIds([]);
      setConfirmBulkDeleteMcq(false);
      if (editingMcqDeckId && selectedMcqDeckIds.includes(editingMcqDeckId)) {
        setEditingMcqDeckId(null);
      }
      await fetchDecks(latestMode);
      setInfoMsg(`Deleted ${count} Multiple Choice set${count === 1 ? '' : 's'}.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not delete selected sets.');
    }
  };

  const handleCreateRoom = async (e: FormEvent) => {
    e.preventDefault();
    if (creatingRoom) return;
    setErrorMsg(null);
    if (!hostNickname.trim()) {
      setErrorMsg('Enter your nickname so you can play alongside friends.');
      return;
    }

    setCreatingRoom(true);
    // Yield one frame so the button spinner paints immediately before loading/shuffling cards
    await new Promise<void>((r) => requestAnimationFrame(() => r()));
    try {
      const useFlashcardsSource = !embedded && (subTab === 'flashcards' || mcqSource === 'flashcards');
      const effectiveFormat: QuizQuestionFormat =
        questionFormat === 'typed' ? 'adaptive' : questionFormat;

      let deckIdToUse = selectedDeck?.id || '';
      let deckTitleToUse = selectedDeck?.title || '';
      let sectionsToUse = selectedSections;
      let inlineCards: Array<{
        question: string;
        answer: string;
        section: string;
        options?: string[];
        cardId?: string;
      }> | null = null;

      if (embedded) {
        if (selectedMcqDeckIds.length === 0 && selectedCurrentCards.length === 0) {
          setErrorMsg('Select at least one deck to start a match.');
          return;
        }
        if (selectedMcqDeckIds.length === 1 && selectedCurrentCards.length === 0) {
          const targetDeck = decks.find((d) => d.id === selectedMcqDeckIds[0]);
          if (!targetDeck) {
            setErrorMsg('Selected MCQ deck could not be found.');
            return;
          }
          deckIdToUse = targetDeck.id;
          deckTitleToUse = currentQuizTitle.trim() || targetDeck.title;
          sectionsToUse = targetDeck.sections.map((s) => s.name);
        } else {
          const combined: Array<{
            question: string;
            answer: string;
            section: string;
            options?: string[];
            cardId?: string;
          }> = [];
          const seenQuestions = new Set<string>();
          const chosenMcqs = decks.filter((d) => selectedMcqDeckIds.includes(d.id));
          try {
            const loadedGroups = await Promise.all(
              chosenMcqs.map(async (d) => ({ deck: d, cards: await loadDeckCards(d.id) }))
            );
            for (const { deck: d, cards: dCards } of loadedGroups) {
              dCards.forEach((c) => {
                const qKey = c.question.trim().toLowerCase();
                if (!qKey || seenQuestions.has(qKey)) return;
                seenQuestions.add(qKey);
                combined.push({
                  question: c.question,
                  answer: c.answer,
                  section: c.section || d.title,
                  ...(c.options?.length ? { options: c.options } : {}),
                });
              });
            }
          } catch (err) {
            setErrorMsg(err instanceof Error ? err.message : 'Could not load selected MCQ sets.');
            return;
          }
          const fcBuilt =
            selectedCurrentCards.length > 0
              ? buildQuizCardsFromFlashcards(selectedCurrentCards)
              : [];
          fcBuilt.forEach((c) => {
            const qKey = c.question.trim().toLowerCase();
            if (!qKey || seenQuestions.has(qKey)) return;
            seenQuestions.add(qKey);
            combined.push(c);
          });
          if (!combined.length) {
            setErrorMsg('No matching questions found in the selected decks.');
            return;
          }
          inlineCards = shuffleCards(combined);
          const titles = [
            ...chosenMcqs.map((d) => d.title),
            ...Array.from(new Set(fcBuilt.map((c) => c.section))),
          ];
          deckTitleToUse =
            currentQuizTitle.trim() ||
            (titles.length > 0
              ? titles.slice(0, 2).join(' + ') + (titles.length > 2 ? ` +${titles.length - 2}` : '')
              : `${embeddedActiveSubjectName} Live Match`);
          deckIdToUse = `live_${Date.now().toString(36)}`;
          sectionsToUse = Array.from(new Set(inlineCards.map((c) => c.section)));
        }
      } else if (useFlashcardsSource) {
        if (!selectedCurrentCards.length) {
          setErrorMsg('Select at least one flashcard deck with matching cards to play.');
          return;
        }
        inlineCards = buildQuizCardsFromFlashcards(selectedCurrentCards);
        deckTitleToUse = derivedCurrentQuizTitle;
        deckIdToUse = `live_${Date.now().toString(36)}`;
        sectionsToUse = Array.from(new Set(inlineCards.map((c) => c.section)));
      } else if (selectedMcqDeckIds.length >= 2) {
        try {
          const chosenDecks = decks.filter((d) => selectedMcqDeckIds.includes(d.id));
          const allCards: Array<{
            question: string;
            answer: string;
            section: string;
            options?: string[];
          }> = [];
          const loadedGroups = await Promise.all(
            chosenDecks.map(async (d) => ({ deck: d, cards: await loadDeckCards(d.id) }))
          );
          for (const { deck: d, cards: dCards } of loadedGroups) {
            dCards.forEach((c) => {
              allCards.push({
                question: c.question,
                answer: c.answer,
                section: c.section || d.title,
                ...(c.options?.length ? { options: c.options } : {}),
              });
            });
          }
          if (!allCards.length) {
            setErrorMsg('No questions found in the selected Multiple Choice sets.');
            return;
          }
          inlineCards = shuffleCards(allCards);
          deckTitleToUse =
            chosenDecks.map((d) => d.title).slice(0, 2).join(' + ') +
            (chosenDecks.length > 2 ? ` +${chosenDecks.length - 2}` : '');
          deckIdToUse = `mcq_${Date.now().toString(36)}`;
          sectionsToUse = Array.from(new Set(inlineCards.map((c) => c.section)));
        } catch (err) {
          setErrorMsg(err instanceof Error ? err.message : 'Could not load selected MCQ sets.');
          return;
        }
      } else {
        const targetDeck =
          selectedMcqDeckIds.length === 1
            ? decks.find((d) => d.id === selectedMcqDeckIds[0]) || selectedDeck
            : selectedDeck;
        if (!targetDeck) {
          setErrorMsg('Create or pick a Multiple Choice set first, or switch to StudyWeb Flashcards.');
          return;
        }
        deckIdToUse = targetDeck.id;
        deckTitleToUse = targetDeck.title;
        sectionsToUse =
          selectedMcqDeckIds.length === 1
            ? targetDeck.sections.map((s) => s.name)
            : selectedSections.length > 0
              ? selectedSections
              : targetDeck.sections.map((s) => s.name);
        if (!sectionsToUse.length && targetDeck.cardCount === 0) {
          setErrorMsg('The selected Multiple Choice set has no questions.');
          return;
        }
      }

      // Resolve single-deck cards once (0ms from local cache if available) so both WS and Cloud never fail on missing SQLite rows
      let resolvedCards: Array<{
        question: string;
        answer: string;
        section: string;
        options?: string[];
        cardId?: string;
      }> = inlineCards ? [...inlineCards] : [];

      if (!resolvedCards.length && deckIdToUse) {
        const loaded = await loadDeckCards(deckIdToUse);
        const secSet = new Set(sectionsToUse);
        resolvedCards = loaded
          .filter((c) => secSet.size === 0 || secSet.has(c.section))
          .map((c) => ({
            question: c.question,
            answer: c.answer,
            section: c.section,
            ...(c.options?.length ? { options: c.options } : {}),
          }));
      }

      const useSmartOrder = effectiveFormat === 'adaptive';
      if (resolvedCards.length > 0) {
        resolvedCards = useSmartOrder
          ? rankCardsByAdaptivePriority(resolvedCards, {
              subjectName: activeSubjectName || selectedDeck?.subject,
              flashcards: workspace?.flashcards,
            })
          : shuffleCards(resolvedCards);
      }

      if (backendMode === 'server' && isServerReachable()) {
        try {
          const ws = await connectWebSocket();
          const byok = getByokConfig();
          const wsPayload =
            resolvedCards.length > 0
              ? {
                  type: 'quiz:create',
                  inlineDeckTitle: deckTitleToUse,
                  inlineCards: resolvedCards,
                  timerSeconds,
                  gameMode,
                  questionFormat: effectiveFormat,
                  preserveOrder: useSmartOrder,
                  brawlDifficulty,
                  brawlMode,
                  nickname: hostNickname.trim(),
                  ...(byok ? { byok } : {}),
                }
              : {
                  type: 'quiz:create',
                  deckId: deckIdToUse,
                  selectedSections: sectionsToUse,
                  timerSeconds,
                  gameMode,
                  questionFormat: effectiveFormat,
                  preserveOrder: useSmartOrder,
                  brawlDifficulty,
                  brawlMode,
                  nickname: hostNickname.trim(),
                  ...(byok ? { byok } : {}),
                };
          await sendWsAndWaitForJoin(ws, wsPayload, 2000);
          return;
        } catch {
          setBackendMode('cloud');
        }
      }

      if (!resolvedCards.length) {
        setErrorMsg('No questions found in the selected set/sections.');
        return;
      }

      const created = await createCloudRoom({
        deckId: deckIdToUse,
        deckTitle: deckTitleToUse,
        selectedSections: sectionsToUse,
        timerSeconds,
        gameMode,
        questionFormat: effectiveFormat,
        preserveOrder: useSmartOrder,
        brawlDifficulty,
        brawlMode,
        nickname: hostNickname.trim(),
        cards: resolvedCards,
      });
      attachCloudSubscription(created.code, created.playerId, created.questions, created.initialRoom);
    } catch (err) {
      let msg = err instanceof Error ? err.message : 'Unable to create Live Quiz room.';
      if (msg.startsWith('{')) {
        try {
          const parsed = JSON.parse(msg) as { error?: string };
          if (typeof parsed.error === 'string' && parsed.error.trim()) {
            msg = parsed.error.trim();
          }
        } catch {
          // keep original message
        }
      }
      setErrorMsg(msg);
    } finally {
      setCreatingRoom(false);
    }
  };

  const handleJoinRoom = async (e: FormEvent) => {
    e.preventDefault();
    if (joiningRoom) return;
    setErrorMsg(null);
    const cleanCode = joinCode.trim().toUpperCase();
    if (cleanCode.length < 4) {
      setErrorMsg('Enter the 4-letter room code.');
      return;
    }
    if (!joinNickname.trim()) {
      setErrorMsg('Enter your nickname to join.');
      return;
    }

    setJoiningRoom(true);
    try {
      let wsJoinError: string | null = null;
      if (backendMode === 'server' && isServerReachable()) {
        try {
          const ws = await connectWebSocket();
          await sendWsAndWaitForJoin(
            ws,
            {
              type: 'quiz:join',
              code: cleanCode,
              nickname: joinNickname.trim(),
            },
            2000
          );
          return;
        } catch (wsErr) {
          wsJoinError = wsErr instanceof Error ? wsErr.message : null;
        }
      }

      try {
        const joined = await joinCloudRoom({
          code: cleanCode,
          nickname: joinNickname.trim(),
        });
        setBackendMode('cloud');
        cloudQuestionsRef.current = [];
        attachCloudSubscription(joined.code, joined.playerId);
      } catch (cloudErr) {
        if (wsJoinError && /already taken/i.test(wsJoinError)) {
          setErrorMsg(wsJoinError);
        } else {
          setErrorMsg(cloudErr instanceof Error ? cloudErr.message : wsJoinError || 'Could not join quiz room.');
        }
      }
    } finally {
      setJoiningRoom(false);
    }
  };

  const submitAnswerValue = useCallback(
    async (
      answerText: string,
      opts?: { answerMode?: QuizAnswerMode; blankParts?: string[]; stageTested?: AdaptiveStage }
    ) => {
      if (!room || room.status !== 'question' || submittingClassicAnswerRef.current) return;
      const currentMe = playerId ? room.players.find((p) => p.id === playerId) : null;
      if (currentMe?.hasSubmitted) return;
      submittingClassicAnswerRef.current = true;
      const roundKey = `${room.code}:${room.roundId || room.currentIndex}`;
      if (opts?.stageTested) {
        lastSubmittedStageRef.current = { roundKey, stage: opts.stageTested };
      }
      playQuizTone('submit', muted);
      if (backendMode === 'server') {
        try {
          const byok = getByokConfig();
          await sendWs({
            type: 'quiz:submit',
            answer: answerText,
            ...(opts?.answerMode ? { answerMode: opts.answerMode } : {}),
            ...(opts?.blankParts ? { blankParts: opts.blankParts } : {}),
            ...(byok ? { byok } : {}),
          });
        } catch (err) {
          submittingClassicAnswerRef.current = false;
          setErrorMsg(err instanceof Error ? err.message : 'Failed to submit answer.');
        }
        return;
      }
      if (!playerId) {
        submittingClassicAnswerRef.current = false;
        return;
      }
      try {
        await submitCloudAnswer({
          code: room.code,
          playerId,
          questionIndex: room.currentIndex,
          roundId: room.roundId || `r_${room.currentIndex}`,
          questionStartedAt: room.questionStartedAt,
          answer: answerText,
          answerMode: opts?.answerMode,
          blankParts: opts?.blankParts,
          isMcq:
            opts?.answerMode === 'mcq' ||
            (!opts?.answerMode &&
              (room.questionFormat === 'mcq' ||
                (room.questionFormat !== 'adaptive' &&
                  (room.currentQuestion?.choices?.length ?? 0) >= 2))),
        });
      } catch (err) {
        submittingClassicAnswerRef.current = false;
        setErrorMsg(err instanceof Error ? err.message : 'Failed to submit answer.');
      }
    },
    [room, playerId, muted, backendMode, sendWs]
  );

  const handleSubmitAnswer = async (e: FormEvent) => {
    e.preventDefault();
    const stage: AdaptiveStage =
      lockedClassicRoundRef.current?.stage && lockedClassicRoundRef.current.stage >= 3
        ? lockedClassicRoundRef.current.stage
        : 3;
    await submitAnswerValue(answerInput, { answerMode: 'typed', stageTested: stage });
  };

  const handleReportBrawlProgress = useCallback(
    (stats: QuizBrawlStats) => {
      if (!room || room.status !== 'question') return;
      if (backendMode === 'server') {
        const ws = wsRef.current;
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'quiz:brawl-progress', stats }));
        }
        return;
      }
      if (!playerId) return;
      const track = brawlStatsTrackRef.current;
      const computedScore = stats.xp + stats.kills * 25 + track.bonusPoints;
      void submitCloudBrawlProgress({
        code: room.code,
        playerId,
        stats,
        score: computedScore,
        correctCount: track.correctCount,
        streak: track.streak,
        bestStreak: track.bestStreak,
      });
    },
    [room, backendMode, playerId]
  );

  const handleSubmitBrawlAnswer = useCallback(
    async (
      question: QuizBrawlQuestion,
      answerText: string,
      opts?: { answerMode?: QuizAnswerMode; blankParts?: string[]; stageTested?: AdaptiveStage; elapsedMs?: number }
    ): Promise<BrawlAnswerFeedback> => {
      const official =
        question.answer ||
        cloudQuestionsRef.current.find((c) => c.id === question.id)?.answer ||
        '';
      const resolvedMode: QuizAnswerMode =
        opts?.answerMode ||
        (room?.questionFormat === 'mcq' || (question.choices?.length ?? 0) >= 2 ? 'mcq' : 'blank');
      const stageTested: AdaptiveStage =
        opts?.stageTested || (resolvedMode === 'mcq' ? 1 : resolvedMode === 'blank' ? 2 : 3);
      const isMcq = resolvedMode === 'mcq';

      const applyLocalScoreAndMastery = (correct: boolean) => {
        const track = brawlStatsTrackRef.current;
        const normQKey = normalizeAdaptiveQuestion(question.question);
        const alreadySeen = normQKey ? track.seenQuestionKeys.has(normQKey) : false;
        const hadMissedBefore = normQKey ? track.missedQuestionKeys.has(normQKey) : false;
        if (normQKey) {
          track.seenQuestionKeys.add(normQKey);
          if (!correct) track.missedQuestionKeys.add(normQKey);
        }
        let pointsAwarded = 0;
        if (correct) {
          track.correctCount += 1;
          track.streak += 1;
          track.bestStreak = Math.max(track.bestStreak, track.streak);
          pointsAwarded = 150 + Math.min(200, (track.streak - 1) * 50);
          track.bonusPoints += pointsAwarded;
        } else {
          track.streak = 0;
        }
        const masteryDelta = handleRecordLiveQuizOutcome({
          cardId: question.cardId,
          question: question.question,
          section: question.section,
          correct,
          stageTested,
          elapsedMs: opts?.elapsedMs,
          source: 'monster-brawl',
          sameSessionRepeat: alreadySeen,
          afterFeedback: hadMissedBefore,
        });
        return { pointsAwarded, streak: track.streak, masteryDelta };
      };

      const canGradeLocally =
        Boolean(official) &&
        (resolvedMode === 'mcq' ||
          resolvedMode === 'blank' ||
          (resolvedMode === 'typed' && (!getByokConfig() || gradeFreeRecallLocal(answerText, official))));

      if (canGradeLocally) {
        let correct = false;
        if (resolvedMode === 'mcq') {
          correct = isMcqSelectionCorrect(answerText, official);
        } else if (resolvedMode === 'blank') {
          const ch = extractKeyPhraseChallenge(official, { highlightedOnly: true });
          const parts = opts?.blankParts?.length ? opts.blankParts : [answerText];
          correct = gradeKeyPhraseAttempt(parts, ch) || gradeFreeRecallLocal(answerText, official);
        } else {
          correct = gradeFreeRecallLocal(answerText, official);
        }
        const { pointsAwarded, streak, masteryDelta } = applyLocalScoreAndMastery(correct);

        if (backendMode === 'server' && room) {
          const requestId = `br_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
          const byok = getByokConfig();
          void sendWs({
            type: 'quiz:brawl-answer',
            requestId,
            questionId: question.id,
            answer: answerText,
            answerMode: resolvedMode,
            ...(opts?.blankParts ? { blankParts: opts.blankParts } : {}),
            ...(byok ? { byok } : {}),
          });
        }

        return {
          correct,
          officialAnswer: official,
          pointsAwarded,
          streak,
          ...(masteryDelta ? { masteryDelta } : {}),
        };
      }

      if (backendMode === 'server' && room) {
        const requestId = `br_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
        const byok = getByokConfig();
        const serverRes = await new Promise<BrawlAnswerFeedback>((resolve) => {
          const timeoutId = window.setTimeout(() => {
            brawlPendingResolversRef.current.delete(requestId);
            resolve({
              correct: false,
              officialAnswer: question.answer || '',
              pointsAwarded: 0,
              streak: 0,
            });
          }, 8000);

          brawlPendingResolversRef.current.set(requestId, (res) => {
            window.clearTimeout(timeoutId);
            resolve(res);
          });

          void sendWs({
            type: 'quiz:brawl-answer',
            requestId,
            questionId: question.id,
            answer: answerText,
            answerMode: resolvedMode,
            ...(opts?.blankParts ? { blankParts: opts.blankParts } : {}),
            ...(byok ? { byok } : {}),
          });
        });
        const masteryDelta = handleRecordLiveQuizOutcome({
          cardId: question.cardId,
          question: question.question,
          section: question.section,
          correct: serverRes.correct,
          stageTested,
          elapsedMs: opts?.elapsedMs,
          source: 'monster-brawl',
        });
        return { ...serverRes, ...(masteryDelta ? { masteryDelta } : {}) };
      }

      const outcome = await gradeBrawlAnswerLocalOrCloud({
        question: question.question,
        officialAnswer: official,
        studentAnswer: answerText,
        isMcq,
        answerMode: resolvedMode,
        blankParts: opts?.blankParts,
      });

      const { pointsAwarded, streak, masteryDelta } = applyLocalScoreAndMastery(outcome.correct);

      return {
        correct: outcome.correct,
        officialAnswer: official,
        pointsAwarded,
        streak,
        ...(masteryDelta ? { masteryDelta } : {}),
      };
    },
    [backendMode, room, sendWs, handleRecordLiveQuizOutcome]
  );

  // Resolve and lock Classic Quiz adaptive format once per round so the UI never flickers mid-question
  const classicPresentation = useMemo<{
    stage: AdaptiveStage;
    score: number;
    mode: QuizAnswerMode;
  }>(() => {
    const q = room?.currentQuestion;
    const fmt: QuizQuestionFormat = room?.questionFormat || 'mcq';
    const hasChoices = Boolean(q?.choices && q.choices.length >= 2);
    if (!room || !q) {
      return { stage: 1, score: 0, mode: 'mcq' };
    }
    const roundKey = `${room.code}:${room.roundId || room.currentIndex}`;
    const cached = lockedClassicRoundRef.current;
    if (cached && cached.roundKey === roundKey && cached.format === fmt) {
      return { stage: cached.stage, score: cached.score, mode: cached.mode };
    }
    const matchedFc = findMatchingFlashcard(q.cardId, q.question);
    const resolved = resolveCardGlobalStage({
      question: q.question,
      subjectName: resolveSubjectNameForCard(matchedFc),
      section: q.section,
      flashcardBox: matchedFc?.box,
    });
    let stage: AdaptiveStage = resolved.stage;
    let mode: QuizAnswerMode = 'mcq';
    if (fmt === 'mcq') {
      stage = 1;
      mode = hasChoices ? 'mcq' : 'typed';
    } else if (fmt === 'typed') {
      stage = 3;
      mode = 'typed';
    } else {
      // Smart Adaptive: Box 1 -> MCQ, Box 2+ -> Fill in the Blank (never full-answer typing)
      if (stage <= 1 && hasChoices) {
        mode = 'mcq';
      } else if (stage >= 2 && q.blankPrompt && q.blankPrompt.blankCount > 0) {
        mode = 'blank';
      } else if (hasChoices) {
        mode = 'mcq';
      } else {
        mode = 'typed';
      }
    }
    lockedClassicRoundRef.current = { roundKey, format: fmt, stage, score: resolved.score, mode };
    return { stage, score: resolved.score, mode };
  }, [room, findMatchingFlashcard, resolveSubjectNameForCard]);

  // Keyboard shortcuts 1-4 for Classic MCQ questions (disabled during Fill-in-the-Blank / Typed)
  useEffect(() => {
    if (
      !isActiveTab ||
      !room ||
      room.gameMode === 'monster-brawl' ||
      room.status !== 'question' ||
      classicPresentation.mode !== 'mcq' ||
      !room.currentQuestion?.choices?.length
    ) {
      return;
    }
    const choices = room.currentQuestion.choices;
    const currentMe = playerId ? room.players.find((p) => p.id === playerId) : null;
    if (currentMe?.hasSubmitted) return;

    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
      const idx =
        e.key === '1'
          ? 0
          : e.key === '2'
          ? 1
          : e.key === '3'
          ? 2
          : e.key === '4'
          ? 3
          : -1;
      if (idx >= 0 && choices[idx]) {
        e.preventDefault();
        void submitAnswerValue(choices[idx], { answerMode: 'mcq', stageTested: 1 });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isActiveTab, room, playerId, submitAnswerValue, classicPresentation.mode]);

  const handleLeaveRoom = async () => {
    try {
      sessionStorage.removeItem(SESSION_STORAGE_KEY);
    } catch {
      // ignore
    }
    if (backendMode === 'server') {
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: 'quiz:leave' }));
      }
    } else {
      if (cloudUnsubRef.current) {
        cloudUnsubRef.current();
        cloudUnsubRef.current = null;
      }
      if (room && playerId) {
        await leaveCloudRoom(room.code, playerId, Boolean(me?.isHost));
      }
      cloudQuestionsRef.current = [];
    }
    setRoom(null);
    setPlayerId(null);
  };

  const copyRoomCode = () => {
    if (!room) return;
    void navigator.clipboard.writeText(room.code);
    setCopiedCode(true);
    window.setTimeout(() => setCopiedCode(false), 1800);
  };

  const me = useMemo(
    () => (room && playerId ? room.players.find((p) => p.id === playerId) || null : null),
    [room, playerId]
  );
  const isHost = Boolean(me?.isHost);

  const brawlCoopChannel = useMemo<BrawlCoopChannel>(
    () => ({
      isRealtimeServer: backendMode === 'server',
      sendWorld: (world) => {
        const ws = wsRef.current;
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'quiz:brawl-world', world }));
        }
      },
      sendHero: (hero) => {
        const ws = wsRef.current;
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'quiz:brawl-hero', hero }));
        }
      },
      sendAction: (action) => {
        const ws = wsRef.current;
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'quiz:brawl-action', action }));
        }
      },
      subscribe: (handlers) => {
        brawlCoopListenersRef.current = handlers;
        return () => {
          brawlCoopListenersRef.current = {};
        };
      },
    }),
    [backendMode]
  );

  // ============================================================================
  // ACTIVE MULTIPLAYER ARENA VIEW (Lobby / Question / Reveal / Podium)
  // ============================================================================
  if (room) {
    if (room.gameMode === 'monster-brawl' && room.status === 'question') {
      return (
        <Suspense
          fallback={
            <div className="flex h-full w-full items-center justify-center bg-slate-950 text-slate-200">
              <div className="flex items-center gap-2.5 text-sm font-semibold">
                <Loader2 className="h-4 w-4 animate-spin text-emerald-400" aria-hidden="true" />
                <span>Loading arena…</span>
              </div>
            </div>
          }
        >
          <LazyMonsterBrawlArena
            isActiveTab={isActiveTab}
            room={room}
            playerId={playerId}
            isHost={isHost}
            muted={muted}
            coopChannel={brawlCoopChannel}
            subjectName={resolveSubjectNameForCard()}
            flashcards={workspace?.flashcards}
            onToggleMute={() => setMuted((m) => !m)}
            onReportProgress={(stats) => void handleReportBrawlProgress(stats)}
            onSubmitBrawlAnswer={handleSubmitBrawlAnswer}
            onFinishMatch={() => void sendHostAction('finish-brawl')}
            onLeaveRoom={() => void handleLeaveRoom()}
          />
        </Suspense>
      );
    }

    const connectedCount = room.players.filter((p) => p.connected).length;
    const answeredCount = room.players.filter((p) => p.hasSubmitted).length;
    const totalMs = room.timerSeconds * 1000;
    const timerRatio = totalMs > 0 ? Math.max(0, Math.min(1, timeLeftMs / totalMs)) : 0;
    const secondsRemaining = Math.ceil(timeLeftMs / 1000);

    return (
      <div className="h-full overflow-y-auto bg-[var(--bg)]">
        {/* Pinned Host & Arena Control Bar */}
        <div className="sticky top-0 z-20 border-b border-[var(--line)] bg-[var(--card)] px-4 py-2.5 sm:px-6">
          <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3 text-xs">
              <div className="flex items-center gap-2">
                <span className="font-semibold uppercase tracking-wider text-[var(--mute)]">
                  Room
                </span>
                <button
                  type="button"
                  onClick={copyRoomCode}
                  title="Copy 4-letter room code"
                  className="sd-btn font-mono-num px-2.5 py-1 text-sm font-extrabold tracking-widest text-[var(--e3)] whitespace-nowrap"
                >
                  <span>{room.code}</span>
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
                {copiedCode && (
                  <span className="text-[11px] font-semibold text-[var(--ok)]">Copied</span>
                )}
              </div>

              <span className="text-[var(--line)]">|</span>
              <span className="truncate font-semibold text-[var(--ink)]">{room.deckTitle}</span>
              <span className="font-mono-num text-[var(--mute)]">
                {connectedCount} player{connectedCount === 1 ? '' : 's'}
              </span>
              {!wsConnected && (
                <span className="font-semibold text-[var(--bad)]">Reconnecting…</span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {isHost && room.status === 'lobby' && (
                <button
                  type="button"
                  disabled={hostActionBusy}
                  onClick={() => void sendHostAction('start')}
                  className="sd-btn-pri px-3.5 py-1.5 text-xs whitespace-nowrap disabled:opacity-60"
                >
                  <Play className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Start Game ({room.totalQuestions} Qs)</span>
                </button>
              )}
              {isHost && room.status === 'question' && (
                <button
                  type="button"
                  disabled={hostActionBusy}
                  onClick={() => void sendHostAction('reveal')}
                  className="sd-btn px-3 py-1.5 text-xs whitespace-nowrap disabled:opacity-60"
                >
                  <Zap className="h-3.5 w-3.5 text-[var(--e2)]" aria-hidden="true" />
                  <span>Reveal Now</span>
                </button>
              )}
              {isHost && room.status === 'reveal' && (
                <button
                  type="button"
                  disabled={hostActionBusy}
                  onClick={() => void sendHostAction('next')}
                  className="sd-btn-pri px-3.5 py-1.5 text-xs whitespace-nowrap disabled:opacity-60"
                >
                  <SkipForward className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>
                    {room.currentIndex + 1 >= room.totalQuestions
                      ? 'Show Final Podium'
                      : 'Next Question'}
                  </span>
                </button>
              )}
              {isHost && room.status === 'finished' && (
                <button
                  type="button"
                  disabled={hostActionBusy}
                  onClick={() => void sendHostAction('restart')}
                  className="sd-btn-pri px-3.5 py-1.5 text-xs whitespace-nowrap disabled:opacity-60"
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Play Again</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => setMuted((m) => !m)}
                aria-label={muted ? 'Unmute quiz sound effects' : 'Mute quiz sound effects'}
                title={muted ? 'Unmute sounds' : 'Mute sounds'}
                className="sd-btn h-8 w-8 p-0"
              >
                {muted ? (
                  <VolumeX className="h-3.5 w-3.5 text-[var(--mute)]" aria-hidden="true" />
                ) : (
                  <Volume2 className="h-3.5 w-3.5 text-[var(--ink)]" aria-hidden="true" />
                )}
              </button>

              <button
                type="button"
                onClick={() => void handleLeaveRoom()}
                className="sd-btn px-3 py-1.5 text-xs text-[var(--bad)] whitespace-nowrap"
              >
                <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Leave</span>
              </button>
            </div>
          </div>
        </div>

        <div
          className={`mx-auto space-y-5 px-4 py-6 sm:px-6 ${
            room.status === 'question' ? 'max-w-6xl' : 'max-w-5xl'
          }`}
        >
          {errorMsg && (
            <div className="sd-card border-[var(--bad)] p-3 text-sm font-medium text-[var(--bad)]">
              {errorMsg}
            </div>
          )}

          {/* STAGE 1: LOBBY */}
          {room.status === 'lobby' && (
            <div className="grid gap-5 lg:grid-cols-5">
              <div className="sd-card space-y-4 p-6 lg:col-span-3">
                <div className="text-xs font-semibold uppercase tracking-wider text-[var(--e3)]">
                  Multiplayer Lobby
                </div>
                <div>
                  <h1 className="font-display text-2xl font-extrabold text-[var(--ink)]">
                    {room.deckTitle}
                  </h1>
                  <p className="mt-1 text-sm text-[var(--mute)]">
                    Share this 4-letter room code with friends so they can join from the Live Quiz
                    tab on any device.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-4 rounded-xl border border-[var(--line)] bg-[var(--bg)] p-5">
                  <div>
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--mute)]">
                      4-Letter Room Code
                    </div>
                    <div className="font-mono-num mt-1 text-4xl font-extrabold tracking-[0.22em] text-[var(--e3)]">
                      {room.code}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={copyRoomCode}
                    className="sd-btn px-3.5 py-2 text-xs whitespace-nowrap"
                  >
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{copiedCode ? 'Copied Code' : 'Copy Code'}</span>
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
                  <div className="rounded-xl border border-[var(--line)] bg-[var(--bg)] p-3">
                    <div className="text-[var(--mute)]">Game Mode</div>
                    <div className="mt-0.5 flex items-center gap-1.5 text-sm font-bold text-[var(--ink)]">
                      {room.gameMode === 'monster-brawl' ? (
                        <>
                          <Swords className="h-3.5 w-3.5 text-[var(--e3)]" aria-hidden="true" />
                          <span>Monster Brawl</span>
                        </>
                      ) : (
                        <>
                          <Gamepad2 className="h-3.5 w-3.5 text-[var(--e3)]" aria-hidden="true" />
                          <span>Classic Quiz</span>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="rounded-xl border border-[var(--line)] bg-[var(--bg)] p-3">
                    <div className="text-[var(--mute)]">Question Format</div>
                    <div className="mt-0.5 flex items-center gap-1.5 text-sm font-bold text-[var(--ink)]">
                      {room.questionFormat === 'adaptive' ? (
                        <>
                          <Brain className="h-3.5 w-3.5 text-[var(--e3)]" aria-hidden="true" />
                          <span>Smart Adaptive</span>
                        </>
                      ) : room.questionFormat === 'mcq' ? (
                        <>
                          <ListChecks className="h-3.5 w-3.5 text-[var(--e2)]" aria-hidden="true" />
                          <span>Multiple Choice</span>
                        </>
                      ) : (
                        <>
                          <Sparkles className="h-3.5 w-3.5 text-[var(--e2)]" aria-hidden="true" />
                          <span>Active Recall</span>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="rounded-xl border border-[var(--line)] bg-[var(--bg)] p-3">
                    <div className="text-[var(--mute)]">Questions</div>
                    <div className="font-mono-num mt-0.5 text-lg font-bold text-[var(--ink)]">
                      {room.totalQuestions}
                    </div>
                  </div>
                  <div className="rounded-xl border border-[var(--line)] bg-[var(--bg)] p-3">
                    <div className="text-[var(--mute)]">
                      {room.gameMode === 'monster-brawl' ? 'Difficulty & Mode' : 'Round Timer'}
                    </div>
                    <div className="font-mono-num mt-0.5 text-base font-bold text-[var(--ink)]">
                      {room.gameMode === 'monster-brawl'
                        ? `${BRAWL_DIFFICULTIES[room.brawlDifficulty || 'easy'].label} · ${
                            room.brawlMode === 'compete' ? 'Against (Own Map)' : 'Collab (Co-op)'
                          }`
                        : `${room.timerSeconds}s`}
                    </div>
                  </div>
                </div>

                {room.gameMode === 'monster-brawl' && (
                  <div
                    className={`rounded-xl border px-3.5 py-2.5 text-xs text-[var(--ink)] ${
                      room.brawlMode === 'compete'
                        ? 'border-rose-500/35 bg-rose-500/10'
                        : 'border-emerald-500/30 bg-emerald-500/10'
                    }`}
                  >
                    {room.brawlMode === 'compete' ? (
                      <>
                        <strong>Against Mode · Own-Map Survival ({connectedCount}P):</strong> Each
                        player fights on their own separate 60fps arena map. Outlast your rival
                        with the longest survival time and highest XP to win!
                      </>
                    ) : (
                      <>
                        <strong>Collab Squad ({connectedCount}P):</strong> Fight together on the
                        shared arena map with a collective Team XP bar, synchronized Team Quizzes,
                        shared Heart heals, and Mega Boss victory!
                      </>
                    )}
                  </div>
                )}

                <div className="text-xs text-[var(--mute)]">
                  <strong className="text-[var(--ink)]">Included Sections:</strong>{' '}
                  {room.selectedSections.join(' · ')}
                </div>

                {isHost ? (
                  <div className="pt-1">
                    <button
                      type="button"
                      disabled={hostActionBusy}
                      onClick={() => void sendHostAction('start')}
                      className="sd-btn-pri px-5 py-2.5 text-sm whitespace-nowrap disabled:opacity-60"
                    >
                      {room.gameMode === 'monster-brawl' ? (
                        <Swords className="h-4 w-4" aria-hidden="true" />
                      ) : (
                        <Play className="h-4 w-4" aria-hidden="true" />
                      )}
                      <span>
                        {room.gameMode === 'monster-brawl'
                          ? 'Start Monster Brawl Now'
                          : 'Start Live Quiz Now'}
                      </span>
                    </button>
                  </div>
                ) : (
                  <div className="rounded-xl border border-[var(--line)] bg-[var(--bg)] p-3 text-xs font-medium text-[var(--mute)]">
                    Waiting for the Host to launch {room.gameMode === 'monster-brawl' ? 'Monster Brawl' : 'the match'}…
                  </div>
                )}
              </div>

              <div className="sd-card flex flex-col p-5 lg:col-span-2">
                <div className="flex items-center justify-between border-b border-[var(--line)] pb-3">
                  <div className="flex items-center gap-2 font-display text-base font-bold text-[var(--ink)]">
                    <Users className="h-4 w-4 text-[var(--e3)]" aria-hidden="true" />
                    <span>Players ({room.players.length})</span>
                  </div>
                </div>
                <ul className="mt-3 flex-1 space-y-2">
                  {room.players.map((p) => (
                    <li
                      key={p.id}
                      className={`flex items-center justify-between rounded-xl border px-3 py-2.5 text-sm ${
                        p.id === playerId
                          ? 'border-[var(--e3)] bg-[color-mix(in_srgb,var(--e3)_8%,var(--bg))]'
                          : 'border-[var(--line)] bg-[var(--bg)]'
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-2 font-semibold text-[var(--ink)]">
                        <span
                          className={`h-2 w-2 shrink-0 rounded-full ${
                            p.connected ? 'bg-[var(--ok)]' : 'bg-[var(--mute)]'
                          }`}
                        />
                        <span className="truncate">{p.nickname}</span>
                      </span>
                      <span className="shrink-0 text-xs font-semibold text-[var(--mute)]">
                        {p.isHost ? 'Host & Player' : p.id === playerId ? 'You' : 'Ready'}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          )}

          {/* STAGE 2: ACTIVE QUESTION */}
          {room.status === 'question' && room.currentQuestion && (
            <div className="space-y-5">
              {/* Progress & Timer Header */}
              <div className="sd-card p-6 sm:p-8">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2 text-xs font-semibold text-[var(--mute)] sm:text-sm">
                    <span className="font-mono-num font-bold text-[var(--ink)]">
                      Question {room.currentIndex + 1} / {room.totalQuestions}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="text-[var(--e3)]">
                      {renderRichInline(room.currentQuestion.section, { hideHighlights: true })}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono-num text-[var(--mute)]">
                      {getAdaptiveStageLabel(classicPresentation.stage, room.questionFormat === 'adaptive')} ({classicPresentation.score}/100)
                    </span>
                  </div>

                  <div className="flex items-center gap-3">
                    <span className="font-mono-num text-xs font-semibold text-[var(--mute)] sm:text-sm">
                      {answeredCount}/{connectedCount} answered
                    </span>
                    <div
                      className={`font-mono-num flex items-center gap-1.5 text-xl font-extrabold sm:text-2xl ${
                        secondsRemaining <= 5 ? 'text-[var(--bad)]' : 'text-[var(--ink)]'
                      }`}
                    >
                      <Clock className="h-5 w-5" aria-hidden="true" />
                      <span>{secondsRemaining}s</span>
                    </div>
                  </div>
                </div>

                {/* Countdown Progress Bar */}
                <div className="mt-3 h-2.5 w-full overflow-hidden rounded-full bg-[var(--bg)]">
                  <div
                    className={`h-full transition-[width] duration-200 ease-linear ${
                      secondsRemaining <= 5 ? 'bg-[var(--bad)]' : 'bg-[var(--e3)]'
                    }`}
                    style={{ width: `${Math.round(timerRatio * 100)}%` }}
                  />
                </div>

                {/* Question Prompt */}
                <div className="mt-6 rounded-2xl border border-[var(--line)] bg-[var(--bg)] p-7 sm:p-10">
                  <h2 className="font-display text-2xl font-bold leading-snug text-[var(--ink)] sm:text-3xl">
                    {renderRichInline(room.currentQuestion.question, { hideHighlights: true })}
                  </h2>
                </div>

                {/* Player / Host Answer Input (MCQ, Fill-in-the-Blank, or Typed Recall) */}
                {!me?.hasSubmitted ? (
                  classicPresentation.mode === 'mcq' &&
                  room.currentQuestion.choices &&
                  room.currentQuestion.choices.length >= 2 ? (
                    <div className="mt-6 space-y-3.5">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--mute)] sm:text-sm">
                        <span className="font-semibold">
                          Pick the correct option (press keys 1–4)
                        </span>
                        <span className="font-mono-num">Up to 1,000 pts + streak bonus</span>
                      </div>
                      <div className="grid gap-3.5 sm:grid-cols-2 sm:gap-4">
                        {room.currentQuestion.choices.map((choice, idx) => {
                          const optionNum = idx + 1;
                          const accentClasses = [
                            'hover:border-emerald-500/70 hover:bg-emerald-500/10',
                            'hover:border-sky-500/70 hover:bg-sky-500/10',
                            'hover:border-amber-500/70 hover:bg-amber-500/10',
                            'hover:border-violet-500/70 hover:bg-violet-500/10',
                          ][idx % 4];
                          const badgeClasses = [
                            'bg-emerald-500/15 text-emerald-500 border-emerald-500/30',
                            'bg-sky-500/15 text-sky-500 border-sky-500/30',
                            'bg-amber-500/15 text-amber-500 border-amber-500/30',
                            'bg-violet-500/15 text-violet-500 border-violet-500/30',
                          ][idx % 4];
                          return (
                            <button
                              key={`${idx}_${choice}`}
                              type="button"
                              onClick={() =>
                                void submitAnswerValue(choice, {
                                  answerMode: 'mcq',
                                  stageTested: 1,
                                })
                              }
                              className={`group flex cursor-pointer items-center gap-4 rounded-2xl border border-[var(--line)] bg-[var(--bg)] p-5 text-left transition-[background-color,border-color,color,transform] duration-100 active:scale-[0.99] sm:p-6 ${accentClasses}`}
                            >
                              <span
                                className={`font-mono-num flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border text-base font-extrabold ${badgeClasses}`}
                              >
                                {optionNum}
                              </span>
                              <span className="min-w-0 flex-1 text-base font-semibold leading-snug text-[var(--ink)] sm:text-lg">
                                {renderRichInline(choice, { hideHighlights: true })}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ) : classicPresentation.mode === 'blank' && room.currentQuestion.blankPrompt ? (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        const count = room.currentQuestion?.blankPrompt?.blankCount || 1;
                        const parts = Array.from({ length: count }, (_, i) =>
                          (blankInputs[i] || '').trim()
                        );
                        const display = parts.filter(Boolean).join(' / ');
                        void submitAnswerValue(display, {
                          answerMode: 'blank',
                          blankParts: parts,
                          stageTested: 2,
                        });
                      }}
                      className="mt-6 space-y-4"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--mute)] sm:text-sm">
                        <span className="font-semibold">
                          Fill in the blank{room.currentQuestion.blankPrompt.blankCount > 1 ? 's' : ''}
                        </span>
                        <span className="font-mono-num">Small typos are forgiven</span>
                      </div>
                      <div className="rounded-2xl border border-[var(--line)] bg-[var(--bg)] p-5 text-base leading-loose text-[var(--ink)] sm:p-6 sm:text-lg">
                        {room.currentQuestion.blankPrompt.segments.map((seg, sIdx) => {
                          if (!seg.isBlank) {
                            return <span key={sIdx}>{seg.text}</span>;
                          }
                          const bIdx = seg.blankIndex ?? 0;
                          const wordCount = Math.max(1, seg.text.trim().split(/\s+/).length);
                          const widthCh = Math.min(28, Math.max(10, wordCount * 7));
                          return (
                            <input
                              key={sIdx}
                              type="text"
                              autoFocus={bIdx === 0}
                              value={blankInputs[bIdx] || ''}
                              onChange={(ev) => {
                                const val = ev.target.value;
                                setBlankInputs((prev) => {
                                  const next = [...prev];
                                  next[bIdx] = val;
                                  return next;
                                });
                              }}
                              placeholder={seg.text}
                              aria-label={`Blank ${bIdx + 1}`}
                              style={{ width: `${widthCh}ch` }}
                              className="mx-1.5 inline-block max-w-full rounded-lg border border-[var(--e3)] bg-[var(--card)] px-2.5 py-1 text-base font-semibold text-[var(--ink)] outline-none focus:ring-2 focus:ring-[var(--e3)]/35 sm:text-lg"
                            />
                          );
                        })}
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs text-[var(--mute)]">
                          Press Enter to submit. Get it right to master this card.
                        </span>
                        <button
                          type="submit"
                          className="sd-btn-pri px-6 py-3 text-base whitespace-nowrap"
                        >
                          Submit Blank
                        </button>
                      </div>
                    </form>
                  ) : (
                    <form onSubmit={(e) => void handleSubmitAnswer(e)} className="mt-6 space-y-3.5">
                      <label className="block text-sm font-semibold text-[var(--mute)]">
                        Your Answer (speed counts — up to 1,000 pts + streak bonus)
                        <input
                          type="text"
                          autoFocus
                          value={answerInput}
                          onChange={(e) => setAnswerInput(e.target.value)}
                          placeholder="Type your answer and press Enter…"
                          className="sd-input mt-2 py-4 text-lg"
                        />
                      </label>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs text-[var(--mute)] sm:text-sm">
                          Close phrasings, small typos, and missing punctuation are accepted automatically by Smart Grading.
                        </span>
                        <button
                          type="submit"
                          className="sd-btn-pri px-6 py-3 text-base whitespace-nowrap"
                        >
                          Submit Answer
                        </button>
                      </div>
                    </form>
                  )
                ) : (
                  <div className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--e3)] bg-[color-mix(in_srgb,var(--e3)_8%,var(--bg))] p-4 text-sm">
                    <div>
                      <div className="font-semibold text-[var(--ink)]">
                        Answer submitted:{' '}
                        <span className="text-[var(--e3)]">
                          {me.lastSubmission?.answer || '(Blank)'}
                        </span>
                      </div>
                      <div className="mt-0.5 text-xs text-[var(--mute)]">
                        {me.gradingStatus === 'grading'
                          ? 'Checking factual meaning in the background…'
                          : 'Graded! Waiting for remaining players or timer to reveal results.'}
                      </div>
                    </div>
                    <div className="font-mono-num text-xs font-bold text-[var(--mute)]">
                      {((me.lastSubmission?.elapsedMs || 0) / 1000).toFixed(2)}s
                    </div>
                  </div>
                )}
              </div>

              {/* Compact Live Status Strip */}
              <div className="sd-card p-4">
                <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-[var(--mute)]">
                  Live Table Status
                </div>
                <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {room.players.map((p) => (
                    <div
                      key={p.id}
                      className="flex items-center justify-between rounded-xl border border-[var(--line)] bg-[var(--bg)] px-3 py-2 text-xs"
                    >
                      <span className="truncate font-semibold text-[var(--ink)]">
                        {p.nickname}
                        {p.isHost ? ' (Host)' : ''}
                      </span>
                      <span className="font-mono-num shrink-0 font-semibold">
                        {!p.hasSubmitted ? (
                          <span className="text-[var(--mute)]">Typing…</span>
                        ) : p.gradingStatus === 'grading' ? (
                          <span className="text-[var(--e2)]">Grading…</span>
                        ) : (
                          <span className="text-[var(--ok)]">Locked ✓</span>
                        )}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* STAGE 3: ROUND REVEAL & LEADERBOARD */}
          {room.status === 'reveal' && room.currentQuestion && (
            <div className="space-y-4">
              <div className="sd-card p-5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-semibold text-[var(--mute)]">
                  <span>
                    Round {room.currentIndex + 1} of {room.totalQuestions} ·{' '}
                    {room.currentQuestion.section}
                  </span>
                  {isHost && (
                    <button
                      type="button"
                      disabled={hostActionBusy}
                      onClick={() => void sendHostAction('next')}
                      className="sd-btn-pri px-4 py-1.5 text-xs whitespace-nowrap disabled:opacity-60"
                    >
                      <SkipForward className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>
                        {room.currentIndex + 1 >= room.totalQuestions
                          ? 'Final Podium'
                          : 'Next Question'}
                      </span>
                    </button>
                  )}
                </div>

                <h2 className="font-display mt-2 text-lg font-bold text-[var(--ink)]">
                  {renderRichInline(room.currentQuestion.question, { hideHighlights: true })}
                </h2>

                <div className="mt-4 rounded-xl border border-[var(--ok)] bg-[color-mix(in_srgb,var(--ok)_9%,var(--bg))] p-4">
                  <div className="text-[11px] font-bold uppercase tracking-wider text-[var(--ok)]">
                    Official Answer
                  </div>
                  <div className="mt-1 text-base font-bold text-[var(--ink)]">
                    {renderRichInline(room.currentQuestion.officialAnswer || '', { hideHighlights: true })}
                  </div>
                </div>

                {me && (
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--line)] bg-[var(--bg)] p-3 text-xs">
                    {me.lastSubmission?.correct ? (
                      <div className="flex items-center gap-2 font-semibold text-[var(--ok)]">
                        <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                        <span>
                          Correct! +{me.lastSubmission.pointsAwarded} pts
                          {me.lastSubmission.streakBonus > 0
                            ? ` (includes +${me.lastSubmission.streakBonus} streak bonus)`
                            : ''}
                        </span>
                      </div>
                    ) : (
                      <div className="flex items-center gap-2 font-semibold text-[var(--bad)]">
                        <XCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                        <span>
                          {me.lastSubmission
                            ? `Marked incorrect ("${me.lastSubmission.answer}")`
                            : 'No answer submitted in time'}
                        </span>
                      </div>
                    )}
                    <div className="font-mono-num text-[var(--mute)]">
                      Your Total: <strong className="text-[var(--ink)]">{me.score} pts</strong> ·
                      Streak: <strong className="text-[var(--ink)]">{me.streak}</strong>
                    </div>
                  </div>
                )}

                {lastMasteryDelta && (
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--line)] bg-[var(--bg)] px-3.5 py-2 text-xs">
                    <span className="flex items-center gap-1.5 font-semibold text-[var(--ink)]">
                      <Brain className="h-3.5 w-3.5 text-[var(--e3)]" aria-hidden="true" />
                      <span>Global Mastery:</span>
                      <span className="font-mono-num">
                        {lastMasteryDelta.prevScore} → {lastMasteryDelta.nextScore}/100
                      </span>
                      <span
                        className={`font-mono-num font-bold ${
                          lastMasteryDelta.delta >= 0 ? 'text-[var(--ok)]' : 'text-[var(--bad)]'
                        }`}
                      >
                        ({lastMasteryDelta.delta >= 0 ? '+' : ''}
                        {lastMasteryDelta.delta})
                      </span>
                    </span>
                    <span className="font-mono-num text-[var(--mute)]">
                      {lastMasteryDelta.nextStage > lastMasteryDelta.prevStage
                        ? `Promoted to ${getAdaptiveStageLabel(lastMasteryDelta.nextStage, room.questionFormat === 'adaptive')}`
                        : lastMasteryDelta.nextStage < lastMasteryDelta.prevStage
                        ? `Moved back to ${getAdaptiveStageLabel(lastMasteryDelta.nextStage, room.questionFormat === 'adaptive')}`
                        : getAdaptiveStageLabel(lastMasteryDelta.nextStage, room.questionFormat === 'adaptive')}
                    </span>
                  </div>
                )}
              </div>

              {/* Round Answers + Live Leaderboard */}
              <div className="sd-card p-5">
                <div className="mb-3 flex items-center justify-between">
                  <h3 className="font-display flex items-center gap-2 text-base font-bold text-[var(--ink)]">
                    <Trophy className="h-4 w-4 text-[var(--e2)]" aria-hidden="true" />
                    <span>Live Leaderboard &amp; Round Results</span>
                  </h3>
                  <span className="text-xs text-[var(--mute)]">Sorted by points</span>
                </div>

                <div className="space-y-2">
                  {room.players.map((p, idx) => {
                    const sub = p.lastSubmission;
                    return (
                      <div
                        key={p.id}
                        className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border p-3 text-xs ${
                          p.id === playerId
                            ? 'border-[var(--e3)] bg-[color-mix(in_srgb,var(--e3)_7%,var(--bg))]'
                            : 'border-[var(--line)] bg-[var(--bg)]'
                        }`}
                      >
                        <div className="flex min-w-0 flex-1 items-center gap-3">
                          <span className="font-mono-num w-6 shrink-0 text-sm font-extrabold text-[var(--mute)]">
                            #{idx + 1}
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2 font-bold text-[var(--ink)]">
                              <span className="truncate">{p.nickname}</span>
                              {p.streak >= 2 && (
                                <span className="font-mono-num text-[11px] font-semibold text-[var(--e2)]">
                                  🔥 {p.streak} streak
                                </span>
                              )}
                            </div>
                            <div className="mt-0.5 truncate text-[var(--mute)]">
                              {sub
                                ? `Answered: "${sub.answer}" (${(sub.elapsedMs / 1000).toFixed(1)}s)`
                                : 'No submission'}
                            </div>
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-3">
                          {sub ? (
                            sub.correct ? (
                              <span className="flex items-center gap-1 font-semibold text-[var(--ok)]">
                                <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>
                                  {sub.gradingSource === 'local' ? '0ms Match' : 'AI Match'} +
                                  {sub.pointsAwarded}
                                </span>
                              </span>
                            ) : (
                              <span className="flex items-center gap-1 font-semibold text-[var(--bad)]">
                                <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>Incorrect +0</span>
                              </span>
                            )
                          ) : (
                            <span className="text-[var(--mute)]">Timed out +0</span>
                          )}

                          <span className="font-mono-num min-w-[70px] text-right text-sm font-extrabold text-[var(--ink)]">
                            {p.score.toLocaleString()} pts
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* STAGE 4: FINAL PODIUM */}
          {room.status === 'finished' && (
            <div className="space-y-5">
              <div className="sd-card p-6 text-center">
                <div className="inline-flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[var(--e2)]">
                  <Award className="h-4 w-4" aria-hidden="true" />
                  <span>
                    {room.gameMode === 'monster-brawl'
                      ? room.brawlMode === 'compete'
                        ? 'Monster Brawl · Against (Own-Map Survival) Results'
                        : 'Monster Brawl · Collab Squad Results'
                      : 'Final Podium'}
                  </span>
                </div>
                <h1 className="font-display mt-1 text-2xl font-extrabold text-[var(--ink)]">
                  {room.deckTitle} — {room.gameMode === 'monster-brawl' && room.brawlMode === 'compete' && room.players[0]
                    ? `${room.players[0].nickname} Wins!`
                    : 'Match Complete'}
                </h1>
                <p className="mt-1 text-sm text-[var(--mute)]">
                  {room.totalQuestions} questions in set · {room.players.length} participant
                  {room.players.length === 1 ? '' : 's'}
                </p>

                {/* Top 3 Podium Cards */}
                <div className="mt-6 grid gap-3 sm:grid-cols-3">
                  {[1, 0, 2].map((rankIdx) => {
                    const p = room.players[rankIdx];
                    if (!p) {
                      return (
                        <div
                          key={rankIdx}
                          className="hidden rounded-2xl border border-dashed border-[var(--line)] bg-[var(--bg)] p-4 sm:block"
                        />
                      );
                    }
                    const place = rankIdx + 1;
                    const isFirst = place === 1;
                    const isCompeteBrawl =
                      room.gameMode === 'monster-brawl' &&
                      room.brawlMode === 'compete' &&
                      Boolean(p.brawlStats);
                    return (
                      <div
                        key={p.id}
                        className={`rounded-2xl border p-5 ${
                          isFirst
                            ? 'border-[var(--e2)] bg-[color-mix(in_srgb,var(--e2)_10%,var(--bg))] sm:-mt-2'
                            : 'border-[var(--line)] bg-[var(--bg)]'
                        }`}
                      >
                        <div className="font-mono-num text-xs font-extrabold uppercase tracking-wider text-[var(--mute)]">
                          {place === 1 ? '1st Place' : place === 2 ? '2nd Place' : '3rd Place'}
                        </div>
                        <div className="font-display mt-1 truncate text-xl font-extrabold text-[var(--ink)]">
                          {p.nickname}
                        </div>
                        {isCompeteBrawl && p.brawlStats ? (
                          <>
                            <div className="font-mono-num mt-2 text-2xl font-extrabold text-[var(--e3)]">
                              {formatMmSs(p.brawlStats.survivedSec ?? 0)}
                              <span className="ml-1.5 text-xs font-bold uppercase text-[var(--mute)]">
                                {p.brawlStats.alive !== false ? 'Alive' : 'KO'}
                              </span>
                            </div>
                            <div className="font-mono-num mt-1 text-xs font-bold text-[var(--ink)]">
                              {p.brawlStats.xp.toLocaleString()} XP · {p.score.toLocaleString()} pts
                            </div>
                          </>
                        ) : (
                          <div className="font-mono-num mt-2 text-2xl font-extrabold text-[var(--e3)]">
                            {p.score.toLocaleString()} pts
                          </div>
                        )}
                        <div className="font-mono-num mt-1 text-xs text-[var(--mute)]">
                          {p.correctCount}
                          {room.gameMode === 'monster-brawl' ? '' : `/${room.totalQuestions}`} correct ·
                          Best streak {p.bestStreak}
                        </div>
                        {room.gameMode === 'monster-brawl' && p.brawlStats && (
                          <div className="font-mono-num mt-1 text-[11px] font-semibold text-[var(--e2)]">
                            Lv. {p.brawlStats.level} · Wave {p.brawlStats.wave} ·{' '}
                            {p.brawlStats.kills} kills
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                <div className="mt-6 flex flex-wrap justify-center gap-3">
                  {isHost && (
                    <button
                      type="button"
                      disabled={hostActionBusy}
                      onClick={() => void sendHostAction('restart')}
                      className="sd-btn-pri px-5 py-2.5 text-sm whitespace-nowrap disabled:opacity-60"
                    >
                      <RotateCcw className="h-4 w-4" aria-hidden="true" />
                      <span>Play Again</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleLeaveRoom()}
                    className="sd-btn px-5 py-2.5 text-sm whitespace-nowrap"
                  >
                    Back to Live Quiz Decks
                  </button>
                </div>
              </div>

              {/* Full Standings */}
              <div className="sd-card p-5">
                <h2 className="font-display mb-3 text-base font-bold text-[var(--ink)]">
                  Full Standings
                </h2>
                <div className="space-y-2">
                  {room.players.map((p, idx) => (
                    <div
                      key={p.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--line)] bg-[var(--bg)] px-4 py-2.5 text-xs"
                    >
                      <div className="flex items-center gap-3">
                        <span className="font-mono-num font-bold text-[var(--mute)]">
                          #{idx + 1}
                        </span>
                        <span className="font-bold text-[var(--ink)]">{p.nickname}</span>
                      </div>
                      <div className="font-mono-num flex flex-wrap items-center gap-4 text-[var(--mute)]">
                        {room.gameMode === 'monster-brawl' && p.brawlStats && (
                          <>
                            {room.brawlMode === 'compete' && (
                              <span className="font-bold text-[var(--e3)]">
                                {formatMmSs(p.brawlStats.survivedSec ?? 0)} (
                                {p.brawlStats.alive !== false ? 'Alive' : 'KO'}) ·{' '}
                                {p.brawlStats.xp.toLocaleString()} XP
                              </span>
                            )}
                            <span className="text-[var(--e2)]">
                              Lv.{p.brawlStats.level} · W{p.brawlStats.wave} · {p.brawlStats.kills}{' '}
                              kills
                            </span>
                          </>
                        )}
                        <span>
                          {p.correctCount}
                          {room.gameMode === 'monster-brawl' ? '' : `/${room.totalQuestions}`} correct
                        </span>
                        <span>Best streak {p.bestStreak}</span>
                        <strong className="text-sm text-[var(--ink)]">
                          {p.score.toLocaleString()} pts
                        </strong>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    );
  }

  // ============================================================================
  // SHARED PRE-GAME RENDER HELPERS (Game Mode Settings & Flashcards Manager)
  // ============================================================================
  const renderGameModeSettings = (_allowTypedFormat?: boolean) => (
    <div className="grid gap-4 rounded-2xl border border-[var(--line)] bg-[var(--bg)] p-4 lg:grid-cols-12">
      <div className="space-y-2 lg:col-span-7">
        <div className="text-xs font-semibold uppercase tracking-wider text-[var(--mute)]">
          Game Mode
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <button
            type="button"
            aria-pressed={gameMode === 'classic'}
            onClick={() => setGameMode('classic')}
            className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3.5 text-left transition-colors duration-100 ${
              gameMode === 'classic'
                ? 'border-[var(--e3)] bg-[color-mix(in_srgb,var(--e3)_10%,var(--card))] shadow-sm'
                : 'border-[var(--line)] bg-[var(--card)] hover:border-[var(--mute)]'
            }`}
          >
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-[var(--line)] bg-[var(--bg)] text-[var(--e3)]">
              <Gamepad2 className="h-5 w-5" aria-hidden="true" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-2">
                <span className="font-display text-sm font-bold text-[var(--ink)]">
                  Classic Live Quiz
                </span>
                {gameMode === 'classic' && (
                  <span className="text-[11px] font-bold text-[var(--e3)]">Selected</span>
                )}
              </div>
              <p className="mt-0.5 text-xs leading-snug text-[var(--mute)]">
                Round-by-round speed &amp; streak leaderboard with instant grading.
              </p>
            </div>
          </button>

          <button
            type="button"
            aria-pressed={gameMode === 'monster-brawl'}
            onClick={() => setGameMode('monster-brawl')}
            className={`relative flex cursor-pointer items-start gap-3 overflow-hidden rounded-xl border p-3.5 text-left transition-colors duration-100 ${
              gameMode === 'monster-brawl'
                ? 'border-emerald-500 bg-slate-950 text-slate-100 shadow-sm'
                : 'border-[var(--line)] bg-[var(--card)] hover:border-[var(--mute)]'
            }`}
          >
            <img
              src={ARENA_MAP_URL}
              alt=""
              aria-hidden="true"
              referrerPolicy="no-referrer"
              className={`pointer-events-none absolute inset-0 h-full w-full object-cover ${
                gameMode === 'monster-brawl' ? 'opacity-25' : 'opacity-10'
              }`}
            />
            <div className="relative flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-emerald-400/35 bg-slate-900">
              <img
                src={MONSTER_ARCHETYPES.slime.imageUrl}
                alt="Emerald Slime monster preview"
                referrerPolicy="no-referrer"
                className="h-full w-full object-cover"
              />
            </div>
            <div className="relative min-w-0 flex-1">
              <div className="flex items-center justify-between gap-2">
                <span
                  className={`font-display flex items-center gap-1.5 text-sm font-bold ${
                    gameMode === 'monster-brawl' ? 'text-white' : 'text-[var(--ink)]'
                  }`}
                >
                  <Swords className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
                  <span>Monster Brawl</span>
                </span>
                <div className="flex h-6 w-6 shrink-0 overflow-hidden rounded-md border border-amber-400/35 bg-slate-900">
                  <img
                    src={MONSTER_ARCHETYPES.drake.imageUrl}
                    alt="Magma Drake monster preview"
                    referrerPolicy="no-referrer"
                    className="h-full w-full object-cover"
                  />
                </div>
              </div>
              <p
                className={`mt-0.5 text-xs leading-snug ${
                  gameMode === 'monster-brawl' ? 'text-slate-300' : 'text-[var(--mute)]'
                }`}
              >
                2D survival arena with waves, bosses, XP upgrades &amp; quiz power-ups.
              </p>
            </div>
          </button>
        </div>
      </div>

      <div className="space-y-2 lg:col-span-5">
        <div className="text-xs font-semibold uppercase tracking-wider text-[var(--mute)]">
          Question Format
        </div>
        <div className="grid gap-2">
          <button
            type="button"
            aria-pressed={questionFormat === 'adaptive'}
            onClick={() => setQuestionFormat('adaptive')}
            className={`flex cursor-pointer items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-left transition-colors ${
              questionFormat === 'adaptive'
                ? 'border-[var(--e3)] bg-[color-mix(in_srgb,var(--e3)_10%,var(--card))]'
                : 'border-[var(--line)] bg-[var(--card)] hover:border-[var(--mute)]'
            }`}
          >
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-xs font-bold text-[var(--ink)]">
                <Brain className="h-3.5 w-3.5 text-[var(--e3)]" aria-hidden="true" />
                <span>Smart Adaptive</span>
              </div>
              <div className="mt-0.5 text-[11px] text-[var(--mute)]">
                Weak cards first. Grows harder as you know them: MCQ → Fill in the Blank.
              </div>
            </div>
          </button>

          <button
            type="button"
            aria-pressed={questionFormat === 'mcq'}
            onClick={() => setQuestionFormat('mcq')}
            className={`flex cursor-pointer items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-left transition-colors ${
              questionFormat === 'mcq'
                ? 'border-[var(--e3)] bg-[color-mix(in_srgb,var(--e3)_10%,var(--card))]'
                : 'border-[var(--line)] bg-[var(--card)] hover:border-[var(--mute)]'
            }`}
          >
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-xs font-bold text-[var(--ink)]">
                <ListChecks className="h-3.5 w-3.5 text-[var(--e3)]" aria-hidden="true" />
                <span>Multiple Choice (4 Options)</span>
              </div>
              <div className="mt-0.5 text-[11px] text-[var(--mute)]">
                4-choice options. Still updates your global mastery score.
              </div>
            </div>
          </button>

        </div>
      </div>

      {gameMode === 'monster-brawl' && (
        <div className="space-y-4 border-t border-[var(--line)] pt-3 lg:col-span-12">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold uppercase tracking-wider text-[var(--mute)]">
                2-Player Mode (Collab vs. Against)
              </span>
              <span className="text-[11px] text-[var(--mute)]">
                Play together on one map or compete on your own maps
              </span>
            </div>
            <div className="grid gap-2.5 sm:grid-cols-2">
              <button
                type="button"
                aria-pressed={brawlMode === 'collab'}
                onClick={() => setBrawlMode('collab')}
                className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3.5 text-left transition-colors duration-100 ${
                  brawlMode === 'collab'
                    ? 'border-emerald-500 bg-emerald-500/10 shadow-xs'
                    : 'border-[var(--line)] bg-[var(--card)]/70 hover:border-[var(--mute)]'
                }`}
              >
                <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-emerald-500/20 text-emerald-500">
                  <Users className="h-4 w-4" aria-hidden="true" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-display text-sm font-extrabold text-[var(--ink)]">
                      Collab (Shared Map Co-op)
                    </span>
                    {brawlMode === 'collab' && (
                      <span className="font-mono-num text-[10px] font-bold uppercase text-emerald-500">
                        Selected
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-[11px] leading-snug text-[var(--mute)]">
                    Shared arena map with collective Team XP bar, synchronized Team Quizzes, shared Heart heals &amp; squad revive.
                  </p>
                </div>
              </button>

              <button
                type="button"
                aria-pressed={brawlMode === 'compete'}
                onClick={() => setBrawlMode('compete')}
                className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3.5 text-left transition-colors duration-100 ${
                  brawlMode === 'compete'
                    ? 'border-rose-500 bg-rose-500/10 shadow-xs'
                    : 'border-[var(--line)] bg-[var(--card)]/70 hover:border-[var(--mute)]'
                }`}
              >
                <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-rose-500/20 text-rose-500">
                  <Swords className="h-4 w-4" aria-hidden="true" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-display text-sm font-extrabold text-[var(--ink)]">
                      Against (Own-Map Survival &amp; XP)
                    </span>
                    {brawlMode === 'compete' && (
                      <span className="font-mono-num text-[10px] font-bold uppercase text-rose-500">
                        Selected
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-[11px] leading-snug text-[var(--mute)]">
                    Each player gets their own smooth 60fps arena map. See who survives longest with the highest XP!
                  </p>
                </div>
              </button>
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold uppercase tracking-wider text-[var(--mute)]">
                Monster Brawl Difficulty ({brawlMode === 'compete' ? 'Own-Map Solo Scale' : 'Co-op Scaled by Players'})
              </span>
              <span className="text-[11px] text-[var(--mute)]">
                {brawlMode === 'compete'
                  ? 'Each player faces fair solo waves on their own map'
                  : 'More players = stronger monsters & larger waves'}
              </span>
            </div>
            <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
              {BRAWL_DIFFICULTY_ORDER.map((diffId) => {
                const prof = BRAWL_DIFFICULTIES[diffId];
                const active = brawlDifficulty === diffId;
                return (
                  <button
                    key={diffId}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setBrawlDifficulty(diffId)}
                    className={`flex cursor-pointer flex-col justify-between rounded-xl border p-3 text-left transition-colors duration-100 ${
                      active
                        ? 'border-[var(--ink)] bg-[var(--card)] shadow-sm'
                        : 'border-[var(--line)] bg-[var(--card)]/70 hover:border-[var(--mute)]'
                    }`}
                    style={
                      active
                        ? {
                            borderColor: prof.badgeColor,
                            boxShadow: `0 0 0 1px ${prof.badgeColor}40`,
                          }
                        : undefined
                    }
                  >
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className="font-display text-sm font-extrabold"
                          style={{ color: prof.badgeColor }}
                        >
                          {prof.label}
                        </span>
                        <span className="font-mono-num text-[10px] font-bold uppercase text-[var(--mute)]">
                          {prof.shortTag}
                        </span>
                      </div>
                      <p className="mt-1 text-[11px] leading-snug text-[var(--mute)]">
                        {prof.description}
                      </p>
                    </div>
                    <div className="font-mono-num mt-2 text-[10px] font-semibold text-[var(--ink)]">
                      {prof.hpMult}x HP · {prof.damageMult}x DMG · Boss q{prof.bossWaveInterval}W
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );

  const renderFlashcardsPickerAndManager = () => {
    const canEditWorkspace = Boolean(onUpdateWorkspace);
    const selectUnknownDecks = () => {
      const unknownSecIds = (activeFlashcardSubjectGroup?.sections || [])
        .filter((s) => s.cards.some((c) => c.due || c.box <= 2 || c.flagged))
        .map((s) => s.secId);
      setSelectedCurrentSecIds(unknownSecIds);
      setFlashcardFilter('weak');
    };

    const renderHostSecCard = (sec: SnapshotSectionGroup) => {
      const checked = selectedCurrentSecIds.includes(sec.secId);
      const matchingCount = sec.cards.filter(cardMatchesFilter).length;
      const isRenaming = renamingSecId === sec.secId;
      const isEditing = editingSecId === sec.secId;

      return (
        <div
          key={sec.secId}
          className={`flex flex-col justify-between gap-2 rounded-xl border p-3 text-xs transition-colors ${
            isEditing
              ? 'border-[var(--e2)] bg-[color-mix(in_srgb,var(--e2)_9%,var(--card))]'
              : checked
              ? 'border-[var(--e3)] bg-[color-mix(in_srgb,var(--e3)_9%,var(--card))]'
              : 'border-[var(--line)] bg-[var(--card)]'
          }`}
        >
          <div className="flex items-start justify-between gap-2">
            <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-2">
              <input
                type="checkbox"
                checked={checked}
                className="mt-0.5"
                onChange={() =>
                  setSelectedCurrentSecIds((prev) =>
                    checked ? prev.filter((id) => id !== sec.secId) : [...prev, sec.secId]
                  )
                }
              />
              <span className="min-w-0 flex-1">
                {isRenaming ? (
                  <div
                    className="flex items-center gap-1"
                    onClick={(e) => e.preventDefault()}
                  >
                    <input
                      type="text"
                      autoFocus
                      value={renameSecDraft}
                      onChange={(e) => setRenameSecDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          handleRenameFlashcardSection(sec, renameSecDraft);
                        } else if (e.key === 'Escape') {
                          setRenamingSecId(null);
                        }
                      }}
                      className="sd-input py-1 text-xs"
                    />
                    <button
                      type="button"
                      onClick={() => handleRenameFlashcardSection(sec, renameSecDraft)}
                      className="sd-btn-pri p-1"
                      title="Save name"
                    >
                      <Check className="h-3 w-3" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setRenamingSecId(null)}
                      className="sd-btn p-1"
                      title="Cancel"
                    >
                      <X className="h-3 w-3" aria-hidden="true" />
                    </button>
                  </div>
                ) : (
                  <>
                    <span className="block truncate font-semibold text-[var(--ink)]">
                      {sec.secName}
                    </span>
                    {sec.topicName && sec.topicName !== sec.secName && (
                      <span className="block truncate text-[11px] text-[var(--mute)]">
                        {sec.topicName}
                      </span>
                    )}
                  </>
                )}
              </span>
            </label>

            <span
              className={`font-mono-num shrink-0 ${
                matchingCount === 0 ? 'text-[var(--bad)]' : 'text-[var(--mute)]'
              }`}
            >
              {matchingCount}
              {flashcardFilter !== 'all' ? `/${sec.cards.length}` : ''}
            </span>
          </div>

          {canEditWorkspace && !isRenaming && (
            <div className="flex items-center justify-end gap-1.5 border-t border-[var(--line)]/60 pt-1.5">
              <button
                type="button"
                onClick={() => {
                  setRenamingSecId(sec.secId);
                  setRenameSecDraft(sec.secName);
                }}
                className="cursor-pointer rounded px-1.5 py-0.5 text-[11px] font-semibold text-[var(--mute)] hover:bg-[var(--bg)] hover:text-[var(--ink)]"
                title="Rename deck"
              >
                Rename
              </button>
              <button
                type="button"
                onClick={() => {
                  setEditingSecId(isEditing ? null : sec.secId);
                  setEditingCardId(null);
                  setNewCardQ('');
                  setNewCardA('');
                }}
                className={`cursor-pointer rounded px-1.5 py-0.5 text-[11px] font-semibold ${
                  isEditing
                    ? 'bg-[var(--e2)] text-white'
                    : 'text-[var(--e3)] hover:bg-[var(--bg)]'
                }`}
              >
                {isEditing ? 'Close Editor' : 'Edit Cards'}
              </button>
            </div>
          )}
        </div>
      );
    };

    const subj = activeFlashcardSubjectGroup;
    const subjSecIds = subj ? subj.sections.map((s) => s.secId) : [];
    const allSubjSelected =
      subjSecIds.length > 0 && subjSecIds.every((id) => selectedCurrentSecIds.includes(id));
    const subjFolders = subj ? deckGroupsBySubject.get(subj.subjId) || [] : [];
    const folderedNames = new Set(subjFolders.flatMap((f) => f.sectionNames));
    const unfolderedSections = subj
      ? subj.sections.filter((s) => !folderedNames.has(s.secName))
      : [];

    return (
      <div className="space-y-3">
        {/* Filter chips + Expand/Collapse + Selection */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'all', label: `All cards (${snapshotFilterCounts.all})` },
                { id: 'due', label: `Due (${snapshotFilterCounts.due})` },
                { id: 'flagged', label: `Flagged (${snapshotFilterCounts.flagged})` },
                { id: 'weak', label: `Don't Know / Box 1–2 (${snapshotFilterCounts.weak})` },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setFlashcardFilter(opt.id)}
                className={`cursor-pointer rounded-lg border px-2.5 py-1 text-xs font-semibold transition-colors whitespace-nowrap ${
                  flashcardFilter === opt.id
                    ? 'border-[var(--e3)] bg-[color-mix(in_srgb,var(--e3)_12%,var(--bg))] text-[var(--e3)]'
                    : 'border-[var(--line)] bg-[var(--bg)] text-[var(--mute)] hover:text-[var(--ink)]'
                }`}
              >
                {opt.label}
              </button>
            ))}
            {snapshotFilterCounts.weak > 0 && (
              <button
                type="button"
                onClick={selectUnknownDecks}
                className="cursor-pointer rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-xs font-semibold text-amber-600 hover:bg-amber-500/20 dark:text-amber-400 whitespace-nowrap"
              >
                Pull Unknown Cards
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-3 text-xs font-semibold">
            <span className="font-mono-num text-[var(--mute)]">
              <strong className="text-[var(--ink)]">{selectedCurrentCards.length}</strong> Qs selected
            </span>
            {allQuizFolderKeys.length > 0 && (
              <>
                <button
                  type="button"
                  onClick={() => setExpandedQuizFolders(new Set(allQuizFolderKeys))}
                  className="cursor-pointer text-[var(--mute)] hover:text-[var(--ink)] hover:underline whitespace-nowrap"
                >
                  Expand folders
                </button>
                <button
                  type="button"
                  onClick={() => setExpandedQuizFolders(new Set())}
                  className="cursor-pointer text-[var(--mute)] hover:text-[var(--ink)] hover:underline whitespace-nowrap"
                >
                  Collapse folders
                </button>
              </>
            )}
            {subjSecIds.length > 0 && (
              <button
                type="button"
                onClick={() =>
                  setSelectedCurrentSecIds((prev) =>
                    Array.from(new Set([...prev, ...subjSecIds]))
                  )
                }
                className="cursor-pointer text-[var(--e3)] hover:underline whitespace-nowrap"
              >
                Select Subject
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setSelectedCurrentSecIds([]);
                setShowFlashcardMergeBar(false);
                setConfirmBulkDeleteFlashcards(false);
              }}
              className="cursor-pointer text-[var(--mute)] hover:underline whitespace-nowrap"
            >
              Clear
            </button>
          </div>
        </div>

        {/* Mass-Select Bulk Management Toolbar */}
        {canEditWorkspace && selectedCurrentSecIds.length > 0 && (
          <div className="rounded-xl border border-[var(--e3)]/40 bg-[color-mix(in_srgb,var(--e3)_7%,var(--bg))] p-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-[var(--ink)]">
                Mass Selection: <strong>{selectedCurrentSecIds.length}</strong> deck
                {selectedCurrentSecIds.length === 1 ? '' : 's'} ({selectedCurrentCards.length}{' '}
                matching cards)
              </span>
              <div className="flex flex-wrap items-center gap-2">
                {selectedCurrentSecIds.length >= 2 && (
                  <button
                    type="button"
                    onClick={() => {
                      const firstSec = allSectionLookup.get(selectedCurrentSecIds[0]);
                      setMergeFlashcardTargetName(firstSec ? `${firstSec.secName} (Merged)` : 'Merged Deck');
                      setShowFlashcardMergeBar((v) => !v);
                      setConfirmBulkDeleteFlashcards(false);
                    }}
                    className="sd-btn px-2.5 py-1 text-xs whitespace-nowrap"
                  >
                    <Merge className="h-3.5 w-3.5 text-[var(--e3)]" aria-hidden="true" />
                    <span>Merge Selected ({selectedCurrentSecIds.length})</span>
                  </button>
                )}

                {!confirmBulkDeleteFlashcards ? (
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmBulkDeleteFlashcards(true);
                      setShowFlashcardMergeBar(false);
                    }}
                    className="sd-btn px-2.5 py-1 text-xs text-[var(--bad)] whitespace-nowrap"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Delete Selected</span>
                  </button>
                ) : (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleBulkDeleteFlashcardSections(selectedCurrentSecIds)}
                      className="sd-btn border-[var(--bad)] bg-[var(--bad)] px-2.5 py-1 text-xs font-bold text-white whitespace-nowrap"
                    >
                      Confirm Delete ({selectedCurrentSecIds.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmBulkDeleteFlashcards(false)}
                      className="sd-btn px-2 py-1 text-xs"
                    >
                      Cancel
                    </button>
                  </div>
                )}
              </div>
            </div>

            {showFlashcardMergeBar && selectedCurrentSecIds.length >= 2 && (
              <div className="mt-2.5 flex flex-wrap items-center gap-2 border-t border-[var(--line)] pt-2.5">
                <input
                  type="text"
                  value={mergeFlashcardTargetName}
                  onChange={(e) => setMergeFlashcardTargetName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleMergeFlashcardSections(selectedCurrentSecIds, mergeFlashcardTargetName);
                    }
                  }}
                  placeholder="New merged deck name"
                  className="sd-input max-w-xs py-1.5 text-xs"
                />
                <button
                  type="button"
                  onClick={() =>
                    handleMergeFlashcardSections(selectedCurrentSecIds, mergeFlashcardTargetName)
                  }
                  className="sd-btn-pri px-3 py-1.5 text-xs whitespace-nowrap"
                >
                  <Check className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Confirm Merge</span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowFlashcardMergeBar(false)}
                  className="sd-btn px-2.5 py-1.5 text-xs"
                >
                  Cancel
                </button>
              </div>
            )}
          </div>
        )}

        {/* 2-Pane Subject Directory + Dedicated Subject Page */}
        <div className="grid items-start gap-5 lg:grid-cols-[220px_1fr]">
          <aside className="rounded-xl border border-[var(--line)] bg-[var(--card)] p-3">
            <div className="mb-2 px-1.5">
              <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--mute)]">
                Subjects
              </span>
            </div>
            <nav className="space-y-0.5" aria-label="Quiz flashcard subject directory">
              {snapshotSubjectGroups.map((item) => {
                const isActive = subj?.subjId === item.subjId;
                const selCount = item.sections.filter((s) =>
                  selectedCurrentSecIds.includes(s.secId)
                ).length;
                return (
                  <button
                    key={item.subjId}
                    type="button"
                    onClick={() => setActiveFlashcardSubjectId(item.subjId)}
                    className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors ${
                      isActive
                        ? 'bg-[var(--ink)] font-semibold text-[var(--bg)]'
                        : 'text-[var(--ink)] hover:bg-[var(--bg)]'
                    }`}
                  >
                    <span className="truncate">{item.subjName}</span>
                    <span
                      className={`font-mono-num shrink-0 text-[11px] ${
                        isActive ? 'text-[var(--bg)]/85' : 'text-[var(--mute)]'
                      }`}
                    >
                      {selCount > 0 ? `${selCount}/${item.sections.length}` : item.totalCards}
                    </span>
                  </button>
                );
              })}
            </nav>
          </aside>

          {/* Dedicated Page for Selected Subject Only */}
          <div className="min-w-0">
            {subj ? (
              <div className="rounded-xl border border-[var(--line)] bg-[var(--bg)] p-4">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--line)]/70 pb-2.5">
                  <div className="flex min-w-0 flex-wrap items-baseline gap-2">
                    <span className="font-display truncate text-sm font-bold text-[var(--ink)]">
                      {subj.subjName}
                    </span>
                    <span className="font-mono-num shrink-0 text-xs text-[var(--mute)]">
                      {subj.sections.length} deck{subj.sections.length === 1 ? '' : 's'} ·{' '}
                      {subj.totalCards} cards
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedCurrentSecIds((prev) =>
                        allSubjSelected
                          ? prev.filter((id) => !subjSecIds.includes(id))
                          : Array.from(new Set([...prev, ...subjSecIds]))
                      )
                    }
                    className="cursor-pointer text-xs font-semibold text-[var(--e3)] hover:underline whitespace-nowrap shrink-0"
                  >
                    {allSubjSelected ? 'Uncheck subject' : 'Select subject'}
                  </button>
                </div>

                <div className="mt-3 space-y-3">
                  {subjFolders.map((folder) => {
                    const folderSections = subj.sections.filter((s) =>
                      folder.sectionNames.includes(s.secName)
                    );
                    if (folderSections.length === 0) return null;
                    const folderSecIds = folderSections.map((s) => s.secId);
                    const selectedCount = folderSecIds.filter((id) =>
                      selectedCurrentSecIds.includes(id)
                    ).length;
                    const allFolderSelected =
                      folderSecIds.length > 0 && selectedCount === folderSecIds.length;
                    const totalMatching = folderSections.reduce(
                      (sum, s) => sum + s.cards.filter(cardMatchesFilter).length,
                      0
                    );
                    const totalInFolder = folderSections.reduce(
                      (sum, s) => sum + s.cards.length,
                      0
                    );
                    const folderKey = `folder:${folder.id}`;
                    const isOpen = expandedQuizFolders.has(folderKey);

                    return (
                      <div key={folder.id} className="border-t border-[var(--line)]/70 pt-2.5 first:border-t-0 first:pt-0">
                        <div className="flex flex-wrap items-center justify-between gap-2 pb-1.5">
                          <button
                            type="button"
                            onClick={() => toggleQuizFolder(folderKey)}
                            className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
                          >
                            {isOpen ? (
                              <ChevronDown className="h-4 w-4 shrink-0 text-[var(--mute)]" />
                            ) : (
                              <ChevronRight className="h-4 w-4 shrink-0 text-[var(--mute)]" />
                            )}
                            {isOpen ? (
                              <FolderOpen className="h-4 w-4 shrink-0 text-[var(--e3)]" />
                            ) : (
                              <Folder className="h-4 w-4 shrink-0 text-[var(--e3)]" />
                            )}
                            <span className="truncate text-xs font-bold text-[var(--ink)]">
                              {folder.name}
                            </span>
                            <span className="font-mono-num shrink-0 text-[11px] text-[var(--mute)]">
                              {folderSections.length} deck{folderSections.length === 1 ? '' : 's'}{' '}
                              · {totalMatching}
                              {flashcardFilter !== 'all' ? `/${totalInFolder}` : ''} cards
                            </span>
                          </button>

                          <label className="flex shrink-0 cursor-pointer items-center gap-1.5 text-xs font-semibold text-[var(--e3)]">
                            <input
                              type="checkbox"
                              checked={allFolderSelected}
                              onChange={() =>
                                setSelectedCurrentSecIds((prev) =>
                                  allFolderSelected
                                    ? prev.filter((id) => !folderSecIds.includes(id))
                                    : Array.from(new Set([...prev, ...folderSecIds]))
                                )
                              }
                            />
                            <span className="whitespace-nowrap">
                              {allFolderSelected
                                ? 'Folder Selected'
                                : selectedCount > 0
                                  ? `${selectedCount}/${folderSecIds.length} Decks`
                                  : 'Select Folder'}
                            </span>
                          </label>
                        </div>

                        {isOpen && (
                          <div className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                            {folderSections.map(renderHostSecCard)}
                          </div>
                        )}
                      </div>
                    );
                  })}

                  {unfolderedSections.length > 0 &&
                    (subjFolders.length > 0 ? (
                      (() => {
                        const otherKey = `other:${subj.subjId}`;
                        const isOpen = expandedQuizFolders.has(otherKey);
                        const otherIds = unfolderedSections.map((s) => s.secId);
                        const selectedCount = otherIds.filter((id) =>
                          selectedCurrentSecIds.includes(id)
                        ).length;
                        const allOtherSelected =
                          otherIds.length > 0 && selectedCount === otherIds.length;
                        const totalMatching = unfolderedSections.reduce(
                          (sum, s) => sum + s.cards.filter(cardMatchesFilter).length,
                          0
                        );
                        const totalInOther = unfolderedSections.reduce(
                          (sum, s) => sum + s.cards.length,
                          0
                        );

                        return (
                          <div className="border-t border-[var(--line)]/70 pt-2.5">
                            <div className="flex flex-wrap items-center justify-between gap-2 pb-1.5">
                              <button
                                type="button"
                                onClick={() => toggleQuizFolder(otherKey)}
                                className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
                              >
                                {isOpen ? (
                                  <ChevronDown className="h-4 w-4 shrink-0 text-[var(--mute)]" />
                                ) : (
                                  <ChevronRight className="h-4 w-4 shrink-0 text-[var(--mute)]" />
                                )}
                                <Layers className="h-4 w-4 shrink-0 text-[var(--mute)]" />
                                <span className="truncate text-xs font-bold text-[var(--ink)]">
                                  Other Decks
                                </span>
                                <span className="font-mono-num shrink-0 text-[11px] text-[var(--mute)]">
                                  {unfolderedSections.length} deck
                                  {unfolderedSections.length === 1 ? '' : 's'} · {totalMatching}
                                  {flashcardFilter !== 'all' ? `/${totalInOther}` : ''} cards
                                </span>
                              </button>

                              <label className="flex shrink-0 cursor-pointer items-center gap-1.5 text-xs font-semibold text-[var(--e3)]">
                                <input
                                  type="checkbox"
                                  checked={allOtherSelected}
                                  onChange={() =>
                                    setSelectedCurrentSecIds((prev) =>
                                      allOtherSelected
                                        ? prev.filter((id) => !otherIds.includes(id))
                                        : Array.from(new Set([...prev, ...otherIds]))
                                    )
                                  }
                                />
                                <span className="whitespace-nowrap">
                                  {allOtherSelected
                                    ? 'All Selected'
                                    : selectedCount > 0
                                      ? `${selectedCount}/${otherIds.length} Decks`
                                      : 'Select All'}
                                </span>
                              </label>
                            </div>

                            {isOpen && (
                              <div className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                                {unfolderedSections.map(renderHostSecCard)}
                              </div>
                            )}
                          </div>
                        );
                      })()
                    ) : (
                      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                        {unfolderedSections.map(renderHostSecCard)}
                      </div>
                    ))}
                </div>
              </div>
            ) : (
              <div className="rounded-xl border border-dashed border-[var(--line)] bg-[var(--bg)] p-6 text-center text-xs text-[var(--mute)]">
                Select a subject on the left to browse its flashcard decks.
              </div>
            )}
          </div>
        </div>

        {/* Inline Flashcard Section Card Editor */}
        {canEditWorkspace && editingSectionObj && (
          <div className="rounded-2xl border border-[var(--e2)]/50 bg-[var(--bg)] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--line)] pb-2.5">
              <div>
                <div className="text-[11px] font-bold uppercase tracking-wider text-[var(--e2)]">
                  Editing Flashcards · {editingSectionObj.subjName}
                </div>
                <h3 className="font-display text-base font-bold text-[var(--ink)]">
                  {editingSectionObj.secName} ({editingSectionObj.cards.length} cards)
                </h3>
              </div>
              <button
                type="button"
                onClick={() => {
                  setEditingSecId(null);
                  setEditingCardId(null);
                }}
                className="sd-btn px-2.5 py-1 text-xs"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Done Editing</span>
              </button>
            </div>

            {/* Add New Card */}
            <div className="grid gap-2 rounded-xl border border-[var(--line)] bg-[var(--card)] p-3 sm:grid-cols-12">
              <input
                type="text"
                value={newCardQ}
                onChange={(e) => setNewCardQ(e.target.value)}
                placeholder="New question / front…"
                className="sd-input py-1.5 text-xs sm:col-span-5"
              />
              <input
                type="text"
                value={newCardA}
                onChange={(e) => setNewCardA(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleAddFlashcardToSection(editingSectionObj, newCardQ, newCardA);
                  }
                }}
                placeholder="New answer / back…"
                className="sd-input py-1.5 text-xs sm:col-span-5"
              />
              <button
                type="button"
                disabled={!newCardQ.trim() || !newCardA.trim()}
                onClick={() => handleAddFlashcardToSection(editingSectionObj, newCardQ, newCardA)}
                className="sd-btn-pri py-1.5 text-xs sm:col-span-2 disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Add Card</span>
              </button>
            </div>

            {/* Cards List */}
            <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
              {editingSectionObj.cards.map((fc, idx) => {
                const isEditingRow = editingCardId === fc.id;
                return (
                  <div
                    key={fc.id}
                    className="rounded-xl border border-[var(--line)] bg-[var(--card)] p-2.5 text-xs"
                  >
                    {isEditingRow ? (
                      <div className="grid gap-2 sm:grid-cols-12">
                        <input
                          type="text"
                          value={editCardQ}
                          onChange={(e) => setEditCardQ(e.target.value)}
                          className="sd-input py-1 text-xs sm:col-span-5"
                          placeholder="Question"
                        />
                        <input
                          type="text"
                          value={editCardA}
                          onChange={(e) => setEditCardA(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              handleUpdateFlashcardItem(fc.id, editCardQ, editCardA);
                            }
                          }}
                          className="sd-input py-1 text-xs sm:col-span-5"
                          placeholder="Answer"
                        />
                        <div className="flex items-center gap-1 sm:col-span-2">
                          <button
                            type="button"
                            onClick={() => handleUpdateFlashcardItem(fc.id, editCardQ, editCardA)}
                            className="sd-btn-pri flex-1 py-1 text-xs"
                          >
                            Save
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingCardId(null)}
                            className="sd-btn px-2 py-1 text-xs"
                          >
                            <X className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="font-semibold text-[var(--ink)]">
                            <span className="font-mono-num mr-1.5 text-[var(--mute)]">
                              {idx + 1}.
                            </span>
                            {fc.q}
                          </div>
                          <div className="text-[var(--ok)]">→ {fc.a}</div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <span className="font-mono-num rounded bg-[var(--bg)] px-1.5 py-0.5 text-[10px] text-[var(--mute)]">
                            Box {fc.box}
                          </span>
                          <button
                            type="button"
                            onClick={() => handleToggleFlashcardFlag(fc.id)}
                            title={fc.flagged ? 'Unflag card' : 'Flag card'}
                            className={`sd-btn p-1 ${
                              fc.flagged ? 'text-amber-500' : 'text-[var(--mute)]'
                            }`}
                          >
                            <Star
                              className={`h-3.5 w-3.5 ${fc.flagged ? 'fill-current' : ''}`}
                              aria-hidden="true"
                            />
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingCardId(fc.id);
                              setEditCardQ(fc.q);
                              setEditCardA(fc.a);
                            }}
                            className="sd-btn p-1 text-[var(--ink)]"
                            title="Edit card"
                          >
                            <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteFlashcardItem(fc.id)}
                            className="sd-btn p-1 text-[var(--bad)]"
                            title="Delete card"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    );
  };

  // ============================================================================
  // PRE-GAME VIEW: Flashcards | Multiple Choice | Join Code
  // ============================================================================
  return (
    <div className="h-full overflow-y-auto bg-[var(--bg)]">
      <div className="mx-auto max-w-6xl space-y-5 px-4 py-6 sm:px-6">
        {/* Header & Mode Switch */}
        <div className="sd-card flex flex-wrap items-center justify-between gap-4 p-5">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[var(--e3)]">
              <Gamepad2 className="h-4 w-4" aria-hidden="true" />
              <span>
                Multiplayer Arena ·{' '}
                {byokConfig
                  ? `${
                      byokConfig.provider === 'gemini'
                        ? 'Gemini'
                        : byokConfig.provider === 'grok'
                        ? 'Grok'
                        : 'Custom'
                    } AI Grading`
                  : 'Exact / Offline Grading'}
              </span>
              {!embedded && (
                <button
                  type="button"
                  onClick={() => setByokModalOpen(true)}
                  className="sd-btn ml-1 inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold normal-case tracking-normal"
                >
                  <KeyRound className="h-3 w-3 text-[var(--e3)]" aria-hidden="true" />
                  <span>{byokConfig ? 'API Key Ready' : 'Import API Key'}</span>
                </button>
              )}
            </div>
            <h1 className="font-display mt-1 text-2xl font-extrabold tracking-tight text-[var(--ink)]">
              {embedded ? 'Live Arena' : 'Live Quiz'}
            </h1>
            <p className="mt-1 max-w-2xl text-xs text-[var(--mute)]">
              {embedded
                ? 'Pick any MCQ or Flashcards deck from your active subject, choose Classic Quiz or Monster Brawl, and invite friends with a 4-letter code.'
                : 'Launch from Flashcards or Multiple Choice sets, invite friends with a 4-letter code, and auto-master cards as you play.'}
            </p>
          </div>

          {embedded ? (
            <div className="sd-seg shrink-0 flex flex-wrap gap-1">
              <button
                type="button"
                aria-pressed={subTab !== 'join'}
                onClick={() => setSubTab('flashcards')}
                className="sd-seg-btn whitespace-nowrap shrink-0"
              >
                Host Match
              </button>
              <button
                type="button"
                aria-pressed={subTab === 'join'}
                onClick={() => setSubTab('join')}
                className="sd-seg-btn whitespace-nowrap shrink-0"
              >
                Join Room
              </button>
            </div>
          ) : (
            <div className="sd-seg shrink-0 flex flex-wrap gap-1">
              <button
                type="button"
                aria-pressed={subTab === 'flashcards'}
                onClick={() => setSubTab('flashcards')}
                className="sd-seg-btn whitespace-nowrap shrink-0"
              >
                Flashcards
              </button>
              <button
                type="button"
                aria-pressed={subTab === 'multiple-choice'}
                onClick={() => {
                  setSubTab('multiple-choice');
                  setQuestionFormat('mcq');
                }}
                className="sd-seg-btn whitespace-nowrap shrink-0"
              >
                Multiple Choice
              </button>
              <button
                type="button"
                aria-pressed={subTab === 'join'}
                onClick={() => setSubTab('join')}
                className="sd-seg-btn whitespace-nowrap shrink-0"
              >
                Join Code
              </button>
            </div>
          )}
        </div>

        {errorMsg && (
          <div
            role="alert"
            className="sd-card flex items-center justify-between gap-3 border-[var(--bad)] bg-[color-mix(in_srgb,var(--bad)_9%,var(--card))] p-3.5 text-sm font-medium text-[var(--bad)]"
          >
            <span>{errorMsg}</span>
            <button
              type="button"
              onClick={() => setErrorMsg(null)}
              className="sd-btn p-1 text-xs"
              aria-label="Dismiss error"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        )}

        {infoMsg && (
          <div
            role="status"
            className="sd-card flex flex-wrap items-center justify-between gap-3 border-[var(--ok)] bg-[color-mix(in_srgb,var(--ok)_9%,var(--card))] p-3.5 text-sm"
          >
            <span className="font-medium text-[var(--ink)]">{infoMsg}</span>
            <button
              type="button"
              onClick={() => setInfoMsg(null)}
              className="sd-btn p-1 text-xs"
              aria-label="Dismiss notice"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        )}

        {/* EMBEDDED UNIFIED HOST MATCH VIEW */}
        {embedded && subTab !== 'join' && (
          <form onSubmit={(e) => void handleCreateRoom(e)} className="space-y-5">
            <div className="sd-card space-y-4 p-5">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--line)] pb-3">
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    aria-label="Active subject"
                    value={embeddedActiveSubjectName}
                    onChange={(e) => {
                      const nextName = e.target.value;
                      setActiveMcqSubjectFilter(nextName);
                      const wsMatch = workspace?.subjects.find(
                        (s) => s.name.trim().toLowerCase() === nextName.trim().toLowerCase()
                      );
                      if (wsMatch) {
                        setActiveFlashcardSubjectId(wsMatch.id);
                        onSelectSubjectId?.(wsMatch.id);
                      } else {
                        const fcMatch = snapshotSubjectGroups.find(
                          (g) => g.subjName.trim().toLowerCase() === nextName.trim().toLowerCase()
                        );
                        setActiveFlashcardSubjectId(fcMatch?.subjId || '');
                      }
                      setSelectedMcqDeckIds([]);
                      setSelectedCurrentSecIds([]);
                    }}
                    className="sd-input w-auto max-w-[220px] py-1.5 text-xs font-bold"
                  >
                    {embeddedSubjectList.map((s) => (
                      <option key={s.id} value={s.name}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                  <div className="flex flex-wrap items-center gap-1">
                    {(
                      [
                        { id: 'all', label: 'All' },
                        { id: 'due', label: 'Due' },
                        { id: 'flagged', label: 'Flagged' },
                        { id: 'weak', label: 'Weak' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setFlashcardFilter(opt.id)}
                        className={`cursor-pointer rounded-lg border px-2.5 py-1 text-xs font-semibold transition-colors whitespace-nowrap ${
                          flashcardFilter === opt.id
                            ? 'border-[var(--e3)] bg-[color-mix(in_srgb,var(--e3)_12%,var(--bg))] text-[var(--e3)]'
                            : 'border-[var(--line)] bg-[var(--bg)] text-[var(--mute)] hover:text-[var(--ink)]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {onUpdateWorkspace && (
                    <button
                      type="button"
                      onClick={() => setShowCreateLiveFolder((v) => !v)}
                      className="sd-btn px-2.5 py-1.5 text-xs font-semibold whitespace-nowrap"
                    >
                      <FolderPlus className="h-3.5 w-3.5 text-[var(--e3)]" aria-hidden="true" />
                      <span>+ Folder</span>
                    </button>
                  )}
                  {embeddedAllFolderKeys.length > 0 && (
                    <>
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedQuizFolders((prev) => {
                            const next = new Set(prev);
                            embeddedAllFolderKeys.forEach((k) => next.add(k));
                            return next;
                          })
                        }
                        className="sd-btn px-2.5 py-1.5 text-xs font-semibold whitespace-nowrap"
                      >
                        <ChevronsUpDown className="h-3.5 w-3.5 text-[var(--mute)]" aria-hidden="true" />
                        <span>Expand all</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setExpandedQuizFolders(new Set())}
                        className="sd-btn px-2.5 py-1.5 text-xs font-semibold whitespace-nowrap"
                      >
                        <ChevronsDownUp className="h-3.5 w-3.5 text-[var(--mute)]" aria-hidden="true" />
                        <span>Collapse all</span>
                      </button>
                    </>
                  )}
                  {onOpenDecks && (
                    <button
                      type="button"
                      onClick={onOpenDecks}
                      className="sd-btn px-3 py-1.5 text-xs font-semibold text-[var(--e3)] whitespace-nowrap"
                    >
                      <span>Manage in Decks →</span>
                    </button>
                  )}
                </div>
              </div>

              {showCreateLiveFolder && onUpdateWorkspace && (
                <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--e3)]/40 bg-[var(--bg)] p-3">
                  <input
                    type="text"
                    autoFocus
                    value={newLiveFolderName}
                    onChange={(e) => setNewLiveFolderName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleCreateLiveFolder(newLiveFolderName);
                      } else if (e.key === 'Escape') {
                        setShowCreateLiveFolder(false);
                      }
                    }}
                    placeholder={`New folder in ${embeddedActiveSubjectName}…`}
                    className="sd-input min-w-[200px] flex-1 py-1.5 text-xs"
                  />
                  <button
                    type="button"
                    disabled={!newLiveFolderName.trim()}
                    onClick={() => handleCreateLiveFolder(newLiveFolderName)}
                    className="sd-btn-pri px-3 py-1.5 text-xs whitespace-nowrap disabled:opacity-50"
                  >
                    Create Folder
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowCreateLiveFolder(false)}
                    className="sd-btn px-2.5 py-1.5 text-xs"
                  >
                    Cancel
                  </button>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-mono-num text-[var(--mute)] tabular-nums">
                  <strong className="text-[var(--ink)]">{embeddedSelectedQuestionCount}</strong> Qs selected
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  {embeddedWeakCount > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        const fcIds = embeddedUnifiedDecks
                          .filter((d) => d.fcSec && d.fcSec.cards.some((c) => c.box <= 2 || c.due || c.flagged))
                          .map((d) => d.fcSec!.secId);
                        setSelectedMcqDeckIds([]);
                        setSelectedCurrentSecIds(fcIds);
                        setFlashcardFilter('weak');
                      }}
                      className="cursor-pointer font-semibold text-[var(--e2)] hover:underline whitespace-nowrap"
                    >
                      Pull Weak ({embeddedWeakCount})
                    </button>
                  )}
                  {embeddedUnifiedDecks.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        const mcqIds = embeddedUnifiedDecks
                          .filter((d) => d.mcqDeck)
                          .map((d) => d.mcqDeck!.id);
                        const fcOnlyIds = embeddedUnifiedDecks
                          .filter((d) => !d.mcqDeck && d.fcSec)
                          .map((d) => d.fcSec!.secId);
                        setSelectedMcqDeckIds(mcqIds);
                        setSelectedCurrentSecIds(fcOnlyIds);
                      }}
                      className="cursor-pointer font-semibold text-[var(--e3)] hover:underline whitespace-nowrap"
                    >
                      Select All
                    </button>
                  )}
                  {(selectedMcqDeckIds.length > 0 || selectedCurrentSecIds.length > 0) && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedMcqDeckIds([]);
                        setSelectedCurrentSecIds([]);
                      }}
                      className="cursor-pointer font-semibold text-[var(--mute)] hover:underline whitespace-nowrap"
                    >
                      Clear
                    </button>
                  )}
                </div>
              </div>

              {embeddedUnifiedDecks.length === 0 && embeddedFolderBundles.folders.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[var(--line)] bg-[var(--bg)] p-6 text-center text-xs text-[var(--mute)]">
                  No MCQ or Flashcards decks in <strong>{embeddedActiveSubjectName}</strong> yet.
                  {onOpenDecks && (
                    <div className="mt-3">
                      <button type="button" onClick={onOpenDecks} className="sd-btn-pri px-4 py-1.5 text-xs">
                        Create a Deck in Decks Hub
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                (() => {
                  const toggleEmbeddedDeck = (item: (typeof embeddedUnifiedDecks)[number]) => {
                    if (item.selected) {
                      if (item.mcqDeck) {
                        setSelectedMcqDeckIds((prev) =>
                          prev.filter((id) => id !== item.mcqDeck!.id)
                        );
                      }
                      if (item.fcSec) {
                        setSelectedCurrentSecIds((prev) =>
                          prev.filter((id) => id !== item.fcSec!.secId)
                        );
                      }
                    } else if (item.mcqDeck) {
                      setSelectedMcqDeckIds((prev) =>
                        Array.from(new Set([...prev, item.mcqDeck!.id]))
                      );
                    } else if (item.fcSec) {
                      setSelectedCurrentSecIds((prev) =>
                        Array.from(new Set([...prev, item.fcSec!.secId]))
                      );
                    }
                  };

                  const toggleEmbeddedDeckList = (
                    list: typeof embeddedUnifiedDecks,
                    selectAll: boolean
                  ) => {
                    const mcqIds = list.filter((d) => d.mcqDeck).map((d) => d.mcqDeck!.id);
                    const fcOnlyIds = list
                      .filter((d) => !d.mcqDeck && d.fcSec)
                      .map((d) => d.fcSec!.secId);
                    const allFcIds = list.filter((d) => d.fcSec).map((d) => d.fcSec!.secId);

                    if (selectAll) {
                      setSelectedMcqDeckIds((prev) => Array.from(new Set([...prev, ...mcqIds])));
                      setSelectedCurrentSecIds((prev) => Array.from(new Set([...prev, ...fcOnlyIds])));
                    } else {
                      const mcqSet = new Set(mcqIds);
                      const fcSet = new Set(allFcIds);
                      setSelectedMcqDeckIds((prev) => prev.filter((id) => !mcqSet.has(id)));
                      setSelectedCurrentSecIds((prev) => prev.filter((id) => !fcSet.has(id)));
                    }
                  };

                  const renderEmbeddedDeckTile = (
                    item: (typeof embeddedUnifiedDecks)[number],
                    currentFolderId: string
                  ) => {
                    const countLabel = item.mcqDeck
                      ? `${item.mcqDeck.cardCount} Qs`
                      : `${item.matchingFcCount}${
                          flashcardFilter !== 'all' ? `/${item.totalFcCount}` : ''
                        } cards`;
                    const sourceLabel = item.mcqDeck
                      ? item.fcSec
                        ? 'MCQ + Flashcards'
                        : 'MCQ Quiz'
                      : 'Flashcards (auto-MCQ)';

                    return (
                      <div
                        key={item.key}
                        className={`flex flex-col justify-between gap-2 rounded-xl border p-3 text-xs transition-colors ${
                          item.selected
                            ? 'border-[var(--e3)] bg-[color-mix(in_srgb,var(--e3)_9%,var(--card))]'
                            : 'border-[var(--line)] bg-[var(--bg)] hover:border-[var(--mute)]'
                        }`}
                      >
                        <label className="flex cursor-pointer items-start justify-between gap-2.5">
                          <span className="flex min-w-0 items-start gap-2.5">
                            <input
                              type="checkbox"
                              checked={item.selected}
                              className="mt-0.5"
                              onChange={() => toggleEmbeddedDeck(item)}
                            />
                            <span className="min-w-0">
                              <span className="block truncate font-bold text-[var(--ink)]">
                                {item.title}
                              </span>
                              <span className="mt-0.5 block text-[11px] text-[var(--mute)]">
                                {sourceLabel}
                              </span>
                            </span>
                          </span>
                          <span className="font-mono-num shrink-0 font-semibold text-[var(--mute)] tabular-nums">
                            {countLabel}
                          </span>
                        </label>
                        {onUpdateWorkspace && embeddedFolderBundles.folders.length > 0 && (
                          <div className="flex justify-end border-t border-[var(--line)]/50 pt-1.5">
                            <select
                              aria-label={`Move ${item.title} to folder`}
                              value={currentFolderId}
                              onChange={(e) =>
                                handleAssignLiveDeckFolder(
                                  {
                                    subjectName: embeddedActiveSubjectName,
                                    title: item.title,
                                    mcqDeckId: item.mcqDeck?.id,
                                  },
                                  e.target.value
                                )
                              }
                              className="rounded border border-[var(--line)] bg-[var(--card)] px-1.5 py-0.5 text-[11px] text-[var(--mute)] outline-none hover:text-[var(--ink)]"
                            >
                              <option value="">Other Decks (No Folder)</option>
                              {embeddedFolderBundles.folders.map((f) => (
                                <option key={f.id} value={f.id}>
                                  Folder: {f.name}
                                </option>
                              ))}
                            </select>
                          </div>
                        )}
                      </div>
                    );
                  };

                  return (
                    <div className="space-y-3">
                      {embeddedFolderBundles.folders.map((folder) => {
                        const fKey = `emb:${folder.id}`;
                        const isOpen = expandedQuizFolders.has(fKey);
                        const selectedCnt = folder.decks.filter((d) => d.selected).length;
                        const allSelected =
                          folder.decks.length > 0 && selectedCnt === folder.decks.length;
                        const totalQs = folder.decks.reduce(
                          (sum, d) => sum + (d.mcqDeck ? d.mcqDeck.cardCount : d.matchingFcCount),
                          0
                        );

                        return (
                          <div
                            key={folder.id}
                            className={`overflow-hidden rounded-xl border transition-colors ${
                              allSelected
                                ? 'border-[var(--e3)] bg-[color-mix(in_srgb,var(--e3)_5%,var(--bg))]'
                                : 'border-[var(--line)] bg-[var(--bg)]'
                            }`}
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5">
                              <button
                                type="button"
                                onClick={() => toggleQuizFolder(fKey)}
                                className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
                              >
                                {isOpen ? (
                                  <ChevronDown className="h-4 w-4 shrink-0 text-[var(--mute)]" />
                                ) : (
                                  <ChevronRight className="h-4 w-4 shrink-0 text-[var(--mute)]" />
                                )}
                                {isOpen ? (
                                  <FolderOpen className="h-4 w-4 shrink-0 text-[var(--e3)]" />
                                ) : (
                                  <Folder className="h-4 w-4 shrink-0 text-[var(--e3)]" />
                                )}
                                <span className="truncate text-xs font-bold text-[var(--ink)]">
                                  {folder.name}
                                </span>
                                <span className="font-mono-num shrink-0 text-[11px] text-[var(--mute)] tabular-nums">
                                  {folder.decks.length} deck{folder.decks.length === 1 ? '' : 's'} · {totalQs} Qs
                                </span>
                              </button>

                              {folder.decks.length > 0 && (
                                <label className="flex shrink-0 cursor-pointer items-center gap-1.5 text-xs font-semibold text-[var(--e3)]">
                                  <input
                                    type="checkbox"
                                    checked={allSelected}
                                    onChange={() => toggleEmbeddedDeckList(folder.decks, !allSelected)}
                                  />
                                  <span className="whitespace-nowrap">
                                    {allSelected
                                      ? 'Folder Selected'
                                      : selectedCnt > 0
                                      ? `${selectedCnt}/${folder.decks.length}`
                                      : 'Select Folder'}
                                  </span>
                                </label>
                              )}
                            </div>

                            {isOpen && (
                              <div className="border-t border-[var(--line)] bg-[var(--card)] p-3">
                                {folder.decks.length === 0 ? (
                                  <div className="py-3 text-center text-xs text-[var(--mute)]">
                                    Empty folder — move a deck here using its folder selector.
                                  </div>
                                ) : (
                                  <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                                    {folder.decks.map((item) => renderEmbeddedDeckTile(item, folder.id))}
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}

                      {embeddedFolderBundles.unfoldered.length > 0 &&
                        (embeddedFolderBundles.folders.length > 0 ? (
                          <div className="overflow-hidden rounded-xl border border-[var(--line)] bg-[var(--bg)]">
                            <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5">
                              <button
                                type="button"
                                onClick={() => toggleQuizFolder('emb_other')}
                                className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
                              >
                                {expandedQuizFolders.has('emb_other') ? (
                                  <ChevronDown className="h-4 w-4 shrink-0 text-[var(--mute)]" />
                                ) : (
                                  <ChevronRight className="h-4 w-4 shrink-0 text-[var(--mute)]" />
                                )}
                                <Layers className="h-4 w-4 shrink-0 text-[var(--mute)]" />
                                <span className="truncate text-xs font-bold text-[var(--ink)]">
                                  Other Decks ({embeddedFolderBundles.unfoldered.length})
                                </span>
                              </button>
                              <label className="flex shrink-0 cursor-pointer items-center gap-1.5 text-xs font-semibold text-[var(--e3)]">
                                <input
                                  type="checkbox"
                                  checked={embeddedFolderBundles.unfoldered.every((d) => d.selected)}
                                  onChange={() => {
                                    const allSel = embeddedFolderBundles.unfoldered.every(
                                      (d) => d.selected
                                    );
                                    toggleEmbeddedDeckList(
                                      embeddedFolderBundles.unfoldered,
                                      !allSel
                                    );
                                  }}
                                />
                                <span>Select All</span>
                              </label>
                            </div>
                            {expandedQuizFolders.has('emb_other') && (
                              <div className="border-t border-[var(--line)] bg-[var(--card)] p-3">
                                <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                                  {embeddedFolderBundles.unfoldered.map((item) =>
                                    renderEmbeddedDeckTile(item, '')
                                  )}
                                </div>
                              </div>
                            )}
                          </div>
                        ) : (
                          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                            {embeddedFolderBundles.unfoldered.map((item) =>
                              renderEmbeddedDeckTile(item, '')
                            )}
                          </div>
                        ))}
                    </div>
                  );
                })()
              )}
            </div>

            <div className="sd-card space-y-5 p-5">
              {renderGameModeSettings(true)}

              <div className="grid gap-4 sm:grid-cols-3">
                <label className="block text-xs font-semibold text-[var(--mute)]">
                  Lobby Title (Optional)
                  <input
                    type="text"
                    maxLength={60}
                    value={currentQuizTitle}
                    onChange={(e) => setCurrentQuizTitle(e.target.value)}
                    placeholder={`${embeddedActiveSubjectName} Live Match`}
                    className="sd-input mt-1 text-sm"
                  />
                </label>

                <label className="block text-xs font-semibold text-[var(--mute)]">
                  Your Host Nickname *
                  <input
                    type="text"
                    maxLength={24}
                    value={hostNickname}
                    onChange={(e) => setHostNickname(e.target.value)}
                    placeholder="Enter nickname"
                    className="sd-input mt-1 text-sm"
                  />
                </label>

                <div>
                  <div className="text-xs font-semibold text-[var(--mute)]">Round Timer</div>
                  <div className="mt-1 grid grid-cols-3 gap-2">
                    {([15, 20, 30] as const).map((sec) => (
                      <button
                        key={sec}
                        type="button"
                        onClick={() => setTimerSeconds(sec)}
                        className={`font-mono-num cursor-pointer rounded-lg border py-2 text-sm font-bold transition-colors ${
                          timerSeconds === sec
                            ? 'border-[var(--ink)] bg-[var(--ink)] text-[var(--bg)]'
                            : 'border-[var(--line)] bg-[var(--bg)] text-[var(--ink)] hover:border-[var(--mute)]'
                        }`}
                      >
                        {sec}s
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--line)] pt-4">
                <span className="font-mono-num text-xs text-[var(--mute)] tabular-nums">
                  {embeddedSelectedQuestionCount} question{embeddedSelectedQuestionCount === 1 ? '' : 's'} ready · Always shuffled
                </span>
                <button
                  type="submit"
                  disabled={creatingRoom || embeddedSelectedQuestionCount === 0}
                  className="sd-btn-pri px-5 py-2.5 text-sm whitespace-nowrap disabled:opacity-50"
                >
                  {creatingRoom ? (
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  ) : gameMode === 'monster-brawl' ? (
                    <Swords className="h-4 w-4" aria-hidden="true" />
                  ) : (
                    <Play className="h-4 w-4" aria-hidden="true" />
                  )}
                  <span>
                    {creatingRoom
                      ? gameMode === 'monster-brawl'
                        ? 'Launching Monster Brawl…'
                        : 'Creating Lobby…'
                      : gameMode === 'monster-brawl'
                      ? `Launch Monster Brawl (${embeddedSelectedQuestionCount} Qs)`
                      : `Create Lobby (${embeddedSelectedQuestionCount} Qs)`}
                  </span>
                </button>
              </div>
            </div>
          </form>
        )}

        {/* TAB 1: FLASHCARDS */}
        {!embedded && subTab === 'flashcards' && (
          <form onSubmit={(e) => void handleCreateRoom(e)} className="sd-card space-y-5 p-6">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="font-display text-lg font-bold text-[var(--ink)]">
                  Flashcards Arena &amp; Deck Manager
                </h2>
                <p className="mt-0.5 text-xs text-[var(--mute)]">
                  Always shuffles on start. Pull unknown Box 1–2 or due cards, edit/rename/merge
                  decks inline, and every correct answer marks the card &ldquo;Good&rdquo; (+1 Box).
                </p>
              </div>
              <button
                type="button"
                onClick={() => onRequestDecks()}
                className="sd-btn px-2.5 py-1.5 text-xs whitespace-nowrap shrink-0"
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Refresh Cards</span>
              </button>
            </div>

            {renderGameModeSettings(true)}

            {validSnapshotCards.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[var(--line)] bg-[var(--bg)] p-6 text-center text-sm text-[var(--mute)]">
                You don&apos;t have any flashcards in StudyWeb yet. Add cards in the Flashcards tab,
                copy from Community, or switch to the Multiple Choice tab to build a custom quiz set.
                <div className="mt-3 flex flex-wrap justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => onRequestDecks()}
                    className="sd-btn px-3.5 py-2 text-xs"
                  >
                    <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Check Again</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setSubTab('multiple-choice');
                      setQuestionFormat('mcq');
                    }}
                    className="sd-btn-pri px-4 py-2 text-xs"
                  >
                    Switch to Multiple Choice
                  </button>
                </div>
              </div>
            ) : (
              <>
                <div className="grid gap-4 sm:grid-cols-3">
                  <label className="block text-xs font-semibold text-[var(--mute)]">
                    Lobby Title (Optional)
                    <input
                      type="text"
                      maxLength={60}
                      value={currentQuizTitle}
                      onChange={(e) => setCurrentQuizTitle(e.target.value)}
                      placeholder={derivedCurrentQuizTitle}
                      className="sd-input mt-1 text-sm"
                    />
                  </label>

                  <label className="block text-xs font-semibold text-[var(--mute)]">
                    Your Host Nickname *
                    <input
                      type="text"
                      maxLength={24}
                      value={hostNickname}
                      onChange={(e) => setHostNickname(e.target.value)}
                      placeholder="Enter nickname"
                      className="sd-input mt-1 text-sm"
                    />
                  </label>

                  <div>
                    <div className="text-xs font-semibold text-[var(--mute)]">Round Timer</div>
                    <div className="mt-1 grid grid-cols-3 gap-2">
                      {([15, 20, 30] as const).map((sec) => (
                        <button
                          key={sec}
                          type="button"
                          onClick={() => setTimerSeconds(sec)}
                          className={`font-mono-num cursor-pointer rounded-lg border py-2 text-sm font-bold transition-colors ${
                            timerSeconds === sec
                              ? 'border-[var(--ink)] bg-[var(--ink)] text-[var(--bg)]'
                              : 'border-[var(--line)] bg-[var(--bg)] text-[var(--ink)] hover:border-[var(--mute)]'
                          }`}
                        >
                          {sec}s
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {renderFlashcardsPickerAndManager()}

                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--line)] pt-4">
                  <span className="text-xs text-[var(--mute)]">
                    {selectedCurrentCards.length} shuffled card
                    {selectedCurrentCards.length === 1 ? '' : 's'} ready · Correct answers level up
                    StudyWeb flashcards automatically
                  </span>
                  <button
                    type="submit"
                    disabled={creatingRoom || selectedCurrentCards.length === 0}
                    className="sd-btn-pri px-5 py-2.5 text-sm whitespace-nowrap disabled:opacity-50"
                  >
                    {creatingRoom ? (
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    ) : gameMode === 'monster-brawl' ? (
                      <Swords className="h-4 w-4" aria-hidden="true" />
                    ) : (
                      <Play className="h-4 w-4" aria-hidden="true" />
                    )}
                    <span>
                      {creatingRoom
                        ? gameMode === 'monster-brawl'
                          ? 'Launching Monster Brawl…'
                          : 'Creating Lobby…'
                        : gameMode === 'monster-brawl'
                        ? `Launch Monster Brawl (${selectedCurrentCards.length} Qs)`
                        : `Create Lobby (${selectedCurrentCards.length} Qs)`}
                    </span>
                  </button>
                </div>
              </>
            )}
          </form>
        )}

        {/* TAB 2: MULTIPLE CHOICE */}
        {!embedded && subTab === 'multiple-choice' && (
          <div className="space-y-5">
            {/* Source Switcher: Custom MCQ Sets vs Auto-MCQ from Flashcards */}
            <div className="sd-card flex flex-wrap items-center justify-between gap-3 p-4">
              <div>
                <h2 className="font-display text-base font-bold text-[var(--ink)]">
                  Multiple Choice Question Source
                </h2>
                <p className="text-xs text-[var(--mute)]">
                  Create, edit, merge, or organize 4-option MCQ sets by Subject, or auto-generate from Flashcards.
                </p>
              </div>
              <div className="sd-seg shrink-0">
                <button
                  type="button"
                  aria-pressed={mcqSource === 'custom'}
                  onClick={() => setMcqSource('custom')}
                  className="sd-seg-btn whitespace-nowrap shrink-0"
                >
                  <Database className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Custom MCQ Sets ({decks.length})</span>
                </button>
                <button
                  type="button"
                  aria-pressed={mcqSource === 'flashcards'}
                  onClick={() => setMcqSource('flashcards')}
                  className="sd-seg-btn whitespace-nowrap shrink-0"
                >
                  <Layers className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Auto-MCQ from Flashcards ({validSnapshotCards.length})</span>
                </button>
              </div>
            </div>

            {mcqSource === 'flashcards' ? (
              <form onSubmit={(e) => void handleCreateRoom(e)} className="sd-card space-y-5 p-6">
                {renderGameModeSettings(false)}

                {validSnapshotCards.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-[var(--line)] bg-[var(--bg)] p-6 text-center text-sm text-[var(--mute)]">
                    No StudyWeb flashcards found yet. Switch to{' '}
                    <strong>Custom MCQ Sets</strong> above to build or paste multiple-choice
                    questions directly.
                  </div>
                ) : (
                  <>
                    <div className="grid gap-4 sm:grid-cols-3">
                      <label className="block text-xs font-semibold text-[var(--mute)]">
                        Lobby Title (Optional)
                        <input
                          type="text"
                          maxLength={60}
                          value={currentQuizTitle}
                          onChange={(e) => setCurrentQuizTitle(e.target.value)}
                          placeholder={derivedCurrentQuizTitle}
                          className="sd-input mt-1 text-sm"
                        />
                      </label>

                      <label className="block text-xs font-semibold text-[var(--mute)]">
                        Your Host Nickname *
                        <input
                          type="text"
                          maxLength={24}
                          value={hostNickname}
                          onChange={(e) => setHostNickname(e.target.value)}
                          placeholder="Enter nickname"
                          className="sd-input mt-1 text-sm"
                        />
                      </label>

                      <div>
                        <div className="text-xs font-semibold text-[var(--mute)]">Round Timer</div>
                        <div className="mt-1 grid grid-cols-3 gap-2">
                          {([15, 20, 30] as const).map((sec) => (
                            <button
                              key={sec}
                              type="button"
                              onClick={() => setTimerSeconds(sec)}
                              className={`font-mono-num cursor-pointer rounded-lg border py-2 text-sm font-bold transition-colors ${
                                timerSeconds === sec
                                  ? 'border-[var(--ink)] bg-[var(--ink)] text-[var(--bg)]'
                                  : 'border-[var(--line)] bg-[var(--bg)] text-[var(--ink)] hover:border-[var(--mute)]'
                              }`}
                            >
                              {sec}s
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>

                    {renderFlashcardsPickerAndManager()}

                    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--line)] pt-4">
                      <span className="text-xs text-[var(--mute)]">
                        Auto-converts selected flashcards into shuffled 4-option A/B/C/D questions.
                      </span>
                      <button
                        type="submit"
                        disabled={creatingRoom || selectedCurrentCards.length === 0}
                        className="sd-btn-pri px-5 py-2.5 text-sm whitespace-nowrap disabled:opacity-50"
                      >
                        {creatingRoom ? (
                          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                        ) : gameMode === 'monster-brawl' ? (
                          <Swords className="h-4 w-4" aria-hidden="true" />
                        ) : (
                          <Play className="h-4 w-4" aria-hidden="true" />
                        )}
                        <span>
                          {creatingRoom
                            ? gameMode === 'monster-brawl'
                              ? 'Launching Monster Brawl…'
                              : 'Creating Lobby…'
                            : gameMode === 'monster-brawl'
                            ? `Launch Monster Brawl MCQ (${selectedCurrentCards.length} Qs)`
                            : `Create MCQ Lobby (${selectedCurrentCards.length} Qs)`}
                        </span>
                      </button>
                    </div>
                  </>
                )}
              </form>
            ) : (
              <>
                {/* Custom MCQ Sets Manager & Creator */}
                <div className="sd-card space-y-4 p-5">
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--line)] pb-3">
                    <div>
                      <h2 className="font-display text-lg font-bold text-[var(--ink)]">
                        Saved Multiple Choice Sets{' '}
                        <span className="font-mono-num text-xs font-medium text-[var(--mute)]">
                          ({decks.length} sets · {mcqSubjectGroups.length} subjects)
                        </span>
                      </h2>
                      <p className="text-xs text-[var(--mute)]">
                        Pick a subject on the left to open its dedicated sets, or check sets to move, merge, or play combined.
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {decks.length > 0 && (
                        <>
                          <button
                            type="button"
                            onClick={() => setSelectedMcqDeckIds(decks.map((d) => d.id))}
                            className="cursor-pointer text-xs font-semibold text-[var(--e3)] hover:underline whitespace-nowrap shrink-0"
                          >
                            Select all
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedMcqDeckIds([]);
                              setShowMcqMergeBar(false);
                              setConfirmBulkDeleteMcq(false);
                            }}
                            className="cursor-pointer text-xs font-semibold text-[var(--mute)] hover:underline whitespace-nowrap shrink-0"
                          >
                            Clear
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        onClick={() => setShowCreateMcqSubject((v) => !v)}
                        className="sd-btn px-2.5 py-1.5 text-xs whitespace-nowrap shrink-0"
                      >
                        <Plus className="h-3.5 w-3.5 text-[var(--e2)]" aria-hidden="true" />
                        <span>+ Subject</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setBuilderSubject(effectiveMcqSubject);
                          setImportSubject(effectiveMcqSubject);
                          setShowMcqCreator((v) => !v);
                        }}
                        className="sd-btn-pri px-3 py-1.5 text-xs whitespace-nowrap shrink-0"
                      >
                        <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{showMcqCreator ? 'Hide Builder / Import' : 'New MCQ Set'}</span>
                      </button>
                    </div>
                  </div>

                  {/* Inline New Subject Creator */}
                  {showCreateMcqSubject && (
                    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--e2)]/40 bg-[var(--bg)] p-3">
                      <input
                        type="text"
                        autoFocus
                        value={newMcqSubjectName}
                        onChange={(e) => setNewMcqSubjectName(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            handleCreateMcqSubject(newMcqSubjectName);
                          } else if (e.key === 'Escape') {
                            setShowCreateMcqSubject(false);
                          }
                        }}
                        placeholder="Enter new subject name (e.g. Physics, Law)..."
                        className="sd-input min-w-[200px] flex-1 py-1.5 text-xs"
                      />
                      <button
                        type="button"
                        onClick={() => handleCreateMcqSubject(newMcqSubjectName)}
                        disabled={!newMcqSubjectName.trim()}
                        className="sd-btn-pri px-3 py-1.5 text-xs whitespace-nowrap disabled:opacity-50"
                      >
                        Create Subject
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowCreateMcqSubject(false)}
                        className="sd-btn px-2.5 py-1.5 text-xs"
                      >
                        Cancel
                      </button>
                    </div>
                  )}

                  {/* Collapsible New MCQ Set Builder / Importer */}
                  {showMcqCreator && (
                    <div className="space-y-4 rounded-2xl border border-[var(--e3)]/40 bg-[var(--bg)] p-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="sd-seg">
                          <button
                            type="button"
                            aria-pressed={mcqCreatorTab === 'builder'}
                            onClick={() => setMcqCreatorTab('builder')}
                            className="sd-seg-btn text-xs"
                          >
                            Visual Question Builder
                          </button>
                          <button
                            type="button"
                            aria-pressed={mcqCreatorTab === 'paste'}
                            onClick={() => setMcqCreatorTab('paste')}
                            className="sd-seg-btn text-xs"
                          >
                            Paste MCQ Text / CSV
                          </button>
                        </div>
                        <button
                          type="button"
                          onClick={() => setShowMcqCreator(false)}
                          className="sd-btn px-2.5 py-1 text-xs"
                        >
                          Close
                        </button>
                      </div>

                      {mcqCreatorTab === 'builder' ? (
                        <form onSubmit={(e) => void handleSaveBuilderSet(e)} className="space-y-3">
                          <div className="grid gap-3 sm:grid-cols-3">
                            <label className="block text-xs font-semibold text-[var(--mute)]">
                              Set Name *
                              <input
                                type="text"
                                value={builderTitle}
                                onChange={(e) => setBuilderTitle(e.target.value)}
                                placeholder="e.g. Biology Cell Structure MCQ"
                                className="sd-input mt-1 text-sm"
                              />
                            </label>
                            <div className="text-xs font-semibold text-[var(--mute)]">
                              <span>Subject</span>
                              <div className="mt-1">
                                <LiveSubjectSelect
                                  value={builderSubject}
                                  onChange={setBuilderSubject}
                                  subjects={mcqSubjectSuggestions}
                                  onCreateSubject={ensureMcqSubjectRegistered}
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
                                className="sd-input mt-1 text-sm"
                              />
                            </label>
                          </div>

                          <div className="space-y-2 rounded-xl border border-[var(--line)] bg-[var(--card)] p-3.5">
                            <label className="block text-xs font-semibold text-[var(--mute)]">
                              Question Prompt
                              <input
                                type="text"
                                value={builderQ}
                                onChange={(e) => setBuilderQ(e.target.value)}
                                placeholder="Which organelle produces ATP?"
                                className="sd-input mt-1 text-sm"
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
                                        ? 'border-[var(--ok)] bg-[color-mix(in_srgb,var(--ok)_9%,var(--bg))]'
                                        : 'border-[var(--line)] bg-[var(--bg)]'
                                    }`}
                                  >
                                    <button
                                      type="button"
                                      onClick={() => setBuilderCorrectIdx(optIdx)}
                                      title="Mark as correct answer"
                                      className={`font-mono-num flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md border text-xs font-bold ${
                                        isCorrect
                                          ? 'border-[var(--ok)] bg-[var(--ok)] text-white'
                                          : 'border-[var(--line)] bg-[var(--card)] text-[var(--mute)]'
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
                                        isCorrect ? ' (Correct)' : ''
                                      }`}
                                      className="min-w-0 flex-1 bg-transparent text-xs text-[var(--ink)] outline-none"
                                    />
                                  </div>
                                );
                              })}
                            </div>
                            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                              <span className="text-[11px] text-[var(--mute)]">
                                Click A/B/C/D badge to mark the correct choice.
                              </span>
                              <button
                                type="button"
                                onClick={handleAddBuilderQuestion}
                                className="sd-btn px-3 py-1.5 text-xs"
                              >
                                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>Add Question to Set ({builderCards.length} queued)</span>
                              </button>
                            </div>
                          </div>

                          {builderCards.length > 0 && (
                            <div className="max-h-40 space-y-1.5 overflow-y-auto pr-1">
                              {builderCards.map((c, idx) => (
                                <div
                                  key={c.id}
                                  className="flex items-center justify-between gap-2 rounded-lg border border-[var(--line)] bg-[var(--card)] px-3 py-2 text-xs"
                                >
                                  <div className="min-w-0 flex-1 truncate">
                                    <span className="font-mono-num mr-1.5 text-[var(--mute)]">
                                      {idx + 1}.
                                    </span>
                                    <strong className="text-[var(--ink)]">{c.question}</strong>{' '}
                                    <span className="text-[var(--ok)]">({c.answer})</span>
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setBuilderCards((prev) => prev.filter((x) => x.id !== c.id))
                                    }
                                    className="text-[var(--bad)] hover:underline"
                                  >
                                    Remove
                                  </button>
                                </div>
                              ))}
                            </div>
                          )}

                          <label className="sd-sw rounded-xl border border-[var(--line)] bg-[var(--card)] px-3 py-2 text-xs font-medium text-[var(--ink)]">
                            <span>Auto-convert MCQ questions into Flashcards</span>
                            <input
                              type="checkbox"
                              checked={autoConvertToFlashcards}
                              onChange={(e) => setAutoConvertToFlashcards(e.target.checked)}
                            />
                            <span className="sd-sw-track" aria-hidden="true" />
                          </label>

                          <div className="flex justify-end">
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
                        <form onSubmit={(e) => void handleSaveDeck(e)} className="space-y-3">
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
                              className="sd-btn px-2.5 py-1.5 text-xs whitespace-nowrap"
                            >
                              <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Upload .csv / .txt</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                if (!importTitle.trim()) setImportTitle('Bold Keyword MCQ Pack');
                                setCsvText(BOLD_MCQ_TEMPLATE);
                              }}
                              className="sd-btn px-2.5 py-1.5 text-xs whitespace-nowrap"
                            >
                              <Sparkles className="h-3.5 w-3.5 text-[var(--e2)]" aria-hidden="true" />
                              <span>Bold Template</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                if (navigator.clipboard) {
                                  void navigator.clipboard.writeText(BOLD_MCQ_TEMPLATE).then(() => {
                                    setTemplateCopied(true);
                                    window.setTimeout(() => setTemplateCopied(false), 2000);
                                  });
                                }
                              }}
                              className="sd-btn px-2.5 py-1.5 text-xs whitespace-nowrap"
                            >
                              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>{templateCopied ? 'Copied!' : 'Copy Template'}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                if (!importTitle.trim()) setImportTitle('MCQ Revision Pack');
                                setCsvText(SAMPLE_MCQ_TEXT);
                              }}
                              className="sd-btn px-2.5 py-1.5 text-xs whitespace-nowrap"
                            >
                              <ListChecks className="h-3.5 w-3.5 text-[var(--e3)]" aria-hidden="true" />
                              <span>Sample MCQ Text</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setCsvText(SAMPLE_MCQ_CSV);
                              }}
                              className="sd-btn px-2.5 py-1.5 text-xs whitespace-nowrap"
                            >
                              <FileSpreadsheet className="h-3.5 w-3.5 text-[var(--e2)]" aria-hidden="true" />
                              <span>Sample MCQ CSV</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                if (!importTitle.trim()) setImportTitle('Weimar Germany Revision');
                                setCsvText(SAMPLE_CSV);
                              }}
                              className="sd-btn px-2.5 py-1.5 text-xs whitespace-nowrap"
                            >
                              <FileSpreadsheet className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Sample Q&amp;A CSV</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => setShowFormatGuide((v) => !v)}
                              className="sd-btn px-2.5 py-1.5 text-xs whitespace-nowrap"
                            >
                              <HelpCircle className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Format Guide</span>
                            </button>
                          </div>

                          {showFormatGuide && (
                            <div className="grid gap-3 rounded-xl border border-[var(--line)] bg-[var(--card)] p-3 text-[11px] sm:grid-cols-2">
                              <div>
                                <div className="font-bold text-[var(--ink)]">
                                  1. Bold-Keyword MCQ Text Block Format
                                </div>
                                <pre className="font-mono-num mt-1 whitespace-pre-wrap text-[var(--mute)]">
{`Section: Biology
Q: Which organelle synthesises **ATP**?
A) Ribosome
B) **Mitochondrion** *
C) Lysosome
D) Vacuole`}
                                </pre>
                              </div>
                              <div>
                                <div className="font-bold text-[var(--ink)]">
                                  2. CSV Sub-decks (Title becomes Folder)
                                </div>
                                <pre className="font-mono-num mt-1 whitespace-pre-wrap text-[var(--mute)]">
{`Question,A,B,C,D,Correct,Section
"ATP organelle?","Ribosome","**Mitochondrion**","Lysosome","Vacuole",B,"Science","Biology","Cell Biology"
"Unit of resistance?","Volt","Ampere","**Ohm**","Watt",C,"Science","Electricity"
"Gas ~78% of air?","O2","**Nitrogen**","CO2","Ar",B,"Chemistry"`}
                                </pre>
                              </div>
                            </div>
                          )}

                          <div className="grid gap-3 sm:grid-cols-2">
                            <label className="block text-xs font-semibold text-[var(--mute)]">
                              {csvPreviewPlan.hasSubDecks
                                ? 'Folder Title (contains sub-decks)'
                                : 'Set Title *'}
                              <input
                                type="text"
                                value={importTitle}
                                onChange={(e) => setImportTitle(e.target.value)}
                                placeholder={
                                  csvPreviewPlan.hasSubDecks
                                    ? 'Optional — becomes parent Folder for sub-decks'
                                    : 'e.g. GCSE Biology Multiple Choice'
                                }
                                className="sd-input mt-1 text-sm"
                              />
                            </label>
                            <div className="text-xs font-semibold text-[var(--mute)]">
                              <span>Subject</span>
                              <div className="mt-1">
                                <LiveSubjectSelect
                                  value={importSubject}
                                  onChange={setImportSubject}
                                  subjects={mcqSubjectSuggestions}
                                  onCreateSubject={ensureMcqSubjectRegistered}
                                />
                              </div>
                            </div>
                          </div>

                          <label className="block text-xs font-semibold text-[var(--mute)]">
                            Paste MCQ Text or CSV (wrap key terms in **bold**) *
                            <textarea
                              rows={6}
                              value={csvText}
                              onChange={(e) => setCsvText(e.target.value)}
                              placeholder={
                                'Question,A,B,C,D,Correct,Section\n"Powerhouse of eukaryotic cells?","Ribosome","**Mitochondrion**","Nucleolus","Vacuole",B,"Science","Biology","Cell Biology"'
                              }
                              className="sd-input font-mono-num mt-1 text-xs leading-relaxed"
                            />
                          </label>

                          {csvPreviewCards.length > 0 && (
                            <div className="rounded-xl border border-[var(--line)] bg-[var(--card)] p-3 text-xs">
                              <div className="font-bold text-[var(--ink)]">
                                Parsed Preview: {csvPreviewCards.length} questions across{' '}
                                {csvPreviewPlan.groups.length > 1
                                  ? `${csvPreviewPlan.groups.length} sub-decks`
                                  : `${csvPreviewSections.length} section${csvPreviewSections.length === 1 ? '' : 's'}`}
                                {csvPreviewPlan.distinctFolders.length > 0
                                  ? ` · Folders: ${csvPreviewPlan.distinctFolders.join(', ')}`
                                  : ''}
                              </div>
                              <div className="mt-1 flex flex-wrap gap-3 text-[var(--mute)]">
                                {(csvPreviewPlan.groups.length > 1
                                  ? csvPreviewPlan.groups.map((g) => ({
                                      name: g.folder ? `${g.folder} / ${g.title}` : g.title,
                                      count: g.cards.length,
                                    }))
                                  : csvPreviewSections
                                ).map((s) => (
                                  <span key={s.name} className="font-mono-num">
                                    <strong className="text-[var(--e3)]">{s.name}</strong> ({s.count})
                                  </span>
                                ))}
                              </div>
                            </div>
                          )}

                          <label className="sd-sw rounded-xl border border-[var(--line)] bg-[var(--card)] px-3 py-2 text-xs font-medium text-[var(--ink)]">
                            <span>Auto-convert imported MCQs into Flashcards</span>
                            <input
                              type="checkbox"
                              checked={autoConvertToFlashcards}
                              onChange={(e) => setAutoConvertToFlashcards(e.target.checked)}
                            />
                            <span className="sd-sw-track" aria-hidden="true" />
                          </label>

                          <div className="flex justify-end">
                            <button
                              type="submit"
                              disabled={savingDeck}
                              className="sd-btn-pri px-4 py-2 text-xs whitespace-nowrap"
                            >
                              <Database className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>{savingDeck ? 'Saving…' : 'Save Imported Set'}</span>
                            </button>
                          </div>
                        </form>
                      )}
                    </div>
                  )}

                  {/* Mass-Select Bulk Action Bar for Saved MCQ Sets */}
                  {selectedMcqDeckIds.length > 0 && (
                    <div className="rounded-xl border border-[var(--e3)]/40 bg-[color-mix(in_srgb,var(--e3)_7%,var(--bg))] p-3 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-[var(--ink)]">
                          Mass Selection: <strong>{selectedMcqDeckIds.length}</strong> set
                          {selectedMcqDeckIds.length === 1 ? '' : 's'} ({selectedMcqCombinedCardCount}{' '}
                          questions)
                        </span>
                        <div className="flex flex-wrap items-center gap-2">
                          <div className="flex items-center gap-1.5">
                            <LiveSubjectSelect
                              value={bulkMoveMcqSubject}
                              onChange={setBulkMoveMcqSubject}
                              subjects={mcqSubjectSuggestions}
                              onCreateSubject={ensureMcqSubjectRegistered}
                              emptyLabel="Assign Subject…"
                              compact
                            />
                            <button
                              type="button"
                              disabled={movingMcqBusy || !bulkMoveMcqSubject.trim()}
                              onClick={() =>
                                void handleMoveMcqDecksToSubject(
                                  selectedMcqDeckIds,
                                  bulkMoveMcqSubject
                                )
                              }
                              className="sd-btn px-2.5 py-1 text-xs whitespace-nowrap shrink-0 disabled:opacity-50"
                            >
                              <Folder className="h-3.5 w-3.5 text-[var(--e3)]" aria-hidden="true" />
                              <span>Move</span>
                            </button>
                          </div>

                          {selectedMcqDeckIds.length >= 2 && (
                            <button
                              type="button"
                              onClick={() => {
                                setShowMcqMergeBar((v) => !v);
                                setConfirmBulkDeleteMcq(false);
                                if (!mergeMcqSubject.trim()) {
                                  const firstSel = decks.find((d) =>
                                    selectedMcqDeckIds.includes(d.id)
                                  );
                                  setMergeMcqSubject(firstSel?.subject || 'General');
                                }
                              }}
                              className="sd-btn px-2.5 py-1 text-xs whitespace-nowrap"
                            >
                              <Merge className="h-3.5 w-3.5 text-[var(--e3)]" aria-hidden="true" />
                              <span>Merge Selected ({selectedMcqDeckIds.length})</span>
                            </button>
                          )}

                          {!confirmBulkDeleteMcq ? (
                            <button
                              type="button"
                              onClick={() => {
                                setConfirmBulkDeleteMcq(true);
                                setShowMcqMergeBar(false);
                              }}
                              className="sd-btn px-2.5 py-1 text-xs text-[var(--bad)] whitespace-nowrap"
                            >
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Delete Selected</span>
                            </button>
                          ) : (
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => void handleBulkDeleteMcqDecks()}
                                className="sd-btn border-[var(--bad)] bg-[var(--bad)] px-2.5 py-1 text-xs font-bold text-white"
                              >
                                Confirm Delete ({selectedMcqDeckIds.length})
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmBulkDeleteMcq(false)}
                                className="sd-btn px-2 py-1 text-xs"
                              >
                                Cancel
                              </button>
                            </div>
                          )}
                        </div>
                      </div>

                      {showMcqMergeBar && selectedMcqDeckIds.length >= 2 && (
                        <div className="mt-2.5 flex flex-wrap items-center gap-3 border-t border-[var(--line)] pt-2.5">
                          <input
                            type="text"
                            value={mergeMcqTitle}
                            onChange={(e) => setMergeMcqTitle(e.target.value)}
                            placeholder="Merged MCQ Set Name"
                            className="sd-input max-w-xs py-1.5 text-xs"
                          />
                          <LiveSubjectSelect
                            value={mergeMcqSubject}
                            onChange={setMergeMcqSubject}
                            subjects={mcqSubjectSuggestions}
                            onCreateSubject={ensureMcqSubjectRegistered}
                            compact
                          />
                          <span className="text-[11px] text-[var(--mute)]">
                            Combines the selected decks into one and removes duplicate cards.
                          </span>
                          <button
                            type="button"
                            disabled={mergingMcq}
                            onClick={() => void handleMergeMcqDecks()}
                            className="sd-btn-pri px-3 py-1.5 text-xs whitespace-nowrap"
                          >
                            <Check className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>{mergingMcq ? 'Merging…' : 'Confirm Merge'}</span>
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  {/* 2-Pane Subject Directory + Dedicated Subject Page for MCQ Sets */}
                  {loadingDecks ? (
                    <div className="py-6 text-center text-xs text-[var(--mute)]">
                      Loading Multiple Choice sets…
                    </div>
                  ) : decks.length === 0 && mcqSubjectGroups.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-[var(--line)] bg-[var(--bg)] p-6 text-center text-xs text-[var(--mute)]">
                      No custom Multiple Choice sets saved yet. Click <strong>New MCQ Set</strong>{' '}
                      above to build questions or paste CSV/MCQ blocks, or switch to{' '}
                      <strong>Auto-MCQ from Flashcards</strong>.
                    </div>
                  ) : (
                    <div className="grid items-start gap-5 lg:grid-cols-[220px_1fr]">
                      <aside className="rounded-xl border border-[var(--line)] bg-[var(--bg)] p-3">
                        <div className="mb-2 flex items-center justify-between px-1.5">
                          <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--mute)]">
                            Subjects
                          </span>
                          <button
                            type="button"
                            onClick={() => setShowCreateMcqSubject(true)}
                            title="Create new subject"
                            className="cursor-pointer rounded p-1 text-[var(--mute)] hover:bg-[var(--card)] hover:text-[var(--ink)]"
                          >
                            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </div>
                        <nav className="space-y-0.5" aria-label="Live Quiz MCQ Subject directory">
                          {mcqSubjectGroups.map((g) => {
                            const isActive = activeMcqGroup.subject === g.subject;
                            return (
                              <div
                                key={g.subject}
                                className={`group flex items-center justify-between gap-1 rounded-lg px-2.5 py-1.5 text-xs transition-colors ${
                                  isActive
                                    ? 'bg-[var(--ink)] font-semibold text-[var(--bg)]'
                                    : 'text-[var(--ink)] hover:bg-[var(--card)]'
                                }`}
                              >
                                <button
                                  type="button"
                                  onClick={() => setActiveMcqSubjectFilter(g.subject)}
                                  className="flex min-w-0 flex-1 cursor-pointer items-center justify-between gap-2 py-0.5 text-left"
                                >
                                  <span className="truncate">{g.subject}</span>
                                  <span
                                    className={`font-mono-num shrink-0 text-[11px] ${
                                      isActive ? 'text-[var(--bg)]/80' : 'text-[var(--mute)]'
                                    }`}
                                  >
                                    {g.decks.length}
                                  </span>
                                </button>
                                {g.subject !== 'General' && (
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
                                        setActiveMcqSubjectFilter(g.subject);
                                        setRenamingMcqSubject(g.subject);
                                        setRenameMcqSubjectDraft(g.subject);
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
                                    {g.isEmpty && (
                                      <button
                                        type="button"
                                        onClick={() => handleDeleteEmptyMcqSubject(g.subject)}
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
                      </aside>

                      {/* Dedicated Subject Page for Selected Subject Only */}
                      <div className="min-w-0">
                        {(() => {
                          const group = activeMcqGroup;
                          const groupIds = group.decks.map((d) => d.id);
                          const allGroupSelected =
                            groupIds.length > 0 &&
                            groupIds.every((id) => selectedMcqDeckIds.includes(id));
                          const isRenamingGroup = renamingMcqSubject === group.subject;
                          const subjLower = group.subject.trim().toLowerCase();
                          const subjectMcqFolders = (workspace?.mcqFolders || []).filter(
                            (f) => ((f.subject || 'General').trim() || 'General').toLowerCase() === subjLower
                          );
                          const assignedMcqDeckIds = new Set<string>();
                          const mcqFolderBundles = subjectMcqFolders.map((f) => {
                            const idSet = new Set(f.deckIds || []);
                            const members = group.decks.filter((d) => idSet.has(d.id));
                            members.forEach((m) => assignedMcqDeckIds.add(m.id));
                            return { folder: f, decks: members };
                          });
                          const unfolderedMcqDecks = group.decks.filter(
                            (d) => !assignedMcqDeckIds.has(d.id)
                          );
                          const mcqFolderKeys = [
                            ...mcqFolderBundles.map((b) => `mcq_f:${b.folder.id}`),
                            ...(mcqFolderBundles.length > 0 && unfolderedMcqDecks.length > 0
                              ? [`mcq_other:${subjLower}`]
                              : []),
                          ];

                          const renderMcqDeckCard = (deck: QuizDeckSummary, currentFolderId: string) => {
                            const isMassChecked = selectedMcqDeckIds.includes(deck.id);
                            const isFocused =
                              selectedMcqDeckIds.length === 0 && selectedDeckId === deck.id;
                            const isRenaming = renamingMcqDeckId === deck.id;
                            const isEditing = editingMcqDeckId === deck.id;
                            const isMoving = movingMcqDeckId === deck.id;

                            return (
                              <div
                                key={deck.id}
                                className={`flex flex-col justify-between gap-2 rounded-xl border p-3.5 transition-colors ${
                                  isEditing
                                    ? 'border-[var(--e2)] bg-[color-mix(in_srgb,var(--e2)_9%,var(--card))]'
                                    : isMassChecked || isFocused
                                    ? 'border-[var(--e3)] bg-[color-mix(in_srgb,var(--e3)_9%,var(--card))]'
                                    : 'border-[var(--line)] bg-[var(--card)]'
                                }`}
                              >
                                <div className="flex items-start gap-2.5">
                                  <input
                                    type="checkbox"
                                    checked={isMassChecked}
                                    aria-label={`Select ${deck.title}`}
                                    className="mt-1 cursor-pointer"
                                    onChange={() =>
                                      setSelectedMcqDeckIds((prev) =>
                                        isMassChecked
                                          ? prev.filter((id) => id !== deck.id)
                                          : [...prev, deck.id]
                                      )
                                    }
                                  />
                                  <div className="min-w-0 flex-1">
                                    {isRenaming ? (
                                      <div className="flex items-center gap-1">
                                        <input
                                          type="text"
                                          autoFocus
                                          value={renameMcqTitleDraft}
                                          onChange={(e) => setRenameMcqTitleDraft(e.target.value)}
                                          onKeyDown={(e) => {
                                            if (e.key === 'Enter') {
                                              e.preventDefault();
                                              void handleRenameMcqDeck(deck, renameMcqTitleDraft);
                                            } else if (e.key === 'Escape') {
                                              setRenamingMcqDeckId(null);
                                            }
                                          }}
                                          className="sd-input py-1 text-xs"
                                        />
                                        <button
                                          type="button"
                                          onClick={() =>
                                            void handleRenameMcqDeck(deck, renameMcqTitleDraft)
                                          }
                                          className="sd-btn-pri p-1"
                                        >
                                          <Check className="h-3 w-3" aria-hidden="true" />
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => setRenamingMcqDeckId(null)}
                                          className="sd-btn p-1"
                                        >
                                          <X className="h-3 w-3" aria-hidden="true" />
                                        </button>
                                      </div>
                                    ) : (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setSelectedMcqDeckIds([]);
                                          setSelectedDeckId(deck.id);
                                          setSelectedSections(deck.sections.map((s) => s.name));
                                        }}
                                        className="w-full cursor-pointer text-left"
                                      >
                                        <div className="truncate font-display text-sm font-bold text-[var(--ink)]">
                                          {deck.title}
                                        </div>
                                        <div className="font-mono-num mt-0.5 text-xs text-[var(--mute)]">
                                          {deck.cardCount} Qs · {deck.sections.length} section
                                          {deck.sections.length === 1 ? '' : 's'}
                                        </div>
                                      </button>
                                    )}

                                    <div className="mt-1.5 flex flex-wrap gap-x-2.5 gap-y-0.5 text-[11px] text-[var(--mute)]">
                                      {deck.sections.slice(0, 4).map((s) => (
                                        <span key={s.name} className="font-mono-num">
                                          {s.name} ({s.count})
                                        </span>
                                      ))}
                                    </div>

                                    {isMoving && (
                                      <div className="mt-2 flex items-center gap-1">
                                        <LiveSubjectSelect
                                          value={moveMcqSubjectDraft || 'General'}
                                          onChange={setMoveMcqSubjectDraft}
                                          subjects={mcqSubjectSuggestions}
                                          onCreateSubject={ensureMcqSubjectRegistered}
                                          compact
                                        />
                                        <button
                                          type="button"
                                          disabled={movingMcqBusy}
                                          onClick={() =>
                                            void handleMoveMcqDecksToSubject(
                                              [deck.id],
                                              moveMcqSubjectDraft
                                            )
                                          }
                                          className="sd-btn-pri p-1"
                                          title="Move to subject"
                                        >
                                          <Check className="h-3 w-3" aria-hidden="true" />
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => setMovingMcqDeckId(null)}
                                          className="sd-btn p-1"
                                          title="Cancel"
                                        >
                                          <X className="h-3 w-3" aria-hidden="true" />
                                        </button>
                                      </div>
                                    )}
                                  </div>
                                </div>

                                <div className="flex flex-wrap items-center justify-between gap-1.5 border-t border-[var(--line)]/60 pt-2 text-xs">
                                  {onUpdateWorkspace && subjectMcqFolders.length > 0 ? (
                                    <select
                                      aria-label={`Folder for ${deck.title}`}
                                      value={currentFolderId}
                                      onChange={(e) =>
                                        handleAssignLiveDeckFolder(
                                          {
                                            subjectName: group.subject,
                                            title: deck.title,
                                            mcqDeckId: deck.id,
                                          },
                                          e.target.value
                                        )
                                      }
                                      className="max-w-[130px] rounded border border-[var(--line)] bg-[var(--bg)] px-1.5 py-0.5 text-[11px] text-[var(--mute)] outline-none hover:text-[var(--ink)]"
                                    >
                                      <option value="">No Folder</option>
                                      {subjectMcqFolders.map((f) => (
                                        <option key={f.id} value={f.id}>
                                          {f.name}
                                        </option>
                                      ))}
                                    </select>
                                  ) : (
                                    <span />
                                  )}
                                  <div className="flex flex-wrap items-center justify-end gap-1">
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setMovingMcqDeckId(isMoving ? null : deck.id);
                                        setMoveMcqSubjectDraft(deck.subject || 'General');
                                        setRenamingMcqDeckId(null);
                                      }}
                                      className="sd-btn px-2 py-1 text-[11px] whitespace-nowrap shrink-0"
                                      title="Move to another subject"
                                    >
                                      <Folder className="h-3 w-3" aria-hidden="true" />
                                      <span>Move</span>
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setRenamingMcqDeckId(deck.id);
                                        setRenameMcqTitleDraft(deck.title);
                                        setMovingMcqDeckId(null);
                                      }}
                                      className="sd-btn px-2 py-1 text-[11px] whitespace-nowrap shrink-0"
                                      title="Rename set"
                                    >
                                      <Pencil className="h-3 w-3" aria-hidden="true" />
                                      <span>Rename</span>
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        isEditing
                                          ? setEditingMcqDeckId(null)
                                          : void handleOpenEditMcqDeck(deck)
                                      }
                                      className={`sd-btn px-2 py-1 text-[11px] whitespace-nowrap shrink-0 ${
                                        isEditing ? 'border-[var(--e2)] text-[var(--e2)]' : ''
                                      }`}
                                    >
                                      <ListChecks className="h-3 w-3" aria-hidden="true" />
                                      <span>{isEditing ? 'Close' : 'Edit Qs'}</span>
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        if (confirmDeleteDeckId === deck.id) {
                                          void handleDeleteDeck(deck.id);
                                        } else {
                                          setConfirmDeleteDeckId(deck.id);
                                        }
                                      }}
                                      className="sd-btn px-2 py-1 text-[11px] text-[var(--bad)] whitespace-nowrap shrink-0"
                                    >
                                      <Trash2 className="h-3 w-3" aria-hidden="true" />
                                      {confirmDeleteDeckId === deck.id && <span>Confirm</span>}
                                    </button>
                                  </div>
                                </div>
                              </div>
                            );
                          };

                          return (
                            <section className="space-y-3">
                              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--line)] pb-2">
                                {isRenamingGroup ? (
                                  <div className="flex flex-1 items-center gap-1.5">
                                    <input
                                      type="text"
                                      autoFocus
                                      value={renameMcqSubjectDraft}
                                      onChange={(e) => setRenameMcqSubjectDraft(e.target.value)}
                                      onKeyDown={(e) => {
                                        if (e.key === 'Enter') {
                                          e.preventDefault();
                                          void handleRenameMcqSubjectGroup(
                                            group.subject,
                                            renameMcqSubjectDraft
                                          );
                                        } else if (e.key === 'Escape') {
                                          setRenamingMcqSubject(null);
                                        }
                                      }}
                                      className="sd-input max-w-xs py-1 text-xs font-bold"
                                    />
                                    <button
                                      type="button"
                                      disabled={movingMcqBusy}
                                      onClick={() =>
                                        void handleRenameMcqSubjectGroup(
                                          group.subject,
                                          renameMcqSubjectDraft
                                        )
                                      }
                                      className="sd-btn-pri p-1"
                                      title="Save subject name"
                                    >
                                      <Check className="h-3.5 w-3.5" aria-hidden="true" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setRenamingMcqSubject(null)}
                                      className="sd-btn p-1"
                                      title="Cancel"
                                    >
                                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                                    </button>
                                  </div>
                                ) : (
                                  <div className="flex min-w-0 flex-wrap items-baseline gap-2">
                                    <FolderOpen className="h-4 w-4 shrink-0 self-center text-[var(--e3)]" />
                                    <span className="font-display truncate text-base font-bold text-[var(--ink)]">
                                      {group.subject}
                                    </span>
                                    <span className="font-mono-num shrink-0 text-xs text-[var(--mute)]">
                                      ({group.decks.length} set{group.decks.length === 1 ? '' : 's'} ·{' '}
                                      {group.totalCards} Qs)
                                    </span>
                                  </div>
                                )}

                                {!isRenamingGroup && (
                                  <div className="flex flex-wrap items-center gap-2">
                                    {onUpdateWorkspace && (
                                      <button
                                        type="button"
                                        onClick={() => setShowCreateLiveFolder((v) => !v)}
                                        className="sd-btn px-2 py-1 text-[11px] font-semibold whitespace-nowrap"
                                      >
                                        <FolderPlus className="h-3 w-3 text-[var(--e3)]" aria-hidden="true" />
                                        <span>+ Folder</span>
                                      </button>
                                    )}
                                    {mcqFolderKeys.length > 0 && (
                                      <>
                                        <button
                                          type="button"
                                          onClick={() =>
                                            setExpandedQuizFolders((prev) => {
                                              const next = new Set(prev);
                                              mcqFolderKeys.forEach((k) => next.add(k));
                                              return next;
                                            })
                                          }
                                          className="sd-btn px-2 py-1 text-[11px] font-semibold whitespace-nowrap"
                                        >
                                          <ChevronsUpDown className="h-3 w-3 text-[var(--mute)]" aria-hidden="true" />
                                          <span>Expand all</span>
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() =>
                                            setExpandedQuizFolders((prev) => {
                                              const next = new Set(prev);
                                              mcqFolderKeys.forEach((k) => next.delete(k));
                                              return next;
                                            })
                                          }
                                          className="sd-btn px-2 py-1 text-[11px] font-semibold whitespace-nowrap"
                                        >
                                          <ChevronsDownUp className="h-3 w-3 text-[var(--mute)]" aria-hidden="true" />
                                          <span>Collapse all</span>
                                        </button>
                                      </>
                                    )}
                                    {group.subject !== 'General' && (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setRenamingMcqSubject(group.subject);
                                          setRenameMcqSubjectDraft(group.subject);
                                        }}
                                        className="cursor-pointer text-[11px] font-semibold text-[var(--mute)] hover:text-[var(--ink)] hover:underline whitespace-nowrap"
                                      >
                                        Rename Subject
                                      </button>
                                    )}
                                    {group.isEmpty && group.subject !== 'General' && (
                                      <button
                                        type="button"
                                        onClick={() => handleDeleteEmptyMcqSubject(group.subject)}
                                        className="cursor-pointer text-[11px] font-semibold text-[var(--bad)] hover:underline whitespace-nowrap"
                                      >
                                        Delete Subject
                                      </button>
                                    )}
                                    {group.decks.length > 0 && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setSelectedMcqDeckIds((prev) =>
                                            allGroupSelected
                                              ? prev.filter((id) => !groupIds.includes(id))
                                              : Array.from(new Set([...prev, ...groupIds]))
                                          )
                                        }
                                        className="cursor-pointer text-xs font-semibold text-[var(--e3)] hover:underline whitespace-nowrap"
                                      >
                                        {allGroupSelected ? 'Uncheck subject' : 'Select subject'}
                                      </button>
                                    )}
                                  </div>
                                )}
                              </div>

                              {showCreateLiveFolder && onUpdateWorkspace && (
                                <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--e3)]/40 bg-[var(--bg)] p-3">
                                  <input
                                    type="text"
                                    autoFocus
                                    value={newLiveFolderName}
                                    onChange={(e) => setNewLiveFolderName(e.target.value)}
                                    onKeyDown={(e) => {
                                      if (e.key === 'Enter') {
                                        e.preventDefault();
                                        handleCreateLiveFolder(newLiveFolderName, group.subject);
                                      } else if (e.key === 'Escape') {
                                        setShowCreateLiveFolder(false);
                                      }
                                    }}
                                    placeholder={`New folder in ${group.subject}…`}
                                    className="sd-input min-w-[200px] flex-1 py-1.5 text-xs"
                                  />
                                  <button
                                    type="button"
                                    disabled={!newLiveFolderName.trim()}
                                    onClick={() =>
                                      handleCreateLiveFolder(newLiveFolderName, group.subject)
                                    }
                                    className="sd-btn-pri px-3 py-1.5 text-xs whitespace-nowrap disabled:opacity-50"
                                  >
                                    Create Folder
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setShowCreateLiveFolder(false)}
                                    className="sd-btn px-2.5 py-1.5 text-xs"
                                  >
                                    Cancel
                                  </button>
                                </div>
                              )}

                              {group.decks.length === 0 && mcqFolderBundles.length === 0 ? (
                                <div className="rounded-lg border border-dashed border-[var(--line)] bg-[var(--bg)] p-6 text-center text-xs text-[var(--mute)]">
                                  No Multiple Choice sets in <strong>{group.subject}</strong> yet. Select sets from another subject and click &quot;Move&quot; or create a new set.
                                </div>
                              ) : (
                                <div className="space-y-3">
                                  {mcqFolderBundles.map(({ folder, decks: folderDecks }) => {
                                    const fKey = `mcq_f:${folder.id}`;
                                    const isOpen = expandedQuizFolders.has(fKey);
                                    const fIds = folderDecks.map((d) => d.id);
                                    const selectedInFolder = fIds.filter((id) =>
                                      selectedMcqDeckIds.includes(id)
                                    ).length;
                                    const allFolderSel =
                                      fIds.length > 0 && selectedInFolder === fIds.length;
                                    const folderQs = folderDecks.reduce(
                                      (sum, d) => sum + d.cardCount,
                                      0
                                    );

                                    return (
                                      <div
                                        key={folder.id}
                                        className={`overflow-hidden rounded-xl border transition-colors ${
                                          allFolderSel
                                            ? 'border-[var(--e3)] bg-[color-mix(in_srgb,var(--e3)_5%,var(--bg))]'
                                            : 'border-[var(--line)] bg-[var(--bg)]'
                                        }`}
                                      >
                                        <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5">
                                          <button
                                            type="button"
                                            onClick={() => toggleQuizFolder(fKey)}
                                            className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
                                          >
                                            {isOpen ? (
                                              <ChevronDown className="h-4 w-4 shrink-0 text-[var(--mute)]" />
                                            ) : (
                                              <ChevronRight className="h-4 w-4 shrink-0 text-[var(--mute)]" />
                                            )}
                                            {isOpen ? (
                                              <FolderOpen className="h-4 w-4 shrink-0 text-[var(--e3)]" />
                                            ) : (
                                              <Folder className="h-4 w-4 shrink-0 text-[var(--e3)]" />
                                            )}
                                            <span className="truncate text-xs font-bold text-[var(--ink)]">
                                              {folder.name}
                                            </span>
                                            <span className="font-mono-num shrink-0 text-[11px] text-[var(--mute)] tabular-nums">
                                              {folderDecks.length} set
                                              {folderDecks.length === 1 ? '' : 's'} · {folderQs} Qs
                                            </span>
                                          </button>
                                          {fIds.length > 0 && (
                                            <label className="flex shrink-0 cursor-pointer items-center gap-1.5 text-xs font-semibold text-[var(--e3)]">
                                              <input
                                                type="checkbox"
                                                checked={allFolderSel}
                                                onChange={() =>
                                                  setSelectedMcqDeckIds((prev) =>
                                                    allFolderSel
                                                      ? prev.filter((id) => !fIds.includes(id))
                                                      : Array.from(new Set([...prev, ...fIds]))
                                                  )
                                                }
                                              />
                                              <span className="whitespace-nowrap">
                                                {allFolderSel
                                                  ? 'Folder Selected'
                                                  : selectedInFolder > 0
                                                  ? `${selectedInFolder}/${fIds.length}`
                                                  : 'Select Folder'}
                                              </span>
                                            </label>
                                          )}
                                        </div>
                                        {isOpen && (
                                          <div className="border-t border-[var(--line)] bg-[var(--card)] p-3">
                                            {folderDecks.length === 0 ? (
                                              <div className="py-3 text-center text-xs text-[var(--mute)]">
                                                Empty folder — assign an MCQ set here using its folder selector.
                                              </div>
                                            ) : (
                                              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-2 xl:grid-cols-3">
                                                {folderDecks.map((deck) =>
                                                  renderMcqDeckCard(deck, folder.id)
                                                )}
                                              </div>
                                            )}
                                          </div>
                                        )}
                                      </div>
                                    );
                                  })}

                                  {unfolderedMcqDecks.length > 0 &&
                                    (mcqFolderBundles.length > 0 ? (
                                      <div className="overflow-hidden rounded-xl border border-[var(--line)] bg-[var(--bg)]">
                                        <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5">
                                          <button
                                            type="button"
                                            onClick={() => toggleQuizFolder(`mcq_other:${subjLower}`)}
                                            className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
                                          >
                                            {expandedQuizFolders.has(`mcq_other:${subjLower}`) ? (
                                              <ChevronDown className="h-4 w-4 shrink-0 text-[var(--mute)]" />
                                            ) : (
                                              <ChevronRight className="h-4 w-4 shrink-0 text-[var(--mute)]" />
                                            )}
                                            <Layers className="h-4 w-4 shrink-0 text-[var(--mute)]" />
                                            <span className="truncate text-xs font-bold text-[var(--ink)]">
                                              Other MCQ Sets ({unfolderedMcqDecks.length})
                                            </span>
                                          </button>
                                        </div>
                                        {expandedQuizFolders.has(`mcq_other:${subjLower}`) && (
                                          <div className="border-t border-[var(--line)] bg-[var(--card)] p-3">
                                            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-2 xl:grid-cols-3">
                                              {unfolderedMcqDecks.map((deck) =>
                                                renderMcqDeckCard(deck, '')
                                              )}
                                            </div>
                                          </div>
                                        )}
                                      </div>
                                    ) : (
                                      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-2 xl:grid-cols-3">
                                        {unfolderedMcqDecks.map((deck) =>
                                          renderMcqDeckCard(deck, '')
                                        )}
                                      </div>
                                    ))}
                                </div>
                              )}
                            </section>
                          );
                        })()}
                      </div>
                    </div>
                  )}

                  {/* Inline MCQ Question Set Editor */}
                  {editingMcqDeckId && (
                    <div className="space-y-3 rounded-2xl border border-[var(--e2)]/50 bg-[var(--bg)] p-4">
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--line)] pb-2.5">
                        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                          <span className="text-xs font-bold uppercase tracking-wider text-[var(--e2)]">
                            Editing MCQ Set:
                          </span>
                          <input
                            type="text"
                            value={editingMcqTitle}
                            onChange={(e) => setEditingMcqTitle(e.target.value)}
                            className="sd-input max-w-xs py-1.5 text-sm font-bold"
                            placeholder="Set title"
                          />
                          <LiveSubjectSelect
                            value={editingMcqSubject}
                            onChange={setEditingMcqSubject}
                            subjects={mcqSubjectSuggestions}
                            onCreateSubject={ensureMcqSubjectRegistered}
                            compact
                          />
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              setEditingMcqCards((prev) => [
                                ...prev,
                                {
                                  id: makeId('new_mc'),
                                  question: '',
                                  answer: '',
                                  section: 'General',
                                  options: ['', '', '', ''],
                                  correctIndex: 0,
                                },
                              ])
                            }
                            className="sd-btn px-2.5 py-1.5 text-xs"
                          >
                            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Add Question</span>
                          </button>
                          <button
                            type="button"
                            disabled={savingMcqEdit || loadingEditMcq}
                            onClick={() => void handleSaveEditedMcqDeck()}
                            className="sd-btn-pri px-3 py-1.5 text-xs disabled:opacity-50"
                          >
                            <Check className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>{savingMcqEdit ? 'Saving…' : 'Save Changes'}</span>
                          </button>
                          <button
                            type="button"
                            disabled={savingMcqEdit}
                            onClick={() => {
                              if (!savingMcqEdit) {
                                setEditingMcqDeckId(null);
                                setErrorMsg(null);
                              }
                            }}
                            className="sd-btn px-2.5 py-1.5 text-xs disabled:opacity-50"
                          >
                            Cancel
                          </button>
                        </div>
                      </div>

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

                      {loadingEditMcq ? (
                        <div className="py-6 text-center text-xs text-[var(--mute)]">
                          Loading questions…
                        </div>
                      ) : (
                        <div className="max-h-96 space-y-3 overflow-y-auto pr-1">
                          {editingMcqCards.map((mc, qIdx) => (
                            <div
                              key={mc.id}
                              className="space-y-2 rounded-xl border border-[var(--line)] bg-[var(--card)] p-3 text-xs"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="font-mono-num font-bold text-[var(--mute)]">
                                  Question {qIdx + 1}
                                </span>
                                <div className="flex items-center gap-2">
                                  <input
                                    type="text"
                                    value={mc.section}
                                    onChange={(e) => {
                                      const val = e.target.value;
                                      setEditingMcqCards((prev) =>
                                        prev.map((row) =>
                                          row.id === mc.id ? { ...row, section: val } : row
                                        )
                                      );
                                    }}
                                    placeholder="Section"
                                    className="sd-input w-36 py-1 text-[11px]"
                                  />
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setEditingMcqCards((prev) =>
                                        prev.filter((row) => row.id !== mc.id)
                                      )
                                    }
                                    className="sd-btn p-1 text-[var(--bad)]"
                                    title="Delete question"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                                  </button>
                                </div>
                              </div>

                              <input
                                type="text"
                                value={mc.question}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setEditingMcqCards((prev) =>
                                    prev.map((row) =>
                                      row.id === mc.id ? { ...row, question: val } : row
                                    )
                                  );
                                }}
                                placeholder="Enter question prompt…"
                                className="sd-input py-1.5 text-xs font-semibold"
                              />

                              <div className="grid gap-2 sm:grid-cols-2">
                                {mc.options.map((optVal, optIdx) => {
                                  const isAns = mc.correctIndex === optIdx;
                                  return (
                                    <div
                                      key={optIdx}
                                      className={`flex items-center gap-2 rounded-lg border p-1.5 ${
                                        isAns
                                          ? 'border-[var(--ok)] bg-[color-mix(in_srgb,var(--ok)_9%,var(--bg))]'
                                          : 'border-[var(--line)] bg-[var(--bg)]'
                                      }`}
                                    >
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setEditingMcqCards((prev) =>
                                            prev.map((row) =>
                                              row.id === mc.id
                                                ? { ...row, correctIndex: optIdx, answer: row.options[optIdx] || '' }
                                                : row
                                            )
                                          )
                                        }
                                        title="Set as correct option"
                                        className={`font-mono-num flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded border text-[11px] font-bold ${
                                          isAns
                                            ? 'border-[var(--ok)] bg-[var(--ok)] text-white'
                                            : 'border-[var(--line)] bg-[var(--card)] text-[var(--mute)]'
                                        }`}
                                      >
                                        {String.fromCharCode(65 + optIdx)}
                                      </button>
                                      <input
                                        type="text"
                                        value={optVal}
                                        onChange={(e) => {
                                          const nextText = e.target.value;
                                          setEditingMcqCards((prev) =>
                                            prev.map((row) => {
                                              if (row.id !== mc.id) return row;
                                              const nextOpts = [...row.options];
                                              nextOpts[optIdx] = nextText;
                                              return {
                                                ...row,
                                                options: nextOpts,
                                                answer: row.correctIndex === optIdx ? nextText : row.answer,
                                              };
                                            })
                                          );
                                        }}
                                        placeholder={`Option ${String.fromCharCode(65 + optIdx)}`}
                                        className="min-w-0 flex-1 bg-transparent text-xs text-[var(--ink)] outline-none"
                                      />
                                    </div>
                                  );
                                })}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Launch Controls for Custom MCQ Sets */}
                {decks.length > 0 && (
                  <form
                    onSubmit={(e) => void handleCreateRoom(e)}
                    className="sd-card space-y-5 p-6"
                  >
                    {renderGameModeSettings(false)}

                    <div className="grid gap-4 sm:grid-cols-3">
                      <label className="block text-xs font-semibold text-[var(--mute)]">
                        Active MCQ Set
                        {selectedMcqDeckIds.length >= 2 ? (
                          <div className="mt-1 rounded-lg border border-[var(--e3)] bg-[var(--bg)] px-3 py-2 text-xs font-semibold text-[var(--e3)]">
                            {selectedMcqDeckIds.length} Sets Combined ({selectedMcqCombinedCardCount} Qs)
                          </div>
                        ) : (
                          <select
                            value={selectedDeckId}
                            onChange={(e) => {
                              const nextId = e.target.value;
                              setSelectedMcqDeckIds([]);
                              setSelectedDeckId(nextId);
                              const found = decks.find((d) => d.id === nextId);
                              setSelectedSections(found ? found.sections.map((s) => s.name) : []);
                            }}
                            className="sd-input mt-1 text-sm"
                          >
                            {decks.map((d) => (
                              <option key={d.id} value={d.id}>
                                {d.title} ({d.cardCount} Qs)
                              </option>
                            ))}
                          </select>
                        )}
                      </label>

                      <label className="block text-xs font-semibold text-[var(--mute)]">
                        Your Host Nickname *
                        <input
                          type="text"
                          maxLength={24}
                          value={hostNickname}
                          onChange={(e) => setHostNickname(e.target.value)}
                          placeholder="Enter nickname"
                          className="sd-input mt-1 text-sm"
                        />
                      </label>

                      <div>
                        <div className="text-xs font-semibold text-[var(--mute)]">Round Timer</div>
                        <div className="mt-1 grid grid-cols-3 gap-2">
                          {([15, 20, 30] as const).map((sec) => (
                            <button
                              key={sec}
                              type="button"
                              onClick={() => setTimerSeconds(sec)}
                              className={`font-mono-num cursor-pointer rounded-lg border py-2 text-sm font-bold transition-colors ${
                                timerSeconds === sec
                                  ? 'border-[var(--ink)] bg-[var(--ink)] text-[var(--bg)]'
                                  : 'border-[var(--line)] bg-[var(--bg)] text-[var(--ink)] hover:border-[var(--mute)]'
                              }`}
                            >
                              {sec}s
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>

                    {selectedMcqDeckIds.length < 2 && selectedDeck && (
                      <div>
                        <div className="mb-2 flex items-center justify-between text-xs font-semibold text-[var(--mute)]">
                          <span>
                            Sections to Play ({selectedSections.length}/{selectedDeck.sections.length}{' '}
                            · {selectedSectionCardCount} questions)
                          </span>
                          <div className="flex gap-3">
                            <button
                              type="button"
                              onClick={() =>
                                setSelectedSections(selectedDeck.sections.map((s) => s.name))
                              }
                              className="cursor-pointer text-[var(--e3)] hover:underline"
                            >
                              Select all
                            </button>
                            <button
                              type="button"
                              onClick={() => setSelectedSections([])}
                              className="cursor-pointer text-[var(--mute)] hover:underline"
                            >
                              Clear
                            </button>
                          </div>
                        </div>

                        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                          {selectedDeck.sections.map((sec) => {
                            const checked = selectedSections.includes(sec.name);
                            return (
                              <label
                                key={sec.name}
                                className={`flex cursor-pointer items-center justify-between rounded-xl border p-3 text-xs transition-colors ${
                                  checked
                                    ? 'border-[var(--e3)] bg-[color-mix(in_srgb,var(--e3)_8%,var(--bg))]'
                                    : 'border-[var(--line)] bg-[var(--bg)]'
                                }`}
                              >
                                <span className="flex min-w-0 items-center gap-2">
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={() =>
                                      setSelectedSections((prev) =>
                                        checked
                                          ? prev.filter((x) => x !== sec.name)
                                          : [...prev, sec.name]
                                      )
                                    }
                                  />
                                  <span className="truncate font-semibold text-[var(--ink)]">
                                    {sec.name}
                                  </span>
                                </span>
                                <span className="font-mono-num shrink-0 text-[var(--mute)]">
                                  {sec.count} Qs
                                </span>
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--line)] pt-4">
                      <span className="text-xs text-[var(--mute)]">
                        Questions &amp; choices are always shuffled when launching a match.
                      </span>
                      <button
                        type="submit"
                        disabled={creatingRoom || selectedMcqCombinedCardCount === 0}
                        className="sd-btn-pri px-5 py-2.5 text-sm whitespace-nowrap disabled:opacity-50"
                      >
                        {creatingRoom ? (
                          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                        ) : gameMode === 'monster-brawl' ? (
                          <Swords className="h-4 w-4" aria-hidden="true" />
                        ) : (
                          <Play className="h-4 w-4" aria-hidden="true" />
                        )}
                        <span>
                          {creatingRoom
                            ? gameMode === 'monster-brawl'
                              ? 'Launching Monster Brawl…'
                              : 'Creating Lobby…'
                            : gameMode === 'monster-brawl'
                            ? `Launch Monster Brawl (${selectedMcqCombinedCardCount} Qs)`
                            : `Create MCQ Lobby (${selectedMcqCombinedCardCount} Qs)`}
                        </span>
                      </button>
                    </div>
                  </form>
                )}
              </>
            )}
          </div>
        )}

        {/* TAB 3: JOIN BY CODE */}
        {subTab === 'join' && (
          <form
            onSubmit={(e) => void handleJoinRoom(e)}
            className="sd-card mx-auto max-w-lg space-y-4 p-6"
          >
            <div>
              <h2 className="font-display text-lg font-bold text-[var(--ink)]">
                Join a Friend&apos;s Live Quiz
              </h2>
              <p className="mt-0.5 text-xs text-[var(--mute)]">
                Enter the 4-letter room code shown on the Host&apos;s screen and pick your nickname.
              </p>
            </div>

            <label className="block text-xs font-semibold text-[var(--mute)]">
              4-Letter Room Code *
              <input
                type="text"
                maxLength={4}
                value={joinCode}
                onChange={(e) => setJoinCode(e.target.value.toUpperCase().replace(/[^A-Z]/g, ''))}
                placeholder="ABCD"
                className="sd-input font-mono-num mt-1 py-3 text-center text-2xl font-extrabold tracking-[0.3em] uppercase"
              />
            </label>

            <label className="block text-xs font-semibold text-[var(--mute)]">
              Your Nickname *
              <input
                type="text"
                maxLength={24}
                value={joinNickname}
                onChange={(e) => setJoinNickname(e.target.value)}
                placeholder="e.g. Alex"
                className="sd-input mt-1 text-sm"
              />
            </label>

            <button
              type="submit"
              disabled={joiningRoom}
              className="sd-btn-pri w-full py-2.5 text-sm disabled:opacity-60"
            >
              {joiningRoom ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  <span>Joining Lobby…</span>
                </>
              ) : (
                <span>Join Room Lobby</span>
              )}
            </button>
          </form>
        )}
      </div>

      <ByokQuickModal
        open={byokModalOpen}
        onClose={() => setByokModalOpen(false)}
        reason="Semantic AI grading for typed answers in Live Quiz uses your own personal API key."
      />
    </div>
  );
}

export const LiveQuizView = memo(LiveQuizViewInner);

interface LiveSubjectSelectProps {
  value: string;
  onChange: (next: string) => void;
  subjects: string[];
  onCreateSubject?: (name: string) => void;
  emptyLabel?: string;
  compact?: boolean;
}

function LiveSubjectSelect({
  value,
  onChange,
  subjects,
  onCreateSubject,
  emptyLabel,
  compact = false,
}: LiveSubjectSelectProps) {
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
            const nextRaw = e.target.value;
            setDraft(nextRaw);
            const clean = nextRaw.trim();
            if (clean) {
              onChange(clean);
            } else {
              onChange(prevValueRef.current);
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
            } else {
              onChange(prevValueRef.current);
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
      className={`sd-input ${compact ? 'w-36 py-1 text-xs' : 'text-sm'}`}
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
