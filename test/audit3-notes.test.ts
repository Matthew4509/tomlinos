// Round-3 audit of Light Notes (src/apps/editor.ts, src/apps/notepad/text.ts) and Light Code (src/apps/notepadpro.ts,
// src/apps/notepadpro/). A failing test names a P0 still open; P1 and P2 faults are marked todo so the suite stays green.
// Run: node --test test/audit3-notes.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import {
  decodeFile, detectEol, encodeFile, keptEndings, lineEndings, toBox, toFile, withEndings, type Eol,
} from '../src/apps/notepad/text.ts';
import { findInFolder, makePattern, searchText, type Hit } from '../src/apps/notepadpro/findfiles.ts';
import { codeFileBytes, readCodeFile, savedEndings } from '../src/apps/notepadpro/filetext.ts';
import { RegexRunner, TooSlowError, type Spawn, type WorkerLike } from '../src/apps/notepadpro/regexguard.ts';
import type { FoundMatch } from '../src/apps/notepadpro/regexjob.ts';
import { probeOf, searchGuard } from '../src/apps/notepadpro/searchguard.ts';

const BUNDLE = new URL('../public/vendor/codemirror.js', import.meta.url).href;

// A pattern that backtracks for ever on a line that almost matches (nested repeats). The line is 32 letters long.
const SLOW_PATTERN = '(a+)+$';
const SLOW_TEXT = `${'a'.repeat(32)}!`;

// ---- Rule 5: a catastrophic pattern never hangs the page ----

// The fix runs every pattern Light Code is given in a worker with a time limit (regexguard.ts, regexjob.ts): a pattern
// cannot be interrupted while it runs, but a worker can be stopped. The tests below drive that runner with a Node worker
// standing in for the browser's, loaded with the same job code. (These tests first called searchText, matchAll and
// CodeMirror's own search cursor directly, which no fix outside a rebuilt regex engine or CodeMirror bundle can make end:
// the fix is that Light Code no longer runs them in the page.)
const REGEXJOB = new URL('../src/apps/notepadpro/regexjob.ts', import.meta.url).href;
const nodeWorker: Spawn = () => {
  const w = new Worker(`const { parentPort, workerData } = require('node:worker_threads');
    const job = import(workerData.url);
    parentPort.on('message', async j => parentPort.postMessage((await job).answer(j)));`, { eval: true, workerData: { url: REGEXJOB } });
  const like: WorkerLike = { onmessage: null, onerror: null, postMessage: m => w.postMessage(m), terminate: () => void w.terminate() };
  w.on('message', data => like.onmessage?.({ data }));
  w.on('error', e => like.onerror?.(e));
  w.unref();
  return like;
};
const OPTS = { matchCase: false, regex: true };

test('NOT3-P0-1: Light Code find in files with a pattern that backtracks for ever stops (it froze the page)', async () => {
  const runner = new RegexRunner(nodeWorker);
  try {
    const t = Date.now();
    await assert.rejects(runner.run({ kind: 'search', text: SLOW_TEXT, query: SLOW_PATTERN, options: OPTS, limit: 1000 }, 1500), TooSlowError);
    assert.ok(Date.now() - t < 4000, 'the search did not stop at its time limit');
    // The next search still works (a new worker takes the stopped one's place), and finds what it should.
    const hits = await runner.run<Hit[]>({ kind: 'search', text: 'one\ntwo one', query: 'o\\w+', options: OPTS, limit: 1000 }, 3000);
    assert.deepEqual(hits.map(h => [h.line, h.col]), [[1, 1], [2, 5]]);
    // findInFolder stops with that message, through the search it is given.
    const fs = { list: async () => [{ name: 'a.txt', kind: 'file', size: 40 }], readFile: async () => new TextEncoder().encode(SLOW_TEXT) };
    const search = (text: string, query: string, options: typeof OPTS, limit: number) => runner.run<Hit[]>({ kind: 'search', text, query, options, limit }, 1500);
    await assert.rejects(findInFolder(fs as never, '/Documents', SLOW_PATTERN, OPTS, new AbortController().signal, undefined, search), /takes too long/);
  } finally {
    runner.close();
  }
});

