import { ChangeEvent, DragEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Check,
  FileText,
  Globe,
  Layers,
  Loader2,
  Sparkles,
  Upload,
  Wand2,
  X,
} from 'lucide-react';
import { NoteProcessingLevel, StructuredNoteData, StudyTopic, WorkspaceData } from '../../types';
import { buildApiHeaders } from '../../lib/apiAuthHeaders';
import { fileToOptimizedDataUrl } from '../../lib/imageUtils';
import {
  buildUnifiedImportPreview,
  detectImportSource,
  mergeNotesForAppend,
  UnifiedImportPreview,
} from '../../lib/importPipeline';
import { makeNoteId } from '../../lib/noteFormat';
import {
  NOTE_SCHEMA_VERSION,
  pushTransformSnapshot,
  structuredNoteToBlocks,
} from '../../lib/noteSchema';
import { parsePdfFile } from '../../lib/pdfImporter';
import { parseDocxFile } from '../../lib/smartImporter';
import { CalloutBlockView, CodeBlockView, CollapsibleBlockView, MathBlockView } from './NoteRichBlockView';

interface UnifiedNotesImportModalProps {
  open: boolean;
  onClose: () => void;
  workspace: WorkspaceData;
  activeSubjectId: string;
  activeTopic: StudyTopic | null;
  onApply: (updater: (prev: WorkspaceData) => WorkspaceData, message: string, targetTopicId?: string) => void;
  onOpenLegacyUniversalImport?: () => void;
  onOpenNotebookLm?: () => void;
}

type DestinationMode = 'append' | 'replace' | 'new';

