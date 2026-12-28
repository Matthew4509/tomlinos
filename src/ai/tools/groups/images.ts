// The Images group: a picture open in Photo Editor (or, to look at only, in Pictures). Look: image_info (every model)
// and view_image (the picture itself, only to a model that reads pictures). Change (a card
// first): draw_shape, draw_text, fill_area, crop, resize, rotate, adjust, apply_filter, add_layer. Every job goes
// through Photo Editor's own code by its surface (apps/photoedit/ai-surface.ts) and is ONE step on its Undo; nothing
// is saved: the person saves. And the New picture group: new_canvas, which opens a new blank picture in Photo Editor,
// offered even while no picture is open (it is how a drawing starts), so a small model sees the drawing tools only
// once there is a picture to draw on.
//
// Places are percent of the picture, 0 to 100 from its top left, in every drawing tool and crop: a small model then
// needs neither the picture's size nor any sums ("a sun top right" is 80 20), the same words draw the same scene on
// any picture, and a number past 100 is plainly a pixel slip, which the refusal says. Sizes of the whole picture
// (resize, new_canvas) are in pixels, as people give them.
import { formatSize, plural } from '../../../core/format.ts';
import { colourWords, namedColours, readColour } from '../colours.ts';
import { appTitle, documentFor, documentForCard, named, openOf, plainWords, whereOf } from '../opendoc.ts';
import { readShapes, SHAPES_HELP, shapesWords } from '../shapes.ts';
import { IMAGE_FILTERS, TURNS, type ImageJob, type ImageSurface, type Turn } from '../surfaces.ts';
import { ToolRefused, type ArgSchema, type Args, type ToolContext, type ToolDef, type ToolGroup } from '../types.ts';

const PATH = { type: 'string', description: 'Its file (front picture if not given)', maxLength: 1024 } as const;
const PERCENT = (what: string): ArgSchema => ({ type: 'number', description: `${what}, % (0-100)`, minimum: 0, maximum: 100 });
const COLOUR = (what: string): ArgSchema => ({ type: 'string', description: `${what}: a name like red, or #87ceeb`, maxLength: 40 });

/** Said after new_canvas (and with every shape refused): how to draw, when the model needs it, not in every tool list. */
export const DRAW_HINT = `To draw use draw_shape, draw_text and fill_area. ${SHAPES_HELP}`;

const NO_PICTURE = 'No picture is open in Photo Editor. Start one with new_canvas, or open a picture with open_file_in (app photoedit); the person is asked either way.';
const editable = (s: ImageSurface) => s.editable;

/** The picture a change works on: in Photo Editor (the one in front, or by its path). */
async function pictureFor(args: Args, ctx: ToolContext, card: boolean): Promise<ImageSurface> {
  if (!openOf(ctx.host, 'image').length && !(args.path !== undefined && String(args.path).trim())) throw new ToolRefused(NO_PICTURE);
  return card ? documentForCard(args, ctx, 'image', editable) : documentFor(args, ctx, 'image', editable);
}

function colourArg(args: Args, name: string, fallback: string | null, none = false): string | null {
  const raw = args[name];
  if (raw === undefined) return fallback;
  const c = readColour(String(raw));
  if (c === null) throw new ToolRefused(`“${plainWords(String(raw)).slice(0, 40)}” is not a colour I know. Use a plain name like red, sky blue or dark green, or hex like #87ceeb.`);
  if (c === 'none') {
    if (!none) throw new ToolRefused(`${name} needs a colour (not none).`);
    return null;
  }
  return c;
}

const num = (args: Args, name: string, fallback: number) => (args[name] === undefined ? fallback : Number(args[name]));
const pct = (n: number) => `${Math.round(n * 10) / 10}`;
const signed = (n: number) => (n > 0 ? `+${n}` : `${n}`);

const TURN_WORDS: Record<Turn, string> = {
  right: 'Rotate the picture a quarter turn right', left: 'Rotate the picture a quarter turn left', around: 'Turn the picture round (half a turn)',
  flip_left_right: 'Flip the picture left to right', flip_upside_down: 'Flip the picture upside down',
};
const FILTER_WORDS: Record<string, string> = {
  greyscale: 'Greyscale', sepia: 'Sepia', invert: 'Invert colours', blur: 'Gaussian blur', motion_blur: 'Motion blur', sharpen: 'Sharpen',
  reduce_noise: 'Reduce noise', add_noise: 'Add noise', pixelate: 'Pixelate', emboss: 'Emboss', find_edges: 'Find edges', vignette: 'Vignette',
};

