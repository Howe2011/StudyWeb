import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getAssistantProviderAdapter,
  getAssistantProviderDescriptors,
  validateAssistantChatRequest,
} from '../server/assistantProviders';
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
  estimateTokenCostUsd,
  getUsageTotals,
  recordAssistantError,
  recordAssistantUsage,
  updateAssistantLimits,
} from '../src/lib/assistantUsageStore';
import {
  appendNoteContent,
  buildNewNoteTopic,
  buildStudyFlashcards,
  buildStudyWebContextCatalog,
  markdownToStructuredNote,
  parseFlashcardsFromText,
  parseMcqsFromText,
  replaceNoteContent,
  retrieveRelevantContext,
} from '../src/lib/studywebAssistantTools';
import { parseSseBuffer } from '../src/lib/assistantProviderClient';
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

test('server provider layer enforces Gemini compliance gate and never exposes keys', async () => {
  const descriptors = getAssistantProviderDescriptors();
  const gemini = descriptors.find((p) => p.id === 'gemini');
  assert.ok(gemini);
  assert.equal(gemini.status, 'disabled_compliance');
  assert.equal(gemini.serverKeyConfigured, false);
  assert.equal(gemini.availableModels.length, 0);

  const adapter = getAssistantProviderAdapter('gemini');
  assert.ok(adapter);
  await assert.rejects(
    () =>
      adapter.streamChat({
        model: 'gemini-2.5-flash',
        messages: [{ role: 'user', content: 'Hello' }],
        signal: new AbortController().signal,
        onDelta: () => {},
      }),
    (err: unknown) =>
      typeof err === 'object' &&
      err !== null &&
      (err as { code?: string }).code === 'provider_compliance_disabled'
  );

  // Rejects invalid / non-text payloads
  assert.throws(() =>
    validateAssistantChatRequest({
      provider: 'gemini',
      messages: [{ role: 'user', content: { imageUrl: 'https://example.com/a.png' } }],
    })
  );
  assert.throws(() =>
    validateAssistantChatRequest({ provider: 'unknown_provider', messages: [{ role: 'user', content: 'hi' }] })
  );
});

test('usage store distinguishes measured usage, provider-reported quota, local limits, and estimated costs', () => {
  const now = new Date('2026-12-31T10:00:00.000Z');
  let state = createInitialUsageState();
  assert.equal(state.providerReportedQuota, null);

  // No pricing -> estimated cost stays null (never invented)
  state = recordAssistantUsage(state, {
    provider: 'openai',
    inputTokens: 1200,
    outputTokens: 300,
    now,
  });
  let totals = getUsageTotals(state, now);
  assert.equal(totals.today.requests, 1);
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
  state = recordAssistantUsage(state, {
    provider: 'openai',
    inputTokens: 1000,
    outputTokens: 500,
    pricing: { inputCostPerMillionUsd: 1, outputCostPerMillionUsd: 2 },
    rateLimit: {
      requestsRemaining: 42,
      requestsLimit: 60,
      tokensRemaining: 90_000,
      tokensLimit: 100_000,
      resetAt: '2026-12-31T10:01:00.000Z',
    },
    now,
  });
  state = recordAssistantError(state, {
    provider: 'gemini',
    code: 'provider_compliance_disabled',
    message: 'Disabled pending compliance review',
    now,
  });
  state = updateAssistantLimits(state, { dailyRequestsLimit: 100 });
  totals = getUsageTotals(state, now);
  assert.equal(totals.today.requests, 2);
  assert.equal(totals.today.errors, 1);
  assert.equal(state.providerReportedQuota?.requestsRemaining, 42);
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

test('context retrieval selects only relevant StudyWeb items and artifact builders map to real models', () => {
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

  const fcDrafts = parseFlashcardsFromText(
    'Q: What is Lenz Law?\nA: Induced current opposes the change in flux.\n\nQ: Unit of flux?\nA: Weber'
  );
  assert.equal(fcDrafts.length, 2);
  const realCards = buildStudyFlashcards({
    drafts: fcDrafts,
    subjectId: 'sub_phys',
    sectionName: 'Induction',
  });
  assert.equal(realCards[0].box, 1);
  assert.equal(realCards[0].sectionName, 'Induction');

  const mcqs = parseMcqsFromText(
    'Q: Which unit measures magnetic flux?\nA) Tesla\nB) Weber *\nC) Henry\nD) Volt\nExplanation: Magnetic flux is measured in Webers (Wb).',
    'hard'
  );
  assert.equal(mcqs.length, 1);
  assert.equal(mcqs[0].correctIndex, 1);
  assert.equal(mcqs[0].difficulty, 'hard');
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
