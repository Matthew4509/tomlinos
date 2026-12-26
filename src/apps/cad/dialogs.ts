// CAD Draft's small windows that ask and answer: the form they are built on (OK runs a check that either gives the
// answer or says what is wrong, and the window stays open), the words box and the Text window, the units, and a
// workpiece's size. What is done with an answer stays in the window (cad.ts).
import { h, on } from '../../core/dom.ts';
import type { Shell } from '../../shell/types.ts';
import { decodeText } from './dxf.ts';
import type { Align } from './font.ts';
import { P, normAngle, type Pt } from './geom.ts';
import { parseNumber } from './input.ts';
import { MAX_PRESETS, MAX_WORKPIECE, fitWorkpiece, fmt, presetName, type Drawing, type Units, type Workpiece } from './model.ts';
import { textShapeStrokes } from './notes.ts';
import { WARP_NAMES, WARP_PRESETS, presetWarp, type Warp, type WarpPreset } from './textbox.ts';
import { POSITION_NAMES, TEXT_ON_NAMES, previewOf, type TextForm, type TextOn } from './textform.ts';
import type { HatchAnswer, TextAnswer, TextAsk, TextFormAsk } from './tools.ts';
import { HATCH_PATTERNS, baseSpace, lineAngle, type HatchPattern } from './hatch.ts';

/** What the small windows need of their CAD Draft window. */
export interface DialogWindow {
  shell: Shell;
  signal: AbortSignal;
  /** The drawing, read when it is used (its units name the sizes asked for). */
  drawing: () => Drawing;
  /** Puts the keyboard back on the drawing or the boxes once a window has gone. */
  keyboardBack: () => void;
}

