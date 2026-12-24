// Spreadsheet, smaller faults from the fourth audit: COUNTIF with a number counts text that reads as that number,
// Fill follows the month and day lists, and UPPER keeps a letter whose capital is two letters (ß), as Excel does.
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

test('SHE4-P2-1: COUNTIF with a number counts a cell of text that reads as that number, as Excel does', () => {
  const wb = book({ A1: '1', A2: "'1", A3: '2', A4: "'x", B1: '=COUNTIF(A1:A4,1)', B2: '=COUNTIF(A1:A4,"1")', B3: '=COUNTIF(A1:A4,"=1")' });
  assert.equal(val(wb, 'B1'), 2);
  assert.equal(val(wb, 'B2'), 2);
  assert.equal(val(wb, 'B3'), 2);
});

test('SHE4-P2-1: <> leaves out the text too; < and > still compare numbers only; SUMIF follows the same rule', () => {
  const wb = book({ A1: '1', A2: "'1", A3: '2', A4: "'x", C1: '10', C2: '20', C3: '30', C4: '40', B1: '=COUNTIF(A1:A4,"<>1")', B2: '=COUNTIF(A1:A4,">0")', B3: '=SUMIF(A1:A4,1,C1:C4)', B4: '=COUNTIF(A1:A4,"<2")' });
  assert.equal(val(wb, 'B1'), 2, 'the 2 and the x');
  assert.equal(val(wb, 'B2'), 2, 'the numbers 1 and 2, not the text');
  assert.equal(val(wb, 'B3'), 30);
  assert.equal(val(wb, 'B4'), 1);
});

test('SHE4-P2-1: text that only starts like a number is not that number', () => {
  const wb = book({ A1: "'1 apple", A2: "'0x1", A3: "' ", B1: '=COUNTIF(A1:A3,1)', B2: '=COUNTIF(A1:A3,0)' });
  assert.equal(val(wb, 'B1'), 0);
  assert.equal(val(wb, 'B2'), 0);
});

const filledDown = (start: string[], rows: number) => {
  const wb = book(Object.fromEntries(start.map((t, i) => [`A${i + 1}`, t])));
  wb.fill(0, { c0: 0, r0: 0, c1: 0, r1: start.length - 1 }, { c0: 0, r0: 0, c1: 0, r1: rows - 1 });
  return Array.from({ length: rows }, (_, r) => wb.value(0, 0, r));
};

test('SHE4-P2-2: Fill down from a month or a day goes on through the list, round the year and the week', () => {
  assert.deepEqual(filledDown(['Jan'], 4), ['Jan', 'Feb', 'Mar', 'Apr']);
  assert.deepEqual(filledDown(['November'], 4), ['November', 'December', 'January', 'February']);
  assert.deepEqual(filledDown(['Mon'], 3), ['Mon', 'Tue', 'Wed']);
  assert.deepEqual(filledDown(['Saturday'], 3), ['Saturday', 'Sunday', 'Monday']);
});

test('SHE4-P2-2: the letter case is kept, two cells in order go on from the last, and words not in a list are copied', () => {
  assert.deepEqual(filledDown(['JAN'], 3), ['JAN', 'FEB', 'MAR']);
  assert.deepEqual(filledDown(['mon'], 2), ['mon', 'tue']);
  assert.deepEqual(filledDown(['Jan', 'Feb'], 4), ['Jan', 'Feb', 'Mar', 'Apr']);
  assert.deepEqual(filledDown(['Janet'], 2), ['Janet', 'Janet']);
  assert.deepEqual(filledDown(['Q1'], 2), ['Q1', 'Q2'], 'text ending in a number is unchanged');
});

test('SHE4-P2-2: filled upward and to the right, the list runs back and on', () => {
  const wb = book({ A3: 'Mar' });
  wb.fill(0, { c0: 0, r0: 2, c1: 0, r1: 2 }, { c0: 0, r0: 0, c1: 0, r1: 2 });
  assert.deepEqual([0, 1, 2].map(r => wb.value(0, 0, r)), ['Jan', 'Feb', 'Mar']);
  const right = book({ A1: 'Fri' });
  right.fill(0, { c0: 0, r0: 0, c1: 0, r1: 0 }, { c0: 0, r0: 0, c1: 2, r1: 0 });
  assert.deepEqual([0, 1, 2].map(c => right.value(0, c, 0)), ['Fri', 'Sat', 'Sun']);
});

test('SHE4-P2-3: UPPER keeps ß (its capital is two letters) and LOWER and PROPER keep their length', () => {
  const wb = book({ A1: 'straße', B1: '=UPPER(A1)', B2: '=LOWER("STRAßE")', B3: '=PROPER("straße weg")', B4: '=UPPER("café")', B5: '=LEN(UPPER(A1))' });
  assert.equal(val(wb, 'B1'), 'STRAßE');
  assert.equal(val(wb, 'B2'), 'straße');
  assert.equal(val(wb, 'B3'), 'Straße Weg');
  assert.equal(val(wb, 'B4'), 'CAFÉ');
  assert.equal(val(wb, 'B5'), 6);
});
