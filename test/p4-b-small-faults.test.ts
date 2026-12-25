// Small faults in Light Code, Photo Editor and the tools (no browser).
// - Light Code: the status bar's file size is the bytes Save writes in the tab's own encoding (UTF-16, Windows-1252), BOM included.
// - Photo Editor: the selection size reads what the mask holds (each edge rounded), and goes blank on cancel and undo.
// - Photo Editor: the Text window's "Alignment" has its own row, so its label cannot wrap.
// - Sheets release: --skip-build refuses a bundle built for the other kind of build (a test feed or a release).
// - PHP tests: a run without PHP says so in one line, and REQUIRE_PHP=1 makes it fail instead.
// - Reader library: a fresh run of tools/build-library.mjs gives exactly the live public/reader/library.json.
// Run: node --test test/p4-b-small-faults.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { codeFileBytes, codeFileSize } from '../src/apps/notepadpro/filetext.ts';
import { rectMask, rectSize } from '../src/apps/photoedit/selection.ts';
import type { Encoding, Eol } from '../src/apps/notepad/text.ts';
import { tempDir } from './tmp.ts';
// @ts-expect-error: plain JavaScript tool, no type declarations
import { buildMode, checkBuildMode, writeBuildMode } from '../sheets/tools/release.mjs';

const root = join(import.meta.dirname, '..');
const read = (path: string) => readFileSync(join(root, path), 'utf8').replace(/\r\n/g, '\n');
const between = (src: string, from: string, to: string) => {
  const a = src.indexOf(from);
  assert.ok(a >= 0, `"${from}" is there`);
  const b = src.indexOf(to, a + from.length);
  assert.ok(b > a, `"${to}" follows "${from}"`);
  return src.slice(a, b);
};

test('light code: the size is the bytes Save writes, in every encoding', () => {
  const texts = ['', 'abc', 'one\ntwo\n', 'café\nnaïve', 'emoji 😀 here\n', 'euro € and ‘quotes’', 'Ā is not in Windows-1252\n'];
  for (const encoding of ['utf-8', 'utf-16le', 'utf-16be', 'windows-1252'] as Encoding[]) {
    for (const bom of [false, true]) {
      for (const eol of ['\n', '\r\n', '\r'] as Eol[]) {
        for (const text of texts) {
          const want = codeFileBytes(text, eol, bom, null, encoding).length;
          // The editor hands its text over in pieces (lines and line breaks), as CodeMirror's iterator does.
          const pieces = text.split(/(\n)/).filter(Boolean);
          assert.equal(codeFileSize(pieces, eol, bom, encoding), want, `${encoding} bom=${bom} eol=${JSON.stringify(eol)} ${JSON.stringify(text)}`);
        }
      }
    }
  }
});

