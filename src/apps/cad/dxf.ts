// DXF, the hand-over format: CAD Draft writes AutoCAD DXF R12 (the oldest, plainest kind, which CAM programs of every
// age read) or 2000, 2004, 2007, 2010, 2013 or 2018, all from one writer, and reads DXF of any release saved as text.
// Written: layers with their colours and line types, lines, arcs, circles, polylines with their arcs as bulges, points,
// and text; dimensions become plain lines and text (no DIMENSION items). R12 has no ellipse or spline, so ellipses and
// curves become polylines of arcs within a few thousandths of a millimetre; 2000 and later write true ellipses, each
// curve as the exact cubic spline it is, light polylines, construction lines as XLINEs and text of several lines as
// MTEXT, with handles, owners, classes, the tables and objects AutoCAD looks for, UTF-8 from 2007 and \U+ codes
// before. Hatches go out as HATCH items (2000 and later) or as their fill and lines (R12). Read: lines, arcs, circles,
// polylines (old and light), ellipses, splines (our own back as curves through points, others as arcs), points, text
// and paragraph text, construction lines, hatches (solid, lines, cross-hatch) and SOLIDs as solid fills, and blocks
// and dimensions taken apart into their pieces; anything else is counted in a "left out" list, never dropped silently.
import { moveShape, mirrorShape, rotateShape, scaleShape } from './edit.ts';
import { LINE_SPACING, textRows, textStrokes, type Align } from './font.ts';
import {
  P, TAU, add, angleOf, at, circumcircle, cross, curveThrough, dirOf, dist, domain, isFull, mul, normAngle, perp, rotatePt, sub, unit,
  type Box, type Piece, type Pt,
} from './geom.ts';
import {
  COLOUR_NAMES, CONSTRUCTION, CadProblem, DIMENSIONS, GEOMETRY, MAX_BULGE, MAX_LAYERS, MAX_TEXT_LENGTH, TEXT, TYPE_NAMES, newDrawing, outlineOf, ownLook, piecesOf, shapeBox,
  type Drawing, type Ent, type Layer, type LineType, type Shape, type Units,
} from './model.ts';
import { arcGoesAsLines, arcLetters, dimParts, defaultStyle, textShapeStrokes, type NoteText, type TextShape } from './notes.ts';
import { boxAsText, boxGoesAsLines } from './textbox.ts';
import { MAX_HATCH_LINES, baseSpace, fillStrips, hatchLines, lineAngle, lineAngles, loopPolygon, type HatchPattern, type HatchShape, type Loop } from './hatch.ts';

// ---- Arcs for curves -----------------------------------------------------------------------------------------------

/** How far a polyline of arcs may stray from the ellipse or curve it stands for. */
export const arcTolerance = (u: Units): number => (u === 'mm' ? 0.005 : 0.0002);

/**
 * A curve (any point for a parameter from t0 to t1) as a polyline of arcs: each span an arc through its two ends
 * and the curve's point half way, split until no point of the curve is further than `tol` from it.
 * At most `maxParts` arcs are made (a curve of points 10^12 apart would otherwise split to millions): past that the
 * spans are kept as they are and `simplified` says so.
 */
export function curveToBulges(f: (t: number) => Pt, t0: number, t1: number, tol: number, minParts = 1, maxParts = Infinity): { pts: Pt[]; bulges: number[]; simplified: boolean } {
  const pts: Pt[] = [f(t0)];
  const bulges: number[] = [];
  let planned = minParts;
  let simplified = false;
  const fit = (a: number, b: number, depth: number): void => {
    const p0 = f(a);
    const p1 = f(b);
    const pm = f((a + b) / 2);
    const cc = circumcircle(p0, pm, p1);
    let bulge = 0;
    let dev = 0;
    const chord = dist(p0, p1);
    if (!cc || cc.r > 1e4 * Math.max(chord, 1e-9)) {
      for (let k = 1; k < 8; k++) dev = Math.max(dev, distToSeg(f(a + ((b - a) * k) / 8), p0, p1));
    } else {
      const a0 = angleOf(sub(p0, cc.c));
      const a1 = angleOf(sub(p1, cc.c));
      const left = cross(sub(pm, p0), sub(p1, pm)) > 0;
      const sweep = left ? normAngle(a1 - a0) : -normAngle(a0 - a1);
      bulge = Math.tan(sweep / 4);
      for (let k = 1; k < 8; k++) if (k !== 4) dev = Math.max(dev, Math.abs(dist(f(a + ((b - a) * k) / 8), cc.c) - cc.r));
    }
    if (dev > tol && depth < 24 && b - a > 1e-12) {
      if (planned < maxParts) {
        planned++;
        fit(a, (a + b) / 2, depth + 1);
        fit((a + b) / 2, b, depth + 1);
        return;
      }
      simplified = true;
    }
    pts.push(p1);
    bulges.push(bulge);
  };
  for (let i = 0; i < minParts; i++) fit(t0 + ((t1 - t0) * i) / minParts, t0 + ((t1 - t0) * (i + 1)) / minParts, 0);
  return { pts, bulges, simplified };
}

function distToSeg(q: Pt, a: Pt, b: Pt): number {
  const d = sub(b, a);
  const l2 = d.x * d.x + d.y * d.y;
  if (l2 < 1e-24) return dist(q, a);
  const t = Math.max(0, Math.min(1, ((q.x - a.x) * d.x + (q.y - a.y) * d.y) / l2));
  return dist(q, add(a, mul(d, t)));
}

/** Pieces joined end to end as one polyline of lines and arcs (ellipse and curve pieces turned into arcs). */
function piecesToPoly(pieces: Piece[], closed: boolean, tol: number): { pts: Pt[]; bulges: number[]; closed: boolean } {
  const pts: Pt[] = [];
  const bulges: number[] = [];
  for (const p of pieces) {
    let part: { pts: Pt[]; bulges: number[] };
    if (p.k === 'seg') part = { pts: [p.a, p.b], bulges: [0] };
    else if (p.k === 'arc') part = { pts: [at(p, p.a0), at(p, p.a1)], bulges: [Math.tan((p.a1 - p.a0) / 4)] };
    else {
      const [lo, hi] = domain(p)!;
      part = curveToBulges(t => at(p, t), lo, hi, tol, p.k === 'ell' ? Math.max(1, Math.ceil(((hi - lo) / TAU) * 8)) : 2);
    }
    if (!pts.length) pts.push(part.pts[0]);
    for (let i = 1; i < part.pts.length; i++) {
      pts.push(part.pts[i]);
      bulges.push(part.bulges[i - 1]);
    }
  }
  if (closed && pts.length > 2 && dist(pts[0], pts[pts.length - 1]) < 1e-9) pts.pop();
  else if (closed) bulges.push(0);
  if (!closed) bulges.push(0);
  return { pts, bulges, closed };
}

// ---- Colours ---------------------------------------------------------------------------------------------------------

/** The AutoCAD colour number for each named layer colour. */
const ACI_OF: Record<string, number> = {
  '#ff4040': 1, '#ffe040': 2, '#60ff60': 3, '#40e0ff': 4, '#4080ff': 5, '#e040e0': 6, '#ffffff': 7, '#c0c0c0': 9,
  '#ff8040': 30, '#ff6090': 241, '#c0a0ff': 181, '#a0ffd0': 111,
};

function hexRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** The colour of an AutoCAD colour number (1 to 255), near enough to name it. */
export function aciRgb(i: number): [number, number, number] {
  const basic: Record<number, [number, number, number]> = {
    1: [255, 0, 0], 2: [255, 255, 0], 3: [0, 255, 0], 4: [0, 255, 255], 5: [0, 0, 255], 6: [255, 0, 255], 7: [255, 255, 255], 8: [128, 128, 128], 9: [192, 192, 192],
  };
  if (basic[i]) return basic[i];
  if (i >= 250 && i <= 255) {
    const g = [51, 91, 132, 173, 214, 255][i - 250];
    return [g, g, g];
  }
  if (i < 10 || i > 249) return [255, 255, 255];
  const hue = (Math.floor(i / 10) - 1) * 15;
  const shade = i % 10;
  const v = [1, 1, 0.65, 0.65, 0.5, 0.5, 0.3, 0.3, 0.15, 0.15][shade];
  const s = shade % 2 ? 0.5 : 1;
  const c = v * s;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = v - c;
  const [r, g, b] = hue < 60 ? [c, x, 0] : hue < 120 ? [x, c, 0] : hue < 180 ? [0, c, x] : hue < 240 ? [0, x, c] : hue < 300 ? [x, 0, c] : [c, 0, x];
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}

/** The nearest of CAD Draft's named colours. */
export function nearestNamed(rgb: [number, number, number]): string {
  let best = '#ffffff';
  let bestD = Infinity;
  for (const hex of Object.keys(COLOUR_NAMES)) {
    const [r, g, b] = hexRgb(hex);
    const d = (r - rgb[0]) ** 2 + (g - rgb[1]) ** 2 + (b - rgb[2]) ** 2;
    if (d < bestD) {
      bestD = d;
      best = hex;
    }
  }
  return best;
}

