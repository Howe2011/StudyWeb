import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AgentActionJournal,
  AgentPermissionManager,
  AgentToolRegistry,
  computeCanonicalArgsHash,
  createUserApprovalToken,
  isForbiddenAgentToolName,
  registerDefaultStudyWebTools,
  StudyWebAgentGateway,
} from '../src/lib/agent/index.ts';
import type { AgentWorkspaceAccess } from '../src/lib/agent/types.ts';
import { loadConversations, saveConversations } from '../src/lib/assistantStore.ts';
import {
  createInMemoryServerUsageLedger,
  handleAssistantAgentStep,
  validateAssistantAgentStepRequest,
} from '../server/assistantProviders.ts';
import type { CloudQuizDeck } from '../src/lib/liveQuizCloud.ts';
import type { StructuredNoteData, WorkspaceData } from '../src/types.ts';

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

function makeEmptyNote(): StructuredNoteData {
  return {
    summary: '',
    sections: [],
    keyTerms: [],
    examTip: '',
    workedExample: '',
    updatedAt: '2026-01-10T10:00:00.000Z',
  };
}

function makeNoteWithText(text: string, heading = 'Summary'): StructuredNoteData {
  return {
    summary: '',
    sections: [{ id: 'sec_1', heading, points: [text] }],
    keyTerms: [],
    examTip: '',
    workedExample: '',
    updatedAt: '2026-01-10T10:00:00.000Z',
  };
}

