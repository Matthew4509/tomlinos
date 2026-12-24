// Small faults in the desktop's core found in the code review (T-core-3, 4, 9 and 13, T-cross-app-4, T-platform-10 and
// 12): file sizes at a unit's edge, a two-step link with a stray %, the one Trusted Types pass, dead helpers, one CRC-32,
// the start's own kind of error and the hidden-apps list.
// Run: node --test test/debate-core-easy.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { formatSize } from '../src/core/format.ts';
import { parseOtpauth } from '../src/core/totp.ts';
import { crc32 } from '../src/core/zip.ts';
import { crc32 as dwgCrc32 } from '../src/apps/cad/dwg/bits.ts';

const root = join(import.meta.dirname, '..');
const read = (path: string) => readFileSync(join(root, path), 'utf8');
function sources(dir: string): string[] {
  return readdirSync(join(root, dir)).flatMap(name => {
    const path = join(dir, name);
    return statSync(join(root, path)).isDirectory() ? sources(path) : path.endsWith('.ts') ? [path] : [];
  });
}

test('T-core-3: a size just under the next unit is shown in that unit, rounded before the unit is chosen', () => {
  assert.equal(formatSize(1023), '1023 bytes');
  assert.equal(formatSize(1024), '1.0 KB');
  assert.equal(formatSize(1536), '1.5 KB');
  assert.equal(formatSize(10239), '10 KB', 'not "10.0 KB"');
  assert.equal(formatSize(1048575), '1.0 MB', 'not "1024 KB"');
  assert.equal(formatSize(1024 ** 3 - 1), '1.0 GB');
  assert.equal(formatSize(5 * 1024 ** 5), '5120 TB', 'TB is the last unit');
});

test('T-core-4: a two-step link with a stray % in its name is "not a link", never a thrown error', () => {
  assert.equal(parseOtpauth('otpauth://totp/Bad%ZZname?secret=ABC'), null);
  assert.equal(parseOtpauth('otpauth://totp/50%?secret=ABC'), null);
  assert.deepEqual(parseOtpauth('otpauth://totp/Site%20One:alex?secret=ABC'), { secret: 'ABC', issuer: 'Site One', account: 'alex' });
});

test('T-core-9: the Trusted Types pass for any string has one importer, and the file says what it does', () => {
  const users = sources('src').filter(p => /\binertMarkup\b/.test(read(p))).map(p => relative('src', p).replaceAll('\\', '/'));
  assert.deepEqual(users.sort(), ['apps/write.ts', 'core/inert.ts']);
  const head = read('src/core/inert.ts').split('\ninterface ')[0];
  assert.match(head, /inertMarkup does hand back markup the\s*\/\/ browser would take anywhere/);
  assert.match(head, /script-src 'self'/);
});

test('T-core-13: dom.ts has no clear() left; on() still needs a signal', () => {
  const dom = read('src/core/dom.ts');
  assert.doesNotMatch(dom, /export function clear\(/);
  assert.match(dom, /export function on\(target: EventTarget, type: string, handler: \(event: any\) => void, signal: AbortSignal,/);
});

test('T-cross-app-4: core\'s CRC-32 takes a seed and a range, and gives what the drawing reader\'s own gives', () => {
  const bytes = new Uint8Array(5000).map((_, i) => (i * 131 + 7) & 0xff);
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926, 'the standard check value');
  for (const [seed, start, end] of [[0, 0, bytes.length], [0x1234abcd, 0, 100], [0, 17, 4093], [0xffffffff, 4000, 5000]]) {
    assert.equal(crc32(bytes, seed, start, end), dwgCrc32(bytes, seed, start, end), `seed ${seed}, ${start}..${end}`);
  }
  assert.equal(crc32(bytes, crc32(bytes, 0, 0, 2500), 2500), crc32(bytes), 'checked in two pieces');
});

test('T-platform-10: the start tells its own storage.json problem apart by its kind, not by its words', () => {
  const main = read('src/main.ts');
  const choose = main.slice(main.indexOf('async function chooseStore('), main.indexOf('function fatal('));
  assert.match(main, /class ConfigProblem extends Error \{\}/);
  assert.match(choose, /error instanceof ConfigProblem \? error :/);
  assert.doesNotMatch(choose, /startsWith\('The desktop could not'\)/);
  assert.doesNotMatch(choose, /: any\b/);
});

test('T-platform-12: the hidden apps are checked against the apps there are, and the packager still reads the list', async () => {
  const src = read('src/release.ts');
  assert.match(src, /= \[[^\]]*\] satisfies readonly AppId\[\];/);
  // @ts-expect-error: plain JavaScript tools, no type declarations
  const { readHiddenApps } = await import('../tools/package.mjs');
  const { HIDDEN_APPS } = await import('../src/release.ts');
  assert.deepEqual(readHiddenApps(src), [...HIDDEN_APPS]);
});
