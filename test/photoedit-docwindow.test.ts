// Photo Editor saves through the shared document window (shell/docwindow.ts), as the other document apps do: a second
// Save while one is on its way waits its turn there instead of answering "not saved", and a picture replaced while a
// save is on its way keeps its own name and saved mark. The queue itself is tested in docwindow.test.ts; the window
// needs a browser (test/browser-photoedit.mjs and test/browser-audit4-photo-saveas.mjs drive Save there), so this
// checks how Photo Editor is put together.
//   node --test test/photoedit-docwindow.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync('src/apps/photoedit.ts', 'utf8');

test('Photo Editor has one document window and no save state of its own', () => {
  assert.match(src, /const file = createDocWindow<PictureSnapshot>\(shell, \{/);
  assert.doesNotMatch(src, /if \(saving\) return false/, 'a busy save is not answered "not saved"');
  assert.doesNotMatch(src, /\blet (saving|loadedId|docGen)\b/, 'the path, copy id and generation are the window’s');
  assert.doesNotMatch(src, /\bsaveOver\(|\bwriteChosen\(/, 'every write goes through the window');
  // Every place a new picture comes in tells the window.
  assert.doesNotMatch(src, /docGen/);
});

test('its own questions are the window’s hooks: prepare (opened file, flat file), check (too big), pickTarget (Save as)', () => {
  const opts = src.slice(src.indexOf('const file = createDocWindow<PictureSnapshot>(shell, {'));
  for (const hook of ['prepare', 'pickTarget', 'snapshot', 'check', 'saved', 'moved', 'done', 'failed']) assert.match(opts.slice(0, 5000), new RegExp(`\\n    (async )?${hook}[(:]`), hook);
});

test('the window header lists Photo Editor among its users again', () => {
  const head = readFileSync('src/shell/docwindow.ts', 'utf8').split('\n').slice(0, 5).join('\n');
  assert.match(head, /Photo Editor, Sheet, Write, CAD Draft\)/);
});
