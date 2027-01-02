import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  Check,
  ChevronDown,
  Copy,
  FolderOpen,
  Layers,
  ListChecks,
  Loader2,
  MessageSquarePlus,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Paperclip,
  Pencil,
  RotateCcw,
  Search,
  SendHorizontal,
  Settings,
  ShieldAlert,
  Sparkles,
  Square,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import { WorkspaceData } from '../types';
import {
  appendMessageToConversation,
  AssistantArtifact,
  AssistantContextRef,
  AssistantConversation,
  AssistantCoverageNotice,
  AssistantMessage,
  AssistantMessageDecisionMeta,
  ModelExecutionStrategy,
  createConversation,
  deleteConversation,
  groupConversationsByDate,
  loadConversations,
  makeAssistantId,
  renameConversation,
  saveConversations,
  searchConversations,
  truncateConversationFromMessage,
  updateArtifactInConversation,
  updateMessageInConversation,
} from '../lib/assistantStore';
import {
  AssistantModelOption,
  AssistantProviderError,
  callAssistantAgentStep,
  fetchAvailableGeminiModelsClient,
  fetchServerAssistantUsage,
  GeminiThinkingLevel,
  ServerAssistantUsageSnapshot,
  streamAssistantChat,
  testGeminiConnection,
} from '../lib/assistantProviderClient';
import {
  EfficiencyPreset,
  formatThinkingLevelLabel,
  getSupportedThinkingLevelsForModel,
  isValidThinkingLevelString,
  type ProjectBillingTier,
  THINKING_LEVEL_ORDER,
} from '../lib/assistant/modelCapabilities';
import {
  applyProviderOutcomeToHealthState,
  clearKeyHealthState,
  computeKeyFingerprintSha256,
  computeKeyFingerprintSync,
  createEmptyKeyHealthState,
  evaluateModelEligibility,
  formatCooldownRemaining,
  type KeyHealthState,
  loadKeyHealthState,
  type ProviderOutcomeInput,
  saveKeyHealthState,
} from '../lib/assistant/modelHealthStore';
import {
  buildOrchestrationPlan,
  buildPhasedExecutionPlan,
  type OrchestrationSourceRef,
} from '../lib/assistant/modelOrchestrator';
import { runPhasedOrchestration } from '../lib/assistant/phaseRunner';
import { NATIVE_NOTES_SYSTEM_INSTRUCTION } from '../lib/notesAiIntelligence';
import {
  AgentMcqCardInput,
  AgentMcqDeckDetail,
  AgentMcqHydrationResult,
  AgentModelStep,
  AgentPendingAction,
  AgentTurnError,
  createUserApprovalToken,
  StudyWebAgentGateway,
} from '../lib/agent';
import { isAbortError } from '../lib/agent/mcqVerification';
import {
  deleteMcqDeckApi,
  fetchMcqDecksApi,
  getStoredMcqBackendMode,
  loadMcqDeckCardsApi,
  persistMcqDeckApi,
  updateMcqDeckFullApi,
  updateMcqDeckMetaApi,
} from '../lib/mcqDeckApi';
import {
  AssistantArtifactMode,
  sanitizeAssistantReplyArtifacts,
} from '../lib/assistantArtifactSchema';
import {
  AssistantUsageLimits,
  AssistantUsageState,
  loadAssistantUsage,
  recordAssistantAttempt,
  recordAssistantError,
  recordAssistantUsage,
  recordPhasedUsageSummary,
  saveAssistantUsage,
  updateAssistantLimits,
} from '../lib/assistantUsageStore';
import {
  artifactFromStructuredPayload,
} from '../lib/studywebAssistantTools';
import {
  buildContextBundleForPrompt,
  buildOptimizedChatHistory,
  estimateTokens,
  getOrUpdateSharedContextIndex,
  IndexAttachmentSpec,
} from '../lib/studywebContextIndex';
import { buildResourceHierarchy } from '../lib/resourceHierarchy';
import { normalizeProjectTier, saveByokConfig, useByokConfig } from '../lib/byokStore';
import { CloudQuizDeck, loadCloudDecks, readCachedCloudDecks } from '../lib/liveQuizCloud';
import { AssistantMarkdown } from './assistant/AssistantMarkdown';
import { AssistantArtifactPreview } from './assistant/AssistantArtifactPreview';
import { AssistantContextPanel } from './assistant/AssistantContextPanel';
import { AssistantSettingsView } from './assistant/AssistantSettingsView';
import {
  AgentActionCard,
  AgentActivityTrace,
  AssistantPhaseTrace,
} from './assistant/AgentActionCard';
import {
  findCoveringSubjectRef,
  HierarchicalContextPicker,
} from './assistant/HierarchicalContextPicker';
import { AssistantLaunchContext } from '../app/navigation';

interface AssistantViewProps {
  workspace: WorkspaceData;
  uid?: string | null;
  sidebarOpen?: boolean;
  initialContext?: AssistantLaunchContext | null;
  onConsumeInitialContext?: () => void;
  onUpdateWorkspace?: (updater: (prev: WorkspaceData) => WorkspaceData) => void;
}

interface AssistantPreferences {
  defaultModel: string;
  defaultArtifactMode: AssistantArtifactMode;
  preferredThinking: GeminiThinkingLevel | 'auto';
  efficiencyPreset: EfficiencyPreset;
  executionStrategy: ModelExecutionStrategy;
}

const PREFS_STORAGE_PREFIX = 'studyweb_assistant_prefs_v1:';
const MAX_HISTORY_TURNS = 12;
const MAX_HISTORY_TOKENS = 2_400;
const MAX_ATTACHED_ITEMS = 30;

const OUTPUT_MODE_OPTIONS: ReadonlyArray<{
  value: AssistantArtifactMode;
  label: string;
  hint: string;
}> = [
  { value: 'auto', label: 'Auto', hint: 'Responds naturally or creates study resources in one request' },
  { value: 'none', label: 'Chat', hint: 'Normal conversational explanation in Markdown' },
  { value: 'note', label: 'Notes', hint: 'Structured revision note preview' },
  { value: 'flashcards', label: 'Flashcards', hint: 'Structured flashcard set preview' },
  { value: 'mcq', label: 'MCQs', hint: 'Multiple-choice question set preview' },
];

const STARTER_PROMPTS = [
  {
    label: 'Explain a concept',
    text: 'Explain electromagnetic induction clearly with an exam-style example.',
    icon: Sparkles,
  },
  {
    label: 'Create revision notes',
    text: 'Create structured revision notes from my attached topic.',
    icon: BookOpen,
  },
  {
    label: 'Generate flashcards',
    text: 'Make 12 concise flashcards covering the key facts in my notes.',
    icon: Layers,
  },
  {
    label: 'Quiz with MCQs',
    text: 'Generate 6 challenging MCQs on this topic with explanations.',
    icon: ListChecks,
  },
];

function loadPreferences(uid?: string | null): AssistantPreferences {
  try {
    const raw = globalThis.localStorage?.getItem(`${PREFS_STORAGE_PREFIX}${uid || 'guest'}`);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<AssistantPreferences>;
      const mode: AssistantArtifactMode =
        parsed.defaultArtifactMode === 'auto' ||
        parsed.defaultArtifactMode === 'none' ||
        parsed.defaultArtifactMode === 'note' ||
        parsed.defaultArtifactMode === 'flashcards' ||
        parsed.defaultArtifactMode === 'mcq'
          ? parsed.defaultArtifactMode
          : 'auto';
      const model =
        typeof parsed.defaultModel === 'string' ? parsed.defaultModel.trim() : '';
      const preferredThinking: GeminiThinkingLevel | 'auto' =
        parsed.preferredThinking === 'auto'
          ? 'auto'
          : isValidThinkingLevelString(parsed.preferredThinking)
            ? parsed.preferredThinking
            : 'auto';
      const efficiencyPreset: EfficiencyPreset =
        parsed.efficiencyPreset === 'balanced' || parsed.efficiencyPreset === 'quality_first'
          ? parsed.efficiencyPreset
          : 'usage_optimised';
      const executionStrategy: ModelExecutionStrategy =
        parsed.executionStrategy === 'single_model' ||
        parsed.executionStrategy === 'quality_first' ||
        parsed.executionStrategy === 'adaptive'
          ? parsed.executionStrategy
          : 'adaptive';
      return {
        defaultModel: model,
        defaultArtifactMode: mode,
        preferredThinking,
        efficiencyPreset,
        executionStrategy,
      };
    }
  } catch {
    // ignore storage failures
  }
  return {
    defaultModel: '',
    defaultArtifactMode: 'auto',
    preferredThinking: 'auto',
    efficiencyPreset: 'usage_optimised',
    executionStrategy: 'adaptive',
  };
}

function savePreferences(prefs: AssistantPreferences, uid?: string | null): void {
  try {
    globalThis.localStorage?.setItem(
      `${PREFS_STORAGE_PREFIX}${uid || 'guest'}`,
      JSON.stringify(prefs)
    );
  } catch {
    // ignore storage failures
  }
}

function speedBadge(speed: AssistantModelOption['speed']): string {
  if (speed === 'ultra-fast') return 'Ultra-fast';
  if (speed === 'fast') return 'Fast';
  if (speed === 'balanced') return 'Balanced';
  return 'Deliberate';
}

function reasoningBadge(reasoning: AssistantModelOption['reasoning']): string {
  if (reasoning === 'deep') return 'Deep';
  if (reasoning === 'high') return 'High';
  if (reasoning === 'balanced') return 'Balanced';
  return 'Standard';
}

function toAttachmentSpecs(refs: AssistantContextRef[]): IndexAttachmentSpec[] {
  return refs.map((r) => ({
    scope: r.kind,
    id: r.id,
    subjectId: r.subjectId,
    subjectName: r.subjectName,
    title: r.title,
    ...(r.resourceKeys && r.resourceKeys.length > 0 ? { resourceKeys: r.resourceKeys } : {}),
    ...(r.resourceTypes && r.resourceTypes.length > 0 ? { resourceTypes: r.resourceTypes } : {}),
  }));
}

function contextIcon(kind: AssistantContextRef['kind']) {
  if (kind === 'subject' || kind === 'section') return FolderOpen;
  if (kind === 'flashcard_deck') return Layers;
  if (kind === 'mcq_deck') return ListChecks;
  return BookOpen;
}

