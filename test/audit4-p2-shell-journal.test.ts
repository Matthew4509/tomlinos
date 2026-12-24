// The file store's journal names files by path: whatever it says, a move or a delete is only made inside the store's
// own objects folder, never in a folder beside it whose name merely starts the same ("objects-old"). Run by PHP
// directly on throw-away folders. Needs PHP (PHP_BIN, or php on the PATH).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { PHP, hasPhp } from './php-bin.ts';
import { tempDir } from './tmp.ts';

const root = join(import.meta.dirname, '..');
const noPhp = !hasPhp && 'no PHP';

function php(code: string, env: Record<string, string> = {}): { out: string; err: string } {
  const r = spawnSync(PHP, ['-d', 'display_errors=1', '-d', 'log_errors=1', '-d', 'error_log=', '-r', `require 'server/lib/http.php'; require 'server/lib/auth.php'; require 'server/lib/store.php'; ${code}`],
    { cwd: root, env: { ...process.env, ...env }, encoding: 'utf8' });
  return { out: (r.stdout ?? '').trim(), err: r.stderr ?? '' };
}

function freshStore(): string {
  const d = tempDir('tomlinos-p2-journal-');
  const r = php(`store_commit(getenv('D'), [['op' => STORE_OP_PUT, 'key' => '/', 'expect' => '', 'data' => 'hello']]); echo 'ok';`, { D: d });
  assert.equal(r.out, 'ok', r.err);
  return d;
}

for (const [what, journal] of [
  ['a whole journal', (path: string) => JSON.stringify({ moves: [[null, path]] })],
  ['a damaged journal', (path: string) => JSON.stringify({ moves: [[null, path]] }).slice(0, -1) + ',[' ],
] as const) {
  test(`${what} naming a file in a folder beside objects whose name starts the same never touches it`, { skip: noPhp }, () => {
    const d = freshStore();
    const beside = join(d, 'objects-old');
    mkdirSync(beside);
    const victim = join(beside, randomUUID());
    writeFileSync(victim, 'keep me');
    writeFileSync(join(d, '.journal'), journal(victim.replace(/\\/g, '/')));
    const read = php(`try { $r = store_reading(getenv('D'), static fn () => store_get(getenv('D'), '/')); echo 'READ:' . ($r[1] ?? 'null'); } catch (Throwable $e) { echo 'THROW:' . $e->getMessage(); }`, { D: d });
    assert.equal(read.out, 'READ:hello', read.out + read.err);
    assert.ok(existsSync(victim), 'a file outside the objects folder was deleted by the journal');
  });
}
