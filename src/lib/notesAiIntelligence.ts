/**
 * Native StudyWeb Notes Intelligence for AI note generation and validation.
 *
 * Teaches the assistant to use StudyWeb's REAL `NoteBlockV2` components from
 * `src/types.ts`, validates every block before preview/persistence, assigns
 * app-generated IDs via `makeNoteId`, and converts cleanly through
 * `blocksToStructuredNote()` / `structuredNoteToBlocks()`.
 *
 * Strict invariants:
 * - Never fabricates image URLs or leaves empty image placeholders.
 * - Never lets model-supplied IDs become authoritative.
 * - Rejects unsafe URLs (`javascript:`, `data:`, `vbscript:`) and fake placeholder domains.
 * - Preserves full backward compatibility with Markdown and legacy notes.
 */

import type {
  KeyTermPair,
  NoteBlockV2,
  NoteCalloutTone,
  StructuredNoteData,
} from '../types.ts';
import { makeNoteId } from './noteFormat.ts';
import {
  blocksToStructuredNote,
  NOTE_SCHEMA_VERSION,
  sanitizeSafeUrl,
  structuredNoteToBlocks,
} from './noteSchema.ts';

export type NoteBlockV2Type = NoteBlockV2['type'];

export const SUPPORTED_NOTE_BLOCK_TYPES: readonly NoteBlockV2Type[] = [
  'heading',
  'paragraph',
  'bullet',
  'numbered',
  'checklist',
  'callout',
  'table',
  'math',
  'code',
  'image',
  'flow',
  'collapsible',
  'link',
  'divider',
] as const;

export const SUPPORTED_CALLOUT_TONES: readonly NoteCalloutTone[] = [
  'tip',
  'definition',
  'key-fact',
  'warning',
  'example',
  'formula',
  'quote',
  'important',
  'note',
] as const;

const CALLOUT_TONE_SET = new Set<string>(SUPPORTED_CALLOUT_TONES);
const BLOCK_TYPE_SET = new Set<string>(SUPPORTED_NOTE_BLOCK_TYPES);

const FAKE_URL_RE = /(?:example\.com|placeholder\.com|your-url|insert-link|todo-url|foo\.bar)/i;
const IMAGE_URL_RE = /^(https?:\/\/|data:image\/(?:png|jpeg|jpg|gif|webp);base64,)/i;

const MAX_BLOCKS = 120;
const MAX_TEXT = 6000;
const MAX_LIST_ITEMS = 60;
const MAX_TABLE_ROWS = 40;
const MAX_TABLE_COLS = 12;

