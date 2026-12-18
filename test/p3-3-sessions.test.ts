// A session file that reads empty or cut short (another request holding it for a moment, as Windows allows) is not
// proof the session is dead: no one's sweep may delete it, and the person's own next request is told to try again
// rather than signed out. Only a file too old to be anyone's live session is cleared. Expired sessions that read
// properly are still deleted as before.
// Needs PHP (PHP_BIN, or php on the PATH).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PHP, extFlags, hasPhp } from './php-bin.ts';
import { tempDir } from './tmp.ts';

const root = join(import.meta.dirname, '..');
const noPhp = !hasPhp && 'no PHP';

function php(code: string, env: Record<string, string>): string {
  const r = spawnSync(PHP, [...extFlags('sodium'), '-r', `require 'server/lib/http.php'; require 'server/lib/auth.php'; ${code}`], { cwd: root, env: { ...process.env, ...env }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  return r.stdout.trim();
}

function setup() {
  const data = tempDir('tomlinos-p3-3-sessions-');
  const sessions = join(data, 'accounts', 'sessions');
  mkdirSync(sessions, { recursive: true });
  const now = Math.floor(Date.now() / 1000);
  const file = (c: string) => join(sessions, c.repeat(64) + '.json');
  return { data, now, file };
}

test("one person's sweep leaves alone another's session file that reads empty or cut short", { skip: noPhp }, () => {
  const { data, now, file } = setup();
  writeFileSync(file('a'), JSON.stringify({ user: 'ann', stage: 'full', created: now, seen: now }));
  writeFileSync(file('b'), ''); // bob's session, caught mid-write
  writeFileSync(file('c'), '{"user": "bob", "sta'); // cut short
  writeFileSync(file('d'), JSON.stringify({ user: 'bob', stage: 'full', created: now - 86400, seen: now - 86400 })); // expired
  const old = file('e');
  writeFileSync(old, ''); // empty and untouched for weeks: no live session
  utimesSync(old, now - 40 * 86400, now - 40 * 86400);

  const out = JSON.parse(php(`$u = null; $s = auth_sessions_of(getenv('D'), 'ann', $u); echo json_encode([array_keys($s), $u]);`, { D: data }));
  assert.deepEqual(out[0], ['a'.repeat(64)], "ann's live session is found");
  assert.ok(existsSync(file('b')), 'an empty, recent session file is kept');
  assert.ok(existsSync(file('c')), 'a cut-short, recent session file is kept');
  assert.ok(!existsSync(file('d')), 'an expired session that reads properly is still deleted');
  assert.ok(!existsSync(old), 'an unreadable file too old to be a live session is deleted');
  assert.equal(out[1], 2, 'the two kept files are counted as could-not-check');
});

test('a session file that reads empty answers "try again" to its owner; one cut short signs out, and neither is deleted', { skip: noPhp }, () => {
  const { data } = setup();
  const load = (token: string) => php(`try { echo json_encode(auth_session_load(getenv('D'), getenv('T'))); } catch (AuthFileUnreadable) { echo 'BUSY'; }`, { D: data, T: token });
  const pathOf = (token: string) => php(`echo auth_session_path(getenv('D'), getenv('T'));`, { D: data, T: token });

  const emptyToken = '1'.repeat(64);
  const emptyPath = pathOf(emptyToken);
  writeFileSync(emptyPath, '');
  assert.equal(load(emptyToken), 'BUSY', 'an empty read asks for a retry instead of signing out');
  assert.ok(existsSync(emptyPath), 'and the file is kept');

  const cutToken = '2'.repeat(64);
  const cutPath = pathOf(cutToken);
  writeFileSync(cutPath, '{"user": "ann", "sta');
  assert.equal(load(cutToken), 'null', 'a cut-short file is not signed in for this request');
  assert.ok(existsSync(cutPath), 'and the file is kept');
});
