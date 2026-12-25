// The PDF Viewer's Find passes over accents as it does case and spacing, so "cafe" finds "café", and each match still
// points at the right letters of the page's own words.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findIn, foldText } from '../src/apps/pdf.ts';

test('Find ignores accents: "cafe" finds "café" and "Café", and "café" finds "cafe"', () => {
  const text = 'A café, then the CAFÉ, then a cafe.';
  const found = findIn(text, 'cafe').map(([s, e]) => text.slice(s, e));
  assert.deepEqual(found, ['café', 'CAFÉ', 'cafe']);
  assert.equal(findIn(text, 'café').length, 3);
});

test('a letter written as a base letter and a combining accent is matched and pointed at whole', () => {
  const text = 'Cafe\u0301 au lait';
  const [[s, e]] = findIn(text, 'cafe au');
  assert.equal(text.slice(s, e), 'Cafe\u0301 au');
});

test('case and spacing still fold as before', () => {
  assert.equal(foldText('Hello   World\n').folded, 'hello world ');
  assert.deepEqual(findIn('Total\n  due here', 'total due').map(([s, e]) => [s, e]), [[0, 11]]);
});
