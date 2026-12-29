import {
  ChangeEvent,
  ClipboardEvent,
  DragEvent,
  KeyboardEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Bold,
  BookOpen,
  Calendar,
  Check,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  CloudOff,
  Code2,
  Copy,
  Eraser,
  FileCode2,
  GitBranch,
  GripVertical,
  Heading1,
  Heading2,
  Heading3,
  Highlighter,
  ImagePlus,
  IndentDecrease,
  IndentIncrease,
  Italic,
  Lightbulb,
  Link2,
  List,
  ListOrdered,
  Minus,
  MoreHorizontal,
  Pencil,
  Plus,
  Quote,
  Redo2,
  RotateCcw,
  Share2,
  Sigma,
  Sparkles,
  Star,
  Strikethrough,
  Table2,
  Trash2,
  Type,
  Underline,
  Undo2,
  Upload,
  Wand2,
} from 'lucide-react';
import {
  NoteAccentColor,
  NoteBlockV2,
  NoteCalloutTone,
  NoteFolder,
  StructuredNoteData,
  StudySubject,
  StudyTopic,
} from '../../types';
import { buildApiHeaders } from '../../lib/apiAuthHeaders';
import { sanitizeDocumentHtml } from '../../lib/documentRenderer';
import { extractClipboardImageFiles, fileToOptimizedDataUrl } from '../../lib/imageUtils';
import { applySmartClean, applySmartStructure } from '../../lib/importPipeline';
import { renderRichInline } from '../../lib/inlineRichText';
import { makeNoteId } from '../../lib/noteFormat';
import {
  blocksToStructuredNote,
  extractPlainTextFromNote,
  NOTE_SCHEMA_VERSION,
  pushTransformSnapshot,
  restoreTransformSnapshot,
  rollbackNoteMigrationAsync,
  sanitizeSafeUrl,
  structuredNoteToBlocks,
} from '../../lib/noteSchema';
import {
  CalloutBlockView,
  CodeBlockView,
  CollapsibleBlockView,
  getCalloutToneMeta,
  LinkReferenceBlockView,
  MathBlockView,
} from './NoteRichBlockView';

import { formatShortcut, isMacPlatform } from '../../lib/platformShortcuts';

export type HonestSyncState = 'idle' | 'syncing' | 'synced' | 'error' | 'offline';

interface ContinuousNoteEditorProps {
  subject: StudySubject | null;
  topic: StudyTopic;
  folderPath?: NoteFolder[];
  parentTopicName?: string | null;
  onOpenFolder?: (folderId: string | null) => void;
  syncState?: HonestSyncState;
  recallMode: 'off' | 'answers' | 'terms';
  isHistorySubject?: boolean;
  focusMode?: boolean;
  onToggleFocusMode?: () => void;
  onOpenShortcuts?: () => void;
  onChangeTitle: (title: string) => void;
  onChangeSubtitle: (subtitle: string) => void;
  onChangeNotes: (next: StructuredNoteData) => void;
  onToggleFavourite: () => void;
  onDeleteTopic: () => void;
  onShareTopic?: () => void;
  hasUnpublishedShare?: boolean;
  onPublishShare?: () => void;
  onOpenImportAtCursor: (afterBlockId: string | null) => void;
  onOpenTimeline?: () => void;
  onOpenLightbox?: (img: { src: string; caption?: string }) => void;
  onBlocksChange?: (blocks: NoteBlockV2[]) => void;
  onActiveBlockChange?: (blockId: string | null) => void;
  onActiveHeadingChange?: (headingId: string | null) => void;
  onNotify?: (msg: string, ok?: boolean) => void;
}

const CALLOUT_TONES: NoteCalloutTone[] = [
  'key-fact',
  'definition',
  'warning',
  'example',
  'tip',
  'formula',
  'quote',
  'important',
  'note',
];

const ACCENT_OPTIONS: Array<{ id: NoteAccentColor; label: string; dot: string }> = [
  { id: 'default', label: 'Default', dot: 'var(--e3)' },
  { id: 'blue', label: 'Blue', dot: '#2563eb' },
  { id: 'green', label: 'Green', dot: '#16a34a' },
  { id: 'purple', label: 'Purple', dot: '#7c3aed' },
  { id: 'amber', label: 'Amber', dot: '#d97706' },
  { id: 'rose', label: 'Rose', dot: '#e11d48' },
];

function createBlock(type: NoteBlockV2['type'], opts?: { level?: 1 | 2 | 3; tone?: NoteCalloutTone; index?: number }): NoteBlockV2 {
  const id = makeNoteId('blk');
  switch (type) {
    case 'heading':
      return { id, type: 'heading', level: opts?.level || 2, text: '' };
    case 'paragraph':
      return { id, type: 'paragraph', text: '' };
    case 'bullet':
      return { id, type: 'bullet', text: '', indent: 0 };
    case 'numbered':
      return { id, type: 'numbered', text: '', index: opts?.index || 1 };
    case 'checklist':
      return { id, type: 'checklist', text: '', checked: false };
    case 'callout':
      return { id, type: 'callout', tone: opts?.tone || 'key-fact', title: '', body: '' };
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
      return { id, type: 'collapsible', title: 'Toggle section', body: '', defaultOpen: false };
    case 'link':
      return { id, type: 'link', label: '', url: '', note: '' };
    case 'divider':
      return { id, type: 'divider' };
  }
}

function convertBlockTo(blk: NoteBlockV2, targetType: 'paragraph' | 'h1' | 'h2' | 'h3' | 'bullet' | 'numbered' | 'checklist' | 'quote' | 'callout'): NoteBlockV2 {
  const text =
    'text' in blk
      ? blk.text
      : blk.type === 'callout' || blk.type === 'collapsible'
        ? blk.body
        : blk.type === 'math'
          ? blk.latex
          : blk.type === 'code'
            ? blk.code
            : blk.type === 'link'
              ? blk.label
              : '';
  switch (targetType) {
    case 'paragraph':
      return { id: blk.id, type: 'paragraph', text };
    case 'h1':
      return { id: blk.id, type: 'heading', level: 1, text };
    case 'h2':
      return { id: blk.id, type: 'heading', level: 2, text };
    case 'h3':
      return { id: blk.id, type: 'heading', level: 3, text };
    case 'bullet':
      return { id: blk.id, type: 'bullet', text, indent: 0 };
    case 'numbered':
      return { id: blk.id, type: 'numbered', text, index: 1 };
    case 'checklist':
      return { id: blk.id, type: 'checklist', text, checked: false };
    case 'quote':
      return { id: blk.id, type: 'callout', tone: 'quote', title: 'Quote', body: text };
    case 'callout':
      return { id: blk.id, type: 'callout', tone: 'key-fact', title: 'Key Fact', body: text };
  }
}

function cloneBlocks(list: NoteBlockV2[]): NoteBlockV2[] {
  return list.map((b) => JSON.parse(JSON.stringify(b)) as NoteBlockV2);
}

function stripInlineFormatting(raw: string): string {
  return raw
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/\*(.+?)\*/g, '$1')
    .replace(/__(.+?)__/g, '$1')
    .replace(/~~(.+?)~~/g, '$1')
    .replace(/==(.+?)==/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/<\/?u>/gi, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
}

interface SlashOption {
  category: 'Basic' | 'Study elements' | 'Advanced';
  label: string;
  desc: string;
  icon: typeof Type;
  create: () => NoteBlockV2;
  isImageUpload?: boolean;
}

