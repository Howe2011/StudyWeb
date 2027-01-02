import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import express from 'express';
import {
  AssistantHttpRes,
  AssistantProviderAdapter,
  buildModelsFromCatalogResponse,
  createInMemoryServerUsageLedger,
  getAssistantProviderDescriptors,
  mapUserProviderError,
  registerAssistantProviderRoutes,
  validateAssistantAgentStepRequest,
  validateAssistantChatRequest,
} from '../server/assistantProviders';
import statusHandler from '../api/assistant/status';
import modelsHandler from '../api/assistant/models';
import usageHandler from '../api/assistant/usage';
import chatStreamHandler from '../api/assistant/chat/stream';
import {
  MAX_ORCHESTRATED_AGENT_TOOLS,
  classifyTaskAndRouting,
} from '../src/lib/assistant/modelOrchestrator';
import {
  ARTIFACT_JSON_SCHEMAS,
  validateStructuredArtifact,
  type StructuredArtifactPayload,
} from '../src/lib/assistantArtifactSchema';
import {
  appendMessageToConversation,
  createConversation,
  deleteConversation,
  groupConversationsByDate,
  loadConversations,
  renameConversation,
  saveConversations,
  searchConversations,
  truncateConversationFromMessage,
} from '../src/lib/assistantStore';
import {
  computeUsageProgress,
  createInitialUsageState,
  currentMonthKey,
  estimateTokenCostUsd,
  getRemainingAllowance,
  getUsageHistory,
  getUsageTotals,
  recordAssistantAttempt,
  recordAssistantError,
  recordAssistantUsage,
  todayDayKey,
  updateAssistantLimits,
} from '../src/lib/assistantUsageStore';
import {
  appendNoteContent,
  artifactFromStructuredPayload,
  buildNewNoteTopic,
  buildStudyFlashcards,
  buildStudyWebContextCatalog,
  deduplicateFlashcardsAgainstExisting,
  deduplicateMcqCardsAgainstExisting,
  markdownToStructuredNote,
  parseFlashcardsFromText,
  parseMcqsFromText,
  replaceNoteContent,
  retrieveRelevantContext,
} from '../src/lib/studywebAssistantTools';
import {
  AssistantProviderError,
  fetchServerAssistantUsage,
  parseSseBuffer,
  streamAssistantChat,
} from '../src/lib/assistantProviderClient';
import type { WorkspaceData } from '../src/types';

