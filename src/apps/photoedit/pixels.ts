// Photo Editor's pixel sums, on plain RGBA arrays (the same layout as a canvas ImageData), so they can be tested with
// no browser: shape, turning, filling and the 3 x 3 filters (the colour tools are in colour.ts). Every function changes
// `data` in place, or returns a new array when the size changes.

export interface Pixels {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

const clamp = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : v);

/** A 3 x 3 filter (blur, sharpen). Edge pixels use their nearest neighbour. Colours are weighted by how solid each
 *  pixel is, so a see-through neighbour does not count as black (no dark fringe); the see-through amount is filtered
 *  too, so a blurred edge also fades. */
export function convolve3(p: Pixels, k: number[]): void {
  const { width: w, height: h } = p;
  const src = p.data.slice();
  const d = p.data;
  const sum = k.reduce((a, b) => a + b, 0) || 1;
  const at = [0, 0, 0, 0];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      kernel3At(src, w, 0, 0, w, h, x, y, k, at);
      const [r, g, b, a] = at;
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
}

/**
 * The 3 x 3 sums at (x, y) of `src`, a block of pixels `bw` wide whose top-left is (x0, y0) in the picture, clipped to
 * x0..x1 and y0..y1 (an edge pixel uses its nearest neighbour). Each colour is weighted by the kernel and by how solid
 * the pixel is: `out` gets red, green and blue sums and the weight (divide the colours by it). Shared by the 3 x 3
 * filters and the blur / sharpen brush.
 */
export function kernel3At(src: Uint8ClampedArray, bw: number, x0: number, y0: number, x1: number, y1: number, x: number, y: number, k: number[], out: number[]): void {
  let r = 0, g = 0, b = 0, a = 0;
  for (let ky = -1; ky <= 1; ky++) {
    const yy = Math.min(y1 - 1, Math.max(y0, y + ky)) - y0;
    for (let kx = -1; kx <= 1; kx++) {
      const xx = Math.min(x1 - 1, Math.max(x0, x + kx)) - x0;
      const j = (yy * bw + xx) * 4;
      const wa = k[(ky + 1) * 3 + kx + 1] * src[j + 3];
      r += src[j] * wa;
      g += src[j + 1] * wa;
      b += src[j + 2] * wa;
      a += wa;
    }
  }
  out[0] = r;
  out[1] = g;
  out[2] = b;
  out[3] = a;
}

export function mixPixel(d: Uint8ClampedArray, i: number, r: number, g: number, b: number, a: number, wgt: number): void {
  const a0 = d[i + 3];
  const na = a0 + (a - a0) * wgt;
  if (na <= 0) {
    d[i + 3] = 0;
    return;
  }
  const k0 = (a0 * (1 - wgt)) / na, k1 = (a * wgt) / na;
  d[i] = d[i] * k0 + r * k1;
  d[i + 1] = d[i + 1] * k0 + g * k1;
  d[i + 2] = d[i + 2] * k0 + b * k1;
  d[i + 3] = na;
}

export const BLUR = [1, 2, 1, 2, 4, 2, 1, 2, 1];
export const SHARPEN = [0, -1, 0, -1, 5, -1, 0, -1, 0];

/** Paint-bucket fill: every pixel joined to (x, y) whose colour is within `tolerance` (0-255) becomes `rgba`.
 *  Returns how many pixels changed (clicking a patch already that colour still fills its near-matching edges). */
export function floodFill(p: Pixels, x: number, y: number, rgba: [number, number, number, number], tolerance = 32): number {
  const { width: w, height: h, data: d } = p;
  x = Math.floor(x);
  y = Math.floor(y);
  if (x < 0 || y < 0 || x >= w || y >= h) return 0;
  const at = (y * w + x) * 4;
  const target = [d[at], d[at + 1], d[at + 2], d[at + 3]];
  const near = (i: number) => Math.abs(d[i] - target[0]) <= tolerance && Math.abs(d[i + 1] - target[1]) <= tolerance
    && Math.abs(d[i + 2] - target[2]) <= tolerance && Math.abs(d[i + 3] - target[3]) <= tolerance;
  let count = 0;
  scanFill(w, h, x, y, n => near(n * 4), new Uint8Array(w * h), 1, n => {
    const i = n * 4;
    if (d[i] !== rgba[0] || d[i + 1] !== rgba[1] || d[i + 2] !== rgba[2] || d[i + 3] !== rgba[3]) {
      d.set(rgba, i);
      count++;
    }
  });
  return count;
}

