// The Sheet group: a workbook open in Spreadsheet. Look: read_cells, sheet_info. Change (a card first): write_cells,
// add_formula, add_chart. Every job goes through Spreadsheet's own code by its surface (sheet/ai-surface.ts: the
// workbook's own typing, one batch a job; Insert › Chart's own chart) and is one step on its Undo. They work on a
// workbook open in its window; nothing is saved: the person saves.
import { plural } from '../../../core/format.ts';
import { addressOf, parseCellRef } from '../../../apps/sheet/refs.ts';
import { documentFor, documentForCard, doneWords, openOf, whereOf, named, plainWords } from '../opendoc.ts';
import type { SheetJob } from '../surfaces.ts';
import { ToolRefused, type Args, type ToolDef, type ToolGroup } from '../types.ts';

/** The chart kinds Spreadsheet makes (sheet/chart.ts CHART_TYPES). */
export const CHART_KINDS = ['column', 'bar', 'line', 'area', 'pie', 'doughnut', 'scatter'] as const;
/** The most cells read_cells gives back in one call. */
export const READ_CELLS_MOST = 400;

const PATH = { type: 'string', description: 'Its file (front workbook if not given)', maxLength: 1024 } as const;
const SHEET = { type: 'string', description: 'The sheet\'s name (the one shown when not given)', maxLength: 100 } as const;
const short = (s: string, most = 60) => (s.length > most ? `${s.slice(0, most)}...` : s);

/** The values of write_cells as rows: a row a line, cells split by | or tabs. */
export function cellRows(raw: string): string[][] {
  const lines = raw.replace(/\r\n?/g, '\n').replace(/\n+$/, '').split('\n');
  return lines.map(line => (line.includes('\t') ? line.split('\t') : line.includes('|') ? line.replace(/^\s*\|/, '').replace(/\|\s*$/, '').split('|') : [line]).map(c => c.trim()));
}

function jobOf(name: string, args: Args): SheetJob {
  const sheet = String(args.sheet ?? '');
  if (name === 'write_cells') return { op: 'write', sheet, at: String(args.cell), rows: cellRows(String(args.values ?? '')) };
  if (name === 'add_formula') return { op: 'formula', sheet, cell: String(args.cell), formula: String(args.formula ?? '') };
  return { op: 'chart', sheet, range: String(args.range), type: String(args.type ?? 'column'), title: String(args.title ?? '') };
}

function cardWhat(job: SheetJob, places: number): string {
  const on = job.sheet ? ` on the sheet “${job.sheet}”` : '';
  if (job.op === 'write') {
    // Each cell by its address, so the card shows where one value ends and the next begins.
    const at = parseCellRef(job.at.trim().replace(/\$/g, ''));
    if (!at) return `Type ${plural(places, 'cell')} in from ${job.at.toUpperCase()}${on}: ${short(job.rows.map(r => r.join(' | ')).join(' / '))}`;
    const cells = job.rows.flatMap((r, i) => r.map((v, j) => `${addressOf(at.col + j, at.row + i)} ${v ? `“${v}”` : 'empty'}`));
    return `Type ${plural(places, 'cell')}${on}: ${short(cells.join(', '), 120)}`;
  }
  if (job.op === 'formula') return `Put the formula ${short(job.formula.trim().startsWith('=') ? job.formula.trim() : `=${job.formula.trim()}`)} in ${job.cell.toUpperCase()}${on}`;
  return `Add a ${job.type} chart of ${job.range.toUpperCase()}${job.title ? ` titled “${short(job.title)}”` : ''}${on}`;
}

function changeTool(def: Omit<ToolDef, 'group' | 'kind' | 'describe' | 'run'>): ToolDef {
  return {
    ...def, group: 'Sheet', kind: 'change',
    async describe(args, ctx) {
      const doc = await documentForCard(args, ctx, 'sheet');
      const job = jobOf(def.name, args);
      const plan = doc.plan(job);
      if (!plan.ok) throw new ToolRefused(plainWords(plan.why));
      return { what: cardWhat(job, plan.places), where: whereOf(doc, ctx) };
    },
    async run(args, ctx) {
      const doc = await documentFor(args, ctx, 'sheet');
      const done = doc.apply(jobOf(def.name, args));
      if (!done.ok) return { ok: false, words: `Not done: ${plainWords(done.why)}` };
      const what = def.name === 'write_cells' ? `Typed in ${plural(done.places, 'cell')}` : def.name === 'add_formula' ? 'Put the formula in' : 'Added the chart';
      return { ok: true, words: doneWords(doc, ctx, what) + (done.note ? ` ${plainWords(done.note)}` : '') };
    },
  };
}

