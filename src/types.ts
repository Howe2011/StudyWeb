import { Timestamp } from 'firebase/firestore';

export type UserRole = 'student' | 'educator' | 'admin';
export type EncryptionMode = 'passphrase' | 'device-wrapped';
export type AppModule = 'revision' | 'planner';

export type WorkspaceTab =
  | 'home'
  | 'subjects'
  | 'library'
  | 'notes'
  | 'practice'
  | 'flashcards'
  | 'mcq'
  | 'calendar'
  | 'planner'
  | 'timer'
  | 'quiz'
  | 'community'
  | 'progress'
  | 'assistant'
  | 'vault'
  | 'admin';

export type PlannerSubTab = 'calendar' | 'todo';

export interface UserAccountDoc {
  uid: string;
  role: UserRole;
  displayName: string;
  encryptionMode: EncryptionMode;
  keySalt: string;
  wrappedDek: string;
  wrappedDekIv: string;
  recoveryWrappedDek?: string;
  recoveryWrappedDekIv?: string;
  keyVersion: number;
  disabled?: boolean;
  suspendedReason?: string;
  adminNote?: string;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface DecryptedProfile {
  email: string;
  fullName: string;
  school: string;
  yearGroup: string;
  examBoard: string;
  targetGrades: string;
  studyNotes: string;
}

export interface EncryptedSyncDocRecord {
  ownerId: string;
  app: AppModule;
  chunkKey: string;
  chunkIndex: number;
  totalChunks: number;
  ciphertext: string;
  iv: string;
  alg: 'AES-GCM-256';
  checksum: string;
  deviceId: string;
  deviceName: string;
  keyVersion: number;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface UserDeviceDoc {
  ownerId: string;
  deviceId: string;
  deviceName: string;
  platform: string;
  lastSeenAt: Timestamp;
  createdAt: Timestamp;
}

export interface UserActivityDoc {
  id: string;
  ownerId: string;
  action: string;
  deviceName: string;
  createdAt: Timestamp;
}

export interface LiveTimerState {
  active: boolean;
  running: boolean;
  text: string;
  mode: string;
  subject: string;
}

export interface StopwatchState {
  running: boolean;
  elapsedSec: number;
  text: string;
  subjectId?: string;
  subjectName: string;
  topicId?: string;
  topicName?: string;
  laps: number[];
  dismissed: boolean;
}

export type ColorPalette =
  | ''
  | 'paper'
  | 'sage'
  | 'contrast'
  | 'ocean'
  | 'lavender'
  | 'rose'
  | 'sand'
  | 'nord'
  | 'emerald'
  | 'custom';

export interface ThemeColorSet {
  bg: string;
  card: string;
  ink: string;
  accent: string;
  line: string;
}

export interface CustomThemeTokens {
  bg: string;
  card: string;
  ink: string;
  accent: string;
  line: string;
  light?: ThemeColorSet;
  dark?: ThemeColorSet;
}

export interface SavedCustomTheme {
  id: string;
  name: string;
  tokens: CustomThemeTokens;
}

export type UiStyleId =
  | ''
  | 'big-study'
  | 'tactile'
  | 'floating'
  | 'editorial'
  | 'brutalist';

export interface AppearanceSettings {
  th: '' | 'light' | 'dark';
  pal?: ColorPalette;
  uiStyle?: UiStyleId;
  zm: number;
  lh: number;
  mw: string;
  ff: string;
  customTheme?: CustomThemeTokens;
  savedThemes?: SavedCustomTheme[];
}

export interface PlannerUiSettings {
  acc?: string;
  w?: string;
  dn?: string;
  rad?: number;
  ttl?: string;
  sub?: string;
  hsub?: boolean;
  tc?: number;
  pc?: number;
}

// ============================================================================
// Unified Native Workspace Data Model (v2)
// ============================================================================

export type NotePartRole = 'core' | 'process' | 'compare' | 'example' | 'risk';

export interface NoteSectionBlock {
  id: string;
  heading: string;
  points: string[];
  accentColor?: NoteAccentColor;
  partRole?: NotePartRole;
}

export interface KeyTermPair {
  id: string;
  term: string;
  definition: string;
}

export interface TimelineEventItem {
  id: string;
  date: string;
  title: string;
  detail: string;
  significance?: string;
  era?: string;
  keyEvent?: boolean;
}

export type NoteAccentColor = 'default' | 'blue' | 'green' | 'purple' | 'amber' | 'rose';

export type NoteProcessingLevel = 'raw' | 'smart-clean' | 'smart-structure' | 'ai-improve';

export type NoteCalloutTone =
  | 'key-fact'
  | 'definition'
  | 'warning'
  | 'example'
  | 'tip'
  | 'formula'
  | 'quote'
  | 'important'
  | 'note';

export type NoteSourceType =
  | 'manual'
  | 'pdf'
  | 'docx'
  | 'txt'
  | 'markdown'
  | 'html'
  | 'url'
  | 'gdocs'
  | 'quizlet'
  | 'gizmo'
  | 'notebooklm'
  | 'flashcards'
  | 'mcq'
  | 'image'
  | 'backup';

export interface NoteSourceMeta {
  sourceType: NoteSourceType;
  sourceLabel?: string;
  sourceUrl?: string;
  fileName?: string;
  mimeType?: string;
  pageCount?: number;
  importedAt: string;
  detectedConfidence?: 'high' | 'medium' | 'low';
}

export type NoteBlockV2 =
  | { id: string; type: 'heading'; text: string; level: 1 | 2 | 3; sectionId?: string; partRole?: NotePartRole; accentColor?: NoteAccentColor }
  | { id: string; type: 'paragraph'; text: string; sectionId?: string }
  | { id: string; type: 'bullet'; text: string; indent?: number; sectionId?: string }
  | { id: string; type: 'numbered'; text: string; index?: number; sectionId?: string }
  | { id: string; type: 'checklist'; text: string; checked: boolean; sectionId?: string }
  | { id: string; type: 'callout'; tone: NoteCalloutTone; title?: string; body: string; accentColor?: NoteAccentColor; sectionId?: string }
  | { id: string; type: 'table'; headers: string[]; rows: string[][]; caption?: string; accentColor?: NoteAccentColor; sectionId?: string }
  | { id: string; type: 'math'; latex: string; label?: string; display?: boolean; sectionId?: string }
  | { id: string; type: 'code'; code: string; language?: string; caption?: string; sectionId?: string }
  | { id: string; type: 'image'; src: string; alt?: string; caption?: string; width?: 'sm' | 'md' | 'lg' | 'full'; sectionId?: string }
  | { id: string; type: 'flow'; steps: string[]; caption?: string; sectionId?: string }
  | { id: string; type: 'collapsible'; title: string; body: string; defaultOpen?: boolean; sectionId?: string }
  | { id: string; type: 'link'; label: string; url: string; note?: string; sectionId?: string }
  | { id: string; type: 'divider'; sectionId?: string };

export interface NoteMigrationMeta {
  schemaVersion: number;
  status: 'migrated' | 'already-current' | 'preserved-legacy' | 'failed';
  migratedAt?: string;
  sourceFormat?: 'legacy-structured' | 'legacy-html' | 'original-html' | 'empty' | 'v2';
  warnings?: string[];
  preservedOriginal?: boolean;
}

export interface NoteOriginalBackup {
  savedAt: string;
  reason: 'migration' | 'import-replace' | 'ai-improve' | 'smart-structure' | 'smart-clean';
  summary: string;
  sections: NoteSectionBlock[];
  keyTerms: KeyTermPair[];
  examTip: string;
  workedExample: string;
  accentColor?: NoteAccentColor;
  legacyHtml?: string;
  originalHtml?: string;
  hasLegacyHtml?: boolean;
  hasOriginalHtml?: boolean;
  preferOriginalFormat?: boolean;
  /** Non-empty when full backup is persisted externally (e.g. IndexedDB / chunked store) to keep cloud sync docs compact. */
  externalBackupId?: string;
  /** Approximate UTF-8 byte length of full backup payload. */
  fullByteLength?: number;
  /** Lightweight integrity hash of full serialized backup. */
  checksum?: string;
}

export interface NoteTransformSnapshot {
  id: string;
  label: string;
  level: NoteProcessingLevel;
  createdAt: string;
  summary: string;
  sections: NoteSectionBlock[];
  keyTerms: KeyTermPair[];
  examTip: string;
  workedExample: string;
  blocks?: NoteBlockV2[];
}

export interface StructuredNoteData {
  summary: string;
  sections: NoteSectionBlock[];
  keyTerms: KeyTermPair[];
  examTip: string;
  workedExample: string;
  accentColor?: NoteAccentColor;
  legacyHtml?: string;
  originalHtml?: string;
  preferOriginalFormat?: boolean;
  updatedAt: string;
  // Optional additive v2 fields (backward-compatible with all existing consumers)
  schemaVersion?: number;
  blocks?: NoteBlockV2[];
  sourceMeta?: NoteSourceMeta;
  processingLevel?: NoteProcessingLevel;
  migrationMeta?: NoteMigrationMeta;
  originalBackup?: NoteOriginalBackup;
  transformSnapshots?: NoteTransformSnapshot[];
}

export interface SharedTopicLink {
  shareId: string;
  shareCode: string;
  title: string;
  visibility: SharedItemVisibility;
  lastPublishedAt: string;
  includedSubTopicIds?: string[];
}

export interface NoteFolder {
  id: string;
  subjectId: string;
  parentFolderId?: string;
  name: string;
  order?: number;
  specTopicId?: string; // optional preserved link to legacy specification item
  createdAt: string;
  updatedAt?: string;
}

export interface StudyTopic {
  id: string;
  subjectId: string;
  parentTopicId?: string;
  noteFolderId?: string; // Independent folder container in Notes Studio ('' or undefined = subject root)
  noteParentTopicId?: string; // Legacy independent parent in Study Notes (kept for backward migration)
  noteOrder?: number; // Independent display order inside Study Notes / folder
  name: string;
  subtitle?: string;
  favourite?: boolean;
  specCode?: string;
  tags?: string[];
  taskOnly?: boolean; // When true, lives only in Subjects specification (not in Study Notes)
  noteOnly?: boolean; // When true, lives only in Study Notes (not in Subjects specification)
  completed?: boolean;
  confidence?: 0 | 1 | 2 | 3; // 0=Not started, 1=Weak/Red, 2=Alright/Amber, 3=Mastered/Green
  notes: StructuredNoteData;
  timelineEvents?: TimelineEventItem[];
  sharedRef?: SharedTopicLink;
  createdAt: string;
}

export interface StudySubject {
  id: string;
  name: string;
  examBoard: string;
  color: string;
  examDate: string;
  weight: 1 | 2 | 3; // 1=Low, 2=Standard, 3=High priority
  targetGrade?: string;
  hasTimeline?: boolean;
  createdAt: string;
}

export interface StudyFlashcard {
  id: string;
  subjectId: string;
  topicId?: string;
  sectionName: string;
  q: string;
  a: string;
  box: 1 | 2 | 3 | 4 | 5;
  dueAt: number;
  lastReviewedAt?: number;
  intervalDays?: number;
  ease?: number;
  lapses?: number;
  reps?: number;
  flagged: boolean;
  createdAt: string;
  // Optional explicit links connecting a derived flashcard to its source MCQ / canonical learning item
  learningItemId?: string;
  sourceMcqDeckId?: string;
  sourceMcqCardId?: string;
  // Snapshot of the last synced MCQ content so edits can propagate safely without clobbering manual card edits
  sourceQuestionSnapshot?: string;
  sourceAnswerSnapshot?: string;
  userEdited?: boolean;
  sourceDetached?: boolean;
  sourceDeletedAt?: string;
  sourceSyncConflict?: boolean;
}

export interface TodoStepItem {
  text: string;
  done: boolean;
}

export interface PlannerGroupItem {
  id: string;
  name: string;
  color: string;
}

export interface TodoTaskItem {
  id: string;
  title: string;
  subjectId?: string;
  topicId?: string;
  subjectOnly?: boolean; // When true, lives only in the subject's Tasks tab until pushed to Planner
  dueDate: string;
  /**
   * Explicit Calendar placement date (separate from `dueDate` deadline):
   * - `undefined`: legacy compatibility — fall back to `dueDate`
   * - `YYYY-MM-DD`: explicitly placed on that calendar date
   * - `null`: explicitly unscheduled from Calendar without deleting the task
   */
  calendarDate?: string | null;
  priority: 0 | 1 | 2 | 3; // 0=None, 1=Low, 2=Normal, 3=High
  done: boolean;
  doneAt?: string;
  category?: string;
  starred?: boolean;
  addedToday?: string; // YYYY-MM-DD
  tags?: string[];
  estMins?: number;
  repeat?: '' | 'daily' | 'weekdays' | 'weekly' | 'monthly';
  steps?: TodoStepItem[];
  note?: string;
  createdAt: string;
}

export interface CalendarStudyBlock {
  id: string;
  date: string; // YYYY-MM-DD
  startTime: string; // HH:mm
  durationMins: number;
  endTime?: string; // HH:mm optional (used for busy blocks)
  title: string;
  subjectId?: string;
  topicId?: string;
  groupId?: string;
  todoId?: string;
  kind: 'revision' | 'exam' | 'past-paper' | 'flashcards' | 'busy';
  done: boolean;
  manual?: boolean;
}

export interface PlannerSchedulePrefs {
  weekdayStart: string;
  weekendStart: string;
  availHours: number[]; // Mon..Sun 7 numbers
}

export type CalendarDefaultView = 'month' | 'week' | 'day' | 'agenda';

export interface CalendarPreferences {
  defaultView?: CalendarDefaultView;
  compactLayout?: boolean;
  showCompletedTasks?: boolean;
}

export type PlannerDefaultGroupMode = 'due' | 'cat' | 'sub' | 'pri' | 'none';
export type PlannerDefaultSortMode = 'due' | 'pri' | 'new' | 'az';

export interface PlannerPreferences {
  defaultGroupMode?: PlannerDefaultGroupMode;
  defaultSortMode?: PlannerDefaultSortMode;
  compactLayout?: boolean;
  showCompletedTasks?: boolean;
}

export interface HomeWidgetPrefs {
  dueCards: boolean;
  schedule: boolean;
  timer: boolean;
  todos: boolean;
  mastery: boolean;
}

export type HomeWidgetId =
  | 'todayOverview'
  | 'todayTasks'
  | 'dueCards'
  | 'timer'
  | 'schedule'
  | 'todos'
  | 'mastery'
  | 'dailyGoal'
  | 'examCountdowns'
  | 'scratchpad'
  | 'flashcardBreakdown'
  | 'liveQuiz'
  | 'studyGuide'
  | 'progOverview'
  | 'progWeek'
  | 'progHeatmap'
  | 'progPace'
  | 'progTodo'
  | 'progNumbers'
  | 'pastPapers'
  | 'sessionLog'
  | 'progHours'
  | 'weakTopics'
  | 'miniCalendar'
  | 'fullCalendar'
  | 'examTimetable'
  | 'quickNotes'
  | 'quickFlashcards'
  | 'subjectBreakdown'
  | 'topicChecklist'
  | 'gradeTargetTracker'
  | 'communityNotes'
  | 'revisionPriorities'
  | 'quickActions';

export interface HomeWidgetLayoutItem {
  id: HomeWidgetId;
  cols: number; // 3..12 on 12-column desktop grid
  h?: number | null; // Optional custom height in px
}

export interface StudyLogEntry {
  id: string;
  date: string; // YYYY-MM-DD
  time?: string; // HH:mm
  mins: number;
  subjectId?: string;
  kind?: 'timer' | 'pomo' | 'manual' | 'recall';
  note?: string;
}

export interface PastPaperScore {
  id: string;
  subjectId?: string;
  paper: string;
  mark: number;
  total: number;
  date: string;
}

export interface CustomCountdownItem {
  id: string;
  title: string;
  date: string;
}

export interface DailyStudyTaskItem {
  id: string;
  subjectId: string;
  topicId?: string;
  kind: 'recall' | 'paper';
  done: number; // 0=pending, 1=weak, 2=alright, 3=mastered, 4=done
}

export interface DeckGroup {
  id: string;
  name: string;
  subjectId: string;
  sectionNames: string[];
  linkedTopicIds?: string[];
  createdAt: string;
}

export interface McqFolderGroup {
  id: string;
  name: string;
  subject: string;
  deckIds: string[];
  deckTitles?: string[];
  createdAt: string;
}

export interface SharedFlashcardLink {
  shareId: string;
  shareCode: string;
  subjectId: string;
  scopeKey: string; // 'subject::<subjectId>' | 'topic::<topicId>' | 'section::<subjectId>::<lowerSection>'
  title: string;
  visibility: SharedItemVisibility;
  lastPublishedAt: string;
  sectionNames?: string[];
  topicIds?: string[];
}

export interface WorkspaceData {
  version: 2;
  subjects: StudySubject[];
  topics: StudyTopic[];
  noteFolders?: NoteFolder[];
  flashcards: StudyFlashcard[];
  deckGroups?: DeckGroup[];
  mcqSubjects?: string[];
  mcqFolders?: McqFolderGroup[];
  mcqFoldersInitialized?: boolean;
  sharedFlashcardRefs?: SharedFlashcardLink[];
  todos: TodoTaskItem[];
  plannerGroups?: PlannerGroupItem[];
  calendarBlocks: CalendarStudyBlock[];
  plannerPrefs?: PlannerSchedulePrefs;
  studyMinutesLogged: number;
  studyStreakDays: number;
  lastStudyDate: string;
  dailyGoalMinutes?: number;
  scratchpad?: string;
  studyLog?: StudyLogEntry[];
  paperScores?: PastPaperScore[];
  customCountdowns?: CustomCountdownItem[];
  dailyStudyTasks?: {
    date: string;
    items: DailyStudyTaskItem[];
  };
  homeWidgets: HomeWidgetPrefs;
  homeLayout?: HomeWidgetLayoutItem[];
  homeLayoutVersion?: number;
  calendarPrefs?: CalendarPreferences;
  plannerViewPrefs?: PlannerPreferences;
  deletedIds?: Record<string, string>;
  updatedAt: string;
}

export interface WorkspaceConflictRecord {
  id: string;
  createdAt: string;
  reason: string;
  itemsSummary: string[];
  localSnapshot: WorkspaceData;
  remoteSnapshot: WorkspaceData;
}

// ============================================================================
// Community & Direct Sharing Types (Replaces Study Packs)
// ============================================================================

export type SharedItemType = 'notes' | 'flashcards' | 'subject';
export type SharedItemVisibility = 'public' | 'unlisted';

export interface SharedNotesSubTopic {
  oldId: string;
  parentOldId?: string;
  topicName: string;
  specCode?: string;
  tags?: string[];
  notes: StructuredNoteData;
  timelineEvents?: TimelineEventItem[];
}

export interface SharedNotesPayload {
  topicName: string;
  topicOldId?: string;
  specCode?: string;
  notes: StructuredNoteData;
  timelineEvents?: TimelineEventItem[];
  subTopics?: SharedNotesSubTopic[];
}

export interface SharedFlashcardsPayload {
  sectionName: string;
  cards: Array<{ q: string; a: string; sectionName?: string }>;
}

export interface SharedSubjectPayload {
  subject: {
    name: string;
    examBoard: string;
    color: string;
    hasTimeline?: boolean;
  };
  topics: Array<{
    name: string;
    parentTopicName?: string;
    specCode?: string;
    notes: StructuredNoteData;
    timelineEvents?: TimelineEventItem[];
  }>;
  cards: Array<{
    topicName?: string;
    sectionName: string;
    q: string;
    a: string;
  }>;
}

export interface SharedStudyItem {
  id: string;
  shareCode: string;
  type: SharedItemType;
  title: string;
  subjectName: string;
  examBoard: string;
  summary: string;
  visibility: SharedItemVisibility;
  ownerId: string;
  ownerName: string;
  itemCount: number;
  copyCount: number;
  createdAt: string;
  updatedAt: string;
  notesPayload?: SharedNotesPayload;
  flashcardsPayload?: SharedFlashcardsPayload;
  subjectPayload?: SharedSubjectPayload;
}

// ============================================================================
// Live Quiz & Compatibility Snapshot Types
// ============================================================================

export interface DeckSubject {
  id: string;
  n: string;
  kind: 'tl' | 'doc';
  custom?: boolean;
}

export interface DeckTopic {
  id: string;
  name: string;
  label: string;
  subjId: string;
  subjName: string;
  views: {
    notes: boolean;
    timeline: boolean;
    mindmap: boolean;
  };
}

export interface DeckSection {
  id: string;
  topicId: string;
  name: string;
  subjId: string;
}

export interface DeckFlashcard {
  id: string;
  secId: string;
  secName: string;
  topicId: string;
  topicName: string;
  subjId: string;
  subjName: string;
  q: string;
  a: string;
  box: number;
  flagged: boolean;
  due: boolean;
}

export interface DeckSnapshot {
  subjects: DeckSubject[];
  topics: DeckTopic[];
  sections: DeckSection[];
  cards: DeckFlashcard[];
  deckGroups?: DeckGroup[];
}

export interface QuizSectionInfo {
  name: string;
  count: number;
}

export interface QuizDeckSummary {
  id: string;
  title: string;
  subject?: string;
  cardCount: number;
  sections: QuizSectionInfo[];
  createdAt: string;
}

export interface QuizCardItem {
  id: string;
  deckId: string;
  question: string;
  answer: string;
  section: string;
  position: number;
  options?: string[];
  correctIndex?: number;
  learningItemId?: string;
}

export interface QuizDeckDetail extends QuizDeckSummary {
  cards: QuizCardItem[];
}

export type QuizGameMode = 'classic' | 'monster-brawl';
export type QuizQuestionFormat = 'typed' | 'mcq' | 'adaptive';
export type BrawlDifficulty = 'easy' | 'medium' | 'hard' | 'impossible';
export type BrawlPlayMode = 'collab' | 'compete';
export type BrawlMonsterKind =
  | 'slime'
  | 'imp'
  | 'golem'
  | 'drake'
  | 'titan'
  | 'swarmer'
  | 'juggernaut'
  | 'stalker';

export interface QuizBrawlStats {
  xp: number;
  level: number;
  kills: number;
  wave: number;
  hp: number;
  maxHp: number;
  weaponCount?: number;
  survivedSec?: number;
  alive?: boolean;
  x?: number;
  y?: number;
  vx?: number;
  vy?: number;
  facing?: 1 | -1;
  shielded?: boolean;
}

export interface BrawlNetMonster {
  uid: number;
  kind: BrawlMonsterKind;
  x: number;
  y: number;
  vx: number;
  vy: number;
  hp: number;
  maxHp: number;
  speed: number;
  radius: number;
  damage: number;
  xpValue: number;
  facing: 1 | -1;
  spawnTimer: number;
  isBoss?: boolean;
  isFinalBoss?: boolean;
  isMegaBoss?: boolean;
  isOmegaBoss?: boolean;
  isElite?: boolean;
  eliteTrait?: 'berserk' | 'shield' | 'volatile' | 'vortex';
  flashTimer: number;
}

export interface BrawlNetCrystal {
  id: number;
  x: number;
  y: number;
  value: number;
  kind: 'emerald' | 'cyan' | 'gold' | 'heart' | 'blood';
}

export interface BrawlNetProjectile {
  id: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  damage: number;
  fromEnemy: boolean;
  color: string;
}

export interface BrawlWorldSnapshot {
  wave: number;
  waveTimer: number;
  monsters: BrawlNetMonster[];
  crystals: BrawlNetCrystal[];
  enemyProjectiles: BrawlNetProjectile[];
  xpGrants: Record<string, number>;
  healGrants: Record<string, number>;
  killGrants?: Record<string, number>;
  brawlMode?: BrawlPlayMode;
  coopPlayerCount: number;
  overdrive?: boolean;
  megaBossPhase?: boolean;
  overdriveUpgradesTaken?: number;
  finalBossVictory?: boolean;
  teamXp?: number;
  teamXpInLevel?: number;
  teamXpNextLevel?: number;
  teamLevel?: number;
  teamQuizActive?: boolean;
  teamQuizEpoch?: number;
  teamResumeEpoch?: number;
  teamStarterHold?: boolean;
  serverTs: number;
}

export interface BrawlHeroPacket {
  playerId: string;
  nickname: string;
  seq?: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  hp: number;
  maxHp: number;
  level: number;
  xp: number;
  kills: number;
  facing: 1 | -1;
  aimAngle: number;
  shielded: boolean;
  dashing: boolean;
  starterReady?: boolean;
  teamReadyEpoch?: number;
  abilities?: Record<string, number>;
}

export interface BrawlDamageEvent {
  uid: number;
  dmg: number;
  kbX: number;
  kbY: number;
  crit: boolean;
}

export interface BrawlCoopActionPacket {
  playerId: string;
  hits?: BrawlDamageEvent[];
  pickedCrystalIds?: number[];
  starterReady?: boolean;
  teamReadyEpoch?: number;
  slash?: { x: number; y: number; angle: number; radius: number; color: string };
  bolt?: { points: Array<{ x: number; y: number }> };
  nova?: { x: number; y: number; maxRadius: number; color: string };
  laser?: { x1: number; y1: number; x2: number; y2: number; width?: number; color: string };
  hammer?: { x: number; y: number; radius: number };
  harpoon?: { x1: number; y1: number; x2: number; y2: number; color?: string };
  prism?: { x: number; y: number; angle: number };
}

export interface QuizBrawlQuestion {
  id: string;
  cardId?: string;
  question: string;
  section: string;
  choices?: string[];
  answer?: string;
  hasAuthoredOptions?: boolean;
}

export interface QuizSubmissionInfo {
  answer: string;
  correct: boolean;
  gradingSource: 'local' | 'ai' | 'fallback';
  pointsAwarded: number;
  streakBonus: number;
  elapsedMs: number;
}

export interface QuizPlayerState {
  id: string;
  nickname: string;
  isHost: boolean;
  score: number;
  streak: number;
  bestStreak: number;
  correctCount: number;
  connected: boolean;
  hasSubmitted: boolean;
  gradingStatus: 'grading' | 'done' | null;
  lastSubmission: QuizSubmissionInfo | null;
  brawlStats?: QuizBrawlStats;
}

export interface QuizRoomState {
  code: string;
  deckId: string;
  deckTitle: string;
  selectedSections: string[];
  timerSeconds: 15 | 20 | 30;
  gameMode?: QuizGameMode;
  questionFormat?: QuizQuestionFormat;
  brawlDifficulty?: BrawlDifficulty;
  brawlMode?: BrawlPlayMode;
  status: 'lobby' | 'question' | 'reveal' | 'finished';
  totalQuestions: number;
  currentIndex: number;
  roundId?: string;
  questionStartedAt: number | null;
  questionEndsAt: number | null;
  serverNow: number;
  currentQuestion: {
    id: string;
    question: string;
    section: string;
    choices?: string[];
    blankPrompt?: {
      mode: 'phrase-cloze' | 'word-scaffold';
      segments: Array<{ text: string; isBlank: boolean; blankIndex?: number }>;
      blankCount: number;
      wordCount?: number;
      isNumeric?: boolean;
    };
    officialAnswer?: string;
    cardId?: string;
  } | null;
  brawlDeck?: QuizBrawlQuestion[];
  players: QuizPlayerState[];
}