/** The job a change tool asks for, with its card's words. Everything checked here runs again at run time. */
async function jobOf(name: string, args: Args, doc: ImageSurface): Promise<{ job: ImageJob; what: string; done: string }> {
  switch (name) {
    case 'draw_shape': {
      const got = readShapes(String(args.shapes ?? ''));
      if ('error' in got) throw new ToolRefused(plainWords(got.error));
      const n = got.shapes.length;
      return { job: { op: 'shapes', shapes: got.shapes }, what: n === 1 ? `Draw ${shapesWords(got.shapes)}` : `Draw ${n} shapes: ${shapesWords(got.shapes)}`, done: `Drew ${plural(n, 'shape')}` };
    }
    case 'draw_text': {
      const text = String(args.text ?? '').trim();
      if (!text) throw new ToolRefused('There are no words to write.');
      const colour = colourArg(args, 'colour', '#000000')!;
      const outline = colourArg(args, 'outline', null, true);
      const [x, y, size] = [num(args, 'x', 50), num(args, 'y', 50), num(args, 'size', 10)];
      const words = plainWords(text).slice(0, 60);
      return {
        job: { op: 'text', text, x, y, size, colour, outline, bold: args.bold === true },
        what: `Write “${words}” in ${colourWords(colour)}${outline ? ` with a ${colourWords(outline)} outline` : ''}, ${pct(size)}% of the picture's height, its middle at ${pct(x)} ${pct(y)} (on a text layer of its own)`,
        done: `Wrote “${words}” on a text layer of its own`,
      };
    }
    case 'fill_area': {
      const colour = colourArg(args, 'colour', null)!;
      const whole = args.x === undefined || args.y === undefined;
      if (whole && (args.x !== undefined || args.y !== undefined)) throw new ToolRefused('Give both x and y (the point whose area is filled), or neither (the whole layer).');
      const tolerance = num(args, 'tolerance', 32);
      return {
        job: { op: 'fill', x: whole ? null : Number(args.x), y: whole ? null : Number(args.y), colour, tolerance },
        what: whole ? `Fill the layer in use with ${colourWords(colour)}` : `Fill the area round ${pct(Number(args.x))} ${pct(Number(args.y))} with ${colourWords(colour)}`,
        done: whole ? 'Filled the layer' : 'Filled the area',
      };
    }
    case 'crop': {
      const [x1, y1, x2, y2] = ['x1', 'y1', 'x2', 'y2'].map(k => Number(args[k]));
      return { job: { op: 'crop', x1, y1, x2, y2 }, what: `Crop to the box ${pct(x1)} ${pct(y1)} to ${pct(x2)} ${pct(y2)} (percent of the picture)`, done: 'Cropped the picture' };
    }
    case 'resize': {
      const info = await doc.info();
      if (!info.width || !info.height) throw new ToolRefused('The picture has no size yet.');
      let w: number, h: number;
      if (args.width !== undefined && args.height !== undefined) [w, h] = [Number(args.width), Number(args.height)];
      else if (args.width !== undefined) [w, h] = [Number(args.width), Math.max(1, Math.round((info.height * Number(args.width)) / info.width))];
      else if (args.height !== undefined) [w, h] = [Math.max(1, Math.round((info.width * Number(args.height)) / info.height)), Number(args.height)];
      else if (args.percent !== undefined) [w, h] = [Math.max(1, Math.round((info.width * Number(args.percent)) / 100)), Math.max(1, Math.round((info.height * Number(args.percent)) / 100))];
      else throw new ToolRefused('Give a width or a height in pixels (the shape is kept), both, or a percent of the size now.');
      // The card says what was asked, not sizes worked out now: an earlier job on the same card (a crop) changes them.
      const what = args.width !== undefined && args.height !== undefined ? `to ${w} × ${h} pixels`
        : args.width !== undefined ? `to ${w} pixels wide (its shape kept)` : args.height !== undefined ? `to ${h} pixels high (its shape kept)` : `to ${pct(Number(args.percent))}% of its size`;
      return { job: { op: 'resize', width: w, height: h }, what: `Resize the picture ${what}`, done: `Resized it to ${w} × ${h} pixels` };
    }
    case 'rotate': {
      const turn = String(args.turn) as Turn;
      return { job: { op: 'rotate', turn }, what: TURN_WORDS[turn], done: TURN_WORDS[turn].replace(/^Rotate/, 'Rotated').replace(/^Turn/, 'Turned').replace(/^Flip/, 'Flipped') };
    }
    case 'adjust': {
      const [brightness, contrast, colour] = ['brightness', 'contrast', 'colour'].map(k => num(args, k, 0));
      const parts = [['Brightness', brightness], ['contrast', contrast], ['colour', colour]].filter(([, v]) => v).map(([k, v]) => `${k} ${signed(v as number)}`);
      const said = parts.join(', ').replace(/^./, c => c.toUpperCase());
      return { job: { op: 'adjust', brightness, contrast, colour }, what: `${said || 'Brightness, contrast and colour 0'} on the layer in use`, done: `Changed ${parts.join(', ') || 'nothing'}` };
    }
    case 'apply_filter': {
      const filter = String(args.filter) as (typeof IMAGE_FILTERS)[number];
      const amount = args.amount === undefined ? null : Number(args.amount);
      return { job: { op: 'filter', filter, amount }, what: `Apply ${FILTER_WORDS[filter]}${amount !== null && !['greyscale', 'sepia', 'invert'].includes(filter) ? ` (amount ${amount} of 100)` : ''} to the layer in use`, done: `Applied ${FILTER_WORDS[filter]}` };
    }
    default: {
      const layer = String(args.name ?? '').trim().replace(/\s+/g, ' ').slice(0, 60);
      const info = await doc.info();
      const taken = new Set(info.layers.map(l => l.name));
      let pick = layer;
      for (let n = info.layers.length + 1; !pick || taken.has(pick); n++) pick = layer ? `${layer} ${n}` : `Layer ${n}`;
      return { job: { op: 'layer', name: pick }, what: `Add a new layer “${plainWords(pick)}” above the one in use (later drawing goes on it)`, done: `Added the layer “${plainWords(pick)}”; drawing goes on it now` };
    }
  }
}

