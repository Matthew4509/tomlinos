// Write reads an RTF file's named symbols (curly quotes, dashes, bullets, special spaces) as the characters they stand
// for: they were dropped without a word, so "pages 3-5" became "pages 35", and Save wrote that into the new file.
// Run: node --test test/review-write-rtf.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { plainText } from '../src/apps/write/model.ts';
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