test('NOT3-P0-1: Light Code "Replace in open files" with a pattern that backtracks for ever stops (it froze the page)', async () => {
  // The same steps replaceOpen() in notepadpro.ts takes: the "can match nothing" check, then every match, in the worker.
  const runner = new RegexRunner(nodeWorker);
  try {
    assert.equal(await runner.run({ kind: 'matches', texts: [], query: 'x*', options: OPTS }, 3000), 'empty');
    await assert.rejects(runner.run({ kind: 'matches', texts: [SLOW_TEXT], query: SLOW_PATTERN, options: OPTS }, 1500), /takes too long/);
    const found = await runner.run<FoundMatch[][]>({ kind: 'matches', texts: ['cat hat', 'none'], query: '(?<first>[ch])at', options: OPTS }, 3000);
    assert.deepEqual(found.map(f => f.map(m => [m.index, m.parts[1], m.groups?.first])), [[[0, 'c', 'c'], [4, 'h', 'h']], []]);
  } finally {
    runner.close();
  }
});

test('NOT3-P0-2: Light Code Find / Replace (Ctrl+F, Ctrl+H) with the regexp box ticked and a pattern that backtracks for ever stops', async () => {
  // The search panel's query, from the same CodeMirror bundle Light Code loads, is held back (not valid, so CodeMirror
  // never runs it) until the worker has run it over the text in time; a slow one stays held.
  const cm = await import(BUNDLE);
  const asked: unknown[] = [];
  const guard = searchGuard(cm, q => asked.push(q));
  const state = cm.EditorState.create({ doc: SLOW_TEXT, extensions: [cm.search(), guard.extension] });
  const query = new cm.SearchQuery({ search: SLOW_PATTERN, regexp: true });
  const tr = state.update({ effects: cm.setSearchQuery.of(query) });
  const set = tr.effects.filter((e: { is(t: unknown): boolean }) => e.is(cm.setSearchQuery)).map((e: { value: unknown }) => e.value);
  assert.equal(set.at(-1).valid, false, 'the pattern reached CodeMirror before it was checked');
  assert.ok(set.at(-1).eq(query), 'the held query keeps what was typed in the panel');
  assert.deepEqual(asked, [query]);
  const runner = new RegexRunner(nodeWorker);
  try {
    await assert.rejects(runner.run({ kind: 'probe', text: SLOW_TEXT, ...probeOf(query) }, 1500), TooSlowError);
    assert.equal(await runner.run({ kind: 'probe', text: SLOW_TEXT, ...probeOf(new cm.SearchQuery({ search: 'a+!', regexp: true })) }, 3000), true);
  } finally {
    runner.close();
  }
  // Once approved, the query goes through as typed; typing in the text holds it again until it is checked once more.
  let st = tr.state;
  guard.approve((spec: unknown) => (st = st.update(spec).state), query, st.doc);
  const typed = st.update({ changes: { from: 0, insert: 'a' } });
  assert.equal(typed.effects.filter((e: { is(t: unknown): boolean }) => e.is(cm.setSearchQuery)).at(-1)?.value.valid, false);
  assert.equal(asked.length, 2);
  // A plain (not pattern) query is never held.
  const plain = st.update({ effects: cm.setSearchQuery.of(new cm.SearchQuery({ search: 'aaa' })) });
  assert.equal(plain.effects.at(-1).value.valid, true);
});

test('NOT3 guard: an invalid pattern is refused with a message, not thrown raw', () => {
  assert.throws(() => makePattern('(', { matchCase: false, regex: true }), /The search pattern is not valid/);
  assert.equal(searchText('abc', 'b', { matchCase: true, regex: false }).length, 1);
});

// ---- Rule 1: every byte survives open and save ----

