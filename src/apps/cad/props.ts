// Edit > Properties: the numbers of one chosen item, to change by typing (a line's ends and length, a circle's centre
// and radius, an arc's angles, a text's words and height, a hatch's pattern, angle and scale), and for one or many
// items their layer, colour and line type. What is worked out here is plain (fields in, a shape or a problem out);
// the box itself is built in propertiesBox, and cad.ts makes the change as one step of undo.
import { h } from '../../core/dom.ts';
import { P, add, dist, mul, normAngle, sub, unit, type Pt } from './geom.ts';
import { HATCH_PATTERNS, baseSpace, lineAngle, type HatchPattern } from './hatch.ts';
import { parseNumber } from './input.ts';
import { COLOUR_NAMES, LINE_TYPES, TYPE_NAMES, colourName, fmt, type Ent, type Layer, type LineType, type Shape, type Units } from './model.ts';

/** One box in the Properties window: what it is called, what it starts with, and how it is typed in. */
export interface PropField {
  key: string;
  label: string;
  value: string;
  kind: 'number' | 'words' | 'pattern';
  /** A number's own value (the box shows it rounded): kept as it is when the box is left as it was. */
  exact?: number;
}

const deg = (a: number) => fmt((a * 180) / Math.PI, 'mm');

/** The numbers (and words) of an item that Properties can change; none for an item it changes only the look of. */
export function propFields(e: Shape, u: Units): PropField[] {
  const unitWord = u === 'mm' ? 'mm' : 'in';
  const n = (key: string, label: string, v: number): PropField => ({ key, label, value: fmt(v, u), kind: 'number', exact: v });
  const a = (key: string, label: string, v: number): PropField => ({ key, label, value: deg(v), kind: 'number', exact: (v * 180) / Math.PI });
  switch (e.type) {
    case 'line':
      return [n('ax', 'Start X', e.a.x), n('ay', 'Start Y', e.a.y), n('bx', 'End X', e.b.x), n('by', 'End Y', e.b.y), n('len', `Length (${unitWord}; the start stays)`, dist(e.a, e.b))];
    case 'circle':
      return [n('cx', 'Centre X', e.c.x), n('cy', 'Centre Y', e.c.y), n('r', `Radius (${unitWord})`, e.r)];
    case 'arc':
      return [n('cx', 'Centre X', e.c.x), n('cy', 'Centre Y', e.c.y), n('r', `Radius (${unitWord})`, e.r), a('a0', 'Start angle (degrees)', normAngle(e.a0)), a('a1', 'End angle (degrees, anticlockwise from the start)', normAngle(e.a1))];
    case 'ellipse':
      return [n('cx', 'Centre X', e.c.x), n('cy', 'Centre Y', e.c.y)];
    case 'point':
      return [n('px', 'X', e.p.x), n('py', 'Y', e.p.y)];
    case 'text':
      return [
        { key: 'words', label: 'Words', value: e.text, kind: 'words' },
        // A text filling a box takes its height from the box (its handles size it).
        ...(e.box && !e.arc ? [] : [n('h', `Height of the capitals (${unitWord})`, e.h)]),
      ];
    case 'hatch':
      return [
        { key: 'pattern', label: 'Pattern', value: e.pattern, kind: 'pattern' },
        a('angle', 'Angle of the lines (degrees)', e.angle),
        { key: 'scale', label: `Scale (1: lines ${fmt(baseSpace(u), u)} ${unitWord} apart)`, value: fmt(e.space / baseSpace(u), 'mm'), kind: 'number' },
      ];
    default:
      return [];
  }
}

/**
 * The item with the boxes' answers put into it, or what is wrong with them. A box left as it was changes nothing
 * (a line's length is put in only when it was changed, keeping the start and the direction).
 */
