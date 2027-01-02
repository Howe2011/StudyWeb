import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { AgentToolRegistry } from '../src/lib/agent/toolRegistry.ts';
import type { AgentWorkspaceAccess } from '../src/lib/agent/types.ts';
import {
  computeHomeLayoutVersion,
  computeInterfacePrefsVersion,
  computeTaskVersion,
  registerDefaultStudyWebTools,
} from '../src/lib/agent/workspaceTools.ts';
import { classifyTaskAndRouting } from '../src/lib/assistant/modelOrchestrator.ts';
import {
  createCanonicalTask,
  deduplicateLinkedCalendarBlocks,
  deleteCanonicalTask,
  filterPlannerTasks,
  getCalendarItemsForDate,
  groupPlannerTasks,
  moveOrUpdateCalendarBlock,
  removeCalendarBlockAndUnscheduleTask,
  resolveEffectiveCalendarDate,
  scheduleTaskOnCalendar,
  unscheduleTaskFromCalendar,
  updateCanonicalTask,
} from '../src/lib/plannerCalendarSync.ts';
import {
  DEFAULT_HOME_LAYOUT,
  HOME_LAYOUT_VERSION,
  LEGACY_DEFAULT_HOME_LAYOUT_V1,
  VALID_HOME_WIDGET_IDS,
  createEmptyWorkspace,
  normalizeWorkspace,
} from '../src/lib/workspaceStore.ts';
import type { CalendarStudyBlock, WorkspaceData } from '../src/types.ts';

function makeContext(initial: WorkspaceData): {
  ctx: AgentWorkspaceAccess;
  getWorkspace: () => WorkspaceData;
} {
  let ws = initial;
  const ctx: AgentWorkspaceAccess = {
    getWorkspace: () => ws,
    updateWorkspace: (updater) => {
      ws = updater(ws);
    },
    getMcqDecks: () => [],
  };
  return { ctx, getWorkspace: () => ws };
}

function makeSampleWorkspace(): WorkspaceData {
  const ws = createEmptyWorkspace();
  ws.subjects = [
    {
      id: 'sub_bio',
      name: 'Biology',
      color: '#10b981',
      examBoard: 'AQA',
      examDate: '2026-06-15',
      weight: 1,
      createdAt: '2026-01-01T00:00:00.000Z',
    },
  ];
  return ws;
}

// ============================================================================
// 1. Planner & Calendar Canonical Sync (10 tests)
// ============================================================================

test('1. Creating a task in Planner with calendarDate makes it visible in Calendar date-only items', () => {
  const ws = makeSampleWorkspace();
  const task = createCanonicalTask({
    id: 'todo_1',
    title: 'Revise enzymes',
    subjectId: 'sub_bio',
    dueDate: '2026-05-12',
    calendarDate: '2026-05-10',
    priority: 2,
  });
  ws.todos = [task];

  const items = getCalendarItemsForDate(ws.todos, ws.calendarBlocks, '2026-05-10');
  assert.equal(items.timedBlocks.length, 0);
  assert.equal(items.dateOnlyTasks.length, 1);
  assert.equal(items.dateOnlyTasks[0].id, 'todo_1');
  assert.equal(items.dateOnlyTasks[0].title, 'Revise enzymes');
});

test('2. Creating a canonical task from Calendar date yields one canonical record across views', () => {
  const ws = makeSampleWorkspace();
  const task = createCanonicalTask({
    id: 'todo_cal',
    title: 'Read Chapter 4',
    subjectId: 'sub_bio',
    calendarDate: '2026-05-11',
  });
  ws.todos = [task];

  assert.equal(ws.todos.length, 1);
  assert.equal(ws.todos[0].dueDate, '');
  assert.equal(ws.todos[0].calendarDate, '2026-05-11');
  assert.equal(resolveEffectiveCalendarDate(ws.todos[0]), '2026-05-11');
  assert.equal(ws.calendarBlocks.length, 0);
});

