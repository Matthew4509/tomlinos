// A CAD Draft drawing: its units, its layers and its items (lines, arcs, circles, ellipses, polylines, curves through
// points, points, construction lines and hatches; each in its layer's colour and line type, or its own), kept as the true shapes in millimetres or inches, never as pixels. Also
// the pieces each item is made of, its snap points, and the .tcad file (JSON) it is saved as.
import {
  P, TAU, add, angleOf, at, boxOf, bulgeArc, curveThrough, dist, domain, ellN, isFull, joinBoxes, mid, mul, normAngle, pieceBox, polar, sub, trimZeros,
  type Box, type Piece, type Pt,
} from './geom.ts';
import { arcGoesAsLines, arcInside, defaultStyle, dimLabel, notePieces, type DimShape, type NoteStyle, type TextShape } from './notes.ts';
import { readPhoto, type Photo } from './photo.ts';
import { WARP_NAMES, isFlat, readBox } from './textbox.ts';
import { HATCH_PATTERNS, baseSpace, hatchArea, hatchPieces, type HatchPattern, type HatchShape, type Loop } from './hatch.ts';

export type Units = 'mm' | 'inch';

export type LineType = 'continuous' | 'dashed' | 'centre' | 'hidden' | 'dotted';

export const LINE_TYPES: Record<LineType, string> = {
  continuous: 'Continuous', dashed: 'Dashed', centre: 'Centre (long and short)', hidden: 'Hidden (short dashes)', dotted: 'Dotted',
};

export interface Layer {
  name: string;
  /** A colour as #rrggbb, drawn on the dark blue drawing area. */
  colour: string;
  on: boolean;
  locked: boolean;
  lineType: LineType;
}

export type Shape =
  | { type: 'line'; a: Pt; b: Pt }
  | { type: 'arc'; c: Pt; r: number; a0: number; a1: number }
  | { type: 'circle'; c: Pt; r: number }
  | { type: 'ellipse'; c: Pt; m: Pt; ratio: number; t0: number; t1: number }
  /** bulges[i] belongs to the span from pts[i] to the next point (0 straight; tan of a quarter of the turn). */
  | { type: 'poly'; pts: Pt[]; bulges: number[]; closed: boolean }
  /** A smooth curve through the fit points. */
  | { type: 'spline'; fit: Pt[]; closed: boolean }
  | { type: 'point'; p: Pt }
  /** An endless construction line through p along the unit direction d. */
  | { type: 'xline'; p: Pt; d: Pt }
  | TextShape
  | DimShape
  /** A filled area (solid, or lines at an angle) inside closed boundaries. */
  | HatchShape;

/** Text and dimensions: notes on the drawing, which snaps, trim, extend and offset leave alone. */
export type Note = TextShape | DimShape;
export const isNote = (s: Shape): s is Note => s.type === 'text' || s.type === 'dim';

/**
 * An item: its shape, its id and its layer, and a colour and line type of its own when it has them (otherwise it is
 * drawn in its layer's).
 */
export type Ent = Shape & { id: number; layer: string; colour?: string; lineType?: LineType };

/** An item's own colour and line type (none: its layer's), as copied onto a changed or new item made from it. */
export function ownLook(e: { colour?: string; lineType?: LineType }): { colour?: string; lineType?: LineType } {
  const out: { colour?: string; lineType?: LineType } = {};
  if (e.colour) out.colour = e.colour;
  if (e.lineType) out.lineType = e.lineType;
  return out;
}

/** The colour and line type an item is drawn in: its own, or its layer's. */
export const lookIn = (e: { colour?: string; lineType?: LineType }, layer: Layer): { colour: string; lineType: LineType } => ({ colour: e.colour ?? layer.colour, lineType: e.lineType ?? layer.lineType });

export interface Drawing {
  units: Units;
  layers: Layer[];
  /** New items go on this layer. */
  current: string;
  ents: Ent[];
  /** Sizes for new text and dimensions. */
  style: NoteStyle;
  /** A photo under the drawing, to trace over (never written to a DXF). */
  photo: Photo | null;
  /** The workpiece: from 0,0 to w across and h up; none when left out. */
  workpiece: Workpiece | null;
}

/** The material or machine table drawn on, from 0,0 to w across and h up. */
export interface Workpiece {
  w: number;
  h: number;
}

/**
 * A polyline span bulging less than this is drawn straight: its arc would be centred millions of times its length
 * away, and points worked out from so far off lose their last decimals (a 1000 long span bulging 1e-8 is 0.0000025 off
 * straight).
 */
export const STRAIGHT_BULGE = 1e-8;
/** A bulge past this makes an arc whose size is beyond any number: a drawing with one is not opened or saved. */
export const MAX_BULGE = 1e100;

export const GEOMETRY = 'Geometry';
export const CONSTRUCTION = 'Construction';
export const DIMENSIONS = 'Dimensions';
export const TEXT = 'Text';

export function newDrawing(units: Units = 'mm'): Drawing {
  return {
    units,
    layers: [
      { name: GEOMETRY, colour: '#ffffff', on: true, locked: false, lineType: 'continuous' },
      { name: CONSTRUCTION, colour: '#e040e0', on: true, locked: false, lineType: 'dashed' },
      { name: DIMENSIONS, colour: '#60ff60', on: true, locked: false, lineType: 'continuous' },
      { name: TEXT, colour: '#ffe040', on: true, locked: false, lineType: 'continuous' },
    ],
    current: GEOMETRY,
    ents: [],
    style: defaultStyle(units === 'inch'),
    photo: null,
    workpiece: null,
  };
}

/**
 * Has the drawing layers of its own to look after: more than one besides the three CAD Draft keeps for construction
 * lines, dimensions and text, or any layer hidden or locked (which only the layer menus can show or unlock)?
 */
