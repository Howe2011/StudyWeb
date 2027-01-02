import { useRef, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Check,
  CheckCircle2,
  CheckSquare,
  ChevronRight,
  Edit3,
  ExternalLink,
  Layers,
  ListChecks,
  Plus,
  Replace,
  Save,
  Square,
  Trash2,
} from 'lucide-react';
import { NoteBlockV2, NoteCalloutTone, StudyTopic, WorkspaceData } from '../../types';
import {
  AssistantArtifact,
  AssistantFlashcardsArtifact,
  AssistantMcqArtifact,
  AssistantNoteArtifact,
  makeAssistantId,
} from '../../lib/assistantStore';
import {
  appendNoteContent,
  buildNewNoteTopic,
  buildStudyFlashcards,
  deduplicateFlashcardsAgainstExisting,
  deduplicateMcqCardsAgainstExisting,
  replaceNoteContent,
} from '../../lib/studywebAssistantTools';
import { CloudQuizDeck, saveCloudDeck, updateCloudDeckFull } from '../../lib/liveQuizCloud';
import { AssistantMarkdown } from './AssistantMarkdown';

interface AssistantArtifactPreviewProps {
  artifact: AssistantArtifact;
  workspace: WorkspaceData;
  mcqDecks: CloudQuizDeck[];
  onChange: (next: AssistantArtifact) => void;
  onUpdateWorkspace: (updater: (prev: WorkspaceData) => WorkspaceData) => void;
  onMcqDecksChanged?: () => void;
}

export function AssistantArtifactPreview({
  artifact,
  workspace,
  mcqDecks,
  onChange,
  onUpdateWorkspace,
  onMcqDecksChanged,
}: AssistantArtifactPreviewProps) {
  if (artifact.type === 'note') {
    return (
      <NoteArtifactCard
        artifact={artifact}
        workspace={workspace}
        onChange={onChange}
        onUpdateWorkspace={onUpdateWorkspace}
      />
    );
  }
  if (artifact.type === 'flashcards') {
    return (
      <FlashcardsArtifactCard
        artifact={artifact}
        workspace={workspace}
        onChange={onChange}
        onUpdateWorkspace={onUpdateWorkspace}
      />
    );
  }
  return (
    <McqArtifactCard
      artifact={artifact}
      workspace={workspace}
      mcqDecks={mcqDecks}
      onChange={onChange}
      onMcqDecksChanged={onMcqDecksChanged}
    />
  );
}