/** The card a change is asked on: all the jobs allowed on one card are one step on Photo Editor's Undo. */
const cards = new WeakMap<ToolContext, { token: object; open: boolean }>();
const onCard = new WeakMap<Args, { token: object; open: boolean }>();
/** The card a change asked for now goes on: the one taking jobs, or a new one once a job of the last has run. */
function cardFor(ctx: ToolContext): { token: object; open: boolean } {
  let c = cards.get(ctx);
  if (!c?.open) cards.set(ctx, (c = { token: {}, open: true }));
  return c;
}

function changeTool(def: Omit<ToolDef, 'group' | 'kind' | 'describe' | 'run'>): ToolDef {
  return {
    ...def, group: 'Images', kind: 'change',
    async describe(args, ctx) {
      const doc = await pictureFor(args, ctx, true);
      const { job, what } = await jobOf(def.name, args, doc);
      const plan = doc.plan(job);
      if (!plan.ok) throw new ToolRefused(plainWords(plan.why));
      onCard.set(args, cardFor(ctx));
      return { what, where: whereOf(doc, ctx) };
    },
    async run(args, ctx) {
      const doc = await pictureFor(args, ctx, false);
      const { job, done } = await jobOf(def.name, args, doc);
      const card = onCard.get(args) ?? cardFor(ctx);
      card.open = false;
      const got = await doc.apply(job, ctx.signal, card.token);
      if (!got.ok) return { ok: false, words: `Not done: ${plainWords(got.why)}` };
      return { ok: true, words: `${done} in ${named(doc)}. Everything allowed on this card is one step on ${appTitle(doc, ctx)}'s Undo (Ctrl+Z takes it back). It is not saved yet: the person saves it.${got.note ? ` ${plainWords(got.note)}` : ''}` };
    },
  };
}

