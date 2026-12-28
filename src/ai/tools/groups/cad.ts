// The CAD group: a drawing open in CAD Draft. Look: drawing_info (its units first of all, then its layers, items,
// size and file) and list_shapes (each item as Utils › List says it). Change (a card first): cad_line, cad_circle,
// cad_rect, cad_arc, cad_hole_pattern, cad_dimension, cad_layer, cad_text. Every job goes through CAD Draft's own model
// code by its surface (apps/cad/ai-jobs.ts), and everything the person allows on ONE card is ONE step on CAD Draft's
// Undo, so "a plate with four holes" (a rectangle and a hole pattern) comes back with one Ctrl+Z. Nothing is saved.
//
// Sizes and places are real numbers in the drawing's own units, millimetres or inches as it is set (unlike the percent
// places of pictures: a drawing needs exact sizes). A model learns which from drawing_info, from every card and from
// the words after each change; a tool may be given `units` to say the numbers are in the other ones (6 mm holes on an
// inch drawing). 0,0 is the drawing's origin (a workpiece runs from it), x goes right and y goes UP, as on paper;
// angles are degrees anticlockwise from pointing right. A rectangle is placed by its bottom-left corner (or its centre)
// and a size, and the holes of a plate by how far in from the sides of a rectangle already in the drawing they are
// (never from numbers alone, so the holes are always in the plate wherever it was drawn), so a small model needs no sums:
// "a 100 x 50 plate with four 6 mm holes 10 mm in" is cad_rect width 100 height 50, then cad_hole_pattern diameter 6
// inset 10.
import { plural } from '../../../core/format.ts';
import { appTitle, documentFor, documentForCard, named, openOf, plainWords, whereOf } from '../opendoc.ts';
import type { CadDim, CadJob, CadSide, CadSurface } from '../surfaces.ts';
import { ToolRefused, type ArgSchema, type Args, type ToolContext, type ToolDef, type ToolGroup } from '../types.ts';

type Units = 'mm' | 'inch';
type Rect = { x0: number; y0: number; x1: number; y1: number };
type Circ = { x: number; y: number; r: number };

/** The furthest a place or size may be from 0 (a kilometre in millimetres, as a workpiece). */
const FAR = 1_000_000;
/** The most points cad_line joins, and holes cad_hole_pattern makes, in one call. */
export const MOST_POINTS = 200;
export const MOST_HOLES = 1000;

const PATH = { type: 'string', description: 'Its file (front drawing if not given)', maxLength: 1024 } as const;
const UNITS = { type: 'string', enum: ['mm', 'inch'], description: 'Units of your numbers, if not the drawing\'s' } as const;
const AT = (what: string): ArgSchema => ({ type: 'number', description: what, minimum: -FAR, maximum: FAR });
const SIZE = (what: string): ArgSchema => ({ type: 'number', description: what, minimum: 0, maximum: FAR });
const ANGLE = (what: string): ArgSchema => ({ type: 'number', description: `${what}, degrees anticlockwise from right`, minimum: -3600, maximum: 3600 });

const NO_DRAWING = 'No drawing is open in CAD Draft. Open a new one with open_app (app cad), or a drawing with open_file_in (app cad); the person is asked either way.';

const UNIT_WORD: Record<Units, string> = { mm: 'mm', inch: 'in' };
const UNIT_NAME: Record<Units, string> = { mm: 'millimetres', inch: 'inches' };
/** A number as CAD Draft shows one: 3 places in millimetres, 4 in inches, no zeros left trailing. */
function show(v: number, u: Units): string {
  const d = u === 'mm' ? 3 : 4;
  const s = (Math.abs(v) < 0.5 * 10 ** -d ? 0 : v).toFixed(d);
  return s.includes('.') ? s.replace(/\.?0+$/, '') : s;
}
const pt = (x: number, y: number, u: Units) => `${show(x, u)}, ${show(y, u)}`;
const deg = (a: number) => `${show(a, 'mm')}°`;

/** The place cards of one answer: each change asked in one turn is on one card, and all its jobs are one Undo step. */
interface Card {
  token: object;
  /** Still taking jobs (no job of it has run yet). */
  open: boolean;
  /** Rectangles and circles its jobs will draw, for a later job of the same card ("the rectangle just drawn"). */
  rects: Rect[];
  circles: Circ[];
}
const cards = new WeakMap<ToolContext, Card>();
/** The card a change asked for now goes on: the one taking jobs, or a new one once the last has run. */
function cardFor(ctx: ToolContext): Card {
  let c = cards.get(ctx);
  if (!c || !c.open) {
    c = { token: {}, open: true, rects: [], circles: [] };
    cards.set(ctx, c);
  }
  return c;
}

/** A job worked out for its card, kept for its run (the same arguments object goes to both). */
interface Planned {
  job: CadJob;
  what: string;
  done: string;
  units: Units;
  card: Card;
  rect?: Rect;
  circle?: Circ;
}
const planned = new WeakMap<Args, Planned>();

