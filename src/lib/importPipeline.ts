import {
  NoteProcessingLevel,
  NoteSourceMeta,
  NoteSourceType,
  StructuredNoteData,
} from '../types';
import {
  assessExistingFormattingQuality,
  cleanMessyNoteArtifacts,
  encodeCalloutPoint,
  extractTimelineEventsFromNote,
  makeNoteId,
  parseTextIntoStructuredNote,
} from './noteFormat';
import {
  NOTE_SCHEMA_VERSION,
  structuredNoteToBlocks,
} from './noteSchema';

export interface ImportDetectionInput {
  text?: string;
  html?: string;
  fileName?: string;
  mimeType?: string;
  url?: string;
}

export interface ImportDetectionResult {
  sourceType: NoteSourceType | 'unsupported';
  label: string;
  confidence: 'high' | 'medium' | 'low';
  reason: string;
  unsupportedReason?: string;
  detectedOutputs: {
    hasFlashcards: boolean;
    hasMcq: boolean;
    hasTimeline: boolean;
    hasGizmoCloze: boolean;
    isBackupJson: boolean;
  };
}

export interface SmartCleanResult {
  text: string;
  changes: string[];
  changed: boolean;
}

export interface UnifiedImportPreview {
  sourceType: NoteSourceType;
  sourceLabel: string;
  confidence: 'high' | 'medium' | 'low';
  suggestedTitle: string;
  note: StructuredNoteData;
  cleanReport: SmartCleanResult;
  processingLevel: NoteProcessingLevel;
  rawText: string;
  warnings: string[];
  detectedOutputs: {
    flashcards: Array<{ front: string; back: string }>;
    timelineCount: number;
    hasMcq: boolean;
  };
}

const UNSUPPORTED_EXT_RE = /\.(doc|ppt|pptx|xls|xlsx|pages|key|numbers|zip|rar|7z|mp3|mp4|wav|mov)$/i;

