import { ChangeEvent, FormEvent, useEffect, useMemo, useState } from 'react';
import { User } from 'firebase/auth';
import {
  Check,
  Copy,
  Database,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileSpreadsheet,
  FileText,
  HelpCircle,
  KeyRound,
  Laptop,
  Library,
  Lock,
  LogOut,
  Palette,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import { AdminPanel } from './AdminPanel';
import { ErrorBoundary } from './ErrorBoundary';
import { buildApiHeaders } from '../lib/apiAuthHeaders';
import {
  downloadBoldMcqTemplate,
  downloadFlashcardsCsvTemplate,
  downloadNotesMarkdownTemplate,
  downloadWorkspaceBackupTemplate,
} from '../lib/backupTemplates';
import {
  AdaptiveMemoryRecord,
  loadAdaptiveMemoryMap,
  mergeAdaptiveMemoryMaps,
  saveAdaptiveMemoryMap,
} from '../lib/adaptivePractice';
import {
  ByokProvider,
  DEFAULT_GEMINI_FORMAT_MODEL,
  DEFAULT_GROK_MODEL,
  DEFAULT_OPENAI_BASE_URL,
  DEFAULT_OPENAI_MODEL,
  maskApiKey,
  saveByokConfig,
  useByokConfig,
} from '../lib/byokStore';
import { getDeviceInfo, setCustomDeviceName } from '../lib/device';
import { CloudQuizCard } from '../lib/liveQuizCloud';
import {
  fetchMcqDecksApi,
  loadMcqDeckCardsApi,
  McqBackendMode,
  persistMcqDeckApi,
} from '../lib/mcqDeckApi';
import { isNoteEmpty, structuredNoteToHtml } from '../lib/noteFormat';
import {
  formatMcqBankAsBoldText,
  formatMcqBankAsCsv,
  formatWorkspaceScheduleCsv,
  structuredNoteToMarkdown,
} from '../lib/practiceExport';
import {
  BackupImportCounts,
  BackupMcqDeckRecord,
  parseBackupJsonToWorkspace,
} from '../lib/smartImporter';
import { BOOTSTRAP_ADMIN_EMAIL } from '../lib/syncService';
import { createEmptyWorkspace } from '../lib/workspaceStore';
import {
  DecryptedProfile,
  QuizDeckSummary,
  UserAccountDoc,
  UserActivityDoc,
  UserDeviceDoc,
  WorkspaceConflictRecord,
  WorkspaceData,
} from '../types';

export type VaultSection = 'account' | 'data' | 'admin';

export type BackupCategory =
  | 'subjects'
  | 'notes'
  | 'flashcards'
  | 'quizzes'
  | 'timelines'
  | 'planner';

interface ProfileVaultViewProps {
  workspace: WorkspaceData;
  firebaseUser: User | null;
  account: UserAccountDoc | null;
  accountError?: string | null;
  vaultUnlocked: boolean;
  profile: DecryptedProfile | null;
  devices: UserDeviceDoc[];
  activity: UserActivityDoc[];
  chunkCount: number;
  syncState: 'idle' | 'syncing' | 'synced' | 'error' | 'offline';
  syncError?: string | null;
  hasGuestData: boolean;
  conflictBackups?: WorkspaceConflictRecord[];
  onResolveConflictBackup?: (conflictId: string, action: 'keep-local' | 'keep-remote' | 'dismiss') => void;
  initialSection?: VaultSection;
  onOpenAuth: () => void;
  onRetryAccountLoad?: () => Promise<void>;
  onSendVerificationEmail?: () => Promise<void>;
  onSignOut: () => Promise<void>;
  onLockVault: () => Promise<void>;
  onSaveProfile: (profile: DecryptedProfile) => Promise<void>;
  onRotatePassphrase: (newPassphrase: string) => Promise<string>;
  onForceSync: () => Promise<void>;
  onImportGuestData: () => Promise<void>;
  onRemoveDevice: (deviceId: string) => Promise<void>;
  onDeviceRenamed: () => Promise<void>;
  onOpenCustomize: () => void;
  onOpenUniversalImport: () => void;
  onOpenRevisionCards: () => void;
  onOpenPlannerOptions: () => void;
  onOpenShareCode?: (shareCode: string) => void;
  onImportWorkspaceData: (incoming: WorkspaceData, mode: 'merge' | 'replace') => Promise<void>;
  onResetWorkspace: () => Promise<void>;
}

const ALL_CATEGORIES: {
  id: BackupCategory;
  label: string;
  desc: string;
}[] = [
  { id: 'subjects', label: 'Subjects & Topics', desc: 'Subjects, exam dates, and topic hierarchy' },
  { id: 'notes', label: 'Structured Notes', desc: 'Summaries, sections, key terms & worked examples' },
  { id: 'flashcards', label: 'Flashcards', desc: 'Decks, cards, folders & spaced-repetition progress' },
  {
    id: 'quizzes',
    label: 'MCQ Quizzes & Practice',
    desc: 'Multiple-choice decks, folders & progressive recall mastery',
  },
  { id: 'timelines', label: 'Timelines', desc: 'History timeline milestones & eras' },
  {
    id: 'planner',
    label: 'Planner, Groups & Calendar',
    desc: 'Custom planner groups, calendar blocks, to-do tasks & study logs',
  },
];

function downloadBlob(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function csvCell(val: string): string {
  return `"${String(val || '').replace(/"/g, '""')}"`;
}

function formatVaultTimestamp(ts: unknown, fallback: string): string {
  if (!ts) return fallback;
  try {
    if (typeof (ts as { toDate?: unknown }).toDate === 'function') {
      const date = (ts as { toDate: () => Date }).toDate();
      return date instanceof Date && !Number.isNaN(date.getTime())
        ? date.toLocaleString()
        : fallback;
    }
    if (typeof (ts as { seconds?: unknown }).seconds === 'number') {
      const date = new Date((ts as { seconds: number }).seconds * 1000);
      return Number.isNaN(date.getTime()) ? fallback : date.toLocaleString();
    }
    if (typeof ts === 'string' || typeof ts === 'number' || ts instanceof Date) {
      const date = new Date(ts);
      return Number.isNaN(date.getTime()) ? fallback : date.toLocaleString();
    }
  } catch {
    return fallback;
  }
  return fallback;
}

function filterWorkspaceByCategories(
  ws: WorkspaceData,
  cats: Record<BackupCategory, boolean>
): WorkspaceData {
  const next = createEmptyWorkspace();
  if (cats.subjects || cats.notes || cats.timelines || cats.flashcards || cats.quizzes) {
    next.subjects = [...ws.subjects];
  }
  if (cats.notes || cats.timelines || cats.subjects) {
    next.topics = ws.topics.map((t) => ({
      ...t,
      notes: cats.notes
        ? t.notes
        : {
            summary: '',
            sections: [],
            keyTerms: [],
            examTip: '',
            workedExample: '',
            updatedAt: t.notes.updatedAt,
          },
      timelineEvents: cats.timelines ? t.timelineEvents : undefined,
    }));
  }
  if (cats.flashcards) {
    next.flashcards = [...ws.flashcards];
    if (ws.deckGroups) next.deckGroups = [...ws.deckGroups];
    if (ws.sharedFlashcardRefs) next.sharedFlashcardRefs = [...ws.sharedFlashcardRefs];
  }
  if (cats.quizzes) {
    if (ws.mcqSubjects) next.mcqSubjects = [...ws.mcqSubjects];
    if (ws.mcqFolders) next.mcqFolders = [...ws.mcqFolders];
    if (ws.deckGroups && !next.deckGroups?.length) next.deckGroups = [...ws.deckGroups];
  }
  if (cats.planner) {
    next.todos = [...ws.todos];
    next.calendarBlocks = [...ws.calendarBlocks];
    if (ws.plannerGroups) next.plannerGroups = [...ws.plannerGroups];
    next.studyMinutesLogged = ws.studyMinutesLogged;
    next.studyStreakDays = ws.studyStreakDays;
    next.lastStudyDate = ws.lastStudyDate;
    if (ws.plannerPrefs) {
      next.plannerPrefs = {
        ...ws.plannerPrefs,
        availHours: [...ws.plannerPrefs.availHours],
      };
    }
    if (ws.studyLog) next.studyLog = [...ws.studyLog];
    if (ws.paperScores) next.paperScores = [...ws.paperScores];
    if (ws.customCountdowns) next.customCountdowns = [...ws.customCountdowns];
    if (ws.dailyStudyTasks) {
      next.dailyStudyTasks = {
        date: ws.dailyStudyTasks.date,
        items: [...ws.dailyStudyTasks.items],
      };
    }
  }
  return next;
}

export function ProfileVaultView({
  workspace,
  firebaseUser,
  account,
  accountError,
  vaultUnlocked,
  profile,
  devices,
  activity,
  chunkCount,
  syncState,
  syncError,
  hasGuestData,
  conflictBackups = [],
  onResolveConflictBackup,
  initialSection = 'account',
  onOpenAuth,
  onRetryAccountLoad,
  onSendVerificationEmail,
  onSignOut,
  onLockVault,
  onSaveProfile,
  onRotatePassphrase,
  onForceSync,
  onImportGuestData,
  onRemoveDevice,
  onDeviceRenamed,
  onOpenCustomize,
  onOpenUniversalImport,
  onOpenRevisionCards,
  onOpenPlannerOptions,
  onOpenShareCode,
  onImportWorkspaceData,
  onResetWorkspace,
}: ProfileVaultViewProps) {
  const currentDev = getDeviceInfo();
  const [section, setSection] = useState<VaultSection>(initialSection);
  const [form, setForm] = useState<DecryptedProfile>({
    email: firebaseUser?.email || '',
    fullName: firebaseUser?.displayName || '',
    school: '',
    yearGroup: '',
    examBoard: 'GCSE / Edexcel',
    targetGrades: '',
    studyNotes: '',
  });
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileSaved, setProfileSaved] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [retryingAccount, setRetryingAccount] = useState(false);
  const [sendingVerification, setSendingVerification] = useState(false);
  const [verificationSentMsg, setVerificationSentMsg] = useState<string | null>(null);

  const [devName, setDevName] = useState(currentDev.deviceName);
  const [newPass, setNewPass] = useState('');
  const [confirmPass, setConfirmPass] = useState('');
  const [rotatedCode, setRotatedCode] = useState<string | null>(null);
  const [secError, setSecError] = useState<string | null>(null);
  const [busySec, setBusySec] = useState(false);
  const [armReset, setArmReset] = useState(false);
  const [resettingWorkspace, setResettingWorkspace] = useState(false);

  const [exportCats, setExportCats] = useState<Record<BackupCategory, boolean>>({
    subjects: true,
    notes: true,
    flashcards: true,
    quizzes: true,
    timelines: true,
    planner: true,
  });
  const [exportStatus, setExportStatus] = useState<string | null>(null);
  const [exportBusy, setExportBusy] = useState(false);
  const [mcqDecks, setMcqDecks] = useState<QuizDeckSummary[]>([]);
  const [mcqBackendMode, setMcqBackendMode] = useState<McqBackendMode>('server');

  const [importSourceTab, setImportSourceTab] = useState<'file' | 'text'>('file');
  const [importTextRaw, setImportTextRaw] = useState('');
  const [parsedBackup, setParsedBackup] = useState<{
    fileName: string;
    formatLabel: string;
    workspace: WorkspaceData;
    mcqDecks: BackupMcqDeckRecord[];
    adaptivePractice?: Record<string, AdaptiveMemoryRecord>;
    available: Record<BackupCategory, boolean>;
    counts: BackupImportCounts;
  } | null>(null);
  const [importCats, setImportCats] = useState<Record<BackupCategory, boolean>>({
    subjects: true,
    notes: true,
    flashcards: true,
    quizzes: true,
    timelines: true,
    planner: true,
  });
  const [importMode, setImportMode] = useState<'merge' | 'replace'>('merge');
  const [importStatus, setImportStatus] = useState<{ ok: boolean; msg: string } | null>(null);
  const [importing, setImporting] = useState(false);

  // BYOK (Bring Your Own AI API Key) state
  const savedByok = useByokConfig();
  const [byokProvider, setByokProvider] = useState<ByokProvider>(
    () => savedByok?.provider || 'gemini'
  );
  const [byokKeyInput, setByokKeyInput] = useState<string>(() => savedByok?.apiKey || '');
  const [byokModelInput, setByokModelInput] = useState<string>(() => savedByok?.model || '');
  const [byokBaseUrlInput, setByokBaseUrlInput] = useState<string>(
    () => savedByok?.baseUrl || ''
  );
  const [showByokKey, setShowByokKey] = useState(false);
  const [showByokAdvanced, setShowByokAdvanced] = useState(false);
  const [showByokGuide, setShowByokGuide] = useState(false);
  const [testingByok, setTestingByok] = useState(false);
  const [byokStatus, setByokStatus] = useState<{ ok: boolean; msg: string } | null>(null);

  useEffect(() => {
    if (savedByok) {
      setByokProvider(savedByok.provider);
      setByokKeyInput(savedByok.apiKey);
      setByokModelInput(savedByok.model || '');
      setByokBaseUrlInput(savedByok.baseUrl || '');
    }
  }, [savedByok]);

  useEffect(() => {
    setSection(initialSection);
  }, [initialSection]);

  useEffect(() => {
    let active = true;
    void fetchMcqDecksApi('server')
      .then(({ decks, mode }) => {
        if (!active) return;
        setMcqDecks(decks);
        setMcqBackendMode(mode);
      })
      .catch(() => {
        // non-fatal
      });
    return () => {
      active = false;
    };
  }, [section]);

  useEffect(() => {
    if (profile && typeof profile === 'object') {
      setForm({
        email: typeof profile.email === 'string' ? profile.email : firebaseUser?.email || '',
        fullName:
          typeof profile.fullName === 'string'
            ? profile.fullName
            : firebaseUser?.displayName || '',
        school: typeof profile.school === 'string' ? profile.school : '',
        yearGroup: typeof profile.yearGroup === 'string' ? profile.yearGroup : '',
        examBoard:
          typeof profile.examBoard === 'string' ? profile.examBoard : 'GCSE / Edexcel',
        targetGrades: typeof profile.targetGrades === 'string' ? profile.targetGrades : '',
        studyNotes: typeof profile.studyNotes === 'string' ? profile.studyNotes : '',
      });
    } else if (firebaseUser) {
      setForm((prev) => ({
        ...prev,
        email: firebaseUser.email || prev.email,
        fullName: firebaseUser.displayName || prev.fullName,
      }));
    }
  }, [profile, firebaseUser]);

  const summary = useMemo(() => {
    const topics = Array.isArray(workspace?.topics) ? workspace.topics : [];
    const flashcards = Array.isArray(workspace?.flashcards) ? workspace.flashcards : [];
    const subjects = Array.isArray(workspace?.subjects) ? workspace.subjects : [];
    const todos = Array.isArray(workspace?.todos) ? workspace.todos : [];
    const calendarBlocks = Array.isArray(workspace?.calendarBlocks)
      ? workspace.calendarBlocks
      : [];

    const noteDocs = topics.filter((t) => t && !isNoteEmpty(t.notes)).length;
    const timelineTopics = topics.filter(
      (t) => Array.isArray(t?.timelineEvents) && t.timelineEvents.length > 0
    ).length;
    const timelineEventsCount = topics.reduce(
      (acc, t) => acc + (Array.isArray(t?.timelineEvents) ? t.timelineEvents.length : 0),
      0
    );
    const masteredCards = flashcards.filter((c) => Number(c?.box) >= 4).length;
    const totalMcqQuestions = mcqDecks.reduce((acc, d) => acc + (d.cardCount || 0), 0);

    return {
      subjects: subjects.length,
      topics: topics.length,
      noteDocs,
      flashcards: flashcards.length,
      masteredCards,
      mcqDecks: mcqDecks.length,
      totalMcqQuestions,
      timelineTopics,
      timelineEventsCount,
      todos: todos.length,
      calendarBlocks: calendarBlocks.length,
    };
  }, [workspace, mcqDecks]);

  const handleProfileSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSavingProfile(true);
    setProfileSaved(false);
    setProfileError(null);
    try {
      await onSaveProfile(form);
      setProfileSaved(true);
      setTimeout(() => setProfileSaved(false), 2500);
    } catch (err) {
      setProfileError(
        err instanceof Error ? err.message : 'Unable to save encrypted profile right now.'
      );
    } finally {
      setSavingProfile(false);
    }
  };

  const handleRotate = async (e: FormEvent) => {
    e.preventDefault();
    setSecError(null);
    setRotatedCode(null);
    if (newPass.length < 8) {
      setSecError('New passphrase must be at least 8 characters.');
      return;
    }
    if (newPass !== confirmPass) {
      setSecError('Passphrases do not match.');
      return;
    }
    setBusySec(true);
    try {
      const code = await onRotatePassphrase(newPass);
      setRotatedCode(code);
      setNewPass('');
      setConfirmPass('');
    } catch (err) {
      setSecError(err instanceof Error ? err.message : 'Failed to rotate passphrase.');
    } finally {
      setBusySec(false);
    }
  };

  const handleRenameDevice = async (e: FormEvent) => {
    e.preventDefault();
    setCustomDeviceName(devName);
    await onDeviceRenamed();
  };

  const loadFullMcqBanks = async (): Promise<
    Array<{ id: string; title: string; subject: string; createdAt: string; cards: CloudQuizCard[] }>
  > => {
    const { decks: latestDecks, mode } = await fetchMcqDecksApi(mcqBackendMode);
    setMcqDecks(latestDecks);
    setMcqBackendMode(mode);
    return Promise.all(
      latestDecks.map(async (d) => ({
        id: d.id,
        title: d.title,
        subject: d.subject || 'General',
        createdAt: d.createdAt,
        cards: await loadMcqDeckCardsApi(mode, d.id),
      }))
    );
  };

  const buildBackupJson = async () => {
    const filtered = filterWorkspaceByCategories(workspace, exportCats);
    const fullMcqs = exportCats.quizzes ? await loadFullMcqBanks() : [];
    const adaptiveMap = exportCats.quizzes ? loadAdaptiveMemoryMap() : {};
    const adaptiveKeys = Object.keys(adaptiveMap).length;

    const payload: Record<string, unknown> = {
      app: 'studyweb',
      v: 2,
      exported: new Date().toISOString(),
      workspace: filtered,
      ...(exportCats.quizzes && fullMcqs.length > 0 ? { mcqDecks: fullMcqs } : {}),
      ...(exportCats.quizzes && adaptiveKeys > 0 ? { adaptivePractice: adaptiveMap } : {}),
    };

    const itemCount =
      filtered.subjects.length +
      filtered.topics.length +
      filtered.flashcards.length +
      filtered.todos.length +
      filtered.calendarBlocks.length +
      fullMcqs.length +
      (adaptiveKeys > 0 ? 1 : 0);

    return {
      json: JSON.stringify(payload, null, 2),
      itemCount,
      mcqCount: fullMcqs.length,
    };
  };

  const handleDownloadJson = async () => {
    if (exportBusy) return;
    setExportBusy(true);
    try {
      const { json, itemCount, mcqCount } = await buildBackupJson();
      if (!itemCount) {
        setExportStatus('No saved items matched your selected categories.');
        return;
      }
      downloadBlob(
        `studyweb-backup-${new Date().toISOString().slice(0, 10)}.json`,
        json,
        'application/json'
      );
      setExportStatus(
        `Downloaded JSON backup (${itemCount} study records${
          mcqCount > 0 ? `, including ${mcqCount} MCQ quiz deck${mcqCount === 1 ? '' : 's'}` : ''
        }).`
      );
    } finally {
      setExportBusy(false);
    }
  };

  const handleCopyJson = async () => {
    if (exportBusy) return;
    setExportBusy(true);
    try {
      const { json, itemCount } = await buildBackupJson();
      if (!itemCount) {
        setExportStatus('No saved items matched your selected categories.');
        return;
      }
      try {
        await navigator.clipboard.writeText(json);
        setExportStatus(`Copied JSON backup (${itemCount} records) to clipboard.`);
      } catch {
        setExportStatus('Clipboard blocked — use Download JSON instead.');
      }
    } finally {
      setExportBusy(false);
    }
  };

  const handleDownloadFlashcardsCsv = () => {
    if (workspace.flashcards.length === 0) {
      setExportStatus('No flashcards saved yet.');
      return;
    }
    const subjMap = new Map(workspace.subjects.map((s) => [s.id, s.name]));
    const csv =
      'question,answer,section,subject\n' +
      workspace.flashcards
        .map((c) =>
          [
            csvCell(c.q),
            csvCell(c.a),
            csvCell(c.sectionName || 'Core Deck'),
            csvCell(subjMap.get(c.subjectId) || 'General'),
          ].join(',')
        )
        .join('\n');
    downloadBlob(`studyweb-flashcards-${new Date().toISOString().slice(0, 10)}.csv`, csv, 'text/csv');
    setExportStatus(`Exported ${workspace.flashcards.length} flashcard(s) as CSV.`);
  };

  const handleDownloadMcqTxt = async () => {
    if (exportBusy) return;
    setExportBusy(true);
    try {
      const banks = await loadFullMcqBanks();
      const nonEmpty = banks.filter((b) => b.cards.length > 0);
      if (!nonEmpty.length) {
        setExportStatus('No Multiple Choice quizzes saved yet.');
        return;
      }
      const txt = formatMcqBankAsBoldText(nonEmpty);
      const qCount = nonEmpty.reduce((s, b) => s + b.cards.length, 0);
      downloadBlob(
        `studyweb-mcq-quizzes-${new Date().toISOString().slice(0, 10)}.txt`,
        txt,
        'text/plain;charset=utf-8'
      );
      setExportStatus(
        `Exported ${nonEmpty.length} MCQ deck(s) (${qCount} questions) as Bold-Keyword Text.`
      );
    } finally {
      setExportBusy(false);
    }
  };

  const handleDownloadMcqCsv = async () => {
    if (exportBusy) return;
    setExportBusy(true);
    try {
      const banks = await loadFullMcqBanks();
      const nonEmpty = banks.filter((b) => b.cards.length > 0);
      if (!nonEmpty.length) {
        setExportStatus('No Multiple Choice quizzes saved yet.');
        return;
      }
      const csv = formatMcqBankAsCsv(nonEmpty);
      const qCount = nonEmpty.reduce((s, b) => s + b.cards.length, 0);
      downloadBlob(
        `studyweb-mcq-quizzes-${new Date().toISOString().slice(0, 10)}.csv`,
        csv,
        'text/csv;charset=utf-8'
      );
      setExportStatus(`Exported ${nonEmpty.length} MCQ deck(s) (${qCount} questions) as CSV.`);
    } finally {
      setExportBusy(false);
    }
  };

  const handleDownloadNotesHtml = () => {
    const populated = workspace.topics.filter((t) => !isNoteEmpty(t.notes));
    if (populated.length === 0) {
      setExportStatus('No structured notes saved yet.');
      return;
    }
    const subjMap = new Map(workspace.subjects.map((s) => [s.id, s.name]));
    const body = populated
      .map(
        (t) =>
          `<section>${structuredNoteToHtml(
            `${subjMap.get(t.subjectId) || 'Subject'} — ${t.name}`,
            t.notes
          )}</section><hr>`
      )
      .join('\n');
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>StudyWeb Notes</title><style>body{font-family:system-ui,sans-serif;max-width:820px;margin:32px auto;padding:0 20px;line-height:1.55}table{border-collapse:collapse;width:100%}td,th{border:1px solid #ccc;padding:6px 10px}blockquote{border-left:3px solid #2F5F8A;padding-left:12px;color:#333}</style></head><body>${body}</body></html>`;
    downloadBlob(`studyweb-notes-${new Date().toISOString().slice(0, 10)}.html`, html, 'text/html');
    setExportStatus(`Exported ${populated.length} note document(s) as HTML.`);
  };

  const handleDownloadNotesMarkdown = () => {
    const populated = workspace.topics.filter((t) => !isNoteEmpty(t.notes));
    if (populated.length === 0) {
      setExportStatus('No structured notes saved yet.');
      return;
    }
    const subjMap = new Map(workspace.subjects.map((s) => [s.id, s.name]));
    const md = populated
      .map((t) => structuredNoteToMarkdown(t.name, subjMap.get(t.subjectId) || 'Subject', t.notes))
      .join('\n\n---\n\n');
    downloadBlob(
      `studyweb-notes-${new Date().toISOString().slice(0, 10)}.md`,
      md,
      'text/markdown;charset=utf-8'
    );
    setExportStatus(`Exported ${populated.length} note document(s) as Markdown.`);
  };

  const handleDownloadTodosCsv = () => {
    if (workspace.todos.length === 0) {
      setExportStatus('No to-do tasks saved yet.');
      return;
    }
    const subjMap = new Map(workspace.subjects.map((s) => [s.id, s.name]));
    const csv =
      'task,subject,due_date,priority,completed\n' +
      workspace.todos
        .map((t) =>
          [
            csvCell(t.title),
            csvCell(t.subjectId ? subjMap.get(t.subjectId) || '' : ''),
            csvCell(t.dueDate || ''),
            csvCell(t.priority === 3 ? 'High' : t.priority === 1 ? 'Low' : 'Normal'),
            csvCell(t.done ? 'Yes' : 'No'),
          ].join(',')
        )
        .join('\n');
    downloadBlob(`studyweb-todos-${new Date().toISOString().slice(0, 10)}.csv`, csv, 'text/csv');
    setExportStatus(`Exported ${workspace.todos.length} to-do task(s) as CSV.`);
  };

  const handleDownloadScheduleCsv = () => {
    if (
      workspace.todos.length === 0 &&
      workspace.calendarBlocks.length === 0 &&
      workspace.subjects.every((s) => !s.examDate)
    ) {
      setExportStatus('No schedule items, exams, or to-dos saved yet.');
      return;
    }
    const csv = formatWorkspaceScheduleCsv(workspace);
    downloadBlob(
      `studyweb-schedule-${new Date().toISOString().slice(0, 10)}.csv`,
      csv,
      'text/csv;charset=utf-8'
    );
    setExportStatus('Exported full planner, exams & calendar schedule as CSV.');
  };

  const parseRawBackupJson = (raw: string, sourceLabel: string) => {
    const trimmed = raw.trim();
    if (!trimmed) {
      setParsedBackup(null);
      setImportStatus({ ok: false, msg: 'Paste a StudyWeb JSON backup first.' });
      return;
    }

    const bundle = parseBackupJsonToWorkspace(trimmed);
    if (!bundle) {
      setParsedBackup(null);
      setImportStatus({
        ok: false,
        msg: 'Unrecognized or invalid JSON format. Use a StudyWeb JSON backup / Deck Pack, or use Smart Import for Word / Markdown / CSV.',
      });
      return;
    }

    const parsedWs = bundle.workspace;
    const available: Record<BackupCategory, boolean> = {
      subjects: bundle.counts.subjects > 0 || bundle.counts.topics > 0,
      notes: bundle.counts.notes > 0,
      flashcards: bundle.counts.flashcards > 0,
      quizzes:
        bundle.counts.mcqDecks > 0 ||
        Boolean(bundle.adaptivePractice && Object.keys(bundle.adaptivePractice).length > 0),
      timelines: bundle.counts.timelines > 0,
      planner: bundle.counts.planner > 0 || bundle.counts.studyLogs > 0,
    };

    setParsedBackup({
      fileName: sourceLabel,
      formatLabel: bundle.formatLabel,
      workspace: parsedWs,
      mcqDecks: bundle.mcqDecks,
      adaptivePractice: bundle.adaptivePractice,
      available,
      counts: bundle.counts,
    });
    setImportCats({ ...available });
    setImportStatus(null);
  };

  const handleImportFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImportStatus(null);
    const reader = new FileReader();
    reader.onload = () => {
      parseRawBackupJson(String(reader.result || ''), file.name);
      e.target.value = '';
    };
    reader.readAsText(file);
  };

  const handleRunImport = async (importEverything = false) => {
    if (!parsedBackup) return;
    const catsToUse = importEverything
      ? {
          subjects: true,
          notes: true,
          flashcards: true,
          quizzes: true,
          timelines: true,
          planner: true,
        }
      : importCats;
    const filtered = filterWorkspaceByCategories(parsedBackup.workspace, catsToUse);
    const restoreMcqDecks = catsToUse.quizzes ? parsedBackup.mcqDecks : [];
    const restoreAdaptive = catsToUse.quizzes ? parsedBackup.adaptivePractice : undefined;

    const hasAny =
      filtered.subjects.length > 0 ||
      filtered.topics.length > 0 ||
      filtered.flashcards.length > 0 ||
      filtered.todos.length > 0 ||
      filtered.calendarBlocks.length > 0 ||
      restoreMcqDecks.length > 0 ||
      Boolean(restoreAdaptive && Object.keys(restoreAdaptive).length > 0) ||
      (filtered.studyLog?.length || 0) > 0 ||
      (filtered.paperScores?.length || 0) > 0;
    if (!hasAny) {
      setImportStatus({ ok: false, msg: 'Select at least one section to restore.' });
      return;
    }

    setImporting(true);
    setImportStatus(null);
    try {
      await onImportWorkspaceData(filtered, importMode);

      let importedMcqCount = 0;
      if (restoreMcqDecks.length > 0) {
        const existingSignatures = new Set(
          mcqDecks.map(
            (d) =>
              `${(d.subject || 'General').trim().toLowerCase()}::${d.title.trim().toLowerCase()}`
          )
        );
        let currentMode = mcqBackendMode;
        for (const md of restoreMcqDecks) {
          const sig = `${(md.subject || 'General').trim().toLowerCase()}::${md.title
            .trim()
            .toLowerCase()}`;
          if (importMode === 'merge' && existingSignatures.has(sig)) continue;
          const res = await persistMcqDeckApi(currentMode, md.title, {
            subject: md.subject,
            cards: md.cards.map((c) => ({
              question: c.question,
              answer: c.answer,
              section: c.section || md.title,
              ...(c.options?.length ? { options: c.options } : {}),
            })),
          });
          currentMode = res.mode;
          importedMcqCount++;
        }
        const refreshed = await fetchMcqDecksApi(currentMode);
        setMcqDecks(refreshed.decks);
        setMcqBackendMode(refreshed.mode);
      }

      if (restoreAdaptive && Object.keys(restoreAdaptive).length > 0) {
        if (importMode === 'replace') {
          saveAdaptiveMemoryMap(restoreAdaptive);
        } else {
          const mergedAdaptive = mergeAdaptiveMemoryMaps(loadAdaptiveMemoryMap(), restoreAdaptive);
          saveAdaptiveMemoryMap(mergedAdaptive.records);
        }
      }

      const { counts } = parsedBackup;
      const summaryParts: string[] = [];
      if (counts.subjects > 0) summaryParts.push(`${counts.subjects} subjects`);
      if (counts.topics > 0) summaryParts.push(`${counts.topics} topics`);
      if (counts.notes > 0) summaryParts.push(`${counts.notes} notes`);
      if (counts.flashcards > 0) summaryParts.push(`${counts.flashcards} flashcards`);
      if (importedMcqCount > 0) summaryParts.push(`${importedMcqCount} MCQ quizzes`);
      if (counts.timelines > 0) summaryParts.push(`${counts.timelines} timeline nodes`);
      if (counts.planner > 0) summaryParts.push(`${counts.planner} planner items`);
      if (counts.studyLogs > 0) summaryParts.push(`${counts.studyLogs} study logs`);
      setImportStatus({
        ok: true,
        msg: importEverything
          ? `Imported ${summaryParts.join(', ') || 'backup data'} from ${parsedBackup.fileName} (${importMode} mode).`
          : `Restored selected sections from ${parsedBackup.fileName} (${importMode} mode).`,
      });
      setParsedBackup(null);
      setImportTextRaw('');
    } catch (err) {
      setImportStatus({
        ok: false,
        msg: err instanceof Error ? err.message : 'Restore failed.',
      });
    } finally {
      setImporting(false);
    }
  };

  const handleSaveByok = (e?: FormEvent) => {
    e?.preventDefault();
    const trimmedKey = byokKeyInput.trim();
    if (!trimmedKey) {
      saveByokConfig(null);
      setByokStatus({
        ok: true,
        msg: 'API key removed. AI features (Autoformat and AI Live Quiz grading) are paused until you import a key.',
      });
      return;
    }
    saveByokConfig({
      provider: byokProvider,
      apiKey: trimmedKey,
      baseUrl: byokProvider === 'openai-compatible' ? byokBaseUrlInput.trim() : undefined,
      model: byokModelInput.trim() || undefined,
    });
    setByokStatus({
      ok: true,
      msg: `Saved ${
        byokProvider === 'gemini'
          ? 'Gemini'
          : byokProvider === 'grok'
          ? 'Grok (xAI)'
          : 'OpenAI-compatible'
      } API key (${maskApiKey(trimmedKey)}) locally. AI Autoformat and BYOK Live Quiz marking are active.`,
    });
  };

  const handleTestByok = async () => {
    const trimmedKey = byokKeyInput.trim();
    if (!trimmedKey) {
      setByokStatus({ ok: false, msg: 'Paste your API key before testing.' });
      return;
    }
    const effectiveProvider: ByokProvider = trimmedKey.startsWith('xai-')
      ? 'grok'
      : trimmedKey.startsWith('AIza')
      ? 'gemini'
      : byokProvider;
    if (effectiveProvider !== byokProvider) {
      setByokProvider(effectiveProvider);
    }

    setTestingByok(true);
    setByokStatus(null);
    try {
      const payload = {
        provider: effectiveProvider,
        apiKey: trimmedKey,
        baseUrl: effectiveProvider === 'openai-compatible' ? byokBaseUrlInput.trim() : undefined,
        model: byokModelInput.trim() || undefined,
      };
      const res = await fetch('/api/ai/test-key', {
        method: 'POST',
        headers: await buildApiHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ byok: payload }),
      });
      const rawText = await res.text();
      let data: { ok?: boolean; model?: string; error?: string } = {};
      if (rawText.trim()) {
        try {
          data = JSON.parse(rawText) as { ok?: boolean; model?: string; error?: string };
        } catch {
          throw new Error(
            res.ok
              ? 'Unexpected response from AI verification server.'
              : `AI verification server error (HTTP ${res.status}).`
          );
        }
      }
      if (!res.ok || !data.ok) {
        throw new Error(data.error || `Key verification failed (HTTP ${res.status}).`);
      }
      const switchedFromCustom =
        Boolean(payload.model && data.model && payload.model !== data.model);
      const savedModel = switchedFromCustom ? data.model : payload.model;
      if (switchedFromCustom && data.model) {
        setByokModelInput(data.model);
      }
      saveByokConfig({
        ...payload,
        model: savedModel,
        verifiedModel: data.model || undefined,
      });
      setByokStatus({
        ok: true,
        msg: switchedFromCustom
          ? `Model "${payload.model}" didn't work for this API — auto-switched to "${data.model}" and saved.`
          : `Verified and saved (${data.model || DEFAULT_GEMINI_FORMAT_MODEL}). Auto-switches models automatically if one is unavailable.`,
      });
    } catch (err) {
      setByokStatus({
        ok: false,
        msg: err instanceof Error ? err.message : 'Verification failed.',
      });
    } finally {
      setTestingByok(false);
    }
  };

  const handleClearByok = () => {
    setByokKeyInput('');
    setByokModelInput('');
    setByokBaseUrlInput('');
    saveByokConfig(null);
    setByokStatus({
      ok: true,
      msg: 'Cleared your personal API key from this device.',
    });
  };

  const isAdmin =
    Boolean(firebaseUser) &&
    (account?.role === 'admin' ||
      (Boolean(firebaseUser?.emailVerified) &&
        firebaseUser?.email?.toLowerCase() === BOOTSTRAP_ADMIN_EMAIL));

  const byokCard = (
    <div id="byok-api-key-card" className="sd-card p-6">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <Sparkles className="h-4 w-4 text-[var(--e3)]" aria-hidden="true" />
                  <h2 className="font-display text-lg font-bold text-[var(--ink)]">
                    Personal AI API Key (BYOK)
                  </h2>
                </div>
                <p className="mt-0.5 text-xs text-[var(--mute)]">
                  Import your own API key (Google Gemini, Grok, or OpenAI-compatible) to unlock all AI
                  features: Note Autoformatting, AI Flashcards → Multiple Choice, and semantic answer grading.
                  The website API is not used for user AI requests.
                </p>
              </div>
              <div className="font-mono-num text-xs font-semibold text-[var(--ink)]">
                {savedByok ? (
                  <span className="text-[var(--ok)]">
                    Active ·{' '}
                    {savedByok.provider === 'gemini'
                      ? 'Gemini'
                      : savedByok.provider === 'grok'
                      ? 'Grok (xAI)'
                      : 'OpenAI-Compatible'}{' '}
                    ({maskApiKey(savedByok.apiKey)})
                  </span>
                ) : (
                  <span className="text-[var(--bad)]">API key required for AI features</span>
                )}
              </div>
            </div>

            <form onSubmit={handleSaveByok} className="mt-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="sd-seg flex-wrap" role="group" aria-label="AI API provider">
                  <button
                    type="button"
                    aria-pressed={byokProvider === 'gemini'}
                    onClick={() => setByokProvider('gemini')}
                    className="sd-seg-btn whitespace-nowrap"
                  >
                    Google Gemini (Default)
                  </button>
                  <button
                    type="button"
                    aria-pressed={byokProvider === 'grok'}
                    onClick={() => setByokProvider('grok')}
                    className="sd-seg-btn whitespace-nowrap"
                  >
                    Grok (xAI)
                  </button>
                  <button
                    type="button"
                    aria-pressed={byokProvider === 'openai-compatible'}
                    onClick={() => setByokProvider('openai-compatible')}
                    className="sd-seg-btn whitespace-nowrap"
                  >
                    OpenAI-Compatible
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => setShowByokAdvanced((v) => !v)}
                  className="cursor-pointer text-xs font-semibold text-[var(--e3)] hover:underline"
                >
                  {showByokAdvanced ? 'Hide model / endpoint options' : 'Model / endpoint options'}
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="relative min-w-[240px] flex-1">
                  <input
                    type={showByokKey ? 'text' : 'password'}
                    value={byokKeyInput}
                    onChange={(e) => {
                      const val = e.target.value;
                      setByokKeyInput(val);
                      setByokStatus(null);
                      const t = val.trim();
                      if (t.startsWith('xai-') && byokProvider !== 'grok') {
                        setByokProvider('grok');
                      } else if (t.startsWith('AIza') && byokProvider !== 'gemini') {
                        setByokProvider('gemini');
                      }
                    }}
                    placeholder={
                      byokProvider === 'gemini'
                        ? 'Paste your Google Gemini API key (AIza...)'
                        : byokProvider === 'grok'
                        ? 'Paste your xAI Grok API key (xai-...)'
                        : 'Paste your OpenAI-compatible API key (sk-...)'
                    }
                    autoComplete="off"
                    className="sd-input font-mono-num pr-9 text-xs"
                  />
                  <button
                    type="button"
                    onClick={() => setShowByokKey((v) => !v)}
                    aria-label={showByokKey ? 'Hide API key' : 'Show API key'}
                    className="absolute top-1/2 right-2.5 -translate-y-1/2 cursor-pointer text-[var(--mute)] hover:text-[var(--ink)]"
                  >
                    {showByokKey ? (
                      <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                    ) : (
                      <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                  </button>
                </div>

                <button type="submit" className="sd-btn-pri px-3.5 py-2 text-xs whitespace-nowrap">
                  <Check className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Save Key</span>
                </button>
                <button
                  type="button"
                  disabled={testingByok || !byokKeyInput.trim()}
                  onClick={() => void handleTestByok()}
                  className="sd-btn px-3.5 py-2 text-xs whitespace-nowrap"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${testingByok ? 'animate-spin' : ''}`}
                    aria-hidden="true"
                  />
                  <span>{testingByok ? 'Testing…' : 'Test & Save'}</span>
                </button>
                {savedByok && (
                  <button
                    type="button"
                    onClick={handleClearByok}
                    className="sd-btn px-3 py-2 text-xs text-[var(--bad)] whitespace-nowrap"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Remove</span>
                  </button>
                )}
              </div>

              {/* Subtle, quiet link right below the key input */}
              <div className="flex items-center justify-between pt-0.5">
                <button
                  type="button"
                  onClick={() => setShowByokGuide((v) => !v)}
                  className="cursor-pointer inline-flex items-center gap-1 text-[11px] font-medium text-[var(--mute)] transition-colors hover:text-[var(--ink)]"
                >
                  <HelpCircle className="h-3 w-3 opacity-75" aria-hidden="true" />
                  <span>{showByokGuide ? 'Hide key guide' : 'How to get a key'}</span>
                </button>
              </div>

              {showByokGuide && (
                <div className="space-y-2 rounded-xl border border-[var(--line)] bg-[var(--bg)] p-3.5 text-xs text-[var(--mute)]">
                  {byokProvider === 'gemini' && (
                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-bold text-[var(--ink)]">
                          Get a Google Gemini API Key (Free tier available)
                        </span>
                        <a
                          href="https://aistudio.google.com/apikey"
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 font-semibold text-[var(--e3)] hover:underline"
                        >
                          <span>aistudio.google.com/apikey</span>
                          <ExternalLink className="h-3 w-3" aria-hidden="true" />
                        </a>
                      </div>
                      <ol className="list-decimal space-y-0.5 pl-4 text-[11px]">
                        <li>Open Google AI Studio and sign in with your Google account.</li>
                        <li>
                          Click <strong className="text-[var(--ink)]">Create API key</strong> and
                          choose or create a project.
                        </li>
                        <li>
                          Copy the key starting with <code className="font-mono-num">AIza…</code>{' '}
                          and paste it into the box above.
                        </li>
                      </ol>
                    </div>
                  )}

                  {byokProvider === 'grok' && (
                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-bold text-[var(--ink)]">
                          Get an xAI Grok API Key
                        </span>
                        <a
                          href="https://console.x.ai"
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 font-semibold text-[var(--e3)] hover:underline"
                        >
                          <span>console.x.ai</span>
                          <ExternalLink className="h-3 w-3" aria-hidden="true" />
                        </a>
                      </div>
                      <ol className="list-decimal space-y-0.5 pl-4 text-[11px]">
                        <li>Sign in to the xAI Console and add billing/credits if required.</li>
                        <li>
                          Go to <strong className="text-[var(--ink)]">API Keys</strong> in the left
                          menu and click <strong className="text-[var(--ink)]">Create API key</strong>.
                        </li>
                        <li>
                          Copy the key starting with <code className="font-mono-num">xai-…</code>{' '}
                          and paste it above (uses <code className="font-mono-num">grok-3-mini</code>{' '}
                          by default for lowest token cost).
                        </li>
                      </ol>
                    </div>
                  )}

                  {byokProvider === 'openai-compatible' && (
                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-bold text-[var(--ink)]">
                          Get an OpenAI / Custom API Key
                        </span>
                        <a
                          href="https://platform.openai.com/api-keys"
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 font-semibold text-[var(--e3)] hover:underline"
                        >
                          <span>platform.openai.com/api-keys</span>
                          <ExternalLink className="h-3 w-3" aria-hidden="true" />
                        </a>
                      </div>
                      <ol className="list-decimal space-y-0.5 pl-4 text-[11px]">
                        <li>Sign in to OpenAI Platform (or OpenRouter / Groq / DeepSeek).</li>
                        <li>
                          Click <strong className="text-[var(--ink)]">Create new secret key</strong>{' '}
                          and copy the <code className="font-mono-num">sk-…</code> key.
                        </li>
                        <li>
                          If using another OpenAI-compatible host, open{' '}
                          <strong className="text-[var(--ink)]">Model / endpoint options</strong>{' '}
                          above to set its Base URL and model name.
                        </li>
                      </ol>
                    </div>
                  )}
                </div>
              )}

              {showByokAdvanced && (
                <div className="grid gap-3 pt-1 sm:grid-cols-2">
                  <label className="block text-[11px] font-semibold text-[var(--mute)]">
                    Model Name (optional)
                    <input
                      type="text"
                      value={byokModelInput}
                      onChange={(e) => setByokModelInput(e.target.value)}
                      placeholder={
                        byokProvider === 'gemini'
                          ? `Auto-switch (${DEFAULT_GEMINI_FORMAT_MODEL} → fallbacks)`
                          : byokProvider === 'grok'
                          ? `Auto-switch (${DEFAULT_GROK_MODEL} → fallbacks)`
                          : `Auto-switch (${DEFAULT_OPENAI_MODEL} → fallbacks)`
                      }
                      className="sd-input font-mono-num mt-1 text-xs"
                    />
                  </label>
                  {byokProvider === 'openai-compatible' && (
                    <label className="block text-[11px] font-semibold text-[var(--mute)]">
                      API Base URL (optional)
                      <input
                        type="url"
                        value={byokBaseUrlInput}
                        onChange={(e) => setByokBaseUrlInput(e.target.value)}
                        placeholder={`Default: ${DEFAULT_OPENAI_BASE_URL}`}
                        className="sd-input font-mono-num mt-1 text-xs"
                      />
                    </label>
                  )}
                </div>
              )}

              {byokStatus && (
                <p
                  className={`text-xs font-semibold ${
                    byokStatus.ok ? 'text-[var(--ok)]' : 'text-[var(--bad)]'
                  }`}
                  role="status"
                >
                  {byokStatus.msg}
                </p>
              )}
            </form>
          </div>
  );

  return (
    <div className="h-full overflow-y-auto bg-[var(--bg)]">
      <div className="mx-auto max-w-[1120px] space-y-6 px-4 py-7 sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[var(--line)] pb-5">
          <div>
            <h1 className="font-display text-2xl font-extrabold text-[var(--ink)] sm:text-3xl">
              Account &amp; Data
            </h1>
            <p className="mt-1 text-sm text-[var(--mute)]">
              {firebaseUser
                ? `${firebaseUser.email || 'Signed-in account'} · Role: ${String(account?.role ?? 'student')} · Key v${Number(account?.keyVersion) || 1}`
                : 'Guest session · Selective backups, export tools & local browser storage'}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="sd-seg" role="tablist" aria-label="Account sections">
              <button
                type="button"
                role="tab"
                aria-selected={section === 'account'}
                aria-pressed={section === 'account'}
                onClick={() => setSection('account')}
                className="sd-seg-btn"
              >
                Account &amp; Sync
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={section === 'data'}
                aria-pressed={section === 'data'}
                onClick={() => setSection('data')}
                className="sd-seg-btn"
              >
                Data &amp; Backups
              </button>
              {isAdmin && (
                <button
                  type="button"
                  role="tab"
                  aria-selected={section === 'admin'}
                  aria-pressed={section === 'admin'}
                  onClick={() => setSection('admin')}
                  className="sd-seg-btn"
                >
                  Admin
                </button>
              )}
            </div>
            {firebaseUser && (
              <button
                type="button"
                onClick={() => void onSignOut()}
                className="sd-btn px-3.5 py-2 text-xs whitespace-nowrap"
              >
                <LogOut className="h-4 w-4" aria-hidden="true" />
                <span>Sign out</span>
              </button>
            )}
          </div>
        </div>

        {section === 'data' && (
          <div className="space-y-6">
            {/* Stored Data Overview */}
            <div className="sd-card p-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="font-display text-lg font-bold text-[var(--ink)]">
                    Your Stored Study Data
                  </h2>
                  <p className="mt-0.5 text-xs text-[var(--mute)]">
                    {firebaseUser && vaultUnlocked
                      ? 'Synced live in a single compact AES-256-GCM cloud document.'
                      : 'Saved locally in your browser. Export or restore anytime.'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={onOpenUniversalImport}
                  className="sd-btn-pri px-3.5 py-2 text-xs whitespace-nowrap shrink-0"
                >
                  <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Import Word / Notes / CSV</span>
                </button>
              </div>

              <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
                <div className="rounded-xl border border-[var(--line)] bg-[var(--bg)] p-3">
                  <div className="text-xs font-semibold text-[var(--mute)]">Subjects</div>
                  <div className="font-mono-num mt-1 text-xl font-bold text-[var(--ink)]">
                    {summary.subjects}
                  </div>
                  <div className="mt-0.5 text-[11px] text-[var(--mute)]">
                    {summary.topics} topics
                  </div>
                </div>
                <div className="rounded-xl border border-[var(--line)] bg-[var(--bg)] p-3">
                  <div className="text-xs font-semibold text-[var(--mute)]">Notes</div>
                  <div className="font-mono-num mt-1 text-xl font-bold text-[var(--ink)]">
                    {summary.noteDocs}
                  </div>
                  <div className="mt-0.5 text-[11px] text-[var(--mute)]">structured docs</div>
                </div>
                <div className="rounded-xl border border-[var(--line)] bg-[var(--bg)] p-3">
                  <div className="text-xs font-semibold text-[var(--mute)]">Flashcards</div>
                  <div className="font-mono-num mt-1 text-xl font-bold text-[var(--ink)]">
                    {summary.flashcards}
                  </div>
                  <div className="mt-0.5 text-[11px] text-[var(--mute)]">
                    {summary.masteredCards} mastered
                  </div>
                </div>
                <div className="rounded-xl border border-[var(--line)] bg-[var(--bg)] p-3">
                  <div className="text-xs font-semibold text-[var(--mute)]">MCQ Quizzes</div>
                  <div className="font-mono-num mt-1 text-xl font-bold text-[var(--ink)]">
                    {summary.mcqDecks}
                  </div>
                  <div className="mt-0.5 text-[11px] text-[var(--mute)]">
                    {summary.totalMcqQuestions} questions
                  </div>
                </div>
                <div className="rounded-xl border border-[var(--line)] bg-[var(--bg)] p-3">
                  <div className="text-xs font-semibold text-[var(--mute)]">Timelines</div>
                  <div className="font-mono-num mt-1 text-xl font-bold text-[var(--ink)]">
                    {summary.timelineEventsCount}
                  </div>
                  <div className="mt-0.5 text-[11px] text-[var(--mute)]">
                    across {summary.timelineTopics} topics
                  </div>
                </div>
                <div className="rounded-xl border border-[var(--line)] bg-[var(--bg)] p-3">
                  <div className="text-xs font-semibold text-[var(--mute)]">Planner</div>
                  <div className="font-mono-num mt-1 text-xl font-bold text-[var(--ink)]">
                    {summary.todos + summary.calendarBlocks}
                  </div>
                  <div className="mt-0.5 text-[11px] text-[var(--mute)]">
                    {summary.todos} todos · {summary.calendarBlocks} blocks
                  </div>
                </div>
              </div>
            </div>

            {/* Selective Export & Restore Grid */}
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
              <div className="sd-card flex flex-col justify-between p-6">
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="font-display text-lg font-bold text-[var(--ink)]">
                      Export Data
                    </h2>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          setExportCats({
                            subjects: true,
                            notes: true,
                            flashcards: true,
                            quizzes: true,
                            timelines: true,
                            planner: true,
                          })
                        }
                        className="cursor-pointer text-xs font-semibold text-[var(--e3)] hover:underline"
                      >
                        Select all
                      </button>
                      <span className="text-xs text-[var(--mute)]">·</span>
                      <button
                        type="button"
                        onClick={() =>
                          setExportCats({
                            subjects: false,
                            notes: false,
                            flashcards: false,
                            quizzes: false,
                            timelines: false,
                            planner: false,
                          })
                        }
                        className="cursor-pointer text-xs font-semibold text-[var(--mute)] hover:underline"
                      >
                        None
                      </button>
                    </div>
                  </div>
                  <p className="mt-1 text-xs text-[var(--mute)]">
                    Download a complete StudyWeb backup (including MCQ quizzes &amp; planner groups) or readable study files.
                  </p>

                  <div className="mt-4 space-y-2">
                    {ALL_CATEGORIES.map((c) => (
                      <label
                        key={c.id}
                        className="flex cursor-pointer items-start gap-3 rounded-xl border border-[var(--line)] bg-[var(--bg)] p-3 transition-colors hover:border-[var(--e3)]"
                      >
                        <input
                          type="checkbox"
                          checked={exportCats[c.id]}
                          onChange={(e) =>
                            setExportCats((prev) => ({ ...prev, [c.id]: e.target.checked }))
                          }
                          className="mt-0.5 h-4 w-4 accent-[var(--e3)]"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="text-sm font-bold text-[var(--ink)]">{c.label}</div>
                          <div className="text-xs text-[var(--mute)]">{c.desc}</div>
                        </div>
                      </label>
                    ))}
                  </div>
                </div>

                <div className="mt-5 space-y-3 border-t border-[var(--line)] pt-4">
                  <div className="flex flex-wrap gap-2.5">
                    <button
                      type="button"
                      disabled={exportBusy}
                      onClick={() => void handleDownloadJson()}
                      className="sd-btn-pri px-4 py-2 text-xs whitespace-nowrap disabled:opacity-50"
                    >
                      <Download className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{exportBusy ? 'Preparing…' : 'Download JSON backup'}</span>
                    </button>
                    <button
                      type="button"
                      disabled={exportBusy}
                      onClick={() => void handleCopyJson()}
                      className="sd-btn px-3.5 py-2 text-xs whitespace-nowrap disabled:opacity-50"
                    >
                      <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Copy JSON</span>
                    </button>
                  </div>

                  <div className="space-y-1.5 pt-1">
                    <div className="text-xs font-semibold text-[var(--mute)]">Readable files:</div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={exportBusy}
                        onClick={() => void handleDownloadMcqTxt()}
                        className="sd-btn px-2.5 py-1.5 text-xs whitespace-nowrap disabled:opacity-50"
                      >
                        <FileText className="h-3.5 w-3.5 text-[var(--e3)]" aria-hidden="true" />
                        <span>MCQ Quizzes (.txt)</span>
                      </button>
                      <button
                        type="button"
                        disabled={exportBusy}
                        onClick={() => void handleDownloadMcqCsv()}
                        className="sd-btn px-2.5 py-1.5 text-xs whitespace-nowrap disabled:opacity-50"
                      >
                        <FileSpreadsheet className="h-3.5 w-3.5 text-[var(--e3)]" aria-hidden="true" />
                        <span>MCQ Quizzes (.csv)</span>
                      </button>
                      <button
                        type="button"
                        onClick={handleDownloadFlashcardsCsv}
                        className="sd-btn px-2.5 py-1.5 text-xs whitespace-nowrap"
                      >
                        <FileSpreadsheet className="h-3.5 w-3.5 text-[var(--ok)]" aria-hidden="true" />
                        <span>Flashcards (.csv)</span>
                      </button>
                      <button
                        type="button"
                        onClick={handleDownloadNotesMarkdown}
                        className="sd-btn px-2.5 py-1.5 text-xs whitespace-nowrap"
                      >
                        <FileText className="h-3.5 w-3.5 text-[var(--e3)]" aria-hidden="true" />
                        <span>Notes (.md)</span>
                      </button>
                      <button
                        type="button"
                        onClick={handleDownloadNotesHtml}
                        className="sd-btn px-2.5 py-1.5 text-xs whitespace-nowrap"
                      >
                        <FileText className="h-3.5 w-3.5 text-[var(--mute)]" aria-hidden="true" />
                        <span>Notes (.html)</span>
                      </button>
                      <button
                        type="button"
                        onClick={handleDownloadTodosCsv}
                        className="sd-btn px-2.5 py-1.5 text-xs whitespace-nowrap"
                      >
                        <FileSpreadsheet className="h-3.5 w-3.5 text-[var(--e2)]" aria-hidden="true" />
                        <span>To-Do (.csv)</span>
                      </button>
                      <button
                        type="button"
                        onClick={handleDownloadScheduleCsv}
                        className="sd-btn px-2.5 py-1.5 text-xs whitespace-nowrap"
                      >
                        <FileSpreadsheet className="h-3.5 w-3.5 text-[var(--e2)]" aria-hidden="true" />
                        <span>Schedule (.csv)</span>
                      </button>
                    </div>
                  </div>

                  {exportStatus && (
                    <p className="text-xs font-semibold text-[var(--ok)]" role="status">
                      {exportStatus}
                    </p>
                  )}
                </div>
              </div>

              {/* Restore JSON Backup Card */}
              <div className="sd-card flex flex-col justify-between p-6">
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="font-display text-lg font-bold text-[var(--ink)]">
                      Restore JSON Backup
                    </h2>
                    <div className="sd-seg">
                      <button
                        type="button"
                        aria-pressed={importSourceTab === 'file'}
                        onClick={() => setImportSourceTab('file')}
                        className="sd-seg-btn"
                      >
                        Upload File
                      </button>
                      <button
                        type="button"
                        aria-pressed={importSourceTab === 'text'}
                        onClick={() => setImportSourceTab('text')}
                        className="sd-seg-btn"
                      >
                        Paste JSON
                      </button>
                    </div>
                  </div>
                  <p className="mt-1 text-xs text-[var(--mute)]">
                    Supports both StudyWeb v2 backups and legacy StudyDeck / Revision / Planner JSON backups.
                  </p>

                  {importSourceTab === 'file' ? (
                    <label className="mt-4 flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-[var(--line)] bg-[var(--bg)] px-4 py-6 text-center transition-colors hover:border-[var(--e3)]">
                      <Upload className="h-5 w-5 text-[var(--e3)]" aria-hidden="true" />
                      <span className="text-sm font-bold text-[var(--ink)]">
                        {parsedBackup ? parsedBackup.fileName : 'Choose .json or Revision Planner backup file'}
                      </span>
                      <span className="text-xs text-[var(--mute)]">
                        Supports both .json files and extensionless planner exports. For Word (.docx), Markdown, or CSV, click &ldquo;Import Word / Notes / CSV&rdquo; above.
                      </span>
                      <input
                        type="file"
                        onChange={handleImportFileChange}
                        className="hidden"
                      />
                    </label>
                  ) : (
                    <div className="mt-4 space-y-2.5">
                      <textarea
                        rows={6}
                        value={importTextRaw}
                        onChange={(e) => setImportTextRaw(e.target.value)}
                        placeholder="Paste StudyWeb v1 or v2 JSON backup here..."
                        className="sd-input font-mono-num text-xs leading-relaxed"
                      />
                      <div className="flex items-center justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => parseRawBackupJson(importTextRaw, 'Pasted JSON')}
                          className="sd-btn px-3.5 py-1.5 text-xs whitespace-nowrap"
                        >
                          Preview Backup
                        </button>
                      </div>
                    </div>
                  )}

                  <div className="mt-4 rounded-xl border border-[var(--line)] bg-[var(--bg)] p-3.5">
                    <div className="text-xs font-bold text-[var(--ink)]">
                      Downloadable Import &amp; Backup Templates
                    </div>
                    <p className="mt-0.5 text-[11px] text-[var(--mute)]">
                      Start from a clean template file, fill in your subjects, flashcards, or notes offline, then upload it back anytime.
                    </p>
                    <div className="mt-2.5 flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={downloadWorkspaceBackupTemplate}
                        className="sd-btn px-3 py-1.5 text-xs whitespace-nowrap"
                      >
                        <Download className="h-3.5 w-3.5 text-[var(--e3)]" aria-hidden="true" />
                        <span>Backup Template (.json)</span>
                      </button>
                      <button
                        type="button"
                        onClick={downloadFlashcardsCsvTemplate}
                        className="sd-btn px-3 py-1.5 text-xs whitespace-nowrap"
                      >
                        <FileSpreadsheet className="h-3.5 w-3.5 text-[var(--ok)]" aria-hidden="true" />
                        <span>Flashcards Template (.csv)</span>
                      </button>
                      <button
                        type="button"
                        onClick={downloadNotesMarkdownTemplate}
                        className="sd-btn px-3 py-1.5 text-xs whitespace-nowrap"
                      >
                        <FileText className="h-3.5 w-3.5 text-[var(--e2)]" aria-hidden="true" />
                        <span>Notes Template (.md)</span>
                      </button>
                      <button
                        type="button"
                        onClick={downloadBoldMcqTemplate}
                        className="sd-btn px-3 py-1.5 text-xs whitespace-nowrap"
                      >
                        <FileText className="h-3.5 w-3.5 text-[var(--e3)]" aria-hidden="true" />
                        <span>MCQ Template (.txt)</span>
                      </button>
                    </div>
                  </div>

                  {parsedBackup && (
                    <div className="mt-4 space-y-3 rounded-xl border border-[var(--e3)] bg-[var(--bg)] p-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-bold uppercase tracking-wider text-[var(--e3)]">
                          {parsedBackup.formatLabel} · {parsedBackup.fileName}
                        </span>
                        <span className="font-mono-num text-[11px] font-semibold text-[var(--mute)]">
                          {parsedBackup.counts.subjects} subjects · {parsedBackup.counts.topics} topics ·{' '}
                          {parsedBackup.counts.planner} planner · {parsedBackup.counts.studyLogs} logs
                          {parsedBackup.counts.notes > 0 ? ` · ${parsedBackup.counts.notes} notes` : ''}
                          {parsedBackup.counts.flashcards > 0 ? ` · ${parsedBackup.counts.flashcards} cards` : ''}
                          {parsedBackup.counts.mcqDecks > 0 ? ` · ${parsedBackup.counts.mcqDecks} quizzes` : ''}
                        </span>
                      </div>

                      <div className="space-y-1.5">
                        {ALL_CATEGORIES.filter((c) => parsedBackup.available[c.id]).map((c) => {
                          const countLabel =
                            c.id === 'subjects'
                              ? `${parsedBackup.counts.subjects} subjects, ${parsedBackup.counts.topics} topics`
                              : c.id === 'notes'
                              ? `${parsedBackup.counts.notes} notes`
                              : c.id === 'flashcards'
                              ? `${parsedBackup.counts.flashcards} cards`
                              : c.id === 'quizzes'
                              ? `${parsedBackup.counts.mcqDecks} quizzes, ${parsedBackup.counts.mcqCards} Qs`
                              : c.id === 'timelines'
                              ? `${parsedBackup.counts.timelines} nodes`
                              : `${parsedBackup.counts.planner} planner items, ${parsedBackup.counts.studyLogs} study logs`;
                          return (
                            <label
                              key={c.id}
                              className="flex cursor-pointer items-center justify-between gap-2.5 rounded-lg border border-[var(--line)] bg-[var(--card)] px-3 py-2 text-xs font-semibold text-[var(--ink)]"
                            >
                              <span className="flex items-center gap-2.5">
                                <input
                                  type="checkbox"
                                  checked={importCats[c.id]}
                                  onChange={(e) =>
                                    setImportCats((prev) => ({ ...prev, [c.id]: e.target.checked }))
                                  }
                                  className="h-4 w-4 accent-[var(--e3)]"
                                />
                                <span>{c.label}</span>
                              </span>
                              <span className="font-mono-num text-[11px] text-[var(--mute)]">
                                {countLabel}
                              </span>
                            </label>
                          );
                        })}
                      </div>

                      <div className="pt-1">
                        <label className="block text-xs font-semibold text-[var(--mute)]">
                          Import mode
                          <select
                            value={importMode}
                            onChange={(e) =>
                              setImportMode(e.target.value === 'replace' ? 'replace' : 'merge')
                            }
                            className="sd-input mt-1 py-1.5 text-xs"
                          >
                            <option value="merge">
                              Merge — keep existing data &amp; add missing items
                            </option>
                            <option value="replace">
                              Replace — overwrite workspace with backup
                            </option>
                          </select>
                        </label>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <button
                          type="button"
                          disabled={importing}
                          onClick={() => void handleRunImport(true)}
                          className="sd-btn-pri px-4 py-2 text-xs whitespace-nowrap"
                        >
                          <Check className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>
                            {importing ? 'Importing…' : 'Import Full Backup'}
                          </span>
                        </button>
                        <button
                          type="button"
                          disabled={importing}
                          onClick={() => void handleRunImport(false)}
                          className="sd-btn px-3.5 py-2 text-xs whitespace-nowrap"
                        >
                          <span>Apply Selected Only</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setParsedBackup(null)}
                          className="sd-btn px-3 py-2 text-xs"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {importStatus && (
                  <p
                    className={`mt-4 text-xs font-semibold ${
                      importStatus.ok ? 'text-[var(--ok)]' : 'text-[var(--bad)]'
                    }`}
                    role="status"
                  >
                    {importStatus.msg}
                  </p>
                )}
              </div>
            </div>

            {byokCard}

            {/* Compact Workspace Tools */}
            <div className="sd-card p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="font-display text-sm font-bold text-[var(--ink)]">
                    Workspace Tools
                  </h3>
                  <p className="text-xs text-[var(--mute)]">
                    Jump directly to flashcards, focus timer, or website appearance.
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={onOpenRevisionCards}
                    className="sd-btn px-3 py-1.5 text-xs whitespace-nowrap"
                  >
                    <Library className="h-3.5 w-3.5 text-[var(--e3)]" aria-hidden="true" />
                    <span>Flashcard Library</span>
                  </button>
                  <button
                    type="button"
                    onClick={onOpenPlannerOptions}
                    className="sd-btn px-3 py-1.5 text-xs whitespace-nowrap"
                  >
                    <SlidersHorizontal className="h-3.5 w-3.5 text-[var(--e3)]" aria-hidden="true" />
                    <span>Focus Timer</span>
                  </button>
                  <button
                    type="button"
                    onClick={onOpenCustomize}
                    className="sd-btn px-3 py-1.5 text-xs whitespace-nowrap"
                  >
                    <Palette className="h-3.5 w-3.5 text-[var(--ok)]" aria-hidden="true" />
                    <span>Website Styling</span>
                  </button>
                </div>
              </div>
            </div>

            {/* Reset Workspace */}
            <div className="sd-card border-[color-mix(in_srgb,var(--bad)_40%,var(--line))] p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="font-display text-sm font-bold text-[var(--ink)]">
                    Start Fresh (Clear Workspace Data)
                  </h3>
                  <p className="text-xs text-[var(--mute)]">
                    Clears all subjects, flashcards, notes, timelines, and planner items back to an empty workspace.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  {armReset && (
                    <button
                      type="button"
                      disabled={resettingWorkspace}
                      onClick={() => setArmReset(false)}
                      className="sd-btn px-3 py-1.5 text-xs"
                    >
                      Cancel
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={resettingWorkspace}
                    onClick={async () => {
                      if (!armReset) {
                        setArmReset(true);
                        return;
                      }
                      setResettingWorkspace(true);
                      try {
                        await onResetWorkspace();
                        setArmReset(false);
                      } finally {
                        setResettingWorkspace(false);
                      }
                    }}
                    className="sd-btn px-3 py-1.5 text-xs text-[var(--bad)] whitespace-nowrap"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>
                      {resettingWorkspace
                        ? 'Clearing…'
                        : armReset
                        ? 'Confirm: Clear all data'
                        : 'Start fresh (clear workspace)'}
                    </span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {section === 'admin' && isAdmin && firebaseUser && (
          <div className="sd-card overflow-hidden">
            <ErrorBoundary
              contextLabel="Admin Control Center"
              onReset={() => setSection('account')}
              resetLabel="Back to Account"
            >
              <AdminPanel
                currentAdminUid={firebaseUser.uid}
                currentAdminEmail={firebaseUser.email}
                currentAdminAccount={account}
                onOpenShareCode={onOpenShareCode}
              />
            </ErrorBoundary>
          </div>
        )}

        {section === 'account' && (
          <div className="space-y-6">
            {!firebaseUser || !vaultUnlocked ? (
          <div className="space-y-6">
            <div className="sd-card p-6">
              <div className="flex flex-col items-start justify-between gap-4 sm:flex-row sm:items-center">
                <div>
                  <h2 className="font-display text-lg font-bold text-[var(--ink)]">
                    {!firebaseUser
                      ? 'Enable Encrypted Multi-Device Cloud Sync'
                      : accountError
                      ? 'Cloud Account Connection Issue'
                      : !account
                      ? 'Finish Encrypted Cloud Vault Setup'
                      : 'Your Vault Is Locked'}
                  </h2>
                  <p className="mt-1 max-w-2xl text-sm text-[var(--mute)]">
                    {!firebaseUser
                      ? 'Sign in with Google to protect your flashcards, structured notes, planner schedule, and private profile with client-side AES-256-GCM encryption across every device.'
                      : accountError
                      ? accountError
                      : !account
                      ? 'Create a sync passphrase to initialize your encrypted cloud vault and synchronize your study workspace across devices.'
                      : 'Enter your sync passphrase or recovery code to decrypt your workspace and synchronize changes across devices.'}
                  </p>
                  {verificationSentMsg && (
                    <p className="mt-2 text-xs font-semibold text-[var(--ok)]">
                      {verificationSentMsg}
                    </p>
                  )}
                </div>
                {accountError ? (
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {firebaseUser && !firebaseUser.emailVerified && onSendVerificationEmail && (
                      <button
                        type="button"
                        disabled={sendingVerification}
                        onClick={async () => {
                          setSendingVerification(true);
                          setVerificationSentMsg(null);
                          try {
                            await onSendVerificationEmail();
                            setVerificationSentMsg(
                              `Verification email sent to ${firebaseUser.email || 'your email'}. Verify your email, then click Retry connection.`
                            );
                          } finally {
                            setSendingVerification(false);
                          }
                        }}
                        className="sd-btn px-4 py-2.5 text-sm whitespace-nowrap"
                      >
                        <span>{sendingVerification ? 'Sending…' : 'Send verification email'}</span>
                      </button>
                    )}
                    {onRetryAccountLoad && (
                      <button
                        type="button"
                        disabled={retryingAccount}
                        onClick={async () => {
                          setRetryingAccount(true);
                          try {
                            await onRetryAccountLoad();
                          } finally {
                            setRetryingAccount(false);
                          }
                        }}
                        className="sd-btn-pri px-5 py-2.5 text-sm whitespace-nowrap"
                      >
                        <RefreshCw
                          className={`h-4 w-4 ${retryingAccount ? 'animate-spin' : ''}`}
                          aria-hidden="true"
                        />
                        <span>{retryingAccount ? 'Retrying…' : 'Retry connection'}</span>
                      </button>
                    )}
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={onOpenAuth}
                    className="sd-btn-pri shrink-0 px-5 py-2.5 text-sm whitespace-nowrap"
                  >
                    {!firebaseUser
                      ? 'Sign in with Google'
                      : !account
                      ? 'Set Up Cloud Vault'
                      : 'Unlock Vault'}
                  </button>
                )}
              </div>
            </div>

            <div className="sd-card p-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="font-display text-lg font-bold text-[var(--ink)]">
                    Export &amp; Restore Backups
                  </h2>
                  <p className="mt-0.5 text-xs text-[var(--mute)]">
                    Export all your data or specific sections without signing in.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setSection('data')}
                  className="sd-btn px-3.5 py-2 text-xs whitespace-nowrap"
                >
                  <Database className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Open Data &amp; Backups</span>
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            <section className="space-y-6 lg:col-span-7">
              <form onSubmit={handleProfileSubmit} className="sd-card p-6">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <h2 className="font-display text-lg font-bold text-[var(--ink)]">
                      Encrypted Student Profile
                    </h2>
                    <p className="mt-0.5 text-xs text-[var(--mute)]">
                      Stored in isolated private subcollection · Encrypted client-side with AES-256-GCM
                    </p>
                  </div>
                  <ShieldCheck className="h-5 w-5 text-[var(--ok)]" aria-hidden="true" />
                </div>

                <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label className="block text-xs font-semibold text-[var(--mute)]">
                      Full Name
                      <input
                        type="text"
                        value={form.fullName}
                        onChange={(e) => setForm({ ...form, fullName: e.target.value })}
                        className="sd-input mt-1"
                      />
                    </label>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[var(--mute)]">
                      Verified Email
                      <input
                        type="email"
                        value={form.email}
                        readOnly
                        className="sd-input mt-1"
                      />
                    </label>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[var(--mute)]">
                      School / Institution
                      <input
                        type="text"
                        value={form.school}
                        onChange={(e) => setForm({ ...form, school: e.target.value })}
                        placeholder="Optional"
                        className="sd-input mt-1"
                      />
                    </label>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[var(--mute)]">
                      Year Group
                      <input
                        type="text"
                        value={form.yearGroup}
                        onChange={(e) => setForm({ ...form, yearGroup: e.target.value })}
                        placeholder="e.g. Year 11 / GCSE"
                        className="sd-input mt-1"
                      />
                    </label>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[var(--mute)]">
                      Exam Boards
                      <input
                        type="text"
                        value={form.examBoard}
                        onChange={(e) => setForm({ ...form, examBoard: e.target.value })}
                        className="sd-input mt-1"
                      />
                    </label>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[var(--mute)]">
                      Target Grades
                      <input
                        type="text"
                        value={form.targetGrades}
                        onChange={(e) => setForm({ ...form, targetGrades: e.target.value })}
                        placeholder="e.g. A* / 8-9"
                        className="sd-input mt-1"
                      />
                    </label>
                  </div>
                </div>

                <div className="mt-4">
                  <label className="block text-xs font-semibold text-[var(--mute)]">
                    Encrypted Personal Study Goal
                    <textarea
                      rows={3}
                      value={form.studyNotes}
                      onChange={(e) => setForm({ ...form, studyNotes: e.target.value })}
                      placeholder="Private revision goals or reminders..."
                      className="sd-input mt-1"
                    />
                  </label>
                </div>

                {profileError && (
                  <div className="mt-4 rounded-lg border border-[var(--bad)] bg-[var(--bg)] px-3 py-2 text-xs font-medium text-[var(--bad)]">
                    {profileError}
                  </div>
                )}

                <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
                  <span className="text-xs text-[var(--mute)]">
                    {profileSaved ? (
                      <span className="inline-flex items-center gap-1 font-semibold text-[var(--ok)]">
                        <Check className="h-3.5 w-3.5" aria-hidden="true" /> Encrypted &amp; saved to cloud
                      </span>
                    ) : (
                      'Changes sync instantly across signed-in devices'
                    )}
                  </span>
                  <button
                    type="submit"
                    disabled={savingProfile}
                    className="sd-btn-pri px-4 py-2 text-sm whitespace-nowrap"
                  >
                    {savingProfile ? 'Encrypting...' : 'Save Encrypted Profile'}
                  </button>
                </div>
              </form>

              <div className="sd-card p-6">
                <h2 className="font-display text-lg font-bold text-[var(--ink)]">
                  Vault Security &amp; Key Rotation
                </h2>
                <p className="mt-1 text-xs text-[var(--mute)]">
                  PBKDF2-SHA256 (310,000 iterations) · AES-GCM-256 · Key version{' '}
                  <span className="font-mono-num">{account?.keyVersion ?? 1}</span>
                </p>

                {secError && (
                  <div className="mt-3 rounded-lg border border-[var(--bad)] bg-[var(--bg)] px-3 py-2 text-xs font-medium text-[var(--bad)]">
                    {secError}
                  </div>
                )}

                {rotatedCode && (
                  <div className="mt-3 rounded-lg border border-[var(--ok)] bg-[var(--bg)] p-3 text-xs text-[var(--ink)]">
                    <p className="font-semibold text-[var(--ok)]">
                      Passphrase rotated. Save your new recovery code:
                    </p>
                    <code className="font-mono-num mt-1 block text-sm font-bold">{rotatedCode}</code>
                  </div>
                )}

                <form onSubmit={handleRotate} className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <input
                    type="password"
                    minLength={8}
                    value={newPass}
                    onChange={(e) => setNewPass(e.target.value)}
                    placeholder="New passphrase (8+ chars)"
                    className="sd-input"
                  />
                  <input
                    type="password"
                    minLength={8}
                    value={confirmPass}
                    onChange={(e) => setConfirmPass(e.target.value)}
                    placeholder="Confirm new passphrase"
                    className="sd-input"
                  />
                  <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
                    <button
                      type="submit"
                      disabled={busySec}
                      className="sd-btn px-3.5 py-2 text-xs whitespace-nowrap"
                    >
                      <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{busySec ? 'Rotating...' : 'Rotate Passphrase'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void onLockVault()}
                      className="sd-btn px-3.5 py-2 text-xs whitespace-nowrap"
                    >
                      <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Lock Vault on This Device</span>
                    </button>
                  </div>
                </form>
              </div>
            </section>

            <section className="space-y-6 lg:col-span-5">
              <div className="sd-card p-6">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="font-display text-lg font-bold text-[var(--ink)]">
                    Cloud Synchronization
                  </h2>
                  <button
                    type="button"
                    onClick={() => void onForceSync()}
                    className="sd-btn px-3 py-1.5 text-xs whitespace-nowrap"
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 ${syncState === 'syncing' ? 'animate-spin' : ''}`}
                      aria-hidden="true"
                    />
                    <span>Sync now</span>
                  </button>
                </div>

                <div className="mt-4 grid grid-cols-2 gap-3 text-sm">
                  <div className="rounded-xl border border-[var(--line)] bg-[var(--bg)] p-3">
                    <div className="text-xs text-[var(--mute)]">Encrypted Docs</div>
                    <div className="font-mono-num mt-1 text-xl font-bold text-[var(--ink)]">
                      {chunkCount}
                    </div>
                  </div>
                  <div className="rounded-xl border border-[var(--line)] bg-[var(--bg)] p-3">
                    <div className="text-xs text-[var(--mute)]">Sync Status</div>
                    <div
                      className={`mt-1 text-sm font-semibold capitalize ${
                        syncState === 'error' ? 'text-[var(--bad)]' : 'text-[var(--e3)]'
                      }`}
                    >
                      {syncState}
                    </div>
                  </div>
                </div>

                {syncState === 'error' && syncError && (
                  <div className="mt-3 rounded-xl border border-[var(--bad)] bg-[var(--bg)] p-3 text-xs leading-relaxed text-[var(--bad)]">
                    {syncError}
                  </div>
                )}

                {conflictBackups.length > 0 && (
                  <div className="mt-4 space-y-2.5 rounded-xl border border-[color-mix(in_srgb,var(--e2)_45%,var(--line))] bg-[var(--bg)] p-3.5 text-xs">
                    <div className="font-semibold text-[var(--ink)]">
                      Sync conflict backups preserved ({conflictBackups.length})
                    </div>
                    <p className="text-[var(--mute)]">
                      Both offline/local and cloud changes were merged safely. Review or restore a pre-merge snapshot if needed:
                    </p>
                    <div className="space-y-2">
                      {conflictBackups.map((cb) => (
                        <div
                          key={cb.id}
                          className="space-y-2 rounded-lg border border-[var(--line)] bg-[var(--card)] p-2.5"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-semibold text-[var(--ink)]">
                              {formatVaultTimestamp(cb.createdAt, 'Recent conflict')}
                            </span>
                            <span className="text-[11px] text-[var(--mute)]">
                              {cb.itemsSummary.slice(0, 3).join(' · ') || cb.reason}
                            </span>
                          </div>
                          {onResolveConflictBackup && (
                            <div className="flex flex-wrap gap-1.5">
                              <button
                                type="button"
                                onClick={() => onResolveConflictBackup(cb.id, 'keep-local')}
                                className="sd-btn px-2.5 py-1 text-[11px]"
                              >
                                Restore Local Copy
                              </button>
                              <button
                                type="button"
                                onClick={() => onResolveConflictBackup(cb.id, 'keep-remote')}
                                className="sd-btn px-2.5 py-1 text-[11px]"
                              >
                                Restore Cloud Snapshot
                              </button>
                              <button
                                type="button"
                                onClick={() => onResolveConflictBackup(cb.id, 'dismiss')}
                                className="sd-btn px-2.5 py-1 text-[11px] text-[var(--mute)]"
                              >
                                Keep Merged &amp; Dismiss
                              </button>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {hasGuestData && (
                  <div className="mt-4 flex items-center justify-between gap-3 rounded-xl border border-[var(--line)] bg-[var(--bg)] p-3 text-xs">
                    <span className="text-[var(--ink)]">
                      Local guest browser data detected.
                    </span>
                    <button
                      type="button"
                      onClick={() => void onImportGuestData()}
                      className="sd-btn-pri shrink-0 px-2.5 py-1.5 text-xs whitespace-nowrap"
                    >
                      <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Merge into Cloud</span>
                    </button>
                  </div>
                )}
              </div>

              <div className="sd-card p-6">
                <h2 className="font-display text-lg font-bold text-[var(--ink)]">
                  Connected Devices
                </h2>
                <form onSubmit={handleRenameDevice} className="mt-3 flex gap-2">
                  <input
                    type="text"
                    value={devName}
                    onChange={(e) => setDevName(e.target.value)}
                    placeholder="This device name"
                    className="sd-input min-w-0 flex-1 py-1.5 text-xs"
                  />
                  <button type="submit" className="sd-btn shrink-0 px-3 py-1.5 text-xs">
                    Rename
                  </button>
                </form>

                <div className="mt-4 divide-y divide-[var(--line)]">
                  {(Array.isArray(devices) ? devices : []).map((d, idx) => {
                    if (!d || typeof d !== 'object') return null;
                    const devId = typeof d.deviceId === 'string' && d.deviceId ? d.deviceId : `dev_${idx}`;
                    const platform = typeof d.platform === 'string' && d.platform ? d.platform : 'Desktop Browser';
                    const deviceName =
                      typeof d.deviceName === 'string' && d.deviceName.trim()
                        ? d.deviceName
                        : 'Device';
                    const isCurrent = devId === currentDev.deviceId;
                    const lastSeen = formatVaultTimestamp(d.lastSeenAt, 'Active now');
                    return (
                      <div key={devId} className="flex items-center justify-between gap-3 py-3">
                        <div className="flex min-w-0 items-center gap-3">
                          {platform.includes('iOS') || platform.includes('Android') ? (
                            <Smartphone className="h-4 w-4 shrink-0 text-[var(--mute)]" aria-hidden="true" />
                          ) : (
                            <Laptop className="h-4 w-4 shrink-0 text-[var(--mute)]" aria-hidden="true" />
                          )}
                          <div className="min-w-0">
                            <div className="truncate text-sm font-semibold text-[var(--ink)]">
                              {deviceName}
                              {isCurrent && (
                                <span className="ml-2 text-xs font-semibold text-[var(--e3)]">
                                  · This device
                                </span>
                              )}
                            </div>
                            <div className="text-xs text-[var(--mute)]">
                              {platform} · {lastSeen}
                            </div>
                          </div>
                        </div>
                        {!isCurrent && typeof d.deviceId === 'string' && d.deviceId && (
                          <button
                            type="button"
                            onClick={() => void onRemoveDevice(d.deviceId)}
                            title="Remove device"
                            className="cursor-pointer rounded-lg p-1.5 text-[var(--mute)] transition-colors hover:bg-[var(--bg)] hover:text-[var(--bad)]"
                          >
                            <Trash2 className="h-4 w-4" aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    );
                  })}
                  {(!Array.isArray(devices) || devices.length === 0) && (
                    <p className="py-3 text-xs text-[var(--mute)]">
                      Registering device session...
                    </p>
                  )}
                </div>
              </div>

              <div className="sd-card p-6">
                <h2 className="font-display text-lg font-bold text-[var(--ink)]">
                  Security Audit Trail
                </h2>
                <div className="mt-3 divide-y divide-[var(--line)]">
                  {(Array.isArray(activity) ? activity : []).slice(0, 8).map((a, idx) => {
                    if (!a || typeof a !== 'object') return null;
                    const actId = typeof a.id === 'string' && a.id ? a.id : `act_${idx}`;
                    const actionText =
                      typeof a.action === 'string' && a.action.trim()
                        ? a.action
                        : 'Account activity';
                    const devNameText =
                      typeof a.deviceName === 'string' && a.deviceName.trim()
                        ? a.deviceName
                        : 'Device';
                    const when = formatVaultTimestamp(a.createdAt, 'Just now');
                    return (
                      <div key={actId} className="py-2.5 text-xs">
                        <div className="font-semibold text-[var(--ink)]">{actionText}</div>
                        <div className="mt-0.5 text-[var(--mute)]">
                          {devNameText} · {when}
                        </div>
                      </div>
                    );
                  })}
                  {(!Array.isArray(activity) || activity.length === 0) && (
                    <p className="py-2 text-xs text-[var(--mute)]">
                      No recent security events.
                    </p>
                  )}
                </div>
              </div>
            </section>
          </div>
            )}
            {byokCard}
          </div>
        )}
      </div>
    </div>
  );
}