export function hasOwnLayers(d: Drawing): boolean {
  const kept = new Set([CONSTRUCTION, DIMENSIONS, TEXT]);
  return d.layers.filter(l => !kept.has(l.name)).length > 1 || d.layers.some(l => !l.on || l.locked);
}

/** Colours given to new layers in turn: each clear on the dark blue. */
export const LAYER_COLOURS = ['#40e0ff', '#ff8040', '#ff6090', '#c0a0ff', '#a0ffd0', '#ffe040', '#60ff60', '#e040e0', '#ffffff'];

/** The colours a layer can have, each with the name it is listed by (colour alone never tells them apart). */
export const COLOUR_NAMES: Record<string, string> = {
  '#ffffff': 'White', '#e040e0': 'Magenta', '#40e0ff': 'Light blue', '#ffe040': 'Yellow', '#60ff60': 'Green',
  '#ff8040': 'Orange', '#ff6090': 'Pink', '#c0a0ff': 'Lilac', '#a0ffd0': 'Mint', '#ff4040': 'Red', '#4080ff': 'Blue', '#c0c0c0': 'Grey',
};
export const colourName = (c: string) => COLOUR_NAMES[c] ?? c;

export const TYPE_NAMES: Record<Shape['type'], string> = {
  line: 'Line', arc: 'Arc', circle: 'Circle', ellipse: 'Ellipse', poly: 'Polyline', spline: 'Curve through points', point: 'Point', xline: 'Construction line',
  text: 'Text', dim: 'Dimension', hatch: 'Hatch',
};

// ---- Pieces and snap points ----------------------------------------------------------------------------------------

export function polyPieces(pts: Pt[], bulges: number[], closed: boolean): Piece[] {
  const out: Piece[] = [];
  const n = pts.length;
  const spans = closed ? n : n - 1;
  for (let i = 0; i < spans; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    if (dist(a, b) < 1e-12) continue;
    const bulge = bulges[i] ?? 0;
    out.push(Math.abs(bulge) <= STRAIGHT_BULGE ? { k: 'seg', a, b } : bulgeArc(a, b, bulge));
  }
  return out;
}

export function piecesOf(s: Shape): Piece[] {
  switch (s.type) {
    case 'line':
      return [{ k: 'seg', a: s.a, b: s.b }];
    case 'arc':
      return [{ k: 'arc', c: s.c, r: s.r, a0: s.a0, a1: s.a1 }];
    case 'circle':
      return [{ k: 'arc', c: s.c, r: s.r, a0: 0, a1: TAU }];
    case 'ellipse':
      return [{ k: 'ell', c: s.c, m: s.m, ratio: s.ratio, t0: s.t0, t1: s.t1 }];
    case 'poly':
      return polyPieces(s.pts, s.bulges, s.closed);
    case 'spline':
      return curveThrough(s.fit, s.closed);
    case 'point':
      return [];
    case 'xline':
      return [{ k: 'xline', p: s.p, d: s.d }];
    case 'text':
    case 'dim':
    case 'hatch':
      return [];
  }
}

/** An item's outline and box, worked out once per item (items are replaced, never changed, when edited). */
const outlines = new WeakMap<Shape, Piece[]>();
const boxes = new WeakMap<Shape, Box | null>();

/** What an item is drawn with: its pieces, or a text's or dimension's lines and letters. */
export function outlineOf(s: Shape): Piece[] {
  let out = outlines.get(s);
  if (!out) {
    out = isNote(s) ? notePieces(s) : s.type === 'hatch' ? hatchPieces(s) : piecesOf(s);
    outlines.set(s, out);
  }
  return out;
}

export type SnapKind = 'end' | 'mid' | 'centre' | 'quadrant' | 'point';

/** The fixed snap points of an item: ends, middles, centres, quadrants and points. */
export function snapPoints(s: Shape): Array<{ p: Pt; kind: SnapKind }> {
  const out: Array<{ p: Pt; kind: SnapKind }> = [];
  const quads = (c: Pt, r: number, a0: number, a1: number) => {
    for (let q = 0; q < 4; q++) {
      const a = (q * Math.PI) / 2;
      if (isFull(a0, a1) || normAngle(a - a0) <= a1 - a0 + 1e-12) out.push({ p: polar(c, r, a), kind: 'quadrant' });
    }
  };
  switch (s.type) {
    case 'line':
      out.push({ p: s.a, kind: 'end' }, { p: s.b, kind: 'end' }, { p: mid(s.a, s.b), kind: 'mid' });
      break;
    case 'arc':
      out.push({ p: polar(s.c, s.r, s.a0), kind: 'end' }, { p: polar(s.c, s.r, s.a1), kind: 'end' }, { p: polar(s.c, s.r, (s.a0 + s.a1) / 2), kind: 'mid' }, { p: s.c, kind: 'centre' });
      quads(s.c, s.r, s.a0, s.a1);
      break;
    case 'circle':
      out.push({ p: s.c, kind: 'centre' });
      quads(s.c, s.r, 0, TAU);
      break;
    case 'ellipse': {
      const piece: Piece = { k: 'ell', c: s.c, m: s.m, ratio: s.ratio, t0: s.t0, t1: s.t1 };
      out.push({ p: s.c, kind: 'centre' });
      if (!isFull(s.t0, s.t1)) out.push({ p: at(piece, s.t0), kind: 'end' }, { p: at(piece, s.t1), kind: 'end' }, { p: at(piece, (s.t0 + s.t1) / 2), kind: 'mid' });
      const n = ellN(s.m, s.ratio);
      [s.m, n, mul(s.m, -1), mul(n, -1)].forEach((v, q) => {
        if (isFull(s.t0, s.t1) || normAngle((q * Math.PI) / 2 - s.t0) <= s.t1 - s.t0 + 1e-12) out.push({ p: add(s.c, v), kind: 'quadrant' });
      });
      break;
    }
    case 'poly':
      for (const p of s.pts) out.push({ p, kind: 'end' });
      for (const piece of polyPieces(s.pts, s.bulges, s.closed)) {
        if (piece.k === 'seg') out.push({ p: mid(piece.a, piece.b), kind: 'mid' });
        else if (piece.k === 'arc') {
          out.push({ p: polar(piece.c, piece.r, (piece.a0 + piece.a1) / 2), kind: 'mid' }, { p: piece.c, kind: 'centre' });
          quads(piece.c, piece.r, piece.a0, piece.a1);
        }
      }
      break;
    case 'spline':
      for (const p of s.fit) out.push({ p, kind: 'end' });
      break;
    case 'point':
      out.push({ p: s.p, kind: 'point' });
      break;
    case 'xline':
    case 'text':
      out.push({ p: s.p, kind: 'point' });
      break;
    case 'dim':
    case 'hatch':
      break;
  }
  return out;
}

