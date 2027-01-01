/**
 * Persistent non-credential conversation history for StudyWeb AI Workspace.
 *
 * Security invariant:
 * - Stores ONLY conversation content, titles, context references, and draft
 *   artifact previews. NEVER stores API keys, tokens, or secrets.
 * - Keeps AI conversations strictly separate from StudyWeb Notes/Flashcards/MCQs
 *   until the user explicitly saves an artifact.
 */

export type AssistantContextKind = 'note' | 'topic' | 'subject' | 'flashcard_deck' | 'mcq_deck';

export interface AssistantContextRef {
  kind: AssistantContextKind;
  id: string; // topicId, subjectId, deckKey, or cloud mcq deckId
  subjectId: string;
  subjectName: string;
  title: string;
  excerpt: string;
  heading?: string;
  itemCount?: number;
}

export interface AssistantMessageTokenUsage {
  model: string;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  contextTokensEstimate?: number;
  historyTokensEstimate?: number;
}

export interface AssistantCoverageNotice {
  scope: 'workspace' | 'subject' | 'topic' | 'selected';
  subjectName?: string;
  coveredCount: number;
  totalCount: number;
  omittedTopicNames: string[];
  summary: string;
  needsStagedReview: boolean;
}

export interface AssistantNoteArtifact {
  type: 'note';
  id: string;
  title: string;
  subjectId?: string;
  folderId?: string;
  markdown: string;
  targetTopicId?: string;
  saved?: {
    action: 'created' | 'appended' | 'replaced';
    topicId: string;
    at: number;
    copyCount?: number;
  };
}

export interface AssistantFlashcardDraft {
  id: string;
  q: string;
  a: string;
}

export interface AssistantFlashcardsArtifact {
  type: 'flashcards';
  id: string;
  title: string;
  deckName: string;
  subjectId?: string;
  topicId?: string;
  cards: AssistantFlashcardDraft[];
  saved?: {
    count: number;
    sectionName: string;
    at: number;
    skippedDuplicates?: number;
  };
}

export interface AssistantMcqDraft {
  id: string;
  question: string;
  options: string[];
  correctIndex: number;
  explanation: string;
  difficulty: 'easy' | 'medium' | 'hard';
}

export interface AssistantMcqArtifact {
  type: 'mcq';
  id: string;
  title: string;
  deckTitle: string;
  subject: string;
  targetDeckId?: string;
  questions: AssistantMcqDraft[];
  saved?: {
    deckId: string;
    count: number;
    at: number;
    skippedDuplicates?: number;
  };
}

export type AssistantArtifact =
  | AssistantNoteArtifact
  | AssistantFlashcardsArtifact
  | AssistantMcqArtifact;

export interface AssistantMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: number;
  provider?: string;
  model?: string;
  outputMode?: 'auto' | 'none' | 'note' | 'flashcards' | 'mcq';
  error?: string;
  errorCode?: string;
  contextRefs?: AssistantContextRef[];
  artifacts?: AssistantArtifact[];
  tokenUsage?: AssistantMessageTokenUsage;
  coverageNotice?: AssistantCoverageNotice;
}

export interface AssistantConversation {
  id: string;
  title: string;
  provider: string;
  model: string;
  createdAt: number;
  updatedAt: number;
  messages: AssistantMessage[];
}

export type DateGroupLabel = 'Today' | 'Yesterday' | 'Previous 7 days' | 'Earlier';

export const ASSISTANT_STORAGE_PREFIX = 'studyweb_assistant_chats_v2:';
const MAX_CONVERSATIONS = 100;
const MAX_CONTEXT_EXCERPT_CHARS = 3500;

export function assistantStorageKey(uid?: string | null): string {
  return `${ASSISTANT_STORAGE_PREFIX}${uid || 'guest'}`;
}

export function makeAssistantId(prefix = 'msg'): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function autoTitleFromPrompt(prompt: string): string {
  const clean = prompt.replace(/\s+/g, ' ').trim();
  if (!clean) return 'New conversation';
  return clean.length > 52 ? `${clean.slice(0, 52).trim()}…` : clean;
}

export function clampContextExcerpt(text: string): string {
  const clean = String(text || '').trim();
  if (clean.length <= MAX_CONTEXT_EXCERPT_CHARS) return clean;
  return `${clean.slice(0, MAX_CONTEXT_EXCERPT_CHARS).trim()}…`;
}

export function createConversation(provider = 'gemini', model = ''): AssistantConversation {
  const now = Date.now();
  return {
    id: makeAssistantId('chat'),
    title: 'New conversation',
    provider,
    model,
    createdAt: now,
    updatedAt: now,
    messages: [],
  };
}

