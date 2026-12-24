// L11 (NOT4-P1-2): a file of 2.4 million empty lines (2.4 MB, well under the 5 MB limit) took Light Notes more than 16 s
// to open. The time is the browser laying out its text box, about 8 microseconds a line in Chrome (measured: 200,000
// lines 1.9 s, 500,000 3.5 s, a million 8 s, 2.4 million 18 s, and again at each key), not Light Notes' own sums.
// Past a line limit Light Notes now says so in plain words, at once, and points to Light Code, which opens such a file
// in about a second; the file is not touched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boxLines, MAX_BOX_LINES, tooManyLines } from '../src/apps/notepad/text.ts';

test('L11 NOT4-P1-2: lines are counted as the text box shows them, quickly', () => {
  assert.equal(boxLines(''), 1);
  assert.equal(boxLines('one'), 1);
  assert.equal(boxLines('one\ntwo\n'), 3);
  const t = performance.now();
  assert.equal(boxLines('\n'.repeat(2_400_000)), 2_400_001);
  assert.ok(performance.now() - t < 500, 'counting 2.4 million lines is slow');
});

test('L11 NOT4-P1-2: 2.4 million empty lines are refused in plain words that name the line count, the limit and Light Code', () => {
  const note = tooManyLines('\n'.repeat(2_400_000));
  assert.ok(note, 'not refused');
  assert.match(note, /2,400,001 lines/);
  assert.match(note, new RegExp(MAX_BOX_LINES.toLocaleString('en-GB')));
  assert.match(note, /Light Code/);
  assert.match(note, /safe where it is/);
});

test('L11 NOT4-P1-2: a file at the limit, and a long file with few lines (one 4.9 MB line), still open', () => {
  assert.equal(tooManyLines('x\n'.repeat(MAX_BOX_LINES - 1)), null);
  assert.ok(tooManyLines('x\n'.repeat(MAX_BOX_LINES)));
  assert.equal(tooManyLines('x'.repeat(4_900_000)), null);
  // Lines that are long take the box longer per line, but the 5 MB size limit already holds them to about 100,000.
  assert.ok(MAX_BOX_LINES >= 100_000 && MAX_BOX_LINES <= 1_000_000);
});