/**
 * The span (scanline) fill both the paint bucket and the magic wand walk: from (x, y), every pixel joined to it by a
 * side for which `near(pixel index)` holds is marked in `mark` with `value` and handed to `visit`. `near` is only
 * asked of pixels not marked yet. (x, y) must be inside the picture.
 */
export function scanFill(w: number, h: number, x: number, y: number, near: (n: number) => boolean, mark: Uint8Array, value: number, visit?: (n: number) => void): void {
  const stack = [x, y];
  while (stack.length) {
    const py = stack.pop()!;
    let px = stack.pop()!;
    // Walk left to the start of this run, then fill rightwards, queueing the rows above and below.
    while (px > 0 && !mark[py * w + px - 1] && near(py * w + px - 1)) px--;
    let up = false, down = false;
    for (; px < w; px++) {
      const n = py * w + px;
      if (mark[n] || !near(n)) break;
      mark[n] = value;
      visit?.(n);
      if (py > 0) {
        const ok = !mark[n - w] && near(n - w);
        if (ok && !up) stack.push(px, py - 1);
        up = ok;
      }
      if (py < h - 1) {
        const ok = !mark[n + w] && near(n + w);
        if (ok && !down) stack.push(px, py + 1);
        down = ok;
      }
    }
  }
}

/** Rotates a quarter turn: 1 = clockwise, -1 = anticlockwise. Returns the new pixels. */
export function rotate90(p: Pixels, dir: 1 | -1): Pixels {
  const { width: w, height: h, data: s } = p;
  const out = new Uint8ClampedArray(s.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const nx = dir === 1 ? h - 1 - y : y;
      const ny = dir === 1 ? x : w - 1 - x;
      out.set(s.subarray((y * w + x) * 4, (y * w + x) * 4 + 4), (ny * h + nx) * 4);
    }
  }
  return { data: out, width: h, height: w };
}

export function flip(p: Pixels, horizontal: boolean): void {
  const { width: w, height: h, data: d } = p;
  const px = new Uint8ClampedArray(4);
  if (horizontal) {
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w >> 1; x++) {
        const a = (y * w + x) * 4, b = (y * w + (w - 1 - x)) * 4;
        px.set(d.subarray(a, a + 4));
        d.copyWithin(a, b, b + 4);
        d.set(px, b);
      }
    }
  } else {
    const row = new Uint8ClampedArray(w * 4);
    for (let y = 0; y < h >> 1; y++) {
      const a = y * w * 4, b = (h - 1 - y) * w * 4;
      row.set(d.subarray(a, a + w * 4));
      d.copyWithin(a, b, b + w * 4);
      d.set(row, b);
    }
  }
}

/** The part inside the rectangle (clipped to the picture). */
export function crop(p: Pixels, x: number, y: number, cw: number, ch: number): Pixels {
  x = Math.max(0, Math.floor(x));
  y = Math.max(0, Math.floor(y));
  cw = Math.max(1, Math.min(p.width - x, Math.floor(cw)));
  ch = Math.max(1, Math.min(p.height - y, Math.floor(ch)));
  const out = new Uint8ClampedArray(cw * ch * 4);
  for (let row = 0; row < ch; row++) out.set(p.data.subarray(((y + row) * p.width + x) * 4, ((y + row) * p.width + x + cw) * 4), row * cw * 4);
  return { data: out, width: cw, height: ch };
}

/** "#rrggbb" -> [r, g, b, 255]. */
export function hexToRgba(hex: string): [number, number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  const n = m ? parseInt(m[1], 16) : 0;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 255];
}

export function rgbToHex(r: number, g: number, b: number): string {
  return '#' + [r, g, b].map(v => v.toString(16).padStart(2, '0')).join('');
}

/** Width and height that keep the shape when one side is typed. */
export function keepShape(w: number, h: number, newW: number | null, newH: number | null): [number, number] {
  if (newW && !newH) return [newW, Math.max(1, Math.round((h * newW) / w))];
  if (newH && !newW) return [Math.max(1, Math.round((w * newH) / h)), newH];
  return [newW ?? w, newH ?? h];
}
