// toB64 in src/auth/vault.ts. Spreading every byte into one String.fromCharCode call passes each byte as an argument,
// and past some hundred thousand arguments the call throws ("Maximum call stack size exceeded"). Only small keys go
// through it today; it is done in pieces, as chat's and Mail's own base64 already are, so a bigger input cannot break it.
// Run: node --test test/vault-b64.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fromB64, toB64 } from '../src/auth/vault.ts';

test('toB64 turns a large buffer into base64 without throwing, and fromB64 gives it back', () => {
  const bytes = new Uint8Array(1024 * 1024 + 7);
  for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 31) & 255;
  const s = toB64(bytes);
  assert.equal(s, Buffer.from(bytes).toString('base64'));
  assert.deepEqual(fromB64(s), bytes);
});

test('toB64 of small and empty inputs is unchanged', () => {
  assert.equal(toB64(new Uint8Array()), '');
  assert.equal(toB64(new Uint8Array([0, 255, 16])), 'AP8Q');
});
