// CC35: "Suggest one" gives six words and a two-digit number (about 50 bits), as it can be the password that wraps the
// file key; it still fits the server's limit and reads as strong (src/auth/password.ts).
// Run: node --test test/cc35-suggest-password.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { passwordVerdict, SUGGESTED_WORDS, suggestPassword } from '../src/auth/password.ts';

test('CC35: a suggested password is six words and a number, about 50 bits', () => {
  assert.equal(SUGGESTED_WORDS, 6);
  assert.ok(SUGGESTED_WORDS * Math.log2(160) + Math.log2(90) > 49);
  const seen = new Set<string>();
  for (let i = 0; i < 200; i++) {
    const p = suggestPassword();
    assert.match(p, /^([a-z]+-){6}[1-9][0-9]$/, p);
    // The server takes up to 1024 bytes; the longest words make about 70 characters.
    assert.ok(p.length <= 72, p);
    assert.equal(passwordVerdict(p, 'kim').level, 3, p);
    seen.add(p);
  }
  assert.equal(seen.size, 200);
});
