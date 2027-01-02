/**
 * Subjects & Specification Agent Tools for StudyWeb.
 *
 * Read tools:
 * - `list_subjects`
 * - `inspect_specification`
 * - `compare_spec_coverage`
 *
 * Write tools (approval-gated with optimistic concurrency):
 * - `update_topic_progress`
 * - `add_spec_topic`
 * - `update_spec_topic`
 *
 * Domain invariants:
 * - Preserves stable IDs, parent-child `parentTopicId` links, notes, flashcards,
 *   `specCode`, `noteFolderId`, and `taskOnly` / `noteOnly` flags.
 * - Never infers specification mastery from generated flashcards alone; always
 *   reports `completed` and `confidence` directly from `StudyTopic`.
 */

import { buildResourceHierarchy } from '../../resourceHierarchy.ts';
import { extractPlainTextFromNote } from '../../noteSchema.ts';
import { makeId } from '../../workspaceStore.ts';
import { computeSpecTopicVersion } from '../versioning.ts';
import type { AgentToolRegistry } from '../toolRegistry.ts';
import type { AgentToolDefinition } from '../types.ts';
import type { StudySubject, StudyTopic, WorkspaceData } from '../../../types.ts';

function asObj(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
}

function asTrimmed(value: unknown, maxLen = 240): string {
  return typeof value === 'string' ? value.trim().slice(0, maxLen) : '';
}

function findSubject(ws: WorkspaceData, idOrName: string): StudySubject | undefined {
  const q = idOrName.trim();
  if (!q) return undefined;
  const byId = (ws.subjects || []).find((s) => s.id === q);
  if (byId) return byId;
  const lower = q.toLowerCase();
  return (ws.subjects || []).find((s) => s.name.trim().toLowerCase() === lower);
}

function confidenceLabel(confidence?: 0 | 1 | 2 | 3): string {
  switch (confidence) {
    case 1:
      return 'Weak';
    case 2:
      return 'Alright';
    case 3:
      return 'Mastered';
    default:
      return 'Not started';
  }
}

function isSpecTopic(t: StudyTopic): boolean {
  return !t.noteOnly;
}

function buildEmptyNote() {
  return {
    summary: '',
    sections: [],
    keyTerms: [],
    examTip: '',
    workedExample: '',
    updatedAt: new Date().toISOString(),
  };
}

export const listSubjectsTool: AgentToolDefinition<Record<string, never>> = {
  name: 'list_subjects',
  description:
    'List all StudyWeb subjects with stable IDs, exam boards, exam dates, weights, target grades, specification completion progress, and resource counts.',
  category: 'subjects',
  permissionTier: 'read',
  parameters: {
    type: 'object',
    properties: {},
  },
  validate() {
    return { ok: true, args: {} };
  },
  execute(_args, ctx) {
    const ws = ctx.getWorkspace();
    const mcqs = ctx.getMcqDecks();
    const hierarchy = buildResourceHierarchy(ws, mcqs);

    const subjects = (ws.subjects || []).map((s) => {
      const specTopics = (ws.topics || []).filter(
        (t) => t.subjectId === s.id && isSpecTopic(t)
      );
      const completedCount = specTopics.filter((t) => Boolean(t.completed)).length;
      const weakCount = specTopics.filter((t) => t.confidence === 1).length;
      const masteredCount = specTopics.filter((t) => t.confidence === 3).length;
      const node = hierarchy.subjectById.get(s.id);
      return {
        id: s.id,
        name: s.name,
        examBoard: s.examBoard || undefined,
        examDate: s.examDate || undefined,
        weight: s.weight,
        targetGrade: s.targetGrade || undefined,
        color: s.color,
        specTopics: specTopics.length,
        completedSpecTopics: completedCount,
        weakSpecTopics: weakCount,
        masteredSpecTopics: masteredCount,
        noteCount: node?.counts.notes ?? 0,
        flashcardCount: node?.counts.flashcardCards ?? 0,
        mcqDeckCount: node?.counts.mcqDecks ?? 0,
      };
    });

    return {
      ok: true,
      summary: `Listed ${subjects.length} subject${subjects.length === 1 ? '' : 's'}`,
      data: { subjects, totalCount: subjects.length },
    };
  },
};