test('3. Editing title, subject, category, and done on a canonical task syncs to its linked block', () => {
  let ws = makeSampleWorkspace();
  ws.todos = [
    createCanonicalTask({
      id: 'todo_sync',
      title: 'Old title',
      dueDate: '2026-05-20',
      calendarDate: '2026-05-14',
    }),
  ];
  ws = scheduleTaskOnCalendar(ws, {
    todoId: 'todo_sync',
    date: '2026-05-14',
    timed: true,
    startTime: '14:00',
    durationMins: 60,
  });

  ws = updateCanonicalTask(ws, 'todo_sync', {
    title: 'Updated Biology Essay',
    subjectId: 'sub_bio',
    category: 'homework',
    done: true,
  });

  assert.equal(ws.todos[0].title, 'Updated Biology Essay');
  assert.equal(ws.todos[0].subjectId, 'sub_bio');
  assert.equal(ws.todos[0].done, true);
  assert.equal(ws.calendarBlocks.length, 1);
  assert.equal(ws.calendarBlocks[0].title, 'Updated Biology Essay');
  assert.equal(ws.calendarBlocks[0].subjectId, 'sub_bio');
  assert.equal(ws.calendarBlocks[0].done, true);
  assert.equal(ws.calendarBlocks[0].groupId, 'hw');
});

test('4. dueDate (deadline) and calendarDate (scheduling) remain strictly separate', () => {
  let ws = makeSampleWorkspace();
  ws.todos = [
    createCanonicalTask({
      id: 'todo_sep',
      title: 'Submit lab report',
      dueDate: '2026-05-20',
      calendarDate: '2026-05-15',
    }),
  ];

  // Updating dueDate must NOT overwrite explicit calendarDate
  ws = updateCanonicalTask(ws, 'todo_sep', { dueDate: '2026-05-25' });
  assert.equal(ws.todos[0].dueDate, '2026-05-25');
  assert.equal(ws.todos[0].calendarDate, '2026-05-15');
  assert.equal(resolveEffectiveCalendarDate(ws.todos[0]), '2026-05-15');
});

test('5. Moving a linked calendar block updates calendarDate and block date, NEVER dueDate', () => {
  let ws = makeSampleWorkspace();
  ws.todos = [
    createCanonicalTask({
      id: 'todo_move',
      title: 'Past paper Q1–3',
      dueDate: '2026-05-22',
      calendarDate: '2026-05-14',
    }),
  ];
  ws = scheduleTaskOnCalendar(ws, {
    todoId: 'todo_move',
    date: '2026-05-14',
    timed: true,
    startTime: '10:00',
    durationMins: 45,
  });

  const blockId = ws.calendarBlocks[0].id;
  ws = moveOrUpdateCalendarBlock(ws, blockId, {
    date: '2026-05-16',
    startTime: '15:30',
  });

  assert.equal(ws.calendarBlocks[0].date, '2026-05-16');
  assert.equal(ws.calendarBlocks[0].startTime, '15:30');
  assert.equal(ws.todos[0].calendarDate, '2026-05-16');
  assert.equal(ws.todos[0].dueDate, '2026-05-22');
});

test('6. Removing a linked block or unscheduling sets calendarDate: null without deleting the task', () => {
  let ws = makeSampleWorkspace();
  ws.todos = [
    createCanonicalTask({
      id: 'todo_unsched',
      title: 'Keep me in Planner',
      dueDate: '2026-05-20',
      calendarDate: '2026-05-15',
    }),
  ];
  ws = scheduleTaskOnCalendar(ws, {
    todoId: 'todo_unsched',
    date: '2026-05-15',
    timed: true,
    startTime: '09:00',
    durationMins: 30,
  });

  const blockId = ws.calendarBlocks[0].id;
  ws = removeCalendarBlockAndUnscheduleTask(ws, blockId);

  assert.equal(ws.calendarBlocks.length, 0);
  assert.equal(ws.todos.length, 1);
  assert.equal(ws.todos[0].calendarDate, null);
  assert.equal(ws.todos[0].dueDate, '2026-05-20');
  assert.equal(resolveEffectiveCalendarDate(ws.todos[0]), null);

  // Also test unscheduleTaskFromCalendar directly
  ws = scheduleTaskOnCalendar(ws, { todoId: 'todo_unsched', date: '2026-05-17', timed: false });
  ws = unscheduleTaskFromCalendar(ws, 'todo_unsched');
  assert.equal(ws.todos[0].calendarDate, null);
  assert.equal(ws.todos.length, 1);
});

