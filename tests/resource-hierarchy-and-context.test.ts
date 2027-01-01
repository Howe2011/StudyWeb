import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildHierarchyBreadcrumbs,
  buildResourceHierarchy,
  formatTypeCountsSummary,
  getLibraryItemResourceKey,
} from '../src/lib/resourceHierarchy.ts';
import {
  moveFlashcardDeckPreservingHistory,
  moveNoteToSubjectPreservingData,
} from '../src/lib/contentLibrary.ts';
import {
  buildContextBundleForPrompt,
  estimateTokens,
  updateStudyWebContextIndex,
} from '../src/lib/studywebContextIndex.ts';
import {
  buildRefFromFolder,
  buildRefFromLibraryItem,
  buildRefFromSubject,
  buildRefFromSubjectType,
  findCoveringSubjectRef,
} from '../src/components/assistant/HierarchicalContextPicker.tsx';
import { loadConversations, saveConversations } from '../src/lib/assistantStore.ts';
import { UNCATEGORIZED_SUBJECT_ID } from '../src/domain/resources.ts';
import type { CloudQuizDeck } from '../src/lib/liveQuizCloud.ts';
import type { StudyFlashcard, StudyTopic, WorkspaceData } from '../src/types.ts';

function makeTopic(
  id: string,
  subjectId: string,
  name: string,
  opts?: Partial<StudyTopic> & { bodyText?: string }
): StudyTopic {
  const { bodyText, ...rest } = opts || {};
  return {
    id,
    subjectId,
    name,
    subtitle: '',
    specCode: '',
    tags: [],
    confidence: 2,
    createdAt: '2026-12-01T10:00:00.000Z',
    notes: {
      summary:
        bodyText ??
        `${name} overview covering key principles, mechanisms, and exam applications.`,
      sections: [
        {
          id: `${id}_sec1`,
          heading: name,
          points: [
            bodyText ??
              `${name} key facts, definitions, and worked reasoning for revision.`,
          ],
        },
      ],
      keyTerms: [],
      examTip: '',
      workedExample: '',
      updatedAt: '2027-01-01T10:00:00.000Z',
    },
    ...rest,
  };
}

function makeCard(
  id: string,
  subjectId: string,
  sectionName: string,
  q: string,
  a: string,
  opts?: Partial<StudyFlashcard>
): StudyFlashcard {
  return {
    id,
    subjectId,
    sectionName,
    q,
    a,
    box: 2,
    ease: 2.5,
    intervalDays: 6,
    lapses: 0,
    reps: 3,
    flagged: false,
    dueAt: Date.parse('2026-12-01T00:00:00.000Z'),
    createdAt: '2026-12-01T00:00:00.000Z',
    ...opts,
  };
}

function makeMcqDeck(
  id: string,
  title: string,
  subject: string,
  cardCount = 3,
  opts?: Partial<CloudQuizDeck>
): CloudQuizDeck {
  return {
    id,
    title,
    subject,
    cardCount,
    sections: [{ name: 'Core', count: cardCount }],
    createdAt: '2027-01-01T00:00:00.000Z',
    updatedAt: '2027-01-01T00:00:00.000Z',
    cards: Array.from({ length: cardCount }, (_, idx) => ({
      id: `${id}_q${idx + 1}`,
      question: `${title} question ${idx + 1}: which statement explains this concept accurately?`,
      answer: `Option B — detailed explanation for ${title} question ${idx + 1}.`,
      section: 'Core',
      position: idx,
      options: ['Option A', 'Option B', 'Option C', 'Option D'],
      correctIndex: 1,
    })),
    ...opts,
  };
}

