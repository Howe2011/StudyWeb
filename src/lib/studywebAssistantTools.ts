/**
 * Deep StudyWeb integration helpers for the AI Workspace.
 *
 * Uses StudyWeb's REAL existing data models (StudyTopic / StructuredNoteData,
 * StudyFlashcard, and CloudQuizDeck via liveQuizCloud.ts).
 * Creates ZERO duplicate storage systems and never silently overwrites notes.
 */

import {
  KeyTermPair,
  NoteBlockV2,
  NoteSectionBlock,
  StructuredNoteData,
  StudyFlashcard,
  StudyTopic,
  WorkspaceData,
} from '../types';
import {
  extractPlainTextFromNote,
  insertBlocksIntoList,
  migrateNoteToV2,
  structuredNoteToBlocks,
} from './noteSchema';
import {
  buildStructuredNoteFromBlocks,
  noteBlocksToPreviewMarkdown,
} from './notesAiIntelligence';
import { makeNoteId } from './noteFormat';
import type { CloudQuizDeck } from './liveQuizCloud';
import {
  AssistantArtifact,
  AssistantContextRef,
  AssistantFlashcardDraft,
  AssistantFlashcardsArtifact,
  AssistantMcqArtifact,
  AssistantMcqDraft,
  AssistantNoteArtifact,
  clampContextExcerpt,
  makeAssistantId,
} from './assistantStore';
import {
  StructuredArtifactPayload,
  structuredNotePayloadToMarkdown,
} from './assistantArtifactSchema';

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'about', 'what',
  'when', 'where', 'which', 'how', 'why', 'who', 'make', 'create', 'generate',
  'write', 'give', 'explain', 'help', 'notes', 'note', 'flashcards', 'cards',
  'mcq', 'mcqs', 'quiz', 'questions', 'question', 'my', 'your', 'our', 'can',
  'you', 'please', 'some', 'more', 'good', 'best', 'using', 'based', 'topic',
]);

function tokenizeQuery(raw: string): string[] {
  return Array.from(
    new Set(
      raw
        .toLowerCase()
        .replace(/[^a-z0-9\s-]/g, ' ')
        .split(/\s+/)
        .filter((w) => w.length >= 3 && !STOP_WORDS.has(w))
    )
  );
}

function scoreMatch(tokens: string[], fields: Array<{ text: string; weight: number }>): number {
  if (tokens.length === 0) return 0;
  let score = 0;
  for (const field of fields) {
    const lower = field.text.toLowerCase();
    for (const token of tokens) {
      if (lower.includes(token)) {
        score += field.weight;
      }
    }
  }
  return score;
}

export interface StudyWebContextCatalog {
  notes: AssistantContextRef[];
  flashcardDecks: AssistantContextRef[];
  mcqDecks: AssistantContextRef[];
}

