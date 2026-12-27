// draw_shape's shapes, read from the words a small model writes: one shape a line, its kind, its numbers, then its
// colours ("rect 0 0 100 60 fill=skyblue", "circle 80 20 10 yellow outline=black"). Every number is a percent of the
// picture from its top left (0 0 top left, 100 100 bottom right), so the model needs neither the picture's size nor
// any sums, and the same words draw the same scene on any picture; a number past 100 is taken for a pixel slip and
// said so plainly. Small slips are let off: commas, % signs, "fill = red", "fill: red", a colour of two words ("sky
// blue"), the usual other names for a kind (rectangle, square, oval, poly), keys for the numbers (x= y= w= h= r=),
// and the shapes given as JSON instead. Anything else is refused with words that say how to write it, so the one retry
// can mend it.
import { readColour, colourName } from './colours.ts';
import type { ShapeSpec } from './surfaces.ts';

/** The most shapes one draw_shape call draws (one card, one Undo step). */
export const MOST_SHAPES = 60;

/** How to write shapes: given back with every refusal, and after new_canvas, so the model learns it when it needs it. */
export const SHAPES_HELP = 'Shapes go one a line: rect x1 y1 x2 y2, ellipse x1 y1 x2 y2, circle x y r, line x1 y1 x2 y2, arrow x1 y1 x2 y2, curve x1 y1 x2 y2 bend (bend above 0 sags down like a smile, below 0 bows up), triangle x1 y1 x2 y2 x3 y3, polygon x1 y1 x2 y2 x3 y3 ..., star x y r; then fill=COLOUR outline=COLOUR width=PIXELS. Numbers are percent of the picture: 0 0 is the top left, 100 100 the bottom right. Later lines are drawn over earlier ones. Like: "rect 0 0 100 60 fill=skyblue" then "circle 80 20 10 fill=yellow".';

type Kind = ShapeSpec['kind'];
const KINDS: Record<string, Kind | 'triangle'> = {
  rect: 'rect', rectangle: 'rect', box: 'rect', square: 'rect',
  ellipse: 'ellipse', oval: 'ellipse',
  circle: 'circle', dot: 'circle', disc: 'circle', disk: 'circle',
  line: 'line', arrow: 'arrow',
  curve: 'curve', arc: 'curve',
  triangle: 'triangle', polygon: 'polygon', poly: 'polygon',
  star: 'star',
};
const FILL_KEYS = new Set(['fill', 'colour', 'color', 'fillcolour', 'fillcolor', 'background', 'inside']);
const OUTLINE_KEYS = new Set(['outline', 'stroke', 'border', 'edge', 'outlinecolour', 'outlinecolor', 'strokecolour', 'strokecolor', 'linecolour', 'linecolor']);
const WIDTH_KEYS = new Set(['width', 'thickness', 'linewidth', 'strokewidth', 'borderwidth', 'outlinewidth', 'pen', 'size', 'lw']);
const NUMBER_KEYS = new Set(['x', 'y', 'x1', 'y1', 'x2', 'y2', 'x3', 'y3', 'x4', 'y4', 'x5', 'y5', 'x6', 'y6', 'cx', 'cy', 'r', 'radius', 'w', 'h', 'height', 'tips', 'points', 'bend']);
const KIND_KEYS = new Set(['kind', 'type', 'shape']);

const NUMBER = /^[+-]?(\d+(\.\d*)?|\.\d+)%?$/;
const plain = (s: string) => s.slice(0, 60);
const keyOf = (k: string) => k.toLowerCase().replace(/[\s_-]+/g, '');

