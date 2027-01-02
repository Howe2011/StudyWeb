import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import express from 'express';
import {
  buildModelsFromCatalogResponse,
  createInMemoryServerUsageLedger,
  registerAssistantProviderRoutes,
  validateAssistantChatRequest,
  type AssistantProviderAdapter,
} from '../server/assistantProviders';
import {
  AUTO_ARTIFACT_END_TAG,
  AUTO_ARTIFACT_START_TAG,
  createAutoArtifactStreamParser,
  type StructuredArtifactPayload,
} from '../src/lib/assistantArtifactSchema';
import {
  AssistantProviderError,
  getFallbackProviderCatalog,
  streamAssistantChat,
} from '../src/lib/assistantProviderClient';
import { loadConversations, saveConversations } from '../src/lib/assistantStore';
import {
  createInitialUsageState,
  getUsageTotals,
  recordAssistantAttempt,
  recordAssistantUsage,
} from '../src/lib/assistantUsageStore';
import {
  buildContextBundleForPrompt,
  buildOptimizedChatHistory,
  classifyContextBudgetProfile,
  clearSharedContextIndex,
  CONTEXT_BUDGET_TOKENS,
  estimateTokens,
  retrieveChunksFromIndex,
  updateStudyWebContextIndex,
} from '../src/lib/studywebContextIndex';
import type { CloudQuizDeck } from '../src/lib/liveQuizCloud';
import type { WorkspaceData } from '../src/types';

