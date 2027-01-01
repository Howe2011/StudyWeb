import {
  QuizDeckSummary,
  StudyFlashcard,
  StudySubject,
  StudyTopic,
  TodoTaskItem,
  WorkspaceData,
} from '../types';
import {
  isUncategorizedSubjectId,
  UNCATEGORIZED_SUBJECT_ID,
  UNCATEGORIZED_SUBJECT_LABEL,
} from '../features/practice/practiceCatalog';

export { isUncategorizedSubjectId, UNCATEGORIZED_SUBJECT_ID, UNCATEGORIZED_SUBJECT_LABEL };

export const UNCATEGORIZED_SUBJECT_COLOR = '#64748B';

export function normalizeSubjectRef(subjectId?: string | null): string {
  const raw = (subjectId || '').trim();
  if (!raw || raw === 'ALL' || raw === UNCATEGORIZED_SUBJECT_ID) return '';
  return raw;
}

export function normalizeSubjectNameKey(raw?: string | null): string {
  const clean = (raw || '').trim().toLowerCase();
  if (!clean || clean === 'uncategorized') return '';
  return clean;
}

export function makeUncategorizedVirtualSubject(): StudySubject {
  return {
    id: '',
    name: UNCATEGORIZED_SUBJECT_LABEL,
    examBoard: '',
    color: UNCATEGORIZED_SUBJECT_COLOR,
    examDate: '',
    weight: 1,
    createdAt: '',
  };
}

export function getSubjectById(
  workspace: WorkspaceData,
  subjectId?: string | null
): StudySubject | undefined {
  const norm = normalizeSubjectRef(subjectId);
  if (!norm) return undefined;
  return workspace.subjects.find((s) => s.id === norm);
}

export function getVisibleNoteTopics(workspace: WorkspaceData): StudyTopic[] {
  return workspace.topics.filter((t) => !t.taskOnly);
}

export function getSpecTopics(workspace: WorkspaceData, subjectId?: string): StudyTopic[] {
  const filterBySubj = subjectId !== undefined;
  const targetSubjId = filterBySubj ? normalizeSubjectRef(subjectId) : '';
  return workspace.topics.filter((t) => {
    if (t.noteOnly) return false;
    if (!filterBySubj) return true;
    return normalizeSubjectRef(t.subjectId) === targetSubjId;
  });
}

export function getNotesForSubject(
  workspace: WorkspaceData,
  subjectId: string
): StudyTopic[] {
  const targetSubjId = normalizeSubjectRef(subjectId);
  return workspace.topics.filter(
    (t) => !t.taskOnly && normalizeSubjectRef(t.subjectId) === targetSubjId
  );
}

export function hasUncategorizedNotesOrFolders(workspace: WorkspaceData): boolean {
  const hasNotes = workspace.topics.some(
    (t) => !t.taskOnly && !normalizeSubjectRef(t.subjectId)
  );
  if (hasNotes) return true;
  return (workspace.noteFolders || []).some((f) => !normalizeSubjectRef(f.subjectId));
}

export function getFlashcardsForSubject(
  workspace: WorkspaceData,
  subjectId: string
): StudyFlashcard[] {
  const targetSubjId = normalizeSubjectRef(subjectId);
  return workspace.flashcards.filter(
    (c) => normalizeSubjectRef(c.subjectId) === targetSubjId
  );
}

export function getTasksForSubject(
  workspace: WorkspaceData,
  subjectId?: string
): TodoTaskItem[] {
  if (subjectId === undefined) return workspace.todos;
  const targetSubjId = normalizeSubjectRef(subjectId);
  return workspace.todos.filter(
    (td) => normalizeSubjectRef(td.subjectId) === targetSubjId
  );
}

export function getMcqDecksForSubject(
  workspace: WorkspaceData,
  mcqDecks: QuizDeckSummary[],
  subjectId: string
): QuizDeckSummary[] {
  if (isUncategorizedSubjectId(subjectId) || subjectId === '') {
    return mcqDecks.filter((d) => normalizeSubjectNameKey(d.subject) === '');
  }
  let targetNameKey = '';
  if (subjectId.startsWith('__mcq_subj__:')) {
    targetNameKey = normalizeSubjectNameKey(subjectId.slice('__mcq_subj__:'.length));
  } else {
    const subj = getSubjectById(workspace, subjectId);
    targetNameKey = normalizeSubjectNameKey(subj?.name);
  }
  if (!targetNameKey) {
    return mcqDecks.filter((d) => normalizeSubjectNameKey(d.subject) === '');
  }
  return mcqDecks.filter((d) => normalizeSubjectNameKey(d.subject) === targetNameKey);
}