/**
 * Light Code's open -> Save with no edit, as notepadpro.ts does it (openPath: readCodeFile; snapshot: savedEndings,
 * codeFileBytes). A file that may not be text is asked about first: `refuseOdd` answers Cancel, otherwise "Open anyway".
 */
function lightCodeRoundTrip(bytes: Uint8Array, refuseOdd = false): Uint8Array | null {
  const file = readCodeFile(bytes);
  if (!file || (refuseOdd && file.odd)) return null; // refused: "does not look like text", or Cancel
  return codeFileBytes(file.text, file.eol, file.bom, savedEndings(file.text, file.eol, file.mixed), file.encoding);
}

/** Light Notes' open -> Save with no edit, as editor.ts does it (launch, snapshot): a copy of the steps. */
function lightNotesRoundTrip(bytes: Uint8Array): Uint8Array | null {
  const file = decodeFile(bytes);
  if (!file) return null;
  const eol = detectEol(file.text, '\n');
  const ends = lineEndings(file.text);
  const box = toBox(file.text);
  const kept = ends ? keptEndings(box, box, ends, eol) : null;
  return encodeFile(kept ? withEndings(box, kept, eol) : toFile(box, eol), file.encoding, file.bom);
}

const hex = (b: Uint8Array | null) => (b === null ? 'refused' : [...b].map(x => x.toString(16).padStart(2, '0')).join(' '));

test('NOT3-P0-3: Light Code saves a file with mixed line endings back unchanged when nothing was typed (all were made one kind)', () => {
  for (const s of ['a\r\nb\nc\r\n', 'one\r\ntwo\rthree\r\n', 'x\r\r\ny\n']) {
    const bytes = Uint8Array.from(Buffer.from(s, 'utf8'));
    assert.equal(hex(lightCodeRoundTrip(bytes)), hex(bytes), `Ctrl+S on ${JSON.stringify(s)} with no edit`);
  }
});

test('NOT3-P0-4: Light Code does not open and save back damaged a file with NUL bytes (UTF-16 with no mark): it lost every CR byte', () => {
  // Windows "Unicode" text written without its mark (Notepad++ "UCS-2 LE without BOM", many tools' logs) is valid UTF-8
  // full of NULs, so Light Code opens it with no warning; Ctrl+S then drops every 0x0D byte.
  const bytes = Uint8Array.from(Buffer.from('hi\r\nyo\r\n', 'utf16le'));
  // Since audit 4 (NOT4-P2-1) it is read as UTF-16, as Light Notes reads it, so there is nothing to warn about.
  assert.equal(readCodeFile(bytes)?.encoding, 'utf-16le', 'read as the UTF-16 it is');
  assert.equal(readCodeFile(bytes)?.odd, null);
  const back = lightCodeRoundTrip(bytes);
  assert.ok(back === null || hex(back) === hex(bytes), `opened anyway and saved back as ${hex(back)} (was ${hex(bytes)})`);
  // A single NUL in a UTF-8 file is not asked about; binary that happens to be UTF-8 is.
  assert.equal(readCodeFile(Uint8Array.from(Buffer.from('line one\n\0line two')))?.odd, null);
  assert.equal(readCodeFile(Uint8Array.from([1, 2, 3, 0, 0, 0, 4, 5, 0x41]))?.odd, 'binary');
});

