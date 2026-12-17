/**
 * Safe HTML sanitization and scoped style preservation for Exact Original Document rendering.
 * Keeps colors, highlights, fonts, sizes, alignments, borders, tables, and PDF page coordinates
 * while stripping scripts/handlers and scoping embedded stylesheet rules inside `.sd-doc-sheet`.
 */

import { isGluedNumberWordSeparable, normalizeNumberedHeadingPrefix } from './noteFormat';

const ALLOWED_TAGS = new Set([
  'a',
  'b',
  'blockquote',
  'br',
  'caption',
  'code',
  'col',
  'colgroup',
  'dd',
  'del',
  'div',
  'dl',
  'dt',
  'em',
  'figcaption',
  'figure',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'hr',
  'i',
  'img',
  'ins',
  'kbd',
  'li',
  'mark',
  'math',
  'annotation',
  'semantics',
  'mrow',
  'mi',
  'mn',
  'mo',
  'msup',
  'msub',
  'msubsup',
  'mfrac',
  'msqrt',
  'mroot',
  'mtable',
  'mtr',
  'mtd',
  'ol',
  'p',
  'pre',
  's',
  'section',
  'small',
  'span',
  'strong',
  'sub',
  'sup',
  'table',
  'tbody',
  'td',
  'tfoot',
  'th',
  'thead',
  'tr',
  'u',
  'ul',
]);
export { renderDocumentHtmlWithLatex } from './latexRenderer';

const ALLOWED_CSS_PROPS = new Set([
  'align-items',
  'aspect-ratio',
  'background',
  'background-color',
  'border',
  'border-bottom',
  'border-collapse',
  'border-color',
  'border-left',
  'border-radius',
  'border-right',
  'border-spacing',
  'border-top',
  'bottom',
  'box-sizing',
  'color',
  'direction',
  'display',
  'flex',
  'flex-wrap',
  'font',
  'font-family',
  'font-size',
  'font-style',
  'font-variant',
  'font-weight',
  'gap',
  'height',
  'left',
  'letter-spacing',
  'line-height',
  'list-style',
  'list-style-type',
  'margin',
  'margin-bottom',
  'margin-left',
  'margin-right',
  'margin-top',
  'max-width',
  'min-height',
  'min-width',
  'opacity',
  'overflow',
  'padding',
  'padding-bottom',
  'padding-left',
  'padding-right',
  'padding-top',
  'position',
  'right',
  'text-align',
  'text-decoration',
  'text-decoration-line',
  'text-indent',
  'text-transform',
  'top',
  'vertical-align',
  'white-space',
  'width',
]);

const ALLOWED_CLASSES = new Set([
  'word-doc',
  'sd-pdf-stack',
  'sd-pdf-page-wrap',
  'sd-pdf-page-label',
  'sd-pdf-page',
  'sd-pdf-page-card',
  'sd-pdf-page-img',
  'sd-pdf-span',
  'sd-note-figure',
  'sd-note-img',
  'sd-note-figcaption',
]);

function sanitizeInlineStyle(rawStyle: string, isPdfElement: boolean): string {
  const declarations = rawStyle.split(';');
  const safe: string[] = [];

  for (const decl of declarations) {
    const colon = decl.indexOf(':');
    if (colon <= 0) continue;
    const prop = decl.slice(0, colon).trim().toLowerCase();
    const val = decl.slice(colon + 1).trim();
    if (!prop || !val) continue;
    if (!ALLOWED_CSS_PROPS.has(prop)) continue;
    if (/expression\s*\(|javascript:|vbscript:|url\s*\(/i.test(val)) continue;
    if ((prop === 'position' || prop === 'left' || prop === 'top' || prop === 'right' || prop === 'bottom') && !isPdfElement) {
      continue;
    }
    safe.push(`${prop}: ${val}`);
  }

  return safe.join('; ');
}

function scopeStylesheetText(css: string): string {
  // Strip @import, comments, expression(), javascript: urls
  const cleaned = css
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/@import[^;]+;/gi, '')
    .replace(/@charset[^;]+;/gi, '');

  const out: string[] = [];
  const ruleRegex = /([^{}]+)\{([^{}]*)\}/g;
  let match: RegExpExecArray | null;

  while ((match = ruleRegex.exec(cleaned)) !== null) {
    const selectorRaw = match[1].trim();
    const bodyRaw = match[2].trim();
    if (!selectorRaw || !bodyRaw || selectorRaw.startsWith('@')) continue;

    const safeBody = sanitizeInlineStyle(bodyRaw, false);
    if (!safeBody) continue;

    const scopedSelectors = selectorRaw
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s && !/^(?:html|body|\*|:root)$/i.test(s))
      .map((s) => {
        const cleanSel = s.replace(/^(?:html|body)\s+/i, '');
        return `.sd-doc-sheet ${cleanSel}`;
      });

    if (scopedSelectors.length > 0) {
      out.push(`${scopedSelectors.join(', ')} { ${safeBody} }`);
    }
  }

  return out.join('\n');
}