export const inspectSpecificationTool: AgentToolDefinition<{
  subjectId: string;
  includeCompleted?: boolean;
}> = {
  name: 'inspect_specification',
  description:
    'Inspect the specification checklist for a subject: parent/child topics, spec codes, completion status, confidence (0=Not started, 1=Weak, 2=Alright, 3=Mastered), linked note presence, linked flashcard count, and version fingerprints.',
  category: 'subjects',
  permissionTier: 'read',
  parameters: {
    type: 'object',
    properties: {
      subjectId: {
        type: 'string',
        description: 'Stable subject ID (preferred) or exact subject name.',
      },
      includeCompleted: {
        type: 'boolean',
        description: 'Whether to include completed topics (default true).',
      },
    },
    required: ['subjectId'],
  },
  validate(rawArgs, ctx) {
    const obj = asObj(rawArgs);
    const subjRef = asTrimmed(obj.subjectId, 160);
    if (!subjRef) {
      return { ok: false, code: 'invalid_arguments', error: 'subjectId is required.' };
    }
    const subject = findSubject(ctx.getWorkspace(), subjRef);
    if (!subject) {
      return { ok: false, code: 'not_found', error: `Subject "${subjRef}" not found.` };
    }
    return {
      ok: true,
      args: {
        subjectId: subject.id,
        includeCompleted: obj.includeCompleted !== false,
      },
    };
  },
  execute(args, ctx) {
    const ws = ctx.getWorkspace();
    const subject = (ws.subjects || []).find((s) => s.id === args.subjectId);
    if (!subject) {
      return { ok: false, errorCode: 'not_found', error: 'Subject not found.', summary: 'Subject not found' };
    }

    const specTopics = (ws.topics || []).filter(
      (t) => t.subjectId === subject.id && isSpecTopic(t)
    );
    const filtered = args.includeCompleted
      ? specTopics
      : specTopics.filter((t) => !t.completed);

    const flashcardsByTopic = new Map<string, number>();
    for (const fc of ws.flashcards || []) {
      if (fc.topicId) {
        flashcardsByTopic.set(fc.topicId, (flashcardsByTopic.get(fc.topicId) || 0) + 1);
      }
    }

    const items = filtered.slice(0, 120).map((t) => {
      const plain = extractPlainTextFromNote(t.notes);
      return {
        id: t.id,
        name: t.name,
        parentTopicId: t.parentTopicId || null,
        specCode: t.specCode || undefined,
        subtitle: t.subtitle || undefined,
        completed: Boolean(t.completed),
        confidence: (t.confidence ?? 0) as 0 | 1 | 2 | 3,
        confidenceLabel: confidenceLabel(t.confidence),
        taskOnly: Boolean(t.taskOnly),
        hasNotes: !t.taskOnly && plain.trim().length > 0,
        linkedFlashcards: flashcardsByTopic.get(t.id) || 0,
        tags: t.tags || [],
        version: computeSpecTopicVersion(t),
      };
    });

    const completedCount = specTopics.filter((t) => Boolean(t.completed)).length;
    return {
      ok: true,
      summary: `Inspected ${subject.name} specification (${completedCount}/${specTopics.length} completed)`,
      data: {
        subject: {
          id: subject.id,
          name: subject.name,
          examBoard: subject.examBoard || undefined,
          examDate: subject.examDate || undefined,
        },
        totals: {
          totalTopics: specTopics.length,
          completed: completedCount,
          remaining: specTopics.length - completedCount,
          weak: specTopics.filter((t) => t.confidence === 1).length,
          alright: specTopics.filter((t) => t.confidence === 2).length,
          mastered: specTopics.filter((t) => t.confidence === 3).length,
          notStarted: specTopics.filter((t) => !t.confidence).length,
        },
        topics: items,
        truncated: filtered.length > items.length,
      },
    };
  },
};

