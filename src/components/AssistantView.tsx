import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  Check,
  ChevronDown,
  Copy,
  Layers,
  ListChecks,
  Loader2,
  MessageSquarePlus,
  PanelRightClose,
  PanelRightOpen,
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
  AssistantMessage,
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
  FALLBACK_GEMINI_MODELS,
  fetchAvailableGeminiModelsClient,
  fetchServerAssistantUsage,
  ServerAssistantUsageSnapshot,
  streamAssistantChat,
  testGeminiConnection,
} from '../lib/assistantProviderClient';
import { AssistantArtifactMode } from '../lib/assistantArtifactSchema';
import {
  AssistantUsageLimits,
  AssistantUsageState,
  loadAssistantUsage,
  recordAssistantAttempt,
  recordAssistantError,
  recordAssistantUsage,
  saveAssistantUsage,
  updateAssistantLimits,
} from '../lib/assistantUsageStore';
import {
  artifactFromStructuredPayload,
  buildStudyWebContextCatalog,
  retrieveRelevantContext,
} from '../lib/studywebAssistantTools';
import { saveByokConfig, useByokConfig } from '../lib/byokStore';
import { CloudQuizDeck, loadCloudDecks, readCachedCloudDecks } from '../lib/liveQuizCloud';
import { AssistantMarkdown } from './assistant/AssistantMarkdown';
import { AssistantArtifactPreview } from './assistant/AssistantArtifactPreview';
import { AssistantContextPanel } from './assistant/AssistantContextPanel';
import { AssistantSettingsView } from './assistant/AssistantSettingsView';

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
}

const PREFS_STORAGE_PREFIX = 'studyweb_assistant_prefs_v1:';
const MAX_HISTORY_MESSAGES = 36;
const MAX_ATTACHED_ITEMS = 6;

const STARTER_PROMPTS = [
  {
    label: 'Create revision notes',
    text: 'Create revision notes on electromagnetic induction.',
    icon: BookOpen,
  },
  {
    label: 'Make flashcards from notes',
    text: 'Make 15 flashcards from my current Biology notes.',
    icon: Layers,
  },
  {
    label: 'Generate difficult MCQs',
    text: 'Generate difficult MCQs on this topic with explanations.',
    icon: ListChecks,
  },
  {
    label: 'Explain weak areas',
    text: 'Explain the concepts behind the questions I got wrong.',
    icon: Sparkles,
  },
];

function loadPreferences(uid?: string | null): AssistantPreferences {
  try {
    const raw = globalThis.localStorage?.getItem(`${PREFS_STORAGE_PREFIX}${uid || 'guest'}`);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<AssistantPreferences>;
      const mode: AssistantArtifactMode =
        parsed.defaultArtifactMode === 'note' ||
        parsed.defaultArtifactMode === 'flashcards' ||
        parsed.defaultArtifactMode === 'mcq'
          ? parsed.defaultArtifactMode
          : 'none';
      const model =
        typeof parsed.defaultModel === 'string' && parsed.defaultModel.trim()
          ? parsed.defaultModel.trim()
          : 'gemini-helium';
      return { defaultModel: model, defaultArtifactMode: mode };
    }
  } catch {
    // ignore storage failures
  }
  return { defaultModel: 'gemini-helium', defaultArtifactMode: 'none' };
}

