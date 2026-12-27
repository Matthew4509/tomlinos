// Photo Editor's shapes, drawn into a canvas: the Line, Arrow, Rectangle and Ellipse tools' own drawing (photoedit.ts
// drawShape), and the AI's draw_shape (ai-surface.ts), which adds circles, curves, polygons and stars. One copy, so a
// shape the AI draws is the shape the tools draw. No browser needed for the sums: `c` is anything with a canvas's path
// calls, and the places are pixels (shapeInPixels turns the AI's percent places into them).
import type { Rect } from './history.ts';
import type { ShapeSpec } from '../../ai/tools/surfaces.ts';

/** A shape in picture pixels. rect, ellipse, line, arrow: x1 y1 x2 y2; curve: x1 y1 cx cy x2 y2 (cx cy: the bend's
 *  pull); polygon: each corner's x y. */
export interface PixelShape {
  kind: 'line' | 'arrow' | 'rect' | 'ellipse' | 'curve' | 'polygon';
  pts: number[];
  fill: string | null;
  outline: string | null;
  width: number;
}

/** The path calls a shape needs (a canvas's 2D context has them all). */
export type ShapeCanvas = Pick<CanvasRenderingContext2D, 'save' | 'restore' | 'beginPath' | 'moveTo' | 'lineTo' | 'quadraticCurveTo' | 'rect' | 'ellipse' | 'closePath' | 'fill' | 'stroke'> & {
  strokeStyle: unknown;
  fillStyle: unknown;
  lineWidth: number;
  lineCap: CanvasLineCap;
  lineJoin: CanvasLineJoin;
};

/** Draws one shape: its fill first, then its outline over the edge. Gives the part of the picture it may cover. */
export function paintShape(c: ShapeCanvas, s: PixelShape): Rect {
  const lw = s.width;
  const p = s.pts;
  c.save();
  c.lineWidth = lw;
  c.lineCap = c.lineJoin = 'round';
  let pad = lw;
  c.beginPath();
  if (s.kind === 'line' || s.kind === 'arrow') {
    c.strokeStyle = s.outline ?? s.fill ?? '#000000';
    c.moveTo(p[0], p[1]);
    c.lineTo(p[2], p[3]);
    c.stroke();
    if (s.kind === 'arrow') {
      const ang = Math.atan2(p[3] - p[1], p[2] - p[0]);
      const head = Math.max(10, lw * 3);
      pad = head + lw;
      c.fillStyle = s.outline ?? s.fill ?? '#000000';
      c.beginPath();
      c.moveTo(p[2], p[3]);
      c.lineTo(p[2] - head * Math.cos(ang - 0.45), p[3] - head * Math.sin(ang - 0.45));
      c.lineTo(p[2] - head * Math.cos(ang + 0.45), p[3] - head * Math.sin(ang + 0.45));
      c.closePath();
      c.fill();
    }
  } else if (s.kind === 'curve') {
    c.strokeStyle = s.outline ?? s.fill ?? '#000000';
    c.moveTo(p[0], p[1]);
    c.quadraticCurveTo(p[2], p[3], p[4], p[5]);
    c.stroke();
  } else {
    if (s.kind === 'rect') c.rect(Math.min(p[0], p[2]), Math.min(p[1], p[3]), Math.abs(p[2] - p[0]), Math.abs(p[3] - p[1]));
    else if (s.kind === 'ellipse') c.ellipse((p[0] + p[2]) / 2, (p[1] + p[3]) / 2, Math.abs(p[2] - p[0]) / 2, Math.abs(p[3] - p[1]) / 2, 0, 0, Math.PI * 2);
    else {
      c.moveTo(p[0], p[1]);
      for (let i = 2; i < p.length; i += 2) c.lineTo(p[i], p[i + 1]);
      c.closePath();
    }
    if (s.fill) {
      c.fillStyle = s.fill;
      c.fill();
    }
    if (s.outline) {
      c.strokeStyle = s.outline;
      c.stroke();
    }
  }
  c.restore();
  const xs = p.filter((_, i) => i % 2 === 0), ys = p.filter((_, i) => i % 2 === 1);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  return { x: Math.floor(x0 - pad), y: Math.floor(y0 - pad), w: Math.ceil(x1 - x0 + 2 * pad) + 1, h: Math.ceil(y1 - y0 + 2 * pad) + 1 };
}

/** A star's corners: `tips` points round (x, y), the first straight up, the inner corners at `inner` of the radius. */
export function starPoints(x: number, y: number, r: number, tips: number, inner = 0.45): number[] {
  const out: number[] = [];
  for (let i = 0; i < tips * 2; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / tips;
    const d = i % 2 ? r * inner : r;
    out.push(x + d * Math.cos(a), y + d * Math.sin(a));
  }
  return out;
}

/** The line width that suits a picture when none is asked for: 4 pixels on 800 × 600, more on a big photo. */
export const autoWidth = (w: number, h: number) => Math.max(2, Math.round(Math.min(w, h) / 150));

/**
 * One of the AI's shapes (percent places) in pixels on a w × h picture: x of the width, y of the height, a radius of
 * the shorter side (so a circle is round); a curve's bend is a percent of its own length, above 0 sagging down (a
 * smile) and below 0 bowing up, whichever end it is drawn from.
 */
export function shapeInPixels(s: ShapeSpec, w: number, h: number): PixelShape {
  const X = (v: number) => (v / 100) * w;
  const Y = (v: number) => (v / 100) * h;
  const R = (v: number) => (v / 100) * Math.min(w, h);
  const p = s.points;
  const base = { fill: s.fill, outline: s.outline, width: s.width ?? autoWidth(w, h) };
  switch (s.kind) {
    case 'circle': {
      const [cx, cy, r] = [X(p[0]), Y(p[1]), R(s.r ?? 10)];
      return { ...base, kind: 'ellipse', pts: [cx - r, cy - r, cx + r, cy + r] };
    }
    case 'star':
      return { ...base, kind: 'polygon', pts: starPoints(X(p[0]), Y(p[1]), R(s.r ?? 10), s.tips ?? 5) };
    case 'curve': {
      const [x1, y1, x2, y2] = [X(p[0]), Y(p[1]), X(p[2]), Y(p[3])];
      const len = Math.hypot(x2 - x1, y2 - y1) || 1;
      // The pull goes twice as far as the bend shows (a quadratic curve reaches half way to its pull).
      const pull = ((p[4] ?? 15) / 100) * len * 2;
      // Square to the line, pointing down (right for an upright line), whichever end it was drawn from.
      let [nx, ny] = [-(y2 - y1) / len, (x2 - x1) / len];
      if (ny < 0 || (ny === 0 && nx < 0)) [nx, ny] = [-nx, -ny];
      return { ...base, kind: 'curve', pts: [x1, y1, (x1 + x2) / 2 + nx * pull, (y1 + y2) / 2 + ny * pull, x2, y2] };
    }
    case 'polygon':
      return { ...base, kind: 'polygon', pts: p.map((v, i) => (i % 2 ? Y(v) : X(v))) };
    default:
      return { ...base, kind: s.kind, pts: [X(p[0]), Y(p[1]), X(p[2]), Y(p[3])] };
  }
}
