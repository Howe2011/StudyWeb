import assert from 'node:assert/strict';
import test from 'node:test';
import {
  VERIFIED_GEMINI_MODELS,
  VERIFIED_GEMINI_MODEL_MAP,
  isModelEligibleForBillingTier,
  type AssistantModelDescriptor,
} from '../src/lib/assistant/modelCapabilities.ts';
import {
  NOTE_WRITE_TOOLS,
  buildOrchestrationPlan,
  classifyTaskAndRouting,
} from '../src/lib/assistant/modelOrchestrator.ts';
import {
  applyProviderOutcomeToHealthState,
  clearKeyHealthState,
  computeKeyFingerprintSha256,
  computeKeyFingerprintSync,
  createEmptyKeyHealthState,
  evaluateModelEligibility,
  loadKeyHealthState,
  saveKeyHealthState,
} from '../src/lib/assistant/modelHealthStore.ts';
import {
  ARTIFACT_JSON_SCHEMAS,
  AUTO_ARTIFACT_END_TAG,
  AUTO_ARTIFACT_START_TAG,
  createAutoArtifactStreamParser,
  sanitizeAssistantReplyArtifacts,
  validateStructuredArtifact,
} from '../src/lib/assistantArtifactSchema.ts';
import {
  AssistantProviderError,
  isTransientRetryableError,
} from '../src/lib/assistantProviderClient.ts';
import {
  buildContextBundleForPrompt,
  createEmptyContextIndex,
  isDestinationOnlyWritePrompt,
  resolveSubjectDestinationFromPrompt,
  updateStudyWebContextIndex,
} from '../src/lib/studywebContextIndex.ts';
import {
  StudyWebAgentGateway,
  createUserApprovalToken,
} from '../src/lib/agent/index.ts';
import { mapUserProviderError } from '../server/assistantProviders.ts';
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
    dumpAll: () => Array.from(store.entries()),
  };
}

function makeVerifiedCatalog(): AssistantModelDescriptor[] {
  return VERIFIED_GEMINI_MODELS.map((m) => ({
    ...m,
    available: true,
  }));
}

function makeMultiSubjectWorkspace(): WorkspaceData {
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
        id: 'subj_hist',
        name: 'History',
        color: '#f59e0b',
        examBoard: 'Edexcel',
        examDate: '2027-05-22',
        weight: 2,
        createdAt: '2026-01-01T00:00:00.000Z',
      },
      {
        id: 'subj_cs',
        name: 'Computer Science',
        color: '#3b82f6',
        examBoard: 'OCR',
        examDate: '2027-05-28',
        weight: 2,
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ],
    noteFolders: [
      {
        id: 'nf_bio_cells',
        subjectId: 'subj_bio',
        name: 'Cells',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ],
    deckGroups: [],
    mcqFolders: [],
    topics: [
      {
        id: 'topic_hist_treaty',
        subjectId: 'subj_hist',
        name: 'Treaty of Versailles',
        confidence: 3,
        tags: ['history'],
        notes: {
          summary: 'The successful diplomatic agreement reshaped European borders.',
          sections: [
            {
              id: 'sec_h1',
              heading: 'Overview',
              points: ['It was viewed as successful only in specific disarmament clauses.'],
            },
          ],
          keyTerms: [],
          examTip: '',
          workedExample: '',
          updatedAt: '2026-01-05T10:00:00.000Z',
        },
        createdAt: '2026-01-01T00:00:00.000Z',
      },
      {
        id: 'topic_cs_tests',
        subjectId: 'subj_cs',
        name: 'Software Testing',
        confidence: 3,
        tags: ['testing'],
        notes: {
          summary: 'A successful integration test verifies end-to-end persistence.',
          sections: [
            {
              id: 'sec_cs1',
              heading: 'Unit vs Integration',
              points: ['Successful test suites catch state regression early.'],
            },
          ],
          keyTerms: [],
          examTip: '',
          workedExample: '',
          updatedAt: '2026-01-05T10:00:00.000Z',
        },
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ],
    flashcards: [],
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
    studyMinutesLogged: 10,
    updatedAt: '2026-01-10T10:00:00.000Z',
  };
}

