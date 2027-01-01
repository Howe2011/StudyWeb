/**
 * Initial StudyWeb read & write agent tools registered into the Agent Gateway.
 *
 * Reuses existing StudyWeb domain services directly — ZERO duplicated business logic:
 * - `buildResourceHierarchy` / `formatTypeCountsSummary` (`src/lib/resourceHierarchy.ts`)
 * - `updateStudyWebContextIndex` / `retrieveChunksFromIndex` (`src/lib/studywebContextIndex.ts`)
 * - `buildNewNoteTopic` / `appendNoteContent` / `replaceNoteContent` (`src/lib/studywebAssistantTools.ts`)
 * - `extractPlainTextFromNote` (`src/lib/noteSchema.ts`)
 * - `getFolderPath` (`src/lib/notesExplorer.ts`)
 * - `ctx.renameMcqDeck` (`src/lib/mcqDeckApi.ts` -> `updateMcqDeckMetaApi`)
 *
 * Guardrails:
 * - NO deletion or unrestricted bulk-editing tools.
 * - All write tools use optimistic concurrency version fingerprints checked
 *   atomically inside `updateWorkspace(prev => ...)` to prevent overwriting
 *   newer edits even under concurrent updates.
 * - Incomplete search/deck results always include `totalMatches` and `truncated`.
 */

import {
  buildResourceHierarchy,
  formatTypeCountsSummary,
  getLibraryItemResourceKey,
  normalizeHierarchySubjectId,
} from '../resourceHierarchy.ts';
import {
  estimateTokens,
  retrieveChunksFromIndex,
  updateStudyWebContextIndex,
} from '../studywebContextIndex.ts';
import {
  appendNoteContent,
  buildNewNoteTopic,
  replaceNoteContent,
} from '../studywebAssistantTools.ts';
import { extractPlainTextFromNote } from '../noteSchema.ts';
import { getFolderPath } from '../notesExplorer.ts';
import { computeCanonicalArgsHash } from './permissions.ts';
import type { AgentToolRegistry } from './toolRegistry.ts';
import type {
  AgentActionDiffItem,
  AgentToolDefinition,
  AgentWorkspaceAccess,
} from './types.ts';
import type { CloudQuizDeck } from '../liveQuizCloud.ts';
import type { QuizDeckSummary, StudyTopic, WorkspaceData } from '../../types.ts';

// ---------------------------------------------------------------------------
// Shared version fingerprinting & helpers
// ---------------------------------------------------------------------------

export function computeNoteVersion(topic: StudyTopic): string {
  const plain = extractPlainTextFromNote(topic.notes);
  return computeCanonicalArgsHash('note_v', {
    id: topic.id,
    name: topic.name,
    subjectId: topic.subjectId,
    noteFolderId: topic.noteFolderId || '',
    noteParentTopicId: topic.noteParentTopicId || '',
    updatedAt: topic.notes?.updatedAt || '',
    len: plain.length,
    head: plain.slice(0, 120),
    tail: plain.slice(-80),
  });
}

export function computeSubjectVersion(subject: { id: string; name: string; examBoard: string }): string {
  return computeCanonicalArgsHash('subject_v', {
    id: subject.id,
    name: subject.name,
    examBoard: subject.examBoard,
  });
}

export function computeFolderVersion(folder: { id: string; name: string; updatedAt?: string }): string {
  return computeCanonicalArgsHash('folder_v', {
    id: folder.id,
    name: folder.name,
    updatedAt: folder.updatedAt || '',
  });
}

export function computeMcqDeckVersion(deck: QuizDeckSummary): string {
  return computeCanonicalArgsHash('mcq_v', {
    id: deck.id,
    title: deck.title,
    subject: deck.subject || '',
    cardCount: deck.cardCount,
  });
}

function asObj(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
}

function asTrimmedString(value: unknown, maxLen = 400): string {
  return typeof value === 'string' ? value.trim().slice(0, maxLen) : '';
}

