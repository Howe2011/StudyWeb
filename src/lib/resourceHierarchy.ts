/**
 * Shared, read-only derived hierarchical resource model for StudyWeb.
 *
 * Powers BOTH:
 * - All Resources (`LibraryView.tsx`) hierarchical file explorer & flat all-items view
 * - AI Context Selector (`HierarchicalContextPicker.tsx` inside composer popover & context drawer)
 *
 * Design guarantees:
 * - ZERO duplicate resource storage — derived purely from existing canonical IDs.
 * - NEVER modifies resource IDs, content, folder ownership, or `noteParentTopicId`.
 * - Preserves separate folder provenance across `noteFolders`, `deckGroups`, and `mcqFolders`.
 *   Identically named folders from different systems NEVER collide or merge.
 * - Pure TypeScript with explicit `.ts` relative imports so Node/tsx tests run directly.
 */

import {
  buildContentLibraryItems,
  LibraryFolderSource,
  LibraryItemType,
  UnifiedLibraryItem,
} from './contentLibrary.ts';
import { UNCATEGORIZED_SUBJECT_ID, UNCATEGORIZED_SUBJECT_LABEL } from '../domain/resources.ts';
import { NoteFolder, QuizDeckSummary, StudyTopic, WorkspaceData } from '../types.ts';

export type ContextResourceKind = 'note' | 'flashcard_deck' | 'mcq_deck';

export interface ResourceTypeCounts {
  notes: number;
  flashcardDecks: number;
  flashcardCards: number;
  mcqDecks: number;
  mcqQuestions: number;
  dueCards: number;
  totalResources: number;
}

export interface HierarchyFolderNode {
  /** Globally unique derived folder node ID encoding provenance (`folder:note:<id>`, `folder:flashcard:<id>`, `folder:mcq:<id>`, `folder:legacy:<topicId>`). */
  id: string;
  name: string;
  subjectId: string; // '' for uncategorized
  parentFolderNodeId: string | null;
  provenance: LibraryFolderSource;
  provenanceLabel: 'Note folder' | 'Flashcard folder' | 'MCQ folder';
  /** Underlying folder ID in its native store (noteFolders / deckGroups / mcqFolders / legacy topic). */
  sourceFolderId: string;
  childFolderIds: string[];
  /** Direct items placed inside this folder (not descendants). */
  directItems: UnifiedLibraryItem[];
  /** All items inside this folder and its nested subfolders. */
  allItems: UnifiedLibraryItem[];
  /** Canonical context index keys (`note:<id>`, `flashcard_deck:<key>`, `mcq_deck:<id>`) for all descendants. */
  resourceKeys: string[];
  counts: ResourceTypeCounts;
  latestUpdatedAtMs: number;
  order?: number;
}

export interface HierarchySubjectNode {
  /** Real subject ID, or '' for virtual Uncategorized bucket. */
  id: string;
  /** Route/navigation ID (real subject ID or UNCATEGORIZED_SUBJECT_ID). */
  navId: string;
  name: string;
  color: string;
  examBoard: string;
  isUncategorized: boolean;
  /** Top-level folders directly under this subject (keeping provenance distinct). */
  rootFolderIds: string[];
  /** Direct items at the subject root (not inside any folder). */
  rootItems: UnifiedLibraryItem[];
  /** All items belonging to this subject (including inside folders). */
  allItems: UnifiedLibraryItem[];
  resourceKeys: string[];
  counts: ResourceTypeCounts;
  latestUpdatedAtMs: number;
}

export interface ResourceHierarchy {
  subjects: HierarchySubjectNode[];
  subjectById: Map<string, HierarchySubjectNode>;
  foldersById: Map<string, HierarchyFolderNode>;
  items: UnifiedLibraryItem[];
  itemById: Map<string, UnifiedLibraryItem>;
  itemByResourceKey: Map<string, UnifiedLibraryItem>;
  totals: ResourceTypeCounts;
}

