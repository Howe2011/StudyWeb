import assert from 'node:assert/strict';
import test from 'node:test';
import type { AssistantModelDescriptor } from '../src/lib/assistant/modelCapabilities.ts';
import {
  buildOrchestrationPlan,
  classifyTaskAndRouting,
} from '../src/lib/assistant/modelOrchestrator.ts';
import {
  AgentTurnError,
  ALLOWED_RESOURCE_DELETE_TOOLS,
  AgentActionJournal,
  createUserApprovalToken,
  isForbiddenAgentToolName,
  StudyWebAgentGateway,
} from '../src/lib/agent/index.ts';
import type {
  AgentMcqDeckDetail,
  AgentWorkspaceAccess,
} from '../src/lib/agent/types.ts';
import {
  createInitialUsageState,
  getUsageTotals,
  recordAssistantAttempt,
  recordAssistantError,
} from '../src/lib/assistantUsageStore.ts';
import { validateAssistantAgentStepRequest } from '../server/assistantProviders.ts';
import type {
  QuizDeckSummary,
  StudyFlashcard,
  StudyTopic,
  WorkspaceData,
} from '../src/types.ts';

function makeLocalStorageMock() {
  const store = new Map<string, string>();
  return {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    clear: () => {
      store.clear();
    },
    get length() {
      return store.size;
    },
    key: (i: number) => Array.from(store.keys())[i] ?? null,
    dump: () => Object.fromEntries(store.entries()),
  };
}

function makeBaseWorkspace(): WorkspaceData {
  const now = Date.now();
  const iso = new Date(now).toISOString();
  const topic1: StudyTopic = {
    id: 'topic-bio-1',
    subjectId: 'subj-bio',
    name: 'Mitosis',
    specCode: 'B2.1',
    completed: false,
    confidence: 1,
    notes: {
      summary: 'Cell division producing two identical daughter cells.',
      sections: [
        {
          id: 'sec-1',
          heading: 'Stages',
          points: ['Prophase', 'Metaphase', 'Anaphase', 'Telophase'],
        },
      ],
      keyTerms: [],
      examTip: '',
      workedExample: '',
      updatedAt: iso,
    },
    createdAt: iso,
  };
  const topic2: StudyTopic = {
    id: 'topic-bio-2',
    subjectId: 'subj-bio',
    name: 'Meiosis',
    specCode: 'B2.2',
    completed: false,
    confidence: 0,
    notes: {
      summary: '',
      sections: [],
      keyTerms: [],
      examTip: '',
      workedExample: '',
      updatedAt: iso,
    },
    createdAt: iso,
  };
  const cards: StudyFlashcard[] = [
    {
      id: 'fc-1',
      subjectId: 'subj-bio',
      topicId: 'topic-bio-1',
      sectionName: 'Cell Division',
      q: 'What happens in metaphase?',
      a: 'Chromosomes line up along the equator.',
      box: 4,
      intervalDays: 12,
      ease: 2.6,
      reps: 7,
      lapses: 1,
      flagged: false,
      dueAt: now - 86_400_000,
      lastReviewedAt: now - 13 * 86_400_000,
      createdAt: iso,
      sourceMcqDeckId: 'mcq-bio-1',
      sourceMcqCardId: 'mcq-c1',
      learningItemId: 'li-meta-1',
    },
    {
      id: 'fc-2',
      subjectId: 'subj-bio',
      topicId: 'topic-bio-1',
      sectionName: 'Cell Division',
      q: 'What happens in metaphase?',
      a: 'Chromosomes line up along the equator.',
      box: 2,
      intervalDays: 3,
      ease: 2.3,
      reps: 2,
      lapses: 0,
      flagged: false,
      dueAt: now + 86_400_000,
      createdAt: iso,
    },
  ];

  return {
    version: 2,
    subjects: [
      {
        id: 'subj-bio',
        name: 'Biology',
        color: '#22c55e',
        examBoard: 'AQA',
        examDate: '2027-05-20',
        weight: 3,
        createdAt: iso,
      },
    ],
    topics: [topic1, topic2],
    flashcards: cards,
    noteFolders: [],
    deckGroups: [],
    mcqFolders: [],
    todos: [
      {
        id: 'todo-1',
        title: 'Revise mitosis past paper',
        subjectId: 'subj-bio',
        subjectOnly: true,
        dueDate: '2027-01-10',
        priority: 2,
        estMins: 45,
        done: false,
        createdAt: iso,
      },
    ],
    calendarBlocks: [
      {
        id: 'blk-1',
        title: 'Biology block',
        date: '2027-01-05',
        startTime: '16:00',
        durationMins: 60,
        kind: 'revision',
        subjectId: 'subj-bio',
        done: false,
      },
    ],
    plannerPrefs: {
      weekdayStart: '16:00',
      weekendStart: '10:00',
      availHours: [2, 2, 2, 2, 2, 4, 4],
    },
    studyMinutesLogged: 0,
    studyStreakDays: 0,
    lastStudyDate: '',
    homeWidgets: {
      dueCards: true,
      schedule: true,
      timer: true,
      todos: true,
      mastery: true,
    },
    updatedAt: iso,
  };
}

