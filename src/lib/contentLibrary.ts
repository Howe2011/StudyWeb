import { isNoteEmpty } from './noteFormat';
import { QuizDeckSummary, StudyTopic, WorkspaceData } from '../types';

export type LibraryItemType = 'note' | 'flashcards' | 'mcq';
export type LibrarySortMode = 'updated' | 'title' | 'count' | 'due';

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
  itemCount: number;
  dueCount: number;
  masteredCount: number;
  updatedAtMs: number;
  updatedAtIso: string;
  // Underlying references (read-only pointers into the single source of truth)
  noteTopicId?: string;
  flashcardSectionName?: string;
  flashcardSubjectId?: string;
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

/**
 * Aggregates existing notes, flashcard decks, and MCQ decks into a unified read model
 * with ZERO duplicate storage and ZERO schema migrations.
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
    items.push({
      id: `note:${t.id}`,
      type: 'note',
      title: (t.name || 'Untitled Note').trim(),
      subjectId: t.subjectId || '',
      subjectName: subj?.name || 'Unassigned',
      subjectColor: subj?.color || 'var(--mute)',
      topicId: t.id,
      topicName: t.name,
      folderPath: buildFolderPath(t.noteFolderId, folderById) || undefined,
      itemCount: hasContent ? Math.max(1, sectionCount) : 0,
      dueCount: 0,
      masteredCount: t.completed ? 1 : 0,
      updatedAtMs: parseMs(updatedIso),
      updatedAtIso: updatedIso,
      noteTopicId: t.id,
    });
  }

  // 2. Flashcard Decks (grouped cleanly by subjectId + sectionName)
  const deckGroups = new Map<
    string,
    {
      subjectId: string;
      sectionName: string;
      topicId?: string;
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
    const key = `${sid}::${sec.toLowerCase()}`;
    const existing = deckGroups.get(key);
    const cardMs = Math.max(
      parseMs(card.createdAt),
      typeof card.lastReviewedAt === 'number' ? card.lastReviewedAt : 0
    );
    const isDue = card.dueAt <= nowMs;
    const isMastered = card.box >= 4 && !isDue;
    if (existing) {
      existing.count += 1;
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
    items.push({
      id: `fc:${key}`,
      type: 'flashcards',
      title: g.sectionName,
      subjectId: g.subjectId,
      subjectName: subj?.name || 'Unassigned',
      subjectColor: subj?.color || 'var(--mute)',
      topicId: g.topicId,
      topicName: linkedTopic?.name,
      itemCount: g.count,
      dueCount: g.due,
      masteredCount: g.mastered,
      updatedAtMs: g.latestMs,
      updatedAtIso: g.latestIso,
      flashcardSectionName: g.sectionName,
      flashcardSubjectId: g.subjectId,
    });
  }

  // 3. MCQ Decks
  for (const deck of mcqDecks) {
    const matchedSubj = subjByLowerName.get((deck.subject || '').trim().toLowerCase());
    const updatedIso = deck.createdAt || '';
    items.push({
      id: `mcq:${deck.id}`,
      type: 'mcq',
      title: (deck.title || 'Untitled Quiz').trim(),
      subjectId: matchedSubj?.id || '',
      subjectName: matchedSubj?.name || (deck.subject || 'Unassigned').trim() || 'Unassigned',
      subjectColor: matchedSubj?.color || 'var(--e2)',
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
      const hay = `${item.title} ${item.subjectName} ${item.topicName || ''} ${item.folderPath || ''}`.toLowerCase();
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

/**
 * Moves a note to another subject without altering its ID, body, formatting, or links.
 */
export function moveNoteToSubjectPreservingData(
  workspace: WorkspaceData,
  topicId: string,
  targetSubjectId: string
): WorkspaceData {
  const target = workspace.topics.find((t) => t.id === topicId);
  if (!target || target.subjectId === targetSubjectId) return workspace;

  const nextTopics: StudyTopic[] = workspace.topics.map((t) => {
    if (t.id !== topicId) return t;
    return {
      ...t,
      subjectId: targetSubjectId,
      noteFolderId: '', // Clear old subject's folder pointer so it sits cleanly at root of new subject
      noteParentTopicId: '',
    };
  });

  return {
    ...workspace,
    topics: nextTopics,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Moves a flashcard deck (all cards sharing subjectId + sectionName) to a target subject
 * and optional topic link while strictly preserving every card ID, box, ease, interval, and history.
 */
export function moveFlashcardDeckPreservingHistory(
  workspace: WorkspaceData,
  fromSubjectId: string,
  sectionName: string,
  targetSubjectId: string,
  targetTopicId?: string
): WorkspaceData {
  const targetSecLower = sectionName.trim().toLowerCase();
  let changed = false;
  const nextCards = workspace.flashcards.map((card) => {
    const matchesSubj = (card.subjectId || '') === fromSubjectId;
    const matchesSec = (card.sectionName || 'General').trim().toLowerCase() === targetSecLower;
    if (!matchesSubj || !matchesSec) return card;
    if (card.subjectId === targetSubjectId && (card.topicId || '') === (targetTopicId || '')) {
      return card;
    }
    changed = true;
    return {
      ...card,
      subjectId: targetSubjectId,
      topicId: targetTopicId && targetTopicId.trim() ? targetTopicId.trim() : undefined,
    };
  });

  if (!changed) return workspace;
  return {
    ...workspace,
    flashcards: nextCards,
    updatedAt: new Date().toISOString(),
  };
}
