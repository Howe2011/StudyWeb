import { ChangeEvent, ClipboardEvent, DragEvent, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookMarked,
  BookOpen,
  Calendar,
  Check,
  ClipboardPaste,
  ExternalLink,
  FileText,
  Layers,
  Lightbulb,
  Plus,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import { makeId } from '../lib/workspaceStore';
import {
  KeyTermPair,
  NoteAccentColor,
  NotePartRole,
  NoteSectionBlock,
  StructuredNoteData,
  StudyFlashcard,
  StudyTopic,
  TimelineEventItem,
  WorkspaceData,
} from '../types';

interface NotebookLmImportModalProps {
  open: boolean;
  onClose: () => void;
  workspace: WorkspaceData;
  defaultSubjectId: string;
  activeTopic?: StudyTopic | null;
  onUpdateWorkspace: (updater: (prev: WorkspaceData) => WorkspaceData) => void;
  onImported: (subjectId: string, topicId: string, createdFlashcards: number) => void;
}

interface ParsedNotebookLmResult {
  title: string;
  summary: string;
  sections: NoteSectionBlock[];
  keyTerms: KeyTermPair[];
  examTip: string;
  workedExample: string;
  timelineEvents: TimelineEventItem[];
  qaPairs: Array<{ q: string; a: string }>;
  detectedKind: 'Study Guide' | 'Briefing Doc' | 'FAQ' | 'Timeline' | 'Notes';
}

const ROLE_STYLES: Record<
  NotePartRole,
  { color: NoteAccentColor; label: string; border: string; bg: string; dot: string }
> = {
  core: {
    color: 'blue',
    label: 'Core',
    border: 'border-l-blue-500',
    bg: 'bg-blue-500/[0.05]',
    dot: 'bg-blue-500',
  },
  process: {
    color: 'green',
    label: 'Process',
    border: 'border-l-emerald-500',
    bg: 'bg-emerald-500/[0.05]',
    dot: 'bg-emerald-500',
  },
  compare: {
    color: 'purple',
    label: 'Compare',
    border: 'border-l-purple-500',
    bg: 'bg-purple-500/[0.05]',
    dot: 'bg-purple-500',
  },
  example: {
    color: 'amber',
    label: 'Example',
    border: 'border-l-amber-500',
    bg: 'bg-amber-500/[0.05]',
    dot: 'bg-amber-500',
  },
  risk: {
    color: 'rose',
    label: 'Watch Out',
    border: 'border-l-rose-500',
    bg: 'bg-rose-500/[0.05]',
    dot: 'bg-rose-500',
  },
};

function stripCitations(text: string, enabled: boolean): string {
  if (!enabled) return text;
  return text
    // Inline bracket citations like [1], [2, 3], [1-4], [1–3, 7]
    .replace(/\s*\[\s*\d+(?:\s*[-–,]\s*\d+)*\s*\]/g, '')
    // Superscript Unicode numbers left by copy-paste
    .replace(/[¹²³⁴⁵⁶⁷⁸⁹⁰]+(?:\s*[,–-]\s*[¹²³⁴⁵⁶⁷⁸⁹⁰]+)*/g, '')
    // Clean duplicate spaces before punctuation
    .replace(/\s+([.,;:!?])/g, '$1')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

function classifySectionRole(heading: string, index: number): {
  partRole: NotePartRole;
  accentColor: NoteAccentColor;
} {
  const h = heading.toLowerCase();
  if (
    /\b(step|steps|process|mechanism|stage|stages|pathway|cycle|how to|how it works|method|procedure|synthesis|sequence|chronolog|timeline|cause|effect)\b/.test(
      h
    )
  ) {
    return { partRole: 'process', accentColor: 'green' };
  }
  if (
    /\b(compar|contrast|versus|\bvs\b|difference|similarit|pros|cons|advantage|disadvantage|evaluation|debate|perspective|table|types of|categories)\b/.test(
      h
    )
  ) {
    return { partRole: 'compare', accentColor: 'purple' };
  }
  if (
    /\b(example|case study|application|evidence|quote|practice|essay|question|quiz|faq|scenario|worked|experiment|study)\b/.test(
      h
    )
  ) {
    return { partRole: 'example', accentColor: 'amber' };
  }
  if (
    /\b(mistake|pitfall|caution|warning|limit|limitation|weakness|challenge|risk|exception|common error|misconception|exam tip|critique|problem|threat)\b/.test(
      h
    )
  ) {
    return { partRole: 'risk', accentColor: 'rose' };
  }
  if (
    /\b(overview|summary|introduction|core|key|theme|concept|principle|definition|fundamental|main|argument|thesis|takeaway)\b/.test(
      h
    )
  ) {
    return { partRole: 'core', accentColor: 'blue' };
  }
  const cycle: NotePartRole[] = ['core', 'process', 'compare', 'example', 'risk'];
  const role = cycle[index % cycle.length];
  return { partRole: role, accentColor: ROLE_STYLES[role].color };
}

/**
 * Convert NotebookLM rich HTML (copied from NotebookLM Studio / Notes / Chat)
 * into clean Markdown preserving headings, bold terms, nested bullets, and tables.
 */
function htmlToCleanMarkdown(html: string, removeCitations: boolean): string {
  if (typeof window === 'undefined' || !html.trim()) return '';
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, 'text/html');

  // Remove NotebookLM citation chips / buttons / superscripts / icons
  if (removeCitations) {
    doc
      .querySelectorAll(
        'sup, button, [aria-label*="citation" i], [class*="citation" i], [data-citation], svg, style, script'
      )
      .forEach((el) => {
        const txt = (el.textContent || '').trim();
        if (
          el.tagName === 'SVG' ||
          el.tagName === 'STYLE' ||
          el.tagName === 'SCRIPT' ||
          /^[\[\(]?\d+(?:\s*[-–,]\s*\d+)*[\]\)]?$/.test(txt) ||
          el.tagName === 'SUP'
        ) {
          el.remove();
        }
      });
  } else {
    doc.querySelectorAll('svg, style, script').forEach((el) => el.remove());
  }

  const inlineText = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) {
      return (node.textContent || '').replace(/\u00a0/g, ' ');
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return '';
    const el = node as HTMLElement;
    const tag = el.tagName.toLowerCase();
    if (tag === 'br') return '\n';
    const inner = Array.from(el.childNodes).map(inlineText).join('');
    if (!inner.trim()) return inner;
    if (tag === 'strong' || tag === 'b') {
      const trimmed = inner.trim();
      return trimmed.startsWith('**') ? inner : `**${trimmed}**`;
    }
    if (tag === 'em' || tag === 'i') {
      return inner.trim();
    }
    if (tag === 'code') {
      return `\`${inner.trim()}\``;
    }
    return inner;
  };

  const lines: string[] = [];

  const walk = (node: Node, listDepth = 0) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const t = (node.textContent || '').replace(/\u00a0/g, ' ').trim();
      if (t) lines.push(t);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as HTMLElement;
    const tag = el.tagName.toLowerCase();

    if (/^h[1-6]$/.test(tag)) {
      const level = Math.min(3, Number(tag[1]));
      const text = inlineText(el).replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();
      if (text) {
        lines.push('');
        lines.push(`${'#'.repeat(level)} ${text}`);
      }
      return;
    }

    if (tag === 'p' || tag === 'blockquote') {
      const text = inlineText(el).replace(/[ \t]+/g, ' ').trim();
      if (text) {
        lines.push(text);
        lines.push('');
      }
      return;
    }

    if (tag === 'ul' || tag === 'ol') {
      let itemNum = 1;
      for (const child of Array.from(el.children)) {
        if (child.tagName.toLowerCase() !== 'li') {
          walk(child, listDepth);
          continue;
        }
        const nestedLists: Element[] = [];
        const textParts: string[] = [];
        for (const liChild of Array.from(child.childNodes)) {
          if (
            liChild.nodeType === Node.ELEMENT_NODE &&
            ['ul', 'ol'].includes((liChild as HTMLElement).tagName.toLowerCase())
          ) {
            nestedLists.push(liChild as Element);
          } else {
            textParts.push(inlineText(liChild));
          }
        }
        const combined = textParts.join('').replace(/\s+/g, ' ').trim();
        const indent = '  '.repeat(listDepth);
        if (combined) {
          lines.push(tag === 'ol' ? `${indent}${itemNum}. ${combined}` : `${indent}- ${combined}`);
          itemNum++;
        }
        for (const nl of nestedLists) {
          walk(nl, listDepth + 1);
        }
      }
      if (listDepth === 0) lines.push('');
      return;
    }

    if (tag === 'dl') {
      let curTerm = '';
      for (const child of Array.from(el.children)) {
        const ctag = child.tagName.toLowerCase();
        const t = inlineText(child).replace(/\s+/g, ' ').trim();
        if (ctag === 'dt') {
          curTerm = t.replace(/\*\*/g, '');
        } else if (ctag === 'dd' && curTerm) {
          lines.push(`- **${curTerm}**: ${t}`);
          curTerm = '';
        }
      }
      lines.push('');
      return;
    }

    if (tag === 'table') {
      const rows = Array.from(el.querySelectorAll('tr'));
      const headers = rows[0]
        ? Array.from(rows[0].querySelectorAll('th,td')).map((c) =>
            (c.textContent || '').replace(/\s+/g, ' ').trim()
          )
        : [];
      for (let r = headers.length ? 1 : 0; r < rows.length; r++) {
        const cells = Array.from(rows[r].querySelectorAll('th,td')).map((c) =>
          (c.textContent || '').replace(/\s+/g, ' ').trim()
        );
        if (cells.filter(Boolean).length === 0) continue;
        if (cells.length === 2 && cells[0] && cells[1]) {
          lines.push(`- **${cells[0]}**: ${cells[1]}`);
        } else if (headers.length === cells.length) {
          const pairs = cells
            .map((val, i) => (i === 0 ? `**${val}**` : val ? `${headers[i]}: ${val}` : ''))
            .filter(Boolean);
          lines.push(`- ${pairs.join(' · ')}`);
        } else {
          lines.push(`- ${cells.filter(Boolean).join(' — ')}`);
        }
      }
      lines.push('');
      return;
    }

    if (tag === 'hr') {
      lines.push('');
      return;
    }

    for (const child of Array.from(el.childNodes)) {
      walk(child, listDepth);
    }
  };

  walk(doc.body);
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

