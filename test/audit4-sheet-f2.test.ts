// Spreadsheet: opening a cell for editing (F2) and pressing Enter without typing never changes its value or format.
// Excel is the oracle: its edit box shows a percent cell's full value as a percent, and every digit of a number.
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
/** What F2 then Enter does in the grid: the edit box is filled from editText and committed with setInput. */
const f2Enter = (wb: Workbook, a: string) => wb.setInput(0, at(a).col, at(a).row, wb.editText(0, at(a).col, at(a).row));
const range = (a: string) => ({ c0: at(a).col, r0: at(a).row, c1: at(a).col, r1: at(a).row });

test('SHE4-P0-1: F2 then Enter on a percent cell showing fewer decimals keeps the value (0.123456 shown 12.35% stays 0.123456)', () => {
  const wb = book({ A1: '0.123456', A2: '=1/3' });
  wb.setStyle(0, range('A1'), o => ({ ...o, fmt: 'percent', dec: 2 }));
  // Paste values of 1/3, shown as 33%.
  wb.setInput(0, 0, 2, String(1 / 3));
  wb.setStyle(0, range('A3'), o => ({ ...o, fmt: 'percent', dec: 0 }));
  f2Enter(wb, 'A1');
  f2Enter(wb, 'A3');
  assert.equal(val(wb, 'A1'), 0.123456, 'F2 + Enter with no change rounded the stored value to the shown decimals');
  assert.equal(val(wb, 'A3'), 1 / 3, `1/3 shown as 33% became ${val(wb, 'A3')} after F2 + Enter`);
});

test('SHE4-P0-1: the edit box shows a percent cell in full (0.4567 shown as 46% edits as 45.67%), and the format stays', () => {
  const wb = book({ A1: '0.4567', B1: '=A1*10000' });
  wb.setStyle(0, range('A1'), o => ({ ...o, fmt: 'percent', dec: 0 }));
  assert.equal(wb.display(0, 0, 0), '46%');
  assert.equal(wb.editText(0, 0, 0), '45.67%');
  f2Enter(wb, 'A1');
  assert.equal(val(wb, 'A1'), 0.4567);
  assert.equal(val(wb, 'B1'), 4567);
  assert.equal(wb.display(0, 0, 0), '46%', 'the percent format (no decimals) is kept');
});

test('SHE4-P0-1: percent cells of many sizes round-trip through the edit box exactly', () => {
  const wb = new Workbook();
  const values = [0, 1, -1, 0.5, 0.12, 0.1 + 0.2, 1 / 3, 2 / 3, -1 / 7, 1e-7, 1.5e-12, 123.456789, 1e15, 1234567890123456, 0.07, Math.PI];
  values.forEach((v, i) => wb.setInput(0, 0, i, String(v)));
  wb.setStyle(0, { c0: 0, r0: 0, c1: 0, r1: values.length - 1 }, o => ({ ...o, fmt: 'percent', dec: 1 }));
  values.forEach((v, i) => {
    const text = wb.editText(0, 0, i);
    const shown = wb.display(0, 0, i);
    wb.setInput(0, 0, i, text);
    assert.equal(wb.value(0, 0, i), v, `${v} edited as ${text} came back as ${wb.value(0, 0, i)}`);
    assert.equal(wb.display(0, 0, i), shown, 'the format (one decimal) is kept');
  });
  assert.equal(wb.editText(0, 0, 1), '100%');
  assert.equal(wb.editText(0, 0, 4), '12%');
  assert.equal(wb.editText(0, 0, 9), '0.00001%');
});

test('SHE4-P0-2: F2 then Enter, and Replace, keep every digit of a 16-digit number (1234567890123456)', () => {
  const wb = book({ A1: '1234567890123456', A2: '1234567890123456' });
  f2Enter(wb, 'A1');
  assert.equal(val(wb, 'A1'), 1234567890123456, `F2 + Enter turned it into ${val(wb, 'A1')}`);
  wb.replaceAll(0, { text: '9', lookIn: 'values' }, '8');
  assert.equal(val(wb, 'A2'), 1234567880123456, `Replace 9 by 8 gave ${val(wb, 'A2')}`);
});

test('SHE4-P0-2: plain numbers round-trip through the edit box exactly, and short ones stay short', () => {
  const wb = new Workbook();
  const values = [0.1 + 0.2, 1 / 3, 9007199254740993, 1e-7, 1.5e21, -2.5e-300, 0.3, 12.5];
  values.forEach((v, i) => wb.setInput(0, 0, i, String(v)));
  values.forEach((v, i) => {
    wb.setInput(0, 0, i, wb.editText(0, 0, i));
    assert.equal(wb.value(0, 0, i), v);
  });
  assert.equal(wb.editText(0, 0, 6), '0.3');
  assert.equal(wb.editText(0, 0, 7), '12.5');
});

test('SHE4 guard: F2 then Enter on a date shown without its time keeps the time (Excel shows the time in the edit box)', () => {
  const wb = book({ A1: '29/02/2024 18:00' });
  wb.setStyle(0, range('A1'), o => ({ ...o, fmt: 'custom', code: 'dd/mm/yyyy' }));
  const before = val(wb, 'A1');
  f2Enter(wb, 'A1');
  assert.equal(val(wb, 'A1'), before, `the date-time ${before} became ${val(wb, 'A1')} after F2 + Enter`);
});

test('typing a percent with more than 15 digits keeps them, and a typed percent still reads as before', () => {
  const wb = book({ A1: '33.33333333333333%', A2: '12.5%', A3: '-1,000%', A4: '.5%' });
  assert.equal(val(wb, 'A1'), 1 / 3);
  assert.equal(val(wb, 'A2'), 0.125);
  assert.equal(val(wb, 'A3'), -10);
  assert.equal(val(wb, 'A4'), 0.005);
  assert.equal(wb.display(0, 0, 1), '12.5%');
});
