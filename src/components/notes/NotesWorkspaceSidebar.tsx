import { DragEvent, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  FilePlus2,
  FileText,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  MoreHorizontal,
  Pencil,
  Plus,
  Search,
  Star,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { NoteFolder, StudySubject, StudyTopic } from '../../types';
import {
  UNCATEGORIZED_SUBJECT_ID,
  UNCATEGORIZED_SUBJECT_LABEL,
} from '../../domain/resources';
import {
  canMoveFolderInto,
  ExplorerDropPosition,
  getImmediateFolderChildren,
  searchAllNotes,
} from '../../lib/notesExplorer';
import { formatShortcut } from '../../lib/platformShortcuts';
import { MoveTargetItem } from './NotesMoveModal';

interface NotesWorkspaceSidebarProps {
  subjects: StudySubject[];
  folders: NoteFolder[];
  topics: StudyTopic[];
  activeSubject: StudySubject | null;
  activeFolderId: string | null; // null = root folder when activeMode === 'folder'
  activeTopicId: string | null;
  activeMode: 'folder' | 'note';
  expandedFolderIds: Set<string>;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  onSwitchSubject: (subjectId: string) => void;
  onToggleExpandFolder: (folderId: string) => void;
  onOpenFolder: (folderId: string | null) => void;
  onSelectNote: (subjectId: string, topicId: string) => void;
  onCreateNote: (subjectId: string, folderId: string | null) => void;
  onCreateFolder: (subjectId: string, name: string, parentFolderId: string | null) => void;
  onCreateSubject?: (name: string) => void;
  onRenameFolder: (folderId: string, nextName: string) => void;
  onRenameNote: (topicId: string, nextName: string) => void;
  onToggleFavourite: (topicId: string) => void;
  onMoveFolderDrop: (
    folderId: string,
    targetParentId: string | null,
    targetSubjectId: string,
    position: ExplorerDropPosition,
    siblingFolderId?: string | null
  ) => void;
  onMoveNoteDrop: (
    noteId: string,
    targetFolderId: string | null,
    targetSubjectId: string,
    position: ExplorerDropPosition,
    siblingNoteId?: string | null
  ) => void;
  onRequestMove: (item: MoveTargetItem) => void;
  onDeleteFolder: (folderId: string) => void;
  onDeleteNote: (topicId: string) => void;
  onOpenImport: (targetFolderId: string | null) => void;
  onOpenCommandPalette: () => void;
  onCloseMobile?: () => void;
}

interface DragPayload {
  kind: 'folder' | 'note';
  id: string;
}

function parseDragPayload(e: DragEvent<HTMLElement>): DragPayload | null {
  try {
    const raw = e.dataTransfer.getData('application/studyweb-item');
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<DragPayload>;
    if ((parsed.kind === 'folder' || parsed.kind === 'note') && typeof parsed.id === 'string' && parsed.id) {
      return { kind: parsed.kind, id: parsed.id };
    }
    return null;
  } catch {
    return null;
  }
}

function HighlightQuery({ text, query }: { text: string; query: string }) {
  const q = query.trim();
  if (!q) return <>{text}</>;
  const idx = text.toLowerCase().indexOf(q.toLowerCase());
  if (idx < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, idx)}
      <mark className="rounded bg-[color-mix(in_srgb,var(--e3)_20%,transparent)] px-0.5 text-inherit">
        {text.slice(idx, idx + q.length)}
      </mark>
      {text.slice(idx + q.length)}
    </>
  );
}

