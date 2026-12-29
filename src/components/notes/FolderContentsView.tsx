import { useEffect, useMemo, useState } from 'react';
import {
  ChevronRight,
  FilePlus2,
  FileText,
  Folder,
  FolderInput,
  FolderPlus,
  MoreHorizontal,
  Pencil,
  Star,
  Trash2,
  Upload,
} from 'lucide-react';
import { NoteFolder, StudySubject, StudyTopic } from '../../types';
import {
  getFolderPath,
  getImmediateFolderChildren,
} from '../../lib/notesExplorer';
import { extractPlainTextFromNote } from '../../lib/noteSchema';
import { MoveTargetItem } from './NotesMoveModal';

interface FolderContentsViewProps {
  subject: StudySubject;
  folder: NoteFolder | null; // null = subject root
  folders: NoteFolder[];
  topics: StudyTopic[];
  onOpenFolder: (folderId: string | null) => void;
  onOpenNote: (topicId: string) => void;
  onCreateNote: (parentFolderId: string | null) => void;
  onCreateFolder: (name: string, parentFolderId: string | null) => void;
  onRenameFolder: (folderId: string, nextName: string) => void;
  onRenameNote: (topicId: string, nextName: string) => void;
  onRequestMove: (item: MoveTargetItem) => void;
  onDeleteFolder: (folderId: string) => void;
  onDeleteNote: (topicId: string) => void;
  onToggleFavourite: (topicId: string) => void;
  onOpenImport: (targetFolderId: string | null) => void;
}