function aciOf(hex: string): number {
  if (ACI_OF[hex]) return ACI_OF[hex];
  const rgb = hexRgb(hex);
  let best = 7;
  let bestD = Infinity;
  for (let i = 1; i <= 9; i++) {
    const [r, g, b] = aciRgb(i);
    const d = (r - rgb[0]) ** 2 + (g - rgb[1]) ** 2 + (b - rgb[2]) ** 2;
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

// ---- Writing ---------------------------------------------------------------------------------------------------------

export interface DxfOptions {
  /** The release written (R12 when not given). */
  version?: DxfVersion;
  /** Text as TEXT items (the CAM program's own letters), or as lines in CAD Draft's letters. */
  textAsLines: boolean;
  /** Construction lines as long lines across the drawing (R12 has no endless line). */
  construction: boolean;
  /** Items on hidden layers too. */
  hidden: boolean;
}

export const DXF_LINE_TYPES: Record<LineType, { name: string; text: string; mm: number[] }> = {
  continuous: { name: 'CONTINUOUS', text: 'Solid line', mm: [] },
  dashed: { name: 'DASHED', text: '__ __ __ __', mm: [12.7, -6.35] },
  centre: { name: 'CENTER', text: '____ _ ____ _', mm: [31.75, -6.35, 6.35, -6.35] },
  hidden: { name: 'HIDDEN', text: '_ _ _ _ _ _', mm: [6.35, -3.175] },
  dotted: { name: 'DOT', text: '. . . . . .', mm: [0, -6.35] },
};

/**
 * Smaller than this, a number is written as 0 (it is float noise almost always, and some readers mishandle it). The
 * writer, the count of the drawing's own values written so and the output's note that says how many all use this one.
 */
const DXF_ZERO_BELOW = 1e-10;

/** A number as DXF writes it: no exponent, with every digit it needs to read back the same (up to 17 significant). */
export function dxfNum(v: number): string {
  if (!Number.isFinite(v)) return '0.0';
  // Above this, JavaScript writes an exponent, which an R12 reader refuses.
  if (Math.abs(v) >= 1e15) throw new CadProblem('A number in the drawing is too big for a DXF (more than 1,000,000,000,000,000). Something drawn very far away, or scaled hugely, is the likely cause: Zoom fit shows it.');
  if (Math.abs(v) < DXF_ZERO_BELOW) return '0.0';
  // The shortest form that reads back as the same number; a small one JavaScript would write with an exponent
  // (below a millionth) is written out in full instead.
  let s = String(v);
  if (/e/i.test(s)) {
    for (let k = 7; k <= 30; k++) {
      s = v.toFixed(k);
      if (Number(s) === v) break;
    }
    s = s.replace(/0+$/, '');
  }
  if (!s.includes('.')) s += '.0';
  return s.endsWith('.') ? `${s}0` : s;
}

/** A layer name R12 accepts: capitals, figures, $ _ and -, at most 31 long. */
export function r12Name(name: string): string {
  const n = name.toUpperCase().replace(/[^A-Z0-9$_-]/g, '_').slice(0, 31);
  return n || 'LAYER';
}

/** Text with the signs R12 writes as codes (degree, diameter, plus-minus); a letter outside Windows' Western set becomes ?. */
export function r12Text(s: string): string {
  return s
    // A \U+0041 typed in the words is kept as typed: its backslash is written as a code, so it is not read as an A.
    .replace(/\\(?=U\+[0-9a-fA-F]{4})/g, '\\U+005C')
    // %%% is one % sign, so a %% typed in the words is written as two of them.
    .replace(/%%/g, '%%%%%%')
    .replace(/°/g, '%%d')
    .replace(/[Øø⌀]/g, '%%c')
    .replace(/±/g, '%%p')
    .replace(/[\r\n]+/g, ' ');
}

/** Windows' Western letters (cp1252): what an R12 file is read as. */
function cp1252(s: string): Uint8Array {
  const extra: Record<string, number> = {
    '€': 0x80, '‚': 0x82, 'ƒ': 0x83, '„': 0x84, '…': 0x85, '†': 0x86, '‡': 0x87, 'ˆ': 0x88, '‰': 0x89, 'Š': 0x8a, '‹': 0x8b, 'Œ': 0x8c, 'Ž': 0x8e,
    '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97, '˜': 0x98, '™': 0x99, 'š': 0x9a, '›': 0x9b, 'œ': 0x9c, 'ž': 0x9e, 'Ÿ': 0x9f,
  };
  const out: number[] = [];
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if (c < 0x80 || (c >= 0xa0 && c <= 0xff)) out.push(c);
    else out.push(extra[ch] ?? 0x3f);
  }
  return new Uint8Array(out);
}

/** Is the letter one of Windows' Western set (cp1252)? */
function inCp1252(ch: string): boolean {
  const c = ch.codePointAt(0)!;
  return c < 0x80 || (c >= 0xa0 && c <= 0xff) || '€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ'.includes(ch);
}

/** The letters in s that a cp1252 file cannot hold (each becomes ?), without repeats. */
export function lettersLost(s: string): string[] {
  const lost = new Set<string>();
  for (const ch of s) {
    if (!inCp1252(ch)) lost.add(ch);
  }
  return [...lost];
}

export interface DxfWritten {
  text: string;
  bytes: Uint8Array;
  /** What the reader should know: how many items went in, what became arcs, what was left out. */
  notes: string[];
  count: number;
}

/** The DXF releases written, oldest first, each with the version code its header gives and its name in lists. */
export const DXF_VERSIONS = {
  R12: { acad: 'AC1009', label: 'DXF R12' },
  '2000': { acad: 'AC1015', label: 'DXF 2000' },
  '2004': { acad: 'AC1018', label: 'DXF 2004' },
  '2007': { acad: 'AC1021', label: 'DXF 2007' },
  '2010': { acad: 'AC1024', label: 'DXF 2010' },
  '2013': { acad: 'AC1027', label: 'DXF 2013' },
  '2018': { acad: 'AC1032', label: 'DXF 2018' },
} as const;
export type DxfVersion = keyof typeof DXF_VERSIONS;
/** Oldest first (Object.keys would put the number-like names before R12). */
export const DXF_VERSION_LIST: DxfVersion[] = ['R12', '2000', '2004', '2007', '2010', '2013', '2018'];
/** What Output offers first: 2000 is the oldest release with handles, light polylines, ellipses and curves, and every CAM program of the last twenty years reads it. */
export const DEFAULT_DXF_VERSION: DxfVersion = '2000';
export const isDxfVersion = (v: unknown): v is DxfVersion => typeof v === 'string' && Object.hasOwn(DXF_VERSIONS, v);

/** A file name with the extension an output takes: one already typed is kept, a .dxf, .svg or .tcad is changed to it (never doubled). */
export function withExtension(name: string, ext: 'dxf' | 'svg'): string {
  if (name.toLowerCase().endsWith(`.${ext}`)) return name;
  return `${name.replace(/\.(dxf|svg|tcad)$/i, '')}.${ext}`;
}

/** A name a 2000 or later DXF accepts as a layer: none of < > / \ " : ; ? * | = , ` or control signs, at most 255 long. */
export function modernName(name: string): string {
  const n = name.replace(/[<>/\\":;?*|=,`\u0000-\u001f]/g, '_').trim().slice(0, 255);
  return n || 'Layer';
}

/** Every UTF-16 unit of a letter as AutoCAD's \U+XXXX code (what a file older than 2007 holds beyond its code page). */
const uCodes = (ch: string): string => {
  let s = '';
  for (let i = 0; i < ch.length; i++) s += `\\U+${ch.charCodeAt(i).toString(16).toUpperCase().padStart(4, '0')}`;
  return s;
};

/** Words for a TEXT or MTEXT of a 2000 or later DXF. `ascii`: every letter beyond plain ASCII as a \U+ code. */
function modernWords(s: string, utf8: boolean, ascii: boolean, mtext: boolean): string {
  let t = mtext ? s.replace(/[\\{}]/g, c => `\\${c}`) : s.replace(/\\(?=U\+[0-9a-fA-F]{4})/g, '\\U+005C');
  t = t.replace(/%%/g, '%%%%%%');
  t = mtext ? t.replace(/\r\n|\r|\n/g, '\\P') : t.replace(/[\r\n]+/g, ' ');
  return encodeName(t, utf8, ascii);
}
/** A name or words: as they are in a UTF-8 file; letters beyond the code page as \U+ codes in an older one. */
function encodeName(s: string, utf8: boolean, ascii: boolean): string {
  if (utf8) return s;
  let out = '';
  for (const ch of s) out += (ascii ? ch.charCodeAt(0) < 0x80 : inCp1252(ch)) ? ch : uCodes(ch);
  return out;
}

/** MTEXT words cut into the 250-letter pieces a DXF holds per line; no piece ends in a space (a reader may trim it) or half a letter pair. */
function mtextPieces(s: string): string[] {
  const out: string[] = [];
  let rest = s;
  while (rest.length > 250) {
    let cut = 250;
    while (cut > 1 && (/\s/.test(rest[cut - 1]) || /[\ud800-\udbff]/.test(rest[cut - 1]))) cut--;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  out.push(rest);
  return out;
}

/** Group codes whose values are whole numbers. */
const intCode = (c: number): boolean => (c >= 60 && c < 100) || (c >= 170 && c < 180) || (c >= 270 && c < 300) || (c >= 370 && c < 390) || (c >= 400 && c < 410) || (c >= 1060 && c <= 1071);

/** The drawing as a DXF file: R12 (the default) or a 2000 to 2018 release. */
export function writeDxf(d: Drawing, o: DxfOptions): DxfWritten {
  const version = o.version ?? 'R12';
  if (version === 'R12' || DXF_VERSIONS[version].acad >= 'AC1021') return buildDxf(d, o, version, false);
  // A 2000 or 2004 file is read as Windows' Western letters, but a reader may try UTF-8 first: if these bytes happen
  // to be good UTF-8 as well (a "Ã©" in some words), every letter beyond ASCII is written as a \U+ code instead.
  const first = buildDxf(d, o, version, false);
  if (!first.bytes.some(b => b >= 0x80)) return first;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(first.bytes);
  } catch {
    return first;
  }
  return buildDxf(d, o, version, true);
}

function buildDxf(d: Drawing, o: DxfOptions, version: DxfVersion, ascii: boolean): DxfWritten {
  const modern = version !== 'R12';
  const acad = DXF_VERSIONS[version].acad;
  const utf8 = acad >= 'AC1021';
  const since2004 = acad >= 'AC1018';
  const since2007 = utf8;
  const body: string[] = [];
  let out = body;
  // The drawing's own numbers too small to be written (as 0): counted for the note when an item writes one. Numbers
  // the writer works out itself (a cosine of a right angle) are never counted.
  const tiny = new Set<number>();
  const findTiny = (v: unknown): void => {
    if (typeof v === 'number') {
      if (v !== 0 && Math.abs(v) < DXF_ZERO_BELOW) tiny.add(v);
    } else if (Array.isArray(v)) for (const x of v) findTiny(x);
    else if (v && typeof v === 'object') for (const [key, x] of Object.entries(v)) if (key !== 'id') findTiny(x);
  };
  let zeroed = 0;
  /** Writing the items (not the header, tables or layouts, which repeat the drawing's extents). */
  let inItems = false;
  const tag = (code: number, value: string | number) => {
    if (inItems && typeof value === 'number' && tiny.has(value)) zeroed++;
    out.push(String(code), typeof value === 'number' ? (Number.isInteger(value) && intCode(code) ? String(value) : dxfNum(value)) : value);
  };
  // Handles (2000 and later): every table, record, block, item and object has its own, in hexadecimal.
  let nextHandle = 1;
  const newHandle = (): string => (nextHandle++).toString(16).toUpperCase();
  const tol = arcTolerance(d.units);
  const k = d.units === 'mm' ? 1 : 1 / 25.4;
  const layerOn = new Map(d.layers.map(l => [l.name, l.on]));
  const ents = d.ents.filter(e => (o.hidden || layerOn.get(e.layer)) && (o.construction || e.type !== 'xline'));
  const leftHidden = d.ents.filter(e => !o.hidden && !layerOn.get(e.layer)).length;
  const leftXlines = d.ents.filter(e => (o.hidden || layerOn.get(e.layer)) && !o.construction && e.type === 'xline').length;
  for (const e of ents) findTiny(e);

  // Layer names the release accepts, kept apart if two come out the same (2000 and later: whatever the capitals).
  const names = new Map<string, string>();
  const used = new Set<string>(['0']);
  const nameOf = modern ? modernName : r12Name;
  for (const l of d.layers) {
    if (l.name === '0') {
      names.set('0', '0');
      continue;
    }
    let n = nameOf(l.name);
    const key = (s: string) => (modern ? s.toUpperCase() : s);
    for (let i = 2; used.has(key(n)); i++) n = `${nameOf(l.name).slice(0, modern ? 250 : 28)}_${i}`;
    used.add(key(n));
    names.set(l.name, n);
  }
  // R12: beyond capitals, a name it cannot hold (a space, a bracket, too long) is changed. Later: any change at all.
  const renamed = d.layers.filter(l => names.get(l.name) !== (modern ? l.name : l.name.toUpperCase())).map(l => `${l.name} → ${names.get(l.name)}`);
  const layerName = (n: string) => (modern ? encodeName(n, utf8, ascii) : n);

  // The box round everything (construction lines are drawn across it).
  let box: Box | null = null;
  for (const e of ents) {
    const b = shapeBox(e);
    if (b) box = box ? { x0: Math.min(box.x0, b.x0), y0: Math.min(box.y0, b.y0), x1: Math.max(box.x1, b.x1), y1: Math.max(box.y1, b.y1) } : b;
  }
  const ext = box ?? { x0: 0, y0: 0, x1: 0, y1: 0 };

  // The handles of the tables, their fixed records, the two blocks and the objects (2000 and later).
  const H = modern
    ? {
      vportT: newHandle(), ltypeT: newHandle(), layerT: newHandle(), styleT: newHandle(), viewT: newHandle(), ucsT: newHandle(), appidT: newHandle(), dimT: newHandle(), brT: newHandle(),
      vport: newHandle(), ltByBlock: newHandle(), ltByLayer: newHandle(), style: newHandle(), appid: newHandle(), dim: newHandle(), brModel: newHandle(), brPaper: newHandle(),
      blkModel: newHandle(), endModel: newHandle(), blkPaper: newHandle(), endPaper: newHandle(),
      root: newHandle(), groups: newHandle(), layouts: newHandle(), mlineStyles: newHandle(), mlineStd: newHandle(), plotStyles: newHandle(), plotNormal: newHandle(), layoutModel: newHandle(), layout1: newHandle(),
    }
    : null;
  const ltHandles = new Map<LineType, string>();
  if (modern) for (const lt of Object.keys(DXF_LINE_TYPES) as LineType[]) ltHandles.set(lt, newHandle());
  const ltName = (lt: LineType) => (modern && lt === 'continuous' ? 'Continuous' : DXF_LINE_TYPES[lt].name);
  /** A table's head (2000 and later: its handle, no owner, and its class). */
  const table = (name: string, handle: string | undefined, count: number) => {
    tag(0, 'TABLE');
    tag(2, name);
    if (H) {
      tag(5, handle!);
      tag(330, '0');
      tag(100, 'AcDbSymbolTable');
    }
    tag(70, count);
  };
  /** A table record's head (2000 and later: handle, owner and classes). */
  const record = (type: string, handle: string, owner: string, cls: string) => {
    tag(0, type);
    tag(type === 'DIMSTYLE' ? 105 : 5, handle);
    tag(330, owner);
    tag(100, 'AcDbSymbolTableRecord');
    tag(100, cls);
  };
  const styleName = modern ? 'Standard' : 'STANDARD';

  // ---- Classes and tables -------------------------------------------------------------------------------------------
  if (H) {
    tag(0, 'SECTION');
    tag(2, 'CLASSES');
    for (const [dxf, cpp, n] of [['ACDBDICTIONARYWDFLT', 'AcDbDictionaryWithDefault', 1], ['ACDBPLACEHOLDER', 'AcDbPlaceHolder', 1], ['LAYOUT', 'AcDbLayout', 2]] as const) {
      tag(0, 'CLASS');
      tag(1, dxf);
      tag(2, cpp);
      tag(3, 'ObjectDBX Classes');
      tag(90, 0);
      if (since2004) tag(91, n);
      tag(280, 0);
      tag(281, 0);
    }
    tag(0, 'ENDSEC');
  }

  tag(0, 'SECTION');
  tag(2, 'TABLES');
  if (H) {
    table('VPORT', H.vportT, 1);
    record('VPORT', H.vport, H.vportT, 'AcDbViewportTableRecord');
    tag(2, '*Active');
    tag(70, 0);
    const w = Math.max(ext.x1 - ext.x0, 1);
    const ht = Math.max(ext.y1 - ext.y0, 1);
    for (const [code, v] of [[10, 0], [20, 0], [11, 1], [21, 1], [12, (ext.x0 + ext.x1) / 2], [22, (ext.y0 + ext.y1) / 2], [13, 0], [23, 0], [14, 10 * k], [24, 10 * k], [15, 10 * k], [25, 10 * k],
      [16, 0], [26, 0], [36, 1], [17, 0], [27, 0], [37, 0], [40, Math.max(ht, w / 1.5) * 1.1], [41, 1.5], [42, 50], [43, 0], [44, 0], [50, 0], [51, 0]] as const) tag(code, v);
    for (const [code, v] of [[71, 0], [72, 100], [73, 1], [74, 3], [75, 0], [76, 0], [77, 0], [78, 0], [281, 0], [65, 1]] as const) tag(code, v);
    for (const [code, v] of [[110, 0], [120, 0], [130, 0], [111, 1], [121, 0], [131, 0], [112, 0], [122, 1], [132, 0]] as const) tag(code, v);
    tag(79, 0);
    tag(146, 0);
    tag(0, 'ENDTAB');
  }
  table('LTYPE', H?.ltypeT, Object.keys(DXF_LINE_TYPES).length + (H ? 2 : 0));
  if (H) {
    for (const [name, handle] of [['ByBlock', H.ltByBlock], ['ByLayer', H.ltByLayer]]) {
      record('LTYPE', handle, H.ltypeT, 'AcDbLinetypeTableRecord');
      tag(2, name);
      tag(70, 0);
      tag(3, '');
      tag(72, 65);
      tag(73, 0);
      tag(40, 0);
    }
  }
  for (const [id, lt] of Object.entries(DXF_LINE_TYPES) as Array<[LineType, (typeof DXF_LINE_TYPES)[LineType]]>) {
    if (H) record('LTYPE', ltHandles.get(id)!, H.ltypeT, 'AcDbLinetypeTableRecord');
    else tag(0, 'LTYPE');
    tag(2, ltName(id));
    tag(70, 0);
    tag(3, lt.text);
    tag(72, 65);
    tag(73, lt.mm.length);
    tag(40, lt.mm.reduce((t, v) => t + Math.abs(v), 0) * k);
    for (const v of lt.mm) {
      tag(49, v * k);
      if (H) tag(74, 0);
    }
  }
  tag(0, 'ENDTAB');
  const ownZero = d.layers.find(l => l.name === '0');
  table('LAYER', H?.layerT, d.layers.length + (ownZero ? 0 : 1));
  const layerRow = (name: string, colour: number, on: boolean, locked: boolean, lt: string) => {
    if (H) record('LAYER', newHandle(), H.layerT, 'AcDbLayerTableRecord');
    else tag(0, 'LAYER');
    tag(2, name);
    tag(70, locked ? 4 : 0);
    tag(62, on ? colour : -colour);
    tag(6, lt);
    if (H) {
      tag(370, -3);
      tag(390, H.plotNormal);
    }
  };
  if (!ownZero) layerRow('0', 7, true, false, ltName('continuous'));
  for (const l of d.layers) layerRow(layerName(names.get(l.name)!), aciOf(l.colour), l.on, l.locked, ltName(l.lineType));
  tag(0, 'ENDTAB');
  table('STYLE', H?.styleT, 1);
  if (H) record('STYLE', H.style, H.styleT, 'AcDbTextStyleTableRecord');
  else tag(0, 'STYLE');
  tag(2, styleName);
  tag(70, 0);
  tag(40, 0);
  tag(41, 1);
  tag(50, 0);
  tag(71, 0);
  tag(42, d.style.textH);
  tag(3, 'txt');
  tag(4, '');
  tag(0, 'ENDTAB');
  if (H) {
    table('VIEW', H.viewT, 0);
    tag(0, 'ENDTAB');
    table('UCS', H.ucsT, 0);
    tag(0, 'ENDTAB');
    table('APPID', H.appidT, 1);
    record('APPID', H.appid, H.appidT, 'AcDbRegAppTableRecord');
    tag(2, 'ACAD');
    tag(70, 0);
    tag(0, 'ENDTAB');
    table('DIMSTYLE', H.dimT, 1);
    tag(100, 'AcDbDimStyleTable');
    tag(71, 1);
    tag(340, H.dim);
    record('DIMSTYLE', H.dim, H.dimT, 'AcDbDimStyleTableRecord');
    tag(2, 'Standard');
    tag(70, 0);
    tag(41, d.style.arrow);
    tag(140, d.style.dimH);
    tag(271, d.style.dp);
    tag(340, H.style);
    tag(0, 'ENDTAB');
    table('BLOCK_RECORD', H.brT, 2);
    for (const [name, handle, layout] of [['*Model_Space', H.brModel, H.layoutModel], ['*Paper_Space', H.brPaper, H.layout1]]) {
      record('BLOCK_RECORD', handle, H.brT, 'AcDbBlockTableRecord');
      tag(2, name);
      tag(340, layout);
      if (since2007) {
        tag(70, d.units === 'mm' ? 4 : 1);
        tag(280, 1);
        tag(281, 0);
      }
    }
    tag(0, 'ENDTAB');
  }
  tag(0, 'ENDSEC');

  tag(0, 'SECTION');
  tag(2, 'BLOCKS');
  if (H) {
    for (const [name, br, begin, end, paper] of [['*Model_Space', H.brModel, H.blkModel, H.endModel, false], ['*Paper_Space', H.brPaper, H.blkPaper, H.endPaper, true]] as const) {
      tag(0, 'BLOCK');
      tag(5, begin);
      tag(330, br);
      tag(100, 'AcDbEntity');
      if (paper) tag(67, 1);
      tag(8, '0');
      tag(100, 'AcDbBlockBegin');
      tag(2, name);
      tag(70, 0);
      tag(10, 0);
      tag(20, 0);
      tag(30, 0);
      tag(3, name);
      tag(1, '');
      tag(0, 'ENDBLK');
      tag(5, end);
      tag(330, br);
      tag(100, 'AcDbEntity');
      if (paper) tag(67, 1);
      tag(8, '0');
      tag(100, 'AcDbBlockEnd');
    }
  }
  tag(0, 'ENDSEC');

  // ---- Items --------------------------------------------------------------------------------------------------------
  tag(0, 'SECTION');
  tag(2, 'ENTITIES');
  inItems = true;
  let count = 0;
  let curves = 0;
  /** Hatches R12 has no item for: written as their fill (SOLID pieces) or their lines. */
  let r12Hatches = 0;
  /** Hatches whose lines are too close to write one by one (R12): written as their boundaries. */
  let tooFine = 0;
  /** The item being written's own colour and line type (none: its layer's), put on every item it is written as. */
  let look: { colour?: string; lineType?: LineType } = {};
  const ownTags = () => {
    if (look.lineType) tag(6, ltName(look.lineType));
    if (look.colour) tag(62, aciOf(look.colour));
  };
  /** An item's head: its type and layer; 2000 and later also its handle, owner (model space) and classes. */
  const head = (type: string, layer: string, ...classes: string[]) => {
    tag(0, type);
    if (H) {
      tag(5, newHandle());
      tag(330, H.brModel);
      tag(100, 'AcDbEntity');
    }
    tag(8, layer);
    ownTags();
    if (H) for (const c of classes) tag(100, c);
  };
  const line = (layer: string, a: Pt, b: Pt) => {
    head('LINE', layer, 'AcDbLine');
    tag(10, a.x);
    tag(20, a.y);
    tag(30, 0);
    tag(11, b.x);
    tag(21, b.y);
    tag(31, 0);
    count++;
  };
  const poly = (layer: string, pts: Pt[], bulges: number[], closed: boolean) => {
    if (pts.length < 2) return;
    if (H) {
      head('LWPOLYLINE', layer, 'AcDbPolyline');
      tag(90, pts.length);
      tag(70, closed ? 1 : 0);
      tag(43, 0);
      pts.forEach((p, i) => {
        tag(10, p.x);
        tag(20, p.y);
        if (Math.abs(bulges[i] ?? 0) > 1e-12) tag(42, bulges[i]);
      });
      count++;
      return;
    }
    tag(0, 'POLYLINE');
    tag(8, layer);
    ownTags();
    tag(66, 1);
    tag(10, 0);
    tag(20, 0);
    tag(30, 0);
    tag(70, closed ? 1 : 0);
    pts.forEach((p, i) => {
      tag(0, 'VERTEX');
      tag(8, layer);
      tag(10, p.x);
      tag(20, p.y);
      tag(30, 0);
      if (Math.abs(bulges[i] ?? 0) > 1e-12) tag(42, bulges[i]);
    });
    tag(0, 'SEQEND');
    tag(8, layer);
    count++;
  };
  const arc = (layer: string, c: Pt, r: number, a0: number, a1: number) => {
    const full = isFull(a0, a1);
    head(full ? 'CIRCLE' : 'ARC', layer, 'AcDbCircle');
    tag(10, c.x);
    tag(20, c.y);
    tag(30, 0);
    tag(40, r);
    if (!full) {
      if (H) tag(100, 'AcDbArc');
      tag(50, (normAngle(a0) * 180) / Math.PI);
      tag(51, (normAngle(a1) * 180) / Math.PI);
    }
    count++;
  };
  const strokes = (layer: string, list: Pt[][]) => {
    for (const s of list) {
      if (s.length === 2) line(layer, s[0], s[1]);
      else poly(layer, s, s.map(() => 0), false);
    }
  };
  /** Text of more than one line as MTEXT (2000 and later): its first line's foot at t.p, rows 1.6 heights apart as on screen. */
  const mtext = (layer: string, t: NoteText) => {
    const up = perp(dirOf(t.angle));
    const top = add(t.p, mul(up, t.h));
    head('MTEXT', layer, 'AcDbMText');
    tag(10, top.x);
    tag(20, top.y);
    tag(30, 0);
    tag(40, t.h);
    tag(41, 0);
    tag(71, t.align === 'left' ? 1 : t.align === 'centre' ? 2 : 3);
    tag(72, 1);
    const pieces = mtextPieces(modernWords(t.text, utf8, ascii, true));
    for (const p of pieces.slice(0, -1)) tag(3, p);
    tag(1, pieces[pieces.length - 1]);
    tag(7, styleName);
    tag(11, Math.cos(t.angle));
    tag(21, Math.sin(t.angle));
    tag(31, 0);
    // AutoCAD sets rows 5/3 of a height apart at a spacing of 1: 0.96 of that is the 1.6 heights CAD Draft uses.
    tag(73, 2);
    tag(44, 0.96);
    count++;
  };
  const text = (layer: string, t: NoteText) => {
    if (o.textAsLines) return strokes(layer, textStrokes(t.text, t.p, t.h, t.angle, t.align));
    const rows = textRows(t.text, t.p, t.h, t.angle);
    if (H && rows.length > 1) return mtext(layer, t);
    rows.forEach(({ row, foot }) => {
      if (!row.trim()) return;
      if (H && row.length > 250) return mtext(layer, { ...t, text: row, p: foot });
      head('TEXT', layer, 'AcDbText');
      tag(10, foot.x);
      tag(20, foot.y);
      tag(30, 0);
      tag(40, t.h);
      tag(1, H ? modernWords(row, utf8, ascii, false) : r12Text(row));
      if (Math.abs(t.angle) > 1e-12) tag(50, (normAngle(t.angle) * 180) / Math.PI);
      if (t.align !== 'left') {
        tag(72, t.align === 'centre' ? 1 : 2);
        tag(11, foot.x);
        tag(21, foot.y);
        tag(31, 0);
      }
      if (H) tag(100, 'AcDbText');
      count++;
    });
  };
  const textShape = (layer: string, t: TextShape) => {
    if (t.box && !t.arc) {
      // A box only made bigger stays text; stretched or bent, its letters go out as the lines they are drawn with.
      const plain = boxAsText(t);
      return plain ? text(layer, plain) : strokes(layer, textShapeStrokes(t));
    }
    if (!t.arc) return text(layer, { text: t.text, p: t.p, h: t.h, angle: t.angle, align: t.align });
    // Bent round a circle: no other program's letters could follow it, so it goes out as lines.
    if (arcGoesAsLines(t)) return strokes(layer, textShapeStrokes(t));
    for (const l of arcLetters(t)) if (l.ch.trim()) text(layer, { text: l.ch, p: l.at, h: t.h, angle: l.angle, align: 'left' as Align });
  };

  /** A hatch: a HATCH item (2000 and later) with its boundaries as polylines; in R12, its fill as SOLID pieces or its lines. */
  const hatch = (layer: string, s: HatchShape) => {
    if (!H) {
      r12Hatches++;
      if (s.pattern === 'solid') {
        for (const q of fillStrips(s)) {
          // A SOLID's corners go 1, 2, 4, 3 round it.
          head('SOLID', layer);
          for (const [code, p] of [[10, q[0]], [11, q[1]], [12, q[3]], [13, q[2]]] as const) {
            tag(code, p.x);
            tag(code + 10, p.y);
            tag(code + 20, 0);
          }
          count++;
        }
        return;
      }
      const segs = hatchLines(s);
      if (!segs) {
        tooFine++;
        for (const l of s.loops) poly(layer, l.pts, l.bulges, true);
        return;
      }
      for (const [a, b] of segs) line(layer, a, b);
      return;
    }
    head('HATCH', layer, 'AcDbHatch');
    tag(10, 0);
    tag(20, 0);
    tag(30, 0);
    tag(210, 0);
    tag(220, 0);
    tag(230, 1);
    const solid = s.pattern === 'solid';
    tag(2, solid ? 'SOLID' : s.pattern === 'cross' ? 'ANSI37' : 'ANSI31');
    tag(70, solid ? 1 : 0);
    tag(71, 0);
    tag(91, s.loops.length);
    s.loops.forEach((l, j) => {
      // A polyline boundary; the first is the outside one.
      tag(92, j === 0 ? 3 : 2);
      const bulgy = l.bulges.some(b => Math.abs(b) > 1e-12);
      tag(72, bulgy ? 1 : 0);
      tag(73, 1);
      tag(93, l.pts.length);
      l.pts.forEach((p, q) => {
        tag(10, p.x);
        tag(20, p.y);
        if (bulgy) tag(42, Math.abs(l.bulges[q] ?? 0) > 1e-12 ? l.bulges[q] : 0);
      });
      tag(97, 0);
    });
    tag(75, 0);
    tag(76, 1);
    if (!solid) {
      // Written as AutoCAD's ANSI31 (lines) or ANSI37 (cross-hatch): their lines lean 45 degrees at an angle of 0, an
      // eighth of an inch (3.175 mm) apart at a scale of 1. The lines themselves follow, as every reader draws them.
      tag(52, (normAngle(s.angle - Math.PI / 4) * 180) / Math.PI);
      tag(41, s.space / baseSpace(d.units));
      tag(77, 0);
      const angles = lineAngles(s);
      tag(78, angles.length);
      for (const a of angles) {
        tag(53, (normAngle(a) * 180) / Math.PI);
        tag(43, 0);
        tag(44, 0);
        tag(45, -Math.sin(a) * s.space);
        tag(46, Math.cos(a) * s.space);
        tag(79, 0);
      }
    }
    tag(98, 0);
    count++;
  };

  for (const e of ents) {
    const layer = layerName(names.get(e.layer) ?? '0');
    look = ownLook(e);
    switch (e.type) {
      case 'line':
        line(layer, e.a, e.b);
        break;
      case 'hatch':
        hatch(layer, e);
        break;
      case 'arc':
      case 'circle': {
        const [p] = piecesOf(e) as Array<Extract<Piece, { k: 'arc' }>>;
        arc(layer, p.c, p.r, p.a0, p.a1);
        break;
      }
      case 'poly':
        poly(layer, e.pts, e.bulges, e.closed);
        break;
      case 'ellipse':
      case 'spline': {
        if (H && e.type === 'ellipse') {
          head('ELLIPSE', layer, 'AcDbEllipse');
          tag(10, e.c.x);
          tag(20, e.c.y);
          tag(30, 0);
          tag(11, e.m.x);
          tag(21, e.m.y);
          tag(31, 0);
          tag(210, 0);
          tag(220, 0);
          tag(230, 1);
          tag(40, e.ratio);
          const full = isFull(e.t0, e.t1);
          tag(41, full ? 0 : e.t0);
          tag(42, full ? TAU : e.t1);
          count++;
          break;
        }
        if (H && e.type === 'spline') {
          // The curve is cubic pieces end to end: one cubic B-spline whose inside knots are each three deep is
          // exactly those pieces (control points: each piece's four, the shared ends once).
          const bez = curveThrough(e.fit, e.closed);
          if (bez.length) {
            const ctrl = [bez[0].p[0], ...bez.flatMap(b => [b.p[1], b.p[2], b.p[3]])];
            const knots = [0, 0, 0, 0, ...bez.slice(1).flatMap((_, i) => [i + 1, i + 1, i + 1]), bez.length, bez.length, bez.length, bez.length];
            head('SPLINE', layer, 'AcDbSpline');
            tag(210, 0);
            tag(220, 0);
            tag(230, 1);
            tag(70, 8);
            tag(71, 3);
            tag(72, knots.length);
            tag(73, ctrl.length);
            tag(74, 0);
            tag(42, 1e-10);
            tag(43, 1e-10);
            for (const kv of knots) tag(40, kv);
            for (const c of ctrl) {
              tag(10, c.x);
              tag(20, c.y);
              tag(30, 0);
            }
            count++;
          }
          break;
        }
        const closed = e.type === 'ellipse' ? isFull(e.t0, e.t1) : e.closed;
        const pl = piecesToPoly(piecesOf(e), closed, tol);
        poly(layer, pl.pts, pl.bulges, pl.closed);
        curves++;
        break;
      }
      case 'point':
        head('POINT', layer, 'AcDbPoint');
        tag(10, e.p.x);
        tag(20, e.p.y);
        tag(30, 0);
        count++;
        break;
      case 'xline': {
        if (H) {
          head('XLINE', layer, 'AcDbXline');
          tag(10, e.p.x);
          tag(20, e.p.y);
          tag(30, 0);
          tag(11, e.d.x);
          tag(21, e.d.y);
          tag(31, 0);
          count++;
          break;
        }
        const reach = Math.max(ext.x1 - ext.x0, ext.y1 - ext.y0, 100 * k) * 1.5 + dist(e.p, P((ext.x0 + ext.x1) / 2, (ext.y0 + ext.y1) / 2));
        line(layer, sub(e.p, mul(e.d, reach)), add(e.p, mul(e.d, reach)));
        break;
      }
      case 'text':
        textShape(layer, e);
        break;
      case 'dim': {
        const parts = dimParts(e);
        for (const p of parts.pieces) {
          if (p.k === 'seg') line(layer, p.a, p.b);
          else if (p.k === 'arc') arc(layer, p.c, p.r, p.a0, p.a1);
        }
        for (const t of parts.texts) text(layer, t);
        break;
      }
    }
  }
  look = {};
  inItems = false;
  tag(0, 'ENDSEC');

  // ---- Objects (2000 and later): the dictionaries and layouts AutoCAD looks for -------------------------------------
  if (H) {
    tag(0, 'SECTION');
    tag(2, 'OBJECTS');
    const dict = (handle: string, owner: string, entries: Array<[string, string]>, type = 'DICTIONARY') => {
      tag(0, type);
      tag(5, handle);
      if (owner !== '0') {
        tag(102, '{ACAD_REACTORS');
        tag(330, owner);
        tag(102, '}');
      }
      tag(330, owner);
      tag(100, 'AcDbDictionary');
      tag(281, 1);
      for (const [name, h] of entries) {
        tag(3, name);
        tag(350, h);
      }
    };
    dict(H.root, '0', [['ACAD_GROUP', H.groups], ['ACAD_LAYOUT', H.layouts], ['ACAD_MLINESTYLE', H.mlineStyles], ['ACAD_PLOTSTYLENAME', H.plotStyles]]);
    dict(H.groups, H.root, []);
    dict(H.layouts, H.root, [['Layout1', H.layout1], ['Model', H.layoutModel]]);
    dict(H.mlineStyles, H.root, [['Standard', H.mlineStd]]);
    dict(H.plotStyles, H.root, [['Normal', H.plotNormal]], 'ACDBDICTIONARYWDFLT');
    tag(100, 'AcDbDictionaryWithDefault');
    tag(340, H.plotNormal);
    tag(0, 'ACDBPLACEHOLDER');
    tag(5, H.plotNormal);
    tag(102, '{ACAD_REACTORS');
    tag(330, H.plotStyles);
    tag(102, '}');
    tag(330, H.plotStyles);
    tag(0, 'MLINESTYLE');
    tag(5, H.mlineStd);
    tag(102, '{ACAD_REACTORS');
    tag(330, H.mlineStyles);
    tag(102, '}');
    tag(330, H.mlineStyles);
    tag(100, 'AcDbMlineStyle');
    tag(2, 'Standard');
    tag(70, 0);
    tag(3, '');
    tag(62, 256);
    tag(51, 90);
    tag(52, 90);
    tag(71, 2);
    for (const off of [0.5, -0.5]) {
      tag(49, off);
      tag(62, 256);
      tag(6, 'BYLAYER');
    }
    for (const [handle, name, order, br] of [[H.layoutModel, 'Model', 0, H.brModel], [H.layout1, 'Layout1', 1, H.brPaper]] as const) {
      tag(0, 'LAYOUT');
      tag(5, handle);
      tag(102, '{ACAD_REACTORS');
      tag(330, H.layouts);
      tag(102, '}');
      tag(330, H.layouts);
      tag(100, 'AcDbPlotSettings');
      tag(1, '');
      tag(2, 'none_device');
      tag(4, '');
      tag(6, '');
      for (const code of [40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 140, 141]) tag(code, 0);
      tag(142, 1);
      tag(143, 1);
      tag(70, order === 0 ? 1712 : 688);
      tag(72, d.units === 'mm' ? 1 : 0);
      tag(73, 0);
      tag(74, 5);
      tag(7, '');
      tag(75, 16);
      tag(147, 1);
      tag(148, 0);
      tag(149, 0);
      tag(76, 0);
      tag(77, 2);
      tag(78, 300);
      tag(100, 'AcDbLayout');
      tag(1, name);
      tag(70, 1);
      tag(71, order);
      tag(10, 0);
      tag(20, 0);
      tag(11, order === 0 ? 12 * 25.4 * k : 420 * k);
      tag(21, order === 0 ? 9 * 25.4 * k : 297 * k);
      tag(12, 0);
      tag(22, 0);
      tag(32, 0);
      tag(14, ext.x0);
      tag(24, ext.y0);
      tag(34, 0);
      tag(15, ext.x1);
      tag(25, ext.y1);
      tag(35, 0);
      tag(146, 0);
      tag(13, 0);
      tag(23, 0);
      tag(33, 0);
      tag(16, 1);
      tag(26, 0);
      tag(36, 0);
      tag(17, 0);
      tag(27, 1);
      tag(37, 0);
      tag(76, 0);
      tag(330, br);
    }
    tag(0, 'ENDSEC');
  }
  tag(0, 'EOF');

  // ---- The header, last because its $HANDSEED must be above every handle given out --------------------------------
  const header: string[] = [];
  out = header;
  tag(0, 'SECTION');
  tag(2, 'HEADER');
  tag(9, '$ACADVER');
  tag(1, acad);
  if (modern) {
    tag(9, '$DWGCODEPAGE');
    tag(3, 'ANSI_1252');
  }
  // R12 has no units of its own. An inch drawing says so the way later DXFs do ($INSUNITS 1), so it opens again in
  // inches here and in programs that read it; a millimetre drawing writes nothing extra (millimetres is what a DXF
  // that does not say is read as). 2000 and later say both, with $MEASUREMENT for metric or imperial.
  if (d.units === 'inch' && !modern) {
    tag(9, '$INSUNITS');
    tag(70, 1);
  }
  tag(9, '$INSBASE');
  tag(10, 0);
  tag(20, 0);
  tag(30, 0);
  tag(9, '$EXTMIN');
  tag(10, ext.x0);
  tag(20, ext.y0);
  tag(30, 0);
  tag(9, '$EXTMAX');
  tag(10, ext.x1);
  tag(20, ext.y1);
  tag(30, 0);
  // The drawing limits are the workpiece when there is one, else what is drawn.
  const lim = d.workpiece ? { x0: 0, y0: 0, x1: d.workpiece.w, y1: d.workpiece.h } : ext;
  tag(9, '$LIMMIN');
  tag(10, lim.x0);
  tag(20, lim.y0);
  tag(9, '$LIMMAX');
  tag(10, lim.x1);
  tag(20, lim.y1);
  tag(9, '$TEXTSTYLE');
  tag(7, styleName);
  tag(9, '$CLAYER');
  tag(8, layerName(names.get(d.current) ?? '0'));
  if (modern) {
    tag(9, '$CELTYPE');
    tag(6, 'ByLayer');
    tag(9, '$DIMSTYLE');
    tag(2, 'Standard');
    tag(9, '$LUNITS');
    tag(70, 2);
    tag(9, '$INSUNITS');
    tag(70, d.units === 'mm' ? 4 : 1);
    tag(9, '$MEASUREMENT');
    tag(70, d.units === 'mm' ? 1 : 0);
    tag(9, '$PSTYLEMODE');
    tag(290, 1);
    tag(9, '$HANDSEED');
    tag(5, newHandle());
  }
  tag(0, 'ENDSEC');

  const unitsName = d.units === 'mm' ? 'millimetres' : 'inches';
  const notes: string[] = [`${count} item${count === 1 ? '' : 's'} written (${modern ? `AutoCAD ${version}` : 'AutoCAD R12'} DXF, ${unitsName}: 600 in the drawing is 600 in the file).`];
  if (curves) notes.push(`${curves} ellipse${curves === 1 ? '' : 's'} or curve${curves === 1 ? '' : 's'} written as polylines of arcs, each within ${tol} ${d.units === 'mm' ? 'mm' : 'in'} of the true shape.`);
  if (modern && ents.some(e => e.type === 'ellipse' || e.type === 'spline')) notes.push('Ellipses and curves are written as true ellipses and curves (a curve as the exact cubic spline CAD Draft draws).');
  if (d.ents.some(e => e.type === 'dim')) notes.push('Dimensions are written as plain lines and text.');
  if (d.ents.some(e => e.type === 'text') && !o.textAsLines) notes.push('Text is written as text: the other program draws it in its own letters, so its width may differ a little.');
  const bent = ents.filter(e => e.type === 'text' && (boxGoesAsLines(e) || arcGoesAsLines(e))).length;
  if (bent && !o.textAsLines) notes.push(`${bent} stretched or bent text box${bent === 1 ? ' is' : 'es are'} written as polylines in CAD Draft's own letters (the other program's letters could not follow a stretch or a bend).`);
  if (r12Hatches) notes.push(`R12 has no hatches: ${r12Hatches} hatch${r12Hatches === 1 ? ' was' : 'es were'} written as ${r12Hatches === 1 ? 'its' : 'their'} fill (solid fills as filled four-sided pieces, SOLID; lines as lines). Choose 2000 or later to keep them as hatches.`);
  if (tooFine) notes.push(`${tooFine} hatch${tooFine === 1 ? ' has' : 'es have'} lines too close together to write one by one (more than ${MAX_HATCH_LINES.toLocaleString('en-GB')}): written as ${tooFine === 1 ? 'its boundary' : 'their boundaries'} only.`);
  if (modern && ents.some(e => e.type === 'hatch')) notes.push('Hatches are written as hatches (HATCH): solid fills as SOLID, lines as ANSI31 and cross-hatches as ANSI37, with their lines.');
  if (zeroed) notes.push(`${zeroed} value${zeroed === 1 ? '' : 's'} smaller than ${dxfNum(DXF_ZERO_BELOW)} ${zeroed === 1 ? 'was' : 'were'} written as 0.`);
  if (leftHidden) notes.push(`${leftHidden} item${leftHidden === 1 ? '' : 's'} on hidden layers left out.`);
  if (leftXlines) notes.push(`${leftXlines} construction line${leftXlines === 1 ? '' : 's'} left out.`);
  if (!modern && d.layers.some(l => /[a-z]/.test(l.name))) notes.push('Layer names are written in capitals (R12 has no small letters).');
  if (renamed.length) notes.push(`Layer names ${modern ? 'a DXF' : 'R12'} cannot hold were changed: ${renamed.join(', ')}.`);
  const textOut = header.join('\r\n') + '\r\n' + body.join('\r\n') + '\r\n';
  if (utf8) return { text: textOut, bytes: new TextEncoder().encode(textOut), notes, count };
  if (!modern) {
    const lost = lettersLost(textOut);
    if (lost.length) notes.push(`${lost.length} letter${lost.length === 1 ? '' : 's'} R12 cannot hold (${lost.slice(0, 8).join(' ')}${lost.length > 8 ? ' ...' : ''}) could not be written and became ? in the file.`);
  } else if (/\\U\+[0-9A-F]{4}/.test(textOut)) {
    notes.push(`Letters beyond Windows' Western set are written as \\U+ codes (a ${version} DXF is not UTF-8): AutoCAD and most programs show them as they are.`);
  }
  return { text: textOut, bytes: cp1252(textOut), notes, count };
}

// ---- Reading ---------------------------------------------------------------------------------------------------------

type Tags = Array<[number, string]>;

interface Rec {
  type: string;
  tags: Tags;
}

const get = (r: Rec, code: number): string | undefined => r.tags.find(t => t[0] === code)?.[1];
/**
 * A DXF number as written (12, -0.5, 1.5E+3), or NaN. JavaScript's Number() would also take 0x10 as 16, 0b1 and 0o7,
 * "Infinity", and an empty value as 0: none of those is a number in a DXF, so an item holding one is left out, not drawn
 * in the wrong place.
 */
export const dxfNumber = (v: string): number => (/^\s*[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?\s*$/.test(v) ? Number(v) : NaN);
const num = (r: Rec, code: number, dflt = 0): number => {
  const v = get(r, code);
  const n = v === undefined ? NaN : dxfNumber(v);
  return Number.isFinite(n) ? n : dflt;
};
const nums = (r: Rec, code: number): number[] => r.tags.filter(t => t[0] === code).map(t => dxfNumber(t[1])).filter(Number.isFinite);
/** Whether a coordinate, size or angle (group codes 10 to 59) in the record is written but is not a usable number (an empty one included). */
const notANumber = (r: Rec): boolean => r.tags.some(([code, v]) => code >= 10 && code <= 59 && !Number.isFinite(dxfNumber(v)));
const ptOf = (r: Rec, x: number, dflt = P(0, 0)): Pt => (get(r, x) === undefined ? dflt : P(num(r, x), num(r, x + 10)));

/** A name with AutoCAD's \U+XXXX codes (how a file older than 2007 holds letters beyond its code page) as the letters. */
const uDecode = (s: string): string => s.replace(/\\U\+([0-9a-fA-F]{4})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));

/** The words in a TEXT, with AutoCAD's codes turned back into the signs they stand for. */
export function decodeText(s: string): string {
  return s
    .replace(/\\U\+([0-9a-fA-F]{4})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)))
    .replace(/%%([dDcCpP%]|[uUoOkK]|\d{3})/g, (_, c: string) => {
      const l = c.toLowerCase();
      if (l === 'd') return '°';
      if (l === 'c') return 'Ø';
      if (l === 'p') return '±';
      if (l === '%') return '%';
      if (/^\d{3}$/.test(c)) return String.fromCharCode(Number(c));
      return '';
    });
}

/** The words in a paragraph text (MTEXT) with its formatting codes taken out; \P is a new line. */
export function decodeMtext(s: string): string {
  // A drawing keeps 10,000 letters of a text (longer is cut and said); the codes around them are cut at ten times that
  // first, so a crafted text of megabytes of codes cannot keep the reading below busy for seconds.
  const src = s.slice(0, MAX_TEXT_LENGTH * 10);
  // Read left to right, so an escaped backslash (\\) is never taken as the start of a code after it ("\\P" is a
  // backslash and a P, not a new line). A backslash written out stands as \u0000 until the %% codes are read.
  let t = '';
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === '{' || c === '}') {
      i++;
      continue;
    }
    if (c !== '\\' || i + 1 >= src.length) {
      t += c;
      i++;
      continue;
    }
    const n = src[i + 1];
    if (n === '\\') t += '\u0000';
    else if (n === '{' || n === '}') t += n;
    else if (n === 'P' || n === 'N') t += '\n';
    else if (n === '~') t += ' ';
    else if ('LlOoKk'.includes(n)) {
      // Underline, overline and strike-through on or off: nothing to keep.
    } else if (n === 'U' && /^\+[0-9a-fA-F]{4}$/.test(src.slice(i + 2, i + 7))) {
      t += String.fromCharCode(parseInt(src.slice(i + 3, i + 7), 16));
      i += 7;
      continue;
    } else if ('ACcFfHhpQqTtWwS'.includes(n)) {
      // A code with a value up to its semicolon (font, height, colour, width...): left out. \S is a stacked
      // fraction, kept as "top/bottom". Without a semicolon (a value cut short) it is kept as it stands.
      let end = i + 2;
      while (end < src.length && src[end] !== ';' && !(n !== 'S' && src[end] === '\\')) end++;
      if (src[end] !== ';') {
        t += c + n;
        i += 2;
        continue;
      }
      if (n === 'S') {
        const v = src.slice(i + 2, end);
        const at = v.search(/[\^#/]/);
        t += at >= 0 ? `${v.slice(0, at)}/${v.slice(at + 1)}` : v;
      }
      i = end + 1;
      continue;
    } else t += c + n;
    i += 2;
  }
  return decodeText(t).replace(/\u0000/g, '\\');
}

const LEFT_OUT_NAMES: Record<string, string> = {
  HATCH: 'hatch fill', 'UNREAD HATCH': 'hatch fill CAD Draft could not read', SOLID: 'filled triangle or square (SOLID)', TRACE: 'thick line (TRACE)', '3DFACE': '3D face', IMAGE: 'picture', WIPEOUT: 'wipeout',
  VIEWPORT: 'viewport', REGION: 'region', '3DSOLID': '3D solid', BODY: '3D body', MLINE: 'multiline', TOLERANCE: 'tolerance frame', OLE2FRAME: 'embedded object',
  ACAD_TABLE: 'table', ATTDEF: 'attribute definition', MESH: 'mesh', SURFACE: 'surface', HELIX: 'helix', MULTILEADER: 'multileader', MLEADER: 'multileader',
  SHAPE: 'shape symbol', ARCALIGNEDTEXT: 'text on an arc (AutoCAD Express)', UNDERLAY: 'underlay', PDFUNDERLAY: 'PDF underlay', DWFUNDERLAY: 'DWF underlay', DGNUNDERLAY: 'DGN underlay',
};

/** One word made plural (curve, curves; body, bodies; mesh, meshes). */
const pluralWord = (w: string): string =>
  /[^aeiou]y$/i.test(w) ? `${w.slice(0, -1)}ies` : /(s|x|z|ch|sh)$/i.test(w) ? `${w}es` : `${w}s`;

/**
 * A count and the name of what was counted: "1 curve through points", "2 curves through points", "3 lines of no
 * length". The noun before the words that describe it is the one made plural (each one, on both sides of an "or").
 */
export function countOf(c: number, name: string): string {
  if (c === 1) return `${c} ${name}`;
  const cut = /\s(?:tilted|of|with|whose|saved|too|through|nested|on|in|from|that)\s|\s\(/.exec(name);
  const head = cut ? name.slice(0, cut.index) : name;
  const tail = cut ? name.slice(cut.index) : '';
  const plural = head.split(' or ').map(part => part.replace(/(\S+)$/, w => pluralWord(w))).join(' or ');
  return `${c} ${plural}${tail}`;
}

export interface DxfRead {
  drawing: Drawing;
  /** Lines for the report shown after opening. */
  report: string[];
  /** The report lines another reader (DWG) may take out or move, by what they say rather than their wording. */
  lines: Partial<Record<DxfReportLine, string>>;
  leftOut: number;
  /** Items the drawing does not keep as they are in the file (all said in `report`): a height, a thickness, an own colour or line type, blocks and true dimensions taken apart, splines redrawn (or simplified); 1 more for a file cut short. */
  changed: number;
}

/** Report lines with a code: 'fit-curves', curves drawn through their fit points; 'empty', nothing could be drawn. */
export type DxfReportLine = 'fit-curves' | 'empty';

const FIT_CURVES_LINE = 'Curves saved with only their fit points were drawn as smooth curves through those points (the shape may differ very slightly).';
const EMPTY_LINE = 'Nothing in the file could be drawn.';

interface Placed {
  shape: Shape;
  /** null: on the layer of the block's insert (an item on layer 0 inside a block). */
  layer: string | null;
}

const LINE_TYPE_OF = (name: string | undefined): LineType => {
  const n = (name ?? '').toUpperCase();
  if (n.startsWith('DASHED') || n.startsWith('DASH') || n.startsWith('PHANTOM') || n.startsWith('DIVIDE')) return 'dashed';
  if (n.startsWith('CENTER') || n.startsWith('CENTRE')) return 'centre';
  if (n.startsWith('HIDDEN')) return 'hidden';
  if (n.startsWith('DOT')) return 'dotted';
  return 'continuous';
};

const MAX_ITEMS = 200_000;
/** The most arcs one curve is redrawn as (a spline, or a round shape in a block stretched more one way). */
const MAX_CURVE_PARTS = 10_000;
/** The most arcs all of a file's redrawn curves may make between them: past that, each is drawn with as few as it can. */
const MAX_FILE_CURVE_PARTS = 100_000;
/**
 * The most work a file's block inserts and redrawn curves may ask for: every copy an insert places (even of an empty
 * block) and every point those copies and curves make. A file of a few KB can ask for billions.
 */
const MAX_WORK = 2_000_000;
/** How many points a shape holds (1 for a shape of one point and sizes). */
const pointsIn = (s: Shape): number => (s.type === 'poly' || s.type === 'dim' ? s.pts.length : s.type === 'spline' ? s.fit.length : 1);
/** The points an item cannot be drawn without (for every item, a point's y is checked too when its x is given). */
const REQUIRED_POINTS: Record<string, number[]> = { LINE: [10, 11], POINT: [10], CIRCLE: [10], ARC: [10], ELLIPSE: [10, 11] };
/** The kinds of item whose points are checked for a coordinate missing (as in a file cut short part-way through one). */
const DRAWN_TYPES = new Set(['LINE', 'POINT', 'CIRCLE', 'ARC', 'ELLIPSE', 'LWPOLYLINE', 'POLYLINE', 'VERTEX', 'SPLINE', 'XLINE', 'RAY', 'TEXT', 'ATTRIB', 'MTEXT', 'LEADER', 'INSERT']);
/**
 * An item with a coordinate missing: a point it must have is not there, or a point's x is given without its y (a
 * file cut short inside it). Read as 0, it would be drawn at a place that is not in the file. A missing z is fine
 * (2D files leave it out).
 */
function coordMissing(r: Rec): boolean {
  if (!DRAWN_TYPES.has(r.type)) return false;
  const count = new Map<number, number>();
  for (const [code] of r.tags) count.set(code, (count.get(code) ?? 0) + 1);
  if ((REQUIRED_POINTS[r.type] ?? []).some(code => !count.has(code))) return true;
  for (let code = 10; code <= 18; code++) if ((count.get(code) ?? 0) !== (count.get(code + 10) ?? 0)) return true;
  return false;
}

/**
 * Reads a file that is not a DWG (it has no DWG mark) as a DXF. One named .dwg that is no DXF either is refused as no
 * DWG drawing: "not a DXF" named a kind the person did not open.
 */
export function readDxfNamed(name: string, bytes: Uint8Array): DxfRead {
  try {
    return readDxf(bytes);
  } catch (error) {
    if (!(error instanceof CadProblem) || !/\.dwg$/i.test(name)) throw error;
    throw new CadProblem(bytes.length
      ? 'This file is named .dwg, but it is not a DWG drawing: it does not start the way a DWG does. It may be damaged, or another kind of file.'
      : 'This file is named .dwg, but it is empty: there is no DWG drawing in it.');
  }
}

/** Reads a DXF file saved as text (any release). */
export function readDxf(bytes: Uint8Array): DxfRead {
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 32));
  if (head.startsWith('AutoCAD Binary DXF')) throw new CadProblem('This is a binary DXF. Save it again as an ASCII (text) DXF in the program that made it, then open that.');
  let text: string;
  // A DXF saved as UTF-16 starts with its byte-order mark: read it as such.
  const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : null;
  if (utf16) {
    text = new TextDecoder(utf16).decode(bytes);
  } else {
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      text = new TextDecoder('windows-1252').decode(bytes);
    }
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const lines = text.split(/\r\n|\r|\n/);
  const tags: Tags = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = Number(lines[i].trim());
    if (!Number.isInteger(code)) throw new CadProblem(`This file is not a DXF drawing (line ${i + 1} should be a group code number).`);
    const raw = lines[i + 1];
    // A text's own words keep their spaces at the end: right-aligned text is placed by them.
    tags.push([code, code === 1 || code === 3 ? raw : raw.trim()]);
  }
  if (!tags.some(t => t[0] === 0 && t[1] === 'SECTION')) throw new CadProblem('This file is not a DXF drawing (it has no sections).');

  // Sections, each a list of records starting at a 0 tag.
  const sections = new Map<string, Rec[]>();
  // A file cut short (a copy or download that stopped) has no end-of-file mark, and may stop inside a section.
  let entitiesCut = false;
  let i = 0;
  while (i < tags.length) {
    if (tags[i][0] === 0 && tags[i][1] === 'SECTION' && tags[i + 1]?.[0] === 2) {
      const name = tags[i + 1][1].toUpperCase();
      i += 2;
      const recs: Rec[] = [];
      let cur: Rec | null = null;
      while (i < tags.length && !(tags[i][0] === 0 && tags[i][1] === 'ENDSEC')) {
        if (tags[i][0] === 0) {
          cur = { type: tags[i][1].toUpperCase(), tags: [] };
          recs.push(cur);
        } else if (cur) cur.tags.push(tags[i]);
        else recs.push({ type: '', tags: [tags[i]] });
        i++;
      }
      if (i >= tags.length && name === 'ENTITIES') entitiesCut = true;
      sections.set(name, recs);
    }
    i++;
  }
  const cutShort = entitiesCut || !tags.some(t => t[0] === 0 && t[1].toUpperCase() === 'EOF');

  // Units from the header.
  const header = sections.get('HEADER') ?? [];
  const headerTags = header.flatMap(r => r.tags);
  const hv = (name: string): string | undefined => {
    const at = headerTags.findIndex(t => t[0] === 9 && t[1] === name);
    return at >= 0 ? headerTags[at + 1]?.[1] : undefined;
  };
  const insUnits = Number(hv('$INSUNITS') ?? 0) || 0;
  let units: Units = 'mm';
  let k = 1;
  let unitsNote: string;
  switch (insUnits) {
    case 1:
      units = 'inch';
      unitsNote = 'Units: inches (as the file says).';
      break;
    case 2:
      units = 'inch';
      k = 12;
      unitsNote = 'Units: the file is in feet; read as inches (each size times 12).';
      break;
    case 4:
      unitsNote = 'Units: millimetres (as the file says).';
      break;
    case 5:
      k = 10;
      unitsNote = 'Units: the file is in centimetres; read as millimetres (each size times 10).';
      break;
    case 6:
      k = 1000;
      unitsNote = 'Units: the file is in metres; read as millimetres (each size times 1000).';
      break;
    case 14:
      k = 100;
      unitsNote = 'Units: the file is in decimetres; read as millimetres (each size times 100).';
      break;
    case 7:
      k = 1e6;
      unitsNote = 'Units: the file is in kilometres; read as millimetres (each size times 1,000,000).';
      break;
    case 9:
      units = 'inch';
      k = 0.001;
      unitsNote = 'Units: the file is in mils (thousandths of an inch); read as inches (each size divided by 1000).';
      break;
    case 10:
      units = 'inch';
      k = 36;
      unitsNote = 'Units: the file is in yards; read as inches (each size times 36).';
      break;
    case 3:
      units = 'inch';
      k = 63360;
      unitsNote = 'Units: the file is in miles; read as inches (each size times 63,360).';
      break;
    case 0:
      unitsNote = 'Units: the file does not say, so its numbers were read as millimetres (600 is 600 mm). If it was drawn in inches, Utils > Units > Inches with "Change the sizes too" off keeps the numbers.';
      break;
    default:
      unitsNote = `Units: the file gives unit number ${insUnits}, which CAD Draft does not know, so its numbers were read as millimetres. If they were not, Utils > Units with "Change the sizes too" off keeps the numbers.`;
  }

  // Layers.
  const layers: Layer[] = [];
  const layerNames = new Set<string>();
  const tables = sections.get('TABLES') ?? [];
  const joinedLayers: string[] = [];
  const fullNameOf = new Map<string, string>();
  for (const r of tables) {
    if (r.type !== 'LAYER') continue;
    const full = uDecode(get(r, 2) ?? '').trim();
    const name = full.slice(0, 64);
    // Two names that differ only after the 64th letter end up as one layer: said below.
    if (name && fullNameOf.has(name) && fullNameOf.get(name) !== full) joinedLayers.push(name);
    if (name && !fullNameOf.has(name)) fullNameOf.set(name, full);
    // A set, not a search of every layer read so far: a file listing 60,000 layers froze the page for many seconds.
    // Kept in capitals, as AutoCAD matches layer names whatever their letter case ("Wall" and "WALL" are one layer).
    if (!name || layerNames.has(name.toUpperCase())) continue;
    layerNames.add(name.toUpperCase());
    const colour = num(r, 62, 7);
    const flags = num(r, 70, 0);
    const trueColour = get(r, 420);
    const rgb: [number, number, number] = trueColour !== undefined ? [(Number(trueColour) >> 16) & 255, (Number(trueColour) >> 8) & 255, Number(trueColour) & 255] : aciRgb(Math.abs(colour) || 7);
    layers.push({ name, colour: nearestNamed(rgb), on: colour >= 0 && !(flags & 1), locked: !!(flags & 4), lineType: LINE_TYPE_OF(get(r, 6)) });
  }

  // Blocks: their base point and records.
  const blocks = new Map<string, { base: Pt; recs: Rec[] }>();
  let block: { name: string; base: Pt; recs: Rec[] } | null = null;
  for (const r of sections.get('BLOCKS') ?? []) {
    if (r.type === 'BLOCK') {
      block = { name: (get(r, 2) ?? '').toUpperCase(), base: ptOf(r, 10), recs: [] };
    } else if (r.type === 'ENDBLK') {
      if (block) blocks.set(block.name, { base: block.base, recs: block.recs });
      block = null;
    } else if (block) block.recs.push(r);
  }

  const leftOut = new Map<string, number>();
  const notes = new Set<string>();
  let total = 0;
  // Copies placed and points made by inserts and redrawn curves, against MAX_WORK.
  let work = 0;
  const spend = (n: number) => {
    work += n;
    if (work > MAX_WORK) throw new CadProblem(`its block inserts and curves would make more than ${MAX_WORK.toLocaleString('en-GB')} copies and points`);
  };
  let simplifiedCurves = 0;
  // Arcs the file's redrawn curves may still make between them (MAX_FILE_CURVE_PARTS), and the most for the next one.
  let curveParts = MAX_FILE_CURVE_PARTS;
  const curveLimit = () => Math.max(2, Math.min(MAX_CURVE_PARTS, curveParts));
  let curves = 0;
  let fitCurves = 0;
  let exploded = 0;
  /** SOLID items read as solid fills. */
  let solids = 0;
  let ownColours = 0;
  // Kept nowhere in a CAD Draft drawing, so said: a height off 0, a thickness, a line type of the item's own.
  let raised = 0;
  let thick = 0;
  let ownLineTypes = 0;
  const tol = arcTolerance(units);
  const expanded = new Map<string, Placed[]>();
  // The blocks being opened up right now, outer to inner: a block found again among them inserts itself.
  const opening = new Set<string>();
  const counted = (map: Map<string, number>, key: string) => map.set(key, (map.get(key) ?? 0) + 1);
  const leave = (type: string) => counted(leftOut, LEFT_OUT_NAMES[type] ?? `${type.toLowerCase()}`);

  /** The extrusion of an item: 1 for the usual (looking down), -1 for one seen from below, 0 for anything tilted. */
  const facing = (r: Rec): number => {
    const z = num(r, 230, 1);
    if (Math.abs(num(r, 210)) > 1e-6 || Math.abs(num(r, 220)) > 1e-6) return 0;
    return z < 0 ? -1 : 1;
  };
  const flipX = (p: Pt, f: number) => (f < 0 ? P(-p.x, p.y) : p);

  /** The records of one section or block as shapes (blocks inside taken apart). */
  function convert(recs: Rec[], depth: number): Placed[] {
    const out: Placed[] = [];
    let n = 0;
    while (n < recs.length) {
      const r = recs[n++];
      if (total > MAX_ITEMS) throw new CadProblem(`it holds more than ${MAX_ITEMS.toLocaleString('en-GB')} items`);
      // Cut and trimmed as the layer names are, so every item stays on its layer when the drawing is saved and opened.
      const layer = uDecode(get(r, 8) ?? '0').trim().slice(0, 64) || '0';
      const own = num(r, 62, 256);
      if (r.type !== 'SEQEND' && r.type !== 'VERTEX') {
        if ((own !== 256 && own !== 0) || get(r, 420) !== undefined) ownColours++;
        if ([30, 31, 38].some(code => Math.abs(num(r, code)) > 1e-9)) raised++;
        if (Math.abs(num(r, 39)) > 1e-9) thick++;
        const lt = get(r, 6);
        if (lt && !/^(BYLAYER|BYBLOCK)$/i.test(lt.trim())) ownLineTypes++;
      }
      const put = (shape: Shape) => {
        out.push({ shape, layer });
        total++;
      };
      // Made invisible in the program that made the file (group 60): left out and counted, never drawn or sent to a
      // cutter, where a hidden line drawn would be a real cut.
      if (num(r, 60, 0) === 1 && r.type !== 'SEQEND' && r.type !== 'VERTEX') {
        counted(leftOut, 'hidden item (made invisible in the program that made the file)');
        if (r.type === 'POLYLINE') {
          while (n < recs.length && recs[n].type === 'VERTEX') n++;
          if (recs[n]?.type === 'SEQEND') n++;
        }
        continue;
      }
      const f = facing(r);
      if (!f && ['ARC', 'CIRCLE', 'LWPOLYLINE', 'POLYLINE', 'TEXT', 'MTEXT', 'INSERT', 'ELLIPSE', 'HATCH', 'SOLID'].includes(r.type)) {
        counted(leftOut, 'item tilted out of the flat drawing plane');
        if (r.type === 'POLYLINE') {
          while (n < recs.length && recs[n].type === 'VERTEX') n++;
          if (recs[n]?.type === 'SEQEND') n++;
        }
        continue;
      }
      // A coordinate, size or angle that is not a number (NaN, or 1e400, beyond any number) would be read as 0 and
      // drawn in the wrong place without a word: the item is left out and counted instead.
      if (r.type !== 'SEQEND' && r.type !== 'VERTEX') {
        let bad = notANumber(r);
        if (r.type === 'POLYLINE') {
          let k = n;
          while (k < recs.length && recs[k].type === 'VERTEX') if (notANumber(recs[k++])) bad = true;
          if (bad) {
            n = k;
            if (recs[n]?.type === 'SEQEND') n++;
          }
        }
        if (bad) {
          counted(leftOut, 'item with a number that is not a number (NaN, or too big)');
          continue;
        }
        // A coordinate missing (a file cut short inside the item) would be read as 0: left out and counted instead.
        let missing = coordMissing(r);
        if (r.type === 'POLYLINE') {
          let k = n;
          while (k < recs.length && recs[k].type === 'VERTEX') if (coordMissing(recs[k++])) missing = true;
          if (missing) {
            n = k;
            if (recs[n]?.type === 'SEQEND') n++;
          }
        }
        if (missing) {
          counted(leftOut, 'item with a coordinate missing (cut short)');
          continue;
        }
      }
      switch (r.type) {
        case 'LINE': {
          const a = ptOf(r, 10);
          const b = ptOf(r, 11);
          if (dist(a, b) > 1e-12) put({ type: 'line', a, b });
          else counted(leftOut, 'line of no length');
          break;
        }
        case 'POINT':
          put({ type: 'point', p: ptOf(r, 10) });
          break;
        case 'CIRCLE': {
          const rad = num(r, 40);
          if (rad > 0) put({ type: 'circle', c: flipX(ptOf(r, 10), f), r: rad });
          else counted(leftOut, 'circle of no size');
          break;
        }
        case 'ARC': {
          const rad = num(r, 40);
          if (!(rad > 0)) {
            counted(leftOut, 'arc of no size');
            break;
          }
          let a0 = (num(r, 50) * Math.PI) / 180;
          let a1 = (num(r, 51) * Math.PI) / 180;
          if (f < 0) [a0, a1] = [Math.PI - a1, Math.PI - a0];
          a0 = normAngle(a0);
          let span = normAngle(a1 - a0);
          if (span < 1e-12) span = TAU;
          put({ type: 'arc', c: flipX(ptOf(r, 10), f), r: rad, a0, a1: a0 + span });
          break;
        }
        case 'ELLIPSE': {
          const c = ptOf(r, 10);
          const m = ptOf(r, 11);
          // Other programs' rounding can make a circle-like ellipse's ratio a hair over 1.
          let ratio = num(r, 40, 1);
          if (ratio > 1 && ratio < 1 + 1e-6) ratio = 1;
          if (!(ratio > 0 && ratio <= 1) || Math.hypot(m.x, m.y) < 1e-12) {
            counted(leftOut, 'ellipse of impossible size');
            break;
          }
          let t0 = num(r, 41, 0);
          let t1 = num(r, 42, TAU);
          let span = normAngle(t1 - t0);
          if (span < 1e-9 || Math.abs(t1 - t0 - TAU) < 1e-9) span = TAU;
          if (f < 0) [t0, t1] = [-t0 - span, -t0];
          t0 = span >= TAU ? 0 : normAngle(t0);
          put({ type: 'ellipse', c, m, ratio, t0, t1: t0 + span });
          break;
        }
        case 'LWPOLYLINE': {
          const pts: Pt[] = [];
          const bulges: number[] = [];
          for (const [code, v] of r.tags) {
            if (code === 10) {
              pts.push(P(Number(v), 0));
              bulges.push(0);
            } else if (code === 20 && pts.length) pts[pts.length - 1] = P(pts[pts.length - 1].x, Number(v));
            else if (code === 42 && bulges.length) bulges[bulges.length - 1] = Number(v) || 0;
          }
          const closed = !!(num(r, 70) & 1);
          // An arc of impossible size (the drawing's own file would refuse it) is left out and counted, not opened.
          if (bulges.some(b => Math.abs(b) > MAX_BULGE)) counted(leftOut, 'polyline with an arc of impossible size');
          else if (pts.length >= 2 && pts.every(p => Number.isFinite(p.x) && Number.isFinite(p.y))) {
            put({ type: 'poly', pts: pts.map(p => flipX(p, f)), bulges: bulges.map(b => (f < 0 ? -b : b)), closed });
          } else counted(leftOut, 'polyline with fewer than two points');
          break;
        }
        case 'POLYLINE': {
          const flags = num(r, 70);
          const pts: Pt[] = [];
          const bulges: number[] = [];
          let deep = false;
          while (n < recs.length && recs[n].type === 'VERTEX') {
            const v = recs[n++];
            const vf = num(v, 70);
            if (vf & 16 || vf & 128) continue;
            if (Math.abs(num(v, 30)) > 1e-9) deep = true;
            pts.push(flipX(ptOf(v, 10), f));
            bulges.push((f < 0 ? -1 : 1) * num(v, 42));
          }
          if (recs[n]?.type === 'SEQEND') n++;
          if (flags & 16 || flags & 64) {
            leave(flags & 64 ? '3DFACE' : 'MESH');
            break;
          }
          if (flags & 8) notes.add('3D polylines were laid flat (their heights dropped).');
          // Its points' heights (a polyline's own height was counted above).
          if (deep && Math.abs(num(r, 30)) <= 1e-9) raised++;
          if (bulges.some(b => Math.abs(b) > MAX_BULGE)) counted(leftOut, 'polyline with an arc of impossible size');
          else if (pts.length >= 2) put({ type: 'poly', pts, bulges, closed: !!(flags & 1) });
          else counted(leftOut, 'polyline with fewer than two points');
          break;
        }
        case 'SPLINE': {
          const own = ownCurveOf(r);
          if (own) {
            put(own);
            break;
          }
          const cap = { simplified: false, parts: curveLimit() };
          const shape = splineOf(r, tol, cap);
          if (cap.simplified) simplifiedCurves++;
          if (shape && shape !== 'fit' && shape.type === 'poly') {
            curveParts -= shape.pts.length;
            spend(shape.pts.length);
          }
          if (shape === 'fit') {
            const fy = r.tags.filter(x => x[0] === 21);
            const fit = r.tags.filter(t => t[0] === 11).map((t, j) => P(Number(t[1]), Number(fy[j]?.[1] ?? 0)));
            if (fit.length >= 2) {
              put({ type: 'spline', fit, closed: !!(num(r, 70) & 1) });
              fitCurves++;
              notes.add(FIT_CURVES_LINE);
            } else leave('SPLINE');
          } else if (shape) {
            put(shape);
            curves++;
          } else leave('SPLINE');
          break;
        }
        case 'XLINE':
        case 'RAY': {
          const d = ptOf(r, 11, P(1, 0));
          if (Math.hypot(d.x, d.y) < 1e-12) break;
          put({ type: 'xline', p: ptOf(r, 10), d: unit(d) });
          if (r.type === 'RAY') notes.add('Rays (lines endless one way) were read as construction lines running both ways.');
          break;
        }
        case 'TEXT':
        case 'ATTRIB': {
          if (r.type === 'ATTRIB' && num(r, 70) & 1) break;
          const t = textOf(r, f);
          if (t) put(t);
          break;
        }
        case 'MTEXT': {
          const t = mtextOf(r);
          if (t) put(t);
          break;
        }
        case 'LEADER': {
          const ly = r.tags.filter(x => x[0] === 20);
          const pts = r.tags.filter(t => t[0] === 10).map((t, j) => P(Number(t[1]), Number(ly[j]?.[1] ?? 0)));
          // Sizes are in the drawing's units but are scaled by k with everything else below: start at 1/k of the usual size.
          if (pts.length >= 2) put({ type: 'dim', kind: 'leader', pts, dir: 0, h: defaultStyle(units === 'inch').dimH / k, arrow: defaultStyle(units === 'inch').arrow / k, dp: 2, text: '' });
          break;
        }
        case 'INSERT':
        case 'DIMENSION': {
          const name = (get(r, 2) ?? '').toUpperCase();
          const b = blocks.get(name);
          if (!b) {
            if (r.type === 'DIMENSION') counted(leftOut, 'dimension saved without its picture');
            else counted(leftOut, 'block insert whose block is missing');
            break;
          }
          // Without this a block holding two inserts of itself doubled at every level, and the file was refused as
          // "more than 200,000 items" instead of the loop being left out.
          if (opening.has(name)) {
            counted(leftOut, 'insert of a block inside itself (a block that inserts itself)');
            break;
          }
          if (depth > 16) {
            counted(leftOut, 'block nested too deep');
            break;
          }
          let inner = expanded.get(name);
          if (!inner) {
            opening.add(name);
            try {
              inner = convert(b.recs, depth + 1);
            } finally {
              opening.delete(name);
            }
            expanded.set(name, inner);
          }
          if (r.type === 'DIMENSION') inner = inner.filter(p => p.shape.type !== 'point');
          total += inner.length;
          if (r.type === 'DIMENSION') {
            for (const p of inner) {
              out.push({ shape: p.shape, layer: p.layer === null || p.layer === '0' ? layer : p.layer });
            }
            exploded++;
            break;
          }
          const sx = num(r, 41, 1) || 1;
          // A missing y scale is 1 (the DXF default), not the x scale: a block mirrored with x -1 stays mirrored.
          const sy = num(r, 42, 1) || 1;
          const rot = (num(r, 50) * Math.PI) / 180;
          const cols = Math.max(1, Math.min(1000, Math.round(num(r, 70, 1)) || 1));
          const rows = Math.max(1, Math.min(1000, Math.round(num(r, 71, 1)) || 1));
          // Each copy of a repeated insert counts against the limit before any is made (a tiny file can ask for millions).
          total += inner.length * (rows * cols - 1);
          if (total > MAX_ITEMS) throw new CadProblem(`it holds more than ${MAX_ITEMS.toLocaleString('en-GB')} items`);
          const colGap = num(r, 44);
          const rowGap = num(r, 45);
          const pos = flipX(ptOf(r, 10), f);
          // Every copy is work, even of an empty block (a 17 KB file asked for 300 million): counted before any is made.
          spend(rows * cols);
          if (!inner.length) {
            exploded++;
            break;
          }
          // The first copy is placed once (a block stretched more one way redraws its round shapes, which can take
          // thousands of arcs each) and the others are that copy moved: every point they make is counted first.
          // Seen from below, x is mirrored: the scale across turns over, and so does the turn.
          const first = inner.map(p => {
            const placed = placeShape(p.shape, b.base, f < 0 ? -sx : sx, sy, f < 0 ? -rot : rot, pos, tol, curveLimit());
            if (placed.approximated) for (const s of placed.shapes) curveParts -= pointsIn(s);
            return { placed, layer: p.layer === null || p.layer === '0' ? layer : p.layer };
          });
          let points = 0;
          for (const c of first) {
            for (const s of c.placed.shapes) points += pointsIn(s);
            if (c.placed.approximated) notes.add('Blocks stretched more one way than the other had their arcs redrawn as polylines of arcs within the arc tolerance.');
            if (c.placed.simplified) simplifiedCurves += rows * cols;
          }
          spend(points * rows * cols);
          for (let row = 0; row < rows; row++) {
            for (let col = 0; col < cols; col++) {
              const off = rotatePt(P(col * colGap, row * rowGap), P(0, 0), rot);
              const by = f < 0 ? P(-off.x, off.y) : off;
              const moved = row > 0 || col > 0;
              for (const c of first) for (const s of c.placed.shapes) out.push({ shape: moved ? moveShape(s, by) : s, layer: c.layer });
            }
          }
          exploded++;
          break;
        }
        case 'HATCH': {
          const got = hatchOf(r, tol, curveLimit(), units, k);
          if (typeof got === 'string') {
            counted(leftOut, got);
            break;
          }
          spend(got.loops.reduce((t, l) => t + l.pts.length, 0));
          put(f < 0 ? flipHatch(got) : got);
          break;
        }
        case 'SOLID': {
          // Its corners are drawn 1, 2, 4, 3 (the third and fourth swapped); a missing fourth is the third (a triangle).
          const c3 = ptOf(r, 12);
          const corners = [ptOf(r, 10), ptOf(r, 11), ptOf(r, 13, c3), c3].map(p => flipX(p, f));
          const pts = corners.filter((p, j) => dist(p, corners[(j + 1) % corners.length]) > 1e-12);
          if (pts.length < 3 || Math.abs(cross(sub(pts[1], pts[0]), sub(pts[2], pts[0]))) < 1e-18) {
            counted(leftOut, 'filled triangle or square of no size (SOLID)');
            break;
          }
          put({ type: 'hatch', loops: [{ pts, bulges: pts.map(() => 0) }], pattern: 'solid', angle: 0, space: baseSpace(units) / k });
          solids++;
          break;
        }
        case 'VERTEX':
        case 'SEQEND':
        case '':
          break;
        default:
          leave(r.type);
      }
    }
    // Inside a block, an item on layer 0 takes the layer of whatever inserts the block.
    return depth > 0 ? out.map(p => ({ shape: p.shape, layer: p.layer === '0' ? null : p.layer })) : out;
  }

  function textOf(r: Rec, f: number): TextShape | null {
    const words = decodeText(get(r, 1) ?? '');
    if (!words.trim()) return null;
    const h = num(r, 40, 0);
    if (!(h > 0)) return null;
    let angle = (num(r, 50) * Math.PI) / 180;
    const hj = num(r, 72);
    const vj = num(r, 73);
    let p = flipX(ptOf(r, 10), f);
    const second = get(r, 11) !== undefined ? flipX(ptOf(r, 11), f) : null;
    if (f < 0) angle = Math.PI - angle;
    let align: Align = 'left';
    if (second && (hj === 1 || hj === 2 || hj === 4)) {
      p = second;
      align = hj === 2 ? 'right' : 'centre';
    } else if (second && (hj === 3 || hj === 5)) {
      angle = angleOf(sub(second, p));
    } else if (second && vj > 0) p = second;
    const up = perp(dirOf(angle));
    const drop = hj === 4 || vj === 2 ? h / 2 : vj === 3 ? h : 0;
    if (drop) p = sub(p, mul(up, drop));
    return { type: 'text', p, text: words, h, angle: normAngle(angle), align };
  }

  function mtextOf(r: Rec): TextShape | null {
    const raw = r.tags.filter(t => t[0] === 3).map(t => t[1]).join('') + (get(r, 1) ?? '');
    // Empty lines at the end go; spaces at the end of the last line stay (right-aligned text is placed by them).
    const words = decodeMtext(raw).replace(/\n\s*$/, '');
    if (!words.trim()) return null;
    const h = num(r, 40, 0);
    if (!(h > 0)) return null;
    const dir = get(r, 11) !== undefined ? ptOf(r, 11) : null;
    // Code 50 is written in degrees by AutoCAD and others (the DXF reference's "radians" is a known slip).
    const angle = dir && Math.hypot(dir.x, dir.y) > 1e-12 ? angleOf(dir) : (num(r, 50) * Math.PI) / 180;
    const attach = Math.max(1, Math.min(9, num(r, 71, 1)));
    const row = Math.ceil(attach / 3);
    const col = (attach - 1) % 3;
    const count = words.split('\n').length;
    const height = h + (count - 1) * LINE_SPACING * h;
    // The first line's foot, measured up from the insertion point: below it for text hung from the top.
    const rise = row === 1 ? -h : row === 2 ? height / 2 - h : height - h;
    const foot = add(ptOf(r, 10), mul(perp(dirOf(angle)), rise));
    return { type: 'text', p: foot, text: words, h, angle: normAngle(angle), align: col === 0 ? 'left' : col === 1 ? 'centre' : 'right' };
  }

  let placed: Placed[];
  try {
    placed = convert(sections.get('ENTITIES') ?? [], 0);
  } catch (error) {
    if (error instanceof CadProblem) throw new CadProblem(`This DXF cannot be opened: ${error.message}.`, error.message);
    throw error;
  }

  // Our own layers come back from R12 in capitals (GEOMETRY, DIMENSIONS): they open under our spelling, so the
  // text and dimension tools, and the Construction layer added below, find them rather than making a second one.
  const ours = new Map([GEOMETRY, CONSTRUCTION, DIMENSIONS, TEXT].map(n => [n.toUpperCase(), n]));
  const given = new Set(layers.map(l => l.name));
  const spelt = (name: string | null) => {
    const own = name === null ? undefined : ours.get(name.toUpperCase());
    return own && !given.has(own) ? own : name;
  };
  // An item may name its layer in any letter case: it goes on the layer the table lists, spelt as the table has it.
  const listed = new Map(layers.map(l => [l.name.toUpperCase(), l.name]));
  const asListed = (name: string | null) => (name === null ? null : listed.get(name.toUpperCase()) ?? name);
  for (const l of layers) l.name = spelt(l.name)!;
  // Sizes in feet, centimetres or metres are brought to inches or millimetres.
  const scaled = (k === 1 ? placed : placed.map(p => ({ shape: scaleShape(p.shape, P(0, 0), k), layer: p.layer }))).map(p => ({ shape: p.shape, layer: spelt(asListed(p.layer)) }));
  // A size so far out it is no longer a number (1e306 metres, a block scaled 1e300 times) would make the drawing
  // impossible to save and open again: such items are left out and counted.
  const shapes = scaled.filter(p => {
    if (allFinite(p.shape)) return true;
    counted(leftOut, 'item too far out to keep (a size beyond any number)');
    return false;
  });

  const d = newDrawing(units);
  // A layer the table does not list is made, once whatever the letter case of the items that name it.
  const known = new Map(layers.map(l => [l.name.toUpperCase(), l.name]));
  for (const p of shapes) {
    const name = p.layer ?? '0';
    const had = known.get(name.toUpperCase());
    if (had === undefined) {
      known.set(name.toUpperCase(), name);
      layers.push({ name, colour: '#ffffff', on: true, locked: false, lineType: 'continuous' });
    } else p.layer = had;
  }
  // Layers with nothing on them (and not one of ours) are kept: the drawing may want them.
  d.layers = layers.length ? layers : d.layers;
  let id = 1;
  d.ents = shapes.map(p => ({ ...p.shape, id: id++, layer: p.layer ?? '0' }) as Ent);
  const busy = d.layers.find(l => d.ents.some(e => e.layer === l.name) && l.name !== '0');
  d.current = busy?.name ?? d.layers.find(l => l.name === GEOMETRY)?.name ?? d.layers[0].name;
  if (!d.layers.some(l => l.name === CONSTRUCTION)) d.layers.push({ name: CONSTRUCTION, colour: '#e040e0', on: true, locked: false, lineType: 'dashed' });

  const report: string[] = [];
  const byName = new Map<string, number>();
  for (const e of d.ents) {
    const kName = (e.type === 'dim' ? 'leader' : TYPE_NAMES[e.type]).toLowerCase();
    byName.set(kName, (byName.get(kName) ?? 0) + 1);
  }
  report.push(`Read ${d.ents.length} item${d.ents.length === 1 ? '' : 's'}${byName.size ? `: ${[...byName].map(([kName, c]) => countOf(c, kName)).join(', ')}` : ''}, on ${d.layers.length} layer${d.layers.length === 1 ? '' : 's'}.`);
  report.push(unitsNote);
  if (solids) report.push(`${solids} filled triangle${solids === 1 ? ' or square (SOLID) was read as a solid fill (a hatch)' : 's or squares (SOLID) were read as solid fills (hatches)'}.`);
  if (exploded) report.push(`${exploded} block${exploded === 1 ? '' : 's'} and dimension${exploded === 1 ? '' : 's'} taken apart into their lines, arcs and text.`);
  if (curves) report.push(`${curves} curve${curves === 1 ? '' : 's'} (splines) drawn as polylines of arcs, each within ${tol} ${units === 'mm' ? 'mm' : 'in'} of the true shape.`);
  if (simplifiedCurves) report.push(`${simplifiedCurves} curve${simplifiedCurves === 1 ? '' : 's'} would need more arcs than CAD Draft makes (${MAX_CURVE_PARTS.toLocaleString('en-GB')} a curve, ${MAX_FILE_CURVE_PARTS.toLocaleString('en-GB')} a file) to keep within ${tol} ${units === 'mm' ? 'mm' : 'in'}: simplified, so ${simplifiedCurves === 1 ? 'it strays' : 'they stray'} further from the true shape.`);
  for (const note of notes) report.push(note);
  if (ownColours) report.push(`${ownColours} item${ownColours === 1 ? ' has a colour of its own' : 's have colours of their own'} in the file: opened, ${ownColours === 1 ? 'it is' : 'they are'} drawn in ${ownColours === 1 ? 'its' : 'their'} layer's colour (Edit > Properties can give an item a colour of its own).`);
  if (ownLineTypes) report.push(`${ownLineTypes} item${ownLineTypes === 1 ? ' has a line type of its own' : 's have line types of their own'} in the file (dashed, centre...): opened, ${ownLineTypes === 1 ? 'it is' : 'they are'} drawn in ${ownLineTypes === 1 ? 'its' : 'their'} layer's line type (Edit > Properties can give an item a line type of its own).`);
  if (raised) report.push(`${raised} item${raised === 1 ? ' sits' : 's sit'} at a height (Z) other than 0: drawn flat, and a DXF output from here puts ${raised === 1 ? 'it' : 'them'} at 0. If the CAM program reads depth from Z, set it again there.`);
  if (thick) report.push(`${thick} item${thick === 1 ? ' has' : 's have'} a thickness (raised walls in 3D): drawn flat, and not kept.`);
  if (cutShort) {
    report.push(entitiesCut
      ? 'The file is cut short: it stops part-way through its items (no end to its list of items, no end-of-file mark), so whatever came after the cut is missing.'
      : 'The file is cut short: it has no end-of-file mark (EOF), so part of it may be missing.');
  }
  const left = [...leftOut].reduce((t, [, c]) => t + c, 0);
  if (left) report.push(`Left out (CAD Draft does not draw these): ${[...leftOut].map(([kName, c]) => countOf(c, kName)).join(', ')}.`);
  const joined = [...new Set(joinedLayers)];
  if (joined.length) report.push(`${joined.length} layer name${joined.length === 1 ? ' is' : 's are'} longer than 64 letters and the same up to there, so ${joined.length === 1 ? 'those layers were' : 'each pair was'} joined into one layer (shortened to 64 letters): ${joined.map(n => n.slice(0, 40) + '...').join(', ')}.`);
  if (!d.ents.length) report.push(EMPTY_LINE);
  if (d.layers.length > MAX_LAYERS) {
    const used = new Set(d.ents.map(e => e.layer));
    const empty = d.layers.filter(l => !used.has(l.name)).length;
    report.push(`It has ${d.layers.length.toLocaleString('en-GB')} layers, more than the ${MAX_LAYERS.toLocaleString('en-GB')} a CAD Draft drawing keeps, so it cannot be saved as one yet: Edit > Delete empty layers clears the ${empty.toLocaleString('en-GB')} empty ones in one step.`);
  }
  // Text longer than a drawing keeps is cut to that length, and said, so the drawing opens again once saved.
  let longText = 0;
  for (const e of d.ents) if ((e.type === 'text' || e.type === 'dim') && typeof e.text === 'string' && e.text.length > MAX_TEXT_LENGTH) {
    e.text = e.text.slice(0, MAX_TEXT_LENGTH);
    longText++;
  }
  if (longText) report.push(`${longText} text item${longText === 1 ? ' was' : 's were'} longer than ${MAX_TEXT_LENGTH.toLocaleString('en-GB')} letters: cut to that length.`);
  const coded: Partial<Record<DxfReportLine, string>> = {};
  if (fitCurves) coded['fit-curves'] = FIT_CURVES_LINE;
  if (!d.ents.length) coded.empty = EMPTY_LINE;
  return { drawing: d, report, lines: coded, leftOut: left, changed: ownColours + ownLineTypes + raised + thick + longText + exploded + curves + fitCurves + joined.length + simplifiedCurves + (cutShort ? 1 : 0) };
}

