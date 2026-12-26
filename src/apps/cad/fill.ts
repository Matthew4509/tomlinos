// Finding the area a hatch fills from a click inside it: the smallest closed boundary round the point (a closed
// polyline, a circle, a whole ellipse, a closed curve, or lines, arcs and open polylines that meet end to end and come
// back to their start), with every closed boundary inside that one as an island, left empty.
import { P, dist, intersect, sample, type Box, type Piece, type Pt } from './geom.ts';
import { circleLoop, inPolygon, loopPolygon, type Loop } from './hatch.ts';
import { chainFrom } from './edit.ts';
import { JOIN_TOL, join } from './modify.ts';
import { outlineOf, shapeBox, type Ent } from './model.ts';

/** A boundary found, as a loop, with its polygon (for inside tests), its area and the items it came from. */
interface Found {
  loop: Loop;
  poly: Pt[];
  area: number;
  from: number[];
}

const polyArea = (poly: Pt[]): number => {
  let a = 0;
  const o = poly[0];
  for (let i = 1; i + 1 < poly.length; i++) a += (poly[i].x - o.x) * (poly[i + 1].y - o.y) - (poly[i + 1].x - o.x) * (poly[i].y - o.y);
  return Math.abs(a / 2);
};

/** An item that is closed by itself as a loop: a closed polyline, a circle, a whole ellipse or a closed curve (as steps). */
function closedLoop(e: Ent): Loop | null {
  if (e.type === 'poly' && e.closed && e.pts.length >= 2) return { pts: e.pts, bulges: e.bulges };
  if (e.type === 'circle') return circleLoop(e.c, e.r);
  if ((e.type === 'ellipse' && e.t1 - e.t0 >= Math.PI * 2 - 1e-9) || (e.type === 'spline' && e.closed)) {
    const pts: Pt[] = [];
    for (const p of outlineOf(e)) pts.push(...sample(p, p.k === 'ell' ? 360 : 24).slice(0, -1));
    return pts.length >= 3 ? { pts, bulges: pts.map(() => 0) } : null;
  }
  return null;
}

const open = (e: Ent) => e.type === 'line' || e.type === 'arc' || (e.type === 'poly' && !e.closed);

function found(loop: Loop, from: number[], tol: number): Found | null {
  const poly = loopPolygon(loop, tol);
  if (poly.length < 3) return null;
  const area = polyArea(poly);
  return area > 1e-12 ? { loop, poly, area, from } : null;
}

/** The loops the open items in `items` make when joined end to end (only those that come back to their start). */
function joinedLoops(items: Ent[], tol: number): Found[] {
  const out: Found[] = [];
  for (const m of join(items, JOIN_TOL).made) {
    if (m.shape.type !== 'poly' || !m.shape.closed) continue;
    const f = found({ pts: m.shape.pts, bulges: m.shape.bulges }, m.from, tol);
    if (f) out.push(f);
  }
  return out;
}

/**
 * The area round q as a hatch's boundaries (the outside one first, then the islands inside it), and the items they
 * came from; or why there is none. Hatches, text, dimensions, points and construction lines are not boundaries.
 */
export function areaAt(ents: Ent[], q: Pt): { loops: Loop[]; from: number[] } | string {
  const usable = ents.filter(e => e.type !== 'hatch' && e.type !== 'text' && e.type !== 'dim' && e.type !== 'point' && e.type !== 'xline');
  let size = 1;
  for (const e of usable) {
    const b = shapeBox(e);
    if (b) size = Math.max(size, b.x1 - b.x0, b.y1 - b.y0);
  }
  const tol = size * 2e-4;
  const closed: Found[] = [];
  for (const e of usable) {
    const l = closedLoop(e);
    const f = l ? found(l, [e.id], tol) : null;
    if (f) closed.push(f);
  }
  // Open items: the chains of the nearest few crossed by a line from q to the right (one of them is the boundary).
  const opens = usable.filter(open);
  const reach = size * 4 + Math.abs(q.x) + 1;
  const ray: Piece = { k: 'seg', a: q, b: P(q.x + reach, q.y) };
  const hits: Array<{ e: Ent; d: number }> = [];
  for (const e of opens) {
    const b = shapeBox(e);
    if (b && (b.x1 < q.x || b.y0 > q.y || b.y1 < q.y)) continue;
    let d = Infinity;
    for (const p of outlineOf(e)) for (const x of intersect(p, ray)) d = Math.min(d, dist(x, q));
    if (d < Infinity) hits.push({ e, d });
  }
  hits.sort((a, b) => a.d - b.d);
  const tried = new Set<number>();
  const fromChains: Found[] = [];
  for (const { e } of hits.slice(0, 12)) {
    if (tried.has(e.id)) continue;
    const chain = chainFrom(opens, e, JOIN_TOL);
    for (const c of chain) tried.add(c.id);
    fromChains.push(...joinedLoops(chain, tol));
  }
  const round = [...closed, ...fromChains].filter(f => inPolygon(f.poly, q));
  if (!round.length) return 'There is no closed boundary round that point. Click inside a closed polyline, a circle, or an area closed all round by lines and arcs that meet end to end.';
  round.sort((a, b) => a.area - b.area);
  const outer = round[0];
  const box: Box = outer.poly.reduce((b, p) => ({ x0: Math.min(b.x0, p.x), y0: Math.min(b.y0, p.y), x1: Math.max(b.x1, p.x), y1: Math.max(b.y1, p.y) }), { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity });
  const within = (b: Box | null) => !!b && b.x0 >= box.x0 - tol && b.x1 <= box.x1 + tol && b.y0 >= box.y0 - tol && b.y1 <= box.y1 + tol;
  // Islands: closed boundaries wholly inside the outside one (open items inside it joined into theirs first).
  const used = new Set(outer.from);
  const inner = opens.filter(e => !used.has(e.id) && within(shapeBox(e)));
  const islands = [...closed.filter(f => !used.has(f.from[0])), ...joinedLoops(inner, tol)].filter(f =>
    f.area < outer.area * (1 - 1e-9) && f.poly.every(p => inPolygon(outer.poly, p) || dist(p, outer.poly[0]) < tol) && !inPolygon(f.poly, q));
  return { loops: [outer.loop, ...islands.map(f => f.loop)], from: [...outer.from, ...islands.flatMap(f => f.from)] };
}
