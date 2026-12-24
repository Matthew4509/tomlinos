// Saving that keeps work: Save in the Close prompt (Spreadsheet, CAD Draft, Photo Editor, Calculator), saves over an
// app's own open limit refused before writing (Photo Editor, Light Code, RISC-V Studio), a half-made Calculator sum
// counted as unsaved, recovery copies (a recovered Write document, the cell still being typed, failures said once),
// Photo Editor's layers taken all at once when a save starts, and the encoding a file is written in (Light Notes,
// Light Code). No browser needed. Run: node --test test/p2a-y-saves.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRecovery, type RecoveryOptions } from '../src/shell/recovery.ts';
import type { Shell } from '../src/shell/types.ts';
import { codeFileBytes, writtenEncoding } from '../src/apps/notepadpro/filetext.ts';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
/** The text of a function (or block) from its first line to the next line that starts at the same indent with "}". */
function block(src: string, start: string): string {
  const at = src.indexOf(start);
  assert.ok(at >= 0, `${start} is there`);
  const lineStart = src.lastIndexOf('\n', at) + 1;
  const indent = /^\s*/.exec(src.slice(lineStart))![0];
  const end = src.indexOf(`\n${indent}}`, at);
  return src.slice(at, end < 0 ? undefined : end);
}

// ---- Save in the Close prompt ----

for (const [name, file] of [['Spreadsheet', 'src/apps/sheet.ts'], ['CAD Draft', 'src/apps/cad.ts'], ['Photo Editor', 'src/apps/photoedit.ts'], ['Calculator', 'src/apps/calculator.ts']]) {
  test(`${name}: the Close prompt offers Save (the app gives the window its save)`, () => {
    assert.match(read(file), /app\.onSave\?\.\(/, `${name} registers no save, so closing with changes has only Close without saving`);
  });
}

// ---- Saves over the open limit ----

test('Photo Editor: a file bigger than it opens is not written (checked before writing)', () => {
  // The document window's check hook runs on the snapshot before anything is written (docwindow.test.ts).
  const src = read('src/apps/photoedit.ts');
  const opts = src.slice(src.indexOf('const file = createDocWindow<PictureSnapshot>('));
  const check = opts.slice(opts.indexOf('async check(snap)'), opts.indexOf('saved(snap)'));
  assert.match(check, /if \(snap\.bytes\.length <= MAX_FILE\) return true;/, 'the encoded file is not checked against the 60 MiB open limit');
  assert.match(check, /return false;/);
});

test('Light Code: Save and Save as check the size against what it opens', () => {
  const src = read('src/apps/notepadpro.ts');
  const opts = src.slice(src.indexOf('d.file = createDocWindow('), src.indexOf('pickTarget:', src.indexOf('d.file = createDocWindow(')));
  assert.match(opts, /check: async snap =>/, 'no size check: a file Light Code will not open again can be saved');
  assert.match(src, /MAX_BYTES\)/);
});

test('RISC-V Studio: Save and Save as check the size against what it opens', () => {
  const src = read('src/apps/riscv.ts');
  const opts = src.slice(src.indexOf('this.file = createDocWindow'), src.indexOf('pickTarget', src.indexOf('this.file = createDocWindow')));
  assert.match(opts, /check: async snap =>[\s\S]*MAX_SOURCE_BYTES/, 'no size check: a program the Studio will not open again can be saved');
});

// ---- Calculator: a half-made sum ----

test('Calculator: a sum being made counts as unsaved, and Save says to finish or stop it first', () => {
  const src = read('src/apps/calculator.ts');
  const dirty = /const dirty = \(\) => [^\n]*/.exec(src)![0];
  assert.match(dirty, /building/, 'a half-made sum is not counted: Close gives no warning and the sum is lost');
  const opts = src.slice(src.indexOf('const file = createDocWindow('), src.indexOf('pickTarget:', src.indexOf('const file = createDocWindow(')));
  assert.match(opts, /prepare: async \(\) =>[\s\S]*building/, 'Save writes the file without the sum and marks it saved');
});

// ---- Recovery copies ----

test('Write: a recovered document is unsaved until it is saved, even when only its page setup differs', () => {
  const src = read('src/apps/write.ts');
  const line = /let savedPage = [^\n]*/.exec(src)![0];
  assert.match(line, /recovered/, 'a recovered copy with only new margins counts as clean, and its copy is dropped');
});

test('Spreadsheet: the recovery copy takes in the cell still being typed', () => {
  const src = read('src/apps/sheet.ts');
  const opts = src.slice(src.indexOf("appId: 'sheet'"), src.indexOf('note: () =>', src.indexOf("appId: 'sheet'")));
  assert.match(opts, /snapshot: \(\) => [^\n]*(pending|typed)/i, 'the copy is the workbook only: the cell being typed is left out');
  assert.match(opts, /token: \(\) => [^\n]*(pending|typed)/i, 'typing in the cell does not count as a change to keep');
});