export function applyProps(e: Shape, u: Units, values: Record<string, string>): Shape | string {
  const fields = new Map(propFields(e, u).map(f => [f.key, f]));
  const start = new Map([...fields].map(([k, f]) => [k, f.value]));
  const changed = (k: string) => values[k] !== undefined && values[k].trim() !== start.get(k);
  const read = (k: string, what: string): number | string => {
    // A box left as it was keeps the item's own number, not the rounded one it shows.
    const exact = fields.get(k)?.exact;
    if (!changed(k) && exact !== undefined) return exact;
    const v = parseNumber(values[k] ?? start.get(k) ?? '');
    return v === null || !Number.isFinite(v) ? `${what}: type a number.` : v;
  };
  const pt = (kx: string, ky: string, what: string): Pt | string => {
    const x = read(kx, `${what} X`);
    const y = read(ky, `${what} Y`);
    if (typeof x === 'string') return x;
    if (typeof y === 'string') return y;
    return P(x, y);
  };
  switch (e.type) {
    case 'line': {
      const a = pt('ax', 'ay', 'Start');
      if (typeof a === 'string') return a;
      let b = pt('bx', 'by', 'End');
      if (typeof b === 'string') return b;
      if (changed('len')) {
        const l = read('len', 'Length');
        if (typeof l === 'string') return l;
        if (!(l > 0)) return 'The length must be above 0.';
        if (dist(a, b) < 1e-12) return 'The start and end are the same point, so the line has no direction to lengthen along.';
        b = add(a, mul(unit(sub(b, a)), l));
      }
      if (dist(a, b) < 1e-12) return 'The start and end are the same point: a line needs two.';
      return { ...e, a, b };
    }
    case 'circle':
    case 'arc': {
      const c = pt('cx', 'cy', 'Centre');
      if (typeof c === 'string') return c;
      const r = read('r', 'Radius');
      if (typeof r === 'string') return r;
      if (!(r > 0)) return 'The radius must be above 0.';
      if (e.type === 'circle') return { ...e, c, r };
      const a0 = changed('a0') ? read('a0', 'Start angle') : null;
      const a1 = changed('a1') ? read('a1', 'End angle') : null;
      if (typeof a0 === 'string') return a0;
      if (typeof a1 === 'string') return a1;
      const s = a0 === null ? e.a0 : (a0 * Math.PI) / 180;
      const end = a1 === null ? e.a1 : (a1 * Math.PI) / 180;
      const from = normAngle(s);
      let span = a0 === null && a1 === null ? e.a1 - e.a0 : normAngle(end - s);
      if (span < 1e-9) return 'The start and end angles are the same: an arc needs two (a whole circle is drawn with Circle).';
      if (span > Math.PI * 2) span = Math.PI * 2;
      return { ...e, c, r, a0: from, a1: from + span };
    }
    case 'ellipse': {
      const c = pt('cx', 'cy', 'Centre');
      return typeof c === 'string' ? c : { ...e, c };
    }
    case 'point': {
      const p = pt('px', 'py', 'The point');
      return typeof p === 'string' ? p : { ...e, p };
    }
    case 'text': {
      const words = (values.words ?? e.text).replace(/\r/g, '').replace(/\s+$/, '');
      if (!words.trim()) return 'Type some words.';
      if (words.length > 10_000) return 'At most 10,000 letters.';
      let hv = e.h;
      if (!(e.box && !e.arc)) {
        const v = read('h', 'Height');
        if (typeof v === 'string') return v;
        if (!(v > 0)) return 'The height must be above 0.';
        hv = changed('h') ? v : e.h;
      }
      return { ...e, text: e.arc ? words.replace(/\n/g, ' ') : words, h: hv };
    }
    case 'hatch': {
      const pattern = (values.pattern ?? e.pattern) as HatchPattern;
      if (!Object.hasOwn(HATCH_PATTERNS, pattern)) return 'Choose a pattern.';
      const angle = changed('angle') ? read('angle', 'Angle') : null;
      if (typeof angle === 'string') return angle;
      const scale = changed('scale') ? read('scale', 'Scale') : null;
      if (typeof scale === 'string') return scale;
      if (scale !== null && !(scale > 0)) return 'The scale must be above 0.';
      return { ...e, pattern, angle: angle === null ? e.angle : lineAngle((angle * Math.PI) / 180), space: scale === null ? e.space : scale * baseSpace(u) };
    }
    default:
      return e;
  }
}

/** What the Properties window answers: the item's new shape (one item), and the layer, colour and line type to give. */
export interface PropsAnswer {
  shape?: Shape;
  /** Undefined: as they are. */
  layer?: string;
  /** Null: the layer's colour; undefined: as they are. */
  colour?: string | null;
  lineType?: LineType | null;
}

/** "As they are" in a list for several items that differ. */
const SAME = '*';