function makeGatewayWithMemory(
  initialWs: WorkspaceData,
  initialMcqDecks: AgentMcqDeckDetail[] = []
) {
  let ws = structuredClone(initialWs);
  const decks = new Map<string, AgentMcqDeckDetail>(
    initialMcqDecks.map((d) => [d.id, structuredClone(d)])
  );
  let forcePartialDeckId: string | null = null;
  let forceUnverifiedUpdate = false;

  const toSummary = (d: AgentMcqDeckDetail): QuizDeckSummary => ({
    id: d.id,
    title: d.title,
    subject: d.subject,
    cardCount: d.cardCount,
    sections: d.sections,
    createdAt: '2027-01-01T00:00:00.000Z',
  });

  const access: AgentWorkspaceAccess = {
    uid: 'user-stage2-test',
    getWorkspace: () => ws,
    getMcqDecks: () => Array.from(decks.values()).map(toSummary),
    updateWorkspace: (updater) => {
      ws = updater(structuredClone(ws));
    },
    loadMcqDeckDetail: async (deckId) => {
      const d = decks.get(deckId);
      if (!d) return null;
      const cloned = structuredClone(d);
      if (forcePartialDeckId === deckId && cloned.cards.length > 0) {
        cloned.cards = cloned.cards.slice(0, 1);
      }
      return cloned;
    },
    createMcqDeck: async ({ title, subject, cards }) => {
      const id = `mcq-deck-${decks.size + 1}`;
      const created: AgentMcqDeckDetail = {
        id,
        title,
        subject,
        cardCount: cards.length,
        sections: [{ name: 'General', count: cards.length }],
        cards: cards.map((c, idx) => ({
          ...c,
          id: c.id || `mcq-${id}-${idx + 1}`,
          section: c.section || 'General',
        })),
      };
      decks.set(id, created);
      return { ok: true, deck: toSummary(created), verified: true };
    },
    updateMcqDeck: async ({ deckId, title, subject, cards }) => {
      const existing = decks.get(deckId);
      if (!existing) return { ok: false, error: 'Not found', verified: false };
      const next: AgentMcqDeckDetail = {
        ...existing,
        ...(title ? { title } : {}),
        ...(subject ? { subject } : {}),
        ...(cards
          ? {
              cards: structuredClone(cards),
              cardCount: cards.length,
            }
          : {}),
      };
      decks.set(deckId, next);
      return {
        ok: true,
        deck: toSummary(next),
        pendingSync: forceUnverifiedUpdate,
        verified: !forceUnverifiedUpdate,
      };
    },
    deleteMcqDeck: async (deckId) => {
      const existed = decks.delete(deckId);
      return { ok: existed, verified: existed };
    },
  };

  const gateway = new StudyWebAgentGateway({ workspaceAccess: access });

  async function proposeAndApprove(toolName: string, rawArgs: Record<string, unknown>) {
    const def = gateway.registry.get(toolName);
    assert.ok(def, `Tool ${toolName} must be registered`);
    const validation = def.validate(rawArgs, access);
    assert.equal(
      validation.ok,
      true,
      `Expected ${toolName} validation to succeed, got: ${!validation.ok ? validation.error : ''}`
    );
    const tier = def.classifyPermission
      ? def.classifyPermission(validation.args, access)
      : def.permissionTier;
    assert.notEqual(tier, 'read', `Expected ${toolName} to require approval`);
    const expectedVersion = def.getExpectedVersion?.(validation.args, access);
    const preview = def.buildPreview!(validation.args, access);
    const pending = gateway.permissions.createPendingAction({
      toolName,
      permissionTier: tier as 'ordinary_write' | 'high_impact',
      validatedArgs: validation.args as Record<string, unknown>,
      expectedVersion,
      preview,
    });
    const token = createUserApprovalToken(pending);
    const exec = await gateway.approveAndExecute(pending.actionId, token);
    return { pending, exec };
  }

  return {
    gateway,
    access,
    getWorkspace: () => ws,
    getDeck: (id: string) => decks.get(id),
    setForcePartialDeck: (id: string | null) => {
      forcePartialDeckId = id;
    },
    setForceUnverifiedUpdate: (flag: boolean) => {
      forceUnverifiedUpdate = flag;
    },
    proposeAndApprove,
  };
}

