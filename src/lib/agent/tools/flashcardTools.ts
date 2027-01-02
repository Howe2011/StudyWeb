/**
 * Flashcard Management Agent Tools for StudyWeb.
 *
 * Read tools:
 * - `list_flashcards`
 * - `analyze_flashcards`
 *
 * Write tools (approval-gated with optimistic concurrency):
 * - `create_flashcards` (`ordinary_write`)
 * - `update_flashcard` (`ordinary_write`) — preserves SRS & sets `userEdited: true` on Q/A edits for MCQ-linked cards
 * - `move_flashcards` (`ordinary_write`) — preserves SRS & MCQ lineage
 * - `merge_duplicate_flashcards` (`high_impact`) — keeps highest-mastery SRS copy & preserves lineage
 * - `delete_flashcards` (`high_impact`, allowlisted) — exact IDs only, explicit confirmation count
 *
 * Strict invariants:
 * - NEVER resets `box`, `dueAt`, `ease`, `intervalDays`, `reps`, `lapses`, `lastReviewedAt`, `flagged`, `createdAt`.
 * - NEVER drops `learningItemId`, `sourceMcqDeckId`, `sourceMcqCardId`, snapshots, or `userEdited`.
 */

import { dedupeExactFlashcards } from '../../practiceSync.ts';
import { makeId } from '../../workspaceStore.ts';
import { computeFlashcardVersion } from '../versioning.ts';
import { computeCanonicalArgsHash } from '../permissions.ts';
import type { AgentToolRegistry } from '../toolRegistry.ts';
import type { AgentToolDefinition } from '../types.ts';
import type { StudyFlashcard, StudySubject, WorkspaceData } from '../../../types.ts';

function asObj(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
}

function asTrimmed(value: unknown, maxLen = 500): string {
  return typeof value === 'string' ? value.trim().slice(0, maxLen) : '';
}

function findSubject(ws: WorkspaceData, idOrName: string): StudySubject | undefined {
  const q = idOrName.trim();
  if (!q) return undefined;
  const byId = (ws.subjects || []).find((s) => s.id === q);
  if (byId) return byId;
  const lower = q.toLowerCase();
  return (ws.subjects || []).find((s) => s.name.trim().toLowerCase() === lower);
}

function serializeCard(c: StudyFlashcard, nowTs: number) {
  return {
    id: c.id,
    subjectId: c.subjectId,
    sectionName: c.sectionName,
    topicId: c.topicId || undefined,
    q: c.q,
    a: c.a,
    box: c.box,
    due: c.dueAt <= nowTs,
    dueAt: new Date(c.dueAt).toISOString(),
    flagged: Boolean(c.flagged),
    lapses: c.lapses ?? 0,
    reps: c.reps ?? 0,
    ...(c.ease !== undefined ? { ease: Number(c.ease.toFixed(2)) } : {}),
    ...(c.intervalDays !== undefined ? { intervalDays: c.intervalDays } : {}),
    ...(c.sourceMcqDeckId ? { sourceMcqDeckId: c.sourceMcqDeckId } : {}),
    ...(c.learningItemId ? { learningItemId: c.learningItemId } : {}),
    ...(c.userEdited ? { userEdited: true } : {}),
    ...(c.sourceSyncConflict ? { sourceSyncConflict: true } : {}),
    version: computeFlashcardVersion(c),
  };
}

function computeCardsSetVersion(cards: StudyFlashcard[]): string {
  return computeCanonicalArgsHash(
    'flashcards_set_v1',
    {
      cards: [...cards]
        .sort((a, b) => a.id.localeCompare(b.id))
        .map((c) => computeFlashcardVersion(c)),
    }
  );
}

export const listFlashcardsTool: AgentToolDefinition<{
  subjectId?: string;
  sectionName?: string;
  topicId?: string;
  dueOnly?: boolean;
  limit: number;
}> = {
  name: 'list_flashcards',
  description:
    'List individual flashcards with stable IDs, Q/A text, Leitner box, due status, lapses, linked note/MCQ lineage, and version fingerprints.',
  category: 'flashcards',
  permissionTier: 'read',
  parameters: {
    type: 'object',
    properties: {
      subjectId: { type: 'string', description: 'Optional subject ID or exact name.' },
      sectionName: { type: 'string', description: 'Optional deck/section name filter.' },
      topicId: { type: 'string', description: 'Optional linked topic/note ID.' },
      dueOnly: { type: 'boolean', description: 'Return only cards currently due for review.' },
      limit: { type: 'integer', description: 'Max cards returned (default 40, max 100).' },
    },
  },
  validate(rawArgs, ctx) {
    const obj = asObj(rawArgs);
    let subjectId: string | undefined;
    if (typeof obj.subjectId === 'string' && obj.subjectId.trim()) {
      const s = findSubject(ctx.getWorkspace(), obj.subjectId);
      if (!s) return { ok: false, code: 'not_found', error: `Subject "${obj.subjectId}" not found.` };
      subjectId = s.id;
    }
    const sectionName = asTrimmed(obj.sectionName, 140) || undefined;
    const topicId = asTrimmed(obj.topicId, 160) || undefined;
    const rawLimit = typeof obj.limit === 'number' ? Math.floor(obj.limit) : 40;
    const limit = Math.max(1, Math.min(100, Number.isFinite(rawLimit) ? rawLimit : 40));
    return {
      ok: true,
      args: {
        ...(subjectId ? { subjectId } : {}),
        ...(sectionName ? { sectionName } : {}),
        ...(topicId ? { topicId } : {}),
        dueOnly: Boolean(obj.dueOnly),
        limit,
      },
    };
  },
  execute(args, ctx) {
    const ws = ctx.getWorkspace();
    const nowTs = Date.now();
    const secLower = args.sectionName?.toLowerCase();
    const matched = (ws.flashcards || []).filter((c) => {
      if (args.subjectId && c.subjectId !== args.subjectId) return false;
      if (secLower && (c.sectionName || 'General').trim().toLowerCase() !== secLower) return false;
      if (args.topicId && c.topicId !== args.topicId) return false;
      if (args.dueOnly && c.dueAt > nowTs) return false;
      return true;
    });
    const cards = matched.slice(0, args.limit).map((c) => serializeCard(c, nowTs));
    return {
      ok: true,
      summary: `Listed ${cards.length}${matched.length > cards.length ? ` of ${matched.length}` : ''} flashcard${matched.length === 1 ? '' : 's'}`,
      data: {
        totalMatches: matched.length,
        returnedCount: cards.length,
        truncated: matched.length > cards.length,
        cards,
      },
    };
  },
};

