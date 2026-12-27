// B1 (W22-P1-2, W23-P1-4, W23-P2-8): the server remembers the newest date on a signed app list and on a signed update
// note, to refuse an old copy served again. One signed on a clock that ran fast then blocked every real one until that
// date came. Now one rule (server/lib/seen.php): a date more than a day ahead of this server's clock is refused and never
// remembered, and one remembered before is not believed. A damaged release-seen.json is kept, not dropped. The release
// and store tools check their own clock before signing. Through PHP with throw-away keys and folders; nothing reaches
// the internet.
// Run: node --test test/b1-dates-ahead.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PHP, extFlags, hasPhp } from './php-bin.ts';
// @ts-expect-error: plain JavaScript tools, no type declarations
import { checkClock } from '../tools/release.mjs';

const root = join(import.meta.dirname, '..');
const noPhp = !hasPhp && 'no PHP';
const { privateKey } = generateKeyPairSync('ed25519');
const jwk = privateKey.export({ format: 'jwk' });
const pk = Buffer.from(jwk.x!, 'base64url').toString('base64');
const sk = Buffer.concat([Buffer.from(jwk.d!, 'base64url'), Buffer.from(jwk.x!, 'base64url')]).toString('base64');
const iso = (hoursFromNow: number) => new Date(Date.now() + hoursFromNow * 3600_000).toISOString();

function php(priv: string, code: string): string {
  const r = spawnSync(PHP, [...extFlags('sodium'), '-d', `error_log=${process.platform === 'win32' ? 'NUL' : '/dev/null'}`, '-r', `require 'server/lib/updater.php'; require 'server/lib/appstore.php'; $priv = getenv('PRIV'); $sk = base64_decode(getenv('SK')); $pk = getenv('PK');
    $note = static function (string $v, string $d) use ($sk): array {
      $p = json_encode(['version' => $v, 'date' => $d, 'notes' => 'x', 'zip' => 'https://127.0.0.1:9/x.zip', 'sha256' => str_repeat('a', 64), 'bytes' => 1]);
      return ['release' => base64_encode($p), 'sig' => base64_encode(sodium_crypto_sign_detached($p, $sk))];
    };
    $try = static function (string $v, string $d) use ($note, $pk, $priv): string {
      try { return 'believed ' . update_read_release($note($v, $d), $pk, $priv)['version']; } catch (RuntimeException $e) { return 'REFUSED ' . $e->getMessage(); }
    };
    $list = static function (int $made) use ($priv): string {
      try { appstore_fresh_enough(['data_dir' => $priv], $made); return 'taken'; } catch (RuntimeException $e) { return 'REFUSED ' . $e->getMessage(); }
    };
    ${code}`], { cwd: root, env: { ...process.env, PRIV: priv.replace(/\\/g, '/'), SK: sk, PK: pk }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}
function inTemp(fn: (priv: string) => void): void {
  const priv = mkdtempSync(join(tmpdir(), 'tomlinos-b1-'));
  try {
    fn(priv);
  } finally {
    rmSync(priv, { recursive: true, force: true });
  }
}
const seenFile = (priv: string) => join(priv, 'update', 'release-seen.json');

test('W23-P1-4: an update note a year ahead is refused, in words naming the clock, and is not remembered', { skip: noPhp }, () => inTemp(priv => {
  const out = php(priv, `echo $try('0.9.0', '${iso(24 * 365)}');`);
  assert.match(out, /^REFUSED The update note offered \(0\.9\.0\) is dated \d{4}-\d\d-\d\d, more than a day ahead of this server's clock \(\d{4}-\d\d-\d\d\), so it was ignored\. If this server's date is wrong, the host can set it right\. Nothing was changed\.$/);
  assert.throws(() => readFileSync(seenFile(priv)), 'nothing remembered');
  // The real note after it is believed.
  assert.equal(php(priv, `echo $try('0.4.0', '${iso(-1)}');`), 'believed 0.4.0');
}));

test('W23-P1-4: a note remembered a year ahead (before this rule) no longer blocks today\'s note; it is replaced', { skip: noPhp }, () => inTemp(priv => {
  mkdirSync(join(priv, 'update'), { recursive: true });
  writeFileSync(seenFile(priv), JSON.stringify({ version: '0.9.0', date: iso(24 * 365) }));
  assert.equal(php(priv, `echo $try('0.4.0', '${iso(-1)}');`), 'believed 0.4.0');
  assert.equal(JSON.parse(readFileSync(seenFile(priv), 'utf8')).version, '0.4.0');
}));

test('a note 12 hours ahead is still taken; an honest older note is still refused as a possible replay', { skip: noPhp }, () => inTemp(priv => {
  assert.equal(php(priv, `echo $try('0.4.1', '${iso(12)}');`), 'believed 0.4.1');
  assert.match(php(priv, `echo $try('0.4.0', '${iso(-48)}');`), /^REFUSED The update note offered \(0\.4\.0, dated .*\) is older than one this server has already seen/);
}));

test('W23-P2-8: a damaged release-seen.json is kept beside it as a .damaged- copy, not dropped', { skip: noPhp }, () => inTemp(priv => {
  mkdirSync(join(priv, 'update'), { recursive: true });
  writeFileSync(seenFile(priv), '{"version":"0.4');
  assert.equal(php(priv, `echo $try('0.4.0', '${iso(-1)}');`), 'believed 0.4.0');
  assert.ok(readdirSync(join(priv, 'update')).some(n => /^release-seen\.damaged-\d+\.json$/.test(n)), 'the damaged copy is kept');
}));

test('W22-P1-2: an app list made a year ahead is refused and not remembered; one remembered ahead is replaced', { skip: noPhp }, () => inTemp(priv => {
  const now = Math.floor(Date.now() / 1000);
  assert.match(php(priv, `echo $list(${now + 365 * 86400});`), /^REFUSED the app list it gave is dated more than a day ahead of this server's clock/);
  assert.throws(() => readFileSync(join(priv, 'appstore-seen.json')), 'nothing remembered');
  writeFileSync(join(priv, 'appstore-seen.json'), JSON.stringify({ made: now + 365 * 86400 }));
  assert.equal(php(priv, `echo $list(${now - 60});`), 'taken');
  assert.equal(JSON.parse(readFileSync(join(priv, 'appstore-seen.json'), 'utf8')).made, now - 60);
  assert.match(php(priv, `echo $list(${now - 3600});`), /^REFUSED the app list it gave is older/, 'the replay guard still holds for honest times');
  assert.equal(php(priv, `echo $list(${now + 12 * 3600});`), 'taken', '12 hours ahead is taken');
}));

test('the release tool refuses to sign while this computer\'s clock is more than five minutes from the network time', () => {
  const now = new Date('2026-12-27T10:00:00Z');
  assert.doesNotThrow(() => checkClock('Sun, 27 Dec 2026 10:03:00 GMT', now));
  assert.throws(() => checkClock('Sun, 27 Dec 2026 11:00:00 GMT', now), /This computer's clock is 60 minutes behind the network time .*Set the clock right, then run this again\. Nothing was signed\./);
  assert.throws(() => checkClock('Sat, 26 Dec 2026 10:00:00 GMT', now), /1440 minutes ahead/);
  assert.throws(() => checkClock(null, now), /could not be checked/);
  const store = readFileSync(join(root, 'tools', 'store-publish.mjs'), 'utf8');
  assert.match(store, /import \{ checkClock, networkTime \} from '\.\/release\.mjs';/);
  assert.match(store, /if \(!out\) checkClock\(await networkTime\(\)/, 'the store tool checks too (not for a test folder)');
});