export function AssistantView({
  workspace,
  uid,
  sidebarOpen = true,
  initialContext,
  onConsumeInitialContext,
  onUpdateWorkspace,
}: AssistantViewProps) {
  const [conversations, setConversations] = useState<AssistantConversation[]>(() =>
    loadConversations(uid)
  );
  const [activeId, setActiveId] = useState<string | null>(null);
  const [activeArea, setActiveArea] = useState<'chat' | 'settings'>('chat');
  const [searchQuery, setSearchQuery] = useState('');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  // Local collapsible sidebar state (desktop toggle + mobile slide-over drawer)
  const [localSidebarOpen, setLocalSidebarOpen] = useState(sidebarOpen);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);

  // Optional collapsible context & manual draft drawer
  const [contextPanelOpen, setContextPanelOpen] = useState(false);
  // Lightweight inline attachment popover from composer
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);

  // Preferences
  const [prefs, setPrefs] = useState<AssistantPreferences>(() => loadPreferences(uid));

  // Google Gemini BYOK state (website API key is NEVER used for AI Assistant)
  const byokConfig = useByokConfig();
  const hasGeminiKey = Boolean(
    byokConfig && byokConfig.provider === 'gemini' && byokConfig.apiKey.trim()
  );
  const hasOtherProviderKey = Boolean(
    byokConfig && byokConfig.provider !== 'gemini' && byokConfig.apiKey.trim()
  );
  const projectTier: ProjectBillingTier = normalizeProjectTier(byokConfig?.projectTier);

  // Per-(uid, non-reversible key fingerprint) quota & health state (never stores raw API key)
  const [keyFingerprint, setKeyFingerprint] = useState<string>(() =>
    hasGeminiKey && byokConfig?.apiKey ? computeKeyFingerprintSync(byokConfig.apiKey) : 'no_key'
  );
  const [healthState, setHealthState] = useState<KeyHealthState>(() =>
    loadKeyHealthState(
      uid,
      hasGeminiKey && byokConfig?.apiKey ? computeKeyFingerprintSync(byokConfig.apiKey) : 'no_key'
    )
  );
  const healthStateRef = useRef<KeyHealthState>(healthState);
  healthStateRef.current = healthState;

  // Genuine Gemini models returned by Google's catalogue (empty until fetched — no fakes!)
  const [models, setModels] = useState<AssistantModelOption[]>([]);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsError, setModelsError] = useState<string | undefined>(undefined);
  const [modelsCheckedAt, setModelsCheckedAt] = useState<string | null>(null);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [selectedModel, setSelectedModel] = useState<string>(() => prefs.defaultModel);
  const [modelUnavailableNotice, setModelUnavailableNotice] = useState<string | null>(null);

  // Connection verification feedback (shown inside AI Settings)
  const [connectionTesting, setConnectionTesting] = useState(false);
  const [connectionFeedback, setConnectionFeedback] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);

  // Usage state
  const [serverUsage, setServerUsage] = useState<ServerAssistantUsageSnapshot | null>(null);
  const [serverUsageError, setServerUsageError] = useState<string | undefined>(undefined);
  const [usageRefreshing, setUsageRefreshing] = useState(false);
  const [usage, setUsage] = useState<AssistantUsageState>(() => loadAssistantUsage(uid));

  // Existing MCQ decks from StudyWeb's liveQuizCloud storage
  const [mcqDecks, setMcqDecks] = useState<CloudQuizDeck[]>(() => readCachedCloudDecks());

  // Composer & editing state
  const [composer, setComposer] = useState('');
  const [artifactMode, setArtifactMode] = useState<AssistantArtifactMode>(
    () => prefs.defaultArtifactMode
  );
  const [attachedRefs, setAttachedRefs] = useState<AssistantContextRef[]>([]);
  const [editingMsgId, setEditingMsgId] = useState<string | null>(null);
  const [editingMsgDraft, setEditingMsgDraft] = useState('');
  const [isStreaming, setIsStreaming] = useState(false);
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const [busyActionId, setBusyActionId] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const modelMenuRef = useRef<HTMLDivElement | null>(null);
  const attachMenuRef = useRef<HTMLDivElement | null>(null);
  const workspaceRef = useRef<WorkspaceData>(workspace);
  const mcqDecksRef = useRef<CloudQuizDeck[]>(mcqDecks);
  workspaceRef.current = workspace;
  mcqDecksRef.current = mcqDecks;
  const gatewayRef = useRef<StudyWebAgentGateway | null>(null);
  const gatewayUidRef = useRef<string | null | undefined>(undefined);

  useEffect(() => {
    setLocalSidebarOpen(sidebarOpen);
  }, [sidebarOpen]);

  // Close menus on outside click or Escape
  useEffect(() => {
    if (!modelMenuOpen && !attachMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (modelMenuOpen && modelMenuRef.current && !modelMenuRef.current.contains(e.target as Node)) {
        setModelMenuOpen(false);
      }
      if (attachMenuOpen && attachMenuRef.current && !attachMenuRef.current.contains(e.target as Node)) {
        setAttachMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setModelMenuOpen(false);
        setAttachMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [modelMenuOpen, attachMenuOpen]);

  // Reload account-scoped data when uid changes
  useEffect(() => {
    const loadedChats = loadConversations(uid);
    const loadedPrefs = loadPreferences(uid);
    setConversations(loadedChats);
    setActiveId(loadedChats[0]?.id ?? null);
    setUsage(loadAssistantUsage(uid));
    setPrefs(loadedPrefs);
    setSelectedModel(loadedPrefs.defaultModel);
    setArtifactMode(loadedPrefs.defaultArtifactMode);
    setAttachedRefs([]);
    setEditingMsgId(null);
  }, [uid]);

  // Sync non-reversible key fingerprint & persisted cooldown state whenever account or API key changes
  useEffect(() => {
    let cancelled = false;
    const rawKey = hasGeminiKey && byokConfig?.apiKey ? byokConfig.apiKey.trim() : '';
    if (!rawKey) {
      setKeyFingerprint('no_key');
      setHealthState(createEmptyKeyHealthState('no_key'));
      return;
    }
    const syncFp = computeKeyFingerprintSync(rawKey);
    setKeyFingerprint(syncFp);
    setHealthState(loadKeyHealthState(uid, syncFp));
    void computeKeyFingerprintSha256(rawKey).then((shaFp) => {
      if (cancelled || !shaFp || shaFp === syncFp) return;
      const loadedSha = loadKeyHealthState(uid, shaFp);
      setKeyFingerprint(shaFp);
      setHealthState(loadedSha);
    });
    return () => {
      cancelled = true;
    };
  }, [byokConfig?.apiKey, hasGeminiKey, uid]);

  const recordHealthOutcome = useCallback(
    (outcome: ProviderOutcomeInput): KeyHealthState => {
      const next = applyProviderOutcomeToHealthState(healthStateRef.current, outcome);
      const saved =
        keyFingerprint && keyFingerprint !== 'no_key'
          ? saveKeyHealthState(uid, next)
          : next;
      healthStateRef.current = saved;
      setHealthState(saved);
      return saved;
    },
    [keyFingerprint, uid]
  );

  const handleClearHealthState = useCallback(() => {
    if (!keyFingerprint || keyFingerprint === 'no_key') return;
    clearKeyHealthState(uid, keyFingerprint);
    const empty = createEmptyKeyHealthState(keyFingerprint);
    healthStateRef.current = empty;
    setHealthState(empty);
    setModelUnavailableNotice(null);
  }, [keyFingerprint, uid]);

  const handleChangeProjectTier = useCallback(
    (nextTier: ProjectBillingTier) => {
      if (!byokConfig) return;
      saveByokConfig({
        ...byokConfig,
        projectTier: nextTier,
      });
      setModelUnavailableNotice(null);
    },
    [byokConfig]
  );

  useEffect(() => {
    saveConversations(conversations, uid);
  }, [conversations, uid]);

  useEffect(() => {
    saveAssistantUsage(usage, uid);
  }, [usage, uid]);

  useEffect(() => {
    savePreferences(prefs, uid);
  }, [prefs, uid]);

  useEffect(() => {
    if (!activeId && conversations.length > 0) {
      setActiveId(conversations[0].id);
    } else if (activeId && !conversations.some((c) => c.id === activeId)) {
      setActiveId(conversations[0]?.id ?? null);
    }
  }, [activeId, conversations]);

  useEffect(() => {
    if (!initialContext) return;
    setActiveArea('chat');
    setAttachedRefs((prev) => {
      if (prev.some((r) => r.kind === initialContext.kind && r.id === initialContext.id)) {
        return prev;
      }
      const ref: AssistantContextRef = {
        kind: initialContext.kind,
        id: initialContext.id,
        subjectId: initialContext.subjectId,
        subjectName: initialContext.subjectName,
        title: initialContext.title,
        excerpt: initialContext.excerpt,
      };
      return [ref, ...prev].slice(0, MAX_ATTACHED_ITEMS);
    });
    if (initialContext.prompt) {
      setComposer((prev) => (prev.trim() ? prev : initialContext.prompt || ''));
    }
    onConsumeInitialContext?.();
  }, [initialContext, onConsumeInitialContext]);

  const refreshServerUsage = useCallback(async () => {
    setUsageRefreshing(true);
    try {
      const res = await fetchServerAssistantUsage();
      setServerUsage(res.snapshot);
      setServerUsageError(res.error);
    } finally {
      setUsageRefreshing(false);
    }
  }, []);

  const refreshModels = useCallback(async () => {
    if (!hasGeminiKey || !byokConfig?.apiKey) {
      setModels([]);
      setModelsError(undefined);
      setModelsCheckedAt(null);
      setModelUnavailableNotice(null);
      return;
    }
    setModelsLoading(true);
    setModelsError(undefined);
    try {
      const data = await fetchAvailableGeminiModelsClient({
        apiKey: byokConfig.apiKey,
        preferredModel: selectedModel || prefs.defaultModel || undefined,
      });
      const liveModels = data.models.filter((m) => m.available);
      setModels(liveModels);
      setModelsCheckedAt(data.checkedAt);

      const currentId = selectedModel || prefs.defaultModel;
      const isAuto = !currentId || currentId === 'auto';
      const matchedModel = !isAuto ? liveModels.find((m) => m.id === currentId) : undefined;
      const elig = matchedModel
        ? evaluateModelEligibility({
            model: matchedModel,
            projectTier,
            healthState: healthStateRef.current,
          })
        : null;
      if (isAuto || (matchedModel && elig?.eligible)) {
        setModelUnavailableNotice(null);
      } else if (!isAuto) {
        setModelUnavailableNotice(
          elig && !elig.eligible
            ? `Saved model "${matchedModel?.label || currentId}" is currently excluded (${elig.reason || 'not eligible on this tier/quota'}). Switched to Auto.`
            : `Saved model "${currentId}" is not available on your key. Switched to Auto.`
        );
        setSelectedModel('');
        setPrefs((p) => ({ ...p, defaultModel: '' }));
      }
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Unable to check Gemini model availability.';
      setModelsError(message);
    } finally {
      setModelsLoading(false);
    }
  }, [byokConfig?.apiKey, hasGeminiKey, prefs.defaultModel, projectTier, selectedModel]);

  const handleTestConnection = useCallback(
    async (apiKey: string, preferredModel?: string) => {
      setConnectionTesting(true);
      setConnectionFeedback(null);
      setModelsError(undefined);
      try {
        const res = await testGeminiConnection({ apiKey, preferredModel });
        const liveModels = res.models.filter((m) => m.available);
        setModels(liveModels);
        setModelsCheckedAt(res.checkedAt);
        const verifiedModel = res.verifiedModel || res.defaultModel || '';
        saveByokConfig({
          provider: 'gemini',
          apiKey: apiKey.trim(),
          projectTier: byokConfig?.projectTier ?? projectTier,
          ...(verifiedModel ? { model: verifiedModel, verifiedModel } : {}),
        });
        if (selectedModel && selectedModel !== 'auto' && !liveModels.some((m) => m.id === selectedModel)) {
          setSelectedModel('');
          setPrefs((p) => ({ ...p, defaultModel: '' }));
        }
        setModelUnavailableNotice(null);
        setConnectionFeedback({
          ok: true,
          message:
            res.message ||
            (verifiedModel
              ? `Connected and verified with ${verifiedModel}. ${liveModels.length} model(s) available.`
              : `Connected. ${liveModels.length} model(s) reported by Google.`),
        });
      } catch (err) {
        const message =
          err instanceof Error
            ? err.message
            : 'Could not verify this Gemini API key. Check your key and try again.';
        setConnectionFeedback({ ok: false, message });
      } finally {
        setConnectionTesting(false);
      }
    },
    [byokConfig?.projectTier, projectTier, selectedModel]
  );

  const refreshMcqDecks = useCallback(() => {
    loadCloudDecks()
      .then((decks) => setMcqDecks(decks))
      .catch(() => {
        setMcqDecks(readCachedCloudDecks());
      });
  }, []);

  useEffect(() => {
    void refreshServerUsage();
    refreshMcqDecks();
  }, [refreshServerUsage, refreshMcqDecks, uid]);

  // Automatically fetch live catalogue once when a user connects/changes their Gemini key
  const lastProbedKeyRef = useRef<string>('');
  useEffect(() => {
    const key = hasGeminiKey && byokConfig?.apiKey ? byokConfig.apiKey.trim() : '';
    if (!key) {
      lastProbedKeyRef.current = '';
      setModels([]);
      setModelsCheckedAt(null);
      setModelsError(undefined);
      setModelUnavailableNotice(null);
      return;
    }
    if (key !== lastProbedKeyRef.current) {
      lastProbedKeyRef.current = key;
      void refreshModels();
    }
  }, [byokConfig?.apiKey, hasGeminiKey, refreshModels]);

  // Abort active stream on unmount
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  // Auto-expanding composer
  useEffect(() => {
    const el = composerRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [composer]);

  const activeConversation = useMemo(
    () => conversations.find((c) => c.id === activeId) ?? null,
    [conversations, activeId]
  );

  const groupedConversations = useMemo(
    () => groupConversationsByDate(searchConversations(conversations, searchQuery)),
    [conversations, searchQuery]
  );

  // Decoupled, incremental, zero-API-call local context index reused across chats & navigation
  const contextIndex = useMemo(
    () => getOrUpdateSharedContextIndex(uid || 'guest', workspace, mcqDecks),
    [uid, workspace, mcqDecks]
  );

  // Single shared derived hierarchy reused by both composer popover and right context drawer
  const resourceHierarchy = useMemo(
    () => buildResourceHierarchy(workspace, mcqDecks),
    [workspace, mcqDecks]
  );

  // Lightweight live preview of matched context & estimated input tokens (zero API calls)
  const draftContextPreview = useMemo(() => {
    if (!composer.trim() && attachedRefs.length === 0) return null;
    return buildContextBundleForPrompt({
      index: contextIndex,
      query: composer,
      attachments: toAttachmentSpecs(attachedRefs),
      outputMode: artifactMode,
    });
  }, [contextIndex, composer, attachedRefs, artifactMode]);

  const knownSubjectNames = useMemo(
    () => (workspace.subjects || []).map((s) => s.name).filter(Boolean),
    [workspace.subjects]
  );

  const suggestedRefs = useMemo<AssistantContextRef[]>(() => {
    if (!draftContextPreview || attachedRefs.length > 0) return [];
    return draftContextPreview.attributions.slice(0, 4).map((a) => ({
      kind: a.kind,
      id: a.id,
      subjectId: a.subjectId,
      subjectName: a.subjectName,
      title: a.title,
      heading: a.heading,
      excerpt: '',
      origin: a.origin || 'auto',
      ...(typeof a.itemCount === 'number' ? { itemCount: a.itemCount } : {}),
    }));
  }, [draftContextPreview, attachedRefs.length]);

  const liveAvailableModels = useMemo(() => models.filter((m) => m.available), [models]);
  const isAutoModelSelected = !selectedModel || selectedModel === 'auto';

  const currentModelMeta = useMemo(
    () =>
      isAutoModelSelected
        ? null
        : liveAvailableModels.find((m) => m.id === selectedModel) ?? null,
    [isAutoModelSelected, liveAvailableModels, selectedModel]
  );

  // Preview orchestration plan for header/menu display (zero API calls)
  const previewOrchestration = useMemo(
    () =>
      buildOrchestrationPlan({
        prompt: composer || 'Study chat',
        artifactMode,
        hasAttachments: attachedRefs.length > 0,
        estimatedContextTokens: draftContextPreview?.estimatedTokens || 0,
        historyTurnCount: activeConversation?.messages.length || 0,
        availableModels: liveAvailableModels,
        preferredModel: selectedModel || 'auto',
        preferredThinking: prefs.preferredThinking,
        efficiencyPreset: prefs.efficiencyPreset,
        projectTier,
        healthState,
        knownSubjectNames,
      }),
    [
      activeConversation?.messages.length,
      artifactMode,
      attachedRefs.length,
      composer,
      draftContextPreview?.estimatedTokens,
      healthState,
      knownSubjectNames,
      liveAvailableModels,
      prefs.efficiencyPreset,
      prefs.preferredThinking,
      projectTier,
      selectedModel,
    ]
  );

  const estimatedDraftInputTokens = useMemo(() => {
    const promptEst = estimateTokens(composer);
    const ctxEst = draftContextPreview?.estimatedTokens || 0;
    const recentEst = (activeConversation?.messages || [])
      .filter((m) => !m.error)
      .slice(-MAX_HISTORY_TURNS)
      .reduce((acc, m) => acc + estimateTokens(m.content), 0);
    return {
      total: promptEst + ctxEst + Math.min(recentEst, MAX_HISTORY_TOKENS),
      context: ctxEst,
    };
  }, [composer, draftContextPreview, activeConversation?.messages]);

  useEffect(() => {
    if (activeArea === 'chat') {
      messagesEndRef.current?.scrollIntoView({ behavior: isStreaming ? 'auto' : 'smooth' });
    }
  }, [activeArea, activeConversation?.messages.length, isStreaming]);

  // Synchronously advance workspaceRef.current BEFORE queuing React state so
  // immediate post-write verification checks always read the committed workspace state.
  const handleUpdateWorkspace = useCallback(
    (updater: (prev: WorkspaceData) => WorkspaceData) => {
      const prev = workspaceRef.current;
      const next = updater(prev);
      if (next === prev) return;
      workspaceRef.current = next;
      if (onUpdateWorkspace) {
        onUpdateWorkspace(() => next);
      }
    },
    [onUpdateWorkspace]
  );

  // Maintain one central Agent Gateway instance per signed-in user with live state refs.
  const ensureGateway = useCallback((): StudyWebAgentGateway => {
    const renameMcqDeck = async (
      deckId: string,
      newTitle: string
    ): Promise<{ ok: boolean; error?: string }> => {
      try {
        await updateMcqDeckMetaApi(getStoredMcqBackendMode(), deckId, { title: newTitle });
        const nextDecks = mcqDecksRef.current.map((d) =>
          d.id === deckId ? { ...d, title: newTitle, updatedAt: new Date().toISOString() } : d
        );
        mcqDecksRef.current = nextDecks;
        setMcqDecks(nextDecks);
        refreshMcqDecks();
        return { ok: true };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : 'Unable to rename MCQ deck.',
        };
      }
    };
    const moveMcqDeckSubject = async (
      deckId: string,
      newSubjectName: string
    ): Promise<{ ok: boolean; error?: string }> => {
      try {
        await updateMcqDeckMetaApi(getStoredMcqBackendMode(), deckId, {
          subject: newSubjectName,
        });
        const nextDecks = mcqDecksRef.current.map((d) =>
          d.id === deckId
            ? { ...d, subject: newSubjectName, updatedAt: new Date().toISOString() }
            : d
        );
        mcqDecksRef.current = nextDecks;
        setMcqDecks(nextDecks);
        refreshMcqDecks();
        return { ok: true };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : 'Unable to move MCQ deck subject.',
        };
      }
    };
    const ensureMcqDecksHydrated = async (
      deckIds?: string[],
      opts?: { signal?: AbortSignal }
    ): Promise<AgentMcqHydrationResult> => {
      if (opts?.signal?.aborted) {
        return {
          hydratedCount: 0,
          unloadedDeckIds: [],
          partialDeckIds: [],
          completeDeckIds: [],
          fetchFailed: true,
          note: 'MCQ hydration stopped before starting.',
        };
      }
      const mode = getStoredMcqBackendMode();
      let currentDecks = mcqDecksRef.current;
      let fetchFailed = false;
      if (currentDecks.length === 0) {
        try {
          const fetched = await fetchMcqDecksApi(mode);
          if (opts?.signal?.aborted) {
            return {
              hydratedCount: 0,
              unloadedDeckIds: [],
              partialDeckIds: [],
              completeDeckIds: [],
              fetchFailed: true,
              note: 'MCQ hydration stopped.',
            };
          }
          if (Array.isArray(fetched.decks) && fetched.decks.length > 0) {
            currentDecks = fetched.decks as CloudQuizDeck[];
            mcqDecksRef.current = currentDecks;
            setMcqDecks(currentDecks);
          }
        } catch (err) {
          fetchFailed = true;
          if (isAbortError(err)) {
            return {
              hydratedCount: 0,
              unloadedDeckIds: [],
              partialDeckIds: [],
              completeDeckIds: [],
              fetchFailed: true,
              note: 'MCQ hydration stopped.',
            };
          }
        }
      }

      const targetIdSet = deckIds && deckIds.length > 0 ? new Set(deckIds) : null;
      const scopedDecks = currentDecks.filter((deck) => !targetIdSet || targetIdSet.has(deck.id));
      const candidates = scopedDecks.filter((deck) => {
        const loadedCount = Array.isArray(deck.cards) ? deck.cards.length : 0;
        return deck.cardCount > 0 && loadedCount < deck.cardCount;
      });

      const nextDecks = [...currentDecks];
      let hydratedCount = 0;

      for (const candidate of candidates) {
        if (opts?.signal?.aborted) {
          fetchFailed = true;
          break;
        }
        try {
          const cards = await loadMcqDeckCardsApi(mode, candidate.id, {
            expectedCardCount: candidate.cardCount,
          });
          if (opts?.signal?.aborted) {
            fetchFailed = true;
            break;
          }
          if (Array.isArray(cards) && cards.length > 0) {
            const idx = nextDecks.findIndex((d) => d.id === candidate.id);
            const prevCount =
              idx >= 0 && Array.isArray(nextDecks[idx].cards) ? nextDecks[idx].cards.length : 0;
            if (idx >= 0 && cards.length >= prevCount) {
              nextDecks[idx] = { ...nextDecks[idx], cards };
              if (cards.length > prevCount) hydratedCount += 1;
            }
          }
        } catch {
          fetchFailed = true;
        }
      }

      if (hydratedCount > 0 && !opts?.signal?.aborted) {
        mcqDecksRef.current = nextDecks;
        setMcqDecks(nextDecks);
      }

      const completeDeckIds: string[] = [];
      const partialDeckIds: string[] = [];
      const unloadedDeckIds: string[] = [];
      for (const d of nextDecks) {
        if (targetIdSet && !targetIdSet.has(d.id)) continue;
        const loadedCount = Array.isArray(d.cards) ? d.cards.length : 0;
        if (d.cardCount === 0 || loadedCount >= d.cardCount) {
          completeDeckIds.push(d.id);
        } else if (loadedCount > 0) {
          partialDeckIds.push(d.id);
        } else {
          unloadedDeckIds.push(d.id);
        }
      }

      const notes: string[] = [];
      if (opts?.signal?.aborted) {
        notes.push('MCQ hydration stopped before all decks were read.');
      } else if (fetchFailed) {
        notes.push('MCQ deck listing or question storage could not be reached cleanly.');
      }
      if (partialDeckIds.length > 0) {
        notes.push(`${partialDeckIds.length} MCQ deck(s) only have partial question content loaded.`);
      }
      if (unloadedDeckIds.length > 0) {
        notes.push(`${unloadedDeckIds.length} MCQ deck(s) could not load individual question content from storage.`);
      }

      return {
        hydratedCount,
        unloadedDeckIds,
        partialDeckIds,
        completeDeckIds,
        fetchFailed,
        ...(notes.length > 0 ? { note: notes.join(' ') } : {}),
      };
    };

    const mergeCloudDeckSummaries = (
      summaries: Array<{
        id: string;
        title: string;
        subject?: string;
        cardCount: number;
        sections?: CloudQuizDeck['sections'];
        updatedAt?: string;
        createdAt?: string;
      }>
    ): CloudQuizDeck[] => {
      const existingById = new Map(mcqDecksRef.current.map((d) => [d.id, d]));
      return summaries.map((s) => {
        const existing = existingById.get(s.id);
        return {
          ...existing,
          id: s.id,
          title: s.title,
          subject: s.subject || existing?.subject || 'General',
          cardCount: s.cardCount,
          sections: s.sections ?? existing?.sections ?? [],
          createdAt:
            s.createdAt || existing?.createdAt || s.updatedAt || existing?.updatedAt || new Date().toISOString(),
          updatedAt: s.updatedAt || existing?.updatedAt || new Date().toISOString(),
          cards: existing?.cards ?? [],
        };
      });
    };

    const mapCardsToAgentDetail = (
      summary: {
        id: string;
        title: string;
        subject?: string;
        cardCount: number;
        sections?: CloudQuizDeck['sections'];
      },
      cards: CloudQuizDeck['cards']
    ): AgentMcqDeckDetail => ({
      id: summary.id,
      title: summary.title,
      subject: summary.subject || 'General',
      cardCount: Math.max(summary.cardCount || 0, cards.length),
      sections: summary.sections || [],
      cards: cards.map((c) => ({
        ...(c.id ? { id: c.id } : {}),
        question: c.question,
        answer: c.answer,
        section: c.section || 'General',
        ...(Array.isArray(c.options) ? { options: c.options } : {}),
        ...(typeof c.correctIndex === 'number' ? { correctIndex: c.correctIndex } : {}),
        ...(c.cardId ? { cardId: c.cardId } : {}),
        ...(c.learningItemId ? { learningItemId: c.learningItemId } : {}),
        ...(c.explanation ? { explanation: c.explanation } : {}),
        ...(c.difficulty ? { difficulty: c.difficulty } : {}),
      })),
    });

    const loadMcqDeckDetail = async (
      deckId: string,
      opts?: { signal?: AbortSignal }
    ): Promise<AgentMcqDeckDetail | null> => {
      if (opts?.signal?.aborted) return null;
      const mode = getStoredMcqBackendMode();
      let summary = mcqDecksRef.current.find((d) => d.id === deckId);
      if (!summary) {
        try {
          const fresh = await fetchMcqDecksApi(mode, { force: true });
          if (opts?.signal?.aborted) return null;
          const nextDecks = mergeCloudDeckSummaries(fresh.decks);
          mcqDecksRef.current = nextDecks;
          setMcqDecks(nextDecks);
          summary = nextDecks.find((d) => d.id === deckId);
        } catch {
          return null;
        }
      }
      if (!summary || opts?.signal?.aborted) return null;
      try {
        const cards = await loadMcqDeckCardsApi(mode, deckId, {
          expectedCardCount: summary.cardCount,
        });
        if (opts?.signal?.aborted) return null;
        if (cards.length > 0) {
          const nextDecks = mcqDecksRef.current.map((d) =>
            d.id === deckId ? { ...d, cards } : d
          );
          mcqDecksRef.current = nextDecks;
          setMcqDecks(nextDecks);
        }
        return mapCardsToAgentDetail(summary, cards);
      } catch {
        return null;
      }
    };

    const createMcqDeck = async (
      params: {
        title: string;
        subject: string;
        cards: AgentMcqCardInput[];
      },
      opts?: { signal?: AbortSignal }
    ) => {
      if (opts?.signal?.aborted) {
        return {
          ok: false,
          aborted: true,
          verified: false,
          error: 'Stopped before creating MCQ deck.',
        };
      }
      const mode = getStoredMcqBackendMode();
      try {
        const res = await persistMcqDeckApi(mode, params.title, {
          subject: params.subject,
          cards: params.cards.map((c) => ({
            question: c.question,
            answer: c.answer ?? '',
            section: c.section || 'General',
            ...(c.options ? { options: c.options } : {}),
            ...(typeof c.correctIndex === 'number' ? { correctIndex: c.correctIndex } : {}),
            ...(c.cardId ? { cardId: c.cardId } : {}),
            ...(c.learningItemId ? { learningItemId: c.learningItemId } : {}),
            ...(c.explanation ? { explanation: c.explanation } : {}),
            ...(c.difficulty ? { difficulty: c.difficulty } : {}),
          })),
        });
        let readBackDeck: AgentMcqDeckDetail | null = null;
        let verified = false;
        let verificationStatus: 'verified' | 'saved_unverified' = 'saved_unverified';
        let verificationMessage =
          'Deck was saved, but full content read-back was unavailable to verify.';
        if (!opts?.signal?.aborted) {
          try {
            const readBack = await fetchMcqDecksApi(mode, { force: true });
            const nextDecks = mergeCloudDeckSummaries(readBack.decks);
            const found = nextDecks.find((d) => d.id === res.deck.id);
            if (found && !opts?.signal?.aborted) {
              const cards = await loadMcqDeckCardsApi(mode, res.deck.id, {
                expectedCardCount: Math.max(found.cardCount, params.cards.length),
              });
              const hydratedDecks = nextDecks.map((d) =>
                d.id === res.deck.id ? { ...d, cards } : d
              );
              mcqDecksRef.current = hydratedDecks;
              setMcqDecks(hydratedDecks);
              readBackDeck = mapCardsToAgentDetail(found, cards);
              verified = true;
              verificationStatus = 'verified';
              verificationMessage = 'Read back deck metadata and question contents.';
            } else {
              mcqDecksRef.current = nextDecks;
              setMcqDecks(nextDecks);
            }
          } catch {
            readBackDeck = null;
            verified = false;
            verificationStatus = 'saved_unverified';
          }
        }
        refreshMcqDecks();
        return {
          ok: true,
          deck: res.deck,
          readBackDeck,
          verified,
          verificationStatus,
          verificationMessage,
        };
      } catch (err) {
        if (isAbortError(err) || opts?.signal?.aborted) {
          return {
            ok: false,
            aborted: true,
            verified: false,
            error: 'Stopped while creating MCQ deck.',
          };
        }
        return {
          ok: false,
          verified: false,
          verificationStatus: 'failed' as const,
          error: err instanceof Error ? err.message : 'Unable to create MCQ deck.',
        };
      }
    };

    const updateMcqDeck = async (
      params: {
        deckId: string;
        title?: string;
        subject?: string;
        cards?: AgentMcqCardInput[];
        deletedQuestionIds?: string[];
      },
      opts?: { signal?: AbortSignal }
    ) => {
      if (opts?.signal?.aborted) {
        return {
          ok: false,
          aborted: true,
          verified: false,
          error: 'Stopped before updating MCQ deck.',
        };
      }
      const mode = getStoredMcqBackendMode();
      try {
        const res = await updateMcqDeckFullApi(mode, params.deckId, {
          ...(typeof params.title === 'string' ? { title: params.title } : {}),
          ...(typeof params.subject === 'string' ? { subject: params.subject } : {}),
          ...(Array.isArray(params.cards)
            ? {
                cards: params.cards.map((c) => ({
                  ...(c.id ? { id: c.id } : {}),
                  question: c.question,
                  answer: c.answer ?? '',
                  section: c.section || 'General',
                  ...(c.options ? { options: c.options } : {}),
                  ...(typeof c.correctIndex === 'number' ? { correctIndex: c.correctIndex } : {}),
                  ...(c.cardId ? { cardId: c.cardId } : {}),
                  ...(c.learningItemId ? { learningItemId: c.learningItemId } : {}),
                  ...(c.explanation ? { explanation: c.explanation } : {}),
                  ...(c.difficulty ? { difficulty: c.difficulty } : {}),
                })),
              }
            : {}),
        });
        let readBackDeck: AgentMcqDeckDetail | null = null;
        let verified = false;
        let verificationStatus: 'verified' | 'saved_unverified' = 'saved_unverified';
        let verificationMessage = res.pendingSync
          ? 'Changes saved locally and pending cloud sync; cloud read-back is not yet verified.'
          : 'Changes saved, but full content read-back was unavailable to verify.';
        if (!res.pendingSync && !opts?.signal?.aborted) {
          try {
            const readBack = await fetchMcqDecksApi(mode, { force: true });
            const nextDecks = mergeCloudDeckSummaries(readBack.decks);
            const found = nextDecks.find((d) => d.id === params.deckId);
            if (found && !opts?.signal?.aborted) {
              const cards = await loadMcqDeckCardsApi(mode, params.deckId, {
                expectedCardCount: params.cards ? params.cards.length : found.cardCount,
              });
              const hydratedDecks = nextDecks.map((d) =>
                d.id === params.deckId ? { ...d, cards } : d
              );
              mcqDecksRef.current = hydratedDecks;
              setMcqDecks(hydratedDecks);
              readBackDeck = mapCardsToAgentDetail(found, cards);
              verified = !params.cards || found.cardCount === params.cards.length;
              verificationStatus = verified ? 'verified' : 'saved_unverified';
              verificationMessage = verified
                ? 'Read back updated deck metadata and question contents.'
                : 'Read-back deck count did not match expected state.';
            } else {
              mcqDecksRef.current = nextDecks;
              setMcqDecks(nextDecks);
            }
          } catch {
            readBackDeck = null;
            verified = false;
            verificationStatus = 'saved_unverified';
          }
        }
        refreshMcqDecks();
        return {
          ok: true,
          deck: res.deck,
          readBackDeck,
          pendingSync: res.pendingSync,
          verified,
          verificationStatus,
          verificationMessage,
        };
      } catch (err) {
        if (isAbortError(err) || opts?.signal?.aborted) {
          return {
            ok: false,
            aborted: true,
            verified: false,
            error: 'Stopped while updating MCQ deck.',
          };
        }
        return {
          ok: false,
          verified: false,
          verificationStatus: 'failed' as const,
          error: err instanceof Error ? err.message : 'Unable to update MCQ deck.',
        };
      }
    };

    const deleteMcqDeck = async (deckId: string, opts?: { signal?: AbortSignal }) => {
      if (opts?.signal?.aborted) {
        return {
          ok: false,
          aborted: true,
          verified: false,
          error: 'Stopped before deleting MCQ deck.',
        };
      }
      const mode = getStoredMcqBackendMode();
      try {
        await deleteMcqDeckApi(mode, deckId);
        let verified = false;
        let verificationStatus: 'verified' | 'saved_unverified' = 'saved_unverified';
        let verificationMessage =
          'Deletion requested, but read-back verification was unavailable.';
        if (!opts?.signal?.aborted) {
          try {
            const readBack = await fetchMcqDecksApi(mode, { force: true });
            const nextDecks = mergeCloudDeckSummaries(readBack.decks);
            mcqDecksRef.current = nextDecks;
            setMcqDecks(nextDecks);
            verified = !nextDecks.some((d) => d.id === deckId);
            verificationStatus = verified ? 'verified' : 'saved_unverified';
            verificationMessage = verified
              ? 'Confirmed MCQ deck is no longer present.'
              : 'Deck still appeared in deck listing after deletion.';
          } catch {
            verified = false;
            verificationStatus = 'saved_unverified';
          }
        }
        refreshMcqDecks();
        return { ok: true, verified, verificationStatus, verificationMessage };
      } catch (err) {
        if (isAbortError(err) || opts?.signal?.aborted) {
          return {
            ok: false,
            aborted: true,
            verified: false,
            error: 'Stopped while deleting MCQ deck.',
          };
        }
        return {
          ok: false,
          verified: false,
          verificationStatus: 'failed' as const,
          error: err instanceof Error ? err.message : 'Unable to delete MCQ deck.',
        };
      }
    };

    const access = {
      getWorkspace: () => workspaceRef.current,
      getMcqDecks: () => mcqDecksRef.current,
      updateWorkspace: handleUpdateWorkspace,
      renameMcqDeck,
      moveMcqDeckSubject,
      ensureMcqDecksHydrated,
      loadMcqDeckDetail,
      createMcqDeck,
      updateMcqDeck,
      deleteMcqDeck,
      uid,
    };
    if (!gatewayRef.current || gatewayUidRef.current !== uid) {
      gatewayUidRef.current = uid;
      gatewayRef.current = new StudyWebAgentGateway({ workspaceAccess: access });
    } else {
      gatewayRef.current.updateWorkspaceAccess(access);
    }
    return gatewayRef.current;
  }, [handleUpdateWorkspace, refreshMcqDecks, uid]);

  // Hydrate persisted pending actions safely after load/reload and reflect expired previews in UI state.
  useEffect(() => {
    const gateway = ensureGateway();
    const persisted: AgentPendingAction[] = [];
    for (const conv of conversations) {
      for (const msg of conv.messages) {
        if (msg.pendingActions) {
          for (const act of msg.pendingActions) {
            if (act.status === 'pending') persisted.push(act);
          }
        }
      }
    }
    if (persisted.length > 0) {
      gateway.permissions.hydratePendingActions(persisted);
      const expiredMap = new Map<string, AgentPendingAction>();
      for (const act of gateway.permissions.listPendingActions()) {
        if (act.status === 'expired') {
          expiredMap.set(act.actionId, act);
        }
      }
      if (expiredMap.size > 0) {
        setConversations((prev) =>
          prev.map((conv) => {
            let convChanged = false;
            const nextMsgs = conv.messages.map((msg) => {
              if (!msg.pendingActions || msg.pendingActions.length === 0) return msg;
              let msgChanged = false;
              const nextActions = msg.pendingActions.map((act) => {
                if (act.status === 'pending' && expiredMap.has(act.actionId)) {
                  msgChanged = true;
                  return expiredMap.get(act.actionId)!;
                }
                return act;
              });
              if (!msgChanged) return msg;
              convChanged = true;
              return { ...msg, pendingActions: nextActions };
            });
            return convChanged ? { ...conv, messages: nextMsgs } : conv;
          })
        );
      }
    }
  }, [conversations, ensureGateway]);

  const handleApproveAgentAction = useCallback(
    async (messageId: string, action: AgentPendingAction) => {
      if (!activeId || busyActionId) return;
      const gateway = ensureGateway();
      setBusyActionId(action.actionId);
      setConversations((prev) =>
        updateMessageInConversation(prev, activeId, messageId, (m) => ({
          ...m,
          pendingActions: (m.pendingActions || []).map((a) =>
            a.actionId === action.actionId ? { ...a, status: 'executing' } : a
          ),
        }))
      );
      try {
        const token = createUserApprovalToken(action);
        const outcome = await gateway.approveAndExecute(action.actionId, token);
        const updated = outcome.action;
        setConversations((prev) =>
          updateMessageInConversation(prev, activeId, messageId, (m) => ({
            ...m,
            pendingActions: (m.pendingActions || []).map((a) => {
              if (a.actionId !== action.actionId) return a;
              if (updated) return updated;
              return {
                ...a,
                status: outcome.ok ? 'executed' : 'failed',
                error: outcome.error,
                updatedAt: Date.now(),
              };
            }),
          }))
        );
      } finally {
        setBusyActionId(null);
      }
    },
    [activeId, busyActionId, ensureGateway]
  );

  const handleRejectAgentAction = useCallback(
    (messageId: string, actionId: string) => {
      if (!activeId) return;
      const gateway = ensureGateway();
      const rejected = gateway.rejectPendingAction(actionId);
      setConversations((prev) =>
        updateMessageInConversation(prev, activeId, messageId, (m) => ({
          ...m,
          pendingActions: (m.pendingActions || []).map((a) => {
            if (a.actionId !== actionId) return a;
            return rejected || { ...a, status: 'rejected', updatedAt: Date.now() };
          }),
        }))
      );
    },
    [activeId, ensureGateway]
  );

  const handleToggleRef = useCallback((ref: AssistantContextRef) => {
    setAttachedRefs((prev) => {
      const exists = prev.some((r) => r.kind === ref.kind && r.id === ref.id);
      if (exists) return prev.filter((r) => !(r.kind === ref.kind && r.id === ref.id));
      if (prev.length >= MAX_ATTACHED_ITEMS) return prev;
      return [...prev, { ...ref, origin: ref.origin || 'user' }];
    });
  }, []);

  const handleNewChat = () => {
    if (isStreaming) abortRef.current?.abort();
    const chat = createConversation('gemini', currentModelMeta?.id || selectedModel || '');
    setConversations((prev) => [chat, ...prev]);
    setActiveId(chat.id);
    setActiveArea('chat');
    setAttachedRefs([]);
    setEditingMsgId(null);
    setMobileSidebarOpen(false);
    composerRef.current?.focus();
  };

  const handleCommitRename = () => {
    if (renamingId && renameDraft.trim()) {
      setConversations((prev) => renameConversation(prev, renamingId, renameDraft));
    }
    setRenamingId(null);
    setRenameDraft('');
  };

  const handleDeleteChat = (id: string) => {
    if (isStreaming && id === activeId) abortRef.current?.abort();
    setConversations((prev) => deleteConversation(prev, id));
  };

  const handleCopy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedMsgId(id);
      globalThis.setTimeout(() => setCopiedMsgId(null), 1600);
    } catch {
      // Ignore clipboard failure
    }
  };

  const handleInsertArtifact = useCallback(
    (artifact: AssistantArtifact, label: string) => {
      let targetId = activeId;
      if (!targetId || !conversations.some((c) => c.id === targetId)) {
        const fresh = createConversation('gemini', currentModelMeta?.id || selectedModel || '');
        fresh.title = artifact.title;
        targetId = fresh.id;
        setConversations((prev) => [
          appendMessageToConversation([fresh], fresh.id, {
            id: makeAssistantId('artmsg'),
            role: 'assistant',
            content: label,
            createdAt: Date.now(),
            artifacts: [artifact],
          })[0],
          ...prev,
        ]);
        setActiveId(targetId);
        setActiveArea('chat');
        return;
      }

      const msg: AssistantMessage = {
        id: makeAssistantId('artmsg'),
        role: 'assistant',
        content: label,
        createdAt: Date.now(),
        artifacts: [artifact],
      };
      setConversations((prev) => appendMessageToConversation(prev, targetId!, msg, false));
      setActiveArea('chat');
    },
    [activeId, conversations, currentModelMeta?.id, selectedModel]
  );

  const buildAgentSystemInstruction = () =>
    [
      'You are StudyWeb AI, an intelligent study agent embedded in the user’s StudyWeb workspace.',
      'Follow an inspect → propose → approve → execute → verify workflow using only the tools registered for this turn.',
      'You can inspect and operate across: Notes & Folders (keeping note, flashcard, and MCQ folder stores strictly separate), Subjects & Specifications (list_subjects, inspect_specification, compare_spec_coverage, update_topic_progress, add_spec_topic, update_spec_topic), Flashcards (list_flashcards, analyze_flashcards, create_flashcards, update_flashcard, move_flashcards, merge_duplicate_flashcards, delete_flashcards), MCQ Decks & Questions (list_mcq_decks, inspect_mcq_deck, search_mcq_questions, create_mcq_deck, append_mcq_questions, update_mcq_question, reorder_mcq_questions, merge_mcq_decks, delete_mcq_questions, delete_mcq_deck), Planner Tasks & Calendar (list_tasks, create_task, update_task, delete_task, list_calendar_blocks, create_calendar_block, update_calendar_block, delete_calendar_block, propose_revision_schedule), Home Dashboard & View Preferences (get_interface_preferences, update_home_layout, update_calendar_planner_preferences — inspect first, use declarative preferences only, respect existing customisations, and never remove the last widget), and Cross-Workspace Weak-Area Analysis (analyze_weak_areas).',
      'When a user asks to generate study content (notes, flashcards, MCQs, or a quiz) AND save/create/update it inside their workspace, inspect the relevant context first, generate the structured content cleanly, and propose the corresponding write tool so the user can review and confirm saving it.',
      'When search_resources returns exhaustive: false or truncated: true, or get_resource/inspect_mcq_deck reports unloaded or partial content, report those limitations honestly rather than claiming full coverage.',
      'NEVER claim a creation, edit, move, merge, or deletion has been saved until the user explicitly approves the action card in the UI.',
      'Scoped high-impact deletions are limited strictly to flashcards, MCQ questions, MCQ decks, tasks, and calendar blocks and always require explicit confirmation. You have NO note deletion, bulk-wipe, purge, credential, encryption, security, or DOM-manipulation tools—refuse politely if asked.',
      'Format normal replies with clean Markdown, tables, code blocks, and KaTeX math. Never expose internal tool names or raw JSON arguments in your explanation.',
      NATIVE_NOTES_SYSTEM_INSTRUCTION,
    ].join(' ');

  const sendPrompt = async (
    promptText: string,
    opts?: {
      contextOverride?: AssistantContextRef[];
      baseConversations?: AssistantConversation[];
      targetChatId?: string;
    }
  ) => {
    const cleanPrompt = promptText.trim();
    if (!cleanPrompt || isStreaming || !hasGeminiKey || !byokConfig) return;

    let base = opts?.baseConversations ?? conversations;
    let chatId = opts?.targetChatId ?? activeId;
    const existingMsgs = (chatId ? base.find((c) => c.id === chatId)?.messages : undefined) ?? [];

    const explicitRefs = opts?.contextOverride ?? attachedRefs;

    // Build task-adaptive, deduplicated, coverage-aware context bundle from local index (0 API calls!)
    const bundle = buildContextBundleForPrompt({
      index: contextIndex,
      query: cleanPrompt,
      attachments: toAttachmentSpecs(explicitRefs),
      outputMode: artifactMode,
    });

    const retrievedContentCount = bundle.chunks.length;
    const buildActivePlan = (preferred: string, health: KeyHealthState) =>
      buildPhasedExecutionPlan({
        prompt: cleanPrompt,
        artifactMode,
        hasAttachments: explicitRefs.length > 0 || retrievedContentCount > 0,
        estimatedContextTokens: bundle.estimatedTokens,
        historyTurnCount: existingMsgs.length,
        availableModels: liveAvailableModels,
        preferredModel: preferred,
        preferredThinking: prefs.preferredThinking,
        efficiencyPreset: prefs.efficiencyPreset,
        executionStrategy: prefs.executionStrategy,
        projectTier,
        healthState: health,
        knownSubjectNames,
      });

    let phasedPlan = buildActivePlan(selectedModel || 'auto', healthStateRef.current);
    let plan = phasedPlan.basePlan;

    if (plan.modelSelectionSource === 'none_compatible' || !plan.selectedModelId) {
      setModelUnavailableNotice(
        plan.unavailableReason ||
          'No eligible Gemini model supports this request under your current billing tier and quota status. Check AI Settings or reset cooldowns.'
      );
      return;
    }

    if (plan.modelSelectionSource === 'manual_fallback' && plan.fallbackNotice) {
      setModelUnavailableNotice(plan.fallbackNotice);
    } else if (modelUnavailableNotice) {
      setModelUnavailableNotice(null);
    }

    if (!chatId || !base.some((c) => c.id === chatId)) {
      const fresh = createConversation('gemini', plan.selectedModelId);
      base = [fresh, ...base];
      chatId = fresh.id;
      setActiveId(fresh.id);
    }

    // Save compact attribution refs distinguishing explicit user attachments,
    // auto-retrieved resources, and destination-only subject hints.
    const displayRefs: AssistantContextRef[] =
      explicitRefs.length > 0
        ? explicitRefs.map((r) => ({
            kind: r.kind,
            id: r.id,
            subjectId: r.subjectId,
            subjectName: r.subjectName,
            title: r.title,
            excerpt: '',
            origin: r.origin || 'user',
            ...(typeof r.itemCount === 'number' ? { itemCount: r.itemCount } : {}),
            ...(r.resourceKeys && r.resourceKeys.length > 0 ? { resourceKeys: r.resourceKeys } : {}),
            ...(r.resourceTypes && r.resourceTypes.length > 0 ? { resourceTypes: r.resourceTypes } : {}),
            ...(r.folderSource ? { folderSource: r.folderSource } : {}),
          }))
        : bundle.attributions.slice(0, 4).map((a) => ({
            kind: a.kind,
            id: a.id,
            subjectId: a.subjectId,
            subjectName: a.subjectName,
            title: a.title,
            heading: a.heading,
            excerpt: '',
            origin: a.origin || 'auto',
            ...(typeof a.itemCount === 'number' ? { itemCount: a.itemCount } : {}),
          }));

    const coverageNotice: AssistantCoverageNotice | undefined =
      bundle.coverage.needsStagedReview ||
      bundle.coverage.scope === 'subject' ||
      bundle.coverage.omittedResourceKeys.length > 0
        ? {
            scope: bundle.coverage.scope,
            ...(bundle.coverage.subjectName ? { subjectName: bundle.coverage.subjectName } : {}),
            coveredCount: bundle.coverage.coveredTopicIds.length,
            totalCount: bundle.coverage.totalAvailableTopics,
            omittedTopicNames: bundle.coverage.omittedTopicNames,
            ...(bundle.coverage.omittedResourceKeys.length > 0
              ? { omittedResourceKeys: bundle.coverage.omittedResourceKeys }
              : {}),
            byType: {
              note: {
                covered: bundle.coverage.byType.note.covered,
                total: bundle.coverage.byType.note.total,
              },
              flashcard_deck: {
                covered: bundle.coverage.byType.flashcard_deck.covered,
                total: bundle.coverage.byType.flashcard_deck.total,
              },
              mcq_deck: {
                covered: bundle.coverage.byType.mcq_deck.covered,
                total: bundle.coverage.byType.mcq_deck.total,
              },
            },
            summary: bundle.coverage.summary,
            needsStagedReview: bundle.coverage.needsStagedReview,
          }
        : undefined;

    const toDecisionMeta = (
      activePhased: typeof phasedPlan,
      p: typeof plan
    ): AssistantMessageDecisionMeta => ({
      modelId: p.selectedModelId,
      modelLabel: p.selectedModelLabel,
      modelSource: p.modelSelectionSource === 'none_compatible' ? 'auto' : p.modelSelectionSource,
      thinkingLevel: p.thinkingLevel,
      thinkingSource: p.thinkingSource,
      executionMode: p.executionMode,
      executionStrategy: activePhased.strategy,
      reason: p.decisionReason,
      efficiencyPreset: p.efficiencyPreset,
      phaseCount: activePhased.phases.length,
      modelSwitchCount: activePhased.plannedModelSwitches,
    });

    let initialDecisionMeta = toDecisionMeta(phasedPlan, plan);

    const userMsg: AssistantMessage = {
      id: makeAssistantId('usr'),
      role: 'user',
      content: cleanPrompt,
      createdAt: Date.now(),
      outputMode: artifactMode,
      ...(displayRefs.length > 0 ? { contextRefs: displayRefs } : {}),
    };

    const assistantMsgId = makeAssistantId('asst');
    const placeholder: AssistantMessage = {
      id: assistantMsgId,
      role: 'assistant',
      content: '',
      createdAt: Date.now(),
      provider: 'gemini',
      model: plan.selectedModelId,
      outputMode: artifactMode,
      decisionMeta: initialDecisionMeta,
      ...(coverageNotice ? { coverageNotice } : {}),
    };

    const nextList = appendMessageToConversation(
      appendMessageToConversation(base, chatId, userMsg, true),
      chatId,
      placeholder,
      false
    ).map((c) => (c.id === chatId ? { ...c, provider: 'gemini', model: plan.selectedModelId } : c));

    setConversations(nextList);
    setComposer('');
    setAttachMenuOpen(false);
    if (!opts?.contextOverride) setAttachedRefs([]);
    setIsStreaming(true);

    // Separate conversational history from current-turn retrieved context — NEVER re-send old excerpts!
    const packedHistory = buildOptimizedChatHistory({
      history: existingMsgs,
      currentUserPrompt: cleanPrompt,
      currentContextBlock: bundle.promptBlock,
      maxTurns: MAX_HISTORY_TURNS,
      maxHistoryTokens: MAX_HISTORY_TOKENS,
    });

    const controller = new AbortController();
    abortRef.current = controller;
    setUsage((prev) => recordAssistantAttempt(prev, { provider: 'gemini', logicalTask: true }));

    const fallbackSubjId =
      explicitRefs[0]?.subjectId ||
      bundle.destinationSubject?.subjectId ||
      bundle.attributions[0]?.subjectId ||
      workspaceRef.current.subjects?.[0]?.id;
    const fallbackSubjName =
      explicitRefs[0]?.subjectName ||
      bundle.destinationSubject?.subjectName ||
      bundle.attributions[0]?.subjectName ||
      workspaceRef.current.subjects?.[0]?.name;

    try {
      for (let attemptIdx = 0; attemptIdx < 2; attemptIdx += 1) {
        const modelId = plan.selectedModelId;
        const modelMeta = liveAvailableModels.find((m) => m.id === modelId) ?? null;
        const requestStartedAt = Date.now();
        let trackedEndpointAttempts = 0;
        let trackedRetryAttempts = 0;
        let trackedFailedCalls = 0;
        let receivedAnyPartialOutput = false;

        try {
          if (plan.executionMode === 'agent') {
            const gateway = ensureGateway();
            const priorTurns = packedHistory.messages.slice(0, -1);
            const historyTranscript =
              priorTurns.length > 0
                ? priorTurns
                    .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content}`)
                    .join('\n\n')
                : undefined;
            const destinationHint = bundle.destinationSubject
              ? `[Target workspace destination: Subject "${bundle.destinationSubject.subjectName}" (id: "${bundle.destinationSubject.subjectId}")]\n\n`
              : '';
            const userPromptForAgent = bundle.promptBlock
              ? `${bundle.promptBlock}\n\n${destinationHint}User request:\n${cleanPrompt}`
              : `${destinationHint}${cleanPrompt}`;

            const agentResult = await gateway.runAgentTurn({
              model: modelId,
              modelMeta,
              userPrompt: userPromptForAgent,
              historyTranscript,
              conversationId: chatId,
              includeWrites: plan.includeWrites,
              toolNames: plan.selectedToolNames,
              thinkingLevel: plan.thinkingLevel,
              thinkingSource: plan.thinkingSource,
              limits: plan.limits,
              signal: controller.signal,
              getAttemptStats: () => ({
                endpointAttempts: trackedEndpointAttempts,
                retryAttempts: trackedRetryAttempts,
                failedCalls: trackedFailedCalls,
              }),
              systemInstruction: buildAgentSystemInstruction(),
              callModelStep: async (stepReq) => {
                try {
                  const res = await callAssistantAgentStep({
                    model: stepReq.model,
                    input: stepReq.input as Array<Record<string, unknown>>,
                    systemInstruction: stepReq.systemInstruction,
                    thinkingLevel: stepReq.thinkingLevel,
                    // Bounded retry ONLY on read-only steps — never risk duplicate write proposals on flaky network.
                    allowTransientRetry: !plan.includeWrites,
                    onAttempt: () => {
                      trackedEndpointAttempts += 1;
                    },
                    onRetry: () => {
                      trackedRetryAttempts += 1;
                      trackedFailedCalls += 1;
                    },
                    tools: stepReq.tools.map((t) => ({
                      type: 'function',
                      name: t.name,
                      description: t.description,
                      parameters: t.parameters as unknown as Record<string, unknown>,
                    })),
                    userApi: {
                      provider: 'gemini',
                      apiKey: byokConfig.apiKey,
                      model: modelId,
                      ...(byokConfig.verifiedModel ? { verifiedModel: byokConfig.verifiedModel } : {}),
                    },
                    signal: stepReq.signal,
                  });
                  recordHealthOutcome({ modelId: stepReq.model, ok: true });
                  return {
                    id: res.id,
                    status: res.status,
                    outputText: res.outputText,
                    steps: res.steps as AgentModelStep[],
                    functionCalls: res.functionCalls,
                    usage: res.usage,
                  };
                } catch (stepErr) {
                  trackedFailedCalls += 1;
                  if (stepErr instanceof Error && stepErr.name === 'AbortError') {
                    throw new AssistantProviderError('aborted', 'Response stopped.');
                  }
                  throw stepErr;
                }
              },
              onActivity: (items) => {
                setConversations((prev) =>
                  updateMessageInConversation(prev, chatId!, assistantMsgId, (m) => ({
                    ...m,
                    agentActivities: items,
                  }))
                );
              },
              onPendingAction: (action) => {
                receivedAnyPartialOutput = true;
                setConversations((prev) =>
                  updateMessageInConversation(prev, chatId!, assistantMsgId, (m) => ({
                    ...m,
                    pendingActions: [...(m.pendingActions || []), action],
                  }))
                );
              },
            });

            const latencyMs = Math.max(1, Date.now() - requestStartedAt);
            const sanitized = sanitizeAssistantReplyArtifacts(agentResult.finalText);
            const extractedArtifacts = sanitized.artifacts.map((payload) =>
              artifactFromStructuredPayload(payload, {
                subjectId: fallbackSubjId,
                subjectName: fallbackSubjName,
              })
            );

            const incompletePauseNote = agentResult.hitLoopLimit
              ? agentResult.limitReason === 'timeout'
                ? 'Execution paused at the turn time limit with progress preserved.'
                : agentResult.limitReason === 'max_steps'
                  ? 'Execution paused at the step budget with progress preserved.'
                  : 'Execution paused before completing all steps.'
              : '';

            const displayContent =
              sanitized.cleanText ||
              (agentResult.pendingActions.length > 0
                ? agentResult.hitLoopLimit
                  ? `${incompletePauseNote} Review the proposed action below or click Continue to resume.`
                  : 'I prepared the proposed change below for your review.'
                : incompletePauseNote || '');

            const finalDecisionMeta: AssistantMessageDecisionMeta = {
              ...initialDecisionMeta,
              thinkingLevel: agentResult.thinkingLevelUsed,
              escalated: agentResult.thinkingEscalated,
              reason:
                agentResult.thinkingEscalated && agentResult.escalationReason
                  ? `${initialDecisionMeta.reason} (${agentResult.escalationReason})`
                  : initialDecisionMeta.reason,
            };

            setConversations((prev) =>
              updateMessageInConversation(prev, chatId!, assistantMsgId, (m) => ({
                ...m,
                content: displayContent,
                decisionMeta: finalDecisionMeta,
                ...(extractedArtifacts.length > 0
                  ? { artifacts: [...(m.artifacts || []), ...extractedArtifacts] }
                  : {}),
                ...(agentResult.activities.length > 0 ? { agentActivities: agentResult.activities } : {}),
                ...(agentResult.pendingActions.length > 0 ? { pendingActions: agentResult.pendingActions } : {}),
                canResume: Boolean(agentResult.canResume && agentResult.checkpoint),
                agentCheckpoint: agentResult.checkpoint,
                ...(agentResult.hitLoopLimit &&
                agentResult.pendingActions.length === 0 &&
                !sanitized.cleanText
                  ? {
                      error: `${incompletePauseNote} Click Continue below to resume without repeating completed steps.`,
                      errorCode: 'agent_paused',
                    }
                  : {}),
                ...(agentResult.usage.totalTokens > 0 || agentResult.endpointAttempts > 0
                  ? {
                      tokenUsage: {
                        model: modelId,
                        inputTokens: agentResult.usage.inputTokens,
                        outputTokens: agentResult.usage.outputTokens,
                        totalTokens: agentResult.usage.totalTokens,
                        ...(agentResult.usage.thoughtTokens > 0
                          ? { thoughtTokens: agentResult.usage.thoughtTokens }
                          : {}),
                        providerCalls: Math.max(1, agentResult.apiCallCount),
                        endpointAttempts: Math.max(1, agentResult.endpointAttempts),
                        ...(agentResult.retryAttempts > 0 ? { retryAttempts: agentResult.retryAttempts } : {}),
                        ...(agentResult.failedCalls > 0 ? { failedProviderCalls: agentResult.failedCalls } : {}),
                        ...(agentResult.hitLoopLimit ? { partial: true } : {}),
                        latencyMs,
                        contextTokensEstimate: bundle.estimatedTokens,
                        historyTokensEstimate: packedHistory.historyTokensEstimate,
                      },
                    }
                  : {}),
              }))
            );
            if (agentResult.usage.totalTokens > 0 || agentResult.endpointAttempts > 0) {
              setUsage((prev) =>
                recordAssistantUsage(prev, {
                  provider: 'gemini',
                  model: modelId,
                  inputTokens: agentResult.usage.inputTokens,
                  outputTokens: agentResult.usage.outputTokens,
                  thoughtTokens: agentResult.usage.thoughtTokens,
                  totalTokens: agentResult.usage.totalTokens,
                  providerCalls: Math.max(1, agentResult.apiCallCount),
                  endpointAttempts: Math.max(1, agentResult.endpointAttempts),
                  retryAttempts: agentResult.retryAttempts,
                  failedProviderCalls: agentResult.failedCalls,
                  latencyMs,
                  contextTokensEstimate: bundle.estimatedTokens,
                  historyTokensEstimate: packedHistory.historyTokensEstimate,
                  pricing: modelMeta,
                  countAttempt: false,
                })
              );
            }
            void refreshServerUsage();
            break;
          } else if (phasedPlan.multiModelEnabled) {
            const sourceRefs: OrchestrationSourceRef[] = displayRefs.map((r) => ({
              kind:
                r.kind === 'flashcard_deck'
                  ? 'flashcard_deck'
                  : r.kind === 'mcq_deck'
                    ? 'mcq_deck'
                    : r.kind === 'topic'
                      ? 'spec_topic'
                      : r.kind === 'subject'
                        ? 'subject'
                        : 'note',
              id: r.id,
              label: r.title,
            }));
            const directInstructions = [
              'You are StudyWeb AI, a clear academic study assistant. Format responses with clean Markdown, tables, syntax-highlighted code blocks, and KaTeX math. Ground answers accurately in any retrieved StudyWeb context provided in the current message and cite topic names naturally when helpful.',
              artifactMode === 'note' || artifactMode === 'auto' ? NATIVE_NOTES_SYSTEM_INSTRUCTION : '',
            ]
              .filter(Boolean)
              .join('\n\n');

            let streamedGenerationText = '';
            const runResult = await runPhasedOrchestration({
              plan: phasedPlan,
              originalRequest: cleanPrompt,
              sourceRefs,
              signal: controller.signal,
              onPhaseUpdate: (phaseRecords) => {
                setConversations((prev) =>
                  updateMessageInConversation(prev, chatId!, assistantMsgId, (m) => ({
                    ...m,
                    tokenUsage: {
                      model: modelId,
                      inputTokens: phaseRecords.reduce((a, p) => a + p.inputTokens, 0),
                      outputTokens: phaseRecords.reduce((a, p) => a + p.outputTokens, 0),
                      totalTokens: phaseRecords.reduce((a, p) => a + p.totalTokens, 0),
                      phases: phaseRecords,
                    },
                  }))
                );
              },
              executePhase: async (phase, checkpoint, phaseSignal) => {
                if (phase.type === 'generation') {
                  let genUsage = {
                    inputTokens: 0,
                    outputTokens: 0,
                    totalTokens: 0,
                    thoughtTokens: 0,
                    actualModelId: phase.modelId,
                  };
                  const checkpointBlock = checkpoint?.structuredSummary
                    ? `\n\nStructured context brief from prior stage:\n${checkpoint.structuredSummary}`
                    : '';
                  const genMessages = checkpointBlock
                    ? packedHistory.messages.map((m, idx) =>
                        idx === packedHistory.messages.length - 1
                          ? { ...m, content: `${m.content}${checkpointBlock}` }
                          : m
                      )
                    : packedHistory.messages;
                  await streamAssistantChat({
                    provider: 'gemini',
                    model: phase.modelId,
                    messages: genMessages,
                    instructions: directInstructions,
                    artifactMode,
                    thinkingLevel: phase.thinkingLevel,
                    userApi: {
                      provider: 'gemini',
                      apiKey: byokConfig.apiKey,
                      model: phase.modelId,
                      ...(byokConfig.verifiedModel ? { verifiedModel: byokConfig.verifiedModel } : {}),
                    },
                    signal: phaseSignal,
                    onAttempt: () => {
                      trackedEndpointAttempts += 1;
                    },
                    onRetry: () => {
                      trackedRetryAttempts += 1;
                      trackedFailedCalls += 1;
                    },
                    onDelta: (delta) => {
                      receivedAnyPartialOutput = true;
                      streamedGenerationText += delta;
                      setConversations((prev) =>
                        updateMessageInConversation(prev, chatId!, assistantMsgId, (m) => ({
                          ...m,
                          content: m.content + delta,
                        }))
                      );
                    },
                    onArtifact: (validatedPayload) => {
                      receivedAnyPartialOutput = true;
                      const artifact = artifactFromStructuredPayload(validatedPayload, {
                        subjectId: fallbackSubjId,
                        subjectName: fallbackSubjName,
                      });
                      setConversations((prev) =>
                        updateMessageInConversation(prev, chatId!, assistantMsgId, (m) => ({
                          ...m,
                          artifacts: [...(m.artifacts || []), artifact],
                        }))
                      );
                    },
                    onUsage: (u) => {
                      recordHealthOutcome({ modelId: u.model || phase.modelId, ok: true });
                      genUsage = {
                        inputTokens: u.inputTokens,
                        outputTokens: u.outputTokens,
                        totalTokens: u.totalTokens,
                        thoughtTokens: u.thoughtTokens || 0,
                        actualModelId: u.model || phase.modelId,
                      };
                    },
                  });
                  const actualMeta = liveAvailableModels.find((m) => m.id === genUsage.actualModelId);
                  return {
                    summary: streamedGenerationText.slice(0, 3200),
                    inputTokens: genUsage.inputTokens,
                    outputTokens: genUsage.outputTokens,
                    totalTokens: genUsage.totalTokens,
                    thoughtTokens: genUsage.thoughtTokens,
                    actualModelId: genUsage.actualModelId,
                    actualModelLabel: actualMeta?.label || phase.modelLabel,
                  };
                }

                const phasePrompt =
                  phase.type === 'qa_verification'
                    ? `Audit the drafted StudyWeb answer below for factual accuracy, missing exam points, and formatting issues. Reply with a brief status starting with "PASS:" or "NOTE:" (max 80 words).\n\nUser request: ${cleanPrompt}\n\nDraft excerpt:\n${checkpoint?.structuredSummary || streamedGenerationText.slice(0, 2400)}`
                    : phase.type === 'analysis'
                      ? `Outline the key learning objectives, structure, and relationships to cover for this request (max 150 words, concise bullet points).\n\nRequest: ${cleanPrompt}\n${checkpoint?.structuredSummary ? `\nContext brief:\n${checkpoint.structuredSummary}` : bundle.promptBlock ? `\n${bundle.promptBlock.slice(0, 2000)}` : ''}`
                      : `Identify the most important facts, definitions, and gaps relevant to this request from the provided context (max 150 words).\n\nRequest: ${cleanPrompt}\n${bundle.promptBlock ? `\n${bundle.promptBlock.slice(0, 2400)}` : ''}`;

                trackedEndpointAttempts += 1;
                const stepRes = await callAssistantAgentStep({
                  model: phase.modelId,
                  input: phasePrompt,
                  systemInstruction:
                    phase.type === 'qa_verification'
                      ? 'You are a concise QA verifier. Output only a factual check starting with PASS: or NOTE:.'
                      : 'You are a concise study planning assistant. Output plain, structured facts without meta-commentary.',
                  thinkingLevel: phase.thinkingLevel,
                  allowTransientRetry: true,
                  tools: [],
                  userApi: {
                    provider: 'gemini',
                    apiKey: byokConfig.apiKey,
                    model: phase.modelId,
                    ...(byokConfig.verifiedModel ? { verifiedModel: byokConfig.verifiedModel } : {}),
                  },
                  signal: phaseSignal,
                });
                recordHealthOutcome({ modelId: phase.modelId, ok: true });
                const text = (stepRes.outputText || '').trim();
                const isQaPass = phase.type === 'qa_verification' && /^pass\b/i.test(text);
                return {
                  summary: text,
                  inputTokens: stepRes.usage?.inputTokens || 0,
                  outputTokens: stepRes.usage?.outputTokens || 0,
                  totalTokens: stepRes.usage?.totalTokens || 0,
                  thoughtTokens: stepRes.usage?.thoughtTokens || 0,
                  ...(phase.type === 'qa_verification'
                    ? { verificationStatus: isQaPass ? 'passed' : 'note' }
                    : {}),
                };
              },
            });

            setUsage((prev) =>
              recordPhasedUsageSummary(prev, {
                provider: 'gemini',
                phases: runResult.phases,
                modelSwitches: runResult.modelSwitches.length,
                verificationCalls: runResult.verificationCalls,
                completed: runResult.completed,
                aborted: runResult.aborted,
                countAttempt: false,
              })
            );
            setConversations((prev) =>
              updateMessageInConversation(prev, chatId!, assistantMsgId, (m) => {
                const san = sanitizeAssistantReplyArtifacts(m.content);
                const extraArt = san.artifacts.map((p) =>
                  artifactFromStructuredPayload(p, {
                    subjectId: fallbackSubjId,
                    subjectName: fallbackSubjName,
                  })
                );
                return {
                  ...m,
                  content: san.cleanText,
                  ...(extraArt.length > 0 ? { artifacts: [...(m.artifacts || []), ...extraArt] } : {}),
                  decisionMeta: {
                    ...initialDecisionMeta,
                    phaseCount: runResult.phases.length,
                    modelSwitchCount: runResult.modelSwitches.length,
                  },
                  tokenUsage: {
                    model: modelId,
                    inputTokens: runResult.usage.inputTokens,
                    outputTokens: runResult.usage.outputTokens,
                    totalTokens: runResult.usage.totalTokens,
                    ...(runResult.usage.thoughtTokens > 0
                      ? { thoughtTokens: runResult.usage.thoughtTokens }
                      : {}),
                    providerCalls: runResult.phases.filter((p) => p.status !== 'skipped').length,
                    endpointAttempts: Math.max(1, trackedEndpointAttempts),
                    ...(trackedRetryAttempts > 0 ? { retryAttempts: trackedRetryAttempts } : {}),
                    ...(trackedFailedCalls > 0 ? { failedProviderCalls: trackedFailedCalls } : {}),
                    ...(runResult.verificationCalls > 0
                      ? { verificationCalls: runResult.verificationCalls }
                      : {}),
                    ...(!runResult.completed ? { partial: true } : {}),
                    latencyMs: runResult.totalDurationMs,
                    contextTokensEstimate: bundle.estimatedTokens,
                    historyTokensEstimate: packedHistory.historyTokensEstimate,
                    phases: runResult.phases,
                    modelSwitches: runResult.modelSwitches,
                  },
                  ...(runResult.error
                    ? {
                        error: runResult.aborted
                          ? m.content
                            ? 'Response stopped — partial output kept.'
                            : 'Response stopped before completion.'
                          : runResult.error,
                        errorCode: runResult.aborted ? 'aborted' : 'provider_error',
                      }
                    : {}),
                };
              })
            );
            void refreshServerUsage();
            break;
          } else {
            await streamAssistantChat({
              provider: 'gemini',
              model: modelId,
              messages: packedHistory.messages,
              instructions: [
                'You are StudyWeb AI, a clear academic study assistant. Format responses with clean Markdown, tables, syntax-highlighted code blocks, and KaTeX math. Ground answers accurately in any retrieved StudyWeb context provided in the current message and cite topic names naturally when helpful.',
                artifactMode === 'note' || artifactMode === 'auto' ? NATIVE_NOTES_SYSTEM_INSTRUCTION : '',
              ]
                .filter(Boolean)
                .join('\n\n'),
              artifactMode,
              thinkingLevel: plan.thinkingLevel,
              userApi: {
                provider: 'gemini',
                apiKey: byokConfig.apiKey,
                model: modelId,
                ...(byokConfig.verifiedModel ? { verifiedModel: byokConfig.verifiedModel } : {}),
              },
              signal: controller.signal,
              onAttempt: () => {
                trackedEndpointAttempts += 1;
              },
              onRetry: () => {
                trackedRetryAttempts += 1;
                trackedFailedCalls += 1;
              },
              onDelta: (delta) => {
                receivedAnyPartialOutput = true;
                setConversations((prev) =>
                  updateMessageInConversation(prev, chatId!, assistantMsgId, (m) => ({
                    ...m,
                    content: m.content + delta,
                  }))
                );
              },
              onArtifact: (validatedPayload) => {
                receivedAnyPartialOutput = true;
                const artifact = artifactFromStructuredPayload(validatedPayload, {
                  subjectId: fallbackSubjId,
                  subjectName: fallbackSubjName,
                });
                setConversations((prev) =>
                  updateMessageInConversation(prev, chatId!, assistantMsgId, (m) => ({
                    ...m,
                    artifacts: [...(m.artifacts || []), artifact],
                  }))
                );
              },
              onUsage: (u) => {
                const latencyMs = Math.max(1, Date.now() - requestStartedAt);
                const usedModelId = u.model || modelId;
                recordHealthOutcome({ modelId: usedModelId, ok: true });
                const usedModelMeta = liveAvailableModels.find((m) => m.id === usedModelId) ?? modelMeta;
                const streamEndpointAttempts = Math.max(1, trackedEndpointAttempts);
                setUsage((prev) =>
                  recordAssistantUsage(prev, {
                    provider: 'gemini',
                    model: usedModelId,
                    inputTokens: u.inputTokens,
                    outputTokens: u.outputTokens,
                    thoughtTokens: u.thoughtTokens,
                    totalTokens: u.totalTokens,
                    providerCalls: 1,
                    endpointAttempts: streamEndpointAttempts,
                    retryAttempts: trackedRetryAttempts,
                    failedProviderCalls: trackedFailedCalls,
                    latencyMs,
                    contextTokensEstimate: bundle.estimatedTokens,
                    historyTokensEstimate: packedHistory.historyTokensEstimate,
                    pricing: usedModelMeta,
                    rateLimit: u.rateLimit,
                    countAttempt: false,
                  })
                );
                setConversations((prev) =>
                  updateMessageInConversation(prev, chatId!, assistantMsgId, (m) => {
                    const san = sanitizeAssistantReplyArtifacts(m.content);
                    const extraArt = san.artifacts.map((p) =>
                      artifactFromStructuredPayload(p, {
                        subjectId: fallbackSubjId,
                        subjectName: fallbackSubjName,
                      })
                    );
                    return {
                      ...m,
                      content: san.cleanText,
                      ...(extraArt.length > 0
                        ? { artifacts: [...(m.artifacts || []), ...extraArt] }
                        : {}),
                      decisionMeta: {
                        ...initialDecisionMeta,
                        thinkingLevel: u.thinkingLevelUsed ?? initialDecisionMeta.thinkingLevel,
                      },
                      tokenUsage: {
                        model: usedModelId,
                        inputTokens: u.inputTokens,
                        outputTokens: u.outputTokens,
                        totalTokens: u.totalTokens,
                        ...(u.thoughtTokens && u.thoughtTokens > 0 ? { thoughtTokens: u.thoughtTokens } : {}),
                        providerCalls: 1,
                        endpointAttempts: streamEndpointAttempts,
                        ...(trackedRetryAttempts > 0 ? { retryAttempts: trackedRetryAttempts } : {}),
                        ...(trackedFailedCalls > 0 ? { failedProviderCalls: trackedFailedCalls } : {}),
                        latencyMs,
                        contextTokensEstimate: bundle.estimatedTokens,
                        historyTokensEstimate: packedHistory.historyTokensEstimate,
                      },
                    };
                  })
                );
              },
            });
            void refreshServerUsage();
            break;
          }
        } catch (err) {
          const turnError = err instanceof AgentTurnError ? err : null;
          const rootErr = turnError ? turnError.causeError : err;
          const providerErr = rootErr instanceof AssistantProviderError ? rootErr : null;
          const code = providerErr
            ? providerErr.code
            : rootErr instanceof Error && rootErr.name === 'AbortError'
              ? 'aborted'
              : 'provider_error';
          const message =
            turnError?.message ||
            (rootErr instanceof Error ? rootErr.message : 'Unable to complete the assistant request.');

          const updatedHealth = providerErr?.quotaClassification
            ? recordHealthOutcome({
                modelId: providerErr.affectedModelId || modelId,
                ok: false,
                classification: providerErr.quotaClassification,
                reason: message,
                retryAfterMs: providerErr.retryAfterMs,
                resetAt: providerErr.resetAt,
                quotaMetric: providerErr.quotaMetric,
              })
            : healthStateRef.current;

          const canAutoFallback =
            attemptIdx === 0 &&
            !receivedAnyPartialOutput &&
            (!turnError || turnError.pendingActions.length === 0) &&
            !controller.signal.aborted &&
            providerErr &&
            (providerErr.quotaClassification === 'model_quota_exhausted' ||
              providerErr.quotaClassification === 'billing_required' ||
              providerErr.quotaClassification === 'model_unavailable');

          if (canAutoFallback) {
            const replan = buildActivePlan('auto', updatedHealth);
            if (
              replan.basePlan.selectedModelId &&
              replan.basePlan.selectedModelId !== modelId &&
              replan.basePlan.modelSelectionSource !== 'none_compatible'
            ) {
              if (selectedModel && selectedModel !== 'auto') {
                setSelectedModel('');
                setPrefs((p) => ({ ...p, defaultModel: '' }));
              }
              const reasonLabel =
                providerErr.quotaClassification === 'billing_required'
                  ? 'requires a Paid billing tier'
                  : providerErr.quotaClassification === 'model_quota_exhausted'
                    ? 'reached its model quota limit'
                    : 'is unavailable for this key';
              setModelUnavailableNotice(
                `${plan.selectedModelLabel} ${reasonLabel}. Switched to Auto (${replan.basePlan.selectedModelLabel}).`
              );
              phasedPlan = replan;
              plan = replan.basePlan;
              initialDecisionMeta = toDecisionMeta(phasedPlan, plan);
              setConversations((prev) =>
                updateMessageInConversation(prev, chatId!, assistantMsgId, (m) => ({
                  ...m,
                  model: plan.selectedModelId,
                  decisionMeta: initialDecisionMeta,
                  content: '',
                }))
              );
              continue;
            }
          }

          const usedModelMeta = liveAvailableModels.find((m) => m.id === modelId) ?? null;
          const latencyMs = Math.max(1, Date.now() - requestStartedAt);
          const finalProviderCalls = turnError
            ? Math.max(1, turnError.apiCallCount)
            : Math.max(1, trackedEndpointAttempts > 0 ? 1 : 0);
          const finalEndpointAttempts = turnError
            ? Math.max(finalProviderCalls, turnError.endpointAttempts)
            : Math.max(finalProviderCalls, trackedEndpointAttempts);
          const finalRetryAttempts = turnError ? turnError.retryAttempts : trackedRetryAttempts;
          const finalFailedCalls = turnError
            ? turnError.failedCalls
            : Math.max(trackedFailedCalls, code === 'aborted' ? 0 : 1);
          const partialUsage = turnError?.partialUsage;

          setUsage((prev) =>
            recordAssistantError(prev, {
              provider: 'gemini',
              model: modelId,
              code,
              message,
              aborted: code === 'aborted',
              countAttempt: false,
              providerCalls: finalProviderCalls,
              endpointAttempts: finalEndpointAttempts,
              retryAttempts: finalRetryAttempts,
              failedProviderCalls: finalFailedCalls,
              ...(partialUsage
                ? {
                    inputTokens: partialUsage.inputTokens,
                    outputTokens: partialUsage.outputTokens,
                    thoughtTokens: partialUsage.thoughtTokens,
                    totalTokens: partialUsage.totalTokens,
                    pricing: usedModelMeta,
                  }
                : {}),
            })
          );
          setConversations((prev) =>
            updateMessageInConversation(prev, chatId!, assistantMsgId, (m) => ({
              ...m,
              ...(turnError && turnError.activities.length > 0
                ? { agentActivities: turnError.activities }
                : {}),
              ...(turnError && turnError.pendingActions.length > 0
                ? { pendingActions: turnError.pendingActions }
                : {}),
              ...(partialUsage && (partialUsage.totalTokens > 0 || finalEndpointAttempts > 0)
                ? {
                    tokenUsage: {
                      model: modelId,
                      inputTokens: partialUsage.inputTokens,
                      outputTokens: partialUsage.outputTokens,
                      totalTokens: partialUsage.totalTokens,
                      ...(partialUsage.thoughtTokens > 0
                        ? { thoughtTokens: partialUsage.thoughtTokens }
                        : {}),
                      providerCalls: finalProviderCalls,
                      endpointAttempts: finalEndpointAttempts,
                      ...(finalRetryAttempts > 0 ? { retryAttempts: finalRetryAttempts } : {}),
                      ...(finalFailedCalls > 0 ? { failedProviderCalls: finalFailedCalls } : {}),
                      partial: true,
                      latencyMs,
                      contextTokensEstimate: bundle.estimatedTokens,
                      historyTokensEstimate: packedHistory.historyTokensEstimate,
                    },
                  }
                : {}),
              error:
                code === 'aborted'
                  ? m.content || (turnError && turnError.pendingActions.length > 0)
                    ? 'Response stopped — partial output kept.'
                    : 'Response stopped before completion.'
                  : code === 'stream_interrupted' && m.content
                    ? 'Stream ended unexpectedly — partial output kept.'
                    : message,
              errorCode: providerErr?.quotaClassification === 'rate_limit_temporary' ? 'rate_limited' : code,
            }))
          );
          void refreshServerUsage();
          break;
        }
      }
    } finally {
      abortRef.current = null;
      setIsStreaming(false);
    }
  };

  const handleContinueAgentTurn = async (assistantMsg: AssistantMessage) => {
    if (
      isStreaming ||
      !hasGeminiKey ||
      !byokConfig ||
      !activeId ||
      !assistantMsg.agentCheckpoint
    ) {
      return;
    }

    const plan = buildOrchestrationPlan({
      prompt: 'Continue previous agent workflow',
      artifactMode,
      hasAttachments: true,
      availableModels: liveAvailableModels,
      preferredModel: selectedModel || 'auto',
      preferredThinking: prefs.preferredThinking,
      efficiencyPreset: prefs.efficiencyPreset,
      projectTier,
      healthState: healthStateRef.current,
      knownSubjectNames,
    });

    if (plan.modelSelectionSource === 'none_compatible' || !plan.selectedModelId) {
      setModelUnavailableNotice(
        plan.unavailableReason || 'No eligible model is currently available to resume this task.'
      );
      return;
    }

    const modelId = plan.selectedModelId;
    const modelMeta = liveAvailableModels.find((m) => m.id === modelId) ?? null;
    const controller = new AbortController();
    abortRef.current = controller;
    setIsStreaming(true);

    setConversations((prev) =>
      updateMessageInConversation(prev, activeId, assistantMsg.id, (m) => ({
        ...m,
        canResume: false,
        error: undefined,
        errorCode: undefined,
      }))
    );

    const requestStartedAt = Date.now();
    let trackedEndpointAttempts = 0;
    let trackedRetryAttempts = 0;
    let trackedFailedCalls = 0;

    try {
      const gateway = ensureGateway();
      const agentResult = await gateway.runAgentTurn({
        model: modelId,
        modelMeta,
        userPrompt: 'Continue and finish the paused request concisely.',
        conversationId: activeId,
        includeWrites: true,
        toolNames: plan.selectedToolNames.length > 0 ? plan.selectedToolNames : undefined,
        thinkingLevel: plan.thinkingLevel,
        thinkingSource: plan.thinkingSource,
        limits: plan.limits,
        resumeCheckpoint: assistantMsg.agentCheckpoint,
        signal: controller.signal,
        getAttemptStats: () => ({
          endpointAttempts: trackedEndpointAttempts,
          retryAttempts: trackedRetryAttempts,
          failedCalls: trackedFailedCalls,
        }),
        systemInstruction: buildAgentSystemInstruction(),
        callModelStep: async (stepReq) => {
          const res = await callAssistantAgentStep({
            model: stepReq.model,
            input: stepReq.input as Array<Record<string, unknown>>,
            systemInstruction: stepReq.systemInstruction,
            thinkingLevel: stepReq.thinkingLevel,
            allowTransientRetry: false,
            onAttempt: () => {
              trackedEndpointAttempts += 1;
            },
            onRetry: () => {
              trackedRetryAttempts += 1;
              trackedFailedCalls += 1;
            },
            tools: stepReq.tools.map((t) => ({
              type: 'function',
              name: t.name,
              description: t.description,
              parameters: t.parameters as unknown as Record<string, unknown>,
            })),
            userApi: {
              provider: 'gemini',
              apiKey: byokConfig.apiKey,
              model: modelId,
              ...(byokConfig.verifiedModel ? { verifiedModel: byokConfig.verifiedModel } : {}),
            },
            signal: stepReq.signal,
          });
          recordHealthOutcome({ modelId: stepReq.model, ok: true });
          return {
            id: res.id,
            status: res.status,
            outputText: res.outputText,
            steps: res.steps as AgentModelStep[],
            functionCalls: res.functionCalls,
            usage: res.usage,
          };
        },
        onActivity: (items) => {
          setConversations((prev) =>
            updateMessageInConversation(prev, activeId, assistantMsg.id, (m) => ({
              ...m,
              agentActivities: items,
            }))
          );
        },
        onPendingAction: (action) => {
          setConversations((prev) =>
            updateMessageInConversation(prev, activeId, assistantMsg.id, (m) => ({
              ...m,
              pendingActions: (m.pendingActions || []).some((a) => a.actionId === action.actionId)
                ? m.pendingActions
                : [...(m.pendingActions || []), action],
            }))
          );
        },
      });

      const latencyMs = Math.max(1, Date.now() - requestStartedAt);
      const san = sanitizeAssistantReplyArtifacts(agentResult.finalText);
      const extraArtifacts = san.artifacts.map((payload) =>
        artifactFromStructuredPayload(payload, {
          subjectId: workspaceRef.current.subjects?.[0]?.id,
          subjectName: workspaceRef.current.subjects?.[0]?.name,
        })
      );

      setConversations((prev) =>
        updateMessageInConversation(prev, activeId, assistantMsg.id, (m) => ({
          ...m,
          content:
            san.cleanText ||
            m.content ||
            (agentResult.pendingActions.length > 0
              ? 'Resumed and prepared the proposed change below for your review.'
              : 'Resumed workflow.'),
          ...(extraArtifacts.length > 0
            ? { artifacts: [...(m.artifacts || []), ...extraArtifacts] }
            : {}),
          agentActivities: agentResult.activities,
          pendingActions: agentResult.pendingActions,
          canResume: Boolean(agentResult.canResume && agentResult.checkpoint),
          agentCheckpoint: agentResult.checkpoint,
          ...(agentResult.hitLoopLimit && !san.cleanText && agentResult.pendingActions.length === 0
            ? {
                error: 'Still running at the step/time budget — click Continue to finish.',
                errorCode: 'agent_paused',
              }
            : { error: undefined, errorCode: undefined }),
          tokenUsage: {
            model: modelId,
            inputTokens: (m.tokenUsage?.inputTokens || 0) + agentResult.usage.inputTokens,
            outputTokens: (m.tokenUsage?.outputTokens || 0) + agentResult.usage.outputTokens,
            totalTokens: (m.tokenUsage?.totalTokens || 0) + agentResult.usage.totalTokens,
            ...(agentResult.usage.thoughtTokens > 0
              ? { thoughtTokens: (m.tokenUsage?.thoughtTokens || 0) + agentResult.usage.thoughtTokens }
              : {}),
            providerCalls: (m.tokenUsage?.providerCalls || 0) + Math.max(1, agentResult.apiCallCount),
            endpointAttempts:
              (m.tokenUsage?.endpointAttempts || 0) + Math.max(1, agentResult.endpointAttempts),
            ...(agentResult.hitLoopLimit ? { partial: true } : { partial: false }),
            latencyMs: (m.tokenUsage?.latencyMs || 0) + latencyMs,
          },
        }))
      );
      if (agentResult.usage.totalTokens > 0 || agentResult.endpointAttempts > 0) {
        setUsage((prev) =>
          recordAssistantUsage(prev, {
            provider: 'gemini',
            model: modelId,
            inputTokens: agentResult.usage.inputTokens,
            outputTokens: agentResult.usage.outputTokens,
            thoughtTokens: agentResult.usage.thoughtTokens,
            totalTokens: agentResult.usage.totalTokens,
            providerCalls: Math.max(1, agentResult.apiCallCount),
            endpointAttempts: Math.max(1, agentResult.endpointAttempts),
            retryAttempts: agentResult.retryAttempts,
            failedProviderCalls: agentResult.failedCalls,
            latencyMs,
            pricing: modelMeta,
            countAttempt: false,
          })
        );
      }
      void refreshServerUsage();
    } catch (err) {
      const msgText =
        err instanceof Error ? err.message : 'Unable to resume the paused workflow.';
      setConversations((prev) =>
        updateMessageInConversation(prev, activeId, assistantMsg.id, (m) => ({
          ...m,
          canResume: Boolean(m.agentCheckpoint),
          error: msgText,
          errorCode: 'provider_error',
        }))
      );
    } finally {
      abortRef.current = null;
      setIsStreaming(false);
    }
  };

  const handleEditAndResend = (msg: AssistantMessage) => {
    if (!activeConversation || isStreaming || !editingMsgDraft.trim()) return;
    const truncated = truncateConversationFromMessage(conversations, activeConversation.id, msg.id);
    setEditingMsgId(null);
    setEditingMsgDraft('');
    void sendPrompt(editingMsgDraft, {
      contextOverride: msg.contextRefs,
      baseConversations: truncated,
      targetChatId: activeConversation.id,
    });
  };

  const handleRegenerate = (assistantMsg: AssistantMessage) => {
    if (!activeConversation || isStreaming) return;
    const idx = activeConversation.messages.findIndex((m) => m.id === assistantMsg.id);
    if (idx <= 0) return;
    const prevUser = [...activeConversation.messages.slice(0, idx)]
      .reverse()
      .find((m) => m.role === 'user');
    if (!prevUser) return;
    const truncated = truncateConversationFromMessage(
      conversations,
      activeConversation.id,
      prevUser.id
    );
    void sendPrompt(prevUser.content, {
      contextOverride: prevUser.contextRefs,
      baseConversations: truncated,
      targetChatId: activeConversation.id,
    });
  };

  const handleContinueStagedTopics = (notice: AssistantCoverageNotice) => {
    const nextRefs: AssistantContextRef[] = [];
    const nextNames: string[] = [];

    // Prefer exact canonical resourceKeys so same-title notes/decks never collide across subjects
    if (notice.omittedResourceKeys && notice.omittedResourceKeys.length > 0) {
      for (const rk of notice.omittedResourceKeys.slice(0, 4)) {
        const res = contextIndex.resources.get(rk);
        if (!res) continue;
        nextRefs.push({
          kind: res.kind,
          id: res.sourceId,
          subjectId: res.subjectId,
          subjectName: res.subjectName,
          title: res.title,
          excerpt: '',
          ...(typeof res.itemCount === 'number' ? { itemCount: res.itemCount } : {}),
        });
        nextNames.push(res.title);
      }
    }

    // Legacy fallback for persisted messages saved before omittedResourceKeys existed
    if (nextRefs.length === 0 && notice.omittedTopicNames.length > 0) {
      const nextBatch = notice.omittedTopicNames.slice(0, 4);
      for (const name of nextBatch) {
        for (const res of contextIndex.resources.values()) {
          if (
            res.kind === 'note' &&
            res.title === name &&
            (!notice.subjectName || res.subjectName === notice.subjectName)
          ) {
            nextRefs.push({
              kind: 'note',
              id: res.sourceId,
              subjectId: res.subjectId,
              subjectName: res.subjectName,
              title: res.title,
              excerpt: '',
            });
            nextNames.push(res.title);
            break;
          }
        }
      }
      if (nextNames.length === 0) nextNames.push(...nextBatch);
    }

    if (nextNames.length === 0) return;
    if (nextRefs.length > 0) {
      setAttachedRefs(nextRefs);
    }
    setComposer(
      `Now cover the next items from ${notice.subjectName || 'my selection'}: ${nextNames.join(', ')}.`
    );
    composerRef.current?.focus();
  };

  const handleUpdateLimits = (next: Partial<AssistantUsageLimits>) => {
    setUsage((prev) => updateAssistantLimits(prev, next));
  };

  const handleArtifactChange = (
    messageId: string,
    artifactId: string,
    next: AssistantArtifact
  ) => {
    if (!activeId) return;
    setConversations((prev) =>
      updateArtifactInConversation(prev, activeId, messageId, artifactId, () => next)
    );
  };

  const handleComposerKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void sendPrompt(composer);
    }
  };

  const renderSidebarContent = () => (
    <>
      <div className="flex flex-col gap-2 border-b border-[color-mix(in_srgb,var(--line)_72%,transparent)] p-3">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={handleNewChat}
            className="sd-btn sd-btn-pri flex-1 justify-center gap-1.5 rounded-xl py-2 text-[12.5px] font-semibold"
          >
            <MessageSquarePlus className="h-4 w-4" aria-hidden="true" />
            <span>New chat</span>
          </button>
          <button
            type="button"
            onClick={() => setMobileSidebarOpen(false)}
            aria-label="Close conversations drawer"
            className="cursor-pointer rounded-lg p-1.5 text-[var(--mute)] hover:bg-[var(--bg)] hover:text-[var(--ink)] md:hidden"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
        <div className="relative">
          <Search
            className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--mute)]"
            aria-hidden="true"
          />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search conversations…"
            aria-label="Search conversations"
            className="w-full rounded-lg border border-[var(--line)] bg-[var(--bg)] py-1.5 pl-8 pr-2.5 text-[12.5px] text-[var(--ink)] placeholder:text-[var(--mute)] focus:border-[var(--e3)] focus:outline-none"
          />
        </div>
      </div>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-2.5">
        {groupedConversations.length === 0 ? (
          <div className="px-3 py-8 text-center text-[12.5px] text-[var(--mute)]">
            {searchQuery.trim() ? 'No matching conversations.' : 'No conversations yet.'}
          </div>
        ) : (
          groupedConversations.map((group) => (
            <div key={group.label} className="space-y-0.5">
              <div className="px-2 pb-1 text-[10.5px] font-semibold uppercase tracking-wider text-[var(--mute)]">
                {group.label}
              </div>
              {group.items.map((chat) => {
                const isActive = activeArea === 'chat' && chat.id === activeId;
                const isRenaming = renamingId === chat.id;
                return (
                  <div
                    key={chat.id}
                    className={`group flex items-center gap-1 rounded-lg px-2.5 py-1.5 transition-colors ${
                      isActive
                        ? 'bg-[color-mix(in_srgb,var(--e3)_12%,var(--card))] text-[var(--ink)]'
                        : 'text-[var(--ink)] hover:bg-[color-mix(in_srgb,var(--line)_35%,transparent)]'
                    }`}
                  >
                    {isRenaming ? (
                      <input
                        autoFocus
                        value={renameDraft}
                        onChange={(e) => setRenameDraft(e.target.value)}
                        onBlur={handleCommitRename}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') handleCommitRename();
                          if (e.key === 'Escape') {
                            setRenamingId(null);
                            setRenameDraft('');
                          }
                        }}
                        className="min-w-0 flex-1 rounded-md border border-[var(--e3)] bg-[var(--bg)] px-1.5 py-0.5 text-[12.5px] text-[var(--ink)] focus:outline-none"
                      />
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          if (chat.id !== activeId) {
                            setAttachedRefs([]);
                            setEditingMsgId(null);
                          }
                          setActiveId(chat.id);
                          setActiveArea('chat');
                          setMobileSidebarOpen(false);
                        }}
                        className="min-w-0 flex-1 cursor-pointer text-left"
                      >
                        <div className="truncate text-[13px] font-medium leading-snug">
                          {chat.title}
                        </div>
                      </button>
                    )}
                    {!isRenaming && (
                      <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                        <button
                          type="button"
                          onClick={() => {
                            setRenamingId(chat.id);
                            setRenameDraft(chat.title);
                          }}
                          aria-label={`Rename ${chat.title}`}
                          className="cursor-pointer rounded-md p-1 text-[var(--mute)] hover:bg-[var(--card)] hover:text-[var(--ink)]"
                        >
                          <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteChat(chat.id)}
                          aria-label={`Delete ${chat.title}`}
                          className="cursor-pointer rounded-md p-1 text-[var(--mute)] hover:bg-[var(--card)] hover:text-[var(--bad)]"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ))
        )}
      </div>

      <div className="border-t border-[color-mix(in_srgb,var(--line)_72%,transparent)] p-2.5">
        <button
          type="button"
          onClick={() => {
            setActiveArea((a) => (a === 'settings' ? 'chat' : 'settings'));
            setMobileSidebarOpen(false);
          }}
          className={`flex w-full cursor-pointer items-center gap-2.5 rounded-xl border px-3 py-2 text-left transition-colors ${
            activeArea === 'settings'
              ? 'border-[var(--e3)] bg-[color-mix(in_srgb,var(--e3)_9%,var(--card))]'
              : 'border-[var(--line)] bg-[var(--bg)] hover:border-[var(--e3)]'
          }`}
        >
          <span
            className="h-2 w-2 shrink-0 rounded-full"
            style={{ backgroundColor: hasGeminiKey ? 'var(--ok)' : '#d97706' }}
            aria-hidden="true"
          />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[12px] font-semibold text-[var(--ink)]">
              AI Settings
            </span>
            <span className="block truncate text-[11px] text-[var(--mute)]">
              {hasGeminiKey
                ? `${liveAvailableModels.length} live model${liveAvailableModels.length === 1 ? '' : 's'}`
                : 'Connect Gemini key'}
            </span>
          </span>
          <Settings className="h-3.5 w-3.5 shrink-0 text-[var(--mute)]" aria-hidden="true" />
        </button>
      </div>
    </>
  );

  return (
    <div className="relative flex h-full min-h-0 w-full overflow-hidden bg-[var(--bg)] text-[var(--ink)]">
      {/* Desktop Collapsible Conversation Sidebar */}
      {localSidebarOpen && (
        <aside className="hidden w-[252px] shrink-0 flex-col border-r border-[var(--line)] bg-[var(--card)] md:flex">
          {renderSidebarContent()}
        </aside>
      )}

      {/* Mobile Drawer Sidebar */}
      {mobileSidebarOpen && (
        <div className="fixed inset-0 z-50 flex md:hidden">
          <div
            className="absolute inset-0 bg-black/40"
            onClick={() => setMobileSidebarOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative z-10 flex h-full w-[280px] max-w-[85vw] flex-col border-r border-[var(--line)] bg-[var(--card)] shadow-2xl">
            {renderSidebarContent()}
          </aside>
        </div>
      )}

      {/* Settings Area */}
      {activeArea === 'settings' ? (
        <AssistantSettingsView
          byokConfig={byokConfig}
          hasGeminiKey={hasGeminiKey}
          hasOtherProviderKey={hasOtherProviderKey}
          models={liveAvailableModels}
          modelsLoading={modelsLoading}
          modelsError={modelsError}
          modelsCheckedAt={modelsCheckedAt}
          connectionTesting={connectionTesting}
          connectionFeedback={connectionFeedback}
          usage={usage}
          serverUsage={serverUsage}
          serverUsageError={serverUsageError}
          usageRefreshing={usageRefreshing}
          defaultModel={prefs.defaultModel}
          defaultArtifactMode={prefs.defaultArtifactMode}
          preferredThinking={prefs.preferredThinking}
          efficiencyPreset={prefs.efficiencyPreset}
          executionStrategy={prefs.executionStrategy}
          projectTier={projectTier}
          healthState={healthState}
          onTestConnection={handleTestConnection}
          onRefreshModels={refreshModels}
          onRefreshUsage={() => void refreshServerUsage()}
          onUpdateLimits={handleUpdateLimits}
          onChangeDefaultModel={(modelId) => {
            setPrefs((p) => ({ ...p, defaultModel: modelId }));
            setSelectedModel(modelId);
            setModelUnavailableNotice(null);
          }}
          onChangeDefaultArtifactMode={(mode) => {
            setPrefs((p) => ({ ...p, defaultArtifactMode: mode }));
            setArtifactMode(mode);
          }}
          onChangePreferredThinking={(level) => {
            setPrefs((p) => ({ ...p, preferredThinking: level }));
          }}
          onChangeEfficiencyPreset={(preset) => {
            setPrefs((p) => ({ ...p, efficiencyPreset: preset }));
          }}
          onChangeExecutionStrategy={(executionStrategy) => {
            setPrefs((p) => ({ ...p, executionStrategy }));
          }}
          onChangeProjectTier={handleChangeProjectTier}
          onClearHealthState={handleClearHealthState}
          onBackToChat={() => setActiveArea('chat')}
        />
      ) : (
        /* Main Chat Workspace */
        <>
          <div className="flex min-w-0 flex-1 flex-col bg-[var(--bg)]">
            {/* Clean Minimal Header */}
            <header className="flex h-13 shrink-0 items-center justify-between gap-2 border-b border-[color-mix(in_srgb,var(--line)_72%,transparent)] bg-[var(--card)] px-3 sm:px-4">
              <div className="flex min-w-0 items-center gap-2">
                <button
                  type="button"
                  onClick={() => setMobileSidebarOpen(true)}
                  aria-label="Open conversations"
                  className="cursor-pointer rounded-lg p-1.5 text-[var(--mute)] hover:bg-[var(--bg)] hover:text-[var(--ink)] md:hidden"
                >
                  <PanelLeftOpen className="h-4 w-4" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => setLocalSidebarOpen((v) => !v)}
                  aria-label={localSidebarOpen ? 'Collapse conversations' : 'Expand conversations'}
                  className="hidden cursor-pointer rounded-lg p-1.5 text-[var(--mute)] hover:bg-[var(--bg)] hover:text-[var(--ink)] md:inline-flex"
                >
                  {localSidebarOpen ? (
                    <PanelLeftClose className="h-4 w-4" aria-hidden="true" />
                  ) : (
                    <PanelLeftOpen className="h-4 w-4" aria-hidden="true" />
                  )}
                </button>

                <h1 className="truncate text-[13.5px] font-semibold text-[var(--ink)]">
                  {activeConversation?.title || 'New conversation'}
                </h1>

                {/* Compact Orchestrated Gemini Model & Thinking Selector */}
                <div className="relative" ref={modelMenuRef}>
                  <button
                    type="button"
                    onClick={() => setModelMenuOpen((v) => !v)}
                    aria-haspopup="listbox"
                    aria-expanded={modelMenuOpen}
                    className="flex cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--line)] bg-[var(--bg)] px-2 py-1 text-[12px] font-medium text-[var(--ink)] transition-colors hover:border-[var(--e3)]"
                  >
                    <Sparkles className="h-3 w-3 shrink-0 text-[var(--e3)]" aria-hidden="true" />
                    <span className="max-w-[175px] truncate">
                      {modelsLoading
                        ? 'Checking…'
                        : !hasGeminiKey
                          ? 'Connect key'
                          : isAutoModelSelected
                            ? previewOrchestration.selectedModelId
                              ? `Auto · ${previewOrchestration.selectedModelLabel}`
                              : 'Auto'
                            : currentModelMeta?.label || 'No models'}
                    </span>
                    <ChevronDown className="h-3 w-3 shrink-0 text-[var(--mute)]" aria-hidden="true" />
                  </button>

                  {modelMenuOpen && (
                    <div
                      role="listbox"
                      aria-label="Select Gemini model and thinking depth"
                      className="absolute left-0 top-[calc(100%+6px)] z-40 w-[312px] overflow-hidden rounded-xl border border-[var(--line)] bg-[var(--card)] shadow-xl"
                    >
                      <div className="flex items-center justify-between border-b border-[color-mix(in_srgb,var(--line)_70%,transparent)] px-3 py-2">
                        <span className="text-[11px] font-semibold uppercase tracking-wide text-[var(--mute)]">
                          Model routing
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setModelMenuOpen(false);
                            setActiveArea('settings');
                          }}
                          className="cursor-pointer text-[11px] font-medium text-[var(--e3)] hover:underline"
                        >
                          AI Settings
                        </button>
                      </div>
                      <div className="max-h-[260px] overflow-y-auto p-1.5">
                        {liveAvailableModels.length === 0 ? (
                          <div className="px-3 py-3 text-[12px] leading-relaxed text-[var(--mute)]">
                            {hasGeminiKey
                              ? modelsLoading
                                ? 'Loading live models from Google…'
                                : modelsError || 'No supported text models returned for this key.'
                              : 'Connect your Google Gemini API key in AI Settings to load available models.'}
                          </div>
                        ) : (
                          <>
                            <button
                              type="button"
                              role="option"
                              aria-selected={isAutoModelSelected}
                              onClick={() => {
                                setSelectedModel('');
                                setPrefs((p) => ({ ...p, defaultModel: '' }));
                                setModelUnavailableNotice(null);
                                setModelMenuOpen(false);
                              }}
                              className={`flex w-full cursor-pointer items-start gap-2 rounded-lg px-2.5 py-2 text-left transition-colors ${
                                isAutoModelSelected
                                  ? 'bg-[color-mix(in_srgb,var(--e3)_12%,var(--card))]'
                                  : 'hover:bg-[var(--bg)]'
                              }`}
                            >
                              <span className="min-w-0 flex-1 space-y-0.5">
                                <span className="flex items-center justify-between gap-2">
                                  <span className="truncate text-[12.5px] font-semibold text-[var(--ink)]">
                                    Auto (recommended)
                                  </span>
                                  {isAutoModelSelected && (
                                    <Check className="h-3.5 w-3.5 shrink-0 text-[var(--e3)]" aria-hidden="true" />
                                  )}
                                </span>
                                <span className="block text-[10.5px] text-[var(--mute)]">
                                  Picks the leanest capable model per task ({previewOrchestration.selectedModelLabel || 'ready'})
                                </span>
                              </span>
                            </button>
                            {liveAvailableModels.map((m) => {
                              const isSelected = !isAutoModelSelected && m.id === currentModelMeta?.id;
                              const elig = evaluateModelEligibility({
                                model: m,
                                projectTier,
                                healthState,
                              });
                              const eligNote = !elig.eligible
                                ? elig.healthStatus === 'billing_required'
                                  ? 'Paid tier required'
                                  : elig.healthStatus === 'quota_exhausted'
                                    ? `Quota exhausted${elig.cooldownUntil ? ` (${formatCooldownRemaining(elig.cooldownUntil)})` : ''}`
                                    : elig.healthStatus === 'rate_limited'
                                      ? `Rate limited${elig.cooldownUntil ? ` (${formatCooldownRemaining(elig.cooldownUntil)})` : ''}`
                                      : 'Unavailable'
                                : null;
                              return (
                                <button
                                  key={m.id}
                                  type="button"
                                  role="option"
                                  aria-selected={isSelected}
                                  disabled={!elig.eligible}
                                  onClick={() => {
                                    if (!elig.eligible) return;
                                    setSelectedModel(m.id);
                                    setPrefs((p) => ({ ...p, defaultModel: m.id }));
                                    setModelUnavailableNotice(null);
                                    setModelMenuOpen(false);
                                  }}
                                  className={`flex w-full items-start gap-2 rounded-lg px-2.5 py-2 text-left transition-colors ${
                                    !elig.eligible
                                      ? 'cursor-not-allowed opacity-55'
                                      : isSelected
                                        ? 'cursor-pointer bg-[color-mix(in_srgb,var(--e3)_12%,var(--card))]'
                                        : 'cursor-pointer hover:bg-[var(--bg)]'
                                  }`}
                                >
                                  <span className="min-w-0 flex-1 space-y-0.5">
                                    <span className="flex items-center justify-between gap-2">
                                      <span className="truncate text-[12.5px] font-semibold text-[var(--ink)]">
                                        {m.label}
                                      </span>
                                      {isSelected && (
                                        <Check className="h-3.5 w-3.5 shrink-0 text-[var(--e3)]" aria-hidden="true" />
                                      )}
                                    </span>
                                    <span className="flex flex-wrap items-center gap-x-2 text-[10.5px] text-[var(--mute)]">
                                      <span className="inline-flex items-center gap-0.5">
                                        <Zap className="h-2.5 w-2.5" aria-hidden="true" />
                                        {speedBadge(m.speed)}
                                      </span>
                                      <span>· {reasoningBadge(m.reasoning)}</span>
                                      {eligNote && (
                                        <span className="text-[#d97706]">· {eligNote}</span>
                                      )}
                                    </span>
                                  </span>
                                </button>
                              );
                            })}
                          </>
                        )}
                      </div>
                      {liveAvailableModels.length > 0 && (
                        <div className="space-y-2 border-t border-[color-mix(in_srgb,var(--line)_70%,transparent)] bg-[var(--bg)] px-3 py-2.5">
                          <label className="flex items-center justify-between gap-2 text-[11px]">
                            <span className="font-medium text-[var(--mute)]">Thinking</span>
                            <select
                              value={prefs.preferredThinking}
                              onChange={(e) =>
                                setPrefs((p) => ({
                                  ...p,
                                  preferredThinking: e.target.value as GeminiThinkingLevel | 'auto',
                                }))
                              }
                              className="rounded-md border border-[var(--line)] bg-[var(--card)] px-2 py-1 text-[11.5px] text-[var(--ink)] focus:border-[var(--e3)] focus:outline-none"
                            >
                              <option value="auto">
                                Auto ({previewOrchestration.thinkingLevel ? formatThinkingLevelLabel(previewOrchestration.thinkingLevel) : 'Adaptive'})
                              </option>
                              {(currentModelMeta
                                ? getSupportedThinkingLevelsForModel(currentModelMeta)
                                : THINKING_LEVEL_ORDER.filter((lvl) =>
                                    liveAvailableModels.some((m) =>
                                      getSupportedThinkingLevelsForModel(m).includes(lvl)
                                    )
                                  )
                              ).map((lvl) => (
                                <option key={lvl} value={lvl}>
                                  {formatThinkingLevelLabel(lvl)}
                                </option>
                              ))}
                            </select>
                          </label>
                          <label className="flex items-center justify-between gap-2 text-[11px]">
                            <span className="font-medium text-[var(--mute)]">Preset</span>
                            <select
                              value={prefs.efficiencyPreset}
                              onChange={(e) =>
                                setPrefs((p) => ({
                                  ...p,
                                  efficiencyPreset: e.target.value as EfficiencyPreset,
                                }))
                              }
                              className="rounded-md border border-[var(--line)] bg-[var(--card)] px-2 py-1 text-[11.5px] text-[var(--ink)] focus:border-[var(--e3)] focus:outline-none"
                            >
                              <option value="usage_optimised">Usage Optimised</option>
                              <option value="balanced">Balanced</option>
                              <option value="quality_first">Quality First</option>
                            </select>
                          </label>
                          <label className="flex items-center justify-between gap-2 text-[11px]">
                            <span className="font-medium text-[var(--mute)]">Strategy</span>
                            <select
                              value={prefs.executionStrategy}
                              onChange={(e) =>
                                setPrefs((p) => ({
                                  ...p,
                                  executionStrategy: e.target.value as ModelExecutionStrategy,
                                }))
                              }
                              className="rounded-md border border-[var(--line)] bg-[var(--card)] px-2 py-1 text-[11.5px] text-[var(--ink)] focus:border-[var(--e3)] focus:outline-none"
                            >
                              <option value="adaptive">Adaptive multi-model</option>
                              <option value="single_model">Single model</option>
                              <option value="quality_first">Quality-first</option>
                            </select>
                          </label>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  onClick={() => setActiveArea('settings')}
                  aria-label="Open AI Settings"
                  className="cursor-pointer rounded-lg p-1.5 text-[var(--mute)] hover:bg-[var(--bg)] hover:text-[var(--ink)]"
                >
                  <Settings className="h-4 w-4" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => setContextPanelOpen((v) => !v)}
                  aria-label={contextPanelOpen ? 'Close study context panel' : 'Open study context panel'}
                  className={`cursor-pointer rounded-lg p-1.5 transition-colors ${
                    contextPanelOpen
                      ? 'bg-[color-mix(in_srgb,var(--e3)_12%,var(--card))] text-[var(--e3)]'
                      : 'text-[var(--mute)] hover:bg-[var(--bg)] hover:text-[var(--ink)]'
                  }`}
                >
                  {contextPanelOpen ? (
                    <PanelRightClose className="h-4 w-4" aria-hidden="true" />
                  ) : (
                    <PanelRightOpen className="h-4 w-4" aria-hidden="true" />
                  )}
                </button>
              </div>
            </header>

            {modelUnavailableNotice && (
              <div className="flex items-center justify-between gap-2 border-b border-[color-mix(in_srgb,#d97706_32%,var(--line))] bg-[color-mix(in_srgb,#d97706_7%,var(--card))] px-4 py-2 text-[12px] text-[var(--ink)]">
                <div className="flex items-center gap-2">
                  <AlertCircle className="h-3.5 w-3.5 shrink-0 text-[#d97706]" aria-hidden="true" />
                  <span>{modelUnavailableNotice}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setModelUnavailableNotice(null)}
                  aria-label="Dismiss notice"
                  className="cursor-pointer text-[var(--mute)] hover:text-[var(--ink)]"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            )}

            {/* Conversation Messages */}
            <div className="min-h-0 flex-1 overflow-y-auto px-4 py-6 sm:px-6">
              <div className="mx-auto flex w-full max-w-[760px] flex-col gap-7">
                {(!activeConversation || activeConversation.messages.length === 0) && (
                  <div className="space-y-6 py-8 sm:py-12">
                    <div className="space-y-2 text-center">
                      <h2 className="text-[22px] font-bold tracking-tight text-[var(--ink)]">
                        What are you studying?
                      </h2>
                      <p className="mx-auto max-w-[480px] text-[13.5px] leading-relaxed text-[var(--mute)]">
                        Ask questions, attach a note or entire subject, or create notes, flashcards,
                        and MCQs directly from one unified composer.
                      </p>
                    </div>

                    {!hasGeminiKey && (
                      <div className="mx-auto flex max-w-[600px] flex-wrap items-center justify-between gap-3 rounded-xl border border-[color-mix(in_srgb,#d97706_38%,var(--line))] bg-[color-mix(in_srgb,#d97706_7%,var(--card))] px-4 py-3 text-[12.5px]">
                        <div className="flex min-w-0 flex-1 items-start gap-2.5">
                          <ShieldAlert
                            className="mt-0.5 h-4 w-4 shrink-0 text-[#d97706]"
                            aria-hidden="true"
                          />
                          <div className="leading-relaxed text-[var(--mute)]">
                            <strong className="text-[var(--ink)]">
                              Connect your Google Gemini API key to chat.
                            </strong>{' '}
                            Your key is stored locally and the website key is never used here.
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => setActiveArea('settings')}
                          className="sd-btn sd-btn-pri shrink-0 rounded-lg px-3 py-1.5 text-[12px] font-semibold"
                        >
                          Open AI Settings
                        </button>
                      </div>
                    )}

                    <div className="mx-auto grid max-w-[600px] gap-2 sm:grid-cols-2">
                      {STARTER_PROMPTS.map((item) => {
                        const Icon = item.icon;
                        return (
                          <button
                            key={item.label}
                            type="button"
                            onClick={() => {
                              setComposer(item.text);
                              composerRef.current?.focus();
                            }}
                            className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-[var(--line)] bg-[var(--card)] px-3.5 py-3 text-left transition-colors hover:border-[var(--e3)]"
                          >
                            <Icon
                              className="mt-0.5 h-4 w-4 shrink-0 text-[var(--e3)]"
                              aria-hidden="true"
                            />
                            <span className="min-w-0">
                              <span className="block text-[12.5px] font-semibold text-[var(--ink)]">
                                {item.label}
                              </span>
                              <span className="mt-0.5 block text-[11.5px] text-[var(--mute)]">
                                {item.text}
                              </span>
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {activeConversation?.messages.map((msg, idx) => {
                  const isUser = msg.role === 'user';
                  const isEditingThis = editingMsgId === msg.id;
                  const isLastStreaming =
                    !isUser && isStreaming && idx === activeConversation.messages.length - 1;
                  return (
                    <div
                      key={msg.id}
                      className={`flex w-full flex-col ${isUser ? 'items-end' : 'items-start'}`}
                    >
                      {isUser ? (
                        <div className="group max-w-[85%] space-y-1">
                          {msg.contextRefs && msg.contextRefs.length > 0 && (
                            <div className="flex flex-wrap justify-end gap-1.5 text-[11px] text-[var(--mute)]">
                              {msg.contextRefs.map((ref) => {
                                const Icon = contextIcon(ref.kind);
                                const prefix =
                                  ref.origin === 'destination'
                                    ? 'Destination: '
                                    : ref.origin === 'auto'
                                      ? 'Auto: '
                                      : '';
                                return (
                                  <span
                                    key={`${ref.kind}:${ref.id}`}
                                    title={
                                      ref.origin === 'destination'
                                        ? 'Target destination subject'
                                        : ref.origin === 'auto'
                                          ? 'Auto-retrieved by StudyWeb'
                                          : 'Attached by user'
                                    }
                                    className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 bg-[color-mix(in_srgb,var(--line)_35%,transparent)]"
                                  >
                                    <Icon className="h-3 w-3 shrink-0" aria-hidden="true" />
                                    <span className="max-w-[180px] truncate">
                                      {prefix}
                                      {ref.title}
                                    </span>
                                  </span>
                                );
                              })}
                            </div>
                          )}

                          {isEditingThis ? (
                            <div className="w-[min(520px,82vw)] space-y-2 rounded-xl border border-[var(--e3)] bg-[var(--card)] p-3">
                              <textarea
                                rows={3}
                                autoFocus
                                value={editingMsgDraft}
                                onChange={(e) => setEditingMsgDraft(e.target.value)}
                                className="w-full resize-none bg-transparent text-[14px] leading-relaxed text-[var(--ink)] focus:outline-none"
                              />
                              <div className="flex justify-end gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingMsgId(null);
                                    setEditingMsgDraft('');
                                  }}
                                  className="sd-btn rounded-lg px-2.5 py-1 text-[12px]"
                                >
                                  Cancel
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleEditAndResend(msg)}
                                  className="sd-btn sd-btn-pri rounded-lg px-3 py-1 text-[12px] font-semibold"
                                >
                                  Save &amp; resend
                                </button>
                              </div>
                            </div>
                          ) : (
                            <>
                              <div className="rounded-2xl rounded-br-sm bg-[color-mix(in_srgb,var(--e3)_13%,var(--card))] px-4 py-2.5 text-[14.5px] leading-relaxed text-[var(--ink)] whitespace-pre-wrap break-words">
                                {msg.content}
                              </div>
                              <div className="flex justify-end opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingMsgId(msg.id);
                                    setEditingMsgDraft(msg.content);
                                  }}
                                  className="inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-[var(--mute)] hover:text-[var(--ink)]"
                                >
                                  <Pencil className="h-3 w-3" aria-hidden="true" />
                                  <span>Edit</span>
                                </button>
                              </div>
                            </>
                          )}
                        </div>
                      ) : (
                        <div className="w-full space-y-2.5">
                          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-[var(--mute)]">
                            <span className="text-[11.5px] font-semibold text-[var(--ink)]">StudyWeb AI</span>
                            {(msg.decisionMeta?.modelLabel || msg.model) && (
                              <span className="font-mono text-[10.5px] opacity-85">
                                · {msg.decisionMeta?.modelLabel || msg.model}
                              </span>
                            )}
                            {msg.decisionMeta?.thinkingLevel && (
                              <span className="opacity-80">
                                · Thinking: {formatThinkingLevelLabel(msg.decisionMeta.thinkingLevel)}
                                {msg.decisionMeta.escalated ? ' (escalated)' : ''}
                              </span>
                            )}
                            {msg.decisionMeta?.reason && (
                              <span className="opacity-75">· {msg.decisionMeta.reason}</span>
                            )}
                            {msg.tokenUsage && msg.tokenUsage.totalTokens > 0 && (
                              <span className="tabular-nums opacity-75">
                                · {msg.tokenUsage.totalTokens.toLocaleString()} tok
                                {msg.tokenUsage.thoughtTokens && msg.tokenUsage.thoughtTokens > 0
                                  ? ` (${msg.tokenUsage.thoughtTokens.toLocaleString()} thought)`
                                  : ''}
                                {msg.tokenUsage.providerCalls && msg.tokenUsage.providerCalls > 1
                                  ? ` · ${msg.tokenUsage.providerCalls} calls`
                                  : ''}
                              </span>
                            )}
                          </div>

                          {msg.coverageNotice && (
                            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[color-mix(in_srgb,var(--line)_85%,transparent)] bg-[var(--card)] px-3 py-2 text-[11.5px] text-[var(--mute)]">
                              <span>{msg.coverageNotice.summary}</span>
                              {msg.coverageNotice.needsStagedReview &&
                                ((msg.coverageNotice.omittedResourceKeys?.length ?? 0) > 0 ||
                                  msg.coverageNotice.omittedTopicNames.length > 0) && (
                                  <button
                                    type="button"
                                    onClick={() => handleContinueStagedTopics(msg.coverageNotice!)}
                                    className="cursor-pointer font-semibold text-[var(--e3)] hover:underline"
                                  >
                                    {(msg.coverageNotice.byType?.flashcard_deck.total ?? 0) > 0 ||
                                    (msg.coverageNotice.byType?.mcq_deck.total ?? 0) > 0
                                      ? 'Review next items'
                                      : 'Review next topics'}
                                  </button>
                                )}
                            </div>
                          )}

                          {msg.agentActivities && msg.agentActivities.length > 0 && (
                            <AgentActivityTrace
                              items={msg.agentActivities}
                              isActive={isLastStreaming}
                            />
                          )}

                          {msg.tokenUsage?.phases && msg.tokenUsage.phases.length > 0 && (
                            <AssistantPhaseTrace
                              phases={msg.tokenUsage.phases}
                              modelSwitches={msg.tokenUsage.modelSwitches}
                              strategy={msg.decisionMeta?.executionStrategy}
                            />
                          )}

                          {msg.content ? (
                            <div className="min-w-0">
                              <AssistantMarkdown content={msg.content} />
                            </div>
                          ) : !msg.error && isLastStreaming ? (
                            <div className="flex items-center gap-2 text-[13px] text-[var(--mute)]">
                              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                              <span>
                                {msg.agentActivities && msg.agentActivities.length > 0
                                  ? `${msg.agentActivities[msg.agentActivities.length - 1].label}…`
                                  : 'Thinking…'}
                              </span>
                            </div>
                          ) : null}

                          {msg.pendingActions && msg.pendingActions.length > 0 && (
                            <div className="space-y-2.5">
                              {msg.pendingActions.map((action) => (
                                <AgentActionCard
                                  key={action.actionId}
                                  action={action}
                                  busy={busyActionId === action.actionId}
                                  onApprove={() => void handleApproveAgentAction(msg.id, action)}
                                  onReject={() => handleRejectAgentAction(msg.id, action.actionId)}
                                />
                              ))}
                            </div>
                          )}

                          {msg.artifacts && msg.artifacts.length > 0 && (
                            <div className="space-y-3">
                              {msg.artifacts.map((artifact) => (
                                <AssistantArtifactPreview
                                  key={artifact.id}
                                  artifact={artifact}
                                  workspace={workspace}
                                  mcqDecks={mcqDecks}
                                  onChange={(next) => handleArtifactChange(msg.id, artifact.id, next)}
                                  onUpdateWorkspace={handleUpdateWorkspace}
                                  onMcqDecksChanged={refreshMcqDecks}
                                />
                              ))}
                            </div>
                          )}

                          {msg.error && (
                            <div className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-[color-mix(in_srgb,#d97706_38%,var(--line))] bg-[color-mix(in_srgb,#d97706_7%,var(--card))] px-3.5 py-2.5 text-[12.5px]">
                              <div className="flex min-w-0 flex-1 items-start gap-2">
                                <AlertCircle
                                  className="mt-0.5 h-4 w-4 shrink-0 text-[#d97706]"
                                  aria-hidden="true"
                                />
                                <div className="leading-relaxed text-[var(--ink)]">
                                  <span>{msg.error}</span>
                                  {msg.errorCode === 'rate_limited' && (
                                    <span className="mt-0.5 block text-[11.5px] text-[var(--mute)]">
                                      Temporary quota limit — this model is still available. Wait a
                                      moment before retrying.
                                    </span>
                                  )}
                                </div>
                              </div>
                              {msg.canResume && msg.agentCheckpoint && !isStreaming ? (
                                <button
                                  type="button"
                                  onClick={() => void handleContinueAgentTurn(msg)}
                                  className="sd-btn sd-btn-pri gap-1 rounded-lg px-2.5 py-1 text-[11.5px] font-semibold"
                                >
                                  <span>Continue</span>
                                </button>
                              ) : msg.errorCode === 'user_api_not_connected' ||
                              msg.errorCode === 'user_api_invalid' ||
                              msg.errorCode === 'invalid_model' ? (
                                <button
                                  type="button"
                                  onClick={() => {
                                    if (msg.errorCode === 'invalid_model') {
                                      void refreshModels();
                                    }
                                    setActiveArea('settings');
                                  }}
                                  className="sd-btn rounded-lg px-2.5 py-1 text-[11.5px]"
                                >
                                  {msg.errorCode === 'invalid_model'
                                    ? 'Choose available model'
                                    : 'AI Settings'}
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => handleRegenerate(msg)}
                                  className="sd-btn gap-1 rounded-lg px-2.5 py-1 text-[11.5px]"
                                >
                                  <RotateCcw className="h-3 w-3" aria-hidden="true" />
                                  <span>Retry</span>
                                </button>
                              )}
                            </div>
                          )}

                          {(msg.content ||
                            (msg.artifacts && msg.artifacts.length > 0) ||
                            (msg.canResume && msg.agentCheckpoint)) &&
                            !isStreaming && (
                              <div className="flex items-center gap-1">
                                {msg.canResume && msg.agentCheckpoint && !msg.error && (
                                  <button
                                    type="button"
                                    onClick={() => void handleContinueAgentTurn(msg)}
                                    className="sd-btn sd-btn-pri mr-1 gap-1 rounded-md px-2.5 py-1 text-[11.5px] font-semibold"
                                  >
                                    <span>Continue</span>
                                  </button>
                                )}
                                {msg.content && (
                                  <button
                                    type="button"
                                    onClick={() => void handleCopy(msg.id, msg.content)}
                                    className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-1 text-[11.5px] text-[var(--mute)] hover:bg-[var(--card)] hover:text-[var(--ink)]"
                                  >
                                    {copiedMsgId === msg.id ? (
                                      <>
                                        <Check className="h-3 w-3 text-[var(--ok)]" aria-hidden="true" />
                                        <span>Copied</span>
                                      </>
                                    ) : (
                                      <>
                                        <Copy className="h-3 w-3" aria-hidden="true" />
                                        <span>Copy</span>
                                      </>
                                    )}
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => handleRegenerate(msg)}
                                  className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-1 text-[11.5px] text-[var(--mute)] hover:bg-[var(--card)] hover:text-[var(--ink)]"
                                >
                                  <RotateCcw className="h-3 w-3" aria-hidden="true" />
                                  <span>Regenerate</span>
                                </button>
                              </div>
                            )}
                        </div>
                      )}
                    </div>
                  );
                })}
                <div ref={messagesEndRef} />
              </div>
            </div>

            {/* Unified Single Composer */}
            <div className="shrink-0 border-t border-[color-mix(in_srgb,var(--line)_72%,transparent)] bg-[var(--card)] px-3 py-3 sm:px-6">
              <div className="mx-auto w-full max-w-[760px]">
                {attachedRefs.length > 0 && (
                  <div className="mb-2 flex flex-wrap items-center gap-1.5">
                    {attachedRefs.map((ref) => {
                      const Icon = contextIcon(ref.kind);
                      const parentSubj =
                        ref.kind !== 'subject'
                          ? findCoveringSubjectRef(attachedRefs, ref.subjectId)
                          : undefined;
                      const label =
                        ref.kind === 'subject'
                          ? `Subject: ${ref.title}`
                          : ref.kind === 'section' && ref.resourceKeys
                            ? `${ref.title} (${ref.resourceKeys.length})`
                            : ref.title;
                      return (
                        <span
                          key={`${ref.kind}:${ref.id}`}
                          title={
                            parentSubj
                              ? `Already included via ${parentSubj.title} — deduplicated automatically`
                              : ref.subjectName
                          }
                          className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[11.5px] ${
                            parentSubj
                              ? 'border-[color-mix(in_srgb,var(--line)_70%,transparent)] bg-[var(--bg)] text-[var(--mute)]'
                              : 'border-[var(--line)] bg-[var(--bg)] text-[var(--ink)]'
                          }`}
                        >
                          <Icon className="h-3 w-3 shrink-0 text-[var(--e3)]" aria-hidden="true" />
                          <span className="max-w-[200px] truncate">{label}</span>
                          {parentSubj && (
                            <span className="text-[10px] opacity-80">via {parentSubj.title}</span>
                          )}
                          <button
                            type="button"
                            onClick={() => handleToggleRef(ref)}
                            aria-label={`Remove ${ref.title}`}
                            className="cursor-pointer rounded text-[var(--mute)] hover:text-[var(--ink)]"
                          >
                            <X className="h-3 w-3" aria-hidden="true" />
                          </button>
                        </span>
                      );
                    })}
                    {attachedRefs.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setAttachedRefs([])}
                        className="cursor-pointer rounded-md px-1.5 py-1 text-[11px] font-medium text-[var(--mute)] hover:text-[var(--ink)]"
                      >
                        Clear all
                      </button>
                    )}
                  </div>
                )}

                <div className="relative flex flex-col rounded-2xl border border-[var(--line)] bg-[var(--bg)] p-2 transition-colors focus-within:border-[var(--e3)]">
                  <textarea
                    ref={composerRef}
                    rows={1}
                    value={composer}
                    onChange={(e) => setComposer(e.target.value)}
                    onKeyDown={handleComposerKeyDown}
                    disabled={!hasGeminiKey}
                    placeholder={
                      hasGeminiKey
                        ? 'Ask a question, attach a note or subject, or request notes / flashcards / MCQs…'
                        : 'Connect your Google Gemini API key in AI Settings to start chatting'
                    }
                    aria-label="Message prompt"
                    className="max-h-[180px] min-h-[40px] w-full resize-none bg-transparent px-2 py-1.5 text-[14px] leading-relaxed text-[var(--ink)] placeholder:text-[var(--mute)] focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
                  />

                  <div className="mt-1 flex flex-wrap items-center justify-between gap-2 px-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {/* Attachment / Context Popover */}
                      <div className="relative" ref={attachMenuRef}>
                        <button
                          type="button"
                          onClick={() => setAttachMenuOpen((v) => !v)}
                          aria-expanded={attachMenuOpen}
                          className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-2 py-1 text-[12px] font-medium text-[var(--mute)] hover:bg-[var(--card)] hover:text-[var(--ink)]"
                        >
                          <Paperclip className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>
                            {attachedRefs.length > 0
                              ? `${attachedRefs.length} attached`
                              : suggestedRefs.length > 0
                                ? `${suggestedRefs.length} matched`
                                : 'Context'}
                          </span>
                        </button>

                        {attachMenuOpen && (
                          <div className="absolute bottom-[calc(100%+8px)] left-0 z-40 w-[340px] max-w-[92vw] overflow-hidden rounded-xl border border-[var(--line)] bg-[var(--card)] shadow-xl">
                            <div className="p-2.5">
                              <HierarchicalContextPicker
                                workspace={workspace}
                                mcqDecks={mcqDecks}
                                contextIndex={contextIndex}
                                hierarchy={resourceHierarchy}
                                attachedRefs={attachedRefs}
                                onToggleRef={handleToggleRef}
                                variant="compact"
                              />
                            </div>
                            <div className="flex items-center justify-between border-t border-[color-mix(in_srgb,var(--line)_70%,transparent)] px-3 py-1.5 text-[11px] text-[var(--mute)]">
                              <span>Zero API calls</span>
                              <button
                                type="button"
                                onClick={() => {
                                  setAttachMenuOpen(false);
                                  setContextPanelOpen(true);
                                }}
                                className="cursor-pointer font-medium text-[var(--e3)] hover:underline"
                              >
                                Open full panel
                              </button>
                            </div>
                          </div>
                        )}
                      </div>

                      {/* Unified Output Selector (Auto default) */}
                      <select
                        value={artifactMode}
                        onChange={(e) => setArtifactMode(e.target.value as AssistantArtifactMode)}
                        aria-label="Output mode"
                        title={
                          OUTPUT_MODE_OPTIONS.find((o) => o.value === artifactMode)?.hint || ''
                        }
                        className="cursor-pointer rounded-lg border border-[var(--line)] bg-[var(--card)] px-2 py-1 text-[11.5px] font-medium text-[var(--ink)] focus:border-[var(--e3)] focus:outline-none"
                      >
                        {OUTPUT_MODE_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </div>

                    {isStreaming ? (
                      <button
                        type="button"
                        onClick={() => abortRef.current?.abort()}
                        className="sd-btn gap-1.5 rounded-xl px-3 py-1.5 text-[12.5px] font-semibold text-[var(--bad)]"
                      >
                        <Square className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                        <span>Stop</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void sendPrompt(composer)}
                        disabled={
                          !hasGeminiKey ||
                          !composer.trim() ||
                          !previewOrchestration.selectedModelId ||
                          previewOrchestration.modelSelectionSource === 'none_compatible'
                        }
                        className="sd-btn sd-btn-pri gap-1.5 rounded-xl px-3.5 py-1.5 text-[12.5px] font-semibold disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        <SendHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Send</span>
                      </button>
                    )}
                  </div>
                </div>

                <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 px-1 text-[11px] text-[var(--mute)]">
                  <span>
                    {draftContextPreview?.coverage.needsStagedReview
                      ? draftContextPreview.coverage.summary
                      : 'Enter to send · Shift+Enter for new line'}
                  </span>
                  <span>
                    {composer.trim() || attachedRefs.length > 0
                      ? `Est. ~${estimatedDraftInputTokens.total.toLocaleString()} input tok`
                      : hasGeminiKey && previewOrchestration.selectedModelId
                        ? previewOrchestration.selectedModelLabel
                        : 'Gemini BYOK only'}
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* Optional Collapsible Study Context & Manual Draft Drawer */}
          {contextPanelOpen && (
            <div className="fixed inset-y-0 right-0 z-40 flex sm:static sm:z-auto">
              <AssistantContextPanel
                workspace={workspace}
                mcqDecks={mcqDecks}
                contextIndex={contextIndex}
                hierarchy={resourceHierarchy}
                attachedRefs={attachedRefs}
                suggestedRefs={suggestedRefs}
                onToggleRef={handleToggleRef}
                onClearRefs={() => setAttachedRefs([])}
                onInsertArtifact={handleInsertArtifact}
                onInsertPrompt={(text) => {
                  setComposer(text);
                  composerRef.current?.focus();
                }}
                onClose={() => setContextPanelOpen(false)}
              />
            </div>
          )}
        </>
      )}
    </div>
  );
}