export interface HierarchyBreadcrumb {
  kind: 'root' | 'subject' | 'folder' | 'type';
  label: string;
  subjectId: string | null;
  folderId: string | null;
  typeFilter: LibraryItemType | null;
}

export function createEmptyTypeCounts(): ResourceTypeCounts {
  return {
    notes: 0,
    flashcardDecks: 0,
    flashcardCards: 0,
    mcqDecks: 0,
    mcqQuestions: 0,
    dueCards: 0,
    totalResources: 0,
  };
}

export function libraryTypeToContextKind(type: LibraryItemType): ContextResourceKind {
  if (type === 'note') return 'note';
  if (type === 'flashcards') return 'flashcard_deck';
  return 'mcq_deck';
}

export function contextKindToLibraryType(kind: ContextResourceKind): LibraryItemType {
  if (kind === 'note') return 'note';
  if (kind === 'flashcard_deck') return 'flashcards';
  return 'mcq';
}

/**
 * Returns the canonical context-index resource key matching `studywebContextIndex.ts`:
 * - Note: `note:<topicId>`
 * - Flashcard deck: `flashcard_deck:<subjectId>::mcq:<sourceMcqDeckId>` OR `flashcard_deck:<subjectId>::<lowerSectionName>`
 * - MCQ deck: `mcq_deck:<deckId>`
 */
export function getLibraryItemResourceKey(item: UnifiedLibraryItem): string {
  if (item.type === 'note' && item.noteTopicId) {
    return `note:${item.noteTopicId}`;
  }
  if (item.type === 'flashcards') {
    const sid = item.flashcardSubjectId ?? item.subjectId ?? '';
    if (item.sourceMcqDeckId?.trim()) {
      return `flashcard_deck:${sid}::mcq:${item.sourceMcqDeckId.trim()}`;
    }
    const sec = (item.flashcardSectionName || item.title || 'General').trim().toLowerCase() || 'general';
    return `flashcard_deck:${sid}::${sec}`;
  }
  if (item.type === 'mcq' && item.mcqDeckId) {
    return `mcq_deck:${item.mcqDeckId}`;
  }
  return item.id;
}

function addItemToCounts(counts: ResourceTypeCounts, item: UnifiedLibraryItem): void {
  counts.totalResources += 1;
  if (item.type === 'note') {
    counts.notes += 1;
  } else if (item.type === 'flashcards') {
    counts.flashcardDecks += 1;
    counts.flashcardCards += item.itemCount;
    counts.dueCards += item.dueCount;
  } else {
    counts.mcqDecks += 1;
    counts.mcqQuestions += item.itemCount;
  }
}

function computeCountsForItems(items: UnifiedLibraryItem[]): ResourceTypeCounts {
  const counts = createEmptyTypeCounts();
  for (const item of items) addItemToCounts(counts, item);
  return counts;
}

export function formatTypeCountsSummary(counts: ResourceTypeCounts): string {
  const parts: string[] = [];
  if (counts.notes > 0) parts.push(`${counts.notes} note${counts.notes === 1 ? '' : 's'}`);
  if (counts.flashcardDecks > 0) {
    parts.push(`${counts.flashcardDecks} flashcard deck${counts.flashcardDecks === 1 ? '' : 's'}`);
  }
  if (counts.mcqDecks > 0) {
    parts.push(`${counts.mcqDecks} MCQ deck${counts.mcqDecks === 1 ? '' : 's'}`);
  }
  return parts.length > 0 ? parts.join(' · ') : 'Empty';
}

export function normalizeHierarchySubjectId(subjectId?: string | null): string {
  const clean = (subjectId || '').trim();
  if (!clean || clean === UNCATEGORIZED_SUBJECT_ID || clean === 'unassigned') return '';
  return clean;
}

/**
 * Derive a read-only folder hierarchy from StudyWeb's existing data structures.
 * Preserves separate provenance for `noteFolders`, `deckGroups`, `mcqFolders`, and
 * read-only legacy `noteParentTopicId` relationships.
 */
