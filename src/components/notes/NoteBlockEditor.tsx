import { ChangeEvent, ClipboardEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Bold,
  BookOpen,
  Check,
  CheckSquare,
  ChevronDown,
  Code2,
  GitBranch,
  Heading2,
  Heading3,
  Highlighter,
  ImagePlus,
  Italic,
  Lightbulb,
  Link2,
  List,
  ListOrdered,
  Minus,
  Plus,
  Quote,
  RotateCcw,
  Sigma,
  Sparkles,
  Table2,
  Trash2,
  Type,
  Underline,
  Wand2,
} from 'lucide-react';
import {
  NoteBlockV2,
  NoteCalloutTone,
  StructuredNoteData,
} from '../../types';
import { buildApiHeaders } from '../../lib/apiAuthHeaders';
import { extractClipboardImageFiles, fileToOptimizedDataUrl } from '../../lib/imageUtils';
import { applySmartClean, applySmartStructure } from '../../lib/importPipeline';
import { makeNoteId } from '../../lib/noteFormat';
import {
  blocksToStructuredNote,
  extractPlainTextFromNote,
  NOTE_SCHEMA_VERSION,
  pushTransformSnapshot,
  restoreTransformSnapshot,
  structuredNoteToBlocks,
} from '../../lib/noteSchema';
import {
  CalloutBlockView,
  CodeBlockView,
  CollapsibleBlockView,
  getCalloutToneMeta,
  MathBlockView,
} from './NoteRichBlockView';

interface NoteBlockEditorProps {
  topicId: string;
  topicName: string;
  notes: StructuredNoteData;
  onChangeTopicName: (name: string) => void;
  onChangeNotes: (next: StructuredNoteData) => void;
  onMakeFlashcards?: () => void;
}

const CALLOUT_TONES: NoteCalloutTone[] = [
  'key-fact',
  'definition',
  'warning',
  'example',
  'tip',
  'formula',
  'quote',
];

function createBlock(type: NoteBlockV2['type'], tone?: NoteCalloutTone): NoteBlockV2 {
  const id = makeNoteId('blk');
  switch (type) {
    case 'heading':
      return { id, type: 'heading', level: 2, text: '' };
    case 'paragraph':
      return { id, type: 'paragraph', text: '' };
    case 'bullet':
      return { id, type: 'bullet', text: '', indent: 0 };
    case 'numbered':
      return { id, type: 'numbered', text: '', index: 1 };
    case 'checklist':
      return { id, type: 'checklist', text: '', checked: false };
    case 'callout':
      return { id, type: 'callout', tone: tone || 'key-fact', title: '', body: '' };
    case 'table':
      return { id, type: 'table', headers: ['Column 1', 'Column 2'], rows: [['', '']], caption: '' };
    case 'math':
      return { id, type: 'math', latex: '', label: '', display: true };
    case 'code':
      return { id, type: 'code', language: 'text', code: '' };
    case 'image':
      return { id, type: 'image', src: '', alt: '', caption: '', width: 'lg' };
    case 'flow':
      return { id, type: 'flow', steps: ['Step 1', 'Step 2', 'Step 3'], caption: '' };
    case 'collapsible':
      return { id, type: 'collapsible', title: 'Expandable section', body: '', defaultOpen: false };
    case 'link':
      return { id, type: 'link', label: '', url: '', note: '' };
    case 'divider':
      return { id, type: 'divider' };
  }
}

