/**
 * Multi-Step Sequential Action Planner & Executor for StudyWeb's Agent Gateway.
 *
 * Enables structured multi-step resource organization plans (e.g., creating a
 * folder and moving resources into it in one reviewed approval card) with:
 * - Strict step-by-step live validation and optimistic concurrency checks right
 *   before each step executes.
 * - Cross-step dependency resolution (`targetFolderStepIndex`, `parentFolderStepIndex`).
 * - Explicit `partially_completed` outcome reporting whenever earlier steps
 *   succeed and a later step conflicts or fails (no silent rollback or false
 *   claims of full completion).
 */

import {
  computeDestinationVersion,
  computeFlashcardDeckVersion,
  computeFolderVersion,
  computeMcqDeckVersion,
  computeNoteVersion,
  computeSubjectVersion,
} from './versioning.ts';
import {
  executeCreateFolderInGateway,
  executeMoveResourceInGateway,
  executeRenameResourceInGateway,
  FolderStoreKind,
  MoveResourceKind,
  RenameResourceKind,
  resolveSubjectTarget,
  validateCreateFolderArgs,
  validateMoveResourceArgs,
  validateRenameResourceArgs,
} from './applicationGateway.ts';
import type {
  AgentActionDiffItem,
  AgentActionPreview,
  AgentAffectedResourceRef,
  AgentPlanStepStatusItem,
  AgentToolExecutionResult,
  AgentWorkspaceAccess,
} from './types.ts';
import type { WorkspaceData } from '../../types.ts';

export const DEFAULT_MAX_ORGANIZE_STEPS = 10;

export interface OrganizeCreateFolderStep {
  action: 'create_folder';
  folderStore: FolderStoreKind;
  subjectId: string;
  name: string;
  parentFolderId?: string;
  parentFolderStepIndex?: number;
}

export interface OrganizeMoveResourceStep {
  action: 'move_resource';
  resourceType: MoveResourceKind;
  id: string;
  targetSubjectId: string;
  targetFolderId?: string | null;
  targetFolderStepIndex?: number;
  preserveFolderPath?: boolean;
}

export interface OrganizeRenameResourceStep {
  action: 'rename_resource';
  resourceType: RenameResourceKind;
  id: string;
  newName: string;
}

export type OrganizePlanStepInput =
  | OrganizeCreateFolderStep
  | OrganizeMoveResourceStep
  | OrganizeRenameResourceStep;

export interface OrganizeResourcesArgs {
  summary?: string;
  steps: OrganizePlanStepInput[];
}

export interface ValidatedOrganizePlan {
  summary: string;
  steps: OrganizePlanStepInput[];
  stepVersions: Array<{
    expectedVersion?: string;
    expectedDestinationVersion?: string;
    label: string;
    resourceType: string;
    resourceId?: string;
  }>;
}

function getResourceVersionForStep(
  ws: WorkspaceData,
  mcqs: ReturnType<AgentWorkspaceAccess['getMcqDecks']>,
  resourceType: MoveResourceKind | RenameResourceKind,
  id: string
): string | undefined {
  if (resourceType === 'note') {
    const t = ws.topics.find((x) => x.id === id);
    return t ? computeNoteVersion(t) : undefined;
  }
  if (resourceType === 'subject') {
    const s = ws.subjects.find((x) => x.id === id);
    return s ? computeSubjectVersion(s) : undefined;
  }
  if (resourceType === 'note_folder') {
    const f = (ws.noteFolders || []).find((x) => x.id === id);
    return f ? computeFolderVersion(f, 'note') : undefined;
  }
  if (resourceType === 'flashcard_folder') {
    const f = (ws.deckGroups || []).find((x) => x.id === id);
    return f ? computeFolderVersion(f, 'flashcard') : undefined;
  }
  if (resourceType === 'mcq_folder') {
    const f = (ws.mcqFolders || []).find((x) => x.id === id);
    return f ? computeFolderVersion(f, 'mcq') : undefined;
  }
  if (resourceType === 'flashcard_deck') {
    return computeFlashcardDeckVersion(ws, id);
  }
  const d = mcqs.find((x) => x.id === id);
  return d ? computeMcqDeckVersion(d, ws) : undefined;
}

