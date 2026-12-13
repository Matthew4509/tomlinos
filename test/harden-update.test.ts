// Hardening checks for System update (server/lib/updater.php), run by PHP directly on throw-away folders: a release note
// with a changed byte, a wrong signature, a zip address that is not https, a bad fingerprint or version, and a lower
// version are each refused with plain words; a zip whose entries climb out of their folders or are links unpacks nothing
// outside the two folders, and a link is never made. (A replayed older note: test/robust-update.test.ts. Entry names:
// test/updater.test.ts.)
// Needs PHP with sodium and zip (PHP_BIN, or php on the PATH).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PHP, extFlags, hasPhp } from './php-bin.ts';
import { tempDir } from './tmp.ts';

const root = join(import.meta.dirname, '..');
const noPhp = !hasPhp && 'no PHP';

function php(code: string, env: Record<string, string> = {}): string {
  const r = spawnSync(PHP, [...extFlags('sodium', 'zip'), '-r', `require 'server/lib/updater.php'; ${code}`], { cwd: root, env: { ...process.env, ...env }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  return r.stdout.trim();
}

test('H6.1 a release note with a changed byte, a wrong signature, an http zip, a bad fingerprint or a bad version is refused with plain words', { skip: noPhp }, () => {
  const priv = tempDir('tomlinos-harden-update-');
  const out = JSON.parse(php(`
$kp = sodium_crypto_sign_keypair(); $pk = base64_encode(sodium_crypto_sign_publickey($kp)); $sk = sodium_crypto_sign_secretkey($kp);
$other = sodium_crypto_sign_secretkey(sodium_crypto_sign_keypair());
$body = fn (array $over) => json_encode($over + ['version' => '9.0.0', 'date' => '2026-12-13', 'notes' => '', 'zip' => 'https://x.test/r.zip', 'sha256' => str_repeat('a', 64), 'bytes' => 1]);
$note = fn (string $b, string $key) => ['release' => base64_encode($b), 'sig' => base64_encode(sodium_crypto_sign_detached($b, $key))];
$try = function (array $n) use ($pk) { try { return update_read_release($n, $pk, getenv('PRIV'))['version']; } catch (RuntimeException $e) { return 'ERR ' . $e->getMessage(); } };
$good = $note($body([]), $sk);
$flip = $good; $raw = base64_decode($flip['release']); $raw[5] = $raw[5] === 'x' ? 'y' : 'x'; $flip['release'] = base64_encode($raw);
$sigFlip = $good; $s = base64_decode($sigFlip['sig']); $s[0] = chr(ord($s[0]) ^ 1); $sigFlip['sig'] = base64_encode($s);
echo json_encode([
  'good' => $try($good),
  'changedByte' => $try($flip),
  'changedSig' => $try($sigFlip),
  'otherKey' => $try($note($body([]), $other)),
  'noSig' => $try(['release' => $good['release']]),
  'httpZip' => $try($note($body(['zip' => 'http://x.test/r.zip']), $sk)),
  'fileZip' => $try($note($body(['zip' => 'file:///etc/passwd']), $sk)),
  'badSha' => $try($note($body(['sha256' => 'abc']), $sk)),
  'badVersion' => $try($note($body(['version' => '9.0.0; rm -rf']), $sk)),
  'lower' => update_newer('0.2.3', '0.2.5') ? 'newer' : 'not newer',
  'same' => update_newer('0.2.5', '0.2.5') ? 'newer' : 'not newer',
  'higher' => update_newer('0.2.10', '0.2.5') ? 'newer' : 'not newer',
]);`, { PRIV: priv }));
  assert.equal(out.good, '9.0.0', 'a well-signed note is believed');
  for (const k of ['changedByte', 'changedSig', 'otherKey', 'noSig']) assert.match(out[k], /^ERR The update note is not signed by TOMLIN OS/, k);
  for (const k of ['httpZip', 'fileZip', 'badSha', 'badVersion']) assert.match(out[k], /^ERR The update note could not be read/, k);
  assert.deepEqual([out.lower, out.same, out.higher], ['not newer', 'not newer', 'newer'], 'only a higher version counts as an update (0.2.10 is above 0.2.5)');
});

test('H6.2 a zip with entries that climb out, absolute paths, a drive name, or links: nothing lands outside the two folders, and no link is made', { skip: noPhp }, () => {
  const base = tempDir('tomlinos-harden-update-');
  const priv = join(base, 'tomlinos');
  const web = join(base, 'public_html');
  mkdirSync(priv, { recursive: true });
  mkdirSync(web, { recursive: true });
  writeFileSync(join(priv, 'VERSION'), '0.1.0\n');
  const zip = join(base, 'r.zip');
  // Links as a Unix zip marks them: the entry's mode in the external attributes (S_IFLNK), its bytes the link's target.
  php(`$z = new ZipArchive(); $z->open(getenv('ZIP'), ZipArchive::CREATE);
$z->addFromString('tomlinos/VERSION', "0.2.0\\n");
foreach (['../escape.txt', 'public_html/../escape2.txt', '/abs.txt', 'C:/drive.txt', 'tomlinos/../../escape3.txt', 'public_html/ok.txt'] as $n) { $z->addFromString($n, 'bytes of ' . $n); }
foreach (['public_html/link-out' => '../../outside', 'tomlinos/lib/link-etc' => '/etc/passwd'] as $n => $to) { $z->addFromString($n, $to); $z->setExternalAttributesName($n, ZipArchive::OPSYS_UNIX, (0120777 << 16)); }
$z->close();`, { ZIP: zip });
  const r = php(`try { echo update_locked(fn ($d) => update_apply_zip(getenv('ZIP'), getenv('WEB'), $d, getenv('PRIV')), getenv('PRIV')); } catch (RuntimeException $e) { echo 'ERR ', $e->getMessage(); }`, { ZIP: zip, WEB: web, PRIV: priv });
  assert.equal(r, '0.2.0', r);
  assert.equal(readFileSync(join(web, 'ok.txt'), 'utf8'), 'bytes of public_html/ok.txt');
  // Nothing beside the two folders but what was there (the zip itself).
  assert.deepEqual(readdirSync(base).sort(), ['public_html', 'r.zip', 'tomlinos']);
  for (const p of [join(web, 'link-out'), join(priv, 'lib', 'link-etc')]) {
    if (existsSync(p)) assert.ok(!lstatSync(p).isSymbolicLink(), `${p} was made a link`);
  }
});
