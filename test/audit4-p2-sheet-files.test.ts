// Spreadsheet files, smaller faults from the fourth audit: a .sheet whose sheet names this spreadsheet would refuse
// is mended on opening (so the .xlsx it saves is one Excel opens), a file of too many sheets says so, a cut-short
// .sheet is called damaged and a held file at a save is said as a save.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sheetFileProblem, Workbook } from '../src/apps/sheet/workbook.ts';
import { saveXlsx } from '../src/apps/sheet/xlsx.ts';
import { readZip } from '../src/apps/archive/read.ts';

const root = join(import.meta.dirname, '..');
const file = (names: string[]) => ({ format: 'tomlinos-sheet', version: 1, sheets: names.map(name => ({ name, cells: [[0, 0, 1, null, 0]] })) });

test('SHE4-P2-4: sheet names a rename would refuse are mended on opening, each one different', () => {
  const wb = new Workbook();
  wb.load(file(['', 'a/b*?[]', '  ', 'Fine', 'a_b___', 'x:y']));
  const names = wb.sheets.map(s => s.name);
  for (const [i, n] of names.entries()) assert.equal(wb.sheetNameProblem(n, i), null, `"${n}" is still a name a rename refuses`);
  assert.equal(names[3], 'Fine', 'a good name is kept');
  assert.equal(names[5], 'x_y');
  assert.equal(new Set(names.map(n => n.toLowerCase())).size, names.length);
});

test('SHE4-P2-4: the .xlsx saved from such a file holds only names Excel takes', async () => {
  const wb = new Workbook();
  wb.load(file(['', 'a/b*?[]']));
  const bytes = await saveXlsx(wb);
  let xml = '';
  for (const e of readZip(bytes)) if (e.parts.join('/') === 'xl/workbook.xml') xml = new TextDecoder().decode(await e.read());
  const names = [...xml.matchAll(/<sheet [^>]*name="([^"]*)"/g)].map(m => m[1]);
  assert.equal(names.length, 2);
  for (const n of names) assert.ok(n.trim() && !/[\\/?*[\]:]/.test(n), `workbook.xml names a sheet "${n}"`);
});

test('SHE4-P2-5: a file of more sheets than a workbook holds says so, not "no sheets"', () => {
  const wb = new Workbook();
  assert.throws(() => wb.load(file(Array.from({ length: 51 }, (_, i) => `S${i}`))), (e: Error) => /more than 50 sheets/.test(e.message) && !/no sheets/.test(e.message));
  assert.throws(() => wb.load({ format: 'tomlinos-sheet', version: 1, sheets: [] }), /no sheets/);
});

test('SHE4-P2-6: a saved spreadsheet cut short is called damaged or cut short; other text is still "not a saved spreadsheet"', () => {
  const whole = new Workbook().serialize();
  const half = whole.slice(0, Math.floor(whole.length / 2));
  assert.match(sheetFileProblem(half), /damaged or cut short/);
  assert.match(sheetFileProblem('hello, world'), /not a saved spreadsheet/);
  assert.match(sheetFileProblem('{"a":'), /not a saved spreadsheet/, 'a cut-short file of another kind is not called a damaged spreadsheet');
});

test('SHE4-P2-6: a file held by another program at a save is said as a save, a read as a read', () => {
  const src = readFileSync(join(root, 'server/api/store.php'), 'utf8');
  const caught = /catch \(StoreUnreadable \$busy\) \{([\s\S]*?)\n\}/.exec(src)?.[1] ?? '';
  assert.ok(caught, 'the held-file answer is found');
  assert.match(caught, /could not save your changes just now/);
  assert.match(caught, /could not read your files just now/);
  assert.match(caught, /\$method === 'POST'/, 'the words are chosen by whether the request was a save');
});
