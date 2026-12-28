import { useMemo, useState } from 'react';
import {
  BookOpen,
  Calendar,
  Eye,
  Layers,
  ListTree,
  Play,
  Presentation,
  RotateCcw,
  Tag,
  X,
} from 'lucide-react';
import { NoteBlockV2, StudySubject, StudyTopic } from '../../types';
import { extractPlainTextFromNote } from '../../lib/noteSchema';

export type RightPanelTab = 'outline' | 'info' | 'study';

interface NotesContextualPanelProps {
  subject: StudySubject | null;
  topic: StudyTopic | null;
  subjects: StudySubject[];
  allTopics: StudyTopic[];
  blocks: NoteBlockV2[];
  activeHeadingId: string | null;
  linkedCardsCount: number;
  linkedDecksCount: number;
  isHistorySubject: boolean;
  recallMode: 'off' | 'answers' | 'terms';
  onRecallModeChange: (mode: 'off' | 'answers' | 'terms') => void;
  onJumpToHeading: (blockId: string) => void;
  onChangeTags: (tags: string[]) => void;
  onMoveNote: (newParentTopicId: string | null, newSubjectId: string) => void;
  onRestoreBackup: () => void;
  onStudyFlashcards: () => void;
  onOpenLinkDecks: () => void;
  onMakeFlashcardsFromTerms: () => void;
  onOpenPresentMode: () => void;
  onOpenTimeline?: () => void;
  onClose?: () => void;
}

