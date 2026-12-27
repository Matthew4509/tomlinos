// Light Notes' own undo for a big Replace all (src/apps/notepad/history.ts): one Ctrl+Z gives the text back exactly,
// Ctrl+Y puts the change in again, and neither touches a text that has changed since.
// Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lineBreaks, spanOf, TextHistory, type Patch } from '../src/apps/notepad/history.ts';
import { replaceAll } from '../src/apps/notepad/text.ts';

const apply = (text: string, p: Patch) => text.slice(0, p.start) + p.text + text.slice(p.end);

test('spanOf leaves out what is the same at both ends, and the span turns the old text into the new', () => {
  const cases: [string, string][] = [
    ['alpha beta gamma', 'alpha BETA gamma'],
    ['aaa', 'aaaa'],
    ['abc', ''],
    ['', 'xyz'],
    ['same', 'same'],
    ['beta\nbeta\nbeta', 'B\nB\nB'],
  ];
  for (const [before, after] of cases) {
    const s = spanOf(before, after);
    assert.equal(before.slice(0, s.start) + s.inserted + before.slice(s.start + s.removed.length), after, `${before} -> ${after}`);
  }
  assert.deepEqual(spanOf('alpha beta gamma', 'alpha BETA gamma'), { start: 6, removed: 'beta', inserted: 'BETA' });
});

test('lineBreaks counts line breaks', () => {
  assert.equal(lineBreaks(''), 0);
  assert.equal(lineBreaks('a\nb\n'), 2);
});

test('NOT4-P0-6: a Replace all over 100 KB is undone in one step exactly, and redone, with the selection put back', () => {
  const before = 'alpha beta gamma delta\n'.repeat(4500);
  const { text: after } = replaceAll(before, 'beta', 'BETA', false);
  const span = spanOf(before, after);
  assert.ok(lineBreaks(span.inserted) > 200, 'the change runs over many lines');
  const h = new TextHistory();
  h.record(after, span, [3, 7], [span.start + span.inserted.length, span.start + span.inserted.length]);

  const t0 = performance.now();
  const undo = h.undo(() => after);
  assert.ok(undo, 'undo applies');
  const back = apply(after, undo);
  assert.ok(performance.now() - t0 < 200, 'quick');
  assert.equal(back, before);
  assert.deepEqual(undo.sel, [3, 7]);
  assert.equal(h.undo(() => back), null, 'nothing more of its own to undo');

  const redo = h.redo(() => back);
  assert.ok(redo, 'redo applies');
  const again = apply(back, redo);
  assert.equal(again, after);
  assert.deepEqual(redo.sel, [span.start + span.inserted.length, span.start + span.inserted.length]);
  assert.equal(h.redo(() => again), null);
  // And undo once more after the redo.
  const undo2 = h.undo(() => again);
  assert.ok(undo2);
  assert.equal(apply(again, undo2), before);
});

test('NOT4-P0-6: its own undo does nothing to a text typed in since (the browser undoes the typing first)', () => {
  const before = 'one beta\ntwo beta\n';
  const after = 'one BETA\ntwo BETA\n';
  const h = new TextHistory();
  h.record(after, spanOf(before, after), [0, 0], [0, 0]);
  assert.equal(h.undo(() => after + 'typed'), null);
  const undo = h.undo(() => after);
  assert.ok(undo);
  assert.equal(apply(after, undo), before);
  // Typing after the undo ends the redo.
  h.dropRedo();
  assert.equal(h.redo(() => before), null);
});

test('a new big change ends the redo, and only the last few are kept', () => {
  const h = new TextHistory(2);
  const texts = ['a0', 'a1', 'a2', 'a3'];
  for (let i = 1; i < texts.length; i++) h.record(texts[i], spanOf(texts[i - 1], texts[i]), [0, 0], [0, 0]);
  const u1 = h.undo(() => 'a3');
  assert.ok(u1);
  assert.equal(apply('a3', u1), 'a2');
  const u2 = h.undo(() => 'a2');
  assert.ok(u2);
  assert.equal(apply('a2', u2), 'a1');
  assert.equal(h.undo(() => 'a1'), null, 'the oldest was let go');
  h.record('b', spanOf('a1', 'b'), [0, 0], [0, 0]);
  assert.equal(h.redo(() => 'b'), null);
});

test('NOT4-P0-6: ready says whether Ctrl+Z (or Ctrl+Y) would give a patch, and takes nothing off the list', () => {
  const before = 'beta\n'.repeat(300);
  const after = before.replaceAll('beta', 'B');
  const h = new TextHistory();
  h.record(after, spanOf(before, after), [0, 0], [0, 0]);
  const size = spanOf(before, after).removed.length + spanOf(before, after).inserted.length;
  assert.equal(h.ready('undo', after), size);
  assert.equal(h.ready('undo', after + 'typed'), 0);
  assert.equal(h.ready('redo', after), 0);
  assert.equal(h.ready('undo', after), size, 'still there');
  const p = h.undo(() => after);
  assert.ok(p);
  assert.equal(h.ready('redo', apply(after, p)), size);
  assert.equal(h.ready('undo', apply(after, p)), 0);
});