test('7. Deleting a canonical task removes all linked calendar blocks', () => {
  let ws = makeSampleWorkspace();
  ws.todos = [createCanonicalTask({ id: 'todo_del', title: 'Temporary task', dueDate: '2026-05-18' })];
  ws = scheduleTaskOnCalendar(ws, {
    todoId: 'todo_del',
    date: '2026-05-18',
    timed: true,
    startTime: '11:00',
    durationMins: 40,
  });
  ws.calendarBlocks.push({
    id: 'blk_unrelated',
    date: '2026-05-18',
    startTime: '13:00',
    durationMins: 30,
    title: 'Unrelated block',
    kind: 'busy',
    done: false,
  });

  ws = deleteCanonicalTask(ws, 'todo_del');
  assert.equal(ws.todos.length, 0);
  assert.equal(ws.calendarBlocks.length, 1);
  assert.equal(ws.calendarBlocks[0].id, 'blk_unrelated');
});

test('8. Enforces at most one CalendarStudyBlock per todoId across rescheduling', () => {
  let ws = makeSampleWorkspace();
  ws.todos = [createCanonicalTask({ id: 'todo_one', title: 'Single block task' })];
  ws = scheduleTaskOnCalendar(ws, {
    todoId: 'todo_one',
    date: '2026-05-10',
    timed: true,
    startTime: '10:00',
    durationMins: 30,
  });
  ws = scheduleTaskOnCalendar(ws, {
    todoId: 'todo_one',
    date: '2026-05-12',
    timed: true,
    startTime: '16:00',
    durationMins: 60,
  });
  assert.equal(ws.calendarBlocks.filter((b) => b.todoId === 'todo_one').length, 1);
  assert.equal(ws.calendarBlocks[0].date, '2026-05-12');
  assert.equal(ws.calendarBlocks[0].startTime, '16:00');
  assert.equal(ws.calendarBlocks[0].durationMins, 60);
});

test('9. Legacy task with calendarDate: undefined falls back to valid dueDate', () => {
  const legacyTask = createCanonicalTask({
    id: 'todo_legacy',
    title: 'Legacy task',
    dueDate: '2026-05-19',
  });
  assert.equal(legacyTask.calendarDate, undefined);
  assert.equal(resolveEffectiveCalendarDate(legacyTask), '2026-05-19');
  assert.equal(resolveEffectiveCalendarDate({ dueDate: 'not-a-date', calendarDate: undefined }), null);
});

test('10. deduplicateLinkedCalendarBlocks keeps one block per todoId and prefers manual blocks', () => {
  const blocks: CalendarStudyBlock[] = [
    {
      id: 'blk_auto',
      date: '2026-05-10',
      startTime: '16:30',
      durationMins: 45,
      title: 'Auto copy',
      todoId: 'todo_dup',
      kind: 'revision',
      done: false,
      manual: false,
    },
    {
      id: 'blk_manual',
      date: '2026-05-11',
      startTime: '10:00',
      durationMins: 60,
      title: 'Manual copy',
      todoId: 'todo_dup',
      kind: 'revision',
      done: false,
      manual: true,
    },
    {
      id: 'blk_free',
      date: '2026-05-10',
      startTime: '12:00',
      durationMins: 30,
      title: 'Free block',
      kind: 'busy',
      done: false,
    },
  ];
  const deduped = deduplicateLinkedCalendarBlocks(blocks);
  assert.equal(deduped.length, 2);
  assert.equal(deduped[0].id, 'blk_manual');
  assert.equal(deduped[1].id, 'blk_free');
});

