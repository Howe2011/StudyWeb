/**
 * Shared typed, validated structured artifact schema for StudyWeb AI Workspace.
 *
 * Used identically on the server (when validating structured output from a future
 * compliant AI provider before streaming `event: artifact`) and on the frontend
 * (before rendering editable preview cards).
 *
 * Artifacts are NEVER auto-saved to StudyWeb. They always require explicit user
 * review and approval inside AssistantArtifactPreview.
 */

import type { NoteBlockV2 } from '../types.ts';
import { validateGeneratedNoteBlocks } from './notesAiIntelligence.ts';

export type AssistantArtifactMode = 'auto' | 'none' | 'note' | 'flashcards' | 'mcq';

export const AUTO_ARTIFACT_START_TAG = '<<<STUDYWEB_ARTIFACT_JSON>>>';
export const AUTO_ARTIFACT_END_TAG = '<<<END_STUDYWEB_ARTIFACT_JSON>>>';

export interface StructuredNoteSectionPayload {
  heading: string;
  points: string[];
}

export interface StructuredNoteKeyTermPayload {
  term: string;
  definition: string;
}

export interface StructuredNotePayload {
  type: 'note';
  title: string;
  summary: string;
  sections: StructuredNoteSectionPayload[];
  keyTerms: StructuredNoteKeyTermPayload[];
  examTip?: string;
  workedExample?: string;
  blocks?: NoteBlockV2[];
  blockWarnings?: string[];
}

export interface StructuredFlashcardItemPayload {
  q: string;
  a: string;
}

export interface StructuredFlashcardsPayload {
  type: 'flashcards';
  title: string;
  deckName: string;
  cards: StructuredFlashcardItemPayload[];
}

export interface StructuredMcqItemPayload {
  question: string;
  options: string[];
  correctIndex: number;
  explanation: string;
  difficulty: 'easy' | 'medium' | 'hard';
}

export interface StructuredMcqPayload {
  type: 'mcq';
  title: string;
  deckTitle: string;
  subject: string;
  questions: StructuredMcqItemPayload[];
}

export type StructuredArtifactPayload =
  | StructuredNotePayload
  | StructuredFlashcardsPayload
  | StructuredMcqPayload;

export type ArtifactValidationResult =
  | { ok: true; payload: StructuredArtifactPayload }
  | { ok: false; error: string };

const MAX_TITLE_LEN = 200;
const MAX_TEXT_LEN = 12_000;
const MAX_SECTIONS = 40;
const MAX_POINTS_PER_SECTION = 60;
const MAX_KEY_TERMS = 60;
const MAX_FLASHCARDS = 100;
const MAX_MCQS = 60;
const MAX_OPTIONS = 6;

function cleanText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/\r\n/g, '\n').trim().slice(0, maxLen);
}

/**
 * Validate and normalize an arbitrary structured artifact payload.
 * Rejects malformed or empty payloads instead of silently passing bad data.
 */
