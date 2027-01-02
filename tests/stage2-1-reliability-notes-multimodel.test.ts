import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import type { NoteBlockV2, NoteCalloutTone, WorkspaceData } from '../src/types.ts';
import { StudyWebAgentGateway } from '../src/lib/agent/agentCoordinator.ts';
import { createUserApprovalToken } from '../src/lib/agent/permissions.ts';
import {
  isAbortError,
  throwIfAborted,
  verifyMcqDeckContents,
  verifyMcqDeckDeleted,
} from '../src/lib/agent/mcqVerification.ts';
import type { AgentMcqDeckDetail, AgentWorkspaceAccess } from '../src/lib/agent/types.ts';
import { dedupeExactFlashcards } from '../src/lib/practiceSync.ts';
import {
  SUPPORTED_CALLOUT_TONES,
  SUPPORTED_NOTE_BLOCK_TYPES,
  buildStructuredNoteFromBlocks,
  validateGeneratedNoteBlocks,
} from '../src/lib/notesAiIntelligence.ts';
import {
  blocksToStructuredNote,
  mapToneToLegacyCalloutType,
  structuredNoteToBlocks,
} from '../src/lib/noteSchema.ts';
import {
  appendNoteContent,
  buildNewNoteTopic,
  replaceNoteContent,
} from '../src/lib/studywebAssistantTools.ts';
import {
  buildPhasedExecutionPlan,
  buildSafePhaseCheckpoint,
} from '../src/lib/assistant/modelOrchestrator.ts';
import { runPhasedOrchestration } from '../src/lib/assistant/phaseRunner.ts';
import {
  type AssistantUsageState,
  createEmptyUsageBucket,
  recordPhasedUsageSummary,
} from '../src/lib/assistantUsageStore.ts';
import type { AssistantModelDescriptor } from '../src/lib/assistant/modelCapabilities.ts';

function emptyUsageState(): AssistantUsageState {
  return {
    version: 2,
    daily: {},
    monthly: {},
    byProvider: {
      gemini: createEmptyUsageBucket(),
    },
    byModel: {},
    limits: {
      dailyRequestsLimit: 100,
      dailyTokensLimit: 500_000,
      monthlyTokensLimit: 5_000_000,
    },
    providerReportedQuota: null,
    lastError: null,
    updatedAt: new Date().toISOString(),
  };
}

