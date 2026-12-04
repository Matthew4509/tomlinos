// Audit round 3 of the media unit (PDF Viewer, Reader, Office Printer, Player), without a browser. The browser half is
// test/browser-audit3-media.mjs. Tests named MED3-P0-n fail now and pass once fixed; { todo: 'P1' } tests are P1
// findings, kept so the suite stays green.
// Crafted PDFs that freeze or overload the page are each opened and drawn in a child process with a time limit and a
// memory limit, so a hang or a crash shows as a failed test instead of stopping this file. The child uses the real
// reader and renderer (src/apps/pdf/) with a stand-in canvas that only counts what is drawn.
// Run: node --test test/audit3-media.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const OBJECTS = new URL('../src/apps/pdf/objects.ts', import.meta.url).href;
const RENDER = new URL('../src/apps/pdf/render.ts', import.meta.url).href;

/** The child: reads a PDF from stdin, opens it, draws page 1 with a counting canvas, prints one JSON line. */
const CHILD = `
const { PdfDocument } = await import(${JSON.stringify(OBJECTS)});
const { renderPage } = await import(${JSON.stringify(RENDER)});
class Ctx {
  lineWidth = 1; fillStyle = ''; strokeStyle = ''; globalAlpha = 1; font = ''; lineCap = ''; lineJoin = ''; miterLimit = 1; lineDashOffset = 0;
  save() {} restore() {} transform() {} scale() {} fill() {} stroke() {} getTransform() { return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }; }
  fillText() {} strokeText() {} measureText(t) { return { width: 55 * t.length }; } putImageData() {} drawImage() {}
  fillRect() {} rect() {} clip() {} beginPath() {} closePath() {} moveTo() {} lineTo() {} bezierCurveTo() {} setLineDash() {}
}
class Canvas { ctx = new Ctx(); width = 1; height = 1; getContext() { return this.ctx; } }
globalThis.document = { createElement: () => new Canvas() };
globalThis.ImageData = class { constructor(w, h) { this.width = w; this.height = h; this.data = new Uint8ClampedArray(w * h * 4); } };
const chunks = [];
for await (const c of process.stdin) chunks.push(c);
const bytes = new Uint8Array(Buffer.concat(chunks));
const t0 = Date.now();
let out;
try {
  const doc = await PdfDocument.open(bytes);
  const opened = Date.now() - t0;
  const r = await renderPage(doc, doc.pages[0], new Canvas(), 1, () => true);
  out = { ok: true, opened, drawn: Date.now() - t0 - opened, note: r.note };
} catch (e) {
  out = { ok: false, ms: Date.now() - t0, error: String(e && e.message), kind: e && e.constructor && e.constructor.name };
}
try {
  out.rssMb = Math.round(process.memoryUsage().rss / 1e6);
} catch {
  /* nothing */
}
console.log('RESULT ' + JSON.stringify(out));
`;

interface ChildResult { finished: boolean; ms: number; result: Record<string, unknown> | null; crashed: boolean; tail: string }

/** Opens and draws `bytes` in a child node with `limitMs` and `heapMb`. finished = it printed a result in time. */
function openInChild(bytes: Uint8Array, limitMs: number, heapMb = 1024): ChildResult {
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [`--max-old-space-size=${heapMb}`, '--no-warnings', '--input-type=module', '-e', CHILD], {
    input: Buffer.from(bytes), timeout: limitMs, maxBuffer: 1 << 24, encoding: 'utf8',
  });
  const ms = Date.now() - t0;
  const line = (r.stdout ?? '').split('\n').find(l => l.startsWith('RESULT '));
  const result = line ? JSON.parse(line.slice(7)) : null;
  const err = String(r.stderr ?? '');
  return { finished: !!result, ms, result, crashed: /heap out of memory|Allocation failed|FATAL/i.test(err), tail: err.split('\n').filter(Boolean).slice(-2).join(' | ').slice(0, 300) };
}

const enc = (s: string) => Buffer.from(s, 'latin1');
const flate = (s: Uint8Array | string) => new Uint8Array(deflateSync(typeof s === 'string' ? enc(s) : s, { level: 9 }));
function pdf(objects: Record<number, string | [string, Uint8Array]>): Uint8Array {
  const parts: Buffer[] = [enc('%PDF-1.4\n')];
  for (const [id, body] of Object.entries(objects)) {
    if (typeof body === 'string') parts.push(enc(`${id} 0 obj\n${body}\nendobj\n`));
    else parts.push(enc(`${id} 0 obj\n${body[0].replace('LEN', String(body[1].length))}\nstream\n`), Buffer.from(body[1]), enc('\nendstream\nendobj\n'));
  }
  parts.push(enc('trailer\n<< /Root 1 0 R >>\n%%EOF\n'));
  return new Uint8Array(Buffer.concat(parts));
}
/** One 100 x 100 page: `contents` is what /Contents names, `res` its resources, `extra` the other objects. */
const onePage = (contents: string, res: string, extra: Record<number, string | [string, Uint8Array]>) => pdf({
  1: '<< /Type /Catalog /Pages 2 0 R >>',
  2: '<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 100 100] >>',
  3: `<< /Type /Page /Parent 2 0 R /Contents ${contents} /Resources ${res} >>`,
  ...extra,
});
const FONT = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
/** What a passing run looks like: done well inside the limit, refused or drawn (with a note) either way. */
function assertQuick(r: ChildResult, budgetMs: number, what: string): void {
  assert.ok(!r.crashed, `${what}: the page ran out of memory and crashed (${r.tail})`);
  assert.ok(r.finished, `${what}: still busy after ${r.ms} ms, so the tab would be frozen (${r.tail})`);
  assert.ok(r.ms < budgetMs, `${what}: took ${r.ms} ms with the page frozen throughout (allowed ${budgetMs} ms)`);
}

