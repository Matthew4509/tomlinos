// Changing items in CAD Draft: moving, rotating, mirroring and scaling them (each kept as its true shape), and
// finding them: the item under the pointer, the items inside a window or touching a crossing box, and a chain of
// items joined end to end.
import {
  P, add, angleOf, boxOf, bulgeArc, dist, distTo, intersect, mirrorDir, mirrorPt, mul, normAngle, polar, rotatePt, sample, stepsFor, sub,
  type Box, type Piece, type Pt,
} from './geom.ts';
import { endsOf, outlineOf, shapeBox, type Ent, type Shape } from './model.ts';
import { lineWidth } from './font.ts';
import { arcFootRadius, arcInside, distToText, readable, textPickBox, type TextShape } from './notes.ts';
import { boxToWorld, flipWarpAcross, flipWarpUp } from './textbox.ts';

/** Applies a point change to every point of a shape that is a point (not a length or a direction). */
function mapPoints(s: Shape, f: (p: Pt) => Pt): Shape {
  switch (s.type) {
    case 'line':
      return { ...s, a: f(s.a), b: f(s.b) };
    case 'arc':
    case 'circle':
    case 'ellipse':
      return { ...s, c: f(s.c) };
    case 'poly':
      return { ...s, pts: s.pts.map(f) };
    case 'spline':
      return { ...s, fit: s.fit.map(f) };
    case 'point':
    case 'xline':
      return { ...s, p: f(s.p) };
    case 'text':
      return { ...s, p: f(s.p), ...(s.arc ? { arc: { ...s.arc, c: f(s.arc.c) } } : {}) };
    case 'dim':
      return { ...s, pts: s.pts.map(f) };
    case 'hatch':
      return { ...s, loops: s.loops.map(l => ({ ...l, pts: l.pts.map(f) })) };
  }
}

export function moveShape<S extends Shape>(s: S, by: Pt): S {
  return mapPoints(s, p => add(p, by)) as S;
}

export function rotateShape<S extends Shape>(s: S, c: Pt, angle: number): S {
  const moved = mapPoints(s, p => rotatePt(p, c, angle));
  const turn = (v: Pt) => rotatePt(v, P(0, 0), angle);
  switch (moved.type) {
    case 'arc':
      return { ...moved, a0: normAngle(moved.a0 + angle), a1: normAngle(moved.a0 + angle) + (moved.a1 - moved.a0) } as S;
    case 'ellipse':
      return { ...moved, m: turn(moved.m) } as S;
    case 'xline':
      return { ...moved, d: turn(moved.d) } as S;
    case 'text':
      return { ...moved, angle: normAngle(moved.angle + angle) } as S;
    case 'dim':
      return { ...moved, dir: normAngle(moved.dir + angle) } as S;
    case 'hatch':
      return { ...moved, angle: normAngle(moved.angle + angle) } as S;
    default:
      return moved as S;
  }
}

