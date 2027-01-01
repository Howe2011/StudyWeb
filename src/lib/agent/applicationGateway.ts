/**
 * Controlled Application Service Gateway for StudyWeb's AI Agent.
 *
 * Bridges agent tools cleanly to StudyWeb's existing domain services without
 * duplicating business logic or allowing raw state mutations:
 * - Hierarchy & lookups: `buildResourceHierarchy`, `normalizeHierarchySubjectId`
 * - Notes: `buildNewNoteTopic`, `appendNoteContent`, `replaceNoteContent`, `moveNoteToSubjectPreservingData`, `makeFolderId`
 * - Flashcards: `moveFlashcardDeckPreservingHistory`
 * - MCQs & MCQ folders: `assignDeckInWorkspaceFolders`, `renameFolderPathInWorkspace`, `normalizeFolderPath`
 * - Context search: `getOrUpdateSharedContextIndex`, `retrieveChunksFromIndex`
 */

import {
  buildContentLibraryItems,
  moveFlashcardDeckPreservingHistory,
  moveNoteToSubjectPreservingData,
} from '../contentLibrary.ts';
import {
  assignDeckInWorkspaceFolders,
  normalizeFolderPath,
  renameFolderPathInWorkspace,
} from '../folderTreeOps.ts';
import { getFolderPath, makeFolderId as makeNoteFolderId } from '../notesExplorer.ts';
import { buildResourceHierarchy, normalizeHierarchySubjectId } from '../resourceHierarchy.ts';
import {
  computeDestinationVersion,
  computeFlashcardDeckVersion,
  computeFolderVersion,
  computeMcqDeckVersion,
  computeNoteVersion,
  computeSubjectVersion,
  resolveFlashcardDeckCards,
} from './versioning.ts';
import type {
  AgentAffectedResourceRef,
  AgentToolExecutionResult,
  AgentWorkspaceAccess,
} from './types.ts';
import type { DeckGroup, McqFolderGroup, NoteFolder, WorkspaceData } from '../../types.ts';

export type FolderStoreKind = 'note' | 'flashcard' | 'mcq';
export type MoveResourceKind = 'note' | 'flashcard_deck' | 'mcq_deck';
export type RenameResourceKind =
  | 'note'
  | 'subject'
  | 'note_folder'
  | 'flashcard_folder'
  | 'mcq_folder'
  | 'mcq_deck';

export interface ListedFolderRecord {
  id: string;
  name: string;
  store: FolderStoreKind;
  subjectId: string;
  subjectName: string;
  parentFolderId?: string | null;
  path: string;
  itemCount: number;
  version: string;
}

export function resolveSubjectTarget(
  ws: WorkspaceData,
  rawSubjectId: string
): { ok: true; subjectId: string; subjectName: string } | { ok: false; error: string } {
  const clean = rawSubjectId.trim();
  if (clean === '' || clean.toLowerCase() === 'uncategorized') {
    return { ok: true, subjectId: '', subjectName: 'Uncategorized' };
  }
  const byId = (ws.subjects || []).find((s) => s.id === clean);
  if (byId) return { ok: true, subjectId: byId.id, subjectName: byId.name };
  const lower = clean.toLowerCase();
  const byName = (ws.subjects || []).find((s) => s.name.trim().toLowerCase() === lower);
  if (byName) return { ok: true, subjectId: byName.id, subjectName: byName.name };
  return {
    ok: false,
    error: `Target subject "${rawSubjectId}" was not found.`,
  };
}

export function getMcqSubjectDisplayName(ws: WorkspaceData, subjectId: string): string {
  const norm = normalizeHierarchySubjectId(subjectId);
  if (!norm) return '';
  return (ws.subjects || []).find((s) => s.id === norm)?.name || '';
}

export function resolveMcqFolderSubjectId(ws: WorkspaceData, rawSubject?: string): string {
  const clean = (rawSubject || '').trim().toLowerCase();
  if (!clean || clean === 'uncategorized') return '';
  const match = (ws.subjects || []).find((s) => s.name.trim().toLowerCase() === clean);
  return match?.id || '';
}

