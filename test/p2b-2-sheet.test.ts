// Spreadsheet correctness: Import CSV says what it would write over, PivotTables keep notes, validation and conditional
// format rules keep their meaning when their top cell is cleared, a table growing right takes a plain header, Switch
// Row/Column keeps to the chart's own cells, DAYS360 on a February month end, NUL characters in Remove Duplicates and
// UNIQUE, crafted paper names, and the PDF's letters it cannot show.
// Run: node --test test/p2b-2-sheet.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Workbook } from '../src/apps/sheet/workbook.ts';
import { parseCellRef } from '../src/apps/sheet/refs.ts';
import { CellError } from '../src/apps/sheet/values.ts';
import { chartFromRange, switchRowCol, type Chart } from '../src/apps/sheet/chart.ts';
import { cleanPage as sheetCleanPage, defaultPaper, pdfLettersLost } from '../src/apps/sheet/print.ts';
import { cleanPage as writeCleanPage, defaultPage as writeDefaultPage } from '../src/apps/write/model.ts';
import { cfLook } from '../src/apps/sheet/condfmt.ts';
import { newValidation, passes, validationAt } from '../src/apps/sheet/validate.ts';
import type { Validation } from '../src/apps/sheet/validate.ts';

function book(cells: Record<string, string>): Workbook {
  const wb = new Workbook();
  wb.dateOrder = 'dmy';
  for (const [addr, text] of Object.entries(cells)) {
    const r = parseCellRef(addr)!;
    wb.setInput(0, r.col, r.row, text);
  }
  return wb;
}
const at = (addr: string) => parseCellRef(addr)!;
const R = (a: string) => {
  const [x, y] = a.split(':');
  const p = at(x);
  const q = at(y ?? x);
  return { c0: p.col, r0: p.row, c1: q.col, r1: q.row };
};
const val = (wb: Workbook, addr: string) => {
  const v = wb.value(0, at(addr).col, at(addr).row);
  return v instanceof CellError ? v.code : v;
};

test('Import CSV counts the filled cells it would write over', () => {
  const wb = book({ A1: 'keep', B2: '=1+1', D9: 'far' });
  assert.equal(wb.importCovers(0, 0, 0, 'x,y\nz,w\n'), 2);
  assert.equal(wb.importCovers(0, 4, 0, 'x,y\nz,w\n'), 0);
});

test('a PivotTable does not write over a cell that holds only a note', () => {
  const wb = book({ A1: 'Cat', B1: 'N', A2: 'a', B2: '1' });
  wb.setNote(0, 4, 0, 'Keep this note');
  assert.throws(() => wb.addPivot(0, 'A1:B2', { col: 4, row: 0 }), /hold something/);
  assert.deepEqual(wb.notesOf(0).map(n => n.text), ['Keep this note']);
});

const rule = (f1: string): Validation => ({ ...newValidation([]), type: 'custom', f1 });
/** Does typing 5 in this cell pass its rule? */
const fine = (wb: Workbook, addr: string) => {
  const { col, row } = at(addr);
  return passes(wb, 0, validationAt(wb, 0, col, row)!, 5, col, row);
};

test('clearing the top cell of a relative validation rule keeps what the other cells check', () => {
  const wb = book({ B1: '1', B2: '-1', B3: '1' });
  wb.setValidation(0, R('A1:A3'), rule('B1>0'));
  // A2 checks B2 (-1): typing there breaks the rule.
  assert.equal(fine(wb, 'A2'), false);
  assert.equal(fine(wb, 'A3'), true);
  wb.setValidation(0, R('A1'), null);
  assert.deepEqual(wb.sheets[0].dv[0].ranges, [R('A2:A3')]);
  assert.equal(fine(wb, 'A2'), false, 'A2 must still check B2');
  assert.equal(fine(wb, 'A3'), true, 'A3 still checks B3');
});

