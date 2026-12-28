// The Images and New picture tool groups (src/ai/tools/groups/images.ts): the shapes as small models write them
// (ai/tools/shapes.ts), colours by name (ai/tools/colours.ts), the percent places turned into pixels and drawn by
// Photo Editor's own shape drawing (apps/photoedit/shapes.ts, the tools' own), each tool's card and run against a
// stand-in picture, which picture a call reaches (Photo Editor before Pictures, which only shows), and a whole run
// through the gate with a scripted model: new_canvas, then the drawing tools offered in the next turn. The drawing
// itself on real canvases, Undo and the saved PNG are in the browser suite (test/browser-imagetools.mjs).
// No model is loaded.
// Run: node --test test/tools-images.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FileSystem } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';
import { GROUPS } from '../src/ai/tools/groups.ts';
import { offeredTools, toolList } from '../src/ai/tools/registry.ts';
import { readText, textShown, toolLines, type Step } from '../src/ai/tools/forms.ts';
import { runTools, type ToolModel } from '../src/ai/tools/run.ts';
import { checkArgs } from '../src/ai/tools/schema.ts';
import { ToolRefused, type CardLine, type ToolContext, type ToolDef, type ToolHost } from '../src/ai/tools/types.ts';
import type { ImageInfo, ImageJob, ImageSurface, JobResult } from '../src/ai/tools/surfaces.ts';
import { MOST_SHAPES, readShapes, shapesWords } from '../src/ai/tools/shapes.ts';
import { colourName, colourWords, countColours, namedColours, readColour } from '../src/ai/tools/colours.ts';
import { DRAW_HINT } from '../src/ai/tools/groups/images.ts';
import { autoWidth, paintShape, shapeInPixels, starPoints, type ShapeCanvas } from '../src/apps/photoedit/shapes.ts';
import { filterValues } from '../src/apps/photoedit/ai-surface.ts';
import { defaultValues } from '../src/apps/photoedit/filter-ui.ts';

const TOOLS = toolList();
const tool = (name: string) => TOOLS.find(t => t.name === name)!;
const refused = async (p: Promise<unknown>, words: RegExp) => assert.rejects(p, (e: unknown) => e instanceof ToolRefused && words.test(e.message));
const shapesOf = (text: string) => {
  const got = readShapes(text);
  assert.ok('shapes' in got, JSON.stringify(got));
  return got.shapes;
};
const errorOf = (text: string) => {
  const got = readShapes(text);
  assert.ok('error' in got, JSON.stringify(got));
  return got.error;
};

/** A stand-in picture: it keeps the jobs planned and done, and says what Photo Editor's own surface would. */
function picture(opts: { name?: string; path?: string | null; editable?: boolean; app?: string; width?: number; height?: number; refuse?: string } = {}) {
  const planned: ImageJob[] = [];
  const done: ImageJob[] = [];
  const info: ImageInfo = {
    width: opts.width ?? 1200, height: opts.height ?? 800,
    layers: [{ name: 'Background', visible: true, opacity: 1, mode: 'normal', locked: false, text: null, mask: false }, { name: 'OPEN', visible: true, opacity: 0.5, mode: 'multiply', locked: true, text: 'OPEN', mask: false }],
    active: 0, onMask: false, selection: null,
    colours: [{ hex: '#87ceeb', share: 0.5 }, { hex: '#86cdea', share: 0.1 }, { hex: '#e01010', share: 0.3 }, { hex: null, share: 0.09 }, { hex: '#00ff00', share: 0.01 }],
    bytes: 12_345, saved: false, undo: 3,
  };
  const surface: ImageSurface = {
    kind: 'image', app: opts.app ?? 'photoedit', editable: opts.editable ?? true,
    name: () => opts.name ?? 'Untitled.png', path: () => (opts.path === undefined ? null : opts.path),
    info: async () => info,
    picture: async () => ({ mime: 'image/png' as const, base64: 'iVBORw0KGgo=', width: 1024, height: Math.round((1024 * info.height) / info.width) }),
    plan(job): JobResult {
      planned.push(job);
      if (opts.refuse) return { ok: false, why: opts.refuse };
      return job.op === 'crop' ? { ok: true, places: 1, note: '960 × 640 pixels' } : { ok: true, places: 1 };
    },
    async apply(job) {
      if (opts.refuse) return { ok: false, why: opts.refuse };
      done.push(job);
      return { ok: true, places: 1, ...(job.op === 'shapes' ? { note: 'The text layer “OPEN” is pixels now.' } : {}) };
    },
  };
  return { surface, planned, done, info };
}

