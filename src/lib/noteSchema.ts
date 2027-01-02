import {
  KeyTermPair,
  NoteAccentColor,
  NoteBlockV2,
  NoteCalloutTone,
  NoteMigrationMeta,
  NoteOriginalBackup,
  NotePartRole,
  NoteProcessingLevel,
  NoteSectionBlock,
  NoteTransformSnapshot,
  StructuredNoteData,
  WorkspaceData,
} from '../types.ts';
import {
  encodeNoteImagePoint,
  isNoteImagePoint,
  parseNoteImagePoint,
} from './imageUtils.ts';
import { normalizeNoteColor } from './noteColors.ts';
import {
  encodeCalloutPoint,
  encodeCodePoint,
  encodeMathPoint,
  isCalloutPoint,
  isCodePoint,
  isMathPoint,
  makeNoteId,
  parseCalloutPoint,
  parseCodePoint,
  parseMathPoint,
} from './noteFormat.ts';
import {
  computeQuickChecksum,
  getFullNoteBackupSync,
  loadFullNoteBackup,
  saveFullNoteBackupSync,
} from './noteBackupStore.ts';

export const NOTE_SCHEMA_VERSION = 2;

const MAX_TRANSFORM_SNAPSHOTS = 6;
const MAX_BACKUP_SECTIONS_CHARS = 80_000;

export const COLLAPSIBLE_PREFIX = '@collapsible:';
export const LINK_PREFIX = '@link:';
export const TABLE_CAPTION_PREFIX = '@table-caption:';
export const FLOW_CAPTION_PREFIX = '@flow-caption:';

// ---------------------------------------------------------------------------
// Extended point encoders/decoders (backward-compatible with existing points)
// ---------------------------------------------------------------------------

export function encodeCollapsiblePoint(title: string, body: string, defaultOpen = false): string {
  return `${COLLAPSIBLE_PREFIX}${JSON.stringify({ title, body, defaultOpen })}`;
}

export function isCollapsiblePoint(point: string): boolean {
  return typeof point === 'string' && point.trimStart().startsWith(COLLAPSIBLE_PREFIX);
}

export function parseCollapsiblePoint(
  point: string
): { title: string; body: string; defaultOpen: boolean } | null {
  const trimmed = point.trimStart();
  if (!trimmed.startsWith(COLLAPSIBLE_PREFIX)) return null;
  try {
    const parsed = JSON.parse(trimmed.slice(COLLAPSIBLE_PREFIX.length)) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return null;
    const title = String(parsed.title || 'Details').trim() || 'Details';
    const body = String(parsed.body || '');
    return { title, body, defaultOpen: Boolean(parsed.defaultOpen) };
  } catch {
    return null;
  }
}

export function encodeLinkPoint(label: string, url: string, note?: string): string {
  const safeUrl = sanitizeSafeUrl(url);
  return `${LINK_PREFIX}${JSON.stringify({ label: label.trim() || safeUrl, url: safeUrl, ...(note ? { note } : {}) })}`;
}

export function isLinkPoint(point: string): boolean {
  return typeof point === 'string' && point.trimStart().startsWith(LINK_PREFIX);
}

export function parseLinkPoint(point: string): { label: string; url: string; note?: string } | null {
  const trimmed = point.trimStart();
  if (!trimmed.startsWith(LINK_PREFIX)) return null;
  try {
    const parsed = JSON.parse(trimmed.slice(LINK_PREFIX.length)) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return null;
    const url = sanitizeSafeUrl(String(parsed.url || ''));
    if (!url) return null;
    return {
      label: String(parsed.label || url).trim() || url,
      url,
      ...(typeof parsed.note === 'string' && parsed.note.trim() ? { note: parsed.note.trim() } : {}),
    };
  } catch {
    return null;
  }
}

