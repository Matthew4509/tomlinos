// Photo Editor: Apply in a colour window works the change out once and hands that result to the undo step (it ran the
// adjustment twice and compared every byte through a callback, which on the biggest picture is seconds of work), and
// a soft-edged selection still mixes the change in once, not twice.
//   node --test test/photoedit-adjust-apply.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyOnce } from '../src/apps/photoedit/adjust-ui.ts';
import { maskMix } from '../src/apps/photoedit/selection.ts';
import type { Pixels } from '../src/apps/photoedit/pixels.ts';

/** The parts of a Doc Apply uses; changePixels as the real one does it: the layer's pixels, `fn`, the selection mixed in. */
function fakeDoc(pixels: Uint8ClampedArray, w: number, selection: Uint8Array | null) {
  const steps: string[] = [];
  return {
    steps, pixels, width: w, selection,
    changePixels(label: string, fn: (p: Pixels) => void, r: { x: number; y: number; w: number; h: number }) {
      const before = new Uint8ClampedArray(pixels);
      const after = new Uint8ClampedArray(before);
      fn({ data: after, width: r.w, height: r.h });
      if (selection) maskMix(before, after, selection, r, w);
      if (after.every((v, i) => v === before[i])) return false;
      pixels.set(after);
      steps.push(label);
      return true;
    },
  };
}

test('Apply runs the adjustment once and makes one undo step from it', () => {
  const w = 2, hgt = 1;
  const original = new Uint8ClampedArray([10, 20, 30, 255, 40, 50, 60, 255]);
  const doc = fakeDoc(new Uint8ClampedArray(original), w, null);
  let runs = 0;
  const brighter = (p: Pixels) => {
    runs++;
    for (let i = 0; i < p.data.length; i += 4) p.data[i] += 100;
  };
  let before = 0;
  const done = applyOnce(doc as never, 'Brightness and contrast', null as never, { x: 0, y: 0, w, h: hgt }, original, new Uint8ClampedArray(original.length), brighter, () => before++);
  assert.equal(done, true);
  assert.equal(runs, 1, 'the adjustment ran once');
  assert.equal(before, 1);
  assert.deepEqual([...doc.pixels], [110, 20, 30, 255, 140, 50, 60, 255]);
  assert.deepEqual(doc.steps, ['Brightness and contrast']);
});

test('a soft-edged selection takes the change in once (half selected: half the change)', () => {
  const w = 2, hgt = 1;
  const original = new Uint8ClampedArray([0, 0, 0, 255, 0, 0, 0, 255]);
  const sel = new Uint8Array([255, 128]);
  const doc = fakeDoc(new Uint8ClampedArray(original), w, sel);
  applyOnce(doc as never, 'Levels', null as never, { x: 0, y: 0, w, h: hgt }, original, new Uint8ClampedArray(original.length), p => {
    for (let i = 0; i < p.data.length; i += 4) p.data[i] = 200;
  }, () => {});
  assert.equal(doc.pixels[0], 200);
  assert.equal(doc.pixels[4], Math.round(200 * 128 / 255), 'mixed in once, not twice');
});

test('settings that change no selected pixel do nothing: no undo step, and a text layer stays text', () => {
  const w = 2, hgt = 1;
  const original = new Uint8ClampedArray([0, 0, 0, 255, 9, 9, 9, 255]);
  const doc = fakeDoc(new Uint8ClampedArray(original), w, new Uint8Array([255, 0]));
  let before = 0;
  const done = applyOnce(doc as never, 'Curves', null as never, { x: 0, y: 0, w, h: hgt }, original, new Uint8ClampedArray(original.length), p => {
    p.data[4] = 99; // only the pixel outside the selection
  }, () => before++);
  assert.equal(done, false);
  assert.equal(before, 0, 'nothing turned into pixels');
  assert.deepEqual(doc.steps, []);
});