// ============================================================================
// 2. Optional Task Time & Duration (4 tests)
// ============================================================================

test('11. Creating a task never invents 17:00 startTime or 45m durationMins', () => {
  const ws = makeSampleWorkspace();
  const task = createCanonicalTask({
    id: 'todo_notime',
    title: 'Quick reading',
    dueDate: '2026-05-12',
    calendarDate: '2026-05-12',
  });
  assert.equal(task.estMins, undefined);
  assert.equal(ws.calendarBlocks.length, 0);

  const scheduledDateOnly = scheduleTaskOnCalendar(
    { ...ws, todos: [task] },
    { todoId: 'todo_notime', date: '2026-05-12', timed: false }
  );
  assert.equal(scheduledDateOnly.calendarBlocks.length, 0);
  assert.equal(scheduledDateOnly.todos[0].calendarDate, '2026-05-12');
});

test('12. estMins (effort estimate) stays separate from scheduled block durationMins', () => {
  let ws = makeSampleWorkspace();
  ws.todos = [
    createCanonicalTask({
      id: 'todo_est',
      title: 'Write mock essay',
      estMins: 120,
      calendarDate: '2026-05-13',
    }),
  ];
  ws = scheduleTaskOnCalendar(ws, {
    todoId: 'todo_est',
    date: '2026-05-13',
    timed: true,
    startTime: '14:00',
    durationMins: 45,
  });
  assert.equal(ws.todos[0].estMins, 120);
  assert.equal(ws.calendarBlocks[0].durationMins, 45);

  // Updating estMins must not overwrite block durationMins
  ws = updateCanonicalTask(ws, 'todo_est', { estMins: 90 });
  assert.equal(ws.todos[0].estMins, 90);
  assert.equal(ws.calendarBlocks[0].durationMins, 45);
});

test('13. getCalendarItemsForDate separates date-only tasks from timed blocks with zero double-count', () => {
  let ws = makeSampleWorkspace();
  ws.todos = [
    createCanonicalTask({ id: 't_date_only', title: 'All day task', calendarDate: '2026-05-14' }),
    createCanonicalTask({ id: 't_timed', title: 'Timed task', calendarDate: '2026-05-14' }),
  ];
  ws = scheduleTaskOnCalendar(ws, {
    todoId: 't_timed',
    date: '2026-05-14',
    timed: true,
    startTime: '15:00',
    durationMins: 30,
  });

  const items = getCalendarItemsForDate(ws.todos, ws.calendarBlocks, '2026-05-14');
  assert.equal(items.dateOnlyTasks.length, 1);
  assert.equal(items.dateOnlyTasks[0].id, 't_date_only');
  assert.equal(items.timedBlocks.length, 1);
  assert.equal(items.timedBlocks[0].todoId, 't_timed');
});

test('14. Timed scheduling requires explicit valid startTime and durationMins', () => {
  const ws = makeSampleWorkspace();
  ws.todos = [createCanonicalTask({ id: 't_req', title: 'Needs explicit time' })];
  assert.throws(() =>
    scheduleTaskOnCalendar(ws, { todoId: 't_req', date: '2026-05-14', timed: true })
  );
  assert.throws(() =>
    scheduleTaskOnCalendar(ws, {
      todoId: 't_req',
      date: '2026-05-14',
      timed: true,
      startTime: '25:99',
      durationMins: 30,
    })
  );
});

// ============================================================================
// 3. AI Interface Control & Sync Tools (6 tests)
// ============================================================================

test('15. get_interface_preferences returns current layout, validWidgetIds, prefs, and version hashes', async () => {
  const registry = new AgentToolRegistry();
  registerDefaultStudyWebTools(registry);
  const tool = registry.get('get_interface_preferences')!;
  const { ctx } = makeContext(makeSampleWorkspace());

  assert.equal(tool.permissionTier, 'read');
  const validated = tool.validate({}, ctx);
  assert.equal(validated.ok, true);
  if (!validated.ok) return;

  const res = await tool.execute(validated.args, ctx);
  assert.equal(res.ok, true);
  const data = res.data as Record<string, unknown>;
  assert.equal(data.homeLayoutVersion, HOME_LAYOUT_VERSION);
  assert.ok(Array.isArray(data.validWidgetIds) && data.validWidgetIds.includes('revisionPriorities'));
  assert.equal(typeof data.homeLayoutFingerprint, 'string');
  assert.equal(typeof data.prefsVersion, 'string');
});