function savePreferences(prefs: AssistantPreferences, uid?: string | null): void {
  try {
    globalThis.localStorage?.setItem(`${PREFS_STORAGE_PREFIX}${uid || 'guest'}`, JSON.stringify(prefs));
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

  // Optional collapsible context & manual draft drawer
  const [contextPanelOpen, setContextPanelOpen] = useState(false);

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

  // Dynamic Gemini models & availability
  const [models, setModels] = useState<AssistantModelOption[]>(FALLBACK_GEMINI_MODELS);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsError, setModelsError] = useState<string | undefined>(undefined);
  const [modelsCheckedAt, setModelsCheckedAt] = useState<string | null>(null);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [selectedModel, setSelectedModel] = useState<string>(() => prefs.defaultModel);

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

  const abortRef = useRef<AbortController | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const modelMenuRef = useRef<HTMLDivElement | null>(null);

  // Close model menu on outside click or Escape
  useEffect(() => {
    if (!modelMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (modelMenuRef.current && !modelMenuRef.current.contains(e.target as Node)) {
        setModelMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setModelMenuOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [modelMenuOpen]);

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
  }, [uid]);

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
    setContextPanelOpen(true);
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
      setModels(FALLBACK_GEMINI_MODELS);
      setModelsError(undefined);
      setModelsCheckedAt(null);
      return;
    }
    setModelsLoading(true);
    setModelsError(undefined);
    try {
      const data = await fetchAvailableGeminiModelsClient({
        apiKey: byokConfig.apiKey,
        preferredModel: selectedModel || prefs.defaultModel,
      });
      setModels(data.models);
      setModelsCheckedAt(data.checkedAt);
      if (data.defaultModel) {
        const currentAvailable = data.models.some(
          (m) => m.id === selectedModel && m.available
        );
        if (!currentAvailable) {
          setSelectedModel(data.defaultModel);
        }
      }
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Unable to check Gemini model availability.';
      setModelsError(message);
    } finally {
      setModelsLoading(false);
    }
  }, [byokConfig?.apiKey, hasGeminiKey, prefs.defaultModel, selectedModel]);

  const handleTestConnection = useCallback(
    async (apiKey: string, preferredModel?: string) => {
      setConnectionTesting(true);
      setConnectionFeedback(null);
      setModelsError(undefined);
      try {
        const res = await testGeminiConnection({ apiKey, preferredModel });
        setModels(res.models);
        setModelsCheckedAt(res.checkedAt);
        const verifiedModel = res.verifiedModel || res.defaultModel || 'gemini-helium';
        saveByokConfig({
          provider: 'gemini',
          apiKey: apiKey.trim(),
          model: verifiedModel,
          verifiedModel,
        });
        setSelectedModel(verifiedModel);
        setPrefs((p) => ({ ...p, defaultModel: verifiedModel }));
        setConnectionFeedback({
          ok: true,
          message:
            res.message ||
            `Connected and verified with ${verifiedModel}. Available models updated below.`,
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
    []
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

  // Automatically probe model availability when a user connects a Gemini key
  const lastProbedKeyRef = useRef<string>('');
  useEffect(() => {
    const key = hasGeminiKey && byokConfig?.apiKey ? byokConfig.apiKey.trim() : '';
    if (!key) {
      lastProbedKeyRef.current = '';
      setModels(FALLBACK_GEMINI_MODELS);
      setModelsCheckedAt(null);
      setModelsError(undefined);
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

  // Auto-expanding text-only composer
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

  const contextCatalog = useMemo(
    () => buildStudyWebContextCatalog(workspace, mcqDecks),
    [workspace, mcqDecks]
  );

  const suggestedRefs = useMemo(
    () => retrieveRelevantContext(contextCatalog, composer, 3),
    [contextCatalog, composer]
  );

  const currentModelMeta = useMemo(
    () =>
      models.find((m) => m.id === selectedModel) ??
      models.find((m) => m.available) ??
      models[0] ??
      FALLBACK_GEMINI_MODELS[0],
    [models, selectedModel]
  );

  useEffect(() => {
    if (activeArea === 'chat') {
      messagesEndRef.current?.scrollIntoView({ behavior: isStreaming ? 'auto' : 'smooth' });
    }
  }, [activeArea, activeConversation?.messages.length, isStreaming]);

  const handleUpdateWorkspace = useCallback(
    (updater: (prev: WorkspaceData) => WorkspaceData) => {
      if (onUpdateWorkspace) onUpdateWorkspace(updater);
    },
    [onUpdateWorkspace]
  );

  const handleToggleRef = useCallback((ref: AssistantContextRef) => {
    setAttachedRefs((prev) => {
      const exists = prev.some((r) => r.kind === ref.kind && r.id === ref.id);
      if (exists) return prev.filter((r) => !(r.kind === ref.kind && r.id === ref.id));
      if (prev.length >= MAX_ATTACHED_ITEMS) return prev;
      return [...prev, ref];
    });
  }, []);

  const handleNewChat = () => {
    if (isStreaming) abortRef.current?.abort();
    const chat = createConversation('gemini', selectedModel || prefs.defaultModel);
    setConversations((prev) => [chat, ...prev]);
    setActiveId(chat.id);
    setActiveArea('chat');
    setAttachedRefs([]);
    setEditingMsgId(null);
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
        const fresh = createConversation('gemini', selectedModel || prefs.defaultModel);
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
    [activeId, conversations, prefs.defaultModel, selectedModel]
  );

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
    const modelId = currentModelMeta?.id || selectedModel || 'gemini-helium';

    if (!chatId || !base.some((c) => c.id === chatId)) {
      const fresh = createConversation('gemini', modelId);
      base = [fresh, ...base];
      chatId = fresh.id;
      setActiveId(fresh.id);
    }

    const explicitRefs = opts?.contextOverride ?? attachedRefs;
    const autoRefs =
      explicitRefs.length > 0 ? explicitRefs : retrieveRelevantContext(contextCatalog, cleanPrompt, 3);

    const userMsg: AssistantMessage = {
      id: makeAssistantId('usr'),
      role: 'user',
      content: cleanPrompt,
      createdAt: Date.now(),
      ...(autoRefs.length > 0 ? { contextRefs: autoRefs } : {}),
    };

    const assistantMsgId = makeAssistantId('asst');
    const placeholder: AssistantMessage = {
      id: assistantMsgId,
      role: 'assistant',
      content: '',
      createdAt: Date.now(),
      provider: 'gemini',
      model: modelId,
    };

    const existingMsgs = base.find((c) => c.id === chatId)?.messages ?? [];
    const nextList = appendMessageToConversation(
      appendMessageToConversation(base, chatId, userMsg, true),
      chatId,
      placeholder,
      false
    ).map((c) => (c.id === chatId ? { ...c, provider: 'gemini', model: modelId } : c));

    setConversations(nextList);
    setComposer('');
    if (!opts?.contextOverride) setAttachedRefs([]);
    setIsStreaming(true);

    const historyPayload = [...existingMsgs, userMsg]
      .filter((m) => !m.error && m.content.trim().length > 0)
      .slice(-MAX_HISTORY_MESSAGES)
      .map((m) => ({
        role: m.role,
        content:
          m.role === 'user' && m.contextRefs && m.contextRefs.length > 0
            ? `${m.content}\n\n[Relevant StudyWeb context]\n${m.contextRefs
                .map((r) => `--- ${r.kind} | ${r.subjectName}: ${r.title} ---\n${r.excerpt}`)
                .join('\n\n')}`
            : m.content,
      }));

    const controller = new AbortController();
    abortRef.current = controller;
    setUsage((prev) => recordAssistantAttempt(prev, { provider: 'gemini' }));

    try {
      await streamAssistantChat({
        provider: 'gemini',
        model: modelId,
        messages: historyPayload,
        instructions:
          'You are StudyWeb AI, a clear academic study assistant. Format responses with clean Markdown, tables, syntax-highlighted code blocks, and KaTeX math.',
        artifactMode,
        userApi: {
          provider: 'gemini',
          apiKey: byokConfig.apiKey,
          model: modelId,
          ...(byokConfig.verifiedModel ? { verifiedModel: byokConfig.verifiedModel } : {}),
        },
        signal: controller.signal,
        onDelta: (delta) => {
          setConversations((prev) =>
            updateMessageInConversation(prev, chatId!, assistantMsgId, (m) => ({
              ...m,
              content: m.content + delta,
            }))
          );
        },
        onArtifact: (validatedPayload) => {
          const defaultSubj = workspace.subjects?.[0];
          const artifact = artifactFromStructuredPayload(validatedPayload, {
            subjectId: defaultSubj?.id,
            subjectName: defaultSubj?.name,
          });
          setConversations((prev) =>
            updateMessageInConversation(prev, chatId!, assistantMsgId, (m) => ({
              ...m,
              artifacts: [...(m.artifacts || []), artifact],
            }))
          );
        },
        onUsage: (u) => {
          const modelPricing = models.find((m) => m.id === u.model) ?? null;
          setUsage((prev) =>
            recordAssistantUsage(prev, {
              provider: 'gemini',
              inputTokens: u.inputTokens,
              outputTokens: u.outputTokens,
              totalTokens: u.totalTokens,
              pricing: modelPricing,
              rateLimit: u.rateLimit,
              countAttempt: false,
            })
          );
        },
      });
      void refreshServerUsage();
    } catch (err) {
      const code = err instanceof AssistantProviderError ? err.code : 'provider_error';
      const message =
        err instanceof Error ? err.message : 'Unable to complete the assistant request.';
      setUsage((prev) =>
        recordAssistantError(prev, {
          provider: 'gemini',
          code,
          message,
          aborted: code === 'aborted',
          countAttempt: false,
        })
      );
      setConversations((prev) =>
        updateMessageInConversation(prev, chatId!, assistantMsgId, (m) => ({
          ...m,
          error:
            code === 'aborted'
              ? m.content
                ? 'Response stopped — partial output kept.'
                : 'Response stopped before completion.'
              : code === 'stream_interrupted' && m.content
                ? 'Stream ended unexpectedly — partial output kept.'
                : message,
          errorCode: code,
        }))
      );
      void refreshServerUsage();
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

  return (
    <div className="flex h-full min-h-0 w-full overflow-hidden bg-[var(--bg)] text-[var(--ink)]">
      {/* Main Area 1: Chat Sidebar */}
      {sidebarOpen && (
        <aside className="flex w-[264px] shrink-0 flex-col border-r border-[var(--line)] bg-[var(--card)]">
          <div className="flex flex-col gap-2.5 border-b border-[color-mix(in_srgb,var(--line)_72%,transparent)] p-3">
            <button
              type="button"
              onClick={handleNewChat}
              className="sd-btn sd-btn-pri w-full justify-center gap-2 rounded-xl py-2 text-[13px] font-semibold"
            >
              <MessageSquarePlus className="h-4 w-4" aria-hidden="true" />
              <span>New conversation</span>
            </button>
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
                <div key={group.label} className="space-y-1">
                  <div className="px-2 text-[11px] font-semibold uppercase tracking-wider text-[var(--mute)]">
                    {group.label}
                  </div>
                  {group.items.map((chat) => {
                    const isActive = activeArea === 'chat' && chat.id === activeId;
                    const isRenaming = renamingId === chat.id;
                    return (
                      <div
                        key={chat.id}
                        className={`group flex items-center gap-1.5 rounded-xl px-2.5 py-2 transition-colors ${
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
                              setActiveId(chat.id);
                              setActiveArea('chat');
                            }}
                            className="min-w-0 flex-1 cursor-pointer text-left"
                          >
                            <div className="truncate text-[13px] font-medium leading-tight">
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

          <div className="border-t border-[color-mix(in_srgb,var(--line)_72%,transparent)] p-3">
            <button
              type="button"
              onClick={() => setActiveArea((a) => (a === 'settings' ? 'chat' : 'settings'))}
              className={`flex w-full cursor-pointer items-center gap-2.5 rounded-xl border px-3 py-2 text-left transition-colors ${
                activeArea === 'settings'
                  ? 'border-[var(--e3)] bg-[color-mix(in_srgb,var(--e3)_9%,var(--card))]'
                  : 'border-[var(--line)] bg-[var(--bg)] hover:border-[var(--e3)]'
              }`}
            >
              <span
                className="h-2.5 w-2.5 shrink-0 rounded-full"
                style={{ backgroundColor: hasGeminiKey ? 'var(--ok)' : '#d97706' }}
                aria-hidden="true"
              />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[12px] font-semibold text-[var(--ink)]">
                  AI Settings
                </span>
                <span className="block truncate text-[11px] text-[var(--mute)]">
                  {hasGeminiKey ? 'Gemini connected' : 'No Gemini key connected'}
                </span>
              </span>
              <Settings className="h-3.5 w-3.5 shrink-0 text-[var(--mute)]" aria-hidden="true" />
            </button>
          </div>
        </aside>
      )}

      {/* Main Area 3: Dedicated AI Settings View */}
      {activeArea === 'settings' ? (
        <AssistantSettingsView
          byokConfig={byokConfig}
          hasGeminiKey={hasGeminiKey}
          hasOtherProviderKey={hasOtherProviderKey}
          models={models}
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
          onTestConnection={handleTestConnection}
          onRefreshModels={refreshModels}
          onRefreshUsage={() => void refreshServerUsage()}
          onUpdateLimits={handleUpdateLimits}
          onChangeDefaultModel={(modelId) => {
            setPrefs((p) => ({ ...p, defaultModel: modelId }));
            setSelectedModel(modelId);
          }}
          onChangeDefaultArtifactMode={(mode) => {
            setPrefs((p) => ({ ...p, defaultArtifactMode: mode }));
            setArtifactMode(mode);
          }}
          onBackToChat={() => setActiveArea('chat')}
        />
      ) : (
        /* Main Area 2: Clean Chat Interface */
        <>
          <div className="flex min-w-0 flex-1 flex-col bg-[var(--bg)]">
            <header className="flex h-13 shrink-0 items-center justify-between gap-2 border-b border-[color-mix(in_srgb,var(--line)_75%,transparent)] bg-[var(--card)] px-4">
              <div className="flex min-w-0 items-center gap-2.5">
                {/* Clean Gemini Model Selector Popover */}
                <div className="relative" ref={modelMenuRef}>
                  <button
                    type="button"
                    onClick={() => setModelMenuOpen((v) => !v)}
                    aria-haspopup="listbox"
                    aria-expanded={modelMenuOpen}
                    className="flex cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--line)] bg-[var(--bg)] px-2.5 py-1.5 text-[12.5px] font-medium text-[var(--ink)] transition-colors hover:border-[var(--e3)]"
                  >
                    <Sparkles className="h-3.5 w-3.5 shrink-0 text-[var(--e3)]" aria-hidden="true" />
                    <span className="max-w-[170px] truncate">
                      {currentModelMeta?.label || 'Gemini Helium'}
                    </span>
                    <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--mute)]" aria-hidden="true" />
                  </button>

                  {modelMenuOpen && (
                    <div
                      role="listbox"
                      aria-label="Select Gemini model"
                      className="absolute left-0 top-[calc(100%+6px)] z-40 w-[310px] overflow-hidden rounded-xl border border-[var(--line)] bg-[var(--card)] shadow-xl"
                    >
                      <div className="flex items-center justify-between border-b border-[color-mix(in_srgb,var(--line)_70%,transparent)] px-3 py-2">
                        <span className="text-[11px] font-semibold uppercase tracking-wide text-[var(--mute)]">
                          Google Gemini models
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setModelMenuOpen(false);
                            setActiveArea('settings');
                          }}
                          className="cursor-pointer text-[11px] font-medium text-[var(--e3)] hover:underline"
                        >
                          Manage key
                        </button>
                      </div>
                      <div className="max-h-[320px] overflow-y-auto p-1.5">
                        {models.map((m) => {
                          const isSelected = m.id === currentModelMeta?.id;
                          const isDisabled = hasGeminiKey && !m.available;
                          return (
                            <button
                              key={m.id}
                              type="button"
                              role="option"
                              aria-selected={isSelected}
                              disabled={isDisabled}
                              onClick={() => {
                                setSelectedModel(m.id);
                                setModelMenuOpen(false);
                              }}
                              className={`flex w-full items-start gap-2 rounded-lg px-2.5 py-2 text-left transition-colors ${
                                isSelected
                                  ? 'bg-[color-mix(in_srgb,var(--e3)_12%,var(--card))]'
                                  : isDisabled
                                    ? 'cursor-not-allowed opacity-55'
                                    : 'cursor-pointer hover:bg-[var(--bg)]'
                              }`}
                            >
                              <span className="min-w-0 flex-1 space-y-0.5">
                                <span className="flex items-center justify-between gap-2">
                                  <span className="truncate text-[12.5px] font-semibold text-[var(--ink)]">
                                    {m.label}
                                  </span>
                                  {isDisabled ? (
                                    <span className="shrink-0 text-[10.5px] font-medium text-[#b45309] dark:text-[#f59e0b]">
                                      Unavailable
                                    </span>
                                  ) : isSelected ? (
                                    <Check className="h-3.5 w-3.5 shrink-0 text-[var(--e3)]" aria-hidden="true" />
                                  ) : null}
                                </span>
                                <span className="block text-[11px] leading-snug text-[var(--mute)]">
                                  {m.description}
                                </span>
                                <span className="flex flex-wrap items-center gap-x-2.5 pt-0.5 text-[10.5px] text-[var(--mute)]">
                                  <span className="inline-flex items-center gap-0.5">
                                    <Zap className="h-2.5 w-2.5" aria-hidden="true" />
                                    {speedBadge(m.speed)}
                                  </span>
                                  <span>{reasoningBadge(m.reasoning)} reasoning</span>
                                  {m.supportsStructuredOutput && <span>Structured</span>}
                                </span>
                              </span>
                            </button>
                          );
                        })}
                      </div>
                      {!hasGeminiKey && (
                        <div className="border-t border-[color-mix(in_srgb,var(--line)_70%,transparent)] bg-[var(--bg)] px-3 py-2 text-[11px] text-[var(--mute)]">
                          Connect your Gemini API key in AI Settings to verify availability.
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {activeConversation && activeConversation.title !== 'New conversation' && (
                  <h1 className="hidden truncate text-[13.5px] font-medium text-[var(--mute)] sm:block">
                    {activeConversation.title}
                  </h1>
                )}
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setActiveArea('settings')}
                  className="sd-btn gap-1.5 rounded-lg px-2.5 py-1.5 text-[12px] font-medium"
                >
                  <Settings className="h-3.5 w-3.5 text-[var(--mute)]" aria-hidden="true" />
                  <span className="hidden sm:inline">Settings</span>
                </button>
                <button
                  type="button"
                  onClick={() => setContextPanelOpen((v) => !v)}
                  aria-label={contextPanelOpen ? 'Close study context panel' : 'Open study context panel'}
                  className={`sd-btn gap-1.5 rounded-lg px-2.5 py-1.5 text-[12px] font-medium ${
                    contextPanelOpen ? 'border-[var(--e3)] text-[var(--e3)]' : ''
                  }`}
                >
                  {contextPanelOpen ? (
                    <PanelRightClose className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : (
                    <PanelRightOpen className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  <span className="hidden md:inline">Context</span>
                </button>
              </div>
            </header>

            {/* Messages */}
            <div className="min-h-0 flex-1 overflow-y-auto px-4 py-6 sm:px-6">
              <div className="mx-auto flex w-full max-w-[780px] flex-col gap-6">
                {(!activeConversation || activeConversation.messages.length === 0) && (
                  <div className="space-y-6 py-6 sm:py-10">
                    <div className="space-y-2 text-center">
                      <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-2xl bg-[color-mix(in_srgb,var(--e3)_13%,var(--card))] text-[var(--e3)]">
                        <Sparkles className="h-5 w-5" aria-hidden="true" />
                      </div>
                      <h2 className="text-[22px] font-bold tracking-tight text-[var(--ink)]">
                        StudyWeb AI Workspace
                      </h2>
                      <p className="mx-auto max-w-[520px] text-[13.5px] leading-relaxed text-[var(--mute)]">
                        Powered by your connected Google Gemini API key. Generate structured notes,
                        flashcards, and MCQs right alongside your StudyWeb materials.
                      </p>
                    </div>

                    {!hasGeminiKey && (
                      <div className="mx-auto flex max-w-[640px] flex-wrap items-center justify-between gap-3 rounded-xl border border-[color-mix(in_srgb,#d97706_38%,var(--line))] bg-[color-mix(in_srgb,#d97706_7%,var(--card))] px-4 py-3 text-[12.5px]">
                        <div className="flex min-w-0 flex-1 items-start gap-2.5">
                          <ShieldAlert
                            className="mt-0.5 h-4 w-4 shrink-0 text-[#d97706]"
                            aria-hidden="true"
                          />
                          <div className="leading-relaxed text-[var(--mute)]">
                            <strong className="text-[var(--ink)]">
                              Connect your Google Gemini API key to start chatting.
                            </strong>{' '}
                            The website&apos;s API key is never used here. You can still attach
                            StudyWeb context and create manual previews via the Context panel.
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

                    <div className="mx-auto grid max-w-[640px] gap-2.5 sm:grid-cols-2">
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
                            className="flex cursor-pointer items-start gap-3 rounded-xl border border-[var(--line)] bg-[var(--card)] p-3.5 text-left transition-colors hover:border-[var(--e3)]"
                          >
                            <Icon
                              className="mt-0.5 h-4 w-4 shrink-0 text-[var(--e3)]"
                              aria-hidden="true"
                            />
                            <span className="min-w-0">
                              <span className="block text-[13px] font-semibold text-[var(--ink)]">
                                {item.label}
                              </span>
                              <span className="mt-0.5 block text-[12px] text-[var(--mute)]">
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
                  return (
                    <div
                      key={msg.id}
                      className={`flex w-full flex-col ${isUser ? 'items-end' : 'items-start'}`}
                    >
                      {isUser ? (
                        <div className="group max-w-[86%] space-y-1.5">
                          {msg.contextRefs && msg.contextRefs.length > 0 && (
                            <div className="flex flex-wrap justify-end gap-1.5">
                              {msg.contextRefs.map((ref) => (
                                <span
                                  key={`${ref.kind}:${ref.id}`}
                                  className="inline-flex items-center gap-1 rounded-md border border-[var(--line)] bg-[var(--card)] px-2 py-0.5 text-[11px] text-[var(--mute)]"
                                >
                                  {ref.kind === 'note' ? (
                                    <BookOpen className="h-3 w-3 shrink-0" aria-hidden="true" />
                                  ) : ref.kind === 'flashcard_deck' ? (
                                    <Layers className="h-3 w-3 shrink-0" aria-hidden="true" />
                                  ) : (
                                    <ListChecks className="h-3 w-3 shrink-0" aria-hidden="true" />
                                  )}
                                  <span className="max-w-[180px] truncate">{ref.title}</span>
                                </span>
                              ))}
                            </div>
                          )}

                          {isEditingThis ? (
                            <div className="w-[min(540px,82vw)] space-y-2 rounded-2xl border border-[var(--e3)] bg-[var(--card)] p-3">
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
                              <div className="rounded-2xl rounded-br-md border border-[color-mix(in_srgb,var(--e3)_22%,var(--line))] bg-[color-mix(in_srgb,var(--e3)_10%,var(--card))] px-4 py-2.5 text-[14.5px] leading-relaxed text-[var(--ink)] whitespace-pre-wrap break-words">
                                {msg.content}
                              </div>
                              <div className="flex justify-end opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingMsgId(msg.id);
                                    setEditingMsgDraft(msg.content);
                                  }}
                                  className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-[var(--mute)] hover:bg-[var(--card)] hover:text-[var(--ink)]"
                                >
                                  <Pencil className="h-3 w-3" aria-hidden="true" />
                                  <span>Edit &amp; resend</span>
                                </button>
                              </div>
                            </>
                          )}
                        </div>
                      ) : (
                        <div className="w-full space-y-2">
                          <div className="flex items-center gap-2 text-[11.5px] font-medium text-[var(--mute)]">
                            <span className="flex h-5 w-5 items-center justify-center rounded-md bg-[color-mix(in_srgb,var(--e3)_14%,var(--card))] text-[var(--e3)]">
                              <Sparkles className="h-3 w-3" aria-hidden="true" />
                            </span>
                            <span>StudyWeb AI</span>
                            {msg.model && (
                              <span className="font-mono text-[10.5px] opacity-80">{msg.model}</span>
                            )}
                          </div>

                          {msg.content ? (
                            <div className="pl-7">
                              <AssistantMarkdown content={msg.content} />
                            </div>
                          ) : !msg.error && isStreaming && idx === activeConversation.messages.length - 1 ? (
                            <div className="flex items-center gap-2 pl-7 text-[13px] text-[var(--mute)]">
                              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                              <span>Generating…</span>
                            </div>
                          ) : null}

                          {msg.artifacts && msg.artifacts.length > 0 && (
                            <div className="pl-7">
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
                            <div className="ml-7 flex flex-wrap items-start justify-between gap-3 rounded-xl border border-[color-mix(in_srgb,#d97706_38%,var(--line))] bg-[color-mix(in_srgb,#d97706_7%,var(--card))] px-3.5 py-2.5 text-[12.5px]">
                              <div className="flex min-w-0 flex-1 items-start gap-2">
                                <AlertCircle
                                  className="mt-0.5 h-4 w-4 shrink-0 text-[#d97706]"
                                  aria-hidden="true"
                                />
                                <span className="leading-relaxed text-[var(--ink)]">{msg.error}</span>
                              </div>
                              {msg.errorCode === 'user_api_not_connected' ||
                              msg.errorCode === 'user_api_invalid' ||
                              msg.errorCode === 'invalid_model' ? (
                                <button
                                  type="button"
                                  onClick={() => setActiveArea('settings')}
                                  className="sd-btn rounded-lg px-2.5 py-1 text-[11.5px]"
                                >
                                  AI Settings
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

                          {msg.content && !isStreaming && !msg.artifacts?.length && (
                            <div className="flex items-center gap-1 pl-7">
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

            {/* Composer */}
            <div className="shrink-0 border-t border-[color-mix(in_srgb,var(--line)_72%,transparent)] bg-[var(--card)] px-4 py-3 sm:px-6">
              <div className="mx-auto w-full max-w-[780px]">
                {attachedRefs.length > 0 && (
                  <div className="mb-2 flex flex-wrap gap-1.5">
                    {attachedRefs.map((ref) => (
                      <span
                        key={`${ref.kind}:${ref.id}`}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--line)] bg-[var(--bg)] px-2.5 py-1 text-[11.5px] text-[var(--ink)]"
                      >
                        {ref.kind === 'note' ? (
                          <BookOpen className="h-3 w-3 text-[var(--e3)]" aria-hidden="true" />
                        ) : ref.kind === 'flashcard_deck' ? (
                          <Layers className="h-3 w-3 text-[var(--e3)]" aria-hidden="true" />
                        ) : (
                          <ListChecks className="h-3 w-3 text-[var(--e3)]" aria-hidden="true" />
                        )}
                        <span className="max-w-[180px] truncate">{ref.title}</span>
                        <button
                          type="button"
                          onClick={() => handleToggleRef(ref)}
                          aria-label={`Remove ${ref.title}`}
                          className="cursor-pointer rounded text-[var(--mute)] hover:text-[var(--ink)]"
                        >
                          <X className="h-3 w-3" aria-hidden="true" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}

                <div className="flex flex-col rounded-2xl border border-[var(--line)] bg-[var(--bg)] p-2 transition-colors focus-within:border-[var(--e3)]">
                  <textarea
                    ref={composerRef}
                    rows={1}
                    value={composer}
                    onChange={(e) => setComposer(e.target.value)}
                    onKeyDown={handleComposerKeyDown}
                    disabled={!hasGeminiKey}
                    placeholder={
                      hasGeminiKey
                        ? 'Ask about your notes, generate flashcards or MCQs, or revise a topic…'
                        : 'Unavailable — connect your Google Gemini API key in AI Settings'
                    }
                    aria-label="Message prompt"
                    className="max-h-[180px] min-h-[40px] w-full resize-none bg-transparent px-2 py-1.5 text-[14px] leading-relaxed text-[var(--ink)] placeholder:text-[var(--mute)] focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
                  />
                  <div className="mt-1 flex flex-wrap items-center justify-between gap-2 px-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setContextPanelOpen(true)}
                        className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-2 py-1 text-[12px] font-medium text-[var(--mute)] hover:bg-[var(--card)] hover:text-[var(--ink)]"
                      >
                        <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>
                          {attachedRefs.length > 0
                            ? `${attachedRefs.length} context item${attachedRefs.length === 1 ? '' : 's'}`
                            : suggestedRefs.length > 0
                              ? `${suggestedRefs.length} relevant match${suggestedRefs.length === 1 ? '' : 'es'}`
                              : 'Add context'}
                        </span>
                      </button>

                      <select
                        value={artifactMode}
                        onChange={(e) => setArtifactMode(e.target.value as AssistantArtifactMode)}
                        aria-label="Output mode"
                        className="rounded-lg border border-[var(--line)] bg-[var(--card)] px-2 py-1 text-[11.5px] font-medium text-[var(--ink)] focus:border-[var(--e3)] focus:outline-none"
                      >
                        <option value="none">Chat reply</option>
                        <option value="note">Structured note</option>
                        <option value="flashcards">Flashcard set</option>
                        <option value="mcq">MCQ set</option>
                      </select>
                    </div>

                    {isStreaming ? (
                      <button
                        type="button"
                        onClick={() => abortRef.current?.abort()}
                        className="sd-btn gap-1.5 rounded-xl px-3.5 py-1.5 text-[12.5px] font-semibold text-[var(--bad)]"
                      >
                        <Square className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                        <span>Stop</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void sendPrompt(composer)}
                        disabled={!hasGeminiKey || !composer.trim()}
                        className="sd-btn sd-btn-pri gap-1.5 rounded-xl px-3.5 py-1.5 text-[12.5px] font-semibold disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        <SendHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{hasGeminiKey ? 'Send' : 'Unavailable'}</span>
                      </button>
                    )}
                  </div>
                </div>

                <div className="mt-1.5 flex items-center justify-between px-1 text-[11px] text-[var(--mute)]">
                  <span>Enter to send · Shift+Enter for new line</span>
                  <span>
                    {hasGeminiKey
                      ? `Google Gemini · ${currentModelMeta?.label || selectedModel}`
                      : 'No website API key used'}
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* Optional Collapsible StudyWeb Context & Manual Draft Drawer */}
          {contextPanelOpen && (
            <div className="fixed inset-y-0 right-0 z-40 flex sm:static sm:z-auto">
              <AssistantContextPanel
                workspace={workspace}
                catalog={contextCatalog}
                attachedRefs={attachedRefs}
                suggestedRefs={suggestedRefs}
                onToggleRef={handleToggleRef}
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