const snaps = new WeakMap<Shape, Array<{ p: Pt; kind: SnapKind }>>();

/** An item's pieces and fixed snap points, worked out once per item for snapping on every pointer move (read only). */
export const cachedPieces = (s: Shape): Piece[] => (isNote(s) || s.type === 'hatch' ? [] : outlineOf(s));
export function cachedSnapPoints(s: Shape): ReadonlyArray<{ p: Pt; kind: SnapKind }> {
  let out = snaps.get(s);
  if (!out) {
    out = snapPoints(s);
    snaps.set(s, out);
  }
  return out;
}

/** The box around an item (null for a construction line, which has no end). */
export function shapeBox(s: Shape): Box | null {
  let box = boxes.get(s);
  if (box !== undefined) return box;
  box = null;
  if (s.type === 'point') box = boxOf([s.p]);
  else for (const p of outlineOf(s)) box = joinBoxes(box, pieceBox(p));
  boxes.set(s, box);
  return box;
}

/** The largest side a workpiece may have (a kilometre in millimetres). */
export const MAX_WORKPIECE = 1e6;

/** Reads a workpiece from a .tcad file; anything missing or impossible is no workpiece. */
export function readWorkpiece(v: unknown): Workpiece | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const ok = (x: unknown) => typeof x === 'number' && Number.isFinite(x) && x > 0 && x <= MAX_WORKPIECE;
  return ok(o.w) && ok(o.h) ? { w: o.w as number, h: o.h as number } : null;
}

/** Does an item reach outside the workpiece (touching its edge is inside)? Construction lines never count. */
export function outsideWorkpiece(e: Shape, wp: Workpiece): boolean {
  if (e.type === 'xline') return false;
  const b = shapeBox(e);
  if (!b) return false;
  const tol = 1e-9 * Math.max(wp.w, wp.h, 1);
  return b.x0 < -tol || b.y0 < -tol || b.x1 > wp.w + tol || b.y1 > wp.h + tol;
}

/**
 * The workpiece that fits round what is drawn: from 0,0 to past the furthest item up and to the right, rounded up
 * (to a whole millimetre, or a quarter of an inch); null when nothing reaches up and right of 0,0.
 */
export function fitWorkpiece(ents: Shape[], u: Units): Workpiece | null {
  let x = 0;
  let y = 0;
  for (const e of ents) {
    if (e.type === 'xline') continue;
    const b = shapeBox(e);
    if (!b) continue;
    x = Math.max(x, b.x1);
    y = Math.max(y, b.y1);
  }
  if (!(x > 0) || !(y > 0)) return null;
  const step = u === 'mm' ? 1 : 0.25;
  const up = (v: number) => Math.min(MAX_WORKPIECE, Math.ceil(v / step - 1e-9) * step);
  return { w: up(x), h: up(y) };
}

/** A workpiece kept to use again, with its name and the units it was set in. */
export interface WorkpiecePreset extends Workpiece {
  name: string;
  units: Units;
}

/** How many workpiece presets are kept. */
export const MAX_PRESETS = 10;

/** The name a preset gets when none is typed: Preset 1000 x 500. */
export const presetName = (w: number, h: number, u: Units): string => `Preset ${fmt(w, u)} x ${fmt(h, u)}`;

/** Whether a preset has the name it gets when none is typed (Preset 1000 x 500), not one of the person's own. */
const unnamed = (q: WorkpiecePreset): boolean => q.name === presetName(q.w, q.h, q.units);

/**
 * The presets with one more kept, each in its place, and the one let go to make room (or null). A preset of the same
 * name is replaced where it is. One of the same size is replaced only when it has no name of its own (Preset 1000 x
 * 500), and a new one with no name of its own is not kept twice beside a named one of that size: a named preset is
 * never replaced by another of another name. A new one goes last, and past the tenth the oldest (the first) goes.
 */
export function addPreset(list: WorkpiecePreset[], p: WorkpiecePreset): { list: WorkpiecePreset[]; dropped: WorkpiecePreset | null } {
  const same = (q: WorkpiecePreset) => q.units === p.units && Math.abs(q.w - p.w) < 1e-9 && Math.abs(q.h - p.h) < 1e-9;
  const byName = list.findIndex(q => q.name === p.name);
  const at = byName >= 0 ? byName : list.findIndex(q => same(q) && unnamed(q));
  if (at >= 0) return { list: list.map((q, i) => (i === at ? p : q)), dropped: null };
  if (unnamed(p) && list.some(same)) return { list, dropped: null };
  const all = [...list, p];
  return { list: all.slice(-MAX_PRESETS), dropped: all.length > MAX_PRESETS ? all[0] : null };
}

/** The presets with one more kept (addPreset, without the one let go). */
export const keepPreset = (list: WorkpiecePreset[], p: WorkpiecePreset): WorkpiecePreset[] => addPreset(list, p).list;