function sanitizeContextRef(raw: unknown): AssistantContextRef | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const kind: AssistantContextKind =
    r.kind === 'flashcard_deck' ||
    r.kind === 'mcq_deck' ||
    r.kind === 'topic' ||
    r.kind === 'subject'
      ? r.kind
      : 'note';
  const id = typeof r.id === 'string' ? r.id : typeof r.topicId === 'string' ? r.topicId : '';
  if (!id || typeof r.title !== 'string') return null;
  return {
    kind,
    id,
    subjectId: typeof r.subjectId === 'string' ? r.subjectId : '',
    subjectName: typeof r.subjectName === 'string' ? r.subjectName : '',
    title: r.title.slice(0, 200),
    excerpt: typeof r.excerpt === 'string' ? clampContextExcerpt(r.excerpt) : '',
    ...(typeof r.heading === 'string' && r.heading.trim() ? { heading: r.heading.slice(0, 200) } : {}),
    ...(typeof r.itemCount === 'number' ? { itemCount: r.itemCount } : {}),
  };
}

function sanitizeArtifact(raw: unknown): AssistantArtifact | null {
  if (!raw || typeof raw !== 'object') return null;
  const a = raw as Record<string, unknown>;
  if (typeof a.id !== 'string' || typeof a.title !== 'string') return null;

  if (a.type === 'note' && typeof a.markdown === 'string') {
    return {
      type: 'note',
      id: a.id,
      title: a.title.slice(0, 200),
      ...(typeof a.subjectId === 'string' ? { subjectId: a.subjectId } : {}),
      ...(typeof a.folderId === 'string' ? { folderId: a.folderId } : {}),
      markdown: a.markdown.slice(0, 60_000),
      ...(typeof a.targetTopicId === 'string' ? { targetTopicId: a.targetTopicId } : {}),
      ...(a.saved && typeof a.saved === 'object'
        ? { saved: a.saved as AssistantNoteArtifact['saved'] }
        : {}),
    };
  }

  if (a.type === 'flashcards' && Array.isArray(a.cards)) {
    const cards = a.cards
      .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === 'object'))
      .map((c) => ({
        id: typeof c.id === 'string' ? c.id : makeAssistantId('fc'),
        q: typeof c.q === 'string' ? c.q : '',
        a: typeof c.a === 'string' ? c.a : '',
      }))
      .slice(0, 100);
    return {
      type: 'flashcards',
      id: a.id,
      title: a.title.slice(0, 200),
      deckName: typeof a.deckName === 'string' ? a.deckName.slice(0, 120) : a.title.slice(0, 120),
      ...(typeof a.subjectId === 'string' ? { subjectId: a.subjectId } : {}),
      ...(typeof a.topicId === 'string' ? { topicId: a.topicId } : {}),
      cards,
      ...(a.saved && typeof a.saved === 'object'
        ? { saved: a.saved as AssistantFlashcardsArtifact['saved'] }
        : {}),
    };
  }

  if (a.type === 'mcq' && Array.isArray(a.questions)) {
    const questions = a.questions
      .filter((q): q is Record<string, unknown> => Boolean(q && typeof q === 'object'))
      .map((q) => {
        const diff = q.difficulty === 'easy' || q.difficulty === 'hard' ? q.difficulty : 'medium';
        const options = Array.isArray(q.options)
          ? q.options.map((o) => String(o)).slice(0, 6)
          : ['', '', '', ''];
        const correctIndex =
          typeof q.correctIndex === 'number' && q.correctIndex >= 0 && q.correctIndex < options.length
            ? Math.floor(q.correctIndex)
            : 0;
        return {
          id: typeof q.id === 'string' ? q.id : makeAssistantId('mcq'),
          question: typeof q.question === 'string' ? q.question : '',
          options,
          correctIndex,
          explanation: typeof q.explanation === 'string' ? q.explanation : '',
          difficulty: diff as 'easy' | 'medium' | 'hard',
        };
      })
      .slice(0, 100);
    return {
      type: 'mcq',
      id: a.id,
      title: a.title.slice(0, 200),
      deckTitle: typeof a.deckTitle === 'string' ? a.deckTitle.slice(0, 140) : a.title.slice(0, 140),
      subject: typeof a.subject === 'string' ? a.subject.slice(0, 100) : 'General',
      ...(typeof a.targetDeckId === 'string' ? { targetDeckId: a.targetDeckId } : {}),
      questions,
      ...(a.saved && typeof a.saved === 'object'
        ? { saved: a.saved as AssistantMcqArtifact['saved'] }
        : {}),
    };
  }

  return null;
}