test('1. Routing & write permissions: natural write prompts never degrade to read-only inspection', () => {
  const knownSubjectNames = ['Biology', 'History', 'Computer Science'];

  const addNoteBio = classifyTaskAndRouting({
    prompt: 'add a note saying successful to biology',
    artifactMode: 'auto',
    knownSubjectNames,
  });
  assert.equal(addNoteBio.executionMode, 'agent');
  assert.equal(addNoteBio.includeWrites, true);
  assert.deepEqual(addNoteBio.selectedToolNames, [...NOTE_WRITE_TOOLS]);

  // Even when a user forces artifactMode: 'note' while requesting saving to a subject,
  // hybrid routing keeps agent writes enabled instead of dropping write tools.
  const explicitNoteModeSave = classifyTaskAndRouting({
    prompt: 'draft a note on osmosis and save it to Biology',
    artifactMode: 'note',
    knownSubjectNames,
  });
  assert.equal(explicitNoteModeSave.executionMode, 'agent');
  assert.equal(explicitNoteModeSave.includeWrites, true);
  assert.ok(explicitNoteModeSave.selectedToolNames.includes('create_note'));

  const plan = buildOrchestrationPlan({
    prompt: 'add a note saying successful to biology',
    artifactMode: 'auto',
    availableModels: makeVerifiedCatalog(),
    preferredModel: 'auto',
    knownSubjectNames,
  });
  assert.equal(plan.executionMode, 'agent');
  assert.equal(plan.includeWrites, true);
  assert.ok(!/read-only/i.test(plan.decisionReason));
});

test('2. Synchronous workspaceRef updates, note block ID preservation, true verified checks, rejection invariance, and duplicate-execution lock', async () => {
  const prevStorage = globalThis.localStorage;
  globalThis.localStorage = makeMemoryLocalStorage() as unknown as Storage;
  try {
    let currentWorkspace = makeMultiSubjectWorkspace();
    let workspaceRef = currentWorkspace;

    // Mimics AssistantView's synchronous ref update before React state batching
    const updateWorkspaceSync = (updater: (prev: WorkspaceData) => WorkspaceData) => {
      const next = updater(workspaceRef);
      workspaceRef = next;
      currentWorkspace = next;
    };

    const gateway = new StudyWebAgentGateway({
      workspaceAccess: {
        uid: 'uid_sync_verify',
        getWorkspace: () => workspaceRef,
        getMcqDecks: () => [],
        updateWorkspace: updateWorkspaceSync,
      },
    });

    const proposed = await gateway.processToolCall({
      id: 'call_create_1',
      name: 'create_note',
      arguments: {
        title: 'Success Note',
        subjectId: 'Biology notes', // trailing suffix normalized canonically
        markdown: 'Successful',
        blocks: [
          {
            id: 'blk_custom_heading_1',
            type: 'heading',
            level: 2,
            text: 'Success Note',
          },
          {
            id: 'blk_custom_para_1',
            type: 'paragraph',
            text: 'Successful',
          },
        ],
      },
    });

    assert.equal(proposed.resultForModel.ok, true);
    assert.ok(proposed.pendingAction);
    const action = proposed.pendingAction!;
    const proposedBlocks = (action.validatedArgs as { blocks?: Array<{ id: string }> }).blocks || [];
    assert.equal(proposedBlocks.length, 2);
    const generatedId0 = proposedBlocks[0].id;
    const generatedId1 = proposedBlocks[1].id;

    // Approve once -> executes, preserves exact block IDs during re-validation, and verifies live state
    const execRes = await gateway.approveAndExecute(
      action.actionId,
      createUserApprovalToken(action)
    );
    assert.equal(execRes.ok, true);
    assert.equal(execRes.result?.verification?.verified, true);
    assert.equal(execRes.result?.verification?.status, 'verified');
    assert.equal(execRes.action?.status, 'executed');

    const affectedId = String(
      execRes.result?.data?.createdNoteId ||
        execRes.result?.affectedResources?.[0]?.id ||
        ''
    );
    const createdTopic = currentWorkspace.topics.find((t) => t.id === affectedId);
    assert.ok(createdTopic);
    assert.equal(createdTopic.subjectId, 'subj_bio');
    assert.equal(createdTopic.notes.blocks?.[0]?.id, generatedId0);
    assert.equal(createdTopic.notes.blocks?.[1]?.id, generatedId1);

    // Duplicate execution protection on already executed action
    const dupRes = await gateway.approveAndExecute(
      action.actionId,
      createUserApprovalToken(execRes.action!)
    );
    assert.equal(dupRes.ok, false);
    assert.match(String(dupRes.error || ''), /executed|already|pending/i);

    // Rejection invariance
    const proposedReject = await gateway.processToolCall({
      id: 'call_create_2',
      name: 'create_note',
      arguments: {
        title: 'Should Not Save',
        subjectId: 'subj_bio',
        markdown: 'Do not save me.',
      },
    });
    assert.ok(proposedReject.pendingAction);
    const topicCountBeforeReject = currentWorkspace.topics.length;
    const rejected = gateway.rejectPendingAction(proposedReject.pendingAction!.actionId);
    assert.equal(rejected?.status, 'rejected');
    assert.equal(currentWorkspace.topics.length, topicCountBeforeReject);

    // Strict verification failure check: if updateWorkspace drops/ignores writes, verified MUST be false
    const brokenGateway = new StudyWebAgentGateway({
      workspaceAccess: {
        uid: 'uid_broken_verify',
        getWorkspace: () => makeMultiSubjectWorkspace(),
        getMcqDecks: () => [],
        updateWorkspace: () => {
          // intentionally no-op to confirm verification catches failed persistence
        },
      },
    });
    const brokenProposal = await brokenGateway.processToolCall({
      id: 'call_broken',
      name: 'create_note',
      arguments: {
        title: 'Ghost Note',
        subjectId: 'subj_bio',
        markdown: 'Should fail verification.',
      },
    });
    assert.ok(brokenProposal.pendingAction);
    const brokenAction = brokenProposal.pendingAction!;
    const brokenExec = await brokenGateway.approveAndExecute(
      brokenAction.actionId,
      createUserApprovalToken(brokenAction)
    );
    assert.equal(brokenExec.ok, false);
    assert.equal(brokenExec.result?.verification?.verified ?? false, false);
  } finally {
    globalThis.localStorage = prevStorage;
  }
});