export const analyzeFlashcardsTool: AgentToolDefinition<{ subjectId?: string }> = {
  name: 'analyze_flashcards',
  description:
    'Analyze flashcard SRS mastery distribution (Boxes 1–5), due cards, struggling cards (high lapses), MCQ-linked cards, sync conflicts, and exact duplicate groups.',
  category: 'flashcards',
  permissionTier: 'read',
  parameters: {
    type: 'object',
    properties: {
      subjectId: { type: 'string', description: 'Optional subject ID or exact name.' },
    },
  },
  validate(rawArgs, ctx) {
    const obj = asObj(rawArgs);
    let subjectId: string | undefined;
    if (typeof obj.subjectId === 'string' && obj.subjectId.trim()) {
      const s = findSubject(ctx.getWorkspace(), obj.subjectId);
      if (!s) return { ok: false, code: 'not_found', error: `Subject "${obj.subjectId}" not found.` };
      subjectId = s.id;
    }
    return { ok: true, args: { ...(subjectId ? { subjectId } : {}) } };
  },
  execute(args, ctx) {
    const ws = ctx.getWorkspace();
    const nowTs = Date.now();
    const cards = (ws.flashcards || []).filter(
      (c) => !args.subjectId || c.subjectId === args.subjectId
    );
    const boxCounts = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    let dueCount = 0;
    let flaggedCount = 0;
    let mcqLinkedCount = 0;
    let syncConflictCount = 0;
    const struggling: Array<{ id: string; q: string; box: number; lapses: number; sectionName: string }> = [];

    // Group exact duplicates inside same subject + section
    const dupMap = new Map<string, StudyFlashcard[]>();
    for (const c of cards) {
      boxCounts[c.box] = (boxCounts[c.box] || 0) + 1;
      if (c.dueAt <= nowTs) dueCount += 1;
      if (c.flagged) flaggedCount += 1;
      if (c.sourceMcqDeckId) mcqLinkedCount += 1;
      if (c.sourceSyncConflict) syncConflictCount += 1;
      if ((c.lapses ?? 0) >= 2 || (c.box === 1 && (c.reps ?? 0) >= 2)) {
        struggling.push({
          id: c.id,
          q: c.q.slice(0, 120),
          box: c.box,
          lapses: c.lapses ?? 0,
          sectionName: c.sectionName,
        });
      }
      const key = `${c.subjectId}::${(c.sectionName || 'General').trim().toLowerCase()}::${c.q.trim().toLowerCase()}::${c.a.trim().toLowerCase()}`;
      const list = dupMap.get(key) || [];
      list.push(c);
      dupMap.set(key, list);
    }

    const duplicateGroups = Array.from(dupMap.values())
      .filter((g) => g.length > 1)
      .slice(0, 25)
      .map((g) => ({
        subjectId: g[0].subjectId,
        sectionName: g[0].sectionName,
        q: g[0].q.slice(0, 120),
        count: g.length,
        cardIds: g.map((c) => c.id),
      }));

    return {
      ok: true,
      summary: `Analyzed ${cards.length} flashcard${cards.length === 1 ? '' : 's'} (${dueCount} due, ${duplicateGroups.length} duplicate group${duplicateGroups.length === 1 ? '' : 's'})`,
      data: {
        totalCards: cards.length,
        dueCount,
        flaggedCount,
        mcqLinkedCount,
        syncConflictCount,
        boxDistribution: boxCounts,
        strugglingCount: struggling.length,
        strugglingCards: struggling.slice(0, 20),
        duplicateGroupCount: duplicateGroups.length,
        duplicateGroups,
      },
    };
  },
};

