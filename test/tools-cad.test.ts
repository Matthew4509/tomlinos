// The CAD tool group (src/ai/tools/groups/cad.ts) and what CAD Draft offers it (src/apps/cad/ai-jobs.ts): the shapes
// each tool makes in a real drawing (CAD Draft's own model: rectangle(), circles, arcs, dimensions as the Dimension
// tools make them, text, layers), in millimetres or inches as the drawing is set, from 0,0 with y up; the slips small
// models make let off (points written every way, centre for center); refusals before any card; every job of one card
// joined into ONE Undo step (a stand-in window with CAD Draft's commit and undo rules); drawing_info and list_shapes;
// the plate saved as .tcad and read back; and a whole run through the gate with a scripted model ("a 100 x 50 plate
// with four 6 mm holes 10 mm in": open_app, then cad_rect and cad_hole_pattern on one card). The real window, its
// Ctrl+Z and the saved file are in the browser suite (test/browser-cadtools.mjs). No model is loaded.
// Run: node --test test/tools-cad.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FileSystem } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';
import { GROUPS } from '../src/ai/tools/groups.ts';
import { offeredTools, toolList } from '../src/ai/tools/registry.ts';
import { readText, textShown, toolLines, type Step } from '../src/ai/tools/forms.ts';
import { runTools, type ToolModel } from '../src/ai/tools/run.ts';
import { checkArgs } from '../src/ai/tools/schema.ts';
import { ToolRefused, type Args, type CardLine, type ToolContext, type ToolDef, type ToolHost } from '../src/ai/tools/types.ts';
import type { DocSurface } from '../src/ai/tools/surfaces.ts';
import { readPoints } from '../src/ai/tools/groups/cad.ts';
import { cadSurface, lastRectOf, layerColour, type CadHooks } from '../src/apps/cad/ai-jobs.ts';
import { newDrawing, readTcad, writeTcad, QUARTER, type Drawing, type Ent, type Units } from '../src/apps/cad/model.ts';
import { dimLabel, type DimShape } from '../src/apps/cad/notes.ts';

const TOOLS = toolList();
const tool = (name: string) => TOOLS.find(t => t.name === name)!;
const near = (a: number, b: number, tol = 1e-9) => Math.abs(a - b) <= tol;
const refused = async (p: Promise<unknown>, words: RegExp) => assert.rejects(p, (e: unknown) => e instanceof ToolRefused && words.test(e.message));
/** Checked as the gate checks them (so slips the schema lets off are let off here too). */
const argsOf = (name: string, raw: object): Args => {
  const got = checkArgs(tool(name).parameters, raw);
  assert.ok('args' in got, JSON.stringify(got));
  return got.args;
};

/**
 * A stand-in CAD Draft window: a real drawing, and CAD Draft's own rules for its Undo (cad.ts commit, undo and the
 * AI's step: a job of the same card with nothing in between joins the step on top; a layer switch alone is no step).
 */
function cadWindow(units: Units = 'mm', opts: { name?: string; path?: string | null } = {}) {
  let drawing: Drawing = newDrawing(units);
  const undo: Array<Pick<Drawing, 'ents' | 'layers' | 'current'>> = [];
  let version = 0;
  let nextId = 1;
  let aiStep: { card: object; version: number } | null = null;
  const said: string[] = [];
  const hooks: CadHooks = {
    name: () => opts.name ?? 'Drawing',
    path: () => (opts.path === undefined ? null : opts.path),
    saved: () => version === 0,
    undoSteps: () => undo.length,
    drawing: () => drawing,
    change(edit, card, step, s) {
      const joinable = aiStep !== null && aiStep.card === card && aiStep.version === version;
      const apply = () => {
        if (edit.layers) drawing.layers = edit.layers;
        if (edit.current) drawing.current = edit.current;
        drawing.ents = [...drawing.ents, ...edit.add.map(a => ({ ...a.shape, id: nextId++, layer: a.layer }) as Ent)];
      };
      if (!step) {
        apply();
        version++;
        if (joinable) aiStep!.version = version;
      } else {
        if (!joinable || !undo.length) undo.push({ ents: drawing.ents, layers: drawing.layers.map(l => ({ ...l })), current: drawing.current });
        apply();
        version++;
        aiStep = { card, version };
      }
      said.push(s);
    },
  };
  const surface = cadSurface(hooks);
  return {
    surface, said,
    d: () => drawing,
    steps: () => undo.length,
    /** Ctrl+Z. */
    undo() {
      const s = undo.pop()!;
      drawing = { ...drawing, ents: s.ents, layers: s.layers, current: drawing.layers.some(l => l.name === drawing.current) && s.layers.some(l => l.name === drawing.current) ? drawing.current : s.current };
      version++;
    },
    /** The person changes something by hand (a new step, and the AI's step is no longer on top). */
    byHand() {
      undo.push({ ents: drawing.ents, layers: drawing.layers, current: drawing.current });
      drawing.ents = [...drawing.ents, { type: 'point', p: { x: 1, y: 1 }, id: nextId++, layer: drawing.current }];
      version++;
    },
    lockCurrent() {
      drawing.layers = drawing.layers.map(l => (l.name === drawing.current ? { ...l, locked: true } : l));
    },
  };
}