async function drawingFor(args: Args, ctx: ToolContext, card: boolean): Promise<CadSurface> {
  if (!openOf(ctx.host, 'cad').length && !(args.path !== undefined && String(args.path).trim())) throw new ToolRefused(NO_DRAWING);
  return card ? documentForCard(args, ctx, 'cad') : documentFor(args, ctx, 'cad');
}

/** The numbers' units and what to multiply them by to have the drawing's. */
function unitsOf(args: Args, drawing: Units): { k: number; given: Units } {
  const given: Units = args.units === 'inch' ? 'inch' : args.units === 'mm' ? 'mm' : drawing;
  return { given, k: given === drawing ? 1 : given === 'mm' ? 1 / 25.4 : 25.4 };
}

/** A number argument in the drawing's units (lengths and places), or the fallback (already in them). */
function len(args: Args, name: string, k: number, fallback?: number): number {
  const v = args[name];
  if (v === undefined) {
    if (fallback === undefined) throw new ToolRefused(`Give ${name}.`);
    return fallback;
  }
  return Number(v) * k;
}
const has = (args: Args, ...names: string[]) => names.every(n => args[n] !== undefined);
const angle = (args: Args, name: string, fallback: number) => (args[name] === undefined ? fallback : Number(args[name]));

/** The points of cad_line's text, as small models write them: "0 0, 100 0; 100 50" or "(0,0) (100,0)" or one a line. */
export function readPoints(text: string): Array<[number, number]> {
  if (/[@<]/.test(text)) throw new ToolRefused('Give every point as x y from the drawing\'s 0,0 (relative points with @ or < are not taken), like "0 0, 100 0, 100 50".');
  const nums = (text.match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi) ?? []).map(Number);
  if (nums.length % 2) throw new ToolRefused(`There are ${nums.length} numbers: every point needs an x and a y, like "0 0, 100 0, 100 50".`);
  if (nums.length < 4) throw new ToolRefused('Give at least two points (x y each), like "0 0, 100 0".');
  if (nums.length / 2 > MOST_POINTS) throw new ToolRefused(`At most ${MOST_POINTS} points in one call.`);
  if (nums.some(n => !Number.isFinite(n) || Math.abs(n) > FAR)) throw new ToolRefused(`A number is past ${FAR.toLocaleString('en-GB')}.`);
  const out: Array<[number, number]> = [];
  for (let i = 0; i < nums.length; i += 2) out.push([nums[i], nums[i + 1]]);
  return out;
}

/**
 * The rectangle a call means, of those in the drawing and those this card will draw: the last one, unless width, height
 * or the bottom-left corner x y pick another. The size decides (newest first); x y only tells two of one size apart,
 * so a corner guessed wrong (a plate drawn by its centre) cannot move the holes off the plate. Null when none fits.
 */
function pickRect(args: Args, k: number, card: Card, doc: CadSurface): { r: Rect | null; all: Rect[]; which: string } {
  const all = [...doc.rects(), ...card.rects];
  const asked = (name: string) => (args[name] === undefined ? null : Number(args[name]) * k);
  const [w, h, x, y] = [asked('width'), asked('height'), asked('x'), asked('y')];
  const near = (a: number, b: number) => Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(b));
  const sized = all.filter(r => (w === null || near(r.x1 - r.x0, w)) && (h === null || near(r.y1 - r.y0, h)));
  const at = sized.filter(r => (x === null || near(r.x0, x)) && (y === null || near(r.y0, y)));
  const r = at.at(-1) ?? sized.at(-1) ?? null;
  const which = r && card.rects.includes(r) ? 'the rectangle drawn on this card' : r === all.at(-1) ? 'the last rectangle drawn' : 'the rectangle already drawn';
  return { r, all, which };
}

/** A list of places for a card: the first eight, then how many more. */
function placesWords(list: Array<[number, number]>, u: Units): string {
  const shown = list.slice(0, 8).map(([x, y]) => pt(x, y, u)).join('; ');
  return list.length > 8 ? `${shown}; and ${list.length - 8} more` : shown;
}