test('3. Checkpoint pause and Continue resume skips already-executed reads cleanly', async () => {
  const prevStorage = globalThis.localStorage;
  globalThis.localStorage = makeMemoryLocalStorage() as unknown as Storage;
  try {
    const ws = makeMultiSubjectWorkspace();
    const gateway = new StudyWebAgentGateway({
      workspaceAccess: {
        uid: 'uid_checkpoint',
        getWorkspace: () => ws,
        getMcqDecks: () => [],
        updateWorkspace: () => {},
      },
    });

    // Force step pause via maxSteps: 1 after 1 tool call, then resume from checkpoint
    let resumedSawPriorResult = false;
    const pauseAtStep1 = await gateway.runAgentTurn({
      model: 'gemini-helium',
      thinkingLevel: 'low',
      userPrompt: 'Inspect workspace then finish.',
      systemInstruction: 'Test checkpoint pause and resume',
      toolNames: ['get_workspace_overview', 'create_note'],
      limits: { maxSteps: 1, maxExecutionTimeMs: 90_000 },
      callModelStep: async () => ({
        outputText: '',
        steps: [],
        functionCalls: [
          { id: 'fc_1', name: 'get_workspace_overview', arguments: {} },
        ],
        usage: { inputTokens: 12, outputTokens: 6, totalTokens: 18 },
      }),
    });

    assert.equal(pauseAtStep1.hitLoopLimit, true);
    assert.equal(pauseAtStep1.limitReason, 'max_steps');
    assert.equal(pauseAtStep1.canResume, true);
    assert.ok(pauseAtStep1.checkpoint);

    const resumed = await gateway.runAgentTurn({
      model: 'gemini-helium',
      thinkingLevel: 'low',
      userPrompt: 'Inspect workspace then finish.',
      systemInstruction: 'Test checkpoint pause and resume',
      toolNames: ['get_workspace_overview', 'create_note'],
      resumeCheckpoint: pauseAtStep1.checkpoint,
      limits: { maxSteps: 4, maxExecutionTimeMs: 90_000 },
      callModelStep: async (req) => {
        const stepsArr = Array.isArray(req.input) ? req.input : [];
        if (stepsArr.some((s) => s.type === 'function_result' && s.name === 'get_workspace_overview')) {
          resumedSawPriorResult = true;
        }
        return {
          outputText: 'Resumed and completed cleanly.',
          steps: [],
          functionCalls: [],
          usage: { inputTokens: 18, outputTokens: 9, totalTokens: 27 },
        };
      },
    });

    assert.equal(resumed.hitLoopLimit, false);
    assert.equal(resumed.canResume ?? false, false);
    assert.equal(resumedSawPriorResult, true);
    assert.equal(resumed.finalText, 'Resumed and completed cleanly.');
    assert.equal(resumed.usage.totalTokens, 45);
  } finally {
    globalThis.localStorage = prevStorage;
  }
});

