import { QUICK_ADD_SUBJECT_CATALOG } from './subjectCatalog';
import {
  createEmptyStructuredNote,
  legacyHtmlToStructuredNote,
  makeNoteId,
} from './noteFormat';
import {
  migrateNoteToV2,
  NOTE_SCHEMA_VERSION,
  structuredNoteToBlocks,
} from './noteSchema';
import {
  DEFAULT_PLANNER_GROUPS,
  isPracticeTitle,
  normalizePlannerGroups,
} from './plannerGroups';
import { deduplicateLinkedCalendarBlocks } from './plannerCalendarSync';
import {
  migrateLegacyHierarchyToFolders,
  sanitizeNoteFolders,
} from './notesExplorer';
import {
  CalendarDefaultView,
  CalendarPreferences,
  CalendarStudyBlock,
  CustomCountdownItem,
  DailyStudyTaskItem,
  DeckFlashcard,
  DeckGroup,
  DeckSection,
  DeckSnapshot,
  DeckSubject,
  DeckTopic,
  HomeWidgetId,
  HomeWidgetLayoutItem,
  HomeWidgetPrefs,
  McqFolderGroup,
  NoteFolder,
  PastPaperScore,
  PlannerDefaultGroupMode,
  PlannerDefaultSortMode,
  PlannerGroupItem,
  PlannerPreferences,
  PlannerSchedulePrefs,
  SharedFlashcardLink,
  StudyFlashcard,
  StudyLogEntry,
  StudySubject,
  StudyTopic,
  TimelineEventItem,
  TodoStepItem,
  TodoTaskItem,
  WorkspaceConflictRecord,
  WorkspaceData,
} from '../types';

export const WORKSPACE_LOCAL_KEY = 'studydeck_workspace_v2';

export const DEFAULT_HOME_WIDGETS: HomeWidgetPrefs = {
  dueCards: true,
  schedule: true,
  timer: true,
  todos: true,
  mastery: true,
};

export const HOME_LAYOUT_VERSION = 2;

export const LEGACY_DEFAULT_HOME_LAYOUT_V1: HomeWidgetLayoutItem[] = [
  { id: 'todayOverview', cols: 12, h: null },
  { id: 'todayTasks', cols: 8, h: null },
  { id: 'timer', cols: 4, h: null },
  { id: 'dueCards', cols: 6, h: null },
  { id: 'todos', cols: 6, h: null },
  { id: 'examCountdowns', cols: 6, h: null },
  { id: 'schedule', cols: 6, h: null },
];

export const DEFAULT_HOME_LAYOUT: HomeWidgetLayoutItem[] = [
  { id: 'todayOverview', cols: 12, h: null },
  { id: 'todayTasks', cols: 7, h: null },
  { id: 'schedule', cols: 5, h: null },
  { id: 'revisionPriorities', cols: 6, h: null },
  { id: 'examCountdowns', cols: 6, h: null },
  { id: 'quickActions', cols: 12, h: null },
];

export const VALID_HOME_WIDGET_IDS = new Set<HomeWidgetId>([
  'todayOverview',
  'todayTasks',
  'dueCards',
  'timer',
  'schedule',
  'todos',
  'mastery',
  'dailyGoal',
  'examCountdowns',
  'scratchpad',
  'flashcardBreakdown',
  'liveQuiz',
  'studyGuide',
  'progOverview',
  'progWeek',
  'progHeatmap',
  'progPace',
  'progTodo',
  'progNumbers',
  'pastPapers',
  'sessionLog',
  'progHours',
  'weakTopics',
  'miniCalendar',
  'fullCalendar',
  'examTimetable',
  'quickNotes',
  'quickFlashcards',
  'subjectBreakdown',
  'topicChecklist',
  'gradeTargetTracker',
  'communityNotes',
  'revisionPriorities',
  'quickActions',
]);

export function isLegacyDefaultHomeLayout(layout: readonly HomeWidgetLayoutItem[]): boolean {
  if (layout.length !== LEGACY_DEFAULT_HOME_LAYOUT_V1.length) return false;
  return LEGACY_DEFAULT_HOME_LAYOUT_V1.every((expected, idx) => {
    const actual = layout[idx];
    return (
      actual.id === expected.id &&
      actual.cols === expected.cols &&
      (actual.h ?? null) === (expected.h ?? null)
    );
  });
}

const VALID_CAL_DEFAULT_VIEWS = new Set<CalendarDefaultView>(['month', 'week', 'day', 'agenda']);
const VALID_PLANNER_GROUP_MODES = new Set<PlannerDefaultGroupMode>(['due', 'cat', 'sub', 'pri', 'none']);
const VALID_PLANNER_SORT_MODES = new Set<PlannerDefaultSortMode>(['due', 'pri', 'new', 'az']);

export function normalizeCalendarPrefs(raw: unknown): CalendarPreferences | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const out: CalendarPreferences = {};
  if (typeof obj.defaultView === 'string' && VALID_CAL_DEFAULT_VIEWS.has(obj.defaultView as CalendarDefaultView)) {
    out.defaultView = obj.defaultView as CalendarDefaultView;
  }
  if (typeof obj.compactLayout === 'boolean') out.compactLayout = obj.compactLayout;
  if (typeof obj.showCompletedTasks === 'boolean') out.showCompletedTasks = obj.showCompletedTasks;
  return Object.keys(out).length > 0 ? out : undefined;
}

export function normalizePlannerViewPrefs(raw: unknown): PlannerPreferences | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const out: PlannerPreferences = {};
  if (
    typeof obj.defaultGroupMode === 'string' &&
    VALID_PLANNER_GROUP_MODES.has(obj.defaultGroupMode as PlannerDefaultGroupMode)
  ) {
    out.defaultGroupMode = obj.defaultGroupMode as PlannerDefaultGroupMode;
  }
  if (
    typeof obj.defaultSortMode === 'string' &&
    VALID_PLANNER_SORT_MODES.has(obj.defaultSortMode as PlannerDefaultSortMode)
  ) {
    out.defaultSortMode = obj.defaultSortMode as PlannerDefaultSortMode;
  }
  if (typeof obj.compactLayout === 'boolean') out.compactLayout = obj.compactLayout;
  if (typeof obj.showCompletedTasks === 'boolean') out.showCompletedTasks = obj.showCompletedTasks;
  return Object.keys(out).length > 0 ? out : undefined;
}

export function homeWidgetsFromLayout(layout: HomeWidgetLayoutItem[]): HomeWidgetPrefs {
  const ids = new Set(layout.map((w) => w.id));
  return {
    dueCards: ids.has('dueCards'),
    schedule: ids.has('schedule'),
    timer: ids.has('timer'),
    todos: ids.has('todos'),
    mastery: ids.has('mastery'),
  };
}

function normalizeHomeLayout(
  rawLayout: unknown,
  legacyPrefs: HomeWidgetPrefs,
  rawLayoutVersion?: unknown
): { layout: HomeWidgetLayoutItem[]; version: number; migratedFromV1: boolean } {
  const parsedVersion = typeof rawLayoutVersion === 'number' && Number.isFinite(rawLayoutVersion)
    ? Math.floor(rawLayoutVersion)
    : 0;

  if (Array.isArray(rawLayout)) {
    const seen = new Set<HomeWidgetId>();
    const out: HomeWidgetLayoutItem[] = [];
    for (const item of rawLayout) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as { id?: unknown; cols?: unknown; h?: unknown };
      const id = String(obj.id || '') as HomeWidgetId;
      if (!VALID_HOME_WIDGET_IDS.has(id) || seen.has(id)) continue;
      seen.add(id);
      const rawCols = Number(obj.cols);
      const cols = Number.isFinite(rawCols)
        ? Math.max(3, Math.min(12, Math.round(rawCols)))
        : 6;
      const rawH = obj.h === null || obj.h === undefined ? null : Number(obj.h);
      const h =
        rawH !== null && Number.isFinite(rawH) && rawH > 0
          ? Math.max(180, Math.min(1100, Math.round(rawH)))
          : null;
      out.push({ id, cols, h });
    }
    // Migrate ONLY demonstrably unmodified v1 default layouts; keep ALL customised layouts intact
    if (parsedVersion < HOME_LAYOUT_VERSION && isLegacyDefaultHomeLayout(out)) {
      return {
        layout: DEFAULT_HOME_LAYOUT.map((w) => ({ ...w })),
        version: HOME_LAYOUT_VERSION,
        migratedFromV1: true,
      };
    }
    return {
      layout: out,
      version: Math.max(parsedVersion, HOME_LAYOUT_VERSION),
      migratedFromV1: false,
    };
  }

  return {
    layout: DEFAULT_HOME_LAYOUT.filter((w) => {
      if (w.id in legacyPrefs) {
        return legacyPrefs[w.id as keyof HomeWidgetPrefs] !== false;
      }
      return true;
    }).map((w) => ({ ...w })),
    version: HOME_LAYOUT_VERSION,
    migratedFromV1: false,
  };
}

export const DEFAULT_PLANNER_PREFS: PlannerSchedulePrefs = {
  weekdayStart: '16:30',
  weekendStart: '09:30',
  availHours: [2, 2, 2, 2, 2, 3, 3],
};

export function createEmptyWorkspace(): WorkspaceData {
  return {
    version: 2,
    subjects: [],
    topics: [],
    noteFolders: [],
    flashcards: [],
    deckGroups: [],
    mcqSubjects: [],
    mcqFolders: [],
    mcqFoldersInitialized: true,
    sharedFlashcardRefs: [],
    todos: [],
    plannerGroups: DEFAULT_PLANNER_GROUPS.map((g) => ({ ...g })),
    calendarBlocks: [],
    plannerPrefs: {
      ...DEFAULT_PLANNER_PREFS,
      availHours: [...DEFAULT_PLANNER_PREFS.availHours],
    },
    studyMinutesLogged: 0,
    studyStreakDays: 0,
    lastStudyDate: '',
    dailyGoalMinutes: 60,
    scratchpad: '',
    studyLog: [],
    paperScores: [],
    customCountdowns: [],
    homeWidgets: { ...DEFAULT_HOME_WIDGETS },
    homeLayout: DEFAULT_HOME_LAYOUT.map((w) => ({ ...w })),
    homeLayoutVersion: HOME_LAYOUT_VERSION,
    updatedAt: new Date().toISOString(),
  };
}

export function makeId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export function getLocalWorkspaceStorageKey(uid?: string | null): string {
  return uid ? `${WORKSPACE_LOCAL_KEY}:${uid}` : WORKSPACE_LOCAL_KEY;
}

export function sanitizeTopicParents(topics: StudyTopic[]): StudyTopic[] {
  const byId = new Map(topics.map((t) => [t.id, t]));
  return topics.map((t) => {
    const pid = typeof t.parentTopicId === 'string' ? t.parentTopicId.trim() : '';
    if (!pid || pid === t.id) {
      if (t.parentTopicId !== undefined) {
        const { parentTopicId: _drop, ...rest } = t;
        return rest;
      }
      return t;
    }

    const parent = byId.get(pid);
    if (!parent || parent.subjectId !== t.subjectId) {
      const { parentTopicId: _drop, ...rest } = t;
      return rest;
    }

    // Cycle check walking up ancestors
    const seen = new Set<string>([t.id]);
    let cur: StudyTopic | undefined = parent;
    let hasCycle = false;
    while (cur) {
      if (seen.has(cur.id)) {
        hasCycle = true;
        break;
      }
      seen.add(cur.id);
      if (!cur.parentTopicId) break;
      const nextParent = byId.get(cur.parentTopicId);
      if (!nextParent || nextParent.subjectId !== t.subjectId) break;
      cur = nextParent;
    }

    if (hasCycle) {
      const { parentTopicId: _drop, ...rest } = t;
      return rest;
    }

    return pid === t.parentTopicId ? t : { ...t, parentTopicId: pid };
  });
}

export interface TopicTreeNode {
  topic: StudyTopic;
  depth: number;
  parentTopic: StudyTopic | null;
  childCount: number;
  ancestors: StudyTopic[];
}

export function buildTopicTreeList(subjectTopics: StudyTopic[]): TopicTreeNode[] {
  const safeTopics = sanitizeTopicParents(subjectTopics);
  const byId = new Map(safeTopics.map((t) => [t.id, t]));
  const childrenMap = new Map<string, StudyTopic[]>();

  for (const t of safeTopics) {
    const key = t.parentTopicId && byId.has(t.parentTopicId) ? t.parentTopicId : '__root__';
    const list = childrenMap.get(key) || [];
    list.push(t);
    childrenMap.set(key, list);
  }

  const out: TopicTreeNode[] = [];
  const walk = (parentId: string, depth: number, ancestors: StudyTopic[]) => {
    const list = childrenMap.get(parentId) || [];
    for (const topic of list) {
      const children = childrenMap.get(topic.id) || [];
      out.push({
        topic,
        depth,
        parentTopic: ancestors.length > 0 ? ancestors[ancestors.length - 1] : null,
        childCount: children.length,
        ancestors,
      });
      if (children.length > 0) {
        walk(topic.id, depth + 1, [...ancestors, topic]);
      }
    }
  };

  walk('__root__', 0, []);
  return out;
}

export function getTopicDescendantIds(topics: StudyTopic[], rootTopicId: string): Set<string> {
  const childrenMap = new Map<string, string[]>();
  for (const t of topics) {
    if (!t.parentTopicId) continue;
    const list = childrenMap.get(t.parentTopicId) || [];
    list.push(t.id);
    childrenMap.set(t.parentTopicId, list);
  }
  const descendants = new Set<string>();
  const stack = [...(childrenMap.get(rootTopicId) || [])];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (descendants.has(id) || id === rootTopicId) continue;
    descendants.add(id);
    for (const childId of childrenMap.get(id) || []) {
      stack.push(childId);
    }
  }
  return descendants;
}

export function deleteTopicsPromotingChildren(
  topics: StudyTopic[],
  topicIdsToDelete: Set<string>
): StudyTopic[] {
  if (topicIdsToDelete.size === 0) return topics;
  const byId = new Map(topics.map((t) => [t.id, t]));
  const hasAny = Array.from(topicIdsToDelete).some((id) => byId.has(id));
  if (!hasAny) return topics;

  const findSurvivingParent = (startParentId?: string): string | undefined => {
    let cur = startParentId;
    const seen = new Set<string>();
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      if (!topicIdsToDelete.has(cur)) {
        return byId.has(cur) ? cur : undefined;
      }
      cur = byId.get(cur)?.parentTopicId;
    }
    return undefined;
  };

  return sanitizeTopicParents(
    topics
      .filter((t) => !topicIdsToDelete.has(t.id))
      .map((t) => {
        if (!t.parentTopicId || !topicIdsToDelete.has(t.parentTopicId)) return t;
        const promotedParentId = findSurvivingParent(t.parentTopicId);
        if (promotedParentId) {
          return { ...t, parentTopicId: promotedParentId };
        }
        const { parentTopicId: _drop, ...rest } = t;
        return rest;
      })
  );
}

export function deleteTopicPromotingChildren(
  topics: StudyTopic[],
  topicIdToDelete: string
): StudyTopic[] {
  return deleteTopicsPromotingChildren(topics, new Set([topicIdToDelete]));
}

export type TopicDropPosition = 'before' | 'after' | 'inside' | 'root-end';

export function moveTopicInList(
  allTopics: StudyTopic[],
  subjectId: string,
  draggedId: string,
  targetId: string | null,
  position: TopicDropPosition
): StudyTopic[] {
  const subjectTopics = allTopics.filter((t) => t.subjectId === subjectId);
  const otherTopics = allTopics.filter((t) => t.subjectId !== subjectId);
  const dragged = subjectTopics.find((t) => t.id === draggedId);
  if (!dragged) return allTopics;

  if (targetId === draggedId) return allTopics;
  const descendants = getTopicDescendantIds(subjectTopics, draggedId);
  if (targetId && descendants.has(targetId)) return allTopics;

  const subtreeIds = new Set<string>([draggedId, ...descendants]);
  const fullOrdered = buildTopicTreeList(subjectTopics).map((n) => n.topic);
  const orderedDescendants = fullOrdered.filter((t) => descendants.has(t.id));
  const orderedWithout = buildTopicTreeList(
    subjectTopics.filter((t) => !subtreeIds.has(t.id))
  ).map((n) => n.topic);

  if (position === 'root-end' || !targetId) {
    const { parentTopicId: _drop, ...asRoot } = dragged;
    return sanitizeTopicParents([...otherTopics, ...orderedWithout, asRoot, ...orderedDescendants]);
  }

  const target = orderedWithout.find((t) => t.id === targetId);
  if (!target) return allTopics;

  const nextParentId =
    position === 'inside' ? target.id : target.parentTopicId || undefined;

  const updatedDragged: StudyTopic = nextParentId
    ? { ...dragged, parentTopicId: nextParentId }
    : (() => {
        const { parentTopicId: _drop, ...rest } = dragged;
        return rest;
      })();

  const targetIdx = orderedWithout.findIndex((t) => t.id === targetId);
  if (targetIdx < 0) return allTopics;

  let insertAt = targetIdx;
  if (position === 'after' || position === 'inside') {
    const targetDesc = getTopicDescendantIds(orderedWithout, targetId);
    insertAt = targetIdx + 1;
    while (
      insertAt < orderedWithout.length &&
      targetDesc.has(orderedWithout[insertAt].id)
    ) {
      insertAt += 1;
    }
  }

  const nextSubjectTopics = [...orderedWithout];
  nextSubjectTopics.splice(insertAt, 0, updatedDragged, ...orderedDescendants);

  return sanitizeTopicParents([...otherTopics, ...nextSubjectTopics]);
}

/**
 * Moves multiple selected topics under `targetParentId` (or to top-level when null).
 * Preserves relative order and keeps internal parent-child structure intact when a
 * parent and its descendants are both selected.
 */
