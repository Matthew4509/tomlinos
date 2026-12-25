// Spreadsheet commands on the selection that are more than one style change: borders by where each cell sits in the
// selection (its outer edges), merging (asking first when values would go), and a decimal place more or fewer.
import type { MenuItem } from '../../shell/menu.ts';
import type { SheetContext } from './charts-ui.ts';
import { isDateCode } from './numfmt.ts';
import type { CellStyle, Line } from './values.ts';

/** A style change for one cell, told which outer edges of the selection the cell is on. */
export type EdgeFn = (s: CellStyle, edge: { t: boolean; b: boolean; l: boolean; r: boolean }) => CellStyle;

/** A style change that depends on where each cell is in the selection (its outer edges): borders. One Undo. */
export function styleByEdge(ctx: SheetContext, fn: EdgeFn): void {
  const { wb, grid } = ctx;
  if (!grid.commit()) return;
  const sel = wb.formatArea(wb.active, grid.sel());
  try {
    // One step: a single Undo takes the whole border back.
    wb.batch(() => {
      for (let row = sel.r0; row <= sel.r1; row++) {
        for (let col = sel.c0; col <= sel.c1; col++) {
          wb.setStyle(wb.active, { c0: col, r0: row, c1: col, r1: row }, s => fn(s, { t: row === sel.r0, b: row === sel.r1, l: col === sel.c0, r: col === sel.c1 }));
        }
      }
    });
    ctx.onChange();
  } catch (error) {
    void ctx.report(error);
  }
}

/** The Borders menu. The line colour chosen in it is kept for the window's next borders (black when Automatic). */
export function borderMenu(ctx: SheetContext, palette: Array<[string, string]>): () => MenuItem[] {
  let penColour: string | undefined;
  return (): MenuItem[] => {
    const set = (fn: EdgeFn) => styleByEdge(ctx, fn);
    // Every line drawn takes the border colour chosen below (black when Automatic).
    const pen = (s: CellStyle): CellStyle => ({ ...s, bc: penColour });
    const edges = (line: Line, which: Array<'t' | 'b' | 'l' | 'r'>) => set((s, e) => {
      const out = pen(s);
      if (which.includes('t') && e.t) out.bt = line;
      if (which.includes('b') && e.b) out.bb = line;
      if (which.includes('l') && e.l) out.bl = line;
      if (which.includes('r') && e.r) out.br = line;
      return out;
    });
    return [
      { label: 'Bottom border', action: () => edges(true, ['b']) },
      { label: 'Top border', action: () => edges(true, ['t']) },
      { label: 'Left border', action: () => edges(true, ['l']) },
      { label: 'Right border', action: () => edges(true, ['r']) },
      { separator: true },
      { label: 'No borders', action: () => set(s => ({ ...s, bt: undefined, bb: undefined, bl: undefined, br: undefined, bc: undefined })) },
      { label: 'All borders', action: () => set(s => ({ ...pen(s), bt: true, bb: true, bl: true, br: true })) },
      { label: 'Outside borders', action: () => edges(true, ['t', 'b', 'l', 'r']) },
      { label: 'Thick outside borders', action: () => edges('medium', ['t', 'b', 'l', 'r']) },
      { separator: true },
      { label: 'Double bottom border', action: () => edges('double', ['b']) },
      { label: 'Thick bottom border', action: () => edges('medium', ['b']) },
      { label: 'Top and bottom border', action: () => edges(true, ['t', 'b']) },
      { label: 'Top and thick bottom border', action: () => set((s, e) => ({ ...pen(s), bt: e.t ? true : s.bt, bb: e.b ? 'medium' : s.bb })) },
      { label: 'Top and double bottom border', action: () => set((s, e) => ({ ...pen(s), bt: e.t ? true : s.bt, bb: e.b ? 'double' : s.bb })) },
      { separator: true },
      {
        label: 'Line colour',
        submenu: [
          { label: 'Automatic (black)', checked: !penColour, action: () => { penColour = undefined; } },
          ...palette.filter(([, hex]) => hex !== '#ffffff').map(([name, hex]) => ({ label: name, checked: penColour === hex, action: () => { penColour = hex; } })),
        ],
      },
    ];
  };
}