/** The presets with the one at `at` changed in its place (any other of the same name goes). */
export function changePreset(list: WorkpiecePreset[], at: number, p: WorkpiecePreset): WorkpiecePreset[] {
  return list.map((q, i) => (i === at ? p : q)).filter((q, i) => i === at || q.name !== p.name);
}

/** Reads the kept presets; anything damaged is left out. */
export function readPresets(v: unknown): WorkpiecePreset[] {
  if (!Array.isArray(v)) return [];
  const out: WorkpiecePreset[] = [];
  for (const x of v) {
    const wp = readWorkpiece(x);
    const o = x as Record<string, unknown>;
    if (!wp || typeof o.name !== 'string' || !o.name.trim() || o.name.length > 80) continue;
    out.push({ ...wp, name: o.name, units: o.units === 'inch' ? 'inch' : 'mm' });
  }
  return out.slice(0, MAX_PRESETS);
}

/** The two ends of an open item (for following a chain), or null for closed or endless ones. */
export function endsOf(s: Shape): [Pt, Pt] | null {
  switch (s.type) {
    case 'line':
      return [s.a, s.b];
    case 'arc':
      return [polar(s.c, s.r, s.a0), polar(s.c, s.r, s.a1)];
    case 'ellipse': {
      if (isFull(s.t0, s.t1)) return null;
      const piece: Piece = { k: 'ell', c: s.c, m: s.m, ratio: s.ratio, t0: s.t0, t1: s.t1 };
      return [at(piece, s.t0), at(piece, s.t1)];
    }
    case 'poly':
      return s.closed || s.pts.length < 2 ? null : [s.pts[0], s.pts[s.pts.length - 1]];
    case 'spline':
      return s.closed || s.fit.length < 2 ? null : [s.fit[0], s.fit[s.fit.length - 1]];
    default:
      return null;
  }
}

// ---- Shapes the tools make -----------------------------------------------------------------------------------------

/** tan(22.5 degrees): the bulge of a quarter circle. */
export const QUARTER = Math.tan(Math.PI / 8);

/** A rectangle from two corners, with rounded corners of radius r (0 for square ones). Drawn anticlockwise. */
export function rectangle(c1: Pt, c2: Pt, r = 0): Shape | null {
  const x0 = Math.min(c1.x, c2.x);
  const x1 = Math.max(c1.x, c2.x);
  const y0 = Math.min(c1.y, c2.y);
  const y1 = Math.max(c1.y, c2.y);
  if (x1 - x0 < 1e-12 || y1 - y0 < 1e-12) return null;
  const rr = Math.max(0, Math.min(r, (x1 - x0) / 2, (y1 - y0) / 2));
  if (rr < 1e-12) return { type: 'poly', pts: [P(x0, y0), P(x1, y0), P(x1, y1), P(x0, y1)], bulges: [0, 0, 0, 0], closed: true };
  const raw: Array<[Pt, number]> = [
    [P(x0 + rr, y0), 0], [P(x1 - rr, y0), QUARTER], [P(x1, y0 + rr), 0], [P(x1, y1 - rr), QUARTER],
    [P(x1 - rr, y1), 0], [P(x0 + rr, y1), QUARTER], [P(x0, y1 - rr), 0], [P(x0, y0 + rr), QUARTER],
  ];
  // A radius of half a side leaves a straight span of no length: drop that point.
  const kept = raw.filter(([p], i) => dist(p, raw[(i + 1) % raw.length][0]) > 1e-12);
  return { type: 'poly', pts: kept.map(k => k[0]), bulges: kept.map(k => k[1]), closed: true };
}

/** A polygon with `sides` corners around c; `corners` puts the corners on the radius, otherwise the flats touch it. */
export function polygon(c: Pt, sides: number, r: number, toward: Pt, corners: boolean): Shape | null {
  if (!(sides >= 3) || !(r > 0)) return null;
  const R = corners ? r : r / Math.cos(Math.PI / sides);
  const start = angleOf(sub(toward, c)) + (corners ? 0 : Math.PI / sides);
  const pts: Pt[] = [];
  for (let i = 0; i < sides; i++) pts.push(polar(c, R, start + (i * TAU) / sides));
  return { type: 'poly', pts, bulges: pts.map(() => 0), closed: true };
}

/** A slot (two half circles joined by straight sides) between two centres, `width` across. */
export function slot(a: Pt, b: Pt, width: number): Shape | null {
  const r = width / 2;
  if (!(r > 0)) return null;
  if (dist(a, b) < 1e-12) return { type: 'circle', c: a, r };
  const u = mul(sub(b, a), 1 / dist(a, b));
  const n = P(-u.y * r, u.x * r);
  return { type: 'poly', pts: [sub(a, n), sub(b, n), add(b, n), add(a, n)], bulges: [0, 1, 0, 1], closed: true };
}

/** An ellipse from its centre, the end of one axis and the other half-axis (the longer one is kept as the main axis). */
export function ellipse(c: Pt, axisEnd: Pt, other: number): Shape | null {
  const m = sub(axisEnd, c);
  const a = Math.hypot(m.x, m.y);
  const b = Math.abs(other);
  if (a < 1e-12 || b < 1e-12) return null;
  if (b <= a) return { type: 'ellipse', c, m, ratio: b / a, t0: 0, t1: TAU };
  const n = P((-m.y / a) * b, (m.x / a) * b);
  return { type: 'ellipse', c, m: n, ratio: a / b, t0: 0, t1: TAU };
}

// ---- Describing an item (Utils > List) ----------------------------------------------------------------------------

export function fmt(v: number, units: Units): string {
  const d = units === 'mm' ? 3 : 4;
  const s = (Math.abs(v) < 0.5 * 10 ** -d ? 0 : v).toFixed(d);
  return trimZeros(s) || '0';
}