test('4. Structured note schema accepts native blocks without legacy sections and parsers never leak raw sentinel JSON', () => {
  assert.deepEqual(ARTIFACT_JSON_SCHEMAS.note.required, ['type', 'title']);
  assert.ok('blocks' in ARTIFACT_JSON_SCHEMAS.note.properties);

  const validBlocksOnly = validateStructuredArtifact({
    type: 'note',
    title: 'Mitosis Phases',
    summary: 'Nuclear division steps',
    blocks: [
      { type: 'heading', level: 2, text: 'Phases' },
      { type: 'flow', steps: ['Prophase', 'Metaphase', 'Anaphase', 'Telophase'] },
    ],
  });
  assert.equal(validBlocksOnly.ok, true);
  if (validBlocksOnly.ok && validBlocksOnly.payload.type === 'note') {
    assert.equal(validBlocksOnly.payload.blocks?.length, 2);
    assert.equal(validBlocksOnly.payload.sections.length, 0);
  }

  // Stream parser: never emits raw sentinel tags or raw ```json blocks even across chunk splits or invalid payload
  const streamedTexts: string[] = [];
  const streamedArtifacts: unknown[] = [];
  const parser = createAutoArtifactStreamParser({
    onText: (t) => streamedTexts.push(t),
    onArtifact: (a) => streamedArtifacts.push(a),
  });
  const malformedPayload = `Intro line.\n${AUTO_ARTIFACT_START_TAG}\n{bad_json\n${AUTO_ARTIFACT_END_TAG}\nOutro line.`;
  for (let i = 0; i < malformedPayload.length; i += 7) {
    parser.push(malformedPayload.slice(i, i + 7));
  }
  parser.flush();
  const joined = streamedTexts.join('');
  assert.ok(!joined.includes(AUTO_ARTIFACT_START_TAG));
  assert.ok(!joined.includes(AUTO_ARTIFACT_END_TAG));
  assert.ok(!joined.includes('{bad_json'));
  assert.ok(!joined.includes('```json'));
  assert.equal(streamedArtifacts.length, 0);

  // sanitizeAssistantReplyArtifacts extracts valid artifact and strips sentinel markup
  const dirtyReply = `Here is your note.\n${AUTO_ARTIFACT_START_TAG}\n${JSON.stringify({
    type: 'note',
    title: 'Osmosis',
    summary: 'Diffusion of water',
    blocks: [{ type: 'paragraph', text: 'Across a partially permeable membrane.' }],
  })}\n${AUTO_ARTIFACT_END_TAG}`;
  const clean = sanitizeAssistantReplyArtifacts(dirtyReply);
  assert.equal(clean.artifacts.length, 1);
  assert.ok(!clean.cleanText.includes(AUTO_ARTIFACT_START_TAG));
  assert.ok(!clean.cleanText.includes('Diffusion of water'));
  assert.match(clean.cleanText, /Here is your note\./);
});