export function validateAndPrepareOrganizePlan(
  rawSteps: unknown[],
  rawSummary: string | undefined,
  ctx: AgentWorkspaceAccess,
  maxSteps = DEFAULT_MAX_ORGANIZE_STEPS
): { ok: true; args: OrganizeResourcesArgs; plan: ValidatedOrganizePlan } | { ok: false; code: 'invalid_arguments' | 'not_found' | 'conflict'; error: string } {
  if (!Array.isArray(rawSteps) || rawSteps.length === 0) {
    return {
      ok: false,
      code: 'invalid_arguments',
      error: 'At least one organization step is required.',
    };
  }
  if (rawSteps.length > maxSteps) {
    return {
      ok: false,
      code: 'invalid_arguments',
      error: `Organization plans are capped at ${maxSteps} steps per approval.`,
    };
  }

  const ws = ctx.getWorkspace();
  const mcqs = ctx.getMcqDecks();
  const steps: OrganizePlanStepInput[] = [];
  const stepVersions: ValidatedOrganizePlan['stepVersions'] = [];

  for (let i = 0; i < rawSteps.length; i += 1) {
    const raw = rawSteps[i];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { ok: false, code: 'invalid_arguments', error: `Step ${i + 1} must be an object.` };
    }
    const s = raw as Record<string, unknown>;
    const action = s.action;

    if (action === 'create_folder') {
      const folderStore = s.folderStore;
      if (folderStore !== 'note' && folderStore !== 'flashcard' && folderStore !== 'mcq') {
        return { ok: false, code: 'invalid_arguments', error: `Step ${i + 1}: invalid folderStore.` };
      }
      const subjectId = typeof s.subjectId === 'string' ? s.subjectId.trim() : '';
      const name = typeof s.name === 'string' ? s.name.trim() : '';
      const parentFolderId =
        typeof s.parentFolderId === 'string' && s.parentFolderId.trim()
          ? s.parentFolderId.trim()
          : undefined;
      const parentFolderStepIndex =
        typeof s.parentFolderStepIndex === 'number' && Number.isInteger(s.parentFolderStepIndex)
          ? s.parentFolderStepIndex
          : undefined;

      if (!name) {
        return { ok: false, code: 'invalid_arguments', error: `Step ${i + 1}: folder name is required.` };
      }
      const subjCheck = resolveSubjectTarget(ws, subjectId);
      if (!subjCheck.ok) {
        return { ok: false, code: 'not_found', error: `Step ${i + 1}: ${subjCheck.error}` };
      }

      if (parentFolderStepIndex !== undefined) {
        if (parentFolderStepIndex < 0 || parentFolderStepIndex >= i) {
          return {
            ok: false,
            code: 'invalid_arguments',
            error: `Step ${i + 1}: parentFolderStepIndex must refer to an earlier create_folder step.`,
          };
        }
        const dep = steps[parentFolderStepIndex];
        if (!dep || dep.action !== 'create_folder' || dep.folderStore !== folderStore) {
          return {
            ok: false,
            code: 'invalid_arguments',
            error: `Step ${i + 1}: parentFolderStepIndex must refer to a matching create_folder step.`,
          };
        }
        if (folderStore === 'flashcard') {
          return {
            ok: false,
            code: 'invalid_arguments',
            error: `Step ${i + 1}: flashcard folders do not support nested parent folders.`,
          };
        }
      } else {
        const v = validateCreateFolderArgs(
          { folderStore, subjectId: subjCheck.subjectId, name, parentFolderId },
          ws
        );
        if (!v.ok) {
          return { ok: false, code: v.code, error: `Step ${i + 1}: ${v.error}` };
        }
      }

      const normStep: OrganizeCreateFolderStep = {
        action: 'create_folder',
        folderStore,
        subjectId: subjCheck.subjectId,
        name,
        ...(parentFolderId ? { parentFolderId } : {}),
        ...(parentFolderStepIndex !== undefined ? { parentFolderStepIndex } : {}),
      };
      steps.push(normStep);
      stepVersions.push({
        expectedDestinationVersion: computeDestinationVersion(ws, {
          subjectId: subjCheck.subjectId,
          folderId: parentFolderId,
          folderStore,
        }),
        label: `Create ${folderStore} folder "${name}" in ${subjCheck.subjectName}`,
        resourceType:
          folderStore === 'note'
            ? 'note_folder'
            : folderStore === 'flashcard'
              ? 'flashcard_folder'
              : 'mcq_folder',
      });
      continue;
    }

    if (action === 'move_resource') {
      const resourceType = s.resourceType;
      if (resourceType !== 'note' && resourceType !== 'flashcard_deck' && resourceType !== 'mcq_deck') {
        return { ok: false, code: 'invalid_arguments', error: `Step ${i + 1}: invalid resourceType for move.` };
      }
      const id = typeof s.id === 'string' ? s.id.trim() : '';
      const targetSubjectId = typeof s.targetSubjectId === 'string' ? s.targetSubjectId.trim() : '';
      const targetFolderStepIndex =
        typeof s.targetFolderStepIndex === 'number' && Number.isInteger(s.targetFolderStepIndex)
          ? s.targetFolderStepIndex
          : undefined;
      const targetFolderId =
        s.targetFolderId === null
          ? null
          : typeof s.targetFolderId === 'string' && s.targetFolderId.trim()
            ? s.targetFolderId.trim()
            : undefined;
      const preserveFolderPath =
        typeof s.preserveFolderPath === 'boolean' ? s.preserveFolderPath : undefined;

      if (!id) {
        return { ok: false, code: 'invalid_arguments', error: `Step ${i + 1}: resource id is required.` };
      }
      const subjCheck = resolveSubjectTarget(ws, targetSubjectId);
      if (!subjCheck.ok) {
        return { ok: false, code: 'not_found', error: `Step ${i + 1}: ${subjCheck.error}` };
      }

      const expectedStore: FolderStoreKind =
        resourceType === 'note' ? 'note' : resourceType === 'flashcard_deck' ? 'flashcard' : 'mcq';

      if (targetFolderStepIndex !== undefined) {
        if (targetFolderStepIndex < 0 || targetFolderStepIndex >= i) {
          return {
            ok: false,
            code: 'invalid_arguments',
            error: `Step ${i + 1}: targetFolderStepIndex must refer to an earlier create_folder step.`,
          };
        }
        const dep = steps[targetFolderStepIndex];
        if (!dep || dep.action !== 'create_folder' || dep.folderStore !== expectedStore) {
          return {
            ok: false,
            code: 'invalid_arguments',
            error: `Step ${i + 1}: targetFolderStepIndex must refer to a create_folder step with matching folderStore (${expectedStore}).`,
          };
        }
      }

      const v = validateMoveResourceArgs(
        {
          resourceType,
          id,
          targetSubjectId: subjCheck.subjectId,
          ...(targetFolderStepIndex === undefined && targetFolderId !== undefined
            ? { targetFolderId }
            : {}),
          preserveFolderPath,
        },
        ws,
        mcqs
      );
      if (!v.ok) {
        return { ok: false, code: v.code, error: `Step ${i + 1}: ${v.error}` };
      }

      const normStep: OrganizeMoveResourceStep = {
        action: 'move_resource',
        resourceType,
        id,
        targetSubjectId: subjCheck.subjectId,
        ...(targetFolderId !== undefined ? { targetFolderId } : {}),
        ...(targetFolderStepIndex !== undefined ? { targetFolderStepIndex } : {}),
        ...(preserveFolderPath !== undefined ? { preserveFolderPath } : {}),
      };
      steps.push(normStep);
      const depStep =
        targetFolderStepIndex !== undefined
          ? (steps[targetFolderStepIndex] as OrganizeCreateFolderStep)
          : null;
      stepVersions.push({
        expectedVersion: getResourceVersionForStep(ws, mcqs, resourceType, id),
        expectedDestinationVersion: computeDestinationVersion(ws, {
          subjectId: subjCheck.subjectId,
          folderId: targetFolderStepIndex === undefined ? targetFolderId ?? undefined : undefined,
          folderStore: expectedStore,
        }),
        label: `Move "${v.currentTitle}" to ${v.targetSubjectName}${depStep ? ` / ${depStep.name}` : targetFolderId === null ? ' (Root)' : ''}`,
        resourceType,
        resourceId: id,
      });
      continue;
    }

    if (action === 'rename_resource') {
      const resourceType = s.resourceType;
      if (
        resourceType !== 'note' &&
        resourceType !== 'subject' &&
        resourceType !== 'note_folder' &&
        resourceType !== 'flashcard_folder' &&
        resourceType !== 'mcq_folder' &&
        resourceType !== 'mcq_deck'
      ) {
        return { ok: false, code: 'invalid_arguments', error: `Step ${i + 1}: invalid resourceType for rename.` };
      }
      const id = typeof s.id === 'string' ? s.id.trim() : '';
      const newName = typeof s.newName === 'string' ? s.newName.trim() : '';
      const v = validateRenameResourceArgs({ resourceType, id, newName }, ws, mcqs);
      if (!v.ok) {
        return { ok: false, code: v.code, error: `Step ${i + 1}: ${v.error}` };
      }
      steps.push({ action: 'rename_resource', resourceType, id, newName });
      stepVersions.push({
        expectedVersion: getResourceVersionForStep(ws, mcqs, resourceType, id),
        label: `Rename "${v.oldName}" → "${v.resolvedNewName}"`,
        resourceType,
        resourceId: id,
      });
      continue;
    }

    return {
      ok: false,
      code: 'invalid_arguments',
      error: `Step ${i + 1}: unsupported action "${String(action)}".`,
    };
  }

  const summary =
    (rawSummary || '').trim().slice(0, 240) ||
    `Organize ${steps.length} workspace change${steps.length === 1 ? '' : 's'}`;

  return {
    ok: true,
    args: { summary, steps },
    plan: { summary, steps, stepVersions },
  };
}