/** A desktop whose open windows hold `docs` (front first); open_app cad adds a new drawing in front. */
async function desktop(docs: DocSurface[] = []) {
  const fs = new FileSystem(new MemoryStore());
  await fs.list('/');
  const open = [...docs];
  const windows: Array<ReturnType<typeof cadWindow>> = [];
  const host: ToolHost = {
    fs,
    apps: () => [{ id: 'cad', title: 'CAD Draft' }, { id: 'photoedit', title: 'Photo Editor' }],
    frontApp: () => null,
    openedFrom: () => null,
    openApp: async id => {
      if (id === 'cad') {
        const w = cadWindow();
        windows.unshift(w);
        open.unshift(w.surface);
      }
    },
    recycle: async () => [],
    documents: () => open,
  };
  const ctx = (signal = new AbortController().signal): ToolContext => ({ host, signal, readLimit: 4000 });
  return { host, ctx, open, windows };
}

/** Asks a change's card, then runs it, as the gate does (the same arguments object for both). */
async function change(name: string, raw: object, ctx: ToolContext): Promise<{ line: CardLine; words: string; ok: boolean }> {
  const args = argsOf(name, raw);
  const line = await tool(name).describe!(args, ctx);
  const out = await tool(name).run(args, ctx);
  return { line, words: out.words, ok: out.ok };
}
/** One card of several changes: every card line first, then every run, as the gate does for one turn. */
async function card(ctx: ToolContext, ...calls: Array<[string, object]>): Promise<{ lines: CardLine[]; words: string[] }> {
  const args = calls.map(([name, raw]) => argsOf(name, raw));
  const lines: CardLine[] = [];
  for (const [i, [name]] of calls.entries()) lines.push(await tool(name).describe!(args[i], ctx));
  const words: string[] = [];
  for (const [i, [name]] of calls.entries()) words.push((await tool(name).run(args[i], ctx)).words);
  return { lines, words };
}
const ents = (w: ReturnType<typeof cadWindow>) => w.d().ents;
const circles = (w: ReturnType<typeof cadWindow>) => ents(w).filter((e): e is Ent & { type: 'circle' } => e.type === 'circle');
const dims = (w: ReturnType<typeof cadWindow>) => ents(w).filter((e): e is Ent & DimShape => e.type === 'dim');

// ---- The group ------------------------------------------------------------------------------------------------------