export function buildStudyWebContextCatalog(
  workspace: WorkspaceData,
  mcqDecks: CloudQuizDeck[] = []
): StudyWebContextCatalog {
  const subjectMap = new Map<string, string>();
  for (const s of workspace.subjects || []) {
    subjectMap.set(s.id, s.name);
  }

  const notes: AssistantContextRef[] = (workspace.topics || [])
    .filter((t) => !t.taskOnly)
    .map((t) => {
      const plain = extractPlainTextFromNote(t.notes);
      return {
        kind: 'note' as const,
        id: t.id,
        subjectId: t.subjectId,
        subjectName: subjectMap.get(t.subjectId) || 'Notes',
        title: t.name || 'Untitled note',
        excerpt: clampContextExcerpt(plain),
      };
    })
    .filter((n) => n.excerpt.length > 0);

  // Group flashcards by (subjectId, sectionName)
  const deckGroups = new Map<string, { subjectId: string; sectionName: string; cards: StudyFlashcard[] }>();
  for (const card of workspace.flashcards || []) {
    const sectionName = (card.sectionName || 'General').trim() || 'General';
    const key = `${card.subjectId}::${sectionName.toLowerCase()}`;
    const existing = deckGroups.get(key);
    if (existing) {
      existing.cards.push(card);
    } else {
      deckGroups.set(key, { subjectId: card.subjectId, sectionName, cards: [card] });
    }
  }

  const flashcardDecks: AssistantContextRef[] = Array.from(deckGroups.entries()).map(([key, g]) => {
    const preview = g.cards
      .slice(0, 12)
      .map((c) => `Q: ${c.q.trim()}\nA: ${c.a.trim()}`)
      .join('\n\n');
    return {
      kind: 'flashcard_deck' as const,
      id: key,
      subjectId: g.subjectId,
      subjectName: subjectMap.get(g.subjectId) || 'Flashcards',
      title: g.sectionName,
      excerpt: clampContextExcerpt(preview),
      itemCount: g.cards.length,
    };
  });

  const mcqRefs: AssistantContextRef[] = mcqDecks.map((d) => {
    const preview = (d.cards || [])
      .slice(0, 10)
      .map((c) => {
        const opts = c.options?.length ? `\nOptions: ${c.options.join(' | ')}` : '';
        return `Q: ${c.question}${opts}\nAnswer: ${c.answer}`;
      })
      .join('\n\n');
    return {
      kind: 'mcq_deck' as const,
      id: d.id,
      subjectId: '',
      subjectName: d.subject || 'General',
      title: d.title || 'Untitled MCQ deck',
      excerpt: clampContextExcerpt(preview),
      itemCount: d.cardCount || d.cards?.length || 0,
    };
  });

  return { notes, flashcardDecks, mcqDecks: mcqRefs };
}

/**
 * Retrieve ONLY the most relevant StudyWeb items for a query instead of attaching
 * the entire database. Uses full item excerpt text (never silently slicing at 1,500 chars).
 * For full-note chunked BM25 + coverage-aware retrieval across subjects, use
 * `getOrUpdateSharedContextIndex` and `buildContextBundleForPrompt` from `./studywebContextIndex`.
 */
export function retrieveRelevantContext(
  catalog: StudyWebContextCatalog,
  query: string,
  maxItems = 4
): AssistantContextRef[] {
  const tokens = tokenizeQuery(query);
  if (tokens.length === 0) return [];

  const all = [...catalog.notes, ...catalog.flashcardDecks, ...catalog.mcqDecks];
  return all
    .map((item) => ({
      item,
      score: scoreMatch(tokens, [
        { text: item.title, weight: 5 },
        { text: item.subjectName, weight: 3 },
        { text: item.excerpt, weight: 1 },
      ]),
    }))
    .filter((entry) => entry.score >= 3)
    .sort((a, b) => b.score - a.score)
    .slice(0, maxItems)
    .map((entry) => entry.item);
}

export {
  buildContextBundleForPrompt,
  buildOptimizedChatHistory,
  classifyContextBudgetProfile,
  clearSharedContextIndex,
  estimateTokens,
  getOrUpdateSharedContextIndex,
  retrieveChunksFromIndex,
  updateStudyWebContextIndex,
} from './studywebContextIndex';

/**
 * Surface weak/lapsed flashcards so users can inspect "questions I got wrong"
 * directly inside the StudyWeb integration panel.
 */
export function getWeakFlashcardsSummary(
  workspace: WorkspaceData,
  limit = 12
): Array<{
  id: string;
  subjectName: string;
  sectionName: string;
  q: string;
  a: string;
  lapses: number;
  box: number;
}> {
  const subjectMap = new Map<string, string>();
  for (const s of workspace.subjects || []) {
    subjectMap.set(s.id, s.name);
  }
  return (workspace.flashcards || [])
    .filter((c) => (c.lapses || 0) > 0 || c.box === 1 || c.flagged)
    .sort((a, b) => (b.lapses || 0) - (a.lapses || 0) || a.box - b.box)
    .slice(0, limit)
    .map((c) => ({
      id: c.id,
      subjectName: subjectMap.get(c.subjectId) || 'General',
      sectionName: c.sectionName || 'General',
      q: c.q,
      a: c.a,
      lapses: c.lapses || 0,
      box: c.box,
    }));
}

// ============================================================================
// Notes conversion & safe save/append/replace helpers
// ============================================================================