export function moveTopicsToParent(
  allTopics: StudyTopic[],
  subjectId: string,
  topicIds: Set<string>,
  targetParentId: string | null
): StudyTopic[] {
  if (topicIds.size === 0) return allTopics;
  const subjectTopics = allTopics.filter((t) => t.subjectId === subjectId);
  const byId = new Map(subjectTopics.map((t) => [t.id, t]));

  const validSelected = new Set(Array.from(topicIds).filter((id) => byId.has(id)));
  if (validSelected.size === 0) return allTopics;
  if (targetParentId && !byId.has(targetParentId)) return allTopics;

  // Keep only top-most selected roots so selected children stay nested under their selected parent
  const selectedRoots = buildTopicTreeList(subjectTopics)
    .map((n) => n.topic.id)
    .filter((id) => {
      if (!validSelected.has(id)) return false;
      let cur = byId.get(id)?.parentTopicId;
      const seen = new Set<string>([id]);
      while (cur && !seen.has(cur)) {
        seen.add(cur);
        if (validSelected.has(cur)) return false;
        cur = byId.get(cur)?.parentTopicId;
      }
      return true;
    });

  if (selectedRoots.length === 0) return allTopics;

  let next = allTopics;
  for (const rootId of selectedRoots) {
    if (targetParentId) {
      if (rootId === targetParentId) continue;
      const curSubject = next.filter((t) => t.subjectId === subjectId);
      if (getTopicDescendantIds(curSubject, rootId).has(targetParentId)) continue;
      next = moveTopicInList(next, subjectId, rootId, targetParentId, 'inside');
    } else {
      next = moveTopicInList(next, subjectId, rootId, null, 'root-end');
    }
  }
  return next;
}

export function getEffectiveNoteParentId(topic: StudyTopic): string | undefined {
  if (topic.noteParentTopicId !== undefined) {
    const trimmed = topic.noteParentTopicId.trim();
    return trimmed ? trimmed : undefined;
  }
  const trimmed = typeof topic.parentTopicId === 'string' ? topic.parentTopicId.trim() : '';
  return trimmed ? trimmed : undefined;
}

/**
 * Returns a topic list sorted by independent Study Notes order (`noteOrder`, falling
 * back to original array order) with `parentTopicId` projected to `getEffectiveNoteParentId`.
 */
export function getOrderedNoteTopics(subjectNoteTopics: StudyTopic[]): StudyTopic[] {
  return subjectNoteTopics
    .map((topic, index) => ({ topic, index }))
    .sort((a, b) => {
      const ao = typeof a.topic.noteOrder === 'number' && Number.isFinite(a.topic.noteOrder) ? a.topic.noteOrder : null;
      const bo = typeof b.topic.noteOrder === 'number' && Number.isFinite(b.topic.noteOrder) ? b.topic.noteOrder : null;
      if (ao !== null && bo !== null && ao !== bo) return ao - bo;
      if (ao !== null && bo === null) return -1;
      if (ao === null && bo !== null) return 1;
      return a.index - b.index;
    })
    .map(({ topic }) => {
      const effParent = getEffectiveNoteParentId(topic);
      if (effParent) {
        return topic.parentTopicId === effParent ? topic : { ...topic, parentTopicId: effParent };
      }
      if (topic.parentTopicId !== undefined) {
        const { parentTopicId: _drop, ...rest } = topic;
        return rest;
      }
      return topic;
    });
}

/**
 * Pins `noteOrder` and `noteParentTopicId` for all non-spec-only topics in a subject
 * so subsequent ordering/hierarchy changes in Subjects never shift Study Notes.
 */
export function snapshotSubjectNoteLayout(
  allTopics: StudyTopic[],
  subjectId: string
): StudyTopic[] {
  const candidates = allTopics.filter((t) => t.subjectId === subjectId && !t.taskOnly);
  if (candidates.length === 0) return allTopics;
  const needsSnapshot = candidates.some(
    (t) => t.noteOrder === undefined || t.noteParentTopicId === undefined
  );
  if (!needsSnapshot) return allTopics;

  const ordered = getOrderedNoteTopics(candidates);
  const metaById = new Map<string, { noteOrder: number; noteParentTopicId: string }>();
  ordered.forEach((t, idx) => {
    metaById.set(t.id, {
      noteOrder: idx,
      noteParentTopicId: t.parentTopicId || '',
    });
  });

  return allTopics.map((t) => {
    const meta = metaById.get(t.id);
    if (!meta) return t;
    if (t.noteOrder === meta.noteOrder && t.noteParentTopicId === meta.noteParentTopicId) return t;
    return {
      ...t,
      noteOrder: meta.noteOrder,
      noteParentTopicId: meta.noteParentTopicId,
    };
  });
}

/**
 * Reorders or re-parents a note (and its full subtree) strictly inside Study Notes.
 * Never alters `allTopics` array order or `parentTopicId` of legacy shared spec topics.
 */
export function moveNoteTopicInWorkspace(
  allTopics: StudyTopic[],
  subjectId: string,
  draggedId: string,
  targetId: string | null,
  position: TopicDropPosition
): StudyTopic[] {
  const candidates = allTopics.filter((t) => t.subjectId === subjectId && !t.taskOnly);
  if (!candidates.some((t) => t.id === draggedId)) return allTopics;

  const projected = getOrderedNoteTopics(candidates);
  const movedProjected = moveTopicInList(projected, subjectId, draggedId, targetId, position);
  if (movedProjected === projected) return allTopics;

  const finalOrder = buildTopicTreeList(movedProjected).map((n) => n.topic);
  const updateById = new Map<string, { noteOrder: number; noteParentTopicId: string }>();
  finalOrder.forEach((t, idx) => {
    updateById.set(t.id, {
      noteOrder: idx,
      noteParentTopicId: t.parentTopicId || '',
    });
  });

  return allTopics.map((t) => {
    const upd = updateById.get(t.id);
    if (!upd) return t;
    if (t.noteOnly) {
      if (upd.noteParentTopicId) {
        return {
          ...t,
          parentTopicId: upd.noteParentTopicId,
          noteParentTopicId: upd.noteParentTopicId,
          noteOrder: upd.noteOrder,
        };
      }
      const { parentTopicId: _drop, ...rest } = t;
      return {
        ...rest,
        noteParentTopicId: '',
        noteOrder: upd.noteOrder,
      };
    }
    return {
      ...t,
      noteParentTopicId: upd.noteParentTopicId,
      noteOrder: upd.noteOrder,
    };
  });
}

/**
 * Deletes a note from Study Notes while keeping legacy shared spec topics intact and
 * promoting note-side children via `noteParentTopicId` without altering Subjects hierarchy.
 */
export function deleteNoteTopicInWorkspace(
  allTopics: StudyTopic[],
  subjectId: string,
  topicId: string,
  emptyNote: StudyTopic['notes']
): { topics: StudyTopic[]; permanentlyDeleted: boolean } {
  const target = allTopics.find((t) => t.id === topicId && t.subjectId === subjectId);
  if (!target) return { topics: allTopics, permanentlyDeleted: false };

  const candidates = allTopics.filter((t) => t.subjectId === subjectId && !t.taskOnly);
  const projected = getOrderedNoteTopics(candidates);
  const remainingProjected = deleteTopicsPromotingChildren(projected, new Set([topicId]));
  const finalOrder = buildTopicTreeList(remainingProjected).map((n) => n.topic);
  const updateById = new Map<string, { noteOrder: number; noteParentTopicId: string }>();
  finalOrder.forEach((t, idx) => {
    updateById.set(t.id, {
      noteOrder: idx,
      noteParentTopicId: t.parentTopicId || '',
    });
  });

  const permanentlyDeleted = Boolean(target.noteOnly);
  const nextTopics: StudyTopic[] = [];
  for (const t of allTopics) {
    if (t.id === topicId) {
      if (!permanentlyDeleted) {
        const { noteParentTopicId: _np, noteOrder: _no, ...rest } = t;
        nextTopics.push({
          ...rest,
          taskOnly: true,
          notes: emptyNote,
          timelineEvents: undefined,
          sharedRef: undefined,
        });
      }
      continue;
    }
    const upd = updateById.get(t.id);
    if (!upd) {
      nextTopics.push(t);
      continue;
    }
    if (t.noteOnly) {
      if (upd.noteParentTopicId) {
        nextTopics.push({
          ...t,
          parentTopicId: upd.noteParentTopicId,
          noteParentTopicId: upd.noteParentTopicId,
          noteOrder: upd.noteOrder,
        });
      } else {
        const { parentTopicId: _drop, ...rest } = t;
        nextTopics.push({
          ...rest,
          noteParentTopicId: '',
          noteOrder: upd.noteOrder,
        });
      }
    } else {
      nextTopics.push({
        ...t,
        noteParentTopicId: upd.noteParentTopicId,
        noteOrder: upd.noteOrder,
      });
    }
  }
  return { topics: nextTopics, permanentlyDeleted };
}

export function normalizeWorkspace(raw: unknown): WorkspaceData {
  const empty = createEmptyWorkspace();
  if (!raw || typeof raw !== 'object') return empty;
  const r = raw as Partial<WorkspaceData>;
  const rawPrefs = r.plannerPrefs;
  const availHours =
    rawPrefs && Array.isArray(rawPrefs.availHours) && rawPrefs.availHours.length === 7
      ? rawPrefs.availHours.map((n) => Math.max(0, Math.min(12, Number(n) || 0)))
      : [...DEFAULT_PLANNER_PREFS.availHours];
  const mergedLegacyWidgets: HomeWidgetPrefs = {
    ...DEFAULT_HOME_WIDGETS,
    ...(r.homeWidgets && typeof r.homeWidgets === 'object' ? r.homeWidgets : {}),
  };
  const normalizedLayoutResult = normalizeHomeLayout(
    r.homeLayout,
    mergedLegacyWidgets,
    r.homeLayoutVersion
  );
  const homeLayout = normalizedLayoutResult.layout;
  const homeLayoutVersion = normalizedLayoutResult.version;
  const calendarPrefs = normalizeCalendarPrefs(r.calendarPrefs);
  const plannerViewPrefs = normalizePlannerViewPrefs(r.plannerViewPrefs);
  const normalizedSubjects = Array.isArray(r.subjects) ? r.subjects : [];
  const normalizedDeckGroups: DeckGroup[] = Array.isArray(r.deckGroups)
    ? r.deckGroups.map((g: any) => ({
        id: String(g.id || makeId('dg')),
        name: String(g.name || 'Untitled Group'),
        subjectId: String(g.subjectId || ''),
        sectionNames: Array.isArray(g.sectionNames) ? g.sectionNames.map(String) : [],
        linkedTopicIds: Array.isArray(g.linkedTopicIds)
          ? Array.from(new Set(g.linkedTopicIds.map(String).filter(Boolean)))
          : undefined,
        createdAt: String(g.createdAt || new Date().toISOString()),
      }))
    : [];

  const dedupeTitles = (list: string[]): string[] => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const rawTitle of list) {
      const clean = String(rawTitle || '').trim();
      if (!clean) continue;
      const key = clean.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(clean);
    }
    return out;
  };

  const normalizedMcqFolders: McqFolderGroup[] = Array.isArray(r.mcqFolders)
    ? r.mcqFolders.map((f: any) => {
        const titles = Array.isArray(f.deckTitles) ? dedupeTitles(f.deckTitles) : [];
        return {
          id: String(f.id || makeId('mcqf')),
          name: String(f.name || 'Untitled Folder').trim() || 'Untitled Folder',
          subject: String(f.subject || 'General').trim() || 'General',
          deckIds: Array.isArray(f.deckIds)
            ? Array.from(new Set(f.deckIds.map(String).filter(Boolean)))
            : [],
          ...(titles.length > 0 ? { deckTitles: titles } : {}),
          createdAt: String(f.createdAt || new Date().toISOString()),
        };
      })
    : [];

  // One-time deterministic snapshot of legacy deckGroups into mcqFolders so MCQ/Practice
  // keeps its existing folder layout on upgrade without ever sharing hierarchy with Flashcards again.
  if (r.mcqFoldersInitialized !== true && normalizedDeckGroups.length > 0) {
    const subjNameById = new Map(
      normalizedSubjects.map((s) => [s.id, (s.name || 'General').trim() || 'General'])
    );
    const normPath = (rawName: string) =>
      rawName
        .split(/\s*\/\s*/)
        .map((seg) => seg.trim())
        .filter(Boolean)
        .join(' / ');
    for (const g of normalizedDeckGroups) {
      const subjName = subjNameById.get(g.subjectId);
      if (!subjName) continue;
      const folderName = normPath(g.name) || g.name.trim();
      if (!folderName) continue;
      const existing = normalizedMcqFolders.find(
        (f) =>
          f.subject.trim().toLowerCase() === subjName.toLowerCase() &&
          normPath(f.name).toLowerCase() === folderName.toLowerCase()
      );
      if (existing) {
        const merged = dedupeTitles([...(existing.deckTitles || []), ...g.sectionNames]);
        if (merged.length > 0) existing.deckTitles = merged;
      } else {
        const titles = dedupeTitles(g.sectionNames);
        normalizedMcqFolders.push({
          id: `mcqf_mig_${g.id}`,
          name: folderName,
          subject: subjName,
          deckIds: [],
          ...(titles.length > 0 ? { deckTitles: titles } : {}),
          createdAt: g.createdAt,
        });
      }
    }
  }

  const rawSubjectIds = new Set(normalizedSubjects.map((s) => s.id));
  const rawTopics = sanitizeTopicParents(Array.isArray(r.topics) ? r.topics : []).map((t) => {
    const mig = migrateNoteToV2(t.notes, { preserveUpdatedAt: true });
    if (mig.status === 'failed') {
      console.warn(`Note migration skipped for "${t.name}" (${t.id}):`, mig.warnings.join('; '));
      return t;
    }
    return mig.changed ? { ...t, notes: mig.note } : t;
  });
  const rawFolders: NoteFolder[] = Array.isArray(r.noteFolders) ? r.noteFolders : [];
  const folderMigration = migrateLegacyHierarchyToFolders(
    rawTopics,
    sanitizeNoteFolders(rawFolders, rawSubjectIds.size > 0 ? rawSubjectIds : undefined)
  );
  const validFolderIds = new Set(folderMigration.folders.map((f) => f.id));
  const normalizedTopics = folderMigration.topics.map((t) => {
    if (t.noteFolderId && !validFolderIds.has(t.noteFolderId)) {
      return { ...t, noteFolderId: '' };
    }
    return t;
  });

  return {
    version: 2,
    subjects: normalizedSubjects,
    topics: normalizedTopics,
    noteFolders: folderMigration.folders,
    flashcards: Array.isArray(r.flashcards)
      ? r.flashcards.map((fc) => {
          const cleanTopicId =
            typeof fc.topicId === 'string' && fc.topicId.trim() ? fc.topicId.trim() : undefined;
          return {
            ...fc,
            topicId: cleanTopicId,
          };
        })
      : [],
    deckGroups: normalizedDeckGroups,
    mcqSubjects: Array.isArray(r.mcqSubjects)
      ? Array.from(
          new Set(
            r.mcqSubjects
              .map((s) => String(s || '').trim())
              .filter(Boolean)
          )
        )
      : [],
    mcqFolders: normalizedMcqFolders,
    mcqFoldersInitialized: true,
    sharedFlashcardRefs: Array.isArray(r.sharedFlashcardRefs)
      ? r.sharedFlashcardRefs
          .filter((x: unknown): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
          .map((x): SharedFlashcardLink => ({
            shareId: String(x.shareId || ''),
            shareCode: String(x.shareCode || ''),
            subjectId: String(x.subjectId || ''),
            scopeKey: String(x.scopeKey || ''),
            title: String(x.title || ''),
            visibility: x.visibility === 'unlisted' ? 'unlisted' : 'public',
            lastPublishedAt: String(x.lastPublishedAt || new Date().toISOString()),
            ...(Array.isArray(x.sectionNames)
              ? { sectionNames: x.sectionNames.map(String).filter(Boolean) }
              : {}),
            ...(Array.isArray(x.topicIds)
              ? { topicIds: x.topicIds.map(String).filter(Boolean) }
              : {}),
          }))
          .filter((x) => Boolean(x.shareId && x.shareCode && x.scopeKey))
      : [],
    todos: Array.isArray(r.todos) ? r.todos : [],
    plannerGroups: normalizePlannerGroups(r.plannerGroups),
    calendarBlocks: Array.isArray(r.calendarBlocks)
      ? deduplicateLinkedCalendarBlocks(r.calendarBlocks)
      : [],
    plannerPrefs: {
      weekdayStart:
        rawPrefs && typeof rawPrefs.weekdayStart === 'string' && rawPrefs.weekdayStart
          ? rawPrefs.weekdayStart
          : DEFAULT_PLANNER_PREFS.weekdayStart,
      weekendStart:
        rawPrefs && typeof rawPrefs.weekendStart === 'string' && rawPrefs.weekendStart
          ? rawPrefs.weekendStart
          : DEFAULT_PLANNER_PREFS.weekendStart,
      availHours,
    },
    studyMinutesLogged: Number(r.studyMinutesLogged) || 0,
    studyStreakDays: Number(r.studyStreakDays) || 0,
    lastStudyDate: typeof r.lastStudyDate === 'string' ? r.lastStudyDate : '',
    dailyGoalMinutes: Math.max(15, Math.min(480, Number(r.dailyGoalMinutes) || 60)),
    scratchpad: typeof r.scratchpad === 'string' ? r.scratchpad : '',
    studyLog: Array.isArray(r.studyLog) ? r.studyLog : [],
    paperScores: Array.isArray(r.paperScores) ? r.paperScores : [],
    customCountdowns: Array.isArray(r.customCountdowns) ? r.customCountdowns : [],
    dailyStudyTasks:
      r.dailyStudyTasks &&
      typeof r.dailyStudyTasks === 'object' &&
      typeof r.dailyStudyTasks.date === 'string' &&
      Array.isArray(r.dailyStudyTasks.items)
        ? r.dailyStudyTasks
        : undefined,
    homeWidgets: Array.isArray(r.homeLayout)
      ? homeWidgetsFromLayout(homeLayout)
      : mergedLegacyWidgets,
    homeLayout,
    homeLayoutVersion,
    ...(calendarPrefs ? { calendarPrefs } : {}),
    ...(plannerViewPrefs ? { plannerViewPrefs } : {}),
    ...(normalizeTombstoneMap(r.deletedIds) ? { deletedIds: normalizeTombstoneMap(r.deletedIds) } : {}),
    updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt : new Date().toISOString(),
  };
}

export function loadWorkspaceFromLocal(uid?: string | null): WorkspaceData | null {
  try {
    const raw = localStorage.getItem(getLocalWorkspaceStorageKey(uid));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object' && (parsed as { version?: number }).version === 2) {
      return normalizeWorkspace(parsed);
    }
  } catch {
    // ignore corrupt storage
  }
  return null;
}

export function saveWorkspaceToLocal(workspace: WorkspaceData, uid?: string | null): void {
  const key = getLocalWorkspaceStorageKey(uid);
  try {
    localStorage.setItem(key, JSON.stringify({ ...workspace, version: 2 }));
  } catch {
    try {
      const slimmed: WorkspaceData = {
        ...workspace,
        topics: workspace.topics.map((t) =>
          t.notes.originalHtml || t.notes.legacyHtml
            ? {
                ...t,
                notes: {
                  ...t.notes,
                  originalHtml: undefined,
                  legacyHtml: undefined,
                },
              }
            : t
        ),
      };
      localStorage.setItem(key, JSON.stringify({ ...slimmed, version: 2 }));
    } catch {
      // ignore if still over quota
    }
  }
}