function makeModel(overrides: Partial<AssistantModelDescriptor>): AssistantModelDescriptor {
  return {
    id: 'gemini-2.5-flash',
    label: 'Gemini 2.5 Flash',
    description: 'Fast model',
    capabilitiesVerified: true,
    supportsToolCalling: true,
    supportsStructuredOutput: true,
    supportedThinkingLevels: ['low', 'medium', 'high'],
    performanceTier: 'balanced',
    contextWindowTokens: 1_000_000,
    maxOutputTokens: 8_192,
    reasoning: 'balanced',
    speed: 'fast',
    tier: 'free-and-paid',
    available: true,
    inputCostPerMillionUsd: null,
    outputCostPerMillionUsd: null,
    pricingVerified: false,
    ...overrides,
  };
}

// ─── 1. Model Selection & Routing Reliability ─────────────────────────────────

test('Incompatible live models produce none_compatible and manual incompatible triggers manual_fallback notice', () => {
  const noToolModels: AssistantModelDescriptor[] = [
    makeModel({
      id: 'gemini-small-text',
      label: 'Small Text',
      supportsToolCalling: false,
      contextWindowTokens: 32_000,
    }),
  ];

  // Agent turn needs tool calling — MUST refuse rather than falling back to incompatible model
  const planNone = buildOrchestrationPlan({
    prompt: 'Inspect my Biology flashcards and find duplicates',
    artifactMode: 'auto',
    hasAttachments: false,
    estimatedContextTokens: 500,
    historyTurnCount: 0,
    availableModels: noToolModels,
    preferredModel: 'auto',
    preferredThinking: 'auto',
    efficiencyPreset: 'usage_optimised',
  });
  assert.equal(planNone.executionMode, 'agent');
  assert.equal(planNone.modelSelectionSource, 'none_compatible');
  assert.equal(planNone.selectedModelId, '');
  assert.ok(planNone.unavailableReason && planNone.unavailableReason.length > 10);

  // Manual pick incompatible (too small context + no tool calling) with compatible fallback available
  const mixedModels: AssistantModelDescriptor[] = [
    makeModel({
      id: 'gemini-tiny',
      label: 'Tiny',
      supportsToolCalling: false,
      contextWindowTokens: 2_000,
    }),
    makeModel({
      id: 'gemini-capable',
      label: 'Capable',
      supportsToolCalling: true,
      contextWindowTokens: 200_000,
    }),
  ];
  const planFallback = buildOrchestrationPlan({
    prompt: 'Inspect my Biology flashcards and find duplicates',
    artifactMode: 'auto',
    hasAttachments: false,
    estimatedContextTokens: 5_000,
    historyTurnCount: 0,
    availableModels: mixedModels,
    preferredModel: 'gemini-tiny',
    preferredThinking: 'auto',
    efficiencyPreset: 'usage_optimised',
  });
  assert.equal(planFallback.modelSelectionSource, 'manual_fallback');
  assert.equal(planFallback.selectedModelId, 'gemini-capable');
  assert.ok(planFallback.fallbackNotice && planFallback.fallbackNotice.includes('Tiny'));
});

