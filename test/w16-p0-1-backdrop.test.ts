// W16-P0-1 with W16-P2-1, W22-P2-7, W24-P1-6 (memo A3): a press on a dialog's dimmed backdrop closed it with its cancel
// answer, throwing away typing, and a double click on a button that opens a dialog opened and closed it at once. A
// press outside now does nothing, for every dialog (message boxes too), and keeps the keyboard in the dialog; only its
// buttons and Escape close it. The real presses are in test/browser-dialogs-and-saves.mjs.
// Run: node --test test/w16-p0-1-backdrop.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const dialogs = readFileSync(join(import.meta.dirname, '..', 'src', 'shell', 'dialogs.ts'), 'utf8');

test('W16-P0-1: nothing on the backdrop ends a dialog; a press there keeps the keyboard in it', () => {
  assert.doesNotMatch(dialogs, /on\(backdrop, 'pointerdown'/);
  assert.doesNotMatch(dialogs, /backdrop[^\n]*finish\(/);
  assert.match(dialogs, /on\(backdrop, 'mousedown', \(event: MouseEvent\) => \{\s*if \(event\.target === backdrop\) event\.preventDefault\(\);/);
});

test('A3: the second click of a double click in the first 300 ms after a dialog opens does not press its button', () => {
  assert.match(dialogs, /if \(event\.detail > 1 && performance\.now\(\) - opened < 300\) return;/);
});

test('W16-P0-1: Escape and the buttons still close a dialog', () => {
  assert.match(dialogs, /if \(event\.key === 'Escape'\) \{[^}]*finish\(options\.cancel\);/);
  assert.match(dialogs, /buttons\[i\]\.addEventListener\('click'/);
});
