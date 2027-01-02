/**
 * MCQ Deck & Question Management Agent Tools for StudyWeb.
 *
 * Read tools:
 * - `list_mcq_decks`
 * - `inspect_mcq_deck`
 * - `search_mcq_questions`
 *
 * Write tools (approval-gated, routed through canonical `AgentWorkspaceAccess` MCQ CRUD hooks):
 * - `create_mcq_deck` (`ordinary_write`)
 * - `append_mcq_questions` (`ordinary_write`)
 * - `update_mcq_question` (`ordinary_write`)
 * - `reorder_mcq_questions` (`ordinary_write`)
 * - `merge_mcq_decks` (`high_impact`)
 * - `delete_mcq_questions` (`high_impact`, allowlisted)
 * - `delete_mcq_deck` (`high_impact`, allowlisted)
 *
 * Strict invariants:
 * - Validates option counts (>= 2) and integer `correctIndex` within bounds.
 * - Never performs question edits/deletes/reorders/merges against partially hydrated decks.
 * - Preserves `id`, `cardId`, `learningItemId`, `explanation`, and `difficulty`.
 * - Uses `syncMcqToFlashcards` when syncing newly created/updated MCQs and
 *   `detachFlashcardsFromDeletedMcq` when deleting questions or decks (never silently destroys SRS history).
 */

import {
  dedupeExactCards,
  detachFlashcardsFromDeletedMcq,
  syncMcqToFlashcards,
} from '../../practiceSync.ts';
import { computeMcqDeckVersion } from '../versioning.ts';
import {
  isAbortError,
  throwIfAborted,
  verifyMcqDeckContents,
  verifyMcqDeckDeleted,
} from '../mcqVerification.ts';
import type { CloudQuizDeck } from '../../liveQuizCloud.ts';
import type { AgentToolRegistry } from '../toolRegistry.ts';
import type {
  AgentMcqCardInput,
  AgentMcqDeckDetail,
  AgentToolDefinition,
  AgentToolExecutionResult,
  AgentVerificationStatus,
  AgentWorkspaceAccess,
} from '../types.ts';
import type { QuizDeckSummary } from '../../../types.ts';

function asObj(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
}

function asTrimmed(value: unknown, maxLen = 600): string {
  return typeof value === 'string' ? value.trim().slice(0, maxLen) : '';
}

function classifyCoverage(deck: QuizDeckSummary): {
  status: 'complete' | 'partial' | 'unloaded';
  loadedCount: number;
  expectedCount: number;
} {
  const expectedCount = Math.max(0, Number(deck.cardCount || 0));
  const rawCards = (deck as Partial<CloudQuizDeck>).cards;
  const loadedCount = Array.isArray(rawCards) ? rawCards.length : 0;
  if (expectedCount === 0 || loadedCount >= expectedCount) {
    return { status: 'complete', loadedCount, expectedCount };
  }
  if (loadedCount > 0) {
    return { status: 'partial', loadedCount, expectedCount };
  }
  return { status: 'unloaded', loadedCount: 0, expectedCount };
}

async function resolveFullDeck(
  deckId: string,
  ctx: AgentWorkspaceAccess,
  signal?: AbortSignal
): Promise<
  | { ok: true; deck: AgentMcqDeckDetail; summary: QuizDeckSummary }
  | { ok: false; code: 'not_found' | 'conflict' | 'execution_error' | 'aborted'; error: string }
> {
  if (signal?.aborted) {
    return { ok: false, code: 'aborted', error: 'Stopped before loading MCQ deck.' };
  }
  let summary = ctx.getMcqDecks().find((d) => d.id === deckId);
  if (!summary) {
    return { ok: false, code: 'not_found', error: `MCQ deck "${deckId}" not found.` };
  }

  if (ctx.loadMcqDeckDetail) {
    try {
      const loaded = await ctx.loadMcqDeckDetail(deckId, signal ? { signal } : undefined);
      if (signal?.aborted) {
        return { ok: false, code: 'aborted', error: 'Stopped while loading MCQ deck.' };
      }
      if (loaded) {
        if (loaded.cardCount > 0 && loaded.cards.length < loaded.cardCount) {
          return {
            ok: false,
            code: 'conflict',
            error: `Only ${loaded.cards.length} of ${loaded.cardCount} questions could be loaded for "${summary.title}". Refusing to mutate a partially loaded deck to prevent data loss.`,
          };
        }
        return { ok: true, deck: loaded, summary };
      }
    } catch (err) {
      if (isAbortError(err) || signal?.aborted) {
        return { ok: false, code: 'aborted', error: 'Stopped while loading MCQ deck.' };
      }
      throw err;
    }
  }

  if (ctx.ensureMcqDecksHydrated) {
    try {
      await ctx.ensureMcqDecksHydrated([deckId], signal ? { signal } : undefined);
      if (signal?.aborted) {
        return { ok: false, code: 'aborted', error: 'Stopped while hydrating MCQ deck.' };
      }
      summary = ctx.getMcqDecks().find((d) => d.id === deckId) || summary;
    } catch (err) {
      if (isAbortError(err) || signal?.aborted) {
        return { ok: false, code: 'aborted', error: 'Stopped while hydrating MCQ deck.' };
      }
      throw err;
    }
  }

  const cov = classifyCoverage(summary);
  if (cov.status !== 'complete') {
    return {
      ok: false,
      code: 'conflict',
      error: `Question contents for "${summary.title}" are not fully loaded (${cov.loadedCount}/${cov.expectedCount}). Refusing to mutate a partially loaded deck.`,
    };
  }

  const cards = Array.isArray((summary as Partial<CloudQuizDeck>).cards)
    ? ((summary as CloudQuizDeck).cards as AgentMcqCardInput[])
    : [];
  return {
    ok: true,
    summary,
    deck: {
      id: summary.id,
      title: summary.title,
      subject: summary.subject || 'General',
      cardCount: cards.length,
      sections: summary.sections || [],
      cards,
    },
  };
}

function buildMcqWriteVerification(params: {
  deckId: string;
  expectedTitle?: string;
  expectedSubject?: string;
  expectedCards: AgentMcqCardInput[];
  deletedQuestionIds?: string[];
  saveResult: {
    readBackDeck?: AgentMcqDeckDetail | null;
    pendingSync?: boolean;
    verified?: boolean;
    verificationStatus?: AgentVerificationStatus;
    verificationMessage?: string;
    verificationMismatches?: string[];
  };
  suffix?: string;
}): NonNullable<AgentToolExecutionResult['verification']> {
  const { saveResult, suffix = '' } = params;
  // If host returned an actual read-back deck, verify every field content-aware.
  if (saveResult.readBackDeck !== undefined) {
    const check = verifyMcqDeckContents({
      expectedDeckId: params.deckId,
      expectedTitle: params.expectedTitle,
      expectedSubject: params.expectedSubject,
      expectedCards: params.expectedCards,
      actualDeck: saveResult.readBackDeck,
      deletedQuestionIds: params.deletedQuestionIds,
      verificationUnavailableReason:
        saveResult.readBackDeck === null && saveResult.pendingSync
          ? 'cloud sync pending'
          : saveResult.readBackDeck === null && saveResult.verified === false
            ? saveResult.verificationMessage || 'read-back unavailable'
            : undefined,
    });
    return {
      verified: check.verified,
      status: check.status,
      message: `${check.message}${suffix}`,
      ...(check.mismatches.length > 0 ? { mismatches: check.mismatches } : {}),
    };
  }

  if (saveResult.verificationStatus) {
    return {
      verified: saveResult.verificationStatus === 'verified',
      status: saveResult.verificationStatus,
      message: `${saveResult.verificationMessage || `Verification status: ${saveResult.verificationStatus}.`}${suffix}`,
      ...(saveResult.verificationMismatches?.length
        ? { mismatches: saveResult.verificationMismatches }
        : {}),
    };
  }

  if (saveResult.pendingSync || saveResult.verified === false) {
    return {
      verified: false,
      status: 'saved_unverified',
      message: `${saveResult.verificationMessage || 'Saved locally; cloud read-back verification unavailable.'}${suffix}`,
    };
  }

  return {
    verified: true,
    status: 'verified',
    message: `${saveResult.verificationMessage || `Saved and verified ${params.expectedCards.length} question(s).`}${suffix}`,
  };
}

