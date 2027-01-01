/**
 * Organization & Resource Management Agent Tools (`create_folder`, `move_resource`,
 * `rename_resource`, `organize_resources`).
 *
 * Strictly delegates to StudyWeb's controlled `applicationGateway.ts` and
 * `actionPlanner.ts` so every write respects folder store boundaries,
 * preserves IDs/SRS/links, checks live versions atomically, and never deletes data.
 */

import {
  buildOrganizePreviewAndSteps,
  executeOrganizePlan,
  OrganizeResourcesArgs,
  validateAndPrepareOrganizePlan,
} from '../actionPlanner.ts';
import {
  computeMcqRenameTargetPath,
  CreateFolderArgs,
  executeCreateFolderInGateway,
  executeMoveResourceInGateway,
  executeRenameResourceInGateway,
  FolderStoreKind,
  MoveResourceArgs,
  MoveResourceKind,
  RenameResourceArgs,
  RenameResourceKind,
  resolveSubjectTarget,
  validateCreateFolderArgs,
  validateMoveResourceArgs,
  validateRenameResourceArgs,
} from '../applicationGateway.ts';
import {
  computeDestinationVersion,
  computeFlashcardDeckVersion,
  computeFolderVersion,
  computeMcqDeckVersion,
  computeNoteVersion,
  computeSubjectVersion,
} from '../versioning.ts';
import { normalizeHierarchySubjectId } from '../../resourceHierarchy.ts';
import type { AgentToolRegistry } from '../toolRegistry.ts';
import type { AgentToolDefinition } from '../types.ts';

function asObj(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
}

function asTrimmedString(value: unknown, maxLen = 400): string {
  return typeof value === 'string' ? value.trim().slice(0, maxLen) : '';
}

export const createFolderTool: AgentToolDefinition<CreateFolderArgs> = {
  name: 'create_folder',
  description:
    'Propose creating a new folder in a specific StudyWeb store (`note`, `flashcard`, or `mcq`) inside a target subject. Respects store hierarchy rules and checks duplicates.',
  category: 'organization',
  permissionTier: 'ordinary_write',
  parameters: {
    type: 'object',
    properties: {
      folderStore: {
        type: 'string',
        description: 'Which folder store to create in: "note" (nested), "flashcard" (single-level per subject), or "mcq" (path-based).',
        enum: ['note', 'flashcard', 'mcq'],
      },
      subjectId: {
        type: 'string',
        description: 'Target subject ID (preferred), exact subject name, or "" for Uncategorized.',
      },
      name: {
        type: 'string',
        description: 'Name of the new folder.',
      },
      parentFolderId: {
        type: 'string',
        description: 'Optional parent folder ID inside the same store and subject (valid for "note" and "mcq", not supported for "flashcard").',
      },
    },
    required: ['folderStore', 'subjectId', 'name'],
  },
  validate(rawArgs, ctx) {
    const obj = asObj(rawArgs);
    const folderStore = obj.folderStore;
    if (folderStore !== 'note' && folderStore !== 'flashcard' && folderStore !== 'mcq') {
      return { ok: false, code: 'invalid_arguments', error: 'folderStore must be "note", "flashcard", or "mcq".' };
    }
    const rawSubj = typeof obj.subjectId === 'string' ? obj.subjectId.trim() : '';
    const name = asTrimmedString(obj.name, 120);
    const parentFolderId = asTrimmedString(obj.parentFolderId, 160) || undefined;
    const ws = ctx.getWorkspace();
    const subjRes = resolveSubjectTarget(ws, rawSubj);
    if (!subjRes.ok) {
      return { ok: false, code: 'not_found', error: subjRes.error };
    }
    const normalized: CreateFolderArgs = {
      folderStore,
      subjectId: subjRes.subjectId,
      name,
      ...(parentFolderId ? { parentFolderId } : {}),
    };
    const check = validateCreateFolderArgs(normalized, ws);
    if (!check.ok) {
      return { ok: false, code: check.code, error: check.error };
    }
    return { ok: true, args: normalized };
  },
  getExpectedVersion(args, ctx) {
    return computeDestinationVersion(ctx.getWorkspace(), {
      subjectId: args.subjectId,
      folderId: args.parentFolderId,
      folderStore: args.folderStore,
    });
  },
  buildPreview(args, ctx) {
    const ws = ctx.getWorkspace();
    const subjRes = resolveSubjectTarget(ws, args.subjectId);
    const check = validateCreateFolderArgs(args, ws);
    const displayPath = check.ok ? check.normalizedPath : args.name;
    const resourceType =
      args.folderStore === 'note'
        ? 'note_folder'
        : args.folderStore === 'flashcard'
          ? 'flashcard_folder'
          : 'mcq_folder';
    const storeLabel =
      args.folderStore === 'note'
        ? 'Notes folder'
        : args.folderStore === 'flashcard'
          ? 'Flashcard folder'
          : 'MCQ folder';

    return {
      title: `Create ${storeLabel.toLowerCase()}: ${args.name}`,
      summary: `Create a new ${storeLabel.toLowerCase()} in ${subjRes.ok ? subjRes.subjectName : 'subject'}.`,
      targetLabel: `${subjRes.ok ? subjRes.subjectName : args.subjectId} / ${displayPath}`,
      resourceType,
      changes: [
        { label: 'Store', after: storeLabel },
        { label: 'Subject', after: subjRes.ok ? subjRes.subjectName : args.subjectId },
        { label: 'Folder path', after: displayPath },
      ],
      destructive: false,
    };
  },
  execute(args, ctx, opts) {
    return executeCreateFolderInGateway(args, ctx, {
      expectedDestinationVersion: opts?.expectedVersion,
    });
  },
};

