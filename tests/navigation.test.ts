import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildSearchFromNavigation,
  isNavDestinationActive,
  parseNavigationFromSearch,
  PRIMARY_NAV_DESTINATIONS,
  resolveNavigationTarget,
  SECONDARY_TOOL_DESTINATIONS,
} from '../src/app/navigation';

test('Primary navigation exposes exactly 6 primary destinations with direct Notes Studio and Practice', () => {
  assert.deepEqual(
    PRIMARY_NAV_DESTINATIONS.map((d) => d.id),
    ['home', 'subjects', 'notes', 'practice', 'planner', 'progress']
  );

  // Flashcards must be inside Practice, not a separate primary nav item
  assert.ok(!PRIMARY_NAV_DESTINATIONS.some((d) => d.id === 'flashcards' || d.id === 'library'));

  // All Resources (library) and AI Assistant remain secondary tools
  assert.ok(SECONDARY_TOOL_DESTINATIONS.some((d) => d.id === 'library' && d.label === 'All Resources'));
  assert.ok(SECONDARY_TOOL_DESTINATIONS.some((d) => d.id === 'assistant'));
});

test('Active nav destination matching treats Notes Studio separately from All Resources and maps aliases cleanly', () => {
  const notesDest = PRIMARY_NAV_DESTINATIONS.find((d) => d.id === 'notes')!;
  const libraryDest = SECONDARY_TOOL_DESTINATIONS.find((d) => d.id === 'library')!;
  const practiceDest = PRIMARY_NAV_DESTINATIONS.find((d) => d.id === 'practice')!;
  const plannerDest = PRIMARY_NAV_DESTINATIONS.find((d) => d.id === 'planner')!;

  assert.equal(isNavDestinationActive(notesDest, 'notes'), true);
  assert.equal(isNavDestinationActive(notesDest, 'library'), false);
  assert.equal(isNavDestinationActive(libraryDest, 'library'), true);
  assert.equal(isNavDestinationActive(libraryDest, 'notes'), false);

  assert.equal(isNavDestinationActive(practiceDest, 'practice'), true);
  assert.equal(isNavDestinationActive(practiceDest, 'flashcards'), true);
  assert.equal(isNavDestinationActive(practiceDest, 'mcq'), true);
  assert.equal(isNavDestinationActive(practiceDest, 'quiz'), true);

  assert.equal(isNavDestinationActive(plannerDest, 'planner'), true);
  assert.equal(isNavDestinationActive(plannerDest, 'calendar'), true);
});

test('resolveNavigationTarget normalizes legacy tabs consistently', () => {
  assert.deepEqual(
    resolveNavigationTarget('flashcards', { subjectId: 'subj_bio', topicId: 'top_1', startTopicFlashcards: true }),
    {
      activeTab: 'practice',
      practiceMode: 'flashcards',
      subjectId: 'subj_bio',
      topicId: 'top_1',
      startTopicFlashcards: true,
      clearQuickAdd: true,
    }
  );

  assert.deepEqual(resolveNavigationTarget('mcq', { subjectId: 'subj_bio' }), {
    activeTab: 'practice',
    practiceMode: 'library',
    subjectId: 'subj_bio',
    clearQuickAdd: true,
  });

  assert.deepEqual(resolveNavigationTarget('quiz'), {
    activeTab: 'practice',
    practiceMode: 'live',
    clearQuickAdd: true,
  });

  assert.deepEqual(resolveNavigationTarget('admin'), {
    activeTab: 'vault',
    vaultSection: 'admin',
    clearQuickAdd: true,
  });

  assert.deepEqual(resolveNavigationTarget('planner', { plannerTab: 'calendar', dateIso: '2026-05-01' }), {
    activeTab: 'calendar',
    dateIso: '2026-05-01',
    clearQuickAdd: true,
  });
});