function validateMcqQuestionInput(
  raw: unknown,
  idx: number
): { ok: true; card: AgentMcqCardInput } | { ok: false; error: string } {
  const c = asObj(raw);
  const question = asTrimmed(c.question, 1000);
  if (!question) {
    return { ok: false, error: `Question ${idx + 1} needs a non-empty prompt.` };
  }
  const section = asTrimmed(c.section, 120) || 'General';
  const explanation = asTrimmed(c.explanation, 1000) || undefined;
  const difficulty =
    c.difficulty === 'easy' || c.difficulty === 'medium' || c.difficulty === 'hard'
      ? c.difficulty
      : undefined;

  const rawOpts = Array.isArray(c.options)
    ? c.options.map((x) => asTrimmed(x, 400)).filter(Boolean)
    : [];

  if (rawOpts.length > 0 && rawOpts.length < 2) {
    return { ok: false, error: `Question ${idx + 1} must provide at least 2 answer options when options are used.` };
  }

  if (rawOpts.length >= 2) {
    let correctIndex: number;
    if (typeof c.correctIndex === 'number' && Number.isInteger(c.correctIndex)) {
      if (c.correctIndex < 0 || c.correctIndex >= rawOpts.length) {
        return {
          ok: false,
          error: `Question ${idx + 1} correctIndex (${c.correctIndex}) is out of range (0–${rawOpts.length - 1}).`,
        };
      }
      correctIndex = c.correctIndex;
    } else if (typeof c.answer === 'string' && c.answer.trim()) {
      const match = rawOpts.findIndex(
        (o) => o.toLowerCase() === c.answer!.toString().trim().toLowerCase()
      );
      if (match === -1) {
        return {
          ok: false,
          error: `Question ${idx + 1} needs a valid correctIndex matching one of its options.`,
        };
      }
      correctIndex = match;
    } else {
      return {
        ok: false,
        error: `Question ${idx + 1} needs an explicit correctIndex (0–${rawOpts.length - 1}).`,
      };
    }

    return {
      ok: true,
      card: {
        question,
        answer: rawOpts[correctIndex],
        section,
        options: rawOpts,
        correctIndex,
        ...(explanation ? { explanation } : {}),
        ...(difficulty ? { difficulty } : {}),
      },
    };
  }

  const answer = asTrimmed(c.answer, 600);
  if (!answer) {
    return { ok: false, error: `Question ${idx + 1} needs either options+correctIndex or a non-empty answer.` };
  }
  return {
    ok: true,
    card: {
      question,
      answer,
      section,
      ...(explanation ? { explanation } : {}),
      ...(difficulty ? { difficulty } : {}),
    },
  };
}

export const listMcqDecksTool: AgentToolDefinition<{ subject?: string }> = {
  name: 'list_mcq_decks',
  description:
    'List all MCQ decks with stable deck IDs, subjects, question counts, sections, coverage status (`complete`, `partial`, or `unloaded`), and version fingerprints.',
  category: 'mcq',
  permissionTier: 'read',
  parameters: {
    type: 'object',
    properties: {
      subject: { type: 'string', description: 'Optional subject name filter.' },
    },
  },
  validate(rawArgs) {
    const obj = asObj(rawArgs);
    return {
      ok: true,
      args: { ...(asTrimmed(obj.subject, 120) ? { subject: asTrimmed(obj.subject, 120) } : {}) },
    };
  },
  execute(args, ctx) {
    const ws = ctx.getWorkspace();
    const filter = args.subject?.toLowerCase();
    const decks = ctx.getMcqDecks().filter(
      (d) => !filter || (d.subject || 'General').trim().toLowerCase() === filter
    );
    const items = decks.map((d) => {
      const cov = classifyCoverage(d);
      return {
        id: d.id,
        title: d.title,
        subject: d.subject || 'Uncategorized',
        cardCount: d.cardCount,
        loadedCardCount: cov.loadedCount,
        coverageStatus: cov.status,
        sections: d.sections || [],
        derivedFlashcardCount: (ws.flashcards || []).filter((c) => c.sourceMcqDeckId === d.id).length,
        version: computeMcqDeckVersion(d, ws),
      };
    });
    return {
      ok: true,
      summary: `Listed ${items.length} MCQ deck${items.length === 1 ? '' : 's'}`,
      data: { decks: items, totalCount: items.length },
    };
  },
};

export const inspectMcqDeckTool: AgentToolDefinition<{ deckId: string; offset: number; limit: number }> = {
  name: 'inspect_mcq_deck',
  description:
    'Inspect questions inside an MCQ deck (hydrating on demand), returning stable question IDs, options, correctIndex, answer, explanation, difficulty, section, and coverage status.',
  category: 'mcq',
  permissionTier: 'read',
  parameters: {
    type: 'object',
    properties: {
      deckId: { type: 'string', description: 'Stable MCQ deck ID.' },
      offset: { type: 'integer', description: 'Start index (default 0).' },
      limit: { type: 'integer', description: 'Max questions returned (default 25, max 50).' },
    },
    required: ['deckId'],
  },
  validate(rawArgs) {
    const obj = asObj(rawArgs);
    const deckId = asTrimmed(obj.deckId, 160);
    if (!deckId) return { ok: false, code: 'invalid_arguments', error: 'deckId is required.' };
    const offset = Math.max(0, Math.floor(Number(obj.offset) || 0));
    const limit = Math.max(1, Math.min(50, Math.floor(Number(obj.limit) || 25)));
    return { ok: true, args: { deckId, offset, limit } };
  },
  async execute(args, ctx, opts) {
    const loaded = await resolveFullDeck(args.deckId, ctx, opts?.signal);
    const summary = ctx.getMcqDecks().find((d) => d.id === args.deckId);
    if (!loaded.ok) {
      if (loaded.code === 'aborted') {
        return { ok: false, errorCode: 'aborted', error: loaded.error, summary: 'Inspection stopped' };
      }
      if (loaded.code === 'not_found') {
        return { ok: false, errorCode: 'not_found', error: loaded.error, summary: 'MCQ deck not found' };
      }
      const cov = summary ? classifyCoverage(summary) : { status: 'unloaded', loadedCount: 0, expectedCount: 0 };
      const partialCards = summary && Array.isArray((summary as Partial<CloudQuizDeck>).cards)
        ? (summary as CloudQuizDeck).cards.slice(args.offset, args.offset + args.limit)
        : [];
      return {
        ok: true,
        summary: `Partially inspected MCQ deck "${summary?.title || args.deckId}"`,
        data: {
          id: args.deckId,
          title: summary?.title || args.deckId,
          subject: summary?.subject || 'Uncategorized',
          coverageStatus: cov.status,
          loadedCardCount: cov.loadedCount,
          expectedCardCount: cov.expectedCount,
          questions: partialCards,
          limitation: loaded.error,
        },
      };
    }

    const slice = loaded.deck.cards.slice(args.offset, args.offset + args.limit);
    return {
      ok: true,
      summary: `Inspected MCQ deck "${loaded.deck.title}" (${slice.length} of ${loaded.deck.cards.length} questions)`,
      data: {
        id: loaded.deck.id,
        title: loaded.deck.title,
        subject: loaded.deck.subject,
        coverageStatus: 'complete',
        totalQuestions: loaded.deck.cards.length,
        offset: args.offset,
        returnedCount: slice.length,
        truncated: args.offset + slice.length < loaded.deck.cards.length,
        sections: loaded.deck.sections,
        version: computeMcqDeckVersion(loaded.summary, ctx.getWorkspace()),
        questions: slice,
      },
    };
  },
};

