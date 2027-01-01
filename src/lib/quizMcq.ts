import { fastLocalQuizCheck, normalizeForFastCheck } from './quizGrader.ts';

export type QuizGameMode = 'classic' | 'monster-brawl';
export type QuizQuestionFormat = 'typed' | 'mcq' | 'adaptive';
export type BrawlPlayMode = 'collab' | 'compete';

export interface ParsedQuizCardInput {
  question: string;
  answer: string;
  section: string;
  deck?: string;
  options?: string[];
  correctIndex?: number;
  folder?: string;
  subfolder?: string;
  subject?: string;
  hasExplicitSection?: boolean;
  hasExplicitDeck?: boolean;
}

export interface QuizParseResult {
  cards: ParsedQuizCardInput[];
  formatDetected: 'mcq-text' | 'mcq-csv' | 'csv' | 'empty';
  mcqCount: number;
}

export const SAMPLE_MCQ_TEXT = `Section: Cell Biology
Q: Which organelle is the main site of **ATP synthesis** via **aerobic respiration**?
A) Golgi apparatus
B) **Mitochondrion** *
C) Lysosome
D) Smooth endoplasmic reticulum

Q: What type of transport moves **water molecules** across a **partially permeable membrane** from high to low water potential?
A) Active transport
B) Exocytosis
C) **Osmosis** (passive water diffusion)
D) Phagocytosis
Answer: C

Section: Weimar Germany
Q: Which currency replaced the worthless mark in **November 1923**?
A) Reichsmark
B) **Rentenmark** [correct]
C) Goldmark
D) Euro

Q: In which year did **Kaiser Wilhelm II** abdicate?
A) 1914
B) 1917
C) **1918** *
D) 1923`;

export const BOLD_MCQ_TEMPLATE = `Section: Topic Name
Q: What is the **key concept** tested by this question?
A) **Exact bold keyword** *
B) Distractor one
C) Distractor two
D) Distractor three

Q: Which **2nd example** highlights keywords in the question and uses Answer line?
A) Plain distractor
B) **Highlighted key phrase** in the answer
C) Another distractor
D) Last distractor
Answer: B`;

export const SAMPLE_MCQ_CSV = `Question,A,B,C,D,Correct,Section
"What is the powerhouse organelle of **eukaryotic cells**?","Ribosome","**Mitochondrion**","Nucleolus","Vacuole","B","Science","Biology","Cell Biology"
"Which process moves water across a **partially permeable membrane**?","Active transport","Exocytosis","**Osmosis**","Phagocytosis","C","Science","Biology","Cell Biology"
"What is the SI unit of **electrical resistance**?","Volt","Ampere","**Ohm**","Watt","C","Science","Electricity"
"Which gas makes up roughly **78%** of Earth's atmosphere?","Oxygen","**Nitrogen**","Carbon Dioxide","Argon","B","Chemistry"`;

function cleanInvisibleChars(raw: string): string {
  let clean = String(raw || '')
    .replace(/^\uFEFF/, '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\u00A0/g, ' ');
  const trimmed = clean.trim();
  if (/^```[\w-]*\r?\n[\s\S]*\r?\n```\s*$/i.test(trimmed)) {
    clean = trimmed
      .replace(/^```[\w-]*\r?\n/i, '')
      .replace(/\r?\n```\s*$/, '');
  }
  return clean;
}

function detectCsvDelimiter(rawInput: string): { delimiter: string; body: string } {
  const body = cleanInvisibleChars(rawInput);
  const sepMatch = body.match(/^\s*sep=([,;\t|])\r?\n/i);
  if (sepMatch) {
    return {
      delimiter: sepMatch[1],
      body: body.slice(sepMatch[0].length),
    };
  }

  const sampleLines = body
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 8);

  if (sampleLines.length === 0) {
    return { delimiter: ',', body };
  }

  const countOutsideQuotes = (line: string, delim: string) => {
    let count = 0;
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') i++;
        else inQuotes = !inQuotes;
      } else if (!inQuotes && ch === delim) {
        count++;
      }
    }
    return count;
  };

  let tabLines = 0;
  let semiLines = 0;
  let pipeLines = 0;
  let tabTotal = 0;
  let semiTotal = 0;
  let commaTotal = 0;
  let pipeTotal = 0;

  for (const l of sampleLines) {
    const t = countOutsideQuotes(l, '\t');
    const s = countOutsideQuotes(l, ';');
    const c = countOutsideQuotes(l, ',');
    const p = countOutsideQuotes(l, '|');
    if (t > 0) tabLines++;
    if (s > 0) semiLines++;
    if (p > 0) pipeLines++;
    tabTotal += t;
    semiTotal += s;
    commaTotal += c;
    pipeTotal += p;
  }

  if (tabLines >= Math.min(2, sampleLines.length) && tabTotal > commaTotal && tabTotal >= semiTotal) {
    return { delimiter: '\t', body };
  }
  if (semiLines >= Math.min(2, sampleLines.length) && semiTotal > commaTotal && semiTotal >= tabTotal) {
    return { delimiter: ';', body };
  }
  if (
    pipeLines >= Math.min(2, sampleLines.length) &&
    pipeTotal >= Math.max(2, pipeLines * 2) &&
    pipeTotal > commaTotal * 2
  ) {
    return { delimiter: '|', body };
  }
  return { delimiter: ',', body };
}

/**
 * RFC-4180 CSV/TSV/semicolon parser handling `sep=`, quotes, escaped quotes (""), and multi-line fields.
 */
