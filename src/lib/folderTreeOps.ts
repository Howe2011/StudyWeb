import { McqFolderGroup, WorkspaceData } from '../types';

function normalizeMcqSubjectKey(raw?: string | null): string {
  const clean = (raw || '').trim().toLowerCase();
  if (!clean || clean === 'uncategorized') return '';
  return clean;
}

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

function mergeTitlesCaseInsensitive(a: string[] = [], b: string[] = []): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of [...a, ...b]) {
    const clean = (raw || '').trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

/**
 * Groups decks strictly by `McqFolderGroup` (never reading Flashcards `deckGroups`).
 * Pass 1 matches explicit `deckIds` so MCQ decks always honor their exact folder;
 * Pass 2 matches remaining items by `deckTitles` (case-insensitive) for flashcard-only
 * or newly migrated legacy decks.
 */
export function partitionDecksByMcqFolders<T>(
  subjectFolders: McqFolderGroup[],
  items: T[],
  getMeta: (item: T) => { key: string; title: string; mcqId?: string }
): {
  bundles: Array<{ folder: McqFolderGroup; decks: T[] }>;
  unfoldered: T[];
} {
  const metas = items.map((item) => ({ item, ...getMeta(item) }));
  const assignedKeys = new Set<string>();
  const buckets = subjectFolders.map(() => [] as T[]);

  // Pass 1: explicit MCQ deck ID match
  subjectFolders.forEach((folder, idx) => {
    const idSet = new Set(folder.deckIds || []);
    if (idSet.size === 0) return;
    for (const m of metas) {
      if (assignedKeys.has(m.key)) continue;
      if (m.mcqId && idSet.has(m.mcqId)) {
        assignedKeys.add(m.key);
        buckets[idx].push(m.item);
      }
    }
  });

  // Pass 2: title match for flashcard-only or legacy migrated decks
  subjectFolders.forEach((folder, idx) => {
    const titleSet = new Set(
      (folder.deckTitles || []).map((t) => (t || '').trim().toLowerCase()).filter(Boolean)
    );
    if (titleSet.size === 0) return;
    for (const m of metas) {
      if (assignedKeys.has(m.key)) continue;
      if (titleSet.has(m.title.trim().toLowerCase())) {
        assignedKeys.add(m.key);
        buckets[idx].push(m.item);
      }
    }
  });

  const bundles = subjectFolders.map((folder, idx) => ({ folder, decks: buckets[idx] }));
  const unfoldered = metas.filter((m) => !assignedKeys.has(m.key)).map((m) => m.item);
  return { bundles, unfoldered };
}

/**
 * Renames an MCQ/Practice folder (or parent folder path) in `mcqFolders` only,
 * cascading cleanly to nested subfolder paths under `oldPath / ...`.
 * Flashcard `deckGroups` are intentionally left untouched.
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
  const subjLower = normalizeMcqSubjectKey(params.subjectName);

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

  let changed = false;
  const rawMcqFolders = (ws.mcqFolders || []).map((f) => {
    const fSubj = normalizeMcqSubjectKey(f.subject);
    if (fSubj !== subjLower) return f;
    const rewritten = rewritePath(f.name);
    if (!rewritten) return f;
    changed = true;
    return { ...f, name: rewritten };
  });

  if (!changed) return ws;

  // Deduplicate/merge if renaming collides with an existing folder path
  const mergedMcqFolders: McqFolderGroup[] = [];
  const mcqByKey = new Map<string, McqFolderGroup>();
  for (const f of rawMcqFolders) {
    const fSubj = normalizeMcqSubjectKey(f.subject);
    const key = `${fSubj}::${normalizeFolderPath(f.name).toLowerCase()}`;
    const existing = mcqByKey.get(key);
    if (existing) {
      existing.deckIds = Array.from(new Set([...(existing.deckIds || []), ...(f.deckIds || [])]));
      const mergedTitles = mergeTitlesCaseInsensitive(existing.deckTitles, f.deckTitles);
      existing.deckTitles = mergedTitles.length > 0 ? mergedTitles : undefined;
    } else {
      const copy: McqFolderGroup = {
        ...f,
        deckIds: [...(f.deckIds || [])],
        ...(f.deckTitles && f.deckTitles.length > 0 ? { deckTitles: [...f.deckTitles] } : {}),
      };
      mcqByKey.set(key, copy);
      mergedMcqFolders.push(copy);
    }
  }

  return {
    ...ws,
    mcqFolders: mergedMcqFolders,
    mcqFoldersInitialized: true,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Nests an MCQ/Practice folder (and any of its subfolders) inside `targetParentPath`,
 * or moves it to top-level when `targetParentPath` is null. Prevents circular nesting.
 * Flashcard `deckGroups` are intentionally left untouched.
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
 * Assigns a deck inside `mcqFolders` only (creating the folder record cleanly when
 * dropping onto an intermediate parent path), or moves it to unfoldered (null).
 * Flashcard `deckGroups` are never modified when organizing folders; cross-subject moves
 * of an MCQ deck leave any same-named flashcard deck untouched.
 */
export function assignDeckInWorkspaceFolders(
  ws: WorkspaceData,
  params: {
    entryTitle: string;
    entrySubjectId: string;
    entrySubjectName?: string;
    entryMcqId?: string;
    destSubjectId: string;
    destSubjectName: string;
    targetFolderId: string | null;
    targetFolderPath?: string | null;
  }
): WorkspaceData {
  const sameSubject = params.entrySubjectId === params.destSubjectId;
  const cleanTitle = params.entryTitle.trim();
  const titleLower = cleanTitle.toLowerCase();
  const rawDestSubj = (params.destSubjectName || '').trim();
  const destSubjClean =
    rawDestSubj.toLowerCase() === 'uncategorized' ? '' : rawDestSubj;
  const destSubjLower = normalizeMcqSubjectKey(destSubjClean);
  const entrySubjName =
    params.entrySubjectName ??
    ws.subjects.find((s) => s.id === params.entrySubjectId)?.name ??
    '';
  const entrySubjLower = normalizeMcqSubjectKey(entrySubjName);
  const normalizedTargetPath = params.targetFolderPath
    ? normalizeFolderPath(params.targetFolderPath)
    : null;

  // Only move flashcards across subjects when this entry is flashcard-only (no MCQ deck).
  // Once created, MCQ decks and flashcard decks are organized independently.
  const moveFlashcardOnlyCrossSubject = !sameSubject && !params.entryMcqId;
  const nextCards = moveFlashcardOnlyCrossSubject
    ? ws.flashcards.map((c) => {
        if (
          c.subjectId === params.entrySubjectId &&
          ((c.sectionName || 'Core Deck').trim() || 'Core Deck').toLowerCase() === titleLower
        ) {
          return { ...c, subjectId: params.destSubjectId };
        }
        return c;
      })
    : ws.flashcards;

  // If a flashcard-only deck changed subjects, drop its stale title from the old subject's deckGroups.
  const nextDeckGroups = moveFlashcardOnlyCrossSubject
    ? (ws.deckGroups || []).map((g) => {
        if (g.subjectId !== params.entrySubjectId) return g;
        const without = g.sectionNames.filter((n) => (n || '').trim().toLowerCase() !== titleLower);
        return without.length === g.sectionNames.length ? g : { ...g, sectionNames: without };
      })
    : ws.deckGroups;

  let matchedMcqFolder = false;
  const nextMcqFolders = (ws.mcqFolders || []).map((f) => {
    const fSubj = normalizeMcqSubjectKey(f.subject);
    const withoutIds = params.entryMcqId
      ? (f.deckIds || []).filter((id) => id !== params.entryMcqId)
      : [...(f.deckIds || [])];
    const shouldStripTitle = fSubj === entrySubjLower || fSubj === destSubjLower;
    const withoutTitles = shouldStripTitle
      ? (f.deckTitles || []).filter((t) => (t || '').trim().toLowerCase() !== titleLower)
      : [...(f.deckTitles || [])];

    const isIdMatch = Boolean(
      params.targetFolderId && f.id === params.targetFolderId && fSubj === destSubjLower
    );
    const isPathMatch = Boolean(
      normalizedTargetPath &&
        fSubj === destSubjLower &&
        normalizeFolderPath(f.name).toLowerCase() === normalizedTargetPath.toLowerCase()
    );

    if (isIdMatch || isPathMatch) {
      matchedMcqFolder = true;
      const nextIds = params.entryMcqId ? [...withoutIds, params.entryMcqId] : withoutIds;
      const nextTitles =
        !params.entryMcqId && cleanTitle ? [...withoutTitles, cleanTitle] : withoutTitles;
      return {
        ...f,
        deckIds: nextIds,
        ...(nextTitles.length > 0 ? { deckTitles: nextTitles } : { deckTitles: undefined }),
      };
    }

    const idsChanged = withoutIds.length !== (f.deckIds || []).length;
    const titlesChanged = withoutTitles.length !== (f.deckTitles || []).length;
    if (!idsChanged && !titlesChanged) return f;
    return {
      ...f,
      deckIds: withoutIds,
      ...(withoutTitles.length > 0 ? { deckTitles: withoutTitles } : { deckTitles: undefined }),
    };
  });

  if (!matchedMcqFolder && normalizedTargetPath) {
    nextMcqFolders.push({
      id: makeFolderId('mfol'),
      name: normalizedTargetPath,
      subject: destSubjClean,
      deckIds: params.entryMcqId ? [params.entryMcqId] : [],
      ...(!params.entryMcqId && cleanTitle ? { deckTitles: [cleanTitle] } : {}),
      createdAt: new Date().toISOString(),
    });
  }

  return {
    ...ws,
    flashcards: nextCards,
    ...(nextDeckGroups !== ws.deckGroups ? { deckGroups: nextDeckGroups } : {}),
    mcqFolders: nextMcqFolders,
    mcqFoldersInitialized: true,
    updatedAt: new Date().toISOString(),
  };
}
