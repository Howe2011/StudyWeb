import { useMemo, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  FilePlus2,
  FolderOpen,
  Layers,
  ListChecks,
  Sparkles,
  X,
} from 'lucide-react';
import { QuizDeckSummary, WorkspaceData } from '../../types';
import {
  AssistantArtifact,
  AssistantContextRef,
} from '../../lib/assistantStore';
import {
  buildFlashcardsArtifactFromDrafts,
  buildMcqArtifactFromDrafts,
  buildNoteArtifactFromText,
  extractLocalSummaryAndTerms,
  getWeakFlashcardsSummary,
  parseFlashcardsFromText,
  parseMcqsFromText,
} from '../../lib/studywebAssistantTools';
import type { StudyWebContextIndex } from '../../lib/studywebContextIndex';
import type { ResourceHierarchy } from '../../lib/resourceHierarchy';
import {
  findCoveringSubjectRef,
  HierarchicalContextPicker,
} from './HierarchicalContextPicker';

interface AssistantContextPanelProps {
  workspace: WorkspaceData;
  mcqDecks: QuizDeckSummary[];
  contextIndex: StudyWebContextIndex;
  hierarchy?: ResourceHierarchy;
  attachedRefs: AssistantContextRef[];
  suggestedRefs: AssistantContextRef[];
  onToggleRef: (ref: AssistantContextRef) => void;
  onClearRefs?: () => void;
  onInsertArtifact: (artifact: AssistantArtifact, label: string) => void;
  onInsertPrompt: (prompt: string) => void;
  onClose: () => void;
}

type PanelTab = 'context' | 'create';