export function parseRawCsvRows(rawText: string): string[][] {
  const { delimiter, body } = detectCsvDelimiter(rawText);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (inQuotes) {
      if (ch === '"') {
        if (body[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      if (field.trim() === '') {
        field = '';
        inQuotes = true;
      } else {
        field += ch;
      }
    } else if (ch === delimiter) {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (body[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  const filtered = rows.filter((r) => r.some((cell) => cell.trim().length > 0));

  // Unclosed-quote recovery: if an unmatched `"` (e.g. `6"`) collapsed multiple lines into 1 row, re-split line-by-line
  if (filtered.length <= 1 && body.trim().split(/\r?\n/).length >= 2) {
    const lineRows: string[][] = [];
    for (const rawLine of body.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n')) {
      if (!rawLine.trim()) continue;
      const cells: string[] = [];
      let cur = '';
      let qOpen = false;
      for (let i = 0; i < rawLine.length; i++) {
        const c = rawLine[i];
        if (qOpen) {
          if (c === '"') {
            if (rawLine[i + 1] === '"') {
              cur += '"';
              i++;
            } else {
              qOpen = false;
            }
          } else {
            cur += c;
          }
        } else if (c === '"' && cur.trim() === '') {
          cur = '';
          qOpen = true;
        } else if (c === delimiter) {
          cells.push(cur);
          cur = '';
        } else {
          cur += c;
        }
      }
      cells.push(cur);
      if (cells.some((cell) => cell.trim().length > 0)) {
        lineRows.push(cells);
      }
    }
    if (lineRows.length > filtered.length) {
      return lineRows;
    }
  }

  return filtered;
}

function preserveExactOptions(rawOptions: string[]): string[] {
  return rawOptions.map((o) => String(o || '').trim()).filter(Boolean);
}

function dedupeOptions(rawOptions: string[], officialAnswer?: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];

  const pushUnique = (opt: string) => {
    const clean = String(opt || '').trim();
    if (!clean) return;
    const key = normalizeForFastCheck(clean) || clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(clean);
  };

  for (const opt of rawOptions) {
    pushUnique(opt);
  }
  if (officialAnswer) {
    pushUnique(officialAnswer);
  }
  return out;
}

function stripCorrectMarker(text: string): { cleanText: string; markedCorrect: boolean } {
  let clean = text.trim();
  let marked = false;

  const patterns = [
    /^\*(?!\*)\s*/,
    /\s*(?<!\*)\*$/,
    /^\[x\]\s*/i,
    /^✓\s*/,
    /\s*✓$/,
    /\s*\[(correct|ans|answer)\]\s*$/i,
    /\s*\((correct|ans|answer)\)\s*$/i,
  ];

  let changed = true;
  while (changed) {
    changed = false;
    for (const re of patterns) {
      if (re.test(clean)) {
        marked = true;
        clean = clean.replace(re, '').trim();
        changed = true;
      }
    }
    // Handle `**November 1917***` (closing `**` immediately followed by marker `*`)
    if (/^\*\*[^*]+\*\*\*$/.test(clean)) {
      marked = true;
      clean = clean.slice(0, -1).trim();
      changed = true;
    }
  }
  return { cleanText: clean, markedCorrect: marked };
}

function parseMcqTextBlocks(rawText: string): ParsedQuizCardInput[] {
  const lines = String(rawText || '')
    .replace(/^\uFEFF/, '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\u00A0/g, ' ')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n');

  let currentSubject = '';
  let currentFolder = '';
  let currentSubfolder = '';
  let currentDeck = '';
  let currentSection = 'General';

  let currentQuestion = '';
  let currentOptions: Array<{ label: string; text: string; marked: boolean }> = [];
  let explicitAnswer = '';
  let blockSubject = '';
  let blockFolder = '';
  let blockSubfolder = '';
  let blockDeck = '';
  let blockSection = '';
  const cards: ParsedQuizCardInput[] = [];

  const splitHierarchyPath = (rawPath: string) => {
    const clean = rawPath.trim();
    const parts = clean.split(/\s*>\s*|\s+[/|]\s+/).map((p) => p.trim()).filter(Boolean);
    if (parts.length >= 3) {
      return {
        folder: parts[0],
        subfolder: parts.slice(1, -1).join(' / '),
        deck: parts[parts.length - 1],
      };
    }
    if (parts.length === 2) {
      return { folder: parts[0], subfolder: '', deck: parts[1] };
    }
    return { folder: '', subfolder: '', deck: clean };
  };

  const flushBlock = () => {
    const q = currentQuestion.trim();
    if (!q) {
      currentQuestion = '';
      currentOptions = [];
      explicitAnswer = '';
      blockSubject = '';
      blockFolder = '';
      blockSubfolder = '';
      blockDeck = '';
      blockSection = '';
      return;
    }

    const rawDeck = (blockDeck || currentDeck || '').trim();
    const hasExplicitDeck = Boolean(rawDeck);
    const rawSec = (blockSection || (currentSection !== 'General' ? currentSection : '')).trim();
    const sec = rawSec || rawDeck || 'General';
    const hasExplicitSection = Boolean(rawSec);
    const fol = (blockFolder || currentFolder || '').trim();
    const subfol = (blockSubfolder || currentSubfolder || '').trim();
    const subj = (blockSubject || currentSubject || '').trim();
    let resolvedAnswer = '';

    if (currentOptions.length >= 2) {
      const exactOpts = preserveExactOptions(currentOptions.map((o) => o.text));
      let resolvedIdx = -1;
      const markedIdx = currentOptions.findIndex((o) => o.marked);
      if (markedIdx >= 0 && exactOpts[markedIdx]) {
        resolvedIdx = markedIdx;
      } else if (explicitAnswer) {
        const cleanAns = explicitAnswer
          .trim()
          .replace(/^\*\*([^*]+)\*\*$/, '$1')
          .trim();
        const letterMatch = cleanAns.match(
          /^(?:(?:option|opt|choice|answer|ans|correct(?:\s*(?:option|choice|answer))?)\s*[:=-]?\s*)?(?:\(([A-F])\)|([A-F])(?=$|[.):]|\s+[-–—]\s+))/i
        );
        if (letterMatch) {
          const ch = (letterMatch[1] || letterMatch[2]).toUpperCase();
          const idx = ch.charCodeAt(0) - 65;
          if (idx >= 0 && idx < exactOpts.length) {
            resolvedIdx = idx;
          }
        }
        if (resolvedIdx < 0) {
          const numMatch = cleanAns.match(
            /^(?:(?:option|opt|choice|answer|ans|correct(?:\s*(?:option|choice|answer))?)\s*[:=-]?\s*)?([1-6])(?=$|[.):]|\s+[-–—]\s+)/i
          );
          if (numMatch) {
            const idx = Number(numMatch[1]) - 1;
            if (idx >= 0 && idx < exactOpts.length) {
              resolvedIdx = idx;
            }
          }
        }
        if (resolvedIdx < 0) {
          const strippedLabelAns = cleanAns
            .replace(
              /^(?:(?:option|opt|choice)\s*[A-F1-6]\s*[:.)-]?|\([A-F1-6]\)|[A-F1-6][.):]|(?:[A-F1-6])\s+[-–—])\s*/i,
              ''
            )
            .trim();
          const plainTarget = stripInlineMarkersForMatch(strippedLabelAns || cleanAns).toLowerCase();
          const idxMatch = currentOptions.findIndex((o) => {
            const plainOpt = stripInlineMarkersForMatch(o.text).toLowerCase();
            return (
              o.label.toUpperCase() === cleanAns.toUpperCase() ||
              plainOpt === plainTarget ||
              fastLocalQuizCheck(strippedLabelAns || cleanAns, o.text)
            );
          });
          if (idxMatch >= 0) {
            resolvedIdx = idxMatch;
          }
        }
      }

      if (resolvedIdx < 0) {
        resolvedIdx = 0;
      }
      const finalAns = (exactOpts[resolvedIdx] || exactOpts[0] || '').trim();
      if (q && finalAns && exactOpts.length >= 2) {
        cards.push({
          question: q,
          answer: finalAns,
          section: sec,
          hasExplicitSection,
          ...(hasExplicitDeck ? { deck: rawDeck, hasExplicitDeck: true } : {}),
          options: exactOpts,
          correctIndex: resolvedIdx,
          ...(fol ? { folder: fol } : {}),
          ...(subfol ? { subfolder: subfol } : {}),
          ...(subj ? { subject: subj } : {}),
        });
      }
    } else if (explicitAnswer.trim()) {
      cards.push({
        question: q,
        answer: explicitAnswer.trim(),
        section: sec,
        hasExplicitSection,
        ...(hasExplicitDeck ? { deck: rawDeck, hasExplicitDeck: true } : {}),
        ...(fol ? { folder: fol } : {}),
        ...(subfol ? { subfolder: subfol } : {}),
        ...(subj ? { subject: subj } : {}),
      });
    }

    currentQuestion = '';
    currentOptions = [];
    explicitAnswer = '';
    blockSubject = '';
    blockFolder = '';
    blockSubfolder = '';
    blockDeck = '';
    blockSection = '';
  };

  const peekNextNonEmptyLine = (startIdx: number): string => {
    for (let k = startIdx + 1; k < lines.length; k++) {
      const nxt = lines[k].trim();
      if (nxt) return nxt;
    }
    return '';
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) {
      if (currentQuestion && (currentOptions.length > 0 || explicitAnswer)) {
        const nextLine = peekNextNonEmptyLine(i);
        const nextIsContinuation =
          /^(?:[-•]\s+)?(?:\*\*)?(?:answer|ans|correct(?:\s*(?:answer|option|choice))?|key|solution)\s*[:=-]/i.test(
            nextLine
          ) ||
          (currentOptions.length < 6 &&
            /^(?:[-•]\s+)?(?:\*\*)?(?:(\*(?!\*)|✓|\[x\]|\[ \])\s*)?(?:\([A-F]\)|[A-F][):]|[A-F]\.\s)\s*\S/i.test(
              nextLine
            ));
        if (!nextIsContinuation) {
          flushBlock();
        }
      }
      continue;
    }
    if (/^```/.test(line)) continue;

    // Directives: Subject: ...
    const subjMatch = line.match(/^(?:subject|course)\s*:\s*(.+)$/i);
    if (subjMatch) {
      if (currentQuestion && (currentOptions.length > 0 || explicitAnswer)) {
        flushBlock();
      }
      currentSubject = subjMatch[1].trim();
      continue;
    }

    // Directives: Folder: ...
    const folderMatch = line.match(/^(?:folder|group|parent\s*folder|unit)\s*:\s*(.+)$/i);
    if (folderMatch) {
      if (currentQuestion && (currentOptions.length > 0 || explicitAnswer)) {
        flushBlock();
      }
      const rawVal = folderMatch[1].trim();
      const hp = splitHierarchyPath(rawVal);
      if (hp.folder && hp.deck) {
        currentFolder = hp.folder;
        currentSubfolder = hp.subfolder || '';
        currentDeck = hp.deck;
        currentSection = hp.deck;
      } else {
        currentFolder = rawVal;
        currentSubfolder = '';
      }
      continue;
    }

    // Directives: Subfolder: ...
    const subfolderMatch = line.match(/^(?:subfolder|sub-folder|sub\s*folder|subtopic|nested\s*folder)\s*:\s*(.+)$/i);
    if (subfolderMatch) {
      if (currentQuestion && (currentOptions.length > 0 || explicitAnswer)) {
        flushBlock();
      }
      currentSubfolder = subfolderMatch[1].trim();
      continue;
    }

    // Explicit Deck directive: "Deck: ...", "Set: ..." (splits decks cleanly)
    const deckMatch = line.match(/^(?:deck|set)\s*:\s*(.+)$/i);
    if (deckMatch) {
      const deckVal = deckMatch[1].trim();
      const hp = splitHierarchyPath(deckVal);
      if (hp.folder && hp.deck) {
        if (currentQuestion && (currentOptions.length > 0 || explicitAnswer)) {
          flushBlock();
        }
        currentFolder = hp.folder;
        currentSubfolder = hp.subfolder || currentSubfolder;
        currentDeck = hp.deck;
        currentSection = hp.deck;
        continue;
      }
      if (currentQuestion && currentOptions.length === 0 && !explicitAnswer) {
        blockDeck = deckVal;
        blockSection = blockSection || deckVal;
      } else if (currentQuestion && (currentOptions.length > 0 || explicitAnswer)) {
        flushBlock();
        currentDeck = deckVal;
        currentSection = deckVal || 'General';
      } else {
        currentDeck = deckVal;
        currentSection = deckVal || 'General';
      }
      continue;
    }

    // Section directive within a quiz: "Section: ...", "Topic: ...", "Category: ...", "Chapter: ..."
    const secMatch = line.match(/^(?:section|topic|category|chapter)\s*:\s*(.+)$/i);
    if (secMatch) {
      const secVal = secMatch[1].trim();
      const hp = splitHierarchyPath(secVal);
      if (hp.folder && hp.deck) {
        if (currentQuestion && (currentOptions.length > 0 || explicitAnswer)) {
          flushBlock();
        }
        currentFolder = hp.folder;
        currentSubfolder = hp.subfolder || currentSubfolder;
        currentDeck = hp.deck;
        currentSection = hp.deck;
        continue;
      }
      if (currentQuestion && currentOptions.length === 0 && !explicitAnswer) {
        blockSection = secVal;
      } else if (currentQuestion && (currentOptions.length > 0 || explicitAnswer)) {
        flushBlock();
        currentSection = secVal || 'General';
      } else {
        currentSection = secVal || 'General';
      }
      continue;
    }

    // Markdown hierarchy headings (# Folder, ## Subfolder, ### Deck)
    const h1Match = line.match(/^#\s+(.+)$/);
    if (h1Match) {
      if (currentQuestion && (currentOptions.length > 0 || explicitAnswer)) {
        flushBlock();
      }
      if (!currentQuestion) {
        currentFolder = h1Match[1].trim() || 'General';
        currentSubfolder = '';
        continue;
      }
    }
    const h2Match = line.match(/^##\s+(.+)$/);
    if (h2Match) {
      if (currentQuestion && (currentOptions.length > 0 || explicitAnswer)) {
        flushBlock();
      }
      if (!currentQuestion) {
        currentSubfolder = h2Match[1].trim();
        continue;
      }
    }
    const h3Match = line.match(/^###\s+(.+)$/);
    if (h3Match) {
      if (currentQuestion && (currentOptions.length > 0 || explicitAnswer)) {
        flushBlock();
      }
      if (!currentQuestion) {
        const headingVal = h3Match[1].trim() || 'General';
        currentDeck = headingVal;
        currentSection = headingVal;
        continue;
      }
    }

    // Explicit Answer line: "Answer: B", "Ans: Mitochondrion", "Correct: C", "**Answer:** B"
    // Note: single-letter "A: ..." is treated as Answer ONLY when NOT followed by an Option B line!
    const cleanMarkerLine = line
      .replace(/^[-•]\s+/, '')
      .replace(/^\*\*([^*]+)\*\*/, '$1')
      .trim();

    const explicitAnsMatch = cleanMarkerLine.match(
      /^(?:answer|ans|correct(?:\s*(?:answer|option|choice))?|key|solution)\s*[:=-]\s*(.+)$/i
    );
    if (explicitAnsMatch && currentQuestion) {
      explicitAnswer = explicitAnsMatch[1].trim();
      continue;
    }

    const singleALetterMatch = cleanMarkerLine.match(/^a\s*[:=-]\s*(.+)$/i);
    if (singleALetterMatch && currentQuestion) {
      const nextNonEmpty = peekNextNonEmptyLine(i);
      const nextIsOptionB = /^(?:[-•]\s+)?(?:\*\*)?(?:(\*(?!\*)|✓|\[x\]|\[ \])\s*)?(?:\(B\)|B[.):=-])\s*\S/i.test(
        nextNonEmpty
      );
      if (!nextIsOptionB && currentOptions.length === 0) {
        explicitAnswer = singleALetterMatch[1].trim();
        continue;
      }
    }

    // Option line: "A) foo", "A: foo", "A. bar", "(B) baz", "- A) foo", "**B)** bar", "* C) foo" (never match **bold** text)
    const normalizedOptLine = line
      .replace(/^[-•]\s+/, '')
      .replace(/^\*\*(\(?[A-F]\)?[.):]?)\*\*\s*/i, '$1 ')
      .trim();
    const optMatch = normalizedOptLine.match(
      /^(?:(\*(?!\*)|✓|\[x\]|\[ \])\s*)?(?:\(([A-F])\)\s*|([A-F])[):]\s*|([A-F])\.\s+)(.+)$/i
    );
    if (optMatch && currentQuestion) {
      const prefixMarked = Boolean(optMatch[1] && optMatch[1] !== '[ ]');
      const label = (optMatch[2] || optMatch[3] || optMatch[4] || '').toUpperCase();
      const { cleanText, markedCorrect } = stripCorrectMarker(optMatch[5]);
      if (cleanText) {
        currentOptions.push({
          label,
          text: cleanText,
          marked: prefixMarked || markedCorrect,
        });
      }
      continue;
    }

    // Explicit bullet checkbox option "- [x] Text" or "- [ ] Text"
    const checkOptMatch = line.match(/^[-*]\s*\[(x| )\]\s+(.+)$/i);
    if (checkOptMatch && currentQuestion) {
      const { cleanText, markedCorrect } = stripCorrectMarker(checkOptMatch[2]);
      if (cleanText) {
        const label = String.fromCharCode(65 + currentOptions.length);
        currentOptions.push({
          label,
          text: cleanText,
          marked: checkOptMatch[1].toLowerCase() === 'x' || markedCorrect,
        });
      }
      continue;
    }

    // Question starter: "Q:", "Q1:", "1.", "1)", "**Q1:**", "- 1."
    const normalizedQLine = line
      .replace(/^[-•]\s+/, '')
      .replace(/^\*\*((?:q(?:uestion)?\s*\d*|\d{1,3})[.):-])\*\*\s*/i, '$1 ')
      .trim();
    const qPrefixMatch = normalizedQLine.match(
      /^(?:q(?:uestion)?\s*\d*\s*[:.)-]\s*|\d{1,3}[.)]\s+)(.+)$/i
    );
    if (qPrefixMatch) {
      if (currentQuestion) {
        flushBlock();
      }
      currentQuestion = qPrefixMatch[1].trim();
      continue;
    }

    // Plain line starting a new question if previous block already had options/answer
    if (currentQuestion && (currentOptions.length > 0 || explicitAnswer)) {
      flushBlock();
      currentQuestion = line;
    } else if (!currentQuestion) {
      currentQuestion = line;
    } else if (currentOptions.length === 0) {
      currentQuestion = `${currentQuestion} ${line}`.trim();
    }
  }

  flushBlock();
  return cards;
}

function trimTrailingEmptyCells(row: string[]): string[] {
  const copy = row.map((c) => String(c || '').trim());
  while (copy.length > 0 && !copy[copy.length - 1]) copy.pop();
  return copy;
}

function normalizeCsvHeaderCell(raw: string): string {
  return String(raw || '')
    .replace(/^\uFEFF/, '')
    .replace(/["'“”‘’*]+/g, '')
    .trim()
    .toLowerCase()
    .replace(/\(s\)/gi, '')
    .replace(/\s*\([^)]*\)/g, '')
    .replace(/\s*[-–—]\s*(?:max|choose|only|enter|required|optional|up to).*$/gi, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanCsvOptionList(rawCells: string[]): { options: string[]; markedIndex: number } {
  const cleaned = rawCells
    .map((cell) => stripCorrectMarker(String(cell || '').trim()))
    .filter((item) => item.cleanText.length > 0);

  const labelMatches = cleaned.filter((item) =>
    /^(?:\([A-F]\)|[A-F][.):])\s*/i.test(item.cleanText)
  ).length;
  const shouldStripLabel = labelMatches >= 2;

  let markedIndex = -1;
  const options = cleaned.map((item, idx) => {
    if (item.markedCorrect && markedIndex === -1) markedIndex = idx;
    return shouldStripLabel
      ? item.cleanText.replace(/^(?:\([A-F]\)|[A-F][.):])\s*/i, '').trim()
      : item.cleanText;
  });

  return { options, markedIndex };
}

function stripInlineMarkersForMatch(val: string): string {
  return String(val || '')
    .replace(/<[^>]+>/g, '')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/==([^=\n]+)==/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1')
    .trim();
}

function resolveCsvMcqAnswerWithIndex(
  opts: string[],
  corrRawInput: string,
  markedIndex: number,
  zeroBasedIndex = false
): { answer: string; correctIndex: number } {
  if (markedIndex >= 0 && opts[markedIndex]) {
    const cleanedCorr = stripCorrectMarker(corrRawInput).cleanText;
    if (!cleanedCorr) return { answer: opts[markedIndex], correctIndex: markedIndex };
  }

  const corrRaw = stripCorrectMarker(corrRawInput)
    .cleanText.replace(/^\*\*([^*]+)\*\*$/, '$1')
    .trim();
  if (!corrRaw) {
    const idx = markedIndex >= 0 && opts[markedIndex] ? markedIndex : 0;
    return { answer: opts[idx] || '', correctIndex: opts[idx] ? idx : -1 };
  }

  const cleanCorrNoLabel = corrRaw
    .replace(
      /^(?:(?:option|opt|choice|answer|ans)\s*[A-F0-6]\s*[:.)-]?|\([A-F0-6]\)|[A-F0-6][.):]|[A-F0-6]\s+[-–—])\s*/i,
      ''
    )
    .trim();

  // Letter key: "A", "B)", "(C)", "Option B", "Choice D", "B) Text", "B - Text", or "A, C"
  const letterKeyMatch = corrRaw.match(
    /^(?:(?:option|opt|choice|answer|ans|correct(?:\s*(?:option|choice))?)\s*[:=-]?\s*)?(?:\(([A-F])\)|([A-F])(?=$|[.):]|\s+[-–—]\s+|\s*,\s*[A-F]))/i
  );
  if (letterKeyMatch) {
    const ch = (letterKeyMatch[1] || letterKeyMatch[2]).toUpperCase();
    const idx = ch.charCodeAt(0) - 65;
    if (opts[idx]) return { answer: opts[idx], correctIndex: idx };
  }

  // Numeric key: "0".."5" (0-based) or "1".."6" (1-based), "Option 2", "2)", "2 - Text", "1,3"
  const numKeyMatch = corrRaw.match(
    /^(?:(?:option|opt|choice|answer|ans|correct(?:\s*(?:option|choice))?)\s*[:=-]?\s*)?([0-6])(?=$|[.):]|\s+[-–—]\s+|\s*,\s*[0-6])/i
  );
  if (numKeyMatch) {
    const rawNum = Number(numKeyMatch[1]);
    const idx = zeroBasedIndex || rawNum === 0 ? rawNum : rawNum - 1;
    if (opts[idx]) return { answer: opts[idx], correctIndex: idx };
  }

  // True/False shorthand ("T" / "F")
  if (/^(?:t|f)$/i.test(corrRaw) && opts.length === 2) {
    const tfIdx = opts.findIndex((o) =>
      corrRaw.toLowerCase() === 't' ? /^true$/i.test(o.trim()) : /^false$/i.test(o.trim())
    );
    if (tfIdx >= 0) return { answer: opts[tfIdx], correctIndex: tfIdx };
  }

  // Exact or fuzzy match against the options (ignoring **bold** / ==mark== differences)
  const plainCorr = stripInlineMarkersForMatch(corrRaw).toLowerCase();
  const plainCorrNoLabel = stripInlineMarkersForMatch(cleanCorrNoLabel).toLowerCase();
  const exactIdx = opts.findIndex((o) => {
    const plainOpt = stripInlineMarkersForMatch(o).toLowerCase();
    return (
      plainOpt === plainCorr ||
      plainOpt === plainCorrNoLabel ||
      fastLocalQuizCheck(plainCorr, plainOpt) ||
      (plainCorrNoLabel !== plainCorr && fastLocalQuizCheck(plainCorrNoLabel, plainOpt))
    );
  });
  if (exactIdx >= 0) return { answer: opts[exactIdx], correctIndex: exactIdx };

  if (markedIndex >= 0 && opts[markedIndex]) {
    return { answer: opts[markedIndex], correctIndex: markedIndex };
  }

  const fallbackText = cleanCorrNoLabel || corrRaw || opts[0] || '';
  return { answer: fallbackText, correctIndex: opts[0] ? 0 : -1 };
}

function resolveCsvMcqAnswer(
  opts: string[],
  corrRawInput: string,
  markedIndex: number,
  zeroBasedIndex = false
): string {
  return resolveCsvMcqAnswerWithIndex(opts, corrRawInput, markedIndex, zeroBasedIndex).answer;
}

function mapCsvColumns(rawHeaderRow: string[]) {
  const header = rawHeaderRow.map(normalizeCsvHeaderCell);
  const optMatchers = [
    /^(?:a|opt\s*a|opt\s*1|option\s*a|option\s*1|choice\s*a|choice\s*1|answer\s*a|answer\s*1)(?:\s*text)?$/,
    /^(?:b|opt\s*b|opt\s*2|option\s*b|option\s*2|choice\s*b|choice\s*2|answer\s*b|answer\s*2)(?:\s*text)?$/,
    /^(?:c|opt\s*c|opt\s*3|option\s*c|option\s*3|choice\s*c|choice\s*3|answer\s*c|answer\s*3)(?:\s*text)?$/,
    /^(?:d|opt\s*d|opt\s*4|option\s*d|option\s*4|choice\s*d|choice\s*4|answer\s*d|answer\s*4)(?:\s*text)?$/,
    /^(?:e|opt\s*e|opt\s*5|option\s*e|option\s*5|choice\s*e|choice\s*5|answer\s*e|answer\s*5)(?:\s*text)?$/,
    /^(?:f|opt\s*f|opt\s*6|option\s*f|option\s*6|choice\s*f|choice\s*6|answer\s*f|answer\s*6)(?:\s*text)?$/,
  ];

  const sections = header
    .map((h, idx) =>
      /^(?:section|sub\s*section|topic|category|tag|chapter)(?:\s*\d+)?$/.test(h) ? idx : -1
    )
    .filter((idx) => idx >= 0);

  const colIdx = {
    folder: header.findIndex((h) => /^(folder|folder name|folder path|folders|group|parent folder|topic folder|unit|module)$/.test(h)),
    subfolder: header.findIndex((h) => /^(subfolder|subfolder name|sub folder|subtopic|sub category|subcategory|sub unit|child folder|nested folder)$/.test(h)),
    subject: header.findIndex((h) => /^(subject|subject name|course|class)$/.test(h)),
    q: header.findIndex((h) =>
      /^(q|q\d*|question|questions|question text|question prompt|prompt|stem|term|front|card front|side a|word|concept)$/.test(h)
    ),
    opts: optMatchers.map((re) => header.findIndex((h) => re.test(h))),
    distractors: header
      .map((h, idx) =>
        /^(?:distractor|wrong(?:\s*(?:answer|option|choice))?|incorrect(?:\s*(?:answer|option|choice))?|decoy|false(?:\s*(?:answer|option))?)\s*\d*$/.test(h)
          ? idx
          : -1
      )
      .filter((idx) => idx >= 0),
    correct: header.findIndex((h) =>
      /^(?:correct(?:\s*(?:answer|answers|opt|option|choice|index|letter|key))?|right\s*(?:answer|option|choice)|answer\s*key|ans\s*key|answer\s*index|correct\s*answer\s*index|solution|key)$/.test(
        h
      )
    ),
    answer: header.findIndex((h) =>
      /^(?:a|ans|answer|response|definition|def|back|card back|side b|meaning|correct answer|correct|solution)$/.test(h)
    ),
    options: header.findIndex((h) => /^(?:options|choices|answers)$/.test(h)),
    deck: header.findIndex((h) => /^(?:deck|deck name|deck title|set|set name|set title|quiz|quiz name|title)$/.test(h)),
    section: sections[0] ?? -1,
    sections,
  };

  const mappedIndices = [
    colIdx.folder,
    colIdx.subfolder,
    colIdx.subject,
    colIdx.q,
    ...colIdx.opts,
    ...colIdx.distractors,
    colIdx.correct,
    colIdx.answer,
    colIdx.options,
    colIdx.deck,
    ...colIdx.sections,
  ].filter((idx) => idx >= 0);
  const lastMappedCol = mappedIndices.length > 0 ? Math.max(...mappedIndices) : -1;

  const hasOptColumns = colIdx.opts[0] >= 0 && colIdx.opts[1] >= 0;
  const nonEmptyHeaderCount = header.filter(Boolean).length;
  const isHeaderRow =
    colIdx.q >= 0 ||
    hasOptColumns ||
    colIdx.distractors.length > 0 ||
    colIdx.options >= 0 ||
    colIdx.correct >= 0 ||
    (colIdx.answer >= 0 &&
      (colIdx.deck >= 0 || colIdx.section >= 0 || colIdx.folder >= 0 || nonEmptyHeaderCount >= 2));

  const score =
    (colIdx.q >= 0 ? 3 : 0) +
    (hasOptColumns ? 4 : 0) +
    (colIdx.distractors.length > 0 ? 3 : 0) +
    (colIdx.options >= 0 ? 2 : 0) +
    (colIdx.correct >= 0 ? 2 : 0) +
    (colIdx.answer >= 0 ? 2 : 0) +
    (colIdx.deck >= 0 ? 1 : 0) +
    (colIdx.section >= 0 ? 1 : 0) +
    (colIdx.folder >= 0 ? 1 : 0);

  return { header, colIdx, lastMappedCol, hasOptColumns, isHeaderRow, score };
}

function expandHierarchySegments(rawSegments: string[]): string[] {
  const out: string[] = [];
  for (const raw of rawSegments) {
    const trimmed = String(raw || '').trim();
    if (!trimmed) continue;
    const parts = trimmed
      .split(/\s*>\s*|\s+[/|]\s+/)
      .map((p) => p.trim())
      .filter(Boolean);
    for (const p of parts) {
      if (p.toLowerCase() === 'general' && rawSegments.length === 1 && parts.length === 1) continue;
      out.push(p);
    }
  }
  return out;
}

function resolveCsvSectionHierarchy(params: {
  rawSegments: string[];
  explicitFolder?: string;
  explicitSubfolder?: string;
  explicitDeck?: string;
  subject?: string;
}): {
  section: string;
  hasExplicitSection: boolean;
  deck?: string;
  hasExplicitDeck?: boolean;
  folder?: string;
  subfolder?: string;
  subject?: string;
} {
  const expFol = (params.explicitFolder || '').trim();
  const expSub = (params.explicitSubfolder || '').trim();
  const expDeck = (params.explicitDeck || '').trim();
  const subj = (params.subject || '').trim();
  const segs = expandHierarchySegments(params.rawSegments);

  if (expDeck) {
    const subParts = [
      ...expandHierarchySegments(expSub ? [expSub] : []),
      ...segs,
    ].filter(
      (p) => p.toLowerCase() !== expFol.toLowerCase() && p.toLowerCase() !== expDeck.toLowerCase()
    );
    const resolvedFol = expFol || (subParts.length > 1 ? subParts[0] : '');
    const resolvedSub = expFol
      ? subParts.join(' / ')
      : subParts.length > 1
      ? subParts.slice(1).join(' / ')
      : '';
    return {
      section: expDeck,
      hasExplicitSection: true,
      deck: expDeck,
      hasExplicitDeck: true,
      ...(resolvedFol ? { folder: resolvedFol } : {}),
      ...(resolvedSub ? { subfolder: resolvedSub } : {}),
      ...(subj ? { subject: subj } : {}),
    };
  }

  if (expFol) {
    const extra = segs.filter((p) => p.toLowerCase() !== expFol.toLowerCase());
    if (extra.length >= 2) {
      const deck = extra[extra.length - 1];
      const sub = [
        ...expandHierarchySegments(expSub ? [expSub] : []),
        ...extra.slice(0, -1),
      ]
        .filter((p) => p.toLowerCase() !== expFol.toLowerCase())
        .join(' / ');
      return {
        section: deck,
        hasExplicitSection: true,
        deck,
        hasExplicitDeck: true,
        folder: expFol,
        ...(sub ? { subfolder: sub } : {}),
        ...(subj ? { subject: subj } : {}),
      };
    }
    if (extra.length === 1) {
      const deck = extra[0];
      return {
        section: deck,
        hasExplicitSection: true,
        deck,
        hasExplicitDeck: true,
        folder: expFol,
        ...(expSub ? { subfolder: expSub } : {}),
        ...(subj ? { subject: subj } : {}),
      };
    }
    return {
      section: expSub || expFol,
      hasExplicitSection: Boolean(expSub || expFol),
      folder: expFol,
      ...(expSub ? { subfolder: expSub } : {}),
      ...(subj ? { subject: subj } : {}),
    };
  }

  if (segs.length === 1) {
    const deck = segs[0];
    return {
      section: deck,
      hasExplicitSection: true,
      deck,
      hasExplicitDeck: true,
      ...(subj ? { subject: subj } : {}),
    };
  }
  if (segs.length === 2) {
    return {
      section: segs[1],
      hasExplicitSection: true,
      deck: segs[1],
      hasExplicitDeck: true,
      folder: segs[0],
      ...(subj ? { subject: subj } : {}),
    };
  }
  if (segs.length >= 3) {
    return {
      section: segs[segs.length - 1],
      hasExplicitSection: true,
      deck: segs[segs.length - 1],
      hasExplicitDeck: true,
      folder: segs[0],
      subfolder: segs.slice(1, -1).join(' / '),
      ...(subj ? { subject: subj } : {}),
    };
  }

  return {
    section: 'General',
    hasExplicitSection: false,
    ...(subj ? { subject: subj } : {}),
  };
}

function parseMcqOrStandardCsv(rawText: string): {
  cards: ParsedQuizCardInput[];
  isMcqCsv: boolean;
} {
  const rows = parseRawCsvRows(rawText);
  if (!rows.length) return { cards: [], isMcqCsv: false };

  // Scan top 5 rows to skip export template banners (e.g. Blooket/Kahoot sheet headers)
  let headerRowIdx = -1;
  let mapped = mapCsvColumns(rows[0]);
  if (mapped.isHeaderRow && mapped.score >= 3) {
    headerRowIdx = 0;
  } else {
    let bestIdx = mapped.isHeaderRow ? 0 : -1;
    let bestScore = mapped.isHeaderRow ? mapped.score : 0;
    const maxScan = Math.min(4, rows.length - 2);
    for (let r = 1; r <= maxScan; r++) {
      const cand = mapCsvColumns(rows[r]);
      if (cand.isHeaderRow && cand.score > bestScore) {
        bestScore = cand.score;
        bestIdx = r;
        mapped = cand;
      }
    }
    if (bestIdx >= 0) {
      headerRowIdx = bestIdx;
    } else if (mapped.isHeaderRow) {
      headerRowIdx = 0;
    }
  }

  const { header, colIdx, lastMappedCol, hasOptColumns, isHeaderRow } = mapped;
  const dataRows = headerRowIdx >= 0 ? rows.slice(headerRowIdx + 1) : rows;
  if (!dataRows.length) return { cards: [], isMcqCsv: false };

  const collectMappedSectionSegments = (r: string[]): string[] => {
    const explicit = colIdx.sections.map((i) => (r[i] || '').trim());
    const lastSecIdx =
      colIdx.sections.length > 0 ? colIdx.sections[colIdx.sections.length - 1] : -1;
    const tailStart =
      lastSecIdx >= 0 && lastSecIdx === lastMappedCol ? lastSecIdx + 1 : r.length;
    const overflow = tailStart < r.length ? r.slice(tailStart).map((c) => (c || '').trim()) : [];
    return [...explicit, ...overflow].filter(Boolean);
  };

  const getRowHierarchy = (r: string[], extraTrailingSegments: string[] = []) => {
    const fol = colIdx.folder >= 0 ? (r[colIdx.folder] || '').trim() : '';
    const subfol = colIdx.subfolder >= 0 ? (r[colIdx.subfolder] || '').trim() : '';
    const subj = colIdx.subject >= 0 ? (r[colIdx.subject] || '').trim() : '';
    const deckVal = colIdx.deck >= 0 ? (r[colIdx.deck] || '').trim() : '';
    const rawSegments =
      colIdx.sections.length > 0 ? collectMappedSectionSegments(r) : extraTrailingSegments;
    return resolveCsvSectionHierarchy({
      rawSegments,
      explicitFolder: fol,
      explicitSubfolder: subfol,
      explicitDeck: deckVal,
      subject: subj,
    });
  };

  // Pattern 1: Explicit Option A..F / Option 1..6 / Choice 1..6 / Answer 1..4 columns
  if (isHeaderRow && hasOptColumns) {
    const qCol = colIdx.q >= 0 ? colIdx.q : 0;
    const activeOptCols = colIdx.opts.filter((idx) => idx >= 0);
    const maxOptCol = Math.max(...activeOptCols);
    const ansCol =
      colIdx.correct >= 0
        ? colIdx.correct
        : colIdx.answer >= 0 && !activeOptCols.includes(colIdx.answer)
        ? colIdx.answer
        : -1;
    const ansHeader = ansCol >= 0 ? header[ansCol] || '' : '';
    const zeroBased =
      /\bindex\b/.test(ansHeader) ||
      (ansCol >= 0 && dataRows.some((r) => /^\s*0\s*$/.test(r[ansCol] || '')));

    const cards: ParsedQuizCardInput[] = [];
    for (const r of dataRows) {
      const question = (r[qCol] || '').trim();
      const rawOptCells = activeOptCols.map((idx) => r[idx] || '');
      const { options: opts, markedIndex } = cleanCsvOptionList(rawOptCells);
      if (!question || opts.length < 2) continue;

      let corrRaw = ansCol >= 0 ? (r[ansCol] || '').trim() : '';

      // If no answer header matched and there is an unnamed trailing column after options (and not section/hierarchy)
      if (
        !corrRaw &&
        ansCol < 0 &&
        markedIndex < 0 &&
        maxOptCol + 1 < r.length &&
        maxOptCol + 1 !== colIdx.deck &&
        !colIdx.sections.includes(maxOptCol + 1) &&
        maxOptCol + 1 !== colIdx.folder &&
        maxOptCol + 1 !== colIdx.subfolder &&
        maxOptCol + 1 !== colIdx.subject
      ) {
        corrRaw = (r[maxOptCol + 1] || '').trim();
      }

      // Preserve positional letter/index lookup against raw option columns when sparse cells leave blanks
      let resolvedIdx = -1;
      let resolvedAns = '';
      if (corrRaw) {
        const cleanPosCorr = stripCorrectMarker(corrRaw).cleanText;
        const posLetter = cleanPosCorr.match(
          /^(?:(?:option|opt|choice|answer|ans|correct(?:\s*(?:option|choice))?)\s*[:=-]?\s*)?(?:\(([A-F])\)|([A-F])(?=$|[.):]|\s+[-–—]\s+))/i
        );
        if (posLetter) {
          const pIdx = (posLetter[1] || posLetter[2]).toUpperCase().charCodeAt(0) - 65;
          const rawCellVal = stripCorrectMarker(rawOptCells[pIdx] || '').cleanText;
          if (rawCellVal) {
            resolvedAns = rawCellVal;
            const compactIdx = opts.findIndex((o) => o === rawCellVal);
            resolvedIdx = compactIdx >= 0 ? compactIdx : Math.min(pIdx, opts.length - 1);
          }
        }
        if (!resolvedAns) {
          const posNum = cleanPosCorr.match(
            /^(?:(?:option|opt|choice|answer|ans|correct(?:\s*(?:option|choice))?)\s*[:=-]?\s*)?([0-6])(?=$|[.):]|\s+[-–—]\s+)/i
          );
          if (posNum) {
            const rawNum = Number(posNum[1]);
            const pIdx = zeroBased || rawNum === 0 ? rawNum : rawNum - 1;
            const rawCellVal = stripCorrectMarker(rawOptCells[pIdx] || '').cleanText;
            if (rawCellVal) {
              resolvedAns = rawCellVal;
              const compactIdx = opts.findIndex((o) => o === rawCellVal);
              resolvedIdx = compactIdx >= 0 ? compactIdx : Math.min(pIdx, opts.length - 1);
            }
          }
        }
      }
      if (!resolvedAns) {
        const resolved = resolveCsvMcqAnswerWithIndex(opts, corrRaw, markedIndex, zeroBased);
        resolvedAns = resolved.answer.trim();
        resolvedIdx = resolved.correctIndex;
      }
      if (!resolvedAns) continue;
      const finalOpts = preserveExactOptions(opts);
      const finalIdx = resolvedIdx >= 0 && resolvedIdx < finalOpts.length ? resolvedIdx : 0;
      const hierarchy = getRowHierarchy(r);
      cards.push({
        question,
        answer: finalOpts[finalIdx] || resolvedAns,
        options: finalOpts,
        correctIndex: finalIdx,
        ...hierarchy,
      });
    }
    return { cards, isMcqCsv: cards.length > 0 };
  }

  // Pattern 1B: Explicit Question + Correct Answer + Distractor 1..N columns (in any column order)
  if (isHeaderRow && colIdx.distractors.length >= 1) {
    const qCol = colIdx.q >= 0 ? colIdx.q : 0;
    const ansCol = colIdx.correct >= 0 ? colIdx.correct : colIdx.answer;
    if (ansCol >= 0) {
      const cards: ParsedQuizCardInput[] = [];
      for (const r of dataRows) {
        const question = (r[qCol] || '').trim();
        const answer = stripCorrectMarker((r[ansCol] || '').trim()).cleanText;
        const { options: distractors } = cleanCsvOptionList(
          colIdx.distractors.map((idx) => r[idx] || '')
        );
        if (!question || !answer) continue;
        const deduped = dedupeOptions([answer, ...distractors], answer);
        const arranged =
          deduped.length >= 2
            ? deterministicShuffle(deduped, `${question}::${answer}`)
            : deduped;
        const correctIdx = arranged.findIndex((o) => o === answer);
        const hierarchy = getRowHierarchy(r);
        cards.push({
          question,
          answer,
          ...(arranged.length >= 2
            ? { options: arranged, correctIndex: correctIdx >= 0 ? correctIdx : 0 }
            : {}),
          ...hierarchy,
        });
      }
      if (cards.length > 0) {
        return { cards, isMcqCsv: cards.some((c) => (c.options?.length || 0) >= 2) };
      }
    }
  }

  // Pattern 2: Options/Choices column (pipe, semicolon, or newline separated inside cell)
  if (isHeaderRow && colIdx.options >= 0) {
    const qCol = colIdx.q >= 0 ? colIdx.q : 0;
    const fallbackAnsCol = [0, 1, 2, 3].find(
      (idx) =>
        idx !== qCol &&
        idx !== colIdx.options &&
        idx !== colIdx.deck &&
        !colIdx.sections.includes(idx) &&
        idx !== colIdx.folder &&
        idx !== colIdx.subfolder &&
        idx !== colIdx.subject
    );
    const aCol =
      colIdx.correct >= 0
        ? colIdx.correct
        : colIdx.answer >= 0
        ? colIdx.answer
        : fallbackAnsCol ?? -1;
    const ansHeader = aCol >= 0 ? header[aCol] || '' : '';
    const zeroBased =
      /\bindex\b/.test(ansHeader) ||
      (aCol >= 0 && dataRows.some((r) => /^\s*0\s*$/.test(r[aCol] || '')));

    const cards: ParsedQuizCardInput[] = [];
    for (const r of dataRows) {
      const question = (r[qCol] || '').trim();
      const splitOpts = (r[colIdx.options] || '')
        .split(/\s*(?:\|\|?|[;\n])\s*/)
        .map((s) => s.trim())
        .filter(Boolean);
      const { options: rawOpts, markedIndex } = cleanCsvOptionList(splitOpts);
      const rawAnsCell = aCol >= 0 ? (r[aCol] || '').trim() : '';
      const resolved =
        rawOpts.length >= 2
          ? resolveCsvMcqAnswerWithIndex(rawOpts, rawAnsCell, markedIndex, zeroBased)
          : { answer: stripCorrectMarker(rawAnsCell).cleanText, correctIndex: -1 };
      if (!question || !resolved.answer) continue;

      const finalOpts = rawOpts.length >= 2 ? preserveExactOptions(rawOpts) : undefined;
      const finalIdx =
        finalOpts && resolved.correctIndex >= 0 && resolved.correctIndex < finalOpts.length
          ? resolved.correctIndex
          : finalOpts
          ? 0
          : undefined;
      const hierarchy = getRowHierarchy(r);
      cards.push({
        question,
        answer: finalOpts && typeof finalIdx === 'number' ? finalOpts[finalIdx] : resolved.answer,
        options: finalOpts,
        ...(typeof finalIdx === 'number' ? { correctIndex: finalIdx } : {}),
        ...hierarchy,
      });
    }
    return { cards, isMcqCsv: cards.some((c) => (c.options?.length || 0) >= 2) };
  }

  // Pattern 3: Headerless (or custom multi-option) 4..8+ column MCQ CSV (ignore trailing empty Excel columns!)
  const trimmedDataRows = dataRows.map(trimTrailingEmptyCells);
  const nonEmptyHeaderCols = header.filter(Boolean).length;
  const isStandardMappedNoMcq =
    isHeaderRow &&
    colIdx.q >= 0 &&
    (colIdx.answer >= 0 || colIdx.correct >= 0) &&
    !hasOptColumns &&
    colIdx.distractors.length === 0 &&
    colIdx.options < 0;

  const looksLikeMultiCol = trimmedDataRows.some((r) => r.length >= 4);
  if (looksLikeMultiCol && !isStandardMappedNoMcq && (!isHeaderRow || nonEmptyHeaderCols >= 5)) {
    // Detect leading numeric question-number column (#, Question, Opt1, Opt2...)
    const hasLeadingNumCol =
      trimmedDataRows.length >= 2 &&
      trimmedDataRows.every((r) => r.length >= 5 && /^\d{1,4}[.)]?$/.test(r[0] || ''));

    const cards: ParsedQuizCardInput[] = [];
    for (let rIdx = 0; rIdx < dataRows.length; rIdx++) {
      const rawRow = dataRows[rIdx];
      const r = hasLeadingNumCol ? trimmedDataRows[rIdx].slice(1) : trimmedDataRows[rIdx];
      const question = (r[0] || '').trim();
      if (!question) continue;
      const cells = r.slice(1).map((c) => String(c || '').trim());
      const c1 = cells[0] || '';
      const c2 = cells[1] || '';

      // Check if col 1 has pipe-separated choices
      if (c1.includes('|') && c2) {
        const { options: opts, markedIndex } = cleanCsvOptionList(c1.split('|'));
        const resolved =
          opts.length >= 2
            ? resolveCsvMcqAnswerWithIndex(opts, c2, markedIndex)
            : { answer: stripCorrectMarker(c2).cleanText, correctIndex: -1 };
        if (resolved.answer) {
          const finalOpts = opts.length >= 2 ? preserveExactOptions(opts) : undefined;
          const finalIdx =
            finalOpts && resolved.correctIndex >= 0 ? resolved.correctIndex : finalOpts ? 0 : undefined;
          const hierarchy = getRowHierarchy(rawRow, cells.slice(2));
          cards.push({
            question,
            answer: finalOpts && typeof finalIdx === 'number' ? finalOpts[finalIdx] : resolved.answer,
            ...(finalOpts ? { options: finalOpts, correctIndex: finalIdx } : {}),
            ...hierarchy,
          });
        }
        continue;
      }

      if (c2.includes('|') && c1) {
        const { options: opts, markedIndex } = cleanCsvOptionList(c2.split('|'));
        const resolved =
          opts.length >= 2
            ? resolveCsvMcqAnswerWithIndex(opts, c1, markedIndex)
            : { answer: stripCorrectMarker(c1).cleanText, correctIndex: -1 };
        if (resolved.answer) {
          const finalOpts = opts.length >= 2 ? preserveExactOptions(opts) : undefined;
          const finalIdx =
            finalOpts && resolved.correctIndex >= 0 ? resolved.correctIndex : finalOpts ? 0 : undefined;
          const hierarchy = getRowHierarchy(rawRow, cells.slice(2));
          cards.push({
            question,
            answer: finalOpts && typeof finalIdx === 'number' ? finalOpts[finalIdx] : resolved.answer,
            ...(finalOpts ? { options: finalOpts, correctIndex: finalIdx } : {}),
            ...hierarchy,
          });
        }
        continue;
      }

      // Detect trailing A-F / 0-6 answer key after 2..6 option columns
      let keyPos = -1;
      for (let idx = Math.min(cells.length - 1, 6); idx >= 2; idx--) {
        const val = cells[idx];
        if (!val) continue;
        if (
          /^(?:(?:option|opt|choice)\s*)?(?:\([A-F]\)|[A-F][.):]?|[0-6])$/i.test(val) &&
          cells.slice(0, idx).filter(Boolean).length >= 2
        ) {
          keyPos = idx;
          break;
        }
      }

      if (keyPos >= 2) {
        const { options: opts, markedIndex } = cleanCsvOptionList(cells.slice(0, keyPos));
        if (opts.length >= 2) {
          const resolved = resolveCsvMcqAnswerWithIndex(opts, cells[keyPos], markedIndex);
          const finalOpts = preserveExactOptions(opts);
          const finalIdx = resolved.correctIndex >= 0 ? resolved.correctIndex : 0;
          const hierarchy = getRowHierarchy(rawRow, cells.slice(keyPos + 1));
          if (finalOpts[finalIdx]) {
            cards.push({
              question,
              answer: finalOpts[finalIdx],
              options: finalOpts,
              correctIndex: finalIdx,
              ...hierarchy,
            });
          }
          continue;
        }
      }

      // Check if an option cell itself carries * / ✓ / [correct]
      const markedCheck = cleanCsvOptionList(cells.slice(0, 6));
      if (markedCheck.options.length >= 2 && markedCheck.markedIndex >= 0) {
        const finalOpts = preserveExactOptions(markedCheck.options);
        const ans = finalOpts[markedCheck.markedIndex]?.trim() || '';
        const hierarchy = getRowHierarchy(rawRow, cells.slice(markedCheck.options.length));
        if (ans) {
          cards.push({
            question,
            answer: ans,
            options: finalOpts,
            correctIndex: markedCheck.markedIndex,
            ...hierarchy,
          });
        }
        continue;
      }

      // Question, CorrectAnswer, Distractor1, Distractor2 [, Distractor3] [, Section...]
      const nonEmptyRest = cells.filter(Boolean);
      if (nonEmptyRest.length >= 3 && c1 && c2 && (cells[2] || '')) {
        const cleanAns = stripCorrectMarker(c1).cleanText.trim();
        const rawDistractors = cleanCsvOptionList([c1, c2, cells[2], cells[3] || ''].filter(Boolean)).options;
        const deduped = dedupeOptions(rawDistractors, cleanAns);
        const arranged =
          deduped.length >= 2
            ? deterministicShuffle(deduped, `${question}::${cleanAns}`)
            : deduped;
        const correctIdx = arranged.findIndex((o) => o === cleanAns);
        const trailingSegs = cells[3] && !cells[4] ? [] : cells.slice(4);
        const hierarchy = getRowHierarchy(rawRow, trailingSegs);
        if (cleanAns) {
          cards.push({
            question,
            answer: cleanAns,
            options: arranged,
            correctIndex: correctIdx >= 0 ? correctIdx : 0,
            ...hierarchy,
          });
        }
        continue;
      }

      if (c1) {
        const cleanAns = stripCorrectMarker(c1).cleanText.trim();
        const hierarchy = getRowHierarchy(rawRow, cells.slice(1));
        if (cleanAns) {
          cards.push({
            question,
            answer: cleanAns,
            ...hierarchy,
          });
        }
      }
    }
    const mcqCount = cards.filter((c) => (c.options?.length || 0) >= 2).length;
    if (cards.length > 0) {
      return { cards, isMcqCsv: mcqCount > 0 };
    }
  }

  // Standard mapped or 2-3+ column CSV
  const qCol = isHeaderRow && colIdx.q >= 0 ? colIdx.q : 0;
  const aCol =
    isHeaderRow && colIdx.answer >= 0
      ? colIdx.answer
      : isHeaderRow && colIdx.correct >= 0
      ? colIdx.correct
      : qCol === 0
      ? 1
      : 0;

  const standardCards: ParsedQuizCardInput[] = dataRows
    .map((r) => {
      const extraSegs = !isHeaderRow ? r.slice(2).map((c) => (c || '').trim()).filter(Boolean) : [];
      const hierarchy = getRowHierarchy(r, extraSegs);
      return {
        question: (r[qCol] || '').trim(),
        answer: (r[aCol] || '').trim(),
        ...hierarchy,
      };
    })
    .filter((c) => c.question && c.answer);

  return { cards: standardCards, isMcqCsv: false };
}

function hasExplicitCsvHeader(input: string): boolean {
  const cleaned = cleanInvisibleChars(input).trimStart();
  const firstLine = cleaned.split(/\r?\n/, 1)[0] || '';
  if (/^\s*sep=[,;\t|]\s*$/i.test(firstLine)) return true;

  const rows = parseRawCsvRows(cleaned);
  if (rows.length < 2) return false;

  const scanLimit = Math.min(5, rows.length - 1);
  for (let i = 0; i < scanLimit; i++) {
    const m = mapCsvColumns(rows[i]);
    if (m.isHeaderRow && m.score >= 3) return true;
  }
  return false;
}

function looksLikeStructuredDelimitedCsv(input: string): boolean {
  if (hasExplicitCsvHeader(input)) return true;

  const cleaned = cleanInvisibleChars(input).trimStart();
  const rows = parseRawCsvRows(cleaned);
  if (rows.length < 2) return false;

  // Headerless multi-column CSV/TSV with consistent trimmed column width (>= 3 non-empty cols; allows variable trailing Section hierarchy columns)
  const sample = rows.slice(0, Math.min(6, rows.length)).map(trimTrailingEmptyCells);
  const widths = sample.map((r) => r.length);
  const minW = Math.min(...widths);
  const maxW = Math.max(...widths);
  return minW >= 3 && maxW - minW <= 4;
}

/**
 * Unified parser supporting:
 * 1) Multiple-choice CSV/TSV/semicolon (`Question, A, B, C, D, Correct, Section`, `Option 1..6`, Blooket/Kahoot/Quizizz, `Correct Answer + Distractor 1..4`, or `Options` cell)
 * 2) Structured pasted MCQ blocks (`Q: ...`, `A) ... *`, `B) ...`, `Answer: B`, `Section: ...`)
 * 3) Standard flashcard CSV (`Question, Answer, Section`)
 */
export function parseQuizInputText(rawText: string): QuizParseResult {
  const input = cleanInvisibleChars(rawText).trim();
  if (!input) {
    return { cards: [], formatDetected: 'empty', mcqCount: 0 };
  }

  const hasMcqOptionLines =
    /^(?:[-•]\s*)?(?:\*\*)?(?:\*(?!\*)\s*)?(?:\([A-F]\)|[A-F][):]|[A-F]\.\s)\s*\S+/im.test(
      input
    ) &&
    /^(?:[-•]\s*)?(?:\*\*)?(?:\*(?!\*)\s*)?(?:\([B-F]\)|[B-F][):]|[B-F]\.\s)\s*\S+/im.test(
      input
    );

  // Detect whether pasted input looks like structured MCQ text blocks
  const hasMcqTextMarkers =
    /^(?:[-•]\s*)?(?:\*\*)?(?:q(?:uestion)?\s*\d*\s*[:.)-]|\d{1,3}[.)])\s*\S+/im.test(input) ||
    hasMcqOptionLines ||
    /^(?:[-•]\s*)?(?:\*\*)?(?:answer|ans|correct(?:\s*(?:answer|option|choice))?|solution)\s*[:=-]\s*\S+/im.test(
      input
    );

  // Prioritize structured MCQ text blocks when A)/B) options are clearly on lines and no explicit CSV header exists
  // (prevents commas inside MCQ choices/questions from triggering headerless CSV detection)
  if (hasMcqOptionLines && !hasExplicitCsvHeader(input)) {
    const textCards = parseMcqTextBlocks(input);
    const textMcqCount = textCards.filter((c) => (c.options?.length || 0) >= 2).length;
    if (textMcqCount > 0) {
      return {
        cards: textCards,
        formatDetected: 'mcq-text',
        mcqCount: textMcqCount,
      };
    }
  }

  // Try structured CSV/TSV when rows/headers match delimited tabular data
  if (looksLikeStructuredDelimitedCsv(input)) {
    const csvRes = parseMcqOrStandardCsv(input);
    if (csvRes.cards.length > 0) {
      const mcqCount = csvRes.cards.filter((c) => (c.options?.length || 0) >= 2).length;
      return {
        cards: csvRes.cards,
        formatDetected: csvRes.isMcqCsv ? 'mcq-csv' : 'csv',
        mcqCount,
      };
    }
  }

  if (hasMcqTextMarkers) {
    const textCards = parseMcqTextBlocks(input);
    if (textCards.length > 0) {
      const mcqCount = textCards.filter((c) => (c.options?.length || 0) >= 2).length;
      return {
        cards: textCards,
        formatDetected: mcqCount > 0 ? 'mcq-text' : 'csv',
        mcqCount,
      };
    }
  }

  const csvRes = parseMcqOrStandardCsv(input);
  if (csvRes.cards.length > 0) {
    const mcqCount = csvRes.cards.filter((c) => (c.options?.length || 0) >= 2).length;
    return {
      cards: csvRes.cards,
      formatDetected: csvRes.isMcqCsv ? 'mcq-csv' : 'csv',
      mcqCount,
    };
  }

  return { cards: [], formatDetected: 'empty', mcqCount: 0 };
}

function hashSeed(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function cryptoRandomInt(maxExclusive: number): number {
  const max = Math.floor(maxExclusive);
  if (max <= 1) return 0;
  const cryptoObj = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined;
  if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
    const limit = Math.floor(0x100000000 / max) * max;
    const buf = new Uint32Array(1);
    while (true) {
      cryptoObj.getRandomValues(buf);
      const val = buf[0];
      if (val < limit) return val % max;
    }
  }
  return Math.floor(Math.random() * max);
}

export function cryptoShuffle<T>(arr: readonly T[]): T[] {
  const copy = [...arr];
  const n = copy.length;
  if (n <= 1) return copy;
  const cryptoObj = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined;
  if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
    const buf = new Uint32Array(n);
    cryptoObj.getRandomValues(buf);
    for (let i = n - 1; i > 0; i--) {
      const span = i + 1;
      const limit = Math.floor(0x100000000 / span) * span;
      const raw = buf[i];
      const j = raw < limit ? raw % span : cryptoRandomInt(span);
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export function deterministicShuffle<T>(arr: T[], seed?: string): T[] {
  if (!seed) {
    return cryptoShuffle(arr);
  }
  const copy = [...arr];
  let s = hashSeed(seed);
  const nextRand = () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(nextRand() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function buildFallbackDistractors(officialAnswer: string): string[] {
  const trimmed = officialAnswer.trim();
  const distractors: string[] = [];

  // Year distractors
  const yearMatch = trimmed.match(/\b(1[0-9]{3}|20[0-9]{2})\b/);
  if (yearMatch) {
    const yr = Number(yearMatch[1]);
    for (const delta of [-4, 3, 10, -10]) {
      distractors.push(trimmed.replace(yearMatch[1], String(yr + delta)));
    }
  }

  // Numeric distractors
  const numMatch = trimmed.match(/(-?\d+(?:\.\d+)?)/);
  if (numMatch && !yearMatch) {
    const num = Number(numMatch[1]);
    if (Number.isFinite(num)) {
      const deltas = num >= 20 ? [-10, 10, 25, -5] : [1, 2, -1, 4];
      for (const d of deltas) {
        const nextVal = Math.max(0, Math.round((num + d) * 100) / 100);
        if (nextVal !== num) {
          distractors.push(trimmed.replace(numMatch[1], String(nextVal)));
        }
      }
    }
  }

  const generic = [
    'None of the above',
    'Both A and B',
    'Not directly related',
    'Reverse process',
    'External equilibrium factor',
  ];
  for (const g of generic) {
    distractors.push(g);
  }

  return distractors;
}

function scoreDistractorSimilarity(official: string, candidate: string, sameSection: boolean): number {
  let score = sameSection ? 10 : 0;
  const offPlain = stripInlineMarkersForMatch(official);
  const candPlain = stripInlineMarkersForMatch(candidate);

  const offYear = /\b(?:1\d{3}|20\d{2})\b/.test(offPlain);
  const candYear = /\b(?:1\d{3}|20\d{2})\b/.test(candPlain);
  if (offYear && candYear) score += 12;
  else if (offYear !== candYear) score -= 4;

  const offNum = /\d/.test(offPlain);
  const candNum = /\d/.test(candPlain);
  if (offNum && candNum) score += 7;
  else if (offNum !== candNum) score -= 2;

  const unitRe = /\b(?:%|kg|g|mg|m|cm|mm|km|s|ms|mol|j|kj|w|v|a|hz|°c|pa|atm|n)\b/i;
  const offUnit = offPlain.match(unitRe)?.[0]?.toLowerCase();
  const candUnit = candPlain.match(unitRe)?.[0]?.toLowerCase();
  if (offUnit && candUnit && offUnit === candUnit) score += 5;

  const offWords = offPlain.split(/\s+/).filter(Boolean).length;
  const candWords = candPlain.split(/\s+/).filter(Boolean).length;
  const wordDiff = Math.abs(offWords - candWords);
  if (wordDiff === 0) score += 5;
  else if (wordDiff === 1) score += 3;
  else if (wordDiff >= 4) score -= 2;

  const lenRatio =
    Math.min(offPlain.length, candPlain.length) / Math.max(1, offPlain.length, candPlain.length);
  score += Math.round(lenRatio * 4);

  const offAcronym = /^[A-Z0-9]{2,8}$/.test(offPlain);
  const candAcronym = /^[A-Z0-9]{2,8}$/.test(candPlain);
  if (offAcronym && candAcronym) score += 4;

  return score;
}

/**
 * Builds MCQ choices for a question and shuffles their order on every quiz session
 * so the correct answer moves to a fresh slot every time (preserving authored option texts/counts).
 */
export function buildMcqChoices(
  cards: Array<{ question: string; answer: string; section?: string; options?: string[] }>,
  cardIndex: number,
  seed?: string
): string[] {
  const card = cards[cardIndex];
  if (!card) return [];

  if (Array.isArray(card.options) && card.options.length >= 2) {
    const exactOpts = preserveExactOptions(card.options);
    if (exactOpts.length >= 2) {
      return seed ? deterministicShuffle(exactOpts, seed) : cryptoShuffle(exactOpts);
    }
  }

  const official = String(card.answer || '').trim();
  if (!official) return [];

  const usedKeys = new Set<string>([normalizeForFastCheck(official) || official.toLowerCase()]);
  const distractors: string[] = [];

  const tryAddDistractor = (candidate: string) => {
    const clean = String(candidate || '').trim();
    if (!clean) return;
    const key = normalizeForFastCheck(clean) || clean.toLowerCase();
    if (usedKeys.has(key)) return;
    if (fastLocalQuizCheck(clean, official)) return;
    usedKeys.add(key);
    distractors.push(clean);
  };

  // Rank deck candidates by structural/domain similarity + section match (bounded sample keeps O(1) per card)
  const cardSec = (card.section || '').trim().toLowerCase();
  const MAX_SAMPLE = 42;
  let sampled: Array<{ answer: string; sameSection: boolean; idx: number }>;

  if (cards.length <= MAX_SAMPLE + 1) {
    const rawCandidates: Array<{ answer: string; sameSection: boolean; idx: number }> = [];
    for (let i = 0; i < cards.length; i++) {
      if (i === cardIndex) continue;
      const ans = cards[i].answer;
      if (!ans?.trim()) continue;
      rawCandidates.push({
        answer: ans,
        sameSection: (cards[i].section || '').trim().toLowerCase() === cardSec,
        idx: i,
      });
    }
    sampled = seed ? deterministicShuffle(rawCandidates, `${seed}:pool`) : cryptoShuffle(rawCandidates);
  } else {
    // Fast bounded random/seeded sampling without shuffling or scanning all N cards
    sampled = [];
    const picked = new Set<number>([cardIndex]);
    const sameSecList: number[] = [];
    for (let i = 0; i < cards.length && sameSecList.length < 60; i++) {
      if (i !== cardIndex && cards[i].answer?.trim() && (cards[i].section || '').trim().toLowerCase() === cardSec) {
        sameSecList.push(i);
      }
    }
    let s = seed ? hashSeed(`${seed}:pool`) : (Math.random() * 0xffffffff) >>> 0;
    const nextIdx = (limit: number) => {
      s = (Math.imul(1664525, s) + 1013904223) >>> 0;
      return s % limit;
    };
    // Pick up to 24 same-section candidates first
    const sameTarget = Math.min(24, sameSecList.length);
    for (let k = 0; k < sameTarget; k++) {
      const pickPos = k + nextIdx(sameSecList.length - k);
      const tmp = sameSecList[k];
      sameSecList[k] = sameSecList[pickPos];
      sameSecList[pickPos] = tmp;
      const idx = sameSecList[k];
      picked.add(idx);
      sampled.push({ answer: cards[idx].answer, sameSection: true, idx });
    }
    // Fill remainder from whole deck
    let attempts = 0;
    while (sampled.length < MAX_SAMPLE && attempts < MAX_SAMPLE * 4) {
      attempts++;
      const idx = nextIdx(cards.length);
      if (picked.has(idx)) continue;
      picked.add(idx);
      const ans = cards[idx].answer;
      if (!ans?.trim()) continue;
      sampled.push({
        answer: ans,
        sameSection: (cards[idx].section || '').trim().toLowerCase() === cardSec,
        idx,
      });
    }
  }

  const ranked = sampled
    .map((entry, tieOrder) => ({
      answer: entry.answer,
      score: scoreDistractorSimilarity(official, entry.answer, entry.sameSection),
      tieOrder,
    }))
    .sort((a, b) => b.score - a.score || a.tieOrder - b.tieOrder);

  for (const cand of ranked) {
    tryAddDistractor(cand.answer);
    if (distractors.length >= 3) break;
  }

  // Clean fallback distractors if the deck has fewer than 4 distinct answers
  if (distractors.length < 3) {
    for (const cand of buildFallbackDistractors(official)) {
      tryAddDistractor(cand);
      if (distractors.length >= 3) break;
    }
  }

  const finalChoices = [official, ...distractors.slice(0, 3)];
  return seed ? deterministicShuffle(finalChoices, seed) : cryptoShuffle(finalChoices);
}

/**
 * Randomly shuffles MCQ choice order (unbiased crypto Fisher-Yates) so the correct answer
 * moves to a fresh slot every time a question or round is presented.
 */
export function shuffleMcqChoices(choices: string[], previousOrder?: string[]): string[] {
  if (!Array.isArray(choices) || choices.length < 2) {
    return Array.isArray(choices) ? [...choices] : [];
  }
  const sameOrder = (a: string[], b?: string[]) =>
    Boolean(b && b.length === a.length && a.every((item, idx) => item === b[idx]));

  for (let attempt = 0; attempt < 6; attempt++) {
    const copy = cryptoShuffle(choices);
    if (!sameOrder(copy, previousOrder)) {
      return copy;
    }
  }
  const rotated = [...choices.slice(1), choices[0]];
  return rotated;
}

export function isMcqSelectionCorrect(selectedAnswer: string, officialAnswer: string): boolean {
  const s = String(selectedAnswer || '').trim();
  const o = String(officialAnswer || '').trim();
  if (!s || !o) return false;
  if (s === o) return true;
  if (s.toLowerCase() === o.toLowerCase()) return true;
  return fastLocalQuizCheck(s, o);
}

export interface McqDeckImportGroup {
  subject: string;
  folder: string;
  title: string;
  cards: ParsedQuizCardInput[];
}

function dedupeFolderSegments(segments: string[]): string[] {
  const result: string[] = [];
  const seenLower = new Set<string>();
  for (const seg of segments) {
    const clean = seg.trim();
    if (!clean) continue;
    const low = clean.toLowerCase();
    if (seenLower.has(low)) continue;
    seenLower.add(low);
    result.push(clean);
  }
  return result;
}

/**
 * Groups parsed MCQ/Q&A cards into separate sub-decks when sub-decks are detected
 * (explicit `Deck:` / CSV `Deck` or `Section` sub-decks, or 2+ distinct `Section:` headings).
 * When sub-decks are detected and `importTitle` is provided, `importTitle` acts as the parent Folder.
 */
export function groupImportedMcqDecks(params: {
  cards: ParsedQuizCardInput[];
  defaultSubject?: string;
  importTitle?: string;
  manualFolder?: string;
}): {
  groups: McqDeckImportGroup[];
  hasSubDecks: boolean;
  distinctDecks: string[];
  distinctFolders: string[];
  distinctSubjects: string[];
} {
  const defaultSubj = (params.defaultSubject || 'General').trim() || 'General';
  const cleanImportTitle = (params.importTitle || '').trim();
  const cleanManualFolder = (params.manualFolder || '').trim();

  const hasExplicitDeckCards = params.cards.some((c) => Boolean(c.hasExplicitDeck && c.deck?.trim()));
  const explicitSectionSet = new Set<string>();
  for (const c of params.cards) {
    const sec = (c.section || '').trim();
    const hasSec =
      c.hasExplicitSection !== undefined ? c.hasExplicitSection : Boolean(sec && sec !== 'General');
    if (hasSec && sec && sec.toLowerCase() !== 'general') {
      explicitSectionSet.add(sec.toLowerCase());
    }
  }
  const hasSubDecks = hasExplicitDeckCards || explicitSectionSet.size >= 2;

  const grouped = new Map<string, McqDeckImportGroup>();

  for (const c of params.cards) {
    const cardSubj = (c.subject || '').trim() || defaultSubj;
    const rawSec = (c.section || '').trim();
    const hasSec =
      c.hasExplicitSection !== undefined
        ? c.hasExplicitSection
        : Boolean(rawSec && rawSec.toLowerCase() !== 'general');

    const rowFolderSegments = [
      ...(c.folder ? c.folder.split(/\s*\/\s*/) : []),
      ...(c.subfolder ? c.subfolder.split(/\s*\/\s*/) : []),
    ]
      .map((s) => s.trim())
      .filter(Boolean);

    const manualFolderSegments = cleanManualFolder
      ? cleanManualFolder
          .split(/\s*\/\s*/)
          .map((s) => s.trim())
          .filter(Boolean)
      : [];

    let deckTitle = '';
    let folderSegments: string[] = [];

    if (hasSubDecks) {
      deckTitle =
        (c.hasExplicitDeck && c.deck?.trim()) ||
        (hasSec ? rawSec : '') ||
        cleanImportTitle ||
        rowFolderSegments[rowFolderSegments.length - 1] ||
        'Imported Quiz';

      folderSegments = dedupeFolderSegments([
        ...manualFolderSegments,
        ...(cleanImportTitle && cleanImportTitle.toLowerCase() !== deckTitle.toLowerCase()
          ? [cleanImportTitle]
          : []),
        ...rowFolderSegments,
      ]);
    } else {
      const fallbackTitle =
        cleanImportTitle ||
        (rowFolderSegments.length ? rowFolderSegments[rowFolderSegments.length - 1] : '') ||
        (hasSec ? rawSec : '') ||
        'Imported Quiz';
      deckTitle = fallbackTitle;
      folderSegments = dedupeFolderSegments([...manualFolderSegments, ...rowFolderSegments]);
    }

    const resolvedFolder = folderSegments.join(' / ');
    const gKey = `${cardSubj.toLowerCase()}:::${resolvedFolder.toLowerCase()}:::${deckTitle.toLowerCase()}`;
    if (!grouped.has(gKey)) {
      grouped.set(gKey, {
        subject: cardSubj,
        folder: resolvedFolder,
        title: deckTitle,
        cards: [],
      });
    }
    grouped.get(gKey)!.cards.push(c);
  }

  const groups = Array.from(grouped.values());
  const distinctDecks = Array.from(new Set(groups.map((g) => g.title).filter(Boolean)));
  const distinctFolders = Array.from(new Set(groups.map((g) => g.folder).filter(Boolean)));
  const distinctSubjects = Array.from(new Set(groups.map((g) => g.subject).filter(Boolean)));

  return {
    groups,
    hasSubDecks,
    distinctDecks,
    distinctFolders,
    distinctSubjects,
  };
}

