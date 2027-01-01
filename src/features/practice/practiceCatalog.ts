import { QuizDeckSummary, StudyFlashcard, StudySubject } from '../../types';

export const UNCATEGORIZED_SUBJECT_ID = '__uncategorized__';
export const UNCATEGORIZED_SUBJECT_LABEL = 'Uncategorized';

export type PracticeActivityFilter = 'all' | 'flashcards' | 'mcq' | 'due';

export interface SubjectOptionItem {
  id: string;
  name: string;
  color: string;
  isRegisteredSubject: boolean;
  isUncategorized?: boolean;
}

export interface UnifiedDeckEntry {
  key: string;
  title: string;
  subjectId: string;
  subjectName: string;
  subjectColor: string;
  flashcards: StudyFlashcard[];
  dueCount: number;
  masteredCount: number;
  mcqDeck?: QuizDeckSummary;
}

const SUBJECT_PALETTE = ['#2F5F8A', '#0D9488', '#D97706', '#9333EA', '#DC2626', '#2563EB'];

export function isUncategorizedSubjectId(id?: string | null): boolean {
  return id === UNCATEGORIZED_SUBJECT_ID;
}

export function buildPracticeSubjectCatalog(
  subjects: StudySubject[],
  mcqSubjects: string[] | undefined,
  flashcards: StudyFlashcard[],
  mcqDecks: QuizDeckSummary[]
): SubjectOptionItem[] {
  const byLower = new Map<string, SubjectOptionItem>();

  for (const s of subjects) {
    const name = s.name.trim() || 'Subject';
    byLower.set(name.toLowerCase(), {
      id: s.id,
      name,
      color: s.color || '#2F5F8A',
      isRegisteredSubject: true,
    });
  }

  const extraNames = [
    ...(mcqSubjects || []),
    ...mcqDecks.map((d) => (d.subject || '').trim()).filter(Boolean),
  ];

  for (const raw of extraNames) {
    const clean = raw.trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (key === 'uncategorized') continue;
    if (!byLower.has(key)) {
      byLower.set(key, {
        id: `__mcq_subj__:${clean}`,
        name: clean,
        color: SUBJECT_PALETTE[byLower.size % SUBJECT_PALETTE.length],
        isRegisteredSubject: false,
      });
    }
  }

  const sorted = Array.from(byLower.values()).sort((a, b) => a.name.localeCompare(b.name));

  const hasUncategorizedCards = flashcards.some((c) => !(c.subjectId || '').trim());
  const hasUncategorizedMcqs = mcqDecks.some((d) => !(d.subject || '').trim());
  if (hasUncategorizedCards || hasUncategorizedMcqs) {
    sorted.push({
      id: UNCATEGORIZED_SUBJECT_ID,
      name: UNCATEGORIZED_SUBJECT_LABEL,
      color: '#64748B',
      isRegisteredSubject: false,
      isUncategorized: true,
    });
  }

  return sorted;
}