function NoteArtifactCard({
  artifact,
  workspace,
  onChange,
  onUpdateWorkspace,
}: {
  artifact: AssistantNoteArtifact;
  workspace: WorkspaceData;
  onChange: (next: AssistantNoteArtifact) => void;
  onUpdateWorkspace: (updater: (prev: WorkspaceData) => WorkspaceData) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [confirmReplace, setConfirmReplace] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);

  const subjects = workspace.subjects || [];
  const selectedSubjectId = artifact.subjectId || subjects[0]?.id || '';
  const subjectTopics: StudyTopic[] = (workspace.topics || []).filter(
    (t) => !t.taskOnly && (!selectedSubjectId || t.subjectId === selectedSubjectId)
  );
  const targetTopic = subjectTopics.find((t) => t.id === artifact.targetTopicId) || null;
  const folders = (workspace.noteFolders || []).filter(
    (f) => !selectedSubjectId || f.subjectId === selectedSubjectId
  );

  const runSaveGuard = (fn: () => void) => {
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    try {
      fn();
    } finally {
      setTimeout(() => {
        savingRef.current = false;
        setSaving(false);
      }, 250);
    }
  };

  const handleSaveNew = () => {
    setSaveError(null);
    if (!selectedSubjectId) {
      setSaveError('Create a subject in StudyWeb first before saving a note.');
      return;
    }
    runSaveGuard(() => {
      const copyCount =
        artifact.saved?.action === 'created' ? (artifact.saved.copyCount ?? 1) + 1 : 1;
      const newTopic = buildNewNoteTopic({
        title: copyCount > 1 ? `${artifact.title} (copy ${copyCount})` : artifact.title,
        subjectId: selectedSubjectId,
        folderId: artifact.folderId,
        markdown: artifact.markdown,
        ...(artifact.blocks?.length ? { blocks: artifact.blocks } : {}),
      });
      onUpdateWorkspace((prev) => ({
        ...prev,
        topics: [...prev.topics, newTopic],
        updatedAt: new Date().toISOString(),
      }));
      onChange({
        ...artifact,
        subjectId: selectedSubjectId,
        saved: { action: 'created', topicId: newTopic.id, at: Date.now(), copyCount },
      });
    });
  };

  const handleAppend = () => {
    setSaveError(null);
    if (!targetTopic) {
      setSaveError('Choose an existing note to add to.');
      return;
    }
    runSaveGuard(() => {
      onUpdateWorkspace((prev) => ({
        ...prev,
        topics: prev.topics.map((t) =>
          t.id === targetTopic.id
            ? appendNoteContent(t, artifact.markdown, artifact.blocks)
            : t
        ),
        updatedAt: new Date().toISOString(),
      }));
      onChange({
        ...artifact,
        saved: { action: 'appended', topicId: targetTopic.id, at: Date.now() },
      });
    });
  };

  const handleReplace = () => {
    setSaveError(null);
    if (!targetTopic) {
      setSaveError('Choose an existing note to replace.');
      return;
    }
    runSaveGuard(() => {
      onUpdateWorkspace((prev) => ({
        ...prev,
        topics: prev.topics.map((t) =>
          t.id === targetTopic.id
            ? replaceNoteContent(t, artifact.markdown, artifact.blocks)
            : t
        ),
        updatedAt: new Date().toISOString(),
      }));
      setConfirmReplace(false);
      onChange({
        ...artifact,
        saved: { action: 'replaced', topicId: targetTopic.id, at: Date.now() },
      });
    });
  };

  const blockTypeSummary = artifact.blocks?.length
    ? Array.from(
        artifact.blocks.reduce((acc, b) => acc.set(b.type, (acc.get(b.type) || 0) + 1), new Map<string, number>())
      )
        .map(([k, v]) => `${v} ${k}${v === 1 ? '' : 's'}`)
        .join(' · ')
    : null;

  return (
    <div className="my-3 overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--card)]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[color-mix(in_srgb,var(--line)_72%,transparent)] px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <BookOpen className="h-4 w-4 shrink-0 text-[var(--e3)]" aria-hidden="true" />
          <span className="text-[11.5px] font-semibold uppercase tracking-wide text-[var(--mute)]">
            {artifact.blocks?.length ? 'Native note preview' : 'Note preview'}
          </span>
          <span className="truncate text-[13px] font-semibold text-[var(--ink)]">
            {artifact.title}
          </span>
        </div>
        <button
          type="button"
          onClick={() => setEditing((v) => !v)}
          className="inline-flex cursor-pointer items-center gap-1 rounded-lg px-2 py-1 text-[12px] text-[var(--mute)] hover:bg-[var(--bg)] hover:text-[var(--ink)]"
        >
          {editing ? <Check className="h-3.5 w-3.5" /> : <Edit3 className="h-3.5 w-3.5" />}
          <span>{editing ? 'Preview' : 'Edit before saving'}</span>
        </button>
      </div>

      <div className="p-4">
        {blockTypeSummary && (
          <div className="mb-2.5 text-[11px] font-medium text-[var(--mute)]">
            Native blocks: {blockTypeSummary}
          </div>
        )}
        {artifact.blockWarnings && artifact.blockWarnings.length > 0 && (
          <div className="mb-2.5 rounded-lg border border-[color-mix(in_srgb,#d97706_38%,var(--line))] bg-[color-mix(in_srgb,#d97706_8%,var(--bg))] px-2.5 py-1.5 text-[11.5px] text-[var(--ink)]">
            {artifact.blockWarnings[0]}
          </div>
        )}
        {editing ? (
          <div className="space-y-2.5">
            <input
              type="text"
              value={artifact.title}
              onChange={(e) => onChange({ ...artifact, title: e.target.value })}
              placeholder="Note title"
              className="w-full rounded-lg border border-[var(--line)] bg-[var(--bg)] px-3 py-1.5 text-[13.5px] font-semibold text-[var(--ink)] focus:border-[var(--e3)] focus:outline-none"
            />
            <textarea
              rows={8}
              value={artifact.markdown}
              onChange={(e) =>
                onChange({
                  ...artifact,
                  markdown: e.target.value,
                  // If the user edits the Markdown text directly, save their edited Markdown cleanly
                  blocks: undefined,
                })
              }
              className="w-full rounded-lg border border-[var(--line)] bg-[var(--bg)] px-3 py-2 font-mono text-[12.5px] leading-relaxed text-[var(--ink)] focus:border-[var(--e3)] focus:outline-none"
            />
          </div>
        ) : artifact.blocks && artifact.blocks.length > 0 ? (
          <div className="max-h-[340px] overflow-y-auto pr-1">
            <NativeNoteBlocksPreview blocks={artifact.blocks} />
          </div>
        ) : (
          <div className="max-h-[300px] overflow-y-auto pr-1">
            <AssistantMarkdown content={artifact.markdown} />
          </div>
        )}

        {/* Subject / folder / target note pickers */}
        <div className="mt-4 grid gap-2 border-t border-[color-mix(in_srgb,var(--line)_68%,transparent)] pt-3 sm:grid-cols-3">
          <select
            value={selectedSubjectId}
            onChange={(e) =>
              onChange({
                ...artifact,
                subjectId: e.target.value,
                folderId: '',
                targetTopicId: '',
              })
            }
            aria-label="Target subject"
            className="rounded-lg border border-[var(--line)] bg-[var(--bg)] px-2.5 py-1.5 text-[12px] text-[var(--ink)] focus:border-[var(--e3)] focus:outline-none"
          >
            {subjects.length === 0 ? (
              <option value="">No subjects yet</option>
            ) : (
              subjects.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))
            )}
          </select>

          <select
            value={artifact.folderId || ''}
            onChange={(e) => onChange({ ...artifact, folderId: e.target.value })}
            aria-label="Target folder"
            className="rounded-lg border border-[var(--line)] bg-[var(--bg)] px-2.5 py-1.5 text-[12px] text-[var(--ink)] focus:border-[var(--e3)] focus:outline-none"
          >
            <option value="">Subject root folder</option>
            {folders.map((f) => (
              <option key={f.id} value={f.id}>
                Folder: {f.name}
              </option>
            ))}
          </select>

          <select
            value={artifact.targetTopicId || ''}
            onChange={(e) => {
              setConfirmReplace(false);
              onChange({ ...artifact, targetTopicId: e.target.value });
            }}
            aria-label="Existing note to update"
            className="rounded-lg border border-[var(--line)] bg-[var(--bg)] px-2.5 py-1.5 text-[12px] text-[var(--ink)] focus:border-[var(--e3)] focus:outline-none"
          >
            <option value="">Select existing note (optional)</option>
            {subjectTopics.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </div>

        {confirmReplace && targetTopic && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[color-mix(in_srgb,#d97706_45%,var(--line))] bg-[color-mix(in_srgb,#d97706_9%,var(--bg))] px-3 py-2 text-[12px]">
            <div className="flex items-center gap-2 text-[var(--ink)]">
              <AlertTriangle className="h-4 w-4 shrink-0 text-[#d97706]" aria-hidden="true" />
              <span>
                Replace contents of <strong>{targetTopic.name}</strong>? Existing sections will be
                overwritten.
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleReplace}
                className="sd-btn rounded-lg bg-[var(--bad)] px-2.5 py-1 text-[11.5px] font-semibold text-white"
              >
                Approve replace
              </button>
              <button
                type="button"
                onClick={() => setConfirmReplace(false)}
                className="sd-btn rounded-lg px-2.5 py-1 text-[11.5px]"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {saveError && <p className="mt-2 text-[12px] text-[var(--bad)]">{saveError}</p>}

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={handleSaveNew}
              disabled={saving}
              className="sd-btn sd-btn-pri gap-1.5 rounded-lg px-3 py-1.5 text-[12px] font-semibold disabled:opacity-50"
            >
              <Save className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                {saving
                  ? 'Saving…'
                  : artifact.saved?.action === 'created'
                    ? 'Save another copy'
                    : 'Save as new note'}
              </span>
            </button>
            <button
              type="button"
              onClick={handleAppend}
              disabled={!targetTopic || saving}
              className="sd-btn gap-1.5 rounded-lg px-3 py-1.5 text-[12px] disabled:opacity-45"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                {artifact.saved?.action === 'appended' ? 'Add further content' : 'Add to existing'}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setConfirmReplace(true)}
              disabled={!targetTopic || saving}
              className="sd-btn gap-1.5 rounded-lg px-3 py-1.5 text-[12px] disabled:opacity-45"
            >
              <Replace className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Replace existing</span>
            </button>
          </div>

          {artifact.saved && (
            <span className="inline-flex items-center gap-1 text-[12px] font-medium text-[var(--ok)]">
              <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                {artifact.saved.action === 'created'
                  ? (artifact.saved.copyCount ?? 1) > 1
                    ? `Saved to Notes (${artifact.saved.copyCount} copies)`
                    : 'Saved to Notes'
                  : artifact.saved.action === 'appended'
                    ? 'Added to note'
                    : 'Note updated'}
              </span>
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

const CALLOUT_ACCENTS: Record<NoteCalloutTone, { border: string; label: string }> = {
  tip: { border: '#10b981', label: 'Tip' },
  definition: { border: '#6366f1', label: 'Definition' },
  'key-fact': { border: '#0ea5e9', label: 'Key Fact' },
  warning: { border: '#d97706', label: 'Warning' },
  example: { border: '#8b5cf6', label: 'Example' },
  formula: { border: '#3b82f6', label: 'Formula' },
  quote: { border: '#64748b', label: 'Quote' },
  important: { border: '#ef4444', label: 'Important' },
  note: { border: '#6b7280', label: 'Note' },
};

function NativeNoteBlocksPreview({ blocks }: { blocks: NoteBlockV2[] }) {
  return (
    <div className="space-y-2.5 text-[13px] leading-relaxed text-[var(--ink)]">
      {blocks.map((block) => {
        switch (block.type) {
          case 'heading': {
            const cls =
              block.level === 1
                ? 'text-[16px] font-bold pt-1 text-[var(--ink)]'
                : block.level === 2
                  ? 'text-[14.5px] font-semibold pt-1 text-[var(--ink)]'
                  : 'text-[13.5px] font-semibold text-[var(--mute)]';
            return (
              <div key={block.id} className={cls}>
                {block.text}
              </div>
            );
          }
          case 'paragraph':
            return (
              <div key={block.id}>
                <AssistantMarkdown content={block.text} />
              </div>
            );
          case 'bullet':
            return (
              <div
                key={block.id}
                className="flex items-start gap-2"
                style={{ paddingLeft: `${(block.indent || 0) * 16}px` }}
              >
                <span className="mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--e3)]" />
                <div className="min-w-0 flex-1">
                  <AssistantMarkdown content={block.text} />
                </div>
              </div>
            );
          case 'numbered':
            return (
              <div key={block.id} className="flex items-start gap-2">
                <span className="w-5 shrink-0 font-mono text-[12px] font-semibold text-[var(--mute)]">
                  {block.index ?? 1}.
                </span>
                <div className="min-w-0 flex-1">
                  <AssistantMarkdown content={block.text} />
                </div>
              </div>
            );
          case 'checklist':
            return (
              <div key={block.id} className="flex items-start gap-2">
                {block.checked ? (
                  <CheckSquare className="mt-0.5 h-4 w-4 shrink-0 text-[var(--ok)]" aria-hidden="true" />
                ) : (
                  <Square className="mt-0.5 h-4 w-4 shrink-0 text-[var(--mute)]" aria-hidden="true" />
                )}
                <span className={block.checked ? 'line-through text-[var(--mute)]' : 'text-[var(--ink)]'}>
                  {block.text}
                </span>
              </div>
            );
          case 'callout': {
            const accent = CALLOUT_ACCENTS[block.tone] ?? CALLOUT_ACCENTS.note;
            return (
              <div
                key={block.id}
                className="rounded-xl border border-[var(--line)] bg-[var(--bg)] px-3 py-2.5"
                style={{ borderLeftWidth: '3px', borderLeftColor: accent.border }}
              >
                <div
                  className="mb-1 text-[11px] font-bold uppercase tracking-wide"
                  style={{ color: accent.border }}
                >
                  {block.title || accent.label}
                </div>
                <AssistantMarkdown content={block.body} />
              </div>
            );
          }
          case 'table':
            return (
              <div key={block.id} className="overflow-x-auto rounded-xl border border-[var(--line)]">
                <table className="w-full border-collapse text-left text-[12px]">
                  <thead>
                    <tr className="border-b border-[var(--line)] bg-[var(--bg)]">
                      {block.headers.map((h, i) => (
                        <th key={i} className="px-2.5 py-1.5 font-semibold text-[var(--ink)]">
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {block.rows.map((row, ri) => (
                      <tr key={ri} className="border-b border-[color-mix(in_srgb,var(--line)_55%,transparent)] last:border-b-0">
                        {row.map((cell, ci) => (
                          <td key={ci} className="px-2.5 py-1.5 text-[var(--ink)]">
                            {cell}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
                {block.caption && (
                  <div className="border-t border-[var(--line)] bg-[var(--bg)] px-2.5 py-1 text-[11px] text-[var(--mute)]">
                    {block.caption}
                  </div>
                )}
              </div>
            );
          case 'math':
            return (
              <div key={block.id} className="rounded-xl border border-[var(--line)] bg-[var(--bg)] px-3 py-2">
                {block.label && (
                  <div className="mb-1 text-[11px] font-semibold text-[var(--mute)]">{block.label}</div>
                )}
                <AssistantMarkdown content={block.display !== false ? `$$\n${block.latex}\n$$` : `$${block.latex}$`} />
              </div>
            );
          case 'code':
            return (
              <div key={block.id} className="overflow-hidden rounded-xl border border-[var(--line)] bg-[var(--bg)]">
                {(block.language || block.caption) && (
                  <div className="border-b border-[var(--line)] px-3 py-1 text-[11px] font-mono text-[var(--mute)]">
                    {[block.language, block.caption].filter(Boolean).join(' · ')}
                  </div>
                )}
                <pre className="overflow-x-auto p-3 font-mono text-[12px] text-[var(--ink)]">
                  <code>{block.code}</code>
                </pre>
              </div>
            );
          case 'flow':
            return (
              <div key={block.id} className="rounded-xl border border-[var(--line)] bg-[var(--bg)] px-3 py-2.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  {block.steps.map((step, idx) => (
                    <div key={idx} className="inline-flex items-center gap-1.5">
                      <span className="rounded-lg border border-[var(--line)] bg-[var(--card)] px-2 py-1 text-[12px] font-medium text-[var(--ink)]">
                        {step}
                      </span>
                      {idx < block.steps.length - 1 && (
                        <ChevronRight className="h-3.5 w-3.5 text-[var(--mute)]" aria-hidden="true" />
                      )}
                    </div>
                  ))}
                </div>
                {block.caption && (
                  <div className="mt-1.5 text-[11px] text-[var(--mute)]">{block.caption}</div>
                )}
              </div>
            );
          case 'collapsible':
            return (
              <details
                key={block.id}
                open={Boolean(block.defaultOpen)}
                className="rounded-xl border border-[var(--line)] bg-[var(--bg)] px-3 py-2"
              >
                <summary className="cursor-pointer text-[12.5px] font-semibold text-[var(--ink)]">
                  {block.title}
                </summary>
                <div className="mt-2 border-t border-[var(--line)] pt-2">
                  <AssistantMarkdown content={block.body} />
                </div>
              </details>
            );
          case 'link':
            return (
              <div key={block.id} className="flex flex-wrap items-center gap-1.5 text-[12.5px]">
                <a
                  href={block.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-medium text-[var(--e3)] hover:underline"
                >
                  <span>{block.label}</span>
                  <ExternalLink className="h-3 w-3" aria-hidden="true" />
                </a>
                {block.note && <span className="text-[var(--mute)]">— {block.note}</span>}
              </div>
            );
          case 'divider':
            return <hr key={block.id} className="border-[var(--line)]" />;
          case 'image':
            return (
              <figure key={block.id} className="overflow-hidden rounded-xl border border-[var(--line)] bg-[var(--bg)] p-2">
                <img
                  src={block.src}
                  alt={block.alt || block.caption || 'Note illustration'}
                  className="max-h-60 rounded-lg object-contain"
                />
                {block.caption && (
                  <figcaption className="mt-1 text-[11px] text-[var(--mute)]">{block.caption}</figcaption>
                )}
              </figure>
            );
        }
      })}
    </div>
  );
}

function FlashcardsArtifactCard({
  artifact,
  workspace,
  onChange,
  onUpdateWorkspace,
}: {
  artifact: AssistantFlashcardsArtifact;
  workspace: WorkspaceData;
  onChange: (next: AssistantFlashcardsArtifact) => void;
  onUpdateWorkspace: (updater: (prev: WorkspaceData) => WorkspaceData) => void;
}) {
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveInfo, setSaveInfo] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const subjects = workspace.subjects || [];
  const selectedSubjectId = artifact.subjectId || subjects[0]?.id || '';

  const existingDeckNames = Array.from(
    new Set(
      (workspace.flashcards || [])
        .filter((c) => c.subjectId === selectedSubjectId)
        .map((c) => (c.sectionName || 'General').trim())
        .filter(Boolean)
    )
  );

  const handleSave = () => {
    if (savingRef.current) return;
    setSaveError(null);
    setSaveInfo(null);
    if (!selectedSubjectId) {
      setSaveError('Create a subject first before saving flashcards.');
      return;
    }
    const newCards = buildStudyFlashcards({
      drafts: artifact.cards,
      subjectId: selectedSubjectId,
      sectionName: artifact.deckName,
      topicId: artifact.topicId,
    });
    if (newCards.length === 0) {
      setSaveError('Add at least one card with both a question and answer.');
      return;
    }

    const { uniqueCards, skippedDuplicates } = deduplicateFlashcardsAgainstExisting(
      workspace.flashcards || [],
      newCards
    );
    if (uniqueCards.length === 0) {
      setSaveInfo('All cards already exist in this deck.');
      return;
    }

    savingRef.current = true;
    setSaving(true);
    try {
      onUpdateWorkspace((prev) => ({
        ...prev,
        flashcards: [...prev.flashcards, ...uniqueCards],
        updatedAt: new Date().toISOString(),
      }));
      onChange({
        ...artifact,
        subjectId: selectedSubjectId,
        saved: {
          count: uniqueCards.length,
          sectionName: artifact.deckName,
          at: Date.now(),
          ...(skippedDuplicates > 0 ? { skippedDuplicates } : {}),
        },
      });
    } finally {
      setTimeout(() => {
        savingRef.current = false;
        setSaving(false);
      }, 250);
    }
  };

  return (
    <div className="my-3 overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--card)]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[color-mix(in_srgb,var(--line)_72%,transparent)] px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <Layers className="h-4 w-4 shrink-0 text-[var(--e3)]" aria-hidden="true" />
          <span className="text-[11.5px] font-semibold uppercase tracking-wide text-[var(--mute)]">
            Flashcards preview
          </span>
          <span className="text-[12.5px] font-semibold text-[var(--ink)]">
            {artifact.cards.length} card{artifact.cards.length === 1 ? '' : 's'}
          </span>
        </div>
        <button
          type="button"
          onClick={() =>
            onChange({
              ...artifact,
              cards: [...artifact.cards, { id: makeAssistantId('fc'), q: '', a: '' }],
            })
          }
          className="inline-flex cursor-pointer items-center gap-1 rounded-lg px-2 py-1 text-[12px] text-[var(--mute)] hover:bg-[var(--bg)] hover:text-[var(--ink)]"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Add card</span>
        </button>
      </div>

      <div className="space-y-3 p-4">
        <div className="max-h-[300px] space-y-2 overflow-y-auto pr-1">
          {artifact.cards.map((card, idx) => (
            <div
              key={card.id}
              className="grid gap-2 rounded-xl border border-[color-mix(in_srgb,var(--line)_75%,transparent)] bg-[var(--bg)] p-2.5 sm:grid-cols-[1fr_1fr_auto]"
            >
              <input
                type="text"
                value={card.q}
                onChange={(e) =>
                  onChange({
                    ...artifact,
                    cards: artifact.cards.map((c) =>
                      c.id === card.id ? { ...c, q: e.target.value } : c
                    ),
                  })
                }
                placeholder={`Front / Question ${idx + 1}`}
                className="rounded-lg border border-[var(--line)] bg-[var(--card)] px-2.5 py-1.5 text-[12.5px] text-[var(--ink)] focus:border-[var(--e3)] focus:outline-none"
              />
              <input
                type="text"
                value={card.a}
                onChange={(e) =>
                  onChange({
                    ...artifact,
                    cards: artifact.cards.map((c) =>
                      c.id === card.id ? { ...c, a: e.target.value } : c
                    ),
                  })
                }
                placeholder="Back / Answer"
                className="rounded-lg border border-[var(--line)] bg-[var(--card)] px-2.5 py-1.5 text-[12.5px] text-[var(--ink)] focus:border-[var(--e3)] focus:outline-none"
              />
              <button
                type="button"
                onClick={() =>
                  onChange({
                    ...artifact,
                    cards: artifact.cards.filter((c) => c.id !== card.id),
                  })
                }
                aria-label="Remove flashcard"
                className="cursor-pointer self-center rounded-lg p-1.5 text-[var(--mute)] hover:bg-[var(--card)] hover:text-[var(--bad)]"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          ))}
        </div>

        <div className="grid gap-2 border-t border-[color-mix(in_srgb,var(--line)_68%,transparent)] pt-3 sm:grid-cols-2">
          <select
            value={selectedSubjectId}
            onChange={(e) => onChange({ ...artifact, subjectId: e.target.value })}
            aria-label="Flashcard subject"
            className="rounded-lg border border-[var(--line)] bg-[var(--bg)] px-2.5 py-1.5 text-[12px] text-[var(--ink)] focus:border-[var(--e3)] focus:outline-none"
          >
            {subjects.length === 0 ? (
              <option value="">No subjects yet</option>
            ) : (
              subjects.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))
            )}
          </select>

          <input
            type="text"
            list={`fc-decks-${artifact.id}`}
            value={artifact.deckName}
            onChange={(e) => onChange({ ...artifact, deckName: e.target.value })}
            placeholder="Deck name (new or existing)"
            className="rounded-lg border border-[var(--line)] bg-[var(--bg)] px-2.5 py-1.5 text-[12px] text-[var(--ink)] focus:border-[var(--e3)] focus:outline-none"
          />
          <datalist id={`fc-decks-${artifact.id}`}>
            {existingDeckNames.map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
        </div>

        {saveError && <p className="text-[12px] text-[var(--bad)]">{saveError}</p>}
        {saveInfo && <p className="text-[12px] text-[var(--mute)]">{saveInfo}</p>}

        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className="sd-btn sd-btn-pri gap-1.5 rounded-lg px-3 py-1.5 text-[12px] font-semibold disabled:opacity-50"
          >
            <Save className="h-3.5 w-3.5" aria-hidden="true" />
            <span>
              {saving ? 'Saving…' : artifact.saved ? 'Save new cards' : 'Save to Flashcards'}
            </span>
          </button>

          {artifact.saved && (
            <span className="inline-flex items-center gap-1 text-[12px] font-medium text-[var(--ok)]">
              <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                Saved {artifact.saved.count} card{artifact.saved.count === 1 ? '' : 's'} to{' '}
                {artifact.saved.sectionName}
                {artifact.saved.skippedDuplicates
                  ? ` (${artifact.saved.skippedDuplicates} duplicate${artifact.saved.skippedDuplicates === 1 ? '' : 's'} skipped)`
                  : ''}
              </span>
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

function McqArtifactCard({
  artifact,
  workspace,
  mcqDecks,
  onChange,
  onMcqDecksChanged,
}: {
  artifact: AssistantMcqArtifact;
  workspace: WorkspaceData;
  mcqDecks: CloudQuizDeck[];
  onChange: (next: AssistantMcqArtifact) => void;
  onMcqDecksChanged?: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveInfo, setSaveInfo] = useState<string | null>(null);
  const savingRef = useRef(false);

  const subjectOptions = Array.from(
    new Set([
      ...(workspace.subjects || []).map((s) => s.name),
      ...(workspace.mcqSubjects || []),
      artifact.subject || 'General',
    ])
  ).filter(Boolean);

  const buildIncomingCards = () => {
    const validQuestions = artifact.questions.filter(
      (q) => q.question.trim() && q.options.filter((o) => o.trim()).length >= 2
    );
    return validQuestions.map((q) => {
      const cleanOpts = q.options.map((o) => o.trim()).filter(Boolean);
      const safeIdx = Math.min(q.correctIndex, Math.max(0, cleanOpts.length - 1));
      const answerBase = cleanOpts[safeIdx] || '';
      const answer = q.explanation.trim()
        ? `${answerBase}\n\n${q.explanation.trim()}`
        : answerBase;
      return {
        question: q.question.trim(),
        answer,
        section: artifact.subject || 'General',
        options: cleanOpts,
        correctIndex: safeIdx,
      };
    });
  };

  const handleSave = async (forceNewCopy = false) => {
    if (savingRef.current) return;
    setSaveError(null);
    setSaveInfo(null);
    const incoming = buildIncomingCards();
    if (incoming.length === 0) {
      setSaveError('Include at least one question with at least two options.');
      return;
    }

    savingRef.current = true;
    setSaving(true);
    try {
      if (artifact.targetDeckId && !forceNewCopy) {
        const existingDeck = mcqDecks.find((d) => d.id === artifact.targetDeckId);
        const existingCards = existingDeck?.cards || [];
        const { uniqueCards, skippedDuplicates } = deduplicateMcqCardsAgainstExisting(
          existingCards,
          incoming
        );
        if (uniqueCards.length === 0) {
          setSaveInfo('All questions already exist in the selected MCQ deck.');
          return;
        }
        const updated = await updateCloudDeckFull(artifact.targetDeckId, {
          cards: [...existingCards, ...uniqueCards],
        });
        onChange({
          ...artifact,
          saved: {
            deckId: updated?.id || artifact.targetDeckId,
            count: uniqueCards.length,
            at: Date.now(),
            ...(skippedDuplicates > 0 ? { skippedDuplicates } : {}),
          },
        });
      } else {
        const baseTitle = artifact.deckTitle || artifact.title || 'AI MCQ Set';
        const title = forceNewCopy ? `${baseTitle} (copy)` : baseTitle;
        const created = await saveCloudDeck(title, incoming, artifact.subject || 'General');
        onChange({
          ...artifact,
          targetDeckId: created.id,
          saved: { deckId: created.id, count: incoming.length, at: Date.now() },
        });
      }
      onMcqDecksChanged?.();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Unable to save MCQ deck.');
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  return (
    <div className="my-3 overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--card)]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[color-mix(in_srgb,var(--line)_72%,transparent)] px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <ListChecks className="h-4 w-4 shrink-0 text-[var(--e3)]" aria-hidden="true" />
          <span className="text-[11.5px] font-semibold uppercase tracking-wide text-[var(--mute)]">
            MCQ preview
          </span>
          <span className="text-[12.5px] font-semibold text-[var(--ink)]">
            {artifact.questions.length} question{artifact.questions.length === 1 ? '' : 's'}
          </span>
        </div>
        <button
          type="button"
          onClick={() =>
            onChange({
              ...artifact,
              questions: [
                ...artifact.questions,
                {
                  id: makeAssistantId('mcq'),
                  question: '',
                  options: ['', '', '', ''],
                  correctIndex: 0,
                  explanation: '',
                  difficulty: 'medium',
                },
              ],
            })
          }
          className="inline-flex cursor-pointer items-center gap-1 rounded-lg px-2 py-1 text-[12px] text-[var(--mute)] hover:bg-[var(--bg)] hover:text-[var(--ink)]"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Add question</span>
        </button>
      </div>

      <div className="space-y-3 p-4">
        <div className="max-h-[340px] space-y-3 overflow-y-auto pr-1">
          {artifact.questions.map((q, qi) => (
            <div
              key={q.id}
              className="space-y-2 rounded-xl border border-[color-mix(in_srgb,var(--line)_75%,transparent)] bg-[var(--bg)] p-3"
            >
              <div className="flex items-start gap-2">
                <span className="mt-1 text-[11.5px] font-semibold text-[var(--mute)]">
                  Q{qi + 1}
                </span>
                <input
                  type="text"
                  value={q.question}
                  onChange={(e) =>
                    onChange({
                      ...artifact,
                      questions: artifact.questions.map((x) =>
                        x.id === q.id ? { ...x, question: e.target.value } : x
                      ),
                    })
                  }
                  placeholder="Question prompt"
                  className="min-w-0 flex-1 rounded-lg border border-[var(--line)] bg-[var(--card)] px-2.5 py-1.5 text-[12.5px] font-medium text-[var(--ink)] focus:border-[var(--e3)] focus:outline-none"
                />
                <select
                  value={q.difficulty}
                  onChange={(e) =>
                    onChange({
                      ...artifact,
                      questions: artifact.questions.map((x) =>
                        x.id === q.id
                          ? { ...x, difficulty: e.target.value as 'easy' | 'medium' | 'hard' }
                          : x
                      ),
                    })
                  }
                  aria-label="Difficulty"
                  className="rounded-lg border border-[var(--line)] bg-[var(--card)] px-2 py-1 text-[11px] font-medium text-[var(--ink)]"
                >
                  <option value="easy">Easy</option>
                  <option value="medium">Medium</option>
                  <option value="hard">Hard</option>
                </select>
                <button
                  type="button"
                  onClick={() =>
                    onChange({
                      ...artifact,
                      questions: artifact.questions.filter((x) => x.id !== q.id),
                    })
                  }
                  aria-label="Remove question"
                  className="cursor-pointer rounded-lg p-1 text-[var(--mute)] hover:text-[var(--bad)]"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>

              <div className="grid gap-1.5 sm:grid-cols-2">
                {q.options.map((opt, oi) => {
                  const isCorrect = q.correctIndex === oi;
                  return (
                    <div
                      key={oi}
                      className={`flex items-center gap-1.5 rounded-lg border px-2 py-1 ${
                        isCorrect
                          ? 'border-[var(--ok)] bg-[color-mix(in_srgb,var(--ok)_9%,var(--card))]'
                          : 'border-[var(--line)] bg-[var(--card)]'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() =>
                          onChange({
                            ...artifact,
                            questions: artifact.questions.map((x) =>
                              x.id === q.id ? { ...x, correctIndex: oi } : x
                            ),
                          })
                        }
                        title="Mark as correct answer"
                        className={`flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-full text-[11px] font-bold ${
                          isCorrect
                            ? 'bg-[var(--ok)] text-white'
                            : 'bg-[var(--bg)] text-[var(--mute)] hover:text-[var(--ink)]'
                        }`}
                      >
                        {String.fromCharCode(65 + oi)}
                      </button>
                      <input
                        type="text"
                        value={opt}
                        onChange={(e) =>
                          onChange({
                            ...artifact,
                            questions: artifact.questions.map((x) =>
                              x.id === q.id
                                ? {
                                    ...x,
                                    options: x.options.map((ov, oidx) =>
                                      oidx === oi ? e.target.value : ov
                                    ),
                                  }
                                : x
                            ),
                          })
                        }
                        placeholder={`Option ${String.fromCharCode(65 + oi)}`}
                        className="min-w-0 flex-1 bg-transparent text-[12px] text-[var(--ink)] focus:outline-none"
                      />
                    </div>
                  );
                })}
              </div>

              <input
                type="text"
                value={q.explanation}
                onChange={(e) =>
                  onChange({
                    ...artifact,
                    questions: artifact.questions.map((x) =>
                      x.id === q.id ? { ...x, explanation: e.target.value } : x
                    ),
                  })
                }
                placeholder="Explanation / why the correct option is right (optional)"
                className="w-full rounded-lg border border-[var(--line)] bg-[var(--card)] px-2.5 py-1 text-[11.5px] text-[var(--mute)] focus:border-[var(--e3)] focus:text-[var(--ink)] focus:outline-none"
              />
            </div>
          ))}
        </div>

        <div className="grid gap-2 border-t border-[color-mix(in_srgb,var(--line)_68%,transparent)] pt-3 sm:grid-cols-3">
          <select
            value={artifact.subject}
            onChange={(e) => onChange({ ...artifact, subject: e.target.value })}
            aria-label="MCQ subject"
            className="rounded-lg border border-[var(--line)] bg-[var(--bg)] px-2.5 py-1.5 text-[12px] text-[var(--ink)]"
          >
            {subjectOptions.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>

          <input
            type="text"
            value={artifact.deckTitle}
            onChange={(e) => onChange({ ...artifact, deckTitle: e.target.value })}
            placeholder="New deck title"
            disabled={Boolean(artifact.targetDeckId)}
            className="rounded-lg border border-[var(--line)] bg-[var(--bg)] px-2.5 py-1.5 text-[12px] text-[var(--ink)] disabled:opacity-50"
          />

          <select
            value={artifact.targetDeckId || ''}
            onChange={(e) => onChange({ ...artifact, targetDeckId: e.target.value })}
            aria-label="Existing MCQ deck"
            className="rounded-lg border border-[var(--line)] bg-[var(--bg)] px-2.5 py-1.5 text-[12px] text-[var(--ink)]"
          >
            <option value="">Create new MCQ deck</option>
            {mcqDecks.map((d) => (
              <option key={d.id} value={d.id}>
                Add to: {d.title}
              </option>
            ))}
          </select>
        </div>

        {saveError && <p className="text-[12px] text-[var(--bad)]">{saveError}</p>}
        {saveInfo && <p className="text-[12px] text-[var(--mute)]">{saveInfo}</p>}

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => handleSave(false)}
              disabled={saving}
              className="sd-btn sd-btn-pri gap-1.5 rounded-lg px-3 py-1.5 text-[12px] font-semibold disabled:opacity-50"
            >
              <Save className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                {saving
                  ? 'Saving…'
                  : artifact.saved
                    ? 'Add new questions'
                    : 'Save to MCQs'}
              </span>
            </button>
            {artifact.saved && (
              <button
                type="button"
                onClick={() => handleSave(true)}
                disabled={saving}
                className="sd-btn gap-1.5 rounded-lg px-3 py-1.5 text-[12px] disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Save as new copy</span>
              </button>
            )}
          </div>

          {artifact.saved && (
            <span className="inline-flex items-center gap-1 text-[12px] font-medium text-[var(--ok)]">
              <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                Saved {artifact.saved.count} question{artifact.saved.count === 1 ? '' : 's'} to MCQs
                {artifact.saved.skippedDuplicates
                  ? ` (${artifact.saved.skippedDuplicates} duplicate${artifact.saved.skippedDuplicates === 1 ? '' : 's'} skipped)`
                  : ''}
              </span>
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