test('Hybrid artifact + workspace requests route to agent while standalone artifacts stay direct_chat', () => {
  const standalone = classifyTaskAndRouting({
    prompt: 'Generate 5 flashcards about mitosis.',
    artifactMode: 'flashcards',
  });
  assert.equal(standalone.executionMode, 'direct_chat');

  const hybrid = classifyTaskAndRouting({
    prompt: 'Generate 5 flashcards about mitosis and save them to my Biology deck.',
    artifactMode: 'flashcards',
  });
  assert.equal(hybrid.executionMode, 'agent');
  assert.equal(hybrid.includeWrites, true);
  assert.ok(hybrid.selectedToolNames.includes('create_flashcards'));

  const bareExplain = classifyTaskAndRouting({
    prompt: 'Explain mitosis',
    artifactMode: 'auto',
  });
  assert.equal(bareExplain.executionMode, 'direct_chat');
  assert.notEqual(bareExplain.complexity, 'complex');
  assert.notEqual(bareExplain.complexity, 'deep');
});

// ─── 2. Exact-Boundary Limits & Turn Deadline Abort ───────────────────────────

test('Exact maxToolCalls boundary stops immediately with zero extra follow-up model call', async () => {
  const env = makeGatewayWithMemory(makeBaseWorkspace());
  let modelCalls = 0;

  const result = await env.gateway.runAgentTurn({
    model: 'gemini-2.5-flash',
    userPrompt: 'List subjects and overview',
    systemInstruction: 'Inspect the workspace.',
    includeWrites: false,
    limits: { maxToolCalls: 2, maxSteps: 6 },
    callModelStep: async () => {
      modelCalls += 1;
      return {
        outputText: 'Checking workspace.',
        steps: [],
        functionCalls: [
          { id: 'c1', name: 'get_workspace_overview', arguments: {} },
          { id: 'c2', name: 'list_subjects', arguments: {} },
        ],
        usage: { inputTokens: 100, outputTokens: 40, totalTokens: 140 },
      };
    },
  });

  assert.equal(
    modelCalls,
    1,
    'Must NOT execute an extra follow-up model call once maxToolCalls is exactly reached'
  );
  assert.equal(result.hitLoopLimit, true);
  assert.equal(result.limitReason, 'max_tool_calls');
  assert.equal(result.executedReadCount, 2);
});

test('Turn-level deadline aborts an in-flight hanging callModelStep and returns timeout cleanly', async () => {
  const env = makeGatewayWithMemory(makeBaseWorkspace());
  let sawAbort = false;

  const started = Date.now();
  const result = await env.gateway.runAgentTurn({
    model: 'gemini-2.5-flash',
    userPrompt: 'List subjects',
    systemInstruction: 'Inspect the workspace.',
    includeWrites: false,
    limits: { maxExecutionTimeMs: 40, maxSteps: 3 },
    callModelStep: async (req) => {
      await new Promise<void>((_, reject) => {
        const timer = setTimeout(() => reject(new Error('should have timed out')), 5_000);
        req.signal?.addEventListener(
          'abort',
          () => {
            sawAbort = true;
            clearTimeout(timer);
            const err = new Error('aborted');
            err.name = 'AbortError';
            reject(err);
          },
          { once: true }
        );
      });
      throw new Error('unreachable');
    },
  });

  const elapsed = Date.now() - started;
  assert.equal(sawAbort, true);
  assert.ok(elapsed < 1_000, `Expected quick timeout abort, took ${elapsed}ms`);
  assert.equal(result.hitLoopLimit, true);
  assert.equal(result.limitReason, 'timeout');
});

// ─── 3. Partial Usage & Retry Attempt Accounting ──────────────────────────────