export function detectImportSource(input: ImportDetectionInput): ImportDetectionResult {
  const fileName = (input.fileName || '').trim();
  const mime = (input.mimeType || '').toLowerCase().trim();
  const url = (input.url || '').trim();
  const text = (input.text || '').trim();
  const html = (input.html || '').trim();

  const lowerName = fileName.toLowerCase();

  // Check unsupported binary formats honestly first
  if (fileName && UNSUPPORTED_EXT_RE.test(lowerName) && !lowerName.endsWith('.docx')) {
    const ext = lowerName.slice(lowerName.lastIndexOf('.'));
    return {
      sourceType: 'unsupported',
      label: `Unsupported file (${ext})`,
      confidence: 'high',
      reason: `${ext} files cannot be parsed directly in the browser.`,
      unsupportedReason:
        ext === '.doc'
          ? 'Legacy binary .doc files are not supported. Save or export as .docx, .pdf, or plain text first.'
          : `${ext} is not yet supported for direct import. Convert to .pdf, .docx, .md, or .txt first.`,
      detectedOutputs: {
        hasFlashcards: false,
        hasMcq: false,
        hasTimeline: false,
        hasGizmoCloze: false,
        isBackupJson: false,
      },
    };
  }

  // URL checks
  if (url) {
    if (/docs\.google\.com\/document\/d\//i.test(url)) {
      return makeDetection('gdocs', 'Google Doc', 'high', 'Detected Google Docs link.', text);
    }
    if (/quizlet\.com/i.test(url)) {
      return makeDetection('quizlet', 'Quizlet Set', 'high', 'Detected Quizlet URL.', text);
    }
    return makeDetection('url', 'Webpage', 'high', 'Detected webpage URL.', text);
  }

  // File extension / MIME checks
  if (lowerName.endsWith('.pdf') || mime === 'application/pdf') {
    return makeDetection('pdf', 'PDF Document', 'high', 'Detected PDF file.', text);
  }
  if (
    lowerName.endsWith('.docx') ||
    mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ) {
    return makeDetection('docx', 'Word Document (.docx)', 'high', 'Detected DOCX document.', text);
  }
  if (mime.startsWith('image/') || /\.(png|jpe?g|webp|gif|svg|bmp)$/i.test(lowerName)) {
    return makeDetection('image', 'Image / Diagram', 'high', 'Detected image file.', text);
  }
  if (lowerName.endsWith('.json') || (text.startsWith('{') && /"version"\s*:\s*2|"flashcards"\s*:|"topics"\s*:/.test(text))) {
    const isBackup = /"topics"\s*:|"subjects"\s*:|"flashcards"\s*:/.test(text);
    return makeDetection(
      'backup',
      isBackup ? 'StudyWeb Backup (JSON)' : 'JSON Data',
      isBackup ? 'high' : 'medium',
      isBackup ? 'Detected StudyWeb workspace/backup structure.' : 'Detected JSON content.',
      text,
      { isBackupJson: isBackup }
    );
  }
  if (lowerName.endsWith('.md') || lowerName.endsWith('.markdown')) {
    return makeDetection('markdown', 'Markdown Note', 'high', 'Detected Markdown file.', text);
  }
  if (lowerName.endsWith('.html') || lowerName.endsWith('.htm')) {
    return makeDetection('html', 'HTML Document', 'high', 'Detected HTML file.', text);
  }
  if (lowerName.endsWith('.csv') || lowerName.endsWith('.tsv')) {
    return makeDetection('flashcards', 'Spreadsheet / Q&A List', 'high', 'Detected delimited card list.', text, {
      hasFlashcards: true,
    });
  }

  // Content-based detection for pasted text / HTML
  const hasGizmoCloze = /\{\{[^{}]+\}\}/.test(text);
  const hasMcq = /(?:^|\n)\s*(?:Q?\d+[.)]\s+.+\n\s*[A-D][.)]\s+)/m.test(text);
  const hasTimeline = (text.match(/\b(?:1[5-9]\d{2}|20\d{2})\b/g) || []).length >= 3;
  const hasNotebookLm =
    /briefing doc|study guide|timeline of main events|cast of characters|frequently asked questions/i.test(text) &&
    /^#{1,3}\s+/m.test(text);

  if (hasNotebookLm) {
    return makeDetection('notebooklm', 'NotebookLM Export', 'high', 'Detected NotebookLM study guide headings.', text, {
      hasTimeline,
      hasMcq,
      hasGizmoCloze,
    });
  }
  if (hasGizmoCloze) {
    return makeDetection('gizmo', 'Gizmo / Cloze Cards', 'high', 'Detected {{cloze}} blank markers.', text, {
      hasGizmoCloze: true,
      hasFlashcards: true,
    });
  }
  if (hasMcq) {
    return makeDetection('mcq', 'MCQ Question Set', 'high', 'Detected multiple-choice question pattern.', text, {
      hasMcq: true,
    });
  }

  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const tabPairs = lines.filter((l) => l.includes('\t') && l.split('\t').length >= 2).length;
  if (lines.length >= 2 && tabPairs >= Math.max(2, Math.floor(lines.length * 0.65))) {
    return makeDetection('quizlet', 'Quizlet / Tab-Separated Cards', 'high', 'Detected term/definition tab pairs.', text, {
      hasFlashcards: true,
    });
  }

  if (html && /<(table|h[1-3]|ul|ol|p|div|strong|em)\b/i.test(html)) {
    const isGdoc = /docs-internal-guid|google-docs/i.test(html);
    return makeDetection(
      isGdoc ? 'gdocs' : 'html',
      isGdoc ? 'Google Docs Paste' : 'Rich Text Paste',
      'high',
      isGdoc ? 'Detected pasted Google Docs formatting.' : 'Detected rich formatted HTML.',
      text,
      { hasTimeline, hasMcq, hasGizmoCloze }
    );
  }

  if (/^#{1,4}\s+.+/m.test(text) || /\*\*[^*]+\*\*/.test(text) || /^\|.+\|$/m.test(text)) {
    return makeDetection('markdown', 'Markdown Text', 'high', 'Detected Markdown headings or formatting.', text, {
      hasTimeline,
      hasMcq,
      hasGizmoCloze,
    });
  }

  return makeDetection('txt', 'Plain Text Note', 'medium', 'Detected plain text notes.', text, {
    hasTimeline,
    hasMcq,
    hasGizmoCloze,
  });
}

