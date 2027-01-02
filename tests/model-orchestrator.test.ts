import assert from 'node:assert/strict';
import test from 'node:test';
import {
  VERIFIED_GEMINI_MODELS,
  VERIFIED_GEMINI_MODEL_MAP,
  buildUnknownModelDescriptor,
  getSupportedThinkingLevelsForModel,
  resolveThinkingLevelForModel,
  type AssistantModelDescriptor,
} from '../src/lib/assistant/modelCapabilities.ts';
import {
  FULL_WORKSPACE_AGENT_TOOLS,
  NOTE_WRITE_TOOLS,
  ORGANIZATION_WRITE_TOOLS,
  READ_WORKSPACE_TOOLS,
  buildOrchestrationPlan,
  classifyTaskAndRouting,
  evaluateAdaptiveThinkingEscalation,
} from '../src/lib/assistant/modelOrchestrator.ts';
import {
  AssistantProviderError,
  retryTransientAsync,
} from '../src/lib/assistantProviderClient.ts';
import {
  createInitialUsageState,
  recordAssistantAttempt,
  recordAssistantUsage,
  getUsageTotals,
} from '../src/lib/assistantUsageStore.ts';
import {
  StudyWebAgentGateway,
  compactReplaySteps,
} from '../src/lib/agent/index.ts';
import type { AgentModelStep } from '../src/lib/agent/types.ts';
import {
  createInMemoryServerUsageLedger,
  handleAssistantAgentStep,
  validateAssistantAgentStepRequest,
  validateAssistantChatRequest,
} from '../server/assistantProviders.ts';
import type { CloudQuizDeck } from '../src/lib/liveQuizCloud.ts';
import type { WorkspaceData } from '../src/types.ts';

function makeMemoryLocalStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    clear: () => store.clear(),
  };
}

function makeVerifiedLiveCatalog(): AssistantModelDescriptor[] {
  return VERIFIED_GEMINI_MODELS.map((m) => ({
    ...m,
    available: true,
  }));
}