export const createFlashcardsTool: AgentToolDefinition<{
  subjectId: string;
  sectionName: string;
  topicId?: string;
  cards: Array<{ q: string; a: string }>;
}> = {
  name: 'create_flashcards',
  description:
    'Create one or more new flashcards inside a subject and deck/section (max 25 per proposal). Optionally link them to a topicId/note.',
  category: 'flashcards',
  permissionTier: 'ordinary_write',
  parameters: {
    type: 'object',
    properties: {
      subjectId: { type: 'string', description: 'Target subject ID or exact subject name.' },
      sectionName: { type: 'string', description: 'Deck/section name (e.g. "Cell Structure").' },
      topicId: { type: 'string', description: 'Optional linked note/topic ID in the same subject.' },
      cards: {
        type: 'array',
        description: 'Array of { q, a } flashcards to create (1 to 25).',
        items: {
          type: 'object',
          properties: {
            q: { type: 'string', description: 'Question / front of flashcard.' },
            a: { type: 'string', description: 'Answer / back of flashcard.' },
          },
          required: ['q', 'a'],
        },
      },
    },
    required: ['subjectId', 'sectionName', 'cards'],
  },
  validate(rawArgs, ctx) {
    const obj = asObj(rawArgs);
    const subjRef = asTrimmed(obj.subjectId, 160);
    const sectionName = asTrimmed(obj.sectionName, 140);
    if (!subjRef) return { ok: false, code: 'invalid_arguments', error: 'subjectId is required.' };
    if (!sectionName) return { ok: false, code: 'invalid_arguments', error: 'sectionName is required.' };

    const ws = ctx.getWorkspace();
    const subject = findSubject(ws, subjRef);
    if (!subject) return { ok: false, code: 'not_found', error: `Subject "${subjRef}" not found.` };

    const topicId = asTrimmed(obj.topicId, 160) || undefined;
    if (topicId) {
      const topic = ws.topics.find((t) => t.id === topicId && t.subjectId === subject.id);
      if (!topic) {
        return {
          ok: false,
          code: 'not_found',
          error: `Topic "${topicId}" was not found in ${subject.name}.`,
        };
      }
    }

    if (!Array.isArray(obj.cards) || obj.cards.length === 0) {
      return { ok: false, code: 'invalid_arguments', error: 'Provide at least 1 flashcard.' };
    }
    if (obj.cards.length > 25) {
      return { ok: false, code: 'invalid_arguments', error: 'Maximum 25 flashcards per proposal.' };
    }

    const cleanCards: Array<{ q: string; a: string }> = [];
    for (let i = 0; i < obj.cards.length; i += 1) {
      const c = asObj(obj.cards[i]);
      const q = asTrimmed(c.q, 1200);
      const a = asTrimmed(c.a, 2400);
      if (!q || !a) {
        return {
          ok: false,
          code: 'invalid_arguments',
          error: `Flashcard ${i + 1} needs both a non-empty question (q) and answer (a).`,
        };
      }
      cleanCards.push({ q, a });
    }

    return {
      ok: true,
      args: {
        subjectId: subject.id,
        sectionName,
        ...(topicId ? { topicId } : {}),
        cards: cleanCards,
      },
    };
  },
  buildPreview(args, ctx) {
    const ws = ctx.getWorkspace();
    const subject = ws.subjects.find((s) => s.id === args.subjectId);
    const sample = args.cards
      .slice(0, 5)
      .map((c, idx) => `${idx + 1}. Q: ${c.q}\n   A: ${c.a}`)
      .join('\n\n');
    return {
      title: `Create ${args.cards.length} flashcard${args.cards.length === 1 ? '' : 's'}`,
      summary: `Add ${args.cards.length} new card${args.cards.length === 1 ? '' : 's'} to "${args.sectionName}" in ${subject?.name || 'subject'}.`,
      targetLabel: `${subject?.name || args.subjectId} · ${args.sectionName}`,
      resourceType: 'flashcard_deck',
      changes: [
        {
          label: args.cards.length > 5 ? `Preview (first 5 of ${args.cards.length})` : 'New flashcards',
          after: sample,
        },
      ],
    };
  },
  execute(args, ctx) {
    const nowIso = new Date().toISOString();
    const nowTs = Date.now();
    const created: StudyFlashcard[] = args.cards.map((c) => ({
      id: makeId('fc'),
      subjectId: args.subjectId,
      sectionName: args.sectionName,
      ...(args.topicId ? { topicId: args.topicId } : {}),
      q: c.q,
      a: c.a,
      box: 1,
      dueAt: nowTs,
      flagged: false,
      createdAt: nowIso,
    }));

    ctx.updateWorkspace((prev) => ({
      ...prev,
      flashcards: [...created, ...prev.flashcards],
      updatedAt: nowIso,
    }));

    const wsAfter = ctx.getWorkspace();
    const idSet = new Set(created.map((c) => c.id));
    const verifiedCount = wsAfter.flashcards.filter((c) => idSet.has(c.id)).length;
    const verified = verifiedCount === created.length;

    return {
      ok: verified,
      summary: `Created ${verifiedCount} flashcard${verifiedCount === 1 ? '' : 's'} in "${args.sectionName}"`,
      affectedResources: created.map((c) => ({ type: 'flashcard', id: c.id, title: c.q.slice(0, 60) })),
      verification: {
        verified,
        message: verified
          ? `Verified ${verifiedCount} new flashcard${verifiedCount === 1 ? '' : 's'} saved.`
          : `Expected ${created.length} cards, verified ${verifiedCount}.`,
      },
      data: { createdIds: created.map((c) => c.id), count: verifiedCount, sectionName: args.sectionName },
    };
  },
};