/** Every number in a shape is a real number (not Infinity or NaN). */
export function allFinite(v: unknown): boolean {
  if (typeof v === 'number') return Number.isFinite(v);
  if (Array.isArray(v)) return v.every(allFinite);
  if (v && typeof v === 'object') return Object.values(v).every(allFinite);
  return true;
}

/**
 * A SPLINE that is exactly one of CAD Draft's curves through points (as a 2000 or later DXF from here writes it: cubic,
 * every inside knot three deep, so each span is one cubic piece, with the pieces' pulls those CAD Draft gives the
 * points it runs through), read back as that curve; null for any other.
 */
function ownCurveOf(r: Rec): Shape | null {
  if (num(r, 71, 3) !== 3 || r.tags.some(t => t[0] === 11)) return null;
  const weights = nums(r, 41);
  if (weights.some(w => Math.abs(w - 1) > 1e-12)) return null;
  const knots = nums(r, 40);
  const xs = r.tags.filter(t => t[0] === 10).map(t => Number(t[1]));
  const ys = r.tags.filter(t => t[0] === 20).map(t => Number(t[1]));
  const n = (xs.length - 1) / 3;
  if (!Number.isInteger(n) || n < 1 || ys.length !== xs.length || knots.length !== xs.length + 4) return null;
  const k0 = knots[0];
  const span = knots[knots.length - 1] - k0;
  if (!(span > 0)) return null;
  for (let j = 0; j < knots.length; j++) {
    const want = j < 4 ? 0 : j >= knots.length - 4 ? n : Math.floor((j - 1) / 3);
    if (Math.abs((knots[j] - k0) / span * n - want) > 1e-9) return null;
  }
  const ctrl = xs.map((x, j) => P(x, ys[j]));
  if (!ctrl.every(p => Number.isFinite(p.x) && Number.isFinite(p.y))) return null;
  const ends = ctrl.filter((_, j) => j % 3 === 0);
  let size = 1;
  for (const p of ctrl) size = Math.max(size, Math.abs(p.x), Math.abs(p.y));
  const near = 1e-8 * size;
  const tryFit = (fit: Pt[], closed: boolean): Shape | null => {
    const bez = curveThrough(fit, closed);
    if (bez.length !== n) return null;
    for (let j = 0; j < n; j++) for (let q = 1; q < 3; q++) if (dist(bez[j].p[q], ctrl[3 * j + q]) > near) return null;
    return { type: 'spline', fit, closed };
  };
  if (n >= 3 && dist(ends[0], ends[n]) <= near) {
    const closed = tryFit(ends.slice(0, -1), true);
    if (closed) return closed;
  }
  return tryFit(ends, false);
}