function makeMockWorkspace(): WorkspaceData {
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
    topics: [
      {
        id: 'top_mitosis',
        subjectId: 'sub_bio',
        name: 'Mitosis and Cell Cycle',
        notes: {
          summary: 'Cell division producing two identical diploid daughter cells.',
          sections: [
            {
              id: 'sec1',
              heading: 'Stages',
              points: ['**Prophase**: chromosomes condense and spindle forms.'],
            },
          ],
          keyTerms: [],
          examTip: '',
          workedExample: '',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
        createdAt: '2026-01-01T00:00:00.000Z',
      },
      {
        id: 'top_em',
        subjectId: 'sub_phys',
        name: 'Electromagnetic Induction',
        notes: {
          summary: 'Changing magnetic flux induces an EMF across a conductor.',
          sections: [
            {
              id: 'sec2',
              heading: 'Faraday Law',
              points: ['Induced EMF is proportional to the rate of change of flux linkage.'],
            },
          ],
          keyTerms: [],
          examTip: '',
          workedExample: '',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ],
    flashcards: [
      {
        id: 'fc1',
        subjectId: 'sub_bio',
        sectionName: 'Cell Division',
        q: 'What happens during metaphase?',
        a: 'Chromosomes align at the cell equator.',
        box: 1,
        dueAt: 0,
        lapses: 2,
        flagged: false,
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ],
    todos: [],
    calendarBlocks: [],
    studyMinutesLogged: 0,
    studyStreakDays: 0,
    lastStudyDate: '',
    homeWidgets: { dueCards: true, schedule: true, timer: true, todos: true, mastery: true },
    updatedAt: '2026-01-01T00:00:00.000Z',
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

test('server provider layer is Gemini-only and never uses website GEMINI_API_KEY', async () => {
  const prevSiteKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'website-server-key-must-never-be-used';
  try {
    const descriptors = getAssistantProviderDescriptors();
    assert.equal(descriptors.length, 1);
    const gemini = descriptors[0];
    assert.equal(gemini.id, 'gemini');
    assert.equal(gemini.implementationState, 'implemented');
    assert.equal(gemini.serverKeyConfigured, false);
    assert.equal(JSON.stringify(descriptors).includes('website-server-key-must-never-be-used'), false);

    // Rejects invalid / non-text payloads and non-Gemini providers
    assert.throws(() =>
      validateAssistantChatRequest({
        provider: 'gemini',
        messages: [{ role: 'user', content: { imageUrl: 'https://example.com/a.png' } }],
      })
    );
    assert.throws(() =>
      validateAssistantChatRequest({
        provider: 'openai',
        messages: [{ role: 'user', content: 'hi' }],
      })
    );
    assert.throws(() =>
      validateAssistantChatRequest({
        provider: 'anthropic',
        messages: [{ role: 'user', content: 'hi' }],
      })
    );
  } finally {
    if (prevSiteKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevSiteKey;
  }
});

test('dynamic Gemini model catalog filters deprecated and non-text models accurately', () => {
  const { models, defaultModel } = buildModelsFromCatalogResponse([
    { name: 'models/gemini-1.5-flash', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-2.0-flash', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-pro', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/text-embedding-004', supportedGenerationMethods: ['embedContent'] },
    { name: 'models/gemini-3.5-flash-lite', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-helium', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-4-hydrogen', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-imagen-preview', supportedGenerationMethods: ['generateContent'] },
  ]);

  assert.equal(defaultModel, 'gemini-helium');
  const ids = models.map((m) => m.id);
  assert.equal(ids.includes('gemini-1.5-flash'), false);
  assert.equal(ids.includes('gemini-2.0-flash'), false);
  assert.equal(ids.includes('gemini-pro'), false);
  assert.equal(ids.includes('text-embedding-004'), false);
  assert.equal(ids.includes('gemini-imagen-preview'), false);

  const helium = models.find((m) => m.id === 'gemini-helium');
  const neon = models.find((m) => m.id === 'gemini-4-neon');
  assert.equal(helium?.available, true);
  assert.equal(helium?.supportsStructuredOutput, true);
  assert.equal(neon, undefined);
  assert.equal(models.every((m) => m.available === true && m.tier === 'free-and-paid' && m.freeTierEligible === true), true);
});

test('Vercel serverless handlers exist and respond properly instead of 404', async () => {
  const makeMockRes = () => {
    const headers: Record<string, string> = {};
    let statusCode = 200;
    let body: unknown = null;
    const res: AssistantHttpRes = {
      status(code: number) {
        statusCode = code;
        return res;
      },
      json(data: unknown) {
        body = data;
        return res;
      },
      setHeader(k: string, v: string) {
        headers[k.toLowerCase()] = v;
        return res;
      },
      writeHead(code: number, h: Record<string, string>) {
        statusCode = code;
        Object.assign(headers, h);
        return res;
      },
      write() {
        return true;
      },
      end() {
        return res;
      },
      on() {
        return res;
      },
      off() {
        return res;
      },
      get writableEnded() {
        return false;
      },
      get headersSent() {
        return false;
      },
    };
    return { res, getStatus: () => statusCode, getBody: () => body };
  };

  // GET /api/assistant/status
  const statusOut = makeMockRes();
  await statusHandler({ method: 'GET', headers: {} }, statusOut.res);
  assert.equal(statusOut.getStatus(), 200);
  const statusBody = statusOut.getBody() as {
    usesWebsiteApiKey?: boolean;
    activeProviderId?: string;
    providers?: Array<{ id: string }>;
  };
  assert.equal(statusBody.usesWebsiteApiKey, false);
  assert.equal(statusBody.activeProviderId, 'gemini');
  assert.equal(statusBody.providers?.length, 1);

  // Unauthenticated POST /api/assistant/models -> 401
  const modelsOut = makeMockRes();
  await modelsHandler({ method: 'POST', headers: {}, body: {} }, modelsOut.res);
  assert.equal(modelsOut.getStatus(), 401);

  // Unauthenticated GET /api/assistant/usage -> 401
  const usageOut = makeMockRes();
  await usageHandler({ method: 'GET', headers: {} }, usageOut.res);
  assert.equal(usageOut.getStatus(), 401);

  // Unauthenticated POST /api/assistant/chat/stream -> 401
  const chatOut = makeMockRes();
  await chatStreamHandler({ method: 'POST', headers: {}, body: {} }, chatOut.res);
  assert.equal(chatOut.getStatus(), 401);
});

test('HTTP routes reject unauthenticated users, non-Gemini keys, and missing keys even if GEMINI_API_KEY is set', async () => {
  const prevSiteKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'website-server-key-must-never-be-used';
  const ledger = createInMemoryServerUsageLedger();
  const fakeAuth = async (req: { headers?: Record<string, string | string[] | undefined> }) => {
    const auth = req.headers?.authorization;
    if (auth === 'Bearer test-user-token') {
      return {
        uid: 'uid_alice',
        email: 'alice@example.com',
        emailVerified: true,
        isAnonymous: false,
      };
    }
    return null;
  };

  try {
    await withTestServer(
      (app) => {
        registerAssistantProviderRoutes(app, {
          authenticate: fakeAuth,
          usageLedger: ledger,
          discoverModels: async () => ({
            models: [
              {
                id: 'gemini-helium',
                label: 'Gemini Helium',
                description: 'Balanced everyday study chat.',
                capabilitiesVerified: true,
                supportsToolCalling: true,
                supportsStructuredOutput: true,
                supportedThinkingLevels: ['minimal', 'low', 'medium', 'high', 'xhigh'],
                defaultThinkingLevel: 'high',
                reasoning: 'balanced',
                speed: 'fast',
                performanceTier: 'balanced',
                contextWindowTokens: 1_048_576,
                maxOutputTokens: 65_536,
                tier: 'free-and-paid',
                pricingVerified: false,
                available: true,
                inputCostPerMillionUsd: null,
                outputCostPerMillionUsd: null,
              },
            ],
            defaultModel: 'gemini-helium',
            checkedAt: '2026-12-31T00:00:00.000Z',
          }),
        });
      },
      async (baseUrl) => {
        // Unauthenticated chat -> 401
        const unauthChat = await fetch(`${baseUrl}/api/assistant/chat/stream`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            provider: 'gemini',
            messages: [{ role: 'user', content: 'Hello' }],
          }),
        });
        assert.equal(unauthChat.status, 401);

        // Unauthenticated usage -> 401
        const unauthUsage = await fetch(`${baseUrl}/api/assistant/usage`);
        assert.equal(unauthUsage.status, 401);

        // Status explicitly states Gemini-only and website API key NOT used
        const statusRes = await fetch(`${baseUrl}/api/assistant/status`);
        assert.equal(statusRes.status, 200);
        const statusJson = (await statusRes.json()) as {
          requiresAuthForChat?: boolean;
          requiresUserApiKey?: boolean;
          usesWebsiteApiKey?: boolean;
          activeProviderId?: string | null;
        };
        assert.equal(statusJson.requiresAuthForChat, true);
        assert.equal(statusJson.requiresUserApiKey, true);
        assert.equal(statusJson.usesWebsiteApiKey, false);
        assert.equal(statusJson.activeProviderId, 'gemini');

        // Authenticated user WITHOUT connected Gemini key -> 403 user_api_not_connected
        const noByokRes = await fetch(`${baseUrl}/api/assistant/chat/stream`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer test-user-token',
          },
          body: JSON.stringify({
            provider: 'gemini',
            messages: [{ role: 'user', content: 'Hello' }],
          }),
        });
        assert.equal(noByokRes.status, 403);
        const noByokJson = (await noByokRes.json()) as { error?: { code?: string } };
        assert.equal(noByokJson.error?.code, 'user_api_not_connected');

        // Authenticated user WITH non-Gemini key -> 403 user_api_not_connected
        const nonGeminiRes = await fetch(`${baseUrl}/api/assistant/chat/stream`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer test-user-token',
          },
          body: JSON.stringify({
            provider: 'gemini',
            messages: [{ role: 'user', content: 'Hello' }],
            byok: { provider: 'openai-compatible', apiKey: 'sk-user-test-key-123456' },
          }),
        });
        assert.equal(nonGeminiRes.status, 403);
        const nonGeminiJson = (await nonGeminiRes.json()) as { error?: { code?: string } };
        assert.equal(nonGeminiJson.error?.code, 'user_api_not_connected');

        // Authenticated user WITH Gemini key probing /api/assistant/models -> 200 without leaking key
        const modelsRes = await fetch(`${baseUrl}/api/assistant/models`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer test-user-token',
          },
          body: JSON.stringify({
            byok: { provider: 'gemini', apiKey: 'AIza-secret-user-test-key-999' },
          }),
        });
        assert.equal(modelsRes.status, 200);
        const modelsText = await modelsRes.text();
        assert.equal(modelsText.includes('AIza-secret-user-test-key-999'), false);
        const modelsJson = JSON.parse(modelsText) as { ok?: boolean; defaultModel?: string };
        assert.equal(modelsJson.ok, true);
        assert.equal(modelsJson.defaultModel, 'gemini-helium');
      }
    );
  } finally {
    if (prevSiteKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevSiteKey;
  }
});

