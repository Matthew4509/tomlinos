// Data files that cannot be read for a moment, and the tries file strangers can grow (December 2026 stability work).
// A file that is there but cannot be read must never read as empty (auth_read_json), and tries counted per network
// address live in their own capped file (rate_take_address), never in rates.json that every signed-in limit shares.
// Skipped without PHP. Run: node --test test/stability-files.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PHP, hasPhp } from './php-bin.ts';
import { tempDir } from './tmp.ts';

const root = join(import.meta.dirname, '..');
const noPhp = !hasPhp && 'no PHP';

function php(dir: string, body: string): Promise<any> {
  const file = join(dir, `t${Math.random().toString(36).slice(2)}.php`);
  writeFileSync(file, `<?php
require ${JSON.stringify(join(root, 'server/lib/http.php'))};
require ${JSON.stringify(join(root, 'server/lib/auth.php'))};
require ${JSON.stringify(join(root, 'server/lib/outbound.php'))};
$d = ${JSON.stringify(dir)};
function step(callable $f) { try { return $f(); } catch (Throwable $e) { return ['error' => get_class($e) . ': ' . $e->getMessage()]; } }
${body}`);
  return new Promise((resolve, reject) => execFile(PHP, ['-d', 'display_errors=0', file], { encoding: 'utf8' }, (error, out) => {
    if (error) return reject(new Error(`${error.message}\n${out}`));
    try {
      resolve(JSON.parse(out));
    } catch {
      reject(new Error(out));
    }
  }));
}

test('a file that is not there reads as the default', { skip: noPhp }, async () => {
  const dir = tempDir('tomlinos-stability-');
  const r = await php(dir, `echo json_encode(step(fn () => auth_read_json($d . '/none.json', ['empty' => true])));`);
  assert.deepEqual(r, { empty: true });
});

test('a file that is there but cannot be read throws, and is never taken as empty', { skip: noPhp }, async () => {
  const dir = tempDir('tomlinos-stability-');
  // A folder where the file should be: it exists and every read of it fails, on every system.
  mkdirSync(join(dir, 'users.json'));
  const r = await php(dir, `echo json_encode(step(fn () => auth_read_json($d . '/users.json', [])));`);
  assert.match(String(r.error), /^AuthFileUnreadable: .*users\.json/);
});

test('address tries: ten are let through, the eleventh waits', { skip: noPhp }, async () => {
  const dir = tempDir('tomlinos-stability-');
  const r = await php(dir, `$w = []; for ($i = 0; $i < 11; $i++) { $w[] = rate_take_address($d, '192.0.2.1', 'tomlinpair', 10, 600); }
echo json_encode($w);`);
  assert.deepEqual(r.slice(0, 10), Array(10).fill(0));
  assert.ok(r[10] > 0 && r[10] <= 600, `waited ${r[10]}`);
});

test('address tries never touch rates.json, and the file is capped however many addresses try', { skip: noPhp }, async () => {
  const dir = tempDir('tomlinos-stability-');
  const now = Math.floor(Date.now() / 1000);
  const full: Record<string, { w: number; t: number[] }> = {};
  for (let i = 0; i < 2000; i++) full[`tomlinpair:2001:db8::${i.toString(16)}/64`] = { w: 600, t: [now - 10] };
  mkdirSync(join(dir, 'accounts'), { recursive: true });
  writeFileSync(join(dir, 'accounts', 'rates-address.json'), JSON.stringify(full));
  const r = await php(dir, `echo json_encode(['wait' => rate_take_address($d, '198.51.100.7', 'tomlinpair', 10, 600), 'rates' => is_file(auth_dir($d) . '/rates.json')]);`);
  assert.equal(r.wait, 0, 'a new address is let in while the file is full: the stalest is let go (SRV3-P2-1)');
  assert.equal(r.rates, false, 'the shared rates.json was not written');
  assert.equal(Object.keys(JSON.parse(readFileSync(join(dir, 'accounts', 'rates-address.json'), 'utf8'))).length, 2000);
});

test('address tries past their own window are dropped, and tries dated ahead count as now', { skip: noPhp }, async () => {
  const dir = tempDir('tomlinos-stability-');
  const now = Math.floor(Date.now() / 1000);
  const old: Record<string, { w: number; t: number[] }> = {};
  for (let i = 0; i < 2000; i++) old[`tomlinpair:2001:db8::${i.toString(16)}/64`] = { w: 600, t: Array(10).fill(now - 700) };
  old['tomlinpair:203.0.113.9'] = { w: 600, t: Array(10).fill(now + 7 * 86400) };
  mkdirSync(join(dir, 'accounts'), { recursive: true });
  writeFileSync(join(dir, 'accounts', 'rates-address.json'), JSON.stringify(old));
  const r = await php(dir, `echo json_encode([rate_take_address($d, '198.51.100.7', 'tomlinpair', 10, 600), rate_take_address($d, '203.0.113.9', 'tomlinpair', 10, 600)]);`);
  assert.equal(r[0], 0, 'the run-out tries made room');
  assert.ok(r[1] > 0 && r[1] <= 600, `an address with tries dated a week ahead waits ${r[1]} s, not a week`);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(dir, 'accounts', 'rates-address.json'), 'utf8'))).sort(), ['tomlinpair:198.51.100.7', 'tomlinpair:203.0.113.9']);
});
