// CAD: Undo and Redo of a mm/inch change put the view back with the units, so the drawing is not shown 25.4 times off;
// a kept print setting whose paper is an inherited word (toString) is not taken as a paper.
// Run: node --test test/p2b-2-cad.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readPrintSettings, viewAfterUndo } from '../src/apps/cad.ts';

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
