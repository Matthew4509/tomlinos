// CC16: the store journal names its moves by their part under the objects folder, so a data folder moved or put back
// elsewhere with a journal still in it finishes that journal; a journal of an earlier version (whole paths) is read by
// its part under objects; a move that cannot be made keeps the journal and writes no totals (server/lib/store.php).
// Run by PHP directly on throw-away folders. Needs PHP (PHP_BIN, or php on the PATH).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PHP, hasPhp } from './php-bin.ts';
import { tempDir } from './tmp.ts';

const root = join(import.meta.dirname, '..');
const noPhp = !hasPhp && 'no PHP';
const KEY = '0f1e2d3c-4b5a-4968-8776-655443322110';

function php(code: string, env: Record<string, string> = {}): { out: string; err: string } {
  const r = spawnSync(PHP, ['-d', 'display_errors=1', '-d', 'log_errors=1', '-d', 'error_log=', '-r', `require 'server/lib/http.php'; require 'server/lib/auth.php'; require 'server/lib/store.php'; ${code}`],
    { cwd: root, env: { ...process.env, ...env }, encoding: 'utf8' });
  return { out: (r.stdout ?? '').trim(), err: r.stderr ?? '' };
}

function freshStore(): string {
  const d = tempDir('tomlinos-cc16-');
  const r = php(`store_commit(getenv('D'), [['op' => STORE_OP_PUT, 'key' => '/', 'expect' => '', 'data' => 'hello']]); echo 'ok';`, { D: d });
  assert.equal(r.out, 'ok', r.err);
  return d;
}

const read = (d: string, key: string) => php(`try { $r = store_reading(getenv('D'), static fn () => store_get(getenv('D'), '${key}')); echo 'READ:' . ($r[1] ?? 'null'); } catch (Throwable $e) { echo 'THROW:' . $e->getMessage(); }`, { D: d });

/** A save cut off after its journal was written: the temporary file and the journal, the move not yet made. */
function cutOff(d: string, journalPath: (tmp: string, path: string) => [string, string]): void {
  const sub = join(d, 'objects', KEY.slice(0, 2));
  mkdirSync(sub, { recursive: true });
  const path = join(sub, KEY).replace(/\\/g, '/');
  writeFileSync(path + '.0123abcd.tmp', 'a'.repeat(32) + 'moved along');
  const [t, p] = journalPath(path + '.0123abcd.tmp', path);
  writeFileSync(join(d, '.journal'), JSON.stringify({ moves: [[t, p]], usage: 3 * 16384, count: 2 }));
}

test('CC16: a commit writes its journal with paths under the objects folder, never the whole path', { skip: noPhp }, () => {
  const d = freshStore();
  // The commit stops after writing its journal: a folder stands where the record must go, so its move fails.
  const r = php(`$p = store_path(getenv('D'), '${KEY}'); @mkdir(dirname($p), 0700, true); @mkdir($p);
    try { store_commit(getenv('D'), [['op' => STORE_OP_PUT, 'key' => '${KEY}', 'expect' => '*', 'data' => 'x']]); echo 'NO THROW'; } catch (Throwable $e) { echo 'THROW'; }`, { D: d });
  assert.equal(r.out, 'THROW', r.err);
  const journal = JSON.parse(readFileSync(join(d, '.journal'), 'utf8'));
  assert.match(journal.moves[0][0], new RegExp(`^${KEY.slice(0, 2)}/${KEY}\\.[0-9a-f]{8}\\.tmp$`));
  assert.equal(journal.moves[0][1], `${KEY.slice(0, 2)}/${KEY}`);
  assert.ok(!readFileSync(join(d, '.journal'), 'utf8').includes(d.replace(/\\/g, '/')), 'no whole path in the journal');
});

test('CC16: a data folder moved elsewhere with a journal of its parts still in it finishes the journal', { skip: noPhp }, () => {
  const d = freshStore();
  cutOff(d, (tmp, path) => [tmp.slice(tmp.indexOf('/objects/') + 9), path.slice(path.indexOf('/objects/') + 9)]);
  const moved = tempDir('tomlinos-cc16-moved-');
  cpSync(d, moved, { recursive: true });
  rmSync(d, { recursive: true, force: true });
  assert.equal(read(moved, KEY).out, 'READ:moved along');
  assert.ok(!existsSync(join(moved, '.journal')));
  assert.equal(readFileSync(join(moved, '.count'), 'utf8').trim(), '2');
});

test('CC16: a journal of an earlier version with whole paths to the old folder is finished in the new one', { skip: noPhp }, () => {
  const d = freshStore();
  cutOff(d, (tmp, path) => [tmp, path]);
  const moved = tempDir('tomlinos-cc16-old-');
  cpSync(d, moved, { recursive: true });
  rmSync(d, { recursive: true, force: true });
  assert.equal(read(moved, KEY).out, 'READ:moved along');
  assert.ok(!existsSync(join(moved, '.journal')));
  // Backslashes, as a Windows server wrote them.
  const w = freshStore();
  cutOff(w, (tmp, path) => [`C:\\old\\data\\objects\\${tmp.split('/').slice(-2).join('\\')}`, `C:\\old\\data\\objects\\${path.split('/').slice(-2).join('\\')}`]);
  assert.equal(read(w, KEY).out, 'READ:moved along');
});

test('CC16: a move that cannot be made keeps the journal and writes no totals', { skip: noPhp }, () => {
  const d = freshStore();
  cutOff(d, (tmp, path) => [tmp.slice(tmp.indexOf('/objects/') + 9), path.slice(path.indexOf('/objects/') + 9)]);
  // A folder where the record must go: the rename cannot be made.
  mkdirSync(join(d, 'objects', KEY.slice(0, 2), KEY));
  writeFileSync(join(d, 'objects', KEY.slice(0, 2), KEY, 'x'), 'x');
  const before = readFileSync(join(d, '.count'), 'utf8');
  assert.match(read(d, '/').out, /^THROW:a record could not be moved into place/);
  assert.ok(existsSync(join(d, '.journal')), 'the journal is kept to be tried again');
  assert.equal(readFileSync(join(d, '.count'), 'utf8'), before, 'the totals are not written');
});