function tryExtractTermDefinition(line: string): { term: string; definition: string } | null {
  const clean = line.replace(/^[-*•]\s+/, '').replace(/^\d+[.)]\s+/, '').trim();
  // **Term**: Definition  OR  **Term:** Definition  OR  **Term** — Definition
  const boldMatch = clean.match(/^\*\*([^*]{2,64}?)(?::)?\*\*\s*(?::|—|–|-)\s+(.{6,})$/);
  if (boldMatch) {
    const term = boldMatch[1].replace(/:+$/, '').trim();
    const def = boldMatch[2].trim();
    if (term && def && term.split(/\s+/).length <= 8) {
      return { term, definition: def };
    }
  }
  // Plain "Term: Definition" inside a Glossary / Key Terms section
  const plainMatch = clean.match(/^([A-Za-z0-9][^:–—]{1,56}?)\s*(?::|—|–)\s+(.{8,})$/);
  if (plainMatch) {
    const term = plainMatch[1].replace(/\*\*/g, '').trim();
    const def = plainMatch[2].trim();
    if (
      term &&
      def &&
      term.split(/\s+/).length <= 7 &&
      !/^(q|a|question|answer|note|tip|example|step\s+\d+)$/i.test(term)
    ) {
      return { term, definition: def };
    }
  }
  return null;
}

function tryExtractTimelineLine(line: string): { date: string; title: string; detail: string } | null {
  const clean = line
    .replace(/^[-*•]\s+/, '')
    .replace(/^\d+[.)]\s+/, '')
    .replace(/\*\*/g, '')
    .trim();
  const match = clean.match(
    /^((?:c\.\s*)?(?:(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.?\s+(?:\d{1,2},?\s+)?)?\d{3,4}(?:\s*(?:BCE|BC|CE|AD))?(?:\s*[-–]\s*(?:\d{2,4}|present))?)\s*(?::|—|–|-)\s+(.{6,})$/i
  );
  if (!match) return null;
  const date = match[1].trim();
  const rest = match[2].trim();
  const dotIdx = rest.indexOf('. ');
  if (dotIdx > 6 && dotIdx < 80) {
    return { date, title: rest.slice(0, dotIdx).trim(), detail: rest.slice(dotIdx + 2).trim() };
  }
  return { date, title: rest, detail: '' };
}