test('16. update_home_layout supports validated add/remove/reorder/resize and updates version', async () => {
  const registry = new AgentToolRegistry();
  registerDefaultStudyWebTools(registry);
  const tool = registry.get('update_home_layout')!;
  const { ctx, getWorkspace } = makeContext(makeSampleWorkspace());

  const initialVer = computeHomeLayoutVersion(getWorkspace());
  const validated = tool.validate(
    {
      operations: [
        { op: 'add', widgetId: 'timer', cols: 20, h: 100 }, // clamped to 12 cols, 180px
        { op: 'reorder', widgetId: 'timer', index: 1 },
        { op: 'resize', widgetId: 'schedule', cols: 6, h: 320 },
        { op: 'remove', widgetId: 'quickActions' },
      ],
    },
    ctx
  );
  assert.equal(validated.ok, true);
  if (!validated.ok) return;

  const res = await tool.execute(validated.args, ctx, { expectedVersion: initialVer });
  assert.equal(res.ok, true);
  const layout = getWorkspace().homeLayout!;
  assert.equal(layout[1].id, 'timer');
  assert.equal(layout[1].cols, 12);
  assert.equal(layout[1].h, 180);
  assert.equal(layout.find((w) => w.id === 'schedule')?.cols, 6);
  assert.equal(layout.find((w) => w.id === 'schedule')?.h, 320);
  assert.equal(layout.some((w) => w.id === 'quickActions'), false);
  assert.equal(getWorkspace().homeWidgets.timer, true);
  assert.notEqual(computeHomeLayoutVersion(getWorkspace()), initialVer);
});

test('17. update_home_layout rejects unknown IDs, HTML/CSS injection, unknown keys, and wiping dashboard', () => {
  const registry = new AgentToolRegistry();
  registerDefaultStudyWebTools(registry);
  const tool = registry.get('update_home_layout')!;
  const ws = makeSampleWorkspace();
  const { ctx } = makeContext(ws);

  assert.equal(
    tool.validate({ operations: [{ op: 'add', widgetId: 'fakeWidget' }] }, ctx).ok,
    false
  );
  assert.equal(
    tool.validate({ operations: [{ op: 'add', widgetId: '<script>alert(1)</script>' }] }, ctx).ok,
    false
  );
  assert.equal(
    tool.validate({ operations: [{ op: 'add', widgetId: 'timer' }], rawCss: 'body{display:none}' }, ctx).ok,
    false
  );

  // Removing every widget must be blocked
  const removeAllOps = (ws.homeLayout || []).map((w) => ({ op: 'remove', widgetId: w.id }));
  const wipeAttempt = tool.validate({ operations: removeAllOps }, ctx);
  assert.equal(wipeAttempt.ok, false);
});

