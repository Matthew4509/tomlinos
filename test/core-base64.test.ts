// The one base64 helper every app uses (src/core/base64.ts): plain and url-safe, in pieces so a large input does not
// throw, checked against Node's own base64.
// Run: node --test test/core-base64.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fromBase64, toBase64 } from '../src/core/base64.ts';

test('base64 there and back matches Node, for nothing, a few bytes and five megabytes', () => {
  for (const n of [0, 1, 2, 3, 255, 5 * 1024 * 1024]) {
    const bytes = new Uint8Array(n).map((_, i) => (i * 131 + 7) & 255);
    const text = toBase64(bytes);
    assert.equal(text, Buffer.from(bytes).toString('base64'), `${n} bytes`);
    assert.deepEqual(fromBase64(text), bytes);
  }
});

test('the url-safe form uses - and _, leaves out the padding, and reads back', () => {
  const bytes = new Uint8Array([0xfb, 0xff, 0xbf, 0x00, 0x3e]);
  const text = toBase64(bytes, true);
  assert.equal(text, Buffer.from(bytes).toString('base64url'));
  assert.doesNotMatch(text, /[+/=]/);
  assert.deepEqual(fromBase64(text, true), bytes);
  assert.throws(() => fromBase64('not base64!'));
});