export const NATIVE_NOTES_SYSTEM_INSTRUCTION = `Native StudyWeb Notes Studio Components (use these structured blocks in note artifacts and create_note/append_to_note/update_note when generating or editing notes):
- Choose blocks that genuinely fit the subject matter — do NOT force every block type into every note, and avoid overusing callouts (typically 1–3 high-value callouts per section).
- Available NoteBlockV2 types:
  1. heading: { "type": "heading", "level": 1|2|3, "text": "..." }
  2. paragraph: { "type": "paragraph", "text": "..." }
  3. bullet: { "type": "bullet", "text": "...", "indent": 0 } (one block per bullet item)
  4. numbered: { "type": "numbered", "text": "...", "index": 1 } (one block per step)
  5. checklist: { "type": "checklist", "text": "...", "checked": false }
  6. callout: { "type": "callout", "tone": "tip|definition|key-fact|warning|example|formula|quote|important|note", "title": "optional label", "body": "..." }
     - Use "tip" for exam tips, "definition" for core definitions, "key-fact" for essential facts, "warning" for common mistakes/pitfalls, "example" for worked examples, "formula" for key equations in context, "quote" for primary source quotes/citations, "important" for critical distinctions, "note" for brief side remarks.
  7. table: { "type": "table", "headers": ["Col A","Col B"], "rows": [["Cell 1", "Cell 2"]], "caption": "optional" }
  8. math: { "type": "math", "latex": "F = ma", "display": true, "label": "optional" }
  9. code: { "type": "code", "language": "python", "code": "...", "caption": "optional" }
  10. flow: { "type": "flow", "steps": ["Step 1", "Step 2"], "caption": "optional" } (great for biological pathways, mechanisms, historical causation, algorithms)
  11. collapsible: { "type": "collapsible", "title": "Worked Solution / Extra Detail", "body": "...", "defaultOpen": false }
  12. link: { "type": "link", "label": "...", "url": "https://...", "note": "optional" } (ONLY include real, verifiable URLs explicitly provided or well-known authoritative references; never invent placeholder links)
  13. divider: { "type": "divider" }
  14. image: NEVER invent/fabricate image URLs or insert empty image placeholders. Omit image blocks unless the user explicitly supplied a real valid image URL/data URI.
- Subject guidance:
  - Sciences/Biology/Chemistry: headings, crisp definitions, flow diagrams for processes/pathways, comparison tables, exam-tip/warning callouts for common mark-scheme traps, math for equilibrium/stoichiometry.
  - Maths/Physics: formula callouts, dedicated math blocks, collapsible worked examples/derivations, warning callouts for sign/unit traps.
  - Humanities/History/Law/English: headings, structured bullet points, comparison/timeline tables, quote callouts for primary sources, key-fact/important distinctions.
  - Computer Science: code blocks with language tags, flow diagrams for algorithms/pipelines, complexity comparison tables, checklist for debugging/revision.
- Omit "id" fields — StudyWeb generates authoritative block IDs automatically.`;

export interface NoteBlockValidationResult {
  ok: boolean;
  blocks: NoteBlockV2[];
  errors: string[];
  warnings: string[];
  countsByType: Partial<Record<NoteBlockV2Type, number>>;
}

export interface ValidateGeneratedNoteBlocksOptions {
  preserveExistingIds?: boolean;
}

function asObj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function asStr(v: unknown, maxLen = MAX_TEXT): string {
  return typeof v === 'string' ? v.replace(/\r\n/g, '\n').trim().slice(0, maxLen) : '';
}

function isSafeAndRealUrl(raw: string): { safe: boolean; url: string; reason?: string } {
  const cleaned = sanitizeSafeUrl(raw);
  if (!cleaned) return { safe: false, url: '', reason: 'Unsafe or invalid URL protocol.' };
  if (FAKE_URL_RE.test(cleaned)) {
    return { safe: false, url: '', reason: `Placeholder/fabricated URL rejected ("${cleaned}").` };
  }
  return { safe: true, url: cleaned };
}

function validateMathNotation(latex: string): string | null {
  if (!latex.trim()) return 'Math block has empty LaTeX.';
  let depth = 0;
  for (let i = 0; i < latex.length; i += 1) {
    const ch = latex[i];
    if (ch === '\\') {
      i += 1;
      continue;
    }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth < 0) return `Math block has unmatched closing brace "}" in "${latex.slice(0, 60)}".`;
    }
  }
  if (depth !== 0) {
    return `Math block has unmatched opening brace "{" in "${latex.slice(0, 60)}".`;
  }
  return null;
}

function blockFingerprint(b: NoteBlockV2): string {
  switch (b.type) {
    case 'heading':
      return `heading:${b.level}:${b.text.toLowerCase()}`;
    case 'paragraph':
      return `paragraph:${b.text.toLowerCase()}`;
    case 'callout':
      return `callout:${b.tone}:${(b.title || '').toLowerCase()}:${b.body.toLowerCase()}`;
    case 'math':
      return `math:${b.latex.trim()}`;
    case 'code':
      return `code:${(b.language || '').toLowerCase()}:${b.code.trim()}`;
    case 'link':
      return `link:${b.url.toLowerCase()}`;
    default:
      return '';
  }
}

function normalizeImageWidth(raw: unknown): 'sm' | 'md' | 'lg' | 'full' | undefined {
  if (raw === 'sm' || raw === 'md' || raw === 'lg' || raw === 'full') return raw;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    if (raw <= 35) return 'sm';
    if (raw <= 65) return 'md';
    if (raw <= 90) return 'lg';
    return 'full';
  }
  return undefined;
}