export const searchMcqQuestionsTool: AgentToolDefinition<{
  query: string;
  deckId?: string;
  limit: number;
}> = {
  name: 'search_mcq_questions',
  description:
    'Search individual MCQ questions (prompts, options, answers, explanations) across loaded decks or within a specific deckId.',
  category: 'mcq',
  permissionTier: 'read',
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'Keyword query.' },
      deckId: { type: 'string', description: 'Optional specific MCQ deck ID.' },
      limit: { type: 'integer', description: 'Max matches (default 20, max 40).' },
    },
    required: ['query'],
  },
  validate(rawArgs) {
    const obj = asObj(rawArgs);
    const query = asTrimmed(obj.query, 240);
    if (!query) return { ok: false, code: 'invalid_arguments', error: 'query is required.' };
    const deckId = asTrimmed(obj.deckId, 160) || undefined;
    const limit = Math.max(1, Math.min(40, Math.floor(Number(obj.limit) || 20)));
    return { ok: true, args: { query, ...(deckId ? { deckId } : {}), limit } };
  },
  async execute(args, ctx, opts) {
    if (opts?.signal?.aborted) {
      return { ok: false, errorCode: 'aborted', error: 'Search stopped.', summary: 'Search stopped' };
    }
    const targetIds = args.deckId
      ? [args.deckId]
      : ctx.getMcqDecks().filter((d) => classifyCoverage(d).status !== 'complete').map((d) => d.id);
    if (targetIds.length > 0 && ctx.ensureMcqDecksHydrated) {
      try {
        await ctx.ensureMcqDecksHydrated(targetIds, opts?.signal ? { signal: opts.signal } : undefined);
      } catch (err) {
        if (isAbortError(err) || opts?.signal?.aborted) {
          return { ok: false, errorCode: 'aborted', error: 'Search stopped while loading decks.', summary: 'Search stopped' };
        }
        throw err;
      }
      if (opts?.signal?.aborted) {
        return { ok: false, errorCode: 'aborted', error: 'Search stopped.', summary: 'Search stopped' };
      }
    }

    const qLower = args.query.toLowerCase();
    const decks = ctx.getMcqDecks().filter((d) => !args.deckId || d.id === args.deckId);
    const matches: Array<Record<string, unknown>> = [];
    const unloadedDecks: string[] = [];

    for (const d of decks) {
      const cov = classifyCoverage(d);
      if (cov.status !== 'complete') unloadedDecks.push(d.title);
      const cards = Array.isArray((d as Partial<CloudQuizDeck>).cards)
        ? (d as CloudQuizDeck).cards
        : [];
      for (const c of cards) {
        const hay = `${c.question} ${c.answer} ${(c.options || []).join(' ')} ${c.explanation || ''}`.toLowerCase();
        if (hay.includes(qLower)) {
          matches.push({
            deckId: d.id,
            deckTitle: d.title,
            subject: d.subject || 'Uncategorized',
            questionId: c.id,
            question: c.question,
            answer: c.answer,
            options: c.options,
            correctIndex: c.correctIndex,
            section: c.section,
            ...(c.explanation ? { explanation: c.explanation } : {}),
            ...(c.difficulty ? { difficulty: c.difficulty } : {}),
          });
        }
      }
    }

    return {
      ok: true,
      summary: `Found ${matches.length} MCQ question match${matches.length === 1 ? '' : 'es'}`,
      data: {
        query: args.query,
        totalMatches: matches.length,
        returnedCount: Math.min(matches.length, args.limit),
        truncated: matches.length > args.limit,
        matches: matches.slice(0, args.limit),
        ...(unloadedDecks.length > 0
          ? { limitation: `${unloadedDecks.length} deck(s) were not fully loaded: ${unloadedDecks.slice(0, 5).join(', ')}.` }
          : {}),
      },
    };
  },
};

export const createMcqDeckTool: AgentToolDefinition<{
  title: string;
  subject: string;
  questions: AgentMcqCardInput[];
  syncFlashcards: boolean;
}> = {
  name: 'create_mcq_deck',
  description:
    'Create a new MCQ deck using StudyWeb’s canonical MCQ service (1 to 20 questions per proposal) and optionally sync linked flashcards.',
  category: 'mcq',
  permissionTier: 'ordinary_write',
  parameters: {
    type: 'object',
    properties: {
      title: { type: 'string', description: 'Deck title.' },
      subject: { type: 'string', description: 'Subject name.' },
      syncFlashcards: {
        type: 'boolean',
        description: 'Whether to also create linked flashcards sharing learningItemId (default true).',
      },
      questions: {
        type: 'array',
        description: 'Array of valid MCQ questions (1 to 20).',
        items: {
          type: 'object',
          properties: {
            question: { type: 'string', description: 'Question prompt.' },
            options: { type: 'array', description: 'Answer choices (>=2).', items: { type: 'string' } },
            correctIndex: { type: 'integer', description: 'Zero-based index of the correct option.' },
            answer: { type: 'string', description: 'Correct answer text (required if options omitted).' },
            explanation: { type: 'string', description: 'Optional explanation.' },
            difficulty: { type: 'string', enum: ['easy', 'medium', 'hard'], description: 'Optional difficulty.' },
            section: { type: 'string', description: 'Optional section name.' },
          },
          required: ['question'],
        },
      },
    },
    required: ['title', 'subject', 'questions'],
  },
  validate(rawArgs, ctx) {
    if (!ctx.createMcqDeck) {
      return { ok: false, code: 'conflict', error: 'MCQ deck creation service is not connected in this session.' };
    }
    const obj = asObj(rawArgs);
    const title = asTrimmed(obj.title, 140);
    const subject = asTrimmed(obj.subject, 100);
    if (!title || !subject) {
      return { ok: false, code: 'invalid_arguments', error: 'title and subject are required.' };
    }
    if (!Array.isArray(obj.questions) || obj.questions.length === 0) {
      return { ok: false, code: 'invalid_arguments', error: 'Provide at least 1 valid MCQ question.' };
    }
    if (obj.questions.length > 20) {
      return { ok: false, code: 'invalid_arguments', error: 'Maximum 20 questions per proposal.' };
    }
    const cleanQuestions: AgentMcqCardInput[] = [];
    for (let i = 0; i < obj.questions.length; i += 1) {
      const checked = validateMcqQuestionInput(obj.questions[i], i);
      if (!checked.ok) return { ok: false, code: 'invalid_arguments', error: checked.error };
      cleanQuestions.push(checked.card);
    }
    return {
      ok: true,
      args: {
        title,
        subject,
        questions: cleanQuestions,
        syncFlashcards: obj.syncFlashcards !== false,
      },
    };
  },
  buildPreview(args) {
    const sample = args.questions
      .slice(0, 4)
      .map((q, idx) => `${idx + 1}. ${q.question}\n   Answer: ${q.answer}`)
      .join('\n\n');
    return {
      title: `Create MCQ deck "${args.title}"`,
      summary: `Create a new MCQ deck in ${args.subject} with ${args.questions.length} question${args.questions.length === 1 ? '' : 's'}${args.syncFlashcards ? ' and sync linked flashcards' : ''}.`,
      targetLabel: `${args.subject} · ${args.title}`,
      resourceType: 'mcq_deck',
      changes: [
        {
          label: args.questions.length > 4 ? `Questions preview (first 4 of ${args.questions.length})` : 'Questions',
          after: sample,
        },
      ],
    };
  },
  async execute(args, ctx, opts) {
    if (!ctx.createMcqDeck) {
      return { ok: false, errorCode: 'execution_error', error: 'MCQ deck creation service unavailable.', summary: 'Create failed' };
    }
    try {
      throwIfAborted(opts?.signal, 'Stopped before creating MCQ deck.');
    } catch {
      return { ok: false, errorCode: 'aborted', error: 'Stopped before creating MCQ deck.', summary: 'Create stopped' };
    }

    let created;
    try {
      created = await ctx.createMcqDeck(
        {
          title: args.title,
          subject: args.subject,
          cards: args.questions,
        },
        opts?.signal ? { signal: opts.signal } : undefined
      );
    } catch (err) {
      if (isAbortError(err) || opts?.signal?.aborted) {
        return { ok: false, errorCode: 'aborted', error: 'Stopped during MCQ deck creation.', summary: 'Create stopped' };
      }
      return {
        ok: false,
        errorCode: 'execution_error',
        error: err instanceof Error ? err.message : 'Could not create MCQ deck.',
        summary: 'Failed to create MCQ deck',
      };
    }

    if (created.aborted) {
      return { ok: false, errorCode: 'aborted', error: created.error || 'MCQ deck creation stopped.', summary: 'Create stopped' };
    }
    if (!created.ok || !created.deck) {
      return {
        ok: false,
        errorCode: 'execution_error',
        error: created.error || 'Could not create MCQ deck.',
        summary: 'Failed to create MCQ deck',
      };
    }

    let syncedCount = 0;
    if (args.syncFlashcards && !opts?.signal?.aborted) {
      ctx.updateWorkspace((prev) => {
        const res = syncMcqToFlashcards(prev, {
          subjectName: args.subject,
          deckTitle: args.title,
          deckId: created.deck!.id,
          cards: args.questions,
        });
        syncedCount = res.addedCount;
        return res.workspace;
      });
    }

    const verification = buildMcqWriteVerification({
      deckId: created.deck.id,
      expectedTitle: args.title,
      expectedSubject: args.subject,
      expectedCards: args.questions,
      saveResult: created,
      suffix: syncedCount > 0 ? ` (${syncedCount} linked flashcard${syncedCount === 1 ? '' : 's'} synced)` : '',
    });
    const isPartial = verification.status === 'partially_completed';

    return {
      ok: verification.status !== 'failed' && !isPartial,
      ...(isPartial ? { partialStatus: 'partially_completed' as const } : {}),
      summary: `Created MCQ deck "${args.title}" (${args.questions.length} questions)`,
      affectedResources: [{ type: 'mcq_deck', id: created.deck.id, title: args.title }],
      verification,
      ...(isPartial ? { error: verification.message } : {}),
      data: {
        deckId: created.deck.id,
        title: args.title,
        questionCount: args.questions.length,
        syncedFlashcardCount: syncedCount,
        verificationStatus: verification.status,
      },
    };
  },
};

