/**
 * Full canonical resource & destination versioning for StudyWeb's Agent Gateway.
 *
 * Security & concurrency invariant:
 * - Covers COMPLETE content and metadata (never partial head/tail slices or
 *   summary-only fields), ensuring even same-length middle edits, card/SRS
 *   updates, MCQ question edits, folder membership changes, and destination
 *   folder changes trigger deterministic conflict detection.
 */

import { computeCanonicalArgsHash } from './permissions.ts';
import { extractPlainTextFromNote } from '../noteSchema.ts';
import { normalizeFolderPath } from '../folderTreeOps.ts';
import { normalizeHierarchySubjectId } from '../resourceHierarchy.ts';
import type { CloudQuizDeck } from '../liveQuizCloud.ts';
import type {
  CalendarPreferences,
  CalendarStudyBlock,
  DeckGroup,
  HomeWidgetLayoutItem,
  McqFolderGroup,
  NoteFolder,
  PlannerPreferences,
  PlannerSchedulePrefs,
  QuizDeckSummary,
  StudyFlashcard,
  StudySubject,
  StudyTopic,
  TodoTaskItem,
  WorkspaceData,
} from '../../types.ts';

/**
 * Compute full canonical version fingerprint for a note/topic.
 * Includes full plain text, full structured sections/blocks, metadata, tags,
 * parent topic link, and folder placement.
 */
export function computeNoteVersion(topic: StudyTopic): string {
  const plain = extractPlainTextFromNote(topic.notes);
  return computeCanonicalArgsHash('note_v2', {
    id: topic.id,
    name: topic.name,
    subjectId: topic.subjectId || '',
    noteFolderId: topic.noteFolderId || '',
    noteParentTopicId: topic.noteParentTopicId || '',
    tags: topic.tags || [],
    specCode: topic.specCode || '',
    confidence: topic.confidence ?? 0,
    completed: Boolean(topic.completed),
    updatedAt: topic.notes?.updatedAt || '',
    summary: topic.notes?.summary || '',
    examTip: topic.notes?.examTip || '',
    workedExample: topic.notes?.workedExample || '',
    keyTerms: topic.notes?.keyTerms || [],
    sections: topic.notes?.sections || [],
    blocks: topic.notes?.blocks || [],
    originalHtml: topic.notes?.originalHtml || '',
    legacyHtml: topic.notes?.legacyHtml || '',
    plain,
  });
}

export function computeSubjectVersion(
  subject: Pick<StudySubject, 'id' | 'name' | 'examBoard' | 'color' | 'examDate'> &
    Partial<StudySubject>
): string {
  return computeCanonicalArgsHash('subject_v2', {
    id: subject.id,
    name: subject.name,
    examBoard: subject.examBoard || '',
    color: subject.color || '',
    examDate: subject.examDate || '',
    weight: subject.weight ?? null,
    targetGrade: subject.targetGrade || '',
    hasTimeline: Boolean(subject.hasTimeline),
  });
}

export function computeFolderVersion(
  folder:
    | (Pick<NoteFolder, 'id' | 'name'> & Partial<NoteFolder>)
    | (Pick<DeckGroup, 'id' | 'name'> & Partial<DeckGroup>)
    | (Pick<McqFolderGroup, 'id' | 'name'> & Partial<McqFolderGroup>),
  store?: 'note' | 'flashcard' | 'mcq'
): string {
  const inferredStore =
    store ??
    ('deckIds' in folder
      ? 'mcq'
      : 'sectionNames' in folder
        ? 'flashcard'
        : 'note');

  if (inferredStore === 'mcq') {
    const f = folder as Partial<McqFolderGroup> & { id: string; name: string };
    return computeCanonicalArgsHash('folder_mcq_v2', {
      id: f.id,
      name: normalizeFolderPath(f.name || ''),
      subject: (f.subject || '').trim().toLowerCase(),
      deckIds: [...(f.deckIds || [])].sort(),
      deckTitles: [...(f.deckTitles || [])].map((t) => t.trim().toLowerCase()).sort(),
    });
  }

  if (inferredStore === 'flashcard') {
    const f = folder as Partial<DeckGroup> & { id: string; name: string };
    return computeCanonicalArgsHash('folder_fc_v2', {
      id: f.id,
      name: (f.name || '').trim(),
      subjectId: normalizeHierarchySubjectId(f.subjectId),
      sectionNames: [...(f.sectionNames || [])].map((s) => s.trim().toLowerCase()).sort(),
    });
  }

  const f = folder as Partial<NoteFolder> & { id: string; name: string };
  return computeCanonicalArgsHash('folder_note_v2', {
    id: f.id,
    name: (f.name || '').trim(),
    subjectId: normalizeHierarchySubjectId(f.subjectId),
    parentFolderId: f.parentFolderId || '',
    order: f.order ?? null,
    updatedAt: f.updatedAt || '',
  });
}