test('HTTP SSE route streams deltas, validated structured artifacts, usage history, and enforces budgets', async () => {
  const fixedNow = new Date('2026-12-31T10:00:00.000Z');
  const ledger = createInMemoryServerUsageLedger({
    dailyRequestsLimit: 2,
    dailyTokensLimit: 500,
    monthlyTokensLimit: 500,
  });

  const testAdapter: AssistantProviderAdapter = {
    id: 'gemini',
    getSafeDescriptor() {
      return {
        id: 'gemini',
        displayName: 'Test-only Gemini adapter',
        implementationState: 'implemented',
        status: 'ready',
        statusMessage: 'Test adapter ready',
        serverKeyConfigured: false,
        supportsStreaming: true,
        supportsStructuredArtifacts: true,
        quotaExposure: 'none',
        externalDashboardUrl: 'https://aistudio.google.com/usage',
        defaultModel: 'gemini-helium',
        availableModels: [
          {
            id: 'gemini-helium',
            label: 'Gemini Helium',
            description: 'Test model',
            capabilitiesVerified: true,
            supportsToolCalling: true,
            supportsStructuredOutput: true,
            supportedThinkingLevels: ['minimal', 'low', 'medium', 'high', 'xhigh'],
            defaultThinkingLevel: 'high',
            reasoning: 'balanced',
            speed: 'fast',
            performanceTier: 'balanced',
            contextWindowTokens: 1_048_576,
            maxOutputTokens: 65_536,
            tier: 'free-and-paid',
            available: true,
            pricingVerified: false,
            inputCostPerMillionUsd: null,
            outputCostPerMillionUsd: null,
          },
        ],
      };
    },
    async streamChat({ onDelta, onArtifact }) {
      onDelta('Here is ');
      onDelta('your quiz.');
      onArtifact?.({ type: 'mcq', title: 'Broken', questions: [] });
      onArtifact?.({
        type: 'mcq',
        title: 'Induction Quiz',
        deckTitle: 'Induction Quiz',
        subject: 'Physics',
        questions: [
          {
            question: 'What is the SI unit of magnetic flux?',
            options: ['Tesla', 'Weber', 'Henry', 'Volt'],
            correctIndex: 1,
            explanation: 'Flux is measured in Webers (Wb).',
            difficulty: 'medium',
          },
        ],
      });
      return { inputTokens: 120, outputTokens: 180, totalTokens: 300, rateLimit: null };
    },
  };

  await withTestServer(
    (app) => {
      registerAssistantProviderRoutes(app, {
        adapters: [testAdapter],
        usageLedger: ledger,
        authenticate: async () => ({
          uid: 'uid_stream_test',
          email: 'stream@example.com',
          emailVerified: true,
          isAnonymous: false,
        }),
        now: () => fixedNow,
      });
    },
    async (baseUrl) => {
      const deltas: string[] = [];
      const artifacts: StructuredArtifactPayload[] = [];
      let usageTokens = 0;

      await streamAssistantChat({
        provider: 'gemini',
        model: 'gemini-helium',
        messages: [{ role: 'user', content: 'Quiz me on flux' }],
        artifactMode: 'mcq',
        userApi: { provider: 'gemini', apiKey: 'AIza-user-test-key-123456' },
        baseUrl,
        getHeaders: async (base) => ({ ...base, Authorization: 'Bearer ok' }),
        onDelta: (t) => deltas.push(t),
        onArtifact: (a) => artifacts.push(a),
        onUsage: (u) => {
          usageTokens = u.totalTokens;
        },
      });

      assert.equal(deltas.join(''), 'Here is your quiz.');
      assert.equal(artifacts.length, 1);
      assert.equal(artifacts[0].type, 'mcq');
      assert.equal(usageTokens, 300);

      const usageSnap = await fetchServerAssistantUsage(baseUrl, async () => ({
        Accept: 'application/json',
        Authorization: 'Bearer ok',
      }));
      assert.ok(usageSnap.snapshot);
      assert.equal(usageSnap.snapshot.today.attemptedRequests, 1);
      assert.equal(usageSnap.snapshot.today.successfulRequests, 1);
      assert.equal(usageSnap.snapshot.today.totalTokens, 300);
      assert.equal(usageSnap.snapshot.history.length, 1);
      assert.equal(usageSnap.snapshot.history[0].date, '2026-12-31');

      await streamAssistantChat({
        provider: 'gemini',
        model: 'gemini-helium',
        messages: [{ role: 'user', content: 'Another quiz' }],
        userApi: { provider: 'gemini', apiKey: 'AIza-user-test-key-123456' },
        baseUrl,
        getHeaders: async (base) => ({ ...base, Authorization: 'Bearer ok' }),
        onDelta: () => {},
      });

      await assert.rejects(
        () =>
          streamAssistantChat({
            provider: 'gemini',
            model: 'gemini-helium',
            messages: [{ role: 'user', content: 'Should fail budget' }],
            userApi: { provider: 'gemini', apiKey: 'AIza-user-test-key-123456' },
            baseUrl,
            getHeaders: async (base) => ({ ...base, Authorization: 'Bearer ok' }),
            onDelta: () => {},
          }),
        (err: unknown) =>
          err instanceof AssistantProviderError &&
          err.status === 429 &&
          err.code === 'usage_budget_exceeded'
      );
    }
  );
});

