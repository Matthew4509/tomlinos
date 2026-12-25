// Spreadsheet: asOneStep and batch are one grouping, so cells typed and a width set together are one Undo step,
// whichever of the two is used and however they nest; on their own each still makes the step it always made.
// Run: node --test test/p3-sheet-one-step.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Workbook } from '../src/apps/sheet/workbook.ts';

const steps = (wb: Workbook) => {
  let n = 0;
  while (wb.canUndo) {
    wb.undo();
    n++;
  }
  return n;
};
const look = (wb: Workbook) => [wb.sheets[0].colW.get(2), wb.value(0, 0, 0), wb.value(0, 1, 0), wb.sheets[0].freeze.rows];

test('cells and a width in one asOneStep: one Undo takes both back, one Redo brings both again', () => {
  const wb = new Workbook();
  wb.asOneStep(() => {
    wb.setInput(0, 0, 0, '5');
    wb.setSize(0, 'col', 2, 150);
    wb.setInput(0, 1, 0, '=A1*2');
  });
  assert.deepEqual(look(wb), [150, 5, 10, 0]);
  wb.undo();
  assert.deepEqual(look(wb), [undefined, null, null, 0], 'all of it went back at once');
  assert.equal(wb.canUndo, false);
  wb.redo();
  assert.deepEqual(look(wb), [150, 5, 10, 0], 'and came again at once');
});

test('a width or freeze set inside a batch joins its cells: one step', () => {
  const wb = new Workbook();
  wb.batch(() => {
    wb.setInput(0, 0, 0, '1');
    wb.setFreeze(0, 1, 0);
    wb.setSize(0, 'col', 2, 90);
  });
  assert.deepEqual(look(wb), [90, 1, null, 1]);
  assert.equal(steps(wb), 1);
  assert.deepEqual(look(wb), [undefined, null, null, 0]);
});

test('a batch inside asOneStep and asOneStep inside a batch are still one step', () => {
  const wb = new Workbook();
  wb.asOneStep(() => {
    wb.setSize(0, 'col', 2, 80);
    wb.batch(() => {
      wb.setInput(0, 0, 0, 'a');
      wb.setInput(0, 1, 0, 'b');
    });
  });
  assert.equal(steps(wb), 1);
  wb.batch(() => {
    wb.setInput(0, 0, 0, 'c');
    wb.asOneStep(() => wb.setSize(0, 'col', 2, 70));
  });
  assert.equal(steps(wb), 1);
});

test('on their own: a batch of cells is one cells step, sizes together one view step, and nothing changed adds none', () => {
  const wb = new Workbook();
  wb.batch(() => {
    for (let c = 0; c < 4; c++) wb.setInput(0, c, 0, String(c));
  });
  wb.asOneStep(() => {
    for (let c = 0; c < 4; c++) wb.setSize(0, 'col', c, 90);
  });
  wb.batch(() => undefined);
  wb.asOneStep(() => undefined);
  assert.equal(steps(wb), 2);
  assert.equal(wb.value(0, 3, 0), null);
  assert.equal(wb.sheets[0].colW.size, 0);
});
