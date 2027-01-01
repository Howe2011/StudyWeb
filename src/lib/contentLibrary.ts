import { isNoteEmpty } from './noteFormat';
import { getFolderPath, makeFolderId } from './notesExplorer';
import { NoteFolder, QuizDeckSummary, StudyTopic, WorkspaceData } from '../types';

export type LibraryItemType = 'note' | 'flashcards' | 'mcq';
export type LibrarySortMode = 'updated' | 'title' | 'count' | 'due';
export type LibraryFolderSource = 'note' | 'flashcard' | 'mcq';

export interface UnifiedLibraryItem {
  id: string;
  type: LibraryItemType;
  title: string;
  subjectId: string;
  subjectName: string;
  subjectColor: string;
  topicId?: string;
  topicName?: string;
  folderPath?: string;
  folderSource?: LibraryFolderSource;
  folderSourceLabel?: string;
  itemCount: number;
  dueCount: number;
  masteredCount: number;
  updatedAtMs: number;
  updatedAtIso: string;
  // Underlying references (read-only pointers into the single source of truth)
  noteTopicId?: string;
  flashcardSectionName?: string;
  flashcardSubjectId?: string;
  flashcardIds?: string[];
  sourceMcqDeckId?: string;
  mcqDeckId?: string;
}

function parseMs(iso?: string): number {
  if (!iso) return 0;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : 0;
}

function buildFolderPath(
  folderId: string | undefined,
  folderById: Map<string, { id: string; name: string; parentFolderId?: string | null }>
): string {
  if (!folderId) return '';
  const parts: string[] = [];
  const seen = new Set<string>();
  let cur = folderById.get(folderId);
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    parts.unshift(cur.name);
    cur = cur.parentFolderId ? folderById.get(cur.parentFolderId) : undefined;
  }
  return parts.join(' / ');
}

function resolveFlashcardFolderPath(
  workspace: WorkspaceData,
  subjectId: string,
  sectionName: string
): string | undefined {
  const secLower = sectionName.trim().toLowerCase();
  if (!secLower) return undefined;
  const group = (workspace.deckGroups || []).find(
    (g) =>
      (g.subjectId || '') === subjectId &&
      (g.sectionNames || []).some((n) => (n || '').trim().toLowerCase() === secLower)
  );
  return group?.name?.trim() || undefined;
}

function resolveMcqFolderPath(
  workspace: WorkspaceData,
  deck: QuizDeckSummary
): string | undefined {
  const deckSubjLower = (deck.subject || '').trim().toLowerCase();
  const normalizedSubj = deckSubjLower === 'uncategorized' ? '' : deckSubjLower;
  const folders = workspace.mcqFolders || [];

  // Pass 1: exact explicit deck ID match
  const byId = folders.find((f) => (f.deckIds || []).includes(deck.id));
  if (byId?.name?.trim()) return byId.name.trim();

  // Pass 2: subject-scoped title fallback for legacy folders
  const titleLower = (deck.title || '').trim().toLowerCase();
  if (!titleLower) return undefined;
  const byTitle = folders.find((f) => {
    const fSubj = (f.subject || '').trim().toLowerCase();
    const fNorm = fSubj === 'uncategorized' ? '' : fSubj;
    if (fNorm !== normalizedSubj) return false;
    return (f.deckTitles || []).some((t) => (t || '').trim().toLowerCase() === titleLower);
  });
  return byTitle?.name?.trim() || undefined;
}

/**
 * Aggregates existing notes, flashcard decks, and MCQ decks into a unified read model
 * with ZERO duplicate storage and consistent read-only folder path adapters across
 * `noteFolders`, `deckGroups`, and `mcqFolders` (preserving folder provenance).
 */