test('client abort triggers server response-close AbortSignal and records abortedRequests', async () => {
  const ledger = createInMemoryServerUsageLedger();
  let adapterSignalAborted = false;
  let signalAbortResolve: (() => void) | null = null;
  const signalAbortedPromise = new Promise<void>((resolve) => {
    signalAbortResolve = resolve;
  });

  const slowAdapter: AssistantProviderAdapter = {
    id: 'gemini',
    getSafeDescriptor() {
      return {
        id: 'gemini',
        displayName: 'Slow test Gemini adapter',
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
    async streamChat({ signal, onDelta }) {
      onDelta('Partial ');
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 5000);
        signal.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            adapterSignalAborted = true;
            signalAbortResolve?.();
            resolve();
          },
          { once: true }
        );
      });
      return { inputTokens: 10, outputTokens: 5, totalTokens: 15, rateLimit: null };
    },
  };

  await withTestServer(
    (app) => {
      registerAssistantProviderRoutes(app, {
        adapters: [slowAdapter],
        usageLedger: ledger,
        authenticate: async () => ({
          uid: 'uid_abort_test',
          email: 'abort@example.com',
          emailVerified: true,
          isAnonymous: false,
        }),
      });
    },
    async (baseUrl) => {
      const controller = new AbortController();
      const received: string[] = [];

      await assert.rejects(
        () =>
          streamAssistantChat({
            provider: 'gemini',
            model: 'gemini-helium',
            messages: [{ role: 'user', content: 'Stream slowly' }],
            userApi: { provider: 'gemini', apiKey: 'AIza-user-test-key-123456' },
            signal: controller.signal,
            baseUrl,
            getHeaders: async (base) => ({ ...base, Authorization: 'Bearer ok' }),
            onDelta: (t) => {
              received.push(t);
              controller.abort();
            },
          }),
        (err: unknown) => err instanceof AssistantProviderError && err.code === 'aborted'
      );

      assert.equal(received.join(''), 'Partial ');
      await Promise.race([
        signalAbortedPromise,
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error('Upstream AbortSignal was not triggered')), 1500)
        ),
      ]);
      assert.equal(adapterSignalAborted, true);

      let snap = ledger.getSnapshot('uid_abort_test');
      const deadline = Date.now() + 500;
      while (snap.today.abortedRequests === 0 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 10));
        snap = ledger.getSnapshot('uid_abort_test');
      }
      assert.equal(snap.today.attemptedRequests, 1);
      assert.equal(snap.today.abortedRequests, 1);
      assert.equal(snap.today.successfulRequests, 0);
    }
  );
});