const imageInfo: ToolDef = {
  name: 'image_info', group: 'Images', kind: 'look',
  description: 'Says the open picture\'s size, layers, main colours by name, selection and file. Use it to check a drawing: places are percent, 0 0 top left.',
  parameters: { type: 'object', properties: { path: PATH } },
  async run(args, ctx) {
    if (!openOf(ctx.host, 'image').length && !(args.path !== undefined && String(args.path).trim())) throw new ToolRefused(NO_PICTURE);
    const doc = await documentFor(args, ctx, 'image');
    const info = await doc.info();
    const app = appTitle(doc, ctx);
    const lines: string[] = [];
    const file = doc.path();
    const kind = file ? (/\.([a-z0-9]+)$/i.exec(file)?.[1] ?? '').toUpperCase() : '';
    lines.push(`Picture: ${doc.name()} in ${app}${file ? ` (${file})` : ' (never saved)'}`);
    lines.push(info.width ? `Size: ${info.width} × ${info.height} pixels` : 'Size: not known (the picture is not showing)');
    lines.push(`File: ${file ? `${kind ? `${kind} file` : 'file'}${info.bytes !== null ? `, ${formatSize(info.bytes)}` : ''}` : 'none yet'}${doc.editable ? `, ${info.saved ? 'saved' : 'not saved'}, ${plural(info.undo, 'Undo step')}` : ''}`);
    if (info.layers.length) {
      lines.push(`Layers, bottom first: ${info.layers.map((l, i) => {
        const about = [
          l.text !== null ? `text: ${l.text.replace(/\s+/g, ' ').slice(0, 60)}` : '', i === info.active ? (info.onMask ? 'in use: its mask' : 'in use') : '',
          l.visible ? '' : 'hidden', l.locked ? 'locked' : '', l.opacity < 1 ? `${Math.round(l.opacity * 100)}% opacity` : '', l.mode !== 'normal' ? `${l.mode} mode` : '', l.mask ? 'with a mask' : '',
        ].filter(Boolean);
        return `${i + 1} ${l.name}${about.length ? ` (${about.join(', ')})` : ''}`;
      }).join('; ')}`);
    }
    if (doc.editable) {
      const s = info.selection;
      lines.push(s && info.width ? `Selection: a box from ${pct((s.x / info.width) * 100)} ${pct((s.y / info.height) * 100)} to ${pct(((s.x + s.w) / info.width) * 100)} ${pct(((s.y + s.h) / info.height) * 100)} (${s.w} × ${s.h} pixels); changes stay inside it` : 'Selection: none');
    }
    const colours = namedColours(info.colours);
    if (colours.length) lines.push(`Main colours: ${colours.map(c => `${c.name} ${Math.round(c.share * 100)}%`).join(', ')}`);
    const note = doc.editable ? ' Places for the drawing tools are percent of the picture: 0 0 is the top left, 100 100 the bottom right.' : ` It is shown in ${app}, which only shows pictures: to change it, open it in Photo Editor with open_file_in (app photoedit).`;
    return { ok: true, words: `${named(doc)}:${note}`, data: { from: `image_info ${file ?? doc.name()}`, text: lines.join('\n') } };
  },
};

/** Said by view_image to a model that cannot read pictures (it is not offered one, but a call may still come). */
export const CANNOT_SEE = 'This model cannot look at pictures here (only a Local runner started with the model\'s picture file can). Use image_info instead: it says the size, layers and main colours by name.';

const viewImage: ToolDef = {
  name: 'view_image', group: 'Images', kind: 'look', needsPictures: true,
  description: 'Shows you the open picture itself (made smaller), to look at what it shows. One picture a call; use image_info for sizes and layers.',
  parameters: { type: 'object', properties: { path: PATH } },
  async run(args, ctx) {
    if (!ctx.host.seesPictures?.()) return { ok: false, words: CANNOT_SEE };
    if (!openOf(ctx.host, 'image').length && !(args.path !== undefined && String(args.path).trim())) throw new ToolRefused(NO_PICTURE);
    const doc = await documentFor(args, ctx, 'image');
    const info = await doc.info();
    const pic = await doc.picture();
    if (!pic) return { ok: false, words: `${named(doc)} is not showing, or the browser will not let it be read. Use image_info instead.` };
    const file = doc.path();
    const smaller = info.width && (pic.width < info.width || pic.height < info.height) ? `, made smaller from ${info.width} × ${info.height}` : '';
    return {
      ok: true,
      words: `${named(doc)} in ${appTitle(doc, ctx)}, as it shows (every layer together${smaller}). Look at it below; places are percent of the picture, 0 0 top left.`,
      picture: { ...pic, from: `view_image ${file ?? doc.name()}` },
    };
  },
};

