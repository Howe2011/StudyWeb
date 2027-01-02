import type { CommunityTypeFilter } from '../components/CommunityView';
import type { VaultSection } from '../components/ProfileVaultView';
import type { PlannerSubTab, WorkspaceTab } from '../types';

export type PracticeRouteMode = 'library' | 'flashcards' | 'mcq' | 'mixed' | 'live';

export interface AssistantLaunchContext {
  kind: 'note' | 'flashcard_deck' | 'mcq_deck';
  id: string;
  subjectId: string;
  subjectName: string;
  title: string;
  excerpt: string;
  prompt?: string;
}

export interface NavigateOptions {
  subjectId?: string;
  topicId?: string;
  deckId?: string;
  itemId?: string;
  startTopicFlashcards?: boolean;
  practiceMode?: PracticeRouteMode;
  plannerTab?: PlannerSubTab | 'calendar' | 'timer';
  vaultSection?: VaultSection;
  openQuickAdd?: boolean;
  communityTypeFilter?: CommunityTypeFilter;
  shareCode?: string;
  dateIso?: string;
  assistantContext?: AssistantLaunchContext;
}

export type AppNavigateFn = (tab: WorkspaceTab, opts?: NavigateOptions) => void;

export interface NavDestinationMeta {
  id: WorkspaceTab;
  label: string;
  mobileLabel?: string;
  matchTabs?: WorkspaceTab[];
  description: string;
}

export const PRIMARY_NAV_DESTINATIONS: NavDestinationMeta[] = [
  {
    id: 'home',
    label: 'Home',
    description: 'Daily focus launchpad and upcoming priorities',
  },
  {
    id: 'subjects',
    label: 'Subjects',
    description: 'Syllabus topics, exams, and subject organisation',
  },
  {
    id: 'notes',
    label: 'Notes Studio',
    mobileLabel: 'Notes',
    matchTabs: ['notes'],
    description: 'Structured notes, folders, reading mode, and imports',
  },
  {
    id: 'practice',
    label: 'Practice',
    matchTabs: ['practice', 'flashcards', 'mcq', 'quiz'],
    description: 'Flashcards, MCQs, mixed practice, and live arena',
  },
  {
    id: 'planner',
    label: 'Planner',
    matchTabs: ['planner'],
    description: 'Tasks, deadlines, and revision priorities',
  },
  {
    id: 'calendar',
    label: 'Calendar',
    matchTabs: ['calendar'],
    description: 'Month, week, day, and agenda schedule',
  },
  {
    id: 'progress',
    label: 'Progress',
    description: 'Mastery tracking, weak items, and study logs',
  },
];

export const SECONDARY_TOOL_DESTINATIONS: NavDestinationMeta[] = [
  {
    id: 'assistant',
    label: 'AI Assistant',
    description: 'Contextual study help using your own Gemini key',
  },
  {
    id: 'library',
    label: 'All Resources',
    description: 'Cross-workspace index for notes, flashcards, and MCQs',
  },
  {
    id: 'timer',
    label: 'Focus Timer',
    description: 'Pomodoro, countdown timer, and study stopwatch',
  },
  {
    id: 'community',
    label: 'Community',
    description: 'Shared study decks and public notes',
  },
];

export const WORKSPACE_TAB_LABELS: Record<WorkspaceTab, string> = {
  home: 'Home',
  subjects: 'Subjects',
  library: 'All Resources',
  notes: 'Notes Studio',
  practice: 'Practice',
  flashcards: 'Practice',
  mcq: 'Practice',
  calendar: 'Calendar',
  planner: 'Planner',
  timer: 'Focus Timer',
  community: 'Community',
  quiz: 'Practice',
  progress: 'Progress',
  assistant: 'AI Assistant',
  vault: 'Account & Settings',
  admin: 'Admin',
};

const VALID_WORKSPACE_TABS = new Set<WorkspaceTab>([
  'home',
  'subjects',
  'library',
  'notes',
  'practice',
  'flashcards',
  'mcq',
  'calendar',
  'planner',
  'timer',
  'quiz',
  'community',
  'progress',
  'assistant',
  'vault',
  'admin',
]);

const VALID_VAULT_SECTIONS = new Set<VaultSection>([
  'account',
  'data',
  'admin',
]);

export function isNavDestinationActive(
  item: Pick<NavDestinationMeta, 'id' | 'matchTabs'>,
  activeTab: WorkspaceTab
): boolean {
  if (item.matchTabs && item.matchTabs.length > 0) {
    return item.matchTabs.includes(activeTab);
  }
  return activeTab === item.id;
}