/** A desktop whose open windows hold `docs` (front first); opening Photo Editor adds a new picture in front. */
async function desktop(docs: ImageSurface[] = [], apps = [{ id: 'photoedit', title: 'Photo Editor' }, { id: 'photos', title: 'Pictures' }]) {
  const fs = new FileSystem(new MemoryStore());
  await fs.list('/');
  await fs.writeText('/Pictures/house.png', 'png');
  await fs.writeText('/System/secret.png', 'png', { hidden: true });
  const open = [...docs];
  const opened: Array<{ id: string; arg?: string }> = [];
  const host: ToolHost = {
    fs,
    apps: () => apps,
    frontApp: () => null,
    openedFrom: () => null,
    openApp: async (id, arg) => {
      opened.push({ id, arg });
      if (id === 'photoedit') open.unshift(picture().surface);
    },
    recycle: async () => [],
    documents: () => open,
  };
  const ctx = (signal = new AbortController().signal): ToolContext => ({ host, signal, readLimit: 4000 });
  return { fs, host, ctx, open, opened };
}

/** Asks a change's card, then runs it, as the gate does (the same arguments object for both). */
async function change(name: string, args: Record<string, string | number | boolean>, ctx: ToolContext): Promise<{ line: CardLine; words: string; ok: boolean }> {
  const line = await tool(name).describe!(args, ctx);
  const out = await tool(name).run(args, ctx);
  return { line, words: out.words, ok: out.ok };
}

// ---- The groups ---------------------------------------------------------------------------------------------------

test('the groups: New picture (new_canvas) and Images after the document groups, Help still last; descriptions short', () => {
  assert.deepEqual(GROUPS.map(g => g.name), ['Apps', 'Files', 'Documents', 'Sheet', 'PDF and Reader', 'New picture', 'Images', 'CAD', 'Saving', 'More tools', 'Help']);
  const by = (kind: string, group: string) => TOOLS.filter(t => t.kind === kind && t.group === group).map(t => t.name);
  assert.deepEqual(by('look', 'Images'), ['image_info', 'view_image']);
  assert.deepEqual(by('change', 'Images'), ['draw_shape', 'draw_text', 'fill_area', 'crop', 'resize', 'rotate', 'adjust', 'apply_filter', 'add_layer']);
  assert.deepEqual(by('change', 'New picture'), ['new_canvas']);
  for (const t of TOOLS) assert.ok(t.description.length <= 200, `${t.name}'s description is short (${t.description.length})`);
  // The browser models' line for draw_shape names the kinds and says the places are percent.
  const line = toolLines([tool('draw_shape')]);
  assert.match(line, /^- draw_shape\(shapes: text, path\?: text\): Draws shapes, one a line: rect\|ellipse x1 y1 x2 y2, circle x y r/);
  assert.match(line, /% from top left/);
});

test('a browser model is offered the drawing tools only while a picture is open; new_canvas always', async () => {
  const names = (tools: ToolDef[]) => [...new Set(tools.map(t => t.group))];
  const none = await desktop();
  assert.deepEqual(names(offeredTools(none.host, 'device')), ['Apps', 'Files', 'New picture', 'More tools', 'Help']);
  assert.ok(!names(offeredTools(none.host, 'runner')).includes('Images'));
  const one = await desktop([picture().surface]);
  assert.deepEqual(names(offeredTools(one.host, 'device')), ['Apps', 'Files', 'New picture', 'More tools', 'Help', 'Images']);
  const viewer = await desktop([picture({ app: 'photos', editable: false }).surface]);
  assert.ok(names(offeredTools(viewer.host, 'device')).includes('Images'), 'a picture in Pictures can be looked at');
});

// ---- Shapes as small models write them -----------------------------------------------------------------------------