test('Failed multi-step turn throws AgentTurnError carrying partial usage without double-counting logical tasks', async () => {
  const env = makeGatewayWithMemory(makeBaseWorkspace());
  let step = 0;
  let trackedAttempts = 0;
  let trackedRetries = 0;
  let trackedFailures = 0;

  let caught: unknown;
  try {
    await env.gateway.runAgentTurn({
      model: 'gemini-2.5-flash',
      userPrompt: 'Inspect workspace',
      systemInstruction: 'Inspect the workspace.',
      includeWrites: false,
      getAttemptStats: () => ({
        endpointAttempts: trackedAttempts,
        retryAttempts: trackedRetries,
        failedCalls: trackedFailures,
      }),
      callModelStep: async () => {
        step += 1;
        if (step === 1) {
          trackedAttempts += 1;
          return {
            outputText: 'Inspecting…',
            steps: [],
            functionCalls: [{ id: 'c1', name: 'list_subjects', arguments: {} }],
            usage: { inputTokens: 120, outputTokens: 30, thoughtTokens: 15, totalTokens: 165 },
          };
        }
        trackedAttempts += 2;
        trackedRetries += 1;
        trackedFailures += 2;
        throw new Error('Upstream 503 after retry');
      },
    });
  } catch (err) {
    caught = err;
  }

  assert.ok(caught instanceof AgentTurnError);
  assert.equal(caught.partialUsage.inputTokens, 120);
  assert.equal(caught.partialUsage.outputTokens, 30);
  assert.equal(caught.partialUsage.thoughtTokens, 15);
  assert.equal(caught.partialUsage.totalTokens, 165);
  assert.equal(caught.endpointAttempts, 3);
  assert.equal(caught.retryAttempts, 1);
  assert.equal(caught.failedCalls, 2);

  let state = createInitialUsageState();
  state = recordAssistantAttempt(state, { provider: 'gemini', logicalTask: true });
  state = recordAssistantError(state, {
    provider: 'gemini',
    model: 'gemini-2.5-flash',
    code: 'provider_error',
    message: caught.message,
    countAttempt: false,
    providerCalls: caught.apiCallCount,
    endpointAttempts: caught.endpointAttempts,
    retryAttempts: caught.retryAttempts,
    failedProviderCalls: caught.failedCalls,
    inputTokens: caught.partialUsage.inputTokens,
    outputTokens: caught.partialUsage.outputTokens,
    thoughtTokens: caught.partialUsage.thoughtTokens,
    totalTokens: caught.partialUsage.totalTokens,
  });

  const totals = getUsageTotals(state);
  assert.equal(totals.today.logicalRequests, 1);
  assert.equal(totals.today.totalTokens, 165);
  assert.equal(totals.today.endpointAttempts, 3);
  assert.equal(totals.today.retryAttempts, 1);
  assert.equal(totals.today.failedProviderCalls, 2);
});

// ─── 4. Action Journal Legacy Migration Privacy Scrub ─────────────────────────

test('Action journal migrates legacy entries and scrubs unredacted titles, raw errors, and verification text even without previousSnapshot', () => {
  const originalLs = globalThis.localStorage;
  const mockLs = makeLocalStorageMock();
  Object.defineProperty(globalThis, 'localStorage', { value: mockLs, configurable: true });

  try {
    const uid = 'privacy-test-uid';
    const key = `studyweb_agent_journal_v1:${uid}`;
    mockLs.setItem(
      key,
      JSON.stringify([
        {
          id: 'j-legacy-1',
          timestamp: Date.now() - 5000,
          toolName: 'update_note',
          permissionTier: 'ordinary_write',
          status: 'failed',
          summary: 'Secret raw note body leaked here',
          affectedResources: [{ type: 'note', id: 'topic-1', title: 'Private Diary Title' }],
          verification: { verified: false, message: 'Failed on Private Diary Title body content' },
          error: 'Could not save secret text inside note body',
        },
      ])
    );

    const journal = new AgentActionJournal(uid);
    const entries = journal.list();
    assert.equal(entries.length, 1);
    assert.ok(!entries[0].summary.includes('Secret raw note body'));
    assert.ok(!JSON.stringify(entries[0]).includes('Private Diary Title'));
    assert.ok(!JSON.stringify(entries[0]).includes('secret text'));

    const persistedRaw = mockLs.getItem(key) || '';
    assert.ok(!persistedRaw.includes('Private Diary Title'));
    assert.ok(!persistedRaw.includes('Secret raw note body'));
    assert.ok(!persistedRaw.includes('secret text'));
  } finally {
    Object.defineProperty(globalThis, 'localStorage', { value: originalLs, configurable: true });
  }
});

