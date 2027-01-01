import { ChangeEvent, DragEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  ClipboardPaste,
  FileText,
  Globe,
  Layers,
  Loader2,
  Pencil,
  Plug,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  Wand2,
  X,
} from 'lucide-react';
import {
  NoteBlockV2,
  NoteFolder,
  NoteProcessingLevel,
  StructuredNoteData,
  StudyTopic,
  WorkspaceData,
} from '../../types';
import { getFolderBreadcrumbLabel } from '../../lib/notesExplorer';
import { isUncategorizedSubjectId, normalizeSubjectRef } from '../../domain/resources';
import { buildApiHeaders } from '../../lib/apiAuthHeaders';
import { fileToOptimizedDataUrl } from '../../lib/imageUtils';
import {
  buildUnifiedImportPreview,
  detectImportSource,
  UnifiedImportPreview,
} from '../../lib/importPipeline';
import { makeNoteId } from '../../lib/noteFormat';
import {
  BlockInsertPosition,
  blocksToStructuredNote,
  insertBlocksIntoList,
  NOTE_SCHEMA_VERSION,
  pushTransformSnapshot,
  structuredNoteToBlocks,
} from '../../lib/noteSchema';
import { parsePdfFile } from '../../lib/pdfImporter';
import { parseDocxFile } from '../../lib/smartImporter';
import {
  CalloutBlockView,
  CodeBlockView,
  CollapsibleBlockView,
  MathBlockView,
} from './NoteRichBlockView';

interface UnifiedNotesImportModalProps {
  open: boolean;
  onClose: () => void;
  workspace: WorkspaceData;
  activeSubjectId: string;
  activeTopic: StudyTopic | null;
  defaultFolderId?: string | null;
  insertAfterBlockId?: string | null;
  onApply: (updater: (prev: WorkspaceData) => WorkspaceData, message: string, targetTopicId?: string) => void;
  onOpenLegacyUniversalImport?: () => void;
  onOpenNotebookLm?: () => void;
}

type Stage = 1 | 2 | 3 | 4;
type SourceTab = 'files' | 'paste' | 'web' | 'integrations';
type DestinationMode = 'insert' | 'new' | 'replace';

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 KB';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

interface ReviewSection {
  id: string;
  heading: string;
  blocks: NoteBlockV2[];
  textPreview: string;
}

function groupBlocksIntoSections(blocks: NoteBlockV2[]): ReviewSection[] {
  const sections: ReviewSection[] = [];
  let current: ReviewSection | null = null;

  const blockToText = (b: NoteBlockV2): string => {
    if ('text' in b) return b.text;
    if (b.type === 'callout' || b.type === 'collapsible') return `${b.title ? `${b.title}: ` : ''}${b.body}`;
    if (b.type === 'code') return b.code;
    if (b.type === 'math') return b.latex;
    if (b.type === 'flow') return b.steps.join(' → ');
    if (b.type === 'link') return `${b.label} (${b.url})`;
    if (b.type === 'table') return [b.headers.join(' | '), ...b.rows.map((r) => r.join(' | '))].join('\n');
    if (b.type === 'image') return b.caption || b.alt || 'Image';
    return '';
  };

  for (const blk of blocks) {
    if (blk.type === 'heading' && blk.level <= 2) {
      current = {
        id: blk.id,
        heading: blk.text.trim() || 'Untitled section',
        blocks: [blk],
        textPreview: '',
      };
      sections.push(current);
      continue;
    }
    if (!current) {
      current = {
        id: `sec_intro_${sections.length}`,
        heading: 'Introduction / Overview',
        blocks: [],
        textPreview: '',
      };
      sections.push(current);
    }
    current.blocks.push(blk);
    const t = blockToText(blk).trim();
    if (t) current.textPreview = current.textPreview ? `${current.textPreview}\n${t}` : t;
  }

  return sections;
}

const STAGE_META: Array<{ id: Stage; label: string }> = [
  { id: 1, label: 'Add content' },
  { id: 2, label: 'Review' },
  { id: 3, label: 'Organise' },
  { id: 4, label: 'Insert or save' },
];