/**
 * Resolve the canonical deck key matching `contentLibrary.ts` / `resourceHierarchy.ts`.
 */
export function resolveFlashcardDeckCards(
  ws: WorkspaceData,
  deckIdOrKey: string
): {
  deckKey: string;
  subjectId: string;
  sectionName: string;
  sourceMcqDeckId?: string;
  cards: WorkspaceData['flashcards'];
} | null {
  const cleanKey = deckIdOrKey.startsWith('flashcard_deck:')
    ? deckIdOrKey.slice('flashcard_deck:'.length)
    : deckIdOrKey;

  const sepIdx = cleanKey.indexOf('::');
  if (sepIdx < 0) return null;
  const sid = cleanKey.slice(0, sepIdx);
  const rest = cleanKey.slice(sepIdx + 2);

  if (rest.startsWith('mcq:')) {
    const mcqId = rest.slice(4);
    const cards = (ws.flashcards || []).filter(
      (c) => (c.subjectId || '') === sid && (c.sourceMcqDeckId || '').trim() === mcqId
    );
    if (cards.length === 0) return null;
    const sectionName = (cards[0].sectionName || 'General').trim() || 'General';
    return {
      deckKey: cleanKey,
      subjectId: sid,
      sectionName,
      sourceMcqDeckId: mcqId,
      cards,
    };
  }

  const secLower = rest.toLowerCase();
  const cards = (ws.flashcards || []).filter(
    (c) =>
      (c.subjectId || '') === sid &&
      !(c.sourceMcqDeckId && c.sourceMcqDeckId.trim()) &&
      ((c.sectionName || 'General').trim() || 'General').toLowerCase() === secLower
  );
  if (cards.length === 0) return null;
  const sectionName = (cards[0].sectionName || 'General').trim() || 'General';
  return {
    deckKey: cleanKey,
    subjectId: sid,
    sectionName,
    cards,
  };
}

/**
 * Full canonical version for a flashcard deck: covers every card's content,
 * SRS scheduling state, topic/MCQ links, and `deckGroups` folder membership.
 */
export function computeFlashcardDeckVersion(ws: WorkspaceData, deckIdOrKey: string): string | undefined {
  const resolved = resolveFlashcardDeckCards(ws, deckIdOrKey);
  if (!resolved) return undefined;

  const secLower = resolved.sectionName.toLowerCase();
  const folderIds = (ws.deckGroups || [])
    .filter(
      (g) =>
        normalizeHierarchySubjectId(g.subjectId) === normalizeHierarchySubjectId(resolved.subjectId) &&
        (g.sectionNames || []).some((n) => (n || '').trim().toLowerCase() === secLower)
    )
    .map((g) => g.id)
    .sort();

  const sortedCards = [...resolved.cards]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((c) => ({
      id: c.id,
      subjectId: c.subjectId || '',
      sectionName: c.sectionName || '',
      q: c.q,
      a: c.a,
      topicId: c.topicId || '',
      sourceMcqDeckId: c.sourceMcqDeckId || '',
      sourceMcqCardId: c.sourceMcqCardId || '',
      learningItemId: c.learningItemId || '',
      box: c.box,
      dueAt: c.dueAt,
      ease: c.ease ?? null,
      reps: c.reps ?? null,
      lapses: c.lapses ?? null,
      intervalDays: c.intervalDays ?? null,
      lastReviewedAt: c.lastReviewedAt ?? null,
    }));

  return computeCanonicalArgsHash('fc_deck_v2', {
    deckKey: resolved.deckKey,
    folderIds,
    cards: sortedCards,
  });
}

/**
 * Full canonical version for an MCQ deck: covers deck metadata, full question/option/answer
 * contents when loaded, and optional `mcqFolders` membership in WorkspaceData.
 */