export function sanitizeSafeUrl(raw: string): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  if (/^(https?:\/\/|mailto:|#)/i.test(trimmed)) return trimmed;
  if (/^[a-z0-9.-]+\.[a-z]{2,}(\/|$)/i.test(trimmed)) return `https://${trimmed}`;
  return '';
}

function mapLegacyCalloutType(raw?: string): NoteCalloutTone {
  const t = String(raw || '').toLowerCase().trim();
  if (t === 'tip') return 'tip';
  if (t === 'warning' || t === 'caution' || t === 'risk') return 'warning';
  if (t === 'important' || t === 'critical') return 'important';
  if (t === 'example' || t === 'case-study') return 'example';
  if (t === 'formula' || t === 'equation') return 'formula';
  if (t === 'quote' || t === 'cite') return 'quote';
  if (t === 'definition' || t === 'def') return 'definition';
  if (t === 'key-fact' || t === 'fact' || t === 'key') return 'key-fact';
  return 'note';
}

export function mapToneToLegacyCalloutType(
  tone: NoteCalloutTone
): 'note' | 'tip' | 'warning' | 'important' | 'example' | 'formula' | 'quote' {
  switch (tone) {
    case 'tip':
      return 'tip';
    case 'warning':
      return 'warning';
    case 'example':
      return 'example';
    case 'formula':
      return 'formula';
    case 'quote':
      return 'quote';
    case 'note':
      return 'note';
    case 'important':
    case 'definition':
    case 'key-fact':
    default:
      return 'important';
  }
}

function isTableRowLine(line: string): boolean {
  const t = line.trim();
  return t.startsWith('|') && t.endsWith('|') && t.length > 2;
}

function isTableSeparatorLine(line: string): boolean {
  const t = line.trim();
  if (!isTableRowLine(t)) return false;
  const cells = t
    .slice(1, -1)
    .split('|')
    .map((c) => c.trim());
  return cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

function splitTableCells(line: string): string[] {
  return line
    .trim()
    .slice(1, -1)
    .split('|')
    .map((c) => c.trim());
}

// ---------------------------------------------------------------------------
// Conversion: StructuredNoteData <-> NoteBlockV2[]
// ---------------------------------------------------------------------------

export function structuredNoteToBlocks(note: Partial<StructuredNoteData> | null | undefined): NoteBlockV2[] {
  if (!note || typeof note !== 'object') return [];
  const blocks: NoteBlockV2[] = [];

  if (typeof note.summary === 'string' && note.summary.trim()) {
    blocks.push({
      id: 'blk_summary',
      type: 'callout',
      tone: 'key-fact',
      title: 'Summary',
      body: note.summary.trim(),
    });
  }

  const sections = Array.isArray(note.sections) ? note.sections : [];
  sections.forEach((sec, sIdx) => {
    if (!sec || typeof sec !== 'object') return;
    const secId = typeof sec.id === 'string' && sec.id.trim() ? sec.id : makeNoteId('sec');
    if (typeof sec.heading === 'string' && sec.heading.trim()) {
      blocks.push({
        id: `blk_h_${secId}_${sIdx}`,
        type: 'heading',
        text: sec.heading.trim(),
        level: 2,
        sectionId: secId,
        ...(sec.partRole ? { partRole: sec.partRole } : {}),
        ...(sec.accentColor && sec.accentColor !== 'default' ? { accentColor: sec.accentColor } : {}),
      });
    }

    const points = Array.isArray(sec.points) ? sec.points : [];
    let i = 0;
    let pendingTableColor: NoteAccentColor | undefined;
    let pendingTableCaption: string | undefined;

    while (i < points.length) {
      const raw = String(points[i] ?? '');
      const trimmed = raw.trim();
      if (!trimmed) {
        i += 1;
        continue;
      }

      if (trimmed.startsWith('@table-color:')) {
        pendingTableColor = normalizeNoteColor(trimmed.slice('@table-color:'.length).trim());
        i += 1;
        continue;
      }

      if (trimmed.startsWith(TABLE_CAPTION_PREFIX)) {
        pendingTableCaption = trimmed.slice(TABLE_CAPTION_PREFIX.length).trim();
        i += 1;
        continue;
      }

      if (trimmed === '@divider' || /^(-{3,}|\*{3,})$/.test(trimmed)) {
        blocks.push({ id: `blk_div_${secId}_${i}`, type: 'divider', sectionId: secId });
        i += 1;
        continue;
      }

      if (isTableRowLine(trimmed)) {
        const tableLines: string[] = [];
        while (i < points.length && isTableRowLine(String(points[i] ?? ''))) {
          tableLines.push(String(points[i]).trim());
          i += 1;
        }
        const filtered = tableLines.filter((l) => !isTableSeparatorLine(l));
        if (filtered.length > 0) {
          const headers = splitTableCells(filtered[0]);
          const rows = filtered.slice(1).map((line) => {
            const cells = splitTableCells(line);
            while (cells.length < headers.length) cells.push('');
            return cells.slice(0, headers.length);
          });
          blocks.push({
            id: `blk_tbl_${secId}_${i}`,
            type: 'table',
            headers,
            rows,
            ...(pendingTableCaption ? { caption: pendingTableCaption } : {}),
            ...(pendingTableColor && pendingTableColor !== 'default'
              ? { accentColor: pendingTableColor }
              : {}),
            sectionId: secId,
          });
        }
        pendingTableColor = undefined;
        pendingTableCaption = undefined;
        continue;
      }

      if (isCollapsiblePoint(trimmed)) {
        const col = parseCollapsiblePoint(trimmed);
        if (col) {
          blocks.push({
            id: `blk_col_${secId}_${i}`,
            type: 'collapsible',
            title: col.title,
            body: col.body,
            defaultOpen: col.defaultOpen,
            sectionId: secId,
          });
          i += 1;
          continue;
        }
      }

      if (isLinkPoint(trimmed)) {
        const lnk = parseLinkPoint(trimmed);
        if (lnk) {
          blocks.push({
            id: `blk_lnk_${secId}_${i}`,
            type: 'link',
            label: lnk.label,
            url: lnk.url,
            ...(lnk.note ? { note: lnk.note } : {}),
            sectionId: secId,
          });
          i += 1;
          continue;
        }
      }

      if (isCalloutPoint(trimmed)) {
        const c = parseCalloutPoint(trimmed);
        if (c) {
          // Preserve exact tone using title hint when needed (fixes legacy round-trip bug!)
          const inferredTone =
            c.type === 'important' && /^definition\b/i.test(c.title || '')
              ? 'definition'
              : c.type === 'important' && /^(key\s*fact|remember|summary)\b/i.test(c.title || '')
                ? 'key-fact'
                : mapLegacyCalloutType(c.type);
          blocks.push({
            id: `blk_call_${secId}_${i}`,
            type: 'callout',
            tone: inferredTone,
            ...(c.title ? { title: c.title } : {}),
            body: c.body,
            sectionId: secId,
          });
          i += 1;
          continue;
        }
      }

      if (isMathPoint(trimmed)) {
        const m = parseMathPoint(trimmed);
        if (m) {
          blocks.push({
            id: `blk_math_${secId}_${i}`,
            type: 'math',
            latex: m.latex,
            ...(m.label ? { label: m.label } : {}),
            display: true,
            sectionId: secId,
          });
          i += 1;
          continue;
        }
      }

      if (isCodePoint(trimmed)) {
        const c = parseCodePoint(trimmed);
        if (c) {
          blocks.push({
            id: `blk_code_${secId}_${i}`,
            type: 'code',
            code: c.code,
            language: c.lang || 'text',
            sectionId: secId,
          });
          i += 1;
          continue;
        }
      }

      if (isNoteImagePoint(trimmed)) {
        const img = parseNoteImagePoint(trimmed);
        if (img) {
          const widthMap: Record<string, 'sm' | 'md' | 'lg' | 'full'> = {
            compact: 'sm',
            medium: 'md',
            wide: 'lg',
            full: 'full',
          };
          blocks.push({
            id: `blk_img_${secId}_${i}`,
            type: 'image',
            src: img.src,
            ...(img.caption ? { caption: img.caption } : {}),
            ...(img.width && widthMap[img.width] ? { width: widthMap[img.width] } : {}),
            sectionId: secId,
          });
          i += 1;
          continue;
        }
      }

      if (trimmed.startsWith('### ')) {
        blocks.push({
          id: `blk_sh_${secId}_${i}`,
          type: 'heading',
          text: trimmed.slice(4).trim(),
          level: 3,
          sectionId: secId,
        });
        i += 1;
        continue;
      }

      if (trimmed.startsWith('📌 ')) {
        let rest = trimmed.slice('📌 '.length).trim();
        let accentColor: NoteAccentColor | undefined;
        const colorMatch = rest.match(/^\[color:(default|blue|green|purple|amber|rose)\]\s*/i);
        if (colorMatch) {
          accentColor = normalizeNoteColor(colorMatch[1]);
          rest = rest.slice(colorMatch[0].length).trim();
        }
        const pipeIdx = rest.indexOf('|');
        const title = pipeIdx >= 0 ? rest.slice(0, pipeIdx).trim() : '';
        const body = pipeIdx >= 0 ? rest.slice(pipeIdx + 1).trim() : rest;
        const tone: NoteCalloutTone = /^definition\b/i.test(title)
          ? 'definition'
          : /^warning|^caution|^pitfall|^avoid/i.test(title)
            ? 'warning'
            : /^example|^case\s*study/i.test(title)
              ? 'example'
              : /^formula|^equation/i.test(title)
                ? 'formula'
                : /^tip\b/i.test(title)
                  ? 'tip'
                  : 'key-fact';
        blocks.push({
          id: `blk_fact_${secId}_${i}`,
          type: 'callout',
          tone,
          ...(title ? { title } : {}),
          body,
          ...(accentColor && accentColor !== 'default' ? { accentColor } : {}),
          sectionId: secId,
        });
        i += 1;
        continue;
      }

      if (trimmed.startsWith('⇒ ')) {
        const steps = trimmed
          .slice('⇒ '.length)
          .split(/\s*→\s*/)
          .map((s) => s.trim())
          .filter(Boolean);
        let caption: string | undefined;
        if (i + 1 < points.length && String(points[i + 1]).trim().startsWith(FLOW_CAPTION_PREFIX)) {
          caption = String(points[i + 1]).trim().slice(FLOW_CAPTION_PREFIX.length).trim();
          i += 1;
        }
        if (steps.length > 0) {
          blocks.push({
            id: `blk_flow_${secId}_${i}`,
            type: 'flow',
            steps,
            ...(caption ? { caption } : {}),
            sectionId: secId,
          });
          i += 1;
          continue;
        }
      }

      const olMatch = trimmed.match(/^@ol:(\d+)\|(.*)$/);
      if (olMatch) {
        blocks.push({
          id: `blk_ol_${secId}_${i}`,
          type: 'numbered',
          index: Number(olMatch[1]) || 1,
          text: olMatch[2].trim(),
          sectionId: secId,
        });
        i += 1;
        continue;
      }

      const checkMatch = trimmed.match(/^@check:(0|1)\|(.*)$/);
      if (checkMatch) {
        blocks.push({
          id: `blk_chk_${secId}_${i}`,
          type: 'checklist',
          checked: checkMatch[1] === '1',
          text: checkMatch[2].trim(),
          sectionId: secId,
        });
        i += 1;
        continue;
      }

      if (trimmed.startsWith('¶ ')) {
        blocks.push({
          id: `blk_p_${secId}_${i}`,
          type: 'paragraph',
          text: trimmed.slice(2).trim(),
          sectionId: secId,
        });
        i += 1;
        continue;
      }

      if (trimmed.startsWith('↳ ')) {
        blocks.push({
          id: `blk_nb_${secId}_${i}`,
          type: 'bullet',
          text: trimmed.slice(2).trim(),
          indent: 1,
          sectionId: secId,
        });
        i += 1;
        continue;
      }

      blocks.push({
        id: `blk_b_${secId}_${i}`,
        type: 'bullet',
        text: trimmed,
        indent: 0,
        sectionId: secId,
      });
      i += 1;
    }
  });

  return blocks;
}

export function blocksToStructuredNote(
  blocks: NoteBlockV2[],
  baseNote?: Partial<StructuredNoteData>
): StructuredNoteData {
  let summary = '';
  const sections: NoteSectionBlock[] = [];
  let current: NoteSectionBlock | null = null;

  const ensureSection = (fallbackId?: string): NoteSectionBlock => {
    if (!current) {
      current = {
        id: fallbackId || makeNoteId('sec'),
        heading: 'Notes',
        points: [],
      };
      sections.push(current);
    }
    return current;
  };

  for (const blk of blocks) {
    if (blk.type === 'callout' && blk.id === 'blk_summary' && blk.title === 'Summary' && sections.length === 0 && !summary) {
      summary = blk.body.trim();
      continue;
    }

    if (blk.type === 'heading' && blk.level <= 2) {
      const headingText = blk.text.trim();
      if (!headingText) {
        current = null;
        continue;
      }
      current = {
        id: blk.sectionId || makeNoteId('sec'),
        heading: headingText,
        points: [],
        ...(blk.partRole ? { partRole: blk.partRole } : {}),
        ...(blk.accentColor && blk.accentColor !== 'default' ? { accentColor: blk.accentColor } : {}),
      };
      sections.push(current);
      continue;
    }

    switch (blk.type) {
      case 'heading':
        if (blk.text.trim()) {
          ensureSection(blk.sectionId).points.push(`### ${blk.text.trim()}`);
        }
        break;
      case 'paragraph':
        if (blk.text.trim()) {
          ensureSection(blk.sectionId).points.push(`¶ ${blk.text.trim()}`);
        }
        break;
      case 'bullet':
        if (blk.text.trim()) {
          ensureSection(blk.sectionId).points.push(
            (blk.indent || 0) > 0 ? `↳ ${blk.text.trim()}` : blk.text.trim()
          );
        }
        break;
      case 'numbered':
        if (blk.text.trim()) {
          ensureSection(blk.sectionId).points.push(`@ol:${blk.index || 1}|${blk.text.trim()}`);
        }
        break;
      case 'checklist':
        if (blk.text.trim() || blk.checked) {
          ensureSection(blk.sectionId).points.push(
            `@check:${blk.checked ? '1' : '0'}|${blk.text.trim()}`
          );
        }
        break;
      case 'callout': {
        const body = blk.body.trim();
        const titleTrim = blk.title?.trim() || '';
        if (!body && !titleTrim) break;
        const sec = ensureSection(blk.sectionId);
        // Keep exact tone round-trippable:
        // - If tone is definition/key-fact and user didn't give custom accent, use @callout with explicit title fallback
        // - If tone is tip/warning/important/example/formula/quote, encode with @callout (fixes lost tone bug!)
        if (blk.accentColor && blk.accentColor !== 'default') {
          const title = (titleTrim || toneDefaultLabel(blk.tone)).trim();
          sec.points.push(`📌 [color:${blk.accentColor}] ${title} | ${body}`);
        } else {
          const legacyType = mapToneToLegacyCalloutType(blk.tone);
          const defaultLabel = toneDefaultLabel(blk.tone);
          const title =
            titleTrim ||
            (blk.tone === 'definition' || blk.tone === 'key-fact' ? defaultLabel : undefined);
          sec.points.push(encodeCalloutPoint(legacyType, body, title));
        }
        break;
      }
      case 'table': {
        const sec = ensureSection(blk.sectionId);
        if (blk.accentColor && blk.accentColor !== 'default') {
          sec.points.push(`@table-color:${blk.accentColor}`);
        }
        if (blk.caption?.trim()) {
          sec.points.push(`${TABLE_CAPTION_PREFIX}${blk.caption.trim()}`);
        }
        const safeHeaders = blk.headers.map((h) => h.replace(/\|/g, '/').trim() || 'Column');
        sec.points.push(`| ${safeHeaders.join(' | ')} |`);
        sec.points.push(`| ${safeHeaders.map(() => '---').join(' | ')} |`);
        for (const row of blk.rows) {
          const padded = safeHeaders.map((_, idx) => String(row[idx] ?? '').replace(/\|/g, '/').trim());
          sec.points.push(`| ${padded.join(' | ')} |`);
        }
        break;
      }
      case 'math':
        if (blk.latex.trim()) {
          ensureSection(blk.sectionId).points.push(
            encodeMathPoint(blk.latex.trim(), blk.label?.trim() || undefined)
          );
        }
        break;
      case 'code':
        if (blk.code.trim()) {
          ensureSection(blk.sectionId).points.push(encodeCodePoint(blk.code, blk.language || 'text'));
        }
        break;
      case 'image':
        if (blk.src) {
          const reverseWidthMap: Record<'sm' | 'md' | 'lg' | 'full', 'compact' | 'medium' | 'wide' | 'full'> = {
            sm: 'compact',
            md: 'medium',
            lg: 'wide',
            full: 'full',
          };
          ensureSection(blk.sectionId).points.push(
            encodeNoteImagePoint({
              src: blk.src,
              ...(blk.caption ? { caption: blk.caption } : {}),
              ...(blk.width ? { width: reverseWidthMap[blk.width] } : {}),
            })
          );
        }
        break;
      case 'flow':
        if (blk.steps.length > 0) {
          const sec = ensureSection(blk.sectionId);
          sec.points.push(`⇒ ${blk.steps.map((s) => s.trim()).filter(Boolean).join(' → ')}`);
          if (blk.caption?.trim()) {
            sec.points.push(`${FLOW_CAPTION_PREFIX}${blk.caption.trim()}`);
          }
        }
        break;
      case 'collapsible':
        if (blk.title.trim() || blk.body.trim()) {
          ensureSection(blk.sectionId).points.push(
            encodeCollapsiblePoint(blk.title, blk.body, Boolean(blk.defaultOpen))
          );
        }
        break;
      case 'link': {
        const encoded = encodeLinkPoint(blk.label, blk.url, blk.note);
        if (encoded) ensureSection(blk.sectionId).points.push(encoded);
        break;
      }
      case 'divider':
        if (current) {
          current.points.push('@divider');
        }
        break;
    }
  }

  return {
    ...(baseNote || {}),
    summary: summary || (baseNote?.summary ?? ''),
    sections,
    keyTerms: Array.isArray(baseNote?.keyTerms) ? baseNote.keyTerms : [],
    examTip: typeof baseNote?.examTip === 'string' ? baseNote.examTip : '',
    workedExample: typeof baseNote?.workedExample === 'string' ? baseNote.workedExample : '',
    ...(baseNote?.accentColor ? { accentColor: baseNote.accentColor } : {}),
    ...(baseNote?.legacyHtml ? { legacyHtml: baseNote.legacyHtml } : {}),
    ...(baseNote?.originalHtml ? { originalHtml: baseNote.originalHtml } : {}),
    ...(baseNote?.preferOriginalFormat !== undefined
      ? { preferOriginalFormat: baseNote.preferOriginalFormat }
      : {}),
    schemaVersion: NOTE_SCHEMA_VERSION,
    blocks,
    updatedAt: new Date().toISOString(),
  };
}

export function toneDefaultLabel(tone: NoteCalloutTone): string {
  switch (tone) {
    case 'key-fact':
      return 'Key Fact';
    case 'definition':
      return 'Definition';
    case 'warning':
      return 'Common Mistake / Warning';
    case 'example':
      return 'Example';
    case 'tip':
      return 'Exam Tip';
    case 'formula':
      return 'Formula / Working';
    case 'quote':
      return 'Quote';
    case 'important':
      return 'Important';
    case 'note':
    default:
      return 'Note';
  }
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

export interface NoteValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
}

export function validateStructuredNote(note: unknown): NoteValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!note || typeof note !== 'object') {
    return { valid: false, errors: ['Note is not an object.'], warnings };
  }

  const n = note as Partial<StructuredNoteData>;
  if (n.summary !== undefined && typeof n.summary !== 'string') {
    errors.push('Note summary is not a string.');
  }
  if (n.sections !== undefined && !Array.isArray(n.sections)) {
    errors.push('Note sections is not an array.');
  }
  if (n.keyTerms !== undefined && !Array.isArray(n.keyTerms)) {
    errors.push('Note keyTerms is not an array.');
  }

  if (Array.isArray(n.sections)) {
    const seenIds = new Set<string>();
    n.sections.forEach((sec, idx) => {
      if (!sec || typeof sec !== 'object') {
        errors.push(`Section ${idx + 1} is malformed.`);
        return;
      }
      if (!sec.id || typeof sec.id !== 'string') {
        warnings.push(`Section ${idx + 1} missing id (will regenerate).`);
      } else if (seenIds.has(sec.id)) {
        warnings.push(`Duplicate section id "${sec.id}" (will deduplicate).`);
      } else {
        seenIds.add(sec.id);
      }
      if (!Array.isArray(sec.points)) {
        warnings.push(`Section "${sec.heading || idx + 1}" points is not an array.`);
      }
    });
  }

  if (Array.isArray(n.blocks)) {
    n.blocks.forEach((blk, idx) => {
      if (!blk || typeof blk !== 'object' || !blk.type) {
        warnings.push(`Block ${idx + 1} is malformed.`);
      }
    });
  }

  return { valid: errors.length === 0, errors, warnings };
}

