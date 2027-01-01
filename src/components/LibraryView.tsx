import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  ChevronRight,
  Folder,
  FolderInput,
  FolderOpen,
  Layers,
  LayoutGrid,
  List,
  ListChecks,
  Plus,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  filterAndSortLibraryItems,
  LibraryItemType,
  LibrarySortMode,
  moveFlashcardDeckPreservingHistory,
  moveNoteToSubjectPreservingData,
  UnifiedLibraryItem,
} from '../lib/contentLibrary';
import {
  buildHierarchyBreadcrumbs,
  buildResourceHierarchy,
  formatTypeCountsSummary,
  HierarchyFolderNode,
  HierarchySubjectNode,
  normalizeHierarchySubjectId,
} from '../lib/resourceHierarchy';
import { readCachedCloudDecks } from '../lib/liveQuizCloud';
import {
  deleteMcqDeckApi,
  fetchMcqDecksApi,
  notifyMcqDecksUpdated,
  updateMcqDeckMetaApi,
} from '../lib/mcqDeckApi';
import { AppNavigateFn } from '../app/navigation';
import { UNCATEGORIZED_SUBJECT_ID } from '../domain/resources';
import { createEmptyStructuredNote } from '../lib/noteFormat';
import { deleteNoteTopicInWorkspace, makeId } from '../lib/workspaceStore';
import { QuizDeckSummary, WorkspaceData } from '../types';

interface LibraryViewProps {
  workspace: WorkspaceData;
  onUpdateWorkspace: (updater: (prev: WorkspaceData) => WorkspaceData) => void;
  onNavigate: AppNavigateFn;
  onOpenImport: () => void;
}

type LibraryViewMode = 'browse' | 'all';

const TYPE_TABS: Array<{ id: 'all' | LibraryItemType; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'note', label: 'Notes' },
  { id: 'flashcards', label: 'Flashcards' },
  { id: 'mcq', label: 'MCQs' },
];

function formatRelativeDate(ts: number | string): string {
  const ms = typeof ts === 'number' ? ts : ts ? Date.parse(ts) : 0;
  if (!Number.isFinite(ms) || ms <= 0) return '';
  const diffDays = Math.floor((Date.now() - ms) / 86_400_000);
  if (diffDays <= 0) return 'Today';
  if (diffDays === 1) return 'Yesterday';
  if (diffDays < 30) return `${diffDays}d ago`;
  return new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function sortItems(items: UnifiedLibraryItem[], sort: LibrarySortMode): UnifiedLibraryItem[] {
  const copy = [...items];
  copy.sort((a, b) => {
    if (sort === 'title') return a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: 'base' });
    if (sort === 'count') return b.itemCount - a.itemCount || a.title.localeCompare(b.title);
    if (sort === 'due') return b.dueCount - a.dueCount || b.updatedAtMs - a.updatedAtMs;
    return b.updatedAtMs - a.updatedAtMs || a.title.localeCompare(b.title);
  });
  return copy;
}

