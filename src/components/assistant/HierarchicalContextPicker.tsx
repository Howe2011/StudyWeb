import { useMemo, useState } from 'react';
import {
  BookOpen,
  Check,
  ChevronRight,
  Folder,
  FolderOpen,
  Layers,
  ListChecks,
  Plus,
  Search,
} from 'lucide-react';
import {
  AssistantContextRef,
  AssistantContextResourceType,
} from '../../lib/assistantStore';
import {
  LibraryItemType,
  LibrarySortMode,
  UnifiedLibraryItem,
} from '../../lib/contentLibrary';
import {
  buildHierarchyBreadcrumbs,
  buildResourceHierarchy,
  formatTypeCountsSummary,
  getLibraryItemResourceKey,
  HierarchyFolderNode,
  HierarchySubjectNode,
  libraryTypeToContextKind,
  normalizeHierarchySubjectId,
  ResourceHierarchy,
} from '../../lib/resourceHierarchy';
import type { StudyWebContextIndex } from '../../lib/studywebContextIndex';
import type { QuizDeckSummary, WorkspaceData } from '../../types';

export interface HierarchicalContextPickerProps {
  workspace: WorkspaceData;
  mcqDecks: QuizDeckSummary[];
  contextIndex: StudyWebContextIndex;
  /** Optional pre-derived hierarchy so callers sharing one memoized tree avoid rebuilding it. */
  hierarchy?: ResourceHierarchy;
  attachedRefs: AssistantContextRef[];
  onToggleRef: (ref: AssistantContextRef) => void;
  variant?: 'compact' | 'panel';
}

const TYPE_FILTERS: Array<{ id: 'all' | LibraryItemType; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'note', label: 'Notes' },
  { id: 'flashcards', label: 'Flashcards' },
  { id: 'mcq', label: 'MCQs' },
];

export function buildRefFromLibraryItem(item: UnifiedLibraryItem): AssistantContextRef {
  if (item.type === 'note') {
    return {
      kind: 'note',
      id: item.noteTopicId || item.id.replace(/^note:/, ''),
      subjectId: item.subjectId,
      subjectName: item.subjectName,
      title: item.title,
      excerpt: '',
      itemCount: item.itemCount,
    };
  }
  if (item.type === 'flashcards') {
    const rk = getLibraryItemResourceKey(item);
    const deckKey = rk.startsWith('flashcard_deck:') ? rk.slice('flashcard_deck:'.length) : item.id;
    return {
      kind: 'flashcard_deck',
      id: deckKey,
      subjectId: item.flashcardSubjectId ?? item.subjectId,
      subjectName: item.subjectName,
      title: item.title,
      excerpt: '',
      itemCount: item.itemCount,
    };
  }
  return {
    kind: 'mcq_deck',
    id: item.mcqDeckId || item.id.replace(/^mcq:/, ''),
    subjectId: item.subjectId,
    subjectName: item.subjectName,
    title: item.title,
    excerpt: '',
    itemCount: item.itemCount,
  };
}

export function buildRefFromSubject(subj: HierarchySubjectNode): AssistantContextRef {
  return {
    kind: 'subject',
    id: subj.id,
    subjectId: subj.id,
    subjectName: subj.name,
    title: subj.name,
    excerpt: formatTypeCountsSummary(subj.counts),
    itemCount: subj.counts.totalResources,
  };
}

export function buildRefFromFolder(
  folder: HierarchyFolderNode,
  subjectName: string,
  typeFilter?: LibraryItemType | null
): AssistantContextRef {
  const matchingItems = typeFilter
    ? folder.allItems.filter((it) => it.type === typeFilter)
    : folder.allItems;
  const resourceKeys = Array.from(new Set(matchingItems.map(getLibraryItemResourceKey)));
  const resourceTypes: AssistantContextResourceType[] | undefined = typeFilter
    ? [libraryTypeToContextKind(typeFilter)]
    : undefined;
  const typeSuffix =
    typeFilter === 'note'
      ? ' · Notes'
      : typeFilter === 'flashcards'
        ? ' · Flashcards'
        : typeFilter === 'mcq'
          ? ' · MCQs'
          : '';
  return {
    kind: 'section',
    id: typeFilter ? `${folder.id}:${typeFilter}` : folder.id,
    subjectId: folder.subjectId,
    subjectName,
    title: `${folder.name}${typeSuffix}`,
    excerpt: `${matchingItems.length} resource${matchingItems.length === 1 ? '' : 's'}`,
    itemCount: matchingItems.length,
    resourceKeys,
    ...(resourceTypes ? { resourceTypes } : {}),
    folderSource: folder.provenance,
  };
}

