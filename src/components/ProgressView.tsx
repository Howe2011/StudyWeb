import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Search } from 'lucide-react';
import {
  ADAPTIVE_STAGE_META,
  ADAPTIVE_UPDATED_EVENT,
  AdaptiveMemoryRecord,
  AdaptiveStage,
  computeRetrievability,
  findAdaptiveRecord,
  formatDueLabel,
  loadAdaptiveMemoryMap,
  normalizeAdaptiveQuestion,
  resolveCardGlobalStage,
} from '../lib/adaptivePractice';
import { renderRichInline, stripInlineRichTags } from '../lib/inlineRichText';
import {
  CloudQuizCard,
  getCachedCloudDeckCards,
  readCachedCloudDecks,
} from '../lib/liveQuizCloud';
import { fetchMcqDecksApi, loadMcqDeckCardsApi } from '../lib/mcqDeckApi';
import type { AppNavigateFn } from '../app/navigation';
import { UNCATEGORIZED_SUBJECT_ID, UNCATEGORIZED_SUBJECT_LABEL } from '../domain/resources';
import {
  QuizDeckSummary,
  StudyFlashcard,
  StudyTopic,
  WorkspaceData,
} from '../types';

interface ProgressViewProps {
  workspace: WorkspaceData;
  onNavigate: AppNavigateFn;
}

type MasteryStatusFilter = 'all' | 'weak' | 'due' | 'learning' | 'mastered' | 'unseen';
type MasterySortKey = 'weakest' | 'due' | 'mastered' | 'alpha';

interface MasteryItemRow {
  id: string;
  deckKey: string;
  deckTitle: string;
  subjectId?: string;
  subjectName: string;
  subjectColor: string;
  section: string;
  question: string;
  answer: string;
  questionPlain: string;
  answerPlain: string;
  score: number;
  stage: AdaptiveStage;
  reps: number;
  correctCount: number;
  lapses: number;
  accuracy: number | null;
  retrievabilityPct: number | null;
  nextDueAt?: number;
  dueLabel: string;
  isUnseen: boolean;
  isDue: boolean;
  isWeak: boolean;
  lastSeenAt: number;
}

interface MasteryDeckEntry {
  key: string;
  mcqDeckId?: string;
  title: string;
  sourceLabel: 'MCQ' | 'Flashcards' | 'MCQ + Flashcards';
  subjectId?: string;
  subjectName: string;
  subjectColor: string;
  cardsLoaded: boolean;
  expectedCount: number;
  items: MasteryItemRow[];
  avgScore: number;
  seenCount: number;
  masteredCount: number;
  dueCount: number;
  weakCount: number;
  stageCounts: Record<AdaptiveStage, number>;
  unseenCount: number;
}

function getConfidence(topic: StudyTopic): 0 | 1 | 2 | 3 {
  if (
    topic.confidence === 0 ||
    topic.confidence === 1 ||
    topic.confidence === 2 ||
    topic.confidence === 3
  ) {
    return topic.confidence;
  }
  return topic.completed ? 3 : 0;
}

function toLocalIso(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function addDaysIso(baseDate: Date, offsetDays: number): string {
  const d = new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate() + offsetDays);
  return toLocalIso(d);
}

function daysBetweenIso(fromIso: string, toIso: string): number {
  const a = new Date(`${fromIso}T00:00:00`).getTime();
  const b = new Date(`${toIso}T00:00:00`).getTime();
  return Math.round((b - a) / 86400000);
}

function formatExamCountdown(days: number): { text: string; urgent: boolean } {
  if (days < 0) return { text: 'Passed', urgent: false };
  if (days === 0) return { text: 'Today', urgent: true };
  if (days === 1) return { text: 'Tomorrow', urgent: true };
  if (days <= 14) return { text: `${days}d left`, urgent: true };
  return { text: `${days}d left`, urgent: false };
}

function matchesStatusFilter(item: MasteryItemRow, filter: MasteryStatusFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'weak') return item.isWeak;
  if (filter === 'due') return item.isDue;
  if (filter === 'mastered') return item.stage === 4;
  if (filter === 'unseen') return item.isUnseen;
  return !item.isUnseen && item.stage < 4 && !item.isWeak;
}

function scoreToneClass(item: MasteryItemRow): string {
  if (item.stage === 4) return 'text-[var(--ok)]';
  if (item.isWeak) return 'text-[var(--bad)]';
  if (item.stage === 3) return 'text-[var(--e3)]';
  if (item.stage === 2) return 'text-[var(--e2)]';
  return 'text-[var(--mute)]';
}

function readInitialCachedCards(decks: QuizDeckSummary[]): Record<string, CloudQuizCard[]> {
  const out: Record<string, CloudQuizCard[]> = {};
  for (const d of decks) {
    const cached = getCachedCloudDeckCards(d.id);
    if (cached) out[d.id] = cached;
  }
  return out;
}

function sortItems(items: MasteryItemRow[], sortBy: MasterySortKey): MasteryItemRow[] {
  const copy = [...items];
  if (sortBy === 'alpha') {
    copy.sort((a, b) => a.questionPlain.localeCompare(b.questionPlain));
  } else if (sortBy === 'mastered') {
    copy.sort((a, b) => b.score - a.score || b.reps - a.reps || a.lapses - b.lapses);
  } else if (sortBy === 'due') {
    copy.sort((a, b) => {
      if (a.isDue !== b.isDue) return a.isDue ? -1 : 1;
      const da = a.isUnseen ? Number.MAX_SAFE_INTEGER - 1 : a.nextDueAt ?? Number.MAX_SAFE_INTEGER;
      const db = b.isUnseen ? Number.MAX_SAFE_INTEGER - 1 : b.nextDueAt ?? Number.MAX_SAFE_INTEGER;
      if (da !== db) return da - db;
      return a.score - b.score;
    });
  } else {
    copy.sort((a, b) => {
      if (a.isWeak !== b.isWeak) return a.isWeak ? -1 : 1;
      if (a.isUnseen !== b.isUnseen) return a.isUnseen ? 1 : -1;
      if (a.score !== b.score) return a.score - b.score;
      return b.lapses - a.lapses;
    });
  }
  return copy;
}