export function buildOrganizePreviewAndSteps(
  args: OrganizeResourcesArgs,
  ctx: AgentWorkspaceAccess
): { preview: AgentActionPreview; planSteps: AgentPlanStepStatusItem[]; expectedVersion: string } {
  const prep = validateAndPrepareOrganizePlan(args.steps, args.summary, ctx, 20);
  if (!prep.ok) {
    return {
      preview: {
        title: `Organization plan (${args.steps.length} step${args.steps.length === 1 ? '' : 's'})`,
        summary: args.summary || 'Review organization steps.',
        targetLabel: 'Workspace',
        resourceType: 'workspace',
        changes: args.steps.map((s, idx) => ({
          label: `Step ${idx + 1}`,
          after: s.action,
        })),
      },
      planSteps: [],
      expectedVersion: '',
    };
  }

  const planSteps: AgentPlanStepStatusItem[] = prep.plan.steps.map((s, idx) => ({
    stepIndex: idx,
    action: s.action,
    label: prep.plan.stepVersions[idx].label,
    resourceType: prep.plan.stepVersions[idx].resourceType,
    ...(prep.plan.stepVersions[idx].resourceId
      ? { resourceId: prep.plan.stepVersions[idx].resourceId }
      : {}),
    status: 'pending',
  }));

  const changes: AgentActionDiffItem[] = planSteps.map((ps) => ({
    label: `Step ${ps.stepIndex + 1}`,
    after: ps.label,
  }));

  const versionDigest = prep.plan.stepVersions
    .map((sv, idx) => `${idx}:${sv.expectedVersion || ''}:${sv.expectedDestinationVersion || ''}`)
    .join('|');

  return {
    preview: {
      title: `Organization plan (${planSteps.length} step${planSteps.length === 1 ? '' : 's'})`,
      summary: prep.plan.summary,
      targetLabel: `${planSteps.length} step${planSteps.length === 1 ? '' : 's'} across StudyWeb`,
      resourceType: 'workspace',
      changes,
      warnings: [
        'Each step checks the live workspace right before running. If a later step conflicts, earlier completed steps stay saved and partial results are reported explicitly.',
      ],
      destructive: false,
    },
    planSteps,
    expectedVersion: versionDigest,
  };
}