export interface ResolvedNavigationTarget {
  activeTab: WorkspaceTab;
  practiceMode?: PracticeRouteMode;
  plannerSubTab?: PlannerSubTab;
  vaultSection?: VaultSection;
  subjectId?: string;
  topicId?: string | null;
  deckId?: string | null;
  itemId?: string | null;
  clearTopicSelection?: boolean;
  startTopicFlashcards?: boolean;
  openQuickAdd?: boolean;
  clearQuickAdd?: boolean;
  communityTypeFilter?: CommunityTypeFilter;
  shareCode?: string;
  dateIso?: string | null;
  assistantContext?: AssistantLaunchContext;
}

/**
 * Normalizes public and legacy tab identifiers into one coherent shell target.
 * Keeps compatibility with callers passing 'flashcards', 'mcq', 'quiz', 'admin', etc.
 */
export function resolveNavigationTarget(
  tab: WorkspaceTab,
  opts?: NavigateOptions
): ResolvedNavigationTarget {
  const result: ResolvedNavigationTarget = {
    activeTab: tab,
    ...(opts?.subjectId ? { subjectId: opts.subjectId } : {}),
    ...(opts?.communityTypeFilter ? { communityTypeFilter: opts.communityTypeFilter } : {}),
    ...(opts?.shareCode ? { shareCode: opts.shareCode.trim().toUpperCase() } : {}),
    ...(opts?.assistantContext ? { assistantContext: opts.assistantContext } : {}),
  };

  if (opts?.topicId) {
    result.topicId = opts.topicId;
  } else if (tab === 'notes') {
    result.clearTopicSelection = true;
  }

  if (opts?.deckId && opts.deckId.trim()) {
    result.deckId = opts.deckId.trim();
  }

  if (opts?.itemId && opts.itemId.trim()) {
    result.itemId = opts.itemId.trim();
  }

  if (opts?.vaultSection) {
    result.vaultSection = opts.vaultSection;
  }

  if (opts?.openQuickAdd) {
    result.openQuickAdd = true;
  } else if (tab !== 'subjects') {
    result.clearQuickAdd = true;
  }

  if (opts?.plannerTab) {
    if (opts.plannerTab === 'calendar') {
      result.activeTab = 'calendar';
      result.dateIso = opts.dateIso || null;
      return result;
    }
    if (opts.plannerTab === 'timer') {
      result.activeTab = 'timer';
      return result;
    }
    result.plannerSubTab = opts.plannerTab;
  }

  if (tab === 'admin') {
    result.activeTab = 'vault';
    result.vaultSection = 'admin';
    return result;
  }

  if (tab === 'vault' && !opts?.vaultSection) {
    result.vaultSection = 'account';
  }

  if (tab === 'calendar') {
    result.activeTab = 'calendar';
    result.dateIso = opts?.dateIso || null;
    return result;
  }

  if (tab === 'practice') {
    result.activeTab = 'practice';
    result.practiceMode = opts?.practiceMode || 'library';
    if (opts?.topicId) {
      result.startTopicFlashcards = Boolean(opts.startTopicFlashcards);
    }
    return result;
  }

  if (tab === 'flashcards') {
    result.activeTab = 'practice';
    result.practiceMode = 'flashcards';
    if (opts?.topicId) {
      result.startTopicFlashcards = Boolean(opts.startTopicFlashcards);
    }
    return result;
  }

  if (tab === 'mcq') {
    result.activeTab = 'practice';
    result.practiceMode = opts?.deckId ? 'mcq' : 'library';
    return result;
  }

  if (tab === 'quiz') {
    result.activeTab = 'practice';
    result.practiceMode = 'live';
    return result;
  }

  return result;
}

export interface ParsedRouteState {
  hasExplicitRoute: boolean;
  activeTab: WorkspaceTab;
  practiceMode: PracticeRouteMode;
  subjectId?: string;
  topicId?: string;
  deckId?: string;
  itemId?: string;
  dateIso?: string;
  plannerSubTab?: PlannerSubTab;
  vaultSection?: VaultSection;
  shareCode?: string;
}

const VALID_PRACTICE_MODES = new Set<PracticeRouteMode>([
  'library',
  'flashcards',
  'mcq',
  'mixed',
  'live',
]);