export function ContinuousNoteEditor({
  subject,
  topic,
  folderPath,
  parentTopicName,
  onOpenFolder,
  syncState = 'idle',
  recallMode,
  isHistorySubject = false,
  focusMode = false,
  onToggleFocusMode,
  onOpenShortcuts,
  onChangeTitle,
  onChangeSubtitle,
  onChangeNotes,
  onToggleFavourite,
  onDeleteTopic,
  onShareTopic,
  hasUnpublishedShare = false,
  onPublishShare,
  onOpenImportAtCursor,
  onOpenTimeline,
  onOpenLightbox,
  onBlocksChange,
  onActiveBlockChange,
  onActiveHeadingChange,
  onNotify,
}: ContinuousNoteEditorProps) {
  const resolveBlocks = useCallback((note: StructuredNoteData): NoteBlockV2[] => {
    const raw = Array.isArray(note.blocks) ? note.blocks : structuredNoteToBlocks(note);
    return raw.length > 0 ? raw : [createBlock('paragraph')];
  }, []);

  const [blocks, setBlocks] = useState<NoteBlockV2[]>(() => resolveBlocks(topic.notes));
  const [focusedBlockId, setFocusedBlockId] = useState<string | null>(null);
  const [menuBlockId, setMenuBlockId] = useState<string | null>(null);
  const [slashFilter, setSlashFilter] = useState<string | null>(null);
  const [slashSelectedIdx, setSlashSelectedIdx] = useState(0);
  const [saveState, setSaveState] = useState<'saved' | 'saving'>('saved');
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [showOriginalHtml, setShowOriginalHtml] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [inlineNotice, setInlineNotice] = useState<string | null>(null);
  const [undoStack, setUndoStack] = useState<NoteBlockV2[][]>([]);
  const [redoStack, setRedoStack] = useState<NoteBlockV2[][]>([]);
  const [dragBlockId, setDragBlockId] = useState<string | null>(null);
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);
  const [selectionBar, setSelectionBar] = useState<{
    blockId: string;
    top: number;
    left: number;
    start: number;
    end: number;
  } | null>(null);
  const [linkPromptOpen, setLinkPromptOpen] = useState(false);
  const [linkUrlDraft, setLinkUrlDraft] = useState('');

  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const insertImageAfterRef = useRef<string | null>(null);
  const commitTimerRef = useRef<number | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);
  const latestNotesRef = useRef(topic.notes);
  latestNotesRef.current = topic.notes;
  const lastUpdatedAtRef = useRef<string | undefined>(topic.notes.updatedAt);

  useEffect(() => {
    if (!moreMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) {
        setMoreMenuOpen(false);
        setConfirmDelete(false);
      }
    };
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMoreMenuOpen(false);
        setConfirmDelete(false);
      }
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [moreMenuOpen]);

  // Sync editor state when switching topics OR when external update (like Import Centre / Restore) mutates topic.notes
  useEffect(() => {
    setBlocks(resolveBlocks(topic.notes));
    setFocusedBlockId(null);
    setMenuBlockId(null);
    setSlashFilter(null);
    setUndoStack([]);
    setRedoStack([]);
    setMoreMenuOpen(false);
    setConfirmDelete(false);
    setShowOriginalHtml(false);
    setSelectionBar(null);
    lastUpdatedAtRef.current = topic.notes.updatedAt;
  }, [topic.id, resolveBlocks]);

  // If an external change (e.g. Import Centre insert/replace) updated notes.updatedAt while we weren't mid-save
  useEffect(() => {
    if (
      topic.notes.updatedAt &&
      topic.notes.updatedAt !== lastUpdatedAtRef.current &&
      saveState === 'saved'
    ) {
      lastUpdatedAtRef.current = topic.notes.updatedAt;
      setBlocks(resolveBlocks(topic.notes));
    }
  }, [topic.notes, saveState, resolveBlocks]);

  // Notify parent of live blocks for Outline panel
  useEffect(() => {
    onBlocksChange?.(blocks);
  }, [blocks, onBlocksChange]);

  // Notify parent of focused block ID for Import at Cursor
  useEffect(() => {
    onActiveBlockChange?.(focusedBlockId);
  }, [focusedBlockId, onActiveBlockChange]);

  // Live active heading tracking for Outline panel
  useEffect(() => {
    if (!onActiveHeadingChange) return;
    const nodes = Array.from(
      containerRef.current?.querySelectorAll('[data-note-heading-id]') || []
    );
    if (nodes.length === 0 || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible[0]) {
          const hid = visible[0].target.getAttribute('data-note-heading-id');
          if (hid) onActiveHeadingChange(hid);
        }
      },
      { rootMargin: '-12% 0px -70% 0px', threshold: 0.1 }
    );
    nodes.forEach((n) => observer.observe(n));
    return () => observer.disconnect();
  }, [blocks, onActiveHeadingChange]);

  const showToast = useCallback(
    (msg: string, ok = true) => {
      setInlineNotice(msg);
      onNotify?.(msg, ok);
      window.setTimeout(() => {
        setInlineNotice((curr) => (curr === msg ? null : curr));
      }, 3600);
    },
    [onNotify]
  );

  const commitBlocks = useCallback(
    (nextBlocks: NoteBlockV2[], immediate = false) => {
      setSaveState('saving');
      const run = () => {
        const nextNote = blocksToStructuredNote(nextBlocks, latestNotesRef.current);
        lastUpdatedAtRef.current = nextNote.updatedAt;
        onChangeNotes(nextNote);
        setSaveState('saved');
      };
      if (commitTimerRef.current) window.clearTimeout(commitTimerRef.current);
      if (immediate) {
        run();
      } else {
        commitTimerRef.current = window.setTimeout(run, 200);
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
    (
      updater: (prev: NoteBlockV2[]) => NoteBlockV2[],
      opts?: { recordUndo?: boolean; immediate?: boolean }
    ) => {
      setBlocks((prev) => {
        if (opts?.recordUndo) {
          setUndoStack((s) => [cloneBlocks(prev), ...s].slice(0, 30));
          setRedoStack([]);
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
      setRedoStack((r) => [cloneBlocks(blocks), ...r].slice(0, 30));
      setBlocks(prev);
      commitBlocks(prev, true);
      return rest;
    });
  }, [blocks, commitBlocks]);

  const handleRedo = useCallback(() => {
    setRedoStack((stack) => {
      if (stack.length === 0) return stack;
      const [next, ...rest] = stack;
      setUndoStack((u) => [cloneBlocks(blocks), ...u].slice(0, 30));
      setBlocks(next);
      commitBlocks(next, true);
      return rest;
    });
  }, [blocks, commitBlocks]);

  const focusBlockElement = useCallback((id: string, placeAt: 'start' | 'end' = 'end') => {
    requestAnimationFrame(() => {
      const el = containerRef.current?.querySelector(`[data-block-id="${id}"]`) as
        | HTMLTextAreaElement
        | HTMLInputElement
        | null;
      if (el) {
        el.focus();
        const pos = placeAt === 'start' ? 0 : el.value?.length ?? 0;
        if (typeof el.setSelectionRange === 'function') {
          el.setSelectionRange(pos, pos);
        }
      }
    });
  }, []);

  const focusAdjacentBlock = useCallback(
    (currentId: string, dir: -1 | 1) => {
      const idx = blocks.findIndex((b) => b.id === currentId);
      if (idx < 0) return false;
      for (let i = idx + dir; i >= 0 && i < blocks.length; i += dir) {
        const cand = blocks[i];
        if (
          cand.type === 'paragraph' ||
          cand.type === 'heading' ||
          cand.type === 'bullet' ||
          cand.type === 'numbered' ||
          cand.type === 'checklist'
        ) {
          setFocusedBlockId(cand.id);
          focusBlockElement(cand.id, dir === -1 ? 'end' : 'start');
          return true;
        }
      }
      return false;
    },
    [blocks, focusBlockElement]
  );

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
      setFocusedBlockId(newBlk.id);
      setSlashFilter(null);
      setMenuBlockId(null);
      focusBlockElement(newBlk.id);
    },
    [updateBlocks, focusBlockElement]
  );

  const duplicateBlock = (id: string) => {
    const idx = blocks.findIndex((b) => b.id === id);
    if (idx < 0) return;
    const copy = { ...(JSON.parse(JSON.stringify(blocks[idx])) as NoteBlockV2), id: makeNoteId('blk') };
    insertBlockAfter(id, copy);
  };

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
    setMenuBlockId(null);
  };

  const reorderBlockByDrag = (sourceId: string, targetId: string) => {
    if (sourceId === targetId) return;
    updateBlocks(
      (prev) => {
        const from = prev.findIndex((b) => b.id === sourceId);
        const to = prev.findIndex((b) => b.id === targetId);
        if (from < 0 || to < 0) return prev;
        const copy = [...prev];
        const [moved] = copy.splice(from, 1);
        copy.splice(to, 0, moved);
        return copy;
      },
      { recordUndo: true, immediate: true }
    );
  };

  const deleteBlock = (id: string) => {
    const idx = blocks.findIndex((b) => b.id === id);
    const prevId = idx > 0 ? blocks[idx - 1]?.id : null;
    updateBlocks(
      (prev) => {
        const next = prev.filter((b) => b.id !== id);
        return next.length > 0 ? next : [createBlock('paragraph')];
      },
      { recordUndo: true, immediate: true }
    );
    setMenuBlockId(null);
    if (prevId) {
      setFocusedBlockId(prevId);
      focusBlockElement(prevId);
    }
  };

  const wrapSelection = useCallback(
    (before: string, after: string, blockId?: string, range?: { start: number; end: number }) => {
      const targetId = blockId || selectionBar?.blockId || focusedBlockId;
      if (!targetId) return;
      const el = containerRef.current?.querySelector(`[data-block-id="${targetId}"]`) as
        | HTMLTextAreaElement
        | HTMLInputElement
        | null;
      if (!el) return;
      const start = range?.start ?? el.selectionStart ?? 0;
      const end = range?.end ?? el.selectionEnd ?? 0;
      if (start === end && !range) return;
      const selected = el.value.slice(start, end) || 'text';
      const nextVal = `${el.value.slice(0, start)}${before}${selected}${after}${el.value.slice(end)}`;
      updateBlocks(
        (prev) =>
          prev.map((b) => {
            if (b.id !== targetId) return b;
            if ('text' in b) return { ...b, text: nextVal };
            if (b.type === 'callout' || b.type === 'collapsible') return { ...b, body: nextVal };
            return b;
          }),
        { recordUndo: true, immediate: true }
      );
      setSelectionBar(null);
      requestAnimationFrame(() => {
        el.focus();
        el.setSelectionRange(start + before.length, start + before.length + selected.length);
      });
    },
    [selectionBar, focusedBlockId, updateBlocks]
  );

  const clearSelectionFormatting = useCallback(() => {
    if (!selectionBar) return;
    const el = containerRef.current?.querySelector(`[data-block-id="${selectionBar.blockId}"]`) as
      | HTMLTextAreaElement
      | HTMLInputElement
      | null;
    if (!el) return;
    const { start, end } = selectionBar;
    const cleaned = stripInlineFormatting(el.value.slice(start, end));
    const nextVal = `${el.value.slice(0, start)}${cleaned}${el.value.slice(end)}`;
    updateBlocks(
      (prev) =>
        prev.map((b) => {
          if (b.id !== selectionBar.blockId) return b;
          if ('text' in b) return { ...b, text: nextVal };
          if (b.type === 'callout' || b.type === 'collapsible') return { ...b, body: nextVal };
          return b;
        }),
      { recordUndo: true, immediate: true }
    );
    setSelectionBar(null);
  }, [selectionBar, updateBlocks]);

  const checkTextSelection = useCallback((blockId: string, el: HTMLTextAreaElement | HTMLInputElement) => {
    const start = el.selectionStart ?? 0;
    const end = el.selectionEnd ?? 0;
    if (end - start <= 0) {
      setSelectionBar((curr) => (curr?.blockId === blockId ? null : curr));
      return;
    }
    const containerRect = containerRef.current?.getBoundingClientRect();
    const elRect = el.getBoundingClientRect();
    if (!containerRect) return;
    setSelectionBar({
      blockId,
      top: Math.max(8, elRect.top - containerRect.top - 42),
      left: Math.max(12, Math.min(containerRect.width - 280, elRect.left - containerRect.left + 16)),
      start,
      end,
    });
  }, []);

  // Processing actions in More menu (all reversible via snapshots!)
  const handleRunSmartClean = () => {
    setMoreMenuOpen(false);
    const snapped = pushTransformSnapshot(
      blocksToStructuredNote(blocks, topic.notes),
      'Before Smart Clean',
      topic.notes.processingLevel || 'raw'
    );
    const plain = extractPlainTextFromNote(snapped);
    const cleaned = applySmartClean(plain);
    if (!cleaned.changed) {
      showToast('Note is already clean.');
      return;
    }
    const nextNote: StructuredNoteData = {
      ...snapped,
      ...applySmartStructure(cleaned.text, { preserveExistingFormatting: true }),
      processingLevel: 'smart-clean',
      originalBackup: snapped.originalBackup,
      transformSnapshots: snapped.transformSnapshots,
    };
    setUndoStack((s) => [cloneBlocks(blocks), ...s].slice(0, 30));
    setBlocks(nextNote.blocks || structuredNoteToBlocks(nextNote));
    lastUpdatedAtRef.current = nextNote.updatedAt;
    onChangeNotes(nextNote);
    showToast(`Smart Clean: ${cleaned.changes.join(', ')}.`);
  };

  const handleRunSmartStructure = () => {
    setMoreMenuOpen(false);
    const snapped = pushTransformSnapshot(
      blocksToStructuredNote(blocks, topic.notes),
      'Before Smart Structure',
      topic.notes.processingLevel || 'smart-clean'
    );
    const plain = extractPlainTextFromNote(snapped);
    if (!plain.trim()) {
      showToast('Add some text before structuring.', false);
      return;
    }
    const nextNote: StructuredNoteData = {
      ...snapped,
      ...applySmartStructure(plain, {
        preserveExistingFormatting: false,
        enableSmartHighlights: true,
      }),
      schemaVersion: NOTE_SCHEMA_VERSION,
      processingLevel: 'smart-structure',
      originalBackup: snapped.originalBackup,
      transformSnapshots: snapped.transformSnapshots,
    };
    setUndoStack((s) => [cloneBlocks(blocks), ...s].slice(0, 30));
    setBlocks(nextNote.blocks || structuredNoteToBlocks(nextNote));
    lastUpdatedAtRef.current = nextNote.updatedAt;
    onChangeNotes(nextNote);
    showToast('Applied Smart Structure (reversible).');
  };

  const handleRunAiImprove = async () => {
    setMoreMenuOpen(false);
    const current = blocksToStructuredNote(blocks, topic.notes);
    const plain = extractPlainTextFromNote(current);
    if (!plain.trim()) {
      showToast('Add some text before running AI Improve.', false);
      return;
    }
    setAiBusy(true);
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
          title: topic.name,
          mode: 'clean-structure',
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        note?: Partial<StructuredNoteData>;
        error?: string;
      } | null;
      if (!res.ok || !data?.note) {
        throw new Error(data?.error || 'AI Improve requires a configured AI key.');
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
      setUndoStack((s) => [cloneBlocks(blocks), ...s].slice(0, 30));
      setBlocks(nextNote.blocks);
      lastUpdatedAtRef.current = nextNote.updatedAt;
      onChangeNotes(nextNote);
      showToast('AI Improve applied (previous version saved in snapshots).');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'AI Improve failed.', false);
    } finally {
      setAiBusy(false);
    }
  };

  const handleRestoreSnapshot = () => {
    setMoreMenuOpen(false);
    const restored = restoreTransformSnapshot(topic.notes);
    if (!restored) return;
    setBlocks(restored.blocks || structuredNoteToBlocks(restored));
    lastUpdatedAtRef.current = restored.updatedAt;
    onChangeNotes(restored);
    showToast('Restored previous snapshot.');
  };

  const handleRestoreOriginalBackup = async () => {
    setMoreMenuOpen(false);
    const restored = await rollbackNoteMigrationAsync(topic.notes);
    if (!restored) {
      showToast('Full recovery backup could not be loaded on this device.', false);
      return;
    }
    setBlocks(restored.blocks || structuredNoteToBlocks(restored));
    lastUpdatedAtRef.current = restored.updatedAt;
    onChangeNotes(restored);
    showToast('Restored original backup verbatim.');
  };

  const handleImageFile = async (file: File, afterId?: string | null) => {
    try {
      const optimized = await fileToOptimizedDataUrl(file);
      insertBlockAfter(afterId ?? focusedBlockId, {
        id: makeNoteId('blk'),
        type: 'image',
        src: optimized.dataUrl,
        alt: file.name.replace(/\.[^.]+$/, ''),
        caption: '',
        width: 'lg',
      });
      showToast('Image inserted.');
    } catch {
      showToast('Could not read that image.', false);
    }
  };

  const handlePaste = (e: ClipboardEvent<HTMLDivElement>) => {
    const files = extractClipboardImageFiles(e.clipboardData);
    if (files.length > 0) {
      e.preventDefault();
      void handleImageFile(files[0], focusedBlockId);
    }
  };

  const slashOptions = useMemo<SlashOption[]>(
    () => [
      // Basic
      { category: 'Basic', label: 'Text', desc: 'Plain paragraph', icon: Type, create: () => createBlock('paragraph') },
      { category: 'Basic', label: 'Heading 1', desc: 'Major section', icon: Heading1, create: () => createBlock('heading', { level: 1 }) },
      { category: 'Basic', label: 'Heading 2', desc: 'Section heading', icon: Heading2, create: () => createBlock('heading', { level: 2 }) },
      { category: 'Basic', label: 'Heading 3', desc: 'Subheading', icon: Heading3, create: () => createBlock('heading', { level: 3 }) },
      { category: 'Basic', label: 'Bulleted list', desc: 'Unordered item', icon: List, create: () => createBlock('bullet') },
      { category: 'Basic', label: 'Numbered list', desc: 'Ordered step', icon: ListOrdered, create: () => createBlock('numbered') },
      { category: 'Basic', label: 'Checklist', desc: 'Task checkbox', icon: CheckSquare, create: () => createBlock('checklist') },
      // Study elements
      {
        category: 'Study elements',
        label: 'Definition',
        desc: 'Term & meaning',
        icon: BookOpen,
        create: () => ({ id: makeNoteId('blk'), type: 'callout', tone: 'definition', title: 'Definition', body: '' }),
      },
      {
        category: 'Study elements',
        label: 'Key information',
        desc: 'Core takeaway',
        icon: Sparkles,
        create: () => ({ id: makeNoteId('blk'), type: 'callout', tone: 'key-fact', title: 'Key information', body: '' }),
      },
      {
        category: 'Study elements',
        label: 'Example',
        desc: 'Worked example',
        icon: Lightbulb,
        create: () => ({ id: makeNoteId('blk'), type: 'callout', tone: 'example', title: 'Example', body: '' }),
      },
      {
        category: 'Study elements',
        label: 'Important concept',
        desc: 'High-priority note',
        icon: AlertTriangle,
        create: () => ({ id: makeNoteId('blk'), type: 'callout', tone: 'important', title: 'Important concept', body: '' }),
      },
      {
        category: 'Study elements',
        label: 'Comparison',
        desc: '2-column table',
        icon: Table2,
        create: () => ({
          id: makeNoteId('blk'),
          type: 'table',
          headers: ['Concept A', 'Concept B'],
          rows: [
            ['', ''],
            ['', ''],
          ],
          caption: 'Comparison',
        }),
      },
      {
        category: 'Study elements',
        label: 'Summary',
        desc: 'Wrap-up box',
        icon: Quote,
        create: () => ({ id: makeNoteId('blk'), type: 'callout', tone: 'note', title: 'Summary', body: '' }),
      },
      // Advanced
      { category: 'Advanced', label: 'Table', desc: 'Structured grid', icon: Table2, create: () => createBlock('table') },
      { category: 'Advanced', label: 'Equation', desc: 'KaTeX math', icon: Sigma, create: () => createBlock('math') },
      { category: 'Advanced', label: 'Code', desc: 'Code snippet', icon: Code2, create: () => createBlock('code') },
      { category: 'Advanced', label: 'Image', desc: 'Upload image', icon: ImagePlus, create: () => createBlock('paragraph'), isImageUpload: true },
      { category: 'Advanced', label: 'Callout', desc: 'Custom callout', icon: Quote, create: () => createBlock('callout', { tone: 'quote' }) },
      { category: 'Advanced', label: 'Collapsible section', desc: 'Expandable toggle', icon: ChevronRight, create: () => createBlock('collapsible') },
      { category: 'Advanced', label: 'Divider', desc: 'Horizontal rule', icon: Minus, create: () => createBlock('divider') },
      { category: 'Advanced', label: 'Flowchart', desc: 'Step → step', icon: GitBranch, create: () => createBlock('flow') },
      { category: 'Advanced', label: 'Link', desc: 'Web reference', icon: Link2, create: () => createBlock('link') },
    ],
    []
  );

  const filteredSlash = useMemo(() => {
    if (slashFilter === null) return [];
    const q = slashFilter.trim().toLowerCase();
    if (!q) return slashOptions;
    return slashOptions.filter(
      (o) =>
        o.label.toLowerCase().includes(q) ||
        o.desc.toLowerCase().includes(q) ||
        o.category.toLowerCase().includes(q)
    );
  }, [slashFilter, slashOptions]);

  useEffect(() => {
    setSlashSelectedIdx(0);
  }, [filteredSlash.length]);

  const applySlashOption = (targetBlockId: string, opt: SlashOption) => {
    setSlashFilter(null);
    if (opt.isImageUpload) {
      insertImageAfterRef.current = targetBlockId;
      imageInputRef.current?.click();
      return;
    }
    const nextBlk = opt.create();
    updateBlocks(
      (prev) => prev.map((b) => (b.id === targetBlockId ? nextBlk : b)),
      { recordUndo: true, immediate: true }
    );
    setFocusedBlockId(nextBlk.id);
    focusBlockElement(nextBlk.id);
  };

  const shortcuts = useMemo(
    () => ({
      bold: formatShortcut('B'),
      italic: formatShortcut('I'),
      undo: formatShortcut('Z'),
      redo: isMacPlatform() ? formatShortcut('Z', { shift: true }) : formatShortcut('Y'),
    }),
    []
  );

  const handleGlobalKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === 'z' && !e.shiftKey) {
      if (undoStack.length > 0) {
        e.preventDefault();
        handleUndo();
      }
    } else if (mod && (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey))) {
      if (redoStack.length > 0) {
        e.preventDefault();
        handleRedo();
      }
    } else if (mod && e.key.toLowerCase() === 'b' && focusedBlockId) {
      e.preventDefault();
      wrapSelection('**', '**', focusedBlockId);
    } else if (mod && e.key.toLowerCase() === 'i' && focusedBlockId) {
      e.preventDefault();
      wrapSelection('*', '*', focusedBlockId);
    } else if (mod && e.key === '/' && onOpenShortcuts) {
      e.preventDefault();
      onOpenShortcuts();
    } else if (e.key === 'Escape' && focusMode && !slashFilter && !linkPromptOpen && onToggleFocusMode) {
      onToggleFocusMode();
    }
  };

  const hasOriginalHtmlDoc = Boolean(topic.notes.originalHtml?.trim() || topic.notes.legacyHtml?.trim());
  const originalHtmlSafe = useMemo(() => {
    if (!showOriginalHtml) return '';
    return sanitizeDocumentHtml(topic.notes.originalHtml || topic.notes.legacyHtml || '');
  }, [showOriginalHtml, topic.notes.originalHtml, topic.notes.legacyHtml]);

  const syncLabel =
    saveState === 'saving'
      ? 'Saving…'
      : syncState === 'offline'
        ? 'Saved offline'
        : syncState === 'syncing'
          ? 'Syncing…'
          : syncState === 'error'
            ? 'Saved locally'
            : 'Saved';

  const recallBlurClass =
    recallMode === 'answers'
      ? '[&_mark]:blur-sm hover:[&_mark]:blur-none [&_strong]:blur-[3px] hover:[&_strong]:blur-none'
      : recallMode === 'terms'
        ? '[&_strong]:blur-sm hover:[&_strong]:blur-none'
        : '';

  const wordCount = useMemo(() => {
    const txt = extractPlainTextFromNote(blocksToStructuredNote(blocks, topic.notes));
    return txt ? txt.split(/\s+/).filter(Boolean).length : 0;
  }, [blocks, topic.notes]);

  const readMins = Math.max(1, Math.round(wordCount / 220));
  const isNoteEmpty =
    blocks.every((b) =>
      b.type === 'divider'
        ? true
        : b.type === 'heading'
          ? b.text.replace(/\u00A0|\u200B|\u200C|\u200D|\uFEFF/g, '').trim().toLowerCase() === '' ||
            b.text.replace(/\u00A0|\u200B|\u200C|\u200D|\uFEFF/g, '').trim().toLowerCase() === 'core concepts'
          : (b.type === 'paragraph' || b.type === 'bullet' || b.type === 'numbered' || b.type === 'checklist') &&
            !b.text.replace(/\u00A0|\u200B|\u200C|\u200D|\uFEFF/g, '').trim()
    ) &&
    !hasOriginalHtmlDoc &&
    (!topic.notes.keyTerms || topic.notes.keyTerms.length === 0);

  return (
    <div
      ref={containerRef}
      onPaste={handlePaste}
      onKeyDown={handleGlobalKeyDown}
      className="relative flex-1 overflow-y-auto"
    >
      <input
        ref={imageInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e: ChangeEvent<HTMLInputElement>) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) void handleImageFile(f, insertImageAfterRef.current);
          insertImageAfterRef.current = null;
        }}
      />

      {/* Contextual inline formatting bar (only shown when text is selected) */}
      {selectionBar && (
        <div
          className="absolute z-40 flex items-center gap-0.5 rounded-lg border border-[var(--line)] bg-[var(--card)] p-1 shadow-lg"
          style={{ top: selectionBar.top, left: selectionBar.left }}
          onMouseDown={(e) => e.preventDefault()}
        >
          <button
            type="button"
            title={`Bold (${shortcuts.bold})`}
            onClick={() => wrapSelection('**', '**', selectionBar.blockId, selectionBar)}
            className="cursor-pointer rounded p-1.5 text-[var(--ink)] hover:bg-[var(--bg)]"
          >
            <Bold className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            title={`Italic (${shortcuts.italic})`}
            onClick={() => wrapSelection('*', '*', selectionBar.blockId, selectionBar)}
            className="cursor-pointer rounded p-1.5 text-[var(--ink)] hover:bg-[var(--bg)]"
          >
            <Italic className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            title="Underline"
            onClick={() => wrapSelection('<u>', '</u>', selectionBar.blockId, selectionBar)}
            className="cursor-pointer rounded p-1.5 text-[var(--ink)] hover:bg-[var(--bg)]"
          >
            <Underline className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            title="Strikethrough"
            onClick={() => wrapSelection('~~', '~~', selectionBar.blockId, selectionBar)}
            className="cursor-pointer rounded p-1.5 text-[var(--ink)] hover:bg-[var(--bg)]"
          >
            <Strikethrough className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            title="Inline code"
            onClick={() => wrapSelection('`', '`', selectionBar.blockId, selectionBar)}
            className="cursor-pointer rounded p-1.5 text-[var(--ink)] hover:bg-[var(--bg)]"
          >
            <Code2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            title="Highlight"
            onClick={() => wrapSelection('==', '==', selectionBar.blockId, selectionBar)}
            className="cursor-pointer rounded p-1.5 text-[var(--ink)] hover:bg-[var(--bg)]"
          >
            <Highlighter className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            title="Add link"
            onClick={() => {
              setLinkUrlDraft('https://');
              setLinkPromptOpen((v) => !v);
            }}
            className="cursor-pointer rounded p-1.5 text-[var(--ink)] hover:bg-[var(--bg)]"
          >
            <Link2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            title="Clear formatting"
            onClick={clearSelectionFormatting}
            className="cursor-pointer rounded p-1.5 text-[var(--mute)] hover:bg-[var(--bg)] hover:text-[var(--ink)]"
          >
            <Eraser className="h-3.5 w-3.5" />
          </button>
          {linkPromptOpen && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const safe = sanitizeSafeUrl(linkUrlDraft);
                if (safe) {
                  wrapSelection('[', `](${safe})`, selectionBar.blockId, selectionBar);
                }
                setLinkPromptOpen(false);
              }}
              className="ml-1 flex items-center gap-1 border-l border-[var(--line)] pl-1.5"
            >
              <input
                type="url"
                value={linkUrlDraft}
                onChange={(e) => setLinkUrlDraft(e.target.value)}
                autoFocus
                placeholder="https://…"
                className="w-40 rounded border border-[var(--line)] bg-[var(--bg)] px-2 py-0.5 text-xs text-[var(--ink)] outline-none"
              />
              <button type="submit" className="sd-btn-pri px-2 py-0.5 text-[11px]">
                Add
              </button>
            </form>
          )}
        </div>
      )}

      {/* Centered generous reading/writing canvas */}
      <article
        className={`mx-auto w-full px-5 pb-28 pt-7 sm:px-10 ${
          focusMode ? 'max-w-[780px]' : 'max-w-[840px]'
        }`}
      >
        {/* Quiet top action row */}
        <div className="mb-5 flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--mute)]">
          <nav aria-label="Note path" className="flex min-w-0 flex-wrap items-center gap-1">
            {subject && (
              <button
                type="button"
                onClick={() => onOpenFolder?.(null)}
                disabled={!onOpenFolder}
                className={`inline-flex min-w-0 items-center gap-1.5 rounded px-1 py-0.5 transition-colors ${
                  onOpenFolder
                    ? 'cursor-pointer font-medium text-[var(--ink)]/80 hover:bg-[var(--card)] hover:text-[var(--ink)]'
                    : 'font-medium text-[var(--ink)]/75'
                }`}
              >
                <span
                  className="h-2 w-2 shrink-0 rounded-full"
                  style={{ backgroundColor: subject.color || 'var(--e3)' }}
                  aria-hidden="true"
                />
                <span className="truncate">{subject.name}</span>
              </button>
            )}
            {folderPath && folderPath.length > 0 ? (
              folderPath.map((f) => (
                <span key={f.id} className="inline-flex min-w-0 items-center gap-1">
                  <ChevronRight className="h-3 w-3 shrink-0 text-[var(--mute)]/70" aria-hidden="true" />
                  <button
                    type="button"
                    onClick={() => onOpenFolder?.(f.id)}
                    disabled={!onOpenFolder}
                    className={`truncate rounded px-1 py-0.5 transition-colors ${
                      onOpenFolder
                        ? 'cursor-pointer hover:bg-[var(--card)] hover:text-[var(--ink)]'
                        : ''
                    }`}
                  >
                    {f.name}
                  </button>
                </span>
              ))
            ) : parentTopicName ? (
              <span className="inline-flex min-w-0 items-center gap-1">
                <ChevronRight className="h-3 w-3 shrink-0 text-[var(--mute)]/70" aria-hidden="true" />
                <span className="truncate">{parentTopicName}</span>
              </span>
            ) : null}
          </nav>

          <div className="flex items-center gap-1">
            {/* Quiet honest save/sync indicator */}
            <span
              className={`mr-1 inline-flex items-center gap-1 text-[11px] font-medium ${
                syncState === 'offline' ? 'text-amber-600 dark:text-amber-400' : 'text-[var(--mute)]'
              }`}
              title={
                syncState === 'offline'
                  ? 'Changes are saved on this device and will sync when back online.'
                  : syncState === 'error'
                    ? 'Saved safely on this device. Cloud sync will retry automatically.'
                    : 'All changes saved.'
              }
            >
              {syncState === 'offline' ? (
                <CloudOff className="h-3 w-3" />
              ) : (
                <Check className="h-3 w-3" />
              )}
              <span>{syncLabel}</span>
            </span>

            {undoStack.length > 0 && (
              <button
                type="button"
                onClick={handleUndo}
                title={`Undo (${shortcuts.undo})`}
                aria-label="Undo"
                className="cursor-pointer rounded-md p-1.5 text-[var(--mute)] hover:bg-[var(--card)] hover:text-[var(--ink)]"
              >
                <Undo2 className="h-3.5 w-3.5" />
              </button>
            )}
            {redoStack.length > 0 && (
              <button
                type="button"
                onClick={handleRedo}
                title={`Redo (${shortcuts.redo})`}
                aria-label="Redo"
                className="cursor-pointer rounded-md p-1.5 text-[var(--mute)] hover:bg-[var(--card)] hover:text-[var(--ink)]"
              >
                <Redo2 className="h-3.5 w-3.5" />
              </button>
            )}

            <button
              type="button"
              onClick={onToggleFavourite}
              aria-label={topic.favourite ? 'Remove from favourites' : 'Add to favourites'}
              title={topic.favourite ? 'Unfavourite' : 'Favourite'}
              className="cursor-pointer rounded-md p-1.5 text-[var(--mute)] hover:bg-[var(--card)] hover:text-[var(--ink)]"
            >
              <Star
                className={`h-3.5 w-3.5 ${topic.favourite ? 'fill-amber-400 text-amber-500' : ''}`}
              />
            </button>

            <button
              type="button"
              onClick={() => onOpenImportAtCursor(focusedBlockId)}
              title="Import or insert content at cursor"
              className="sd-btn px-2.5 py-1 text-xs font-medium"
            >
              <Upload className="h-3.5 w-3.5 text-[var(--e3)]" />
              <span className="hidden sm:inline">Import</span>
            </button>

            {/* Overflow More menu */}
            <div className="relative" ref={moreMenuRef}>
              <button
                type="button"
                onClick={() => {
                  setConfirmDelete(false);
                  setMoreMenuOpen((v) => !v);
                }}
                aria-expanded={moreMenuOpen}
                aria-label="More note actions"
                className="cursor-pointer rounded-md p-1.5 text-[var(--mute)] hover:bg-[var(--card)] hover:text-[var(--ink)]"
              >
                <MoreHorizontal className="h-4 w-4" />
              </button>

              {moreMenuOpen && (
                <div className="absolute right-0 top-full z-40 mt-1.5 w-56 rounded-xl border border-[var(--line)] bg-[var(--card)] p-1.5 text-xs shadow-xl">
                  <button
                    type="button"
                    onClick={handleRunSmartClean}
                    className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--ink)] hover:bg-[var(--bg)]"
                  >
                    <Wand2 className="h-3.5 w-3.5 text-[var(--e3)]" />
                    <span>Smart Clean</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleRunSmartStructure}
                    className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--ink)] hover:bg-[var(--bg)]"
                  >
                    <Sparkles className="h-3.5 w-3.5 text-[var(--e3)]" />
                    <span>Smart Structure</span>
                  </button>
                  <button
                    type="button"
                    disabled={aiBusy}
                    onClick={() => void handleRunAiImprove()}
                    className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--ink)] hover:bg-[var(--bg)] disabled:opacity-50"
                  >
                    <Sparkles className="h-3.5 w-3.5 text-[var(--e2)]" />
                    <span>{aiBusy ? 'AI Improving…' : 'AI Improve (Optional)'}</span>
                  </button>
                  {topic.notes.transformSnapshots && topic.notes.transformSnapshots.length > 0 && (
                    <button
                      type="button"
                      onClick={handleRestoreSnapshot}
                      className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--ink)] hover:bg-[var(--bg)]"
                    >
                      <RotateCcw className="h-3.5 w-3.5 text-[var(--mute)]" />
                      <span>Revert last transform</span>
                    </button>
                  )}

                  <div className="my-1.5 border-t border-[var(--line)]" />

                  <div className="px-2.5 py-1">
                    <div className="mb-1.5 text-[10.5px] font-semibold text-[var(--mute)]">Accent colour</div>
                    <div className="flex items-center gap-2">
                      {ACCENT_OPTIONS.map((c) => (
                        <button
                          key={c.id}
                          type="button"
                          title={c.label}
                          aria-label={c.label}
                          onClick={() => {
                            onChangeNotes({ ...topic.notes, accentColor: c.id });
                            setMoreMenuOpen(false);
                          }}
                          className={`h-4 w-4 cursor-pointer rounded-full transition-transform hover:scale-110 ${
                            (topic.notes.accentColor || 'default') === c.id ? 'ring-2 ring-[var(--ink)] ring-offset-1' : ''
                          }`}
                          style={{ backgroundColor: c.dot }}
                        />
                      ))}
                    </div>
                  </div>

                  <div className="my-1.5 border-t border-[var(--line)]" />

                  {isHistorySubject && onOpenTimeline && (
                    <button
                      type="button"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        onOpenTimeline();
                      }}
                      className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--ink)] hover:bg-[var(--bg)]"
                    >
                      <Calendar className="h-3.5 w-3.5 text-[var(--mute)]" />
                      <span>History Timeline</span>
                    </button>
                  )}
                  {onPublishShare && hasUnpublishedShare && (
                    <button
                      type="button"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        onPublishShare();
                      }}
                      className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left font-medium text-[var(--e3)] hover:bg-[var(--bg)]"
                    >
                      <Share2 className="h-3.5 w-3.5" />
                      <span>Publish share update</span>
                    </button>
                  )}
                  {onShareTopic && (
                    <button
                      type="button"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        onShareTopic();
                      }}
                      className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--ink)] hover:bg-[var(--bg)]"
                    >
                      <Share2 className="h-3.5 w-3.5 text-[var(--mute)]" />
                      <span>Share note</span>
                    </button>
                  )}
                  {hasOriginalHtmlDoc && (
                    <button
                      type="button"
                      onClick={() => {
                        setShowOriginalHtml((v) => !v);
                        setMoreMenuOpen(false);
                      }}
                      className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--ink)] hover:bg-[var(--bg)]"
                    >
                      <FileCode2 className="h-3.5 w-3.5 text-[var(--mute)]" />
                      <span>{showOriginalHtml ? 'Back to block view' : 'View original HTML'}</span>
                    </button>
                  )}
                  {topic.notes.originalBackup && (
                    <button
                      type="button"
                      onClick={() => void handleRestoreOriginalBackup()}
                      className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--ink)] hover:bg-[var(--bg)]"
                    >
                      <RotateCcw className="h-3.5 w-3.5 text-[var(--e3)]" />
                      <span>Restore original backup</span>
                    </button>
                  )}

                  <div className="my-1.5 border-t border-[var(--line)]" />

                  {confirmDelete ? (
                    <button
                      type="button"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        setConfirmDelete(false);
                        onDeleteTopic();
                      }}
                      className="flex w-full cursor-pointer items-center gap-2 rounded-lg bg-[color-mix(in_srgb,var(--bad)_12%,transparent)] px-2.5 py-1.5 text-left font-semibold text-[var(--bad)]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>Confirm delete note</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDelete(true)}
                      className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--bad)] hover:bg-[color-mix(in_srgb,var(--bad)_8%,transparent)]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>Delete note</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Transient quiet inline notice */}
        {inlineNotice && (
          <div className="mb-4 rounded-lg border border-[var(--line)] bg-[var(--card)] px-3 py-1.5 text-xs text-[var(--ink)]">
            {inlineNotice}
          </div>
        )}

        {/* Document Title, Subtitle & Quiet Metadata */}
        <header className="mb-7 space-y-1.5">
          <input
            type="text"
            value={topic.name}
            onChange={(e) => onChangeTitle(e.target.value)}
            placeholder="Untitled note"
            aria-label="Note title"
            className="w-full bg-transparent font-display text-[clamp(1.75rem,3vw,2.35rem)] font-bold leading-[1.18] tracking-tight text-[var(--ink)] outline-none placeholder:text-[var(--mute)]/55 [text-wrap:balance]"
          />
          <input
            type="text"
            value={topic.subtitle || ''}
            onChange={(e) => onChangeSubtitle(e.target.value)}
            placeholder="Add a brief subtitle…"
            aria-label="Note subtitle"
            className="w-full bg-transparent text-[15px] leading-snug text-[var(--mute)] outline-none placeholder:text-[var(--mute)]/45"
          />
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 pt-1 text-[11.5px] text-[var(--mute)]">
            <span className="font-mono-num">{wordCount.toLocaleString()} words</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono-num">{blocks.length} {blocks.length === 1 ? 'block' : 'blocks'}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono-num">{readMins} min read</span>
            {(topic.tags || []).slice(0, 4).map((tg) => (
              <span key={tg} className="inline-flex items-center gap-2">
                <span aria-hidden="true">·</span>
                <span>#{tg}</span>
              </span>
            ))}
          </div>
        </header>

        {/* Verbatim original HTML view (optional toggle when legacy HTML exists) */}
        {showOriginalHtml && hasOriginalHtmlDoc ? (
          <div className="space-y-3">
            <div className="flex items-center justify-between border-b border-[var(--line)] pb-2 text-xs text-[var(--mute)]">
              <span>Viewing preserved original HTML document (read-only).</span>
              <button
                type="button"
                onClick={() => setShowOriginalHtml(false)}
                className="cursor-pointer font-semibold text-[var(--e3)] hover:underline"
              >
                Return to continuous editor
              </button>
            </div>
            <div
              className="prose max-w-none text-[15px] leading-relaxed text-[var(--ink)]"
              dangerouslySetInnerHTML={{ __html: originalHtmlSafe }}
            />
          </div>
        ) : (
          <>
            {/* Optional subtle pointer when legacy HTML exists */}
            {hasOriginalHtmlDoc && blocks.length <= 1 && !('text' in blocks[0] && blocks[0].text.trim()) && (
              <div className="mb-4 flex items-center justify-between rounded-lg border border-[var(--line)] bg-[var(--card)] px-3.5 py-2.5 text-xs text-[var(--ink)]">
                <span>This note contains preserved rich HTML from an earlier import.</span>
                <button
                  type="button"
                  onClick={() => setShowOriginalHtml(true)}
                  className="cursor-pointer font-semibold text-[var(--e3)] hover:underline"
                >
                  View original document
                </button>
              </div>
            )}

            {/* Continuous single-canvas block list */}
            <div className={`space-y-1.5 ${recallBlurClass}`}>
              {blocks.map((blk, idx) => {
                const isFocused = focusedBlockId === blk.id;
                const isMenuOpen = menuBlockId === blk.id;
                const isDropTarget = dropTargetId === blk.id && dragBlockId !== blk.id;

                return (
                  <div
                    key={blk.id}
                    onDragOver={(e: DragEvent<HTMLDivElement>) => {
                      if (!dragBlockId || dragBlockId === blk.id) return;
                      e.preventDefault();
                      setDropTargetId(blk.id);
                    }}
                    onDragLeave={() => {
                      if (dropTargetId === blk.id) setDropTargetId(null);
                    }}
                    onDrop={(e: DragEvent<HTMLDivElement>) => {
                      e.preventDefault();
                      const src = dragBlockId || e.dataTransfer.getData('text/plain');
                      setDragBlockId(null);
                      setDropTargetId(null);
                      if (src) reorderBlockByDrag(src, blk.id);
                    }}
                    className={`group relative rounded-lg transition-colors ${
                      isDropTarget ? 'border-t-2 border-[var(--e3)]' : ''
                    }`}
                  >
                    {/* Hover left-margin block controls */}
                    <div className="absolute -left-11 top-1 hidden items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100 sm:flex">
                      <button
                        type="button"
                        onClick={() => insertBlockAfter(blk.id, createBlock('paragraph'))}
                        title="Add block below"
                        aria-label="Add block below"
                        className="flex h-5 w-5 cursor-pointer items-center justify-center rounded text-[var(--mute)] hover:bg-[var(--card)] hover:text-[var(--ink)]"
                      >
                        <Plus className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        draggable
                        onDragStart={(e: DragEvent<HTMLButtonElement>) => {
                          setDragBlockId(blk.id);
                          e.dataTransfer.effectAllowed = 'move';
                          e.dataTransfer.setData('text/plain', blk.id);
                        }}
                        onDragEnd={() => {
                          setDragBlockId(null);
                          setDropTargetId(null);
                        }}
                        onClick={() => setMenuBlockId(isMenuOpen ? null : blk.id)}
                        title="Drag to reorder or click for block actions"
                        aria-label="Block options"
                        className="flex h-5 w-5 cursor-grab items-center justify-center rounded text-[var(--mute)] hover:bg-[var(--card)] hover:text-[var(--ink)] active:cursor-grabbing"
                      >
                        <GripVertical className="h-3.5 w-3.5" />
                      </button>
                    </div>

                    {/* Block Action Menu */}
                    {isMenuOpen && (
                      <div
                        className="absolute -left-8 top-7 z-40 w-48 rounded-xl border border-[var(--line)] bg-[var(--card)] p-1 text-xs shadow-xl"
                        onMouseLeave={() => setMenuBlockId(null)}
                      >
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={() => moveBlock(blk.id, -1)}
                          className="flex w-full cursor-pointer items-center gap-2 rounded px-2 py-1 text-left hover:bg-[var(--bg)] disabled:opacity-40"
                        >
                          <ArrowUp className="h-3 w-3 text-[var(--mute)]" />
                          <span>Move up</span>
                        </button>
                        <button
                          type="button"
                          disabled={idx === blocks.length - 1}
                          onClick={() => moveBlock(blk.id, 1)}
                          className="flex w-full cursor-pointer items-center gap-2 rounded px-2 py-1 text-left hover:bg-[var(--bg)] disabled:opacity-40"
                        >
                          <ArrowDown className="h-3 w-3 text-[var(--mute)]" />
                          <span>Move down</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => duplicateBlock(blk.id)}
                          className="flex w-full cursor-pointer items-center gap-2 rounded px-2 py-1 text-left hover:bg-[var(--bg)]"
                        >
                          <Copy className="h-3 w-3 text-[var(--mute)]" />
                          <span>Duplicate</span>
                        </button>
                        {blk.type === 'bullet' && (
                          <button
                            type="button"
                            onClick={() => {
                              updateBlocks(
                                (prev) =>
                                  prev.map((b) =>
                                    b.id === blk.id && b.type === 'bullet'
                                      ? { ...b, indent: (b.indent || 0) > 0 ? 0 : 1 }
                                      : b
                                  ),
                                { recordUndo: true, immediate: true }
                              );
                              setMenuBlockId(null);
                            }}
                            className="flex w-full cursor-pointer items-center gap-2 rounded px-2 py-1 text-left hover:bg-[var(--bg)]"
                          >
                            {(blk.indent || 0) > 0 ? (
                              <IndentDecrease className="h-3 w-3 text-[var(--mute)]" />
                            ) : (
                              <IndentIncrease className="h-3 w-3 text-[var(--mute)]" />
                            )}
                            <span>{(blk.indent || 0) > 0 ? 'Outdent' : 'Indent'}</span>
                          </button>
                        )}
                        <div className="my-1 border-t border-[var(--line)]" />
                        <div className="px-2 py-0.5 text-[10px] font-semibold text-[var(--mute)]">
                          Turn into
                        </div>
                        <div className="grid grid-cols-2 gap-0.5 px-1">
                          {(
                            [
                              ['paragraph', 'Text'],
                              ['h1', 'H1'],
                              ['h2', 'H2'],
                              ['h3', 'H3'],
                              ['bullet', 'Bullet'],
                              ['numbered', 'Numbered'],
                              ['checklist', 'Checklist'],
                              ['quote', 'Quote'],
                            ] as const
                          ).map(([t, label]) => (
                            <button
                              key={t}
                              type="button"
                              onClick={() => {
                                updateBlocks(
                                  (prev) =>
                                    prev.map((b) => (b.id === blk.id ? convertBlockTo(b, t) : b)),
                                  { recordUndo: true, immediate: true }
                                );
                                setMenuBlockId(null);
                              }}
                              className="cursor-pointer rounded px-1.5 py-1 text-left text-[11px] hover:bg-[var(--bg)]"
                            >
                              {label}
                            </button>
                          ))}
                        </div>
                        <div className="my-1 border-t border-[var(--line)]" />
                        <button
                          type="button"
                          onClick={() => deleteBlock(blk.id)}
                          className="flex w-full cursor-pointer items-center gap-2 rounded px-2 py-1 text-left text-[var(--bad)] hover:bg-[color-mix(in_srgb,var(--bad)_8%,transparent)]"
                        >
                          <Trash2 className="h-3 w-3" />
                          <span>Delete</span>
                        </button>
                      </div>
                    )}

                    {/* ---- BLOCK RENDERER & INLINE EDITOR ---- */}

                    {blk.type === 'heading' && (
                      <div data-note-heading-id={blk.id} className={blk.level === 1 ? 'pt-5 pb-1' : blk.level === 2 ? 'pt-4 pb-1' : 'pt-2.5 pb-0.5'}>
                        <input
                          data-block-id={blk.id}
                          type="text"
                          value={blk.text}
                          onFocus={() => setFocusedBlockId(blk.id)}
                          onChange={(e) => {
                            const val = e.target.value;
                            updateBlocks((prev) =>
                              prev.map((b) =>
                                b.id === blk.id && b.type === 'heading' ? { ...b, text: val } : b
                              )
                            );
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              insertBlockAfter(blk.id, createBlock('paragraph'));
                            } else if (e.key === 'Backspace' && !blk.text) {
                              e.preventDefault();
                              if (blocks.length > 1) {
                                deleteBlock(blk.id);
                              } else {
                                const blank = createBlock('paragraph');
                                updateBlocks(() => [blank], { recordUndo: true, immediate: true });
                                setFocusedBlockId(blank.id);
                                focusBlockElement(blank.id);
                              }
                            } else if (e.key === 'ArrowUp') {
                              e.preventDefault();
                              focusAdjacentBlock(blk.id, -1);
                            } else if (e.key === 'ArrowDown') {
                              e.preventDefault();
                              focusAdjacentBlock(blk.id, 1);
                            }
                          }}
                          placeholder={`Heading ${blk.level}`}
                          className={`w-full bg-transparent font-display font-bold outline-none placeholder:text-[var(--mute)]/50 ${
                            blk.level === 1
                              ? 'text-2xl tracking-tight text-[var(--ink)]'
                              : blk.level === 2
                                ? 'border-b border-[var(--line)]/70 pb-1 text-xl tracking-tight text-[var(--ink)]'
                                : 'text-base text-[var(--note-accent,var(--e3))]'
                          }`}
                        />
                      </div>
                    )}

                    {(blk.type === 'paragraph' ||
                      blk.type === 'bullet' ||
                      blk.type === 'numbered' ||
                      blk.type === 'checklist') && (
                      <div
                        className={`relative flex items-start gap-2.5 py-0.5 ${
                          blk.type === 'bullet' && (blk.indent || 0) > 0 ? 'pl-7' : ''
                        }`}
                      >
                        {blk.type === 'bullet' && (
                          <span
                            className={`mt-[10px] shrink-0 rounded-full ${
                              (blk.indent || 0) > 0
                                ? 'h-1.5 w-1.5 border border-[var(--e3)]'
                                : 'h-1.5 w-1.5 bg-[var(--e3)]'
                            }`}
                            aria-hidden="true"
                          />
                        )}
                        {blk.type === 'numbered' && (
                          <span className="mt-[3px] w-5 shrink-0 text-right font-mono-num text-xs font-semibold text-[var(--mute)]">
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
                            className="mt-1.5 h-4 w-4 shrink-0 cursor-pointer accent-[var(--e3)]"
                          />
                        )}

                        <div className="relative min-w-0 flex-1">
                          {isFocused || !blk.text.trim() ? (
                            <textarea
                              data-block-id={blk.id}
                              rows={Math.max(1, blk.text.split('\n').length)}
                              value={blk.text}
                              onFocus={() => setFocusedBlockId(blk.id)}
                              onBlur={() => {
                                window.setTimeout(() => {
                                  setSlashFilter(null);
                                }, 140);
                              }}
                              onMouseUp={(e) => checkTextSelection(blk.id, e.currentTarget)}
                              onKeyUp={(e) => checkTextSelection(blk.id, e.currentTarget)}
                              placeholder={
                                blk.type === 'paragraph'
                                  ? idx === blocks.length - 1
                                    ? 'Type / for blocks, or just start writing…'
                                    : ''
                                  : 'List item…'
                              }
                              onChange={(e) => {
                                const val = e.target.value;
                                if (val.startsWith('/')) {
                                  setSlashFilter(val.slice(1));
                                } else if (slashFilter !== null && isFocused) {
                                  setSlashFilter(null);
                                }
                                updateBlocks((prev) =>
                                  prev.map((b) =>
                                    b.id === blk.id && 'text' in b ? { ...b, text: val } : b
                                  )
                                );
                              }}
                              onKeyDown={(e) => {
                                if (isFocused && slashFilter !== null && filteredSlash.length > 0) {
                                  if (e.key === 'ArrowDown') {
                                    e.preventDefault();
                                    setSlashSelectedIdx((i) => Math.min(filteredSlash.length - 1, i + 1));
                                    return;
                                  }
                                  if (e.key === 'ArrowUp') {
                                    e.preventDefault();
                                    setSlashSelectedIdx((i) => Math.max(0, i - 1));
                                    return;
                                  }
                                  if (e.key === 'Enter') {
                                    e.preventDefault();
                                    applySlashOption(blk.id, filteredSlash[slashSelectedIdx]);
                                    return;
                                  }
                                  if (e.key === 'Escape') {
                                    e.preventDefault();
                                    setSlashFilter(null);
                                    return;
                                  }
                                }
                                if (e.key === 'Tab' && blk.type === 'bullet') {
                                  e.preventDefault();
                                  updateBlocks(
                                    (prev) =>
                                      prev.map((b) =>
                                        b.id === blk.id && b.type === 'bullet'
                                          ? { ...b, indent: e.shiftKey ? 0 : 1 }
                                          : b
                                      ),
                                    { recordUndo: true, immediate: true }
                                  );
                                } else if (e.key === 'Enter' && !e.shiftKey && blk.type !== 'paragraph') {
                                  e.preventDefault();
                                  insertBlockAfter(
                                    blk.id,
                                    blk.type === 'numbered'
                                      ? createBlock('numbered', { index: (blk.index || 1) + 1 })
                                      : createBlock(blk.type)
                                  );
                                } else if (e.key === 'Backspace' && !blk.text) {
                                  if (blocks.length > 1) {
                                    e.preventDefault();
                                    deleteBlock(blk.id);
                                  } else if (blk.type !== 'paragraph') {
                                    e.preventDefault();
                                    const blank = createBlock('paragraph');
                                    updateBlocks(() => [blank], { recordUndo: true, immediate: true });
                                    setFocusedBlockId(blank.id);
                                    focusBlockElement(blank.id);
                                  }
                                } else if (e.key === 'ArrowUp' && !e.shiftKey) {
                                  const ta = e.currentTarget;
                                  const beforeCursor = ta.value.slice(0, ta.selectionStart ?? 0);
                                  if (!beforeCursor.includes('\n')) {
                                    if (focusAdjacentBlock(blk.id, -1)) e.preventDefault();
                                  }
                                } else if (e.key === 'ArrowDown' && !e.shiftKey) {
                                  const ta = e.currentTarget;
                                  const afterCursor = ta.value.slice(ta.selectionEnd ?? ta.value.length);
                                  if (!afterCursor.includes('\n')) {
                                    if (focusAdjacentBlock(blk.id, 1)) e.preventDefault();
                                  }
                                }
                              }}
                              className={`w-full resize-none bg-transparent text-[15.5px] leading-[1.7] text-[var(--ink)] outline-none placeholder:text-[var(--mute)]/55 ${
                                blk.type === 'checklist' && blk.checked ? 'line-through opacity-55' : ''
                              }`}
                            />
                          ) : (
                            <div
                              onClick={() => {
                                setFocusedBlockId(blk.id);
                                focusBlockElement(blk.id);
                              }}
                              className={`cursor-text whitespace-pre-wrap text-[15.5px] leading-[1.7] text-[var(--ink)] ${
                                blk.type === 'checklist' && blk.checked ? 'line-through opacity-55' : ''
                              }`}
                            >
                              {renderRichInline(blk.text)}
                            </div>
                          )}

                          {/* Categorised Slash Command Menu */}
                          {isFocused && slashFilter !== null && filteredSlash.length > 0 && (
                            <div className="absolute left-0 top-full z-40 mt-1 max-h-72 w-72 overflow-y-auto rounded-xl border border-[var(--line)] bg-[var(--card)] p-1.5 shadow-xl">
                              {filteredSlash.map((opt, optIdx) => {
                                const Icon = opt.icon;
                                const prevCat = optIdx > 0 ? filteredSlash[optIdx - 1].category : null;
                                return (
                                  <div key={opt.label}>
                                    {opt.category !== prevCat && (
                                      <div className="px-2 pb-0.5 pt-1.5 text-[10px] font-semibold tracking-wide text-[var(--mute)]">
                                        {opt.category}
                                      </div>
                                    )}
                                    <button
                                      type="button"
                                      onMouseEnter={() => setSlashSelectedIdx(optIdx)}
                                      onMouseDown={(ev) => {
                                        ev.preventDefault();
                                        applySlashOption(blk.id, opt);
                                      }}
                                      className={`flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-xs ${
                                        optIdx === slashSelectedIdx
                                          ? 'bg-[color-mix(in_srgb,var(--e3)_10%,var(--bg))] text-[var(--ink)]'
                                          : 'text-[var(--ink)]/85'
                                      }`}
                                    >
                                      <Icon className="h-3.5 w-3.5 shrink-0 text-[var(--e3)]" />
                                      <span className="font-medium">{opt.label}</span>
                                      <span className="ml-auto text-[10.5px] text-[var(--mute)]">{opt.desc}</span>
                                    </button>
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      </div>
                    )}

                    {blk.type === 'callout' && (
                      <div className="relative my-2">
                        {isFocused || !blk.body.trim() ? (
                          <div className="space-y-2 rounded-xl border border-[var(--line)] bg-[var(--card)] p-3">
                            <div className="flex flex-wrap items-center gap-2">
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
                                className="sd-input w-auto py-1 text-xs font-medium"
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
                                onFocus={() => setFocusedBlockId(blk.id)}
                                onChange={(e) =>
                                  updateBlocks((prev) =>
                                    prev.map((b) =>
                                      b.id === blk.id && b.type === 'callout'
                                        ? { ...b, title: e.target.value }
                                        : b
                                    )
                                  )
                                }
                                placeholder="Optional label…"
                                className="sd-input min-w-[140px] flex-1 py-1 text-xs"
                              />
                              <button
                                type="button"
                                onClick={() => setFocusedBlockId(null)}
                                className="sd-btn px-2 py-1 text-[11px]"
                              >
                                Done
                              </button>
                            </div>
                            <textarea
                              data-block-id={blk.id}
                              rows={Math.max(2, blk.body.split('\n').length)}
                              value={blk.body}
                              onFocus={() => setFocusedBlockId(blk.id)}
                              onMouseUp={(e) => checkTextSelection(blk.id, e.currentTarget)}
                              onChange={(e) =>
                                updateBlocks((prev) =>
                                  prev.map((b) =>
                                    b.id === blk.id && b.type === 'callout'
                                      ? { ...b, body: e.target.value }
                                      : b
                                  )
                                )
                              }
                              placeholder="Write callout or quote text…"
                              className="sd-input w-full text-sm"
                            />
                          </div>
                        ) : (
                          <div
                            onClick={() => setFocusedBlockId(blk.id)}
                            className="cursor-text"
                            title="Click to edit callout"
                          >
                            <CalloutBlockView tone={blk.tone} title={blk.title} body={blk.body} />
                          </div>
                        )}
                      </div>
                    )}

                    {blk.type === 'collapsible' && (
                      <div className="my-2">
                        {isFocused ? (
                          <div className="space-y-2 rounded-xl border border-[var(--line)] bg-[var(--card)] p-3">
                            <div className="flex items-center gap-2">
                              <input
                                type="text"
                                value={blk.title}
                                onChange={(e) =>
                                  updateBlocks((prev) =>
                                    prev.map((b) =>
                                      b.id === blk.id && b.type === 'collapsible'
                                        ? { ...b, title: e.target.value }
                                        : b
                                    )
                                  )
                                }
                                placeholder="Toggle heading…"
                                className="sd-input flex-1 py-1 text-sm font-semibold"
                              />
                              <button
                                type="button"
                                onClick={() => setFocusedBlockId(null)}
                                className="sd-btn px-2 py-1 text-[11px]"
                              >
                                Done
                              </button>
                            </div>
                            <textarea
                              data-block-id={blk.id}
                              rows={Math.max(2, blk.body.split('\n').length)}
                              value={blk.body}
                              onChange={(e) =>
                                updateBlocks((prev) =>
                                  prev.map((b) =>
                                    b.id === blk.id && b.type === 'collapsible'
                                      ? { ...b, body: e.target.value }
                                      : b
                                  )
                                )
                              }
                              placeholder="Content inside expandable section…"
                              className="sd-input w-full text-sm"
                            />
                          </div>
                        ) : (
                          <div className="relative">
                            <CollapsibleBlockView
                              title={blk.title}
                              body={blk.body}
                              defaultOpen={Boolean(blk.defaultOpen)}
                            />
                            <button
                              type="button"
                              onClick={() => setFocusedBlockId(blk.id)}
                              aria-label="Edit collapsible section"
                              className="absolute right-3 top-3 cursor-pointer rounded p-1 text-[var(--mute)] opacity-0 hover:bg-[var(--bg)] hover:text-[var(--ink)] group-hover:opacity-100"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        )}
                      </div>
                    )}

                    {blk.type === 'table' && (
                      <div className="my-3 overflow-x-auto rounded-xl border border-[var(--line)] bg-[var(--card)] p-2.5">
                        {isFocused && (
                          <div className="mb-2 flex flex-wrap items-center gap-2">
                            <input
                              type="text"
                              value={blk.caption || ''}
                              onChange={(e) =>
                                updateBlocks((prev) =>
                                  prev.map((b) =>
                                    b.id === blk.id && b.type === 'table'
                                      ? { ...b, caption: e.target.value }
                                      : b
                                  )
                                )
                              }
                              placeholder="Optional table caption…"
                              className="sd-input max-w-xs py-1 text-xs"
                            />
                            <button
                              type="button"
                              onClick={() =>
                                updateBlocks(
                                  (prev) =>
                                    prev.map((b) =>
                                      b.id === blk.id && b.type === 'table'
                                        ? { ...b, rows: [...b.rows, b.headers.map(() => '')] }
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
                            <button
                              type="button"
                              onClick={() => setFocusedBlockId(null)}
                              className="sd-btn ml-auto px-2 py-1 text-[11px]"
                            >
                              Done
                            </button>
                          </div>
                        )}
                        <table className="w-full border-collapse text-sm" onClick={() => setFocusedBlockId(blk.id)}>
                          <thead>
                            <tr>
                              {blk.headers.map((h, ci) => (
                                <th key={ci} className="border border-[var(--line)] bg-[var(--bg)]/70 p-0 text-left">
                                  <input
                                    type="text"
                                    value={h}
                                    onFocus={() => setFocusedBlockId(blk.id)}
                                    onChange={(e) =>
                                      updateBlocks((prev) =>
                                        prev.map((b) =>
                                          b.id === blk.id && b.type === 'table'
                                            ? {
                                                ...b,
                                                headers: b.headers.map((x, j) => (j === ci ? e.target.value : x)),
                                              }
                                            : b
                                        )
                                      )
                                    }
                                    className="w-full bg-transparent px-2.5 py-1.5 font-semibold text-[var(--ink)] outline-none"
                                  />
                                </th>
                              ))}
                            </tr>
                          </thead>
                          <tbody>
                            {blk.rows.map((row, ri) => (
                              <tr key={ri}>
                                {row.map((cell, ci) => (
                                  <td key={ci} className="border border-[var(--line)] p-0">
                                    <input
                                      type="text"
                                      value={cell}
                                      onFocus={() => setFocusedBlockId(blk.id)}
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
                                      className="w-full bg-transparent px-2.5 py-1.5 text-[var(--ink)] outline-none"
                                    />
                                  </td>
                                ))}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                        {!isFocused && blk.caption && (
                          <p className="mt-1.5 text-xs text-[var(--mute)]">{blk.caption}</p>
                        )}
                      </div>
                    )}

                    {blk.type === 'math' && (
                      <div className="my-2">
                        {isFocused || !blk.latex.trim() ? (
                          <div className="space-y-2 rounded-xl border border-[var(--line)] bg-[var(--card)] p-3">
                            <div className="flex items-center gap-2">
                              <input
                                type="text"
                                value={blk.label || ''}
                                onChange={(e) =>
                                  updateBlocks((prev) =>
                                    prev.map((b) =>
                                      b.id === blk.id && b.type === 'math' ? { ...b, label: e.target.value } : b
                                    )
                                  )
                                }
                                placeholder="Equation label (optional)"
                                className="sd-input flex-1 py-1 text-xs"
                              />
                              <button
                                type="button"
                                onClick={() => setFocusedBlockId(null)}
                                className="sd-btn px-2 py-1 text-[11px]"
                              >
                                Done
                              </button>
                            </div>
                            <input
                              data-block-id={blk.id}
                              type="text"
                              value={blk.latex}
                              onFocus={() => setFocusedBlockId(blk.id)}
                              onChange={(e) =>
                                updateBlocks((prev) =>
                                  prev.map((b) =>
                                    b.id === blk.id && b.type === 'math' ? { ...b, latex: e.target.value } : b
                                  )
                                )
                              }
                              placeholder="LaTeX e.g. E = mc^2 or \\frac{-b \\pm \\sqrt{b^2-4ac}}{2a}"
                              className="sd-input font-mono text-sm"
                            />
                            {blk.latex.trim() && <MathBlockView latex={blk.latex} label={blk.label} />}
                          </div>
                        ) : (
                          <div onClick={() => setFocusedBlockId(blk.id)} className="cursor-pointer" title="Click to edit equation">
                            <MathBlockView latex={blk.latex} label={blk.label} />
                          </div>
                        )}
                      </div>
                    )}

                    {blk.type === 'code' && (
                      <div className="my-2">
                        {isFocused || !blk.code.trim() ? (
                          <div className="space-y-2 rounded-xl border border-[var(--line)] bg-[var(--card)] p-3">
                            <div className="flex items-center gap-2">
                              <input
                                type="text"
                                value={blk.language || ''}
                                onChange={(e) =>
                                  updateBlocks((prev) =>
                                    prev.map((b) =>
                                      b.id === blk.id && b.type === 'code'
                                        ? { ...b, language: e.target.value }
                                        : b
                                    )
                                  )
                                }
                                placeholder="Language (e.g. python, js)"
                                className="sd-input max-w-[180px] py-1 text-xs"
                              />
                              <button
                                type="button"
                                onClick={() => setFocusedBlockId(null)}
                                className="sd-btn ml-auto px-2 py-1 text-[11px]"
                              >
                                Done
                              </button>
                            </div>
                            <textarea
                              data-block-id={blk.id}
                              rows={Math.max(3, blk.code.split('\n').length)}
                              value={blk.code}
                              onFocus={() => setFocusedBlockId(blk.id)}
                              onChange={(e) =>
                                updateBlocks((prev) =>
                                  prev.map((b) =>
                                    b.id === blk.id && b.type === 'code' ? { ...b, code: e.target.value } : b
                                  )
                                )
                              }
                              placeholder="Paste or type code…"
                              className="sd-input w-full font-mono text-xs"
                            />
                          </div>
                        ) : (
                          <div className="relative">
                            <CodeBlockView code={blk.code} language={blk.language} />
                            <button
                              type="button"
                              onClick={() => setFocusedBlockId(blk.id)}
                              aria-label="Edit code block"
                              className="absolute right-16 top-1.5 cursor-pointer rounded p-1 text-[var(--mute)] opacity-0 hover:bg-[var(--card)] hover:text-[var(--ink)] group-hover:opacity-100"
                            >
                              <Pencil className="h-3 w-3" />
                            </button>
                          </div>
                        )}
                      </div>
                    )}

                    {blk.type === 'image' && (
                      <figure className="my-3 space-y-1.5">
                        {blk.src && (
                          <img
                            src={blk.src}
                            alt={blk.alt || blk.caption || 'Note image'}
                            onClick={() => onOpenLightbox?.({ src: blk.src, caption: blk.caption })}
                            className={`mx-auto rounded-xl border border-[var(--line)] object-contain cursor-zoom-in ${
                              blk.width === 'sm'
                                ? 'max-w-[320px]'
                                : blk.width === 'md'
                                  ? 'max-w-[520px]'
                                  : 'w-full'
                            }`}
                          />
                        )}
                        <input
                          type="text"
                          value={blk.caption || ''}
                          onChange={(e) =>
                            updateBlocks((prev) =>
                              prev.map((b) =>
                                b.id === blk.id && b.type === 'image' ? { ...b, caption: e.target.value } : b
                              )
                            )
                          }
                          placeholder="Add a caption…"
                          className="w-full bg-transparent text-center text-xs text-[var(--mute)] outline-none"
                        />
                      </figure>
                    )}

                    {blk.type === 'flow' && (
                      <div className="my-2.5">
                        {isFocused ? (
                          <div className="space-y-2 rounded-xl border border-[var(--line)] bg-[var(--card)] p-3">
                            <input
                              type="text"
                              value={blk.steps.join(' -> ')}
                              onChange={(e) =>
                                updateBlocks((prev) =>
                                  prev.map((b) =>
                                    b.id === blk.id && b.type === 'flow'
                                      ? {
                                          ...b,
                                          steps: e.target.value
                                            .split(/\s*(?:->|→)\s*/)
                                            .filter(Boolean),
                                        }
                                      : b
                                  )
                                )
                              }
                              placeholder="Step 1 -> Step 2 -> Step 3"
                              className="sd-input w-full text-xs"
                            />
                            <button
                              type="button"
                              onClick={() => setFocusedBlockId(null)}
                              className="sd-btn px-2 py-1 text-[11px]"
                            >
                              Done
                            </button>
                          </div>
                        ) : (
                          <div
                            onClick={() => setFocusedBlockId(blk.id)}
                            className="flex cursor-pointer flex-wrap items-center gap-2 rounded-xl border border-[var(--line)] bg-[var(--card)] px-4 py-3"
                            title="Click to edit process flow"
                          >
                            {blk.steps.map((s, si) => (
                              <div key={si} className="flex items-center gap-2">
                                <span className="rounded-lg border border-[var(--line)] bg-[var(--bg)] px-2.5 py-1 text-xs font-medium text-[var(--ink)]">
                                  {s}
                                </span>
                                {si < blk.steps.length - 1 && (
                                  <span className="text-[var(--e3)]">→</span>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}

                    {blk.type === 'link' && (
                      <div className="my-2">
                        {isFocused || !blk.url.trim() ? (
                          <div className="grid gap-2 rounded-xl border border-[var(--line)] bg-[var(--card)] p-3 sm:grid-cols-2">
                            <input
                              type="text"
                              value={blk.label}
                              onChange={(e) =>
                                updateBlocks((prev) =>
                                  prev.map((b) =>
                                    b.id === blk.id && b.type === 'link' ? { ...b, label: e.target.value } : b
                                  )
                                )
                              }
                              placeholder="Link title…"
                              className="sd-input py-1 text-xs"
                            />
                            <input
                              type="url"
                              value={blk.url}
                              onChange={(e) =>
                                updateBlocks((prev) =>
                                  prev.map((b) =>
                                    b.id === blk.id && b.type === 'link' ? { ...b, url: e.target.value } : b
                                  )
                                )
                              }
                              placeholder="https://…"
                              className="sd-input py-1 text-xs"
                            />
                            <button
                              type="button"
                              onClick={() => setFocusedBlockId(null)}
                              className="sd-btn w-fit px-2 py-1 text-[11px]"
                            >
                              Done
                            </button>
                          </div>
                        ) : (
                          <div className="relative">
                            <LinkReferenceBlockView label={blk.label} url={blk.url} note={blk.note} />
                            <button
                              type="button"
                              onClick={() => setFocusedBlockId(blk.id)}
                              aria-label="Edit link"
                              className="absolute right-2.5 top-2.5 cursor-pointer rounded p-1 text-[var(--mute)] opacity-0 hover:bg-[var(--bg)] hover:text-[var(--ink)] group-hover:opacity-100"
                            >
                              <Pencil className="h-3 w-3" />
                            </button>
                          </div>
                        )}
                      </div>
                    )}

                    {blk.type === 'divider' && (
                      <div className="py-3">
                        <hr className="border-[var(--line)]" />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Empty-note gentle guidance OR subtle add-line affordance */}
            {isNoteEmpty ? (
              <div className="mt-6 flex flex-wrap items-center gap-2 border-t border-[var(--line)] pt-5 text-xs text-[var(--mute)]">
                <button
                  type="button"
                  onClick={() => focusBlockElement(blocks[0].id)}
                  className="sd-btn px-3 py-1.5 text-xs font-medium"
                >
                  <Type className="h-3.5 w-3.5 text-[var(--e3)]" />
                  <span>Start writing</span>
                </button>
                <button
                  type="button"
                  onClick={() => onOpenImportAtCursor(null)}
                  className="sd-btn px-3 py-1.5 text-xs font-medium"
                >
                  <Upload className="h-3.5 w-3.5 text-[var(--e3)]" />
                  <span>Import material</span>
                </button>
                <span className="ml-1 text-[11.5px]">
                  or press <kbd className="rounded border border-[var(--line)] px-1 py-0.5 font-mono text-[10px]">/</kbd> for headings, callouts &amp; tables
                </span>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => insertBlockAfter(blocks[blocks.length - 1]?.id || null, createBlock('paragraph'))}
                className="mt-5 flex w-full cursor-pointer items-center gap-2 rounded-lg px-1 py-2 text-left text-xs text-[var(--mute)]/75 transition-colors hover:bg-[var(--card)] hover:text-[var(--ink)]"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Add a block, or type / anywhere inside the document</span>
              </button>
            )}

            {/* Quick external link hint when key terms exist */}
            {Array.isArray(topic.notes.keyTerms) && topic.notes.keyTerms.length > 0 && (
              <section className="mt-8 border-t border-[var(--line)] pt-5">
                <h3 className="mb-2.5 text-xs font-semibold tracking-wide text-[var(--mute)]">
                  Key terms ({topic.notes.keyTerms.length})
                </h3>
                <dl className="divide-y divide-[var(--line)]/70 text-sm">
                  {topic.notes.keyTerms.map((kt) => (
                    <div key={kt.id} className="grid gap-1 py-2 sm:grid-cols-[180px_1fr] sm:gap-4">
                      <dt className="font-semibold text-[var(--ink)]">{kt.term}</dt>
                      <dd className="text-[var(--ink)]/85">{kt.definition}</dd>
                    </div>
                  ))}
                </dl>
              </section>
            )}
          </>
        )}
      </article>
    </div>
  );
}
