// The paint bucket and the magic wand walk one span fill (scanFill), and the 3 x 3 filters and the blur / sharpen
// brush take one 3 x 3 sum (kernel3At). Each must give exactly what its own copy gave: the copies as they were are
// kept here as the reference, and both are run over the same made-up pictures.
// Run: node --test test/p3-photo-shared-fill.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BLUR, SHARPEN, convolve3, floodFill, mixPixel, type Pixels } from '../src/apps/photoedit/pixels.ts';
import { wandMask } from '../src/apps/photoedit/selection.ts';
import { blurSharpenDab } from '../src/apps/photoedit/retouch.ts';

function random(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}
/** A picture of a few flat colours in blocks with noise, so fills have edges, holes and joins to find. */
function picture(w: number, h: number, seed: number): Pixels {
  const r = random(seed);
  const cols = [[200, 30, 30, 255], [30, 200, 30, 255], [30, 30, 200, 128], [0, 0, 0, 0]];
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const c = cols[(Math.floor(x / 5) + Math.floor(y / 4) * 3 + (r() < 0.15 ? 1 : 0)) % cols.length];
    const i = (y * w + x) * 4;
    for (let k = 0; k < 4; k++) data[i + k] = Math.max(0, Math.min(255, c[k] + Math.round((r() - 0.5) * 20)));
  }
  return { data, width: w, height: h };
}
const copy = (p: Pixels): Pixels => ({ data: p.data.slice(), width: p.width, height: p.height });

// ---- The copies as they were ----
function oldFlood(p: Pixels, x: number, y: number, rgba: [number, number, number, number], tolerance = 32): number {
  const { width: w, height: h, data: d } = p;
  x = Math.floor(x);
  y = Math.floor(y);
  if (x < 0 || y < 0 || x >= w || y >= h) return 0;
  const at = (y * w + x) * 4;
  const target = [d[at], d[at + 1], d[at + 2], d[at + 3]];
  const near = (i: number) => Math.abs(d[i] - target[0]) <= tolerance && Math.abs(d[i + 1] - target[1]) <= tolerance
    && Math.abs(d[i + 2] - target[2]) <= tolerance && Math.abs(d[i + 3] - target[3]) <= tolerance;
  const seen = new Uint8Array(w * h);
  const stack = [x, y];
  let count = 0;
  while (stack.length) {
    const py = stack.pop()!;
    let px = stack.pop()!;
    while (px > 0 && !seen[py * w + px - 1] && near((py * w + px - 1) * 4)) px--;
    let up = false, down = false;
    for (; px < w; px++) {
      const n = py * w + px;
      if (seen[n] || !near(n * 4)) break;
      seen[n] = 1;
      const i = n * 4;
      if (d[i] !== rgba[0] || d[i + 1] !== rgba[1] || d[i + 2] !== rgba[2] || d[i + 3] !== rgba[3]) {
        d.set(rgba, i);
        count++;
      }
      if (py > 0) {
        const ok = !seen[n - w] && near((n - w) * 4);
        if (ok && !up) stack.push(px, py - 1);
        up = ok;
      }
      if (py < h - 1) {
        const ok = !seen[n + w] && near((n + w) * 4);
        if (ok && !down) stack.push(px, py + 1);
        down = ok;
      }
    }
  }
  return count;
}
function oldWand(p: Pixels, x: number, y: number, tolerance: number): Uint8Array {
  const { width: w, height: h, data: d } = p;
  const m = new Uint8Array(w * h);
  x = Math.floor(x);
  y = Math.floor(y);
  if (x < 0 || y < 0 || x >= w || y >= h) return m;
  const at = (y * w + x) * 4;
  const t0 = d[at], t1 = d[at + 1], t2 = d[at + 2], t3 = d[at + 3];
  const near = (n: number) => {
    const i = n * 4;
    return Math.abs(d[i] - t0) <= tolerance && Math.abs(d[i + 1] - t1) <= tolerance && Math.abs(d[i + 2] - t2) <= tolerance && Math.abs(d[i + 3] - t3) <= tolerance;
  };
  const stack = [x, y];
  while (stack.length) {
    const py = stack.pop()!;
    let px = stack.pop()!;
    while (px > 0 && !m[py * w + px - 1] && near(py * w + px - 1)) px--;
    let up = false, down = false;
    for (; px < w; px++) {
      const n = py * w + px;
      if (m[n] || !near(n)) break;
      m[n] = 255;
      if (py > 0) {
        const ok = !m[n - w] && near(n - w);
        if (ok && !up) stack.push(px, py - 1);
        up = ok;
      }
      if (py < h - 1) {
        const ok = !m[n + w] && near(n + w);
        if (ok && !down) stack.push(px, py + 1);
        down = ok;
      }
    }
  }
  return m;
}
const clamp = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : v);
function oldConvolve3(p: Pixels, k: number[]): void {
  const { width: w, height: h } = p;
  const src = p.data.slice();
  const d = p.data;
  const sum = k.reduce((a, b) => a + b, 0) || 1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let ky = -1; ky <= 1; ky++) {
      const yy = Math.min(h - 1, Math.max(0, y + ky));
      for (let kx = -1; kx <= 1; kx++) {
        const xx = Math.min(w - 1, Math.max(0, x + kx));
        const j = (yy * w + xx) * 4;
        const wa = k[(ky + 1) * 3 + kx + 1] * src[j + 3];
        r += src[j] * wa;
        g += src[j + 1] * wa;
        b += src[j + 2] * wa;
        a += wa;
      }
    }
    const i = (y * w + x) * 4;
    if (a <= 0) {
      d[i + 3] = 0;
      continue;
    }
    d[i] = clamp(r / a);
    d[i + 1] = clamp(g / a);
    d[i + 2] = clamp(b / a);
    d[i + 3] = clamp(a / sum);
  }
}

