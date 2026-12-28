// What Photo Editor offers the AI's Images tools (ai/tools/groups/images.ts): the picture in its window, changed only
// through Photo Editor's own code, each job ONE step on its Undo. Shapes are drawn by the shape tools' own drawing
// (shapes.ts) as one pending drawing, kept as one step as a dragged shape is; words go on a text layer of their own, as
// the Text tool's do; the paint bucket's flood fill and Edit › Fill; Crop, Resize, Rotate and Flip are the Image menu's
// own (handed in as hooks, since they live in the window); Brightness and contrast and the filters are the colour and
// filter windows' own sums and their own Apply. A job that takes more than one step (a text layer turned into pixels,
// then painted on) is squashed into one, and the jobs allowed on ONE card join into that one step (as in CAD Draft),
// so Ctrl+Z takes back the whole card and only it. Nothing is saved.
import { plural } from '../../core/format.ts';
import { countColours, COUNT_SIDE } from '../../ai/tools/colours.ts';
import { canvasPicture } from '../../ai/tools/picture.ts';
import type { ImageInfo, ImageJob, ImageSurface, JobResult } from '../../ai/tools/surfaces.ts';
import { makeCanvas, makeLayer, paintText, type Doc, type Layer } from './doc.ts';
import { clipRect, unionRect, type Rect, type Step } from './history.ts';
import { floodFill, hexToRgba } from './pixels.ts';
import { desaturate, invert, sepia } from './colour.ts';
import { ADJUST_TITLES, applyOnce, brightnessRun } from './adjust-ui.ts';
import { changesInside, defaultValues, FILTER_TITLES, filterReach, filterRect, filterSliders } from './filter-ui.ts';
import { FILTER_LIMIT_MS, FilterRunner } from './filterguard.ts';
import type { FilterKind } from './filterjob.ts';
import { paintShape, shapeInPixels } from './shapes.ts';
import { FONT_FAMILIES, fontOf, lineHeight } from './text.ts';
import type { TextSpec } from './ora.ts';

/** What the window hands the surface: its file, and the Image and Layer menus' own commands. */
export interface PictureHooks {
  name(): string;
  path(): string | null;
  /** True when what shows is as saved. */
  saved(): boolean;
  /** The file's size in bytes, when it has a file. */
  bytes(): Promise<number | null>;
  /** Finishes anything under way (a stroke, a move, a lasso), as every menu command does first. */
  settle(): void;
  /** After a job: the Layers panel, the title and Undo's words brought up to date. */
  changed(): void;
  /** Why the picture could not be this size (Image › Resize's own check), or null. */
  roomAt(w: number, h: number): string | null;
  /** Why another layer could not be added, or null. */
  layerRoom(): string | null;
  cropTo(r: Rect, label: string): void;
  resizeTo(w: number, h: number): void;
  rotate(dir: 1 | -1): void;
  flip(horizontal: boolean): void;
  /** Layer › New layer, named; it becomes the layer in use. */
  addLayer(name: string): Layer | null;
  /** Changes whenever the picture does (or another is opened), so a filter worked out for it lands only on it. */
  version(): string;
}

/** The filter windows behind apply_filter's names (greyscale, sepia and invert are the Filters menu's own quick ones). */
const KINDS: Record<string, FilterKind> = {
  blur: 'gaussian', motion_blur: 'motion', sharpen: 'unsharp', reduce_noise: 'median', add_noise: 'noise',
  pixelate: 'pixelate', emboss: 'emboss', find_edges: 'edges', vignette: 'vignette',
};
const QUICK: Record<string, { label: string; run: (p: { data: Uint8ClampedArray; width: number; height: number }) => void }> = {
  greyscale: { label: 'Greyscale', run: p => desaturate(p, 'luminance') },
  sepia: { label: 'Sepia', run: sepia },
  invert: { label: 'Invert colours', run: invert },
};

/** A filter's settings for an amount from 1 to 100: along its window's first slider, gently at first (squared), so 15
 *  is a light blur and 100 the strongest the window allows. The window's own settings when no amount is given. */
export function filterValues(kind: FilterKind, amount: number | null): Record<string, number> {
  const values = defaultValues(kind);
  const first = filterSliders(kind)[0];
  if (amount !== null && first) {
    const t = Math.min(100, Math.max(1, amount)) / 100;
    const lo = Math.max(first.min, 0);
    const v = lo + (first.max - lo) * (kind === 'vignette' ? t : t * t);
    values[first.id] = Math.min(first.max, Math.max(first.min, Math.round(v / first.step) * first.step));
  }
  if (kind === 'noise') values.seed = Math.floor(Math.random() * 2 ** 31);
  return values;
}