export const moveResourceTool: AgentToolDefinition<MoveResourceArgs> = {
  name: 'move_resource',
  description:
    'Propose moving a note, flashcard deck, or MCQ deck to a different subject and/or store-specific folder (or null for subject root). Preserves IDs, SRS history, notes content, and practice links.',
  category: 'organization',
  permissionTier: 'ordinary_write',
  parameters: {
    type: 'object',
    properties: {
      resourceType: {
        type: 'string',
        description: 'Kind of resource to move.',
        enum: ['note', 'flashcard_deck', 'mcq_deck'],
      },
      id: {
        type: 'string',
        description: 'Stable resource ID (topicId for note, canonical deck key for flashcard_deck, deckId for mcq_deck).',
      },
      targetSubjectId: {
        type: 'string',
        description: 'Destination subject ID (preferred), exact subject name, or "" for Uncategorized.',
      },
      targetFolderId: {
        type: 'string',
        description:
          'Optional destination folder ID inside the matching store (`noteFolders` for note, `deckGroups` for flashcard_deck, `mcqFolders` for mcq_deck). Pass "" to move out of folders to subject root.',
      },
      preserveFolderPath: {
        type: 'boolean',
        description:
          'When moving across subjects without an explicit targetFolderId, preserve/mirror the existing folder path when true (default true).',
      },
    },
    required: ['resourceType', 'id', 'targetSubjectId'],
  },
  validate(rawArgs, ctx) {
    const obj = asObj(rawArgs);
    const rt = obj.resourceType;
    if (rt !== 'note' && rt !== 'flashcard_deck' && rt !== 'mcq_deck') {
      return { ok: false, code: 'invalid_arguments', error: 'Invalid resourceType for move.' };
    }
    const id = asTrimmedString(obj.id, 300);
    const rawSubj = typeof obj.targetSubjectId === 'string' ? obj.targetSubjectId.trim() : '';
    if (!id) return { ok: false, code: 'invalid_arguments', error: 'Resource id is required.' };

    const ws = ctx.getWorkspace();
    const mcqs = ctx.getMcqDecks();
    const subjRes = resolveSubjectTarget(ws, rawSubj);
    if (!subjRes.ok) {
      return { ok: false, code: 'not_found', error: subjRes.error };
    }

    let targetFolderId: string | null | undefined;
    if (obj.targetFolderId === null || obj.targetFolderId === '') {
      targetFolderId = null;
    } else if (typeof obj.targetFolderId === 'string' && obj.targetFolderId.trim()) {
      targetFolderId = obj.targetFolderId.trim();
    }

    const normalized: MoveResourceArgs = {
      resourceType: rt as MoveResourceKind,
      id,
      targetSubjectId: subjRes.subjectId,
      ...(targetFolderId !== undefined ? { targetFolderId } : {}),
      ...(typeof obj.preserveFolderPath === 'boolean'
        ? { preserveFolderPath: obj.preserveFolderPath }
        : {}),
    };

    const check = validateMoveResourceArgs(normalized, ws, mcqs);
    if (!check.ok) {
      return { ok: false, code: check.code, error: check.error };
    }
    return { ok: true, args: normalized };
  },
  getExpectedVersion(args, ctx) {
    const ws = ctx.getWorkspace();
    const mcqs = ctx.getMcqDecks();
    let resVer: string | undefined;
    if (args.resourceType === 'note') {
      const t = ws.topics.find((x) => x.id === args.id);
      resVer = t ? computeNoteVersion(t) : undefined;
    } else if (args.resourceType === 'flashcard_deck') {
      resVer = computeFlashcardDeckVersion(ws, args.id);
    } else {
      const d = mcqs.find((x) => x.id === args.id);
      resVer = d ? computeMcqDeckVersion(d, ws) : undefined;
    }
    const store: FolderStoreKind =
      args.resourceType === 'note'
        ? 'note'
        : args.resourceType === 'flashcard_deck'
          ? 'flashcard'
          : 'mcq';
    const destVer = computeDestinationVersion(ws, {
      subjectId: args.targetSubjectId,
      folderId: typeof args.targetFolderId === 'string' ? args.targetFolderId : undefined,
      folderStore: store,
    });
    return `${resVer || ''}::${destVer || ''}`;
  },
  buildPreview(args, ctx) {
    const ws = ctx.getWorkspace();
    const mcqs = ctx.getMcqDecks();
    const check = validateMoveResourceArgs(args, ws, mcqs);
    const title = check.ok ? check.currentTitle : args.id;
    const destSubj = check.ok ? check.targetSubjectName : args.targetSubjectId || 'Uncategorized';

    let destFolderName =
      args.targetFolderId === null
        ? 'Subject root (no folder)'
        : args.targetFolderId
          ? args.targetFolderId
          : 'Preserve / mirror folder';
    if (typeof args.targetFolderId === 'string') {
      if (args.resourceType === 'note') {
        destFolderName =
          (ws.noteFolders || []).find((f) => f.id === args.targetFolderId)?.name || destFolderName;
      } else if (args.resourceType === 'flashcard_deck') {
        destFolderName =
          (ws.deckGroups || []).find((g) => g.id === args.targetFolderId)?.name || destFolderName;
      } else {
        destFolderName =
          (ws.mcqFolders || []).find((f) => f.id === args.targetFolderId)?.name || destFolderName;
      }
    }

    return {
      title: `Move ${args.resourceType.replace('_', ' ')}: ${title}`,
      summary: `Move "${title}" to ${destSubj} (${destFolderName}) while keeping all content, IDs, and learning history intact.`,
      targetLabel: `${destSubj} / ${destFolderName}`,
      resourceType: args.resourceType,
      resourceId: args.id,
      changes: [
        { label: 'Resource', after: title },
        { label: 'Target subject', after: destSubj },
        { label: 'Target folder', after: destFolderName },
      ],
      destructive: false,
    };
  },
  execute(args, ctx, opts) {
    const [expectedVersion, expectedDestinationVersion] = (opts?.expectedVersion || '').split('::');
    return executeMoveResourceInGateway(args, ctx, {
      ...(expectedVersion ? { expectedVersion } : {}),
      ...(expectedDestinationVersion ? { expectedDestinationVersion } : {}),
    });
  },
};

