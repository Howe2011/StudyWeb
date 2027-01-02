/**
 * Content-aware MCQ persistence read-back verification for StudyWeb's AI Agent.
 *
 * Verifies actual persisted deck contents — never just deck existence or cardCount —
 * and returns explicit, honest outcomes without ever auto-retrying mutations:
 * - `verified`: persisted read-back matches expected deck ID, metadata, count, order,
 *   question IDs, text, options, correctIndex, answer, explanation, difficulty, section,
 *   and learningItemId / cardId (or confirms deleted IDs are absent).
 * - `saved_unverified`: write succeeded, but read-back verification was unavailable
 *   (e.g., offline / pending sync / unimplemented reader).
 * - `partially_completed`: write succeeded for some aspects, but read-back disagrees
 *   on one or more expected fields/items.
 * - `failed`: write failed or target deck missing after create/update.
 * - `conflict`: concurrent modification detected during verification.
 */

import type { AgentMcqCardInput, AgentMcqDeckDetail } from './types.ts';

export type McqVerificationStatus =
  | 'verified'
  | 'saved_unverified'
  | 'partially_completed'
  | 'failed'
  | 'conflict';

export interface McqVerificationResult {
  status: McqVerificationStatus;
  verified: boolean;
  message: string;
  mismatches: string[];
  checkedCount: number;
}

function norm(s: unknown): string {
  return String(s ?? '').trim();
}

function sameStringArray(a?: string[], b?: string[]): boolean {
  const arrA = Array.isArray(a) ? a.map((x) => norm(x)) : [];
  const arrB = Array.isArray(b) ? b.map((x) => norm(x)) : [];
  if (arrA.length !== arrB.length) return false;
  for (let i = 0; i < arrA.length; i += 1) {
    if (arrA[i] !== arrB[i]) return false;
  }
  return true;
}

/**
 * Compare expected cards against read-back persisted cards.
 * Checks count, ordering, IDs (when present on expected), question text, options,
 * correctIndex, answer, explanation, difficulty, section, and learningItemId / cardId.
 */