test('shapes: one a line, kind then numbers then colours; percent places; the usual slips let off', () => {
  assert.deepEqual(shapesOf('rect 0 0 100 60 fill=skyblue\ncircle 80 20 10 fill=yellow'), [
    { kind: 'rect', points: [0, 0, 100, 60], fill: '#87ceeb', outline: null, width: null },
    { kind: 'circle', points: [80, 20], r: 10, fill: '#ffe000', outline: null, width: null },
  ]);
  // Commas, %, "fill = red", "fill: red", bare colours (fill then outline), two-word colours, other names for kinds.
  assert.deepEqual(shapesOf('rectangle 10%, 20%, 30%, 40% red black width=3')[0], { kind: 'rect', points: [10, 20, 30, 40], fill: '#e01010', outline: '#000000', width: 3 });
  assert.deepEqual(shapesOf('box 10 10 20 20 fill = sky blue outline: dark green')[0].fill, '#87ceeb');
  assert.deepEqual(shapesOf('box 10 10 20 20 fill = sky blue outline: dark green')[0].outline, '#006400');
  assert.deepEqual(shapesOf('oval 10 10 30 20 fill red')[0], { kind: 'ellipse', points: [10, 10, 30, 20], fill: '#e01010', outline: null, width: null });
  assert.equal(shapesOf('Circles 50 50 40 yellow outline black width=6')[0].outline, '#000000');
  // Keys for the numbers: x y w h, cx cy r; width with a height is the box's width, not the line's.
  assert.deepEqual(shapesOf('rect x=10 y=10 width=30 height=20 fill=#ff0000')[0].points, [10, 10, 40, 30]);
  assert.deepEqual(shapesOf('circle cx=80 cy=20 radius=10 fill=gold')[0], { kind: 'circle', points: [80, 20], r: 10, fill: '#ffd700', outline: null, width: null });
  assert.equal(shapesOf('circle cx=80 cy=20 r=10 width=5 outline=red')[0].width, 5);
  // Lines take their colour as the outline; a closed shape with no colour is black.
  assert.deepEqual(shapesOf('line 0 0 100 100 blue')[0], { kind: 'line', points: [0, 0, 100, 100], fill: null, outline: '#1e50dc', width: null });
  assert.deepEqual(shapesOf('rect 1 1 2 2')[0].fill, '#000000');
  // Triangles and polygons: corners in pairs; a star; a curve with a bend (15 when not given).
  assert.deepEqual(shapesOf('triangle 26 46 45 25 64 46 fill=brown')[0], { kind: 'polygon', points: [26, 46, 45, 25, 64, 46], fill: '#8b4513', outline: null, width: null });
  assert.equal(shapesOf('polygon 0 0 10 0 10 10 0 10 green')[0].points.length, 8);
  assert.deepEqual(shapesOf('star 50 50 30 gold')[0], { kind: 'star', points: [50, 50], r: 30, tips: 5, fill: '#ffd700', outline: null, width: null });
  assert.equal(shapesOf('star 50 50 30 6 gold')[0].tips, 6);
  assert.deepEqual(shapesOf('curve 32 62 68 62 colour=black width=8')[0], { kind: 'curve', points: [32, 62, 68, 62, 15], fill: null, outline: '#000000', width: 8 });
  assert.deepEqual(shapesOf('arc 32 62 68 62 -20')[0].points, [32, 62, 68, 62, -20]);
  // A circle given as a box is an ellipse; an ellipse given as a circle is a circle.
  assert.equal(shapesOf('circle 10 10 30 30')[0].kind, 'ellipse');
  assert.equal(shapesOf('ellipse 50 50 20')[0].kind, 'circle');
  // Several on a line split by ; or |, a "\n" written out, and none-colours.
  assert.equal(shapesOf('rect 0 0 10 10; circle 5 5 2 | line 0 0 1 1').length, 3);
  assert.equal(shapesOf('rect 0 0 10 10\\ncircle 5 5 2').length, 2);
  assert.deepEqual(shapesOf('circle 50 50 10 fill=none outline=red')[0].fill, null);
});

test('shapes given as JSON instead are read too', () => {
  const got = shapesOf('[{"type":"circle","cx":80,"cy":20,"r":10,"fill":"yellow"},{"shape":"rect","x":0,"y":60,"w":100,"h":40,"color":"green"},{"kind":"triangle","points":[[26,46],[45,25],[64,46]],"fill":"brown"}]');
  assert.deepEqual(got.map(s => s.kind), ['circle', 'rect', 'polygon']);
  assert.deepEqual(got[1].points, [0, 60, 100, 100]);
  assert.deepEqual(got[2].points, [26, 46, 45, 25, 64, 46]);
  assert.equal(shapesOf('{"shapes": [{"kind": "line", "x1": 0, "y1": 0, "x2": 50, "y2": 50}]}')[0].kind, 'line');
});

test('shapes: what cannot be drawn is refused in words that say how to write it (pixels, missing numbers, odd kinds, colours)', () => {
  assert.match(errorOf('rect 0 0 800 600 fill=blue'), /800 is past 100\. Places are percent of the picture \(0 to 100\), not pixels/);
  assert.match(errorOf('rect 10px 10px 50px 50px'), /percent of the picture \(0 to 100\), not pixels/);
  assert.match(errorOf('circle 50 50'), /a circle needs x y r .*Shapes go one a line: rect x1 y1 x2 y2/);
  assert.match(errorOf('blob 1 2 3'), /"blob" is not a kind of shape/);
  assert.match(errorOf('rect 0 0 10 10 fill=skyblu'), /"skyblu" is not a colour I know/);
  assert.match(errorOf('rect 0 0 10 10\ncircle 5 5'), /^Shape 2 of 2, "circle 5 5": a circle needs/);
  assert.match(errorOf('triangle 1 2 3 4'), /a triangle needs x1 y1 x2 y2 x3 y3/);
  assert.match(errorOf('polygon 1 2 3 4 5 6 7'), /in pairs/);
  assert.match(errorOf('rect 10 10 10 50'), /has no size/);
  assert.match(errorOf('line 5 5 5 5'), /same place/);
  assert.match(errorOf('circle 50 50 0'), /radius/);
  assert.match(errorOf('rect 0 0 10 10 fill=none outline=none'), /would not show/);
  assert.match(errorOf('line 0 0 10 10 width=500'), /width is in pixels, from 1 to 200/);
  assert.match(errorOf(''), /No shapes were given/);
  assert.match(errorOf(Array.from({ length: MOST_SHAPES + 1 }, () => 'rect 0 0 1 1').join('\n')), new RegExp(`at most ${MOST_SHAPES}`));
});