// ---- P0: crafted PDFs that freeze or crash the tab -------------------------------------------------------------------

test('MED3-P0-1: a small PDF of many object headers each followed by an unclosed string opens (or is refused) quickly, not after minutes', () => {
  // 8,000 copies of "N 0 obj (" (80 KB). Each object is read from its header to the end of the file, and the next header
  // is searched for from just after the previous one, so the work grows with the square of the file size: 80 KB takes
  // some 13 s, 200 KB some 80 s, 1 MB half an hour, all in one synchronous loop.
  const file = new Uint8Array(Buffer.concat([enc('%PDF-1.4\n'), enc('1 0 obj (\n'.repeat(8000))]));
  assertQuick(openInChild(file, 30000), 3000, 'unclosed strings');
});

test('MED3-P0-2: a colour-table picture that claims millions of colours is drawn (or skipped) quickly', () => {
  // A 1 x 1 picture whose Indexed table claims 3,000,000 entries and gives none: the table is built entry by entry.
  const file = onePage('4 0 R', '<< /XObject << /Im1 5 0 R >> >>', {
    4: ['<< /Length LEN >>', enc('q 100 0 0 100 0 0 cm /Im1 Do Q')],
    5: ['<< /Subtype /Image /Width 1 /Height 1 /BitsPerComponent 8 /ColorSpace [/Indexed /DeviceRGB 3000000 <>] /Length LEN >>', Uint8Array.of(0)],
  });
  assertQuick(openInChild(file, 30000), 2000, 'a 3,000,000-colour table');
});

test('MED3-P0-3: one picture drawn many times on a page is not unpacked again each time, and the page stops at its time limit', () => {
  // A 2000 x 2000 picture (12 KB packed) drawn 40 times: every Do rebuilds the whole picture, and the page's 10 s limit
  // is only looked at every 500 operations, so 500 draws would hold the page for minutes.
  const w = 2000;
  const file = onePage('4 0 R', '<< /XObject << /Im1 5 0 R >> >>', {
    4: ['<< /Length LEN >>', enc('q 100 0 0 100 0 0 cm /Im1 Do Q\n'.repeat(40))],
    5: [`<< /Subtype /Image /Width ${w} /Height ${w} /BitsPerComponent 8 /ColorSpace /DeviceRGB /Filter /FlateDecode /Length LEN >>`, flate(new Uint8Array(w * w * 3))],
  });
  assertQuick(openInChild(file, 60000), 4000, 'one picture drawn 40 times');
});

test('MED3-P0-4: one text operation with millions of letters is cut off at the page limit, not drawn letter by letter for seconds', () => {
  // A 2,400-byte file: one Tj of 2,000,000 letters. Only 300,000 letters of text are kept, but every letter is drawn.
  const file = onePage('4 0 R', '<< /Font << /F1 6 0 R >> >>', {
    4: ['<< /Filter /FlateDecode /Length LEN >>', flate('BT /F1 10 Tf (' + 'A'.repeat(2_000_000) + ') Tj ET')],
    6: FONT,
  });
  assertQuick(openInChild(file, 60000), 3000, 'a 2,000,000-letter string');
});

test('MED3-P0-5: a page of numbers with no drawing commands is stopped by the page limits', () => {
  // 25 million numbers (20 KB packed) and no operator: the operation count and the time check only run at an operator,
  // so the page is lexed to the end however long that takes.
  const file = onePage('4 0 R', '<< >>', { 4: ['<< /Filter /FlateDecode /Length LEN >>', flate('1 '.repeat(25_000_000))] });
  assertQuick(openInChild(file, 60000), 3000, '25 million numbers');
});