export function buildContentLibraryItems(
  workspace: WorkspaceData,
  mcqDecks: QuizDeckSummary[] = [],
  nowMs: number = Date.now()
): UnifiedLibraryItem[] {
  const items: UnifiedLibraryItem[] = [];
  const subjById = new Map(workspace.subjects.map((s) => [s.id, s]));
  const subjByLowerName = new Map(
    workspace.subjects.map((s) => [s.name.trim().toLowerCase(), s])
  );
  const topicById = new Map(workspace.topics.map((t) => [t.id, t]));
  const folderById = new Map(
    (workspace.noteFolders || []).map((f) => [f.id, f])
  );

  // 1. Notes (topics that are not purely specification checklist rows)
  for (const t of workspace.topics) {
    if (t.taskOnly) continue;
    const subj = subjById.get(t.subjectId);
    const hasContent = !isNoteEmpty(t.notes) || (t.timelineEvents?.length ?? 0) > 0;
    const sectionCount = t.notes?.sections?.length ?? 0;
    const updatedIso = t.notes?.updatedAt || t.createdAt || '';
    const noteFolderPath = buildFolderPath(t.noteFolderId, folderById) || undefined;
    items.push({
      id: `note:${t.id}`,
      type: 'note',
      title: (t.name || 'Untitled Note').trim(),
      subjectId: t.subjectId || '',
      subjectName: subj?.name || 'Unassigned',
      subjectColor: subj?.color || 'var(--mute)',
      topicId: t.id,
      topicName: t.name,
      folderPath: noteFolderPath,
      ...(noteFolderPath
        ? { folderSource: 'note' as const, folderSourceLabel: 'Note folder' }
        : {}),
      itemCount: hasContent ? Math.max(1, sectionCount) : 0,
      dueCount: 0,
      masteredCount: t.completed ? 1 : 0,
      updatedAtMs: parseMs(updatedIso),
      updatedAtIso: updatedIso,
      noteTopicId: t.id,
    });
  }

  // 2. Flashcard Decks (explicit `sourceMcqDeckId` lineage stays distinct from unlinked same-title decks)
  const deckGroups = new Map<
    string,
    {
      subjectId: string;
      sectionName: string;
      topicId?: string;
      sourceMcqDeckId?: string;
      cardIds: string[];
      count: number;
      due: number;
      mastered: number;
      latestMs: number;
      latestIso: string;
    }
  >();

  for (const card of workspace.flashcards) {
    const sid = card.subjectId || '';
    const sec = (card.sectionName || 'General').trim() || 'General';
    const linkedMcqId = card.sourceMcqDeckId?.trim() || undefined;
    const key = linkedMcqId
      ? `${sid}::mcq:${linkedMcqId}`
      : `${sid}::${sec.toLowerCase()}`;
    const existing = deckGroups.get(key);
    const cardMs = Math.max(
      parseMs(card.createdAt),
      typeof card.lastReviewedAt === 'number' ? card.lastReviewedAt : 0
    );
    const isDue = card.dueAt <= nowMs;
    const isMastered = card.box >= 4 && !isDue;
    if (existing) {
      existing.count += 1;
      existing.cardIds.push(card.id);
      if (isDue) existing.due += 1;
      if (isMastered) existing.mastered += 1;
      if (!existing.topicId && card.topicId) existing.topicId = card.topicId;
      if (cardMs > existing.latestMs) {
        existing.latestMs = cardMs;
        existing.latestIso = new Date(cardMs).toISOString();
      }
    } else {
      deckGroups.set(key, {
        subjectId: sid,
        sectionName: sec,
        topicId: card.topicId,
        sourceMcqDeckId: linkedMcqId,
        cardIds: [card.id],
        count: 1,
        due: isDue ? 1 : 0,
        mastered: isMastered ? 1 : 0,
        latestMs: cardMs,
        latestIso: cardMs > 0 ? new Date(cardMs).toISOString() : '',
      });
    }
  }

  for (const [key, g] of deckGroups) {
    const subj = subjById.get(g.subjectId);
    const linkedTopic = g.topicId ? topicById.get(g.topicId) : undefined;
    const fcFolderPath = resolveFlashcardFolderPath(workspace, g.subjectId, g.sectionName);
    items.push({
      id: `fc:${key}`,
      type: 'flashcards',
      title: g.sectionName,
      subjectId: g.subjectId,
      subjectName: subj?.name || 'Unassigned',
      subjectColor: subj?.color || 'var(--mute)',
      topicId: g.topicId,
      topicName: linkedTopic?.name,
      folderPath: fcFolderPath,
      ...(fcFolderPath
        ? { folderSource: 'flashcard' as const, folderSourceLabel: 'Flashcard folder' }
        : {}),
      itemCount: g.count,
      dueCount: g.due,
      masteredCount: g.mastered,
      updatedAtMs: g.latestMs,
      updatedAtIso: g.latestIso,
      flashcardSectionName: g.sectionName,
      flashcardSubjectId: g.subjectId,
      flashcardIds: g.cardIds,
      ...(g.sourceMcqDeckId ? { sourceMcqDeckId: g.sourceMcqDeckId } : {}),
    });
  }

  // 3. MCQ Decks
  for (const deck of mcqDecks) {
    const matchedSubj = subjByLowerName.get((deck.subject || '').trim().toLowerCase());
    const updatedIso = deck.createdAt || '';
    const mcqFolderPath = resolveMcqFolderPath(workspace, deck);
    items.push({
      id: `mcq:${deck.id}`,
      type: 'mcq',
      title: (deck.title || 'Untitled Quiz').trim(),
      subjectId: matchedSubj?.id || '',
      subjectName: matchedSubj?.name || (deck.subject || 'Unassigned').trim() || 'Unassigned',
      subjectColor: matchedSubj?.color || 'var(--e2)',
      folderPath: mcqFolderPath,
      ...(mcqFolderPath
        ? { folderSource: 'mcq' as const, folderSourceLabel: 'MCQ folder' }
        : {}),
      itemCount: Number(deck.cardCount) || 0,
      dueCount: 0,
      masteredCount: 0,
      updatedAtMs: parseMs(updatedIso),
      updatedAtIso: updatedIso,
      mcqDeckId: deck.id,
    });
  }

  return items;
}