/** Merge: one cell made of several. Only the top-left value is kept, so the person is asked when others would go. */
export async function mergeCells(ctx: SheetContext, how: 'center' | 'all' | 'across'): Promise<void> {
  const { shell, wb, grid } = ctx;
  if (!grid.commit()) return;
  const range = grid.sel();
  if (range.c0 === range.c1 && (how === 'across' || range.r0 === range.r1)) {
    await shell.dialogs.alert('Select more than one cell', how === 'across' ? 'Merge across joins the cells of each selected row: select two or more columns.' : 'Select the cells to join into one, then choose Merge again.');
    return;
  }
  if (wb.mergeWouldLose(wb.active, range, how === 'across')) {
    const ok = await shell.dialogs.confirm({ title: 'Merge these cells?', text: 'Merging keeps only the value in the top-left cell; the others are cleared. You can undo this with Ctrl+Z.', ok: 'Merge' });
    if (!ok) return;
  }
  try {
    wb.merge(wb.active, range, how);
    grid.select(wb.growToMerges(wb.active, range), { col: range.c0, row: range.r0 });
    ctx.onChange();
  } catch (error) {
    void ctx.report(error);
  }
  grid.focus();
}

/** Whether any merged cells overlap the selection. */
export function mergedInSelection(ctx: SheetContext): boolean {
  const { wb, grid } = ctx;
  const s = grid.sel();
  return wb.sheets[wb.active].merges.some(m => m.c0 <= s.c1 && m.c1 >= s.c0 && m.r0 <= s.r1 && m.r1 >= s.r0);
}

export function unmergeCells(ctx: SheetContext): void {
  const { wb, grid } = ctx;
  if (!grid.commit()) return;
  wb.unmerge(wb.active, grid.sel());
  ctx.onChange();
}

/** The Merge menu: Merge & Center, Merge across, Merge cells, Unmerge cells. */
export function mergeMenu(ctx: SheetContext): MenuItem[] {
  return [
    { label: 'Merge & Center', action: () => void mergeCells(ctx, 'center') },
    { label: 'Merge across (each row)', action: () => void mergeCells(ctx, 'across') },
    { label: 'Merge cells', action: () => void mergeCells(ctx, 'all') },
    { label: 'Unmerge cells', disabled: !mergedInSelection(ctx), action: () => unmergeCells(ctx) },
  ];
}

/** A decimal place more (+1) or fewer (-1) in a cell's number format. */
export function moreOrFewerDecimals(s: CellStyle, d: number): CellStyle {
  // A format code gets a place more or less in its number parts; a date or time is left as it is.
  if (s.fmt === 'custom' && s.code) return isDateCode(s.code) ? s : { ...s, code: shiftDecimals(s.code, d) };
  const current = s.dec ?? (s.fmt === 'percent' ? 0 : s.fmt ? 2 : 0);
  const next = Math.max(0, Math.min(15, current + d));
  return { ...s, fmt: s.fmt ?? 'number', dec: next };
}

/** Adds (+1) or takes away (-1) a decimal place in every number part of a format code ("0.00" to "0.000"). */
export function shiftDecimals(code: string, d: number): string {
  return code.split(';').map(part => {
    if (!/[0#?]/.test(part.replace(/"[^"]*"/g, ''))) return part;
    const m = /\.([0#?]*)/.exec(part);
    if (m) {
      const run = d > 0 ? m[1] + '0' : m[1].slice(0, -1);
      return part.slice(0, m.index) + (run ? `.${run}` : '') + part.slice(m.index + m[0].length);
    }
    if (d < 0) return part;
    // No decimals yet: ".0" after the last placeholder.
    const last = Math.max(part.lastIndexOf('0'), part.lastIndexOf('#'), part.lastIndexOf('?'));
    return part.slice(0, last + 1) + '.0' + part.slice(last + 1);
  }).join(';');
}
