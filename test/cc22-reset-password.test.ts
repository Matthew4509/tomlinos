// CC22: the server tool's new password is 16 characters from random_bytes (80 bits) in base32 with no look-alike
// letters, shown in fours for reading out, and the tool says it should be changed (server/tools/reset-password.php).
// Run by PHP directly on a throw-away data folder. Needs PHP (PHP_BIN, or php on the PATH).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { PHP, hasPhp } from './php-bin.ts';
import { tempDir } from './tmp.ts';

const root = join(import.meta.dirname, '..');
const noPhp = !hasPhp && 'no PHP';

function php(code: string, env: Record<string, string>): string {
  const r = spawnSync(PHP, ['-r', `require 'server/lib/http.php'; require 'server/lib/auth.php'; ${code}`], { cwd: root, env: { ...process.env, ...env }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  return (r.stdout ?? '').trim();
}

test('CC22: the reset password is 16 base32 characters with no look-alikes, read out in fours, and works', { skip: noPhp }, () => {
  const d = tempDir('tomlinos-cc22-');
  const env = { DESKTOP_DATA_DIR: d };
  php(`auth_save_users(getenv('DESKTOP_DATA_DIR'), ['u1' => ['id' => 'u1', 'name' => 'kim', 'hash' => auth_hash_password('old-one-1')]]); echo 'ok';`, env);
  const seen = new Set<string>();
  for (let i = 0; i < 3; i++) {
    const r = spawnSync(PHP, ['server/tools/reset-password.php', 'kim'], { cwd: root, env: { ...process.env, ...env }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const pass = /New password for kim: (\S+)\n/.exec(r.stdout)?.[1] ?? '';
    assert.match(pass, /^[0-9a-hjkmnp-tv-z]{16}$/, r.stdout);
    const fours = /Read out in fours: (\S{4} \S{4} \S{4} \S{4}) /.exec(r.stdout)?.[1];
    assert.equal(fours?.replace(/ /g, ''), pass, r.stdout);
    assert.match(r.stdout, /should change it in My account/);
    assert.equal(php(`$u = auth_find_user(auth_users(getenv('DESKTOP_DATA_DIR')), 'kim'); echo password_verify('${pass}', $u['hash']) ? 'yes' : 'no';`, env), 'yes');
    seen.add(pass);
  }
  assert.equal(seen.size, 3, 'a new one every time');
});

test('CC22: the tool no longer builds the password from a short word list', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(join(root, 'server/tools/reset-password.php'), 'utf8');
  assert.ok(src.includes('random_bytes(10)'));
  assert.ok(!/\$words\s*=/.test(src));
});