export function validateStructuredArtifact(raw: unknown): ArtifactValidationResult {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, error: 'Artifact payload must be an object.' };
  }
  const obj = raw as Record<string, unknown>;
  const type = obj.type;

  if (type === 'note') {
    const title = cleanText(obj.title, MAX_TITLE_LEN);
    if (!title) return { ok: false, error: 'Note artifact requires a non-empty title.' };

    // Optional native StudyWeb NoteBlockV2[] blocks (preferred over plain Markdown)
    let validatedBlocks: NoteBlockV2[] | undefined;
    let blockWarnings: string[] | undefined;
    if (obj.blocks !== undefined) {
      const checked = validateGeneratedNoteBlocks(obj.blocks);
      if (!checked.ok && checked.errors.length > 0 && checked.blocks.length === 0) {
        return { ok: false, error: `Invalid note blocks: ${checked.errors[0]}` };
      }
      if (checked.errors.length > 0) {
        return { ok: false, error: `Invalid note blocks: ${checked.errors[0]}` };
      }
      if (checked.blocks.length > 0) {
        validatedBlocks = checked.blocks;
      }
      if (checked.warnings.length > 0) {
        blockWarnings = checked.warnings;
      }
    }

    const sections: StructuredNoteSectionPayload[] = [];
    if (Array.isArray(obj.sections)) {
      for (const rawSec of obj.sections.slice(0, MAX_SECTIONS)) {
        if (!rawSec || typeof rawSec !== 'object') continue;
        const s = rawSec as Record<string, unknown>;
        const heading = cleanText(s.heading, 160);
        const points = Array.isArray(s.points)
          ? s.points.map((p) => cleanText(p, MAX_TEXT_LEN)).filter(Boolean).slice(0, MAX_POINTS_PER_SECTION)
          : [];
        if (heading && points.length > 0) {
          sections.push({ heading, points });
        }
      }
    } else if (!validatedBlocks) {
      return { ok: false, error: 'Note artifact requires either a blocks array or a sections array.' };
    }

    const keyTerms: StructuredNoteKeyTermPayload[] = [];
    if (Array.isArray(obj.keyTerms)) {
      const seenTerms = new Set<string>();
      for (const rawKt of obj.keyTerms.slice(0, MAX_KEY_TERMS)) {
        if (!rawKt || typeof rawKt !== 'object') continue;
        const k = rawKt as Record<string, unknown>;
        const term = cleanText(k.term, 120);
        const definition = cleanText(k.definition, 1200);
        if (!term || !definition) continue;
        const norm = term.toLowerCase();
        if (seenTerms.has(norm)) continue;
        seenTerms.add(norm);
        keyTerms.push({ term, definition });
      }
    }

    const summary = cleanText(obj.summary, 2000);
    const examTip = cleanText(obj.examTip, 1500) || undefined;
    const workedExample = cleanText(obj.workedExample, 3000) || undefined;

    if (!validatedBlocks && sections.length === 0 && !summary && keyTerms.length === 0) {
      return { ok: false, error: 'Note artifact must contain native blocks or at least one section, summary, or key term.' };
    }

    return {
      ok: true,
      payload: {
        type: 'note',
        title,
        summary,
        sections,
        keyTerms,
        ...(examTip ? { examTip } : {}),
        ...(workedExample ? { workedExample } : {}),
        ...(validatedBlocks ? { blocks: validatedBlocks } : {}),
        ...(blockWarnings ? { blockWarnings } : {}),
      },
    };
  }

  if (type === 'flashcards') {
    const title = cleanText(obj.title, MAX_TITLE_LEN);
    const deckName = cleanText(obj.deckName, 120) || title;
    if (!title) return { ok: false, error: 'Flashcards artifact requires a non-empty title.' };
    if (!Array.isArray(obj.cards) || obj.cards.length === 0) {
      return { ok: false, error: 'Flashcards artifact requires a non-empty cards array.' };
    }

    const cards: StructuredFlashcardItemPayload[] = [];
    const seen = new Set<string>();
    for (const rawCard of obj.cards.slice(0, MAX_FLASHCARDS)) {
      if (!rawCard || typeof rawCard !== 'object') continue;
      const c = rawCard as Record<string, unknown>;
      const q = cleanText(c.q, 2000);
      const a = cleanText(c.a, 2000);
      if (!q || !a) continue;
      const key = `${q.toLowerCase()}::${a.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      cards.push({ q, a });
    }

    if (cards.length === 0) {
      return { ok: false, error: 'Flashcards artifact contains no valid question/answer pairs.' };
    }

    return {
      ok: true,
      payload: { type: 'flashcards', title, deckName, cards },
    };
  }

  if (type === 'mcq') {
    const title = cleanText(obj.title, MAX_TITLE_LEN);
    const deckTitle = cleanText(obj.deckTitle, 140) || title;
    const subject = cleanText(obj.subject, 100) || 'General';
    if (!title) return { ok: false, error: 'MCQ artifact requires a non-empty title.' };
    if (!Array.isArray(obj.questions) || obj.questions.length === 0) {
      return { ok: false, error: 'MCQ artifact requires a non-empty questions array.' };
    }

    const questions: StructuredMcqItemPayload[] = [];
    const seenQuestions = new Set<string>();
    for (const rawQ of obj.questions.slice(0, MAX_MCQS)) {
      if (!rawQ || typeof rawQ !== 'object') continue;
      const qObj = rawQ as Record<string, unknown>;
      const question = cleanText(qObj.question, 2000);
      if (!question) continue;
      const normQ = question.toLowerCase().replace(/\s+/g, ' ');
      if (seenQuestions.has(normQ)) continue;

      if (!Array.isArray(qObj.options)) continue;
      const options = qObj.options
        .map((o) => cleanText(o, 600))
        .filter(Boolean)
        .slice(0, MAX_OPTIONS);
      if (options.length < 2) continue;

      const rawIdx = Number(qObj.correctIndex);
      if (!Number.isInteger(rawIdx) || rawIdx < 0 || rawIdx >= options.length) {
        return {
          ok: false,
          error: `MCQ "${question.slice(0, 48)}" has an out-of-range correctIndex.`,
        };
      }

      const difficulty: 'easy' | 'medium' | 'hard' =
        qObj.difficulty === 'easy' || qObj.difficulty === 'hard' ? qObj.difficulty : 'medium';
      const explanation = cleanText(qObj.explanation, 2000);

      seenQuestions.add(normQ);
      questions.push({
        question,
        options,
        correctIndex: rawIdx,
        explanation,
        difficulty,
      });
    }

    if (questions.length === 0) {
      return { ok: false, error: 'MCQ artifact contains no valid questions with options.' };
    }

    return {
      ok: true,
      payload: { type: 'mcq', title, deckTitle, subject, questions },
    };
  }

  return { ok: false, error: 'Artifact type must be "note", "flashcards", or "mcq".' };
}

/**
 * Convert a validated StructuredNotePayload into clean Markdown for StudyWeb's
 * editable note preview while preserving summary, sections, key terms, exam tip,
 * and worked example labels.
 */
export function structuredNotePayloadToMarkdown(payload: StructuredNotePayload): string {
  const parts: string[] = [];
  if (payload.summary) {
    parts.push(`Summary: ${payload.summary}`);
  }
  for (const sec of payload.sections) {
    parts.push(`## ${sec.heading}`);
    for (const pt of sec.points) {
      parts.push(pt.startsWith('#') || pt.startsWith('|') || pt.startsWith('```') ? pt : `- ${pt}`);
    }
  }
  if (payload.keyTerms.length > 0) {
    parts.push('## Key Terms');
    for (const kt of payload.keyTerms) {
      parts.push(`- **${kt.term}**: ${kt.definition}`);
    }
  }
  if (payload.examTip) {
    parts.push(`Exam Tip: ${payload.examTip}`);
  }
  if (payload.workedExample) {
    parts.push(`Worked Example: ${payload.workedExample}`);
  }
  return parts.join('\n\n').trim();
}