export function clearWorkspaceLocal(uid?: string | null): void {
  try {
    localStorage.removeItem(getLocalWorkspaceStorageKey(uid));
  } catch {
    // ignore
  }
}

const LEGACY_SUBJECT_LABELS: Record<
  string,
  { name: string; color: string; hasTimeline?: boolean; topicTitle?: string }
> = {
  h: { name: 'History', color: '#A8750C', hasTimeline: true },
  g: { name: 'Geography', color: '#4D6B2A' },
  weimar: { name: 'History', color: '#A8750C', hasTimeline: true, topicTitle: 'Weimar & Nazi Germany (1918–1939)' },
  germany: { name: 'History', color: '#A8750C', hasTimeline: true, topicTitle: 'Weimar & Nazi Germany (1918–1939)' },
  usa: { name: 'History', color: '#A8750C', hasTimeline: true, topicTitle: 'USA 1919–1941' },
  mideast: { name: 'History', color: '#A8750C', hasTimeline: true, topicTitle: 'Middle East Conflict' },
  mideast2: { name: 'History', color: '#A8750C', hasTimeline: true, topicTitle: 'Middle East (1956–2005)' },
  geo1: { name: 'Geography', color: '#4D6B2A', topicTitle: '1. Rivers & Drainage Basins' },
  geo2: { name: 'Geography', color: '#4D6B2A', topicTitle: '2. Coasts & Marine Ecosystems' },
  geo4: { name: 'Geography', color: '#4D6B2A', topicTitle: '4. Tectonic Hazards' },
  geo6: { name: 'Geography', color: '#4D6B2A', topicTitle: '6. Population & Migration' },
  geo7: { name: 'Geography', color: '#4D6B2A', topicTitle: '7. Urbanisation & Cities' },
  geo8: { name: 'Geography', color: '#4D6B2A', topicTitle: '8. Development & Aid' },
};

const LEGACY_SECTION_ROUTE: Record<
  string,
  { subject: string; topicKey: string; sectionLabel: string }
> = {
  boom: { subject: 'History', topicKey: 'usa', sectionLabel: 'USA 1920s Boom' },
  intol: { subject: 'History', topicKey: 'usa', sectionLabel: 'USA Intolerance & KKK' },
  proh: { subject: 'History', topicKey: 'usa', sectionLabel: 'Prohibition & Gangsters' },
  crash: { subject: 'History', topicKey: 'usa', sectionLabel: 'Wall Street Crash' },
  newdeal: { subject: 'History', topicKey: 'usa', sectionLabel: 'New Deal' },
  opp: { subject: 'History', topicKey: 'usa', sectionLabel: 'Opposition to New Deal' },
  limits: { subject: 'History', topicKey: 'usa', sectionLabel: 'Limits of New Deal' },
  g1: { subject: 'History', topicKey: 'germany', sectionLabel: 'Weimar Republic 1918–23' },
  g2: { subject: 'History', topicKey: 'germany', sectionLabel: 'Stresemann Era 1924–29' },
  g3: { subject: 'History', topicKey: 'germany', sectionLabel: 'Rise of the Nazis' },
  g4: { subject: 'History', topicKey: 'germany', sectionLabel: 'Hitler Consolidates Power' },
  g5: { subject: 'History', topicKey: 'germany', sectionLabel: 'Police State & Control' },
  g6: { subject: 'History', topicKey: 'germany', sectionLabel: 'Nazi Economy & Life' },
  e1: { subject: 'History', topicKey: 'mideast', sectionLabel: 'Palestine & 1948 War' },
  e2: { subject: 'History', topicKey: 'mideast', sectionLabel: 'Creation of Israel' },
  e3: { subject: 'History', topicKey: 'mideast', sectionLabel: 'Arab-Israeli Conflicts' },
  geo1a: { subject: 'Geography', topicKey: 'geo1', sectionLabel: 'Belgian Floods 2021' },
  geo1b: { subject: 'Geography', topicKey: 'geo1', sectionLabel: 'Three Gorges Dam' },
  geo2a: { subject: 'Geography', topicKey: 'geo2', sectionLabel: 'Mappleton Coast' },
  geo2b: { subject: 'Geography', topicKey: 'geo2', sectionLabel: 'Gardens of the Queen' },
  geo4a: { subject: 'Geography', topicKey: 'geo4', sectionLabel: 'Sulawesi Earthquake 2018' },
  geo4b: { subject: 'Geography', topicKey: 'geo4', sectionLabel: 'Grindavík Eruption 2023–25' },
  geo6a: { subject: 'Geography', topicKey: 'geo6', sectionLabel: 'Japan Ageing Population' },
  geo6b: { subject: 'Geography', topicKey: 'geo6', sectionLabel: 'Morocco–Spain Migration' },
  geo7a: { subject: 'Geography', topicKey: 'geo7', sectionLabel: 'Nairobi Urban Growth' },
  geo8a: { subject: 'Geography', topicKey: 'geo8', sectionLabel: 'Honduras Development' },
};

function findOrAddSubject(
  ws: WorkspaceData,
  name: string,
  opts?: { color?: string; examDate?: string; weight?: 1 | 2 | 3; examBoard?: string; hasTimeline?: boolean }
): StudySubject {
  const cleanName = (name || 'General').trim();
  const existing = ws.subjects.find(
    (s) => s.name.toLowerCase() === cleanName.toLowerCase()
  );
  if (existing) {
    if (opts?.examDate && !existing.examDate) existing.examDate = opts.examDate;
    if (opts?.hasTimeline) existing.hasTimeline = true;
    return existing;
  }
  const catMatch = QUICK_ADD_SUBJECT_CATALOG.find(
    (c) => c.name.toLowerCase() === cleanName.toLowerCase()
  );
  const subj: StudySubject = {
    id: makeId('subj'),
    name: cleanName,
    examBoard: opts?.examBoard || catMatch?.examBoard || 'GCSE / Revision',
    color: opts?.color || catMatch?.color || '#2F5F8A',
    examDate: opts?.examDate || '',
    weight: opts?.weight || 2,
    hasTimeline: opts?.hasTimeline ?? catMatch?.hasTimeline ?? /\bhistory\b/i.test(cleanName),
    createdAt: new Date().toISOString(),
  };
  ws.subjects.push(subj);
  return subj;
}

function findOrAddTopic(
  ws: WorkspaceData,
  subjectId: string,
  name: string,
  specCode?: string
): StudyTopic {
  const cleanName = (name || 'Core Topic').trim();
  const existing = ws.topics.find(
    (t) => t.subjectId === subjectId && t.name.toLowerCase() === cleanName.toLowerCase()
  );
  if (existing) return existing;
  const topic: StudyTopic = {
    id: makeId('top'),
    subjectId,
    name: cleanName,
    specCode,
    taskOnly: true,
    completed: false,
    notes: createEmptyStructuredNote(),
    createdAt: new Date().toISOString(),
  };
  ws.topics.push(topic);
  return topic;
}

function parseExamDurationMins(title?: string): number {
  const s = String(title || '');
  const hoursMatch = s.match(/\(?\b(\d+)\s*h(?:ours?|rs?)?\s*(?:(\d+)\s*(?:m(?:ins?|inutes?)?)?)?\b\)?/i);
  if (hoursMatch) {
    const h = Number(hoursMatch[1]) || 0;
    const m = hoursMatch[2] ? Number(hoursMatch[2]) || 0 : 0;
    const total = h * 60 + m;
    if (total > 0) return total;
  }
  const minsMatch = s.match(/\(?\b(\d+)\s*(?:min(?:ute)?s?|m)\b\)?/i);
  if (minsMatch) {
    const total = Number(minsMatch[1]) || 0;
    if (total > 0) return total;
  }
  return 90;
}

