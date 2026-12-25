// Server tidy-ups from the code review (group 2, agent D), checked by running PHP on its own (no server, no port).
// T-server-lib-12: the AI cost book, the key sealing and the streamed-answer reader are their own files, so OpenRouter
// no longer loads the Claude file (and Anthropic's library) to use them.
// T-server-lib-4: the brakes (rates.json) have a lock of their own, apart from the accounts lock.
// T-server-api-9: chat's and the TOMLIN link's rules live in lib/chat.php and lib/tomlin.php, apart from their doors.
// Run: node --test test/p3-server-d.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { PHP, extFlags, hasPhp } from './php-bin.ts';

const noPhp = !hasPhp && 'no PHP';
const php = (code: string) => spawnSync(PHP, [...extFlags('openssl'), '-r', code], { encoding: 'utf8' });

test('T-server-lib-12: OpenRouter loads the shared cost book and stream reader, not the Claude file', { skip: noPhp }, () => {
  const r = php(`require 'server/lib/http.php'; require 'server/lib/auth.php'; require 'server/lib/openrouter.php';
    echo json_encode([function_exists('ai_book'), function_exists('ai_seal'), class_exists('AiStreamingBody'), function_exists('ai_client'), defined('AI_MODELS'), class_exists('Anthropic\\\\Client', false)]);`);
  assert.equal(r.status, 0, r.stderr || r.stdout);
  assert.deepEqual(JSON.parse(r.stdout), [true, true, true, false, false, false]);
  const both = php(`require 'server/lib/http.php'; require 'server/lib/auth.php'; require 'server/lib/claude.php'; require 'server/lib/openrouter.php'; echo function_exists('ai_client') && function_exists('or_settings') ? 'ok' : 'no';`);
  assert.equal(both.stdout, 'ok', both.stderr || 'both keys load together');
  assert.doesNotMatch(readFileSync('server/lib/openrouter.php', 'utf8'), /claude\.php/);
});

test('T-server-lib-4: a brake is counted while another program holds the accounts lock (rates.json has its own lock)', { skip: noPhp }, async () => {
  const { spawn } = await import('node:child_process');
  const { tempDir } = await import('./tmp.ts');
  const dir = tempDir('tomlinos-rates-');
  const libs = `require 'server/lib/http.php'; require 'server/lib/auth.php'; require 'server/lib/outbound.php'; $d = $argv[1];`;
  // One PHP holds the accounts lock for three seconds; the brake beside it must not wait for it.
  const holder = spawn(PHP, ['-r', `${libs} auth_locked($d, function () { echo "held\\n"; sleep(3); });`, dir], { stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise<void>(resolve => holder.stdout!.once('data', () => resolve()));
  const started = Date.now();
  const r = spawnSync(PHP, ['-r', `${libs} echo json_encode([rate_take($d, 'u1', 'test', 2, 60), rate_take($d, 'u1', 'test', 2, 60), rate_take($d, 'u1', 'test', 2, 60) > 0]);`, dir], { encoding: 'utf8' });
  const took = Date.now() - started;
  await new Promise(resolve => holder.once('exit', resolve));
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), [0, 0, true], 'two uses counted, the third held back');
  assert.ok(took < 2500, `the brake waited ${took} ms for the accounts lock`);
});

test('T-server-api-9: chat\'s and the TOMLIN link\'s rules load on their own, without a request, so they can be tested alone', { skip: noPhp }, () => {
  // chat_trim_fair keeps a conversation under its limits by dropping the oldest messages first.
  const r = php(`require 'server/lib/http.php'; require 'server/lib/auth.php'; require 'server/lib/outbound.php'; require 'server/lib/chat.php'; require 'server/lib/tomlin.php';
    $m = []; for ($i = 1; $i <= CHAT_KEEP + 3; $i++) { $m[] = ['id' => $i, 'from' => 'a', 'ct' => 'x', 'at' => $i]; }
    $kept = chat_trim_fair($m);
    echo json_encode([count($kept) <= CHAT_KEEP, end($kept)['id'], function_exists('tomlin_hold'), tomlin_name('home-pc')]);`);
  assert.equal(r.status, 0, r.stderr || r.stdout);
  const [under, newest, hold] = JSON.parse(r.stdout);
  assert.equal(under, true);
  assert.equal(newest, 5003, 'the newest message is kept');
  assert.equal(hold, true);
  for (const door of ['chat', 'tomlin']) assert.match(readFileSync(`server/api/${door}.php`, 'utf8'), new RegExp(`require __DIR__ \\. '/\\.\\./lib/${door}\\.php';`));
});