function parseNotebookLmContent(
  rawText: string,
  rawHtml: string,
  removeCitations: boolean,
  autoColorRoles: boolean
): ParsedNotebookLmResult {
  const source =
    rawHtml.trim().length > 0 && rawText.trim().length > 0
      ? htmlToCleanMarkdown(rawHtml, removeCitations) || rawText
      : rawText;

  const lines = source
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => stripCitations(l, removeCitations));

  let title = '';
  const introParagraphs: string[] = [];
  const rawSections: Array<{ heading: string; lines: string[] }> = [];
  let currentSection: { heading: string; lines: string[] } | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || /^[-_*]{3,}$/.test(line)) continue;

    // Markdown heading (#, ##, ###)
    const hMatch = line.match(/^(#{1,4})\s+(.+)$/);
    if (hMatch) {
      const level = hMatch[1].length;
      const hText = hMatch[2].replace(/\*\*/g, '').replace(/:+$/, '').trim();
      if (!hText) continue;
      if (!title && level === 1 && rawSections.length === 0 && introParagraphs.length === 0) {
        title = hText;
        continue;
      }
      if (!title && rawSections.length === 0 && introParagraphs.length === 0 && hText.length <= 90) {
        title = hText;
        continue;
      }
      currentSection = { heading: hText, lines: [] };
      rawSections.push(currentSection);
      continue;
    }

    // Standalone bold line acting as heading (common when pasting plain Markdown from NotebookLM)
    const boldHeadingMatch = line.match(/^\*\*([^*]{3,85})\*\*:?$/);
    if (boldHeadingMatch && !line.startsWith('- ') && !line.startsWith('* ')) {
      const hText = boldHeadingMatch[1].replace(/:+$/, '').trim();
      if (!title && rawSections.length === 0 && introParagraphs.length === 0) {
        title = hText;
      } else {
        currentSection = { heading: hText, lines: [] };
        rawSections.push(currentSection);
      }
      continue;
    }

    // First short title-like line if followed by blank line or heading
    if (
      !title &&
      !currentSection &&
      introParagraphs.length === 0 &&
      line.length <= 80 &&
      !/^[-*•\d]/.test(line) &&
      !line.endsWith('.') &&
      (i + 1 >= lines.length || !lines[i + 1].trim() || /^#/.test(lines[i + 1].trim()))
    ) {
      title = line.replace(/\*\*/g, '').replace(/:+$/, '').trim();
      continue;
    }

    if (currentSection) {
      currentSection.lines.push(line);
    } else {
      introParagraphs.push(line.replace(/^[-*•]\s+/, '').trim());
    }
  }

  // Classify detected NotebookLM document kind
  const allHeadingsJoined = rawSections.map((s) => s.heading.toLowerCase()).join(' | ');
  let detectedKind: ParsedNotebookLmResult['detectedKind'] = 'Notes';
  if (/glossary|key terms|answer key|short[- ]answer|essay question/.test(allHeadingsJoined)) {
    detectedKind = 'Study Guide';
  } else if (/executive summary|briefing|main themes|key takeaway/.test(allHeadingsJoined)) {
    detectedKind = 'Briefing Doc';
  } else if (/frequently asked|\bfaq\b/.test(allHeadingsJoined)) {
    detectedKind = 'FAQ';
  } else if (/timeline|chronolog|cast of characters/.test(allHeadingsJoined)) {
    detectedKind = 'Timeline';
  }

  let summary = introParagraphs.slice(0, 3).join(' ').replace(/\*\*/g, '').trim();
  const sections: NoteSectionBlock[] = [];
  const keyTerms: KeyTermPair[] = [];
  const seenTerms = new Set<string>();
  const timelineEvents: TimelineEventItem[] = [];
  const qaPairs: Array<{ q: string; a: string }> = [];
  const quizQuestions: string[] = [];
  const quizAnswers: string[] = [];
  const examTips: string[] = [];
  const workedExamples: string[] = [];

  for (const sec of rawSections) {
    const hLow = sec.heading.toLowerCase();

    // Executive Summary / Overview -> becomes summary if summary is empty
    if (
      !summary &&
      /^(executive\s+summary|summary|overview|introduction|briefing\s+summary|abstract)$/i.test(
        sec.heading.trim()
      )
    ) {
      const joined = sec.lines
        .map((l) => l.replace(/^[-*•]\s+/, '').replace(/\*\*/g, '').trim())
        .filter(Boolean)
        .join(' ');
      if (joined.length <= 650) {
        summary = joined;
        continue;
      }
    }

    // Glossary / Key Terms section -> keyTerms cards
    if (/\b(glossary|key\s*terms|vocabulary|definitions|terminology)\b/.test(hLow)) {
      const leftover: string[] = [];
      for (const l of sec.lines) {
        const pair = tryExtractTermDefinition(l);
        if (pair) {
          const k = pair.term.toLowerCase();
          if (!seenTerms.has(k)) {
            seenTerms.add(k);
            keyTerms.push({ id: makeId('kt'), term: pair.term, definition: pair.definition });
          }
        } else {
          const clean = l.replace(/^[-*•]\s+/, '').trim();
          if (clean) leftover.push(clean);
        }
      }
      if (leftover.length > 0) {
        const role = autoColorRoles
          ? classifySectionRole(sec.heading, sections.length)
          : { partRole: 'core' as NotePartRole, accentColor: 'default' as NoteAccentColor };
        sections.push({
          id: makeId('sec'),
          heading: sec.heading,
          points: leftover,
          ...role,
        });
      }
      continue;
    }

    // Timeline / Chronology section -> timelineEvents + keep readable bullets if few
    if (/\b(timeline|chronolog|key\s*dates)\b/.test(hLow)) {
      const unmatched: string[] = [];
      for (const l of sec.lines) {
        const ev = tryExtractTimelineLine(l);
        if (ev) {
          timelineEvents.push({
            id: makeId('tl'),
            date: ev.date,
            title: ev.title,
            detail: ev.detail,
          });
        } else {
          const clean = l.replace(/^[-*•]\s+/, '').trim();
          if (clean) unmatched.push(clean);
        }
      }
      if (unmatched.length > 0) {
        sections.push({
          id: makeId('sec'),
          heading: sec.heading,
          points: unmatched,
          partRole: 'process',
          accentColor: autoColorRoles ? 'green' : 'default',
        });
      }
      continue;
    }

    // Exam tip / Key takeaway callout
    if (/^(exam\s*tips?|study\s*tips?|remember|key\s*takeaway)$/i.test(sec.heading.trim())) {
      examTips.push(
        ...sec.lines.map((l) => l.replace(/^[-*•]\s+/, '').replace(/\*\*/g, '').trim()).filter(Boolean)
      );
      continue;
    }

    // NotebookLM Study Guide "Quiz" / "Short-Answer Questions"
    if (/\b(short[- ]answer|quiz\s*questions|practice\s*questions|review\s*questions)\b/.test(hLow) && !/answer\s*key/.test(hLow)) {
      const cleanedPoints: string[] = [];
      for (const l of sec.lines) {
        const c = l.replace(/^[-*•]\s+/, '').replace(/^\d+[.)]\s+/, '').trim();
        if (!c) continue;
        quizQuestions.push(c.replace(/\*\*/g, ''));
        cleanedPoints.push(c);
      }
      if (cleanedPoints.length) {
        sections.push({
          id: makeId('sec'),
          heading: sec.heading,
          points: cleanedPoints,
          partRole: 'example',
          accentColor: autoColorRoles ? 'amber' : 'default',
        });
      }
      continue;
    }

    // NotebookLM Study Guide "Answer Key" -> pair with quizQuestions for flashcards!
    if (/\b(answer\s*key|quiz\s*answers|solutions)\b/.test(hLow)) {
      for (const l of sec.lines) {
        const c = l.replace(/^[-*•]\s+/, '').replace(/^\d+[.)]\s+/, '').replace(/\*\*/g, '').trim();
        if (c) quizAnswers.push(c);
      }
      if (quizAnswers.length && quizQuestions.length) {
        const sampleLines = quizQuestions
          .slice(0, 3)
          .map((q, idx) => (quizAnswers[idx] ? `Q: ${q}\nA: ${quizAnswers[idx]}` : ''))
          .filter(Boolean);
        if (sampleLines.length) workedExamples.push(sampleLines.join('\n\n'));
      }
      continue;
    }

    // FAQ Q&A extraction inside regular or FAQ sections
    const points: string[] = [];
    for (let li = 0; li < sec.lines.length; li++) {
      const rawLine = sec.lines[li];
      const clean = rawLine.replace(/^[-*•]\s+/, '').replace(/^\d+[.)]\s+/, '').trim();
      if (!clean) continue;

      // Q: ... / A: ... inline pair
      const qPrefix = clean.match(/^(?:\*\*)?Q(?:\d+)?:\s*(.+?)(?:\*\*)?$/i);
      if (qPrefix && sec.lines[li + 1]) {
        const nextClean = sec.lines[li + 1]
          .replace(/^[-*•]\s+/, '')
          .replace(/^(?:\*\*)?A(?:\d+)?:\s*/i, '')
          .replace(/\*\*/g, '')
          .trim();
        if (nextClean) {
          qaPairs.push({ q: qPrefix[1].replace(/\*\*/g, '').trim(), a: nextClean });
          points.push(`**${qPrefix[1].replace(/\*\*/g, '').trim()}** — ${nextClean}`);
          li++;
          continue;
        }
      }

      // Bold question heading ending in '?' followed by answer line
      if (
        (/\bfaq\b|frequently asked/.test(hLow) || clean.startsWith('**')) &&
        /\?\*{0,2}$/.test(clean) &&
        sec.lines[li + 1] &&
        !/\?\*{0,2}$/.test(sec.lines[li + 1])
      ) {
        const qText = clean.replace(/\*\*/g, '').trim();
        const aText = sec.lines[li + 1].replace(/^[-*•]\s+/, '').replace(/\*\*/g, '').trim();
        if (qText.length >= 8 && aText.length >= 6) {
          qaPairs.push({ q: qText, a: aText });
          points.push(`**${qText}** — ${aText}`);
          li++;
          continue;
        }
      }

      // Pull bold inline definitions into Key Terms automatically if compact
      if (clean.startsWith('**') && keyTerms.length < 18) {
        const boldDef = clean.match(/^\*\*([^*]{2,48}?)(?::)?\*\*\s*(?::|—|–)\s+(.{10,240})$/);
        if (boldDef && boldDef[1].split(/\s+/).length <= 5) {
          const term = boldDef[1].replace(/:+$/, '').trim();
          const def = boldDef[2].replace(/\*\*/g, '').trim();
          const k = term.toLowerCase();
          if (!seenTerms.has(k) && !term.endsWith('?')) {
            seenTerms.add(k);
            keyTerms.push({ id: makeId('kt'), term, definition: def });
          }
        }
      }

      points.push(clean);
    }

    if (points.length > 0) {
      const role = autoColorRoles
        ? classifySectionRole(sec.heading, sections.length)
        : { partRole: 'core' as NotePartRole, accentColor: 'default' as NoteAccentColor };
      sections.push({
        id: makeId('sec'),
        heading: sec.heading,
        points,
        ...role,
      });
    }
  }

  // Pair up Study Guide Quiz + Answer Key items
  const pairCount = Math.min(quizQuestions.length, quizAnswers.length);
  for (let i = 0; i < pairCount; i++) {
    qaPairs.push({ q: quizQuestions[i], a: quizAnswers[i] });
  }

  // If no headings were present at all, turn paragraphs into a clean Core section
  if (sections.length === 0 && introParagraphs.length > 0) {
    summary = introParagraphs[0].replace(/\*\*/g, '').trim();
    if (introParagraphs.length > 1) {
      sections.push({
        id: makeId('sec'),
        heading: 'Key Notes',
        points: introParagraphs.slice(1),
        partRole: 'core',
        accentColor: autoColorRoles ? 'blue' : 'default',
      });
    }
  }

  // Fallback title
  if (!title) {
    title =
      sections[0]?.heading ||
      (summary ? summary.split(/[.!?]/)[0].slice(0, 54).trim() : '') ||
      'NotebookLM Study Notes';
  }

  return {
    title,
    summary,
    sections,
    keyTerms,
    examTip: examTips.join(' ').trim(),
    workedExample: workedExamples.join('\n\n').trim(),
    timelineEvents,
    qaPairs,
    detectedKind,
  };
}

