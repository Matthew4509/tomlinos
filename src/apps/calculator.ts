// Calculator: a simple calculator on the left; Extend opens a sheet beside it (Label | A | B | =, then two rows of
// sum cells at the bottom). The sums, the left-to-right rule and the loop check are in calculator/model.ts.
//
// Making an "=" cell: click it, press = on the calculator, click a cell, press + − × ÷, click the next cell... and
// = saves it. The cells chosen light up and the display reads "A1 + B3 − A5". Escape stops without saving.
// The quick way: each "=" cell has its own + − × ÷ buttons. Press one, click the cells one after another (another sign
// changes the operation for the cells after it), then Enter or a click on the "=" cell saves "A1 + B1 + A2". Escape
// stops. → cell puts the number on the display into the chosen A or B cell. Sheets
// save as small .calc files.
import { h, on } from '../core/dom.ts';
import { baseName, parentPath } from '../fs/names.ts';
import { pickFile, pickSave } from '../shell/filepicker.ts';
import type { AppDef } from '../shell/types.ts';
import { APPS } from './catalog.ts';
import { createDocWindow } from '../shell/docwindow.ts';
import { classicBar } from '../shell/menubar.ts';
import { helpMenu } from './classic-menus.ts';
import {
  Calculator, cellId, cellName, cellText, describe, emptySheet, evaluate, isSumCell, OPS, opTitle, chainAdd, chainBack, chainPrompt, chainShown, parseNumber,
  isRounded, parseSheet, show, sumProblem,
  type Col, type Op, type RowId, type SheetData, type Sum,
} from './calculator/model.ts';

const ROW_HEIGHT = 28;
const PAD_WIDTH = 280;
const WIDE_WIDTH = 820;
const MAX_FILE = 256 * 1024;
/** Below this window width the sheet goes under the keypad instead of beside it. */
const STACK_WIDTH = 560;