/** The Properties window's rows and the reading of its answer (the window itself is the CAD window's form). */
export function propertiesBox(ents: Ent[], layers: Layer[], u: Units, withLayers: boolean): { title: string; rows: HTMLElement[]; read: () => PropsAnswer | string } {
  const one = ents.length === 1 ? ents[0] : null;
  const fields = one ? propFields(one, u) : [];
  const inputs = new Map<string, HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>();
  const rows: HTMLElement[] = [];
  if (one) rows.push(h('p', { class: 'dialog-detail' }, withLayers ? `${TYPE_NAMES[one.type]} on layer ${one.layer}.` : `${TYPE_NAMES[one.type]}.`));
  else rows.push(h('p', { class: 'dialog-detail' }, `${ents.length} items chosen: their ${withLayers ? 'layer, ' : ''}colour and line type can be changed together. A list left at “As they are” changes nothing.`));
  for (const f of fields) {
    let input: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
    if (f.kind === 'words') {
      input = h('textarea', { class: 'field cad-words', rows: '3', 'aria-label': f.label, spellcheck: 'false' });
      input.value = f.value;
    } else if (f.kind === 'pattern') {
      input = h('select', { class: 'field', 'aria-label': f.label }, ...(Object.keys(HATCH_PATTERNS) as HatchPattern[]).map(k => h('option', { value: k }, HATCH_PATTERNS[k])));
      input.value = f.value;
    } else input = h('input', { type: 'text', inputmode: 'decimal', class: 'field cad-num', value: f.value, 'aria-label': f.label });
    inputs.set(f.key, input);
    rows.push(h('label', { class: f.kind === 'words' ? 'cad-row cad-row-top' : 'cad-row' }, h('span', {}, f.label), input));
  }
  const same = <T,>(get: (e: Ent) => T): T | typeof SAME => (ents.every(e => get(e) === get(ents[0])) ? get(ents[0]) : SAME);
  const layerNow = same(e => e.layer);
  const colourNow = same(e => e.colour ?? '');
  const typeNow = same(e => e.lineType ?? '');
  const sameOption = (shown: boolean) => (shown ? [h('option', { value: SAME }, 'As they are')] : []);
  const layerSel = h('select', { class: 'field', 'aria-label': 'Layer' }, ...sameOption(layerNow === SAME), ...layers.map(l => h('option', { value: l.name }, `${l.name} (${colourName(l.colour)})`)));
  layerSel.value = layerNow;
  const layerLook = (name: string) => layers.find(l => l.name === name);
  const colourSel = h('select', { class: 'field', 'aria-label': 'Colour' });
  const typeSel = h('select', { class: 'field', 'aria-label': 'Line type' });
  /** The first entry of each list names the layer's own colour and line type (of the layer chosen above, for one item or one layer). */
  const fill = () => {
    const l = layerSel.value === SAME ? null : layerLook(layerSel.value);
    const keepC = colourSel.value || colourNow;
    const keepT = typeSel.value || typeNow;
    colourSel.replaceChildren(...sameOption(colourNow === SAME), h('option', { value: '' }, l ? `The layer's (${colourName(l.colour)})` : 'Each one’s layer’s'),
      ...Object.entries(COLOUR_NAMES).map(([hex, name]) => h('option', { value: hex }, name)));
    typeSel.replaceChildren(...sameOption(typeNow === SAME), h('option', { value: '' }, l ? `The layer's (${LINE_TYPES[l.lineType]})` : 'Each one’s layer’s'),
      ...(Object.keys(LINE_TYPES) as LineType[]).map(t => h('option', { value: t }, LINE_TYPES[t])));
    colourSel.value = keepC;
    // An own colour not in the list (from a newer drawing) is offered under its code.
    if (colourSel.value !== keepC) {
      colourSel.append(h('option', { value: keepC }, colourName(keepC)));
      colourSel.value = keepC;
    }
    typeSel.value = keepT;
  };
  colourSel.value = colourNow;
  typeSel.value = typeNow;
  fill();
  layerSel.addEventListener('change', fill);
  if (withLayers) rows.push(h('label', { class: 'cad-row' }, h('span', {}, 'Layer'), layerSel));
  rows.push(h('label', { class: 'cad-row' }, h('span', {}, 'Colour'), colourSel), h('label', { class: 'cad-row' }, h('span', {}, 'Line type'), typeSel));
  const title = one ? `Properties: ${TYPE_NAMES[one.type]}` : `Properties: ${ents.length} items`;
  const read = (): PropsAnswer | string => {
    const out: PropsAnswer = {};
    if (one && fields.length) {
      const values: Record<string, string> = {};
      for (const [k, input] of inputs) values[k] = input.value;
      const shape = applyProps(one, u, values);
      if (typeof shape === 'string') return shape;
      out.shape = shape;
    }
    if (withLayers && layerSel.value !== SAME) out.layer = layerSel.value;
    if (colourSel.value !== SAME) out.colour = colourSel.value || null;
    if (typeSel.value !== SAME) out.lineType = (typeSel.value || null) as LineType | null;
    return out;
  };
  return { title, rows, read };
}

/** An item with the window's answer put into it (its id kept). */
export function withProps(e: Ent, a: PropsAnswer): Ent {
  const base = (a.shape ?? e) as Shape & { id?: number; layer?: string; colour?: string; lineType?: LineType };
  const { id: _i, layer: _l, colour: _c, lineType: _t, ...shape } = base;
  const out = { ...shape, id: e.id, layer: a.layer ?? e.layer } as Ent;
  const c = a.colour === undefined ? e.colour : a.colour;
  const t = a.lineType === undefined ? e.lineType : a.lineType;
  if (c) out.colour = c;
  if (t) out.lineType = t;
  return out;
}

/** Whether the answer changes anything about the item. */
export const propsChange = (e: Ent, a: PropsAnswer): boolean => JSON.stringify(withProps(e, a)) !== JSON.stringify(e);