export function NoteBlockEditor({
  topicId,
  topicName,
  notes,
  onChangeTopicName,
  onChangeNotes,
  onMakeFlashcards,
}: NoteBlockEditorProps) {
  const initialBlocks = useMemo(() => {
    const existing =
      Array.isArray(notes.blocks) && notes.blocks.length > 0
        ? notes.blocks
        : structuredNoteToBlocks(notes);
    return existing.length > 0 ? existing : [createBlock('paragraph')];
    // Re-initialize only when switching topics
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [topicId]);

  const [blocks, setBlocks] = useState<NoteBlockV2[]>(initialBlocks);
  const [activeBlockId, setActiveBlockId] = useState<string | null>(initialBlocks[0]?.id || null);
  const [insertMenuOpen, setInsertMenuOpen] = useState(false);
  const [slashFilter, setSlashFilter] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<'saved' | 'saving'>('saved');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [aiBusy, setAiBusy] = useState(false);
  const [showKeyTerms, setShowKeyTerms] = useState(false);
  const [undoStack, setUndoStack] = useState<NoteBlockV2[][]>([]);

  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const commitTimerRef = useRef<number | null>(null);
  const latestNotesRef = useRef(notes);
  latestNotesRef.current = notes;

  // Reset editor cleanly when switching to a different topic
  useEffect(() => {
    setBlocks(initialBlocks);
    setActiveBlockId(initialBlocks[0]?.id || null);
    setUndoStack([]);
    setInsertMenuOpen(false);
    setSlashFilter(null);
    setStatusMsg(null);
  }, [topicId, initialBlocks]);

  const commitBlocks = useCallback(
    (nextBlocks: NoteBlockV2[], immediate = false) => {
      setSaveState('saving');
      const run = () => {
        const nextNote = blocksToStructuredNote(nextBlocks, latestNotesRef.current);
        onChangeNotes(nextNote);
        setSaveState('saved');
      };
      if (commitTimerRef.current) window.clearTimeout(commitTimerRef.current);
      if (immediate) {
        run();
      } else {
        commitTimerRef.current = window.setTimeout(run, 220);
      }
    },
    [onChangeNotes]
  );

  useEffect(() => {
    return () => {
      if (commitTimerRef.current) window.clearTimeout(commitTimerRef.current);
    };
  }, []);

  const updateBlocks = useCallback(
    (updater: (prev: NoteBlockV2[]) => NoteBlockV2[], opts?: { recordUndo?: boolean; immediate?: boolean }) => {
      setBlocks((prev) => {
        if (opts?.recordUndo) {
          setUndoStack((s) => [prev.map((b) => ({ ...b })), ...s].slice(0, 20));
        }
        const next = updater(prev);
        commitBlocks(next, Boolean(opts?.immediate));
        return next;
      });
    },
    [commitBlocks]
  );

  const handleUndo = useCallback(() => {
    setUndoStack((stack) => {
      if (stack.length === 0) return stack;
      const [prev, ...rest] = stack;
      setBlocks(prev);
      commitBlocks(prev, true);
      setStatusMsg('Undid last change.');
      return rest;
    });
  }, [commitBlocks]);

  const insertBlockAfter = useCallback(
    (afterId: string | null, newBlk: NoteBlockV2) => {
      updateBlocks(
        (prev) => {
          if (!afterId) return [...prev, newBlk];
          const idx = prev.findIndex((b) => b.id === afterId);
          if (idx < 0) return [...prev, newBlk];
          const copy = [...prev];
          copy.splice(idx + 1, 0, newBlk);
          return copy;
        },
        { recordUndo: true, immediate: true }
      );
      setActiveBlockId(newBlk.id);
      setInsertMenuOpen(false);
      setSlashFilter(null);
    },
    [updateBlocks]
  );

  const moveBlock = (id: string, dir: -1 | 1) => {
    updateBlocks(
      (prev) => {
        const idx = prev.findIndex((b) => b.id === id);
        const target = idx + dir;
        if (idx < 0 || target < 0 || target >= prev.length) return prev;
        const copy = [...prev];
        const [item] = copy.splice(idx, 1);
        copy.splice(target, 0, item);
        return copy;
      },
      { recordUndo: true, immediate: true }
    );
  };

  const deleteBlock = (id: string) => {
    updateBlocks(
      (prev) => {
        const next = prev.filter((b) => b.id !== id);
        return next.length > 0 ? next : [createBlock('paragraph')];
      },
      { recordUndo: true, immediate: true }
    );
  };

  const wrapSelectionInline = (before: string, after: string) => {
    const active = document.activeElement;
    if (
      active instanceof HTMLTextAreaElement ||
      active instanceof HTMLInputElement
    ) {
      const start = active.selectionStart ?? active.value.length;
      const end = active.selectionEnd ?? active.value.length;
      const selected = active.value.slice(start, end) || 'text';
      const nextVal = `${active.value.slice(0, start)}${before}${selected}${after}${active.value.slice(end)}`;
      const blockId = active.dataset.blockId;
      if (blockId) {
        updateBlocks(
          (prev) =>
            prev.map((b) => {
              if (b.id !== blockId) return b;
              if ('text' in b) return { ...b, text: nextVal };
              if (b.type === 'callout' || b.type === 'collapsible') return { ...b, body: nextVal };
              return b;
            }),
          { recordUndo: true, immediate: true }
        );
      }
      requestAnimationFrame(() => {
        active.focus();
        active.setSelectionRange(start + before.length, start + before.length + selected.length);
      });
    } else if (activeBlockId) {
      setStatusMsg('Select text inside a block to apply inline formatting.');
    }
  };

  // Tier 1: Smart Clean (default, safe, reversible)
  const handleRunSmartClean = () => {
    const snapped = pushTransformSnapshot(
      blocksToStructuredNote(blocks, notes),
      'Before Smart Clean',
      notes.processingLevel || 'raw'
    );
    const plain = extractPlainTextFromNote(snapped);
    const cleaned = applySmartClean(plain);
    if (!cleaned.changed) {
      setStatusMsg('Note is already clean — no issues detected.');
      return;
    }
    const nextNote = {
      ...snapped,
      ...applySmartStructure(cleaned.text, { preserveExistingFormatting: true }),
      processingLevel: 'smart-clean' as const,
      originalBackup: snapped.originalBackup,
      transformSnapshots: snapped.transformSnapshots,
    };
    const nextBlocks = nextNote.blocks || structuredNoteToBlocks(nextNote);
    setUndoStack((s) => [blocks, ...s].slice(0, 20));
    setBlocks(nextBlocks);
    onChangeNotes(nextNote);
    setStatusMsg(`Smart Clean: ${cleaned.changes.join(', ')}.`);
  };

  // Tier 2: Smart Structure (optional, confidence-based, reversible)
  const handleRunSmartStructure = () => {
    const snapped = pushTransformSnapshot(
      blocksToStructuredNote(blocks, notes),
      'Before Smart Structure',
      notes.processingLevel || 'smart-clean'
    );
    const plain = extractPlainTextFromNote(snapped);
    if (!plain.trim()) {
      setStatusMsg('Add some note text before structuring.');
      return;
    }
    const structured = applySmartStructure(plain, {
      preserveExistingFormatting: false,
      enableSmartHighlights: true,
    });
    const nextNote: StructuredNoteData = {
      ...snapped,
      ...structured,
      schemaVersion: NOTE_SCHEMA_VERSION,
      processingLevel: 'smart-structure',
      originalBackup: snapped.originalBackup,
      transformSnapshots: snapped.transformSnapshots,
    };
    const nextBlocks = nextNote.blocks || structuredNoteToBlocks(nextNote);
    setUndoStack((s) => [blocks, ...s].slice(0, 20));
    setBlocks(nextBlocks);
    onChangeNotes(nextNote);
    setStatusMsg('Applied Smart Structure (reversible via Restore).');
  };

  // Tier 3: AI Improve (optional explicit action via existing /api/ai/autoformat)
  const handleRunAiImprove = async () => {
    const current = blocksToStructuredNote(blocks, notes);
    const plain = extractPlainTextFromNote(current);
    if (!plain.trim()) {
      setStatusMsg('Add some note text before running AI Improve.');
      return;
    }
    setAiBusy(true);
    setStatusMsg('Running AI Improve…');
    try {
      const snapped = pushTransformSnapshot(
        current,
        'Before AI Improve',
        current.processingLevel || 'smart-clean'
      );
      const res = await fetch('/api/ai/autoformat', {
        method: 'POST',
        headers: await buildApiHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          text: plain.slice(0, 35000),
          title: topicName,
          mode: 'clean-structure',
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        note?: Partial<StructuredNoteData>;
        error?: string;
      } | null;
      if (!res.ok || !data?.note) {
        throw new Error(data?.error || 'AI Improve requires a configured AI key or service.');
      }
      const nextNote: StructuredNoteData = {
        ...snapped,
        summary: data.note.summary ?? snapped.summary,
        sections: Array.isArray(data.note.sections) ? data.note.sections : snapped.sections,
        keyTerms: Array.isArray(data.note.keyTerms) ? data.note.keyTerms : snapped.keyTerms,
        examTip: data.note.examTip ?? snapped.examTip,
        workedExample: data.note.workedExample ?? snapped.workedExample,
        schemaVersion: NOTE_SCHEMA_VERSION,
        processingLevel: 'ai-improve',
        originalBackup: snapped.originalBackup,
        transformSnapshots: snapped.transformSnapshots,
        updatedAt: new Date().toISOString(),
      };
      nextNote.blocks = structuredNoteToBlocks(nextNote);
      setUndoStack((s) => [blocks, ...s].slice(0, 20));
      setBlocks(nextNote.blocks);
      onChangeNotes(nextNote);
      setStatusMsg('AI Improve complete. Use Restore Snapshot anytime to revert.');
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'AI Improve failed.');
    } finally {
      setAiBusy(false);
    }
  };

  const handleRestoreSnapshot = () => {
    const restored = restoreTransformSnapshot(notes);
    if (!restored) return;
    const nextBlocks = restored.blocks || structuredNoteToBlocks(restored);
    setBlocks(nextBlocks);
    onChangeNotes(restored);
    setStatusMsg('Restored previous note snapshot.');
  };

  const handleImageFileSelected = async (file: File) => {
    try {
      const optimized = await fileToOptimizedDataUrl(file);
      insertBlockAfter(activeBlockId, {
        id: makeNoteId('blk'),
        type: 'image',
        src: optimized.dataUrl,
        alt: file.name.replace(/\.[^.]+$/, ''),
        caption: '',
        width: 'lg',
      });
      setStatusMsg('Image inserted.');
    } catch {
      setStatusMsg('Could not process that image file.');
    }
  };

  const handlePaste = (e: ClipboardEvent<HTMLDivElement>) => {
    const files = extractClipboardImageFiles(e.clipboardData);
    if (files.length > 0) {
      e.preventDefault();
      void handleImageFileSelected(files[0]);
    }
  };

  const insertOptions: Array<{
    label: string;
    desc: string;
    icon: typeof Type;
    create: () => NoteBlockV2;
  }> = [
    { label: 'Heading', desc: 'Major section', icon: Heading2, create: () => createBlock('heading') },
    {
      label: 'Subheading',
      desc: 'Subsection',
      icon: Heading3,
      create: () => ({ id: makeNoteId('blk'), type: 'heading', level: 3, text: '' }),
    },
    { label: 'Paragraph', desc: 'Body text', icon: Type, create: () => createBlock('paragraph') },
    { label: 'Bullet list', desc: 'Unordered point', icon: List, create: () => createBlock('bullet') },
    { label: 'Numbered', desc: 'Ordered step', icon: ListOrdered, create: () => createBlock('numbered') },
    { label: 'Checklist', desc: 'Interactive task', icon: CheckSquare, create: () => createBlock('checklist') },
    { label: 'Key Fact', desc: 'Highlighted takeaway', icon: Sparkles, create: () => createBlock('callout', 'key-fact') },
    { label: 'Definition', desc: 'Term meaning box', icon: BookOpen, create: () => createBlock('callout', 'definition') },
    { label: 'Warning', desc: 'Common mistake', icon: AlertTriangle, create: () => createBlock('callout', 'warning') },
    { label: 'Example', desc: 'Worked or case study', icon: Lightbulb, create: () => createBlock('callout', 'example') },
    { label: 'Quote', desc: 'Source / citation', icon: Quote, create: () => createBlock('callout', 'quote') },
    { label: 'Collapsible', desc: 'Expandable section', icon: ChevronDown, create: () => createBlock('collapsible') },
    { label: 'Table', desc: 'Comparison grid', icon: Table2, create: () => createBlock('table') },
    { label: 'Equation', desc: 'KaTeX math formula', icon: Sigma, create: () => createBlock('math') },
    { label: 'Code block', desc: 'Formatted code', icon: Code2, create: () => createBlock('code') },
    { label: 'Process flow', desc: 'Step → step chain', icon: GitBranch, create: () => createBlock('flow') },
    { label: 'Link', desc: 'External reference', icon: Link2, create: () => createBlock('link') },
    { label: 'Divider', desc: 'Section separator', icon: Minus, create: () => createBlock('divider') },
  ];

  const filteredSlashOptions =
    slashFilter === null
      ? []
      : insertOptions.filter(
          (o) =>
            o.label.toLowerCase().includes(slashFilter.toLowerCase()) ||
            o.desc.toLowerCase().includes(slashFilter.toLowerCase())
        );

  return (
    <div className="space-y-4" onPaste={handlePaste}>
      <input
        ref={imageInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e: ChangeEvent<HTMLInputElement>) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) void handleImageFileSelected(file);
        }}
      />

      {/* Quiet unified editor toolbar */}
      <div className="sticky top-0 z-20 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--line)] bg-[var(--card)]/95 px-3 py-2 backdrop-blur">
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            title="Bold (**text**)"
            onClick={() => wrapSelectionInline('**', '**')}
            className="rounded-md p-1.5 text-[var(--mute)] hover:bg-[var(--bg)] hover:text-[var(--ink)]"
          >
            <Bold className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            title="Italic (*text*)"
            onClick={() => wrapSelectionInline('*', '*')}
            className="rounded-md p-1.5 text-[var(--mute)] hover:bg-[var(--bg)] hover:text-[var(--ink)]"
          >
            <Italic className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            title="Underline (__text__)"
            onClick={() => wrapSelectionInline('<u>', '</u>')}
            className="rounded-md p-1.5 text-[var(--mute)] hover:bg-[var(--bg)] hover:text-[var(--ink)]"
          >
            <Underline className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            title="Highlight (==text==)"
            onClick={() => wrapSelectionInline('==', '==')}
            className="rounded-md p-1.5 text-[var(--mute)] hover:bg-[var(--bg)] hover:text-[var(--ink)]"
          >
            <Highlighter className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            title="Inline Equation ($x^2$)"
            onClick={() => wrapSelectionInline('$', '$')}
            className="rounded-md p-1.5 text-[var(--mute)] hover:bg-[var(--bg)] hover:text-[var(--ink)]"
          >
            <Sigma className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            title="Insert Image (or Ctrl+V)"
            onClick={() => imageInputRef.current?.click()}
            className="rounded-md p-1.5 text-[var(--mute)] hover:bg-[var(--bg)] hover:text-[var(--ink)]"
          >
            <ImagePlus className="h-3.5 w-3.5" />
          </button>
          <span className="mx-1 h-4 w-px bg-[var(--line)]" aria-hidden="true" />
          <div className="relative">
            <button
              type="button"
              onClick={() => setInsertMenuOpen((v) => !v)}
              className="sd-btn px-2.5 py-1 text-xs font-semibold"
            >
              <Plus className="h-3.5 w-3.5 text-[var(--brand)]" />
              <span>Insert</span>
            </button>
            {insertMenuOpen && (
              <div className="sd-card absolute left-0 z-30 mt-1.5 grid max-h-80 w-72 grid-cols-2 gap-1 overflow-y-auto p-2 shadow-lg">
                {insertOptions.map((opt) => {
                  const Icon = opt.icon;
                  return (
                    <button
                      key={opt.label}
                      type="button"
                      onClick={() => insertBlockAfter(activeBlockId, opt.create())}
                      className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs hover:bg-[var(--bg)]"
                    >
                      <Icon className="h-3.5 w-3.5 shrink-0 text-[var(--brand)]" />
                      <div className="min-w-0">
                        <div className="truncate font-semibold text-[var(--ink)]">{opt.label}</div>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
          {undoStack.length > 0 && (
            <button
              type="button"
              onClick={handleUndo}
              title="Undo"
              className="rounded-md p-1.5 text-[var(--mute)] hover:bg-[var(--bg)] hover:text-[var(--ink)]"
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        {/* Three-tier formatting controls + quiet autosave */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={handleRunSmartClean}
            title="Safe, reversible cleanup of wraps, spacing, and extraction noise"
            className="sd-btn px-2.5 py-1 text-xs"
          >
            <Wand2 className="h-3 w-3 text-[var(--brand)]" />
            <span>Smart Clean</span>
          </button>
          <button
            type="button"
            onClick={handleRunSmartStructure}
            title="Optional confidence-based structuring into headings and callouts"
            className="sd-btn px-2.5 py-1 text-xs"
          >
            <Sparkles className="h-3 w-3 text-[var(--e3)]" />
            <span>Structure</span>
          </button>
          <button
            type="button"
            disabled={aiBusy}
            onClick={() => void handleRunAiImprove()}
            title="Optional separate AI rewrite/improve (reversible)"
            className="sd-btn px-2.5 py-1 text-xs disabled:opacity-50"
          >
            <Sparkles className="h-3 w-3 text-[var(--e2)]" />
            <span>{aiBusy ? 'Improving…' : 'AI Improve'}</span>
          </button>
          {notes.transformSnapshots && notes.transformSnapshots.length > 0 && (
            <button
              type="button"
              onClick={handleRestoreSnapshot}
              title="Restore note before last transform"
              className="sd-btn px-2 py-1 text-xs text-[var(--mute)]"
            >
              <RotateCcw className="h-3 w-3" />
              <span>Restore</span>
            </button>
          )}
          <span className="ml-1 inline-flex items-center gap-1 text-[11px] font-medium text-[var(--mute)]">
            <Check className="h-3 w-3" />
            {saveState === 'saving' ? 'Saving…' : 'Saved'}
          </span>
        </div>
      </div>

      {statusMsg && (
        <div className="flex items-center justify-between rounded-lg border border-[var(--line)] bg-[var(--bg)] px-3 py-1.5 text-xs text-[var(--ink)]">
          <span>{statusMsg}</span>
          <button
            type="button"
            onClick={() => setStatusMsg(null)}
            className="ml-2 cursor-pointer text-[var(--mute)] hover:text-[var(--ink)]"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Generous distraction-free note canvas */}
      <div className="mx-auto max-w-4xl space-y-2 rounded-2xl border border-[var(--line)] bg-[var(--card)] p-5 sm:p-8">
        {/* Editable Note Title */}
        <input
          type="text"
          value={topicName}
          onChange={(e) => onChangeTopicName(e.target.value)}
          placeholder="Untitled note"
          className="w-full bg-transparent font-display text-2xl font-extrabold tracking-tight text-[var(--ink)] outline-none placeholder:text-[var(--mute)] sm:text-3xl"
        />
        <p className="pb-2 text-xs text-[var(--mute)]">
          Type <code className="rounded bg-[var(--bg)] px-1 py-0.5">/</code> inside any line to insert headings, callouts, tables, equations, collapsible sections, or paste images directly.
        </p>

        {/* Block list */}
        <div className="space-y-2.5">
          {blocks.map((blk, idx) => {
            const isActive = blk.id === activeBlockId;
            return (
              <div
                key={blk.id}
                onFocus={() => setActiveBlockId(blk.id)}
                onClick={() => setActiveBlockId(blk.id)}
                className={`group relative rounded-lg px-2 py-1 transition-colors ${
                  isActive ? 'bg-[color-mix(in_srgb,var(--brand)_3%,transparent)]' : ''
                }`}
              >
                {/* Hover block controls */}
                <div className="mb-1 flex items-center justify-end gap-0.5 opacity-60 transition-opacity group-hover:opacity-100 sm:absolute sm:right-2 sm:top-1 sm:z-10 sm:mb-0">
                  <button
                    type="button"
                    aria-label="Move up"
                    disabled={idx === 0}
                    onClick={() => moveBlock(blk.id, -1)}
                    className="rounded p-1 text-[var(--mute)] hover:bg-[var(--bg)] hover:text-[var(--ink)] disabled:opacity-30"
                  >
                    <ArrowUp className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    aria-label="Move down"
                    disabled={idx === blocks.length - 1}
                    onClick={() => moveBlock(blk.id, 1)}
                    className="rounded p-1 text-[var(--mute)] hover:bg-[var(--bg)] hover:text-[var(--ink)] disabled:opacity-30"
                  >
                    <ArrowDown className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    aria-label="Add block below"
                    onClick={() => insertBlockAfter(blk.id, createBlock('paragraph'))}
                    className="rounded p-1 text-[var(--mute)] hover:bg-[var(--bg)] hover:text-[var(--ink)]"
                  >
                    <Plus className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    aria-label="Delete block"
                    onClick={() => deleteBlock(blk.id)}
                    className="rounded p-1 text-[var(--mute)] hover:bg-[var(--bg)] hover:text-[var(--bad)]"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>

                {/* Block content */}
                {blk.type === 'heading' && (
                  <input
                    data-block-id={blk.id}
                    type="text"
                    value={blk.text}
                    placeholder={blk.level <= 2 ? 'Section heading…' : 'Subheading…'}
                    onChange={(e) => {
                      const val = e.target.value;
                      updateBlocks((prev) =>
                        prev.map((b) => (b.id === blk.id && b.type === 'heading' ? { ...b, text: val } : b))
                      );
                    }}
                    className={`w-full bg-transparent pr-24 font-display font-bold text-[var(--ink)] outline-none placeholder:text-[var(--mute)] ${
                      blk.level <= 2
                        ? 'mt-3 border-b border-[var(--line)] pb-1 text-xl'
                        : 'mt-1 text-base text-[var(--note-accent,var(--brand))]'
                    }`}
                  />
                )}

                {(blk.type === 'paragraph' ||
                  blk.type === 'bullet' ||
                  blk.type === 'numbered' ||
                  blk.type === 'checklist') && (
                  <div
                    className={`flex items-start gap-2 ${
                      blk.type === 'bullet' && (blk.indent || 0) > 0 ? 'pl-6' : ''
                    }`}
                  >
                    {blk.type === 'bullet' && (
                      <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--brand)]" />
                    )}
                    {blk.type === 'numbered' && (
                      <span className="mt-1 shrink-0 font-mono-num text-xs font-bold text-[var(--mute)]">
                        {blk.index || 1}.
                      </span>
                    )}
                    {blk.type === 'checklist' && (
                      <input
                        type="checkbox"
                        checked={blk.checked}
                        onChange={(e) =>
                          updateBlocks(
                            (prev) =>
                              prev.map((b) =>
                                b.id === blk.id && b.type === 'checklist'
                                  ? { ...b, checked: e.target.checked }
                                  : b
                              ),
                            { immediate: true }
                          )
                        }
                        className="mt-1.5 h-4 w-4 shrink-0 cursor-pointer accent-[var(--brand)]"
                      />
                    )}
                    <div className="relative min-w-0 flex-1">
                      <textarea
                        data-block-id={blk.id}
                        rows={Math.max(1, blk.text.split('\n').length)}
                        value={blk.text}
                        placeholder={
                          blk.type === 'paragraph'
                            ? 'Write notes, or type / to insert a block…'
                            : 'List item…'
                        }
                        onChange={(e) => {
                          const val = e.target.value;
                          if (val.startsWith('/')) {
                            setSlashFilter(val.slice(1));
                          } else if (slashFilter !== null && isActive) {
                            setSlashFilter(null);
                          }
                          updateBlocks((prev) =>
                            prev.map((b) =>
                              b.id === blk.id && 'text' in b ? { ...b, text: val } : b
                            )
                          );
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !e.shiftKey && blk.type !== 'paragraph') {
                            e.preventDefault();
                            insertBlockAfter(
                              blk.id,
                              blk.type === 'numbered'
                                ? { id: makeNoteId('blk'), type: 'numbered', index: (blk.index || 1) + 1, text: '' }
                                : createBlock(blk.type)
                            );
                          } else if (e.key === 'Backspace' && !blk.text && blocks.length > 1) {
                            e.preventDefault();
                            deleteBlock(blk.id);
                          }
                        }}
                        className={`w-full resize-none bg-transparent pr-24 text-[15.5px] leading-[1.65] text-[var(--ink)] outline-none placeholder:text-[var(--mute)] ${
                          blk.type === 'checklist' && blk.checked ? 'line-through opacity-60' : ''
                        }`}
                      />
                      {isActive && slashFilter !== null && filteredSlashOptions.length > 0 && (
                        <div className="sd-card absolute left-0 top-full z-30 mt-1 grid max-h-64 w-64 grid-cols-1 gap-0.5 overflow-y-auto p-1.5 shadow-lg">
                          {filteredSlashOptions.map((opt) => {
                            const Icon = opt.icon;
                            return (
                              <button
                                key={opt.label}
                                type="button"
                                onMouseDown={(ev) => {
                                  ev.preventDefault();
                                  const nextBlk = opt.create();
                                  updateBlocks(
                                    (prev) => prev.map((b) => (b.id === blk.id ? nextBlk : b)),
                                    { recordUndo: true, immediate: true }
                                  );
                                  setActiveBlockId(nextBlk.id);
                                  setSlashFilter(null);
                                }}
                                className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs hover:bg-[var(--bg)]"
                              >
                                <Icon className="h-3.5 w-3.5 text-[var(--brand)]" />
                                <span className="font-semibold text-[var(--ink)]">{opt.label}</span>
                                <span className="ml-auto text-[11px] text-[var(--mute)]">{opt.desc}</span>
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {blk.type === 'callout' && (
                  <div className="space-y-2 rounded-xl border border-[var(--line)] bg-[var(--bg)]/50 p-3">
                    <div className="flex flex-wrap items-center gap-2 pr-20">
                      <select
                        value={blk.tone}
                        onChange={(e) =>
                          updateBlocks(
                            (prev) =>
                              prev.map((b) =>
                                b.id === blk.id && b.type === 'callout'
                                  ? { ...b, tone: e.target.value as NoteCalloutTone }
                                  : b
                              ),
                            { immediate: true }
                          )
                        }
                        className="sd-input w-auto py-1 text-xs font-semibold"
                      >
                        {CALLOUT_TONES.map((t) => (
                          <option key={t} value={t}>
                            {getCalloutToneMeta(t).label}
                          </option>
                        ))}
                      </select>
                      <input
                        type="text"
                        value={blk.title || ''}
                        placeholder="Optional title…"
                        onChange={(e) =>
                          updateBlocks((prev) =>
                            prev.map((b) =>
                              b.id === blk.id && b.type === 'callout'
                                ? { ...b, title: e.target.value }
                                : b
                            )
                          )
                        }
                        className="sd-input min-w-[140px] flex-1 py-1 text-xs"
                      />
                    </div>
                    <textarea
                      data-block-id={blk.id}
                      rows={Math.max(2, blk.body.split('\n').length)}
                      value={blk.body}
                      placeholder="Callout text…"
                      onChange={(e) =>
                        updateBlocks((prev) =>
                          prev.map((b) =>
                            b.id === blk.id && b.type === 'callout' ? { ...b, body: e.target.value } : b
                          )
                        )
                      }
                      className="sd-input w-full text-sm"
                    />
                    {blk.body.trim() && (
                      <CalloutBlockView tone={blk.tone} title={blk.title} body={blk.body} />
                    )}
                  </div>
                )}

                {blk.type === 'collapsible' && (
                  <div className="space-y-2 rounded-xl border border-[var(--line)] bg-[var(--bg)]/50 p-3">
                    <input
                      type="text"
                      value={blk.title}
                      placeholder="Section title…"
                      onChange={(e) =>
                        updateBlocks((prev) =>
                          prev.map((b) =>
                            b.id === blk.id && b.type === 'collapsible'
                              ? { ...b, title: e.target.value }
                              : b
                          )
                        )
                      }
                      className="sd-input pr-20 text-sm font-semibold"
                    />
                    <textarea
                      data-block-id={blk.id}
                      rows={Math.max(2, blk.body.split('\n').length)}
                      value={blk.body}
                      placeholder="Hidden expandable details…"
                      onChange={(e) =>
                        updateBlocks((prev) =>
                          prev.map((b) =>
                            b.id === blk.id && b.type === 'collapsible'
                              ? { ...b, body: e.target.value }
                              : b
                          )
                        )
                      }
                      className="sd-input w-full text-sm"
                    />
                    {blk.body.trim() && (
                      <CollapsibleBlockView title={blk.title} body={blk.body} defaultOpen={false} />
                    )}
                  </div>
                )}

                {blk.type === 'table' && (
                  <div className="space-y-2 overflow-x-auto rounded-xl border border-[var(--line)] bg-[var(--bg)]/40 p-3">
                    <div className="flex flex-wrap items-center gap-2 pr-20">
                      <input
                        type="text"
                        value={blk.caption || ''}
                        placeholder="Optional table caption…"
                        onChange={(e) =>
                          updateBlocks((prev) =>
                            prev.map((b) =>
                              b.id === blk.id && b.type === 'table'
                                ? { ...b, caption: e.target.value }
                                : b
                            )
                          )
                        }
                        className="sd-input max-w-xs py-1 text-xs"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          updateBlocks(
                            (prev) =>
                              prev.map((b) =>
                                b.id === blk.id && b.type === 'table'
                                  ? {
                                      ...b,
                                      rows: [...b.rows, b.headers.map(() => '')],
                                    }
                                  : b
                              ),
                            { immediate: true }
                          )
                        }
                        className="sd-btn px-2 py-1 text-xs"
                      >
                        + Row
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          updateBlocks(
                            (prev) =>
                              prev.map((b) =>
                                b.id === blk.id && b.type === 'table'
                                  ? {
                                      ...b,
                                      headers: [...b.headers, `Column ${b.headers.length + 1}`],
                                      rows: b.rows.map((r) => [...r, '']),
                                    }
                                  : b
                              ),
                            { immediate: true }
                          )
                        }
                        className="sd-btn px-2 py-1 text-xs"
                      >
                        + Col
                      </button>
                    </div>
                    <table className="w-full border-collapse text-sm">
                      <thead>
                        <tr>
                          {blk.headers.map((h, ci) => (
                            <th key={ci} className="border border-[var(--line)] bg-[var(--card)] p-1">
                              <input
                                type="text"
                                value={h}
                                onChange={(e) =>
                                  updateBlocks((prev) =>
                                    prev.map((b) =>
                                      b.id === blk.id && b.type === 'table'
                                        ? {
                                            ...b,
                                            headers: b.headers.map((x, j) =>
                                              j === ci ? e.target.value : x
                                            ),
                                          }
                                        : b
                                    )
                                  )
                                }
                                className="w-full bg-transparent px-2 py-1 font-bold outline-none"
                              />
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {blk.rows.map((row, ri) => (
                          <tr key={ri}>
                            {row.map((cell, ci) => (
                              <td key={ci} className="border border-[var(--line)] bg-[var(--card)] p-1">
                                <input
                                  type="text"
                                  value={cell}
                                  onChange={(e) =>
                                    updateBlocks((prev) =>
                                      prev.map((b) =>
                                        b.id === blk.id && b.type === 'table'
                                          ? {
                                              ...b,
                                              rows: b.rows.map((r, rj) =>
                                                rj === ri
                                                  ? r.map((c, cj) => (cj === ci ? e.target.value : c))
                                                  : r
                                              ),
                                            }
                                          : b
                                      )
                                    )
                                  }
                                  className="w-full bg-transparent px-2 py-1 outline-none"
                                />
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {blk.type === 'math' && (
                  <div className="space-y-2 rounded-xl border border-[var(--line)] bg-[var(--bg)]/50 p-3">
                    <div className="flex flex-wrap gap-2 pr-20">
                      <input
                        type="text"
                        value={blk.label || ''}
                        placeholder="Equation label (optional)"
                        onChange={(e) =>
                          updateBlocks((prev) =>
                            prev.map((b) =>
                              b.id === blk.id && b.type === 'math' ? { ...b, label: e.target.value } : b
                            )
                          )
                        }
                        className="sd-input max-w-xs py-1 text-xs"
                      />
                    </div>
                    <input
                      type="text"
                      value={blk.latex}
                      placeholder="LaTeX formula e.g. E = mc^2 or \\frac{a}{b}"
                      onChange={(e) =>
                        updateBlocks((prev) =>
                          prev.map((b) =>
                            b.id === blk.id && b.type === 'math' ? { ...b, latex: e.target.value } : b
                          )
                        )
                      }
                      className="sd-input font-mono text-sm"
                    />
                    {blk.latex.trim() && <MathBlockView latex={blk.latex} label={blk.label} />}
                  </div>
                )}

                {blk.type === 'code' && (
                  <div className="space-y-2 rounded-xl border border-[var(--line)] bg-[var(--bg)]/50 p-3">
                    <input
                      type="text"
                      value={blk.language || ''}
                      placeholder="Language (e.g. python, js, sql)"
                      onChange={(e) =>
                        updateBlocks((prev) =>
                          prev.map((b) =>
                            b.id === blk.id && b.type === 'code' ? { ...b, language: e.target.value } : b
                          )
                        )
                      }
                      className="sd-input max-w-[180px] py-1 text-xs"
                    />
                    <textarea
                      rows={Math.max(3, blk.code.split('\n').length)}
                      value={blk.code}
                      placeholder="Paste or type code…"
                      onChange={(e) =>
                        updateBlocks((prev) =>
                          prev.map((b) =>
                            b.id === blk.id && b.type === 'code' ? { ...b, code: e.target.value } : b
                          )
                        )
                      }
                      className="sd-input font-mono text-xs"
                    />
                    {blk.code.trim() && <CodeBlockView code={blk.code} language={blk.language} />}
                  </div>
                )}

                {blk.type === 'image' && (
                  <div className="space-y-2 rounded-xl border border-[var(--line)] bg-[var(--bg)]/40 p-3">
                    {blk.src ? (
                      <img
                        src={blk.src}
                        alt={blk.alt || 'Note diagram'}
                        className="mx-auto max-h-96 rounded-lg object-contain"
                      />
                    ) : (
                      <button
                        type="button"
                        onClick={() => imageInputRef.current?.click()}
                        className="sd-btn w-full justify-center py-6 text-xs"
                      >
                        <ImagePlus className="h-4 w-4 text-[var(--brand)]" />
                        <span>Upload image or diagram</span>
                      </button>
                    )}
                    <input
                      type="text"
                      value={blk.caption || ''}
                      placeholder="Caption / label (optional)…"
                      onChange={(e) =>
                        updateBlocks((prev) =>
                          prev.map((b) =>
                            b.id === blk.id && b.type === 'image' ? { ...b, caption: e.target.value } : b
                          )
                        )
                      }
                      className="sd-input py-1 text-xs"
                    />
                  </div>
                )}

                {blk.type === 'flow' && (
                  <div className="space-y-2 rounded-xl border border-[var(--line)] bg-[var(--bg)]/50 p-3">
                    <input
                      type="text"
                      value={blk.steps.join(' -> ')}
                      placeholder="Step 1 -> Step 2 -> Step 3"
                      onChange={(e) =>
                        updateBlocks((prev) =>
                          prev.map((b) =>
                            b.id === blk.id && b.type === 'flow'
                              ? {
                                  ...b,
                                  steps: e.target.value.split(/\s*(?:->|→)\s*/),
                                }
                              : b
                          )
                        )
                      }
                      className="sd-input text-sm"
                    />
                    <input
                      type="text"
                      value={blk.caption || ''}
                      placeholder="Optional flowchart caption…"
                      onChange={(e) =>
                        updateBlocks((prev) =>
                          prev.map((b) =>
                            b.id === blk.id && b.type === 'flow' ? { ...b, caption: e.target.value } : b
                          )
                        )
                      }
                      className="sd-input py-1 text-xs"
                    />
                  </div>
                )}

                {blk.type === 'link' && (
                  <div className="grid gap-2 rounded-xl border border-[var(--line)] bg-[var(--bg)]/50 p-3 sm:grid-cols-2">
                    <input
                      type="text"
                      value={blk.label}
                      placeholder="Link title…"
                      onChange={(e) =>
                        updateBlocks((prev) =>
                          prev.map((b) =>
                            b.id === blk.id && b.type === 'link' ? { ...b, label: e.target.value } : b
                          )
                        )
                      }
                      className="sd-input py-1.5 text-sm"
                    />
                    <input
                      type="url"
                      value={blk.url}
                      placeholder="https://…"
                      onChange={(e) =>
                        updateBlocks((prev) =>
                          prev.map((b) =>
                            b.id === blk.id && b.type === 'link' ? { ...b, url: e.target.value } : b
                          )
                        )
                      }
                      className="sd-input py-1.5 text-sm"
                    />
                    <input
                      type="text"
                      value={blk.note || ''}
                      placeholder="Short note (optional)"
                      onChange={(e) =>
                        updateBlocks((prev) =>
                          prev.map((b) =>
                            b.id === blk.id && b.type === 'link' ? { ...b, note: e.target.value } : b
                          )
                        )
                      }
                      className="sd-input py-1.5 text-xs sm:col-span-2"
                    />
                  </div>
                )}

                {blk.type === 'divider' && <hr className="my-2 border-[var(--line)]" />}
              </div>
            );
          })}
        </div>

        {/* Bottom quick-add row */}
        <div className="flex flex-wrap items-center gap-1.5 border-t border-[var(--line)] pt-4">
          <button
            type="button"
            onClick={() => insertBlockAfter(blocks[blocks.length - 1]?.id || null, createBlock('paragraph'))}
            className="sd-btn px-2.5 py-1 text-xs"
          >
            <Plus className="h-3.5 w-3.5" /> Text
          </button>
          <button
            type="button"
            onClick={() => insertBlockAfter(blocks[blocks.length - 1]?.id || null, createBlock('heading'))}
            className="sd-btn px-2.5 py-1 text-xs"
          >
            <Heading2 className="h-3.5 w-3.5" /> Heading
          </button>
          <button
            type="button"
            onClick={() => insertBlockAfter(blocks[blocks.length - 1]?.id || null, createBlock('bullet'))}
            className="sd-btn px-2.5 py-1 text-xs"
          >
            <List className="h-3.5 w-3.5" /> Bullet
          </button>
          <button
            type="button"
            onClick={() => insertBlockAfter(blocks[blocks.length - 1]?.id || null, createBlock('callout', 'key-fact'))}
            className="sd-btn px-2.5 py-1 text-xs"
          >
            <Sparkles className="h-3.5 w-3.5" /> Key Fact
          </button>
          <button
            type="button"
            onClick={() => insertBlockAfter(blocks[blocks.length - 1]?.id || null, createBlock('table'))}
            className="sd-btn px-2.5 py-1 text-xs"
          >
            <Table2 className="h-3.5 w-3.5" /> Table
          </button>
          <button
            type="button"
            onClick={() => insertBlockAfter(blocks[blocks.length - 1]?.id || null, createBlock('collapsible'))}
            className="sd-btn px-2.5 py-1 text-xs"
          >
            <ChevronDown className="h-3.5 w-3.5" /> Collapsible
          </button>
          <button
            type="button"
            onClick={() => setShowKeyTerms((v) => !v)}
            className="ml-auto sd-btn px-2.5 py-1 text-xs"
          >
            Key Terms ({notes.keyTerms?.length || 0})
          </button>
        </div>

        {/* Optional Key Terms editor */}
        {showKeyTerms && (
          <div className="space-y-2 rounded-xl border border-[var(--line)] bg-[var(--bg)]/50 p-4">
            <div className="flex items-center justify-between">
              <div className="text-xs font-bold text-[var(--ink)]">Key Terms &amp; Definitions</div>
              <div className="flex items-center gap-2">
                {onMakeFlashcards && (notes.keyTerms?.length || 0) > 0 && (
                  <button type="button" onClick={onMakeFlashcards} className="sd-btn-pri px-2.5 py-1 text-xs">
                    Make Flashcards
                  </button>
                )}
                <button
                  type="button"
                  onClick={() =>
                    onChangeNotes({
                      ...notes,
                      keyTerms: [
                        ...(notes.keyTerms || []),
                        { id: makeNoteId('kt'), term: '', definition: '' },
                      ],
                      updatedAt: new Date().toISOString(),
                    })
                  }
                  className="sd-btn px-2 py-1 text-xs"
                >
                  + Add Term
                </button>
              </div>
            </div>
            {(notes.keyTerms || []).map((kt) => (
              <div key={kt.id} className="flex items-center gap-2">
                <input
                  type="text"
                  value={kt.term}
                  placeholder="Term"
                  onChange={(e) =>
                    onChangeNotes({
                      ...notes,
                      keyTerms: notes.keyTerms.map((x) =>
                        x.id === kt.id ? { ...x, term: e.target.value } : x
                      ),
                      updatedAt: new Date().toISOString(),
                    })
                  }
                  className="sd-input w-1/3 py-1.5 text-xs font-semibold"
                />
                <input
                  type="text"
                  value={kt.definition}
                  placeholder="Definition"
                  onChange={(e) =>
                    onChangeNotes({
                      ...notes,
                      keyTerms: notes.keyTerms.map((x) =>
                        x.id === kt.id ? { ...x, definition: e.target.value } : x
                      ),
                      updatedAt: new Date().toISOString(),
                    })
                  }
                  className="sd-input flex-1 py-1.5 text-xs"
                />
                <button
                  type="button"
                  aria-label="Remove term"
                  onClick={() =>
                    onChangeNotes({
                      ...notes,
                      keyTerms: notes.keyTerms.filter((x) => x.id !== kt.id),
                      updatedAt: new Date().toISOString(),
                    })
                  }
                  className="p-1 text-[var(--mute)] hover:text-[var(--bad)]"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
