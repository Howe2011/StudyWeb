import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, X } from 'lucide-react';
import {
  onAuthStateChanged,
  sendEmailVerification,
  signInWithPopup,
  signOut,
  User,
} from 'firebase/auth';
import { auth, googleProvider } from './firebase';
import { AppLaunchScreen } from './components/AppLaunchScreen';
import type { CommunityTypeFilter } from './components/CommunityView';
import {
  AssistantLaunchContext,
  buildSearchFromNavigation,
  NavigateOptions,
  parseNavigationFromSearch,
  resolveNavigationTarget,
} from './app/navigation';
import { UNCATEGORIZED_SUBJECT_ID } from './features/practice/practiceCatalog';
import { ErrorBoundary } from './components/ErrorBoundary';
import { FloatingStopwatchTab } from './components/FloatingStopwatchTab';
import { GlobalQuickSearch } from './components/GlobalQuickSearch';
import { HomeDashboardView } from './components/HomeDashboardView';
import { MobileBottomNav } from './components/MobileBottomNav';
import type { PracticeSubMode } from './components/PracticeView';
import type { VaultSection } from './components/ProfileVaultView';
import type { QuizLaunchRequest } from './components/QuizView';
import type { ShareTargetConfig } from './components/ShareItemModal';
import { Sidebar } from './components/Sidebar';
import type { TimerEngineMode } from './components/TimerView';
import { TopBar } from './components/TopBar';
import { OfflineIndicator } from './components/PwaControls';
import { FloatingTimerPipController } from './lib/floatingTimerPip';
import { resetCloudDecksCache } from './lib/liveQuizCloud';
import { notifyMcqDecksUpdated } from './lib/mcqDeckApi';
import { preloadMonsterAssets } from './lib/monsterAssets';
import {
  clearTrustedDeviceKey,
  loadTrustedDeviceKey,
  saveTrustedDeviceKey,
} from './lib/crypto';
import {
  clearCommunityCache,
  fetchUserSharedItems,
  updateCommunityAuthorName,
  updateSharedItem,
} from './lib/communityService';
import {
  BOOTSTRAP_ADMIN_EMAIL,
  createUserAccountWithVault,
  ensureBootstrapAdminRole,
  fetchUserAccount,
  loadEncryptedProfile,
  recordActivity,
  registerOrHeartbeatDevice,
  removeDevice,
  resetSyncMemoryCache,
  rotateVaultPassphrase,
  saveEncryptedProfile,
  subscribeActivity,
  subscribeDevices,
  subscribeEncryptedSyncDocs,
  syncAdaptiveToCloud,
  SyncConflictError,
  syncWorkspaceToCloud,
  unlockVaultWithPassphrase,
  unlockVaultWithRecoveryCode,
  updateDisplayName,
} from './lib/syncService';
import {
  ADAPTIVE_UPDATED_EVENT,
  clearAdaptiveMemoryForScope,
  loadAdaptiveMemoryMap,
  loadAdaptiveResetMap,
  mergeAdaptiveMemoryMaps,
  parseAdaptiveSyncEnvelope,
  saveAdaptiveMemoryMap,
  saveAdaptiveResetMap,
  serializeAdaptiveSyncEnvelope,
  setAdaptiveAccountScope,
} from './lib/adaptivePractice';
import {
  addLoggedStudyMinutes,
  areWorkspacesContentEqual,
  buildDeckSnapshot,
  buildTopicTreeList,
  clearSyncBaseWorkspace,
  clearWorkspaceLocal,
  convertLegacyEntriesToWorkspace,
  createEmptyWorkspace,
  detectHasGuestWorkspaceData,
  dismissLocalConflictBackup,
  hasPendingLocalSync,
  loadLocalConflictBackups,
  loadSyncBaseWorkspace,
  loadWorkspaceFromLocal,
  mergeWorkspaces,
  mergeWorkspacesThreeWay,
  migrateLegacyBrowserStorage,
  normalizeWorkspace,
  recordDeletedTombstones,
  saveLocalConflictBackup,
  saveSyncBaseWorkspace,
  saveWorkspaceToLocal,
  setPendingLocalSync,
} from './lib/workspaceStore';
import { cleanupBlankNotes } from './lib/notesExplorer';
import {
  AppearanceSettings,
  DecryptedProfile,
  LiveTimerState,
  PlannerSubTab,
  SharedFlashcardLink,
  SharedStudyItem,
  StopwatchState,
  StudyTopic,
  UserAccountDoc,
  UserActivityDoc,
  UserDeviceDoc,
  WorkspaceConflictRecord,
  WorkspaceData,
  WorkspaceTab,
} from './types';

const LazyAuthVaultModal = lazy(() =>
  import('./components/AuthVaultModal').then((m) => ({ default: m.AuthVaultModal }))
);
const LazyCustomizeModal = lazy(() =>
  import('./components/CustomizeModal').then((m) => ({ default: m.CustomizeModal }))
);
const LazyDailyBriefingModal = lazy(() =>
  import('./components/DailyBriefingModal').then((m) => ({ default: m.DailyBriefingModal }))
);
const LazyNotebookLmImportModal = lazy(() =>
  import('./components/NotebookLmImportModal').then((m) => ({ default: m.NotebookLmImportModal }))
);
const LazyShareItemModal = lazy(() =>
  import('./components/ShareItemModal').then((m) => ({ default: m.ShareItemModal }))
);
const LazyUniversalImportModal = lazy(() =>
  import('./components/UniversalImportModal').then((m) => ({ default: m.UniversalImportModal }))
);

const LazySubjectsView = lazy(() =>
  import('./components/SubjectsView').then((m) => ({ default: m.SubjectsView }))
);
const LazyLibraryView = lazy(() =>
  import('./components/LibraryView').then((m) => ({ default: m.LibraryView }))
);
const LazyNotesStudioView = lazy(() =>
  import('./components/NotesStudioView').then((m) => ({ default: m.NotesStudioView }))
);
const LazyCalendarView = lazy(() =>
  import('./components/CalendarView').then((m) => ({ default: m.CalendarView }))
);
const LazyPlannerView = lazy(() =>
  import('./components/PlannerView').then((m) => ({ default: m.PlannerView }))
);
const LazyTimerView = lazy(() =>
  import('./components/TimerView').then((m) => ({ default: m.TimerView }))
);
const LazyCommunityView = lazy(() =>
  import('./components/CommunityView').then((m) => ({ default: m.CommunityView }))
);
const LazyProgressView = lazy(() =>
  import('./components/ProgressView').then((m) => ({ default: m.ProgressView }))
);
const LazyProfileVaultView = lazy(() =>
  import('./components/ProfileVaultView').then((m) => ({ default: m.ProfileVaultView }))
);
const LazyPracticeView = lazy(() =>
  import('./components/PracticeView').then((m) => ({ default: m.PracticeView }))
);
const LazyAssistantView = lazy(() =>
  import('./components/AssistantView').then((m) => ({ default: m.AssistantView }))
);

function RouteViewFallback() {
  return (
    <div
      className="flex h-full w-full items-center justify-center p-8 text-xs font-medium text-[var(--muted)]"
      role="status"
      aria-live="polite"
    >
      <div className="flex items-center gap-2.5">
        <span className="h-4 w-4 animate-spin rounded-full border-2 border-[var(--line)] border-t-[var(--brand)]" />
        <span>Loading view…</span>
      </div>
    </div>
  );
}

const MemoSidebar = memo(Sidebar);
const MemoTopBar = memo(TopBar);
const MemoHomeDashboardView = memo(HomeDashboardView);
const MemoSubjectsView = memo(LazySubjectsView);
const MemoLibraryView = memo(LazyLibraryView);
const MemoNotesStudioView = memo(LazyNotesStudioView);
const MemoCalendarView = memo(LazyCalendarView);
const MemoPlannerView = memo(LazyPlannerView);
const MemoCommunityView = memo(LazyCommunityView);
const MemoProgressView = memo(LazyProgressView);
const MemoProfileVaultView = memo(LazyProfileVaultView);
const MemoAssistantView = memo(LazyAssistantView);
const MemoMobileBottomNav = memo(MobileBottomNav);

const DEFAULT_LOOK: AppearanceSettings = {
  th: '',
  pal: '',
  uiStyle: '',
  zm: 100,
  lh: 15,
  mw: '',
  ff: '',
};

const VALID_UI_STYLES = new Set([
  '',
  'big-study',
  'tactile',
  'floating',
  'editorial',
  'brutalist',
]);

const VALID_PALETTES = new Set([
  '',
  'paper',
  'sage',
  'contrast',
  'ocean',
  'lavender',
  'rose',
  'sand',
  'nord',
  'emerald',
  'custom',
]);

const DEFAULT_CUSTOM_THEME = {
  bg: '#F2F4F7',
  card: '#FFFFFF',
  ink: '#17202E',
  accent: '#2F5F8A',
  line: '#CBD2DC',
};

function sanitizeHex(val: unknown, fallback: string): string {
  const s = typeof val === 'string' ? val.trim() : '';
  return /^#[0-9a-fA-F]{6}$/.test(s) ? s.toUpperCase() : fallback;
}

