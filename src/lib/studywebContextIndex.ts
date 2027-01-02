/**
 * Decoupled, local-first incremental context index & coverage-aware retrieval
 * engine for StudyWeb.
 *
 * Design guarantees:
 * - ZERO external / AI / embedding API calls for indexing, updating, searching,
 *   or scope selection.
 * - Indexes FULL note contents (never truncating at 1,500 or 3,500 chars),
 *   splitting longer notes cleanly along heading / subsection / section boundaries.
 * - Incremental updates: tracks a fast FNV-1a content fingerprint per source
 *   resource (subject, topic/note, flashcard deck, MCQ deck). Only modified
 *   resources are re-chunked & re-tokenized; deleted resources are purged cleanly.
 * - Retrieval combines BM25 term scoring, heading/subsection matching, title
 *   matching, subject/topic matching, keyword matching, and coverage-aware
 *   diversity balancing across topics (avoiding duplicate passages from one note
 *   while omitting other relevant topics).
 * - Decoupled from chat UI so any StudyWeb feature or future workflow can reuse it.
 */

import type { StructuredNoteData, StudyFlashcard, StudyTopic, WorkspaceData } from '../types.ts';
import type { CloudQuizDeck } from './liveQuizCloud.ts';
import { extractPlainTextFromNote } from './noteSchema.ts';
import {
  isCalloutPoint,
  isCodePoint,
  isMathPoint,
  parseCalloutPoint,
  parseCodePoint,
  parseMathPoint,
} from './noteFormat.ts';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type IndexedResourceKind = 'note' | 'flashcard_deck' | 'mcq_deck';
export type ContextAttachmentScope =
  | 'note'
  | 'topic'
  | 'subject'
  | 'section'
  | 'flashcard_deck'
  | 'mcq_deck';

export type ContextBudgetProfile =
  | 'definition'
  | 'chat'
  | 'notes'
  | 'flashcards'
  | 'mcq'
  | 'broad-subject';

export interface ContextChunk {
  id: string;
  sourceKind: IndexedResourceKind;
  sourceId: string; // topicId, flashcard deck key, or cloud mcq deckId
  subjectId: string;
  subjectName: string;
  topicId?: string;
  topicName: string;
  heading: string;
  subheading?: string;
  content: string;
  keywords: string[];
  /** Approximate token count (~4 chars/token) — always labeled as estimate. */
  estimatedTokens: number;
  /** Pre-tokenized term frequency map for BM25 scoring. */
  tf: Record<string, number>;
  length: number;
  /** Pre-computed normalized heading/title/subject token sets for fast boosting. */
  headingTokens: string[];
  topicTokens: string[];
  subjectTokens: string[];
}

export interface IndexedResourceMeta {
  key: string; // `${kind}:${sourceId}`
  kind: IndexedResourceKind;
  sourceId: string;
  subjectId: string;
  subjectName: string;
  topicId?: string;
  title: string;
  fingerprint: string;
  updatedAt: string;
  chunkIds: string[];
  itemCount?: number;
  totalEstimatedTokens: number;
  headings: string[];
}

export interface IndexedSubjectMeta {
  id: string;
  name: string;
  examBoard?: string;
  topicCount: number;
  noteCount: number;
  flashcardCount: number;
  mcqDeckCount: number;
  topicNames: string[];
}

export interface StudyWebIndexStats {
  resourceCount: number;
  chunkCount: number;
  subjectCount: number;
  totalEstimatedTokens: number;
  lastBuildMs: number;
  lastReindexedResources: number;
  lastRemovedResources: number;
  lastSkippedResources: number;
  version: number;
}

export interface StudyWebContextIndex {
  scopeKey: string;
  subjects: Map<string, IndexedSubjectMeta>;
  resources: Map<string, IndexedResourceMeta>;
  chunks: Map<string, ContextChunk>;
  /** Inverted index: token -> chunkIds containing it. */
  invertedIndex: Map<string, string[]>;
  /** Average chunk length in tokens (for BM25). */
  avgChunkLength: number;
  stats: StudyWebIndexStats;
}

export interface ContextRetrievalOptions {
  /** Maximum number of chunks to return (soft cap alongside token budget). */
  maxChunks?: number;
  /** Explicit token budget for retrieved passages. */
  budgetTokens?: number;
  /** Restrict search strictly to these subject IDs (prevents cross-subject leakage). */
  subjectIds?: string[];
  /** Restrict search strictly to these topic/note IDs. */
  topicIds?: string[];
  /** Restrict search strictly to specific resource keys (`note:id`, `flashcard_deck:id`, `mcq_deck:id`). */
  resourceKeys?: string[];
  /** Restrict search strictly to specific resource kinds BEFORE scoring/truncation. */
  sourceKinds?: IndexedResourceKind[];
  /** Prefer diverse topics/headings over near-duplicate passages from the same note. */
  coverageAware?: boolean;
  /** Minimum relevance score when querying across the whole workspace. */
  minScore?: number;
  /** Enforce minScore even when subjectIds scoping is inferred automatically from the prompt. */
  strictMinScore?: boolean;
  /** Include compact outline of topics when retrieving for a subject scope. */
  includeSubjectOutline?: boolean;
}

export interface ResolvedSubjectDestination {
  subjectId: string;
  subjectName: string;
  matchedBy: 'id' | 'exact_name' | 'preposition_name';
}

export interface ResourceTypeCoverage {
  covered: number;
  total: number;
  omittedNames: string[];
}

export interface ContextCoverageReport {
  scope: 'workspace' | 'subject' | 'topic' | 'selected';
  subjectId?: string;
  subjectName?: string;
  budgetProfile: ContextBudgetProfile;
  budgetTokens: number;
  usedEstimatedTokens: number;
  outlineEstimatedTokens: number;
  chunkEstimatedTokens: number;
  totalAvailableTopics: number;
  coveredTopicIds: string[];
  coveredTopicNames: string[];
  omittedTopicIds: string[];
  omittedTopicNames: string[];
  omittedResourceKeys: string[];
  byType: {
    note: ResourceTypeCoverage;
    flashcard_deck: ResourceTypeCoverage;
    mcq_deck: ResourceTypeCoverage;
  };
  overlappingAttachmentsSkipped: number;
  truncated: boolean;
  needsStagedReview: boolean;
  duplicateChunksSkipped: number;
  summary: string;
}

export interface RetrievedChunkResult {
  chunk: ContextChunk;
  score: number;
  matchedTerms: string[];
}

export interface BuiltContextBundle {
  promptBlock: string;
  chunks: RetrievedChunkResult[];
  subjectOutline?: string;
  destinationSubject?: ResolvedSubjectDestination;
  coverage: ContextCoverageReport;
  estimatedTokens: number;
  /** Lightweight source attribution refs safe to persist in chat messages (NO huge excerpts!). */
  attributions: Array<{
    kind: IndexedResourceKind | 'subject';
    id: string;
    subjectId: string;
    subjectName: string;
    title: string;
    heading?: string;
    itemCount?: number;
    origin?: 'user' | 'auto' | 'destination';
  }>;
}

export interface IndexAttachmentSpec {
  scope: ContextAttachmentScope;
  id: string;
  subjectId?: string;
  subjectName?: string;
  title?: string;
  /** Exact canonical resource keys (`note:<id>`, `flashcard_deck:<key>`, `mcq_deck:<id>`) for section/folder selections. */
  resourceKeys?: string[];
  /** Optional resource-type restriction for section/subject-type selections. */
  resourceTypes?: IndexedResourceKind[];
}

export interface HistoryMessageLike {
  role: 'user' | 'assistant';
  content: string;
  error?: string;
}

export interface OptimizedChatHistoryResult {
  messages: Array<{ role: 'user' | 'assistant'; content: string }>;
  historyTokensEstimate: number;
  droppedMessageCount: number;
}

// ---------------------------------------------------------------------------
// Constants & Tokenization Helpers
// ---------------------------------------------------------------------------

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'about', 'what',
  'when', 'where', 'which', 'how', 'why', 'who', 'make', 'create', 'generate',
  'write', 'give', 'explain', 'help', 'notes', 'note', 'flashcards', 'flashcard',
  'cards', 'card', 'mcq', 'mcqs', 'quiz', 'questions', 'question', 'your', 'our',
  'can', 'you', 'please', 'some', 'more', 'good', 'best', 'using', 'based', 'topic',
  'topics', 'subject', 'all', 'also', 'just', 'like', 'very', 'only', 'have', 'has',
  'had', 'are', 'was', 'were', 'been', 'being', 'will', 'would', 'could', 'should',
  'does', 'did', 'not', 'but', 'its', 'their', 'there', 'then', 'than', 'them',
  'they', 'these', 'those', 'each', 'other', 'such', 'over', 'under', 'between',
  'add', 'saying', 'put', 'save', 'update', 'find', 'show', 'tell', 'new', 'quick',
  'successful', 'folder', 'folders', 'inside', 'onto', 'draft', 'build', 'append',
  'insert', 'jot', 'record', 'edit', 'revise', 'rewrite', 'replace', 'rename',
  'move', 'organise', 'organize', 'list', 'check', 'inspect', 'my', 'me',
]);

function escapeRegexLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Resolve a canonical destination subject from a natural-language user prompt
 * (e.g., "add a note saying successful to biology"). Subject names themselves
 * are kept out of STOP_WORDS so matching remains accurate across subjects.
 */