/**
 * Validate and normalize AI-generated `NoteBlockV2` blocks into StudyWeb's exact schema.
 * - Generates fresh app-side IDs for every block via `makeNoteId`.
 * - Normalizes minor AI shape variations (e.g. `items` arrays, callout `text` -> `body`,
 *   table `{ text }` cells -> `string`, image `dataUrl` -> `src`, flow `{ title, detail }` -> `string`).
 * - Flags/drops empty headings, empty content, broken tables, invalid math,
 *   unknown callout tones, duplicate blocks, unsafe/fabricated links, and empty/fabricated images.
 */
export function validateGeneratedNoteBlocks(
  rawBlocks: unknown,
  opts?: ValidateGeneratedNoteBlocksOptions
): NoteBlockValidationResult {
  const preserveIds = opts?.preserveExistingIds === true;
  const errors: string[] = [];
  const warnings: string[] = [];
  const blocks: NoteBlockV2[] = [];
  const countsByType: Partial<Record<NoteBlockV2Type, number>> = {};

  if (!Array.isArray(rawBlocks)) {
    return {
      ok: false,
      blocks: [],
      errors: ['blocks must be an array.'],
      warnings: [],
      countsByType,
    };
  }

  let currentSectionId: string | undefined;
  const seenFingerprints = new Set<string>();
  let calloutCount = 0;

  for (let i = 0; i < Math.min(rawBlocks.length, MAX_BLOCKS); i += 1) {
    const obj = asObj(rawBlocks[i]);
    if (!obj) {
      warnings.push(`Skipped malformed block at index ${i}.`);
      continue;
    }

    const rawType = asStr(obj.type, 40).toLowerCase();
    if (!BLOCK_TYPE_SET.has(rawType)) {
      errors.push(`Block ${i + 1} has unsupported type "${rawType || '(missing)'}".`);
      continue;
    }
    const type = rawType as NoteBlockV2Type;
    const existingBlockId = preserveIds ? asStr(obj.id, 120) : '';
    const existingSecId = preserveIds ? asStr(obj.sectionId, 120) : '';
    const id = existingBlockId || makeNoteId('blk');
    const resolvedSecId = existingSecId || currentSectionId;
    const secMeta = resolvedSecId ? { sectionId: resolvedSecId } : {};

    if (type === 'heading') {
      const text = asStr(obj.text, 200);
      if (!text) {
        warnings.push(`Dropped empty heading block at index ${i + 1}.`);
        continue;
      }
      const lvl = Number(obj.level);
      const level: 1 | 2 | 3 = lvl === 1 ? 1 : lvl === 3 ? 3 : 2;
      if (level <= 2) {
        currentSectionId = existingSecId || makeNoteId('sec');
      }
      const headingSectionId = existingSecId || currentSectionId;
      const b: NoteBlockV2 = {
        id,
        type: 'heading',
        level,
        text,
        ...(headingSectionId ? { sectionId: headingSectionId } : {}),
      };
      const fp = blockFingerprint(b);
      if (fp && seenFingerprints.has(fp)) {
        warnings.push(`Removed duplicate heading "${text}".`);
        continue;
      }
      seenFingerprints.add(fp);
      blocks.push(b);
      countsByType.heading = (countsByType.heading || 0) + 1;
      continue;
    }

    if (type === 'paragraph') {
      const text = asStr(obj.text, MAX_TEXT);
      if (!text) {
        warnings.push(`Dropped empty paragraph block at index ${i + 1}.`);
        continue;
      }
      const b: NoteBlockV2 = { id, type: 'paragraph', text, ...secMeta };
      const fp = blockFingerprint(b);
      if (fp && seenFingerprints.has(fp)) {
        warnings.push(`Removed duplicate paragraph at index ${i + 1}.`);
        continue;
      }
      seenFingerprints.add(fp);
      blocks.push(b);
      countsByType.paragraph = (countsByType.paragraph || 0) + 1;
      continue;
    }

    if (type === 'bullet' || type === 'numbered' || type === 'checklist') {
      // Accept both canonical single-item form ({ type, text }) and array shorthand ({ type, items })
      if (Array.isArray(obj.items)) {
        let added = 0;
        for (const rawItem of obj.items.slice(0, MAX_LIST_ITEMS)) {
          const itemObj = asObj(rawItem);
          const itemText =
            typeof rawItem === 'string' ? asStr(rawItem, 1200) : asStr(itemObj?.text, 1200);
          if (!itemText) continue;
          const preservedItemId = preserveIds ? asStr(itemObj?.id, 120) : '';
          const itemId = preservedItemId || makeNoteId('blk');
          if (type === 'bullet') {
            blocks.push({ id: itemId, type: 'bullet', text: itemText, ...secMeta });
          } else if (type === 'numbered') {
            blocks.push({
              id: itemId,
              type: 'numbered',
              text: itemText,
              index: added + 1,
              ...secMeta,
            });
          } else {
            blocks.push({
              id: itemId,
              type: 'checklist',
              text: itemText,
              checked: Boolean(itemObj?.checked),
              ...secMeta,
            });
          }
          added += 1;
          countsByType[type] = (countsByType[type] || 0) + 1;
        }
        if (added === 0) {
          warnings.push(`Dropped empty ${type} list block at index ${i + 1}.`);
        }
        continue;
      }

      const text = asStr(obj.text, 1200);
      if (!text) {
        warnings.push(`Dropped empty ${type} block at index ${i + 1}.`);
        continue;
      }
      if (type === 'bullet') {
        const indent =
          typeof obj.indent === 'number' && Number.isFinite(obj.indent)
            ? Math.max(0, Math.min(4, Math.floor(obj.indent)))
            : undefined;
        blocks.push({
          id,
          type: 'bullet',
          text,
          ...(indent !== undefined ? { indent } : {}),
          ...secMeta,
        });
      } else if (type === 'numbered') {
        const index =
          typeof obj.index === 'number' && Number.isFinite(obj.index) && obj.index > 0
            ? Math.floor(obj.index)
            : undefined;
        blocks.push({
          id,
          type: 'numbered',
          text,
          ...(index !== undefined ? { index } : {}),
          ...secMeta,
        });
      } else {
        blocks.push({
          id,
          type: 'checklist',
          text,
          checked: Boolean(obj.checked),
          ...secMeta,
        });
      }
      countsByType[type] = (countsByType[type] || 0) + 1;
      continue;
    }

    if (type === 'callout') {
      const body = asStr(obj.body ?? obj.text, MAX_TEXT);
      if (!body) {
        warnings.push(`Dropped empty callout block at index ${i + 1}.`);
        continue;
      }
      const rawTone = asStr(obj.tone, 40).toLowerCase();
      let tone: NoteCalloutTone = 'note';
      if (CALLOUT_TONE_SET.has(rawTone)) {
        tone = rawTone as NoteCalloutTone;
      } else if (rawTone) {
        warnings.push(`Invalid callout tone "${rawTone}" normalized to "note" at block ${i + 1}.`);
      }
      const title = asStr(obj.title, 120) || undefined;
      const b: NoteBlockV2 = {
        id,
        type: 'callout',
        tone,
        ...(title ? { title } : {}),
        body,
        ...secMeta,
      };
      const fp = blockFingerprint(b);
      if (fp && seenFingerprints.has(fp)) {
        warnings.push(`Removed duplicate callout at index ${i + 1}.`);
        continue;
      }
      seenFingerprints.add(fp);
      calloutCount += 1;
      blocks.push(b);
      countsByType.callout = (countsByType.callout || 0) + 1;
      continue;
    }

    if (type === 'table') {
      const rawHeaders = Array.isArray(obj.headers) ? obj.headers : [];
      const headers = rawHeaders.map((h) => asStr(h, 160)).slice(0, MAX_TABLE_COLS);
      const rawRows = Array.isArray(obj.rows) ? obj.rows : [];
      if (headers.length === 0 || headers.every((h) => !h)) {
        errors.push(`Table block ${i + 1} is missing non-empty headers.`);
        continue;
      }
      const colCount = headers.length;
      const rows: string[][] = [];
      let hadMismatch = false;
      for (const rawRow of rawRows.slice(0, MAX_TABLE_ROWS)) {
        if (!Array.isArray(rawRow)) continue;
        if (rawRow.length !== colCount) hadMismatch = true;
        const row: string[] = [];
        for (let c = 0; c < colCount; c += 1) {
          const cellRaw = rawRow[c];
          const text =
            typeof cellRaw === 'string'
              ? asStr(cellRaw, 800)
              : asStr(asObj(cellRaw)?.text, 800);
          row.push(text);
        }
        if (row.some((cell) => cell.length > 0)) {
          rows.push(row);
        }
      }
      if (rows.length === 0) {
        errors.push(`Table block ${i + 1} has no non-empty rows.`);
        continue;
      }
      if (hadMismatch) {
        warnings.push(
          `Table block ${i + 1} had uneven row dimensions and was padded/trimmed to ${colCount} columns.`
        );
      }
      const caption = asStr(obj.caption, 200) || undefined;
      blocks.push({
        id,
        type: 'table',
        headers,
        rows,
        ...(caption ? { caption } : {}),
        ...secMeta,
      });
      countsByType.table = (countsByType.table || 0) + 1;
      continue;
    }

    if (type === 'math') {
      const latex = asStr(obj.latex, 2000);
      const mathErr = validateMathNotation(latex);
      if (mathErr) {
        warnings.push(`Dropped invalid math block ${i + 1}: ${mathErr}`);
        continue;
      }
      const label = asStr(obj.label, 120) || undefined;
      const b: NoteBlockV2 = {
        id,
        type: 'math',
        latex,
        display: obj.display !== false,
        ...(label ? { label } : {}),
        ...secMeta,
      };
      const fp = blockFingerprint(b);
      if (fp && seenFingerprints.has(fp)) {
        warnings.push(`Removed duplicate math block at index ${i + 1}.`);
        continue;
      }
      seenFingerprints.add(fp);
      blocks.push(b);
      countsByType.math = (countsByType.math || 0) + 1;
      continue;
    }

    if (type === 'code') {
      const code =
        typeof obj.code === 'string'
          ? obj.code.replace(/\r\n/g, '\n').trimEnd().slice(0, MAX_TEXT)
          : '';
      if (!code.trim()) {
        warnings.push(`Dropped empty code block at index ${i + 1}.`);
        continue;
      }
      const language = asStr(obj.language, 40) || undefined;
      const caption = asStr(obj.caption, 200) || undefined;
      blocks.push({
        id,
        type: 'code',
        code,
        ...(language ? { language } : {}),
        ...(caption ? { caption } : {}),
        ...secMeta,
      });
      countsByType.code = (countsByType.code || 0) + 1;
      continue;
    }

    if (type === 'image') {
      const src = asStr(obj.src ?? obj.url ?? obj.dataUrl, 200_000);
      if (!src || !IMAGE_URL_RE.test(src) || FAKE_URL_RE.test(src)) {
        warnings.push(
          `Dropped empty or fabricated image block at index ${i + 1}. Never invent image URLs.`
        );
        continue;
      }
      const caption = asStr(obj.caption, 240) || undefined;
      const alt = asStr(obj.alt, 240) || undefined;
      const width = normalizeImageWidth(obj.width ?? obj.widthPct);
      blocks.push({
        id,
        type: 'image',
        src,
        ...(caption ? { caption } : {}),
        ...(alt ? { alt } : {}),
        ...(width ? { width } : {}),
        ...secMeta,
      });
      countsByType.image = (countsByType.image || 0) + 1;
      continue;
    }

    if (type === 'flow') {
      const rawSteps = Array.isArray(obj.steps) ? obj.steps : [];
      const steps: string[] = [];
      for (const rawStep of rawSteps.slice(0, 20)) {
        if (typeof rawStep === 'string') {
          const text = asStr(rawStep, 400);
          if (text) steps.push(text);
        } else {
          const sObj = asObj(rawStep);
          if (!sObj) continue;
          const title = asStr(sObj.title, 160);
          const detail = asStr(sObj.detail, 400);
          if (title && detail) steps.push(`${title}: ${detail}`);
          else if (title) steps.push(title);
        }
      }
      if (steps.length < 2) {
        warnings.push(`Dropped flow block ${i + 1}: needs at least 2 non-empty steps.`);
        continue;
      }
      const caption = asStr(obj.caption, 200) || undefined;
      blocks.push({
        id,
        type: 'flow',
        steps,
        ...(caption ? { caption } : {}),
        ...secMeta,
      });
      countsByType.flow = (countsByType.flow || 0) + 1;
      continue;
    }

    if (type === 'collapsible') {
      const title = asStr(obj.title, 160);
      const body = asStr(obj.body, MAX_TEXT);
      if (!title || !body) {
        warnings.push(`Dropped incomplete collapsible block at index ${i + 1}.`);
        continue;
      }
      blocks.push({
        id,
        type: 'collapsible',
        title,
        body,
        defaultOpen: Boolean(obj.defaultOpen),
        ...secMeta,
      });
      countsByType.collapsible = (countsByType.collapsible || 0) + 1;
      continue;
    }

    if (type === 'link') {
      const rawUrl = asStr(obj.url, 500);
      const urlCheck = isSafeAndRealUrl(rawUrl);
      if (!urlCheck.safe) {
        warnings.push(`Dropped link block at index ${i + 1}: ${urlCheck.reason}`);
        continue;
      }
      const label = asStr(obj.label, 200) || urlCheck.url;
      const note = asStr(obj.note, 400) || undefined;
      blocks.push({
        id,
        type: 'link',
        label,
        url: urlCheck.url,
        ...(note ? { note } : {}),
        ...secMeta,
      });
      countsByType.link = (countsByType.link || 0) + 1;
      continue;
    }

    if (type === 'divider') {
      if (blocks.length === 0 || blocks[blocks.length - 1]?.type === 'divider') {
        continue;
      }
      blocks.push({ id, type: 'divider', ...secMeta });
      countsByType.divider = (countsByType.divider || 0) + 1;
    }
  }

  if (rawBlocks.length > MAX_BLOCKS) {
    warnings.push(`Truncated note to ${MAX_BLOCKS} blocks.`);
  }
  if (calloutCount > 6 && blocks.length > 0 && calloutCount / blocks.length > 0.5) {
    warnings.push(
      'This note uses a high ratio of callout blocks; consider converting some to paragraphs or bullets for readability.'
    );
  }
  if (blocks.length === 0) {
    errors.push('No valid NoteBlockV2 blocks remained after validation.');
  }

  return {
    ok: errors.length === 0 && blocks.length > 0,
    blocks,
    errors,
    warnings,
    countsByType,
  };
}