function minutesToHHMM(mins: unknown, fallback = '09:00'): string {
  const num = Number(mins);
  if (!Number.isFinite(num)) return fallback;
  const clamped = Math.max(0, Math.min(23 * 60 + 59, Math.round(num)));
  const hh = String(Math.floor(clamped / 60)).padStart(2, '0');
  const mm = String(clamped % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

/**
 * Converts legacy revision + planner key-value entries into WorkspaceData v2 cleanly.
 */
export function convertLegacyEntriesToWorkspace(
  revision: Record<string, string>,
  planner: Record<string, string>,
  seedWorkspace?: WorkspaceData | null
): { workspace: WorkspaceData; hadLegacyData: boolean } {
  const ws = seedWorkspace ? normalizeWorkspace(seedWorkspace) : createEmptyWorkspace();
  let hadLegacyData = false;
  const topicAliasMap = new Map<string, { subjectId: string; topicId: string }>();

  const resolveLegacyTopicLink = (tid: string): { subjectId: string; topicId: string } => {
    const existingLink = topicAliasMap.get(tid);
    if (existingLink) return existingLink;
    const lower = tid.toLowerCase();
    const directMeta = LEGACY_SUBJECT_LABELS[lower];
    const prefixMeta =
      directMeta ||
      (lower.startsWith('geo')
        ? LEGACY_SUBJECT_LABELS.g
        : /^(germany|weim|hist|usa|mideast)/.test(lower)
        ? LEGACY_SUBJECT_LABELS.h
        : undefined);
    const subj = findOrAddSubject(ws, prefixMeta?.name || 'Study Notes', prefixMeta);
    const topicTitle = directMeta?.topicTitle || tid;
    const topic = findOrAddTopic(ws, subj.id, topicTitle);
    const link = { subjectId: subj.id, topicId: topic.id };
    topicAliasMap.set(tid, link);
    return link;
  };

  // 1. Parse planner ('mockplanner.v1' or Revision Planner export JSON)
  const rawPlanner = planner['mockplanner.v1'];
  if (rawPlanner) {
    try {
      const pl = JSON.parse(rawPlanner) as {
        subs?: Array<{
          n?: string;
          on?: boolean;
          date?: string;
          w?: number;
          col?: string;
          board?: string;
          topics?: string[];
          t?: Array<string | { x?: string; l?: number; at?: string }>;
          ex?: Array<{ d?: string; t?: string; n?: string }>;
        }>;
        td?: {
          items?: Array<{
            t?: string;
            i?: number | null;
            d?: string;
            pri?: number;
            done?: boolean | number;
            c?: string;
            st?: boolean | number;
            td?: string;
            da?: string;
            tg?: string[];
            est?: number;
            steps?: Array<string | { text?: string; t?: string; done?: boolean | number }>;
            note?: string;
            rep?: string;
            cr?: number;
          }>;
        };
        todos?: Array<{ text?: string; subj?: string; due?: string; pri?: number; done?: boolean }>;
        blocks?: Array<{
          d?: string;
          date?: string;
          t?: string;
          start?: string;
          dur?: number;
          n?: string;
          title?: string;
          subj?: string;
          done?: boolean;
        }>;
        cal?: {
          ev?: Array<{
            id?: number | string;
            d?: string;
            s?: number;
            e?: number;
            i?: number | null;
            j?: number;
            k?: string;
            a?: number | boolean;
            m?: number | boolean;
            done?: number | boolean;
          }>;
          ds?: string;
          we?: string;
        };
        avail?: number[];
        log?: Array<{
          i?: number | null;
          m?: number;
          d?: string;
          h?: string;
          k?: string;
          x?: string;
        }>;
        scores?: Array<{
          id?: string;
          i?: number | null;
          subj?: string;
          p?: string;
          paper?: string;
          m?: number;
          mark?: number;
          t?: number;
          total?: number;
          d?: string;
          date?: string;
        }>;
        today?: {
          d?: string;
          items?: Array<{
            i?: number | null;
            j?: number;
            p?: number | boolean;
            k?: string;
            done?: number | boolean;
          }>;
        };
        sess?: { mins?: number };
        hist?: Record<string, number | { mins?: number }>;
      };

      const indexToSubjId = new Map<number, string>();
      const indexToSubjName = new Map<number, string>();
      const subjTopicsByIdx = new Map<number, StudyTopic[]>();

      if (Array.isArray(pl.subs)) {
        pl.subs.forEach((s, idx) => {
          if (!s || !s.n || s.on === false) return;
          const cleanSubjName = s.n.trim();
          if (!cleanSubjName) return;
          hadLegacyData = true;
          const firstExam = s.date || s.ex?.[0]?.d || '';
          const weightNum = s.w === 3 ? 3 : s.w === 1 ? 1 : 2;
          const subj = findOrAddSubject(ws, cleanSubjName, {
            color: s.col,
            examDate: firstExam,
            weight: weightNum,
            examBoard: s.board,
          });
          indexToSubjId.set(idx, subj.id);
          indexToSubjName.set(idx, subj.name);

          const orderedTopics: StudyTopic[] = [];
          const registerTopic = (titleRaw: string, conf?: number, atDate?: string) => {
            const title = titleRaw.trim();
            if (!title) return;
            const topic = findOrAddTopic(ws, subj.id, title);
            if (conf === 0 || conf === 1 || conf === 2 || conf === 3) {
              topic.confidence = conf;
              topic.completed = conf === 3;
            }
            if (atDate && /^\d{4}-\d{2}-\d{2}$/.test(atDate)) {
              topic.createdAt = `${atDate}T12:00:00.000Z`;
            }
            topicAliasMap.set(title.toLowerCase(), { subjectId: subj.id, topicId: topic.id });
            if (!orderedTopics.some((x) => x.id === topic.id)) {
              orderedTopics.push(topic);
            }
          };

          if (Array.isArray(s.t)) {
            s.t.forEach((tp) => {
              if (typeof tp === 'string') {
                registerTopic(tp);
              } else if (tp && typeof tp === 'object' && tp.x) {
                registerTopic(tp.x, typeof tp.l === 'number' ? tp.l : undefined, tp.at);
              }
            });
          }

          if (Array.isArray(s.topics)) {
            s.topics.forEach((tp) => {
              if (typeof tp === 'string' && tp.trim()) {
                registerTopic(tp);
              }
            });
          }

          subjTopicsByIdx.set(idx, orderedTopics);

          if (Array.isArray(s.ex)) {
            s.ex.forEach((ex) => {
              if (!ex.d || !/^\d{4}-\d{2}-\d{2}$/.test(ex.d)) return;
              const examTitle = (ex.n || `${subj.name} Exam`).trim();
              const startTime = ex.t && /^\d{2}:\d{2}$/.test(ex.t) ? ex.t : '09:00';
              const dup = ws.calendarBlocks.some(
                (b) =>
                  b.kind === 'exam' &&
                  b.date === ex.d &&
                  b.subjectId === subj.id &&
                  b.title.trim().toLowerCase() === examTitle.toLowerCase()
              );
              if (!dup) {
                ws.calendarBlocks.push({
                  id: makeId('blk'),
                  date: ex.d,
                  startTime,
                  durationMins: parseExamDurationMins(examTitle),
                  title: examTitle,
                  subjectId: subj.id,
                  kind: 'exam',
                  done: false,
                });
              }
            });
          }
        });
      }

      if (
        (Array.isArray(pl.avail) && pl.avail.length === 7) ||
        (pl.cal && (pl.cal.ds || pl.cal.we))
      ) {
        hadLegacyData = true;
        const basePrefs = ws.plannerPrefs || DEFAULT_PLANNER_PREFS;
        ws.plannerPrefs = {
          weekdayStart:
            pl.cal?.ds && /^\d{2}:\d{2}$/.test(pl.cal.ds)
              ? pl.cal.ds
              : basePrefs.weekdayStart,
          weekendStart:
            pl.cal?.we && /^\d{2}:\d{2}$/.test(pl.cal.we)
              ? pl.cal.we
              : basePrefs.weekendStart,
          availHours:
            Array.isArray(pl.avail) && pl.avail.length === 7
              ? pl.avail.map((n) => Math.max(0, Math.min(12, Number(n) || 0)))
              : [...basePrefs.availHours],
        };
      }

      if (Array.isArray(pl.cal?.ev)) {
        pl.cal!.ev!.forEach((ev) => {
          if (!ev || !ev.d || !/^\d{4}-\d{2}-\d{2}$/.test(ev.d)) return;
          hadLegacyData = true;
          const subjId = ev.i != null ? indexToSubjId.get(ev.i) : undefined;
          const subjName = (ev.i != null ? indexToSubjName.get(ev.i) : undefined) || 'Study';
          const topicObj =
            ev.i != null && typeof ev.j === 'number' && ev.j >= 0
              ? subjTopicsByIdx.get(ev.i)?.[ev.j]
              : undefined;
          const kind: CalendarStudyBlock['kind'] =
            ev.k === 'paper' ? 'past-paper' : ev.k === 'recall' ? 'flashcards' : 'revision';
          const startTime = typeof ev.s === 'number' ? minutesToHHMM(ev.s, '16:00') : '16:00';
          const endTime = typeof ev.e === 'number' ? minutesToHHMM(ev.e, '') : undefined;
          const durationMins =
            typeof ev.s === 'number' && typeof ev.e === 'number' && ev.e > ev.s
              ? ev.e - ev.s
              : 25;
          const title = topicObj
            ? topicObj.name
            : kind === 'past-paper'
            ? `${subjName} — Past Paper`
            : kind === 'flashcards'
            ? `${subjName} — Recall`
            : `${subjName} — Revision`;

          const dup = ws.calendarBlocks.some(
            (x) =>
              x.date === ev.d &&
              x.startTime === startTime &&
              x.title === title &&
              x.subjectId === subjId
          );
          if (!dup) {
            ws.calendarBlocks.push({
              id: makeId('blk'),
              date: ev.d,
              startTime,
              durationMins,
              ...(endTime ? { endTime } : {}),
              title,
              ...(subjId ? { subjectId: subjId } : {}),
              ...(topicObj ? { topicId: topicObj.id } : {}),
              kind,
              done: Boolean(ev.done && Number(ev.done) > 0),
              ...(ev.m ? { manual: true } : {}),
            });
          }
        });
      }

      const tdItems = Array.isArray(pl.td?.items) ? pl.td!.items! : [];
      tdItems.forEach((it) => {
        if (!it || !it.t) return;
        hadLegacyData = true;
        const subjId = it.i != null ? indexToSubjId.get(it.i) : undefined;
        const cat =
          it.c === 'exam' || it.c === 'hw' || it.c === 'oth' ? it.c : undefined;
        const dup = ws.todos.some(
          (td) =>
            td.title === it.t &&
            td.dueDate === (it.d || '') &&
            (td.category || undefined) === cat
        );
        if (!dup) {
          const parsedSteps: TodoStepItem[] | undefined = Array.isArray(it.steps)
            ? it.steps
                .map((st): TodoStepItem | null => {
                  if (typeof st === 'string') {
                    return st.trim() ? { text: st.trim(), done: false } : null;
                  }
                  if (st && typeof st === 'object') {
                    const txt = String(st.text || st.t || '').trim();
                    return txt ? { text: txt, done: Boolean(st.done) } : null;
                  }
                  return null;
                })
                .filter((st): st is TodoStepItem => st !== null)
            : undefined;
          const validRepeat =
            it.rep === 'daily' ||
            it.rep === 'weekdays' ||
            it.rep === 'weekly' ||
            it.rep === 'monthly'
              ? it.rep
              : undefined;
          const priority: 0 | 1 | 2 | 3 =
            it.pri === 0 || it.pri === 1 || it.pri === 2 || it.pri === 3 ? it.pri : 2;
          ws.todos.push({
            id: makeId('todo'),
            title: it.t,
            ...(subjId ? { subjectId: subjId } : {}),
            dueDate: it.d || '',
            priority,
            done: Boolean(it.done),
            ...(it.da && /^\d{4}-\d{2}-\d{2}$/.test(it.da) ? { doneAt: it.da } : {}),
            ...(cat ? { category: cat } : {}),
            ...(it.st ? { starred: true } : {}),
            ...(it.td && /^\d{4}-\d{2}-\d{2}$/.test(it.td) ? { addedToday: it.td } : {}),
            ...(Array.isArray(it.tg) && it.tg.length > 0
              ? { tags: it.tg.map(String).filter(Boolean) }
              : {}),
            ...(typeof it.est === 'number' && it.est > 0 ? { estMins: it.est } : {}),
            ...(validRepeat ? { repeat: validRepeat } : {}),
            ...(parsedSteps && parsedSteps.length > 0 ? { steps: parsedSteps } : {}),
            ...(typeof it.note === 'string' && it.note.trim() ? { note: it.note.trim() } : {}),
            createdAt:
              typeof it.cr === 'number' && Number.isFinite(it.cr) && it.cr > 0
                ? new Date(it.cr).toISOString()
                : new Date().toISOString(),
          });
        }
      });

      if (Array.isArray(pl.todos)) {
        pl.todos.forEach((it) => {
          if (!it.text) return;
          hadLegacyData = true;
          const subj = it.subj ? findOrAddSubject(ws, it.subj) : undefined;
          const dup = ws.todos.some((td) => td.title === it.text);
          if (!dup) {
            ws.todos.push({
              id: makeId('todo'),
              title: it.text,
              subjectId: subj?.id,
              dueDate: it.due || '',
              priority: it.pri === 0 || it.pri === 1 || it.pri === 2 || it.pri === 3 ? it.pri : 2,
              done: Boolean(it.done),
              createdAt: new Date().toISOString(),
            });
          }
        });
      }

      if (Array.isArray(pl.blocks)) {
        pl.blocks.forEach((b) => {
          const dt = b.date || b.d;
          const title = b.title || b.n;
          if (!dt || !title || !/^\d{4}-\d{2}-\d{2}$/.test(dt)) return;
          hadLegacyData = true;
          const subj = b.subj ? findOrAddSubject(ws, b.subj) : undefined;
          const dup = ws.calendarBlocks.some((x) => x.date === dt && x.title === title);
          if (!dup) {
            ws.calendarBlocks.push({
              id: makeId('blk'),
              date: dt,
              startTime: b.start || b.t || '16:00',
              durationMins: Number(b.dur) || 45,
              title,
              subjectId: subj?.id,
              kind: 'revision',
              done: Boolean(b.done),
            });
          }
        });
      }

      if (Array.isArray(pl.log)) {
        const nextLog = [...(ws.studyLog || [])];
        const existingLogKeys = new Set(
          nextLog.map(
            (l) => `${l.date}::${l.time || ''}::${l.mins}::${l.subjectId || ''}::${(l.note || '').trim()}`
          )
        );
        pl.log.forEach((entry) => {
          if (!entry || !entry.d || !/^\d{4}-\d{2}-\d{2}$/.test(entry.d)) return;
          const mins = Math.max(0, Math.round(Number(entry.m) || 0));
          const note = typeof entry.x === 'string' && entry.x.trim() ? entry.x.trim() : undefined;
          if (mins <= 0 && !note) return;
          hadLegacyData = true;
          const subjId = entry.i != null ? indexToSubjId.get(entry.i) : undefined;
          const time =
            typeof entry.h === 'string' && /^\d{2}:\d{2}$/.test(entry.h) ? entry.h : undefined;
          const kind: StudyLogEntry['kind'] =
            entry.k === 'pomo'
              ? 'pomo'
              : entry.k === 'manual'
              ? 'manual'
              : entry.k === 'recall'
              ? 'recall'
              : 'timer';
          const dedupKey = `${entry.d}::${time || ''}::${mins}::${subjId || ''}::${note || ''}`;
          if (existingLogKeys.has(dedupKey)) return;
          existingLogKeys.add(dedupKey);
          nextLog.push({
            id: makeId('log'),
            date: entry.d,
            ...(time ? { time } : {}),
            mins,
            ...(subjId ? { subjectId: subjId } : {}),
            kind,
            ...(note ? { note } : {}),
          });
        });
        ws.studyLog = nextLog;
      }

      if (Array.isArray(pl.scores)) {
        const nextScores: PastPaperScore[] = [...(ws.paperScores || [])];
        pl.scores.forEach((sc) => {
          if (!sc || typeof sc !== 'object') return;
          const paper = String(sc.paper || sc.p || '').trim();
          const mark = Number(sc.mark ?? sc.m ?? 0);
          const total = Number(sc.total ?? sc.t ?? 0);
          const date = String(sc.date || sc.d || '').trim();
          if (!paper && total <= 0) return;
          hadLegacyData = true;
          const subjId =
            sc.i != null
              ? indexToSubjId.get(sc.i)
              : sc.subj
              ? findOrAddSubject(ws, sc.subj).id
              : undefined;
          const dup = nextScores.some(
            (x) =>
              x.paper === paper &&
              x.date === date &&
              x.mark === mark &&
              x.total === total &&
              x.subjectId === subjId
          );
          if (!dup) {
            nextScores.push({
              id: makeId('score'),
              ...(subjId ? { subjectId: subjId } : {}),
              paper: paper || 'Past Paper',
              mark,
              total,
              date,
            });
          }
        });
        ws.paperScores = nextScores;
      }

      if (pl.today && typeof pl.today.d === 'string' && Array.isArray(pl.today.items)) {
        hadLegacyData = true;
        const mappedItems: DailyStudyTaskItem[] = [];
        pl.today.items.forEach((it) => {
          const subjId = it.i != null ? indexToSubjId.get(it.i) : undefined;
          if (!subjId) return;
          const topicObj =
            it.i != null && typeof it.j === 'number' && it.j >= 0
              ? subjTopicsByIdx.get(it.i)?.[it.j]
              : undefined;
          mappedItems.push({
            id: makeId('dt'),
            subjectId: subjId,
            ...(topicObj ? { topicId: topicObj.id } : {}),
            kind: it.p || it.k === 'paper' ? 'paper' : 'recall',
            done: Number(it.done) || 0,
          });
        });
        ws.dailyStudyTasks = {
          date: pl.today.d,
          items: mappedItems,
        };
      }

      const logTotalMins = (ws.studyLog || []).reduce((acc, l) => acc + (Number(l.mins) || 0), 0);
      let histMins = 0;
      const studyDateSet = new Set<string>();
      (ws.studyLog || []).forEach((l) => {
        if (l.mins > 0 && /^\d{4}-\d{2}-\d{2}$/.test(l.date)) studyDateSet.add(l.date);
      });
      if (pl.hist && typeof pl.hist === 'object') {
        Object.entries(pl.hist).forEach(([dt, entry]) => {
          if (/^\d{4}-\d{2}-\d{2}$/.test(dt) && ((typeof entry === 'number' && entry > 0) || (typeof entry === 'object' && Number(entry?.mins || 0) > 0))) {
            studyDateSet.add(dt);
          }
          if (entry && typeof entry === 'object') {
            histMins += Number(entry.mins || 0);
          }
        });
      }
      const bestTotalMins = Math.max(ws.studyMinutesLogged, logTotalMins, histMins);
      if (bestTotalMins > ws.studyMinutesLogged) ws.studyMinutesLogged = bestTotalMins;

      if (studyDateSet.size > 0) {
        const sortedAsc = [...studyDateSet].sort();
        const latestDt = sortedAsc[sortedAsc.length - 1];
        if (!ws.lastStudyDate || latestDt > ws.lastStudyDate) {
          ws.lastStudyDate = latestDt;
        }
        let streak = 1;
        for (let idx = sortedAsc.length - 2; idx >= 0; idx--) {
          const curMs = new Date(`${sortedAsc[idx + 1]}T12:00:00Z`).getTime();
          const prevMs = new Date(`${sortedAsc[idx]}T12:00:00Z`).getTime();
          if (Math.round((curMs - prevMs) / 86400000) === 1) {
            streak += 1;
          } else {
            break;
          }
        }
        if (streak > ws.studyStreakDays) ws.studyStreakDays = streak;
      }
    } catch {
      // ignore invalid planner JSON
    }
  }

  // 2. Parse user-subjects registry from revision.html
  const rawUserSubs = revision['user-subjects'];
  if (rawUserSubs) {
    try {
      const reg = JSON.parse(rawUserSubs) as {
        subs?: Array<{ id?: string; n?: string; kind?: string }>;
        extraTopics?: Array<{ id?: string; s?: string; label?: string }>;
      };
      const legacySubIdToNew = new Map<string, string>();
      if (Array.isArray(reg.subs)) {
        reg.subs.forEach((s) => {
          if (!s?.n) return;
          hadLegacyData = true;
          const created = findOrAddSubject(ws, s.n, { hasTimeline: s.kind === 'tl' });
          if (s.id) legacySubIdToNew.set(s.id, created.id);
        });
      }
      if (Array.isArray(reg.extraTopics)) {
        reg.extraTopics.forEach((t) => {
          if (!t?.label || !t.id) return;
          hadLegacyData = true;
          const mappedSubId =
            (t.s && legacySubIdToNew.get(t.s)) ||
            (t.s && LEGACY_SUBJECT_LABELS[t.s]
              ? findOrAddSubject(ws, LEGACY_SUBJECT_LABELS[t.s].name, LEGACY_SUBJECT_LABELS[t.s]).id
              : ws.subjects[0]?.id || findOrAddSubject(ws, 'General').id);
          const createdTopic = findOrAddTopic(ws, mappedSubId, t.label);
          topicAliasMap.set(t.id, { subjectId: mappedSubId, topicId: createdTopic.id });
        });
      }
    } catch {
      // ignore
    }
  }

  // 3. Parse legacy gdoc-* notes, gn-* custom topic notes & edits-* timelines
  for (const [k, v] of Object.entries(revision)) {
    if (!v) continue;
    if (/^gdoc-/.test(k) && !/-cfg$/.test(k)) {
      const tid = k.replace(/^gdoc-/, '');
      const stripped = v.replace(/<[^>]+>/g, '').trim();
      if (!stripped) continue;
      hadLegacyData = true;
      const link = resolveLegacyTopicLink(tid);
      const targetTopic = ws.topics.find((t) => t.id === link.topicId);
      if (targetTopic) {
        targetTopic.notes = legacyHtmlToStructuredNote(v);
      }
    } else if (/^gn-/.test(k) && v.trim()) {
      const topicTitle = k.replace(/^gn-/, '').trim();
      const stripped = v.replace(/<[^>]+>/g, '').trim();
      if (!stripped) continue;
      hadLegacyData = true;
      const geoSubj = findOrAddSubject(ws, 'Geography', LEGACY_SUBJECT_LABELS.g);
      const targetTopic = findOrAddTopic(ws, geoSubj.id, topicTitle);
      targetTopic.notes = /<[a-z][\s\S]*>/i.test(v)
        ? legacyHtmlToStructuredNote(v)
        : createEmptyStructuredNote(stripped);
    } else if (/^edits-/.test(k)) {
      const tid = k.replace(/^edits-/, '');
      try {
        const ed = JSON.parse(v) as {
          mod?: Record<
            string,
            { d?: string; e?: string; t?: string; x?: string; w?: string; era?: string }
          >;
          add?: Array<{ d?: string; e?: string; t?: string; x?: string; w?: string; era?: string }>;
          ne?: Array<{ d?: string; e?: string; t?: string; x?: string; w?: string; era?: string }>;
        };
        const rawEvents: Array<{
          d?: string;
          e?: string;
          t?: string;
          x?: string;
          w?: string;
          era?: string;
        }> = [];
        if (ed.mod && typeof ed.mod === 'object') {
          for (const [evKey, evVal] of Object.entries(ed.mod)) {
            if (evVal && typeof evVal === 'object') {
              rawEvents.push({ ...evVal, e: evVal.e || evVal.t || evKey });
            }
          }
        }
        if (Array.isArray(ed.add)) rawEvents.push(...ed.add);
        if (Array.isArray(ed.ne)) rawEvents.push(...ed.ne);

        if (rawEvents.length > 0) {
          hadLegacyData = true;
          const link = resolveLegacyTopicLink(tid);
          const parentSubj = ws.subjects.find((s) => s.id === link.subjectId);
          if (parentSubj) parentSubj.hasTimeline = true;
          const targetTopic = ws.topics.find((t) => t.id === link.topicId);
          if (targetTopic) {
            const existing = [...(targetTopic.timelineEvents || [])];
            const existingKeys = new Set(
              existing.map((ev) => `${ev.date.toLowerCase()}::${ev.title.toLowerCase()}`)
            );
            for (const ev of rawEvents) {
              const title = String(ev.e || ev.t || '').trim();
              const date = String(ev.d || '').trim();
              if (!title && !ev.x) continue;
              const dedupKey = `${date.toLowerCase()}::${title.toLowerCase()}`;
              if (existingKeys.has(dedupKey)) continue;
              existingKeys.add(dedupKey);
              existing.push({
                id: makeId('tl'),
                date,
                title: title || 'Historical Event',
                detail: String(ev.x || '').trim(),
                significance: String(ev.w || '').trim() || undefined,
                era: ev.era?.trim() || undefined,
                keyEvent: Boolean((ev as { key?: boolean }).key) || undefined,
              });
            }
            targetTopic.timelineEvents = existing;
          }
        }
      } catch {
        // ignore
      }
    }
  }

  // 4. Parse legacy fc-state flashcards (both `add` custom cards AND `mod` edited cards + `prog`)
  const rawFc = revision['fc-state'];
  if (rawFc) {
    try {
      const fc = JSON.parse(rawFc) as {
        secs?: Array<{ id?: string; n?: string; topic?: string }>;
        mod?: Record<string, { q?: string; a?: string; s?: string }>;
        add?: Array<{ id?: string; q?: string; a?: string; s?: string }>;
        prog?: Record<string, { b?: number; n?: number; d?: number; st?: boolean }>;
        fl?: Record<string, boolean>;
      };
      const secMetaMap = new Map((fc.secs || []).map((s) => [s.id || '', s]));
      const entries: Array<{ id?: string; q?: string; a?: string; s?: string }> = [];

      if (fc.mod && typeof fc.mod === 'object') {
        for (const [cid, cObj] of Object.entries(fc.mod)) {
          if (cObj && cObj.q && cObj.a) {
            entries.push({ id: cid, q: cObj.q, a: cObj.a, s: cObj.s });
          }
        }
      }
      if (Array.isArray(fc.add)) {
        entries.push(...fc.add);
      }

      if (entries.length > 0) {
        hadLegacyData = true;
        entries.forEach((c) => {
          if (!c.q || !c.a) return;
          const dup = ws.flashcards.some(
            (existing) =>
              existing.q.trim().toLowerCase() === c.q!.trim().toLowerCase() &&
              existing.a.trim().toLowerCase() === c.a!.trim().toLowerCase()
          );
          if (dup) return;

          const secKey = (c.s || '').trim();
          const secMeta = secMetaMap.get(secKey);
          const builtinRoute = LEGACY_SECTION_ROUTE[secKey.toLowerCase()];

          let subjectId = '';
          let topicId: string | undefined = undefined;
          let sectionName = secMeta?.n || builtinRoute?.sectionLabel || 'Core Deck';

          if (secMeta?.topic && topicAliasMap.has(secMeta.topic)) {
            const link = topicAliasMap.get(secMeta.topic)!;
            subjectId = link.subjectId;
            topicId = link.topicId;
          } else if (builtinRoute) {
            const subj = findOrAddSubject(
              ws,
              builtinRoute.subject,
              builtinRoute.subject === 'History'
                ? LEGACY_SUBJECT_LABELS.h
                : LEGACY_SUBJECT_LABELS.g
            );
            subjectId = subj.id;
            const existingLink = topicAliasMap.get(builtinRoute.topicKey);
            if (existingLink) {
              topicId = existingLink.topicId;
            }
          } else {
            const prefixSubj = /^geo/i.test(secKey)
              ? findOrAddSubject(ws, 'Geography', LEGACY_SUBJECT_LABELS.g)
              : ws.subjects[0] || findOrAddSubject(ws, 'Imported Flashcards');
            subjectId = prefixSubj.id;
          }

          const p = c.id ? fc.prog?.[c.id] : undefined;
          const box = p?.b && p.b >= 1 && p.b <= 5 ? (p.b as 1 | 2 | 3 | 4 | 5) : 1;
          const dueTs = p?.n ?? p?.d;

          ws.flashcards.push({
            id: makeId('fc'),
            subjectId,
            ...(topicId ? { topicId } : {}),
            sectionName,
            q: c.q.trim(),
            a: c.a.trim(),
            box,
            dueAt: dueTs ? Number(dueTs) : Date.now(),
            flagged: Boolean(p?.st || (c.id && fc.fl?.[c.id])),
            createdAt: new Date().toISOString(),
          });
        });
      }
    } catch {
      // ignore
    }
  }

  return { workspace: ws, hadLegacyData };
}

export function migrateLegacyBrowserStorage(): {
  workspace: WorkspaceData;
  migrated: boolean;
} {
  const existingV2 = loadWorkspaceFromLocal(null);
  if (existingV2) {
    return { workspace: existingV2, migrated: false };
  }
  const revision: Record<string, string> = {};
  const planner: Record<string, string> = {};
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k) continue;
      const val = localStorage.getItem(k);
      if (!val) continue;
      if (k === 'mockplanner.v1') {
        planner[k] = val;
      } else if (/^(fc-state|user-subjects|gdoc-|edits-|gn-)/.test(k)) {
        revision[k] = val;
      }
    }
  } catch {
    // ignore
  }

  const { workspace, hadLegacyData } = convertLegacyEntriesToWorkspace(revision, planner);
  if (hadLegacyData) {
    saveWorkspaceToLocal(workspace, null);
  }
  return { workspace, migrated: hadLegacyData };
}

