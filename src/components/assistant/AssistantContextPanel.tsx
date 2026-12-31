import { useMemo, useState } from 'react';
import {
  Activity,
  AlertCircle,
  BookOpen,
  Check,
  FilePlus2,
  Layers,
  ListChecks,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import { WorkspaceData } from '../../types';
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
  StudyWebContextCatalog,
} from '../../lib/studywebAssistantTools';
import {
  AssistantUsageState,
  computeUsageProgress,
  getUsageTotals,
} from '../../lib/assistantUsageStore';

interface AssistantContextPanelProps {
  workspace: WorkspaceData;
  catalog: StudyWebContextCatalog;
  attachedRefs: AssistantContextRef[];
  suggestedRefs: AssistantContextRef[];
  usage: AssistantUsageState;
  onToggleRef: (ref: AssistantContextRef) => void;
  onInsertArtifact: (artifact: AssistantArtifact, label: string) => void;
  onInsertPrompt: (prompt: string) => void;
  onOpenUsageDashboard: () => void;
  onClose: () => void;
}

type PanelTab = 'context' | 'create' | 'usage';

export function AssistantContextPanel({
  workspace,
  catalog,
  attachedRefs,
  suggestedRefs,
  usage,
  onToggleRef,
  onInsertArtifact,
  onInsertPrompt,
  onOpenUsageDashboard,
  onClose,
}: AssistantContextPanelProps) {
  const [tab, setTab] = useState<PanelTab>('context');
  const [query, setQuery] = useState('');

  // Quick artifact builder (works independently of any AI provider!)
  const [draftKind, setDraftKind] = useState<'note' | 'flashcards' | 'mcq'>('note');
  const [draftTitle, setDraftTitle] = useState('');
  const [draftBody, setDraftBody] = useState('');
  const [draftDifficulty, setDraftDifficulty] = useState<'easy' | 'medium' | 'hard'>('medium');
  const [draftError, setDraftError] = useState<string | null>(null);

  const weakCards = useMemo(() => getWeakFlashcardsSummary(workspace, 8), [workspace]);
  const totals = getUsageTotals(usage);

  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    const match = (r: AssistantContextRef) =>
      !q || r.title.toLowerCase().includes(q) || r.subjectName.toLowerCase().includes(q);
    return {
      notes: catalog.notes.filter(match).slice(0, 20),
      flashcards: catalog.flashcardDecks.filter(match).slice(0, 15),
      mcqs: catalog.mcqDecks.filter(match).slice(0, 15),
    };
  }, [catalog, query]);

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
    const combined = attachedRefs.map((r) => `## ${r.title}\n${r.excerpt}`).join('\n\n');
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

  const isAttached = (ref: AssistantContextRef) =>
    attachedRefs.some((r) => r.kind === ref.kind && r.id === ref.id);

  const renderRefRow = (item: AssistantContextRef) => {
    const selected = isAttached(item);
    const Icon =
      item.kind === 'note'
        ? BookOpen
        : item.kind === 'flashcard_deck'
          ? Layers
          : ListChecks;
    return (
      <button
        key={`${item.kind}:${item.id}`}
        type="button"
        onClick={() => onToggleRef(item)}
        className={`flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[12px] transition-colors ${
          selected
            ? 'bg-[color-mix(in_srgb,var(--e3)_12%,var(--card))] text-[var(--ink)]'
            : 'text-[var(--ink)] hover:bg-[var(--bg)]'
        }`}
      >
        <Icon
          className={`h-3.5 w-3.5 shrink-0 ${selected ? 'text-[var(--e3)]' : 'text-[var(--mute)]'}`}
          aria-hidden="true"
        />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{item.title}</span>
          <span className="block truncate text-[10.5px] text-[var(--mute)]">
            {item.subjectName}
            {typeof item.itemCount === 'number' ? ` · ${item.itemCount}` : ''}
          </span>
        </span>
        {selected && <Check className="h-3.5 w-3.5 shrink-0 text-[var(--e3)]" aria-hidden="true" />}
      </button>
    );
  };

  return (
    <aside className="flex h-full w-full flex-col border-l border-[var(--line)] bg-[var(--card)] sm:w-[300px] shrink-0">
      <div className="flex h-13 shrink-0 items-center justify-between border-b border-[color-mix(in_srgb,var(--line)_72%,transparent)] px-3.5">
        <span className="text-[13px] font-semibold text-[var(--ink)]">StudyWeb Panel</span>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close StudyWeb panel"
          className="cursor-pointer rounded-lg p-1 text-[var(--mute)] hover:bg-[var(--bg)] hover:text-[var(--ink)]"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      {/* Panel Tabs */}
      <div className="grid grid-cols-3 border-b border-[color-mix(in_srgb,var(--line)_72%,transparent)] p-1.5 text-[12px]">
        {(
          [
            { id: 'context', label: 'Context' },
            { id: 'create', label: 'Create' },
            { id: 'usage', label: 'Usage' },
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
            <div className="relative">
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--mute)]"
                aria-hidden="true"
              />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Filter notes, decks, MCQs…"
                className="w-full rounded-lg border border-[var(--line)] bg-[var(--bg)] py-1.5 pl-8 pr-2.5 text-[12px] text-[var(--ink)] placeholder:text-[var(--mute)] focus:border-[var(--e3)] focus:outline-none"
              />
            </div>

            {attachedRefs.length > 0 && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wide text-[var(--mute)]">
                  <span>Attached ({attachedRefs.length})</span>
                  <button
                    type="button"
                    onClick={handleSummarizeAttached}
                    className="cursor-pointer font-medium normal-case text-[var(--e3)] hover:underline"
                  >
                    Extract summary
                  </button>
                </div>
                <div className="space-y-0.5">{attachedRefs.map(renderRefRow)}</div>
              </div>
            )}

            {suggestedRefs.length > 0 && !query.trim() && (
              <div className="space-y-1">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--mute)]">
                  Matched to draft
                </div>
                <div className="space-y-0.5">{suggestedRefs.map(renderRefRow)}</div>
              </div>
            )}

            <div className="space-y-1">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--mute)]">
                Notes ({filteredItems.notes.length})
              </div>
              {filteredItems.notes.length === 0 ? (
                <p className="px-2 py-1 text-[11.5px] text-[var(--mute)]">No matching notes.</p>
              ) : (
                filteredItems.notes.map(renderRefRow)
              )}
            </div>

            <div className="space-y-1">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--mute)]">
                Flashcard decks ({filteredItems.flashcards.length})
              </div>
              {filteredItems.flashcards.length === 0 ? (
                <p className="px-2 py-1 text-[11.5px] text-[var(--mute)]">No matching decks.</p>
              ) : (
                filteredItems.flashcards.map(renderRefRow)
              )}
            </div>

            <div className="space-y-1">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--mute)]">
                MCQ decks ({filteredItems.mcqs.length})
              </div>
              {filteredItems.mcqs.length === 0 ? (
                <p className="px-2 py-1 text-[11.5px] text-[var(--mute)]">No matching MCQ decks.</p>
              ) : (
                filteredItems.mcqs.map(renderRefRow)
              )}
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
              text below to open an editable StudyWeb preview. Structured AI generation will emit
              validated previews automatically once a compliant server provider is enabled.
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

        {tab === 'usage' && (
          <div className="space-y-3">
            <div className="rounded-xl border border-[var(--line)] bg-[var(--bg)] p-3 space-y-2">
              <div className="text-[10.5px] font-semibold uppercase tracking-wide text-[var(--mute)]">
                Local / device only
              </div>
              <div className="flex items-center justify-between text-[12px]">
                <span className="text-[var(--mute)]">Attempted today</span>
                <strong className="tabular-nums">
                  {totals.today.attemptedRequests} / {usage.limits.dailyRequestsLimit}
                </strong>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-[color-mix(in_srgb,var(--line)_60%,var(--card))]">
                <div
                  className="h-full rounded-full bg-[var(--e3)]"
                  style={{
                    width: `${computeUsageProgress(totals.today.attemptedRequests, usage.limits.dailyRequestsLimit)}%`,
                  }}
                />
              </div>
              <div className="flex items-center justify-between text-[11px] text-[var(--mute)]">
                <span>{totals.today.successfulRequests} succeeded</span>
                <span>{totals.today.failedRequests} failed · {totals.today.abortedRequests} stopped</span>
              </div>
              <div className="flex items-center justify-between text-[12px] pt-1">
                <span className="text-[var(--mute)]">Monthly tokens</span>
                <strong className="tabular-nums">
                  {new Intl.NumberFormat().format(totals.month.totalTokens)}
                </strong>
              </div>
            </div>

            <button
              type="button"
              onClick={onOpenUsageDashboard}
              className="sd-btn w-full justify-center gap-1.5 rounded-lg py-2 text-[12px] font-medium"
            >
              <Activity className="h-3.5 w-3.5 text-[var(--e3)]" aria-hidden="true" />
              <span>Open full Usage &amp; Limits</span>
            </button>
          </div>
        )}
      </div>
    </aside>
  );
}