export const compareSpecCoverageTool: AgentToolDefinition<{ subjectId: string }> = {
  name: 'compare_spec_coverage',
  description:
    'Identify specification topics that are missing notes, missing flashcards, incomplete, or rated weak/not-started. Uses explicit topic links only — never infers mastery from flashcard existence.',
  category: 'subjects',
  permissionTier: 'read',
  parameters: {
    type: 'object',
    properties: {
      subjectId: {
        type: 'string',
        description: 'Stable subject ID (preferred) or exact subject name.',
      },
    },
    required: ['subjectId'],
  },
  validate(rawArgs, ctx) {
    const obj = asObj(rawArgs);
    const subjRef = asTrimmed(obj.subjectId, 160);
    if (!subjRef) {
      return { ok: false, code: 'invalid_arguments', error: 'subjectId is required.' };
    }
    const subject = findSubject(ctx.getWorkspace(), subjRef);
    if (!subject) {
      return { ok: false, code: 'not_found', error: `Subject "${subjRef}" not found.` };
    }
    return { ok: true, args: { subjectId: subject.id } };
  },
  execute(args, ctx) {
    const ws = ctx.getWorkspace();
    const subject = (ws.subjects || []).find((s) => s.id === args.subjectId);
    if (!subject) {
      return { ok: false, errorCode: 'not_found', error: 'Subject not found.', summary: 'Subject not found' };
    }

    const specTopics = (ws.topics || []).filter(
      (t) => t.subjectId === subject.id && isSpecTopic(t)
    );
    const flashcardsByTopic = new Map<string, number>();
    for (const fc of ws.flashcards || []) {
      if (fc.topicId) {
        flashcardsByTopic.set(fc.topicId, (flashcardsByTopic.get(fc.topicId) || 0) + 1);
      }
    }

    const missingNotes: Array<{ id: string; name: string; specCode?: string }> = [];
    const missingFlashcards: Array<{ id: string; name: string; specCode?: string }> = [];
    const weakTopics: Array<{ id: string; name: string; specCode?: string; completed: boolean }> = [];
    const unratedIncomplete: Array<{ id: string; name: string; specCode?: string }> = [];

    for (const t of specTopics) {
      const hasNotes = !t.taskOnly && extractPlainTextFromNote(t.notes).trim().length > 0;
      const fcCount = flashcardsByTopic.get(t.id) || 0;
      const ref = { id: t.id, name: t.name, ...(t.specCode ? { specCode: t.specCode } : {}) };
      if (!hasNotes) missingNotes.push(ref);
      if (fcCount === 0) missingFlashcards.push(ref);
      if (t.confidence === 1) weakTopics.push({ ...ref, completed: Boolean(t.completed) });
      if (!t.completed && !t.confidence) unratedIncomplete.push(ref);
    }

    const completionRate =
      specTopics.length > 0
        ? Math.round((specTopics.filter((t) => Boolean(t.completed)).length / specTopics.length) * 100)
        : 0;

    return {
      ok: true,
      summary: `Checked coverage for ${subject.name} (${missingNotes.length} missing notes, ${weakTopics.length} weak)`,
      data: {
        subjectId: subject.id,
        subjectName: subject.name,
        totalSpecTopics: specTopics.length,
        completionRatePercent: completionRate,
        withNotesCount: specTopics.length - missingNotes.length,
        withLinkedFlashcardsCount: specTopics.length - missingFlashcards.length,
        missingNotes: missingNotes.slice(0, 40),
        missingFlashcards: missingFlashcards.slice(0, 40),
        weakTopics: weakTopics.slice(0, 40),
        unratedIncomplete: unratedIncomplete.slice(0, 40),
        note: 'Coverage counts rely strictly on explicit topic links (`topicId`) and note content. Mastery is never inferred from flashcard existence alone.',
      },
    };
  },
};

