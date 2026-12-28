// A copy or cut in the Spreadsheet's grid keeps the sheet it came from, not its place in the list (consultant faults
// CB87 and CB2). The grid is built on the DOM stand-in; nothing is drawn. Run: node --test test/consult-b-sheet-clip.test.ts
import { standInDocument } from './dom-stand-in.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Shell } from '../src/shell/types.ts';
import { keyOf, Workbook } from '../src/apps/sheet/workbook.ts';

const page = globalThis as Record<string, unknown>;
page.ResizeObserver ??= class { observe() {} disconnect() {} unobserve() {} };
page.requestAnimationFrame ??= (_fn: () => void) => 0;
page.cancelAnimationFrame ??= () => {};
// Nothing is drawn: a canvas here has no 2-D context, as the grid allows for.
const proto = Object.getPrototypeOf(standInDocument.createElement('canvas')) as Record<string, unknown>;
proto.getContext ??= () => null;
const { createGrid } = await import('../src/apps/sheet/grid.ts');

function setUp() {
  const wb = new Workbook();
  wb.addSheet();
  wb.addSheet();
  for (let s = 0; s < 3; s++) wb.setInput(s, 0, 0, `sheet ${s + 1}`);
  const alerts: string[] = [];
  const shell = { dialogs: { alert: async (title: string) => { alerts.push(title); } }, toast: () => {}, report: async (_t: string, e: unknown) => { alerts.push(`report: ${String(e)}`); } } as unknown as Shell;
  const grid = createGrid(shell, wb, new AbortController().signal);
  return { wb, grid, alerts };
}

test('cut on a sheet, delete a sheet to its left: Paste does not empty the cells of the sheet that slid into its place (CB87)', async () => {
  const { wb, grid, alerts } = setUp();
  grid.setActiveSheet(1);
  grid.select({ c0: 0, r0: 0, c1: 0, r1: 0 });
  grid.copy(true);
  wb.deleteSheet(0);
  // Sheet 2 is now first; sheet 3 is now where sheet 2 was.
  grid.setActiveSheet(1);
  grid.select({ c0: 3, r0: 3, c1: 3, r1: 3 });
  grid.pasteSpecial('all');
  assert.equal(wb.display(1, 0, 0), 'sheet 3');
  assert.equal(wb.display(1, 3, 3), 'sheet 2');
  assert.equal(wb.display(0, 0, 0), '');
  await new Promise(r => setTimeout(r, 10));
  assert.deepEqual(alerts, []);
});

test('copy on a sheet, then delete that sheet: there is nothing to paste, and Column widths has no copy to read (CB2)', () => {
  const { wb, grid, alerts } = setUp();
  grid.setActiveSheet(2);
  grid.copy(false);
  assert.equal(grid.clip()?.sheet, 2);
  wb.deleteSheet(2);
  assert.equal(grid.clip(), null);
  assert.equal(grid.hasClip(), false);
  grid.setActiveSheet(0);
  grid.pasteSpecial('all');
  assert.deepEqual(alerts, ['Nothing copied in this window yet']);
  assert.equal(wb.sheets[0].cells.get(keyOf(0, 0))?.v, 'sheet 1');
});
