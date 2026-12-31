import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertCircle,
  BookOpen,
  Check,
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
  ShieldAlert,
  Sparkles,
  Square,
  Trash2,
  X,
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
  AssistantProviderError,
  AssistantServerStatus,
  fetchAssistantProviderStatus,
  fetchServerAssistantUsage,
  getFallbackProviderCatalog,
  ServerAssistantUsageSnapshot,
  streamAssistantChat,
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
import { useByokConfig } from '../lib/byokStore';
import { CloudQuizDeck, loadCloudDecks, readCachedCloudDecks } from '../lib/liveQuizCloud';
import { AssistantMarkdown } from './assistant/AssistantMarkdown';
import { AssistantArtifactPreview } from './assistant/AssistantArtifactPreview';
import { AssistantContextPanel } from './assistant/AssistantContextPanel';
import { AssistantUsagePanel } from './assistant/AssistantUsagePanel';

interface AssistantViewProps {
  workspace: WorkspaceData;
  uid?: string | null;
  sidebarOpen?: boolean;
  onUpdateWorkspace?: (updater: (prev: WorkspaceData) => WorkspaceData) => void;
}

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

export function AssistantView({
  workspace,
  uid,
  sidebarOpen = true,
  onUpdateWorkspace,
}: AssistantViewProps) {
  const [conversations, setConversations] = useState<AssistantConversation[]>(() =>
    loadConversations(uid)
  );
  const [activeId, setActiveId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  // Right-hand StudyWeb Integration Panel (collapsed by default so it never consumes space permanently)
  const [contextPanelOpen, setContextPanelOpen] = useState(false);
  const [usageModalOpen, setUsageModalOpen] = useState(false);

  // Account-connected BYOK API key (website API key is NEVER used for AI Assistant)
  const byokConfig = useByokConfig();
  const hasUserApi = Boolean(byokConfig && byokConfig.apiKey.trim());
  const mappedProviderId =
    byokConfig?.provider === 'gemini'
      ? 'gemini'
      : byokConfig?.provider === 'grok'
        ? 'custom'
        : byokConfig?.provider === 'openai-compatible'
          ? 'openai'
          : 'gemini';
  const userApiLabel =
    byokConfig?.provider === 'gemini'
      ? 'Gemini (Your API)'
      : byokConfig?.provider === 'grok'
        ? 'Grok (Your API)'
        : byokConfig?.provider === 'openai-compatible'
          ? 'OpenAI-compatible (Your API)'
          : '';
  const userApiModel = byokConfig?.verifiedModel || byokConfig?.model || '';

  // Provider architecture status & usage
  const [serverStatus, setServerStatus] = useState<AssistantServerStatus>(() =>
    getFallbackProviderCatalog()
  );
  const [selectedModel, setSelectedModel] = useState<string>('');
  const [serverUsage, setServerUsage] = useState<ServerAssistantUsageSnapshot | null>(null);
  const [serverUsageError, setServerUsageError] = useState<string | undefined>(undefined);
  const [statusLoading, setStatusLoading] = useState(false);
  const [usage, setUsage] = useState<AssistantUsageState>(() => loadAssistantUsage(uid));

  // Existing MCQ decks from StudyWeb's liveQuizCloud storage
  const [mcqDecks, setMcqDecks] = useState<CloudQuizDeck[]>(() => readCachedCloudDecks());

  // Composer & editing state
  const [composer, setComposer] = useState('');
  const [artifactMode, setArtifactMode] = useState<AssistantArtifactMode>('none');
  const [attachedRefs, setAttachedRefs] = useState<AssistantContextRef[]>([]);
  const [editingMsgId, setEditingMsgId] = useState<string | null>(null);
  const [editingMsgDraft, setEditingMsgDraft] = useState('');
  const [isStreaming, setIsStreaming] = useState(false);
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);

  // Reload conversations & usage when account changes
  useEffect(() => {
    const loadedChats = loadConversations(uid);
    setConversations(loadedChats);
    setActiveId(loadedChats[0]?.id ?? null);
    setUsage(loadAssistantUsage(uid));
  }, [uid]);

  // Persist non-credential conversations locally (never spams Firebase)
  useEffect(() => {
    saveConversations(conversations, uid);
  }, [conversations, uid]);

  useEffect(() => {
    saveAssistantUsage(usage, uid);
  }, [usage, uid]);

  // Keep activeId valid
  useEffect(() => {
    if (!activeId && conversations.length > 0) {
      setActiveId(conversations[0].id);
    } else if (activeId && !conversations.some((c) => c.id === activeId)) {
      setActiveId(conversations[0]?.id ?? null);
    }
  }, [activeId, conversations]);

  // Fetch provider status + server-enforced usage + cached/cloud MCQ decks
  const refreshServerUsage = useCallback(async () => {
    const res = await fetchServerAssistantUsage();
    setServerUsage(res.snapshot);
    setServerUsageError(res.error);
  }, []);

  const refreshProviderStatus = useCallback(async () => {
    setStatusLoading(true);
    try {
      const [{ status }] = await Promise.all([
        fetchAssistantProviderStatus(),
        refreshServerUsage(),
      ]);
      setServerStatus(status);
    } finally {
      setStatusLoading(false);
    }
  }, [refreshServerUsage]);

  const refreshMcqDecks = useCallback(() => {
    loadCloudDecks()
      .then((decks) => setMcqDecks(decks))
      .catch(() => {
        setMcqDecks(readCachedCloudDecks());
      });
  }, []);

  useEffect(() => {
    refreshProviderStatus();
    refreshMcqDecks();
  }, [refreshProviderStatus, refreshMcqDecks, uid]);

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

  const activeProvider = useMemo(
    () => serverStatus.providers.find((p) => p.id === serverStatus.activeProviderId) ?? null,
    [serverStatus]
  );

  // Sync selectedModel when server status arrives
  useEffect(() => {
    if (!activeProvider) return;
    const valid = activeProvider.availableModels.some((m) => m.id === selectedModel);
    if (!valid) {
      setSelectedModel(activeProvider.defaultModel || activeProvider.availableModels[0]?.id || '');
    }
  }, [activeProvider, selectedModel]);

  // Auto-scroll on message changes
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: isStreaming ? 'auto' : 'smooth' });
  }, [activeConversation?.messages.length, isStreaming]);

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
    const chat = createConversation(
      serverStatus.activeProviderId || 'gemini',
      selectedModel || serverStatus.activeModel || ''
    );
    setConversations((prev) => [chat, ...prev]);
    setActiveId(chat.id);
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
        const fresh = createConversation(
          serverStatus.activeProviderId || 'gemini',
          serverStatus.activeModel || ''
        );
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
    },
    [activeId, conversations, serverStatus.activeModel, serverStatus.activeProviderId]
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
    if (!cleanPrompt || isStreaming || !hasUserApi || !byokConfig) return;

    let base = opts?.baseConversations ?? conversations;
    let chatId = opts?.targetChatId ?? activeId;
    const providerId = mappedProviderId;
    const modelId = userApiModel || selectedModel || '';

    if (!chatId || !base.some((c) => c.id === chatId)) {
      const fresh = createConversation(providerId, modelId);
      base = [fresh, ...base];
      chatId = fresh.id;
      setActiveId(fresh.id);
    }

    // Retrieve only relevant StudyWeb material if user didn't explicitly pick context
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
      provider: providerId,
      model: modelId || undefined,
    };

    const existingMsgs = base.find((c) => c.id === chatId)?.messages ?? [];
    const nextList = appendMessageToConversation(
      appendMessageToConversation(base, chatId, userMsg, true),
      chatId,
      placeholder,
      false
    ).map((c) => (c.id === chatId ? { ...c, provider: providerId, model: modelId } : c));

    setConversations(nextList);
    setComposer('');
    if (!opts?.contextOverride) setAttachedRefs([]);
    setIsStreaming(true);

    // Prepare bounded text-only message history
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

    // Count attempt immediately before contacting the server
    setUsage((prev) => recordAssistantAttempt(prev, { provider: providerId }));

    try {
      await streamAssistantChat({
        provider: providerId,
        model: modelId,
        messages: historyPayload,
        instructions:
          'You are StudyWeb AI, a clear academic study assistant. Format responses with clean Markdown, tables, syntax-highlighted code blocks, and KaTeX math.',
        artifactMode,
        userApi: {
          provider: byokConfig.provider,
          apiKey: byokConfig.apiKey,
          ...(byokConfig.baseUrl ? { baseUrl: byokConfig.baseUrl } : {}),
          ...(byokConfig.model ? { model: byokConfig.model } : {}),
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
          const modelPricing = activeProvider?.availableModels.find((m) => m.id === u.model) ?? null;
          setUsage((prev) =>
            recordAssistantUsage(prev, {
              provider: u.provider,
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
      refreshServerUsage();
    } catch (err) {
      const code = err instanceof AssistantProviderError ? err.code : 'provider_error';
      const message =
        err instanceof Error ? err.message : 'Unable to complete the assistant request.';
      setUsage((prev) =>
        recordAssistantError(prev, {
          provider: providerId,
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
      refreshServerUsage();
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
    sendPrompt(editingMsgDraft, {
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
    sendPrompt(prevUser.content, {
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
      sendPrompt(composer);
    }
  };

  return (
    <div className="flex h-full min-h-0 w-full overflow-hidden bg-[var(--bg)] text-[var(--ink)]">
      {/* Area A: Conversation Sidebar */}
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
                    const isActive = chat.id === activeId;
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
                            onClick={() => setActiveId(chat.id)}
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
              onClick={() => setUsageModalOpen(true)}
              className="flex w-full cursor-pointer items-center gap-2.5 rounded-xl border border-[var(--line)] bg-[var(--bg)] px-3 py-2 text-left transition-colors hover:border-[var(--e3)]"
            >
              <span
                className="h-2.5 w-2.5 shrink-0 rounded-full"
                style={{ backgroundColor: hasUserApi ? 'var(--ok)' : '#d97706' }}
                aria-hidden="true"
              />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[12px] font-semibold text-[var(--ink)]">
                  {hasUserApi ? userApiLabel : 'Unavailable'}
                </span>
                <span className="block truncate text-[11px] text-[var(--mute)]">
                  {hasUserApi
                    ? `${userApiModel || 'Default model'} · Connected`
                    : 'No API connected to account'}
                </span>
              </span>
              <Activity className="h-3.5 w-3.5 shrink-0 text-[var(--mute)]" aria-hidden="true" />
            </button>
          </div>
        </aside>
      )}

      {/* Area B: Main Chat Area */}
      <div className="flex min-w-0 flex-1 flex-col bg-[var(--bg)]">
        <header className="flex h-13 shrink-0 items-center justify-between gap-3 border-b border-[color-mix(in_srgb,var(--line)_75%,transparent)] bg-[var(--card)] px-4">
          <div className="flex min-w-0 items-center gap-2">
            <Sparkles className="h-4 w-4 shrink-0 text-[var(--e3)]" aria-hidden="true" />
            <h1 className="truncate text-[14px] font-semibold text-[var(--ink)]">
              {activeConversation?.title || 'StudyWeb AI'}
            </h1>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setUsageModalOpen(true)}
              className="sd-btn gap-1.5 rounded-lg px-2.5 py-1.5 text-[12px] font-medium"
            >
              <Activity className="h-3.5 w-3.5 text-[var(--mute)]" aria-hidden="true" />
              <span className="hidden sm:inline">Usage &amp; Providers</span>
            </button>
            <button
              type="button"
              onClick={() => setContextPanelOpen((v) => !v)}
              aria-label={contextPanelOpen ? 'Close StudyWeb panel' : 'Open StudyWeb panel'}
              className={`sd-btn gap-1.5 rounded-lg px-2.5 py-1.5 text-[12px] font-medium ${
                contextPanelOpen ? 'border-[var(--e3)] text-[var(--e3)]' : ''
              }`}
            >
              {contextPanelOpen ? (
                <PanelRightClose className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <PanelRightOpen className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span className="hidden md:inline">StudyWeb Panel</span>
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
                  <p className="mx-auto max-w-[540px] text-[13.5px] leading-relaxed text-[var(--mute)]">
                    Draft and preview structured notes, flashcards, and MCQs right alongside your
                    existing subjects, topics, and decks — text-only and deeply integrated.
                  </p>
                </div>

                {!hasUserApi && (
                  <div className="mx-auto flex max-w-[640px] items-start gap-2.5 rounded-xl border border-[color-mix(in_srgb,#d97706_38%,var(--line))] bg-[color-mix(in_srgb,#d97706_7%,var(--card))] px-4 py-3 text-[12.5px]">
                    <ShieldAlert
                      className="mt-0.5 h-4 w-4 shrink-0 text-[#d97706]"
                      aria-hidden="true"
                    />
                    <div className="min-w-0 flex-1 text-[var(--mute)] leading-relaxed">
                      <strong className="text-[var(--ink)]">
                        AI Assistant is unavailable — no API key connected to your account.
                      </strong>{' '}
                      Connect your own Gemini, Grok, or OpenAI-compatible API key in{' '}
                      <strong>Profile &amp; Vault</strong> to enable chat. The website&apos;s API
                      key is never used for this workspace. You can still use the StudyWeb Panel to
                      retrieve context and manually create, edit, and save Notes, Flashcards, and
                      MCQs.
                    </div>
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
                          {msg.errorCode === 'provider_compliance_disabled' ||
                          msg.errorCode === 'provider_not_configured' ? (
                            <button
                              type="button"
                              onClick={() => setUsageModalOpen(true)}
                              className="sd-btn rounded-lg px-2.5 py-1 text-[11.5px]"
                            >
                              View providers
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
                            onClick={() => handleCopy(msg.id, msg.content)}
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

        {/* Text-Only Composer */}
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
                disabled={!hasUserApi}
                placeholder={
                  hasUserApi
                    ? 'Ask about your notes, generate flashcards or MCQs, or revise a topic…'
                    : 'Unavailable — connect your own API key in Profile & Vault to enable chat'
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
                    aria-label="Structured output mode"
                    className="rounded-lg border border-[var(--line)] bg-[var(--card)] px-2 py-1 text-[11.5px] font-medium text-[var(--ink)] focus:border-[var(--e3)] focus:outline-none"
                  >
                    <option value="none">Chat reply</option>
                    <option value="note">Structured note</option>
                    <option value="flashcards">Flashcard set</option>
                    <option value="mcq">MCQ set</option>
                  </select>

                  {activeProvider && activeProvider.availableModels.length > 0 && (
                    <select
                      value={selectedModel || activeProvider.defaultModel || ''}
                      onChange={(e) => setSelectedModel(e.target.value)}
                      aria-label="AI model"
                      className="rounded-lg border border-[var(--line)] bg-[var(--card)] px-2 py-1 text-[11.5px] font-medium text-[var(--ink)] focus:border-[var(--e3)] focus:outline-none"
                    >
                      {activeProvider.availableModels.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.label}
                        </option>
                      ))}
                    </select>
                  )}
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
                    onClick={() => sendPrompt(composer)}
                    disabled={!hasUserApi || !composer.trim()}
                    className="sd-btn sd-btn-pri gap-1.5 rounded-xl px-3.5 py-1.5 text-[12.5px] font-semibold disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <SendHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{hasUserApi ? 'Send' : 'Unavailable'}</span>
                  </button>
                )}
              </div>
            </div>

            <div className="mt-1.5 flex items-center justify-between px-1 text-[11px] text-[var(--mute)]">
              <span>Enter to send · Shift+Enter for new line</span>
              <span>
                {hasUserApi
                  ? 'Using your connected account API key'
                  : 'Disabled until you connect an API key in Profile & Vault'}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Area C: Collapsible StudyWeb Integration Panel */}
      {contextPanelOpen && (
        <div className="fixed inset-y-0 right-0 z-40 flex sm:static sm:z-auto">
          <AssistantContextPanel
            workspace={workspace}
            catalog={contextCatalog}
            attachedRefs={attachedRefs}
            suggestedRefs={suggestedRefs}
            usage={usage}
            onToggleRef={handleToggleRef}
            onInsertArtifact={handleInsertArtifact}
            onInsertPrompt={(text) => {
              setComposer(text);
              composerRef.current?.focus();
            }}
            onOpenUsageDashboard={() => setUsageModalOpen(true)}
            onClose={() => setContextPanelOpen(false)}
          />
        </div>
      )}

      {/* Usage, Limits & Providers Dashboard */}
      {usageModalOpen && (
        <AssistantUsagePanel
          serverStatus={serverStatus}
          usage={usage}
          serverUsage={serverUsage}
          serverUsageError={serverUsageError}
          userApiConnected={hasUserApi}
          userApiProvider={userApiLabel}
          userApiModel={userApiModel}
          refreshing={statusLoading}
          onRefreshStatus={refreshProviderStatus}
          onUpdateLimits={handleUpdateLimits}
          onClose={() => setUsageModalOpen(false)}
        />
      )}
    </div>
  );
}