function makeDetection(
  sourceType: NoteSourceType,
  label: string,
  confidence: 'high' | 'medium' | 'low',
  reason: string,
  text: string,
  overrides?: Partial<ImportDetectionResult['detectedOutputs']>
): ImportDetectionResult {
  const hasTimeline =
    overrides?.hasTimeline ?? (text.match(/\b(?:1[5-9]\d{2}|20\d{2})\b/g) || []).length >= 3;
  return {
    sourceType,
    label,
    confidence,
    reason,
    detectedOutputs: {
      hasFlashcards: Boolean(overrides?.hasFlashcards),
      hasMcq: Boolean(overrides?.hasMcq),
      hasTimeline,
      hasGizmoCloze: Boolean(overrides?.hasGizmoCloze),
      isBackupJson: Boolean(overrides?.isBackupJson),
    },
  };
}

// ---------------------------------------------------------------------------
// Tier 1: Smart Clean (DEFAULT — safe, non-destructive, reversible)
// ---------------------------------------------------------------------------

/**
 * Safe cleanup for imported/pasted text:
 * - Never deletes uncertain body content, citations, equations, or numbers
 * - Rejoins obvious hyphenated line wraps (`photo-\nsynthesis` -> `photosynthesis`)
 * - Removes confident standalone page markers and repeated header/footer lines
 * - Normalizes whitespace, soft hyphens, and extraction artifacts
 */