export const updateTopicProgressTool: AgentToolDefinition<{
  topicId: string;
  completed?: boolean;
  confidence?: 0 | 1 | 2 | 3;
}> = {
  name: 'update_topic_progress',
  description:
    'Update completion status and/or confidence rating (0=Not started, 1=Weak, 2=Alright, 3=Mastered) for an existing specification topic. Preserves all notes, flashcards, folder placement, and hierarchy links.',
  category: 'subjects',
  permissionTier: 'ordinary_write',
  parameters: {
    type: 'object',
    properties: {
      topicId: {
        type: 'string',
        description: 'Stable StudyTopic ID from inspect_specification.',
      },
      completed: {
        type: 'boolean',
        description: 'New completion state.',
      },
      confidence: {
        type: 'integer',
        description: 'New confidence rating: 0 (Not started), 1 (Weak), 2 (Alright), or 3 (Mastered).',
      },
    },
    required: ['topicId'],
  },
  validate(rawArgs, ctx) {
    const obj = asObj(rawArgs);
    const topicId = asTrimmed(obj.topicId, 160);
    if (!topicId) {
      return { ok: false, code: 'invalid_arguments', error: 'topicId is required.' };
    }
    const topic = (ctx.getWorkspace().topics || []).find((t) => t.id === topicId);
    if (!topic) {
      return { ok: false, code: 'not_found', error: `Topic "${topicId}" not found.` };
    }
    const hasCompleted = typeof obj.completed === 'boolean';
    const hasConfidence =
      obj.confidence === 0 || obj.confidence === 1 || obj.confidence === 2 || obj.confidence === 3;
    if (!hasCompleted && !hasConfidence) {
      return {
        ok: false,
        code: 'invalid_arguments',
        error: 'Provide at least one of completed (boolean) or confidence (0–3).',
      };
    }
    return {
      ok: true,
      args: {
        topicId,
        ...(hasCompleted ? { completed: obj.completed as boolean } : {}),
        ...(hasConfidence ? { confidence: obj.confidence as 0 | 1 | 2 | 3 } : {}),
      },
    };
  },
  getExpectedVersion(args, ctx) {
    const topic = (ctx.getWorkspace().topics || []).find((t) => t.id === args.topicId);
    return topic ? computeSpecTopicVersion(topic) : undefined;
  },
  buildPreview(args, ctx) {
    const ws = ctx.getWorkspace();
    const topic = ws.topics.find((t) => t.id === args.topicId);
    const subject = topic ? ws.subjects.find((s) => s.id === topic.subjectId) : undefined;
    const changes: Array<{ label: string; before?: string; after: string }> = [];
    if (args.completed !== undefined) {
      changes.push({
        label: 'Completion',
        before: topic?.completed ? 'Completed' : 'Incomplete',
        after: args.completed ? 'Completed' : 'Incomplete',
      });
    }
    if (args.confidence !== undefined) {
      changes.push({
        label: 'Confidence',
        before: confidenceLabel(topic?.confidence),
        after: confidenceLabel(args.confidence),
      });
    }
    return {
      title: 'Update specification progress',
      summary: `Update progress for "${topic?.name || args.topicId}". Notes, flashcards, and links will be preserved.`,
      targetLabel: subject ? `${subject.name} · ${topic?.name || ''}` : topic?.name || args.topicId,
      resourceType: 'spec_topic',
      resourceId: args.topicId,
      changes,
    };
  },
  execute(args, ctx, opts) {
    const ws = ctx.getWorkspace();
    const topic = ws.topics.find((t) => t.id === args.topicId);
    if (!topic) {
      return { ok: false, errorCode: 'not_found', error: 'Topic no longer exists.', summary: 'Topic not found' };
    }
    if (opts?.expectedVersion && computeSpecTopicVersion(topic) !== opts.expectedVersion) {
      return {
        ok: false,
        errorCode: 'conflict',
        error: 'This topic changed since the preview was prepared. Nothing was overwritten.',
        summary: 'Skipped due to conflict',
      };
    }

    const previousSnapshot = {
      topicId: topic.id,
      completed: Boolean(topic.completed),
      confidence: topic.confidence ?? 0,
    };
    const nowIso = new Date().toISOString();

    ctx.updateWorkspace((prev) => ({
      ...prev,
      topics: prev.topics.map((t) =>
        t.id === args.topicId
          ? {
              ...t,
              ...(args.completed !== undefined ? { completed: args.completed } : {}),
              ...(args.confidence !== undefined ? { confidence: args.confidence } : {}),
            }
          : t
      ),
      updatedAt: nowIso,
    }));

    const after = ctx.getWorkspace().topics.find((t) => t.id === args.topicId);
    const verified = Boolean(
      after &&
        (args.completed === undefined || Boolean(after.completed) === args.completed) &&
        (args.confidence === undefined || (after.confidence ?? 0) === args.confidence)
    );
    return {
      ok: verified,
      summary: `Updated progress for "${topic.name}"`,
      affectedResources: [{ type: 'spec_topic', id: topic.id, title: topic.name }],
      previousSnapshot,
      verification: {
        verified,
        message: verified ? 'Saved and verified in specification.' : 'Update could not be verified.',
        ...(after ? { newVersion: computeSpecTopicVersion(after) } : {}),
      },
      data: {
        topicId: topic.id,
        completed: Boolean(after?.completed),
        confidence: after?.confidence ?? 0,
      },
    };
  },
};