export const appendMcqQuestionsTool: AgentToolDefinition<{
  deckId: string;
  questions: AgentMcqCardInput[];
  syncFlashcards: boolean;
}> = {
  name: 'append_mcq_questions',
  description:
    'Append validated MCQ questions (1 to 20) to an existing fully loaded MCQ deck and optionally sync linked flashcards.',
  category: 'mcq',
  permissionTier: 'ordinary_write',
  parameters: {
    type: 'object',
    properties: {
      deckId: { type: 'string', description: 'Target MCQ deck ID.' },
      syncFlashcards: { type: 'boolean', description: 'Sync newly added questions to flashcards (default true).' },
      questions: {
        type: 'array',
        description: 'Questions to append.',
        items: {
          type: 'object',
          properties: {
            question: { type: 'string', description: 'Question prompt.' },
            options: { type: 'array', description: 'Answer choices (>=2).', items: { type: 'string' } },
            correctIndex: { type: 'integer', description: 'Zero-based index of the correct option.' },
            answer: { type: 'string', description: 'Correct answer text (if no options).' },
            explanation: { type: 'string', description: 'Optional explanation.' },
            difficulty: { type: 'string', enum: ['easy', 'medium', 'hard'], description: 'Optional difficulty.' },
            section: { type: 'string', description: 'Optional section name.' },
          },
          required: ['question'],
        },
      },
    },
    required: ['deckId', 'questions'],
  },
  validate(rawArgs, ctx) {
    if (!ctx.updateMcqDeck) {
      return { ok: false, code: 'conflict', error: 'MCQ update service is not connected.' };
    }
    const obj = asObj(rawArgs);
    const deckId = asTrimmed(obj.deckId, 160);
    if (!deckId) return { ok: false, code: 'invalid_arguments', error: 'deckId is required.' };
    if (!ctx.getMcqDecks().some((d) => d.id === deckId)) {
      return { ok: false, code: 'not_found', error: `MCQ deck "${deckId}" not found.` };
    }
    if (!Array.isArray(obj.questions) || obj.questions.length === 0 || obj.questions.length > 20) {
      return { ok: false, code: 'invalid_arguments', error: 'Provide between 1 and 20 valid MCQ questions.' };
    }
    const cleanQuestions: AgentMcqCardInput[] = [];
    for (let i = 0; i < obj.questions.length; i += 1) {
      const checked = validateMcqQuestionInput(obj.questions[i], i);
      if (!checked.ok) return { ok: false, code: 'invalid_arguments', error: checked.error };
      cleanQuestions.push(checked.card);
    }
    return {
      ok: true,
      args: { deckId, questions: cleanQuestions, syncFlashcards: obj.syncFlashcards !== false },
    };
  },
  getExpectedVersion(args, ctx) {
    const d = ctx.getMcqDecks().find((x) => x.id === args.deckId);
    return d ? computeMcqDeckVersion(d, ctx.getWorkspace()) : undefined;
  },
  buildPreview(args, ctx) {
    const d = ctx.getMcqDecks().find((x) => x.id === args.deckId);
    return {
      title: `Add ${args.questions.length} MCQ question${args.questions.length === 1 ? '' : 's'}`,
      summary: `Append ${args.questions.length} new question(s) to "${d?.title || args.deckId}".`,
      targetLabel: d?.title || args.deckId,
      resourceType: 'mcq_deck',
      resourceId: args.deckId,
      changes: [
        {
          label: 'New questions',
          after: args.questions
            .slice(0, 5)
            .map((q, i) => `${i + 1}. ${q.question} → ${q.answer}`)
            .join('\n'),
        },
      ],
    };
  },
  async execute(args, ctx, opts) {
    if (!ctx.updateMcqDeck) {
      return { ok: false, errorCode: 'execution_error', error: 'MCQ update service unavailable.', summary: 'Update failed' };
    }
    const loaded = await resolveFullDeck(args.deckId, ctx, opts?.signal);
    if (!loaded.ok) {
      return {
        ok: false,
        errorCode: loaded.code,
        error: loaded.error,
        summary: loaded.code === 'aborted' ? 'Update stopped' : 'Skipped due to incomplete deck',
      };
    }
    if (opts?.signal?.aborted) {
      return { ok: false, errorCode: 'aborted', error: 'Stopped before appending MCQ questions.', summary: 'Update stopped' };
    }
    if (opts?.expectedVersion && computeMcqDeckVersion(loaded.summary, ctx.getWorkspace()) !== opts.expectedVersion) {
      return {
        ok: false,
        errorCode: 'conflict',
        error: 'This MCQ deck changed since preview generation. Nothing was modified.',
        summary: 'Skipped due to conflict',
      };
    }

    const nextCards = [...loaded.deck.cards, ...args.questions];
    let updated;
    try {
      updated = await ctx.updateMcqDeck(
        {
          deckId: args.deckId,
          cards: nextCards,
        },
        opts?.signal ? { signal: opts.signal } : undefined
      );
    } catch (err) {
      if (isAbortError(err) || opts?.signal?.aborted) {
        return { ok: false, errorCode: 'aborted', error: 'Stopped while appending MCQ questions.', summary: 'Update stopped' };
      }
      return { ok: false, errorCode: 'execution_error', error: err instanceof Error ? err.message : 'Failed to update MCQ deck.', summary: 'Failed to append MCQ questions' };
    }
    if (updated.aborted) {
      return { ok: false, errorCode: 'aborted', error: updated.error || 'Stopped while appending MCQ questions.', summary: 'Update stopped' };
    }
    if (!updated.ok) {
      return {
        ok: false,
        errorCode: 'execution_error',
        error: updated.error || 'Failed to update MCQ deck.',
        summary: 'Failed to append MCQ questions',
      };
    }

    let syncedCount = 0;
    if (args.syncFlashcards && !opts?.signal?.aborted) {
      ctx.updateWorkspace((prev) => {
        const res = syncMcqToFlashcards(prev, {
          subjectName: loaded.deck.subject,
          deckTitle: loaded.deck.title,
          deckId: args.deckId,
          cards: args.questions,
        });
        syncedCount = res.addedCount;
        return res.workspace;
      });
    }

    const verification = buildMcqWriteVerification({
      deckId: args.deckId,
      expectedCards: nextCards,
      saveResult: updated,
      suffix: syncedCount > 0 ? ` (${syncedCount} flashcard${syncedCount === 1 ? '' : 's'} synced)` : '',
    });
    const isPartial = verification.status === 'partially_completed';

    return {
      ok: verification.status !== 'failed' && !isPartial,
      ...(isPartial ? { partialStatus: 'partially_completed' as const } : {}),
      summary: `Added ${args.questions.length} question${args.questions.length === 1 ? '' : 's'} to "${loaded.deck.title}"`,
      affectedResources: [{ type: 'mcq_deck', id: args.deckId, title: loaded.deck.title }],
      verification,
      ...(isPartial ? { error: verification.message } : {}),
      data: {
        deckId: args.deckId,
        addedCount: args.questions.length,
        totalQuestions: nextCards.length,
        syncedFlashcardCount: syncedCount,
        verificationStatus: verification.status,
      },
    };
  },
};