/** The centres of a hole pattern, with the card's words for how they are placed. */
function holePattern(args: Args, k: number, u: Units, card: Card, doc: CadSurface): { centres: Array<[number, number]>; how: string } {
  const uw = UNIT_WORD[u];
  const pattern = args.pattern !== undefined ? String(args.pattern)
    : has(args, 'count') || has(args, 'circle_diameter') ? 'circle'
    : has(args, 'columns') || has(args, 'rows') || has(args, 'spacing') ? 'grid' : 'corners';
  if (pattern === 'circle') {
    const n = Number(args.count ?? 0);
    if (!(n >= 2)) throw new ToolRefused('Give count: how many holes round the circle (2 or more).');
    const pcd = len(args, 'circle_diameter', k);
    if (!(pcd > 0)) throw new ToolRefused('Give circle_diameter: the size of the circle the hole centres sit on.');
    const [cx, cy] = [len(args, 'x', k, 0), len(args, 'y', k, 0)];
    const start = angle(args, 'start_angle', 0);
    const centres: Array<[number, number]> = [];
    for (let i = 0; i < n; i++) {
      const a = ((start + (360 * i) / n) * Math.PI) / 180;
      centres.push([cx + (pcd / 2) * Math.cos(a), cy + (pcd / 2) * Math.sin(a)]);
    }
    return { centres, how: `evenly round a circle ${show(pcd, u)} ${uw} across, centre ${pt(cx, cy, u)}, the first at ${deg(start)}` };
  }
  if (pattern === 'grid') {
    const cols = Number(args.columns ?? 1);
    const rows = Number(args.rows ?? 1);
    if (cols * rows > MOST_HOLES) throw new ToolRefused(`That is ${cols * rows} holes; one call makes at most ${MOST_HOLES}.`);
    if (cols * rows < 2) throw new ToolRefused('Give columns and rows (how many across and how many up), at least 2 holes in all; for one hole use cad_circle.');
    const sx = len(args, 'spacing', k, 0);
    const sy = has(args, 'spacing_y') ? len(args, 'spacing_y', k) : sx;
    if ((cols > 1 && !(sx > 0)) || (rows > 1 && !(sy > 0))) throw new ToolRefused('Give spacing: how far apart the hole centres are (spacing_y too when it differs up).');
    const [x0, y0] = [len(args, 'x', k, 0), len(args, 'y', k, 0)];
    const centres: Array<[number, number]> = [];
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) centres.push([x0 + i * sx, y0 + j * sy]);
    return { centres, how: `${cols} across by ${rows} up, ${show(sx, u)}${rows > 1 && sy !== sx ? ` across and ${show(sy, u)} up` : ''} ${uw} apart, the first at ${pt(x0, y0, u)}` };
  }
  // corners: in from the sides of a rectangle in the drawing (pickRect), never of one only described by numbers.
  const inset = len(args, 'inset', k, Number.NaN);
  if (!(inset >= 0)) throw new ToolRefused('Give inset: how far in from the sides of the rectangle the hole centres are (or a pattern of grid or circle).');
  const insetY = has(args, 'inset_y') ? len(args, 'inset_y', k) : inset;
  const { r, all, which } = pickRect(args, k, card, doc);
  if (!all.length) throw new ToolRefused('There is no rectangle to put the holes in. Draw it first with cad_rect.');
  if (!r) {
    const last = all.at(-1)!;
    throw new ToolRefused(`No rectangle of that size is in the drawing. The last one is ${show(last.x1 - last.x0, u)} x ${show(last.y1 - last.y0, u)} ${uw}: leave width and height out to use it, or draw the other first with cad_rect.`);
  }
  const [w, h] = [r.x1 - r.x0, r.y1 - r.y0];
  if (!(w > 0 && h > 0)) throw new ToolRefused('The rectangle has no width or no height.');
  if (2 * inset >= w || 2 * insetY >= h) throw new ToolRefused(`${show(inset, u)}${insetY !== inset ? ` and ${show(insetY, u)}` : ''} ${uw} in from each side does not fit in a ${show(w, u)} x ${show(h, u)} ${uw} rectangle: the holes would meet or cross over.`);
  const centres: Array<[number, number]> = [[r.x0 + inset, r.y0 + insetY], [r.x1 - inset, r.y0 + insetY], [r.x1 - inset, r.y1 - insetY], [r.x0 + inset, r.y1 - insetY]];
  const where = insetY !== inset ? `${show(inset, u)} ${uw} in from the left and right and ${show(insetY, u)} ${uw} in from the top and bottom of` : `${show(inset, u)} ${uw} in from the corners of`;
  return { centres, how: `${where} ${which} (${show(w, u)} x ${show(h, u)} ${uw} from ${pt(r.x0, r.y0, u)})` };
}

const SIDES: readonly CadSide[] = ['below', 'above', 'left', 'right'];