export function computeMcqDeckVersion(
  deck: QuizDeckSummary | CloudQuizDeck,
  ws?: WorkspaceData
): string {
  const rawCards = Array.isArray((deck as Partial<CloudQuizDeck>).cards)
    ? (deck as CloudQuizDeck).cards
    : [];

  const folderIds = ws
    ? (ws.mcqFolders || [])
        .filter((f) => {
          if ((f.deckIds || []).includes(deck.id)) return true;
          const fSubj = (f.subject || '').trim().toLowerCase();
          const dSubj = (deck.subject || '').trim().toLowerCase();
          const normF = fSubj === 'uncategorized' ? '' : fSubj;
          const normD = dSubj === 'uncategorized' ? '' : dSubj;
          return (
            normF === normD &&
            (f.deckTitles || []).some(
              (t) => (t || '').trim().toLowerCase() === (deck.title || '').trim().toLowerCase()
            )
          );
        })
        .map((f) => f.id)
        .sort()
    : [];

  return computeCanonicalArgsHash('mcq_v2', {
    id: deck.id,
    title: deck.title || '',
    subject: deck.subject || '',
    cardCount: deck.cardCount,
    sections: deck.sections || [],
    updatedAt: String((deck as Partial<CloudQuizDeck>).updatedAt || ''),
    folderIds,
    cards: rawCards.map((c) => {
      const extra = c as typeof c & { explanation?: string; difficulty?: string };
      return {
        id: c.id || '',
        question: c.question,
        options: c.options || [],
        answer: c.answer,
        correctIndex: c.correctIndex ?? -1,
        explanation: extra.explanation || '',
        section: c.section || '',
        difficulty: extra.difficulty || '',
      };
    }),
  });
}

/**
 * Computes a version fingerprint for the destination subject and optional folder
 * of a create/move operation so stale or renamed/deleted destinations trigger a clean conflict.
 */
export function computeDestinationVersion(
  ws: WorkspaceData,
  target: {
    subjectId: string;
    folderId?: string | null;
    folderStore?: 'note' | 'flashcard' | 'mcq';
  }
): string | undefined {
  const normSubj = normalizeHierarchySubjectId(target.subjectId);
  let subjectPart = '__uncategorized__';
  if (normSubj !== '') {
    const subj = (ws.subjects || []).find((s) => s.id === normSubj);
    if (!subj) return undefined;
    subjectPart = computeSubjectVersion(subj);
  }

  let folderPart = 'root';
  if (target.folderId) {
    const store = target.folderStore || 'note';
    if (store === 'note') {
      const f = (ws.noteFolders || []).find(
        (x) => x.id === target.folderId && normalizeHierarchySubjectId(x.subjectId) === normSubj
      );
      if (!f) return undefined;
      folderPart = computeFolderVersion(f, 'note');
    } else if (store === 'flashcard') {
      const f = (ws.deckGroups || []).find(
        (x) => x.id === target.folderId && normalizeHierarchySubjectId(x.subjectId) === normSubj
      );
      if (!f) return undefined;
      folderPart = computeFolderVersion(f, 'flashcard');
    } else {
      const subjName =
        normSubj === ''
          ? ''
          : ((ws.subjects || []).find((s) => s.id === normSubj)?.name || '').trim().toLowerCase();
      const f = (ws.mcqFolders || []).find((x) => {
        if (x.id !== target.folderId) return false;
        const xSubj = (x.subject || '').trim().toLowerCase();
        return (xSubj === 'uncategorized' ? '' : xSubj) === subjName;
      });
      if (!f) return undefined;
      folderPart = computeFolderVersion(f, 'mcq');
    }
  }

  return computeCanonicalArgsHash('dest_v1', {
    subjectId: normSubj,
    subjectPart,
    folderId: target.folderId || '',
    folderStore: target.folderStore || 'note',
    folderPart,
  });
}

/**
 * Full canonical version fingerprint for a specification topic (progress + hierarchy + metadata).
 */
export function computeSpecTopicVersion(topic: StudyTopic): string {
  return computeCanonicalArgsHash('spec_topic_v1', {
    id: topic.id,
    subjectId: topic.subjectId || '',
    parentTopicId: topic.parentTopicId || '',
    name: topic.name,
    subtitle: topic.subtitle || '',
    specCode: topic.specCode || '',
    completed: Boolean(topic.completed),
    confidence: topic.confidence ?? 0,
    taskOnly: Boolean(topic.taskOnly),
    noteOnly: Boolean(topic.noteOnly),
    tags: [...(topic.tags || [])].sort(),
  });
}

/**
 * Full canonical version fingerprint for an individual flashcard including SRS history & MCQ sync lineage.
 */
