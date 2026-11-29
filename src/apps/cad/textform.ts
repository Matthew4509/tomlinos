// CAD Draft's one Text window, as plain values: what the window asks (the words, their height, what they sit on, where
// they are placed from, upside down or not, outside or inside a circle, and a bend), the text each answer makes, and
// the answers that would make a text there already (so Change text opens the same window filled in).
import { lineWidth, type Align } from './font.ts';
import { P, TAU, angleOf, mid, normAngle, polar, rotatePt, sub, type Piece, type Pt } from './geom.ts';
import { arcInside, readable, type TextShape } from './notes.ts';
import { asBox, boxToWorld, fitHeight, isFlat, naturalBox, withWords, type Warp } from './textbox.ts';

/** What the words sit on: a point, a line (they take its slope), a circle or arc (they go round it), or a box they fill. */
export type TextOn = 'point' | 'line' | 'circle' | 'box';

export const TEXT_ON_NAMES: Record<TextOn, string> = { point: 'A point', line: 'A line', circle: 'A circle or arc', box: 'A box you drag' };

/** The three places to position from, as each kind of text words them (left, middle, right). */
export const POSITION_NAMES: Record<TextOn, [string, string, string]> = {
  point: ['Left end at the point', 'Middle at the point', 'Right end at the point'],
  line: ['Left end of the line', 'Middle of the line', 'Right end of the line'],
  circle: ['Starts at the point', 'Middle at the point', 'Ends at the point'],
  box: ['Lines to the left', 'Lines in the middle', 'Lines to the right'],
};

export interface TextForm {
  text: string;
  /** The height of the capitals (a box gives its own). */
  h: number;
  on: TextOn;
  /** Position from: the left end, the middle or the right end. */
  align: Align;
  /** The turn of a text on a point (radians, anticlockwise), before upside down. */
  angle: number;
  upside: boolean;
  /** On a circle: the letters stand inside it. */
  inside: boolean;
  /** The bend; none when left out. */
  warp?: Warp;
}

const swap = (a: Align): Align => (a === 'left' ? 'right' : a === 'right' ? 'left' : 'centre');
const bent = (w: Warp | undefined): Warp | undefined => (w && !isFlat(w) ? w : undefined);
const oneLine = (text: string) => text.replace(/\n/g, ' ');

/** A text on a point: turned as asked; upside down it turns half a turn more and is placed from its other end. */
function straight(f: TextForm, p: Pt, angle: number): TextShape {
  const plain: TextShape = { type: 'text', p, text: f.text, h: f.h, angle: normAngle(f.upside ? angle + Math.PI : angle), align: f.upside ? swap(f.align) : f.align };
  const warp = bent(f.warp);
  if (!warp) return plain;
  // Bent words are a box round the letters where they stand.
  const boxed = asBox(plain);
  return { ...boxed, box: { ...boxed.box!, warp } };
}

/** The text the answers make at a point. */
export const textAtPoint = (f: TextForm, p: Pt): TextShape => straight(f, p, f.angle);

/** The text the answers make on a line from a to b: along it (never back to front), from its left end, middle or right end. */
export function textOnLine(f: TextForm, a: Pt, b: Pt): TextShape {
  const along = angleOf(sub(b, a));
  const angle = readable(along);
  const turned = Math.abs(normAngle(angle - along)) > 1e-6;
  const [left, right] = turned ? [b, a] : [a, b];
  return straight(f, f.align === 'left' ? left : f.align === 'right' ? right : mid(a, b), angle);
}

/** The text the answers make round a circle (centre c, radius r), placed from the point of the circle towards `at`. */
export function textOnCircle(f: TextForm, c: Pt, r: number, at: Pt): TextShape {
  const warp = bent(f.warp);
  return {
    type: 'text', p: polar(c, r, angleOf(sub(at, c))), text: oneLine(f.text), h: f.h, angle: 0, align: f.align,
    arc: { c, r, cw: !f.upside, side: f.inside ? 'in' : 'out', ...(warp ? { warp } : {}) },
  };
}

/**
 * Where on a round piece the text is placed from without a click: an open arc gives its start, middle or end in the
 * way the words read (clockwise the right way up, anticlockwise upside down); a whole circle gives none (it is clicked).
 */
export function arcAnchor(f: TextForm, piece: Extract<Piece, { k: 'arc' }>): Pt | null {
  if (piece.a1 - piece.a0 >= TAU - 1e-9) return null;
  const [start, end] = f.upside ? [piece.a0, piece.a1] : [piece.a1, piece.a0];
  return polar(piece.c, piece.r, f.align === 'left' ? start : f.align === 'right' ? end : (piece.a0 + piece.a1) / 2);
}