// ─── 5. Allowlisted Scoped Deletions (Client + Server) ───────────────────────

test('Only explicitly allowlisted scoped delete tools are permitted on client and server validator', () => {
  for (const allowed of [
    'delete_flashcards',
    'delete_mcq_questions',
    'delete_mcq_deck',
    'delete_task',
    'delete_calendar_block',
  ]) {
    assert.equal(ALLOWED_RESOURCE_DELETE_TOOLS.has(allowed), true);
    assert.equal(isForbiddenAgentToolName(allowed), false);
    const validated = validateAssistantAgentStepRequest({
      provider: 'gemini',
      model: 'gemini-2.5-flash',
      input: 'hello',
      tools: [
        {
          type: 'function',
          name: allowed,
          description: 'Scoped delete',
          parameters: { type: 'object', properties: {} },
        },
      ],
      byok: { provider: 'gemini', apiKey: 'AIzaSyFakeKeyForUnitTest1234567890' },
    });
    assert.equal(validated.tools[0].name, allowed);
  }

  for (const blocked of [
    'delete_note',
    'delete_all_data',
    'purge_workspace',
    'read_api_key',
    'bulk_delete_flashcards',
  ]) {
    assert.equal(isForbiddenAgentToolName(blocked), true, `Client should block ${blocked}`);
    assert.throws(
      () =>
        validateAssistantAgentStepRequest({
          provider: 'gemini',
          model: 'gemini-2.5-flash',
          input: 'hello',
          tools: [
            {
              type: 'function',
              name: blocked,
              description: 'Blocked',
              parameters: { type: 'object', properties: {} },
            },
          ],
          byok: { provider: 'gemini', apiKey: 'AIzaSyFakeKeyForUnitTest1234567890' },
        }),
      `Server validator should reject ${blocked}`
    );
  }
});

// ─── 6. Subject & Spec Tools ──────────────────────────────────────────────────

test('Subject & spec tools update progress and topic metadata without losing note content or links', async () => {
  const env = makeGatewayWithMemory(makeBaseWorkspace());

  const { exec: progressExec } = await env.proposeAndApprove('update_topic_progress', {
    topicId: 'topic-bio-1',
    completed: true,
    confidence: 3,
  });
  assert.equal(progressExec.ok, true);
  assert.equal(progressExec.result?.verification?.verified, true);
  const t = env.getWorkspace().topics.find((x) => x.id === 'topic-bio-1')!;
  assert.equal(t.completed, true);
  assert.equal(t.confidence, 3);
  assert.equal(t.notes.summary, 'Cell division producing two identical daughter cells.');
  assert.equal(t.specCode, 'B2.1');
  assert.equal(env.getWorkspace().flashcards.filter((c) => c.topicId === 'topic-bio-1').length, 2);

  const { exec: addExec } = await env.proposeAndApprove('add_spec_topic', {
    subjectId: 'subj-bio',
    name: 'Active Transport',
    specCode: 'B1.3',
  });
  assert.equal(addExec.ok, true);
  assert.ok(
    env.getWorkspace().topics.some((x) => x.name === 'Active Transport' && x.specCode === 'B1.3')
  );
});

// ─── 7. Flashcard Tools (SRS Preservation, userEdited, Merge, Delete) ─────────