export function filterAndSortLibraryItems(
  items: UnifiedLibraryItem[],
  opts: {
    typeFilter: 'all' | LibraryItemType;
    subjectFilter: string; // 'all' | 'unassigned' | subjectId
    query: string;
    sort: LibrarySortMode;
  }
): UnifiedLibraryItem[] {
  const q = opts.query.trim().toLowerCase();
  const filtered = items.filter((item) => {
    if (opts.typeFilter !== 'all' && item.type !== opts.typeFilter) return false;
    if (opts.subjectFilter === 'unassigned') {
      if (item.subjectId) return false;
    } else if (opts.subjectFilter !== 'all' && item.subjectId !== opts.subjectFilter) {
      return false;
    }
    if (q) {
      const hay = `${item.title} ${item.subjectName} ${item.topicName || ''} ${item.folderPath || ''} ${item.folderSourceLabel || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const sorted = [...filtered];
  sorted.sort((a, b) => {
    if (opts.sort === 'title') return a.title.localeCompare(b.title);
    if (opts.sort === 'count') return b.itemCount - a.itemCount || a.title.localeCompare(b.title);
    if (opts.sort === 'due') return b.dueCount - a.dueCount || b.updatedAtMs - a.updatedAtMs;
    return b.updatedAtMs - a.updatedAtMs || a.title.localeCompare(b.title);
  });
  return sorted;
}

export interface MoveNoteOptions {
  targetFolderId?: string | null;
  preserveFolderPath?: boolean;
}

/**
 * Moves a note to another subject without altering its ID, body, formatting, backup,
 * transform history, or links.
 *
 * Folder preservation strategy:
 * - Same-subject move without an explicit `targetFolderId` change is a no-op.
 * - If `opts.targetFolderId` is explicitly provided, uses it if valid in the destination subject (or root for null/'').
 * - If the existing `noteFolderId` is already valid in the destination subject, preserves it verbatim.
 * - Otherwise, if `preserveFolderPath` is enabled (default `true`) and the note sat inside a source
 *   folder hierarchy, mirrors/reuses that folder path inside the destination subject without modifying
 *   or deleting the source subject's folders.
 * - Preserves `noteParentTopicId` only when that parent topic also resides in the destination subject.
 */
export function moveNoteToSubjectPreservingData(
  workspace: WorkspaceData,
  topicId: string,
  targetSubjectId: string,
  opts?: MoveNoteOptions
): WorkspaceData {
  const target = workspace.topics.find((t) => t.id === topicId);
  if (!target) return workspace;

  const folders = workspace.noteFolders || [];
  const preserveFolderPath = opts?.preserveFolderPath !== false;
  const nowIso = new Date().toISOString();

  let nextFolders: NoteFolder[] | undefined;
  let resolvedFolderId = target.noteFolderId || '';

  const hasExplicitFolder = opts !== undefined && 'targetFolderId' in opts;
  if (hasExplicitFolder) {
    const requested = opts.targetFolderId ? opts.targetFolderId.trim() : '';
    const validTargetFolder = requested
      ? folders.find((f) => f.id === requested && f.subjectId === targetSubjectId)
      : undefined;
    resolvedFolderId = validTargetFolder ? validTargetFolder.id : '';
  } else if (target.subjectId === targetSubjectId) {
    // No subject change and no explicit folder change -> preserve everything verbatim
    return workspace;
  } else if (target.noteFolderId) {
    const existing = folders.find((f) => f.id === target.noteFolderId);
    if (existing && existing.subjectId === targetSubjectId) {
      // Folder already belongs to target subject -> keep exact folder ID
      resolvedFolderId = existing.id;
    } else if (existing && preserveFolderPath) {
      // Mirror/reuse the source folder chain inside the target subject safely
      const sourceChain = getFolderPath(existing.id, folders);
      const workingFolders = [...folders];
      let parentId: string | undefined;
      let createdAny = false;

      for (const srcFolder of sourceChain) {
        const srcNameLower = srcFolder.name.trim().toLowerCase();
        const match = workingFolders.find(
          (f) =>
            f.subjectId === targetSubjectId &&
            (f.parentFolderId || '') === (parentId || '') &&
            f.name.trim().toLowerCase() === srcNameLower
        );
        if (match) {
          parentId = match.id;
        } else {
          const newFolder: NoteFolder = {
            id: makeFolderId(),
            subjectId: targetSubjectId,
            ...(parentId ? { parentFolderId: parentId } : {}),
            name: srcFolder.name,
            ...(typeof srcFolder.order === 'number' ? { order: srcFolder.order } : {}),
            ...(srcFolder.specTopicId ? { specTopicId: srcFolder.specTopicId } : {}),
            createdAt: nowIso,
            updatedAt: nowIso,
          };
          workingFolders.push(newFolder);
          parentId = newFolder.id;
          createdAny = true;
        }
      }

      resolvedFolderId = parentId || '';
      if (createdAny) {
        nextFolders = workingFolders;
      }
    } else {
      resolvedFolderId = '';
    }
  }

  // Keep noteParentTopicId only if that parent actually belongs to targetSubjectId
  let resolvedParentTopicId = target.noteParentTopicId;
  if (resolvedParentTopicId) {
    const parentTopic = workspace.topics.find((t) => t.id === resolvedParentTopicId);
    if (!parentTopic || parentTopic.subjectId !== targetSubjectId) {
      resolvedParentTopicId = '';
    }
  }

  if (
    target.subjectId === targetSubjectId &&
    (target.noteFolderId || '') === resolvedFolderId &&
    (target.noteParentTopicId || '') === (resolvedParentTopicId || '')
  ) {
    return workspace;
  }

  const nextTopics: StudyTopic[] = workspace.topics.map((t) => {
    if (t.id !== topicId) return t;
    return {
      ...t,
      subjectId: targetSubjectId,
      noteFolderId: resolvedFolderId,
      ...(resolvedParentTopicId !== undefined
        ? { noteParentTopicId: resolvedParentTopicId }
        : {}),
    };
  });

  return {
    ...workspace,
    ...(nextFolders ? { noteFolders: nextFolders } : {}),
    topics: nextTopics,
    updatedAt: nowIso,
  };
}

/**
 * Moves a flashcard deck (exact `cardIds` when provided, else cards sharing `fromSubjectId` + `sectionName`)
 * to a target subject and optional topic link while strictly preserving every card ID, explicit MCQ
 * linkage (`sourceMcqDeckId`, `sourceMcqCardId`, `learningItemId`), box, ease, interval, and history.
 */
export function moveFlashcardDeckPreservingHistory(
  workspace: WorkspaceData,
  fromSubjectId: string,
  sectionName: string,
  targetSubjectId: string,
  targetTopicId?: string,
  opts?: { cardIds?: string[]; preserveFolder?: boolean }
): WorkspaceData {
  const targetSecLower = sectionName.trim().toLowerCase();
  const explicitIdSet =
    opts?.cardIds && opts.cardIds.length > 0 ? new Set(opts.cardIds) : null;
  let changed = false;
  const nextCards = workspace.flashcards.map((card) => {
    const matches = explicitIdSet
      ? explicitIdSet.has(card.id)
      : (card.subjectId || '') === fromSubjectId &&
        (card.sectionName || 'General').trim().toLowerCase() === targetSecLower;
    if (!matches) return card;
    const nextTopicId =
      targetTopicId && targetTopicId.trim() ? targetTopicId.trim() : undefined;
    if (card.subjectId === targetSubjectId && (card.topicId || '') === (nextTopicId || '')) {
      return card;
    }
    changed = true;
    return {
      ...card,
      subjectId: targetSubjectId,
      topicId: nextTopicId,
    };
  });

  if (!changed) return workspace;

  // Keep flashcard folder (`deckGroups`) consistent when moving across subjects
  let nextDeckGroups = workspace.deckGroups;
  if (fromSubjectId !== targetSubjectId && workspace.deckGroups?.length) {
    const sourceGroups = workspace.deckGroups.filter(
      (g) =>
        (g.subjectId || '') === fromSubjectId &&
        (g.sectionNames || []).some((n) => (n || '').trim().toLowerCase() === targetSecLower)
    );
    if (sourceGroups.length > 0) {
      const updated = workspace.deckGroups.map((g) => {
        if ((g.subjectId || '') !== fromSubjectId) return g;
        const filtered = (g.sectionNames || []).filter(
          (n) => (n || '').trim().toLowerCase() !== targetSecLower
        );
        return filtered.length === g.sectionNames.length ? g : { ...g, sectionNames: filtered };
      });
      if (opts?.preserveFolder !== false) {
        for (const sg of sourceGroups) {
          const destIdx = updated.findIndex(
            (g) =>
              (g.subjectId || '') === targetSubjectId &&
              g.name.trim().toLowerCase() === sg.name.trim().toLowerCase()
          );
          if (destIdx >= 0) {
            const existingNames = updated[destIdx].sectionNames || [];
            if (!existingNames.some((n) => n.trim().toLowerCase() === targetSecLower)) {
              updated[destIdx] = {
                ...updated[destIdx],
                sectionNames: [...existingNames, sectionName],
              };
            }
          } else {
            updated.push({
              id: `dg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
              name: sg.name,
              subjectId: targetSubjectId,
              sectionNames: [sectionName],
              createdAt: new Date().toISOString(),
            });
          }
        }
      }
      nextDeckGroups = updated;
    }
  }

  return {
    ...workspace,
    flashcards: nextCards,
    ...(nextDeckGroups !== workspace.deckGroups ? { deckGroups: nextDeckGroups } : {}),
    updatedAt: new Date().toISOString(),
  };
}