/** The job a change tool asks for, with its card's words. Worked out once, for the card, and kept for the run. */
function jobOf(name: string, args: Args, doc: CadSurface, card: Card): Planned {
  const u = doc.info().units;
  const uw = UNIT_WORD[u];
  const { k, given } = unitsOf(args, u);
  const from = given !== u ? ` (given in ${UNIT_NAME[given]})` : '';
  const base = { units: u, card };
  switch (name) {
    case 'cad_line': {
      const points = readPoints(String(args.points ?? '')).map(([x, y]) => [x * k, y * k] as [number, number]);
      const closed = args.closed === true;
      const polyline = args.polyline === true;
      const n = closed ? points.length : points.length - 1;
      return {
        ...base, job: { op: 'lines', points, closed, polyline },
        what: `${polyline ? `Draw a${closed ? ' closed' : 'n open'} polyline` : `Draw ${plural(n, 'line')}`} joining ${placesWords(points, u)}${closed ? ', and back to the first' : ''}${from}`,
        done: polyline ? 'Drew the polyline' : `Drew ${plural(n, 'line')}`,
      };
    }
    case 'cad_rect': {
      const [w, h] = [len(args, 'width', k), len(args, 'height', k)];
      if (!(w > 0 && h > 0)) throw new ToolRefused('A rectangle needs a width and a height above 0.');
      const centre = args.at === 'centre' || args.at === 'center';
      const [x, y] = [len(args, 'x', k, 0), len(args, 'y', k, 0)];
      const x0 = centre ? x - w / 2 : x;
      const y0 = centre ? y - h / 2 : y;
      const radius = len(args, 'corner_radius', k, 0);
      if (radius * 2 > Math.min(w, h) + 1e-9) throw new ToolRefused(`A corner radius of ${show(radius, u)} ${uw} is more than half the shorter side (${show(Math.min(w, h), u)} ${uw}).`);
      const rect = { x0, y0, x1: x0 + w, y1: y0 + h };
      return {
        ...base, rect, job: { op: 'rect', ...rect, r: radius },
        what: `Draw a rectangle ${show(w, u)} x ${show(h, u)} ${uw} from ${pt(x0, y0, u)} to ${pt(x0 + w, y0 + h, u)}${radius > 0 ? `, its corners rounded ${show(radius, u)} ${uw}` : ''}${from}`,
        done: `Drew a ${show(w, u)} x ${show(h, u)} ${uw} rectangle from ${pt(x0, y0, u)} to ${pt(x0 + w, y0 + h, u)}`,
      };
    }
    case 'cad_circle': {
      const r = has(args, 'diameter') ? len(args, 'diameter', k) / 2 : has(args, 'radius') ? len(args, 'radius', k) : Number.NaN;
      if (!(r > 0)) throw new ToolRefused('Give the circle\'s diameter (or radius), above 0.');
      const [x, y] = [len(args, 'x', k, 0), len(args, 'y', k, 0)];
      return {
        ...base, circle: { x, y, r }, job: { op: 'circles', circles: [{ x, y, r }] },
        what: `Draw a circle ${show(2 * r, u)} ${uw} across (radius ${show(r, u)}), its centre at ${pt(x, y, u)}${from}`,
        done: `Drew a circle ${show(2 * r, u)} ${uw} across at ${pt(x, y, u)}`,
      };
    }
    case 'cad_hole_pattern': {
      const dia = len(args, 'diameter', k);
      if (!(dia > 0)) throw new ToolRefused('Give the holes\' diameter, above 0.');
      const { centres, how } = holePattern(args, k, u, card, doc);
      return {
        ...base, job: { op: 'circles', circles: centres.map(([x, y]) => ({ x, y, r: dia / 2 })) },
        what: `Draw ${plural(centres.length, 'hole')} ${show(dia, u)} ${uw} across, ${how}: at ${placesWords(centres, u)}${from}`,
        done: `Drew ${plural(centres.length, 'hole')} ${show(dia, u)} ${uw} across at ${placesWords(centres, u)}`,
      };
    }
    case 'cad_arc': {
      const r = len(args, 'radius', k);
      if (!(r > 0)) throw new ToolRefused('An arc needs a radius above 0.');
      const [x, y] = [len(args, 'x', k, 0), len(args, 'y', k, 0)];
      const [start, end] = [angle(args, 'start_angle', 0), angle(args, 'end_angle', 90)];
      return {
        ...base, job: { op: 'arc', x, y, r, start, end },
        what: `Draw an arc of radius ${show(r, u)} ${uw} round ${pt(x, y, u)}, from ${deg(start)} anticlockwise to ${deg(end)}${from}`,
        done: `Drew the arc of radius ${show(r, u)} ${uw}`,
      };
    }
    case 'cad_dimension': {
      const kind = String(args.kind);
      const text = String(args.text ?? '').slice(0, 100);
      const offset = has(args, 'offset') ? len(args, 'offset', k) : u === 'mm' ? 10 : 0.4;
      const dims: CadDim[] = [];
      const said: string[] = [];
      if (kind === 'radius' || kind === 'diameter') {
        let c: Circ | null;
        if (has(args, 'diameter') || has(args, 'radius')) {
          const r = has(args, 'diameter') ? len(args, 'diameter', k) / 2 : len(args, 'radius', k);
          if (!(r > 0) || has(args, 'x', 'y')) c = { x: len(args, 'x', k, 0), y: len(args, 'y', k, 0), r };
          else {
            // A size and no centre: the newest circle of that size this card draws, or the newest in the drawing.
            const near = (a: number) => Math.abs(a - r) <= 1e-6 * Math.max(1, r);
            const last = doc.lastCircle();
            c = [...card.circles].reverse().find(o => near(o.r)) ?? (last && near(last.r) ? last : null);
            if (!c) throw new ToolRefused(`The newest circle is not ${show(2 * r, u)} ${uw} across: give x and y, the centre of the circle to dimension.`);
          }
        } else c = card.circles.at(-1) ?? doc.lastCircle();
        if (!c || !(c.r > 0)) throw new ToolRefused('There is no circle to dimension: give x y and its diameter (or radius), or draw it first with cad_circle.');
        const at = angle(args, 'angle', 45);
        dims.push({ kind, x: c.x, y: c.y, r: c.r, angle: at, text });
        said.push(`the ${kind} of the circle at ${pt(c.x, c.y, u)} (${kind === 'radius' ? `R${show(c.r, u)}` : `Ø${show(2 * c.r, u)}`} ${uw}), its number out at ${deg(at)}`);
      } else if (kind === 'width_and_height') {
        // The rectangle in the drawing that is meant (as cad_hole_pattern picks it); with none of that size, the numbers.
        let r = pickRect(args, k, card, doc).r;
        if (!r && has(args, 'width', 'height')) {
          const [x0, y0] = [len(args, 'x', k, 0), len(args, 'y', k, 0)];
          r = { x0, y0, x1: x0 + len(args, 'width', k), y1: y0 + len(args, 'height', k) };
        }
        if (!r || !(r.x1 > r.x0 && r.y1 > r.y0)) throw new ToolRefused('There is no rectangle to dimension: give its width and height (and x y of its bottom-left corner), or draw it first with cad_rect.');
        dims.push({ kind: 'horizontal', x1: r.x0, y1: r.y0, x2: r.x1, y2: r.y0, side: 'below', offset, text: '' });
        dims.push({ kind: 'vertical', x1: r.x1, y1: r.y0, x2: r.x1, y2: r.y1, side: 'right', offset, text: '' });
        said.push(`the width (${show(r.x1 - r.x0, u)} ${uw}) under the rectangle from ${pt(r.x0, r.y0, u)} and its height (${show(r.y1 - r.y0, u)} ${uw}) on its right, ${show(offset, u)} ${uw} out`);
      } else {
        if (!has(args, 'x1', 'y1', 'x2', 'y2')) throw new ToolRefused(`Give x1 y1 and x2 y2: the two points the ${kind} dimension measures between (or kind width_and_height for a rectangle).`);
        const [x1, y1, x2, y2] = ['x1', 'y1', 'x2', 'y2'].map(n => len(args, n, k));
        const side = (SIDES.includes(String(args.side) as CadSide) ? String(args.side) : kind === 'vertical' ? 'right' : 'below') as CadSide;
        if (kind === 'horizontal' && (side === 'left' || side === 'right')) throw new ToolRefused('A horizontal dimension goes above or below the points (side above or below).');
        if (kind === 'vertical' && (side === 'above' || side === 'below')) throw new ToolRefused('A vertical dimension goes left or right of the points (side left or right).');
        const size = kind === 'horizontal' ? Math.abs(x2 - x1) : kind === 'vertical' ? Math.abs(y2 - y1) : Math.hypot(x2 - x1, y2 - y1);
        dims.push({ kind: kind as 'horizontal' | 'vertical' | 'aligned', x1, y1, x2, y2, side, offset, text });
        said.push(`${kind === 'horizontal' ? 'across' : kind === 'vertical' ? 'up' : 'along the line'} from ${pt(x1, y1, u)} to ${pt(x2, y2, u)} (${show(size, u)} ${uw}), ${show(offset, u)} ${uw} ${side}`);
      }
      return {
        ...base, job: { op: 'dims', dims },
        what: `Dimension ${said.join('; ')}${text ? `, showing “${plainWords(text)}”` : ''} (on the Dimensions layer)${from}`,
        done: `Added ${plural(dims.length, 'dimension')}`,
      };
    }
    case 'cad_text': {
      const text = String(args.text ?? '');
      if (!text.trim()) throw new ToolRefused('There are no words to write.');
      const h = has(args, 'height') ? len(args, 'height', k) : null;
      if (h !== null && !(h > 0)) throw new ToolRefused('The letters need a height above 0.');
      const [x, y] = [len(args, 'x', k, 0), len(args, 'y', k, 0)];
      const align = args.align === 'centre' || args.align === 'center' ? 'centre' : args.align === 'right' ? 'right' : 'left';
      const turn = angle(args, 'angle', 0);
      const words = plainWords(text).slice(0, 60);
      return {
        ...base, job: { op: 'text', text, x, y, h, angle: turn, align },
        what: `Write “${words}”${h !== null ? ` ${show(h, u)} ${uw} high` : ''} with its ${align === 'left' ? 'left end' : align === 'right' ? 'right end' : 'middle'} at ${pt(x, y, u)}${turn ? `, turned ${deg(turn)}` : ''} (on the Text layer)${from}`,
        done: `Wrote “${words}”`,
      };
    }
    default: {
      const layer = String(args.name ?? '').trim().replace(/\s+/g, ' ');
      if (!layer) throw new ToolRefused('Give the layer\'s name.');
      const colour = args.colour === undefined ? null : String(args.colour);
      const lineType = args.line_type === undefined ? null : String(args.line_type);
      const there = doc.info().layers.find(l => l.name === layer) ?? doc.info().layers.find(l => l.name.toLowerCase() === layer.toLowerCase());
      const look = [colour, lineType].filter(Boolean).join(', ');
      const quoted = `“${plainWords(there?.name ?? layer)}”`;
      return {
        ...base, job: { op: 'layer', name: layer, colour, lineType },
        what: there ? `Draw on the layer ${quoted} from now on${look ? `, and make it ${look}` : ''}` : `Make a new layer ${quoted}${look ? ` (${look})` : ''} and draw on it from now on`,
        done: there ? `New shapes go on the layer ${quoted} now` : `Made the layer ${quoted}; new shapes go on it now`,
      };
    }
  }
}