function makeWorkspace(): WorkspaceData {
  const nowIso = new Date().toISOString();
  return {
    subjects: [
      {
        id: 'subj_bio',
        name: 'Biology',
        examBoard: 'AQA',
        color: '#22c55e',
        examDate: new Date(Date.now() + 5 * 86400_000).toISOString().slice(0, 10),
        weight: 3,
        createdAt: nowIso,
      },
    ],
    topics: [
      {
        id: 'topic_mitosis',
        subjectId: 'subj_bio',
        name: 'Mitosis',
        completed: true,
        confidence: 3,
        noteOnly: true,
        notes: {
          schemaVersion: 2,
          summary: 'Old summary',
          sections: [],
          keyTerms: [],
          examTip: '',
          workedExample: '',
          accentColor: 'green',
          updatedAt: nowIso,
          blocks: [
            { id: 'orig_h1', type: 'heading', level: 2, text: 'Existing Heading' },
            { id: 'orig_p1', type: 'paragraph', text: 'Existing paragraph.' },
          ],
        },
        createdAt: nowIso,
      },
      {
        id: 'spec_weak',
        subjectId: 'subj_bio',
        name: 'Enzyme Kinetics',
        specCode: 'B1.1',
        completed: false,
        confidence: 1,
        notes: {
          summary: '',
          sections: [],
          keyTerms: [],
          examTip: '',
          workedExample: '',
          updatedAt: nowIso,
        },
        createdAt: nowIso,
      },
      {
        id: 'spec_strong',
        subjectId: 'subj_bio',
        name: 'Cell Membrane',
        specCode: 'B1.2',
        completed: true,
        confidence: 3,
        notes: {
          summary: '',
          sections: [],
          keyTerms: [],
          examTip: '',
          workedExample: '',
          updatedAt: nowIso,
        },
        createdAt: nowIso,
      },
    ],
    cards: [
      {
        id: 'fc_due_1',
        q: 'What lowers activation energy?',
        a: 'Enzymes',
        subjectId: 'subj_bio',
        sectionName: 'Biochemistry',
        box: 1,
        reps: 1,
        lapses: 2,
        intervalDays: 1,
        ease: 2.1,
        flagged: false,
        dueAt: Date.now() - 86400_000,
        createdAt: nowIso,
      },
      {
        id: 'fc_due_2',
        q: 'Where does glycolysis occur?',
        a: 'Cytoplasm',
        subjectId: 'subj_bio',
        sectionName: 'Biochemistry',
        box: 1,
        reps: 1,
        lapses: 1,
        intervalDays: 1,
        ease: 2.2,
        flagged: false,
        dueAt: Date.now() - 3600_000,
        createdAt: nowIso,
      },
    ],
    todos: [
      {
        id: 'task_overdue',
        title: 'Enzyme Kinetics past paper',
        subjectId: 'subj_bio',
        priority: 3,
        dueDate: new Date(Date.now() - 2 * 86400_000).toISOString().slice(0, 10),
        done: false,
        createdAt: nowIso,
      },
      {
        id: 'task_low',
        title: 'Organize folder labels',
        subjectId: 'subj_bio',
        priority: 1,
        dueDate: new Date(Date.now() + 20 * 86400_000).toISOString().slice(0, 10),
        done: false,
        createdAt: nowIso,
      },
    ],
    calendarBlocks: [
      {
        id: 'cal_busy',
        title: 'Lab practical',
        date: new Date(Date.now() + 86400_000).toISOString().slice(0, 10),
        startTime: '16:00',
        durationMins: 60,
        kind: 'other',
        color: '#3b82f6',
      },
    ],
    noteFolders: [],
    flashcardFolders: [],
    mcqFolders: [],
  } as unknown as WorkspaceData;
}

function makeModel(overrides: Partial<AssistantModelDescriptor>): AssistantModelDescriptor {
  return {
    id: 'gemini-2.5-flash',
    label: 'Gemini 2.5 Flash',
    description: 'Fast balanced model',
    available: true,
    speed: 'fast',
    reasoning: 'balanced',
    performanceTier: 'balanced',
    tier: 'free-and-paid',
    contextWindowTokens: 1_000_000,
    maxOutputTokens: 65_536,
    supportsToolCalling: true,
    supportsStructuredOutput: true,
    supportedThinkingLevels: ['minimal', 'low', 'medium', 'high'],
    defaultThinkingLevel: 'low',
    capabilitiesVerified: true,
    inputCostPerMillionUsd: null,
    outputCostPerMillionUsd: null,
    pricingVerified: false,
    ...overrides,
  };
}

const FAST_MODEL = makeModel({
  id: 'gemini-2.5-flash-lite',
  label: 'Gemini 2.5 Flash-Lite',
  speed: 'ultra-fast',
  reasoning: 'standard',
  performanceTier: 'lightweight',
  supportedThinkingLevels: ['minimal', 'low', 'medium'],
  defaultThinkingLevel: 'minimal',
});
const BALANCED_MODEL = makeModel({
  id: 'gemini-2.5-flash',
  label: 'Gemini 2.5 Flash',
  speed: 'fast',
  reasoning: 'balanced',
  performanceTier: 'balanced',
  supportedThinkingLevels: ['minimal', 'low', 'medium', 'high'],
  defaultThinkingLevel: 'low',
});
const STRONG_MODEL = makeModel({
  id: 'gemini-2.5-pro',
  label: 'Gemini 2.5 Pro',
  speed: 'deliberate',
  reasoning: 'deep',
  performanceTier: 'deep',
  tier: 'paid',
  supportedThinkingLevels: ['low', 'medium', 'high', 'xhigh'],
  defaultThinkingLevel: 'medium',
});

// ============================================================================
// PART 1 — Reliability & Data Integrity
// ============================================================================