export function ProgressView({ workspace, onNavigate }: ProgressViewProps) {
  const [memoryMap, setMemoryMap] = useState<Record<string, AdaptiveMemoryRecord>>(() =>
    loadAdaptiveMemoryMap()
  );
  const [mcqDecks, setMcqDecks] = useState<QuizDeckSummary[]>(() => readCachedCloudDecks());
  const [mcqCardsByDeckId, setMcqCardsByDeckId] = useState<Record<string, CloudQuizCard[]>>(() =>
    readInitialCachedCards(readCachedCloudDecks())
  );
  const [loadingDeckIds, setLoadingDeckIds] = useState<Record<string, boolean>>({});
  const attemptedHydrateIdsRef = useRef<Set<string>>(new Set());
  const [expandedDeckKeys, setExpandedDeckKeys] = useState<Record<string, boolean>>({});
  const [deckVisibleLimits, setDeckVisibleLimits] = useState<Record<string, number>>({});
  const [flatVisibleLimit, setFlatVisibleLimit] = useState(60);

  const [masteryView, setMasteryView] = useState<'decks' | 'items'>('decks');
  const [subjectFilter, setSubjectFilter] = useState<string>('ALL');
  const [statusFilter, setStatusFilter] = useState<MasteryStatusFilter>('all');
  const [sortBy, setSortBy] = useState<MasterySortKey>('weakest');
  const [searchQuery, setSearchQuery] = useState('');

  useEffect(() => {
    const refreshMemory = () => setMemoryMap(loadAdaptiveMemoryMap());
    const onStorage = (e: StorageEvent) => {
      if (e.key === null || e.key.startsWith('studydeck_adaptive_')) refreshMemory();
    };
    window.addEventListener(ADAPTIVE_UPDATED_EVENT, refreshMemory);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(ADAPTIVE_UPDATED_EVENT, refreshMemory);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  useEffect(() => {
    let alive = true;
    const loadDecks = () => {
      void fetchMcqDecksApi('server')
        .then(({ decks }) => {
          if (!alive) return;
          setMcqDecks(decks);
          setMcqCardsByDeckId((prev) => {
            let changed = false;
            const next = { ...prev };
            for (const d of decks) {
              if (!next[d.id]) {
                const cached = getCachedCloudDeckCards(d.id);
                if (cached) {
                  next[d.id] = cached;
                  changed = true;
                }
              }
            }
            return changed ? next : prev;
          });
        })
        .catch(() => undefined);
    };
    loadDecks();
    window.addEventListener('studyweb:mcq-decks-updated', loadDecks);
    return () => {
      alive = false;
      window.removeEventListener('studyweb:mcq-decks-updated', loadDecks);
    };
  }, []);

  const ensureDeckCardsLoaded = useCallback(
    async (deckId: string) => {
      if (mcqCardsByDeckId[deckId] || loadingDeckIds[deckId]) return;
      setLoadingDeckIds((prev) => ({ ...prev, [deckId]: true }));
      try {
        const cards = await loadMcqDeckCardsApi('server', deckId);
        setMcqCardsByDeckId((prev) => ({ ...prev, [deckId]: cards }));
      } catch {
        setMcqCardsByDeckId((prev) => ({ ...prev, [deckId]: prev[deckId] || [] }));
      } finally {
        setLoadingDeckIds((prev) => {
          const next = { ...prev };
          delete next[deckId];
          return next;
        });
      }
    },
    [loadingDeckIds, mcqCardsByDeckId]
  );

  // Lazily hydrate any uncached MCQ decks when inspecting all items, filtering, or searching
  useEffect(() => {
    const needsAll =
      masteryView === 'items' || statusFilter !== 'all' || searchQuery.trim().length > 0;
    if (!needsAll) return;
    const missing = mcqDecks.filter(
      (d) =>
        !mcqCardsByDeckId[d.id] &&
        !loadingDeckIds[d.id] &&
        !attemptedHydrateIdsRef.current.has(d.id)
    );
    if (!missing.length) return;
    let alive = true;
    const first = missing[0];
    for (const d of missing) attemptedHydrateIdsRef.current.add(d.id);
    setLoadingDeckIds((prev) => {
      const next = { ...prev };
      for (const d of missing) next[d.id] = true;
      return next;
    });
    void loadMcqDeckCardsApi('server', first.id)
      .then((firstCards) => {
        if (!alive) return;
        setMcqCardsByDeckId((prev) => {
          const next = { ...prev, [first.id]: firstCards };
          for (const d of missing.slice(1)) {
            const cached = getCachedCloudDeckCards(d.id);
            next[d.id] = cached || [];
          }
          return next;
        });
      })
      .catch(() => {
        if (!alive) return;
        for (const d of missing) attemptedHydrateIdsRef.current.delete(d.id);
      })
      .finally(() => {
        if (!alive) return;
        setLoadingDeckIds((prev) => {
          const next = { ...prev };
          for (const d of missing) delete next[d.id];
          return next;
        });
      });
    return () => {
      alive = false;
    };
  }, [masteryView, statusFilter, searchQuery, mcqDecks, mcqCardsByDeckId, loadingDeckIds]);

  const subjectById = useMemo(
    () => new Map(workspace.subjects.map((s) => [s.id, s])),
    [workspace.subjects]
  );

  const subjectByNameLower = useMemo(
    () => new Map(workspace.subjects.map((s) => [s.name.trim().toLowerCase(), s])),
    [workspace.subjects]
  );

  const stats = useMemo(() => {
    const now = new Date();
    const todayIso = toLocalIso(now);

    // Topics & readiness (3-level scale just like original planner.html)
    const specTopics = workspace.topics.filter((t) => !t.noteOnly);
    const totalTopics = specTopics.length;
    const confCounts: Record<0 | 1 | 2 | 3, number> = { 0: 0, 1: 0, 2: 0, 3: 0 };
    let confSum = 0;
    for (const t of specTopics) {
      const c = getConfidence(t);
      confCounts[c] += 1;
      confSum += c;
    }
    const syllabusPct = totalTopics > 0 ? Math.round((confSum / (totalTopics * 3)) * 100) : 0;
    const topicsLeft = specTopics.filter((t) => getConfidence(t) < 3).length;

    // Earliest upcoming exam
    const upcomingExamDays = workspace.subjects
      .map((s) =>
        s.examDate && /^\d{4}-\d{2}-\d{2}$/.test(s.examDate)
          ? daysBetweenIso(todayIso, s.examDate)
          : null
      )
      .filter((d): d is number => d !== null && d >= 0)
      .sort((a, b) => a - b);
    const earliestExamDays = upcomingExamDays.length > 0 ? upcomingExamDays[0] : null;

    // Study logs & time
    const logs = workspace.studyLog || [];
    const loggedSum = logs.reduce((acc, l) => acc + (l.mins || 0), 0);
    const totalMins = Math.max(workspace.studyMinutesLogged || 0, loggedSum);
    const todayMins = logs
      .filter((l) => l.date === todayIso)
      .reduce((acc, l) => acc + (l.mins || 0), 0);

    const nSessions = logs.length;
    const bestSessionMins = nSessions > 0 ? Math.max(...logs.map((l) => l.mins || 0)) : 0;
    const avgSessionMins = nSessions > 0 ? Math.round(loggedSum / nSessions) : 0;

    // Week minutes (Mon..Sun)
    const mondayOffset = (now.getDay() + 6) % 7;
    const weekMins = (weeksAgo: number) => {
      let sum = 0;
      for (let q = 0; q < 7; q++) {
        const dt = addDaysIso(now, -mondayOffset - 7 * weeksAgo + q);
        for (const l of logs) {
          if (l.date === dt) sum += l.mins || 0;
        }
      }
      return sum;
    };
    const thisWeekMins = weekMins(0);
    const lastWeekMins = weekMins(1);
    const weeklyPlannedHours = (workspace.plannerPrefs?.availHours || [2, 2, 2, 2, 2, 3, 3]).reduce(
      (a, b) => a + b,
      0
    );

    // Streak calculation (from studyLog + stored studyStreakDays)
    const logDays = new Set(logs.filter((l) => l.mins > 0).map((l) => l.date));
    let calcStreak = 0;
    let offset = logDays.has(todayIso) ? 0 : 1;
    while (logDays.has(addDaysIso(now, -offset))) {
      calcStreak += 1;
      offset += 1;
    }
    const currentStreak = Math.max(calcStreak, workspace.studyStreakDays || 0);

    const sortedDays = [...logDays].sort();
    let bestStreak = currentStreak;
    let run = 0;
    let prevIso: string | null = null;
    for (const dt of sortedDays) {
      run = prevIso && daysBetweenIso(prevIso, dt) === 1 ? run + 1 : 1;
      if (run > bestStreak) bestStreak = run;
      prevIso = dt;
    }

    // Subjects (weakest first)
    const subjectRows = workspace.subjects
      .map((subj) => {
        const sTopics = specTopics.filter((t) => t.subjectId === subj.id);
        const sSum = sTopics.reduce((acc, t) => acc + getConfidence(t), 0);
        const sMastered = sTopics.filter((t) => getConfidence(t) === 3).length;
        const pct = sTopics.length > 0 ? Math.round((sSum / (sTopics.length * 3)) * 100) : null;
        const mins = logs
          .filter((l) => l.subjectId === subj.id)
          .reduce((acc, l) => acc + (l.mins || 0), 0);
        const examDays =
          subj.examDate && /^\d{4}-\d{2}-\d{2}$/.test(subj.examDate)
            ? daysBetweenIso(todayIso, subj.examDate)
            : null;
        return {
          subj,
          pct,
          mastered: sMastered,
          total: sTopics.length,
          mins,
          examDays,
        };
      })
      .sort((a, b) => (a.pct ?? 101) - (b.pct ?? 101));

    // Flashcards
    const nowTs = Date.now();
    const totalCards = workspace.flashcards.length;
    const masteredCards = workspace.flashcards.filter((c) => c.box >= 4).length;
    const fcPct = totalCards > 0 ? Math.round((masteredCards / totalCards) * 100) : 0;
    const dueCards = workspace.flashcards.filter((c) => c.dueAt <= nowTs).length;
    const flaggedCards = workspace.flashcards.filter((c) => c.flagged).length;

    const cardRows = workspace.subjects
      .map((subj) => {
        const cards = workspace.flashcards.filter((c) => c.subjectId === subj.id);
        return {
          subj,
          total: cards.length,
          mastered: cards.filter((c) => c.box >= 4).length,
          due: cards.filter((c) => c.dueAt <= nowTs).length,
        };
      })
      .filter((r) => r.total > 0);

    // To-do summary
    const todos = workspace.todos.filter((t) => !t.subjectOnly);
    const todosDone = todos.filter((t) => t.done).length;
    const todosDoneToday = todos.filter(
      (t) => t.done && (t.doneAt || '').slice(0, 10) === todayIso
    ).length;
    const todosOpen = todos.filter((t) => !t.done);
    const todosLeftToday = todosOpen.filter(
      (t) => (t.dueDate && t.dueDate <= todayIso) || t.addedToday === todayIso
    ).length;
    const todosOverdue = todosOpen.filter((t) => t.dueDate && t.dueDate < todayIso).length;

    const todoCats: Array<{ key: 'exam' | 'hw' | 'oth'; label: string; color: string }> = [
      { key: 'exam', label: 'Exam & Revision', color: 'var(--e3)' },
      { key: 'hw', label: 'Homework', color: 'var(--e2)' },
      { key: 'oth', label: 'Other', color: 'var(--ok)' },
    ];
    const todoCategoryRows = todoCats
      .map((c) => {
        const all = todos.filter((t) => (t.category || 'oth') === c.key);
        const done = all.filter((t) => t.done).length;
        return { ...c, total: all.length, done };
      })
      .filter((r) => r.total > 0);

    // Recent scores & sessions (Latest 5)
    const recentScores = [...(workspace.paperScores || [])].slice(-5).reverse();
    const recentLogs = [...logs].slice(-5).reverse();

    return {
      syllabusPct,
      totalTopics,
      confCounts,
      topicsLeft,
      earliestExamDays,
      totalMins,
      todayMins,
      thisWeekMins,
      lastWeekMins,
      weeklyPlannedHours,
      nSessions,
      avgSessionMins,
      bestSessionMins,
      currentStreak,
      bestStreak,
      subjectRows,
      totalCards,
      masteredCards,
      fcPct,
      dueCards,
      flaggedCards,
      cardRows,
      todosTotal: todos.length,
      todosDone,
      todosDoneToday,
      todosLeftToday,
      todosOverdue,
      todoCategoryRows,
      recentScores,
      recentLogs,
    };
  }, [workspace]);

  const masteryData = useMemo(() => {
    const nowTs = Date.now();
    const fcById = new Map<string, StudyFlashcard>();
    const fcByNormQ = new Map<string, StudyFlashcard>();
    const fcGroups = new Map<
      string,
      {
        key: string;
        subjectId: string;
        subjectName: string;
        subjectColor: string;
        title: string;
        cards: StudyFlashcard[];
      }
    >();

    for (const fc of workspace.flashcards) {
      fcById.set(fc.id, fc);
      const nq = normalizeAdaptiveQuestion(fc.q);
      if (nq && !fcByNormQ.has(nq)) fcByNormQ.set(nq, fc);
      const subj = subjectById.get(fc.subjectId);
      const subjectName = subj?.name || UNCATEGORIZED_SUBJECT_LABEL;
      const subjectColor = subj?.color || '#64748B';
      const title = (fc.sectionName || 'Core Deck').trim() || 'Core Deck';
      const groupKey = `${subjectName.trim().toLowerCase()}::${title.toLowerCase()}`;
      let g = fcGroups.get(groupKey);
      if (!g) {
        g = { key: groupKey, subjectId: fc.subjectId, subjectName, subjectColor, title, cards: [] };
        fcGroups.set(groupKey, g);
      }
      g.cards.push(fc);
    }

    const buildItem = (params: {
      id: string;
      deckKey: string;
      deckTitle: string;
      subjectId?: string;
      subjectName: string;
      subjectColor: string;
      section: string;
      question: string;
      answer: string;
      fc?: StudyFlashcard;
    }): MasteryItemRow => {
      const canonicalIds = {
        learningItemId: params.fc?.learningItemId,
        sourceMcqDeckId: params.fc?.sourceMcqDeckId,
        sourceMcqCardId: params.fc?.sourceMcqCardId,
      };
      const { rec } = findAdaptiveRecord(
        {
          ...canonicalIds,
          subjectName: params.subjectName,
          section: params.section,
          question: params.question,
        },
        memoryMap
      );
      const { stage, score } = resolveCardGlobalStage({
        ...canonicalIds,
        question: params.question,
        subjectName: params.subjectName,
        section: params.section,
        flashcardBox: params.fc?.box,
        memoryMap,
      });
      const reps = rec ? rec.reps : params.fc?.reps || 0;
      const lapses = rec ? rec.lapses : params.fc?.lapses || 0;
      const correctCount = rec
        ? rec.correctCount ?? Math.max(0, rec.reps - rec.lapses)
        : Math.max(0, (params.fc?.reps || 0) - (params.fc?.lapses || 0));
      const accuracy = reps > 0 ? Math.min(100, Math.round((correctCount / reps) * 100)) : null;
      const retrievabilityPct = rec ? Math.round(computeRetrievability(rec, nowTs) * 100) : null;
      const nextDueAt = rec ? rec.nextDueAt : params.fc?.dueAt;
      const isUnseen = reps === 0;
      const isDue = !isUnseen && typeof nextDueAt === 'number' && nextDueAt <= nowTs;
      const isWeak = !isUnseen && (score < 40 || (lapses > 0 && score < 65));
      return {
        id: params.id,
        deckKey: params.deckKey,
        deckTitle: params.deckTitle,
        subjectId: params.subjectId,
        subjectName: params.subjectName,
        subjectColor: params.subjectColor,
        section: params.section,
        question: params.question,
        answer: params.answer,
        questionPlain: stripInlineRichTags(params.question || '').trim(),
        answerPlain: stripInlineRichTags(params.answer || '').trim(),
        score,
        stage,
        reps,
        correctCount,
        lapses,
        accuracy,
        retrievabilityPct,
        nextDueAt,
        dueLabel: formatDueLabel(nextDueAt, reps, nowTs),
        isUnseen,
        isDue,
        isWeak,
        lastSeenAt: rec?.lastSeenAt || 0,
      };
    };

    const summarizeDeck = (
      base: Omit<
        MasteryDeckEntry,
        'avgScore' | 'seenCount' | 'masteredCount' | 'dueCount' | 'weakCount' | 'stageCounts' | 'unseenCount'
      >
    ): MasteryDeckEntry => {
      const stageCounts: Record<AdaptiveStage, number> = { 1: 0, 2: 0, 3: 0, 4: 0 };
      let scoreSum = 0;
      let seenCount = 0;
      let masteredCount = 0;
      let dueCount = 0;
      let weakCount = 0;
      let unseenCount = 0;
      for (const it of base.items) {
        scoreSum += it.score;
        stageCounts[it.stage] += 1;
        if (it.isUnseen) unseenCount += 1;
        else seenCount += 1;
        if (it.stage === 4) masteredCount += 1;
        if (it.isDue) dueCount += 1;
        if (it.isWeak) weakCount += 1;
      }
      const avgScore = base.items.length > 0 ? Math.round(scoreSum / base.items.length) : 0;
      return {
        ...base,
        avgScore,
        seenCount,
        masteredCount,
        dueCount,
        weakCount,
        stageCounts,
        unseenCount,
      };
    };

    const consumedFcKeys = new Set<string>();
    const decks: MasteryDeckEntry[] = [];

    for (const mcq of mcqDecks) {
      const subjectName = (mcq.subject || '').trim() || UNCATEGORIZED_SUBJECT_LABEL;
      const subj = subjectByNameLower.get(subjectName.toLowerCase());
      const subjectId = subj?.id;
      const subjectColor = subj?.color || (subj ? 'var(--e3)' : '#64748B');
      const matchKey = `${subjectName.toLowerCase()}::${mcq.title.trim().toLowerCase()}`;
      const matchedFcGroup = fcGroups.get(matchKey);
      if (matchedFcGroup) consumedFcKeys.add(matchKey);

      const loadedCards = mcqCardsByDeckId[mcq.id];
      const cardsLoaded = Array.isArray(loadedCards);
      const deckKey = `mcq::${mcq.id}`;
      const items: MasteryItemRow[] = [];
      const seenNormQ = new Set<string>();

      if (cardsLoaded) {
        for (const c of loadedCards) {
          const nq = normalizeAdaptiveQuestion(c.question);
          const mcLid =
            c.learningItemId?.trim() ||
            (mcq.id && c.cardId ? `li:${mcq.id}:${c.cardId}` : '');
          if (mcLid) seenNormQ.add(mcLid);
          if (nq) seenNormQ.add(nq);
          const fc =
            (mcLid
              ? matchedFcGroup?.cards.find((f) => f.learningItemId === mcLid)
              : undefined) ||
            (c.cardId
              ? matchedFcGroup?.cards.find(
                  (f) => f.sourceMcqDeckId === mcq.id && f.sourceMcqCardId === c.cardId
                ) || fcById.get(c.cardId)
              : undefined) ||
            (nq ? fcByNormQ.get(nq) : undefined);
          items.push(
            buildItem({
              id: `${deckKey}::${c.id}`,
              deckKey,
              deckTitle: mcq.title,
              subjectId: subjectId || fc?.subjectId,
              subjectName,
              subjectColor,
              section: c.section || mcq.title,
              question: c.question,
              answer: c.answer,
              fc:
                fc ||
                (mcLid
                  ? ({
                      id: '',
                      subjectId: subjectId || '',
                      sectionName: c.section || mcq.title,
                      q: c.question,
                      a: c.answer,
                      box: 1,
                      dueAt: 0,
                      flagged: false,
                      createdAt: '',
                      learningItemId: mcLid,
                      sourceMcqDeckId: mcq.id,
                      sourceMcqCardId: c.cardId,
                    } as StudyFlashcard)
                  : undefined),
            })
          );
        }
      }

      if (matchedFcGroup) {
        for (const fc of matchedFcGroup.cards) {
          const nq = normalizeAdaptiveQuestion(fc.q);
          if (nq && seenNormQ.has(nq)) continue;
          if (nq) seenNormQ.add(nq);
          items.push(
            buildItem({
              id: `${deckKey}::fc::${fc.id}`,
              deckKey,
              deckTitle: mcq.title,
              subjectId: fc.subjectId,
              subjectName,
              subjectColor,
              section: fc.sectionName || mcq.title,
              question: fc.q,
              answer: fc.a,
              fc,
            })
          );
        }
      }

      decks.push(
        summarizeDeck({
          key: deckKey,
          mcqDeckId: mcq.id,
          title: mcq.title,
          sourceLabel: matchedFcGroup ? 'MCQ + Flashcards' : 'MCQ',
          subjectId: subjectId || matchedFcGroup?.subjectId,
          subjectName,
          subjectColor,
          cardsLoaded,
          expectedCount: cardsLoaded
            ? items.length
            : Math.max(mcq.cardCount || 0, matchedFcGroup?.cards.length || 0),
          items,
        })
      );
    }

    for (const group of fcGroups.values()) {
      if (consumedFcKeys.has(group.key)) continue;
      const deckKey = `fc::${group.key}`;
      const items = group.cards.map((fc) =>
        buildItem({
          id: `${deckKey}::${fc.id}`,
          deckKey,
          deckTitle: group.title,
          subjectId: fc.subjectId,
          subjectName: group.subjectName,
          subjectColor: group.subjectColor,
          section: fc.sectionName || group.title,
          question: fc.q,
          answer: fc.a,
          fc,
        })
      );
      decks.push(
        summarizeDeck({
          key: deckKey,
          title: group.title,
          sourceLabel: 'Flashcards',
          subjectId: group.subjectId,
          subjectName: group.subjectName,
          subjectColor: group.subjectColor,
          cardsLoaded: true,
          expectedCount: items.length,
          items,
        })
      );
    }

    const allItems = decks.flatMap((d) => d.items);
    const stageCounts: Record<AdaptiveStage, number> = { 1: 0, 2: 0, 3: 0, 4: 0 };
    let scoreSum = 0;
    let seenCount = 0;
    let dueCount = 0;
    let weakCount = 0;
    let totalReps = 0;
    let totalCorrect = 0;
    let totalLapses = 0;
    for (const it of allItems) {
      stageCounts[it.stage] += 1;
      scoreSum += it.score;
      if (!it.isUnseen) seenCount += 1;
      if (it.isDue) dueCount += 1;
      if (it.isWeak) weakCount += 1;
      totalReps += it.reps;
      totalCorrect += it.correctCount;
      totalLapses += it.lapses;
    }

    const subjectOptions = Array.from(
      new Set(decks.map((d) => d.subjectName))
    ).sort((a, b) => a.localeCompare(b));

    const unloadedDeckCount = decks.filter((d) => !d.cardsLoaded && d.expectedCount > 0).length;

    return {
      decks,
      allItems,
      subjectOptions,
      unloadedDeckCount,
      totalLoadedItems: allItems.length,
      avgScore: allItems.length > 0 ? Math.round(scoreSum / allItems.length) : 0,
      seenCount,
      dueCount,
      weakCount,
      stageCounts,
      overallAccuracy:
        totalReps > 0 ? Math.min(100, Math.round((totalCorrect / totalReps) * 100)) : null,
      totalLapses,
    };
  }, [workspace.flashcards, mcqDecks, mcqCardsByDeckId, memoryMap, subjectById, subjectByNameLower]);

  const filteredDecks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = masteryData.decks
      .filter((d) => subjectFilter === 'ALL' || d.subjectName === subjectFilter)
      .map((d) => {
        const titleMatches =
          !q ||
          d.title.toLowerCase().includes(q) ||
          d.subjectName.toLowerCase().includes(q);
        const matchingItems = d.items.filter((it) => {
          if (!matchesStatusFilter(it, statusFilter)) return false;
          if (!q || titleMatches) return true;
          return (
            it.questionPlain.toLowerCase().includes(q) ||
            it.answerPlain.toLowerCase().includes(q) ||
            it.section.toLowerCase().includes(q)
          );
        });
        return {
          deck: d,
          matchingItems: sortItems(matchingItems, sortBy),
          titleMatches,
        };
      })
      .filter(({ deck, matchingItems, titleMatches }) => {
        if (!deck.cardsLoaded) {
          return statusFilter === 'all' && (!q || titleMatches);
        }
        if (statusFilter === 'all' && !q) return true;
        return matchingItems.length > 0;
      });

    if (sortBy === 'alpha') {
      list.sort((a, b) => a.deck.title.localeCompare(b.deck.title));
    } else if (sortBy === 'mastered') {
      list.sort((a, b) => b.deck.avgScore - a.deck.avgScore);
    } else if (sortBy === 'due') {
      list.sort((a, b) => b.deck.dueCount - a.deck.dueCount || a.deck.avgScore - b.deck.avgScore);
    } else {
      list.sort((a, b) => {
        if (a.deck.weakCount !== b.deck.weakCount) return b.deck.weakCount - a.deck.weakCount;
        if ((a.deck.seenCount > 0) !== (b.deck.seenCount > 0)) {
          return a.deck.seenCount > 0 ? -1 : 1;
        }
        return a.deck.avgScore - b.deck.avgScore;
      });
    }
    return list;
  }, [masteryData.decks, subjectFilter, statusFilter, searchQuery, sortBy]);

  const filteredFlatItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const matched = masteryData.allItems.filter((it) => {
      if (subjectFilter !== 'ALL' && it.subjectName !== subjectFilter) return false;
      if (!matchesStatusFilter(it, statusFilter)) return false;
      if (!q) return true;
      return (
        it.questionPlain.toLowerCase().includes(q) ||
        it.answerPlain.toLowerCase().includes(q) ||
        it.deckTitle.toLowerCase().includes(q) ||
        it.subjectName.toLowerCase().includes(q)
      );
    });
    return sortItems(matched, sortBy);
  }, [masteryData.allItems, subjectFilter, statusFilter, searchQuery, sortBy]);

  const toggleDeckExpanded = (deck: MasteryDeckEntry) => {
    const willOpen = !expandedDeckKeys[deck.key];
    setExpandedDeckKeys((prev) => ({ ...prev, [deck.key]: willOpen }));
    if (willOpen && deck.mcqDeckId && !deck.cardsLoaded) {
      void ensureDeckCardsLoaded(deck.mcqDeckId);
    }
  };

  const summaryLine = `${stats.syllabusPct}% syllabus · ${(stats.totalMins / 60).toFixed(
    1
  )}h revised · ${stats.masteredCards}/${stats.totalCards} flashcards`;

  const totalForBar = Math.max(1, masteryData.totalLoadedItems);
  const renderItemRow = (item: MasteryItemRow, showDeckMeta: boolean) => (
    <div
      key={item.id}
      className="flex flex-col justify-between gap-2 px-5 py-2.5 text-[13px] sm:flex-row sm:items-center sm:gap-4"
    >
      <div className="min-w-0 flex-1">
        <div className="font-medium leading-snug text-[var(--ink)]">
          {renderRichInline(item.question, { hideHighlights: true })}
        </div>
        <div className="mt-0.5 truncate text-xs text-[var(--mute)]">
          {showDeckMeta ? (
            <>
              <span className="font-medium text-[var(--ink)]/75">{item.subjectName}</span>
              {' · '}
              <span>{item.deckTitle}</span>
              {' · '}
            </>
          ) : null}
          <span>{item.answerPlain || '—'}</span>
        </div>
      </div>
      <div className="font-mono-num flex shrink-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-xs sm:justify-end">
        <span className={`font-bold ${scoreToneClass(item)}`}>{item.score}/100</span>
        <span className="text-[var(--ink)]/80">
          Box {item.stage} · {ADAPTIVE_STAGE_META[item.stage].short}
        </span>
        <span className="text-[var(--mute)]">
          {item.accuracy !== null
            ? `${item.accuracy}% (${item.correctCount}/${item.reps}${
                item.lapses > 0 ? ` · ${item.lapses}L` : ''
              })`
            : '0 reps'}
        </span>
        <span
          className={
            item.isDue
              ? 'font-semibold text-[var(--bad)]'
              : item.isUnseen
              ? 'text-[var(--mute)]'
              : 'text-[var(--ink)]/75'
          }
          title={
            item.retrievabilityPct !== null
              ? `Estimated memory recall: ${item.retrievabilityPct}%`
              : undefined
          }
        >
          {item.dueLabel}
        </span>
      </div>
    </div>
  );

  return (
    <div className="h-full overflow-y-auto bg-[var(--bg)]">
      <div className="mx-auto max-w-[880px] space-y-5 px-4 py-7 sm:px-6">
        {/* Original Editorial Header */}
        <div className="flex flex-wrap items-end justify-between gap-3 pb-1">
          <div>
            <h1 className="font-display text-2xl font-extrabold text-[var(--ink)] sm:text-[26px]">
              Account &amp; Study Stats
            </h1>
            <div className="font-mono-num mt-0.5 text-[13px] text-[var(--mute)]">
              {summaryLine}
            </div>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('home')}
            className="sd-btn px-3.5 py-1.5 text-xs whitespace-nowrap shrink-0"
          >
            Add Progress charts to Home
          </button>
        </div>

        {/* 1. Study Activity & Pace */}
        <section className="sd-card overflow-hidden">
          <div className="flex items-center justify-between gap-3 border-b border-[var(--line)] px-5 py-3.5">
            <h2 className="font-display text-[15px] font-bold text-[var(--ink)]">
              Study Activity &amp; Pace
            </h2>
            <span className="font-mono-num text-xs text-[var(--mute)]">
              {stats.earliestExamDays !== null
                ? stats.earliestExamDays > 0
                  ? `${stats.earliestExamDays} days to next exam`
                  : 'Exam period'
                : 'No exam date set'}
            </span>
          </div>
          <div className="divide-y divide-[var(--line)] text-[13px]">
            <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-2.5">
              <span className="text-[var(--mute)]">Syllabus readiness</span>
              <span className="font-mono-num font-semibold text-[var(--ink)]">
                {stats.syllabusPct}% ({stats.confCounts[3]} mastered · {stats.confCounts[2]} alright ·{' '}
                {stats.confCounts[1]} weak · {stats.confCounts[0]} unstarted)
              </span>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-2.5">
              <span className="text-[var(--mute)]">Remaining pace</span>
              <span className="font-mono-num font-semibold text-[var(--ink)]">
                {stats.topicsLeft} topics left
                {stats.earliestExamDays !== null && stats.earliestExamDays > 0
                  ? ` (~${(stats.topicsLeft / stats.earliestExamDays).toFixed(1)}/day)`
                  : ''}
              </span>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-2.5">
              <span className="text-[var(--mute)]">Total time revised</span>
              <span className="font-mono-num font-semibold text-[var(--ink)]">
                {(stats.totalMins / 60).toFixed(1)} h ({stats.todayMins} min today)
              </span>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-2.5">
              <span className="text-[var(--mute)]">This week</span>
              <span className="font-mono-num font-semibold text-[var(--ink)]">
                {(stats.thisWeekMins / 60).toFixed(1)} h / {stats.weeklyPlannedHours.toFixed(1)} h
                planned
                {stats.lastWeekMins > 0
                  ? ` (${stats.thisWeekMins >= stats.lastWeekMins ? '+' : '-'}${Math.abs(
                      stats.thisWeekMins - stats.lastWeekMins
                    )}m vs last wk)`
                  : ''}
              </span>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-2.5">
              <span className="text-[var(--mute)]">Sessions &amp; streak</span>
              <span className="font-mono-num font-semibold text-[var(--ink)]">
                {stats.nSessions} sessions (avg {stats.avgSessionMins}m, best {stats.bestSessionMins}
                m) · {stats.currentStreak}d streak (best {stats.bestStreak}d)
              </span>
            </div>
          </div>
        </section>

        {/* 2. Subjects (weakest first) */}
        <section className="sd-card overflow-hidden">
          <div className="flex items-center justify-between gap-3 border-b border-[var(--line)] px-5 py-3.5">
            <h2 className="font-display text-[15px] font-bold text-[var(--ink)]">
              Subjects (weakest first)
            </h2>
            <span className="font-mono-num text-xs text-[var(--mute)]">
              {workspace.subjects.length} active
            </span>
          </div>
          <div className="divide-y divide-[var(--line)] text-[13px]">
            {stats.subjectRows.length === 0 ? (
              <button
                type="button"
                onClick={() => onNavigate('subjects')}
                className="flex w-full cursor-pointer items-center justify-between px-5 py-3 text-left hover:bg-[var(--bg)]"
              >
                <span className="text-[var(--mute)]">No active subjects</span>
                <span className="font-semibold text-[var(--e3)]">Add Subjects →</span>
              </button>
            ) : (
              stats.subjectRows.map((row) => {
                const cd = row.examDays !== null ? formatExamCountdown(row.examDays) : null;
                return (
                  <div
                    key={row.subj.id}
                    className="flex flex-wrap items-center justify-between gap-2.5 px-5 py-2.5 transition-colors hover:bg-[var(--bg)]"
                  >
                    <button
                      type="button"
                      onClick={() => onNavigate('notes', { subjectId: row.subj.id })}
                      className="flex min-w-0 flex-1 cursor-pointer items-center justify-between gap-3 text-left"
                    >
                      <span className="flex min-w-0 items-center gap-2 font-bold text-[var(--ink)]">
                        <span
                          className="h-2.5 w-2.5 shrink-0 rounded-full"
                          style={{ backgroundColor: row.subj.color }}
                          aria-hidden="true"
                        />
                        <span className="truncate">{row.subj.name}</span>
                      </span>
                      <span className="font-mono-num shrink-0 font-semibold text-[var(--ink)]">
                        {row.pct !== null ? `${row.pct}%` : '—'} · {row.mastered}/{row.total} topics ·{' '}
                        {row.mins}m
                        {cd && (
                          <>
                            {' '}
                            ·{' '}
                            <span className={cd.urgent ? 'text-[var(--bad)]' : 'text-[var(--mute)]'}>
                              {cd.text}
                            </span>
                          </>
                        )}
                      </span>
                    </button>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => onNavigate('notes', { subjectId: row.subj.id })}
                        className="sd-btn px-2 py-1 text-[11px] whitespace-nowrap"
                      >
                        Notes
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          onNavigate('practice', {
                            subjectId: row.subj.id,
                            practiceMode: 'library',
                          })
                        }
                        className="sd-btn px-2 py-1 text-[11px] font-semibold text-[var(--e3)] whitespace-nowrap"
                      >
                        Practice
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </section>

        {/* 3. Detailed MCQ Decks, Questions & Cards Mastery */}
        <section className="sd-card overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--line)] px-5 py-3.5">
            <div>
              <h2 className="font-display text-[15px] font-bold text-[var(--ink)]">
                MCQ Decks, Questions &amp; Cards
              </h2>
              <p className="mt-0.5 text-xs text-[var(--mute)]">
                Shared mastery across Live Quiz, Monster Brawl, Practice, and Flashcards
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('practice')}
              className="sd-btn px-3 py-1 text-xs whitespace-nowrap"
            >
              Open Practice
            </button>
          </div>

          {/* Summary Metrics */}
          <div className="grid grid-cols-2 divide-x divide-y divide-[var(--line)] border-b border-[var(--line)] text-[13px] sm:grid-cols-4 sm:divide-y-0">
            <div className="px-4 py-3">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--mute)]">
                Avg Mastery
              </div>
              <div className="font-mono-num mt-0.5 text-lg font-extrabold text-[var(--ink)]">
                {masteryData.totalLoadedItems > 0 ? `${masteryData.avgScore}/100` : '—'}
              </div>
              <div className="font-mono-num text-[11px] text-[var(--mute)]">
                {masteryData.seenCount}/{masteryData.totalLoadedItems} studied
              </div>
            </div>
            <div
              className="px-4 py-3"
              title="Box 1: Multiple Choice · Box 2: Fill in the Blank · Box 3: Active Recall · Box 4: Mastered"
            >
              <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--mute)]">
                Memory Boxes
              </div>
              <div className="mt-2 flex h-2 w-full overflow-hidden rounded-sm bg-[var(--bg)]">
                {masteryData.stageCounts[4] > 0 && (
                  <div
                    className="h-full bg-[var(--ok)]"
                    style={{ width: `${(masteryData.stageCounts[4] / totalForBar) * 100}%` }}
                  />
                )}
                {masteryData.stageCounts[3] > 0 && (
                  <div
                    className="h-full bg-[var(--e3)]"
                    style={{ width: `${(masteryData.stageCounts[3] / totalForBar) * 100}%` }}
                  />
                )}
                {masteryData.stageCounts[2] > 0 && (
                  <div
                    className="h-full bg-[var(--e2)]"
                    style={{ width: `${(masteryData.stageCounts[2] / totalForBar) * 100}%` }}
                  />
                )}
                {masteryData.stageCounts[1] > 0 && (
                  <div
                    className="h-full bg-[var(--line)]"
                    style={{ width: `${(masteryData.stageCounts[1] / totalForBar) * 100}%` }}
                  />
                )}
              </div>
              <div className="font-mono-num mt-1.5 text-[11px] text-[var(--mute)]">
                B1 {masteryData.stageCounts[1]} · B2 {masteryData.stageCounts[2]} · B3{' '}
                {masteryData.stageCounts[3]} · B4 {masteryData.stageCounts[4]}
              </div>
            </div>
            <div className="px-4 py-3">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--mute)]">
                Due &amp; Weak
              </div>
              <div className="font-mono-num mt-0.5 text-lg font-extrabold text-[var(--ink)]">
                {masteryData.dueCount}{' '}
                <span className="text-xs font-semibold text-[var(--mute)]">due</span>
              </div>
              <div
                className={`font-mono-num text-[11px] ${
                  masteryData.weakCount > 0 ? 'font-semibold text-[var(--bad)]' : 'text-[var(--mute)]'
                }`}
              >
                {masteryData.weakCount} weak items
              </div>
            </div>
            <div className="px-4 py-3">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--mute)]">
                Accuracy
              </div>
              <div className="font-mono-num mt-0.5 text-lg font-extrabold text-[var(--ink)]">
                {masteryData.overallAccuracy !== null ? `${masteryData.overallAccuracy}%` : '—'}
              </div>
              <div className="font-mono-num text-[11px] text-[var(--mute)]">
                {masteryData.totalLapses} lapses
              </div>
            </div>
          </div>

          {/* Filters & View Toggle */}
          <div className="flex flex-wrap items-center gap-2 border-b border-[var(--line)] bg-[var(--bg)] px-4 py-2.5">
            <div className="relative min-w-[170px] flex-1">
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--mute)]"
                aria-hidden="true"
              />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setFlatVisibleLimit(60);
                }}
                placeholder="Search decks or questions…"
                className="w-full rounded-lg border border-[var(--line)] bg-[var(--card)] py-1.5 pl-8 pr-2.5 text-xs text-[var(--ink)] outline-none focus:border-[var(--e3)]"
              />
            </div>
            <select
              aria-label="Filter by subject"
              value={subjectFilter}
              onChange={(e) => setSubjectFilter(e.target.value)}
              className="rounded-lg border border-[var(--line)] bg-[var(--card)] px-2.5 py-1.5 text-xs text-[var(--ink)] outline-none focus:border-[var(--e3)]"
            >
              <option value="ALL">All subjects</option>
              {masteryData.subjectOptions.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
            <select
              aria-label="Filter by status"
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value as MasteryStatusFilter);
                setFlatVisibleLimit(60);
              }}
              className="rounded-lg border border-[var(--line)] bg-[var(--card)] px-2.5 py-1.5 text-xs text-[var(--ink)] outline-none focus:border-[var(--e3)]"
            >
              <option value="all">All statuses</option>
              <option value="weak">Weak</option>
              <option value="due">Due now</option>
              <option value="learning">Learning</option>
              <option value="mastered">Mastered</option>
              <option value="unseen">Unseen</option>
            </select>
            <select
              aria-label="Sort items"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as MasterySortKey)}
              className="rounded-lg border border-[var(--line)] bg-[var(--card)] px-2.5 py-1.5 text-xs text-[var(--ink)] outline-none focus:border-[var(--e3)]"
            >
              <option value="weakest">Weakest first</option>
              <option value="due">Due soonest</option>
              <option value="mastered">Highest mastery</option>
              <option value="alpha">A–Z</option>
            </select>
            <div className="inline-flex overflow-hidden rounded-lg border border-[var(--line)] bg-[var(--card)] text-xs">
              <button
                type="button"
                aria-pressed={masteryView === 'decks'}
                onClick={() => setMasteryView('decks')}
                className={`cursor-pointer px-2.5 py-1.5 font-semibold transition-colors ${
                  masteryView === 'decks'
                    ? 'bg-[var(--e3)] text-white'
                    : 'text-[var(--mute)] hover:text-[var(--ink)]'
                }`}
              >
                By Deck
              </button>
              <button
                type="button"
                aria-pressed={masteryView === 'items'}
                onClick={() => setMasteryView('items')}
                className={`cursor-pointer border-l border-[var(--line)] px-2.5 py-1.5 font-semibold transition-colors ${
                  masteryView === 'items'
                    ? 'bg-[var(--e3)] text-white'
                    : 'text-[var(--mute)] hover:text-[var(--ink)]'
                }`}
              >
                All Items
              </button>
            </div>
          </div>

          {masteryData.decks.length === 0 ? (
            <div className="flex items-center justify-between px-5 py-4 text-[13px]">
              <span className="text-[var(--mute)]">
                No MCQ decks or flashcards yet. Create or import a deck to track mastery.
              </span>
              <button
                type="button"
                onClick={() => onNavigate('practice')}
                className="shrink-0 cursor-pointer font-semibold text-[var(--e3)]"
              >
                Go to Practice →
              </button>
            </div>
          ) : masteryView === 'decks' ? (
            filteredDecks.length === 0 ? (
              <div className="px-5 py-4 text-[13px] text-[var(--mute)]">
                No decks match the current filters.
              </div>
            ) : (
              <div className="divide-y divide-[var(--line)]">
                {filteredDecks.map(({ deck, matchingItems }) => {
                  const isExpanded = Boolean(expandedDeckKeys[deck.key]);
                  const isLoading = Boolean(deck.mcqDeckId && loadingDeckIds[deck.mcqDeckId]);
                  const barTotal = Math.max(1, deck.items.length);
                  const limit = deckVisibleLimits[deck.key] || 40;
                  const visibleItems = matchingItems.slice(0, limit);
                  return (
                    <div key={deck.key}>
                      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 transition-colors hover:bg-[var(--bg)] sm:px-5">
                        <button
                          type="button"
                          onClick={() => toggleDeckExpanded(deck)}
                          aria-expanded={isExpanded}
                          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
                        >
                          {isExpanded ? (
                            <ChevronDown className="h-4 w-4 shrink-0 text-[var(--mute)]" aria-hidden="true" />
                          ) : (
                            <ChevronRight className="h-4 w-4 shrink-0 text-[var(--mute)]" aria-hidden="true" />
                          )}
                          <span
                            className="h-2 w-2 shrink-0 rounded-full"
                            style={{ backgroundColor: deck.subjectColor }}
                            aria-hidden="true"
                          />
                          <span className="truncate text-[13px] font-bold text-[var(--ink)]">
                            {deck.title}
                          </span>
                          <span className="hidden shrink-0 text-[11px] text-[var(--mute)] sm:inline">
                            {deck.subjectName} · {deck.sourceLabel}
                          </span>
                        </button>

                        <div className="flex shrink-0 items-center gap-3 pl-6 sm:pl-0">
                          {deck.cardsLoaded ? (
                            <>
                              <div
                                className="hidden h-1.5 w-20 overflow-hidden rounded-sm bg-[var(--bg)] md:flex"
                                title={`B1 ${deck.stageCounts[1]} · B2 ${deck.stageCounts[2]} · B3 ${deck.stageCounts[3]} · B4 ${deck.stageCounts[4]}`}
                              >
                                {deck.stageCounts[4] > 0 && (
                                  <div
                                    className="h-full bg-[var(--ok)]"
                                    style={{ width: `${(deck.stageCounts[4] / barTotal) * 100}%` }}
                                  />
                                )}
                                {deck.stageCounts[3] > 0 && (
                                  <div
                                    className="h-full bg-[var(--e3)]"
                                    style={{ width: `${(deck.stageCounts[3] / barTotal) * 100}%` }}
                                  />
                                )}
                                {deck.stageCounts[2] > 0 && (
                                  <div
                                    className="h-full bg-[var(--e2)]"
                                    style={{ width: `${(deck.stageCounts[2] / barTotal) * 100}%` }}
                                  />
                                )}
                                {deck.stageCounts[1] - deck.unseenCount > 0 && (
                                  <div
                                    className="h-full bg-[var(--bad)]/60"
                                    style={{
                                      width: `${
                                        ((deck.stageCounts[1] - deck.unseenCount) / barTotal) * 100
                                      }%`,
                                    }}
                                  />
                                )}
                                {deck.unseenCount > 0 && (
                                  <div
                                    className="h-full bg-[var(--line)]"
                                    style={{ width: `${(deck.unseenCount / barTotal) * 100}%` }}
                                  />
                                )}
                              </div>
                              <span className="font-mono-num text-xs font-semibold text-[var(--ink)]">
                                {deck.avgScore}/100 · {deck.masteredCount}/{deck.expectedCount}
                                {deck.dueCount > 0 ? ` · ${deck.dueCount} due` : ''}
                                {deck.weakCount > 0 && (
                                  <>
                                    {' · '}
                                    <span className="text-[var(--bad)]">{deck.weakCount} weak</span>
                                  </>
                                )}
                              </span>
                            </>
                          ) : (
                            <span className="font-mono-num text-xs text-[var(--mute)]">
                              {isLoading ? 'Loading…' : `${deck.expectedCount} cards · expand`}
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={() =>
                              onNavigate('practice', {
                                subjectId: deck.subjectId || UNCATEGORIZED_SUBJECT_ID,
                                practiceMode:
                                  deck.sourceLabel === 'Flashcards' ? 'flashcards' : 'library',
                              })
                            }
                            className="sd-btn px-2.5 py-1 text-[11px] whitespace-nowrap"
                          >
                            {deck.sourceLabel === 'Flashcards' ? 'Review' : 'Practice'}
                          </button>
                        </div>
                      </div>

                      {isExpanded && (
                        <div className="divide-y divide-[var(--line)] border-t border-[var(--line)] bg-[var(--bg)]/55">
                          {isLoading && deck.items.length === 0 ? (
                            <div className="px-5 py-3 text-xs text-[var(--mute)]">
                              Loading questions…
                            </div>
                          ) : visibleItems.length === 0 ? (
                            <div className="px-5 py-3 text-xs text-[var(--mute)]">
                              {deck.items.length === 0
                                ? 'No cards in this deck.'
                                : 'No questions in this deck match the current filters.'}
                            </div>
                          ) : (
                            <>
                              {visibleItems.map((it) => renderItemRow(it, false))}
                              {matchingItems.length > limit && (
                                <div className="px-5 py-2 text-center">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setDeckVisibleLimits((prev) => ({
                                        ...prev,
                                        [deck.key]: limit + 40,
                                      }))
                                    }
                                    className="cursor-pointer text-xs font-semibold text-[var(--e3)] hover:underline"
                                  >
                                    Show more ({matchingItems.length - limit} remaining)
                                  </button>
                                </div>
                              )}
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )
          ) : (
            <div className="divide-y divide-[var(--line)]">
              {Object.keys(loadingDeckIds).length > 0 && (
                <div className="px-5 py-2 text-xs text-[var(--mute)]">
                  Loading remaining MCQ decks…
                </div>
              )}
              {filteredFlatItems.length === 0 ? (
                <div className="px-5 py-4 text-[13px] text-[var(--mute)]">
                  No questions or cards match the current filters.
                </div>
              ) : (
                <>
                  {filteredFlatItems
                    .slice(0, flatVisibleLimit)
                    .map((it) => renderItemRow(it, true))}
                  {filteredFlatItems.length > flatVisibleLimit && (
                    <div className="px-5 py-2.5 text-center">
                      <button
                        type="button"
                        onClick={() => setFlatVisibleLimit((n) => n + 60)}
                        className="cursor-pointer text-xs font-semibold text-[var(--e3)] hover:underline"
                      >
                        Show more ({filteredFlatItems.length - flatVisibleLimit} remaining)
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {masteryView === 'decks' &&
            masteryData.unloadedDeckCount > 0 &&
            statusFilter === 'all' &&
            !searchQuery.trim() && (
              <div className="border-t border-[var(--line)] bg-[var(--bg)] px-5 py-2 text-[11px] text-[var(--mute)]">
                Expand a deck or switch to All Items to load scores for{' '}
                {masteryData.unloadedDeckCount} cloud deck
                {masteryData.unloadedDeckCount === 1 ? '' : 's'}.
              </div>
            )}
        </section>

        {/* 4. Flashcards */}
        <section className="sd-card overflow-hidden">
          <div className="flex items-center justify-between gap-3 border-b border-[var(--line)] px-5 py-3.5">
            <h2 className="font-display text-[15px] font-bold text-[var(--ink)]">Flashcards</h2>
            <button
              type="button"
              onClick={() => onNavigate('practice', { practiceMode: 'flashcards' })}
              className="sd-btn px-3 py-1 text-xs whitespace-nowrap"
            >
              Open Flashcards
            </button>
          </div>
          <div className="divide-y divide-[var(--line)] text-[13px]">
            <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-2.5">
              <span className="text-[var(--mute)]">Overall deck mastery</span>
              <span className="font-mono-num font-semibold text-[var(--ink)]">
                {stats.fcPct}% · {stats.masteredCards}/{stats.totalCards} mastered · {stats.dueCards}{' '}
                due · {stats.flaggedCards} flagged
              </span>
            </div>
            {stats.cardRows.map((row) => (
              <button
                key={row.subj.id}
                type="button"
                onClick={() =>
                  onNavigate('practice', {
                    subjectId: row.subj.id,
                    practiceMode: 'flashcards',
                  })
                }
                className="flex w-full cursor-pointer items-center justify-between gap-3 px-5 py-2.5 text-left transition-colors hover:bg-[var(--bg)]"
              >
                <span className="text-[var(--ink)]">{row.subj.name}</span>
                <span className="font-mono-num font-semibold text-[var(--ink)]">
                  {row.mastered}/{row.total} mastered · {row.due} due
                </span>
              </button>
            ))}
          </div>
        </section>

        {/* 5. To-do List */}
        <section className="sd-card overflow-hidden">
          <div className="flex items-center justify-between gap-3 border-b border-[var(--line)] px-5 py-3.5">
            <h2 className="font-display text-[15px] font-bold text-[var(--ink)]">To-do List</h2>
            <button
              type="button"
              onClick={() => onNavigate('planner', { plannerTab: 'todo' })}
              className="sd-btn px-3 py-1 text-xs whitespace-nowrap"
            >
              Open To-do
            </button>
          </div>
          <div className="divide-y divide-[var(--line)] text-[13px]">
            <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-2.5">
              <span className="text-[var(--mute)]">Tasks summary</span>
              <span className="font-mono-num font-semibold text-[var(--ink)]">
                {stats.todosDone}/{stats.todosTotal} done · {stats.todosDoneToday} today ·{' '}
                {stats.todosLeftToday} left
                {stats.todosOverdue > 0 ? ` · ${stats.todosOverdue} overdue` : ''}
              </span>
            </div>
            {stats.todoCategoryRows.map((cat) => (
              <button
                key={cat.key}
                type="button"
                onClick={() => onNavigate('planner', { plannerTab: 'todo' })}
                className="flex w-full cursor-pointer items-center justify-between gap-3 px-5 py-2.5 text-left transition-colors hover:bg-[var(--bg)]"
              >
                <span className="flex items-center gap-2 text-[var(--ink)]">
                  <span
                    className="h-2 w-2 shrink-0 rounded-sm"
                    style={{ backgroundColor: cat.color }}
                    aria-hidden="true"
                  />
                  <span>{cat.label}</span>
                </span>
                <span className="font-mono-num font-semibold text-[var(--ink)]">
                  {cat.done}/{cat.total} done
                </span>
              </button>
            ))}
          </div>
        </section>

        {/* 6. Recent Activity */}
        {(stats.recentScores.length > 0 || stats.recentLogs.length > 0) && (
          <section className="sd-card overflow-hidden">
            <div className="flex items-center justify-between gap-3 border-b border-[var(--line)] px-5 py-3.5">
              <h2 className="font-display text-[15px] font-bold text-[var(--ink)]">
                Recent Activity
              </h2>
              <span className="text-xs text-[var(--mute)]">Latest 5</span>
            </div>
            <div className="divide-y divide-[var(--line)] text-[13px]">
              {stats.recentScores.map((sc) => {
                const pct = sc.total > 0 ? Math.round((sc.mark / sc.total) * 100) : 0;
                const subjName = sc.subjectId
                  ? subjectById.get(sc.subjectId)?.name || 'Subject'
                  : 'Past Paper';
                return (
                  <div
                    key={sc.id}
                    className="flex flex-wrap items-center justify-between gap-2 px-5 py-2.5"
                  >
                    <span className="text-[var(--mute)]">
                      {subjName} · {sc.paper}
                    </span>
                    <span
                      className={`font-mono-num font-bold ${
                        pct >= 80
                          ? 'text-[var(--ok)]'
                          : pct >= 60
                          ? 'text-[var(--e2)]'
                          : 'text-[var(--bad)]'
                      }`}
                    >
                      {sc.mark}/{sc.total} ({pct}%)
                    </span>
                  </div>
                );
              })}

              {stats.recentLogs.map((log) => {
                const subjName = log.subjectId
                  ? subjectById.get(log.subjectId)?.name || 'Subject'
                  : 'General Study';
                return (
                  <div
                    key={log.id}
                    className="flex flex-wrap items-center justify-between gap-2 px-5 py-2.5"
                  >
                    <span className="text-[var(--mute)]">
                      {log.date}
                      {log.time ? ` ${log.time}` : ''} · {subjName}
                    </span>
                    <span className="font-mono-num font-semibold text-[var(--ink)]">
                      {log.mins} min
                      {log.kind ? ` · ${log.kind === 'pomo' ? 'pomodoro' : log.kind}` : ''}
                    </span>
                  </div>
                );
              })}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
