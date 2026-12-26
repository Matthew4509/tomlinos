// Gap 7 of the competitor review, in CAD Draft: Stretch, the clipboard (Cut, Copy, Paste), Properties (an item's
// numbers, and a colour and line type of its own), and hatches and solid fills: found from a click inside an area,
// drawn, saved, and read and written as DXF (HATCH and SOLID), DWG (SOLID), SVG and PDF.
// Run: node --test test/gap7-cad.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { BitReader, BitWriter, V, cp1252Bytes } from '../src/apps/cad/dwg/bits.ts';
import { readShape, type DwgObject } from '../src/apps/cad/dwg/objects.ts';
import { readDwg } from '../src/apps/cad/dwg/read.ts';
import { writeDwg } from '../src/apps/cad/dwg/write.ts';
import { clearClip, clipBase, clipItems, clipNow, copyToClip, missingLayers } from '../src/apps/cad/clip.ts';
import { readDxf, writeDxf } from '../src/apps/cad/dxf.ts';
import { stretchShape } from '../src/apps/cad/edit.ts';
import { areaAt } from '../src/apps/cad/fill.ts';
import { P, dist, polar, type Pt } from '../src/apps/cad/geom.ts';
import { HELP, KEYS } from '../src/apps/cad/help.ts';
import { baseSpace, circleLoop, fillStrips, hatchArea, hatchLines, insideHatch, type HatchShape, type Loop } from '../src/apps/cad/hatch.ts';
import { describe, newDrawing, readTcad, rectangle, writeTcad, type Ent, type Shape } from '../src/apps/cad/model.ts';
import { DEFAULT_SETUP, drawCadPage, planPrint } from '../src/apps/cad/print.ts';
import { applyProps, propFields, propsChange, withProps } from '../src/apps/cad/props.ts';
import { writeSvg } from '../src/apps/cad/svg.ts';
import { COPY_TOOL, TOOLS, pasteTool, type ToolCtx } from '../src/apps/cad/tools.ts';
import type { Painter, TextLook } from '../src/core/paint.ts';

const close = (a: number, b: number, what: string, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol, `${what}: expected ${b}, got ${a}`);
const near = (a: Pt, b: Pt, what: string, tol = 1e-9) => assert.ok(dist(a, b) <= tol, `${what}: expected ${b.x},${b.y}, got ${a.x},${a.y}`);
const ent = (s: Shape, id: number, more: Partial<Ent> = {}): Ent => ({ ...s, id, layer: 'Geometry', ...more }) as Ent;
const square = (x0: number, y0: number, x1: number, y1: number): Loop => ({ pts: [P(x0, y0), P(x1, y0), P(x1, y1), P(x0, y1)], bulges: [0, 0, 0, 0] });
const hatchOf = (loops: Loop[], pattern: HatchShape['pattern'] = 'lines', angle = Math.PI / 4, space = 5): HatchShape => ({ type: 'hatch', loops, pattern, angle, space });

/** A stand-in for the window: what the tools change, add, choose and say. */
function stand(ents: Ent[]) {
  const said: string[] = [];
  const problems: string[] = [];
  const changes: Array<{ changed: Array<{ id: number; shape: Shape }>; added: Array<{ shape: Shape; layer: string }> }> = [];
  const added: Shape[] = [];
  let chosen: number[] = [];
  const ctx: ToolCtx = {
    units: () => 'mm', ents: () => ents, visible: () => ents, selection: () => ents.filter(e => chosen.includes(e.id)),
    select: ids => void (chosen = [...ids]),
    add: shapes => {
      added.push(...shapes);
      return shapes.map((_, i) => 100 + i);
    },
    change: (changed, more) => void changes.push({ changed, added: more }),
    say: t => void said.push(t), problem: t => void problems.push(t), fmt: v => String(v), list() {}, zoomTo() {},
    askPolar: async () => null, askText: async () => null, askTextForm: async () => null, askDim: async () => null,
    style: () => ({ textH: 5, dimH: 3.5, arrow: 3, dp: 1 }), noteLayer: () => 'Text', finished() {},
    photo: () => null, setPhoto() {}, straightenPhoto() {}, placePart() {}, savePart() {},
  };
  return { ctx, said, problems, changes, added, chosen: () => chosen };
}

// ---- 1. Stretch -----------------------------------------------------------------------------------------------------

