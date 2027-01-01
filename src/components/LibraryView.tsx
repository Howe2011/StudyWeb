import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  FolderInput,
  Layers,
  ListChecks,
  Plus,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  buildContentLibraryItems,
  filterAndSortLibraryItems,
  LibraryItemType,
  LibrarySortMode,
  moveFlashcardDeckPreservingHistory,
  moveNoteToSubjectPreservingData,
  UnifiedLibraryItem,
} from '../lib/contentLibrary';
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

const TYPE_TABS: Array<{ id: 'all' | LibraryItemType; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'note', label: 'Notes' },
  { id: 'flashcards', label: 'Flashcards' },
  { id: 'mcq', label: 'MCQs' },
];

function formatRelativeDate(iso: string): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const diffDays = Math.floor((Date.now() - ts) / 86_400_000);
  if (diffDays <= 0) return 'Today';
  if (diffDays === 1) return 'Yesterday';
  if (diffDays < 30) return `${diffDays}d ago`;
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function LibraryView({
  workspace,
  onUpdateWorkspace,
  onNavigate,
  onOpenImport,
}: LibraryViewProps) {
  const [mcqDecks, setMcqDecks] = useState<QuizDeckSummary[]>(() => readCachedCloudDecks() || []);
  const [typeFilter, setTypeFilter] = useState<'all' | LibraryItemType>('all');
  const [subjectFilter, setSubjectFilter] = useState<string>('all');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<LibrarySortMode>('updated');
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

  const allItems = useMemo(
    () => buildContentLibraryItems(workspace, mcqDecks),
    [workspace, mcqDecks]
  );

  const counts = useMemo(() => {
    let notes = 0;
    let flashcards = 0;
    let mcq = 0;
    let unassigned = 0;
    for (const item of allItems) {
      if (item.type === 'note') notes += 1;
      else if (item.type === 'flashcards') flashcards += 1;
      else mcq += 1;
      if (!item.subjectId) unassigned += 1;
    }
    return { all: allItems.length, notes, flashcards, mcq, unassigned };
  }, [allItems]);

  const filteredItems = useMemo(
    () => filterAndSortLibraryItems(allItems, { typeFilter, subjectFilter, query, sort }),
    [allItems, typeFilter, subjectFilter, query, sort]
  );

  const moveSubjectTopics = useMemo(
    () => workspace.topics.filter((t) => t.subjectId === moveSubjectId),
    [workspace.topics, moveSubjectId]
  );

  const moveSubjectFolders = useMemo(
    () => (workspace.noteFolders || []).filter((f) => f.subjectId === moveSubjectId),
    [workspace.noteFolders, moveSubjectId]
  );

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
      subjectFilter !== 'all' && subjectFilter !== 'unassigned' ? subjectFilter : '';
    const newId = makeId('top');
    onUpdateWorkspace((prev) => ({
      ...prev,
      topics: [
        ...prev.topics,
        {
          id: newId,
          subjectId: targetSubjId,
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

  return (
    <div className="h-full overflow-y-auto bg-[var(--bg)]">
      <div className="mx-auto max-w-6xl space-y-5 px-4 py-6 sm:px-6">
        {/* Header */}
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="min-w-0">
            <h1 className="font-display text-2xl font-extrabold tracking-tight text-[var(--ink)]">
              All Resources
            </h1>
            <p className="mt-1 text-sm text-[var(--mute)] tabular-nums">
              {counts.notes} notes · {counts.flashcards} flashcard decks · {counts.mcq} MCQ decks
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
              placeholder="Note title..."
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

        {/* Filter & Search Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3">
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

          <div className="flex flex-1 flex-wrap items-center justify-end gap-2">
            <div className="relative min-w-[200px] flex-1 sm:max-w-xs">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--mute)]"
                aria-hidden="true"
              />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Filter by title, subject, or folder..."
                className="h-9 w-full rounded-lg border border-[var(--line)] bg-[var(--card)] pl-8 pr-3 text-xs text-[var(--ink)] placeholder:text-[var(--mute)] focus:border-[var(--e3)] focus:outline-none"
              />
            </div>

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
              {counts.unassigned > 0 && <option value="unassigned">Unassigned</option>}
            </select>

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

        {/* High-Density Unified List */}
        {filteredItems.length === 0 ? (
          <div className="sd-card px-6 py-14 text-center">
            <p className="text-sm font-semibold text-[var(--ink)]">
              {allItems.length === 0 ? 'Your library is empty' : 'No matching items'}
            </p>
            <p className="mt-1 text-xs text-[var(--mute)]">
              {allItems.length === 0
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
              <button
                type="button"
                onClick={onOpenImport}
                className="sd-btn h-9 px-4 text-xs"
              >
                <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Import Content</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="sd-card overflow-hidden divide-y divide-[var(--line)]">
            {filteredItems.map((item) => {
              const isConfirming = confirmDeleteId === item.id;
              const updatedLabel = formatRelativeDate(item.updatedAtIso);
              return (
                <div
                  key={item.id}
                  className="flex flex-wrap items-center gap-3 px-4 py-3 transition-colors hover:bg-[color-mix(in_srgb,var(--bg)_65%,var(--card))]"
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
                      <div className="truncate text-sm font-semibold text-[var(--ink)]">
                        {item.title}
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-[var(--mute)] tabular-nums">
                        <span>{typeLabel(item.type)}</span>
                        <span aria-hidden="true">·</span>
                        <span>{item.subjectName}</span>
                        {item.folderPath && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span
                              className="truncate"
                              title={item.folderSourceLabel ? `${item.folderSourceLabel}: ${item.folderPath}` : item.folderPath}
                            >
                              {item.folderSourceLabel ? `${item.folderSourceLabel}: ` : ''}
                              {item.folderPath}
                            </span>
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
                                <span className="font-semibold text-[var(--e3)]">
                                  {item.dueCount} due
                                </span>
                              </>
                            )}
                          </>
                        )}
                        {item.type === 'mcq' && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>{item.itemCount} questions</span>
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
            })}
          </div>
        )}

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