export function cadDialogs(win: DialogWindow) {
  const { shell, signal } = win;
  const unitWord = () => (win.drawing().units === 'mm' ? 'mm' : 'in');
  const f = (v: number) => fmt(v, win.drawing().units);
  function numberRow(labelText: string, value: number): { input: HTMLInputElement; row: HTMLElement } {
    const input = h('input', { type: 'text', inputmode: 'decimal', class: 'field cad-num', value: String(value), 'aria-label': labelText });
    return { input, row: h('label', { class: 'cad-row' }, h('span', {}, labelText), input) };
  }
  async function askForm<T>(title: string, rows: HTMLElement[], read: () => T | string): Promise<T | null> {
    const problemEl = h('p', { class: 'dialog-problem', role: 'alert' });
    const body = h('div', { class: 'cad-dialog' }, ...rows, problemEl);
    try {
      for (;;) {
        const ok = await shell.dialogs.ask<boolean>({ title, body, buttons: [{ label: 'OK', value: true, primary: true }, { label: 'Cancel', value: false }], cancel: false, focus: () => body.querySelector('textarea, input') });
        if (!ok) return null;
        const out = read();
        if (typeof out !== 'string') return out;
        problemEl.textContent = out;
      }
    } finally {
      // Once the box has gone (and the desktop has put the keyboard back), it goes to the drawing or the boxes.
      setTimeout(win.keyboardBack, 0);
    }
  }
  /** The small words box (a leader's note): the words and their height. */
  async function askText(o: TextAsk): Promise<TextAnswer | null> {
    const words = h('textarea', { class: 'field cad-words', rows: '3', 'aria-label': 'Words', spellcheck: 'false' });
    words.value = o.text;
    const height = numberRow(`Height of the capitals (${unitWord()})`, Number(f(o.h)));
    const rows: HTMLElement[] = [h('label', { class: 'cad-row cad-row-top' }, h('span', {}, 'Words'), words), height.row];
    rows.push(h('p', { class: 'dialog-detail' }, 'Drawn in CAD Draft’s own single-line letters (each letter one stroke wide, as an engraving cutter follows it). Type %%d for °, %%c for Ø, %%p for ±.'));
    return askForm<TextAnswer>(o.title, rows, () => {
      const t = decodeText(words.value.replace(/\r/g, '').replace(/\s+$/, ''));
      if (!t.trim()) return 'Type some words.';
      if (t.length > 10000) return 'At most 10,000 letters.';
      const hv = parseNumber(height.input.value);
      if (hv === null || !(hv > 0)) return 'The height must be a number above 0.';
      return { text: t, h: hv };
    });
  }
  /**
   * The Text window: the words and everything about them on the left (what they sit on, where they are placed from,
   * upside down, outside or inside a circle, a bend), and on the right a preview that follows every change.
   */
  async function askTextForm(o: TextFormAsk): Promise<TextForm | null> {
    const start = o.form;
    const words = h('textarea', { class: 'field cad-words', rows: '3', 'aria-label': 'Words', spellcheck: 'false' });
    words.value = start.text;
    const height = numberRow(`Height of the capitals (${unitWord()})`, Number(f(start.h)));
    const onSel = h('select', { class: 'field', 'aria-label': 'Sits on' }, ...(Object.keys(TEXT_ON_NAMES) as TextOn[]).map(k => h('option', { value: k }, TEXT_ON_NAMES[k])));
    onSel.value = start.on;
    // A text there already stays on what it is on.
    onSel.disabled = !!o.change;
    const angle = numberRow('Angle (degrees, anticlockwise)', Number(f((start.angle * 180) / Math.PI)));
    const posSel = h('select', { class: 'field', 'aria-label': 'Position from' }, h('option', { value: 'left' }), h('option', { value: 'centre' }), h('option', { value: 'right' }));
    posSel.value = start.align;
    const wrapSel = h('select', { class: 'field', 'aria-label': 'Wrap' }, h('option', { value: 'out' }, 'Outside the circle'), h('option', { value: 'in' }, 'Inside the circle'));
    wrapSel.value = start.inside ? 'in' : 'out';
    const upside = h('input', { type: 'checkbox' });
    upside.checked = start.upside;
    const cur = start.warp;
    const presets: WarpPreset[] = cur?.preset === 'custom' ? [...WARP_PRESETS, 'custom'] : WARP_PRESETS;
    const presetSel = h('select', { class: 'field', 'aria-label': 'Warp' }, ...presets.map(k => h('option', { value: k }, WARP_NAMES[k])));
    presetSel.value = cur?.preset ?? 'none';
    const strength = h('input', { type: 'range', min: '-100', max: '100', step: '1', value: String(cur && cur.preset !== 'custom' && cur.preset !== 'none' ? cur.strength : 50), 'aria-label': 'Strength' });
    const shownValue = h('span', { class: 'cad-warp-value' });
    const preview = h('canvas', { width: '340', height: '260', 'aria-label': 'Preview of the text' });
    const posRow = h('label', { class: 'cad-row' }, h('span', {}, 'Position from'), posSel);
    const wrapRow = h('label', { class: 'cad-row' }, h('span', {}, 'Wrap'), wrapSel);
    const note = h('p', { class: 'dialog-detail' });
    const warpNow = (): Warp | undefined => {
      const k = presetSel.value as WarpPreset;
      if (k === 'custom') return cur;
      return k === 'none' ? undefined : presetWarp(k, Number(strength.value));
    };
    /** The answers as they stand, for the preview (a number not typed yet keeps what was there). */
    const now = (): TextForm => {
      const on = onSel.value as TextOn;
      const hv = parseNumber(height.input.value);
      const av = parseNumber(angle.input.value);
      return {
        text: decodeText(words.value.replace(/\r/g, '').replace(/\s+$/, '')), h: hv !== null && hv > 0 ? hv : start.h, on, align: posSel.value as Align,
        angle: on === 'point' && av !== null ? normAngle((av * Math.PI) / 180) : 0, upside: upside.checked, inside: wrapSel.value === 'in', warp: warpNow(),
      };
    };
    const draw = () => {
      const c = preview.getContext('2d');
      if (!c) return;
      const pv = previewOf(now(), o.r);
      const strokes = textShapeStrokes(pv.shape);
      let x0 = Infinity;
      let x1 = -Infinity;
      let y0 = Infinity;
      let y1 = -Infinity;
      // The view is fitted to the words (and their point): a circle or a long line runs off the edges.
      for (const q of [...strokes.flat(), ...(pv.anchor ? [pv.anchor] : []), ...(pv.shape.box ? pv.guides.flat() : [])]) {
        x0 = Math.min(x0, q.x);
        x1 = Math.max(x1, q.x);
        y0 = Math.min(y0, q.y);
        y1 = Math.max(y1, q.y);
      }
      const W = preview.width;
      const H = preview.height;
      const k = Math.min((W - 44) / Math.max(x1 - x0, 1e-9), (H - 44) / Math.max(y1 - y0, 1e-9));
      const ox = (W - (x1 - x0) * k) / 2;
      const oy = (H - (y1 - y0) * k) / 2;
      const at = (q: Pt) => P(ox + (q.x - x0) * k, H - oy - (q.y - y0) * k);
      const trace = (pts: Pt[]) => pts.forEach((q, i) => {
        const s2 = at(q);
        if (i) c.lineTo(s2.x, s2.y);
        else c.moveTo(s2.x, s2.y);
      });
      c.fillStyle = '#ffffff';
      c.fillRect(0, 0, W, H);
      c.strokeStyle = '#a0a0a0';
      c.lineWidth = 1;
      c.setLineDash([4, 3]);
      c.beginPath();
      for (const g of pv.guides) trace(g);
      c.stroke();
      c.setLineDash([]);
      c.strokeStyle = '#1d4fb8';
      c.lineWidth = 1.2;
      c.beginPath();
      for (const st of strokes) trace(st);
      c.stroke();
      if (pv.anchor) {
        const a = at(pv.anchor);
        c.fillStyle = '#c00000';
        c.beginPath();
        c.arc(a.x, a.y, 3.5, 0, Math.PI * 2);
        c.fill();
      }
    };
    const sync = () => {
      const on = onSel.value as TextOn;
      height.row.hidden = on === 'box';
      angle.row.hidden = on !== 'point';
      wrapRow.hidden = on !== 'circle';
      const names = POSITION_NAMES[on];
      [...posSel.options].forEach((op, i) => {
        op.textContent = names[i];
      });
      const k = presetSel.value;
      strength.disabled = k === 'none' || k === 'custom';
      shownValue.textContent = strength.disabled ? '' : ` ${strength.value}`;
      note.textContent = o.change
        ? on === 'box' ? 'The words fill their box, which stays where it is. Its handles stretch, turn and move it.' : 'The text stays where it is.'
        : on === 'point' ? 'After OK, click where the text goes.'
        : on === 'line' ? 'After OK, pick the line: the words take its slope and sit on its left end, its middle or its right end.'
        : on === 'circle' ? 'After OK, pick the arc or circle. On a whole circle, click the point the words go from; an open arc uses its own start, middle or end.'
        : 'After OK, drag the box: the words fill it. Its handles then stretch, turn and move it.';
      draw();
    };
    for (const el of [words, height.input, angle.input, strength]) on(el, 'input', sync, signal);
    for (const el of [onSel, posSel, wrapSel, presetSel, upside]) on(el, 'change', sync, signal);
    const form = h('div', { class: 'cad-dialog cad-text-form' },
      h('label', { class: 'cad-row cad-row-top' }, h('span', {}, 'Words'), words),
      height.row,
      h('label', { class: 'cad-row' }, h('span', {}, 'Sits on'), onSel),
      angle.row,
      posRow,
      wrapRow,
      h('label', { class: 'cad-check' }, upside, ' Upside down'),
      h('label', { class: 'cad-row' }, h('span', {}, 'Warp'), presetSel),
      h('label', { class: 'cad-row' }, h('span', {}, 'Strength'), strength, shownValue),
      note,
      h('p', { class: 'dialog-detail' }, 'Drawn in CAD Draft’s own single-line letters (each letter one stroke wide, as an engraving cutter follows it). Type %%d for °, %%c for Ø, %%p for ±.'));
    sync();
    return askForm<TextForm>(o.title, [h('div', { class: 'cad-text-all' }, form, h('div', { class: 'cad-text-side' }, preview))], () => {
      const t = decodeText(words.value.replace(/\r/g, '').replace(/\s+$/, ''));
      if (!t.trim()) return 'Type some words.';
      if (t.length > 10000) return 'At most 10,000 letters.';
      const on = onSel.value as TextOn;
      const hv = on === 'box' ? start.h : parseNumber(height.input.value);
      if (hv === null || !(hv > 0)) return 'The height must be a number above 0.';
      const av = on === 'point' ? parseNumber(angle.input.value) : 0;
      if (av === null) return 'The angle must be a number of degrees.';
      return { text: on === 'circle' ? t.replace(/\n/g, ' ') : t, h: hv, on, align: posSel.value as Align, angle: normAngle((av * Math.PI) / 180), upside: upside.checked, inside: wrapSel.value === 'in', warp: warpNow() };
    });
  }
  /** Utils > Units: millimetres or inches, and whether the sizes change to match; null when cancelled or unchanged. */
  async function askUnits(): Promise<{ units: Units; convert: boolean } | null> {
    const mm = h('input', { type: 'radio', name: 'cad-units', value: 'mm', checked: win.drawing().units === 'mm' });
    const inch = h('input', { type: 'radio', name: 'cad-units', value: 'inch', checked: win.drawing().units === 'inch' });
    const convert = h('input', { type: 'checkbox', checked: true });
    const body = h('div', { class: 'cad-dialog' },
      h('label', { class: 'cad-check' }, mm, ' Millimetres'), h('label', { class: 'cad-check' }, inch, ' Inches'),
      h('label', { class: 'cad-check' }, convert, ' Change the sizes too (1 inch = 25.4 mm), so the part stays the same size'));
    const ok = await shell.dialogs.ask<boolean>({ title: 'Units', body, buttons: [{ label: 'OK', value: true, primary: true }, { label: 'Cancel', value: false }], cancel: false });
    const units: Units = inch.checked ? 'inch' : 'mm';
    return ok && units !== win.drawing().units ? { units, convert: convert.checked } : null;
  }
  /** The window for a new workpiece, or for changing a preset (with its details filled in). */
  async function workpieceForm(title: string, start: { name: string; wp: Workpiece }, canDelete: boolean): Promise<{ wp: Workpiece; name: string } | { del: true } | null> {
    const nameIn = h('input', { type: 'text', class: 'field', 'aria-label': 'Name (optional)', maxlength: '80', autocomplete: 'off', value: start.name });
    const width = numberRow(`Width, across (${unitWord()})`, Number(f(start.wp.w)));
    const height = numberRow(`Height, up (${unitWord()})`, Number(f(start.wp.h)));
    const fitBtn = h('button', { type: 'button', class: 'btn' }, 'Fit round the drawing');
    const del = h('input', { type: 'checkbox' });
    const sizes = () => ({ w: parseNumber(width.input.value), h: parseNumber(height.input.value) });
    const sync = () => {
      const z = sizes();
      nameIn.placeholder = z.w !== null && z.h !== null && z.w > 0 && z.h > 0 ? presetName(z.w, z.h, win.drawing().units) : '';
    };
    for (const el of [width.input, height.input]) on(el, 'input', sync, signal);
    on(fitBtn, 'click', () => {
      const fit = fitWorkpiece(win.drawing().ents, win.drawing().units);
      if (!fit) return;
      width.input.value = f(fit.w);
      height.input.value = f(fit.h);
      sync();
    }, signal);
    sync();
    const rows = [
      h('label', { class: 'cad-row' }, h('span', {}, 'Name (optional)'), nameIn),
      width.row, height.row,
      h('div', { class: 'cad-row' }, h('span', {}, 'The size of everything drawn so far, from 0,0'), fitBtn),
      ...(canDelete ? [h('label', { class: 'cad-check' }, del, ' Delete this preset')] : []),
      h('p', { class: 'dialog-detail' }, `The workpiece is the material or the machine table, at its true size: from 0,0 at its bottom-left corner to the width across and the height up. Zoom fit shows all of it, and it cannot be panned out of sight. Parts may still go outside it: they are shown in yellow. It is kept as a preset in CAD > Workpiece (up to ${MAX_PRESETS}), and new drawings start on the last one used.`),
    ];
    // (A string from the check is a problem to show, so deleting is an object.)
    return askForm<{ wp: Workpiece; name: string } | { del: true }>(title, rows, () => {
      if (del.checked) return { del: true };
      const z = sizes();
      const most = win.drawing().units === 'mm' ? MAX_WORKPIECE : MAX_WORKPIECE / 25.4;
      if (z.w === null || !(z.w > 0) || z.w > most) return `The width: a number above 0 and at most ${f(most)}.`;
      if (z.h === null || !(z.h > 0) || z.h > most) return `The height: a number above 0 and at most ${f(most)}.`;
      return { wp: { w: z.w, h: z.h }, name: nameIn.value.trim() || presetName(z.w, z.h, win.drawing().units) };
    });
  }
  /** Geometry > Hatch: the pattern, and for lines their angle and scale (starting from the last ones used). */
  async function askHatch(start: HatchAnswer): Promise<HatchAnswer | null> {
    const pattern = h('select', { class: 'field', 'aria-label': 'Pattern' }, ...(Object.keys(HATCH_PATTERNS) as HatchPattern[]).map(k => h('option', { value: k }, HATCH_PATTERNS[k])));
    pattern.value = start.pattern;
    const angle = numberRow('Angle of the lines (degrees, anticlockwise)', Number(fmt((start.angle * 180) / Math.PI, 'mm')));
    const scale = numberRow(`Scale (1: lines ${f(baseSpace(win.drawing().units))} ${unitWord()} apart)`, start.scale);
    const sync = () => {
      angle.row.hidden = pattern.value === 'solid';
      scale.row.hidden = pattern.value === 'solid';
    };
    on(pattern, 'change', sync, signal);
    sync();
    const rows = [
      h('label', { class: 'cad-row' }, h('span', {}, 'Pattern'), pattern),
      angle.row,
      scale.row,
      h('p', { class: 'dialog-detail' }, 'After OK, click inside each closed shape or area to fill: a closed polyline, a circle, or an area closed all round by lines and arcs that meet end to end. Closed shapes inside it are left empty. Done ends.'),
    ];
    return askForm<HatchAnswer>('Hatch or solid fill', rows, () => {
      const p = pattern.value as HatchPattern;
      if (p === 'solid') return { ...start, pattern: p };
      const a = parseNumber(angle.input.value);
      if (a === null) return 'The angle must be a number of degrees.';
      const k = parseNumber(scale.input.value);
      if (k === null || !(k > 0) || k > 1e6) return 'The scale must be a number above 0.';
      return { pattern: p, angle: lineAngle((a * Math.PI) / 180), scale: k };
    });
  }
  return { numberRow, askForm, askText, askTextForm, askUnits, workpieceForm, askHatch };
}
