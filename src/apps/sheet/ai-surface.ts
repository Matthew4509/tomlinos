// Spreadsheet's workbook for the AI's tools (ai/tools/surfaces.ts). Cells are typed in through the workbook's own
// typing (setInput: a formula, a number, a date or words, read as if the person typed it), all of a job inside one
// workbook.batch, so one Ctrl+Z (Spreadsheet's own Undo) takes the whole job back. A chart is made as Insert › Chart
// makes one (chartFromRange, then the chart layer's own insert: one snapshot step). Nothing is saved: the window shows
// the workbook as changed, and the person saves it.
import { CHART_TYPES, chartFromRange, refRange, type ChartType } from './chart.ts';
import { addressOf, colName, MAX_COLS, MAX_ROWS, parseCellRef, SyntaxProblem } from './refs.ts';
import { keyOf, parseEntry, type Range, type Workbook } from './workbook.ts';
import type { JobResult, SheetInfo, SheetJob, SheetSurface } from '../../ai/tools/surfaces.ts';

/** The most cells one write_cells job types in. */
export const WRITE_MOST = 2000;

/** What the surface needs from a Spreadsheet window. */
export interface SheetParts {
  wb: Workbook;
  name(): string;
  path(): string | null;
  /** Finishes a cell being typed in first; false when it cannot be (a wrong formula): nothing is then done. */
  commit(): boolean;
  /** After a change: redraws, and marks the window as changed. */
  changed(): void;
  /** Shows sheet `s`, as clicking its tab does; false when it cannot (a cell being typed in that cannot be finished). */
  show(s: number): boolean;
  /** Adds a chart of `range` on the sheet shown, as Insert › Chart does. */
  addChart(type: ChartType, range: Range, title: string | null): void;
  /** The cells selected, as an address ("B2" or "A1:C4"). */
  selected(): string;
}

const rangeText = (r: Range) => (r.c0 === r.c1 && r.r0 === r.r1 ? addressOf(r.c0, r.r0) : `${addressOf(r.c0, r.r0)}:${addressOf(r.c1, r.r1)}`);

/** The sheet a job names ('' for the one shown), or words for the model. */
function sheetOf(wb: Workbook, name: string): number | string {
  if (!name.trim()) return wb.active;
  const s = wb.sheets.findIndex(x => x.name.toLowerCase() === name.trim().toLowerCase());
  return s >= 0 ? s : `There is no sheet called “${name}”. The sheets are: ${wb.sheets.map(x => x.name).join(', ')}.`;
}

/** Why typing `input` in a cell would be refused (as the person typing it would be told), or null. */
function entryProblem(wb: Workbook, s: number, col: number, row: number, input: string): string | null {
  const pivot = wb.pivotAt(s, col, row);
  if (pivot) return `${addressOf(col, row)} is part of the PivotTable “${pivot.name}”, which writes its own cells.`;
  try {
    parseEntry(input, wb.dateOrder);
    return null;
  } catch (error) {
    if (error instanceof SyntaxProblem) return `${addressOf(col, row)}: ${error.message}`;
    throw error;
  }
}