export const updateFlashcardTool: AgentToolDefinition<{
  cardId: string;
  q?: string;
  a?: string;
  sectionName?: string;
  flagged?: boolean;
  topicId?: string | null;
}> = {
  name: 'update_flashcard',
  description:
    'Edit an existing flashcard by exact ID. Preserves all SRS history (box, dueAt, ease, intervalDays, reps, lapses) and MCQ lineage. Editing Q/A on an MCQ-linked flashcard marks `userEdited: true` so future MCQ syncs will not silently overwrite your edit.',
  category: 'flashcards',
  permissionTier: 'ordinary_write',
  parameters: {
    type: 'object',
    properties: {
      cardId: { type: 'string', description: 'Exact StudyFlashcard ID.' },
      q: { type: 'string', description: 'Optional updated question.' },
      a: { type: 'string', description: 'Optional updated answer.' },
      sectionName: { type: 'string', description: 'Optional updated deck/section name.' },
      flagged: { type: 'boolean', description: 'Optional flagged state.' },
      topicId: { type: 'string', description: 'Optional linked topic/note ID, or "" to unlink.' },
    },
    required: ['cardId'],
  },
  validate(rawArgs, ctx) {
    const obj = asObj(rawArgs);
    const cardId = asTrimmed(obj.cardId, 160);
    if (!cardId) return { ok: false, code: 'invalid_arguments', error: 'cardId is required.' };
    const ws = ctx.getWorkspace();
    const card = ws.flashcards.find((c) => c.id === cardId);
    if (!card) return { ok: false, code: 'not_found', error: `Flashcard "${cardId}" not found.` };

    const q = typeof obj.q === 'string' ? asTrimmed(obj.q, 1200) : undefined;
    const a = typeof obj.a === 'string' ? asTrimmed(obj.a, 2400) : undefined;
    const sectionName = typeof obj.sectionName === 'string' ? asTrimmed(obj.sectionName, 140) : undefined;
    const flagged = typeof obj.flagged === 'boolean' ? obj.flagged : undefined;
    let topicId: string | null | undefined;
    if (obj.topicId !== undefined) {
      const tid = asTrimmed(obj.topicId, 160);
      if (tid === '') topicId = null;
      else {
        const topic = ws.topics.find((t) => t.id === tid);
        if (!topic) return { ok: false, code: 'not_found', error: `Topic "${tid}" not found.` };
        topicId = tid;
      }
    }

    if (q !== undefined && !q) return { ok: false, code: 'invalid_arguments', error: 'Question cannot be empty.' };
    if (a !== undefined && !a) return { ok: false, code: 'invalid_arguments', error: 'Answer cannot be empty.' };
    if (sectionName !== undefined && !sectionName) {
      return { ok: false, code: 'invalid_arguments', error: 'sectionName cannot be empty.' };
    }
    if (
      q === undefined &&
      a === undefined &&
      sectionName === undefined &&
      flagged === undefined &&
      topicId === undefined
    ) {
      return { ok: false, code: 'invalid_arguments', error: 'Specify at least one field to update.' };
    }

    return {
      ok: true,
      args: {
        cardId,
        ...(q !== undefined ? { q } : {}),
        ...(a !== undefined ? { a } : {}),
        ...(sectionName !== undefined ? { sectionName } : {}),
        ...(flagged !== undefined ? { flagged } : {}),
        ...(topicId !== undefined ? { topicId } : {}),
      },
    };
  },
  getExpectedVersion(args, ctx) {
    const card = ctx.getWorkspace().flashcards.find((c) => c.id === args.cardId);
    return card ? computeFlashcardVersion(card) : undefined;
  },
  buildPreview(args, ctx) {
    const card = ctx.getWorkspace().flashcards.find((c) => c.id === args.cardId);
    const changes: Array<{ label: string; before?: string; after: string }> = [];
    if (args.q !== undefined) changes.push({ label: 'Question', before: card?.q, after: args.q });
    if (args.a !== undefined) changes.push({ label: 'Answer', before: card?.a, after: args.a });
    if (args.sectionName !== undefined) {
      changes.push({ label: 'Deck / Section', before: card?.sectionName, after: args.sectionName });
    }
    if (args.flagged !== undefined) {
      changes.push({ label: 'Flagged', before: card?.flagged ? 'Yes' : 'No', after: args.flagged ? 'Yes' : 'No' });
    }
    const warnings: string[] = [];
    if ((args.q !== undefined || args.a !== undefined) && card?.sourceMcqDeckId) {
      warnings.push(
        'This card is linked to an MCQ deck. Editing it marks it as manually edited so future MCQ syncs will not silently overwrite your changes.'
      );
    }
    return {
      title: 'Edit flashcard',
      summary: 'Update flashcard while preserving SRS review history and learning links.',
      targetLabel: card?.sectionName || args.cardId,
      resourceType: 'flashcard',
      resourceId: args.cardId,
      changes,
      ...(warnings.length > 0 ? { warnings } : {}),
    };
  },
  execute(args, ctx, opts) {
    const ws = ctx.getWorkspace();
    const card = ws.flashcards.find((c) => c.id === args.cardId);
    if (!card) {
      return { ok: false, errorCode: 'not_found', error: 'Flashcard no longer exists.', summary: 'Flashcard not found' };
    }
    if (opts?.expectedVersion && computeFlashcardVersion(card) !== opts.expectedVersion) {
      return {
        ok: false,
        errorCode: 'conflict',
        error: 'This flashcard changed since preview generation. Nothing was overwritten.',
        summary: 'Skipped due to conflict',
      };
    }

    const qaChanged =
      (args.q !== undefined && args.q !== card.q) || (args.a !== undefined && args.a !== card.a);
    const isMcqLinked = Boolean(card.sourceMcqDeckId || card.learningItemId);
    const previousSnapshot = { ...card };
    const nowIso = new Date().toISOString();

    ctx.updateWorkspace((prev) => ({
      ...prev,
      flashcards: prev.flashcards.map((c) => {
        if (c.id !== args.cardId) return c;
        const next: StudyFlashcard = {
          ...c,
          ...(args.q !== undefined ? { q: args.q } : {}),
          ...(args.a !== undefined ? { a: args.a } : {}),
          ...(args.sectionName !== undefined ? { sectionName: args.sectionName } : {}),
          ...(args.flagged !== undefined ? { flagged: args.flagged } : {}),
          ...(qaChanged && isMcqLinked ? { userEdited: true } : {}),
        };
        if (args.topicId === null) delete next.topicId;
        else if (args.topicId !== undefined) next.topicId = args.topicId;
        return next;
      }),
      updatedAt: nowIso,
    }));

    const after = ctx.getWorkspace().flashcards.find((c) => c.id === args.cardId);
    const verified = Boolean(
      after &&
        after.box === card.box &&
        after.dueAt === card.dueAt &&
        (args.q === undefined || after.q === args.q) &&
        (args.a === undefined || after.a === args.a)
    );
    return {
      ok: verified,
      summary: 'Updated flashcard (SRS history preserved)',
      affectedResources: [{ type: 'flashcard', id: card.id, title: (after?.q || card.q).slice(0, 60) }],
      previousSnapshot,
      verification: {
        verified,
        message: verified
          ? 'Saved and verified with SRS history preserved.'
          : 'Update could not be verified.',
        ...(after ? { newVersion: computeFlashcardVersion(after) } : {}),
      },
      data: {
        cardId: card.id,
        userEdited: Boolean(after?.userEdited),
      },
    };
  },
};