test('Flashcard edits preserve SRS fields and set userEdited on MCQ-linked cards; merge & delete are high_impact', async () => {
  const env = makeGatewayWithMemory(makeBaseWorkspace());

  const { exec: editExec } = await env.proposeAndApprove('update_flashcard', {
    cardId: 'fc-1',
    a: 'Chromosomes align at the metaphase plate.',
  });
  assert.equal(editExec.ok, true);
  const fc1 = env.getWorkspace().flashcards.find((c) => c.id === 'fc-1')!;
  assert.equal(fc1.box, 4);
  assert.equal(fc1.ease, 2.6);
  assert.equal(fc1.reps, 7);
  assert.equal(fc1.lapses, 1);
  assert.equal(fc1.sourceMcqCardId, 'mcq-c1');
  assert.equal(fc1.learningItemId, 'li-meta-1');
  assert.equal(fc1.userEdited, true);

  // Update fc-2 to match the exact edited answer so fc-1 (box 4) & fc-2 (box 2) are exact duplicates
  await env.proposeAndApprove('update_flashcard', {
    cardId: 'fc-2',
    a: 'Chromosomes align at the metaphase plate.',
  });

  const { pending: mergePending, exec: mergeExec } = await env.proposeAndApprove(
    'merge_duplicate_flashcards',
    {
      subjectId: 'subj-bio',
      sectionName: 'Cell Division',
    }
  );
  assert.equal(mergePending.permissionTier, 'high_impact');
  assert.equal(mergeExec.ok, true);
  assert.equal(env.getWorkspace().flashcards.length, 1);
  assert.equal(env.getWorkspace().flashcards[0].id, 'fc-1');
  assert.equal(env.getWorkspace().flashcards[0].box, 4);

  const { pending: delPending, exec: delExec } = await env.proposeAndApprove('delete_flashcards', {
    cardIds: ['fc-1'],
  });
  assert.equal(delPending.permissionTier, 'high_impact');
  assert.equal(delExec.ok, true);
  assert.equal(env.getWorkspace().flashcards.length, 0);
});

// ─── 8. MCQ Tools (Validation, Partial Refusal, Sync/Detach, Verification) ────

test('MCQ tools validate options, refuse partial decks, sync/detach flashcards, and verify persistence', async () => {
  const env = makeGatewayWithMemory(makeBaseWorkspace(), [
    {
      id: 'mcq-bio-1',
      title: 'Cell Division Quiz',
      subject: 'Biology',
      cardCount: 2,
      sections: [{ name: 'Mitosis', count: 2 }],
      cards: [
        {
          id: 'mcq-c1',
          question: 'What happens in metaphase?',
          answer: 'Line up at equator',
          section: 'Mitosis',
          options: ['Line up at equator', 'Split apart'],
          correctIndex: 0,
          learningItemId: 'li-meta-1',
        },
        {
          id: 'mcq-c2',
          question: 'What happens in anaphase?',
          answer: 'Sister chromatids separate',
          section: 'Mitosis',
          options: ['Sister chromatids separate', 'Nuclear envelope reforms'],
          correctIndex: 0,
        },
      ],
    },
  ]);

  // Invalid correctIndex must fail validation
  const appendDef = env.gateway.registry.get('append_mcq_questions')!;
  const bad = appendDef.validate(
    {
      deckId: 'mcq-bio-1',
      questions: [{ question: 'Q?', options: ['A', 'B'], correctIndex: 5 }],
    },
    env.access
  );
  assert.equal(bad.ok, false);

  // Partial hydration MUST refuse mutation
  env.setForcePartialDeck('mcq-bio-1');
  const { exec: partialExec } = await env.proposeAndApprove('reorder_mcq_questions', {
    deckId: 'mcq-bio-1',
    orderedQuestionIds: ['mcq-c2', 'mcq-c1'],
  });
  assert.equal(partialExec.ok, false);
  assert.match(partialExec.error || '', /partial/i);
  env.setForcePartialDeck(null);

  // Deleting an MCQ question detaches linked flashcard safely and preserves SRS
  const { pending: delPending, exec: delExec } = await env.proposeAndApprove('delete_mcq_questions', {
    deckId: 'mcq-bio-1',
    questionIds: ['mcq-c1'],
  });
  assert.equal(delPending.permissionTier, 'high_impact');
  assert.equal(delExec.ok, true);
  assert.equal(env.getDeck('mcq-bio-1')?.cards.length, 1);
  const linkedCard = env.getWorkspace().flashcards.find((c) => c.id === 'fc-1')!;
  assert.equal(linkedCard.sourceDetached, true);
  assert.equal(linkedCard.box, 4);

  // Unverified update reports verified: false honestly
  env.setForceUnverifiedUpdate(true);
  const { exec: unverifiedExec } = await env.proposeAndApprove('append_mcq_questions', {
    deckId: 'mcq-bio-1',
    questions: [
      {
        question: 'What is cytokinesis?',
        options: ['Division of cytoplasm', 'DNA replication'],
        correctIndex: 0,
      },
    ],
  });
  assert.equal(unverifiedExec.result?.verification?.verified, false);
});

