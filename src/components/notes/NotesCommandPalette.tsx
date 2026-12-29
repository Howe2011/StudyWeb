import { useEffect, useMemo, useState } from 'react';
import {
  FilePlus2,
  FileText,
  FolderPlus,
  Keyboard,
  Maximize2,
  Menu,
  PanelRight,
  Presentation,
  Search,
  Upload,
} from 'lucide-react';
import { NoteFolder, StudySubject, StudyTopic } from '../../types';
import { getFolderBreadcrumbLabel, searchAllNotes } from '../../lib/notesExplorer';
import { formatShortcut } from '../../lib/platformShortcuts';

interface NotesCommandPaletteProps {
  open: boolean;
  onClose: () => void;
  subjects: StudySubject[];
  folders: NoteFolder[];
  topics: StudyTopic[];
  onSelectNote: (subjectId: string, topicId: string) => void;
  onCreateNote: () => void;
  onCreateFolder?: () => void;
  onOpenImport: () => void;
  onToggleLeftPanel: () => void;
  onToggleRightPanel: () => void;
  onOpenPresent: () => void;
  onToggleFocusMode?: () => void;
  onOpenShortcuts?: () => void;
}

interface PaletteItem {
  id: string;
  group: string;
  label: string;
  snippet?: string;
  shortcut?: string;
  icon: typeof FileText;
  action: () => void;
}

function HighlightMatch({ text, query }: { text: string; query: string }) {
  if (!query.trim()) return <>{text}</>;
  const idx = text.toLowerCase().indexOf(query.trim().toLowerCase());
  if (idx < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, idx)}
      <mark className="rounded bg-[color-mix(in_srgb,var(--e3)_22%,transparent)] px-0.5 text-inherit">
        {text.slice(idx, idx + query.trim().length)}
      </mark>
      {text.slice(idx + query.trim().length)}
    </>
  );
}

