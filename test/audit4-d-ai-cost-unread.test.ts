// Owner's decision on a cost that cannot be read: it is booked at that request's set-aside, as before. With no set-aside
// to go by, it is booked at the most that request could cost (model price times its max tokens, the same sum the
// set-aside uses, passed in as "worst"); only when even that is unknown, at the ceiling, which uses up the month.
// PHP only, no server and no network. Needs PHP (PHP_BIN, or php on the PATH).
//   node --test test/audit4-d-ai-cost-unread.test.ts
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PHP, extFlags, hasPhp } from './php-bin.ts';

const root = mkdtempSync(join(process.env.AUDIT_TMP ?? tmpdir(), 'audit4-d-ai-unread-'));
const FLAGS = [...extFlags('openssl', 'curl', 'mbstring'), '-d', 'opcache.enable=0', '-d', 'display_errors=0'];
const skip = !hasPhp;
const phpRun = (code: string): any => {
  const dir = mkdtempSync(join(root, 'unit-'));
  const r = spawnSync(PHP, [...FLAGS, '-r', `require 'server/lib/http.php'; require 'server/lib/auth.php'; require 'server/lib/claude.php'; require 'server/lib/openrouter.php'; $d = $argv[1]; ${code}`, dir], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  return JSON.parse(r.stdout);
};
after(() => rmSync(root, { recursive: true, force: true }));

test('a cost that cannot be read is booked at its set-aside, as before', { skip }, () => {
  const r = phpRun(`
    $a = ai_reserve($d, 'u1', 500, 400000, null);
    echo json_encode(['booked' => ai_book($d, 'u1', $a, ['model' => 'claude-haiku-4-5', 'in' => 0, 'out' => 0, 'cost' => -1, 'worst' => 999]), 'spent' => ai_ledger_read($d, 'u1', ai_month())['spent']]);`);
  assert.equal(r.booked, 400000);
  assert.equal(r.spent, 400000);
});

test('with no set-aside found, it is booked at the most that request could cost, not the ceiling, and the month stays open', { skip }, () => {
  const r = phpRun(`
    $worst = ai_worst_micro('claude-haiku-4-5', 1000);
    $booked = ai_book($d, 'u1', 'no-such-set-aside', ['model' => 'claude-haiku-4-5', 'in' => 0, 'out' => 0, 'cost' => -1, 'worst' => $worst]);
    $l = ai_ledger_read($d, 'u1', ai_month());
    echo json_encode(['worst' => $worst, 'booked' => $booked, 'spent' => $l['spent'], 'note' => end($l['log'])['note'] ?? '', 'kept' => array_key_exists('worst', end($l['log'])), 'next' => ai_reserve($d, 'u1', 500, $worst) !== null]);`);
  assert.equal(r.worst, 700 * 1 + 8000 * 5, 'the set-aside sum: input counted generously plus a full answer');
  assert.equal(r.booked, r.worst);
  assert.equal(r.spent, r.worst);
  assert.match(r.note, /could not be read/);
  assert.equal(r.kept, false, 'the worst figure is not written into the log as a field of its own');
  assert.equal(r.next, true, 'one glitch does not end the month');
});

test('only when even the most it could cost is unknown is it booked at the ceiling', { skip }, () => {
  const r = phpRun(`
    $booked = ai_book($d, 'u1', 'no-such-set-aside', ['model' => 'claude-haiku-4-5', 'in' => 0, 'out' => 0, 'cost' => -1]);
    $bad = ai_book($d, 'u2', 'no-such-set-aside', ['model' => 'claude-haiku-4-5', 'in' => 0, 'out' => 0, 'cost' => -1, 'worst' => -5]);
    echo json_encode(['booked' => $booked, 'bad' => $bad, 'ceiling' => AI_COST_CEILING]);`);
  assert.equal(r.booked, r.ceiling);
  assert.equal(r.bad, r.ceiling, 'a worst figure below nothing is unknown too');
});
