import { normalizeFolderPath } from './folderTreeOps';
import type { McqDeckImportGroup, ParsedQuizCardInput } from './quizMcq';
import type { QuizDeckSummary, WorkspaceData } from '../types';

/**
 * Generates a unique copy name (`Name`, `Name (2)`, `Name (3)`, ...) that does not
 * collide case-insensitively with any name in `usedLowerSet`, and reserves it in the set.
 */
export function makeUniqueCopyName(baseName: string, usedLowerSet: Set<string>): string {
  const clean = String(baseName || '').trim() || 'Untitled';
  const low = clean.toLowerCase();
  if (!usedLowerSet.has(low)) {
    usedLowerSet.add(low);
    return clean;
  }

  const stem = clean.replace(/\s*\(\d+\)$/, '').trim() || clean;
  let counter = 2;
  while (usedLowerSet.has(`${stem} (${counter})`.toLowerCase())) {
    counter += 1;
  }
  const unique = `${stem} (${counter})`;
  usedLowerSet.add(unique.toLowerCase());
  return unique;
}

export interface SubjectImportRegistry {
  getUsedDecksLower: (subjectName: string) => Set<string>;
  getUsedFoldersLower: (subjectName: string) => Set<string>;
}

/**
 * Collects existing deck titles (MCQ decks + Flashcard deck sections) and existing folder paths
 * (plus every ancestor folder segment) per subject so imports never merge or overwrite.
 */
export function buildSubjectImportRegistry(
  workspace: WorkspaceData,
  mcqDecks: QuizDeckSummary[]
): SubjectImportRegistry {
  const decksBySubj = new Map<string, Set<string>>();
  const foldersBySubj = new Map<string, Set<string>>();

  const getDeckSet = (subjName: string): Set<string> => {
    const key = (subjName || 'General').trim().toLowerCase() || 'general';
    let set = decksBySubj.get(key);
    if (!set) {
      set = new Set<string>();
      decksBySubj.set(key, set);
    }
    return set;
  };

  const getFolderSet = (subjName: string): Set<string> => {
    const key = (subjName || 'General').trim().toLowerCase() || 'general';
    let set = foldersBySubj.get(key);
    if (!set) {
      set = new Set<string>();
      foldersBySubj.set(key, set);
    }
    return set;
  };

  const subjNameById = new Map<string, string>();
  for (const s of workspace.subjects || []) {
    subjNameById.set(s.id, (s.name || 'General').trim() || 'General');
  }

  for (const d of mcqDecks || []) {
    const cleanTitle = (d.title || '').trim();
    if (!cleanTitle) continue;
    getDeckSet(d.subject || 'General').add(cleanTitle.toLowerCase());
  }

  for (const fc of workspace.flashcards || []) {
    const subjName = subjNameById.get(fc.subjectId) || 'General';
    const secName = (fc.sectionName || 'Core Deck').trim() || 'Core Deck';
    getDeckSet(subjName).add(secName.toLowerCase());
  }

  const recordFolderAndPrefixes = (subjName: string, rawPath: string) => {
    const norm = normalizeFolderPath(rawPath);
    if (!norm) return;
    const set = getFolderSet(subjName);
    const parts = norm.split(' / ').filter(Boolean);
    for (let i = 1; i <= parts.length; i++) {
      set.add(parts.slice(0, i).join(' / ').toLowerCase());
    }
  };

  for (const g of workspace.deckGroups || []) {
    const subjName = subjNameById.get(g.subjectId) || 'General';
    recordFolderAndPrefixes(subjName, g.name || '');
  }

  for (const f of workspace.mcqFolders || []) {
    recordFolderAndPrefixes(f.subject || 'General', f.name || '');
  }

  return {
    getUsedDecksLower: getDeckSet,
    getUsedFoldersLower: getFolderSet,
  };
}

/**
 * Creates a batch-scoped folder path resolver for one import action:
 * - If a folder path (or its root folder) already exists in that subject before this import,
 *   assigns a fresh non-colliding name (`Folder (2)`) so a brand-new folder is created.
 * - Sub-decks inside the SAME import batch that share that folder are grouped cleanly into the
 *   same newly created folder (`Folder (2) / Sub`).
 */