export const updateMcqQuestionTool: AgentToolDefinition<{
  deckId: string;
  questionId: string;
  question?: string;
  options?: string[];
  correctIndex?: number;
  answer?: string;
  explanation?: string;
  difficulty?: 'easy' | 'medium' | 'hard';
  section?: string;
}> = {
  name: 'update_mcq_question',
  description:
    'Edit a single MCQ question inside a fully loaded deck by exact questionId. Validates options and correctIndex, preserves learningItemId, and safely syncs linked flashcards without overwriting user-edited cards.',
  category: 'mcq',
  permissionTier: 'ordinary_write',
  parameters: {
    type: 'object',
    properties: {
      deckId: { type: 'string', description: 'MCQ deck ID.' },
      questionId: { type: 'string', description: 'Exact question/card ID.' },
      question: { type: 'string', description: 'Updated question prompt.' },
      options: { type: 'array', description: 'Updated answer choices (>=2).', items: { type: 'string' } },
      correctIndex: { type: 'integer', description: 'Updated zero-based correct option index.' },
      answer: { type: 'string', description: 'Updated answer text (when options are not used).' },
      explanation: { type: 'string', description: 'Updated explanation.' },
      difficulty: { type: 'string', enum: ['easy', 'medium', 'hard'], description: 'Updated difficulty.' },
      section: { type: 'string', description: 'Updated section name.' },
    },
    required: ['deckId', 'questionId'],
  },
  validate(rawArgs, ctx) {
    if (!ctx.updateMcqDeck) {
      return { ok: false, code: 'conflict', error: 'MCQ update service is not connected.' };
    }
    const obj = asObj(rawArgs);
    const deckId = asTrimmed(obj.deckId, 160);
    const questionId = asTrimmed(obj.questionId, 160);
    if (!deckId || !questionId) {
      return { ok: false, code: 'invalid_arguments', error: 'deckId and questionId are required.' };
    }
    if (!ctx.getMcqDecks().some((d) => d.id === deckId)) {
      return { ok: false, code: 'not_found', error: `MCQ deck "${deckId}" not found.` };
    }
    const patch: Record<string, unknown> = {};
    if (typeof obj.question === 'string' && obj.question.trim()) patch.question = asTrimmed(obj.question, 1000);
    if (Array.isArray(obj.options)) {
      const cleanOpts = obj.options.map((o) => asTrimmed(o, 400)).filter(Boolean);
      if (cleanOpts.length < 2) {
        return { ok: false, code: 'invalid_arguments', error: 'options must contain at least 2 non-empty choices.' };
      }
      patch.options = cleanOpts;
    }
    if (typeof obj.correctIndex === 'number' && Number.isInteger(obj.correctIndex)) {
      patch.correctIndex = obj.correctIndex;
    }
    if (typeof obj.answer === 'string' && obj.answer.trim()) patch.answer = asTrimmed(obj.answer, 600);
    if (typeof obj.explanation === 'string') patch.explanation = asTrimmed(obj.explanation, 1000);
    if (obj.difficulty === 'easy' || obj.difficulty === 'medium' || obj.difficulty === 'hard') {
      patch.difficulty = obj.difficulty;
    }
    if (typeof obj.section === 'string' && obj.section.trim()) patch.section = asTrimmed(obj.section, 120);

    if (Object.keys(patch).length === 0) {
      return { ok: false, code: 'invalid_arguments', error: 'Specify at least one field to update.' };
    }
    return {
      ok: true,
      args: { deckId, questionId, ...(patch as Omit<typeof patch, never>) },
    };
  },
  getExpectedVersion(args, ctx) {
    const d = ctx.getMcqDecks().find((x) => x.id === args.deckId);
    return d ? computeMcqDeckVersion(d, ctx.getWorkspace()) : undefined;
  },
  buildPreview(args, ctx) {
    const d = ctx.getMcqDecks().find((x) => x.id === args.deckId);
    const changes: Array<{ label: string; after: string }> = [];
    if (args.question) changes.push({ label: 'Question', after: args.question });
    if (args.options) changes.push({ label: 'Options', after: args.options.join(' | ') });
    if (args.correctIndex !== undefined) changes.push({ label: 'Correct option index', after: String(args.correctIndex) });
    if (args.answer) changes.push({ label: 'Answer', after: args.answer });
    if (args.explanation !== undefined) changes.push({ label: 'Explanation', after: args.explanation || '(cleared)' });
    return {
      title: 'Edit MCQ question',
      summary: `Update question "${args.questionId}" in "${d?.title || args.deckId}". Manually edited linked flashcards will be flagged instead of overwritten.`,
      targetLabel: d?.title || args.deckId,
      resourceType: 'mcq_question',
      resourceId: args.questionId,
      changes,
    };
  },
  async execute(args, ctx, opts) {
    if (!ctx.updateMcqDeck) {
      return { ok: false, errorCode: 'execution_error', error: 'MCQ update service unavailable.', summary: 'Update failed' };
    }
    const loaded = await resolveFullDeck(args.deckId, ctx, opts?.signal);
    if (!loaded.ok) {
      return { ok: false, errorCode: loaded.code, error: loaded.error, summary: loaded.code === 'aborted' ? 'Update stopped' : 'Skipped due to incomplete deck' };
    }
    if (opts?.signal?.aborted) {
      return { ok: false, errorCode: 'aborted', error: 'Stopped before updating MCQ question.', summary: 'Update stopped' };
    }
    if (opts?.expectedVersion && computeMcqDeckVersion(loaded.summary, ctx.getWorkspace()) !== opts.expectedVersion) {
      return { ok: false, errorCode: 'conflict', error: 'Deck changed since preview generation.', summary: 'Skipped due to conflict' };
    }

    const idx = loaded.deck.cards.findIndex((c) => c.id === args.questionId);
    if (idx === -1) {
      return { ok: false, errorCode: 'not_found', error: `Question "${args.questionId}" not found in deck.`, summary: 'Question not found' };
    }

    const prevCard = loaded.deck.cards[idx];
    const nextOpts = args.options ?? prevCard.options;
    let nextCorrectIndex = args.correctIndex ?? prevCard.correctIndex;
    let nextAnswer = args.answer ?? prevCard.answer;
    if (Array.isArray(nextOpts) && nextOpts.length >= 2) {
      if (
        typeof nextCorrectIndex !== 'number' ||
        !Number.isInteger(nextCorrectIndex) ||
        nextCorrectIndex < 0 ||
        nextCorrectIndex >= nextOpts.length
      ) {
        return {
          ok: false,
          errorCode: 'invalid_arguments',
          error: `correctIndex must be an integer between 0 and ${nextOpts.length - 1}.`,
          summary: 'Invalid option index',
        };
      }
      nextAnswer = nextOpts[nextCorrectIndex];
    }

    const updatedCard: AgentMcqCardInput = {
      ...prevCard,
      question: args.question ?? prevCard.question,
      answer: nextAnswer,
      section: args.section ?? prevCard.section,
      ...(nextOpts && nextOpts.length >= 2
        ? { options: nextOpts, correctIndex: nextCorrectIndex ?? 0 }
        : {}),
      ...(args.explanation !== undefined ? { explanation: args.explanation || undefined } : {}),
      ...(args.difficulty !== undefined ? { difficulty: args.difficulty } : {}),
    };

    const nextCards = loaded.deck.cards.map((c, i) => (i === idx ? updatedCard : c));
    let saved;
    try {
      saved = await ctx.updateMcqDeck(
        { deckId: args.deckId, cards: nextCards },
        opts?.signal ? { signal: opts.signal } : undefined
      );
    } catch (err) {
      if (isAbortError(err) || opts?.signal?.aborted) {
        return { ok: false, errorCode: 'aborted', error: 'Stopped while saving MCQ update.', summary: 'Update stopped' };
      }
      return { ok: false, errorCode: 'execution_error', error: err instanceof Error ? err.message : 'Could not save MCQ update.', summary: 'Update failed' };
    }
    if (saved.aborted) {
      return { ok: false, errorCode: 'aborted', error: saved.error || 'Stopped while saving MCQ update.', summary: 'Update stopped' };
    }
    if (!saved.ok) {
      return { ok: false, errorCode: 'execution_error', error: saved.error || 'Could not save MCQ update.', summary: 'Update failed' };
    }

    let syncConflicts = 0;
    if (!opts?.signal?.aborted) {
      ctx.updateWorkspace((prev) => {
        const syncRes = syncMcqToFlashcards(prev, {
          subjectName: loaded.deck.subject,
          deckTitle: loaded.deck.title,
          deckId: args.deckId,
          cards: [updatedCard],
        });
        syncConflicts = syncRes.conflictCount;
        return syncRes.workspace;
      });
    }

    const verification = buildMcqWriteVerification({
      deckId: args.deckId,
      expectedCards: nextCards,
      saveResult: saved,
      suffix:
        syncConflicts > 0
          ? ' Linked user-edited flashcard flagged for review (not overwritten).'
          : '',
    });
    const isPartial = verification.status === 'partially_completed';

    return {
      ok: verification.status !== 'failed' && !isPartial,
      ...(isPartial ? { partialStatus: 'partially_completed' as const } : {}),
      summary: `Updated MCQ question in "${loaded.deck.title}"`,
      affectedResources: [{ type: 'mcq_question', id: args.questionId, title: updatedCard.question.slice(0, 60) }],
      previousSnapshot: { ...prevCard },
      verification,
      ...(isPartial ? { error: verification.message } : {}),
      data: {
        deckId: args.deckId,
        questionId: args.questionId,
        syncConflicts,
        verificationStatus: verification.status,
      },
    };
  },
};

