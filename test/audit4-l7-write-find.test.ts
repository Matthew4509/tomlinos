// Write's Find: an accent typed as a separate mark (a decomposed "é", e followed by U+0301) is part of its letter, so
// "Whole words" does not find "cafe" inside "café", and no find ends between a letter and its accent (a Replace there
// would put the accent on the new word).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findAll } from '../src/apps/write/find.ts';

/** The smallest document findAll walks: one paragraph of text. */
const para = (text: string) => ({ descendants: (cb: any) => cb({ isTextblock: true, forEach: (f: any) => f({ isText: true, text, nodeSize: text.length }) }, 0) });
const words = { matchCase: false, wholeWord: true };
const any = { matchCase: false, wholeWord: false };

test('WRI4-P1-4: Whole words does not match "cafe" inside a decomposed "café"', () => {
  assert.equal(findAll(para('cafe\u0301 au lait'), 'cafe', words).length, 0);
});

test('WRI4-P1-4: Whole words does not match a word that a mark starts (a mark before the find counts as part of the word)', () => {
  // "e\u0301te" is a word "éte" typed decomposed; "te" is not a whole word in it.
  assert.equal(findAll(para('e\u0301te'), 'te', words).length, 0);
  // A mark on the word before does not reach past the space: "b" is still a whole word.
  assert.equal(findAll(para('x\u0301 b'), 'b', words).length, 1);
});

test('WRI4-P1-4: without Whole words, a find never ends between a letter and its accent', () => {
  assert.equal(findAll(para('cafe\u0301'), 'cafe', any).length, 0);
  // The whole decomposed word is found, with its accent.
  const hits = findAll(para('un cafe\u0301 noir'), 'cafe\u0301', any);
  assert.deepEqual(hits.map(h => [h.from, h.to]), [[4, 9]]);
});

test('WRI4-P1-4: ordinary whole-word finds are unchanged (a word, a word at a stop, a word inside a longer one)', () => {
  assert.equal(findAll(para('the cat, the category'), 'cat', words).length, 1);
  assert.equal(findAll(para('the cat, the category'), 'cat', any).length, 2);
  assert.equal(findAll(para('café au lait'), 'café', words).length, 1);
  assert.equal(findAll(para('cafe\u0301 au lait'), 'cafe\u0301', words).length, 1);
});
