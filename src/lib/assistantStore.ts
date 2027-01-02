/**
 * Persistent non-credential conversation history for StudyWeb AI Workspace.
 *
 * Security invariant:
 * - Stores ONLY conversation content, titles, context references, and draft
 *   artifact previews. NEVER stores API keys, tokens, or secrets.
 * - Keeps AI conversations strictly separate from StudyWeb Notes/Flashcards/MCQs
 *   until the user explicitly saves an artifact.
 */

import {
  computeCanonicalArgsHash,
  isForbiddenAgentToolName,
} from './agent/permissions.ts';
import {
  isValidThinkingLevelString,
  type EfficiencyPreset,
  type GeminiThinkingLevel,
} from './assistant/modelCapabilities.ts';
import type {
  AgentActivityItem,
  AgentActivityPhase,
  AgentActionDiffItem,
  AgentActionPreview,
  AgentPendingAction,
  AgentPendingActionStatus,
  AgentPlanStepStatusItem,
} from './agent/types.ts';
import type { AgentTurnCheckpoint } from './agent/agentCoordinator.ts';

export type AssistantContextKind =
  | 'note'
  | 'topic'
  | 'subject'
  | 'section'
  | 'flashcard_deck'
  | 'mcq_deck';

export type AssistantContextResourceType = 'note' | 'flashcard_deck' | 'mcq_deck';

export interface AssistantContextRef {
  kind: AssistantContextKind;
  id: string; // topicId, subjectId, section nodeId, deckKey, or cloud mcq deckId
  subjectId: string;
  subjectName: string;
  title: string;
  excerpt: string;
  heading?: string;
  itemCount?: number;
  /** Exact canonical context-index resource keys (`note:<id>`, `flashcard_deck:<key>`, `mcq_deck:<id>`) for section/folder scopes. */
  resourceKeys?: string[];
  /** Optional resource-type scope filter for section/type selections. */
  resourceTypes?: AssistantContextResourceType[];
  /** Provenance label when referencing a folder/section from a specific store. */
  folderSource?: 'note' | 'flashcard' | 'mcq';
  /** Distinguishes explicit user attachments, auto-retrieved references, and write destinations. */
  origin?: 'user' | 'auto' | 'destination';
}

import type { NoteBlockV2 } from '../types.ts';

export type ModelExecutionStrategy = 'single_model' | 'adaptive' | 'quality_first';

export interface AssistantMessagePhaseRecord {
  phaseId: string;
  phaseType: 'retrieval' | 'analysis' | 'generation' | 'qa_verification' | 'execution';
  objective: string;
  modelId: string;
  modelLabel: string;
  thinkingLevel?: GeminiThinkingLevel | null;
  status: 'completed' | 'skipped' | 'failed' | 'aborted';
  durationMs: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  thoughtTokens?: number;
  selectionReason: string;
  fallbackNotice?: string;
  verificationStatus?: string;
}

export interface AssistantMessageModelSwitch {
  fromPhaseId: string;
  toPhaseId: string;
  fromModelId: string;
  toModelId: string;
  reason: string;
}

export interface AssistantMessageTokenUsage {
  model: string;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  thoughtTokens?: number;
  providerCalls?: number;
  endpointAttempts?: number;
  retryAttempts?: number;
  failedProviderCalls?: number;
  verificationCalls?: number;
  partial?: boolean;
  latencyMs?: number;
  contextTokensEstimate?: number;
  historyTokensEstimate?: number;
  phases?: AssistantMessagePhaseRecord[];
  modelSwitches?: AssistantMessageModelSwitch[];
}

export interface AssistantMessageDecisionMeta {
  modelId: string;
  modelLabel: string;
  modelSource: 'auto' | 'manual' | 'manual_fallback';
  thinkingLevel: GeminiThinkingLevel | null;
  thinkingSource: 'auto' | 'manual' | 'omitted_unsupported';
  executionMode: 'direct_chat' | 'agent';
  executionStrategy?: ModelExecutionStrategy;
  reason: string;
  escalated?: boolean;
  efficiencyPreset?: EfficiencyPreset;
  phaseCount?: number;
  modelSwitchCount?: number;
}