describe('Part 1.1: Cancellation propagation', () => {
  it('recognizes AbortError and stops immediately via throwIfAborted', () => {
    const controller = new AbortController();
    controller.abort();
    assert.throws(
      () => throwIfAborted(controller.signal, 'Stopped'),
      (err: unknown) => {
        assert.equal(isAbortError(err), true);
        return true;
      }
    );
  });

  it('keeps pending approval pending and avoids mutating workspace when approval token signal is aborted', async () => {
    let ws = makeWorkspace();
    let mutations = 0;
    const access: AgentWorkspaceAccess = {
      getWorkspace: () => ws,
      getMcqDecks: () => [],
      updateWorkspace: (updater) => {
        mutations += 1;
        ws = updater(ws);
      },
    };
    const gateway = new StudyWebAgentGateway({ workspaceAccess: access });
    const action = gateway.permissions.createPendingAction({
      toolName: 'create_task',
      validatedArgs: { title: 'Should not save', priority: 2 },
      permissionTier: 'ordinary_write',
      preview: {
        title: 'Create task',
        summary: 'Create task "Should not save"',
        resourceType: 'task',
        targetLabel: 'Planner',
        changes: [],
      },
      conversationId: 'conv_1',
    });

    const controller = new AbortController();
    controller.abort();
    const token = createUserApprovalToken(action, { signal: controller.signal });
    const outcome = await gateway.approveAndExecute(action.actionId, token);
    assert.equal(outcome.ok, false);
    assert.equal(mutations, 0);
    assert.equal(gateway.permissions.getPendingAction(action.actionId)?.status, 'aborted');
  });

  it('propagates AbortSignal to async MCQ hydration in runAgentTurn', async () => {
    const controller = new AbortController();
    let receivedSignalAborted = false;
    const ws = makeWorkspace();
    const access: AgentWorkspaceAccess = {
      getWorkspace: () => ws,
      getMcqDecks: () => [
        {
          id: 'deck_1',
          title: 'Bio MCQ',
          subject: 'Biology',
          cardCount: 1,
          sections: [],
          createdAt: '',
          updatedAt: '',
          cards: [],
        } as any,
      ],
      updateWorkspace: () => {},
      ensureMcqDecksHydrated: async (_ids, opts) => {
        controller.abort();
        receivedSignalAborted = Boolean(opts?.signal?.aborted);
        return { hydratedCount: 0, unloadedDeckIds: ['deck_1'], fetchFailed: true };
      },
    };
    const gateway = new StudyWebAgentGateway({ workspaceAccess: access });
    let step = 0;
    await assert.rejects(
      () =>
        gateway.runAgentTurn({
          model: 'gemini-2.5-flash',
          userPrompt: 'List MCQ decks',
          systemInstruction: 'You are StudyWeb AI.',
          conversationId: 'conv_abort',
          includeWrites: false,
          toolNames: ['search_mcq_questions'],
          signal: controller.signal,
          callModelStep: async () => {
            step += 1;
            if (step === 1) {
              return {
                id: 's1',
                status: 'completed',
                outputText: '',
                steps: [],
                functionCalls: [{ id: 'fc1', name: 'search_mcq_questions', arguments: { query: 'ATP' } }],
                usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15, thoughtTokens: 0 },
              };
            }
            return {
              id: 's2',
              status: 'completed',
              outputText: 'Should not execute after abort',
              steps: [],
              functionCalls: [],
              usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15, thoughtTokens: 0 },
            };
          },
        }),
      (err: unknown) => {
        assert.equal(isAbortError(err), true);
        return true;
      }
    );
    assert.equal(receivedSignalAborted, true);
    assert.equal(step, 1);
  });
});

