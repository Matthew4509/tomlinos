// W7-P2-2: a PNG or GIF that stops before its end mark (a PNG's IEND part, a GIF's closing byte) is known to be cut
// short, so Photo Editor says so when it opens and a Save over it asks first. A whole file says nothing; JPEG, which
// often carries extra bytes or none, is left alone. No browser needed.
// Run: node --test test/w7-p2-2-cut-short-picture.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { factsOf, lostBySaving, openedFile, overOpened } from '../src/apps/photoedit/fileinfo.ts';

const enc = (t: string) => [...t].map(c => c.charCodeAt(0));
const be32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];

function pngFile(): Uint8Array {
  const out = [0x89, ...enc('PNG\r\n\x1a\n')];
  const chunk = (type: string, data: number[]) => out.push(...be32(data.length), ...enc(type), ...data, 0, 0, 0, 0);
  chunk('IHDR', [...be32(16), ...be32(16), 8, 6, 0, 0, 0]);
  chunk('IDAT', Array(200).fill(7));
  chunk('IEND', []);
  return Uint8Array.from(out);
}

function gifFile(frames: number): Uint8Array {
  const parts: number[] = [...enc('GIF89a'), 2, 0, 2, 0, 0x80, 0, 0, 0, 0, 0, 255, 255, 255];
  for (let i = 0; i < frames; i++) {
    parts.push(0x21, 0xf9, 4, 0, 10, 0, 0, 0);
    parts.push(0x2c, 0, 0, 0, 0, 2, 0, 2, 0, 0);
    parts.push(2, 2, 0x44, 0x01, 0);
  }
  parts.push(0x3b);
  return Uint8Array.from(parts);
}

const jpegFile = () => Uint8Array.from([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 0, 16, 0, 16, 3, 1, 1, 1, 2, 1, 1, 3, 1, 1, 0xff, 0xda, 0, 2, 9, 9, 9, 0xff, 0xd9]);

test('W7-P2-2: a whole PNG, GIF and JPEG are not cut short and lose nothing', () => {
  for (const f of [pngFile(), gifFile(1), gifFile(3), jpegFile()]) {
    assert.equal(factsOf(f).cutShort, false);
    assert.deepEqual(lostBySaving(factsOf(f)), []);
  }
});

test('W7-P2-2: a PNG cut to half its bytes, or just before its IEND part, is cut short', () => {
  const whole = pngFile();
  for (const cut of [whole.subarray(0, whole.length >> 1), whole.subarray(0, whole.length - 12), whole.subarray(0, 40)]) {
    const f = factsOf(cut);
    assert.equal(f.cutShort, true, `${cut.length} of ${whole.length} bytes`);
    assert.match(lostBySaving(f).join(' '), /cut short/);
  }
});

test('W7-P2-2: a GIF, still or moving, cut before its closing byte is cut short', () => {
  for (const whole of [gifFile(1), gifFile(3)]) {
    assert.equal(factsOf(whole.subarray(0, whole.length - 1)).cutShort, true);
    assert.equal(factsOf(whole.subarray(0, whole.length >> 1)).cutShort, true);
  }
  assert.equal(factsOf(gifFile(3)).animated, true, 'a moving GIF still reads as moving');
});

test('W7-P2-2: a cut-short JPEG is left alone (JPEG files often end oddly)', () => {
  const whole = jpegFile();
  assert.equal(factsOf(whole.subarray(0, whole.length - 2)).cutShort, false);
});

test('W7-P2-2: Save over the opened cut-short PNG asks first; Save as another name does not', () => {
  const whole = pngFile();
  const opened = openedFile('/Pictures/cut.png', factsOf(whole.subarray(0, whole.length >> 1)));
  assert.ok(opened);
  assert.equal(overOpened(opened, '/Pictures/cut.png'), 'losses');
  assert.equal(overOpened(opened, '/Pictures/other.png'), null);
  assert.equal(openedFile('/Pictures/whole.png', factsOf(whole)), null, 'a whole plain PNG: nothing to ask');
});