/** Seen in a mirror along the line through a and b: arcs and ellipses run the other way, so their ends swap. */
export function mirrorShape<S extends Shape>(s: S, a: Pt, b: Pt): S {
  const axis = angleOf(sub(b, a));
  const moved = mapPoints(s, p => mirrorPt(p, a, b));
  const boxMid = s.type === 'text' && s.box && !s.arc ? mirrorPt(boxToWorld(s, P(s.box.w / 2, s.box.h / 2)), a, b) : null;
  if (s.type === 'text' && s.arc && moved.type === 'text') return mirrorArcText(s, moved, a, b) as S;
  switch (moved.type) {
    case 'arc': {
      const a0 = normAngle(2 * axis - moved.a1);
      return { ...moved, a0, a1: a0 + (moved.a1 - moved.a0) } as S;
    }
    case 'ellipse': {
      const t0 = normAngle(-moved.t1);
      return { ...moved, m: mirrorDir(moved.m, axis), t0, t1: t0 + (moved.t1 - moved.t0) } as S;
    }
    case 'poly':
      return { ...moved, bulges: moved.bulges.map(v => -v) } as S;
    case 'hatch':
      return { ...moved, loops: moved.loops.map(l => ({ ...l, bulges: l.bulges.map(v => -v) })), angle: normAngle(2 * axis - moved.angle) } as S;
    case 'xline':
      return { ...moved, d: mirrorDir(moved.d, axis) } as S;
    case 'text': {
      // Text is never seen backwards: it keeps reading left to right, lined up from its other end if it turned over.
      const a = normAngle(angleOf(mirrorDir(P(Math.cos(moved.angle), Math.sin(moved.angle)), axis)));
      const r = readable(a);
      const flip = Math.abs(r - a) > 1e-9;
      if (moved.box && boxMid) {
        // A box keeps its size round its middle's mirror image; its bend is seen upside down, or back to front if the
        // box turned round to keep reading the right way up.
        const bx = moved.box;
        const warp = bx.warp ? (flip ? flipWarpAcross(bx.warp) : flipWarpUp(bx.warp)) : undefined;
        return { ...moved, angle: r, p: sub(boxMid, rotatePt(P(bx.w / 2, bx.h / 2), P(0, 0), r)), box: warp ? { ...bx, warp } : bx } as S;
      }
      return { ...moved, angle: r, align: flip && moved.align !== 'centre' ? (moved.align === 'left' ? 'right' : 'left') : moved.align } as S;
    }
    case 'dim': {
      const dir = normAngle(angleOf(mirrorDir(P(Math.cos(moved.dir), Math.sin(moved.dir)), axis)));
      // An angle is measured anticlockwise from its first arm: in a mirror the arms swap.
      const pts = moved.kind === 'angle' ? [moved.pts[0], moved.pts[2], moved.pts[1], moved.pts[3]] : moved.pts;
      return { ...moved, dir, pts } as S;
    }
    default:
      return moved as S;
  }
}

/**
 * Text round a circle, seen in a mirror: it keeps standing on the same side of the circle and covers the mirrored
 * stretch of it, read clockwise over the top half and anticlockwise under it so it is never upside down. When the
 * way it reads stays the same it is lined up from its other end; when it changes, its letters turn over instead.
 */
function mirrorArcText(s: TextShape, moved: TextShape, a: Pt, b: Pt): TextShape {
  const arc = s.arc!;
  const r = arcFootRadius(arc, s.h);
  const total = lineWidth(s.text.replace(/\n/g, ' '), s.h);
  const start = s.align === 'left' ? 0 : s.align === 'centre' ? -total / 2 : -total;
  const along = (start + total / 2) / r;
  const a0 = angleOf(sub(s.p, arc.c));
  const middle = mirrorPt(polar(arc.c, r, arc.cw ? a0 - along : a0 + along), a, b);
  const up = Math.sin(angleOf(sub(middle, moved.arc!.c)));
  const cw = up > 1e-9 ? true : up < -1e-9 ? false : arc.cw;
  if (cw === arc.cw) {
    const align = s.align === 'left' ? 'right' : s.align === 'right' ? 'left' : s.align;
    return { ...moved, align, arc: { ...moved.arc!, ...(arc.warp ? { warp: flipWarpAcross(arc.warp) } : {}) } };
  }
  return { ...moved, arc: { ...moved.arc!, cw, side: arcInside(arc) ? 'in' : 'out', ...(arc.warp ? { warp: flipWarpUp(arc.warp) } : {}) } };
}

export function scaleShape<S extends Shape>(s: S, c: Pt, k: number): S {
  const moved = mapPoints(s, p => add(c, mul(sub(p, c), k)));
  switch (moved.type) {
    case 'arc':
    case 'circle':
      return { ...moved, r: moved.r * k } as S;
    case 'ellipse':
      return { ...moved, m: mul(moved.m, k) } as S;
    case 'text': {
      if (moved.box && !moved.arc) {
        // A box grows from the same place; scaled by a minus number it is turned half round about the centre.
        const bx = { ...moved.box, w: moved.box.w * Math.abs(k), h: moved.box.h * Math.abs(k) };
        const p = k < 0 ? add(c, mul(sub(boxToWorld(s as Extract<Shape, { type: 'text' }>, P(moved.box.w, moved.box.h)), c), k)) : moved.p;
        return { ...moved, p, h: moved.h * Math.abs(k), angle: k < 0 ? normAngle(moved.angle + Math.PI) : moved.angle, box: bx } as S;
      }
      return { ...moved, h: moved.h * Math.abs(k), ...(moved.arc ? { arc: { ...moved.arc, r: moved.arc.r * Math.abs(k) } } : {}) } as S;
    }
    case 'dim':
      return { ...moved, h: moved.h * Math.abs(k), arrow: moved.arrow * Math.abs(k) } as S;
    case 'hatch':
      return { ...moved, space: moved.space * Math.abs(k) } as S;
    default:
      return moved as S;
  }
}

