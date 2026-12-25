// Spreadsheet and Photo Editor P1 faults (no browser).
// - A spreadsheet bigger than the spreadsheet opens is not saved: it would make a file that then refuses to open.
// - Photo Editor's Text tool opens its words box after the press has ended, so the press does not move the keyboard
//   back to the picture and typed keys and Escape go to the box. The browser half is test/browser-p1-quick-photo.mjs.
// Run: node --test test/p1-quick-sheet-photo.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MAX_FILE_BYTES, tooBigToSave } from '../src/apps/sheet/workbook.ts';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('sheet: a file the size the spreadsheet opens can be saved; one byte more is refused in plain words', () => {
  assert.equal(tooBigToSave(1000), null);
  assert.equal(tooBigToSave(MAX_FILE_BYTES), null);
  const why = tooBigToSave(MAX_FILE_BYTES + 1);
  assert.ok(why, 'a file over the open limit must be refused');
  assert.match(why!, /20 MB/);
  assert.match(why!, /not saved/);
});

test('sheet: Save and Save as check the bytes before writing them (createDocWindow check)', () => {
  const src = read('src/apps/sheet.ts');
  const start = src.indexOf('createDocWindow<');
  assert.ok(start > 0, 'the workbook file window is there');
  const options = src.slice(start, src.indexOf('pickTarget:', start));
  assert.match(options, /check: async snap =>[^\n]*refusedAsTooBig\(snap\.bytes\.length\)/, 'the save is checked against the open limit');
});

test('sheet: a CSV saved through Save as is checked against the same limit', () => {
  const src = read('src/apps/sheet.ts');
  const csv = src.slice(src.indexOf("if (/\\.csv$/i.test(to))"), src.indexOf("writeAs = /\\.xlsx$/i.test(to) ? 'xlsx' : 'sheet';\n        return { path: to, replace };"));
  assert.match(csv, /refusedAsTooBig\(/, 'the CSV copy is checked before it is written');
});

test('photo editor: the Text tool opens its box after the press, not inside the pointerdown handler', () => {
  const src = read('src/apps/photoedit.ts');
  // The Text tool's entry in the table of what each tool does with the pointer (TOOL_ACTS).
  const start = src.indexOf('\n    text: {');
  assert.ok(start > 0, 'the Text tool entry is there');
  const entry = src.slice(start, src.indexOf('\n    },', start));
  assert.doesNotMatch(entry, /^\s*(return )?(void )?textAt\(p\)/m, 'textAt is called straight from the press: the press then moves the keyboard to the picture');
  assert.match(entry, /setTimeout\(\(\) => void textAt\(p\), 0\)/);
});