export function buildResourceHierarchy(
  workspace: WorkspaceData,
  mcqDecks: QuizDeckSummary[] = [],
  nowMs: number = Date.now()
): ResourceHierarchy {
  const items = buildContentLibraryItems(workspace, mcqDecks, nowMs);
  const itemById = new Map<string, UnifiedLibraryItem>();
  const itemByResourceKey = new Map<string, UnifiedLibraryItem>();
  for (const item of items) {
    itemById.set(item.id, item);
    itemByResourceKey.set(getLibraryItemResourceKey(item), item);
  }

  const foldersById = new Map<string, HierarchyFolderNode>();
  const rootFoldersBySubject = new Map<string, string[]>();
  const addRootFolder = (subjectId: string, folderNodeId: string) => {
    const list = rootFoldersBySubject.get(subjectId) || [];
    if (!list.includes(folderNodeId)) list.push(folderNodeId);
    rootFoldersBySubject.set(subjectId, list);
  };

  // Track which items are placed inside a folder node
  const placedItemIds = new Set<string>();
  const subjectById = new Map<string, HierarchySubjectNode>();

  // Initialize subjects (real subjects + virtual Uncategorized if needed)
  for (const s of workspace.subjects || []) {
    subjectById.set(s.id, {
      id: s.id,
      navId: s.id,
      name: s.name || 'Untitled Subject',
      color: s.color || 'var(--e3)',
      examBoard: s.examBoard || '',
      isUncategorized: false,
      rootFolderIds: [],
      rootItems: [],
      allItems: [],
      resourceKeys: [],
      counts: createEmptyTypeCounts(),
      latestUpdatedAtMs: 0,
    });
  }

  const ensureSubjectNode = (subjectId: string): HierarchySubjectNode => {
    const norm = normalizeHierarchySubjectId(subjectId);
    let node = subjectById.get(norm);
    if (!node) {
      node = {
        id: '',
        navId: UNCATEGORIZED_SUBJECT_ID,
        name: UNCATEGORIZED_SUBJECT_LABEL,
        color: '#64748B',
        examBoard: '',
        isUncategorized: true,
        rootFolderIds: [],
        rootItems: [],
        allItems: [],
        resourceKeys: [],
        counts: createEmptyTypeCounts(),
        latestUpdatedAtMs: 0,
      };
      subjectById.set('', node);
    }
    return node;
  };

  // -------------------------------------------------------------------------
  // 1. Note Folders (`workspace.noteFolders`) — preserves full nesting
  // -------------------------------------------------------------------------
  const validSubjectIds = new Set((workspace.subjects || []).map((s) => s.id));
  const rawNoteFolders = (workspace.noteFolders || []).filter(
    (f) => f && f.id && (f.subjectId === '' || !f.subjectId || validSubjectIds.has(f.subjectId))
  );
  const rawNoteFolderMap = new Map<string, NoteFolder>(rawNoteFolders.map((f) => [f.id, f]));

  for (const nf of rawNoteFolders) {
    const subjId = normalizeHierarchySubjectId(nf.subjectId);
    const nodeId = `folder:note:${nf.id}`;
    const validParent =
      nf.parentFolderId &&
      nf.parentFolderId !== nf.id &&
      rawNoteFolderMap.has(nf.parentFolderId) &&
      normalizeHierarchySubjectId(rawNoteFolderMap.get(nf.parentFolderId)!.subjectId) === subjId
        ? `folder:note:${nf.parentFolderId}`
        : null;

    foldersById.set(nodeId, {
      id: nodeId,
      name: (nf.name || 'Untitled folder').trim() || 'Untitled folder',
      subjectId: subjId,
      parentFolderNodeId: validParent,
      provenance: 'note',
      provenanceLabel: 'Note folder',
      sourceFolderId: nf.id,
      childFolderIds: [],
      directItems: [],
      allItems: [],
      resourceKeys: [],
      counts: createEmptyTypeCounts(),
      latestUpdatedAtMs: 0,
      order: nf.order,
    });
  }

  // Link noteFolder parent-child relations with cycle safety
  for (const node of foldersById.values()) {
    if (node.provenance !== 'note') continue;
    if (node.parentFolderNodeId) {
      // Guard against cycles
      const seen = new Set<string>([node.id]);
      let curId: string | null = node.parentFolderNodeId;
      let hasCycle = false;
      while (curId) {
        if (seen.has(curId)) {
          hasCycle = true;
          break;
        }
        seen.add(curId);
        curId = foldersById.get(curId)?.parentFolderNodeId ?? null;
      }
      if (hasCycle) {
        node.parentFolderNodeId = null;
        addRootFolder(node.subjectId, node.id);
      } else {
        const parent = foldersById.get(node.parentFolderNodeId);
        if (parent) parent.childFolderIds.push(node.id);
        else {
          node.parentFolderNodeId = null;
          addRootFolder(node.subjectId, node.id);
        }
      }
    } else {
      addRootFolder(node.subjectId, node.id);
    }
  }

  // Map notes to noteFolders OR read-only legacy noteParentTopicId folders
  const visibleTopics = (workspace.topics || []).filter((t) => !t.taskOnly);
  const topicById = new Map<string, StudyTopic>(visibleTopics.map((t) => [t.id, t]));
  const legacyChildCounts = new Map<string, number>();

  for (const t of visibleTopics) {
    if (t.noteFolderId && foldersById.has(`folder:note:${t.noteFolderId}`)) continue;
    const rawLegacyParent =
      t.noteFolderId === undefined
        ? (t.noteParentTopicId ?? t.parentTopicId ?? '').trim()
        : '';
    if (!rawLegacyParent || rawLegacyParent === t.id) continue;
    const parent = topicById.get(rawLegacyParent);
    if (!parent || normalizeHierarchySubjectId(parent.subjectId) !== normalizeHierarchySubjectId(t.subjectId)) {
      continue;
    }
    legacyChildCounts.set(rawLegacyParent, (legacyChildCounts.get(rawLegacyParent) || 0) + 1);
  }

  // Create read-only virtual legacy folder nodes ONLY when a legacy parent has unmigrated children
  const ensureLegacyFolderNode = (parentTopicId: string, stack = new Set<string>()): string | null => {
    const nodeId = `folder:legacy:${parentTopicId}`;
    if (foldersById.has(nodeId)) return nodeId;
    if (stack.has(parentTopicId)) return null;
    const parentTopic = topicById.get(parentTopicId);
    if (!parentTopic) return null;
    stack.add(parentTopicId);

    const subjId = normalizeHierarchySubjectId(parentTopic.subjectId);
    let parentFolderNodeId: string | null = null;
    if (parentTopic.noteFolderId && foldersById.has(`folder:note:${parentTopic.noteFolderId}`)) {
      parentFolderNodeId = `folder:note:${parentTopic.noteFolderId}`;
    } else if (parentTopic.noteFolderId === undefined) {
      const grandParentId = (parentTopic.noteParentTopicId ?? parentTopic.parentTopicId ?? '').trim();
      if (grandParentId && legacyChildCounts.has(grandParentId) && grandParentId !== parentTopicId) {
        parentFolderNodeId = ensureLegacyFolderNode(grandParentId, stack);
      }
    }

    const folderNode: HierarchyFolderNode = {
      id: nodeId,
      name: (parentTopic.name || 'Untitled topic').trim() || 'Untitled topic',
      subjectId: subjId,
      parentFolderNodeId,
      provenance: 'note',
      provenanceLabel: 'Note folder',
      sourceFolderId: parentTopic.id,
      childFolderIds: [],
      directItems: [],
      allItems: [],
      resourceKeys: [],
      counts: createEmptyTypeCounts(),
      latestUpdatedAtMs: 0,
      order: parentTopic.noteOrder,
    };
    foldersById.set(nodeId, folderNode);
    if (parentFolderNodeId) {
      foldersById.get(parentFolderNodeId)?.childFolderIds.push(nodeId);
    } else {
      addRootFolder(subjId, nodeId);
    }
    return nodeId;
  };

  for (const parentId of legacyChildCounts.keys()) {
    ensureLegacyFolderNode(parentId);
  }

  // Place every note item into its folder (if any)
  for (const item of items) {
    if (item.type !== 'note' || !item.noteTopicId) continue;
    const topic = topicById.get(item.noteTopicId);
    if (!topic) continue;
    const subjId = normalizeHierarchySubjectId(item.subjectId);
    let targetFolderNodeId: string | null = null;

    if (topic.noteFolderId && foldersById.has(`folder:note:${topic.noteFolderId}`)) {
      const candidate = foldersById.get(`folder:note:${topic.noteFolderId}`)!;
      if (candidate.subjectId === subjId) targetFolderNodeId = candidate.id;
    } else if (legacyChildCounts.has(topic.id) && foldersById.has(`folder:legacy:${topic.id}`)) {
      targetFolderNodeId = `folder:legacy:${topic.id}`;
    } else if (topic.noteFolderId === undefined) {
      const rawLegacyParent = (topic.noteParentTopicId ?? topic.parentTopicId ?? '').trim();
      if (rawLegacyParent && foldersById.has(`folder:legacy:${rawLegacyParent}`)) {
        const candidate = foldersById.get(`folder:legacy:${rawLegacyParent}`)!;
        if (candidate.subjectId === subjId) targetFolderNodeId = candidate.id;
      }
    }

    if (targetFolderNodeId) {
      foldersById.get(targetFolderNodeId)!.directItems.push(item);
      placedItemIds.add(item.id);
    }
  }

  // -------------------------------------------------------------------------
  // 2. Flashcard Folders (`workspace.deckGroups`) — separate provenance!
  // -------------------------------------------------------------------------
  const flashcardItems = items.filter((i) => i.type === 'flashcards');
  for (const dg of workspace.deckGroups || []) {
    if (!dg || !dg.id) continue;
    const subjId = normalizeHierarchySubjectId(dg.subjectId);
    if (subjId && !validSubjectIds.has(subjId)) continue;
    const sectionLowerSet = new Set(
      (dg.sectionNames || []).map((n) => (n || '').trim().toLowerCase()).filter(Boolean)
    );
    const matching = flashcardItems.filter(
      (item) =>
        !placedItemIds.has(item.id) &&
        normalizeHierarchySubjectId(item.flashcardSubjectId ?? item.subjectId) === subjId &&
        sectionLowerSet.has((item.flashcardSectionName || item.title).trim().toLowerCase())
    );
    const nodeId = `folder:flashcard:${dg.id}`;
    foldersById.set(nodeId, {
      id: nodeId,
      name: (dg.name || 'Untitled folder').trim() || 'Untitled folder',
      subjectId: subjId,
      parentFolderNodeId: null,
      provenance: 'flashcard',
      provenanceLabel: 'Flashcard folder',
      sourceFolderId: dg.id,
      childFolderIds: [],
      directItems: matching,
      allItems: [],
      resourceKeys: [],
      counts: createEmptyTypeCounts(),
      latestUpdatedAtMs: 0,
    });
    for (const m of matching) placedItemIds.add(m.id);
    addRootFolder(subjId, nodeId);
  }

  // -------------------------------------------------------------------------
  // 3. MCQ Folders (`workspace.mcqFolders`) — separate provenance!
  // -------------------------------------------------------------------------
  const subjIdByLowerName = new Map<string, string>();
  for (const s of workspace.subjects || []) {
    subjIdByLowerName.set(s.name.trim().toLowerCase(), s.id);
  }
  const mcqItems = items.filter((i) => i.type === 'mcq');
  for (const mf of workspace.mcqFolders || []) {
    if (!mf || !mf.id) continue;
    const rawSubj = (mf.subject || '').trim().toLowerCase();
    const normSubjName = rawSubj === 'uncategorized' ? '' : rawSubj;
    const subjId = normSubjName ? subjIdByLowerName.get(normSubjName) || '' : '';
    const deckIdSet = new Set((mf.deckIds || []).filter(Boolean));
    const titleLowerSet = new Set(
      (mf.deckTitles || []).map((t) => (t || '').trim().toLowerCase()).filter(Boolean)
    );

    const matching = mcqItems.filter((item) => {
      if (placedItemIds.has(item.id)) return false;
      if (item.mcqDeckId && deckIdSet.has(item.mcqDeckId)) return true;
      if (normalizeHierarchySubjectId(item.subjectId) !== subjId) return false;
      return titleLowerSet.has(item.title.trim().toLowerCase());
    });

    const nodeId = `folder:mcq:${mf.id}`;
    foldersById.set(nodeId, {
      id: nodeId,
      name: (mf.name || 'Untitled folder').trim() || 'Untitled folder',
      subjectId: subjId,
      parentFolderNodeId: null,
      provenance: 'mcq',
      provenanceLabel: 'MCQ folder',
      sourceFolderId: mf.id,
      childFolderIds: [],
      directItems: matching,
      allItems: [],
      resourceKeys: [],
      counts: createEmptyTypeCounts(),
      latestUpdatedAtMs: 0,
    });
    for (const m of matching) placedItemIds.add(m.id);
    addRootFolder(subjId, nodeId);
  }

  // -------------------------------------------------------------------------
  // 4. Roll up folder stats & descendants bottom-up (cycle safe)
  // -------------------------------------------------------------------------
  const computedFolderCache = new Set<string>();
  const finalizeFolder = (folderId: string, stack = new Set<string>()): void => {
    if (computedFolderCache.has(folderId) || stack.has(folderId)) return;
    const folder = foldersById.get(folderId);
    if (!folder) return;
    stack.add(folderId);

    // Sort child folders naturally
    folder.childFolderIds.sort((aId, bId) => {
      const a = foldersById.get(aId)!;
      const b = foldersById.get(bId)!;
      const ao = typeof a.order === 'number' && Number.isFinite(a.order) ? a.order : Infinity;
      const bo = typeof b.order === 'number' && Number.isFinite(b.order) ? b.order : Infinity;
      if (ao !== bo) return ao - bo;
      return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
    });

    const allMap = new Map<string, UnifiedLibraryItem>();
    for (const item of folder.directItems) {
      allMap.set(item.id, item);
    }
    for (const childId of folder.childFolderIds) {
      finalizeFolder(childId, stack);
      const child = foldersById.get(childId);
      if (!child) continue;
      for (const item of child.allItems) {
        allMap.set(item.id, item);
      }
    }

    folder.allItems = Array.from(allMap.values());
    folder.counts = computeCountsForItems(folder.allItems);
    folder.resourceKeys = Array.from(new Set(folder.allItems.map(getLibraryItemResourceKey)));
    folder.latestUpdatedAtMs = folder.allItems.reduce(
      (max, it) => (it.updatedAtMs > max ? it.updatedAtMs : max),
      0
    );
    computedFolderCache.add(folderId);
  };

  for (const folderId of foldersById.keys()) {
    finalizeFolder(folderId);
  }

  // -------------------------------------------------------------------------
  // 5. Populate subjects with root folders, root items, and rollup totals
  // -------------------------------------------------------------------------
  for (const item of items) {
    const subjNode = ensureSubjectNode(item.subjectId);
    subjNode.allItems.push(item);
    if (!placedItemIds.has(item.id)) {
      subjNode.rootItems.push(item);
    }
  }

  for (const [subjId, folderIds] of rootFoldersBySubject.entries()) {
    const subjNode = ensureSubjectNode(subjId);
    // Keep non-empty folders + real noteFolders (empty noteFolders are preserved in StudyWeb)
    const visibleFolderIds = folderIds.filter((fid) => {
      const f = foldersById.get(fid);
      if (!f) return false;
      return f.provenance === 'note' || f.counts.totalResources > 0 || f.childFolderIds.length > 0;
    });
    const provOrder: Record<LibraryFolderSource, number> = {
      note: 0,
      flashcard: 1,
      mcq: 2,
    };
    visibleFolderIds.sort((aId, bId) => {
      const a = foldersById.get(aId)!;
      const b = foldersById.get(bId)!;
      if (a.provenance !== b.provenance) return provOrder[a.provenance] - provOrder[b.provenance];
      const ao = typeof a.order === 'number' && Number.isFinite(a.order) ? a.order : Infinity;
      const bo = typeof b.order === 'number' && Number.isFinite(b.order) ? b.order : Infinity;
      if (ao !== bo) return ao - bo;
      return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
    });
    subjNode.rootFolderIds = visibleFolderIds;
  }

  for (const subjNode of subjectById.values()) {
    subjNode.counts = computeCountsForItems(subjNode.allItems);
    subjNode.resourceKeys = Array.from(new Set(subjNode.allItems.map(getLibraryItemResourceKey)));
    subjNode.latestUpdatedAtMs = subjNode.allItems.reduce(
      (max, it) => (it.updatedAtMs > max ? it.updatedAtMs : max),
      0
    );
  }

  // Sort real subjects alphabetically, Uncategorized always last
  const subjects = Array.from(subjectById.values())
    .filter((s) => !s.isUncategorized || s.counts.totalResources > 0 || s.rootFolderIds.length > 0)
    .sort((a, b) => {
      if (a.isUncategorized !== b.isUncategorized) return a.isUncategorized ? 1 : -1;
      return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
    });

  return {
    subjects,
    subjectById,
    foldersById,
    items,
    itemById,
    itemByResourceKey,
    totals: computeCountsForItems(items),
  };
}

