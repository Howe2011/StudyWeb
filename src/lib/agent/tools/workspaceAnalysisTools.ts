/**
 * Cross-Workspace Weak-Area Analysis Tool for StudyWeb.
 *
 * Strictly grounded in real workspace records:
 * - Specification `confidence` & `completed` flags (`StudyTopic`).
 * - Flashcard SRS state (`box`, `lapses`, `dueAt`, `reps` in `StudyFlashcard`).
 * - Loaded MCQ deck metadata (honestly reports unloaded decks without fabricating scores).
 * Never invents mastery scores or quiz accuracy.
 */

import type { AgentToolRegistry } from '../toolRegistry.ts';
import type { AgentToolDefinition } from '../types.ts';
import type { StudySubject, WorkspaceData } from '../../../types.ts';

function asObj(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
}

function findSubject(ws: WorkspaceData, idOrName: string): StudySubject | undefined {
  const q = idOrName.trim();
  if (!q) return undefined;
  return (
    (ws.subjects || []).find((s) => s.id === q) ||
    (ws.subjects || []).find((s) => s.name.trim().toLowerCase() === q.toLowerCase())
  );
}

export const analyzeWeakAreasTool: AgentToolDefinition<{ subjectId?: string }> = {
  name: 'analyze_weak_areas',
  description:
    'Identify real weak areas across StudyWeb using specification confidence/completion, flashcard Leitner box/lapses/due counts, upcoming exam dates, and overdue tasks. Strictly grounded in actual stored data.',
  category: 'analysis',
  permissionTier: 'read',
  parameters: {
    type: 'object',
    properties: {
      subjectId: {
        type: 'string',
        description: 'Optional subject ID or exact subject name.',
      },
    },
  },
  validate(rawArgs, ctx) {
    const obj = asObj(rawArgs);
    if (typeof obj.subjectId === 'string' && obj.subjectId.trim()) {
      const s = findSubject(ctx.getWorkspace(), obj.subjectId);
      if (!s) return { ok: false, code: 'not_found', error: `Subject "${obj.subjectId}" not found.` };
      return { ok: true, args: { subjectId: s.id } };
    }
    return { ok: true, args: {} };
  },
  execute(args, ctx) {
    const ws = ctx.getWorkspace();
    const mcqs = ctx.getMcqDecks();
    const nowTs = Date.now();
    const today = new Date().toISOString().slice(0, 10);

    const subjects = (ws.subjects || []).filter(
      (s) => !args.subjectId || s.id === args.subjectId
    );
    const subjectNames = new Map(ws.subjects.map((s) => [s.id, s.name]));

    const weakSpecTopics = (ws.topics || [])
      .filter((t) => !t.noteOnly && (!args.subjectId || t.subjectId === args.subjectId) && t.confidence === 1)
      .slice(0, 25)
      .map((t) => ({
        topicId: t.id,
        name: t.name,
        subjectId: t.subjectId,
        subjectName: subjectNames.get(t.subjectId) || 'Uncategorized',
        specCode: t.specCode || undefined,
        completed: Boolean(t.completed),
      }));

    const incompleteTopicsCount = (ws.topics || []).filter(
      (t) => !t.noteOnly && (!args.subjectId || t.subjectId === args.subjectId) && !t.completed
    ).length;

    const strugglingFlashcards = (ws.flashcards || [])
      .filter(
        (c) =>
          (!args.subjectId || c.subjectId === args.subjectId) &&
          ((c.lapses ?? 0) >= 2 || (c.box === 1 && (c.reps ?? 0) >= 2))
      )
      .sort((a, b) => (b.lapses ?? 0) - (a.lapses ?? 0))
      .slice(0, 20)
      .map((c) => ({
        cardId: c.id,
        subjectName: subjectNames.get(c.subjectId) || 'Uncategorized',
        sectionName: c.sectionName,
        q: c.q.slice(0, 120),
        box: c.box,
        lapses: c.lapses ?? 0,
      }));

    const dueBySubject = subjects.map((s) => {
      const cards = (ws.flashcards || []).filter((c) => c.subjectId === s.id);
      const due = cards.filter((c) => c.dueAt <= nowTs).length;
      const box1 = cards.filter((c) => c.box === 1).length;
      const overdueTasks = (ws.todos || []).filter(
        (t) => !t.done && t.subjectId === s.id && t.dueDate && t.dueDate < today
      ).length;
      return {
        subjectId: s.id,
        subjectName: s.name,
        examDate: s.examDate || undefined,
        dueFlashcards: due,
        box1Flashcards: box1,
        totalFlashcards: cards.length,
        overdueTasks,
      };
    });

    const overdueTasks = (ws.todos || [])
      .filter((t) => !t.done && (!args.subjectId || t.subjectId === args.subjectId) && t.dueDate && t.dueDate < today)
      .slice(0, 15)
      .map((t) => ({
        taskId: t.id,
        title: t.title,
        dueDate: t.dueDate,
        subjectName: t.subjectId ? subjectNames.get(t.subjectId) : undefined,
      }));

    return {
      ok: true,
      summary: `Analyzed weak areas (${weakSpecTopics.length} weak topics, ${strugglingFlashcards.length} struggling flashcards, ${overdueTasks.length} overdue tasks)`,
      data: {
        weakSpecTopics,
        incompleteTopicsCount,
        strugglingFlashcards,
        overdueTasks,
        subjectBreakdown: dueBySubject,
        mcqDeckCount: mcqs.length,
        note: 'Based strictly on recorded specification confidence, completion flags, flashcard SRS history, and due dates. Separate per-question MCQ accuracy history is not stored inside deck summaries.',
      },
    };
  },
};

export function registerWorkspaceAnalysisTools(registry: AgentToolRegistry): void {
  registry.register(analyzeWeakAreasTool);
}
