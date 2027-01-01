/**
 * Pure string helpers for stripping inline rich markup and extracting author-highlighted spans.
 * Kept free of React/JSX/DOM dependencies so server-side ESM modules can import safely.
 */

export function stripOrphanRichMarkers(text: string): string {
  return text
    .replace(/<\/?(?:mark|strong|b|span|u|del|s|kbd)(?:\s+[^>]*)?>/gi, '')
    .replace(/(?<!\d)\*\*|\*\*(?!\d)/g, '')
    .replace(/(?<![\s=])==|==(?![\s=])/g, '');
}

/**
 * Strips inline formatting tags/markdown for clean plain-text operations (word counts, HTML export, etc.)
 */
export function stripInlineRichTags(text: string): string {
  let out = String(text || '');
  for (let pass = 0; pass < 3; pass++) {
    const next = out
      .replace(/<span(?:\s+[^>]*)?>([\s\S]*?)<\/span>/gi, '$1')
      .replace(/<mark(?:\s+[^>]*)?>([\s\S]*?)<\/mark>/gi, '$1')
      .replace(/<(?:strong|b)(?:\s+[^>]*)?>([\s\S]*?)<\/(?:strong|b)>/gi, '$1')
      .replace(/==((?:(?!==)[\s\S])+?)==/g, '$1')
      .replace(/~~([^~\n]+)~~/g, '$1')
      .replace(/<\/?(?:u|del|s|sub|sup|kbd)>/gi, '')
      .replace(/\[([^\]\n]+)\]\([^)]+\)/g, '$1')
      .replace(/`([^`\n]+)`/g, '$1')
      .replace(/\*\*((?:(?!\*\*)[\s\S])+?)\*\*/g, '$1')
      .replace(/\*([^*\n]+)\*/g, '$1');
    if (next === out) break;
    out = next;
  }
  return stripOrphanRichMarkers(out).trim();
}

/**
 * Strips inline formatting tags (including orphan ** or == left after slicing around a blank)
 * while preserving leading/trailing word-separating spaces.
 */
export function cleanPlainPreservingSpaces(text: string): string {
  const raw = String(text || '');
  if (!raw) return '';
  let out = raw;
  for (let pass = 0; pass < 3; pass++) {
    const next = out
      .replace(/<span(?:\s+[^>]*)?>([\s\S]*?)<\/span>/gi, '$1')
      .replace(/<mark(?:\s+[^>]*)?>([\s\S]*?)<\/mark>/gi, '$1')
      .replace(/<(?:strong|b)(?:\s+[^>]*)?>([\s\S]*?)<\/(?:strong|b)>/gi, '$1')
      .replace(/==((?:(?!==)[\s\S])+?)==/g, '$1')
      .replace(/~~([^~\n]+)~~/g, '$1')
      .replace(/<\/?(?:u|del|s|sub|sup|kbd)>/gi, '')
      .replace(/\[([^\]\n]+)\]\([^)]+\)/g, '$1')
      .replace(/`([^`\n]+)`/g, '$1')
      .replace(/\*\*((?:(?!\*\*)[\s\S])+?)\*\*/g, '$1')
      .replace(/\*([^*\n]+)\*/g, '$1');
    if (next === out) break;
    out = next;
  }
  return stripOrphanRichMarkers(out).replace(/[ \t]{2,}/g, ' ');
}

export interface ExplicitHighlightSpan {
  start: number;
  end: number;
  leadingPrefix: string;
  core: string;
  trailingSuffix: string;
}

function collectSpansByRegex(raw: string, re: RegExp): ExplicitHighlightSpan[] {
  const found: ExplicitHighlightSpan[] = [];
  re.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    const rawInner = m.slice(1).find((g) => g !== undefined) ?? '';
    const innerPlain = cleanPlainPreservingSpaces(rawInner);
    const leadMatch = innerPlain.match(/^(\s*["'‘“(]*)/);
    const trailMatch = innerPlain.match(/([.,;:!?"'’”)]*\s*)$/);
    const leadingPrefix = leadMatch ? leadMatch[1] : '';
    const trailingSuffix = trailMatch ? trailMatch[1] : '';
    const core = innerPlain
      .slice(leadingPrefix.length, innerPlain.length - trailingSuffix.length)
      .replace(/\s+/g, ' ')
      .trim();
    if (core.length >= 1) {
      found.push({
        start: m.index,
        end: m.index + m[0].length,
        leadingPrefix,
        core,
        trailingSuffix,
      });
    }
  }
  return found;
}

/**
 * Extracts explicit author-highlighted spans in strict priority order:
 * 1. Background highlights (<mark>, <span style="...background-color:...">, ==...==)
 * 2. Bold emphasis (**...**, <strong>, <b>) — styled as amber highlight pills in StudyWeb
 * 3. Colored text spans (<span style="...color:...">) — only when not wrapping the entire text
 */
export function extractExplicitHighlightSpans(rawInput: string): {
  spans: ExplicitHighlightSpan[];
  tier: 'mark' | 'bold' | 'color' | 'none';
} {
  const raw = String(rawInput || '');
  if (!raw.trim()) return { spans: [], tier: 'none' };

  const markRe =
    /<mark(?:\s+[^>]*)?>([\s\S]*?)<\/mark>|<span\s+[^>]*style=(?:"[^"]*background-color\s*:[^"]*"|'[^']*background-color\s*:[^']*')[^>]*>([\s\S]*?)<\/span>|==((?:(?!==)[\s\S])+?)==/gi;
  const markSpans = collectSpansByRegex(raw, markRe);
  if (markSpans.length > 0) return { spans: markSpans, tier: 'mark' };

  const boldRe =
    /\*\*((?:(?!\*\*)[\s\S])+?)\*\*|<(?:strong|b)(?:\s+[^>]*)?>([\s\S]*?)<\/(?:strong|b)>/gi;
  const boldSpans = collectSpansByRegex(raw, boldRe);
  if (boldSpans.length > 0) return { spans: boldSpans, tier: 'bold' };

  const colorRe =
    /<span\s+[^>]*style=(?:"(?:[^"]*[;\s])?color\s*:[^"]*"|'(?:[^']*[;\s])?color\s*:[^']*')[^>]*>([\s\S]*?)<\/span>/gi;
  const colorSpans = collectSpansByRegex(raw, colorRe);
  if (colorSpans.length > 0) {
    const wholePlain = stripInlineRichTags(raw).replace(/\s+/g, ' ').trim();
    const joinedColor = colorSpans.map((s) => s.core).join(' ').replace(/\s+/g, ' ').trim();
    if (joinedColor.toLowerCase() !== wholePlain.toLowerCase()) {
      return { spans: colorSpans, tier: 'color' };
    }
  }

  return { spans: [], tier: 'none' };
}