export const reorderMcqQuestionsTool: AgentToolDefinition<{
  deckId: string;
  orderedQuestionIds: string[];
}> = {
  name: 'reorder_mcq_questions',
  description:
    'Reorder all questions inside a fully loaded MCQ deck using an exact permutation of existing question IDs.',
  category: 'mcq',
  permissionTier: 'ordinary_write',
  parameters: {
    type: 'object',
    properties: {
      deckId: { type: 'string', description: 'MCQ deck ID.' },
      orderedQuestionIds: {
        type: 'array',
        description: 'Complete ordered list of every existing question ID in the deck.',
        items: { type: 'string' },
      },
    },
    required: ['deckId', 'orderedQuestionIds'],
  },
  validate(rawArgs, ctx) {
    if (!ctx.updateMcqDeck) return { ok: false, code: 'conflict', error: 'MCQ update service unavailable.' };
    const obj = asObj(rawArgs);
    const deckId = asTrimmed(obj.deckId, 160);
    if (!deckId) return { ok: false, code: 'invalid_arguments', error: 'deckId is required.' };
    if (!Array.isArray(obj.orderedQuestionIds) || obj.orderedQuestionIds.length === 0) {
      return { ok: false, code: 'invalid_arguments', error: 'orderedQuestionIds must be a non-empty array.' };
    }
    const ids = obj.orderedQuestionIds.map((x) => asTrimmed(x, 160)).filter(Boolean);
    if (new Set(ids).size !== ids.length) {
      return { ok: false, code: 'invalid_arguments', error: 'orderedQuestionIds must not contain duplicates.' };
    }
    return { ok: true, args: { deckId, orderedQuestionIds: ids } };
  },
  buildPreview(args, ctx) {
    const d = ctx.getMcqDecks().find((x) => x.id === args.deckId);
    return {
      title: `Reorder questions in "${d?.title || args.deckId}"`,
      summary: `Apply new order to ${args.orderedQuestionIds.length} question(s) without modifying content or learning links.`,
      targetLabel: d?.title || args.deckId,
      resourceType: 'mcq_deck',
      resourceId: args.deckId,
      changes: [{ label: 'New order IDs', after: args.orderedQuestionIds.slice(0, 10).join(' → ') }],
    };
  },
  async execute(args, ctx, opts) {
    if (!ctx.updateMcqDeck) {
      return { ok: false, errorCode: 'execution_error', error: 'MCQ update service unavailable.', summary: 'Reorder failed' };
    }
    const loaded = await resolveFullDeck(args.deckId, ctx, opts?.signal);
    if (!loaded.ok) {
      return { ok: false, errorCode: loaded.code, error: loaded.error, summary: loaded.code === 'aborted' ? 'Reorder stopped' : 'Skipped due to incomplete deck' };
    }
    if (opts?.signal?.aborted) {
      return { ok: false, errorCode: 'aborted', error: 'Stopped before reordering deck.', summary: 'Reorder stopped' };
    }
    const map = new Map(loaded.deck.cards.map((c) => [c.id || '', c]));
    if (
      args.orderedQuestionIds.length !== loaded.deck.cards.length ||
      args.orderedQuestionIds.some((id) => !map.has(id))
    ) {
      return {
        ok: false,
        errorCode: 'conflict',
        error: 'orderedQuestionIds must match the exact set of existing question IDs in the deck.',
        summary: 'Reorder permutation mismatch',
      };
    }

    const reordered = args.orderedQuestionIds.map((id) => map.get(id)!);
    let saved;
    try {
      saved = await ctx.updateMcqDeck(
        { deckId: args.deckId, cards: reordered },
        opts?.signal ? { signal: opts.signal } : undefined
      );
    } catch (err) {
      if (isAbortError(err) || opts?.signal?.aborted) {
        return { ok: false, errorCode: 'aborted', error: 'Stopped while reordering deck.', summary: 'Reorder stopped' };
      }
      return { ok: false, errorCode: 'execution_error', error: err instanceof Error ? err.message : 'Could not reorder deck.', summary: 'Reorder failed' };
    }
    if (saved.aborted) {
      return { ok: false, errorCode: 'aborted', error: saved.error || 'Stopped while reordering deck.', summary: 'Reorder stopped' };
    }
    if (!saved.ok) {
      return { ok: false, errorCode: 'execution_error', error: saved.error || 'Could not reorder deck.', summary: 'Reorder failed' };
    }
    const verification = buildMcqWriteVerification({
      deckId: args.deckId,
      expectedCards: reordered,
      saveResult: saved,
    });
    const isPartial = verification.status === 'partially_completed';
    return {
      ok: verification.status !== 'failed' && !isPartial,
      ...(isPartial ? { partialStatus: 'partially_completed' as const } : {}),
      summary: `Reordered ${reordered.length} questions in "${loaded.deck.title}"`,
      affectedResources: [{ type: 'mcq_deck', id: args.deckId, title: loaded.deck.title }],
      verification,
      ...(isPartial ? { error: verification.message } : {}),
      data: { deckId: args.deckId, questionCount: reordered.length, verificationStatus: verification.status },
    };
  },
};

export const mergeMcqDecksTool: AgentToolDefinition<{
  sourceDeckId: string;
  targetDeckId: string;
  deleteSourceAfterMerge: boolean;
}> = {
  name: 'merge_mcq_decks',
  description:
    'High-impact merge: append unique questions from sourceDeckId into targetDeckId (deduping exact duplicates). Keeps sourceDeckId by default unless deleteSourceAfterMerge is explicitly true.',
  category: 'mcq',
  permissionTier: 'high_impact',
  parameters: {
    type: 'object',
    properties: {
      sourceDeckId: { type: 'string', description: 'Deck to copy questions from.' },
      targetDeckId: { type: 'string', description: 'Destination deck to keep.' },
      deleteSourceAfterMerge: {
        type: 'boolean',
        description: 'Delete source deck after verified merge (default false).',
      },
    },
    required: ['sourceDeckId', 'targetDeckId'],
  },
  validate(rawArgs, ctx) {
    if (!ctx.updateMcqDeck) return { ok: false, code: 'conflict', error: 'MCQ update service unavailable.' };
    const obj = asObj(rawArgs);
    const sourceDeckId = asTrimmed(obj.sourceDeckId, 160);
    const targetDeckId = asTrimmed(obj.targetDeckId, 160);
    if (!sourceDeckId || !targetDeckId || sourceDeckId === targetDeckId) {
      return { ok: false, code: 'invalid_arguments', error: 'Provide two distinct MCQ deck IDs.' };
    }
    if (obj.deleteSourceAfterMerge === true && !ctx.deleteMcqDeck) {
      return { ok: false, code: 'conflict', error: 'MCQ delete service unavailable.' };
    }
    const decks = ctx.getMcqDecks();
    if (!decks.some((d) => d.id === sourceDeckId) || !decks.some((d) => d.id === targetDeckId)) {
      return { ok: false, code: 'not_found', error: 'One or both MCQ decks were not found.' };
    }
    return {
      ok: true,
      args: { sourceDeckId, targetDeckId, deleteSourceAfterMerge: obj.deleteSourceAfterMerge === true },
    };
  },
  buildPreview(args, ctx) {
    const decks = ctx.getMcqDecks();
    const src = decks.find((d) => d.id === args.sourceDeckId);
    const dst = decks.find((d) => d.id === args.targetDeckId);
    return {
      title: `Merge "${src?.title || args.sourceDeckId}" → "${dst?.title || args.targetDeckId}"`,
      summary: `Combine unique questions into "${dst?.title || args.targetDeckId}"${args.deleteSourceAfterMerge ? ' and permanently delete the source deck (linked flashcards will be detached safely).' : ' while keeping the source deck intact.'}`,
      targetLabel: dst?.title || args.targetDeckId,
      resourceType: 'mcq_deck',
      resourceId: args.targetDeckId,
      destructive: args.deleteSourceAfterMerge,
      warnings: args.deleteSourceAfterMerge
        ? ['Source deck deletion is permanent after merge verification. Linked flashcards will be detached, not deleted.']
        : ['Exact duplicate questions will be skipped, keeping the richer copy.'],
      changes: [
        { label: 'Source deck', after: `${src?.title || args.sourceDeckId} (${src?.cardCount ?? 0} questions)` },
        { label: 'Target deck', after: `${dst?.title || args.targetDeckId} (${dst?.cardCount ?? 0} questions)` },
      ],
    };
  },
  async execute(args, ctx, opts) {
    if (!ctx.updateMcqDeck) {
      return { ok: false, errorCode: 'execution_error', error: 'MCQ update service unavailable.', summary: 'Merge failed' };
    }
    const srcLoaded = await resolveFullDeck(args.sourceDeckId, ctx, opts?.signal);
    if (!srcLoaded.ok) return { ok: false, errorCode: srcLoaded.code, error: srcLoaded.error, summary: srcLoaded.code === 'aborted' ? 'Merge stopped' : 'Source deck incomplete' };
    const dstLoaded = await resolveFullDeck(args.targetDeckId, ctx, opts?.signal);
    if (!dstLoaded.ok) return { ok: false, errorCode: dstLoaded.code, error: dstLoaded.error, summary: dstLoaded.code === 'aborted' ? 'Merge stopped' : 'Target deck incomplete' };
    if (opts?.signal?.aborted) {
      return { ok: false, errorCode: 'aborted', error: 'Stopped before merging MCQ decks.', summary: 'Merge stopped' };
    }

    const { kept, skippedCount } = dedupeExactCards([...dstLoaded.deck.cards, ...srcLoaded.deck.cards]);
    let saved;
    try {
      saved = await ctx.updateMcqDeck(
        { deckId: args.targetDeckId, cards: kept },
        opts?.signal ? { signal: opts.signal } : undefined
      );
    } catch (err) {
      if (isAbortError(err) || opts?.signal?.aborted) {
        return { ok: false, errorCode: 'aborted', error: 'Stopped while merging MCQ decks.', summary: 'Merge stopped' };
      }
      return { ok: false, errorCode: 'execution_error', error: err instanceof Error ? err.message : 'Could not merge MCQ decks.', summary: 'Merge failed' };
    }
    if (saved.aborted) {
      return { ok: false, errorCode: 'aborted', error: saved.error || 'Stopped while merging MCQ decks.', summary: 'Merge stopped' };
    }
    if (!saved.ok) {
      return { ok: false, errorCode: 'execution_error', error: saved.error || 'Could not merge MCQ decks.', summary: 'Merge failed' };
    }

    const mergeVerification = buildMcqWriteVerification({
      deckId: args.targetDeckId,
      expectedCards: kept,
      saveResult: saved,
      suffix: ` (${skippedCount} duplicate(s) skipped).`,
    });

    let sourceDeleted = false;
    let suffixMsg = '';
    if (
      args.deleteSourceAfterMerge &&
      ctx.deleteMcqDeck &&
      mergeVerification.status === 'verified' &&
      !opts?.signal?.aborted
    ) {
      ctx.updateWorkspace((prev) => detachFlashcardsFromDeletedMcq(prev, args.sourceDeckId).workspace);
      const del = await ctx.deleteMcqDeck(
        args.sourceDeckId,
        opts?.signal ? { signal: opts.signal } : undefined
      );
      sourceDeleted = del.ok;
      suffixMsg = del.ok
        ? ' Source deck deleted and linked flashcards detached.'
        : ' Source deck could not be deleted — please review.';
    } else if (args.deleteSourceAfterMerge && mergeVerification.status !== 'verified') {
      suffixMsg = ' Source deck kept because target verification did not fully confirm.';
    }

    const isPartial =
      mergeVerification.status === 'partially_completed' ||
      (args.deleteSourceAfterMerge && !sourceDeleted && mergeVerification.status === 'verified');

    return {
      ok: mergeVerification.status !== 'failed' && !isPartial,
      ...(isPartial ? { partialStatus: 'partially_completed' as const } : {}),
      summary: `Merged "${srcLoaded.deck.title}" into "${dstLoaded.deck.title}"`,
      affectedResources: [
        { type: 'mcq_deck', id: args.targetDeckId, title: dstLoaded.deck.title },
        ...(sourceDeleted ? [{ type: 'mcq_deck' as const, id: args.sourceDeckId, title: srcLoaded.deck.title }] : []),
      ],
      verification: {
        ...mergeVerification,
        message: `${mergeVerification.message}${suffixMsg}`,
      },
      ...(isPartial ? { error: `${mergeVerification.message}${suffixMsg}` } : {}),
      data: {
        targetDeckId: args.targetDeckId,
        totalQuestions: kept.length,
        skippedDuplicates: skippedCount,
        sourceDeleted,
        verificationStatus: mergeVerification.status,
      },
    };
  },
};