export function buildRefFromSubjectType(
  subj: HierarchySubjectNode,
  typeFilter: LibraryItemType
): AssistantContextRef {
  const matchingItems = subj.allItems.filter((it) => it.type === typeFilter);
  const resourceKeys = Array.from(new Set(matchingItems.map(getLibraryItemResourceKey)));
  const contextType = libraryTypeToContextKind(typeFilter);
  const label =
    typeFilter === 'note' ? 'Notes' : typeFilter === 'flashcards' ? 'Flashcards' : 'MCQs';
  return {
    kind: 'section',
    id: `subject:${subj.id || '__uncategorized__'}:${typeFilter}`,
    subjectId: subj.id,
    subjectName: subj.name,
    title: `${subj.name} · ${label}`,
    excerpt: `${matchingItems.length} ${label.toLowerCase()}`,
    itemCount: matchingItems.length,
    resourceKeys,
    resourceTypes: [contextType],
  };
}

export function isRefAttached(
  attachedRefs: AssistantContextRef[],
  kind: AssistantContextRef['kind'],
  id: string
): boolean {
  return attachedRefs.some((r) => r.kind === kind && r.id === id);
}

export function findCoveringSubjectRef(
  attachedRefs: AssistantContextRef[],
  subjectId: string
): AssistantContextRef | undefined {
  const norm = normalizeHierarchySubjectId(subjectId);
  return attachedRefs.find(
    (r) => r.kind === 'subject' && normalizeHierarchySubjectId(r.id) === norm
  );
}

function renderItemIcon(type: LibraryItemType, className = 'h-3.5 w-3.5') {
  if (type === 'note') return <BookOpen className={`${className} shrink-0 text-[var(--e3)]`} aria-hidden="true" />;
  if (type === 'flashcards') return <Layers className={`${className} shrink-0 text-[var(--ok)]`} aria-hidden="true" />;
  return <ListChecks className={`${className} shrink-0 text-[var(--e2)]`} aria-hidden="true" />;
}

function sortLibraryItems(items: UnifiedLibraryItem[], sort: LibrarySortMode): UnifiedLibraryItem[] {
  const copy = [...items];
  copy.sort((a, b) => {
    if (sort === 'updated') return b.updatedAtMs - a.updatedAtMs || a.title.localeCompare(b.title);
    if (sort === 'count') return b.itemCount - a.itemCount || a.title.localeCompare(b.title);
    return a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: 'base' });
  });
  return copy;
}

