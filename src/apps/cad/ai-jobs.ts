// What CAD Draft offers the AI's CAD tools (ai/tools/groups/cad.ts): the drawing in its window, read and changed only
// through CAD Draft's own model code. Rectangles are model.ts's rectangle() (one closed polyline, as the Rectangle
// tool makes), circles, arcs and lines the same shapes the drawing tools add, dimensions made as the Dimension tools
// make them (the drawing's own text height, arrows and decimal places, on the Dimensions layer when it can be drawn
// on), text as the Text window makes it (on the Text layer), and a layer as the Layer menu makes one. The window does
// the change itself (hooks.change: its own commit(), so a job is a step on its own Undo, and every job the person
// allowed on one card is ONE step). Nothing is saved: the person saves.
//
// Every number a job carries is in the drawing's units, from its 0,0, x to the right and y up; angles in degrees,
// anticlockwise from pointing right. The tools say so (drawing_info first of all).
import type { CadDim, CadInfo, CadJob, CadSurface, JobResult } from '../../ai/tools/surfaces.ts';
import { allFinite } from './dxf.ts';
import { boxOfShapes } from './edit.ts';
import { P, angleOf, dist, normAngle, perp, polar, sub, unit, type Pt } from './geom.ts';
import {
  COLOUR_NAMES, DIMENSIONS, LAYER_COLOURS, LINE_TYPES, MAX_LAYERS, MAX_TEXT_LENGTH, QUARTER, TEXT, TYPE_NAMES, colourName, describe, fmtPt, outsideWorkpiece, rectangle,
  type Drawing, type Ent, type Layer, type LineType, type Shape,
} from './model.ts';
import type { DimShape, TextShape } from './notes.ts';

/** The most items one job adds (a hole pattern of 50 x 20 is 1,000). */
export const MOST_ITEMS = 1000;

/** A change the window makes: the layers after it (when they change), the layer new shapes go on, the items added. */
export interface CadEdit {
  layers?: Layer[];
  current?: string;
  add: Array<{ shape: Shape; layer: string }>;
}

/** What the window hands the surface. */
export interface CadHooks {
  name(): string;
  path(): string | null;
  /** True when what shows is as saved. */
  saved(): boolean;
  undoSteps(): number;
  drawing(): Drawing;
  /**
   * Makes the edit through the window's own commit(): one step on its Undo, joined to the step before when that was
   * made by an earlier job of the same card with nothing done in between. `step` false: no Undo step at all (only the
   * layer new shapes go on changes, as choosing it in the Layer menu does). Then shows the new items and says `said`.
   */
  change(edit: CadEdit, card: object, step: boolean, said: string): void;
}

const rad = (deg: number) => (deg * Math.PI) / 180;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The colours a layer can be given, by the names the Layer menu lists them by (lower case). */
export const LAYER_COLOUR_NAMES: readonly string[] = Object.values(COLOUR_NAMES).map(n => n.toLowerCase());

/** A layer colour by its name (grey or gray, any case), or null. */
export function layerColour(name: string): string | null {
  const want = name.trim().toLowerCase().replace(/\s+/g, ' ').replace(/^gray$/, 'grey');
  return Object.entries(COLOUR_NAMES).find(([, n]) => n.toLowerCase() === want)?.[0] ?? null;
}

/** A layer usable for notes (text or dimensions): that layer when it is there, showing and not locked, else the one in use. */
function noteLayer(d: Drawing, name: string): string {
  const l = d.layers.find(x => x.name === name);
  return l && l.on && !l.locked ? name : d.current;
}

/** Why nothing can be drawn on a layer now, or null. */
function lockedWhy(d: Drawing, name: string): string | null {
  const l = d.layers.find(x => x.name === name);
  return l?.locked ? `The layer “${name}” is locked, so nothing can be drawn on it. The person can unlock it in the Layer menu, or use cad_layer to draw on another layer.` : null;
}

type Built = { ok: true; edit: CadEdit; step: boolean; places: number; note?: string } | { ok: false; why: string };