export function UnifiedNotesImportModal({
  open,
  onClose,
  workspace,
  activeSubjectId,
  activeTopic,
  defaultFolderId = null,
  insertAfterBlockId = null,
  onApply,
  onOpenLegacyUniversalImport,
  onOpenNotebookLm,
}: UnifiedNotesImportModalProps) {
  const [stage, setStage] = useState<Stage>(1);
  const [sourceTab, setSourceTab] = useState<SourceTab>('files');
  const [rawText, setRawText] = useState('');
  const [urlInput, setUrlInput] = useState('');
  const [fileName, setFileName] = useState('');
  const [fileSize, setFileSize] = useState<number>(0);
  const [mimeType, setMimeType] = useState('');
  const [pageCount, setPageCount] = useState<number | undefined>(undefined);
  const [sourceHtml, setSourceHtml] = useState<string | undefined>(undefined);
  const [processingLevel, setProcessingLevel] = useState<NoteProcessingLevel>('smart-clean');
  const [destination, setDestination] = useState<DestinationMode>(activeTopic ? 'insert' : 'new');
  const [insertPos, setInsertPos] = useState<BlockInsertPosition>(insertAfterBlockId ? 'cursor' : 'end');
  const [newTitle, setNewTitle] = useState('');
  const [targetSubjectId, setTargetSubjectId] = useState(
    isUncategorizedSubjectId(activeSubjectId)
      ? ''
      : activeSubjectId && activeSubjectId !== 'ALL'
      ? activeSubjectId
      : activeTopic?.subjectId ?? workspace.subjects[0]?.id ?? ''
  );
  const [targetFolderId, setTargetFolderId] = useState(defaultFolderId || '');
  const [confirmReplace, setConfirmReplace] = useState(false);
  const [alsoSaveFlashcards, setAlsoSaveFlashcards] = useState(false);
  const [excludedSectionIds, setExcludedSectionIds] = useState<Set<string>>(() => new Set());
  const [expandedSectionIds, setExpandedSectionIds] = useState<Set<string>>(() => new Set());
  const [editingSectionId, setEditingSectionId] = useState<string | null>(null);
  const [sectionTextOverrides, setSectionTextOverrides] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [showCompare, setShowCompare] = useState(false);
  const [aiOverrideNote, setAiOverrideNote] = useState<StructuredNoteData | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setDestination(activeTopic ? 'insert' : 'new');
    setInsertPos(insertAfterBlockId ? 'cursor' : 'end');
    setTargetSubjectId(
      isUncategorizedSubjectId(activeSubjectId)
        ? ''
        : activeSubjectId && activeSubjectId !== 'ALL'
        ? activeSubjectId
        : activeTopic?.subjectId ?? workspace.subjects[0]?.id ?? ''
    );
    setTargetFolderId(defaultFolderId || '');
    setConfirmReplace(false);
    setError(null);
  }, [open, activeTopic, activeSubjectId, defaultFolderId, insertAfterBlockId, workspace.subjects]);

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

  const reviewSections = useMemo(() => {
    if (!preview) return [];
    return groupBlocksIntoSections(preview.note.blocks || structuredNoteToBlocks(preview.note));
  }, [preview]);

  useEffect(() => {
    if (preview && !newTitle.trim()) {
      setNewTitle(preview.suggestedTitle);
    }
  }, [preview, newTitle]);

  const resetAll = () => {
    setStage(1);
    setSourceTab('files');
    setRawText('');
    setUrlInput('');
    setFileName('');
    setFileSize(0);
    setMimeType('');
    setPageCount(undefined);
    setSourceHtml(undefined);
    setNewTitle('');
    setTargetFolderId(defaultFolderId || '');
    setAiOverrideNote(null);
    setExcludedSectionIds(new Set());
    setExpandedSectionIds(new Set());
    setEditingSectionId(null);
    setSectionTextOverrides({});
    setError(null);
    setConfirmReplace(false);
    setAlsoSaveFlashcards(false);
  };

  const clearSource = () => {
    setRawText('');
    setFileName('');
    setFileSize(0);
    setMimeType('');
    setPageCount(undefined);
    setSourceHtml(undefined);
    setAiOverrideNote(null);
    setExcludedSectionIds(new Set());
    setSectionTextOverrides({});
    setError(null);
  };

  const handleFile = useCallback(
    async (file: File) => {
      setError(null);
      setAiOverrideNote(null);
      setFileName(file.name);
      setFileSize(file.size);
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
            setError('For full StudyWeb JSON backup restore, open Integrations → Backup / Full Importer.');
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
    },
    [onOpenLegacyUniversalImport]
  );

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
        throw new Error(
          data?.error || 'Could not fetch this URL. Private or login-walled pages cannot be imported automatically.'
        );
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
        throw new Error(
          data?.error || 'AI Improve is unavailable right now. Preserve Original, Smart Clean, and Smart Structure work offline.'
        );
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

  // Assemble final included blocks (respecting Stage 2 include/exclude & inline text edits)
  const finalBlocks = useMemo<NoteBlockV2[]>(() => {
    if (!preview) return [];
    const out: NoteBlockV2[] = [];
    for (const sec of reviewSections) {
      if (excludedSectionIds.has(sec.id)) continue;
      if (sectionTextOverrides[sec.id] !== undefined) {
        const headingBlk = sec.blocks.find((b) => b.type === 'heading' && b.level <= 2);
        if (headingBlk) out.push(headingBlk);
        for (const line of sectionTextOverrides[sec.id].split('\n')) {
          const t = line.trim();
          if (t) out.push({ id: makeNoteId('blk'), type: 'paragraph', text: t });
        }
      } else {
        out.push(...sec.blocks);
      }
    }
    return out;
  }, [preview, reviewSections, excludedSectionIds, sectionTextOverrides]);

  const includedSectionCount = reviewSections.filter((s) => !excludedSectionIds.has(s.id)).length;

  const handleSave = () => {
    if (!preview || finalBlocks.length === 0) {
      setError('Include at least one section before saving.');
      return;
    }
    if (destination === 'replace' && !confirmReplace) {
      setError('Please confirm replacing the current note first.');
      return;
    }

    const subjId =
      destination === 'new'
        ? normalizeSubjectRef(targetSubjectId)
        : normalizeSubjectRef(activeTopic?.subjectId ?? targetSubjectId);

    const incomingNote = blocksToStructuredNote(finalBlocks, preview.note);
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
            noteFolderId: targetFolderId || '',
            name: (newTitle || preview.suggestedTitle || 'Imported Note').trim(),
            noteOnly: true,
            notes: incomingNote,
            createdAt: new Date().toISOString(),
          };
          nextTopics = [...prev.topics, topic];
        } else if (destination === 'insert') {
          nextTopics = prev.topics.map((t) => {
            if (t.id !== activeTopic.id) return t;
            const backedUp = pushTransformSnapshot(
              t.notes,
              'Before Import Insert',
              t.notes.processingLevel || 'raw'
            );
            const existingBlocks =
              Array.isArray(backedUp.blocks) && backedUp.blocks.length > 0
                ? backedUp.blocks
                : structuredNoteToBlocks(backedUp);
            const mergedBlocks = insertBlocksIntoList(
              existingBlocks,
              finalBlocks,
              insertPos,
              insertAfterBlockId
            );
            return {
              ...t,
              notes: blocksToStructuredNote(mergedBlocks, backedUp),
            };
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
                  legacyHtml: t.notes.legacyHtml,
                  originalHtml: t.notes.originalHtml,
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
        : destination === 'insert'
          ? `Inserted imported content into "${activeTopic?.name}".`
          : `Replaced "${activeTopic?.name}" (original preserved in recovery backup).`,
      targetTopicId
    );

    resetAll();
    onClose();
  };

  if (!open) return null;

  const canAdvanceFrom1 = Boolean(rawText.trim()) && !busy;
  const canAdvanceFrom2 = includedSectionCount > 0;
  const allFolders: NoteFolder[] = workspace.noteFolders || [];
  const folderCandidates = allFolders
    .filter((f) => f.subjectId === targetSubjectId)
    .map((f) => ({
      id: f.id,
      label: getFolderBreadcrumbLabel(f.id, allFolders) || f.name,
    }))
    .sort((a, b) => a.label.localeCompare(b.label));

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3 sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-label="Import Centre"
    >
      <div className="sd-card flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden shadow-2xl">
        {/* Header + 4-stage stepper */}
        <div className="border-b border-[var(--line)] px-5 py-3.5">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <Upload className="h-4 w-4 text-[var(--e3)]" />
              <div>
                <h2 className="font-display text-base font-bold text-[var(--ink)]">Import Centre</h2>
                <p className="text-xs text-[var(--mute)]">
                  Preview and curate extracted content before adding it to your notes.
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
              className="cursor-pointer rounded-lg p-1.5 text-[var(--mute)] hover:bg-[var(--bg)] hover:text-[var(--ink)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <nav aria-label="Import steps" className="mt-3 flex items-center gap-1 overflow-x-auto pb-0.5">
            {STAGE_META.map((s, idx) => {
              const reached = s.id === 1 || canAdvanceFrom1;
              const isCurrent = stage === s.id;
              const isDone = stage > s.id;
              return (
                <div key={s.id} className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    disabled={!reached}
                    onClick={() => setStage(s.id)}
                    className={`flex cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                      isCurrent
                        ? 'bg-[color-mix(in_srgb,var(--e3)_12%,var(--card))] text-[var(--e3)]'
                        : isDone
                          ? 'text-[var(--ink)] hover:bg-[var(--bg)]'
                          : 'text-[var(--mute)] hover:bg-[var(--bg)]'
                    }`}
                  >
                    <span className="font-mono-num text-[11px] font-bold">
                      {isDone ? '✓' : s.id}.
                    </span>
                    <span>{s.label}</span>
                  </button>
                  {idx < STAGE_META.length - 1 && (
                    <ChevronRight className="h-3.5 w-3.5 text-[var(--line)]" aria-hidden="true" />
                  )}
                </div>
              );
            })}
          </nav>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5">
          {error && (
            <div className="mb-4 flex items-start gap-2 rounded-lg border border-[var(--bad)]/40 bg-[color-mix(in_srgb,var(--bad)_8%,var(--card))] px-3 py-2 text-xs text-[var(--bad)]">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {/* ---------- STAGE 1: ADD SOURCE ---------- */}
          {stage === 1 && (
            <div className="space-y-4">
              <div className="flex flex-wrap gap-1 border-b border-[var(--line)] pb-2" role="tablist">
                {(
                  [
                    { id: 'files', label: 'Files', icon: FileText },
                    { id: 'paste', label: 'Paste', icon: ClipboardPaste },
                    { id: 'web', label: 'Web URL', icon: Globe },
                    { id: 'integrations', label: 'Integrations', icon: Plug },
                  ] as const
                ).map((t) => {
                  const Icon = t.icon;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      role="tab"
                      aria-selected={sourceTab === t.id}
                      onClick={() => setSourceTab(t.id)}
                      className={`flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                        sourceTab === t.id
                          ? 'bg-[var(--e3)] text-[var(--pri-ink)]'
                          : 'text-[var(--ink)]/75 hover:bg-[var(--bg)]'
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5" />
                      <span>{t.label}</span>
                    </button>
                  );
                })}
              </div>

              {sourceTab === 'files' && (
                <div className="space-y-3">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".pdf,.docx,.md,.markdown,.txt,.html,.htm,.csv,.tsv,.json,image/*"
                    className="hidden"
                    onChange={(e: ChangeEvent<HTMLInputElement>) => {
                      const f = e.target.files?.[0];
                      e.target.value = '';
                      if (f) void handleFile(f);
                    }}
                  />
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
                    className={`rounded-xl border-2 border-dashed p-8 text-center transition-colors ${
                      dragActive
                        ? 'border-[var(--e3)] bg-[color-mix(in_srgb,var(--e3)_8%,var(--card))]'
                        : 'border-[var(--line)] bg-[var(--bg)]/50'
                    }`}
                  >
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => fileInputRef.current?.click()}
                      className="inline-flex cursor-pointer flex-col items-center gap-2 text-sm font-semibold text-[var(--ink)]"
                    >
                      {busy ? (
                        <Loader2 className="h-6 w-6 animate-spin text-[var(--e3)]" />
                      ) : (
                        <Upload className="h-6 w-6 text-[var(--e3)]" />
                      )}
                      <span>{busy ? 'Reading file…' : 'Drop PDF, DOCX, Markdown, TXT, HTML, or image'}</span>
                      <span className="text-xs font-normal text-[var(--mute)]">
                        or click to browse from your device
                      </span>
                    </button>
                  </div>

                  {fileName && (
                    <div className="flex items-center justify-between gap-3 rounded-xl border border-[var(--line)] bg-[var(--card)] px-4 py-2.5 text-xs">
                      <div className="min-w-0">
                        <div className="truncate font-semibold text-[var(--ink)]">{fileName}</div>
                        <div className="text-[var(--mute)]">
                          {formatBytes(fileSize)}
                          {pageCount ? ` · ${pageCount} pages` : ''}
                          {busy ? ' · Extracting…' : rawText ? ' · Ready to review' : ''}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={clearSource}
                        className="cursor-pointer rounded p-1.5 text-[var(--mute)] hover:bg-[var(--bg)] hover:text-[var(--bad)]"
                        title="Remove file"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )}
                </div>
              )}

              {sourceTab === 'paste' && (
                <div className="space-y-2">
                  <label className="block text-xs font-semibold text-[var(--ink)]">
                    Paste plain text, Markdown, tables, or rich HTML
                  </label>
                  <textarea
                    rows={10}
                    value={rawText}
                    onChange={(e) => {
                      setRawText(e.target.value);
                      setAiOverrideNote(null);
                    }}
                    onPaste={(e) => {
                      const html = e.clipboardData?.getData('text/html');
                      if (html) setSourceHtml(html);
                    }}
                    placeholder="Paste from Google Docs, websites, lecture handouts, Markdown, or class notes…"
                    className="sd-input w-full text-sm"
                  />
                </div>
              )}

              {sourceTab === 'web' && (
                <div className="space-y-3">
                  <label className="block text-xs font-semibold text-[var(--ink)]">
                    Import from a public webpage or article
                  </label>
                  <div className="flex gap-2">
                    <div className="relative flex-1">
                      <Globe className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--mute)]" />
                      <input
                        type="url"
                        value={urlInput}
                        onChange={(e) => setUrlInput(e.target.value)}
                        placeholder="https://example.com/study-guide"
                        className="sd-input w-full pl-9 text-sm"
                      />
                    </div>
                    <button
                      type="button"
                      disabled={busy || !urlInput.trim()}
                      onClick={() => void handleFetchUrl()}
                      className="sd-btn-pri px-4 text-xs disabled:opacity-50"
                    >
                      {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Fetch'}
                    </button>
                  </div>
                  <p className="text-xs text-[var(--mute)]">
                    Private, local, or login-walled URLs cannot be fetched automatically — paste their text instead.
                  </p>
                </div>
              )}

              {sourceTab === 'integrations' && (
                <div className="grid gap-3 sm:grid-cols-2">
                  {onOpenNotebookLm && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenNotebookLm();
                      }}
                      className="flex cursor-pointer flex-col items-start gap-1 rounded-xl border border-[var(--line)] bg-[var(--card)] p-4 text-left transition-colors hover:border-[var(--e3)]"
                    >
                      <span className="font-semibold text-sm text-[var(--ink)]">NotebookLM Importer</span>
                      <span className="text-xs text-[var(--mute)]">
                        Bring in structured study guides and summaries from NotebookLM.
                      </span>
                    </button>
                  )}
                  {onOpenLegacyUniversalImport && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenLegacyUniversalImport();
                      }}
                      className="flex cursor-pointer flex-col items-start gap-1 rounded-xl border border-[var(--line)] bg-[var(--card)] p-4 text-left transition-colors hover:border-[var(--e3)]"
                    >
                      <span className="font-semibold text-sm text-[var(--ink)]">
                        Google Docs · Quizlet · MCQs · Backup
                      </span>
                      <span className="text-xs text-[var(--mute)]">
                        Import flashcard decks, MCQ banks, Google Docs exports, or restore a JSON backup.
                      </span>
                    </button>
                  )}
                </div>
              )}

              {rawText.trim() && (
                <div className="flex items-center justify-between rounded-lg border border-[var(--line)] bg-[var(--bg)]/60 px-3 py-2 text-xs">
                  <div>
                    <span className="font-semibold text-[var(--ink)]">Detected: {detection.label}</span>
                    {pageCount ? ` (${pageCount} pages)` : ''}
                    <span className="ml-2 text-[var(--mute)]">{detection.reason}</span>
                  </div>
                  <button
                    type="button"
                    onClick={clearSource}
                    className="cursor-pointer text-[var(--mute)] hover:text-[var(--bad)]"
                  >
                    Clear
                  </button>
                </div>
              )}
            </div>
          )}

          {/* ---------- STAGE 2: REVIEW EXTRACTED CONTENT ---------- */}
          {stage === 2 && preview && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs text-[var(--mute)]">
                  {includedSectionCount} of {reviewSections.length} sections selected. Uncheck anything you want to skip.
                </div>
                <div className="flex items-center gap-2 text-xs">
                  <button
                    type="button"
                    onClick={() => setExcludedSectionIds(new Set())}
                    className="cursor-pointer font-medium text-[var(--e3)] hover:underline"
                  >
                    Include all
                  </button>
                  <button
                    type="button"
                    onClick={() => setExpandedSectionIds(new Set(reviewSections.map((s) => s.id)))}
                    className="cursor-pointer text-[var(--mute)] hover:text-[var(--ink)]"
                  >
                    Expand all
                  </button>
                </div>
              </div>

              {preview.warnings && preview.warnings.length > 0 && (
                <div className="rounded-lg border border-amber-400/40 bg-amber-500/10 px-3 py-2 text-xs text-[var(--ink)]">
                  {preview.warnings.join(' · ')}
                </div>
              )}

              <div className="space-y-2">
                {reviewSections.map((sec) => {
                  const included = !excludedSectionIds.has(sec.id);
                  const expanded = expandedSectionIds.has(sec.id);
                  const isEditing = editingSectionId === sec.id;
                  return (
                    <div
                      key={sec.id}
                      className={`rounded-xl border border-[var(--line)] bg-[var(--card)] transition-opacity ${
                        included ? '' : 'opacity-55'
                      }`}
                    >
                      <div className="flex items-center gap-2.5 px-3 py-2.5">
                        <input
                          type="checkbox"
                          checked={included}
                          onChange={(e) => {
                            setExcludedSectionIds((prev) => {
                              const next = new Set(prev);
                              if (e.target.checked) next.delete(sec.id);
                              else next.add(sec.id);
                              return next;
                            });
                          }}
                          className="h-4 w-4 shrink-0 cursor-pointer accent-[var(--e3)]"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            setExpandedSectionIds((prev) => {
                              const next = new Set(prev);
                              if (next.has(sec.id)) next.delete(sec.id);
                              else next.add(sec.id);
                              return next;
                            });
                          }}
                          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left text-sm font-semibold text-[var(--ink)]"
                        >
                          {expanded ? (
                            <ChevronDown className="h-4 w-4 shrink-0 text-[var(--mute)]" />
                          ) : (
                            <ChevronRight className="h-4 w-4 shrink-0 text-[var(--mute)]" />
                          )}
                          <span className="truncate">{sec.heading}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setExpandedSectionIds((prev) => new Set(prev).add(sec.id));
                            setEditingSectionId(isEditing ? null : sec.id);
                          }}
                          title="Edit extracted text"
                          className="cursor-pointer rounded p-1 text-[var(--mute)] hover:bg-[var(--bg)] hover:text-[var(--ink)]"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                      </div>

                      {expanded && (
                        <div className="border-t border-[var(--line)] px-4 py-3 text-xs leading-relaxed text-[var(--ink)]">
                          {isEditing ? (
                            <textarea
                              rows={6}
                              value={
                                sectionTextOverrides[sec.id] !== undefined
                                  ? sectionTextOverrides[sec.id]
                                  : sec.textPreview
                              }
                              onChange={(e) =>
                                setSectionTextOverrides((prev) => ({
                                  ...prev,
                                  [sec.id]: e.target.value,
                                }))
                              }
                              className="sd-input w-full text-xs"
                            />
                          ) : (
                            <div className="space-y-1.5">
                              {sec.blocks.slice(0, 20).map((b) => {
                                if (b.type === 'callout')
                                  return <CalloutBlockView key={b.id} tone={b.tone} title={b.title} body={b.body} />;
                                if (b.type === 'collapsible')
                                  return <CollapsibleBlockView key={b.id} title={b.title} body={b.body} />;
                                if (b.type === 'code')
                                  return <CodeBlockView key={b.id} code={b.code} language={b.language} />;
                                if (b.type === 'math')
                                  return <MathBlockView key={b.id} latex={b.latex} label={b.label} />;
                                if (b.type === 'image')
                                  return <img key={b.id} src={b.src} alt={b.alt || ''} className="max-h-36 rounded-lg object-contain" />;
                                if (b.type === 'table')
                                  return (
                                    <div key={b.id} className="overflow-x-auto">
                                      <table className="w-full border-collapse text-[11px]">
                                        <thead>
                                          <tr>{b.headers.map((h, i) => <th key={i} className="border border-[var(--line)] bg-[var(--bg)] px-2 py-1 text-left">{h}</th>)}</tr>
                                        </thead>
                                        <tbody>
                                          {b.rows.slice(0, 5).map((r, ri) => (
                                            <tr key={ri}>{r.map((c, ci) => <td key={ci} className="border border-[var(--line)] px-2 py-1">{c}</td>)}</tr>
                                          ))}
                                        </tbody>
                                      </table>
                                    </div>
                                  );
                                if (b.type === 'heading') return null;
                                if ('text' in b) return <p key={b.id}>{b.text}</p>;
                                return null;
                              })}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* ---------- STAGE 3: CHOOSE PROCESSING ---------- */}
          {stage === 3 && preview && (
            <div className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-3">
                {(
                  [
                    {
                      id: 'raw' as const,
                      title: 'Preserve Original',
                      desc: 'Keep extracted text and wording exactly as imported.',
                      icon: ShieldCheck,
                    },
                    {
                      id: 'smart-clean' as const,
                      title: 'Smart Clean (Default)',
                      desc: 'Fixes line wraps, spacing, and extraction noise safely without dropping uncertain text.',
                      icon: Wand2,
                    },
                    {
                      id: 'smart-structure' as const,
                      title: 'Smart Structure',
                      desc: 'Groups paragraphs into clean headings, lists, and callout boxes offline.',
                      icon: BookOpen,
                    },
                  ] as const
                ).map((opt) => {
                  const Icon = opt.icon;
                  const active = processingLevel === opt.id && !aiOverrideNote;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => {
                        setAiOverrideNote(null);
                        setProcessingLevel(opt.id);
                      }}
                      className={`flex cursor-pointer flex-col items-start gap-2 rounded-xl border p-4 text-left transition-colors ${
                        active
                          ? 'border-[var(--e3)] bg-[color-mix(in_srgb,var(--e3)_8%,var(--card))]'
                          : 'border-[var(--line)] bg-[var(--card)] hover:border-[var(--e3)]/50'
                      }`}
                    >
                      <Icon className={`h-4 w-4 ${active ? 'text-[var(--e3)]' : 'text-[var(--mute)]'}`} />
                      <div className="text-sm font-semibold text-[var(--ink)]">{opt.title}</div>
                      <p className="text-xs leading-relaxed text-[var(--mute)]">{opt.desc}</p>
                    </button>
                  );
                })}
              </div>

              {preview.cleanReport.changes.length > 0 && processingLevel !== 'raw' && !aiOverrideNote && (
                <div className="rounded-lg border border-[var(--line)] bg-[var(--bg)] px-3.5 py-2 text-xs text-[var(--ink)]">
                  Safe cleanup applied: {preview.cleanReport.changes.join(' · ')}
                </div>
              )}

              {/* Compare Original vs Processed toggle */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-[var(--ink)]">
                    Output preview ({finalBlocks.length} blocks)
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowCompare((v) => !v)}
                    className={`cursor-pointer rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                      showCompare
                        ? 'border-[var(--e3)] bg-[color-mix(in_srgb,var(--e3)_10%,var(--card))] text-[var(--e3)]'
                        : 'border-[var(--line)] text-[var(--mute)] hover:text-[var(--ink)]'
                    }`}
                  >
                    {showCompare ? 'Hide comparison' : 'Compare: Original vs. Processed'}
                  </button>
                </div>

                {showCompare && (
                  <div className="grid gap-3 md:grid-cols-2">
                    <div className="max-h-56 overflow-y-auto rounded-lg border border-[var(--line)] bg-[var(--bg)]/60 p-3">
                      <div className="mb-1.5 text-[10.5px] font-semibold tracking-wide text-[var(--mute)]">
                        Original source text
                      </div>
                      <pre className="whitespace-pre-wrap font-sans text-xs leading-relaxed text-[var(--ink)]/85">
                        {rawText.slice(0, 2800)}
                        {rawText.length > 2800 ? '\n… (truncated in preview)' : ''}
                      </pre>
                    </div>
                    <div className="max-h-56 overflow-y-auto rounded-lg border border-[var(--line)] bg-[var(--card)] p-3">
                      <div className="mb-1.5 text-[10.5px] font-semibold tracking-wide text-[var(--e3)]">
                        Processed ({aiOverrideNote ? 'AI Improve' : processingLevel})
                      </div>
                      <div className="space-y-1.5 text-xs leading-relaxed text-[var(--ink)]">
                        {finalBlocks.slice(0, 25).map((b) => {
                          if (b.type === 'heading') {
                            return (
                              <div key={b.id} className="font-display font-bold text-[var(--ink)]">
                                {b.text}
                              </div>
                            );
                          }
                          if (b.type === 'callout') {
                            return <CalloutBlockView key={b.id} tone={b.tone} title={b.title} body={b.body} />;
                          }
                          if (b.type === 'table') {
                            return (
                              <div key={b.id} className="text-[11px] text-[var(--mute)]">
                                Table ({b.headers.length} columns × {b.rows.length} rows)
                              </div>
                            );
                          }
                          if (b.type === 'math') {
                            return <MathBlockView key={b.id} latex={b.latex} label={b.label} />;
                          }
                          if (b.type === 'code') {
                            return <CodeBlockView key={b.id} code={b.code} language={b.language} />;
                          }
                          if ('text' in b) {
                            return (
                              <p key={b.id}>
                                {b.type === 'bullet' ? '• ' : ''}
                                {b.text}
                              </p>
                            );
                          }
                          return null;
                        })}
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Separate optional AI Improve action with explicit notice */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--line)] bg-[var(--card)] px-4 py-3">
                <div>
                  <div className="flex items-center gap-1.5 text-sm font-semibold text-[var(--ink)]">
                    <Sparkles className="h-4 w-4 text-[var(--e2)]" />
                    <span>Optional AI Improve</span>
                  </div>
                  <p className="mt-0.5 text-xs text-[var(--mute)]">
                    Rewrites and restructures content using AI. Only runs if you click below — original wording stays recoverable.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={aiBusy}
                  onClick={() => void handleRunAiImprove()}
                  className={aiOverrideNote ? 'sd-btn-pri px-3 py-1.5 text-xs' : 'sd-btn px-3 py-1.5 text-xs disabled:opacity-50'}
                >
                  {aiBusy ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      <span>Improving…</span>
                    </>
                  ) : aiOverrideNote ? (
                    'AI Improve Applied'
                  ) : (
                    'Run AI Improve'
                  )}
                </button>
              </div>
            </div>
          )}

          {/* ---------- STAGE 4: INSERT OR SAVE ---------- */}
          {stage === 4 && preview && (
            <div className="space-y-4">
              <div className={`grid gap-2.5 ${activeTopic ? 'sm:grid-cols-2 lg:grid-cols-4' : 'sm:grid-cols-1'}`}>
                <button
                  type="button"
                  onClick={() => {
                    setDestination('new');
                    setConfirmReplace(false);
                  }}
                  className={`cursor-pointer rounded-xl border p-3.5 text-left transition-colors ${
                    destination === 'new'
                      ? 'border-[var(--e3)] bg-[color-mix(in_srgb,var(--e3)_8%,var(--card))]'
                      : 'border-[var(--line)] bg-[var(--card)] hover:border-[var(--e3)]/50'
                  }`}
                >
                  <div className="text-sm font-semibold text-[var(--ink)]">Create new note</div>
                  <div className="mt-0.5 text-xs text-[var(--mute)]">
                    Choose subject &amp; title
                  </div>
                </button>
                {activeTopic && (
                  <button
                    type="button"
                    onClick={() => {
                      setDestination('insert');
                      setInsertPos(insertAfterBlockId ? 'cursor' : 'beginning');
                      setConfirmReplace(false);
                    }}
                    className={`cursor-pointer rounded-xl border p-3.5 text-left transition-colors ${
                      destination === 'insert' && insertPos !== 'end'
                        ? 'border-[var(--e3)] bg-[color-mix(in_srgb,var(--e3)_8%,var(--card))]'
                        : 'border-[var(--line)] bg-[var(--card)] hover:border-[var(--e3)]/50'
                    }`}
                  >
                    <div className="text-sm font-semibold text-[var(--ink)]">Insert into current note</div>
                    <div className="mt-0.5 truncate text-xs text-[var(--mute)]">
                      {insertAfterBlockId ? 'At cursor or beginning' : 'At beginning'}
                    </div>
                  </button>
                )}
                {activeTopic && (
                  <button
                    type="button"
                    onClick={() => {
                      setDestination('insert');
                      setInsertPos('end');
                      setConfirmReplace(false);
                    }}
                    className={`cursor-pointer rounded-xl border p-3.5 text-left transition-colors ${
                      destination === 'insert' && insertPos === 'end'
                        ? 'border-[var(--e3)] bg-[color-mix(in_srgb,var(--e3)_8%,var(--card))]'
                        : 'border-[var(--line)] bg-[var(--card)] hover:border-[var(--e3)]/50'
                    }`}
                  >
                    <div className="text-sm font-semibold text-[var(--ink)]">Append to current note</div>
                    <div className="mt-0.5 truncate text-xs text-[var(--mute)]">
                      Add cleanly at the end
                    </div>
                  </button>
                )}
                {activeTopic && (
                  <button
                    type="button"
                    onClick={() => setDestination('replace')}
                    className={`cursor-pointer rounded-xl border p-3.5 text-left transition-colors ${
                      destination === 'replace'
                        ? 'border-[var(--bad)] bg-[color-mix(in_srgb,var(--bad)_8%,var(--card))]'
                        : 'border-[var(--line)] bg-[var(--card)] hover:border-[var(--bad)]/50'
                    }`}
                  >
                    <div className="text-sm font-semibold text-[var(--ink)]">Replace current note</div>
                    <div className="mt-0.5 text-xs text-[var(--mute)]">
                      Saves full backup first
                    </div>
                  </button>
                )}
              </div>

              {destination === 'insert' && insertPos !== 'end' && activeTopic && (
                <div className="space-y-1.5">
                  <div className="text-xs font-semibold text-[var(--ink)]">Insert position in "{activeTopic.name}"</div>
                  <div className="flex flex-wrap gap-2">
                    {(
                      [
                        { id: 'cursor' as const, label: 'At cursor', disabled: !insertAfterBlockId },
                        { id: 'beginning' as const, label: 'Beginning', disabled: false },
                      ] as const
                    ).map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        disabled={p.disabled}
                        onClick={() => setInsertPos(p.id)}
                        className={`cursor-pointer rounded-lg border px-3 py-1.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-40 ${
                          insertPos === p.id
                            ? 'border-[var(--e3)] bg-[color-mix(in_srgb,var(--e3)_10%,var(--card))] text-[var(--e3)]'
                            : 'border-[var(--line)] text-[var(--ink)]'
                        }`}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {destination === 'new' && (
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="block space-y-1 sm:col-span-2">
                    <span className="text-xs font-semibold text-[var(--ink)]">Note title</span>
                    <input
                      type="text"
                      value={newTitle}
                      onChange={(e) => setNewTitle(e.target.value)}
                      placeholder="Imported note title…"
                      className="sd-input w-full text-sm"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="text-xs font-semibold text-[var(--ink)]">Subject</span>
                    <select
                      value={targetSubjectId}
                      onChange={(e) => {
                        setTargetSubjectId(e.target.value);
                        setTargetFolderId('');
                      }}
                      className="sd-input w-full text-sm"
                    >
                      <option value="">Uncategorized (No subject)</option>
                      {workspace.subjects.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block space-y-1">
                    <span className="text-xs font-semibold text-[var(--ink)]">Folder (optional)</span>
                    <select
                      value={targetFolderId}
                      onChange={(e) => setTargetFolderId(e.target.value)}
                      className="sd-input w-full text-sm"
                    >
                      <option value="">Root folder</option>
                      {folderCandidates.map((f) => (
                        <option key={f.id} value={f.id}>
                          {f.label}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              )}

              {destination === 'replace' && activeTopic && (
                <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-[var(--bad)]/40 bg-[color-mix(in_srgb,var(--bad)_6%,var(--card))] p-3 text-xs text-[var(--bad)]">
                  <input
                    type="checkbox"
                    checked={confirmReplace}
                    onChange={(e) => setConfirmReplace(e.target.checked)}
                    className="mt-0.5 accent-[var(--bad)]"
                  />
                  <span>
                    I understand this will replace the current body of "{activeTopic.name}". A full lossless backup will be saved first so it remains recoverable.
                  </span>
                </label>
              )}

              {preview.detectedOutputs.flashcards.length > 0 && (
                <label className="flex cursor-pointer items-center gap-2 text-xs text-[var(--ink)]">
                  <input
                    type="checkbox"
                    checked={alsoSaveFlashcards}
                    onChange={(e) => setAlsoSaveFlashcards(e.target.checked)}
                    className="accent-[var(--e3)]"
                  />
                  <Layers className="h-3.5 w-3.5 text-[var(--e3)]" />
                  <span>Also create {preview.detectedOutputs.flashcards.length} detected flashcards</span>
                </label>
              )}

              <div className="rounded-lg border border-[var(--line)] bg-[var(--bg)]/60 px-3.5 py-2 text-xs text-[var(--mute)]">
                Ready to save {finalBlocks.length} blocks across {includedSectionCount} section{includedSectionCount === 1 ? '' : 's'}.
              </div>
            </div>
          )}
        </div>

        {/* Footer with Back / Next / Save */}
        <div className="flex items-center justify-between gap-2 border-t border-[var(--line)] px-5 py-3">
          <div>
            {stage > 1 ? (
              <button
                type="button"
                onClick={() => setStage((s) => (s - 1) as Stage)}
                className="sd-btn px-3 py-1.5 text-xs"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>Back</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  resetAll();
                  onClose();
                }}
                className="sd-btn px-3 py-1.5 text-xs"
              >
                Cancel
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            {stage < 4 ? (
              <button
                type="button"
                disabled={(stage === 1 && !canAdvanceFrom1) || (stage === 2 && !canAdvanceFrom2)}
                onClick={() => setStage((s) => (s + 1) as Stage)}
                className="sd-btn-pri px-4 py-1.5 text-xs disabled:opacity-45"
              >
                <span>Continue</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            ) : (
              <button
                type="button"
                disabled={
                  !preview ||
                  finalBlocks.length === 0 ||
                  (destination === 'replace' && !confirmReplace)
                }
                onClick={handleSave}
                className="sd-btn-pri px-4 py-1.5 text-xs disabled:opacity-45"
              >
                <Check className="h-3.5 w-3.5" />
                <span>
                  {destination === 'new'
                    ? 'Create Note'
                    : destination === 'insert'
                      ? insertPos === 'end'
                        ? 'Append to Note'
                        : 'Insert into Note'
                      : 'Replace Note'}
                </span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
