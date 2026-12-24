// The media apps, audit round 4, the P2 faults (MED4-P2-1 to 8, in the order the report lists them):
//  1. a kept Gutenberg book whose file another program holds is refused in words (503), not sent as a length and no body;
//  2. the 60 books an hour limit counts only books fetched from Gutenberg, not ones this server keeps already;
//  3. the places in the Reader's built-in library are kept in the signed-in person's files, not this browser's storage;
//  4. an EPUB page in UTF-16 (or a declared Western encoding) is read in its own encoding, not as UTF-8;
//  5. a PDF page with more than 2,000 annotations says how many are not drawn;
//  6. subtitles too big (over 5 MB) or that cannot be read are named in the Player's status bar;
//  7. the Office Printer store copy has no letters below 12 px;
//  8. the Office Printer store copy posts to the desktop that serves it, not to any page ("*").
// Run: PHP_BIN=<php.exe> node --test test/audit4-p2-media.test.ts   (1 and 2 need PHP; port 3442)
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PHP, hasPhp, portFree } from './php-bin.ts';
import { xmlText } from '../src/apps/reader-epub.ts';
import { cleanPlaces, PLACE_ID } from '../src/apps/reader.ts';
import { addSubtitles } from '../src/apps/player.ts';
import { PdfDocument } from '../src/apps/pdf/objects.ts';
import { MAX_ANNOTATIONS, renderPage } from '../src/apps/pdf/render.ts';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

// ---- 1 and 2: books.php against the real PHP server -----------------------------------------------------------------

const PORT = 3442;
const BASE = `http://127.0.0.1:${PORT}`;
const parent = join(tmpdir(), 'tomlinos-p2-apps');
mkdirSync(parent, { recursive: true });
const data = mkdtempSync(join(parent, 'media-'));
const PASS = `pw-${randomBytes(12).toString('base64url')}`;
let php: ChildProcess | null = null;
let cookie = '';
const BOOK = '*** START OF THE PROJECT GUTENBERG EBOOK SAMPLE ***\nA few words of a kept book.\n';

before(async () => {
  if (!hasPhp) return;
  await portFree(PORT);
  mkdirSync(join(data, 'books-cache'), { recursive: true });
  writeFileSync(join(data, 'books-cache', 'pg77.txt'), BOOK);
  php = spawn(PHP, ['-S', `127.0.0.1:${PORT}`, '-t', 'public', 'server/dev-router.php'], { env: { ...process.env, DESKTOP_DATA_DIR: data }, stdio: 'ignore' });
  for (let i = 0; i < 50; i++) {
    try {
      await fetch(`${BASE}/storage.json`);
      break;
    } catch {
      await new Promise(r => setTimeout(r, 100));
    }
  }
  const res = await fetch(`${BASE}/api/auth.php?op=setup`, {
    method: 'POST',
    headers: { 'X-Desktop-Store': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'sampleowner', display: 'Sample Owner', password: PASS }),
  });
  assert.equal(res.status, 200, await res.text());
  cookie = (res.headers.get('set-cookie') ?? '').split(';')[0];
});

after(() => {
  php?.kill();
  rmSync(data, { recursive: true, force: true });
});

const book = (id: number) => fetch(`${BASE}/api/books.php?path=book/${id}`, { headers: { 'X-Desktop-Store': '1', Cookie: cookie } });

test('MED4-P2-1: a kept book whose file another program holds is refused in words, never a length with no body', { skip: !hasPhp }, async () => {
  const ok = await book(77);
  assert.equal(ok.status, 200);
  assert.equal(await ok.text(), BOOK);
  // Another program holds the file (a lock Windows enforces on every reader).
  const holder = spawn(PHP, ['-r', '$h = fopen($argv[1], "r+"); flock($h, LOCK_EX); echo "held\\n"; sleep(30);', join(data, 'books-cache', 'pg77.txt')], { stdio: ['ignore', 'pipe', 'ignore'] });
  try {
    await new Promise<void>(done => holder.stdout!.on('data', d => String(d).includes('held') && done()));
    const res = await book(77);
    const body = await res.text();
    if (process.platform === 'win32') {
      assert.equal(res.status, 503, body);
      assert.match(body, /cannot be read just now.*Try again/);
    } else assert.equal(res.status, 200, 'an advisory lock does not stop a reader here');
  } finally {
    holder.kill();
  }
  await new Promise(r => setTimeout(r, 300));
  const back = await book(77);
  assert.equal(back.status, 200, 'readable again once it is let go');
  assert.equal(await back.text(), BOOK);
});