/** A hatch seen from below: x turned over, so its arcs run the other way and its lines lean the other way. */
function flipHatch(s: HatchShape): HatchShape {
  return { ...s, loops: s.loops.map(l => ({ pts: l.pts.map(p => P(-p.x, p.y)), bulges: l.bulges.map(b => -b) })), angle: lineAngle(Math.PI - s.angle) };
}

/** The standard patterns read by name when a file gives no pattern lines: the first lines' angle, two sets or one, and the spacing at scale 1 (inches). */
const NAMED_PATTERNS: Record<string, { angle: number; cross: boolean; inch: number }> = {
  ANSI31: { angle: 45, cross: false, inch: 0.125 }, ANSI37: { angle: 45, cross: true, inch: 0.125 }, LINE: { angle: 0, cross: false, inch: 0.125 }, NET: { angle: 0, cross: true, inch: 0.125 },
};

/**
 * A HATCH as one of CAD Draft's hatches: its boundary paths (polylines, and edges of lines, arcs, elliptical arcs and
 * splines, joined in order), and its fill: solid, one set of unbroken parallel lines, or two at right angles (read from
 * the pattern lines it holds, or from a standard name: ANSI31, ANSI37, LINE, NET, or a user-defined pattern). Anything
 * else (dashed or other patterns, gradients, a damaged boundary) gives the words it is left out under.
 */