/** The edit a job makes, worked out from the drawing as it is now (nothing changed). */
export function buildEdit(job: CadJob, d: Drawing): Built {
  const fail = (why: string): Built => ({ ok: false, why });
  const onCurrent = (shapes: Shape[]): Built => {
    const why = lockedWhy(d, d.current);
    if (why) return fail(why);
    if (shapes.length > MOST_ITEMS) return fail(`That is ${shapes.length} items; one job adds at most ${MOST_ITEMS}.`);
    return { ok: true, edit: { add: shapes.map(shape => ({ shape, layer: d.current })) }, step: true, places: shapes.length };
  };
  switch (job.op) {
    case 'lines': {
      const pts = job.points.map(([x, y]) => P(x, y));
      if (pts.length < 2) return fail('A line needs at least two points.');
      if (job.closed && pts.length < 3) return fail('A closed shape needs at least three points.');
      if (job.polyline) {
        const kept = pts.filter((p, i) => i === 0 || dist(p, pts[i - 1]) > 1e-12);
        if (job.closed && kept.length > 2 && dist(kept[0], kept[kept.length - 1]) < 1e-12) kept.pop();
        if (kept.length < (job.closed ? 3 : 2)) return fail('The points are all in one place: there is nothing to draw.');
        return onCurrent([{ type: 'poly', pts: kept, bulges: kept.map(() => 0), closed: job.closed }]);
      }
      const shapes: Shape[] = [];
      const spans = job.closed ? pts.length : pts.length - 1;
      for (let i = 0; i < spans; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        if (dist(a, b) > 1e-12) shapes.push({ type: 'line', a, b });
      }
      if (!shapes.length) return fail('The points are all in one place: there is nothing to draw.');
      return onCurrent(shapes);
    }
    case 'rect': {
      const s = rectangle(P(job.x0, job.y0), P(job.x1, job.y1), Math.max(0, job.r));
      if (!s) return fail('The rectangle has no width or no height.');
      return onCurrent([s]);
    }
    case 'circles': {
      if (!job.circles.length) return fail('There are no circles to draw.');
      if (job.circles.some(c => !(c.r > 0))) return fail('A circle needs a size above 0.');
      return onCurrent(job.circles.map(c => ({ type: 'circle', c: P(c.x, c.y), r: c.r })));
    }
    case 'arc': {
      if (!(job.r > 0)) return fail('An arc needs a radius above 0.');
      const a0 = normAngle(rad(job.start));
      const span = normAngle(rad(job.end) - rad(job.start));
      if (span < 1e-9 || 2 * Math.PI - span < 1e-9) return fail('The arc starts and ends at the same angle: for a whole circle use cad_circle.');
      return onCurrent([{ type: 'arc', c: P(job.x, job.y), r: job.r, a0, a1: a0 + span }]);
    }
    case 'dims': {
      const st = d.style;
      const layer = noteLayer(d, DIMENSIONS);
      const why = lockedWhy(d, layer);
      if (why) return fail(why);
      const shapes: DimShape[] = [];
      for (const m of job.dims) {
        if (m.kind === 'radius' || m.kind === 'diameter') {
          if (!(m.r > 0)) return fail('A radius or diameter dimension needs a circle with a size above 0.');
          const c = P(m.x, m.y);
          const a = rad(m.angle);
          shapes.push({ type: 'dim', kind: m.kind, pts: [c, polar(c, m.r, a), polar(c, m.r + 4 * st.dimH, a)], dir: 0, h: st.dimH, arrow: st.arrow, dp: st.dp, text: m.text });
          continue;
        }
        const l = m as Extract<CadDim, { side: unknown }>;
        const a = P(l.x1, l.y1);
        const b = P(l.x2, l.y2);
        if (dist(a, b) < 1e-12) return fail('The two points of a dimension are the same: there is nothing to measure.');
        if (l.kind === 'horizontal' && Math.abs(a.x - b.x) < 1e-12) return fail('The two points are straight above each other, so a horizontal dimension would measure 0. Use vertical.');
        if (l.kind === 'vertical' && Math.abs(a.y - b.y) < 1e-12) return fail('The two points are level, so a vertical dimension would measure 0. Use horizontal.');
        let at: Pt;
        let dir: number;
        if (l.kind === 'aligned') {
          dir = angleOf(sub(b, a));
          const n = perp(unit(sub(b, a)));
          const k = l.side === 'right' || l.side === 'below' ? -l.offset : l.offset;
          at = P((a.x + b.x) / 2 + n.x * k, (a.y + b.y) / 2 + n.y * k);
        } else if (l.kind === 'horizontal') {
          dir = 0;
          at = P((a.x + b.x) / 2, l.side === 'above' ? Math.max(a.y, b.y) + l.offset : Math.min(a.y, b.y) - l.offset);
        } else {
          dir = Math.PI / 2;
          at = P(l.side === 'left' ? Math.min(a.x, b.x) - l.offset : Math.max(a.x, b.x) + l.offset, (a.y + b.y) / 2);
        }
        shapes.push({ type: 'dim', kind: l.kind === 'aligned' ? 'aligned' : 'linear', pts: [a, b, at], dir, h: st.dimH, arrow: st.arrow, dp: st.dp, text: l.text });
      }
      if (!shapes.length) return fail('There are no dimensions to add.');
      return { ok: true, edit: { add: shapes.map(shape => ({ shape, layer })) }, step: true, places: shapes.length };
    }
    case 'text': {
      const words = job.text.replace(/\r\n?/g, '\n');
      if (!words.trim()) return fail('There are no words to write.');
      if (words.length > MAX_TEXT_LENGTH) return fail(`At most ${MAX_TEXT_LENGTH} letters in one text.`);
      const h = job.h ?? d.style.textH;
      if (!(h > 0)) return fail('The letters need a height above 0.');
      const layer = noteLayer(d, TEXT);
      const why = lockedWhy(d, layer);
      if (why) return fail(why);
      const t: TextShape = { type: 'text', p: P(job.x, job.y), text: words, h, angle: rad(job.angle), align: job.align };
      return { ok: true, edit: { add: [{ shape: t, layer }] }, step: true, places: 1 };
    }
    case 'layer': {
      const name = job.name.trim().replace(/\s+/g, ' ');
      if (!name) return fail('The layer needs a name.');
      if (name.length > 64) return fail('A layer name has at most 64 letters.');
      if (/[\u0000-\u001f]/.test(name)) return fail('A layer name cannot hold control characters.');
      const colour = job.colour === null ? null : layerColour(job.colour);
      if (job.colour !== null && !colour) return fail(`“${job.colour.slice(0, 30)}” is not a layer colour. These are: ${LAYER_COLOUR_NAMES.join(', ')}.`);
      const lineType = job.lineType as LineType | null;
      if (lineType !== null && !Object.hasOwn(LINE_TYPES, lineType)) return fail(`A line type is one of: ${Object.keys(LINE_TYPES).join(', ')}.`);
      const there = d.layers.find(l => l.name === name) ?? d.layers.find(l => l.name.toLowerCase() === name.toLowerCase());
      if (there) {
        if (there.locked) return fail(`The layer “${there.name}” is locked. The person can unlock it in the Layer menu.`);
        const look = (colour && colour !== there.colour) || (lineType && lineType !== there.lineType);
        if (!look) return { ok: true, edit: { current: there.name, add: [] }, step: false, places: 0, note: there.on ? undefined : `The layer “${there.name}” is hidden, so what is drawn on it will not show until the person shows it.` };
        return {
          ok: true, step: true, places: 0,
          edit: { current: there.name, layers: d.layers.map(l => (l === there ? { ...l, ...(colour ? { colour } : {}), ...(lineType ? { lineType } : {}) } : l)), add: [] },
        };
      }
      if (d.layers.length >= MAX_LAYERS) return fail(`The drawing has ${MAX_LAYERS} layers, the most it can keep.`);
      const used = new Set(d.layers.map(l => l.colour));
      const pick = colour ?? LAYER_COLOURS.find(c => !used.has(c)) ?? LAYER_COLOURS[0];
      return { ok: true, step: true, places: 0, edit: { current: name, layers: [...d.layers, { name, colour: pick, on: true, locked: false, lineType: lineType ?? 'continuous' }], add: [] } };
    }
  }
}