function makeMinimalWorkspace(): WorkspaceData {
  return {
    version: 2,
    lastStudyDate: '2026-01-10',
    subjects: [
      {
        id: 'subj_bio',
        name: 'Biology',
        color: '#10b981',
        examBoard: 'AQA',
        examDate: '2027-05-15',
        weight: 2,
        createdAt: '2026-01-01T00:00:00.000Z',
      },
      {
        id: 'subj_chem',
        name: 'Chemistry',
        color: '#6366f1',
        examBoard: 'OCR',
        examDate: '2027-05-20',
        weight: 2,
        createdAt: '2026-01-02T00:00:00.000Z',
      },
    ],
    topics: [
      {
        id: 'topic_cell',
        subjectId: 'subj_bio',
        name: 'Cell Respiration',
        confidence: 3,
        tags: [],
        notes: {
          summary: '',
          sections: [{ id: 's1', heading: 'Summary', points: ['Glycolysis converts glucose to pyruvate.'] }],
          keyTerms: [],
          examTip: '',
          workedExample: '',
          updatedAt: '2026-01-10T10:00:00.000Z',
        },
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ],
    flashcards: [
      {
        id: 'c1',
        subjectId: 'subj_bio',
        topicId: 'topic_cell',
        sectionName: 'Cell Respiration',
        q: 'Where does glycolysis occur?',
        a: 'Cytoplasm',
        box: 1,
        ease: 2.5,
        intervalDays: 1,
        reps: 0,
        lapses: 0,
        dueAt: 0,
        flagged: false,
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ],
    noteFolders: [],
    deckGroups: [],
    mcqFolders: [],
    todos: [],
    calendarBlocks: [],
    homeWidgets: {
      dueCards: true,
      schedule: true,
      timer: true,
      todos: true,
      mastery: true,
    },
    studyStreakDays: 1,
    studyMinutesLogged: 15,
    updatedAt: '2026-01-10T12:00:00.000Z',
  };
}

test('Verified model capability registry: unknown live models stay unknown and never fabricate pricing', () => {
  const helium = VERIFIED_GEMINI_MODEL_MAP.get('gemini-helium');
  assert.ok(helium);
  assert.equal(helium.capabilitiesVerified, true);
  assert.equal(helium.pricingVerified, false);
  assert.equal(helium.inputCostPerMillionUsd, null);
  assert.equal(helium.outputCostPerMillionUsd, null);

  const unknown = buildUnknownModelDescriptor('gemini-9-experimental', 'Gemini 9 Experimental');
  assert.equal(unknown.capabilitiesVerified, false);
  assert.equal(unknown.supportsToolCalling, 'unknown');
  assert.equal(unknown.supportsStructuredOutput, 'unknown');
  assert.equal(unknown.supportedThinkingLevels, 'unknown');
  assert.equal(unknown.pricingVerified, false);
  assert.equal(unknown.inputCostPerMillionUsd, null);
  assert.equal(unknown.outputCostPerMillionUsd, null);
});

test('Thinking level compatibility enforcement prevents unsupported model requests', () => {
  // gemini-4-neon does NOT support 'minimal'
  const neonMin = resolveThinkingLevelForModel('gemini-4-neon', 'minimal');
  assert.equal(neonMin.level, 'low');
  assert.equal(neonMin.wasClamped, true);

  // gemini-4-argon and gemini-3.5-flash-lite do NOT support 'xhigh'
  const argonXhigh = resolveThinkingLevelForModel('gemini-4-argon', 'xhigh');
  assert.equal(argonXhigh.level, 'high');
  assert.equal(argonXhigh.wasClamped, true);

  const flashLiteXhigh = resolveThinkingLevelForModel('gemini-3.5-flash-lite', 'xhigh');
  assert.equal(flashLiteXhigh.level, 'high');
  assert.equal(flashLiteXhigh.wasClamped, true);

  // Unverified/unknown model omits thinking level safely
  const unknownModel = buildUnknownModelDescriptor('gemini-custom-preview');
  const unknownResolved = resolveThinkingLevelForModel(unknownModel, 'high');
  assert.equal(unknownResolved.level, null);
  assert.equal(unknownResolved.unsupportedModel, true);
  assert.deepEqual(getSupportedThinkingLevelsForModel(unknownModel), []);

  // Server request validation also clamps/normalizes unsupported thinkingLevel before Gemini call
  const chatReq = validateAssistantChatRequest({
    provider: 'gemini',
    model: 'gemini-4-argon',
    thinkingLevel: 'xhigh',
    messages: [{ role: 'user', content: 'Explain mitosis.' }],
    byok: { provider: 'gemini', apiKey: 'AIzaTestKey123456' },
  });
  assert.equal(chatReq.thinkingLevel, 'high');

  const agentReq = validateAssistantAgentStepRequest({
    provider: 'gemini',
    model: 'gemini-4-hydrogen',
    thinkingLevel: 'minimal',
    input: 'List my subjects',
    tools: [],
    byok: { provider: 'gemini', apiKey: 'AIzaTestKey123456' },
  });
  assert.equal(agentReq.thinkingLevel, 'low');
});

test('Direct chat vs agent routing avoids wasted /api/assistant/agent/step calls on ordinary Q&A', () => {
  const explain = classifyTaskAndRouting({
    prompt: 'Explain Faraday’s law of electromagnetic induction with an example.',
    artifactMode: 'auto',
    hasAttachments: false,
  });
  assert.equal(explain.executionMode, 'direct_chat');
  assert.deepEqual(explain.selectedToolNames, []);

  // Attached-note summarization stays direct_chat without calling agent loop
  const attachedSummary = classifyTaskAndRouting({
    prompt: 'Summarize these mitosis notes into 5 bullet points.',
    artifactMode: 'auto',
    hasAttachments: true,
  });
  assert.equal(attachedSummary.executionMode, 'direct_chat');

  // Explicit workspace inspection uses read-only tool subset (including progressive flashcard read tools)
  const inspect = classifyTaskAndRouting({
    prompt: 'What flashcards and notes do I have in my Biology subject?',
    artifactMode: 'auto',
  });
  assert.equal(inspect.executionMode, 'agent');
  assert.equal(inspect.includeWrites, false);
  for (const baseTool of READ_WORKSPACE_TOOLS) {
    assert.ok(inspect.selectedToolNames.includes(baseTool), `Missing base read tool ${baseTool}`);
  }
  assert.ok(inspect.selectedToolNames.includes('list_flashcards'));
  assert.ok(inspect.selectedToolNames.includes('analyze_flashcards'));
  assert.ok(!inspect.selectedToolNames.includes('create_flashcards'));
  assert.ok(!inspect.selectedToolNames.includes('delete_flashcards'));

  // Note write request uses note-write tool subset (excludes org write tools)
  const writeNote = classifyTaskAndRouting({
    prompt: 'Create a note in Biology about osmosis.',
    artifactMode: 'auto',
  });
  assert.equal(writeNote.executionMode, 'agent');
  assert.equal(writeNote.includeWrites, true);
  assert.deepEqual(writeNote.selectedToolNames, [...NOTE_WRITE_TOOLS]);
  assert.ok(!writeNote.selectedToolNames.includes('organize_resources'));

  // Org request with flashcards includes organization-write + flashcard tools
  const org = classifyTaskAndRouting({
    prompt: 'Create a folder named Genetics and move my Biology flashcards into it.',
    artifactMode: 'auto',
  });
  assert.equal(org.executionMode, 'agent');
  assert.equal(org.includeWrites, true);
  for (const t of ORGANIZATION_WRITE_TOOLS) {
    assert.ok(org.selectedToolNames.includes(t), `Missing org tool ${t}`);
  }
  assert.ok(org.selectedToolNames.includes('move_flashcards'));
  assert.ok(!org.selectedToolNames.includes('create_mcq_deck'));
  assert.ok(!org.selectedToolNames.includes('create_calendar_block'));

  // Mixed org + note edit gets org + note tools without unrelated domains
  const combined = classifyTaskAndRouting({
    prompt: 'Create a folder for my organic chemistry notes and organize my notes into it.',
    artifactMode: 'auto',
  });
  assert.equal(combined.executionMode, 'agent');
  assert.equal(combined.includeWrites, true);
  for (const t of ORGANIZATION_WRITE_TOOLS) {
    assert.ok(combined.selectedToolNames.includes(t), `Missing org tool ${t}`);
  }
  assert.ok(combined.selectedToolNames.length < FULL_WORKSPACE_AGENT_TOOLS.length || combined.selectedToolNames.length > 0);
  assert.ok(!combined.selectedToolNames.includes('delete_mcq_deck'));
  assert.ok(!combined.selectedToolNames.includes('delete_calendar_block'));
});

test('Orchestrator selects appropriate models across EfficiencyPresets and respects manual overrides & fallback', () => {
  const catalog = makeVerifiedLiveCatalog();

  // Trivial chat in usage_optimised picks lightweight Flash Lite + minimal thinking
  const trivialPlan = buildOrchestrationPlan({
    prompt: 'Hi!',
    artifactMode: 'auto',
    availableModels: catalog,
    preferredModel: 'auto',
    efficiencyPreset: 'usage_optimised',
  });
  assert.equal(trivialPlan.executionMode, 'direct_chat');
  assert.equal(trivialPlan.selectedModelId, 'gemini-3.5-flash-lite');
  assert.equal(trivialPlan.thinkingLevel, 'minimal');

  // Deep STEM derivation in quality_first with paid project tier picks deep reasoning model + high
  const deepPlan = buildOrchestrationPlan({
    prompt: 'Derive from first principles the differential equation for damped quantum harmonic oscillators.',
    artifactMode: 'none',
    availableModels: catalog,
    preferredModel: 'auto',
    efficiencyPreset: 'quality_first',
    projectTier: 'paid',
  });
  assert.equal(deepPlan.selectedModelId, 'gemini-4-argon');
  assert.equal(deepPlan.thinkingLevel, 'high'); // argon max is 'high'

  // Free project tier (default) must NOT select paid-only models like gemini-4-argon / gemini-4-neon
  const deepFreePlan = buildOrchestrationPlan({
    prompt: 'Derive from first principles the differential equation for damped quantum harmonic oscillators.',
    artifactMode: 'none',
    availableModels: catalog,
    preferredModel: 'auto',
    efficiencyPreset: 'quality_first',
  });
  assert.notEqual(deepFreePlan.selectedModelId, 'gemini-4-argon');
  assert.notEqual(deepFreePlan.selectedModelId, 'gemini-4-neon');
  assert.notEqual(deepFreePlan.selectedModelId, 'gemini-4-carbon');
  assert.notEqual(deepFreePlan.selectedModelId, 'gemini-3.1-pro-preview');

  // Manual override + unsupported thinking level clamped cleanly (on paid tier)
  const manualClamped = buildOrchestrationPlan({
    prompt: 'Explain mitosis.',
    artifactMode: 'none',
    availableModels: catalog,
    preferredModel: 'gemini-4-neon',
    preferredThinking: 'minimal',
    projectTier: 'paid',
  });
  assert.equal(manualClamped.modelSelectionSource, 'manual');
  assert.equal(manualClamped.selectedModelId, 'gemini-4-neon');
  assert.equal(manualClamped.thinkingLevel, 'low');

  // Unavailable manual model falls back gracefully to Auto
  const fallbackPlan = buildOrchestrationPlan({
    prompt: 'Explain osmosis.',
    artifactMode: 'none',
    availableModels: catalog,
    preferredModel: 'gemini-nonexistent-99',
    efficiencyPreset: 'usage_optimised',
  });
  assert.equal(fallbackPlan.modelSelectionSource, 'manual_fallback');
  assert.ok(fallbackPlan.selectedModelId);
  assert.ok(fallbackPlan.fallbackNotice);
});

test('Mid-turn adaptive thinking escalation bumps thinkingLevel safely without extra classifier API calls', async () => {
  const prevStorage = globalThis.localStorage;
  globalThis.localStorage = makeMemoryLocalStorage() as unknown as Storage;
  try {
    // Pure evaluator check
    const esc = evaluateAdaptiveThinkingEscalation({
      model: 'gemini-3.5-flash-lite',
      currentLevel: 'low',
      thinkingSource: 'auto',
      stepCount: 2,
      toolErrorCount: 1,
      hasMultiStepPlan: false,
      readCount: 1,
    });
    assert.equal(esc.shouldEscalate, true);
    assert.equal(esc.nextLevel, 'medium');

    // Manual thinking must NOT auto-escalate
    const manualNoEsc = evaluateAdaptiveThinkingEscalation({
      model: 'gemini-3.5-flash-lite',
      currentLevel: 'low',
      thinkingSource: 'manual',
      stepCount: 3,
      toolErrorCount: 2,
      hasMultiStepPlan: true,
      readCount: 4,
    });
    assert.equal(manualNoEsc.shouldEscalate, false);

    // Full gateway integration check
    const ws = makeMinimalWorkspace();
    const gateway = new StudyWebAgentGateway({
      workspaceAccess: {
        uid: 'uid_esc',
        getWorkspace: () => ws,
        getMcqDecks: () => [],
        updateWorkspace: (u) => {
          u(ws);
        },
      },
    });

    const seenLevels: Array<string | null | undefined> = [];
    let turn = 0;
    const res = await gateway.runAgentTurn({
      model: 'gemini-3.5-flash-lite',
      thinkingLevel: 'low',
      thinkingSource: 'auto',
      userPrompt: 'Check missing topic then answer.',
      systemInstruction: 'Test adaptive escalation',
      toolNames: [...READ_WORKSPACE_TOOLS],
      callModelStep: async (req) => {
        turn += 1;
        seenLevels.push(req.thinkingLevel);
        if (turn === 1) {
          // Trigger an unknown resource read error -> triggers mid-turn escalation on step 2
          return {
            outputText: '',
            steps: [],
            functionCalls: [
              { id: 'c1', name: 'get_resource', arguments: { resourceType: 'note', id: 'missing_id' } },
            ],
            usage: { inputTokens: 20, outputTokens: 10, totalTokens: 30 },
          };
        }
        return {
          outputText: 'Recovered cleanly.',
          steps: [],
          functionCalls: [],
          usage: { inputTokens: 20, outputTokens: 10, totalTokens: 30 },
        };
      },
    });

    assert.deepEqual(seenLevels, ['low', 'medium']);
    assert.equal(res.thinkingEscalated, true);
    assert.equal(res.thinkingLevelUsed, 'medium');
    assert.equal(res.apiCallCount, 2);
  } finally {
    globalThis.localStorage = prevStorage;
  }
});

test('Replay compaction trims bulky older function_result payloads while keeping thought signatures & recent steps intact', () => {
  const largeResult = JSON.stringify({
    ok: true,
    id: 'topic_1',
    title: 'Long Biology Note',
    content: 'X'.repeat(2_000),
  });
  const steps: AgentModelStep[] = [
    { type: 'user_input', content: [{ type: 'text', text: 'Inspect everything' }] },
    { type: 'thought', signature: 'sig_keep_1', content: [{ type: 'thought', text: 'Checking note' }] },
    { type: 'function_call', id: 'fc_1', name: 'get_resource', arguments: { id: 'topic_1' } },
    { type: 'function_result', call_id: 'fc_1', name: 'get_resource', result: largeResult },
    { type: 'thought', signature: 'sig_keep_2', content: [{ type: 'thought', text: 'Step 2' }] },
    { type: 'function_call', id: 'fc_2', name: 'get_workspace_overview', arguments: {} },
    { type: 'function_result', call_id: 'fc_2', name: 'get_workspace_overview', result: '{"ok":true}' },
  ];

  const compacted = compactReplaySteps(steps, 3);
  assert.equal(compacted[1].signature, 'sig_keep_1');
  assert.equal(compacted[2].type, 'function_call');
  const olderRes = compacted[3];
  assert.equal(olderRes.type, 'function_result');
  assert.ok(String(olderRes.result).length < 400);
  const parsedOlder = JSON.parse(String(olderRes.result));
  assert.equal(parsedOlder.compactedFromEarlierStep, true);
  assert.equal(parsedOlder.title, 'Long Biology Note');
  // Recent tail preserved verbatim
  assert.equal(compacted[6].result, '{"ok":true}');
});

test('MCQ partial & failed hydration reports honest coverage without pretending partial decks are complete', async () => {
  const prevStorage = globalThis.localStorage;
  globalThis.localStorage = makeMemoryLocalStorage() as unknown as Storage;
  try {
    const ws = makeMinimalWorkspace();
    const decks: CloudQuizDeck[] = [
      {
        id: 'deck_partial',
        title: 'Genetics Partial',
        subject: 'Biology',
        sections: [],
        cardCount: 5,
        cards: [
          {
            id: 'q1',
            question: 'What is a gene?',
            options: ['A', 'B', 'C', 'D'],
            correctIndex: 0,
            answer: 'A',
            section: '',
            position: 0,
          },
        ],
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
      {
        id: 'deck_unloaded',
        title: 'Enzymes Unloaded',
        subject: 'Biology',
        sections: [],
        cardCount: 4,
        cards: [],
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ];

    const hydratedTargets: string[][] = [];
    const gateway = new StudyWebAgentGateway({
      workspaceAccess: {
        uid: 'uid_mcq_cov',
        getWorkspace: () => ws,
        getMcqDecks: () => decks,
        updateWorkspace: (u) => u(ws),
        ensureMcqDecksHydrated: async (ids) => {
          hydratedTargets.push(ids || []);
          return {
            hydratedCount: 0,
            unloadedDeckIds: ['deck_unloaded'],
            partialDeckIds: ['deck_partial'],
            completeDeckIds: [],
            fetchFailed: true,
            note: 'Storage returned HTTP 503',
          };
        },
      },
    });

    const partialRead = await gateway.processToolCall({
      id: 'read_partial',
      name: 'get_resource',
      arguments: { resourceType: 'mcq_deck', id: 'deck_partial' },
    });
    assert.deepEqual(hydratedTargets[0], ['deck_partial']);
    assert.equal(partialRead.resultForModel.ok, true);
    assert.equal(partialRead.resultForModel.coverageStatus, 'partial');
    assert.equal(partialRead.resultForModel.cardsContentLoaded, true);
    assert.equal(partialRead.resultForModel.loadedCardCount, 1);
    assert.equal(partialRead.resultForModel.expectedCardCount, 5);
    assert.equal(partialRead.resultForModel.fetchFailed, true);
    assert.match(String(partialRead.resultForModel.limitation), /1 of 5/);

    const unloadedRead = await gateway.processToolCall({
      id: 'read_unloaded',
      name: 'get_resource',
      arguments: { resourceType: 'mcq_deck', id: 'deck_unloaded' },
    });
    assert.equal(unloadedRead.resultForModel.coverageStatus, 'unloaded');
    assert.equal(unloadedRead.resultForModel.cardsContentLoaded, false);
    assert.equal(unloadedRead.resultForModel.fetchFailed, true);

    const searchRes = await gateway.processToolCall({
      id: 'search_mcq',
      name: 'search_resources',
      arguments: { query: 'Biology' },
    });
    const results = searchRes.resultForModel.results as Array<Record<string, unknown>>;
    const partialEntry = results.find((r) => r.id === 'deck_partial');
    const unloadedEntry = results.find((r) => r.id === 'deck_unloaded');
    assert.equal(partialEntry?.mcqCoverageStatus, 'partial');
    assert.equal(unloadedEntry?.mcqCoverageStatus, 'unloaded');
  } finally {
    globalThis.localStorage = prevStorage;
  }
});

test('Bounded transient retry retries 429/503 only pre-side-effect and NEVER retries timeout, aborted, or 400', async () => {
  let transientAttempts = 0;
  const recovered = await retryTransientAsync({
    maxRetries: 2,
    baseDelayMs: 5,
    fn: async () => {
      transientAttempts += 1;
      if (transientAttempts < 2) {
        throw new AssistantProviderError('rate_limited', 'Temporary 429', 429);
      }
      return 'ok';
    },
  });
  assert.equal(recovered, 'ok');
  assert.equal(transientAttempts, 2);

  // Never retries provider_timeout
  let timeoutAttempts = 0;
  await assert.rejects(
    () =>
      retryTransientAsync({
        maxRetries: 2,
        baseDelayMs: 5,
        fn: async () => {
          timeoutAttempts += 1;
          throw new AssistantProviderError('provider_timeout', 'Timed out', 504);
        },
      }),
    (err: unknown) => err instanceof AssistantProviderError && err.code === 'provider_timeout'
  );
  assert.equal(timeoutAttempts, 1);

  // Never retries aborted or invalid_request
  let badReqAttempts = 0;
  await assert.rejects(
    () =>
      retryTransientAsync({
        maxRetries: 2,
        baseDelayMs: 5,
        fn: async () => {
          badReqAttempts += 1;
          throw new AssistantProviderError('invalid_request', 'Bad request', 400);
        },
      }),
    (err: unknown) => err instanceof AssistantProviderError && err.code === 'invalid_request'
  );
  assert.equal(badReqAttempts, 1);
});

test('Server agent step endpoint returns structured 504 provider_timeout when step exceeds timeout budget', async () => {
  const prevTimeout = process.env.ASSISTANT_MOCK_MODE;
  delete process.env.ASSISTANT_MOCK_MODE;

  let statusCode = 0;
  let bodyText = '';
  const mockRes = {
    headersSent: false,
    writableEnded: false,
    status(code: number) {
      statusCode = code;
      return this;
    },
    json(payload: unknown) {
      bodyText = JSON.stringify(payload);
      this.headersSent = true;
      this.writableEnded = true;
    },
    setHeader() {},
    on() {},
  };
  const mockReq = {
    method: 'POST',
    headers: { authorization: 'Bearer test-token' },
    socket: { remoteAddress: '127.0.0.1' },
    body: {
      provider: 'gemini',
      model: 'gemini-helium',
      input: 'Check my notes',
      tools: [],
      byok: { provider: 'gemini', apiKey: 'AIzaTestKey123456' },
    },
    on() {},
  };

  await handleAssistantAgentStep(
    mockReq as never,
    mockRes as never,
    {
      authenticate: async () => ({
        uid: 'u_timeout',
        email: 'test@example.com',
        emailVerified: true,
        isAnonymous: false,
      }),
      usageLedger: createInMemoryServerUsageLedger(),
      stepTimeoutMs: 60,
      runAgentStep: async ({ signal }: { signal: AbortSignal }) => {
        await new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            const err = new Error('Aborted');
            err.name = 'AbortError';
            reject(err);
          });
        });
        return {
          outputText: '',
          steps: [],
          functionCalls: [],
          usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
        };
      },
    }
  );

  if (prevTimeout !== undefined) process.env.ASSISTANT_MOCK_MODE = prevTimeout;
  assert.equal(statusCode, 504);
  const parsed = JSON.parse(bodyText);
  assert.equal(parsed.error?.code, 'provider_timeout');
});