function changeTool(def: Omit<ToolDef, 'group' | 'kind' | 'describe' | 'run'>): ToolDef {
  return {
    ...def, group: 'CAD', kind: 'change',
    async describe(args, ctx) {
      const doc = await drawingFor(args, ctx, true);
      const card = cardFor(ctx);
      const p = jobOf(def.name, args, doc, card);
      const plan = doc.plan(p.job);
      if (!plan.ok) throw new ToolRefused(plainWords(plan.why));
      planned.set(args, p);
      if (p.rect) card.rects.push(p.rect);
      if (p.circle) card.circles.push(p.circle);
      return { what: p.what, where: whereOf(doc, ctx) };
    },
    async run(args, ctx) {
      const doc = await drawingFor(args, ctx, false);
      const p = planned.get(args) ?? jobOf(def.name, args, doc, cardFor(ctx));
      p.card.open = false;
      if (doc.info().units !== p.units) return { ok: false, words: `Not done: the drawing is in ${UNIT_NAME[doc.info().units]} now, not ${UNIT_NAME[p.units]} as when the person was asked.` };
      const got = doc.apply(p.job, p.card.token);
      if (!got.ok) return { ok: false, words: `Not done: ${plainWords(got.why)}` };
      return {
        ok: true,
        words: `${p.done} in ${named(doc)}. Sizes are in ${UNIT_NAME[p.units]}. Everything allowed on this card is one step on ${appTitle(doc, ctx)}'s Undo (Ctrl+Z takes it back). It is not saved yet: the person saves it.${got.note ? ` ${plainWords(got.note)}` : ''}`,
      };
    },
  };
}