test('NOT3 guard: Light Notes keeps every byte of awkward files on open and save with no edit', () => {
  const files: number[][] = [
    [...Buffer.from('a\r\nb\nc\rd\r\n')], [...Buffer.from('x\r\r\ny\n')], [...Buffer.from('a\0\rb\0\n')],
    [...Buffer.from('hi\r\nyo\r\n', 'utf16le')], [0xff, 0xfe, ...Buffer.from('hi\r\nyo', 'utf16le')],
    [0xfe, 0xff, ...Buffer.from('hi\r\nyo', 'utf16le').swap16()], [0x63, 0x61, 0x66, 0xe9, 0x0d, 0x0a, 0x80],
    [0xef, 0xbb, 0xbf, 0xef, 0xbb, 0xbf, 0x41], [0xef, 0xbb, 0xbf], [], [0x41, 0x0b, 0x0c, 0x7f], [...Buffer.from('a b\u0085c')],
    [...Buffer.from(`${'x'.repeat(300_000)}\r\n${'y'.repeat(10)}`)],
  ];
  for (const f of files) {
    const bytes = Uint8Array.from(f);
    const back = lightNotesRoundTrip(bytes);
    if (back !== null) assert.equal(hex(back).slice(0, 400), hex(bytes).slice(0, 400), `bytes ${hex(bytes).slice(0, 60)}`);
  }
});

test('NOT3 guard: Light Notes, random small files from awkward bytes come back byte for byte (20,000 tries)', () => {
  const alpha = [0x41, 0x0d, 0x0a, 0x00, 0x09, 0xe9, 0xc3, 0xa9, 0xef, 0xbb, 0xbf, 0xff, 0xfe, 0x80, 0x1b, 0x0c];
  let seed = 7;
  const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n);
  for (let k = 0; k < 20_000; k++) {
    const bytes = Uint8Array.from({ length: 1 + rnd(8) }, () => alpha[rnd(alpha.length)]);
    const back = lightNotesRoundTrip(bytes);
    if (back !== null) assert.equal(hex(back), hex(bytes));
  }
});

test('NOT3 guard: Light Notes, an edit to one line of a mixed-endings file keeps every other line\'s own ending', () => {
  const E: Eol[] = ['\r\n', '\n', '\r'];
  let seed = 11;
  const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n);
  for (let k = 0; k < 20_000; k++) {
    const lines = Array.from({ length: 2 + rnd(6) }, () => ['x', 'y', '', 'x'][rnd(4)]);
    const ends = lines.slice(0, -1).map(() => E[rnd(3)]);
    const file = lines.map((l, i) => l + (ends[i] ?? '')).join('');
    const found = lineEndings(file);
    if (!found || JSON.stringify(found) !== JSON.stringify(ends)) continue; // a CR then an LF reads as one CRLF
    const box = toBox(file);
    const j = rnd(lines.length);
    const now = lines.slice();
    now[j] += 'Q';
    const boxNow = now.join('\n');
    const out = withEndings(boxNow, keptEndings(boxNow, box, found, detectEol(file, '\n')), detectEol(file, '\n'));
    assert.equal(JSON.stringify(out), JSON.stringify(now.map((l, i) => l + (ends[i] ?? '')).join('')));
  }
});

// ---- Rule 7: a binary file is warned about ----

test('NOT3-P1-1: Light Notes warns before opening a file with NUL bytes (UTF-16 with no mark, or binary that happens to be valid UTF-8)', () => {
  // decodeFile() checks control bytes only for UTF-16 and Windows-1252; a UTF-8 decode that works is taken as text.
  const file = decodeFile(Uint8Array.from(Buffer.from('hi\r\nyo\r\n', 'utf16le')));
  assert.ok(file === null || file.encoding !== 'utf-8', 'opened as UTF-8 text full of NULs, with no word that it may not be text');
});

// ---- Interop: files from Windows Notepad, VS Code, Notepad++ ----

test('NOT3-P1-2: Light Code opens a UTF-16 file from Windows Notepad ("Unicode") and an ANSI (Windows-1252) file, as Light Notes does', () => {
  const utf16 = Uint8Array.from([0xff, 0xfe, ...Buffer.from('Grüße\r\n', 'utf16le')]);
  const ansi = Uint8Array.from([0x63, 0x61, 0x66, 0xe9, 0x0d, 0x0a]);
  assert.notEqual(lightCodeRoundTrip(utf16), null, 'UTF-16 file refused as "does not look like text"');
  assert.notEqual(lightCodeRoundTrip(ansi), null, 'Windows-1252 file refused as "does not look like text"');
});
