// Spreadsheet: a result past the largest number is an error everywhere (Excel shows #NUM!), not the word Infinity.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Workbook } from '../src/apps/sheet/workbook.ts';
import { parseCellRef } from '../src/apps/sheet/refs.ts';
import { CellError } from '../src/apps/sheet/values.ts';

const at = (a: string) => parseCellRef(a)!;
function book(cells: Record<string, string>): Workbook {
  const wb = new Workbook();
  wb.dateOrder = 'dmy';
  for (const [a, t] of Object.entries(cells)) wb.setInput(0, at(a).col, at(a).row, t);
  return wb;
}
const val = (wb: Workbook, a: string) => {
  const v = wb.value(0, at(a).col, at(a).row);
  return v instanceof CellError ? v.code : v;
};

test('SHE4-P1-2: a SUM past the largest number is an error everywhere (ISERROR TRUE, CSV not "Infinity")', () => {
  const wb = book({ A1: '1E+308', A2: '1E+308', B1: '=SUM(A1:A2)', C1: '=ISERROR(B1)', D1: '=ISNUMBER(B1)', E1: '=IFERROR(B1,"big")' });
  assert.equal(val(wb, 'B1'), '#NUM!');
  assert.equal(val(wb, 'C1'), true, 'ISERROR of a cell showing #NUM! is FALSE');
  assert.equal(val(wb, 'D1'), false, 'ISNUMBER of a cell showing #NUM! is TRUE');
  assert.equal(val(wb, 'E1'), 'big');
  const csv = wb.exportText(0, { c0: 1, r0: 0, c1: 1, r1: 0 }, ',');
  assert.ok(!/Infinity/.test(csv), `CSV wrote ${csv}`);
});

test('SHE4-P1-2: other ways past the largest number (times, power, a list, a product) are #NUM! too, and never Infinity or NaN', () => {
  const wb = book({
    A1: '1E+308',
    B1: '=A1*10',
    B2: '=A1+A1',
    B3: '=10^400',
    B4: '=PRODUCT(A1,A1)',
    B5: '=SUMPRODUCT(A1:A1,A1:A1)',
    B6: '=-A1*10',
    B7: '=AVERAGE(A1,A1)',
  });
  for (const a of ['B1', 'B2', 'B3', 'B4', 'B5', 'B6']) assert.equal(val(wb, a), '#NUM!', `${a} gave ${val(wb, a)}`);
  // Excel: AVERAGE of two 1E+308 is 1E+308 in Excel only when worked out without overflow; here it must at least not be Infinity.
  const avg = val(wb, 'B7');
  assert.ok(avg === '#NUM!' || (typeof avg === 'number' && Number.isFinite(avg)), `AVERAGE gave ${avg}`);
  const csv = wb.exportText(0, { c0: 1, r0: 0, c1: 1, r1: 6 }, ',');
  assert.ok(!/Infinity|NaN/.test(csv), `CSV wrote ${csv}`);
});

test('SHE4-P1-2: a list formula whose items run past the largest number holds #NUM! in those items', () => {
  const wb = book({ A1: '1E+308', A2: '2', B1: '=A1:A2*10' });
  assert.equal(val(wb, 'B1'), '#NUM!');
  assert.equal(val(wb, 'B2'), 20);
});

test('SHE4-P1-2: a PivotTable sum past the largest number shows #NUM! and is not written as Infinity', () => {
  const wb = book({ A1: 'Name', B1: 'Amount', A2: 'x', B2: '1E+308', A3: 'x', B3: '1E+308' });
  wb.addSheet();
  const p = wb.addPivot(1, 'Sheet1!$A$1:$B$3', { col: 0, row: 0 });
  wb.setPivot(1, p, { rows: [0], values: [{ field: 1, agg: 'sum' }] });
  assert.equal(wb.display(1, 1, 1), '#NUM!');
  const v = wb.value(1, 1, 1);
  assert.ok(v instanceof CellError, `the pivot cell holds ${String(v)}`);
  const csv = wb.exportText(1, { c0: 0, r0: 0, c1: 1, r1: 2 }, ',');
  assert.ok(!/Infinity/.test(csv), `CSV wrote ${csv}`);
});