const sheetInfo: ToolDef = {
  name: 'sheet_info', group: 'Sheet', kind: 'look',
  description: 'Says which sheets the open workbook has, the cells each uses, its charts, and what is selected.',
  parameters: { type: 'object', properties: { path: PATH } },
  async run(args, ctx) {
    const doc = await documentFor(args, ctx, 'sheet');
    const info = doc.info();
    const lines = info.sheets.map(s => `${s.name}${s.shown ? ' (shown)' : ''}: ${s.used ? `cells in use ${s.used}` : 'empty'}${s.charts ? `, ${plural(s.charts, 'chart')}` : ''}`);
    lines.push(`Selected: ${info.selected}`);
    return { ok: true, words: `${named(doc)} has ${plural(info.sheets.length, 'sheet')}:`, data: { from: `sheet_info ${doc.path() ?? doc.name()}`, text: lines.join('\n') } };
  },
};

const readCells: ToolDef = {
  name: 'read_cells', group: 'Sheet', kind: 'look',
  description: 'Reads the cells of a block (like A1:D20; all the cells in use when not given): what each shows, and its formula.',
  parameters: { type: 'object', properties: { range: { type: 'string', description: 'Like A1:D20, or one cell like B7', maxLength: 40 }, sheet: SHEET, path: PATH } },
  async run(args, ctx) {
    const doc = await documentFor(args, ctx, 'sheet');
    const most = Math.max(20, Math.min(READ_CELLS_MOST, Math.floor(ctx.readLimit / 20)));
    const got = doc.read(String(args.sheet ?? ''), String(args.range ?? ''), most);
    if (!got.ok) throw new ToolRefused(plainWords(got.why));
    if (!got.cells.length) return { ok: true, words: `${got.range} on “${plainWords(got.sheet)}” is empty.` };
    let text = '';
    let shown = 0;
    for (const c of got.cells) {
      const line = `${c.at}: ${short(c.shown, 200)}${c.formula ? `  (formula ${short(c.formula, 200)})` : ''}`;
      if (text.length + line.length + 1 > ctx.readLimit) break;
      text += (shown ? '\n' : '') + line;
      shown++;
    }
    const more = got.more || shown < got.cells.length ? ` Only the first ${shown} cells with something in them are given: ask for a smaller block to see the rest.` : '';
    return { ok: true, words: `${plural(shown, 'cell')} of ${got.range} on “${plainWords(got.sheet)}” (empty cells left out).${more}`, data: { from: `read_cells ${doc.path() ?? doc.name()}`, text } };
  },
};

const writeCells = changeTool({
  name: 'write_cells',
  description: 'Types values into cells from a starting cell, as the person would type them (a value starting with = is a formula): a row a line, cells split by |.',
  parameters: {
    type: 'object',
    properties: { cell: { type: 'string', description: 'The top-left cell, like A5', maxLength: 12 }, values: { type: 'string', description: 'Like "Total | =SUM(B2:B4)"; tabs if a value holds |', maxLength: 50_000 }, sheet: SHEET, path: PATH },
    required: ['cell', 'values'],
  },
});

const addFormula = changeTool({
  name: 'add_formula',
  description: 'Puts a formula in one cell (like =SUM(B2:B4)) and says what it works out to.',
  parameters: { type: 'object', properties: { cell: { type: 'string', description: 'Like B5', maxLength: 12 }, formula: { type: 'string', description: 'Like =SUM(B2:B4)', maxLength: 8000 }, sheet: SHEET, path: PATH }, required: ['cell', 'formula'] },
});

const addChart = changeTool({
  name: 'add_chart',
  description: 'Adds a chart of a block of cells (the top row and left column as its names), as Insert › Chart does.',
  parameters: {
    type: 'object',
    properties: { range: { type: 'string', description: 'Like A1:B6', maxLength: 40 }, type: { type: 'string', enum: CHART_KINDS, description: 'column (the default), bar, line, area, pie, doughnut or scatter' }, title: { type: 'string', description: 'Optional: the chart\'s title', maxLength: 200 }, sheet: SHEET, path: PATH },
    required: ['range'],
  },
});

export const sheetGroup: ToolGroup = {
  name: 'Sheet',
  tools: [readCells, sheetInfo, writeCells, addFormula, addChart],
  offered: host => openOf(host, 'sheet').length > 0,
};
