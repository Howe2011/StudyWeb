/**
 * Read-only StudyWeb Agent Tools (zero mutation, auto-executed).
 *
 * Includes:
 * - `get_workspace_overview`
 * - `get_subject_structure`
 * - `list_folders`
 * - `search_resources` (pre-retrieval sourceKinds filtering, shared incremental index reuse, on-demand MCQ hydration, explicit completeness)
 * - `get_resource` (on-demand MCQ hydration & full canonical versions)
 * - `get_resource_relationships`
 * - `get_app_capabilities`
 */

import {
  buildResourceHierarchy,
  formatTypeCountsSummary,
  getLibraryItemResourceKey,
  normalizeHierarchySubjectId,
} from '../../resourceHierarchy.ts';
import {
  estimateTokens,
  getOrUpdateSharedContextIndex,
  retrieveChunksFromIndex,
} from '../../studywebContextIndex.ts';
import { extractPlainTextFromNote } from '../../noteSchema.ts';
import { getFolderPath } from '../../notesExplorer.ts';
import { normalizeFolderPath } from '../../folderTreeOps.ts';
import {
  FolderStoreKind,
  listFoldersInGateway,
  resolveMcqFolderSubjectId,
} from '../applicationGateway.ts';
import { buildCapabilitiesSnapshot } from '../capabilityMap.ts';
import {
  computeFlashcardDeckVersion,
  computeFolderVersion,
  computeMcqDeckVersion,
  computeNoteVersion,
  computeSubjectVersion,
  resolveFlashcardDeckCards,
} from '../versioning.ts';
import type { AgentToolRegistry } from '../toolRegistry.ts';
import type { AgentToolDefinition, AgentWorkspaceAccess } from '../types.ts';
import type { CloudQuizDeck } from '../../liveQuizCloud.ts';
import type { QuizDeckSummary, StudyTopic, WorkspaceData } from '../../../types.ts';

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

function classifyMcqDeckCoverage(deck: QuizDeckSummary): {
  status: 'complete' | 'partial' | 'unloaded';
  loadedCardCount: number;
  expectedCardCount: number;
} {
  const expectedCardCount = Math.max(0, Number(deck.cardCount || 0));
  const rawCards = (deck as Partial<CloudQuizDeck>).cards;
  const loadedCardCount = Array.isArray(rawCards) ? rawCards.length : 0;
  if (expectedCardCount === 0 || loadedCardCount >= expectedCardCount) {
    return { status: 'complete', loadedCardCount, expectedCardCount };
  }
  if (loadedCardCount > 0) {
    return { status: 'partial', loadedCardCount, expectedCardCount };
  }
  return { status: 'unloaded', loadedCardCount: 0, expectedCardCount };
}

function findUnloadedOrPartialMcqDeckIds(decks: QuizDeckSummary[]): string[] {
  return decks
    .filter((d) => classifyMcqDeckCoverage(d).status !== 'complete')
    .map((d) => d.id);
}