function createSampleWorkspace(): WorkspaceData {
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
        color: '#3b82f6',
        examBoard: 'OCR',
        examDate: '2027-05-20',
        weight: 2,
        createdAt: '2026-01-02T00:00:00.000Z',
      },
    ],
    noteFolders: [
      {
        id: 'nf_cells',
        subjectId: 'subj_bio',
        name: 'Cell Biology',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ],
    deckGroups: [
      {
        id: 'dg_bio',
        subjectId: 'subj_bio',
        name: 'Core Decks',
        sectionNames: ['Mitosis'],
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ],
    mcqFolders: [
      {
        id: 'mf_bio',
        subject: 'Biology',
        name: 'Exam Questions',
        deckIds: ['deck_bio_1'],
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ],
    topics: [
      {
        id: 'topic_mitosis',
        subjectId: 'subj_bio',
        noteFolderId: 'nf_cells',
        name: 'Mitosis',
        confidence: 3,
        tags: ['cells', 'division'],
        notes: makeNoteWithText('Mitosis produces two genetically identical diploid daughter cells.'),
        createdAt: '2026-01-01T00:00:00.000Z',
      },
      {
        id: 'topic_sub',
        subjectId: 'subj_bio',
        noteFolderId: 'nf_cells',
        noteParentTopicId: 'topic_mitosis',
        name: 'Cytokinesis',
        confidence: 2,
        tags: ['cells'],
        notes: makeNoteWithText('Cytokinesis divides the cytoplasm after nuclear division.'),
        createdAt: '2026-01-02T00:00:00.000Z',
      },
      {
        id: 'topic_empty',
        subjectId: 'subj_chem',
        name: 'Alkanes',
        confidence: 1,
        tags: [],
        notes: makeEmptyNote(),
        createdAt: '2026-01-03T00:00:00.000Z',
      },
      {
        id: 'topic_extra_1',
        subjectId: 'subj_bio',
        name: 'Mitosis Lab 1',
        confidence: 2,
        tags: [],
        notes: makeNoteWithText('Mitosis observation in onion root tip cells.'),
        createdAt: '2026-01-04T00:00:00.000Z',
      },
      {
        id: 'topic_extra_2',
        subjectId: 'subj_bio',
        name: 'Mitosis Lab 2',
        confidence: 2,
        tags: [],
        notes: makeNoteWithText('Mitosis stages under light microscopy.'),
        createdAt: '2026-01-05T00:00:00.000Z',
      },
    ],
    flashcards: [
      {
        id: 'fc_1',
        subjectId: 'subj_bio',
        topicId: 'topic_mitosis',
        sectionName: 'Mitosis',
        q: 'What does mitosis produce?',
        a: 'Two genetically identical diploid cells.',
        box: 2,
        ease: 2.5,
        intervalDays: 1,
        reps: 1,
        lapses: 0,
        dueAt: Date.now() - 1000,
        flagged: false,
        sourceMcqDeckId: 'deck_bio_1',
        sourceMcqCardId: 'mcq_q1',
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ],
    todos: [
      {
        id: 'td_1',
        title: 'Review mitosis diagram',
        dueDate: '2026-01-12',
        priority: 2,
        done: false,
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ],
    calendarBlocks: [],
    homeWidgets: {
      dueCards: true,
      schedule: true,
      timer: true,
      todos: true,
      mastery: true,
    },
    studyStreakDays: 4,
    studyMinutesLogged: 120,
    updatedAt: '2026-01-10T12:00:00.000Z',
  };
}

function createSampleMcqDecks(): CloudQuizDeck[] {
  return [
    {
      id: 'deck_bio_1',
      title: 'Cell Division Quiz',
      subject: 'Biology',
      cardCount: 1,
      sections: [{ name: 'General', count: 1 }],
      createdAt: '2026-01-01T00:00:00.000Z',
      cards: [
        {
          id: 'mcq_q1',
          question: 'Which process produces two identical diploid cells?',
          answer: 'Mitosis',
          section: 'General',
          options: ['Mitosis', 'Meiosis', 'Osmosis', 'Diffusion'],
          correctIndex: 0,
          position: 0,
        },
      ],
    },
  ];
}

function createHarness(uid = 'test-user') {
  let ws = createSampleWorkspace();
  let mcqs = createSampleMcqDecks();
  const renamedDecks: Array<{ deckId: string; newTitle: string }> = [];

  const access: AgentWorkspaceAccess = {
    uid,
    getWorkspace: () => ws,
    getMcqDecks: () => mcqs,
    updateWorkspace: (updater) => {
      ws = updater(ws);
    },
    renameMcqDeck: async (deckId, newTitle) => {
      renamedDecks.push({ deckId, newTitle });
      mcqs = mcqs.map((d) => (d.id === deckId ? { ...d, title: newTitle } : d));
      return { ok: true };
    },
  };

  const gateway = new StudyWebAgentGateway({ workspaceAccess: access });
  return {
    gateway,
    getWorkspace: () => ws,
    setWorkspace: (next: WorkspaceData) => {
      ws = next;
    },
    getMcqDecks: () => mcqs,
    renamedDecks,
  };
}

function createMockRes() {
  const headers = new Map<string, string>();
  let statusCode = 200;
  let body: unknown = null;
  const listeners = new Map<string, Array<() => void>>();
  return {
    writableEnded: false,
    headersSent: false,
    setHeader(name: string, value: string) {
      headers.set(name.toLowerCase(), value);
    },
    getHeader(name: string) {
      return headers.get(name.toLowerCase());
    },
    status(code: number) {
      statusCode = code;
      return this;
    },
    writeHead(code: number, hdrs?: Record<string, string>) {
      statusCode = code;
      if (hdrs) {
        for (const [k, v] of Object.entries(hdrs)) {
          headers.set(k.toLowerCase(), v);
        }
      }
      this.headersSent = true;
    },
    json(payload: unknown) {
      body = payload;
      this.writableEnded = true;
      this.headersSent = true;
      return this;
    },
    write() {
      return true;
    },
    end() {
      this.writableEnded = true;
    },
    on(event: string, fn: () => void) {
      const list = listeners.get(event) || [];
      list.push(fn);
      listeners.set(event, list);
    },
    off(event: string, fn: () => void) {
      const list = listeners.get(event) || [];
      listeners.set(event, list.filter((f) => f !== fn));
    },
    getStatus: () => statusCode,
    getBody: () => body,
  };
}

test('Tool Registry registers 6 read + 4 write tools and rejects forbidden names', () => {
  const registry = new AgentToolRegistry();
  registerDefaultStudyWebTools(registry);

  const all = registry.getDeclarations();
  assert.equal(all.length, 10);

  const readOnly = registry.getDeclarations({ includeWrites: false });
  assert.equal(readOnly.length, 6);

  const noteTools = registry.getDeclarations({ categories: ['notes'] });
  assert.ok(noteTools.some((t) => t.name === 'create_note'));
  assert.ok(noteTools.some((t) => t.name === 'update_note'));

  for (const forbidden of [
    'get_api_key',
    'read_encryption_salt',
    'update_security_settings',
    'delete_note',
    'bulk_edit_topics',
  ]) {
    assert.equal(isForbiddenAgentToolName(forbidden), true, `${forbidden} should be forbidden`);
    assert.throws(() =>
      registry.register({
        name: forbidden,
        description: 'bad',
        category: 'meta',
        permissionTier: 'read',
        parameters: { type: 'object', properties: {} },
        validate: () => ({ ok: true, args: {} }),
        execute: () => ({ ok: true, summary: 'bad' }),
      })
    );
  }
});

test('Permission manager enforces tiers, hash binding, no self-approval, and no replay', () => {
  const pm = new AgentPermissionManager({ allowAutoOrdinaryWrites: false });
  assert.equal(pm.needsApproval('read'), false);
  assert.equal(pm.needsApproval('ordinary_write'), true);
  assert.equal(pm.needsApproval('high_impact'), true);

  pm.updatePolicy({ allowAutoOrdinaryWrites: true });
  assert.equal(pm.needsApproval('ordinary_write'), false);
  assert.equal(pm.needsApproval('high_impact'), true);

  const action = pm.createPendingAction({
    toolName: 'rename_resource',
    permissionTier: 'ordinary_write',
    validatedArgs: { resourceType: 'note', resourceId: 'topic_mitosis', newName: 'Mitosis 2' },
    expectedVersion: 'v1',
    preview: {
      title: 'Rename note',
      summary: 'Rename Mitosis to Mitosis 2',
      targetLabel: 'Mitosis',
      resourceType: 'note',
      resourceId: 'topic_mitosis',
      changes: [{ label: 'Title', before: 'Mitosis', after: 'Mitosis 2' }],
    },
  });

  // Missing / non-user token rejected
  assert.equal(pm.verifyAndMarkApproved(action.actionId, null).ok, false);
  assert.equal(
    pm.verifyAndMarkApproved(action.actionId, {
      actionId: action.actionId,
      argsHash: action.argsHash,
      approvedByUser: false as unknown as true,
      at: Date.now(),
    }).ok,
    false
  );

  // Substituted hash rejected
  const badHash = computeCanonicalArgsHash(
    'rename_resource',
    { resourceType: 'note', resourceId: 'topic_mitosis', newName: 'EVIL' },
    'v1'
  );
  assert.equal(
    pm.verifyAndMarkApproved(action.actionId, {
      actionId: action.actionId,
      argsHash: badHash,
      approvedByUser: true,
      at: Date.now(),
    }).ok,
    false
  );

  // Valid token approves once; second attempt rejected (no replay)
  const token = createUserApprovalToken(action);
  assert.equal(pm.verifyAndMarkApproved(action.actionId, token).ok, true);
  assert.equal(pm.verifyAndMarkApproved(action.actionId, token).ok, false);
});

test('Action Journal strips credential-like keys and persists round-trip in localStorage', () => {
  const prevStorage = globalThis.localStorage;
  globalThis.localStorage = makeMemoryLocalStorage() as unknown as Storage;
  try {
    const journal = new AgentActionJournal('uid_journal_1');
    journal.record({
      toolName: 'update_note',
      permissionTier: 'high_impact',
      status: 'executed',
      summary: 'Updated note',
      affectedResources: [{ type: 'note', id: 'topic_1', title: 'Mitosis' }],
      previousSnapshot: {
        title: 'Mitosis',
        apiKey: 'secret_should_strip',
        nested: { token: 'strip_me', kept: 'ok' },
      },
      verification: { verified: true, message: 'Verified.' },
    });

    const reloaded = new AgentActionJournal('uid_journal_1');
    const entries = reloaded.list();
    assert.equal(entries.length, 1);
    assert.equal(entries[0].previousSnapshot?.apiKey, undefined);
    assert.equal((entries[0].previousSnapshot?.nested as Record<string, unknown>)?.token, undefined);
    assert.equal((entries[0].previousSnapshot?.nested as Record<string, unknown>)?.kept, 'ok');
    assert.equal(entries[0].previousSnapshot?.title, 'Mitosis');
  } finally {
    globalThis.localStorage = prevStorage;
  }
});

test('All 6 read tools inspect real workspace state, provenance, links, and truncation accurately', async () => {
  const { gateway } = createHarness();

  const overview = await gateway.processToolCall({
    id: 'c1',
    name: 'get_workspace_overview',
    arguments: {},
  });
  assert.equal(overview.resultForModel.ok, true);
  assert.equal(overview.wasRead, true);
  assert.ok(Array.isArray(overview.resultForModel.subjects));

  const structure = await gateway.processToolCall({
    id: 'c2',
    name: 'get_subject_structure',
    arguments: { subjectId: 'subj_bio' },
  });
  assert.equal(structure.resultForModel.ok, true);
  const folders = structure.resultForModel.rootFolders as Array<{ provenance: string; name: string }>;
  assert.ok(folders.some((f) => f.name === 'Cell Biology' && f.provenance === 'note'));

  const search = await gateway.processToolCall({
    id: 'c3',
    name: 'search_resources',
    arguments: { query: 'mitosis', limit: 2 },
  });
  assert.equal(search.resultForModel.ok, true);
  assert.ok(Number(search.resultForModel.totalMatches) >= 3);
  assert.equal(search.resultForModel.truncated, true);

  const resource = await gateway.processToolCall({
    id: 'c4',
    name: 'get_resource',
    arguments: { resourceType: 'note', id: 'topic_mitosis' },
  });
  assert.equal(resource.resultForModel.ok, true);
  assert.equal(resource.resultForModel.id, 'topic_mitosis');
  assert.equal(typeof resource.resultForModel.version, 'string');

  const rels = await gateway.processToolCall({
    id: 'c5',
    name: 'get_resource_relationships',
    arguments: { resourceType: 'note', id: 'topic_mitosis' },
  });
  assert.equal(rels.resultForModel.ok, true);
  const linkedCards = rels.resultForModel.linkedFlashcardIds as string[];
  assert.ok(linkedCards.includes('fc_1'));
  const subNotes = rels.resultForModel.legacyChildren as Array<{ id: string }>;
  assert.ok(subNotes.some((n) => n.id === 'topic_sub'));

  const mcqRels = await gateway.processToolCall({
    id: 'c5b',
    name: 'get_resource_relationships',
    arguments: { resourceType: 'mcq_deck', id: 'deck_bio_1' },
  });
  assert.equal(mcqRels.resultForModel.ok, true);
  assert.ok((mcqRels.resultForModel.derivedFlashcardIds as string[]).includes('fc_1'));

  const caps = await gateway.processToolCall({
    id: 'c6',
    name: 'get_app_capabilities',
    arguments: {},
  });
  assert.equal(caps.resultForModel.ok, true);
});

test('Write tools require user approval, preserve metadata, verify execution, and catch conflicts', async () => {
  const prevStorage = globalThis.localStorage;
  globalThis.localStorage = makeMemoryLocalStorage() as unknown as Storage;
  try {
    const h = createHarness('uid_writes');

    // 1. create_note — preview only until approved
    const createCall = await h.gateway.processToolCall({
      id: 'w1',
      name: 'create_note',
      arguments: {
        subjectId: 'subj_bio',
        folderId: 'nf_cells',
        title: 'Meiosis',
        markdown: 'Meiosis produces four genetically varied haploid gametes.',
      },
    });
    assert.ok(createCall.pendingAction);
    assert.equal(h.getWorkspace().topics.some((t) => t.name === 'Meiosis'), false);

    const createExec = await h.gateway.approveAndExecute(
      createCall.pendingAction.actionId,
      createUserApprovalToken(createCall.pendingAction)
    );
    assert.equal(createExec.ok, true);
    assert.equal(createExec.result?.verification?.verified, true);
    const created = h.getWorkspace().topics.find((t) => t.name === 'Meiosis');
    assert.ok(created);
    assert.equal(created.noteFolderId, 'nf_cells');

    // 2. append_to_note — preserves existing ID, folder, tags, links, records snapshot
    const appendCall = await h.gateway.processToolCall({
      id: 'w2',
      name: 'append_to_note',
      arguments: {
        topicId: 'topic_mitosis',
        markdown: 'Stages: Prophase, Metaphase, Anaphase, Telophase.',
      },
    });
    assert.ok(appendCall.pendingAction);
    assert.equal(appendCall.pendingAction.permissionTier, 'ordinary_write');
    const appendExec = await h.gateway.approveAndExecute(
      appendCall.pendingAction.actionId,
      createUserApprovalToken(appendCall.pendingAction)
    );
    assert.equal(appendExec.ok, true);
    const mitosisAfterAppend = h.getWorkspace().topics.find((t) => t.id === 'topic_mitosis')!;
    assert.equal(mitosisAfterAppend.noteFolderId, 'nf_cells');
    assert.deepEqual(mitosisAfterAppend.tags, ['cells', 'division']);
    assert.equal(h.getWorkspace().flashcards[0].sourceMcqCardId, 'mcq_q1');
    assert.ok(h.gateway.journal.list().some((e) => e.toolName === 'append_to_note' && e.previousSnapshot));

    // 3. update_note — escalates to high_impact when replacing non-empty content, detects conflict
    const updateCall = await h.gateway.processToolCall({
      id: 'w3',
      name: 'update_note',
      arguments: {
        topicId: 'topic_mitosis',
        markdown: 'Completely rewritten mitosis note.',
      },
    });
    assert.ok(updateCall.pendingAction);
    assert.equal(updateCall.pendingAction.permissionTier, 'high_impact');
    assert.equal(updateCall.pendingAction.preview.destructive, true);

    // Simulate concurrent user edit before clicking Approve
    h.setWorkspace({
      ...h.getWorkspace(),
      topics: h.getWorkspace().topics.map((t) =>
        t.id === 'topic_mitosis'
          ? { ...t, notes: makeNoteWithText('User edited this manually while preview was open.') }
          : t
      ),
    });

    const conflictExec = await h.gateway.approveAndExecute(
      updateCall.pendingAction.actionId,
      createUserApprovalToken(updateCall.pendingAction)
    );
    assert.equal(conflictExec.ok, false);
    assert.equal(conflictExec.action?.status, 'conflict');
    const mitosisPreserved = h.getWorkspace().topics.find((t) => t.id === 'topic_mitosis')!;
    assert.ok(mitosisPreserved.notes.sections[0].points[0].includes('User edited this manually'));

    // 4. rename_resource for note, subject, note_folder, and mcq_deck
    for (const args of [
      { resourceType: 'note', id: 'topic_empty', newName: 'Alkanes & Fuels' },
      { resourceType: 'subject', id: 'subj_chem', newName: 'Organic Chemistry' },
      { resourceType: 'note_folder', id: 'nf_cells', newName: 'Cell Division & Structure' },
      { resourceType: 'mcq_deck', id: 'deck_bio_1', newName: 'Cell Division Exam Quiz' },
    ]) {
      const renameCall = await h.gateway.processToolCall({
        id: `rn_${args.resourceType}`,
        name: 'rename_resource',
        arguments: args,
      });
      assert.ok(renameCall.pendingAction, `Expected preview for ${args.resourceType}`);
      const res = await h.gateway.approveAndExecute(
        renameCall.pendingAction.actionId,
        createUserApprovalToken(renameCall.pendingAction)
      );
      assert.equal(res.ok, true, `Rename failed for ${args.resourceType}: ${res.error}`);
    }
    assert.equal(h.getWorkspace().subjects.find((s) => s.id === 'subj_chem')?.name, 'Organic Chemistry');
    assert.equal(h.getWorkspace().noteFolders?.find((f) => f.id === 'nf_cells')?.name, 'Cell Division & Structure');
    assert.equal(h.renamedDecks.length, 1);
    assert.equal(h.renamedDecks[0].newTitle, 'Cell Division Exam Quiz');
  } finally {
    globalThis.localStorage = prevStorage;
  }
});

test('Agent Coordinator runs multi-step loop, blocks duplicates, blocks forbidden calls, and enforces maxSteps', async () => {
  const prevStorage = globalThis.localStorage;
  globalThis.localStorage = makeMemoryLocalStorage() as unknown as Storage;
  try {
    const h = createHarness('uid_loop');
    let step = 0;

    const result = await h.gateway.runAgentTurn({
      model: 'gemini-2.5-flash',
      userPrompt: 'Check my workspace and rename Alkanes to Alkanes Basics',
      systemInstruction: 'Test agent',
      callModelStep: async () => {
        step += 1;
        if (step === 1) {
          return {
            outputText: '',
            steps: [{ type: 'function_call', id: 'fc1', name: 'get_workspace_overview', arguments: {} }],
            functionCalls: [
              { id: 'fc1', name: 'get_workspace_overview', arguments: {} },
              { id: 'fc_dup', name: 'get_workspace_overview', arguments: {} },
              { id: 'fc_evil', name: 'read_api_key', arguments: {} },
            ],
            usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
          };
        }
        if (step === 2) {
          return {
            outputText: '',
            steps: [
              {
                type: 'function_call',
                id: 'fc2',
                name: 'rename_resource',
                arguments: { resourceType: 'note', id: 'topic_empty', newName: 'Alkanes Basics' },
              },
            ],
            functionCalls: [
              {
                id: 'fc2',
                name: 'rename_resource',
                arguments: { resourceType: 'note', id: 'topic_empty', newName: 'Alkanes Basics' },
              },
            ],
            usage: { inputTokens: 20, outputTokens: 10, totalTokens: 30 },
          };
        }
        return {
          outputText: 'I prepared the rename for your review below.',
          steps: [],
          functionCalls: [],
          usage: { inputTokens: 15, outputTokens: 10, totalTokens: 25 },
        };
      },
    });

    assert.equal(result.hitLoopLimit, false);
    assert.equal(result.stepCount, 3);
    assert.equal(result.executedReadCount, 1); // duplicate call was suppressed
    assert.equal(result.pendingActions.length, 1);
    assert.equal(result.usage.totalTokens, 70);
    assert.ok(h.gateway.journal.list().some((e) => e.toolName === 'read_api_key' && e.status === 'blocked'));

    // Loop guard terminates cleanly
    let counter = 0;
    const bounded = await h.gateway.runAgentTurn({
      model: 'gemini-2.5-flash',
      userPrompt: 'Loop forever',
      systemInstruction: 'Test',
      maxSteps: 2,
      callModelStep: async () => {
        counter += 1;
        return {
          outputText: '',
          steps: [{ type: 'function_call', id: `loop_${counter}`, name: 'search_resources', arguments: { query: `q${counter}` } }],
          functionCalls: [{ id: `loop_${counter}`, name: 'search_resources', arguments: { query: `q${counter}` } }],
          usage: { inputTokens: 5, outputTokens: 5, totalTokens: 10 },
        };
      },
    });
    assert.equal(bounded.hitLoopLimit, true);
    assert.equal(bounded.stepCount, 2);
  } finally {
    globalThis.localStorage = prevStorage;
  }
});

test('Server agent step endpoint enforces auth, BYOK-only, forbidden tool rejection, and usage ledger', async () => {
  const prevEnvKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'server_env_key_must_never_be_used';
  try {
    // Validator blocks invalid step types and forbidden tool names
    assert.throws(
      () =>
        validateAssistantAgentStepRequest({
          input: [{ type: 'system_override' }],
          tools: [],
        }),
      /Unsupported agent step type/i
    );
    assert.throws(
      () =>
        validateAssistantAgentStepRequest({
          input: 'hi',
          tools: [
            {
              type: 'function',
              name: 'delete_note',
              description: 'nope',
              parameters: { type: 'object', properties: {} },
            },
          ],
        }),
      /blocked|forbidden|not allowed/i
    );

    const ledger = createInMemoryServerUsageLedger();
    const validBody = {
      model: 'gemini-2.5-flash',
      input: [{ type: 'user_input', content: [{ type: 'text', text: 'Overview please' }] }],
      tools: [
        {
          type: 'function',
          name: 'get_workspace_overview',
          description: 'Overview',
          parameters: { type: 'object', properties: {} },
        },
      ],
    };

    // 401 when unauthenticated
    const res401 = createMockRes();
    await handleAssistantAgentStep({ method: 'POST', body: validBody }, res401, {
      authenticate: async () => null,
      usageLedger: ledger,
    });
    assert.equal(res401.getStatus(), 401);

    // 403 when BYOK key missing — even though process.env.GEMINI_API_KEY is set!
    const res403 = createMockRes();
    await handleAssistantAgentStep({ method: 'POST', body: validBody }, res403, {
      authenticate: async () => ({ uid: 'u1', emailVerified: true, isAnonymous: false }),
      usageLedger: ledger,
    });
    assert.equal(res403.getStatus(), 403);

    // 200 with BYOK key + mocked runner, sets Cache-Control: no-store & records usage
    const res200 = createMockRes();
    await handleAssistantAgentStep(
      {
        method: 'POST',
        body: {
          ...validBody,
          byok: { provider: 'gemini', apiKey: 'AIzaSyFakeTestKeyForUnitTest123456' },
        },
      },
      res200,
      {
        authenticate: async () => ({ uid: 'u1', emailVerified: true, isAnonymous: false }),
        usageLedger: ledger,
        runAgentStep: async () => ({
          id: 'int_1',
          status: 'completed',
          outputText: 'Here is your overview.',
          steps: [],
          functionCalls: [],
          usage: { inputTokens: 120, outputTokens: 45, totalTokens: 165 },
        }),
      }
    );
    assert.equal(res200.getStatus(), 200);
    assert.equal(res200.getHeader('cache-control'), 'no-store');
    const body200 = res200.getBody() as { ok: boolean; outputText: string; usage: { totalTokens: number } };
    assert.equal(body200.ok, true);
    assert.equal(body200.outputText, 'Here is your overview.');
    assert.equal(body200.usage.totalTokens, 165);
    assert.equal(ledger.checkBudget('u1').snapshot.today.totalTokens, 165);
  } finally {
    if (prevEnvKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevEnvKey;
  }
});

test('assistantStore sanitizes agentActivities and pendingActions safely across reload', () => {
  const prevStorage = globalThis.localStorage;
  globalThis.localStorage = makeMemoryLocalStorage() as unknown as Storage;
  try {
    saveConversations(
      [
        {
          id: 'chat_1',
          title: 'Agent Test',
          provider: 'gemini',
          model: 'gemini-2.5-flash',
          createdAt: 1000,
          updatedAt: 2000,
          messages: [
            {
              id: 'm1',
              role: 'assistant',
              content: 'Prepared change',
              createdAt: 1500,
              agentActivities: [
                { id: 'a1', phase: 'inspecting', label: 'Checked workspace', timestamp: 1500 },
              ],
              pendingActions: [
                {
                  actionId: 'act_ok',
                  toolName: 'create_note',
                  permissionTier: 'ordinary_write',
                  validatedArgs: { title: 'Test' },
                  argsHash: 'abc123',
                  preview: {
                    title: 'Create note',
                    summary: 'Creates Test',
                    targetLabel: 'Biology',
                    resourceType: 'note',
                    changes: [{ label: 'Title', after: 'Test' }],
                  },
                  status: 'executing',
                  createdAt: 1500,
                  updatedAt: 1500,
                },
                {
                  actionId: 'act_evil',
                  toolName: 'delete_note',
                  permissionTier: 'high_impact',
                  validatedArgs: {},
                  argsHash: 'evil',
                  preview: {
                    title: 'Delete',
                    summary: 'Should be stripped',
                    targetLabel: 'X',
                    resourceType: 'note',
                    changes: [],
                  },
                  status: 'pending',
                  createdAt: 1500,
                  updatedAt: 1500,
                },
              ],
            },
          ],
        },
      ],
      'uid_store_test'
    );

    const loaded = loadConversations('uid_store_test');
    assert.equal(loaded.length, 1);
    const msg = loaded[0].messages[0];
    assert.equal(msg.agentActivities?.length, 1);
    assert.equal(msg.pendingActions?.length, 1);
    assert.equal(msg.pendingActions?.[0].actionId, 'act_ok');
    // Interrupted executing action safely becomes failed on reload
    assert.equal(msg.pendingActions?.[0].status, 'failed');
  } finally {
    globalThis.localStorage = prevStorage;
  }
});
