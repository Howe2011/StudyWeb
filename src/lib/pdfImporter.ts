import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { isGluedNumberWordSeparable, normalizeNumberedHeadingPrefix } from './noteFormat';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

interface PdfTextSpan {
  str: string;
  x: number;
  y: number;
  width: number;
  height: number;
  bold: boolean;
  italic: boolean;
  fontKind: 'sans' | 'serif' | 'mono';
}

interface PdfLine {
  y: number;
  xStart: number;
  fontSize: number;
  allBold: boolean;
  markdown: string;
  plain: string;
}

export interface RenderedPdfPageImage {
  pageNum: number;
  dataUrl: string;
  width: number;
  height: number;
}

function escapePdfHtml(s: string): string {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function inspectPdfFont(
  fontName: string,
  styles: Record<string, { fontFamily?: string }>
): { bold: boolean; italic: boolean; fontKind: 'sans' | 'serif' | 'mono' } {
  const family = styles[fontName]?.fontFamily || '';
  const combined = `${fontName} ${family}`;
  const bold = /bold|black|heavy|semibold|demi|medi/i.test(combined);
  const italic = /italic|oblique/i.test(combined);
  const fontKind: 'sans' | 'serif' | 'mono' = /mono|courier|consola/i.test(combined)
    ? 'mono'
    : /serif|times|garamond|georgia|palatino|cambria/i.test(combined) && !/sans/i.test(combined)
    ? 'serif'
    : 'sans';
  return { bold, italic, fontKind };
}

async function renderPdfPageToDataUrl(
  page: pdfjsLib.PDFPageProxy,
  pageW: number,
  pageH: number,
  pageCount: number
): Promise<RenderedPdfPageImage | null> {
  if (typeof document === 'undefined') return null;

  const baseScale = pageCount <= 3 ? 1.25 : pageCount <= 8 ? 1.05 : 0.9;
  const maxDim = Math.max(pageW, pageH);
  const clampedScale = maxDim * baseScale > 1200 ? 1200 / maxDim : baseScale;
  const renderViewport = page.getViewport({ scale: Math.max(0.55, clampedScale) });

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(renderViewport.width));
  canvas.height = Math.max(1, Math.round(renderViewport.height));
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  await page.render({
    canvas,
    canvasContext: ctx,
    viewport: renderViewport,
  }).promise;

  let dataUrl = canvas.toDataURL('image/webp', 0.74);
  if (!dataUrl.startsWith('data:image/webp')) {
    dataUrl = canvas.toDataURL('image/jpeg', 0.74);
  }
  return {
    pageNum: page.pageNumber,
    dataUrl,
    width: canvas.width,
    height: canvas.height,
  };
}

