// Photo Editor's asking boxes that need nothing of the window but what they are given: the Text tool's words box,
// and the sizes for File > New, Image > Resize picture and Image > Canvas size. Each returns the answer; the window acts.
import { h, on } from '../../core/dom.ts';
import { MAX_PICTURE_PIXELS } from '../../core/imagesize.ts';
import type { Shell } from '../../shell/types.ts';
import type { TextSpec } from './ora.ts';
import { keepShape } from './pixels.ts';
import { autoOutline, FONT_FAMILIES } from './text.ts';

const MAX_PIXELS = MAX_PICTURE_PIXELS;
/** The most letters a text layer holds. */
const MAX_TEXT = 10000;

/**
 * The Text tool's box: the words, font, size, colour, bold, italic, alignment and outline. `t` is the text as it
 * stands (or a new one's defaults); `changing` says it is an existing text. Null when cancelled.
 */
export async function askTextSpec(shell: Shell, signal: AbortSignal, t: TextSpec, changing: boolean, outlineColour: string, note: (text: string) => void): Promise<TextSpec | null> {
  // The box stops at the limit and says so, so no typed letter is dropped unseen.
  const words = h('textarea', { class: 'field pe-textarea', rows: 4, 'aria-label': 'Words', maxlength: MAX_TEXT }, t.text);
  const full = h('p', { class: 'hint' });
  const fullHint = () => (full.textContent = words.value.length >= MAX_TEXT ? 'Text holds up to 10,000 letters.' : '');
  fullHint();
  on(words, 'input', fullHint, signal);
  const family = h('select', { class: 'field', 'aria-label': 'Font' }, ...FONT_FAMILIES.map(([name]) => h('option', { value: name, selected: name === t.family }, name)));
  const sizeIn = h('input', { type: 'number', class: 'field num', min: 4, max: 2000, value: t.size, 'aria-label': 'Text size' });
  const col = h('input', { type: 'color', value: t.colour, 'aria-label': 'Text colour' });
  const bold = h('input', { type: 'checkbox', checked: t.bold, 'aria-label': 'Bold' });
  const italic = h('input', { type: 'checkbox', checked: t.italic, 'aria-label': 'Italic' });
  const align = h('select', { class: 'field', 'aria-label': 'Alignment' }, ...([['left', 'Left'], ['center', 'Centre'], ['right', 'Right']] as const).map(([v, l]) => h('option', { value: v, selected: v === t.align }, l)));
  // The outline: on or off, its colour, and its width (left empty, a twelfth of the size, shown as the hint).
  const oOn = h('input', { type: 'checkbox', checked: !!t.outline, 'aria-label': 'Outline round the letters' });
  const oCol = h('input', { type: 'color', value: t.outline?.colour ?? outlineColour, 'aria-label': 'Outline colour' });
  const oW = h('input', { type: 'number', class: 'field num', min: 1, max: 20, value: t.outline?.width ? t.outline.width : '', 'aria-label': 'Outline width in pixels (empty: a twelfth of the text size)' });
  const autoHint = () => (oW.placeholder = `auto (${autoOutline(Number(sizeIn.value) || t.size)})`);
  autoHint();
  on(sizeIn, 'input', autoHint, signal);
  const preset = h('button', { type: 'button', class: 'tool wide', title: 'White letters with a black outline: sets both colours' }, 'White with black outline');
  on(preset, 'click', () => {
    col.value = '#ffffff';
    oOn.checked = true;
    oCol.value = '#000000';
  }, signal);
  const widthOk = () => oW.value.trim() === '' || (Number(oW.value) >= 1 && Number(oW.value) <= 20);
  const ok = await shell.dialogs.ask({
    title: changing ? 'Change the text' : 'Text',
    body: h('div', { class: 'pe-form' }, words, full,
      h('div', { class: 'pe-row3' }, h('label', {}, 'Font ', family), h('label', {}, 'Size ', sizeIn)),
      h('div', { class: 'pe-row3' }, h('label', {}, 'Colour ', col), h('label', {}, bold, ' Bold'), h('label', {}, italic, ' Italic')),
      h('div', { class: 'pe-row3' }, h('label', {}, 'Alignment ', align)),
      h('div', { class: 'pe-row3' }, h('label', {}, oOn, ' Outline'), h('label', {}, 'Colour ', oCol), h('label', {}, 'Width ', oW), preset)),
    buttons: [{ label: changing ? 'Change' : 'Add', value: true, primary: true }, { label: 'Cancel', value: false }],
    cancel: false,
    primaryEnabled: () => words.value.trim() !== '' && Number(sizeIn.value) >= 4 && Number(sizeIn.value) <= 2000 && widthOk(),
    focus: () => words,
  });
  if (!ok) return null;
  // Text already longer than the limit (from a saved file) is cut, and the person is told.
  if (words.value.length > MAX_TEXT) note(`The text was cut to its first 10,000 letters: a text layer holds up to 10,000.`);
  const out: TextSpec = { ...t, text: words.value.slice(0, MAX_TEXT), family: family.value, size: Math.round(Number(sizeIn.value)), colour: col.value, bold: bold.checked, italic: italic.checked, align: align.value as TextSpec['align'] };
  delete out.outline;
  if (oOn.checked) out.outline = { colour: oCol.value, width: oW.value.trim() ? Math.round(Number(oW.value)) : 0 };
  return out;
}