function baseWorkspace(overrides?: Partial<WorkspaceData>): WorkspaceData {
  return {
    version: 2,
    subjects: [
      {
        id: 'sub_phys',
        name: 'Physics',
        examBoard: 'Edexcel',
        color: '#3b82f6',
        examDate: '2027-06-15',
        weight: 2,
        createdAt: '2026-01-01T00:00:00.000Z',
      },
      {
        id: 'sub_bio',
        name: 'Biology',
        examBoard: 'AQA',
        color: '#10b981',
        examDate: '2027-06-01',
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
    lastStudyDate: '2027-01-01',
    homeWidgets: {
      dueCards: true,
      schedule: true,
      timer: true,
      todos: true,
      mastery: true,
    },
    updatedAt: '2027-01-01T00:00:00.000Z',
    ...overrides,
  };
}

test('resource hierarchy orders subjects alphabetically, keeps Uncategorized last, and computes rollups', () => {
  const ws = baseWorkspace({
    topics: [
      makeTopic('t_cell', 'sub_bio', 'Cell Structure'),
      makeTopic('t_orphan', '', 'Loose Notes'),
    ],
    flashcards: [
      makeCard('c1', 'sub_bio', 'Cell Structure', 'What is ATP?', 'Energy currency of the cell.'),
      makeCard('c2', 'sub_bio', 'Cell Structure', 'What is osmosis?', 'Diffusion of water.'),
      makeCard('c3', '', 'General', 'Orphan Q', 'Orphan A'),
    ],
  });
  const mcqs = [
    makeMcqDeck('mcq_bio_1', 'Cells Quiz', 'Biology', 4),
    makeMcqDeck('mcq_unassigned', 'Mystery Quiz', 'Philosophy', 2),
  ];

  const hierarchy = buildResourceHierarchy(ws, mcqs);
  assert.equal(hierarchy.subjects.length, 3);
  assert.deepEqual(
    hierarchy.subjects.map((s) => s.name),
    ['Biology', 'Physics', 'Uncategorized']
  );

  const bio = hierarchy.subjectById.get('sub_bio')!;
  assert.equal(bio.counts.notes, 1);
  assert.equal(bio.counts.flashcardDecks, 1);
  assert.equal(bio.counts.flashcardCards, 2);
  assert.equal(bio.counts.mcqDecks, 1);
  assert.equal(bio.counts.mcqQuestions, 4);
  assert.equal(bio.counts.totalResources, 3);
  assert.match(formatTypeCountsSummary(bio.counts), /1 note/);
  assert.match(formatTypeCountsSummary(bio.counts), /1 flashcard deck/);
  assert.match(formatTypeCountsSummary(bio.counts), /1 MCQ deck/);

  const uncat = hierarchy.subjectById.get('')!;
  assert.equal(uncat.isUncategorized, true);
  assert.equal(uncat.navId, UNCATEGORIZED_SUBJECT_ID);
  assert.equal(uncat.counts.notes, 1);
  assert.equal(uncat.counts.flashcardDecks, 1);
  assert.equal(uncat.counts.mcqDecks, 1);
  assert.equal(hierarchy.items.length, 6);
});

test('resource hierarchy nests noteFolders and derives legacy noteParentTopicId read-only', () => {
  const parentLegacy = makeTopic('t_legacy_parent', 'sub_bio', 'Genetics Hub');
  const childLegacy = makeTopic('t_legacy_child', 'sub_bio', 'DNA Replication', {
    noteParentTopicId: 't_legacy_parent',
  });
  const beforeParentSnapshot = JSON.stringify(parentLegacy);
  const beforeChildSnapshot = JSON.stringify(childLegacy);

  const ws = baseWorkspace({
    noteFolders: [
      {
        id: 'nf_unit1',
        subjectId: 'sub_bio',
        name: 'Unit 1',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
      {
        id: 'nf_cells',
        subjectId: 'sub_bio',
        parentFolderId: 'nf_unit1',
        name: 'Cell Biology',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-02T00:00:00.000Z',
      },
    ],
    topics: [
      makeTopic('t_mito', 'sub_bio', 'Mitochondria', { noteFolderId: 'nf_cells' }),
      parentLegacy,
      childLegacy,
    ],
  });

  const hierarchy = buildResourceHierarchy(ws, []);
  const unit1 = hierarchy.foldersById.get('folder:note:nf_unit1')!;
  const cells = hierarchy.foldersById.get('folder:note:nf_cells')!;
  assert.ok(unit1);
  assert.ok(cells);
  assert.equal(cells.parentFolderNodeId, 'folder:note:nf_unit1');
  assert.ok(unit1.childFolderIds.includes('folder:note:nf_cells'));
  assert.equal(unit1.counts.notes, 1);
  assert.equal(cells.directItems.length, 1);
  assert.equal(cells.directItems[0].noteTopicId, 't_mito');

  // Legacy parent topic becomes a read-only virtual folder node without mutating workspace.topics
  const legacyNode = hierarchy.foldersById.get('folder:legacy:t_legacy_parent')!;
  assert.ok(legacyNode);
  assert.equal(legacyNode.provenance, 'note');
  assert.equal(legacyNode.counts.notes, 2); // parent note + child note
  assert.equal(JSON.stringify(parentLegacy), beforeParentSnapshot);
  assert.equal(JSON.stringify(childLegacy), beforeChildSnapshot);

  // Breadcrumb generation works for nested folder + type filter
  const crumbs = buildHierarchyBreadcrumbs(hierarchy, {
    subjectId: 'sub_bio',
    folderId: 'folder:note:nf_cells',
    typeFilter: 'note',
  });
  assert.deepEqual(
    crumbs.map((c) => c.label),
    ['All Resources', 'Biology', 'Unit 1', 'Cell Biology', 'Notes']
  );
});

test('identically named folders across noteFolders, deckGroups, and mcqFolders remain separate', () => {
  const ws = baseWorkspace({
    noteFolders: [
      {
        id: 'nf_same',
        subjectId: 'sub_bio',
        name: 'Exam Prep',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ],
    deckGroups: [
      {
        id: 'dg_same',
        name: 'Exam Prep',
        subjectId: 'sub_bio',
        sectionNames: ['Bio Cards'],
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ],
    mcqFolders: [
      {
        id: 'mf_same',
        name: 'Exam Prep',
        subject: 'Biology',
        deckIds: ['mcq_ep_1'],
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ],
    topics: [makeTopic('t_ep', 'sub_bio', 'Essay Plan', { noteFolderId: 'nf_same' })],
    flashcards: [makeCard('c_ep', 'sub_bio', 'Bio Cards', 'Q1', 'A1')],
  });
  const mcqs = [makeMcqDeck('mcq_ep_1', 'Exam Prep MCQ', 'Biology', 2)];

  const hierarchy = buildResourceHierarchy(ws, mcqs);
  const bio = hierarchy.subjectById.get('sub_bio')!;
  const rootFolders = bio.rootFolderIds.map((id) => hierarchy.foldersById.get(id)!);
  const sameNamed = rootFolders.filter((f) => f.name === 'Exam Prep');

  assert.equal(sameNamed.length, 3);
  assert.equal(new Set(sameNamed.map((f) => f.id)).size, 3);
  assert.deepEqual(
    sameNamed.map((f) => f.provenanceLabel).sort(),
    ['Flashcard folder', 'MCQ folder', 'Note folder']
  );
  // Zero resources disappear from global flat view
  assert.equal(hierarchy.items.length, 3);
});

test('move helpers preserve IDs, content, folder provenance, and flashcard review history', () => {
  const ws = baseWorkspace({
    noteFolders: [
      {
        id: 'nf_src',
        subjectId: 'sub_bio',
        name: 'Core Topics',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ],
    topics: [
      makeTopic('t_move', 'sub_bio', 'Thermodynamics Note', {
        noteFolderId: 'nf_src',
        bodyText: 'Detailed enthalpy and entropy notes.',
      }),
    ],
    flashcards: [
      makeCard('card_hist', 'sub_bio', 'Thermo Deck', 'Define entropy', 'Disorder measure', {
        box: 4,
        ease: 2.8,
        intervalDays: 21,
        reps: 9,
        lapses: 1,
        sourceMcqDeckId: 'mcq_linked_99',
        sourceMcqCardId: 'q_99',
        learningItemId: 'li_99',
      }),
    ],
  });

  const afterNoteMove = moveNoteToSubjectPreservingData(ws, 't_move', 'sub_phys');
  const movedNote = afterNoteMove.topics.find((t) => t.id === 't_move')!;
  assert.equal(movedNote.subjectId, 'sub_phys');
  assert.equal(movedNote.notes.summary, 'Detailed enthalpy and entropy notes.');
  assert.ok(movedNote.noteFolderId && movedNote.noteFolderId !== 'nf_src');
  const mirroredFolder = afterNoteMove.noteFolders?.find((f) => f.id === movedNote.noteFolderId);
  assert.equal(mirroredFolder?.name, 'Core Topics');
  assert.equal(mirroredFolder?.subjectId, 'sub_phys');

  const afterCardMove = moveFlashcardDeckPreservingHistory(
    afterNoteMove,
    'sub_bio',
    'Thermo Deck',
    'sub_phys',
    't_move',
    { cardIds: ['card_hist'] }
  );
  const movedCard = afterCardMove.flashcards.find((c) => c.id === 'card_hist')!;
  assert.equal(movedCard.subjectId, 'sub_phys');
  assert.equal(movedCard.topicId, 't_move');
  assert.equal(movedCard.box, 4);
  assert.equal(movedCard.ease, 2.8);
  assert.equal(movedCard.intervalDays, 21);
  assert.equal(movedCard.reps, 9);
  assert.equal(movedCard.lapses, 1);
  assert.equal(movedCard.sourceMcqDeckId, 'mcq_linked_99');
  assert.equal(movedCard.sourceMcqCardId, 'q_99');
  assert.equal(movedCard.learningItemId, 'li_99');
});

test('MCQ-linked flashcard deck stays distinct from unlinked same-title deck in hierarchy and context index', () => {
  const ws = baseWorkspace({
    flashcards: [
      makeCard('c_manual', 'sub_bio', 'Genetics', 'Manual Q', 'Manual A'),
      makeCard('c_linked', 'sub_bio', 'Genetics', 'Linked Q', 'Linked A', {
        sourceMcqDeckId: 'mcq_gen_1',
        sourceMcqCardId: 'mcq_gen_1_q1',
      }),
    ],
  });
  const mcqs = [makeMcqDeck('mcq_gen_1', 'Genetics', 'Biology', 1)];

  const hierarchy = buildResourceHierarchy(ws, mcqs);
  const bio = hierarchy.subjectById.get('sub_bio')!;
  const fcItems = bio.allItems.filter((i) => i.type === 'flashcards');
  assert.equal(fcItems.length, 2);

  const keys = fcItems.map(getLibraryItemResourceKey);
  assert.equal(new Set(keys).size, 2);
  assert.ok(keys.some((k) => k.includes('mcq:mcq_gen_1')));
  assert.ok(keys.some((k) => k.endsWith('::genetics')));

  const index = updateStudyWebContextIndex(null, ws, mcqs, 'test-scope');
  for (const key of keys) {
    assert.ok(index.resources.has(key), `Context index missing resource key ${key}`);
  }
});

test('all resources remain discoverable with no arbitrary 12/6 caps and multi-type selection persists cleanly', () => {
  const topics = Array.from({ length: 25 }, (_, i) =>
    makeTopic(`t_${i + 1}`, 'sub_bio', `Biology Topic ${String(i + 1).padStart(2, '0')}`)
  );
  const flashcards = Array.from({ length: 10 }, (_, i) =>
    makeCard(`c_${i + 1}`, 'sub_bio', `Bio Deck ${String(i + 1).padStart(2, '0')}`, `Q${i}`, `A${i}`)
  );
  const mcqs = Array.from({ length: 10 }, (_, i) =>
    makeMcqDeck(`mcq_${i + 1}`, `Bio MCQ ${String(i + 1).padStart(2, '0')}`, 'Biology', 2)
  );
  const ws = baseWorkspace({
    topics,
    flashcards,
    noteFolders: [
      {
        id: 'nf_pack',
        subjectId: 'sub_bio',
        name: 'Revision Pack',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ],
  });
  for (let i = 0; i < 5; i++) {
    ws.topics[i].noteFolderId = 'nf_pack';
  }

  const hierarchy = buildResourceHierarchy(ws, mcqs);
  assert.equal(hierarchy.items.length, 45);
  const bio = hierarchy.subjectById.get('sub_bio')!;
  assert.equal(bio.allItems.length, 45);

  const packFolder = hierarchy.foldersById.get('folder:note:nf_pack')!;
  const folderRef = buildRefFromFolder(packFolder, bio.name);
  assert.equal(folderRef.kind, 'section');
  assert.equal(folderRef.resourceKeys?.length, 5);

  const bioMcqsRef = buildRefFromSubjectType(bio, 'mcq');
  assert.equal(bioMcqsRef.kind, 'section');
  assert.equal(bioMcqsRef.resourceKeys?.length, 10);
  assert.deepEqual(bioMcqsRef.resourceTypes, ['mcq_deck']);

  // Verify persistence round-trip preserves section resourceKeys, resourceTypes, and folderSource
  const store = new Map<string, string>();
  const originalLs = (globalThis as { localStorage?: Storage }).localStorage;
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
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
    } as Storage,
  });

  try {
    saveConversations(
      [
        {
          id: 'conv_1',
          title: 'Test',
          provider: 'gemini',
          model: 'gemini-2.5-flash',
          createdAt: Date.now(),
          updatedAt: Date.now(),
          messages: [
            {
              id: 'm1',
              role: 'user',
              content: 'Quiz me',
              createdAt: Date.now(),
              contextRefs: [folderRef, bioMcqsRef],
            },
          ],
        },
      ],
      'u_test'
    );
    const loaded = loadConversations('u_test');
    const savedRefs = loaded[0].messages[0].contextRefs!;
    assert.equal(savedRefs[0].kind, 'section');
    assert.equal(savedRefs[0].resourceKeys?.length, 5);
    assert.equal(savedRefs[0].folderSource, 'note');
    assert.deepEqual(savedRefs[1].resourceTypes, ['mcq_deck']);
  } finally {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: originalLs,
    });
  }
});

test('overlap deduplication, global shared budget, fairness cap, and type-aware coverage hold with zero fetch calls', () => {
  const giantParagraph =
    'Electromagnetic induction arises when magnetic flux changes through a closed loop, producing an induced electromotive force proportional to the rate of change of flux linkage. ';
  const ws = baseWorkspace({
    topics: [
      makeTopic('t_giant', 'sub_bio', 'Giant Biology Note', {
        bodyText: giantParagraph.repeat(120),
      }),
      makeTopic('t_small1', 'sub_bio', 'Enzymes', {
        bodyText: 'Enzymes are biological catalysts that lower activation energy via induced fit.',
      }),
      makeTopic('t_small2', 'sub_bio', 'Diffusion', {
        bodyText: 'Diffusion is passive net movement down a concentration gradient.',
      }),
      makeTopic('t_phys1', 'sub_phys', 'Newton Laws', {
        bodyText: 'Force equals mass times acceleration according to Newton second law.',
      }),
    ],
    flashcards: [
      makeCard('c_bio1', 'sub_bio', 'Bio Cards', 'Define catalyst', 'Speeds up reaction without being consumed.'),
      makeCard('c_phys1', 'sub_phys', 'Phys Cards', 'SI unit of force', 'Newton (N).'),
    ],
  });
  const mcqs = [
    makeMcqDeck('mcq_bio_cov', 'Bio Assessment', 'Biology', 2),
    makeMcqDeck('mcq_phys_cov', 'Phys Assessment', 'Physics', 2),
  ];

  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = (async () => {
    fetchCalls += 1;
    throw new Error('fetch must not be called during local indexing or context selection');
  }) as typeof fetch;

  try {
    const hierarchy = buildResourceHierarchy(ws, mcqs);
    const index = updateStudyWebContextIndex(null, ws, mcqs, 'budget-test');

    const bio = hierarchy.subjectById.get('sub_bio')!;
    const giantItem = hierarchy.items.find((i) => i.noteTopicId === 't_giant')!;
    const physItem = hierarchy.items.find((i) => i.noteTopicId === 't_phys1')!;

    const bioSubjRef = buildRefFromSubject(bio);
    const giantRef = buildRefFromLibraryItem(giantItem);
    const physRef = buildRefFromLibraryItem(physItem);

    // Helper detects child overlap with parent subject
    assert.equal(findCoveringSubjectRef([bioSubjRef, giantRef], giantRef.subjectId)?.id, 'sub_bio');
    assert.equal(findCoveringSubjectRef([bioSubjRef, giantRef], physRef.subjectId), undefined);

    // Removing one ref preserves others
    const remaining = [bioSubjRef, giantRef, physRef].filter(
      (r) => !(r.kind === giantRef.kind && r.id === giantRef.id)
    );
    assert.equal(remaining.length, 2);

    const budgetTokens = 550;
    const bundle = buildContextBundleForPrompt({
      index,
      query: 'Explain catalysts, diffusion, and force laws',
      attachments: [
        {
          scope: 'subject',
          id: bioSubjRef.id,
          subjectId: bioSubjRef.id,
          subjectName: bioSubjRef.title,
          title: bioSubjRef.title,
        },
        // Redundant child inside attached Biology subject — must be deduplicated
        {
          scope: 'note',
          id: giantRef.id,
          subjectId: giantRef.subjectId,
          subjectName: giantRef.subjectName,
          title: giantRef.title,
        },
        // Separate Physics note
        {
          scope: 'note',
          id: physRef.id,
          subjectId: physRef.subjectId,
          subjectName: physRef.subjectName,
          title: physRef.title,
        },
      ],
      budgetTokensOverride: budgetTokens,
      outputMode: 'none',
    });

    assert.equal(bundle.coverage.overlappingAttachmentsSkipped, 1);
    assert.ok(
      bundle.coverage.usedEstimatedTokens <= budgetTokens,
      `Expected total bundle ${bundle.coverage.usedEstimatedTokens} <= budget ${budgetTokens}`
    );
    assert.ok(
      estimateTokens(bundle.promptBlock) <= budgetTokens,
      `Expected promptBlock est. tokens ${estimateTokens(bundle.promptBlock)} <= budget ${budgetTokens}`
    );

    // One giant note must NOT monopolize all selected chunks
    const giantChunks = bundle.chunks.filter((r) => r.chunk.sourceId === 't_giant');
    const nonGiantChunks = bundle.chunks.filter((r) => r.chunk.sourceId !== 't_giant');
    assert.ok(nonGiantChunks.length >= 1, 'Expected competing resources to receive budget share');
    assert.ok(
      giantChunks.reduce((acc, r) => acc + r.chunk.estimatedTokens, 0) < budgetTokens,
      'Giant note must not consume 100% of the budget'
    );

    // Coverage tracks notes, flashcard decks, and MCQ decks independently
    assert.equal(bundle.coverage.byType.note.total, 4); // 3 bio + 1 phys
    assert.equal(bundle.coverage.byType.flashcard_deck.total, 1); // 1 bio
    assert.equal(bundle.coverage.byType.mcq_deck.total, 1); // 1 bio

    // If any resource omitted, summary must label est. tokens and flag staged review
    if (bundle.coverage.omittedResourceKeys.length > 0) {
      assert.equal(bundle.coverage.needsStagedReview, true);
      assert.match(bundle.coverage.summary, /est\. tokens/i);
    }

    // Strict subject isolation: attaching only Physics must never leak Biology resources
    const physOnlyBundle = buildContextBundleForPrompt({
      index,
      query: 'Explain diffusion and catalysts',
      attachments: [
        {
          scope: 'subject',
          id: 'sub_phys',
          subjectId: 'sub_phys',
          subjectName: 'Physics',
          title: 'Physics',
        },
      ],
      budgetTokensOverride: 800,
      outputMode: 'none',
    });
    assert.ok(physOnlyBundle.chunks.every((r) => r.chunk.subjectId === 'sub_phys'));
    assert.equal(physOnlyBundle.coverage.byType.note.total, 1);
    assert.equal(physOnlyBundle.coverage.byType.flashcard_deck.total, 1);
    assert.equal(physOnlyBundle.coverage.byType.mcq_deck.total, 1);

    assert.equal(fetchCalls, 0, 'Zero network/AI calls allowed during local hierarchy & retrieval');
  } finally {
    globalThis.fetch = originalFetch;
  }
});