export function pictureSurface(doc: Doc, hooks: PictureHooks): ImageSurface {
  const W = () => doc.width;
  const H = () => doc.height;

  /** Why the layer in use cannot be painted on now, or null. */
  function paintable(): string | null {
    const layer = doc.active;
    if (doc.onMask) return `Photo Editor is set to paint on the mask of “${layer.name}”. The person can click the layer's own small picture in the Layers panel to paint on the layer.`;
    if (layer.locked) return `The layer in use, “${layer.name}”, is locked. The person can untick Locked in the Layers panel, or use add_layer for a new one.`;
    if (!layer.visible) return `The layer in use, “${layer.name}”, is hidden, so nothing drawn on it would show. The person can show it in the Layers panel, or use add_layer for a new one.`;
    return null;
  }
  /** A text layer painted on becomes pixels first, as with the person's own brush (an Undo step, squashed into the job's). */
  function toPixels(layer: Layer): string {
    if (!layer.text) return '';
    doc.setMeta('Text to pixels', layer, { text: null });
    return ` The text layer “${layer.name}” is pixels now (its words can no longer be changed as words).`;
  }
  const box = (job: Extract<ImageJob, { op: 'crop' }>): Rect => {
    const x = Math.round((Math.min(job.x1, job.x2) / 100) * W()), y = Math.round((Math.min(job.y1, job.y2) / 100) * H());
    const x2 = Math.round((Math.max(job.x1, job.x2) / 100) * W()), y2 = Math.round((Math.max(job.y1, job.y2) / 100) * H());
    return { x, y, w: x2 - x, h: y2 - y };
  };

  function plan(job: ImageJob): JobResult {
    switch (job.op) {
      case 'shapes':
      case 'fill':
      case 'adjust':
      case 'filter': {
        const why = paintable();
        if (why) return { ok: false, why };
        if (job.op === 'fill' && job.x !== null && job.y !== null && doc.selBounds) {
          const p = pointOf(job.x, job.y);
          const s = doc.selBounds;
          if (p.x < s.x || p.y < s.y || p.x >= s.x + s.w || p.y >= s.y + s.h) return { ok: false, why: 'That point is outside the selection, and Photo Editor only changes the selected part.' };
        }
        if (job.op === 'adjust' && !job.brightness && !job.contrast && !job.colour) return { ok: false, why: 'Brightness, contrast and colour are all 0, which changes nothing.' };
        return { ok: true, places: job.op === 'shapes' ? job.shapes.length : 1 };
      }
      case 'text':
      case 'layer': {
        const why = hooks.layerRoom();
        return why ? { ok: false, why } : { ok: true, places: 1 };
      }
      case 'crop': {
        const r = box(job);
        if (r.w < 1 || r.h < 1) return { ok: false, why: 'That box has no size on this picture.' };
        if (r.x === 0 && r.y === 0 && r.w === W() && r.h === H()) return { ok: false, why: 'That box is the whole picture, so cropping to it changes nothing.' };
        return { ok: true, places: 1 };
      }
      case 'resize': {
        if (job.width === W() && job.height === H()) return { ok: false, why: `The picture is already ${W()} × ${H()} pixels.` };
        const why = hooks.roomAt(job.width, job.height);
        return why ? { ok: false, why } : { ok: true, places: 1 };
      }
      case 'rotate': {
        const why = job.turn === 'right' || job.turn === 'left' ? hooks.roomAt(H(), W()) : null;
        return why ? { ok: false, why } : { ok: true, places: 1 };
      }
    }
  }

  const pointOf = (x: number, y: number) => ({ x: Math.min(W() - 1, Math.round((x / 100) * (W() - 1))), y: Math.min(H() - 1, Math.round((y / 100) * (H() - 1))) });

  /** The words of a text job as a text layer's settings: middle at x y, the size asked (made smaller to fit the width). */
  function textSpec(job: Extract<ImageJob, { op: 'text' }>): TextSpec {
    const [, c] = makeCanvas(1, 1);
    let size = Math.max(6, Math.round((job.size / 100) * H()));
    const spec: TextSpec = {
      text: job.text, family: FONT_FAMILIES[0][0], size, colour: job.colour, bold: job.bold, italic: false, align: 'center', x: 0, y: 0,
      ...(job.outline ? { outline: { colour: job.outline, width: 0 } } : {}),
    };
    const lines = job.text.split(/\r\n|\r|\n/);
    c.font = fontOf(spec);
    const widest = Math.max(1, ...lines.map(l => c.measureText(l).width));
    if (widest > W() * 0.96) size = Math.max(6, Math.floor((size * W() * 0.96) / widest));
    spec.size = size;
    c.font = fontOf(spec);
    const half = Math.max(1, ...lines.map(l => c.measureText(l).width)) / 2;
    const tall = lines.length * lineHeight(spec);
    spec.x = Math.round(Math.min(W() - half, Math.max(half, (job.x / 100) * W())));
    spec.y = Math.round(Math.min(H() - tall, Math.max(0, (job.y / 100) * H() - tall / 2)));
    return spec;
  }

  async function filterJob(job: Extract<ImageJob, { op: 'filter' }>, signal: AbortSignal): Promise<{ label: string; note: string } | JobResult> {
    const layer = doc.paint;
    const quick = QUICK[job.filter];
    if (quick) {
      const note = toPixels(layer);
      doc.changePixels(quick.label, quick.run);
      return { label: quick.label, note };
    }
    const kind = KINDS[job.filter];
    const values = filterValues(kind, job.amount);
    const r = filterRect(doc.selBounds, W(), H(), filterReach(kind, values));
    if (!r) return { ok: false, why: 'There is nothing to filter.' };
    const original = layer.ctx.getImageData(r.x, r.y, r.w, r.h).data;
    const before = hooks.version();
    const runner = new FilterRunner();
    const stop = () => runner.stop();
    signal.addEventListener('abort', stop, { once: true });
    let result: Uint8ClampedArray;
    try {
      result = await runner.run<Uint8ClampedArray>({ kind, values, data: new Uint8ClampedArray(original), width: r.w, height: r.h }, FILTER_LIMIT_MS);
    } catch (error) {
      if (signal.aborted) return { ok: false, why: 'Stopped: the filter was not applied.' };
      return { ok: false, why: error instanceof Error ? error.message : 'The filter could not be run.' };
    } finally {
      signal.removeEventListener('abort', stop);
      runner.close();
    }
    if (signal.aborted) return { ok: false, why: 'Stopped: the filter was not applied.' };
    if (hooks.version() !== before || doc.paint !== layer) return { ok: false, why: 'The picture changed while the filter was being worked out, so it was not applied.' };
    if (!changesInside(original, result, doc.selection, r, W())) return { label: FILTER_TITLES[kind], note: '' };
    const note = toPixels(layer);
    doc.changePixels(FILTER_TITLES[kind], p => p.data.set(result), r, layer);
    return { label: FILTER_TITLES[kind], note };
  }

  /** Does the job (the window's own commands), giving the Undo step's name and any words to add. */
  async function run(job: ImageJob, signal: AbortSignal): Promise<{ label: string; note: string } | JobResult> {
    switch (job.op) {
      case 'shapes': {
        const layer = doc.paint;
        const note = toPixels(layer);
        const [canvas, ctx] = makeCanvas(W(), H());
        const pending = doc.beginPending(canvas, 1, 'source-over');
        const touched: Rect[] = [];
        let bounds: Rect | null = null;
        for (const s of job.shapes) {
          const r = clipRect(paintShape(ctx, shapeInPixels(s, W(), H())), W(), H());
          if (!r) continue;
          touched.push(r);
          bounds = unionRect(bounds, r);
        }
        pending.bounds = bounds;
        const label = job.shapes.length === 1 ? 'Draw a shape' : `Draw ${plural(job.shapes.length, 'shape')}`;
        doc.commitPending(label, touched);
        return { label, note };
      }
      case 'text': {
        const spec = textSpec(job);
        const layer = makeLayer(W(), H(), job.text.split(/\r\n|\r|\n/)[0].slice(0, 40) || 'Text', { text: spec });
        paintText(layer);
        // Put above the layer in use, which stays in use: shapes drawn next go under the words, not on them.
        const at = doc.indexOf(doc.active) + 1;
        doc.setLayers('Add text', [...doc.layers.slice(0, at), layer, ...doc.layers.slice(at)], doc.active);
        return { label: 'Add text', note: spec.size < Math.round((job.size / 100) * H()) ? ' The words were made smaller to fit the picture.' : '' };
      }
      case 'fill': {
        const layer = doc.paint;
        const note = toPixels(layer);
        const [fr, fg, fb] = hexToRgba(job.colour);
        if (job.x === null || job.y === null) {
          doc.changePixels('Fill with colour', p => {
            for (let i = 0; i < p.data.length; i += 4) p.data.set([fr, fg, fb, 255], i);
          });
          return { label: 'Fill with colour', note };
        }
        const r = doc.selBounds ?? doc.full;
        const at = pointOf(job.x, job.y);
        doc.changePixels('Fill', p => void floodFill(p, at.x - r.x, at.y - r.y, [fr, fg, fb, 255], job.tolerance), r);
        return { label: 'Fill', note };
      }
      case 'crop':
        hooks.cropTo(box(job), 'Crop');
        return { label: 'Crop', note: ` It is ${W()} × ${H()} pixels now.` };
      case 'resize':
        hooks.resizeTo(job.width, job.height);
        return { label: 'Resize', note: '' };
      case 'rotate':
        if (job.turn === 'right' || job.turn === 'left') hooks.rotate(job.turn === 'right' ? 1 : -1);
        else if (job.turn === 'around') {
          hooks.rotate(1);
          hooks.rotate(1);
        } else hooks.flip(job.turn === 'flip_left_right');
        return { note: ` It is ${W()} × ${H()} pixels now.`, label: job.turn === 'around' ? 'Turn round' : job.turn === 'right' ? 'Rotate right' : job.turn === 'left' ? 'Rotate left' : job.turn === 'flip_left_right' ? 'Flip' : 'Flip upside down' };
      case 'adjust': {
        const layer = doc.paint;
        const r = clipRect(doc.selBounds ?? doc.full, W(), H());
        if (!r) return { ok: false, why: 'There is nothing to change.' };
        const original = layer.ctx.getImageData(r.x, r.y, r.w, r.h).data;
        let note = '';
        applyOnce(doc, ADJUST_TITLES.brightness, layer, r, original, new Uint8ClampedArray(original.length), brightnessRun(job.brightness, job.contrast, job.colour), () => (note = toPixels(layer)));
        return { label: ADJUST_TITLES.brightness, note };
      }
      case 'filter':
        return filterJob(job, signal);
      case 'layer': {
        const layer = hooks.addLayer(job.name);
        return layer ? { label: 'New layer', note: '' } : { ok: false, why: hooks.layerRoom() ?? 'No layer could be added.' };
      }
    }
  }

  /** The step the last card's jobs made, so the card's next job joins it (nothing else may be on top by then). */
  let aiStep: { card: object; step: Step | null } | null = null;

  return {
    kind: 'image',
    app: 'photoedit',
    editable: true,
    name: hooks.name,
    path: hooks.path,
    async info(): Promise<ImageInfo> {
      // Counted from a small copy of what shows (every layer together), so a big photo costs no more than a small one.
      const [small, sx] = makeCanvas(COUNT_SIDE, COUNT_SIDE);
      sx.drawImage(doc.display, 0, 0, COUNT_SIDE, COUNT_SIDE);
      return {
        width: W(), height: H(),
        layers: doc.layers.map(l => ({ name: l.name, visible: l.visible, opacity: l.opacity, mode: l.mode, locked: l.locked, text: l.text?.text ?? null, mask: !!l.mask })),
        active: doc.indexOf(doc.active),
        onMask: doc.onMask,
        selection: doc.selBounds ? { ...doc.selBounds } : null,
        colours: countColours(sx.getImageData(0, 0, small.width, small.height).data),
        bytes: await hooks.bytes(),
        saved: hooks.saved(),
        undo: doc.history.undoList.length,
      };
    },
    async picture() {
      // The whole flat picture, from the layers (as a save writes it), made small: never the full-size photo. Nothing
      // is settled first (a look changes nothing): a stroke still under way is not in it yet.
      return canvasPicture(doc.flatten(), W(), H());
    },
    plan,
    async apply(job, signal, card) {
      hooks.settle();
      const checked = plan(job);
      if (!checked.ok) return checked;
      // A filter is worked out in a worker before its steps are pushed; a step the person takes meanwhile changes the
      // version, and the filter is then not applied, so nothing of theirs is ever squashed into the job's step.
      const mark = doc.history.pushes;
      const before = doc.history.mark().top;
      const done = await run(job, signal);
      if ('ok' in done) return done;
      if (doc.history.pushes === mark) return { ok: false, why: 'Nothing changed: the picture already looks like that there.' };
      doc.history.squash(mark, done.label);
      if (card) {
        // Joined only when the step below this job's is the card's own: a change or an Undo by the person in between
        // starts a new step.
        const [below] = doc.history.undoList.slice(-2);
        if (aiStep?.card === card && aiStep.step === before && below === before) doc.history.joinTop('AI changes');
        aiStep = { card, step: doc.history.mark().top };
      }
      hooks.changed();
      return { ok: true, places: checked.places, ...(done.note ? { note: done.note.trim() } : {}) };
    },
  };
}