function isSafeUrl(url: string, allowDataImage = false): boolean {
  const clean = url.trim();
  if (!clean) return false;
  if (/^https?:\/\//i.test(clean) || /^mailto:/i.test(clean)) return true;
  if (allowDataImage && /^data:image\/[a-z0-9.+-]+;base64,/i.test(clean)) {
    return true;
  }
  return false;
}

/**
 * Sanitizes document HTML on the client using DOMParser while preserving exact visual styles.
 */
export function sanitizeDocumentHtml(rawHtml: string, baseUrl?: string): string {
  const input = String(rawHtml || '').trim();
  if (!input) return '';

  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(input, 'text/html');

    // Collect and scope safe <style> blocks (e.g. from Google Docs export HTML)
    const styleChunks: string[] = [];
    doc.querySelectorAll('style').forEach((styleEl) => {
      const scoped = scopeStylesheetText(styleEl.textContent || '');
      if (scoped) styleChunks.push(scoped);
      styleEl.remove();
    });

    // Remove dangerous or non-content elements
    doc
      .querySelectorAll('script, noscript, iframe, object, embed, applet, link, meta, title, form, button, input, select, textarea, svg')
      .forEach((el) => el.remove());

    // Convert <font color="..."> from contentEditable execCommand into safe <span style="color:...">
    doc.querySelectorAll('font').forEach((fontEl) => {
      const span = doc.createElement('span');
      const col = fontEl.getAttribute('color');
      const existingStyle = fontEl.getAttribute('style') || '';
      const combinedStyle = col ? `color: ${col}; ${existingStyle}` : existingStyle;
      if (combinedStyle.trim()) span.setAttribute('style', combinedStyle.trim());
      while (fontEl.firstChild) span.appendChild(fontEl.firstChild);
      fontEl.replaceWith(span);
    });

    const resolveUrl = (raw: string): string => {
      const trimmed = raw.trim();
      if (!baseUrl || /^https?:|^mailto:|^data:/i.test(trimmed)) return trimmed;
      try {
        return new URL(trimmed, baseUrl).toString();
      } catch {
        return trimmed;
      }
    };

    const cleanElement = (el: Element) => {
      const tag = el.tagName.toLowerCase();
      if (!ALLOWED_TAGS.has(tag)) {
        // Unwrap unknown containers cleanly while preserving child nodes
        const parent = el.parentNode;
        if (parent) {
          while (el.firstChild) {
            const child = el.firstChild;
            parent.insertBefore(child, el);
            if (child.nodeType === Node.ELEMENT_NODE) {
              cleanElement(child as Element);
            }
          }
          parent.removeChild(el);
        }
        return;
      }

      const clsList = (el.getAttribute('class') || '')
        .split(/\s+/)
        .map((c) => c.trim())
        .filter(Boolean);
      const isPdfEl =
        clsList.includes('sd-pdf-page') ||
        clsList.includes('sd-pdf-span');

      // Preserve class names that match scoped stylesheet rules or known safe classes
      const hasScopedStyles = styleChunks.length > 0;
      const keptClasses = hasScopedStyles
        ? clsList.filter((c) => /^[a-zA-Z0-9_-]{1,32}$/.test(c))
        : clsList.filter((c) => ALLOWED_CLASSES.has(c));

      const rawStyle = el.getAttribute('style') || '';
      const safeStyle = rawStyle ? sanitizeInlineStyle(rawStyle, isPdfEl) : '';
      const colspan = tag === 'td' || tag === 'th' ? el.getAttribute('colspan') : null;
      const rowspan = tag === 'td' || tag === 'th' ? el.getAttribute('rowspan') : null;
      const align = el.getAttribute('align');
      const href = tag === 'a' ? resolveUrl(el.getAttribute('href') || '') : '';
      const src = tag === 'img' ? resolveUrl(el.getAttribute('src') || '') : '';
      const alt = tag === 'img' ? el.getAttribute('alt') || '' : '';

      // Wipe all existing attributes (including on* event handlers)
      for (const attr of Array.from(el.attributes)) {
        el.removeAttribute(attr.name);
      }

      if (keptClasses.length > 0) el.setAttribute('class', keptClasses.join(' '));
      if (safeStyle) el.setAttribute('style', safeStyle);
      if (colspan && /^\d{1,2}$/.test(colspan)) el.setAttribute('colspan', colspan);
      if (rowspan && /^\d{1,2}$/.test(rowspan)) el.setAttribute('rowspan', rowspan);
      if (align && /^(left|center|right|justify)$/i.test(align) && !safeStyle.includes('text-align')) {
        el.setAttribute('style', `${safeStyle ? `${safeStyle}; ` : ''}text-align: ${align.toLowerCase()}`);
      }
      if (tag === 'a' && isSafeUrl(href, false)) {
        el.setAttribute('href', href);
        el.setAttribute('target', '_blank');
        el.setAttribute('rel', 'noopener noreferrer');
      }
      if (tag === 'img') {
        if (isSafeUrl(src, true)) {
          el.setAttribute('src', src);
          if (alt) el.setAttribute('alt', alt);
        } else {
          el.remove();
          return;
        }
      }

      for (const child of Array.from(el.children)) {
        cleanElement(child);
      }
    };

    for (const child of Array.from(doc.body.children)) {
      cleanElement(child);
    }

    normalizeDomBlockNumbering(doc.body, styleChunks.length > 0);

    const bodyHtml = doc.body.innerHTML.trim();
    if (!bodyHtml) return '';
    return styleChunks.length > 0
      ? `<style>${styleChunks.join('\n')}</style>\n${bodyHtml}`
      : bodyHtml;
  } catch {
    return '';
  }
}