export function HierarchicalContextPicker({
  workspace,
  mcqDecks,
  contextIndex,
  hierarchy: externalHierarchy,
  attachedRefs,
  onToggleRef,
  variant = 'panel',
}: HierarchicalContextPickerProps) {
  const [navSubjectId, setNavSubjectId] = useState<string | null>(null);
  const [navFolderId, setNavFolderId] = useState<string | null>(null);
  const [typeFilter, setTypeFilter] = useState<'all' | LibraryItemType>('all');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<LibrarySortMode>('title');

  // Reuse pre-derived hierarchy if supplied, else memoize once locally (0 API calls!)
  const hierarchy = useMemo(
    () => externalHierarchy ?? buildResourceHierarchy(workspace, mcqDecks),
    [externalHierarchy, workspace, mcqDecks]
  );

  const activeSubjectNode = useMemo(() => {
    if (navSubjectId === null) return null;
    return hierarchy.subjectById.get(normalizeHierarchySubjectId(navSubjectId)) ?? null;
  }, [hierarchy, navSubjectId]);

  const activeFolderNode = useMemo(() => {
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
        typeFilter: typeFilter !== 'all' ? typeFilter : null,
      }),
    [hierarchy, activeSubjectNode, activeFolderNode, typeFilter]
  );

  const isSearching = query.trim().length > 0;

  // Global search across FULL library (no arbitrary 12/6 item cap!)
  const searchResults = useMemo(() => {
    if (!isSearching) return [];
    const q = query.trim().toLowerCase();
    const matched = hierarchy.items.filter((item) => {
      if (typeFilter !== 'all' && item.type !== typeFilter) return false;
      const hay = `${item.title} ${item.subjectName} ${item.folderPath || ''} ${item.folderSourceLabel || ''}`.toLowerCase();
      return hay.includes(q);
    });
    return sortLibraryItems(matched, sort);
  }, [hierarchy.items, isSearching, query, typeFilter, sort]);

  // Scoped browse view contents
  const browseView = useMemo(() => {
    if (isSearching) return null;
    if (!activeSubjectNode) {
      const subjects = hierarchy.subjects.filter((s) => {
        if (typeFilter === 'note') return s.counts.notes > 0;
        if (typeFilter === 'flashcards') return s.counts.flashcardDecks > 0;
        if (typeFilter === 'mcq') return s.counts.mcqDecks > 0;
        return true;
      });
      return {
        level: 'root' as const,
        subjects,
        folders: [] as HierarchyFolderNode[],
        items: [] as UnifiedLibraryItem[],
      };
    }

    const folderIds = activeFolderNode
      ? activeFolderNode.childFolderIds
      : activeSubjectNode.rootFolderIds;
    const rawItems = activeFolderNode ? activeFolderNode.directItems : activeSubjectNode.rootItems;
    const allScopeItems = activeFolderNode ? activeFolderNode.allItems : activeSubjectNode.allItems;

    if (typeFilter !== 'all') {
      return {
        level: activeFolderNode ? ('folder' as const) : ('subject' as const),
        subjects: [] as HierarchySubjectNode[],
        folders: [] as HierarchyFolderNode[],
        items: sortLibraryItems(
          allScopeItems.filter((it) => it.type === typeFilter),
          sort
        ),
      };
    }

    const folders = folderIds
      .map((id) => hierarchy.foldersById.get(id))
      .filter((f): f is HierarchyFolderNode => f !== undefined && f.counts.totalResources > 0);

    return {
      level: activeFolderNode ? ('folder' as const) : ('subject' as const),
      subjects: [] as HierarchySubjectNode[],
      folders,
      items: sortLibraryItems(rawItems, sort),
    };
  }, [isSearching, activeSubjectNode, activeFolderNode, hierarchy, typeFilter, sort]);

  const listMaxHeight = variant === 'compact' ? 'max-h-[250px]' : '';

  const renderItemRow = (item: UnifiedLibraryItem, showPath = false) => {
    const ref = buildRefFromLibraryItem(item);
    const exactSelected = isRefAttached(attachedRefs, ref.kind, ref.id);
    const parentSubject = findCoveringSubjectRef(attachedRefs, item.subjectId);
    const rk = getLibraryItemResourceKey(item);
    const resMeta = contextIndex.resources.get(rk);

    const metaParts: string[] = [];
    if (showPath) metaParts.push(item.subjectName);
    if (showPath && item.folderPath) metaParts.push(item.folderPath);
    if (item.type === 'flashcards') metaParts.push(`${item.itemCount} cards`);
    else if (item.type === 'mcq') metaParts.push(`${item.itemCount} Qs`);
    if (resMeta) metaParts.push(`~${resMeta.totalEstimatedTokens.toLocaleString()} est. tok`);
    if (parentSubject && !exactSelected) metaParts.push(`via ${parentSubject.title}`);

    return (
      <button
        key={item.id}
        type="button"
        onClick={() => onToggleRef(ref)}
        className={`flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors ${
          exactSelected
            ? 'bg-[color-mix(in_srgb,var(--e3)_12%,var(--card))] text-[var(--ink)]'
            : parentSubject
              ? 'bg-[color-mix(in_srgb,var(--line)_25%,transparent)] text-[var(--mute)] hover:bg-[var(--bg)]'
              : 'text-[var(--ink)] hover:bg-[var(--bg)]'
        }`}
      >
        {renderItemIcon(item.type)}
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[12px] font-medium leading-tight">{item.title}</span>
          {metaParts.length > 0 && (
            <span className="block truncate text-[10.5px] text-[var(--mute)] tabular-nums">
              {metaParts.join(' · ')}
            </span>
          )}
        </span>
        {exactSelected ? (
          <Check className="h-3.5 w-3.5 shrink-0 text-[var(--e3)]" aria-hidden="true" />
        ) : parentSubject ? (
          <Check className="h-3.5 w-3.5 shrink-0 opacity-45" aria-hidden="true" />
        ) : (
          <Plus className="h-3.5 w-3.5 shrink-0 text-[var(--mute)] opacity-70" aria-hidden="true" />
        )}
      </button>
    );
  };

  // Compute "Select all in current scope" action for subject/folder/type levels
  const scopeBulkRef = useMemo<AssistantContextRef | null>(() => {
    if (isSearching || !activeSubjectNode) return null;
    if (activeFolderNode) {
      const ref = buildRefFromFolder(
        activeFolderNode,
        activeSubjectNode.name,
        typeFilter !== 'all' ? typeFilter : null
      );
      return (ref.resourceKeys?.length ?? 0) > 0 ? ref : null;
    }
    if (typeFilter !== 'all') {
      const ref = buildRefFromSubjectType(activeSubjectNode, typeFilter);
      return (ref.resourceKeys?.length ?? 0) > 0 ? ref : null;
    }
    return buildRefFromSubject(activeSubjectNode);
  }, [isSearching, activeSubjectNode, activeFolderNode, typeFilter]);

  const scopeBulkAttached = scopeBulkRef
    ? isRefAttached(attachedRefs, scopeBulkRef.kind, scopeBulkRef.id)
    : false;

  const scopeBulkLabel = useMemo(() => {
    if (!scopeBulkRef) return '';
    if (scopeBulkRef.kind === 'subject') return `Attach entire ${scopeBulkRef.title}`;
    const typeLabel =
      typeFilter === 'note'
        ? 'notes'
        : typeFilter === 'flashcards'
          ? 'flashcard decks'
          : typeFilter === 'mcq'
            ? 'MCQ decks'
            : 'items';
    return activeFolderNode
      ? `Select all ${scopeBulkRef.resourceKeys?.length ?? 0} ${typeLabel} in folder`
      : `Select all ${scopeBulkRef.resourceKeys?.length ?? 0} ${typeLabel}`;
  }, [scopeBulkRef, typeFilter, activeFolderNode]);

  return (
    <div className="space-y-2 text-[12px]">
      {/* Search + Sort */}
      <div className="flex items-center gap-1.5">
        <div className="relative min-w-0 flex-1">
          <Search
            className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--mute)]"
            aria-hidden="true"
          />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search all notes, decks, folders…"
            aria-label="Search study context"
            className="w-full rounded-lg border border-[var(--line)] bg-[var(--bg)] py-1.5 pl-8 pr-2 text-[12px] text-[var(--ink)] placeholder:text-[var(--mute)] focus:border-[var(--e3)] focus:outline-none"
          />
        </div>
        <select
          aria-label="Sort context items"
          value={sort}
          onChange={(e) => setSort(e.target.value as LibrarySortMode)}
          className="h-[30px] shrink-0 rounded-lg border border-[var(--line)] bg-[var(--bg)] px-1.5 text-[11px] text-[var(--ink)] focus:border-[var(--e3)] focus:outline-none"
        >
          <option value="title">A–Z</option>
          <option value="updated">Recent</option>
          <option value="count">Size</option>
        </select>
      </div>

      {/* Resource-type filter tabs */}
      <div className="grid grid-cols-4 gap-0.5 rounded-lg border border-[var(--line)] bg-[var(--bg)] p-0.5 text-[11px]">
        {TYPE_FILTERS.map((tf) => (
          <button
            key={tf.id}
            type="button"
            onClick={() => setTypeFilter(tf.id)}
            aria-pressed={typeFilter === tf.id}
            className={`cursor-pointer rounded-md py-1 font-medium transition-colors whitespace-nowrap ${
              typeFilter === tf.id
                ? 'bg-[var(--card)] text-[var(--ink)]'
                : 'text-[var(--mute)] hover:text-[var(--ink)]'
            }`}
          >
            {tf.label}
          </button>
        ))}
      </div>

      {/* Breadcrumbs when browsing */}
      {!isSearching && (activeSubjectNode || typeFilter !== 'all') && (
        <nav
          aria-label="Context folder path"
          className="flex flex-wrap items-center gap-0.5 border-b border-[color-mix(in_srgb,var(--line)_65%,transparent)] pb-1.5 text-[11px]"
        >
          {breadcrumbs.map((crumb, idx) => {
            const isLast = idx === breadcrumbs.length - 1;
            return (
              <span
                key={`${crumb.kind}:${crumb.subjectId ?? 'root'}:${crumb.folderId ?? ''}:${crumb.typeFilter ?? ''}`}
                className="flex min-w-0 items-center gap-0.5"
              >
                {idx > 0 && (
                  <ChevronRight className="h-3 w-3 shrink-0 text-[var(--mute)]" aria-hidden="true" />
                )}
                <button
                  type="button"
                  onClick={() => {
                    setNavSubjectId(crumb.subjectId);
                    setNavFolderId(crumb.folderId);
                    setTypeFilter(crumb.typeFilter ?? 'all');
                  }}
                  className={`cursor-pointer truncate rounded px-1 py-0.5 ${
                    isLast
                      ? 'font-semibold text-[var(--ink)]'
                      : 'text-[var(--mute)] hover:bg-[var(--bg)] hover:text-[var(--ink)]'
                  }`}
                >
                  {crumb.kind === 'root' ? 'All' : crumb.label}
                </button>
              </span>
            );
          })}
        </nav>
      )}

      {/* One-click bulk attach for current subject / folder / type */}
      {scopeBulkRef && (
        <button
          type="button"
          onClick={() => onToggleRef(scopeBulkRef)}
          className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-[11.5px] font-medium transition-colors ${
            scopeBulkAttached
              ? 'border-[var(--e3)] bg-[color-mix(in_srgb,var(--e3)_12%,var(--card))] text-[var(--ink)]'
              : 'border-[var(--line)] bg-[var(--bg)] text-[var(--ink)] hover:border-[var(--e3)]'
          }`}
        >
          <span className="truncate">{scopeBulkLabel}</span>
          {scopeBulkAttached ? (
            <Check className="h-3.5 w-3.5 shrink-0 text-[var(--e3)]" aria-hidden="true" />
          ) : (
            <Plus className="h-3.5 w-3.5 shrink-0 text-[var(--mute)]" aria-hidden="true" />
          )}
        </button>
      )}

      {/* Main scrollable list */}
      <div className={`space-y-0.5 overflow-y-auto ${listMaxHeight}`}>
        {isSearching ? (
          searchResults.length === 0 ? (
            <p className="px-2 py-4 text-center text-[11.5px] text-[var(--mute)]">
              No matching resources found.
            </p>
          ) : (
            <>
              <div className="px-2 pb-1 text-[10.5px] text-[var(--mute)] tabular-nums">
                {searchResults.length} match{searchResults.length === 1 ? '' : 'es'} across library
              </div>
              {searchResults.map((item) => renderItemRow(item, true))}
            </>
          )
        ) : browseView?.level === 'root' ? (
          browseView.subjects.length === 0 ? (
            <p className="px-2 py-4 text-center text-[11.5px] text-[var(--mute)]">
              No subjects with matching resources.
            </p>
          ) : (
            browseView.subjects.map((subj) => {
              const subjRef = buildRefFromSubject(subj);
              const selected = isRefAttached(attachedRefs, 'subject', subj.id);
              return (
                <div
                  key={subj.navId}
                  className={`flex items-center gap-1 rounded-lg transition-colors ${
                    selected
                      ? 'bg-[color-mix(in_srgb,var(--e3)_10%,var(--card))]'
                      : 'hover:bg-[var(--bg)]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setNavSubjectId(subj.id);
                      setNavFolderId(null);
                    }}
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 px-2 py-1.5 text-left"
                  >
                    <Folder
                      className="h-4 w-4 shrink-0"
                      style={{ color: subj.color }}
                      aria-hidden="true"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[12px] font-medium text-[var(--ink)]">
                        {subj.name}
                      </span>
                      <span className="block truncate text-[10.5px] text-[var(--mute)] tabular-nums">
                        {formatTypeCountsSummary(subj.counts)}
                      </span>
                    </span>
                    <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--mute)]" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onToggleRef(subjRef)}
                    title={selected ? `Remove ${subj.name}` : `Attach entire ${subj.name}`}
                    aria-label={selected ? `Remove entire ${subj.name}` : `Attach entire ${subj.name}`}
                    className={`mr-1 flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md border text-[11px] transition-colors ${
                      selected
                        ? 'border-[var(--e3)] bg-[var(--e3)] text-white'
                        : 'border-[var(--line)] bg-[var(--card)] text-[var(--mute)] hover:border-[var(--e3)] hover:text-[var(--ink)]'
                    }`}
                  >
                    {selected ? (
                      <Check className="h-3 w-3" aria-hidden="true" />
                    ) : (
                      <Plus className="h-3 w-3" aria-hidden="true" />
                    )}
                  </button>
                </div>
              );
            })
          )
        ) : browseView ? (
          browseView.folders.length === 0 && browseView.items.length === 0 ? (
            <p className="px-2 py-4 text-center text-[11.5px] text-[var(--mute)]">
              No resources in this folder.
            </p>
          ) : (
            <>
              {browseView.folders.map((folder) => {
                const subjName = activeSubjectNode?.name || 'Subject';
                const folderRef = buildRefFromFolder(folder, subjName);
                const selected = isRefAttached(attachedRefs, 'section', folderRef.id);
                const parentSubj = findCoveringSubjectRef(attachedRefs, folder.subjectId);
                return (
                  <div
                    key={folder.id}
                    className={`flex items-center gap-1 rounded-lg transition-colors ${
                      selected
                        ? 'bg-[color-mix(in_srgb,var(--e3)_10%,var(--card))]'
                        : 'hover:bg-[var(--bg)]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => setNavFolderId(folder.id)}
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 px-2 py-1.5 text-left"
                    >
                      <FolderOpen
                        className="h-3.5 w-3.5 shrink-0 text-[var(--e3)]"
                        aria-hidden="true"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[12px] font-medium text-[var(--ink)]">
                          {folder.name}
                        </span>
                        <span className="block truncate text-[10.5px] text-[var(--mute)] tabular-nums">
                          {folder.provenanceLabel} · {formatTypeCountsSummary(folder.counts)}
                        </span>
                      </span>
                      <ChevronRight
                        className="h-3.5 w-3.5 shrink-0 text-[var(--mute)]"
                        aria-hidden="true"
                      />
                    </button>
                    <button
                      type="button"
                      onClick={() => onToggleRef(folderRef)}
                      title={
                        selected
                          ? `Remove ${folder.name}`
                          : parentSubj
                            ? `Already included via ${parentSubj.title}`
                            : `Attach folder ${folder.name}`
                      }
                      aria-label={selected ? `Remove folder ${folder.name}` : `Attach folder ${folder.name}`}
                      className={`mr-1 flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md border transition-colors ${
                        selected
                          ? 'border-[var(--e3)] bg-[var(--e3)] text-white'
                          : parentSubj
                            ? 'border-[var(--line)] bg-[var(--bg)] text-[var(--mute)] opacity-60'
                            : 'border-[var(--line)] bg-[var(--card)] text-[var(--mute)] hover:border-[var(--e3)] hover:text-[var(--ink)]'
                      }`}
                    >
                      {selected || parentSubj ? (
                        <Check className="h-3 w-3" aria-hidden="true" />
                      ) : (
                        <Plus className="h-3 w-3" aria-hidden="true" />
                      )}
                    </button>
                  </div>
                );
              })}
              {browseView.items.map((item) => renderItemRow(item, false))}
            </>
          )
        ) : null}
      </div>
    </div>
  );
}
