// CAD: Undo and Redo of a mm/inch change put the view back with the units, so the drawing is not shown 25.4 times off;
// a kept print setting whose paper is an inherited word (toString) is not taken as a paper.
// Run: node --test test/p2b-2-cad.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readPrintSettings, trimUndo, UNDO_ITEMS, UNDO_LEAST, UNDO_STEPS, viewAfterUndo } from '../src/apps/cad.ts';

test('Undo of a units change gives back the view the units had', () => {
  const before = { cx: 150, cy: 100, scale: 2 };
  // Changed to inches with the sizes converted: the view was scaled to match.
  const k = 1 / 25.4;
  const now = { cx: before.cx * k, cy: before.cy * k, scale: before.scale / k };
  assert.deepEqual(viewAfterUndo(now, 'inch', { units: 'mm', view: before }), before);
  // Redo goes back to the inch view.
  assert.deepEqual(viewAfterUndo(before, 'mm', { units: 'inch', view: now }), now);
  // Any other Undo leaves the view where the person put it.
  assert.equal(viewAfterUndo(now, 'inch', { units: 'inch', view: before }), null);
});

test('a kept CAD print setting with paper "toString" goes back to the usual paper', () => {
  const usual = readPrintSettings(null).paper;
  assert.equal(readPrintSettings({ paper: 'toString' }).paper, usual);
  assert.equal(readPrintSettings({ paper: 'constructor' }).paper, usual);
});

test('Undo keeps 300 steps of a small drawing, and fewer of a big one so it cannot hold hundreds of megabytes', () => {
  const small = Array.from({ length: 320 }, () => ({ ents: new Array(10) }));
  trimUndo(small);
  assert.equal(small.length, UNDO_STEPS);
  const items = new Array(100_000);
  const big = Array.from({ length: 300 }, () => ({ ents: items }));
  trimUndo(big);
  assert.equal(big.length, UNDO_ITEMS / 100_000, 'twenty steps of a hundred thousand items');
  const huge = Array.from({ length: 50 }, () => ({ ents: new Array(400_000) }));
  trimUndo(huge);
  assert.equal(huge.length, UNDO_LEAST, 'however big, the last twenty steps stay');
  // The newest steps are the ones kept.
  const marked = Array.from({ length: 301 }, (_, i) => ({ ents: [i] }));
  trimUndo(marked);
  assert.deepEqual(marked[0].ents, [1]);
});
