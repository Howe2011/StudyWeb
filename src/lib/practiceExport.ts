import { stripInlineRichTags } from './inlineRichText';
import {
  isCodePoint,
  isMathPoint,
  parseCalloutPoint,
  parseCodePoint,
  parseMathPoint,
} from './noteFormat';
import { normalizePlannerGroups } from './plannerGroups';
import { CloudQuizCard } from './liveQuizCloud';
import { getUnifiedExamsForWorkspace } from './workspaceStore';
import { PlannerGroupItem, StructuredNoteData, StudyFlashcard, WorkspaceData } from '../types';

export interface ExportableDeckPayload {
  title: string;
  subjectName: string;
  folderName?: string;
  mcqCards: Array<{
    question: string;
    answer: string;
    section?: string;
    options?: string[];
  }>;
  flashcards: StudyFlashcard[];
}

export function triggerTextDownload(filename: string, content: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function csvCell(val: unknown): string {
  return `"${String(val ?? '').replace(/"/g, '""')}"`;
}

export function sanitizeFileSlug(raw: string, fallback = 'studyweb'): string {
  const slug = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || fallback;
}

function cleanSingleLine(text: string): string {
  return String(text || '')
    .replace(/\r?\n+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function resolveDeckMcqItems(deck: ExportableDeckPayload, siblingAnswerPool: string[]): Array<{
  question: string;
  answer: string;
  section: string;
  options: string[];
}> {
  const sectionDefault = deck.title || 'General';
  if (deck.mcqCards.length > 0) {
    return deck.mcqCards.map((c) => {
      const q = cleanSingleLine(c.question);
      const ans = cleanSingleLine(c.answer);
      const rawOpts = Array.isArray(c.options)
        ? c.options.map((o) => cleanSingleLine(o)).filter(Boolean)
        : [];
      const opts = [...rawOpts];
      if (ans && !opts.some((o) => stripInlineRichTags(o).toLowerCase() === stripInlineRichTags(ans).toLowerCase())) {
        opts.unshift(ans);
      }
      if (opts.length < 4) {
        const used = new Set(opts.map((o) => stripInlineRichTags(o).toLowerCase()));
        for (const candidate of siblingAnswerPool) {
          if (opts.length >= 4) break;
          const cleanCand = cleanSingleLine(candidate);
          const norm = stripInlineRichTags(cleanCand).toLowerCase();
          if (norm && !used.has(norm)) {
            used.add(norm);
            opts.push(cleanCand);
          }
        }
      }
      return {
        question: q,
        answer: ans,
        section: cleanSingleLine(c.section || sectionDefault) || sectionDefault,
        options: opts.slice(0, 4),
      };
    });
  }

  // Fallback for flashcard-only decks: construct MCQ-compatible entries using sibling answers
  return deck.flashcards.map((fc) => {
    const q = cleanSingleLine(fc.q);
    const ans = cleanSingleLine(fc.a);
    const opts: string[] = ans ? [ans] : [];
    const used = new Set(opts.map((o) => stripInlineRichTags(o).toLowerCase()));
    for (const candidate of siblingAnswerPool) {
      if (opts.length >= 4) break;
      const cleanCand = cleanSingleLine(candidate);
      const norm = stripInlineRichTags(cleanCand).toLowerCase();
      if (norm && !used.has(norm)) {
        used.add(norm);
        opts.push(cleanCand);
      }
    }
    return {
      question: q,
      answer: ans,
      section: cleanSingleLine(fc.sectionName || sectionDefault) || sectionDefault,
      options: opts,
    };
  });
}

function collectSiblingPool(decks: ExportableDeckPayload[]): string[] {
  const pool: string[] = [];
  for (const d of decks) {
    for (const c of d.mcqCards) {
      if (c.answer) pool.push(c.answer);
      if (Array.isArray(c.options)) {
        for (const o of c.options) {
          if (o) pool.push(o);
        }
      }
    }
    for (const fc of d.flashcards) {
      if (fc.a) pool.push(fc.a);
    }
  }
  return pool;
}

/**
 * Exports decks in StudyWeb's Bold-Keyword MCQ Text format,
 * preserving **bold** keywords and `*` answer markers so it re-imports cleanly via Paste / CSV.
 */
export function formatDecksAsBoldMcqText(decks: ExportableDeckPayload[]): string {
  const siblingPool = collectSiblingPool(decks);
  const blocks: string[] = [];

  for (const deck of decks) {
    const items = resolveDeckMcqItems(deck, siblingPool);
    if (!items.length) continue;

    const lines: string[] = [`Section: ${cleanSingleLine(deck.title) || 'General'}`];
    items.forEach((item) => {
      lines.push(`Q: ${item.question}`);
      if (item.options.length >= 2) {
        const ansNorm = stripInlineRichTags(item.answer).toLowerCase();
        let marked = false;
        item.options.forEach((opt, idx) => {
          const letter = String.fromCharCode(65 + idx);
          const optNorm = stripInlineRichTags(opt).toLowerCase();
          const isMatch = !marked && Boolean(ansNorm) && optNorm === ansNorm;
          if (isMatch) marked = true;
          lines.push(`${letter}) ${opt}${isMatch ? ' *' : ''}`);
        });
        if (!marked) {
          lines.push(`Answer: ${item.answer}`);
        }
      } else {
        lines.push(`A) ${item.answer} *`);
      }
      lines.push('');
    });
    blocks.push(lines.join('\n').trim());
  }

  return blocks.join('\n\n');
}

/**
 * Exports MCQ items as RFC-4180 CSV (`Question,A,B,C,D,Correct,Section,Subject`).
 */
export function formatDecksAsMcqCsv(decks: ExportableDeckPayload[]): string {
  const siblingPool = collectSiblingPool(decks);
  const rows: string[] = ['Question,A,B,C,D,Correct,Section,Subject'];

  for (const deck of decks) {
    const items = resolveDeckMcqItems(deck, siblingPool);
    for (const item of items) {
      const opts = [...item.options];
      while (opts.length < 4) opts.push('');
      const ansNorm = stripInlineRichTags(item.answer).toLowerCase();
      const correctIdx = opts.findIndex(
        (o) => stripInlineRichTags(o).toLowerCase() === ansNorm
      );
      const correctLetter =
        correctIdx >= 0 && correctIdx < 4 ? String.fromCharCode(65 + correctIdx) : 'A';
      rows.push(
        [
          csvCell(item.question),
          csvCell(opts[0]),
          csvCell(opts[1]),
          csvCell(opts[2]),
          csvCell(opts[3]),
          csvCell(correctLetter),
          csvCell(item.section || deck.title),
          csvCell(deck.subjectName || 'General'),
        ].join(',')
      );
    }
  }

  return rows.join('\n');
}

/**
 * Exports decks as Flashcards CSV (`question,answer,section,subject`).
 */
export function formatDecksAsFlashcardsCsv(decks: ExportableDeckPayload[]): string {
  const rows: string[] = ['question,answer,section,subject'];

  for (const deck of decks) {
    if (deck.flashcards.length > 0) {
      for (const fc of deck.flashcards) {
        rows.push(
          [
            csvCell(fc.q),
            csvCell(fc.a),
            csvCell(fc.sectionName || deck.title || 'Core Deck'),
            csvCell(deck.subjectName || 'General'),
          ].join(',')
        );
      }
    } else {
      for (const mc of deck.mcqCards) {
        rows.push(
          [
            csvCell(mc.question),
            csvCell(mc.answer),
            csvCell(mc.section || deck.title || 'Core Deck'),
            csvCell(deck.subjectName || 'General'),
          ].join(',')
        );
      }
    }
  }

  return rows.join('\n');
}

export function formatDecksAsJsonPack(decks: ExportableDeckPayload[]): string {
  return JSON.stringify(
    {
      app: 'studyweb',
      kind: 'deck-pack',
      v: 1,
      exported: new Date().toISOString(),
      decks: decks.map((d) => ({
        title: d.title,
        subjectName: d.subjectName,
        ...(d.folderName ? { folderName: d.folderName } : {}),
        mcqCards: d.mcqCards.map((c) => ({
          question: c.question,
          answer: c.answer,
          section: c.section || d.title,
          ...(c.options?.length ? { options: c.options } : {}),
        })),
        flashcards: d.flashcards.map((fc) => ({
          q: fc.q,
          a: fc.a,
          sectionName: fc.sectionName || d.title,
          box: fc.box,
        })),
      })),
    },
    null,
    2
  );
}

/**
 * Formats an array of raw CloudQuizCard collections (used in Account & Data exports).
 */
export function formatMcqBankAsCsv(
  decks: Array<{ title: string; subject: string; cards: CloudQuizCard[] }>
): string {
  const payloads: ExportableDeckPayload[] = decks.map((d) => ({
    title: d.title,
    subjectName: d.subject || 'General',
    mcqCards: d.cards.map((c) => ({
      question: c.question,
      answer: c.answer,
      section: c.section || d.title,
      options: c.options,
    })),
    flashcards: [],
  }));
  return formatDecksAsMcqCsv(payloads);
}

export function formatMcqBankAsBoldText(
  decks: Array<{ title: string; subject: string; cards: CloudQuizCard[] }>
): string {
  const payloads: ExportableDeckPayload[] = decks.map((d) => ({
    title: d.title,
    subjectName: d.subject || 'General',
    mcqCards: d.cards.map((c) => ({
      question: c.question,
      answer: c.answer,
      section: c.section || d.title,
      options: c.options,
    })),
    flashcards: [],
  }));
  return formatDecksAsBoldMcqText(payloads);
}

export function structuredNoteToMarkdown(
  title: string,
  subjectName: string,
  note: StructuredNoteData
): string {
  const lines: string[] = [`# ${title}`];
  if (subjectName) lines.push(`Subject: ${subjectName}`);
  if (note.summary?.trim()) {
    lines.push('', `Summary: ${note.summary.trim()}`);
  }
  for (const sec of note.sections || []) {
    if (!sec.heading && (!sec.points || sec.points.length === 0)) continue;
    lines.push('', `## ${sec.heading || 'Notes'}`);
    for (const pt of sec.points || []) {
      const trimmed = String(pt || '').trim();
      if (!trimmed) continue;
      if (isMathPoint(trimmed)) {
        const parsed = parseMathPoint(trimmed);
        if (parsed) {
          lines.push(parsed.label ? `- ${parsed.label}: $$${parsed.latex}$$` : `$$${parsed.latex}$$`);
          continue;
        }
      }
      if (isCodePoint(trimmed)) {
        const parsed = parseCodePoint(trimmed);
        if (parsed) {
          lines.push(`\`\`\`${parsed.lang || 'text'}\n${parsed.code}\n\`\`\``);
          continue;
        }
      }
      const callout = parseCalloutPoint(trimmed);
      if (callout) {
        lines.push(`> **${callout.title || callout.type}**: ${callout.body}`);
        continue;
      }
      lines.push(`- ${trimmed}`);
    }
  }
  if (note.keyTerms && note.keyTerms.length > 0) {
    lines.push('', '## Key Terms');
    for (const kt of note.keyTerms) {
      if (kt.term || kt.definition) {
        lines.push(`- **${kt.term}**: ${kt.definition}`);
      }
    }
  }
  if (note.workedExample?.trim()) {
    lines.push('', `Worked Example: ${note.workedExample.trim()}`);
  }
  if (note.examTip?.trim()) {
    lines.push('', `Examiner Tip: ${note.examTip.trim()}`);
  }
  return lines.join('\n');
}

export function formatWorkspaceScheduleCsv(ws: WorkspaceData): string {
  const subjMap = new Map(ws.subjects.map((s) => [s.id, s.name]));
  const groups: PlannerGroupItem[] = normalizePlannerGroups(ws.plannerGroups);
  const groupMap = new Map<string, string>(groups.map((g) => [g.id, g.name]));
  const exams = getUnifiedExamsForWorkspace(ws.subjects, ws.calendarBlocks);

  const rows: string[] = ['kind,title,subject,group,date,start_time,duration_mins,status'];

  for (const ex of exams) {
    rows.push(
      [
        csvCell('Exam'),
        csvCell(ex.title),
        csvCell(ex.subjectName || ''),
        csvCell('Exams'),
        csvCell(ex.date),
        csvCell(''),
        csvCell(''),
        csvCell('Scheduled'),
      ].join(',')
    );
  }

  for (const blk of ws.calendarBlocks) {
    const blkGroup =
      blk.kind === 'exam'
        ? 'Exams'
        : blk.groupId
        ? groupMap.get(blk.groupId) || blk.kind
        : blk.kind;
    rows.push(
      [
        csvCell('Calendar Block'),
        csvCell(blk.title),
        csvCell(blk.subjectId ? subjMap.get(blk.subjectId) || '' : ''),
        csvCell(blkGroup),
        csvCell(blk.date),
        csvCell(blk.startTime || ''),
        csvCell(blk.durationMins),
        csvCell(blk.done ? 'Done' : 'Scheduled'),
      ].join(',')
    );
  }

  for (const td of ws.todos) {
    const grpLabel =
      td.category === 'exam'
        ? 'Exams'
        : td.category
        ? groupMap.get(td.category) || td.category
        : 'General';
    rows.push(
      [
        csvCell('To-Do Task'),
        csvCell(td.title),
        csvCell(td.subjectId ? subjMap.get(td.subjectId) || '' : ''),
        csvCell(grpLabel),
        csvCell(td.dueDate || ''),
        csvCell(''),
        csvCell(''),
        csvCell(td.done ? 'Done' : 'Open'),
      ].join(',')
    );
  }

  return rows.join('\n');
}