export function verifyMcqDeckContents(params: {
  expectedDeckId: string;
  expectedTitle?: string;
  expectedSubject?: string;
  expectedCards: AgentMcqCardInput[];
  actualDeck: AgentMcqDeckDetail | null | undefined;
  deletedQuestionIds?: string[];
  verificationUnavailableReason?: string;
  checkOrder?: boolean;
}): McqVerificationResult {
  const {
    expectedDeckId,
    expectedTitle,
    expectedSubject,
    expectedCards,
    actualDeck,
    deletedQuestionIds = [],
    verificationUnavailableReason,
    checkOrder = true,
  } = params;

  if (!actualDeck) {
    if (verificationUnavailableReason) {
      return {
        status: 'saved_unverified',
        verified: false,
        message: `Saved; read-back verification unavailable (${verificationUnavailableReason}).`,
        mismatches: [],
        checkedCount: 0,
      };
    }
    return {
      status: 'failed',
      verified: false,
      message: `Read-back could not locate MCQ deck "${expectedDeckId}".`,
      mismatches: [`Deck "${expectedDeckId}" missing on read-back`],
      checkedCount: 0,
    };
  }

  const mismatches: string[] = [];

  if (actualDeck.id !== expectedDeckId) {
    mismatches.push(`Deck ID mismatch: expected "${expectedDeckId}", got "${actualDeck.id}".`);
  }
  if (expectedTitle !== undefined && norm(actualDeck.title) !== norm(expectedTitle)) {
    mismatches.push(`Deck title mismatch: expected "${expectedTitle}", got "${actualDeck.title}".`);
  }
  if (expectedSubject !== undefined && norm(actualDeck.subject) !== norm(expectedSubject)) {
    mismatches.push(`Deck subject mismatch: expected "${expectedSubject}", got "${actualDeck.subject}".`);
  }

  const actualCards = Array.isArray(actualDeck.cards) ? actualDeck.cards : [];
  if (actualCards.length !== expectedCards.length) {
    mismatches.push(
      `Question count mismatch: expected ${expectedCards.length}, got ${actualCards.length}.`
    );
  }

  // Confirm deleted IDs are genuinely absent
  if (deletedQuestionIds.length > 0) {
    const actualIdSet = new Set(actualCards.map((c) => norm(c.id)).filter(Boolean));
    for (const delId of deletedQuestionIds) {
      if (actualIdSet.has(norm(delId))) {
        mismatches.push(`Deleted question ID "${delId}" is still present after save.`);
      }
    }
  }

  const compareCount = Math.min(expectedCards.length, actualCards.length);
  const actualById = new Map<string, AgentMcqCardInput>();
  for (const c of actualCards) {
    if (c.id) actualById.set(c.id, c);
  }

  for (let i = 0; i < compareCount; i += 1) {
    const exp = expectedCards[i];
    const act = checkOrder
      ? actualCards[i]
      : (exp.id ? actualById.get(exp.id) : undefined) ?? actualCards[i];
    const label = exp.id ? `Q[${exp.id}]` : `Q#${i + 1}`;

    if (!act) {
      mismatches.push(`${label} missing from read-back deck.`);
      continue;
    }
    if (exp.id && norm(act.id) !== norm(exp.id)) {
      mismatches.push(
        `${label} ID/order mismatch at index ${i}: expected "${exp.id}", got "${act.id || '(none)'}".`
      );
    }
    if (norm(act.question) !== norm(exp.question)) {
      mismatches.push(`${label} question text mismatch.`);
    }
    if (norm(act.answer) !== norm(exp.answer)) {
      mismatches.push(`${label} answer mismatch.`);
    }
    if (exp.section !== undefined && norm(act.section || 'General') !== norm(exp.section || 'General')) {
      mismatches.push(`${label} section mismatch.`);
    }
    if (exp.options !== undefined && !sameStringArray(exp.options, act.options)) {
      mismatches.push(`${label} options mismatch.`);
    }
    if (exp.correctIndex !== undefined && act.correctIndex !== exp.correctIndex) {
      mismatches.push(
        `${label} correctIndex mismatch: expected ${exp.correctIndex}, got ${act.correctIndex}.`
      );
    }
    if (exp.explanation !== undefined && norm(act.explanation) !== norm(exp.explanation)) {
      mismatches.push(`${label} explanation mismatch.`);
    }
    if (exp.difficulty !== undefined && act.difficulty !== exp.difficulty) {
      mismatches.push(
        `${label} difficulty mismatch: expected "${exp.difficulty}", got "${act.difficulty ?? 'unset'}".`
      );
    }
    if (exp.learningItemId !== undefined && norm(act.learningItemId) !== norm(exp.learningItemId)) {
      mismatches.push(
        `${label} learningItemId mismatch: expected "${exp.learningItemId}", got "${act.learningItemId ?? 'unset'}".`
      );
    }
    if (exp.cardId !== undefined && norm(act.cardId) !== norm(exp.cardId)) {
      mismatches.push(
        `${label} cardId mismatch: expected "${exp.cardId}", got "${act.cardId ?? 'unset'}".`
      );
    }
  }

  if (mismatches.length > 0) {
    const sample = mismatches.slice(0, 3).join(' ');
    return {
      status: 'partially_completed',
      verified: false,
      message: `Saved, but read-back verification found ${mismatches.length} mismatch${mismatches.length === 1 ? '' : 'es'}: ${sample}`,
      mismatches,
      checkedCount: compareCount,
    };
  }

  return {
    status: 'verified',
    verified: true,
    message: `Saved and content-verified ${actualCards.length} question${actualCards.length === 1 ? '' : 's'}${deletedQuestionIds.length > 0 ? ` (${deletedQuestionIds.length} deleted ID${deletedQuestionIds.length === 1 ? '' : 's'} confirmed absent)` : ''}.`,
    mismatches: [],
    checkedCount: compareCount,
  };
}

/**
 * Verify that a deleted MCQ deck is genuinely absent from read-back storage.
 */
export function verifyMcqDeckDeleted(params: {
  deckId: string;
  stillPresent: boolean;
  verificationUnavailableReason?: string;
}): McqVerificationResult {
  const { deckId, stillPresent, verificationUnavailableReason } = params;
  if (verificationUnavailableReason) {
    return {
      status: 'saved_unverified',
      verified: false,
      message: `Delete requested; read-back verification unavailable (${verificationUnavailableReason}).`,
      mismatches: [],
      checkedCount: 0,
    };
  }
  if (stillPresent) {
    return {
      status: 'partially_completed',
      verified: false,
      message: `Delete returned success, but MCQ deck "${deckId}" still appeared on read-back.`,
      mismatches: [`Deck "${deckId}" still present after delete`],
      checkedCount: 1,
    };
  }
  return {
    status: 'verified',
    verified: true,
    message: `Deleted and verified MCQ deck "${deckId}" is absent.`,
    mismatches: [],
    checkedCount: 1,
  };
}

export function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { name?: string; code?: string; message?: string };
  return (
    e.name === 'AbortError' ||
    e.code === 'ABORT_ERR' ||
    (typeof e.message === 'string' && /aborted|stopped by user/i.test(e.message))
  );
}

export function throwIfAborted(signal?: AbortSignal, label = 'Operation stopped.'): void {
  if (signal?.aborted) {
    const err = new Error(label);
    err.name = 'AbortError';
    throw err;
  }
}