/**
 * Returns the full breadcrumb chain from All Resources root to the current location.
 */
export function buildHierarchyBreadcrumbs(
  hierarchy: ResourceHierarchy,
  location: {
    subjectId: string | null;
    folderId: string | null;
    typeFilter?: LibraryItemType | null;
  }
): HierarchyBreadcrumb[] {
  const crumbs: HierarchyBreadcrumb[] = [
    {
      kind: 'root',
      label: 'All Resources',
      subjectId: null,
      folderId: null,
      typeFilter: null,
    },
  ];

  if (location.subjectId === null) {
    if (location.typeFilter) {
      crumbs.push({
        kind: 'type',
        label:
          location.typeFilter === 'note'
            ? 'Notes'
            : location.typeFilter === 'flashcards'
              ? 'Flashcards'
              : 'MCQs',
        subjectId: null,
        folderId: null,
        typeFilter: location.typeFilter,
      });
    }
    return crumbs;
  }

  const normSubj = normalizeHierarchySubjectId(location.subjectId);
  const subjNode = hierarchy.subjectById.get(normSubj);
  crumbs.push({
    kind: 'subject',
    label: subjNode?.name || (normSubj === '' ? UNCATEGORIZED_SUBJECT_LABEL : 'Subject'),
    subjectId: normSubj,
    folderId: null,
    typeFilter: null,
  });

  if (location.folderId) {
    const chain: HierarchyFolderNode[] = [];
    const seen = new Set<string>();
    let cur = hierarchy.foldersById.get(location.folderId);
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      chain.unshift(cur);
      cur = cur.parentFolderNodeId ? hierarchy.foldersById.get(cur.parentFolderNodeId) : undefined;
    }
    for (const f of chain) {
      crumbs.push({
        kind: 'folder',
        label: f.name,
        subjectId: normSubj,
        folderId: f.id,
        typeFilter: null,
      });
    }
  }

  if (location.typeFilter) {
    crumbs.push({
      kind: 'type',
      label:
        location.typeFilter === 'note'
          ? 'Notes'
          : location.typeFilter === 'flashcards'
            ? 'Flashcards'
            : 'MCQs',
      subjectId: normSubj,
      folderId: location.folderId,
      typeFilter: location.typeFilter,
    });
  }

  return crumbs;
}