export function detectHasGuestWorkspaceData(): boolean {
  const localV2 = loadWorkspaceFromLocal(null);
  if (
    localV2 &&
    (localV2.subjects.length > 0 ||
      localV2.flashcards.length > 0 ||
      localV2.todos.length > 0 ||
      localV2.topics.length > 0)
  ) {
    return true;
  }
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k) continue;
      if (k === 'mockplanner.v1' || /^(edits-|gdoc-|fc-state|user-subjects|gn-)/.test(k)) {
        return true;
      }
    }
  } catch {
    // ignore
  }
  return false;
}

const MAX_TOMBSTONES = 1500;
const TOMBSTONE_TTL_MS = 90 * 24 * 60 * 60 * 1000;

function normalizeTombstoneMap(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const now = Date.now();
  const cutoff = now - TOMBSTONE_TTL_MS;
  const entries = Object.entries(raw as Record<string, unknown>)
    .filter(
      (kv): kv is [string, string] =>
        typeof kv[0] === 'string' &&
        kv[0].includes(':') &&
        typeof kv[1] === 'string' &&
        kv[1].length >= 10 &&
        Number.isFinite(Date.parse(kv[1])) &&
        Date.parse(kv[1]) >= cutoff
    )
    .sort((a, b) => Date.parse(b[1]) - Date.parse(a[1]))
    .slice(0, MAX_TOMBSTONES);
  if (entries.length === 0) return undefined;
  return Object.fromEntries(entries);
}

function collectEntityKeys(ws: WorkspaceData): Set<string> {
  const keys = new Set<string>();
  for (const s of ws.subjects) keys.add(`subj:${s.id}`);
  for (const t of ws.topics) keys.add(`top:${t.id}`);
  for (const nf of ws.noteFolders || []) keys.add(`nf:${nf.id}`);
  for (const c of ws.flashcards) keys.add(`fc:${c.id}`);
  for (const td of ws.todos) keys.add(`todo:${td.id}`);
  for (const b of ws.calendarBlocks) keys.add(`blk:${b.id}`);
  for (const dg of ws.deckGroups || []) keys.add(`dg:${dg.id}`);
  for (const mf of ws.mcqFolders || []) keys.add(`mcqf:${mf.id}`);
  for (const pg of ws.plannerGroups || []) keys.add(`pgrp:${pg.id}`);
  for (const sr of ws.sharedFlashcardRefs || []) keys.add(`sref:${sr.shareId || sr.scopeKey}`);
  for (const l of ws.studyLog || []) keys.add(`log:${l.id}`);
  for (const sc of ws.paperScores || []) keys.add(`score:${sc.id}`);
  for (const cd of ws.customCountdowns || []) keys.add(`cd:${cd.id}`);
  for (const ms of ws.mcqSubjects || []) {
    const clean = String(ms || '').trim().toLowerCase();
    if (clean) keys.add(`mcqs:${clean}`);
  }
  return keys;
}

/**
 * Diffs entity IDs before and after a workspace mutation and updates `deletedIds` tombstones
 * so deletions made locally propagate cleanly across devices instead of being resurrected by sync.
 */
export function recordDeletedTombstones(
  prev: WorkspaceData,
  next: WorkspaceData,
  deletedAtIso = new Date().toISOString()
): WorkspaceData {
  const prevKeys = collectEntityKeys(prev);
  const nextKeys = collectEntityKeys(next);
  const merged = { ...(prev.deletedIds || {}), ...(next.deletedIds || {}) };
  let changed = false;

  for (const k of prevKeys) {
    if (!nextKeys.has(k)) {
      merged[k] = deletedAtIso;
      changed = true;
    }
  }
  for (const k of nextKeys) {
    if (merged[k]) {
      delete merged[k];
      changed = true;
    }
  }

  if (!changed && next.deletedIds === prev.deletedIds) return next;
  const bounded = normalizeTombstoneMap(merged);
  if (!bounded) {
    const { deletedIds: _drop, ...rest } = next;
    return rest;
  }
  return { ...next, deletedIds: bounded };
}

function stableEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== typeof b) return false;
  if (typeof a !== 'object') return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!stableEqual(a[i], b[i])) return false;
    }
    return true;
  }
  const objA = a as Record<string, unknown>;
  const objB = b as Record<string, unknown>;
  const keysA = Object.keys(objA).filter((k) => objA[k] !== undefined);
  const keysB = Object.keys(objB).filter((k) => objB[k] !== undefined);
  if (keysA.length !== keysB.length) return false;
  for (const k of keysA) {
    if (!Object.prototype.hasOwnProperty.call(objB, k)) return false;
    if (!stableEqual(objA[k], objB[k])) return false;
  }
  return true;
}

export function areWorkspacesContentEqual(a: WorkspaceData, b: WorkspaceData): boolean {
  const { updatedAt: _ua, ...restA } = normalizeWorkspace(a);
  const { updatedAt: _ub, ...restB } = normalizeWorkspace(b);
  return stableEqual(restA, restB);
}

export interface ThreeWayMergeResult {
  merged: WorkspaceData;
  hadConflict: boolean;
  conflictSummary: string[];
  localChangedFromBase: boolean;
  remoteChangedFromBase: boolean;
}

function parseIsoMs(iso?: string): number {
  if (!iso) return 0;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : 0;
}

function mergeTwoTopicsOnConflict(
  localTopic: StudyTopic,
  remoteTopic: StudyTopic,
  preferRemoteScalar: boolean
): { topic: StudyTopic; conflictLabel?: string } {
  const localNotesMs = parseIsoMs(localTopic.notes?.updatedAt);
  const remoteNotesMs = parseIsoMs(remoteTopic.notes?.updatedAt);
  const remoteNewerNotes = remoteNotesMs !== localNotesMs ? remoteNotesMs > localNotesMs : preferRemoteScalar;

  const noteFieldsOverlapConflict =
    localTopic.notes?.summary !== remoteTopic.notes?.summary &&
    Boolean(localTopic.notes?.summary?.trim()) &&
    Boolean(remoteTopic.notes?.summary?.trim());

  const mergedSections = [...(remoteNewerNotes ? remoteTopic.notes.sections : localTopic.notes.sections)];
  const secHeadings = new Set(mergedSections.map((s) => s.heading.trim().toLowerCase()));
  for (const s of remoteNewerNotes ? localTopic.notes.sections : remoteTopic.notes.sections) {
    if (s.points.length > 0 && !secHeadings.has(s.heading.trim().toLowerCase())) {
      secHeadings.add(s.heading.trim().toLowerCase());
      mergedSections.push(s);
    }
  }

  const mergedTerms = [...(remoteNewerNotes ? remoteTopic.notes.keyTerms : localTopic.notes.keyTerms)];
  const termNames = new Set(mergedTerms.map((k) => k.term.trim().toLowerCase()));
  for (const kt of remoteNewerNotes ? localTopic.notes.keyTerms : remoteTopic.notes.keyTerms) {
    if (!termNames.has(kt.term.trim().toLowerCase())) {
      termNames.add(kt.term.trim().toLowerCase());
      mergedTerms.push(kt);
    }
  }

  const primary = preferRemoteScalar ? remoteTopic : localTopic;
  const secondary = preferRemoteScalar ? localTopic : remoteTopic;
  const notesPrimary = remoteNewerNotes ? remoteTopic.notes : localTopic.notes;
  const notesSecondary = remoteNewerNotes ? localTopic.notes : remoteTopic.notes;

  return {
    topic: {
      ...primary,
      completed: primary.completed ?? secondary.completed,
      confidence: primary.confidence ?? secondary.confidence,
      notes: (() => {
        const mergedNote = {
          ...notesPrimary,
          summary: notesPrimary.summary || notesSecondary.summary,
          examTip: notesPrimary.examTip || notesSecondary.examTip,
          workedExample: notesPrimary.workedExample || notesSecondary.workedExample,
          sections: mergedSections,
          keyTerms: mergedTerms,
          schemaVersion: NOTE_SCHEMA_VERSION,
          ...(notesPrimary.sourceMeta || notesSecondary.sourceMeta
            ? { sourceMeta: notesPrimary.sourceMeta || notesSecondary.sourceMeta }
            : {}),
          ...(notesPrimary.processingLevel || notesSecondary.processingLevel
            ? { processingLevel: notesPrimary.processingLevel || notesSecondary.processingLevel }
            : {}),
          ...(notesPrimary.originalBackup || notesSecondary.originalBackup
            ? { originalBackup: notesPrimary.originalBackup || notesSecondary.originalBackup }
            : {}),
          ...(notesPrimary.migrationMeta || notesSecondary.migrationMeta
            ? { migrationMeta: notesPrimary.migrationMeta || notesSecondary.migrationMeta }
            : {}),
          ...(notesPrimary.transformSnapshots?.length || notesSecondary.transformSnapshots?.length
            ? {
                transformSnapshots:
                  notesPrimary.transformSnapshots?.length
                    ? notesPrimary.transformSnapshots
                    : notesSecondary.transformSnapshots,
              }
            : {}),
          updatedAt: new Date(Math.max(localNotesMs, remoteNotesMs, Date.now())).toISOString(),
        };
        mergedNote.blocks = structuredNoteToBlocks(mergedNote);
        return mergedNote;
      })(),
    },
    ...(noteFieldsOverlapConflict ? { conflictLabel: `Topic notes "${localTopic.name}"` } : {}),
  };
}

function mergeTwoFlashcardsOnConflict(
  baseCard: StudyFlashcard | undefined,
  localCard: StudyFlashcard,
  remoteCard: StudyFlashcard,
  preferRemoteScalar: boolean
): { card: StudyFlashcard; conflictLabel?: string } {
  const localContentChanged = !baseCard || localCard.q !== baseCard.q || localCard.a !== baseCard.a || localCard.sectionName !== baseCard.sectionName;
  const remoteContentChanged = !baseCard || remoteCard.q !== baseCard.q || remoteCard.a !== baseCard.a || remoteCard.sectionName !== baseCard.sectionName;
  const localTextDiffers = localCard.q !== remoteCard.q || localCard.a !== remoteCard.a;

  // If one device edited question/answer text and the other device reviewed SRS progress, combine cleanly!
  const textWinner =
    remoteContentChanged && !localContentChanged
      ? remoteCard
      : localContentChanged && !remoteContentChanged
      ? localCard
      : preferRemoteScalar
      ? remoteCard
      : localCard;

  const srsWinner =
    (remoteCard.lastReviewedAt || 0) >= (localCard.lastReviewedAt || 0) ? remoteCard : localCard;

  const linkSource =
    localCard.learningItemId || localCard.sourceMcqDeckId ? localCard : remoteCard;
  const userEdited = Boolean(
    localCard.userEdited ||
      remoteCard.userEdited ||
      (localTextDiffers && localContentChanged && remoteContentChanged)
  );
  const sourceDetached = Boolean(localCard.sourceDetached || remoteCard.sourceDetached);
  const sourceDeletedAt = localCard.sourceDeletedAt || remoteCard.sourceDeletedAt;
  const sourceSyncConflict = Boolean(
    localCard.sourceSyncConflict || remoteCard.sourceSyncConflict
  );

  return {
    card: {
      ...srsWinner,
      q: textWinner.q,
      a: textWinner.a,
      sectionName: textWinner.sectionName,
      topicId: textWinner.topicId,
      subjectId: textWinner.subjectId,
      flagged: Boolean(localCard.flagged || remoteCard.flagged),
      ...(linkSource.learningItemId ? { learningItemId: linkSource.learningItemId } : {}),
      ...(linkSource.sourceMcqDeckId ? { sourceMcqDeckId: linkSource.sourceMcqDeckId } : {}),
      ...(linkSource.sourceMcqCardId ? { sourceMcqCardId: linkSource.sourceMcqCardId } : {}),
      ...(textWinner.sourceQuestionSnapshot !== undefined
        ? { sourceQuestionSnapshot: textWinner.sourceQuestionSnapshot }
        : linkSource.sourceQuestionSnapshot !== undefined
        ? { sourceQuestionSnapshot: linkSource.sourceQuestionSnapshot }
        : {}),
      ...(textWinner.sourceAnswerSnapshot !== undefined
        ? { sourceAnswerSnapshot: textWinner.sourceAnswerSnapshot }
        : linkSource.sourceAnswerSnapshot !== undefined
        ? { sourceAnswerSnapshot: linkSource.sourceAnswerSnapshot }
        : {}),
      ...(userEdited ? { userEdited: true } : {}),
      ...(sourceDetached ? { sourceDetached: true } : {}),
      ...(sourceDeletedAt ? { sourceDeletedAt } : {}),
      ...(sourceSyncConflict ? { sourceSyncConflict: true } : {}),
    },
    ...(localTextDiffers && localContentChanged && remoteContentChanged
      ? { conflictLabel: `Flashcard "${localCard.q.slice(0, 42)}"` }
      : {}),
  };
}

/**
 * ID-preserving 3-way workspace reconciliation built for multi-device encrypted sync & offline reconnects.
 * - Preserves deletions using the common ancestor `base` plus `deletedIds` tombstones.
 * - Preserves entity IDs across devices (never remapping unrelated IDs).
 * - Combines non-conflicting concurrent edits seamlessly and surfaces true overlapping conflicts
 *   so callers can preserve recoverable conflict backups.
 */