export function markdownToStructuredNote(
  markdown: string,
  _fallbackTitle?: string
): StructuredNoteData {
  const lines = String(markdown || '').replace(/\r\n/g, '\n').split('\n');
  const sections: NoteSectionBlock[] = [];
  const keyTerms: KeyTermPair[] = [];
  let summary = '';
  let examTip = '';
  let workedExample = '';

  let currentHeading = '';
  let currentPoints: string[] = [];

  const flushSection = () => {
    const cleaned = currentPoints.map((p) => p.trim()).filter(Boolean);
    if (cleaned.length === 0) return;
    sections.push({
      id: makeNoteId('sec'),
      heading: currentHeading || 'Overview',
      points: cleaned,
    });
    currentPoints = [];
  };

  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (!trimmed) continue;

    // Fenced code block
    if (/^`{3,}/.test(trimmed)) {
      const lang = trimmed.replace(/^`{3,}/, '').trim() || 'text';
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !/^`{3,}\s*$/.test(lines[i].trim())) {
        codeLines.push(lines[i]);
        i += 1;
      }
      currentPoints.push(`@code:${JSON.stringify({ lang, code: codeLines.join('\n') })}`);
      continue;
    }

    // Headings
    const headingMatch = /^(#{1,3})\s+(.*)$/.exec(trimmed);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const text = headingMatch[2].trim();
      if (level <= 2) {
        flushSection();
        currentHeading = text;
      } else {
        currentPoints.push(`### ${text}`);
      }
      continue;
    }

    // Summary / exam tip / worked example cues
    if (/^(?:\*\*)?summary(?:\*\*)?:\s*/i.test(trimmed) && !summary) {
      summary = trimmed.replace(/^(?:\*\*)?summary(?:\*\*)?:\s*/i, '').trim();
      continue;
    }
    if (/^(?:\*\*)?exam\s+tip(?:\*\*)?:\s*/i.test(trimmed) && !examTip) {
      examTip = trimmed.replace(/^(?:\*\*)?exam\s+tip(?:\*\*)?:\s*/i, '').trim();
      continue;
    }
    if (/^(?:\*\*)?worked\s+example(?:\*\*)?:\s*/i.test(trimmed) && !workedExample) {
      workedExample = trimmed.replace(/^(?:\*\*)?worked\s+example(?:\*\*)?:\s*/i, '').trim();
      continue;
    }

    // Markdown table block — keep rows together as one point string for StudyWeb's renderer
    if (trimmed.includes('|') && i + 1 < lines.length && /^\|?[\s:-]+\|/.test(lines[i + 1].trim())) {
      const tableLines: string[] = [trimmed, lines[i + 1].trim()];
      i += 2;
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        tableLines.push(lines[i].trim());
        i += 1;
      }
      i -= 1;
      currentPoints.push(tableLines.join('\n'));
      continue;
    }

    // Bullet / numbered list item
    const cleanedLine = trimmed.replace(/^([-*+]|\d+\.)\s+/, '');
    currentPoints.push(cleanedLine);

    // Extract bold "**Term**: definition" pairs
    const termMatch = /^\*\*([^*]{2,60})\*\*:\s*(.{6,260})$/.exec(cleanedLine);
    if (termMatch && keyTerms.length < 24) {
      keyTerms.push({
        id: makeNoteId('kt'),
        term: termMatch[1].trim(),
        definition: termMatch[2].trim(),
      });
    }
  }

  flushSection();

  const note: StructuredNoteData = {
    summary,
    sections,
    keyTerms,
    examTip,
    workedExample,
    updatedAt: new Date().toISOString(),
  };
  return migrateNoteToV2(note).note;
}

export function buildNewNoteTopic(params: {
  title: string;
  subjectId: string;
  folderId?: string;
  markdown?: string;
  blocks?: NoteBlockV2[];
  summary?: string;
  keyTerms?: Array<{ term: string; definition: string }>;
}): StudyTopic {
  const note =
    params.blocks && params.blocks.length > 0
      ? buildStructuredNoteFromBlocks({
          blocks: params.blocks,
          summary: params.summary,
          keyTerms: params.keyTerms,
        })
      : markdownToStructuredNote(params.markdown || '', params.title);
  return {
    id: makeNoteId('topic'),
    subjectId: params.subjectId,
    ...(params.folderId ? { noteFolderId: params.folderId } : {}),
    name: params.title.trim() || 'Untitled note',
    noteOnly: true,
    notes: {
      ...note,
      updatedAt: new Date().toISOString(),
    },
    createdAt: new Date().toISOString(),
  };
}