describe('Part 1.2: Content-aware MCQ verification', () => {
  const baseExpected = [
    {
      id: 'q1',
      question: 'What is ATP?',
      answer: 'Energy currency',
      options: ['Energy currency', 'Lipid'],
      correctIndex: 0,
      section: 'Metabolism',
      explanation: 'Powers cellular work',
      difficulty: 'easy' as const,
      learningItemId: 'li_atp',
      cardId: 'card_atp',
    },
  ];

  const baseActual: AgentMcqDeckDetail = {
    id: 'deck_1',
    title: 'Bio Basics',
    subject: 'Biology',
    cardCount: 1,
    sections: [],
    cards: [{ ...baseExpected[0] }],
  };

  it('returns verified when every metadata and question field matches', () => {
    const res = verifyMcqDeckContents({
      expectedDeckId: 'deck_1',
      expectedTitle: 'Bio Basics',
      expectedSubject: 'Biology',
      expectedCards: baseExpected,
      actualDeck: baseActual,
      deletedQuestionIds: ['q_old'],
    });
    assert.equal(res.status, 'verified');
    assert.equal(res.verified, true);
    assert.equal(res.mismatches.length, 0);
  });

  it('detects subtle mismatches across metadata, options, correctIndex, learningItemId, and deleted IDs', () => {
    const bad: AgentMcqDeckDetail = {
      ...baseActual,
      title: 'Wrong Title',
      cards: [
        {
          ...baseExpected[0],
          options: ['Energy currency', 'Protein'],
          correctIndex: 1,
          explanation: 'Changed explanation',
          difficulty: 'hard',
          learningItemId: 'li_other',
          cardId: 'card_other',
        },
        {
          id: 'q_deleted',
          question: 'Should be gone',
          answer: 'Yes',
          section: 'Metabolism',
        },
      ],
    };
    const res = verifyMcqDeckContents({
      expectedDeckId: 'deck_1',
      expectedTitle: 'Bio Basics',
      expectedSubject: 'Biology',
      expectedCards: baseExpected,
      actualDeck: bad,
      deletedQuestionIds: ['q_deleted'],
    });
    assert.equal(res.status, 'partially_completed');
    assert.equal(res.verified, false);
    assert.ok(res.mismatches.some((m) => m.includes('title')));
    assert.ok(res.mismatches.some((m) => m.includes('count')));
    assert.ok(res.mismatches.some((m) => m.includes('q_deleted')));
    assert.ok(res.mismatches.some((m) => m.includes('options')));
    assert.ok(res.mismatches.some((m) => m.includes('correctIndex')));
    assert.ok(res.mismatches.some((m) => m.includes('learningItemId')));
    assert.ok(res.mismatches.some((m) => m.includes('cardId')));
  });

  it('returns saved_unverified when read-back is unavailable and verifies deletion absence', () => {
    const unverified = verifyMcqDeckContents({
      expectedDeckId: 'deck_1',
      expectedCards: baseExpected,
      actualDeck: null,
      verificationUnavailableReason: 'offline pending sync',
    });
    assert.equal(unverified.status, 'saved_unverified');
    assert.equal(unverified.verified, false);

    assert.equal(verifyMcqDeckDeleted({ deckId: 'd1', stillPresent: false }).status, 'verified');
    assert.equal(
      verifyMcqDeckDeleted({ deckId: 'd1', stillPresent: true }).status,
      'partially_completed'
    );
    assert.equal(
      verifyMcqDeckDeleted({
        deckId: 'd1',
        stillPresent: false,
        verificationUnavailableReason: 'network down',
      }).status,
      'saved_unverified'
    );
  });
});