export const fmtPt = (p: Pt, u: Units): string => `${fmt(p.x, u)}, ${fmt(p.y, u)}`;
export const deg = (a: number): string => `${fmt((a * 180) / Math.PI, 'mm')}°`;

/** Arc length of a piece. */
export function pieceLength(p: Piece): number {
  if (p.k === 'seg') return dist(p.a, p.b);
  if (p.k === 'arc') return p.r * (p.a1 - p.a0);
  if (p.k === 'xline') return Infinity;
  const [lo, hi] = domain(p)!;
  let total = 0;
  let prev = at(p, lo);
  const n = 2048;
  for (let i = 1; i <= n; i++) {
    const q = at(p, lo + ((hi - lo) * i) / n);
    total += dist(prev, q);
    prev = q;
  }
  return total;
}

export const DIM_NAMES: Record<DimShape['kind'], string> = {
  linear: 'Linear dimension', aligned: 'Aligned dimension', radius: 'Radius dimension', diameter: 'Diameter dimension', angle: 'Angle dimension', leader: 'Leader note',
};

/** What List says of an item; `withLayer` off leaves its layer out (the Basic layout does not speak of layers). */
export function describe(e: Ent, u: Units, withLayer = true): string[] {
  const unitName = u === 'mm' ? 'mm' : 'in';
  const lines = [withLayer ? `${TYPE_NAMES[e.type]} on layer ${e.layer}` : TYPE_NAMES[e.type]];
  const length = () => piecesOf(e).reduce((t, p) => t + pieceLength(p), 0);
  switch (e.type) {
    case 'line':
      lines.push(`From ${fmtPt(e.a, u)} to ${fmtPt(e.b, u)}`, `Length ${fmt(dist(e.a, e.b), u)} ${unitName}, angle ${deg(normAngle(angleOf(sub(e.b, e.a))))}`);
      break;
    case 'arc':
      lines.push(`Centre ${fmtPt(e.c, u)}, radius ${fmt(e.r, u)} ${unitName}`, `From ${deg(normAngle(e.a0))} to ${deg(normAngle(e.a1))} anticlockwise (${deg(e.a1 - e.a0)})`, `Length ${fmt(length(), u)} ${unitName}`);
      break;
    case 'circle':
      lines.push(`Centre ${fmtPt(e.c, u)}`, `Radius ${fmt(e.r, u)}, diameter ${fmt(2 * e.r, u)} ${unitName}`, `Circumference ${fmt(TAU * e.r, u)} ${unitName}`);
      break;
    case 'ellipse':
      lines.push(`Centre ${fmtPt(e.c, u)}`, `Half-axes ${fmt(Math.hypot(e.m.x, e.m.y), u)} and ${fmt(Math.hypot(e.m.x, e.m.y) * e.ratio, u)} ${unitName}, turned ${deg(normAngle(angleOf(e.m)))}`);
      if (!isFull(e.t0, e.t1)) {
        // The true directions from the centre to its two ends (not the ellipse's own parameter, which differs).
        const piece: Piece = { k: 'ell', c: e.c, m: e.m, ratio: e.ratio, t0: e.t0, t1: e.t1 };
        lines.push(`Part from ${deg(normAngle(angleOf(sub(at(piece, e.t0), e.c))))} to ${deg(normAngle(angleOf(sub(at(piece, e.t1), e.c))))}, anticlockwise`);
      }
      break;
    case 'poly':
      lines.push(`${e.pts.length} points, ${e.closed ? 'closed' : 'open'}`, `Length ${fmt(length(), u)} ${unitName}`);
      break;
    case 'spline':
      lines.push(`${e.fit.length} points, ${e.closed ? 'closed' : 'open'}`, `Length ${fmt(length(), u)} ${unitName}`);
      break;
    case 'point':
      lines.push(`At ${fmtPt(e.p, u)}`);
      break;
    case 'xline':
      lines.push(`Through ${fmtPt(e.p, u)} at ${deg(normAngle(angleOf(e.d)))}`);
      break;
    case 'text': {
      const where = e.box && !e.arc
        ? `in a box ${fmt(e.box.w, u)} x ${fmt(e.box.h, u)} ${unitName} from its bottom-left corner, turned ${deg(normAngle(e.angle))}${isFlat(e.box.warp) ? '' : `, bent: ${WARP_NAMES[e.box.warp!.preset]}${e.box.warp!.preset === 'custom' ? '' : ` ${e.box.warp!.strength}`}`}`
        : e.arc
        ? `round a circle of radius ${fmt(e.arc.r, u)} centred ${fmtPt(e.arc.c, u)}, ${arcInside(e.arc) ? 'inside' : 'outside'} it, reading ${e.arc.cw ? 'clockwise' : 'anticlockwise'}${arcGoesAsLines(e) ? `, bent: ${WARP_NAMES[e.arc.warp!.preset]}${e.arc.warp!.preset === 'custom' ? '' : ` ${e.arc.warp!.strength}`}` : ''}`
        : `turned ${deg(normAngle(e.angle))}, lined up ${e.align === 'centre' ? 'on its middle' : `on its ${e.align} end`}`;
      lines.push(`“${e.text.replace(/\n/g, ' / ')}”`, `At ${fmtPt(e.p, u)}, ${fmt(e.h, u)} ${unitName} high, ${where}`);
      break;
    }
    case 'dim':
      lines.push(`${DIM_NAMES[e.kind]}: ${dimLabel(e)}`, `Words ${fmt(e.h, u)} ${unitName} high, arrows ${fmt(e.arrow, u)} ${unitName}${e.kind === 'leader' ? '' : `, ${e.dp} decimal place${e.dp === 1 ? '' : 's'}`}`);
      break;
    case 'hatch': {
      const islands = e.loops.length - 1;
      lines.push(
        `${HATCH_PATTERNS[e.pattern]}${e.pattern === 'solid' ? '' : `, angle ${deg(normAngle(e.angle))}, scale ${fmt(e.space / baseSpace(u), 'mm')} (lines ${fmt(e.space, u)} ${unitName} apart)`}`,
        `${e.loops.length} boundar${e.loops.length === 1 ? 'y' : 'ies'}${islands > 0 ? ` (${islands} inside the first, left empty)` : ''}, area ${fmt(hatchArea(e), u)} square ${unitName}`,
      );
      break;
    }
  }
  if (e.colour || e.lineType) lines.push([e.colour ? `Its own colour: ${colourName(e.colour)}` : '', e.lineType ? `its own line type: ${LINE_TYPES[e.lineType]}` : ''].filter(Boolean).join(', ').replace(/^i/, 'I'));
  return lines;
}

