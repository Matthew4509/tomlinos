// YEARFRAC on its default basis (US 30/360) keeps an end date on the 31st as the 31st when the start is before the 30th,
// as Excel does: 1 Jan to 31 Dec is exactly one year. It turned the 31st into the 30th, a day short.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Workbook } from '../src/apps/sheet/workbook.ts';
import { parseCellRef } from '../src/apps/sheet/refs.ts';

function calc(formula: string): unknown {
  const wb = new Workbook();
  const r = parseCellRef('Z100')!;
  wb.setInput(0, r.col, r.row, `=${formula}`);
  return wb.value(0, r.col, r.row);
}
const close = (got: unknown, want: number) => {
  assert.equal(typeof got, 'number', `expected a number, got ${String(got)}`);
  assert.ok(Math.abs((got as number) - want) < 1e-9, `${got} is not ${want}`);
};

test('YEARFRAC basis 0: an end on the 31st after a start before the 30th counts as the 31st (Excel)', () => {
  close(calc('YEARFRAC(DATE(2024,1,1),DATE(2024,12,31))'), 1);
  close(calc('YEARFRAC(DATE(2024,1,1),DATE(2024,12,31),0)'), 1);
  close(calc('YEARFRAC(DATE(2024,1,15),DATE(2024,3,31))'), 76 / 360);
});

test('YEARFRAC basis 0: an end on the 31st after a start on the 30th or 31st still counts as the 30th', () => {
  close(calc('YEARFRAC(DATE(2024,1,30),DATE(2024,3,31))'), 60 / 360);
  close(calc('YEARFRAC(DATE(2024,1,31),DATE(2024,3,31))'), 60 / 360);
});

test('DAYS360 (US) is unchanged: an end on the 31st after a start before the 30th rolls to the 1st of the next month', () => {
  assert.equal(calc('DAYS360(DATE(2011,1,1),DATE(2011,12,31))'), 360);
  assert.equal(calc('DAYS360(DATE(2024,1,15),DATE(2024,3,31))'), 76);
});