test('5. Context retrieval scoping: destination-only Biology write never auto-attaches History/CS notes', () => {
  const ws = makeMultiSubjectWorkspace();
  const index = updateStudyWebContextIndex(createEmptyContextIndex('test_scope'), ws, []);

  const prompt = 'add a note saying successful to biology';
  const resolved = resolveSubjectDestinationFromPrompt(index, prompt);
  assert.ok(resolved);
  assert.equal(resolved.subjectId, 'subj_bio');
  assert.equal(resolved.subjectName, 'Biology');
  assert.equal(resolved.matchedBy, 'preposition_name');

  assert.equal(isDestinationOnlyWritePrompt(prompt, index), true);

  const bundle = buildContextBundleForPrompt({
    index,
    query: prompt,
    attachments: [],
    outputMode: 'auto',
  });

  assert.equal(bundle.chunks.length, 0);
  assert.equal(bundle.promptBlock, '');
  assert.equal(bundle.destinationSubject?.subjectId, 'subj_bio');
  assert.equal(bundle.attributions.length, 1);
  assert.equal(bundle.attributions[0].kind, 'subject');
  assert.equal(bundle.attributions[0].subjectId, 'subj_bio');
  assert.equal(bundle.attributions[0].origin, 'destination');
  assert.ok(!bundle.attributions.some((a) => a.subjectId === 'subj_hist' || a.subjectId === 'subj_cs'));
});

test('6. Free-tier model eligibility & per-(uid, keyFingerprint) quota store (never storing raw keys)', async () => {
  const prevStorage = globalThis.localStorage;
  const memStorage = makeMemoryLocalStorage();
  globalThis.localStorage = memStorage as unknown as Storage;
  try {
    const paidOnlyIds = ['gemini-4-carbon', 'gemini-4-neon', 'gemini-4-argon', 'gemini-3.1-pro-preview'];
    for (const id of paidOnlyIds) {
      const spec = VERIFIED_GEMINI_MODEL_MAP.get(id);
      assert.ok(spec, `Missing verified model ${id}`);
      const desc: AssistantModelDescriptor = { ...spec, available: true };
      assert.equal(desc.freeTierEligible, false);
      assert.equal(isModelEligibleForBillingTier(desc, 'free').eligible, false);
      assert.equal(isModelEligibleForBillingTier(desc, 'paid').eligible, true);
    }

    const fakeApiKey = 'AIzaSyFakeSecretUnitTestKey987654321';
    const fpSync = computeKeyFingerprintSync(fakeApiKey);
    const fpSha = await computeKeyFingerprintSha256(fakeApiKey);
    assert.ok(!fpSync.includes(fakeApiKey));
    assert.ok(!fpSha.includes(fakeApiKey));

    // Record limit:0 / quota_exhausted for gemini-4-neon on (uid_1, fpSha)
    const now = Date.now();
    let state = createEmptyKeyHealthState(fpSha);
    state = applyProviderOutcomeToHealthState(state, {
      modelId: 'gemini-4-neon',
      ok: false,
      classification: 'model_quota_exhausted',
      reason: 'limit: 0 on free tier',
      quotaMetric: 'generate_requests_per_model_per_day',
      now,
    });
    saveKeyHealthState('uid_1', state, now);

    // Ensure NO raw API key exists anywhere in localStorage keys or values
    for (const [k, v] of memStorage.dumpAll()) {
      assert.ok(!k.includes(fakeApiKey));
      assert.ok(!v.includes(fakeApiKey));
    }

    const reloaded = loadKeyHealthState('uid_1', fpSha, now + 1000);
    const neonDesc: AssistantModelDescriptor = {
      ...VERIFIED_GEMINI_MODEL_MAP.get('gemini-4-neon')!,
      available: true,
    };
    const eligPaidWithExhausted = evaluateModelEligibility({
      model: neonDesc,
      projectTier: 'paid',
      healthState: reloaded,
      now: now + 1000,
    });
    assert.equal(eligPaidWithExhausted.eligible, false);
    assert.equal(eligPaidWithExhausted.healthStatus, 'quota_exhausted');

    // Different uid isolates cooldown cleanly
    const otherUserState = loadKeyHealthState('uid_2', fpSha, now + 1000);
    assert.equal(Object.keys(otherUserState.models).length, 0);

    // Auto orchestrator excludes exhausted free model and selects healthy fallback
    let freeState = createEmptyKeyHealthState(fpSha);
    freeState = applyProviderOutcomeToHealthState(freeState, {
      modelId: 'gemini-helium',
      ok: false,
      classification: 'model_quota_exhausted',
      reason: 'Daily RPD exhausted',
      now,
    });
    const autoPlan = buildOrchestrationPlan({
      prompt: 'Explain photosynthesis briefly.',
      artifactMode: 'none',
      availableModels: makeVerifiedCatalog(),
      preferredModel: 'auto',
      projectTier: 'free',
      healthState: freeState,
    });
    assert.notEqual(autoPlan.selectedModelId, 'gemini-helium');
    assert.ok(autoPlan.selectedModelId);

    clearKeyHealthState('uid_1', fpSha);
    const cleared = loadKeyHealthState('uid_1', fpSha, now + 2000);
    assert.equal(Object.keys(cleared.models).length, 0);
  } finally {
    globalThis.localStorage = prevStorage;
  }
});