/** The shapes as lines of words, from JSON when the model wrote JSON (a list of objects, or { shapes: [...] }). */
function asLines(raw: string): string[] {
  const text = raw.replace(/\\n/g, '\n').trim();
  if (/^[[{]/.test(text)) {
    try {
      let v: unknown = JSON.parse(text);
      if (v && typeof v === 'object' && !Array.isArray(v) && Array.isArray((v as { shapes?: unknown }).shapes)) v = (v as { shapes: unknown[] }).shapes;
      const list = Array.isArray(v) ? v : [v];
      return list.map(o => {
        if (typeof o === 'string') return o;
        if (!o || typeof o !== 'object') return String(o);
        const e = Object.entries(o as Record<string, unknown>);
        const kind = e.find(([k]) => KIND_KEYS.has(keyOf(k)))?.[1];
        const rest = e.filter(([k]) => !KIND_KEYS.has(keyOf(k))).map(([k, val]) => (Array.isArray(val) ? val.flat().join(' ') : `${k}=${val}`));
        return [String(kind ?? ''), ...rest].join(' ');
      });
    } catch {
      // Not JSON after all: read as words.
    }
  }
  return text.split(/\r?\n|;|\|/).map(l => l.trim()).filter(Boolean);
}

/** One line read: the shape, or why not (in words that quote the line). */
function readLine(line: string): ShapeSpec | string {
  const quoted = `"${plain(line)}"`;
  const words = line.replace(/\s*[=:]\s*/g, '=').replace(/[(),[\]{}]/g, ' ').split(/\s+/).filter(Boolean);
  const first = (words.shift() ?? '').toLowerCase();
  const kind = KINDS[first] ?? KINDS[first.replace(/s$/, '')] ?? KINDS[first.replace(/es$/, '')];
  if (!kind) return `${quoted}: "${plain(first)}" is not a kind of shape. ${SHAPES_HELP}`;
  const norm = words.join(' ');
  const nums: number[] = [];
  const named: Record<string, number> = {};
  let fill: string | null | undefined;
  let outline: string | null | undefined;
  let width: number | undefined;
  const bare: Array<string | null> = [];
  /** A colour from this word, or this word and the next (taken when they make one). */
  const colourAt = (i: number, value: string): { hex: string | 'none'; used: number } | null => {
    const next = words[i + 1];
    if (next && !next.includes('=') && !NUMBER.test(next)) {
      const two = readColour(`${value} ${next}`);
      if (two) return { hex: two, used: 2 };
    }
    const one = readColour(value);
    return one ? { hex: one, used: 1 } : null;
  };
  for (let i = 0; i < words.length; i++) {
    let w = words[i];
    // "fill red", "outline black": a colour key and its colour without the =.
    if (!w.includes('=') && (FILL_KEYS.has(keyOf(w)) || OUTLINE_KEYS.has(keyOf(w))) && words[i + 1] && !NUMBER.test(words[i + 1])) w = `${w}=${words[++i]}`;
    const eq = w.indexOf('=');
    if (eq > 0) {
      const key = keyOf(w.slice(0, eq));
      const value = w.slice(eq + 1);
      if (FILL_KEYS.has(key) || OUTLINE_KEYS.has(key)) {
        const c = colourAt(i, value);
        if (!c) return `${quoted}: "${plain(value)}" is not a colour I know. Use a plain name like red, sky blue or dark green, or hex like #87ceeb.`;
        i += c.used - 1;
        if (FILL_KEYS.has(key)) fill = c.hex === 'none' ? null : c.hex;
        else outline = c.hex === 'none' ? null : c.hex;
      } else if (WIDTH_KEYS.has(key) && !(key === 'width' && /(^|\s)(h|height)=/i.test(norm) && (kind === 'rect' || kind === 'ellipse'))) {
        const n = Number(value.replace(/px$/i, ''));
        if (!Number.isFinite(n) || n < 1 || n > 200) return `${quoted}: the width is in pixels, from 1 to 200.`;
        width = n;
      } else if (NUMBER_KEYS.has(key) || key === 'width') {
        if (!NUMBER.test(value)) return `${quoted}: ${key} must be a number.`;
        named[key === 'width' ? 'w' : key === 'height' ? 'h' : key === 'radius' ? 'r' : key === 'points' ? 'tips' : key] = Number(value.replace(/%$/, ''));
      }
      // Any other key ("name=sun") is left out.
      continue;
    }
    if (NUMBER.test(w)) {
      nums.push(Number(w.replace(/%$/, '')));
      continue;
    }
    if (/^\d+(\.\d+)?px$/i.test(w)) return `${quoted}: places are percent of the picture (0 to 100), not pixels. ${SHAPES_HELP}`;
    const c = colourAt(i, w);
    if (c) {
      bare.push(c.hex === 'none' ? null : c.hex);
      i += c.used - 1;
      continue;
    }
    // Words like "filled", "solid", "at", "with": left out.
  }
  // Bare colours: the first is the fill (a line's colour), the second the outline.
  if (bare.length && fill === undefined) fill = bare.shift()!;
  if (bare.length && outline === undefined) outline = bare.shift()!;

  // The numbers, by place or by key.
  const k = named;
  const pick = (...keys: string[]) => keys.map(key => k[key]);
  let points: number[] = [];
  let r: number | undefined;
  let tips: number | undefined;
  let shape: Kind = kind === 'triangle' ? 'polygon' : kind;
  const need = (what: string) => `${quoted}: a ${kind === 'triangle' ? 'triangle' : KIND_WORDS[kind]} needs ${what}. ${SHAPES_HELP}`;
  if (kind === 'rect' || kind === 'ellipse' || kind === 'line' || kind === 'arrow' || kind === 'curve') {
    if (nums.length >= 4) points = nums.slice(0, 4);
    else if ([k.x1, k.y1, k.x2, k.y2].every(v => v !== undefined)) points = pick('x1', 'y1', 'x2', 'y2');
    else if ([k.x ?? k.cx, k.y ?? k.cy, k.w, k.h].every(v => v !== undefined) && (kind === 'rect' || kind === 'ellipse')) {
      const x = k.x ?? k.cx, y = k.y ?? k.cy;
      points = [x, y, x + k.w, y + k.h];
    } else if (kind === 'ellipse' && (nums.length === 3 || (k.r !== undefined && (k.x ?? k.cx) !== undefined))) {
      // An ellipse given as a circle (x y r).
      shape = 'circle';
      [points, r] = nums.length === 3 ? [nums.slice(0, 2), nums[2]] : [[k.x ?? k.cx, k.y ?? k.cy], k.r];
    } else return need('x1 y1 x2 y2 (four numbers)');
    if (kind === 'curve') points.push(nums.length >= 5 ? nums[4] : k.bend ?? 15);
  } else if (kind === 'circle' || kind === 'star') {
    if (nums.length >= 4 && kind === 'circle') {
      // A circle given as a box (x1 y1 x2 y2): drawn as an ellipse in it.
      shape = 'ellipse';
      points = nums.slice(0, 4);
    } else if (nums.length >= 3) {
      points = nums.slice(0, 2);
      r = nums[2];
      if (kind === 'star') tips = nums[3] ?? k.tips;
    } else if ((k.x ?? k.cx) !== undefined && (k.y ?? k.cy) !== undefined && k.r !== undefined) {
      points = [k.x ?? k.cx, k.y ?? k.cy];
      r = k.r;
      if (kind === 'star') tips = k.tips;
    } else return need('x y r (its middle and radius)');
  } else {
    const fromKeys: number[] = [];
    for (let n = 1; k[`x${n}`] !== undefined && k[`y${n}`] !== undefined; n++) fromKeys.push(k[`x${n}`], k[`y${n}`]);
    points = nums.length >= 6 ? nums : fromKeys;
    if (kind === 'triangle') {
      if (points.length < 6) return need('x1 y1 x2 y2 x3 y3 (its three corners)');
      points = points.slice(0, 6);
    } else {
      if (points.length < 6) return need('three corners or more: x1 y1 x2 y2 x3 y3 ...');
      if (points.length % 2) return `${quoted}: a polygon's numbers go in pairs (x y of each corner).`;
      if (points.length > 64) return `${quoted}: a polygon has at most 32 corners.`;
    }
  }

  // Every place inside the picture; a number past 100 is a pixel slip.
  const places = shape === 'curve' ? points.slice(0, 4) : points;
  const out = places.find(n => n < 0 || n > 100);
  if (out !== undefined) return `${quoted}: ${out} is ${out < 0 ? 'below 0' : 'past 100'}. Places are percent of the picture (0 to 100), not pixels: 0 0 is the top left, 100 100 the bottom right.`;
  if (r !== undefined && !(r > 0 && r <= 100)) return `${quoted}: the radius is a percent of the picture's shorter side, more than 0 and at most 100.`;
  if (tips !== undefined && !(Number.isInteger(tips) && tips >= 3 && tips <= 12)) return `${quoted}: a star has 3 to 12 points.`;
  if (shape === 'curve' && Math.abs(points[4]) > 100) return `${quoted}: a curve's bend is from -100 to 100.`;
  if ((shape === 'rect' || shape === 'ellipse') && (points[0] === points[2] || points[1] === points[3])) return `${quoted}: it has no size (x1 and x2, or y1 and y2, are the same).`;
  if ((shape === 'line' || shape === 'arrow' || shape === 'curve') && points[0] === points[2] && points[1] === points[3]) return `${quoted}: it starts and ends in the same place.`;

  const open = shape === 'line' || shape === 'arrow' || shape === 'curve';
  if (open) {
    outline = outline ?? fill ?? '#000000';
    fill = null;
  } else if (fill === undefined && outline === undefined) fill = '#000000';
  if (!open && !fill && !outline) return `${quoted}: with no fill and no outline it would not show.`;
  return {
    kind: shape, points, ...(r !== undefined ? { r } : {}), ...(shape === 'star' ? { tips: tips ?? 5 } : {}),
    fill: fill ?? null, outline: outline ?? null, width: width ?? null,
  };
}

/** The shapes of one draw_shape call, or why they cannot be drawn (words for the model). */
export function readShapes(raw: string): { shapes: ShapeSpec[] } | { error: string } {
  const lines = asLines(raw);
  if (!lines.length) return { error: `No shapes were given. ${SHAPES_HELP}` };
  if (lines.length > MOST_SHAPES) return { error: `That is ${lines.length} shapes; one call draws at most ${MOST_SHAPES}. Draw the rest in a second call.` };
  const shapes: ShapeSpec[] = [];
  for (const [i, line] of lines.entries()) {
    const got = readLine(line);
    if (typeof got === 'string') return { error: lines.length > 1 ? `Shape ${i + 1} of ${lines.length}, ${got}` : got };
    shapes.push(got);
  }
  return { shapes };
}

const KIND_WORDS: Record<Kind, string> = {
  rect: 'rectangle', ellipse: 'ellipse', circle: 'circle', line: 'line', arrow: 'arrow', curve: 'curve', polygon: 'polygon', star: 'star',
};

/** A shape for a card: "a sky blue circle", "a red rectangle with a black outline", "a black line". */
export function shapeWords(s: ShapeSpec): string {
  const kind = s.kind === 'polygon' && s.points.length === 6 ? 'triangle' : KIND_WORDS[s.kind];
  if (s.kind === 'line' || s.kind === 'arrow' || s.kind === 'curve') return `a ${colourName(s.outline!)} ${kind}`;
  if (!s.fill) return `a ${kind} outline in ${colourName(s.outline!)}`;
  const name = colourName(s.fill);
  return `${/^[aeiou]/.test(name) ? 'an' : 'a'} ${name} ${kind}${s.outline ? ` with a ${colourName(s.outline)} outline` : ''}`;
}

/** The shapes for a card, the first few named. */
export function shapesWords(shapes: ShapeSpec[], most = 6): string {
  const named = shapes.slice(0, most).map(shapeWords);
  const more = shapes.length - named.length;
  return `${named.join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
}