// ---- The .tcad file ------------------------------------------------------------------------------------------------

export class CadProblem extends Error {
  /** Set on a "This DXF cannot be opened: <reason>." problem: the reason alone, so the DWG reader can say it of the DWG. */
  readonly reason?: string;
  constructor(message: string, reason?: string) {
    super(message);
    this.reason = reason;
  }
}

export const MAX_ITEMS = 200_000;
export const MAX_POINTS = 2_000_000;
const MAX_TEXT = 10_000;
export const MAX_TEXT_LENGTH = MAX_TEXT;
/** The most layers a drawing opens again with. */
export const MAX_LAYERS = 1000;

/** Why this drawing could not be opened again once saved (more items or points than a .tcad opens), or null. */
export function tooBigToSave(d: Drawing): string | null {
  if (d.ents.length > MAX_ITEMS) return `This drawing has ${d.ents.length.toLocaleString('en-GB')} items; a CAD Draft drawing opens again with up to ${MAX_ITEMS.toLocaleString('en-GB')}. Delete some, or split it into two drawings, then save.`;
  let points = 0;
  for (const e of d.ents) points += e.type === 'poly' ? e.pts.length : e.type === 'spline' ? e.fit.length : e.type === 'hatch' ? e.loops.reduce((t, l) => t + l.pts.length, 0) : 0;
  if (points > MAX_POINTS) return `This drawing's polylines and curves have ${points.toLocaleString('en-GB')} points; a CAD Draft drawing opens again with up to ${MAX_POINTS.toLocaleString('en-GB')}. Delete some, or split it into two drawings, then save.`;
  if (d.layers.length > MAX_LAYERS) return `This drawing has ${d.layers.length.toLocaleString('en-GB')} layers; a CAD Draft drawing opens again with up to ${MAX_LAYERS.toLocaleString('en-GB')}. Delete the ones not needed (Edit > Delete empty layers clears every empty one at once), then save.`;
  const long = d.ents.filter(e => (e.type === 'text' || e.type === 'dim') && e.text.length > MAX_TEXT).length;
  if (long) return `${long === 1 ? 'A text or dimension' : `${long.toLocaleString('en-GB')} texts or dimensions`} in this drawing ${long === 1 ? 'has' : 'have'} more than ${MAX_TEXT.toLocaleString('en-GB')} letters, the most one opens again with. Shorten ${long === 1 ? 'it' : 'them'}, then save.`;
  return null;
}

/** The drawing as a .tcad file: plain JSON, numbers at full precision. */
/** The drawing as a .tcad file; `extra` adds notes of the window's own (a recovery copy's file name). */
export function writeTcad(d: Drawing, extra: Record<string, unknown> = {}): string {
  const items = d.ents.map(({ id: _id, ...rest }) => rest);
  return JSON.stringify({ tomlinCad: 1, units: d.units, current: d.current, layers: d.layers, style: d.style, items, ...(d.photo ? { photo: d.photo } : {}), ...(d.workpiece ? { workpiece: d.workpiece } : {}), ...extra });
}

const num = (v: unknown): number => {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new CadProblem('a number in it is missing or not a number');
  return v;
};
const pt = (v: unknown): Pt => {
  if (!v || typeof v !== 'object') throw new CadProblem('a point in it is missing');
  const o = v as Record<string, unknown>;
  return P(num(o.x), num(o.y));
};

/**
 * Reads a .tcad file: the drawing; how many items were of a kind this version does not know (left out); how many
 * were damaged (a number missing or impossible: left out, the rest opened), with the first reason; whether the photo
 * under the drawing could not be read (left out); and a line for each
 * layer shown under another name (its name was another's apart from spaces) or made because the file did not list it.
 */