test('interrupted SSE stream without event: done rejects with stream_interrupted and preserves partial text', async () => {
  await withTestServer(
    (app) => {
      app.post('/api/assistant/chat/stream', (_req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
        res.write('event: delta\ndata: {"text":"Hello "}\n\n');
        res.write('event: delta\ndata: {"text":"partial"}\n\n');
        res.end();
      });
    },
    async (baseUrl) => {
      const received: string[] = [];
      await assert.rejects(
        () =>
          streamAssistantChat({
            provider: 'gemini',
            model: 'gemini-helium',
            messages: [{ role: 'user', content: 'Hi' }],
            baseUrl,
            getHeaders: async (base) => base,
            onDelta: (t) => received.push(t),
          }),
        (err: unknown) =>
          err instanceof AssistantProviderError && err.code === 'stream_interrupted'
      );
      assert.equal(received.join(''), 'Hello partial');
    }
  );
});

test('usage store computes history and remaining allowance accurately', () => {
  const day1 = new Date('2026-12-30T12:00:00');
  const day2 = new Date('2026-12-31T12:00:00');
  let state = createInitialUsageState();
  state = recordAssistantAttempt(state, { provider: 'gemini', now: day1 });
  state = recordAssistantUsage(state, {
    provider: 'gemini',
    inputTokens: 100,
    outputTokens: 50,
    now: day1,
  });
  state = recordAssistantAttempt(state, { provider: 'gemini', now: day2 });
  state = recordAssistantUsage(state, {
    provider: 'gemini',
    inputTokens: 200,
    outputTokens: 300,
    now: day2,
  });

  const hist = getUsageHistory(state, 14);
  assert.equal(hist.length, 2);
  assert.equal(hist[0].date, todayDayKey(day2));
  assert.equal(hist[0].totalTokens, 500);
  assert.equal(hist[1].date, todayDayKey(day1));
  assert.equal(hist[1].totalTokens, 150);

  const rem = getRemainingAllowance(state, day2);
  assert.equal(rem.dailyRequestsRemaining, state.limits.dailyRequestsLimit - 1);
  assert.equal(rem.dailyTokensRemaining, state.limits.dailyTokensLimit - 500);
  assert.equal(rem.monthlyTokensRemaining, state.limits.monthlyTokensLimit - 650);
});