test('shapes for a card: named by their plain colours', () => {
  assert.equal(shapesWords(shapesOf('rect 0 0 100 60 fill=skyblue\ncircle 80 20 10 yellow outline=black\nline 0 0 1 1 red\ntriangle 1 1 2 2 3 1 orange\nrect 0 0 5 5 fill=none outline=navy')), 'a sky blue rectangle, a yellow circle with a black outline, a red line, an orange triangle, a rectangle outline in navy');
  assert.match(shapesWords(shapesOf(Array.from({ length: 9 }, () => 'dot 1 1 1').join('\n'))), /and 3 more$/);
});

// ---- Colours ----------------------------------------------------------------------------------------------------

test('colours: plain names first, the browser\'s names, hex; named back by the nearest plain name', () => {
  assert.equal(readColour('Sky Blue'), '#87ceeb');
  assert.equal(readColour('sky_blue'), '#87ceeb');
  assert.equal(readColour('brown'), '#8b4513', 'a roof brown, not the browser\'s reddish one');
  assert.equal(readColour('light gray'), '#d3d3d3');
  assert.equal(readColour('cornflowerblue'), '#6495ed');
  assert.equal(readColour('#FC0'), '#ffcc00');
  assert.equal(readColour('87ceeb'), '#87ceeb');
  assert.equal(readColour('none'), 'none');
  assert.equal(readColour('transparent'), 'none');
  assert.equal(readColour('bad'), null, 'a word of hex letters only is not hex without its #');
  assert.equal(readColour('blurple'), null);
  assert.equal(colourName('#86cdea'), 'sky blue');
  assert.equal(colourName('#fe0000'), 'red');
  assert.equal(colourName('#101010'), 'black');
  assert.equal(colourWords('#87ceeb'), 'sky blue');
  assert.equal(colourWords('#ff0000'), 'red (#ff0000)');
  assert.deepEqual(namedColours([{ hex: '#87ceeb', share: 0.5 }, { hex: '#86cdea', share: 0.1 }, { hex: '#e01010', share: 0.3 }, { hex: null, share: 0.09 }, { hex: '#00ff00', share: 0.01 }]).map(c => [c.name, Math.round(c.share * 100)]),
    [['sky blue', 60], ['red', 30], ['see-through', 9]]);
});

test('colours counted from a picture\'s pixels: alike ones together, see-through apart', () => {
  const data = new Uint8ClampedArray(4 * 10);
  for (let i = 0; i < 6; i++) data.set([135, 206, 235, 255], i * 4);
  for (let i = 6; i < 9; i++) data.set([224, 16, 16, 255], i * 4);
  data.set([0, 0, 0, 0], 36);
  const got = countColours(data);
  assert.deepEqual(got, [{ hex: '#87ceeb', share: 0.6 }, { hex: '#e01010', share: 0.3 }, { hex: null, share: 0.1 }]);
});

// ---- Percent into pixels, and the drawing (Photo Editor's own) -------------------------------------------------

test('percent places into pixels: x of the width, y of the height, a radius of the shorter side (a circle stays round)', () => {
  const [one] = shapesOf('circle 50 50 10 fill=red');
  assert.deepEqual(shapeInPixels(one, 800, 600), { kind: 'ellipse', pts: [340, 240, 460, 360], fill: '#e01010', outline: null, width: 4 });
  assert.deepEqual(shapeInPixels(shapesOf('rect 0 0 100 50')[0], 800, 600).pts, [0, 0, 800, 300]);
  assert.deepEqual(shapeInPixels(shapesOf('triangle 0 100 50 0 100 100')[0], 200, 100).pts, [0, 100, 100, 0, 200, 100]);
  assert.equal(autoWidth(800, 600), 4);
  assert.equal(autoWidth(4000, 3000), 20);
  assert.equal(autoWidth(100, 100), 2);
  // A curve's bend sags down whichever end it is drawn from (a smile), and bows up when below 0.
  for (const line of ['curve 30 60 70 60 20', 'curve 70 60 30 60 20']) {
    const c = shapeInPixels(shapesOf(line)[0], 1000, 1000);
    assert.equal(c.kind, 'curve');
    assert.ok(c.pts[3] > 600, `${line}: the pull is below the line (${c.pts[3]})`);
  }
  assert.ok(shapeInPixels(shapesOf('curve 30 60 70 60 -20')[0], 1000, 1000).pts[3] < 600);
  // A star: its points round the middle, the first straight up.
  const star = starPoints(100, 100, 50, 5);
  assert.equal(star.length, 20);
  assert.deepEqual([Math.round(star[0]), Math.round(star[1])], [100, 50]);
  assert.equal(shapeInPixels(shapesOf('star 50 50 25 6')[0], 400, 400).pts.length, 24);
});