/** The rectangles, oldest first: each a closed polyline (square or with rounded corners) whose points all lie on its box's sides. */
export function rectsOf(ents: readonly Ent[]): Array<{ x0: number; y0: number; x1: number; y1: number }> {
  const found: Array<{ x0: number; y0: number; x1: number; y1: number }> = [];
  for (const e of ents) {
    if (e.type !== 'poly' || !e.closed || e.pts.length < 4) continue;
    if (!e.bulges.every(b => Math.abs(b) < 1e-12 || Math.abs(Math.abs(b) - QUARTER) < 1e-9)) continue;
    const xs = e.pts.map(p => p.x);
    const ys = e.pts.map(p => p.y);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const tol = 1e-9 * Math.max(1, x1 - x0, y1 - y0);
    const onSide = (p: Pt) => Math.abs(p.x - x0) < tol || Math.abs(p.x - x1) < tol || Math.abs(p.y - y0) < tol || Math.abs(p.y - y1) < tol;
    // Each straight span runs along a side (no slanted edge), so it is a rectangle, not some other shape.
    const square = e.pts.every((p, k) => {
      const q = e.pts[(k + 1) % e.pts.length];
      return Math.abs(e.bulges[k] ?? 0) > 1e-12 || Math.abs(p.x - q.x) < tol || Math.abs(p.y - q.y) < tol;
    });
    if (x1 - x0 > tol && y1 - y0 > tol && square && e.pts.every(onSide)) found.push({ x0, y0, x1, y1 });
  }
  return found;
}

