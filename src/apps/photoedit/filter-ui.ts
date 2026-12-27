// Photo Editor's filter windows: Gaussian blur, unsharp mask, high pass, motion blur, noise reduction, add noise,
// pixelate, emboss, find edges and vignette (the sums are in filters.ts). Each one shows its change on the picture
// while the window is open (inside the selection, on the active layer) and becomes one undo step when applied.
// A filter that reads its neighbours (a blur) reads the pixels just outside the selection too, so its edge matches.
// The sums run in a worker (filterguard.ts), so a big photo never freezes the desktop: Apply waits for the result of the
// settings shown, and Cancel stops a filter still being worked out.
import { h } from '../../core/dom.ts';
import type { Shell } from '../../shell/types.ts';
import type { Doc } from './doc.ts';
import { clipRect, type Rect } from './history.ts';
import { maskMix } from './selection.ts';
import { blurReach, motionReach, NEXT_REACH } from './filters.ts';
import type { FilterKind } from './filterjob.ts';
import { FilterPreview, FilterRunner } from './filterguard.ts';

export type { FilterKind };

export const FILTER_TITLES: Record<FilterKind, string> = {
  gaussian: 'Gaussian blur', unsharp: 'Sharpen (unsharp mask)', highpass: 'High pass', motion: 'Motion blur', median: 'Reduce noise',
  noise: 'Add noise', pixelate: 'Pixelate', emboss: 'Emboss', edges: 'Find edges', vignette: 'Vignette',
};

/** Above this many pixels the preview waits until a slider is let go (each run then takes a moment). */
export const LIVE_PIXELS = 3_000_000;

type Control =
  | { kind: 'slider'; id: string; label: string; min: number; max: number; value: number; step?: number; unit?: string }
  | { kind: 'check'; id: string; label: string; value: boolean };
type Values = Record<string, number>;

interface FilterDef {
  controls: Control[];
  hint?: string;
  /** How far past the part changed the filter reads, for these settings. */
  reach: (v: Values) => number;
}

const slider = (id: string, label: string, min: number, max: number, value: number, step = 1, unit = ''): Control => ({ kind: 'slider', id, label, min, max, value, step, unit });
const check = (id: string, label: string, value = false): Control => ({ kind: 'check', id, label, value });

/** The settings of each filter (the sums for them: filterjob.ts). */
function defOf(kind: FilterKind): FilterDef {
  switch (kind) {
    case 'gaussian':
      return { controls: [slider('radius', 'Radius', 0.5, 100, 3, 0.5, ' px')], reach: v => blurReach(v.radius) };
    case 'unsharp':
      return {
        controls: [slider('amount', 'Amount', 1, 500, 100, 1, '%'), slider('radius', 'Radius', 0.5, 50, 2, 0.5, ' px'), slider('threshold', 'Threshold', 0, 255, 0)],
        hint: 'Threshold above 0 leaves smooth parts (skin, sky) alone.',
        reach: v => blurReach(v.radius),
      };
    case 'highpass':
      return {
        controls: [slider('radius', 'Radius', 0.5, 100, 4, 0.5, ' px')],
        hint: 'Keeps only the fine detail, on grey. On a copy of a layer set to Overlay, it sharpens the layer below.',
        reach: v => blurReach(v.radius),
      };
    case 'motion':
      return {
        controls: [slider('length', 'Length', 2, 200, 20, 1, ' px'), slider('angle', 'Angle', -180, 180, 0, 1, '°')],
        reach: v => motionReach(v.length),
      };
    case 'median':
      return {
        controls: [slider('radius', 'Radius', 1, 5, 1, 1, ' px')],
        hint: 'Each pixel takes the middle value of those round it: specks and grain go, edges stay sharp.',
        reach: v => v.radius,
      };
    case 'noise':
      return { controls: [slider('amount', 'Amount', 1, 100, 15), check('mono', 'Grey grain only (no coloured specks)', true)], reach: () => 0 };
    case 'pixelate':
      return { controls: [slider('size', 'Square size', 2, 200, 10, 1, ' px')], reach: () => 0 };
    case 'emboss':
      return {
        controls: [slider('angle', 'Light from', -180, 180, 135, 1, '°'), slider('depth', 'Depth', 1, 10, 3), check('colour', 'Keep the colours')],
        reach: () => NEXT_REACH,
      };
    case 'edges':
      return {
        controls: [slider('strength', 'Strength', 1, 10, 2), check('invert', 'Dark lines on white (like a sketch)')],
        reach: () => NEXT_REACH,
      };
    case 'vignette':
      return {
        controls: [slider('amount', 'Amount', -100, 100, 50, 1, '%'), slider('size', 'Starts at', 0, 100, 60, 1, '%'), slider('softness', 'Softness', 1, 100, 60, 1, '%')],
        hint: 'Above 0 darkens the corners; below 0 lightens them. Centred on the selection, or the picture.',
        reach: () => 0,
      };
  }
}