/** Said by drawing_info: the units and which way is up, before anything else. */
export function unitsWords(u: Units): string {
  return `It is in ${UNIT_NAME[u]}: every size and place the CAD tools take and give is in ${UNIT_NAME[u]} (${UNIT_WORD[u]}) unless a tool is given units. 0,0 is the drawing's origin; x goes right and y goes UP (as on paper); angles are degrees anticlockwise from pointing right (90 is up).`;
}

const drawingInfo: ToolDef = {
  name: 'drawing_info', group: 'CAD', kind: 'look',
  description: 'Says the open drawing\'s units (mm or inches: every CAD tool uses them), its layers, items, size and file. 0,0 is the origin; x right, y up.',
  parameters: { type: 'object', properties: { path: PATH } },
  async run(args, ctx) {
    const doc = await drawingFor(args, ctx, false);
    const i = doc.info();
    const u = i.units;
    const uw = UNIT_WORD[u];
    const file = doc.path();
    const lines = [
      `Drawing: ${doc.name()} in ${appTitle(doc, ctx)}${file ? ` (${file})` : ' (never saved)'}`,
      `Units: ${UNIT_NAME[u]} (${uw})`,
      `Items: ${i.items ? `${i.items} (${i.counts.map(c => `${c.n} ${c.type}`).join(', ')})` : 'none yet'}`,
      `Size: ${i.extent ? `from ${pt(i.extent.x0, i.extent.y0, u)} to ${pt(i.extent.x1, i.extent.y1, u)} (${show(i.extent.x1 - i.extent.x0, u)} x ${show(i.extent.y1 - i.extent.y0, u)} ${uw})` : 'nothing drawn yet'}`,
      `Workpiece: ${i.workpiece ? `${show(i.workpiece.w, u)} x ${show(i.workpiece.h, u)} ${uw} from 0, 0${i.outside ? `; ${plural(i.outside, 'item')} reach outside it` : ''}` : 'none'}`,
      `Layers: ${i.layers.map(l => `${l.name} (${[l.name === i.current ? 'in use: new shapes go on it' : '', l.colour, l.lineType === 'continuous' ? '' : l.lineType, l.on ? '' : 'hidden', l.locked ? 'locked' : '', plural(l.items, 'item')].filter(Boolean).join(', ')})`).join('; ')}`,
      `Text ${show(i.textH, u)} ${uw} high; dimension words ${show(i.dimH, u)} ${uw}, ${plural(i.dp, 'decimal place')}`,
      `File: ${file ? 'a CAD Draft drawing' : 'none yet'}, ${i.saved ? 'saved' : 'not saved'}, ${plural(i.undo, 'Undo step')}`,
    ];
    return { ok: true, words: `${named(doc)}: ${unitsWords(u)}`, data: { from: `drawing_info ${file ?? doc.name()}`, text: lines.join('\n') } };
  },
};