test('MED3-P0-6: a font whose width list or text map repeats full ranges loads quickly', () => {
  // 1000 ranges of 65,536 codes in a ToUnicode map (under 1 KB packed): each range is filled code by code.
  const map = onePage('4 0 R', '<< /Font << /F1 6 0 R >> >>', {
    4: ['<< /Length LEN >>', enc('BT /F1 10 Tf (A) Tj ET')],
    6: '<< /Type /Font /Subtype /Type1 /BaseFont /X /ToUnicode 8 0 R >>',
    8: ['<< /Filter /FlateDecode /Length LEN >>', flate('beginbfrange\n' + '<0000> <FFFF> <0041>\n'.repeat(300) + 'endbfrange\n')],
  });
  assertQuick(openInChild(map, 60000), 1500, 'a ToUnicode map of 1000 full ranges');
  // The same in a two-byte font's width list: 2000 ranges of 65,536 codes (24 KB).
  const widths = onePage('4 0 R', '<< /Font << /F1 6 0 R >> >>', {
    4: ['<< /Length LEN >>', enc('BT /F1 10 Tf (A) Tj ET')],
    6: '<< /Type /Font /Subtype /Type0 /BaseFont /X /Encoding /Identity-H /DescendantFonts [7 0 R] >>',
    7: '<< /Type /Font /Subtype /CIDFontType2 /W [' + '0 65535 500 '.repeat(2000) + '] >>',
  });
  assertQuick(openInChild(widths, 60000), 1500, 'a width list of 2000 full ranges');
});

test('MED3-P0-7: a stream packed twice (Flate, then RunLength) that unpacks past the viewer\'s limit is refused, not unpacked until the tab runs out of memory', () => {
  // 1,500,000 RunLength pairs of 128 bytes each, Flate-packed to about 3 KB: 192 MB once unpacked, which is past the
  // 160 MB limit Flate alone has; RunLength (and ASCII85, 'z' = 4 bytes) have no limit and build a plain array.
  const n = 1_500_000;
  const rl = new Uint8Array(n * 2);
  for (let i = 0; i < n; i++) { rl[2 * i] = 129; rl[2 * i + 1] = 0x20; }
  const file = onePage('4 0 R', '<< >>', { 4: ['<< /Filter [/FlateDecode /RunLengthDecode] /Length LEN >>', flate(rl)] });
  const r = openInChild(file, 90000, 2048);
  assert.ok(!r.crashed, `the page ran out of memory and crashed (${r.tail})`);
  assert.ok(r.finished, `no answer after ${r.ms} ms (${r.tail})`);
  // Now: some 8 s and 2 GB of memory, then a raw RangeError ("Invalid array length") from the array growing past what
  // the engine allows, shown as "This page could not be drawn"; a little more and the tab runs out of memory.
  assert.ok(r.result?.kind === 'PdfError' || r.result?.note, `not refused by the viewer's own limit: ${JSON.stringify(r.result)}`);
  assert.ok(Number(r.result?.rssMb) < 900, `the page grew to ${r.result?.rssMb} MB of memory`);
  assert.ok(r.ms < 4000, `took ${r.ms} ms with the page frozen`);
});

test('MED3-P0-8: a page that lists the same large stream many times in its Contents is refused or limited quickly', () => {
  // 150 MB of zeros, packed to 150 KB, named 6 times: the page joins 900 MB and reads all of it.
  const file = onePage('[' + '4 0 R '.repeat(6) + ']', '<< >>', { 4: ['<< /Filter /FlateDecode /Length LEN >>', flate(new Uint8Array(150 * 1024 * 1024))] });
  assertQuick(openInChild(file, 90000, 2048), 8000, 'one 150 MB stream named 6 times');
});

// ---- P1 (latent P0): Office Printer writes over the saved game. The app is hidden in this release (src/release.ts),
// so no one can reach it now; the day it is shown these are P0. -------------------------------------------------------------------

test('MED3-P1-3: (latent P0, Office Printer is hidden in this release, src/release.ts) the printer\'s daily alert does not write over the saved game when the save could not be read', { todo: 'P1 latent: becomes P0 when Office Printer is shown' }, () => {
  // startPrinterMessages: any failure to read /System/office-printer.json (store busy, cut-short file) is taken as an
  // empty save, and { lastMessage } alone is then written over it: endings, attempts and settings are gone. The browser
  // half proves it with a refused read; this reads the code path.
  const src = readFileSync(new URL('../src/apps/printer/entry.ts', import.meta.url), 'utf8');
  const check = src.slice(src.indexOf('async function check()'));
  const readFail = /catch\s*\{\s*save = \{\};\s*\}/.test(check);
  const writesAfter = check.indexOf('writeText(SAVE_PATH') > check.indexOf('save = {}');
  assert.ok(!(readFail && writesAfter), 'a failed read becomes an empty save that is then written over the real one');
});

test('MED3-P1-4: (latent P0, Office Printer is hidden in this release) opening Office Printer when its save cannot be read does not save a fresh game over it on close', { todo: 'P1 latent: becomes P0 when Office Printer is shown' }, () => {
  // game.js init(): a load that throws gives saved = null and a new save; destroy() always flushes, so closing the
  // window writes the new, empty save over the real one. The browser half proves it.
  const src = readFileSync(new URL('../public/office-printer/js/game.js', import.meta.url), 'utf8');
  const at = src.indexOf('\n  destroy() {');
  const init = src.slice(src.indexOf('async init()'), at);
  const swallowed = /catch\s*\{\s*saved = null;\s*\}/.test(init);
  const destroy = src.slice(at, at + 300);
  assert.ok(!(swallowed && destroy.includes('this.flush()')), 'a failed load is treated as a new game, and closing saves it over the real one');
});