export function appendNoteContent(
  existing: StudyTopic,
  markdown: string,
  incomingBlocks?: NoteBlockV2[]
): StudyTopic {
  const existingNote: StructuredNoteData = existing.notes || {
    summary: '',
    sections: [],
    keyTerms: [],
    examTip: '',
    workedExample: '',
    updatedAt: new Date().toISOString(),
  };

  if (incomingBlocks && incomingBlocks.length > 0) {
    const baseBlocks =
      Array.isArray(existingNote.blocks) && existingNote.blocks.length > 0
        ? existingNote.blocks
        : structuredNoteToBlocks(existingNote);
    const mergedBlocks = insertBlocksIntoList(baseBlocks, incomingBlocks, 'end');
    const mergedNote = buildStructuredNoteFromBlocks({
      blocks: mergedBlocks,
      summary: existingNote.summary,
      keyTerms: existingNote.keyTerms,
      existingBase: existingNote,
    });
    return {
      ...existing,
      notes: {
        ...existingNote,
        ...mergedNote,
        updatedAt: new Date().toISOString(),
      },
    };
  }

  const added = markdownToStructuredNote(markdown, existing.name);
  const existingTermSet = new Set(
    (existingNote.keyTerms || []).map((k) => k.term.trim().toLowerCase())
  );
  const mergedTerms = [
    ...(existingNote.keyTerms || []),
    ...(added.keyTerms || []).filter((k) => !existingTermSet.has(k.term.trim().toLowerCase())),
  ];
  const merged: StructuredNoteData = {
    ...existingNote,
    summary: existingNote.summary || added.summary,
    sections: [...(existingNote.sections || []), ...(added.sections || [])],
    keyTerms: mergedTerms,
    examTip: existingNote.examTip || added.examTip,
    workedExample: existingNote.workedExample || added.workedExample,
    updatedAt: new Date().toISOString(),
    // Preserve native blocks by appending converted blocks if existing note already used v2 blocks
    ...(Array.isArray(existingNote.blocks) && existingNote.blocks.length > 0
      ? { blocks: insertBlocksIntoList(existingNote.blocks, structuredNoteToBlocks(added), 'end') }
      : { blocks: undefined }),
  };
  return {
    ...existing,
    notes: Array.isArray(merged.blocks) && merged.blocks.length > 0
      ? buildStructuredNoteFromBlocks({
          blocks: merged.blocks,
          summary: merged.summary,
          keyTerms: merged.keyTerms,
          existingBase: merged,
        })
      : migrateNoteToV2(merged).note,
  };
}

export function replaceNoteContent(
  existing: StudyTopic,
  markdown: string,
  incomingBlocks?: NoteBlockV2[],
  opts?: { summary?: string; keyTerms?: Array<{ term: string; definition: string }> }
): StudyTopic {
  if (incomingBlocks && incomingBlocks.length > 0) {
    const nextNote = buildStructuredNoteFromBlocks({
      blocks: incomingBlocks,
      summary: opts?.summary ?? existing.notes?.summary,
      keyTerms: opts?.keyTerms ?? existing.notes?.keyTerms,
      existingBase: {
        accentColor: existing.notes?.accentColor,
      },
    });
    return {
      ...existing,
      notes: {
        ...nextNote,
        ...(existing.notes?.sourceMeta ? { sourceMeta: existing.notes.sourceMeta } : {}),
        ...(existing.notes?.originalBackup ? { originalBackup: existing.notes.originalBackup } : {}),
        ...(existing.notes?.transformSnapshots
          ? { transformSnapshots: existing.notes.transformSnapshots }
          : {}),
        updatedAt: new Date().toISOString(),
      },
    };
  }
  return {
    ...existing,
    notes: {
      ...markdownToStructuredNote(markdown, existing.name),
      ...(existing.notes?.accentColor ? { accentColor: existing.notes.accentColor } : {}),
      ...(existing.notes?.sourceMeta ? { sourceMeta: existing.notes.sourceMeta } : {}),
      ...(existing.notes?.originalBackup ? { originalBackup: existing.notes.originalBackup } : {}),
      ...(existing.notes?.transformSnapshots
        ? { transformSnapshots: existing.notes.transformSnapshots }
        : {}),
    },
  };
}

