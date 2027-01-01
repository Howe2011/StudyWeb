import {
  NoteBlockV2,
  NoteFolder,
  StructuredNoteData,
  StudySubject,
  StudyTopic,
  WorkspaceData,
} from '../types';
import { extractPlainTextFromNote } from './noteSchema';

export type ExplorerDropPosition = 'before' | 'after' | 'inside';

export interface NotesExplorerMemoryEntry {
  kind: 'folder' | 'note';
  id: string | null; // null = subject root folder
}

export interface NotesExplorerPrefs {
  lastSubjectId?: string;
  lastBySubject: Record<string, NotesExplorerMemoryEntry>;
  expandedFolderIds?: string[];
}

const EXPLORER_PREFS_KEY = 'studyweb_notes_explorer_v1';

export function makeFolderId(): string {
  return `nf_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export function loadNotesExplorerPrefs(uid?: string | null): NotesExplorerPrefs {
  try {
    const key = uid ? `${EXPLORER_PREFS_KEY}:${uid}` : EXPLORER_PREFS_KEY;
    const raw = localStorage.getItem(key);
    if (!raw) return { lastBySubject: {} };
    const parsed = JSON.parse(raw) as Partial<NotesExplorerPrefs>;
    return {
      lastSubjectId: typeof parsed.lastSubjectId === 'string' ? parsed.lastSubjectId : undefined,
      lastBySubject:
        parsed.lastBySubject && typeof parsed.lastBySubject === 'object'
          ? parsed.lastBySubject
          : {},
      expandedFolderIds: Array.isArray(parsed.expandedFolderIds)
        ? parsed.expandedFolderIds.map(String).filter(Boolean)
        : undefined,
    };
  } catch {
    return { lastBySubject: {} };
  }
}

export function saveNotesExplorerPrefs(prefs: NotesExplorerPrefs, uid?: string | null): void {
  try {
    const key = uid ? `${EXPLORER_PREFS_KEY}:${uid}` : EXPLORER_PREFS_KEY;
    localStorage.setItem(key, JSON.stringify(prefs));
  } catch {
    // ignore quota errors
  }
}

/**
 * Strips HTML tags, entities, and whitespace to detect genuinely empty editor markup
 * such as `<p><br></p>`, `<div>&nbsp;</div>`, etc.
 */
function stripInvisible(text: string): string {
  return text.replace(/\u00A0|\u200B|\u200C|\u200D|\uFEFF/g, '').trim();
}

function isPlaceholderCoreConceptsHeading(text: unknown): boolean {
  if (typeof text !== 'string') return false;
  const cleaned = stripInvisible(text).toLowerCase();
  return cleaned === '' || cleaned === 'core concepts';
}

function hasMeaningfulHtml(html?: string): boolean {
  if (!html || typeof html !== 'string') return false;
  if (/<(?:img|svg|video|audio|iframe|object|embed)\b/i.test(html)) {
    return true;
  }
  const stripped = stripInvisible(
    html
      .replace(/<style[\s\S]*?<\/style>/gi, '')
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/&nbsp;|&#160;|&#xA0;/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
  );
  return stripped.length > 0 && stripped.toLowerCase() !== 'core concepts';
}

function isBlockMeaningful(blk: NoteBlockV2 | null | undefined): boolean {
  if (!blk || typeof blk !== 'object') return false;
  switch (blk.type) {
    case 'heading':
      return !isPlaceholderCoreConceptsHeading(blk.text);
    case 'paragraph':
    case 'bullet':
    case 'numbered':
    case 'checklist':
      return Boolean(typeof blk.text === 'string' && stripInvisible(blk.text));
    case 'callout':
      return Boolean(
        (blk.title && stripInvisible(blk.title)) ||
          (blk.body && stripInvisible(blk.body))
      );
    case 'collapsible':
      return Boolean(
        (blk.title &&
          stripInvisible(blk.title) &&
          stripInvisible(blk.title).toLowerCase() !== 'toggle section') ||
          (blk.body && stripInvisible(blk.body))
      );
    case 'code':
      return Boolean(blk.code && blk.code.trim());
    case 'math':
      return Boolean(blk.latex && blk.latex.trim());
    case 'image':
      return Boolean(blk.src && blk.src.trim());
    case 'link':
      return Boolean((blk.url && blk.url.trim()) || (blk.label && blk.label.trim()));
    case 'flow':
      return Array.isArray(blk.steps) && blk.steps.some((s) => typeof s === 'string' && s.trim().length > 0);
    case 'table':
      return (
        (Array.isArray(blk.rows) &&
          blk.rows.some((r) => Array.isArray(r) && r.some((c) => typeof c === 'string' && c.trim().length > 0))) ||
        (Array.isArray(blk.headers) &&
          blk.headers.some((h) => {
            const t = typeof h === 'string' ? h.trim() : '';
            return t.length > 0 && !/^column\s+\d+$/i.test(t);
          }))
      );
    case 'divider':
      return false;
    default:
      return false;
  }
}

/**
 * Thorough check across BOTH v1 structured/HTML fields and v2 blocks.
 * Treats whitespace-only strings and empty editor markup (`<p><br></p>`, `&nbsp;`) as blank.
 * Preserves images, tables, equations, code, callouts, links, flowcharts, attachments, and key terms.
 */
export function isNoteGenuinelyBlank(note: StructuredNoteData | null | undefined): boolean {
  if (!note || typeof note !== 'object') return true;

  if (Array.isArray(note.blocks) && note.blocks.some(isBlockMeaningful)) {
    return false;
  }
  if (hasMeaningfulHtml(note.originalHtml) || hasMeaningfulHtml(note.legacyHtml)) {
    return false;
  }
  if (typeof note.summary === 'string' && note.summary.replace(/\u200B|\uFEFF/g, '').trim()) {
    return false;
  }
  if (typeof note.examTip === 'string' && note.examTip.replace(/\u200B|\uFEFF/g, '').trim()) {
    return false;
  }
  if (typeof note.workedExample === 'string' && note.workedExample.replace(/\u200B|\uFEFF/g, '').trim()) {
    return false;
  }
  if (
    Array.isArray(note.keyTerms) &&
    note.keyTerms.some(
      (k) =>
        k &&
        ((typeof k.term === 'string' && k.term.trim()) ||
          (typeof k.definition === 'string' && k.definition.trim()))
    )
  ) {
    return false;
  }
  if (Array.isArray(note.sections)) {
    for (const sec of note.sections) {
      if (!sec) continue;
      if (
        Array.isArray(sec.points) &&
        sec.points.some((p) => {
          if (typeof p !== 'string') return false;
          const clean = p.replace(/\u200B|\uFEFF/g, '').trim();
          if (!clean) return false;
          // Preserve encoded media/attachments/tables/math/code/callouts/links
          if (/^@(?:img|image|math|code|callout|link|collapsible|flow|table)/i.test(clean)) return true;
          return hasMeaningfulHtml(clean) || clean.replace(/<[^>]+>/g, '').trim().length > 0;
        })
      ) {
        return false;
      }
      if (note.sections.length > 1 && !isPlaceholderCoreConceptsHeading(sec.heading)) {
        return false;
      }
    }
  }

  return true;
}

export function sanitizeNoteFolders(
  folders: NoteFolder[],
  validSubjectIds?: Set<string>
): NoteFolder[] {
  const seen = new Set<string>();
  const deduped: NoteFolder[] = [];
  for (const raw of folders) {
    if (!raw || typeof raw !== 'object' || !raw.id) continue;
    const cleanSubjId = typeof raw.subjectId === 'string' ? raw.subjectId.trim() : '';
    if (
      validSubjectIds &&
      validSubjectIds.size > 0 &&
      cleanSubjId !== '' &&
      !validSubjectIds.has(cleanSubjId)
    ) {
      continue;
    }
    if (seen.has(raw.id)) continue;
    seen.add(raw.id);
    deduped.push({
      ...raw,
      subjectId: cleanSubjId,
      name: String(raw.name || 'Untitled folder').trim() || 'Untitled folder',
      parentFolderId:
        typeof raw.parentFolderId === 'string' && raw.parentFolderId.trim()
          ? raw.parentFolderId.trim()
          : undefined,
    });
  }

  const byId = new Map(deduped.map((f) => [f.id, f]));
  return deduped.map((f) => {
    const pid = f.parentFolderId;
    if (!pid || pid === f.id) {
      if (f.parentFolderId !== undefined) {
        const { parentFolderId: _drop, ...rest } = f;
        return rest;
      }
      return f;
    }
    const parent = byId.get(pid);
    if (!parent || parent.subjectId !== f.subjectId) {
      const { parentFolderId: _drop, ...rest } = f;
      return rest;
    }
    // Cycle detection
    const visited = new Set<string>([f.id]);
    let cur: NoteFolder | undefined = parent;
    while (cur) {
      if (visited.has(cur.id)) {
        const { parentFolderId: _drop, ...rest } = f;
        return rest;
      }
      visited.add(cur.id);
      cur = cur.parentFolderId ? byId.get(cur.parentFolderId) : undefined;
    }
    return f;
  });
}

/**
 * Safe, idempotent migration converting legacy note-parent hierarchies (`noteParentTopicId`)
 * into real separate `NoteFolder` containers so notes are always documents and folders are
 * always separate containers. Never deletes any note or its content.
 */
export function migrateLegacyHierarchyToFolders(
  topics: StudyTopic[],
  existingFolders: NoteFolder[] = []
): { folders: NoteFolder[]; topics: StudyTopic[]; changed: boolean } {
  let changed = false;
  const folders = sanitizeNoteFolders(existingFolders);
  const folderById = new Map(folders.map((f) => [f.id, f]));
  const topicById = new Map(topics.map((t) => [t.id, t]));

  const visibleNotes = topics.filter((t) => !t.taskOnly);
  const visibleIds = new Set(visibleNotes.map((t) => t.id));

  // Determine legacy parent for each note that doesn't yet have a `noteFolderId`
  const getLegacyParent = (t: StudyTopic): string => {
    if (t.noteFolderId !== undefined) return '';
    if (t.noteParentTopicId !== undefined) return t.noteParentTopicId.trim();
    return typeof t.parentTopicId === 'string' ? t.parentTopicId.trim() : '';
  };

  const legacyChildrenCount = new Map<string, number>();
  for (const note of visibleNotes) {
    const pid = getLegacyParent(note);
    if (!pid || !visibleIds.has(pid) || pid === note.id) continue;
    const parent = topicById.get(pid);
    if (!parent || parent.subjectId !== note.subjectId) continue;
    legacyChildrenCount.set(pid, (legacyChildrenCount.get(pid) || 0) + 1);
  }

  // Create NoteFolder entries for any legacy topic that acted as a parent container for notes
  const createdFolderByLegacyId = new Map<string, string>();
  const ensureFolderForLegacy = (legacyId: string, stack = new Set<string>()): string | undefined => {
    if (createdFolderByLegacyId.has(legacyId)) return createdFolderByLegacyId.get(legacyId);
    const migId = `nf_mig_${legacyId}`;
    if (folderById.has(migId)) {
      createdFolderByLegacyId.set(legacyId, migId);
      return migId;
    }
    const t = topicById.get(legacyId);
    if (!t || stack.has(legacyId)) return undefined;
    stack.add(legacyId);

    const pLegacy = getLegacyParent(t);
    const parentFolderId =
      pLegacy && legacyChildrenCount.has(pLegacy) && pLegacy !== legacyId
        ? ensureFolderForLegacy(pLegacy, stack)
        : undefined;

    const folder: NoteFolder = {
      id: migId,
      subjectId: t.subjectId,
      ...(parentFolderId ? { parentFolderId } : {}),
      name: t.name.trim() || 'Untitled folder',
      order: typeof t.noteOrder === 'number' ? t.noteOrder : undefined,
      specTopicId: t.id,
      createdAt: t.createdAt || new Date().toISOString(),
    };
    folders.push(folder);
    folderById.set(folder.id, folder);
    createdFolderByLegacyId.set(legacyId, folder.id);
    changed = true;
    return folder.id;
  };

  for (const parentId of legacyChildrenCount.keys()) {
    ensureFolderForLegacy(parentId);
  }

  // Assign `noteFolderId` cleanly on notes
  const nextTopics = topics.map((t) => {
    if (t.taskOnly) return t;
    // Already pointing to a valid folder?
    if (t.noteFolderId !== undefined) {
      if (t.noteFolderId === '') return t;
      const target = folderById.get(t.noteFolderId);
      if (target && target.subjectId === t.subjectId) return t;
      changed = true;
      return { ...t, noteFolderId: '' };
    }
    // If this topic itself became a folder AND has real content, keep it inside its own folder!
    if (createdFolderByLegacyId.has(t.id)) {
      const fid = createdFolderByLegacyId.get(t.id)!;
      changed = true;
      return { ...t, noteFolderId: fid };
    }
    // Otherwise place under its migrated parent folder if any, else subject root
    const pLegacy = getLegacyParent(t);
    if (pLegacy && createdFolderByLegacyId.has(pLegacy)) {
      changed = true;
      return { ...t, noteFolderId: createdFolderByLegacyId.get(pLegacy)! };
    }
    return t;
  });

  return {
    folders: sanitizeNoteFolders(folders),
    topics: nextTopics,
    changed,
  };
}

export function getVisibleNotes(topics: StudyTopic[]): StudyTopic[] {
  return topics.filter((t) => !t.taskOnly);
}

export function getFolderDescendantIds(folders: NoteFolder[], rootFolderId: string): Set<string> {
  const childrenMap = new Map<string, string[]>();
  for (const f of folders) {
    if (!f.parentFolderId) continue;
    const list = childrenMap.get(f.parentFolderId) || [];
    list.push(f.id);
    childrenMap.set(f.parentFolderId, list);
  }
  const out = new Set<string>();
  const stack = [...(childrenMap.get(rootFolderId) || [])];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (id === rootFolderId || out.has(id)) continue;
    out.add(id);
    for (const c of childrenMap.get(id) || []) stack.push(c);
  }
  return out;
}

export function getFolderPath(folderId: string | null | undefined, folders: NoteFolder[]): NoteFolder[] {
  if (!folderId) return [];
  const byId = new Map(folders.map((f) => [f.id, f]));
  const chain: NoteFolder[] = [];
  const seen = new Set<string>();
  let cur = byId.get(folderId);
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    chain.unshift(cur);
    cur = cur.parentFolderId ? byId.get(cur.parentFolderId) : undefined;
  }
  return chain;
}

export function getFolderBreadcrumbLabel(
  folderId: string | null | undefined,
  folders: NoteFolder[]
): string {
  const path = getFolderPath(folderId, folders);
  return path.map((f) => f.name).join(' / ');
}

function compareByOrderThenName<T extends { name: string }>(
  a: T,
  b: T,
  getOrder: (x: T) => number | undefined
): number {
  const ao = getOrder(a);
  const bo = getOrder(b);
  const aValid = typeof ao === 'number' && Number.isFinite(ao);
  const bValid = typeof bo === 'number' && Number.isFinite(bo);
  if (aValid && bValid && ao !== bo) return ao - bo;
  if (aValid && !bValid) return -1;
  if (!aValid && bValid) return 1;
  return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
}

export function getImmediateFolderChildren(
  subjectId: string,
  folderId: string | null,
  folders: NoteFolder[],
  notes: StudyTopic[]
): { folders: NoteFolder[]; notes: StudyTopic[] } {
  const normParent = folderId || '';
  const childFolders = folders
    .filter((f) => f.subjectId === subjectId && (f.parentFolderId || '') === normParent)
    .sort((a, b) => compareByOrderThenName(a, b, (x) => x.order));
  const childNotes = notes
    .filter((n) => !n.taskOnly && n.subjectId === subjectId && (n.noteFolderId || '') === normParent)
    .sort((a, b) => compareByOrderThenName(a, b, (x) => x.noteOrder));
  return { folders: childFolders, notes: childNotes };
}

export function countImmediateChildren(
  subjectId: string,
  folderId: string,
  folders: NoteFolder[],
  notes: StudyTopic[]
): { folderCount: number; noteCount: number } {
  const { folders: cf, notes: cn } = getImmediateFolderChildren(subjectId, folderId, folders, notes);
  return { folderCount: cf.length, noteCount: cn.length };
}

export function canMoveFolderInto(
  folders: NoteFolder[],
  folderId: string,
  targetParentFolderId: string | null
): boolean {
  if (!targetParentFolderId) return true;
  if (folderId === targetParentFolderId) return false;
  const desc = getFolderDescendantIds(folders, folderId);
  return !desc.has(targetParentFolderId);
}

/**
 * Moves a folder (and its full subtree of subfolders + notes) into `targetParentFolderId`
 * (or subject root when null), optionally crossing into `targetSubjectId`.
 * Supports `before` / `after` / `inside` sibling ordering cleanly.
 */
export function moveFolderSafe(
  folders: NoteFolder[],
  topics: StudyTopic[],
  folderId: string,
  targetParentFolderId: string | null,
  targetSubjectId: string,
  position: ExplorerDropPosition = 'inside',
  targetSiblingFolderId?: string | null
): { folders: NoteFolder[]; topics: StudyTopic[]; moved: boolean } {
  const dragged = folders.find((f) => f.id === folderId);
  if (!dragged) return { folders, topics, moved: false };

  const effectiveParentId =
    position === 'inside'
      ? targetParentFolderId || null
      : targetSiblingFolderId
        ? folders.find((f) => f.id === targetSiblingFolderId)?.parentFolderId || null
        : targetParentFolderId || null;

  if (!canMoveFolderInto(folders, folderId, effectiveParentId)) {
    return { folders, topics, moved: false };
  }
  if (position !== 'inside' && targetSiblingFolderId === folderId) {
    return { folders, topics, moved: false };
  }

  const descFolderIds = getFolderDescendantIds(folders, folderId);
  const subtreeIds = new Set<string>([folderId, ...descFolderIds]);
  const crossSubject = targetSubjectId !== dragged.subjectId;
  const nowIso = new Date().toISOString();

  // Compute sibling order in the destination parent
  const siblings = folders
    .filter(
      (f) =>
        f.subjectId === targetSubjectId &&
        (f.parentFolderId || '') === (effectiveParentId || '') &&
        f.id !== folderId
    )
    .sort((a, b) => compareByOrderThenName(a, b, (x) => x.order));

  let insertIdx = siblings.length;
  if (position !== 'inside' && targetSiblingFolderId) {
    const sibIdx = siblings.findIndex((s) => s.id === targetSiblingFolderId);
    if (sibIdx >= 0) {
      insertIdx = position === 'before' ? sibIdx : sibIdx + 1;
    }
  }
  const orderedIds = siblings.map((s) => s.id);
  orderedIds.splice(insertIdx, 0, folderId);
  const orderMap = new Map(orderedIds.map((id, idx) => [id, idx]));

  const nextFolders = sanitizeNoteFolders(
    folders.map((f) => {
      if (f.id === folderId) {
        return {
          ...f,
          subjectId: targetSubjectId,
          parentFolderId: effectiveParentId || undefined,
          order: orderMap.get(f.id),
          updatedAt: nowIso,
        };
      }
      if (subtreeIds.has(f.id) && crossSubject) {
        return {
          ...f,
          subjectId: targetSubjectId,
          updatedAt: nowIso,
        };
      }
      if (orderMap.has(f.id)) {
        return { ...f, order: orderMap.get(f.id) };
      }
      return f;
    })
  );

  const nextTopics = crossSubject
    ? topics.map((t) => {
        if (!t.taskOnly && t.noteFolderId && subtreeIds.has(t.noteFolderId)) {
          return { ...t, subjectId: targetSubjectId };
        }
        return t;
      })
    : topics;

  return { folders: nextFolders, topics: nextTopics, moved: true };
}

/**
 * Moves a note document into `targetFolderId` (or subject root when null), optionally crossing
 * subjects and placing it `before` / `after` a sibling note.
 */
export function moveNoteSafe(
  topics: StudyTopic[],
  folders: NoteFolder[],
  noteId: string,
  targetFolderId: string | null,
  targetSubjectId: string,
  position: ExplorerDropPosition = 'inside',
  targetSiblingNoteId?: string | null
): { topics: StudyTopic[]; moved: boolean } {
  const dragged = topics.find((t) => t.id === noteId && !t.taskOnly);
  if (!dragged) return { topics, moved: false };
  if (position !== 'inside' && targetSiblingNoteId === noteId) {
    return { topics, moved: false };
  }

  let effectiveFolderId: string | null = targetFolderId;
  if (position !== 'inside' && targetSiblingNoteId) {
    const sib = topics.find((t) => t.id === targetSiblingNoteId);
    effectiveFolderId = sib?.noteFolderId || null;
  }
  if (effectiveFolderId) {
    const f = folders.find((x) => x.id === effectiveFolderId && x.subjectId === targetSubjectId);
    if (!f) effectiveFolderId = null;
  }

  const siblings = topics
    .filter(
      (t) =>
        !t.taskOnly &&
        t.subjectId === targetSubjectId &&
        (t.noteFolderId || '') === (effectiveFolderId || '') &&
        t.id !== noteId
    )
    .sort((a, b) => compareByOrderThenName(a, b, (x) => x.noteOrder));

  let insertIdx = siblings.length;
  if (position !== 'inside' && targetSiblingNoteId) {
    const sibIdx = siblings.findIndex((s) => s.id === targetSiblingNoteId);
    if (sibIdx >= 0) {
      insertIdx = position === 'before' ? sibIdx : sibIdx + 1;
    }
  }
  const orderedIds = siblings.map((s) => s.id);
  orderedIds.splice(insertIdx, 0, noteId);
  const orderMap = new Map(orderedIds.map((id, idx) => [id, idx]));

  const nextTopics = topics.map((t) => {
    if (t.id === noteId) {
      return {
        ...t,
        subjectId: targetSubjectId,
        noteFolderId: effectiveFolderId || '',
        noteOrder: orderMap.get(noteId),
      };
    }
    if (orderMap.has(t.id)) {
      return { ...t, noteOrder: orderMap.get(t.id) };
    }
    return t;
  });

  return { topics: nextTopics, moved: true };
}

/**
 * Deletes a folder while safely promoting its direct subfolders and notes up to the
 * deleted folder's parent (so accidental deletion never destroys student notes).
 */
export function deleteFolderPromotingChildren(
  folders: NoteFolder[],
  topics: StudyTopic[],
  folderId: string
): { folders: NoteFolder[]; topics: StudyTopic[] } {
  const target = folders.find((f) => f.id === folderId);
  if (!target) return { folders, topics };
  const parentId = target.parentFolderId || undefined;

  const nextFolders = sanitizeNoteFolders(
    folders
      .filter((f) => f.id !== folderId)
      .map((f) => (f.parentFolderId === folderId ? { ...f, parentFolderId: parentId } : f))
  );
  const nextTopics = topics.map((t) =>
    t.noteFolderId === folderId ? { ...t, noteFolderId: parentId || '' } : t
  );
  return { folders: nextFolders, topics: nextTopics };
}

export interface GlobalNoteSearchResult {
  topic: StudyTopic;
  subject: StudySubject | null;
  folderPathLabel: string;
  snippet: string;
}

export function searchAllNotes(
  query: string,
  subjects: StudySubject[],
  folders: NoteFolder[],
  topics: StudyTopic[],
  limit = 25
): GlobalNoteSearchResult[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const subjMap = new Map(subjects.map((s) => [s.id, s]));
  const results: GlobalNoteSearchResult[] = [];

  for (const t of topics) {
    if (t.taskOnly) continue;
    const subj = subjMap.get(t.subjectId) || null;
    const folderPathLabel = getFolderBreadcrumbLabel(t.noteFolderId, folders);
    const nameMatch = t.name.toLowerCase().includes(q);
    const subjMatch = Boolean(subj?.name.toLowerCase().includes(q));
    const folderMatch = folderPathLabel.toLowerCase().includes(q);
    const tagMatch = Boolean((t.tags || []).some((tg) => tg.toLowerCase().includes(q)));
    const subMatch = Boolean((t.subtitle || '').toLowerCase().includes(q));
    const plain = extractPlainTextFromNote(t.notes);
    const bodyIdx = plain.toLowerCase().indexOf(q);

    if (nameMatch || subjMatch || folderMatch || tagMatch || subMatch || bodyIdx >= 0) {
      let snippet = '';
      if (bodyIdx >= 0) {
        const start = Math.max(0, bodyIdx - 32);
        snippet = `${start > 0 ? '…' : ''}${plain
          .slice(start, bodyIdx + q.length + 56)
          .replace(/\s+/g, ' ')
          .trim()}…`;
      } else if (t.subtitle?.trim()) {
        snippet = t.subtitle.trim();
      }
      results.push({ topic: t, subject: subj, folderPathLabel, snippet });
      if (results.length >= limit) break;
    }
  }
  return results;
}

/**
 * Post-hydration, post-sync cleanup of genuinely blank notes.
 * - Never touches folders (empty folders are kept).
 * - Never deletes `taskOnly` specification items.
 * - Never deletes notes with meaningful content (text, images, tables, equations, code, callouts, links, key terms, timelines, shares).
 * - Legacy shared topics that have zero note content are safely converted to `taskOnly: true` so their spec progress is preserved.
 * - Standalone `noteOnly` blank notes are removed (caller runs tombstone tracking).
 */
export function cleanupBlankNotes(
  workspace: WorkspaceData,
  opts?: {
    protectTopicIds?: Set<string>;
    graceMs?: number;
    nowMs?: number;
    maxUpdatedMs?: number;
  }
): { workspace: WorkspaceData; removedIds: string[]; demotedIds: string[]; changed: boolean } {
  const protect = opts?.protectTopicIds;
  const graceMs = opts?.graceMs ?? 30_000;
  const nowMs = opts?.nowMs ?? Date.now();
  const maxUpdatedMs = opts?.maxUpdatedMs;
  const removedIds: string[] = [];
  const demotedIds: string[] = [];
  const nextTopics: StudyTopic[] = [];

  for (const t of workspace.topics) {
    if (t.taskOnly) {
      nextTopics.push(t);
      continue;
    }
    if (protect && protect.has(t.id)) {
      nextTopics.push(t);
      continue;
    }
    if ((t.timelineEvents?.length ?? 0) > 0 || t.sharedRef) {
      nextTopics.push(t);
      continue;
    }
    if (!isNoteGenuinelyBlank(t.notes)) {
      nextTopics.push(t);
      continue;
    }
    // Protect notes created or edited during/after the current cutoff (e.g. after page boot)
    const updatedMs = Date.parse(t.notes?.updatedAt || t.createdAt || '') || 0;
    if (maxUpdatedMs !== undefined && updatedMs > 0 && updatedMs >= maxUpdatedMs) {
      nextTopics.push(t);
      continue;
    }
    // Protect brand-new notes inside the grace window so active creation isn't interrupted
    if (graceMs > 0 && updatedMs > 0 && nowMs - updatedMs < graceMs) {
      nextTopics.push(t);
      continue;
    }

    if (t.noteOnly) {
      removedIds.push(t.id);
      continue;
    }

    // Legacy shared topic with blank note: preserve spec item, hide from Notes Studio
    demotedIds.push(t.id);
    const { noteFolderId: _nf, noteParentTopicId: _np, noteOrder: _no, ...rest } = t;
    nextTopics.push({ ...rest, taskOnly: true });
  }

  const changed = removedIds.length > 0 || demotedIds.length > 0;
  if (!changed) {
    return { workspace, removedIds, demotedIds, changed: false };
  }
  return {
    workspace: {
      ...workspace,
      topics: nextTopics,
      updatedAt: new Date().toISOString(),
    },
    removedIds,
    demotedIds,
    changed: true,
  };
}