function makeWorkspace(overrides?: Partial<WorkspaceData>): WorkspaceData {
  return {
    version: 2,
    subjects: [
      {
        id: 'sub_bio',
        name: 'Biology',
        examBoard: 'AQA',
        color: '#10b981',
        examDate: '2027-06-01',
        weight: 2,
        createdAt: '2026-01-01T00:00:00.000Z',
      },
      {
        id: 'sub_phys',
        name: 'Physics',
        examBoard: 'Edexcel',
        color: '#3b82f6',
        examDate: '2027-06-05',
        weight: 2,
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ],
    topics: [],
    flashcards: [],
    todos: [],
    calendarBlocks: [],
    studyMinutesLogged: 0,
    studyStreakDays: 0,
    lastStudyDate: '',
    homeWidgets: { dueCards: true, schedule: true, timer: true, todos: true, mastery: true },
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeTopic(params: {
  id: string;
  subjectId: string;
  name: string;
  summary?: string;
  sections?: Array<{ id: string; heading: string; points: string[] }>;
  updatedAt?: string;
}) {
  return {
    id: params.id,
    subjectId: params.subjectId,
    name: params.name,
    notes: {
      summary: params.summary || '',
      sections: params.sections || [],
      keyTerms: [],
      examTip: '',
      workedExample: '',
      updatedAt: params.updatedAt || '2026-01-01T00:00:00.000Z',
    },
    createdAt: '2026-01-01T00:00:00.000Z',
  };
}

async function withTestServer(
  setup: (app: express.Express) => void,
  run: (baseUrl: string) => Promise<void>
): Promise<void> {
  const app = express();
  app.use(express.json());
  setup(app);
  const server = await new Promise<ReturnType<express.Express['listen']>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  try {
    await run(baseUrl);
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  }
}

// ---------------------------------------------------------------------------
// 1. Auto Output Selection & Streaming Parser
// ---------------------------------------------------------------------------

test('auto stream parser passes plain chat Markdown straight through with zero artifacts', () => {
  let text = '';
  const artifacts: StructuredArtifactPayload[] = [];
  const parser = createAutoArtifactStreamParser({
    onText: (t) => {
      text += t;
    },
    onArtifact: (a) => artifacts.push(a),
  });

  parser.push('## Osmosis\n');
  parser.push('Water moves down a water potential gradient across a partially permeable membrane.');
  parser.flush();

  assert.equal(artifacts.length, 0);
  assert.ok(text.includes('## Osmosis'));
  assert.ok(text.includes('partially permeable membrane'));
});

test('auto stream parser emits validated note, flashcards, and mcq artifacts even across byte-by-byte chunks', () => {
  const textChunks: string[] = [];
  const artifacts: StructuredArtifactPayload[] = [];
  const parser = createAutoArtifactStreamParser({
    onText: (t) => textChunks.push(t),
    onArtifact: (a) => artifacts.push(a),
  });

  const noteJson = JSON.stringify({
    type: 'note',
    title: 'Mitosis',
    summary: 'Identical diploid daughter cells.',
    sections: [{ heading: 'Stages', points: ['Prophase', 'Metaphase'] }],
    keyTerms: [{ term: 'Chromatid', definition: 'One half of a duplicated chromosome.' }],
  });
  const fcJson = JSON.stringify({
    type: 'flashcards',
    title: 'Mitosis Deck',
    deckName: 'Mitosis Deck',
    cards: [{ q: 'What happens in anaphase?', a: 'Sister chromatids separate.' }],
  });
  const mcqJson = JSON.stringify({
    type: 'mcq',
    title: 'Mitosis Quiz',
    deckTitle: 'Mitosis Quiz',
    subject: 'Biology',
    questions: [
      {
        question: 'Where do chromosomes line up in metaphase?',
        options: ['Poles', 'Equator', 'Nucleolus', 'Golgi'],
        correctIndex: 1,
        explanation: 'At the metaphase plate (cell equator).',
        difficulty: 'easy',
      },
    ],
  });

  const fullStream = [
    'Here are your revision resources.\n',
    `${AUTO_ARTIFACT_START_TAG}\n${noteJson}\n${AUTO_ARTIFACT_END_TAG}\n`,
    `${AUTO_ARTIFACT_START_TAG}\n${fcJson}\n${AUTO_ARTIFACT_END_TAG}\n`,
    `${AUTO_ARTIFACT_START_TAG}\n${mcqJson}\n${AUTO_ARTIFACT_END_TAG}\n`,
    'All done!',
  ].join('');

  // Feed 1 character at a time to stress-test sentinel boundary buffering
  for (const ch of fullStream) {
    parser.push(ch);
  }
  parser.flush();

  const combinedText = textChunks.join('');
  assert.equal(combinedText.includes(AUTO_ARTIFACT_START_TAG), false);
  assert.equal(combinedText.includes(AUTO_ARTIFACT_END_TAG), false);
  assert.ok(combinedText.includes('Here are your revision resources.'));
  assert.ok(combinedText.includes('All done!'));

  assert.equal(artifacts.length, 3);
  assert.equal(artifacts[0].type, 'note');
  assert.equal(artifacts[1].type, 'flashcards');
  assert.equal(artifacts[2].type, 'mcq');
});

test('auto stream parser falls back cleanly on malformed JSON and unclosed tag at EOF', () => {
  let out = '';
  const artifacts: StructuredArtifactPayload[] = [];
  const invalidErrors: string[] = [];

  const parser = createAutoArtifactStreamParser({
    onText: (t) => {
      out += t;
    },
    onArtifact: (a) => artifacts.push(a),
    onInvalidArtifact: (_raw, err) => invalidErrors.push(err),
  });

  parser.push(`Intro.\n${AUTO_ARTIFACT_START_TAG}{not valid json${AUTO_ARTIFACT_END_TAG}\nMiddle.\n`);
  // Unclosed tag containing valid note JSON should still flush gracefully
  parser.push(
    `${AUTO_ARTIFACT_START_TAG}${JSON.stringify({
      type: 'flashcards',
      title: 'EOF Deck',
      deckName: 'EOF Deck',
      cards: [{ q: 'Q1', a: 'A1' }],
    })}`
  );
  parser.flush();

  assert.equal(invalidErrors.length, 1);
  assert.ok(!out.includes('```json'));
  assert.ok(!out.includes('{not valid json'));
  assert.ok(!out.includes(AUTO_ARTIFACT_START_TAG));
  assert.equal(artifacts.length, 1);
  assert.equal(artifacts[0].type, 'flashcards');
});

test('validateAssistantChatRequest accepts auto, none, note, flashcards, and mcq modes', () => {
  for (const mode of ['auto', 'none', 'note', 'flashcards', 'mcq'] as const) {
    const validated = validateAssistantChatRequest({
      provider: 'gemini',
      artifactMode: mode,
      messages: [{ role: 'user', content: 'Help me revise.' }],
    });
    assert.equal(validated.artifactMode, mode);
  }
});

test('HTTP chat route handles artifactMode: auto in a single adapter invocation', async () => {
  let calls = 0;
  let seenArtifactMode: string | undefined;

  const adapter: AssistantProviderAdapter = {
    id: 'gemini',
    getSafeDescriptor() {
      return {
        id: 'gemini',
        displayName: 'Auto test Gemini adapter',
        implementationState: 'implemented',
        status: 'ready',
        statusMessage: 'Ready',
        serverKeyConfigured: false,
        supportsStreaming: true,
        supportsStructuredArtifacts: true,
        quotaExposure: 'none',
        externalDashboardUrl: 'https://aistudio.google.com/usage',
        defaultModel: 'gemini-helium',
        availableModels: [],
      };
    },
    async streamChat({ artifactMode, onDelta, onArtifact }) {
      calls += 1;
      seenArtifactMode = artifactMode;
      onDelta('Here is a concise summary.');
      onArtifact?.({
        type: 'flashcards',
        title: 'Quick Deck',
        deckName: 'Quick Deck',
        cards: [{ q: 'SI unit of force?', a: 'Newton (N)' }],
      });
      return { inputTokens: 80, outputTokens: 60, totalTokens: 140, rateLimit: null };
    },
  };

  await withTestServer(
    (app) => {
      registerAssistantProviderRoutes(app, {
        adapters: [adapter],
        usageLedger: createInMemoryServerUsageLedger(),
        authenticate: async () => ({
          uid: 'uid_auto_test',
          email: 'auto@example.com',
          emailVerified: true,
          isAnonymous: false,
        }),
      });
    },
    async (baseUrl) => {
      const deltas: string[] = [];
      const artifacts: StructuredArtifactPayload[] = [];
      await streamAssistantChat({
        provider: 'gemini',
        model: 'gemini-helium',
        artifactMode: 'auto',
        messages: [{ role: 'user', content: 'Make flashcards on Newton laws' }],
        userApi: { provider: 'gemini', apiKey: 'AIza-test-auto-key-123456' },
        baseUrl,
        getHeaders: async (base) => ({ ...base, Authorization: 'Bearer ok' }),
        onDelta: (t) => deltas.push(t),
        onArtifact: (a) => artifacts.push(a),
      });

      assert.equal(calls, 1);
      assert.equal(seenArtifactMode, 'auto');
      assert.equal(deltas.join(''), 'Here is a concise summary.');
      assert.equal(artifacts.length, 1);
      assert.equal(artifacts[0].type, 'flashcards');
    }
  );
});

// ---------------------------------------------------------------------------
// 2. Local Incremental Context Index & Coverage-Aware Retrieval
// ---------------------------------------------------------------------------

test('context index retrieves factual passage at the very end of a >10,000 char note without truncation', () => {
  const fillerPoints = Array.from({ length: 120 }, (_, i) =>
    `Section filler sentence number ${i + 1} discussing general cellular homeostasis and metabolic equilibrium in eukaryotic organisms.`
  );
  const ws = makeWorkspace({
    topics: [
      makeTopic({
        id: 'top_long',
        subjectId: 'sub_bio',
        name: 'Long Cellular Physiology Note',
        summary: 'Very comprehensive physiology overview.',
        sections: [
          { id: 's1', heading: 'Foundations', points: fillerPoints },
          {
            id: 's2',
            heading: 'Terminal Appendix',
            points: [
              'The unique marker enzyme xanthophyll-oxidase catalyzes reaction delta-97 inside peroxisomes.',
            ],
          },
        ],
      }),
    ],
  });

  const totalChars = fillerPoints.join('\n').length;
  assert.ok(totalChars > 10_000);

  const index = updateStudyWebContextIndex(null, ws, [], 'test_long');
  const retrieved = retrieveChunksFromIndex(index, 'xanthophyll-oxidase delta-97 peroxisomes', {
    maxChunks: 3,
    budgetTokens: 900,
  });

  assert.ok(retrieved.results.length >= 1);
  assert.ok(
    retrieved.results.some((r) => r.chunk.content.includes('xanthophyll-oxidase catalyzes reaction delta-97'))
  );
  assert.equal(retrieved.results[0].chunk.heading, 'Terminal Appendix');
});

test('context index supports multi-note retrieval and prevents cross-subject leakage', () => {
  const ws = makeWorkspace({
    topics: [
      makeTopic({
        id: 'top_bio_1',
        subjectId: 'sub_bio',
        name: 'ATP Synthesis',
        sections: [{ id: 's1', heading: 'Chemiosmosis', points: ['Proton gradient drives ATP synthase rotor flux.'] }],
      }),
      makeTopic({
        id: 'top_bio_2',
        subjectId: 'sub_bio',
        name: 'Photosynthesis Light Stage',
        sections: [{ id: 's2', heading: 'Thylakoid', points: ['Photolysis splits water and creates proton flux.'] }],
      }),
      makeTopic({
        id: 'top_phys_1',
        subjectId: 'sub_phys',
        name: 'Magnetic Flux',
        sections: [{ id: 's3', heading: 'Faraday', points: ['Magnetic flux linkage changes induce EMF.'] }],
      }),
    ],
  });

  const index = updateStudyWebContextIndex(null, ws, [], 'test_scope');
  const bioBundle = buildContextBundleForPrompt({
    index,
    query: 'proton flux',
    attachments: [{ scope: 'subject', id: 'sub_bio' }],
  });

  assert.ok(bioBundle.chunks.length >= 2);
  assert.ok(bioBundle.chunks.every((c) => c.chunk.subjectId === 'sub_bio'));
  assert.equal(bioBundle.promptBlock.includes('Magnetic Flux'), false);
  assert.ok(bioBundle.subjectOutline?.includes('Subject outline: Biology'));
});

test('whole-subject attachment balances coverage across topics and flags staged follow-up on budget overflow', () => {
  const topics = Array.from({ length: 8 }, (_, i) =>
    makeTopic({
      id: `top_${i + 1}`,
      subjectId: 'sub_bio',
      name: `Biology Topic ${i + 1}`,
      sections: [
        {
          id: `sec_${i + 1}`,
          heading: `Core Mechanism ${i + 1}`,
          points: Array.from(
            { length: 12 },
            (_, p) =>
              `Detailed syllabus fact ${p + 1} for Biology Topic ${i + 1} explaining unique concept omega-${i + 1}-${p + 1} thoroughly for exam revision.`
          ),
        },
      ],
    })
  );
  const ws = makeWorkspace({ topics });
  const index = updateStudyWebContextIndex(null, ws, [], 'test_staged');

  const bundle = buildContextBundleForPrompt({
    index,
    query: 'Give me a complete revision guide across this whole subject',
    attachments: [{ scope: 'subject', id: 'sub_bio' }],
    budgetTokensOverride: 1_200,
  });

  assert.equal(bundle.coverage.scope, 'subject');
  assert.equal(bundle.coverage.budgetProfile, 'broad-subject');
  assert.equal(bundle.coverage.needsStagedReview, true);
  assert.ok(bundle.coverage.coveredTopicIds.length >= 2);
  assert.ok(bundle.coverage.omittedTopicNames.length > 0);
  assert.ok(bundle.estimatedTokens <= 1_450); // respects tight budget with small outline/coverage note margin
  assert.ok(bundle.promptBlock.includes('Coverage note:'));
});

test('context index updates incrementally, cleans deleted resources, and skips near-duplicate chunks', () => {
  clearSharedContextIndex();
  const baseTopics = [
    makeTopic({
      id: 't1',
      subjectId: 'sub_bio',
      name: 'Enzymes',
      sections: [{ id: 's1', heading: 'Lock and Key', points: ['Substrates bind specifically to active sites.'] }],
    }),
    makeTopic({
      id: 't2',
      subjectId: 'sub_bio',
      name: 'Diffusion',
      sections: [{ id: 's2', heading: 'Passive', points: ['Molecules move from high to low concentration.'] }],
    }),
    makeTopic({
      id: 't3',
      subjectId: 'sub_bio',
      name: 'Active Transport',
      sections: [{ id: 's3', heading: 'ATP Pumps', points: ['Carrier proteins require ATP hydrolysis.'] }],
    }),
  ];
  const mcqDecks: CloudQuizDeck[] = [
    {
      id: 'mcq_1',
      title: 'Enzyme Quiz',
      subject: 'Biology',
      cardCount: 1,
      cards: [{ question: 'Where does a substrate bind?', answer: 'Active site', options: ['Active site', 'Nucleus'] }],
      updatedAt: 1,
    } as unknown as CloudQuizDeck,
  ];

  // Initial build
  const idx1 = updateStudyWebContextIndex(null, makeWorkspace({ topics: baseTopics }), mcqDecks, 'inc_test');
  assert.equal(idx1.stats.lastReindexedResources, 4);
  assert.equal(idx1.stats.lastSkippedResources, 0);

  // Edit 1 of 3 notes
  const updatedTopics = [
    makeTopic({
      id: 't1',
      subjectId: 'sub_bio',
      name: 'Enzymes',
      updatedAt: '2026-02-01T00:00:00.000Z',
      sections: [
        { id: 's1', heading: 'Induced Fit', points: ['Active site subtly changes shape upon binding.'] },
      ],
    }),
    baseTopics[1],
    baseTopics[2],
  ];
  const idx2 = updateStudyWebContextIndex(idx1, makeWorkspace({ topics: updatedTopics }), mcqDecks, 'inc_test');
  assert.equal(idx2.stats.lastReindexedResources, 1);
  assert.equal(idx2.stats.lastSkippedResources, 3); // 2 unchanged notes + 1 unchanged MCQ deck

  // Delete t2 and verify clean removal from resources, chunks, and inverted index
  const afterDelete = updateStudyWebContextIndex(
    idx2,
    makeWorkspace({ topics: [updatedTopics[0], updatedTopics[2]] }),
    mcqDecks,
    'inc_test'
  );
  assert.equal(afterDelete.resources.has('note:t2'), false);
  assert.equal(afterDelete.stats.lastRemovedResources, 1);
  assert.equal(afterDelete.invertedIndex.has('diffusion'), false);

  // Duplicate chunk skipping check
  const dupTopics = [
    makeTopic({
      id: 'dup_a',
      subjectId: 'sub_bio',
      name: 'Respiration Copy A',
      sections: [
        {
          id: 'da',
          heading: 'Glycolysis',
          points: ['Glucose converts into two pyruvate molecules inside the cytoplasm producing net two ATP.'],
        },
      ],
    }),
    makeTopic({
      id: 'dup_b',
      subjectId: 'sub_bio',
      name: 'Respiration Copy B',
      sections: [
        {
          id: 'db',
          heading: 'Glycolysis',
          points: ['Glucose converts into two pyruvate molecules inside the cytoplasm producing net two ATP.'],
        },
      ],
    }),
  ];
  const dupIndex = updateStudyWebContextIndex(null, makeWorkspace({ topics: dupTopics }), [], 'dup_test');
  const dupRes = retrieveChunksFromIndex(dupIndex, 'glucose pyruvate cytoplasm', { maxChunks: 5 });
  assert.equal(dupRes.results.length, 1);
  assert.equal(dupRes.duplicateChunksSkipped, 1);
});

// ---------------------------------------------------------------------------
// 3. Token Efficiency
// ---------------------------------------------------------------------------

test('buildOptimizedChatHistory strips legacy embedded context blocks and enforces rolling window', () => {
  const legacyContextBlock = '\n\n[Relevant StudyWeb context]\n' + 'Very old excerpt text. '.repeat(200);
  const history = Array.from({ length: 16 }, (_, i) => ({
    role: (i % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
    content: i % 2 === 0 ? `Question ${i}${legacyContextBlock}` : `Answer ${i}`,
  }));

  const packed = buildOptimizedChatHistory({
    history,
    currentUserPrompt: 'Latest follow-up question',
    currentContextBlock: 'Fresh single-turn context.',
    maxTurns: 6,
    maxHistoryTokens: 500,
  });

  // 6 history messages + 1 current user message
  assert.equal(packed.messages.length, 7);
  assert.equal(packed.droppedMessageCount, 10);
  // None of the older messages carry legacy context excerpts!
  for (let i = 0; i < packed.messages.length - 1; i += 1) {
    assert.equal(packed.messages[i].content.includes('[Relevant StudyWeb context]'), false);
    assert.equal(packed.messages[i].content.includes('Very old excerpt text.'), false);
  }
  assert.ok(packed.messages[packed.messages.length - 1].content.includes('Fresh single-turn context.'));
  assert.ok(packed.historyTokensEstimate < estimateTokens(legacyContextBlock));
});

test('classifyContextBudgetProfile assigns smaller budget for simple definitions than broad subject reviews', () => {
  const defProfile = classifyContextBudgetProfile({ query: 'What is osmosis?' });
  const broadProfile = classifyContextBudgetProfile({
    query: 'Give me an overview',
    hasSubjectAttachment: true,
  });

  assert.equal(defProfile, 'definition');
  assert.equal(broadProfile, 'broad-subject');
  assert.ok(CONTEXT_BUDGET_TOKENS[defProfile] < CONTEXT_BUDGET_TOKENS[broadProfile]);
});

// ---------------------------------------------------------------------------
// 4. Genuine Model Discovery, Error Distinction & Usage Tracking
// ---------------------------------------------------------------------------

test('genuine model discovery returns only live text models with unknown tier and empty disconnected fallback', () => {
  const fallback = getFallbackProviderCatalog();
  assert.equal(fallback.activeModel, null);
  assert.equal(fallback.providers[0].defaultModel, null);
  assert.deepEqual(fallback.providers[0].availableModels, []);

  const { models, defaultModel } = buildModelsFromCatalogResponse([
    { name: 'models/gemini-1.5-pro', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-2.0-flash', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/text-embedding-004', supportedGenerationMethods: ['embedContent'] },
    { name: 'models/gemini-imagen-3', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-3.5-flash-lite', supportedGenerationMethods: ['generateContent'] },
  ]);

  assert.equal(defaultModel, 'gemini-3.5-flash-lite');
  assert.equal(models.length, 1);
  assert.equal(models[0].id, 'gemini-3.5-flash-lite');
  assert.equal(models[0].available, true);
  assert.equal(models[0].tier, 'free-and-paid');
  assert.equal(models[0].freeTierEligible, true);
});

test('HTTP routes distinguish 429 quota exhaustion (rate_limited) from 404 model unavailability (invalid_model)', async () => {
  const makeErrorAdapter = (code: 'rate_limited' | 'invalid_model', status: number, message: string): AssistantProviderAdapter => ({
    id: 'gemini',
    getSafeDescriptor() {
      return {
        id: 'gemini',
        displayName: 'Error test adapter',
        implementationState: 'implemented',
        status: 'ready',
        statusMessage: 'Ready',
        serverKeyConfigured: false,
        supportsStreaming: true,
        supportsStructuredArtifacts: false,
        quotaExposure: 'none',
        externalDashboardUrl: 'https://aistudio.google.com/usage',
        defaultModel: 'gemini-helium',
        availableModels: [],
      };
    },
    async streamChat() {
      const err = new Error(message) as Error & { code: string; status: number };
      err.code = code;
      err.status = status;
      throw err;
    },
  });

  // 429 rate_limited
  await withTestServer(
    (app) => {
      registerAssistantProviderRoutes(app, {
        adapters: [makeErrorAdapter('rate_limited', 429, 'Quota temporarily reached for this model.')],
        usageLedger: createInMemoryServerUsageLedger(),
        authenticate: async () => ({
          uid: 'uid_err',
          email: 'err@example.com',
          emailVerified: true,
          isAnonymous: false,
        }),
      });
    },
    async (baseUrl) => {
      await assert.rejects(
        () =>
          streamAssistantChat({
            provider: 'gemini',
            model: 'gemini-helium',
            messages: [{ role: 'user', content: 'Hi' }],
            userApi: { provider: 'gemini', apiKey: 'AIza-test-key-123456' },
            baseUrl,
            getHeaders: async (base) => ({ ...base, Authorization: 'Bearer ok' }),
            onDelta: () => {},
          }),
        (err: unknown) => err instanceof AssistantProviderError && err.code === 'rate_limited'
      );
    }
  );

  // 404 invalid_model
  await withTestServer(
    (app) => {
      registerAssistantProviderRoutes(app, {
        adapters: [makeErrorAdapter('invalid_model', 404, 'Model is not available for this key.')],
        usageLedger: createInMemoryServerUsageLedger(),
        authenticate: async () => ({
          uid: 'uid_err2',
          email: 'err2@example.com',
          emailVerified: true,
          isAnonymous: false,
        }),
      });
    },
    async (baseUrl) => {
      await assert.rejects(
        () =>
          streamAssistantChat({
            provider: 'gemini',
            model: 'gemini-missing',
            messages: [{ role: 'user', content: 'Hi' }],
            userApi: { provider: 'gemini', apiKey: 'AIza-test-key-123456' },
            baseUrl,
            getHeaders: async (base) => ({ ...base, Authorization: 'Bearer ok' }),
            onDelta: () => {},
          }),
        (err: unknown) => err instanceof AssistantProviderError && err.code === 'invalid_model'
      );
    }
  );
});

test('usage store tracks context/history estimates and per-model breakdown accurately', () => {
  const now = new Date('2026-12-31T12:00:00');
  let state = createInitialUsageState();
  state = recordAssistantAttempt(state, { provider: 'gemini', now });
  state = recordAssistantUsage(state, {
    provider: 'gemini',
    model: 'gemini-helium',
    inputTokens: 400,
    outputTokens: 200,
    contextTokensEstimate: 250,
    historyTokensEstimate: 90,
    countAttempt: false,
    now,
  });
  state = recordAssistantAttempt(state, { provider: 'gemini', now });
  state = recordAssistantUsage(state, {
    provider: 'gemini',
    model: 'gemini-3.5-flash-lite',
    inputTokens: 120,
    outputTokens: 80,
    contextTokensEstimate: 60,
    historyTokensEstimate: 30,
    countAttempt: false,
    now,
  });

  const totals = getUsageTotals(state, now);
  assert.equal(totals.today.totalTokens, 800);
  assert.equal(totals.today.contextTokensEstimate, 310);
  assert.equal(totals.today.historyTokensEstimate, 120);
  assert.equal(state.byModel?.['gemini-helium']?.totalTokens, 600);
  assert.equal(state.byModel?.['gemini-helium']?.requests, 1);
  assert.equal(state.byModel?.['gemini-3.5-flash-lite']?.totalTokens, 200);
});

// ---------------------------------------------------------------------------
// 5. Backward Compatibility
// ---------------------------------------------------------------------------

test('legacy stored conversations without outputMode/tokenUsage/coverageNotice load cleanly and strip secrets', () => {
  const store = new Map<string, string>();
  const prevStorage = (globalThis as { localStorage?: Storage }).localStorage;
  (globalThis as { localStorage?: Storage }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    clear: () => store.clear(),
    key: (i: number) => Array.from(store.keys())[i] ?? null,
    get length() {
      return store.size;
    },
  };

  try {
    const legacy = [
      {
        id: 'conv_legacy',
        title: 'Old Biology Chat',
        provider: 'gemini' as const,
        model: 'gemini-helium',
        createdAt: 1700000000000,
        updatedAt: 1700000001000,
        messages: [
          { id: 'm1', role: 'user' as const, content: 'Explain mitosis', createdAt: 1700000000000 },
          { id: 'm2', role: 'assistant' as const, content: 'Mitosis produces two identical cells.', createdAt: 1700000001000 },
        ],
        apiKey: 'AIza-must-be-stripped',
      },
    ];
    saveConversations(legacy as unknown as Parameters<typeof saveConversations>[0], 'legacy_uid');

    const raw = Array.from(store.values())[0] ?? '';
    assert.equal(raw.includes('AIza-must-be-stripped'), false);

    const loaded = loadConversations('legacy_uid');
    assert.equal(loaded.length, 1);
    assert.equal(loaded[0].title, 'Old Biology Chat');
    assert.equal(loaded[0].messages.length, 2);
    assert.equal(loaded[0].messages[1].outputMode, undefined);
    assert.equal(loaded[0].messages[1].tokenUsage, undefined);
    assert.equal(loaded[0].messages[1].coverageNotice, undefined);
  } finally {
    (globalThis as { localStorage?: Storage }).localStorage = prevStorage;
  }
});