function hatchOf(r: Rec, tol: number, parts: number, units: Units, k: number): HatchShape | string {
  const T = r.tags;
  const name = (get(r, 2) ?? '').trim().toUpperCase();
  const solid = num(r, 70) === 1 || name === 'SOLID';
  const gradient = num(r, 450) === 1;
  let i = T.findIndex(t => t[0] === 91);
  if (i < 0) return 'hatch with no boundary';
  const paths = Math.round(dxfNumber(T[i][1]));
  if (!(paths >= 1 && paths <= 10_000)) return 'hatch with no boundary';
  i++;
  const at = (code: number): number | null => (T[i]?.[0] === code ? dxfNumber(T[i++][1]) : null);
  const need = (code: number): number => {
    const v = at(code);
    if (v === null || !Number.isFinite(v)) throw new CadProblem('hatch with a damaged boundary');
    return v;
  };
  const pt = (code: number): Pt => P(need(code), need(code + 10));
  const loops: Loop[] = [];
  try {
    for (let p = 0; p < paths; p++) {
      while (T[i] && T[i][0] !== 92) i++;
      const flags = need(92);
      const pts: Pt[] = [];
      const bulges: number[] = [];
      /** An arc from angle a0 to a1 (radians), anticlockwise or not, as spans of at most half a turn. */
      const arc = (c: Pt, rr: number, a0: number, a1: number, ccw: boolean) => {
        let sweep = ccw ? normAngle(a1 - a0) : normAngle(a0 - a1);
        if (sweep < 1e-12) sweep = TAU;
        const halves = sweep > Math.PI + 1e-9 ? 2 : 1;
        for (let h = 0; h < halves; h++) {
          const from = a0 + ((ccw ? 1 : -1) * sweep * h) / halves;
          pts.push(P(c.x + rr * Math.cos(from), c.y + rr * Math.sin(from)));
          bulges.push((ccw ? 1 : -1) * Math.tan(sweep / halves / 4));
        }
      };
      const along = (q: Pt[]) => {
        for (const v of q.slice(0, -1)) {
          pts.push(v);
          bulges.push(0);
        }
      };
      if (flags & 2) {
        const hasBulge = need(72);
        need(73);
        const n = Math.round(need(93));
        if (!(n >= 0 && n <= 1_000_000)) return 'hatch with a damaged boundary';
        for (let v = 0; v < n; v++) {
          pts.push(pt(10));
          const b = hasBulge ? at(42) ?? 0 : 0;
          if (Math.abs(b) > MAX_BULGE) return 'hatch with an arc of impossible size';
          bulges.push(b);
        }
      } else {
        const n = Math.round(need(93));
        if (!(n >= 0 && n <= 1_000_000)) return 'hatch with a damaged boundary';
        for (let ed = 0; ed < n; ed++) {
          const kind = need(72);
          if (kind === 1) {
            const a = pt(10);
            pt(11);
            pts.push(a);
            bulges.push(0);
          } else if (kind === 2) {
            const c = pt(10);
            const rr = need(40);
            const s0 = (need(50) * Math.PI) / 180;
            const s1 = (need(51) * Math.PI) / 180;
            const ccw = (at(73) ?? 1) !== 0;
            // A clockwise arc's angles are written as if seen in a mirror (360 less each), as AutoCAD writes them.
            if (ccw) arc(c, rr, s0, s1, true);
            else arc(c, rr, -s0, -s1, false);
          } else if (kind === 3) {
            const c = pt(10);
            const m = pt(11);
            const ratio = need(40);
            let s0 = (need(50) * Math.PI) / 180;
            let s1 = (need(51) * Math.PI) / 180;
            const ccw = (at(73) ?? 1) !== 0;
            if (!ccw) [s0, s1] = [-s0, -s1];
            // Its angles are true directions from the centre: each made the ellipse's own parameter.
            const param = (a: number) => Math.atan2(Math.sin(a) / (ratio || 1), Math.cos(a));
            const t0 = param(s0);
            let sweep = ccw ? normAngle(param(s1) - t0) : normAngle(t0 - param(s1));
            if (sweep < 1e-12) sweep = TAU;
            const nrm = P(-m.y * ratio, m.x * ratio);
            const steps = Math.max(8, Math.min(512, Math.ceil(sweep / (2 * Math.acos(Math.max(-1, 1 - tol / Math.max(Math.hypot(m.x, m.y), tol)))))));
            const q: Pt[] = [];
            for (let s2 = 0; s2 <= steps; s2++) {
              const t = t0 + ((ccw ? 1 : -1) * sweep * s2) / steps;
              q.push(P(c.x + m.x * Math.cos(t) + nrm.x * Math.sin(t), c.y + m.y * Math.cos(t) + nrm.y * Math.sin(t)));
            }
            along(q);
          } else if (kind === 4) {
            const degree = need(94);
            const rational = need(73);
            need(74);
            const nk = Math.round(need(95));
            const nc = Math.round(need(96));
            if (!(nk >= 0 && nk <= 100_000 && nc >= 0 && nc <= 100_000)) return 'hatch with a damaged boundary';
            const tags: Tags = [[71, String(degree)]];
            for (let j = 0; j < nk; j++) tags.push([40, String(need(40))]);
            for (let j = 0; j < nc; j++) {
              const c = pt(10);
              tags.push([10, String(c.x)], [20, String(c.y)]);
              if (rational) tags.push([41, String(at(42) ?? 1)]);
            }
            // Fit points (2010 and later), then the tangents at its ends: passed over (the control points are the curve).
            if (T[i]?.[0] === 97 && T[i + 1]?.[0] === 11) {
              const nf = Math.round(need(97));
              for (let j = 0; j < nf; j++) pt(11);
            }
            if (T[i]?.[0] === 12) pt(12);
            if (T[i]?.[0] === 13) pt(13);
            const shape = splineOf({ type: 'SPLINE', tags }, tol, { simplified: false, parts });
            if (!shape || shape === 'fit' || shape.type !== 'poly') return 'hatch with a curved (spline) edge it could not read';
            for (let j = 0; j + 1 < shape.pts.length; j++) {
              pts.push(shape.pts[j]);
              bulges.push(shape.bulges[j] ?? 0);
            }
          } else return 'hatch with a damaged boundary';
        }
      }
      // The objects the boundary came from: passed over.
      const sources = at(97) ?? 0;
      for (let j = 0; j < sources && T[i]?.[0] === 330; j++) i++;
      // A boundary that comes back to its start says that point twice: once is enough.
      if (pts.length > 2 && dist(pts[0], pts[pts.length - 1]) < 1e-9) {
        pts.pop();
        bulges.pop();
      }
      if (pts.length >= 3 || (pts.length === 2 && bulges.some(b => Math.abs(b) > 1e-9))) loops.push({ pts, bulges });
    }
  } catch (error) {
    if (error instanceof CadProblem) return error.message;
    throw error;
  }
  if (!loops.length) return 'hatch with no boundary';
  if (gradient) return 'gradient fill';
  const space0 = baseSpace(units) / k;
  if (solid) return { type: 'hatch', loops, pattern: 'solid', angle: 0, space: space0 };
  // The pattern lines, after the boundary: angle, base point, offset to the next line, and the dashes.
  const rest = T.slice(i);
  const lines: Array<{ angle: number; space: number; dashed: boolean }> = [];
  for (let j = 0; j < rest.length; j++) {
    if (rest[j][0] !== 53) continue;
    const angle = (dxfNumber(rest[j][1]) * Math.PI) / 180;
    const val = (code: number) => {
      for (let q = j + 1; q < rest.length && rest[q][0] !== 53; q++) if (rest[q][0] === code) return dxfNumber(rest[q][1]);
      return 0;
    };
    const dashes: number[] = [];
    for (let q = j + 1; q < rest.length && rest[q][0] !== 53; q++) if (rest[q][0] === 49) dashes.push(dxfNumber(rest[q][1]));
    // The gap between lines: the offset's part across them.
    const space = Math.abs(-Math.sin(angle) * val(45) + Math.cos(angle) * val(46));
    lines.push({ angle, space, dashed: dashes.some(v => v < 0) });
  }
  const scale = Math.abs(dxfNumber(rest.find(t => t[0] === 41)?.[1] ?? '1')) || 1;
  const turn = (dxfNumber(rest.find(t => t[0] === 52)?.[1] ?? '0') * Math.PI) / 180;
  let pattern: HatchPattern | null = null;
  let angle = 0;
  let space = 0;
  if (lines.length && !lines.some(l => l.dashed) && lines.every(l => l.space > 0)) {
    if (lines.length === 1) {
      pattern = 'lines';
      angle = lines[0].angle;
      space = lines[0].space;
    } else if (lines.length === 2 && Math.abs(Math.abs(Math.sin(lines[1].angle - lines[0].angle)) - 1) < 1e-6 && Math.abs(lines[0].space - lines[1].space) <= 1e-6 * lines[0].space) {
      pattern = 'cross';
      angle = lines[0].angle;
      space = lines[0].space;
    }
  } else if (!lines.length) {
    const named = NAMED_PATTERNS[name];
    const user = num(r, 76) === 0 || name === '_USER';
    if (named) {
      pattern = named.cross ? 'cross' : 'lines';
      angle = (named.angle * Math.PI) / 180 + turn;
      space = (baseSpace(units) / k) * (named.inch / 0.125) * scale;
    } else if (user) {
      pattern = num(r, 77) ? 'cross' : 'lines';
      angle = turn;
      space = scale;
    }
  }
  if (!pattern || !(space > 0)) return `hatch in a pattern CAD Draft does not draw (${name || 'unnamed'}; it draws solid fills, lines and cross-hatches)`;
  return { type: 'hatch', loops, pattern, angle: lineAngle(angle), space };
}