export const moveFlashcardsTool: AgentToolDefinition<{
  cardIds: string[];
  targetSubjectId?: string;
  targetSectionName?: string;
}> = {
  name: 'move_flashcards',
  description:
    'Move specific flashcards (by exact IDs, max 25) to another subject and/or deck section while strictly preserving SRS review history and MCQ lineage.',
  category: 'flashcards',
  permissionTier: 'ordinary_write',
  parameters: {
    type: 'object',
    properties: {
      cardIds: {
        type: 'array',
        description: 'Exact flashcard IDs to move (1 to 25).',
        items: { type: 'string' },
      },
      targetSubjectId: {
        type: 'string',
        description: 'Optional destination subject ID or exact name.',
      },
      targetSectionName: {
        type: 'string',
        description: 'Optional destination deck/section name.',
      },
    },
    required: ['cardIds'],
  },
  validate(rawArgs, ctx) {
    const obj = asObj(rawArgs);
    if (!Array.isArray(obj.cardIds) || obj.cardIds.length === 0) {
      return { ok: false, code: 'invalid_arguments', error: 'Provide at least one cardId.' };
    }
    const uniqueIds = Array.from(
      new Set(obj.cardIds.map((x) => asTrimmed(x, 160)).filter(Boolean))
    );
    if (uniqueIds.length === 0 || uniqueIds.length > 25) {
      return { ok: false, code: 'invalid_arguments', error: 'Provide between 1 and 25 valid cardIds.' };
    }
    const ws = ctx.getWorkspace();
    const missing = uniqueIds.filter((id) => !ws.flashcards.some((c) => c.id === id));
    if (missing.length > 0) {
      return { ok: false, code: 'not_found', error: `Flashcard(s) not found: ${missing.slice(0, 5).join(', ')}` };
    }

    let targetSubjectId: string | undefined;
    if (typeof obj.targetSubjectId === 'string' && obj.targetSubjectId.trim()) {
      const s = findSubject(ws, obj.targetSubjectId);
      if (!s) return { ok: false, code: 'not_found', error: `Target subject "${obj.targetSubjectId}" not found.` };
      targetSubjectId = s.id;
    }
    const targetSectionName = asTrimmed(obj.targetSectionName, 140) || undefined;
    if (!targetSubjectId && !targetSectionName) {
      return { ok: false, code: 'invalid_arguments', error: 'Specify targetSubjectId and/or targetSectionName.' };
    }

    return {
      ok: true,
      args: {
        cardIds: uniqueIds,
        ...(targetSubjectId ? { targetSubjectId } : {}),
        ...(targetSectionName ? { targetSectionName } : {}),
      },
    };
  },
  getExpectedVersion(args, ctx) {
    const idSet = new Set(args.cardIds);
    return computeCardsSetVersion(ctx.getWorkspace().flashcards.filter((c) => idSet.has(c.id)));
  },
  buildPreview(args, ctx) {
    const ws = ctx.getWorkspace();
    const idSet = new Set(args.cardIds);
    const cards = ws.flashcards.filter((c) => idSet.has(c.id));
    const targetSubj = args.targetSubjectId
      ? ws.subjects.find((s) => s.id === args.targetSubjectId)?.name || args.targetSubjectId
      : 'Keep current subject';
    const hasLinkedMcq = cards.some((c) => Boolean(c.sourceMcqDeckId));
    return {
      title: `Move ${args.cardIds.length} flashcard${args.cardIds.length === 1 ? '' : 's'}`,
      summary: `Relocate ${args.cardIds.length} card${args.cardIds.length === 1 ? '' : 's'} while preserving all SRS review history.`,
      targetLabel: args.targetSectionName ? `${targetSubj} · ${args.targetSectionName}` : targetSubj,
      resourceType: 'flashcard',
      changes: [
        { label: 'Destination subject', after: targetSubj },
        ...(args.targetSectionName ? [{ label: 'Destination deck', after: args.targetSectionName }] : []),
        {
          label: 'Cards affected',
          after: cards
            .slice(0, 5)
            .map((c) => `• ${c.q.slice(0, 70)}`)
            .join('\n'),
        },
      ],
      ...(hasLinkedMcq
        ? { warnings: ['Some selected cards are linked to an MCQ deck; their links and SRS history will stay intact.'] }
        : {}),
    };
  },
  execute(args, ctx, opts) {
    const ws = ctx.getWorkspace();
    const idSet = new Set(args.cardIds);
    const matched = ws.flashcards.filter((c) => idSet.has(c.id));
    if (matched.length !== args.cardIds.length) {
      return { ok: false, errorCode: 'not_found', error: 'One or more flashcards no longer exist.', summary: 'Flashcards not found' };
    }
    if (opts?.expectedVersion && computeCardsSetVersion(matched) !== opts.expectedVersion) {
      return {
        ok: false,
        errorCode: 'conflict',
        error: 'One or more flashcards changed since preview generation. Nothing was moved.',
        summary: 'Skipped due to conflict',
      };
    }

    const previousSnapshot = { cards: matched.map((c) => ({ id: c.id, subjectId: c.subjectId, sectionName: c.sectionName })) };
    const nowIso = new Date().toISOString();

    ctx.updateWorkspace((prev) => ({
      ...prev,
      flashcards: prev.flashcards.map((c) => {
        if (!idSet.has(c.id)) return c;
        return {
          ...c,
          ...(args.targetSubjectId ? { subjectId: args.targetSubjectId } : {}),
          ...(args.targetSectionName ? { sectionName: args.targetSectionName } : {}),
        };
      }),
      updatedAt: nowIso,
    }));

    const after = ctx.getWorkspace().flashcards.filter((c) => idSet.has(c.id));
    const verified = after.every(
      (c) =>
        (!args.targetSubjectId || c.subjectId === args.targetSubjectId) &&
        (!args.targetSectionName || c.sectionName === args.targetSectionName)
    );
    return {
      ok: verified,
      summary: `Moved ${after.length} flashcard${after.length === 1 ? '' : 's'}`,
      affectedResources: after.map((c) => ({ type: 'flashcard', id: c.id, title: c.q.slice(0, 60) })),
      previousSnapshot,
      verification: {
        verified,
        message: verified ? 'Move saved and verified with SRS history preserved.' : 'Move verification failed.',
      },
      data: { movedCount: after.length, cardIds: args.cardIds },
    };
  },
};

