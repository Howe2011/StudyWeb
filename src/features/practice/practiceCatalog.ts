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

  const map = new Map<string, UnifiedDeckEntry>();
  const isUncat = Boolean(activeSubject.isUncategorized || activeSubject.id === UNCATEGORIZED_SUBJECT_ID);
  const realSubjectId = isUncat ? '' : activeSubject.id;
  const activeSubjNameLower = activeSubject.name.trim().toLowerCase();

  for (const card of flashcards) {
    const cardSubjId = (card.subjectId || '').trim();
    const matches = isUncat ? cardSubjId === '' : cardSubjId === realSubjectId;
    if (!matches) continue;

    const title = (card.sectionName || 'Core Deck').trim() || 'Core Deck';
    const normKey = title.toLowerCase();
    let entry = map.get(normKey);
    if (!entry) {
      entry = {
        key: `${activeSubject.id}:::${title}`,
        title,
        subjectId: realSubjectId,
        subjectName: activeSubject.name,
        subjectColor: activeSubject.color,
        flashcards: [],
        dueCount: 0,
        masteredCount: 0,
      };
      map.set(normKey, entry);
    }
    entry.flashcards.push(card);
    if (card.dueAt <= nowMs) entry.dueCount += 1;
    if (card.box >= 4) entry.masteredCount += 1;
  }

  for (const deck of mcqDecks) {
    const deckSubj = (deck.subject || '').trim();
    const matches = isUncat
      ? deckSubj === ''
      : deckSubj.toLowerCase() === activeSubjNameLower;
    if (!matches) continue;

    const title = deck.title.trim() || 'Untitled Quiz';
    const normKey = title.toLowerCase();
    const existing = map.get(normKey);
    if (existing) {
      existing.mcqDeck = deck;
    } else {
      map.set(normKey, {
        key: `${activeSubject.id}:::${title}`,
        title,
        subjectId: realSubjectId,
        subjectName: activeSubject.name,
        subjectColor: activeSubject.color,
        flashcards: [],
        dueCount: 0,
        masteredCount: 0,
        mcqDeck: deck,
      });
    }
  }

  return Array.from(map.values());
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
