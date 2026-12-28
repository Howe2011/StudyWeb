import { CalendarStudyBlock, PlannerGroupItem, StudySubject, TodoTaskItem } from '../types';

export const PLANNER_GROUP_SWATCHES = [
  '#0D9488', // Teal
  '#2563EB', // Blue
  '#7C3AED', // Violet
  '#DB2777', // Pink
  '#EA580C', // Orange
  '#059669', // Emerald
  '#0284C7', // Sky
  '#4F46E5', // Indigo
  '#B45309', // Amber
  '#DC2626', // Crimson
];

export const DEFAULT_PLANNER_GROUPS: PlannerGroupItem[] = [
  { id: 'hw', name: 'Homework', color: '#0D9488' },
  { id: 'oth', name: 'Other', color: '#2563EB' },
];

export const EXAM_GROUP_STYLE = {
  id: 'exam',
  name: 'Exam',
  bg: '#FDE047',
  text: '#111827',
  border: '#111827',
  accent: '#CA8A04',
} as const;

export const PRACTICE_TITLE_RE = /\bpracti[cs](?:e|es|ed|ing)\b/i;

export const TEST_EXAM_TITLE_RE =
  /\b(exam|exams|test|tests|mock|mocks|quiz|quizzes|assessment|finals|paper\s*\d+)\b/i;

export function isPracticeTitle(title: string | undefined | null): boolean {
  return PRACTICE_TITLE_RE.test(title || '');
}

export function isExamTitle(title: string | undefined | null): boolean {
  const text = title || '';
  if (isPracticeTitle(text)) return false;
  return TEST_EXAM_TITLE_RE.test(text);
}

export function isExamOrTestTask(td: Pick<TodoTaskItem, 'category' | 'title'>): boolean {
  if (isPracticeTitle(td.title)) return false;
  return td.category === 'exam' || TEST_EXAM_TITLE_RE.test(td.title || '');
}

export function isExamCalendarBlock(
  block: Pick<CalendarStudyBlock, 'kind' | 'title'>
): boolean {
  return block.kind === 'exam' && !isPracticeTitle(block.title);
}

export function sanitizeHexColor(raw: unknown, fallback = '#2563EB'): string {
  const s = String(raw || '').trim();
  if (/^#[0-9a-fA-F]{6}$/.test(s) || /^#[0-9a-fA-F]{3}$/.test(s)) {
    return s;
  }
  return fallback;
}

export function normalizePlannerGroups(raw: unknown): PlannerGroupItem[] {
  if (!Array.isArray(raw)) {
    return DEFAULT_PLANNER_GROUPS.map((g) => ({ ...g }));
  }
  const seen = new Set<string>();
  const out: PlannerGroupItem[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Partial<PlannerGroupItem>;
    const id = String(rec.id || '').trim();
    const name = String(rec.name || '').trim();
    if (!id || !name || id === 'exam' || seen.has(id)) continue;
    seen.add(id);
    const defaultCol =
      DEFAULT_PLANNER_GROUPS.find((d) => d.id === id)?.color ||
      PLANNER_GROUP_SWATCHES[out.length % PLANNER_GROUP_SWATCHES.length];
    out.push({
      id,
      name: name.slice(0, 32),
      color: sanitizeHexColor(rec.color, defaultCol),
    });
  }
  if (out.length === 0) {
    return DEFAULT_PLANNER_GROUPS.map((g) => ({ ...g }));
  }
  return out;
}

export interface ResolvedGroupMeta {
  id: string;
  name: string;
  color: string;
  isExam: boolean;
}

export function resolveTaskGroupInfo(
  td: Pick<TodoTaskItem, 'category' | 'title'>,
  plannerGroups?: PlannerGroupItem[],
  subject?: StudySubject
): ResolvedGroupMeta {
  if (isExamOrTestTask(td)) {
    return {
      id: 'exam',
      name: EXAM_GROUP_STYLE.name,
      color: EXAM_GROUP_STYLE.accent,
      isExam: true,
    };
  }
  const groups = normalizePlannerGroups(plannerGroups);
  const catId = (td.category || 'oth').trim();
  const matched =
    groups.find((g) => g.id === catId) ||
    groups.find((g) => g.name.toLowerCase() === catId.toLowerCase()) ||
    groups.find((g) => g.id === 'oth') ||
    groups[0];
  if (matched) {
    return {
      id: matched.id,
      name: matched.name,
      color: matched.color,
      isExam: false,
    };
  }
  return {
    id: 'oth',
    name: 'Other',
    color: subject?.color || '#2563EB',
    isExam: false,
  };
}

export function resolveCalendarBlockColor(
  block: Pick<CalendarStudyBlock, 'kind' | 'groupId' | 'subjectId' | 'title'>,
  plannerGroups?: PlannerGroupItem[],
  subject?: StudySubject
): string {
  const isPractice = isPracticeTitle(block.title);
  if (block.kind === 'exam' && !isPractice) return EXAM_GROUP_STYLE.accent;
  if (block.kind === 'busy') return 'var(--mute)';
  if (block.groupId) {
    if (block.groupId === 'exam' && !isPractice) return EXAM_GROUP_STYLE.accent;
    const groups = normalizePlannerGroups(plannerGroups);
    const grp = groups.find((g) => g.id === block.groupId);
    if (grp) return grp.color;
  }
  return subject?.color || 'var(--e3)';
}