export const deleteMcqQuestionsTool: AgentToolDefinition<{
  deckId: string;
  questionIds: string[];
}> = {
  name: 'delete_mcq_questions',
  description:
    'High-impact deletion of specific MCQ questions by exact IDs (1 to 15 max). Refuses to delete all questions from a deck (use delete_mcq_deck instead) and safely detaches linked flashcards.',
  category: 'mcq',
  permissionTier: 'high_impact',
  parameters: {
    type: 'object',
    properties: {
      deckId: { type: 'string', description: 'MCQ deck ID.' },
      questionIds: {
        type: 'array',
        description: 'Exact question IDs to remove (1 to 15).',
        items: { type: 'string' },
      },
    },
    required: ['deckId', 'questionIds'],
  },
  validate(rawArgs, ctx) {
    if (!ctx.updateMcqDeck) return { ok: false, code: 'conflict', error: 'MCQ update service unavailable.' };
    const obj = asObj(rawArgs);
    const deckId = asTrimmed(obj.deckId, 160);
    if (!deckId) return { ok: false, code: 'invalid_arguments', error: 'deckId is required.' };
    if (!ctx.getMcqDecks().some((d) => d.id === deckId)) {
      return { ok: false, code: 'not_found', error: `MCQ deck "${deckId}" not found.` };
    }
    const ids = Array.isArray(obj.questionIds)
      ? Array.from(new Set(obj.questionIds.map((x) => asTrimmed(x, 160)).filter(Boolean)))
      : [];
    if (ids.length === 0 || ids.length > 15) {
      return { ok: false, code: 'invalid_arguments', error: 'Provide between 1 and 15 exact questionIds.' };
    }
    return { ok: true, args: { deckId, questionIds: ids } };
  },
  getExpectedVersion(args, ctx) {
    const d = ctx.getMcqDecks().find((x) => x.id === args.deckId);
    return d ? computeMcqDeckVersion(d, ctx.getWorkspace()) : undefined;
  },
  buildPreview(args, ctx) {
    const d = ctx.getMcqDecks().find((x) => x.id === args.deckId);
    return {
      title: `Delete ${args.questionIds.length} MCQ question${args.questionIds.length === 1 ? '' : 's'}`,
      summary: `Permanently delete ${args.questionIds.length} exact question(s) from "${d?.title || args.deckId}". Linked flashcards will be detached safely, preserving SRS history.`,
      targetLabel: d?.title || args.deckId,
      resourceType: 'mcq_question',
      resourceId: args.deckId,
      destructive: true,
      warnings: [
        'This action removes the listed question IDs from the MCQ deck. Derived flashcards will be marked detached instead of deleted.',
      ],
      changes: [
        { label: `Question IDs (${args.questionIds.length})`, before: args.questionIds.join(', '), after: 'Will be permanently removed.' },
      ],
    };
  },
  async execute(args, ctx, opts) {
    if (!ctx.updateMcqDeck) {
      return { ok: false, errorCode: 'execution_error', error: 'MCQ update service unavailable.', summary: 'Delete failed' };
    }
    const loaded = await resolveFullDeck(args.deckId, ctx, opts?.signal);
    if (!loaded.ok) {
      return { ok: false, errorCode: loaded.code, error: loaded.error, summary: loaded.code === 'aborted' ? 'Delete stopped' : 'Skipped due to incomplete deck' };
    }
    if (opts?.signal?.aborted) {
      return { ok: false, errorCode: 'aborted', error: 'Stopped before deleting MCQ questions.', summary: 'Delete stopped' };
    }
    if (opts?.expectedVersion && computeMcqDeckVersion(loaded.summary, ctx.getWorkspace()) !== opts.expectedVersion) {
      return { ok: false, errorCode: 'conflict', error: 'Deck changed since preview generation.', summary: 'Skipped due to conflict' };
    }

    const delSet = new Set(args.questionIds);
    const missing = args.questionIds.filter((id) => !loaded.deck.cards.some((c) => c.id === id));
    if (missing.length > 0) {
      return { ok: false, errorCode: 'not_found', error: `Question ID(s) not found: ${missing.join(', ')}`, summary: 'Question not found' };
    }
    const surviving = loaded.deck.cards.filter((c) => !delSet.has(c.id || ''));
    if (surviving.length === 0) {
      return {
        ok: false,
        errorCode: 'conflict',
        error: 'Cannot delete every question from a deck. Use delete_mcq_deck if you want to remove the entire deck.',
        summary: 'Cannot empty deck',
      };
    }

    let saved;
    try {
      saved = await ctx.updateMcqDeck(
        { deckId: args.deckId, cards: surviving, deletedQuestionIds: args.questionIds },
        opts?.signal ? { signal: opts.signal } : undefined
      );
    } catch (err) {
      if (isAbortError(err) || opts?.signal?.aborted) {
        return { ok: false, errorCode: 'aborted', error: 'Stopped while deleting MCQ questions.', summary: 'Delete stopped' };
      }
      return { ok: false, errorCode: 'execution_error', error: err instanceof Error ? err.message : 'Could not update deck.', summary: 'Delete failed' };
    }
    if (saved.aborted) {
      return { ok: false, errorCode: 'aborted', error: saved.error || 'Stopped while deleting MCQ questions.', summary: 'Delete stopped' };
    }
    if (!saved.ok) {
      return { ok: false, errorCode: 'execution_error', error: saved.error || 'Could not update deck.', summary: 'Delete failed' };
    }

    let detachedCount = 0;
    const survivingCardIds = surviving
      .map((c) => c.cardId || c.id || '')
      .filter(Boolean);
    if (!opts?.signal?.aborted) {
      ctx.updateWorkspace((prev) => {
        const det = detachFlashcardsFromDeletedMcq(prev, args.deckId, survivingCardIds);
        detachedCount = det.detachedCount;
        return det.workspace;
      });
    }

    const verification = buildMcqWriteVerification({
      deckId: args.deckId,
      expectedCards: surviving,
      deletedQuestionIds: args.questionIds,
      saveResult: saved,
      suffix: detachedCount > 0 ? ` Detached ${detachedCount} linked flashcard(s).` : '',
    });
    const isPartial = verification.status === 'partially_completed';

    return {
      ok: verification.status !== 'failed' && !isPartial,
      ...(isPartial ? { partialStatus: 'partially_completed' as const } : {}),
      summary: `Deleted ${args.questionIds.length} MCQ question${args.questionIds.length === 1 ? '' : 's'}`,
      affectedResources: args.questionIds.map((id) => ({ type: 'mcq_question', id, title: id })),
      verification,
      ...(isPartial ? { error: verification.message } : {}),
      data: {
        deckId: args.deckId,
        deletedCount: args.questionIds.length,
        remainingCount: surviving.length,
        detachedCount,
        verificationStatus: verification.status,
      },
    };
  },
};