/**
 * JSON Schema contracts exported so any future compliant server-side provider
 * adapter can request strict structured output without altering StudyWeb's UI.
 */
export const ARTIFACT_JSON_SCHEMAS = {
  note: {
    type: 'object',
    required: ['type', 'title'],
    properties: {
      type: { const: 'note' },
      title: { type: 'string' },
      summary: { type: 'string' },
      sections: {
        type: 'array',
        items: {
          type: 'object',
          required: ['heading', 'points'],
          properties: {
            heading: { type: 'string' },
            points: { type: 'array', items: { type: 'string' } },
          },
        },
      },
      keyTerms: {
        type: 'array',
        items: {
          type: 'object',
          required: ['term', 'definition'],
          properties: {
            term: { type: 'string' },
            definition: { type: 'string' },
          },
        },
      },
      examTip: { type: 'string' },
      workedExample: { type: 'string' },
      blocks: {
        type: 'array',
        description:
          'Preferred native StudyWeb NoteBlockV2 blocks (heading, paragraph, bullet, numbered, checklist, callout, table, math, code, flow, collapsible, link, divider). Never invent image URLs.',
        items: {
          type: 'object',
          properties: {
            type: { type: 'string' },
            text: { type: 'string' },
            level: { type: 'integer' },
            indent: { type: 'integer' },
            index: { type: 'integer' },
            tone: { type: 'string' },
            title: { type: 'string' },
            body: { type: 'string' },
            checked: { type: 'boolean' },
            defaultOpen: { type: 'boolean' },
            language: { type: 'string' },
            code: { type: 'string' },
            latex: { type: 'string' },
            display: { type: 'boolean' },
            url: { type: 'string' },
            label: { type: 'string' },
            note: { type: 'string' },
            caption: { type: 'string' },
            steps: { type: 'array', items: { type: 'string' } },
            headers: { type: 'array', items: { type: 'string' } },
            rows: { type: 'array', items: { type: 'array', items: { type: 'string' } } },
          },
        },
      },
    },
  },
  flashcards: {
    type: 'object',
    required: ['type', 'title', 'deckName', 'cards'],
    properties: {
      type: { const: 'flashcards' },
      title: { type: 'string' },
      deckName: { type: 'string' },
      cards: {
        type: 'array',
        items: {
          type: 'object',
          required: ['q', 'a'],
          properties: { q: { type: 'string' }, a: { type: 'string' } },
        },
      },
    },
  },
  mcq: {
    type: 'object',
    required: ['type', 'title', 'deckTitle', 'subject', 'questions'],
    properties: {
      type: { const: 'mcq' },
      title: { type: 'string' },
      deckTitle: { type: 'string' },
      subject: { type: 'string' },
      questions: {
        type: 'array',
        items: {
          type: 'object',
          required: ['question', 'options', 'correctIndex', 'explanation', 'difficulty'],
          properties: {
            question: { type: 'string' },
            options: { type: 'array', items: { type: 'string' }, minItems: 2, maxItems: 6 },
            correctIndex: { type: 'integer', minimum: 0 },
            explanation: { type: 'string' },
            difficulty: { type: 'string', enum: ['easy', 'medium', 'hard'] },
          },
        },
      },
    },
  },
} as const;