/** A canvas that writes down what it is asked to draw. */
function recorder() {
  const calls: string[] = [];
  const c = {
    strokeStyle: '' as unknown, fillStyle: '' as unknown, lineWidth: 1, lineCap: 'butt' as CanvasLineCap, lineJoin: 'miter' as CanvasLineJoin,
    save: () => calls.push('save'), restore: () => calls.push('restore'), beginPath: () => calls.push('begin'),
    moveTo: (x: number, y: number) => calls.push(`move ${x} ${y}`), lineTo: (x: number, y: number) => calls.push(`line ${x} ${y}`),
    quadraticCurveTo: (a: number, b: number, x: number, y: number) => calls.push(`curve ${a} ${b} ${x} ${y}`),
    rect: (x: number, y: number, w: number, h: number) => calls.push(`rect ${x} ${y} ${w} ${h}`),
    ellipse: (x: number, y: number, rx: number, ry: number) => calls.push(`ellipse ${x} ${y} ${rx} ${ry}`),
    closePath: () => calls.push('close'),
    fill: () => calls.push(`fill ${c.fillStyle}`), stroke: () => calls.push(`stroke ${c.strokeStyle} ${c.lineWidth}`),
  };
  return { c: c as unknown as ShapeCanvas, calls };
}

test('the drawing: fill first, then the outline over its edge; the box it covers as the shape tools always worked it out', () => {
  const r = recorder();
  const box = paintShape(r.c, { kind: 'rect', pts: [30, 40, 10, 20], fill: '#ff0000', outline: '#000000', width: 4 });
  assert.deepEqual(r.calls, ['save', 'begin', 'rect 10 20 20 20', 'fill #ff0000', 'stroke #000000 4', 'restore']);
  // The Rectangle tool's box: from the corner less the line width, size plus twice the width, plus one.
  assert.deepEqual(box, { x: 6, y: 16, w: 29, h: 29 });
  const arrow = recorder();
  assert.deepEqual(paintShape(arrow.c, { kind: 'arrow', pts: [0, 0, 100, 0], fill: null, outline: '#123456', width: 2 }), { x: -12, y: -12, w: 125, h: 25 });
  assert.ok(arrow.calls.includes('fill #123456'), 'the arrow head in the line\'s colour');
  // The tools' plain shapes: an outline only, or a fill only.
  const plain = recorder();
  paintShape(plain.c, { kind: 'ellipse', pts: [0, 0, 10, 20], fill: null, outline: '#00ff00', width: 3 });
  assert.deepEqual(plain.calls, ['save', 'begin', 'ellipse 5 10 5 10', 'stroke #00ff00 3', 'restore']);
  const poly = recorder();
  paintShape(poly.c, { kind: 'polygon', pts: [0, 0, 10, 0, 5, 10], fill: '#ffffff', outline: null, width: 1 });
  assert.deepEqual(poly.calls, ['save', 'begin', 'move 0 0', 'line 10 0', 'line 5 10', 'close', 'fill #ffffff', 'restore']);
});

test('a filter\'s amount goes along its window\'s first slider, gently at first; none given: the window\'s own settings', () => {
  assert.deepEqual(filterValues('gaussian', null), defaultValues('gaussian'));
  assert.equal(filterValues('gaussian', 100).radius, 100);
  assert.ok(filterValues('gaussian', 15).radius < 5, 'a light blur');
  assert.equal(filterValues('pixelate', 100).size, 200);
  assert.equal(filterValues('vignette', 50).amount, 50, 'a vignette darkens from 0 up, step by step');
  assert.ok(Number.isInteger(filterValues('median', 40).radius));
  assert.ok(Number.isInteger(filterValues('noise', null).seed));
});

// ---- The tools on a stand-in picture -----------------------------------------------------------------------------

test('with no picture open: the drawing tools say to start one with new_canvas, or to open one', async () => {
  const { ctx } = await desktop();
  await refused(tool('draw_shape').describe!({ shapes: 'rect 0 0 10 10' }, ctx()), /No picture is open in Photo Editor\. Start one with new_canvas, or open a picture with open_file_in/);
  await refused(tool('image_info').run({}, ctx()), /No picture is open/);
  await refused(tool('crop').describe!({ x1: 0, y1: 0, x2: 50, y2: 50 }, ctx()), /new_canvas/);
});