export const addSpecTopicTool: AgentToolDefinition<{
  subjectId: string;
  name: string;
  parentTopicId?: string;
  specCode?: string;
  subtitle?: string;
  taskOnly?: boolean;
}> = {
  name: 'add_spec_topic',
  description:
    'Add a new specification topic (or sub-topic under an existing parentTopicId) to a subject. Uses `taskOnly: true` by default so it appears cleanly in Subjects Specification without cluttering Notes Studio unless requested.',
  category: 'subjects',
  permissionTier: 'ordinary_write',
  parameters: {
    type: 'object',
    properties: {
      subjectId: { type: 'string', description: 'Target subject ID or exact subject name.' },
      name: { type: 'string', description: 'Topic title.' },
      parentTopicId: { type: 'string', description: 'Optional parent topic ID inside the same subject.' },
      specCode: { type: 'string', description: 'Optional specification code (e.g. "4.1.2").' },
      subtitle: { type: 'string', description: 'Optional short description.' },
      taskOnly: {
        type: 'boolean',
        description: 'When true (default), creates a specification-only item without adding an empty note.',
      },
    },
    required: ['subjectId', 'name'],
  },
  validate(rawArgs, ctx) {
    const obj = asObj(rawArgs);
    const subjRef = asTrimmed(obj.subjectId, 160);
    const name = asTrimmed(obj.name, 160);
    if (!subjRef) return { ok: false, code: 'invalid_arguments', error: 'subjectId is required.' };
    if (!name) return { ok: false, code: 'invalid_arguments', error: 'Topic name is required.' };

    const ws = ctx.getWorkspace();
    const subject = findSubject(ws, subjRef);
    if (!subject) return { ok: false, code: 'not_found', error: `Subject "${subjRef}" not found.` };

    const parentTopicId = asTrimmed(obj.parentTopicId, 160) || undefined;
    if (parentTopicId) {
      const parent = ws.topics.find((t) => t.id === parentTopicId && t.subjectId === subject.id);
      if (!parent) {
        return {
          ok: false,
          code: 'not_found',
          error: `Parent topic "${parentTopicId}" was not found in ${subject.name}.`,
        };
      }
    }

    return {
      ok: true,
      args: {
        subjectId: subject.id,
        name,
        ...(parentTopicId ? { parentTopicId } : {}),
        ...(asTrimmed(obj.specCode, 40) ? { specCode: asTrimmed(obj.specCode, 40) } : {}),
        ...(asTrimmed(obj.subtitle, 220) ? { subtitle: asTrimmed(obj.subtitle, 220) } : {}),
        taskOnly: obj.taskOnly !== false,
      },
    };
  },
  buildPreview(args, ctx) {
    const ws = ctx.getWorkspace();
    const subject = ws.subjects.find((s) => s.id === args.subjectId);
    const parent = args.parentTopicId
      ? ws.topics.find((t) => t.id === args.parentTopicId)
      : undefined;
    const changes = [
      { label: 'Topic title', after: args.name },
      ...(args.specCode ? [{ label: 'Spec code', after: args.specCode }] : []),
      ...(parent ? [{ label: 'Parent topic', after: parent.name }] : []),
      {
        label: 'Scope',
        after: args.taskOnly !== false ? 'Specification checklist only' : 'Specification + Study Notes',
      },
    ];
    return {
      title: 'Add specification topic',
      summary: `Add "${args.name}" to ${subject?.name || 'subject'} specification.`,
      targetLabel: subject?.name || args.subjectId,
      resourceType: 'spec_topic',
      changes,
    };
  },
  execute(args, ctx) {
    const nowIso = new Date().toISOString();
    const id = makeId('topic');
    const newTopic: StudyTopic = {
      id,
      subjectId: args.subjectId,
      ...(args.parentTopicId ? { parentTopicId: args.parentTopicId } : {}),
      name: args.name,
      ...(args.subtitle ? { subtitle: args.subtitle } : {}),
      ...(args.specCode ? { specCode: args.specCode } : {}),
      taskOnly: args.taskOnly !== false,
      completed: false,
      confidence: 0,
      notes: buildEmptyNote(),
      createdAt: nowIso,
    };

    ctx.updateWorkspace((prev) => ({
      ...prev,
      topics: [...prev.topics, newTopic],
      updatedAt: nowIso,
    }));

    const after = ctx.getWorkspace().topics.find((t) => t.id === id);
    const verified = Boolean(after);
    return {
      ok: verified,
      summary: `Added specification topic "${args.name}"`,
      affectedResources: [{ type: 'spec_topic', id, title: args.name }],
      verification: {
        verified,
        message: verified ? 'Added and verified in specification.' : 'Could not verify new topic.',
        ...(after ? { newVersion: computeSpecTopicVersion(after) } : {}),
      },
      data: { topicId: id, subjectId: args.subjectId, name: args.name },
    };
  },
};

