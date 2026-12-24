// Notepad's text sums: line endings kept, caret position, go to line, find (both ways, wrapping) and replace all.
// Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MAX_TEXT_BYTES, detectEol, fileBytes, fileSize, findNext, hasBom, lineCol, lineStart, replaceAll, toBox, toFile } from '../src/apps/notepad/text.ts';

test('a Windows file keeps its CRLF endings through the text box', () => {
  const file = 'one\r\ntwo\r\nthree';
  const eol = detectEol(file);
  assert.equal(eol, '\r\n');
  assert.equal(toFile(toBox(file), eol), file);
  assert.equal(detectEol('a\nb\nc\r\nd'), '\n');
  assert.equal(detectEol('no endings', '\n'), '\n');
});

test('line and column, and where a line starts', () => {
  const t = 'ab\ncde\nf';
  assert.deepEqual(lineCol(t, 0), { line: 1, col: 1 });
  assert.deepEqual(lineCol(t, 5), { line: 2, col: 3 });
  assert.equal(lineStart(t, 1), 0);
  assert.equal(lineStart(t, 3), 7);
  assert.equal(lineStart(t, 99), 7);
});

test('find goes forward and back, skips the current match, and wraps round', () => {
  const t = 'cat Cat cat';
  assert.deepEqual(findNext(t, 'cat', 0, { matchCase: true }), { start: 0, end: 3, wrapped: false });
  assert.deepEqual(findNext(t, 'cat', 3, { matchCase: true }), { start: 8, end: 11, wrapped: false });
  assert.deepEqual(findNext(t, 'cat', 11, { matchCase: true }), { start: 0, end: 3, wrapped: true });
  assert.deepEqual(findNext(t, 'cat', 3, { matchCase: false }), { start: 4, end: 7, wrapped: false });
  assert.deepEqual(findNext(t, 'cat', 11, { matchCase: true, backwards: true }), { start: 8, end: 11, wrapped: false });
  assert.deepEqual(findNext(t, 'cat', 8, { matchCase: true, backwards: true }), { start: 0, end: 3, wrapped: false });
  assert.deepEqual(findNext(t, 'cat', 0, { matchCase: true, backwards: true }), { start: 8, end: 11, wrapped: true });
  assert.equal(findNext(t, 'dog', 0, { matchCase: true }), null);
});

test('replace all treats the search as plain text and counts', () => {
  assert.deepEqual(replaceAll('a.b a.b axb', 'a.b', '$1', true), { text: '$1 $1 axb', count: 2 });
  assert.deepEqual(replaceAll('Cat cat', 'cat', 'dog', false), { text: 'dog dog', count: 2 });
});

test('the invisible mark (a BOM) at the start of a UTF-8 file is noticed and put back on saving, and never added', () => {
  const marked = Uint8Array.from([0xef, 0xbb, 0xbf, 0x68, 0x69]);
  assert.equal(hasBom(marked), true);
  assert.equal(hasBom(Uint8Array.from([0x68, 0x69])), false);
  assert.deepEqual(fileBytes('hi', '\n', true), marked);
  assert.deepEqual(fileBytes('a\nb', '\r\n', false), new TextEncoder().encode('a\r\nb'));
});

test('N-P1-2: the quick size count agrees with the saved bytes (no full encode a key)', () => {
  const samples = ['', 'plain', 'a\nb\nc', 'café', '€ and 😀 and 中文', 'lone \ud800 half', 'end half \udc00', '😀'.repeat(3) + '\n'];
  for (const text of samples) for (const eol of ['\n', '\r\n', '\r'] as const) for (const bom of [false, true]) {
    assert.equal(fileSize(text, eol, bom), fileBytes(text, eol, bom).length, JSON.stringify({ text, eol, bom }));
  }
});

test('Light Notes and Light Code share one size limit, kept here, so neither saves a file the other refuses to open', () => {
  assert.equal(MAX_TEXT_BYTES, 5 * 1024 * 1024);
  for (const app of ['editor.ts', 'notepadpro.ts']) {
    const source = readFileSync(new URL(`../src/apps/${app}`, import.meta.url), 'utf8');
    assert.ok(!/1024 \* 1024/.test(source), `${app} has no size limit of its own`);
    assert.ok(!/class GoneError|const EOL_SHORT/.test(source), `${app} has no copy of GoneError or EOL_SHORT`);
  }
});