export const renameResourceTool: AgentToolDefinition<RenameResourceArgs> = {
  name: 'rename_resource',
  description:
    'Propose renaming a note, subject, note folder, flashcard folder, MCQ folder, or MCQ deck strictly by explicit type and stable ID, preserving content, folder relationships, and learning progress.',
  category: 'organization',
  permissionTier: 'ordinary_write',
  parameters: {
    type: 'object',
    properties: {
      resourceType: {
        type: 'string',
        description: 'Kind of resource to rename.',
        enum: [
          'note',
          'subject',
          'note_folder',
          'flashcard_folder',
          'mcq_folder',
          'mcq_deck',
        ],
      },
      id: { type: 'string', description: 'Stable ID of the resource to rename.' },
      newName: { type: 'string', description: 'New display name / title.' },
    },
    required: ['resourceType', 'id', 'newName'],
  },
  validate(rawArgs, ctx) {
    const obj = asObj(rawArgs);
    const rt = obj.resourceType;
    if (
      rt !== 'note' &&
      rt !== 'subject' &&
      rt !== 'note_folder' &&
      rt !== 'flashcard_folder' &&
      rt !== 'mcq_folder' &&
      rt !== 'mcq_deck'
    ) {
      return { ok: false, code: 'invalid_arguments', error: 'Invalid resourceType for rename.' };
    }
    const id = asTrimmedString(obj.id, 200);
    const newName = asTrimmedString(obj.newName, 160);
    const check = validateRenameResourceArgs(
      { resourceType: rt as RenameResourceKind, id, newName },
      ctx.getWorkspace(),
      ctx.getMcqDecks()
    );
    if (!check.ok) {
      return { ok: false, code: check.code, error: check.error };
    }
    return { ok: true, args: { resourceType: rt as RenameResourceKind, id, newName } };
  },
  getExpectedVersion(args, ctx) {
    const ws = ctx.getWorkspace();
    if (args.resourceType === 'note') {
      const t = ws.topics.find((x) => x.id === args.id);
      return t ? computeNoteVersion(t) : undefined;
    }
    if (args.resourceType === 'subject') {
      const s = ws.subjects.find((x) => x.id === args.id);
      return s ? computeSubjectVersion(s) : undefined;
    }
    if (args.resourceType === 'note_folder') {
      const f = (ws.noteFolders || []).find((x) => x.id === args.id);
      return f ? computeFolderVersion(f, 'note') : undefined;
    }
    if (args.resourceType === 'flashcard_folder') {
      const f = (ws.deckGroups || []).find((x) => x.id === args.id);
      return f ? computeFolderVersion(f, 'flashcard') : undefined;
    }
    if (args.resourceType === 'mcq_folder') {
      const f = (ws.mcqFolders || []).find((x) => x.id === args.id);
      return f ? computeFolderVersion(f, 'mcq') : undefined;
    }
    const d = ctx.getMcqDecks().find((x) => x.id === args.id);
    return d ? computeMcqDeckVersion(d, ws) : undefined;
  },
  buildPreview(args, ctx) {
    const ws = ctx.getWorkspace();
    let oldName = args.id;
    let afterName = args.newName;
    let label = 'Resource';
    if (args.resourceType === 'note') {
      oldName = ws.topics.find((t) => t.id === args.id)?.name || args.id;
      label = 'Note';
    } else if (args.resourceType === 'subject') {
      oldName = ws.subjects.find((s) => s.id === args.id)?.name || args.id;
      label = 'Subject';
    } else if (args.resourceType === 'note_folder') {
      oldName = (ws.noteFolders || []).find((f) => f.id === args.id)?.name || args.id;
      label = 'Note folder';
    } else if (args.resourceType === 'flashcard_folder') {
      oldName = (ws.deckGroups || []).find((g) => g.id === args.id)?.name || args.id;
      label = 'Flashcard folder';
    } else if (args.resourceType === 'mcq_folder') {
      oldName = (ws.mcqFolders || []).find((f) => f.id === args.id)?.name || args.id;
      afterName = computeMcqRenameTargetPath(oldName, args.newName);
      label = 'MCQ folder';
    } else {
      oldName = ctx.getMcqDecks().find((d) => d.id === args.id)?.title || args.id;
      label = 'MCQ deck';
    }
    return {
      title: `Rename ${label.toLowerCase()}: ${oldName}`,
      summary: `Change the display name from "${oldName}" to "${afterName}" while keeping IDs, content, and links unchanged.`,
      targetLabel: oldName,
      resourceType: args.resourceType,
      resourceId: args.id,
      changes: [{ label: `${label} name`, before: oldName, after: afterName }],
      destructive: false,
    };
  },
  execute(args, ctx, opts) {
    return executeRenameResourceInGateway(args, ctx, opts);
  },
};

