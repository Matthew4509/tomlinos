// Gap 9 (competitor review: Paint, Paint.NET, Photopea): Photo Editor adds a picture file as a layer, and Photo Editor
// and Pictures print one picture with fit to the page, actual size, and portrait or landscape. These are the sums;
// the windows are tried in the browser suites (photoedit, audit-photos).
// Run: node --test test/gap9-picture-layer-print.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { layerNameOf, placePicture } from '../src/apps/photoedit/layers.ts';
import { buildOra, openOra } from '../src/apps/photoedit/ora.ts';
import { MM_PER_PIXEL, PICTURE_MARGIN_MM, placeOnPaper, placeWords } from '../src/shell/print-picture.ts';

/** A tiny real PNG header claiming w × h (enough for the size check; never decoded here). */
function pngHead(w: number, h: number): Uint8Array {
  const b = new Uint8Array(33);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(b.buffer).setUint32(16, w);
  new DataView(b.buffer).setUint32(20, h);
  return b;
}

test('gap 9: a picture smaller than the canvas goes in the middle at its own size', () => {
  assert.deepEqual(placePicture(200, 100, 800, 600, true), { x: 300, y: 250, w: 200, h: 100, bigger: false });
  assert.deepEqual(placePicture(200, 100, 800, 600, false), { x: 300, y: 250, w: 200, h: 100, bigger: false });
});

test('gap 9: a picture bigger than the canvas is made smaller to fit, keeping its shape, or kept with its edges past the canvas', () => {
  // 4000 × 3000 on 800 × 600: a fifth of the size, filling the canvas.
  assert.deepEqual(placePicture(4000, 3000, 800, 600, true), { x: 0, y: 0, w: 800, h: 600, bigger: true });
  // Wide: limited by the width, in the middle from top to bottom.
  assert.deepEqual(placePicture(1600, 400, 800, 600, true), { x: 0, y: 200, w: 800, h: 200, bigger: true });
  // Only taller than the canvas counts as bigger too.
  assert.deepEqual(placePicture(300, 1200, 800, 600, true), { x: 325, y: 0, w: 150, h: 600, bigger: true });
  // Kept its size: centred, so the same amount is cut from each side.
  assert.deepEqual(placePicture(1000, 800, 800, 600, false), { x: -100, y: -100, w: 1000, h: 800, bigger: true });
  // A thread-thin picture never shrinks to nothing.
  assert.equal(placePicture(100000, 1, 800, 600, true).h, 1);
});

test('gap 9: the new layer is named after the file, without its ending', () => {
  assert.equal(layerNameOf('Holiday beach.jpg'), 'Holiday beach');
  assert.equal(layerNameOf('logo.final.png'), 'logo.final');
  assert.equal(layerNameOf('  two   spaces .webp'), 'two spaces');
  assert.equal(layerNameOf('.png'), 'Layer');
  assert.equal(layerNameOf('x'.repeat(100) + '.png').length, 60);
});

test('gap 9: an .ora added as a layer gives its whole picture (mergedimage.png), checked before decoding', async () => {
  const stack = { width: 64, height: 32, layers: [{ name: 'A', src: 'data/a.png', x: 0, y: 0, opacity: 1, visible: true, locked: false, mode: 'normal' as const }] };
  const merged = pngHead(64, 32);
  const ora = buildOra({ stack, layerPngs: [pngHead(64, 32)], merged, thumbnail: pngHead(64, 32) });
  const opened = await openOra(ora);
  assert.deepEqual([...await opened.mergedPng()], [...merged]);
  // A merged picture that claims far more pixels than allowed is refused.
  const huge = buildOra({ stack, layerPngs: [pngHead(64, 32)], merged: pngHead(60000, 60000), thumbnail: pngHead(64, 32) });
  await assert.rejects((await openOra(huge)).mergedPng(), /pixels/);
});

test('gap 9: fit to the page fills the room inside the edge on A4, either way round', () => {
  const tall = placeOnPaper(1000, 2000, { paper: 'a4', landscape: false, size: 'fit' });
  assert.equal(tall.paperW, 210);
  assert.equal(tall.paperH, 297);
  // The room is 190 × 277 mm: a 1:2 picture is held by the height.
  assert.equal(tall.h, 297 - 2 * PICTURE_MARGIN_MM);
  assert.equal(tall.w, 138.5);
  assert.equal(tall.cut, false);
  const wide = placeOnPaper(3000, 2000, { paper: 'a4', landscape: true, size: 'fit' });
  assert.deepEqual([wide.paperW, wide.paperH], [297, 210]);
  // 277 × 190 room: a 3:2 picture 190 mm high would be 285 mm wide, so it is held by the width.
  assert.equal(wide.w, 277);
  assert.equal(wide.h, 184.67);
  // A small picture is made bigger to fill the page.
  assert.equal(placeOnPaper(10, 10, { paper: 'letter', landscape: false, size: 'fit' }).w, 195.9);
});

test('gap 9: actual size is 96 pixels to the inch, and a picture bigger than the page says it is cut off', () => {
  const small = placeOnPaper(384, 192, { paper: 'a4', landscape: false, size: 'actual' });
  // 384 pixels = 4 inches = 101.6 mm.
  assert.equal(small.w, 101.6);
  assert.equal(small.h, 50.8);
  assert.equal(small.cut, false);
  assert.match(placeWords(384, 192, { paper: 'a4', landscape: false, size: 'actual' }), /prints 102 × 51 mm/);
  const big = placeOnPaper(2000, 1500, { paper: 'a4', landscape: false, size: 'actual' });
  assert.equal(big.cut, true);
  assert.equal(Math.round(big.w), Math.round(2000 * MM_PER_PIXEL));
  assert.match(placeWords(2000, 1500, { paper: 'a4', landscape: false, size: 'actual' }), /bigger than the page: only its middle prints\. Choose Fit to the page/);
  // Turned to landscape, a wide picture that was cut on a tall page may fit.
  assert.equal(placeOnPaper(1000, 600, { paper: 'a4', landscape: false, size: 'actual' }).cut, true);
  assert.equal(placeOnPaper(1000, 600, { paper: 'a4', landscape: true, size: 'actual' }).cut, false);
});

test('gap 9: a drawing with no size of its own is fitted, whatever is chosen', () => {
  const at = placeOnPaper(0, 0, { paper: 'a4', landscape: false, size: 'actual' });
  assert.deepEqual([at.w, at.h, at.cut], [190, 277, false]);
});
