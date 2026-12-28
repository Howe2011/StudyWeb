import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applySmartClean,
  applySmartStructure,
  buildUnifiedImportPreview,
  detectImportSource,
  mergeNotesForAppend,
} from '../src/lib/importPipeline.ts';

test('detectImportSource identifies all supported formats and flags unsupported legacy binary formats honestly', () => {
  assert.equal(detectImportSource({ fileName: 'biology.pdf' }).sourceType, 'pdf');
  assert.equal(detectImportSource({ fileName: 'essay.docx' }).sourceType, 'docx');
  assert.equal(detectImportSource({ fileName: 'notes.md' }).sourceType, 'markdown');
  assert.equal(detectImportSource({ fileName: 'diagram.png', mimeType: 'image/png' }).sourceType, 'image');
  assert.equal(
    detectImportSource({ url: 'https://docs.google.com/document/d/abc123/edit' }).sourceType,
    'gdocs'
  );
  assert.equal(detectImportSource({ url: 'https://quizlet.com/123/set' }).sourceType, 'quizlet');
  assert.equal(detectImportSource({ url: 'https://example.com/article' }).sourceType, 'url');
  assert.equal(
    detectImportSource({ text: 'Mitosis\tCell division producing identical cells\nMeiosis\tProduces gametes' })
      .sourceType,
    'quizlet'
  );
  assert.equal(detectImportSource({ text: 'The Treaty of {{Versailles}} was signed in {{1919}}.' }).sourceType, 'gizmo');
  assert.equal(
    detectImportSource({ text: '# Study Guide\n## Frequently Asked Questions\nQ1: Who?' }).sourceType,
    'notebooklm'
  );
  assert.equal(
    detectImportSource({ text: '1. What is ATP?\nA) Lipid\nB) Energy currency\nC) Sugar\nD) Base' }).sourceType,
    'mcq'
  );
  assert.equal(
    detectImportSource({ fileName: 'backup.json', text: '{"version":2,"subjects":[],"topics":[]}' }).sourceType,
    'backup'
  );

  const unsupported = detectImportSource({ fileName: 'old-notes.doc' });
  assert.equal(unsupported.sourceType, 'unsupported');
  assert.ok(unsupported.unsupportedReason?.includes('.docx'));
});

test('applySmartClean repairs PDF wraps, soft hyphens, and repeated headers while preserving equations, code, citations, and numbers', () => {
  const messy = [
    'GCSE Biology Revision Guide',
    '',
    'Page 1 of 4',
    '',
    'Photo-\nsynthesis produces glucose (Smith, 2021) [1] with rate 3.5  mol/s.',
    '',
    'GCSE Biology Revision Guide',
    '',
    'Page 2 of 4',
    '',
    '$$\nE = mc^2   +   0\n$$',
    '',
    '```js\nconst  x =   1; // keep spacing\n```',
    '',
    'The Anglo-\nGerman treaty spanned 1919-\n1939.',
    '',
    'GCSE Biology Revision Guide',
  ].join('\n');

  const res = applySmartClean(messy);
  assert.equal(res.changed, true);
  assert.ok(res.text.includes('Photosynthesis produces glucose (Smith, 2021) [1] with rate 3.5 mol/s.'));
  assert.ok(!res.text.includes('Page 1 of 4'));
  assert.ok(!res.text.includes('GCSE Biology Revision Guide'));
  assert.ok(res.text.includes('E = mc^2   +   0'), 'math block preserved verbatim');
  assert.ok(res.text.includes('const  x =   1; // keep spacing'), 'code block preserved verbatim');
  assert.ok(res.text.includes('Anglo-\nGerman'), 'capitalized compound preserved');
  assert.ok(res.text.includes('1919-\n1939'), 'numeric range preserved');
});

test('applySmartStructure upgrades confident callout prefixes without discarding uncertain text', () => {
  const text = [
    '## Cell Respiration',
    'Warning: Do not mix up aerobic and anaerobic equations.',
    'Exam Tip: State ATP yield clearly.',
    'Key Fact: Occurs inside mitochondria.',
    'Example: Yeast undergoes fermentation.',
    'Some uncertain sentence that should remain completely untouched.',
  ].join('\n');

  const note = applySmartStructure(text);
  assert.equal(note.processingLevel, 'smart-structure');
  const callouts = (note.blocks || []).filter((b) => b.type === 'callout');
  assert.ok(callouts.some((c) => c.type === 'callout' && c.tone === 'warning'));
  assert.ok(callouts.some((c) => c.type === 'callout' && c.tone === 'tip'));
  assert.ok(callouts.some((c) => c.type === 'callout' && c.tone === 'key-fact'));
  assert.ok(callouts.some((c) => c.type === 'callout' && c.tone === 'example'));
  assert.ok(
    (note.blocks || []).some(
      (b) => (b.type === 'paragraph' || b.type === 'bullet') && b.text.includes('uncertain sentence')
    )
  );
});

test('buildUnifiedImportPreview and mergeNotesForAppend preserve metadata and never drop content', () => {
  const existing = buildUnifiedImportPreview({
    rawText: '## Part 1\n- Existing point',
    fileName: 'part1.md',
    processingLevel: 'smart-clean',
  }).note;

  const incomingPreview = buildUnifiedImportPreview({
    rawText: '## Part 2\n- Incoming point\nTermA\tDefinition A',
    fileName: 'part2.txt',
    processingLevel: 'smart-clean',
  });

  assert.equal(incomingPreview.sourceType, 'markdown');
  assert.equal(incomingPreview.suggestedTitle, 'Part 2');
  assert.equal(incomingPreview.detectedOutputs.flashcards.length, 1);

  const merged = mergeNotesForAppend(existing, incomingPreview.note);
  assert.equal(merged.sections.length, 2);
  assert.ok(merged.blocks && merged.blocks.length >= 4);
  assert.equal(merged.sourceMeta?.fileName, 'part2.txt');
});