test('18. update_calendar_planner_preferences validates enums/booleans and rejects unknown keys', async () => {
  const registry = new AgentToolRegistry();
  registerDefaultStudyWebTools(registry);
  const tool = registry.get('update_calendar_planner_preferences')!;
  const { ctx, getWorkspace } = makeContext(makeSampleWorkspace());

  assert.equal(
    tool.validate({ calendarPrefs: { defaultView: 'yearly' } }, ctx).ok,
    false
  );
  assert.equal(
    tool.validate({ plannerViewPrefs: { compactLayout: 'yes' } }, ctx).ok,
    false
  );
  assert.equal(
    tool.validate({ calendarPrefs: { defaultView: 'week', injected: true } }, ctx).ok,
    false
  );

  const expectedVer = computeInterfacePrefsVersion(getWorkspace());
  const okVal = tool.validate(
    {
      calendarPrefs: { defaultView: 'agenda', compactLayout: true, showCompletedTasks: false },
      plannerViewPrefs: { defaultGroupMode: 'pri', defaultSortMode: 'due', compactLayout: true },
    },
    ctx
  );
  assert.equal(okVal.ok, true);
  if (!okVal.ok) return;

  const execRes = await tool.execute(okVal.args, ctx, { expectedVersion: expectedVer });
  assert.equal(execRes.ok, true);
  assert.equal(getWorkspace().calendarPrefs?.defaultView, 'agenda');
  assert.equal(getWorkspace().calendarPrefs?.compactLayout, true);
  assert.equal(getWorkspace().calendarPrefs?.showCompletedTasks, false);
  assert.equal(getWorkspace().plannerViewPrefs?.defaultGroupMode, 'pri');
  assert.equal(getWorkspace().plannerViewPrefs?.defaultSortMode, 'due');

  // Stale expectedVersion triggers optimistic conflict error
  const staleRes = await tool.execute(okVal.args, ctx, { expectedVersion: expectedVer });
  assert.equal(staleRes.ok, false);
  assert.equal(staleRes.errorCode, 'conflict');
});

test('19. Agent planner/calendar tools keep tasks and linked blocks synced and detect calendarDate version changes', async () => {
  const registry = new AgentToolRegistry();
  registerDefaultStudyWebTools(registry);
  const { ctx, getWorkspace } = makeContext(makeSampleWorkspace());

  const createTask = registry.get('create_task')!;
  const createBlock = registry.get('create_calendar_block')!;
  const updateTask = registry.get('update_task')!;
  const listTasks = registry.get('list_tasks')!;
  const deleteBlock = registry.get('delete_calendar_block')!;
  const deleteTask = registry.get('delete_task')!;

  const cTaskVal = createTask.validate(
    { title: 'Agent synced task', dueDate: '2026-05-20', calendarDate: '2026-05-15' },
    ctx
  );
  assert.equal(cTaskVal.ok, true);
  if (!cTaskVal.ok) return;
  const cTaskRes = await createTask.execute(cTaskVal.args, ctx);
  assert.equal(cTaskRes.ok, true);
  const taskId = (cTaskRes.data as { taskId: string }).taskId;

  const beforeVer = computeTaskVersion(getWorkspace().todos[0]);

  const cBlkVal = createBlock.validate(
    {
      title: 'Agent synced task',
      date: '2026-05-16',
      startTime: '14:00',
      durationMins: 45,
      kind: 'revision',
      todoId: taskId,
    },
    ctx
  );
  assert.equal(cBlkVal.ok, true);
  if (!cBlkVal.ok) return;
  const cBlkRes = await createBlock.execute(cBlkVal.args, ctx);
  assert.equal(cBlkRes.ok, true);
  const blockId = (cBlkRes.data as { blockId: string }).blockId;

  // calendarDate updated to block date, dueDate preserved, version changed
  assert.equal(getWorkspace().todos[0].calendarDate, '2026-05-16');
  assert.equal(getWorkspace().todos[0].dueDate, '2026-05-20');
  assert.notEqual(computeTaskVersion(getWorkspace().todos[0]), beforeVer);

  // list_tasks exposes scheduling metadata
  const listVal = listTasks.validate({}, ctx);
  assert.equal(listVal.ok, true);
  if (!listVal.ok) return;
  const listRes = await listTasks.execute(listVal.args, ctx);
  const listed = (listRes.data as { tasks: Array<Record<string, unknown>> }).tasks[0];
  assert.equal(listed.calendarDate, '2026-05-16');
  assert.equal(listed.effectiveCalendarDate, '2026-05-16');
  assert.equal(listed.hasTimedBlock, true);

  // Deleting linked block unschedules task without deleting it
  const delBlkVal = deleteBlock.validate({ blockId }, ctx);
  assert.equal(delBlkVal.ok, true);
  if (!delBlkVal.ok) return;
  await deleteBlock.execute(delBlkVal.args, ctx);
  assert.equal(getWorkspace().calendarBlocks.length, 0);
  assert.equal(getWorkspace().todos.length, 1);
  assert.equal(getWorkspace().todos[0].calendarDate, null);

  // Updating task calendarDate schedules again, deleting task cleans up cleanly
  const updVal = updateTask.validate({ taskId, calendarDate: '2026-05-18' }, ctx);
  assert.equal(updVal.ok, true);
  if (!updVal.ok) return;
  await updateTask.execute(updVal.args, ctx);
  assert.equal(getWorkspace().todos[0].calendarDate, '2026-05-18');
  assert.equal(getWorkspace().todos[0].dueDate, '2026-05-20');

  const delTaskVal = deleteTask.validate({ taskId }, ctx);
  assert.equal(delTaskVal.ok, true);
  if (!delTaskVal.ok) return;
  await deleteTask.execute(delTaskVal.args, ctx);
  assert.equal(getWorkspace().todos.length, 0);
});