test('URL deep-link parsing and serialization round-trip destinations and support legacy routes', () => {
  const parsedNotes = parseNavigationFromSearch('?tab=notes&subject=subj_bio&topic=top_osm');
  assert.equal(parsedNotes.hasExplicitRoute, true);
  assert.equal(parsedNotes.activeTab, 'notes');
  assert.equal(parsedNotes.subjectId, 'subj_bio');
  assert.equal(parsedNotes.topicId, 'top_osm');

  assert.equal(
    buildSearchFromNavigation({
      activeTab: 'notes',
      practiceMode: 'library',
      selectedSubjectId: 'subj_bio',
      selectedTopicId: 'top_osm',
    }),
    '?tab=notes&subject=subj_bio&topic=top_osm'
  );

  const legacyFlashcards = parseNavigationFromSearch('?tab=flashcards&subject=subj_chem');
  assert.equal(legacyFlashcards.activeTab, 'practice');
  assert.equal(legacyFlashcards.practiceMode, 'flashcards');
  assert.equal(legacyFlashcards.subjectId, 'subj_chem');

  assert.equal(
    buildSearchFromNavigation({
      activeTab: 'practice',
      practiceMode: 'flashcards',
      selectedSubjectId: 'subj_chem',
    }),
    '?tab=practice&mode=flashcards&subject=subj_chem'
  );

  const legacyShare = parseNavigationFromSearch('?share=ab12cd');
  assert.equal(legacyShare.activeTab, 'community');
  assert.equal(legacyShare.shareCode, 'AB12CD');

  const noteAlias = parseNavigationFromSearch('?tab=notes&note=top_alias_1');
  assert.equal(noteAlias.activeTab, 'notes');
  assert.equal(noteAlias.topicId, 'top_alias_1');

  const fcDeck = parseNavigationFromSearch('?tab=practice&mode=flashcards&deck=deck_fc_1&item=item_9');
  assert.equal(fcDeck.activeTab, 'practice');
  assert.equal(fcDeck.practiceMode, 'flashcards');
  assert.equal(fcDeck.deckId, 'deck_fc_1');
  assert.equal(fcDeck.itemId, 'item_9');
  assert.equal(
    buildSearchFromNavigation({
      activeTab: 'practice',
      practiceMode: 'flashcards',
      selectedDeckId: 'deck_fc_1',
      selectedItemId: 'item_9',
    }),
    '?tab=practice&mode=flashcards&deck=deck_fc_1&item=item_9'
  );

  const mcqDeck = parseNavigationFromSearch('?tab=practice&mode=mcq&deck=mcq_42');
  assert.equal(mcqDeck.activeTab, 'practice');
  assert.equal(mcqDeck.practiceMode, 'mcq');
  assert.equal(mcqDeck.deckId, 'mcq_42');
  assert.equal(
    buildSearchFromNavigation({
      activeTab: 'practice',
      practiceMode: 'mcq',
      selectedDeckId: 'mcq_42',
    }),
    '?tab=practice&mode=mcq&deck=mcq_42'
  );

  const mixedSubject = parseNavigationFromSearch('?tab=practice&mode=mixed&subject=subj_bio');
  assert.equal(mixedSubject.activeTab, 'practice');
  assert.equal(mixedSubject.practiceMode, 'mixed');
  assert.equal(mixedSubject.subjectId, 'subj_bio');
  assert.equal(
    buildSearchFromNavigation({
      activeTab: 'practice',
      practiceMode: 'mixed',
      selectedSubjectId: 'subj_bio',
    }),
    '?tab=practice&mode=mixed&subject=subj_bio'
  );

  const invalidMode = parseNavigationFromSearch('?tab=practice&mode=bogus');
  assert.equal(invalidMode.activeTab, 'practice');
  assert.equal(invalidMode.practiceMode, 'library');

  assert.equal(
    buildSearchFromNavigation({
      activeTab: 'home',
      practiceMode: 'library',
      selectedSubjectId: 'subj_bio',
    }),
    ''
  );
});