test('MED4-P2-2: opening a book this server keeps already is not counted against the 60 books an hour', { skip: !hasPhp }, async () => {
  for (let i = 0; i < 65; i++) {
    const res = await book(77);
    await res.arrayBuffer();
    assert.equal(res.status, 200, `open ${i + 1}: ${res.status}`);
  }
  // The limit is still there for books fetched from Gutenberg (it is taken before any fetch).
  const src = read('server/api/books.php');
  assert.match(src, /!gutenberg_kept\(\$path, \$root \. '\/books-cache'\)\) \{\s*(\/\/[^\n]*\n\s*)*\$wait = rate_take/);
});

// ---- 3: the built-in library's places ---------------------------------------------------------------------------------

test('MED4-P2-3: a built-in library work\'s place is kept in the person\'s files (lib-<work>), not shared in this browser', () => {
  assert.ok(PLACE_ID.test('lib-a-study-in-scarlet'));
  assert.ok(PLACE_ID.test('pg-77') && PLACE_ID.test('pg-file-0123abcd'));
  for (const bad of ['lib-', 'lib-Bad', 'lib-../x', 'lib--x', 'study', `lib-${'a'.repeat(81)}`]) assert.ok(!PLACE_ID.test(bad), bad);
  assert.deepEqual(cleanPlaces({ 'lib-hamlet': { chapter: 2, ratio: 0.5 }, 'lib-X': { chapter: 1, ratio: 0 } }), { 'lib-hamlet': { chapter: 2, ratio: 0.5 } });
  const reader = read('public/reader/reader.js');
  const places = reader.slice(reader.indexOf('const places = {'), reader.indexOf('const store = {'));
  assert.match(places, /shelf\.hosted\(\)/, 'built-in works ask whether a signed-in desktop hosts the Reader');
  assert.match(places, /shelf\.(getPlace|setPlace)\(libId\(id\)/);
  // The tiles of a collection read the place the same way (not from this browser's storage) inside TOMLIN OS.
  assert.match(reader, /if \(shelf\.keepsPlaces\(\)\) \{\s*showPlace\(go, w, null\);\s*void places\.get\(w\.id\)/);
});

// ---- 4: EPUB encodings ---------------------------------------------------------------------------------------------

test('MED4-P2-4: an EPUB page is read in its own encoding: UTF-16 either way round, with or without a mark, or as it declares', () => {
  const page = '<?xml version="1.0" encoding="utf-16"?><html><body><p>Café – “quoted” €</p></body></html>';
  const le = Buffer.from(page, 'utf16le');
  const be = Buffer.from(page, 'utf16le').swap16();
  for (const [what, bytes] of [
    ['UTF-16 LE with its mark', Buffer.concat([Buffer.from([0xff, 0xfe]), le])],
    ['UTF-16 BE with its mark', Buffer.concat([Buffer.from([0xfe, 0xff]), be])],
    ['UTF-16 LE with no mark', le],
    ['UTF-16 BE with no mark', be],
  ] as const) assert.equal(xmlText(Uint8Array.from(bytes)), page, what);
  const western = '<?xml version="1.0" encoding="iso-8859-1"?><p>Caf\u00e9</p>';
  assert.equal(xmlText(Uint8Array.from(Buffer.from(western, 'latin1'))), western, 'declared Western');
  const utf8 = '<?xml version="1.0" encoding="UTF-8"?><p>Café €</p>';
  assert.equal(xmlText(new TextEncoder().encode(utf8)), utf8);
  assert.equal(xmlText(Uint8Array.from([0xef, 0xbb, 0xbf, ...new TextEncoder().encode(utf8)])), utf8, 'UTF-8 mark dropped');
  // A declaration of an encoding the browser does not know, or "UTF-16" over bytes that are not, reads as UTF-8.
  assert.equal(xmlText(new TextEncoder().encode('<?xml version="1.0" encoding="x-made-up"?><p>é</p>')), '<?xml version="1.0" encoding="x-made-up"?><p>é</p>');
  assert.equal(xmlText(new TextEncoder().encode('<?xml version="1.0" encoding="utf-16"?><p>é</p>')), '<?xml version="1.0" encoding="utf-16"?><p>é</p>');
  assert.match(read('src/apps/reader-epub.ts'), /return xmlText\(await entry\.read\(\)\);/);
});

// ---- 5: PDF annotations past the limit --------------------------------------------------------------------------------

class Ctx {
  lineWidth = 1; fillStyle = ''; strokeStyle = ''; globalAlpha = 1; font = ''; lineCap = ''; lineJoin = ''; miterLimit = 1; lineDashOffset = 0;
  save() {} restore() {} transform() {} scale() {} fill() {} stroke() {}
  getTransform() { return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }; }
  fillText() {} strokeText() {} measureText(t: string) { return { width: 5 * t.length }; } putImageData() {} drawImage() {}
  fillRect() {} rect() {} clip() {} beginPath() {} closePath() {} moveTo() {} lineTo() {} bezierCurveTo() {} setLineDash() {}
}
class Canvas { ctx = new Ctx(); width = 1; height = 1; getContext() { return this.ctx; } }

async function pageNote(annots: number): Promise<string | null> {
  (globalThis as Record<string, unknown>).document = { createElement: () => new Canvas() };
  const list = Array.from({ length: annots }, () => '<< /Type /Annot /Subtype /Text /Rect [0 0 10 10] >>').join(' ');
  const text = `%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 300 300] >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /Annots [${list}] >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n`;
  const doc = await PdfDocument.open(new TextEncoder().encode(text));
  const result = await renderPage(doc, doc.pages[0], new Canvas() as never, 1, () => true);
  return result.note;
}

test('MED4-P2-5: a PDF page with more annotations than are drawn says how many are not shown', async () => {
  assert.equal(await pageNote(MAX_ANNOTATIONS), null, 'at the limit: all drawn, nothing to say');
  const note = await pageNote(MAX_ANNOTATIONS + 3);
  assert.match(String(note), /2,003 notes, fields and stamps; the viewer draws the first 2,000, so 3 are not shown/);
});

// ---- 6: subtitles ------------------------------------------------------------------------------------------------------

test('MED4-P2-6: subtitles too big, or that cannot be read, are named for the status bar (the video still plays)', async () => {
  const fake = (files: Record<string, number | 'unreadable'>) => ({
    shell: {
      fs: {
        stat: async (path: string) => (path in files ? { kind: 'file', size: files[path] === 'unreadable' ? 10 : files[path] } : null),
        readText: async (path: string) => {
          if (files[path] === 'unreadable') throw new Error('The server is busy (503).');
          return 'WEBVTT\n';
        },
      },
    },
  });
  const video = {} as HTMLVideoElement;
  const signal = new AbortController().signal;
  const big = await addSubtitles(fake({ '/Videos/film.vtt': 6 * 1024 * 1024 }) as never, '/Videos/film.mp4', video, signal);
  assert.match(String(big), /^Subtitles film\.vtt not shown: 6\.0 MB, more than the 5\.0 MB the player reads$/);
  const bad = await addSubtitles(fake({ '/Videos/film.srt': 'unreadable' }) as never, '/Videos/film.mp4', video, signal);
  assert.match(String(bad), /Subtitles film\.srt not shown: the file could not be read/);
  assert.equal(await addSubtitles(fake({}) as never, '/Videos/film.mp4', video, signal), null, 'no subtitles: nothing to say');
  assert.match(read('src/apps/player.ts'), /const left = await addSubtitles\([^)]*\);\s*if \(left\) status\.textContent \+= `\. \$\{left\}`;/);
});

// ---- 7 and 8: the Office Printer store copy ---------------------------------------------------------------------------

test('MED4-P2-7: the Office Printer store copy has no letters below 12 px', () => {
  const css = read('appstore-src/officeprinter/b.css');
  const small = [...css.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/g)].filter(m => Number(m[1]) < 12).map(m => m[0]);
  assert.deepEqual(small, []);
});

test('MED4-P2-8: the Office Printer store copy posts only to the desktop that serves it, never to "*"', () => {
  const js = read('appstore-src/officeprinter/js/main.js');
  assert.ok(!/postMessage\([^;]*'\*'\)/.test(js), 'a wildcard post is left');
  assert.match(js, /postMessage\(\{ type: 'tomlinos-open-reader'[^;]*new URL\(location\.href\)\.origin\)/);
});