export function mergeWorkspacesThreeWay(
  rawBase: WorkspaceData | null,
  rawLocal: WorkspaceData,
  rawRemote: WorkspaceData
): ThreeWayMergeResult {
  const base = rawBase ? normalizeWorkspace(rawBase) : null;
  const local = normalizeWorkspace(rawLocal);
  const remote = normalizeWorkspace(rawRemote);

  const localChangedFromBase = base ? !areWorkspacesContentEqual(local, base) : true;
  const remoteChangedFromBase = base ? !areWorkspacesContentEqual(remote, base) : true;

  if (base && !localChangedFromBase) {
    return {
      merged: remote,
      hadConflict: false,
      conflictSummary: [],
      localChangedFromBase: false,
      remoteChangedFromBase,
    };
  }
  if (base && !remoteChangedFromBase) {
    return {
      merged: local,
      hadConflict: false,
      conflictSummary: [],
      localChangedFromBase,
      remoteChangedFromBase: false,
    };
  }
  if (areWorkspacesContentEqual(local, remote)) {
    const newerTs =
      parseIsoMs(remote.updatedAt) >= parseIsoMs(local.updatedAt) ? remote : local;
    return {
      merged: newerTs,
      hadConflict: false,
      conflictSummary: [],
      localChangedFromBase,
      remoteChangedFromBase,
    };
  }

  const preferRemote = parseIsoMs(remote.updatedAt) >= parseIsoMs(local.updatedAt);
  const conflictSummary: string[] = [];

  // Combine tombstone maps keeping newest deletion timestamp per entity
  const mergedTombstonesRaw: Record<string, string> = {};
  for (const [k, v] of Object.entries(local.deletedIds || {})) {
    mergedTombstonesRaw[k] = v;
  }
  for (const [k, v] of Object.entries(remote.deletedIds || {})) {
    if (!mergedTombstonesRaw[k] || parseIsoMs(v) > parseIsoMs(mergedTombstonesRaw[k])) {
      mergedTombstonesRaw[k] = v;
    }
  }

  const reconcileCollection = <T>(
    prefix: string,
    getId: (item: T) => string,
    getLabel: (item: T) => string,
    getTouchMs: (item: T, wsUpdatedIso: string) => number,
    baseArr: T[],
    localArr: T[],
    remoteArr: T[],
    onBothModified: (baseItem: T | undefined, lItem: T, rItem: T) => T
  ): T[] => {
    const baseMap = new Map(baseArr.map((x) => [getId(x), x]));
    const localMap = new Map(localArr.map((x) => [getId(x), x]));
    const remoteMap = new Map(remoteArr.map((x) => [getId(x), x]));

    // Keep ordering deterministic: local order first, then newly appearing remote items
    const orderedIds: string[] = [];
    const seenIds = new Set<string>();
    for (const item of localArr) {
      const id = getId(item);
      if (!seenIds.has(id)) {
        seenIds.add(id);
        orderedIds.push(id);
      }
    }
    for (const item of remoteArr) {
      const id = getId(item);
      if (!seenIds.has(id)) {
        seenIds.add(id);
        orderedIds.push(id);
      }
    }

    const out: T[] = [];
    for (const id of orderedIds) {
      const tKey = `${prefix}:${id}`;
      const bItem = baseMap.get(id);
      const lItem = localMap.get(id);
      const rItem = remoteMap.get(id);
      const lDelMs = parseIsoMs(local.deletedIds?.[tKey]);
      const rDelMs = parseIsoMs(remote.deletedIds?.[tKey]);

      if (lItem && rItem) {
        delete mergedTombstonesRaw[tKey];
        if (stableEqual(lItem, rItem)) {
          out.push(lItem);
        } else if (bItem && stableEqual(lItem, bItem)) {
          out.push(rItem);
        } else if (bItem && stableEqual(rItem, bItem)) {
          out.push(lItem);
        } else {
          out.push(onBothModified(bItem, lItem, rItem));
        }
        continue;
      }

      if (lItem && !rItem) {
        const deletedOnRemote = Boolean(bItem || rDelMs > 0);
        if (!deletedOnRemote) {
          delete mergedTombstonesRaw[tKey];
          out.push(lItem);
        } else if (bItem && stableEqual(lItem, bItem)) {
          // Unchanged locally, deleted remotely -> deletion wins
          if (!mergedTombstonesRaw[tKey]) {
            mergedTombstonesRaw[tKey] = remote.updatedAt || new Date().toISOString();
          }
        } else if (!bItem && rDelMs > getTouchMs(lItem, local.updatedAt)) {
          // No base, remote explicitly deleted more recently than item was touched
          mergedTombstonesRaw[tKey] = remote.deletedIds![tKey];
        } else {
          // Edited locally vs deleted remotely -> preserve local edit & flag conflict for backup
          delete mergedTombstonesRaw[tKey];
          conflictSummary.push(`Kept locally edited ${prefix} "${getLabel(lItem)}" (deleted on another device)`);
          out.push(lItem);
        }
        continue;
      }

      if (!lItem && rItem) {
        const deletedLocally = Boolean(bItem || lDelMs > 0);
        if (!deletedLocally) {
          delete mergedTombstonesRaw[tKey];
          out.push(rItem);
        } else if (bItem && stableEqual(rItem, bItem)) {
          // Unchanged remotely, deleted locally -> deletion wins
          if (!mergedTombstonesRaw[tKey]) {
            mergedTombstonesRaw[tKey] = local.updatedAt || new Date().toISOString();
          }
        } else if (!bItem && lDelMs > getTouchMs(rItem, remote.updatedAt)) {
          mergedTombstonesRaw[tKey] = local.deletedIds![tKey];
        } else {
          delete mergedTombstonesRaw[tKey];
          conflictSummary.push(`Kept remotely edited ${prefix} "${getLabel(rItem)}" (deleted locally)`);
          out.push(rItem);
        }
      }
    }
    return out;
  };

  const subjects = reconcileCollection<StudySubject>(
    'subj',
    (s) => s.id,
    (s) => s.name,
    (s, fallback) => parseIsoMs(s.createdAt) || parseIsoMs(fallback),
    base?.subjects || [],
    local.subjects,
    remote.subjects,
    (_b, l, r) => {
      if (l.name !== r.name || l.examDate !== r.examDate) {
        conflictSummary.push(`Subject "${l.name}" updated on multiple devices`);
      }
      const primary = preferRemote ? r : l;
      const secondary = preferRemote ? l : r;
      return {
        ...primary,
        examDate: primary.examDate || secondary.examDate,
        hasTimeline: Boolean(l.hasTimeline || r.hasTimeline),
      };
    }
  );

  const topics = sanitizeTopicParents(
    reconcileCollection<StudyTopic>(
      'top',
      (t) => t.id,
      (t) => t.name,
      (t, fallback) => Math.max(parseIsoMs(t.notes?.updatedAt), parseIsoMs(t.createdAt)) || parseIsoMs(fallback),
      base?.topics || [],
      local.topics,
      remote.topics,
      (_b, l, r) => {
        const res = mergeTwoTopicsOnConflict(l, r, preferRemote);
        if (res.conflictLabel) conflictSummary.push(res.conflictLabel);
        return res.topic;
      }
    )
  );

  const noteFolders = sanitizeNoteFolders(
    reconcileCollection<NoteFolder>(
      'nf',
      (f) => f.id,
      (f) => f.name,
      (f, fallback) => Math.max(parseIsoMs(f.updatedAt), parseIsoMs(f.createdAt)) || parseIsoMs(fallback),
      base?.noteFolders || [],
      local.noteFolders || [],
      remote.noteFolders || [],
      (_b, l, r) => {
        const lMs = parseIsoMs(l.updatedAt) || parseIsoMs(l.createdAt);
        const rMs = parseIsoMs(r.updatedAt) || parseIsoMs(r.createdAt);
        const primary = rMs > lMs || (rMs === lMs && preferRemote) ? r : l;
        return { ...primary };
      }
    ),
    new Set(subjects.map((s) => s.id))
  );

  const flashcards = reconcileCollection<StudyFlashcard>(
    'fc',
    (c) => c.id,
    (c) => c.q.slice(0, 40),
    (c, fallback) => Math.max(c.lastReviewedAt || 0, parseIsoMs(c.createdAt)) || parseIsoMs(fallback),
    base?.flashcards || [],
    local.flashcards,
    remote.flashcards,
    (b, l, r) => {
      const res = mergeTwoFlashcardsOnConflict(b, l, r, preferRemote);
      if (res.conflictLabel) conflictSummary.push(res.conflictLabel);
      return res.card;
    }
  );

  const todos = reconcileCollection<TodoTaskItem>(
    'todo',
    (td) => td.id,
    (td) => td.title,
    (td, fallback) => Math.max(parseIsoMs(td.doneAt), parseIsoMs(td.createdAt)) || parseIsoMs(fallback),
    base?.todos || [],
    local.todos,
    remote.todos,
    (_b, l, r) => {
      if (l.title !== r.title || l.done !== r.done) {
        conflictSummary.push(`Task "${l.title.slice(0, 36)}" changed on both devices`);
      }
      return preferRemote ? r : l;
    }
  );

  const calendarBlocks = reconcileCollection<CalendarStudyBlock>(
    'blk',
    (b) => b.id,
    (b) => b.title,
    (_b, fallback) => parseIsoMs(fallback),
    base?.calendarBlocks || [],
    local.calendarBlocks,
    remote.calendarBlocks,
    (_b, l, r) => {
      if (l.title !== r.title || l.date !== r.date || l.startTime !== r.startTime) {
        conflictSummary.push(`Calendar block "${l.title}" edited on both devices`);
      }
      return preferRemote ? r : l;
    }
  );

  const deckGroups = reconcileCollection<DeckGroup>(
    'dg',
    (g) => g.id,
    (g) => g.name,
    (g, fallback) => parseIsoMs(g.createdAt) || parseIsoMs(fallback),
    base?.deckGroups || [],
    local.deckGroups || [],
    remote.deckGroups || [],
    (_b, l, r) => {
      const primary = preferRemote ? r : l;
      return {
        ...primary,
        sectionNames: Array.from(new Set([...l.sectionNames, ...r.sectionNames])),
        linkedTopicIds: Array.from(new Set([...(l.linkedTopicIds || []), ...(r.linkedTopicIds || [])])),
      };
    }
  );

  const mcqFolders = reconcileCollection<McqFolderGroup>(
    'mcqf',
    (f) => f.id,
    (f) => f.name,
    (f, fallback) => parseIsoMs(f.createdAt) || parseIsoMs(fallback),
    base?.mcqFolders || [],
    local.mcqFolders || [],
    remote.mcqFolders || [],
    (_b, l, r) => {
      const primary = preferRemote ? r : l;
      const titles = Array.from(new Set([...(l.deckTitles || []), ...(r.deckTitles || [])]));
      return {
        ...primary,
        deckIds: Array.from(new Set([...l.deckIds, ...r.deckIds])),
        ...(titles.length > 0 ? { deckTitles: titles } : {}),
      };
    }
  );

  const plannerGroups = reconcileCollection<PlannerGroupItem>(
    'pgrp',
    (g) => g.id,
    (g) => g.name,
    (_g, fallback) => parseIsoMs(fallback),
    base?.plannerGroups || [],
    local.plannerGroups || [],
    remote.plannerGroups || [],
    (_b, l, r) => (preferRemote ? r : l)
  );

  const sharedFlashcardRefs = reconcileCollection<SharedFlashcardLink>(
    'sref',
    (sr) => sr.shareId || sr.scopeKey,
    (sr) => sr.title,
    (sr, fallback) => parseIsoMs(sr.lastPublishedAt) || parseIsoMs(fallback),
    base?.sharedFlashcardRefs || [],
    local.sharedFlashcardRefs || [],
    remote.sharedFlashcardRefs || [],
    (_b, l, r) => (parseIsoMs(r.lastPublishedAt) >= parseIsoMs(l.lastPublishedAt) ? r : l)
  );

  const studyLog = reconcileCollection<StudyLogEntry>(
    'log',
    (l) => l.id,
    (l) => l.note || l.date,
    (l, fallback) => parseIsoMs(l.date) || parseIsoMs(fallback),
    base?.studyLog || [],
    local.studyLog || [],
    remote.studyLog || [],
    (_b, l, r) => ((Number(r.mins) || 0) >= (Number(l.mins) || 0) ? r : l)
  );

  const paperScores = reconcileCollection<PastPaperScore>(
    'score',
    (s) => s.id,
    (s) => s.paper,
    (s, fallback) => parseIsoMs(s.date) || parseIsoMs(fallback),
    base?.paperScores || [],
    local.paperScores || [],
    remote.paperScores || [],
    (_b, l, r) => (preferRemote ? r : l)
  );

  const customCountdowns = reconcileCollection<CustomCountdownItem>(
    'cd',
    (c) => c.id,
    (c) => c.title,
    (c, fallback) => parseIsoMs(c.date) || parseIsoMs(fallback),
    base?.customCountdowns || [],
    local.customCountdowns || [],
    remote.customCountdowns || [],
    (_b, l, r) => (preferRemote ? r : l)
  );

  // Merge mcqSubjects string list respecting mcqs:* tombstones
  const baseMcqSet = new Set((base?.mcqSubjects || []).map((s) => s.trim().toLowerCase()).filter(Boolean));
  const localMcqMap = new Map((local.mcqSubjects || []).map((s) => [s.trim().toLowerCase(), s.trim()]));
  const remoteMcqMap = new Map((remote.mcqSubjects || []).map((s) => [s.trim().toLowerCase(), s.trim()]));
  const mcqSubjects: string[] = [];
  for (const key of new Set([...localMcqMap.keys(), ...remoteMcqMap.keys()])) {
    if (!key) continue;
    const inL = localMcqMap.has(key);
    const inR = remoteMcqMap.has(key);
    if (inL && inR) {
      delete mergedTombstonesRaw[`mcqs:${key}`];
      mcqSubjects.push((preferRemote ? remoteMcqMap.get(key) : localMcqMap.get(key))!);
    } else if (inL && !inR) {
      if (!baseMcqSet.has(key) && !remote.deletedIds?.[`mcqs:${key}`]) {
        mcqSubjects.push(localMcqMap.get(key)!);
      }
    } else if (!inL && inR) {
      if (!baseMcqSet.has(key) && !local.deletedIds?.[`mcqs:${key}`]) {
        mcqSubjects.push(remoteMcqMap.get(key)!);
      }
    }
  }

  const pickScalar = <V>(bVal: V | undefined, lVal: V, rVal: V, conflictMsg?: string): V => {
    if (stableEqual(lVal, rVal)) return lVal;
    if (base && stableEqual(lVal, bVal)) return rVal;
    if (base && stableEqual(rVal, bVal)) return lVal;
    if (conflictMsg) conflictSummary.push(conflictMsg);
    return preferRemote ? rVal : lVal;
  };

  const plannerPrefs = pickScalar(
    base?.plannerPrefs,
    local.plannerPrefs,
    remote.plannerPrefs,
    'Planner schedule preferences changed on multiple devices'
  );
  const dailyGoalMinutes = pickScalar(
    base?.dailyGoalMinutes,
    local.dailyGoalMinutes,
    remote.dailyGoalMinutes
  );
  const scratchpad = pickScalar(
    base?.scratchpad,
    local.scratchpad,
    remote.scratchpad,
    local.scratchpad?.trim() && remote.scratchpad?.trim()
      ? 'Dashboard scratchpad edited on multiple devices'
      : undefined
  );
  const dailyStudyTasks = pickScalar(
    base?.dailyStudyTasks,
    local.dailyStudyTasks,
    remote.dailyStudyTasks
  );
  const homeLayout = pickScalar(base?.homeLayout, local.homeLayout, remote.homeLayout);
  const homeLayoutVersion = Math.max(
    local.homeLayoutVersion ?? 0,
    remote.homeLayoutVersion ?? 0,
    HOME_LAYOUT_VERSION
  );
  const homeWidgets = pickScalar(base?.homeWidgets, local.homeWidgets, remote.homeWidgets);
  const calendarPrefs = pickScalar(base?.calendarPrefs, local.calendarPrefs, remote.calendarPrefs);
  const plannerViewPrefs = pickScalar(
    base?.plannerViewPrefs,
    local.plannerViewPrefs,
    remote.plannerViewPrefs
  );

  const lastStudyDate =
    remote.lastStudyDate && (!local.lastStudyDate || remote.lastStudyDate > local.lastStudyDate)
      ? remote.lastStudyDate
      : local.lastStudyDate;

  const normalizedDeleted = normalizeTombstoneMap(mergedTombstonesRaw);

  const merged = normalizeWorkspace({
    version: 2,
    subjects,
    topics,
    noteFolders,
    flashcards,
    deckGroups,
    mcqSubjects,
    mcqFolders,
    mcqFoldersInitialized: true,
    sharedFlashcardRefs,
    todos,
    plannerGroups,
    calendarBlocks,
    plannerPrefs,
    studyMinutesLogged: Math.max(local.studyMinutesLogged || 0, remote.studyMinutesLogged || 0),
    studyStreakDays: Math.max(local.studyStreakDays || 0, remote.studyStreakDays || 0),
    lastStudyDate,
    dailyGoalMinutes,
    scratchpad,
    studyLog,
    paperScores,
    customCountdowns,
    dailyStudyTasks,
    homeWidgets,
    homeLayout,
    homeLayoutVersion,
    ...(calendarPrefs ? { calendarPrefs } : {}),
    ...(plannerViewPrefs ? { plannerViewPrefs } : {}),
    ...(normalizedDeleted ? { deletedIds: normalizedDeleted } : {}),
    updatedAt: new Date().toISOString(),
  });

  return {
    merged,
    hadConflict: conflictSummary.length > 0,
    conflictSummary,
    localChangedFromBase,
    remoteChangedFromBase,
  };
}

const SYNC_BASE_PREFIX = 'studydeck_sync_base_v1_';
const SYNC_PENDING_PREFIX = 'studydeck_sync_pending_v1_';
const SYNC_CONFLICTS_PREFIX = 'studydeck_sync_conflicts_v1_';

