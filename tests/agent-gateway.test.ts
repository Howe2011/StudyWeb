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

test('Tool Registry registers 20 read + 30 write tools (50 total) and rejects forbidden names', () => {
  const registry = new AgentToolRegistry();
  registerDefaultStudyWebTools(registry);

  const all = registry.getDeclarations();
  assert.equal(all.length, 50);

  const readOnly = registry.getDeclarations({ includeWrites: false });
  assert.equal(readOnly.length, 20);

  const noteTools = registry.getDeclarations({ categories: ['notes'] });
  assert.ok(noteTools.some((t) => t.name === 'create_note'));
  assert.ok(noteTools.some((t) => t.name === 'update_note'));
  const orgTools = registry.getDeclarations({ categories: ['organization'] });
  assert.ok(orgTools.some((t) => t.name === 'create_folder'));
  assert.ok(orgTools.some((t) => t.name === 'move_resource'));
  assert.ok(orgTools.some((t) => t.name === 'rename_resource'));
  assert.ok(orgTools.some((t) => t.name === 'organize_resources'));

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

test('Action Journal keeps snapshots in memory only and leaks zero decrypted content to localStorage', () => {
  const prevStorage = globalThis.localStorage;
  const mem = makeMemoryLocalStorage();
  globalThis.localStorage = mem as unknown as Storage;
  try {
    const journal = new AgentActionJournal('uid_journal_1');
    const recorded = journal.record({
      toolName: 'update_note',
      permissionTier: 'high_impact',
      status: 'executed',
      summary: 'Updated note',
      affectedResources: [{ type: 'note', id: 'topic_1', title: 'Mitosis' }],
      previousSnapshot: {
        title: 'Mitosis',
        noteBody: 'CONFIDENTIAL_NOTE_BODY_SHOULD_STAY_OUT_OF_STORAGE',
        apiKey: 'secret_should_strip',
        nested: { token: 'strip_me', kept: 'ok' },
      },
      verification: { verified: true, message: 'Verified.' },
    });

    // Active session retains sanitized snapshot in memory
    const inMemSnap = journal.getPreviousSnapshot(recorded.id);
    assert.ok(inMemSnap);
    assert.equal(inMemSnap?.apiKey, undefined);
    assert.equal((inMemSnap?.nested as Record<string, unknown>)?.token, undefined);
    assert.equal(inMemSnap?.noteBody, 'CONFIDENTIAL_NOTE_BODY_SHOULD_STAY_OUT_OF_STORAGE');

    // Persisted localStorage JSON must never contain previousSnapshot or decrypted body
    const rawKey = 'studyweb_agent_journal_v1:uid_journal_1';
    const rawStored = mem.getItem(rawKey) || '';
    assert.equal(rawStored.includes('CONFIDENTIAL_NOTE_BODY_SHOULD_STAY_OUT_OF_STORAGE'), false);
    assert.equal(rawStored.includes('previousSnapshot'), false);

    // Reloaded instance sees entry metadata only, never previousSnapshot
    const reloaded = new AgentActionJournal('uid_journal_1');
    const entries = reloaded.list();
    assert.equal(entries.length, 1);
    assert.equal(entries[0].previousSnapshot, undefined);
    assert.equal(reloaded.getPreviousSnapshot(entries[0].id), undefined);
    assert.equal(entries[0].summary, 'Updated note');
  } finally {
    globalThis.localStorage = prevStorage;
  }
});

test('All 7 read tools inspect real workspace state, provenance, links, capabilities, and truncation accurately', async () => {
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

test('A1: assistantStore strips sensitive markdown/diff content from localStorage and expires pending actions on reload', async () => {
  const prevStorage = globalThis.localStorage;
  const mem = makeMemoryLocalStorage();
  globalThis.localStorage = mem as unknown as Storage;
  try {
    const h = createHarness('uid_a1_redaction');
    const secretBody = 'CONFIDENTIAL_DECRYPTED_NOTE_CONTENT_XYZ';
    const res = await h.gateway.processToolCall({
      id: 'c_a1',
      name: 'update_note',
      arguments: {
        topicId: 'topic_mitosis',
        markdown: secretBody,
      },
    });
    assert.ok(res.pendingAction);

    saveConversations(
      [
        {
          id: 'chat_a1',
          title: 'Secret Check',
          provider: 'gemini',
          model: 'gemini-2.5-flash',
          createdAt: 1000,
          updatedAt: 2000,
          messages: [
            {
              id: 'm_a1',
              role: 'assistant',
              content: 'Ready for review.',
              createdAt: 1500,
              pendingActions: [res.pendingAction],
            },
          ],
        },
      ],
      'uid_a1_redaction'
    );

    const rawSaved = mem.getItem('studyweb_assistant_chats_v1:uid_a1_redaction') || '';
    assert.equal(rawSaved.includes(secretBody), false, 'Markdown body must not persist in localStorage');
    assert.equal(
      rawSaved.includes('genetically identical diploid'),
      false,
      'Before-change note excerpt must not persist in localStorage'
    );

    const reloaded = loadConversations('uid_a1_redaction');
    const reloadedAction = reloaded[0].messages[0].pendingActions?.[0];
    assert.ok(reloadedAction);
    assert.equal(reloadedAction.status, 'expired');

    const freshGateway = createHarness('uid_a1_redaction').gateway;
    freshGateway.permissions.hydratePendingActions([reloadedAction]);
    const execAttempt = await freshGateway.approveAndExecute(
      reloadedAction.actionId,
      createUserApprovalToken(reloadedAction)
    );
    assert.equal(execAttempt.ok, false);
  } finally {
    globalThis.localStorage = prevStorage;
  }
});

test('A2 & A3: search_resources pushes sourceKinds before scoring, reports completeness, and hydrates MCQ decks on demand', async () => {
  const prevStorage = globalThis.localStorage;
  globalThis.localStorage = makeMemoryLocalStorage() as unknown as Storage;
  try {
    const ws = createSampleWorkspace();
    for (let i = 0; i < 24; i++) {
      ws.topics.push({
        id: `topic_atp_${i}`,
        subjectId: 'subj_bio',
        name: `ATP Cycle ${i}`,
        confidence: 3,
        tags: ['atp'],
        notes: makeNoteWithText(`ATP hydrolysis drives cellular respiration step ${i}.`),
        createdAt: `2026-02-${String((i % 20) + 1).padStart(2, '0')}T00:00:00.000Z`,
      });
    }
    ws.flashcards.push({
      id: 'fc_atp',
      subjectId: 'subj_bio',
      sectionName: 'ATP Energetics',
      q: 'What is the main energy currency of cells?',
      a: 'ATP (adenosine triphosphate).',
      box: 1,
      ease: 2.5,
      intervalDays: 1,
      reps: 0,
      lapses: 0,
      dueAt: Date.now(),
      flagged: false,
      createdAt: '2026-01-11T00:00:00.000Z',
    });

    let mcqs: CloudQuizDeck[] = [
      {
        id: 'deck_atp_unloaded',
        title: 'Metabolism Check',
        subject: 'Biology',
        cardCount: 1,
        sections: [{ name: 'Respiration', count: 1 }],
        createdAt: '2026-01-12T00:00:00.000Z',
        cards: [], // initially unloaded
      },
    ];

    let hydrationCalls = 0;
    const gateway = new StudyWebAgentGateway({
      workspaceAccess: {
        uid: 'uid_a2_a3',
        getWorkspace: () => ws,
        getMcqDecks: () => mcqs,
        updateWorkspace: () => {},
        ensureMcqDecksHydrated: async () => {
          hydrationCalls += 1;
          mcqs = [
            {
              ...mcqs[0],
              cards: [
                {
                  id: 'q_atp_1',
                  question: 'Which molecule supplies ATP during glycolysis?',
                  answer: 'Glucose phosphorylation yields ATP.',
                  section: 'Respiration',
                  options: ['ATP', 'DNA', 'Starch'],
                  correctIndex: 0,
                  position: 0,
                },
              ],
            },
          ];
          return { hydratedCount: 1, unloadedDeckIds: [] };
        },
      },
    });

    // Filtered flashcard search is NOT drowned out by 24 matching notes
    const fcSearch = await gateway.processToolCall({
      id: 's_fc',
      name: 'search_resources',
      arguments: { query: 'ATP', types: ['flashcard_deck'], limit: 3 },
    });
    assert.equal(fcSearch.resultForModel.ok, true);
    assert.equal(fcSearch.resultForModel.returnedCount, 1);
    assert.equal(fcSearch.resultForModel.exhaustive, true);
    assert.equal(fcSearch.resultForModel.truncated, false);

    // Notes search hits limit and honestly marks exhaustive: false, truncated: true
    const noteSearch = await gateway.processToolCall({
      id: 's_notes',
      name: 'search_resources',
      arguments: { query: 'ATP', types: ['note'], limit: 4 },
    });
    assert.equal(noteSearch.resultForModel.truncated, true);
    assert.equal(noteSearch.resultForModel.exhaustive, false);
    assert.ok(Number(noteSearch.resultForModel.totalMatches) >= 24);

    // Searching MCQ content triggers on-demand hydration and matches question text ("glycolysis")
    const mcqSearch = await gateway.processToolCall({
      id: 's_mcq',
      name: 'search_resources',
      arguments: { query: 'glycolysis', types: ['mcq_deck'], limit: 5 },
    });
    assert.ok(hydrationCalls >= 1);
    assert.equal(mcqSearch.resultForModel.mcqCardsLoaded, true);
    assert.equal(mcqSearch.resultForModel.returnedCount, 1);

    // get_resource on unloaded MCQ deck without hydration reports explicit limitation
    const unloadedGateway = new StudyWebAgentGateway({
      workspaceAccess: {
        uid: 'uid_unloaded',
        getWorkspace: () => ws,
        getMcqDecks: () => [
          {
            id: 'deck_stub',
            title: 'Stub MCQ',
            subject: 'Biology',
            cardCount: 3,
            sections: [{ name: 'General', count: 3 }],
            createdAt: '2026-01-01T00:00:00.000Z',
            cards: [],
          },
        ],
        updateWorkspace: () => {},
      },
    });
    const unloadedRead = await unloadedGateway.processToolCall({
      id: 'g_unloaded',
      name: 'get_resource',
      arguments: { resourceType: 'mcq_deck', id: 'deck_stub' },
    });
    assert.equal(unloadedRead.resultForModel.ok, true);
    assert.equal(unloadedRead.resultForModel.cardsContentLoaded, false);
    assert.ok(typeof unloadedRead.resultForModel.limitation === 'string');
  } finally {
    globalThis.localStorage = prevStorage;
  }
});

test('A4 & A5: detects same-length middle edits, SRS/MCQ edits, destination renames, TTL expiry, and AbortSignal cancellation', async () => {
  const prevStorage = globalThis.localStorage;
  globalThis.localStorage = makeMemoryLocalStorage() as unknown as Storage;
  try {
    const h = createHarness('uid_a4_a5');

    // 1. Same-length middle-of-note edit triggers conflict on update_note
    const noteBefore = 'Alpha Beta Gamma Delta Epsilon Zeta Eta Theta Iota Kappa';
    const noteSameLen = 'Alpha Beta Gamma DELTA Epsilon Zeta Eta Theta Iota Kappa';
    assert.equal(noteBefore.length, noteSameLen.length);
    h.setWorkspace({
      ...h.getWorkspace(),
      topics: h.getWorkspace().topics.map((t) =>
        t.id === 'topic_mitosis' ? { ...t, notes: makeNoteWithText(noteBefore) } : t
      ),
    });

    const editProposal = await h.gateway.processToolCall({
      id: 'v_mid',
      name: 'update_note',
      arguments: { topicId: 'topic_mitosis', markdown: 'Replaced body' },
    });
    assert.ok(editProposal.pendingAction);

    // Concurrent same-length edit in the middle of the note
    h.setWorkspace({
      ...h.getWorkspace(),
      topics: h.getWorkspace().topics.map((t) =>
        t.id === 'topic_mitosis' ? { ...t, notes: makeNoteWithText(noteSameLen) } : t
      ),
    });
    const midConflict = await h.gateway.approveAndExecute(
      editProposal.pendingAction.actionId,
      createUserApprovalToken(editProposal.pendingAction)
    );
    assert.equal(midConflict.ok, false);
    assert.equal(midConflict.action?.status, 'conflict');

    // 2. Destination folder rename triggers conflict on move_resource
    const moveProposal = await h.gateway.processToolCall({
      id: 'v_dest',
      name: 'move_resource',
      arguments: {
        resourceType: 'note',
        id: 'topic_empty',
        targetSubjectId: 'subj_bio',
        targetFolderId: 'nf_cells',
      },
    });
    assert.ok(moveProposal.pendingAction);

    h.setWorkspace({
      ...h.getWorkspace(),
      noteFolders: (h.getWorkspace().noteFolders || []).map((f) =>
        f.id === 'nf_cells' ? { ...f, name: 'Renamed Concurrently' } : f
      ),
    });
    const destConflict = await h.gateway.approveAndExecute(
      moveProposal.pendingAction.actionId,
      createUserApprovalToken(moveProposal.pendingAction)
    );
    assert.equal(destConflict.ok, false);
    assert.equal(destConflict.action?.status, 'conflict');

    // 3. Approval TTL expiration rejects stale approvals
    const pm = new AgentPermissionManager({ approvalTtlMs: 20 });
    const expiringAction = pm.createPendingAction({
      toolName: 'create_note',
      permissionTier: 'ordinary_write',
      validatedArgs: { title: 'Fast', subjectId: 'subj_bio', markdown: 'Text' },
      preview: {
        title: 'Create note',
        summary: 'Fast',
        targetLabel: 'Biology',
        resourceType: 'note',
        changes: [],
      },
    });
    await new Promise((r) => setTimeout(r, 35));
    const ttlRes = pm.verifyAndMarkApproved(
      expiringAction.actionId,
      createUserApprovalToken(expiringAction)
    );
    assert.equal(ttlRes.ok, false);
    assert.equal(ttlRes.code, 'expired');
    assert.equal(pm.getPendingAction(expiringAction.actionId)?.status, 'expired');

    // 4. AbortSignal cancellation propagates through runAgentTurn and handleAssistantAgentStep
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(
      () =>
        h.gateway.runAgentTurn({
          model: 'gemini-2.5-flash',
          userPrompt: 'Hello',
          systemInstruction: 'Test',
          signal: controller.signal,
          callModelStep: async () => {
            throw new Error('Should not run after abort');
          },
        }),
      /aborted|AbortError/i
    );

    const ledger = createInMemoryServerUsageLedger();
    let passedSignal: AbortSignal | undefined;
    const reqAbort = new AbortController();
    const resAbort = createMockRes();
    await handleAssistantAgentStep(
      {
        method: 'POST',
        body: {
          model: 'gemini-2.5-flash',
          input: 'Hi',
          tools: [],
          byok: { provider: 'gemini', apiKey: 'AIzaSyFakeTestKeyForUnitTest123456' },
        },
      },
      resAbort,
      {
        authenticate: async () => ({ uid: 'u_sig', emailVerified: true, isAnonymous: false }),
        usageLedger: ledger,
        runAgentStep: async (params) => {
          passedSignal = params.signal;
          reqAbort.abort();
          return {
            id: 'int_sig',
            status: 'completed',
            outputText: 'ok',
            steps: [],
            functionCalls: [],
            usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
          };
        },
      }
    );
    assert.ok(passedSignal instanceof AbortSignal);
  } finally {
    globalThis.localStorage = prevStorage;
  }
});

test('D1-D5: list_folders, create_folder, move_resource, rename_resource (6 types), and organize_resources with partial failures', async () => {
  const prevStorage = globalThis.localStorage;
  globalThis.localStorage = makeMemoryLocalStorage() as unknown as Storage;
  try {
    let ws = createSampleWorkspace();
    // Create identically named folders in all 3 stores inside Biology to verify isolation
    ws.noteFolders = [
      ...(ws.noteFolders || []),
      {
        id: 'nf_genetics',
        subjectId: 'subj_bio',
        name: 'Genetics',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ];
    ws.deckGroups = [
      ...(ws.deckGroups || []),
      {
        id: 'dg_genetics',
        subjectId: 'subj_bio',
        name: 'Genetics',
        sectionNames: [],
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ];
    ws.mcqFolders = [
      ...(ws.mcqFolders || []),
      {
        id: 'mf_genetics',
        subject: 'Biology',
        name: 'Genetics',
        deckIds: [],
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ];
    let mcqs = createSampleMcqDecks();
    const movedMcqSubjects: Array<{ deckId: string; subject: string }> = [];

    const gateway = new StudyWebAgentGateway({
      workspaceAccess: {
        uid: 'uid_d_tests',
        getWorkspace: () => ws,
        getMcqDecks: () => mcqs,
        updateWorkspace: (updater) => {
          ws = updater(ws);
        },
        renameMcqDeck: async (deckId, newTitle) => {
          mcqs = mcqs.map((d) => (d.id === deckId ? { ...d, title: newTitle } : d));
          return { ok: true };
        },
        moveMcqDeckSubject: async (deckId, newSubject) => {
          movedMcqSubjects.push({ deckId, subject: newSubject });
          mcqs = mcqs.map((d) => (d.id === deckId ? { ...d, subject: newSubject } : d));
          return { ok: true };
        },
      },
    });

    // D1: list_folders separates all 3 stores cleanly
    const listed = await gateway.processToolCall({
      id: 'd1',
      name: 'list_folders',
      arguments: { subjectId: 'subj_bio' },
    });
    assert.equal(listed.resultForModel.ok, true);
    const noteFolders = listed.resultForModel.noteFolders as Array<{ id: string; name: string }>;
    const flashcardFolders = listed.resultForModel.flashcardFolders as Array<{ id: string; name: string }>;
    const mcqFolders = listed.resultForModel.mcqFolders as Array<{ id: string; name: string }>;
    assert.ok(noteFolders.some((f) => f.id === 'nf_genetics' && f.name === 'Genetics'));
    assert.ok(flashcardFolders.some((f) => f.id === 'dg_genetics' && f.name === 'Genetics'));
    assert.ok(mcqFolders.some((f) => f.id === 'mf_genetics' && f.name === 'Genetics'));

    // D2: create_folder rejects nesting in flashcard store, succeeds in mcq store and sets mcqFoldersInitialized
    const badFlashcardFolder = await gateway.processToolCall({
      id: 'd2_bad',
      name: 'create_folder',
      arguments: {
        folderStore: 'flashcard',
        subjectId: 'subj_bio',
        name: 'Nested Flash',
        parentFolderId: 'dg_genetics',
      },
    });
    assert.equal(badFlashcardFolder.resultForModel.ok, false);

    const mcqFolderCall = await gateway.processToolCall({
      id: 'd2_mcq',
      name: 'create_folder',
      arguments: {
        folderStore: 'mcq',
        subjectId: 'subj_bio',
        name: 'Exam Sprint',
      },
    });
    assert.ok(mcqFolderCall.pendingAction);
    const mcqFolderExec = await gateway.approveAndExecute(
      mcqFolderCall.pendingAction.actionId,
      createUserApprovalToken(mcqFolderCall.pendingAction)
    );
    assert.equal(mcqFolderExec.ok, true);
    assert.equal(ws.mcqFoldersInitialized, true);

    // D3: move_resource moves flashcard deck while preserving SRS + sourceMcqCardId without altering mcqFolders
    const flashcardMoveCall = await gateway.processToolCall({
      id: 'd3_fc',
      name: 'move_resource',
      arguments: {
        resourceType: 'flashcard_deck',
        id: 'subj_bio::mcq:deck_bio_1',
        targetSubjectId: 'subj_chem',
        targetFolderId: null,
      },
    });
    assert.ok(flashcardMoveCall.pendingAction);
    const flashcardMoveExec = await gateway.approveAndExecute(
      flashcardMoveCall.pendingAction.actionId,
      createUserApprovalToken(flashcardMoveCall.pendingAction)
    );
    assert.equal(flashcardMoveExec.ok, true);
    const movedCard = ws.flashcards.find((c) => c.id === 'fc_1')!;
    assert.equal(movedCard.subjectId, 'subj_chem');
    assert.equal(movedCard.box, 2);
    assert.equal(movedCard.sourceMcqDeckId, 'deck_bio_1');
    assert.equal(movedCard.sourceMcqCardId, 'mcq_q1');
    assert.ok(ws.mcqFolders?.some((f) => f.id === 'mf_bio' && f.deckIds.includes('deck_bio_1')));

    // D3b: move_resource moves MCQ deck to Chemistry independently of flashcards
    const mcqMoveCall = await gateway.processToolCall({
      id: 'd3_mcq',
      name: 'move_resource',
      arguments: {
        resourceType: 'mcq_deck',
        id: 'deck_bio_1',
        targetSubjectId: 'subj_chem',
        targetFolderId: null,
      },
    });
    assert.ok(mcqMoveCall.pendingAction);
    const mcqMoveExec = await gateway.approveAndExecute(
      mcqMoveCall.pendingAction.actionId,
      createUserApprovalToken(mcqMoveCall.pendingAction)
    );
    assert.equal(mcqMoveExec.ok, true);
    assert.equal(movedMcqSubjects.length, 1);
    assert.equal(movedMcqSubjects[0].subject, 'Chemistry');

    // D4: rename_resource renames flashcard_folder & mcq_folder strictly by ID without touching Genetics in other stores
    const rnFlashFolder = await gateway.processToolCall({
      id: 'd4_fc',
      name: 'rename_resource',
      arguments: { resourceType: 'flashcard_folder', id: 'dg_genetics', newName: 'Flashcard Genetics' },
    });
    assert.ok(rnFlashFolder.pendingAction);
    assert.equal(
      (
        await gateway.approveAndExecute(
          rnFlashFolder.pendingAction.actionId,
          createUserApprovalToken(rnFlashFolder.pendingAction)
        )
      ).ok,
      true
    );
    assert.equal(ws.noteFolders?.find((f) => f.id === 'nf_genetics')?.name, 'Genetics');
    assert.equal(ws.mcqFolders?.find((f) => f.id === 'mf_genetics')?.name, 'Genetics');
    assert.equal(ws.deckGroups?.find((f) => f.id === 'dg_genetics')?.name, 'Flashcard Genetics');

    const rnMcqFolder = await gateway.processToolCall({
      id: 'd4_mcq',
      name: 'rename_resource',
      arguments: { resourceType: 'mcq_folder', id: 'mf_genetics', newName: 'MCQ Genetics' },
    });
    assert.ok(rnMcqFolder.pendingAction);
    assert.equal(
      (
        await gateway.approveAndExecute(
          rnMcqFolder.pendingAction.actionId,
          createUserApprovalToken(rnMcqFolder.pendingAction)
        )
      ).ok,
      true
    );
    assert.equal(ws.mcqFolders?.find((f) => f.id === 'mf_genetics')?.name, 'MCQ Genetics');
    assert.equal(ws.noteFolders?.find((f) => f.id === 'nf_genetics')?.name, 'Genetics');

    // D5: organize_resources chains create_folder -> move_resource (targetFolderStepIndex: 0)
    const orgCall = await gateway.processToolCall({
      id: 'd5_ok',
      name: 'organize_resources',
      arguments: {
        summary: 'Create Chemistry Reactions folder and move Alkanes into it',
        steps: [
          {
            action: 'create_folder',
            folderStore: 'note',
            subjectId: 'subj_chem',
            name: 'Reactions',
          },
          {
            action: 'move_resource',
            resourceType: 'note',
            id: 'topic_empty',
            targetSubjectId: 'subj_chem',
            targetFolderStepIndex: 0,
          },
          {
            action: 'rename_resource',
            resourceType: 'note',
            id: 'topic_empty',
            newName: 'Alkanes & Mechanisms',
          },
        ],
      },
    });
    assert.ok(orgCall.pendingAction);
    assert.equal(orgCall.pendingAction.planSteps?.length, 3);
    const orgExec = await gateway.approveAndExecute(
      orgCall.pendingAction.actionId,
      createUserApprovalToken(orgCall.pendingAction)
    );
    assert.equal(orgExec.ok, true);
    const reactionsFolder = ws.noteFolders?.find((f) => f.name === 'Reactions' && f.subjectId === 'subj_chem');
    assert.ok(reactionsFolder);
    const movedAlkanes = ws.topics.find((t) => t.id === 'topic_empty')!;
    assert.equal(movedAlkanes.noteFolderId, reactionsFolder.id);
    assert.equal(movedAlkanes.name, 'Alkanes & Mechanisms');

    // D5b: Mid-plan conflict yields partially_completed cleanly without rolling back Step 1
    const partialCall = await gateway.processToolCall({
      id: 'd5_partial',
      name: 'organize_resources',
      arguments: {
        summary: 'Create Biochemistry folder and move Mitosis',
        steps: [
          {
            action: 'create_folder',
            folderStore: 'note',
            subjectId: 'subj_bio',
            name: 'Biochemistry',
          },
          {
            action: 'move_resource',
            resourceType: 'note',
            id: 'topic_mitosis',
            targetSubjectId: 'subj_bio',
            targetFolderStepIndex: 0,
          },
          {
            action: 'rename_resource',
            resourceType: 'note',
            id: 'topic_mitosis',
            newName: 'Should Be Skipped',
          },
        ],
      },
    });
    assert.ok(partialCall.pendingAction);

    // Concurrent edit to topic_mitosis before user approves the plan
    ws = {
      ...ws,
      topics: ws.topics.map((t) =>
        t.id === 'topic_mitosis' ? { ...t, notes: makeNoteWithText('Concurrent edit mid-plan') } : t
      ),
    };

    const partialExec = await gateway.approveAndExecute(
      partialCall.pendingAction.actionId,
      createUserApprovalToken(partialCall.pendingAction)
    );
    assert.equal(partialExec.ok, false);
    assert.equal(partialExec.action?.status, 'partially_completed');
    assert.equal(partialExec.action?.planSteps?.[0].status, 'executed');
    assert.equal(partialExec.action?.planSteps?.[1].status, 'conflict');
    assert.equal(partialExec.action?.planSteps?.[2].status, 'skipped');
    assert.ok(ws.noteFolders?.some((f) => f.name === 'Biochemistry'));
    assert.ok(gateway.journal.list().some((e) => e.status === 'partially_completed'));
  } finally {
    globalThis.localStorage = prevStorage;
  }
});

test('E & F: AgentExecutionLimits enforce maxToolCalls and maxAffectedResources cleanly', async () => {
  const prevStorage = globalThis.localStorage;
  globalThis.localStorage = makeMemoryLocalStorage() as unknown as Storage;
  try {
    const ws = createSampleWorkspace();
    const gateway = new StudyWebAgentGateway({
      workspaceAccess: {
        uid: 'uid_limits',
        getWorkspace: () => ws,
        getMcqDecks: () => createSampleMcqDecks(),
        updateWorkspace: (u) => {
          u(ws);
        },
      },
      limits: {
        maxSteps: 6,
        maxToolCalls: 2,
        maxAffectedResources: 2,
        maxExecutionTimeMs: 30_000,
      },
    });

    // Reject organize_resources exceeding maxAffectedResources (3 steps > limit 2)
    let callTurn = 0;
    const boundedRes = await gateway.runAgentTurn({
      model: 'gemini-2.5-flash',
      userPrompt: 'Try 3 tool calls and oversized plan',
      systemInstruction: 'Test limits',
      callModelStep: async () => {
        callTurn += 1;
        if (callTurn === 1) {
          return {
            outputText: '',
            steps: [],
            functionCalls: [
              { id: 't1', name: 'get_workspace_overview', arguments: {} },
              { id: 't2', name: 'list_folders', arguments: { subjectId: 'subj_bio' } },
              { id: 't3', name: 'get_app_capabilities', arguments: {} },
            ],
            usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
          };
        }
        return {
          outputText: 'Should never run after limit is hit.',
          steps: [],
          functionCalls: [],
          usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
        };
      },
    });

    assert.equal(boundedRes.hitLoopLimit, true);
    assert.equal(boundedRes.limitReason, 'max_tool_calls');
    assert.equal(callTurn, 1, 'Must NOT call callModelStep again after hitting max_tool_calls');
    assert.equal(boundedRes.apiCallCount, 1);
    assert.equal(boundedRes.executedReadCount, 2);

    // Also enforce token_budget hard stop immediately without invoking another API call
    let budgetTurns = 0;
    const budgetGateway = new StudyWebAgentGateway({
      workspaceAccess: {
        uid: 'uid_budget',
        getWorkspace: () => ws,
        getMcqDecks: () => createSampleMcqDecks(),
        updateWorkspace: (u) => {
          u(ws);
        },
      },
      limits: {
        maxSteps: 6,
        maxToolCalls: 12,
        maxAffectedResources: 10,
        maxExecutionTimeMs: 30_000,
        maxTotalTokens: 100,
      },
    });
    const budgetRes = await budgetGateway.runAgentTurn({
      model: 'gemini-helium',
      userPrompt: 'Check workspace',
      systemInstruction: 'Test token budget',
      callModelStep: async () => {
        budgetTurns += 1;
        return {
          outputText: '',
          steps: [],
          functionCalls: [{ id: 'b1', name: 'get_workspace_overview', arguments: {} }],
          usage: { inputTokens: 80, outputTokens: 40, totalTokens: 120 },
        };
      },
    });
    assert.equal(budgetRes.hitLoopLimit, true);
    assert.equal(budgetRes.limitReason, 'token_budget');
    assert.equal(budgetTurns, 1, 'Must stop immediately when token_budget is reached');

    const oversizedOrg = await gateway.processToolCall({
      id: 'org_over',
      name: 'organize_resources',
      arguments: {
        summary: 'Too many resources',
        steps: [
          { action: 'create_folder', folderStore: 'note', subjectId: 'subj_bio', name: 'F1' },
          { action: 'create_folder', folderStore: 'note', subjectId: 'subj_bio', name: 'F2' },
          { action: 'create_folder', folderStore: 'note', subjectId: 'subj_bio', name: 'F3' },
        ],
      },
    });
    assert.equal(oversizedOrg.resultForModel.ok, false);
    assert.match(String(oversizedOrg.resultForModel.error), /limit/i);
  } finally {
    globalThis.localStorage = prevStorage;
  }
});

