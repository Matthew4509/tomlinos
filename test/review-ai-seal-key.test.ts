// The server's AI sealing key (data/accounts/ai-seal.key, which locks each person's saved Anthropic and OpenRouter
// key) is made once and never replaced: one that is there but cannot be read just now (held by a scanner or a backup)
// or is damaged is refused with words, as the accounts pepper is. Replaced, every saved key stopped opening.
// Needs PHP with openssl (PHP_BIN, or php on the PATH). Run: node --test test/review-ai-seal-key.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PHP, extFlags, hasPhp } from './php-bin.ts';
import { tempDir } from './tmp.ts';

const root = join(import.meta.dirname, '..');
const skip = !hasPhp && 'no PHP';

/** Seals "secret" and opens it again (or says what went wrong), in a fresh PHP each time. */
function sealOpen(dir: string, sealed = ''): string {
  const code = `require 'server/lib/http.php'; require 'server/lib/auth.php'; require 'server/lib/claude.php';
try { $s = $argv[2] !== '' ? $argv[2] : ai_seal($argv[1], 'u1', 'secret'); echo json_encode(['sealed' => $s, 'open' => ai_open($argv[1], 'u1', $s)]); }
catch (Throwable $e) { echo json_encode(['error' => get_class($e) . ': ' . $e->getMessage()]); }`;
  const r = spawnSync(PHP, [...extFlags('openssl'), '-d', 'display_errors=0', '-r', code, dir, sealed], { cwd: root, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
}

test('the sealing key is made once, and the same key opens what it sealed in a later request', { skip }, () => {
  const dir = tempDir('tomlinos-seal-');
  const first = JSON.parse(sealOpen(dir));
  assert.equal(first.open, 'secret');
  const keyFile = join(dir, 'accounts', 'ai-seal.key');
  const key = readFileSync(keyFile, 'utf8');
  assert.match(key, /^[0-9a-f]{64}$/);
  assert.equal(JSON.parse(sealOpen(dir, first.sealed)).open, 'secret', 'a later request opens it');
  // A line ending added by an editor is fine.
  writeFileSync(keyFile, `${key}\r\n`);
  assert.equal(JSON.parse(sealOpen(dir, first.sealed)).open, 'secret');
});

test('a sealing key that cannot be read just now is refused, never replaced', { skip }, () => {
  const dir = tempDir('tomlinos-seal-');
  const sealed = JSON.parse(sealOpen(dir)).sealed;
  const keyFile = join(dir, 'accounts', 'ai-seal.key');
  const key = readFileSync(keyFile, 'utf8');
  // Unreadable stands in here as a folder of that name: there, but file_get_contents fails on it.
  rmSync(keyFile);
  mkdirSync(keyFile);
  const out = JSON.parse(sealOpen(dir, sealed));
  assert.match(out.error ?? '', /AiSealKeyUnreadable: .*cannot be read just now/, JSON.stringify(out));
  rmSync(keyFile, { recursive: true });
  writeFileSync(keyFile, key);
  assert.equal(JSON.parse(sealOpen(dir, sealed)).open, 'secret', 'the person\'s saved key still opens once the file reads again');
});

test('a damaged sealing key is refused with words, and left as it is for a backup to be put back', { skip }, () => {
  const dir = tempDir('tomlinos-seal-');
  JSON.parse(sealOpen(dir));
  const keyFile = join(dir, 'accounts', 'ai-seal.key');
  writeFileSync(keyFile, 'abc');
  const out = JSON.parse(sealOpen(dir));
  assert.match(out.error ?? '', /AiSealKeyDamaged: .*ai-seal\.key\) is damaged/, JSON.stringify(out));
  assert.equal(readFileSync(keyFile, 'utf8'), 'abc', 'not replaced');
  assert.ok(existsSync(keyFile));
});

test('the AI pages answer a held or damaged sealing key in words: "try again" (503), or what the owner puts back', { skip }, () => {
  const code = `require 'server/lib/http.php'; require 'server/lib/auth.php'; require 'server/lib/claude.php';
echo json_encode([ai_seal_key_answer(new AiSealKeyUnreadable('x')), ai_seal_key_answer(new AiSealKeyDamaged('x')), new AiSealKeyUnreadable('x') instanceof JsonFileUnreadable]);`;
  const r = spawnSync(PHP, [...extFlags('openssl'), '-d', 'display_errors=0', '-r', code], { cwd: root, encoding: 'utf8' });
  const [held, damaged, isHeld] = JSON.parse(r.stdout);
  assert.equal(held[0], 503);
  assert.match(held[1], /Try again/);
  assert.equal(damaged[0], 500);
  assert.match(damaged[1], /puts back data\/accounts\/ai-seal\.key from a backup/);
  assert.equal(isHeld, true, 'a held key is a held file, as every other one');
  for (const page of ['ai.php', 'openrouter.php']) {
    const src = readFileSync(join(root, 'server', 'api', page), 'utf8');
    assert.equal(src.match(/catch \(AiSealKeyUnreadable\|AiSealKeyDamaged \$e\)/g)?.length, 2, `${page}: both the save and the open answer in words`);
  }
});
