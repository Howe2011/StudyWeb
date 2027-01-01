import { useMemo, useState } from 'react';
import {
  BookOpen,
  Brain,
  Calendar,
  ChevronDown,
  ChevronRight,
  Eye,
  History,
  Keyboard,
  Layers,
  ListTree,
  Maximize2,
  Minimize2,
  Play,
  Presentation,
  RotateCcw,
  Sparkles,
  Tag,
  X,
} from 'lucide-react';
import { NoteBlockV2, NoteFolder, StudySubject, StudyTopic } from '../../types';
import { getFolderBreadcrumbLabel } from '../../lib/notesExplorer';
import { extractPlainTextFromNote } from '../../lib/noteSchema';
import { formatShortcut } from '../../lib/platformShortcuts';

export type RightPanelTab = 'outline' | 'info' | 'study';

interface NotesContextualPanelProps {
  subject: StudySubject | null;
  topic: StudyTopic | null;
  subjects: StudySubject[];
  folders: NoteFolder[];
  blocks: NoteBlockV2[];
  activeHeadingId: string | null;
  linkedCardsCount: number;
  linkedDecksCount: number;
  linkedPracticeDecksCount?: number;
  isHistorySubject: boolean;
  recallMode: 'off' | 'answers' | 'terms';
  focusMode?: boolean;
  onRecallModeChange: (mode: 'off' | 'answers' | 'terms') => void;
  onToggleFocusMode?: () => void;
  onOpenShortcuts?: () => void;
  onJumpToHeading: (blockId: string) => void;
  onChangeTags: (tags: string[]) => void;
  onMoveNote: (newFolderId: string | null, newSubjectId: string) => void;
  onRevertSnapshot?: (snapshotId: string) => void;
  onRestoreBackup: () => void;
  onStudyFlashcards: () => void;
  onOpenLinkDecks: () => void;
  onMakeFlashcardsFromTerms: () => void;
  onOpenLinkedPractice?: () => void;
  onAskAiAboutNote?: () => void;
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

function formatTimeQuiet(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString(undefined, {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function CollapsibleSection({
  title,
  icon: Icon,
  defaultOpen = true,
  badge,
  children,
}: {
  title: string;
  icon?: typeof Tag;
  defaultOpen?: boolean;
  badge?: string | number;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="border-t border-[var(--line)] pt-2.5 first:border-t-0 first:pt-0">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full cursor-pointer items-center justify-between py-1 text-left text-[11px] font-semibold tracking-wide text-[var(--mute)] transition-colors hover:text-[var(--ink)]"
      >
        <span className="flex items-center gap-1.5">
          {open ? (
            <ChevronDown className="h-3 w-3 shrink-0" />
          ) : (
            <ChevronRight className="h-3 w-3 shrink-0" />
          )}
          {Icon && <Icon className="h-3 w-3 shrink-0" />}
          <span>{title}</span>
        </span>
        {badge !== undefined && (
          <span className="font-mono-num text-[10.5px] font-normal text-[var(--mute)]">
            {badge}
          </span>
        )}
      </button>
      {open && <div className="mt-2">{children}</div>}
    </div>
  );
}

export function NotesContextualPanel({
  subject,
  topic,
  subjects,
  folders,
  blocks,
  activeHeadingId,
  linkedCardsCount,
  linkedDecksCount,
  linkedPracticeDecksCount = 0,
  isHistorySubject,
  recallMode,
  focusMode = false,
  onRecallModeChange,
  onToggleFocusMode,
  onOpenShortcuts,
  onJumpToHeading,
  onChangeTags,
  onMoveNote,
  onRevertSnapshot,
  onRestoreBackup,
  onStudyFlashcards,
  onOpenLinkDecks,
  onMakeFlashcardsFromTerms,
  onOpenLinkedPractice,
  onAskAiAboutNote,
  onOpenPresentMode,
  onOpenTimeline,
  onClose,
}: NotesContextualPanelProps) {
  const [tab, setTab] = useState<RightPanelTab>('outline');
  const [tagDraft, setTagDraft] = useState('');

  const shortcutsHint = useMemo(() => formatShortcut('/'), []);

  const headings = useMemo(() => {
    return blocks
      .filter(
        (b): b is Extract<NoteBlockV2, { type: 'heading' }> =>
          b.type === 'heading' && Boolean(b.text.trim())
      )
      .map((b) => ({ id: b.id, text: b.text.trim(), level: b.level }));
  }, [blocks]);

  const wordCount = useMemo(() => {
    if (!topic) return 0;
    const text = extractPlainTextFromNote(topic.notes);
    return text ? text.split(/\s+/).filter(Boolean).length : 0;
  }, [topic]);

  const blockCount = blocks.length;
  const readMins = Math.max(1, Math.round(wordCount / 220));
  const snapshots = topic?.notes?.transformSnapshots || [];

  const folderCandidates = useMemo(() => {
    if (!topic) return [];
    return folders
      .filter((f) => f.subjectId === topic.subjectId)
      .map((f) => ({
        id: f.id,
        label: getFolderBreadcrumbLabel(f.id, folders) || f.name,
      }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [folders, topic]);

  const currentFolderId = topic?.noteFolderId || '';

  return (
    <aside
      aria-label="Document tools"
      className="flex h-full w-full flex-col bg-[color-mix(in_srgb,var(--ink)_1.8%,var(--bg))] text-[var(--ink)]"
    >
      {/* Tab switcher */}
      <div className="flex items-center justify-between border-b border-[var(--line)] px-2.5 py-2">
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
                  ? 'bg-[var(--card)] text-[var(--ink)] shadow-2xs ring-1 ring-[var(--line)]'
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
            className="cursor-pointer rounded p-1 text-[var(--mute)] transition-colors hover:bg-[var(--card)] hover:text-[var(--ink)]"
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
            <div className="mb-2 flex items-center justify-between text-[11px] font-semibold tracking-wide text-[var(--mute)]">
              <span className="flex items-center gap-1.5">
                <ListTree className="h-3.5 w-3.5" />
                <span>Document outline</span>
              </span>
              {headings.length > 0 && (
                <span className="font-mono-num font-normal">{headings.length}</span>
              )}
            </div>
            {headings.length === 0 ? (
              <p className="text-xs leading-relaxed text-[var(--mute)]">
                Add Heading 1, 2, or 3 blocks to build a live table of contents.
              </p>
            ) : (
              headings.map((h) => {
                const isActive = h.id === activeHeadingId;
                return (
                  <button
                    key={h.id}
                    type="button"
                    onClick={() => onJumpToHeading(h.id)}
                    className={`relative block w-full cursor-pointer truncate rounded-md py-1.5 pr-2 text-left text-xs transition-colors ${
                      isActive
                        ? 'bg-[color-mix(in_srgb,var(--e3)_10%,var(--card))] font-semibold text-[var(--e3)]'
                        : 'text-[var(--ink)]/80 hover:bg-[color-mix(in_srgb,var(--ink)_4.5%,transparent)] hover:text-[var(--ink)]'
                    }`}
                    style={{ paddingLeft: `${8 + (h.level - 1) * 12}px` }}
                    title={h.text}
                  >
                    {isActive && (
                      <span
                        className="absolute left-0 top-1.5 bottom-1.5 w-[2px] rounded-full bg-[var(--e3)]"
                        aria-hidden="true"
                      />
                    )}
                    {h.text}
                  </button>
                );
              })
            )}
          </div>
        ) : tab === 'info' ? (
          <div className="space-y-3 text-xs">
            <CollapsibleSection title="Organisation" defaultOpen>
              <div className="space-y-2.5">
                <label className="block space-y-1">
                  <span className="text-[11px] text-[var(--mute)]">Subject</span>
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
                  <span className="text-[11px] text-[var(--mute)]">Folder</span>
                  <select
                    value={currentFolderId}
                    onChange={(e) => onMoveNote(e.target.value || null, topic.subjectId)}
                    className="sd-input w-full py-1.5 text-xs"
                  >
                    <option value="">Root ({subject?.name || 'Subject'})</option>
                    {folderCandidates.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            </CollapsibleSection>

            <CollapsibleSection
              title="Tags"
              icon={Tag}
              defaultOpen
              badge={topic.tags?.length || undefined}
            >
              <div className="space-y-2">
                {(topic.tags || []).length > 0 && (
                  <div className="flex flex-wrap gap-x-2.5 gap-y-1 text-xs text-[var(--ink)]">
                    {(topic.tags || []).map((tg) => (
                      <span key={tg} className="inline-flex items-center gap-1">
                        <span className="text-[var(--mute)]">#</span>
                        <span>{tg}</span>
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
                )}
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
            </CollapsibleSection>

            <CollapsibleSection title="Details" defaultOpen>
              <dl className="space-y-2">
                <div className="flex justify-between">
                  <dt className="text-[var(--mute)]">Words</dt>
                  <dd className="font-mono-num text-[var(--ink)]">{wordCount.toLocaleString()}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-[var(--mute)]">Blocks</dt>
                  <dd className="font-mono-num text-[var(--ink)]">{blockCount}</dd>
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
                {topic.specCode && (
                  <div className="flex justify-between gap-2">
                    <dt className="text-[var(--mute)]">Spec link</dt>
                    <dd className="truncate font-mono text-[11px] text-[var(--ink)]">{topic.specCode}</dd>
                  </div>
                )}
                {topic.notes?.sourceMeta?.sourceLabel && (
                  <div className="space-y-0.5 pt-1">
                    <dt className="text-[var(--mute)]">Imported from</dt>
                    <dd
                      className="truncate font-medium text-[var(--ink)]"
                      title={topic.notes.sourceMeta.sourceLabel}
                    >
                      {topic.notes.sourceMeta.sourceLabel}
                    </dd>
                  </div>
                )}
              </dl>
            </CollapsibleSection>

            <CollapsibleSection
              title="Version history & backups"
              icon={History}
              defaultOpen={snapshots.length > 0 || Boolean(topic.notes?.originalBackup)}
              badge={snapshots.length > 0 ? snapshots.length : undefined}
            >
              <div className="space-y-2.5">
                {snapshots.length > 0 && (
                  <div className="space-y-1.5">
                    {snapshots.slice(0, 6).map((snap) => (
                      <div
                        key={snap.id}
                        className="flex items-center justify-between gap-2 rounded-md border border-[var(--line)] bg-[var(--card)] px-2 py-1.5"
                      >
                        <div className="min-w-0">
                          <div className="truncate font-medium text-[var(--ink)]">
                            {snap.label || `Before ${snap.level}`}
                          </div>
                          <div className="text-[10.5px] text-[var(--mute)]">
                            {formatTimeQuiet(snap.createdAt)}
                          </div>
                        </div>
                        {onRevertSnapshot && (
                          <button
                            type="button"
                            onClick={() => onRevertSnapshot(snap.id)}
                            className="shrink-0 cursor-pointer rounded px-1.5 py-0.5 text-[11px] font-medium text-[var(--e3)] transition-colors hover:bg-[color-mix(in_srgb,var(--e3)_10%,transparent)]"
                          >
                            Revert
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {topic.notes?.originalBackup ? (
                  <div className="space-y-1.5">
                    <p className="text-[11px] leading-relaxed text-[var(--mute)]">
                      Original snapshot saved {formatDateQuiet(topic.notes.originalBackup.savedAt)}
                      {topic.notes.originalBackup.externalBackupId
                        ? ' (full lossless backup stored)'
                        : ''}
                      .
                    </p>
                    <button
                      type="button"
                      onClick={onRestoreBackup}
                      className="sd-btn w-full justify-center py-1.5 text-xs"
                    >
                      <RotateCcw className="h-3.5 w-3.5 text-[var(--e3)]" />
                      <span>Restore Original</span>
                    </button>
                  </div>
                ) : snapshots.length === 0 ? (
                  <p className="text-[11px] leading-relaxed text-[var(--mute)]">
                    Snapshots are saved automatically before restructuring or replacing a note.
                  </p>
                ) : null}
              </div>
            </CollapsibleSection>
          </div>
        ) : (
          <div className="space-y-3 text-xs">
            <CollapsibleSection title="Flashcards & practice" defaultOpen>
              <div className="space-y-1.5">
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
                {onOpenLinkedPractice && (
                  <button
                    type="button"
                    onClick={onOpenLinkedPractice}
                    className="sd-btn w-full justify-between px-3 py-2 text-xs"
                  >
                    <span className="flex items-center gap-2">
                      <Brain className="h-3.5 w-3.5 text-[var(--e3)]" />
                      <span>Open Practice &amp; MCQs</span>
                    </span>
                    {linkedPracticeDecksCount > 0 && (
                      <span className="font-mono-num text-[var(--mute)]">
                        {linkedPracticeDecksCount}
                      </span>
                    )}
                  </button>
                )}
                {(topic.notes?.keyTerms?.length || 0) > 0 && (
                  <button
                    type="button"
                    onClick={onMakeFlashcardsFromTerms}
                    className="sd-btn w-full justify-start gap-2 px-3 py-2 text-xs"
                  >
                    <BookOpen className="h-3.5 w-3.5 text-[var(--e3)]" />
                    <span>Create Cards from Key Terms ({topic.notes.keyTerms.length})</span>
                  </button>
                )}
                {onAskAiAboutNote && (
                  <button
                    type="button"
                    onClick={onAskAiAboutNote}
                    className="sd-btn w-full justify-start gap-2 px-3 py-2 text-xs"
                  >
                    <Sparkles className="h-3.5 w-3.5 text-[var(--e2)]" />
                    <span>Ask AI About This Note</span>
                  </button>
                )}
              </div>
            </CollapsibleSection>

            <CollapsibleSection title="Reading & focus" defaultOpen>
              <div className="space-y-1.5">
                <button
                  type="button"
                  onClick={onOpenPresentMode}
                  className="sd-btn w-full justify-start gap-2 px-3 py-2 text-xs"
                >
                  <Presentation className="h-3.5 w-3.5 text-[var(--mute)]" />
                  <span>Present as Slides</span>
                </button>
                {onToggleFocusMode && (
                  <button
                    type="button"
                    onClick={onToggleFocusMode}
                    className="sd-btn w-full justify-between px-3 py-2 text-xs"
                  >
                    <span className="flex items-center gap-2">
                      {focusMode ? (
                        <Minimize2 className="h-3.5 w-3.5 text-[var(--e3)]" />
                      ) : (
                        <Maximize2 className="h-3.5 w-3.5 text-[var(--mute)]" />
                      )}
                      <span>{focusMode ? 'Exit focus mode' : 'Focus mode'}</span>
                    </span>
                    <span className="font-mono text-[10px] text-[var(--mute)]">Esc</span>
                  </button>
                )}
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
                <div className="space-y-1 pt-1.5">
                  <div className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--mute)]">
                    <Eye className="h-3 w-3" />
                    <span>Recall blur</span>
                  </div>
                  <div className="grid grid-cols-3 gap-1 rounded-md border border-[var(--line)] bg-[var(--card)] p-0.5">
                    {(['off', 'answers', 'terms'] as const).map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => onRecallModeChange(m)}
                        className={`cursor-pointer rounded py-1 text-[11px] font-medium capitalize transition-colors ${
                          recallMode === m
                            ? 'bg-[var(--e3)] text-[var(--pri-ink)]'
                            : 'text-[var(--mute)] hover:text-[var(--ink)]'
                        }`}
                      >
                        {m}
                      </button>
                    ))}
                  </div>
                </div>
                {onOpenShortcuts && (
                  <button
                    type="button"
                    onClick={onOpenShortcuts}
                    className="sd-btn mt-1 w-full justify-between px-3 py-2 text-xs"
                  >
                    <span className="flex items-center gap-2">
                      <Keyboard className="h-3.5 w-3.5 text-[var(--mute)]" />
                      <span>Keyboard shortcuts</span>
                    </span>
                    <span className="font-mono text-[10px] text-[var(--mute)]">{shortcutsHint}</span>
                  </button>
                )}
              </div>
            </CollapsibleSection>
          </div>
        )}
      </div>
    </aside>
  );
}
