// CAD Draft's clipboard: Edit > Cut and Copy keep the chosen items (with their layers, own colours and line types,
// and every size) for Edit > Paste, in this drawing or another CAD Draft window. It is the program's own, shared by
// its windows on this desktop: nothing goes on the computer's clipboard (another program could not read it).
import { boxOfShapes, moveShape, toUnits } from './edit.ts';
import { P, type Box, type Pt } from './geom.ts';
import type { Drawing, Ent, Layer, Shape, Units } from './model.ts';
import { unitFactor } from './parts.ts';

export interface Clip {
  units: Units;
  /** The layers the items are on, as they look in the drawing they came from. */
  layers: Layer[];
  /** The items as they are, without their ids (each with its layer, and its own colour and line type if it has them). */
  items: Array<Shape & { layer: string }>;
  box: Box;
  /** The drawing it was copied from (for the message). */
  from: string;
}

let held: Clip | null = null;

/** What the clipboard holds now, or null. */
export const clipNow = (): Clip | null => held;

/** Keeps a copy of the items (ids left out, layers as they look now) on the clipboard; null when there is nothing to keep. */
export function copyToClip(d: Drawing, ents: Ent[], from: string): Clip | null {
  if (!ents.length) return null;
  const items = ents.map(({ id: _id, ...rest }) => structuredClone(rest) as Shape & { layer: string });
  const box = boxOfShapes(items) ?? { x0: 0, y0: 0, x1: 0, y1: 0 };
  const names = new Set(items.map(i => i.layer));
  held = { units: d.units, layers: d.layers.filter(l => names.has(l.name)).map(l => ({ ...l })), items, box, from };
  return held;
}

/** Empties the clipboard (for tests). */
export function clearClip(): void {
  held = null;
}

/** The point Paste places by: the bottom-left corner of the box round what was copied, in the drawing's units. */
export function clipBase(c: Clip, units: Units): Pt {
  const k = unitFactor(c.units, units);
  return P(c.box.x0 * k, c.box.y0 * k);
}

/**
 * The clipboard's items for a drawing in `units`, moved by `by` (in those units): sized to the drawing's units when they
 * differ, each on its own layer, with its own colour and line type.
 */
export function clipItems(c: Clip, units: Units, by: Pt): Array<{ shape: Shape; layer: string }> {
  const k = unitFactor(c.units, units);
  return c.items.map(({ layer, ...s }) => {
    const sized = k === 1 ? (s as Shape) : toUnits(s as Shape, k);
    return { shape: moveShape(sized, by), layer };
  });
}

/** The clipboard's layers a drawing does not have yet (made when pasting, looking as they did where they came from). */
export function missingLayers(c: Clip, d: Drawing): Layer[] {
  const have = new Set(d.layers.map(l => l.name));
  return c.layers.filter(l => !have.has(l.name)).map(l => ({ ...l, on: true, locked: false }));
}
