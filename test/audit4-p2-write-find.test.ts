// Write's Find, smaller faults from the fourth audit: a word is found however its accents were typed (é as one letter
// or as e and a separate mark), a Greek word with a final sigma is found in capitals, and letter case is folded the
// same way whatever language the browser is set to (a Turkish browser still finds "FILE" for "file"). Places found
// are places in the document, so a Replace takes out exactly the word.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findAll } from '../src/apps/write/find.ts';

/** The smallest document findAll walks: one paragraph of text. */
const para = (text: string) => ({ descendants: (cb: any) => cb({ isTextblock: true, forEach: (f: any) => f({ isText: true, text, nodeSize: text.length }) }, 0) });
const any = { matchCase: false, wholeWord: false };
const words = { matchCase: false, wholeWord: true };
const exact = { matchCase: true, wholeWord: false };
const spans = (text: string, q: string, o = any) => findAll(para(text), q, o).map(h => text.slice(h.from - 1, h.to - 1));

test('WRI4-P2-1: "café" typed as one letter finds it typed with a separate accent, and the other way round', () => {
  assert.deepEqual(spans('un cafe\u0301 noir', 'café'), ['cafe\u0301']);
  assert.deepEqual(spans('un café noir', 'cafe\u0301'), ['café']);
  assert.deepEqual(spans('un cafe\u0301 noir', 'CAFÉ'), ['cafe\u0301'], 'any case');
  assert.deepEqual(spans('un cafe\u0301 noir', 'café', exact), ['cafe\u0301'], 'match case');
  assert.deepEqual(spans('cafe\u0301 au lait, café', 'café', words), ['cafe\u0301', 'café'], 'whole words');
});

test('WRI4-P2-1: places after a word typed with separate accents are still right', () => {
  const text = 'e\u0301te\u0301 et e\u0301te\u0301 fin';
  assert.deepEqual(findAll(para(text), 'fin', any).map(h => [h.from, h.to]), [[text.indexOf('fin') + 1, text.indexOf('fin') + 4]]);
  assert.deepEqual(spans(text, 'été'), ['e\u0301te\u0301', 'e\u0301te\u0301']);
});

test('WRI4-P2-1: no find ends between a letter and its accent, however either was typed', () => {
  assert.deepEqual(spans('un cafe\u0301', 'cafe'), []);
  assert.deepEqual(spans('un café', 'cafe'), []);
  // A letter and mark with no one-letter form (x and an acute) is still one letter to Find.
  assert.deepEqual(spans('x\u0301y', 'x'), []);
  assert.deepEqual(spans('x\u0301y', 'x\u0301'), ['x\u0301']);
});

test('WRI4-P2-1: a Greek word with a final sigma is found in capitals, and the capitals in small letters', () => {
  assert.deepEqual(spans('ΟΔΟΣ ΚΑΙ ΟΔΟΣ', 'οδος'), ['ΟΔΟΣ', 'ΟΔΟΣ']);
  assert.deepEqual(spans('η οδος', 'ΟΔΟΣ'), ['οδος']);
  assert.deepEqual(spans('η οδοσ', 'οδος', exact), [], 'match case keeps the two forms apart');
});

test('WRI4-P2-1: letter case is folded the same whatever language the browser is set to', () => {
  const own = String.prototype.toLocaleLowerCase;
  // A browser set to Turkish: I becomes dotless ı in its own language's small letters.
  String.prototype.toLocaleLowerCase = function (this: string) { return own.call(this, 'tr'); };
  try {
    assert.deepEqual(spans('OPEN FILE', 'file'), ['FILE']);
  } finally {
    String.prototype.toLocaleLowerCase = own;
  }
});

test('WRI4-P2-1: a capital whose small form is two letters (İ) still finds its word, at the right place', () => {
  assert.deepEqual(spans('İstanbul is far', 'istanbul'), ['İstanbul']);
  assert.deepEqual(spans('İstanbul is far', 'is', words), ['is']);
});

test('WRI4-P2-1: plain text finds are unchanged', () => {
  assert.deepEqual(spans('The cat, the category', 'the'), ['The', 'the']);
  assert.deepEqual(spans('The cat, the category', 'the', exact), ['the']);
  assert.deepEqual(spans('aaaa', 'aa'), ['aa', 'aa']);
});
