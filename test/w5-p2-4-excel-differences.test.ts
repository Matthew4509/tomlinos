// W5-P2-4: small differences from Excel in formulas and in what a cell shows, each with a plain Excel answer.
// Run: node --test test/w5-p2-4-excel-differences.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Workbook } from '../src/apps/sheet/workbook.ts';

function cell(input: string, order: 'mdy' | 'dmy' = 'mdy', before?: (wb: Workbook) => void) {
  const wb = new Workbook();
  wb.dateOrder = order;
  before?.(wb);
  wb.setInput(0, 0, 0, input);
  return { wb, shown: wb.display(0, 0, 0) };
}

test('W5-P2-4: TEXT with a date code of a number no date can be is #VALUE!, as in Excel', () => {
  assert.equal(cell('=TEXT(1E15,"yyyy")').shown, '#VALUE!');
  assert.equal(cell('=TEXT(-1,"d mmm yyyy")').shown, '#VALUE!');
  assert.equal(cell('=TEXT(2958465,"yyyy")').shown, '9999', 'the last day Excel has still works');
  assert.equal(cell('=TEXT(-1,"0.0")').shown, '-1.0', 'a number code is not touched');
});

test('W5-P2-4: COMBIN with an answer far too big for a number says #NUM! at once', () => {
  const started = Date.now();
  assert.equal(cell('=COMBIN(1E9,5E8)').shown, '#NUM!');
  assert.ok(Date.now() - started < 300, `took ${Date.now() - started} ms`);
  assert.equal(cell('=COMBIN(5,2)').shown, '10');
  assert.equal(cell('=COMBIN(60,30)').shown, '1.18265E+17');
});

test('W5-P2-4: a day and month typed with no year shows as 2-Jan (d-mmm), as in Excel, whatever the date order', () => {
  assert.equal(cell('1-2').shown, '2-Jan');
  assert.equal(cell('1/2').shown, '2-Jan');
  assert.equal(cell('2/1', 'dmy').shown, '2-Jan');
});

test('W5-P2-4: ROWS and COLUMNS of an error give that error, as in Excel; of a cell that holds one, 1', () => {
  assert.equal(cell('=ROWS(1/0)').shown, '#DIV/0!');
  assert.equal(cell('=COLUMNS(1/0)').shown, '#DIV/0!');
  assert.equal(cell('=ROWS(NOPE(1))').shown, '#NAME?');
  assert.equal(cell('=ROWS(B1)', 'mdy', wb => wb.setInput(0, 1, 0, '=1/0')).shown, '1');
  assert.equal(cell('=ROWS({1;2;3})').shown, '3');
});

test('W5-P2-4: PMT, IPMT, PPMT, PV, FV and NPV give a new formula a currency format, as in Excel', () => {
  for (const f of ['=PMT(0.05/12,360,200000)', '=FV(0.05,10,-100)', '=PV(0.05,10,-100)', '=NPV(0.1,100,200)', '=IPMT(0.05,1,10,1000)', '=PPMT(0.05,1,10,1000)']) {
    const { shown } = cell(f);
    assert.match(shown, /^\(?-?[^\d\s(-]*\d{1,3}(,\d{3})*\.\d\d\)?$/, `${f} shows ${shown}`);
  }
});
