// Small faults in Photo Editor, Light Code and Write (no browser).
// - Photo Editor: Escape while dragging a text layer puts it back where the drag started.
// - Photo Editor: the words box holds up to 10,000 letters and says so; longer text is never cut without a word.
// - Photo Editor: Resize does not snap both boxes back to the picture's size while a box is empty or 0.
// - Light Code: the status bar shows the file's own encoding (and a UTF-8 BOM), not always "UTF-8".
// - Write: a font size it cannot use is explained, as the spreadsheet does, not silently put back.
// The browser half is test/browser-p3-2-photo-code-write.mjs.
// Run: node --test test/p3-2-photo-code-write.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { encodingLabel } from '../src/apps/notepadpro/filetext.ts';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const between = (src: string, from: string, to: string) => {
  const a = src.indexOf(from);
  assert.ok(a >= 0, `"${from}" is there`);
  const b = src.indexOf(to, a + from.length);
  assert.ok(b > a, `"${to}" follows "${from}"`);
  return src.slice(a, b);
};

test('photo editor: Escape cancels a text drag and puts the layer back', () => {
  const src = read('src/apps/photoedit.ts');
  const esc = between(src, "if (e.key === 'Escape') {", '\n    }\n');
  assert.match(esc, /textDrag/, 'Escape has a case for a text layer being dragged');
  const cancel = between(src, 'function cancelTextDrag', '\n  }\n');
  assert.match(cancel, /\.layer\.text = \w+\.spec/, 'the layer gets its starting place back');
  assert.match(cancel, /textDrag = null/, 'the drag is over, so letting go adds no step');
  assert.doesNotMatch(cancel, /setMeta/, 'a cancelled drag adds no undo step');
});

test('photo editor: the words box holds 10,000 letters and says so when text is cut', () => {
  const src = read('src/apps/photoedit/dialogs.ts');
  const ask = between(src, 'export async function askTextSpec', 'export async function askNewPicture');
  assert.match(ask, /h\('textarea', \{[^}]*maxlength: MAX_TEXT/, 'the box itself stops at the limit');
  assert.match(src, /const MAX_TEXT = 10000;/);
  assert.match(ask, /10,000/, 'the limit is said in plain words');
  assert.match(ask, /words\.value\.length > MAX_TEXT/, 'text over the limit (one already longer) is noticed');
  assert.match(ask, /note\(/, 'and the cut is reported');
});

test('photo editor: Resize leaves the other box alone while a box is empty or 0', () => {
  const src = read('src/apps/photoedit/dialogs.ts');
  const sync = between(src, 'export async function askResizeTo', 'const why = ');
  assert.match(sync, /if \(!\(typed >= 1\)\)/, 'an empty or 0 box skips the linked-box sum');
  // The Resize button stays off until both boxes hold a size (and says why: walk W7-P1-1).
  assert.match(between(src, 'export async function askResizeTo', 'ab.abort();'), /primaryEnabled: \(\) => sizeProblem\(w, hh, noRoom\) === null/);
  assert.match(between(src, 'function sizeProblem', 'export async function askResizeTo'), /if \(!\(nw >= 1 && nh >= 1\)\)/);
});

test('light code: encodingLabel names the file\'s own encoding and a UTF-8 BOM', () => {
  assert.equal(encodingLabel('utf-8', false), 'UTF-8');
  assert.equal(encodingLabel('utf-8', true), 'UTF-8 with BOM');
  assert.equal(encodingLabel('utf-16le', true), 'UTF-16 LE');
  assert.equal(encodingLabel('utf-16be', true), 'UTF-16 BE');
  assert.equal(encodingLabel('utf-16le', false), 'UTF-16 LE without BOM');
  assert.equal(encodingLabel('windows-1252', false), 'Windows-1252');
});

test('light code: the status bar shows the tab\'s encoding, not a fixed "UTF-8"', () => {
  const src = read('src/apps/notepadpro.ts');
  const status = between(src, 'status.textContent = [', '].filter(Boolean)');
  assert.doesNotMatch(status, /'UTF-8'/, 'no fixed UTF-8');
  assert.match(status, /encodingLabel\(d\.encoding, d\.bom\)/, 'the open tab\'s own encoding and BOM');
  // Save records what was written and redraws the bar.
  const saved = between(src, 'function markSaved', '\n  }\n');
  assert.match(saved, /d\.encoding = snap\.encoding/);
  assert.match(saved, /refresh\(\)/);
});

test('write: a font size it cannot use is explained, then the box shows the real size', () => {
  const src = read('src/apps/write.ts');
  const apply = between(src, 'const applySize = ', "on(sizeBox, 'change'");
  assert.match(apply, /shell\.dialogs\.alert\('That is not a font size', 'Type a size from 1 to 400 points\./, 'the same kind of message the spreadsheet gives');
  assert.match(apply, /sizeBox\.value = String\(sizeHere\(\)\)/, 'the box goes back to the real size');
  assert.match(apply, /=== String\(sizeHere\(\)\)\) return/, 'the size already shown is left alone (no message twice)');
});