export const getWorkspaceOverviewTool: AgentToolDefinition<Record<string, never>> = {
  name: 'get_workspace_overview',
  description:
    'Get a concise overview of the user’s StudyWeb workspace: subjects (with IDs, exam boards, and counts), uncategorized items, total notes, flashcard decks, MCQ decks, folders per store, and due flashcards. Call this first when exploring an unfamiliar request.',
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

export const getSubjectStructureTool: AgentToolDefinition<{ subjectId: string; maxItems?: number }> = {
  name: 'get_subject_structure',
  description:
    'Inspect the hierarchical structure of a single subject: folders (explicitly separated across note, flashcard, and mcq stores), notes (with stable topic IDs and version fingerprints), flashcard decks, and MCQ decks. Use "" (empty string) for Uncategorized.',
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
    const normSubj = normalizeHierarchySubjectId(args.subjectId);
    const node = hierarchy.subjectById.get(normSubj);
    if (!node) {
      return { ok: false, errorCode: 'not_found', error: 'Subject no longer exists.', summary: 'Subject not found' };
    }

    const topicMap = new Map(ws.topics.map((t) => [t.id, t]));
    const mcqMap = new Map(mcqs.map((d) => [d.id, d]));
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
          id: it.noteTopicId || it.mcqDeckId || getLibraryItemResourceKey(it).slice('flashcard_deck:'.length),
          title: it.title,
          itemCount: it.itemCount,
          updatedAt: it.updatedAtMs ? new Date(it.updatedAtMs).toISOString() : undefined,
        })),
        directItemsTruncated: f.directItems.length > maxItems,
      };
    };

    const allItems = node.allItems.slice(0, maxItems).map((it) => {
      const rk = getLibraryItemResourceKey(it);
      const id = it.noteTopicId || it.mcqDeckId || rk.slice('flashcard_deck:'.length);
      const topic = it.noteTopicId ? topicMap.get(it.noteTopicId) : undefined;
      const deck = it.mcqDeckId ? mcqMap.get(it.mcqDeckId) : undefined;
      return {
        resourceKey: rk,
        type: it.type,
        id,
        title: it.title,
        folderPath: it.folderPath || undefined,
        folderSource: it.folderSource || undefined,
        itemCount: it.itemCount,
        dueCount: it.dueCount,
        ...(topic
          ? { version: computeNoteVersion(topic), updatedAt: topic.notes?.updatedAt }
          : it.type === 'flashcards'
            ? { version: computeFlashcardDeckVersion(ws, id) }
            : deck
              ? { version: computeMcqDeckVersion(deck, ws) }
              : {}),
      };
    });

    const folderInventory = listFoldersInGateway(ws, mcqs, { subjectId: normSubj });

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
        foldersByStore: folderInventory,
        resources: allItems,
        totalResources: node.allItems.length,
        truncated: node.allItems.length > maxItems,
      },
    };
  },
};

export const listFoldersTool: AgentToolDefinition<{
  subjectId?: string;
  store?: FolderStoreKind;
}> = {
  name: 'list_folders',
  description:
    'List folders across StudyWeb’s three independent folder stores (`note`, `flashcard`, `mcq`), optionally filtered by subjectId and/or store. Preserves store provenance so identically named folders across notes, flashcards, and MCQs stay distinct.',
  category: 'workspace',
  permissionTier: 'read',
  parameters: {
    type: 'object',
    properties: {
      subjectId: {
        type: 'string',
        description: 'Optional subject ID or exact name (pass "" for Uncategorized).',
      },
      store: {
        type: 'string',
        description: 'Optional store filter: "note", "flashcard", or "mcq".',
        enum: ['note', 'flashcard', 'mcq'],
      },
    },
  },
  validate(rawArgs, ctx) {
    const obj = asObj(rawArgs);
    let subjectId: string | undefined;
    if (obj.subjectId !== undefined) {
      const rawSubj = typeof obj.subjectId === 'string' ? obj.subjectId.trim() : '';
      if (rawSubj === '' || rawSubj.toLowerCase() === 'uncategorized') {
        subjectId = '';
      } else {
        const matched = findSubjectByIdOrName(ctx.getWorkspace(), rawSubj);
        if (!matched) {
          return { ok: false, code: 'not_found', error: `Subject "${rawSubj}" not found.` };
        }
        subjectId = matched.id;
      }
    }

    let store: FolderStoreKind | undefined;
    if (obj.store !== undefined) {
      if (obj.store !== 'note' && obj.store !== 'flashcard' && obj.store !== 'mcq') {
        return { ok: false, code: 'invalid_arguments', error: 'Invalid folder store.' };
      }
      store = obj.store;
    }

    return { ok: true, args: { ...(subjectId !== undefined ? { subjectId } : {}), ...(store ? { store } : {}) } };
  },
  execute(args, ctx) {
    const ws = ctx.getWorkspace();
    const mcqs = ctx.getMcqDecks();
    const grouped = listFoldersInGateway(ws, mcqs, args);
    const totalCount =
      grouped.noteFolders.length + grouped.flashcardFolders.length + grouped.mcqFolders.length;
    return {
      ok: true,
      summary: `Listed ${totalCount} folder${totalCount === 1 ? '' : 's'}`,
      data: {
        noteFolders: grouped.noteFolders,
        flashcardFolders: grouped.flashcardFolders,
        mcqFolders: grouped.mcqFolders,
        totalCount,
      },
    };
  },
};

