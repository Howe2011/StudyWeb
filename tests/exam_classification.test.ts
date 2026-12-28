import assert from 'node:assert/strict';
import test from 'node:test';
import {
  EXAM_GROUP_STYLE,
  isExamCalendarBlock,
  isExamOrTestTask,
  isExamTitle,
  resolveCalendarBlockColor,
  resolveTaskGroupInfo,
} from '../src/lib/plannerGroups.ts';
import { getUnifiedExamsForWorkspace } from '../src/lib/workspaceStore.ts';
import type { CalendarStudyBlock, StudySubject } from '../src/types.ts';

test('titles containing practice/practise/practicing/practising are never identified as exams', () => {
  const practiceTitles = [
    'Maths Exam Practice',
    'Practice Exam',
    'Practice Test',
    'Biology practice quiz',
    'Chemistry Mock Practice',
    'Physics Paper 1 practice',
    'History finals practise',
    'Practicing exam questions',
    'Practising mock paper 2',
  ];

  for (const title of practiceTitles) {
    assert.equal(isExamTitle(title), false, `Expected "${title}" not to be an exam title`);
    assert.equal(
      isExamOrTestTask({ title, category: 'exam' }),
      false,
      `Expected saved task "${title}" with category="exam" not to be treated as exam`
    );
    assert.equal(
      resolveTaskGroupInfo({ title, category: 'exam' }).isExam,
      false,
      `Expected group info for "${title}" to have isExam=false`
    );
  }
});

test('real exams, mocks, tests, quizzes, practicals, and numbered papers remain identified as exams', () => {
  const examTitles = [
    'Maths Exam',
    'Biology Practical Exam',
    'Physics Paper 1',
    'Chemistry Mock',
    'History Finals',
    'French Test',
    'Unit 3 Quiz',
    'Term Assessment',
  ];

  for (const title of examTitles) {
    assert.equal(isExamTitle(title), true, `Expected "${title}" to be an exam title`);
    assert.equal(isExamOrTestTask({ title, category: 'oth' }), true);
    assert.equal(resolveTaskGroupInfo({ title, category: 'oth' }).isExam, true);
  }
});

test('calendar blocks with practice in the title are excluded from exam badges, colors, and unified exams list', () => {
  const subjects: StudySubject[] = [
    {
      id: 'subj_maths',
      name: 'Maths',
      color: '#2563EB',
      examBoard: 'Edexcel',
      examDate: '',
      weight: 1,
      createdAt: '2026-01-01T00:00:00Z',
    },
  ];
  const practiceBlock: CalendarStudyBlock = {
    id: 'blk_practice',
    date: '2026-06-01',
    startTime: '17:00',
    durationMins: 60,
    title: 'Maths Practice Exam',
    subjectId: 'subj_maths',
    kind: 'exam',
    groupId: 'exam',
    done: false,
  };
  const realExamBlock: CalendarStudyBlock = {
    id: 'blk_real',
    date: '2026-06-10',
    startTime: '09:00',
    durationMins: 90,
    title: 'Maths Paper 1',
    subjectId: 'subj_maths',
    kind: 'exam',
    groupId: 'exam',
    done: false,
  };

  assert.equal(isExamCalendarBlock(practiceBlock), false);
  assert.equal(isExamCalendarBlock(realExamBlock), true);
  assert.notEqual(
    resolveCalendarBlockColor(practiceBlock, undefined, subjects[0]),
    EXAM_GROUP_STYLE.accent
  );
  assert.equal(
    resolveCalendarBlockColor(realExamBlock, undefined, subjects[0]),
    EXAM_GROUP_STYLE.accent
  );

  const exams = getUnifiedExamsForWorkspace(subjects, [practiceBlock, realExamBlock]);
  assert.equal(exams.length, 1);
  assert.equal(exams[0].id, 'blk_real');
});