export function applySmartClean(
  rawText: string,
  opts?: { stripRepeatedHeaders?: boolean }
): SmartCleanResult {
  if (!rawText) return { text: '', changes: [], changed: false };
  const changes: string[] = [];
  let text = rawText;

  // 1. Line endings & invisible unicode extraction artifacts
  const normalizedEol = text
    .replace(/\r\n?/g, '\n')
    .replace(/\u00AD/g, '') // soft hyphen
    .replace(/[\u200B-\u200D\uFEFF]/g, ''); // zero-width artifacts
  if (normalizedEol !== text) {
    changes.push('Removed invisible extraction characters & soft hyphens');
    text = normalizedEol;
  }

  // Protect code fences & display math blocks from line-wrap or spacing mutations;
  // protect inline numeric citations ([1], [2, 3]) from artifact stripping while still allowing line spacing cleanup.
  const protectedBlocks: string[] = [];
  const stashBlock = (match: string) => {
    const idx = protectedBlocks.push(match) - 1;
    return `\u0000PROT_${idx}\u0000`;
  };
  const protectedCites: string[] = [];
  const stashCite = (match: string) => {
    const idx = protectedCites.push(match) - 1;
    return `\u0000CITE_${idx}\u0000`;
  };
  text = text
    .replace(/```[\s\S]*?```/g, stashBlock)
    .replace(/\$\$[\s\S]*?\$\$/g, stashBlock)
    .replace(/\\\[[\s\S]*?\\\]/g, stashBlock)
    .replace(/\[\d+(?:\s*[,–-]\s*\d+)*\]/g, stashCite);

  // 2. Existing conservative artifact cleanup (smart quotes/ligatures/etc. via noteFormat)
  const artifactCleaned = cleanMessyNoteArtifacts(text);
  if (artifactCleaned !== text) {
    changes.push('Cleaned ligatures and copy-paste artifacts');
    text = artifactCleaned;
  }

  // 3. Remove standalone page markers (e.g. "Page 3 of 12", "- 4 -")
  const beforePageNums = text;
  text = text.replace(/^[ \t]*(?:page\s*\d{1,4}(?:\s*(?:of|\/)\s*\d{1,4})?|[-–—]\s*\d{1,4}\s*[-–—])[ \t]*$/gim, '');
  if (text !== beforePageNums) {
    changes.push('Removed standalone page number markers');
  }

  // 4. Optional repeated running header/footer removal (only confident 3+ exact repeats)
  if (opts?.stripRepeatedHeaders !== false) {
    const lines = text.split('\n');
    const freq = new Map<string, number>();
    for (const ln of lines) {
      const t = ln.trim();
      if (t.length < 4 || t.length > 85) continue;
      if (/^[#|\-*>\d]/.test(t) || /[.!?]$/.test(t)) continue;
      freq.set(t, (freq.get(t) || 0) + 1);
    }
    const repeats = new Set(
      [...freq.entries()]
        .filter(([, count]) => count >= 3)
        .map(([line]) => line)
    );
    if (repeats.size > 0) {
      // Only remove when isolated (blank line before/after or start/end) so table/list items stay safe
      const filtered: string[] = [];
      let removedCount = 0;
      for (let i = 0; i < lines.length; i++) {
        const t = lines[i].trim();
        const prevEmpty = i === 0 || !lines[i - 1].trim();
        const nextEmpty = i === lines.length - 1 || !lines[i + 1].trim();
        if (repeats.has(t) && prevEmpty && nextEmpty) {
          removedCount += 1;
          continue;
        }
        filtered.push(lines[i]);
      }
      if (removedCount > 0) {
        text = filtered.join('\n');
        changes.push(`Removed ${removedCount} repeated header/footer line${removedCount === 1 ? '' : 's'}`);
      }
    }
  }

  // 5. Rejoin hyphenated word wraps across newlines (`photo-\nsynthesis` -> `photosynthesis`)
  // Preserves numeric ranges (`1919-\n1939`) and capitalized hyphenated terms (`Anglo-\nGerman`)
  const beforeHyphen = text;
  text = text.replace(/([a-z]{2,})-\n([a-z]{2,})/g, '$1$2');
  if (text !== beforeHyphen) {
    changes.push('Rejoined hyphenated line breaks');
  }

  // 6. Collapse 3+ consecutive blank lines & trailing spaces (outside tables/code)
  const beforeSpace = text;
  text = text
    .split('\n')
    .map((line) => {
      if (line.trim().startsWith('|') || line.includes('\u0000PROT_')) return line.trimEnd();
      // Preserve leading indentation (nested lists) while collapsing inner double spaces
      const indentMatch = line.match(/^([ \t]*)(.*)$/);
      if (!indentMatch) return line;
      const body = indentMatch[2].replace(/[ \t]{2,}/g, ' ').trimEnd();
      return `${indentMatch[1]}${body}`;
    })
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (text !== beforeSpace.trim()) {
    changes.push('Normalized spacing and blank lines');
  }

  // Restore protected code/math blocks and citations verbatim
  text = text
    .replace(/\u0000PROT_(\d+)\u0000/g, (_, idx) => protectedBlocks[Number(idx)] ?? '')
    .replace(/\u0000CITE_(\d+)\u0000/g, (_, idx) => protectedCites[Number(idx)] ?? '');

  return {
    text,
    changes,
    changed: text !== rawText.trim(),
  };
}

// ---------------------------------------------------------------------------
// Tier 2: Smart Structure (OPTIONAL — confidence-based, reversible)
// ---------------------------------------------------------------------------

/**
 * Applies confidence-based note structuring on cleaned text:
 * - Respects already well-structured Markdown
 * - Highlights obvious definitions, warnings, exam tips, and key facts as typed callouts
 * - Keeps uncertain lines untouched as normal text
 */
export function applySmartStructure(
  text: string,
  opts?: { preserveExistingFormatting?: boolean; enableSmartHighlights?: boolean }
): StructuredNoteData {
  const quality = assessExistingFormattingQuality(text);
  const preserve = opts?.preserveExistingFormatting ?? quality.isGood;

  const { note: base } = parseTextIntoStructuredNote(text, {
    preset: 'balanced-visual',
    strictHeadings: preserve,
    colorCodeParts: true,
    detectFlowDiagrams: true,
    autoTables: true,
    extractKeyTerms: Boolean(opts?.enableSmartHighlights),
    splitDenseParagraphs: !preserve,
  });

  // Upgrade clear leading prefixes into typed callouts without discarding any text
  const upgradedSections = base.sections.map((sec) => ({
    ...sec,
    points: sec.points.map((pt) => {
      const t = pt.trim();
      if (!t || t.startsWith('@') || t.startsWith('### ') || t.startsWith('|') || t.startsWith('⇒ ') || t.startsWith('📌 ')) {
        return pt;
      }
      const bare = t.replace(/^¶\s+/, '').replace(/^\*\*([^*]+)\*\*\s*:/, '$1:');
      const warnMatch = bare.match(/^(?:warning|caution|common\s+mistake|exam\s+trap|avoid|pitfall)\s*:\s*(.+)$/i);
      if (warnMatch) {
        return encodeCalloutPoint('warning', warnMatch[1].trim(), 'Warning');
      }
      const tipMatch = bare.match(/^(?:exam\s+tip|tip|hint|pro\s+tip)\s*:\s*(.+)$/i);
      if (tipMatch) {
        return encodeCalloutPoint('tip', tipMatch[1].trim(), 'Exam Tip');
      }
      const keyMatch = bare.match(/^(?:key\s+fact|remember|takeaway|important)\s*:\s*(.+)$/i);
      if (keyMatch) {
        return encodeCalloutPoint('important', keyMatch[1].trim(), 'Key Fact');
      }
      const exMatch = bare.match(/^(?:for\s+example|example|case\s+study)\s*:\s*(.+)$/i);
      if (exMatch) {
        return encodeCalloutPoint('example', exMatch[1].trim(), 'Example');
      }
      return pt;
    }),
  }));

  // Ensure any explicit Warning: / Exam Tip: source lines routed out by parser heuristics are preserved as typed callouts
  const rawLines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  if (upgradedSections.length > 0) {
    for (const rl of rawLines) {
      const wm = rl.match(/^(?:warning|caution|common\s+mistake|exam\s+trap)\s*:\s*(.+)$/i);
      if (wm) {
        const body = wm[1].trim();
        const exists = upgradedSections.some((s) => s.points.some((p) => p.includes(body)));
        if (!exists) {
          upgradedSections[0].points.push(encodeCalloutPoint('warning', body, 'Warning'));
        }
      }
      const tm = rl.match(/^(?:exam\s+tip|tip|pro\s+tip)\s*:\s*(.+)$/i);
      if (tm) {
        const body = tm[1].trim();
        const exists = upgradedSections.some((s) => s.points.some((p) => p.includes(body)));
        if (!exists) {
          upgradedSections[0].points.push(encodeCalloutPoint('tip', body, 'Exam Tip'));
        }
      }
    }
  }

  const structured: StructuredNoteData = {
    ...base,
    sections: upgradedSections,
    schemaVersion: NOTE_SCHEMA_VERSION,
    processingLevel: 'smart-structure',
    updatedAt: new Date().toISOString(),
  };
  structured.blocks = structuredNoteToBlocks(structured);
  return structured;
}

// ---------------------------------------------------------------------------
// Unified Import Preview Pipeline
// ---------------------------------------------------------------------------

export function extractFlashcardsFromText(text: string): Array<{ front: string; back: string }> {
  const out: Array<{ front: string; back: string }> = [];
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (const ln of lines) {
    if (ln.includes('\t')) {
      const parts = ln.split('\t').map((p) => p.trim());
      if (parts[0] && parts[1]) {
        out.push({ front: parts[0], back: parts.slice(1).join(' — ') });
      }
      continue;
    }
    const qa = ln.match(/^(?:Q|Question)\s*[:.-]\s*(.+?)\s*(?:\||—|–|A\s*[:.-])\s*(.+)$/i);
    if (qa) {
      out.push({ front: qa[1].trim(), back: qa[2].trim() });
    }
  }
  return out.slice(0, 200);
}

export function buildUnifiedImportPreview(params: {
  rawText: string;
  html?: string;
  fileName?: string;
  mimeType?: string;
  url?: string;
  pageCount?: number;
  processingLevel?: NoteProcessingLevel;
}): UnifiedImportPreview {
  const detection = detectImportSource({
    text: params.rawText,
    html: params.html,
    fileName: params.fileName,
    mimeType: params.mimeType,
    url: params.url,
  });
  const sourceType: NoteSourceType =
    detection.sourceType === 'unsupported' ? 'txt' : detection.sourceType;
  const level: NoteProcessingLevel = params.processingLevel || 'smart-clean';
  const warnings: string[] = [];

  if (detection.unsupportedReason) {
    warnings.push(detection.unsupportedReason);
  }

  const cleanReport =
    level === 'raw'
      ? { text: params.rawText.trim(), changes: [], changed: false }
      : applySmartClean(params.rawText);

  const effectiveText = cleanReport.text || params.rawText.trim();

  let note: StructuredNoteData;
  if (level === 'smart-structure') {
    note = applySmartStructure(effectiveText, { enableSmartHighlights: false });
  } else {
    const { note: parsed } = parseTextIntoStructuredNote(effectiveText, {
      preset: 'compact',
      strictHeadings: true,
      colorCodeParts: false,
      detectFlowDiagrams: false,
      extractKeyTerms: false,
      autoTables: true,
      splitDenseParagraphs: false,
    });
    note = {
      ...parsed,
      schemaVersion: NOTE_SCHEMA_VERSION,
      processingLevel: level,
      updatedAt: new Date().toISOString(),
    };
    note.blocks = structuredNoteToBlocks(note);
  }

  if (params.html?.trim()) {
    note.originalHtml = params.html;
  }

  const sourceMeta: NoteSourceMeta = {
    sourceType,
    sourceLabel: params.fileName || params.url || detection.label,
    ...(params.url ? { sourceUrl: params.url } : {}),
    ...(params.fileName ? { fileName: params.fileName } : {}),
    ...(params.mimeType ? { mimeType: params.mimeType } : {}),
    ...(params.pageCount ? { pageCount: params.pageCount } : {}),
    importedAt: new Date().toISOString(),
    detectedConfidence: detection.confidence,
  };
  note.sourceMeta = sourceMeta;

  const firstHeading =
    note.sections.find((s) => s.heading.trim() && s.heading.trim().toLowerCase() !== 'notes')
      ?.heading || '';
  const suggestedTitle =
    firstHeading ||
    (params.fileName ? params.fileName.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim() : '') ||
    'Imported Note';

  const flashcards = extractFlashcardsFromText(params.rawText);
  const timelineEvents = extractTimelineEventsFromNote(note);

  return {
    sourceType,
    sourceLabel: detection.label,
    confidence: detection.confidence,
    suggestedTitle: suggestedTitle.slice(0, 90),
    note,
    cleanReport,
    processingLevel: level,
    rawText: params.rawText,
    warnings,
    detectedOutputs: {
      flashcards,
      timelineCount: timelineEvents.length,
      hasMcq: detection.detectedOutputs.hasMcq,
    },
  };
}

export function mergeNotesForAppend(
  existing: StructuredNoteData,
  incoming: StructuredNoteData
): StructuredNoteData {
  const existingSections = existing.sections || [];
  const incomingSections = (incoming.sections || []).map((sec) => ({
    ...sec,
    id: makeNoteId('sec'),
    points: [...sec.points],
  }));
  const existingTermSet = new Set(
    (existing.keyTerms || []).map((k) => k.term.trim().toLowerCase())
  );
  const mergedTerms = [
    ...(existing.keyTerms || []),
    ...(incoming.keyTerms || []).filter((k) => !existingTermSet.has(k.term.trim().toLowerCase())),
  ];

  const merged: StructuredNoteData = {
    ...existing,
    summary: existing.summary || incoming.summary,
    sections: [...existingSections, ...incomingSections],
    keyTerms: mergedTerms,
    examTip: existing.examTip || incoming.examTip,
    workedExample: existing.workedExample || incoming.workedExample,
    schemaVersion: NOTE_SCHEMA_VERSION,
    ...(incoming.sourceMeta ? { sourceMeta: incoming.sourceMeta } : {}),
    updatedAt: new Date().toISOString(),
  };
  merged.blocks = structuredNoteToBlocks(merged);
  return merged;
}