test('20. Orchestrator routes Home layout and Calendar/Planner preference prompts to the new tools', () => {
  const layoutPlan = classifyTaskAndRouting({
    prompt: 'Add the timer widget to my home dashboard layout',
    artifactMode: 'auto',
  });
  assert.equal(layoutPlan.executionMode, 'agent');
  assert.ok(layoutPlan.selectedToolNames.includes('get_interface_preferences'));
  assert.ok(layoutPlan.selectedToolNames.includes('update_home_layout'));

  const inspectPlan = classifyTaskAndRouting({
    prompt: 'Show my current dashboard layout and widgets',
    artifactMode: 'auto',
  });
  assert.equal(inspectPlan.executionMode, 'agent');
  assert.ok(inspectPlan.selectedToolNames.includes('get_interface_preferences'));
});

// ============================================================================
// 4. Home Dashboard Defaults, Migration & Bug Fixes (6 tests)
// ============================================================================

test('21. Empty workspace uses v2 default Home layout', () => {
  const ws = createEmptyWorkspace();
  assert.equal(ws.homeLayoutVersion, HOME_LAYOUT_VERSION);
  assert.deepEqual(ws.homeLayout, DEFAULT_HOME_LAYOUT);
});

test('22. Exact unmodified v1 default Home layout migrates safely to v2', () => {
  const raw = {
    ...createEmptyWorkspace(),
    homeLayoutVersion: 1,
    homeLayout: LEGACY_DEFAULT_HOME_LAYOUT_V1.map((w) => ({ ...w })),
  };
  const normalized = normalizeWorkspace(raw);
  assert.equal(normalized.homeLayoutVersion, HOME_LAYOUT_VERSION);
  assert.deepEqual(normalized.homeLayout, DEFAULT_HOME_LAYOUT);
});

test('23. Customised v1 Home layout is NEVER overwritten during normalization', () => {
  const customLayout = [
    { id: 'timer' as const, cols: 4, h: 300 },
    { id: 'dueCards' as const, cols: 8, h: null },
  ];
  const raw = {
    ...createEmptyWorkspace(),
    homeLayoutVersion: 1,
    homeLayout: customLayout,
  };
  const normalized = normalizeWorkspace(raw);
  assert.deepEqual(normalized.homeLayout, customLayout);
  assert.equal(normalized.homeLayoutVersion, HOME_LAYOUT_VERSION);
});

test('24. Already-v2 Home layout is preserved untouched', () => {
  const v2Custom = [{ id: 'todayOverview' as const, cols: 12, h: null }];
  const raw = {
    ...createEmptyWorkspace(),
    homeLayoutVersion: 2,
    homeLayout: v2Custom,
  };
  const normalized = normalizeWorkspace(raw);
  assert.deepEqual(normalized.homeLayout, v2Custom);
});