export const searchResourcesTool: AgentToolDefinition<{
  query: string;
  subjectId?: string;
  types?: Array<'note' | 'flashcard_deck' | 'mcq_deck'>;
  limit: number;
}> = {
  name: 'search_resources',
  description:
    'Search across notes, flashcard decks, and MCQ decks in StudyWeb using the shared incremental index (filtering resource types before scoring and hydrating MCQ deck questions when needed). Returns stable resource IDs, snippets, totalMatches, returnedCount, exhaustive, and truncated flags.',
  category: 'search',
  permissionTier: 'read',
  parameters: {
    type: 'object',
    properties: {
      query: {
        type: 'string',
        description: 'Keywords or topic query to search for across titles, folders, notes, flashcards, and MCQ questions.',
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
  async execute(args, ctx) {
    const includesMcq = !args.types || args.types.includes('mcq_deck');
    let mcqs = ctx.getMcqDecks();
    let hydrationNote: string | undefined;
    let mcqSummaryFetchFailed = false;

    if (includesMcq) {
      const pendingDeckIds = findUnloadedOrPartialMcqDeckIds(mcqs);
      if ((pendingDeckIds.length > 0 || mcqs.length === 0) && ctx.ensureMcqDecksHydrated) {
        const hyd = await ctx.ensureMcqDecksHydrated(pendingDeckIds.length > 0 ? pendingDeckIds : undefined);
        mcqs = ctx.getMcqDecks();
        if (hyd.note) hydrationNote = hyd.note;
        if (hyd.fetchFailed) mcqSummaryFetchFailed = true;
      }
    }

    const ws = ctx.getWorkspace();
    const hierarchy = buildResourceHierarchy(ws, mcqs);
    const cloudMcqs = asCloudQuizDecks(mcqs);
    const index = getOrUpdateSharedContextIndex(
      `agent:${ctx.uid || 'guest'}`,
      ws,
      cloudMcqs
    );

    const remainingUnloaded: string[] = [];
    const remainingPartial: string[] = [];
    if (includesMcq) {
      for (const d of mcqs) {
        const cov = classifyMcqDeckCoverage(d);
        if (cov.status === 'unloaded') remainingUnloaded.push(d.id);
        else if (cov.status === 'partial') remainingPartial.push(d.id);
      }
    }
    const mcqCardsLoaded =
      !includesMcq ||
      (!mcqSummaryFetchFailed && remainingUnloaded.length === 0 && remainingPartial.length === 0);
    const mcqCoverageStatus = !includesMcq
      ? 'not_applicable'
      : mcqSummaryFetchFailed
        ? 'unavailable'
        : remainingUnloaded.length === 0 && remainingPartial.length === 0
          ? 'complete'
          : remainingPartial.length > 0
            ? 'partial'
            : 'unloaded';

    // Push sourceKinds into retrieveChunksFromIndex BEFORE scoring & truncation
    const indexedHits = retrieveChunksFromIndex(index, args.query, {
      maxChunks: Math.max(args.limit * 3, 24),
      budgetTokens: 8_000,
      ...(args.subjectId ? { subjectIds: [args.subjectId] } : {}),
      ...(args.types ? { sourceKinds: args.types } : {}),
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
        mcqCoverageStatus?: 'complete' | 'partial' | 'unloaded';
        loadedCardCount?: number;
        expectedCardCount?: number;
      }
    >();

    const topicMap = new Map(ws.topics.map((t) => [t.id, t]));
    const mcqMap = new Map(mcqs.map((d) => [d.id, d]));
    const allowedTypes = args.types ? new Set(args.types) : null;

    for (const hit of indexedHits.results) {
      if (allowedTypes && !allowedTypes.has(hit.chunk.sourceKind)) continue;
      if (args.subjectId && hit.chunk.subjectId !== args.subjectId) continue;
      const rk = `${hit.chunk.sourceKind}:${hit.chunk.sourceId}`;
      const existing = hitByKey.get(rk);
      if (existing && existing.score >= hit.score) continue;
      const item = hierarchy.itemByResourceKey.get(rk);
      const topic = hit.chunk.sourceKind === 'note' ? topicMap.get(hit.chunk.sourceId) : undefined;
      const deck = hit.chunk.sourceKind === 'mcq_deck' ? mcqMap.get(hit.chunk.sourceId) : undefined;
      const deckCoverage = deck ? classifyMcqDeckCoverage(deck) : undefined;
      const version = topic
        ? computeNoteVersion(topic)
        : hit.chunk.sourceKind === 'flashcard_deck'
          ? computeFlashcardDeckVersion(ws, hit.chunk.sourceId)
          : deck
            ? computeMcqDeckVersion(deck, ws)
            : undefined;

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
        ...(version ? { version } : {}),
        ...(deckCoverage
          ? {
              mcqCoverageStatus: deckCoverage.status,
              loadedCardCount: deckCoverage.loadedCardCount,
              expectedCardCount: deckCoverage.expectedCardCount,
            }
          : {}),
      });
    }

    // Metadata sweep so exact title/folder matches always surface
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
      const resId = item.noteTopicId || item.mcqDeckId || rk.slice(ctxKind.length + 1);
      const topic = item.noteTopicId ? topicMap.get(item.noteTopicId) : undefined;
      const deck = item.mcqDeckId ? mcqMap.get(item.mcqDeckId) : undefined;
      const deckCoverage = deck ? classifyMcqDeckCoverage(deck) : undefined;
      const version = topic
        ? computeNoteVersion(topic)
        : ctxKind === 'flashcard_deck'
          ? computeFlashcardDeckVersion(ws, resId)
          : deck
            ? computeMcqDeckVersion(deck, ws)
            : undefined;

      hitByKey.set(rk, {
        resourceKey: rk,
        type: ctxKind,
        id: resId,
        title: item.title,
        subjectId: item.subjectId,
        subjectName: item.subjectName,
        folderPath: item.folderPath || undefined,
        score: item.title.toLowerCase().includes(qLower) ? 10 : 3,
        snippet: topic ? formatNoteAsReadablePreview(topic, 220) : undefined,
        itemCount: item.itemCount,
        ...(version ? { version } : {}),
        ...(deckCoverage
          ? {
              mcqCoverageStatus: deckCoverage.status,
              loadedCardCount: deckCoverage.loadedCardCount,
              expectedCardCount: deckCoverage.expectedCardCount,
            }
          : {}),
      });
    }

    const sorted = Array.from(hitByKey.values()).sort((a, b) => b.score - a.score);
    const totalMatches = sorted.length;
    const results = sorted.slice(0, args.limit);
    const truncated = totalMatches > results.length || indexedHits.truncated;
    const exhaustive = !truncated && mcqCardsLoaded;

    const limitationParts: string[] = [];
    if (mcqSummaryFetchFailed) {
      limitationParts.push(
        'Failed to fetch MCQ deck summaries from cloud storage; cached local state may be incomplete.'
      );
    } else if (!mcqCardsLoaded) {
      if (remainingUnloaded.length > 0) {
        limitationParts.push(
          `Question contents for ${remainingUnloaded.length} MCQ deck(s) could not be loaded (searched deck metadata only).`
        );
      }
      if (remainingPartial.length > 0) {
        limitationParts.push(
          `Only partial question contents loaded for ${remainingPartial.length} MCQ deck(s).`
        );
      }
    }
    if (hydrationNote) limitationParts.push(hydrationNote);
    if (indexedHits.truncated) {
      limitationParts.push(
        `Underlying index retrieval matched ${indexedHits.totalCandidates} chunks and was truncated to the top candidates.`
      );
    } else if (totalMatches > results.length) {
      limitationParts.push('Results are truncated by limit. Narrow by subjectId or types, or increase limit (up to 40).');
    }

    return {
      ok: true,
      summary: `Searched for "${truncateText(args.query, 40)}" (${results.length}${totalMatches > results.length ? ` of ${totalMatches}` : ''} match${totalMatches === 1 ? '' : 'es'})`,
      data: {
        query: args.query,
        totalMatches,
        returnedCount: results.length,
        exhaustive,
        truncated,
        retrievalTruncated: indexedHits.truncated,
        mcqCardsLoaded,
        mcqCoverageStatus,
        ...(remainingUnloaded.length > 0 ? { unloadedMcqDeckCount: remainingUnloaded.length } : {}),
        ...(remainingPartial.length > 0 ? { partialMcqDeckCount: remainingPartial.length } : {}),
        ...(mcqSummaryFetchFailed ? { fetchFailed: true } : {}),
        results,
        ...(limitationParts.length > 0 ? { limitation: limitationParts.join(' ') } : {}),
      },
    };
  },
};

export const getResourceTool: AgentToolDefinition<{
  resourceType:
    | 'note'
    | 'flashcard_deck'
    | 'mcq_deck'
    | 'subject'
    | 'note_folder'
    | 'flashcard_folder'
    | 'mcq_folder';
  id: string;
  maxChars: number;
}> = {
  name: 'get_resource',
  description:
    'Retrieve full details and stable version fingerprint for an individual StudyWeb resource (`note`, `flashcard_deck`, `mcq_deck`, `subject`, `note_folder`, `flashcard_folder`, or `mcq_folder`). Always call this before editing, moving, or renaming.',
  category: 'workspace',
  permissionTier: 'read',
  parameters: {
    type: 'object',
    properties: {
      resourceType: {
        type: 'string',
        description: 'Type of resource to retrieve.',
        enum: [
          'note',
          'flashcard_deck',
          'mcq_deck',
          'subject',
          'note_folder',
          'flashcard_folder',
          'mcq_folder',
        ],
      },
      id: {
        type: 'string',
        description:
          'Stable resource ID (topicId for notes, deck key for flashcard_deck, deckId for mcq_deck, subjectId for subject, or native folder ID).',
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
      rt !== 'note_folder' &&
      rt !== 'flashcard_folder' &&
      rt !== 'mcq_folder'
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
  async execute(args, ctx) {
    if (args.resourceType === 'mcq_deck') {
      let mcqs = ctx.getMcqDecks();
      let deck = mcqs.find((d) => d.id === args.id);
      if (!deck) {
        return {
          ok: false,
          errorCode: 'not_found',
          error: `MCQ deck "${args.id}" not found.`,
          summary: 'MCQ deck not found',
        };
      }
      let cards = Array.isArray((deck as Partial<CloudQuizDeck>).cards)
        ? (deck as CloudQuizDeck).cards
        : [];
      let hydrationNote: string | undefined;
      let fetchFailed = false;
      const initialCoverage = classifyMcqDeckCoverage(deck);
      if (initialCoverage.status !== 'complete' && ctx.ensureMcqDecksHydrated) {
        const hyd = await ctx.ensureMcqDecksHydrated([deck.id]);
        if (hyd.note) hydrationNote = hyd.note;
        if (hyd.fetchFailed) fetchFailed = true;
        mcqs = ctx.getMcqDecks();
        deck = mcqs.find((d) => d.id === args.id) || deck;
        cards = Array.isArray((deck as Partial<CloudQuizDeck>).cards)
          ? (deck as CloudQuizDeck).cards
          : [];
      }

      const ws = ctx.getWorkspace();
      const postCoverage = classifyMcqDeckCoverage(deck);
      const coverageStatus = postCoverage.status;
      const cardsContentLoaded = cards.length > 0;
      const sample = cards.slice(0, 30).map((c) => {
        const extra = c as typeof c & { explanation?: string };
        return {
          id: c.id,
          question: c.question,
          options: c.options,
          correctIndex: c.correctIndex,
          answer: c.answer,
          ...(typeof extra.explanation === 'string' && extra.explanation
            ? { explanation: extra.explanation }
            : {}),
          section: c.section,
        };
      });
      const containingFolders = (ws.mcqFolders || [])
        .filter((f) => (f.deckIds || []).includes(deck.id))
        .map((f) => ({ id: f.id, name: normalizeFolderPath(f.name) }));

      const limitation =
        coverageStatus === 'partial'
          ? `Only ${postCoverage.loadedCardCount} of ${postCoverage.expectedCardCount} MCQ questions are loaded in this session.${hydrationNote ? ` (${hydrationNote})` : ''}`
          : coverageStatus !== 'complete'
            ? fetchFailed
              ? `Could not load MCQ question contents from cloud storage.${hydrationNote ? ` (${hydrationNote})` : ''}`
              : hydrationNote ||
                'MCQ question contents are not loaded in this session; only deck summary metadata is available.'
            : undefined;

      return {
        ok: true,
        summary: `Read MCQ deck "${deck.title}"`,
        data: {
          resourceType: 'mcq_deck',
          id: deck.id,
          title: deck.title,
          subject: deck.subject || 'Uncategorized',
          cardCount: deck.cardCount,
          loadedCardCount: postCoverage.loadedCardCount,
          expectedCardCount: postCoverage.expectedCardCount,
          coverageStatus,
          ...(fetchFailed ? { fetchFailed: true } : {}),
          sections: deck.sections,
          mcqFolders: containingFolders,
          version: computeMcqDeckVersion(deck, ws),
          cardsContentLoaded,
          returnedQuestions: sample.length,
          sampleQuestions: sample,
          truncated: cards.length > sample.length || coverageStatus !== 'complete',
          ...(limitation ? { limitation } : {}),
        },
      };
    }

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
        summary: `Read note folder "${folder.name}"`,
        data: {
          resourceType: 'note_folder',
          store: 'note',
          id: folder.id,
          name: folder.name,
          subjectId: folder.subjectId,
          parentFolderId: folder.parentFolderId || null,
          path,
          version: computeFolderVersion(folder, 'note'),
          updatedAt: folder.updatedAt,
        },
      };
    }

    if (args.resourceType === 'flashcard_folder') {
      const group = (ws.deckGroups || []).find((g) => g.id === args.id);
      if (!group) {
        return {
          ok: false,
          errorCode: 'not_found',
          error: `Flashcard folder "${args.id}" not found.`,
          summary: 'Flashcard folder not found',
        };
      }
      return {
        ok: true,
        summary: `Read flashcard folder "${group.name}"`,
        data: {
          resourceType: 'flashcard_folder',
          store: 'flashcard',
          id: group.id,
          name: group.name,
          subjectId: group.subjectId,
          sectionNames: group.sectionNames || [],
          version: computeFolderVersion(group, 'flashcard'),
        },
      };
    }

    if (args.resourceType === 'mcq_folder') {
      const folder = (ws.mcqFolders || []).find((f) => f.id === args.id);
      if (!folder) {
        return {
          ok: false,
          errorCode: 'not_found',
          error: `MCQ folder "${args.id}" not found.`,
          summary: 'MCQ folder not found',
        };
      }
      return {
        ok: true,
        summary: `Read MCQ folder "${folder.name}"`,
        data: {
          resourceType: 'mcq_folder',
          store: 'mcq',
          id: folder.id,
          name: normalizeFolderPath(folder.name),
          subject: folder.subject || 'Uncategorized',
          subjectId: resolveMcqFolderSubjectId(ws, folder.subject),
          deckIds: folder.deckIds || [],
          version: computeFolderVersion(folder, 'mcq'),
        },
      };
    }

    // flashcard_deck — accept either canonical key (`<sid>::mcq:<id>` / `<sid>::<sec>`) or full resourceKey
    const resolved = resolveFlashcardDeckCards(ws, args.id);
    const hierarchy = buildResourceHierarchy(ws, mcqs);
    const cleanKey = args.id.startsWith('flashcard_deck:')
      ? args.id.slice('flashcard_deck:'.length)
      : args.id;
    const item = hierarchy.itemByResourceKey.get(`flashcard_deck:${cleanKey}`);
    if (!item || !resolved) {
      return { ok: false, errorCode: 'not_found', error: `Flashcard deck "${args.id}" not found.`, summary: 'Flashcard deck not found' };
    }
    const sample = resolved.cards.slice(0, 30).map((c) => ({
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
        folderPath: item.folderPath || null,
        totalCards: resolved.cards.length,
        dueCount: item.dueCount,
        version: computeFlashcardDeckVersion(ws, cleanKey),
        cards: sample,
        truncated: resolved.cards.length > sample.length,
      },
    };
  },
};

export const getResourceRelationshipsTool: AgentToolDefinition<{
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

export function makeGetAppCapabilitiesTool(
  registry: AgentToolRegistry
): AgentToolDefinition<Record<string, never>> {
  return {
    name: 'get_app_capabilities',
    description:
      'Discover StudyWeb’s application domains, active agent tools, planned capability contracts, permission tiers, and intentional security boundaries.',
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
      const snapshot = buildCapabilitiesSnapshot(registry);
      return {
        ok: true,
        summary: `Checked capabilities (${snapshot.registeredTools.length} agent tools registered)`,
        data: snapshot as unknown as Record<string, unknown>,
      };
    },
  };
}

export function registerReadTools(registry: AgentToolRegistry): void {
  registry.register(getWorkspaceOverviewTool);
  registry.register(getSubjectStructureTool);
  registry.register(listFoldersTool);
  registry.register(searchResourcesTool);
  registry.register(getResourceTool);
  registry.register(getResourceRelationshipsTool);
  registry.register(makeGetAppCapabilitiesTool(registry));
}