function formatDateQuiet(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

export function NotesContextualPanel({
  subject,
  topic,
  subjects,
  allTopics,
  blocks,
  activeHeadingId,
  linkedCardsCount,
  linkedDecksCount,
  isHistorySubject,
  recallMode,
  onRecallModeChange,
  onJumpToHeading,
  onChangeTags,
  onMoveNote,
  onRestoreBackup,
  onStudyFlashcards,
  onOpenLinkDecks,
  onMakeFlashcardsFromTerms,
  onOpenPresentMode,
  onOpenTimeline,
  onClose,
}: NotesContextualPanelProps) {
  const [tab, setTab] = useState<RightPanelTab>('outline');
  const [tagDraft, setTagDraft] = useState('');

  const headings = useMemo(() => {
    return blocks
      .filter((b): b is Extract<NoteBlockV2, { type: 'heading' }> => b.type === 'heading' && Boolean(b.text.trim()))
      .map((b) => ({ id: b.id, text: b.text.trim(), level: b.level }));
  }, [blocks]);

  const wordCount = useMemo(() => {
    if (!topic) return 0;
    const text = extractPlainTextFromNote(topic.notes);
    return text ? text.split(/\s+/).filter(Boolean).length : 0;
  }, [topic]);

  const readMins = Math.max(1, Math.round(wordCount / 220));

  const parentCandidates = useMemo(() => {
    if (!topic) return [];
    return allTopics.filter((t) => t.subjectId === topic.subjectId && t.id !== topic.id && !t.taskOnly);
  }, [allTopics, topic]);

  const currentParentId = topic
    ? topic.noteParentTopicId !== undefined
      ? topic.noteParentTopicId
      : topic.parentTopicId || ''
    : '';

  return (
    <aside
      aria-label="Document tools"
      className="flex h-full w-full flex-col bg-[color-mix(in_srgb,var(--ink)_2%,var(--bg))] text-[var(--ink)]"
    >
      {/* Tab switcher */}
      <div className="flex items-center justify-between border-b border-[var(--line)] px-3 py-2">
        <div className="flex items-center gap-0.5" role="tablist" aria-label="Panel view">
          {(
            [
              { id: 'outline', label: 'Outline' },
              { id: 'info', label: 'Info' },
              { id: 'study', label: 'Study' },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              onClick={() => setTab(t.id)}
              className={`cursor-pointer rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                tab === t.id
                  ? 'bg-[var(--card)] text-[var(--ink)] shadow-xs'
                  : 'text-[var(--mute)] hover:text-[var(--ink)]'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Hide panel"
            className="rounded p-1 text-[var(--mute)] hover:bg-[var(--card)] hover:text-[var(--ink)]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {/* Tab Body */}
      <div className="flex-1 overflow-y-auto p-3.5">
        {!topic ? (
          <p className="text-xs text-[var(--mute)]">Select a note to see its outline and details.</p>
        ) : tab === 'outline' ? (
          <div className="space-y-1">
            <div className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold text-[var(--mute)]">
              <ListTree className="h-3.5 w-3.5" />
              <span>Document outline</span>
            </div>
            {headings.length === 0 ? (
              <p className="text-xs leading-relaxed text-[var(--mute)]">
                Add Heading 1, 2, or 3 blocks to build an interactive table of contents.
              </p>
            ) : (
              headings.map((h) => {
                const isActive = h.id === activeHeadingId;
                return (
                  <button
                    key={h.id}
                    type="button"
                    onClick={() => onJumpToHeading(h.id)}
                    className={`block w-full cursor-pointer truncate rounded-md py-1.5 pr-2 text-left text-xs transition-colors ${
                      isActive
                        ? 'bg-[color-mix(in_srgb,var(--brand)_10%,var(--card))] font-semibold text-[var(--brand)]'
                        : 'text-[var(--ink)]/80 hover:bg-[color-mix(in_srgb,var(--ink)_4%,transparent)] hover:text-[var(--ink)]'
                    }`}
                    style={{ paddingLeft: `${8 + (h.level - 1) * 12}px` }}
                    title={h.text}
                  >
                    {h.text}
                  </button>
                );
              })
            )}
          </div>
        ) : tab === 'info' ? (
          <div className="space-y-4 text-xs">
            <div className="space-y-2">
              <label className="block space-y-1">
                <span className="text-[11px] font-semibold text-[var(--mute)]">Subject</span>
                <select
                  value={topic.subjectId}
                  onChange={(e) => onMoveNote(null, e.target.value)}
                  className="sd-input w-full py-1.5 text-xs"
                >
                  {subjects.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block space-y-1">
                <span className="text-[11px] font-semibold text-[var(--mute)]">Parent topic / folder</span>
                <select
                  value={currentParentId}
                  onChange={(e) => onMoveNote(e.target.value || null, topic.subjectId)}
                  className="sd-input w-full py-1.5 text-xs"
                >
                  <option value="">Top level in {subject?.name || 'Subject'}</option>
                  {parentCandidates.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="space-y-1.5 border-t border-[var(--line)] pt-3">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--mute)]">
                <Tag className="h-3 w-3" />
                <span>Tags</span>
              </div>
              <div className="flex flex-wrap gap-x-2 gap-y-1 text-xs text-[var(--ink)]">
                {(topic.tags || []).map((tg) => (
                  <span key={tg} className="inline-flex items-center gap-1">
                    <span>#{tg}</span>
                    <button
                      type="button"
                      aria-label={`Remove tag ${tg}`}
                      onClick={() => onChangeTags((topic.tags || []).filter((x) => x !== tg))}
                      className="cursor-pointer text-[var(--mute)] hover:text-[var(--bad)]"
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
              <input
                type="text"
                value={tagDraft}
                onChange={(e) => setTagDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && tagDraft.trim()) {
                    e.preventDefault();
                    const clean = tagDraft.trim().replace(/^#/, '');
                    if (clean && !(topic.tags || []).includes(clean)) {
                      onChangeTags([...(topic.tags || []), clean]);
                    }
                    setTagDraft('');
                  }
                }}
                placeholder="Add tag & press Enter…"
                className="sd-input w-full py-1 text-xs"
              />
            </div>

            <dl className="space-y-2 border-t border-[var(--line)] pt-3">
              <div className="flex justify-between">
                <dt className="text-[var(--mute)]">Words</dt>
                <dd className="font-mono-num text-[var(--ink)]">{wordCount.toLocaleString()}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-[var(--mute)]">Read time</dt>
                <dd className="font-mono-num text-[var(--ink)]">{readMins} min</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-[var(--mute)]">Created</dt>
                <dd className="text-[var(--ink)]">{formatDateQuiet(topic.createdAt)}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-[var(--mute)]">Modified</dt>
                <dd className="text-[var(--ink)]">{formatDateQuiet(topic.notes?.updatedAt)}</dd>
              </div>
              {topic.notes?.sourceMeta?.sourceLabel && (
                <div className="space-y-0.5 pt-1">
                  <dt className="text-[var(--mute)]">Imported from</dt>
                  <dd className="truncate font-medium text-[var(--ink)]" title={topic.notes.sourceMeta.sourceLabel}>
                    {topic.notes.sourceMeta.sourceLabel}
                  </dd>
                </div>
              )}
            </dl>

            {topic.notes?.originalBackup && (
              <div className="space-y-2 border-t border-[var(--line)] pt-3">
                <div className="text-[11px] font-semibold text-[var(--mute)]">Recovery backup</div>
                <p className="text-[11px] leading-relaxed text-[var(--mute)]">
                  Original snapshot saved {formatDateQuiet(topic.notes.originalBackup.savedAt)}
                  {topic.notes.originalBackup.externalBackupId ? ' (full lossless backup stored)' : ''}.
                </p>
                <button
                  type="button"
                  onClick={onRestoreBackup}
                  className="sd-btn w-full justify-center py-1.5 text-xs"
                >
                  <RotateCcw className="h-3.5 w-3.5 text-[var(--brand)]" />
                  <span>Restore Original</span>
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-3 text-xs">
            <div className="space-y-1.5">
              <div className="text-[11px] font-semibold text-[var(--mute)]">Flashcards &amp; practice</div>
              <button
                type="button"
                disabled={linkedCardsCount === 0}
                onClick={onStudyFlashcards}
                className="sd-btn-pri w-full justify-between px-3 py-2 text-xs disabled:opacity-45"
              >
                <span className="flex items-center gap-2">
                  <Play className="h-3.5 w-3.5" />
                  <span>Study Flashcards</span>
                </span>
                <span className="font-mono-num">{linkedCardsCount}</span>
              </button>
              <button
                type="button"
                onClick={onOpenLinkDecks}
                className="sd-btn w-full justify-between px-3 py-2 text-xs"
              >
                <span className="flex items-center gap-2">
                  <Layers className="h-3.5 w-3.5 text-[var(--mute)]" />
                  <span>Link Flashcard Decks</span>
                </span>
                {linkedDecksCount > 0 && (
                  <span className="font-mono-num text-[var(--mute)]">{linkedDecksCount}</span>
                )}
              </button>
              {(topic.notes?.keyTerms?.length || 0) > 0 && (
                <button
                  type="button"
                  onClick={onMakeFlashcardsFromTerms}
                  className="sd-btn w-full justify-start gap-2 px-3 py-2 text-xs"
                >
                  <BookOpen className="h-3.5 w-3.5 text-[var(--brand)]" />
                  <span>Create Cards from Key Terms ({topic.notes.keyTerms.length})</span>
                </button>
              )}
            </div>

            <div className="space-y-1.5 border-t border-[var(--line)] pt-3">
              <div className="text-[11px] font-semibold text-[var(--mute)]">Reading aids</div>
              <button
                type="button"
                onClick={onOpenPresentMode}
                className="sd-btn w-full justify-start gap-2 px-3 py-2 text-xs"
              >
                <Presentation className="h-3.5 w-3.5 text-[var(--mute)]" />
                <span>Present as Slides</span>
              </button>
              {isHistorySubject && onOpenTimeline && (
                <button
                  type="button"
                  onClick={onOpenTimeline}
                  className="sd-btn w-full justify-start gap-2 px-3 py-2 text-xs"
                >
                  <Calendar className="h-3.5 w-3.5 text-[var(--mute)]" />
                  <span>History Timeline ({topic.timelineEvents?.length || 0})</span>
                </button>
              )}
              <div className="space-y-1 pt-1">
                <div className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--mute)]">
                  <Eye className="h-3 w-3" />
                  <span>Recall blur</span>
                </div>
                <div className="grid grid-cols-3 gap-1 rounded-lg bg-[var(--card)] p-0.5 border border-[var(--line)]">
                  {(['off', 'answers', 'terms'] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => onRecallModeChange(m)}
                      className={`cursor-pointer rounded py-1 text-[11px] font-medium capitalize transition-colors ${
                        recallMode === m
                          ? 'bg-[var(--brand)] text-white'
                          : 'text-[var(--mute)] hover:text-[var(--ink)]'
                      }`}
                    >
                      {m}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}