test('validateStructuredArtifact accepts valid schemas and rejects malformed payloads', () => {
  const validNote = validateStructuredArtifact({
    type: 'note',
    title: 'Faraday Law',
    summary: 'Changing magnetic flux induces an EMF.',
    sections: [{ heading: 'Formula', points: ['EMF = -N dΦ/dt'] }],
    keyTerms: [{ term: 'Magnetic flux', definition: 'Product of B and A perpendicular.' }],
  });
  assert.equal(validNote.ok, true);
  if (validNote.ok) {
    const art = artifactFromStructuredPayload(validNote.payload, { subjectId: 'sub_phys' });
    assert.equal(art.type, 'note');
    assert.equal(art.subjectId, 'sub_phys');
  }

  const badMcq = validateStructuredArtifact({
    type: 'mcq',
    title: 'Bad',
    questions: [
      {
        question: 'Out of range answer',
        options: ['A', 'B'],
        correctIndex: 3, // invalid!
      },
    ],
  });
  assert.equal(badMcq.ok, false);

  const emptyCards = validateStructuredArtifact({
    type: 'flashcards',
    title: 'Empty',
    cards: [],
  });
  assert.equal(emptyCards.ok, false);
});

test('usage store uses local timezone keys and distinguishes attempted, succeeded, failed, and aborted requests', () => {
  const now = new Date(2026, 11, 31, 23, 30, 0); // local time
  let state = createInitialUsageState();
  assert.equal(state.providerReportedQuota, null);
  assert.equal(todayDayKey(now), '2026-12-31');
  assert.equal(currentMonthKey(now), '2026-12');

  // Attempt + succeed (no double count)
  state = recordAssistantAttempt(state, { provider: 'gemini', now });
  state = recordAssistantUsage(state, {
    provider: 'gemini',
    inputTokens: 1200,
    outputTokens: 300,
    countAttempt: false,
    now,
  });
  let totals = getUsageTotals(state, now);
  assert.equal(totals.today.attemptedRequests, 1);
  assert.equal(totals.today.successfulRequests, 1);
  assert.equal(totals.today.totalTokens, 1500);
  assert.equal(totals.today.estimatedCostUsd, null);

  // Explicit unit pricing -> computes estimate accurately
  assert.equal(
    estimateTokenCostUsd(1_000_000, 1_000_000, {
      inputCostPerMillionUsd: 0.5,
      outputCostPerMillionUsd: 1.5,
    }),
    2
  );

  // Attempt + fail
  state = recordAssistantAttempt(state, { provider: 'gemini', now });
  state = recordAssistantError(state, {
    provider: 'gemini',
    code: 'provider_compliance_disabled',
    message: 'Disabled pending compliance review',
    countAttempt: false,
    now,
  });

  // Attempt + abort
  state = recordAssistantAttempt(state, { provider: 'gemini', now });
  state = recordAssistantError(state, {
    provider: 'gemini',
    code: 'aborted',
    message: 'Stopped',
    aborted: true,
    countAttempt: false,
    now,
  });

  state = updateAssistantLimits(state, { dailyRequestsLimit: 100 });
  totals = getUsageTotals(state, now);
  assert.equal(totals.today.attemptedRequests, 3);
  assert.equal(totals.today.successfulRequests, 1);
  assert.equal(totals.today.failedRequests, 1);
  assert.equal(totals.today.abortedRequests, 1);
  assert.equal(computeUsageProgress(25, 100), 25);
});

test('assistantStore groups conversations by date, supports edit/truncate, search, rename, delete, and strips secrets', () => {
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
    let chats = [createConversation('openai', 'test-model')];
    const id = chats[0].id;
    chats = appendMessageToConversation(
      chats,
      id,
      { id: 'u1', role: 'user', content: 'Explain Faraday Law', createdAt: Date.now() },
      true
    );
    chats = appendMessageToConversation(chats, id, {
      id: 'a1',
      role: 'assistant',
      content: 'Initial response',
      createdAt: Date.now(),
    });
    assert.equal(chats[0].title, 'Explain Faraday Law');
    assert.equal(searchConversations(chats, 'faraday').length, 1);

    const grouped = groupConversationsByDate(chats);
    assert.equal(grouped[0].label, 'Today');

    const truncated = truncateConversationFromMessage(chats, id, 'a1');
    assert.equal(truncated[0].messages.length, 1);

    chats = renameConversation(chats, id, 'Physics — Induction');
    saveConversations(
      [{ ...chats[0], apiKey: 'sk-should-not-persist' } as unknown as typeof chats[0]],
      'u_1'
    );
    const serialized = Array.from(store.values())[0] ?? '';
    assert.equal(serialized.includes('sk-should-not-persist'), false);
    assert.equal(loadConversations('u_1')[0].title, 'Physics — Induction');
    assert.equal(deleteConversation(chats, id).length, 0);
  } finally {
    (globalThis as { localStorage?: Storage }).localStorage = prevStorage;
  }
});