export const mergeDuplicateFlashcardsTool: AgentToolDefinition<{
  subjectId: string;
  sectionName: string;
}> = {
  name: 'merge_duplicate_flashcards',
  description:
    'High-impact deduplication: remove exact Q+A duplicate flashcards within a single subject and deck section, keeping the copy with the highest Leitner box mastery.',
  category: 'flashcards',
  permissionTier: 'high_impact',
  parameters: {
    type: 'object',
    properties: {
      subjectId: { type: 'string', description: 'Subject ID or exact name.' },
      sectionName: { type: 'string', description: 'Exact deck/section name to deduplicate.' },
    },
    required: ['subjectId', 'sectionName'],
  },
  validate(rawArgs, ctx) {
    const obj = asObj(rawArgs);
    const subjRef = asTrimmed(obj.subjectId, 160);
    const sectionName = asTrimmed(obj.sectionName, 140);
    if (!subjRef || !sectionName) {
      return { ok: false, code: 'invalid_arguments', error: 'subjectId and sectionName are required.' };
    }
    const ws = ctx.getWorkspace();
    const subject = findSubject(ws, subjRef);
    if (!subject) return { ok: false, code: 'not_found', error: `Subject "${subjRef}" not found.` };
    const secLower = sectionName.toLowerCase();
    const sectionCards = ws.flashcards.filter(
      (c) => c.subjectId === subject.id && (c.sectionName || 'General').trim().toLowerCase() === secLower
    );
    if (sectionCards.length === 0) {
      return { ok: false, code: 'not_found', error: `No flashcards found in "${sectionName}".` };
    }
    const { skippedCount, skippedConflicts } = dedupeExactFlashcards(sectionCards);
    if (skippedCount === 0) {
      const conflictNote =
        skippedConflicts.length > 0
          ? ` Found ${skippedConflicts.length} conflicting duplicate group(s) that were skipped safely (${skippedConflicts[0].reason}).`
          : '';
      return {
        ok: false,
        code: 'conflict',
        error: `No safely mergeable exact duplicate flashcards found in "${sectionName}".${conflictNote}`,
      };
    }
    return { ok: true, args: { subjectId: subject.id, sectionName } };
  },
  getExpectedVersion(args, ctx) {
    const secLower = args.sectionName.toLowerCase();
    return computeCardsSetVersion(
      ctx.getWorkspace().flashcards.filter(
        (c) => c.subjectId === args.subjectId && (c.sectionName || 'General').trim().toLowerCase() === secLower
      )
    );
  },
  buildPreview(args, ctx) {
    const ws = ctx.getWorkspace();
    const subject = ws.subjects.find((s) => s.id === args.subjectId);
    const secLower = args.sectionName.toLowerCase();
    const sectionCards = ws.flashcards.filter(
      (c) => c.subjectId === args.subjectId && (c.sectionName || 'General').trim().toLowerCase() === secLower
    );
    const { kept, skippedCount, removed, decisions, skippedConflicts } = dedupeExactFlashcards(sectionCards);
    const warnings = [
      `This permanently removes ${skippedCount} duplicate card(s) by ID while preserving the ${kept.length} surviving card(s), user edits, MCQ source links, learningItemId, and strongest SRS history.`,
    ];
    if (skippedConflicts.length > 0) {
      warnings.push(
        `Skipped ${skippedConflicts.length} conflicting duplicate group(s) safely: ${skippedConflicts.slice(0, 2).map((c) => c.reason).join('; ')}.`
      );
    }
    return {
      title: `Merge ${skippedCount} duplicate flashcard${skippedCount === 1 ? '' : 's'}`,
      summary: `Merge ${skippedCount} safely matching duplicate copy/copies in "${args.sectionName}", preserving user edits, strongest SRS progress, and source links.${skippedConflicts.length > 0 ? ` ${skippedConflicts.length} conflicting group(s) left untouched.` : ''}`,
      targetLabel: `${subject?.name || args.subjectId} · ${args.sectionName}`,
      resourceType: 'flashcard_deck',
      destructive: true,
      warnings,
      changes: [
        {
          label: `Merge decisions (${decisions.length})`,
          before: removed
            .slice(0, 6)
            .map((c) => `• Remove [${c.id}] Box ${c.box}${c.userEdited ? ' (edited)' : ''}: ${c.q.slice(0, 50)}`)
            .join('\n'),
          after: decisions
            .slice(0, 6)
            .map((d) => {
              const tags = [
                d.preservedUserEdited ? 'userEdited' : '',
                d.preservedMcqLink ? 'MCQ link' : '',
                d.preservedLearningItemId ? `item:${d.preservedLearningItemId}` : '',
              ].filter(Boolean);
              return `• Keep [${d.survivorId}] — ${d.reason}${tags.length ? ` (${tags.join(', ')})` : ''}`;
            })
            .join('\n'),
        },
        ...(skippedConflicts.length > 0
          ? [
              {
                label: `Skipped conflicts (${skippedConflicts.length})`,
                after: skippedConflicts
                  .slice(0, 4)
                  .map((c) => `• [${c.cardIds.join(', ')}]: ${c.reason}`)
                  .join('\n'),
              },
            ]
          : []),
      ],
    };
  },
  execute(args, ctx, opts) {
    const ws = ctx.getWorkspace();
    const secLower = args.sectionName.toLowerCase();
    const sectionCards = ws.flashcards.filter(
      (c) => c.subjectId === args.subjectId && (c.sectionName || 'General').trim().toLowerCase() === secLower
    );
    if (opts?.expectedVersion && computeCardsSetVersion(sectionCards) !== opts.expectedVersion) {
      return {
        ok: false,
        errorCode: 'conflict',
        error: 'This deck changed since preview generation. Nothing was merged.',
        summary: 'Skipped due to conflict',
      };
    }

    const { kept, skippedCount, removed, decisions, skippedConflicts } = dedupeExactFlashcards(sectionCards);
    if (skippedCount === 0) {
      return {
        ok: false,
        errorCode: 'conflict',
        error: skippedConflicts.length > 0
          ? `All duplicate groups had identity conflicts and were skipped safely (${skippedConflicts[0].reason}).`
          : 'No duplicates remain.',
        summary: 'No safely mergeable duplicates',
      };
    }
    const sectionIds = new Set(sectionCards.map((c) => c.id));
    const keptById = new Map(kept.map((c) => [c.id, c]));
    const previousSnapshot = { removedCards: removed };
    const nowIso = new Date().toISOString();

    ctx.updateWorkspace((prev) => ({
      ...prev,
      flashcards: prev.flashcards.flatMap((c) => {
        if (!sectionIds.has(c.id)) return [c];
        const survivor = keptById.get(c.id);
        return survivor ? [survivor] : [];
      }),
      updatedAt: nowIso,
    }));

    const afterIds = new Set(ctx.getWorkspace().flashcards.map((c) => c.id));
    const verified = removed.every((c) => !afterIds.has(c.id)) && kept.every((c) => afterIds.has(c.id));
    return {
      ok: verified,
      summary: `Merged ${skippedCount} duplicate flashcard${skippedCount === 1 ? '' : 's'}${skippedConflicts.length > 0 ? ` (${skippedConflicts.length} conflict${skippedConflicts.length === 1 ? '' : 's'} skipped)` : ''}`,
      affectedResources: removed.map((c) => ({ type: 'flashcard', id: c.id, title: c.q.slice(0, 60) })),
      previousSnapshot,
      verification: {
        verified,
        status: verified ? 'verified' : 'partially_completed',
        message: verified
          ? `Verified ${kept.length} surviving card(s) kept (preserving user edits, SRS & links) and ${skippedCount} duplicate(s) removed.${skippedConflicts.length > 0 ? ` ${skippedConflicts.length} conflicting group(s) left untouched.` : ''}`
          : 'Deduplication could not be fully verified.',
      },
      data: {
        keptCount: kept.length,
        removedCount: skippedCount,
        survivorIds: kept.map((c) => c.id),
        removedIds: removed.map((c) => c.id),
        decisions,
        skippedConflicts,
      },
    };
  },
};