export function summarizeNativeBlocks(blocks: NoteBlockV2[]): string {
  const counts = new Map<string, number>();
  for (const b of blocks) {
    counts.set(b.type, (counts.get(b.type) || 0) + 1);
  }
  return Array.from(counts.entries())
    .map(([type, count]) => `${count} ${type}${count === 1 ? '' : 's'}`)
    .join(' · ');
}

function normalizeKeyTerms(
  terms?: Array<{ id?: string; term: string; definition: string }>
): KeyTermPair[] {
  if (!Array.isArray(terms)) return [];
  return terms
    .filter((t) => t && t.term?.trim() && t.definition?.trim())
    .map((t) => ({
      id: t.id?.trim() || makeNoteId('kt'),
      term: t.term.trim(),
      definition: t.definition.trim(),
    }));
}

/**
 * Convert validated native `NoteBlockV2[]` into a canonical `StructuredNoteData`
 * using `blocksToStructuredNote()` while preserving the exact native blocks.
 */
export function buildStructuredNoteFromBlocks(params: {
  blocks: NoteBlockV2[];
  summary?: string;
  keyTerms?: Array<{ id?: string; term: string; definition: string }>;
  existingBase?: Partial<StructuredNoteData>;
}): StructuredNoteData {
  const base: StructuredNoteData = {
    schemaVersion: NOTE_SCHEMA_VERSION,
    summary: params.summary ?? params.existingBase?.summary ?? '',
    sections: params.existingBase?.sections ?? [],
    keyTerms:
      params.keyTerms !== undefined
        ? normalizeKeyTerms(params.keyTerms)
        : params.existingBase?.keyTerms ?? [],
    examTip: params.existingBase?.examTip ?? '',
    workedExample: params.existingBase?.workedExample ?? '',
    ...(params.existingBase?.accentColor ? { accentColor: params.existingBase.accentColor } : {}),
    updatedAt: new Date().toISOString(),
    blocks: params.blocks,
  };
  const synced = blocksToStructuredNote(params.blocks, base);
  const resolvedSummary = params.summary?.trim() || synced.summary || '';
  const resolvedKeyTerms =
    params.keyTerms && params.keyTerms.length > 0
      ? normalizeKeyTerms(params.keyTerms)
      : synced.keyTerms;
  return {
    ...synced,
    schemaVersion: NOTE_SCHEMA_VERSION,
    summary: resolvedSummary,
    keyTerms: resolvedKeyTerms,
    blocks: params.blocks,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Ensure a `StructuredNoteData` exposes its native `blocks` (upgrading legacy
 * notes transparently via `structuredNoteToBlocks()`).
 */
export function getCanonicalNoteBlocks(structured: StructuredNoteData): NoteBlockV2[] {
  if (Array.isArray(structured.blocks) && structured.blocks.length > 0) {
    return structured.blocks;
  }
  return structuredNoteToBlocks(structured);
}

/**
 * Render a concise readable Markdown preview for `NoteBlockV2[]` (used inside
 * chat artifact cards and fallback previews; actual persistence saves native `blocks`).
 */
export function noteBlocksToPreviewMarkdown(blocks: NoteBlockV2[]): string {
  const lines: string[] = [];
  for (const b of blocks) {
    switch (b.type) {
      case 'heading':
        lines.push(`${'#'.repeat(b.level)} ${b.text}`);
        break;
      case 'paragraph':
        lines.push(b.text);
        break;
      case 'bullet':
        lines.push(`${'  '.repeat(b.indent || 0)}- ${b.text}`);
        break;
      case 'numbered':
        lines.push(`${b.index ?? 1}. ${b.text}`);
        break;
      case 'checklist':
        lines.push(`- [${b.checked ? 'x' : ' '}] ${b.text}`);
        break;
      case 'callout':
        lines.push(`> **${b.title || b.tone.toUpperCase()}**: ${b.body}`);
        break;
      case 'table':
        lines.push(`| ${b.headers.join(' | ')} |`);
        lines.push(`| ${b.headers.map(() => '---').join(' | ')} |`);
        for (const r of b.rows) {
          lines.push(`| ${r.join(' | ')} |`);
        }
        break;
      case 'math':
        lines.push(b.display ? `$$\n${b.latex}\n$$` : `$${b.latex}$`);
        break;
      case 'code':
        lines.push(`\`\`\`${b.language || ''}\n${b.code}\n\`\`\``);
        break;
      case 'flow':
        lines.push(b.steps.join(' → '));
        break;
      case 'collapsible':
        lines.push(`<details><summary>${b.title}</summary>\n\n${b.body}\n</details>`);
        break;
      case 'link':
        lines.push(`[${b.label}](${b.url})${b.note ? ` — ${b.note}` : ''}`);
        break;
      case 'divider':
        lines.push('---');
        break;
      case 'image':
        lines.push(`![${b.alt || b.caption || 'Image'}](${b.src})`);
        break;
    }
  }
  return lines.join('\n\n').trim();
}