test('the CAD group: after Images, Help still last; its look and change tools; descriptions short; units and y up said', () => {
  assert.deepEqual(GROUPS.map(g => g.name), ['Apps', 'Files', 'Documents', 'Sheet', 'PDF and Reader', 'New picture', 'Images', 'CAD', 'Saving', 'More tools', 'Help']);
  const by = (kind: string) => TOOLS.filter(t => t.kind === kind && t.group === 'CAD').map(t => t.name);
  assert.deepEqual(by('look'), ['drawing_info', 'list_shapes']);
  assert.deepEqual(by('change'), ['cad_line', 'cad_circle', 'cad_rect', 'cad_arc', 'cad_hole_pattern', 'cad_dimension', 'cad_layer', 'cad_text']);
  for (const t of TOOLS) assert.ok(t.description.length <= 200, `${t.name}'s description is short (${t.description.length})`);
  assert.match(tool('drawing_info').description, /units \(mm or inches: every CAD tool uses them\).*x right, y up/);
  assert.match(toolLines([tool('cad_rect')]), /^- cad_rect\(width: number, height: number, x\?: number, y\?: number, at\?: /);
  assert.match(toolLines([tool('cad_hole_pattern')]), /^- cad_hole_pattern\(diameter: number, pattern\?: /);
  // The whole CAD group, as a small model is shown it, is about the size of the Images group's (2,400 letters).
  const letters = toolLines(TOOLS.filter(t => t.group === 'CAD')).length;
  assert.ok(letters < 4200, `the CAD tools' lines are ${letters} letters`);
});

test('every model is offered the CAD tools only while a drawing is open in CAD Draft', async () => {
  const names = (tools: ToolDef[]) => [...new Set(tools.map(t => t.group))];
  const none = await desktop();
  assert.ok(!names(offeredTools(none.host, 'device')).includes('CAD'));
  assert.ok(!names(offeredTools(none.host, 'runner')).includes('CAD'));
  const one = await desktop([cadWindow().surface]);
  assert.deepEqual(names(offeredTools(one.host, 'device')), ['Apps', 'Files', 'New picture', 'More tools', 'Help', 'CAD']);
  // With nothing open a call is refused with words that say how to open a drawing.
  await assert.rejects(tool('drawing_info').run({}, none.ctx()), /No drawing is open in CAD Draft\. Open a new one with open_app \(app cad\)/);
  await refused(tool('cad_rect').describe!({ width: 10, height: 10 }, none.ctx()), /open_app \(app cad\)/);
});

// ---- The plate: a rectangle and four holes on one card, one Undo step ---------------------------------------------

test('"a 100 x 50 plate with four 6 mm holes 10 mm in": cad_rect, then cad_hole_pattern by inset, on ONE card and ONE Undo step', async () => {
  const w = cadWindow('mm', { name: 'plate.tcad', path: '/Documents/plate.tcad' });
  const { ctx } = await desktop([w.surface]);
  const c = ctx();
  const got = await card(c, ['cad_rect', { width: 100, height: 50 }], ['cad_hole_pattern', { diameter: 6, inset: 10 }]);
  assert.equal(got.lines[0].what, 'Draw a rectangle 100 x 50 mm from 0, 0 to 100, 50');
  assert.equal(got.lines[0].where, '/Documents/plate.tcad');
  assert.equal(got.lines[1].what, 'Draw 4 holes 6 mm across, 10 mm in from the corners of the rectangle drawn on this card (100 x 50 mm from 0, 0): at 10, 10; 90, 10; 90, 40; 10, 40');
  assert.match(got.words[0], /^Drew a 100 x 50 mm rectangle from 0, 0 to 100, 50 in “plate\.tcad”\. Sizes are in millimetres\. Everything allowed on this card is one step on CAD Draft's Undo \(Ctrl\+Z takes it back\)\. It is not saved yet/);
  assert.match(got.words[1], /^Drew 4 holes 6 mm across at 10, 10; 90, 10; 90, 40; 10, 40/);
  // The rectangle is CAD Draft's own (one closed polyline, anticlockwise from the bottom left), on Geometry.
  const rect = ents(w)[0];
  assert.ok(rect.type === 'poly' && rect.closed && rect.layer === 'Geometry');
  assert.deepEqual(rect.type === 'poly' && rect.pts, [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 0, y: 50 }]);
  assert.deepEqual(circles(w).map(e => [e.c.x, e.c.y, e.r]), [[10, 10, 3], [90, 10, 3], [90, 40, 3], [10, 40, 3]]);
  assert.equal(w.steps(), 1, 'one Undo step for the whole card');
  w.undo();
  assert.equal(ents(w).length, 0, 'one Ctrl+Z takes back the plate and its holes');
});

test('each card is its own Undo step; a card after the person changed something by hand never joins the step before', async () => {
  const w = cadWindow();
  const { ctx } = await desktop([w.surface]);
  const c = ctx();
  await change('cad_rect', { width: 100, height: 50 }, c);
  // A second card in the same answer, holes in the last rectangle drawn (in the drawing now).
  const holes = await change('cad_hole_pattern', { diameter: 6, inset: 10 }, c);
  assert.match(holes.line.what, /10 mm in from the corners of the last rectangle drawn \(100 x 50 mm from 0, 0\)/);
  assert.equal(w.steps(), 2, 'two cards: two steps');
  w.byHand();
  await card(c, ['cad_circle', { x: 50, y: 25, diameter: 20 }], ['cad_text', { text: 'PLATE', x: 5, y: 60 }]);
  assert.equal(w.steps(), 4, 'the next card is one more step, not joined to the AI step under the person\'s');
  w.undo();
  assert.deepEqual(ents(w).map(e => e.type), ['poly', 'circle', 'circle', 'circle', 'circle', 'point'], 'Ctrl+Z took back the circle and the words, only');
  // A card on which one job is refused still makes the rest as one step.
  const d = await desktop([w.surface]);
  const c2 = d.ctx();
  const a = argsOf('cad_circle', { x: 0, y: 0, diameter: 4 });
  const b = argsOf('cad_hole_pattern', { diameter: 6, inset: 400 });
  const e = argsOf('cad_circle', { x: 10, y: 0, diameter: 4 });
  await tool('cad_circle').describe!(a, c2);
  await refused(tool('cad_hole_pattern').describe!(b, c2), /does not fit in a 100 x 50 mm rectangle/);
  await tool('cad_circle').describe!(e, c2);
  const before = w.steps();
  await tool('cad_circle').run(a, c2);
  await tool('cad_circle').run(e, c2);
  assert.equal(w.steps(), before + 1);
});

// ---- Holes ----------------------------------------------------------------------------------------------------------

test('cad_hole_pattern: corners of a rectangle given, a grid, a circle of holes; refusals before any card', async () => {
  const w = cadWindow();
  const { ctx } = await desktop([w.surface]);
  await change('cad_rect', { width: 300, height: 120, x: 200, y: 100 }, ctx());
  const r = await change('cad_hole_pattern', { diameter: 8, inset: 15, inset_y: 12, x: 200, y: 100, width: 300, height: 120 }, ctx());
  assert.match(r.line.what, /^Draw 4 holes 8 mm across, 15 mm in from the left and right and 12 mm in from the top and bottom of the last rectangle drawn \(300 x 120 mm from 200, 100\): at 215, 112; 485, 112; 485, 208; 215, 208$/);
  const grid = await change('cad_hole_pattern', { diameter: 5, pattern: 'grid', columns: 4, rows: 2, spacing: 32, x: 37, y: 50 }, ctx());
  assert.match(grid.line.what, /^Draw 8 holes 5 mm across, 4 across by 2 up, 32 mm apart, the first at 37, 50: at 37, 50; 69, 50; 101, 50; 133, 50; 37, 82;/);
  const round = await change('cad_hole_pattern', { diameter: 10, count: 6, circle_diameter: 100, x: 500, y: 500 }, ctx());
  assert.match(round.line.what, /^Draw 6 holes 10 mm across, evenly round a circle 100 mm across, centre 500, 500, the first at 0°: at 550, 500; 525, 543\.301;/);
  const ring = circles(w).slice(-6);
  for (const e of ring) assert.ok(near(Math.hypot(e.c.x - 500, e.c.y - 500), 50, 1e-9) && e.r === 5);
  assert.equal(circles(w).length, 18);
  const none = cadWindow();
  const d = await desktop([none.surface]);
  await refused(tool('cad_hole_pattern').describe!(argsOf('cad_hole_pattern', { diameter: 6, inset: 10 }), d.ctx()), /There is no rectangle to put the holes in\. Draw it first with cad_rect/);
  await refused(tool('cad_hole_pattern').describe!(argsOf('cad_hole_pattern', { diameter: 6, inset: 10, width: 100, height: 50 }), d.ctx()), /There is no rectangle to put the holes in/);
  await refused(tool('cad_hole_pattern').describe!(argsOf('cad_hole_pattern', { diameter: 6 }), d.ctx()), /Give inset/);
  await refused(tool('cad_hole_pattern').describe!(argsOf('cad_hole_pattern', { diameter: 0, inset: 5, width: 50, height: 50 }), d.ctx()), /diameter, above 0/);
  const small = await desktop([cadWindow().surface]);
  const sc = small.ctx();
  await change('cad_rect', { width: 50, height: 60 }, sc);
  await refused(tool('cad_hole_pattern').describe!(argsOf('cad_hole_pattern', { diameter: 3, inset: 25 }), sc), /25 mm in from each side does not fit in a 50 x 60 mm rectangle/);
  await refused(tool('cad_hole_pattern').describe!(argsOf('cad_hole_pattern', { diameter: 3, inset: 5, width: 80 }), sc), /No rectangle of that size is in the drawing\. The last one is 50 x 60 mm/);
  await refused(tool('cad_hole_pattern').describe!(argsOf('cad_hole_pattern', { diameter: 3, pattern: 'grid', columns: 50, rows: 50, spacing: 5 }), d.ctx()), /2500 holes; one call makes at most 1000/);
  await refused(tool('cad_hole_pattern').describe!(argsOf('cad_hole_pattern', { diameter: 3, pattern: 'circle', circle_diameter: 40 }), d.ctx()), /Give count/);
  assert.equal(none.d().ents.length, 0, 'nothing drawn by a refusal');
});

test('the last rectangle: square or rounded closed polylines only; the newest one', () => {
  const d = newDrawing();
  const ent = (s: object, id: number) => ({ ...s, id, layer: 'Geometry' }) as Ent;
  d.ents = [
    ent({ type: 'poly', pts: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 5 }, { x: 0, y: 5 }], bulges: [0, 0, 0, 0], closed: true }, 1),
    ent({ type: 'poly', pts: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 12, y: 5 }, { x: 0, y: 5 }], bulges: [0, 0, 0, 0], closed: true }, 2),
    ent({ type: 'circle', c: { x: 1, y: 1 }, r: 1 }, 3),
  ];
  assert.deepEqual(lastRectOf(d.ents), { x0: 0, y0: 0, x1: 10, y1: 5 }, 'the slanted one is not a rectangle');
  d.ents.push(ent({ type: 'poly', pts: [{ x: 22, y: 20 }, { x: 38, y: 20 }, { x: 40, y: 22 }, { x: 40, y: 28 }, { x: 38, y: 30 }, { x: 22, y: 30 }, { x: 20, y: 28 }, { x: 20, y: 22 }], bulges: [0, QUARTER, 0, QUARTER, 0, QUARTER, 0, QUARTER], closed: true }, 4));
  assert.deepEqual(lastRectOf(d.ents), { x0: 20, y0: 20, x1: 40, y1: 30 }, 'a rounded rectangle counts');
});