/**
 * Stretch: the ends and corners of an item that lie inside the box move by `by`, the rest stay. A line or polyline
 * pulls out (its spans keep their bulges, so an arc in it keeps how far round it turns), an arc keeps how far round it
 * turns between its ends as they move, and a dimension's own points move as a polyline's do. A circle, ellipse,
 * point, text or construction line moves whole when its centre (or its point) is inside, and stays otherwise. Null
 * when nothing of it is inside the box.
 */
export function stretchShape<S extends Shape>(s: S, box: Box, by: Pt): S | null {
  const inBox = (q: Pt) => q.x >= box.x0 && q.x <= box.x1 && q.y >= box.y0 && q.y <= box.y1;
  const move = (q: Pt) => (inBox(q) ? add(q, by) : q);
  switch (s.type) {
    case 'line':
      return inBox(s.a) || inBox(s.b) ? ({ ...s, a: move(s.a), b: move(s.b) } as S) : null;
    case 'arc': {
      const p0 = polar(s.c, s.r, s.a0);
      const p1 = polar(s.c, s.r, s.a1);
      const in0 = inBox(p0);
      const in1 = inBox(p1);
      if (in0 && in1) return moveShape(s, by);
      if (!in0 && !in1) return null;
      const q0 = move(p0);
      const q1 = move(p1);
      if (dist(q0, q1) < 1e-9) return null;
      const arc = bulgeArc(q0, q1, Math.tan((s.a1 - s.a0) / 4));
      return { ...s, c: arc.c, r: arc.r, a0: arc.a0, a1: arc.a1 } as S;
    }
    case 'poly':
      return s.pts.some(inBox) ? ({ ...s, pts: s.pts.map(move) } as S) : null;
    case 'spline':
      return s.fit.some(inBox) ? ({ ...s, fit: s.fit.map(move) } as S) : null;
    case 'dim':
      return s.pts.some(inBox) ? ({ ...s, pts: s.pts.map(move) } as S) : null;
    case 'hatch':
      return s.loops.some(l => l.pts.some(inBox)) ? ({ ...s, loops: s.loops.map(l => ({ ...l, pts: l.pts.map(move) })) } as S) : null;
    case 'circle':
    case 'ellipse':
      return inBox(s.c) ? moveShape(s, by) : null;
    case 'point':
    case 'xline':
    case 'text':
      return inBox(s.p) ? moveShape(s, by) : null;
  }
}

// ---- Finding items -------------------------------------------------------------------------------------------------

/** How far q is from the item. */
/**
 * The items within reach of q. The box kept for each item rules out most of them at once; for text that is the box
 * round the rectangle it is picked by, which can be wider than its strokes.
 */
export function itemsNear<E extends Shape>(ents: E[], q: Pt, reach: number): E[] {
  return ents.filter(e => {
    const b = e.type === 'text' ? textPickBox(e) : shapeBox(e);
    if (b && (q.x < b.x0 - reach || q.x > b.x1 + reach || q.y < b.y0 - reach || q.y > b.y1 + reach)) return false;
    return distToShape(e, q) <= reach;
  });
}

export function distToShape(s: Shape, q: Pt): number {
  if (s.type === 'point') return dist(s.p, q);
  if (s.type === 'text') return distToText(s, q);
  let best = Infinity;
  for (const p of outlineOf(s)) best = Math.min(best, distTo(p, q));
  return best;
}

/** The piece of an item nearest q (a polyline's span, a curve's span). */
export function pieceNear(s: Shape, q: Pt): Piece | null {
  let best: Piece | null = null;
  let bestD = Infinity;
  for (const p of outlineOf(s)) {
    const d = distTo(p, q);
    if (d < bestD) {
      bestD = d;
      best = p;
    }
  }
  return best;
}