/** How far past the part changed a filter reads, for these settings (the AI's apply_filter reads as far). */
export const filterReach = (kind: FilterKind, values: Values): number => defOf(kind).reach(values);

/** A filter's sliders, lowest to highest (the AI's apply_filter puts its amount along the first). */
export const filterSliders = (kind: FilterKind): Array<{ id: string; min: number; max: number; step: number }> =>
  defOf(kind).controls.flatMap(c => (c.kind === 'slider' ? [{ id: c.id, min: c.min, max: c.max, step: c.step ?? 1 }] : []));

/** The settings each control starts at (for the tests, and the first preview). */
export function defaultValues(kind: FilterKind): Values {
  return Object.fromEntries(defOf(kind).controls.map(c => [c.id, c.kind === 'check' ? (c.value ? 1 : 0) : c.value]));
}

/** The part a filter works on: the selection's box (or the picture) with `reach` pixels round it to read. */
export function filterRect(sel: Rect | null, w: number, hgt: number, reach: number): Rect | null {
  const b = sel ?? { x: 0, y: 0, w, h: hgt };
  return clipRect(reach ? { x: b.x - reach, y: b.y - reach, w: b.w + 2 * reach, h: b.h + 2 * reach } : b, w, hgt);
}

/** True when `after` differs from `before` (both the part `r` of a picture `maskWidth` wide) at a selected pixel. */
export function changesInside(before: Uint8ClampedArray, after: Uint8ClampedArray, sel: Uint8Array | null, r: Rect, maskWidth: number): boolean {
  for (let i = 0; i < before.length; i++) {
    if (before[i] === after[i]) continue;
    if (!sel) return true;
    const p = i >> 2;
    if (sel[(r.y + Math.floor(p / r.w)) * maskWidth + r.x + (p % r.w)]) return true;
    // Skip the rest of this pixel.
    i |= 3;
  }
  return false;
}

/** Opens one filter window. Resolves when it closes (true when the filter was applied). `beforeApply` runs just
 *  before the change is made (a text layer becomes pixels only then, not on Cancel). `still`: false once the window's
 *  picture has changed (another opened, an edit), so a result worked out for the old one is not used. */
export async function runFilterWindow(shell: Shell, doc: Doc, kind: FilterKind, beforeApply: () => void = () => undefined, still: () => boolean = () => true, runner: FilterRunner = new FilterRunner()): Promise<boolean> {
  try {
    return await filterWindow(shell, doc, kind, beforeApply, still, runner);
  } finally {
    // The window's worker ends with it.
    runner.close();
  }
}