test('stretch: ends and corners inside the box move, the rest stays', () => {
  const box = { x0: 90, y0: -10, x1: 110, y1: 60 };
  const by = P(20, 0);
  const line = stretchShape({ type: 'line', a: P(0, 0), b: P(100, 0) }, box, by)!;
  assert.ok(line.type === 'line');
  near(line.a, P(0, 0), 'the far end stays');
  near(line.b, P(120, 0), 'the end in the box moves');
  const rect = stretchShape(rectangle(P(0, 0), P(100, 50))!, box, by)!;
  assert.ok(rect.type === 'poly');
  assert.deepEqual(rect.pts.map(p => [p.x, p.y]), [[0, 0], [120, 0], [120, 50], [0, 50]], 'the right-hand corners move');
  assert.equal(stretchShape({ type: 'line', a: P(0, 0), b: P(50, 0) }, box, by), null, 'nothing inside: unchanged');
  assert.equal(stretchShape({ type: 'line', a: P(80, 20), b: P(120, 20) }, { x0: 90, y0: 0, x1: 110, y1: 40 }, by), null, 'crossing the box with both ends outside: unchanged');
  // A circle moves whole when its centre is inside, and stays otherwise.
  const c = stretchShape({ type: 'circle', c: P(100, 25), r: 5 }, box, by)!;
  assert.ok(c.type === 'circle' && c.c.x === 120 && c.r === 5);
  assert.equal(stretchShape({ type: 'circle', c: P(50, 25), r: 50 }, box, by), null);
  // An arc with one end inside: the end moves, it still turns the same angle between its ends.
  const arc = stretchShape({ type: 'arc', c: P(50, 0), r: 50, a0: 0, a1: Math.PI }, { x0: 90, y0: -10, x1: 110, y1: 10 }, P(10, 0))!;
  assert.ok(arc.type === 'arc');
  near(polar(arc.c, arc.r, arc.a0), P(110, 0), 'its moved end', 1e-9);
  near(polar(arc.c, arc.r, arc.a1), P(0, 0), 'its end that stays', 1e-9);
  close(arc.a1 - arc.a0, Math.PI, 'a half circle still');
  // A dimension's points move as a polyline's do, so the dimension measures the stretched part.
  const dim = stretchShape({ type: 'dim', kind: 'linear', pts: [P(0, 0), P(100, 0), P(50, -20)], dir: 0, h: 3.5, arrow: 3, dp: 1, text: '' }, box, by)!;
  assert.ok(dim.type === 'dim' && dim.pts[1].x === 120 && dim.pts[0].x === 0);
  // A hatch's corners move with its boundary.
  const h = stretchShape(hatchOf([square(0, 0, 100, 50)]), box, by)!;
  assert.ok(h.type === 'hatch' && h.loops[0].pts[1].x === 120 && h.loops[0].pts[0].x === 0);
});

test('the Stretch tool: a dragged box, a base point, then where it goes (typed or clicked), one change', () => {
  const ents = [ent(rectangle(P(0, 0), P(100, 50))!, 1, { colour: '#ff4040' }), ent({ type: 'line', a: P(0, 100), b: P(40, 100) }, 2), ent({ type: 'circle', c: P(200, 200), r: 5 }, 3)];
  const s = stand(ents);
  const t = TOOLS.stretch.make(s.ctx);
  assert.deepEqual(t.want(), { point: true, box: true }, 'first a box (dragged), or its corners clicked');
  t.box!(P(110, 60), P(90, -10));
  assert.deepEqual(s.chosen(), [1], 'only the item with corners inside is taken (and shown chosen)');
  assert.match(t.prompt(), /Base point/);
  t.point!(P(100, 0));
  near(t.base()!, P(100, 0), 'base for @ and lone numbers');
  assert.ok(t.preview(P(130, 0)).length === 1, 'the stretched shape follows the pointer');
  t.point!(P(125, 0));
  assert.ok(t.done);
  assert.equal(s.changes.length, 1, 'one step of undo');
  const [c] = s.changes[0].changed;
  assert.equal(c.id, 1);
  assert.ok(c.shape.type === 'poly' && c.shape.pts[1].x === 125 && c.shape.pts[2].x === 125 && c.shape.pts[0].x === 0);
  assert.equal((c.shape as Ent).colour, '#ff4040', 'its own colour is kept');
  // Corners clicked (or typed) instead of a drag; a box with nothing in it says so.
  const s2 = stand(ents);
  const t2 = TOOLS.stretch.make(s2.ctx);
  t2.point!(P(500, 500));
  t2.point!(P(600, 600));
  assert.match(s2.problems[0], /Nothing has an end/);
  t2.point!(P(-5, 95));
  near(t2.base()!, P(-5, 95), 'the first corner is where typed points count from');
  t2.point!(P(5, 105));
  assert.deepEqual(s2.chosen(), [2]);
});

// ---- 2. Clipboard ---------------------------------------------------------------------------------------------------