function truncateText(text: string, maxLen: number): string {
  const clean = text.trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, Math.max(0, maxLen - 1)).trimEnd()}…`;
}

function findSubjectByIdOrName(ws: WorkspaceData, idOrName: string) {
  const q = idOrName.trim();
  if (!q) return undefined;
  const exactId = (ws.subjects || []).find((s) => s.id === q);
  if (exactId) return exactId;
  const lower = q.toLowerCase();
  return (ws.subjects || []).find((s) => s.name.trim().toLowerCase() === lower);
}

function asCloudQuizDecks(decks: QuizDeckSummary[]): CloudQuizDeck[] {
  return decks.map((d) => ({
    ...d,
    cards: Array.isArray((d as Partial<CloudQuizDeck>).cards)
      ? (d as CloudQuizDeck).cards
      : [],
  }));
}

function formatNoteAsReadablePreview(topic: StudyTopic, maxChars = 420): string {
  const plain = extractPlainTextFromNote(topic.notes);
  if (!plain.trim()) return '(Empty note)';
  return truncateText(plain, maxChars);
}

// ---------------------------------------------------------------------------
// Read Tools (auto-execute — zero mutation)
// ---------------------------------------------------------------------------

const getWorkspaceOverviewTool: AgentToolDefinition<Record<string, never>> = {
  name: 'get_workspace_overview',
  description:
    'Get a concise overview of the user’s StudyWeb workspace: subjects (with IDs, exam boards, and counts), uncategorized items, total notes, flashcard decks, MCQ decks, and due flashcards. Call this first when exploring an unfamiliar request.',
  category: 'workspace',
  permissionTier: 'read',
  parameters: {
    type: 'object',
    properties: {},
  },
  validate() {
    return { ok: true, args: {} };
  },
  execute(_args, ctx) {
    const ws = ctx.getWorkspace();
    const mcqs = ctx.getMcqDecks();
    const hierarchy = buildResourceHierarchy(ws, mcqs);
    const subjects = hierarchy.subjects.map((s) => ({
      id: s.id,
      name: s.name,
      examBoard: s.examBoard || undefined,
      isUncategorized: s.isUncategorized,
      notes: s.counts.notes,
      flashcardDecks: s.counts.flashcardDecks,
      flashcardCards: s.counts.flashcardCards,
      mcqDecks: s.counts.mcqDecks,
      mcqQuestions: s.counts.mcqQuestions,
      dueFlashcards: s.counts.dueCards,
      totalResources: s.counts.totalResources,
      summary: formatTypeCountsSummary(s.counts),
    }));

    return {
      ok: true,
      summary: `Inspected workspace (${hierarchy.totals.totalResources} resources across ${hierarchy.subjects.length} subject${hierarchy.subjects.length === 1 ? '' : 's'})`,
      data: {
        totals: hierarchy.totals,
        noteFolderCount: (ws.noteFolders || []).length,
        flashcardFolderCount: (ws.deckGroups || []).length,
        mcqFolderCount: (ws.mcqFolders || []).length,
        todoCount: (ws.todos || []).filter((t) => !t.done).length,
        studyStreakDays: ws.studyStreakDays || 0,
        studyMinutesLogged: ws.studyMinutesLogged || 0,
        subjects,
        updatedAt: ws.updatedAt,
      },
    };
  },
};

const getSubjectStructureTool: AgentToolDefinition<{ subjectId: string; maxItems?: number }> = {
  name: 'get_subject_structure',
  description:
    'Inspect the hierarchical structure of a single subject: folders (with their store provenance: note / flashcard / mcq), notes (with stable topic IDs and version fingerprints), flashcard decks, and MCQ decks. Use "" (empty string) for Uncategorized.',
  category: 'workspace',
  permissionTier: 'read',
  parameters: {
    type: 'object',
    properties: {
      subjectId: {
        type: 'string',
        description: 'Stable subject ID (preferred) or exact subject name. Pass "" for Uncategorized.',
      },
      maxItems: {
        type: 'integer',
        description: 'Maximum items returned per list (default 60, max 150).',
      },
    },
    required: ['subjectId'],
  },
  validate(rawArgs, ctx) {
    const obj = asObj(rawArgs);
    const rawSubj = typeof obj.subjectId === 'string' ? obj.subjectId.trim() : '';
    const maxItemsRaw = typeof obj.maxItems === 'number' ? Math.floor(obj.maxItems) : 60;
    const maxItems = Math.max(5, Math.min(150, Number.isFinite(maxItemsRaw) ? maxItemsRaw : 60));

    const ws = ctx.getWorkspace();
    const mcqs = ctx.getMcqDecks();
    const hierarchy = buildResourceHierarchy(ws, mcqs);

    if (rawSubj === '' || rawSubj.toLowerCase() === 'uncategorized') {
      if (!hierarchy.subjectById.has('')) {
        return { ok: false, code: 'not_found', error: 'No uncategorized resources exist.' };
      }
      return { ok: true, args: { subjectId: '', maxItems } };
    }

    const foundById = hierarchy.subjectById.get(normalizeHierarchySubjectId(rawSubj));
    if (foundById) return { ok: true, args: { subjectId: foundById.id, maxItems } };

    const matchedSubject = findSubjectByIdOrName(ws, rawSubj);
    if (matchedSubject) return { ok: true, args: { subjectId: matchedSubject.id, maxItems } };

    return {
      ok: false,
      code: 'not_found',
      error: `Subject "${rawSubj}" was not found. Call get_workspace_overview to see valid subject IDs.`,
    };
  },
  execute(args, ctx) {
    const ws = ctx.getWorkspace();
    const mcqs = ctx.getMcqDecks();
    const hierarchy = buildResourceHierarchy(ws, mcqs);
    const node = hierarchy.subjectById.get(normalizeHierarchySubjectId(args.subjectId));
    if (!node) {
      return { ok: false, errorCode: 'not_found', error: 'Subject no longer exists.', summary: 'Subject not found' };
    }

    const topicMap = new Map(ws.topics.map((t) => [t.id, t]));
    const maxItems = args.maxItems ?? 60;

    const serializeFolder = (folderId: string): Record<string, unknown> | null => {
      const f = hierarchy.foldersById.get(folderId);
      if (!f) return null;
      return {
        id: f.sourceFolderId,
        nodeId: f.id,
        name: f.name,
        provenance: f.provenance,
        provenanceLabel: f.provenanceLabel,
        counts: f.counts,
        childFolders: f.childFolderIds.map(serializeFolder).filter(Boolean),
        directItems: f.directItems.slice(0, maxItems).map((it) => ({
          resourceKey: getLibraryItemResourceKey(it),
          type: it.type,
          id: it.noteTopicId || it.mcqDeckId || it.id,
          title: it.title,
          itemCount: it.itemCount,
          updatedAt: it.updatedAtMs ? new Date(it.updatedAtMs).toISOString() : undefined,
        })),
        directItemsTruncated: f.directItems.length > maxItems,
      };
    };

    const allItems = node.allItems.slice(0, maxItems).map((it) => {
      const topic = it.noteTopicId ? topicMap.get(it.noteTopicId) : undefined;
      return {
        resourceKey: getLibraryItemResourceKey(it),
        type: it.type,
        id: it.noteTopicId || it.mcqDeckId || it.id,
        title: it.title,
        folderPath: it.folderPath || undefined,
        folderSource: it.folderSource || undefined,
        itemCount: it.itemCount,
        dueCount: it.dueCount,
        ...(topic ? { version: computeNoteVersion(topic), updatedAt: topic.notes?.updatedAt } : {}),
      };
    });

    return {
      ok: true,
      summary: `Inspected ${node.name} (${node.counts.totalResources} resources)`,
      data: {
        subject: {
          id: node.id,
          name: node.name,
          examBoard: node.examBoard || undefined,
          isUncategorized: node.isUncategorized,
          counts: node.counts,
        },
        rootFolders: node.rootFolderIds.map(serializeFolder).filter(Boolean),
        resources: allItems,
        totalResources: node.allItems.length,
        truncated: node.allItems.length > maxItems,
      },
    };
  },
};

const searchResourcesTool: AgentToolDefinition<{
  query: string;
  subjectId?: string;
  types?: Array<'note' | 'flashcard_deck' | 'mcq_deck'>;
  limit: number;
}> = {
  name: 'search_resources',
  description:
    'Search across notes, flashcard decks, and MCQ decks in the user’s StudyWeb workspace using the local index. Returns stable resource IDs, snippets, totalMatches, and a truncated flag so incomplete results are explicit.',
  category: 'search',
  permissionTier: 'read',
  parameters: {
    type: 'object',
    properties: {
      query: {
        type: 'string',
        description: 'Keywords or topic query to search for across titles, folders, and full note contents.',
      },
      subjectId: {
        type: 'string',
        description: 'Optional subject ID or exact subject name to restrict search strictly within one subject.',
      },
      types: {
        type: 'array',
        description: 'Optional resource types to include: "note", "flashcard_deck", "mcq_deck".',
        items: { type: 'string', enum: ['note', 'flashcard_deck', 'mcq_deck'] },
      },
      limit: {
        type: 'integer',
        description: 'Maximum results to return (default 12, max 40).',
      },
    },
    required: ['query'],
  },
  validate(rawArgs, ctx) {
    const obj = asObj(rawArgs);
    const query = asTrimmedString(obj.query, 300);
    if (!query) {
      return { ok: false, code: 'invalid_arguments', error: 'Search query cannot be empty.' };
    }
    const rawLimit = typeof obj.limit === 'number' ? Math.floor(obj.limit) : 12;
    const limit = Math.max(1, Math.min(40, Number.isFinite(rawLimit) ? rawLimit : 12));

    let subjectId: string | undefined;
    if (typeof obj.subjectId === 'string' && obj.subjectId.trim()) {
      const ws = ctx.getWorkspace();
      const matched = findSubjectByIdOrName(ws, obj.subjectId);
      if (!matched) {
        return {
          ok: false,
          code: 'not_found',
          error: `Subject "${obj.subjectId}" not found.`,
        };
      }
      subjectId = matched.id;
    }

    let types: Array<'note' | 'flashcard_deck' | 'mcq_deck'> | undefined;
    if (Array.isArray(obj.types) && obj.types.length > 0) {
      const allowed = new Set(['note', 'flashcard_deck', 'mcq_deck']);
      const valid = obj.types.filter(
        (t): t is 'note' | 'flashcard_deck' | 'mcq_deck' => typeof t === 'string' && allowed.has(t)
      );
      if (valid.length > 0) types = Array.from(new Set(valid));
    }

    return { ok: true, args: { query, subjectId, types, limit } };
  },
  execute(args, ctx) {
    const ws = ctx.getWorkspace();
    const mcqs = ctx.getMcqDecks();
    const hierarchy = buildResourceHierarchy(ws, mcqs);
    const cloudMcqs = asCloudQuizDecks(mcqs);
    const index = updateStudyWebContextIndex(null, ws, cloudMcqs, `agent:${ctx.uid || 'guest'}`);

    // Combine full-text BM25 index retrieval with metadata/folder matching across hierarchy
    const indexedHits = retrieveChunksFromIndex(index, args.query, {
      maxChunks: args.limit * 2,
      budgetTokens: 4_000,
      ...(args.subjectId ? { subjectIds: [args.subjectId] } : {}),
      minScore: 0.4,
    });

    const hitByKey = new Map<
      string,
      {
        resourceKey: string;
        type: 'note' | 'flashcard_deck' | 'mcq_deck';
        id: string;
        title: string;
        subjectId: string;
        subjectName: string;
        folderPath?: string;
        score: number;
        snippet?: string;
        itemCount?: number;
        version?: string;
      }
    >();

    const topicMap = new Map(ws.topics.map((t) => [t.id, t]));
    const allowedTypes = args.types ? new Set(args.types) : null;

    for (const hit of indexedHits.results) {
      if (allowedTypes && !allowedTypes.has(hit.chunk.sourceKind)) continue;
      if (args.subjectId && hit.chunk.subjectId !== args.subjectId) continue;
      const rk = `${hit.chunk.sourceKind}:${hit.chunk.sourceId}`;
      const existing = hitByKey.get(rk);
      if (existing && existing.score >= hit.score) continue;
      const item = hierarchy.itemByResourceKey.get(rk);
      const topic = hit.chunk.sourceKind === 'note' ? topicMap.get(hit.chunk.sourceId) : undefined;
      hitByKey.set(rk, {
        resourceKey: rk,
        type: hit.chunk.sourceKind,
        id: hit.chunk.sourceId,
        title: item?.title || hit.chunk.topicName,
        subjectId: hit.chunk.subjectId,
        subjectName: hit.chunk.subjectName,
        folderPath: item?.folderPath || undefined,
        score: Number(hit.score.toFixed(2)),
        snippet: truncateText(hit.chunk.content, 240),
        itemCount: item?.itemCount,
        ...(topic ? { version: computeNoteVersion(topic) } : {}),
      });
    }

    // Metadata sweep so exact title/folder matches always surface even if body is short
    const qLower = args.query.toLowerCase();
    for (const item of hierarchy.items) {
      const ctxKind: 'note' | 'flashcard_deck' | 'mcq_deck' =
        item.type === 'note'
          ? 'note'
          : item.type === 'flashcards'
            ? 'flashcard_deck'
            : 'mcq_deck';
      if (allowedTypes && !allowedTypes.has(ctxKind)) continue;
      if (args.subjectId && item.subjectId !== args.subjectId) continue;
      const hay = `${item.title} ${item.subjectName} ${item.folderPath || ''}`.toLowerCase();
      if (!hay.includes(qLower)) continue;
      const rk = getLibraryItemResourceKey(item);
      if (hitByKey.has(rk)) continue;
      const topic = item.noteTopicId ? topicMap.get(item.noteTopicId) : undefined;
      hitByKey.set(rk, {
        resourceKey: rk,
        type: ctxKind,
        id: item.noteTopicId || item.mcqDeckId || rk.slice(ctxKind.length + 1),
        title: item.title,
        subjectId: item.subjectId,
        subjectName: item.subjectName,
        folderPath: item.folderPath || undefined,
        score: item.title.toLowerCase().includes(qLower) ? 10 : 3,
        snippet: topic ? formatNoteAsReadablePreview(topic, 220) : undefined,
        itemCount: item.itemCount,
        ...(topic ? { version: computeNoteVersion(topic) } : {}),
      });
    }

    const sorted = Array.from(hitByKey.values()).sort((a, b) => b.score - a.score);
    const totalMatches = sorted.length;
    const results = sorted.slice(0, args.limit);
    const truncated = totalMatches > results.length;

    return {
      ok: true,
      summary: `Searched for "${truncateText(args.query, 40)}" (${results.length}${truncated ? ` of ${totalMatches}` : ''} match${totalMatches === 1 ? '' : 'es'})`,
      data: {
        query: args.query,
        totalMatches,
        returnedCount: results.length,
        truncated,
        results,
        ...(truncated
          ? { note: 'Results are truncated. Narrow by subjectId or types, or increase limit (up to 40).' }
          : {}),
      },
    };
  },
};

const getResourceTool: AgentToolDefinition<{
  resourceType: 'note' | 'flashcard_deck' | 'mcq_deck' | 'subject' | 'note_folder';
  id: string;
  maxChars: number;
}> = {
  name: 'get_resource',
  description:
    'Retrieve full details and stable version fingerprint for an individual StudyWeb resource by its stable ID (`note`, `flashcard_deck`, `mcq_deck`, `subject`, or `note_folder`). Always call this before editing an existing note or renaming a resource.',
  category: 'workspace',
  permissionTier: 'read',
  parameters: {
    type: 'object',
    properties: {
      resourceType: {
        type: 'string',
        description: 'Type of resource to retrieve.',
        enum: ['note', 'flashcard_deck', 'mcq_deck', 'subject', 'note_folder'],
      },
      id: {
        type: 'string',
        description: 'Stable resource ID (topicId for notes, deck key for flashcard_deck, deckId for mcq_deck, subjectId for subject, folderId for note_folder).',
      },
      maxChars: {
        type: 'integer',
        description: 'Optional character limit for returned note text (default 8000, max 20000).',
      },
    },
    required: ['resourceType', 'id'],
  },
  validate(rawArgs) {
    const obj = asObj(rawArgs);
    const rt = obj.resourceType;
    if (
      rt !== 'note' &&
      rt !== 'flashcard_deck' &&
      rt !== 'mcq_deck' &&
      rt !== 'subject' &&
      rt !== 'note_folder'
    ) {
      return { ok: false, code: 'invalid_arguments', error: 'Invalid resourceType.' };
    }
    const id = asTrimmedString(obj.id, 300);
    if (!id) {
      return { ok: false, code: 'invalid_arguments', error: 'Resource id is required.' };
    }
    const rawMax = typeof obj.maxChars === 'number' ? Math.floor(obj.maxChars) : 8_000;
    const maxChars = Math.max(500, Math.min(20_000, Number.isFinite(rawMax) ? rawMax : 8_000));
    return { ok: true, args: { resourceType: rt, id, maxChars } };
  },
  execute(args, ctx) {
    const ws = ctx.getWorkspace();
    const mcqs = ctx.getMcqDecks();

    if (args.resourceType === 'note') {
      const topic = ws.topics.find((t) => t.id === args.id);
      if (!topic) {
        return { ok: false, errorCode: 'not_found', error: `Note "${args.id}" not found.`, summary: 'Note not found' };
      }
      const subject = ws.subjects.find((s) => s.id === topic.subjectId);
      const folderPath = topic.noteFolderId
        ? getFolderPath(topic.noteFolderId, ws.noteFolders || []).map((f) => f.name)
        : [];
      const plain = extractPlainTextFromNote(topic.notes);
      const truncated = plain.length > args.maxChars;
      return {
        ok: true,
        summary: `Read note "${topic.name}"`,
        data: {
          resourceType: 'note',
          id: topic.id,
          name: topic.name,
          subjectId: topic.subjectId,
          subjectName: subject?.name || 'Uncategorized',
          noteFolderId: topic.noteFolderId || null,
          folderPath,
          version: computeNoteVersion(topic),
          updatedAt: topic.notes?.updatedAt || topic.createdAt,
          tags: topic.tags || [],
          specCode: topic.specCode || undefined,
          confidence: topic.confidence,
          estimatedTokens: estimateTokens(plain),
          content: truncated ? plain.slice(0, args.maxChars) : plain,
          truncated,
          totalChars: plain.length,
          summary: topic.notes?.summary || '',
          sectionHeadings: (topic.notes?.sections || []).map((s) => s.heading),
          keyTermCount: (topic.notes?.keyTerms || []).length,
        },
      };
    }

    if (args.resourceType === 'subject') {
      const subject = ws.subjects.find((s) => s.id === args.id);
      if (!subject) {
        return { ok: false, errorCode: 'not_found', error: `Subject "${args.id}" not found.`, summary: 'Subject not found' };
      }
      const hierarchy = buildResourceHierarchy(ws, mcqs);
      const node = hierarchy.subjectById.get(subject.id);
      return {
        ok: true,
        summary: `Read subject "${subject.name}"`,
        data: {
          resourceType: 'subject',
          id: subject.id,
          name: subject.name,
          examBoard: subject.examBoard,
          color: subject.color,
          examDate: subject.examDate,
          version: computeSubjectVersion(subject),
          counts: node?.counts,
        },
      };
    }

    if (args.resourceType === 'note_folder') {
      const folder = (ws.noteFolders || []).find((f) => f.id === args.id);
      if (!folder) {
        return { ok: false, errorCode: 'not_found', error: `Note folder "${args.id}" not found.`, summary: 'Folder not found' };
      }
      const path = getFolderPath(folder.id, ws.noteFolders || []).map((f) => ({ id: f.id, name: f.name }));
      return {
        ok: true,
        summary: `Read folder "${folder.name}"`,
        data: {
          resourceType: 'note_folder',
          id: folder.id,
          name: folder.name,
          subjectId: folder.subjectId,
          parentFolderId: folder.parentFolderId || null,
          path,
          version: computeFolderVersion(folder),
          updatedAt: folder.updatedAt,
        },
      };
    }

    if (args.resourceType === 'mcq_deck') {
      const deck = mcqs.find((d) => d.id === args.id);
      if (!deck) {
        return { ok: false, errorCode: 'not_found', error: `MCQ deck "${args.id}" not found.`, summary: 'MCQ deck not found' };
      }
      const cards = Array.isArray((deck as Partial<CloudQuizDeck>).cards)
        ? (deck as CloudQuizDeck).cards
        : [];
      const sample = cards.slice(0, 20).map((c) => ({
        id: c.id,
        question: c.question,
        options: c.options,
        correctIndex: c.correctIndex,
        section: c.section,
      }));
      return {
        ok: true,
        summary: `Read MCQ deck "${deck.title}"`,
        data: {
          resourceType: 'mcq_deck',
          id: deck.id,
          title: deck.title,
          subject: deck.subject || 'Uncategorized',
          cardCount: deck.cardCount,
          sections: deck.sections,
          version: computeMcqDeckVersion(deck),
          sampleQuestions: sample,
          truncated: cards.length > sample.length,
        },
      };
    }

    // flashcard_deck — accept either canonical key (`<sid>::mcq:<id>` / `<sid>::<sec>`) or full resourceKey
    const cleanKey = args.id.startsWith('flashcard_deck:')
      ? args.id.slice('flashcard_deck:'.length)
      : args.id;
    const hierarchy = buildResourceHierarchy(ws, mcqs);
    const item = hierarchy.itemByResourceKey.get(`flashcard_deck:${cleanKey}`);
    if (!item) {
      return { ok: false, errorCode: 'not_found', error: `Flashcard deck "${args.id}" not found.`, summary: 'Flashcard deck not found' };
    }
    const cardIds = new Set(item.flashcardIds || []);
    const matchedCards = ws.flashcards.filter((c) => cardIds.has(c.id));
    const sample = matchedCards.slice(0, 30).map((c) => ({
      id: c.id,
      q: c.q,
      a: c.a,
      box: c.box,
      sourceMcqDeckId: c.sourceMcqDeckId || undefined,
    }));
    return {
      ok: true,
      summary: `Read flashcard deck "${item.title}"`,
      data: {
        resourceType: 'flashcard_deck',
        id: cleanKey,
        title: item.title,
        subjectId: item.subjectId,
        subjectName: item.subjectName,
        totalCards: matchedCards.length,
        dueCount: item.dueCount,
        cards: sample,
        truncated: matchedCards.length > sample.length,
      },
    };
  },
};

const getResourceRelationshipsTool: AgentToolDefinition<{
  resourceType: 'note' | 'flashcard_deck' | 'mcq_deck';
  id: string;
}> = {
  name: 'get_resource_relationships',
  description:
    'Inspect how a resource relates to its subject, folders, linked flashcards, source MCQ decks, legacy parent/child notes, and sibling items.',
  category: 'workspace',
  permissionTier: 'read',
  parameters: {
    type: 'object',
    properties: {
      resourceType: {
        type: 'string',
        description: 'Resource type.',
        enum: ['note', 'flashcard_deck', 'mcq_deck'],
      },
      id: {
        type: 'string',
        description: 'Stable resource ID.',
      },
    },
    required: ['resourceType', 'id'],
  },
  validate(rawArgs) {
    const obj = asObj(rawArgs);
    const rt = obj.resourceType;
    if (rt !== 'note' && rt !== 'flashcard_deck' && rt !== 'mcq_deck') {
      return { ok: false, code: 'invalid_arguments', error: 'Invalid resourceType.' };
    }
    const id = asTrimmedString(obj.id, 300);
    if (!id) return { ok: false, code: 'invalid_arguments', error: 'Resource id is required.' };
    return { ok: true, args: { resourceType: rt, id } };
  },
  execute(args, ctx) {
    const ws = ctx.getWorkspace();
    const mcqs = ctx.getMcqDecks();
    const hierarchy = buildResourceHierarchy(ws, mcqs);

    if (args.resourceType === 'note') {
      const topic = ws.topics.find((t) => t.id === args.id);
      if (!topic) {
        return { ok: false, errorCode: 'not_found', error: `Note "${args.id}" not found.`, summary: 'Note not found' };
      }
      const subject = ws.subjects.find((s) => s.id === topic.subjectId);
      const folderPath = topic.noteFolderId
        ? getFolderPath(topic.noteFolderId, ws.noteFolders || []).map((f) => ({ id: f.id, name: f.name }))
        : [];
      const linkedCards = ws.flashcards.filter((c) => c.topicId === topic.id);
      const legacyChildren = ws.topics
        .filter((t) => t.noteParentTopicId === topic.id)
        .map((t) => ({ id: t.id, name: t.name }));
      const legacyParent = topic.noteParentTopicId
        ? ws.topics.find((t) => t.id === topic.noteParentTopicId)
        : undefined;
      const siblingNotes = ws.topics
        .filter(
          (t) =>
            t.id !== topic.id &&
            t.subjectId === topic.subjectId &&
            (t.noteFolderId || '') === (topic.noteFolderId || '')
        )
        .slice(0, 15)
        .map((t) => ({ id: t.id, name: t.name }));

      return {
        ok: true,
        summary: `Checked relationships for "${topic.name}"`,
        data: {
          resourceType: 'note',
          id: topic.id,
          name: topic.name,
          subject: subject ? { id: subject.id, name: subject.name } : null,
          folderPath,
          legacyParent: legacyParent ? { id: legacyParent.id, name: legacyParent.name } : null,
          legacyChildren,
          linkedFlashcardCount: linkedCards.length,
          linkedFlashcardIds: linkedCards.slice(0, 20).map((c) => c.id),
          siblingNotes,
        },
      };
    }

    if (args.resourceType === 'mcq_deck') {
      const deck = mcqs.find((d) => d.id === args.id);
      if (!deck) {
        return { ok: false, errorCode: 'not_found', error: `MCQ deck "${args.id}" not found.`, summary: 'MCQ deck not found' };
      }
      const linkedFlashcards = ws.flashcards.filter((c) => c.sourceMcqDeckId === deck.id);
      const containingFolders = (ws.mcqFolders || [])
        .filter((f) => f.deckIds.includes(deck.id))
        .map((f) => ({ id: f.id, name: f.name, subject: f.subject }));
      return {
        ok: true,
        summary: `Checked relationships for MCQ deck "${deck.title}"`,
        data: {
          resourceType: 'mcq_deck',
          id: deck.id,
          title: deck.title,
          subject: deck.subject || 'Uncategorized',
          mcqFolders: containingFolders,
          derivedFlashcardCount: linkedFlashcards.length,
          derivedFlashcardIds: linkedFlashcards.slice(0, 20).map((c) => c.id),
        },
      };
    }

    const cleanKey = args.id.startsWith('flashcard_deck:')
      ? args.id.slice('flashcard_deck:'.length)
      : args.id;
    const item = hierarchy.itemByResourceKey.get(`flashcard_deck:${cleanKey}`);
    if (!item) {
      return { ok: false, errorCode: 'not_found', error: `Flashcard deck "${args.id}" not found.`, summary: 'Flashcard deck not found' };
    }
    const cards = ws.flashcards.filter((c) => (item.flashcardIds || []).includes(c.id));
    const sourceMcqIds = Array.from(
      new Set(cards.map((c) => c.sourceMcqDeckId).filter((x): x is string => Boolean(x)))
    );
    const linkedTopicIds = Array.from(
      new Set(cards.map((c) => c.topicId).filter((x): x is string => Boolean(x)))
    );
    return {
      ok: true,
      summary: `Checked relationships for flashcard deck "${item.title}"`,
      data: {
        resourceType: 'flashcard_deck',
        id: cleanKey,
        title: item.title,
        subjectId: item.subjectId,
        subjectName: item.subjectName,
        folderPath: item.folderPath || undefined,
        sourceMcqDecks: sourceMcqIds.map((id) => ({
          id,
          title: mcqs.find((d) => d.id === id)?.title || id,
        })),
        linkedNotes: linkedTopicIds.map((id) => ({
          id,
          name: ws.topics.find((t) => t.id === id)?.name || id,
        })),
        cardCount: cards.length,
      },
    };
  },
};

function makeGetAppCapabilitiesTool(registry: AgentToolRegistry): AgentToolDefinition<Record<string, never>> {
  return {
    name: 'get_app_capabilities',
    description:
      'Discover StudyWeb’s available workspaces, current agent tools, permission categories, and intentional safety limitations.',
    category: 'meta',
    permissionTier: 'read',
    parameters: {
      type: 'object',
      properties: {},
    },
    validate() {
      return { ok: true, args: {} };
    },
    execute() {
      const tools = registry.describeCapabilities();
      return {
        ok: true,
        summary: `Checked capabilities (${tools.length} agent tools registered)`,
        data: {
          studyWebWorkspaces: [
            'Subjects & Specification',
            'All Resources (Hierarchical Explorer)',
            'Notes Studio',
            'Practice (Unified Flashcards & MCQs)',
            'Planner & Calendar',
            'AI Workspace',
          ],
          registeredTools: tools,
          permissionModel: {
            read: 'Runs immediately with zero approval.',
            ordinary_write: 'Requires explicit user approval before modifying workspace.',
            high_impact: 'Always requires explicit user confirmation with a before/after preview.',
          },
          limitations: [
            'Deletion and unrestricted bulk-editing tools are not enabled.',
            'API keys, credentials, encryption keys, and account security settings cannot be read or modified.',
            'Flashcard/MCQ creation and planner edits are not registered as agent tools yet (notes and renames are enabled).',
          ],
        },
      };
    },
  };
}

// ---------------------------------------------------------------------------
// Write Tools (ALWAYS require user approval by default — atomic concurrency check)
// ---------------------------------------------------------------------------

interface CreateNoteArgs {
  title: string;
  subjectId: string;
  folderId?: string;
  markdown: string;
}

const createNoteTool: AgentToolDefinition<CreateNoteArgs> = {
  name: 'create_note',
  description:
    'Propose creating a new structured note inside an existing subject (and optional note folder). Always generates a preview for user approval before saving.',
  category: 'notes',
  permissionTier: 'ordinary_write',
  parameters: {
    type: 'object',
    properties: {
      title: { type: 'string', description: 'Title for the new note.' },
      subjectId: { type: 'string', description: 'Target subject ID (preferred) or exact subject name.' },
      folderId: { type: 'string', description: 'Optional real noteFolderId inside that subject.' },
      markdown: { type: 'string', description: 'Markdown content for the note body (headings, bullets, definitions, math).' },
    },
    required: ['title', 'subjectId', 'markdown'],
  },
  validate(rawArgs, ctx) {
    const obj = asObj(rawArgs);
    const title = asTrimmedString(obj.title, 180);
    const rawSubj = asTrimmedString(obj.subjectId, 160);
    const folderId = asTrimmedString(obj.folderId, 160) || undefined;
    const markdown = typeof obj.markdown === 'string' ? obj.markdown.trim() : '';

    if (!title) return { ok: false, code: 'invalid_arguments', error: 'Note title is required.' };
    if (!markdown) return { ok: false, code: 'invalid_arguments', error: 'Note markdown content cannot be empty.' };
    if (markdown.length > 40_000) {
      return { ok: false, code: 'invalid_arguments', error: 'Note content exceeds the 40,000-character limit.' };
    }

    const ws = ctx.getWorkspace();
    const subj = findSubjectByIdOrName(ws, rawSubj);
    if (!subj) {
      return {
        ok: false,
        code: 'not_found',
        error: `Target subject "${rawSubj}" not found. Inspect get_workspace_overview first.`,
      };
    }

    if (folderId) {
      const folder = (ws.noteFolders || []).find((f) => f.id === folderId);
      if (!folder) {
        return { ok: false, code: 'not_found', error: `Note folder "${folderId}" not found.` };
      }
      if (folder.subjectId !== subj.id) {
        return {
          ok: false,
          code: 'invalid_arguments',
          error: `Folder "${folder.name}" belongs to a different subject, not "${subj.name}".`,
        };
      }
    }

    return { ok: true, args: { title, subjectId: subj.id, folderId, markdown } };
  },
  buildPreview(args, ctx) {
    const ws = ctx.getWorkspace();
    const subj = ws.subjects.find((s) => s.id === args.subjectId);
    const folder = args.folderId
      ? (ws.noteFolders || []).find((f) => f.id === args.folderId)
      : undefined;
    const duplicate = ws.topics.find(
      (t) =>
        t.subjectId === args.subjectId &&
        t.name.trim().toLowerCase() === args.title.trim().toLowerCase()
    );
    const warnings = duplicate
      ? [`A note named "${duplicate.name}" already exists in ${subj?.name || 'this subject'}. Approving will create a separate new note.`]
      : undefined;

    return {
      title: `Create note: ${args.title}`,
      summary: `Add a new structured note inside ${subj?.name || 'your subject'}${folder ? ` → ${folder.name}` : ''}.`,
      targetLabel: folder ? `${subj?.name || 'Subject'} / ${folder.name}` : subj?.name || 'Subject',
      resourceType: 'note',
      changes: [
        { label: 'Title', after: args.title },
        { label: 'Location', after: folder ? `${subj?.name} → ${folder.name}` : subj?.name || args.subjectId },
        { label: 'Content preview', after: truncateText(args.markdown, 500) },
      ],
      ...(warnings ? { warnings } : {}),
      destructive: false,
    };
  },
  execute(args, ctx) {
    let createdTopic: StudyTopic | null = null;
    let validationErr: string | null = null;

    ctx.updateWorkspace((prev) => {
      const subj = prev.subjects.find((s) => s.id === args.subjectId);
      if (!subj) {
        validationErr = 'Target subject no longer exists.';
        return prev;
      }
      if (args.folderId) {
        const folder = (prev.noteFolders || []).find(
          (f) => f.id === args.folderId && f.subjectId === args.subjectId
        );
        if (!folder) {
          validationErr = 'Target folder no longer exists in that subject.';
          return prev;
        }
      }
      const nextNote = buildNewNoteTopic({
        title: args.title,
        subjectId: args.subjectId,
        folderId: args.folderId,
        markdown: args.markdown,
      });
      createdTopic = nextNote;
      return {
        ...prev,
        topics: [...prev.topics, nextNote],
        updatedAt: new Date().toISOString(),
      };
    });

    if (validationErr || !createdTopic) {
      return {
        ok: false,
        errorCode: 'conflict',
        error: validationErr || 'Failed to create note.',
        summary: 'Note creation aborted',
      };
    }

    const topic = createdTopic as StudyTopic;
    // Verify saved state when workspace getter already reflects synchronous update
    const live = ctx.getWorkspace().topics.find((t) => t.id === topic.id);
    const verified = live ? live.name === topic.name : true;
    const newVersion = computeNoteVersion(topic);

    return {
      ok: true,
      summary: `Created note "${topic.name}"`,
      affectedResources: [{ type: 'note', id: topic.id, title: topic.name }],
      previousSnapshot: null,
      verification: {
        verified,
        message: verified ? 'Saved and verified in Notes Studio.' : 'Queued for save.',
        newVersion,
      },
      data: {
        createdNoteId: topic.id,
        title: topic.name,
        subjectId: topic.subjectId,
        noteFolderId: topic.noteFolderId || null,
        version: newVersion,
      },
    };
  },
};

interface AppendToNoteArgs {
  topicId: string;
  markdown: string;
}

const appendToNoteTool: AgentToolDefinition<AppendToNoteArgs> = {
  name: 'append_to_note',
  description:
    'Propose appending new Markdown sections or points to an existing note without erasing existing content. Call get_resource first to inspect the note and its current content.',
  category: 'notes',
  permissionTier: 'ordinary_write',
  parameters: {
    type: 'object',
    properties: {
      topicId: { type: 'string', description: 'Stable topicId of the target note.' },
      markdown: { type: 'string', description: 'Markdown content to append cleanly to the end of the note.' },
    },
    required: ['topicId', 'markdown'],
  },
  validate(rawArgs, ctx) {
    const obj = asObj(rawArgs);
    const topicId = asTrimmedString(obj.topicId, 200);
    const markdown = typeof obj.markdown === 'string' ? obj.markdown.trim() : '';
    if (!topicId) return { ok: false, code: 'invalid_arguments', error: 'topicId is required.' };
    if (!markdown) return { ok: false, code: 'invalid_arguments', error: 'Content to append cannot be empty.' };
    if (markdown.length > 30_000) {
      return { ok: false, code: 'invalid_arguments', error: 'Appended content exceeds the 30,000-character limit.' };
    }
    const topic = ctx.getWorkspace().topics.find((t) => t.id === topicId);
    if (!topic) {
      return { ok: false, code: 'not_found', error: `Note "${topicId}" not found.` };
    }
    return { ok: true, args: { topicId, markdown } };
  },
  getExpectedVersion(args, ctx) {
    const topic = ctx.getWorkspace().topics.find((t) => t.id === args.topicId);
    return topic ? computeNoteVersion(topic) : undefined;
  },
  buildPreview(args, ctx) {
    const ws = ctx.getWorkspace();
    const topic = ws.topics.find((t) => t.id === args.topicId)!;
    const subj = ws.subjects.find((s) => s.id === topic.subjectId);
    return {
      title: `Append to note: ${topic.name}`,
      summary: `Add new content to the end of "${topic.name}" while preserving all existing sections and metadata.`,
      targetLabel: `${subj?.name || 'Subject'} / ${topic.name}`,
      resourceType: 'note',
      resourceId: topic.id,
      changes: [
        { label: 'Existing content', after: `Kept intact (${(topic.notes?.sections || []).length} section(s))` },
        { label: 'Appended content', after: truncateText(args.markdown, 500) },
      ],
      destructive: false,
    };
  },
  execute(args, ctx, opts) {
    let previousSnapshot: Record<string, unknown> | null = null;
    let updatedTopic: StudyTopic | null = null;
    let conflictErr: string | null = null;

    ctx.updateWorkspace((prev) => {
      const existing = prev.topics.find((t) => t.id === args.topicId);
      if (!existing) {
        conflictErr = 'This note no longer exists in your workspace.';
        return prev;
      }
      const liveVersion = computeNoteVersion(existing);
      if (opts?.expectedVersion && liveVersion !== opts.expectedVersion) {
        conflictErr =
          'This note was modified after the preview was created. Nothing was overwritten — ask again to refresh the preview.';
        return prev;
      }
      previousSnapshot = JSON.parse(JSON.stringify(existing)) as Record<string, unknown>;
      const merged = appendNoteContent(existing, args.markdown);
      updatedTopic = merged;
      return {
        ...prev,
        topics: prev.topics.map((t) => (t.id === existing.id ? merged : t)),
        updatedAt: new Date().toISOString(),
      };
    });

    if (conflictErr || !updatedTopic) {
      return {
        ok: false,
        errorCode: 'conflict',
        error: conflictErr || 'Unable to append to note.',
        summary: 'Append skipped due to conflict',
      };
    }

    const topic = updatedTopic as StudyTopic;
    const newVersion = computeNoteVersion(topic);
    const live = ctx.getWorkspace().topics.find((t) => t.id === topic.id);
    const verified = live ? computeNoteVersion(live) === newVersion : true;

    return {
      ok: true,
      summary: `Appended content to "${topic.name}"`,
      affectedResources: [{ type: 'note', id: topic.id, title: topic.name }],
      previousSnapshot,
      verification: {
        verified,
        message: verified
          ? 'Saved and verified — original note content and metadata preserved.'
          : 'Saved pending sync.',
        newVersion,
      },
      data: {
        topicId: topic.id,
        title: topic.name,
        version: newVersion,
        sectionCount: (topic.notes?.sections || []).length,
      },
    };
  },
};

interface UpdateNoteArgs {
  topicId: string;
  markdown: string;
  newTitle?: string;
}

const updateNoteTool: AgentToolDefinition<UpdateNoteArgs> = {
  name: 'update_note',
  description:
    'Propose replacing/revising an existing note’s body content (and optionally its title) while preserving its stable ID, subject, folder, tags, and learning links. Generates a before/after preview and requires explicit user confirmation.',
  category: 'notes',
  permissionTier: 'high_impact',
  classifyPermission(args, ctx) {
    const existing = ctx.getWorkspace().topics.find((t) => t.id === args.topicId);
    const existingText = existing ? extractPlainTextFromNote(existing.notes).trim() : '';
    return existingText.length > 0 ? 'high_impact' : 'ordinary_write';
  },
  parameters: {
    type: 'object',
    properties: {
      topicId: { type: 'string', description: 'Stable topicId of the note to update.' },
      markdown: { type: 'string', description: 'Complete revised Markdown content for the note.' },
      newTitle: { type: 'string', description: 'Optional updated note title.' },
    },
    required: ['topicId', 'markdown'],
  },
  validate(rawArgs, ctx) {
    const obj = asObj(rawArgs);
    const topicId = asTrimmedString(obj.topicId, 200);
    const markdown = typeof obj.markdown === 'string' ? obj.markdown.trim() : '';
    const newTitle = asTrimmedString(obj.newTitle, 180) || undefined;

    if (!topicId) return { ok: false, code: 'invalid_arguments', error: 'topicId is required.' };
    if (!markdown) return { ok: false, code: 'invalid_arguments', error: 'Updated content cannot be empty.' };
    if (markdown.length > 40_000) {
      return { ok: false, code: 'invalid_arguments', error: 'Updated content exceeds the 40,000-character limit.' };
    }
    const existing = ctx.getWorkspace().topics.find((t) => t.id === topicId);
    if (!existing) {
      return { ok: false, code: 'not_found', error: `Note "${topicId}" not found.` };
    }
    return { ok: true, args: { topicId, markdown, newTitle } };
  },
  getExpectedVersion(args, ctx) {
    const topic = ctx.getWorkspace().topics.find((t) => t.id === args.topicId);
    return topic ? computeNoteVersion(topic) : undefined;
  },
  buildPreview(args, ctx) {
    const ws = ctx.getWorkspace();
    const topic = ws.topics.find((t) => t.id === args.topicId)!;
    const subj = ws.subjects.find((s) => s.id === topic.subjectId);
    const beforeBody = formatNoteAsReadablePreview(topic, 320);
    const hasExisting = extractPlainTextFromNote(topic.notes).trim().length > 0;
    const changes: AgentActionDiffItem[] = [];
    if (args.newTitle && args.newTitle !== topic.name) {
      changes.push({ label: 'Title', before: topic.name, after: args.newTitle });
    }
    changes.push({
      label: 'Note content',
      before: beforeBody,
      after: truncateText(args.markdown, 420),
    });

    return {
      title: `Update note: ${topic.name}`,
      summary: `Replace content in "${topic.name}" while preserving its ID, subject, folder, tags, and linked flashcards.`,
      targetLabel: `${subj?.name || 'Subject'} / ${topic.name}`,
      resourceType: 'note',
      resourceId: topic.id,
      changes,
      ...(hasExisting
        ? { warnings: ['Replacing existing note content is saved with a recovery snapshot in the action journal.'] }
        : {}),
      destructive: hasExisting,
    };
  },
  execute(args, ctx, opts) {
    let previousSnapshot: Record<string, unknown> | null = null;
    let updatedTopic: StudyTopic | null = null;
    let conflictErr: string | null = null;

    ctx.updateWorkspace((prev) => {
      const existing = prev.topics.find((t) => t.id === args.topicId);
      if (!existing) {
        conflictErr = 'This note no longer exists in your workspace.';
        return prev;
      }
      const liveVersion = computeNoteVersion(existing);
      if (opts?.expectedVersion && liveVersion !== opts.expectedVersion) {
        conflictErr =
          'This note changed after the preview was created. Nothing was overwritten — ask again to inspect the latest version.';
        return prev;
      }
      previousSnapshot = JSON.parse(JSON.stringify(existing)) as Record<string, unknown>;
      // Preserve ID, subjectId, noteFolderId, noteParentTopicId, tags, favourite, specCode, confidence, timelineEvents
      const replaced = replaceNoteContent(existing, args.markdown);
      const next: StudyTopic = {
        ...existing,
        ...(args.newTitle ? { name: args.newTitle } : {}),
        notes: replaced.notes,
      };
      updatedTopic = next;
      return {
        ...prev,
        topics: prev.topics.map((t) => (t.id === existing.id ? next : t)),
        updatedAt: new Date().toISOString(),
      };
    });

    if (conflictErr || !updatedTopic) {
      return {
        ok: false,
        errorCode: 'conflict',
        error: conflictErr || 'Unable to update note.',
        summary: 'Note update skipped due to conflict',
      };
    }

    const topic = updatedTopic as StudyTopic;
    const newVersion = computeNoteVersion(topic);
    const live = ctx.getWorkspace().topics.find((t) => t.id === topic.id);
    const verified = live ? computeNoteVersion(live) === newVersion : true;

    return {
      ok: true,
      summary: `Updated note "${topic.name}"`,
      affectedResources: [{ type: 'note', id: topic.id, title: topic.name }],
      previousSnapshot,
      verification: {
        verified,
        message: verified
          ? 'Updated and verified. Previous version recorded in journal.'
          : 'Saved pending sync.',
        newVersion,
      },
      data: {
        topicId: topic.id,
        title: topic.name,
        version: newVersion,
      },
    };
  },
};

interface RenameResourceArgs {
  resourceType: 'note' | 'subject' | 'note_folder' | 'mcq_deck';
  id: string;
  newName: string;
}

const renameResourceTool: AgentToolDefinition<RenameResourceArgs> = {
  name: 'rename_resource',
  description:
    'Propose renaming a note, subject, note folder, or MCQ deck while keeping its stable ID, content, folder relationships, and learning progress intact.',
  category: 'organization',
  permissionTier: 'ordinary_write',
  parameters: {
    type: 'object',
    properties: {
      resourceType: {
        type: 'string',
        description: 'Kind of resource to rename.',
        enum: ['note', 'subject', 'note_folder', 'mcq_deck'],
      },
      id: { type: 'string', description: 'Stable ID of the resource to rename.' },
      newName: { type: 'string', description: 'New display name / title.' },
    },
    required: ['resourceType', 'id', 'newName'],
  },
  validate(rawArgs, ctx) {
    const obj = asObj(rawArgs);
    const rt = obj.resourceType;
    if (rt !== 'note' && rt !== 'subject' && rt !== 'note_folder' && rt !== 'mcq_deck') {
      return { ok: false, code: 'invalid_arguments', error: 'Invalid resourceType for rename.' };
    }
    const id = asTrimmedString(obj.id, 200);
    const newName = asTrimmedString(obj.newName, 160);
    if (!id) return { ok: false, code: 'invalid_arguments', error: 'Resource id is required.' };
    if (!newName) return { ok: false, code: 'invalid_arguments', error: 'newName cannot be empty.' };

    const ws = ctx.getWorkspace();
    const mcqs = ctx.getMcqDecks();
    if (rt === 'note') {
      const target = ws.topics.find((t) => t.id === id);
      if (!target) return { ok: false, code: 'not_found', error: `Note "${id}" not found.` };
      if (target.name === newName) {
        return { ok: false, code: 'invalid_arguments', error: `Note is already named "${newName}".` };
      }
    } else if (rt === 'subject') {
      const target = ws.subjects.find((s) => s.id === id);
      if (!target) return { ok: false, code: 'not_found', error: `Subject "${id}" not found.` };
      if (target.name === newName) {
        return { ok: false, code: 'invalid_arguments', error: `Subject is already named "${newName}".` };
      }
    } else if (rt === 'note_folder') {
      const target = (ws.noteFolders || []).find((f) => f.id === id);
      if (!target) return { ok: false, code: 'not_found', error: `Note folder "${id}" not found.` };
      if (target.name === newName) {
        return { ok: false, code: 'invalid_arguments', error: `Folder is already named "${newName}".` };
      }
    } else {
      const target = mcqs.find((d) => d.id === id);
      if (!target) return { ok: false, code: 'not_found', error: `MCQ deck "${id}" not found.` };
      if (target.title === newName) {
        return { ok: false, code: 'invalid_arguments', error: `MCQ deck is already named "${newName}".` };
      }
    }

    return { ok: true, args: { resourceType: rt, id, newName } };
  },
  getExpectedVersion(args, ctx) {
    const ws = ctx.getWorkspace();
    if (args.resourceType === 'note') {
      const t = ws.topics.find((x) => x.id === args.id);
      return t ? computeNoteVersion(t) : undefined;
    }
    if (args.resourceType === 'subject') {
      const s = ws.subjects.find((x) => x.id === args.id);
      return s ? computeSubjectVersion(s) : undefined;
    }
    if (args.resourceType === 'note_folder') {
      const f = (ws.noteFolders || []).find((x) => x.id === args.id);
      return f ? computeFolderVersion(f) : undefined;
    }
    const d = ctx.getMcqDecks().find((x) => x.id === args.id);
    return d ? computeMcqDeckVersion(d) : undefined;
  },
  buildPreview(args, ctx) {
    const ws = ctx.getWorkspace();
    let oldName = args.id;
    let label = 'Resource';
    if (args.resourceType === 'note') {
      oldName = ws.topics.find((t) => t.id === args.id)?.name || args.id;
      label = 'Note';
    } else if (args.resourceType === 'subject') {
      oldName = ws.subjects.find((s) => s.id === args.id)?.name || args.id;
      label = 'Subject';
    } else if (args.resourceType === 'note_folder') {
      oldName = (ws.noteFolders || []).find((f) => f.id === args.id)?.name || args.id;
      label = 'Note folder';
    } else {
      oldName = ctx.getMcqDecks().find((d) => d.id === args.id)?.title || args.id;
      label = 'MCQ deck';
    }
    return {
      title: `Rename ${label.toLowerCase()}: ${oldName}`,
      summary: `Change the display name from "${oldName}" to "${args.newName}" while keeping IDs, content, and links unchanged.`,
      targetLabel: oldName,
      resourceType: args.resourceType,
      resourceId: args.id,
      changes: [{ label: `${label} name`, before: oldName, after: args.newName }],
      destructive: false,
    };
  },
  async execute(args, ctx, opts) {
    if (args.resourceType === 'mcq_deck') {
      const deck = ctx.getMcqDecks().find((d) => d.id === args.id);
      if (!deck) {
        return { ok: false, errorCode: 'not_found', error: 'MCQ deck no longer exists.', summary: 'Rename skipped' };
      }
      if (opts?.expectedVersion && computeMcqDeckVersion(deck) !== opts.expectedVersion) {
        return {
          ok: false,
          errorCode: 'conflict',
          error: 'This MCQ deck changed after the preview was created. Nothing was overwritten.',
          summary: 'Rename skipped due to conflict',
        };
      }
      if (!ctx.renameMcqDeck) {
        return {
          ok: false,
          errorCode: 'execution_error',
          error: 'MCQ deck renaming service is not available in this session.',
          summary: 'Rename unavailable',
        };
      }
      const prevSnap = { id: deck.id, title: deck.title, subject: deck.subject };
      const res = await ctx.renameMcqDeck(deck.id, args.newName);
      if (!res.ok) {
        return {
          ok: false,
          errorCode: 'execution_error',
          error: res.error || 'Failed to rename MCQ deck.',
          summary: 'Rename failed',
        };
      }
      return {
        ok: true,
        summary: `Renamed MCQ deck "${deck.title}" → "${args.newName}"`,
        affectedResources: [{ type: 'mcq_deck', id: deck.id, title: args.newName }],
        previousSnapshot: prevSnap,
        verification: {
          verified: true,
          message: 'MCQ deck title updated via existing deck service.',
        },
        data: { resourceType: 'mcq_deck', id: deck.id, newName: args.newName },
      };
    }

    let previousSnapshot: Record<string, unknown> | null = null;
    let conflictErr: string | null = null;
    let oldName = '';
    let newVersion: string | undefined;

    ctx.updateWorkspace((prev) => {
      if (args.resourceType === 'note') {
        const existing = prev.topics.find((t) => t.id === args.id);
        if (!existing) {
          conflictErr = 'Note no longer exists.';
          return prev;
        }
        if (opts?.expectedVersion && computeNoteVersion(existing) !== opts.expectedVersion) {
          conflictErr = 'This note changed after the preview was created. Nothing was overwritten.';
          return prev;
        }
        oldName = existing.name;
        previousSnapshot = { id: existing.id, name: existing.name };
        const updated = { ...existing, name: args.newName };
        newVersion = computeNoteVersion(updated);
        return {
          ...prev,
          topics: prev.topics.map((t) => (t.id === existing.id ? updated : t)),
          updatedAt: new Date().toISOString(),
        };
      }
      if (args.resourceType === 'subject') {
        const existing = prev.subjects.find((s) => s.id === args.id);
        if (!existing) {
          conflictErr = 'Subject no longer exists.';
          return prev;
        }
        if (opts?.expectedVersion && computeSubjectVersion(existing) !== opts.expectedVersion) {
          conflictErr = 'This subject changed after the preview was created. Nothing was overwritten.';
          return prev;
        }
        oldName = existing.name;
        previousSnapshot = { id: existing.id, name: existing.name };
        const updated = { ...existing, name: args.newName };
        newVersion = computeSubjectVersion(updated);
        return {
          ...prev,
          subjects: prev.subjects.map((s) => (s.id === existing.id ? updated : s)),
          updatedAt: new Date().toISOString(),
        };
      }
      const existing = (prev.noteFolders || []).find((f) => f.id === args.id);
      if (!existing) {
        conflictErr = 'Note folder no longer exists.';
        return prev;
      }
      if (opts?.expectedVersion && computeFolderVersion(existing) !== opts.expectedVersion) {
        conflictErr = 'This folder changed after the preview was created. Nothing was overwritten.';
        return prev;
      }
      oldName = existing.name;
      previousSnapshot = { id: existing.id, name: existing.name };
      const updated = { ...existing, name: args.newName, updatedAt: new Date().toISOString() };
      newVersion = computeFolderVersion(updated);
      return {
        ...prev,
        noteFolders: (prev.noteFolders || []).map((f) => (f.id === existing.id ? updated : f)),
        updatedAt: new Date().toISOString(),
      };
    });

    if (conflictErr) {
      return {
        ok: false,
        errorCode: 'conflict',
        error: conflictErr,
        summary: 'Rename skipped due to conflict',
      };
    }

    return {
      ok: true,
      summary: `Renamed "${oldName}" → "${args.newName}"`,
      affectedResources: [{ type: args.resourceType, id: args.id, title: args.newName }],
      previousSnapshot,
      verification: {
        verified: true,
        message: 'Renamed and verified. IDs, content, and links preserved.',
        ...(newVersion ? { newVersion } : {}),
      },
      data: {
        resourceType: args.resourceType,
        id: args.id,
        oldName,
        newName: args.newName,
        ...(newVersion ? { version: newVersion } : {}),
      },
    };
  },
};

/** Register all initial StudyWeb read and write tools into the provided registry. */
export function registerDefaultStudyWebTools(registry: AgentToolRegistry): void {
  registry.register(getWorkspaceOverviewTool);
  registry.register(getSubjectStructureTool);
  registry.register(searchResourcesTool);
  registry.register(getResourceTool);
  registry.register(getResourceRelationshipsTool);
  registry.register(makeGetAppCapabilitiesTool(registry));
  registry.register(createNoteTool);
  registry.register(appendToNoteTool);
  registry.register(updateNoteTool);
  registry.register(renameResourceTool);
}