export const AUTO_OUTPUT_SYSTEM_INSTRUCTION = `Output format (Auto mode — decide in this single reply):
- For normal explanations, questions, comparisons, tutoring, brainstorming, or conversational replies: answer directly in clear, natural Markdown (headings, bullets, tables, code blocks, KaTeX math). Do NOT wrap ordinary answers in JSON or artifact tags.
- Only when the user asks to create/generate structured StudyWeb resources (revision notes to save, flashcards, or MCQs / quiz questions), write at most a brief 1–2 sentence intro in Markdown and then emit one or more validated JSON blocks wrapped EXACTLY in:
${AUTO_ARTIFACT_START_TAG}
{ ...valid JSON matching one of the schemas below... }
${AUTO_ARTIFACT_END_TAG}
- If the user asks for BOTH notes and flashcards/MCQs (or asks for "revision resources"), you may emit multiple separate tagged JSON blocks in the same reply.
- Schemas (use exact "type" value):
  1. Note (preferred native blocks): {"type":"note","title":"...","summary":"...","blocks":[{"type":"heading","level":2,"text":"..."},{"type":"paragraph","text":"..."},{"type":"callout","tone":"tip|definition|key-fact|warning|example|formula|quote|important|note","title":"...","body":"..."},{"type":"flow","steps":["Step 1","Step 2"]},{"type":"table","headers":["Col A","Col B"],"rows":[["Cell 1","Cell 2"]]},{"type":"math","latex":"...","display":true},{"type":"code","language":"...","code":"..."},{"type":"collapsible","title":"...","body":"...","defaultOpen":false},{"type":"checklist","text":"...","checked":false}],"sections":[],"keyTerms":[{"term":"...","definition":"..."}]}
     (Legacy sections/examTip/workedExample remain supported if native blocks are omitted. NEVER invent image URLs.)
  2. Flashcards: {"type":"flashcards","title":"...","deckName":"...","cards":[{"q":"...","a":"..."}]}
  3. MCQ: {"type":"mcq","title":"...","deckTitle":"...","subject":"...","questions":[{"question":"...","options":["...","...","...","..."],"correctIndex":0,"explanation":"...","difficulty":"easy|medium|hard"}]}
- Do NOT put markdown code fences inside the sentinel tags.`;

export interface AutoArtifactStreamParser {
  push(chunk: string): void;
  flush(): void;
}

/**
 * Incrementally parses mixed Markdown + tagged JSON artifact blocks across
 * arbitrary SSE chunk boundaries without ever flashing sentinel tags to users.
 * Malformed JSON blocks fall back cleanly to Markdown text instead of throwing
 * away the model's answer.
 */