/** File > New: the size, and a white or see-through background. Null when cancelled. */
export async function askNewPicture(shell: Shell): Promise<{ w: number; h: number; white: boolean } | null> {
  const w = h('input', { type: 'number', class: 'field num', min: 1, max: 10000, value: 800, 'aria-label': 'Width' });
  const hh = h('input', { type: 'number', class: 'field num', min: 1, max: 10000, value: 600, 'aria-label': 'Height' });
  const white = h('input', { type: 'checkbox', checked: true });
  const why = h('p', { class: 'hint' });
  const sizeOk = () => [w, hh].every(i => Number(i.value) >= 1 && Number(i.value) <= 10000) && Number(w.value) * Number(hh.value) <= MAX_PIXELS;
  const say = () => {
    const n = Number(w.value) * Number(hh.value);
    why.textContent = n > MAX_PIXELS
      ? `That is ${Math.round(n / 1e6)} million pixels. Photo Editor holds up to ${MAX_PIXELS / 1e6} million (for example 8,000 × 6,000), so a picture it makes can always be opened again.`
      : 'Up to 10,000 pixels on a side.';
  };
  const ab = new AbortController();
  for (const i of [w, hh]) i.addEventListener('input', say, { signal: ab.signal });
  say();
  const ok = await shell.dialogs.ask({
    title: 'New picture',
    body: h('div', { class: 'pe-form' }, h('label', {}, 'Width (pixels) ', w), h('label', {}, 'Height (pixels) ', hh), why, h('label', {}, white, ' White background (untick for see-through)')),
    buttons: [{ label: 'Create', value: true, primary: true }, { label: 'Cancel', value: false }],
    cancel: false,
    primaryEnabled: sizeOk,
  });
  ab.abort();
  return ok && sizeOk() ? { w: Math.round(Number(w.value)), h: Math.round(Number(hh.value)), white: white.checked } : null;
}

/** Why a size typed in Resize picture or Canvas size cannot be used, or null when it can: a side out of range, or
 *  `noRoom`'s reason (the layers would not have room at that size). Shown under the boxes, so the greyed-out button
 *  always has its reason beside it. */
function sizeProblem(w: HTMLInputElement, hh: HTMLInputElement, noRoom: (w: number, h: number) => string | null): string | null {
  const [nw, nh] = [Number(w.value), Number(hh.value)];
  if (!(nw >= 1 && nh >= 1)) return 'Type a width and a height of at least 1 pixel.';
  if (nw > 20000 || nh > 20000) return 'Each side can be up to 20,000 pixels.';
  return noRoom(nw, nh);
}

/** Image > Resize picture: the new width and height (the shape kept unless untied). `noRoom` says why the layers would
 *  not have room at that size (null: they would). Null when cancelled. */