test('25. Specialist widget IDs remain valid optional widgets in VALID_HOME_WIDGET_IDS', () => {
  for (const id of [
    'todos',
    'timer',
    'dueCards',
    'revisionPriorities',
    'quickActions',
    'fullCalendar',
    'miniCalendar',
    'examCountdowns',
  ] as const) {
    assert.equal(VALID_HOME_WIDGET_IDS.has(id), true, `Expected ${id} to remain valid`);
  }
});

test('26. HomeDashboardView fullCalendar Month view renders b.title instead of substituting subject name', () => {
  const src = readFileSync('src/components/HomeDashboardView.tsx', 'utf8');
  const monthIdx = src.indexOf('{visibleBlks.map((b) => {');
  assert.ok(monthIdx > -1, 'Expected Month view visibleBlks block renderer');
  const monthSlice = src.slice(monthIdx, monthIdx + 900);
  assert.ok(monthSlice.includes('{b.title}'), 'Month view cell should render {b.title}');
  assert.ok(
    !monthSlice.includes('subjectMap.get(b.subjectId)?.name'),
    'Month view cell should not substitute subject name for block title'
  );
});

test('27. Planner All Open view excludes completed overdue tasks by default and never groups done tasks under Overdue', () => {
  const ws = makeSampleWorkspace();
  const todayStr = '2026-05-20';
  const todos = [
    {
      id: 't_done_past',
      title: 'Finished past essay',
      done: true,
      doneAt: '2026-05-12',
      dueDate: '2026-05-10',
      priority: 1 as const,
      starred: false,
      steps: [],
      createdAt: '2026-05-01T10:00:00.000Z',
    },
    {
      id: 't_open_today',
      title: 'Today bio quiz',
      done: false,
      dueDate: todayStr,
      priority: 2 as const,
      starred: false,
      steps: [],
      createdAt: '2026-05-18T10:00:00.000Z',
    },
    {
      id: 't_open_past',
      title: 'Unfinished overdue lab',
      done: false,
      dueDate: '2026-05-15',
      priority: 3 as const,
      starred: false,
      steps: [],
      createdAt: '2026-05-10T10:00:00.000Z',
    },
  ];

  // Default All Open (showCompletedTasks === false): done task is excluded entirely
  const defaultVisible = filterPlannerTasks({
    todos,
    viewFilter: 'all',
    showCompletedTasks: false,
    plannerGroups: [],
    searchQ: '',
    subjFilter: '',
    priFilter: '',
    dueFilter: '',
    sortMode: 'due',
    todayStr,
  });
  assert.deepEqual(
    defaultVisible.map((t) => t.id),
    ['t_open_past', 't_open_today']
  );

  // Even when showCompletedTasks is explicitly enabled, done tasks with past dueDate
  // MUST group under 'Completed' and NEVER under 'Overdue'
  const withDoneVisible = filterPlannerTasks({
    todos,
    viewFilter: 'all',
    showCompletedTasks: true,
    plannerGroups: [],
    searchQ: '',
    subjFilter: '',
    priFilter: '',
    dueFilter: '',
    sortMode: 'due',
    todayStr,
  });
  const grouped = groupPlannerTasks({
    filteredTodos: withDoneVisible,
    groupMode: 'due',
    viewFilter: 'all',
    todayStr,
    subjById: new Map(ws.subjects.map((s) => [s.id, s])),
    plannerGroups: [],
  });
  const overdueGroup = grouped.find(([label]) => label === 'Overdue');
  const completedGroup = grouped.find(([label]) => label === 'Completed');
  assert.deepEqual(
    (overdueGroup?.[1] || []).map((t) => t.id),
    ['t_open_past']
  );
  assert.deepEqual(
    (completedGroup?.[1] || []).map((t) => t.id),
    ['t_done_past']
  );

  // Ensure PlannerView defaults showCompletedTasks to === true (hidden by default)
  const plannerSrc = readFileSync('src/components/PlannerView.tsx', 'utf8');
  assert.ok(plannerSrc.includes('viewPrefs?.showCompletedTasks === true'));
  assert.ok(!plannerSrc.includes('viewPrefs?.showCompletedTasks !== false'));
});