function sanitizeMessage(raw: unknown): AssistantMessage | null {
  if (!raw || typeof raw !== 'object') return null;
  const m = raw as Record<string, unknown>;
  if ((m.role !== 'user' && m.role !== 'assistant') || typeof m.id !== 'string') return null;
  if (typeof m.content !== 'string') return null;
  const refs = Array.isArray(m.contextRefs)
    ? m.contextRefs.map(sanitizeContextRef).filter((x): x is AssistantContextRef => Boolean(x))
    : undefined;
  const artifacts = Array.isArray(m.artifacts)
    ? m.artifacts.map(sanitizeArtifact).filter((x): x is AssistantArtifact => Boolean(x))
    : undefined;
  const outputMode =
    m.outputMode === 'auto' ||
    m.outputMode === 'none' ||
    m.outputMode === 'note' ||
    m.outputMode === 'flashcards' ||
    m.outputMode === 'mcq'
      ? m.outputMode
      : undefined;
  const rawUsage = m.tokenUsage && typeof m.tokenUsage === 'object' ? (m.tokenUsage as Record<string, unknown>) : null;
  const tokenUsage =
    rawUsage && typeof rawUsage.model === 'string'
      ? {
          model: rawUsage.model.slice(0, 120),
          inputTokens: Math.max(0, Math.round(Number(rawUsage.inputTokens) || 0)),
          outputTokens: Math.max(0, Math.round(Number(rawUsage.outputTokens) || 0)),
          totalTokens: Math.max(0, Math.round(Number(rawUsage.totalTokens) || 0)),
          ...(typeof rawUsage.contextTokensEstimate === 'number'
            ? { contextTokensEstimate: Math.max(0, Math.round(rawUsage.contextTokensEstimate)) }
            : {}),
          ...(typeof rawUsage.historyTokensEstimate === 'number'
            ? { historyTokensEstimate: Math.max(0, Math.round(rawUsage.historyTokensEstimate)) }
            : {}),
        }
      : undefined;
  const rawCov =
    m.coverageNotice && typeof m.coverageNotice === 'object'
      ? (m.coverageNotice as Record<string, unknown>)
      : null;
  const coverageNotice =
    rawCov && typeof rawCov.summary === 'string'
      ? {
          scope: (
            rawCov.scope === 'subject' ||
            rawCov.scope === 'topic' ||
            rawCov.scope === 'selected'
              ? rawCov.scope
              : 'workspace'
          ) as AssistantCoverageNotice['scope'],
          ...(typeof rawCov.subjectName === 'string' && rawCov.subjectName
            ? { subjectName: rawCov.subjectName.slice(0, 120) }
            : {}),
          coveredCount: Math.max(0, Math.round(Number(rawCov.coveredCount) || 0)),
          totalCount: Math.max(0, Math.round(Number(rawCov.totalCount) || 0)),
          omittedTopicNames: Array.isArray(rawCov.omittedTopicNames)
            ? rawCov.omittedTopicNames.filter((x): x is string => typeof x === 'string').slice(0, 30)
            : [],
          summary: rawCov.summary.slice(0, 400),
          needsStagedReview: Boolean(rawCov.needsStagedReview),
        }
      : undefined;
  return {
    id: m.id,
    role: m.role,
    content: m.content,
    createdAt: typeof m.createdAt === 'number' ? m.createdAt : Date.now(),
    ...(typeof m.provider === 'string' && m.provider ? { provider: m.provider } : {}),
    ...(typeof m.model === 'string' && m.model ? { model: m.model } : {}),
    ...(outputMode ? { outputMode } : {}),
    ...(typeof m.error === 'string' && m.error ? { error: m.error } : {}),
    ...(typeof m.errorCode === 'string' && m.errorCode ? { errorCode: m.errorCode } : {}),
    ...(refs && refs.length > 0 ? { contextRefs: refs } : {}),
    ...(artifacts && artifacts.length > 0 ? { artifacts } : {}),
    ...(tokenUsage ? { tokenUsage } : {}),
    ...(coverageNotice ? { coverageNotice } : {}),
  };
}

function sanitizeConversation(raw: unknown): AssistantConversation | null {
  if (!raw || typeof raw !== 'object') return null;
  const c = raw as Record<string, unknown>;
  if (typeof c.id !== 'string' || !c.id) return null;
  const messages = Array.isArray(c.messages)
    ? c.messages.map(sanitizeMessage).filter((x): x is AssistantMessage => Boolean(x))
    : [];
  const createdAt = typeof c.createdAt === 'number' ? c.createdAt : Date.now();
  const updatedAt = typeof c.updatedAt === 'number' ? c.updatedAt : createdAt;
  return {
    id: c.id,
    title:
      typeof c.title === 'string' && c.title.trim()
        ? c.title.trim().slice(0, 120)
        : 'New conversation',
    provider: typeof c.provider === 'string' ? c.provider.slice(0, 60) : 'gemini',
    model: typeof c.model === 'string' ? c.model.slice(0, 120) : '',
    createdAt,
    updatedAt,
    messages,
  };
}

