import { DragEvent, useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Clock,
  FilePlus2,
  FileText,
  FolderPlus,
  MoreHorizontal,
  Plus,
  Search,
  Star,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { StudySubject, StudyTopic } from '../../types';
import { formatShortcut } from '../../lib/platformShortcuts';

export type SidebarQuickFilter = 'all' | 'recent' | 'favourites';

interface NotesWorkspaceSidebarProps {
  subjects: StudySubject[];
  topics: StudyTopic[];
  activeSubjectId: string;
  activeTopicId: string | null;
  searchQuery: string;
  quickFilter: SidebarQuickFilter;
  onSearchChange: (q: string) => void;
  onQuickFilterChange: (f: SidebarQuickFilter) => void;
  onSelectNote: (subjectId: string, topicId: string) => void;
  onCreateNote: (subjectId: string, parentTopicId?: string | null) => void;
  onCreateSubject?: (name: string) => void;
  onRenameNote: (topicId: string, nextName: string) => void;
  onToggleFavourite: (topicId: string) => void;
  onMoveNote: (topicId: string, newParentTopicId: string | null, newSubjectId?: string) => void;
  onDeleteNote: (topicId: string) => void;
  onOpenImport: () => void;
  onOpenCommandPalette: () => void;
  onCloseMobile?: () => void;
}

export function NotesWorkspaceSidebar({
  subjects,
  topics,
  activeSubjectId,
  activeTopicId,
  searchQuery,
  quickFilter,
  onSearchChange,
  onQuickFilterChange,
  onSelectNote,
  onCreateNote,
  onCreateSubject,
  onRenameNote,
  onToggleFavourite,
  onMoveNote,
  onDeleteNote,
  onOpenImport,
  onOpenCommandPalette,
  onCloseMobile,
}: NotesWorkspaceSidebarProps) {
  const [expandedSubjects, setExpandedSubjects] = useState<Set<string>>(
    () =>
      new Set(
        activeSubjectId && activeSubjectId !== 'ALL'
          ? [activeSubjectId]
          : subjects.slice(0, 3).map((s) => s.id)
      )
  );
  const [expandedTopics, setExpandedTopics] = useState<Set<string>>(() => new Set());
  const [collapsedActiveOverride, setCollapsedActiveOverride] = useState<Set<string>>(() => new Set());
  const [menuTopicId, setMenuTopicId] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [dragTopicId, setDragTopicId] = useState<string | null>(null);
  const [dropTargetKey, setDropTargetKey] = useState<string | null>(null);
  const [creatingSubject, setCreatingSubject] = useState(false);
  const [subjectDraft, setSubjectDraft] = useState('');

  const cmdKLabel = useMemo(() => formatShortcut('K'), []);

  // Filter out spec-only tasks unless they already have notes
  const visibleNotes = useMemo(() => {
    return topics.filter((t) => {
      if (!t.taskOnly) return true;
      return Boolean(
        t.notes?.summary?.trim() ||
          t.notes?.sections?.some((s) => s.points.length > 0) ||
          t.notes?.originalHtml ||
          t.notes?.legacyHtml
      );
    });
  }, [topics]);

  const favouriteCount = useMemo(
    () => visibleNotes.filter((t) => Boolean(t.favourite)).length,
    [visibleNotes]
  );

  const recentNotes = useMemo(() => {
    return [...visibleNotes]
      .sort((a, b) => {
        const am = Date.parse(a.notes?.updatedAt || a.createdAt || '') || 0;
        const bm = Date.parse(b.notes?.updatedAt || b.createdAt || '') || 0;
        return bm - am;
      })
      .slice(0, 20);
  }, [visibleNotes]);

  const searchLower = searchQuery.trim().toLowerCase();
  const filteredFlatList = useMemo(() => {
    if (searchLower) {
      const subjName = new Map(subjects.map((s) => [s.id, s.name.toLowerCase()]));
      return visibleNotes.filter((t) => {
        if (t.name.toLowerCase().includes(searchLower)) return true;
        if ((t.subtitle || '').toLowerCase().includes(searchLower)) return true;
        if ((t.tags || []).some((tg) => tg.toLowerCase().includes(searchLower))) return true;
        if ((subjName.get(t.subjectId) || '').includes(searchLower)) return true;
        if ((t.notes?.summary || '').toLowerCase().includes(searchLower)) return true;
        return (t.notes?.sections || []).some(
          (s) =>
            s.heading.toLowerCase().includes(searchLower) ||
            s.points.some((p) => p.toLowerCase().includes(searchLower))
        );
      });
    }
    if (quickFilter === 'recent') return recentNotes;
    if (quickFilter === 'favourites') return visibleNotes.filter((t) => Boolean(t.favourite));
    return null;
  }, [searchLower, quickFilter, visibleNotes, recentNotes, subjects]);

  const getParentId = (t: StudyTopic): string => {
    if (t.noteParentTopicId !== undefined) return t.noteParentTopicId;
    return t.parentTopicId || '';
  };

  const isSubjectOpen = (id: string) => {
    if (collapsedActiveOverride.has(id)) return false;
    return expandedSubjects.has(id) || id === activeSubjectId;
  };

  const allSubjectsOpen = useMemo(
    () => subjects.length > 0 && subjects.every((s) => isSubjectOpen(s.id)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [subjects, expandedSubjects, collapsedActiveOverride, activeSubjectId]
  );

  const toggleAllSubjects = () => {
    if (allSubjectsOpen) {
      setExpandedSubjects(new Set());
      setExpandedTopics(new Set());
      setCollapsedActiveOverride(new Set(subjects.map((s) => s.id)));
    } else {
      setCollapsedActiveOverride(new Set());
      setExpandedSubjects(new Set(subjects.map((s) => s.id)));
      const parentIds = new Set<string>();
      for (const n of visibleNotes) {
        const pid = getParentId(n);
        if (pid) parentIds.add(pid);
      }
      setExpandedTopics(parentIds);
    }
  };

  const toggleSubject = (id: string) => {
    const currentlyOpen = isSubjectOpen(id);
    if (currentlyOpen) {
      setExpandedSubjects((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
      if (id === activeSubjectId) {
        setCollapsedActiveOverride((prev) => new Set(prev).add(id));
      }
    } else {
      setCollapsedActiveOverride((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
      setExpandedSubjects((prev) => new Set(prev).add(id));
    }
  };

  const toggleTopic = (id: string) => {
    setExpandedTopics((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const submitNewSubject = () => {
    const clean = subjectDraft.trim();
    if (clean && onCreateSubject) {
      onCreateSubject(clean);
    }
    setSubjectDraft('');
    setCreatingSubject(false);
  };

  const renderNoteRow = (note: StudyTopic, depth = 0, showSubjectLabel = false) => {
    const isActive = note.id === activeTopicId;
    const isMenuOpen = menuTopicId === note.id;
    const isRenaming = renamingId === note.id;
    const isConfirmingDel = confirmDeleteId === note.id;
    const subj = subjects.find((s) => s.id === note.subjectId);
    const children = visibleNotes.filter(
      (c) => c.subjectId === note.subjectId && getParentId(c) === note.id
    );
    const isExpanded = expandedTopics.has(note.id);
    const dropKey = `topic:${note.id}`;

    return (
      <div key={note.id}>
        <div
          draggable={!isRenaming}
          onDragStart={(e: DragEvent<HTMLDivElement>) => {
            setDragTopicId(note.id);
            e.dataTransfer.effectAllowed = 'move';
            e.dataTransfer.setData('text/plain', note.id);
          }}
          onDragEnd={() => {
            setDragTopicId(null);
            setDropTargetKey(null);
          }}
          onDragOver={(e: DragEvent<HTMLDivElement>) => {
            if (!dragTopicId || dragTopicId === note.id) return;
            e.preventDefault();
            setDropTargetKey(dropKey);
          }}
          onDragLeave={() => {
            if (dropTargetKey === dropKey) setDropTargetKey(null);
          }}
          onDrop={(e: DragEvent<HTMLDivElement>) => {
            e.preventDefault();
            const movedId = dragTopicId || e.dataTransfer.getData('text/plain');
            setDragTopicId(null);
            setDropTargetKey(null);
            if (movedId && movedId !== note.id) {
              onMoveNote(movedId, note.id, note.subjectId);
              setExpandedTopics((prev) => new Set(prev).add(note.id));
            }
          }}
          className={`group relative flex items-center gap-1 rounded-md py-1.5 pr-1 text-[13px] transition-colors ${
            isActive
              ? 'bg-[color-mix(in_srgb,var(--e3)_11%,var(--card))] font-semibold text-[var(--ink)]'
              : 'text-[var(--ink)]/82 hover:bg-[color-mix(in_srgb,var(--ink)_4.5%,transparent)] hover:text-[var(--ink)]'
          } ${dropTargetKey === dropKey ? 'ring-1 ring-[var(--e3)]' : ''}`}
          style={{ paddingLeft: `${8 + depth * 12}px` }}
        >
          {isActive && (
            <span
              className="absolute left-0 top-1.5 bottom-1.5 w-[2px] rounded-full bg-[var(--e3)]"
              aria-hidden="true"
            />
          )}

          {!showSubjectLabel && children.length > 0 ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                toggleTopic(note.id);
              }}
              aria-label={isExpanded ? 'Collapse sub-notes' : 'Expand sub-notes'}
              className="flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded text-[var(--mute)] transition-colors hover:bg-[var(--line)]/60 hover:text-[var(--ink)]"
            >
              {isExpanded ? (
                <ChevronDown className="h-3.5 w-3.5" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5" />
              )}
            </button>
          ) : (
            <FileText
              className={`h-3.5 w-3.5 shrink-0 ${
                isActive ? 'text-[var(--e3)]' : 'text-[var(--mute)]'
              }`}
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
                if (renameDraft.trim()) onRenameNote(note.id, renameDraft.trim());
                setRenamingId(null);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  if (renameDraft.trim()) onRenameNote(note.id, renameDraft.trim());
                  setRenamingId(null);
                } else if (e.key === 'Escape') {
                  setRenamingId(null);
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
              <span className="truncate">{note.name}</span>
              {showSubjectLabel && subj && (
                <span className="ml-1.5 text-[11px] font-normal text-[var(--mute)]">
                  {subj.name}
                </span>
              )}
            </button>
          )}

          {note.favourite && !isMenuOpen && (
            <Star
              className="h-3 w-3 shrink-0 fill-amber-400 text-amber-500 group-hover:hidden"
              aria-label="Favourite"
            />
          )}

          <div className="flex shrink-0 items-center opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onCreateNote(note.subjectId, note.id);
                setExpandedTopics((prev) => new Set(prev).add(note.id));
              }}
              title="Add sub-note"
              aria-label="Add sub-note"
              className="flex h-5 w-5 cursor-pointer items-center justify-center rounded text-[var(--mute)] hover:bg-[var(--line)]/60 hover:text-[var(--ink)]"
            >
              <Plus className="h-3 w-3" />
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setConfirmDeleteId(null);
                setMenuTopicId(isMenuOpen ? null : note.id);
              }}
              aria-label="Note options"
              className="flex h-5 w-5 cursor-pointer items-center justify-center rounded text-[var(--mute)] hover:bg-[var(--line)]/60 hover:text-[var(--ink)]"
            >
              <MoreHorizontal className="h-3.5 w-3.5" />
            </button>
          </div>

          {isMenuOpen && (
            <div
              className="absolute right-1 top-full z-40 mt-1 w-44 rounded-lg border border-[var(--line)] bg-[var(--card)] p-1 shadow-md"
              onMouseLeave={() => {
                setMenuTopicId(null);
                setConfirmDeleteId(null);
              }}
            >
              <button
                type="button"
                onClick={() => {
                  setMenuTopicId(null);
                  onCreateNote(note.subjectId, note.id);
                  setExpandedTopics((prev) => new Set(prev).add(note.id));
                }}
                className="flex w-full cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-left text-xs text-[var(--ink)] hover:bg-[var(--bg)]"
              >
                <FolderPlus className="h-3.5 w-3.5 text-[var(--mute)]" />
                <span>Add sub-note</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setMenuTopicId(null);
                  onToggleFavourite(note.id);
                }}
                className="flex w-full cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-left text-xs text-[var(--ink)] hover:bg-[var(--bg)]"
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
                  setMenuTopicId(null);
                  setRenameDraft(note.name);
                  setRenamingId(note.id);
                }}
                className="flex w-full cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-left text-xs text-[var(--ink)] hover:bg-[var(--bg)]"
              >
                <FileText className="h-3.5 w-3.5 text-[var(--mute)]" />
                <span>Rename</span>
              </button>
              <div className="my-1 border-t border-[var(--line)]" />
              {isConfirmingDel ? (
                <button
                  type="button"
                  onClick={() => {
                    setMenuTopicId(null);
                    setConfirmDeleteId(null);
                    onDeleteNote(note.id);
                  }}
                  className="flex w-full cursor-pointer items-center gap-2 rounded bg-[color-mix(in_srgb,var(--bad)_12%,transparent)] px-2 py-1.5 text-left text-xs font-semibold text-[var(--bad)]"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Confirm delete</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmDeleteId(note.id)}
                  className="flex w-full cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-left text-xs text-[var(--bad)] hover:bg-[color-mix(in_srgb,var(--bad)_8%,transparent)]"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Delete</span>
                </button>
              )}
            </div>
          )}
        </div>

        {!showSubjectLabel && isExpanded && children.length > 0 && (
          <div
            className="mt-0.5 space-y-0.5 border-l border-[color-mix(in_srgb,var(--line)_85%,transparent)]"
            style={{ marginLeft: `${15 + depth * 12}px` }}
          >
            {children.map((ch) => renderNoteRow(ch, 0.5, false))}
          </div>
        )}
      </div>
    );
  };

  const defaultCreateSubjectId =
    activeSubjectId && activeSubjectId !== 'ALL' ? activeSubjectId : subjects[0]?.id || '';

  return (
    <nav
      aria-label="Notes navigation"
      className="flex h-full w-full flex-col bg-[color-mix(in_srgb,var(--ink)_1.8%,var(--bg))] text-[var(--ink)]"
    >
      {/* Top actions + search */}
      <div className="space-y-2.5 border-b border-[var(--line)] px-3 py-2.5">
        {onCloseMobile && (
          <div className="flex items-center justify-between lg:hidden">
            <span className="font-display text-sm font-semibold tracking-tight text-[var(--ink)]">
              Notes
            </span>
            <button
              type="button"
              onClick={onCloseMobile}
              aria-label="Close navigation"
              className="rounded p-1 text-[var(--mute)] hover:bg-[var(--card)] hover:text-[var(--ink)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={!defaultCreateSubjectId}
            onClick={() => defaultCreateSubjectId && onCreateNote(defaultCreateSubjectId, null)}
            className="sd-btn-pri flex-1 justify-center px-2.5 py-1.5 text-xs font-semibold disabled:opacity-50"
          >
            <FilePlus2 className="h-3.5 w-3.5" />
            <span>New Note</span>
          </button>
          <button
            type="button"
            onClick={onOpenImport}
            title="Import PDF, DOCX, paste, or URL"
            className="sd-btn px-2.5 py-1.5 text-xs font-medium"
          >
            <Upload className="h-3.5 w-3.5" />
            <span>Import</span>
          </button>
        </div>

        {/* Inline search + OS-aware command palette hint */}
        <div className="relative">
          <Search
            className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--mute)]"
            aria-hidden="true"
          />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Search notes…"
            aria-label="Search notes"
            className="w-full rounded-md border border-[var(--line)] bg-[var(--card)] py-1.5 pl-8 pr-12 text-xs text-[var(--ink)] outline-none transition-colors placeholder:text-[var(--mute)] focus:border-[var(--e3)]"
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
              title={`Open command palette (${cmdKLabel})`}
              className="absolute right-2 top-1/2 -translate-y-1/2 cursor-pointer rounded px-1 py-0.5 font-mono text-[10px] text-[var(--mute)] transition-colors hover:bg-[var(--bg)] hover:text-[var(--ink)]"
            >
              {cmdKLabel}
            </button>
          )}
        </div>
      </div>

      {/* Scrollable Quick Access + Subject Tree */}
      <div className="flex-1 space-y-4 overflow-y-auto px-2 py-2.5">
        {/* Quick Access */}
        <div className="space-y-0.5">
          <button
            type="button"
            onClick={() => {
              onSearchChange('');
              onQuickFilterChange('all');
            }}
            className={`flex w-full cursor-pointer items-center justify-between rounded-md px-2 py-1.5 text-[13px] transition-colors ${
              quickFilter === 'all' && !searchLower
                ? 'bg-[color-mix(in_srgb,var(--e3)_10%,var(--card))] font-medium text-[var(--ink)]'
                : 'text-[var(--ink)]/80 hover:bg-[color-mix(in_srgb,var(--ink)_4.5%,transparent)] hover:text-[var(--ink)]'
            }`}
          >
            <span className="flex items-center gap-2">
              <FileText
                className={`h-3.5 w-3.5 ${
                  quickFilter === 'all' && !searchLower ? 'text-[var(--e3)]' : 'text-[var(--mute)]'
                }`}
              />
              <span>All Notes</span>
            </span>
            <span className="font-mono-num text-[11px] text-[var(--mute)]">
              {visibleNotes.length}
            </span>
          </button>
          <button
            type="button"
            onClick={() => {
              onSearchChange('');
              onQuickFilterChange('recent');
            }}
            className={`flex w-full cursor-pointer items-center justify-between rounded-md px-2 py-1.5 text-[13px] transition-colors ${
              quickFilter === 'recent' && !searchLower
                ? 'bg-[color-mix(in_srgb,var(--e3)_10%,var(--card))] font-medium text-[var(--ink)]'
                : 'text-[var(--ink)]/80 hover:bg-[color-mix(in_srgb,var(--ink)_4.5%,transparent)] hover:text-[var(--ink)]'
            }`}
          >
            <span className="flex items-center gap-2">
              <Clock
                className={`h-3.5 w-3.5 ${
                  quickFilter === 'recent' && !searchLower ? 'text-[var(--e3)]' : 'text-[var(--mute)]'
                }`}
              />
              <span>Recent</span>
            </span>
          </button>
          <button
            type="button"
            onClick={() => {
              onSearchChange('');
              onQuickFilterChange('favourites');
            }}
            className={`flex w-full cursor-pointer items-center justify-between rounded-md px-2 py-1.5 text-[13px] transition-colors ${
              quickFilter === 'favourites' && !searchLower
                ? 'bg-[color-mix(in_srgb,var(--e3)_10%,var(--card))] font-medium text-[var(--ink)]'
                : 'text-[var(--ink)]/80 hover:bg-[color-mix(in_srgb,var(--ink)_4.5%,transparent)] hover:text-[var(--ink)]'
            }`}
          >
            <span className="flex items-center gap-2">
              <Star
                className={`h-3.5 w-3.5 ${
                  quickFilter === 'favourites' && !searchLower
                    ? 'text-[var(--e3)]'
                    : 'text-[var(--mute)]'
                }`}
              />
              <span>Favourites</span>
            </span>
            {favouriteCount > 0 && (
              <span className="font-mono-num text-[11px] text-[var(--mute)]">
                {favouriteCount}
              </span>
            )}
          </button>
        </div>

        {/* Filtered flat results OR expandable subject tree */}
        {filteredFlatList ? (
          <div className="space-y-0.5">
            <div className="px-2 pb-1 text-[11px] font-semibold tracking-wide text-[var(--mute)]">
              {searchLower
                ? `Matches (${filteredFlatList.length})`
                : quickFilter === 'recent'
                  ? 'Recently edited'
                  : 'Favourites'}
            </div>
            {filteredFlatList.length === 0 ? (
              <p className="px-2 py-3 text-xs text-[var(--mute)]">
                {searchLower
                  ? 'No notes match your search.'
                  : quickFilter === 'favourites'
                    ? 'Star any note to keep it here.'
                    : 'No notes yet.'}
              </p>
            ) : (
              filteredFlatList.map((n) => renderNoteRow(n, 0, true))
            )}
          </div>
        ) : (
          <div className="space-y-1">
            <div className="flex items-center justify-between px-2 pb-0.5">
              <span className="text-[11px] font-semibold tracking-wide text-[var(--mute)]">
                Subjects
              </span>
              <div className="flex items-center gap-0.5">
                {subjects.length > 0 && (
                  <button
                    type="button"
                    onClick={toggleAllSubjects}
                    title={allSubjectsOpen ? 'Collapse all' : 'Expand all'}
                    aria-label={allSubjectsOpen ? 'Collapse all subjects' : 'Expand all subjects'}
                    className="flex h-5 w-5 cursor-pointer items-center justify-center rounded text-[var(--mute)] transition-colors hover:bg-[var(--line)]/60 hover:text-[var(--ink)]"
                  >
                    {allSubjectsOpen ? (
                      <ChevronsDownUp className="h-3 w-3" />
                    ) : (
                      <ChevronsUpDown className="h-3 w-3" />
                    )}
                  </button>
                )}
                {onCreateSubject && (
                  <button
                    type="button"
                    onClick={() => setCreatingSubject((v) => !v)}
                    title="New subject"
                    aria-label="New subject"
                    className="flex h-5 w-5 cursor-pointer items-center justify-center rounded text-[var(--mute)] transition-colors hover:bg-[var(--line)]/60 hover:text-[var(--ink)]"
                  >
                    <Plus className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>

            {creatingSubject && onCreateSubject && (
              <div className="flex items-center gap-1 px-1 pb-1">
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
                      setSubjectDraft('');
                      setCreatingSubject(false);
                    }
                  }}
                  onBlur={() => {
                    if (!subjectDraft.trim()) setCreatingSubject(false);
                  }}
                  placeholder="Subject name…"
                  className="sd-input min-w-0 flex-1 py-1 text-xs"
                />
                <button
                  type="button"
                  onClick={submitNewSubject}
                  disabled={!subjectDraft.trim()}
                  className="sd-btn-pri shrink-0 px-2 py-1 text-[11px] font-semibold disabled:opacity-45"
                >
                  Add
                </button>
              </div>
            )}

            {subjects.map((subj) => {
              const subjNotes = visibleNotes.filter((t) => t.subjectId === subj.id);
              const rootNotes = subjNotes.filter(
                (t) => !getParentId(t) || !subjNotes.some((p) => p.id === getParentId(t))
              );
              const isOpen = isSubjectOpen(subj.id);
              const dropKey = `subj:${subj.id}`;

              return (
                <div key={subj.id} className="space-y-0.5">
                  <div
                    onDragOver={(e: DragEvent<HTMLDivElement>) => {
                      if (!dragTopicId) return;
                      e.preventDefault();
                      setDropTargetKey(dropKey);
                    }}
                    onDragLeave={() => {
                      if (dropTargetKey === dropKey) setDropTargetKey(null);
                    }}
                    onDrop={(e: DragEvent<HTMLDivElement>) => {
                      e.preventDefault();
                      const movedId = dragTopicId || e.dataTransfer.getData('text/plain');
                      setDragTopicId(null);
                      setDropTargetKey(null);
                      if (movedId) onMoveNote(movedId, null, subj.id);
                    }}
                    className={`group flex items-center justify-between rounded-md px-1.5 py-1 text-[13px] transition-colors hover:bg-[color-mix(in_srgb,var(--ink)_4.5%,transparent)] ${
                      dropTargetKey === dropKey ? 'ring-1 ring-[var(--e3)]' : ''
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => toggleSubject(subj.id)}
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left font-medium text-[var(--ink)]"
                    >
                      {isOpen ? (
                        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--mute)]" />
                      ) : (
                        <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--mute)]" />
                      )}
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: subj.color || 'var(--e3)' }}
                        aria-hidden="true"
                      />
                      <span className="truncate">{subj.name}</span>
                    </button>
                    <div className="flex items-center gap-1">
                      <span className="font-mono-num text-[11px] text-[var(--mute)] group-hover:hidden">
                        {subjNotes.length}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setCollapsedActiveOverride((prev) => {
                            const next = new Set(prev);
                            next.delete(subj.id);
                            return next;
                          });
                          setExpandedSubjects((prev) => new Set(prev).add(subj.id));
                          onCreateNote(subj.id, null);
                        }}
                        title={`New note in ${subj.name}`}
                        aria-label={`New note in ${subj.name}`}
                        className="hidden h-5 w-5 cursor-pointer items-center justify-center rounded text-[var(--mute)] hover:bg-[var(--line)]/60 hover:text-[var(--ink)] group-hover:flex"
                      >
                        <Plus className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  {isOpen && (
                    <div className="ml-[11px] space-y-0.5 border-l border-[color-mix(in_srgb,var(--line)_85%,transparent)] pl-1.5">
                      {rootNotes.length === 0 ? (
                        <button
                          type="button"
                          onClick={() => onCreateNote(subj.id, null)}
                          className="w-full cursor-pointer rounded-md px-3 py-1.5 text-left text-xs text-[var(--mute)] transition-colors hover:text-[var(--ink)]"
                        >
                          + Add first note
                        </button>
                      ) : (
                        rootNotes.map((n) => renderNoteRow(n, 0, false))
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </nav>
  );
}
