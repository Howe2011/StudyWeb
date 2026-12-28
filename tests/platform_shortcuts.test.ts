import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatShortcut,
  formatShortcutKeys,
  getAltSymbol,
  getModSymbol,
  getShiftSymbol,
  isMacPlatform,
} from '../src/lib/platformShortcuts';

test('detects Mac vs Windows/Linux platforms accurately', () => {
  assert.equal(isMacPlatform('MacIntel'), true);
  assert.equal(isMacPlatform('macOS'), true);
  assert.equal(isMacPlatform('iPhone'), true);
  assert.equal(isMacPlatform('Win32'), false);
  assert.equal(isMacPlatform('Linux x86_64'), false);
});

test('formats OS-aware modifier symbols and shortcuts', () => {
  assert.equal(getModSymbol(true), '⌘');
  assert.equal(getModSymbol(false), 'Ctrl');
  assert.equal(getShiftSymbol(true), '⇧');
  assert.equal(getShiftSymbol(false), 'Shift');
  assert.equal(getAltSymbol(true), '⌥');
  assert.equal(getAltSymbol(false), 'Alt');

  assert.equal(formatShortcut('k', { mac: true }), '⌘K');
  assert.equal(formatShortcut('k', { mac: false }), 'Ctrl+K');
  assert.equal(formatShortcut('z', { shift: true, mac: true }), '⇧⌘Z');
  assert.equal(formatShortcut('z', { shift: true, mac: false }), 'Ctrl+Shift+Z');
  assert.equal(formatShortcut('/', { mac: true }), '⌘/');
  assert.equal(formatShortcut('/', { mac: false }), 'Ctrl+/');

  assert.deepEqual(formatShortcutKeys('b', { mac: true }), ['⌘', 'B']);
  assert.deepEqual(formatShortcutKeys('b', { mac: false }), ['Ctrl', 'B']);
  assert.deepEqual(formatShortcutKeys('k', { alt: true, shift: true, mac: true }), ['⌥', '⇧', '⌘', 'K']);
  assert.deepEqual(formatShortcutKeys('k', { alt: true, shift: true, mac: false }), ['Ctrl', 'Alt', 'Shift', 'K']);
});