test('the paint bucket fills exactly the pixels, and counts exactly the changes, its own copy did', () => {
  for (let seed = 1; seed <= 12; seed++) {
    const pic = picture(37, 23, seed);
    const r = random(seed * 7);
    for (let n = 0; n < 6; n++) {
      const x = Math.floor(r() * 37), y = Math.floor(r() * 23), tol = [0, 10, 32, 90][n % 4];
      const a = copy(pic), b = copy(pic);
      assert.equal(floodFill(a, x, y, [9, 8, 7, 255], tol), oldFlood(b, x, y, [9, 8, 7, 255], tol));
      assert.deepEqual(a.data, b.data, `seed ${seed} at ${x},${y} tolerance ${tol}`);
    }
  }
});

test('the magic wand (joined) selects exactly what its own copy did', () => {
  for (let seed = 1; seed <= 12; seed++) {
    const pic = picture(41, 19, seed);
    const r = random(seed * 11);
    for (let n = 0; n < 6; n++) {
      const x = Math.floor(r() * 41), y = Math.floor(r() * 19), tol = [0, 12, 40, 200][n % 4];
      assert.deepEqual(wandMask(pic, x, y, tol, true), oldWand(pic, x, y, tol), `seed ${seed} at ${x},${y}`);
    }
  }
});

test('the 3 x 3 blur and sharpen give exactly what their own copy gave', () => {
  for (let seed = 1; seed <= 6; seed++) for (const k of [BLUR, SHARPEN]) {
    const a = picture(17, 13, seed), b = copy(a);
    convolve3(a, k);
    oldConvolve3(b, k);
    assert.deepEqual(a.data, b.data);
  }
});

test('the blur / sharpen brush still blurs from the pixels as they were before the dab, like the 3 x 3 blur', () => {
  // A dab wide enough to cover the whole picture at full strength, hard edged: the inside matches the 3 x 3 filter
  // mixed fully over (mixPixel with weight 1), from the same starting pixels.
  for (const mode of ['blur', 'sharpen'] as const) {
    const a = picture(15, 11, 3), b = copy(a);
    blurSharpenDab(a, { x: 7, y: 5, radius: 40, hardness: 1, strength: 1 }, mode, null);
    const f = copy(b);
    convolve3(f, mode === 'blur' ? BLUR : SHARPEN);
    for (let i = 0; i < b.data.length; i += 4) {
      if (f.data[i + 3] === 0) mixPixel(b.data, i, 0, 0, 0, 0, 1);
      else mixPixel(b.data, i, f.data[i], f.data[i + 1], f.data[i + 2], f.data[i + 3], 1);
    }
    for (let i = 0; i < a.data.length; i++) assert.ok(Math.abs(a.data[i] - b.data[i]) <= 1, `${mode} at ${i}: ${a.data[i]} against ${b.data[i]}`);
  }
});
