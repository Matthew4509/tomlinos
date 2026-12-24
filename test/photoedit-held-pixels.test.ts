// Photo Editor: a colour change or filter keeps its undo tiles from the pixels it already read for the change (doc.ts
// heldSurface), instead of reading the same pixels back from the canvas again. A stand-in canvas counts its reads.
// Run: node --test test/photoedit-held-pixels.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { heldSurface } from '../src/apps/photoedit/doc.ts';
import { PixelPatch } from '../src/apps/photoedit/history.ts';

const W = 600, H = 300;
const pixels = new Uint8ClampedArray(W * H * 4).map((_, i) => (i * 7) & 255);
const reads: string[] = [];
const ctx = {
  canvas: { width: W, height: H },
  getImageData(x: number, y: number, w: number, h: number) {
    reads.push(`${x},${y},${w},${h}`);
    const data = new Uint8ClampedArray(w * h * 4);
    for (let row = 0; row < h; row++) data.set(pixels.subarray(((y + row) * W + x) * 4, ((y + row) * W + x + w) * 4), row * w * 4);
    return { data, width: w, height: h };
  },
  putImageData() {},
} as unknown as CanvasRenderingContext2D;

test('undo tiles kept from the pixels in hand are the canvas\'s own, and the canvas is not read again for them', () => {
  const whole = { x: 0, y: 0, w: W, h: H };
  const before = ctx.getImageData(0, 0, W, H).data;
  reads.length = 0;
  const fromCanvas = new PixelPatch(heldSurface(ctx, new Uint8ClampedArray(), { x: 0, y: 0, w: 0, h: 0 }));
  fromCanvas.touch({ x: 250, y: 100, w: 300, h: 150 });
  assert.equal(reads.length, 1, 'with nothing in hand the canvas is read');
  reads.length = 0;
  const held = new PixelPatch(heldSurface(ctx, before, whole));
  held.touch({ x: 250, y: 100, w: 300, h: 150 }, heldSurface(ctx, before, whole));
  assert.equal(reads.length, 0, 'the pixels in hand are used');
  assert.deepEqual([...held.tiles.keys()], [...fromCanvas.tiles.keys()]);
  for (const [i, t] of held.tiles) assert.deepEqual(t, fromCanvas.tiles.get(i), `tile ${i}`);
  // A block reaching past the part in hand is read from the canvas.
  const part = { x: 10, y: 10, w: 100, h: 100 };
  const some = ctx.getImageData(part.x, part.y, part.w, part.h).data;
  reads.length = 0;
  const s = heldSurface(ctx, some, part);
  assert.deepEqual(s.read(20, 30, 40, 50), ctx.getImageData(20, 30, 40, 50).data);
  assert.equal(reads.length, 1, 'only the check read: the one inside came from the pixels in hand');
  s.read(0, 0, 50, 50);
  assert.equal(reads.length, 2, 'outside: read from the canvas');
});