// ─── 9. Planner Tasks & Calendar Conflict-Free Scheduling ─────────────────────

test('Planner preserves subjectOnly, Calendar blocks overlaps, and propose_revision_schedule avoids conflicts & duplicate todoIds', async () => {
  const env = makeGatewayWithMemory(makeBaseWorkspace());

  // Preserve subjectOnly on update
  const { exec: taskExec } = await env.proposeAndApprove('update_task', {
    taskId: 'todo-1',
    priority: 3,
  });
  assert.equal(taskExec.ok, true);
  const updatedTodo = env.getWorkspace().todos.find((t) => t.id === 'todo-1')!;
  assert.equal(updatedTodo.priority, 3);
  assert.equal(updatedTodo.subjectOnly, true);

  // Overlapping calendar block must be rejected during validation
  const createBlockDef = env.gateway.registry.get('create_calendar_block')!;
  const overlap = createBlockDef.validate(
    {
      title: 'Overlapping Chemistry',
      date: '2027-01-05',
      startTime: '16:30',
      durationMins: 45,
    },
    env.access
  );
  assert.equal(overlap.ok, false);
  assert.match(!overlap.ok ? overlap.error : '', /overlap/i);

  // Non-overlapping block succeeds
  const { exec: blkExec } = await env.proposeAndApprove('create_calendar_block', {
    title: 'Post-biology review',
    date: '2027-01-05',
    startTime: '17:15',
    durationMins: 30,
    todoId: 'todo-1',
  });
  assert.equal(blkExec.ok, true);

  // propose_revision_schedule is read-only, skips already-scheduled todo-1 and subjectOnly tasks, and never overlaps existing blocks
  const propDef = env.gateway.registry.get('propose_revision_schedule')!;
  assert.equal(propDef.permissionTier, 'read');
  const validProp = propDef.validate(
    { startDate: '2027-01-05', days: 3, sessionMins: 45 },
    env.access
  );
  assert.equal(validProp.ok, true);
  if (validProp.ok) {
    const propRes = await propDef.execute(validProp.args, env.access);
    assert.equal(propRes.ok, true);
    const proposed = (propRes.data?.proposedSessions || []) as Array<{
      date: string;
      startTime: string;
      durationMins: number;
      todoId?: string;
    }>;
    assert.ok(proposed.length >= 1, 'Expected at least 1 conflict-free proposal');
    assert.ok(!proposed.some((p) => p.todoId === 'todo-1'), 'Already-scheduled todo-1 must not be duplicated');
    for (const p of proposed) {
      for (const existing of env.getWorkspace().calendarBlocks) {
        if (existing.date !== p.date) continue;
        const [eh, em] = existing.startTime.split(':').map(Number);
        const [ph, pm] = p.startTime.split(':').map(Number);
        const eStart = eh * 60 + em;
        const eEnd = eStart + existing.durationMins;
        const pStart = ph * 60 + pm;
        const pEnd = pStart + p.durationMins;
        assert.equal(pStart < eEnd && pEnd > eStart, false, `Proposal overlapped existing block on ${p.date}`);
      }
    }
  }
});