/**
 * A SPLINE as a polyline of arcs from its control points; 'fit' when it has only fit points; null when unreadable.
 * `cap.simplified` is set when it needed more than `cap.parts` arcs and was drawn with that many.
 */
function splineOf(r: Rec, tol: number, cap: { simplified: boolean; parts: number }): Shape | 'fit' | null {
  const degree = num(r, 71, 3);
  const knots = nums(r, 40);
  const weights = nums(r, 41);
  const xs = r.tags.filter(t => t[0] === 10).map(t => Number(t[1]));
  const ys = r.tags.filter(t => t[0] === 20).map(t => Number(t[1]));
  const ctrl = xs.map((x, j) => P(x, ys[j] ?? 0));
  if (ctrl.length < 2) return r.tags.some(t => t[0] === 11) ? 'fit' : null;
  if (!(degree >= 1 && degree <= 10) || ctrl.length <= degree || knots.length !== ctrl.length + degree + 1) return null;
  for (let j = 1; j < knots.length; j++) if (!(knots[j] >= knots[j - 1])) return null;
  const w = weights.length === ctrl.length ? weights : ctrl.map(() => 1);
  const lo = knots[degree];
  const hi = knots[ctrl.length];
  if (!(hi > lo)) return null;
  const evalAt = (t: number): Pt => {
    // The last knot span starting at or before t (found by halving: a curve can have thousands of points).
    let lo2 = degree;
    let hi2 = ctrl.length - 1;
    while (lo2 < hi2) {
      const m = (lo2 + hi2 + 1) >> 1;
      if (t >= knots[m]) lo2 = m;
      else hi2 = m - 1;
    }
    const span = lo2;
    const d: Array<[number, number, number]> = [];
    for (let j = 0; j <= degree; j++) {
      const c = ctrl[span - degree + j];
      const wj = w[span - degree + j];
      d.push([c.x * wj, c.y * wj, wj]);
    }
    for (let rr = 1; rr <= degree; rr++) {
      for (let j = degree; j >= rr; j--) {
        const ii = span - degree + j;
        const den = knots[ii + degree - rr + 1] - knots[ii];
        const a = den > 0 ? (t - knots[ii]) / den : 0;
        d[j] = [(1 - a) * d[j - 1][0] + a * d[j][0], (1 - a) * d[j - 1][1] + a * d[j][1], (1 - a) * d[j - 1][2] + a * d[j][2]];
      }
    }
    const [x, y, ww] = d[degree];
    return ww ? P(x / ww, y / ww) : P(x, y);
  };
  // Split at every distinct knot inside the range: the curve can bend sharply there.
  const inner = [...new Set(knots.filter(t => t > lo && t < hi))];
  const cuts = [lo, ...inner, hi];
  const pts: Pt[] = [];
  const bulges: number[] = [];
  for (let j = 0; j + 1 < cuts.length; j++) {
    const part = curveToBulges(evalAt, cuts[j], cuts[j + 1], tol, 2, Math.max(2, cap.parts - pts.length));
    if (part.simplified) cap.simplified = true;
    if (!pts.length) pts.push(part.pts[0]);
    for (let q = 1; q < part.pts.length; q++) {
      pts.push(part.pts[q]);
      bulges.push(part.bulges[q - 1]);
    }
  }
  const closed = !!(num(r, 70) & 1) && dist(pts[0], pts[pts.length - 1]) < 1e-6;
  if (closed) pts.pop();
  else bulges.push(0);
  if (!pts.every(p => Number.isFinite(p.x) && Number.isFinite(p.y))) return null;
  return { type: 'poly', pts, bulges, closed };
}