test('7. Google QuotaFailure / RetryInfo / ErrorInfo deep parsing & strict non-retry classification', () => {
  // Model-specific limit: 0 / RPD quota failure
  const quotaErr = {
    status: 429,
    error: {
      code: 429,
      status: 'RESOURCE_EXHAUSTED',
      message: 'Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-3.1-pro-preview',
      details: [
        {
          '@type': 'type.googleapis.com/google.rpc.QuotaFailure',
          violations: [
            {
              quotaMetric: 'generativelanguage.googleapis.com/generate_content_free_tier_requests',
              quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier',
              quotaDimensions: { model: 'models/gemini-3.1-pro-preview' },
              quotaValue: '0',
            },
          ],
        },
        {
          '@type': 'type.googleapis.com/google.rpc.RetryInfo',
          retryDelay: '22s',
        },
      ],
    },
  };
  const mappedQuota = mapUserProviderError(quotaErr, 'Google Gemini', 'gemini-3.1-pro-preview');
  assert.equal(mappedQuota.statusCode, 429);
  assert.equal(mappedQuota.quotaClassification, 'model_quota_exhausted');
  assert.equal(mappedQuota.affectedModelId, 'gemini-3.1-pro-preview');
  assert.equal(mappedQuota.retryAfterMs, 22_000);

  // Billing required ErrorInfo
  const billingErr = {
    status: 403,
    error: {
      code: 403,
      status: 'PERMISSION_DENIED',
      message: 'This model requires billing to be enabled.',
      details: [
        {
          '@type': 'type.googleapis.com/google.rpc.ErrorInfo',
          reason: 'BILLING_DISABLED',
          metadata: { model: 'models/gemini-4-carbon' },
        },
      ],
    },
  };
  const mappedBilling = mapUserProviderError(billingErr, 'Google Gemini', 'gemini-4-carbon');
  assert.equal(mappedBilling.quotaClassification, 'billing_required');
  assert.equal(mappedBilling.billingRequired, true);
  assert.equal(mappedBilling.affectedModelId, 'gemini-4-carbon');

  // Temporary RPM rate limit IS retryable transiently; exhausted/billing/project quota are NOT
  const tempRateErr = new AssistantProviderError('rate_limited', 'Slow down', 429, {
    quotaClassification: 'rate_limit_temporary',
    retryAfterMs: 1200,
  });
  assert.equal(isTransientRetryableError(tempRateErr), true);

  const exhaustedErr = new AssistantProviderError('rate_limited', 'Quota 0', 429, {
    quotaClassification: 'model_quota_exhausted',
  });
  assert.equal(isTransientRetryableError(exhaustedErr), false);

  const projectExhaustedErr = new AssistantProviderError('rate_limited', 'Project exhausted', 429, {
    quotaClassification: 'project_quota_exhausted',
  });
  assert.equal(isTransientRetryableError(projectExhaustedErr), false);

  const billingClientErr = new AssistantProviderError('rate_limited', 'Billing required', 403, {
    quotaClassification: 'billing_required',
    billingRequired: true,
  });
  assert.equal(isTransientRetryableError(billingClientErr), false);
});