export function NotesCommandPalette({
  open,
  onClose,
  subjects,
  folders,
  topics,
  onSelectNote,
  onCreateNote,
  onCreateFolder,
  onOpenImport,
  onToggleLeftPanel,
  onToggleRightPanel,
  onOpenPresent,
  onToggleFocusMode,
  onOpenShortcuts,
}: NotesCommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [selectedIdx, setSelectedIdx] = useState(0);

  useEffect(() => {
    if (open) {
      setQuery('');
      setSelectedIdx(0);
    }
  }, [open]);

  const items = useMemo<PaletteItem[]>(() => {
    const q = query.trim().toLowerCase();
    const subjName = new Map(subjects.map((s) => [s.id, s.name]));

    const actions: PaletteItem[] = [
      { id: 'act_new', group: 'Actions', label: 'Create new note', icon: FilePlus2, action: onCreateNote },
      ...(onCreateFolder
        ? [
            {
              id: 'act_new_folder',
              group: 'Actions',
              label: 'Create new folder',
              icon: FolderPlus,
              action: onCreateFolder,
            },
          ]
        : []),
      {
        id: 'act_import',
        group: 'Actions',
        label: 'Import material (PDF, DOCX, paste, URL)',
        icon: Upload,
        action: onOpenImport,
      },
      ...(onToggleFocusMode
        ? [
            {
              id: 'act_focus',
              group: 'Actions',
              label: 'Toggle focus mode',
              icon: Maximize2,
              action: onToggleFocusMode,
            },
          ]
        : []),
      {
        id: 'act_left',
        group: 'Actions',
        label: 'Toggle navigation panel',
        icon: Menu,
        action: onToggleLeftPanel,
      },
      {
        id: 'act_right',
        group: 'Actions',
        label: 'Toggle outline & tools panel',
        icon: PanelRight,
        action: onToggleRightPanel,
      },
      {
        id: 'act_present',
        group: 'Actions',
        label: 'Present current note',
        icon: Presentation,
        action: onOpenPresent,
      },
      ...(onOpenShortcuts
        ? [
            {
              id: 'act_shortcuts',
              group: 'Actions',
              label: 'Keyboard shortcuts',
              shortcut: formatShortcut('/'),
              icon: Keyboard,
              action: onOpenShortcuts,
            },
          ]
        : []),
    ].filter((a) => !q || a.label.toLowerCase().includes(q));

    const noteMatches: PaletteItem[] = q
      ? searchAllNotes(q, subjects, folders, topics, 18).map((res) => {
          const path = [res.subject?.name || '', res.folderPathLabel].filter(Boolean).join(' / ');
          const meta = [path, res.snippet].filter(Boolean).join(' — ');
          return {
            id: `note_${res.topic.id}`,
            group: 'Matching notes',
            label: res.topic.name,
            snippet: meta,
            icon: FileText,
            action: () => onSelectNote(res.topic.subjectId, res.topic.id),
          };
        })
      : topics
          .filter((t) => !t.taskOnly)
          .slice()
          .sort((a, b) => {
            const ta = Date.parse(a.notes?.updatedAt || a.createdAt || '') || 0;
            const tb = Date.parse(b.notes?.updatedAt || b.createdAt || '') || 0;
            return tb - ta;
          })
          .slice(0, 8)
          .map((t) => {
            const sName = subjName.get(t.subjectId) || '';
            const folderPath = getFolderBreadcrumbLabel(t.noteFolderId, folders);
            return {
              id: `note_${t.id}`,
              group: 'Recent notes',
              label: t.name,
              snippet: [sName, folderPath].filter(Boolean).join(' / '),
              icon: FileText,
              action: () => onSelectNote(t.subjectId, t.id),
            };
          });

    return [...noteMatches, ...actions];
  }, [
    query,
    subjects,
    folders,
    topics,
    onCreateNote,
    onCreateFolder,
    onOpenImport,
    onToggleLeftPanel,
    onToggleRightPanel,
    onOpenPresent,
    onToggleFocusMode,
    onOpenShortcuts,
    onSelectNote,
  ]);

  useEffect(() => {
    setSelectedIdx(0);
  }, [items.length]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 px-3 pt-[12vh]"
      role="dialog"
      aria-modal="true"
      aria-label="Search and commands"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg overflow-hidden rounded-xl border border-[var(--line)] bg-[var(--card)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2.5 border-b border-[var(--line)] px-4 py-3">
          <Search className="h-4 w-4 shrink-0 text-[var(--mute)]" />
          <input
            type="text"
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                onClose();
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                setSelectedIdx((i) => Math.min(items.length - 1, i + 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setSelectedIdx((i) => Math.max(0, i - 1));
              } else if (e.key === 'Enter' && items[selectedIdx]) {
                e.preventDefault();
                items[selectedIdx].action();
                onClose();
              }
            }}
            placeholder="Search notes, headings, tags, or type a command…"
            className="w-full bg-transparent text-sm text-[var(--ink)] outline-none placeholder:text-[var(--mute)]"
          />
          <kbd className="rounded border border-[var(--line)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--mute)]">
            Esc
          </kbd>
        </div>

        <div className="max-h-[55vh] overflow-y-auto p-2">
          {items.length === 0 ? (
            <p className="px-3 py-6 text-center text-xs text-[var(--mute)]">
              No matching notes or commands.
            </p>
          ) : (
            items.map((item, idx) => {
              const Icon = item.icon;
              const prevGroup = idx > 0 ? items[idx - 1].group : null;
              return (
                <div key={item.id}>
                  {item.group !== prevGroup && (
                    <div className="px-2.5 pb-1 pt-2 text-[10.5px] font-semibold tracking-wide text-[var(--mute)]">
                      {item.group}
                    </div>
                  )}
                  <button
                    type="button"
                    onMouseEnter={() => setSelectedIdx(idx)}
                    onClick={() => {
                      item.action();
                      onClose();
                    }}
                    className={`flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors ${
                      idx === selectedIdx
                        ? 'bg-[color-mix(in_srgb,var(--e3)_10%,var(--bg))] text-[var(--ink)]'
                        : 'text-[var(--ink)]/85'
                    }`}
                  >
                    <Icon className="h-4 w-4 shrink-0 text-[var(--mute)]" />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-medium">
                        <HighlightMatch text={item.label} query={query} />
                      </div>
                      {item.snippet && (
                        <div className="truncate text-xs text-[var(--mute)]">
                          <HighlightMatch text={item.snippet} query={query} />
                        </div>
                      )}
                    </div>
                    {item.shortcut && (
                      <kbd className="shrink-0 rounded border border-[var(--line)] bg-[var(--bg)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--mute)]">
                        {item.shortcut}
                      </kbd>
                    )}
                  </button>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