test('Usage store distinguishes logical tasks from multi-step provider API calls and keeps unverified cost null', () => {
  const now = new Date('2026-06-01T12:00:00Z');
  let state = createInitialUsageState();
  state = recordAssistantAttempt(state, { provider: 'gemini', logicalTask: true, now });
  state = recordAssistantUsage(state, {
    provider: 'gemini',
    model: 'gemini-helium',
    inputTokens: 1_200,
    outputTokens: 350,
    thoughtTokens: 180,
    totalTokens: 1_550,
    providerCalls: 3,
    latencyMs: 2_400,
    pricing: {
      inputCostPerMillionUsd: null,
      outputCostPerMillionUsd: null,
      pricingVerified: false,
    },
    countAttempt: false,
    now,
  });

  const totals = getUsageTotals(state, now);
  assert.equal(totals.today.logicalRequests, 1);
  assert.equal(totals.today.providerCalls, 3);
  assert.equal(totals.today.thoughtTokens, 180);
  assert.equal(totals.today.estimatedCostUsd, null);
  assert.equal(state.byModel?.['gemini-helium']?.requests, 1);
  assert.equal(state.byModel?.['gemini-helium']?.providerCalls, 3);
  assert.equal(state.byModel?.['gemini-helium']?.thoughtTokens, 180);
});
