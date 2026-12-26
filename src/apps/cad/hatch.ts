// Hatches: an area inside one or more closed boundaries, filled solid or with straight lines at an angle (one set,
// or two at right angles for a cross-hatch). Each boundary is kept as a closed polyline (points and bulges, so arcs and
// circles stay exact); boundaries inside another are islands, left empty (the even-odd rule: a point is filled when a
// line from it crosses the boundaries an odd number of times). Pattern lines run through 0,0 at their spacing, so
// two hatches side by side line up, as they do in AutoCAD.
import { P, bulgeArc, dist, polar, type Box, type Piece, type Pt } from './geom.ts';

export type HatchPattern = 'solid' | 'lines' | 'cross';

/** What each pattern is called in the menus and boxes. */
export const HATCH_PATTERNS: Record<HatchPattern, string> = { solid: 'Solid fill', lines: 'Lines at an angle', cross: 'Cross-hatch' };

/** One closed boundary: its corners, and the bulge of the span from each to the next (0 straight). */
export interface Loop {
  pts: Pt[];
  bulges: number[];
}

export interface HatchShape {
  type: 'hatch';
  /** The boundaries; any inside another are islands (left empty). */
  loops: Loop[];
  pattern: HatchPattern;
  /** The direction of the lines (radians, anticlockwise from across); a cross-hatch has a second set at right angles. */
  angle: number;
  /** How far apart the lines are, in the drawing's units. */
  space: number;
}

/** The spacing at scale 1: 3.175 mm (an eighth of an inch), as AutoCAD's ANSI31 pattern has it. */
export const baseSpace = (units: 'mm' | 'inch'): number => (units === 'mm' ? 3.175 : 0.125);

/** The most pattern lines one hatch is drawn or written with (closer than that, it is too fine to see or cut). */
export const MAX_HATCH_LINES = 20_000;

/** A loop's spans as pieces (lines and arcs), closed back to its first point. */
export function loopPieces(l: Loop): Piece[] {
  const out: Piece[] = [];
  const n = l.pts.length;
  for (let i = 0; i < n; i++) {
    const a = l.pts[i];
    const b = l.pts[(i + 1) % n];
    if (dist(a, b) < 1e-12) continue;
    const bulge = l.bulges[i] ?? 0;
    out.push(Math.abs(bulge) <= 1e-8 ? { k: 'seg', a, b } : bulgeArc(a, b, bulge));
  }
  return out;
}

/** All of a hatch's boundaries as pieces. */
export const hatchPieces = (s: HatchShape): Piece[] => s.loops.flatMap(loopPieces);

/** A loop as a polygon: arcs as short straight steps no further than tol from the true arc. */
export function loopPolygon(l: Loop, tol: number): Pt[] {
  const out: Pt[] = [];
  const n = l.pts.length;
  for (let i = 0; i < n; i++) {
    const a = l.pts[i];
    const b = l.pts[(i + 1) % n];
    out.push(a);
    const bulge = l.bulges[i] ?? 0;
    if (Math.abs(bulge) <= 1e-8 || dist(a, b) < 1e-12) continue;
    const arc = bulgeArc(a, b, bulge);
    const sweep = arc.a1 - arc.a0;
    const step = arc.r > tol ? 2 * Math.acos(Math.max(-1, 1 - tol / arc.r)) : sweep;
    const steps = Math.max(2, Math.min(720, Math.ceil(sweep / Math.max(step, 1e-6))));
    for (let k = 1; k < steps; k++) {
      // From a to b: anticlockwise for a bulge above 0, clockwise (back down the stored arc) below.
      const t = bulge > 0 ? arc.a0 + (sweep * k) / steps : arc.a1 - (sweep * k) / steps;
      out.push(polar(arc.c, arc.r, t));
    }
  }
  return out;
}

/** The step a hatch's arcs are drawn with, from the size of its boundaries (fine enough to see no corners). */
export function hatchTol(s: HatchShape): number {
  const b = hatchBox(s);
  const size = b ? Math.max(b.x1 - b.x0, b.y1 - b.y0) : 1;
  return Math.max(size * 2e-4, 1e-9);
}