export interface AssistantCoverageByType {
  note: { covered: number; total: number };
  flashcard_deck: { covered: number; total: number };
  mcq_deck: { covered: number; total: number };
}

export interface AssistantCoverageNotice {
  scope: 'workspace' | 'subject' | 'topic' | 'selected';
  subjectName?: string;
  coveredCount: number;
  totalCount: number;
  omittedTopicNames: string[];
  omittedResourceKeys?: string[];
  byType?: AssistantCoverageByType;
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
  blocks?: NoteBlockV2[];
  blockWarnings?: string[];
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
  decisionMeta?: AssistantMessageDecisionMeta;
  coverageNotice?: AssistantCoverageNotice;
  agentActivities?: AgentActivityItem[];
  pendingActions?: AgentPendingAction[];
  canResume?: boolean;
  agentCheckpoint?: AgentTurnCheckpoint;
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
    r.kind === 'subject' ||
    r.kind === 'section'
      ? r.kind
      : 'note';
  const id = typeof r.id === 'string' ? r.id : typeof r.topicId === 'string' ? r.topicId : '';
  if (!id || typeof r.title !== 'string') return null;
  const resourceKeys = Array.isArray(r.resourceKeys)
    ? r.resourceKeys.filter((x): x is string => typeof x === 'string' && x.length > 0).slice(0, 500)
    : undefined;
  const resourceTypes = Array.isArray(r.resourceTypes)
    ? r.resourceTypes.filter(
        (x): x is AssistantContextResourceType =>
          x === 'note' || x === 'flashcard_deck' || x === 'mcq_deck'
      )
    : undefined;
  const folderSource =
    r.folderSource === 'note' || r.folderSource === 'flashcard' || r.folderSource === 'mcq'
      ? r.folderSource
      : undefined;
  const origin =
    r.origin === 'user' || r.origin === 'auto' || r.origin === 'destination'
      ? r.origin
      : undefined;
  return {
    kind,
    id,
    subjectId: typeof r.subjectId === 'string' ? r.subjectId : '',
    subjectName: typeof r.subjectName === 'string' ? r.subjectName : '',
    title: r.title.slice(0, 200),
    excerpt: typeof r.excerpt === 'string' ? clampContextExcerpt(r.excerpt) : '',
    ...(typeof r.heading === 'string' && r.heading.trim() ? { heading: r.heading.slice(0, 200) } : {}),
    ...(typeof r.itemCount === 'number' ? { itemCount: r.itemCount } : {}),
    ...(resourceKeys && resourceKeys.length > 0 ? { resourceKeys } : {}),
    ...(resourceTypes && resourceTypes.length > 0 ? { resourceTypes } : {}),
    ...(folderSource ? { folderSource } : {}),
    ...(origin ? { origin } : {}),
  };
}