export function createBatchFolderResolver(registry: SubjectImportRegistry) {
  const rootRemapBySubj = new Map<string, Map<string, string>>();
  const fullRemapBySubj = new Map<string, Map<string, string>>();

  return (rawSubject: string, rawFolderPath: string, preserveExisting = false): string => {
    const cleanSubj = (rawSubject || 'General').trim() || 'General';
    const subjKey = cleanSubj.toLowerCase();
    const normPath = normalizeFolderPath(rawFolderPath);
    if (!normPath) return '';
    if (preserveExisting) return normPath;

    let rootMap = rootRemapBySubj.get(subjKey);
    if (!rootMap) {
      rootMap = new Map<string, string>();
      rootRemapBySubj.set(subjKey, rootMap);
    }
    let fullMap = fullRemapBySubj.get(subjKey);
    if (!fullMap) {
      fullMap = new Map<string, string>();
      fullRemapBySubj.set(subjKey, fullMap);
    }

    const fullKey = normPath.toLowerCase();
    const cachedFull = fullMap.get(fullKey);
    if (cachedFull) return cachedFull;

    const usedFolders = registry.getUsedFoldersLower(cleanSubj);
    const parts = normPath.split(' / ').filter(Boolean);
    const rootLower = parts[0].toLowerCase();

    let resolvedRoot = rootMap.get(rootLower);
    if (!resolvedRoot) {
      resolvedRoot = makeUniqueCopyName(parts[0], usedFolders);
      rootMap.set(rootLower, resolvedRoot);
    }

    const remappedParts = [resolvedRoot, ...parts.slice(1)];
    for (let i = 1; i < remappedParts.length; i++) {
      const parentPrefix = remappedParts.slice(0, i).join(' / ');
      const candidate = `${parentPrefix} / ${remappedParts[i]}`;
      if (usedFolders.has(candidate.toLowerCase())) {
        const stem = remappedParts[i].replace(/\s*\(\d+\)$/, '').trim() || remappedParts[i];
        let counter = 2;
        while (usedFolders.has(`${parentPrefix} / ${stem} (${counter})`.toLowerCase())) {
          counter += 1;
        }
        remappedParts[i] = `${stem} (${counter})`;
      }
      usedFolders.add(remappedParts.slice(0, i + 1).join(' / ').toLowerCase());
    }

    const finalPath = remappedParts.join(' / ');
    fullMap.set(fullKey, finalPath);
    return finalPath;
  };
}

/**
 * Ensures every imported MCQ/quiz deck group creates new folders on name collision and
 * gets a unique non-merging deck title (updating card `section` fields to match).
 */
export function resolveNonMergingMcqImportGroups(params: {
  groups: McqDeckImportGroup[];
  workspace: WorkspaceData;
  mcqDecks: QuizDeckSummary[];
  preserveExplicitFolder?: boolean;
}): McqDeckImportGroup[] {
  const registry = buildSubjectImportRegistry(params.workspace, params.mcqDecks);
  const resolveFolder = createBatchFolderResolver(registry);

  return params.groups.map((grp) => {
    const cleanSubj = (grp.subject || 'General').trim() || 'General';
    const nextFolder = grp.folder
      ? resolveFolder(cleanSubj, grp.folder, Boolean(params.preserveExplicitFolder))
      : '';
    const usedDecks = registry.getUsedDecksLower(cleanSubj);
    const uniqueTitle = makeUniqueCopyName(grp.title || 'Imported Quiz', usedDecks);

    const nextCards: ParsedQuizCardInput[] = grp.cards.map((c) => ({
      ...c,
      section: uniqueTitle,
      ...(c.deck ? { deck: uniqueTitle } : {}),
      ...(nextFolder ? { folder: nextFolder, subfolder: '' } : {}),
    }));

    return {
      subject: cleanSubj,
      folder: nextFolder,
      title: uniqueTitle,
      cards: nextCards,
    };
  });
}

/**
 * Ensures plain flashcard imports create new folders if the folder name already exists
 * and never merge cards into an already-existing deck (`sectionName`).
 */
export function resolveNonMergingFlashcardImportBatch<
  T extends { subject?: string; folder?: string; sectionName: string }
>(params: {
  cards: T[];
  defaultSubject: string;
  manualFolder?: string;
  preserveExplicitFolder?: boolean;
  workspace: WorkspaceData;
  mcqDecks: QuizDeckSummary[];
}): T[] {
  const registry = buildSubjectImportRegistry(params.workspace, params.mcqDecks);
  const resolveFolder = createBatchFolderResolver(registry);
  const deckTitleMapBySubj = new Map<string, Map<string, string>>();

  return params.cards.map((c) => {
    const cleanSubj = (c.subject || params.defaultSubject || 'General').trim() || 'General';
    const subjKey = cleanSubj.toLowerCase();

    const rawFolder = normalizeFolderPath(c.folder || params.manualFolder || '');
    const resolvedFolder = rawFolder
      ? resolveFolder(cleanSubj, rawFolder, Boolean(params.preserveExplicitFolder))
      : '';

    let deckMap = deckTitleMapBySubj.get(subjKey);
    if (!deckMap) {
      deckMap = new Map<string, string>();
      deckTitleMapBySubj.set(subjKey, deckMap);
    }

    const rawDeck = (c.sectionName || 'Core Deck').trim() || 'Core Deck';
    const batchDeckKey = `${resolvedFolder.toLowerCase()}:::${rawDeck.toLowerCase()}`;
    let resolvedDeck = deckMap.get(batchDeckKey);
    if (!resolvedDeck) {
      resolvedDeck = makeUniqueCopyName(rawDeck, registry.getUsedDecksLower(cleanSubj));
      deckMap.set(batchDeckKey, resolvedDeck);
    }

    return {
      ...c,
      subject: cleanSubj,
      folder: resolvedFolder,
      sectionName: resolvedDeck,
    };
  });
}