export function readTcad(text: string): { drawing: Drawing; skipped: number; damaged: number; why: string | null; photoLost: boolean; renamed: string[] } {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new CadProblem('This file is not a CAD Draft drawing (it is not the JSON a .tcad file holds).');
  }
  if (!data || typeof data !== 'object' || (data as Record<string, unknown>).tomlinCad !== 1) {
    throw new CadProblem('This file is not a CAD Draft drawing, or it was saved by a newer version of CAD Draft.');
  }
  const o = data as Record<string, unknown>;
  const units: Units = o.units === 'inch' ? 'inch' : 'mm';
  const layers: Layer[] = [];
  /** A layer's name as the file writes it, and the name it has here (another when two differ only by spaces). */
  const layerOf = new Map<string, string>();
  const renamed: string[] = [];
  if (!Array.isArray(o.layers) || o.layers.length > MAX_LAYERS) throw new CadProblem('Its list of layers is missing or too long.');
  for (const l of o.layers) {
    const r = (l ?? {}) as Record<string, unknown>;
    const written = typeof r.name === 'string' ? r.name : '';
    let name = written.trim().slice(0, 64);
    if (!name || layerOf.has(written)) continue;
    if (layers.some(x => x.name === name)) {
      // Two layers whose names differ only by spaces at their ends (a file edited by hand): the second is kept under a
      // name of its own, with its own look and items, and the person is told, rather than joined to the first.
      const stem = name;
      for (let n = 2; layers.some(x => x.name === name); n++) name = `${stem.slice(0, 64 - ` (${n})`.length)} (${n})`;
      renamed.push(`The layer “${written}” is shown as “${name}”: its name was the same as another layer's apart from spaces.`);
    }
    layerOf.set(written, name);
    const colour = typeof r.colour === 'string' && /^#[0-9a-f]{6}$/i.test(r.colour) ? r.colour.toLowerCase() : '#ffffff';
    const lineType = typeof r.lineType === 'string' && Object.hasOwn(LINE_TYPES, r.lineType) ? (r.lineType as LineType) : 'continuous';
    layers.push({ name, colour, on: r.on !== false, locked: r.locked === true, lineType });
  }
  if (!layers.length) layers.push(...newDrawing().layers);
  if (!Array.isArray(o.items) || o.items.length > MAX_ITEMS) throw new CadProblem(`Its list of items is missing or longer than ${MAX_ITEMS.toLocaleString('en-GB')}.`);
  const ents: Ent[] = [];
  let skipped = 0;
  let points = 0;
  let id = 1;
  let damaged = 0;
  let why: string | null = null;
  /** Layers the file does not list, made for the items on them. */
  const made = new Set<string>();
  /** Too many points in all refuses the whole file (one damaged item does not). */
  let tooMany = false;
  const pts = (v: unknown, min: number): Pt[] => {
    if (!Array.isArray(v) || v.length < min) throw new CadProblem('a polyline or curve in it has too few points');
    points += v.length;
    if (points > MAX_POINTS) {
      tooMany = true;
      throw new CadProblem('it holds more points than CAD Draft opens');
    }
    return v.map(pt);
  };
  try {
    for (const raw of o.items) {
      const r = (raw ?? {}) as Record<string, unknown>;
      try {
        const wanted = typeof r.layer === 'string' ? (layerOf.get(r.layer) ?? r.layer.trim().slice(0, 64)) : '';
        let layer = layers.some(l => l.name === wanted) ? wanted : layers[0].name;
        if (wanted && layer !== wanted && layers.length < MAX_LAYERS) {
          // A layer the file does not list (a file edited by hand): it is made, with the default look, and said.
          layers.push({ name: wanted, colour: '#ffffff', on: true, locked: false, lineType: 'continuous' });
          made.add(wanted);
          layer = wanted;
        }
        let s: Shape | null = null;
        switch (r.type) {
          case 'line':
            s = { type: 'line', a: pt(r.a), b: pt(r.b) };
            break;
          case 'arc': {
            const a0 = num(r.a0);
            const a1 = num(r.a1);
            if (!(num(r.r) > 0) || !(a1 > a0) || a1 - a0 > TAU + 1e-9) throw new CadProblem('an arc in it has an impossible size');
            s = { type: 'arc', c: pt(r.c), r: num(r.r), a0, a1 };
            break;
          }
          case 'circle':
            if (!(num(r.r) > 0)) throw new CadProblem('a circle in it has no size');
            s = { type: 'circle', c: pt(r.c), r: num(r.r) };
            break;
          case 'ellipse': {
            const ratio = num(r.ratio);
            const t0 = num(r.t0);
            const t1 = num(r.t1);
            if (!(ratio > 0 && ratio <= 1) || !(t1 > t0) || t1 - t0 > TAU + 1e-9) throw new CadProblem('an ellipse in it has an impossible size');
            s = { type: 'ellipse', c: pt(r.c), m: pt(r.m), ratio, t0, t1 };
            break;
          }
          case 'poly': {
            const p = pts(r.pts, 2);
            const b = Array.isArray(r.bulges) ? r.bulges.map(num) : [];
            // A bulge is kept as saved, however near a full circle it makes its arc; only one so big the arc's size is
            // beyond any number is refused (and counted as damaged), never quietly straightened.
            if (b.some(x => Math.abs(x) > MAX_BULGE)) throw new CadProblem('a polyline in it has an arc of impossible size');
            s = { type: 'poly', pts: p, bulges: p.map((_, i) => b[i] ?? 0), closed: r.closed === true };
            break;
          }
          case 'spline':
            s = { type: 'spline', fit: pts(r.fit, 2), closed: r.closed === true };
            break;
          case 'point':
            s = { type: 'point', p: pt(r.p) };
            break;
          case 'xline': {
            const d = pt(r.d);
            const l = Math.hypot(d.x, d.y);
            if (!(l > 0)) throw new CadProblem('a construction line in it has no direction');
            s = { type: 'xline', p: pt(r.p), d: P(d.x / l, d.y / l) };
            break;
          }
          case 'text': {
            if (typeof r.text !== 'string' || r.text.length > MAX_TEXT) throw new CadProblem('a text in it has no words or too many');
            if (!(num(r.h) > 0)) throw new CadProblem('a text in it has no height');
            const align = r.align === 'centre' || r.align === 'right' ? r.align : 'left';
            const t: TextShape = { type: 'text', p: pt(r.p), text: r.text, h: num(r.h), angle: num(r.angle), align };
            if (r.arc && typeof r.arc === 'object') {
              const a = r.arc as Record<string, unknown>;
              if (!(num(a.r) > 0)) throw new CadProblem('a text round a circle in it has no radius');
              t.arc = { c: pt(a.c), r: num(a.r), cw: a.cw !== false };
              if (a.side === 'in' || a.side === 'out') t.arc.side = a.side;
              if (a.warp !== undefined) {
                // The bend of a text round a circle is kept as a box's is.
                const bent = readBox({ w: 1, h: 1, warp: a.warp });
                if (typeof bent === 'string') throw new CadProblem(bent);
                if (bent?.warp) t.arc.warp = bent.warp;
              }
            } else if (r.box !== undefined) {
              // Words that fill a box (and may be bent): a drawing from before boxes has none and opens as it was.
              const box = readBox(r.box);
              if (typeof box === 'string') throw new CadProblem(box);
              if (box) t.box = box;
            }
            s = t;
            break;
          }
          case 'dim': {
            const kind = typeof r.kind === 'string' && Object.hasOwn(DIM_NAMES, r.kind) ? (r.kind as DimShape['kind']) : null;
            if (!kind) {
              skipped++;
              break;
            }
            const p = pts(r.pts, kind === 'leader' ? 2 : kind === 'angle' ? 4 : 3);
            if (!(num(r.h) > 0) || !(num(r.arrow) >= 0)) throw new CadProblem('a dimension in it has no size for its words or arrows');
            if (typeof r.text !== 'string' || r.text.length > MAX_TEXT) throw new CadProblem('a dimension in it has too many words');
            s = { type: 'dim', kind, pts: p, dir: num(r.dir), h: num(r.h), arrow: num(r.arrow), dp: Math.max(0, Math.min(8, Math.round(num(r.dp)))), text: r.text };
            break;
          }
          case 'hatch': {
            const pattern = r.pattern === 'solid' || r.pattern === 'lines' || r.pattern === 'cross' ? (r.pattern as HatchPattern) : null;
            if (!pattern) {
              skipped++;
              break;
            }
            if (!Array.isArray(r.loops) || !r.loops.length || r.loops.length > 10_000) throw new CadProblem('a hatch in it has no boundary');
            const loops: Loop[] = r.loops.map((l: unknown) => {
              const lo = (l ?? {}) as Record<string, unknown>;
              const p = pts(lo.pts, 2);
              const b = Array.isArray(lo.bulges) ? lo.bulges.map(num) : [];
              if (b.some(x => Math.abs(x) > MAX_BULGE)) throw new CadProblem('a hatch in it has an arc of impossible size');
              if (p.length === 2 && !b.some(x => Math.abs(x) > STRAIGHT_BULGE)) throw new CadProblem('a hatch in it has a boundary with no inside');
              return { pts: p, bulges: p.map((_, i) => b[i] ?? 0) };
            });
            const space = num(r.space);
            if (!(space > 0)) throw new CadProblem('a hatch in it has no spacing for its lines');
            s = { type: 'hatch', loops, pattern, angle: num(r.angle), space };
            break;
          }
          default:
            skipped++;
        }
        if (s) {
          const ent = { ...s, id: id++, layer } as Ent;
          // A colour or line type of the item's own (set in Properties); anything odd is its layer's.
          if (typeof r.colour === 'string' && /^#[0-9a-f]{6}$/i.test(r.colour)) ent.colour = r.colour.toLowerCase();
          if (typeof r.lineType === 'string' && Object.hasOwn(LINE_TYPES, r.lineType)) ent.lineType = r.lineType as LineType;
          ents.push(ent);
        }
      } catch (error) {
        // One damaged item is left out and counted; the rest of the drawing still opens.
        if (!(error instanceof CadProblem) || tooMany) throw error;
        damaged++;
        why ??= error.message;
      }
    }
  } catch (error) {
    if (error instanceof CadProblem) throw new CadProblem(`This drawing cannot be opened: ${error.message}.`);
    throw error;
  }
  for (const name of made) {
    const count = ents.filter(e => e.layer === name).length;
    renamed.push(`The layer “${name}” was not in the drawing's list of layers: it was made, with the default look, for the ${count} item${count === 1 ? '' : 's'} on it.`);
  }
  const currentName = typeof o.current === 'string' ? (layerOf.get(o.current) ?? o.current) : '';
  const current = layers.some(l => l.name === currentName) ? currentName : layers[0].name;
  const style = defaultStyle(units === 'inch');
  if (o.style && typeof o.style === 'object') {
    const st = o.style as Record<string, unknown>;
    for (const k of ['textH', 'dimH', 'arrow'] as const) {
      const v = st[k];
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) style[k] = v;
    }
    if (typeof st.dp === 'number' && Number.isInteger(st.dp) && st.dp >= 0 && st.dp <= 8) style.dp = st.dp;
  }
  // A photo the file has but that cannot be read is left out (said apart from the items), so the drawing opens as a
  // copy and the next Save does not write the file again without it.
  const photo = readPhoto(o.photo);
  const photoLost = o.photo != null && !photo;
  return { drawing: { units, layers, current, ents, style, photo, workpiece: readWorkpiece(o.workpiece) }, skipped, damaged, why, photoLost, renamed };
}

/**
 * What opening a .tcad left out, in sentences for the "Opened as a copy" message ('' when nothing was), and whether
 * that is one thing (an item or the photo) or more.
 */
export function leftOutWords(read: { skipped: number; damaged: number; why: string | null; photoLost: boolean }): { words: string; one: boolean } {
  const { skipped, damaged, photoLost } = read;
  const items = skipped + damaged;
  const parts = [
    skipped ? `${skipped} item${skipped === 1 ? ' is' : 's are'} of a kind this version of CAD Draft does not know` : '',
    damaged ? `${damaged} item${damaged === 1 ? ' is' : 's are'} damaged (${read.why})` : '',
  ].filter(Boolean).join('; ');
  const words = [
    items ? `${items === 1 ? 'An item' : 'Some items'} could not be opened: ${parts}. ${items === 1 ? 'It was' : 'They were'} left out.` : '',
    photoLost ? 'The photo under the drawing could not be read and was left out.' : '',
  ].filter(Boolean).join(' ');
  return { words, one: items + (photoLost ? 1 : 0) === 1 };
}

export const centreOfBox = (b: Box): Pt => P((b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2);