const drawShape = changeTool({
  name: 'draw_shape',
  description: 'Draws shapes, one a line: rect|ellipse x1 y1 x2 y2, circle x y r, line|curve x1 y1 x2 y2, triangle x1 y1 x2 y2 x3 y3, star x y r, then fill=red outline=black. Numbers: % from top left.',
  parameters: {
    type: 'object',
    properties: { shapes: { type: 'string', description: 'Also: arrow x1 y1 x2 y2, polygon x y x y x y, curve\'s 5th number its bend (above 0 sags down), width=PIXELS. Later lines go on top.', maxLength: 8000 }, path: PATH },
    required: ['shapes'],
  },
});

const drawText = changeTool({
  name: 'draw_text',
  description: 'Writes words on the open picture on a text layer: x y the middle of the words in % (0 0 top left), size in % of its height (10 when not given), colour like red.',
  parameters: {
    type: 'object',
    properties: {
      text: { type: 'string', description: 'The words (a new line for each line)', maxLength: 500 },
      x: PERCENT('Where the middle of the words goes across (50 when not given)'), y: PERCENT('Where the middle of the words goes down (50 when not given)'),
      size: { type: 'number', description: 'How tall the letters are, in percent of the picture\'s height (10 when not given)', minimum: 1, maximum: 100 },
      colour: COLOUR('The letters\' colour (black when not given)'), outline: COLOUR('Optional: an outline round the letters'),
      bold: { type: 'boolean', description: 'Bold letters' }, path: PATH,
    },
    required: ['text'],
  },
});

const fillArea = changeTool({
  name: 'fill_area',
  description: 'Fills with a colour the area of one colour round x y (in %, as the paint bucket does), or the whole layer in use when no x y is given.',
  parameters: {
    type: 'object',
    properties: {
      colour: COLOUR('The colour to fill with'), x: PERCENT('The point across'), y: PERCENT('The point down'),
      tolerance: { type: 'integer', description: 'How different a colour may be and still be filled, 0 to 255 (32 when not given)', minimum: 0, maximum: 255 }, path: PATH,
    },
    required: ['colour'],
  },
});

const crop = changeTool({
  name: 'crop',
  description: 'Crops the open picture to a box: x1 y1 (top left corner) and x2 y2 (bottom right corner), in % of the picture.',
  parameters: { type: 'object', properties: { x1: PERCENT('The box\'s left side'), y1: PERCENT('The box\'s top'), x2: PERCENT('The box\'s right side'), y2: PERCENT('The box\'s bottom'), path: PATH }, required: ['x1', 'y1', 'x2', 'y2'] },
});

const resize = changeTool({
  name: 'resize',
  description: 'Resizes the open picture: width or height in pixels (its shape is kept when only one is given), both, or percent of its size now.',
  parameters: {
    type: 'object',
    properties: {
      width: { type: 'integer', description: 'The new width in pixels', minimum: 1, maximum: 20_000 }, height: { type: 'integer', description: 'The new height in pixels', minimum: 1, maximum: 20_000 },
      percent: { type: 'number', description: 'Or: the new size as a percent of the size now (50 halves it)', minimum: 1, maximum: 1000 }, path: PATH,
    },
  },
});

const rotate = changeTool({
  name: 'rotate',
  description: 'Turns the open picture a quarter turn right or left, or round (half a turn), or flips it left to right or upside down.',
  parameters: { type: 'object', properties: { turn: { type: 'string', enum: TURNS, description: 'right, left, around, flip_left_right or flip_upside_down' }, path: PATH }, required: ['turn'] },
});

const LEVEL = (what: string): ArgSchema => ({ type: 'integer', description: `${what}, -100 to 100 (0: no change)`, minimum: -100, maximum: 100 });
const adjust = changeTool({
  name: 'adjust',
  description: 'Changes the brightness, contrast and colour strength of the layer in use, each -100 to 100 (0 no change), as Colours › Brightness and contrast does.',
  parameters: { type: 'object', properties: { brightness: LEVEL('Lighter above 0, darker below'), contrast: LEVEL('More contrast above 0'), colour: LEVEL('Stronger colours above 0, greyer below'), path: PATH } },
});