/** The newest rectangle, or null. */
export const lastRectOf = (ents: readonly Ent[]) => rectsOf(ents).at(-1) ?? null;

/** One line for an item, as Utils › List says it (the corners of a polyline too, up to 16). */
export function itemLine(e: Ent, d: Drawing): string {
  const u = d.units;
  const parts = describe(e, u, true);
  if (e.type === 'poly') {
    const shown = e.pts.slice(0, 16).map(p => fmtPt(p, u)).join('; ');
    parts.push(`corners ${shown}${e.pts.length > 16 ? `; and ${e.pts.length - 16} more` : ''}`);
  }
  return `#${e.id} ${parts.join('; ')}`;
}

export function cadInfo(d: Drawing, saved: boolean, undo: number): CadInfo {
  const counts = new Map<string, number>();
  const onLayer = new Map<string, number>();
  for (const e of d.ents) {
    counts.set(TYPE_NAMES[e.type], (counts.get(TYPE_NAMES[e.type]) ?? 0) + 1);
    onLayer.set(e.layer, (onLayer.get(e.layer) ?? 0) + 1);
  }
  const b = boxOfShapes(d.ents);
  return {
    units: d.units,
    layers: d.layers.map(l => ({ name: l.name, colour: colourName(l.colour), lineType: l.lineType, on: l.on, locked: l.locked, items: onLayer.get(l.name) ?? 0 })),
    current: d.current,
    counts: [...counts].map(([type, n]) => ({ type, n })),
    items: d.ents.length,
    extent: b ? { x0: b.x0, y0: b.y0, x1: b.x1, y1: b.y1 } : null,
    workpiece: d.workpiece ? { ...d.workpiece } : null,
    outside: d.workpiece ? d.ents.filter(e => outsideWorkpiece(e, d.workpiece!)).length : 0,
    textH: d.style.textH, dimH: d.style.dimH, dp: d.style.dp,
    saved, undo,
  };
}

/** What the drawing in a CAD Draft window offers the AI's CAD tools. */
export function cadSurface(hooks: CadHooks): CadSurface {
  const check = (job: CadJob): Built => {
    const got = buildEdit(job, hooks.drawing());
    if (got.ok && !got.edit.add.every(a => allFinite(a.shape))) return { ok: false, why: 'A size in it is beyond any number, so nothing was changed.' };
    return got;
  };
  return {
    kind: 'cad', app: 'cad',
    name: () => hooks.name(),
    path: () => hooks.path(),
    info: () => cadInfo(hooks.drawing(), hooks.saved(), hooks.undoSteps()),
    list(layer) {
      const d = hooks.drawing();
      return d.ents.filter(e => layer === null || e.layer === layer).map(e => itemLine(e, d));
    },
    rects: () => rectsOf(hooks.drawing().ents),
    lastCircle() {
      const ents = hooks.drawing().ents;
      for (let i = ents.length - 1; i >= 0; i--) {
        const e = ents[i];
        if (e.type === 'circle') return { x: e.c.x, y: e.c.y, r: e.r };
      }
      return null;
    },
    plan(job): JobResult {
      const got = check(job);
      return got.ok ? { ok: true, places: got.places, ...(got.note ? { note: got.note } : {}) } : got;
    },
    apply(job, card): JobResult {
      const got = check(job);
      if (!got.ok) return got;
      const d = hooks.drawing();
      const layer = got.edit.add[0]?.layer;
      const hidden = layer !== undefined && d.layers.find(l => l.name === layer)?.on === false;
      hooks.change(got.edit, card, got.step, got.places ? `The Assistant drew ${plural(got.places, 'item')}.` : `The Assistant set the layer “${got.edit.current}”.`);
      const note = got.note ?? (hidden ? `They are on the layer “${layer}”, which is hidden, so they do not show until the person shows it.` : undefined);
      return { ok: true, places: got.places, ...(note ? { note } : {}) };
    },
  };
}