async function pageHasEmbeddedGraphics(page: pdfjsLib.PDFPageProxy): Promise<boolean> {
  try {
    const opList = await page.getOperatorList();
    const fnArray = opList?.fnArray;
    if (!fnArray || !fnArray.length) return false;
    const ops = pdfjsLib.OPS;
    const opsRecord = ops as unknown as Record<string, number>;
    const imageOps = new Set<number>(
      [
        ops.paintImageXObject,
        ops.paintInlineImageXObject,
        ops.paintImageMaskXObject,
        ops.paintImageXObjectRepeat,
        ops.paintImageMaskXObjectRepeat,
        opsRecord.paintJpegXObject,
      ].filter((v): v is number => typeof v === 'number')
    );
    for (let i = 0; i < fnArray.length; i++) {
      if (imageOps.has(fnArray[i])) return true;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Pure-browser PDF ingestion using pdfjs-dist.
 * Extracts clean structured Markdown text across all pages, renders crisp positioned layout
 * HTML for text-only pages (instant & compact), and rasterizes scanned or diagram-bearing pages.
 */
export async function parsePdfFile(
  arrayBuffer: ArrayBuffer,
  opts?: {
    onProgress?: (pageNum: number, totalPages: number) => void;
    forceRenderPages?: boolean;
  }
): Promise<{
  text: string;
  html: string;
  pageCount: number;
  pageImages: RenderedPdfPageImage[];
}> {
  const loadingTask = pdfjsLib.getDocument({
    data: new Uint8Array(arrayBuffer),
    useWorkerFetch: false,
  });

  const pdf = await loadingTask.promise;
  const pageCount = pdf.numPages;
  const allPageLines: PdfLine[][] = [];
  const pageHtmlBlocks: string[] = [];
  const pageImages: RenderedPdfPageImage[] = [];
  const fontSizeCounts = new Map<number, number>();
  const MAX_RENDERED_PAGES = 12;
  const MAX_VISUAL_SPAN_PAGES = 45;

  for (let p = 1; p <= pageCount; p++) {
    opts?.onProgress?.(p, pageCount);
    const page = await pdf.getPage(p);
    try {
      const viewport = page.getViewport({ scale: 1 });
      const pageW = Math.max(200, viewport.width || 595);
      const pageH = Math.max(200, viewport.height || 842);
      const content = await page.getTextContent();
      const styles = (content.styles || {}) as Record<string, { fontFamily?: string }>;
      const spans: PdfTextSpan[] = [];
      let extractedPageChars = 0;

      for (const item of content.items) {
        if (!('str' in item)) continue;
        const rawStr = String(item.str || '');
        if (!rawStr) continue;
        const tr = item.transform as number[];
        const x = Number(tr[4] || 0);
        const y = Number(tr[5] || 0);
        const fontSize =
          Math.round((Math.hypot(tr[0] || 0, tr[1] || 0) || Math.abs(tr[3] || 11)) * 10) / 10;
        const roundedSize = Math.round(fontSize);
        const trimmedStr = rawStr.trim();
        if (trimmedStr) {
          extractedPageChars += trimmedStr.length;
          fontSizeCounts.set(
            roundedSize,
            (fontSizeCounts.get(roundedSize) || 0) + trimmedStr.length
          );
        }
        const fontInfo = inspectPdfFont(String(item.fontName || ''), styles);
        spans.push({
          str: rawStr,
          x,
          y,
          width: Number(item.width || 0),
          height: fontSize,
          bold: fontInfo.bold,
          italic: fontInfo.italic,
          fontKind: fontInfo.fontKind,
        });
      }

      spans.sort((a, b) => (Math.abs(b.y - a.y) > 3 ? b.y - a.y : a.x - b.x));

      const groupedRows: PdfTextSpan[][] = [];
      for (const span of spans) {
        const lastRow = groupedRows[groupedRows.length - 1];
        if (!lastRow || Math.abs(lastRow[0].y - span.y) > Math.max(2.5, span.height * 0.35)) {
          groupedRows.push([span]);
        } else {
          lastRow.push(span);
        }
      }

      const isScannedOrSparse = extractedPageChars < 60;
      const hasImages =
        pageImages.length < MAX_RENDERED_PAGES &&
        (opts?.forceRenderPages || isScannedOrSparse || (await pageHasEmbeddedGraphics(page)));
      const shouldRenderBitmap =
        pageImages.length < MAX_RENDERED_PAGES && (isScannedOrSparse || hasImages);
      const collectVisualSpans = !shouldRenderBitmap && p <= MAX_VISUAL_SPAN_PAGES;

      const lines: PdfLine[] = [];
      const visualSpanEls: string[] = [];

      for (const row of groupedRows) {
        row.sort((a, b) => a.x - b.x);
        let plain = '';
        let md = '';
        let maxFont = 0;
        let allBold = true;
        let hasChars = false;
        let prevEndX = row[0].x;

        let activeBold = false;
        let boldBuf = '';

        const mergedVisual: Array<{
          text: string;
          x: number;
          y: number;
          endX: number;
          height: number;
          bold: boolean;
          italic: boolean;
          fontKind: 'sans' | 'serif' | 'mono';
        }> = [];

        const flushBoldBuf = () => {
          if (!boldBuf) return;
          const lead = boldBuf.match(/^\s*/)?.[0] || '';
          const trail = boldBuf.match(/\s*$/)?.[0] || '';
          const core = boldBuf.trim();
          if (core) {
            md += `${lead}**${core}**${trail}`;
          } else {
            md += boldBuf;
          }
          boldBuf = '';
        };

        for (let i = 0; i < row.length; i++) {
          const sp = row[i];
          const gap = i > 0 ? sp.x - prevEndX : 0;
          const plainTrim = plain.trim();
          const spTrim = sp.str.trim();
          const leadingBareNum =
            i > 0 &&
            /^\d{1,2}(?:\.\d{1,2})*$/.test(plainTrim) &&
            isGluedNumberWordSeparable(spTrim);
          const leadingPunctNum =
            i > 0 &&
            /^\d{1,2}(?:\.\d{1,2})*[.)]$/.test(plainTrim) &&
            /^[A-Za-z("'“]/.test(spTrim);
          const leadingNumBeforeWord = leadingBareNum || leadingPunctNum;
          const isGluedGap = gap <= Math.max(1.8, sp.height * 0.22);
          const insertDotBeforeWord =
            leadingBareNum &&
            isGluedGap &&
            !plain.endsWith(' ') &&
            !sp.str.startsWith(' ') &&
            !plainTrim.includes('.');
          const spaceNeeded =
            i > 0 &&
            (!isGluedGap || leadingNumBeforeWord) &&
            !plain.endsWith(' ') &&
            !sp.str.startsWith(' ');

          const sepStr = insertDotBeforeWord ? '. ' : spaceNeeded ? ' ' : '';
          const chunk = sepStr + sp.str;
          plain += chunk;

          if (sp.str.trim()) {
            hasChars = true;
            if (!sp.bold) allBold = false;
            if (sp.height > maxFont) maxFont = sp.height;

            if (collectVisualSpans) {
              const lastVis = mergedVisual[mergedVisual.length - 1];
              const visGap = lastVis ? sp.x - lastVis.endX : 999;
              if (
                lastVis &&
                lastVis.bold === sp.bold &&
                lastVis.italic === sp.italic &&
                lastVis.fontKind === sp.fontKind &&
                Math.abs(lastVis.height - sp.height) < 1.2 &&
                visGap < sp.height * 0.75 &&
                visGap > -sp.height * 0.35
              ) {
                const lastVisTrim = lastVis.text.trim();
                const visLeadingBareNum =
                  /^\d{1,2}(?:\.\d{1,2})*$/.test(lastVisTrim) &&
                  isGluedNumberWordSeparable(spTrim) &&
                  !lastVis.text.endsWith(' ') &&
                  !sp.str.startsWith(' ');
                const needGapSpace =
                  (visGap > Math.max(1.5, sp.height * 0.2) || visLeadingBareNum) &&
                  !lastVis.text.endsWith(' ') &&
                  !sp.str.startsWith(' ');
                const visSep =
                  visLeadingBareNum && visGap <= Math.max(1.5, sp.height * 0.2) && !lastVisTrim.includes('.')
                    ? '. '
                    : needGapSpace
                    ? ' '
                    : '';
                lastVis.text += visSep + sp.str;
                lastVis.endX = Math.max(lastVis.endX, sp.x + sp.width);
              } else {
                mergedVisual.push({
                  text: sp.str,
                  x: sp.x,
                  y: sp.y,
                  endX: sp.x + sp.width,
                  height: sp.height,
                  bold: sp.bold,
                  italic: sp.italic,
                  fontKind: sp.fontKind,
                });
              }
            }
          }

          if (sp.bold) {
            if (!activeBold) activeBold = true;
            boldBuf += chunk;
          } else {
            if (activeBold) {
              flushBoldBuf();
              activeBold = false;
            }
            md += chunk;
          }

          prevEndX = sp.x + sp.width;
        }
        if (activeBold) flushBoldBuf();

        if (collectVisualSpans) {
          for (const mv of mergedVisual) {
            if (!mv.text.trim()) continue;
            const leftPct = Math.max(0, Math.min(97, (mv.x / pageW) * 100)).toFixed(3);
            const topPct = Math.max(
              0,
              Math.min(97, ((pageH - mv.y - mv.height * 0.85) / pageH) * 100)
            ).toFixed(3);
            const fontCqw = Math.max(0.85, Math.min(8.5, (mv.height / pageW) * 100)).toFixed(3);
            const styleParts = [`left:${leftPct}%`, `top:${topPct}%`, `font-size:${fontCqw}cqw`];
            if (mv.bold) styleParts.push('font-weight:700');
            if (mv.italic) styleParts.push('font-style:italic');
            if (mv.fontKind === 'serif') styleParts.push('font-family:Georgia,serif');
            else if (mv.fontKind === 'mono') styleParts.push('font-family:monospace');
            visualSpanEls.push(
              `<span class="sd-pdf-span" style="${styleParts.join(';')}">${escapePdfHtml(mv.text)}</span>`
            );
          }
        }

        const cleanPlain = plain.replace(/\s+/g, ' ').trim();
        const cleanMd = md
          .replace(/\*\*([^*]+?)\*\*\s*\*\*([^*]+?)\*\*/g, '**$1 $2**')
          .replace(/\s+/g, ' ')
          .trim();
        if (!hasChars || !cleanPlain) continue;
        if (/^(?:page\s*)?\d{1,3}(?:\s*(?:of|\/)\s*\d{1,3})?$/i.test(cleanPlain)) continue;

        lines.push({
          y: row[0].y,
          xStart: row[0].x,
          fontSize: maxFont || 11,
          allBold,
          markdown: cleanMd,
          plain: cleanPlain,
        });
      }

      if (shouldRenderBitmap) {
        let rendered: RenderedPdfPageImage | null = null;
        try {
          rendered = await renderPdfPageToDataUrl(page, pageW, pageH, pageCount);
        } catch {
          rendered = null;
        }
        if (rendered) {
          pageImages.push(rendered);
          pageHtmlBlocks.push(
            `<div class="sd-pdf-page-wrap"><div class="sd-pdf-page-label">Page ${p} of ${pageCount}</div><div class="sd-pdf-page-card"><img src="${rendered.dataUrl}" alt="Page ${p}" class="sd-pdf-page-img" /></div></div>`
          );
        } else if (visualSpanEls.length > 0) {
          const aspect = (pageW / pageH).toFixed(4);
          pageHtmlBlocks.push(
            `<div class="sd-pdf-page-wrap"><div class="sd-pdf-page-label">Page ${p} of ${pageCount}</div><div class="sd-pdf-page" style="aspect-ratio:${aspect}">${visualSpanEls.join('')}</div></div>`
          );
        }
      } else if (p <= MAX_VISUAL_SPAN_PAGES && visualSpanEls.length > 0) {
        const aspect = (pageW / pageH).toFixed(4);
        pageHtmlBlocks.push(
          `<div class="sd-pdf-page-wrap"><div class="sd-pdf-page-label">Page ${p} of ${pageCount}</div><div class="sd-pdf-page" style="aspect-ratio:${aspect}">${visualSpanEls.join('')}</div></div>`
        );
      }

      allPageLines.push(lines);
    } finally {
      try {
        page.cleanup();
      } catch {
        // ignore cleanup errors
      }
      // Yield to browser paint/events so UI stays responsive on large PDFs
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  }

  // Determine modal body font size across document
  let bodyFontSize = 11;
  let bestCount = -1;
  for (const [sz, count] of fontSizeCounts.entries()) {
    if (count > bestCount && sz >= 7 && sz <= 24) {
      bestCount = count;
      bodyFontSize = sz;
    }
  }

  // Determine base left margin from non-heading lines
  const xStarts = allPageLines
    .flat()
    .filter((l) => l.fontSize <= bodyFontSize + 1.5)
    .map((l) => Math.round(l.xStart))
    .sort((a, b) => a - b);
  const baseLeftX = xStarts.length ? xStarts[Math.floor(xStarts.length * 0.1)] : 40;

  const outLines: string[] = [];

  const countHeadWordsRe =
    /^(?:Causes|Effects|Factors|Reasons|Ways|Steps|Types|Kinds|Forms|Points|Facts|Rules|Laws|Parts|Stages|Phases|Features|Examples|Themes|Changes|Events|Key|Main|Major|Primary|Top|Core|Basic|Essential|Different|Important|Big|Great|Best|Worst|Tips|Tricks|Questions|Answers|Signs|Stages|Levels|Groups|Areas|Issues|Problems|Solutions|Benefits|Advantages|Disadvantages|Risks|Goals|Aims|Pillars|Principles|Methods|Techniques|Models|Theories)\b/;
  const fixHeadingNumbering = (raw: string): string => {
    let s = normalizeNumberedHeadingPrefix(raw);
    const bareSpaced = s.match(/^(\d{1,2})\s+([A-Z][a-z]{2,}\b.*)$/);
    if (
      bareSpaced &&
      isGluedNumberWordSeparable(bareSpaced[2]) &&
      !countHeadWordsRe.test(bareSpaced[2])
    ) {
      s = `${bareSpaced[1]}. ${bareSpaced[2]}`;
    }
    return s;
  };

  // Detect confident repeated running headers/footers across >= 3 pages (only top/bottom 2 lines)
  const repeatedHeaderFooterNorms = new Set<string>();
  if (allPageLines.length >= 3) {
    const normalizeHf = (s: string) =>
      s
        .toLowerCase()
        .replace(/\bpage\s*\d+(?:\s*(?:of|\/)\s*\d+)?\b/g, '')
        .replace(/\b\d{1,3}\s*$/g, '')
        .replace(/\s+/g, ' ')
        .trim();
    const edgeCounts = new Map<string, Set<number>>();
    allPageLines.forEach((pLines, pIdx) => {
      const candidates = [
        ...pLines.slice(0, 2),
        ...pLines.slice(Math.max(0, pLines.length - 2)),
      ];
      for (const ln of candidates) {
        const norm = normalizeHf(ln.plain);
        if (norm.length < 4 || norm.length > 90) continue;
        // Never treat obvious numbered headings as running headers/footers
        if (/^#/.test(ln.plain) || ln.fontSize >= bodyFontSize * 1.25) continue;
        const pages = edgeCounts.get(norm) || new Set<number>();
        pages.add(pIdx);
        edgeCounts.set(norm, pages);
      }
    });
    const minPages = Math.max(3, Math.ceil(allPageLines.length * 0.55));
    for (const [norm, pages] of edgeCounts.entries()) {
      if (pages.size >= minPages) repeatedHeaderFooterNorms.add(norm);
    }
  }

  const isRepeatedHeaderFooter = (ln: PdfLine): boolean => {
    if (repeatedHeaderFooterNorms.size === 0) return false;
    const norm = ln.plain
      .toLowerCase()
      .replace(/\bpage\s*\d+(?:\s*(?:of|\/)\s*\d+)?\b/g, '')
      .replace(/\b\d{1,3}\s*$/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    return repeatedHeaderFooterNorms.has(norm);
  };

  for (let pIdx = 0; pIdx < allPageLines.length; pIdx++) {
    const rawPageLines = allPageLines[pIdx];
    const pageLines = rawPageLines.filter((ln, idx) => {
      const isEdge = idx < 2 || idx >= rawPageLines.length - 2;
      return !(isEdge && isRepeatedHeaderFooter(ln));
    });

    // Optional two-column reading order check: detect if most mid-body lines fall clearly left or right
    let orderedLines = pageLines;
    if (pageLines.length >= 10) {
      const midX = 290;
      const leftLines = pageLines.filter((l) => l.xStart < midX - 45 && l.plain.length < 68);
      const rightLines = pageLines.filter((l) => l.xStart >= midX + 5 && l.plain.length < 68);
      if (
        leftLines.length >= 4 &&
        rightLines.length >= 4 &&
        leftLines.length + rightLines.length >= pageLines.length * 0.65
      ) {
        const headers = pageLines.filter(
          (l) => !leftLines.includes(l) && !rightLines.includes(l)
        );
        orderedLines = [...headers, ...leftLines, ...rightLines];
      }
    }

    for (let i = 0; i < orderedLines.length; i++) {
      const ln = orderedLines[i];
      const bulletMatch = ln.markdown.match(/^[•▪◦‣–—*-]\s+(.+)$/);
      const orderedMatch = ln.markdown.match(/^(?:\*\*)?(\d+(?:\.\d+)*)([.)])\s*(.+)$/);

      if (ln.fontSize >= bodyFontSize * 1.32 && ln.plain.length <= 120) {
        outLines.push(`# ${fixHeadingNumbering(ln.plain)}`);
        continue;
      }
      if (ln.fontSize >= bodyFontSize * 1.14 && ln.plain.length <= 120 && !/[.!?]$/.test(ln.plain)) {
        outLines.push(`## ${fixHeadingNumbering(ln.plain)}`);
        continue;
      }
      if (orderedMatch) {
        const numTok = orderedMatch[1];
        const sep = orderedMatch[2];
        const body = orderedMatch[3].trim();
        const plainBody = body.replace(/\*\*/g, '').trim();
        if (
          ln.allBold &&
          plainBody.length >= 2 &&
          plainBody.length <= 85 &&
          !/[.!?]$/.test(plainBody)
        ) {
          outLines.push(
            `${numTok.includes('.') ? '###' : '##'} ${numTok}${numTok.includes('.') ? '' : sep} ${plainBody}`
          );
        } else {
          const isNested = ln.xStart >= baseLeftX + 18;
          outLines.push(`${isNested ? '  ' : ''}${numTok}${sep} ${body}`);
        }
        continue;
      }
      if (
        ln.allBold &&
        !bulletMatch &&
        ln.plain.length >= 3 &&
        ln.plain.length <= 75 &&
        !/[.!?]$/.test(ln.plain) &&
        !ln.plain.includes(':')
      ) {
        outLines.push(`### ${fixHeadingNumbering(ln.plain)}`);
        continue;
      }

      if (bulletMatch) {
        const isNested = ln.xStart >= baseLeftX + 18;
        const body = bulletMatch[1].trim();
        outLines.push(`${isNested ? '  - ' : '- '}${body}`);
        continue;
      }

      // Detect tab-like multi-column text rows (3+ spaces separating short cells) as markdown table rows
      const tabularCols = ln.plain.split(/\s{4,}/).map((c) => c.trim()).filter(Boolean);
      if (tabularCols.length >= 2 && tabularCols.length <= 5 && tabularCols.every((c) => c.length <= 45)) {
        const prev = outLines[outLines.length - 1];
        const nextPlain = orderedLines[i + 1]?.plain || '';
        const nextCols = nextPlain.split(/\s{4,}/).map((c) => c.trim()).filter(Boolean);
        if ((prev && prev.startsWith('|')) || nextCols.length === tabularCols.length) {
          if (!prev || !prev.startsWith('|')) {
            outLines.push(`| ${tabularCols.join(' | ')} |`);
            outLines.push(`| ${tabularCols.map(() => '---').join(' | ')} |`);
          } else {
            outLines.push(`| ${tabularCols.join(' | ')} |`);
          }
          continue;
        }
      }

      const prevLine = outLines[outLines.length - 1];
      const prevWasHyphenWrap =
        prevLine &&
        !prevLine.startsWith('#') &&
        !prevLine.startsWith('|') &&
        /[a-z]{2,}-$/.test(prevLine) &&
        /^[a-z]{2,}/.test(ln.plain) &&
        i > 0 &&
        Math.abs(orderedLines[i - 1].y - ln.y) <= bodyFontSize * 1.9;

      const normalizedMd = normalizeNumberedHeadingPrefix(ln.markdown);
      if (prevWasHyphenWrap) {
        outLines[outLines.length - 1] = `${prevLine.slice(0, -1)}${normalizedMd}`;
        continue;
      }

      const prevWasRegularText =
        prevLine &&
        !prevLine.startsWith('#') &&
        !prevLine.startsWith('|') &&
        !/[.!?:]$/.test(prevLine) &&
        ln.xStart <= baseLeftX + 36 &&
        i > 0 &&
        Math.abs(orderedLines[i - 1].y - ln.y) <= bodyFontSize * 1.75;

      if (prevWasRegularText && !/^[A-Z0-9\s&/()-]{4,50}$/.test(ln.plain)) {
        outLines[outLines.length - 1] = `${prevLine} ${normalizedMd}`;
      } else {
        outLines.push(normalizedMd);
      }
    }
  }

  const extraNotice =
    pageCount > MAX_VISUAL_SPAN_PAGES
      ? `<p style="font-size:12px;color:#64748b;text-align:center;">Showing exact page layout for first ${MAX_VISUAL_SPAN_PAGES} of ${pageCount} pages. Switch to Structured Notes view for full text.</p>`
      : '';

  return {
    text: outLines.join('\n').trim(),
    html:
      pageHtmlBlocks.length > 0
        ? `<div class="sd-pdf-stack">${pageHtmlBlocks.join('')}${extraNotice}</div>`
        : '',
    pageCount,
    pageImages,
  };
}