// ============================================================================
// Flashcards & MCQ artifact helpers (works with StudyWeb's real models)
// ============================================================================

export function buildStudyFlashcards(params: {
  drafts: AssistantFlashcardDraft[];
  subjectId: string;
  sectionName: string;
  topicId?: string;
}): StudyFlashcard[] {
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const cleanSection = params.sectionName.trim() || 'AI Generated';
  return params.drafts
    .filter((d) => d.q.trim() && d.a.trim())
    .map((d) => ({
      id: makeNoteId('fc'),
      subjectId: params.subjectId,
      ...(params.topicId ? { topicId: params.topicId } : {}),
      sectionName: cleanSection,
      q: d.q.trim(),
      a: d.a.trim(),
      box: 1 as const,
      dueAt: now,
      flagged: false,
      createdAt: nowIso,
    }));
}

export function parseFlashcardsFromText(raw: string): AssistantFlashcardDraft[] {
  const text = String(raw || '').replace(/\r\n/g, '\n').trim();
  if (!text) return [];
  const drafts: AssistantFlashcardDraft[] = [];

  // Pattern 1: Q: ... A: ... blocks
  const qaBlocks = text.split(/\n{2,}/);
  for (const block of qaBlocks) {
    const qMatch = /^(?:\*\*)?(?:Q|Question)\s*\d*(?:\*\*)?[:.)]\s*([\s\S]+?)(?:\n+(?:\*\*)?(?:A|Answer)(?:\*\*)?[:.)]\s*([\s\S]+))$/i.exec(
      block.trim()
    );
    if (qMatch) {
      drafts.push({
        id: makeAssistantId('fc'),
        q: qMatch[1].trim(),
        a: qMatch[2].trim(),
      });
    }
  }
  if (drafts.length > 0) return drafts;

  // Pattern 2: "**Term**: Definition" or "Term - Definition" lines
  for (const line of text.split('\n')) {
    const cleaned = line.trim().replace(/^[-*+]\s+/, '');
    const boldDef = /^\*\*([^*]{2,80})\*\*[:\-–]\s*(.{4,})$/.exec(cleaned);
    if (boldDef) {
      drafts.push({
        id: makeAssistantId('fc'),
        q: `Define ${boldDef[1].trim()}`,
        a: boldDef[2].trim(),
      });
      continue;
    }
    const colonDef = /^([^:|]{2,60}):\s+(.{8,})$/.exec(cleaned);
    if (colonDef && !/^https?$/i.test(colonDef[1].trim())) {
      drafts.push({
        id: makeAssistantId('fc'),
        q: `What is ${colonDef[1].trim()}?`,
        a: colonDef[2].trim(),
      });
    }
  }
  return drafts.slice(0, 60);
}