describe('Part 1.3: Safe duplicate flashcard merging', () => {
  it('prefers userEdited survivor while preserving stronger SRS maxima and MCQ links', () => {
    const res = dedupeExactFlashcards([
      {
        id: 'card_auto',
        q: 'Define osmosis',
        a: 'Diffusion of water across a semi-permeable membrane',
        subjectId: 'subj_bio',
        sectionName: 'Cells',
        box: 4,
        reps: 7,
        lapses: 0,
        intervalDays: 21,
        ease: 2.7,
        sourceMcqDeckId: 'mcq_deck_1',
        sourceMcqCardId: 'mcq_q_1',
        learningItemId: 'li_osmosis',
      },
      {
        id: 'card_edited',
        q: 'Define osmosis',
        a: 'Diffusion of water across a semi-permeable membrane',
        subjectId: 'subj_bio',
        sectionName: 'Cells',
        userEdited: true,
        box: 1,
        reps: 1,
        lapses: 3,
        intervalDays: 1,
        ease: 2.1,
      },
    ]);
    assert.equal(res.kept.length, 1);
    assert.equal(res.removed.length, 1);
    assert.equal(res.kept[0].id, 'card_edited');
    assert.equal(res.kept[0].box, 4);
    assert.equal(res.kept[0].reps, 7);
    assert.equal(res.kept[0].intervalDays, 21);
    assert.equal(res.kept[0].sourceMcqDeckId, 'mcq_deck_1');
    assert.equal(res.kept[0].sourceMcqCardId, 'mcq_q_1');
    assert.equal(res.kept[0].learningItemId, 'li_osmosis');
    assert.equal(res.decisions[0].survivorId, 'card_edited');
  });

  it('skips unsafe merges when learningItemId or MCQ source pairs conflict', () => {
    const conflictRes = dedupeExactFlashcards([
      {
        id: 'c1',
        q: 'What is DNA?',
        a: 'Genetic material',
        subjectId: 'subj_bio',
        sectionName: 'Genetics',
        learningItemId: 'li_1',
        sourceMcqDeckId: 'deck_a',
        sourceMcqCardId: 'q_a',
      },
      {
        id: 'c2',
        q: 'What is DNA?',
        a: 'Genetic material',
        subjectId: 'subj_bio',
        sectionName: 'Genetics',
        learningItemId: 'li_2',
        sourceMcqDeckId: 'deck_b',
        sourceMcqCardId: 'q_b',
      },
    ]);
    assert.equal(conflictRes.kept.length, 2);
    assert.equal(conflictRes.removed.length, 0);
    assert.ok((conflictRes.skippedConflicts?.length || 0) >= 1);
  });
});

describe('Part 1.4: Deterministic revision schedule prioritisation', () => {
  it('ranks overdue high-priority / weak-topic sessions higher without mutating calendarBlocks', async () => {
    const ws = makeWorkspace();
    const beforeCal = JSON.stringify(ws.calendarBlocks);
    const access: AgentWorkspaceAccess = {
      getWorkspace: () => ws,
      getMcqDecks: () => [],
      updateWorkspace: () => {
        throw new Error('propose_revision_schedule must stay read-only');
      },
    };
    const gateway = new StudyWebAgentGateway({ workspaceAccess: access });
    const tool = gateway.registry.get('propose_revision_schedule');
    assert.ok(tool);
    const tomorrow = new Date(Date.now() + 86400_000).toISOString().slice(0, 10);
    const out = await tool.execute(
      {
        startDate: tomorrow,
        days: 2,
        sessionMins: 45,
      },
      access
    );
    assert.equal(out.ok, true);
    const sessions = (out.data?.proposedSessions as Array<Record<string, any>>) || [];
    assert.ok(sessions.length >= 2);
    assert.ok(typeof sessions[0].priorityScore === 'number');
    assert.ok(sessions[0].scoreBreakdown);
    assert.ok(typeof sessions[0].reason === 'string' && sessions[0].reason.length > 0);
    for (let i = 1; i < sessions.length; i += 1) {
      assert.ok(sessions[i - 1].priorityScore >= sessions[i].priorityScore);
    }
    const enzymeIdx = sessions.findIndex((s) => /enzyme/i.test(String(s.title)));
    const lowIdx = sessions.findIndex((s) => /folder/i.test(String(s.title)));
    if (enzymeIdx >= 0 && lowIdx >= 0) {
      assert.ok(enzymeIdx < lowIdx);
    }
    assert.equal(JSON.stringify(ws.calendarBlocks), beforeCal);
  });
});

// ============================================================================
// PART 2 — Native StudyWeb Notes Intelligence
// ============================================================================

