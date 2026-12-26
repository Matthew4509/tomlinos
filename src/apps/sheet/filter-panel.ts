// Spreadsheet's Filter: turning it on or off for the table round the active cell (Ctrl+Shift+L), and the ▾ list on a
// filter header (sort, Number or Text filters, a search box and a tick for each value). The work is in workbook.ts.
import { css, h, on } from '../../core/dom.ts';
import type { SheetContext } from './charts-ui.ts';
import { filterRuleMenu } from './data-ui.ts';
import { colName, MAX_ROWS } from './refs.ts';

/** One window's filter: `isOpen` says a ▾ list is showing (Escape in the window closes it). */
export function filterPanel(ctx: SheetContext): { toggleFilter: () => void; openFilter: (col: number, x: number, y: number) => void; closeFilter: () => void; isOpen: () => boolean } {
  const { shell, wb, grid } = ctx;

  /** Filter on or off (Ctrl+Shift+L). On: the table around the active cell (or the selected block) gets ▾ buttons. */
  function toggleFilter(): void {
    if (!grid.commit()) return;
    const sheet = wb.sheets[wb.active];
    try {
      if (sheet.filter) {
        wb.setFilter(wb.active, null);
        shell.toast('Filter off: every row shows again.');
      } else {
        const s = grid.sel();
        const a = grid.active();
        const range = s.r1 > s.r0 && s.r1 < MAX_ROWS - 1 ? s : wb.currentRegion(wb.active, a.col, a.row);
        if (wb.value(wb.active, a.col, a.row) === null && range.r0 === range.r1 && range.c0 === range.c1) {
          void shell.dialogs.alert('Nothing to filter here', 'Click a cell in a table (a header row with rows of data under it), then turn Filter on.');
          return;
        }
        wb.setFilter(wb.active, range);
        grid.goTo(range.c0, range.r0);
      }
      ctx.onChange();
    } catch (error) {
      void ctx.report(error);
    }
  }

  let filterBox: HTMLElement | null = null;
  const closeFilter = () => {
    filterBox?.remove();
    filterBox = null;
  };

  /** The ▾ list on a filter header: sort, a search box, and a tick for each value; OK keeps the ticked rows in view. */
  function openFilter(col: number, x: number, y: number): void {
    closeFilter();
    const f = wb.sheets[wb.active].filter;
    if (!f) return;
    const heading = wb.display(wb.active, col, f.range.r0) || `Column ${colName(col)}`;
    const values = wb.filterValues(wb.active, col);
    const kept = f.cols.get(col);
    const ruled = f.rules?.has(col) ?? false;
    const keptSet = kept ? new Set(kept.map(k => k.toLowerCase())) : null;
    const done = new AbortController();
    const close = () => {
      done.abort();
      closeFilter();
      grid.focus();
    };
    const sortBtn = (asc: boolean) => {
      const b = h('button', { type: 'button', class: 'filter-action' }, asc ? 'Sort A to Z (smallest first)' : 'Sort Z to A (largest first)');
      on(b, 'click', () => {
        try {
          wb.sortFilter(wb.active, col, asc);
          ctx.onChange();
        } catch (error) {
          void ctx.report(error);
        }
        close();
      }, done.signal);
      return b;
    };
    const clear = h('button', { type: 'button', class: 'filter-action', disabled: !kept && !ruled }, `Clear filter from “${heading.slice(0, 30)}”`);
    // Number filters or Text filters (by what the column mostly holds): a menu of conditions, each with its own screen.
    const ruleItems = filterRuleMenu(ctx, col);
    const numeric = ruleItems.some(it => 'label' in it && it.label === 'Top 10...');
    const rulesBtn = h('button', { type: 'button', class: 'filter-action', 'aria-haspopup': 'true' }, `${numeric ? 'Number' : 'Text'} filters ▸${ruled ? ' (on)' : ''}`);
    on(rulesBtn, 'click', () => {
      const r = rulesBtn.getBoundingClientRect();
      close();
      shell.menus.show(ruleItems, r.right, r.top);
    }, done.signal);
    on(clear, 'click', () => {
      wb.filterBy(wb.active, col, null);
      ctx.onChange();
      close();
    }, done.signal);
    const search = h('input', { type: 'search', class: 'field filter-search', placeholder: 'Search', 'aria-label': 'Search the values', autocomplete: 'off', spellcheck: false });
    const all = h('input', { type: 'checkbox' });
    const ticks = values.map(v => {
      const box = h('input', { type: 'checkbox' });
      box.checked = !keptSet || keptSet.has(v.toLowerCase());
      const row = h('label', { class: 'filter-value' }, box, h('span', {}, v === '' ? '(Blanks)' : v));
      return { v, box, row };
    });
    const list = h('div', { class: 'filter-list', role: 'group', 'aria-label': `Values in ${heading}` }, h('label', { class: 'filter-value filter-all' }, all, h('span', {}, '(Select all)')), ...ticks.map(t => t.row));
    const ok = h('button', { type: 'button', class: 'btn primary' }, 'OK');
    const cancel = h('button', { type: 'button', class: 'btn' }, 'Cancel');
    const shown = () => ticks.filter(t => !t.row.hidden);
    const sync = () => {
      const visible = shown();
      all.checked = visible.length > 0 && visible.every(t => t.box.checked);
      all.indeterminate = !all.checked && visible.some(t => t.box.checked);
      // As in Excel, OK needs at least one value ticked (none ticked would hide every row).
      ok.disabled = !ticks.some(t => t.box.checked && !t.row.hidden);
    };
    on(all, 'change', () => {
      for (const t of shown()) t.box.checked = all.checked;
      sync();
    }, done.signal);
    for (const t of ticks) on(t.box, 'change', sync, done.signal);
    on(search, 'input', () => {
      const q = search.value.trim().toLowerCase();
      for (const t of ticks) {
        t.row.hidden = q !== '' && !(t.v === '' ? '(blanks)' : t.v.toLowerCase()).includes(q);
        // Searching ticks what it finds, as Excel's search box does.
        if (q) t.box.checked = !t.row.hidden;
      }
      sync();
    }, done.signal);
    on(ok, 'click', () => {
      const keep = ticks.filter(t => t.box.checked && !t.row.hidden).map(t => t.v);
      try {
        wb.filterBy(wb.active, col, keep.length === values.length ? null : keep);
        const a = grid.active();
        if (wb.sheets[wb.active].hiddenRows.has(a.row)) grid.goTo(col, f.range.r0);
        ctx.onChange();
      } catch (error) {
        void ctx.report(error);
      }
      close();
    }, done.signal);
    on(cancel, 'click', close, done.signal);
    const box = h('div', { class: 'filter-box', role: 'dialog', 'aria-label': `Filter ${heading}` },
      sortBtn(true), sortBtn(false), clear, rulesBtn, search, list, h('div', { class: 'filter-buttons' }, ok, cancel));
    on(box, 'keydown', (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        close();
      } else if (event.key === 'Enter' && event.target === search && !ok.disabled) {
        event.preventDefault();
        ok.click();
      }
    }, done.signal);
    // A click outside closes it: listened for from the next turn, or the click that opened it would close it at once.
    setTimeout(() => {
      if (done.signal.aborted) return;
      on(document, 'pointerdown', (event: PointerEvent) => {
        if (event.target instanceof Node && !box.contains(event.target)) close();
      }, done.signal);
    }, 0);
    ctx.root.append(box);
    const host = ctx.root.getBoundingClientRect();
    css(box, { left: Math.max(0, Math.min(x - host.left, host.width - 260)), top: Math.max(0, Math.min(y - host.top, host.height - 340)) });
    filterBox = box;
    sync();
    search.focus();
  }

  return { toggleFilter, openFilter, closeFilter, isOpen: () => filterBox !== null };
}
