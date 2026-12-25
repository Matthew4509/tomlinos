// Server tidy-ups from the code review (group 2, agent D), checked by running PHP on its own (no server, no port).
// T-server-lib-12: the AI cost book, the key sealing and the streamed-answer reader are their own files, so OpenRouter
// no longer loads the Claude file (and Anthropic's library) to use them.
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