export function sheetSurface(parts: SheetParts): SheetSurface {
  const wb = parts.wb;
  /** Checks a job, and with `apply` does it as one step. */
  const run = (job: SheetJob, apply: boolean): JobResult => {
    const s = sheetOf(wb, job.sheet);
    if (typeof s === 'string') return { ok: false, why: s };
    if (job.op === 'write' || job.op === 'formula') {
      const at = parseCellRef((job.op === 'write' ? job.at : job.cell).trim().replace(/\$/g, ''));
      if (!at) return { ok: false, why: `“${job.op === 'write' ? job.at : job.cell}” is not a cell address (like B7).` };
      const rows = job.op === 'write' ? job.rows : [[job.formula.trim().startsWith('=') ? job.formula.trim() : `=${job.formula.trim()}`]];
      const cells = rows.reduce((n, r) => n + r.length, 0);
      if (!cells) return { ok: false, why: 'There is nothing to type in.' };
      if (cells > WRITE_MOST) return { ok: false, why: `That is ${cells} cells; one job types in at most ${WRITE_MOST}.` };
      const wide = Math.max(...rows.map(r => r.length));
      if (at.col + wide > MAX_COLS || at.row + rows.length > MAX_ROWS) return { ok: false, why: 'That goes past the edge of the sheet.' };
      for (let r = 0; r < rows.length; r++) {
        for (let c = 0; c < rows[r].length; c++) {
          const problem = entryProblem(wb, s, at.col + c, at.row + r, rows[r][c]);
          if (problem) return { ok: false, why: problem };
        }
      }
      if (!apply) return { ok: true, places: cells };
      if (!parts.commit()) return { ok: false, why: 'A cell is being typed in and cannot be finished yet; the person needs to finish it first.' };
      try {
        wb.batch(() => {
          for (let r = 0; r < rows.length; r++) for (let c = 0; c < rows[r].length; c++) wb.setInput(s, at.col + c, at.row + r, rows[r][c]);
        });
      } finally {
        parts.changed();
      }
      if (job.op === 'formula') return { ok: true, places: 1, note: `${addressOf(at.col, at.row)} now shows ${wb.display(s, at.col, at.row) || '(nothing)'}.` };
      return { ok: true, places: cells };
    }
    // A chart.
    if (!CHART_TYPES.includes(job.type as ChartType)) return { ok: false, why: `A chart is one of: ${CHART_TYPES.join(', ')}.` };
    const got = refRange(wb, s, job.range.trim());
    if (!got) return { ok: false, why: `“${job.range}” is not a block of cells (like A1:B6).` };
    try {
      chartFromRange(wb, got.s, got.range, job.type as ChartType);
    } catch (error) {
      if (error instanceof SyntaxProblem) return { ok: false, why: error.message };
      throw error;
    }
    if (!apply) return { ok: true, places: 1 };
    if (got.s !== wb.active && !parts.show(got.s)) return { ok: false, why: 'A cell is being typed in and cannot be finished yet; the person needs to finish it first.' };
    if (!parts.commit()) return { ok: false, why: 'A cell is being typed in and cannot be finished yet; the person needs to finish it first.' };
    parts.addChart(job.type as ChartType, got.range, job.title.trim() ? job.title.trim() : null);
    return { ok: true, places: 1 };
  };

  return {
    kind: 'sheet', app: 'sheet',
    name: parts.name, path: parts.path,
    info(): SheetInfo {
      return {
        sheets: wb.sheets.map((sh, i) => {
          const used = wb.usedBounds(i);
          return { name: sh.name, used: used.cols && used.rows ? `A1:${colName(used.cols - 1)}${used.rows}` : null, charts: sh.charts.length, shown: i === wb.active };
        }),
        selected: parts.selected(),
      };
    },
    read(sheet, range, most) {
      const s = sheetOf(wb, sheet);
      if (typeof s === 'string') return { ok: false, why: s };
      let r: Range;
      if (range.trim()) {
        const got = refRange(wb, s, range.trim().replace(/\$/g, ''));
        if (!got) return { ok: false, why: `“${range}” is not a cell or a block of cells (like A1:D20).` };
        if (got.s !== s) return { ok: false, why: 'Name the sheet with the sheet argument, not inside the range.' };
        r = got.range;
      } else {
        const used = wb.usedBounds(s);
        if (!used.cols || !used.rows) return { ok: true, sheet: wb.sheets[s].name, range: 'A1', cells: [], more: false };
        r = { c0: 0, r0: 0, c1: used.cols - 1, r1: used.rows - 1 };
      }
      const cells: Array<{ at: string; shown: string; formula?: string }> = [];
      let more = false;
      const used = wb.usedBounds(s);
      for (let row = r.r0; row <= Math.min(r.r1, used.rows - 1) && !more; row++) {
        for (let col = r.c0; col <= Math.min(r.c1, used.cols - 1); col++) {
          const cell = wb.sheets[s].cells.get(keyOf(col, row));
          const shown = wb.display(s, col, row);
          if (!shown && cell?.f === undefined) continue;
          if (cells.length >= most) {
            more = true;
            break;
          }
          cells.push({ at: addressOf(col, row), shown, ...(cell?.f !== undefined ? { formula: `=${cell.f}` } : {}) });
        }
      }
      return { ok: true, sheet: wb.sheets[s].name, range: rangeText(r), cells, more };
    },
    plan: job => run(job, false),
    apply: job => run(job, true),
  };
}