export const calculatorApp: AppDef = {
  ...APPS.calculator,
  async launch(app, arg) {
    const shell = app.shell;
    // The window: the menu bar across the top, the calculator and its sheet under it.
    app.root.classList.add('calc-app');
    const body = h('div', { class: 'calc' });
    const calc = new Calculator();
    let data: SheetData = emptySheet();
    // What counts as a change: everything but the row count, which follows the window's height (opening or Extend is not an edit).
    const content = () => JSON.stringify({ ...data, rows: 0 });
    let savedJson = content();
    let selected: string | null = null;
    /** Making a sum. `chain` is set when it was started by a "=" cell's own + − × ÷ button: the operation for the
     *  next cell clicked. */
    let building: { target: string; sum: Sum; op: Op | null; chain?: Op } | null = null;
    let open = false;
    let pickedBy: string | null = null;

    // ---- The calculator (left) ----
    const history = h('div', { class: 'calc-history', 'aria-hidden': 'true' });
    const display = h('output', { class: 'calc-display', 'aria-live': 'polite', 'aria-label': 'Display' });
    const key = (label: string, cls: string, title = label) => h('button', { type: 'button', class: `calc-key ${cls}`, title, 'aria-label': title, 'data-key': label }, label);
    const keys = h('div', { class: 'calc-keys' },
      key('CE', 'fn', 'Clear entry'), key('C', 'fn', 'Clear all (Escape)'), key('⌫', 'fn', 'Back one digit'), key('÷', 'op', 'Divide'),
      key('7', 'num'), key('8', 'num'), key('9', 'num'), key('×', 'op', 'Times'),
      key('4', 'num'), key('5', 'num'), key('6', 'num'), key('−', 'op', 'Minus'),
      key('1', 'num'), key('2', 'num'), key('3', 'num'), key('+', 'op', 'Plus'),
      key('±', 'fn', 'Change sign'), key('0', 'num'), key('.', 'num', 'Decimal point'), key('=', 'eq', 'Equals'));
    const extendBtn = h('button', { type: 'button', class: 'tool wide', 'aria-expanded': 'false', title: 'Open a sheet beside the calculator' }, 'Extend ▸');
    const toCellBtn = h('button', { type: 'button', class: 'tool wide', hidden: true, title: 'Put the number on the display into the chosen A or B cell' }, '→ cell');
    const pad = h('div', { class: 'calc-pad', tabindex: '0' }, h('div', { class: 'calc-screen' }, history, display), keys,
      h('div', { class: 'calc-actions' }, extendBtn, toCellBtn));

    // ---- The sheet (right) ----
    const openBtn = h('button', { type: 'button', class: 'tool wide', title: 'Open a saved sheet (Ctrl+O)' }, 'Open...');
    const saveBtn = h('button', { type: 'button', class: 'tool wide', title: 'Save the sheet (Ctrl+S)' }, 'Save');
    const saveAsBtn = h('button', { type: 'button', class: 'tool wide', title: 'Save a copy under another name' }, 'Save as...');
    const clearBtn = h('button', { type: 'button', class: 'tool wide', title: 'Empty the chosen cell (Delete)' }, 'Clear cell');
    const note = h('div', { class: 'calc-note', role: 'status' });
    const grid = h('div', { class: 'calc-grid', role: 'grid', 'aria-label': 'Sheet' });
    const sheet = h('div', { class: 'calc-sheet', hidden: true }, h('div', { class: 'toolbar' }, openBtn, saveBtn, saveAsBtn, clearBtn), note, grid);
    body.append(pad, sheet);

    const cells = new Map<string, HTMLElement>();
    // A sum being made (a cell clicked for it) is work too: closing asks, rather than dropping it without a word.
    const dirty = () => content() !== savedJson || (!!building && building.sum.refs.length > 0);
    const title = () => {
      const path = file.path;
      app.setTitle(path ? `${baseName(path)} - Calculator` : 'Calculator');
      app.setDirty(dirty());
    };

    function paint() {
      display.textContent = building?.chain ? chainShown(building.sum, building.chain, data.rows)
        : building ? describe(building.sum, data.rows, building.op) || 'Click a cell' : calc.display;
      // A result rounded to fit is marked so (drawn by the style sheet, so the display's text is only the number),
      // with its full value in the tip; → cell writes it whole.
      const rounded = !building && calc.rounded;
      display.classList.toggle('rounded', rounded);
      display.title = rounded ? `Rounded to fit. The full number is ${cellText(calc.value)}; → cell writes it whole.` : '';
      // A long number gets a smaller size rather than losing digits off the edge.
      display.classList.toggle('long', !building && (display.textContent ?? '').length + (rounded ? 2 : 0) > 13);
      history.textContent = building?.chain ? `Making ${cellName(building.target, data.rows)}:  Enter saves, Esc stops`
        : building ? `Making ${cellName(building.target, data.rows)}:  = saves, Esc stops` : calc.history;
      display.classList.toggle('building', !!building);
      for (const b of keys.querySelectorAll<HTMLElement>('.calc-key.op')) b.classList.toggle('on', !building && calc.lit === b.dataset.key);
      toCellBtn.hidden = !open;
      // Show which key comes next: = after choosing an "=" cell; + − × ÷ after clicking a cell for a sum.
      const wantsEquals = !building && open && selected !== null && isSumCell(selected);
      const wantsOp = !!building && !building.chain && building.sum.refs.length > 0 && building.op === null;
      keys.querySelector('.calc-key.eq')!.classList.toggle('gleam', wantsEquals);
      for (const b of keys.querySelectorAll<HTMLElement>('.calc-key.op')) b.classList.toggle('gleam', wantsOp);
    }

    function recalc() {
      const values = evaluate(data);
      for (const [id, el] of cells) {
        if (!isSumCell(id)) continue;
        const v = values.get(id);
        const box = el.querySelector('.calc-sum')!;
        if (typeof v === 'string') {
          box.textContent = v;
          box.classList.remove('rounded');
          el.title = v;
          el.classList.add('problem');
        } else {
          box.textContent = v === undefined ? '' : show(v);
          // A result rounded to fit is marked so (by the style sheet), with its full value in the tip.
          const rounded = v !== undefined && isRounded(v);
          box.classList.toggle('rounded', rounded);
          el.title = (data.sums[id] ? `${cellName(id, data.rows)} = ${describe(data.sums[id], data.rows)}` : `${cellName(id, data.rows)}: click, then press = on the calculator to make a sum`)
            + (rounded ? ` (rounded to fit; the full number is ${cellText(v)})` : '');
          el.classList.remove('problem');
        }
      }
      for (const [id, el] of cells) {
        el.classList.toggle('chosen', id === selected);
        el.classList.toggle('lit', !!building && (building.sum.refs.includes(id) || building.target === id));
        el.classList.toggle('target', !!building && building.target === id);
        for (const b of el.querySelectorAll<HTMLElement>('.calc-op')) b.classList.toggle('on', !!building?.chain && building.target === id && b.dataset.op === building.chain);
      }
      title();
    }

    /** Rows fixed height, as many as fit, never fewer than the rows that hold something. */
    function fitRows() {
      const room = Math.floor((grid.clientHeight || 360) / ROW_HEIGHT) - 3;
      let used = 1;
      for (const id of [...Object.keys(data.values), ...Object.keys(data.sums), ...Object.values(data.sums).flatMap(s => s.refs)]) {
        const n = Number(id.slice(1));
        if (Number.isInteger(n)) used = Math.max(used, n);
      }
      const rows = Math.max(5, used, room);
      if (rows !== data.rows || cells.size === 0) {
        data.rows = rows;
        build();
      }
    }

    function build() {
      // Rows change when the note above the grid wraps or the window is resized; the cell in use keeps the focus.
      const active = document.activeElement;
      const keep = active && grid.contains(active) ? active.closest<HTMLElement>('[data-id]')?.dataset.id : undefined;
      cells.clear();
      const head = h('div', { class: 'calc-row head', role: 'row' },
        h('span', { class: 'calc-no', role: 'columnheader' }, ''),
        ...['Label', 'A', 'B', '='].map(t => h('span', { class: 'calc-h', role: 'columnheader' }, t)));
      const rowIds: RowId[] = [...Array.from({ length: data.rows }, (_, i) => i + 1), 'f1', 'f2'];
      const rows = rowIds.map((row, i) => {
        const foot = typeof row === 'string';
        return h('div', { class: `calc-row${foot ? ' foot' : ''}${row === 'f1' ? ' first-foot' : ''}`, role: 'row' },
          h('span', { class: 'calc-no', role: 'rowheader' }, String(i + 1)),
          ...(['L', 'A', 'B', 'R'] as Col[]).map(col => cell(cellId(col, row))));
      });
      grid.replaceChildren(head, ...rows);
      if (keep) {
        const el = cells.get(keep);
        (el?.querySelector('input') ?? el)?.focus({ preventScroll: true });
      }
      recalc();
    }

    function cell(id: string): HTMLElement {
      const col = id[0] as Col;
      let el: HTMLElement;
      if (isSumCell(id)) {
        el = h('div', { class: 'calc-cell sum', role: 'gridcell', tabindex: '0', 'data-id': id, 'aria-label': cellName(id, data.rows) }, h('span', { class: 'calc-sum' }));
        // The "=" column's own + − × ÷: one cell, the operation, the next cell. (Off the Tab order: = on the keypad
        // makes the same sums from the keyboard.) The sign is drawn by the style sheet from data-op, so the cell's
        // text is still only its number.
        if (col === 'R') {
          const ops = h('span', { class: 'calc-ops' }, ...(['×', '+', '−', '÷'] as Op[]).map(op =>
            h('button', { type: 'button', class: 'calc-op', tabindex: '-1', 'data-op': op, title: opTitle(op, id, data.rows), 'aria-label': opTitle(op, id, data.rows) })));
          // While another cell's sum is being made, a press on these buttons picks this cell (it is easy to hit one
          // when clicking the cell); otherwise the press is the button's own.
          const picking = () => !!building && building.target !== id;
          on(ops, 'mousedown', (event: MouseEvent) => {
            event.preventDefault();
            if (picking()) return;
            event.stopPropagation();
            pickedBy = null;
          }, app.signal);
          on(ops, 'click', (event: MouseEvent) => {
            event.stopPropagation();
            if (pickedBy === id) {
              pickedBy = null;
              return;
            }
            const op = (event.target as HTMLElement).closest<HTMLElement>('.calc-op')?.dataset.op as Op | undefined;
            if (op) startChain(id, op);
          }, app.signal);
          el.prepend(ops);
        }
        on(el, 'focus', () => !building && selected !== id && choose(id), app.signal);
      } else if (col === 'L' && id.includes('f')) {
        el = h('div', { class: 'calc-cell blank', role: 'gridcell', 'data-id': id });
      } else {
        const input = h('input', {
          type: 'text', class: `calc-input${col === 'L' ? '' : ' num'}`, value: data.values[id] ?? '', spellcheck: false, autocomplete: 'off',
          inputmode: col === 'L' ? 'text' : 'decimal', maxlength: col === 'L' ? 60 : 20, 'aria-label': cellName(id, data.rows),
        });
        el = h('div', { class: `calc-cell${col === 'L' ? ' label' : ''}`, role: 'gridcell', 'data-id': id }, input);
        on(input, 'input', () => {
          if (col !== 'L') {
            // Said in words as well as colour: a screen reader hears it, and pointing at the box shows why.
            const bad = input.value.trim() !== '' && parseNumber(input.value) === null;
            input.classList.toggle('bad', bad);
            input.setAttribute('aria-invalid', String(bad));
            input.title = bad ? 'Not a number: type digits, with a point for decimals.' : '';
          }
          if (input.value === '') delete data.values[id];
          else data.values[id] = input.value;
          recalc();
        }, app.signal);
        // Tab while making a sum moves to the next cell to pick (Space picks it); it does not choose the cell.
        on(input, 'focus', () => !building && choose(id), app.signal);
      }
      // While making a sum, a click picks the cell instead of typing in it.
      on(el, 'mousedown', (event: MouseEvent) => {
        // The click that follows a pick is part of the pick: the last pick saves the sum, and that click must not
        // then choose the cell and talk over "Saved".
        pickedBy = building ? id : null;
        if (building) {
          event.preventDefault();
          pick(id);
        }
      }, app.signal);
      on(el, 'click', () => {
        if (pickedBy === id) {
          pickedBy = null;
          return;
        }
        if (!building) choose(id);
      }, app.signal);
      // The keyboard way to pick a cell while making a sum: Tab to it, then Space.
      // The other keys are the calculator's while a sum is made (+ − × ÷, = or Enter, Backspace, Escape): none of them
      // types into the cell, which would put "*" or "=" over the number in it.
      on(el, 'keydown', (event: KeyboardEvent) => {
        if (!building) return;
        if (event.key === ' ') {
          event.preventDefault();
          event.stopPropagation();
          pick(id);
        } else if (!event.ctrlKey && !event.metaKey && !event.altKey && (event.key.length === 1 || event.key === 'Backspace' || event.key === 'Delete')) {
          event.preventDefault();
        }
      }, app.signal);
      cells.set(id, el);
      return el;
    }

    function choose(id: string) {
      selected = id;
      if (isSumCell(id)) {
        cells.get(id)?.focus();
        note.textContent = data.sums[id]
          ? `${cellName(id, data.rows)} = ${describe(data.sums[id], data.rows)}. Press = on the calculator to make it again, or Delete to empty it.`
          : `${cellName(id, data.rows)} is a sum cell. Press = on the calculator, then click cells and press + − × ÷ between them.`;
      } else note.textContent = id[0] === 'L' ? 'Labels are text only.' : '→ cell puts the calculator\'s number here.';
      paint();
      recalc();
    }

    function pick(id: string) {
      if (!building) return;
      if (id[0] === 'L') {
        note.textContent = 'Labels are text, so a sum cannot use them. Click an A, B or = cell.';
        return;
      }
      const { sum } = building;
      if (building.chain) return pickChain(id);
      const wantsCell = sum.refs.length === 0 || building.op !== null;
      if (wantsCell) {
        if (building.op) sum.ops.push(building.op);
        sum.refs.push(id);
        building.op = null;
      } else {
        // Clicking again before an operator swaps the last cell.
        sum.refs[sum.refs.length - 1] = id;
      }
      note.textContent = 'Press + − × ÷ for the next cell, or = to save.';
      paint();
      recalc();
    }

    /** A "=" cell's + − × ÷ button: then the cells, one after another. Pressed again while making that cell's sum, it
     *  changes the operation for the cells after it. */
    function startChain(target: string, op: Op) {
      if (building?.chain && building.target === target) building.chain = op;
      else building = { target, sum: { refs: [], ops: [] }, op: null, chain: op };
      selected = target;
      cells.get(target)?.focus({ preventScroll: true });
      chainNote();
    }

    /** The note while clicking cells: what to do next, or (`problem`) why that click was refused. */
    function chainNote(problem = '') {
      if (!building?.chain) return;
      note.textContent = problem ? `${problem} Click another cell, or Esc to stop.` : chainPrompt(building.target, building.chain, building.sum, data.rows);
      paint();
      recalc();
    }

    function pickChain(id: string) {
      if (!building?.chain) return;
      const { target, chain } = building;
      // Clicking the "=" cell being made saves it.
      if (id === target) return finishChain();
      // A cell that uses the "=" cell being made is refused at once, with the reason.
      const problem = sumProblem(data, target, { refs: [id], ops: [] });
      if (problem) return chainNote(problem);
      building.sum = chainAdd(building.sum, chain, id);
      chainNote();
    }

    function finishChain() {
      if (!building?.chain) return;
      if (building.sum.refs.length === 0) return chainNote('Click at least one cell first.');
      finishSum();
    }

    function startSum(target: string) {
      building = { target, sum: { refs: [], ops: [] }, op: null };
      note.textContent = `Making ${cellName(target, data.rows)}: click a cell.`;
      paint();
      recalc();
    }

    function finishSum() {
      if (!building) return;
      const { target, sum } = building;
      const problem = sumProblem(data, target, sum);
      if (problem) {
        note.textContent = problem;
        return;
      }
      data.sums[target] = { refs: [...sum.refs], ops: [...sum.ops] };
      building = null;
      selected = null; // the next = is the calculator's own again
      note.textContent = `Saved ${cellName(target, data.rows)} = ${describe(data.sums[target], data.rows)}.`;
      paint();
      recalc();
    }

    function stopSum() {
      if (!building) return;
      building = null;
      selected = null;
      note.textContent = 'Stopped. Nothing was changed.';
      paint();
      recalc();
    }

    function press(k: string) {
      if (building?.chain) {
        if (k === 'C') return stopSum();
        if (k === '=') return finishChain();
        // Another sign changes the operation for the next cell.
        if (OPS.includes(k as Op)) return startChain(building.target, k as Op);
        // ⌫ takes the last cell clicked off again.
        if (k === '⌫' && building.sum.refs.length) building.sum = chainBack(building.sum);
        return chainNote();
      }
      if (building) {
        if (k === '=') return finishSum();
        if (k === 'C') return stopSum();
        if (OPS.includes(k as Op)) {
          if (building.sum.refs.length === 0) note.textContent = 'Click a cell first.';
          else building.op = k as Op;
          return paint();
        }
        if (k === '⌫' && building.op) {
          building.op = null;
          return paint();
        }
        note.textContent = 'While making a sum: click cells, press + − × ÷ between them, = to save, Esc to stop.';
        return;
      }
      if (k === '=' && open && selected && isSumCell(selected)) return startSum(selected);
      // Any other key means the calculator is in use again: a sum cell clicked only to look at it no longer takes =.
      if (selected && isSumCell(selected)) {
        selected = null;
        recalc();
      }
      if (/^[\d.]$/.test(k)) calc.digit(k);
      else if (OPS.includes(k as Op)) calc.operator(k as Op);
      else if (k === '=') calc.equals();
      else if (k === 'C') calc.clear();
      else if (k === 'CE') calc.clearEntry();
      else if (k === '⌫') calc.back();
      else if (k === '±') calc.negate();
      paint();
    }

    function toCell() {
      if (!selected || isSumCell(selected) || selected[0] === 'L') {
        note.textContent = 'Click an A or B cell first; → cell puts the calculator\'s number there.';
        return;
      }
      if (calc.error || !Number.isFinite(calc.value)) {
        note.textContent = 'The display shows an error, so there is no number to put in a cell.';
        return;
      }
      data.values[selected] = cellText(calc.value);
      const input = cells.get(selected)?.querySelector('input');
      if (input) {
        input.value = data.values[selected];
        input.classList.remove('bad');
        input.removeAttribute('aria-invalid');
        input.title = '';
      }
      note.textContent = `Put ${data.values[selected]} in ${cellName(selected, data.rows)}.`;
      recalc();
    }

    function clearCell() {
      if (!selected) return;
      if (data.sums[selected]) delete data.sums[selected];
      delete data.values[selected];
      const input = cells.get(selected)?.querySelector('input');
      if (input) input.value = '';
      note.textContent = `Emptied ${cellName(selected, data.rows)}.`;
      recalc();
    }

    function setOpen(value: boolean) {
      open = value;
      sheet.hidden = !value;
      body.classList.toggle('wide', value);
      extendBtn.textContent = value ? '◂ Fold' : 'Extend ▸';
      extendBtn.setAttribute('aria-expanded', String(value));
      app.setWidth(value ? WIDE_WIDTH : PAD_WIDTH + 16);
      if (value) requestAnimationFrame(() => fitRows());
      else stopSum();
      paint();
      title();
    }

    // ---- Files ----
    // What a save writes, taken when the save starts: a change made while it is on its way stays unsaved.
    const snapshot = () => ({ json: content(), bytes: new TextEncoder().encode(JSON.stringify(data, null, 1)) });
    /** Which file this window has open, and its Save and Save as (one at a time; a sheet opened meanwhile is left alone). */
    const file = createDocWindow(shell, {
      signal: app.signal,
      // A sum still being made is not in the sheet yet: Save says to finish or stop it, so it is neither lost nor
      // marked saved without it.
      prepare: async () => {
        if (!building) return true;
        await shell.dialogs.alert('Finish the sum first', `${cellName(building.target, data.rows)} is still being made, so the sheet was not saved. Press ${building.chain ? 'Enter' : '='} to finish it, or Esc to stop, then save.`);
        return false;
      },
      snapshot,
      saved: snap => {
        savedJson = snap.json;
        title();
      },
      moved: p => {
        if (p) app.setPath?.(p);
      },
      pickTarget: async () => {
        const path = file.path;
        const folder = path ? parentPath(path) : '/Documents';
        const chosen = await pickSave(shell, {
          title: 'Save sheet as',
          folder,
          name: path ? baseName(path) : 'Sums.calc',
          unique: true,
          ok: 'Save',
          types: [{ label: 'Calculator sheet', ext: ['calc'] }],
        });
        if (!chosen) return null;
        // The window gives the path the .calc ending; added here only if it ever comes back without one.
        const target = /\.calc$/i.test(chosen.path) ? chosen.path : `${chosen.path}.calc`;
        if (target === chosen.path) return { path: target, replace: chosen.replace, id: chosen.id };
        const existing = await shell.fs.stat(target).catch(() => null);
        const replace = !!existing;
        if (replace && !(await shell.dialogs.confirm({ title: 'Replace it?', text: `“${baseName(target)}” already exists. Replace it with this one?`, ok: 'Replace', danger: true, cancel: 'Cancel' }))) return null;
        return { path: target, replace, id: existing?.id };
      },
    });
    const saveAs = () => file.saveAs();
    const save = () => file.save();
    // The close question offers Save.
    app.onSave?.(save);

    /** Reads a .calc file into this window. False (after saying why) when it cannot be read. */
    async function load(name: string, fresh: boolean): Promise<boolean> {
      try {
        const entry = await shell.fs.stat(name);
        if (!entry || entry.kind !== 'file') throw new Error('gone');
        if (entry.size > MAX_FILE) throw new SyntaxError('too big');
        data = parseSheet(new TextDecoder().decode(await shell.fs.readFile(name)));
        file.open(name, entry.id);
        savedJson = content();
        return true;
      } catch (error) {
        const after = fresh ? ' A new sheet was started instead.' : '';
        await shell.dialogs.alert('Could not open the sheet', error instanceof SyntaxError
          ? `This file is not a Calculator sheet, or it is damaged. It is safe where it is.${after}`
          : `That file is not there any more. It may have been moved or deleted.${after}`);
        return false;
      }
    }

    /** File > Open...: a sheet opens here if this window has nothing in it yet, otherwise in a new window. */
    async function openSheet(): Promise<void> {
      const chosen = await pickFile(shell, {
        title: 'Open a sheet',
        folder: file.path ? parentPath(file.path) : '/Documents',
        ok: 'Open',
        types: [{ label: 'Calculator sheet', ext: ['calc'] }],
      });
      if (!chosen) {
        pad.focus();
        return;
      }
      if (file.path || dirty()) {
        void shell.openApp('calculator', chosen);
        return;
      }
      if (!(await load(chosen, false))) return;
      if (building) stopSum();
      selected = null;
      cells.clear();
      if (open) fitRows();
      else setOpen(true);
      title();
      paint();
    }

    if (arg) await load(arg, true);

    // ---- Wiring ----
    on(keys, 'click', (event: MouseEvent) => {
      const k = (event.target as HTMLElement).closest<HTMLElement>('.calc-key')?.dataset.key;
      if (k) press(k);
    }, app.signal);
    on(extendBtn, 'click', () => setOpen(!open), app.signal);
    on(toCellBtn, 'click', toCell, app.signal);
    on(clearBtn, 'click', clearCell, app.signal);
    on(openBtn, 'click', () => void openSheet(), app.signal);
    on(saveBtn, 'click', () => void save(), app.signal);
    on(saveAsBtn, 'click', () => void saveAs(), app.signal);
    new ResizeObserver(() => open && fitRows()).observe(grid);
    // The sheet goes under the keypad in a narrow window, as it does on a narrow screen.
    new ResizeObserver(() => body.classList.toggle('stacked', body.clientWidth > 0 && body.clientWidth < STACK_WIDTH)).observe(body);
    on(app.root, 'keydown', (event: KeyboardEvent) => {
      // While a sum is made the cells only take picks, so their keys go to the calculator.
      const typing = (event.target as HTMLElement).tagName === 'INPUT' && !building;
      const ctrl = event.ctrlKey || event.metaKey;
      if (ctrl && event.key.toLowerCase() === 's') {
        event.preventDefault();
        if (open) void (event.shiftKey ? saveAs() : save());
        return;
      }
      if (ctrl && !event.shiftKey && event.key.toLowerCase() === 'o') {
        event.preventDefault();
        if (!building) void openSheet();
        return;
      }
      if (event.key === 'Escape') {
        // Escape in a sheet cell is the cell's own business; it does not clear the calculator.
        if (typing && !building) return;
        event.preventDefault();
        if (building) stopSum();
        else press('C');
        return;
      }
      if (typing || ctrl || event.altKey) return;
      const map: Record<string, string> = { '*': '×', 'x': '×', '/': '÷', '-': '−', '+': '+', 'Enter': '=', '=': '=', 'Backspace': '⌫', ',': '.', 'Delete': 'Delete' };
      const k = /^[\d.]$/.test(event.key) ? event.key : map[event.key];
      if (!k) return;
      event.preventDefault();
      if (k === 'Delete') {
        if (open && selected && !building) clearCell();
        else press('CE');
      } else press(k);
    }, app.signal);

    // ---- Menu bar: File, Edit, View, Help (the keypad is the toolbar) ----
    const usable = () => !building;
    const bar = classicBar({
      menus: [
        { label: 'File', items: [
          { label: 'Open...', icon: 'open', shortcut: 'Ctrl+O', enabled: usable, action: () => void openSheet() },
          { label: 'Save sheet', icon: 'save', shortcut: 'Ctrl+S', enabled: () => open, action: () => void save() },
          { label: 'Save sheet as...', icon: 'save-as', shortcut: 'Ctrl+Shift+S', enabled: () => open, action: () => void saveAs() },
          { separator: true },
          { label: 'Close', icon: 'close', action: () => app.close() },
        ] },
        { label: 'Edit', items: [
          { label: 'Clear entry', enabled: usable, action: () => press('CE') },
          { label: 'Clear all', shortcut: 'Esc', enabled: usable, action: () => press('C') },
          { label: 'Back one digit', shortcut: 'Backspace', enabled: usable, action: () => press('⌫') },
          { label: 'Change sign', enabled: usable, action: () => press('±') },
          { separator: true },
          { label: 'Put the number in the chosen cell', shown: () => open, enabled: usable, action: toCell },
          { label: 'Clear cell', icon: 'delete', shortcut: 'Delete', shown: () => open, enabled: () => usable() && selected !== null, action: clearCell },
          { label: 'Stop making the sum', shortcut: 'Esc', shown: () => !!building, action: stopSum },
        ] },
        { label: 'View', items: [
          { label: 'Extended', checked: () => open, action: () => setOpen(!open) },
        ] },
        helpMenu(shell, [], app),
      ],
    }, { layer: shell.menus, signal: app.signal, scope: app.root, doc: () => pad, label: 'Calculator menu bar' });
    app.root.append(bar.el, body);

    paint();
    if (arg) setOpen(true);
    pad.focus();
  },
};