test('copy and paste: within one drawing and into another, keeping layers, colours, line types and sizes', () => {
  clearClip();
  const a = newDrawing('mm');
  a.layers.push({ name: 'Holes', colour: '#40e0ff', on: true, locked: false, lineType: 'hidden' });
  a.ents = [
    ent({ type: 'circle', c: P(10, 20), r: 4 }, 1, { layer: 'Holes' }),
    ent({ type: 'line', a: P(0, 10), b: P(30, 10) }, 2, { colour: '#ff4040', lineType: 'dashed' }),
    ent({ type: 'text', p: P(5, 30), text: 'Pocket', h: 7, angle: 0, align: 'left' }, 3, { layer: 'Text' }),
  ];
  const clip = copyToClip(a, a.ents, 'panel.tcad')!;
  assert.ok(clipNow() === clip);
  // Changing the drawing after copying does not change what was copied.
  (a.ents[0] as { r: number }).r = 99;
  assert.equal((clip.items[0] as { r: number }).r, 4, 'a copy, not the items themselves');
  near(clipBase(clip, 'mm'), P(0, 10), 'Paste places by the bottom-left corner of what was copied');
  const moved = clipItems(clip, 'mm', P(100, 0));
  assert.deepEqual(moved.map(m => m.layer), ['Holes', 'Geometry', 'Text']);
  assert.ok(moved[0].shape.type === 'circle' && moved[0].shape.c.x === 110 && moved[0].shape.r === 4);
  assert.equal((moved[1].shape as Ent).colour, '#ff4040');
  assert.equal((moved[1].shape as Ent).lineType, 'dashed');
  assert.ok(moved[2].shape.type === 'text' && moved[2].shape.h === 7, 'text keeps its height');
  // Another drawing: the layer it lacks is made, looking as it did; one in inches gets the sizes in inches.
  const b = newDrawing('inch');
  const made = missingLayers(clip, b);
  assert.deepEqual(made.map(l => [l.name, l.colour, l.lineType]), [['Holes', '#40e0ff', 'hidden']]);
  const inInches = clipItems(clip, 'inch', P(0, 0));
  assert.ok(inInches[0].shape.type === 'circle');
  close((inInches[0].shape as { r: number }).r, 4 / 25.4, 'sized to inches');
  near(clipBase(clip, 'inch'), P(0, 10 / 25.4), 'its base in inches');
});

test('the Paste tool asks where (the bottom-left corner), shows it following the pointer, and places once', () => {
  const s = stand([]);
  const placed: Pt[] = [];
  const t = pasteTool(s.ctx, P(0, 10), [{ type: 'line', a: P(0, 10), b: P(30, 10) }], by => void placed.push(by));
  assert.match(t.prompt(), /bottom-left corner/);
  near(t.base()!, P(0, 10), '@dx,dy counts from where it was');
  const pv = t.preview(P(50, 50));
  assert.ok(pv[0].type === 'line' && pv[0].a.x === 50 && pv[0].a.y === 50);
  t.point!(P(50, 50));
  assert.ok(t.done);
  assert.deepEqual(placed, [P(50, 40)]);
});