const NUMBERING_BLOCK_TAGS = new Set([
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'p', 'li', 'dt', 'dd', 'th', 'td', 'blockquote', 'div',
]);

function isStyledNumberBadge(el: Element | null, hasScopedStyles: boolean): boolean {
  if (!el) return false;
  const cls = el.getAttribute('class') || '';
  if (hasScopedStyles && /\bnb\b/.test(cls)) return true;
  const style = (el.getAttribute('style') || '').toLowerCase();
  if (style && /(?:border-radius|background(?:-color)?|margin-right|padding-right|padding:)/.test(style)) {
    return true;
  }
  return false;
}

/**
 * Fixes glued leading numbers inside HTML block elements without using AI:
 * `<h2>1Weimar</h2>` -> `<h2>1. Weimar</h2>`
 * `<h2><span>1</span>Weimar</h2>` -> `<h2><span>1. </span>Weimar</h2>`
 * `<p><strong>1</strong>Weimar</p>` -> `<p><strong>1. </strong>Weimar</p>`
 * `<h2>1.Weimar</h2>` -> `<h2>1. Weimar</h2>`
 */
function normalizeDomBlockNumbering(root: Element, hasScopedStyles: boolean): void {
  const blocks = root.querySelectorAll('h1, h2, h3, h4, h5, h6, p, li, dt, dd, th, td, blockquote, div');
  const candidates: Element[] = [root, ...Array.from(blocks)];

  for (const block of candidates) {
    const tag = block.tagName.toLowerCase();
    if (block !== root && !NUMBERING_BLOCK_TAGS.has(tag)) continue;
    // Skip container divs/blockquotes that hold nested block elements (handled by their children)
    if (
      (tag === 'div' || tag === 'blockquote' || tag === 'li' || block === root) &&
      Array.from(block.children).some((c) => NUMBERING_BLOCK_TAGS.has(c.tagName.toLowerCase()))
    ) {
      continue;
    }

    // Collect leading non-empty text nodes (up to 2) skipping code/pre/katex/pdf-span
    const leadingTexts: Text[] = [];
    let skipped = false;
    const stack: Node[] = [];
    for (let i = block.childNodes.length - 1; i >= 0; i--) {
      stack.push(block.childNodes[i]);
    }
    while (stack.length > 0 && leadingTexts.length < 2) {
      const node = stack.pop()!;
      if (node.nodeType === Node.TEXT_NODE) {
        const val = node.nodeValue || '';
        if (leadingTexts.length === 0) {
          if (!val.trim()) continue;
          leadingTexts.push(node as Text);
        } else {
          // If there is already whitespace separating the two nodes, stop
          if (/^\s/.test(val)) break;
          if (!val) continue;
          leadingTexts.push(node as Text);
        }
      } else if (node.nodeType === Node.ELEMENT_NODE) {
        const el = node as Element;
        const eTag = el.tagName.toLowerCase();
        if (
          eTag === 'br' ||
          eTag === 'code' ||
          eTag === 'pre' ||
          eTag === 'script' ||
          eTag === 'style' ||
          eTag === 'img' ||
          eTag === 'svg' ||
          eTag === 'table' ||
          el.classList.contains('katex') ||
          el.classList.contains('sd-pdf-span')
        ) {
          if (leadingTexts.length === 0) skipped = true;
          break;
        }
        if (NUMBERING_BLOCK_TAGS.has(eTag)) break;
        for (let i = el.childNodes.length - 1; i >= 0; i--) {
          stack.push(el.childNodes[i]);
        }
      }
    }

    if (skipped || leadingTexts.length === 0) continue;

    const first = leadingTexts[0];
    const firstVal = first.nodeValue || '';
    const leadWsMatch = firstVal.match(/^(\s*)/);
    const leadWs = leadWsMatch ? leadWsMatch[1] : '';
    const trimmedFirst = firstVal.slice(leadWs.length);

    // Case 1: Glued inside a single text node (`1Weimar`, `1.Weimar`, `1)Weimar`, `1.1Weimar`)
    if (/^\d{1,2}(?:\.\d{1,2})*[.)]?[A-Za-z]/.test(trimmedFirst)) {
      const trailWsMatch = trimmedFirst.match(/(\s*)$/);
      const trailWs = trailWsMatch ? trailWsMatch[1] : '';
      const core = trimmedFirst.slice(0, trimmedFirst.length - trailWs.length);
      const fixed = normalizeNumberedHeadingPrefix(core);
      if (fixed !== core) {
        first.nodeValue = `${leadWs}${fixed}${trailWs}`;
      }
      continue;
    }

    // Case 2: Split across adjacent inline nodes (`<span>1</span>Weimar`, `<strong>1</strong><span>Weimar</span>`, `<span>1.</span>Weimar`)
    if (leadingTexts.length >= 2 && !/\s$/.test(firstVal)) {
      const numMatch = trimmedFirst.match(/^(\d{1,2}(?:\.\d{1,2})*)([.)]?)$/);
      if (numMatch) {
        const num = numMatch[1];
        const sep = numMatch[2];
        const secondVal = leadingTexts[1].nodeValue || '';
        const parentEl = first.parentElement;
        if (isStyledNumberBadge(parentEl === block ? null : parentEl, hasScopedStyles)) {
          continue;
        }
        if (sep && /^[A-Za-z]/.test(secondVal)) {
          first.nodeValue = `${leadWs}${num}${sep} `;
        } else if (!sep && isGluedNumberWordSeparable(secondVal)) {
          const outSep = num.includes('.') ? '' : '.';
          first.nodeValue = `${leadWs}${num}${outSep} `;
        }
      }
    }
  }
}