test('context retrieval, note/flashcard/MCQ builders, and duplicate-save deduplication work accurately', () => {
  const ws = makeMockWorkspace();
  const catalog = buildStudyWebContextCatalog(ws, []);
  const bioMatches = retrieveRelevantContext(catalog, 'make flashcards for mitosis cell cycle');
  assert.ok(bioMatches.length >= 1);
  assert.ok(bioMatches.some((m) => m.title.includes('Mitosis')));
  assert.equal(bioMatches.some((m) => m.title.includes('Electromagnetic')), false);

  const note = markdownToStructuredNote(
    '## Key Idea\n- **Flux linkage**: product of turns and magnetic flux.\nSummary: Changing flux induces EMF.'
  );
  assert.equal(note.sections.length, 1);
  assert.equal(note.keyTerms.length, 1);
  assert.equal(note.summary, 'Changing flux induces EMF.');

  const topic = buildNewNoteTopic({
    title: 'Lenz Law',
    subjectId: 'sub_phys',
    markdown: '## Rule\n- Opposes the change producing it.',
  });
  assert.equal(topic.noteOnly, true);
  assert.equal(topic.subjectId, 'sub_phys');

  const appended = appendNoteContent(ws.topics[1], '## Extra\n- Slip rings in AC generators.');
  assert.equal(appended.notes.sections.length, 2);

  const replaced = replaceNoteContent(ws.topics[1], '## Replaced\n- Fresh clean summary.');
  assert.equal(replaced.notes.sections.length, 1);
  assert.equal(replaced.notes.sections[0].heading, 'Replaced');

  // Flashcard deduplication against existing cards in same subject + deck
  const fcDrafts = parseFlashcardsFromText(
    'Q: What happens during metaphase?\nA: Chromosomes align at the cell equator.\n\nQ: What is cytokinesis?\nA: Division of the cytoplasm.'
  );
  assert.equal(fcDrafts.length, 2);
  const realCards = buildStudyFlashcards({
    drafts: fcDrafts,
    subjectId: 'sub_bio',
    sectionName: 'Cell Division',
  });
  const fcDedup = deduplicateFlashcardsAgainstExisting(ws.flashcards, realCards);
  assert.equal(fcDedup.uniqueCards.length, 1);
  assert.equal(fcDedup.skippedDuplicates, 1);
  assert.equal(fcDedup.uniqueCards[0].q, 'What is cytokinesis?');

  // MCQ deduplication when updating existing deck
  const mcqs = parseMcqsFromText(
    'Q: Which unit measures magnetic flux?\nA) Tesla\nB) Weber *\nC) Henry\nD) Volt\nExplanation: Magnetic flux is measured in Webers (Wb).',
    'hard'
  );
  assert.equal(mcqs.length, 1);
  assert.equal(mcqs[0].correctIndex, 1);
  assert.equal(mcqs[0].difficulty, 'hard');

  const mcqDedup = deduplicateMcqCardsAgainstExisting(
    [{ question: 'which unit measures   magnetic flux?' }],
    [
      { question: 'Which unit measures magnetic flux?' },
      { question: 'Which unit measures magnetic flux density?' },
    ]
  );
  assert.equal(mcqDedup.uniqueCards.length, 1);
  assert.equal(mcqDedup.skippedDuplicates, 1);
});

test('parseSseBuffer handles incremental stream events cleanly', () => {
  const first = parseSseBuffer('event: delta\ndata: {"text":"Hi"}\n\nevent: us');
  assert.equal(first.events.length, 1);
  const second = parseSseBuffer(
    `${first.remainder}age\ndata: {"totalTokens":42}\n\nevent: done\ndata: {"ok":true}\n\n`
  );
  assert.equal(second.events.length, 2);
  assert.equal(second.events[0].event, 'usage');
  assert.equal(second.events[1].event, 'done');
});