export async function executeOrganizePlan(
  args: OrganizeResourcesArgs,
  ctx: AgentWorkspaceAccess,
  initialStepsMeta?: ValidatedOrganizePlan['stepVersions']
): Promise<AgentToolExecutionResult> {
  const stepCount = args.steps.length;
  const createdFolderIdByStep = new Map<number, string>();
  const latestVersionByResource = new Map<string, string>();
  const stepStatuses: AgentPlanStepStatusItem[] = [];
  const affectedResources: AgentAffectedResourceRef[] = [];
  const previousSnapshots: Array<Record<string, unknown>> = [];

  let completedCount = 0;
  let conflictCount = 0;
  let failedCount = 0;
  let halted = false;

  for (let i = 0; i < stepCount; i += 1) {
    const step = args.steps[i];
    const meta = initialStepsMeta?.[i];
    const baseItem: AgentPlanStepStatusItem = {
      stepIndex: i,
      action: step.action,
      label: meta?.label || `${step.action} (#${i + 1})`,
      resourceType: meta?.resourceType || 'resource',
      ...(meta?.resourceId ? { resourceId: meta.resourceId } : {}),
      status: 'pending',
    };

    if (halted) {
      failedCount += 1;
      stepStatuses.push({
        ...baseItem,
        status: 'skipped',
        error: 'Skipped because an earlier step stopped due to a conflict or error.',
      });
      continue;
    }

    if (step.action === 'create_folder') {
      let resolvedParentId = step.parentFolderId;
      if (step.parentFolderStepIndex !== undefined) {
        const depId = createdFolderIdByStep.get(step.parentFolderStepIndex);
        if (!depId) {
          halted = true;
          failedCount += 1;
          stepStatuses.push({
            ...baseItem,
            status: 'skipped',
            error: `Skipped because Step ${step.parentFolderStepIndex + 1} did not create its parent folder.`,
          });
          continue;
        }
        resolvedParentId = depId;
      }

      const res = executeCreateFolderInGateway(
        {
          folderStore: step.folderStore,
          subjectId: step.subjectId,
          name: step.name,
          ...(resolvedParentId ? { parentFolderId: resolvedParentId } : {}),
        },
        ctx,
        // Only assert initial destination version if not chained from an earlier in-plan step
        step.parentFolderStepIndex === undefined
          ? { expectedDestinationVersion: meta?.expectedDestinationVersion }
          : undefined
      );

      if (res.ok) {
        completedCount += 1;
        const createdId = String(res.data?.createdFolderId || '');
        if (createdId) createdFolderIdByStep.set(i, createdId);
        if (res.affectedResources) affectedResources.push(...res.affectedResources);
        if (res.previousSnapshot) previousSnapshots.push({ step: i, ...res.previousSnapshot });
        stepStatuses.push({
          ...baseItem,
          ...(createdId ? { resourceId: createdId } : {}),
          status: 'executed',
          summary: res.summary,
        });
      } else {
        halted = true;
        const st = res.errorCode === 'conflict' ? 'conflict' : 'failed';
        if (st === 'conflict') conflictCount += 1;
        else failedCount += 1;
        stepStatuses.push({
          ...baseItem,
          status: st,
          error: res.error || res.summary,
        });
      }
      continue;
    }

    if (step.action === 'move_resource') {
      let resolvedFolderId = step.targetFolderId;
      if (step.targetFolderStepIndex !== undefined) {
        const depId = createdFolderIdByStep.get(step.targetFolderStepIndex);
        if (!depId) {
          halted = true;
          failedCount += 1;
          stepStatuses.push({
            ...baseItem,
            status: 'skipped',
            error: `Skipped because Step ${step.targetFolderStepIndex + 1} did not create the target folder.`,
          });
          continue;
        }
        resolvedFolderId = depId;
      }

      const resKey = `${step.resourceType}:${step.id}`;
      const res = await executeMoveResourceInGateway(
        {
          resourceType: step.resourceType,
          id: step.id,
          targetSubjectId: step.targetSubjectId,
          ...(resolvedFolderId !== undefined ? { targetFolderId: resolvedFolderId } : {}),
          ...(step.preserveFolderPath !== undefined
            ? { preserveFolderPath: step.preserveFolderPath }
            : {}),
        },
        ctx,
        {
          expectedVersion: latestVersionByResource.get(resKey) ?? meta?.expectedVersion,
          ...(step.targetFolderStepIndex === undefined
            ? { expectedDestinationVersion: meta?.expectedDestinationVersion }
            : {}),
        }
      );

      if (res.ok) {
        completedCount += 1;
        if (res.verification?.newVersion) {
          latestVersionByResource.set(resKey, res.verification.newVersion);
        }
        if (res.affectedResources) affectedResources.push(...res.affectedResources);
        if (res.previousSnapshot) previousSnapshots.push({ step: i, ...res.previousSnapshot });
        stepStatuses.push({
          ...baseItem,
          status: 'executed',
          summary: res.summary,
        });
      } else {
        halted = true;
        const st = res.errorCode === 'conflict' ? 'conflict' : 'failed';
        if (st === 'conflict') conflictCount += 1;
        else failedCount += 1;
        stepStatuses.push({
          ...baseItem,
          status: st,
          error: res.error || res.summary,
        });
      }
      continue;
    }

    // rename_resource
    const renameKey = `${step.resourceType}:${step.id}`;
    const res = await executeRenameResourceInGateway(
      {
        resourceType: step.resourceType,
        id: step.id,
        newName: step.newName,
      },
      ctx,
      { expectedVersion: latestVersionByResource.get(renameKey) ?? meta?.expectedVersion }
    );
    if (res.ok) {
      completedCount += 1;
      if (res.verification?.newVersion) {
        latestVersionByResource.set(renameKey, res.verification.newVersion);
      }
      if (res.affectedResources) affectedResources.push(...res.affectedResources);
      if (res.previousSnapshot) previousSnapshots.push({ step: i, ...res.previousSnapshot });
      stepStatuses.push({
        ...baseItem,
        status: 'executed',
        summary: res.summary,
      });
    } else {
      halted = true;
      const st = res.errorCode === 'conflict' ? 'conflict' : 'failed';
      if (st === 'conflict') conflictCount += 1;
      else failedCount += 1;
      stepStatuses.push({
        ...baseItem,
        status: st,
        error: res.error || res.summary,
      });
    }
  }

  if (completedCount === stepCount) {
    return {
      ok: true,
      summary: `Completed all ${completedCount}/${stepCount} organization steps`,
      affectedResources,
      planSteps: stepStatuses,
      previousSnapshot: previousSnapshots.length > 0 ? { steps: previousSnapshots } : null,
      verification: {
        verified: true,
        message: `All ${stepCount} organization steps executed and verified.`,
      },
      data: {
        completedCount,
        totalCount: stepCount,
        steps: stepStatuses,
      },
    };
  }

  if (completedCount > 0) {
    const firstIssue = stepStatuses.find((s) => s.status !== 'executed')?.error;
    return {
      ok: false,
      partialStatus: 'partially_completed',
      errorCode: conflictCount > 0 ? 'conflict' : 'execution_error',
      error: firstIssue || 'One or more later steps could not complete.',
      summary: `Partially completed (${completedCount}/${stepCount} steps applied)`,
      affectedResources,
      planSteps: stepStatuses,
      previousSnapshot: previousSnapshots.length > 0 ? { steps: previousSnapshots } : null,
      verification: {
        verified: false,
        message: `${completedCount} of ${stepCount} steps saved; ${conflictCount} conflict(s), ${failedCount} failed/skipped.`,
      },
      data: {
        partialStatus: 'partially_completed',
        completedCount,
        totalCount: stepCount,
        steps: stepStatuses,
      },
    };
  }

  const firstErr = stepStatuses[0]?.error || 'No organization steps could be applied.';
  return {
    ok: false,
    errorCode: conflictCount > 0 ? 'conflict' : 'execution_error',
    error: firstErr,
    summary: `Organization skipped (0/${stepCount} steps applied)`,
    affectedResources: [],
    planSteps: stepStatuses,
    data: {
      completedCount: 0,
      totalCount: stepCount,
      steps: stepStatuses,
    },
  };
}