// ---------------------------------------------------------------------------
// Backup & Reversible Transform Snapshots
// ---------------------------------------------------------------------------

function createBackupCopy(
  note: StructuredNoteData,
  reason: NoteOriginalBackup['reason']
): NoteOriginalBackup | undefined {
  try {
    const savedAt = new Date().toISOString();
    const fullSnapshot = {
      summary: note.summary || '',
      sections: (note.sections || []).map((s) => ({
        ...s,
        points: Array.isArray(s.points) ? [...s.points] : [],
      })),
      keyTerms: (note.keyTerms || []).map((k) => ({ ...k })),
      examTip: note.examTip || '',
      workedExample: note.workedExample || '',
      ...(note.accentColor ? { accentColor: note.accentColor } : {}),
      ...(note.legacyHtml ? { legacyHtml: note.legacyHtml } : {}),
      ...(note.originalHtml ? { originalHtml: note.originalHtml } : {}),
      preferOriginalFormat: note.preferOriginalFormat,
    };
    const serialized = JSON.stringify(fullSnapshot);
    const checksum = computeQuickChecksum(serialized);
    const byteLength = serialized.length;

    if (byteLength > MAX_BACKUP_SECTIONS_CHARS) {
      // Persist the COMPLETE backup verbatim in IndexedDB (+ in-memory session cache) so zero content is ever truncated
      const externalBackupId = makeNoteId('nbak');
      saveFullNoteBackupSync({
        backupId: externalBackupId,
        savedAt,
        payloadJson: serialized,
        checksum,
        byteLength,
      });
      return {
        savedAt,
        reason,
        summary: note.summary || '',
        sections: fullSnapshot.sections.slice(0, 1).map((s) => ({ ...s, points: s.points.slice(0, 5) })),
        keyTerms: fullSnapshot.keyTerms,
        examTip: note.examTip || '',
        workedExample: note.workedExample || '',
        ...(note.accentColor ? { accentColor: note.accentColor } : {}),
        hasLegacyHtml: Boolean(note.legacyHtml),
        hasOriginalHtml: Boolean(note.originalHtml),
        preferOriginalFormat: note.preferOriginalFormat,
        externalBackupId,
        fullByteLength: byteLength,
        checksum,
      };
    }

    return {
      savedAt,
      reason,
      ...fullSnapshot,
      hasLegacyHtml: Boolean(note.legacyHtml),
      hasOriginalHtml: Boolean(note.originalHtml),
      fullByteLength: byteLength,
      checksum,
    };
  } catch {
    return undefined;
  }
}

