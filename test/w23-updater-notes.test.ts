// The System update's server side (server/lib/updater.php), run through PHP with a throw-away Ed25519 key and a temp
// private folder; nothing reaches the internet. W23-P1-6: a VERSION file starting with a byte-order mark made every
// release, older ones too, look newer. W23-P2-7: a newer note dated with the day only was refused as older than a full
// time on the same day. W23-P2-3: a feed answering 500 was said to have "no update note yet".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PHP, extFlags, hasPhp } from './php-bin.ts';

const root = join(import.meta.dirname, '..');
const noPhp = !hasPhp && 'no PHP';
const { privateKey } = generateKeyPairSync('ed25519');
const jwk = privateKey.export({ format: 'jwk' });
const pk = Buffer.from(jwk.x!, 'base64url').toString('base64');
const sk = Buffer.concat([Buffer.from(jwk.d!, 'base64url'), Buffer.from(jwk.x!, 'base64url')]).toString('base64');

function php(priv: string, code: string): string {
  const r = spawnSync(PHP, [...extFlags('sodium'), '-r', `require 'server/lib/updater.php'; $priv = getenv('PRIV'); $sk = base64_decode(getenv('SK')); $pk = getenv('PK');
    $note = static function (string $v, string $d) use ($sk): array {
      $p = json_encode(['version' => $v, 'date' => $d, 'notes' => 'x', 'zip' => 'https://127.0.0.1:9/x.zip', 'sha256' => str_repeat('a', 64), 'bytes' => 1]);
      return ['release' => base64_encode($p), 'sig' => base64_encode(sodium_crypto_sign_detached($p, $sk))];
    };
    $try = static function (string $v, string $d) use ($note, $pk, $priv): string {
      try { return 'believed ' . update_read_release($note($v, $d), $pk, $priv)['version']; } catch (RuntimeException $e) { return 'REFUSED ' . $e->getMessage(); }
    };
    ${code}`], { cwd: root, env: { ...process.env, PRIV: priv.replace(/\\/g, '/'), SK: sk, PK: pk }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}

test('W23-P1-6: a VERSION file with a byte-order mark reads as its version, so an older release is not offered', { skip: noPhp }, () => {
  const priv = mkdtempSync(join(tmpdir(), 'tomlinos-w23-'));
  try {
    writeFileSync(join(priv, 'VERSION'), '\uFEFF0.5.0\r\n');
    assert.equal(php(priv, `$c = update_current_version($priv); echo json_encode([$c, update_newer('0.4.0', $c), update_newer('0.5.1', $c)]);`), '["0.5.0",false,true]');
  } finally {
    rmSync(priv, { recursive: true, force: true });
  }
});

test('W23-P2-7: a newer note dated with the day only is believed after a full time on the same day; an older day is still refused', { skip: noPhp }, () => {
  const priv = mkdtempSync(join(tmpdir(), 'tomlinos-w23-'));
  try {
    assert.equal(php(priv, `echo $try('0.4.0', '2026-01-28T10:00:00Z'), "\\n", $try('0.4.1', '2026-01-28'), "\\n", $try('0.4.2', '2026-01-27');`),
      'believed 0.4.0\nbelieved 0.4.1\nREFUSED The update note offered (0.4.2, dated 2026-01-27) is older than one this server has already seen (0.4.0, dated 2026-01-28), so it was ignored: it may be a replayed copy. Nothing was changed.');
  } finally {
    rmSync(priv, { recursive: true, force: true });
  }
});

test('W23-P2-3: a feed that answers 500 is said to be failing, not to have no update note yet', { skip: noPhp }, () => {
  const priv = mkdtempSync(join(tmpdir(), 'tomlinos-w23-'));
  try {
    assert.equal(php(priv, `echo update_feed_words(404), "\\n", update_feed_words(500);`),
      'The update address has no update note yet (it answered 404). Nothing was changed.\nThe update address could not give its update note just now (it answered 500). Try again later. Nothing was changed.');
  } finally {
    rmSync(priv, { recursive: true, force: true });
  }
});