const FAST_HTML_GLUED_CHECK_RE = /\d{1,2}(?:\.\d{1,2})*[.)]?(?:<\/?(?:span|strong|b|em|i|u|mark|small|font)[^>]*>)*[A-Za-z]/;

/**
 * Fast, deterministic normalizer for stored HTML notes so already-imported
 * `1Weimar` headings immediately display as `1. Weimar` without re-importing.
 */
export function normalizeDocumentHtmlNumbering(rawHtml: string): string {
  const input = String(rawHtml || '').trim();
  if (!input || typeof DOMParser === 'undefined') return input;
  if (input.includes('sd-pdf-page-img') && !/<(?:h[1-6]|p|li)\b/i.test(input)) return input;
  if (!FAST_HTML_GLUED_CHECK_RE.test(input)) return input;
  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(`<!DOCTYPE html><html><body>${input}</body></html>`, 'text/html');
    const hasScopedStyles = Boolean(doc.body.querySelector('style'));
    normalizeDomBlockNumbering(doc.body, hasScopedStyles);
    return doc.body.innerHTML.trim();
  } catch {
    return input;
  }
}

/**
 * Checks whether clipboard or uploaded HTML actually carries meaningful visual formatting
 * (headings, tables, lists, bold/italic/underline, colors, highlights, alignment) vs plain editor wrappers.
 */
export function isRichFormattedHtml(html: string): boolean {
  const s = String(html || '').trim();
  if (!s) return false;
  return /<(?:h[1-6]|table|thead|tbody|tr|th|td|ul|ol|li|blockquote|b|strong|i|em|u|s|mark|img)\b|style\s*=\s*["'][^"']*(?:color|background|font-size|font-weight|font-style|text-align|text-decoration)/i.test(
    s
  );
}