export function pushTransformSnapshot(
  note: StructuredNoteData,
  label: string,
  level: NoteProcessingLevel
): StructuredNoteData {
  try {
    const approxSize = JSON.stringify(note.sections || []).length;
    if (approxSize > MAX_BACKUP_SECTIONS_CHARS) return note;
    const snap: NoteTransformSnapshot = {
      id: makeNoteId('snap'),
      label,
      level,
      createdAt: new Date().toISOString(),
      summary: note.summary || '',
      sections: (note.sections || []).map((s) => ({
        ...s,
        points: Array.isArray(s.points) ? [...s.points] : [],
      })),
      keyTerms: (note.keyTerms || []).map((k) => ({ ...k })),
      examTip: note.examTip || '',
      workedExample: note.workedExample || '',
      ...(Array.isArray(note.blocks) ? { blocks: note.blocks.map((b) => ({ ...b })) } : {}),
    };
    const next = [snap, ...(note.transformSnapshots || [])].slice(0, MAX_TRANSFORM_SNAPSHOTS);
    return {
      ...note,
      transformSnapshots: next,
    };
  } catch {
    return note;
  }
}

export function restoreTransformSnapshot(
  note: StructuredNoteData,
  snapshotId?: string
): StructuredNoteData | null {
  const list = note.transformSnapshots || [];
  if (list.length === 0) return null;
  const target = snapshotId ? list.find((s) => s.id === snapshotId) : list[0];
  if (!target) return null;
  const remaining = list.filter((s) => s.id !== target.id);
  const restoredBase: StructuredNoteData = {
    ...note,
    summary: target.summary,
    sections: target.sections.map((s) => ({ ...s, points: [...s.points] })),
    keyTerms: target.keyTerms.map((k) => ({ ...k })),
    examTip: target.examTip,
    workedExample: target.workedExample,
    blocks: target.blocks
      ? target.blocks.map((b) => ({ ...b }))
      : structuredNoteToBlocks({
          summary: target.summary,
          sections: target.sections,
          keyTerms: target.keyTerms,
          examTip: target.examTip,
          workedExample: target.workedExample,
        }),
    processingLevel: target.level,
    transformSnapshots: remaining,
    updatedAt: new Date().toISOString(),
  };
  return restoredBase;
}