export function NotesWorkspaceSidebar({
  subjects,
  folders,
  topics,
  activeSubject,
  activeFolderId,
  activeTopicId,
  activeMode,
  expandedFolderIds,
  searchQuery,
  onSearchChange,
  onSwitchSubject,
  onToggleExpandFolder,
  onOpenFolder,
  onSelectNote,
  onCreateNote,
  onCreateFolder,
  onCreateSubject,
  onRenameFolder,
  onRenameNote,
  onToggleFavourite,
  onMoveFolderDrop,
  onMoveNoteDrop,
  onRequestMove,
  onDeleteFolder,
  onDeleteNote,
  onOpenImport,
  onOpenCommandPalette,
  onCloseMobile,
}: NotesWorkspaceSidebarProps) {
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [creatingSubject, setCreatingSubject] = useState(false);
  const [subjectDraft, setSubjectDraft] = useState('');
  const [creatingFolderParentId, setCreatingFolderParentId] = useState<string | null | undefined>(undefined);
  const [folderDraft, setFolderDraft] = useState('');
  const [menuKey, setMenuKey] = useState<string | null>(null);
  const [renamingKey, setRenamingKey] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null);
  const [dragItem, setDragItem] = useState<DragPayload | null>(null);
  const [dropIndicator, setDropIndicator] = useState<{
    key: string;
    position: ExplorerDropPosition;
  } | null>(null);

  const switcherRef = useRef<HTMLDivElement | null>(null);
  const treeScrollRef = useRef<HTMLDivElement | null>(null);
  const cmdKLabel = useMemo(() => formatShortcut('K'), []);

  useEffect(() => {
    if (!switcherOpen) return;
    const onDown = (e: MouseEvent) => {
      if (switcherRef.current && !switcherRef.current.contains(e.target as Node)) {
        setSwitcherOpen(false);
        setCreatingSubject(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSwitcherOpen(false);
        setCreatingSubject(false);
      }
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [switcherOpen]);

  useEffect(() => {
    if (!menuKey) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && target.closest('[data-explorer-menu]')) return;
      setMenuKey(null);
      setConfirmDeleteKey(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMenuKey(null);
        setConfirmDeleteKey(null);
      }
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [menuKey]);

  const searchResults = useMemo(() => {
    if (!searchQuery.trim()) return null;
    return searchAllNotes(searchQuery, subjects, folders, topics, 30);
  }, [searchQuery, subjects, folders, topics]);

  const currentFolderIdForCreate =
    activeMode === 'folder'
      ? activeFolderId
      : activeTopicId
        ? topics.find((t) => t.id === activeTopicId)?.noteFolderId || null
        : null;

  const submitNewSubject = () => {
    const clean = subjectDraft.trim();
    if (clean && onCreateSubject) {
      onCreateSubject(clean);
    }
    setSubjectDraft('');
    setCreatingSubject(false);
    setSwitcherOpen(false);
  };

  const submitNewFolder = () => {
    const clean = folderDraft.trim();
    if (clean && activeSubject) {
      onCreateFolder(activeSubject.id, clean, creatingFolderParentId || null);
    }
    setFolderDraft('');
    setCreatingFolderParentId(undefined);
  };

  const computeDropPos = (
    e: DragEvent<HTMLDivElement>,
    allowInside: boolean
  ): ExplorerDropPosition => {
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = (e.clientY - rect.top) / Math.max(1, rect.height);
    if (allowInside) {
      if (ratio < 0.25) return 'before';
      if (ratio > 0.75) return 'after';
      return 'inside';
    }
    return ratio < 0.5 ? 'before' : 'after';
  };

  const renderTree = (parentId: string | null, depth: number) => {
    if (!activeSubject) return null;
    const { folders: childFolders, notes: childNotes } = getImmediateFolderChildren(
      activeSubject.id,
      parentId,
      folders,
      topics
    );

    if (parentId === null && childFolders.length === 0 && childNotes.length === 0 && creatingFolderParentId === undefined) {
      return (
        <div className="px-3 py-6 text-center text-xs text-[var(--mute)]">
          <p>No folders or notes yet.</p>
          <button
            type="button"
            onClick={() => onCreateNote(activeSubject.id, null)}
            className="mt-2 cursor-pointer font-medium text-[var(--e3)] hover:underline"
          >
            Create your first note
          </button>
        </div>
      );
    }

    return (
      <div className="space-y-0.5">
        {creatingFolderParentId === parentId && (
          <div
            className="flex items-center gap-1.5 rounded-md bg-[var(--card)] py-1 pr-1.5 ring-1 ring-[var(--e3)]/50"
            style={{ paddingLeft: `${8 + depth * 14}px` }}
          >
            <Folder className="h-3.5 w-3.5 shrink-0 text-[var(--e3)]" />
            <input
              type="text"
              autoFocus
              value={folderDraft}
              onChange={(e) => setFolderDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  submitNewFolder();
                } else if (e.key === 'Escape') {
                  setFolderDraft('');
                  setCreatingFolderParentId(undefined);
                }
              }}
              onBlur={() => {
                if (!folderDraft.trim()) setCreatingFolderParentId(undefined);
                else submitNewFolder();
              }}
              placeholder="Folder name…"
              className="min-w-0 flex-1 bg-transparent text-[13px] text-[var(--ink)] outline-none placeholder:text-[var(--mute)]"
            />
          </div>
        )}

        {/* Folders */}
        {childFolders.map((folder) => {
          const rowKey = `folder:${folder.id}`;
          const isExpanded = expandedFolderIds.has(folder.id);
          const isSelected = activeMode === 'folder' && activeFolderId === folder.id;
          const isRenaming = renamingKey === rowKey;
          const isMenuOpen = menuKey === rowKey;
          const isConfirmDel = confirmDeleteKey === rowKey;
          const drop = dropIndicator?.key === rowKey ? dropIndicator.position : null;

          return (
            <div key={folder.id}>
              <div
                draggable={!isRenaming}
                onDragStart={(e) => {
                  const payload: DragPayload = { kind: 'folder', id: folder.id };
                  setDragItem(payload);
                  e.dataTransfer.effectAllowed = 'move';
                  e.dataTransfer.setData('application/studyweb-item', JSON.stringify(payload));
                }}
                onDragEnd={() => {
                  setDragItem(null);
                  setDropIndicator(null);
                }}
                onDragOver={(e) => {
                  if (!dragItem) return;
                  if (dragItem.kind === 'folder' && !canMoveFolderInto(folders, dragItem.id, folder.id)) {
                    return;
                  }
                  e.preventDefault();
                  const pos = computeDropPos(e, true);
                  if (dropIndicator?.key !== rowKey || dropIndicator?.position !== pos) {
                    setDropIndicator({ key: rowKey, position: pos });
                  }
                }}
                onDragLeave={() => {
                  if (dropIndicator?.key === rowKey) setDropIndicator(null);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  const payload = dragItem || parseDragPayload(e);
                  const pos = computeDropPos(e, true);
                  setDragItem(null);
                  setDropIndicator(null);
                  if (!payload || !activeSubject) return;
                  if (payload.kind === 'folder') {
                    if (payload.id === folder.id) return;
                    onMoveFolderDrop(
                      payload.id,
                      pos === 'inside' ? folder.id : folder.parentFolderId || null,
                      activeSubject.id,
                      pos,
                      pos === 'inside' ? null : folder.id
                    );
                  } else {
                    onMoveNoteDrop(
                      payload.id,
                      pos === 'inside' ? folder.id : folder.parentFolderId || null,
                      activeSubject.id,
                      'inside'
                    );
                  }
                }}
                className={`group relative flex items-center gap-1 rounded-md py-1.5 pr-1 text-[13px] transition-colors ${
                  isSelected
                    ? 'bg-[color-mix(in_srgb,var(--e3)_11%,var(--card))] font-semibold text-[var(--ink)]'
                    : 'text-[var(--ink)]/90 hover:bg-[color-mix(in_srgb,var(--ink)_4.5%,transparent)]'
                } ${
                  drop === 'inside'
                    ? 'bg-[color-mix(in_srgb,var(--e3)_12%,var(--card))] ring-1 ring-[var(--e3)]'
                    : ''
                }`}
                style={{ paddingLeft: `${6 + depth * 14}px` }}
              >
                {drop === 'before' && (
                  <span className="pointer-events-none absolute left-2 right-1 top-0 h-[2px] rounded-full bg-[var(--e3)]" />
                )}
                {drop === 'after' && (
                  <span className="pointer-events-none absolute bottom-0 left-2 right-1 h-[2px] rounded-full bg-[var(--e3)]" />
                )}
                {isSelected && (
                  <span className="absolute bottom-1.5 left-0 top-1.5 w-[2px] rounded-full bg-[var(--e3)]" aria-hidden="true" />
                )}

                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleExpandFolder(folder.id);
                  }}
                  aria-label={isExpanded ? 'Collapse folder' : 'Expand folder'}
                  className="flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded text-[var(--mute)] transition-colors hover:bg-[var(--line)]/60 hover:text-[var(--ink)]"
                >
                  {isExpanded ? (
                    <ChevronDown className="h-3.5 w-3.5" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5" />
                  )}
                </button>

                {isExpanded ? (
                  <FolderOpen
                    className={`h-3.5 w-3.5 shrink-0 ${isSelected ? 'text-[var(--e3)]' : 'text-[var(--e3)]/85'}`}
                    aria-hidden="true"
                  />
                ) : (
                  <Folder
                    className={`h-3.5 w-3.5 shrink-0 ${isSelected ? 'text-[var(--e3)]' : 'text-[var(--e3)]/85'}`}
                    aria-hidden="true"
                  />
                )}

                {isRenaming ? (
                  <input
                    type="text"
                    autoFocus
                    value={renameDraft}
                    onChange={(e) => setRenameDraft(e.target.value)}
                    onBlur={() => {
                      if (renameDraft.trim()) onRenameFolder(folder.id, renameDraft.trim());
                      setRenamingKey(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        if (renameDraft.trim()) onRenameFolder(folder.id, renameDraft.trim());
                        setRenamingKey(null);
                      } else if (e.key === 'Escape') {
                        setRenamingKey(null);
                      }
                    }}
                    className="sd-input min-w-0 flex-1 py-0.5 text-xs"
                  />
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      onOpenFolder(folder.id);
                      onCloseMobile?.();
                    }}
                    className="min-w-0 flex-1 cursor-pointer truncate text-left"
                    title={folder.name}
                  >
                    {folder.name}
                  </button>
                )}

                {drop === 'inside' && (
                  <span className="pointer-events-none shrink-0 rounded bg-[var(--e3)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--pri-ink)]">
                    Inside
                  </span>
                )}

                <button
                  type="button"
                  data-explorer-menu
                  onClick={(e) => {
                    e.stopPropagation();
                    setConfirmDeleteKey(null);
                    setMenuKey(isMenuOpen ? null : rowKey);
                  }}
                  aria-label="Folder options"
                  className={`flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded text-[var(--mute)] transition-opacity hover:bg-[var(--line)]/60 hover:text-[var(--ink)] ${
                    isMenuOpen || isSelected
                      ? 'opacity-100'
                      : 'opacity-70 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-visible:opacity-100'
                  }`}
                >
                  <MoreHorizontal className="h-3.5 w-3.5" />
                </button>

                {isMenuOpen && (
                  <div
                    data-explorer-menu
                    className="absolute right-1 top-full z-40 mt-1 w-44 rounded-lg border border-[var(--line)] bg-[var(--card)] p-1 text-xs shadow-lg"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setMenuKey(null);
                        if (activeSubject) onCreateNote(activeSubject.id, folder.id);
                      }}
                      className="flex w-full cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-left text-[var(--ink)] hover:bg-[var(--bg)]"
                    >
                      <FilePlus2 className="h-3.5 w-3.5 text-[var(--mute)]" />
                      <span>New note inside</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMenuKey(null);
                        if (!expandedFolderIds.has(folder.id)) onToggleExpandFolder(folder.id);
                        setFolderDraft('');
                        setCreatingFolderParentId(folder.id);
                      }}
                      className="flex w-full cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-left text-[var(--ink)] hover:bg-[var(--bg)]"
                    >
                      <FolderPlus className="h-3.5 w-3.5 text-[var(--mute)]" />
                      <span>New subfolder</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMenuKey(null);
                        setRenameDraft(folder.name);
                        setRenamingKey(rowKey);
                      }}
                      className="flex w-full cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-left text-[var(--ink)] hover:bg-[var(--bg)]"
                    >
                      <Pencil className="h-3.5 w-3.5 text-[var(--mute)]" />
                      <span>Rename</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMenuKey(null);
                        onRequestMove({
                          kind: 'folder',
                          id: folder.id,
                          name: folder.name,
                          currentSubjectId: folder.subjectId,
                          currentFolderId: folder.parentFolderId || null,
                        });
                      }}
                      className="flex w-full cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-left text-[var(--ink)] hover:bg-[var(--bg)]"
                    >
                      <FolderInput className="h-3.5 w-3.5 text-[var(--mute)]" />
                      <span>Move…</span>
                    </button>
                    <div className="my-1 border-t border-[var(--line)]" />
                    {isConfirmDel ? (
                      <button
                        type="button"
                        onClick={() => {
                          setMenuKey(null);
                          setConfirmDeleteKey(null);
                          onDeleteFolder(folder.id);
                        }}
                        className="flex w-full cursor-pointer items-center gap-2 rounded bg-[color-mix(in_srgb,var(--bad)_12%,transparent)] px-2 py-1.5 text-left font-semibold text-[var(--bad)]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        <span>Delete folder</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteKey(rowKey)}
                        className="flex w-full cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-left text-[var(--bad)] hover:bg-[color-mix(in_srgb,var(--bad)_8%,transparent)]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        <span>Delete</span>
                      </button>
                    )}
                  </div>
                )}
              </div>

              {isExpanded && (
                <div
                  className="border-l border-[color-mix(in_srgb,var(--line)_85%,transparent)]"
                  style={{ marginLeft: `${13 + depth * 14}px` }}
                >
                  {renderTree(folder.id, 0.5)}
                </div>
              )}
            </div>
          );
        })}

        {/* Notes (documents only — cannot contain other notes or folders!) */}
        {childNotes.map((note) => {
          const rowKey = `note:${note.id}`;
          const isSelected = activeMode === 'note' && activeTopicId === note.id;
          const isRenaming = renamingKey === rowKey;
          const isMenuOpen = menuKey === rowKey;
          const isConfirmDel = confirmDeleteKey === rowKey;
          const drop = dropIndicator?.key === rowKey ? dropIndicator.position : null;

          return (
            <div
              key={note.id}
              draggable={!isRenaming}
              onDragStart={(e) => {
                const payload: DragPayload = { kind: 'note', id: note.id };
                setDragItem(payload);
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('application/studyweb-item', JSON.stringify(payload));
              }}
              onDragEnd={() => {
                setDragItem(null);
                setDropIndicator(null);
              }}
              onDragOver={(e) => {
                if (!dragItem || dragItem.kind !== 'note' || dragItem.id === note.id) return;
                e.preventDefault();
                const pos = computeDropPos(e, false);
                if (dropIndicator?.key !== rowKey || dropIndicator?.position !== pos) {
                  setDropIndicator({ key: rowKey, position: pos });
                }
              }}
              onDragLeave={() => {
                if (dropIndicator?.key === rowKey) setDropIndicator(null);
              }}
              onDrop={(e) => {
                e.preventDefault();
                e.stopPropagation();
                const payload = dragItem || parseDragPayload(e);
                const pos = computeDropPos(e, false);
                setDragItem(null);
                setDropIndicator(null);
                if (!payload || !activeSubject || payload.kind !== 'note' || payload.id === note.id) {
                  return;
                }
                onMoveNoteDrop(
                  payload.id,
                  note.noteFolderId || null,
                  activeSubject.id,
                  pos,
                  note.id
                );
              }}
              className={`group relative flex items-center gap-1.5 rounded-md py-1.5 pr-1 text-[13px] transition-colors ${
                isSelected
                  ? 'bg-[color-mix(in_srgb,var(--e3)_11%,var(--card))] font-semibold text-[var(--ink)]'
                  : 'text-[var(--ink)]/82 hover:bg-[color-mix(in_srgb,var(--ink)_4.5%,transparent)] hover:text-[var(--ink)]'
              }`}
              style={{ paddingLeft: `${12 + depth * 14}px` }}
            >
              {drop === 'before' && (
                <span className="pointer-events-none absolute left-2 right-1 top-0 h-[2px] rounded-full bg-[var(--e3)]" />
              )}
              {drop === 'after' && (
                <span className="pointer-events-none absolute bottom-0 left-2 right-1 h-[2px] rounded-full bg-[var(--e3)]" />
              )}
              {isSelected && (
                <span className="absolute bottom-1.5 left-0 top-1.5 w-[2px] rounded-full bg-[var(--e3)]" aria-hidden="true" />
              )}

              <FileText
                className={`h-3.5 w-3.5 shrink-0 ${isSelected ? 'text-[var(--e3)]' : 'text-[var(--mute)]'}`}
                aria-hidden="true"
              />

              {isRenaming ? (
                <input
                  type="text"
                  autoFocus
                  value={renameDraft}
                  onChange={(e) => setRenameDraft(e.target.value)}
                  onBlur={() => {
                    if (renameDraft.trim()) onRenameNote(note.id, renameDraft.trim());
                    setRenamingKey(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      if (renameDraft.trim()) onRenameNote(note.id, renameDraft.trim());
                      setRenamingKey(null);
                    } else if (e.key === 'Escape') {
                      setRenamingKey(null);
                    }
                  }}
                  className="sd-input min-w-0 flex-1 py-0.5 text-xs"
                />
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    onSelectNote(note.subjectId, note.id);
                    onCloseMobile?.();
                  }}
                  className="min-w-0 flex-1 cursor-pointer truncate text-left"
                  title={note.name}
                >
                  {note.name || 'Untitled note'}
                </button>
              )}

              {note.favourite && !isMenuOpen && (
                <Star className="h-3 w-3 shrink-0 fill-amber-400 text-amber-500 group-hover:hidden" aria-label="Favourite" />
              )}

              <button
                type="button"
                data-explorer-menu
                onClick={(e) => {
                  e.stopPropagation();
                  setConfirmDeleteKey(null);
                  setMenuKey(isMenuOpen ? null : rowKey);
                }}
                aria-label="Note options"
                className={`flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded text-[var(--mute)] transition-opacity hover:bg-[var(--line)]/60 hover:text-[var(--ink)] ${
                  isMenuOpen || isSelected
                    ? 'opacity-100'
                    : 'opacity-70 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-visible:opacity-100'
                }`}
              >
                <MoreHorizontal className="h-3.5 w-3.5" />
              </button>

              {isMenuOpen && (
                <div
                  data-explorer-menu
                  className="absolute right-1 top-full z-40 mt-1 w-44 rounded-lg border border-[var(--line)] bg-[var(--card)] p-1 text-xs shadow-lg"
                >
                  <button
                    type="button"
                    onClick={() => {
                      setMenuKey(null);
                      onToggleFavourite(note.id);
                    }}
                    className="flex w-full cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-left text-[var(--ink)] hover:bg-[var(--bg)]"
                  >
                    <Star
                      className={`h-3.5 w-3.5 ${
                        note.favourite ? 'fill-amber-400 text-amber-500' : 'text-[var(--mute)]'
                      }`}
                    />
                    <span>{note.favourite ? 'Unfavourite' : 'Favourite'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMenuKey(null);
                      setRenameDraft(note.name);
                      setRenamingKey(rowKey);
                    }}
                    className="flex w-full cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-left text-[var(--ink)] hover:bg-[var(--bg)]"
                  >
                    <Pencil className="h-3.5 w-3.5 text-[var(--mute)]" />
                    <span>Rename</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMenuKey(null);
                      onRequestMove({
                        kind: 'note',
                        id: note.id,
                        name: note.name,
                        currentSubjectId: note.subjectId,
                        currentFolderId: note.noteFolderId || null,
                      });
                    }}
                    className="flex w-full cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-left text-[var(--ink)] hover:bg-[var(--bg)]"
                  >
                    <FolderInput className="h-3.5 w-3.5 text-[var(--mute)]" />
                    <span>Move…</span>
                  </button>
                  <div className="my-1 border-t border-[var(--line)]" />
                  {isConfirmDel ? (
                    <button
                      type="button"
                      onClick={() => {
                        setMenuKey(null);
                        setConfirmDeleteKey(null);
                        onDeleteNote(note.id);
                      }}
                      className="flex w-full cursor-pointer items-center gap-2 rounded bg-[color-mix(in_srgb,var(--bad)_12%,transparent)] px-2 py-1.5 text-left font-semibold text-[var(--bad)]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>Confirm delete</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteKey(rowKey)}
                      className="flex w-full cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-left text-[var(--bad)] hover:bg-[color-mix(in_srgb,var(--bad)_8%,transparent)]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>Delete</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    );
  };

  return (
    <nav
      aria-label="Notes explorer"
      className="flex h-full w-full flex-col bg-[color-mix(in_srgb,var(--ink)_1.8%,var(--bg))] text-[var(--ink)]"
    >
      {/* Top: Compact Subject Switcher */}
      <div className="space-y-2.5 border-b border-[var(--line)] px-3 py-2.5">
        <div className="relative" ref={switcherRef}>
          <button
            type="button"
            onClick={() => setSwitcherOpen((v) => !v)}
            aria-expanded={switcherOpen}
            aria-haspopup="listbox"
            className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border border-[var(--line)] bg-[var(--card)] px-2.5 py-2 text-left text-sm font-semibold text-[var(--ink)] transition-colors hover:border-[var(--e3)]/50"
          >
            <span className="flex min-w-0 items-center gap-2">
              <span
                className="h-2.5 w-2.5 shrink-0 rounded-full"
                style={{ backgroundColor: activeSubject?.color || 'var(--e3)' }}
                aria-hidden="true"
              />
              <span className="truncate">{activeSubject?.name || 'Choose subject'}</span>
            </span>
            <ChevronDown className="h-4 w-4 shrink-0 text-[var(--mute)]" aria-hidden="true" />
          </button>

          {switcherOpen && (
            <div
              role="listbox"
              aria-label="Switch subject"
              className="absolute left-0 right-0 top-full z-50 mt-1.5 overflow-hidden rounded-xl border border-[var(--line)] bg-[var(--card)] p-1 shadow-xl"
            >
              <div className="max-h-60 overflow-y-auto space-y-0.5">
                {subjects.map((s) => {
                  const selected = s.id === activeSubject?.id;
                  return (
                    <button
                      key={s.id}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      onClick={() => {
                        onSwitchSubject(s.id);
                        setSwitcherOpen(false);
                      }}
                      className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors ${
                        selected
                          ? 'bg-[color-mix(in_srgb,var(--e3)_10%,var(--bg))] font-semibold text-[var(--ink)]'
                          : 'text-[var(--ink)]/85 hover:bg-[var(--bg)]'
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <span
                          className="h-2 w-2 shrink-0 rounded-full"
                          style={{ backgroundColor: s.color || 'var(--e3)' }}
                          aria-hidden="true"
                        />
                        <span className="truncate">{s.name}</span>
                      </span>
                      {selected && <Check className="h-3.5 w-3.5 shrink-0 text-[var(--e3)]" />}
                    </button>
                  );
                })}
                {(subjects.length === 0 ||
                  activeSubject?.id === '' ||
                  topics.some((t) => !t.taskOnly && !(t.subjectId || '').trim()) ||
                  folders.some((f) => !(f.subjectId || '').trim())) && (
                  <button
                    type="button"
                    role="option"
                    aria-selected={activeSubject?.id === ''}
                    onClick={() => {
                      onSwitchSubject(UNCATEGORIZED_SUBJECT_ID);
                      setSwitcherOpen(false);
                    }}
                    className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors ${
                      activeSubject?.id === ''
                        ? 'bg-[color-mix(in_srgb,var(--e3)_10%,var(--bg))] font-semibold text-[var(--ink)]'
                        : 'text-[var(--ink)]/85 hover:bg-[var(--bg)]'
                    }`}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: '#64748B' }}
                        aria-hidden="true"
                      />
                      <span className="truncate">{UNCATEGORIZED_SUBJECT_LABEL}</span>
                    </span>
                    {activeSubject?.id === '' && (
                      <Check className="h-3.5 w-3.5 shrink-0 text-[var(--e3)]" />
                    )}
                  </button>
                )}
              </div>

              {onCreateSubject && (
                <div className="mt-1 border-t border-[var(--line)] pt-1">
                  {creatingSubject ? (
                    <div className="flex items-center gap-1 p-1">
                      <input
                        type="text"
                        autoFocus
                        value={subjectDraft}
                        onChange={(e) => setSubjectDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            submitNewSubject();
                          } else if (e.key === 'Escape') {
                            setCreatingSubject(false);
                            setSubjectDraft('');
                          }
                        }}
                        placeholder="Subject name…"
                        className="sd-input min-w-0 flex-1 py-1 text-xs"
                      />
                      <button
                        type="button"
                        disabled={!subjectDraft.trim()}
                        onClick={submitNewSubject}
                        className="sd-btn-pri shrink-0 px-2 py-1 text-[11px] font-semibold disabled:opacity-45"
                      >
                        Add
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setCreatingSubject(true)}
                      className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-[var(--e3)] hover:bg-[var(--bg)]"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>New subject</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Compact primary actions */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={!activeSubject}
            onClick={() => activeSubject && onCreateNote(activeSubject.id, currentFolderIdForCreate)}
            className="sd-btn-pri flex-1 justify-center px-2 py-1.5 text-xs font-semibold disabled:opacity-45"
          >
            <FilePlus2 className="h-3.5 w-3.5" />
            <span>Note</span>
          </button>
          <button
            type="button"
            disabled={!activeSubject}
            onClick={() => {
              if (!activeSubject) return;
              if (currentFolderIdForCreate && !expandedFolderIds.has(currentFolderIdForCreate)) {
                onToggleExpandFolder(currentFolderIdForCreate);
              }
              setFolderDraft('');
              setCreatingFolderParentId(currentFolderIdForCreate);
            }}
            className="sd-btn flex-1 justify-center px-2 py-1.5 text-xs font-medium disabled:opacity-45"
            title="New folder"
          >
            <FolderPlus className="h-3.5 w-3.5" />
            <span>Folder</span>
          </button>
          <button
            type="button"
            onClick={() => onOpenImport(currentFolderIdForCreate)}
            title="Import PDF, DOCX, paste, or URL"
            aria-label="Import material"
            className="sd-btn h-[30px] w-[30px] shrink-0 justify-center p-0"
          >
            <Upload className="h-3.5 w-3.5 text-[var(--mute)]" />
          </button>
        </div>

        {/* Global Search across ALL subjects */}
        <div className="relative">
          <Search
            className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--mute)]"
            aria-hidden="true"
          />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Search all notes…"
            aria-label="Search all notes"
            className="w-full rounded-md border border-[var(--line)] bg-[var(--card)] py-1.5 pl-8 pr-11 text-xs text-[var(--ink)] outline-none transition-colors placeholder:text-[var(--mute)] focus:border-[var(--e3)]"
          />
          {searchQuery ? (
            <button
              type="button"
              onClick={() => onSearchChange('')}
              aria-label="Clear search"
              className="absolute right-2 top-1/2 -translate-y-1/2 cursor-pointer text-[var(--mute)] hover:text-[var(--ink)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          ) : (
            <button
              type="button"
              onClick={onOpenCommandPalette}
              title={`Search & commands (${cmdKLabel})`}
              className="absolute right-2 top-1/2 -translate-y-1/2 cursor-pointer rounded px-1 py-0.5 font-mono text-[10px] text-[var(--mute)] transition-colors hover:bg-[var(--bg)] hover:text-[var(--ink)]"
            >
              {cmdKLabel}
            </button>
          )}
        </div>
      </div>

      {/* Scrollable body: EITHER global search results OR active subject's explorer tree */}
      <div
        ref={treeScrollRef}
        onDragOver={(e) => {
          if (!dragItem || searchResults || !activeSubject) return;
          if (e.target === e.currentTarget) {
            e.preventDefault();
            setDropIndicator({ key: 'root', position: 'inside' });
          }
        }}
        onDrop={(e) => {
          if (searchResults || !activeSubject || e.target !== e.currentTarget) return;
          e.preventDefault();
          const payload = dragItem || parseDragPayload(e);
          setDragItem(null);
          setDropIndicator(null);
          if (!payload) return;
          if (payload.kind === 'folder') {
            onMoveFolderDrop(payload.id, null, activeSubject.id, 'inside', null);
          } else {
            onMoveNoteDrop(payload.id, null, activeSubject.id, 'inside', null);
          }
        }}
        className="flex-1 overflow-y-auto px-2 py-2"
      >
        {searchResults ? (
          <div className="space-y-0.5">
            <div className="px-2 pb-1 text-[11px] font-semibold tracking-wide text-[var(--mute)]">
              All subjects ({searchResults.length})
            </div>
            {searchResults.length === 0 ? (
              <p className="px-2 py-4 text-xs text-[var(--mute)]">No notes match your search.</p>
            ) : (
              searchResults.map(({ topic, subject, folderPathLabel, snippet }) => {
                const loc = [subject?.name || UNCATEGORIZED_SUBJECT_LABEL, folderPathLabel]
                  .filter(Boolean)
                  .join(' / ');
                return (
                  <button
                    key={topic.id}
                    type="button"
                    onClick={() => {
                      onSelectNote(topic.subjectId || UNCATEGORIZED_SUBJECT_ID, topic.id);
                      onCloseMobile?.();
                    }}
                    className="flex w-full cursor-pointer items-start gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-[color-mix(in_srgb,var(--ink)_4.5%,transparent)]"
                  >
                    <FileText className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--mute)]" />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[13px] font-medium text-[var(--ink)]">
                        <HighlightQuery text={topic.name || 'Untitled note'} query={searchQuery} />
                      </div>
                      {loc && (
                        <div className="truncate text-[11px] text-[var(--mute)]">
                          <HighlightQuery text={loc} query={searchQuery} />
                        </div>
                      )}
                      {snippet && (
                        <div className="mt-0.5 line-clamp-1 text-[11px] text-[var(--mute)]/80">
                          <HighlightQuery text={snippet} query={searchQuery} />
                        </div>
                      )}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        ) : activeSubject ? (
          <div className="space-y-1">
            {/* Clickable Subject Root Row (accepts drops to root level!) */}
            <div
              onDragOver={(e) => {
                if (!dragItem) return;
                e.preventDefault();
                setDropIndicator({ key: 'root', position: 'inside' });
              }}
              onDragLeave={() => {
                if (dropIndicator?.key === 'root') setDropIndicator(null);
              }}
              onDrop={(e) => {
                e.preventDefault();
                e.stopPropagation();
                const payload = dragItem || parseDragPayload(e);
                setDragItem(null);
                setDropIndicator(null);
                if (!payload || !activeSubject) return;
                if (payload.kind === 'folder') {
                  onMoveFolderDrop(payload.id, null, activeSubject.id, 'inside', null);
                } else {
                  onMoveNoteDrop(payload.id, null, activeSubject.id, 'inside', null);
                }
              }}
              className={`flex items-center justify-between rounded-md px-2 py-1 text-[11px] font-semibold tracking-wide transition-colors ${
                activeMode === 'folder' && activeFolderId === null
                  ? 'bg-[color-mix(in_srgb,var(--e3)_9%,var(--card))] text-[var(--e3)]'
                  : 'text-[var(--mute)] hover:bg-[color-mix(in_srgb,var(--ink)_4%,transparent)] hover:text-[var(--ink)]'
              } ${
                dropIndicator?.key === 'root' ? 'ring-1 ring-[var(--e3)]' : ''
              }`}
            >
              <button
                type="button"
                onClick={() => {
                  onOpenFolder(null);
                  onCloseMobile?.();
                }}
                className="min-w-0 flex-1 cursor-pointer truncate text-left"
              >
                Files
              </button>
            </div>

            {renderTree(null, 0)}
          </div>
        ) : (
          <p className="px-3 py-6 text-center text-xs text-[var(--mute)]">
            Create a subject to start organising notes.
          </p>
        )}
      </div>
    </nav>
  );
}