test('draw_shape: one card for all the shapes, Photo Editor told the shapes in percent; a slip is refused before any card', async () => {
  const p = picture();
  const { ctx } = await desktop([p.surface]);
  const shapes = 'rect 0 0 100 70 fill=skyblue\nrect 0 70 100 100 fill=green\ncircle 82 18 9 fill=yellow\nrect 30 45 60 85 fill=red outline=black';
  const got = await change('draw_shape', { shapes }, ctx());
  assert.equal(got.line.what, 'Draw 4 shapes: a sky blue rectangle, a green rectangle, a yellow circle, a red rectangle with a black outline');
  assert.equal(got.line.where, 'the unsaved “Untitled.png” in Photo Editor');
  assert.equal(p.done.length, 1, 'one job');
  assert.equal(p.done[0].op === 'shapes' && p.done[0].shapes.length, 4);
  assert.match(got.words, /^Drew 4 shapes in “Untitled\.png”\. Everything allowed on this card is one step on Photo Editor's Undo \(Ctrl\+Z takes it back\)\. It is not saved yet: the person saves it\. The text layer “OPEN” is pixels now\.$/);
  await refused(tool('draw_shape').describe!({ shapes: 'rect 0 0 800 600' }, ctx()), /800 is past 100/);
  assert.equal(p.done.length, 1);
});

test('draw_text: the middle of the words at x y, 10% tall and black when not given; colours and outline read by name', async () => {
  const p = picture({ path: '/Pictures/house.png', name: 'house.png' });
  const { ctx } = await desktop([p.surface]);
  const got = await change('draw_text', { text: 'OPEN' }, ctx());
  assert.deepEqual(p.done[0], { op: 'text', text: 'OPEN', x: 50, y: 50, size: 10, colour: '#000000', outline: null, bold: false });
  assert.equal(got.line.what, 'Write “OPEN” in black, 10% of the picture\'s height, its middle at 50 50 (on a text layer of its own)');
  assert.equal(got.line.where, '/Pictures/house.png');
  const two = await change('draw_text', { text: 'SALE', x: 20, y: 80, size: 25, colour: 'white', outline: 'dark blue', bold: true }, ctx());
  assert.match(two.line.what, /^Write “SALE” in white with a dark blue outline, 25% .* at 20 80/);
  await refused(tool('draw_text').describe!({ text: '  ' }, ctx()), /no words/);
  await refused(tool('draw_text').describe!({ text: 'x', colour: 'blurple' }, ctx()), /“blurple” is not a colour I know/);
});

test('fill_area: round a point (the paint bucket) or the whole layer; x without y refused', async () => {
  const p = picture();
  const { ctx } = await desktop([p.surface]);
  assert.equal((await change('fill_area', { colour: 'sky blue', x: 50, y: 10 }, ctx())).line.what, 'Fill the area round 50 10 with sky blue');
  assert.deepEqual(p.done[0], { op: 'fill', x: 50, y: 10, colour: '#87ceeb', tolerance: 32 });
  assert.equal((await change('fill_area', { colour: '#00ff00' }, ctx())).line.what, 'Fill the layer in use with lime');
  await refused(tool('fill_area').describe!({ colour: 'red', x: 5 }, ctx()), /both x and y/);
  await refused(tool('fill_area').describe!({ colour: 'none' }, ctx()), /needs a colour/);
});

test('crop, resize, rotate, adjust, apply_filter, add_layer: their cards, and what Photo Editor is asked', async () => {
  const p = picture();
  const { ctx } = await desktop([p.surface]);
  assert.equal((await change('crop', { x1: 10, y1: 10, x2: 90, y2: 90 }, ctx())).line.what, 'Crop to the box 10 10 to 90 90 (percent of the picture)');
  // Resize keeps the shape when one side is given.
  const wide = await change('resize', { width: 600 }, ctx());
  assert.equal(wide.line.what, 'Resize the picture to 600 pixels wide (its shape kept)', 'the card says what was asked (an earlier job on the card may change the size)');
  assert.match(wide.words, /^Resized it to 600 × 400 pixels in/);
  assert.deepEqual(p.done.at(-1), { op: 'resize', width: 600, height: 400 });
  assert.deepEqual((await change('resize', { height: 200 }, ctx()), p.done.at(-1)), { op: 'resize', width: 300, height: 200 });
  assert.equal((await change('resize', { percent: 50 }, ctx())).line.what, 'Resize the picture to 50% of its size');
  assert.deepEqual(p.done.at(-1), { op: 'resize', width: 600, height: 400 });
  assert.deepEqual((await change('resize', { width: 100, height: 100 }, ctx()), p.done.at(-1)), { op: 'resize', width: 100, height: 100 });
  await refused(tool('resize').describe!({}, ctx()), /Give a width or a height/);
  const turn = await change('rotate', { turn: 'around' }, ctx());
  assert.equal(turn.line.what, 'Turn the picture round (half a turn)');
  assert.match(turn.words, /^Turned the picture round/);
  assert.equal((await change('rotate', { turn: 'flip_left_right' }, ctx())).line.what, 'Flip the picture left to right');
  assert.equal((await change('adjust', { brightness: 30, colour: -10 }, ctx())).line.what, 'Brightness +30, colour -10 on the layer in use');
  assert.deepEqual(p.done.at(-1), { op: 'adjust', brightness: 30, contrast: 0, colour: -10 });
  assert.equal((await change('apply_filter', { filter: 'sepia' }, ctx())).line.what, 'Apply Sepia to the layer in use');
  assert.equal((await change('apply_filter', { filter: 'blur', amount: 20 }, ctx())).line.what, 'Apply Gaussian blur (amount 20 of 100) to the layer in use');
  assert.deepEqual(p.done.at(-1), { op: 'filter', filter: 'blur', amount: 20 });
  // A layer's name is made unique among the picture's.
  assert.equal((await change('add_layer', { name: 'Background' }, ctx())).line.what, 'Add a new layer “Background 3” above the one in use (later drawing goes on it)');
  assert.equal((await change('add_layer', {}, ctx())).line.what, 'Add a new layer “Layer 3” above the one in use (later drawing goes on it)');
  // The schema keeps the names and numbers to what Photo Editor takes.
  assert.ok('error' in checkArgs(tool('rotate').parameters, { turn: 'sideways' }));
  assert.ok('error' in checkArgs(tool('apply_filter').parameters, { filter: 'oil paint' }));
  assert.ok('error' in checkArgs(tool('crop').parameters, { x1: 0, y1: 0, x2: 900, y2: 50 }));
  assert.ok('error' in checkArgs(tool('adjust').parameters, { brightness: 300 }));
});

test('which picture: Photo Editor\'s before one in Pictures (which only shows); by path; never one in System; Photo Editor\'s own refusals passed on', async () => {
  const viewer = picture({ app: 'photos', editable: false, name: 'house.png', path: '/Pictures/house.png', refuse: 'Pictures only shows pictures. To change this one, open it in Photo Editor first with open_file_in (app photoedit; the person is asked), then ask again.' });
  const editor = picture({ name: 'Untitled.png' });
  const both = await desktop([viewer.surface, editor.surface]);
  await change('crop', { x1: 0, y1: 0, x2: 50, y2: 50 }, both.ctx());
  assert.equal(editor.done.length, 1, 'the change went to Photo Editor, not the viewer in front');
  const only = await desktop([viewer.surface]);
  await refused(tool('crop').describe!({ x1: 0, y1: 0, x2: 50, y2: 50 }, only.ctx()), /Pictures only shows pictures\. To change this one, open it in Photo Editor first with open_file_in/);
  await refused(tool('crop').describe!({ x1: 0, y1: 0, x2: 50, y2: 50, path: '/Pictures/house.png' }, both.ctx()), /Pictures only shows pictures/);
  await refused(tool('image_info').run({ path: '/System/secret.png' }, both.ctx()), /./);
  const locked = picture({ refuse: 'The layer in use, “Background”, is locked.' });
  const l = await desktop([locked.surface]);
  await refused(tool('draw_shape').describe!({ shapes: 'rect 0 0 1 1' }, l.ctx()), /is locked/);
});

test('image_info: size, layers, colours by name, selection and file, fenced; for Pictures, how to change it', async () => {
  const p = picture({ name: 'house.png', path: '/Pictures/house.png' });
  const { ctx } = await desktop([p.surface]);
  const out = await tool('image_info').run({}, ctx());
  assert.equal(out.ok, true);
  assert.match(out.words, /^“house\.png”: Places for the drawing tools are percent of the picture: 0 0 is the top left, 100 100 the bottom right\.$/);
  const text = out.data!.text;
  assert.match(text, /^Picture: house\.png in Photo Editor \(\/Pictures\/house\.png\)$/m);
  assert.match(text, /^Size: 1200 × 800 pixels$/m);
  assert.match(text, /^File: PNG file, 12 KB, not saved, 3 Undo steps$/m);
  assert.match(text, /^Layers, bottom first: 1 Background \(in use\); 2 OPEN \(text: OPEN, locked, 50% opacity, multiply mode\)$/m);
  assert.match(text, /^Selection: none$/m);
  assert.match(text, /^Main colours: sky blue 60%, red 30%, see-through 9%$/m);
  const view = await desktop([picture({ app: 'photos', editable: false, name: 'house.png', path: '/Pictures/house.png' }).surface]);
  const seen = await tool('image_info').run({}, view.ctx());
  assert.match(seen.words, /which only shows pictures: to change it, open it in Photo Editor with open_file_in/);
  assert.ok(!/Undo step|Selection/.test(seen.data!.text), seen.data!.text);
});

test('new_canvas: a card, then a new Photo Editor window with a blank picture, and how to draw on it', async () => {
  const { ctx, opened, open } = await desktop();
  const got = await change('new_canvas', {}, ctx());
  assert.deepEqual(got.line, { what: 'Open a new 800 × 600 picture with a white background', where: 'a new Photo Editor window' });
  assert.deepEqual(opened, [{ id: 'photoedit', arg: 'canvas:800x600:#ffffff' }]);
  assert.equal(open.length, 1);
  assert.ok(got.ok);
  assert.ok(got.words.startsWith('Opened a new 800 × 600 picture in Photo Editor, “Untitled.png”, now in front. '));
  assert.ok(got.words.includes(DRAW_HINT), 'the shapes\' form is said once there is something to draw on');
  await change('new_canvas', { width: 400, height: 300, background: 'none' }, ctx());
  assert.equal(opened.at(-1)!.arg, 'canvas:400x300:clear');
  await change('new_canvas', { background: 'sky blue' }, ctx());
  assert.equal(opened.at(-1)!.arg, 'canvas:800x600:#87ceeb');
  await refused(tool('new_canvas').describe!({ width: 10_000, height: 10_000 }, ctx()), /more than Photo Editor holds/);
  const bare = await desktop([], [{ id: 'photos', title: 'Pictures' }]);
  await refused(tool('new_canvas').describe!({}, bare.ctx()), /Photo Editor is not on this desktop/);
});

test('the jobs of one card carry one card mark to Photo Editor (one Undo step); the next card, another', async () => {
  const p = picture();
  const marks: unknown[] = [];
  const apply = p.surface.apply;
  p.surface.apply = async (job, signal, card) => (marks.push(card), apply(job, signal));
  const d = await desktop([p.surface]);
  const ctx = d.ctx();
  const jobs: Array<[string, Record<string, string | number>]> = [['fill_area', { colour: 'red' }], ['rotate', { turn: 'right' }]];
  const args = jobs.map(([, a]) => ({ ...a }));
  // As the gate does: every card line first, then each run.
  for (let i = 0; i < jobs.length; i++) await tool(jobs[i][0]).describe!(args[i], ctx);
  for (let i = 0; i < jobs.length; i++) await tool(jobs[i][0]).run(args[i], ctx);
  await change('rotate', { turn: 'left' }, ctx);
  assert.equal(marks[0], marks[1]);
  assert.ok(marks[0] && marks[2] && marks[2] !== marks[0]);
});

// ---- A run through the gate ----------------------------------------------------------------------------------------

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

test('a run: "draw a red house with a blue sky and a sun": new_canvas, then the drawing tools in the next turn, a card for each job', async () => {
  const { host, ctx, open } = await desktop();
  const offered: string[][] = [];
  const cards: CardLine[][] = [];
  const r = await runTools({
    model: scripted([
      call('new_canvas', {}),
      call('draw_shape', { shapes: 'rect 0 0 100 70 fill=skyblue\nrect 0 70 100 100 fill=green\ncircle 82 18 9 fill=yellow\nrect 30 45 60 85 fill=red\ntriangle 26 46 45 25 64 46 fill=brown' }) + call('draw_text', { text: 'Home', x: 45, y: 92, size: 6, colour: 'white' }),
      'I drew a red house under a blue sky with a yellow sun.',
    ], offered),
    tools: offeredTools(host, 'device'), offer: () => offeredTools(host, 'device'),
    ctx: ctx(), system: 'SYS', history: [], question: 'draw a red house with a blue sky and a sun', mark: 'markmark',
    approve: async lines => (cards.push(lines), true),
  });
  assert.equal(r.ended, 'answered');
  assert.deepEqual(r.used, ['new_canvas', 'draw_shape', 'draw_text']);
  assert.ok(offered[0].includes('new_canvas') && !offered[0].includes('draw_shape'), 'nothing open at first: no drawing tools');
  assert.ok(offered[1].includes('draw_shape'), 'the turn after new_canvas is offered them');
  assert.equal(cards.length, 2, 'one card per turn of changes');
  assert.equal(cards[1].length, 2, 'the shapes and the words on one card');
  assert.match(cards[1][0].what, /^Draw 5 shapes: a sky blue rectangle, a green rectangle, a yellow circle, a red rectangle, a brown triangle$/);
  assert.equal(open.length, 1);
});