function isHexDark(hex: string): boolean {
  const m = hex.match(/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
  if (!m) return false;
  const r = parseInt(m[1], 16) / 255;
  const g = parseInt(m[2], 16) / 255;
  const b = parseInt(m[3], 16) / 255;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.45;
}

function mixHexColors(hexA: string, hexB: string, weightA = 0.65): string {
  const parse = (h: string) => {
    const clean = h.replace('#', '');
    return [
      parseInt(clean.slice(0, 2), 16),
      parseInt(clean.slice(2, 4), 16),
      parseInt(clean.slice(4, 6), 16),
    ];
  };
  const [r1, g1, b1] = parse(sanitizeHex(hexA, '#17202E'));
  const [r2, g2, b2] = parse(sanitizeHex(hexB, '#FFFFFF'));
  const r = Math.round(r1 * weightA + r2 * (1 - weightA));
  const g = Math.round(g1 * weightA + g2 * (1 - weightA));
  const b = Math.round(b1 * weightA + b2 * (1 - weightA));
  return `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

function sanitizeThemeColorSet(
  raw: Partial<{ bg: string; card: string; ink: string; accent: string; line: string }> | undefined
) {
  if (!raw || typeof raw !== 'object') return undefined;
  return {
    bg: sanitizeHex(raw.bg, DEFAULT_CUSTOM_THEME.bg),
    card: sanitizeHex(raw.card, DEFAULT_CUSTOM_THEME.card),
    ink: sanitizeHex(raw.ink, DEFAULT_CUSTOM_THEME.ink),
    accent: sanitizeHex(raw.accent, DEFAULT_CUSTOM_THEME.accent),
    line: sanitizeHex(raw.line, DEFAULT_CUSTOM_THEME.line),
  };
}

function normalizeCustomThemeTokens(
  raw:
    | Partial<{
        bg: string;
        card: string;
        ink: string;
        accent: string;
        line: string;
        light?: Partial<{ bg: string; card: string; ink: string; accent: string; line: string }>;
        dark?: Partial<{ bg: string; card: string; ink: string; accent: string; line: string }>;
      }>
    | undefined
) {
  const base = sanitizeThemeColorSet(raw);
  if (!base) return undefined;
  const light = sanitizeThemeColorSet(raw?.light);
  const dark = sanitizeThemeColorSet(raw?.dark);
  return {
    ...base,
    ...(light ? { light } : {}),
    ...(dark ? { dark } : {}),
  };
}

function normalizeLook(raw: Partial<AppearanceSettings> | null | undefined): AppearanceSettings {
  const th = raw?.th === 'light' || raw?.th === 'dark' ? raw.th : '';
  const pal =
    typeof raw?.pal === 'string' && VALID_PALETTES.has(raw.pal)
      ? (raw.pal as AppearanceSettings['pal'])
      : '';
  const uiStyle =
    typeof raw?.uiStyle === 'string' && VALID_UI_STYLES.has(raw.uiStyle)
      ? (raw.uiStyle as AppearanceSettings['uiStyle'])
      : '';
  const zm = typeof raw?.zm === 'number' && raw.zm >= 85 && raw.zm <= 150 ? raw.zm : 100;
  const lh = typeof raw?.lh === 'number' && raw.lh >= 12 && raw.lh <= 24 ? raw.lh : 15;
  const mw = typeof raw?.mw === 'string' ? raw.mw : '';
  const ff = typeof raw?.ff === 'string' ? raw.ff : '';
  const customTheme = normalizeCustomThemeTokens(raw?.customTheme);
  const savedThemes = Array.isArray(raw?.savedThemes)
    ? raw.savedThemes
        .filter((t) => t && typeof t.id === 'string' && typeof t.name === 'string' && t.tokens)
        .slice(0, 16)
        .map((t) => {
          const normalizedTokens = normalizeCustomThemeTokens(t.tokens);
          if (!normalizedTokens) return null;
          return {
            id: t.id,
            name: t.name.trim().slice(0, 36) || 'Custom Theme',
            tokens: normalizedTokens,
          };
        })
        .filter((t): t is NonNullable<typeof t> => Boolean(t))
    : undefined;

  return {
    th,
    pal,
    uiStyle,
    zm,
    lh,
    mw,
    ff,
    ...(customTheme ? { customTheme } : {}),
    ...(savedThemes && savedThemes.length ? { savedThemes } : {}),
  };
}

function loadInitialLook(): AppearanceSettings {
  try {
    const saved = localStorage.getItem('studydeck_look');
    if (saved) return normalizeLook(JSON.parse(saved) as Partial<AppearanceSettings>);
    const revLook = localStorage.getItem('look');
    if (revLook) return normalizeLook(JSON.parse(revLook) as Partial<AppearanceSettings>);
    const legacyShellTheme = localStorage.getItem('studydeck_shell_theme');
    if (legacyShellTheme === 'light' || legacyShellTheme === 'dark') {
      return { ...DEFAULT_LOOK, th: legacyShellTheme };
    }
  } catch {
    // ignore
  }
  return { ...DEFAULT_LOOK };
}

function readInitialShareCode(): string | null {
  try {
    const params = new URLSearchParams(window.location.search);
    const code = params.get('share');
    if (code && code.trim()) {
      return code.trim().toUpperCase();
    }
  } catch {
    // ignore
  }
  return null;
}

function getLocalCalendarDateIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate()
  ).padStart(2, '0')}`;
}

function dailyBriefingStorageKey(uid?: string | null): string {
  return `studyweb_daily_briefing_dismissed:${uid || 'local'}`;
}

type PageSidebarKey = 'subjects' | 'notes' | 'practice' | 'calendar' | 'planner' | 'assistant';

const PAGE_SIDEBAR_STORAGE_KEYS: Record<PageSidebarKey, string> = {
  subjects: 'studydeck_subjects_sidebar_collapsed',
  notes: 'studydeck_notes_sidebar_collapsed',
  practice: 'studydeck_practice_sidebar_collapsed',
  calendar: 'studydeck_calendar_sidebar_collapsed',
  planner: 'studydeck_planner_sidebar_collapsed',
  assistant: 'studydeck_assistant_sidebar_collapsed',
};

function loadInitialPageSidebarsCollapsed(): Record<PageSidebarKey, boolean> {
  const result: Record<PageSidebarKey, boolean> = {
    subjects: false,
    notes: false,
    practice: false,
    calendar: false,
    planner: false,
    assistant: false,
  };
  try {
    (Object.keys(PAGE_SIDEBAR_STORAGE_KEYS) as PageSidebarKey[]).forEach((key) => {
      result[key] = localStorage.getItem(PAGE_SIDEBAR_STORAGE_KEYS[key]) === '1';
    });
  } catch {
    // ignore storage read errors
  }
  return result;
}

export default function App() {
  const [initialRoute] = useState(() =>
    typeof window !== 'undefined'
      ? parseNavigationFromSearch(window.location.search)
      : { hasExplicitRoute: false, activeTab: 'home' as WorkspaceTab, practiceMode: 'library' as PracticeSubMode }
  );
  const [initialShareCode, setInitialShareCode] = useState<string | null>(
    () => initialRoute.shareCode || readInitialShareCode()
  );
  const [activeTab, setActiveTab] = useState<WorkspaceTab>(() => initialRoute.activeTab);
  const [practiceMounted, setPracticeMounted] = useState<boolean>(() => {
    try {
      return (
        initialRoute.activeTab === 'practice' ||
        Boolean(sessionStorage.getItem('studydeck_live_quiz_session'))
      );
    } catch {
      return initialRoute.activeTab === 'practice';
    }
  });
  const [practiceMode, setPracticeMode] = useState<PracticeSubMode>(
    () => initialRoute.practiceMode
  );
  const [practiceModeNonce, setPracticeModeNonce] = useState(0);
  const [selectedDeckId, setSelectedDeckId] = useState<string | null>(
    () => initialRoute.deckId || null
  );
  const [selectedItemId, setSelectedItemId] = useState<string | null>(
    () => initialRoute.itemId || null
  );
  const [launchDeckRequest, setLaunchDeckRequest] = useState<{
    deckId?: string;
    itemId?: string;
    mode: PracticeSubMode;
    subjectId?: string;
    nonce: number;
  } | null>(() =>
    initialRoute.activeTab === 'practice' &&
    (initialRoute.deckId || initialRoute.practiceMode === 'mcq' || initialRoute.practiceMode === 'mixed')
      ? {
          deckId: initialRoute.deckId,
          itemId: initialRoute.itemId,
          mode: initialRoute.practiceMode,
          subjectId: initialRoute.subjectId,
          nonce: 1,
        }
      : null
  );
  const [calendarFocusDate, setCalendarFocusDate] = useState<string | null>(
    () => initialRoute.dateIso || null
  );
  const [pendingQuizLaunch, setPendingQuizLaunch] = useState<QuizLaunchRequest | null>(null);
  useEffect(() => {
    if (
      activeTab === 'practice' ||
      activeTab === 'flashcards' ||
      activeTab === 'mcq' ||
      activeTab === 'quiz'
    ) {
      setPracticeMounted(true);
    }
  }, [activeTab]);
  const [plannerSubTab, setPlannerSubTab] = useState<PlannerSubTab>(
    () => initialRoute.plannerSubTab || 'todo'
  );
  const [vaultSection, setVaultSection] = useState<VaultSection>(
    () => initialRoute.vaultSection || 'account'
  );
  const [quickSearchOpen, setQuickSearchOpen] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setQuickSearchOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const [workspace, setWorkspace] = useState<WorkspaceData>(
    () => migrateLegacyBrowserStorage().workspace
  );
  const [selectedSubjectId, setSelectedSubjectId] = useState<string>(() => {
    if (
      initialRoute.subjectId &&
      workspace.subjects.some((s) => s.id === initialRoute.subjectId)
    ) {
      return initialRoute.subjectId;
    }
    return workspace.subjects[0]?.id || '';
  });
  const [selectedTopicId, setSelectedTopicId] = useState<string | null>(() => {
    if (
      initialRoute.topicId &&
      workspace.topics.some((t) => t.id === initialRoute.topicId)
    ) {
      return initialRoute.topicId;
    }
    return null;
  });
  const suppressHistoryPushRef = useRef<boolean>(false);
  const hasInitializedHistoryRef = useRef<boolean>(false);
  const selectedSubjectIdRef = useRef<string>(selectedSubjectId);
  selectedSubjectIdRef.current = selectedSubjectId;
  const lastNotesLocationRef = useRef<{ subjectId: string; topicId: string | null }>((() => {
    try {
      const raw = sessionStorage.getItem('studydeck_last_notes_loc');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          return {
            subjectId: typeof parsed.subjectId === 'string' ? parsed.subjectId : '',
            topicId: typeof parsed.topicId === 'string' ? parsed.topicId : null,
          };
        }
      }
    } catch {
      // ignore storage errors
    }
    return { subjectId: '', topicId: null };
  })());
  const [flashcardTopicLaunch, setFlashcardTopicLaunch] = useState<{
    topicId: string;
    autoStart: boolean;
    nonce: number;
  } | null>(null);
  const [pendingAssistantContext, setPendingAssistantContext] =
    useState<AssistantLaunchContext | null>(null);
  const [communityTypeFilter, setCommunityTypeFilter] = useState<CommunityTypeFilter | null>(null);
  const [openQuickAddSignal, setOpenQuickAddSignal] = useState(false);

  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('studydeck_sidebar_collapsed') === '1';
    } catch {
      return false;
    }
  });
  const [pageSidebarsCollapsed, setPageSidebarsCollapsed] = useState<Record<PageSidebarKey, boolean>>(
    () => loadInitialPageSidebarsCollapsed()
  );
  const [practiceLibrarySidebarActive, setPracticeLibrarySidebarActive] = useState<boolean>(true);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState<boolean>(false);
  const [systemPrefersDark, setSystemPrefersDark] = useState<boolean>(() =>
    typeof window !== 'undefined' && window.matchMedia
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
      : false
  );
  const [look, setLook] = useState<AppearanceSettings>(() => loadInitialLook());
  const [customizeOpen, setCustomizeOpen] = useState(false);
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [notebookLmModalOpen, setNotebookLmModalOpen] = useState(false);
  const [shareTarget, setShareTarget] = useState<ShareTargetConfig | null>(null);
  const [userSharedItems, setUserSharedItems] = useState<SharedStudyItem[]>([]);
  const [userSharedLoadedUid, setUserSharedLoadedUid] = useState<string | null>(null);

  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [account, setAccount] = useState<UserAccountDoc | null>(null);
  const [dek, setDek] = useState<CryptoKey | null>(null);
  const [profile, setProfile] = useState<DecryptedProfile | null>(null);
  const [devices, setDevices] = useState<UserDeviceDoc[]>([]);
  const [activity, setActivity] = useState<UserActivityDoc[]>([]);
  const [chunkCount, setChunkCount] = useState(0);

  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [briefingTodayIso, setBriefingTodayIso] = useState<string>(() => getLocalCalendarDateIso());
  const [dailyBriefingOpen, setDailyBriefingOpen] = useState<boolean>(() => {
    try {
      const today = getLocalCalendarDateIso();
      return localStorage.getItem(dailyBriefingStorageKey(null)) !== today;
    } catch {
      return false;
    }
  });

  useEffect(() => {
    const checkForNewDay = () => {
      const today = getLocalCalendarDateIso();
      setBriefingTodayIso(today);
      try {
        const key = dailyBriefingStorageKey(firebaseUser?.uid);
        const localKey = dailyBriefingStorageKey(null);
        const dismissed =
          localStorage.getItem(key) === today || localStorage.getItem(localKey) === today;
        setDailyBriefingOpen(!dismissed);
      } catch {
        // ignore storage errors
      }
    };

    checkForNewDay();

    const onVisibility = () => {
      if (document.visibilityState === 'visible') checkForNewDay();
    };
    const onFocus = () => checkForNewDay();

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', onFocus);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', onFocus);
    };
  }, [firebaseUser?.uid]);

  const handleDismissDailyBriefing = useCallback(() => {
    const today = getLocalCalendarDateIso();
    setDailyBriefingOpen(false);
    try {
      localStorage.setItem(dailyBriefingStorageKey(null), today);
      if (firebaseUser?.uid) {
        localStorage.setItem(dailyBriefingStorageKey(firebaseUser.uid), today);
      }
    } catch {
      // ignore storage errors
    }
  }, [firebaseUser?.uid]);

  const [accountLoadError, setAccountLoadError] = useState<string | null>(null);
  const [syncErrorMessage, setSyncErrorMessage] = useState<string | null>(null);
  const [syncState, setSyncState] = useState<'idle' | 'syncing' | 'synced' | 'error' | 'offline'>(
    navigator.onLine ? 'idle' : 'offline'
  );
  const [hasGuestData, setHasGuestData] = useState<boolean>(() => detectHasGuestWorkspaceData());

  // Global live Focus Timer & Pomodoro state
  const [timerMode, setTimerMode] = useState<TimerEngineMode>('timer');
  const [timerDurationMins, setTimerDurationMins] = useState<number>(25);
  const [timerRemainingSec, setTimerRemainingSec] = useState<number>(25 * 60);
  const [timerRunning, setTimerRunning] = useState<boolean>(false);
  const [timerSubject, setTimerSubject] = useState<string>('General Study');
  const [pomoFocusMins, setPomoFocusMins] = useState<number>(25);
  const [pomoBreakMins, setPomoBreakMins] = useState<number>(5);
  const [pomoPhase, setPomoPhase] = useState<'focus' | 'break'>('focus');
  const [pomoRound, setPomoRound] = useState<number>(1);
  const [timerNotice, setTimerNotice] = useState<string | null>(null);
  const [autoFloatOnLeave, setAutoFloatOnLeave] = useState<boolean>(() => {
    try {
      return localStorage.getItem('studydeck_auto_float_pip') !== '0';
    } catch {
      return true;
    }
  });
  const [floatingPipOpen, setFloatingPipOpen] = useState<boolean>(false);
  const [floatingPipKind, setFloatingPipKind] = useState<'document-pip' | 'video-pip' | null>(null);

  // Global persistent Stopwatch (follows user across all tabs)
  const [swState, setSwState] = useState<{
    running: boolean;
    accumulatedMs: number;
    startedAtMs: number | null;
    subjectId?: string;
    subjectName: string;
    topicId?: string;
    topicName?: string;
    laps: number[];
    dismissed: boolean;
  }>(() => {
    try {
      const raw = localStorage.getItem('studydeck_stopwatch_v1');
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<{
          running: boolean;
          accumulatedMs: number;
          startedAtMs: number | null;
          subjectId?: string;
          subjectName: string;
          topicId?: string;
          topicName?: string;
          laps: number[];
          dismissed: boolean;
        }>;
        return {
          running: Boolean(parsed.running && typeof parsed.startedAtMs === 'number'),
          accumulatedMs: Number(parsed.accumulatedMs) || 0,
          startedAtMs:
            parsed.running && typeof parsed.startedAtMs === 'number' ? parsed.startedAtMs : null,
          subjectId: typeof parsed.subjectId === 'string' ? parsed.subjectId : undefined,
          subjectName:
            typeof parsed.subjectName === 'string' && parsed.subjectName.trim()
              ? parsed.subjectName
              : 'General Study',
          topicId: typeof parsed.topicId === 'string' ? parsed.topicId : undefined,
          topicName: typeof parsed.topicName === 'string' ? parsed.topicName : undefined,
          laps: Array.isArray(parsed.laps) ? parsed.laps.map(Number).filter(Number.isFinite) : [],
          dismissed: Boolean(parsed.dismissed),
        };
      }
    } catch {
      // ignore storage read error
    }
    return {
      running: false,
      accumulatedMs: 0,
      startedAtMs: null,
      subjectName: 'General Study',
      laps: [],
      dismissed: false,
    };
  });
  const [swNowMs, setSwNowMs] = useState<number>(() => Date.now());
  const [swToast, setSwToast] = useState<string | null>(null);
  const [importToast, setImportToast] = useState<string | null>(null);

  useEffect(() => {
    if (!importToast) return;
    const id = window.setTimeout(() => setImportToast(null), 4500);
    return () => window.clearTimeout(id);
  }, [importToast]);

  const [conflictBackups, setConflictBackups] = useState<WorkspaceConflictRecord[]>([]);
  const localDirtyRef = useRef<boolean>(false);
  const suppressAdaptiveSyncRef = useRef<boolean>(false);
  const adaptiveSyncTimerRef = useRef<number | null>(null);
  const cloudHydratedRef = useRef<boolean>(false);
  const lastAuthUidRef = useRef<string | null | undefined>(undefined);
  const syncTimerRef = useRef<number | null>(null);
  const latestWorkspaceRef = useRef<WorkspaceData>(workspace);
  latestWorkspaceRef.current = workspace;

  // Startup preloading gate (fonts, auth, initial encrypted cloud sync)
  const [fontsReady, setFontsReady] = useState<boolean>(false);
  const [authResolved, setAuthResolved] = useState<boolean>(false);
  const [cloudSettled, setCloudSettled] = useState<boolean>(false);
  const [bootTimedOut, setBootTimedOut] = useState<boolean>(false);
  const [bootReady, setBootReady] = useState<boolean>(false);
  const [bootMounted, setBootMounted] = useState<boolean>(true);

  useEffect(() => {
    let alive = true;

    if (document.fonts && document.fonts.ready) {
      document.fonts.ready
        .then(() => {
          if (alive) setFontsReady(true);
        })
        .catch(() => {
          if (alive) setFontsReady(true);
        });
    } else {
      setFontsReady(true);
    }

    // Hard startup fail-safe so slow/offline connections never hang on splash
    const hardCap = window.setTimeout(() => {
      if (alive) setBootTimedOut(true);
    }, 1400);

    return () => {
      alive = false;
      window.clearTimeout(hardCap);
    };
  }, []);

  useEffect(() => {
    if (bootReady) return;
    if (bootTimedOut || (fontsReady && authResolved && cloudSettled)) {
      setBootReady(true);
    }
  }, [bootReady, bootTimedOut, fontsReady, authResolved, cloudSettled]);

  // Warm Monster Brawl sprites only on idle after startup so landing is instantaneous
  useEffect(() => {
    if (!bootReady) return;
    let cancelled = false;
    const warm = () => {
      if (!cancelled) void preloadMonsterAssets().catch(() => {});
    };
    const w = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof w.requestIdleCallback === 'function') {
      const id = w.requestIdleCallback(warm, { timeout: 2500 });
      return () => {
        cancelled = true;
        w.cancelIdleCallback?.(id);
      };
    }
    const timer = window.setTimeout(warm, 1800);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [bootReady]);

  useEffect(() => {
    if (!bootReady || !bootMounted) return;
    const timer = window.setTimeout(() => setBootMounted(false), 200);
    return () => window.clearTimeout(timer);
  }, [bootReady, bootMounted]);

  const bootProgress = useMemo(() => {
    if (bootReady) return 1;
    let p = 0.2;
    if (fontsReady) p += 0.24;
    if (authResolved) p += 0.3;
    if (cloudSettled) p += 0.24;
    return Math.min(0.98, p);
  }, [bootReady, fontsReady, authResolved, cloudSettled]);

  const bootStatusLabel = useMemo(() => {
    if (bootReady) return 'Workspace ready';
    if (!fontsReady) return 'Loading typography & theme…';
    if (!authResolved) return 'Checking account & encrypted sync…';
    if (!cloudSettled) return 'Hydrating study library…';
    return 'Opening workspace…';
  }, [bootReady, fontsReady, authResolved, cloudSettled]);

  // Keep selectedSubjectId valid (preserve 'ALL', Uncategorized, and MCQ-only virtual subject scopes)
  useEffect(() => {
    const isSpecialScope =
      selectedSubjectId === 'ALL' ||
      selectedSubjectId === UNCATEGORIZED_SUBJECT_ID ||
      selectedSubjectId.startsWith('__mcq_subj__:');
    if (isSpecialScope) return;
    if (workspace.subjects.length === 0) {
      if (selectedSubjectId) setSelectedSubjectId('');
      return;
    }
    if (!workspace.subjects.some((s) => s.id === selectedSubjectId)) {
      setSelectedSubjectId(workspace.subjects[0].id);
    }
  }, [workspace.subjects, selectedSubjectId]);

  // Apply unified appearance to document root
  useEffect(() => {
    const root = document.documentElement;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');

    const applyShellTheme = () => {
      setSystemPrefersDark(mq.matches);
      if (look.th === 'light') {
        root.setAttribute('data-theme', 'light');
        root.classList.remove('dark');
      } else if (look.th === 'dark') {
        root.setAttribute('data-theme', 'dark');
        root.classList.add('dark');
      } else {
        root.removeAttribute('data-theme');
        if (mq.matches) root.classList.add('dark');
        else root.classList.remove('dark');
      }

      if (look.pal) root.setAttribute('data-pal', look.pal);
      else root.removeAttribute('data-pal');

      if (look.uiStyle) root.setAttribute('data-style', look.uiStyle);
      else root.removeAttribute('data-style');

      if (look.pal === 'custom' && look.customTheme) {
        const ct = look.customTheme;
        const wantsDark = look.th === 'dark' || (look.th === '' && mq.matches);
        const activeTokens = wantsDark
          ? (ct.dark || (isHexDark(ct.bg) ? ct : undefined) || ct)
          : (ct.light || (!isHexDark(ct.bg) ? ct : undefined) || ct);

        const customDark = isHexDark(activeTokens.bg);
        root.style.setProperty('--bg', activeTokens.bg);
        root.style.setProperty('--card', activeTokens.card);
        root.style.setProperty('--ink', activeTokens.ink);
        root.style.setProperty('--mute', mixHexColors(activeTokens.ink, activeTokens.card, 0.62));
        root.style.setProperty('--line', activeTokens.line);
        root.style.setProperty('--e3', activeTokens.accent);
        root.style.setProperty(
          '--pri-ink',
          isHexDark(activeTokens.accent) ? '#FFFFFF' : '#09101A'
        );
        root.style.setProperty('color-scheme', customDark ? 'dark' : 'light');
        if (customDark) {
          root.setAttribute('data-theme', 'dark');
          root.classList.add('dark');
        } else {
          root.setAttribute('data-theme', 'light');
          root.classList.remove('dark');
        }
      } else {
        root.style.removeProperty('--bg');
        root.style.removeProperty('--card');
        root.style.removeProperty('--ink');
        root.style.removeProperty('--mute');
        root.style.removeProperty('--line');
        root.style.removeProperty('--e3');
        root.style.removeProperty('--pri-ink');
        root.style.removeProperty('color-scheme');
      }

      if (look.mw) root.style.setProperty('--mw', look.mw);
      else root.style.removeProperty('--mw');

      if (look.ff) root.style.setProperty('--ff', look.ff);
      else root.style.removeProperty('--ff');

      if (look.lh !== 15) root.style.setProperty('--lh', (look.lh / 10).toFixed(2));
      else root.style.removeProperty('--lh');

      const styleScale = look.uiStyle === 'big-study' ? 1.18 : 1;
      root.style.fontSize = `${Math.min(25, Math.max(13, Math.round((look.zm / 100) * 16 * styleScale)))}px`;
    };

    applyShellTheme();
    mq.addEventListener('change', applyShellTheme);

    try {
      localStorage.setItem('studydeck_look', JSON.stringify(look));
    } catch {
      // ignore
    }

    return () => mq.removeEventListener('change', applyShellTheme);
  }, [look]);

  const isAccountSuspended = Boolean(
    account?.disabled &&
      firebaseUser?.email?.toLowerCase() !== BOOTSTRAP_ADMIN_EMAIL.toLowerCase()
  );

  const vaultUnlocked = useMemo(() => Boolean(firebaseUser && account && dek), [
    firebaseUser,
    account,
    dek,
  ]);

  // Network status listener + offline pending sync flush on reconnect
  useEffect(() => {
    const onOnline = () => {
      setSyncState((s) => (s === 'offline' ? 'idle' : s));
      if (!vaultUnlocked || !firebaseUser || !account || !dek || isAccountSuspended) return;
      if (!cloudHydratedRef.current) return;
      const uid = firebaseUser.uid;
      if (localDirtyRef.current || hasPendingLocalSync(uid)) {
        const wsToPush = latestWorkspaceRef.current;
        setSyncState('syncing');
        void syncWorkspaceToCloud({
          uid,
          dek,
          keyVersion: account.keyVersion,
          workspace: wsToPush,
        })
          .then(() => {
            saveSyncBaseWorkspace(uid, wsToPush);
            if (areWorkspacesContentEqual(latestWorkspaceRef.current, wsToPush)) {
              localDirtyRef.current = false;
              setPendingLocalSync(uid, false);
            }
            setSyncState('synced');
            setSyncErrorMessage(null);
          })
          .catch((err) => {
            if (err instanceof SyncConflictError) {
              localDirtyRef.current = true;
              setPendingLocalSync(uid, true);
              setSyncState('syncing');
              setSyncErrorMessage('Another device updated this workspace. Merging changes safely…');
              return;
            }
            console.error(err);
            setSyncState('error');
          });
      }
      void syncAdaptiveToCloud({
        uid,
        dek,
        keyVersion: account.keyVersion,
        adaptiveJson: serializeAdaptiveSyncEnvelope(uid),
      }).catch(console.warn);
    };
    const onOffline = () => setSyncState('offline');
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [vaultUnlocked, firebaseUser, account, dek, isAccountSuspended]);

  const latestUidRef = useRef<string | null>(firebaseUser?.uid || null);
  latestUidRef.current = firebaseUser?.uid || null;
  const localSaveTimerRef = useRef<number | null>(null);
  const pendingLocalSaveRef = useRef<{ workspace: WorkspaceData; uid: string | null } | null>(null);

  const flushPendingLocalSave = useCallback((expectedUid?: string | null) => {
    const toSave = pendingLocalSaveRef.current;
    if (!toSave) return;
    if (expectedUid !== undefined && toSave.uid !== expectedUid) return;
    if (localSaveTimerRef.current) {
      window.clearTimeout(localSaveTimerRef.current);
      localSaveTimerRef.current = null;
    }
    pendingLocalSaveRef.current = null;
    if (toSave.workspace === latestWorkspaceRef.current) {
      saveWorkspaceToLocal(toSave.workspace, toSave.uid);
    }
  }, []);

  // Workspace updater: records deletion tombstones, marks dirty sync state, and debounces localStorage writes
  const updateWorkspace = useCallback((updater: (prev: WorkspaceData) => WorkspaceData) => {
    setWorkspace((prev) => {
      const rawNext = updater(prev);
      if (rawNext === prev) return prev;
      const normalized = normalizeWorkspace(rawNext);
      const next = recordDeletedTombstones(prev, normalized);
      next.updatedAt = new Date().toISOString();
      latestWorkspaceRef.current = next;
      pendingLocalSaveRef.current = { workspace: next, uid: latestUidRef.current };
      localDirtyRef.current = true;
      if (latestUidRef.current) {
        setPendingLocalSync(latestUidRef.current, true);
      }
      return next;
    });
  }, []);

  useEffect(() => {
    const pending = pendingLocalSaveRef.current;
    if (!pending) return;
    if (pending.uid === null) {
      const w = pending.workspace;
      const hasGuest =
        w.subjects.length > 0 ||
        w.flashcards.length > 0 ||
        w.todos.length > 0 ||
        w.topics.length > 0 ||
        (w.calendarBlocks?.length ?? 0) > 0 ||
        (w.studyLog?.length ?? 0) > 0;
      setHasGuestData((prev) => (prev === hasGuest ? prev : hasGuest));
    }
    if (localSaveTimerRef.current) {
      window.clearTimeout(localSaveTimerRef.current);
    }
    localSaveTimerRef.current = window.setTimeout(() => {
      flushPendingLocalSave();
    }, 300);
  }, [workspace, flushPendingLocalSave]);

  useEffect(() => {
    const prevPending = pendingLocalSaveRef.current;
    const nextUid = firebaseUser?.uid || null;
    if (prevPending && prevPending.uid !== nextUid) {
      if (localSaveTimerRef.current) {
        window.clearTimeout(localSaveTimerRef.current);
        localSaveTimerRef.current = null;
      }
      pendingLocalSaveRef.current = null;
      saveWorkspaceToLocal(prevPending.workspace, prevPending.uid);
    }
  }, [firebaseUser?.uid]);

  useEffect(() => {
    const onHide = () => flushPendingLocalSave();
    window.addEventListener('pagehide', onHide);
    window.addEventListener('beforeunload', onHide);
    return () => {
      window.removeEventListener('pagehide', onHide);
      window.removeEventListener('beforeunload', onHide);
      flushPendingLocalSave();
    };
  }, [flushPendingLocalSave]);

  // Debounced encrypted cloud push whenever workspace changes while unlocked
  useEffect(() => {
    if (!vaultUnlocked || !firebaseUser || !account || !dek) return;
    if (isAccountSuspended) {
      setSyncState('error');
      return;
    }
    if (!cloudHydratedRef.current) return;

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setSyncState('offline');
      return;
    }

    if (syncTimerRef.current) {
      window.clearTimeout(syncTimerRef.current);
    }
    const uid = firebaseUser.uid;
    syncTimerRef.current = window.setTimeout(() => {
      const wsToPush = latestWorkspaceRef.current;
      setSyncState('syncing');
      void syncWorkspaceToCloud({
        uid,
        dek,
        keyVersion: account.keyVersion,
        workspace: wsToPush,
      })
        .then(() => {
          saveSyncBaseWorkspace(uid, wsToPush);
          if (
            latestWorkspaceRef.current === wsToPush ||
            areWorkspacesContentEqual(latestWorkspaceRef.current, wsToPush)
          ) {
            localDirtyRef.current = false;
            setPendingLocalSync(uid, false);
          }
          setSyncState('synced');
          setSyncErrorMessage(null);
        })
        .catch((err) => {
          setPendingLocalSync(uid, true);
          localDirtyRef.current = true;
          if (err instanceof SyncConflictError) {
            setSyncState('syncing');
            setSyncErrorMessage('Another device updated this workspace. Merging changes safely…');
            return;
          }
          console.error(err);
          setSyncState(typeof navigator !== 'undefined' && !navigator.onLine ? 'offline' : 'error');
          setSyncErrorMessage(extractReadableFirestoreError(err));
        });
    }, 1500);

    return () => {
      if (syncTimerRef.current) window.clearTimeout(syncTimerRef.current);
    };
  }, [workspace, vaultUnlocked, firebaseUser, account, dek, isAccountSuspended]);

  // Debounced encrypted cloud push whenever adaptive mastery memory updates while unlocked
  useEffect(() => {
    if (!vaultUnlocked || !firebaseUser || !account || !dek || isAccountSuspended) return;
    const uid = firebaseUser.uid;
    const onAdaptiveUpdated = () => {
      if (suppressAdaptiveSyncRef.current) {
        suppressAdaptiveSyncRef.current = false;
        return;
      }
      if (!cloudHydratedRef.current) return;
      if (adaptiveSyncTimerRef.current) {
        window.clearTimeout(adaptiveSyncTimerRef.current);
      }
      adaptiveSyncTimerRef.current = window.setTimeout(() => {
        void syncAdaptiveToCloud({
          uid,
          dek,
          keyVersion: account.keyVersion,
          adaptiveJson: serializeAdaptiveSyncEnvelope(uid),
        }).catch(console.warn);
      }, 1500);
    };
    window.addEventListener(ADAPTIVE_UPDATED_EVENT, onAdaptiveUpdated);
    return () => {
      window.removeEventListener(ADAPTIVE_UPDATED_EVENT, onAdaptiveUpdated);
      if (adaptiveSyncTimerRef.current) {
        window.clearTimeout(adaptiveSyncTimerRef.current);
        adaptiveSyncTimerRef.current = null;
      }
    };
  }, [vaultUnlocked, firebaseUser, account, dek, isAccountSuspended]);

  // Post-hydration, post-sync cleanup of genuinely blank notes (runs once per session/account).
  // Never runs while storage is hydrating, vault is locked, or cloud sync is in flight.
  const bootTimeRef = useRef<number>(Date.now());
  const blankNoteCleanupKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!authResolved || !cloudSettled) return;
    if (firebaseUser) {
      if (!vaultUnlocked || syncState === 'syncing') return;
    }
    const sessionKey = firebaseUser ? `uid:${firebaseUser.uid}` : 'guest';
    if (blankNoteCleanupKeyRef.current === sessionKey) return;
    blankNoteCleanupKeyRef.current = sessionKey;

    updateWorkspace((prev) => {
      const res = cleanupBlankNotes(prev, {
        graceMs: 0,
        maxUpdatedMs: bootTimeRef.current,
      });
      return res.changed ? res.workspace : prev;
    });
  }, [authResolved, cloudSettled, firebaseUser, vaultUnlocked, syncState, updateWorkspace]);

  // Live Focus Timer & Pomodoro tick loop
  useEffect(() => {
    if (!timerRunning) return;
    const id = window.setInterval(() => {
      setTimerRemainingSec((prev) => {
        if (prev <= 1) {
          setTimerRunning(false);
          if (timerMode === 'pomo') {
            if (pomoPhase === 'focus') {
              updateWorkspace((ws) => addLoggedStudyMinutes(ws, pomoFocusMins));
              setPomoPhase('break');
              setTimerDurationMins(pomoBreakMins);
              setTimerNotice(
                `Focus Round ${pomoRound} complete (+${pomoFocusMins}m logged). Break (${pomoBreakMins}m) is ready.`
              );
              return pomoBreakMins * 60;
            }
            setPomoPhase('focus');
            setPomoRound((r) => r + 1);
            setTimerDurationMins(pomoFocusMins);
            setTimerNotice(`Break finished. Round ${pomoRound + 1} focus is ready.`);
            return pomoFocusMins * 60;
          }
          updateWorkspace((ws) => addLoggedStudyMinutes(ws, timerDurationMins));
          setTimerNotice(`Session complete! Logged +${timerDurationMins}m to your study streak.`);
          return timerDurationMins * 60;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [
    timerRunning,
    timerDurationMins,
    timerMode,
    pomoPhase,
    pomoFocusMins,
    pomoBreakMins,
    pomoRound,
    updateWorkspace,
  ]);

  const liveTimer: LiveTimerState = useMemo(() => {
    const mm = String(Math.floor(timerRemainingSec / 60)).padStart(2, '0');
    const ss = String(timerRemainingSec % 60).padStart(2, '0');
    return {
      active: timerRunning || timerRemainingSec < timerDurationMins * 60,
      running: timerRunning,
      text: `${mm}:${ss}`,
      mode: timerMode === 'pomo' ? `Pomo · ${pomoPhase === 'focus' ? 'Focus' : 'Break'}` : 'Focus',
      subject: timerSubject,
    };
  }, [timerRunning, timerRemainingSec, timerDurationMins, timerSubject, timerMode, pomoPhase]);

  const pipControllerRef = useRef<FloatingTimerPipController | null>(null);

  const handleResetTimer = useCallback(
    (mins?: number) => {
      const nextMins = mins ?? timerDurationMins;
      setTimerRunning(false);
      setTimerDurationMins(nextMins);
      setTimerRemainingSec(nextMins * 60);
    },
    [timerDurationMins]
  );

  const handleAddCountdownMins = useCallback((deltaMins: number) => {
    const addedSec = Math.max(60, deltaMins * 60);
    setTimerDurationMins((m) => m + deltaMins);
    setTimerRemainingSec((s) => s + addedSec);
  }, []);

  const handleChangeTimerMode = useCallback(
    (nextMode: TimerEngineMode) => {
      setTimerMode(nextMode);
      if (nextMode === 'pomo') {
        setTimerRunning(false);
        setPomoPhase('focus');
        setTimerDurationMins(pomoFocusMins);
        setTimerRemainingSec(pomoFocusMins * 60);
      } else if (nextMode === 'timer' && timerMode === 'pomo') {
        setTimerRunning(false);
        setTimerDurationMins(25);
        setTimerRemainingSec(25 * 60);
      }
    },
    [pomoFocusMins, timerMode]
  );

  const handleChangePomoFocusMins = useCallback(
    (mins: number) => {
      setPomoFocusMins(mins);
      if (timerMode === 'pomo' && pomoPhase === 'focus') {
        setTimerRunning(false);
        setTimerDurationMins(mins);
        setTimerRemainingSec(mins * 60);
      }
    },
    [timerMode, pomoPhase]
  );

  const handleChangePomoBreakMins = useCallback(
    (mins: number) => {
      setPomoBreakMins(mins);
      if (timerMode === 'pomo' && pomoPhase === 'break') {
        setTimerRunning(false);
        setTimerDurationMins(mins);
        setTimerRemainingSec(mins * 60);
      }
    },
    [timerMode, pomoPhase]
  );

  const handleSkipPomoPhase = useCallback(() => {
    setTimerRunning(false);
    if (pomoPhase === 'focus') {
      setPomoPhase('break');
      setTimerDurationMins(pomoBreakMins);
      setTimerRemainingSec(pomoBreakMins * 60);
    } else {
      setPomoPhase('focus');
      setPomoRound((r) => r + 1);
      setTimerDurationMins(pomoFocusMins);
      setTimerRemainingSec(pomoFocusMins * 60);
    }
  }, [pomoPhase, pomoBreakMins, pomoFocusMins]);

  const handleToggleTimer = useCallback(() => {
    setTimerNotice(null);
    setTimerRunning((r) => {
      const nextRunning = !r;
      if (nextRunning) {
        pipControllerRef.current?.armAutoPipFromGesture();
      }
      return nextRunning;
    });
  }, []);

  // Global Stopwatch tick & persistence
  useEffect(() => {
    try {
      localStorage.setItem('studydeck_stopwatch_v1', JSON.stringify(swState));
    } catch {
      // ignore
    }
  }, [swState]);

  const swStateRef = useRef(swState);
  swStateRef.current = swState;

  useEffect(() => {
    if (!swState.running) return;
    const computeSec = (now: number) => {
      const s = swStateRef.current;
      const activeMs = s.running && s.startedAtMs ? Math.max(0, now - s.startedAtMs) : 0;
      return Math.max(0, Math.floor((s.accumulatedMs + activeMs) / 1000));
    };
    const initialNow = Date.now();
    let lastSec = computeSec(initialNow);
    setSwNowMs(initialNow);
    const id = window.setInterval(() => {
      const now = Date.now();
      const sec = computeSec(now);
      if (sec !== lastSec) {
        lastSec = sec;
        setSwNowMs(now);
      }
    }, 250);
    return () => window.clearInterval(id);
  }, [swState.running]);

  const stopwatch: StopwatchState = useMemo(() => {
    const activeMs =
      swState.running && swState.startedAtMs
        ? Math.max(0, swNowMs - swState.startedAtMs)
        : 0;
    const elapsedSec = Math.max(0, Math.floor((swState.accumulatedMs + activeMs) / 1000));
    const hrs = Math.floor(elapsedSec / 3600);
    const mins = Math.floor((elapsedSec % 3600) / 60);
    const secs = elapsedSec % 60;
    const text =
      hrs > 0
        ? `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
        : `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
    return {
      running: swState.running,
      elapsedSec,
      text,
      subjectId: swState.subjectId,
      subjectName: swState.subjectName,
      topicId: swState.topicId,
      topicName: swState.topicName,
      laps: swState.laps,
      dismissed: swState.dismissed,
    };
  }, [swState, swNowMs]);

  const handleToggleStopwatch = useCallback(() => {
    const now = Date.now();
    setSwNowMs(now);
    setSwState((prev) => {
      if (prev.running) {
        const delta = prev.startedAtMs ? Math.max(0, now - prev.startedAtMs) : 0;
        return {
          ...prev,
          running: false,
          accumulatedMs: prev.accumulatedMs + delta,
          startedAtMs: null,
          dismissed: false,
        };
      }
      pipControllerRef.current?.armAutoPipFromGesture();
      return {
        ...prev,
        running: true,
        startedAtMs: now,
        dismissed: false,
      };
    });
  }, []);

  const handleStartStopwatch = useCallback(
    (ctx: { subjectId?: string; subjectName?: string; topicId?: string; topicName?: string }) => {
      const now = Date.now();
      setSwNowMs(now);
      setSwState((prev) => {
        const nextSubjName = (ctx.subjectName || 'General Study').trim() || 'General Study';
        const sameContext =
          (ctx.subjectId || '') === (prev.subjectId || '') &&
          (ctx.topicId || '') === (prev.topicId || '');

        if (sameContext) {
          if (prev.running) {
            const delta = prev.startedAtMs ? Math.max(0, now - prev.startedAtMs) : 0;
            return {
              ...prev,
              running: false,
              accumulatedMs: prev.accumulatedMs + delta,
              startedAtMs: null,
              dismissed: false,
            };
          }
          return {
            ...prev,
            running: true,
            startedAtMs: now,
            dismissed: false,
          };
        }

        // If stopwatch is already running for the same subject without a specific topic, attach the chosen topic seamlessly
        if (
          prev.running &&
          ctx.topicId &&
          !prev.topicId &&
          ctx.subjectId &&
          ctx.subjectId === prev.subjectId
        ) {
          return {
            ...prev,
            topicId: ctx.topicId,
            topicName: ctx.topicName,
            dismissed: false,
          };
        }

        return {
          running: true,
          accumulatedMs: 0,
          startedAtMs: now,
          subjectId: ctx.subjectId,
          subjectName: nextSubjName,
          topicId: ctx.topicId,
          topicName: ctx.topicName,
          laps: [],
          dismissed: false,
        };
      });
    },
    []
  );

  const handleLapStopwatch = useCallback(() => {
    const now = Date.now();
    setSwState((prev) => {
      const activeMs = prev.running && prev.startedAtMs ? Math.max(0, now - prev.startedAtMs) : 0;
      const sec = Math.floor((prev.accumulatedMs + activeMs) / 1000);
      if (!prev.running && sec === 0) return prev;
      return { ...prev, laps: [sec, ...prev.laps] };
    });
  }, []);

  const handleResetStopwatch = useCallback(() => {
    setSwState((prev) => ({
      ...prev,
      running: false,
      accumulatedMs: 0,
      startedAtMs: null,
      laps: [],
      dismissed: false,
    }));
  }, []);

  const handleStopAndLogStopwatch = useCallback((): number => {
    const now = Date.now();
    const activeMs =
      swState.running && swState.startedAtMs ? Math.max(0, now - swState.startedAtMs) : 0;
    const totalSec = Math.floor((swState.accumulatedMs + activeMs) / 1000);
    const loggedMins = totalSec >= 30 ? Math.max(1, Math.round(totalSec / 60)) : 0;
    if (loggedMins > 0) {
      updateWorkspace((ws) => addLoggedStudyMinutes(ws, loggedMins));
      setSwToast(`Logged +${loggedMins}m to your study streak!`);
      window.setTimeout(() => setSwToast(null), 2800);
    }
    setSwState((prev) => ({
      ...prev,
      running: false,
      accumulatedMs: 0,
      startedAtMs: null,
      laps: [],
      dismissed: false,
    }));
    return loggedMins;
  }, [swState.running, swState.startedAtMs, swState.accumulatedMs, updateWorkspace]);

  const handleDismissStopwatch = useCallback(() => {
    const now = Date.now();
    setSwState((prev) => {
      const delta = prev.running && prev.startedAtMs ? Math.max(0, now - prev.startedAtMs) : 0;
      return {
        ...prev,
        running: false,
        accumulatedMs: prev.accumulatedMs + delta,
        startedAtMs: null,
        dismissed: true,
      };
    });
  }, []);

  const handleChangeStopwatchSubject = useCallback((subjectName: string, subjectId?: string) => {
    setSwState((prev) => {
      const cleanName = subjectName.trim() || 'General Study';
      const subjectChanged = cleanName !== prev.subjectName || subjectId !== prev.subjectId;
      return {
        ...prev,
        subjectName: cleanName,
        subjectId,
        ...(subjectChanged ? { topicId: undefined, topicName: undefined } : {}),
      };
    });
  }, []);

  // Sync cross-tab floating mini timer controller (Document PiP + Canvas Video autoPictureInPicture)
  useEffect(() => {
    const ctrl = new FloatingTimerPipController({
      onToggle: () => {
        if (timerMode === 'stopwatch') handleToggleStopwatch();
        else handleToggleTimer();
      },
      onReset: () => {
        if (timerMode === 'stopwatch') handleResetStopwatch();
        else handleResetTimer();
      },
      onAddFiveMins: () => handleAddCountdownMins(5),
      onLap: () => handleLapStopwatch(),
      onStatusChange: (open, kind) => {
        setFloatingPipOpen(open);
        setFloatingPipKind(kind);
      },
    });
    ctrl.setAutoFloat(autoFloatOnLeave);
    pipControllerRef.current = ctrl;
    return () => {
      ctrl.dispose();
      pipControllerRef.current = null;
    };
    // Initialize controller once; callbacks are refreshed in the effect below
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const ctrl = pipControllerRef.current;
    if (!ctrl) return;
    ctrl.setCallbacks({
      onToggle: () => {
        if (timerMode === 'stopwatch') handleToggleStopwatch();
        else handleToggleTimer();
      },
      onReset: () => {
        if (timerMode === 'stopwatch') handleResetStopwatch();
        else handleResetTimer();
      },
      onAddFiveMins: () => handleAddCountdownMins(5),
      onLap: () => handleLapStopwatch(),
      onStatusChange: (open, kind) => {
        setFloatingPipOpen(open);
        setFloatingPipKind(kind);
      },
    });
    ctrl.setAutoFloat(autoFloatOnLeave);
  }, [
    timerMode,
    autoFloatOnLeave,
    handleToggleStopwatch,
    handleToggleTimer,
    handleResetStopwatch,
    handleResetTimer,
    handleAddCountdownMins,
    handleLapStopwatch,
  ]);

  useEffect(() => {
    const ctrl = pipControllerRef.current;
    if (!ctrl) return;
    const isSw = timerMode === 'stopwatch';
    const totalSec = Math.max(1, timerDurationMins * 60);
    const progress = isSw
      ? Math.min(1, (stopwatch.elapsedSec % 3600) / 3600)
      : Math.max(0, Math.min(1, (totalSec - timerRemainingSec) / totalSec));

    ctrl.updateSnapshot({
      modeKind: timerMode,
      modeLabel: isSw
        ? 'Stopwatch'
        : timerMode === 'pomo'
        ? `${pomoPhase === 'focus' ? 'Focus' : 'Break'} · Round ${pomoRound}`
        : 'Focus Timer',
      subject: isSw
        ? stopwatch.topicName
          ? `${stopwatch.subjectName} · ${stopwatch.topicName}`
          : stopwatch.subjectName
        : timerSubject,
      clockText: isSw ? stopwatch.text : liveTimer.text,
      running: isSw ? stopwatch.running : timerRunning,
      progress,
    });
  }, [
    timerMode,
    timerDurationMins,
    timerRemainingSec,
    timerRunning,
    timerSubject,
    pomoPhase,
    pomoRound,
    liveTimer.text,
    stopwatch.elapsedSec,
    stopwatch.running,
    stopwatch.subjectName,
    stopwatch.topicName,
    stopwatch.text,
    look,
  ]);

  const handleToggleAutoFloat = useCallback(
    (enabled: boolean) => {
      setAutoFloatOnLeave(enabled);
      try {
        localStorage.setItem('studydeck_auto_float_pip', enabled ? '1' : '0');
      } catch {
        // ignore
      }
      pipControllerRef.current?.setAutoFloat(enabled);
      if (enabled && (timerRunning || stopwatch.running)) {
        pipControllerRef.current?.armAutoPipFromGesture();
      }
    },
    [timerRunning, stopwatch.running]
  );

  const handleOpenFloatingPip = useCallback(async () => {
    if (!pipControllerRef.current) return 'unsupported' as const;
    return pipControllerRef.current.openFloatingBox();
  }, []);

  const handleCloseFloatingPip = useCallback(async () => {
    await pipControllerRef.current?.closeFloatingBox();
  }, []);

  const extractReadableFirestoreError = useCallback((err: unknown): string => {
    const raw = err instanceof Error ? err.message : String(err || '');
    let inner = raw;
    try {
      const parsed = JSON.parse(raw) as { error?: string; path?: string };
      if (parsed && typeof parsed.error === 'string' && parsed.error.trim()) {
        inner = parsed.error.trim();
      }
    } catch {
      // plain string error
    }
    const lower = inner.toLowerCase();
    if (
      lower.includes('firestore.googleapis.com') ||
      lower.includes('cloud firestore api has not been used') ||
      lower.includes('it is disabled')
    ) {
      return 'Cloud Firestore API is disabled or not provisioned on the active Firebase project. Your local study data is safe—enable Firestore on your project to restore cloud sync.';
    }
    if (lower.includes('database') && lower.includes('does not exist')) {
      return 'The configured Cloud Firestore database does not exist on this Firebase project.';
    }
    if (lower.includes('missing or insufficient permissions') || lower.includes('permission-denied')) {
      return 'Firestore denied access to your cloud account or sync data (Missing or insufficient permissions). Verify your email address and make sure the latest Firestore rules are deployed.';
    }
    if (lower.includes('resource-exhausted') || lower.includes('quota exceeded')) {
      return 'Firebase Firestore quota has been temporarily exceeded. Your local data remains accessible; please retry later.';
    }
    if (lower.includes('offline') || lower.includes('failed to get document') || lower.includes('unavailable')) {
      return 'Could not reach Cloud Firestore right now. Showing your local cached workspace until connection is restored.';
    }
    return inner || 'Could not reach your cloud account right now. Please retry.';
  }, []);

  const formatAccountLoadError = useCallback(
    (err: unknown): string => extractReadableFirestoreError(err),
    [extractReadableFirestoreError]
  );

  const loadSignedInAccount = useCallback(
    async (user: User) => {
      setAccountLoadError(null);
      try {
        let activeUser = user;
        if (!activeUser.emailVerified) {
          await activeUser.reload().catch(() => undefined);
          activeUser = auth.currentUser || activeUser;
          await activeUser.getIdToken(true).catch(() => undefined);
        }
        if (!activeUser.emailVerified) {
          setAccount(null);
          setDek(null);
          setSyncState('error');
          setAccountLoadError(
            `Your email (${activeUser.email || 'signed-in account'}) is not verified yet, so Firestore security rules block access to your cloud account and synced data. Verify your email and click Retry.`
          );
          setCloudSettled(true);
          return;
        }

        let acc = await fetchUserAccount(activeUser.uid);
        acc = await ensureBootstrapAdminRole(activeUser.uid, activeUser.email, acc);
        setAccount(acc);
        if (!acc) {
          setDek(null);
          setHasGuestData(detectHasGuestWorkspaceData());
          setAuthModalOpen(true);
          setCloudSettled(true);
          return;
        }
        const cachedKey = await loadTrustedDeviceKey(activeUser.uid);
        if (cachedKey) {
          try {
            const prof = await loadEncryptedProfile(activeUser.uid, cachedKey);
            if (prof) setProfile(prof);
            setDek(cachedKey);
            return;
          } catch (profErr) {
            if (profErr instanceof DOMException && profErr.name === 'OperationError') {
              await clearTrustedDeviceKey(activeUser.uid);
            } else {
              console.warn('Could not load encrypted profile yet:', profErr);
              setDek(cachedKey);
              return;
            }
          }
        }
        setDek(null);
        setAuthModalOpen(true);
        setCloudSettled(true);
      } catch (err) {
        console.error(err);
        setSyncState('error');
        setAccountLoadError(formatAccountLoadError(err));
        setCloudSettled(true);
      }
    },
    [formatAccountLoadError]
  );

  // Firebase Auth state listener
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (rawUser) => {
      const user = rawUser && !rawUser.isAnonymous ? rawUser : null;
      const nextUid = user?.uid ?? null;
      const prevUid = lastAuthUidRef.current;

      // Ignore duplicate auth emissions for the same user (prevents mid-session cache/UI resets)
      if (prevUid !== undefined && prevUid === nextUid) {
        setFirebaseUser(user);
        setAuthResolved(true);
        if (!user) setCloudSettled(true);
        return;
      }
      lastAuthUidRef.current = nextUid;

      resetSyncMemoryCache();
      resetCloudDecksCache();
      notifyMcqDecksUpdated();
      cloudHydratedRef.current = false;
      setFirebaseUser(user);
      setAccountLoadError(null);
      setSyncErrorMessage(null);
      setProfile(null);
      setDevices([]);
      setActivity([]);
      setChunkCount(0);
      setAuthResolved(true);

      if (!user) {
        setAccount(null);
        setDek(null);
        setConflictBackups([]);
        localDirtyRef.current = false;
        setSyncState(navigator.onLine ? 'idle' : 'offline');
        setAdaptiveAccountScope(null);
        // Initial mount already initialized guest workspace from local storage; only reload when signing out
        if (prevUid !== undefined) {
          setWorkspace(migrateLegacyBrowserStorage().workspace);
        }
        setHasGuestData(detectHasGuestWorkspaceData());
        setCloudSettled(true);
        return;
      }

      const cachedLocalUserWs = loadWorkspaceFromLocal(user.uid);
      setWorkspace(cachedLocalUserWs || createEmptyWorkspace());
      setConflictBackups(loadLocalConflictBackups(user.uid));
      localDirtyRef.current = hasPendingLocalSync(user.uid);
      setAdaptiveAccountScope(user.uid, { allowLegacyMigration: Boolean(cachedLocalUserWs) });

      await loadSignedInAccount(user);
    });
    return () => unsub();
  }, [loadSignedInAccount]);

  // Encrypted Firestore Sync & Device Subscriptions when unlocked
  useEffect(() => {
    if (!firebaseUser || !account || !dek) return;
    const uid = firebaseUser.uid;
    let cancelled = false;

    void registerOrHeartbeatDevice(uid).catch(console.error);
    const heartbeat = window.setInterval(() => {
      void registerOrHeartbeatDevice(uid).catch(console.error);
    }, 60000);

    void loadEncryptedProfile(uid, dek)
      .then((prof) => {
        if (!cancelled && prof) setProfile(prof);
      })
      .catch(console.error);

    setSyncState('syncing');
    setSyncErrorMessage(null);
    const unsubDocs = subscribeEncryptedSyncDocs(
      uid,
      dek,
      ({
        revision,
        planner,
        workspaceV2Json,
        adaptiveV1Json,
        chunkCount: count,
        workspaceFromRemoteDevice,
      }) => {
        if (cancelled) return;
        setChunkCount(count);
        setSyncState('synced');
        setSyncErrorMessage(null);

        // 1) Merge account-scoped adaptive mastery memory if present in cloud
        if (adaptiveV1Json) {
          const remoteEnv = parseAdaptiveSyncEnvelope(adaptiveV1Json);
          if (remoteEnv) {
            const localMap = loadAdaptiveMemoryMap(uid);
            const localResets = loadAdaptiveResetMap(uid);
            const mergedAdaptive = mergeAdaptiveMemoryMaps(
              localMap,
              remoteEnv.records,
              localResets,
              remoteEnv.resets || {}
            );
            const localDigest = JSON.stringify({ r: localMap, x: localResets });
            const mergedDigest = JSON.stringify({
              r: mergedAdaptive.records,
              x: mergedAdaptive.resets,
            });
            const remoteDigest = JSON.stringify({
              r: remoteEnv.records,
              x: remoteEnv.resets || {},
            });
            if (localDigest !== mergedDigest) {
              suppressAdaptiveSyncRef.current = true;
              saveAdaptiveResetMap(mergedAdaptive.resets, uid);
              saveAdaptiveMemoryMap(mergedAdaptive.records, uid);
            }
            if (mergedDigest !== remoteDigest && !isAccountSuspended) {
              void syncAdaptiveToCloud({
                uid,
                dek,
                keyVersion: account.keyVersion,
                adaptiveJson: serializeAdaptiveSyncEnvelope(uid),
              }).catch(console.warn);
            }
          }
        } else if (!cloudHydratedRef.current) {
          const localAdaptive = loadAdaptiveMemoryMap(uid);
          if (Object.keys(localAdaptive).length > 0 && !isAccountSuspended) {
            void syncAdaptiveToCloud({
              uid,
              dek,
              keyVersion: account.keyVersion,
              adaptiveJson: serializeAdaptiveSyncEnvelope(uid),
            }).catch(console.warn);
          }
        }

        // 2) Reconcile workspace safely without discarding unsynchronized local edits
        if (workspaceV2Json) {
          if (!cloudHydratedRef.current || workspaceFromRemoteDevice) {
            try {
              const cloudWs = normalizeWorkspace(JSON.parse(workspaceV2Json));
              const cur = latestWorkspaceRef.current;
              const baseWs = loadSyncBaseWorkspace(uid);
              const pendingLocal = localDirtyRef.current || hasPendingLocalSync(uid);
              const curHasUnsavedLegacyContent =
                !cloudHydratedRef.current &&
                baseWs === null &&
                !areWorkspacesContentEqual(cur, createEmptyWorkspace()) &&
                !areWorkspacesContentEqual(cur, cloudWs);

              if (pendingLocal || curHasUnsavedLegacyContent) {
                const mergeRes = mergeWorkspacesThreeWay(baseWs, cur, cloudWs);
                if (mergeRes.hadConflict) {
                  const rec: WorkspaceConflictRecord = {
                    id: `conf_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
                    createdAt: new Date().toISOString(),
                    reason:
                      'Changes were made both offline / locally and on another device before syncing.',
                    itemsSummary: mergeRes.conflictSummary.slice(0, 8),
                    localSnapshot: cur,
                    remoteSnapshot: cloudWs,
                  };
                  saveLocalConflictBackup(uid, rec);
                  setConflictBackups(loadLocalConflictBackups(uid));
                }

                cloudHydratedRef.current = true;
                setCloudSettled(true);

                if (!areWorkspacesContentEqual(cur, mergeRes.merged)) {
                  setWorkspace(mergeRes.merged);
                  latestWorkspaceRef.current = mergeRes.merged;
                  saveWorkspaceToLocal(mergeRes.merged, uid);
                }
                saveSyncBaseWorkspace(uid, cloudWs);

                if (!areWorkspacesContentEqual(mergeRes.merged, cloudWs) && !isAccountSuspended) {
                  const mergedSnapshot = mergeRes.merged;
                  setSyncState('syncing');
                  void syncWorkspaceToCloud({
                    uid,
                    dek,
                    keyVersion: account.keyVersion,
                    workspace: mergedSnapshot,
                  })
                    .then(() => {
                      saveSyncBaseWorkspace(uid, mergedSnapshot);
                      if (areWorkspacesContentEqual(latestWorkspaceRef.current, mergedSnapshot)) {
                        localDirtyRef.current = false;
                        setPendingLocalSync(uid, false);
                      }
                      if (!cancelled) {
                        setSyncState('synced');
                        setSyncErrorMessage(null);
                      }
                    })
                    .catch((err) => {
                      console.error(err);
                      if (!cancelled) {
                        setSyncState('error');
                        setSyncErrorMessage(extractReadableFirestoreError(err));
                      }
                    });
                } else {
                  localDirtyRef.current = false;
                  setPendingLocalSync(uid, false);
                }
              } else {
                const isSameSnapshot = areWorkspacesContentEqual(cur, cloudWs);
                cloudHydratedRef.current = true;
                setCloudSettled(true);
                saveSyncBaseWorkspace(uid, cloudWs);
                localDirtyRef.current = false;
                setPendingLocalSync(uid, false);
                if (!isSameSnapshot) {
                  setWorkspace(cloudWs);
                  latestWorkspaceRef.current = cloudWs;
                  saveWorkspaceToLocal(cloudWs, uid);
                }
              }
            } catch {
              cloudHydratedRef.current = true;
              setCloudSettled(true);
              setSyncState('error');
              setSyncErrorMessage(
                'Cloud workspace payload could not be parsed cleanly. Use Sync now or restore a backup if needed.'
              );
            }
          }
        } else {
          // One-time transparent migration if cloud only had legacy revision/planner chunks
          const hasLegacy = Object.keys(revision).length > 0 || Object.keys(planner).length > 0;
          if (hasLegacy && !cloudHydratedRef.current) {
            const seed = loadWorkspaceFromLocal(uid) || createEmptyWorkspace();
            const converted = convertLegacyEntriesToWorkspace(revision, planner, seed);
            cloudHydratedRef.current = true;
            setCloudSettled(true);
            setWorkspace(converted.workspace);
            latestWorkspaceRef.current = converted.workspace;
            saveWorkspaceToLocal(converted.workspace, uid);
            saveSyncBaseWorkspace(uid, converted.workspace);
            if (converted.hadLegacyData) {
              void syncWorkspaceToCloud({
                uid,
                dek,
                keyVersion: account.keyVersion,
                workspace: converted.workspace,
              })
                .then(() => {
                  localDirtyRef.current = false;
                  setPendingLocalSync(uid, false);
                })
                .catch((err) => {
                  console.error(err);
                  if (!cancelled) {
                    setSyncState('error');
                    setSyncErrorMessage(extractReadableFirestoreError(err));
                  }
                });
            }
          } else {
            cloudHydratedRef.current = true;
            setCloudSettled(true);
            // If local edits exist while cloud is still empty, push them promptly
            if (
              (localDirtyRef.current || hasPendingLocalSync(uid)) &&
              !areWorkspacesContentEqual(latestWorkspaceRef.current, createEmptyWorkspace()) &&
              !isAccountSuspended
            ) {
              const wsToPush = latestWorkspaceRef.current;
              void syncWorkspaceToCloud({
                uid,
                dek,
                keyVersion: account.keyVersion,
                workspace: wsToPush,
              })
                .then(() => {
                  saveSyncBaseWorkspace(uid, wsToPush);
                  localDirtyRef.current = false;
                  setPendingLocalSync(uid, false);
                })
                .catch(console.error);
            }
          }
        }
      },
      (err) => {
        console.error(err);
        if (!cancelled) {
          setCloudSettled(true);
          setSyncState('error');
          setSyncErrorMessage(extractReadableFirestoreError(err));
        }
      }
    );

    const unsubDevices = subscribeDevices(uid, (list) => {
      if (!cancelled) setDevices(list);
    });
    const unsubActivity = subscribeActivity(uid, (logs) => {
      if (!cancelled) setActivity(logs);
    });

    return () => {
      cancelled = true;
      window.clearInterval(heartbeat);
      unsubDocs();
      unsubDevices();
      unsubActivity();
    };
  }, [firebaseUser, account, dek, isAccountSuspended, extractReadableFirestoreError]);

  const deckSnapshot = useMemo(
    () =>
      buildDeckSnapshot({
        ...latestWorkspaceRef.current,
        subjects: workspace.subjects,
        topics: workspace.topics,
        flashcards: workspace.flashcards,
      }),
    [workspace.subjects, workspace.topics, workspace.flashcards]
  );

  const accountDisplayName = useMemo(
    () =>
      profile?.fullName?.trim() ||
      account?.displayName ||
      firebaseUser?.displayName ||
      firebaseUser?.email?.split('@')[0] ||
      'Guest Student',
    [profile, account, firebaseUser]
  );

  const selectedSubjectName = useMemo(
    () => workspace.subjects.find((s) => s.id === selectedSubjectId)?.name,
    [workspace.subjects, selectedSubjectId]
  );

  // Sharing handlers (generate Community Share modal config for Subject / Topic Notes / Flashcard Deck)
  const handleShareSubject = useCallback(
    (subjectId: string) => {
      const subj = workspace.subjects.find((s) => s.id === subjectId);
      if (!subj) return;
      const topics = workspace.topics.filter((t) => t.subjectId === subjectId);
      const cards = workspace.flashcards.filter((c) => c.subjectId === subjectId);
      const topicNameMap = new Map(topics.map((t) => [t.id, t.name]));

      setShareTarget({
        type: 'subject',
        defaultTitle: `${subj.name} Complete Revision`,
        subjectName: subj.name,
        examBoard: subj.examBoard,
        defaultSummary: `${topics.length} topics and ${cards.length} flashcards for ${subj.name} (${subj.examBoard}).`,
        itemCount: topics.length + cards.length,
        subjectPayload: {
          subject: {
            name: subj.name,
            examBoard: subj.examBoard,
            color: subj.color,
            hasTimeline: subj.hasTimeline,
          },
          topics: topics.map((t) => ({
            name: t.name,
            ...(t.parentTopicId && topicNameMap.get(t.parentTopicId)
              ? { parentTopicName: topicNameMap.get(t.parentTopicId) }
              : {}),
            specCode: t.specCode,
            notes: t.notes,
            timelineEvents: t.timelineEvents,
          })),
          cards: cards.map((c) => ({
            ...(c.topicId && topicNameMap.get(c.topicId)
              ? { topicName: topicNameMap.get(c.topicId) }
              : {}),
            sectionName: c.sectionName || 'Core Deck',
            q: c.q,
            a: c.a,
          })),
        },
      });
    },
    [workspace]
  );

  useEffect(() => {
    const uid = firebaseUser?.uid;
    if (!uid) {
      setUserSharedItems([]);
      setUserSharedLoadedUid(null);
      return;
    }
    let cancelled = false;
    void fetchUserSharedItems(uid)
      .then((items) => {
        if (!cancelled) {
          setUserSharedItems(items);
          setUserSharedLoadedUid(uid);
        }
      })
      .catch(() => {
        // Non-fatal background lookup for shared link status
      });
    return () => {
      cancelled = true;
    };
  }, [firebaseUser?.uid]);

  const sharedNoteByTopicId = useMemo(() => {
    const map = new Map<string, SharedStudyItem>();
    if (!firebaseUser) return map;

    const byShareId = new Map(userSharedItems.map((item) => [item.id, item]));
    const loadedForUser = userSharedLoadedUid === firebaseUser.uid;

    for (const item of userSharedItems) {
      if (item.type === 'notes' && item.notesPayload?.topicOldId) {
        if (!map.has(item.notesPayload.topicOldId)) {
          map.set(item.notesPayload.topicOldId, item);
        }
      }
    }

    for (const topic of workspace.topics) {
      if (!topic.sharedRef?.shareId) continue;
      const remote = byShareId.get(topic.sharedRef.shareId);
      if (remote) {
        map.set(topic.id, remote);
      } else if (!loadedForUser) {
        // Optimistic fallback before remote list finishes loading
        map.set(topic.id, {
          id: topic.sharedRef.shareId,
          shareCode: topic.sharedRef.shareCode,
          type: 'notes',
          title: topic.sharedRef.title || topic.name,
          subjectName:
            workspace.subjects.find((s) => s.id === topic.subjectId)?.name || 'Subject',
          examBoard:
            workspace.subjects.find((s) => s.id === topic.subjectId)?.examBoard || 'Revision',
          summary: topic.notes.summary || '',
          visibility: topic.sharedRef.visibility,
          ownerId: firebaseUser.uid,
          ownerName: accountDisplayName,
          itemCount: Math.max(
            1,
            topic.notes.sections.reduce((acc, s) => acc + s.points.length, 0) +
              topic.notes.keyTerms.length
          ),
          copyCount: 0,
          createdAt: topic.sharedRef.lastPublishedAt,
          updatedAt: topic.sharedRef.lastPublishedAt,
        });
      }
    }
    return map;
  }, [
    firebaseUser,
    userSharedItems,
    userSharedLoadedUid,
    workspace.topics,
    workspace.subjects,
    accountDisplayName,
  ]);

  const handleShareTopic = useCallback(
    (subjectId: string, topicId: string) => {
      const subj = workspace.subjects.find((s) => s.id === subjectId);
      const topic = workspace.topics.find((t) => t.id === topicId);
      if (!subj || !topic) return;

      const countTopicItems = (t: StudyTopic) =>
        Math.max(
          1,
          t.notes.sections.reduce((acc, s) => acc + s.points.length, 0) +
            t.notes.keyTerms.length
        );

      const subjTree = buildTopicTreeList(
        workspace.topics.filter((t) => t.subjectId === subjectId)
      );
      const rootIdx = subjTree.findIndex((n) => n.topic.id === topicId);
      const subTopicShareOptions: Array<{
        topic: StudyTopic;
        depth: number;
        itemCount: number;
      }> = [];
      if (rootIdx !== -1) {
        const rootDepth = subjTree[rootIdx].depth;
        for (let i = rootIdx + 1; i < subjTree.length; i++) {
          if (subjTree[i].depth <= rootDepth) break;
          subTopicShareOptions.push({
            topic: subjTree[i].topic,
            depth: subjTree[i].depth - rootDepth,
            itemCount: countTopicItems(subjTree[i].topic),
          });
        }
      }

      const count = countTopicItems(topic);
      const existingShare = sharedNoteByTopicId.get(topic.id);

      setShareTarget({
        type: 'notes',
        defaultTitle: topic.name,
        subjectName: subj.name,
        examBoard: subj.examBoard,
        defaultSummary:
          topic.notes.summary ||
          `Structured revision notes for ${subj.name}: ${topic.name}.`,
        itemCount: count,
        rootTopicOldId: topic.id,
        existingShare,
        subTopicShareOptions,
        notesPayload: {
          topicName: topic.name,
          topicOldId: topic.id,
          specCode: topic.specCode,
          notes: topic.notes,
          timelineEvents: topic.timelineEvents,
        },
      });
    },
    [workspace, sharedNoteByTopicId]
  );

  const handlePublishTopicChanges = useCallback(
    async (
      topicId: string
    ): Promise<{ ok: boolean; shareCode?: string; error?: string }> => {
      if (!firebaseUser) {
        setAuthModalOpen(true);
        return { ok: false, error: 'Sign in with Google to publish changes.' };
      }

      const topic = workspace.topics.find((t) => t.id === topicId);
      const subj = topic
        ? workspace.subjects.find((s) => s.id === topic.subjectId)
        : undefined;
      const existingShare = topic ? sharedNoteByTopicId.get(topic.id) : undefined;

      if (!topic || !subj || !existingShare) {
        if (subj && topic) handleShareTopic(subj.id, topic.id);
        return { ok: false, error: 'No existing share link found for this note.' };
      }

      const countTopicItems = (t: StudyTopic) =>
        Math.max(
          1,
          t.notes.sections.reduce((acc, s) => acc + s.points.length, 0) +
            t.notes.keyTerms.length
        );

      const subjTree = buildTopicTreeList(
        workspace.topics.filter((t) => t.subjectId === subj.id)
      );
      const rootIdx = subjTree.findIndex((n) => n.topic.id === topic.id);
      const descendantTopics: StudyTopic[] = [];
      if (rootIdx !== -1) {
        const rootDepth = subjTree[rootIdx].depth;
        for (let i = rootIdx + 1; i < subjTree.length; i++) {
          if (subjTree[i].depth <= rootDepth) break;
          descendantTopics.push(subjTree[i].topic);
        }
      }

      const prevSubIds = new Set(
        topic.sharedRef?.includedSubTopicIds ||
          (existingShare.notesPayload?.subTopics || [])
            .map((st) => st.oldId)
            .filter(Boolean)
      );
      const includedSubs =
        prevSubIds.size > 0
          ? descendantTopics.filter((dt) => prevSubIds.has(dt.id))
          : [];

      const totalItemCount =
        countTopicItems(topic) +
        includedSubs.reduce((sum, st) => sum + countTopicItems(st), 0);

      const nextTitle = (existingShare.title || topic.name).trim() || topic.name;
      const nextSummary =
        (topic.notes.summary || '').trim() ||
        existingShare.summary ||
        `Structured revision notes for ${subj.name}: ${topic.name}.`;

      try {
        const updated = await updateSharedItem({
          id: existingShare.id,
          uid: firebaseUser.uid,
          ownerName: accountDisplayName,
          type: 'notes',
          shareCode: existingShare.shareCode,
          createdAt: existingShare.createdAt,
          copyCount: existingShare.copyCount,
          title: nextTitle,
          subjectName: subj.name,
          examBoard: subj.examBoard,
          summary: nextSummary,
          visibility: existingShare.visibility,
          itemCount: totalItemCount,
          notesPayload: {
            topicName: topic.name,
            topicOldId: topic.id,
            specCode: topic.specCode,
            notes: topic.notes,
            timelineEvents: topic.timelineEvents,
            subTopics:
              includedSubs.length > 0
                ? includedSubs.map((st) => ({
                    oldId: st.id,
                    parentOldId: st.parentTopicId,
                    topicName: st.name,
                    specCode: st.specCode,
                    tags: st.tags,
                    notes: st.notes,
                    timelineEvents: st.timelineEvents,
                  }))
                : undefined,
          },
        });

        clearCommunityCache();
        setUserSharedItems((prev) => [
          updated,
          ...prev.filter((item) => item.id !== updated.id),
        ]);
        updateWorkspace((prev) => ({
          ...prev,
          topics: prev.topics.map((t) =>
            t.id === topic.id
              ? {
                  ...t,
                  sharedRef: {
                    shareId: updated.id,
                    shareCode: updated.shareCode,
                    title: updated.title,
                    visibility: updated.visibility,
                    lastPublishedAt: updated.updatedAt,
                    includedSubTopicIds: includedSubs.map((st) => st.id),
                  },
                }
              : t
          ),
        }));
        return { ok: true, shareCode: updated.shareCode };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : 'Unable to publish changes right now.',
        };
      }
    },
    [
      firebaseUser,
      workspace.topics,
      workspace.subjects,
      sharedNoteByTopicId,
      accountDisplayName,
      handleShareTopic,
      updateWorkspace,
    ]
  );

  const buildFlashcardScopeKey = useCallback(
    (subjectId: string, sectionName = 'ALL', topicId?: string): string => {
      if (topicId && topicId !== 'ALL' && topicId !== '__unlinked__') {
        return `topic::${topicId}`;
      }
      if (sectionName && sectionName !== 'ALL') {
        return `section::${subjectId}::${sectionName.trim().toLowerCase()}`;
      }
      return `subject::${subjectId}`;
    },
    []
  );

  const findExistingDeckShare = useCallback(
    (subjectId: string, sectionName = 'ALL', topicId?: string): SharedStudyItem | null => {
      if (!firebaseUser) return null;
      const explicitTopic =
        topicId && topicId !== 'ALL' && topicId !== '__unlinked__'
          ? workspace.topics.find((t) => t.id === topicId)
          : undefined;
      const resolvedSubjId =
        subjectId && subjectId !== 'ALL'
          ? subjectId
          : explicitTopic?.subjectId ||
            workspace.flashcards[0]?.subjectId ||
            workspace.subjects[0]?.id ||
            '';
      if (!resolvedSubjId) return null;

      const scopeKey = buildFlashcardScopeKey(resolvedSubjId, sectionName, topicId);
      const savedRef = (workspace.sharedFlashcardRefs || []).find(
        (r) => r.scopeKey === scopeKey
      );
      const byShareId = new Map(userSharedItems.map((i) => [i.id, i]));
      const loadedForUser = userSharedLoadedUid === firebaseUser.uid;

      if (savedRef) {
        const remote = byShareId.get(savedRef.shareId);
        if (remote) return remote;
        if (!loadedForUser) {
          const subjObj = workspace.subjects.find((s) => s.id === resolvedSubjId);
          return {
            id: savedRef.shareId,
            shareCode: savedRef.shareCode,
            type: 'flashcards',
            title: savedRef.title || `${subjObj?.name || 'Flashcard'} Deck`,
            subjectName: subjObj?.name || 'Subject',
            examBoard: subjObj?.examBoard || 'Revision',
            summary: '',
            visibility: savedRef.visibility,
            ownerId: firebaseUser.uid,
            ownerName: accountDisplayName,
            itemCount: 1,
            copyCount: 0,
            createdAt: savedRef.lastPublishedAt,
            updatedAt: savedRef.lastPublishedAt,
          };
        }
      }

      const subj = workspace.subjects.find((s) => s.id === resolvedSubjId);
      if (!subj) return null;
      const subjNameLower = subj.name.trim().toLowerCase();

      if (explicitTopic) {
        const topicLower = explicitTopic.name.trim().toLowerCase();
        return (
          userSharedItems.find(
            (i) =>
              i.type === 'flashcards' &&
              i.subjectName.trim().toLowerCase() === subjNameLower &&
              (i.flashcardsPayload?.sectionName || '').trim().toLowerCase() === topicLower
          ) || null
        );
      }

      if (sectionName && sectionName !== 'ALL') {
        const secLower = sectionName.trim().toLowerCase();
        return (
          userSharedItems.find(
            (i) =>
              i.type === 'flashcards' &&
              i.subjectName.trim().toLowerCase() === subjNameLower &&
              (i.flashcardsPayload?.sectionName || '').trim().toLowerCase() === secLower
          ) || null
        );
      }

      return (
        userSharedItems.find(
          (i) =>
            i.type === 'flashcards' &&
            i.subjectName.trim().toLowerCase() === subjNameLower &&
            (!i.flashcardsPayload?.sectionName ||
              i.flashcardsPayload.sectionName.trim().toLowerCase() ===
                `${subjNameLower} flashcards`)
        ) || null
      );
    },
    [
      firebaseUser,
      workspace.topics,
      workspace.flashcards,
      workspace.subjects,
      workspace.sharedFlashcardRefs,
      userSharedItems,
      userSharedLoadedUid,
      accountDisplayName,
      buildFlashcardScopeKey,
    ]
  );

  const handleShareDeck = useCallback(
    (subjectId: string, sectionName: string, initialTopicId?: string) => {
      const explicitTopic =
        initialTopicId && initialTopicId !== 'ALL' && initialTopicId !== '__unlinked__'
          ? workspace.topics.find((t) => t.id === initialTopicId)
          : undefined;
      const targetSubjId =
        subjectId && subjectId !== 'ALL'
          ? subjectId
          : explicitTopic?.subjectId ||
            workspace.flashcards[0]?.subjectId ||
            workspace.subjects[0]?.id ||
            '';
      const subj = workspace.subjects.find((s) => s.id === targetSubjId);
      if (!subj) return;

      const allSubjCards = workspace.flashcards.filter(
        (c) =>
          c.subjectId === subj.id &&
          (sectionName === 'ALL' || (c.sectionName || 'Core Deck') === sectionName)
      );
      if (allSubjCards.length === 0) return;

      const subjTopics = workspace.topics.filter((t) => t.subjectId === subj.id);
      const topicMap = new Map(subjTopics.map((t) => [t.id, t]));
      const grouped = new Map<
        string,
        {
          topicId: string;
          topicName: string;
          cards: Array<{ q: string; a: string; sectionName?: string }>;
        }
      >();

      for (const c of allSubjCards) {
        const matchedTopic = c.topicId ? topicMap.get(c.topicId) : undefined;
        const secLabel = (c.sectionName || 'Core Deck').trim() || 'Core Deck';
        const optId = matchedTopic ? matchedTopic.id : `sec::${secLabel.toLowerCase()}`;
        const optName = matchedTopic ? matchedTopic.name : secLabel;
        const existing = grouped.get(optId);
        const payloadCard = { q: c.q, a: c.a, sectionName: c.sectionName };
        if (existing) {
          existing.cards.push(payloadCard);
        } else {
          grouped.set(optId, {
            topicId: optId,
            topicName: optName,
            cards: [payloadCard],
          });
        }
      }

      const orderedTopicOptions = Array.from(grouped.values()).sort((a, b) =>
        a.topicName.localeCompare(b.topicName)
      );

      const resolvedInitTopic =
        initialTopicId && initialTopicId !== 'ALL' && grouped.has(initialTopicId)
          ? initialTopicId
          : 'ALL';
      const initialCards =
        resolvedInitTopic !== 'ALL'
          ? grouped.get(resolvedInitTopic)?.cards || allSubjCards
          : allSubjCards;
      const initialTopicName =
        resolvedInitTopic !== 'ALL' ? grouped.get(resolvedInitTopic)?.topicName : undefined;
      const label =
        initialTopicName
          ? `${initialTopicName} Flashcards`
          : sectionName === 'ALL'
          ? `${subj.name} Flashcards`
          : sectionName;

      const scopeKey = buildFlashcardScopeKey(subj.id, sectionName, resolvedInitTopic);
      const existingShare = findExistingDeckShare(subj.id, sectionName, resolvedInitTopic);

      setShareTarget({
        type: 'flashcards',
        defaultTitle: label,
        subjectName: subj.name,
        examBoard: subj.examBoard,
        defaultSummary: `${initialCards.length} active-recall flashcards for ${
          initialTopicName ? `${initialTopicName} (${subj.name})` : subj.name
        }.`,
        itemCount: initialCards.length,
        subjectId: subj.id,
        shareScopeKey: scopeKey,
        existingShare: existingShare || undefined,
        initialFlashcardTopicId: resolvedInitTopic,
        flashcardTopicOptions: orderedTopicOptions,
        flashcardsPayload: {
          sectionName: initialTopicName || (sectionName === 'ALL' ? `${subj.name} Flashcards` : sectionName),
          cards: initialCards.map((c) => ({ q: c.q, a: c.a, sectionName: c.sectionName })),
        },
      });
    },
    [workspace, buildFlashcardScopeKey, findExistingDeckShare]
  );

  const handlePublishDeckChanges = useCallback(
    async (
      subjectId: string,
      sectionName = 'ALL',
      topicId?: string
    ): Promise<{ ok: boolean; shareCode?: string; error?: string }> => {
      const explicitTopic =
        topicId && topicId !== 'ALL' && topicId !== '__unlinked__'
          ? workspace.topics.find((t) => t.id === topicId)
          : undefined;
      const resolvedSubjId =
        subjectId && subjectId !== 'ALL'
          ? subjectId
          : explicitTopic?.subjectId ||
            workspace.flashcards[0]?.subjectId ||
            workspace.subjects[0]?.id ||
            '';
      const subj = workspace.subjects.find((s) => s.id === resolvedSubjId);
      const existingShare = findExistingDeckShare(resolvedSubjId, sectionName, topicId);

      if (!firebaseUser || !subj || !existingShare) {
        if (subj) handleShareDeck(resolvedSubjId, sectionName, topicId);
        return { ok: false, error: 'Create or sign in to update this shared deck.' };
      }

      const scopeKey = buildFlashcardScopeKey(subj.id, sectionName, topicId);
      const savedRef = (workspace.sharedFlashcardRefs || []).find((r) => r.scopeKey === scopeKey);

      let cardsToPublish = workspace.flashcards.filter((c) => c.subjectId === subj.id);
      if (explicitTopic) {
        cardsToPublish = cardsToPublish.filter((c) => c.topicId === explicitTopic.id);
      } else if (sectionName && sectionName !== 'ALL') {
        const secLower = sectionName.trim().toLowerCase();
        cardsToPublish = cardsToPublish.filter(
          (c) => (c.sectionName || 'Core Deck').trim().toLowerCase() === secLower
        );
      } else if (savedRef?.topicIds && savedRef.topicIds.length > 0) {
        const trackedTopicIds = new Set(savedRef.topicIds);
        const trackedSecs = new Set(
          (savedRef.sectionNames || []).map((s) => s.trim().toLowerCase()).filter(Boolean)
        );
        const subset = cardsToPublish.filter(
          (c) =>
            (c.topicId && trackedTopicIds.has(c.topicId)) ||
            trackedSecs.has((c.sectionName || 'Core Deck').trim().toLowerCase())
        );
        if (subset.length > 0) cardsToPublish = subset;
      }

      if (cardsToPublish.length === 0) {
        return { ok: false, error: 'No flashcards remain in this shared scope to publish.' };
      }

      const nextSectionLabel =
        explicitTopic?.name ||
        (sectionName !== 'ALL'
          ? sectionName
          : existingShare.flashcardsPayload?.sectionName || `${subj.name} Flashcards`);
      const nextTitle =
        (existingShare.title || savedRef?.title || nextSectionLabel).trim() || nextSectionLabel;
      const defaultSummary = `${cardsToPublish.length} active-recall flashcard${
        cardsToPublish.length === 1 ? '' : 's'
      } for ${explicitTopic ? `${explicitTopic.name} (${subj.name})` : subj.name}.`;
      const prevSummary = (existingShare.summary || '').trim();
      const nextSummary =
        !prevSummary || /^\d+\s+active-recall flashcards?\s+for\s+/i.test(prevSummary)
          ? defaultSummary
          : prevSummary;

      const payloadCards = cardsToPublish.map((c) => ({
        q: c.q,
        a: c.a,
        sectionName: c.sectionName,
      }));
      const nextPayload = {
        sectionName: nextSectionLabel,
        cards: payloadCards,
      };
      if (JSON.stringify({ flashcardsPayload: nextPayload }).length > 390_000) {
        return {
          ok: false,
          error: 'Updated deck exceeds the 400 KB share limit. Split decks via Share dialog.',
        };
      }

      try {
        const updated = await updateSharedItem({
          id: existingShare.id,
          uid: firebaseUser.uid,
          ownerName: accountDisplayName,
          type: 'flashcards',
          shareCode: existingShare.shareCode,
          createdAt: existingShare.createdAt,
          copyCount: existingShare.copyCount,
          title: nextTitle,
          subjectName: subj.name,
          examBoard: subj.examBoard,
          summary: nextSummary,
          visibility: existingShare.visibility,
          itemCount: payloadCards.length,
          flashcardsPayload: nextPayload,
        });

        clearCommunityCache();
        setUserSharedItems((prev) => [
          updated,
          ...prev.filter((item) => item.id !== updated.id),
        ]);
        const nextRef: SharedFlashcardLink = {
          shareId: updated.id,
          shareCode: updated.shareCode,
          subjectId: subj.id,
          scopeKey,
          title: updated.title,
          visibility: updated.visibility,
          lastPublishedAt: updated.updatedAt,
          sectionNames: Array.from(
            new Set(payloadCards.map((c) => (c.sectionName || 'Core Deck').trim()).filter(Boolean))
          ),
          ...(savedRef?.topicIds ? { topicIds: savedRef.topicIds } : {}),
        };
        updateWorkspace((prev) => ({
          ...prev,
          sharedFlashcardRefs: [
            ...(prev.sharedFlashcardRefs || []).filter(
              (r) => r.scopeKey !== scopeKey && r.shareId !== updated.id
            ),
            nextRef,
          ],
        }));
        return { ok: true, shareCode: updated.shareCode };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : 'Unable to publish changes right now.',
        };
      }
    },
    [
      firebaseUser,
      workspace.topics,
      workspace.flashcards,
      workspace.subjects,
      workspace.sharedFlashcardRefs,
      findExistingDeckShare,
      handleShareDeck,
      buildFlashcardScopeKey,
      accountDisplayName,
      updateWorkspace,
    ]
  );

  // Auth, Vault, Backup handlers
  const handleSignInGoogle = async () => {
    await signInWithPopup(auth, googleProvider);
  };

  const handleSendVerificationEmail = async () => {
    if (!firebaseUser) return;
    await sendEmailVerification(firebaseUser);
  };

  const handleSignOut = async () => {
    if (firebaseUser) {
      await clearTrustedDeviceKey(firebaseUser.uid);
    }
    resetSyncMemoryCache();
    cloudHydratedRef.current = false;
    localDirtyRef.current = false;
    setDek(null);
    setAccount(null);
    setProfile(null);
    setConflictBackups([]);
    setAccountLoadError(null);
    setSyncErrorMessage(null);
    setAdaptiveAccountScope(null);
    await signOut(auth);
    resetCloudDecksCache();
    notifyMcqDecksUpdated();
    setAuthModalOpen(false);
    setVaultSection('account');
    if (activeTab === 'admin') setActiveTab('home');
  };

  const importGuestIntoCloud = useCallback(
    async (uid: string, activeDek: CryptoKey, keyVersion: number) => {
      const guestWs = migrateLegacyBrowserStorage().workspace;
      const merged = mergeWorkspaces(latestWorkspaceRef.current, guestWs);
      cloudHydratedRef.current = true;
      setWorkspace(merged);
      latestWorkspaceRef.current = merged;
      saveWorkspaceToLocal(merged, uid);
      setAdaptiveAccountScope(uid, { mergeFromGuest: true });
      setSyncState('syncing');
      setSyncErrorMessage(null);
      await syncWorkspaceToCloud({
        uid,
        dek: activeDek,
        keyVersion,
        workspace: merged,
      });
      await syncAdaptiveToCloud({
        uid,
        dek: activeDek,
        keyVersion,
        adaptiveJson: serializeAdaptiveSyncEnvelope(uid),
      }).catch(console.warn);
      saveSyncBaseWorkspace(uid, merged);
      localDirtyRef.current = false;
      setPendingLocalSync(uid, false);
      await recordActivity(uid, 'Merged browser study data into encrypted cloud').catch(console.warn);
      setSyncState('synced');
    },
    []
  );

  const handleCreateVault = async (
    passphrase: string,
    rememberDevice: boolean,
    importGuest: boolean
  ) => {
    if (!firebaseUser) throw new Error('Not signed in.');
    const { account: newAcc, dek: newDek, recoveryCode } = await createUserAccountWithVault({
      uid: firebaseUser.uid,
      email: firebaseUser.email || '',
      displayName: firebaseUser.displayName || 'Student',
      passphrase,
    });
    if (rememberDevice) {
      await saveTrustedDeviceKey(firebaseUser.uid, newDek);
    }
    setAccount(newAcc);
    setDek(newDek);
    setAccountLoadError(null);
    if (importGuest) {
      await importGuestIntoCloud(firebaseUser.uid, newDek, newAcc.keyVersion);
    }
    return recoveryCode;
  };

  const handleUnlockWithPassphrase = async (passphrase: string, rememberDevice: boolean) => {
    if (!firebaseUser || !account) throw new Error('Account not loaded.');
    const unlockedDek = await unlockVaultWithPassphrase(account, passphrase);
    if (rememberDevice) {
      await saveTrustedDeviceKey(firebaseUser.uid, unlockedDek);
    }
    setDek(unlockedDek);
    setAccountLoadError(null);
    void recordActivity(firebaseUser.uid, 'Unlocked vault with passphrase').catch(console.warn);
  };

  const handleUnlockWithRecovery = async (recoveryCode: string, rememberDevice: boolean) => {
    if (!firebaseUser || !account) throw new Error('Account not loaded.');
    const unlockedDek = await unlockVaultWithRecoveryCode(account, recoveryCode);
    if (rememberDevice) {
      await saveTrustedDeviceKey(firebaseUser.uid, unlockedDek);
    }
    setDek(unlockedDek);
    setAccountLoadError(null);
    void recordActivity(firebaseUser.uid, 'Unlocked vault with recovery code').catch(console.warn);
  };

  const handleLockVault = async () => {
    if (!firebaseUser) return;
    await clearTrustedDeviceKey(firebaseUser.uid);
    resetSyncMemoryCache();
    cloudHydratedRef.current = false;
    setDek(null);
    setProfile(null);
    setSyncErrorMessage(null);
    setAuthModalOpen(true);
  };

  const handleSaveProfile = async (nextProfile: DecryptedProfile) => {
    if (!firebaseUser || !account || !dek) return;
    const cleanFullName = (nextProfile.fullName || '').trim();
    await saveEncryptedProfile(firebaseUser.uid, dek, account.keyVersion, nextProfile);
    if (cleanFullName && cleanFullName !== account.displayName) {
      await updateDisplayName(firebaseUser.uid, cleanFullName);
      setAccount({ ...account, displayName: cleanFullName });
      await updateCommunityAuthorName(firebaseUser.uid, cleanFullName);
    }
    setProfile(nextProfile);
    await recordActivity(firebaseUser.uid, 'Updated encrypted profile').catch(console.warn);
  };

  const handleRotatePassphrase = async (newPassphrase: string) => {
    if (!firebaseUser || !account || !dek) throw new Error('Vault is locked.');
    const { account: updated, recoveryCode } = await rotateVaultPassphrase({
      uid: firebaseUser.uid,
      account,
      dek,
      newPassphrase,
    });
    setAccount(updated);
    return recoveryCode;
  };

  const handleForceSync = async () => {
    if (!firebaseUser || !account || !dek) return;
    if (isAccountSuspended) {
      setSyncState('error');
      setSyncErrorMessage('Cloud sync is paused because this account is suspended.');
      return;
    }
    const uid = firebaseUser.uid;
    setSyncState('syncing');
    setSyncErrorMessage(null);
    try {
      await registerOrHeartbeatDevice(uid).catch(console.warn);
      const wsToPush = latestWorkspaceRef.current;
      await syncWorkspaceToCloud({
        uid,
        dek,
        keyVersion: account.keyVersion,
        workspace: wsToPush,
      });
      await syncAdaptiveToCloud({
        uid,
        dek,
        keyVersion: account.keyVersion,
        adaptiveJson: serializeAdaptiveSyncEnvelope(uid),
      }).catch(console.warn);
      saveSyncBaseWorkspace(uid, wsToPush);
      if (areWorkspacesContentEqual(latestWorkspaceRef.current, wsToPush)) {
        localDirtyRef.current = false;
        setPendingLocalSync(uid, false);
      }
      setSyncState('synced');
    } catch (err) {
      console.error(err);
      setSyncState('error');
      setSyncErrorMessage(extractReadableFirestoreError(err));
    }
  };

  const handleResolveConflictBackup = useCallback(
    (conflictId: string, action: 'keep-local' | 'keep-remote' | 'dismiss') => {
      if (!firebaseUser) return;
      const uid = firebaseUser.uid;
      const match = conflictBackups.find((c) => c.id === conflictId);
      if (match && action === 'keep-local') {
        updateWorkspace(() => match.localSnapshot);
      } else if (match && action === 'keep-remote') {
        updateWorkspace(() => match.remoteSnapshot);
      }
      dismissLocalConflictBackup(uid, conflictId);
      setConflictBackups(loadLocalConflictBackups(uid));
    },
    [firebaseUser, conflictBackups, updateWorkspace]
  );

  const handleImportGuestNow = async () => {
    if (!firebaseUser || !account || !dek || isAccountSuspended) return;
    await importGuestIntoCloud(firebaseUser.uid, dek, account.keyVersion);
  };

  const handleImportWorkspaceData = async (
    incoming: WorkspaceData,
    mode: 'merge' | 'replace'
  ) => {
    const next = mode === 'replace' ? normalizeWorkspace(incoming) : mergeWorkspaces(workspace, incoming);
    updateWorkspace(() => next);
    if (firebaseUser && account && dek) {
      await recordActivity(firebaseUser.uid, `Imported workspace backup (${mode} mode)`);
    }
  };

  const handleResetWorkspace = async () => {
    const uid = firebaseUser?.uid || null;
    const empty = createEmptyWorkspace();
    clearWorkspaceLocal(uid);
    clearAdaptiveMemoryForScope(uid);
    if (uid) clearSyncBaseWorkspace(uid);
    setWorkspace(empty);
    latestWorkspaceRef.current = empty;
    saveWorkspaceToLocal(empty, uid);
    localDirtyRef.current = false;
    if (uid) setPendingLocalSync(uid, false);

    if (firebaseUser && account && dek) {
      setSyncState('syncing');
      try {
        await syncWorkspaceToCloud({
          uid: firebaseUser.uid,
          dek,
          keyVersion: account.keyVersion,
          workspace: empty,
        });
        await syncAdaptiveToCloud({
          uid: firebaseUser.uid,
          dek,
          keyVersion: account.keyVersion,
          adaptiveJson: serializeAdaptiveSyncEnvelope(firebaseUser.uid),
        }).catch(console.warn);
        saveSyncBaseWorkspace(firebaseUser.uid, empty);
        await recordActivity(firebaseUser.uid, 'Cleared workspace data to empty starter state');
        setSyncState('synced');
      } catch (err) {
        console.error(err);
        setPendingLocalSync(firebaseUser.uid, true);
        setSyncState('error');
      }
    }
    setHasGuestData(false);
  };

  const handleRemoveDevice = async (deviceId: string) => {
    if (!firebaseUser) return;
    await removeDevice(firebaseUser.uid, deviceId);
    await recordActivity(firebaseUser.uid, `Removed device ${deviceId}`);
  };

  const handleDeviceRenamed = async () => {
    if (!firebaseUser) return;
    await registerOrHeartbeatDevice(firebaseUser.uid);
  };

  const isDark = look.th === 'dark' || (look.th === '' && systemPrefersDark);

  const handleToggleLightDark = () => {
    setLook((prev) => ({ ...prev, th: isDark ? 'light' : 'dark' }));
  };

  const handleToggleSidebarCollapse = () => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('studydeck_sidebar_collapsed', next ? '1' : '0');
      } catch {
        // ignore
      }
      return next;
    });
  };

  const setPageSidebarOpen = useCallback((key: PageSidebarKey, open: boolean) => {
    setPageSidebarsCollapsed((prev) => {
      const collapsed = !open;
      if (prev[key] === collapsed) return prev;
      try {
        localStorage.setItem(PAGE_SIDEBAR_STORAGE_KEYS[key], collapsed ? '1' : '0');
      } catch {
        // ignore
      }
      return { ...prev, [key]: collapsed };
    });
  }, []);

  const handleEnsureNotesSidebarOpen = useCallback(() => {
    setPageSidebarOpen('notes', true);
  }, [setPageSidebarOpen]);

  const activeSidebarPageKey: PageSidebarKey | null = useMemo(() => {
    if (activeTab === 'subjects') return 'subjects';
    if (activeTab === 'notes') return 'notes';
    if (activeTab === 'assistant') return 'assistant';
    if (activeTab === 'calendar') return 'calendar';
    if (activeTab === 'planner') return 'planner';
    if (
      (activeTab === 'practice' ||
        activeTab === 'flashcards' ||
        activeTab === 'mcq' ||
        activeTab === 'quiz') &&
      practiceLibrarySidebarActive
    ) {
      return 'practice';
    }
    return null;
  }, [activeTab, practiceLibrarySidebarActive]);

  const hasPageSidebar = activeSidebarPageKey !== null;
  const pageSidebarOpen = activeSidebarPageKey
    ? !pageSidebarsCollapsed[activeSidebarPageKey]
    : false;

  const handleTogglePageSidebar = useCallback(() => {
    if (!activeSidebarPageKey) return;
    setPageSidebarsCollapsed((prev) => {
      const nextCollapsed = !prev[activeSidebarPageKey];
      try {
        localStorage.setItem(
          PAGE_SIDEBAR_STORAGE_KEYS[activeSidebarPageKey],
          nextCollapsed ? '1' : '0'
        );
      } catch {
        // ignore
      }
      return { ...prev, [activeSidebarPageKey]: nextCollapsed };
    });
  }, [activeSidebarPageKey]);

  const handleNavigate = useCallback((tab: WorkspaceTab, opts?: NavigateOptions) => {
    const resolved = resolveNavigationTarget(tab, opts);

    if (resolved.subjectId) {
      setSelectedSubjectId(resolved.subjectId);
      const matched = latestWorkspaceRef.current.subjects.find((s) => s.id === resolved.subjectId);
      if (matched && resolved.activeTab === 'timer') {
        setTimerSubject(matched.name);
      }
    }

    if (resolved.topicId) {
      setSelectedTopicId(resolved.topicId);
      if (resolved.activeTab === 'practice') {
        setFlashcardTopicLaunch({
          topicId: resolved.topicId,
          autoStart: Boolean(resolved.startTopicFlashcards),
          nonce: Date.now(),
        });
      }
    } else if (resolved.clearTopicSelection) {
      setSelectedTopicId(null);
    }

    if (resolved.communityTypeFilter) setCommunityTypeFilter(resolved.communityTypeFilter);
    if (resolved.shareCode) setInitialShareCode(resolved.shareCode);
    if (resolved.assistantContext) setPendingAssistantContext(resolved.assistantContext);
    if (resolved.vaultSection) setVaultSection(resolved.vaultSection);
    if (resolved.plannerSubTab) setPlannerSubTab(resolved.plannerSubTab);
    if (resolved.dateIso !== undefined) setCalendarFocusDate(resolved.dateIso);

    if (resolved.openQuickAdd) setOpenQuickAddSignal(true);
    else if (resolved.clearQuickAdd) setOpenQuickAddSignal(false);

    if (resolved.activeTab === 'practice') {
      const nextPracticeMode = resolved.practiceMode || 'library';
      setPracticeMode(nextPracticeMode);
      setPracticeModeNonce((n) => n + 1);
      setSelectedDeckId(resolved.deckId ?? null);
      setSelectedItemId(resolved.itemId ?? null);
      if (resolved.deckId || nextPracticeMode === 'mcq' || nextPracticeMode === 'mixed') {
        setLaunchDeckRequest({
          deckId: resolved.deckId ?? undefined,
          itemId: resolved.itemId ?? undefined,
          mode: nextPracticeMode,
          subjectId: resolved.subjectId,
          nonce: Date.now(),
        });
      }
    } else {
      setSelectedDeckId(null);
      setSelectedItemId(null);
    }

    setActiveTab(resolved.activeTab);
  }, []);

  // Synchronize URL query parameters & support browser Back/Forward
  useEffect(() => {
    const onPopState = () => {
      const parsed = parseNavigationFromSearch(window.location.search);
      suppressHistoryPushRef.current = true;
      if (parsed.subjectId) setSelectedSubjectId(parsed.subjectId);
      setSelectedTopicId(parsed.topicId ?? null);
      setSelectedDeckId(parsed.deckId ?? null);
      setSelectedItemId(parsed.itemId ?? null);
      setCalendarFocusDate(parsed.dateIso ?? null);
      if (parsed.plannerSubTab) setPlannerSubTab(parsed.plannerSubTab);
      if (parsed.vaultSection) setVaultSection(parsed.vaultSection);
      setInitialShareCode(parsed.shareCode ?? null);
      if (parsed.activeTab === 'practice') {
        setPracticeMode(parsed.practiceMode);
        setPracticeModeNonce((n) => n + 1);
        if (parsed.deckId || parsed.practiceMode === 'mcq' || parsed.practiceMode === 'mixed') {
          setLaunchDeckRequest({
            deckId: parsed.deckId,
            itemId: parsed.itemId,
            mode: parsed.practiceMode,
            subjectId: parsed.subjectId,
            nonce: Date.now(),
          });
        }
      }
      setActiveTab(parsed.activeTab);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const nextSearch = buildSearchFromNavigation({
      activeTab,
      practiceMode,
      selectedSubjectId,
      selectedTopicId,
      selectedDeckId,
      selectedItemId,
      calendarFocusDate,
      vaultSection,
      shareCode: initialShareCode,
    });
    const nextUrl = `${window.location.pathname}${nextSearch}${window.location.hash}`;
    const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;

    if (!hasInitializedHistoryRef.current) {
      hasInitializedHistoryRef.current = true;
      if (nextUrl !== currentUrl) {
        window.history.replaceState(null, '', nextUrl);
      }
      return;
    }

    if (suppressHistoryPushRef.current) {
      suppressHistoryPushRef.current = false;
      return;
    }

    if (nextUrl !== currentUrl) {
      window.history.pushState(null, '', nextUrl);
    }
  }, [
    activeTab,
    practiceMode,
    selectedSubjectId,
    selectedTopicId,
    selectedDeckId,
    selectedItemId,
    calendarFocusDate,
    vaultSection,
    initialShareCode,
  ]);

  const timerRunningRef = useRef(timerRunning);
  timerRunningRef.current = timerRunning;
  const handleCloseMobileSidebar = useCallback(() => setMobileSidebarOpen(false), []);
  const handleOpenMobileSidebar = useCallback(() => setMobileSidebarOpen(true), []);
  const handleOpenImportModal = useCallback(() => setImportModalOpen(true), []);
  const handleCloseImportModal = useCallback(() => setImportModalOpen(false), []);
  const handleOpenQuickSearch = useCallback(() => setQuickSearchOpen(true), []);
  const handleCloseQuickSearch = useCallback(() => setQuickSearchOpen(false), []);
  const handleToggleCustomize = useCallback(() => setCustomizeOpen((v) => !v), []);
  const handleOpenCustomizeModal = useCallback(() => setCustomizeOpen(true), []);
  const handleCloseCustomizeModal = useCallback(() => setCustomizeOpen(false), []);
  const handleOpenAuthModal = useCallback(() => setAuthModalOpen(true), []);
  const handleCloseAuthModal = useCallback(() => setAuthModalOpen(false), []);
  const handleCloseNotebookLmModal = useCallback(() => setNotebookLmModalOpen(false), []);
  const handleCloseShareModal = useCallback(() => setShareTarget(null), []);
  const handleResetToHome = useCallback(() => setActiveTab('home'), []);
  const handleConsumeLaunchTopic = useCallback(() => setFlashcardTopicLaunch(null), []);
  const handleConsumeQuizLaunch = useCallback(() => setPendingQuizLaunch(null), []);
  const handleOpenSubjectNotes = useCallback(
    (subjectId: string, topicId?: string) => handleNavigate('notes', { subjectId, topicId }),
    [handleNavigate]
  );
  const handleNotesTopicChange = useCallback((topicId: string | null) => {
    const ws = latestWorkspaceRef.current;
    const matched = topicId ? ws.topics.find((t) => t.id === topicId) : null;
    const subjId =
      matched?.subjectId ||
      selectedSubjectIdRef.current ||
      lastNotesLocationRef.current.subjectId ||
      '';
    const next = { subjectId: subjId, topicId: matched ? matched.id : topicId };
    if (
      lastNotesLocationRef.current.subjectId === next.subjectId &&
      lastNotesLocationRef.current.topicId === next.topicId
    ) {
      return;
    }
    lastNotesLocationRef.current = next;
    try {
      sessionStorage.setItem('studydeck_last_notes_loc', JSON.stringify(next));
    } catch {
      // ignore storage errors
    }
  }, []);
  useEffect(() => {
    if (activeTab !== 'notes') return;
    const subjId = selectedSubjectId || workspace.subjects[0]?.id || '';
    if (!subjId) return;
    const prev = lastNotesLocationRef.current;
    const prevStillValid =
      prev.topicId && workspace.topics.some((t) => t.id === prev.topicId && t.subjectId === subjId);
    const nextTopicId =
      selectedTopicId &&
      workspace.topics.some((t) => t.id === selectedTopicId && t.subjectId === subjId)
        ? selectedTopicId
        : prevStillValid
        ? prev.topicId
        : null;
    if (prev.subjectId === subjId && prev.topicId === nextTopicId) return;
    const next = { subjectId: subjId, topicId: nextTopicId };
    lastNotesLocationRef.current = next;
    try {
      sessionStorage.setItem('studydeck_last_notes_loc', JSON.stringify(next));
    } catch {
      // ignore storage errors
    }
  }, [activeTab, selectedSubjectId, selectedTopicId, workspace.subjects, workspace.topics]);
  const handleReturnToLastNotes = useCallback(() => {
    const saved = lastNotesLocationRef.current;
    const ws = latestWorkspaceRef.current;
    const validSubj =
      saved.subjectId && ws.subjects.some((s) => s.id === saved.subjectId)
        ? saved.subjectId
        : ws.subjects[0]?.id || '';
    const validTopic =
      saved.topicId &&
      ws.topics.some((t) => t.id === saved.topicId && (!validSubj || t.subjectId === validSubj))
        ? saved.topicId
        : null;
    if (validSubj) setSelectedSubjectId(validSubj);
    setSelectedTopicId(validTopic);
    setActiveTab('notes');
  }, []);
  const handleOpenSubjectCards = useCallback(
    (subjectId: string) => handleNavigate('flashcards', { subjectId }),
    [handleNavigate]
  );
  const handleOpenTopicCards = useCallback(
    (subjectId: string, topicId: string) =>
      handleNavigate('flashcards', { subjectId, topicId, startTopicFlashcards: true }),
    [handleNavigate]
  );
  const handleBrowseCommunityNotes = useCallback(
    () => handleNavigate('community', { communityTypeFilter: 'notes' }),
    [handleNavigate]
  );
  const handleOpenPlanner = useCallback(() => handleNavigate('planner'), [handleNavigate]);
  const handleOpenCalendar = useCallback(
    (dateIso?: string) => handleNavigate('calendar', { dateIso }),
    [handleNavigate]
  );
  const handleStartCalendarSession = useCallback(
    (subjectName?: string) => {
      setTimerSubject(subjectName || 'General Study');
      if (!timerRunningRef.current) handleToggleTimer();
      setActiveTab('timer');
    },
    [handleToggleTimer]
  );
  const handleStartPlannerSession = useCallback(
    (subjectName?: string) => {
      if (subjectName) setTimerSubject(subjectName);
      if (!timerRunningRef.current) handleToggleTimer();
      setActiveTab('timer');
    },
    [handleToggleTimer]
  );
  const handleOpenRevisionCards = useCallback(() => handleNavigate('flashcards'), [handleNavigate]);
  const handleOpenPlannerOptions = useCallback(() => handleNavigate('timer'), [handleNavigate]);
  const handleOpenShareCode = useCallback(
    (shareCode: string) => handleNavigate('community', { shareCode }),
    [handleNavigate]
  );

  const showDailyBriefing =
    dailyBriefingOpen && bootReady && !authModalOpen && !importModalOpen && !customizeOpen;

  return (
    <div className="sd-shell flex h-dvh w-full overflow-hidden bg-[var(--bg)] text-[var(--ink)]">
      <MemoSidebar
        activeTab={activeTab}
        collapsed={sidebarCollapsed}
        mobileOpen={mobileSidebarOpen}
        onToggleCollapse={handleToggleSidebarCollapse}
        onCloseMobile={handleCloseMobileSidebar}
        onSelectTab={handleNavigate}
      />

      <div className="sd-shell-content flex min-w-0 flex-1 flex-col overflow-hidden">
        <MemoTopBar
          activeTab={activeTab}
          plannerSubTab={plannerSubTab}
          selectedSubjectName={selectedSubjectName}
          onSelectTab={handleNavigate}
          onOpenMobileSidebar={handleOpenMobileSidebar}
          hasPageSidebar={hasPageSidebar}
          pageSidebarOpen={pageSidebarOpen}
          onTogglePageSidebar={handleTogglePageSidebar}
          onOpenImport={handleOpenImportModal}
          onOpenQuickSearch={handleOpenQuickSearch}
          firebaseUser={firebaseUser}
          account={account}
          profile={profile}
          devices={devices}
          chunkCount={chunkCount}
          vaultUnlocked={vaultUnlocked}
          syncState={syncState}
          liveTimer={liveTimer}
          isDark={isDark}
          onToggleLightDark={handleToggleLightDark}
          customizeOpen={customizeOpen}
          onOpenCustomize={handleToggleCustomize}
          onOpenAuth={handleOpenAuthModal}
          onForceSync={handleForceSync}
          onLockVault={handleLockVault}
          onSignOut={handleSignOut}
        />

        {isAccountSuspended && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 border-b border-[color-mix(in_srgb,var(--bad)_38%,var(--line))] bg-[color-mix(in_srgb,var(--bad)_12%,var(--card))] px-4 py-2.5 text-xs text-[var(--ink)]"
          >
            <div className="min-w-0 flex-1">
              <span className="font-semibold text-[var(--bad)]">
                Cloud account suspended:
              </span>{' '}
              <span>
                Your cloud account has been suspended by an administrator. Cloud sync is paused while your local workspace remains readable.
              </span>
              {account?.suspendedReason?.trim() && (
                <span className="ml-1.5 text-[var(--mute)]">
                  Reason: {account.suspendedReason.trim()}
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={handleSignOut}
              className="sd-btn px-2.5 py-1 text-[11px] font-medium whitespace-nowrap shrink-0"
            >
              Sign out
            </button>
          </div>
        )}

        <main className="sd-main relative min-h-0 flex-1 overflow-hidden pb-[52px] md:pb-0">
          {activeTab !== 'practice' && (
          <ErrorBoundary
            key={activeTab}
            contextLabel={activeTab === 'vault' || activeTab === 'admin' ? 'Account & Data' : activeTab}
            onReset={handleResetToHome}
          >
          <Suspense fallback={<RouteViewFallback />}>
          {activeTab === 'home' && (
            <MemoHomeDashboardView
              workspace={workspace}
              onUpdateWorkspace={updateWorkspace}
              onNavigate={handleNavigate}
              onOpenImport={handleOpenImportModal}
              liveTimer={liveTimer}
              timerRemainingSec={timerRemainingSec}
              timerDurationMins={timerDurationMins}
              onToggleTimer={handleToggleTimer}
              onResetTimer={handleResetTimer}
            />
          )}

          {activeTab === 'subjects' && (
            <MemoSubjectsView
              workspace={workspace}
              selectedSubjectId={selectedSubjectId}
              onSelectSubjectId={setSelectedSubjectId}
              sidebarOpen={!pageSidebarsCollapsed.subjects}
              initialQuickAddOpen={openQuickAddSignal}
              stopwatch={stopwatch}
              onStartStopwatch={handleStartStopwatch}
              onUpdateWorkspace={updateWorkspace}
              onOpenSubjectNotes={handleOpenSubjectNotes}
              onOpenSubjectCards={handleOpenSubjectCards}
              onOpenTopicCards={handleOpenTopicCards}
              onShareSubject={handleShareSubject}
              onNavigate={handleNavigate}
            />
          )}

          {activeTab === 'library' && (
            <MemoLibraryView
              workspace={workspace}
              onUpdateWorkspace={updateWorkspace}
              onNavigate={handleNavigate}
              onOpenImport={handleOpenImportModal}
            />
          )}

          {activeTab === 'notes' && (
            <MemoNotesStudioView
              workspace={workspace}
              selectedSubjectId={selectedSubjectId}
              initialTopicId={selectedTopicId}
              userUid={firebaseUser?.uid || null}
              onSelectSubjectId={setSelectedSubjectId}
              onSelectTopicId={handleNotesTopicChange}
              sidebarOpen={!pageSidebarsCollapsed.notes}
              onEnsureSidebarOpen={handleEnsureNotesSidebarOpen}
              onToggleSidebar={handleTogglePageSidebar}
              onUpdateWorkspace={updateWorkspace}
              onOpenImport={handleOpenImportModal}
              onOpenNotebookLm={() => setNotebookLmModalOpen(true)}
              onShareTopic={handleShareTopic}
              sharedNoteByTopicId={sharedNoteByTopicId}
              onPublishTopicChanges={handlePublishTopicChanges}
              onBrowseCommunityNotes={handleBrowseCommunityNotes}
              onStudyTopicFlashcards={handleOpenTopicCards}
              onNavigate={handleNavigate}
              syncState={syncState}
            />
          )}

          {activeTab === 'calendar' && (
            <MemoCalendarView
              workspace={workspace}
              onUpdateWorkspace={updateWorkspace}
              focusDate={calendarFocusDate}
              sidebarOpen={!pageSidebarsCollapsed.calendar}
              onOpenPlanner={handleOpenPlanner}
              onStartSession={handleStartCalendarSession}
              onNavigate={handleNavigate}
            />
          )}

          {activeTab === 'planner' && (
            <MemoPlannerView
              workspace={workspace}
              onUpdateWorkspace={updateWorkspace}
              sidebarOpen={!pageSidebarsCollapsed.planner}
              onOpenCalendar={handleOpenCalendar}
              onStartStudySession={handleStartPlannerSession}
              onNavigate={handleNavigate}
            />
          )}

          {activeTab === 'timer' && (
            <LazyTimerView
              workspace={workspace}
              onUpdateWorkspace={updateWorkspace}
              timerMode={timerMode}
              onChangeTimerMode={handleChangeTimerMode}
              liveTimer={liveTimer}
              timerRemainingSec={timerRemainingSec}
              timerDurationMins={timerDurationMins}
              timerSubject={timerSubject}
              onChangeTimerSubject={setTimerSubject}
              onToggleTimer={handleToggleTimer}
              onResetTimer={handleResetTimer}
              onAddCountdownMins={handleAddCountdownMins}
              pomoFocusMins={pomoFocusMins}
              pomoBreakMins={pomoBreakMins}
              pomoPhase={pomoPhase}
              pomoRound={pomoRound}
              onChangePomoFocusMins={handleChangePomoFocusMins}
              onChangePomoBreakMins={handleChangePomoBreakMins}
              onSkipPomoPhase={handleSkipPomoPhase}
              stopwatch={stopwatch}
              onToggleStopwatch={handleToggleStopwatch}
              onLapStopwatch={handleLapStopwatch}
              onResetStopwatch={handleResetStopwatch}
              onStopAndLogStopwatch={handleStopAndLogStopwatch}
              onChangeStopwatchSubject={handleChangeStopwatchSubject}
              autoFloatOnLeave={autoFloatOnLeave}
              onToggleAutoFloat={handleToggleAutoFloat}
              floatingPipOpen={floatingPipOpen}
              floatingPipKind={floatingPipKind}
              onOpenFloatingPip={handleOpenFloatingPip}
              onCloseFloatingPip={handleCloseFloatingPip}
              completionNotice={timerNotice}
              onDismissNotice={() => setTimerNotice(null)}
            />
          )}

          {activeTab === 'community' && (
            <MemoCommunityView
              workspace={workspace}
              firebaseUser={firebaseUser}
              isAdmin={Boolean(
                account?.role === 'admin' ||
                  (firebaseUser?.email &&
                    firebaseUser.email.toLowerCase() === BOOTSTRAP_ADMIN_EMAIL.toLowerCase())
              )}
              initialShareCode={initialShareCode}
              initialTypeFilter={communityTypeFilter}
              onUpdateWorkspace={updateWorkspace}
              onOpenAuth={handleOpenAuthModal}
              onRequestClearInitialShareCode={() => setInitialShareCode(null)}
              onRequestClearInitialTypeFilter={() => setCommunityTypeFilter(null)}
              onDeletedSharedItem={(deletedId) => {
                setUserSharedItems((prev) => prev.filter((item) => item.id !== deletedId));
                updateWorkspace((prev) => {
                  const hasTopicRef = prev.topics.some((t) => t.sharedRef?.shareId === deletedId);
                  const hasFlashcardRef = (prev.sharedFlashcardRefs || []).some(
                    (r) => r.shareId === deletedId
                  );
                  if (!hasTopicRef && !hasFlashcardRef) return prev;
                  return {
                    ...prev,
                    topics: prev.topics.map((t) => {
                      if (t.sharedRef?.shareId !== deletedId) return t;
                      const { sharedRef: _drop, ...rest } = t;
                      return rest;
                    }),
                    sharedFlashcardRefs: (prev.sharedFlashcardRefs || []).filter(
                      (r) => r.shareId !== deletedId
                    ),
                  };
                });
              }}
              onOpenCopiedNotes={handleOpenSubjectNotes}
              onOpenCopiedFlashcards={handleOpenSubjectCards}
            />
          )}

          {activeTab === 'progress' && (
            <MemoProgressView
              workspace={workspace}
              onNavigate={handleNavigate}
            />
          )}

          {activeTab === 'assistant' && (
            <MemoAssistantView
              workspace={workspace}
              uid={firebaseUser?.uid ?? null}
              sidebarOpen={pageSidebarOpen}
              initialContext={pendingAssistantContext}
              onConsumeInitialContext={() => setPendingAssistantContext(null)}
              onUpdateWorkspace={updateWorkspace}
            />
          )}

          {(activeTab === 'vault' || activeTab === 'admin') && (
            <MemoProfileVaultView
              workspace={workspace}
              firebaseUser={firebaseUser}
              account={account}
              accountError={accountLoadError}
              vaultUnlocked={vaultUnlocked}
              profile={profile}
              devices={devices}
              activity={activity}
              chunkCount={chunkCount}
              syncState={syncState}
              syncError={syncErrorMessage}
              hasGuestData={hasGuestData}
              conflictBackups={conflictBackups}
              onResolveConflictBackup={handleResolveConflictBackup}
              initialSection={activeTab === 'admin' ? 'admin' : vaultSection}
              onOpenAuth={handleOpenAuthModal}
              onRetryAccountLoad={
                firebaseUser ? () => loadSignedInAccount(firebaseUser) : undefined
              }
              onSendVerificationEmail={
                firebaseUser && !firebaseUser.emailVerified
                  ? handleSendVerificationEmail
                  : undefined
              }
              onSignOut={handleSignOut}
              onLockVault={handleLockVault}
              onSaveProfile={handleSaveProfile}
              onRotatePassphrase={handleRotatePassphrase}
              onForceSync={handleForceSync}
              onImportGuestData={handleImportGuestNow}
              onRemoveDevice={handleRemoveDevice}
              onDeviceRenamed={handleDeviceRenamed}
              onOpenCustomize={handleOpenCustomizeModal}
              onOpenUniversalImport={handleOpenImportModal}
              onOpenRevisionCards={handleOpenRevisionCards}
              onOpenPlannerOptions={handleOpenPlannerOptions}
              onOpenShareCode={handleOpenShareCode}
              onImportWorkspaceData={handleImportWorkspaceData}
              onResetWorkspace={handleResetWorkspace}
            />
          )}

          </Suspense>
          </ErrorBoundary>
          )}

          {practiceMounted && (
            <div className={activeTab === 'practice' ? 'h-full w-full' : 'hidden'}>
              <ErrorBoundary
                contextLabel="practice"
                onReset={handleResetToHome}
              >
                <Suspense fallback={<RouteViewFallback />}>
                <LazyPracticeView
                  workspace={workspace}
                  selectedSubjectId={selectedSubjectId}
                  onSelectSubjectId={setSelectedSubjectId}
                  sidebarOpen={!pageSidebarsCollapsed.practice}
                  onLibrarySidebarActiveChange={setPracticeLibrarySidebarActive}
                  onUpdateWorkspace={updateWorkspace}
                  onOpenImport={handleOpenImportModal}
                  onShareDeck={handleShareDeck}
                  getExistingDeckShare={findExistingDeckShare}
                  onPublishDeckChanges={handlePublishDeckChanges}
                  launchTopicFilter={flashcardTopicLaunch}
                  onConsumeLaunchTopic={handleConsumeLaunchTopic}
                  launchDeckRequest={launchDeckRequest}
                  onConsumeLaunchDeck={() => setLaunchDeckRequest(null)}
                  onActiveDeckChange={(deckId) => setSelectedDeckId(deckId)}
                  deckSnapshot={deckSnapshot}
                  defaultNickname={accountDisplayName}
                  initialMode={practiceMode}
                  modeNonce={practiceModeNonce}
                  onModeChange={setPracticeMode}
                  isActiveTab={activeTab === 'practice'}
                  pendingQuizLaunch={pendingQuizLaunch}
                  onConsumeQuizLaunch={handleConsumeQuizLaunch}
                  onNavigate={handleNavigate}
                  onReturnToLastNotes={handleReturnToLastNotes}
                />
                </Suspense>
              </ErrorBoundary>
            </div>
          )}
        </main>
      </div>

      {importModalOpen && (
        <Suspense fallback={null}>
          <LazyUniversalImportModal
            open={importModalOpen}
            onClose={handleCloseImportModal}
            workspace={workspace}
            defaultSubjectId={
              selectedSubjectId === 'ALL' ? workspace.subjects[0]?.id || '' : selectedSubjectId
            }
            onOpenApiKeySettings={() => {
              setImportModalOpen(false);
              handleNavigate('vault', { vaultSection: 'data' });
            }}
            onOpenNotebookLm={() => {
              setImportModalOpen(false);
              setNotebookLmModalOpen(true);
            }}
            onApplyImport={(updater, msg, targetSubjectId, targetTopicId) => {
              updateWorkspace(updater);
              setImportModalOpen(false);
              if (targetTopicId) {
                handleNavigate('notes', {
                  subjectId: targetSubjectId || undefined,
                  topicId: targetTopicId,
                });
              } else {
                if (targetSubjectId) setSelectedSubjectId(targetSubjectId);
                if (activeTab !== 'practice') {
                  handleNavigate('practice', {
                    subjectId: targetSubjectId || undefined,
                  });
                }
              }
              if (msg) setImportToast(msg);
            }}
          />
        </Suspense>
      )}

      {notebookLmModalOpen && (
        <Suspense fallback={null}>
          <LazyNotebookLmImportModal
            open={notebookLmModalOpen}
            onClose={handleCloseNotebookLmModal}
            workspace={workspace}
            defaultSubjectId={
              selectedSubjectId === 'ALL' ? workspace.subjects[0]?.id || '' : selectedSubjectId
            }
            activeTopic={
              selectedTopicId
                ? workspace.topics.find((t) => t.id === selectedTopicId && !t.taskOnly) || null
                : null
            }
            onUpdateWorkspace={updateWorkspace}
            onImported={(subjId, topicId) => {
              setNotebookLmModalOpen(false);
              handleNavigate('notes', {
                subjectId: subjId || undefined,
                topicId: topicId || undefined,
              });
              setImportToast('Imported NotebookLM notes into your study notebook.');
            }}
          />
        </Suspense>
      )}

      {Boolean(shareTarget) && (
        <Suspense fallback={null}>
          <LazyShareItemModal
            open={Boolean(shareTarget)}
            onClose={handleCloseShareModal}
            target={shareTarget}
        firebaseUser={firebaseUser}
        authorName={accountDisplayName}
        onOpenAuth={() => {
          setShareTarget(null);
          setAuthModalOpen(true);
        }}
        onPublished={(item, topicId, flashcardCtx) => {
          clearCommunityCache();
          setUserSharedItems((prev) => [
            item,
            ...prev.filter((existing) => existing.id !== item.id),
          ]);
          const targetTopicId = topicId || item.notesPayload?.topicOldId;
          if (item.type === 'notes' && targetTopicId) {
            const subIds = (item.notesPayload?.subTopics || [])
              .map((st) => st.oldId)
              .filter(Boolean);
            updateWorkspace((prev) => ({
              ...prev,
              topics: prev.topics.map((t) =>
                t.id === targetTopicId
                  ? {
                      ...t,
                      sharedRef: {
                        shareId: item.id,
                        shareCode: item.shareCode,
                        title: item.title,
                        visibility: item.visibility,
                        lastPublishedAt: item.updatedAt,
                        includedSubTopicIds: subIds,
                      },
                    }
                  : t
              ),
            }));
          } else if (item.type === 'flashcards') {
            const fallbackSubjId =
              flashcardCtx?.subjectId ||
              latestWorkspaceRef.current.subjects.find(
                (s) => s.name.trim().toLowerCase() === item.subjectName.trim().toLowerCase()
              )?.id ||
              '';
            const scopeKey =
              flashcardCtx?.scopeKey || (fallbackSubjId ? `subject::${fallbackSubjId}` : '');
            if (fallbackSubjId && scopeKey) {
              const nextRef: SharedFlashcardLink = {
                shareId: item.id,
                shareCode: item.shareCode,
                subjectId: fallbackSubjId,
                scopeKey,
                title: item.title,
                visibility: item.visibility,
                lastPublishedAt: item.updatedAt,
                ...(flashcardCtx?.sectionNames?.length
                  ? { sectionNames: flashcardCtx.sectionNames }
                  : {}),
                ...(flashcardCtx?.topicIds?.length
                  ? { topicIds: flashcardCtx.topicIds }
                  : {}),
              };
              updateWorkspace((prev) => ({
                ...prev,
                sharedFlashcardRefs: [
                  ...(prev.sharedFlashcardRefs || []).filter(
                    (r) => r.scopeKey !== scopeKey && r.shareId !== item.id
                  ),
                  nextRef,
                ],
              }));
            }
          }
        }}
      />
        </Suspense>
      )}

      {customizeOpen && (
        <Suspense fallback={null}>
          <LazyCustomizeModal
            open={customizeOpen}
            onClose={handleCloseCustomizeModal}
            look={look}
            onChangeLook={(next) => setLook(normalizeLook(next))}
            onResetLook={() => setLook({ ...DEFAULT_LOOK })}
          />
        </Suspense>
      )}

      {authModalOpen && (
        <Suspense fallback={null}>
          <LazyAuthVaultModal
            open={authModalOpen}
            onClose={handleCloseAuthModal}
            firebaseUser={firebaseUser}
            account={account}
            accountError={accountLoadError}
            vaultUnlocked={vaultUnlocked}
            hasGuestData={hasGuestData}
            onRetryAccountLoad={firebaseUser ? () => loadSignedInAccount(firebaseUser) : undefined}
            onSendVerificationEmail={
              firebaseUser && !firebaseUser.emailVerified ? handleSendVerificationEmail : undefined
            }
            onSignInGoogle={handleSignInGoogle}
            onSignOut={handleSignOut}
            onCreateVault={handleCreateVault}
            onUnlockWithPassphrase={handleUnlockWithPassphrase}
            onUnlockWithRecovery={handleUnlockWithRecovery}
          />
        </Suspense>
      )}

      <FloatingStopwatchTab
        stopwatch={stopwatch}
        hidden={activeTab === 'timer' && timerMode === 'stopwatch'}
        toastMessage={swToast}
        onToggle={handleToggleStopwatch}
        onLap={handleLapStopwatch}
        onReset={handleResetStopwatch}
        onStopAndLog={handleStopAndLogStopwatch}
        onDismiss={handleDismissStopwatch}
        onOpenPlannerTimer={() => {
          setTimerMode('stopwatch');
          handleNavigate('timer');
        }}
        onFloatMiniBox={() => {
          setTimerMode('stopwatch');
          void handleOpenFloatingPip();
        }}
      />

      {showDailyBriefing && (
        <Suspense fallback={null}>
          <LazyDailyBriefingModal
            open={showDailyBriefing}
        todayIso={briefingTodayIso}
        workspace={workspace}
        displayName={accountDisplayName}
        onDismiss={handleDismissDailyBriefing}
        onToggleTodo={(todoId) => {
          updateWorkspace((prev) => ({
            ...prev,
            todos: prev.todos.map((t) =>
              t.id === todoId
                ? {
                    ...t,
                    done: !t.done,
                    doneAt: !t.done ? new Date().toISOString() : undefined,
                  }
                : t
            ),
            updatedAt: new Date().toISOString(),
          }));
        }}
        onToggleBlockDone={(blockId) => {
          updateWorkspace((prev) => ({
            ...prev,
            calendarBlocks: prev.calendarBlocks.map((b) =>
              b.id === blockId ? { ...b, done: !b.done } : b
            ),
            updatedAt: new Date().toISOString(),
          }));
        }}
        onOpenPlanner={() => {
          setPlannerSubTab('todo');
          handleNavigate('planner');
        }}
        onOpenCalendar={() => handleNavigate('calendar')}
        onOpenFlashcards={() => handleNavigate('flashcards')}
          />
        </Suspense>
      )}

      {importToast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-16 left-1/2 z-50 flex w-[calc(100vw-1.5rem)] max-w-md -translate-x-1/2 items-center gap-2.5 rounded-xl border border-[color-mix(in_srgb,var(--ok)_42%,var(--line))] bg-[var(--card)] px-3.5 py-2.5 text-xs font-medium text-[var(--ink)] shadow-lg md:bottom-4"
        >
          <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--ok)]" aria-hidden="true" />
          <span className="min-w-0 flex-1">{importToast}</span>
          <button
            type="button"
            aria-label="Dismiss notification"
            onClick={() => setImportToast(null)}
            className="sd-btn h-7 w-7 sm:h-6 sm:w-6 shrink-0 p-0 text-[var(--mute)] hover:text-[var(--ink)]"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      )}

      <GlobalQuickSearch
        open={quickSearchOpen}
        workspace={workspace}
        onClose={handleCloseQuickSearch}
        onNavigate={handleNavigate}
        onOpenImport={handleOpenImportModal}
      />

      <MemoMobileBottomNav activeTab={activeTab} onSelectTab={handleNavigate} />

      <OfflineIndicator />

      {bootMounted && (
        <AppLaunchScreen
          progress={bootProgress}
          statusLabel={bootStatusLabel}
          exiting={bootReady}
        />
      )}
    </div>
  );
}