const applyFilter = changeTool({
  name: 'apply_filter',
  description: 'Applies a filter to the layer in use: greyscale, sepia, invert, blur, motion_blur, sharpen, reduce_noise, add_noise, pixelate, emboss, find_edges or vignette.',
  parameters: {
    type: 'object',
    properties: { filter: { type: 'string', enum: IMAGE_FILTERS, description: 'Which filter' }, amount: { type: 'integer', description: 'Optional: how strong, 1 to 100 (the filter window\'s usual when not given)', minimum: 1, maximum: 100 }, path: PATH },
    required: ['filter'],
  },
});

const addLayer = changeTool({
  name: 'add_layer',
  description: 'Adds a new empty layer above the one in use, as Layer › New layer does; drawing goes on it from then on.',
  parameters: { type: 'object', properties: { name: { type: 'string', description: 'Optional: the layer\'s name', maxLength: 60 }, path: PATH } },
});

/** The largest side and picture new_canvas makes (as File › New's own limits). */
const MOST_SIDE = 10_000;
const MOST_PIXELS = 50_000_000;

const newCanvas: ToolDef = {
  name: 'new_canvas', group: 'New picture', kind: 'change',
  description: 'A new blank picture in Photo Editor: width and height in pixels (800 × 600 if not given), background colour (white). Only for a new picture, never for a CAD drawing or a document.',
  parameters: {
    type: 'object',
    properties: {
      width: { type: 'integer', description: 'Pixels across (800 when not given)', minimum: 16, maximum: MOST_SIDE }, height: { type: 'integer', description: 'Pixels down (600 when not given)', minimum: 16, maximum: MOST_SIDE },
      background: COLOUR('The background (white when not given; none for see-through)'),
    },
  },
  async describe(args, ctx) {
    const { w, h, bg } = canvasOf(args, ctx);
    return { what: `Open a new ${w} × ${h} picture ${bg === 'clear' ? 'with a see-through background' : `with a ${colourWords(bg)} background`}`, where: 'a new Photo Editor window' };
  },
  async run(args, ctx) {
    const { w, h, bg } = canvasOf(args, ctx);
    const before = new Set(openOf(ctx.host, 'image'));
    await ctx.host.openApp('photoedit', `canvas:${w}x${h}:${bg}`);
    let doc: ImageSurface | undefined;
    // The window is made before openApp returns; a moment more for a slow desktop.
    for (let i = 0; i < 30 && !(doc = openOf(ctx.host, 'image').find(s => s.editable && !before.has(s))); i++) {
      if (ctx.signal.aborted) throw new DOMException('Stopped', 'AbortError');
      await new Promise(r => setTimeout(r, 100));
    }
    if (!doc) return { ok: false, words: 'Photo Editor did not open the new picture.' };
    return { ok: true, words: `Opened a new ${w} × ${h} picture in Photo Editor, ${named(doc)}, now in front. ${DRAW_HINT} It is not saved yet: the person saves it.` };
  },
};

function canvasOf(args: Args, ctx: ToolContext): { w: number; h: number; bg: string } {
  if (!ctx.host.apps().some(a => a.id === 'photoedit')) throw new ToolRefused('Photo Editor is not on this desktop, so there is nowhere to draw.');
  const w = num(args, 'width', 800), h = num(args, 'height', 600);
  if (w * h > MOST_PIXELS) throw new ToolRefused(`${w} × ${h} is more than Photo Editor holds (${MOST_PIXELS / 1e6} million pixels, for example 8,000 × 6,000).`);
  const bg = colourArg(args, 'background', '#ffffff', true);
  return { w, h, bg: bg ?? 'clear' };
}

export const imagesGroup: ToolGroup = {
  name: 'Images',
  tools: [imageInfo, viewImage, drawShape, drawText, fillArea, crop, resize, rotate, adjust, applyFilter, addLayer],
  offered: host => openOf(host, 'image').length > 0,
};

/** new_canvas alone, offered always: it starts a drawing when no picture is open. */
export const newPictureGroup: ToolGroup = { name: 'New picture', tools: [newCanvas] };