export interface TopicPracticeLinks {
  flashcardDecks: Array<{
    subjectId: string;
    sectionName: string;
    cardCount: number;
    dueCount: number;
  }>;
  mcqDecks: QuizDeckSummary[];
}

export function findPracticeDecksForTopic(
  workspace: WorkspaceData,
  mcqDecks: QuizDeckSummary[],
  topic: StudyTopic,
  nowMs: number = Date.now()
): TopicPracticeLinks {
  const subjId = normalizeSubjectRef(topic.subjectId);
  const topicNameLower = topic.name.trim().toLowerCase();
  const sectionBuckets = new Map<
    string,
    { subjectId: string; sectionName: string; cardCount: number; dueCount: number }
  >();

  for (const card of workspace.flashcards) {
    const cardSubjId = normalizeSubjectRef(card.subjectId);
    const secName = (card.sectionName || 'Core Deck').trim() || 'Core Deck';
    const matchesTopicId = card.topicId === topic.id;
    const matchesTitle =
      cardSubjId === subjId &&
      Boolean(topicNameLower) &&
      secName.toLowerCase() === topicNameLower;
    if (!matchesTopicId && !matchesTitle) continue;

    const bucketKey = `${cardSubjId}:::${secName.toLowerCase()}`;
    const existing = sectionBuckets.get(bucketKey);
    const isDue = card.dueAt <= nowMs ? 1 : 0;
    if (existing) {
      existing.cardCount += 1;
      existing.dueCount += isDue;
    } else {
      sectionBuckets.set(bucketKey, {
        subjectId: cardSubjId,
        sectionName: secName,
        cardCount: 1,
        dueCount: isDue,
      });
    }
  }

  const subj = getSubjectById(workspace, subjId);
  const subjNameKey = normalizeSubjectNameKey(subj?.name);
  const matchedMcqs = mcqDecks.filter((d) => {
    const deckSubjKey = normalizeSubjectNameKey(d.subject);
    if (deckSubjKey !== subjNameKey) return false;
    return Boolean(topicNameLower) && d.title.trim().toLowerCase() === topicNameLower;
  });

  return {
    flashcardDecks: Array.from(sectionBuckets.values()),
    mcqDecks: matchedMcqs,
  };
}

export function resolveSourceNoteForDeck(
  workspace: WorkspaceData,
  params: {
    deckTitle: string;
    subjectId: string;
    flashcards?: StudyFlashcard[];
    explicitTopicId?: string;
  }
): StudyTopic | null {
  const visibleNotes = getVisibleNoteTopics(workspace);
  const byId = new Map(visibleNotes.map((t) => [t.id, t]));

  if (params.explicitTopicId && byId.has(params.explicitTopicId)) {
    return byId.get(params.explicitTopicId) || null;
  }

  if (params.flashcards) {
    for (const card of params.flashcards) {
      if (card.topicId && byId.has(card.topicId)) {
        return byId.get(card.topicId) || null;
      }
    }
  }

  const cleanTitle = params.deckTitle.trim().toLowerCase();
  if (!cleanTitle) return null;
  const targetSubjId = normalizeSubjectRef(params.subjectId);
  return (
    visibleNotes.find(
      (t) =>
        normalizeSubjectRef(t.subjectId) === targetSubjId &&
        t.name.trim().toLowerCase() === cleanTitle
    ) || null
  );
}

export interface SubjectResourceSummary {
  noteCount: number;
  flashcardCount: number;
  dueFlashcardCount: number;
  mcqCount: number;
  openTaskCount: number;
  weakTopicCount: number;
}

export function getSubjectResourceSummary(
  workspace: WorkspaceData,
  mcqDecks: QuizDeckSummary[],
  subjectId: string,
  nowMs: number = Date.now()
): SubjectResourceSummary {
  const notes = getNotesForSubject(workspace, subjectId);
  const cards = getFlashcardsForSubject(workspace, subjectId);
  const mcqs = getMcqDecksForSubject(workspace, mcqDecks, subjectId);
  const tasks = getTasksForSubject(workspace, subjectId).filter((t) => !t.done);
  const weakTopics = getSpecTopics(workspace, subjectId).filter((t) => t.confidence === 1);

  let dueFlashcardCount = 0;
  for (const c of cards) {
    if (c.dueAt <= nowMs) dueFlashcardCount += 1;
  }

  return {
    noteCount: notes.length,
    flashcardCount: cards.length,
    dueFlashcardCount,
    mcqCount: mcqs.length,
    openTaskCount: tasks.length,
    weakTopicCount: weakTopics.length,
  };
}