test('clearing the top cell of a relative conditional format keeps what the other cells check', () => {
  const wb = book({ A1: '1', A2: '2', A3: '3', B1: '1', B2: '-1', B3: '1' });
  wb.addCf(0, { ranges: [R('A1:A3')], rule: { t: 'expr', f: 'B1>0', fmt: { b: true } } });
  assert.equal(cfLook(wb, 0, at('A2').col, at('A2').row)?.b, undefined);
  assert.equal(cfLook(wb, 0, at('A3').col, at('A3').row)?.b, true);
  wb.clearCf(0, R('A1'));
  assert.equal(cfLook(wb, 0, at('A2').col, at('A2').row)?.b, undefined, 'A2 must still look at B2');
  assert.equal(cfLook(wb, 0, at('A3').col, at('A3').row)?.b, true, 'A3 still looks at B3');
});

test('a table growing right takes the header as text, not the formula typed there', () => {
  const wb = book({ A1: 'Name', B1: 'Qty', A2: 'a', B2: '1' });
  wb.addTable(0, R('A1:B2'), { header: true });
  wb.setInput(0, at('C1').col, at('C1').row, '=UPPER("total")');
  assert.deepEqual(wb.sheets[0].tables[0].range, R('A1:C2'));
  assert.equal(wb.editText(0, at('C1').col, at('C1').row), 'TOTAL');
});

const place = { at: { col: 6, row: 1, dx: 0, dy: 0 }, w: 480, h: 288 };

test('Switch Row/Column refuses a chart whose series are not side by side', () => {
  const wb = book({
    A1: 'x', B1: 'one', C1: 'two', D1: 'three', A2: 'a', B2: '1', C2: '2', D2: '3', A3: 'b', B3: '4', C3: '5', D3: '6',
    A4: 'c', B4: '7', C4: '8', D4: '9', A5: 'd', B5: '1', C5: '2', D5: '3',
  });
  const made = chartFromRange(wb, 0, R('A1:D5'), 'column');
  assert.equal(made.series.length, 3);
  const ch: Chart = { ...made, id: 1, ...place, series: [made.series[0], made.series[2]] };
  assert.equal(switchRowCol(wb, 0, ch), null, 'column C is not in the chart and must not be pulled in');
  // Side by side still switches.
  const whole: Chart = { ...made, id: 1, ...place };
  assert.ok(switchRowCol(wb, 0, whole));
});

test('DAYS360, US method: the last day of February counts as the 30th for the start', () => {
  const wb = book({ A1: '=DAYS360(DATE(2026,2,28),DATE(2026,3,31))', A2: '=DAYS360(DATE(2026,2,28),DATE(2026,3,30))', A3: '=DAYS360(DATE(2011,1,30),DATE(2011,2,1))' });
  assert.equal(val(wb, 'A1'), 30);
  assert.equal(val(wb, 'A2'), 30);
  assert.equal(val(wb, 'A3'), 1);
});

test('NUL characters do not make different rows look the same', () => {
  const wb = book({ A1: 'a\u0000sb', B1: 'c', A2: 'a', B2: 'b\u0000sc' });
  assert.equal(wb.editText(0, 0, 0), 'a\u0000sb');
  const u = book({ A1: 'a\u0000sb', B1: 'c', A2: 'a', B2: 'b\u0000sc', D1: '=ROWS(UNIQUE(A1:B2))' });
  assert.equal(val(u, 'D1'), 2);
  assert.deepEqual(wb.removeDuplicates(0, R('A1:B2'), [0, 1], false), { removed: 0, kept: 2 });
});

test('a paper name such as "toString" is not taken as a paper', () => {
  assert.equal(sheetCleanPage({ paper: 'toString' }, () => null)?.paper, defaultPaper());
  assert.equal(sheetCleanPage({ paper: 'a3' }, () => null)?.paper, 'a3');
  const fallback = writeDefaultPage('en-GB');
  assert.equal(writeCleanPage({ paper: 'toString' }, fallback).paper, fallback.paper);
  assert.equal(writeCleanPage({ paper: 'constructor' }, fallback).paper, fallback.paper);
});

test('the PDF says which letters it would show as "?"', () => {
  const wb = book({ A1: 'Café', A2: 'Привет', A3: '東京' });
  assert.deepEqual(pdfLettersLost(wb, 0, 'Book.sheet').sort(), [...'Привет東京'].filter((c, i, a) => a.indexOf(c) === i).sort());
  assert.deepEqual(pdfLettersLost(book({ A1: 'Café 5 €' }), 0, 'Book.sheet'), []);
});
