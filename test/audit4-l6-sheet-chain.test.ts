// Spreadsheet: a long chain of formulas is worked out whichever way it runs, and a real circle is still named.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Workbook } from '../src/apps/sheet/workbook.ts';
import { parseCellRef } from '../src/apps/sheet/refs.ts';
import { CellError } from '../src/apps/sheet/values.ts';

const at = (a: string) => parseCellRef(a)!;
const val = (wb: Workbook, a: string) => {
  const v = wb.value(0, at(a).col, at(a).row);
  return v instanceof CellError ? v.code : v;
};

test('SHE4-P1-1: a running balance worked out from the row below (newest first, 600 rows) gives numbers, not #NUM!', () => {
  const wb = new Workbook();
  const n = 600;
  wb.batch(() => {
    for (let r = 0; r < n; r++) wb.setInput(0, 0, r, r === n - 1 ? '1' : `=A${r + 2}+1`);
  });
  assert.equal(val(wb, 'A1'), n, `A1 shows ${val(wb, 'A1')} (Excel: ${n})`);
  assert.equal(val(wb, 'A300'), n - 299);
});

test('SHE4-P1-1: a chain down the whole sheet (5,000 rows, upward) and one that zigzags across two columns both work', () => {
  const wb = new Workbook();
  wb.batch(() => {
    for (let r = 0; r < 5000; r++) wb.setInput(0, 0, r, r === 4999 ? '0' : `=A${r + 2}+1`);
    // B1 leans on C2, C2 on B3, B3 on C4 ... 1,200 steps.
    for (let r = 0; r < 1200; r++) wb.setInput(0, r % 2 === 0 ? 1 : 2, r, r === 1199 ? '1' : `=${r % 2 === 0 ? 'C' : 'B'}${r + 2}+1`);
  });
  assert.equal(val(wb, 'A1'), 4999);
  assert.equal(val(wb, 'B1'), 1200);
});

test('SHE4-P1-1: the answer does not depend on which cell is looked at first', () => {
  const make = () => {
    const wb = new Workbook();
    wb.batch(() => {
      for (let r = 0; r < 900; r++) wb.setInput(0, 0, r, r === 899 ? '5' : `=A${r + 2}*1+1`);
    });
    return wb;
  };
  const a = make();
  const b = make();
  assert.equal(val(b, 'A450'), 455);
  assert.equal(val(a, 'A1'), 904);
  assert.equal(val(b, 'A1'), 904);
});

test('SHE4-P1-1: a circle longer than one look (700 cells) is still a circle (#CIRC!), not a number or #NUM!', () => {
  const wb = new Workbook();
  wb.batch(() => {
    for (let r = 0; r < 700; r++) wb.setInput(0, 0, r, `=A${r === 699 ? 1 : r + 2}+1`);
    wb.setInput(0, 1, 0, '=A1');
  });
  assert.equal(val(wb, 'A1'), '#CIRC!');
  assert.equal(val(wb, 'A350'), '#CIRC!');
  assert.equal(val(wb, 'B1'), '#CIRC!');
});

test('SHE4-P1-1: a short circle and a long chain that runs into it both say #CIRC!', () => {
  const wb = new Workbook();
  wb.batch(() => {
    for (let r = 0; r < 800; r++) wb.setInput(0, 0, r, `=A${r + 2}+1`);
    wb.setInput(0, 0, 800, '=A801+1');
  });
  assert.equal(val(wb, 'A801'), '#CIRC!');
  assert.equal(val(wb, 'A1'), '#CIRC!');
});
