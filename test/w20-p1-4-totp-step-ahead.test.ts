// W20-P1-4 (My account walk): a two-step step marked used a year ahead (a clock that once ran fast, or an imported
// users.json) no longer refuses every right code for a year. A code already used is still refused.
// Needs PHP: set PHP_BIN, or have "php" on the PATH. Run: node --test test/w20-p1-4-totp-step-ahead.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { PHP, hasPhp } from './php-bin.ts';

const php = (code: string) => spawnSync(PHP, ['-r', `require 'server/lib/http.php'; require 'server/lib/auth.php'; ${code}`], { encoding: 'utf8' });

test('W20-P1-4: a used step a year ahead of the clock is not believed, so the right code works; a step just used still blocks its code', { skip: !hasPhp && 'no PHP' }, () => {
  const r = php(`
    $secret = auth_base32_encode('12345678901234567890');
    $key = auth_base32_decode($secret);
    $now = 1800000000;
    $step = intdiv($now, AUTH_TOTP_STEP);
    $code = auth_totp($key, $step);
    $ahead = $step + intdiv(365 * 86400, AUTH_TOTP_STEP);
    echo json_encode([
      'ahead' => auth_totp_check($secret, $code, $ahead, $now),
      'used' => auth_totp_check($secret, $code, $step, $now),
      'fresh' => auth_totp_check($secret, $code, $step - 5, $now),
      'nearAhead' => auth_totp_check($secret, $code, $step + 2, $now),
      'believed' => auth_totp_last($step + 2, $now),
      'notBelieved' => auth_totp_last($ahead, $now),
    ]);`);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const out = JSON.parse(r.stdout);
  const step = Math.floor(1800000000 / 30);
  assert.equal(out.ahead, step, 'the right code is taken');
  assert.equal(out.used, null, 'a code already used is refused');
  assert.equal(out.fresh, step);
  // A step a little ahead (a phone a minute fast used the next code) is still believed, so its code cannot be used twice.
  assert.equal(out.nearAhead, null);
  assert.equal(out.believed, step + 2);
  assert.equal(out.notBelieved, 0);
});