export function AssistantContextPanel({
  workspace,
  mcqDecks,
  contextIndex,
  hierarchy,
  attachedRefs,
  suggestedRefs,
  onToggleRef,
  onClearRefs,
  onInsertArtifact,
  onInsertPrompt,
  onClose,
}: AssistantContextPanelProps) {
  const [tab, setTab] = useState<PanelTab>('context');

  // Quick manual artifact builder (works offline / without any AI provider)
  const [draftKind, setDraftKind] = useState<'note' | 'flashcards' | 'mcq'>('note');
  const [draftTitle, setDraftTitle] = useState('');
  const [draftBody, setDraftBody] = useState('');
  const [draftDifficulty, setDraftDifficulty] = useState<'easy' | 'medium' | 'hard'>('medium');
  const [draftError, setDraftError] = useState<string | null>(null);

  const weakCards = useMemo(() => getWeakFlashcardsSummary(workspace, 8), [workspace]);

  const handleBuildArtifact = () => {
    setDraftError(null);
    const body = draftBody.trim();
    if (!body) {
      setDraftError('Paste or write material first to generate a StudyWeb preview.');
      return;
    }

    if (draftKind === 'note') {
      const artifact = buildNoteArtifactFromText({
        title: draftTitle.trim() || 'Study note draft',
        markdown: body,
        subjectId: workspace.subjects?.[0]?.id,
      });
      onInsertArtifact(artifact, `Prepared note preview: ${artifact.title}`);
      setDraftBody('');
      setDraftTitle('');
      return;
    }

    if (draftKind === 'flashcards') {
      const cards = parseFlashcardsFromText(body);
      if (cards.length === 0) {
        setDraftError(
          'Use "Q: ... / A: ..." blocks or "**Term**: Definition" lines to parse flashcards.'
        );
        return;
      }
      const artifact = buildFlashcardsArtifactFromDrafts({
        title: draftTitle.trim() || 'Flashcards draft',
        deckName: draftTitle.trim() || 'New deck',
        subjectId: workspace.subjects?.[0]?.id,
        cards,
      });
      onInsertArtifact(artifact, `Prepared ${cards.length} flashcard preview(s)`);
      setDraftBody('');
      setDraftTitle('');
      return;
    }

    const questions = parseMcqsFromText(body, draftDifficulty);
    if (questions.length === 0) {
      setDraftError(
        'Include a question line followed by A) B) C) D) options and Answer: B (or * after the correct option).'
      );
      return;
    }
    const artifact = buildMcqArtifactFromDrafts({
      title: draftTitle.trim() || 'MCQ set draft',
      deckTitle: draftTitle.trim() || 'New MCQ deck',
      subject: workspace.subjects?.[0]?.name || 'General',
      questions,
    });
    onInsertArtifact(artifact, `Prepared ${questions.length} MCQ preview(s)`);
    setDraftBody('');
    setDraftTitle('');
  };

  const handleSummarizeAttached = () => {
    if (attachedRefs.length === 0) return;
    const parts: string[] = [];
    const seenKeys = new Set<string>();
    const appendResource = (key: string, fallbackTitle?: string, fallbackExcerpt?: string) => {
      if (seenKeys.has(key)) return;
      seenKeys.add(key);
      const res = contextIndex.resources.get(key);
      if (res && res.chunkIds.length > 0) {
        const joined = res.chunkIds
          .slice(0, 4)
          .map((id) => contextIndex.chunks.get(id)?.content || '')
          .filter(Boolean)
          .join('\n');
        if (joined) parts.push(`## ${res.title}\n${joined}`);
      } else if (fallbackExcerpt && fallbackTitle) {
        parts.push(`## ${fallbackTitle}\n${fallbackExcerpt}`);
      }
    };

    for (const ref of attachedRefs) {
      if (ref.kind === 'subject') {
        const subjResources = Array.from(contextIndex.resources.values()).filter(
          (r) => r.subjectId === ref.id && r.kind === 'note'
        );
        for (const r of subjResources.slice(0, 6)) {
          appendResource(r.key);
        }
      } else if (ref.kind === 'section' && ref.resourceKeys && ref.resourceKeys.length > 0) {
        for (const rk of ref.resourceKeys.slice(0, 8)) {
          appendResource(rk);
        }
      } else {
        const fullKey = `${ref.kind === 'topic' ? 'note' : ref.kind}:${ref.id}`;
        appendResource(fullKey, ref.title, ref.excerpt);
      }
    }
    const combined = parts.join('\n\n');
    const analysis = extractLocalSummaryAndTerms(combined);
    const mdParts = ['### Quick extractive summary'];
    if (analysis.summarySentences.length > 0) {
      mdParts.push(...analysis.summarySentences.map((s) => `- ${s}`));
    } else {
      mdParts.push('- Short note attached — edit directly below before saving.');
    }
    if (analysis.keyTerms.length > 0) {
      mdParts.push('', '### Extracted key terms');
      mdParts.push(...analysis.keyTerms.map((k) => `- **${k.term}**: ${k.definition}`));
    }
    onInsertArtifact(
      buildNoteArtifactFromText({
        title: `${attachedRefs[0].title} — Summary`,
        markdown: mdParts.join('\n'),
        subjectId: attachedRefs[0].subjectId || workspace.subjects?.[0]?.id,
        targetTopicId: attachedRefs[0].kind === 'note' ? attachedRefs[0].id : undefined,
      }),
      `Extracted local summary & terms from ${attachedRefs.length} item(s)`
    );
  };

  const renderAttachedRow = (item: AssistantContextRef) => {
    const parentSubj =
      item.kind !== 'subject' ? findCoveringSubjectRef(attachedRefs, item.subjectId) : undefined;
    const Icon =
      item.kind === 'subject' || item.kind === 'section'
        ? FolderOpen
        : item.kind === 'note' || item.kind === 'topic'
          ? BookOpen
          : item.kind === 'flashcard_deck'
            ? Layers
            : ListChecks;
    const sourceLabel =
      item.folderSource === 'note'
        ? 'Note folder'
        : item.folderSource === 'flashcard'
          ? 'Flashcard folder'
          : item.folderSource === 'mcq'
            ? 'MCQ folder'
            : 'Folder';
    const subtitleParts: string[] = [];
    if (item.kind === 'subject') {
      subtitleParts.push('Entire subject');
      if (item.excerpt) subtitleParts.push(item.excerpt);
    } else if (item.kind === 'section') {
      subtitleParts.push(sourceLabel, item.subjectName);
      if (item.resourceKeys) {
        subtitleParts.push(`${item.resourceKeys.length} item${item.resourceKeys.length === 1 ? '' : 's'}`);
      }
    } else {
      subtitleParts.push(item.subjectName);
      if (typeof item.itemCount === 'number' && item.itemCount > 0) {
        subtitleParts.push(`${item.itemCount}`);
      }
    }
    const originLabel =
      item.origin === 'destination'
        ? 'Destination subject'
        : item.origin === 'auto'
          ? 'Auto-retrieved by StudyWeb'
          : 'Attached by user';
    subtitleParts.unshift(originLabel);
    if (parentSubj) subtitleParts.push(`via ${parentSubj.title}`);

    return (
      <div
        key={`${item.kind}:${item.id}`}
        className={`flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-[12px] ${
          parentSubj
            ? 'bg-[color-mix(in_srgb,var(--line)_25%,transparent)] text-[var(--mute)]'
            : 'bg-[color-mix(in_srgb,var(--e3)_10%,var(--card))] text-[var(--ink)]'
        }`}
      >
        <Icon
          className={`h-3.5 w-3.5 shrink-0 ${parentSubj ? 'text-[var(--mute)]' : 'text-[var(--e3)]'}`}
          aria-hidden="true"
        />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{item.title}</span>
          <span className="block truncate text-[10.5px] text-[var(--mute)]">
            {subtitleParts.join(' · ')}
          </span>
        </span>
        <button
          type="button"
          onClick={() => onToggleRef(item)}
          aria-label={`Remove ${item.title}`}
          className="cursor-pointer rounded p-0.5 text-[var(--mute)] hover:bg-[var(--card)] hover:text-[var(--ink)]"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>
    );
  };

  const renderSuggestedRow = (item: AssistantContextRef) => {
    const Icon =
      item.kind === 'subject' || item.kind === 'section'
        ? FolderOpen
        : item.kind === 'note' || item.kind === 'topic'
          ? BookOpen
          : item.kind === 'flashcard_deck'
            ? Layers
            : ListChecks;
    const isDest = item.origin === 'destination';
    return (
      <button
        key={`${item.kind}:${item.id}`}
        type="button"
        onClick={() => onToggleRef(item)}
        className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-[var(--ink)] transition-colors hover:bg-[var(--bg)]"
      >
        <Icon className="h-3.5 w-3.5 shrink-0 text-[var(--mute)]" aria-hidden="true" />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{item.title}</span>
          <span className="block truncate text-[10.5px] text-[var(--mute)]">
            {isDest ? 'Destination subject' : 'Auto-retrieved by StudyWeb'} · {item.subjectName}
            {typeof item.itemCount === 'number' ? ` · ${item.itemCount}` : ''}
          </span>
        </span>
      </button>
    );
  };

  return (
    <aside className="flex h-full w-full shrink-0 flex-col border-l border-[var(--line)] bg-[var(--card)] sm:w-[320px]">
      <div className="flex h-13 shrink-0 items-center justify-between border-b border-[color-mix(in_srgb,var(--line)_72%,transparent)] px-3.5">
        <span className="text-[13px] font-semibold text-[var(--ink)]">Study context</span>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close study context panel"
          className="cursor-pointer rounded-lg p-1 text-[var(--mute)] hover:bg-[var(--bg)] hover:text-[var(--ink)]"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      {/* Panel Tabs */}
      <div className="grid grid-cols-2 border-b border-[color-mix(in_srgb,var(--line)_72%,transparent)] p-1.5 text-[12px]">
        {(
          [
            { id: 'context', label: 'Attach' },
            { id: 'create', label: 'Manual draft' },
          ] as Array<{ id: PanelTab; label: string }>
        ).map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`cursor-pointer rounded-lg py-1.5 font-medium transition-colors ${
              tab === t.id
                ? 'bg-[var(--bg)] text-[var(--ink)]'
                : 'text-[var(--mute)] hover:text-[var(--ink)]'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-3 text-[12.5px]">
        {tab === 'context' && (
          <div className="space-y-4">
            {attachedRefs.length > 0 && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wide text-[var(--mute)]">
                  <span>Attached ({attachedRefs.length})</span>
                  <div className="flex items-center gap-2.5 normal-case">
                    <button
                      type="button"
                      onClick={handleSummarizeAttached}
                      className="cursor-pointer font-medium text-[var(--e3)] hover:underline"
                    >
                      Extract summary
                    </button>
                    {onClearRefs && (
                      <button
                        type="button"
                        onClick={onClearRefs}
                        className="cursor-pointer font-medium text-[var(--mute)] hover:text-[var(--ink)]"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                </div>
                <div className="space-y-1">
                  {attachedRefs.map((ref) => renderAttachedRow(ref))}
                </div>
              </div>
            )}

            {suggestedRefs.length > 0 && attachedRefs.length === 0 && (
              <div className="space-y-1">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--mute)]">
                  {suggestedRefs.every((r) => r.origin === 'destination')
                    ? 'Destination subject'
                    : 'Auto-retrieved / Suggested'}
                </div>
                <div className="space-y-0.5">
                  {suggestedRefs.map((r) => renderSuggestedRow(r))}
                </div>
              </div>
            )}

            <HierarchicalContextPicker
              workspace={workspace}
              mcqDecks={mcqDecks}
              contextIndex={contextIndex}
              hierarchy={hierarchy}
              attachedRefs={attachedRefs}
              onToggleRef={onToggleRef}
              variant="panel"
            />

            <div className="border-t border-[color-mix(in_srgb,var(--line)_68%,transparent)] pt-3 text-[11px] leading-relaxed text-[var(--mute)]">
              Local index: {contextIndex.stats.resourceCount} item
              {contextIndex.stats.resourceCount === 1 ? '' : 's'} ·{' '}
              {contextIndex.stats.chunkCount} section chunk
              {contextIndex.stats.chunkCount === 1 ? '' : 's'}. Browsing and attaching use zero
              API calls.
            </div>

            {weakCards.length > 0 && (
              <div className="space-y-1.5 border-t border-[color-mix(in_srgb,var(--line)_68%,transparent)] pt-3">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-[var(--mute)]">
                  <AlertCircle className="h-3.5 w-3.5 text-[#d97706]" aria-hidden="true" />
                  <span>Weak flashcards ({weakCards.length})</span>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    onInsertPrompt(
                      `Explain the concepts behind these flashcards I struggled with:\n${weakCards
                        .slice(0, 5)
                        .map((c) => `- ${c.q} (Answer: ${c.a})`)
                        .join('\n')}`
                    )
                  }
                  className="sd-btn w-full justify-center gap-1.5 rounded-lg py-1.5 text-[11.5px]"
                >
                  <Sparkles className="h-3.5 w-3.5 text-[var(--e3)]" aria-hidden="true" />
                  <span>Ask about weak cards</span>
                </button>
              </div>
            )}
          </div>
        )}

        {tab === 'create' && (
          <div className="space-y-3">
            <p className="text-[11.5px] leading-relaxed text-[var(--mute)]">
              <strong className="text-[var(--ink)]">Manual draft creation:</strong> paste structured
              text below to open an editable StudyWeb preview without calling the API.
            </p>

            <div className="grid grid-cols-3 gap-1 rounded-xl border border-[var(--line)] bg-[var(--bg)] p-1 text-[11.5px]">
              {(
                [
                  { id: 'note', label: 'Note' },
                  { id: 'flashcards', label: 'Cards' },
                  { id: 'mcq', label: 'MCQs' },
                ] as const
              ).map((k) => (
                <button
                  key={k.id}
                  type="button"
                  onClick={() => {
                    setDraftKind(k.id);
                    setDraftError(null);
                  }}
                  className={`cursor-pointer rounded-lg py-1 font-medium ${
                    draftKind === k.id
                      ? 'bg-[var(--card)] text-[var(--ink)]'
                      : 'text-[var(--mute)] hover:text-[var(--ink)]'
                  }`}
                >
                  {k.label}
                </button>
              ))}
            </div>

            <input
              type="text"
              value={draftTitle}
              onChange={(e) => setDraftTitle(e.target.value)}
              placeholder={
                draftKind === 'note'
                  ? 'Note title'
                  : draftKind === 'flashcards'
                    ? 'Deck name'
                    : 'MCQ deck title'
              }
              className="w-full rounded-lg border border-[var(--line)] bg-[var(--bg)] px-2.5 py-1.5 text-[12px] text-[var(--ink)] focus:border-[var(--e3)] focus:outline-none"
            />

            {draftKind === 'mcq' && (
              <select
                value={draftDifficulty}
                onChange={(e) => setDraftDifficulty(e.target.value as 'easy' | 'medium' | 'hard')}
                className="w-full rounded-lg border border-[var(--line)] bg-[var(--bg)] px-2.5 py-1.5 text-[12px] text-[var(--ink)]"
              >
                <option value="easy">Easy difficulty</option>
                <option value="medium">Medium difficulty</option>
                <option value="hard">Hard difficulty</option>
              </select>
            )}

            <textarea
              rows={8}
              value={draftBody}
              onChange={(e) => setDraftBody(e.target.value)}
              placeholder={
                draftKind === 'note'
                  ? '## Key concepts\n- **Term**: crisp definition\n- Bullet point'
                  : draftKind === 'flashcards'
                    ? 'Q: What causes electromagnetic induction?\nA: A changing magnetic flux through a conductor.'
                    : 'Q: Which SI unit measures magnetic flux?\nA) Tesla\nB) Weber *\nC) Henry\nD) Volt'
              }
              className="w-full rounded-lg border border-[var(--line)] bg-[var(--bg)] px-2.5 py-2 font-mono text-[11.5px] leading-relaxed text-[var(--ink)] focus:border-[var(--e3)] focus:outline-none"
            />

            {draftError && <p className="text-[11.5px] text-[var(--bad)]">{draftError}</p>}

            <button
              type="button"
              onClick={handleBuildArtifact}
              className="sd-btn sd-btn-pri w-full justify-center gap-1.5 rounded-lg py-2 text-[12px] font-semibold"
            >
              <FilePlus2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Open preview in workspace</span>
            </button>
          </div>
        )}
      </div>
    </aside>
  );
}
