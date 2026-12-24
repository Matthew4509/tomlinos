// Write reads an RTF file's named symbols (curly quotes, dashes, bullets, special spaces) as the characters they stand
// for: they were dropped without a word, so "pages 3-5" became "pages 35", and Save wrote that into the new file.
// Run: node --test test/review-write-rtf.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { plainText, readListMark } from '../src/apps/write/model.ts';
import { readRtf } from '../src/apps/write/rtf.ts';

const enc = new TextEncoder();
const rtfText = (body: string) => {
  const read = readRtf(enc.encode(`{\\rtf1\\ansi\\ansicpg1252\\deff0{\\fonttbl{\\f0 Calibri;}}\\pard ${body}\\par}`));
  return { text: plainText(read.doc), dropped: read.dropped };
};

test('an RTF file\'s named symbols are read as the characters they stand for, not dropped', () => {
  const r = rtfText('It\\rquote s \\ldblquote fine\\rdblquote  \\emdash  pages 3\\endash 5 \\bullet  done \\lquote x\\rquote');
  assert.equal(r.text, 'It\u2019s \u201cfine\u201d \u2014 pages 3\u20135 \u2022 done \u2018x\u2019');
  assert.deepEqual(r.dropped, []);
  assert.equal(rtfText('a\\emspace b\\enspace c\\qmspace d').text, 'a\u2003b\u2002c\u2005d');
  // A space after a symbol word ends the word and is not part of the text, as for every control word.
  assert.equal(rtfText('3\\endash 5').text, '3\u20135');
  // Inside a group that is skipped (an ignorable destination), nothing is added.
  assert.equal(rtfText('a{\\*\\unknown \\emdash }b').text, 'ab');
});

test('an RTF file\'s lettered and Roman lists keep how they count and what goes round the number', () => {
  const list = (marks: string[]) => readRtf(enc.encode(`{\\rtf1\\ansi\\deff0{\\fonttbl{\\f0 Calibri;}}${marks.map(m => `\\pard{\\pntext\\f0 ${m}\\tab}{\\*\\pn\\pnlvlbody}\\fi-360\\li720 Item\\par`).join('')}}`)).doc.content![0];
  assert.deepEqual(list(['a)', 'b)']).attrs, { order: 1, kind: 'lowerLetter', shape: 'paren' });
  assert.equal(list(['a)', 'b)']).content!.length, 2);
  assert.deepEqual(list(['(iv)', '(v)']).attrs, { order: 4, kind: 'lowerRoman', shape: 'both' });
  assert.deepEqual(list(['C.', 'D.']).attrs, { order: 3, kind: 'upperLetter' });
  assert.deepEqual(list(['I.', 'II.']).attrs, { order: 1, kind: 'upperRoman' });
  assert.deepEqual(list(['3.', '4.']).attrs, { order: 3 });
});

test('a list mark is read as its kind, shape and number', () => {
  assert.deepEqual(readListMark('b)'), { kind: 'lowerLetter', shape: 'paren', order: 2 });
  assert.deepEqual(readListMark('xii.'), { kind: 'lowerRoman', shape: 'dot', order: 12 });
  assert.deepEqual(readListMark('c.'), { kind: 'lowerLetter', shape: 'dot', order: 3 }, 'one letter is a letter (c is not 100)');
  assert.deepEqual(readListMark('i.'), { kind: 'lowerRoman', shape: 'dot', order: 1 });
  assert.deepEqual(readListMark('aa.'), { kind: 'lowerLetter', shape: 'dot', order: 27 });
  assert.deepEqual(readListMark('(12)'), { kind: 'decimal', shape: 'both', order: 12 });
  assert.equal(readListMark('Ab.'), null);
  assert.equal(readListMark('•'), null);
});