async function filterWindow(shell: Shell, doc: Doc, kind: FilterKind, beforeApply: () => void, still: () => boolean, runner: FilterRunner): Promise<boolean> {
  const layer = doc.paint;
  const def = defOf(kind);
  const values: Values = defaultValues(kind);
  // Read once, at the widest reach the sliders allow, so moving a slider never needs pixels it has not got.
  const most: Values = Object.fromEntries(def.controls.map(c => [c.id, c.kind === 'slider' ? c.max : 1]));
  const r = filterRect(doc.selBounds, doc.width, doc.height, def.reach(most));
  if (!r) return false;
  const original = layer.ctx.getImageData(r.x, r.y, r.w, r.h);
  const live = r.w * r.h <= LIVE_PIXELS;
  const working = h('p', { class: 'hint', 'aria-live': 'polite' }, '');
  // After a failure (the worker stopped, or ran out of time): asks for the same settings again, so the window is not
  // left with Apply greyed and only Cancel to press.
  const retry = h('button', { type: 'button', class: 'btn', hidden: true }, 'Try again');
  retry.addEventListener('click', () => {
    retry.hidden = true;
    schedule(true);
  });

  const rows = def.controls.map(c => {
    if (c.kind === 'check') {
      const input = h('input', { type: 'checkbox', checked: c.value, 'aria-label': c.label });
      input.addEventListener('change', () => {
        values[c.id] = input.checked ? 1 : 0;
        schedule(true);
      });
      return h('label', {}, input, ' ' + c.label);
    }
    const input = h('input', { type: 'range', min: c.min, max: c.max, step: c.step ?? 1, value: c.value, 'aria-label': c.label });
    const out = h('span', { class: 'pe-num' }, `${c.value}${c.unit ?? ''}`);
    input.addEventListener('input', () => {
      values[c.id] = Number(input.value);
      out.textContent = `${input.value}${c.unit ?? ''}`;
      schedule(false);
    });
    input.addEventListener('change', () => schedule(true));
    return h('label', { class: 'pe-slider' }, h('span', {}, c.label), input, out);
  });
  const body = h('div', { class: 'pe-form' }, ...rows, def.hint ? h('p', { class: 'hint' }, def.hint) : null,
    live ? null : h('p', { class: 'hint' }, 'This is a big picture, so the preview shows when you let go of a slider.'), working, retry);

  // ---- Live preview on the layer (put back when the window closes; Apply then makes it one undo step) ----
  // Worked out in the worker; Apply is pressed only once the result for the settings shown is there, and uses it.
  // Add noise keeps one pattern while the window is open.
  const seed = Math.floor(Math.random() * 2 ** 31);
  const asked = (): Values => (kind === 'noise' ? { ...values, seed } : { ...values });
  const preview = new FilterPreview(runner, kind, original.data, r.w, r.h, still);
  const shown = doc.selection ? new Uint8ClampedArray(original.data.length) : null;
  // The dialog asks again whether Apply may be pressed (it listens for input in its body).
  const askAgain = () => body.dispatchEvent(new Event('input', { bubbles: true }));
  let timer = 0;
  let closed = false;
  const schedule = (settled: boolean) => {
    if (!live && !settled) return;
    clearTimeout(timer);
    retry.hidden = true;
    working.textContent = live ? '' : 'Working... (Cancel stops it.)';
    // Waits for the slider to rest a moment.
    timer = window.setTimeout(async () => {
      if (closed) return;
      // A slow one says so; a quick one never flickers the words.
      const slow = live ? window.setTimeout(() => (working.textContent = 'Working... (Cancel stops it.)'), 400) : 0;
      const done = await preview.request(asked());
      clearTimeout(slow);
      if (closed) return;
      if (done && preview.result) {
        // The change kept inside the selection, as Apply will keep it.
        let pixels = preview.result;
        if (shown && doc.selection) {
          shown.set(pixels);
          maskMix(original.data, shown, doc.selection, r, doc.width);
          pixels = shown;
        }
        layer.ctx.putImageData(new ImageData(pixels as Uint8ClampedArray<ArrayBuffer>, r.w, r.h), r.x, r.y);
        doc.render(r);
        working.textContent = '';
      } else if (preview.error) {
        working.textContent = preview.error;
        retry.hidden = !preview.mayRetry;
      }
      askAgain();
    }, live ? 60 : 30);
  };
  schedule(true);
  const ok = await shell.dialogs.ask({
    title: FILTER_TITLES[kind],
    body,
    buttons: [{ label: 'Apply', value: true, primary: true }, { label: 'Cancel', value: false }],
    cancel: false,
    primaryEnabled: () => preview.readyFor(asked()),
  });
  closed = true;
  clearTimeout(timer);
  // Cancel (or Escape) stops a filter still being worked out.
  if (!ok) preview.cancel();
  layer.ctx.putImageData(original, r.x, r.y);
  doc.render(r);
  if (!ok) return false;
  const result = preview.readyFor(asked()) ? preview.result : null;
  if (!result) return false;
  if (!still()) {
    await shell.dialogs.alert('Not applied', 'The picture changed while the filter was being worked out, so it was not applied.');
    return false;
  }
  // Settings that change no selected pixel here do nothing (and leave a text layer as text). The result is the change
  // itself, not yet kept inside the selection (changePixels does that, once).
  if (!changesInside(original.data, result, doc.selection, r, doc.width)) return false;
  beforeApply();
  return doc.changePixels(FILTER_TITLES[kind], p => p.data.set(result), r, layer);
}