// ---------------------------------------------------------------------------
// Safe, Idempotent, Non-Destructive Migration Engine (v1 -> v2)
// ---------------------------------------------------------------------------

export interface NoteMigrationResult {
  note: StructuredNoteData;
  status: 'migrated' | 'already-current' | 'preserved-legacy' | 'failed';
  warnings: string[];
  changed: boolean;
}

export interface WorkspaceMigrationReport {
  totalTopics: number;
  migratedCount: number;
  alreadyCurrentCount: number;
  preservedLegacyCount: number;
  failedCount: number;
  warnings: Array<{ topicId: string; topicName: string; warning: string }>;
}

function sanitizeSectionArray(rawSections: unknown): {
  sections: NoteSectionBlock[];
  warnings: string[];
} {
  const warnings: string[] = [];
  if (!Array.isArray(rawSections)) {
    return { sections: [], warnings: ['Sections field was not an array; preserved empty array.'] };
  }
  const seenIds = new Set<string>();
  const sections: NoteSectionBlock[] = [];
  rawSections.forEach((raw, idx) => {
    if (!raw || typeof raw !== 'object') {
      warnings.push(`Skipped malformed section entry at index ${idx}.`);
      return;
    }
    const r = raw as Record<string, unknown>;
    let id = typeof r.id === 'string' && r.id.trim() ? r.id.trim() : `sec_mig_${idx + 1}`;
    if (seenIds.has(id)) {
      id = `${id}_${idx + 1}`;
      warnings.push(`Deduplicated section id for "${String(r.heading || idx + 1)}".`);
    }
    seenIds.add(id);

    const heading = typeof r.heading === 'string' ? r.heading : String(r.heading ?? '');
    const points = Array.isArray(r.points)
      ? r.points.map((p) => (typeof p === 'string' ? p : String(p ?? '')))
      : [];
    const accentColor =
      typeof r.accentColor === 'string' ? normalizeNoteColor(r.accentColor) : undefined;
    const partRole =
      typeof r.partRole === 'string' &&
      ['core', 'process', 'compare', 'example', 'risk'].includes(r.partRole)
        ? (r.partRole as NotePartRole)
        : undefined;

    sections.push({
      id,
      heading,
      points,
      ...(accentColor && accentColor !== 'default' ? { accentColor } : {}),
      ...(partRole ? { partRole } : {}),
    });
  });

  return { sections, warnings };
}