describe('Part 2: Native NoteBlockV2 validation, round-trip & persistence', () => {
  it('supports all 14 NoteBlockV2 types and all 9 callout tones including note', () => {
    assert.equal(SUPPORTED_NOTE_BLOCK_TYPES.length, 14);
    assert.equal(SUPPORTED_CALLOUT_TONES.length, 9);
    assert.equal(mapToneToLegacyCalloutType('note'), 'note');

    const rawBlocks = [
      { id: 'fake_id', type: 'heading', level: 2, text: 'Cellular Energetics' },
      { type: 'paragraph', text: 'Overview paragraph.' },
      { type: 'bullet', text: 'Glycolysis' },
      { type: 'numbered', text: 'Step 1', index: 1 },
      { type: 'checklist', text: 'Review ATP yield', checked: false },
      ...SUPPORTED_CALLOUT_TONES.map((tone: NoteCalloutTone) => ({
        type: 'callout',
        tone,
        title: `Tone ${tone}`,
        body: `Details for ${tone}.`,
      })),
      {
        type: 'table',
        headers: ['Stage', 'Yield'],
        rows: [['Glycolysis', '2 ATP']],
      },
      { type: 'math', latex: 'C_6H_{12}O_6 + 6O_2 \\rightarrow 6CO_2 + 6H_2O', display: true },
      { type: 'code', language: 'python', code: 'def atp_yield(): return 32' },
      {
        type: 'image',
        src: 'https://upload.wikimedia.org/wikipedia/commons/a/a9/Example.jpg',
        alt: 'Diagram',
      },
      {
        type: 'flow',
        steps: ['Glycolysis (cytoplasm)', 'ETC (inner membrane)'],
      },
      { type: 'collapsible', title: 'Worked Calculation', body: 'Net ATP = 30–32' },
      { type: 'link', label: 'NCBI Reference', url: 'https://www.ncbi.nlm.nih.gov/' },
      { type: 'divider' },
    ];

    const res = validateGeneratedNoteBlocks(rawBlocks);
    assert.equal(res.ok, true);
    assert.equal(res.blocks.length, rawBlocks.length);
    assert.notEqual(res.blocks[0].id, 'fake_id');

    const structured = buildStructuredNoteFromBlocks({ blocks: res.blocks });
    const roundTripped = structuredNoteToBlocks(structured);
    const callouts = roundTripped.filter((b) => b.type === 'callout') as Array<{
      type: 'callout';
      tone: NoteCalloutTone;
    }>;
    assert.ok(callouts.some((c) => c.tone === 'note'));
    assert.equal(callouts.length, SUPPORTED_CALLOUT_TONES.length);
  });

  it('rejects fabricated/empty images, unsafe/placeholder URLs, invalid math, and tiny flows', () => {
    const res = validateGeneratedNoteBlocks([
      { type: 'heading', level: 2, text: 'Valid Heading' },
      { type: 'image', src: '' },
      { type: 'image', src: 'https://example.com/fake-diagram.png' },
      { type: 'link', label: 'Bad JS', url: 'javascript:alert(1)' },
      { type: 'link', label: 'Placeholder', url: 'https://placeholder.com/ref' },
      { type: 'math', latex: '\\frac{a}{b' },
      { type: 'flow', steps: ['Only one'] },
      { type: 'callout', tone: 'made_up_tone', body: 'Normalized note.' },
      { type: 'table', headers: ['A', 'B'], rows: [['only one cell']] },
      { type: 'paragraph', text: 'Repeated line' },
      { type: 'paragraph', text: 'Repeated line' },
    ]);
    assert.equal(res.ok, true);
    assert.ok(res.warnings.length >= 6);
    assert.equal(res.blocks.filter((b) => b.type === 'image').length, 0);
    assert.equal(res.blocks.filter((b) => b.type === 'link').length, 0);
    assert.equal(res.blocks.filter((b) => b.type === 'math').length, 0);
    assert.equal(res.blocks.filter((b) => b.type === 'flow').length, 0);
    assert.equal(res.blocks.filter((b) => b.type === 'paragraph').length, 1);
    const table = res.blocks.find((b) => b.type === 'table') as Extract<NoteBlockV2, { type: 'table' }>;
    assert.ok(table);
    assert.equal(table.rows[0].length, 2);
  });

  it('preserves existing native block IDs on append and preserves accentColor on replace', () => {
    const ws = makeWorkspace();
    const existingTopic = ws.topics[0];
    const newBlocks: NoteBlockV2[] = [
      { id: 'ai_b1', type: 'callout', tone: 'tip', body: 'Focus on checkpoints.' },
    ];
    const appended = appendNoteContent(existingTopic, '', newBlocks);
    assert.equal(appended.notes.blocks?.[0].id, 'orig_h1');
    assert.equal(appended.notes.blocks?.[1].id, 'orig_p1');
    assert.ok((appended.notes.blocks?.length || 0) >= 3);

    const replaced = replaceNoteContent(existingTopic, '', newBlocks);
    assert.equal(replaced.notes.accentColor, 'green');

    const created = buildNewNoteTopic({
      title: 'Enzyme Inhibition',
      subjectId: 'subj_bio',
      blocks: newBlocks,
    });
    assert.ok(created.notes.blocks && created.notes.blocks.length === 1);
    const legacyBlocks = structuredNoteToBlocks(
      blocksToStructuredNote([{ id: 'x', type: 'paragraph', text: 'Hello' }], {
        summary: '',
        sections: [],
        keyTerms: [],
        examTip: '',
        workedExample: '',
        updatedAt: new Date().toISOString(),
      })
    );
    assert.ok(legacyBlocks.some((b) => b.type === 'paragraph' && b.text === 'Hello'));
  });
});