/** The most items list_shapes gives in one call. */
export const LIST_MOST = 40;

const listShapes: ToolDef = {
  name: 'list_shapes', group: 'CAD', kind: 'look',
  description: `Lists the open drawing's items (oldest first, ${LIST_MOST} a call) with their sizes and places, as Utils › List says them; optionally one layer only.`,
  parameters: {
    type: 'object',
    properties: {
      layer: { type: 'string', description: 'Optional: only the items on this layer', maxLength: 64 },
      first: { type: 'integer', description: 'Optional: start from this item (1 when not given)', minimum: 1, maximum: 1_000_000 },
      path: PATH,
    },
  },
  async run(args, ctx) {
    const doc = await drawingFor(args, ctx, false);
    const i = doc.info();
    const layer = args.layer === undefined ? null : String(args.layer).trim();
    if (layer !== null && !i.layers.some(l => l.name === layer)) throw new ToolRefused(`The drawing has no layer “${plainWords(layer).slice(0, 64)}”. Its layers are: ${i.layers.map(l => plainWords(l.name)).join(', ')}.`);
    const all = doc.list(layer);
    const first = Number(args.first ?? 1);
    const part = all.slice(first - 1, first - 1 + LIST_MOST);
    const u = i.units;
    if (!part.length) return { ok: true, words: all.length ? `${named(doc)} has ${plural(all.length, 'item')}${layer ? ' on that layer' : ''}: none from item ${first}.` : `${named(doc)} has no items${layer ? ' on that layer' : ''} yet.` };
    const more = first - 1 + part.length < all.length ? ` Items ${first + part.length} on: list_shapes with first ${first + part.length}.` : '';
    return {
      ok: true,
      words: `Items ${first} to ${first - 1 + part.length} of ${all.length}${layer ? ' on that layer' : ''}, sizes in ${UNIT_NAME[u]} (x right, y up).${more}`,
      data: { from: `list_shapes ${doc.path() ?? doc.name()}`, text: part.join('\n') },
    };
  },
};

const cadLine = changeTool({
  name: 'cad_line',
  description: 'Draws straight lines joining points in turn: points "x y, x y, ..." in the drawing\'s units (x right, y up). closed joins the last to the first.',
  parameters: {
    type: 'object',
    properties: {
      points: { type: 'string', description: 'The points in order, x y each, like "0 0, 80 0, 80 10, 10 10"', maxLength: 6000 },
      closed: { type: 'boolean', description: 'Join the last point back to the first' },
      polyline: { type: 'boolean', description: 'One joined polyline instead of separate lines' },
      units: UNITS, path: PATH,
    },
    required: ['points'],
  },
});

const cadRect = changeTool({
  name: 'cad_rect',
  description: 'Draws a rectangle width x height. x y is its bottom-left corner (0 0 if not given); with at centre, its middle.',
  parameters: {
    type: 'object',
    properties: {
      width: SIZE('Across'), height: SIZE('Up'),
      x: AT('Across (0 if not given)'), y: AT('Up (0 if not given)'),
      at: { type: 'string', enum: ['corner', 'centre', 'center'], description: 'What x y is: corner (bottom-left, the default) or centre' },
      corner_radius: SIZE('Round the corners'),
      units: UNITS, path: PATH,
    },
    required: ['width', 'height'],
  },
});

const cadCircle = changeTool({
  name: 'cad_circle',
  description: 'Draws a circle: its centre x y and its diameter (or radius), in the drawing\'s units (x right, y up).',
  parameters: {
    type: 'object',
    properties: { x: AT('Centre across'), y: AT('Centre up'), diameter: SIZE('Across the circle'), radius: SIZE('Or: its radius'), units: UNITS, path: PATH },
    required: ['x', 'y'],
  },
});