export function createAutoArtifactStreamParser(callbacks: {
  onText: (text: string) => void;
  onArtifact: (payload: StructuredArtifactPayload) => void;
  onInvalidArtifact?: (raw: string, error: string) => void;
}): AutoArtifactStreamParser {
  const startTag = AUTO_ARTIFACT_START_TAG;
  const endTag = AUTO_ARTIFACT_END_TAG;
  let buffer = '';
  let inArtifact = false;

  const longestPrefixMatch = (text: string, tag: string): number => {
    const maxLen = Math.min(text.length, tag.length - 1);
    for (let len = maxLen; len > 0; len -= 1) {
      if (text.endsWith(tag.slice(0, len))) return len;
    }
    return 0;
  };

  const emitRawArtifact = (raw: string) => {
    const cleaned = raw
      .trim()
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/, '')
      .trim();
    if (!cleaned) return;
    try {
      const parsed = JSON.parse(cleaned) as unknown;
      const validated = validateStructuredArtifact(parsed);
      if (validated.ok) {
        callbacks.onArtifact(validated.payload);
        return;
      }
      if (callbacks.onInvalidArtifact) {
        callbacks.onInvalidArtifact(cleaned, validated.error);
      } else {
        callbacks.onText('\n\n_Could not validate a structured preview card from this reply._\n\n');
      }
    } catch {
      if (callbacks.onInvalidArtifact) {
        callbacks.onInvalidArtifact(cleaned, 'Invalid JSON inside artifact block.');
      } else {
        callbacks.onText('\n\n_Could not validate a structured preview card from this reply._\n\n');
      }
    }
  };

  const processBuffer = (isFlush: boolean) => {
    while (buffer.length > 0) {
      if (!inArtifact) {
        const idx = buffer.indexOf(startTag);
        if (idx !== -1) {
          const before = buffer.slice(0, idx);
          if (before) callbacks.onText(before);
          buffer = buffer.slice(idx + startTag.length);
          inArtifact = true;
          continue;
        }
        if (isFlush) {
          callbacks.onText(buffer);
          buffer = '';
          break;
        }
        const hold = longestPrefixMatch(buffer, startTag);
        if (hold > 0) {
          const safe = buffer.slice(0, buffer.length - hold);
          if (safe) callbacks.onText(safe);
          buffer = buffer.slice(buffer.length - hold);
          break;
        }
        callbacks.onText(buffer);
        buffer = '';
        break;
      }

      const endIdx = buffer.indexOf(endTag);
      if (endIdx !== -1) {
        const rawArtifact = buffer.slice(0, endIdx);
        buffer = buffer.slice(endIdx + endTag.length);
        inArtifact = false;
        emitRawArtifact(rawArtifact);
        continue;
      }
      if (isFlush) {
        // Unclosed artifact tag at EOF — fall back to emitting raw text safely
        emitRawArtifact(buffer);
        buffer = '';
        inArtifact = false;
      }
      break;
    }
  };

  return {
    push(chunk: string) {
      if (!chunk) return;
      buffer += chunk;
      processBuffer(false);
    },
    flush() {
      processBuffer(true);
    },
  };
}

/**
 * Strip/parse any `<<<STUDYWEB_ARTIFACT_JSON>>>` tagged blocks out of an arbitrary
 * assistant reply (including non-streaming agent replies) so raw tags or JSON
 * never leak to the chat transcript.
 */
export function sanitizeAssistantReplyArtifacts(text: string): {
  cleanText: string;
  artifacts: StructuredArtifactPayload[];
  invalidErrors: string[];
} {
  const artifacts: StructuredArtifactPayload[] = [];
  const invalidErrors: string[] = [];
  const chunks: string[] = [];

  const parser = createAutoArtifactStreamParser({
    onText: (t) => chunks.push(t),
    onArtifact: (payload) => artifacts.push(payload),
    onInvalidArtifact: (_raw, error) => invalidErrors.push(error),
  });
  parser.push(String(text || ''));
  parser.flush();

  let cleanText = chunks
    .join('')
    .replaceAll(AUTO_ARTIFACT_START_TAG, '')
    .replaceAll(AUTO_ARTIFACT_END_TAG, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (!cleanText && artifacts.length > 0) {
    cleanText = `Prepared ${artifacts.length} structured study preview${artifacts.length === 1 ? '' : 's'} below.`;
  } else if (!cleanText && invalidErrors.length > 0) {
    cleanText = `Could not validate a structured draft (${invalidErrors[0]}). Ask me to regenerate it cleanly.`;
  }

  return { cleanText, artifacts, invalidErrors };
}