function sanitizeKeyTerms(rawTerms: unknown): KeyTermPair[] {
  if (!Array.isArray(rawTerms)) return [];
  return rawTerms
    .filter((k): k is Record<string, unknown> => Boolean(k && typeof k === 'object'))
    .map((k, idx) => ({
      id: typeof k.id === 'string' && k.id.trim() ? k.id : `kt_mig_${idx + 1}`,
      term: String(k.term ?? ''),
      definition: String(k.definition ?? ''),
    }));
}

/**
 * Safely migrates any legacy note (or malformed/partial record) to schema v2.
 * - Idempotent: notes already at NOTE_SCHEMA_VERSION with valid structure are untouched.
 * - Non-destructive: stores recoverable originalBackup before modifying legacy fields,
 *   and preserves originalHtml / legacyHtml verbatim.
 * - Sync-friendly: preserves original updatedAt so passive migration does not trigger
 *   phantom cloud sync overwrites!
 */
export function migrateNoteToV2(
  rawNote: unknown,
  opts?: { preserveUpdatedAt?: boolean }
): NoteMigrationResult {
  const preserveUpdatedAt = opts?.preserveUpdatedAt !== false;

  if (!rawNote || typeof rawNote !== 'object') {
    return {
      note: rawNote as StructuredNoteData,
      status: 'failed',
      warnings: ['Original note payload was missing or not an object; left untouched without overwriting.'],
      changed: false,
    };
  }

  const n = rawNote as Partial<StructuredNoteData>;

  // Idempotent fast path: already v2 and structurally valid
  if (
    n.schemaVersion === NOTE_SCHEMA_VERSION &&
    validateStructuredNote(n).valid &&
    Array.isArray(n.blocks)
  ) {
    return {
      note: n as StructuredNoteData,
      status: 'already-current',
      warnings: [],
      changed: false,
    };
  }

  const validation = validateStructuredNote(n);
  const { sections, warnings: secWarnings } = sanitizeSectionArray(n.sections);
  const keyTerms = sanitizeKeyTerms(n.keyTerms);
  const warnings = [...validation.warnings, ...secWarnings];

  const hasOriginalHtml = typeof n.originalHtml === 'string' && Boolean(n.originalHtml.trim());
  const hasLegacyHtml = typeof n.legacyHtml === 'string' && Boolean(n.legacyHtml.trim());
  const hasStructuredContent =
    Boolean(typeof n.summary === 'string' && n.summary.trim()) ||
    sections.some((s) => s.heading.trim() || s.points.some((p) => p.trim())) ||
    keyTerms.length > 0 ||
    Boolean(typeof n.examTip === 'string' && n.examTip.trim()) ||
    Boolean(typeof n.workedExample === 'string' && n.workedExample.trim());

  const sourceFormat: NoteMigrationMeta['sourceFormat'] = hasOriginalHtml
    ? 'original-html'
    : hasLegacyHtml
      ? 'legacy-html'
      : hasStructuredContent
        ? 'legacy-structured'
        : 'empty';

  const sanitizedNote: StructuredNoteData = {
    ...(n as StructuredNoteData),
    summary: typeof n.summary === 'string' ? n.summary : '',
    sections,
    keyTerms,
    examTip: typeof n.examTip === 'string' ? n.examTip : '',
    workedExample: typeof n.workedExample === 'string' ? n.workedExample : '',
    updatedAt:
      preserveUpdatedAt && typeof n.updatedAt === 'string' && n.updatedAt
        ? n.updatedAt
        : new Date().toISOString(),
  };

  // Preserve backup before first migration (never overwrite existing earlier backup)
  const originalBackup =
    sanitizedNote.originalBackup ||
    (hasStructuredContent || hasOriginalHtml || hasLegacyHtml
      ? createBackupCopy(sanitizedNote, 'migration')
      : undefined);

  // Build v2 blocks cleanly from structured content
  const blocks = structuredNoteToBlocks(sanitizedNote);

  // Keep HTML-first docs explicitly marked as preserved-legacy so nothing visual is ever lost
  const status: NoteMigrationResult['status'] =
    (hasOriginalHtml || hasLegacyHtml) && (!hasStructuredContent || sanitizedNote.preferOriginalFormat)
      ? 'preserved-legacy'
      : 'migrated';

  const migrated: StructuredNoteData = {
    ...sanitizedNote,
    schemaVersion: NOTE_SCHEMA_VERSION,
    blocks,
    ...(originalBackup ? { originalBackup } : {}),
    migrationMeta: {
      schemaVersion: NOTE_SCHEMA_VERSION,
      status,
      migratedAt: new Date().toISOString(),
      sourceFormat,
      ...(warnings.length > 0 ? { warnings } : {}),
      preservedOriginal: Boolean(originalBackup || hasOriginalHtml || hasLegacyHtml),
    },
  };

  if (status === 'preserved-legacy' && warnings.length === 0) {
    warnings.push('Preserved original HTML document verbatim for full visual fidelity.');
  }

  // Validate migrated result before accepting; if invalid, leave original untouched!
  const postValidation = validateStructuredNote(migrated);
  if (!postValidation.valid) {
    return {
      note: rawNote as StructuredNoteData,
      status: 'failed',
      warnings: [...warnings, ...postValidation.errors],
      changed: false,
    };
  }

  return {
    note: migrated,
    status,
    warnings,
    changed: true,
  };
}