export const hatchPolygons = (s: HatchShape, tol = hatchTol(s)): Pt[][] => s.loops.map(l => loopPolygon(l, tol)).filter(p => p.length >= 3);

/** The box round a hatch's boundaries (arcs bulging out of their corners included). */
export function hatchBox(s: HatchShape): Box | null {
  let b: Box | null = null;
  const take = (q: Pt) => {
    b = b ? { x0: Math.min(b.x0, q.x), y0: Math.min(b.y0, q.y), x1: Math.max(b.x1, q.x), y1: Math.max(b.y1, q.y) } : { x0: q.x, y0: q.y, x1: q.x, y1: q.y };
  };
  for (const p of hatchPieces(s)) {
    if (p.k === 'seg') {
      take(p.a);
      take(p.b);
    } else if (p.k === 'arc') {
      take(polar(p.c, p.r, p.a0));
      take(polar(p.c, p.r, p.a1));
      for (let q = Math.ceil(p.a0 / (Math.PI / 2)); q * (Math.PI / 2) <= p.a1; q++) take(polar(p.c, p.r, q * (Math.PI / 2)));
    }
  }
  return b;
}

/** Is q inside the polygon (even-odd)? */
export function inPolygon(poly: Pt[], q: Pt): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if ((a.y > q.y) !== (b.y > q.y) && q.x < ((b.x - a.x) * (q.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** Is q in the filled part of the hatch (inside its boundaries, not in an island)? */
export function insideHatch(s: HatchShape, q: Pt): boolean {
  let n = 0;
  for (const poly of hatchPolygons(s)) if (inPolygon(poly, q)) n++;
  return n % 2 === 1;
}

/** The directions of the pattern's lines: one, two at right angles for a cross-hatch, none for a solid fill. */
export const lineAngles = (s: HatchShape): number[] => (s.pattern === 'solid' ? [] : s.pattern === 'lines' ? [s.angle] : [s.angle, s.angle + Math.PI / 2]);

/**
 * The pattern lines inside the hatch, each as its two ends, or null when there would be more than `most` of them
 * (too close to see). Lines run through 0,0 and every `space` from it.
 */
export function hatchLines(s: HatchShape, most = MAX_HATCH_LINES, tol = hatchTol(s)): Array<[Pt, Pt]> | null {
  const polys = hatchPolygons(s, tol);
  const out: Array<[Pt, Pt]> = [];
  if (!(s.space > 0)) return null;
  const b = hatchBox(s);
  const near = 1e-9 * (b ? Math.max(b.x1 - b.x0, b.y1 - b.y0, 1) : 1);
  for (const angle of lineAngles(s)) {
    const d = P(Math.cos(angle), Math.sin(angle));
    const nrm = P(-d.y, d.x);
    // Boundary sides running along the lines: a line lying on one is not drawn (it would only draw over the edge).
    const along: Array<{ t: number; lo: number; hi: number }> = [];
    for (const poly of polys) {
      for (let i = 0; i < poly.length; i++) {
        const a = poly[i];
        const q = poly[(i + 1) % poly.length];
        const ta = a.x * nrm.x + a.y * nrm.y;
        const tq = q.x * nrm.x + q.y * nrm.y;
        if (Math.abs(ta - tq) > near) continue;
        const la = a.x * d.x + a.y * d.y;
        const lq = q.x * d.x + q.y * d.y;
        along.push({ t: ta, lo: Math.min(la, lq), hi: Math.max(la, lq) });
      }
    }
    let lo = Infinity;
    let hi = -Infinity;
    for (const poly of polys) for (const q of poly) {
      const t = q.x * nrm.x + q.y * nrm.y;
      lo = Math.min(lo, t);
      hi = Math.max(hi, t);
    }
    if (!(hi >= lo)) continue;
    const first = Math.ceil(lo / s.space);
    const last = Math.floor(hi / s.space);
    if (last - first + 1 > most) return null;
    for (let k = first; k <= last; k++) {
      const t = k * s.space;
      const cuts: number[] = [];
      for (const poly of polys) {
        for (let i = 0; i < poly.length; i++) {
          const a = poly[i];
          const b = poly[(i + 1) % poly.length];
          const ta = a.x * nrm.x + a.y * nrm.y - t;
          const tb = b.x * nrm.x + b.y * nrm.y - t;
          // Half-open, so a line through a corner counts it once.
          if ((ta > 0) === (tb > 0)) continue;
          const f = ta / (ta - tb);
          const x = a.x + (b.x - a.x) * f;
          const y = a.y + (b.y - a.y) * f;
          cuts.push(x * d.x + y * d.y);
        }
      }
      cuts.sort((u, v) => u - v);
      for (let i = 0; i + 1 < cuts.length; i += 2) {
        if (cuts[i + 1] - cuts[i] < 1e-12) continue;
        const m = (cuts[i] + cuts[i + 1]) / 2;
        if (along.some(e => Math.abs(e.t - t) <= near && m >= e.lo - near && m <= e.hi + near)) continue;
        const base = P(nrm.x * t, nrm.y * t);
        out.push([P(base.x + d.x * cuts[i], base.y + d.y * cuts[i]), P(base.x + d.x * cuts[i + 1], base.y + d.y * cuts[i + 1])]);
      }
      if (out.length > most) return null;
    }
  }
  return out;
}

/**
 * The filled area as four-sided pieces (each [bottom left, bottom right, top right, top left]), cut in strips across
 * between the boundaries' corners: what a solid fill becomes where only plain filled shapes can be written (an R12
 * DXF's SOLID items, a PDF page). Arcs are drawn within tol.
 */
export function fillStrips(s: HatchShape, tol = hatchTol(s)): Array<[Pt, Pt, Pt, Pt]> {
  const polys = hatchPolygons(s, tol);
  const edges: Array<[Pt, Pt]> = [];
  const ys: number[] = [];
  for (const poly of polys) {
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      ys.push(a.y);
      if (a.y !== b.y) edges.push(a.y < b.y ? [a, b] : [b, a]);
    }
  }
  const levels = [...new Set(ys)].sort((u, v) => u - v);
  const out: Array<[Pt, Pt, Pt, Pt]> = [];
  const xAt = (e: [Pt, Pt], y: number) => e[0].x + ((e[1].x - e[0].x) * (y - e[0].y)) / (e[1].y - e[0].y);
  for (let i = 0; i + 1 < levels.length; i++) {
    const y0 = levels[i];
    const y1 = levels[i + 1];
    if (y1 - y0 < 1e-12) continue;
    const ym = (y0 + y1) / 2;
    const cross = edges.filter(e => e[0].y < ym && e[1].y > ym).map(e => ({ x0: xAt(e, y0), x1: xAt(e, y1), xm: xAt(e, ym) }));
    cross.sort((u, v) => u.xm - v.xm);
    for (let k = 0; k + 1 < cross.length; k += 2) {
      const l = cross[k];
      const r = cross[k + 1];
      out.push([P(l.x0, y0), P(r.x0, y0), P(r.x1, y1), P(l.x1, y1)]);
    }
  }
  return out;
}

/** A circle as a loop: two half circles. */
export const circleLoop = (c: Pt, r: number): Loop => ({ pts: [P(c.x + r, c.y), P(c.x - r, c.y)], bulges: [1, 1] });

/** The area a hatch fills (outer boundaries less their islands), worked out on its polygons. */
export function hatchArea(s: HatchShape): number {
  const polys = hatchPolygons(s);
  let total = 0;
  for (const poly of polys) {
    let a = 0;
    const o = poly[0];
    for (let i = 1; i + 1 < poly.length; i++) a += (poly[i].x - o.x) * (poly[i + 1].y - o.y) - (poly[i + 1].x - o.x) * (poly[i].y - o.y);
    // Each boundary inside an odd number of others is an island.
    const depth = polys.filter(p => p !== poly && inPolygon(p, poly[0])).length;
    total += (depth % 2 ? -1 : 1) * Math.abs(a / 2);
  }
  return Math.max(0, total);
}

/** Whole turns are taken off an angle (a hatch's lines are the same every half turn; kept from 0 up to a half turn). */
export const lineAngle = (a: number): number => {
  const v = ((a % Math.PI) + Math.PI) % Math.PI;
  return v > Math.PI - 1e-12 ? 0 : v;
};
