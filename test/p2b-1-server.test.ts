// Server and account faults, run by PHP directly on throw-away folders:
// - a store commit whose journal says "delete this record" keeps the journal (and says so) when the record is still there;
// - "sign out everywhere" counts the sign-ins it could not end, and leaves alone a session file it cannot read (it may be
//   someone else's) instead of deleting it;
// - a release note whose "seen" record cannot be written is refused, not quietly believed;
// - System update installs only the version the owner was shown.
// Needs PHP with sodium (PHP_BIN, or php on the PATH).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PHP, extFlags, hasPhp } from './php-bin.ts';
import { tempDir } from './tmp.ts';

const root = join(import.meta.dirname, '..');
const noPhp = !hasPhp && 'no PHP';

function php(lib: string, code: string, env: Record<string, string> = {}): string {
  const r = spawnSync(PHP, [...extFlags('sodium'), '-r', `require 'server/lib/${lib}'; ${code}`], { cwd: root, env: { ...process.env, ...env }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  return r.stdout.trim();
}

test('a journal delete that fails keeps the journal and throws; a record already gone counts as done', { skip: noPhp }, () => {
  const data = tempDir('tomlinos-p2b1-store-');
  const objects = join(data, 'objects', 'ab');
  mkdirSync(objects, { recursive: true });
  const stuck = join(objects, 'stuck.json');
  writeFileSync(stuck, '{}');
  chmodSync(stuck, 0o444); // read-only: Windows refuses to delete it
  const gone = join(objects, 'gone.json');
  writeFileSync(join(data, '.journal'), JSON.stringify({ moves: [[null, gone], [null, stuck]], usage: 0, count: 0 }));
  const out = php('store.php', `try { store_apply_journal(getenv('D')); echo 'applied'; } catch (RuntimeException $e) { echo 'ERR ', $e->getMessage(); }`, { D: data });
  const stillThere = existsSync(stuck);
  chmodSync(stuck, 0o666);
  if (!stillThere) return; // this system deleted a read-only file anyway: nothing to show here
  assert.match(out, /^ERR /, 'the failed delete is reported');
  assert.ok(existsSync(join(data, '.journal')), 'the journal is kept so the delete is tried again');

  // Once the record can go, the next run finishes and removes the journal; the missing one is not an error.
  const again = php('store.php', `store_apply_journal(getenv('D')); echo 'applied';`, { D: data });
  assert.equal(again, 'applied');
  assert.ok(!existsSync(stuck));
  assert.ok(!existsSync(join(data, '.journal')));
});

test('signing out everywhere counts sign-ins it could not end, and never deletes a file it cannot read', { skip: noPhp }, () => {
  const data = tempDir('tomlinos-p2b1-auth-');
  const sessions = join(data, 'accounts', 'sessions');
  mkdirSync(sessions, { recursive: true });
  const future = Math.floor(Date.now() / 1000) + 3600;
  const session = (user: string) => JSON.stringify({ user, stage: 'full', created: future - 3600, seen: future - 3600, expires: future });
  writeFileSync(join(sessions, 'a'.repeat(64) + '.json'), session('ann'));
  const stuck = join(sessions, 'b'.repeat(64) + '.json');
  writeFileSync(stuck, session('ann'));
  chmodSync(stuck, 0o444);
  // A session file that cannot be read (here a folder by that name): it cannot be told whose it is.
  const unreadable = join(sessions, 'c'.repeat(64) + '.json');
  mkdirSync(unreadable);
  writeFileSync(join(unreadable, 'inside'), 'x');
  const out = JSON.parse(php("http.php'; require 'server/lib/auth.php", `$failed = null; $n = auth_sessions_end_all(getenv('D'), 'ann', null, $failed); echo json_encode([$n, $failed]);`, { D: data }));
  chmodSync(stuck, 0o666);
  assert.equal(out[0], 1, 'one ended');
  assert.equal(out[1], existsSync(stuck) ? 2 : 1, 'the stuck one and the unreadable one are counted');
  assert.ok(existsSync(join(unreadable, 'inside')), 'the unreadable file is left alone');
});

test('a release note is refused when the record of the newest note seen cannot be written', { skip: noPhp }, () => {
  const priv = tempDir('tomlinos-p2b1-update-');
  mkdirSync(join(priv, 'update'), { recursive: true });
  const seen = join(priv, 'update', 'release-seen.json');
  writeFileSync(seen, JSON.stringify({ version: '1.0.0', date: '2026-01-01' }));
  chmodSync(seen, 0o444); // read-only: replacing it fails on Windows
  const out = php('updater.php', `
$kp = sodium_crypto_sign_keypair(); $pk = base64_encode(sodium_crypto_sign_publickey($kp)); $sk = sodium_crypto_sign_secretkey($kp);
$b = json_encode(['version' => '9.0.0', 'date' => '2026-12-13', 'notes' => '', 'zip' => 'https://x.test/r.zip', 'sha256' => str_repeat('a', 64), 'bytes' => 1]);
try { echo update_read_release(['release' => base64_encode($b), 'sig' => base64_encode(sodium_crypto_sign_detached($b, $sk))], $pk, getenv('PRIV'))['version']; }
catch (RuntimeException $e) { echo 'ERR ', $e->getMessage(); }`, { PRIV: priv });
  const written = readFileSync(seen, 'utf8').includes('9.0.0');
  chmodSync(seen, 0o666);
  if (written) return; // this system replaced a read-only file anyway: nothing to show here
  assert.match(out, /^ERR /);
});

test('System update installs only the version that was shown', { skip: noPhp }, () => {
  const out = JSON.parse(php('updater.php', `
$r = ['version' => '9.1.0'];
$t = function (string $w) use ($r) { try { update_check_offered($r, $w); return 'ok'; } catch (RuntimeException $e) { return $e->getCode() . ' ' . $e->getMessage(); } };
echo json_encode([$t('9.1.0'), $t('9.0.0'), $t('')]);`));
  assert.equal(out[0], 'ok');
  assert.match(out[1], /^409 /);
  assert.match(out[2], /^409 /);
  const api = readFileSync(join(root, 'server/api/update.php'), 'utf8');
  assert.match(api, /update_check_offered\(\$r, body_str\(\$body, 'version'\)\)/, 'the install asks for the reviewed version');
  const app = readFileSync(join(root, 'src/apps/appmanager.ts'), 'utf8');
  assert.match(app, /keep this window open\.`, l\.version\)/, 'App Manager sends the version it showed');
  assert.match(app, /code: who\.code, \.\.\.\(version \? \{ version \} : \{\}\)/);
});