export function parseNavigationFromSearch(search: string): ParsedRouteState {
  const fallback: ParsedRouteState = {
    hasExplicitRoute: false,
    activeTab: 'home',
    practiceMode: 'library',
  };

  try {
    const params = new URLSearchParams(search || '');
    const rawShare = params.get('share')?.trim().toUpperCase();
    const rawTab = params.get('tab')?.trim().toLowerCase() as WorkspaceTab | undefined;
    const rawMode = params.get('mode')?.trim().toLowerCase() as PracticeRouteMode | undefined;
    const rawSubject = params.get('subject')?.trim() || undefined;
    const rawTopic = params.get('topic')?.trim() || params.get('note')?.trim() || undefined;
    const rawDeck = params.get('deck')?.trim() || undefined;
    const rawItem = params.get('item')?.trim() || undefined;
    const rawDate = params.get('date')?.trim() || undefined;
    const rawPlanner = params.get('planner')?.trim().toLowerCase();
    const rawVault = params.get('vault')?.trim().toLowerCase() as VaultSection | undefined;

    if (rawTab && VALID_WORKSPACE_TABS.has(rawTab)) {
      const requestedMode: PracticeRouteMode | undefined =
        rawMode && VALID_PRACTICE_MODES.has(rawMode) ? rawMode : undefined;
      const resolved = resolveNavigationTarget(rawTab, {
        subjectId: rawSubject,
        topicId: rawTopic,
        deckId: rawDeck,
        itemId: rawItem,
        dateIso: rawDate,
        practiceMode: requestedMode,
        plannerTab:
          rawPlanner === 'todo' || rawPlanner === 'calendar' ? rawPlanner : undefined,
        vaultSection: rawVault && VALID_VAULT_SECTIONS.has(rawVault) ? rawVault : undefined,
        shareCode: rawShare,
      });

      return {
        hasExplicitRoute: true,
        activeTab: resolved.activeTab,
        practiceMode: resolved.practiceMode || requestedMode || 'library',
        subjectId: resolved.subjectId,
        topicId: resolved.topicId ?? undefined,
        deckId: resolved.deckId ?? undefined,
        itemId: resolved.itemId ?? undefined,
        dateIso: resolved.dateIso ?? undefined,
        plannerSubTab: resolved.plannerSubTab,
        vaultSection: resolved.vaultSection,
        shareCode: resolved.shareCode,
      };
    }

    if (rawShare) {
      return {
        hasExplicitRoute: true,
        activeTab: 'community',
        practiceMode: 'library',
        shareCode: rawShare,
      };
    }
  } catch {
    // ignore malformed query strings
  }

  return fallback;
}

export interface UrlSyncInput {
  activeTab: WorkspaceTab;
  practiceMode: PracticeRouteMode;
  selectedSubjectId?: string;
  selectedTopicId?: string | null;
  selectedDeckId?: string | null;
  selectedItemId?: string | null;
  calendarFocusDate?: string | null;
  vaultSection?: VaultSection;
  shareCode?: string | null;
}

export function buildSearchFromNavigation(input: UrlSyncInput): string {
  const params = new URLSearchParams();

  if (input.activeTab !== 'home') {
    params.set('tab', input.activeTab);
  }

  if (input.activeTab === 'practice' && input.practiceMode !== 'library') {
    params.set('mode', input.practiceMode);
  }

  if (
    (input.activeTab === 'subjects' ||
      input.activeTab === 'notes' ||
      input.activeTab === 'practice') &&
    input.selectedSubjectId &&
    input.selectedSubjectId !== 'ALL'
  ) {
    params.set('subject', input.selectedSubjectId);
  }

  if (input.activeTab === 'notes' && input.selectedTopicId) {
    params.set('topic', input.selectedTopicId);
  }

  if (input.activeTab === 'practice' && input.selectedDeckId) {
    params.set('deck', input.selectedDeckId);
  }

  if (input.activeTab === 'practice' && input.selectedItemId) {
    params.set('item', input.selectedItemId);
  }

  if (input.activeTab === 'calendar' && input.calendarFocusDate) {
    params.set('date', input.calendarFocusDate);
  }

  if (input.activeTab === 'vault' && input.vaultSection && input.vaultSection !== 'account') {
    params.set('vault', input.vaultSection);
  }

  if (input.activeTab === 'community' && input.shareCode) {
    params.set('share', input.shareCode);
  }

  const encoded = params.toString();
  return encoded ? `?${encoded}` : '';
}