/**
 * A block's item placed where its insert puts it: the block's base point to `pos`, stretched sx across and sy up,
 * turned by rot. Stretched the same both ways, every shape stays exact; stretched more one way, round shapes are
 * redrawn as polylines of arcs within `tol`, with at most `maxParts` arcs a shape (`simplified` when more were needed).
 */
export function placeShape(s: Shape, base: Pt, sx: number, sy: number, rot: number, pos: Pt, tol: number, maxParts = MAX_CURVE_PARTS): { shapes: Shape[]; approximated: boolean; simplified?: boolean } {
  const toPlace = (q: Pt) => add(pos, rotatePt(P((q.x - base.x) * sx, (q.y - base.y) * sy), P(0, 0), rot));
  if (Math.abs(Math.abs(sx) - Math.abs(sy)) < 1e-12 * Math.max(Math.abs(sx), 1)) {
    let t = moveShape(s, P(-base.x, -base.y));
    if (sx < 0 && sy > 0) t = mirrorShape(t, P(0, 0), P(0, 1));
    else if (sy < 0 && sx > 0) t = mirrorShape(t, P(0, 0), P(1, 0));
    else if (sx < 0 && sy < 0) t = rotateShape(t, P(0, 0), Math.PI);
    t = scaleShape(t, P(0, 0), Math.abs(sx));
    t = rotateShape(t, P(0, 0), rot);
    return { shapes: [moveShape(t, pos)], approximated: false };
  }
  switch (s.type) {
    case 'line':
      return { shapes: [{ type: 'line', a: toPlace(s.a), b: toPlace(s.b) }], approximated: false };
    case 'point':
      return { shapes: [{ type: 'point', p: toPlace(s.p) }], approximated: false };
    case 'xline':
      return { shapes: [{ type: 'xline', p: toPlace(s.p), d: unit(sub(toPlace(add(s.p, s.d)), toPlace(s.p))) }], approximated: false };
    case 'text':
      return { shapes: [{ ...s, p: toPlace(s.p), h: s.h * Math.abs(sy), angle: normAngle(s.angle + rot), arc: undefined }], approximated: false };
    case 'dim':
      return { shapes: [{ ...s, pts: s.pts.map(toPlace), dir: normAngle(s.dir + rot) }], approximated: false };
    case 'poly':
      if (s.bulges.every(b => Math.abs(b) < 1e-12)) return { shapes: [{ ...s, pts: s.pts.map(toPlace) }], approximated: false };
      break;
    case 'hatch': {
      // Stretched more one way: a boundary with arcs is redrawn as straight steps within tol, and the lines take the
      // turned direction and the mean stretch.
      const curved = s.loops.some(l => l.bulges.some(b => Math.abs(b) > 1e-12));
      const loops = s.loops.map(l => {
        const pts = curved ? loopPolygon(l, tol / Math.max(Math.abs(sx), Math.abs(sy), 1e-12)).map(toPlace) : l.pts.map(toPlace);
        return { pts, bulges: curved ? pts.map(() => 0) : sx * sy < 0 ? l.bulges.map(b => -b) : l.bulges };
      });
      const dir = sub(toPlace(add(base, dirOf(s.angle))), toPlace(base));
      return { shapes: [{ ...s, loops, angle: lineAngle(angleOf(dir)), space: s.space * Math.sqrt(Math.abs(sx * sy)) }], approximated: curved };
    }
  }
  const pieces = outlineOf(s);
  const mapped: Piece[] = [];
  const out = { pts: [] as Pt[], bulges: [] as number[] };
  let simplified = false;
  for (const p of pieces) {
    if (p.k === 'seg') {
      mapped.push({ k: 'seg', a: toPlace(p.a), b: toPlace(p.b) });
      continue;
    }
    const dm = domain(p);
    if (!dm) continue;
    const part = curveToBulges(t => toPlace(at(p, t)), dm[0], dm[1], tol, Math.max(2, Math.ceil(((dm[1] - dm[0]) / TAU) * 8)), Math.max(2, maxParts - out.pts.length));
    if (part.simplified) simplified = true;
    if (!out.pts.length) out.pts.push(part.pts[0]);
    out.pts.push(...part.pts.slice(1));
    out.bulges.push(...part.bulges);
  }
  const closed = (s.type === 'circle') || (s.type === 'ellipse' && isFull(s.t0, s.t1)) || (s.type === 'poly' && s.closed) || (s.type === 'spline' && s.closed);
  if (mapped.length && !out.pts.length) return { shapes: mapped.map(m => ({ type: 'line', a: (m as { a: Pt }).a, b: (m as { b: Pt }).b }) as Shape), approximated: false };
  // A polyline of lines and arcs: rebuilt span by span in order.
  if (s.type === 'poly') {
    const pts: Pt[] = [];
    const bulges: number[] = [];
    for (const p of pieces) {
      if (p.k === 'seg') {
        if (!pts.length) pts.push(toPlace(p.a));
        pts.push(toPlace(p.b));
        bulges.push(0);
      } else {
        const dm = domain(p)!;
        const part = curveToBulges(t => toPlace(at(p, t)), dm[0], dm[1], tol, 2, Math.max(2, maxParts - pts.length));
        if (part.simplified) simplified = true;
        if (!pts.length) pts.push(part.pts[0]);
        pts.push(...part.pts.slice(1));
        bulges.push(...part.bulges);
      }
    }
    if (s.closed && pts.length > 2 && dist(pts[0], pts[pts.length - 1]) < 1e-9) pts.pop();
    else bulges.push(0);
    return { shapes: [{ type: 'poly', pts, bulges, closed: s.closed }], approximated: true, simplified };
  }
  if (closed && out.pts.length > 2 && dist(out.pts[0], out.pts[out.pts.length - 1]) < 1e-9) out.pts.pop();
  else out.bulges.push(0);
  return { shapes: [{ type: 'poly', pts: out.pts, bulges: out.bulges, closed }], approximated: true, simplified };
}