export function parseMcqsFromText(
  raw: string,
  difficulty: 'easy' | 'medium' | 'hard' = 'medium'
): AssistantMcqDraft[] {
  const blocks = String(raw || '')
    .replace(/\r\n/g, '\n')
    .split(/\n{2,}/)
    .map((b) => b.trim())
    .filter(Boolean);

  const questions: AssistantMcqDraft[] = [];
  for (const block of blocks) {
    const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines.length < 3) continue;

    let question = '';
    const options: string[] = [];
    let correctIndex = 0;
    let explanation = '';

    for (const line of lines) {
      const qMatch = /^(?:Q\d*[:.)]\s*|\d+[.)]\s*)(.+)$/i.exec(line);
      const optMatch = /^([A-D])[).:]\s*(.+)$/i.exec(line);
      const ansMatch = /^(?:Answer|Correct)\s*[:\-]\s*([A-D])/i.exec(line);
      const expMatch = /^(?:Explanation|Why)\s*[:\-]\s*(.+)$/i.exec(line);

      if (optMatch) {
        let optText = optMatch[2].trim();
        if (/\*\s*$|\[correct\]/i.test(optText)) {
          correctIndex = options.length;
          optText = optText.replace(/\*\s*$|\[correct\]/gi, '').trim();
        }
        options.push(optText);
      } else if (ansMatch) {
        const idx = ansMatch[1].toUpperCase().charCodeAt(0) - 65;
        if (idx >= 0 && idx < 4) correctIndex = idx;
      } else if (expMatch) {
        explanation = expMatch[1].trim();
      } else if (!question) {
        question = qMatch ? qMatch[1].trim() : line;
      }
    }

    if (question && options.length >= 2) {
      while (options.length < 4) options.push('');
      questions.push({
        id: makeAssistantId('mcq'),
        question,
        options: options.slice(0, 4),
        correctIndex: Math.min(correctIndex, 3),
        explanation,
        difficulty,
      });
    }
  }
  return questions.slice(0, 50);
}

/**
 * Deterministic client-side helper to extract a draft Note artifact from any text
 * or existing StudyWeb note (works completely independently of any AI provider).
 */
export function buildNoteArtifactFromText(params: {
  title: string;
  markdown: string;
  subjectId?: string;
  targetTopicId?: string;
}): AssistantNoteArtifact {
  return {
    type: 'note',
    id: makeAssistantId('art_note'),
    title: params.title.trim() || 'Draft study note',
    ...(params.subjectId ? { subjectId: params.subjectId } : {}),
    ...(params.targetTopicId ? { targetTopicId: params.targetTopicId } : {}),
    markdown: params.markdown.trim(),
  };
}

export function buildFlashcardsArtifactFromDrafts(params: {
  title: string;
  deckName: string;
  subjectId?: string;
  topicId?: string;
  cards: AssistantFlashcardDraft[];
}): AssistantFlashcardsArtifact {
  return {
    type: 'flashcards',
    id: makeAssistantId('art_fc'),
    title: params.title.trim() || 'Draft flashcards',
    deckName: params.deckName.trim() || params.title.trim() || 'New deck',
    ...(params.subjectId ? { subjectId: params.subjectId } : {}),
    ...(params.topicId ? { topicId: params.topicId } : {}),
    cards: params.cards,
  };
}

export function buildMcqArtifactFromDrafts(params: {
  title: string;
  deckTitle: string;
  subject: string;
  questions: AssistantMcqDraft[];
}): AssistantMcqArtifact {
  return {
    type: 'mcq',
    id: makeAssistantId('art_mcq'),
    title: params.title.trim() || 'Draft MCQs',
    deckTitle: params.deckTitle.trim() || params.title.trim() || 'New MCQ deck',
    subject: params.subject.trim() || 'General',
    questions: params.questions,
  };
}

export function extractLocalSummaryAndTerms(plainText: string): {
  summarySentences: string[];
  keyTerms: Array<{ term: string; definition: string }>;
} {
  const clean = String(plainText || '').replace(/\r\n/g, '\n');
  const keyTerms: Array<{ term: string; definition: string }> = [];
  for (const line of clean.split('\n')) {
    const trimmed = line.trim().replace(/^[-*+•]\s*/, '');
    const m = /^\*\*([^*]{2,60})\*\*[:\-–]\s*(.{6,220})$/.exec(trimmed);
    if (m) {
      keyTerms.push({ term: m[1].trim(), definition: m[2].trim() });
    } else {
      const m2 = /^([A-Z][A-Za-z0-9\s/-]{2,40}):\s+(.{10,220})$/.exec(trimmed);
      if (m2 && !/^https?$/i.test(m2[1])) {
        keyTerms.push({ term: m2[1].trim(), definition: m2[2].trim() });
      }
    }
    if (keyTerms.length >= 12) break;
  }

  const sentences = clean
    .replace(/\n+/g, ' ')
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 35 && s.length <= 280);

  return {
    summarySentences: sentences.slice(0, 4),
    keyTerms,
  };
}

/**
 * Convert a validated server-streamed StructuredArtifactPayload into an editable
 * StudyWeb artifact preview. Never auto-saves.
 */