// ============================================================================
// PART 3 — Phase-Based Multi-Model Orchestration
// ============================================================================

describe('Part 3: Multi-model orchestration, safe checkpoints, and usage accounting', () => {
  const models = [FAST_MODEL, BALANCED_MODEL, STRONG_MODEL];

  it('keeps simple requests to 1 phase and single_model strategy to 1 model', () => {
    const simplePlan = buildPhasedExecutionPlan({
      prompt: 'What is osmosis?',
      artifactMode: 'none',
      availableModels: models,
      executionStrategy: 'adaptive',
      efficiencyPreset: 'usage_optimised',
    });
    assert.equal(simplePlan.phases.length, 1);
    assert.equal(simplePlan.multiModelEnabled, false);
    assert.equal(simplePlan.plannedModelSwitches, 0);

    const singleStrategyPlan = buildPhasedExecutionPlan({
      prompt:
        'Create comprehensive revision notes and flashcards and MCQs on cellular respiration, compare glycolysis vs Krebs cycle, and double-check exam mark-scheme accuracy.',
      artifactMode: 'auto',
      availableModels: models,
      executionStrategy: 'single_model',
      efficiencyPreset: 'balanced',
    });
    const uniqueModels = new Set(singleStrategyPlan.phases.map((p) => p.modelId));
    assert.equal(uniqueModels.size, 1);
    assert.equal(singleStrategyPlan.plannedModelSwitches, 0);
    assert.equal(singleStrategyPlan.multiModelEnabled, false);
  });

  it('builds multi-phase plans with fast->strong model switching in adaptive mode', () => {
    const complexPlan = buildPhasedExecutionPlan({
      prompt:
        'Analyze my Biology notes, then make structured revision notes and flashcards covering enzyme kinetics and inhibition mechanisms, and double-check for exam-ready accuracy.',
      artifactMode: 'auto',
      hasAttachments: true,
      estimatedContextTokens: 3200,
      availableModels: models,
      executionStrategy: 'adaptive',
      efficiencyPreset: 'balanced',
      projectTier: 'paid',
    });
    assert.equal(complexPlan.multiModelEnabled, true);
    assert.ok(complexPlan.phases.length >= 3);
    const retrieval = complexPlan.phases.find((p) => p.type === 'retrieval');
    const generation = complexPlan.phases.find((p) => p.type === 'generation');
    assert.ok(retrieval);
    assert.ok(generation);
    assert.equal(retrieval.modelId, FAST_MODEL.id);
    assert.equal(generation.modelId, STRONG_MODEL.id);
    assert.ok(complexPlan.plannedModelSwitches >= 1);

    const freePlan = buildPhasedExecutionPlan({
      prompt:
        'Analyze my Biology notes, then make structured revision notes and flashcards covering enzyme kinetics and inhibition mechanisms, and double-check for exam-ready accuracy.',
      artifactMode: 'auto',
      hasAttachments: true,
      estimatedContextTokens: 3200,
      availableModels: models,
      executionStrategy: 'adaptive',
      efficiencyPreset: 'balanced',
      projectTier: 'free',
    });
    assert.ok(freePlan.phases.every((p) => p.modelId !== STRONG_MODEL.id));
  });

  it('redacts opaque signatures in SafePhaseCheckpoint and preserves extensible file sourceRefs', () => {
    const cp = buildSafePhaseCheckpoint({
      originalRequest: 'Summarize uploaded PDF',
      fromPhaseId: 'phase_retrieval',
      fromPhaseType: 'retrieval',
      structuredSummary: 'Key fact extracted; signature="abc123XYZ_secret"',
      sourceRefs: [
        {
          kind: 'file',
          id: 'file_9',
          label: 'Syllabus.pdf',
          mimeType: 'application/pdf',
          locator: 'page 4',
        },
      ],
    });
    assert.ok(!cp.structuredSummary.includes('abc123XYZ_secret'));
    assert.ok(cp.structuredSummary.includes('[redacted]'));
    assert.equal(cp.sourceRefs[0].kind, 'file');
    assert.equal(cp.sourceRefs[0].mimeType, 'application/pdf');
    assert.equal(cp.sourceRefs[0].locator, 'page 4');
  });

  it('executes phases safely, handles mid-plan abort preserving partial usage, and avoids double-counting logicalRequests', async () => {
    const plan = buildPhasedExecutionPlan({
      prompt:
        'Create comprehensive revision notes and flashcards on photosynthesis and double-check exam accuracy.',
      artifactMode: 'auto',
      hasAttachments: true,
      estimatedContextTokens: 2800,
      availableModels: models,
      executionStrategy: 'adaptive',
    });
    assert.ok(plan.phases.length >= 2);

    const controller = new AbortController();
    let executed = 0;
    const partialRun = await runPhasedOrchestration({
      plan,
      originalRequest: 'Photosynthesis pack',
      signal: controller.signal,
      executePhase: async (phase) => {
        executed += 1;
        if (executed === 2) {
          controller.abort();
          const e = new Error('Stopped by user');
          e.name = 'AbortError';
          throw e;
        }
        return {
          summary: `Done ${phase.type}`,
          inputTokens: 200,
          outputTokens: 100,
          totalTokens: 300,
        };
      },
    });
    assert.equal(partialRun.completed, false);
    assert.equal(partialRun.aborted, true);
    assert.equal(partialRun.usage.totalTokens, 300);

    const completedRun = await runPhasedOrchestration({
      plan,
      originalRequest: 'Photosynthesis pack',
      executePhase: async (phase) => ({
        summary: `Completed ${phase.type}`,
        inputTokens: 150,
        outputTokens: 50,
        totalTokens: 200,
        ...(phase.type === 'qa_verification' ? { verificationStatus: 'passed' } : {}),
      }),
    });
    assert.equal(completedRun.completed, true);
    assert.ok(completedRun.verificationCalls >= 1);

    const usageAfter = recordPhasedUsageSummary(emptyUsageState(), {
      provider: 'gemini',
      phases: completedRun.phases,
      modelSwitches: completedRun.modelSwitches.length,
      verificationCalls: completedRun.verificationCalls,
      completed: true,
      aborted: false,
      countAttempt: true,
    });
    const monthKey = Object.keys(usageAfter.monthly)[0];
    const bucket = usageAfter.monthly[monthKey];
    assert.equal(bucket.logicalRequests, 1);
    assert.equal(bucket.providerCalls, completedRun.phases.length);
    assert.equal(bucket.estimatedCostUsd, null);
    assert.ok((bucket.verificationCalls || 0) >= 1);
  });
});