export function LibraryView({
  workspace,
  onUpdateWorkspace,
  onNavigate,
  onOpenImport,
}: LibraryViewProps) {
  const [mcqDecks, setMcqDecks] = useState<QuizDeckSummary[]>(() => readCachedCloudDecks() || []);
  const [viewMode, setViewMode] = useState<LibraryViewMode>('browse');

  // Hierarchical explorer location (null subjectId = root)
  const [navSubjectId, setNavSubjectId] = useState<string | null>(null);
  const [navFolderId, setNavFolderId] = useState<string | null>(null);
  const [typeFilter, setTypeFilter] = useState<'all' | LibraryItemType>('all');

  // Flat view & search controls
  const [subjectFilter, setSubjectFilter] = useState<string>('all');
  const [query, setQuery] = useState('');
  const [searchScope, setSearchScope] = useState<'local' | 'global'>('global');
  const [sort, setSort] = useState<LibrarySortMode>('updated');

  // Action dialogs & feedback
  const [movingItem, setMovingItem] = useState<UnifiedLibraryItem | null>(null);
  const [moveSubjectId, setMoveSubjectId] = useState<string>('');
  const [moveTopicId, setMoveTopicId] = useState<string>('');
  const [moveFolderId, setMoveFolderId] = useState<string>('__preserve__');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [newNoteTitle, setNewNoteTitle] = useState('');
  const [newNoteOpen, setNewNoteOpen] = useState(false);

  const loadMcqs = useCallback(async () => {
    try {
      const res = await fetchMcqDecksApi();
      setMcqDecks(res.decks);
    } catch {
      // keep cached MCQ decks
    }
  }, []);

  useEffect(() => {
    void loadMcqs();
    const onUpdated = () => void loadMcqs();
    window.addEventListener('studyweb:mcq-decks-updated', onUpdated);
    return () => window.removeEventListener('studyweb:mcq-decks-updated', onUpdated);
  }, [loadMcqs]);

  // Shared read-only derived hierarchy (ZERO duplicate storage, ZERO API calls)
  const hierarchy = useMemo(
    () => buildResourceHierarchy(workspace, mcqDecks),
    [workspace, mcqDecks]
  );

  // Guard against stale navigation pointers after moves/deletes
  const activeSubjectNode: HierarchySubjectNode | null = useMemo(() => {
    if (navSubjectId === null) return null;
    const norm = normalizeHierarchySubjectId(navSubjectId);
    return hierarchy.subjectById.get(norm) ?? null;
  }, [hierarchy, navSubjectId]);

  const activeFolderNode: HierarchyFolderNode | null = useMemo(() => {
    if (!navFolderId) return null;
    const node = hierarchy.foldersById.get(navFolderId) ?? null;
    if (!node || (activeSubjectNode && node.subjectId !== activeSubjectNode.id)) return null;
    return node;
  }, [hierarchy, navFolderId, activeSubjectNode]);

  const breadcrumbs = useMemo(
    () =>
      buildHierarchyBreadcrumbs(hierarchy, {
        subjectId: activeSubjectNode ? activeSubjectNode.id : null,
        folderId: activeFolderNode ? activeFolderNode.id : null,
        typeFilter: viewMode === 'browse' && typeFilter !== 'all' ? typeFilter : null,
      }),
    [hierarchy, activeSubjectNode, activeFolderNode, viewMode, typeFilter]
  );

  const counts = hierarchy.totals;

  // Filtered flat list (for All items view OR global search during Browse)
  const flatFilteredItems = useMemo(
    () =>
      filterAndSortLibraryItems(hierarchy.items, {
        typeFilter,
        subjectFilter: viewMode === 'all' ? subjectFilter : 'all',
        query,
        sort,
      }),
    [hierarchy.items, typeFilter, subjectFilter, viewMode, query, sort]
  );

  // Scoped browse view entries (child folders + direct items at current location)
  const currentBrowseContents = useMemo(() => {
    if (viewMode !== 'browse') return null;

    const q = query.trim().toLowerCase();
    const matchesQueryItem = (item: UnifiedLibraryItem) => {
      if (!q) return true;
      const hay = `${item.title} ${item.subjectName} ${item.topicName || ''} ${item.folderPath || ''} ${item.folderSourceLabel || ''}`.toLowerCase();
      return hay.includes(q);
    };
    const matchesType = (item: UnifiedLibraryItem) => typeFilter === 'all' || item.type === typeFilter;

    // Root level: subjects as folder entries
    if (!activeSubjectNode) {
      const matchingSubjects = hierarchy.subjects.filter((s) => {
        if (typeFilter === 'note' && s.counts.notes === 0 && !s.rootFolderIds.some((fid) => hierarchy.foldersById.get(fid)?.provenance === 'note')) {
          return false;
        }
        if (typeFilter === 'flashcards' && s.counts.flashcardDecks === 0) return false;
        if (typeFilter === 'mcq' && s.counts.mcqDecks === 0) return false;
        if (!q) return true;
        return s.name.toLowerCase().includes(q) || s.examBoard.toLowerCase().includes(q);
      });
      return {
        level: 'root' as const,
        subjects: matchingSubjects,
        folders: [] as HierarchyFolderNode[],
        items: [] as UnifiedLibraryItem[],
        scopeCounts: hierarchy.totals,
      };
    }

    // Subject or Folder level
    const rawFolderIds = activeFolderNode
      ? activeFolderNode.childFolderIds
      : activeSubjectNode.rootFolderIds;
    const rawDirectItems = activeFolderNode
      ? activeFolderNode.directItems
      : activeSubjectNode.rootItems;
    const scopeAllItems = activeFolderNode
      ? activeFolderNode.allItems
      : activeSubjectNode.allItems;
    const scopeCounts = activeFolderNode ? activeFolderNode.counts : activeSubjectNode.counts;

    const folderMatchesType = (folder: HierarchyFolderNode) => {
      if (typeFilter === 'all') return true;
      if (typeFilter === 'note') return folder.counts.notes > 0 || folder.provenance === 'note';
      if (typeFilter === 'flashcards') return folder.counts.flashcardDecks > 0;
      return folder.counts.mcqDecks > 0;
    };

    const childFolders = rawFolderIds
      .map((id) => hierarchy.foldersById.get(id))
      .filter((f): f is HierarchyFolderNode => Boolean(f))
      .filter((f) => folderMatchesType(f))
      .filter((f) => !q || f.name.toLowerCase().includes(q) || f.allItems.some(matchesQueryItem));

    // When a type filter is selected inside a subject/folder OR searching locally, show matching items cleanly
    const directItems = sortItems(
      (q && searchScope === 'local' ? scopeAllItems : rawDirectItems)
        .filter(matchesType)
        .filter(matchesQueryItem),
      sort
    );

    // If user drilled into a specific resource type and there are nested items hidden inside child folders,
    // also offer a clean list of all matching items inside this branch below folders (no missing resources!).
    const showFlattenedForType = typeFilter !== 'all' && !q;
    const visibleItems = showFlattenedForType
      ? sortItems(scopeAllItems.filter(matchesType), sort)
      : directItems;

    return {
      level: activeFolderNode ? ('folder' as const) : ('subject' as const),
      subjects: [] as HierarchySubjectNode[],
      folders: showFlattenedForType ? [] : childFolders,
      items: visibleItems,
      scopeCounts,
    };
  }, [
    viewMode,
    activeSubjectNode,
    activeFolderNode,
    hierarchy,
    typeFilter,
    query,
    searchScope,
    sort,
  ]);

  // Global search results while in browse mode when query is non-empty and scope is global
  const isShowingGlobalSearch = viewMode === 'browse' && Boolean(query.trim()) && searchScope === 'global';

  const moveSubjectTopics = useMemo(
    () => workspace.topics.filter((t) => t.subjectId === moveSubjectId),
    [workspace.topics, moveSubjectId]
  );

  const moveSubjectFolders = useMemo(
    () => (workspace.noteFolders || []).filter((f) => f.subjectId === moveSubjectId),
    [workspace.noteFolders, moveSubjectId]
  );

  const navigateToBreadcrumb = (subjectId: string | null, folderId: string | null, nextType: LibraryItemType | null) => {
    setNavSubjectId(subjectId);
    setNavFolderId(folderId);
    setTypeFilter(nextType ?? 'all');
  };

  const openItem = (item: UnifiedLibraryItem) => {
    const resolvedSubjArg = item.subjectId || UNCATEGORIZED_SUBJECT_ID;
    if (item.type === 'note') {
      onNavigate('notes', {
        subjectId: resolvedSubjArg,
        topicId: item.noteTopicId,
      });
    } else if (item.type === 'flashcards') {
      onNavigate('practice', {
        subjectId: resolvedSubjArg,
        topicId: item.topicId || undefined,
        deckId:
          item.sourceMcqDeckId ||
          (item.flashcardIds && item.flashcardIds.length > 0 ? item.flashcardIds[0] : undefined) ||
          item.flashcardSectionName ||
          undefined,
        practiceMode: 'flashcards',
      });
    } else {
      onNavigate('practice', {
        subjectId: resolvedSubjArg,
        deckId: item.mcqDeckId || undefined,
        practiceMode: 'mcq',
      });
    }
  };

  const handleCreateQuickNote = () => {
    const title = newNoteTitle.trim();
    if (!title) return;
    const targetSubjId =
      viewMode === 'browse'
        ? activeSubjectNode
          ? activeSubjectNode.id
          : ''
        : subjectFilter !== 'all' && subjectFilter !== 'unassigned'
          ? subjectFilter
          : '';
    const targetFolderId =
      viewMode === 'browse' &&
      activeFolderNode &&
      activeFolderNode.provenance === 'note' &&
      !activeFolderNode.id.startsWith('folder:legacy:')
        ? activeFolderNode.sourceFolderId
        : undefined;

    const newId = makeId('top');
    onUpdateWorkspace((prev) => ({
      ...prev,
      topics: [
        ...prev.topics,
        {
          id: newId,
          subjectId: targetSubjId,
          ...(targetFolderId ? { noteFolderId: targetFolderId } : {}),
          name: title,
          noteOnly: true,
          completed: false,
          notes: createEmptyStructuredNote(),
          createdAt: new Date().toISOString(),
        },
      ],
      updatedAt: new Date().toISOString(),
    }));
    setNewNoteTitle('');
    setNewNoteOpen(false);
    onNavigate('notes', {
      subjectId: targetSubjId || UNCATEGORIZED_SUBJECT_ID,
      topicId: newId,
    });
  };

  const handleOpenMove = (item: UnifiedLibraryItem) => {
    setMovingItem(item);
    setMoveSubjectId(item.subjectId || '');
    setMoveTopicId(item.topicId || '');
    setMoveFolderId('__preserve__');
  };

  const handleConfirmMove = async () => {
    if (!movingItem) return;
    const targetSubj = moveSubjectId
      ? workspace.subjects.find((s) => s.id === moveSubjectId)
      : undefined;
    const targetLabel = targetSubj?.name || 'Uncategorized';
    if (movingItem.type === 'note' && movingItem.noteTopicId) {
      const moveOpts =
        moveFolderId === '__preserve__'
          ? { preserveFolderPath: true }
          : moveFolderId === '__root__'
            ? { targetFolderId: null }
            : { targetFolderId: moveFolderId };
      onUpdateWorkspace((prev) =>
        moveNoteToSubjectPreservingData(prev, movingItem.noteTopicId!, moveSubjectId, moveOpts)
      );
      setStatusMessage(
        `Moved "${movingItem.title}" to ${targetLabel} while preserving its ID, content, and folder structure.`
      );
    } else if (movingItem.type === 'flashcards' && movingItem.flashcardSectionName) {
      onUpdateWorkspace((prev) =>
        moveFlashcardDeckPreservingHistory(
          prev,
          movingItem.flashcardSubjectId || '',
          movingItem.flashcardSectionName!,
          moveSubjectId,
          moveTopicId || undefined,
          { cardIds: movingItem.flashcardIds, preserveFolder: true }
        )
      );
      setStatusMessage(
        `Moved "${movingItem.title}" to ${targetLabel} while preserving every card's review history.`
      );
    } else if (movingItem.type === 'mcq' && movingItem.mcqDeckId) {
      try {
        await updateMcqDeckMetaApi('cloud', movingItem.mcqDeckId, {
          subject: targetSubj?.name || '',
        });
        setMcqDecks((prev) =>
          prev.map((d) =>
            d.id === movingItem.mcqDeckId ? { ...d, subject: targetSubj?.name || '' } : d
          )
        );
        setStatusMessage(`Moved "${movingItem.title}" to ${targetLabel}.`);
      } catch {
        setStatusMessage(`Could not move MCQ deck "${movingItem.title}".`);
      }
    }
    setMovingItem(null);
  };

  const handleDeleteItem = async (item: UnifiedLibraryItem) => {
    if (item.type === 'note' && item.noteTopicId) {
      onUpdateWorkspace((prev) => {
        const res = deleteNoteTopicInWorkspace(
          prev.topics,
          item.subjectId,
          item.noteTopicId!,
          createEmptyStructuredNote()
        );
        return { ...prev, topics: res.topics, updatedAt: new Date().toISOString() };
      });
      setStatusMessage(`Deleted note "${item.title}".`);
    } else if (item.type === 'flashcards' && item.flashcardSectionName) {
      const explicitIds =
        item.flashcardIds && item.flashcardIds.length > 0 ? new Set(item.flashcardIds) : null;
      const targetSec = item.flashcardSectionName.trim().toLowerCase();
      const targetSubj = item.flashcardSubjectId || '';
      onUpdateWorkspace((prev) => ({
        ...prev,
        flashcards: prev.flashcards.filter((c) =>
          explicitIds
            ? !explicitIds.has(c.id)
            : !(
                (c.subjectId || '') === targetSubj &&
                (c.sectionName || 'General').trim().toLowerCase() === targetSec
              )
        ),
        updatedAt: new Date().toISOString(),
      }));
      setStatusMessage(`Deleted flashcard deck "${item.title}".`);
    } else if (item.type === 'mcq' && item.mcqDeckId) {
      try {
        await deleteMcqDeckApi('cloud', item.mcqDeckId);
        notifyMcqDecksUpdated();
        setMcqDecks((prev) => prev.filter((d) => d.id !== item.mcqDeckId));
        setStatusMessage(`Deleted MCQ deck "${item.title}".`);
      } catch {
        setStatusMessage(`Could not delete MCQ deck "${item.title}".`);
      }
    }
    setConfirmDeleteId(null);
  };

  const renderTypeIcon = (type: LibraryItemType) => {
    if (type === 'note') return <BookOpen className="h-4 w-4 text-[var(--e3)]" aria-hidden="true" />;
    if (type === 'flashcards') return <Layers className="h-4 w-4 text-[var(--ok)]" aria-hidden="true" />;
    return <ListChecks className="h-4 w-4 text-[var(--e2)]" aria-hidden="true" />;
  };

  const typeLabel = (type: LibraryItemType) =>
    type === 'note' ? 'Note' : type === 'flashcards' ? 'Flashcards' : 'MCQs';

  const renderResourceRow = (item: UnifiedLibraryItem, showLocation = false) => {
    const isConfirming = confirmDeleteId === item.id;
    const updatedLabel = formatRelativeDate(item.updatedAtIso);
    return (
      <div
        key={item.id}
        className="flex flex-wrap items-center gap-3 px-4 py-2.5 transition-colors hover:bg-[color-mix(in_srgb,var(--bg)_65%,var(--card))]"
      >
        <button
          type="button"
          onClick={() => openItem(item)}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-left"
        >
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--bg)]">
            {renderTypeIcon(item.type)}
          </span>
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-semibold text-[var(--ink)]">{item.title}</div>
            <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-[var(--mute)] tabular-nums">
              <span>{typeLabel(item.type)}</span>
              {showLocation && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{item.subjectName}</span>
                  {item.folderPath && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span
                        className="truncate"
                        title={
                          item.folderSourceLabel
                            ? `${item.folderSourceLabel}: ${item.folderPath}`
                            : item.folderPath
                        }
                      >
                        {item.folderSourceLabel ? `${item.folderSourceLabel}: ` : ''}
                        {item.folderPath}
                      </span>
                    </>
                  )}
                </>
              )}
              {item.type === 'flashcards' && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>
                    {item.itemCount} {item.itemCount === 1 ? 'card' : 'cards'}
                  </span>
                  {item.dueCount > 0 && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-semibold text-[var(--e3)]">{item.dueCount} due</span>
                    </>
                  )}
                </>
              )}
              {item.type === 'mcq' && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>
                    {item.itemCount} question{item.itemCount === 1 ? '' : 's'}
                  </span>
                </>
              )}
              {updatedLabel && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{updatedLabel}</span>
                </>
              )}
            </div>
          </div>
        </button>

        <div className="flex shrink-0 items-center gap-1.5">
          {isConfirming ? (
            <>
              <button
                type="button"
                onClick={() => void handleDeleteItem(item)}
                className="cursor-pointer rounded-lg bg-[var(--bad)] px-2.5 py-1.5 text-xs font-semibold text-white"
              >
                Delete
              </button>
              <button
                type="button"
                onClick={() => setConfirmDeleteId(null)}
                className="sd-btn h-8 px-2.5 text-xs"
              >
                Cancel
              </button>
            </>
          ) : (
            <>
              {(workspace.subjects.length > 0 || Boolean(item.subjectId)) && (
                <button
                  type="button"
                  onClick={() => handleOpenMove(item)}
                  title="Move to another subject"
                  aria-label={`Move ${item.title}`}
                  className="sd-btn h-8 w-8 p-0 text-[var(--mute)] hover:text-[var(--ink)]"
                >
                  <FolderInput className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}
              <button
                type="button"
                onClick={() => setConfirmDeleteId(item.id)}
                title="Delete item"
                aria-label={`Delete ${item.title}`}
                className="sd-btn h-8 w-8 p-0 text-[var(--mute)] hover:text-[var(--bad)]"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => openItem(item)}
                className="sd-btn h-8 px-3 text-xs whitespace-nowrap"
              >
                <span>{item.type === 'note' ? 'Open' : 'Study'}</span>
                <ArrowRight className="h-3 w-3" aria-hidden="true" />
              </button>
            </>
          )}
        </div>
      </div>
    );
  };

  const renderFolderRow = (folder: HierarchyFolderNode) => {
    const updatedLabel = formatRelativeDate(folder.latestUpdatedAtMs);
    const summary = formatTypeCountsSummary(folder.counts);
    return (
      <button
        key={folder.id}
        type="button"
        onClick={() => {
          setNavSubjectId(folder.subjectId);
          setNavFolderId(folder.id);
        }}
        className="flex w-full cursor-pointer items-center gap-3 px-4 py-2.5 text-left transition-colors hover:bg-[color-mix(in_srgb,var(--bg)_65%,var(--card))]"
      >
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[color-mix(in_srgb,var(--e3)_10%,var(--bg))] text-[var(--e3)]">
          <FolderOpen className="h-4 w-4" aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-semibold text-[var(--ink)]">{folder.name}</div>
          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-[var(--mute)] tabular-nums">
            <span>{folder.provenanceLabel}</span>
            <span aria-hidden="true">·</span>
            <span>{summary}</span>
            {folder.childFolderIds.length > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span>
                  {folder.childFolderIds.length} subfolder
                  {folder.childFolderIds.length === 1 ? '' : 's'}
                </span>
              </>
            )}
            {updatedLabel && (
              <>
                <span aria-hidden="true">·</span>
                <span>{updatedLabel}</span>
              </>
            )}
          </div>
        </div>
        <ChevronRight className="h-4 w-4 shrink-0 text-[var(--mute)]" aria-hidden="true" />
      </button>
    );
  };

  const renderSubjectFolderEntry = (subj: HierarchySubjectNode) => {
    const updatedLabel = formatRelativeDate(subj.latestUpdatedAtMs);
    const summary = formatTypeCountsSummary(subj.counts);
    return (
      <button
        key={subj.navId}
        type="button"
        onClick={() => {
          setNavSubjectId(subj.id);
          setNavFolderId(null);
        }}
        className="sd-card flex h-full w-full cursor-pointer items-center gap-4 px-5 py-4 text-left transition-colors hover:border-[var(--e3)]"
      >
        <span
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl"
          style={{
            backgroundColor: `color-mix(in srgb, ${subj.color} 14%, var(--bg))`,
            color: subj.color,
          }}
        >
          <Folder className="h-5 w-5" aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1 space-y-1">
          <div className="text-[15px] font-semibold leading-snug text-[var(--ink)] break-words">
            {subj.name}
          </div>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[var(--mute)] tabular-nums">
            {subj.examBoard && <span className="font-medium">{subj.examBoard}</span>}
            {subj.examBoard && <span aria-hidden="true">·</span>}
            <span>{summary}</span>
            {updatedLabel && (
              <>
                <span aria-hidden="true">·</span>
                <span>{updatedLabel}</span>
              </>
            )}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5 text-xs font-medium text-[var(--mute)] tabular-nums">
          <span>{subj.counts.totalResources}</span>
          <ChevronRight className="h-4 w-4" aria-hidden="true" />
        </div>
      </button>
    );
  };

  const activeLocationLabel = activeFolderNode
    ? activeFolderNode.name
    : activeSubjectNode
      ? activeSubjectNode.name
      : 'All Resources';

  return (
    <div className="h-full overflow-y-auto bg-[var(--bg)]">
      <div className="mx-auto max-w-6xl space-y-4 px-4 py-6 sm:px-6">
        {/* Header */}
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="min-w-0">
            <h1 className="font-display text-2xl font-extrabold tracking-tight text-[var(--ink)]">
              All Resources
            </h1>
            <p className="mt-1 text-sm text-[var(--mute)] tabular-nums">
              {counts.notes} note{counts.notes === 1 ? '' : 's'} · {counts.flashcardDecks}{' '}
              flashcard deck{counts.flashcardDecks === 1 ? '' : 's'} · {counts.mcqDecks} MCQ deck
              {counts.mcqDecks === 1 ? '' : 's'}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => onNavigate('notes')}
              className="sd-btn h-9 px-3.5 text-xs whitespace-nowrap"
            >
              <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Notes Studio</span>
            </button>
            <button
              type="button"
              onClick={() => onNavigate('practice')}
              className="sd-btn h-9 px-3.5 text-xs whitespace-nowrap"
            >
              <Layers className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Practice</span>
            </button>
            <button
              type="button"
              onClick={onOpenImport}
              className="sd-btn h-9 px-3.5 text-xs whitespace-nowrap"
            >
              <Upload className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Import</span>
            </button>
            <button
              type="button"
              onClick={() => setNewNoteOpen((v) => !v)}
              className="sd-btn-pri h-9 px-3.5 text-xs whitespace-nowrap"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>New Note</span>
            </button>
          </div>
        </div>

        {/* Quick inline note creation */}
        {newNoteOpen && (
          <div className="sd-card flex flex-wrap items-center gap-2 p-3">
            <input
              type="text"
              value={newNoteTitle}
              onChange={(e) => setNewNoteTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleCreateQuickNote();
                if (e.key === 'Escape') setNewNoteOpen(false);
              }}
              placeholder={
                activeSubjectNode
                  ? `New note in ${activeLocationLabel}…`
                  : 'Note title…'
              }
              autoFocus
              className="min-w-[200px] flex-1 rounded-lg border border-[var(--line)] bg-[var(--bg)] px-3 py-2 text-sm text-[var(--ink)] placeholder:text-[var(--mute)] focus:border-[var(--e3)] focus:outline-none"
            />
            <button
              type="button"
              onClick={handleCreateQuickNote}
              disabled={!newNoteTitle.trim()}
              className="sd-btn-pri h-9 px-4 text-xs disabled:opacity-50"
            >
              Create &amp; Open
            </button>
            <button
              type="button"
              onClick={() => setNewNoteOpen(false)}
              className="sd-btn h-9 w-9 p-0"
              aria-label="Cancel new note"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        )}

        {statusMessage && (
          <div className="flex items-center justify-between gap-2 rounded-xl border border-[var(--line)] bg-[var(--card)] px-3.5 py-2 text-xs text-[var(--ink)]">
            <span>{statusMessage}</span>
            <button
              type="button"
              onClick={() => setStatusMessage(null)}
              className="cursor-pointer text-[var(--mute)] hover:text-[var(--ink)]"
              aria-label="Dismiss notice"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        )}

        {/* Toolbar: View switcher + Type tabs + Search + Sort */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="sd-seg" role="group" aria-label="View mode">
              <button
                type="button"
                aria-pressed={viewMode === 'browse'}
                onClick={() => setViewMode('browse')}
                className="sd-seg-btn inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs whitespace-nowrap"
              >
                <LayoutGrid className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Folders</span>
              </button>
              <button
                type="button"
                aria-pressed={viewMode === 'all'}
                onClick={() => setViewMode('all')}
                className="sd-seg-btn inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs whitespace-nowrap"
              >
                <List className="h-3.5 w-3.5" aria-hidden="true" />
                <span>All items</span>
              </button>
            </div>

            <div className="sd-seg" role="tablist" aria-label="Resource type">
              {TYPE_TABS.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={typeFilter === tab.id}
                  aria-pressed={typeFilter === tab.id}
                  onClick={() => setTypeFilter(tab.id)}
                  className="sd-seg-btn px-3 py-1.5 text-xs whitespace-nowrap"
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-1 flex-wrap items-center justify-end gap-2">
            <div className="relative min-w-[200px] flex-1 sm:max-w-xs">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--mute)]"
                aria-hidden="true"
              />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search notes, decks, folders…"
                className="h-9 w-full rounded-lg border border-[var(--line)] bg-[var(--card)] pl-8 pr-3 text-xs text-[var(--ink)] placeholder:text-[var(--mute)] focus:border-[var(--e3)] focus:outline-none"
              />
            </div>

            {viewMode === 'all' && (
              <select
                aria-label="Filter by subject"
                value={subjectFilter}
                onChange={(e) => setSubjectFilter(e.target.value)}
                className="h-9 rounded-lg border border-[var(--line)] bg-[var(--card)] px-2.5 text-xs text-[var(--ink)] focus:border-[var(--e3)] focus:outline-none"
              >
                <option value="all">All subjects</option>
                {workspace.subjects.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
                {hierarchy.subjectById.has('') && (
                  <option value="unassigned">Uncategorized</option>
                )}
              </select>
            )}

            <select
              aria-label="Sort resources"
              value={sort}
              onChange={(e) => setSort(e.target.value as LibrarySortMode)}
              className="h-9 rounded-lg border border-[var(--line)] bg-[var(--card)] px-2.5 text-xs text-[var(--ink)] focus:border-[var(--e3)] focus:outline-none"
            >
              <option value="updated">Recent</option>
              <option value="title">Title A–Z</option>
              <option value="count">Most items</option>
              <option value="due">Due first</option>
            </select>
          </div>
        </div>

        {/* Breadcrumb bar (Browse mode) */}
        {viewMode === 'browse' && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[color-mix(in_srgb,var(--line)_72%,transparent)] pb-2.5">
            <nav aria-label="Resource location" className="flex min-w-0 flex-wrap items-center gap-1 text-xs">
              {breadcrumbs.map((crumb, idx) => {
                const isLast = idx === breadcrumbs.length - 1;
                return (
                  <span key={`${crumb.kind}:${crumb.subjectId ?? 'root'}:${crumb.folderId ?? ''}:${crumb.typeFilter ?? ''}`} className="flex items-center gap-1">
                    {idx > 0 && (
                      <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--mute)]" aria-hidden="true" />
                    )}
                    <button
                      type="button"
                      onClick={() =>
                        navigateToBreadcrumb(crumb.subjectId, crumb.folderId, crumb.typeFilter)
                      }
                      aria-current={isLast ? 'page' : undefined}
                      className={`cursor-pointer truncate rounded px-1.5 py-0.5 transition-colors ${
                        isLast
                          ? 'font-semibold text-[var(--ink)]'
                          : 'text-[var(--mute)] hover:bg-[var(--card)] hover:text-[var(--ink)]'
                      }`}
                    >
                      {crumb.label}
                    </button>
                  </span>
                );
              })}
            </nav>

            {query.trim() && activeSubjectNode && (
              <div className="flex items-center gap-1 text-[11.5px] text-[var(--mute)]">
                <button
                  type="button"
                  onClick={() => setSearchScope('local')}
                  className={`cursor-pointer rounded px-2 py-0.5 ${
                    searchScope === 'local'
                      ? 'bg-[var(--card)] font-semibold text-[var(--ink)]'
                      : 'hover:text-[var(--ink)]'
                  }`}
                >
                  This folder
                </button>
                <span aria-hidden="true">/</span>
                <button
                  type="button"
                  onClick={() => setSearchScope('global')}
                  className={`cursor-pointer rounded px-2 py-0.5 ${
                    searchScope === 'global'
                      ? 'bg-[var(--card)] font-semibold text-[var(--ink)]'
                      : 'hover:text-[var(--ink)]'
                  }`}
                >
                  Everywhere
                </button>
              </div>
            )}
          </div>
        )}

        {/* Content Area */}
        {viewMode === 'all' || isShowingGlobalSearch ? (
          flatFilteredItems.length === 0 ? (
            <div className="sd-card px-6 py-14 text-center">
              <p className="text-sm font-semibold text-[var(--ink)]">
                {hierarchy.items.length === 0 ? 'Your library is empty' : 'No matching items'}
              </p>
              <p className="mt-1 text-xs text-[var(--mute)]">
                {hierarchy.items.length === 0
                  ? 'Create a note or import notes, flashcards, or MCQ decks to get started.'
                  : 'Try clearing your search or changing the subject/type filter.'}
              </p>
              <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={() => setNewNoteOpen(true)}
                  className="sd-btn-pri h-9 px-4 text-xs"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Create Note</span>
                </button>
                <button type="button" onClick={onOpenImport} className="sd-btn h-9 px-4 text-xs">
                  <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Import Content</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-2">
              {isShowingGlobalSearch && (
                <p className="text-xs text-[var(--mute)] tabular-nums">
                  {flatFilteredItems.length} result{flatFilteredItems.length === 1 ? '' : 's'} across
                  all resources for “{query.trim()}”
                </p>
              )}
              <div className="sd-card overflow-hidden divide-y divide-[var(--line)]">
                {flatFilteredItems.map((item) => renderResourceRow(item, true))}
              </div>
            </div>
          )
        ) : currentBrowseContents?.level === 'root' ? (
          currentBrowseContents.subjects.length === 0 ? (
            <div className="sd-card px-6 py-14 text-center">
              <p className="text-sm font-semibold text-[var(--ink)]">
                {hierarchy.items.length === 0 ? 'Your library is empty' : 'No matching subjects'}
              </p>
              <p className="mt-1 text-xs text-[var(--mute)]">
                Create a note or import content to start organizing your subjects.
              </p>
              <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={() => setNewNoteOpen(true)}
                  className="sd-btn-pri h-9 px-4 text-xs"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Create Note</span>
                </button>
                <button type="button" onClick={onOpenImport} className="sd-btn h-9 px-4 text-xs">
                  <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Import Content</span>
                </button>
              </div>
            </div>
          ) : (
            <div
              className={`grid gap-4 ${
                currentBrowseContents.subjects.length === 1
                  ? 'grid-cols-1'
                  : currentBrowseContents.subjects.length === 2
                    ? 'grid-cols-1 sm:grid-cols-2'
                    : 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-[repeat(auto-fit,minmax(310px,1fr))]'
              }`}
            >
              {currentBrowseContents.subjects.map((subj) => renderSubjectFolderEntry(subj))}
            </div>
          )
        ) : currentBrowseContents ? (
          <div className="space-y-4">
            {/* Compact resource-type quick drill-in summary for the current subject / folder */}
            {typeFilter === 'all' && !query.trim() && (
              <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-xs text-[var(--mute)] tabular-nums">
                {currentBrowseContents.scopeCounts.notes > 0 && (
                  <button
                    type="button"
                    onClick={() => setTypeFilter('note')}
                    className="inline-flex cursor-pointer items-center gap-1.5 hover:text-[var(--ink)]"
                  >
                    <BookOpen className="h-3.5 w-3.5 text-[var(--e3)]" aria-hidden="true" />
                    <span>
                      {currentBrowseContents.scopeCounts.notes} note
                      {currentBrowseContents.scopeCounts.notes === 1 ? '' : 's'}
                    </span>
                  </button>
                )}
                {currentBrowseContents.scopeCounts.flashcardDecks > 0 && (
                  <button
                    type="button"
                    onClick={() => setTypeFilter('flashcards')}
                    className="inline-flex cursor-pointer items-center gap-1.5 hover:text-[var(--ink)]"
                  >
                    <Layers className="h-3.5 w-3.5 text-[var(--ok)]" aria-hidden="true" />
                    <span>
                      {currentBrowseContents.scopeCounts.flashcardDecks} flashcard deck
                      {currentBrowseContents.scopeCounts.flashcardDecks === 1 ? '' : 's'}
                    </span>
                  </button>
                )}
                {currentBrowseContents.scopeCounts.mcqDecks > 0 && (
                  <button
                    type="button"
                    onClick={() => setTypeFilter('mcq')}
                    className="inline-flex cursor-pointer items-center gap-1.5 hover:text-[var(--ink)]"
                  >
                    <ListChecks className="h-3.5 w-3.5 text-[var(--e2)]" aria-hidden="true" />
                    <span>
                      {currentBrowseContents.scopeCounts.mcqDecks} MCQ deck
                      {currentBrowseContents.scopeCounts.mcqDecks === 1 ? '' : 's'}
                    </span>
                  </button>
                )}
              </div>
            )}

            {currentBrowseContents.folders.length === 0 &&
            currentBrowseContents.items.length === 0 ? (
              <div className="sd-card px-6 py-12 text-center">
                <p className="text-sm font-semibold text-[var(--ink)]">
                  {query.trim() ? 'No matching items in this folder' : 'This folder is empty'}
                </p>
                <p className="mt-1 text-xs text-[var(--mute)]">
                  {query.trim()
                    ? 'Switch to searching everywhere or clear your filter.'
                    : 'Create a note here or move existing resources into this subject.'}
                </p>
                {query.trim() && searchScope === 'local' && (
                  <button
                    type="button"
                    onClick={() => setSearchScope('global')}
                    className="sd-btn mt-3 h-8 px-3 text-xs"
                  >
                    Search all resources
                  </button>
                )}
              </div>
            ) : (
              <div className="sd-card overflow-hidden divide-y divide-[var(--line)]">
                {currentBrowseContents.folders.map((folder) => renderFolderRow(folder))}
                {currentBrowseContents.items.map((item) =>
                  renderResourceRow(item, typeFilter !== 'all' || Boolean(query.trim()))
                )}
              </div>
            )}
          </div>
        ) : null}

        {/* Move Dialog (Preserves IDs, Content, and Review History) */}
        {movingItem && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) setMovingItem(null);
            }}
            role="dialog"
            aria-modal="true"
            aria-label="Move item"
          >
            <div className="sd-card w-full max-w-md space-y-4 p-5">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h2 className="font-display text-base font-bold text-[var(--ink)]">
                    Move “{movingItem.title}”
                  </h2>
                  <p className="mt-0.5 text-xs text-[var(--mute)]">
                    IDs, content, and spaced-repetition history are preserved.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setMovingItem(null)}
                  className="sd-btn h-7 w-7 p-0"
                  aria-label="Close move dialog"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>

              <div className="space-y-3">
                <label className="block space-y-1 text-xs">
                  <span className="font-semibold text-[var(--ink)]">Subject</span>
                  <select
                    value={moveSubjectId}
                    onChange={(e) => {
                      setMoveSubjectId(e.target.value);
                      setMoveTopicId('');
                      setMoveFolderId('__preserve__');
                    }}
                    className="h-9 w-full rounded-lg border border-[var(--line)] bg-[var(--bg)] px-3 text-sm text-[var(--ink)] focus:border-[var(--e3)] focus:outline-none"
                  >
                    <option value="">Uncategorized (No subject)</option>
                    {workspace.subjects.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </label>

                {movingItem.type === 'note' && (
                  <label className="block space-y-1 text-xs">
                    <span className="font-semibold text-[var(--ink)]">Folder placement</span>
                    <select
                      value={moveFolderId}
                      onChange={(e) => setMoveFolderId(e.target.value)}
                      className="h-9 w-full rounded-lg border border-[var(--line)] bg-[var(--bg)] px-3 text-sm text-[var(--ink)] focus:border-[var(--e3)] focus:outline-none"
                    >
                      <option value="__preserve__">Keep / mirror current folder path</option>
                      <option value="__root__">Subject root (no folder)</option>
                      {moveSubjectFolders.map((f) => (
                        <option key={f.id} value={f.id}>
                          {f.name}
                        </option>
                      ))}
                    </select>
                  </label>
                )}

                {movingItem.type === 'flashcards' && (
                  <label className="block space-y-1 text-xs">
                    <span className="font-semibold text-[var(--ink)]">Topic link (optional)</span>
                    <select
                      value={moveTopicId}
                      onChange={(e) => setMoveTopicId(e.target.value)}
                      className="h-9 w-full rounded-lg border border-[var(--line)] bg-[var(--bg)] px-3 text-sm text-[var(--ink)] focus:border-[var(--e3)] focus:outline-none"
                    >
                      <option value="">No specific topic</option>
                      {moveSubjectTopics.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setMovingItem(null)}
                  className="sd-btn h-9 px-3.5 text-xs"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => void handleConfirmMove()}
                  disabled={
                    moveSubjectId === movingItem.subjectId &&
                    moveTopicId === (movingItem.topicId || '') &&
                    moveFolderId === '__preserve__'
                  }
                  className="sd-btn-pri h-9 px-4 text-xs disabled:opacity-50"
                >
                  Move
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