export function resolveSubjectDestinationFromPrompt(
  index: StudyWebContextIndex,
  query: string
): ResolvedSubjectDestination | null {
  const clean = String(query || '').trim();
  if (!clean) return null;

  const subjects = Array.from(index.subjects.values())
    .filter((s) => s.name.trim().length >= 2)
    .sort((a, b) => b.name.trim().length - a.name.trim().length);

  // Pass 1: Explicit destination preposition ("to biology", "in Biology folder", "under Physics")
  for (const subj of subjects) {
    const escapedName = escapeRegexLiteral(subj.name.trim());
    const prepRe = new RegExp(
      `(?:^|\\s)(?:to|in|into|under|inside|for)\\s+(?:my\\s+|the\\s+)?${escapedName}(?:\\s+(?:subject|folder|notes?))?(?=$|[^a-z0-9])`,
      'i'
    );
    if (prepRe.test(clean)) {
      return {
        subjectId: subj.id,
        subjectName: subj.name,
        matchedBy: 'preposition_name',
      };
    }
  }

  // Pass 2: Direct subject name mention anywhere in the prompt
  for (const subj of subjects) {
    const escapedName = escapeRegexLiteral(subj.name.trim());
    const nameRe = new RegExp(`(^|[^a-z0-9])${escapedName}(?=$|[^a-z0-9])`, 'i');
    if (nameRe.test(clean)) {
      return {
        subjectId: subj.id,
        subjectName: subj.name,
        matchedBy: 'exact_name',
      };
    }
  }

  // Pass 3: Canonical subject ID match if provided verbatim
  for (const subj of subjects) {
    if (subj.id.trim().length < 4) continue;
    const escapedId = escapeRegexLiteral(subj.id.trim());
    const idRe = new RegExp(`(^|[^a-z0-9_])${escapedId}(?=$|[^a-z0-9_])`, 'i');
    if (idRe.test(clean)) {
      return {
        subjectId: subj.id,
        subjectName: subj.name,
        matchedBy: 'id',
      };
    }
  }

  return null;
}

/**
 * Returns true when a prompt is a self-contained write/creation instruction with
 * a destination (e.g. "add a note saying successful to biology") that must NOT
 * auto-attach unrelated workspace notes from other subjects or folders.
 */
export function isDestinationOnlyWritePrompt(
  query: string,
  index?: StudyWebContextIndex
): boolean {
  const clean = String(query || '').trim();
  if (!clean) return false;

  const hasWriteVerb =
    /\b(?:add|create|make|write|save|draft|jot|record|put|insert)\b/i.test(clean);
  if (!hasWriteVerb) return false;

  const asksToInspectOrSynthesizeExisting =
    /\b(?:based\s+on|from\s+my|using\s+my|existing|summari[sz]e|explain|compare|contrast|analy[sz]e|review|search|find|inspect|check|list|show|what|which|how\s+many|append\s+to|update\s+(?:my\s+)?note|edit\s+(?:my\s+)?note)\b/i.test(
      clean
    );
  if (asksToInspectOrSynthesizeExisting) return false;

  const hasLiteralContentCue = /\b(?:saying|titled|called|with\s+text|containing)\b/i.test(clean);
  if (hasLiteralContentCue) return true;

  const resolvedDest = index ? resolveSubjectDestinationFromPrompt(index, clean) : null;
  const hasTargetNoun = /\b(?:note|notes|task|todo|calendar\s+block|flashcard|flashcards)\b/i.test(
    clean
  );
  const hasDestinationPrep = /\b(?:to|in|into|under|inside)\s+(?:my\s+|the\s+)?[a-z]/i.test(clean);
  const hasSynthesisAbout = /\b(?:about|covering|on\s+the\s+topic)\b/i.test(clean);

  return hasTargetNoun && (Boolean(resolvedDest) || hasDestinationPrep) && !hasSynthesisAbout;
}

const TARGET_CHUNK_CHARS = 1_100; // ~275 tokens per chunk — crisp heading-aligned passages
const MAX_CHUNK_CHARS = 1_900; // Hard cap when a single paragraph/table runs long
const CHUNK_OVERLAP_LINES = 1;

export const CONTEXT_BUDGET_TOKENS: Record<ContextBudgetProfile, number> = {
  definition: 900,
  chat: 2_200,
  notes: 3_400,
  flashcards: 3_200,
  mcq: 3_200,
  'broad-subject': 4_800,
};

/**
 * Fast, deterministic token estimate (~4 characters per token for English/Markdown).
 * Always presented as an ESTIMATE — never confused with provider-reported usage.
 */
export function estimateTokens(text: string): number {
  const clean = String(text || '');
  if (!clean) return 0;
  return Math.max(1, Math.ceil(clean.length / 4));
}

