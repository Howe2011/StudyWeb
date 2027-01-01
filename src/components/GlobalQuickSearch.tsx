import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  BookMarked,
  BookOpen,
  CheckSquare,
  Layers,
  ListChecks,
  Search,
  X,
} from 'lucide-react';
import { AppNavigateFn } from '../app/navigation';
import { readCachedCloudDecks } from '../lib/liveQuizCloud';
import { buildContentLibraryItems } from '../lib/contentLibrary';
import { WorkspaceData } from '../types';

interface GlobalQuickSearchProps {
  open: boolean;
  workspace: WorkspaceData;
  onClose: () => void;
  onNavigate: AppNavigateFn;
  onOpenImport: () => void;
}

interface SearchResultItem {
  id: string;
  kind: 'action' | 'subject' | 'note' | 'flashcards' | 'mcq' | 'task';
  title: string;
  meta: string;
  onSelect: () => void;
}

export function GlobalQuickSearch({
  open,
  workspace,
  onClose,
  onNavigate,
  onOpenImport,
}: GlobalQuickSearchProps) {
  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setActiveIdx(0);
    const timer = window.setTimeout(() => inputRef.current?.focus(), 20);
    return () => window.clearTimeout(timer);
  }, [open]);

  const results = useMemo<SearchResultItem[]>(() => {
    if (!open) return [];
    const q = query.trim().toLowerCase();
    const out: SearchResultItem[] = [];

    const quickActions: SearchResultItem[] = [
      {
        id: 'act_notes',
        kind: 'action',
        title: 'Open Notes Studio',
        meta: 'Write, structure, and organize your study notes',
        onSelect: () => onNavigate('notes'),
      },
      {
        id: 'act_practice',
        kind: 'action',
        title: 'Open Practice',
        meta: 'Flashcards, MCQs, mixed adaptive practice, and live arena',
        onSelect: () => onNavigate('practice'),
      },
      {
        id: 'act_library',
        kind: 'action',
        title: 'Browse All Resources',
        meta: 'Manage all notes, flashcard decks, and MCQ decks in one index',
        onSelect: () => onNavigate('library'),
      },
      {
        id: 'act_import',
        kind: 'action',
        title: 'Import Study Materials',
        meta: 'Notes, CSV, Quizlet, PDF, DOCX, or backups',
        onSelect: () => onOpenImport(),
      },
      {
        id: 'act_calendar',
        kind: 'action',
        title: 'Open Calendar View',
        meta: 'Study schedule and upcoming exams',
        onSelect: () => onNavigate('calendar'),
      },
      {
        id: 'act_assistant',
        kind: 'action',
        title: 'Open AI Assistant',
        meta: 'Study help using your Gemini API key',
        onSelect: () => onNavigate('assistant'),
      },
    ];

    if (!q) {
      out.push(...quickActions);
    }

    const matches = (text: string) => !q || text.toLowerCase().includes(q);

    // Subjects
    for (const s of workspace.subjects) {
      const hay = `${s.name} ${s.examBoard || ''}`;
      if (matches(hay)) {
        out.push({
          id: `subj_${s.id}`,
          kind: 'subject',
          title: s.name,
          meta: s.examBoard ? `Subject · ${s.examBoard}` : 'Subject workspace',
          onSelect: () => onNavigate('subjects', { subjectId: s.id }),
        });
      }
    }

    // Unified Library items (Notes, Flashcard decks, MCQ decks)
    const cachedMcq = readCachedCloudDecks() || [];
    const libraryItems = buildContentLibraryItems(workspace, cachedMcq);
    for (const item of libraryItems) {
      const hay = `${item.title} ${item.subjectName} ${item.topicName || ''} ${item.folderPath || ''}`;
      if (!matches(hay)) continue;
      if (item.type === 'note') {
        out.push({
          id: item.id,
          kind: 'note',
          title: item.title,
          meta: ['Note', item.subjectName, item.folderPath].filter(Boolean).join(' · '),
          onSelect: () =>
            onNavigate('notes', {
              subjectId: item.subjectId || undefined,
              topicId: item.noteTopicId,
            }),
        });
      } else if (item.type === 'flashcards') {
        out.push({
          id: item.id,
          kind: 'flashcards',
          title: item.title,
          meta: `${item.itemCount} cards · ${item.subjectName}${item.dueCount > 0 ? ` · ${item.dueCount} due` : ''}`,
          onSelect: () =>
            onNavigate('practice', {
              subjectId: item.subjectId || undefined,
              topicId: item.topicId || undefined,
              practiceMode: 'flashcards',
            }),
        });
      } else {
        out.push({
          id: item.id,
          kind: 'mcq',
          title: item.title,
          meta: `${item.itemCount} MCQs · ${item.subjectName}`,
          onSelect: () =>
            onNavigate('practice', {
              subjectId: item.subjectId || undefined,
              practiceMode: 'library',
            }),
        });
      }
    }

    // Tasks
    if (q) {
      for (const t of workspace.todos) {
        if (!t.done && matches(t.title)) {
          const subjName = t.subjectId
            ? workspace.subjects.find((s) => s.id === t.subjectId)?.name
            : '';
          out.push({
            id: `todo_${t.id}`,
            kind: 'task',
            title: t.title,
            meta: ['Task', subjName, t.dueDate ? `Due ${t.dueDate}` : ''].filter(Boolean).join(' · '),
            onSelect: () => onNavigate('planner', { plannerTab: 'todo' }),
          });
        }
      }
      for (const act of quickActions) {
        if (matches(`${act.title} ${act.meta}`)) {
          out.push(act);
        }
      }
    }

    return out.slice(0, 18);
  }, [open, query, workspace, onNavigate, onOpenImport]);

  useEffect(() => {
    setActiveIdx(0);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIdx((i) => (results.length === 0 ? 0 : (i + 1) % results.length));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIdx((i) => (results.length === 0 ? 0 : (i - 1 + results.length) % results.length));
      } else if (e.key === 'Enter' && results[activeIdx]) {
        e.preventDefault();
        results[activeIdx].onSelect();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, results, activeIdx, onClose]);

  if (!open) return null;

  const renderIcon = (kind: SearchResultItem['kind']) => {
    switch (kind) {
      case 'subject':
        return <BookMarked className="h-4 w-4 text-[var(--e3)]" aria-hidden="true" />;
      case 'note':
        return <BookOpen className="h-4 w-4 text-[var(--e3)]" aria-hidden="true" />;
      case 'flashcards':
        return <Layers className="h-4 w-4 text-[var(--ok)]" aria-hidden="true" />;
      case 'mcq':
        return <ListChecks className="h-4 w-4 text-[var(--e2)]" aria-hidden="true" />;
      case 'task':
        return <CheckSquare className="h-4 w-4 text-[var(--mute)]" aria-hidden="true" />;
      default:
        return <ArrowRight className="h-4 w-4 text-[var(--mute)]" aria-hidden="true" />;
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/45 px-4 pt-[10vh] backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-label="Quick search"
    >
      <div className="sd-card w-full max-w-xl overflow-hidden shadow-2xl">
        <div className="flex items-center gap-2.5 border-b border-[var(--line)] px-4 py-3">
          <Search className="h-4 w-4 shrink-0 text-[var(--mute)]" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search subjects, notes, flashcards, MCQs, or tasks..."
            className="w-full bg-transparent text-sm text-[var(--ink)] placeholder:text-[var(--mute)] focus:outline-none"
          />
          <button
            type="button"
            onClick={onClose}
            aria-label="Close search"
            className="sd-btn h-7 w-7 shrink-0 p-0"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>

        <div className="max-h-[60vh] overflow-y-auto py-2">
          {results.length === 0 ? (
            <div className="px-4 py-10 text-center text-xs text-[var(--mute)]">
              No matching subjects, notes, decks, or tasks found.
            </div>
          ) : (
            results.map((item, idx) => (
              <button
                key={item.id}
                type="button"
                onMouseEnter={() => setActiveIdx(idx)}
                onClick={() => {
                  item.onSelect();
                  onClose();
                }}
                className={`flex w-full cursor-pointer items-center gap-3 px-4 py-2.5 text-left transition-colors ${
                  idx === activeIdx
                    ? 'bg-[color-mix(in_srgb,var(--e3)_10%,transparent)]'
                    : 'hover:bg-[var(--bg)]'
                }`}
              >
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--bg)]">
                  {renderIcon(item.kind)}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium text-[var(--ink)]">{item.title}</div>
                  <div className="truncate text-xs text-[var(--mute)]">{item.meta}</div>
                </div>
                {idx === activeIdx && (
                  <span className="shrink-0 text-[11px] font-medium text-[var(--mute)]">Enter</span>
                )}
              </button>
            ))
          )}
        </div>

        <div className="flex items-center justify-between border-t border-[var(--line)] bg-[var(--bg)] px-4 py-2 text-[11px] text-[var(--mute)]">
          <span>Use ↑ ↓ to navigate · Enter to open</span>
          <span>Esc to close</span>
        </div>
      </div>
    </div>
  );
}