export function UnifiedNotesImportModal({
  open,
  onClose,
  workspace,
  activeSubjectId,
  activeTopic,
  onApply,
  onOpenLegacyUniversalImport,
  onOpenNotebookLm,
}: UnifiedNotesImportModalProps) {
  const [rawText, setRawText] = useState('');
  const [urlInput, setUrlInput] = useState('');
  const [fileName, setFileName] = useState('');
  const [mimeType, setMimeType] = useState('');
  const [pageCount, setPageCount] = useState<number | undefined>(undefined);
  const [sourceHtml, setSourceHtml] = useState<string | undefined>(undefined);
  const [processingLevel, setProcessingLevel] = useState<NoteProcessingLevel>('smart-clean');
  const [destination, setDestination] = useState<DestinationMode>(activeTopic ? 'append' : 'new');
  const [newTitle, setNewTitle] = useState('');
  const [confirmReplace, setConfirmReplace] = useState(false);
  const [alsoSaveFlashcards, setAlsoSaveFlashcards] = useState(false);
  const [busy, setBusy] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [aiOverrideNote, setAiOverrideNote] = useState<StructuredNoteData | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setDestination(activeTopic ? 'append' : 'new');
    setConfirmReplace(false);
    setError(null);
    setAiOverrideNote(null);
  }, [open, activeTopic]);

  const detection = useMemo(
    () =>
      detectImportSource({
        text: rawText,
        html: sourceHtml,
        fileName,
        mimeType,
        url: urlInput.trim(),
      }),
    [rawText, sourceHtml, fileName, mimeType, urlInput]
  );

  const preview: UnifiedImportPreview | null = useMemo(() => {
    if (!rawText.trim()) return null;
    const base = buildUnifiedImportPreview({
      rawText,
      html: sourceHtml,
      fileName,
      mimeType,
      url: urlInput.trim() || undefined,
      pageCount,
      processingLevel,
    });
    if (aiOverrideNote) {
      return {
        ...base,
        note: aiOverrideNote,
        processingLevel: 'ai-improve',
      };
    }
    return base;
  }, [rawText, sourceHtml, fileName, mimeType, urlInput, pageCount, processingLevel, aiOverrideNote]);

  useEffect(() => {
    if (preview && !newTitle.trim()) {
      setNewTitle(preview.suggestedTitle);
    }
  }, [preview, newTitle]);

  const resetAll = () => {
    setRawText('');
    setUrlInput('');
    setFileName('');
    setMimeType('');
    setPageCount(undefined);
    setSourceHtml(undefined);
    setNewTitle('');
    setAiOverrideNote(null);
    setError(null);
    setConfirmReplace(false);
    setAlsoSaveFlashcards(false);
  };

  const handleFile = useCallback(async (file: File) => {
    setError(null);
    setAiOverrideNote(null);
    setFileName(file.name);
    setMimeType(file.type || '');
    const lower = file.name.toLowerCase();

    const det = detectImportSource({ fileName: file.name, mimeType: file.type });
    if (det.sourceType === 'unsupported') {
      setError(det.unsupportedReason || 'This file type is not supported directly.');
      return;
    }

    setBusy(true);
    try {
      if (lower.endsWith('.pdf') || file.type === 'application/pdf') {
        const buf = await file.arrayBuffer();
        const pdf = await parsePdfFile(buf);
        setRawText(pdf.text);
        setSourceHtml(pdf.html || undefined);
        setPageCount(pdf.pageCount);
      } else if (lower.endsWith('.docx')) {
        const buf = await file.arrayBuffer();
        const docx = await parseDocxFile(buf);
        setRawText(docx.text);
        setSourceHtml(docx.html || undefined);
        setPageCount(undefined);
      } else if (file.type.startsWith('image/')) {
        const optimized = await fileToOptimizedDataUrl(file);
        const imgLabel = file.name.replace(/\.[^.]+$/, '');
        setRawText(`![${imgLabel}](${optimized.dataUrl})`);
        setNewTitle(imgLabel);
      } else if (lower.endsWith('.json')) {
        if (onOpenLegacyUniversalImport) {
          setError('For full StudyWeb JSON backup restore, open the Backup / Full Importer below.');
        } else {
          setRawText(await file.text());
        }
      } else {
        const txt = await file.text();
        setRawText(txt);
        setSourceHtml(lower.endsWith('.html') || lower.endsWith('.htm') ? txt : undefined);
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Could not read this file. It may be corrupted or password-protected.'
      );
    } finally {
      setBusy(false);
    }
  }, [onOpenLegacyUniversalImport]);

  const handleFetchUrl = async () => {
    const trimmed = urlInput.trim();
    if (!trimmed) return;
    setError(null);
    setBusy(true);
    setAiOverrideNote(null);
    try {
      const res = await fetch('/api/import/url', {
        method: 'POST',
        headers: await buildApiHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ url: trimmed }),
      });
      const data = (await res.json().catch(() => null)) as {
        title?: string;
        content?: string;
        text?: string;
        html?: string;
        error?: string;
      } | null;
      if (!res.ok) {
        throw new Error(data?.error || 'Could not fetch this URL. Private or login-walled pages cannot be imported automatically.');
      }
      const extracted = data?.content || data?.text || '';
      if (!extracted.trim()) {
        throw new Error('No readable note content was found at that link.');
      }
      setRawText(extracted);
      setSourceHtml(data?.html);
      if (data?.title) setNewTitle(data.title);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to fetch webpage.');
    } finally {
      setBusy(false);
    }
  };

  const handleRunAiImprove = async () => {
    if (!preview) return;
    setAiBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/ai/autoformat', {
        method: 'POST',
        headers: await buildApiHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          text: rawText.slice(0, 35000),
          title: newTitle || preview.suggestedTitle,
          mode: 'clean-structure',
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        note?: Partial<StructuredNoteData>;
        error?: string;
      } | null;
      if (!res.ok || !data?.note) {
        throw new Error(data?.error || 'AI Improve is unavailable right now. Smart Clean and Smart Structure work offline.');
      }
      const improved: StructuredNoteData = {
        summary: data.note.summary || '',
        sections: Array.isArray(data.note.sections) ? data.note.sections : [],
        keyTerms: Array.isArray(data.note.keyTerms) ? data.note.keyTerms : [],
        examTip: data.note.examTip || '',
        workedExample: data.note.workedExample || '',
        schemaVersion: NOTE_SCHEMA_VERSION,
        processingLevel: 'ai-improve',
        sourceMeta: preview.note.sourceMeta,
        updatedAt: new Date().toISOString(),
      };
      improved.blocks = structuredNoteToBlocks(improved);
      setAiOverrideNote(improved);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'AI Improve failed.');
    } finally {
      setAiBusy(false);
    }
  };

  const handleSave = () => {
    if (!preview) return;
    if (destination === 'replace' && !confirmReplace) {
      setError('Please confirm replacing the current note first.');
      return;
    }

    const subjId =
      activeSubjectId && activeSubjectId !== 'ALL'
        ? activeSubjectId
        : activeTopic?.subjectId || workspace.subjects[0]?.id || '';
    if (!subjId) {
      setError('Create a subject first before saving notes.');
      return;
    }

    const incomingNote = preview.note;
    let targetTopicId: string | undefined = activeTopic?.id;

    onApply(
      (prev) => {
        let nextTopics = prev.topics;
        if (destination === 'new' || !activeTopic) {
          const id = makeNoteId('topic');
          targetTopicId = id;
          const topic: StudyTopic = {
            id,
            subjectId: subjId,
            name: (newTitle || preview.suggestedTitle || 'Imported Note').trim(),
            noteOnly: true,
            notes: incomingNote,
            createdAt: new Date().toISOString(),
          };
          nextTopics = [...prev.topics, topic];
        } else if (destination === 'append') {
          nextTopics = prev.topics.map((t) => {
            if (t.id !== activeTopic.id) return t;
            const backedUp = pushTransformSnapshot(
              t.notes,
              'Before Import Append',
              t.notes.processingLevel || 'raw'
            );
            return { ...t, notes: mergeNotesForAppend(backedUp, incomingNote) };
          });
        } else {
          nextTopics = prev.topics.map((t) => {
            if (t.id !== activeTopic.id) return t;
            const backedUp = pushTransformSnapshot(
              t.notes,
              'Before Import Replace',
              t.notes.processingLevel || 'raw'
            );
            return {
              ...t,
              notes: {
                ...incomingNote,
                originalBackup: backedUp.originalBackup || {
                  savedAt: new Date().toISOString(),
                  reason: 'import-replace',
                  summary: t.notes.summary,
                  sections: t.notes.sections,
                  keyTerms: t.notes.keyTerms,
                  examTip: t.notes.examTip,
                  workedExample: t.notes.workedExample,
                  accentColor: t.notes.accentColor,
                  hasLegacyHtml: Boolean(t.notes.legacyHtml),
                  hasOriginalHtml: Boolean(t.notes.originalHtml),
                  preferOriginalFormat: t.notes.preferOriginalFormat,
                },
                transformSnapshots: backedUp.transformSnapshots,
              },
            };
          });
        }

        let nextCards = prev.flashcards;
        if (alsoSaveFlashcards && preview.detectedOutputs.flashcards.length > 0 && targetTopicId) {
          const nowMs = Date.now();
          const added = preview.detectedOutputs.flashcards.map((fc) => ({
            id: makeNoteId('fc'),
            subjectId: subjId,
            topicId: targetTopicId,
            sectionName: newTitle || activeTopic?.name || 'Imported',
            q: fc.front,
            a: fc.back,
            box: 1 as const,
            dueAt: nowMs,
            flagged: false,
            createdAt: new Date(nowMs).toISOString(),
          }));
          nextCards = [...prev.flashcards, ...added];
        }

        return {
          ...prev,
          topics: nextTopics,
          flashcards: nextCards,
          updatedAt: new Date().toISOString(),
        };
      },
      destination === 'new'
        ? `Imported "${(newTitle || preview.suggestedTitle).trim()}".`
        : destination === 'append'
          ? `Appended imported notes to "${activeTopic?.name}".`
          : `Replaced "${activeTopic?.name}" (original saved in backup).`,
      targetTopicId
    );

    resetAll();
    onClose();
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3 sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-label="Import notes"
    >
      <div className="sd-card flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[var(--line)] px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <Upload className="h-4 w-4 text-[var(--brand)]" />
            <div>
              <h2 className="font-display text-base font-bold text-[var(--ink)]">Import Notes</h2>
              <p className="text-xs text-[var(--mute)]">
                Drop any file, paste text, or add a link — auto-detected and previewed before saving.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              resetAll();
              onClose();
            }}
            aria-label="Close"
            className="rounded-lg p-1.5 text-[var(--mute)] hover:bg-[var(--bg)] hover:text-[var(--ink)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="grid flex-1 gap-5 overflow-y-auto p-5 lg:grid-cols-2">
          {/* Left: Add content + Processing tier */}
          <div className="space-y-4">
            <input
              ref={fileInputRef}
              type="file"
              accept=".pdf,.docx,.md,.markdown,.txt,.html,.htm,.csv,.tsv,.json,image/*"
              className="hidden"
              onChange={(e: ChangeEvent<HTMLInputElement>) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) void handleFile(file);
              }}
            />

            {/* Drop zone */}
            <div
              onDragOver={(e: DragEvent<HTMLDivElement>) => {
                e.preventDefault();
                setDragActive(true);
              }}
              onDragLeave={() => setDragActive(false)}
              onDrop={(e: DragEvent<HTMLDivElement>) => {
                e.preventDefault();
                setDragActive(false);
                const f = e.dataTransfer.files?.[0];
                if (f) void handleFile(f);
              }}
              className={`rounded-xl border-2 border-dashed p-4 text-center transition-colors ${
                dragActive
                  ? 'border-[var(--brand)] bg-[color-mix(in_srgb,var(--brand)_8%,var(--card))]'
                  : 'border-[var(--line)] bg-[var(--bg)]/50'
              }`}
            >
              <button
                type="button"
                disabled={busy}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex cursor-pointer flex-col items-center gap-1.5 text-sm font-semibold text-[var(--ink)]"
              >
                {busy ? (
                  <Loader2 className="h-5 w-5 animate-spin text-[var(--brand)]" />
                ) : (
                  <FileText className="h-5 w-5 text-[var(--brand)]" />
                )}
                <span>{fileName || 'Drop PDF, DOCX, Markdown, TXT, or image here'}</span>
                <span className="text-[11px] font-normal text-[var(--mute)]">
                  Click to browse files
                </span>
              </button>
            </div>

            {/* Paste area */}
            <div>
              <label className="mb-1 block text-xs font-semibold text-[var(--ink)]">
                Or paste notes directly
              </label>
              <textarea
                rows={7}
                value={rawText}
                onChange={(e) => {
                  setRawText(e.target.value);
                  setAiOverrideNote(null);
                }}
                onPaste={(e) => {
                  const html = e.clipboardData?.getData('text/html');
                  if (html) setSourceHtml(html);
                }}
                placeholder="Paste from Google Docs, NotebookLM, Quizlet, Gizmo, websites, Markdown, or plain text…"
                className="sd-input w-full text-sm"
              />
            </div>

            {/* Webpage URL */}
            <div className="flex gap-2">
              <div className="relative flex-1">
                <Globe className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--mute)]" />
                <input
                  type="url"
                  value={urlInput}
                  onChange={(e) => setUrlInput(e.target.value)}
                  placeholder="https:// webpage or article URL"
                  className="sd-input w-full py-1.5 pl-8 text-xs"
                />
              </div>
              <button
                type="button"
                disabled={busy || !urlInput.trim()}
                onClick={() => void handleFetchUrl()}
                className="sd-btn px-3 py-1.5 text-xs disabled:opacity-50"
              >
                Fetch
              </button>
            </div>

            {/* Detection + Specialized importers links */}
            {(rawText.trim() || fileName || urlInput.trim()) && (
              <div className="rounded-lg border border-[var(--line)] bg-[var(--bg)] px-3 py-2 text-xs text-[var(--ink)]">
                <div className="font-semibold">
                  Detected: {detection.label}
                  {pageCount ? ` (${pageCount} pages)` : ''}
                </div>
                <div className="text-[11px] text-[var(--mute)]">{detection.reason}</div>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-3 pt-1 text-xs text-[var(--mute)]">
              {onOpenNotebookLm && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenNotebookLm();
                  }}
                  className="cursor-pointer font-semibold text-[var(--brand)] hover:underline"
                >
                  Open NotebookLM Importer
                </button>
              )}
              {onOpenLegacyUniversalImport && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenLegacyUniversalImport();
                  }}
                  className="cursor-pointer font-semibold text-[var(--brand)] hover:underline"
                >
                  Quizlet / MCQs / Google Docs / Backup
                </button>
              )}
            </div>

            {error && (
              <div className="flex items-start gap-2 rounded-lg border border-[var(--bad)]/40 bg-[color-mix(in_srgb,var(--bad)_8%,var(--card))] px-3 py-2 text-xs text-[var(--bad)]">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{error}</span>
              </div>
            )}
          </div>

          {/* Right: 3-tier processing + Preview + Destination */}
          <div className="flex flex-col space-y-4">
            {/* Three-tier formatting selector */}
            <div className="space-y-1.5">
              <div className="text-xs font-semibold text-[var(--ink)]">Formatting mode</div>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setAiOverrideNote(null);
                    setProcessingLevel('smart-clean');
                  }}
                  className={
                    processingLevel === 'smart-clean' && !aiOverrideNote
                      ? 'sd-btn-pri px-2.5 py-1.5 text-xs'
                      : 'sd-btn px-2.5 py-1.5 text-xs'
                  }
                >
                  <Wand2 className="h-3 w-3" />
                  <span>Smart Clean</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAiOverrideNote(null);
                    setProcessingLevel('smart-structure');
                  }}
                  className={
                    processingLevel === 'smart-structure' && !aiOverrideNote
                      ? 'sd-btn-pri px-2.5 py-1.5 text-xs'
                      : 'sd-btn px-2.5 py-1.5 text-xs'
                  }
                >
                  <BookOpen className="h-3 w-3" />
                  <span>Smart Structure</span>
                </button>
                <button
                  type="button"
                  disabled={!preview || aiBusy}
                  onClick={() => void handleRunAiImprove()}
                  className={
                    aiOverrideNote ? 'sd-btn-pri px-2.5 py-1.5 text-xs' : 'sd-btn px-2.5 py-1.5 text-xs disabled:opacity-50'
                  }
                >
                  <Sparkles className="h-3 w-3" />
                  <span>{aiBusy ? 'Improving…' : 'AI Improve'}</span>
                </button>
              </div>
              {preview?.cleanReport.changes.length ? (
                <div className="text-[11px] text-[var(--mute)]">
                  Smart Clean: {preview.cleanReport.changes.join(' · ')}
                </div>
              ) : (
                <div className="text-[11px] text-[var(--mute)]">
                  Smart Clean fixes wraps, spacing &amp; artifacts safely without deleting uncertain content.
                </div>
              )}
            </div>

            {/* Live Preview */}
            <div className="flex-1 overflow-y-auto rounded-xl border border-[var(--line)] bg-[var(--bg)]/40 p-4" style={{ minHeight: 210, maxHeight: 320 }}>
              {!preview ? (
                <div className="flex h-full items-center justify-center text-xs text-[var(--mute)]">
                  Preview will appear here as soon as you add content.
                </div>
              ) : (
                <div className="space-y-2 text-sm text-[var(--ink)]">
                  {(preview.note.blocks || []).slice(0, 40).map((b) => {
                    if (b.type === 'heading') {
                      return (
                        <div key={b.id} className={b.level <= 2 ? 'pt-1 font-display text-base font-bold' : 'font-semibold text-[var(--brand)]'}>
                          {b.text}
                        </div>
                      );
                    }
                    if (b.type === 'callout') return <CalloutBlockView key={b.id} tone={b.tone} title={b.title} body={b.body} />;
                    if (b.type === 'collapsible') return <CollapsibleBlockView key={b.id} title={b.title} body={b.body} />;
                    if (b.type === 'code') return <CodeBlockView key={b.id} code={b.code} language={b.language} />;
                    if (b.type === 'math') return <MathBlockView key={b.id} latex={b.latex} label={b.label} />;
                    if (b.type === 'table') {
                      return (
                        <div key={b.id} className="overflow-x-auto text-xs">
                          <table className="w-full border-collapse">
                            <thead>
                              <tr>{b.headers.map((h, i) => <th key={i} className="border border-[var(--line)] bg-[var(--card)] px-2 py-1 text-left font-bold">{h}</th>)}</tr>
                            </thead>
                            <tbody>
                              {b.rows.slice(0, 6).map((r, ri) => (
                                <tr key={ri}>{r.map((c, ci) => <td key={ci} className="border border-[var(--line)] px-2 py-1">{c}</td>)}</tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      );
                    }
                    if (b.type === 'image') return <img key={b.id} src={b.src} alt={b.alt || ''} className="max-h-40 rounded-lg object-contain" />;
                    if (b.type === 'divider') return <hr key={b.id} className="border-[var(--line)]" />;
                    if (b.type === 'bullet' || b.type === 'numbered' || b.type === 'checklist') {
                      return (
                        <div key={b.id} className={`text-xs leading-relaxed ${b.type === 'bullet' && (b.indent || 0) > 0 ? 'pl-4' : ''}`}>
                          • {b.text}
                        </div>
                      );
                    }
                    if (b.type === 'flow') return <div key={b.id} className="text-xs font-medium text-[var(--brand)]">{b.steps.join(' → ')}</div>;
                    if (b.type === 'link') return <div key={b.id} className="text-xs text-[var(--brand)] underline">{b.label}</div>;
                    return <p key={b.id} className="text-xs leading-relaxed">{b.text}</p>;
                  })}
                  {(preview.note.blocks?.length || 0) > 40 && (
                    <div className="pt-1 text-[11px] text-[var(--mute)]">
                      + {(preview.note.blocks?.length || 0) - 40} more blocks will be saved.
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Destination */}
            <div className="space-y-2">
              <div className="text-xs font-semibold text-[var(--ink)]">Save to</div>
              <div className="flex flex-wrap gap-1.5">
                {activeTopic && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setDestination('append');
                        setConfirmReplace(false);
                      }}
                      className={destination === 'append' ? 'sd-btn-pri px-2.5 py-1 text-xs' : 'sd-btn px-2.5 py-1 text-xs'}
                    >
                      Append to current
                    </button>
                    <button
                      type="button"
                      onClick={() => setDestination('replace')}
                      className={destination === 'replace' ? 'sd-btn-pri px-2.5 py-1 text-xs' : 'sd-btn px-2.5 py-1 text-xs'}
                    >
                      Replace current
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setDestination('new');
                    setConfirmReplace(false);
                  }}
                  className={destination === 'new' ? 'sd-btn-pri px-2.5 py-1 text-xs' : 'sd-btn px-2.5 py-1 text-xs'}
                >
                  New note
                </button>
              </div>

              {destination === 'new' && (
                <input
                  type="text"
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  placeholder="Note title…"
                  className="sd-input w-full py-1.5 text-sm"
                />
              )}

              {destination === 'replace' && activeTopic && (
                <label className="flex cursor-pointer items-center gap-2 text-xs text-[var(--bad)]">
                  <input
                    type="checkbox"
                    checked={confirmReplace}
                    onChange={(e) => setConfirmReplace(e.target.checked)}
                    className="accent-[var(--bad)]"
                  />
                  <span>Replace "{activeTopic.name}" (original stays recoverable in backup)</span>
                </label>
              )}

              {preview && preview.detectedOutputs.flashcards.length > 0 && (
                <label className="flex cursor-pointer items-center gap-2 text-xs text-[var(--ink)]">
                  <input
                    type="checkbox"
                    checked={alsoSaveFlashcards}
                    onChange={(e) => setAlsoSaveFlashcards(e.target.checked)}
                    className="accent-[var(--brand)]"
                  />
                  <Layers className="h-3.5 w-3.5 text-[var(--brand)]" />
                  <span>Also create {preview.detectedOutputs.flashcards.length} detected flashcards</span>
                </label>
              )}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 border-t border-[var(--line)] px-5 py-3">
          <button
            type="button"
            onClick={() => {
              resetAll();
              onClose();
            }}
            className="sd-btn px-4 py-1.5 text-xs"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!preview || (destination === 'replace' && !confirmReplace)}
            onClick={handleSave}
            className="sd-btn-pri px-4 py-1.5 text-xs disabled:opacity-50"
          >
            <Check className="h-3.5 w-3.5" />
            <span>
              {destination === 'new'
                ? 'Create Note'
                : destination === 'append'
                  ? 'Append to Note'
                  : 'Replace Note'}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