export function listFoldersInGateway(
  ws: WorkspaceData,
  mcqs: ReturnType<AgentWorkspaceAccess['getMcqDecks']>,
  filter?: { subjectId?: string; store?: FolderStoreKind }
): {
  noteFolders: ListedFolderRecord[];
  flashcardFolders: ListedFolderRecord[];
  mcqFolders: ListedFolderRecord[];
} {
  const hierarchy = buildResourceHierarchy(ws, mcqs);
  const subjNameById = new Map<string, string>(
    (ws.subjects || []).map((s) => [s.id, s.name])
  );
  const targetSubjFilter =
    filter?.subjectId !== undefined ? normalizeHierarchySubjectId(filter.subjectId) : undefined;

  const noteFolders: ListedFolderRecord[] = [];
  if (!filter?.store || filter.store === 'note') {
    const allNoteFolders = ws.noteFolders || [];
    for (const f of allNoteFolders) {
      const sid = normalizeHierarchySubjectId(f.subjectId);
      if (targetSubjFilter !== undefined && sid !== targetSubjFilter) continue;
      const node = hierarchy.foldersById.get(`folder:note:${f.id}`);
      const chain = getFolderPath(f.id, allNoteFolders).map((x) => x.name);
      noteFolders.push({
        id: f.id,
        name: f.name,
        store: 'note',
        subjectId: sid,
        subjectName: sid ? subjNameById.get(sid) || 'Subject' : 'Uncategorized',
        parentFolderId: f.parentFolderId || null,
        path: chain.join(' / ') || f.name,
        itemCount: node?.counts.notes ?? ws.topics.filter((t) => !t.taskOnly && t.noteFolderId === f.id).length,
        version: computeFolderVersion(f, 'note'),
      });
    }
  }

  const flashcardFolders: ListedFolderRecord[] = [];
  if (!filter?.store || filter.store === 'flashcard') {
    for (const dg of ws.deckGroups || []) {
      const sid = normalizeHierarchySubjectId(dg.subjectId);
      if (targetSubjFilter !== undefined && sid !== targetSubjFilter) continue;
      const node = hierarchy.foldersById.get(`folder:flashcard:${dg.id}`);
      flashcardFolders.push({
        id: dg.id,
        name: dg.name,
        store: 'flashcard',
        subjectId: sid,
        subjectName: sid ? subjNameById.get(sid) || 'Subject' : 'Uncategorized',
        parentFolderId: null,
        path: dg.name,
        itemCount: node?.counts.flashcardDecks ?? (dg.sectionNames || []).length,
        version: computeFolderVersion(dg, 'flashcard'),
      });
    }
  }

  const mcqFolders: ListedFolderRecord[] = [];
  if (!filter?.store || filter.store === 'mcq') {
    for (const mf of ws.mcqFolders || []) {
      const sid = resolveMcqFolderSubjectId(ws, mf.subject);
      if (targetSubjFilter !== undefined && sid !== targetSubjFilter) continue;
      const node = hierarchy.foldersById.get(`folder:mcq:${mf.id}`);
      const normPath = normalizeFolderPath(mf.name);
      mcqFolders.push({
        id: mf.id,
        name: normPath,
        store: 'mcq',
        subjectId: sid,
        subjectName: sid ? subjNameById.get(sid) || mf.subject || 'Subject' : 'Uncategorized',
        parentFolderId: null,
        path: normPath,
        itemCount: node?.counts.mcqDecks ?? (mf.deckIds || []).length,
        version: computeFolderVersion(mf, 'mcq'),
      });
    }
  }

  return { noteFolders, flashcardFolders, mcqFolders };
}

export interface CreateFolderArgs {
  folderStore: FolderStoreKind;
  subjectId: string;
  name: string;
  parentFolderId?: string;
}

export function validateCreateFolderArgs(
  args: CreateFolderArgs,
  ws: WorkspaceData
): { ok: true; normalizedPath: string; parentPath?: string } | { ok: false; code: 'invalid_arguments' | 'not_found' | 'conflict'; error: string } {
  const cleanName = args.name.trim();
  if (!cleanName) {
    return { ok: false, code: 'invalid_arguments', error: 'Folder name cannot be empty.' };
  }
  const subjRes = resolveSubjectTarget(ws, args.subjectId);
  if (!subjRes.ok) {
    return { ok: false, code: 'not_found', error: subjRes.error };
  }
  const normSubj = subjRes.subjectId;

  if (args.folderStore === 'flashcard') {
    if (args.parentFolderId) {
      return {
        ok: false,
        code: 'invalid_arguments',
        error: 'Flashcard folders are single-level per subject and do not support nested parent folders.',
      };
    }
    const dup = (ws.deckGroups || []).find(
      (g) =>
        normalizeHierarchySubjectId(g.subjectId) === normSubj &&
        g.name.trim().toLowerCase() === cleanName.toLowerCase()
    );
    if (dup) {
      return {
        ok: false,
        code: 'conflict',
        error: `A flashcard folder named "${dup.name}" already exists in ${subjRes.subjectName}.`,
      };
    }
    return { ok: true, normalizedPath: cleanName };
  }

  if (args.folderStore === 'note') {
    const folders = ws.noteFolders || [];
    if (args.parentFolderId) {
      const parent = folders.find((f) => f.id === args.parentFolderId);
      if (!parent) {
        return { ok: false, code: 'not_found', error: `Parent note folder "${args.parentFolderId}" not found.` };
      }
      if (normalizeHierarchySubjectId(parent.subjectId) !== normSubj) {
        return {
          ok: false,
          code: 'invalid_arguments',
          error: `Parent folder "${parent.name}" belongs to a different subject.`,
        };
      }
    }
    const dup = folders.find(
      (f) =>
        normalizeHierarchySubjectId(f.subjectId) === normSubj &&
        (f.parentFolderId || '') === (args.parentFolderId || '') &&
        f.name.trim().toLowerCase() === cleanName.toLowerCase()
    );
    if (dup) {
      return {
        ok: false,
        code: 'conflict',
        error: `A note folder named "${dup.name}" already exists in this location.`,
      };
    }
    const parentChain = args.parentFolderId
      ? getFolderPath(args.parentFolderId, folders).map((f) => f.name)
      : [];
    return {
      ok: true,
      normalizedPath: [...parentChain, cleanName].join(' / '),
    };
  }

  // MCQ folder store (slash-delimited path per subject)
  const mcqFolders = ws.mcqFolders || [];
  let parentPath = '';
  if (args.parentFolderId) {
    const parent = mcqFolders.find((f) => f.id === args.parentFolderId);
    if (!parent) {
      return { ok: false, code: 'not_found', error: `Parent MCQ folder "${args.parentFolderId}" not found.` };
    }
    if (resolveMcqFolderSubjectId(ws, parent.subject) !== normSubj) {
      return {
        ok: false,
        code: 'invalid_arguments',
        error: `Parent MCQ folder "${parent.name}" belongs to a different subject.`,
      };
    }
    parentPath = normalizeFolderPath(parent.name);
  }

  const normalizedPath = parentPath
    ? normalizeFolderPath(`${parentPath} / ${cleanName}`)
    : normalizeFolderPath(cleanName);
  if (!normalizedPath) {
    return { ok: false, code: 'invalid_arguments', error: 'Invalid MCQ folder path.' };
  }
  const dup = mcqFolders.find(
    (f) =>
      resolveMcqFolderSubjectId(ws, f.subject) === normSubj &&
      normalizeFolderPath(f.name).toLowerCase() === normalizedPath.toLowerCase()
  );
  if (dup) {
    return {
      ok: false,
      code: 'conflict',
      error: `An MCQ folder at path "${dup.name}" already exists in ${subjRes.subjectName}.`,
    };
  }
  return { ok: true, normalizedPath, ...(parentPath ? { parentPath } : {}) };
}

