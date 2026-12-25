// Picking rows the way a file list does (src/shell/selectable.ts), as the Recycle Bin uses it: a plain pick, Ctrl adds
// or takes away, Shift picks the run from the anchor, Up and Down move from the keyboard's row, Ctrl+A, and picks of
// rows that are gone are forgotten.
// Run: node --test test/p3-g3-g-files.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RowPicks } from '../src/shell/selectable.ts';

const none = { ctrlKey: false, metaKey: false, shiftKey: false };
const ctrl = { ...none, ctrlKey: true };
const shift = { ...none, shiftKey: true };
const picked = (p: RowPicks) => [...p.selected].sort();

test('plain, Ctrl and Shift picks', () => {
  const keys = ['a', 'b', 'c', 'd', 'e'];
  const p = new RowPicks(() => keys);
  p.pick('b', none);
  assert.deepEqual(picked(p), ['b']);
  p.pick('d', shift);
  assert.deepEqual(picked(p), ['b', 'c', 'd'], 'the run from the anchor');
  p.pick('a', shift);
  assert.deepEqual(picked(p), ['a', 'b'], 'the anchor stays; the run is made again');
  p.pick('e', ctrl);
  assert.deepEqual(picked(p), ['a', 'b', 'e']);
  p.pick('a', ctrl);
  assert.deepEqual(picked(p), ['b', 'e'], 'Ctrl takes one away');
  assert.equal(p.anchor, 'a', 'Ctrl moves the anchor');
  p.pick('c', { ...none, metaKey: true });
  assert.deepEqual(picked(p), ['b', 'c', 'e'], 'Cmd as Ctrl');
  p.pick('d', none);
  assert.deepEqual(picked(p), ['d']);
});

test('Shift with no anchor yet is a plain pick', () => {
  const p = new RowPicks(() => ['a', 'b']);
  p.pick('b', shift);
  assert.deepEqual(picked(p), ['b']);
  assert.equal(p.anchor, 'b');
});

test('Up and Down go from the keyboard\'s row, kept inside the list; from nothing to the first', () => {
  const keys = ['a', 'b', 'c'];
  const p = new RowPicks(() => keys);
  assert.equal(p.next(1), 'a');
  assert.equal(p.next(-1), 'a');
  p.pick('a', none);
  p.pick('b', shift);
  assert.equal(p.cursor, 'b');
  assert.equal(p.next(1), 'c', 'from the cursor, not the anchor');
  p.pick('c', none);
  assert.equal(p.next(1), 'c', 'stays on the last');
  assert.equal(new RowPicks(() => []).next(1), null);
});

test('Ctrl+A, nothing, and rows that are gone', () => {
  let keys = ['a', 'b', 'c'];
  const p = new RowPicks(() => keys);
  p.all();
  assert.deepEqual(picked(p), ['a', 'b', 'c']);
  keys = ['a', 'c'];
  p.keep();
  assert.deepEqual(picked(p), ['a', 'c']);
  p.clear();
  assert.deepEqual(picked(p), []);
});