function renderInlineBoldPreview(text: string) {
  const parts = text.split(/(\*\*[^*]+\*\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={idx} className="font-semibold text-[var(--ink)]">
          {part.slice(2, -2)}
        </strong>
      );
    }
    return <span key={idx}>{part}</span>;
  });
}

const SAMPLE_NOTEBOOKLM = `# Cellular Respiration Study Guide

A concise overview of how cells convert glucose into usable ATP across glycolysis, the Krebs cycle, and oxidative phosphorylation [1, 2].

## Key Stages & Process
- **Glycolysis**: Occurs in the cytoplasm; splits 1 glucose (6C) into 2 pyruvate (3C), yielding 2 net ATP and 2 NADH [1].
- **Link Reaction & Krebs Cycle**: Occurs in the mitochondrial matrix; oxidises pyruvate to CO₂ while producing NADH and FADH₂ [2].
- **Oxidative Phosphorylation**: Inner mitochondrial membrane; electron transport chain drives ATP synthase via chemiosmosis, yielding ~32 ATP [3].

## Aerobic vs Anaerobic Respiration
- **Aerobic**: Requires oxygen as the final electron acceptor; produces ~36–38 ATP per glucose with CO₂ and H₂O as waste [1].
- **Anaerobic**: No oxygen needed; yields only 2 ATP per glucose and produces lactate (animals) or ethanol + CO₂ (yeast) [4].

## Common Mistakes to Avoid
- Confusing the site of glycolysis (cytoplasm) with the Krebs cycle (mitochondrial matrix) [2].
- Forgetting that oxygen's exact role is acting as the final electron acceptor at the end of the electron transport chain [3].

## Glossary of Key Terms
- **Chemiosmosis**: Movement of protons down an electrochemical gradient across a membrane through ATP synthase to generate ATP [3].
- **NADH**: Reduced coenzyme that carries high-energy electrons to the electron transport chain [1].
- **Cristae**: Folded projections of the inner mitochondrial membrane that increase surface area for ATP synthesis [2].

## Short-Answer Quiz
1. Where in the cell does glycolysis take place?
2. What is the role of oxygen in aerobic respiration?

## Answer Key
1. In the cytoplasm (cytosol), outside the mitochondria.
2. It acts as the final electron acceptor at the end of the electron transport chain, combining with protons to form water.`;