/** The text the answers make in a box w across and h up from its bottom-left corner. */
export function textInBox(f: TextForm, corner: Pt, w: number, h: number): TextShape {
  const warp = bent(f.warp);
  const t: TextShape = { type: 'text', p: corner, text: f.text, h: fitHeight(f.text, f.align, h), angle: 0, align: f.align, box: { w, h, ...(warp ? { warp } : {}) } };
  return f.upside ? turnedOver(t) : t;
}

/** A text box turned half a turn about its middle. */
function turnedOver(t: TextShape): TextShape {
  const b = t.box!;
  const c = boxToWorld(t, P(b.w / 2, b.h / 2));
  return { ...t, angle: normAngle(t.angle + Math.PI), p: rotatePt(t.p, c, Math.PI) };
}

const isUpside = (angle: number) => Math.abs(normAngle(readable(angle) - normAngle(angle))) > 1e-6;

/** The answers that would make this text (what Change text shows). */
export function formOf(t: TextShape): TextForm {
  if (t.arc) return { text: t.text, h: t.h, on: 'circle', align: t.align, angle: 0, upside: !t.arc.cw, inside: arcInside(t.arc), warp: bent(t.arc.warp) };
  const upside = isUpside(t.angle);
  if (t.box) return { text: t.text, h: t.h, on: 'box', align: t.align, angle: readable(t.angle), upside, inside: false, warp: t.box.warp && !isFlat(t.box.warp) ? t.box.warp : undefined };
  return { text: t.text, h: t.h, on: 'point', align: upside ? swap(t.align) : t.align, angle: readable(t.angle), upside, inside: false };
}

/** The text with new answers, staying where it is (its point, its circle or its box). */
export function withForm(t: TextShape, f: TextForm): TextShape {
  if (t.arc) return textOnCircle(f, t.arc.c, t.arc.r, t.p);
  if (t.box) {
    const warp = bent(f.warp);
    const { warp: _old, ...box } = t.box;
    const next = withWords({ ...t, box: warp ? { ...box, warp } : box }, f.text, f.align);
    return f.upside !== isUpside(t.angle) ? turnedOver(next) : next;
  }
  return textAtPoint(f, t.p);
}

/**
 * What the window's preview draws: the text the answers make, on a point at 0,0, on a circle round 0,0 (of radius r
 * when the text is on one already), or in a box of the words' own proportions; with the line, circle or box it sits
 * on and the point it is placed from.
 */
export function previewOf(f: TextForm, r?: number): { shape: TextShape; guides: Pt[][]; anchor: Pt | null } {
  const text = f.text.trim() ? f.text : 'Text';
  const g: TextForm = { ...f, text, h: f.h > 0 ? f.h : 1 };
  if (g.on === 'circle') {
    const width = lineWidth(oneLine(text), g.h);
    const rr = r && r > 0 ? r : Math.max(4 * g.h, width / 2.2);
    // Shown where it reads the right way up: over the top, or (upside down) under the bottom.
    const at = P(0, g.upside ? -rr : rr);
    const ring: Pt[] = [];
    for (let i = 0; i <= 72; i++) ring.push(polar(P(0, 0), rr, (i / 72) * TAU));
    return { shape: textOnCircle(g, P(0, 0), rr, at), guides: [ring], anchor: at };
  }
  if (g.on === 'box') {
    const nb = naturalBox(text, g.align);
    const w = (nb.x1 - nb.x0) * g.h;
    const hgt = (nb.y1 - nb.y0) * g.h;
    return { shape: textInBox({ ...g, upside: false }, P(0, 0), w, hgt), guides: [[P(0, 0), P(w, 0), P(w, hgt), P(0, hgt), P(0, 0)]], anchor: null };
  }
  const width = Math.max(...text.split('\n').map(l => lineWidth(l, g.h)), g.h);
  if (g.on === 'line') {
    const a = P(-width * 0.75, 0);
    const b = P(width * 0.75, 0);
    const shape = textOnLine(g, a, b);
    return { shape, guides: [[a, b]], anchor: g.align === 'left' ? a : g.align === 'right' ? b : P(0, 0) };
  }
  const reach = polar(P(0, 0), width * 1.1, g.angle);
  const back = polar(P(0, 0), -width * 1.1, g.angle);
  return { shape: textAtPoint(g, P(0, 0)), guides: [[back, reach]], anchor: P(0, 0) };
}