test('all server and Vercel API endpoints have explicit .ts relative ESM imports with no .tsx dependencies', () => {
  const rootDir = process.cwd();
  const entryFiles = [
    'api/assistant/chat/stream.ts',
    'api/assistant/agent/step.ts',
    'api/assistant/status.ts',
    'api/assistant/usage.ts',
    'api/assistant/models.ts',
    'api/ai/autoformat.ts',
    'api/ai/test-key.ts',
    'api/import/url.ts',
    'api/quiz/grade.ts',
    'api/quiz/grade-batch.ts',
    'server.ts',
    'server/assistantProviders.ts',
    'server/aiRouter.ts',
    'server/security.ts',
    'server/quizDb.ts',
    'server/quizEngine.ts',
    'server/webImport.ts',
  ];

  const visited = new Set<string>();
  const issues: string[] = [];

  const resolveRelative = (fromFile: string, spec: string): string => {
    const absRaw = path.resolve(rootDir, path.dirname(fromFile), spec);
    for (const candidate of [absRaw, `${absRaw}.ts`, `${absRaw}.tsx`, `${absRaw}.js`, `${absRaw}.mjs`]) {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return path.relative(rootDir, candidate);
      }
    }
    return `MISSING:${path.relative(rootDir, absRaw)}`;
  };

  const walk = (relFile: string) => {
    if (visited.has(relFile) || relFile.startsWith('MISSING:')) return;
    visited.add(relFile);
    const fullPath = path.resolve(rootDir, relFile);
    if (!fs.existsSync(fullPath)) return;
    const content = fs.readFileSync(fullPath, 'utf8');
    const importRegex =
      /(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"](\.[^'"]+)['"]|import\(\s*['"](\.[^'"]+)['"]\s*\)/g;
    let match: RegExpExecArray | null;
    while ((match = importRegex.exec(content)) !== null) {
      const spec = match[1] || match[2];
      const target = resolveRelative(relFile, spec);
      if (target.startsWith('MISSING:')) {
        issues.push(`${relFile} imports missing module ${spec}`);
        continue;
      }
      if (path.extname(spec) !== '.ts') {
        issues.push(`${relFile} has non-.ts relative import "${spec}" -> ${target}`);
      }
      if (target.endsWith('.tsx')) {
        issues.push(`${relFile} pulls TSX module "${spec}" -> ${target}`);
      }
      walk(target);
    }
  };

  for (const entry of entryFiles) {
    walk(entry);
  }

  assert.deepEqual(issues, []);
});

test('AI reliability regression: GoogleGenAiError statusCode, network 503, 48-tool cap, and valid JSON Schema', () => {
  // 1. Speakeasy GoogleGenAiError sets .statusCode & .error.message (not .status)
  const sdkKeyErr = {
    name: 'CreateInteractionClientError',
    statusCode: 400,
    error: { message: 'API_KEY_INVALID: API key not valid.' },
    message: 'API error occurred',
  };
  const mappedKey = mapUserProviderError(sdkKeyErr, 'Gemini');
  assert.equal(mappedKey.statusCode, 403);
  assert.equal(mappedKey.code, 'user_api_invalid');

  const sdkBadReq = {
    name: 'CreateInteractionClientError',
    statusCode: 400,
    error: { message: 'Invalid tool declaration in request.' },
    message: 'API error occurred',
  };
  const mappedBadReq = mapUserProviderError(sdkBadReq, 'Gemini');
  assert.equal(mappedBadReq.statusCode, 400);
  assert.equal(mappedBadReq.code, 'invalid_request');

  const netErr = new TypeError('fetch failed');
  const mappedNet = mapUserProviderError(netErr, 'Gemini');
  assert.equal(mappedNet.statusCode, 503);

  // 2. Multi-domain prompt never exceeds server MAX_AGENT_TOOLS (48)
  const allDomainsPrompt =
    'Reorganize my notes, folders, specification topics, flashcards, mcq questions, planner tasks, calendar schedule, dashboard layout preferences, and analyze my weak areas';
  const routed = classifyTaskAndRouting({
    prompt: allDomainsPrompt,
    artifactMode: 'auto',
  });
  assert.ok(routed.selectedToolNames.length <= MAX_ORCHESTRATED_AGENT_TOOLS);
  assert.equal(MAX_ORCHESTRATED_AGENT_TOOLS, 48);

  // 3. String phasePrompt validates cleanly on /api/assistant/agent/step
  const stepReq = validateAssistantAgentStepRequest({
    provider: 'gemini',
    model: 'gemini-3.5-flash-lite',
    input: 'PASS or NOTE check on draft summary',
    tools: [],
  });
  assert.equal(typeof stepReq.input, 'string');

  // 4. Artifact JSON schemas include explicit string types and block item properties
  assert.equal(ARTIFACT_JSON_SCHEMAS.mcq.properties.questions.items.properties.difficulty.type, 'string');
  assert.ok(ARTIFACT_JSON_SCHEMAS.note.properties.blocks.items.properties.type);

  // 5. AssistantView multi-model phase passes phasePrompt string directly (not {role, content})
  const assistantSrc = fs.readFileSync('src/components/AssistantView.tsx', 'utf8');
  assert.ok(assistantSrc.includes('input: phasePrompt'));
  assert.ok(!assistantSrc.includes("input: [{ role: 'user', content: phasePrompt }]"));
});