function hydrateRestoredNote(
  note: StructuredNoteData,
  snapshot: {
    summary: string;
    sections: NoteSectionBlock[];
    keyTerms: KeyTermPair[];
    examTip: string;
    workedExample: string;
    accentColor?: NoteAccentColor;
    legacyHtml?: string;
    originalHtml?: string;
    preferOriginalFormat?: boolean;
  }
): StructuredNoteData {
  const restored: StructuredNoteData = {
    ...note,
    summary: snapshot.summary,
    sections: snapshot.sections.map((s) => ({ ...s, points: [...s.points] })),
    keyTerms: snapshot.keyTerms.map((k) => ({ ...k })),
    examTip: snapshot.examTip,
    workedExample: snapshot.workedExample,
    ...(snapshot.accentColor ? { accentColor: snapshot.accentColor } : {}),
    ...(snapshot.legacyHtml !== undefined ? { legacyHtml: snapshot.legacyHtml } : {}),
    ...(snapshot.originalHtml !== undefined ? { originalHtml: snapshot.originalHtml } : {}),
    ...(snapshot.preferOriginalFormat !== undefined
      ? { preferOriginalFormat: snapshot.preferOriginalFormat }
      : {}),
    updatedAt: new Date().toISOString(),
  };
  restored.blocks = structuredNoteToBlocks(restored);
  return restored;
}

export function rollbackNoteMigration(note: StructuredNoteData): StructuredNoteData | null {
  const backup = note.originalBackup;
  if (!backup) return null;

  // Prefer complete external backup (available synchronously in-session via cache)
  if (backup.externalBackupId) {
    const ext = getFullNoteBackupSync(backup.externalBackupId);
    if (ext && computeQuickChecksum(ext.payloadJson) === ext.checksum) {
      try {
        const parsed = JSON.parse(ext.payloadJson) as Parameters<typeof hydrateRestoredNote>[1];
        return hydrateRestoredNote(note, parsed);
      } catch {
        // Fall through to inline backup fields
      }
    }
    // If external backup isn't in memory cache yet, do NOT overwrite with partial preview!
    return null;
  }

  return hydrateRestoredNote(note, backup);
}

export async function rollbackNoteMigrationAsync(
  note: StructuredNoteData
): Promise<StructuredNoteData | null> {
  const backup = note.originalBackup;
  if (!backup) return null;
  if (backup.externalBackupId) {
    const ext = await loadFullNoteBackup(backup.externalBackupId);
    if (!ext || computeQuickChecksum(ext.payloadJson) !== ext.checksum) {
      return null;
    }
    try {
      const parsed = JSON.parse(ext.payloadJson) as Parameters<typeof hydrateRestoredNote>[1];
      return hydrateRestoredNote(note, parsed);
    } catch {
      return null;
    }
  }
  return hydrateRestoredNote(note, backup);
}

export function migrateWorkspaceNotes(workspace: WorkspaceData): {
  workspace: WorkspaceData;
  report: WorkspaceMigrationReport;
} {
  const report: WorkspaceMigrationReport = {
    totalTopics: workspace.topics.length,
    migratedCount: 0,
    alreadyCurrentCount: 0,
    preservedLegacyCount: 0,
    failedCount: 0,
    warnings: [],
  };

  let anyChanged = false;
  const nextTopics = workspace.topics.map((topic) => {
    const res = migrateNoteToV2(topic.notes, { preserveUpdatedAt: true });
    if (res.status === 'migrated') report.migratedCount += 1;
    else if (res.status === 'already-current') report.alreadyCurrentCount += 1;
    else if (res.status === 'preserved-legacy') report.preservedLegacyCount += 1;
    else report.failedCount += 1;

    res.warnings.forEach((w) => {
      report.warnings.push({ topicId: topic.id, topicName: topic.name, warning: w });
    });

    if (res.changed && res.status !== 'failed') {
      anyChanged = true;
      return { ...topic, notes: res.note };
    }
    return topic;
  });

  return {
    workspace: anyChanged ? { ...workspace, topics: nextTopics } : workspace,
    report,
  };
}

