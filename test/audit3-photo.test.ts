// Round-3 audit of what Photo Editor and Pictures rely on before a picture is decoded or saved over
// (src/core/imagesize.ts, src/apps/photoedit/fileinfo.ts, src/apps/photoedit/ora.ts), without a browser.
// The P0 faults found need the real editor and are in test/browser-audit3-photo.mjs; here the P1 and P2 faults are
// marked todo, and the other tests guard what already holds.
// Run: node --test test/audit3-photo.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { imageSize, pictureTooBig, MAX_PICTURE_PIXELS } from '../src/core/imagesize.ts';
import { factsOf, lostBySaving } from '../src/apps/photoedit/fileinfo.ts';
import { readStack, OraProblem } from '../src/apps/photoedit/ora.ts';

const CRC = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (b: Uint8Array) => {
  let c = 0xffffffff;
  for (const x of b) c = CRC[(c ^ x) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function chunk(type: string, data: Uint8Array): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'latin1');
  Buffer.from(data).copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}
function png(w: number, h: number, extra: Buffer[] = []): Uint8Array {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = Buffer.alloc(h * (1 + w * 4));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), ...extra, chunk('IDAT', deflateSync(raw)), chunk('IEND', new Uint8Array())]);
}
/** A GIF whose logical screen is sw x sh, with one image descriptor per entry of `frames` (each [w, h]). The pixel
 *  data is a stub: only the sizes matter to the header checks. */
function gif(sw: number, sh: number, frames: Array<[number, number]>): Uint8Array {
  const parts: number[] = [...Buffer.from('GIF89a', 'latin1'), sw & 255, sw >> 8, sh & 255, sh >> 8, 0x80, 0, 0, 0, 0, 0, 255, 255, 255];
  for (const [w, h] of frames) {
    parts.push(0x21, 0xf9, 4, 0, 10, 0, 0, 0);
    parts.push(0x2c, 0, 0, 0, 0, w & 255, w >> 8, h & 255, h >> 8, 0);
    parts.push(2, 2, 0x44, 0x01, 0);
  }
  parts.push(0x3b);
  return Uint8Array.from(parts);
}

// PHO3-P1-1: imagesize.ts:23-25 reads a GIF's size from its logical screen only. Chrome grows the picture to the first
// frame's own size, so a 1 x 1 screen holding a 20,000 x 20,000 frame passes the 50-million-pixel check: Pictures
// showed it (400 million pixels) and Photo Editor decoded all of it (1.6 GB) before refusing it. [ran in Chrome]
test('PHO3-P1-1 a GIF whose frame is bigger than its 1 x 1 screen is refused from its header like any huge picture', { todo: 'P1' }, () => {
  const g = gif(1, 1, [[20000, 20000]]);
  assert.ok(pictureTooBig(g), `read as ${JSON.stringify(imageSize(g))}`);
});

test('a GIF that says so on its screen is refused before decoding (guard)', () => {
  assert.ok(pictureTooBig(gif(20000, 20000, [[1, 1]])));
  assert.equal(pictureTooBig(gif(100, 60, [[100, 60]])), null);
});

// PHO3-P2-1: fileinfo.ts:103-108 reads PNG, JPEG and WebP only, so a moving GIF opened in Photo Editor gets no
// "moves: first frame only" note (photoedit.ts:597). Saving over a GIF is never offered, so nothing is lost on disk.
test('PHO3-P2-1 a moving GIF is known to move, as a moving PNG or WebP is', { todo: 'P2' }, () => {
  assert.equal(factsOf(gif(2, 2, [[2, 2], [2, 2]])).animated, true);
});

// PHO3-P2-2: a PNG with a gamma note (gAMA) is shown by Chrome with that gamma applied; Photo Editor saves the
// corrected values with no note, so every pixel value in the file changes (16 became 71 for a gamma of 1.0 [ran]).
// It looks the same in a browser; programs that ignore gamma show it brighter. The losses list names colour profiles
// (iCCP) only.
test('PHO3-P2-2 a PNG with a gamma note counts that note as lost by saving over it', { todo: 'P2' }, () => {
  const gama = Buffer.alloc(4);
  gama.writeUInt32BE(100000);
  assert.ok(lostBySaving(factsOf(png(2, 2, [chunk('gAMA', gama)]))).length > 0);
});

test('a photo with camera details (EXIF) is known to hold what saving over it takes out (guard)', () => {
  const tiff = Buffer.from([0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 0, 0, 0, 0, 0]);
  const body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe1, (body.length + 2) >> 8, (body.length + 2) & 255]), body, Buffer.from([0xff, 0xd9])]);
  assert.equal(factsOf(jpeg).details, true);
  assert.ok(lostBySaving(factsOf(jpeg)).some(s => /place it was taken/.test(s)));
});

test('the picture cap is the one the help text and the dialogs name (guard)', () => {
  assert.equal(MAX_PICTURE_PIXELS, 50_000_000);
  const head = Buffer.from(png(1, 1));
  head.writeUInt32BE(10000, 16);
  head.writeUInt32BE(5001, 20);
  assert.ok(pictureTooBig(head), 'just over 50 million pixels');
  head.writeUInt32BE(5000, 20);
  assert.equal(pictureTooBig(head), null, 'exactly 50 million pixels');
});

test('a hostile stack.xml (200,000 nested groups, 40,000 layers, a DTD) is refused in words within two seconds (guard)', () => {
  const cases = [
    '<image w="10" h="10"><stack>' + '<stack>'.repeat(200000) + '</stack>'.repeat(200000) + '</stack></image>',
    '<image w="10" h="10"><stack>' + '<layer src="a.png"/>'.repeat(40000) + '</stack></image>',
    '<!DOCTYPE x [<!ENTITY a "aaaaaaaaaa">]><image w="10" h="10"><stack><layer name="&a;" src="a.png"/></stack></image>',
  ];
  for (const xml of cases) {
    const t0 = Date.now();
    assert.throws(() => readStack(xml), OraProblem);
    assert.ok(Date.now() - t0 < 2000, `took ${Date.now() - t0} ms`);
  }
});
