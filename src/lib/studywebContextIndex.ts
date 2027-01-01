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
  /** Prefer diverse topics/headings over near-duplicate passages from the same note. */
  coverageAware?: boolean;
  /** Minimum relevance score when querying across the whole workspace. */
  minScore?: number;
  /** Include compact outline of topics when retrieving for a subject scope. */
  includeSubjectOutline?: boolean;
}

export interface ContextCoverageReport {
  scope: 'workspace' | 'subject' | 'topic' | 'selected';
  subjectId?: string;
  subjectName?: string;
  budgetProfile: ContextBudgetProfile;
  budgetTokens: number;
  usedEstimatedTokens: number;
  totalAvailableTopics: number;
  coveredTopicIds: string[];
  coveredTopicNames: string[];
  omittedTopicIds: string[];
  omittedTopicNames: string[];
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
  coverage: ContextCoverageReport;
  estimatedTokens: number;
  /** Lightweight source attribution refs safe to persist in chat messages (NO huge excerpts!). */
  attributions: Array<{
    kind: IndexedResourceKind;
    id: string;
    subjectId: string;
    subjectName: string;
    title: string;
    heading?: string;
    itemCount?: number;
  }>;
}

export interface IndexAttachmentSpec {
  scope: ContextAttachmentScope;
  id: string;
  subjectId?: string;
  subjectName?: string;
  title?: string;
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
]);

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

  // 2. Flashcard decks grouped by (subjectId, sectionName)
  const fcGroups = new Map<string, { subjectId: string; sectionName: string; cards: StudyFlashcard[] }>();
  for (const card of workspace.flashcards || []) {
    const sectionName = (card.sectionName || 'General').trim() || 'General';
    const deckKey = `${card.subjectId}::${sectionName.toLowerCase()}`;
    const existingGroup = fcGroups.get(deckKey);
    if (existingGroup) existingGroup.cards.push(card);
    else fcGroups.set(deckKey, { subjectId: card.subjectId, sectionName, cards: [card] });

    const subjMeta = nextSubjects.get(card.subjectId);
    if (subjMeta) subjMeta.flashcardCount += 1;
  }

  for (const [deckKey, group] of fcGroups.entries()) {
    const subjName = subjectById.get(group.subjectId)?.name || 'Flashcards';
    const key = `flashcard_deck:${deckKey}`;
    const fp = fingerprintString(
      JSON.stringify({
        subjName,
        sectionName: group.sectionName,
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
        title: deck.title || '',
        subject: subjLabel,
        cards: (deck.cards || []).map((c) => [c.question, c.answer, c.options || []]),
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
 * Strictly respects subject/topic/resource filters to prevent cross-subject leakage.
 */
export function retrieveChunksFromIndex(
  index: StudyWebContextIndex,
  query: string,
  opts: ContextRetrievalOptions = {}
): {
  results: RetrievedChunkResult[];
  duplicateChunksSkipped: number;
  truncated: boolean;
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
    return { results: [], duplicateChunksSkipped: 0, truncated: false };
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
      if (hasExplicitScope || score >= minScore) {
        scored.push({ chunk, score, matchedTerms });
      }
    }
  }

  // If explicit scope had a query where no chunks matched terms strongly, keep all scoped chunks
  // with baseline score so whole-subject/note attachments remain useful!
  const pool =
    scored.length > 0
      ? scored
      : hasExplicitScope
        ? candidates.map((chunk) => ({ chunk, score: 0.1, matchedTerms: [] }))
        : [];

  if (pool.length === 0) {
    return { results: [], duplicateChunksSkipped: 0, truncated: false };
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

  return { results: selected, duplicateChunksSkipped, truncated };
}

// ---------------------------------------------------------------------------
// High-Level Context Bundle Builder (Supports Note / Multi-Note / Topic / Subject)
// ---------------------------------------------------------------------------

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
  const budgetTokens = params.budgetTokensOverride ?? CONTEXT_BUDGET_TOKENS[budgetProfile];

  const subjectIds = new Set<string>();
  const topicIds = new Set<string>();
  const resourceKeys = new Set<string>();

  for (const att of attachments) {
    if (att.scope === 'subject') {
      subjectIds.add(att.id);
    } else if (att.scope === 'topic') {
      topicIds.add(att.id);
    } else if (att.scope === 'note') {
      resourceKeys.add(`note:${att.id}`);
    } else if (att.scope === 'flashcard_deck') {
      resourceKeys.add(`flashcard_deck:${att.id}`);
    } else if (att.scope === 'mcq_deck') {
      resourceKeys.add(`mcq_deck:${att.id}`);
    }
  }

  const scopeKind: ContextCoverageReport['scope'] = hasSubjectAttachment
    ? 'subject'
    : topicIds.size > 0 && resourceKeys.size === 0
      ? 'topic'
      : attachments.length > 0
        ? 'selected'
        : 'workspace';

  // Build subject outline when a subject is attached
  let subjectOutline: string | undefined;
  let allScopeTopics: Array<{ id: string; name: string }> = [];
  let outlineTokens = 0;
  let primarySubjectId: string | undefined;
  let primarySubjectName: string | undefined;

  if (hasSubjectAttachment) {
    const outlineLines: string[] = [];
    for (const sid of subjectIds) {
      const sMeta = params.index.subjects.get(sid);
      if (!sMeta) continue;
      if (!primarySubjectId) {
        primarySubjectId = sMeta.id;
        primarySubjectName = sMeta.name;
      }
      const topicResources = Array.from(params.index.resources.values()).filter(
        (r) => r.subjectId === sid && r.kind === 'note'
      );
      for (const tr of topicResources) {
        allScopeTopics.push({ id: tr.sourceId, name: tr.title });
      }
      const topicSummary = topicResources
        .map((r) => {
          const hs = r.headings.slice(0, 4).join(', ');
          return `- ${r.title}${hs ? ` (${hs})` : ''}`;
        })
        .join('\n');
      outlineLines.push(
        `Subject outline: ${sMeta.name} (${topicResources.length} notes, ${sMeta.flashcardCount} flashcards, ${sMeta.mcqDeckCount} MCQ decks)\n${topicSummary}`
      );
    }
    if (outlineLines.length > 0) {
      subjectOutline = outlineLines.join('\n\n');
      outlineTokens = estimateTokens(subjectOutline);
    }
  }

  const chunkBudget = Math.max(300, budgetTokens - outlineTokens);
  const maxChunks =
    budgetProfile === 'definition'
      ? 3
      : budgetProfile === 'broad-subject'
        ? 18
        : budgetProfile === 'chat'
          ? 7
          : 12;

  // Resolve combined filter strictly when user explicitly attached items.
  // If user attached a mix of a subject AND specific notes/decks, retrieve cleanly from both.
  let retrieval: { results: RetrievedChunkResult[]; duplicateChunksSkipped: number; truncated: boolean };

  if (attachments.length === 0) {
    retrieval = retrieveChunksFromIndex(params.index, params.query, {
      maxChunks,
      budgetTokens: chunkBudget,
      coverageAware: true,
      minScore: 1.6,
    });
  } else {
    const matchedIds = new Set<string>();
    const combinedResults: RetrievedChunkResult[] = [];
    let dupSkipped = 0;
    let truncated = false;

    const buckets: Array<{ opts: ContextRetrievalOptions; budgetShare: number; maxShare: number }> = [];
    if (subjectIds.size > 0) {
      buckets.push({
        opts: { subjectIds: Array.from(subjectIds), coverageAware: true },
        budgetShare: resourceKeys.size > 0 || topicIds.size > 0 ? Math.floor(chunkBudget * 0.65) : chunkBudget,
        maxShare: maxChunks,
      });
    }
    if (topicIds.size > 0) {
      buckets.push({
        opts: { topicIds: Array.from(topicIds), coverageAware: true },
        budgetShare: subjectIds.size > 0 ? Math.floor(chunkBudget * 0.35) : chunkBudget,
        maxShare: maxChunks,
      });
    }
    if (resourceKeys.size > 0) {
      buckets.push({
        opts: { resourceKeys: Array.from(resourceKeys), coverageAware: true },
        budgetShare: subjectIds.size > 0 ? Math.floor(chunkBudget * 0.35) : chunkBudget,
        maxShare: maxChunks,
      });
    }

    for (const bkt of buckets) {
      const res = retrieveChunksFromIndex(params.index, params.query, {
        ...bkt.opts,
        budgetTokens: Math.max(250, bkt.budgetShare),
        maxChunks: bkt.maxShare,
      });
      dupSkipped += res.duplicateChunksSkipped;
      if (res.truncated) truncated = true;
      for (const r of res.results) {
        if (matchedIds.has(r.chunk.id)) continue;
        matchedIds.add(r.chunk.id);
        combinedResults.push(r);
      }
    }

    retrieval = {
      results: combinedResults,
      duplicateChunksSkipped: dupSkipped,
      truncated,
    };
  }

  // Track topic coverage
  const coveredTopicMap = new Map<string, string>();
  for (const r of retrieval.results) {
    const tId = r.chunk.topicId || r.chunk.sourceId;
    if (!coveredTopicMap.has(tId)) coveredTopicMap.set(tId, r.chunk.topicName);
  }

  if (!hasSubjectAttachment && attachments.length > 0) {
    for (const att of attachments) {
      if (att.scope === 'note' || att.scope === 'topic') {
        const res = params.index.resources.get(`note:${att.id}`);
        if (res && !allScopeTopics.some((t) => t.id === res.sourceId)) {
          allScopeTopics.push({ id: res.sourceId, name: res.title });
        }
      }
    }
  }

  const coveredTopicIds = Array.from(coveredTopicMap.keys());
  const coveredTopicNames = Array.from(coveredTopicMap.values());
  const omittedTopics = allScopeTopics.filter((t) => !coveredTopicMap.has(t.id));
  const needsStagedReview = hasSubjectAttachment && omittedTopics.length > 0;

  // Format crisp, token-efficient context block
  const blocks: string[] = [];
  if (subjectOutline) {
    blocks.push(subjectOutline);
  }
  if (retrieval.results.length > 0) {
    const passageLines = retrieval.results.map(({ chunk }) => {
      const headingLabel = chunk.subheading
        ? `${chunk.heading} › ${chunk.subheading}`
        : chunk.heading;
      const meta = `[${chunk.sourceKind} | ${chunk.subjectName} | ${chunk.topicName} — ${headingLabel}]`;
      return `${meta}\n${chunk.content}`;
    });
    blocks.push(passageLines.join('\n\n'));
  }

  if (needsStagedReview) {
    const omittedNames = omittedTopics.slice(0, 8).map((t) => t.name).join(', ');
    blocks.push(
      `[Coverage note: Because this subject exceeds one request's token budget, passages above cover ${coveredTopicIds.length} of ${allScopeTopics.length} topics. Not yet included in full: ${omittedNames}${omittedTopics.length > 8 ? '…' : ''}. Mention this gap clearly if exhaustive coverage is requested, and offer a staged follow-up on the remaining topics.]`
    );
  }

  const promptBlock = blocks.join('\n\n');
  const usedEstimatedTokens = estimateTokens(promptBlock);

  const summary =
    allScopeTopics.length > 0 && hasSubjectAttachment
      ? needsStagedReview
        ? `Covered ${coveredTopicIds.length}/${allScopeTopics.length} topics (~${usedEstimatedTokens.toLocaleString()} est. tokens). ${omittedTopics.length} topic${omittedTopics.length === 1 ? '' : 's'} left for staged follow-up.`
        : `Covered all ${allScopeTopics.length} topic${allScopeTopics.length === 1 ? '' : 's'} (~${usedEstimatedTokens.toLocaleString()} est. tokens).`
      : retrieval.results.length > 0
        ? `${retrieval.results.length} passage${retrieval.results.length === 1 ? '' : 's'} from ${coveredTopicIds.length} topic${coveredTopicIds.length === 1 ? '' : 's'} (~${usedEstimatedTokens.toLocaleString()} est. tokens)`
        : 'No matching StudyWeb context included.';

  // Build compact unique source attributions (no large duplicated excerpts!)
  const attrMap = new Map<string, BuiltContextBundle['attributions'][number]>();
  for (const r of retrieval.results) {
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
        ...(typeof resMeta?.itemCount === 'number' ? { itemCount: resMeta.itemCount } : {}),
      });
    }
  }

  return {
    promptBlock,
    chunks: retrieval.results,
    subjectOutline,
    coverage: {
      scope: scopeKind,
      ...(primarySubjectId ? { subjectId: primarySubjectId } : {}),
      ...(primarySubjectName ? { subjectName: primarySubjectName } : {}),
      budgetProfile,
      budgetTokens,
      usedEstimatedTokens,
      totalAvailableTopics: allScopeTopics.length || coveredTopicIds.length,
      coveredTopicIds,
      coveredTopicNames,
      omittedTopicIds: omittedTopics.map((t) => t.id),
      omittedTopicNames: omittedTopics.map((t) => t.name),
      truncated: retrieval.truncated,
      needsStagedReview,
      duplicateChunksSkipped: retrieval.duplicateChunksSkipped,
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
