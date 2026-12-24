// Photo Editor and Pictures, audit round 4, PHO4-P2-1: the size guard reads every entry of an icon file, not only the
// first 256 (the browser may show any of them). PHO4-P2-2 (a filter window's Cancel seemed to change a see-through
// picture) is checked in a real browser by test/browser-audit4-p2-apps.mjs.
// Run: node --test test/audit4-p2-photo.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { imageSize, pictureTooBig } from '../src/core/imagesize.ts';

function pngHeader(w: number, h: number): Uint8Array {
  const b = new Uint8Array(33);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(b.buffer).setUint32(16, w);
  new DataView(b.buffer).setUint32(20, h);
  b[24] = 8;
  b[25] = 6;
  return b;
}

/** An icon file with n entries; only the last one points at a PNG of w x h, the others are small and point nowhere. */
function ico(n: number, w: number, h: number): Uint8Array {
  const big = pngHeader(w, h);
  const out = new Uint8Array(6 + 16 * n + big.length);
  const v = new DataView(out.buffer);
  v.setUint16(2, 1, true);
  v.setUint16(4, n, true);
  for (let i = 0; i < n; i++) {
    const e = 6 + 16 * i;
    out[e] = 16;
    out[e + 1] = 16;
    v.setUint32(e + 8, big.length, true);
    v.setUint32(e + 12, i === n - 1 ? 6 + 16 * n : out.length + 100, true);
  }
  out.set(big, 6 + 16 * n);
  return out;
}

test('PHO4-P2-1: an icon with more than 256 entries whose last one is a 60,000 x 60,000 PNG is refused before decoding', () => {
  for (const n of [257, 300, 4000]) {
    assert.deepEqual(imageSize(ico(n, 60000, 60000)), { width: 60000, height: 60000 }, `${n} entries`);
    assert.ok(pictureTooBig(ico(n, 60000, 60000)), `${n} entries`);
  }
  // An icon of ordinary sizes still opens, and the entry count cannot run past the end of the file.
  assert.equal(pictureTooBig(ico(300, 256, 256)), null);
  const cut = ico(300, 60000, 60000).subarray(0, 6 + 16 * 10);
  assert.deepEqual(imageSize(cut), { width: 16, height: 16 });
});