export async function askResizeTo(shell: Shell, size: { w: number; h: number }, layerCount: number, noRoom: (w: number, h: number) => string | null): Promise<{ w: number; h: number } | null> {
  const w = h('input', { type: 'number', class: 'field num', min: 1, max: 20000, value: size.w, 'aria-label': 'Width' });
  const hh = h('input', { type: 'number', class: 'field num', min: 1, max: 20000, value: size.h, 'aria-label': 'Height' });
  const lock = h('input', { type: 'checkbox', checked: true });
  const pct = h('span', { class: 'pe-num' });
  const sync = (from: 'w' | 'h') => {
    // While the typed box is empty or 0 the other box is left alone (Resize stays off until both hold a size).
    const typed = Number((from === 'w' ? w : hh).value);
    if (!(typed >= 1)) {
      pct.textContent = '';
      return;
    }
    if (lock.checked) {
      const [nw, nh] = keepShape(size.w, size.h, from === 'w' ? typed : null, from === 'h' ? typed : null);
      w.value = String(nw);
      hh.value = String(nh);
    }
    pct.textContent = `${Math.round((Number(w.value) / size.w) * 100)}%`;
  };
  const why = h('p', { class: 'hint', role: 'status' });
  const say = () => void (why.textContent = sizeProblem(w, hh, noRoom) ?? '');
  const ab = new AbortController();
  w.addEventListener('input', () => (sync('w'), say()), { signal: ab.signal });
  hh.addEventListener('input', () => (sync('h'), say()), { signal: ab.signal });
  lock.addEventListener('change', say, { signal: ab.signal });
  sync('w');
  say();
  const ok = await shell.dialogs.ask({
    title: 'Resize picture',
    body: h('div', { class: 'pe-form' }, h('label', {}, 'Width ', w), h('label', {}, 'Height ', hh), h('label', {}, lock, ' Keep the shape'), pct, why,
      layerCount > 1 ? h('p', { class: 'hint' }, `Every layer (${layerCount}) is resized.`) : null),
    buttons: [{ label: 'Resize', value: true, primary: true }, { label: 'Cancel', value: false }],
    cancel: false,
    primaryEnabled: () => sizeProblem(w, hh, noRoom) === null,
  });
  ab.abort();
  if (!ok) return null;
  return { w: Math.round(Number(w.value)), h: Math.round(Number(hh.value)) };
}

/** Image > Canvas size: the new size and where the picture stays in it, as the picture's offset in the new canvas.
 *  `noRoom` says why the layers would not have room at that size (null: they would). Null when cancelled. */
export async function askCanvasTo(shell: Shell, size: { w: number; h: number }, noRoom: (w: number, h: number) => string | null): Promise<{ w: number; h: number; ox: number; oy: number } | null> {
  const w = h('input', { type: 'number', class: 'field num', min: 1, max: 20000, value: size.w, 'aria-label': 'New width' });
  const hh = h('input', { type: 'number', class: 'field num', min: 1, max: 20000, value: size.h, 'aria-label': 'New height' });
  let anchor = 4;
  const grid = h('div', { class: 'pe-anchor', role: 'radiogroup', 'aria-label': 'Where the picture stays' });
  const cells = Array.from({ length: 9 }, (_, i) => {
    const b = h('button', { type: 'button', role: 'radio', 'aria-checked': String(i === anchor), 'aria-label': ['Top left', 'Top', 'Top right', 'Left', 'Middle', 'Right', 'Bottom left', 'Bottom', 'Bottom right'][i] }, i === anchor ? '●' : '');
    b.addEventListener('click', () => {
      anchor = i;
      cells.forEach((c, j) => {
        c.setAttribute('aria-checked', String(j === i));
        c.textContent = j === i ? '●' : '';
      });
    });
    return b;
  });
  grid.append(...cells);
  const why = h('p', { class: 'hint', role: 'status' });
  const say = () => void (why.textContent = sizeProblem(w, hh, noRoom) ?? '');
  const ab = new AbortController();
  for (const i of [w, hh]) i.addEventListener('input', say, { signal: ab.signal });
  say();
  const ok = await shell.dialogs.ask({
    title: 'Canvas size',
    body: h('div', { class: 'pe-form' }, h('label', {}, 'Width ', w), h('label', {}, 'Height ', hh), why, h('div', {}, 'Where the picture stays:'), grid,
      h('p', { class: 'hint' }, 'Adds see-through space round the picture, or cuts its edges, without stretching it.')),
    buttons: [{ label: 'Change', value: true, primary: true }, { label: 'Cancel', value: false }],
    cancel: false,
    primaryEnabled: () => sizeProblem(w, hh, noRoom) === null,
  });
  ab.abort();
  if (!ok) return null;
  const nw = Math.round(Number(w.value)), nh = Math.round(Number(hh.value));
  const ax = anchor % 3, ay = Math.floor(anchor / 3);
  const ox = Math.round(((nw - size.w) * ax) / 2), oy = Math.round(((nh - size.h) * ay) / 2);
  return { w: nw, h: nh, ox, oy };
}