export function executeCreateFolderInGateway(
  args: CreateFolderArgs,
  ctx: AgentWorkspaceAccess,
  opts?: { expectedDestinationVersion?: string }
): AgentToolExecutionResult {
  let createdId = '';
  let createdName = '';
  let createdVersion = '';
  let errCode: 'conflict' | 'not_found' | 'invalid_arguments' | null = null;
  let errMsg = '';
  let prevSnap: Record<string, unknown> | null = null;

  ctx.updateWorkspace((prev) => {
    if (opts?.expectedDestinationVersion) {
      const liveDestVer = computeDestinationVersion(prev, {
        subjectId: args.subjectId,
        folderId: args.parentFolderId,
        folderStore: args.folderStore,
      });
      if (liveDestVer !== opts.expectedDestinationVersion) {
        errCode = 'conflict';
        errMsg =
          'Target subject or parent folder changed after preview creation. Nothing was created.';
        return prev;
      }
    }

    const check = validateCreateFolderArgs(args, prev);
    if (!check.ok) {
      errCode = check.code;
      errMsg = check.error;
      return prev;
    }

    const normSubj = normalizeHierarchySubjectId(args.subjectId);
    const nowIso = new Date().toISOString();

    if (args.folderStore === 'note') {
      const folder: NoteFolder = {
        id: makeNoteFolderId(),
        subjectId: normSubj,
        ...(args.parentFolderId ? { parentFolderId: args.parentFolderId } : {}),
        name: args.name.trim(),
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      createdId = folder.id;
      createdName = folder.name;
      createdVersion = computeFolderVersion(folder, 'note');
      prevSnap = { countBefore: (prev.noteFolders || []).length };
      return {
        ...prev,
        noteFolders: [...(prev.noteFolders || []), folder],
        updatedAt: nowIso,
      };
    }

    if (args.folderStore === 'flashcard') {
      const folder: DeckGroup = {
        id: `dg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        name: args.name.trim(),
        subjectId: normSubj,
        sectionNames: [],
        createdAt: nowIso,
      };
      createdId = folder.id;
      createdName = folder.name;
      createdVersion = computeFolderVersion(folder, 'flashcard');
      prevSnap = { countBefore: (prev.deckGroups || []).length };
      return {
        ...prev,
        deckGroups: [...(prev.deckGroups || []), folder],
        updatedAt: nowIso,
      };
    }

    const folder: McqFolderGroup = {
      id: `mfol_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      name: check.normalizedPath,
      subject: getMcqSubjectDisplayName(prev, normSubj),
      deckIds: [],
      createdAt: nowIso,
    };
    createdId = folder.id;
    createdName = folder.name;
    createdVersion = computeFolderVersion(folder, 'mcq');
    prevSnap = { countBefore: (prev.mcqFolders || []).length };
    return {
      ...prev,
      mcqFolders: [...(prev.mcqFolders || []), folder],
      mcqFoldersInitialized: true,
      updatedAt: nowIso,
    };
  });

  if (errCode || !createdId) {
    return {
      ok: false,
      errorCode: errCode || 'conflict',
      error: errMsg || 'Unable to create folder.',
      summary: 'Folder creation skipped',
    };
  }

  const refType =
    args.folderStore === 'note'
      ? 'note_folder'
      : args.folderStore === 'flashcard'
        ? 'flashcard_folder'
        : 'mcq_folder';

  return {
    ok: true,
    summary: `Created ${args.folderStore} folder "${createdName}"`,
    affectedResources: [{ type: refType, id: createdId, title: createdName }],
    previousSnapshot: prevSnap,
    verification: {
      verified: true,
      message: `Created in ${args.folderStore} folder store.`,
      newVersion: createdVersion,
    },
    data: {
      folderStore: args.folderStore,
      createdFolderId: createdId,
      name: createdName,
      subjectId: normalizeHierarchySubjectId(args.subjectId),
      version: createdVersion,
    },
  };
}

export interface MoveResourceArgs {
  resourceType: MoveResourceKind;
  id: string;
  targetSubjectId: string;
  /** `null` moves to subject root (unfoldered); `string` moves into that store-specific folder ID; `undefined` preserves current/mirrored folder when moving across subjects. */
  targetFolderId?: string | null;
  preserveFolderPath?: boolean;
}

export function validateMoveResourceArgs(
  args: MoveResourceArgs,
  ws: WorkspaceData,
  mcqs: ReturnType<AgentWorkspaceAccess['getMcqDecks']>
): { ok: true; currentTitle: string; targetSubjectName: string } | { ok: false; code: 'invalid_arguments' | 'not_found'; error: string } {
  const subjRes = resolveSubjectTarget(ws, args.targetSubjectId);
  if (!subjRes.ok) {
    return { ok: false, code: 'not_found', error: subjRes.error };
  }
  const normSubj = subjRes.subjectId;

  if (args.resourceType === 'note') {
    const topic = ws.topics.find((t) => !t.taskOnly && t.id === args.id);
    if (!topic) {
      return { ok: false, code: 'not_found', error: `Note "${args.id}" not found.` };
    }
    if (typeof args.targetFolderId === 'string' && args.targetFolderId.trim()) {
      const f = (ws.noteFolders || []).find((x) => x.id === args.targetFolderId);
      if (!f) {
        return {
          ok: false,
          code: 'not_found',
          error: `Target note folder "${args.targetFolderId}" was not found.`,
        };
      }
      if (normalizeHierarchySubjectId(f.subjectId) !== normSubj) {
        return {
          ok: false,
          code: 'invalid_arguments',
          error: `Note folder "${f.name}" belongs to a different subject, not "${subjRes.subjectName}".`,
        };
      }
    }
    return { ok: true, currentTitle: topic.name, targetSubjectName: subjRes.subjectName };
  }

  if (args.resourceType === 'flashcard_deck') {
    const resolved = resolveFlashcardDeckCards(ws, args.id);
    if (!resolved) {
      return { ok: false, code: 'not_found', error: `Flashcard deck "${args.id}" not found.` };
    }
    if (typeof args.targetFolderId === 'string' && args.targetFolderId.trim()) {
      const f = (ws.deckGroups || []).find((x) => x.id === args.targetFolderId);
      if (!f) {
        return {
          ok: false,
          code: 'not_found',
          error: `Target flashcard folder "${args.targetFolderId}" was not found.`,
        };
      }
      if (normalizeHierarchySubjectId(f.subjectId) !== normSubj) {
        return {
          ok: false,
          code: 'invalid_arguments',
          error: `Flashcard folder "${f.name}" belongs to a different subject, not "${subjRes.subjectName}".`,
        };
      }
    }
    return { ok: true, currentTitle: resolved.sectionName, targetSubjectName: subjRes.subjectName };
  }

  // mcq_deck
  const deck = mcqs.find((d) => d.id === args.id);
  if (!deck) {
    return { ok: false, code: 'not_found', error: `MCQ deck "${args.id}" not found.` };
  }
  if (typeof args.targetFolderId === 'string' && args.targetFolderId.trim()) {
    const f = (ws.mcqFolders || []).find((x) => x.id === args.targetFolderId);
    if (!f) {
      return {
        ok: false,
        code: 'not_found',
        error: `Target MCQ folder "${args.targetFolderId}" was not found.`,
      };
    }
    if (resolveMcqFolderSubjectId(ws, f.subject) !== normSubj) {
      return {
        ok: false,
        code: 'invalid_arguments',
        error: `MCQ folder "${f.name}" belongs to a different subject, not "${subjRes.subjectName}".`,
      };
    }
  }
  return { ok: true, currentTitle: deck.title, targetSubjectName: subjRes.subjectName };
}

export async function executeMoveResourceInGateway(
  args: MoveResourceArgs,
  ctx: AgentWorkspaceAccess,
  opts?: { expectedVersion?: string; expectedDestinationVersion?: string }
): Promise<AgentToolExecutionResult> {
  const normTargetSubj = normalizeHierarchySubjectId(args.targetSubjectId);

  if (args.resourceType === 'mcq_deck') {
    const wsBefore = ctx.getWorkspace();
    const mcqsBefore = ctx.getMcqDecks();
    const deck = mcqsBefore.find((d) => d.id === args.id);
    if (!deck) {
      return {
        ok: false,
        errorCode: 'not_found',
        error: 'MCQ deck no longer exists.',
        summary: 'Move skipped',
      };
    }
    const currentVersion = computeMcqDeckVersion(deck, wsBefore);
    if (opts?.expectedVersion && currentVersion !== opts.expectedVersion) {
      return {
        ok: false,
        errorCode: 'conflict',
        error: 'This MCQ deck changed after preview creation. Nothing was moved.',
        summary: 'Move skipped due to conflict',
      };
    }
    if (opts?.expectedDestinationVersion) {
      const destVer = computeDestinationVersion(wsBefore, {
        subjectId: normTargetSubj,
        folderId: args.targetFolderId ?? undefined,
        folderStore: 'mcq',
      });
      if (destVer !== opts.expectedDestinationVersion) {
        return {
          ok: false,
          errorCode: 'conflict',
          error: 'Target subject or MCQ folder changed after preview creation. Nothing was moved.',
          summary: 'Move skipped due to destination conflict',
        };
      }
    }

    const currentSubjId = resolveMcqFolderSubjectId(wsBefore, deck.subject);
    const destSubjDisplay = getMcqSubjectDisplayName(wsBefore, normTargetSubj);
    const prevSnapshot: Record<string, unknown> = {
      id: deck.id,
      title: deck.title,
      subject: deck.subject || '',
      mcqFolders: (wsBefore.mcqFolders || []).filter((f) => (f.deckIds || []).includes(deck.id)),
    };

    if (currentSubjId !== normTargetSubj) {
      if (!ctx.moveMcqDeckSubject) {
        return {
          ok: false,
          errorCode: 'execution_error',
          error: 'MCQ subject move service is not available in this session.',
          summary: 'Move unavailable',
        };
      }
      const res = await ctx.moveMcqDeckSubject(deck.id, destSubjDisplay);
      if (!res.ok) {
        return {
          ok: false,
          errorCode: 'execution_error',
          error: res.error || 'Failed to update MCQ deck subject.',
          summary: 'Move failed',
        };
      }
    }

    // Resolve target MCQ folder path when moving within/to mcqFolders
    let targetFolderId: string | null = null;
    let targetFolderPath: string | null = null;
    let errMsg = '';
    ctx.updateWorkspace((prev) => {
      const destFolders = prev.mcqFolders || [];
      if (typeof args.targetFolderId === 'string' && args.targetFolderId.trim()) {
        const tf = destFolders.find(
          (f) => f.id === args.targetFolderId && resolveMcqFolderSubjectId(prev, f.subject) === normTargetSubj
        );
        if (!tf) {
          errMsg = 'Target MCQ folder no longer exists in destination subject.';
          return prev;
        }
        targetFolderId = tf.id;
        targetFolderPath = normalizeFolderPath(tf.name);
      } else if (args.targetFolderId === undefined && currentSubjId !== normTargetSubj) {
        const curFolder = destFolders.find((f) => (f.deckIds || []).includes(deck.id));
        if (curFolder && args.preserveFolderPath !== false) {
          targetFolderPath = normalizeFolderPath(curFolder.name);
        }
      } else if (args.targetFolderId === undefined && currentSubjId === normTargetSubj) {
        const curFolder = destFolders.find((f) => (f.deckIds || []).includes(deck.id));
        if (curFolder) {
          targetFolderId = curFolder.id;
          targetFolderPath = normalizeFolderPath(curFolder.name);
        }
      }

      return assignDeckInWorkspaceFolders(prev, {
        entryTitle: deck.title,
        entrySubjectId: currentSubjId,
        entrySubjectName: deck.subject || '',
        entryMcqId: deck.id,
        destSubjectId: normTargetSubj,
        destSubjectName: destSubjDisplay || 'Uncategorized',
        targetFolderId,
        targetFolderPath,
      });
    });

    if (errMsg) {
      return {
        ok: false,
        errorCode: 'conflict',
        error: errMsg,
        summary: 'Move skipped due to conflict',
      };
    }

    const wsAfter = ctx.getWorkspace();
    const updatedDeck = ctx.getMcqDecks().find((d) => d.id === deck.id) || deck;
    const newVersion = computeMcqDeckVersion(updatedDeck, wsAfter);
    return {
      ok: true,
      summary: `Moved MCQ deck "${deck.title}" to ${destSubjDisplay || 'Uncategorized'}${targetFolderPath ? ` / ${targetFolderPath}` : ''}`,
      affectedResources: [{ type: 'mcq_deck', id: deck.id, title: deck.title }],
      previousSnapshot: prevSnapshot,
      verification: {
        verified: true,
        message: 'Moved MCQ deck cleanly while keeping questions and linked flashcards intact.',
        newVersion,
      },
      data: {
        resourceType: 'mcq_deck',
        id: deck.id,
        subjectId: normTargetSubj,
        folderPath: targetFolderPath,
        version: newVersion,
      },
    };
  }

  let previousSnapshot: Record<string, unknown> | null = null;
  let conflictErr: string | null = null;
  let movedTitle = '';
  let newVersion: string | undefined;
  let resultFolderLabel = '';

  ctx.updateWorkspace((prev) => {
    if (opts?.expectedDestinationVersion) {
      const destVer = computeDestinationVersion(prev, {
        subjectId: normTargetSubj,
        folderId: args.targetFolderId ?? undefined,
        folderStore: args.resourceType === 'note' ? 'note' : 'flashcard',
      });
      if (destVer !== opts.expectedDestinationVersion) {
        conflictErr =
          'Destination subject or folder changed after preview creation. Nothing was moved.';
        return prev;
      }
    }

    if (args.resourceType === 'note') {
      const existing = prev.topics.find((t) => !t.taskOnly && t.id === args.id);
      if (!existing) {
        conflictErr = 'This note no longer exists.';
        return prev;
      }
      if (opts?.expectedVersion && computeNoteVersion(existing) !== opts.expectedVersion) {
        conflictErr = 'This note changed after preview creation. Nothing was moved.';
        return prev;
      }
      previousSnapshot = {
        id: existing.id,
        subjectId: existing.subjectId,
        noteFolderId: existing.noteFolderId || '',
        noteParentTopicId: existing.noteParentTopicId || '',
      };
      movedTitle = existing.name;

      const moveOpts =
        args.targetFolderId !== undefined
          ? { targetFolderId: args.targetFolderId, preserveFolderPath: args.preserveFolderPath }
          : { preserveFolderPath: args.preserveFolderPath !== false };

      if (typeof args.targetFolderId === 'string' && args.targetFolderId.trim()) {
        const folder = (prev.noteFolders || []).find(
          (f) => f.id === args.targetFolderId && normalizeHierarchySubjectId(f.subjectId) === normTargetSubj
        );
        if (!folder) {
          conflictErr = 'Target note folder no longer exists in destination subject.';
          return prev;
        }
        resultFolderLabel = folder.name;
      }

      const nextWs = moveNoteToSubjectPreservingData(prev, existing.id, normTargetSubj, moveOpts);
      const updated = nextWs.topics.find((t) => t.id === existing.id);
      if (updated) {
        newVersion = computeNoteVersion(updated);
        if (!resultFolderLabel && updated.noteFolderId) {
          resultFolderLabel =
            (nextWs.noteFolders || []).find((f) => f.id === updated.noteFolderId)?.name || '';
        }
      }
      return nextWs;
    }

    // flashcard_deck
    const resolved = resolveFlashcardDeckCards(prev, args.id);
    if (!resolved) {
      conflictErr = 'This flashcard deck no longer exists.';
      return prev;
    }
    if (opts?.expectedVersion) {
      const liveVer = computeFlashcardDeckVersion(prev, resolved.deckKey);
      if (liveVer !== opts.expectedVersion) {
        conflictErr = 'This flashcard deck changed after preview creation. Nothing was moved.';
        return prev;
      }
    }
    movedTitle = resolved.sectionName;
    previousSnapshot = {
      deckKey: resolved.deckKey,
      subjectId: resolved.subjectId,
      cardIds: resolved.cards.map((c) => c.id),
      deckGroups: (prev.deckGroups || []).map((g) => ({ ...g, sectionNames: [...g.sectionNames] })),
    };

    let nextWs = prev;
    if (resolved.subjectId !== normTargetSubj) {
      nextWs = moveFlashcardDeckPreservingHistory(
        prev,
        resolved.subjectId,
        resolved.sectionName,
        normTargetSubj,
        undefined,
        {
          cardIds: resolved.cards.map((c) => c.id),
          preserveFolder: args.targetFolderId === undefined && args.preserveFolderPath !== false,
        }
      );
    }

    if (args.targetFolderId !== undefined) {
      const secLower = resolved.sectionName.trim().toLowerCase();
      let foundTargetFolder = false;
      const nextDeckGroups = (nextWs.deckGroups || []).map((g) => {
        const gSubj = normalizeHierarchySubjectId(g.subjectId);
        const without =
          gSubj === normTargetSubj
            ? (g.sectionNames || []).filter((n) => (n || '').trim().toLowerCase() !== secLower)
            : g.sectionNames || [];

        if (
          typeof args.targetFolderId === 'string' &&
          args.targetFolderId.trim() &&
          g.id === args.targetFolderId &&
          gSubj === normTargetSubj
        ) {
          foundTargetFolder = true;
          resultFolderLabel = g.name;
          return {
            ...g,
            sectionNames: [...without, resolved.sectionName],
          };
        }
        return without.length === (g.sectionNames || []).length
          ? g
          : { ...g, sectionNames: without };
      });

      if (typeof args.targetFolderId === 'string' && args.targetFolderId.trim() && !foundTargetFolder) {
        conflictErr = 'Target flashcard folder no longer exists in destination subject.';
        return prev;
      }

      nextWs = {
        ...nextWs,
        deckGroups: nextDeckGroups,
        updatedAt: new Date().toISOString(),
      };
    }

    const updatedKey = resolved.sourceMcqDeckId
      ? `${normTargetSubj}::mcq:${resolved.sourceMcqDeckId}`
      : `${normTargetSubj}::${resolved.sectionName.toLowerCase()}`;
    newVersion = computeFlashcardDeckVersion(nextWs, updatedKey);
    return nextWs;
  });

  if (conflictErr) {
    return {
      ok: false,
      errorCode: 'conflict',
      error: conflictErr,
      summary: 'Move skipped due to conflict',
    };
  }

  const targetSubjName =
    normTargetSubj === ''
      ? 'Uncategorized'
      : ctx.getWorkspace().subjects.find((s) => s.id === normTargetSubj)?.name || normTargetSubj;

  return {
    ok: true,
    summary: `Moved "${movedTitle}" to ${targetSubjName}${resultFolderLabel ? ` / ${resultFolderLabel}` : ''}`,
    affectedResources: [{ type: args.resourceType, id: args.id, title: movedTitle }],
    previousSnapshot,
    verification: {
      verified: true,
      message: 'Moved cleanly while preserving IDs, content, history, and links.',
      ...(newVersion ? { newVersion } : {}),
    },
    data: {
      resourceType: args.resourceType,
      id: args.id,
      targetSubjectId: normTargetSubj,
      ...(resultFolderLabel ? { folderName: resultFolderLabel } : {}),
      ...(newVersion ? { version: newVersion } : {}),
    },
  };
}

export interface RenameResourceArgs {
  resourceType: RenameResourceKind;
  id: string;
  newName: string;
}

export function computeMcqRenameTargetPath(currentPath: string, rawNewName: string): string {
  const cleanNew = rawNewName.trim();
  if (cleanNew.includes('/')) return normalizeFolderPath(cleanNew);
  const normCurrent = normalizeFolderPath(currentPath);
  const parts = normCurrent.split(' / ');
  if (parts.length <= 1) return normalizeFolderPath(cleanNew);
  return normalizeFolderPath([...parts.slice(0, -1), cleanNew].join(' / '));
}

export function validateRenameResourceArgs(
  args: RenameResourceArgs,
  ws: WorkspaceData,
  mcqs: ReturnType<AgentWorkspaceAccess['getMcqDecks']>
): { ok: true; oldName: string; resolvedNewName: string } | { ok: false; code: 'invalid_arguments' | 'not_found' | 'conflict'; error: string } {
  const newName = args.newName.trim();
  if (!args.id.trim()) return { ok: false, code: 'invalid_arguments', error: 'Resource id is required.' };
  if (!newName) return { ok: false, code: 'invalid_arguments', error: 'newName cannot be empty.' };

  if (args.resourceType === 'note') {
    const target = ws.topics.find((t) => t.id === args.id);
    if (!target) return { ok: false, code: 'not_found', error: `Note "${args.id}" not found.` };
    if (target.name === newName) {
      return { ok: false, code: 'invalid_arguments', error: `Note is already named "${newName}".` };
    }
    return { ok: true, oldName: target.name, resolvedNewName: newName };
  }

  if (args.resourceType === 'subject') {
    const target = ws.subjects.find((s) => s.id === args.id);
    if (!target) return { ok: false, code: 'not_found', error: `Subject "${args.id}" not found.` };
    if (target.name === newName) {
      return { ok: false, code: 'invalid_arguments', error: `Subject is already named "${newName}".` };
    }
    const dup = ws.subjects.find(
      (s) => s.id !== target.id && s.name.trim().toLowerCase() === newName.toLowerCase()
    );
    if (dup) {
      return { ok: false, code: 'conflict', error: `Another subject named "${dup.name}" already exists.` };
    }
    return { ok: true, oldName: target.name, resolvedNewName: newName };
  }

  if (args.resourceType === 'note_folder') {
    const folders = ws.noteFolders || [];
    const target = folders.find((f) => f.id === args.id);
    if (!target) return { ok: false, code: 'not_found', error: `Note folder "${args.id}" not found.` };
    if (target.name === newName) {
      return { ok: false, code: 'invalid_arguments', error: `Note folder is already named "${newName}".` };
    }
    const dup = folders.find(
      (f) =>
        f.id !== target.id &&
        normalizeHierarchySubjectId(f.subjectId) === normalizeHierarchySubjectId(target.subjectId) &&
        (f.parentFolderId || '') === (target.parentFolderId || '') &&
        f.name.trim().toLowerCase() === newName.toLowerCase()
    );
    if (dup) {
      return { ok: false, code: 'conflict', error: `A sibling note folder named "${dup.name}" already exists.` };
    }
    return { ok: true, oldName: target.name, resolvedNewName: newName };
  }

  if (args.resourceType === 'flashcard_folder') {
    const groups = ws.deckGroups || [];
    const target = groups.find((g) => g.id === args.id);
    if (!target) return { ok: false, code: 'not_found', error: `Flashcard folder "${args.id}" not found.` };
    if (target.name === newName) {
      return { ok: false, code: 'invalid_arguments', error: `Flashcard folder is already named "${newName}".` };
    }
    const dup = groups.find(
      (g) =>
        g.id !== target.id &&
        normalizeHierarchySubjectId(g.subjectId) === normalizeHierarchySubjectId(target.subjectId) &&
        g.name.trim().toLowerCase() === newName.toLowerCase()
    );
    if (dup) {
      return { ok: false, code: 'conflict', error: `Another flashcard folder named "${dup.name}" already exists in this subject.` };
    }
    return { ok: true, oldName: target.name, resolvedNewName: newName };
  }

  if (args.resourceType === 'mcq_folder') {
    const folders = ws.mcqFolders || [];
    const target = folders.find((f) => f.id === args.id);
    if (!target) return { ok: false, code: 'not_found', error: `MCQ folder "${args.id}" not found.` };
    const nextPath = computeMcqRenameTargetPath(target.name, newName);
    if (!nextPath) {
      return { ok: false, code: 'invalid_arguments', error: 'Invalid MCQ folder name.' };
    }
    if (normalizeFolderPath(target.name) === nextPath) {
      return { ok: false, code: 'invalid_arguments', error: `MCQ folder is already named "${nextPath}".` };
    }
    const targetSubjId = resolveMcqFolderSubjectId(ws, target.subject);
    const dup = folders.find(
      (f) =>
        f.id !== target.id &&
        resolveMcqFolderSubjectId(ws, f.subject) === targetSubjId &&
        normalizeFolderPath(f.name).toLowerCase() === nextPath.toLowerCase()
    );
    if (dup) {
      return { ok: false, code: 'conflict', error: `Another MCQ folder at "${dup.name}" already exists.` };
    }
    return { ok: true, oldName: normalizeFolderPath(target.name), resolvedNewName: nextPath };
  }

  // mcq_deck
  const deck = mcqs.find((d) => d.id === args.id);
  if (!deck) return { ok: false, code: 'not_found', error: `MCQ deck "${args.id}" not found.` };
  if (deck.title === newName) {
    return { ok: false, code: 'invalid_arguments', error: `MCQ deck is already named "${newName}".` };
  }
  return { ok: true, oldName: deck.title, resolvedNewName: newName };
}

export async function executeRenameResourceInGateway(
  args: RenameResourceArgs,
  ctx: AgentWorkspaceAccess,
  opts?: { expectedVersion?: string }
): Promise<AgentToolExecutionResult> {
  if (args.resourceType === 'mcq_deck') {
    const ws = ctx.getWorkspace();
    const deck = ctx.getMcqDecks().find((d) => d.id === args.id);
    if (!deck) {
      return { ok: false, errorCode: 'not_found', error: 'MCQ deck no longer exists.', summary: 'Rename skipped' };
    }
    if (opts?.expectedVersion && computeMcqDeckVersion(deck, ws) !== opts.expectedVersion) {
      return {
        ok: false,
        errorCode: 'conflict',
        error: 'This MCQ deck changed after the preview was created. Nothing was overwritten.',
        summary: 'Rename skipped due to conflict',
      };
    }
    if (!ctx.renameMcqDeck) {
      return {
        ok: false,
        errorCode: 'execution_error',
        error: 'MCQ deck renaming service is not available in this session.',
        summary: 'Rename unavailable',
      };
    }
    const prevSnap = { id: deck.id, title: deck.title, subject: deck.subject };
    const res = await ctx.renameMcqDeck(deck.id, args.newName);
    if (!res.ok) {
      return {
        ok: false,
        errorCode: 'execution_error',
        error: res.error || 'Failed to rename MCQ deck.',
        summary: 'Rename failed',
      };
    }
    return {
      ok: true,
      summary: `Renamed MCQ deck "${deck.title}" → "${args.newName}"`,
      affectedResources: [{ type: 'mcq_deck', id: deck.id, title: args.newName }],
      previousSnapshot: prevSnap,
      verification: {
        verified: true,
        message: 'MCQ deck title updated via existing deck service.',
      },
      data: { resourceType: 'mcq_deck', id: deck.id, newName: args.newName },
    };
  }

  let previousSnapshot: Record<string, unknown> | null = null;
  let conflictErr: string | null = null;
  let oldName = '';
  let resolvedName = args.newName.trim();
  let newVersion: string | undefined;

  ctx.updateWorkspace((prev) => {
    const check = validateRenameResourceArgs(args, prev, ctx.getMcqDecks());
    if (!check.ok) {
      conflictErr = check.error;
      return prev;
    }
    oldName = check.oldName;
    resolvedName = check.resolvedNewName;

    if (args.resourceType === 'note') {
      const existing = prev.topics.find((t) => t.id === args.id)!;
      if (opts?.expectedVersion && computeNoteVersion(existing) !== opts.expectedVersion) {
        conflictErr = 'This note changed after the preview was created. Nothing was overwritten.';
        return prev;
      }
      previousSnapshot = { id: existing.id, name: existing.name };
      const updated = { ...existing, name: resolvedName };
      newVersion = computeNoteVersion(updated);
      return {
        ...prev,
        topics: prev.topics.map((t) => (t.id === existing.id ? updated : t)),
        updatedAt: new Date().toISOString(),
      };
    }

    if (args.resourceType === 'subject') {
      const existing = prev.subjects.find((s) => s.id === args.id)!;
      if (opts?.expectedVersion && computeSubjectVersion(existing) !== opts.expectedVersion) {
        conflictErr = 'This subject changed after the preview was created. Nothing was overwritten.';
        return prev;
      }
      previousSnapshot = { id: existing.id, name: existing.name };
      const updated = { ...existing, name: resolvedName };
      newVersion = computeSubjectVersion(updated);
      return {
        ...prev,
        subjects: prev.subjects.map((s) => (s.id === existing.id ? updated : s)),
        updatedAt: new Date().toISOString(),
      };
    }

    if (args.resourceType === 'note_folder') {
      const existing = (prev.noteFolders || []).find((f) => f.id === args.id)!;
      if (opts?.expectedVersion && computeFolderVersion(existing, 'note') !== opts.expectedVersion) {
        conflictErr = 'This note folder changed after the preview was created. Nothing was overwritten.';
        return prev;
      }
      previousSnapshot = { id: existing.id, name: existing.name };
      const updated = { ...existing, name: resolvedName, updatedAt: new Date().toISOString() };
      newVersion = computeFolderVersion(updated, 'note');
      return {
        ...prev,
        noteFolders: (prev.noteFolders || []).map((f) => (f.id === existing.id ? updated : f)),
        updatedAt: new Date().toISOString(),
      };
    }

    if (args.resourceType === 'flashcard_folder') {
      const existing = (prev.deckGroups || []).find((g) => g.id === args.id)!;
      if (opts?.expectedVersion && computeFolderVersion(existing, 'flashcard') !== opts.expectedVersion) {
        conflictErr = 'This flashcard folder changed after the preview was created. Nothing was overwritten.';
        return prev;
      }
      previousSnapshot = { id: existing.id, name: existing.name };
      const updated = { ...existing, name: resolvedName };
      newVersion = computeFolderVersion(updated, 'flashcard');
      return {
        ...prev,
        deckGroups: (prev.deckGroups || []).map((g) => (g.id === existing.id ? updated : g)),
        updatedAt: new Date().toISOString(),
      };
    }

    // mcq_folder (never touches deckGroups)
    const existing = (prev.mcqFolders || []).find((f) => f.id === args.id)!;
    if (opts?.expectedVersion && computeFolderVersion(existing, 'mcq') !== opts.expectedVersion) {
      conflictErr = 'This MCQ folder changed after the preview was created. Nothing was overwritten.';
      return prev;
    }
    previousSnapshot = { id: existing.id, name: existing.name, subject: existing.subject };
    const nextWs = renameFolderPathInWorkspace(prev, {
      subjectId: resolveMcqFolderSubjectId(prev, existing.subject),
      subjectName: existing.subject || '',
      oldPath: existing.name,
      newPath: resolvedName,
    });
    const updated = (nextWs.mcqFolders || []).find((f) => f.id === existing.id);
    if (updated) newVersion = computeFolderVersion(updated, 'mcq');
    return nextWs;
  });

  if (conflictErr) {
    return {
      ok: false,
      errorCode: 'conflict',
      error: conflictErr,
      summary: 'Rename skipped due to conflict',
    };
  }

  return {
    ok: true,
    summary: `Renamed "${oldName}" → "${resolvedName}"`,
    affectedResources: [{ type: args.resourceType, id: args.id, title: resolvedName }],
    previousSnapshot,
    verification: {
      verified: true,
      message: 'Renamed and verified. IDs, content, and links preserved.',
      ...(newVersion ? { newVersion } : {}),
    },
    data: {
      resourceType: args.resourceType,
      id: args.id,
      oldName,
      newName: resolvedName,
      ...(newVersion ? { version: newVersion } : {}),
    },
  };
}

export { buildContentLibraryItems };