export function NotebookLmImportModal({
  open,
  onClose,
  workspace,
  defaultSubjectId,
  activeTopic,
  onUpdateWorkspace,
  onImported,
}: NotebookLmImportModalProps) {
  const [rawText, setRawText] = useState('');
  const [rawHtml, setRawHtml] = useState('');
  const [topicTitleOverride, setTopicTitleOverride] = useState('');
  const [targetSubjectId, setTargetSubjectId] = useState<string>(
    defaultSubjectId || workspace.subjects[0]?.id || '__NEW__'
  );
  const [newSubjectName, setNewSubjectName] = useState('');
  const [saveMode, setSaveMode] = useState<'new' | 'append'>('new');
  const [stripCite, setStripCite] = useState(true);
  const [autoColorRoles, setAutoColorRoles] = useState(true);
  const [alsoCreateFlashcards, setAlsoCreateFlashcards] = useState(true);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [mobilePane, setMobilePane] = useState<'input' | 'preview'>('input');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const resolvedSubjectId = useMemo(() => {
    if (targetSubjectId === '__NEW__') return '__NEW__';
    if (workspace.subjects.some((s) => s.id === targetSubjectId)) return targetSubjectId;
    return defaultSubjectId || workspace.subjects[0]?.id || '__NEW__';
  }, [targetSubjectId, workspace.subjects, defaultSubjectId]);

  const parsed = useMemo(() => {
    if (!rawText.trim() && !rawHtml.trim()) return null;
    return parseNotebookLmContent(rawText, rawHtml, stripCite, autoColorRoles);
  }, [rawText, rawHtml, stripCite, autoColorRoles]);

  const effectiveTitle = (topicTitleOverride.trim() || parsed?.title || '').trim();

  const potentialFlashcardCount = useMemo(() => {
    if (!parsed) return 0;
    const seen = new Set<string>();
    let count = 0;
    for (const kt of parsed.keyTerms) {
      const k = kt.term.toLowerCase();
      if (!seen.has(k)) {
        seen.add(k);
        count++;
      }
    }
    for (const qa of parsed.qaPairs) {
      const k = qa.q.toLowerCase();
      if (!seen.has(k)) {
        seen.add(k);
        count++;
      }
    }
    return count;
  }, [parsed]);

  if (!open) return null;

  const handlePaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const html = e.clipboardData?.getData('text/html') || '';
    const plain = e.clipboardData?.getData('text/plain') || '';
    if (html && html.includes('<')) {
      e.preventDefault();
      setRawHtml(html);
      setRawText(plain || html.replace(/<[^>]+>/g, ' '));
      setTopicTitleOverride('');
    }
  };

  const handleFileLoad = async (file: File) => {
    const text = await file.text();
    const isHtml = /\.html?$/i.test(file.name) || text.trim().startsWith('<!DOCTYPE') || text.trim().startsWith('<html');
    if (isHtml) {
      setRawHtml(text);
      setRawText(text.replace(/<[^>]+>/g, ' ').trim());
    } else {
      setRawHtml('');
      setRawText(text);
    }
    const baseName = file.name.replace(/\.(md|markdown|txt|html?)$/i, '').replace(/[_-]+/g, ' ').trim();
    if (baseName) setTopicTitleOverride(baseName);
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) void handleFileLoad(file);
    e.target.value = '';
  };

  const handleFileDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDraggingFile(false);
    const file = e.dataTransfer.files?.[0];
    if (file) void handleFileLoad(file);
  };

  const handlePasteFromClipboardBtn = async () => {
    try {
      if (navigator.clipboard && 'read' in navigator.clipboard) {
        const items = await navigator.clipboard.read();
        for (const item of items) {
          let html = '';
          let plain = '';
          if (item.types.includes('text/html')) {
            const blob = await item.getType('text/html');
            html = await blob.text();
          }
          if (item.types.includes('text/plain')) {
            const blob = await item.getType('text/plain');
            plain = await blob.text();
          }
          if (html || plain) {
            setRawHtml(html);
            setRawText(plain || html.replace(/<[^>]+>/g, ' '));
            setTopicTitleOverride('');
            return;
          }
        }
      }
      const txt = await navigator.clipboard.readText();
      if (txt) {
        setRawHtml('');
        setRawText(txt);
        setTopicTitleOverride('');
      }
    } catch {
      // Clipboard permission may be restricted inside iframe; user can paste directly with Ctrl/Cmd+V
    }
  };

  const handleSave = () => {
    if (!parsed) return;
    const nowIso = new Date().toISOString();
    const nowTs = Date.now();
    const noteTitle = effectiveTitle || 'NotebookLM Study Notes';

    // Pre-compute deterministic IDs before React queues state updater
    let finalSubjectId = resolvedSubjectId;
    let createSubjPayload: WorkspaceData['subjects'][number] | null = null;
    if (finalSubjectId === '__NEW__' || !workspace.subjects.some((s) => s.id === finalSubjectId)) {
      const name = newSubjectName.trim() || 'NotebookLM Notes';
      const existingByName = workspace.subjects.find(
        (s) => s.name.trim().toLowerCase() === name.toLowerCase()
      );
      if (existingByName) {
        finalSubjectId = existingByName.id;
      } else {
        const palette = ['#2563eb', '#16a34a', '#9333ea', '#d97706', '#e11d48', '#0891b2'];
        const newSubId = makeId('sub');
        createSubjPayload = {
          id: newSubId,
          name,
          examBoard: '',
          color: palette[workspace.subjects.length % palette.length],
          examDate: '',
          weight: 2 as const,
          hasTimeline: parsed.timelineEvents.length > 0,
          createdAt: nowIso,
        };
        finalSubjectId = newSubId;
      }
    }

    const canAppend =
      saveMode === 'append' &&
      Boolean(activeTopic) &&
      !activeTopic?.taskOnly &&
      workspace.topics.some((t) => t.id === activeTopic!.id && !t.taskOnly);
    if (canAppend && activeTopic) {
      finalSubjectId = activeTopic.subjectId;
    }
    const finalTopicId = canAppend && activeTopic ? activeTopic.id : makeId('top');
    const createdFlashcards =
      alsoCreateFlashcards && potentialFlashcardCount > 0 ? potentialFlashcardCount : 0;

    onUpdateWorkspace((prev) => {
      const nextSubjects = [...prev.subjects];
      let subjIdInPrev = finalSubjectId;
      if (createSubjPayload) {
        const existingByName = nextSubjects.find(
          (s) => s.name.trim().toLowerCase() === createSubjPayload!.name.toLowerCase()
        );
        if (existingByName) {
          subjIdInPrev = existingByName.id;
        } else if (!nextSubjects.some((s) => s.id === createSubjPayload!.id)) {
          nextSubjects.push(createSubjPayload);
        }
      }

      const nextTopics = [...prev.topics];

      if (canAppend && activeTopic && nextTopics.some((t) => t.id === activeTopic.id)) {
        const idx = nextTopics.findIndex((t) => t.id === activeTopic.id);
        const existing = nextTopics[idx];
        subjIdInPrev = existing.subjectId;
        const existingTermKeys = new Set(
          existing.notes.keyTerms.map((k) => k.term.trim().toLowerCase())
        );
        const mergedTerms = [
          ...existing.notes.keyTerms,
          ...parsed.keyTerms.filter((k) => !existingTermKeys.has(k.term.trim().toLowerCase())),
        ];
        nextTopics[idx] = {
          ...existing,
          taskOnly: false,
          notes: {
            ...existing.notes,
            summary: existing.notes.summary
              ? parsed.summary
                ? `${existing.notes.summary}\n\n${parsed.summary}`
                : existing.notes.summary
              : parsed.summary,
            sections: [...existing.notes.sections, ...parsed.sections],
            keyTerms: mergedTerms,
            examTip: existing.notes.examTip || parsed.examTip,
            workedExample: existing.notes.workedExample
              ? parsed.workedExample
                ? `${existing.notes.workedExample}\n\n${parsed.workedExample}`
                : existing.notes.workedExample
              : parsed.workedExample,
            updatedAt: nowIso,
          },
          timelineEvents: [
            ...(existing.timelineEvents || []),
            ...parsed.timelineEvents,
          ],
        };
      } else {
        const notesData: StructuredNoteData = {
          summary: parsed.summary,
          sections: parsed.sections,
          keyTerms: parsed.keyTerms,
          examTip: parsed.examTip,
          workedExample: parsed.workedExample,
          accentColor: autoColorRoles ? 'blue' : 'default',
          updatedAt: nowIso,
        };
        const newTopic: StudyTopic = {
          id: finalTopicId,
          subjectId: subjIdInPrev,
          name: noteTitle,
          noteOnly: true,
          tags: ['NotebookLM'],
          confidence: 0,
          notes: notesData,
          ...(parsed.timelineEvents.length > 0 ? { timelineEvents: parsed.timelineEvents } : {}),
          createdAt: nowIso,
        };
        nextTopics.push(newTopic);
      }

      // Optionally generate Flashcards from Key Terms + Quiz/FAQ Q&A
      let nextFlashcards = prev.flashcards;
      if (alsoCreateFlashcards && potentialFlashcardCount > 0) {
        const deckName = canAppend && activeTopic ? activeTopic.name : noteTitle;
        const dupSet = new Set(
          prev.flashcards
            .filter((fc) => fc.subjectId === subjIdInPrev)
            .map((fc) => `${fc.q.trim().toLowerCase()}|||${fc.a.trim().toLowerCase()}`)
        );
        const added: StudyFlashcard[] = [];
        for (const kt of parsed.keyTerms) {
          const q = `Define: ${kt.term}`;
          const a = kt.definition;
          const dk = `${q.toLowerCase()}|||${a.toLowerCase()}`;
          if (dupSet.has(dk)) continue;
          dupSet.add(dk);
          added.push({
            id: makeId('fc'),
            subjectId: subjIdInPrev,
            sectionName: deckName,
            q,
            a,
            box: 1,
            dueAt: nowTs,
            flagged: false,
            createdAt: nowIso,
          });
        }
        for (const qa of parsed.qaPairs) {
          const dk = `${qa.q.trim().toLowerCase()}|||${qa.a.trim().toLowerCase()}`;
          if (dupSet.has(dk)) continue;
          dupSet.add(dk);
          added.push({
            id: makeId('fc'),
            subjectId: subjIdInPrev,
            sectionName: deckName,
            q: qa.q.trim(),
            a: qa.a.trim(),
            box: 1,
            dueAt: nowTs,
            flagged: false,
            createdAt: nowIso,
          });
        }
        if (added.length > 0) {
          nextFlashcards = [...added, ...prev.flashcards];
        }
      }

      return {
        ...prev,
        subjects: nextSubjects,
        topics: nextTopics,
        flashcards: nextFlashcards,
      };
    });

    // Reset draft and notify parent
    setRawText('');
    setRawHtml('');
    setTopicTitleOverride('');
    onImported(finalSubjectId, finalTopicId, createdFlashcards);
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-3 backdrop-blur-sm sm:p-5"
      onClick={onClose}
    >
      <div
        className="flex h-[90vh] w-full max-w-6xl flex-col overflow-hidden rounded-3xl border border-[var(--line)] bg-[var(--card)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Subtle top gradient hairline */}
        <div
          className="h-1 w-full shrink-0"
          style={{
            background:
              'linear-gradient(90deg, #3b82f6 0%, #8b5cf6 45%, #10b981 100%)',
          }}
        />

        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--line)] px-5 py-4 sm:px-6">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-[color-mix(in_srgb,var(--e3)_12%,var(--bg))] text-[var(--e3)]">
              <BookMarked className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <h2 className="font-display text-base font-bold tracking-tight text-[var(--ink)] sm:text-lg">
                Import from NotebookLM
              </h2>
              <p className="text-xs text-[var(--mute)]">
                Copy any Study Guide, Briefing Doc, FAQ, or note from NotebookLM and paste it below for automatic formatting.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <a
              href="https://notebooklm.google.com"
              target="_blank"
              rel="noopener noreferrer"
              className="sd-btn px-3 py-1.5 text-xs whitespace-nowrap"
            >
              <span>Open NotebookLM</span>
              <ExternalLink className="h-3.5 w-3.5 text-[var(--mute)]" aria-hidden="true" />
            </a>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close NotebookLM importer"
              className="cursor-pointer rounded-xl p-2 text-[var(--mute)] transition-colors hover:bg-[var(--bg)] hover:text-[var(--ink)]"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Mobile pane switcher */}
        <div className="flex items-center justify-between border-b border-[var(--line)] px-5 py-2 lg:hidden">
          <div className="sd-seg w-full">
            <button
              type="button"
              aria-pressed={mobilePane === 'input'}
              onClick={() => setMobilePane('input')}
              className="sd-seg-btn flex-1 text-xs"
            >
              1. Paste / Upload
            </button>
            <button
              type="button"
              aria-pressed={mobilePane === 'preview'}
              onClick={() => setMobilePane('preview')}
              className="sd-seg-btn flex-1 text-xs"
            >
              2. Formatted Preview {parsed ? `(${parsed.sections.length})` : ''}
            </button>
          </div>
        </div>

        {/* Body: 2-Column Split (Input | Live Visual Preview) */}
        <div className="grid min-h-0 flex-1 lg:grid-cols-[440px_1fr]">
          {/* Left: Paste & Settings */}
          <div
            className={`flex min-h-0 flex-col gap-4 overflow-y-auto border-r border-[var(--line)] bg-[var(--bg)]/45 p-5 ${
              mobilePane === 'preview' ? 'hidden lg:flex' : 'flex'
            }`}
          >
            {/* Quick Paste / Upload / Sample toolbar */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--mute)]">
                Source Content
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void handlePasteFromClipboardBtn()}
                  className="sd-btn px-2.5 py-1 text-[11px] whitespace-nowrap"
                >
                  <ClipboardPaste className="h-3 w-3 text-[var(--e3)]" aria-hidden="true" />
                  <span>Paste</span>
                </button>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="sd-btn px-2.5 py-1 text-[11px] whitespace-nowrap"
                >
                  <Upload className="h-3 w-3" aria-hidden="true" />
                  <span>File</span>
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".md,.markdown,.txt,.html,.htm"
                  onChange={handleFileChange}
                  className="hidden"
                />
                {rawText ? (
                  <button
                    type="button"
                    onClick={() => {
                      setRawText('');
                      setRawHtml('');
                      setTopicTitleOverride('');
                    }}
                    className="cursor-pointer px-1.5 py-1 text-[11px] font-medium text-[var(--mute)] hover:text-[var(--bad)]"
                  >
                    Clear
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setRawHtml('');
                      setRawText(SAMPLE_NOTEBOOKLM);
                      setTopicTitleOverride('');
                    }}
                    className="cursor-pointer px-1.5 py-1 text-[11px] font-medium text-[var(--e3)] hover:underline"
                  >
                    Try sample
                  </button>
                )}
              </div>
            </div>

            {/* Paste & Drop Area */}
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDraggingFile(true);
              }}
              onDragLeave={() => setIsDraggingFile(false)}
              onDrop={handleFileDrop}
              className={`relative flex min-h-[220px] flex-1 flex-col rounded-2xl border transition-all ${
                isDraggingFile
                  ? 'border-[var(--e3)] bg-[color-mix(in_srgb,var(--e3)_8%,var(--card))] ring-2 ring-[var(--e3)]'
                  : 'border-[var(--line)] bg-[var(--card)]'
              }`}
            >
              <textarea
                value={rawText}
                onChange={(e) => {
                  setRawText(e.target.value);
                  setRawHtml('');
                }}
                onPaste={handlePaste}
                placeholder={`1. In NotebookLM, click Copy on a Study Guide, Briefing Doc, FAQ, or note.\n2. Press Ctrl+V / ⌘V here — rich headings, bold terms, lists & tables are kept automatically.\n\nOr drag & drop a .md, .txt, or .html file.`}
                className="h-full min-h-[220px] w-full flex-1 resize-none rounded-2xl bg-transparent p-3.5 text-xs leading-relaxed text-[var(--ink)] outline-none placeholder:text-[var(--mute)]/75"
              />
              {rawHtml && (
                <div className="flex items-center justify-between border-t border-[var(--line)]/70 px-3.5 py-1.5 text-[11px] text-[var(--ok)]">
                  <span className="flex items-center gap-1.5 font-medium">
                    <Sparkles className="h-3 w-3" aria-hidden="true" />
                    Rich NotebookLM formatting captured
                  </span>
                  <button
                    type="button"
                    onClick={() => setRawHtml('')}
                    className="cursor-pointer text-[var(--mute)] hover:text-[var(--ink)]"
                  >
                    Use plain text
                  </button>
                </div>
              )}
            </div>

            {/* Destination Settings */}
            <div className="space-y-3 rounded-2xl border border-[var(--line)] bg-[var(--card)] p-4">
              {activeTopic && (
                <div className="flex items-center gap-2 text-xs">
                  <button
                    type="button"
                    onClick={() => setSaveMode('new')}
                    className={`flex-1 cursor-pointer rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                      saveMode === 'new'
                        ? 'border-[var(--ink)] bg-[var(--ink)] text-[var(--bg)]'
                        : 'border-[var(--line)] text-[var(--mute)] hover:text-[var(--ink)]'
                    }`}
                  >
                    New topic
                  </button>
                  <button
                    type="button"
                    onClick={() => setSaveMode('append')}
                    className={`flex-1 cursor-pointer truncate rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                      saveMode === 'append'
                        ? 'border-[var(--ink)] bg-[var(--ink)] text-[var(--bg)]'
                        : 'border-[var(--line)] text-[var(--mute)] hover:text-[var(--ink)]'
                    }`}
                    title={`Append into "${activeTopic.name}"`}
                  >
                    Add to current
                  </button>
                </div>
              )}

              {saveMode === 'new' ? (
                <div className="space-y-2.5">
                  <label className="block text-[11px] font-semibold text-[var(--mute)]">
                    Subject
                    <select
                      value={resolvedSubjectId}
                      onChange={(e) => setTargetSubjectId(e.target.value)}
                      className="sd-input mt-1 text-xs"
                    >
                      {workspace.subjects.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                      <option value="__NEW__">+ Create new subject…</option>
                    </select>
                  </label>

                  {resolvedSubjectId === '__NEW__' && (
                    <input
                      type="text"
                      value={newSubjectName}
                      onChange={(e) => setNewSubjectName(e.target.value)}
                      placeholder="New subject name (e.g. Biology)"
                      className="sd-input text-xs"
                    />
                  )}

                  <label className="block text-[11px] font-semibold text-[var(--mute)]">
                    Topic Title
                    <input
                      type="text"
                      value={topicTitleOverride}
                      onChange={(e) => setTopicTitleOverride(e.target.value)}
                      placeholder={parsed?.title || 'Auto-detected from heading'}
                      className="sd-input mt-1 text-xs"
                    />
                  </label>
                </div>
              ) : (
                <p className="text-xs text-[var(--mute)]">
                  Appending sections &amp; key terms into{' '}
                  <span className="font-semibold text-[var(--ink)]">{activeTopic?.name}</span>.
                </p>
              )}

              {/* Clean Toggles */}
              <div className="space-y-2 border-t border-[var(--line)] pt-3 text-xs">
                <label className="flex cursor-pointer items-center justify-between gap-2 text-[var(--ink)]">
                  <span>Strip inline citations ([1], [2, 3])</span>
                  <input
                    type="checkbox"
                    checked={stripCite}
                    onChange={(e) => setStripCite(e.target.checked)}
                    className="h-4 w-4 cursor-pointer accent-[var(--e3)]"
                  />
                </label>
                <label className="flex cursor-pointer items-center justify-between gap-2 text-[var(--ink)]">
                  <span>Color-code sections by role</span>
                  <input
                    type="checkbox"
                    checked={autoColorRoles}
                    onChange={(e) => setAutoColorRoles(e.target.checked)}
                    className="h-4 w-4 cursor-pointer accent-[var(--e3)]"
                  />
                </label>
                <label className="flex cursor-pointer items-center justify-between gap-2 text-[var(--ink)]">
                  <span className="flex items-center gap-1.5">
                    <Layers className="h-3.5 w-3.5 text-[var(--e2)]" aria-hidden="true" />
                    <span>
                      Also create Flashcards
                      {potentialFlashcardCount > 0 ? ` (${potentialFlashcardCount})` : ''}
                    </span>
                  </span>
                  <input
                    type="checkbox"
                    checked={alsoCreateFlashcards}
                    onChange={(e) => setAlsoCreateFlashcards(e.target.checked)}
                    className="h-4 w-4 cursor-pointer accent-[var(--e2)]"
                  />
                </label>
              </div>
            </div>
          </div>

          {/* Right: Live Visual Note Preview */}
          <div
            className={`min-h-0 overflow-y-auto p-6 sm:p-8 ${
              mobilePane === 'input' ? 'hidden lg:block' : 'block'
            }`}
          >
            {!parsed ? (
              <div className="flex h-full flex-col items-center justify-center text-center">
                <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-[var(--line)] bg-[var(--bg)] text-[var(--mute)]">
                  <FileText className="h-6 w-6" aria-hidden="true" />
                </div>
                <h3 className="font-display mt-4 text-base font-bold text-[var(--ink)]">
                  Live Formatted Preview
                </h3>
                <p className="mt-1.5 max-w-sm text-xs leading-relaxed text-[var(--mute)]">
                  Paste notes from NotebookLM on the left to see them transformed into color-coded revision sections, key term cards, timelines, and ready-to-study flashcards.
                </p>
                <div className="mt-5 grid max-w-md grid-cols-2 gap-2 text-left text-[11px] text-[var(--mute)]">
                  <div className="rounded-xl border border-[var(--line)] bg-[var(--bg)]/60 p-3">
                    <div className="font-semibold text-[var(--ink)]">Study Guides</div>
                    <div className="mt-0.5">Auto-splits glossary, quiz &amp; answer key</div>
                  </div>
                  <div className="rounded-xl border border-[var(--line)] bg-[var(--bg)]/60 p-3">
                    <div className="font-semibold text-[var(--ink)]">Briefing Docs &amp; FAQs</div>
                    <div className="mt-0.5">Clean executive summary &amp; Q&amp;A cards</div>
                  </div>
                </div>
              </div>
            ) : (
              <article className="mx-auto max-w-2xl space-y-6">
                {/* Preview Header */}
                <div className="space-y-2 border-b border-[var(--line)] pb-4">
                  <div className="flex flex-wrap items-center gap-2 text-[11px] font-medium text-[var(--mute)]">
                    <span className="font-semibold text-[var(--e3)]">NotebookLM</span>
                    <span aria-hidden="true">·</span>
                    <span>{parsed.detectedKind}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono-num tabular-nums">
                      {parsed.sections.length} section{parsed.sections.length === 1 ? '' : 's'}
                    </span>
                    {parsed.keyTerms.length > 0 && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono-num tabular-nums">
                          {parsed.keyTerms.length} key term{parsed.keyTerms.length === 1 ? '' : 's'}
                        </span>
                      </>
                    )}
                    {parsed.timelineEvents.length > 0 && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono-num tabular-nums">
                          {parsed.timelineEvents.length} dates
                        </span>
                      </>
                    )}
                  </div>
                  <h1 className="font-display text-2xl font-bold tracking-tight text-[var(--ink)]">
                    {effectiveTitle || 'NotebookLM Study Notes'}
                  </h1>
                  {parsed.summary && (
                    <p className="rounded-xl bg-[var(--bg)] p-3.5 text-sm leading-relaxed text-[var(--ink)]/90">
                      {parsed.summary}
                    </p>
                  )}
                </div>

                {/* Color-coded Section Blocks */}
                <div className="space-y-4">
                  {parsed.sections.map((sec) => {
                    const roleKey: NotePartRole = sec.partRole || 'core';
                    const style = ROLE_STYLES[roleKey];
                    return (
                      <section
                        key={sec.id}
                        className={`rounded-xl border border-[var(--line)] p-4 ${
                          autoColorRoles
                            ? `border-l-4 ${style.border} ${style.bg}`
                            : 'bg-[var(--bg)]/40'
                        }`}
                      >
                        <div className="mb-2 flex items-center justify-between gap-2">
                          <h2 className="font-display text-sm font-bold text-[var(--ink)]">
                            {sec.heading}
                          </h2>
                          {autoColorRoles && (
                            <span className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--mute)]">
                              <span className={`h-1.5 w-1.5 rounded-full ${style.dot}`} />
                              {style.label}
                            </span>
                          )}
                        </div>
                        <ul className="space-y-1.5 text-xs leading-relaxed text-[var(--ink)]/90">
                          {sec.points.map((pt, pIdx) => (
                            <li key={pIdx} className="flex items-start gap-2">
                              <span
                                className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--mute)]/60"
                                aria-hidden="true"
                              />
                              <span>{renderInlineBoldPreview(pt)}</span>
                            </li>
                          ))}
                        </ul>
                      </section>
                    );
                  })}
                </div>

                {/* Key Terms Grid */}
                {parsed.keyTerms.length > 0 && (
                  <section className="space-y-2.5">
                    <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[var(--mute)]">
                      <BookOpen className="h-3.5 w-3.5 text-[var(--e3)]" aria-hidden="true" />
                      <span>Key Terms ({parsed.keyTerms.length})</span>
                    </div>
                    <div className="grid gap-2.5 sm:grid-cols-2">
                      {parsed.keyTerms.map((kt) => (
                        <div
                          key={kt.id}
                          className="rounded-xl border border-[var(--line)] bg-[var(--bg)]/50 p-3"
                        >
                          <div className="text-xs font-bold text-[var(--ink)]">{kt.term}</div>
                          <p className="mt-1 text-[11px] leading-relaxed text-[var(--mute)]">
                            {kt.definition}
                          </p>
                        </div>
                      ))}
                    </div>
                  </section>
                )}

                {/* Timeline Preview */}
                {parsed.timelineEvents.length > 0 && (
                  <section className="space-y-2.5">
                    <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[var(--mute)]">
                      <Calendar className="h-3.5 w-3.5 text-emerald-500" aria-hidden="true" />
                      <span>Timeline Events ({parsed.timelineEvents.length})</span>
                    </div>
                    <div className="space-y-1.5 border-l-2 border-emerald-500/40 pl-3.5">
                      {parsed.timelineEvents.map((ev) => (
                        <div key={ev.id} className="text-xs">
                          <span className="font-mono-num font-bold text-[var(--ink)]">
                            {ev.date}
                          </span>
                          <span className="mx-1.5 text-[var(--mute)]">—</span>
                          <span className="text-[var(--ink)]/90">{ev.title}</span>
                          {ev.detail && (
                            <p className="mt-0.5 text-[11px] text-[var(--mute)]">{ev.detail}</p>
                          )}
                        </div>
                      ))}
                    </div>
                  </section>
                )}

                {/* Exam Tip & Worked Example */}
                {parsed.examTip && (
                  <div className="flex items-start gap-2.5 rounded-xl border border-amber-500/30 bg-amber-500/[0.08] p-3.5 text-xs text-[var(--ink)]">
                    <Lightbulb
                      className="mt-0.5 h-4 w-4 shrink-0 text-amber-500"
                      aria-hidden="true"
                    />
                    <div>
                      <div className="font-bold">Exam Tip</div>
                      <p className="mt-0.5 leading-relaxed opacity-90">{parsed.examTip}</p>
                    </div>
                  </div>
                )}

                {parsed.workedExample && (
                  <div className="rounded-xl border border-[var(--line)] bg-[var(--bg)]/60 p-3.5 text-xs">
                    <div className="flex items-center gap-1.5 font-bold text-[var(--ink)]">
                      <AlertTriangle className="h-3.5 w-3.5 text-[var(--e3)]" aria-hidden="true" />
                      <span>Quiz Sample &amp; Answers</span>
                    </div>
                    <pre className="mt-1.5 whitespace-pre-wrap font-sans text-[11px] leading-relaxed text-[var(--mute)]">
                      {parsed.workedExample}
                    </pre>
                  </div>
                )}
              </article>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--line)] bg-[var(--card)] px-5 py-3.5 sm:px-6">
          <div className="text-xs text-[var(--mute)]">
            {parsed ? (
              <span>
                Ready to save{' '}
                <strong className="text-[var(--ink)]">
                  {parsed.sections.length} section{parsed.sections.length === 1 ? '' : 's'}
                </strong>
                {parsed.keyTerms.length > 0 && `, ${parsed.keyTerms.length} key terms`}
                {alsoCreateFlashcards && potentialFlashcardCount > 0 && (
                  <>
                    {' '}
                    +{' '}
                    <strong className="text-[var(--e2)]">
                      {potentialFlashcardCount} flashcards
                    </strong>
                  </>
                )}
              </span>
            ) : (
              <span>Tip: In NotebookLM, click the copy button on any note or Study Guide.</span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button type="button" onClick={onClose} className="sd-btn px-3.5 py-2 text-xs">
              Cancel
            </button>
            <button
              type="button"
              disabled={!parsed}
              onClick={handleSave}
              className="sd-btn-pri px-4 py-2 text-xs disabled:opacity-40"
            >
              {saveMode === 'append' && activeTopic ? (
                <>
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Append to Note</span>
                </>
              ) : (
                <>
                  <Check className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Import to Study Notes</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