const cadArc = changeTool({
  name: 'cad_arc',
  description: 'Draws an arc round centre x y with a radius, from start_angle anticlockwise to end_angle (degrees, 0 right, 90 up). Drawing\'s units.',
  parameters: {
    type: 'object',
    properties: {
      x: AT('Centre across'), y: AT('Centre up'), radius: SIZE('The radius'),
      start_angle: ANGLE('Where it starts (0 when not given)'), end_angle: ANGLE('Where it ends (90 when not given)'),
      units: UNITS, path: PATH,
    },
    required: ['x', 'y', 'radius'],
  },
});

const cadHolePattern = changeTool({
  name: 'cad_hole_pattern',
  description: 'Draws holes of one diameter. corners: inset from the sides of a rectangle already drawn (the last one; width, height pick another), wherever it is. Or grid, or circle.',
  parameters: {
    type: 'object',
    properties: {
      diameter: SIZE('Each hole\'s diameter'),
      pattern: { type: 'string', enum: ['corners', 'grid', 'circle'], description: 'corners (4 holes), grid or circle' },
      inset: SIZE('corners: in from the sides'), inset_y: SIZE('corners: in from top and bottom, if different'),
      width: SIZE('corners: width of the drawn rectangle meant'), height: SIZE('corners: its height'),
      x: AT('grid: first hole; circle: centre (0 if not given)'), y: AT('As x, up'),
      columns: { type: 'integer', description: 'grid: across', minimum: 1, maximum: MOST_HOLES }, rows: { type: 'integer', description: 'grid: up', minimum: 1, maximum: MOST_HOLES },
      spacing: SIZE('grid: centre to centre'), spacing_y: SIZE('grid: up, if different'),
      count: { type: 'integer', description: 'circle: holes', minimum: 2, maximum: MOST_HOLES }, circle_diameter: SIZE('circle: across the hole centres'),
      start_angle: ANGLE('circle: first hole'),
      units: UNITS, path: PATH,
    },
    required: ['diameter'],
  },
});

const cadDimension = changeTool({
  name: 'cad_dimension',
  description: 'Adds a dimension: horizontal, vertical or aligned between x1 y1 and x2 y2; radius or diameter of a circle; or width_and_height of a rectangle.',
  parameters: {
    type: 'object',
    properties: {
      kind: { type: 'string', enum: ['horizontal', 'vertical', 'aligned', 'radius', 'diameter', 'width_and_height'], description: 'What it measures' },
      x1: AT('First point across'), y1: AT('First point up'), x2: AT('Second point across'), y2: AT('Second point up'),
      side: { type: 'string', enum: SIDES, description: 'Which side its line goes' },
      offset: SIZE('Its line\'s distance out (10 mm if not given)'),
      x: AT('Circle centre, or rectangle corner'), y: AT('As x, up'),
      diameter: SIZE('Of the circle (last drawn if not given)'), radius: SIZE('Or its radius'),
      width: SIZE('Of the rectangle (last drawn if not given)'), height: SIZE('Its height'),
      angle: ANGLE('Which way the number goes (45)'),
      text: { type: 'string', description: 'Optional: words shown instead of the size (<> stands for it)', maxLength: 100 },
      units: UNITS, path: PATH,
    },
    required: ['kind'],
  },
});

const cadLayer = changeTool({
  name: 'cad_layer',
  description: 'Makes a layer (or picks one) for the shapes drawn next: a name, and optionally a colour and line type.',
  parameters: {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'The layer\'s name', maxLength: 64 },
      colour: { type: 'string', description: 'Optional: white, magenta, light blue, yellow, green, orange, pink, lilac, mint, red, blue or grey', maxLength: 30 },
      line_type: { type: 'string', enum: ['continuous', 'dashed', 'centre', 'hidden', 'dotted'], description: 'Optional: how its lines are drawn' },
      path: PATH,
    },
    required: ['name'],
  },
});

const cadText = changeTool({
  name: 'cad_text',
  description: 'Writes words in the drawing: x y the foot of the words\' left end (or middle or right end by align), height in the drawing\'s units.',
  parameters: {
    type: 'object',
    properties: {
      text: { type: 'string', description: 'The words (a new line for each line)', maxLength: 500 },
      x: AT('Across'), y: AT('Up: where the foot of the first line is'),
      height: SIZE('How tall the capitals are (the drawing\'s text height when not given)'),
      angle: ANGLE('Optional: turned this much'),
      align: { type: 'string', enum: ['left', 'centre', 'center', 'right'], description: 'Which end x y is: left (when not given), centre or right' },
      units: UNITS, path: PATH,
    },
    required: ['text', 'x', 'y'],
  },
});

export const cadGroup: ToolGroup = {
  name: 'CAD',
  tools: [drawingInfo, listShapes, cadLine, cadCircle, cadRect, cadArc, cadHolePattern, cadDimension, cadLayer, cadText],
  offered: host => openOf(host, 'cad').length > 0,
};