export function buildUnifiedDecksForSubjectOption(
  activeSubject: SubjectOptionItem | null,
  flashcards: StudyFlashcard[],
  mcqDecks: QuizDeckSummary[],
  nowMs = Date.now()
): UnifiedDeckEntry[] {
  if (!activeSubject) return [];

  const entries: UnifiedDeckEntry[] = [];
  const mcqEntryById = new Map<string, UnifiedDeckEntry>();
  const fcEntryByKey = new Map<string, UnifiedDeckEntry>();
  const isUncat = Boolean(activeSubject.isUncategorized || activeSubject.id === UNCATEGORIZED_SUBJECT_ID);
  const realSubjectId = isUncat ? '' : activeSubject.id;
  const activeSubjNameLower = activeSubject.name.trim().toLowerCase();

  // 1. Every MCQ deck gets its own canonical entry keyed by its stable deck ID.
  // Two unrelated MCQ decks sharing a title NEVER overwrite or merge into each other.
  for (const deck of mcqDecks) {
    const deckSubj = (deck.subject || '').trim();
    const matches = isUncat
      ? deckSubj === ''
      : deckSubj.toLowerCase() === activeSubjNameLower;
    if (!matches) continue;

    const title = deck.title.trim() || 'Untitled Quiz';
    const entry: UnifiedDeckEntry = {
      key: `mcq:${deck.id}`,
      title,
      subjectId: realSubjectId,
      subjectName: activeSubject.name,
      subjectColor: activeSubject.color,
      flashcards: [],
      dueCount: 0,
      masteredCount: 0,
      mcqDeck: deck,
    };
    mcqEntryById.set(deck.id, entry);
    entries.push(entry);
  }

  // 2. Attach flashcards to an MCQ entry ONLY when explicitly linked by `sourceMcqDeckId`.
  // Unlinked/standalone flashcards always stay separate even if they share a title with an MCQ deck.
  for (const card of flashcards) {
    const cardSubjId = (card.subjectId || '').trim();
    const matches = isUncat ? cardSubjId === '' : cardSubjId === realSubjectId;
    if (!matches) continue;

    const linkedDeckId = card.sourceMcqDeckId?.trim();
    if (linkedDeckId) {
      const linkedMcqEntry = mcqEntryById.get(linkedDeckId);
      if (linkedMcqEntry) {
        linkedMcqEntry.flashcards.push(card);
        if (card.dueAt <= nowMs) linkedMcqEntry.dueCount += 1;
        if (card.box >= 4) linkedMcqEntry.masteredCount += 1;
        continue;
      }
      // Derived cards whose source MCQ deck is missing/deleted remain isolated under their source ID.
      const orphanKey = `fc:${realSubjectId}:linked:${linkedDeckId}`;
      let entry = fcEntryByKey.get(orphanKey);
      if (!entry) {
        const title = (card.sectionName || 'Core Deck').trim() || 'Core Deck';
        entry = {
          key: orphanKey,
          title,
          subjectId: realSubjectId,
          subjectName: activeSubject.name,
          subjectColor: activeSubject.color,
          flashcards: [],
          dueCount: 0,
          masteredCount: 0,
        };
        fcEntryByKey.set(orphanKey, entry);
        entries.push(entry);
      }
      entry.flashcards.push(card);
      if (card.dueAt <= nowMs) entry.dueCount += 1;
      if (card.box >= 4) entry.masteredCount += 1;
      continue;
    }

    const title = (card.sectionName || 'Core Deck').trim() || 'Core Deck';
    const fcKey = `fc:${realSubjectId}:${title.toLowerCase()}`;
    let entry = fcEntryByKey.get(fcKey);
    if (!entry) {
      entry = {
        key: fcKey,
        title,
        subjectId: realSubjectId,
        subjectName: activeSubject.name,
        subjectColor: activeSubject.color,
        flashcards: [],
        dueCount: 0,
        masteredCount: 0,
      };
      fcEntryByKey.set(fcKey, entry);
      entries.push(entry);
    }
    entry.flashcards.push(card);
    if (card.dueAt <= nowMs) entry.dueCount += 1;
    if (card.box >= 4) entry.masteredCount += 1;
  }

  return entries;
}

export function filterUnifiedDecksByActivity(
  entries: UnifiedDeckEntry[],
  opts: {
    query?: string;
    activityFilter?: PracticeActivityFilter;
  }
): UnifiedDeckEntry[] {
  const q = (opts.query || '').trim().toLowerCase();
  const filter = opts.activityFilter || 'all';
  return entries.filter((entry) => {
    if (filter === 'flashcards' && entry.flashcards.length === 0) return false;
    if (filter === 'mcq' && !entry.mcqDeck) return false;
    if (filter === 'due' && entry.dueCount <= 0) return false;
    if (q && !entry.title.toLowerCase().includes(q)) return false;
    return true;
  });
}