test('the Copy tool (a moved copy) and the clipboard\'s Copy are named apart', () => {
  assert.equal(TOOLS.copy.name, COPY_TOOL);
  assert.equal(COPY_TOOL, 'Copy to a new place');
  const help = HELP.join('\n');
  assert.match(help, /Cut, Copy and Paste/);
  assert.match(help, /Copy to a new place \(the Copy tool\) is different/);
  assert.match(KEYS.join('\n'), /Ctrl\+X cut {3}Ctrl\+C copy {3}Ctrl\+V paste/);
  assert.match(help, /Stretch: drag a box/);
  assert.match(help, /Properties \(Edit > Properties/);
  assert.match(help, /Hatch \(Geometry > Hatch or solid fill\)/);
});

// ---- 3. Properties --------------------------------------------------------------------------------------------------

test('properties: a line\'s ends and length, a circle\'s radius, an arc\'s angles, a text\'s words and height', () => {
  const line: Shape = { type: 'line', a: P(0, 0), b: P(30, 40) };
  assert.deepEqual(propFields(line, 'mm').map(f => f.key), ['ax', 'ay', 'bx', 'by', 'len']);
  assert.equal(propFields(line, 'mm')[4].value, '50');
  const longer = applyProps(line, 'mm', { len: '100' });
  assert.ok(typeof longer !== 'string' && longer.type === 'line');
  near(longer.b, P(60, 80), 'the length changes along the line, the start stays');
  const moved = applyProps(line, 'mm', { ax: '10', ay: '0' });
  assert.ok(typeof moved !== 'string' && moved.type === 'line' && moved.a.x === 10 && moved.b.x === 30, 'an end typed in moves that end');
  assert.match(String(applyProps(line, 'mm', { len: '0' })), /above 0/);
  assert.match(String(applyProps(line, 'mm', { bx: 'x' })), /type a number/);
  const circle = applyProps({ type: 'circle', c: P(5, 5), r: 2 }, 'mm', { r: '600/2+15' });
  assert.ok(typeof circle !== 'string' && circle.type === 'circle' && circle.r === 315, 'sums work as on the command line');
  assert.match(String(applyProps({ type: 'circle', c: P(5, 5), r: 2 }, 'mm', { r: '-1' })), /radius must be above 0/);
  const arc: Shape = { type: 'arc', c: P(0, 0), r: 10, a0: 0, a1: Math.PI / 2 };
  assert.deepEqual(propFields(arc, 'mm').map(f => [f.key, f.value]).slice(3), [['a0', '0'], ['a1', '90']]);
  const turned = applyProps(arc, 'mm', { a1: '270' });
  assert.ok(typeof turned !== 'string' && turned.type === 'arc');
  close(turned.a1 - turned.a0, (3 * Math.PI) / 2, 'from 0 to 270 anticlockwise');
  const wrapped = applyProps(arc, 'mm', { a0: '300', a1: '30' });
  assert.ok(typeof wrapped !== 'string' && wrapped.type === 'arc');
  close(wrapped.a1 - wrapped.a0, Math.PI / 2, 'from 300 round past 0 to 30');
  assert.match(String(applyProps(arc, 'mm', { a1: '0' })), /same/);
  const text: Shape = { type: 'text', p: P(0, 0), text: 'A', h: 5, angle: 0, align: 'left' };
  const t2 = applyProps(text, 'mm', { words: 'Pocket 12', h: '8' });
  assert.ok(typeof t2 !== 'string' && t2.type === 'text' && t2.text === 'Pocket 12' && t2.h === 8);
  assert.match(String(applyProps(text, 'mm', { words: '  ' })), /Type some words/);
  const hatch = applyProps(hatchOf([square(0, 0, 10, 10)]), 'mm', { pattern: 'cross', angle: '30', scale: '2' });
  assert.ok(typeof hatch !== 'string' && hatch.type === 'hatch' && hatch.pattern === 'cross');
  close(hatch.angle, Math.PI / 6, 'its angle');
  close(hatch.space, 2 * baseSpace('mm'), 'its scale');
  // Unchanged boxes change nothing (the numbers shown are rounded).
  const odd: Shape = { type: 'line', a: P(0, 0), b: P(1 / 3, 0) };
  const same = applyProps(odd, 'mm', Object.fromEntries(propFields(odd, 'mm').map(f => [f.key, f.value])));
  assert.deepEqual(same, odd, 'boxes left as they show keep the exact numbers');
  assert.equal(propFields(odd, 'mm')[2].value, '0.333');
});

test('properties: layer, a colour and line type of the item\'s own, and back to the layer\'s', () => {
  const e = ent({ type: 'line', a: P(0, 0), b: P(10, 0) }, 7);
  const red = withProps(e, { colour: '#ff4040', lineType: 'dashed', layer: 'Construction' });
  assert.deepEqual([red.id, red.layer, red.colour, red.lineType], [7, 'Construction', '#ff4040', 'dashed']);
  assert.ok(propsChange(e, { colour: '#ff4040' }));
  const back = withProps(red, { colour: null, lineType: null });
  assert.equal(back.colour, undefined, 'by layer again');
  assert.equal(back.lineType, undefined);
  assert.equal(back.layer, 'Construction', 'a layer not asked about stays');
  assert.ok(!propsChange(e, {}), 'nothing asked: nothing changes');
  const withShape = withProps(red, { shape: { type: 'line', a: P(0, 0), b: P(20, 0) } });
  assert.ok(withShape.type === 'line' && withShape.b.x === 20 && withShape.colour === '#ff4040', 'a new shape keeps the look');
  // Saved and opened again; anything odd in the file is the layer's.
  const d = newDrawing();
  d.ents = [red, ent({ type: 'point', p: P(1, 1) }, 8)];
  const read = readTcad(writeTcad(d)).drawing.ents;
  assert.deepEqual([read[0].colour, read[0].lineType, read[1].colour], ['#ff4040', 'dashed', undefined]);
  const hacked = readTcad(writeTcad(d).replace('"colour":"#ff4040","lineType":"dashed"', '"colour":"red","lineType":"wavy"')).drawing.ents[0];
  assert.deepEqual([hacked.colour, hacked.lineType], [undefined, undefined]);
  assert.match(describe(red, 'mm').join('\n'), /Its own colour: Red, its own line type: Dashed/);
});

test('own colours and line types go into DXF (62 and 6), DWG and SVG', () => {
  const d = newDrawing();
  d.ents = [ent({ type: 'line', a: P(0, 0), b: P(10, 0) }, 1, { colour: '#ff4040', lineType: 'centre' }), ent({ type: 'line', a: P(0, 5), b: P(10, 5) }, 2)];
  for (const version of ['R12', '2000', '2018'] as const) {
    const text = writeDxf(d, { version, textAsLines: false, construction: false, hidden: false }).text;
    const items = text.split(/\r\n0\r\nLINE\r\n/).slice(1);
    assert.match(items[0], /\r\n6\r\nCENTER\r\n62\r\n1\r\n/, `${version}: the first line's own line type and colour`);
    assert.doesNotMatch(items[1].split('\r\n0\r\n')[0], /\r\n62\r\n/, `${version}: the second has its layer's`);
  }
  const svg = writeSvg(d, { white: false, textAsLines: false, construction: false }).text;
  assert.match(svg, /<g stroke="#ff4040" stroke-dasharray="[\d. ]+">\n<line/);
  const dwg = readDwg(writeDwg(d, { textAsLines: false, construction: false, hidden: false }).bytes);
  assert.match(dwg.report.join('\n'), /1 item has a colour of its own/, 'the DWG holds it (said again when opened: drawn in the layer\'s colour)');
  assert.match(dwg.report.join('\n'), /1 item has a line type of its own/);
});

// ---- 4. Hatches -----------------------------------------------------------------------------------------------------

test('a hatch\'s lines run inside it and leave islands empty; a solid fill covers its area exactly', () => {
  const h = hatchOf([square(0, 0, 100, 50), circleLoop(P(50, 25), 9)], 'lines', 0, 5);
  assert.ok(insideHatch(h, P(5, 5)) && !insideHatch(h, P(50, 25)) && !insideHatch(h, P(150, 25)));
  close(hatchArea(h), 5000 - Math.PI * 81, 'area less the island (arcs drawn as fine steps)', 2);
  const lines = hatchLines(h)!;
  // Lines across at y = 5, 10 ... 45 (those at 0 and 50 would lie on the edge); 20, 25 and 30 are cut in two by the island.
  assert.equal(lines.length, 9 + 3);
  for (const [a, b] of lines) {
    assert.ok(a.y === b.y && a.x >= -1e-9 && b.x <= 100 + 1e-9);
    assert.ok(!insideHatch({ ...h, loops: [h.loops[1]] }, P((a.x + b.x) / 2, a.y)), 'no line crosses the island');
  }
  const cross = hatchLines({ ...h, pattern: 'cross' })!;
  assert.ok(cross.length > lines.length, 'a cross-hatch has the second set too');
  const solid = { ...h, pattern: 'solid' as const };
  const strips = fillStrips(solid);
  const stripArea = strips.reduce((t, [a, b, c, d]) => t + (((b.x - a.x) + (c.x - d.x)) / 2) * (d.y - a.y), 0);
  close(stripArea, hatchArea(solid), 'the filled strips cover the area', 1e-6);
  assert.equal(hatchLines(hatchOf([square(0, 0, 1e6, 1e6)], 'lines', 0, 1)), null, 'too fine to draw one by one');
});

test('the area round a click: a closed polyline, a circle, or lines meeting end to end, with islands inside', () => {
  const lines = [
    ent({ type: 'line', a: P(0, 0), b: P(100, 0) }, 1), ent({ type: 'line', a: P(100, 0), b: P(100, 60) }, 2),
    ent({ type: 'arc', c: P(50, 60), r: 50, a0: 0, a1: Math.PI }, 3), ent({ type: 'line', a: P(0, 60), b: P(0, 0) }, 4),
    ent({ type: 'circle', c: P(30, 30), r: 10 }, 5), ent(rectangle(P(60, 20), P(80, 40))!, 6), ent({ type: 'circle', c: P(300, 300), r: 10 }, 7),
    ent({ type: 'text', p: P(10, 10), text: 'x', h: 3, angle: 0, align: 'left' }, 8),
  ];
  const got = areaAt(lines, P(10, 50));
  assert.ok(typeof got !== 'string', String(got));
  assert.equal(got.loops.length, 3, 'the outside and two islands');
  assert.deepEqual(got.from.sort((a, b) => a - b), [1, 2, 3, 4, 5, 6]);
  const h = hatchOf(got.loops, 'solid');
  close(hatchArea(h), 100 * 60 + (Math.PI * 2500) / 2 - Math.PI * 100 - 400, 'its area: the shape with the arc on top, less the islands', 3);
  const inCircle = areaAt(lines, P(30, 30));
  assert.ok(typeof inCircle !== 'string' && inCircle.loops.length === 1 && inCircle.from[0] === 5, 'inside the circle: the circle alone');
  assert.match(String(areaAt(lines, P(500, 500))), /no closed boundary/);
  assert.match(String(areaAt([ent({ type: 'line', a: P(0, 0), b: P(10, 0) }, 1), ent({ type: 'line', a: P(10, 0), b: P(10, 10) }, 2)], P(5, 1))), /no closed boundary/, 'lines that do not close');
});

test('the Hatch tool: the box\'s answer, then a click inside each area adds a hatch', () => {
  const s = stand([ent(rectangle(P(0, 0), P(50, 50))!, 1)]);
  const t = TOOLS.hatch.make(s.ctx);
  assert.deepEqual(t.want(), { point: true, inside: true }, 'a click inside, with no snap');
  t.point!(P(25, 25));
  assert.equal(s.added.length, 1);
  const h = s.added[0];
  assert.ok(h.type === 'hatch' && h.loops.length === 1 && h.pattern === 'lines');
  t.point!(P(500, 500));
  assert.match(s.problems[0], /no closed boundary/);
  assert.ok(!t.done && !t.enter(), 'Done ends it');
});

test('a hatch is saved and opened again; moved, turned, mirrored and scaled with its pattern', () => {
  const d = newDrawing();
  d.ents = [ent(hatchOf([square(0, 0, 10, 10), { pts: [P(2, 5), P(8, 5)], bulges: [1, 1] }], 'cross', 0.3, 2), 1, { colour: '#60ff60' })];
  const back = readTcad(writeTcad(d));
  assert.deepEqual(back.drawing.ents, d.ents);
  assert.equal(back.damaged, 0);
  const bad = readTcad(writeTcad(d).replace('"space":2', '"space":0'));
  assert.equal(bad.damaged, 1, 'a hatch with no spacing is damaged and left out');
  assert.equal(readTcad(writeTcad(d).replace('"pattern":"cross"', '"pattern":"brick"')).skipped, 1, 'a pattern this version does not know is skipped');
});

const ansi = (d: ReturnType<typeof newDrawing>, version: '2000' | '2004' | '2018' | 'R12') => writeDxf(d, { version, textAsLines: false, construction: false, hidden: false });

test('DXF round trip of hatches: solid, lines and cross-hatch, with arcs, islands, angle and scale', () => {
  const d = newDrawing();
  d.ents = [
    ent(hatchOf([square(0, 0, 100, 50), circleLoop(P(50, 25), 10)], 'lines', Math.PI / 3, 6), 1),
    ent(hatchOf([{ pts: [P(200, 0), P(260, 0), P(260, 40)], bulges: [0, 0.4, 0] }], 'solid'), 2, { colour: '#ff4040' }),
    ent(hatchOf([square(300, 0, 340, 40)], 'cross', 0.2, 3.175), 3),
  ];
  for (const version of ['2000', '2004', '2018'] as const) {
    const out = ansi(d, version);
    assert.match(out.text, /\r\nHATCH\r\n/);
    assert.match(out.notes.join('\n'), /Hatches are written as hatches/);
    const back = readDxf(out.bytes);
    assert.equal(back.leftOut, 0, `${version}: nothing left out`);
    assert.equal(back.drawing.ents.length, 3);
    back.drawing.ents.forEach((e, i) => {
      const want = d.ents[i] as HatchShape;
      assert.ok(e.type === 'hatch', `${version}: item ${i + 1} is a hatch`);
      assert.equal(e.pattern, want.pattern);
      if (want.pattern !== 'solid') {
        close(e.angle, want.angle, `${version}: angle of item ${i + 1}`);
        close(e.space, want.space, `${version}: spacing of item ${i + 1}`);
      }
      assert.equal(e.loops.length, want.loops.length, 'its boundaries');
      e.loops.forEach((l, j) => {
        assert.deepEqual(l.pts.map(p => [p.x, p.y]), want.loops[j].pts.map(p => [p.x, p.y]));
        l.bulges.forEach((b, k) => close(b, want.loops[j].bulges[k], 'bulge'));
      });
    });
    assert.match(back.report.join('\n'), /Read 3 items: 3 hatches/);
  }
});

test('R12 has no hatch: a solid fill goes as SOLIDs covering it, lines as lines, and it is said', () => {
  const d = newDrawing();
  d.ents = [ent(hatchOf([square(0, 0, 40, 20), circleLoop(P(20, 10), 5)], 'solid'), 1), ent(hatchOf([square(100, 0, 140, 20)], 'lines', 0, 5), 2)];
  const out = ansi(d, 'R12');
  assert.doesNotMatch(out.text, /HATCH/);
  assert.match(out.notes.join('\n'), /R12 has no hatches: 2 hatches were written as their fill/);
  const back = readDxf(out.bytes);
  const solids = back.drawing.ents.filter(e => e.type === 'hatch');
  const total = solids.reduce((t, e) => t + hatchArea(e as HatchShape), 0);
  close(total, hatchArea(d.ents[0] as HatchShape), 'the SOLIDs cover the fill, the island left empty', 0.05);
  assert.equal(back.drawing.ents.filter(e => e.type === 'line').length, 3, 'three lines across the second');
});

const tags = (pairs: Array<[number, string | number]>) => pairs.map(([c, v]) => `${c}\r\n${v}`).join('\r\n');
const dxfOf = (items: string) => new TextEncoder().encode(tags([[0, 'SECTION'], [2, 'ENTITIES']]) + '\r\n' + items + '\r\n' + tags([[0, 'ENDSEC'], [0, 'EOF']]) + '\r\n');

test('hatches from other programs: edges of lines and arcs (either way round), ANSI31 by name, SOLID; others listed', () => {
  // A 10 x 10 square run clockwise, its top edge a half circle over it from 180 to 0 degrees clockwise, which AutoCAD
  // writes as 360 less each angle (180 and 360).
  const edges = tags([[0, 'HATCH'], [8, '0'], [10, 0], [20, 0], [30, 0], [2, 'ANSI31'], [70, 0], [71, 0], [91, 1], [92, 1], [93, 4],
    [72, 1], [10, 0], [20, 0], [11, 0], [21, 10],
    [72, 2], [10, 5], [20, 10], [40, 5], [50, 180], [51, 360], [73, 0],
    [72, 1], [10, 10], [20, 10], [11, 10], [21, 0],
    [72, 1], [10, 10], [20, 0], [11, 0], [21, 0],
    [97, 0], [75, 0], [76, 1], [52, 0], [41, 2], [77, 0], [78, 0], [98, 0]]);
  const solid = tags([[0, 'SOLID'], [8, 'Fill'], [10, 0], [20, 0], [11, 4], [21, 0], [12, 0], [22, 4], [13, 4], [23, 4]]);
  const dashed = tags([[0, 'HATCH'], [8, '0'], [2, 'DASH'], [70, 0], [91, 1], [92, 2], [72, 0], [73, 1], [93, 3], [10, 0], [20, 0], [10, 1], [20, 0], [10, 0], [20, 1], [97, 0],
    [75, 0], [76, 1], [52, 0], [41, 1], [77, 0], [78, 1], [53, 0], [43, 0], [44, 0], [45, 0], [46, 0.125], [79, 2], [49, 0.125], [49, -0.0625], [98, 0]]);
  const r = readDxf(dxfOf([edges, solid, dashed].join('\r\n')));
  const [h, sq] = r.drawing.ents;
  assert.ok(h.type === 'hatch' && h.pattern === 'lines');
  close(h.angle, Math.PI / 4, 'ANSI31 leans 45 degrees');
  close(h.space, 2 * 3.175, 'scale 2');
  // Over the top: the area is the square and half a circle.
  close(hatchArea(h), 100 + (Math.PI * 25) / 2, 'the square with the half circle on top', 0.05);
  assert.ok(insideHatch(h, P(5, 14)), 'inside the half circle');
  assert.ok(insideHatch(h, P(5, 6)), 'inside the square');
  assert.ok(sq.type === 'hatch' && sq.pattern === 'solid' && sq.layer === 'Fill');
  // Corners 1, 2, 4, 3: a square, not a bow tie.
  close(hatchArea(sq), 16, 'the SOLID is a 4 x 4 square');
  const report = r.report.join('\n');
  assert.match(report, /1 filled triangle or square \(SOLID\) was read as a solid fill \(a hatch\)\./);
  assert.match(report, /Left out \(CAD Draft does not draw these\): 1 hatch in a pattern CAD Draft does not draw \(DASH;/);
  assert.equal(r.leftOut, 1);
});

test('DWG: SOLIDs in ACadSharp\'s files open as solid fills in every version; CAD Draft\'s DWG writes hatches as their fill', () => {
  for (const v of ['AC1015', 'AC1018', 'AC1024', 'AC1027', 'AC1032']) {
    const r = readDwg(new Uint8Array(readFileSync(new URL(`./fixtures/dwg/acadsharp-full-${v}.dwg`, import.meta.url))));
    const fills = r.drawing.ents.filter(e => e.type === 'hatch');
    assert.equal(fills.length, 2, `${v}: both SOLIDs`);
    assert.ok(fills.every(f => f.type === 'hatch' && f.pattern === 'solid' && f.layer === 'Walls' && f.loops[0].pts.length === 3));
    assert.equal(r.leftOut, 0, `${v}: nothing left out now`);
  }
  const d = newDrawing();
  d.ents = [ent(hatchOf([square(0, 0, 40, 20)], 'solid'), 1), ent(hatchOf([square(100, 0, 140, 20)], 'lines', 0, 5), 2)];
  const out = writeDwg(d, { textAsLines: false, construction: false, hidden: false });
  assert.match(out.notes.join('\n'), /2 hatches are written as their fill/);
  const back = readDwg(out.bytes);
  close(back.drawing.ents.filter(e => e.type === 'hatch').reduce((t, e) => t + hatchArea(e as HatchShape), 0), 800, 'the solid fill comes back as SOLIDs covering it');
  assert.equal(back.drawing.ents.filter(e => e.type === 'line').length, 3);
});

test('DWG HATCH: its fields are read in the order of the published description (2004)', () => {
  const w = new BitWriter(V.R2004);
  // Gradient fields (none), then the hatch: elevation, extrusion, name, solid, associative, one polyline path.
  w.BL(0); w.BL(0); w.BD(0); w.BD(0); w.BL(0); w.BD(0); w.BL(0); w.TV(new Uint8Array(0));
  w.BD(0); w.BD(0); w.BD(0); w.BD(1); w.TV(cp1252Bytes('ANSI31')); w.B(0); w.B(0); w.BL(2);
  w.BL(3); w.B(1); w.B(1); w.BL(3);
  for (const [x, y, b] of [[0, 0, 0], [10, 0, 0.5], [10, 10, 0]]) {
    w.RD2(x, y);
    w.BD(b);
  }
  w.BL(0);
  // An edge path: one line and one arc.
  w.BL(1); w.BL(2);
  w.RC(1); w.RD2(0, 0); w.RD2(5, 0);
  w.RC(2); w.RD2(2.5, 0); w.BD(2.5); w.BD(0); w.BD(Math.PI); w.B(1);
  w.BL(0);
  w.BS(0); w.BS(1); w.BD(0); w.BD(1); w.B(0); w.BS(1);
  w.BD(Math.PI / 4); w.BD2(0, 0); w.BD2(-0.0883883, 0.0883883); w.BS(0);
  w.BL(0);
  const bytes = w.done();
  const r = new BitReader(bytes, 0, bytes.length * 8, V.R2004);
  const shape = readShape({ name: 'HATCH', r, h: r, handle: 1 } as unknown as DwgObject);
  assert.ok(shape?.k === 'HATCH');
  assert.equal(shape.name, 'ANSI31');
  assert.equal(shape.paths.length, 2);
  assert.deepEqual(shape.paths[0].poly?.pts, [[0, 0, 0], [10, 0, 0.5], [10, 10, 0]]);
  assert.equal(shape.paths[1].edges.length, 2);
  assert.deepEqual(shape.lines.map(l => Math.round(l.angle * 1000)), [785]);
  // A hatch that does not read as described is left out, not drawn wrong.
  const cut = new BitReader(bytes, 0, 200, V.R2004);
  assert.equal(readShape({ name: 'HATCH', r: cut, h: cut, handle: 1 } as unknown as DwgObject), null);
});

test('SVG and PDF: a solid fill is filled (islands left empty), lines are lines', () => {
  const d = newDrawing();
  d.ents = [ent(hatchOf([square(0, 0, 40, 20), circleLoop(P(20, 10), 5)], 'solid'), 1, { colour: '#4080ff' }), ent(hatchOf([square(100, 0, 140, 20)], 'lines', 0, 5), 2)];
  const svg = writeSvg(d, { white: true, textAsLines: false, construction: false });
  assert.match(svg.text, /<path d="M 0 0 L 40 0 L 40 -20 L 0 -20 L 0 0 Z M 25 -10 A 5 5 0 0 0 15 -10 A 5 5 0 0 0 25 -10 Z" fill="#4080ff" fill-rule="evenodd" stroke="none"\/>/);
  assert.match(svg.text, /<path d="M 100 -5 L 140 -5 M 100 -10 L 140 -10 M 100 -15 L 140 -15" stroke-dasharray="none"\/>/);
  assert.match(svg.notes.join('\n'), /Solid fills are written as filled shapes/);
  const plan = planPrint(d, { ...DEFAULT_SETUP, scale: 1 }, null);
  assert.ok(typeof plan !== 'string');
  const shapes: number[][] = [];
  const lines: number[][] = [];
  const painter: Painter = {
    rect() {}, line: pts => void lines.push(pts), shape: (pts, fill) => void (fill && shapes.push(pts)), circle() {},
    text(_x: number, _y: number, _t: string, _l: TextLook) {}, clip() {}, unclip() {},
  };
  drawCadPage(painter, d, plan, 0, { fileLabel: 'x', date: '1 Jan 2027', units: 'mm' });
  assert.ok(shapes.length > 4, `the solid fill as filled strips (${shapes.length})`);
  const PTMM = 72 / 25.4;
  const area = shapes.reduce((t, s) => {
    let a = 0;
    for (let i = 0; i < s.length; i += 2) {
      const j = (i + 2) % s.length;
      a += s[i] * s[j + 1] - s[j] * s[i + 1];
    }
    return t + Math.abs(a / 2);
  }, 0) / (PTMM * PTMM);
  close(area, 800 - Math.PI * 25, 'the fill on paper at 1:1, the island left empty', 0.5);
  assert.ok(lines.some(l => l.length === 4 && Math.abs(l[1] - l[3]) < 1e-9 && Math.abs(Math.abs(l[2] - l[0]) - 40 * PTMM) < 1e-6), 'a hatch line 40 mm long');
});