test('light code: the status bar size uses the tab\'s encoding', () => {
  const src = read('src/apps/notepadpro.ts');
  const size = between(src, 'function savedSize', '\n}\n');
  assert.match(size, /codeFileSize\(/, 'the size comes from the same sums Save uses');
  assert.match(size, /d\.encoding/, 'with the tab\'s own encoding');
});

test('photo editor: the selection size is what the mask holds', () => {
  const W = 400, H = 300;
  for (const r of [{ x: 10.6, y: 10.6, w: 199.8, h: 149.8 }, { x: 0.4, y: 0.6, w: 200.2, h: 150.1 }, { x: 390.5, y: 5, w: 30, h: 400 }, { x: 50, y: 50, w: -20.6, h: -10.4 }]) {
    const m = rectMask(W, H, r);
    let x0 = W, x1 = -1, y0 = H, y1 = -1;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (m[y * W + x]) {
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    }
    const s = rectSize(W, H, r);
    assert.deepEqual(s, x1 < 0 ? { w: 0, h: 0 } : { w: x1 - x0 + 1, h: y1 - y0 + 1 }, JSON.stringify(r));
  }
});

test('photo editor: the size readout comes from the rounded edges and is cleared on cancel and undo', () => {
  const src = read('src/apps/photoedit.ts');
  // The box selections' drag, in the table of what each tool does with the pointer (boxSelectActs).
  const drag = between(src, 'const boxSelectActs = ', 'drawOverlay();');
  assert.match(drag, /rectSize\(/, 'the readout uses the same rounding as the mask');
  assert.doesNotMatch(drag, /Math\.round\(w\)/, 'no rounding of the width alone');
  const cancel = between(src, 'function cancelTransform', '\n  }\n');
  assert.match(cancel, /where\.textContent = ''/, 'cancelling a move clears the size');
  const undo = between(src, 'function undo()', '\n  }\n');
  assert.match(undo, /where\.textContent = ''/, 'undo clears the size');
});

test('photo editor: the Text window says "Alignment" on a row of its own', () => {
  const src = read('src/apps/photoedit/dialogs.ts');
  const ask = between(src, 'export async function askTextSpec', 'export async function askNewPicture');
  assert.doesNotMatch(ask, /Line up/, 'the two-word label that wrapped is gone');
  assert.match(ask, /'aria-label': 'Alignment'/);
  assert.match(ask, /h\('div', \{ class: 'pe-row3' \}, h\('label', \{\}, 'Alignment ', align\)\)/, 'Alignment is alone on its row');
});

test('sheets release: --skip-build refuses a bundle made for the other kind of build', () => {
  const dir = tempDir('tomlinos-p4b-bundle-');
  const release = buildMode(null, null);
  const testBuild = buildMode('http://127.0.0.1:8790/latest.json', null);
  assert.notDeepEqual(release, testBuild);
  assert.match(checkBuildMode(dir, release), /no record/i, 'a bundle with no record of how it was built is refused');
  writeBuildMode(dir, testBuild);
  assert.match(checkBuildMode(dir, release), /test/i, 'a test-feed bundle is refused for a release, and says why');
  assert.equal(checkBuildMode(dir, testBuild), null, 'the same kind of build is fine');
  assert.match(checkBuildMode(dir, buildMode('http://127.0.0.1:9999/latest.json', null)), /.+/, 'another test address is refused');
  assert.match(checkBuildMode(dir, buildMode('http://127.0.0.1:8790/latest.json', '9.9.9')), /.+/, 'another test version is refused');
  writeBuildMode(dir, release);
  assert.equal(checkBuildMode(dir, release), null);
  assert.match(checkBuildMode(dir, testBuild), /.+/, 'a release bundle is refused for a test build');
});

test('sheets release: importing the tool runs no release', () => {
  const src = read('sheets/tools/release.mjs');
  assert.match(src, /writeBuildMode\(bundle, mode\)/, 'a build records its kind next to the bundle');
  assert.match(src, /checkBuildMode\(bundle, mode\)/, '--skip-build checks it');
});

const phpRun = (env: Record<string, string>) => spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(new URL('./php-bin.ts', import.meta.url).href)});`], {
  encoding: 'utf8',
  env: { ...process.env, PHP_BIN: join(root, 'no-such-php.exe'), REQUIRE_PHP: '', ...env },
});

test('php tests: a run without PHP says so in one line', () => {
  const r = phpRun({});
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stderr.split(/\r?\n/).filter(l => /PHP/.test(l));
  assert.equal(lines.length, 1, r.stderr);
  assert.match(lines[0], /skipped/);
  assert.match(lines[0], /REQUIRE_PHP=1/);
});

test('php tests: REQUIRE_PHP=1 fails a run without PHP', () => {
  const r = phpRun({ REQUIRE_PHP: '1' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /PHP/);
});

test('php tests: the release steps run the tests with REQUIRE_PHP=1, so a release check cannot pass by skipping', () => {
  assert.match(read('tools/release.mjs').split('\nimport ')[0], /REQUIRE_PHP=1 npm test/);
  assert.match(read('README.md'), /REQUIRE_PHP=1 npm test/);
});

test('reader library: a fresh run gives exactly the live file', () => {
  const out = join(tempDir('tomlinos-p4b-library-'), 'library.json');
  const r = spawnSync(process.execPath, [join(root, 'tools', 'build-library.mjs'), out], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(existsSync(out));
  assert.ok(readFileSync(out).equals(readFileSync(join(root, 'public', 'reader', 'library.json'))), 'byte for byte the same');
  assert.doesNotMatch(read('tools/build-library.mjs'), /does not give the same file/);
});
