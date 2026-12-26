// Spreadsheet's Find (Ctrl+F) and Replace (Ctrl+H): a panel over the grid that stays open while the person works.
// The searching and replacing is in workbook.ts (findAll, replaceOne, replaceAll).
import { h, on } from '../../core/dom.ts';
import type { SheetContext } from './charts-ui.ts';
import { MAX_COLS, MAX_ROWS } from './refs.ts';
import { keyOf, type FindOptions, type Found } from './workbook.ts';

/** One window's Find and Replace panel. `drawTabs` redraws the sheet tabs when a match is on another sheet. */
export function findPanel(ctx: SheetContext, drawTabs: () => void): { openFind: (replace: boolean) => void } {
  const { wb, grid } = ctx;

  let panelShown: HTMLElement | null = null;

  /** Find (Ctrl+F) and Replace (Ctrl+H): a panel over the grid that stays open while the person works. */
  function openFind(replace: boolean): void {
    if (!grid.commit()) return;
    if (panelShown) {
      panelShown.dispatchEvent(new CustomEvent('find-mode', { detail: replace }));
      return;
    }
    const done = new AbortController();
    const what = h('input', { type: 'text', class: 'field', 'aria-label': 'Find what', autocomplete: 'off', spellcheck: false });
    const by = h('input', { type: 'text', class: 'field', 'aria-label': 'Replace with', autocomplete: 'off', spellcheck: false });
    const matchCase = h('input', { type: 'checkbox' });
    const whole = h('input', { type: 'checkbox' });
    const within = h('select', { class: 'field', 'aria-label': 'Within' }, h('option', { value: 'sheet' }, 'This sheet'), h('option', { value: 'book' }, 'Every sheet'));
    const lookIn = h('select', { class: 'field', 'aria-label': 'Look in' }, h('option', { value: 'values' }, 'Values (what cells show)'), h('option', { value: 'formulas' }, 'Formulas (what is typed)'));
    const status = h('p', { class: 'find-status', role: 'status', 'aria-live': 'polite' });
    const next = h('button', { type: 'button', class: 'btn primary' }, 'Find next');
    const one = h('button', { type: 'button', class: 'btn' }, 'Replace');
    const every = h('button', { type: 'button', class: 'btn' }, 'Replace all');
    const closeBtn = h('button', { type: 'button', class: 'btn' }, 'Close');
    const byRow = h('label', { class: 'find-row' }, h('span', {}, 'Replace with'), by);
    const lookRow = h('label', { class: 'find-row' }, h('span', {}, 'Look in'), lookIn);
    const panel = h('div', { class: 'find-panel', role: 'dialog', 'aria-label': 'Find and replace' },
      h('label', { class: 'find-row' }, h('span', {}, 'Find what'), what),
      byRow,
      h('div', { class: 'find-options' },
        h('label', {}, matchCase, ' Match case'),
        h('label', {}, whole, ' Match the whole cell'),
        h('label', { class: 'find-row' }, h('span', {}, 'Within'), within),
        lookRow),
      h('p', { class: 'find-hint' }, '* stands for any run of characters, ? for any one; ~* finds a star.'),
      status,
      h('div', { class: 'find-buttons' }, next, one, every, closeBtn));
    let replacing = replace;
    const mode = (r: boolean) => {
      replacing = r;
      byRow.hidden = !r;
      one.hidden = !r;
      every.hidden = !r;
      // Replace works on what is typed in cells (as in Excel), so it always looks in formulas.
      lookRow.hidden = r;
      status.textContent = '';
      (r && what.value ? by : what).focus();
      what.select();
    };
    const opts = (): FindOptions => ({
      text: what.value, matchCase: matchCase.checked, wholeCell: whole.checked,
      lookIn: replacing ? 'formulas' : (lookIn.value as 'values' | 'formulas'), allSheets: within.value === 'book',
    });
    /** Every match in view (cells in hidden rows and columns are skipped). */
    const matches = (): Found[] => wb.findAll(wb.active, opts()).filter(m => !wb.sheets[m.s].hiddenRows.has(m.row) && !wb.sheets[m.s].hiddenCols.has(m.col));
    const goTo = (m: Found) => {
      if (m.s !== wb.active) {
        if (!grid.setActiveSheet(m.s)) return;
        drawTabs();
      }
      grid.goTo(m.col, m.row);
    };
    const findNext = (): Found | null => {
      if (!what.value) {
        status.textContent = 'Type what to find.';
        return null;
      }
      const list = matches();
      if (!list.length) {
        status.textContent = `Nothing found for “${what.value}”.`;
        return null;
      }
      // The next match after the active cell (sheets in order from this one, then rows, then columns), round to the first.
      const a = grid.active();
      const order = (m: Found) => ((m.s - wb.active + wb.sheets.length) % wb.sheets.length) * MAX_ROWS * MAX_COLS + keyOf(m.col, m.row);
      const here = keyOf(a.col, a.row);
      const hit = list.find(m => order(m) > here) ?? list[0];
      goTo(hit);
      status.textContent = `${list.indexOf(hit) + 1} of ${list.length.toLocaleString()} ${list.length === 1 ? 'match' : 'matches'}.`;
      return hit;
    };
    on(next, 'click', () => void findNext(), done.signal);
    on(one, 'click', () => {
      const a = grid.active();
      const isMatch = matches().some(m => m.s === wb.active && m.col === a.col && m.row === a.row);
      if (isMatch) {
        if (wb.replaceOne(wb.active, a.col, a.row, opts(), by.value)) ctx.onChange();
        else status.textContent = 'That would break the formula in this cell, so it was left as it is.';
      }
      findNext();
    }, done.signal);
    on(every, 'click', () => {
      if (!what.value) {
        status.textContent = 'Type what to find.';
        return;
      }
      try {
        const r = wb.replaceAll(wb.active, opts(), by.value);
        ctx.onChange();
        status.textContent = r.changed
          ? `Replaced in ${r.changed.toLocaleString()} ${r.changed === 1 ? 'cell' : 'cells'}${r.skipped ? `; ${r.skipped} left as they were (the formula would break)` : ''}. Ctrl+Z takes it back.`
          : r.skipped ? `Nothing replaced: in ${r.skipped} ${r.skipped === 1 ? 'cell' : 'cells'} the formula would break.` : `Nothing found for “${what.value}”.`;
      } catch (error) {
        void ctx.report(error);
      }
    }, done.signal);
    const close = () => {
      done.abort();
      panel.remove();
      panelShown = null;
      grid.focus();
    };
    on(closeBtn, 'click', close, done.signal);
    on(panel, 'keydown', (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        close();
      } else if (event.key === 'Enter' && (event.target === what || event.target === by)) {
        event.preventDefault();
        void findNext();
      } else if ((event.ctrlKey || event.metaKey) && !event.shiftKey && (event.key.toLowerCase() === 'f' || event.key.toLowerCase() === 'h')) {
        event.preventDefault();
        mode(event.key.toLowerCase() === 'h');
      }
      // Keys typed here stay here (Ctrl+B is not bold for the grid).
      event.stopPropagation();
    }, done.signal);
    on(panel, 'find-mode', ((event: CustomEvent<boolean>) => mode(event.detail)) as EventListener, done.signal);
    on(what, 'input', () => {
      status.textContent = '';
    }, done.signal);
    ctx.signal.addEventListener('abort', () => done.abort());
    panelShown = panel;
    ctx.root.append(panel);
    mode(replace);
  }

  return { openFind };
}