function formatShortDate(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

function noteWordCount(topic: StudyTopic): number {
  const txt = extractPlainTextFromNote(topic.notes);
  return txt ? txt.split(/\s+/).filter(Boolean).length : 0;
}

export function FolderContentsView({
  subject,
  folder,
  folders,
  topics,
  onOpenFolder,
  onOpenNote,
  onCreateNote,
  onCreateFolder,
  onRenameFolder,
  onRenameNote,
  onRequestMove,
  onDeleteFolder,
  onDeleteNote,
  onToggleFavourite,
  onOpenImport,
}: FolderContentsViewProps) {
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [folderDraft, setFolderDraft] = useState('');
  const [renamingKey, setRenamingKey] = useState<string | null>(null); // 'folder:<id>' | 'note:<id>' | 'heading'
  const [renameDraft, setRenameDraft] = useState('');
  const [menuKey, setMenuKey] = useState<string | null>(null);
  const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null);

  useEffect(() => {
    if (!menuKey) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && target.closest('[data-folder-menu]')) return;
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

  const path = useMemo(
    () => (folder ? getFolderPath(folder.id, folders) : []),
    [folder, folders]
  );

  const { folders: childFolders, notes: childNotes } = useMemo(
    () => getImmediateFolderChildren(subject.id, folder?.id || null, folders, topics),
    [subject.id, folder?.id, folders, topics]
  );

  const submitNewFolder = () => {
    const clean = folderDraft.trim();
    if (clean) {
      onCreateFolder(clean, folder?.id || null);
    }
    setFolderDraft('');
    setCreatingFolder(false);
  };

  const countLabel = [
    childFolders.length > 0
      ? `${childFolders.length} ${childFolders.length === 1 ? 'folder' : 'folders'}`
      : null,
    childNotes.length > 0
      ? `${childNotes.length} ${childNotes.length === 1 ? 'note' : 'notes'}`
      : null,
  ]
    .filter(Boolean)
    .join(' · ') || 'Empty';

  const isEmpty = childFolders.length === 0 && childNotes.length === 0;

  return (
    <div className="flex-1 overflow-y-auto bg-[var(--bg)]">
      <div className="mx-auto w-full max-w-[880px] px-5 pb-24 pt-8 sm:px-10">
        {/* Full path breadcrumb */}
        <nav
          aria-label="Folder path"
          className="mb-4 flex flex-wrap items-center gap-1 text-xs text-[var(--mute)]"
        >
          <button
            type="button"
            onClick={() => onOpenFolder(null)}
            className={`inline-flex cursor-pointer items-center gap-1.5 rounded px-1 py-0.5 transition-colors hover:text-[var(--ink)] ${
              !folder ? 'font-semibold text-[var(--ink)]' : ''
            }`}
          >
            <span
              className="h-2 w-2 shrink-0 rounded-full"
              style={{ backgroundColor: subject.color || 'var(--e3)' }}
              aria-hidden="true"
            />
            <span>{subject.name}</span>
          </button>
          {path.map((seg, idx) => {
            const isLast = idx === path.length - 1;
            return (
              <span key={seg.id} className="inline-flex items-center gap-1">
                <ChevronRight className="h-3.5 w-3.5 text-[var(--line)]" aria-hidden="true" />
                <button
                  type="button"
                  onClick={() => onOpenFolder(seg.id)}
                  className={`cursor-pointer rounded px-1 py-0.5 transition-colors hover:text-[var(--ink)] ${
                    isLast ? 'font-semibold text-[var(--ink)]' : ''
                  }`}
                >
                  {seg.name}
                </button>
              </span>
            );
          })}
        </nav>

        {/* Header: Title + immediate child count + crisp actions */}
        <header className="mb-6 flex flex-wrap items-end justify-between gap-4 border-b border-[var(--line)] pb-5">
          <div className="min-w-0 flex-1">
            {renamingKey === 'heading' && folder ? (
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
                className="sd-input w-full max-w-md font-display text-2xl font-bold"
              />
            ) : (
              <div className="group flex items-center gap-2.5">
                {folder && (
                  <Folder className="h-6 w-6 shrink-0 text-[var(--e3)]" aria-hidden="true" />
                )}
                <h1
                  onDoubleClick={() => {
                    if (!folder) return;
                    setRenameDraft(folder.name);
                    setRenamingKey('heading');
                  }}
                  title={folder ? 'Double-click to rename' : undefined}
                  className="truncate font-display text-2xl font-bold tracking-tight text-[var(--ink)] sm:text-[28px]"
                >
                  {folder ? folder.name : subject.name}
                </h1>
                {folder && (
                  <button
                    type="button"
                    onClick={() => {
                      setRenameDraft(folder.name);
                      setRenamingKey('heading');
                    }}
                    aria-label="Rename folder"
                    title="Rename folder"
                    className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-[var(--mute)] opacity-70 transition-all hover:bg-[var(--card)] hover:text-[var(--ink)] sm:opacity-0 sm:group-hover:opacity-100 sm:focus-visible:opacity-100"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            )}
            <p className="mt-1 font-mono-num text-xs text-[var(--mute)]">{countLabel}</p>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => onCreateNote(folder?.id || null)}
              className="sd-btn-pri px-3.5 py-1.5 text-xs font-semibold"
            >
              <FilePlus2 className="h-3.5 w-3.5" />
              <span>New note</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setFolderDraft('');
                setCreatingFolder(true);
              }}
              className="sd-btn px-3 py-1.5 text-xs font-medium"
            >
              <FolderPlus className="h-3.5 w-3.5" />
              <span>New folder</span>
            </button>
            <button
              type="button"
              onClick={() => onOpenImport(folder?.id || null)}
              className="sd-btn px-3 py-1.5 text-xs font-medium"
              title="Import material into this folder"
            >
              <Upload className="h-3.5 w-3.5 text-[var(--mute)]" />
              <span className="hidden sm:inline">Import</span>
            </button>
          </div>
        </header>

        {/* Inline New Folder Bar */}
        {creatingFolder && (
          <div className="mb-4 flex items-center gap-2 rounded-lg border border-[var(--e3)]/40 bg-[var(--card)] px-3 py-2">
            <Folder className="h-4 w-4 shrink-0 text-[var(--e3)]" />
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
                  setCreatingFolder(false);
                }
              }}
              placeholder="Folder name…"
              className="min-w-0 flex-1 bg-transparent text-sm text-[var(--ink)] outline-none placeholder:text-[var(--mute)]"
            />
            <button
              type="button"
              onClick={() => {
                setFolderDraft('');
                setCreatingFolder(false);
              }}
              className="sd-btn px-2.5 py-1 text-xs"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={!folderDraft.trim()}
              onClick={submitNewFolder}
              className="sd-btn-pri px-3 py-1 text-xs font-semibold disabled:opacity-45"
            >
              Create
            </button>
          </div>
        )}

        {/* Empty State */}
        {isEmpty && !creatingFolder ? (
          <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-[var(--line)] bg-[var(--card)]/40 px-6 py-16 text-center">
            <Folder className="mb-3 h-7 w-7 text-[var(--mute)]/70" aria-hidden="true" />
            <h2 className="text-sm font-semibold text-[var(--ink)]">
              {folder ? 'This folder is empty' : `No notes or folders in ${subject.name} yet`}
            </h2>
            <p className="mt-1 max-w-sm text-xs leading-relaxed text-[var(--mute)]">
              Create a note, add a subfolder to organise your work, or import existing material.
            </p>
            <div className="mt-5 flex flex-wrap justify-center gap-2">
              <button
                type="button"
                onClick={() => onCreateNote(folder?.id || null)}
                className="sd-btn-pri px-3.5 py-1.5 text-xs font-semibold"
              >
                <FilePlus2 className="h-3.5 w-3.5" />
                <span>New note</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setFolderDraft('');
                  setCreatingFolder(true);
                }}
                className="sd-btn px-3 py-1.5 text-xs font-medium"
              >
                <FolderPlus className="h-3.5 w-3.5" />
                <span>New folder</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="overflow-visible rounded-xl border border-[var(--line)] bg-[var(--card)] divide-y divide-[var(--line)]/75">
            {/* Immediate Subfolders */}
            {childFolders.map((cf) => {
              const rowKey = `folder:${cf.id}`;
              const isRenaming = renamingKey === rowKey;
              const isMenuOpen = menuKey === rowKey;
              const isConfirmDel = confirmDeleteKey === rowKey;
              const sub = getImmediateFolderChildren(subject.id, cf.id, folders, topics);
              const subMeta = [
                sub.folders.length > 0 ? `${sub.folders.length} ${sub.folders.length === 1 ? 'folder' : 'folders'}` : null,
                sub.notes.length > 0 ? `${sub.notes.length} ${sub.notes.length === 1 ? 'note' : 'notes'}` : null,
              ]
                .filter(Boolean)
                .join(' · ') || 'Empty';

              return (
                <div
                  key={cf.id}
                  onClick={() => {
                    if (!isRenaming) onOpenFolder(cf.id);
                  }}
                  className={`group relative flex items-center gap-3 px-4 py-2.5 transition-colors hover:bg-[color-mix(in_srgb,var(--ink)_3%,transparent)] ${
                    isRenaming ? '' : 'cursor-pointer'
                  }`}
                >
                  <Folder className="h-4 w-4 shrink-0 text-[var(--e3)]" aria-hidden="true" />
                  {isRenaming ? (
                    <input
                      type="text"
                      autoFocus
                      value={renameDraft}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => setRenameDraft(e.target.value)}
                      onBlur={() => {
                        if (renameDraft.trim()) onRenameFolder(cf.id, renameDraft.trim());
                        setRenamingKey(null);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          if (renameDraft.trim()) onRenameFolder(cf.id, renameDraft.trim());
                          setRenamingKey(null);
                        } else if (e.key === 'Escape') {
                          setRenamingKey(null);
                        }
                      }}
                      className="sd-input min-w-0 flex-1 py-1 text-sm"
                    />
                  ) : (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenFolder(cf.id);
                      }}
                      className="min-w-0 flex-1 cursor-pointer truncate text-left text-sm font-medium text-[var(--ink)]"
                    >
                      {cf.name}
                    </button>
                  )}
                  <span className="hidden shrink-0 font-mono-num text-[11.5px] text-[var(--mute)] sm:inline">
                    {subMeta}
                  </span>
                  <button
                    type="button"
                    data-folder-menu
                    aria-label={`Options for ${cf.name}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      setConfirmDeleteKey(null);
                      setMenuKey(isMenuOpen ? null : rowKey);
                    }}
                    className={`flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-[var(--mute)] transition-opacity hover:bg-[var(--bg)] hover:text-[var(--ink)] ${
                      isMenuOpen ? 'opacity-100' : 'opacity-70 group-hover:opacity-100'
                    }`}
                  >
                    <MoreHorizontal className="h-4 w-4" />
                  </button>

                  {isMenuOpen && (
                    <div
                      data-folder-menu
                      onClick={(e) => e.stopPropagation()}
                      className="absolute right-3 top-full z-40 mt-1 w-44 rounded-lg border border-[var(--line)] bg-[var(--card)] p-1 text-xs shadow-lg"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setMenuKey(null);
                          setRenameDraft(cf.name);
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
                            id: cf.id,
                            name: cf.name,
                            currentSubjectId: cf.subjectId,
                            currentFolderId: cf.parentFolderId || null,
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
                            onDeleteFolder(cf.id);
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
              );
            })}

            {/* Immediate Notes */}
            {childNotes.map((note) => {
              const rowKey = `note:${note.id}`;
              const isRenaming = renamingKey === rowKey;
              const isMenuOpen = menuKey === rowKey;
              const isConfirmDel = confirmDeleteKey === rowKey;
              const wc = noteWordCount(note);
              const dateStr = formatShortDate(note.notes?.updatedAt || note.createdAt);

              return (
                <div
                  key={note.id}
                  onClick={() => {
                    if (!isRenaming) onOpenNote(note.id);
                  }}
                  className={`group relative flex items-center gap-3 px-4 py-2.5 transition-colors hover:bg-[color-mix(in_srgb,var(--ink)_3%,transparent)] ${
                    isRenaming ? '' : 'cursor-pointer'
                  }`}
                >
                  <FileText className="h-4 w-4 shrink-0 text-[var(--mute)]" aria-hidden="true" />
                  {isRenaming ? (
                    <input
                      type="text"
                      autoFocus
                      value={renameDraft}
                      onClick={(e) => e.stopPropagation()}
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
                      className="sd-input min-w-0 flex-1 py-1 text-sm"
                    />
                  ) : (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenNote(note.id);
                      }}
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left text-sm text-[var(--ink)]"
                    >
                      <span className="truncate font-medium">{note.name || 'Untitled note'}</span>
                      {note.favourite && (
                        <Star className="h-3 w-3 shrink-0 fill-amber-400 text-amber-500" aria-label="Favourite" />
                      )}
                    </button>
                  )}
                  <span className="hidden shrink-0 items-center gap-2 font-mono-num text-[11.5px] text-[var(--mute)] sm:flex">
                    <span>{wc.toLocaleString()} {wc === 1 ? 'word' : 'words'}</span>
                    {dateStr && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{dateStr}</span>
                      </>
                    )}
                  </span>
                  <button
                    type="button"
                    data-folder-menu
                    aria-label={`Options for ${note.name}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      setConfirmDeleteKey(null);
                      setMenuKey(isMenuOpen ? null : rowKey);
                    }}
                    className={`flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-[var(--mute)] transition-opacity hover:bg-[var(--bg)] hover:text-[var(--ink)] ${
                      isMenuOpen ? 'opacity-100' : 'opacity-70 group-hover:opacity-100'
                    }`}
                  >
                    <MoreHorizontal className="h-4 w-4" />
                  </button>

                  {isMenuOpen && (
                    <div
                      data-folder-menu
                      onClick={(e) => e.stopPropagation()}
                      className="absolute right-3 top-full z-40 mt-1 w-44 rounded-lg border border-[var(--line)] bg-[var(--card)] p-1 text-xs shadow-lg"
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
        )}
      </div>
    </div>
  );
}