export const organizeResourcesTool: AgentToolDefinition<OrganizeResourcesArgs> = {
  name: 'organize_resources',
  description:
    'Propose an itemised multi-step organization plan (creating folders, moving notes/flashcard decks/MCQ decks, and renaming items) reviewed together on one approval card. Later steps can reference folders created in earlier steps via `targetFolderStepIndex` or `parentFolderStepIndex`. Each step checks live state right before running.',
  category: 'organization',
  permissionTier: 'high_impact',
  parameters: {
    type: 'object',
    properties: {
      summary: {
        type: 'string',
        description: 'Short user-facing explanation of the organization plan.',
      },
      steps: {
        type: 'array',
        description:
          'Ordered list of steps (create_folder, move_resource, rename_resource; max 10 steps).',
        items: {
          type: 'object',
          properties: {
            action: {
              type: 'string',
              description: 'Step operation.',
              enum: ['create_folder', 'move_resource', 'rename_resource'],
            },
            folderStore: {
              type: 'string',
              description: 'Required for create_folder: "note", "flashcard", or "mcq".',
              enum: ['note', 'flashcard', 'mcq'],
            },
            resourceType: {
              type: 'string',
              description: 'Required for move_resource / rename_resource.',
              enum: [
                'note',
                'flashcard_deck',
                'mcq_deck',
                'subject',
                'note_folder',
                'flashcard_folder',
                'mcq_folder',
              ],
            },
            id: {
              type: 'string',
              description: 'Stable ID for move_resource or rename_resource.',
            },
            subjectId: {
              type: 'string',
              description: 'Target subject ID for create_folder.',
            },
            targetSubjectId: {
              type: 'string',
              description: 'Destination subject ID for move_resource.',
            },
            name: {
              type: 'string',
              description: 'Folder name for create_folder.',
            },
            newName: {
              type: 'string',
              description: 'New name for rename_resource.',
            },
            parentFolderId: {
              type: 'string',
              description: 'Optional existing parent folder ID for create_folder.',
            },
            parentFolderStepIndex: {
              type: 'integer',
              description: 'Optional 0-based index of an earlier create_folder step to nest under.',
            },
            targetFolderId: {
              type: 'string',
              description: 'Optional existing destination folder ID for move_resource.',
            },
            targetFolderStepIndex: {
              type: 'integer',
              description: 'Optional 0-based index of an earlier create_folder step in this plan.',
            },
            preserveFolderPath: {
              type: 'boolean',
              description: 'Optional flag for cross-subject moves without explicit targetFolderId.',
            },
          },
          required: ['action'],
        },
      },
    },
    required: ['steps'],
  },
  validate(rawArgs, ctx) {
    const obj = asObj(rawArgs);
    const rawSummary = typeof obj.summary === 'string' ? obj.summary : undefined;
    const rawSteps = Array.isArray(obj.steps) ? obj.steps : [];
    const prep = validateAndPrepareOrganizePlan(rawSteps, rawSummary, ctx, 10);
    if (!prep.ok) {
      return { ok: false, code: prep.code, error: prep.error };
    }
    return { ok: true, args: prep.args };
  },
  getExpectedVersion(args, ctx) {
    return buildOrganizePreviewAndSteps(args, ctx).expectedVersion;
  },
  buildPreview(args, ctx) {
    return buildOrganizePreviewAndSteps(args, ctx).preview;
  },
  execute(args, ctx, opts) {
    const previewMeta = buildOrganizePreviewAndSteps(args, ctx);
    const parsedByIndex = new Map<
      number,
      { expectedVersion?: string; expectedDestinationVersion?: string }
    >();
    if (opts?.expectedVersion) {
      for (const token of opts.expectedVersion.split('|')) {
        const [idxStr, resVer, destVer] = token.split(':');
        const idx = Number(idxStr);
        if (Number.isInteger(idx)) {
          parsedByIndex.set(idx, {
            ...(resVer ? { expectedVersion: resVer } : {}),
            ...(destVer ? { expectedDestinationVersion: destVer } : {}),
          });
        }
      }
    }
    const stepMeta = args.steps.map((s, idx) => {
      const parsed = parsedByIndex.get(idx);
      const labelInfo = previewMeta.planSteps[idx];
      return {
        expectedVersion: parsed?.expectedVersion,
        expectedDestinationVersion: parsed?.expectedDestinationVersion,
        label: labelInfo?.label || `${s.action} (#${idx + 1})`,
        resourceType: labelInfo?.resourceType || 'resource',
        resourceId: labelInfo?.resourceId,
      };
    });
    return executeOrganizePlan(args, ctx, stepMeta);
  },
};

export function registerOrganizationTools(registry: AgentToolRegistry): void {
  registry.register(createFolderTool);
  registry.register(moveResourceTool);
  registry.register(renameResourceTool);
  registry.register(organizeResourcesTool);
}