export const deleteFlashcardsTool: AgentToolDefinition<{ cardIds: string[] }> = {
  name: 'delete_flashcards',
  description:
    'High-impact deletion of specific flashcards by exact IDs (1 to 20 max). Always requires explicit user confirmation with exact card count and previews.',
  category: 'flashcards',
  permissionTier: 'high_impact',
  parameters: {
    type: 'object',
    properties: {
      cardIds: {
        type: 'array',
        description: 'Exact StudyFlashcard IDs to delete (1 to 20).',
        items: { type: 'string' },
      },
    },
    required: ['cardIds'],
  },
  validate(rawArgs, ctx) {
    const obj = asObj(rawArgs);
    if (!Array.isArray(obj.cardIds) || obj.cardIds.length === 0) {
      return { ok: false, code: 'invalid_arguments', error: 'Specify exact cardIds to delete.' };
    }
    const uniqueIds = Array.from(
      new Set(obj.cardIds.map((x) => asTrimmed(x, 160)).filter(Boolean))
    );
    if (uniqueIds.length === 0 || uniqueIds.length > 20) {
      return { ok: false, code: 'invalid_arguments', error: 'Provide between 1 and 20 exact cardIds.' };
    }
    const ws = ctx.getWorkspace();
    const missing = uniqueIds.filter((id) => !ws.flashcards.some((c) => c.id === id));
    if (missing.length > 0) {
      return { ok: false, code: 'not_found', error: `Flashcard(s) not found: ${missing.slice(0, 5).join(', ')}` };
    }
    return { ok: true, args: { cardIds: uniqueIds } };
  },
  getExpectedVersion(args, ctx) {
    const idSet = new Set(args.cardIds);
    return computeCardsSetVersion(ctx.getWorkspace().flashcards.filter((c) => idSet.has(c.id)));
  },
  buildPreview(args, ctx) {
    const idSet = new Set(args.cardIds);
    const cards = ctx.getWorkspace().flashcards.filter((c) => idSet.has(c.id));
    const hasMcqLinked = cards.some((c) => Boolean(c.sourceMcqDeckId));
    return {
      title: `Delete ${cards.length} flashcard${cards.length === 1 ? '' : 's'}`,
      summary: `Permanently delete ${cards.length} exact flashcard${cards.length === 1 ? '' : 's'} and their SRS history.`,
      targetLabel: `${cards.length} selected flashcard${cards.length === 1 ? '' : 's'}`,
      resourceType: 'flashcard',
      destructive: true,
      warnings: [
        'This action removes the selected flashcard(s) and their spaced-repetition history.',
        ...(hasMcqLinked
          ? ['At least one selected card is linked to an MCQ deck; deleting the flashcard will not delete the MCQ question.']
          : []),
      ],
      changes: [
        {
          label: `Exact targets (${cards.length})`,
          before: cards
            .slice(0, 8)
            .map((c) => `• [${c.id}] (${c.sectionName}) Box ${c.box}: ${c.q.slice(0, 65)}`)
            .join('\n'),
          after: 'Will be permanently deleted after confirmation.',
        },
      ],
    };
  },
  execute(args, ctx, opts) {
    const ws = ctx.getWorkspace();
    const idSet = new Set(args.cardIds);
    const targets = ws.flashcards.filter((c) => idSet.has(c.id));
    if (targets.length !== args.cardIds.length) {
      return { ok: false, errorCode: 'not_found', error: 'One or more target flashcards no longer exist.', summary: 'Flashcards not found' };
    }
    if (opts?.expectedVersion && computeCardsSetVersion(targets) !== opts.expectedVersion) {
      return {
        ok: false,
        errorCode: 'conflict',
        error: 'Target flashcards changed since preview generation. Nothing was deleted.',
        summary: 'Skipped due to conflict',
      };
    }

    const previousSnapshot = { deletedCards: targets };
    const nowIso = new Date().toISOString();
    ctx.updateWorkspace((prev) => ({
      ...prev,
      flashcards: prev.flashcards.filter((c) => !idSet.has(c.id)),
      updatedAt: nowIso,
    }));

    const afterIds = new Set(ctx.getWorkspace().flashcards.map((c) => c.id));
    const verified = args.cardIds.every((id) => !afterIds.has(id));
    return {
      ok: verified,
      summary: `Deleted ${targets.length} flashcard${targets.length === 1 ? '' : 's'}`,
      affectedResources: targets.map((c) => ({ type: 'flashcard', id: c.id, title: c.q.slice(0, 60) })),
      previousSnapshot,
      verification: {
        verified,
        message: verified
          ? `Verified ${targets.length} flashcard${targets.length === 1 ? '' : 's'} deleted.`
          : 'Deletion could not be verified.',
      },
      data: { deletedIds: args.cardIds, deletedCount: targets.length },
    };
  },
};

export function registerFlashcardTools(registry: AgentToolRegistry): void {
  registry.register(listFlashcardsTool);
  registry.register(analyzeFlashcardsTool);
  registry.register(createFlashcardsTool);
  registry.register(updateFlashcardTool);
  registry.register(moveFlashcardsTool);
  registry.register(mergeDuplicateFlashcardsTool);
  registry.register(deleteFlashcardsTool);
}