export function computeFlashcardVersion(card: StudyFlashcard): string {
  return computeCanonicalArgsHash('flashcard_v1', {
    id: card.id,
    subjectId: card.subjectId || '',
    topicId: card.topicId || '',
    sectionName: card.sectionName || '',
    q: card.q,
    a: card.a,
    box: card.box,
    dueAt: card.dueAt,
    lastReviewedAt: card.lastReviewedAt ?? null,
    intervalDays: card.intervalDays ?? null,
    ease: card.ease ?? null,
    lapses: card.lapses ?? null,
    reps: card.reps ?? null,
    flagged: Boolean(card.flagged),
    learningItemId: card.learningItemId || '',
    sourceMcqDeckId: card.sourceMcqDeckId || '',
    sourceMcqCardId: card.sourceMcqCardId || '',
    userEdited: Boolean(card.userEdited),
    sourceDetached: Boolean(card.sourceDetached),
    sourceSyncConflict: Boolean(card.sourceSyncConflict),
  });
}

/**
 * Full canonical version fingerprint for a Planner / Subject task.
 */
export function computeTaskVersion(task: TodoTaskItem): string {
  return computeCanonicalArgsHash('task_v1', {
    id: task.id,
    title: task.title,
    subjectId: task.subjectId || '',
    topicId: task.topicId || '',
    subjectOnly: Boolean(task.subjectOnly),
    dueDate: task.dueDate || '',
    calendarDate:
      task.calendarDate === undefined
        ? '__legacy__'
        : task.calendarDate === null
          ? '__null__'
          : task.calendarDate,
    priority: task.priority,
    done: Boolean(task.done),
    doneAt: task.doneAt || '',
    category: task.category || '',
    starred: Boolean(task.starred),
    addedToday: task.addedToday || '',
    tags: [...(task.tags || [])].sort(),
    estMins: task.estMins ?? null,
    repeat: task.repeat || '',
    steps: (task.steps || []).map((s) => ({ text: s.text, done: Boolean(s.done) })),
    note: task.note || '',
  });
}

/**
 * Full canonical version fingerprint for a Calendar study/busy block.
 */
export function computeCalendarBlockVersion(block: CalendarStudyBlock): string {
  return computeCanonicalArgsHash('cal_block_v1', {
    id: block.id,
    date: block.date,
    startTime: block.startTime,
    durationMins: block.durationMins,
    endTime: block.endTime || '',
    title: block.title,
    subjectId: block.subjectId || '',
    topicId: block.topicId || '',
    groupId: block.groupId || '',
    todoId: block.todoId || '',
    kind: block.kind,
    done: Boolean(block.done),
    manual: Boolean(block.manual),
  });
}

export function computePlannerPrefsVersion(prefs?: PlannerSchedulePrefs): string {
  return computeCanonicalArgsHash('planner_prefs_v1', {
    weekdayStart: prefs?.weekdayStart || '16:30',
    weekendStart: prefs?.weekendStart || '10:00',
    availHours: Array.isArray(prefs?.availHours) ? prefs.availHours : [2, 2, 2, 2, 2, 4, 4],
  });
}

/**
 * Canonical version fingerprint for the Home Dashboard layout.
 */
export function computeHomeLayoutVersion(ws: Pick<WorkspaceData, 'homeLayout' | 'homeLayoutVersion'>): string {
  const layout: HomeWidgetLayoutItem[] = Array.isArray(ws.homeLayout) ? ws.homeLayout : [];
  return computeCanonicalArgsHash('home_layout_v1', {
    version: ws.homeLayoutVersion ?? 0,
    layout: layout.map((w) => ({
      id: w.id,
      cols: w.cols,
      h: w.h ?? null,
    })),
  });
}

/**
 * Canonical version fingerprint for Calendar and Planner view preferences.
 */
export function computeInterfacePrefsVersion(
  ws: Pick<WorkspaceData, 'calendarPrefs' | 'plannerViewPrefs'>
): string {
  const cal: CalendarPreferences = ws.calendarPrefs || {};
  const plan: PlannerPreferences = ws.plannerViewPrefs || {};
  return computeCanonicalArgsHash('interface_prefs_v1', {
    calendarPrefs: {
      defaultView: cal.defaultView ?? null,
      compactLayout: cal.compactLayout ?? null,
      showCompletedTasks: cal.showCompletedTasks ?? null,
    },
    plannerViewPrefs: {
      defaultGroupMode: plan.defaultGroupMode ?? null,
      defaultSortMode: plan.defaultSortMode ?? null,
      compactLayout: plan.compactLayout ?? null,
      showCompletedTasks: plan.showCompletedTasks ?? null,
    },
  });
}