export function extractPlainTextFromNote(note: Partial<StructuredNoteData> | null | undefined): string {
  if (!note) return '';
  const parts: string[] = [];
  if (Array.isArray(note.blocks) && note.blocks.length > 0) {
    for (const blk of note.blocks) {
      if (!blk) continue;
      if ('text' in blk && typeof blk.text === 'string' && blk.text.trim()) {
        parts.push(blk.text.trim());
      } else if (blk.type === 'callout' || blk.type === 'collapsible') {
        const line = [blk.title?.trim(), blk.body?.trim()].filter(Boolean).join(': ');
        if (line) parts.push(line);
      } else if (blk.type === 'code' && blk.code?.trim()) {
        parts.push(blk.code.trim());
      } else if (blk.type === 'math' && blk.latex?.trim()) {
        parts.push(blk.latex.trim());
      } else if (blk.type === 'flow' && Array.isArray(blk.steps)) {
        const flowText = blk.steps.filter((s) => s?.trim()).join(' → ');
        if (flowText) parts.push(flowText);
        if (blk.caption?.trim()) parts.push(blk.caption.trim());
      } else if (blk.type === 'link') {
        const linkText = [blk.label?.trim(), blk.url?.trim(), blk.note?.trim()].filter(Boolean).join(' ');
        if (linkText) parts.push(linkText);
      } else if (blk.type === 'table') {
        if (blk.caption?.trim()) parts.push(blk.caption.trim());
        if (Array.isArray(blk.headers) && blk.headers.length > 0) {
          parts.push(blk.headers.filter((h) => h?.trim()).join(' | '));
        }
        for (const row of blk.rows || []) {
          const rt = (row || []).filter((c) => c?.trim()).join(' | ');
          if (rt) parts.push(rt);
        }
      } else if (blk.type === 'image') {
        const imgText = [blk.caption?.trim(), blk.alt?.trim()].filter(Boolean).join(' ');
        if (imgText) parts.push(imgText);
      }
    }
    if (note.summary?.trim() && !parts.some((p) => p.includes(note.summary!.trim()))) {
      parts.unshift(note.summary.trim());
    }
    if (note.examTip?.trim() && !parts.some((p) => p.includes(note.examTip!.trim()))) {
      parts.push(note.examTip.trim());
    }
    if (note.workedExample?.trim() && !parts.some((p) => p.includes(note.workedExample!.trim()))) {
      parts.push(note.workedExample.trim());
    }
    return parts.join('\n').trim();
  }
  if (note.summary?.trim()) parts.push(note.summary.trim());
  for (const sec of note.sections || []) {
    if (sec.heading?.trim()) parts.push(sec.heading.trim());
    for (const pt of sec.points || []) {
      const t = pt.trim();
      if (!t || t.startsWith('@table-color:') || t === '@divider' || t.startsWith('@image:')) continue;
      if (isCollapsiblePoint(t)) {
        const c = parseCollapsiblePoint(t);
        if (c) parts.push(`${c.title}\n${c.body}`);
        continue;
      }
      if (isLinkPoint(t)) {
        const l = parseLinkPoint(t);
        if (l) parts.push(`${l.label} (${l.url})`);
        continue;
      }
      if (isCalloutPoint(t)) {
        const c = parseCalloutPoint(t);
        if (c) parts.push(`${c.title ? `${c.title}: ` : ''}${c.body}`);
        continue;
      }
      if (isMathPoint(t)) {
        const m = parseMathPoint(t);
        if (m) parts.push(m.latex);
        continue;
      }
      if (isCodePoint(t)) {
        const c = parseCodePoint(t);
        if (c) parts.push(c.code);
        continue;
      }
      parts.push(
        t
          .replace(/^###\s+/, '')
          .replace(/^¶\s+/, '')
          .replace(/^↳\s+/, '')
          .replace(/^⇒\s+/, '')
          .replace(/^@ol:\d+\|/, '')
          .replace(/^@check:(0|1)\|/, '')
          .replace(/^📌\s*(?:\[color:[a-z]+\]\s*)?/i, '')
      );
    }
  }
  if (note.examTip?.trim()) parts.push(note.examTip.trim());
  if (note.workedExample?.trim()) parts.push(note.workedExample.trim());
  return parts.join('\n').trim();
}

export type BlockInsertPosition = 'cursor' | 'beginning' | 'end';

export function insertBlocksIntoList(
  existing: NoteBlockV2[],
  incoming: NoteBlockV2[],
  position: BlockInsertPosition,
  afterBlockId?: string | null
): NoteBlockV2[] {
  if (incoming.length === 0) return existing;
  // Clone with fresh IDs if any collide with existing block IDs
  const usedIds = new Set(existing.map((b) => b.id));
  const safeIncoming = incoming.map((blk) => {
    if (!usedIds.has(blk.id)) {
      usedIds.add(blk.id);
      return blk;
    }
    const freshId = makeNoteId('blk');
    usedIds.add(freshId);
    return { ...blk, id: freshId };
  });

  if (position === 'beginning') {
    return [...safeIncoming, ...existing];
  }
  if (position === 'cursor' && afterBlockId) {
    const idx = existing.findIndex((b) => b.id === afterBlockId);
    if (idx >= 0) {
      return [...existing.slice(0, idx + 1), ...safeIncoming, ...existing.slice(idx + 1)];
    }
  }
  return [...existing, ...safeIncoming];
}