function sanitizeArtifact(raw: unknown): AssistantArtifact | null {
  if (!raw || typeof raw !== 'object') return null;
  const a = raw as Record<string, unknown>;
  if (typeof a.id !== 'string' || typeof a.title !== 'string') return null;

  if (a.type === 'note' && typeof a.markdown === 'string') {
    const blocks = Array.isArray(a.blocks)
      ? (a.blocks.filter((b) => Boolean(b && typeof b === 'object')).slice(0, 120) as NoteBlockV2[])
      : undefined;
    const blockWarnings = Array.isArray(a.blockWarnings)
      ? a.blockWarnings.filter((w): w is string => typeof w === 'string').slice(0, 10)
      : undefined;
    return {
      type: 'note',
      id: a.id,
      title: a.title.slice(0, 200),
      ...(typeof a.subjectId === 'string' ? { subjectId: a.subjectId } : {}),
      ...(typeof a.folderId === 'string' ? { folderId: a.folderId } : {}),
      markdown: a.markdown.slice(0, 60_000),
      ...(blocks && blocks.length > 0 ? { blocks } : {}),
      ...(blockWarnings && blockWarnings.length > 0 ? { blockWarnings } : {}),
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

const SENSITIVE_DIFF_LABEL_PATTERN = /(?:content|markdown|excerpt|preview|body|questions|cards)/i;

function scrubPreviewChangeForStorage(ch: AgentActionDiffItem): AgentActionDiffItem {
  const isContentLabel = SENSITIVE_DIFF_LABEL_PATTERN.test(ch.label);
  const redactText = (txt: string | undefined, fallback: string): string | undefined => {
    if (typeof txt !== 'string') return undefined;
    if (isContentLabel || txt.length > 140) return fallback;
    return txt;
  };
  const cleanBefore = redactText(ch.before, '[Previous content omitted from storage]');
  const cleanAfter = redactText(ch.after, '[Proposed content omitted from storage]') ?? '';
  return {
    label: ch.label,
    ...(cleanBefore !== undefined ? { before: cleanBefore } : {}),
    after: cleanAfter,
  };
}

function sanitizeMessage(
  raw: unknown,
  opts: { redactForStorage?: boolean } = {}
): AssistantMessage | null {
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
          ...(typeof rawUsage.thoughtTokens === 'number' && rawUsage.thoughtTokens > 0
            ? { thoughtTokens: Math.max(0, Math.round(rawUsage.thoughtTokens)) }
            : {}),
          ...(typeof rawUsage.providerCalls === 'number' && rawUsage.providerCalls > 0
            ? { providerCalls: Math.max(1, Math.round(rawUsage.providerCalls)) }
            : {}),
          ...(typeof rawUsage.latencyMs === 'number' && rawUsage.latencyMs > 0
            ? { latencyMs: Math.max(0, Math.round(rawUsage.latencyMs)) }
            : {}),
          ...(typeof rawUsage.contextTokensEstimate === 'number'
            ? { contextTokensEstimate: Math.max(0, Math.round(rawUsage.contextTokensEstimate)) }
            : {}),
          ...(typeof rawUsage.historyTokensEstimate === 'number'
            ? { historyTokensEstimate: Math.max(0, Math.round(rawUsage.historyTokensEstimate)) }
            : {}),
        }
      : undefined;
  const rawMeta =
    m.decisionMeta && typeof m.decisionMeta === 'object'
      ? (m.decisionMeta as Record<string, unknown>)
      : null;
  const decisionMeta: AssistantMessageDecisionMeta | undefined =
    rawMeta && typeof rawMeta.modelId === 'string' && typeof rawMeta.reason === 'string'
      ? {
          modelId: rawMeta.modelId.slice(0, 120),
          modelLabel:
            typeof rawMeta.modelLabel === 'string' && rawMeta.modelLabel
              ? rawMeta.modelLabel.slice(0, 120)
              : rawMeta.modelId.slice(0, 120),
          modelSource:
            rawMeta.modelSource === 'manual' || rawMeta.modelSource === 'manual_fallback'
              ? rawMeta.modelSource
              : 'auto',
          thinkingLevel: isValidThinkingLevelString(rawMeta.thinkingLevel)
            ? rawMeta.thinkingLevel
            : null,
          thinkingSource:
            rawMeta.thinkingSource === 'manual' || rawMeta.thinkingSource === 'omitted_unsupported'
              ? rawMeta.thinkingSource
              : 'auto',
          executionMode: rawMeta.executionMode === 'agent' ? 'agent' : 'direct_chat',
          reason: rawMeta.reason.slice(0, 160),
          ...(rawMeta.escalated === true ? { escalated: true } : {}),
          ...(rawMeta.efficiencyPreset === 'usage_optimised' ||
          rawMeta.efficiencyPreset === 'balanced' ||
          rawMeta.efficiencyPreset === 'quality_first'
            ? { efficiencyPreset: rawMeta.efficiencyPreset }
            : {}),
        }
      : undefined;
  const rawCov =
    m.coverageNotice && typeof m.coverageNotice === 'object'
      ? (m.coverageNotice as Record<string, unknown>)
      : null;
  const rawByType =
    rawCov?.byType && typeof rawCov.byType === 'object'
      ? (rawCov.byType as Record<string, { covered?: unknown; total?: unknown }>)
      : null;
  const byType: AssistantCoverageByType | undefined =
    rawByType && rawByType.note && rawByType.flashcard_deck && rawByType.mcq_deck
      ? {
          note: {
            covered: Math.max(0, Math.round(Number(rawByType.note.covered) || 0)),
            total: Math.max(0, Math.round(Number(rawByType.note.total) || 0)),
          },
          flashcard_deck: {
            covered: Math.max(0, Math.round(Number(rawByType.flashcard_deck.covered) || 0)),
            total: Math.max(0, Math.round(Number(rawByType.flashcard_deck.total) || 0)),
          },
          mcq_deck: {
            covered: Math.max(0, Math.round(Number(rawByType.mcq_deck.covered) || 0)),
            total: Math.max(0, Math.round(Number(rawByType.mcq_deck.total) || 0)),
          },
        }
      : undefined;
  const omittedResourceKeys = Array.isArray(rawCov?.omittedResourceKeys)
    ? rawCov!.omittedResourceKeys.filter((x): x is string => typeof x === 'string').slice(0, 100)
    : undefined;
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
          ...(omittedResourceKeys && omittedResourceKeys.length > 0 ? { omittedResourceKeys } : {}),
          ...(byType ? { byType } : {}),
          summary: rawCov.summary.slice(0, 400),
          needsStagedReview: Boolean(rawCov.needsStagedReview),
        }
      : undefined;
  const VALID_PHASES = new Set<AgentActivityPhase>([
    'inspecting',
    'searching',
    'preparing',
    'awaiting_approval',
    'executing',
    'verifying',
    'completed',
    'rejected',
    'failed',
  ]);
  const agentActivities = Array.isArray(m.agentActivities)
    ? m.agentActivities
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
        .map((item): AgentActivityItem | null => {
          if (typeof item.id !== 'string' || typeof item.label !== 'string') return null;
          const phase = VALID_PHASES.has(item.phase as AgentActivityPhase)
            ? (item.phase as AgentActivityPhase)
            : 'inspecting';
          return {
            id: item.id.slice(0, 80),
            phase,
            label: item.label.slice(0, 220),
            ...(typeof item.detail === 'string' && item.detail.trim()
              ? { detail: item.detail.slice(0, 400) }
              : {}),
            timestamp: typeof item.timestamp === 'number' ? item.timestamp : Date.now(),
          };
        })
        .filter((x): x is AgentActivityItem => Boolean(x))
        .slice(0, 60)
    : undefined;

  const VALID_ACTION_STATUSES = new Set<AgentPendingActionStatus>([
    'pending',
    'approved',
    'executing',
    'executed',
    'partially_completed',
    'rejected',
    'expired',
    'conflict',
    'failed',
  ]);
  const now = Date.now();
  const pendingActions = Array.isArray(m.pendingActions)
    ? m.pendingActions
        .filter((rawA): rawA is Record<string, unknown> => Boolean(rawA && typeof rawA === 'object'))
        .map((a): AgentPendingAction | null => {
          if (
            typeof a.actionId !== 'string' ||
            typeof a.toolName !== 'string' ||
            typeof a.argsHash !== 'string' ||
            isForbiddenAgentToolName(a.toolName)
          ) {
            return null;
          }
          const permissionTier =
            a.permissionTier === 'high_impact' ? 'high_impact' : 'ordinary_write';
          const status: AgentPendingActionStatus = VALID_ACTION_STATUSES.has(
            a.status as AgentPendingActionStatus
          )
            ? (a.status as AgentPendingActionStatus)
            : 'pending';
          const rawPreview =
            a.preview && typeof a.preview === 'object'
              ? (a.preview as Record<string, unknown>)
              : null;
          if (!rawPreview || typeof rawPreview.title !== 'string') return null;
          const resourceType: AgentActionPreview['resourceType'] =
            rawPreview.resourceType === 'note' ||
            rawPreview.resourceType === 'subject' ||
            rawPreview.resourceType === 'note_folder' ||
            rawPreview.resourceType === 'flashcard_deck' ||
            rawPreview.resourceType === 'flashcard_folder' ||
            rawPreview.resourceType === 'mcq_deck' ||
            rawPreview.resourceType === 'mcq_folder'
              ? rawPreview.resourceType
              : 'workspace';
          const rawChanges: AgentActionDiffItem[] = Array.isArray(rawPreview.changes)
            ? rawPreview.changes
                .filter((ch): ch is Record<string, unknown> => Boolean(ch && typeof ch === 'object'))
                .map((ch) => ({
                  label: typeof ch.label === 'string' ? ch.label.slice(0, 120) : 'Change',
                  ...(typeof ch.before === 'string' ? { before: ch.before.slice(0, 2000) } : {}),
                  after: typeof ch.after === 'string' ? ch.after.slice(0, 4000) : '',
                }))
                .slice(0, 20)
            : [];
          const changes = opts.redactForStorage
            ? rawChanges.map(scrubPreviewChangeForStorage)
            : rawChanges;
          const warnings = Array.isArray(rawPreview.warnings)
            ? rawPreview.warnings
                .filter((w): w is string => typeof w === 'string' && w.trim().length > 0)
                .map((w) => w.slice(0, 280))
                .slice(0, 6)
            : undefined;
          const preview: AgentActionPreview = {
            title: rawPreview.title.slice(0, 160),
            summary: typeof rawPreview.summary === 'string' ? rawPreview.summary.slice(0, 260) : '',
            targetLabel:
              typeof rawPreview.targetLabel === 'string'
                ? rawPreview.targetLabel.slice(0, 200)
                : 'Workspace',
            resourceType,
            ...(typeof rawPreview.resourceId === 'string' && rawPreview.resourceId
              ? { resourceId: rawPreview.resourceId.slice(0, 140) }
              : {}),
            changes,
            ...(warnings && warnings.length > 0 ? { warnings } : {}),
            ...(rawPreview.destructive === true ? { destructive: true } : {}),
          };

          const planSteps: AgentPlanStepStatusItem[] | undefined = Array.isArray(a.planSteps)
            ? a.planSteps
                .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object'))
                .map((s): AgentPlanStepStatusItem | null => {
                  if (typeof s.label !== 'string') return null;
                  const act =
                    s.action === 'create_folder' ||
                    s.action === 'move_resource' ||
                    s.action === 'rename_resource'
                      ? s.action
                      : 'move_resource';
                  const stepStatus =
                    s.status === 'executed' ||
                    s.status === 'conflict' ||
                    s.status === 'failed' ||
                    s.status === 'skipped'
                      ? s.status
                      : 'pending';
                  return {
                    stepIndex: typeof s.stepIndex === 'number' ? s.stepIndex : 0,
                    action: act,
                    label: s.label.slice(0, 160),
                    resourceType:
                      typeof s.resourceType === 'string' ? s.resourceType.slice(0, 40) : 'resource',
                    ...(typeof s.resourceId === 'string'
                      ? { resourceId: s.resourceId.slice(0, 120) }
                      : {}),
                    status: stepStatus,
                    ...(typeof s.summary === 'string' ? { summary: s.summary.slice(0, 220) } : {}),
                    ...(typeof s.error === 'string' ? { error: s.error.slice(0, 240) } : {}),
                  };
                })
                .filter((s): s is AgentPlanStepStatusItem => Boolean(s))
                .slice(0, 25)
            : undefined;

          const expiresAt = typeof a.expiresAt === 'number' ? a.expiresAt : undefined;
          const rawValidatedArgs =
            !opts.redactForStorage &&
            a.validatedArgs &&
            typeof a.validatedArgs === 'object' &&
            !Array.isArray(a.validatedArgs)
              ? (a.validatedArgs as Record<string, unknown>)
              : {};

          let safeStatus: AgentPendingActionStatus = status === 'executing' ? 'failed' : status;
          let safeError =
            status === 'executing'
              ? 'Action was interrupted before finishing. Please retry if needed.'
              : typeof a.error === 'string' && a.error
                ? a.error.slice(0, 400)
                : undefined;

          // On reload (non-storage path), expire pending approvals whose args were redacted or whose TTL passed.
          if (!opts.redactForStorage && safeStatus === 'pending') {
            const expectedVersion =
              typeof a.expectedVersion === 'string' && a.expectedVersion ? a.expectedVersion : undefined;
            const argsIntact =
              computeCanonicalArgsHash(a.toolName, rawValidatedArgs, expectedVersion) === a.argsHash;
            const ttlExpired = expiresAt !== undefined && now > expiresAt;
            if (!argsIntact || ttlExpired) {
              safeStatus = 'expired';
              safeError =
                safeError ||
                (!argsIntact
                  ? 'Approval preview expired across reload — ask StudyWeb AI to prepare a fresh preview.'
                  : 'Approval preview expired — ask StudyWeb AI to prepare a fresh preview.');
            }
          }

          return {
            actionId: a.actionId.slice(0, 100),
            ...(typeof a.conversationId === 'string' ? { conversationId: a.conversationId.slice(0, 100) } : {}),
            toolName: a.toolName.slice(0, 80),
            permissionTier,
            validatedArgs: rawValidatedArgs,
            argsHash: a.argsHash.slice(0, 64),
            ...(typeof a.expectedVersion === 'string' && a.expectedVersion
              ? { expectedVersion: a.expectedVersion.slice(0, 120) }
              : {}),
            preview,
            ...(planSteps && planSteps.length > 0 ? { planSteps } : {}),
            status: safeStatus,
            createdAt: typeof a.createdAt === 'number' ? a.createdAt : now,
            updatedAt: typeof a.updatedAt === 'number' ? a.updatedAt : now,
            ...(expiresAt !== undefined ? { expiresAt } : {}),
            ...(typeof a.approvedAt === 'number' ? { approvedAt: a.approvedAt } : {}),
            ...(typeof a.executedAt === 'number' ? { executedAt: a.executedAt } : {}),
            ...(typeof a.resultSummary === 'string' && a.resultSummary
              ? { resultSummary: a.resultSummary.slice(0, 300) }
              : {}),
            ...(typeof a.verificationMessage === 'string' && a.verificationMessage
              ? { verificationMessage: a.verificationMessage.slice(0, 300) }
              : {}),
            ...(safeError ? { error: safeError } : {}),
          };
        })
        .filter((x): x is AgentPendingAction => Boolean(x))
        .slice(0, 20)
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
    ...(decisionMeta ? { decisionMeta } : {}),
    ...(coverageNotice ? { coverageNotice } : {}),
    ...(agentActivities && agentActivities.length > 0 ? { agentActivities } : {}),
    ...(pendingActions && pendingActions.length > 0 ? { pendingActions } : {}),
    ...(m.canResume === true ? { canResume: true } : {}),
    ...(!opts.redactForStorage && m.agentCheckpoint && typeof m.agentCheckpoint === 'object'
      ? { agentCheckpoint: m.agentCheckpoint as AgentTurnCheckpoint }
      : {}),
  };
}

function sanitizeConversation(
  raw: unknown,
  opts: { redactForStorage?: boolean } = {}
): AssistantConversation | null {
  if (!raw || typeof raw !== 'object') return null;
  const c = raw as Record<string, unknown>;
  if (typeof c.id !== 'string' || !c.id) return null;
  const messages = Array.isArray(c.messages)
    ? c.messages
        .map((msg) => sanitizeMessage(msg, opts))
        .filter((x): x is AssistantMessage => Boolean(x))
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
      .map((conv) => sanitizeConversation(conv, { redactForStorage: false }))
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
      .map((conv) => sanitizeConversation(conv, { redactForStorage: true }))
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