export function artifactFromStructuredPayload(
  payload: StructuredArtifactPayload,
  defaults?: { subjectId?: string; folderId?: string; subjectName?: string }
): AssistantArtifact {
  if (payload.type === 'note') {
    const hasBlocks = Array.isArray(payload.blocks) && payload.blocks.length > 0;
    return {
      type: 'note',
      id: makeAssistantId('art_note'),
      title: payload.title,
      ...(defaults?.subjectId ? { subjectId: defaults.subjectId } : {}),
      ...(defaults?.folderId ? { folderId: defaults.folderId } : {}),
      markdown: hasBlocks
        ? noteBlocksToPreviewMarkdown(payload.blocks!)
        : structuredNotePayloadToMarkdown(payload),
      ...(hasBlocks ? { blocks: payload.blocks } : {}),
      ...(payload.blockWarnings?.length ? { blockWarnings: payload.blockWarnings } : {}),
    };
  }
  if (payload.type === 'flashcards') {
    return {
      type: 'flashcards',
      id: makeAssistantId('art_fc'),
      title: payload.title,
      deckName: payload.deckName,
      ...(defaults?.subjectId ? { subjectId: defaults.subjectId } : {}),
      cards: payload.cards.map((c) => ({
        id: makeAssistantId('fc'),
        q: c.q,
        a: c.a,
      })),
    };
  }
  return {
    type: 'mcq',
    id: makeAssistantId('art_mcq'),
    title: payload.title,
    deckTitle: payload.deckTitle,
    subject: payload.subject || defaults?.subjectName || 'General',
    questions: payload.questions.map((q) => ({
      id: makeAssistantId('mcq'),
      question: q.question,
      options: q.options.length >= 4 ? q.options : [...q.options, ...Array(4 - q.options.length).fill('')],
      correctIndex: q.correctIndex,
      explanation: q.explanation,
      difficulty: q.difficulty,
    })),
  };
}

function normalizeDedupKey(text: string): string {
  return String(text || '').toLowerCase().replace(/\s+/g, ' ').trim();
}

/**
 * Deduplicate incoming StudyFlashcards against existing cards in the same
 * subject + deck/section so repeated saves cannot create duplicate flashcards.
 */
export function deduplicateFlashcardsAgainstExisting(
  existingCards: StudyFlashcard[],
  incomingCards: StudyFlashcard[]
): { uniqueCards: StudyFlashcard[]; skippedDuplicates: number } {
  const existingKeys = new Set(
    existingCards.map(
      (c) =>
        `${c.subjectId}::${normalizeDedupKey(c.sectionName)}::${normalizeDedupKey(c.q)}::${normalizeDedupKey(c.a)}`
    )
  );
  const uniqueCards: StudyFlashcard[] = [];
  let skippedDuplicates = 0;
  for (const card of incomingCards) {
    const key = `${card.subjectId}::${normalizeDedupKey(card.sectionName)}::${normalizeDedupKey(card.q)}::${normalizeDedupKey(card.a)}`;
    if (existingKeys.has(key)) {
      skippedDuplicates += 1;
      continue;
    }
    existingKeys.add(key);
    uniqueCards.push(card);
  }
  return { uniqueCards, skippedDuplicates };
}

/**
 * Deduplicate incoming MCQ questions against existing cards in a target MCQ deck
 * using normalized question text so deck updates never append duplicate questions.
 */
export function deduplicateMcqCardsAgainstExisting<T extends { question: string }>(
  existingCards: Array<{ question: string }>,
  incomingCards: T[]
): { uniqueCards: T[]; skippedDuplicates: number } {
  const existingQuestions = new Set(existingCards.map((c) => normalizeDedupKey(c.question)));
  const uniqueCards: T[] = [];
  let skippedDuplicates = 0;
  for (const card of incomingCards) {
    const key = normalizeDedupKey(card.question);
    if (!key || existingQuestions.has(key)) {
      skippedDuplicates += 1;
      continue;
    }
    existingQuestions.add(key);
    uniqueCards.push(card);
  }
  return { uniqueCards, skippedDuplicates };
}

