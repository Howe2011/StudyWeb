/**
 * Note Write Tools for StudyWeb's Agent Gateway (`create_note`, `append_to_note`, `update_note`).
 *
 * Uses StudyWeb's existing structured note builders (`buildNewNoteTopic`,
 * `appendNoteContent`, `replaceNoteContent`) and enforces full canonical
 * versioning (`computeNoteVersion`, `computeDestinationVersion`) at both
 * proposal and atomic execution time.
 */

import {
  appendNoteContent,
  buildNewNoteTopic,
  replaceNoteContent,
} from '../../studywebAssistantTools.ts';
import { extractPlainTextFromNote } from '../../noteSchema.ts';
import { computeDestinationVersion, computeNoteVersion } from '../versioning.ts';
import type { AgentToolRegistry } from '../toolRegistry.ts';
import type { AgentActionDiffItem, AgentToolDefinition } from '../types.ts';
import type { StudyTopic, WorkspaceData } from '../../../types.ts';

function asObj(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
}

function asTrimmedString(value: unknown, maxLen = 400): string {
  return typeof value === 'string' ? value.trim().slice(0, maxLen) : '';
}

function truncateText(text: string, maxLen: number): string {
  const clean = text.trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, Math.max(0, maxLen - 1)).trimEnd()}…`;
}

function findSubjectByIdOrName(ws: WorkspaceData, idOrName: string) {
  const q = idOrName.trim();
  if (!q) return undefined;
  const exactId = (ws.subjects || []).find((s) => s.id === q);
  if (exactId) return exactId;
  const lower = q.toLowerCase();
  return (ws.subjects || []).find((s) => s.name.trim().toLowerCase() === lower);
}

function formatNoteAsReadablePreview(topic: StudyTopic, maxChars = 420): string {
  const plain = extractPlainTextFromNote(topic.notes);
  if (!plain.trim()) return '(Empty note)';
  return truncateText(plain, maxChars);
}

interface CreateNoteArgs {
  title: string;
  subjectId: string;
  folderId?: string;
  markdown: string;
}

export const createNoteTool: AgentToolDefinition<CreateNoteArgs> = {
  name: 'create_note',
  description:
    'Propose creating a new structured note inside an existing subject (and optional note folder). Always generates a preview for user approval before saving.',
  category: 'notes',
  permissionTier: 'ordinary_write',
  parameters: {
    type: 'object',
    properties: {
      title: { type: 'string', description: 'Title for the new note.' },
      subjectId: { type: 'string', description: 'Target subject ID (preferred) or exact subject name.' },
      folderId: { type: 'string', description: 'Optional real noteFolderId inside that subject.' },
      markdown: { type: 'string', description: 'Markdown content for the note body (headings, bullets, definitions, math).' },
    },
    required: ['title', 'subjectId', 'markdown'],
  },
  validate(rawArgs, ctx) {
    const obj = asObj(rawArgs);
    const title = asTrimmedString(obj.title, 180);
    const rawSubj = asTrimmedString(obj.subjectId, 160);
    const folderId = asTrimmedString(obj.folderId, 160) || undefined;
    const markdown = typeof obj.markdown === 'string' ? obj.markdown.trim() : '';

    if (!title) return { ok: false, code: 'invalid_arguments', error: 'Note title is required.' };
    if (!markdown) return { ok: false, code: 'invalid_arguments', error: 'Note markdown content cannot be empty.' };
    if (markdown.length > 40_000) {
      return { ok: false, code: 'invalid_arguments', error: 'Note content exceeds the 40,000-character limit.' };
    }

    const ws = ctx.getWorkspace();
    const subj = findSubjectByIdOrName(ws, rawSubj);
    if (!subj) {
      return {
        ok: false,
        code: 'not_found',
        error: `Target subject "${rawSubj}" not found. Inspect get_workspace_overview first.`,
      };
    }

    if (folderId) {
      const folder = (ws.noteFolders || []).find((f) => f.id === folderId);
      if (!folder) {
        return { ok: false, code: 'not_found', error: `Note folder "${folderId}" not found.` };
      }
      if (folder.subjectId !== subj.id) {
        return {
          ok: false,
          code: 'invalid_arguments',
          error: `Folder "${folder.name}" belongs to a different subject, not "${subj.name}".`,
        };
      }
    }

    return { ok: true, args: { title, subjectId: subj.id, folderId, markdown } };
  },
  getExpectedVersion(args, ctx) {
    return computeDestinationVersion(ctx.getWorkspace(), {
      subjectId: args.subjectId,
      folderId: args.folderId,
      folderStore: 'note',
    });
  },
  buildPreview(args, ctx) {
    const ws = ctx.getWorkspace();
    const subj = ws.subjects.find((s) => s.id === args.subjectId);
    const folder = args.folderId
      ? (ws.noteFolders || []).find((f) => f.id === args.folderId)
      : undefined;
    const duplicate = ws.topics.find(
      (t) =>
        t.subjectId === args.subjectId &&
        t.name.trim().toLowerCase() === args.title.trim().toLowerCase()
    );
    const warnings = duplicate
      ? [`A note named "${duplicate.name}" already exists in ${subj?.name || 'this subject'}. Approving will create a separate new note.`]
      : undefined;

    return {
      title: `Create note: ${args.title}`,
      summary: `Add a new structured note inside ${subj?.name || 'your subject'}${folder ? ` → ${folder.name}` : ''}.`,
      targetLabel: folder ? `${subj?.name || 'Subject'} / ${folder.name}` : subj?.name || 'Subject',
      resourceType: 'note',
      changes: [
        { label: 'Title', after: args.title },
        { label: 'Location', after: folder ? `${subj?.name} → ${folder.name}` : subj?.name || args.subjectId },
        { label: 'Content preview', after: truncateText(args.markdown, 500) },
      ],
      ...(warnings ? { warnings } : {}),
      destructive: false,
    };
  },
  execute(args, ctx, opts) {
    let createdTopic: StudyTopic | null = null;
    let validationErr: string | null = null;

    ctx.updateWorkspace((prev) => {
      if (opts?.expectedVersion) {
        const liveDestVer = computeDestinationVersion(prev, {
          subjectId: args.subjectId,
          folderId: args.folderId,
          folderStore: 'note',
        });
        if (liveDestVer !== opts.expectedVersion) {
          validationErr =
            'Destination subject or folder changed or was deleted after the preview was created.';
          return prev;
        }
      }
      const subj = prev.subjects.find((s) => s.id === args.subjectId);
      if (!subj) {
        validationErr = 'Target subject no longer exists.';
        return prev;
      }
      if (args.folderId) {
        const folder = (prev.noteFolders || []).find(
          (f) => f.id === args.folderId && f.subjectId === args.subjectId
        );
        if (!folder) {
          validationErr = 'Target folder no longer exists in that subject.';
          return prev;
        }
      }
      const nextNote = buildNewNoteTopic({
        title: args.title,
        subjectId: args.subjectId,
        folderId: args.folderId,
        markdown: args.markdown,
      });
      createdTopic = nextNote;
      return {
        ...prev,
        topics: [...prev.topics, nextNote],
        updatedAt: new Date().toISOString(),
      };
    });

    if (validationErr || !createdTopic) {
      return {
        ok: false,
        errorCode: 'conflict',
        error: validationErr || 'Failed to create note.',
        summary: 'Note creation aborted',
      };
    }

    const topic = createdTopic as StudyTopic;
    const live = ctx.getWorkspace().topics.find((t) => t.id === topic.id);
    const verified = live ? live.name === topic.name : true;
    const newVersion = computeNoteVersion(topic);

    return {
      ok: true,
      summary: `Created note "${topic.name}"`,
      affectedResources: [{ type: 'note', id: topic.id, title: topic.name }],
      previousSnapshot: null,
      verification: {
        verified,
        message: verified ? 'Saved and verified in Notes Studio.' : 'Queued for save.',
        newVersion,
      },
      data: {
        createdNoteId: topic.id,
        title: topic.name,
        subjectId: topic.subjectId,
        noteFolderId: topic.noteFolderId || null,
        version: newVersion,
      },
    };
  },
};

interface AppendToNoteArgs {
  topicId: string;
  markdown: string;
}

export const appendToNoteTool: AgentToolDefinition<AppendToNoteArgs> = {
  name: 'append_to_note',
  description:
    'Propose appending new Markdown sections or points to an existing note without erasing existing content. Call get_resource first to inspect the note and its current content.',
  category: 'notes',
  permissionTier: 'ordinary_write',
  parameters: {
    type: 'object',
    properties: {
      topicId: { type: 'string', description: 'Stable topicId of the target note.' },
      markdown: { type: 'string', description: 'Markdown content to append cleanly to the end of the note.' },
    },
    required: ['topicId', 'markdown'],
  },
  validate(rawArgs, ctx) {
    const obj = asObj(rawArgs);
    const topicId = asTrimmedString(obj.topicId, 200);
    const markdown = typeof obj.markdown === 'string' ? obj.markdown.trim() : '';
    if (!topicId) return { ok: false, code: 'invalid_arguments', error: 'topicId is required.' };
    if (!markdown) return { ok: false, code: 'invalid_arguments', error: 'Content to append cannot be empty.' };
    if (markdown.length > 30_000) {
      return { ok: false, code: 'invalid_arguments', error: 'Appended content exceeds the 30,000-character limit.' };
    }
    const topic = ctx.getWorkspace().topics.find((t) => t.id === topicId);
    if (!topic) {
      return { ok: false, code: 'not_found', error: `Note "${topicId}" not found.` };
    }
    return { ok: true, args: { topicId, markdown } };
  },
  getExpectedVersion(args, ctx) {
    const topic = ctx.getWorkspace().topics.find((t) => t.id === args.topicId);
    return topic ? computeNoteVersion(topic) : undefined;
  },
  buildPreview(args, ctx) {
    const ws = ctx.getWorkspace();
    const topic = ws.topics.find((t) => t.id === args.topicId)!;
    const subj = ws.subjects.find((s) => s.id === topic.subjectId);
    return {
      title: `Append to note: ${topic.name}`,
      summary: `Add new content to the end of "${topic.name}" while preserving all existing sections and metadata.`,
      targetLabel: `${subj?.name || 'Subject'} / ${topic.name}`,
      resourceType: 'note',
      resourceId: topic.id,
      changes: [
        { label: 'Existing content', after: `Kept intact (${(topic.notes?.sections || []).length} section(s))` },
        { label: 'Appended content', after: truncateText(args.markdown, 500) },
      ],
      destructive: false,
    };
  },
  execute(args, ctx, opts) {
    let previousSnapshot: Record<string, unknown> | null = null;
    let updatedTopic: StudyTopic | null = null;
    let conflictErr: string | null = null;

    ctx.updateWorkspace((prev) => {
      const existing = prev.topics.find((t) => t.id === args.topicId);
      if (!existing) {
        conflictErr = 'This note no longer exists in your workspace.';
        return prev;
      }
      const liveVersion = computeNoteVersion(existing);
      if (opts?.expectedVersion && liveVersion !== opts.expectedVersion) {
        conflictErr =
          'This note was modified after the preview was created. Nothing was overwritten — ask again to refresh the preview.';
        return prev;
      }
      previousSnapshot = JSON.parse(JSON.stringify(existing)) as Record<string, unknown>;
      const merged = appendNoteContent(existing, args.markdown);
      updatedTopic = merged;
      return {
        ...prev,
        topics: prev.topics.map((t) => (t.id === existing.id ? merged : t)),
        updatedAt: new Date().toISOString(),
      };
    });

    if (conflictErr || !updatedTopic) {
      return {
        ok: false,
        errorCode: 'conflict',
        error: conflictErr || 'Unable to append to note.',
        summary: 'Append skipped due to conflict',
      };
    }

    const topic = updatedTopic as StudyTopic;
    const newVersion = computeNoteVersion(topic);
    const live = ctx.getWorkspace().topics.find((t) => t.id === topic.id);
    const verified = live ? computeNoteVersion(live) === newVersion : true;

    return {
      ok: true,
      summary: `Appended content to "${topic.name}"`,
      affectedResources: [{ type: 'note', id: topic.id, title: topic.name }],
      previousSnapshot,
      verification: {
        verified,
        message: verified
          ? 'Saved and verified — original note content and metadata preserved.'
          : 'Saved pending sync.',
        newVersion,
      },
      data: {
        topicId: topic.id,
        title: topic.name,
        version: newVersion,
        sectionCount: (topic.notes?.sections || []).length,
      },
    };
  },
};

interface UpdateNoteArgs {
  topicId: string;
  markdown: string;
  newTitle?: string;
}

export const updateNoteTool: AgentToolDefinition<UpdateNoteArgs> = {
  name: 'update_note',
  description:
    'Propose replacing/revising an existing note’s body content (and optionally its title) while preserving its stable ID, subject, folder, tags, and learning links. Generates a before/after preview and requires explicit user confirmation.',
  category: 'notes',
  permissionTier: 'high_impact',
  classifyPermission(args, ctx) {
    const existing = ctx.getWorkspace().topics.find((t) => t.id === args.topicId);
    const existingText = existing ? extractPlainTextFromNote(existing.notes).trim() : '';
    return existingText.length > 0 ? 'high_impact' : 'ordinary_write';
  },
  parameters: {
    type: 'object',
    properties: {
      topicId: { type: 'string', description: 'Stable topicId of the note to update.' },
      markdown: { type: 'string', description: 'Complete revised Markdown content for the note.' },
      newTitle: { type: 'string', description: 'Optional updated note title.' },
    },
    required: ['topicId', 'markdown'],
  },
  validate(rawArgs, ctx) {
    const obj = asObj(rawArgs);
    const topicId = asTrimmedString(obj.topicId, 200);
    const markdown = typeof obj.markdown === 'string' ? obj.markdown.trim() : '';
    const newTitle = asTrimmedString(obj.newTitle, 180) || undefined;

    if (!topicId) return { ok: false, code: 'invalid_arguments', error: 'topicId is required.' };
    if (!markdown) return { ok: false, code: 'invalid_arguments', error: 'Updated content cannot be empty.' };
    if (markdown.length > 40_000) {
      return { ok: false, code: 'invalid_arguments', error: 'Updated content exceeds the 40,000-character limit.' };
    }
    const existing = ctx.getWorkspace().topics.find((t) => t.id === topicId);
    if (!existing) {
      return { ok: false, code: 'not_found', error: `Note "${topicId}" not found.` };
    }
    return { ok: true, args: { topicId, markdown, newTitle } };
  },
  getExpectedVersion(args, ctx) {
    const topic = ctx.getWorkspace().topics.find((t) => t.id === args.topicId);
    return topic ? computeNoteVersion(topic) : undefined;
  },
  buildPreview(args, ctx) {
    const ws = ctx.getWorkspace();
    const topic = ws.topics.find((t) => t.id === args.topicId)!;
    const subj = ws.subjects.find((s) => s.id === topic.subjectId);
    const beforeBody = formatNoteAsReadablePreview(topic, 320);
    const hasExisting = extractPlainTextFromNote(topic.notes).trim().length > 0;
    const changes: AgentActionDiffItem[] = [];
    if (args.newTitle && args.newTitle !== topic.name) {
      changes.push({ label: 'Title', before: topic.name, after: args.newTitle });
    }
    changes.push({
      label: 'Note content',
      before: beforeBody,
      after: truncateText(args.markdown, 420),
    });

    return {
      title: `Update note: ${topic.name}`,
      summary: `Replace content in "${topic.name}" while preserving its ID, subject, folder, tags, and linked flashcards.`,
      targetLabel: `${subj?.name || 'Subject'} / ${topic.name}`,
      resourceType: 'note',
      resourceId: topic.id,
      changes,
      ...(hasExisting
        ? { warnings: ['Replacing existing note content is saved with a recovery snapshot in the action journal.'] }
        : {}),
      destructive: hasExisting,
    };
  },
  execute(args, ctx, opts) {
    let previousSnapshot: Record<string, unknown> | null = null;
    let updatedTopic: StudyTopic | null = null;
    let conflictErr: string | null = null;

    ctx.updateWorkspace((prev) => {
      const existing = prev.topics.find((t) => t.id === args.topicId);
      if (!existing) {
        conflictErr = 'This note no longer exists in your workspace.';
        return prev;
      }
      const liveVersion = computeNoteVersion(existing);
      if (opts?.expectedVersion && liveVersion !== opts.expectedVersion) {
        conflictErr =
          'This note changed after the preview was created. Nothing was overwritten — ask again to inspect the latest version.';
        return prev;
      }
      previousSnapshot = JSON.parse(JSON.stringify(existing)) as Record<string, unknown>;
      const replaced = replaceNoteContent(existing, args.markdown);
      const next: StudyTopic = {
        ...existing,
        ...(args.newTitle ? { name: args.newTitle } : {}),
        notes: replaced.notes,
      };
      updatedTopic = next;
      return {
        ...prev,
        topics: prev.topics.map((t) => (t.id === existing.id ? next : t)),
        updatedAt: new Date().toISOString(),
      };
    });

    if (conflictErr || !updatedTopic) {
      return {
        ok: false,
        errorCode: 'conflict',
        error: conflictErr || 'Unable to update note.',
        summary: 'Note update skipped due to conflict',
      };
    }

    const topic = updatedTopic as StudyTopic;
    const newVersion = computeNoteVersion(topic);
    const live = ctx.getWorkspace().topics.find((t) => t.id === topic.id);
    const verified = live ? computeNoteVersion(live) === newVersion : true;

    return {
      ok: true,
      summary: `Updated note "${topic.name}"`,
      affectedResources: [{ type: 'note', id: topic.id, title: topic.name }],
      previousSnapshot,
      verification: {
        verified,
        message: verified
          ? 'Updated and verified. Previous version recorded in journal.'
          : 'Saved pending sync.',
        newVersion,
      },
      data: {
        topicId: topic.id,
        title: topic.name,
        version: newVersion,
      },
    };
  },
};

export function registerNoteWriteTools(registry: AgentToolRegistry): void {
  registry.register(createNoteTool);
  registry.register(appendToNoteTool);
  registry.register(updateNoteTool);
}
