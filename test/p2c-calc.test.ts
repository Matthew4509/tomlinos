// Calculator: "→ cell" puts the calculator's whole number in the cell, not the rounded one the display shows, so the
// next sum is exact (1/3 put in a cell, times 3, is 1, not 0.999999999999).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cellText, parseNumber } from '../src/apps/calculator/model.ts';

test('calculator: a third put in a cell, times three, is exactly one', () => {
  const text = cellText(1 / 3);
  const back = parseNumber(text);
  assert.notEqual(back, null, `the cell text ${text} reads back as a number`);
  assert.equal(back! * 3, 1);
});

test('calculator: whole, negative, tiny and huge numbers read back as the same number', () => {
  for (const n of [42, -7.5, 0.1 + 0.2, 1e-7, 2.5e21, -0]) {
    assert.equal(parseNumber(cellText(n)), n === 0 ? 0 : n, `${n} as ${cellText(n)}`);
  }
});