export function loadSyncBaseWorkspace(uid: string): WorkspaceData | null {
  if (typeof localStorage === 'undefined' || !uid) return null;
  try {
    const raw = localStorage.getItem(`${SYNC_BASE_PREFIX}${uid}`);
    if (!raw) return null;
    return normalizeWorkspace(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function saveSyncBaseWorkspace(uid: string, ws: WorkspaceData): void {
  if (typeof localStorage === 'undefined' || !uid) return;
  try {
    localStorage.setItem(`${SYNC_BASE_PREFIX}${uid}`, JSON.stringify(ws));
  } catch {
    // ignore storage quota errors
  }
}

export function clearSyncBaseWorkspace(uid: string): void {
  if (typeof localStorage === 'undefined' || !uid) return;
  try {
    localStorage.removeItem(`${SYNC_BASE_PREFIX}${uid}`);
  } catch {
    // ignore
  }
}

export function hasPendingLocalSync(uid: string): boolean {
  if (typeof localStorage === 'undefined' || !uid) return false;
  try {
    return localStorage.getItem(`${SYNC_PENDING_PREFIX}${uid}`) === '1';
  } catch {
    return false;
  }
}

export function setPendingLocalSync(uid: string, pending: boolean): void {
  if (typeof localStorage === 'undefined' || !uid) return;
  try {
    if (pending) localStorage.setItem(`${SYNC_PENDING_PREFIX}${uid}`, '1');
    else localStorage.removeItem(`${SYNC_PENDING_PREFIX}${uid}`);
  } catch {
    // ignore
  }
}

function slimSnapshotForBackup(ws: WorkspaceData): WorkspaceData {
  return {
    ...ws,
    topics: ws.topics.map((t) =>
      t.notes.originalHtml || t.notes.legacyHtml
        ? { ...t, notes: { ...t.notes, originalHtml: undefined, legacyHtml: undefined } }
        : t
    ),
  };
}

export function loadLocalConflictBackups(uid: string): WorkspaceConflictRecord[] {
  if (typeof localStorage === 'undefined' || !uid) return [];
  try {
    const raw = localStorage.getItem(`${SYNC_CONFLICTS_PREFIX}${uid}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as WorkspaceConflictRecord[]) : [];
  } catch {
    return [];
  }
}

export function saveLocalConflictBackup(uid: string, record: WorkspaceConflictRecord): void {
  if (typeof localStorage === 'undefined' || !uid) return;
  const existing = loadLocalConflictBackups(uid).filter((r) => r.id !== record.id);
  const next = [record, ...existing].slice(0, 5);
  try {
    localStorage.setItem(`${SYNC_CONFLICTS_PREFIX}${uid}`, JSON.stringify(next));
  } catch {
    try {
      const slimmed = next.map((r) => ({
        ...r,
        localSnapshot: slimSnapshotForBackup(r.localSnapshot),
        remoteSnapshot: slimSnapshotForBackup(r.remoteSnapshot),
      }));
      localStorage.setItem(`${SYNC_CONFLICTS_PREFIX}${uid}`, JSON.stringify(slimmed));
    } catch {
      // ignore if still over quota
    }
  }
}

export function dismissLocalConflictBackup(uid: string, conflictId: string): void {
  if (typeof localStorage === 'undefined' || !uid) return;
  const next = loadLocalConflictBackups(uid).filter((r) => r.id !== conflictId);
  try {
    if (next.length === 0) localStorage.removeItem(`${SYNC_CONFLICTS_PREFIX}${uid}`);
    else localStorage.setItem(`${SYNC_CONFLICTS_PREFIX}${uid}`, JSON.stringify(next));
  } catch {
    // ignore
  }
}

export function mergeWorkspaces(base: WorkspaceData, incoming: WorkspaceData): WorkspaceData {
  const next = normalizeWorkspace(base);
  const subjIdRemap = new Map<string, string>();
  const topicIdRemap = new Map<string, string>();

  for (const s of incoming.subjects) {
    const match = next.subjects.find((x) => x.name.toLowerCase() === s.name.toLowerCase());
    if (match) {
      subjIdRemap.set(s.id, match.id);
      if (!match.examDate && s.examDate) match.examDate = s.examDate;
      if (s.hasTimeline) match.hasTimeline = true;
    } else {
      const cloned: StudySubject = { ...s };
      next.subjects.push(cloned);
      subjIdRemap.set(s.id, cloned.id);
    }
  }

  const pendingParentLinks: Array<{ mergedTopicId: string; rawIncomingParentId: string }> = [];

  for (const t of incoming.topics) {
    const mappedSubjId = subjIdRemap.get(t.subjectId) || t.subjectId;
    const match = next.topics.find(
      (x) =>
        x.subjectId === mappedSubjId &&
        x.name.toLowerCase() === t.name.toLowerCase() &&
        Boolean(x.noteOnly) === Boolean(t.noteOnly) &&
        !(Boolean(x.taskOnly) && !t.taskOnly && Boolean(t.noteOnly))
    );
    if (match) {
      topicIdRemap.set(t.id, match.id);
      if (!match.parentTopicId && t.parentTopicId) {
        pendingParentLinks.push({
          mergedTopicId: match.id,
          rawIncomingParentId: t.parentTopicId,
        });
      }
      if (match.confidence === undefined && t.confidence !== undefined) {
        match.confidence = t.confidence;
        if (t.completed) match.completed = true;
      } else if (!match.completed && t.completed) {
        match.completed = true;
      }
      if (!match.notes.summary && t.notes.summary) match.notes.summary = t.notes.summary;
      if (!match.notes.workedExample && t.notes.workedExample) {
        match.notes.workedExample = t.notes.workedExample;
      }
      if (!match.notes.examTip && t.notes.examTip) match.notes.examTip = t.notes.examTip;
      if (!match.notes.legacyHtml && t.notes.legacyHtml) {
        match.notes.legacyHtml = t.notes.legacyHtml;
      }
      if (!match.notes.originalHtml && t.notes.originalHtml) {
        match.notes.originalHtml = t.notes.originalHtml;
      }
      if (match.notes.preferOriginalFormat === undefined && t.notes.preferOriginalFormat !== undefined) {
        match.notes.preferOriginalFormat = t.notes.preferOriginalFormat;
      }
      if (!match.notes.accentColor && t.notes.accentColor) {
        match.notes.accentColor = t.notes.accentColor;
      }
      if (t.notes.sections.some((sec) => sec.points.length > 0)) {
        const existingHeadings = new Set(match.notes.sections.map((sec) => sec.heading.toLowerCase()));
        for (const sec of t.notes.sections) {
          if (sec.points.length > 0 && !existingHeadings.has(sec.heading.toLowerCase())) {
            match.notes.sections.push({ ...sec, id: makeNoteId('sec') });
          }
        }
      }
      if (t.notes.keyTerms.length > 0) {
        const existingTerms = new Set(match.notes.keyTerms.map((k) => k.term.toLowerCase()));
        for (const kt of t.notes.keyTerms) {
          if (!existingTerms.has(kt.term.toLowerCase())) {
            match.notes.keyTerms.push({ ...kt, id: makeNoteId('term') });
          }
        }
      }
      if (t.timelineEvents && t.timelineEvents.length > 0) {
        const curEvs = [...(match.timelineEvents || [])];
        const existingEvKeys = new Set(
          curEvs.map((ev) => `${ev.date.trim().toLowerCase()}::${ev.title.trim().toLowerCase()}`)
        );
        for (const ev of t.timelineEvents) {
          const key = `${ev.date.trim().toLowerCase()}::${ev.title.trim().toLowerCase()}`;
          if (!existingEvKeys.has(key)) {
            existingEvKeys.add(key);
            curEvs.push({ ...ev, id: makeId('tl') });
          }
        }
        match.timelineEvents = curEvs;
      }
    } else {
      const cloned: StudyTopic = { ...t, subjectId: mappedSubjId };
      next.topics.push(cloned);
      topicIdRemap.set(t.id, cloned.id);
      if (t.parentTopicId) {
        pendingParentLinks.push({
          mergedTopicId: cloned.id,
          rawIncomingParentId: t.parentTopicId,
        });
      }
    }
  }

  if (pendingParentLinks.length > 0) {
    const linkMap = new Map(
      pendingParentLinks.map((p) => [
        p.mergedTopicId,
        topicIdRemap.get(p.rawIncomingParentId) || p.rawIncomingParentId,
      ])
    );
    next.topics = sanitizeTopicParents(
      next.topics.map((t) => {
        const resolvedParentId = linkMap.get(t.id);
        return resolvedParentId ? { ...t, parentTopicId: resolvedParentId } : t;
      })
    );
  } else {
    next.topics = sanitizeTopicParents(next.topics);
  }

  for (const c of incoming.flashcards) {
    const mappedSubjId = subjIdRemap.get(c.subjectId) || c.subjectId;
    const mappedTopicId = c.topicId ? topicIdRemap.get(c.topicId) || c.topicId : undefined;
    const dup = next.flashcards.some(
      (x) => x.q.trim().toLowerCase() === c.q.trim().toLowerCase() && x.subjectId === mappedSubjId
    );
    if (!dup) {
      next.flashcards.push({
        ...c,
        id: makeId('fc'),
        subjectId: mappedSubjId,
        ...(mappedTopicId ? { topicId: mappedTopicId } : { topicId: undefined }),
      });
    }
  }

  for (const grp of incoming.deckGroups || []) {
    const mappedSubjId = subjIdRemap.get(grp.subjectId) || grp.subjectId;
    const mappedTopics = Array.isArray(grp.linkedTopicIds)
      ? Array.from(
          new Set(grp.linkedTopicIds.map((tid) => topicIdRemap.get(tid) || tid).filter(Boolean))
        )
      : undefined;
    const existing = (next.deckGroups || []).find(
      (x) =>
        x.subjectId === mappedSubjId &&
        x.name.trim().toLowerCase() === grp.name.trim().toLowerCase()
    );
    if (existing) {
      existing.sectionNames = Array.from(
        new Set([...existing.sectionNames, ...grp.sectionNames])
      );
      if (mappedTopics && mappedTopics.length > 0) {
        existing.linkedTopicIds = Array.from(
          new Set([...(existing.linkedTopicIds || []), ...mappedTopics])
        );
      }
    } else {
      next.deckGroups = [
        ...(next.deckGroups || []),
        {
          ...grp,
          id: makeId('grp'),
          subjectId: mappedSubjId,
          sectionNames: [...grp.sectionNames],
          ...(mappedTopics && mappedTopics.length > 0 ? { linkedTopicIds: mappedTopics } : {}),
        },
      ];
    }
  }

  if (incoming.mcqSubjects && incoming.mcqSubjects.length > 0) {
    next.mcqSubjects = Array.from(
      new Set([...(next.mcqSubjects || []), ...incoming.mcqSubjects.map((s) => s.trim()).filter(Boolean)])
    );
  }

  for (const mf of incoming.mcqFolders || []) {
    const existing = (next.mcqFolders || []).find(
      (x) =>
        x.subject.trim().toLowerCase() === mf.subject.trim().toLowerCase() &&
        x.name.trim().toLowerCase() === mf.name.trim().toLowerCase()
    );
    if (existing) {
      existing.deckIds = Array.from(new Set([...existing.deckIds, ...mf.deckIds]));
      if (mf.deckTitles && mf.deckTitles.length > 0) {
        const seen = new Set((existing.deckTitles || []).map((t) => t.trim().toLowerCase()));
        const merged = [...(existing.deckTitles || [])];
        for (const t of mf.deckTitles) {
          const clean = t.trim();
          if (!clean || seen.has(clean.toLowerCase())) continue;
          seen.add(clean.toLowerCase());
          merged.push(clean);
        }
        existing.deckTitles = merged;
      }
    } else {
      next.mcqFolders = [
        ...(next.mcqFolders || []),
        {
          ...mf,
          id: makeId('mcqf'),
          deckIds: [...mf.deckIds],
          ...(mf.deckTitles && mf.deckTitles.length > 0 ? { deckTitles: [...mf.deckTitles] } : {}),
        },
      ];
    }
  }
  next.mcqFoldersInitialized = true;

  for (const ref of incoming.sharedFlashcardRefs || []) {
    const mappedSubjId = subjIdRemap.get(ref.subjectId) || ref.subjectId;
    const mappedTopicIds = Array.isArray(ref.topicIds)
      ? Array.from(new Set(ref.topicIds.map((tid) => topicIdRemap.get(tid) || tid).filter(Boolean)))
      : undefined;
    const mappedScopeKey = ref.scopeKey.startsWith('subject::')
      ? `subject::${mappedSubjId}`
      : ref.scopeKey.startsWith('topic::')
      ? `topic::${topicIdRemap.get(ref.scopeKey.slice(7)) || ref.scopeKey.slice(7)}`
      : ref.scopeKey.startsWith('section::')
      ? `section::${mappedSubjId}::${ref.scopeKey.split('::').slice(2).join('::')}`
      : ref.scopeKey;
    const existingRefs = next.sharedFlashcardRefs || [];
    if (!existingRefs.some((x) => x.shareId === ref.shareId || x.scopeKey === mappedScopeKey)) {
      next.sharedFlashcardRefs = [
        ...existingRefs,
        {
          ...ref,
          subjectId: mappedSubjId,
          scopeKey: mappedScopeKey,
          ...(mappedTopicIds && mappedTopicIds.length > 0 ? { topicIds: mappedTopicIds } : {}),
        },
      ];
    }
  }

  if (Array.isArray(incoming.plannerGroups) && incoming.plannerGroups.length > 0) {
    const mergedGroups = [...normalizePlannerGroups(next.plannerGroups)];
    for (const grp of normalizePlannerGroups(incoming.plannerGroups)) {
      if (!mergedGroups.some((g) => g.id === grp.id || g.name.toLowerCase() === grp.name.toLowerCase())) {
        mergedGroups.push({ ...grp });
      }
    }
    next.plannerGroups = mergedGroups;
  }

  for (const td of incoming.todos) {
    const mappedSubjId = td.subjectId ? subjIdRemap.get(td.subjectId) || td.subjectId : undefined;
    const dup = next.todos.some(
      (x) =>
        x.title.trim().toLowerCase() === td.title.trim().toLowerCase() &&
        x.dueDate === td.dueDate &&
        (x.category || undefined) === (td.category || undefined)
    );
    if (!dup) {
      next.todos.push({ ...td, id: makeId('todo'), subjectId: mappedSubjId });
    }
  }

  for (const blk of incoming.calendarBlocks) {
    const mappedSubjId = blk.subjectId ? subjIdRemap.get(blk.subjectId) || blk.subjectId : undefined;
    const mappedTopicId = blk.topicId ? topicIdRemap.get(blk.topicId) || blk.topicId : undefined;
    const dup = next.calendarBlocks.some(
      (x) => x.date === blk.date && x.startTime === blk.startTime && x.title === blk.title
    );
    if (!dup) {
      next.calendarBlocks.push({
        ...blk,
        id: makeId('blk'),
        subjectId: mappedSubjId,
        topicId: mappedTopicId,
      });
    }
  }

  if (incoming.studyLog && incoming.studyLog.length > 0) {
    const curLog = [...(next.studyLog || [])];
    const logKeys = new Set(
      curLog.map(
        (l) => `${l.date}::${l.time || ''}::${l.mins}::${l.subjectId || ''}::${(l.note || '').trim()}`
      )
    );
    for (const l of incoming.studyLog) {
      const mappedSubjId = l.subjectId ? subjIdRemap.get(l.subjectId) || l.subjectId : undefined;
      const key = `${l.date}::${l.time || ''}::${l.mins}::${mappedSubjId || ''}::${(l.note || '').trim()}`;
      if (!logKeys.has(key)) {
        logKeys.add(key);
        curLog.push({
          ...l,
          id: makeId('log'),
          ...(mappedSubjId ? { subjectId: mappedSubjId } : {}),
        });
      }
    }
    next.studyLog = curLog;
  }

  if (incoming.paperScores && incoming.paperScores.length > 0) {
    const curScores = [...(next.paperScores || [])];
    for (const sc of incoming.paperScores) {
      const mappedSubjId = sc.subjectId ? subjIdRemap.get(sc.subjectId) || sc.subjectId : undefined;
      const dup = curScores.some(
        (x) =>
          x.paper === sc.paper &&
          x.date === sc.date &&
          x.mark === sc.mark &&
          x.total === sc.total &&
          x.subjectId === mappedSubjId
      );
      if (!dup) {
        curScores.push({
          ...sc,
          id: makeId('score'),
          ...(mappedSubjId ? { subjectId: mappedSubjId } : {}),
        });
      }
    }
    next.paperScores = curScores;
  }

  if (incoming.customCountdowns && incoming.customCountdowns.length > 0) {
    const curCountdowns: CustomCountdownItem[] = [...(next.customCountdowns || [])];
    for (const cd of incoming.customCountdowns) {
      if (!curCountdowns.some((x) => x.title === cd.title && x.date === cd.date)) {
        curCountdowns.push({ ...cd, id: makeId('cd') });
      }
    }
    next.customCountdowns = curCountdowns;
  }

  if (incoming.dailyStudyTasks && incoming.dailyStudyTasks.items.length > 0) {
    const mappedItems = incoming.dailyStudyTasks.items.map((it) => ({
      ...it,
      id: makeId('dt'),
      subjectId: subjIdRemap.get(it.subjectId) || it.subjectId,
      ...(it.topicId ? { topicId: topicIdRemap.get(it.topicId) || it.topicId } : {}),
    }));
    if (!next.dailyStudyTasks || next.dailyStudyTasks.date <= incoming.dailyStudyTasks.date) {
      next.dailyStudyTasks = {
        date: incoming.dailyStudyTasks.date,
        items: mappedItems,
      };
    }
  }

  if (incoming.plannerPrefs) {
    const basePrefs = next.plannerPrefs;
    const baseIsDefault =
      !basePrefs ||
      (basePrefs.weekdayStart === DEFAULT_PLANNER_PREFS.weekdayStart &&
        basePrefs.weekendStart === DEFAULT_PLANNER_PREFS.weekendStart &&
        JSON.stringify(basePrefs.availHours) === JSON.stringify(DEFAULT_PLANNER_PREFS.availHours));
    if (baseIsDefault) {
      next.plannerPrefs = {
        weekdayStart: incoming.plannerPrefs.weekdayStart,
        weekendStart: incoming.plannerPrefs.weekendStart,
        availHours: [...incoming.plannerPrefs.availHours],
      };
    }
  }

  if (incoming.lastStudyDate && (!next.lastStudyDate || incoming.lastStudyDate > next.lastStudyDate)) {
    next.lastStudyDate = incoming.lastStudyDate;
  }

  next.studyMinutesLogged = Math.max(next.studyMinutesLogged, incoming.studyMinutesLogged);
  next.studyStreakDays = Math.max(next.studyStreakDays, incoming.studyStreakDays);
  next.updatedAt = new Date().toISOString();
  return next;
}

export function buildDeckSnapshot(ws: WorkspaceData): DeckSnapshot {
  const now = Date.now();
  const subjMap = new Map(ws.subjects.map((s) => [s.id, s]));
  const topicMap = new Map(ws.topics.map((t) => [t.id, t]));

  const subjects: DeckSubject[] = ws.subjects.map((s) => ({
    id: s.id,
    n: s.name,
    kind: s.hasTimeline ? 'tl' : 'doc',
    custom: true,
  }));

  const topics: DeckTopic[] = ws.topics.map((t) => {
    const s = subjMap.get(t.subjectId);
    return {
      id: t.id,
      name: t.name,
      label: t.name,
      subjId: t.subjectId,
      subjName: s?.name || 'General',
      views: {
        notes: true,
        timeline: Boolean(s?.hasTimeline || (t.timelineEvents && t.timelineEvents.length > 0)),
        mindmap: false,
      },
    };
  });

  const secMap = new Map<string, DeckSection>();
  const cards: DeckFlashcard[] = ws.flashcards.map((c) => {
    const s = subjMap.get(c.subjectId);
    const t = c.topicId ? topicMap.get(c.topicId) : undefined;
    const secName = (c.sectionName || t?.name || 'Core Deck').trim() || 'Core Deck';
    const secId = `${c.subjectId}__${t ? t.id : 'deck'}__${secName}`;
    if (!secMap.has(secId)) {
      secMap.set(secId, {
        id: secId,
        topicId: t ? t.id : '',
        name: secName,
        subjId: c.subjectId,
      });
    }
    return {
      id: c.id,
      secId,
      secName,
      topicId: t ? t.id : '',
      topicName: t ? t.name : '',
      subjId: c.subjectId,
      subjName: s?.name || 'General',
      q: c.q,
      a: c.a,
      box: c.box,
      flagged: c.flagged,
      due: c.dueAt <= now,
    };
  });

  return {
    subjects,
    topics,
    sections: Array.from(secMap.values()),
    cards,
    deckGroups: ws.deckGroups || [],
  };
}

/**
 * Custom spaced repetition (SM-2 style ease & overdue-bonus adaptive updater).
 * Rating: 1=Again, 2=Hard, 3=Good, 4=Easy
 */
export function applyFlashcardReview(
  card: StudyFlashcard,
  rating: 1 | 2 | 3 | 4
): StudyFlashcard {
  const now = Date.now();
  const HOUR = 3600 * 1000;
  const DAY = 24 * HOUR;

  const baseEase = typeof card.ease === 'number' && Number.isFinite(card.ease) ? card.ease : 2.5;
  const prevInterval =
    typeof card.intervalDays === 'number' && Number.isFinite(card.intervalDays)
      ? card.intervalDays
      : [0, 1, 2, 4, 8][card.box - 1] ?? 1;
  const prevReps = typeof card.reps === 'number' ? card.reps : card.box > 1 ? card.box : 0;
  const prevLapses = typeof card.lapses === 'number' ? card.lapses : 0;
  const elapsedDays = card.lastReviewedAt ? Math.max(0, (now - card.lastReviewedAt) / DAY) : 0;
  const overdueBonus =
    prevInterval > 0 && elapsedDays > prevInterval
      ? Math.min(0.35, ((elapsedDays - prevInterval) / prevInterval) * 0.2)
      : 0;

  let nextBox: 1 | 2 | 3 | 4 | 5 = card.box;
  let nextEase = baseEase;
  let nextIntervalDays = prevInterval;
  let nextReps = prevReps;
  let nextLapses = prevLapses;
  let nextDueAt = now;

  if (rating === 1) {
    nextBox = 1;
    nextEase = Math.max(1.3, Number((baseEase - 0.2).toFixed(2)));
    nextIntervalDays = 0;
    nextReps = 0;
    nextLapses = prevLapses + 1;
    nextDueAt = now; // Immediately due in current session queue
  } else if (rating === 2) {
    nextBox = Math.max(1, card.box) as 1 | 2 | 3 | 4 | 5;
    nextEase = Math.max(1.3, Number((baseEase - 0.14).toFixed(2)));
    nextIntervalDays = prevInterval > 0 ? Math.min(60, Math.max(0.5, prevInterval * 1.2)) : 0.5;
    nextReps = prevReps + 1;
    nextDueAt = now + Math.round(nextIntervalDays * DAY);
  } else if (rating === 3) {
    nextBox = Math.min(5, card.box + 1) as 1 | 2 | 3 | 4 | 5;
    nextEase = Math.min(3.2, Number((baseEase + 0.02).toFixed(2)));
    nextReps = prevReps + 1;
    if (prevReps === 0) {
      nextIntervalDays = 1;
    } else if (prevReps === 1) {
      nextIntervalDays = 3;
    } else {
      const effectiveBase = Math.max(prevInterval, elapsedDays * 0.75);
      nextIntervalDays = Math.min(
        180,
        Math.max(prevInterval + 1, Math.round(effectiveBase * nextEase * (1 + overdueBonus) * 10) / 10)
      );
    }
    nextDueAt = now + Math.round(nextIntervalDays * DAY);
  } else {
    nextBox = Math.min(5, card.box + 2) as 1 | 2 | 3 | 4 | 5;
    nextEase = Math.min(3.4, Number((baseEase + 0.15).toFixed(2)));
    nextReps = prevReps + 1;
    if (prevReps === 0) {
      nextIntervalDays = 4;
    } else {
      const effectiveBase = Math.max(prevInterval, elapsedDays * 0.85);
      nextIntervalDays = Math.min(
        240,
        Math.max(prevInterval + 2, Math.round(effectiveBase * nextEase * 1.3 * (1 + overdueBonus) * 10) / 10)
      );
    }
    nextDueAt = now + Math.round(nextIntervalDays * DAY);
  }

  return {
    ...card,
    box: nextBox,
    dueAt: nextDueAt,
    lastReviewedAt: now,
    intervalDays: nextIntervalDays,
    ease: nextEase,
    lapses: nextLapses,
    reps: nextReps,
  };
}

function timeToMinutes(hhmm: string, fallback: number): number {
  const [h, m] = (hhmm || '').split(':').map(Number);
  if (Number.isFinite(h) && Number.isFinite(m)) return h * 60 + m;
  return fallback;
}

function minutesToTime(totalMins: number): string {
  const clamped = Math.max(0, Math.min(23 * 60 + 55, Math.round(totalMins)));
  const hh = String(Math.floor(clamped / 60)).padStart(2, '0');
  const mm = String(clamped % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

/**
 * Builds a clean, balanced subject-only revision timetable (no subtopics) ahead of upcoming exams,
 * respecting busy blocks, manual sessions, done blocks, exam dates, daily hours, and start times.
 * Never removes exam dates, busy blocks, done sessions, or manually added/moved sessions.
 */
export function autoGenerateStudySchedule(
  ws: WorkspaceData,
  opts?: {
    sessionsPerDay?: number;
    durationMins?: number;
    daysAhead?: number;
    startDate?: string;
    preferredStartTime?: string;
    weekdayStart?: string;
    weekendStart?: string;
    availHours?: number[];
    breakMins?: number;
    subjectIds?: string[];
    subjectWeights?: Record<string, number>;
    boostCloseExams?: boolean;
    avoidBackToBack?: boolean;
    maxSameSubjectPerDay?: number;
  }
): CalendarStudyBlock[] {
  const allSubjects = ws.subjects;
  if (allSubjects.length === 0) return ws.calendarBlocks;

  const allowedSet =
    opts?.subjectIds && opts.subjectIds.length > 0 ? new Set(opts.subjectIds) : null;
  const activeSubjects = allowedSet
    ? allSubjects.filter((s) => allowedSet.has(s.id))
    : allSubjects;
  if (activeSubjects.length === 0) return ws.calendarBlocks;

  const baseDate = opts?.startDate
    ? new Date(`${opts.startDate}T12:00:00`)
    : new Date();
  if (Number.isNaN(baseDate.getTime())) return ws.calendarBlocks;
  const startIso = baseDate.toISOString().slice(0, 10);

  // ALWAYS preserve done, exam, busy, manually created/moved, or blocks before startIso
  const keepBlocks = ws.calendarBlocks.filter(
    (b) =>
      b.done ||
      b.kind === 'exam' ||
      b.kind === 'busy' ||
      b.manual ||
      b.date < startIso
  );

  // Gather latest exam date per subject (from both subjects[].examDate and calendarBlocks kind==='exam')
  const latestExamBySubj = new Map<string, string>();
  const allExams = getUnifiedExamsForWorkspace(allSubjects, ws.calendarBlocks);
  for (const ex of allExams) {
    if (!ex.subjectId) continue;
    const prev = latestExamBySubj.get(ex.subjectId);
    if (!prev || ex.date > prev) latestExamBySubj.set(ex.subjectId, ex.date);
  }

  const prefs = ws.plannerPrefs || DEFAULT_PLANNER_PREFS;
  const weekdayStartStr =
    opts?.weekdayStart || opts?.preferredStartTime || prefs.weekdayStart || '16:30';
  const weekendStartStr = opts?.weekendStart || prefs.weekendStart || '09:30';
  const availHours =
    opts?.availHours && opts.availHours.length === 7 ? opts.availHours : prefs.availHours;
  const durationMins = Math.max(15, Math.min(180, opts?.durationMins || 45));
  const daysAhead = Math.max(1, Math.min(90, opts?.daysAhead || 14));
  const breakMins = Math.max(0, Math.min(30, opts?.breakMins ?? 10));
  const boostCloseExams = opts?.boostCloseExams !== false;
  const avoidBackToBack = opts?.avoidBackToBack !== false;
  const maxSamePerDay = Math.max(1, opts?.maxSameSubjectPerDay ?? 2);

  // Track cumulative assigned minutes per subject for fair weighted distribution
  const assignedCount = new Map<string, number>();
  for (const s of activeSubjects) assignedCount.set(s.id, 0);

  // Precompute weak topic count per subject (gentle priority signal)
  const weakRatioBySubj = new Map<string, number>();
  for (const s of activeSubjects) {
    const sTopics = ws.topics.filter((t) => t.subjectId === s.id && !t.noteOnly);
    if (sTopics.length === 0) {
      weakRatioBySubj.set(s.id, 0);
    } else {
      const weak = sTopics.filter((t) => t.confidence === 1).length;
      weakRatioBySubj.set(s.id, weak / sTopics.length);
    }
  }

  const generated: CalendarStudyBlock[] = [];
  const startNoon = new Date(`${startIso}T12:00:00`).getTime();

  for (let d = 0; d < daysAhead; d++) {
    const dt = new Date(startNoon + d * 86400000);
    const dateStr = dt.toISOString().slice(0, 10);
    const dowMon0 = (dt.getDay() + 6) % 7; // Mon=0 .. Sun=6
    const dayHours = availHours[dowMon0] ?? 2;
    const capMins = opts?.sessionsPerDay
      ? opts.sessionsPerDay * durationMins
      : Math.floor(dayHours * 60);

    if (capMins < durationMins) continue;

    // Eligible subjects on this date (skip subjects whose last exam has already passed)
    const eligible = activeSubjects.filter((s) => {
      const lastExam = latestExamBySubj.get(s.id);
      if (!lastExam) return true;
      return dateStr <= lastExam;
    });
    if (eligible.length === 0) continue;

    // Account for manual/done/busy/exam blocks already on this date
    const dayExisting = keepBlocks.filter((b) => b.date === dateStr);
    const alreadyStudyMins = dayExisting
      .filter((b) => b.kind !== 'busy' && b.kind !== 'exam')
      .reduce((sum, b) => sum + (b.durationMins || 0), 0);

    const remainingCapMins = capMins - alreadyStudyMins;
    if (remainingCapMins < durationMins) continue;

    const occupied = dayExisting
      .map((b) => {
        const s = timeToMinutes(b.startTime, 9 * 60);
        const e = b.endTime ? timeToMinutes(b.endTime, s + b.durationMins) : s + b.durationMins;
        return { s, e };
      })
      .sort((a, b) => a.s - b.s);

    let cursorMin = timeToMinutes(dowMon0 >= 5 ? weekendStartStr : weekdayStartStr, 16 * 60 + 30);
    const endOfDayMin = 22 * 60;
    let usedMins = 0;
    let lastSubjId = '';
    const todayCount = new Map<string, number>();

    for (const b of dayExisting) {
      if (b.subjectId && b.kind !== 'busy' && b.kind !== 'exam') {
        todayCount.set(b.subjectId, (todayCount.get(b.subjectId) || 0) + 1);
      }
    }

    while (usedMins + durationMins <= remainingCapMins && cursorMin + durationMins <= endOfDayMin) {
      // Advance cursor past any overlapping block
      let shifted = true;
      while (shifted) {
        shifted = false;
        for (const iv of occupied) {
          if (cursorMin < iv.e && cursorMin + durationMins > iv.s) {
            cursorMin = iv.e + Math.min(breakMins, 10);
            shifted = true;
          }
        }
      }
      if (cursorMin + durationMins > endOfDayMin) break;

      // Score each eligible subject: higher weight / closer exam / fewer assigned so far wins
      const pickBest = (candidates: StudySubject[]): StudySubject | null => {
        if (candidates.length === 0) return null;
        let best = candidates[0];
        let bestScore = -Infinity;
        for (const s of candidates) {
          const baseWeight = opts?.subjectWeights?.[s.id] ?? s.weight ?? 2;
          let targetWeight = Math.max(0.5, baseWeight);
          targetWeight += (weakRatioBySubj.get(s.id) || 0) * 0.6;

          if (boostCloseExams) {
            const nextExam = allExams.find((ex) => ex.subjectId === s.id && ex.date >= dateStr);
            if (nextExam) {
              const exNoon = new Date(`${nextExam.date}T12:00:00`).getTime();
              const daysLeft = Math.max(0, Math.round((exNoon - dt.getTime()) / 86400000));
              if (daysLeft === 0) targetWeight *= 0.25; // Exam is today; lighten extra blocks
              else if (daysLeft <= 3) targetWeight *= 2.0;
              else if (daysLeft <= 7) targetWeight *= 1.65;
              else if (daysLeft <= 14) targetWeight *= 1.35;
              else if (daysLeft <= 30) targetWeight *= 1.15;
            }
          }

          const countSoFar = (assignedCount.get(s.id) || 0) + 0.5;
          const sameDayPenalty = (todayCount.get(s.id) || 0) * 0.45;
          const score = targetWeight / countSoFar - sameDayPenalty;
          if (score > bestScore) {
            bestScore = score;
            best = s;
          }
        }
        return best;
      };

      const underCap = eligible.filter((s) => (todayCount.get(s.id) || 0) < maxSamePerDay);
      const pool1 = underCap.length > 0 ? underCap : eligible;
      const pool2 =
        avoidBackToBack && pool1.length > 1
          ? pool1.filter((s) => s.id !== lastSubjId)
          : pool1;
      const picked = pickBest(pool2.length > 0 ? pool2 : pool1);
      if (!picked) break;

      generated.push({
        id: makeId('blk'),
        date: dateStr,
        startTime: minutesToTime(cursorMin),
        durationMins,
        title: picked.name,
        subjectId: picked.id,
        kind: 'revision',
        done: false,
      });

      occupied.push({ s: cursorMin, e: cursorMin + durationMins });
      occupied.sort((a, b) => a.s - b.s);
      assignedCount.set(picked.id, (assignedCount.get(picked.id) || 0) + 1);
      todayCount.set(picked.id, (todayCount.get(picked.id) || 0) + 1);
      lastSubjId = picked.id;
      usedMins += durationMins;
      cursorMin += durationMins + breakMins;
    }
  }

  return [...keepBlocks, ...generated];
}

export function addLoggedStudyMinutes(
  ws: WorkspaceData,
  minutes: number,
  opts?: { subjectId?: string; kind?: 'timer' | 'pomo' | 'manual' | 'recall'; note?: string }
): WorkspaceData {
  if (minutes <= 0) return ws;
  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  const time = now.toTimeString().slice(0, 5);
  const yesterday = new Date(Date.now() - 24 * 3600 * 1000).toISOString().slice(0, 10);
  let nextStreak = ws.studyStreakDays || 0;
  if (ws.lastStudyDate === today) {
    nextStreak = Math.max(1, nextStreak);
  } else if (ws.lastStudyDate === yesterday) {
    nextStreak += 1;
  } else {
    nextStreak = 1;
  }
  const existingLog = Array.isArray(ws.studyLog) ? ws.studyLog : [];
  return {
    ...ws,
    studyMinutesLogged: ws.studyMinutesLogged + minutes,
    studyStreakDays: nextStreak,
    lastStudyDate: today,
    studyLog: [
      ...existingLog,
      {
        id: makeId('log'),
        date: today,
        time,
        mins: Math.round(minutes),
        subjectId: opts?.subjectId,
        kind: opts?.kind || 'timer',
        note: opts?.note,
      },
    ],
    updatedAt: new Date().toISOString(),
  };
}

export function upsertActiveStudyMinute(
  ws: WorkspaceData,
  sessionId: string,
  addMinutes: number,
  opts?: { subjectId?: string; kind?: 'timer' | 'pomo' | 'manual' | 'recall'; note?: string }
): WorkspaceData {
  const wholeAdd = Math.round(addMinutes);
  if (wholeAdd <= 0 || !sessionId.trim()) return ws;
  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  const time = now.toTimeString().slice(0, 5);
  const yesterday = new Date(Date.now() - 24 * 3600 * 1000).toISOString().slice(0, 10);

  let nextStreak = ws.studyStreakDays || 0;
  if (ws.lastStudyDate === today) {
    nextStreak = Math.max(1, nextStreak);
  } else if (ws.lastStudyDate === yesterday) {
    nextStreak += 1;
  } else {
    nextStreak = 1;
  }

  const entryId = `${sessionId.trim()}::${today}`;
  const existingLog = Array.isArray(ws.studyLog) ? ws.studyLog : [];
  const existingIdx = existingLog.findIndex((l) => l.id === entryId);

  const nextLog =
    existingIdx >= 0
      ? existingLog.map((l, idx) =>
          idx === existingIdx
            ? {
                ...l,
                time,
                mins: (Number(l.mins) || 0) + wholeAdd,
                ...(opts?.subjectId ? { subjectId: opts.subjectId } : {}),
                ...(opts?.note ? { note: opts.note } : {}),
              }
            : l
        )
      : [
          ...existingLog,
          {
            id: entryId,
            date: today,
            time,
            mins: wholeAdd,
            subjectId: opts?.subjectId,
            kind: opts?.kind || 'recall',
            note: opts?.note,
          },
        ];

  return {
    ...ws,
    studyMinutesLogged: (ws.studyMinutesLogged || 0) + wholeAdd,
    studyStreakDays: nextStreak,
    lastStudyDate: today,
    studyLog: nextLog,
    updatedAt: new Date().toISOString(),
  };
}

export interface UnifiedExamItem {
  id: string;
  date: string;
  startTime: string;
  durationMins: number;
  title: string;
  displayLabel: string;
  subjectId?: string;
  subjectName?: string;
  subjectColor?: string;
  blockId?: string;
  isFallback: boolean;
}

/**
 * Returns deduplicated scheduled exam entries by merging `calendarBlocks` (kind === 'exam')
 * with `subjects[].examDate` fallback entries so an exam on the same date is never shown twice.
 */
export function getUnifiedExamsForWorkspace(
  subjects: StudySubject[],
  calendarBlocks: CalendarStudyBlock[]
): UnifiedExamItem[] {
  const subjById = new Map(subjects.map((s) => [s.id, s]));
  const out: UnifiedExamItem[] = [];
  const seenKeys = new Set<string>();
  const seenGenericSubjDates = new Set<string>();
  const seenTodoIds = new Set<string>();
  const coveredSubjDates = new Set<string>();

  const normalizeTitle = (title: string, subjName?: string): string => {
    let s = title.toLowerCase().trim();
    if (subjName) {
      const escaped = subjName.toLowerCase().trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (escaped) {
        s = s.replace(new RegExp(`^${escaped}\\s*[:\\-·]?\\s*`, 'i'), '');
      }
    }
    s = s.replace(/\b(exam|examination|test|quiz|mock|paper)\b/gi, '').replace(/[^a-z0-9]+/g, ' ').trim();
    return s;
  };

  for (const b of calendarBlocks) {
    if (b.kind !== 'exam' || isPracticeTitle(b.title) || !b.date || !/^\d{4}-\d{2}-\d{2}$/.test(b.date)) continue;
    if (b.todoId) {
      if (seenTodoIds.has(b.todoId)) continue;
      seenTodoIds.add(b.todoId);
    }
    const rawTitle = (b.title || 'Exam').trim();
    const lowerRaw = rawTitle.toLowerCase();
    const resolvedSubj =
      (b.subjectId && subjById.get(b.subjectId)) ||
      subjects.find((s) => s.name && lowerRaw.includes(s.name.toLowerCase()));

    const effectiveTitle = rawTitle === 'Exam' && resolvedSubj ? `${resolvedSubj.name} Exam` : rawTitle;
    const norm = normalizeTitle(effectiveTitle, resolvedSubj?.name);
    const subjKey = resolvedSubj?.id || b.subjectId || '';
    const startNorm = (b.startTime || '09:00').trim();

    // Prevent generic "Subject Exam" from duplicating another exam block on the same date/subject
    const exactKey = `${b.date}::${subjKey}::${norm}::${startNorm}`;
    const noTimeKey = `${b.date}::${subjKey}::${norm}`;
    const looseTitleKey = `${b.date}::${norm}`;
    const genericSubjKey = subjKey ? `${b.date}::${subjKey}` : '';

    if (seenKeys.has(exactKey) || seenKeys.has(noTimeKey) || (norm && seenKeys.has(looseTitleKey))) continue;
    if (norm === '' && genericSubjKey && seenGenericSubjDates.has(genericSubjKey)) continue;

    seenKeys.add(exactKey);
    seenKeys.add(noTimeKey);
    if (norm) seenKeys.add(looseTitleKey);
    if (genericSubjKey) {
      seenGenericSubjDates.add(genericSubjKey);
    }

    if (b.subjectId) coveredSubjDates.add(`${b.subjectId}::${b.date}`);
    if (resolvedSubj) coveredSubjDates.add(`${resolvedSubj.id}::${b.date}`);
    for (const s of subjects) {
      if (s.examDate === b.date && lowerRaw.includes(s.name.toLowerCase())) {
        coveredSubjDates.add(`${s.id}::${b.date}`);
      }
    }

    const displayLabel =
      resolvedSubj && !effectiveTitle.toLowerCase().includes(resolvedSubj.name.toLowerCase())
        ? `${resolvedSubj.name} · ${effectiveTitle}`
        : effectiveTitle;

    out.push({
      id: b.id,
      date: b.date,
      startTime: startNorm,
      durationMins: Number(b.durationMins) || 90,
      title: effectiveTitle,
      displayLabel,
      subjectId: resolvedSubj?.id || b.subjectId,
      subjectName: resolvedSubj?.name,
      subjectColor: resolvedSubj?.color,
      blockId: b.id,
      isFallback: false,
    });
  }

  for (const s of subjects) {
    if (!s.examDate || !/^\d{4}-\d{2}-\d{2}$/.test(s.examDate)) continue;
    if (coveredSubjDates.has(`${s.id}::${s.examDate}`)) continue;
    coveredSubjDates.add(`${s.id}::${s.examDate}`);
    out.push({
      id: `subj_exam_${s.id}`,
      date: s.examDate,
      startTime: '09:00',
      durationMins: 90,
      title: `${s.name} Exam`,
      displayLabel: `${s.name} Exam`,
      subjectId: s.id,
      subjectName: s.name,
      subjectColor: s.color,
      isFallback: true,
    });
  }

  return out.sort((a, b) => a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime));
}