function failingShell() {
  const toasts: string[] = [];
  const shell = {
    fs: {
      ensureFolder: async () => {},
      writeText: async () => {
        throw new Error('disk full');
      },
      writeFile: async () => {
        throw new Error('disk full');
      },
      remove: async () => {},
    },
    toast: (text: string) => void toasts.push(text),
  } as unknown as Shell;
  return { shell, toasts };
}

const options = (state: { version: number }): RecoveryOptions => ({
  appId: 'sheet', folder: '/System/sheet-recovery', ext: '.sheet',
  appName: 'The spreadsheet', one: 'spreadsheet', many: 'spreadsheets',
  unsaved: () => true,
  token: () => state.version,
  snapshot: () => `{"v":${state.version}}`,
  note: () => ({ label: 'Budget', path: null }),
});

test('recovery: copies that keep failing are said once, in a toast that does not stop the work', async t => {
  const { shell, toasts } = failingShell();
  const state = { version: 1 };
  const life = new AbortController();
  const r = createRecovery(shell, life.signal, options(state));
  // (The window's two-minute timer stops when it closes, so the test ends even when a check fails.)
  t.after(() => life.abort());
  await r.keep();
  assert.equal(toasts.length, 0, 'one failure may pass (tried again in two minutes)');
  state.version++;
  await r.keep();
  assert.equal(toasts.length, 1, 'repeated failures are never said');
  assert.match(toasts[0], /recovery cop/i);
  for (let i = 0; i < 5; i++) {
    state.version++;
    await r.keep();
  }
  assert.equal(toasts.length, 1, 'said once, not at every try');
  life.abort();
});

test('recovery: an app asked before it has finished starting is not a failure to say', async t => {
  const { shell, toasts } = failingShell();
  const life = new AbortController();
  const r = createRecovery(shell, life.signal, { ...options({ version: 1 }), unsaved: () => { throw new Error('not ready'); } });
  t.after(() => life.abort());
  for (let i = 0; i < 4; i++) await r.keep();
  assert.equal(toasts.length, 0);
  life.abort();
});

// ---- Photo Editor: one picture per save ----

test('Photo Editor: an .ora save takes every layer before its first wait, so an edit meanwhile cannot mix two pictures', () => {
  const enc = block(read('src/apps/photoedit.ts'), 'async function encode(');
  const ora = enc.slice(enc.indexOf("if (type === 'image/openraster')"), enc.indexOf('let source = doc.flatten()'));
  const firstAwait = ora.indexOf('await ');
  assert.ok(firstAwait > 0);
  const before = ora.slice(0, firstAwait);
  assert.match(before, /doc\.flatten\(\)/, 'the merged picture is drawn after the layers were waited on');
  assert.match(before, /toPng\(doc\.maskedCanvas\(l\)\)/, 'each layer is read after a wait');
  assert.doesNotMatch(ora.slice(firstAwait), /\bdoc\./, 'the picture is read again after a wait: New, Open or an edit meanwhile lands in the file');
});

// ---- Encodings ----

test('Light Notes: agreeing to UTF-8 changes nothing until the save is written', () => {
  const src = read('src/apps/editor.ts');
  const fits = block(src, 'async function encodingFits(');
  assert.doesNotMatch(fits, /encoding = 'utf-8'/, 'the encoding is switched when the question is answered, even if the save is then cancelled');
  const marked = src.slice(src.indexOf('const markSaved'), src.indexOf('};', src.indexOf('const markSaved')));
  assert.match(marked, /encoding = snap\.encoding/, 'the encoding written is not recorded once saved');
});

test('Light Code: the encoding a save writes is the one recorded, and a Western file that needs UTF-8 asks first', () => {
  assert.equal(writtenEncoding('plain café', 'windows-1252'), 'windows-1252');
  assert.equal(writtenEncoding('Łódź', 'windows-1252'), 'utf-8');
  assert.equal(writtenEncoding('Łódź', 'utf-8'), 'utf-8');
  assert.equal(writtenEncoding('abc', 'utf-16le'), 'utf-16le');
  // The bytes are the encoding said: UTF-8 for a letter Windows-1252 cannot hold.
  assert.deepEqual([...codeFileBytes('Ł', '\n', false, null, 'windows-1252')], [0xc5, 0x81]);
  const src = read('src/apps/notepadpro.ts');
  const snap = block(src, 'const snapshot = (d: Doc)');
  assert.match(snap, /writtenEncoding\(/, 'the snapshot does not say which encoding it wrote');
  const marked = block(src, 'function markSaved(');
  assert.match(marked, /d\.encoding = snap\.encoding/, 'the tab keeps its old encoding after a save written as UTF-8');
  const opts = src.slice(src.indexOf('d.file = createDocWindow('), src.indexOf('pickTarget:', src.indexOf('d.file = createDocWindow(')));
  assert.match(opts, /prepare: [^\n]*utf8Ok\(d\)/, 'a Western file is turned into UTF-8 without asking');
});
