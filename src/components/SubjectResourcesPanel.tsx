import { useEffect, useMemo, useState } from 'react';
import { ArrowRight, BookOpen, Layers, ListChecks, Plus } from 'lucide-react';
import { AppNavigateFn } from '../app/navigation';
import { buildContentLibraryItems, LibraryItemType } from '../lib/contentLibrary';
import { readCachedCloudDecks } from '../lib/liveQuizCloud';
import { fetchMcqDecksApi } from '../lib/mcqDeckApi';
import { QuizDeckSummary, StudySubject, WorkspaceData } from '../types';

interface SubjectResourcesPanelProps {
  workspace: WorkspaceData;
  subject: StudySubject;
  onOpenSubjectNotes: (subjectId: string, topicId?: string) => void;
  onOpenSubjectCards: (subjectId: string) => void;
  onOpenTopicCards?: (subjectId: string, topicId: string) => void;
  onNavigate: AppNavigateFn;
}

export function SubjectResourcesPanel({
  workspace,
  subject,
  onOpenSubjectNotes,
  onOpenSubjectCards,
  onOpenTopicCards,
  onNavigate,
}: SubjectResourcesPanelProps) {
  const [mcqDecks, setMcqDecks] = useState<QuizDeckSummary[]>(() => readCachedCloudDecks() || []);
  const [filter, setFilter] = useState<'all' | LibraryItemType>('all');

  useEffect(() => {
    let active = true;
    fetchMcqDecksApi()
      .then((res) => {
        if (active) setMcqDecks(res.decks);
      })
      .catch(() => {
        // keep cached decks
      });
    const onUpdated = () => {
      fetchMcqDecksApi()
        .then((res) => {
          if (active) setMcqDecks(res.decks);
        })
        .catch(() => undefined);
    };
    window.addEventListener('studyweb:mcq-decks-updated', onUpdated);
    return () => {
      active = false;
      window.removeEventListener('studyweb:mcq-decks-updated', onUpdated);
    };
  }, []);

  const subjectItems = useMemo(
    () =>
      buildContentLibraryItems(workspace, mcqDecks).filter(
        (item) => item.subjectId === subject.id
      ),
    [workspace, mcqDecks, subject.id]
  );

  const visibleItems = useMemo(
    () => (filter === 'all' ? subjectItems : subjectItems.filter((i) => i.type === filter)),
    [subjectItems, filter]
  );

  const counts = useMemo(() => {
    let notes = 0;
    let cards = 0;
    let mcqs = 0;
    for (const item of subjectItems) {
      if (item.type === 'note') notes += 1;
      else if (item.type === 'flashcards') cards += 1;
      else mcqs += 1;
    }
    return { notes, cards, mcqs };
  }, [subjectItems]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="sd-seg" role="tablist" aria-label="Subject resource type">
          {(
            [
              ['all', `All (${subjectItems.length})`],
              ['note', `Notes (${counts.notes})`],
              ['flashcards', `Flashcards (${counts.cards})`],
              ['mcq', `MCQs (${counts.mcqs})`],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={filter === id}
              aria-pressed={filter === id}
              onClick={() => setFilter(id)}
              className="sd-seg-btn px-2.5 py-1 text-xs whitespace-nowrap"
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onOpenSubjectNotes(subject.id)}
            className="sd-btn h-8 px-3 text-xs whitespace-nowrap"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Open Notes</span>
          </button>
          <button
            type="button"
            onClick={() => onOpenSubjectCards(subject.id)}
            className="sd-btn-pri h-8 px-3 text-xs whitespace-nowrap"
          >
            <span>Practice Subject</span>
            <ArrowRight className="h-3 w-3" aria-hidden="true" />
          </button>
        </div>
      </div>

      {visibleItems.length === 0 ? (
        <div className="rounded-xl border border-[var(--line)] bg-[var(--bg)] px-6 py-10 text-center">
          <p className="text-sm font-semibold text-[var(--ink)]">
            No {filter === 'all' ? 'resources' : filter === 'note' ? 'notes' : filter === 'flashcards' ? 'flashcard decks' : 'MCQ decks'} linked to {subject.name} yet
          </p>
          <p className="mt-1 text-xs text-[var(--mute)]">
            Open Notes Studio to write notes, or browse All Resources to move existing decks here.
          </p>
          <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              onClick={() => onOpenSubjectNotes(subject.id)}
              className="sd-btn-pri h-8 px-3.5 text-xs"
            >
              Open Notes Studio
            </button>
            <button
              type="button"
              onClick={() => onNavigate('library')}
              className="sd-btn h-8 px-3.5 text-xs"
            >
              Browse All Resources
            </button>
          </div>
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border border-[var(--line)] bg-[var(--card)] divide-y divide-[var(--line)]">
          {visibleItems.map((item) => {
            const handleOpen = () => {
              if (item.type === 'note') {
                onOpenSubjectNotes(subject.id, item.noteTopicId);
              } else if (item.type === 'flashcards') {
                if (item.topicId && onOpenTopicCards) {
                  onOpenTopicCards(subject.id, item.topicId);
                } else {
                  onOpenSubjectCards(subject.id);
                }
              } else {
                onNavigate('practice', { subjectId: subject.id, practiceMode: 'library' });
              }
            };

            return (
              <div
                key={item.id}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 transition-colors hover:bg-[color-mix(in_srgb,var(--bg)_65%,var(--card))]"
              >
                <button
                  type="button"
                  onClick={handleOpen}
                  className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-left"
                >
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--bg)]">
                    {item.type === 'note' ? (
                      <BookOpen className="h-4 w-4 text-[var(--e3)]" aria-hidden="true" />
                    ) : item.type === 'flashcards' ? (
                      <Layers className="h-4 w-4 text-[var(--ok)]" aria-hidden="true" />
                    ) : (
                      <ListChecks className="h-4 w-4 text-[var(--e2)]" aria-hidden="true" />
                    )}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-semibold text-[var(--ink)]">
                      {item.title}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-[var(--mute)] tabular-nums">
                      <span>
                        {item.type === 'note'
                          ? 'Note'
                          : item.type === 'flashcards'
                          ? `${item.itemCount} cards`
                          : `${item.itemCount} MCQs`}
                      </span>
                      {item.folderPath && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="truncate">{item.folderPath}</span>
                        </>
                      )}
                      {item.type === 'flashcards' && item.dueCount > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-semibold text-[var(--e3)]">
                            {item.dueCount} due
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                </button>
                <button
                  type="button"
                  onClick={handleOpen}
                  className="sd-btn h-8 shrink-0 px-3 text-xs whitespace-nowrap"
                >
                  <span>{item.type === 'note' ? 'Open' : 'Study'}</span>
                  <ArrowRight className="h-3 w-3" aria-hidden="true" />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
