import { DeckGroup, McqFolderGroup, WorkspaceData } from '../types';

export function normalizeFolderPath(raw: string): string {
  return raw
    .split(/\s*\/\s*/)
    .map((s) => s.trim())
    .filter(Boolean)
    .join(' / ');
}

export function isSameOrDescendantPath(candidatePath: string, ancestorPath: string): boolean {
  const c = normalizeFolderPath(candidatePath).toLowerCase();
  const a = normalizeFolderPath(ancestorPath).toLowerCase();
  if (!c || !a) return false;
  return c === a || c.startsWith(`${a} / `);
}

function makeFolderId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

/**
 * Renames a folder (or parent folder path) across both deckGroups and mcqFolders,
 * cascading cleanly to any nested subfolder paths under `oldPath / ...`.
 */
export function renameFolderPathInWorkspace(
  ws: WorkspaceData,
  params: {
    subjectId: string;
    subjectName: string;
    oldPath: string;
    newPath: string;
  }
): WorkspaceData {
  const oldNorm = normalizeFolderPath(params.oldPath);
  const newNorm = normalizeFolderPath(params.newPath);
  if (!oldNorm || !newNorm || oldNorm.toLowerCase() === newNorm.toLowerCase()) {
    return ws;
  }

  const oldLower = oldNorm.toLowerCase();
  const oldPrefixLower = `${oldLower} / `;
  const subjLower = params.subjectName.trim().toLowerCase();

  const rewritePath = (name: string): string | null => {
    const norm = normalizeFolderPath(name);
    const normLower = norm.toLowerCase();
    if (normLower === oldLower) return newNorm;
    if (normLower.startsWith(oldPrefixLower)) {
      const rest = norm.slice(oldNorm.length + 3);
      return rest ? `${newNorm} / ${rest}` : newNorm;
    }
    return null;
  };

  // Deduplicate/merge if renaming collides with an existing folder path
  const rawDeckGroups = (ws.deckGroups || []).map((g) => {
    if (g.subjectId !== params.subjectId) return g;
    const rewritten = rewritePath(g.name);
    return rewritten ? { ...g, name: rewritten } : g;
  });

  const mergedDeckGroups: DeckGroup[] = [];
  const fcByKey = new Map<string, DeckGroup>();
  for (const g of rawDeckGroups) {
    const key = `${g.subjectId}::${normalizeFolderPath(g.name).toLowerCase()}`;
    const existing = fcByKey.get(key);
    if (existing) {
      existing.sectionNames = Array.from(new Set([...existing.sectionNames, ...g.sectionNames]));
      existing.linkedTopicIds = Array.from(
        new Set([...(existing.linkedTopicIds || []), ...(g.linkedTopicIds || [])])
      );
    } else {
      const copy = { ...g };
      fcByKey.set(key, copy);
      mergedDeckGroups.push(copy);
    }
  }

  const rawMcqFolders = (ws.mcqFolders || []).map((f) => {
    const fSubj = ((f.subject || 'General').trim() || 'General').toLowerCase();
    if (fSubj !== subjLower) return f;
    const rewritten = rewritePath(f.name);
    return rewritten ? { ...f, name: rewritten } : f;
  });

  const mergedMcqFolders: McqFolderGroup[] = [];
  const mcqByKey = new Map<string, McqFolderGroup>();
  for (const f of rawMcqFolders) {
    const fSubj = ((f.subject || 'General').trim() || 'General').toLowerCase();
    const key = `${fSubj}::${normalizeFolderPath(f.name).toLowerCase()}`;
    const existing = mcqByKey.get(key);
    if (existing) {
      existing.deckIds = Array.from(new Set([...(existing.deckIds || []), ...(f.deckIds || [])]));
    } else {
      const copy = { ...f };
      mcqByKey.set(key, copy);
      mergedMcqFolders.push(copy);
    }
  }

  return {
    ...ws,
    deckGroups: mergedDeckGroups,
    mcqFolders: mergedMcqFolders,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Nests a folder (and any of its subfolders) inside `targetParentPath`, or moves it
 * to top-level when `targetParentPath` is null. Prevents circular nesting.
 */
export function nestFolderIntoTargetPath(
  ws: WorkspaceData,
  params: {
    subjectId: string;
    subjectName: string;
    sourcePath: string;
    targetParentPath: string | null;
  }
): WorkspaceData {
  const srcNorm = normalizeFolderPath(params.sourcePath);
  if (!srcNorm) return ws;

  const targetNorm = params.targetParentPath ? normalizeFolderPath(params.targetParentPath) : null;
  if (targetNorm && isSameOrDescendantPath(targetNorm, srcNorm)) {
    return ws;
  }

  const parts = srcNorm.split(' / ');
  const leaf = parts[parts.length - 1] || srcNorm;
  const nextPath = targetNorm ? `${targetNorm} / ${leaf}` : leaf;
  if (nextPath.toLowerCase() === srcNorm.toLowerCase()) {
    return ws;
  }

  return renameFolderPathInWorkspace(ws, {
    subjectId: params.subjectId,
    subjectName: params.subjectName,
    oldPath: srcNorm,
    newPath: nextPath,
  });
}

/**
 * Assigns a unified deck entry to an existing folder ID, a tree folder path (creating the
 * folder record cleanly if dropping onto an intermediate parent container), or unfoldered (null).
 */
export function assignDeckInWorkspaceFolders(
  ws: WorkspaceData,
  params: {
    entryTitle: string;
    entrySubjectId: string;
    entryMcqId?: string;
    destSubjectId: string;
    destSubjectName: string;
    targetFolderId: string | null;
    targetFolderPath?: string | null;
  }
): WorkspaceData {
  const sameSubject = params.entrySubjectId === params.destSubjectId;
  const titleLower = params.entryTitle.trim().toLowerCase();
  const destSubjLower = params.destSubjectName.trim().toLowerCase();
  const normalizedTargetPath = params.targetFolderPath
    ? normalizeFolderPath(params.targetFolderPath)
    : null;

  const nextCards = sameSubject
    ? ws.flashcards
    : ws.flashcards.map((c) => {
        if (
          c.subjectId === params.entrySubjectId &&
          ((c.sectionName || 'Core Deck').trim() || 'Core Deck').toLowerCase() === titleLower
        ) {
          return { ...c, subjectId: params.destSubjectId };
        }
        return c;
      });

  let matchedDeckGroup = false;
  const nextDeckGroups = (ws.deckGroups || []).map((g) => {
    const without = g.sectionNames.filter((n) => n.trim().toLowerCase() !== titleLower);
    const isIdMatch = Boolean(
      params.targetFolderId && g.id === params.targetFolderId && g.subjectId === params.destSubjectId
    );
    const isPathMatch = Boolean(
      normalizedTargetPath &&
        g.subjectId === params.destSubjectId &&
        normalizeFolderPath(g.name).toLowerCase() === normalizedTargetPath.toLowerCase()
    );
    if (isIdMatch || isPathMatch) {
      matchedDeckGroup = true;
      return { ...g, sectionNames: [...without, params.entryTitle] };
    }
    if (g.subjectId === params.entrySubjectId || g.subjectId === params.destSubjectId) {
      return { ...g, sectionNames: without };
    }
    return g;
  });

  if (!matchedDeckGroup && (params.targetFolderId || normalizedTargetPath)) {
    const refMcqFolder = params.targetFolderId
      ? (ws.mcqFolders || []).find((f) => f.id === params.targetFolderId)
      : undefined;
    const folderName =
      normalizedTargetPath || (refMcqFolder ? normalizeFolderPath(refMcqFolder.name) : '');
    if (folderName) {
      nextDeckGroups.push({
        id: makeFolderId('grp'),
        name: folderName,
        subjectId: params.destSubjectId,
        sectionNames: [params.entryTitle],
        createdAt: new Date().toISOString(),
      });
    }
  }

  let matchedMcqFolder = false;
  const nextMcqFolders = params.entryMcqId
    ? (ws.mcqFolders || []).map((f) => {
        const fSubj = ((f.subject || 'General').trim() || 'General').toLowerCase();
        const without = (f.deckIds || []).filter((id) => id !== params.entryMcqId);
        const isIdMatch = Boolean(params.targetFolderId && f.id === params.targetFolderId);
        const isPathMatch = Boolean(
          normalizedTargetPath &&
            fSubj === destSubjLower &&
            normalizeFolderPath(f.name).toLowerCase() === normalizedTargetPath.toLowerCase()
        );
        if (isIdMatch || isPathMatch) {
          matchedMcqFolder = true;
          return { ...f, deckIds: [...without, params.entryMcqId!] };
        }
        return { ...f, deckIds: without };
      })
    : ws.mcqFolders;

  if (params.entryMcqId && !matchedMcqFolder && (normalizedTargetPath || params.targetFolderId) && nextMcqFolders) {
    const refDeckGroup = params.targetFolderId
      ? (ws.deckGroups || []).find((g) => g.id === params.targetFolderId)
      : undefined;
    const mcqFolderName =
      normalizedTargetPath || (refDeckGroup ? normalizeFolderPath(refDeckGroup.name) : '');
    if (mcqFolderName) {
      nextMcqFolders.push({
        id: makeFolderId('mfol'),
        name: mcqFolderName,
        subject: params.destSubjectName,
        deckIds: [params.entryMcqId],
        createdAt: new Date().toISOString(),
      });
    }
  }

  return {
    ...ws,
    flashcards: nextCards,
    deckGroups: nextDeckGroups,
    mcqFolders: nextMcqFolders,
    updatedAt: new Date().toISOString(),
  };
}