export function loadConversations(uid?: string | null): AssistantConversation[] {
  try {
    const raw = globalThis.localStorage?.getItem(assistantStorageKey(uid));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map(sanitizeConversation)
      .filter((x): x is AssistantConversation => Boolean(x))
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, MAX_CONVERSATIONS);
  } catch {
    return [];
  }
}

export function saveConversations(conversations: AssistantConversation[], uid?: string | null): void {
  try {
    const sanitized = conversations
      .map(sanitizeConversation)
      .filter((x): x is AssistantConversation => Boolean(x))
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, MAX_CONVERSATIONS);
    globalThis.localStorage?.setItem(assistantStorageKey(uid), JSON.stringify(sanitized));
  } catch {
    // Ignore storage quota / private browsing failures
  }
}

export function renameConversation(
  conversations: AssistantConversation[],
  id: string,
  newTitle: string
): AssistantConversation[] {
  const clean = newTitle.replace(/\s+/g, ' ').trim().slice(0, 120);
  if (!clean) return conversations;
  return conversations.map((c) => (c.id === id ? { ...c, title: clean, updatedAt: Date.now() } : c));
}

export function deleteConversation(
  conversations: AssistantConversation[],
  id: string
): AssistantConversation[] {
  return conversations.filter((c) => c.id !== id);
}

export function searchConversations(
  conversations: AssistantConversation[],
  query: string
): AssistantConversation[] {
  const q = query.trim().toLowerCase();
  if (!q) return conversations;
  return conversations.filter((c) => {
    if (c.title.toLowerCase().includes(q)) return true;
    return c.messages.some(
      (m) =>
        m.content.toLowerCase().includes(q) ||
        m.artifacts?.some((a) => a.title.toLowerCase().includes(q))
    );
  });
}

export function groupConversationsByDate(
  conversations: AssistantConversation[],
  now = new Date()
): Array<{ label: DateGroupLabel; items: AssistantConversation[] }> {
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const oneDay = 86_400_000;
  const startOfYesterday = startOfToday - oneDay;
  const startOf7Days = startOfToday - oneDay * 6;

  const buckets: Record<DateGroupLabel, AssistantConversation[]> = {
    Today: [],
    Yesterday: [],
    'Previous 7 days': [],
    Earlier: [],
  };

  for (const chat of [...conversations].sort((a, b) => b.updatedAt - a.updatedAt)) {
    if (chat.updatedAt >= startOfToday) buckets.Today.push(chat);
    else if (chat.updatedAt >= startOfYesterday) buckets.Yesterday.push(chat);
    else if (chat.updatedAt >= startOf7Days) buckets['Previous 7 days'].push(chat);
    else buckets.Earlier.push(chat);
  }

  return (['Today', 'Yesterday', 'Previous 7 days', 'Earlier'] as DateGroupLabel[])
    .map((label) => ({ label, items: buckets[label] }))
    .filter((g) => g.items.length > 0);
}

export function appendMessageToConversation(
  conversations: AssistantConversation[],
  id: string,
  message: AssistantMessage,
  autoTitle = false
): AssistantConversation[] {
  const now = Date.now();
  return conversations
    .map((c) => {
      if (c.id !== id) return c;
      const shouldTitle = autoTitle && c.title === 'New conversation' && message.role === 'user';
      return {
        ...c,
        title: shouldTitle ? autoTitleFromPrompt(message.content) : c.title,
        updatedAt: now,
        messages: [...c.messages, message],
      };
    })
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export function updateMessageInConversation(
  conversations: AssistantConversation[],
  conversationId: string,
  messageId: string,
  updater: (msg: AssistantMessage) => AssistantMessage
): AssistantConversation[] {
  const now = Date.now();
  return conversations.map((c) => {
    if (c.id !== conversationId) return c;
    return {
      ...c,
      updatedAt: now,
      messages: c.messages.map((m) => (m.id === messageId ? updater(m) : m)),
    };
  });
}

export function truncateConversationFromMessage(
  conversations: AssistantConversation[],
  conversationId: string,
  messageId: string
): AssistantConversation[] {
  return conversations.map((c) => {
    if (c.id !== conversationId) return c;
    const idx = c.messages.findIndex((m) => m.id === messageId);
    if (idx === -1) return c;
    return {
      ...c,
      updatedAt: Date.now(),
      messages: c.messages.slice(0, idx),
    };
  });
}

export function updateArtifactInConversation(
  conversations: AssistantConversation[],
  conversationId: string,
  messageId: string,
  artifactId: string,
  updater: (artifact: AssistantArtifact) => AssistantArtifact
): AssistantConversation[] {
  return updateMessageInConversation(conversations, conversationId, messageId, (msg) => {
    if (!msg.artifacts) return msg;
    return {
      ...msg,
      artifacts: msg.artifacts.map((a) => (a.id === artifactId ? updater(a) : a)),
    };
  });
}