// ---- Units ----------------------------------------------------------------------------------------------------------

test('units: an inch drawing takes and says inches; units mm turns millimetres into inches; drawing_info says them first', async () => {
  const w = cadWindow('inch');
  const { ctx } = await desktop([w.surface]);
  const info = await tool('drawing_info').run({}, ctx());
  assert.match(info.words, /^“Drawing”: It is in inches: every size and place the CAD tools take and give is in inches \(in\) unless a tool is given units\. 0,0 is the drawing's origin; x goes right and y goes UP/);
  assert.match(info.data!.text, /^Units: inches \(in\)$/m);
  const rect = await change('cad_rect', { width: 4, height: 2.5, at: 'center', x: 2, y: 1.25 }, ctx());
  assert.equal(rect.line.what, 'Draw a rectangle 4 x 2.5 in from 0, 0 to 4, 2.5');
  assert.match(rect.words, /Sizes are in inches\./);
  const hole = await change('cad_circle', { x: 25.4, y: 12.7, diameter: 6, units: 'mm' }, ctx());
  assert.equal(hole.line.what, 'Draw a circle 0.2362 in across (radius 0.1181), its centre at 1, 0.5 (given in millimetres)');
  const c = circles(w)[0];
  assert.ok(near(c.c.x, 1) && near(c.c.y, 0.5) && near(c.r, 3 / 25.4), JSON.stringify(c));
  // The dimension sizes are the drawing's own (inches: 0.125 high words, 3 places); the default offset 0.4 in.
  await change('cad_dimension', { kind: 'width_and_height' }, ctx());
  const [wd, ht] = dims(w);
  assert.equal(dimLabel(wd), '4');
  assert.equal(dimLabel(ht), '2.5');
  assert.ok(near(wd.pts[2].y, -0.4) && wd.h === 0.125 && wd.dp === 3, JSON.stringify(wd.pts));
});

// ---- Lines, the bracket, arcs ---------------------------------------------------------------------------------------

test('cad_line: points as small models write them; closed; one polyline; an L-shaped bracket outline', async () => {
  const pts = [[0, 0], [100, 0], [100, 50]];
  assert.deepEqual(readPoints('0 0, 100 0, 100 50'), pts);
  assert.deepEqual(readPoints('0,0; 100,0; 100,50'), pts);
  assert.deepEqual(readPoints('(0,0) (100,0) (100,50)'), pts);
  assert.deepEqual(readPoints('0 0\n100 0\n100 50'), pts);
  assert.deepEqual(readPoints('x=0 y=0, x=100 y=0, x=100 y=50'), pts);
  assert.deepEqual(readPoints('-5.5 1e2, +3 .5'), [[-5.5, 100], [3, 0.5]]);
  assert.throws(() => readPoints('0 0, 100'), /3 numbers: every point needs an x and a y/);
  assert.throws(() => readPoints('0 0, @100,0'), /relative points with @ or < are not taken/);
  assert.throws(() => readPoints('0 0'), /at least two points/);
  const w = cadWindow();
  const { ctx } = await desktop([w.surface]);
  const outline = await change('cad_line', { points: '0 0, 80 0, 80 10, 10 10, 10 60, 0 60', closed: true }, ctx());
  assert.equal(outline.line.what, 'Draw 6 lines joining 0, 0; 80, 0; 80, 10; 10, 10; 10, 60; 0, 60, and back to the first');
  assert.equal(ents(w).length, 6);
  const last = ents(w)[5];
  assert.ok(last.type === 'line' && last.a.x === 0 && last.a.y === 60 && last.b.x === 0 && last.b.y === 0, 'the last joins back to the first');
  const poly = await change('cad_line', { points: '0 0, 80 0, 80 10, 10 10, 10 60, 0 60', closed: true, polyline: 'true' }, ctx());
  assert.match(poly.line.what, /^Draw a closed polyline joining 0, 0; 80, 0;/);
  const p = ents(w)[6];
  assert.ok(p.type === 'poly' && p.closed && p.pts.length === 6 && p.bulges.every(b => b === 0));
  await refused(tool('cad_line').describe!(argsOf('cad_line', { points: '5 5, 5 5' }), ctx()), /all in one place/);
  await refused(tool('cad_line').describe!(argsOf('cad_line', { points: '0 0, 9 9', closed: true }), ctx()), /closed shape needs at least three points/);
});

test('cad_arc and cad_circle: angles anticlockwise from pointing right; an arc past 360 wraps; refusals', async () => {
  const w = cadWindow();
  const { ctx } = await desktop([w.surface]);
  const arc = await change('cad_arc', { x: 10, y: 10, radius: 5, start_angle: 270, end_angle: 90 }, ctx());
  assert.equal(arc.line.what, 'Draw an arc of radius 5 mm round 10, 10, from 270° anticlockwise to 90°');
  const a = ents(w)[0];
  assert.ok(a.type === 'arc' && near(a.a0, (3 * Math.PI) / 2) && near(a.a1, (5 * Math.PI) / 2), JSON.stringify(a));
  await change('cad_arc', { x: 0, y: 0, radius: 2 }, ctx());
  const q = ents(w)[1];
  assert.ok(q.type === 'arc' && near(q.a0, 0) && near(q.a1, Math.PI / 2), 'a quarter from 0 to 90 when not given');
  await refused(tool('cad_arc').describe!(argsOf('cad_arc', { x: 0, y: 0, radius: 2, start_angle: 30, end_angle: 390 }), ctx()), /same angle: for a whole circle use cad_circle/);
  await refused(tool('cad_circle').describe!(argsOf('cad_circle', { x: 0, y: 0 }), ctx()), /diameter \(or radius\), above 0/);
  const byRadius = await change('cad_circle', { x: 3, y: 4, radius: 2.5 }, ctx());
  assert.equal(byRadius.line.what, 'Draw a circle 5 mm across (radius 2.5), its centre at 3, 4');
  // A number past what a drawing holds is refused by the schema, before the tool.
  assert.ok('error' in checkArgs(tool('cad_circle').parameters, { x: 2e6, y: 0, radius: 1 }));
});

// ---- Rectangles -----------------------------------------------------------------------------------------------------

test('cad_rect: by its corner (0 0 when not given) or its centre; rounded corners; refusals', async () => {
  const w = cadWindow();
  const { ctx } = await desktop([w.surface]);
  await change('cad_rect', { width: 60, height: 40, x: 10, y: 20, corner_radius: 5 }, ctx());
  const r = ents(w)[0];
  assert.ok(r.type === 'poly' && r.closed && r.pts.length === 8 && r.bulges.filter(b => near(b, QUARTER)).length === 4, 'rounded: CAD Draft\'s own rounded rectangle');
  const centred = await change('cad_rect', { width: 30, height: 10, at: 'centre', x: 0, y: 0 }, ctx());
  assert.equal(centred.line.what, 'Draw a rectangle 30 x 10 mm from -15, -5 to 15, 5');
  await refused(tool('cad_rect').describe!(argsOf('cad_rect', { width: 0, height: 5 }), ctx()), /width and a height above 0/);
  await refused(tool('cad_rect').describe!(argsOf('cad_rect', { width: 10, height: 6, corner_radius: 4 }), ctx()), /more than half the shorter side/);
  assert.ok('error' in checkArgs(tool('cad_rect').parameters, { width: 10, height: 10, at: 'middle' }), 'at is centre or corner');
});

// ---- Dimensions -----------------------------------------------------------------------------------------------------

test('cad_dimension: a dimensioned rectangle (width_and_height), horizontal, vertical, aligned, radius and diameter, on the Dimensions layer', async () => {
  const w = cadWindow();
  const { ctx } = await desktop([w.surface]);
  const c = ctx();
  const got = await card(c, ['cad_rect', { width: 120, height: 80 }], ['cad_dimension', { kind: 'width_and_height' }]);
  assert.equal(got.lines[1].what, 'Dimension the width (120 mm) under the rectangle from 0, 0 and its height (80 mm) on its right, 10 mm out (on the Dimensions layer)');
  assert.equal(w.steps(), 1, 'the rectangle and its dimensions: one step');
  const [wd, ht] = dims(w);
  assert.ok(wd.kind === 'linear' && wd.dir === 0 && near(wd.pts[2].y, -10) && wd.layer === 'Dimensions');
  assert.ok(ht.kind === 'linear' && near(ht.dir, Math.PI / 2) && near(ht.pts[2].x, 130));
  assert.deepEqual([dimLabel(wd), dimLabel(ht)], ['120', '80']);
  assert.ok(wd.h === 3.5 && wd.arrow === 2.5 && wd.dp === 2, 'the drawing\'s own sizes for dimensions');
  const top = await change('cad_dimension', { kind: 'horizontal', x1: 0, y1: 80, x2: 40, y2: 80, side: 'above', offset: 6 }, ctx());
  assert.equal(top.line.what, 'Dimension across from 0, 80 to 40, 80 (40 mm), 6 mm above (on the Dimensions layer)');
  assert.ok(near(dims(w)[2].pts[2].y, 86));
  await change('cad_dimension', { kind: 'vertical', x1: 0, y1: 0, x2: 0, y2: 80, side: 'left' }, ctx());
  assert.ok(near(dims(w)[3].pts[2].x, -10) && dimLabel(dims(w)[3]) === '80');
  await change('cad_dimension', { kind: 'aligned', x1: 0, y1: 0, x2: 30, y2: 40 }, ctx());
  assert.ok(dims(w)[4].kind === 'aligned' && dimLabel(dims(w)[4]) === '50');
  await change('cad_circle', { x: 60, y: 40, diameter: 22 }, ctx());
  const dia = await change('cad_dimension', { kind: 'diameter' }, ctx());
  assert.equal(dia.line.what, 'Dimension the diameter of the circle at 60, 40 (Ø22 mm), its number out at 45° (on the Dimensions layer)');
  assert.equal(dimLabel(dims(w)[5]), 'Ø22');
  await change('cad_dimension', { kind: 'radius', x: 0, y: 0, radius: 7, text: '<> TYP' }, ctx());
  assert.equal(dimLabel(dims(w)[6]), 'R7 TYP');
  await refused(tool('cad_dimension').describe!(argsOf('cad_dimension', { kind: 'horizontal', x1: 5, y1: 0, x2: 5, y2: 9 }), ctx()), /straight above each other.*Use vertical/);
  await refused(tool('cad_dimension').describe!(argsOf('cad_dimension', { kind: 'horizontal', x1: 0, y1: 0, x2: 5, y2: 0, side: 'left' }), ctx()), /above or below/);
  await refused(tool('cad_dimension').describe!(argsOf('cad_dimension', { kind: 'vertical' }), ctx()), /Give x1 y1 and x2 y2/);
  const empty = await desktop([cadWindow().surface]);
  await refused(tool('cad_dimension').describe!(argsOf('cad_dimension', { kind: 'radius' }), empty.ctx()), /no circle to dimension/);
  await refused(tool('cad_dimension').describe!(argsOf('cad_dimension', { kind: 'width_and_height' }), empty.ctx()), /no rectangle to dimension/);
});

// ---- Text and layers ------------------------------------------------------------------------------------------------

test('cad_text on the Text layer at the drawing\'s text height; cad_layer makes and picks layers (not an Undo step to pick one)', async () => {
  const w = cadWindow();
  const { ctx } = await desktop([w.surface]);
  const t = await change('cad_text', { text: 'PLATE 1\n3 mm steel', x: 50, y: 60, align: 'center' }, ctx());
  assert.equal(t.line.what, 'Write “PLATE 1 3 mm steel” with its middle at 50, 60 (on the Text layer)');
  const e = ents(w)[0];
  assert.ok(e.type === 'text' && e.layer === 'Text' && e.h === 5 && e.align === 'centre' && e.text === 'PLATE 1\n3 mm steel');
  const made = await change('cad_layer', { name: 'Holes', colour: 'Light Blue', line_type: 'centre' }, ctx());
  assert.equal(made.line.what, 'Make a new layer “Holes” (Light Blue, centre) and draw on it from now on');
  const holes = w.d().layers.find(l => l.name === 'Holes')!;
  assert.ok(holes.colour === '#40e0ff' && holes.lineType === 'centre' && w.d().current === 'Holes');
  await change('cad_circle', { x: 0, y: 0, diameter: 6 }, ctx());
  assert.equal(ents(w).at(-1)!.layer, 'Holes', 'shapes go on it');
  const steps = w.steps();
  const pick = await change('cad_layer', { name: 'geometry' }, ctx());
  assert.equal(pick.line.what, 'Draw on the layer “Geometry” from now on');
  assert.ok(w.d().current === 'Geometry' && w.steps() === steps, 'picking a layer is not an Undo step');
  await refused(tool('cad_layer').describe!(argsOf('cad_layer', { name: 'Cuts', colour: 'chartreuse' }), ctx()), /not a layer colour\. These are: white, magenta, light blue/);
  assert.equal(layerColour('gray'), '#c0c0c0');
  // A locked layer in use: nothing drawn on it, said before any card.
  w.lockCurrent();
  await refused(tool('cad_rect').describe!(argsOf('cad_rect', { width: 5, height: 5 }), ctx()), /The layer “Geometry” is locked/);
  await refused(tool('cad_layer').describe!(argsOf('cad_layer', { name: 'Geometry' }), ctx()), /is locked/);
});

// ---- Looking ----------------------------------------------------------------------------------------------------------

test('drawing_info and list_shapes: units, layers, items, size, fenced; list by layer, in parts', async () => {
  const w = cadWindow('mm', { name: 'plate.tcad', path: '/Documents/plate.tcad' });
  const { ctx } = await desktop([w.surface]);
  await card(ctx(), ['cad_rect', { width: 100, height: 50 }], ['cad_hole_pattern', { diameter: 6, inset: 10 }], ['cad_dimension', { kind: 'width_and_height' }]);
  const info = await tool('drawing_info').run({}, ctx());
  assert.equal(info.data!.from, 'drawing_info /Documents/plate.tcad');
  const text = info.data!.text;
  assert.match(text, /^Drawing: plate\.tcad in CAD Draft \(\/Documents\/plate\.tcad\)$/m);
  assert.match(text, /^Items: 7 \(1 Polyline, 4 Circle, 2 Dimension\)$/m);
  assert.match(text, /^Size: from -?[\d.]+, -1[\d.]+ to [\d.]+, [\d.]+ \([\d.]+ x [\d.]+ mm\)$/m);
  assert.match(text, /^Layers: Geometry \(in use: new shapes go on it, White, 5 items\); Construction \(Magenta, dashed, 0 items\); Dimensions \(Green, 2 items\); Text \(Yellow, 0 items\)$/m);
  assert.match(text, /^Text 5 mm high; dimension words 3\.5 mm, 2 decimal places$/m);
  assert.match(text, /^File: a CAD Draft drawing, not saved, 1 Undo step$/m);
  const list = await tool('list_shapes').run({}, ctx());
  assert.match(list.words, /^Items 1 to 7 of 7, sizes in millimetres \(x right, y up\)\.$/);
  const lines = list.data!.text.split('\n');
  assert.match(lines[0], /^#1 Polyline on layer Geometry; 4 points, closed; Length 300 mm; corners 0, 0; 100, 0; 100, 50; 0, 50$/);
  assert.match(lines[1], /^#2 Circle on layer Geometry; Centre 10, 10; Radius 3, diameter 6 mm;/);
  assert.match(lines[5], /^#6 Dimension on layer Dimensions; Linear dimension: 100;/);
  const only = await tool('list_shapes').run({ layer: 'Dimensions' }, ctx());
  assert.equal(only.data!.text.split('\n').length, 2);
  const part = await tool('list_shapes').run({ first: 6 }, ctx());
  assert.match(part.words, /^Items 6 to 7 of 7/);
  await assert.rejects(tool('list_shapes').run({ layer: 'Nope' }, ctx()), /no layer “Nope”\. Its layers are: Geometry, Construction, Dimensions, Text/);
  // A drawing's own words (a layer name, a text) are fenced as data; the harness's words stay its own.
  assert.ok(!/plate\.tcad \(/.test(info.words));
});

test('the plate saved as .tcad and opened again: the same rectangle, holes and dimensions', async () => {
  const w = cadWindow();
  const { ctx } = await desktop([w.surface]);
  await card(ctx(), ['cad_rect', { width: 100, height: 50 }], ['cad_hole_pattern', { diameter: 6, inset: 10 }], ['cad_dimension', { kind: 'width_and_height' }], ['cad_text', { text: 'PLATE', x: 0, y: 60 }]);
  const back = readTcad(writeTcad(w.d()));
  assert.equal(back.damaged + back.skipped, 0);
  assert.equal(back.drawing.units, 'mm');
  const strip = (es: Ent[]) => es.map(({ id: _id, ...rest }) => rest);
  assert.deepEqual(strip(back.drawing.ents), strip(w.d().ents));
  assert.deepEqual(back.drawing.ents.map(e => `${e.type}/${e.layer}`), ['poly/Geometry', 'circle/Geometry', 'circle/Geometry', 'circle/Geometry', 'circle/Geometry', 'dim/Dimensions', 'dim/Dimensions', 'text/Text']);
});

// ---- A run through the gate ---------------------------------------------------------------------------------------

function scripted(replies: string[], offered: string[][]): ToolModel {
  let at = 0;
  let n = 0;
  return {
    async turn(_system: string, _steps: Step[], tools: ToolDef[] | null, onText: (s: string) => void) {
      offered.push(tools ? tools.map(t => t.name) : []);
      const raw = replies[at++] ?? 'Done.';
      onText(textShown(raw));
      return { read: tools ? readText(raw, tools, () => `id_${++n}`) : { text: textShown(raw), calls: [], broken: null }, error: null };
    },
  };
}
const call = (name: string, args: object = {}) => `<tool_call>{"name":"${name}","arguments":${JSON.stringify(args)}}</tool_call>`;

test('a run: "a 100 x 50 plate with four 6 mm holes 10 mm in": open_app cad, then the CAD tools; the plate on ONE card, ONE Undo step', async () => {
  const { host, ctx, windows } = await desktop();
  const offered: string[][] = [];
  const cards: CardLine[][] = [];
  const r = await runTools({
    model: scripted([
      call('open_app', { app: 'cad' }),
      call('drawing_info'),
      call('cad_rect', { width: 100, height: 50 }) + call('cad_hole_pattern', { diameter: 6, inset: 10 }),
      'I drew a 100 x 50 mm plate with four 6 mm holes, 10 mm in from each corner.',
    ], offered),
    tools: offeredTools(host, 'device'), offer: () => offeredTools(host, 'device'),
    ctx: ctx(), system: 'SYS', history: [], question: 'draw a 100 x 50 plate with four 6 mm holes 10 mm in', mark: 'markmark',
    approve: async lines => (cards.push(lines), true),
  });
  assert.equal(r.ended, 'answered');
  assert.deepEqual(r.used, ['open_app', 'drawing_info', 'cad_rect', 'cad_hole_pattern']);
  assert.ok(!offered[0].includes('cad_rect'), 'no drawing open at first: no CAD tools');
  assert.ok(offered[1].includes('cad_rect') && offered[1].includes('drawing_info'), 'offered once CAD Draft is open');
  assert.equal(cards.length, 2);
  assert.deepEqual(cards[0].map(l => l.what), ['Open CAD Draft']);
  assert.deepEqual(cards[1].map(l => l.what.slice(0, 40)), ['Draw a rectangle 100 x 50 mm from 0, 0 t', 'Draw 4 holes 6 mm across, 10 mm in from ']);
  const w = windows[0];
  assert.equal(ents(w).length, 5);
  assert.equal(w.steps(), 1, 'the whole plate is one Undo step');
  assert.match(r.notes.find(n => n.tool === 'drawing_info')!.words, /It is in millimetres/);
});

test('cad_dimension: a size with no centre is the newest circle of that size; none of that size is refused, never 0,0', async () => {
  const w = cadWindow();
  const { ctx } = await desktop([w.surface]);
  const got = await card(ctx(), ['cad_circle', { x: 30, y: 20, diameter: 8 }], ['cad_circle', { x: 70, y: 20, diameter: 12 }], ['cad_dimension', { kind: 'diameter', diameter: 8 }]);
  assert.match(got.lines[2].what, /diameter of the circle at 30, 20 \(Ø8 mm\)/);
  const last = await change('cad_dimension', { kind: 'radius', radius: 6 }, ctx());
  assert.match(last.line.what, /radius of the circle at 70, 20 \(R6 mm\)/, 'the newest circle in the drawing, of that size');
  await refused(tool('cad_dimension').describe!(argsOf('cad_dimension', { kind: 'diameter', diameter: 5 }), ctx()), /not 5 mm across: give x and y/);
  const at = await change('cad_dimension', { kind: 'diameter', x: 1, y: 2, diameter: 5 }, ctx());
  assert.match(at.line.what, /circle at 1, 2 \(Ø5 mm\)/, 'x and y given: used as they are');
});

test('drawing_info: items counted on each layer in one pass', () => {
  const w = cadWindow();
  w.surface.apply({ op: 'circles', circles: [{ x: 0, y: 0, r: 1 }, { x: 5, y: 0, r: 1 }] }, {});
  const info = w.surface.info();
  assert.equal(info.layers.reduce((n, l) => n + l.items, 0), 2);
  assert.equal(info.layers.find(l => l.name === w.d().current)!.items, 2);
});

test('open_app on CAD Draft already showing a drawing uses that drawing, not a new empty window', async () => {
  const first = await desktop();
  await tool('open_app').run({ app: 'cad' }, first.ctx());
  const before = first.windows.length;
  const card = await tool('open_app').describe!({ app: 'cad' }, first.ctx());
  assert.match(card.what, /^Use CAD Draft, already open/);
  const r = await tool('open_app').run({ app: 'cad' }, first.ctx());
  assert.match(r.words, /already open, showing/);
  assert.equal(first.windows.length, before, 'no second window');
});