/** Fast non-cryptographic FNV-1a 32-bit hash encoded in base-36 for change detection. */
export function fingerprintString(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${(hash >>> 0).toString(36)}_${input.length.toString(36)}`;
}

export function tokenizeText(raw: string, keepShortNumbers = false): string[] {
  const cleaned = String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ');
  const out: string[] = [];
  for (const part of cleaned.split(/[\s-]+/)) {
    if (!part) continue;
    if (part.length < 2) continue;
    if (part.length === 2 && !(keepShortNumbers && /\d/.test(part))) continue;
    if (STOP_WORDS.has(part)) continue;
    out.push(part);
  }
  return out;
}

function buildTermFrequency(tokens: string[]): Record<string, number> {
  const tf: Record<string, number> = {};
  for (const t of tokens) {
    tf[t] = (tf[t] || 0) + 1;
  }
  return tf;
}

function extractTopKeywords(tf: Record<string, number>, max = 12): string[] {
  return Object.entries(tf)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, max)
    .map(([term]) => term);
}

function computeJaccard(a: Record<string, number>, b: Record<string, number>): number {
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length === 0 || bKeys.length === 0) return 0;
  let intersection = 0;
  for (const k of aKeys) {
    if (k in b) intersection += 1;
  }
  const union = aKeys.length + bKeys.length - intersection;
  return union === 0 ? 0 : intersection / union;
}

// ---------------------------------------------------------------------------
// Section-Aware Chunker (FULL Note Content — Never Truncates!)
// ---------------------------------------------------------------------------

interface RawSectionSegment {
  heading: string;
  subheading?: string;
  lines: string[];
}

function cleanNotePointLine(raw: string): string {
  const t = String(raw || '').trim();
  if (!t || t.startsWith('@table-color:') || t === '@divider' || t.startsWith('@image:')) {
    return '';
  }
  if (isCalloutPoint(t)) {
    const c = parseCalloutPoint(t);
    if (c) return `${c.title ? `${c.title}: ` : ''}${c.body}`.trim();
  }
  if (isMathPoint(t)) {
    const m = parseMathPoint(t);
    if (m) return m.label ? `${m.label}: ${m.latex}` : m.latex;
  }
  if (isCodePoint(t)) {
    const c = parseCodePoint(t);
    if (c) return c.code.trim();
  }
  return t
    .replace(/^¶\s+/, '')
    .replace(/^↳\s+/, '  - ')
    .replace(/^⇒\s+/, 'Flow: ')
    .replace(/^@ol:(\d+)\|/, '$1. ')
    .replace(/^@check:1\|/, '[x] ')
    .replace(/^@check:0\|/, '[ ] ')
    .replace(/^@table-caption:/, 'Table: ')
    .replace(/^@flow-caption:/, '')
    .replace(/^📌\s*(?:\[color:[a-z]+\]\s*)?/i, '')
    .trim();
}

function splitNoteIntoHeadingSegments(
  topicName: string,
  note: Partial<StructuredNoteData> | null | undefined
): RawSectionSegment[] {
  if (!note || typeof note !== 'object') return [];
  const segments: RawSectionSegment[] = [];

  if (typeof note.summary === 'string' && note.summary.trim()) {
    segments.push({
      heading: 'Summary',
      lines: [note.summary.trim()],
    });
  }

  const sections = Array.isArray(note.sections) ? note.sections : [];
  if (sections.length > 0) {
    for (const sec of sections) {
      if (!sec || typeof sec !== 'object') continue;
      const baseHeading = (sec.heading || topicName || 'Notes').trim();
      let currentSub: string | undefined;
      let currentLines: string[] = [];

      const flush = () => {
        if (currentLines.length > 0) {
          segments.push({
            heading: baseHeading,
            ...(currentSub ? { subheading: currentSub } : {}),
            lines: currentLines,
          });
          currentLines = [];
        }
      };

      for (const rawPt of sec.points || []) {
        const trimmed = String(rawPt || '').trim();
        if (!trimmed) continue;
        if (trimmed.startsWith('### ')) {
          flush();
          currentSub = trimmed.slice(4).trim();
          continue;
        }
        const cleaned = cleanNotePointLine(trimmed);
        if (cleaned) currentLines.push(cleaned);
      }
      flush();
    }
  } else {
    // Fallback for v2-blocks-only or plain-text notes
    const plain = extractPlainTextFromNote(note);
    if (plain) {
      let currentHeading = topicName || 'Notes';
      let currentLines: string[] = [];
      const flush = () => {
        if (currentLines.length > 0) {
          segments.push({ heading: currentHeading, lines: currentLines });
          currentLines = [];
        }
      };
      for (const line of plain.split(/\n+/)) {
        const hMatch = /^(#{1,3})\s+(.+)$/.exec(line.trim());
        if (hMatch) {
          flush();
          currentHeading = hMatch[2].trim();
        } else if (line.trim()) {
          currentLines.push(line.trim());
        }
      }
      flush();
    }
  }

  if (Array.isArray(note.keyTerms) && note.keyTerms.length > 0) {
    const ktLines = note.keyTerms
      .filter((k) => k && (k.term?.trim() || k.definition?.trim()))
      .map((k) => `${k.term.trim()}: ${k.definition.trim()}`);
    if (ktLines.length > 0) {
      segments.push({ heading: 'Key Terms', lines: ktLines });
    }
  }

  if (typeof note.workedExample === 'string' && note.workedExample.trim()) {
    segments.push({ heading: 'Worked Example', lines: [note.workedExample.trim()] });
  }

  if (typeof note.examTip === 'string' && note.examTip.trim()) {
    segments.push({ heading: 'Exam Tip', lines: [note.examTip.trim()] });
  }

  return segments;
}

function splitLongLine(line: string, maxChars: number): string[] {
  if (line.length <= maxChars) return [line];
  const out: string[] = [];
  let cursor = 0;
  while (cursor < line.length) {
    if (line.length - cursor <= maxChars) {
      out.push(line.slice(cursor).trim());
      break;
    }
    const window = line.slice(cursor, cursor + maxChars);
    let breakAt = Math.max(
      window.lastIndexOf('. '),
      window.lastIndexOf('! '),
      window.lastIndexOf('? '),
      window.lastIndexOf('; '),
      window.lastIndexOf(' ')
    );
    if (breakAt < maxChars * 0.4) breakAt = maxChars;
    else breakAt += 1;
    out.push(line.slice(cursor, cursor + breakAt).trim());
    cursor += breakAt;
  }
  return out.filter(Boolean);
}

function makeChunk(params: {
  id: string;
  sourceKind: IndexedResourceKind;
  sourceId: string;
  subjectId: string;
  subjectName: string;
  topicId?: string;
  topicName: string;
  heading: string;
  subheading?: string;
  content: string;
}): ContextChunk {
  const cleanContent = params.content.trim();
  const headingTokens = tokenizeText([params.heading, params.subheading || ''].join(' '));
  const topicTokens = tokenizeText(params.topicName);
  const subjectTokens = tokenizeText(params.subjectName);
  const contentTokens = tokenizeText(cleanContent, true);
  const tf = buildTermFrequency(contentTokens);
  return {
    id: params.id,
    sourceKind: params.sourceKind,
    sourceId: params.sourceId,
    subjectId: params.subjectId,
    subjectName: params.subjectName,
    ...(params.topicId ? { topicId: params.topicId } : {}),
    topicName: params.topicName,
    heading: params.heading,
    ...(params.subheading ? { subheading: params.subheading } : {}),
    content: cleanContent,
    keywords: extractTopKeywords(tf, 12),
    estimatedTokens: estimateTokens(cleanContent),
    tf,
    length: Math.max(1, contentTokens.length),
    headingTokens,
    topicTokens,
    subjectTokens,
  };
}

function buildChunksForNote(
  topic: StudyTopic,
  subjectName: string
): { chunks: ContextChunk[]; headings: string[] } {
  const segments = splitNoteIntoHeadingSegments(topic.name || 'Untitled note', topic.notes);
  const chunks: ContextChunk[] = [];
  const headings: string[] = [];
  let chunkSeq = 0;

  for (const seg of segments) {
    const label = seg.subheading ? `${seg.heading} › ${seg.subheading}` : seg.heading;
    if (!headings.includes(label)) headings.push(label);

    const expandedLines: string[] = [];
    for (const line of seg.lines) {
      expandedLines.push(...splitLongLine(line, MAX_CHUNK_CHARS));
    }

    let buf: string[] = [];
    let bufLen = 0;

    const emit = () => {
      if (buf.length === 0) return;
      chunkSeq += 1;
      chunks.push(
        makeChunk({
          id: `note:${topic.id}:${chunkSeq}`,
          sourceKind: 'note',
          sourceId: topic.id,
          subjectId: topic.subjectId,
          subjectName,
          topicId: topic.id,
          topicName: topic.name || 'Untitled note',
          heading: seg.heading,
          subheading: seg.subheading,
          content: buf.join('\n'),
        })
      );
    };

    for (const line of expandedLines) {
      const nextLen = bufLen + line.length + 1;
      if (buf.length > 0 && nextLen > TARGET_CHUNK_CHARS) {
        emit();
        const overlap = CHUNK_OVERLAP_LINES > 0 ? buf.slice(-CHUNK_OVERLAP_LINES) : [];
        buf = overlap.join('\n').length < TARGET_CHUNK_CHARS * 0.4 ? [...overlap] : [];
        bufLen = buf.reduce((acc, l) => acc + l.length + 1, 0);
      }
      buf.push(line);
      bufLen += line.length + 1;
    }
    emit();
  }

  return { chunks, headings };
}

function buildChunksForFlashcardDeck(
  deckKey: string,
  subjectId: string,
  subjectName: string,
  sectionName: string,
  cards: StudyFlashcard[]
): { chunks: ContextChunk[]; headings: string[] } {
  const chunks: ContextChunk[] = [];
  let buf: string[] = [];
  let bufLen = 0;
  let seq = 0;

  const emit = () => {
    if (buf.length === 0) return;
    seq += 1;
    chunks.push(
      makeChunk({
        id: `fc:${deckKey}:${seq}`,
        sourceKind: 'flashcard_deck',
        sourceId: deckKey,
        subjectId,
        subjectName,
        topicId: cards[0]?.topicId,
        topicName: sectionName,
        heading: `Flashcards: ${sectionName}`,
        content: buf.join('\n\n'),
      })
    );
  };

  for (const c of cards) {
    const entry = `Q: ${c.q.trim()}\nA: ${c.a.trim()}`;
    if (buf.length > 0 && bufLen + entry.length + 2 > TARGET_CHUNK_CHARS) {
      emit();
      buf = [];
      bufLen = 0;
    }
    buf.push(entry);
    bufLen += entry.length + 2;
  }
  emit();

  return { chunks, headings: [`Flashcards: ${sectionName}`] };
}

function buildChunksForMcqDeck(
  deck: CloudQuizDeck,
  subjectId: string,
  subjectName: string
): { chunks: ContextChunk[]; headings: string[] } {
  const chunks: ContextChunk[] = [];
  let buf: string[] = [];
  let bufLen = 0;
  let seq = 0;

  const emit = () => {
    if (buf.length === 0) return;
    seq += 1;
    chunks.push(
      makeChunk({
        id: `mcq:${deck.id}:${seq}`,
        sourceKind: 'mcq_deck',
        sourceId: deck.id,
        subjectId,
        subjectName,
        topicName: deck.title || 'Untitled MCQ deck',
        heading: `MCQs: ${deck.title || 'Untitled MCQ deck'}`,
        content: buf.join('\n\n'),
      })
    );
  };

  for (const c of deck.cards || []) {
    const opts = c.options?.length ? `\nOptions: ${c.options.join(' | ')}` : '';
    const entry = `Q: ${c.question}${opts}\nAnswer: ${c.answer}`;
    if (buf.length > 0 && bufLen + entry.length + 2 > TARGET_CHUNK_CHARS) {
      emit();
      buf = [];
      bufLen = 0;
    }
    buf.push(entry);
    bufLen += entry.length + 2;
  }
  emit();

  if (chunks.length === 0 && (deck.cardCount || 0) > 0 && (deck.title || subjectName)) {
    chunks.push(
      makeChunk({
        id: `mcq:${deck.id}:meta`,
        sourceKind: 'mcq_deck',
        sourceId: deck.id,
        subjectId,
        subjectName,
        topicName: deck.title || 'Untitled MCQ deck',
        heading: `MCQs: ${deck.title || 'Untitled MCQ deck'} (Metadata only)`,
        content: `MCQ Deck: ${deck.title || 'Untitled MCQ deck'}\nSubject: ${subjectName}\nQuestions: ${deck.cardCount} (question contents not loaded)`,
      })
    );
  }

  return { chunks, headings: [`MCQs: ${deck.title || 'Untitled MCQ deck'}`] };
}

// ---------------------------------------------------------------------------
// Incremental Index Construction & Updating
// ---------------------------------------------------------------------------

export function createEmptyContextIndex(scopeKey = 'default'): StudyWebContextIndex {
  return {
    scopeKey,
    subjects: new Map(),
    resources: new Map(),
    chunks: new Map(),
    invertedIndex: new Map(),
    avgChunkLength: 1,
    stats: {
      resourceCount: 0,
      chunkCount: 0,
      subjectCount: 0,
      totalEstimatedTokens: 0,
      lastBuildMs: 0,
      lastReindexedResources: 0,
      lastRemovedResources: 0,
      lastSkippedResources: 0,
      version: 0,
    },
  };
}

function addChunkToInvertedIndex(inv: Map<string, string[]>, chunk: ContextChunk): void {
  const uniqueTerms = new Set<string>([
    ...Object.keys(chunk.tf),
    ...chunk.headingTokens,
    ...chunk.topicTokens,
    ...chunk.subjectTokens,
  ]);
  for (const term of uniqueTerms) {
    const list = inv.get(term);
    if (list) list.push(chunk.id);
    else inv.set(term, [chunk.id]);
  }
}

function removeChunkFromInvertedIndex(inv: Map<string, string[]>, chunk: ContextChunk): void {
  const uniqueTerms = new Set<string>([
    ...Object.keys(chunk.tf),
    ...chunk.headingTokens,
    ...chunk.topicTokens,
    ...chunk.subjectTokens,
  ]);
  for (const term of uniqueTerms) {
    const list = inv.get(term);
    if (!list) continue;
    const idx = list.indexOf(chunk.id);
    if (idx !== -1) {
      list.splice(idx, 1);
      if (list.length === 0) inv.delete(term);
    }
  }
}

function computeResourceFingerprintForTopic(topic: StudyTopic, subjectName: string): string {
  const note = topic.notes;
  const payload = JSON.stringify({
    name: topic.name || '',
    subjectId: topic.subjectId || '',
    subjectName,
    noteFolderId: topic.noteFolderId || '',
    noteParentTopicId: topic.noteParentTopicId || '',
    tags: topic.tags || [],
    confidence: topic.confidence || 0,
    updatedAt: note?.updatedAt || '',
    summary: note?.summary || '',
    sections: note?.sections || [],
    keyTerms: note?.keyTerms || [],
    examTip: note?.examTip || '',
    workedExample: note?.workedExample || '',
    // Include blocks only when sections are empty to keep hashing ultra-fast
    blocks: !note?.sections?.length && Array.isArray(note?.blocks) ? note.blocks : undefined,
  });
  return fingerprintString(payload);
}

/**
 * Incrementally sync an existing StudyWebContextIndex against the latest
 * WorkspaceData and MCQ decks. Unchanged resources are reused verbatim.
 * Deleted resources and their inverted-index postings are cleanly removed.
 */
export function updateStudyWebContextIndex(
  existing: StudyWebContextIndex | null,
  workspace: WorkspaceData,
  mcqDecks: CloudQuizDeck[] = [],
  scopeKey = existing?.scopeKey || 'default'
): StudyWebContextIndex {
  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const base =
    existing && existing.scopeKey === scopeKey
      ? existing
      : createEmptyContextIndex(scopeKey);

  const subjectById = new Map<string, { id: string; name: string; examBoard?: string }>();
  const subjectIdByLowerName = new Map<string, string>();
  for (const s of workspace.subjects || []) {
    subjectById.set(s.id, { id: s.id, name: s.name, examBoard: s.examBoard });
    subjectIdByLowerName.set(s.name.trim().toLowerCase(), s.id);
  }

  const nextSubjects = new Map<string, IndexedSubjectMeta>();
  for (const s of workspace.subjects || []) {
    nextSubjects.set(s.id, {
      id: s.id,
      name: s.name,
      examBoard: s.examBoard,
      topicCount: 0,
      noteCount: 0,
      flashcardCount: 0,
      mcqDeckCount: 0,
      topicNames: [],
    });
  }

  const seenKeys = new Set<string>();
  let reindexed = 0;
  let skipped = 0;
  let removed = 0;

  const upsertResource = (
    key: string,
    fingerprint: string,
    build: () => {
      meta: Omit<IndexedResourceMeta, 'chunkIds' | 'fingerprint' | 'totalEstimatedTokens' | 'headings'>;
      chunks: ContextChunk[];
      headings: string[];
    }
  ) => {
    seenKeys.add(key);
    const prev = base.resources.get(key);
    if (prev && prev.fingerprint === fingerprint) {
      skipped += 1;
      return;
    }

    // Remove previous chunks for this resource before inserting updated ones
    if (prev) {
      for (const cid of prev.chunkIds) {
        const oldChunk = base.chunks.get(cid);
        if (oldChunk) {
          removeChunkFromInvertedIndex(base.invertedIndex, oldChunk);
          base.chunks.delete(cid);
        }
      }
    }

    const built = build();
    if (built.chunks.length === 0) {
      base.resources.delete(key);
      return;
    }

    let totalEst = 0;
    const chunkIds: string[] = [];
    for (const chunk of built.chunks) {
      base.chunks.set(chunk.id, chunk);
      addChunkToInvertedIndex(base.invertedIndex, chunk);
      chunkIds.push(chunk.id);
      totalEst += chunk.estimatedTokens;
    }

    base.resources.set(key, {
      ...built.meta,
      fingerprint,
      chunkIds,
      totalEstimatedTokens: totalEst,
      headings: built.headings,
    });
    reindexed += 1;
  };

  // 1. Notes / Topics (FULL content, never truncated)
  for (const topic of workspace.topics || []) {
    if (topic.taskOnly) continue;
    const subjName = subjectById.get(topic.subjectId)?.name || 'Notes';
    const subjMeta = nextSubjects.get(topic.subjectId);
    if (subjMeta) {
      subjMeta.topicCount += 1;
      if (!subjMeta.topicNames.includes(topic.name)) subjMeta.topicNames.push(topic.name);
    }
    const key = `note:${topic.id}`;
    const fp = computeResourceFingerprintForTopic(topic, subjName);
    upsertResource(key, fp, () => {
      const { chunks, headings } = buildChunksForNote(topic, subjName);
      return {
        meta: {
          key,
          kind: 'note',
          sourceId: topic.id,
          subjectId: topic.subjectId,
          subjectName: subjName,
          topicId: topic.id,
          title: topic.name || 'Untitled note',
          updatedAt: topic.notes?.updatedAt || topic.createdAt || '',
        },
        chunks,
        headings,
      };
    });
    if (subjMeta && base.resources.has(key)) subjMeta.noteCount += 1;
  }

  // 2. Flashcard decks grouped by (subjectId, explicit sourceMcqDeckId lineage OR lower sectionName)
  // Matches `contentLibrary.ts` / `resourceHierarchy.ts` so same-title decks NEVER collide.
  const fcGroups = new Map<
    string,
    { subjectId: string; sectionName: string; sourceMcqDeckId?: string; cards: StudyFlashcard[] }
  >();
  for (const card of workspace.flashcards || []) {
    const sid = card.subjectId || '';
    const sectionName = (card.sectionName || 'General').trim() || 'General';
    const linkedMcqId = card.sourceMcqDeckId?.trim() || undefined;
    const deckKey = linkedMcqId
      ? `${sid}::mcq:${linkedMcqId}`
      : `${sid}::${sectionName.toLowerCase()}`;
    const existingGroup = fcGroups.get(deckKey);
    if (existingGroup) existingGroup.cards.push(card);
    else {
      fcGroups.set(deckKey, {
        subjectId: sid,
        sectionName,
        ...(linkedMcqId ? { sourceMcqDeckId: linkedMcqId } : {}),
        cards: [card],
      });
    }

    const subjMeta = nextSubjects.get(sid);
    if (subjMeta) subjMeta.flashcardCount += 1;
  }

  for (const [deckKey, group] of fcGroups.entries()) {
    const subjName = subjectById.get(group.subjectId)?.name || 'Flashcards';
    const key = `flashcard_deck:${deckKey}`;
    const fp = fingerprintString(
      JSON.stringify({
        subjName,
        sectionName: group.sectionName,
        sourceMcqDeckId: group.sourceMcqDeckId || '',
        cards: group.cards.map((c) => [c.id, c.q, c.a]),
      })
    );
    upsertResource(key, fp, () => {
      const { chunks, headings } = buildChunksForFlashcardDeck(
        deckKey,
        group.subjectId,
        subjName,
        group.sectionName,
        group.cards
      );
      return {
        meta: {
          key,
          kind: 'flashcard_deck',
          sourceId: deckKey,
          subjectId: group.subjectId,
          subjectName: subjName,
          title: group.sectionName,
          updatedAt: '',
          itemCount: group.cards.length,
        },
        chunks,
        headings,
      };
    });
  }

  // 3. MCQ decks
  for (const deck of mcqDecks) {
    const subjLabel = deck.subject || 'General';
    const resolvedSubjectId = subjectIdByLowerName.get(subjLabel.trim().toLowerCase()) || '';
    const subjMeta = resolvedSubjectId ? nextSubjects.get(resolvedSubjectId) : undefined;
    if (subjMeta) subjMeta.mcqDeckCount += 1;

    const key = `mcq_deck:${deck.id}`;
    const fp = fingerprintString(
      JSON.stringify({
        id: deck.id,
        title: deck.title || '',
        subject: subjLabel,
        sections: deck.sections || [],
        cardCount: deck.cardCount || 0,
        cards: (deck.cards || []).map((c) => [c.id || '', c.question, c.answer, c.options || [], c.correctIndex ?? -1]),
      })
    );
    upsertResource(key, fp, () => {
      const { chunks, headings } = buildChunksForMcqDeck(deck, resolvedSubjectId, subjLabel);
      return {
        meta: {
          key,
          kind: 'mcq_deck',
          sourceId: deck.id,
          subjectId: resolvedSubjectId,
          subjectName: subjLabel,
          title: deck.title || 'Untitled MCQ deck',
          updatedAt: String(deck.updatedAt || ''),
          itemCount: deck.cardCount || deck.cards?.length || 0,
        },
        chunks,
        headings,
      };
    });
  }

  // 4. Purge deleted resources & obsolete chunks
  for (const [key, meta] of Array.from(base.resources.entries())) {
    if (seenKeys.has(key)) continue;
    for (const cid of meta.chunkIds) {
      const oldChunk = base.chunks.get(cid);
      if (oldChunk) {
        removeChunkFromInvertedIndex(base.invertedIndex, oldChunk);
        base.chunks.delete(cid);
      }
    }
    base.resources.delete(key);
    removed += 1;
  }

  // Recompute summary stats & average chunk length
  let totalLen = 0;
  let totalTokens = 0;
  for (const chunk of base.chunks.values()) {
    totalLen += chunk.length;
    totalTokens += chunk.estimatedTokens;
  }
  base.avgChunkLength = base.chunks.size > 0 ? totalLen / base.chunks.size : 1;
  base.subjects = nextSubjects;

  const finishedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  base.stats = {
    resourceCount: base.resources.size,
    chunkCount: base.chunks.size,
    subjectCount: nextSubjects.size,
    totalEstimatedTokens: totalTokens,
    lastBuildMs: Math.max(0, finishedAt - startedAt),
    lastReindexedResources: reindexed,
    lastRemovedResources: removed,
    lastSkippedResources: skipped,
    version: base.stats.version + (reindexed > 0 || removed > 0 ? 1 : 0),
  };

  return base;
}

/**
 * Reusable cache keyed by account/workspace scope so switching conversations
 * or navigating between StudyWeb tabs never rebuilds the entire index from scratch.
 */
const INDEX_CACHE = new Map<string, StudyWebContextIndex>();

export function getOrUpdateSharedContextIndex(
  scopeKey: string,
  workspace: WorkspaceData,
  mcqDecks: CloudQuizDeck[] = []
): StudyWebContextIndex {
  const existing = INDEX_CACHE.get(scopeKey) ?? null;
  const updated = updateStudyWebContextIndex(existing, workspace, mcqDecks, scopeKey);
  INDEX_CACHE.set(scopeKey, updated);
  return updated;
}

export function clearSharedContextIndex(scopeKey?: string): void {
  if (scopeKey) INDEX_CACHE.delete(scopeKey);
  else INDEX_CACHE.clear();
}

// ---------------------------------------------------------------------------
// Task-Adaptive Budget Selection
// ---------------------------------------------------------------------------

export function classifyContextBudgetProfile(params: {
  query: string;
  outputMode?: 'auto' | 'none' | 'note' | 'flashcards' | 'mcq';
  hasSubjectAttachment?: boolean;
}): ContextBudgetProfile {
  if (params.hasSubjectAttachment) return 'broad-subject';
  if (params.outputMode === 'note') return 'notes';
  if (params.outputMode === 'flashcards') return 'flashcards';
  if (params.outputMode === 'mcq') return 'mcq';

  const q = params.query.trim().toLowerCase();
  const isSimpleDefinition =
    q.length < 90 &&
    /^(what is|define|definition of|meaning of|what does .+ mean|formula for|si unit of|who is|when did)\b/.test(
      q
    );
  if (isSimpleDefinition) return 'definition';

  if (/\b(whole subject|entire subject|all topics|full syllabus|everything in|revision plan|overview of)\b/.test(q)) {
    return 'broad-subject';
  }
  return 'chat';
}

// ---------------------------------------------------------------------------
// Hybrid BM25 + Structure-Boosted + Coverage-Aware Retrieval
// ---------------------------------------------------------------------------

function chunkMatchesFilter(chunk: ContextChunk, opts: ContextRetrievalOptions): boolean {
  if (opts.sourceKinds && opts.sourceKinds.length > 0 && !opts.sourceKinds.includes(chunk.sourceKind)) {
    return false;
  }
  if (opts.subjectIds && opts.subjectIds.length > 0 && !opts.subjectIds.includes(chunk.subjectId)) {
    return false;
  }
  if (opts.topicIds && opts.topicIds.length > 0) {
    const matchTopic =
      (chunk.topicId && opts.topicIds.includes(chunk.topicId)) ||
      (chunk.sourceKind === 'note' && opts.topicIds.includes(chunk.sourceId));
    if (!matchTopic) return false;
  }
  if (opts.resourceKeys && opts.resourceKeys.length > 0) {
    const key = `${chunk.sourceKind}:${chunk.sourceId}`;
    if (!opts.resourceKeys.includes(key)) return false;
  }
  return true;
}

function scoreChunkBm25(
  chunk: ContextChunk,
  queryTerms: string[],
  idfMap: Map<string, number>,
  avgLen: number
): { score: number; matchedTerms: string[] } {
  const k1 = 1.4;
  const b = 0.72;
  let score = 0;
  const matched: string[] = [];

  for (const term of queryTerms) {
    const idf = idfMap.get(term) ?? 0.5;
    const freq = chunk.tf[term] || 0;
    const inHeading = chunk.headingTokens.includes(term);
    const inTopic = chunk.topicTokens.includes(term);
    const inSubject = chunk.subjectTokens.includes(term);

    if (freq > 0) {
      const denom = freq + k1 * (1 - b + b * (chunk.length / Math.max(1, avgLen)));
      score += idf * ((freq * (k1 + 1)) / denom);
    }
    if (inHeading) score += idf * 1.9;
    if (inTopic) score += idf * 2.4;
    if (inSubject) score += idf * 1.3;

    if (freq > 0 || inHeading || inTopic || inSubject) {
      matched.push(term);
    }
  }

  return { score, matchedTerms: matched };
}

/**
 * Retrieve ranked, deduplicated, coverage-balanced passages from the index.
 * Strictly respects subject/topic/resource/sourceKind filters BEFORE scoring and truncation.
 */
export function retrieveChunksFromIndex(
  index: StudyWebContextIndex,
  query: string,
  opts: ContextRetrievalOptions = {}
): {
  results: RetrievedChunkResult[];
  duplicateChunksSkipped: number;
  truncated: boolean;
  totalCandidates: number;
  exhaustive: boolean;
} {
  const maxChunks = opts.maxChunks ?? 10;
  const budgetTokens = opts.budgetTokens ?? 2_400;
  const coverageAware = opts.coverageAware !== false;
  const minScore = opts.minScore ?? 0;

  const queryTerms = Array.from(new Set(tokenizeText(query, true)));
  const totalDocs = Math.max(1, index.chunks.size);

  // Gather candidate chunk IDs using the inverted index when querying freely
  let candidates: ContextChunk[];
  const hasExplicitScope = Boolean(
    (opts.subjectIds && opts.subjectIds.length > 0) ||
      (opts.topicIds && opts.topicIds.length > 0) ||
      (opts.resourceKeys && opts.resourceKeys.length > 0)
  );

  if (queryTerms.length > 0 && !hasExplicitScope) {
    const candidateIds = new Set<string>();
    for (const term of queryTerms) {
      const postings = index.invertedIndex.get(term);
      if (postings) {
        for (const id of postings) candidateIds.add(id);
      }
    }
    candidates = [];
    for (const id of candidateIds) {
      const ch = index.chunks.get(id);
      if (ch && chunkMatchesFilter(ch, opts)) candidates.push(ch);
    }
  } else {
    candidates = [];
    for (const ch of index.chunks.values()) {
      if (chunkMatchesFilter(ch, opts)) candidates.push(ch);
    }
  }

  if (candidates.length === 0) {
    return {
      results: [],
      duplicateChunksSkipped: 0,
      truncated: false,
      totalCandidates: 0,
      exhaustive: true,
    };
  }

  // Compute IDF for query terms
  const idfMap = new Map<string, number>();
  for (const term of queryTerms) {
    const df = index.invertedIndex.get(term)?.length ?? 0;
    const idf = Math.log(1 + (totalDocs - df + 0.5) / (df + 0.5));
    idfMap.set(term, Math.max(0.2, idf));
  }

  const scored: RetrievedChunkResult[] = [];
  for (const chunk of candidates) {
    if (queryTerms.length === 0) {
      // No search terms (e.g., attaching a whole subject/note cleanly) -> preserve natural order
      scored.push({ chunk, score: 1, matchedTerms: [] });
    } else {
      const { score, matchedTerms } = scoreChunkBm25(
        chunk,
        queryTerms,
        idfMap,
        index.avgChunkLength
      );
      if (opts.strictMinScore) {
        if (score >= minScore && matchedTerms.length > 0) {
          scored.push({ chunk, score, matchedTerms });
        }
      } else if (hasExplicitScope || score >= minScore) {
        scored.push({ chunk, score, matchedTerms });
      }
    }
  }

  // If explicit user attachment had a query where no chunks matched terms strongly, keep scoped chunks
  // with baseline score so whole-subject/note attachments remain useful (skip when strictMinScore is set).
  const pool =
    scored.length > 0
      ? scored
      : hasExplicitScope && !opts.strictMinScore
        ? candidates.map((chunk) => ({ chunk, score: 0.1, matchedTerms: [] }))
        : [];

  if (pool.length === 0) {
    return {
      results: [],
      duplicateChunksSkipped: 0,
      truncated: false,
      totalCandidates: 0,
      exhaustive: true,
    };
  }

  pool.sort((a, b) => b.score - a.score || a.chunk.id.localeCompare(b.chunk.id));

  // Coverage-aware & deduplicating greedy selection
  const selected: RetrievedChunkResult[] = [];
  const remaining = [...pool];
  const topicCounts = new Map<string, number>();
  const resourceCounts = new Map<string, number>();
  let usedTokens = 0;
  let duplicateChunksSkipped = 0;
  let truncated = false;

  while (selected.length < maxChunks && remaining.length > 0) {
    let bestIdx = 0;
    let bestAdjusted = -Infinity;

    for (let i = 0; i < remaining.length; i += 1) {
      const cand = remaining[i];
      const topicKey = `${cand.chunk.subjectId}::${cand.chunk.topicId || cand.chunk.sourceId}`;
      const resKey = `${cand.chunk.sourceKind}:${cand.chunk.sourceId}`;
      const tCount = topicCounts.get(topicKey) || 0;
      const rCount = resourceCounts.get(resKey) || 0;

      let adjusted = cand.score;
      if (coverageAware) {
        // Strong diversity boost for uncovered topics when balancing across a subject
        if (tCount === 0) adjusted += queryTerms.length === 0 ? 10 : Math.max(1.5, cand.score * 0.45);
        else adjusted *= 1 / (1 + tCount * 0.55);

        if (rCount > 1) adjusted *= 0.85;
      }

      if (adjusted > bestAdjusted) {
        bestAdjusted = adjusted;
        bestIdx = i;
      }
    }

    const [pick] = remaining.splice(bestIdx, 1);

    // Near-duplicate suppression (high Jaccard overlap with an already picked chunk)
    const isNearDuplicate = selected.some(
      (s) =>
        s.chunk.sourceKind === pick.chunk.sourceKind &&
        computeJaccard(s.chunk.tf, pick.chunk.tf) >= 0.82
    );
    if (isNearDuplicate) {
      duplicateChunksSkipped += 1;
      continue;
    }

    const nextTokens = usedTokens + pick.chunk.estimatedTokens;
    if (selected.length > 0 && nextTokens > budgetTokens) {
      truncated = true;
      continue;
    }

    selected.push(pick);
    usedTokens = nextTokens;

    const topicKey = `${pick.chunk.subjectId}::${pick.chunk.topicId || pick.chunk.sourceId}`;
    const resKey = `${pick.chunk.sourceKind}:${pick.chunk.sourceId}`;
    topicCounts.set(topicKey, (topicCounts.get(topicKey) || 0) + 1);
    resourceCounts.set(resKey, (resourceCounts.get(resKey) || 0) + 1);
  }

  if (remaining.length > 0) {
    truncated = true;
  }

  return {
    results: selected,
    duplicateChunksSkipped,
    truncated,
    totalCandidates: pool.length,
    exhaustive: !truncated,
  };
}

// ---------------------------------------------------------------------------
// High-Level Context Bundle Builder (Supports Note / Multi-Note / Topic / Subject)
// ---------------------------------------------------------------------------

function formatChunkPassageBlock(chunk: ContextChunk): string {
  const headingLabel = chunk.subheading
    ? `${chunk.heading} › ${chunk.subheading}`
    : chunk.heading;
  return `[${chunk.sourceKind} | ${chunk.subjectName} | ${chunk.topicName} — ${headingLabel}]\n${chunk.content}`;
}

export function buildContextBundleForPrompt(params: {
  index: StudyWebContextIndex;
  query: string;
  attachments?: IndexAttachmentSpec[];
  outputMode?: 'auto' | 'none' | 'note' | 'flashcards' | 'mcq';
  budgetTokensOverride?: number;
}): BuiltContextBundle {
  const attachments = params.attachments || [];
  const hasSubjectAttachment = attachments.some((a) => a.scope === 'subject');
  const budgetProfile = classifyContextBudgetProfile({
    query: params.query,
    outputMode: params.outputMode,
    hasSubjectAttachment,
  });
  // ONE enforceable global context-token budget across ALL selected scopes combined
  const budgetTokens = Math.max(
    120,
    params.budgetTokensOverride ?? CONTEXT_BUDGET_TOKENS[budgetProfile]
  );

  // -------------------------------------------------------------------------
  // 1. Expand & deduplicate overlapping attachment scopes using canonical IDs
  // -------------------------------------------------------------------------
  const subjectIds = new Set<string>();
  const topicIds = new Set<string>();
  const resourceKeys = new Set<string>();
  const seenAttachmentKeys = new Set<string>();
  let overlappingAttachmentsSkipped = 0;

  for (const att of attachments) {
    if (att.scope === 'subject') {
      const k = `subject:${att.id}`;
      if (seenAttachmentKeys.has(k)) {
        overlappingAttachmentsSkipped += 1;
        continue;
      }
      seenAttachmentKeys.add(k);
      subjectIds.add(att.id);
    }
  }

  for (const att of attachments) {
    if (att.scope === 'subject') continue;

    // Normalize section / multi-resource attachments into exact resourceKeys
    if (att.scope === 'section') {
      const explicitKeys = att.resourceKeys || [];
      const typeSet =
        att.resourceTypes && att.resourceTypes.length > 0 ? new Set(att.resourceTypes) : null;
      let addedAny = false;
      for (const rk of explicitKeys) {
        const resMeta = params.index.resources.get(rk);
        if (!resMeta) continue;
        if (typeSet && !typeSet.has(resMeta.kind)) continue;
        if (subjectIds.has(resMeta.subjectId) || resourceKeys.has(rk)) {
          overlappingAttachmentsSkipped += 1;
          continue;
        }
        resourceKeys.add(rk);
        addedAny = true;
      }
      if (!addedAny && explicitKeys.length > 0) {
        // Every resource in this section was already covered by an attached subject or another scope
        continue;
      }
      continue;
    }

    if (att.scope === 'topic') {
      const attSubj = att.subjectId ?? params.index.resources.get(`note:${att.id}`)?.subjectId;
      if (attSubj !== undefined && subjectIds.has(attSubj)) {
        overlappingAttachmentsSkipped += 1;
        continue;
      }
      if (topicIds.has(att.id)) {
        overlappingAttachmentsSkipped += 1;
        continue;
      }
      topicIds.add(att.id);
      continue;
    }

    const rk =
      att.scope === 'note'
        ? `note:${att.id}`
        : att.scope === 'flashcard_deck'
          ? `flashcard_deck:${att.id}`
          : `mcq_deck:${att.id}`;

    // Skip exact duplicate or child already inside an attached entire subject!
    const resMeta = params.index.resources.get(rk);
    const ownerSubjId = resMeta?.subjectId ?? att.subjectId;
    if (resourceKeys.has(rk) || (ownerSubjId !== undefined && subjectIds.has(ownerSubjId))) {
      overlappingAttachmentsSkipped += 1;
      continue;
    }
    // Check legacy noteId match if attached via topic
    if (att.scope === 'note' && topicIds.has(att.id)) {
      overlappingAttachmentsSkipped += 1;
      continue;
    }
    resourceKeys.add(rk);
  }

  const scopeKind: ContextCoverageReport['scope'] = hasSubjectAttachment
    ? 'subject'
    : topicIds.size > 0 && resourceKeys.size === 0
      ? 'topic'
      : attachments.length > 0
        ? 'selected'
        : 'workspace';

  // Build exact inventory of all resources in the user's selected scope (across ALL 3 types!)
  const scopeResourcesMap = new Map<string, IndexedResourceMeta>();
  if (attachments.length > 0) {
    for (const sid of subjectIds) {
      for (const r of params.index.resources.values()) {
        if (r.subjectId === sid) scopeResourcesMap.set(r.key, r);
      }
    }
    for (const tid of topicIds) {
      for (const r of params.index.resources.values()) {
        if (r.topicId === tid || (r.kind === 'note' && r.sourceId === tid)) {
          scopeResourcesMap.set(r.key, r);
        }
      }
    }
    for (const rk of resourceKeys) {
      const r = params.index.resources.get(rk);
      if (r) scopeResourcesMap.set(r.key, r);
    }
  }

  let primarySubjectId: string | undefined;
  let primarySubjectName: string | undefined;
  for (const sid of subjectIds) {
    const sMeta = params.index.subjects.get(sid);
    if (sMeta) {
      primarySubjectId = sMeta.id;
      primarySubjectName = sMeta.name;
      break;
    }
  }

  // -------------------------------------------------------------------------
  // 2. Build compact subject outline capped proportionally inside the budget
  // -------------------------------------------------------------------------
  let subjectOutline: string | undefined;
  let outlineEstimatedTokens = 0;

  if (hasSubjectAttachment) {
    const maxOutlineChars = Math.max(240, Math.floor(budgetTokens * 4 * 0.25));
    const outlineLines: string[] = [];
    for (const sid of subjectIds) {
      const sMeta = params.index.subjects.get(sid);
      if (!sMeta) continue;
      const subjResources = Array.from(params.index.resources.values()).filter(
        (r) => r.subjectId === sid
      );
      const noteResources = subjResources.filter((r) => r.kind === 'note');
      const fcCount = subjResources.filter((r) => r.kind === 'flashcard_deck').length;
      const mcqCount = subjResources.filter((r) => r.kind === 'mcq_deck').length;
      const header = `Subject outline: ${sMeta.name} (${noteResources.length} notes, ${fcCount} flashcard decks, ${mcqCount} MCQ decks)`;
      const lines = [header];
      let usedChars = header.length;
      let listed = 0;
      for (const r of noteResources) {
        const hs = r.headings.slice(0, 2).join(', ');
        const line = `- ${r.title}${hs ? ` (${hs})` : ''}`;
        if (usedChars + line.length + 1 > maxOutlineChars && listed >= 2) {
          lines.push(`- …and ${noteResources.length - listed} more notes`);
          break;
        }
        lines.push(line);
        usedChars += line.length + 1;
        listed += 1;
      }
      outlineLines.push(lines.join('\n'));
    }
    if (outlineLines.length > 0) {
      const rawOutline = outlineLines.join('\n\n');
      subjectOutline =
        rawOutline.length > maxOutlineChars + 120
          ? `${rawOutline.slice(0, maxOutlineChars).trim()}…`
          : rawOutline;
      outlineEstimatedTokens = estimateTokens(subjectOutline);
    }
  }

  // Reserve space for potential coverage note trailer BEFORE selecting chunks
  const reservedMetadataTokens = hasSubjectAttachment || scopeResourcesMap.size > 1
    ? Math.min(120, Math.floor(budgetTokens * 0.16))
    : 0;
  const remainingChunkBudget = Math.max(80, budgetTokens - outlineEstimatedTokens - reservedMetadataTokens);

  // -------------------------------------------------------------------------
  // 3. Gather deduplicated candidate pool across ALL active scopes
  // -------------------------------------------------------------------------
  const resolvedDestination =
    attachments.length === 0
      ? resolveSubjectDestinationFromPrompt(params.index, params.query)
      : null;

  if (attachments.length === 0 && isDestinationOnlyWritePrompt(params.query, params.index)) {
    const destAttr: BuiltContextBundle['attributions'] = resolvedDestination
      ? [
          {
            kind: 'subject',
            id: resolvedDestination.subjectId,
            subjectId: resolvedDestination.subjectId,
            subjectName: resolvedDestination.subjectName,
            title: resolvedDestination.subjectName,
            origin: 'destination',
          },
        ]
      : [];
    return {
      promptBlock: '',
      chunks: [],
      ...(resolvedDestination ? { destinationSubject: resolvedDestination } : {}),
      coverage: {
        scope: 'workspace',
        ...(resolvedDestination
          ? {
              subjectId: resolvedDestination.subjectId,
              subjectName: resolvedDestination.subjectName,
            }
          : {}),
        budgetProfile,
        budgetTokens,
        usedEstimatedTokens: 0,
        outlineEstimatedTokens: 0,
        chunkEstimatedTokens: 0,
        totalAvailableTopics: 0,
        coveredTopicIds: [],
        coveredTopicNames: [],
        omittedTopicIds: [],
        omittedTopicNames: [],
        omittedResourceKeys: [],
        byType: {
          note: { covered: 0, total: 0, omittedNames: [] },
          flashcard_deck: { covered: 0, total: 0, omittedNames: [] },
          mcq_deck: { covered: 0, total: 0, omittedNames: [] },
        },
        overlappingAttachmentsSkipped: 0,
        truncated: false,
        needsStagedReview: false,
        duplicateChunksSkipped: 0,
        summary: resolvedDestination
          ? `Destination subject: ${resolvedDestination.subjectName} (no unrelated context retrieved).`
          : 'No matching StudyWeb context included.',
      },
      estimatedTokens: 0,
      attributions: destAttr,
    };
  }

  const queryTerms = Array.from(new Set(tokenizeText(params.query, true)));
  const maxPoolChunks =
    budgetProfile === 'definition'
      ? 3
      : budgetProfile === 'broad-subject'
        ? 40
        : budgetProfile === 'chat'
          ? 12
          : 24;

  const candidateScoreMap = new Map<string, RetrievedChunkResult>();
  if (attachments.length === 0) {
    // If prompt names an existing subject, restrict unattached retrieval strictly to that subject
    // and drop chunks whose only overlap is the subject name itself unless user asked for subject overview.
    const subjectNameTokens = resolvedDestination
      ? new Set(tokenizeText(resolvedDestination.subjectName))
      : null;
    const nonSubjectTerms = subjectNameTokens
      ? queryTerms.filter((t) => !subjectNameTokens.has(t))
      : queryTerms;
    const wantsBroadOverview =
      /\b(?:entire\s+subject|whole\s+subject|all\s+topics|overview|summary\s+of|what\s+notes)\b/i.test(
        params.query
      );

    if (!resolvedDestination || nonSubjectTerms.length > 0 || wantsBroadOverview) {
      const res = retrieveChunksFromIndex(params.index, params.query, {
        ...(resolvedDestination ? { subjectIds: [resolvedDestination.subjectId] } : {}),
        maxChunks: maxPoolChunks,
        budgetTokens: Number.MAX_SAFE_INTEGER,
        coverageAware: Boolean(resolvedDestination),
        minScore: resolvedDestination ? 1.8 : 2.1,
        strictMinScore: true,
      });
      for (const r of res.results) {
        if (
          resolvedDestination &&
          !wantsBroadOverview &&
          nonSubjectTerms.length > 0 &&
          !r.matchedTerms.some((t) => nonSubjectTerms.includes(t))
        ) {
          continue;
        }
        candidateScoreMap.set(r.chunk.id, r);
      }
    }
  } else {
    const filterBuckets: ContextRetrievalOptions[] = [];
    if (subjectIds.size > 0) {
      filterBuckets.push({ subjectIds: Array.from(subjectIds), coverageAware: true });
    }
    if (topicIds.size > 0) {
      filterBuckets.push({ topicIds: Array.from(topicIds), coverageAware: true });
    }
    if (resourceKeys.size > 0) {
      filterBuckets.push({ resourceKeys: Array.from(resourceKeys), coverageAware: true });
    }
    for (const filterOpts of filterBuckets) {
      const res = retrieveChunksFromIndex(params.index, params.query, {
        ...filterOpts,
        budgetTokens: Number.MAX_SAFE_INTEGER,
        maxChunks: maxPoolChunks,
      });
      for (const r of res.results) {
        const prev = candidateScoreMap.get(r.chunk.id);
        if (!prev || r.score > prev.score) {
          candidateScoreMap.set(r.chunk.id, r);
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // 4. ONE global, budget-enforcing, coverage-balanced selection pass
  //    (prevents any single giant resource from hogging the shared budget!)
  // -------------------------------------------------------------------------
  const remaining = Array.from(candidateScoreMap.values()).sort(
    (a, b) => b.score - a.score || a.chunk.id.localeCompare(b.chunk.id)
  );
  const distinctResourceCount = new Set(
    remaining.map((r) => `${r.chunk.sourceKind}:${r.chunk.sourceId}`)
  ).size;
  const perResourceTokenCap =
    distinctResourceCount >= 3
      ? Math.max(220, Math.floor(remainingChunkBudget * 0.42))
      : remainingChunkBudget;

  const selected: RetrievedChunkResult[] = [];
  const topicCounts = new Map<string, number>();
  const resourceCounts = new Map<string, number>();
  const resourceTokensUsed = new Map<string, number>();
  const typeCounts = new Map<IndexedResourceKind, number>();
  let chunkTokensUsed = 0;
  let duplicateChunksSkipped = 0;
  let truncated = false;

  const maxFinalChunks =
    budgetProfile === 'definition'
      ? 3
      : budgetProfile === 'broad-subject'
        ? 24
        : budgetProfile === 'chat'
          ? 9
          : 16;

  while (selected.length < maxFinalChunks && remaining.length > 0) {
    let bestIdx = 0;
    let bestAdjusted = -Infinity;

    for (let i = 0; i < remaining.length; i += 1) {
      const cand = remaining[i];
      const topicKey = `${cand.chunk.subjectId}::${cand.chunk.topicId || cand.chunk.sourceId}`;
      const resKey = `${cand.chunk.sourceKind}:${cand.chunk.sourceId}`;
      const tCount = topicCounts.get(topicKey) || 0;
      const rCount = resourceCounts.get(resKey) || 0;
      const tyCount = typeCounts.get(cand.chunk.sourceKind) || 0;

      let adjusted = cand.score;
      // Coverage-aware boost for uncovered topics & resource types
      if (tCount === 0) adjusted += queryTerms.length === 0 ? 12 : Math.max(1.8, cand.score * 0.5);
      else adjusted *= 1 / (1 + tCount * 0.65);

      if (distinctResourceCount >= 2 && tyCount === 0) {
        adjusted += queryTerms.length === 0 ? 4 : 1.0;
      }
      if (rCount > 0) adjusted *= 0.85;

      if (adjusted > bestAdjusted) {
        bestAdjusted = adjusted;
        bestIdx = i;
      }
    }

    const [pick] = remaining.splice(bestIdx, 1);

    // Near-duplicate check across ALL scopes BEFORE counting tokens
    const isNearDuplicate = selected.some(
      (s) =>
        s.chunk.sourceKind === pick.chunk.sourceKind &&
        computeJaccard(s.chunk.tf, pick.chunk.tf) >= 0.82
    );
    if (isNearDuplicate) {
      duplicateChunksSkipped += 1;
      continue;
    }

    const resKey = `${pick.chunk.sourceKind}:${pick.chunk.sourceId}`;
    const passageText = formatChunkPassageBlock(pick.chunk);
    const passageTokens = estimateTokens(passageText);
    const prevResTokens = resourceTokensUsed.get(resKey) || 0;

    // Enforce per-resource fairness cap if other distinct resources remain
    if (
      distinctResourceCount >= 3 &&
      prevResTokens > 0 &&
      prevResTokens + passageTokens > perResourceTokenCap &&
      remaining.some((r) => !resourceCounts.has(`${r.chunk.sourceKind}:${r.chunk.sourceId}`))
    ) {
      truncated = true;
      continue;
    }

    // Enforce ONE strict global budget check (always allow at least 1 chunk if nothing fits yet)
    if (selected.length > 0 && chunkTokensUsed + passageTokens > remainingChunkBudget) {
      truncated = true;
      continue;
    }

    selected.push(pick);
    chunkTokensUsed += passageTokens;
    const topicKey = `${pick.chunk.subjectId}::${pick.chunk.topicId || pick.chunk.sourceId}`;
    topicCounts.set(topicKey, (topicCounts.get(topicKey) || 0) + 1);
    resourceCounts.set(resKey, (resourceCounts.get(resKey) || 0) + 1);
    resourceTokensUsed.set(resKey, prevResTokens + passageTokens);
    typeCounts.set(pick.chunk.sourceKind, (typeCounts.get(pick.chunk.sourceKind) || 0) + 1);
  }

  if (remaining.length > 0) {
    truncated = true;
  }

  // Final hard trim safety net accounting for outline + passages + coverage trailer
  const assemblePromptBlock = (chosen: RetrievedChunkResult[], coverageTrailer?: string): string => {
    const blocks: string[] = [];
    if (subjectOutline) blocks.push(subjectOutline);
    if (chosen.length > 0) {
      blocks.push(chosen.map((r) => formatChunkPassageBlock(r.chunk)).join('\n\n'));
    }
    if (coverageTrailer) blocks.push(coverageTrailer);
    return blocks.join('\n\n');
  };

  // Helper to compute exact type-aware coverage for a chosen set of chunks
  const computeCoverageStats = (chosen: RetrievedChunkResult[]) => {
    const coveredResKeys = new Set<string>();
    const coveredTopicMap = new Map<string, string>();
    for (const r of chosen) {
      coveredResKeys.add(`${r.chunk.sourceKind}:${r.chunk.sourceId}`);
      const tId = r.chunk.topicId || r.chunk.sourceId;
      if (!coveredTopicMap.has(tId)) coveredTopicMap.set(tId, r.chunk.topicName);
    }

    const byType: ContextCoverageReport['byType'] = {
      note: { covered: 0, total: 0, omittedNames: [] },
      flashcard_deck: { covered: 0, total: 0, omittedNames: [] },
      mcq_deck: { covered: 0, total: 0, omittedNames: [] },
    };

    const omittedResourceKeys: string[] = [];
    const omittedTopicIds: string[] = [];
    const omittedTopicNames: string[] = [];

    if (scopeResourcesMap.size > 0) {
      for (const meta of scopeResourcesMap.values()) {
        const entry = byType[meta.kind];
        entry.total += 1;
        if (coveredResKeys.has(meta.key)) {
          entry.covered += 1;
        } else {
          omittedResourceKeys.push(meta.key);
          entry.omittedNames.push(meta.title);
          if (meta.kind === 'note') {
            omittedTopicIds.push(meta.sourceId);
            omittedTopicNames.push(meta.title);
          } else {
            omittedTopicNames.push(meta.title);
          }
        }
      }
    } else {
      for (const r of chosen) {
        const meta = params.index.resources.get(`${r.chunk.sourceKind}:${r.chunk.sourceId}`);
        if (!meta) continue;
        byType[meta.kind].total += 1;
        byType[meta.kind].covered += 1;
      }
    }

    return {
      coveredResKeys,
      coveredTopicIds: Array.from(coveredTopicMap.keys()),
      coveredTopicNames: Array.from(coveredTopicMap.values()),
      omittedResourceKeys,
      omittedTopicIds,
      omittedTopicNames,
      byType,
    };
  };

  let finalSelected = [...selected];
  let cov = computeCoverageStats(finalSelected);

  const buildTrailer = (c: ReturnType<typeof computeCoverageStats>): string | undefined => {
    const hasOmitted = c.omittedResourceKeys.length > 0 && (hasSubjectAttachment || scopeResourcesMap.size > 1);
    if (!hasOmitted) return undefined;
    const omittedSample = c.omittedTopicNames.slice(0, 6).join(', ');
    const totalRes = scopeResourcesMap.size;
    const coveredRes = totalRes - c.omittedResourceKeys.length;
    return `[Coverage note: Token budget covered ${coveredRes}/${totalRes} selected resources (${c.byType.note.covered}/${c.byType.note.total} notes, ${c.byType.flashcard_deck.covered}/${c.byType.flashcard_deck.total} flashcard decks, ${c.byType.mcq_deck.covered}/${c.byType.mcq_deck.total} MCQ decks). Omitted: ${omittedSample}${c.omittedTopicNames.length > 6 ? '…' : ''}. Mention gaps if exhaustive coverage is requested.]`;
  };

  let trailer = buildTrailer(cov);
  let promptBlock = assemblePromptBlock(finalSelected, trailer);
  while (finalSelected.length > 1 && estimateTokens(promptBlock) > budgetTokens) {
    finalSelected = finalSelected.slice(0, -1);
    truncated = true;
    cov = computeCoverageStats(finalSelected);
    trailer = buildTrailer(cov);
    promptBlock = assemblePromptBlock(finalSelected, trailer);
  }

  const usedEstimatedTokens = estimateTokens(promptBlock);
  const chunkEstimatedTokens = finalSelected.reduce(
    (sum, r) => sum + estimateTokens(formatChunkPassageBlock(r.chunk)),
    0
  );

  const totalScopeResources = scopeResourcesMap.size || cov.coveredResKeys.size;
  const coveredScopeResources =
    scopeResourcesMap.size > 0
      ? scopeResourcesMap.size - cov.omittedResourceKeys.length
      : cov.coveredResKeys.size;
  const needsStagedReview =
    (hasSubjectAttachment || scopeResourcesMap.size > 1) && cov.omittedResourceKeys.length > 0;

  const typeBreakdownParts: string[] = [];
  if (cov.byType.note.total > 0) {
    typeBreakdownParts.push(`${cov.byType.note.covered}/${cov.byType.note.total} notes`);
  }
  if (cov.byType.flashcard_deck.total > 0) {
    typeBreakdownParts.push(
      `${cov.byType.flashcard_deck.covered}/${cov.byType.flashcard_deck.total} flashcard decks`
    );
  }
  if (cov.byType.mcq_deck.total > 0) {
    typeBreakdownParts.push(
      `${cov.byType.mcq_deck.covered}/${cov.byType.mcq_deck.total} MCQ decks`
    );
  }
  const typeSummary = typeBreakdownParts.length > 0 ? ` (${typeBreakdownParts.join(', ')})` : '';

  const summary =
    hasSubjectAttachment || (scopeResourcesMap.size > 1 && needsStagedReview)
      ? needsStagedReview
        ? `Covered ${coveredScopeResources}/${totalScopeResources} resources${typeSummary} (~${usedEstimatedTokens.toLocaleString()} est. tokens). ${cov.omittedResourceKeys.length} omitted for staged follow-up.`
        : `Covered all ${totalScopeResources} resource${totalScopeResources === 1 ? '' : 's'}${typeSummary} (~${usedEstimatedTokens.toLocaleString()} est. tokens).`
      : finalSelected.length > 0
        ? `${finalSelected.length} passage${finalSelected.length === 1 ? '' : 's'} from ${coveredScopeResources} resource${coveredScopeResources === 1 ? '' : 's'}${typeSummary} (~${usedEstimatedTokens.toLocaleString()} est. tokens)`
        : 'No matching StudyWeb context included.';

  // Build compact unique source attributions (no large duplicated excerpts!)
  const attrMap = new Map<string, BuiltContextBundle['attributions'][number]>();
  const refOrigin: 'user' | 'auto' = attachments.length > 0 ? 'user' : 'auto';
  for (const r of finalSelected) {
    const ch = r.chunk;
    const k = `${ch.sourceKind}:${ch.sourceId}`;
    if (!attrMap.has(k)) {
      const resMeta = params.index.resources.get(k);
      attrMap.set(k, {
        kind: ch.sourceKind,
        id: ch.sourceId,
        subjectId: ch.subjectId,
        subjectName: ch.subjectName,
        title: ch.topicName,
        heading: ch.subheading ? `${ch.heading} › ${ch.subheading}` : ch.heading,
        origin: refOrigin,
        ...(typeof resMeta?.itemCount === 'number' ? { itemCount: resMeta.itemCount } : {}),
      });
    }
  }

  return {
    promptBlock,
    chunks: finalSelected,
    subjectOutline,
    ...(resolvedDestination ? { destinationSubject: resolvedDestination } : {}),
    coverage: {
      scope: scopeKind,
      ...(primarySubjectId ? { subjectId: primarySubjectId } : {}),
      ...(primarySubjectName ? { subjectName: primarySubjectName } : {}),
      budgetProfile,
      budgetTokens,
      usedEstimatedTokens,
      outlineEstimatedTokens,
      chunkEstimatedTokens,
      totalAvailableTopics:
        cov.byType.note.total > 0 ? cov.byType.note.total : totalScopeResources,
      coveredTopicIds: cov.coveredTopicIds,
      coveredTopicNames: cov.coveredTopicNames,
      omittedTopicIds: cov.omittedTopicIds,
      omittedTopicNames: cov.omittedTopicNames,
      omittedResourceKeys: cov.omittedResourceKeys,
      byType: cov.byType,
      overlappingAttachmentsSkipped,
      truncated,
      needsStagedReview,
      duplicateChunksSkipped,
      summary,
    },
    estimatedTokens: usedEstimatedTokens,
    attributions: Array.from(attrMap.values()),
  };
}

// ---------------------------------------------------------------------------
// Rolling Conversation History Packer (Separates History from Resource Context!)
// ---------------------------------------------------------------------------

/**
 * Strips any legacy embedded `[Relevant StudyWeb context]` blocks from past user
 * messages and packs only a rolling window of conversational turns within a
 * strict token budget. Current-turn retrieved context is attached separately
 * ONLY to the latest user message.
 */
export function buildOptimizedChatHistory(params: {
  history: HistoryMessageLike[];
  currentUserPrompt: string;
  currentContextBlock?: string;
  maxTurns?: number;
  maxHistoryTokens?: number;
}): OptimizedChatHistoryResult {
  const maxTurns = params.maxTurns ?? 12; // 6 user/assistant exchanges max by default
  const maxHistoryTokens = params.maxHistoryTokens ?? 2_400;

  // Strip any previously concatenated context blocks so excerpts are NEVER re-sent!
  const stripLegacyContext = (text: string): string => {
    const markerIdx = text.indexOf('\n\n[Relevant StudyWeb context]');
    return (markerIdx >= 0 ? text.slice(0, markerIdx) : text).trim();
  };

  const validHistory = params.history
    .filter((m) => !m.error && typeof m.content === 'string' && m.content.trim().length > 0)
    .map((m) => ({
      role: m.role,
      content: m.role === 'user' ? stripLegacyContext(m.content) : m.content.trim(),
    }))
    .filter((m) => m.content.length > 0);

  const recentSlice = validHistory.slice(-maxTurns);
  const packed: Array<{ role: 'user' | 'assistant'; content: string }> = [];
  let historyTokens = 0;

  // Pack backwards from newest to oldest until token window is met
  for (let i = recentSlice.length - 1; i >= 0; i -= 1) {
    const msg = recentSlice[i];
    const t = estimateTokens(msg.content);
    if (packed.length > 0 && historyTokens + t > maxHistoryTokens) {
      break;
    }
    packed.unshift(msg);
    historyTokens += t;
  }

  const droppedMessageCount = validHistory.length - packed.length;
  const latestContent =
    params.currentContextBlock && params.currentContextBlock.trim()
      ? `${params.currentUserPrompt.trim()}\n\n[Retrieved StudyWeb context — current turn only]\n${params.currentContextBlock.trim()}`
      : params.currentUserPrompt.trim();

  packed.push({ role: 'user', content: latestContent });

  return {
    messages: packed,
    historyTokensEstimate: historyTokens,
    droppedMessageCount,
  };
}