export const updateSpecTopicTool: AgentToolDefinition<{
  topicId: string;
  name?: string;
  specCode?: string;
  subtitle?: string;
  parentTopicId?: string | null;
}> = {
  name: 'update_spec_topic',
  description:
    'Update metadata on an existing specification topic (title, spec code, subtitle, or parentTopicId within the same subject). Preserves notes, flashcards, folders, completion, and confidence.',
  category: 'subjects',
  permissionTier: 'ordinary_write',
  parameters: {
    type: 'object',
    properties: {
      topicId: { type: 'string', description: 'Stable StudyTopic ID.' },
      name: { type: 'string', description: 'Optional updated topic title.' },
      specCode: { type: 'string', description: 'Optional updated specification code.' },
      subtitle: { type: 'string', description: 'Optional updated subtitle.' },
      parentTopicId: {
        type: 'string',
        description: 'Optional new parent topic ID in the same subject, or "" to promote to root.',
      },
    },
    required: ['topicId'],
  },
  validate(rawArgs, ctx) {
    const obj = asObj(rawArgs);
    const topicId = asTrimmed(obj.topicId, 160);
    if (!topicId) return { ok: false, code: 'invalid_arguments', error: 'topicId is required.' };
    const ws = ctx.getWorkspace();
    const topic = ws.topics.find((t) => t.id === topicId);
    if (!topic) return { ok: false, code: 'not_found', error: `Topic "${topicId}" not found.` };

    const name = typeof obj.name === 'string' ? asTrimmed(obj.name, 160) : undefined;
    const specCode = typeof obj.specCode === 'string' ? asTrimmed(obj.specCode, 40) : undefined;
    const subtitle = typeof obj.subtitle === 'string' ? asTrimmed(obj.subtitle, 220) : undefined;
    let parentTopicId: string | null | undefined;
    if (obj.parentTopicId !== undefined) {
      const p = asTrimmed(obj.parentTopicId, 160);
      if (p === '') {
        parentTopicId = null;
      } else {
        if (p === topicId) {
          return { ok: false, code: 'invalid_arguments', error: 'A topic cannot be its own parent.' };
        }
        const parent = ws.topics.find((t) => t.id === p && t.subjectId === topic.subjectId);
        if (!parent) {
          return {
            ok: false,
            code: 'not_found',
            error: `Parent topic "${p}" was not found in the same subject.`,
          };
        }
        // Prevent cycles
        let cursor: StudyTopic | undefined = parent;
        const visited = new Set<string>([topicId]);
        while (cursor) {
          if (visited.has(cursor.id)) {
            return {
              ok: false,
              code: 'conflict',
              error: 'Moving this topic under one of its descendants would create a cycle.',
            };
          }
          visited.add(cursor.id);
          cursor = cursor.parentTopicId
            ? ws.topics.find((t) => t.id === cursor!.parentTopicId)
            : undefined;
        }
        parentTopicId = p;
      }
    }

    if (
      name === undefined &&
      specCode === undefined &&
      subtitle === undefined &&
      parentTopicId === undefined
    ) {
      return { ok: false, code: 'invalid_arguments', error: 'Specify at least one field to update.' };
    }
    if (name !== undefined && !name) {
      return { ok: false, code: 'invalid_arguments', error: 'Topic name cannot be empty.' };
    }

    return {
      ok: true,
      args: {
        topicId,
        ...(name !== undefined ? { name } : {}),
        ...(specCode !== undefined ? { specCode } : {}),
        ...(subtitle !== undefined ? { subtitle } : {}),
        ...(parentTopicId !== undefined ? { parentTopicId } : {}),
      },
    };
  },
  getExpectedVersion(args, ctx) {
    const topic = ctx.getWorkspace().topics.find((t) => t.id === args.topicId);
    return topic ? computeSpecTopicVersion(topic) : undefined;
  },
  buildPreview(args, ctx) {
    const ws = ctx.getWorkspace();
    const topic = ws.topics.find((t) => t.id === args.topicId);
    const changes: Array<{ label: string; before?: string; after: string }> = [];
    if (args.name !== undefined) {
      changes.push({ label: 'Title', before: topic?.name || '', after: args.name });
    }
    if (args.specCode !== undefined) {
      changes.push({ label: 'Spec code', before: topic?.specCode || '(none)', after: args.specCode || '(none)' });
    }
    if (args.subtitle !== undefined) {
      changes.push({ label: 'Subtitle', before: topic?.subtitle || '(none)', after: args.subtitle || '(none)' });
    }
    if (args.parentTopicId !== undefined) {
      const oldP = topic?.parentTopicId ? ws.topics.find((t) => t.id === topic.parentTopicId)?.name : 'Root';
      const newP = args.parentTopicId ? ws.topics.find((t) => t.id === args.parentTopicId)?.name : 'Root';
      changes.push({ label: 'Parent topic', before: oldP || 'Root', after: newP || 'Root' });
    }
    return {
      title: 'Update specification topic',
      summary: `Update details for "${topic?.name || args.topicId}".`,
      targetLabel: topic?.name || args.topicId,
      resourceType: 'spec_topic',
      resourceId: args.topicId,
      changes,
    };
  },
  execute(args, ctx, opts) {
    const ws = ctx.getWorkspace();
    const topic = ws.topics.find((t) => t.id === args.topicId);
    if (!topic) {
      return { ok: false, errorCode: 'not_found', error: 'Topic no longer exists.', summary: 'Topic not found' };
    }
    if (opts?.expectedVersion && computeSpecTopicVersion(topic) !== opts.expectedVersion) {
      return {
        ok: false,
        errorCode: 'conflict',
        error: 'This topic changed since preview generation. Nothing was overwritten.',
        summary: 'Skipped due to conflict',
      };
    }

    const previousSnapshot = {
      topicId: topic.id,
      name: topic.name,
      specCode: topic.specCode,
      subtitle: topic.subtitle,
      parentTopicId: topic.parentTopicId,
    };
    const nowIso = new Date().toISOString();

    ctx.updateWorkspace((prev) => ({
      ...prev,
      topics: prev.topics.map((t) => {
        if (t.id !== args.topicId) return t;
        const next: StudyTopic = {
          ...t,
          ...(args.name !== undefined ? { name: args.name } : {}),
          ...(args.specCode !== undefined ? { specCode: args.specCode || undefined } : {}),
          ...(args.subtitle !== undefined ? { subtitle: args.subtitle || undefined } : {}),
        };
        if (args.parentTopicId === null) {
          delete next.parentTopicId;
        } else if (args.parentTopicId !== undefined) {
          next.parentTopicId = args.parentTopicId;
        }
        return next;
      }),
      updatedAt: nowIso,
    }));

    const after = ctx.getWorkspace().topics.find((t) => t.id === args.topicId);
    const verified = Boolean(after);
    return {
      ok: verified,
      summary: `Updated specification topic "${after?.name || topic.name}"`,
      affectedResources: [{ type: 'spec_topic', id: topic.id, title: after?.name || topic.name }],
      previousSnapshot,
      verification: {
        verified,
        message: verified ? 'Saved and verified in specification.' : 'Could not verify update.',
        ...(after ? { newVersion: computeSpecTopicVersion(after) } : {}),
      },
      data: { topicId: topic.id, name: after?.name || topic.name },
    };
  },
};

export function registerSubjectSpecTools(registry: AgentToolRegistry): void {
  registry.register(listSubjectsTool);
  registry.register(inspectSpecificationTool);
  registry.register(compareSpecCoverageTool);
  registry.register(updateTopicProgressTool);
  registry.register(addSpecTopicTool);
  registry.register(updateSpecTopicTool);
}