export const deleteMcqDeckTool: AgentToolDefinition<{ deckId: string }> = {
  name: 'delete_mcq_deck',
  description:
    'High-impact permanent deletion of one exact MCQ deck by deckId. Linked flashcards are non-destructively detached (never deleted) so SRS history is preserved.',
  category: 'mcq',
  permissionTier: 'high_impact',
  parameters: {
    type: 'object',
    properties: {
      deckId: { type: 'string', description: 'Exact MCQ deck ID to permanently delete.' },
    },
    required: ['deckId'],
  },
  validate(rawArgs, ctx) {
    if (!ctx.deleteMcqDeck) return { ok: false, code: 'conflict', error: 'MCQ delete service unavailable.' };
    const obj = asObj(rawArgs);
    const deckId = asTrimmed(obj.deckId, 160);
    if (!deckId) return { ok: false, code: 'invalid_arguments', error: 'deckId is required.' };
    if (!ctx.getMcqDecks().some((d) => d.id === deckId)) {
      return { ok: false, code: 'not_found', error: `MCQ deck "${deckId}" not found.` };
    }
    return { ok: true, args: { deckId } };
  },
  getExpectedVersion(args, ctx) {
    const d = ctx.getMcqDecks().find((x) => x.id === args.deckId);
    return d ? computeMcqDeckVersion(d, ctx.getWorkspace()) : undefined;
  },
  buildPreview(args, ctx) {
    const ws = ctx.getWorkspace();
    const d = ctx.getMcqDecks().find((x) => x.id === args.deckId);
    const linkedFc = ws.flashcards.filter((c) => c.sourceMcqDeckId === args.deckId).length;
    return {
      title: `Delete MCQ deck "${d?.title || args.deckId}"`,
      summary: `Permanently delete this MCQ deck (${d?.cardCount ?? 0} questions).`,
      targetLabel: `${d?.subject || 'Uncategorized'} · ${d?.title || args.deckId}`,
      resourceType: 'mcq_deck',
      resourceId: args.deckId,
      destructive: true,
      warnings: [
        `Permanently removes "${d?.title || args.deckId}" and all ${d?.cardCount ?? 0} question(s).`,
        ...(linkedFc > 0
          ? [`${linkedFc} linked flashcard(s) will be detached safely so your SRS review history is preserved.`]
          : []),
      ],
      changes: [
        {
          label: 'Deck to delete',
          before: `${d?.title || args.deckId} (${d?.cardCount ?? 0} questions)`,
          after: 'Permanently deleted after confirmation.',
        },
      ],
    };
  },
  async execute(args, ctx, opts) {
    if (!ctx.deleteMcqDeck) {
      return { ok: false, errorCode: 'execution_error', error: 'MCQ delete service unavailable.', summary: 'Delete failed' };
    }
    if (opts?.signal?.aborted) {
      return { ok: false, errorCode: 'aborted', error: 'Stopped before deleting MCQ deck.', summary: 'Delete stopped' };
    }
    const existing = ctx.getMcqDecks().find((d) => d.id === args.deckId);
    if (!existing) {
      return { ok: false, errorCode: 'not_found', error: 'MCQ deck no longer exists.', summary: 'Deck not found' };
    }
    if (opts?.expectedVersion && computeMcqDeckVersion(existing, ctx.getWorkspace()) !== opts.expectedVersion) {
      return { ok: false, errorCode: 'conflict', error: 'Deck changed since preview generation.', summary: 'Skipped due to conflict' };
    }

    let del;
    try {
      del = await ctx.deleteMcqDeck(args.deckId, opts?.signal ? { signal: opts.signal } : undefined);
    } catch (err) {
      if (isAbortError(err) || opts?.signal?.aborted) {
        return { ok: false, errorCode: 'aborted', error: 'Stopped while deleting MCQ deck.', summary: 'Delete stopped' };
      }
      return { ok: false, errorCode: 'execution_error', error: err instanceof Error ? err.message : 'Could not delete MCQ deck.', summary: 'Delete failed' };
    }
    if (del.aborted) {
      return { ok: false, errorCode: 'aborted', error: del.error || 'Stopped while deleting MCQ deck.', summary: 'Delete stopped' };
    }
    if (!del.ok) {
      return { ok: false, errorCode: 'execution_error', error: del.error || 'Could not delete MCQ deck.', summary: 'Delete failed' };
    }

    let detachedCount = 0;
    if (!opts?.signal?.aborted) {
      ctx.updateWorkspace((prev) => {
        const det = detachFlashcardsFromDeletedMcq(prev, args.deckId);
        detachedCount = det.detachedCount;
        return {
          ...det.workspace,
          mcqFolders: (det.workspace.mcqFolders || []).map((f) => ({
            ...f,
            deckIds: (f.deckIds || []).filter((id) => id !== args.deckId),
          })),
        };
      });
    }

    const delStatus = del.verificationStatus
      ? del.verificationStatus
      : del.verified === false
        ? 'saved_unverified'
        : verifyMcqDeckDeleted({ deckId: args.deckId, stillPresent: ctx.getMcqDecks().some((d) => d.id === args.deckId) }).status;

    const isPartial = delStatus === 'partially_completed';
    const message =
      del.verificationMessage ||
      (delStatus === 'verified'
        ? `Verified deck removed.${detachedCount > 0 ? ` Detached ${detachedCount} linked flashcard(s).` : ''}`
        : delStatus === 'saved_unverified'
          ? `Delete requested; cloud read-back verification unavailable.${detachedCount > 0 ? ` Detached ${detachedCount} linked flashcard(s).` : ''}`
          : `Delete returned success, but deck "${args.deckId}" still appeared on read-back.`);

    return {
      ok: delStatus !== 'failed' && !isPartial,
      ...(isPartial ? { partialStatus: 'partially_completed' as const } : {}),
      summary: `Deleted MCQ deck "${existing.title}"`,
      affectedResources: [{ type: 'mcq_deck', id: args.deckId, title: existing.title }],
      verification: {
        verified: delStatus === 'verified',
        status: delStatus,
        message,
      },
      ...(isPartial ? { error: message } : {}),
      data: { deletedDeckId: args.deckId, detachedCount, verificationStatus: delStatus },
    };
  },
};

export function registerMcqTools(registry: AgentToolRegistry): void {
  registry.register(listMcqDecksTool);
  registry.register(inspectMcqDeckTool);
  registry.register(searchMcqQuestionsTool);
  registry.register(createMcqDeckTool);
  registry.register(appendMcqQuestionsTool);
  registry.register(updateMcqQuestionTool);
  registry.register(reorderMcqQuestionsTool);
  registry.register(mergeMcqDecksTool);
  registry.register(deleteMcqQuestionsTool);
  registry.register(deleteMcqDeckTool);
}