const inside = (b: Box, q: Pt) => q.x >= b.x0 && q.x <= b.x1 && q.y >= b.y0 && q.y <= b.y1;

/** Wholly inside the box (a construction line never is: it has no ends). */
export function inWindow(s: Shape, box: Box): boolean {
  const b = shapeBox(s);
  return !!b && b.x0 >= box.x0 && b.x1 <= box.x1 && b.y0 >= box.y0 && b.y1 <= box.y1;
}

/** Inside the box or crossing its edge. */
export function touchesBox(s: Shape, box: Box): boolean {
  if (s.type === 'point') return inside(box, s.p);
  const b = shapeBox(s);
  if (b && (b.x1 < box.x0 || b.x0 > box.x1 || b.y1 < box.y0 || b.y0 > box.y1)) return false;
  const corners = [P(box.x0, box.y0), P(box.x1, box.y0), P(box.x1, box.y1), P(box.x0, box.y1)];
  const edges: Piece[] = corners.map((c, i) => ({ k: 'seg', a: c, b: corners[(i + 1) % 4] }));
  for (const p of outlineOf(s)) {
    if (p.k !== 'xline' && sample(p, stepsFor(p)).some(q => inside(box, q))) return true;
    if (edges.some(e => intersect(p, e).length)) return true;
  }
  return false;
}

/**
 * The items joined end to end with the first one (within a ten-thousandth of a unit), in no set order. Every end is
 * put once in a grid of cells as wide as the tolerance, so each loose end looks only in the cells round it.
 */
export function chainFrom(ents: Ent[], start: Ent, tol = 1e-4): Ent[] {
  const ends = new Map<number, [Pt, Pt]>();
  const cell = tol > 0 ? tol : 1e-9;
  const key = (cx: number, cy: number) => `${cx},${cy}`;
  const grid = new Map<string, number[]>();
  for (const e of ents) {
    const pair = endsOf(e);
    if (!pair) continue;
    ends.set(e.id, pair);
    for (const p of pair) {
      const k = key(Math.floor(p.x / cell), Math.floor(p.y / cell));
      const ids = grid.get(k);
      if (ids) ids.push(e.id);
      else grid.set(k, [e.id]);
    }
  }
  const first = ends.get(start.id);
  if (!first) return [start];
  const found = new Set<number>([start.id]);
  const open: Pt[] = [...first];
  while (open.length) {
    const q = open.pop()!;
    const cx = Math.floor(q.x / cell), cy = Math.floor(q.y / cell);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (const id of grid.get(key(cx + dx, cy + dy)) ?? []) {
          if (found.has(id)) continue;
          const pair = ends.get(id)!;
          if (dist(pair[0], q) <= tol || dist(pair[1], q) <= tol) {
            found.add(id);
            open.push(pair[0], pair[1]);
          }
        }
      }
    }
  }
  return ents.filter(e => found.has(e.id));
}

/** The box around a set of items (construction lines left out). */
export function boxOfShapes(shapes: Shape[]): Box | null {
  const pts: Pt[] = [];
  for (const s of shapes) {
    const b = shapeBox(s);
    if (b) pts.push(P(b.x0, b.y0), P(b.x1, b.y1));
  }
  return boxOf(pts);
}

/**
 * A shape with its sizes changed to other units (k: 1/25.4 to inches, 25.4 to millimetres). A dimension keeps its
 * fineness: an inch is 25.4 mm, so it gets one decimal place more in inches (600 mm at 2 places is 23.622 in, not
 * 23.62) and one fewer in millimetres. An angle keeps its places (degrees do not change).
 */
export function toUnits(s: Shape, k: number): Shape {
  const t = scaleShape(s, P(0, 0), k);
  if (t.type !== 'dim' || t.kind === 'leader' || t.kind === 'angle') return t;
  return { ...t, dp: unitPlaces(t.dp, k) };
}

/** The decimal places a length shown to dp places takes in the other units (k as for toUnits). */
export function unitPlaces(dp: number, k: number): number {
  return Math.max(0, Math.min(8, dp + (k < 1 ? 1 : k > 1 ? -1 : 0)));
}
