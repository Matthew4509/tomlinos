// Gap 1: a sheet holds 100,000 rows and 1,024 columns (to column AMJ), and a workbook 1,000,000 cells. The words that
// say what did not fit use the new edge; whole columns (A:A), sorting, filling, the filter, Undo and saving stay quick
// at that size, and a step too big for one go is refused before any work is done. Each timing is printed. No browser.
// Run: node --test test/gap1-sheet-size.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { colName, MAX_COLS, MAX_ROWS, parseCellRef, SyntaxProblem } from '../src/apps/sheet/refs.ts';
import { cutInWords, keyOf, MAX_CELLS, splitDelimited, Workbook } from '../src/apps/sheet/workbook.ts';
import { openXlsx, saveXlsx } from '../src/apps/sheet/xlsx.ts';

const ROWS = 100_000;
const timed = <T>(t: { diagnostic: (s: string) => void }, label: string, fn: () => T): { out: T; ms: number } => {
  const started = performance.now();
  const out = fn();
  const ms = Math.round(performance.now() - started);
  t.diagnostic(`${label}: ${ms} ms`);
  return { out, ms };
};

/** 100,000 rows of five columns: a shuffled number, a name, two numbers and a date-free text. */
function bigBook(): Workbook {
  const wb = new Workbook();
  const lines: string[] = [];
  for (let r = 0; r < ROWS; r++) lines.push(`${(r * 7919) % ROWS},name ${r % 977},${r},${r * 2},row ${r}`);
  wb.importText(0, 0, 0, lines.join('\r\n'));
  return wb;
}

test('the sheet is 100,000 rows by 1,024 columns, to column AMJ', () => {
  assert.equal(MAX_ROWS, 100_000);
  assert.equal(MAX_COLS, 1024);
  assert.equal(colName(MAX_COLS - 1), 'AMJ');
  assert.deepEqual(parseCellRef('AMJ100000'), { col: 1023, row: 99_999, absC: false, absR: false });
  assert.equal(parseCellRef('AMK1'), null);
  assert.equal(parseCellRef('A100001'), null);
  assert.equal(MAX_CELLS, 1_000_000);
  const wb = new Workbook();
  wb.setInput(0, MAX_COLS - 1, MAX_ROWS - 1, 'last');
  wb.setInput(0, 0, 0, '=AMJ100000&"!"');
  assert.equal(wb.display(0, 0, 0), 'last!');
  assert.throws(() => wb.setInput(0, MAX_COLS, 0, '1'), SyntaxProblem);
  assert.throws(() => wb.setInput(0, 0, MAX_ROWS, '1'), SyntaxProblem);
});

test('the words for rows and columns left out use the new edge', () => {
  assert.equal(cutInWords({ rows: 3, cols: 0 }), '3 rows did not fit and were left out: a sheet here holds 100,000 rows and 1,024 columns (to column AMJ).');
  const csv = Array.from({ length: MAX_ROWS + 2 }, (_, i) => String(i)).join('\n');
  const split = splitDelimited(csv);
  assert.equal(split.rows.length, MAX_ROWS);
  assert.equal(split.rowCount, MAX_ROWS + 2);
});

test('the last cell (AMJ100000) and row heights past row 5,000 are kept by .sheet, .xlsx and .csv', async () => {
  const wb = new Workbook();
  wb.setInput(0, 1023, 99_999, '42');
  wb.setInput(0, 0, 0, '=SUM(AMJ:AMJ)');
  wb.setSize(0, 'row', 90_000, 40);
  wb.setSize(0, 'col', 1000, 120);
  const again = new Workbook();
  again.load(JSON.parse(wb.serialize()));
  assert.equal(again.display(0, 1023, 99_999), '42');
  assert.equal(again.display(0, 0, 0), '42');
  assert.equal(again.sheets[0].rowH.get(90_000), 40);
  assert.equal(again.sheets[0].colW.get(1000), 120);
  const fromExcel = new Workbook();
  await openXlsx(fromExcel, await saveXlsx(wb));
  assert.equal(fromExcel.display(0, 1023, 99_999), '42');
  assert.equal(fromExcel.display(0, 0, 0), '42');
  const csv = wb.exportText(0, wb.usedRange(0), ',');
  assert.equal(csv.split('\r\n').length, 100_000);
  assert.ok(csv.endsWith(',42'));
  // Select All with one cell far out: what shows is found from the cells kept, not by looking at 100 million cells
  // (the status bar's Sum and Count, a copy).
  const started = performance.now();
  const shown = wb.shownKeys(0, { c0: 0, r0: 0, c1: MAX_COLS - 1, r1: MAX_ROWS - 1 });
  assert.deepEqual([...shown].sort((a, b) => a - b), [keyOf(0, 0), keyOf(1023, 99_999)]);
  assert.ok(performance.now() - started < 200);
});

test('a 100,000-row sheet: whole-column formulas, typing under 10,000 formulas, sorting, Undo, filling, the filter and saving are quick', async t => {
  const wb = timed(t, 'open a 100,000-row CSV (500,000 cells)', bigBook).out;
  // Whole columns read only the cells in use.
  const sums = timed(t, 'SUM(A:A) and COUNTIF(B:B) over 100,000 rows', () => {
    wb.setInput(0, 6, 0, '=SUM(C:C)');
    wb.setInput(0, 6, 1, '=COUNTIF(B:B,"name 5")');
    return [wb.value(0, 6, 0), wb.value(0, 6, 1)];
  });
  assert.deepEqual(sums.out, [(ROWS - 1) * ROWS / 2, Math.ceil((ROWS - 5) / 977)]);
  assert.ok(sums.ms < 3000);

  // 10,000 formulas leaning on one cell, then a new value typed in it: the screen's worth and their total come back quickly.
  wb.batch(() => { for (let r = 0; r < 10_000; r++) wb.setInput(0, 8, r, `=$H$1*${r + 1}`); });
  wb.setInput(0, 9, 0, '=SUM(I1:I10000)');
  wb.setInput(0, 7, 0, '1');
  assert.equal(wb.value(0, 9, 0), 10_000 * 10_001 / 2);
  const typed = timed(t, 'type a value 10,000 formulas depend on, then show a screen of them and their total', () => {
    wb.setInput(0, 7, 0, '2');
    for (let r = 0; r < 50; r++) wb.display(0, 8, r);
    return wb.value(0, 9, 0);
  });
  assert.equal(typed.out, 10_000 * 10_001);
  assert.ok(typed.ms < 2000);

  // Sorting 100,000 rows (with the 10,000 formulas beside them), one Undo, and Redo.
  const block = { c0: 0, r0: 0, c1: 4, r1: MAX_ROWS - 1 };
  const sort = timed(t, 'sort 100,000 rows by column A (a whole-column selection)', () => wb.sortRange(0, block, 0, true));
  assert.equal(wb.value(0, 0, 0), 0);
  assert.equal(wb.value(0, 0, ROWS - 1), ROWS - 1);
  assert.ok(sort.ms < 5000);
  const undo = timed(t, 'undo the sort', () => wb.undo());
  assert.equal(wb.value(0, 0, 1), 7919);
  assert.ok(undo.ms < 3000);
  timed(t, 'redo the sort', () => wb.redo());
  assert.equal(wb.value(0, 0, 1), 1);

  // The block of data round a cell is found without looking down 100,000 rows again for each row.
  const region = timed(t, 'the block of data round A1 (as sort and filter find it)', () => wb.currentRegion(0, 0, 0));
  assert.deepEqual(region.out, { c0: 0, r0: 0, c1: 4, r1: ROWS - 1 });
  assert.ok(region.ms < 2000);

  // Filling a whole column with a series.
  wb.setInput(0, 11, 0, '1');
  wb.setInput(0, 11, 1, '2');
  const fill = timed(t, 'fill a series down 100,000 rows', () => wb.fill(0, { c0: 11, r0: 0, c1: 11, r1: 1 }, { c0: 11, r0: 0, c1: 11, r1: MAX_ROWS - 1 }));
  assert.equal(wb.value(0, 11, MAX_ROWS - 1), MAX_ROWS);
  assert.ok(fill.ms < 3000);

  // The filter: on, one value picked, sorted by the filter.
  const filter = timed(t, 'filter 100,000 rows to one name, then sort them by the filter', () => {
    wb.setFilter(0, { c0: 0, r0: 0, c1: 4, r1: ROWS - 1 });
    wb.filterBy(0, 1, ['name 5']);
    wb.sortFilter(0, 0, false);
  });
  const shown: number[] = [];
  for (let r = 1; r < ROWS; r++) if (!wb.sheets[0].hiddenRows.has(r)) shown.push(r);
  assert.ok(shown.length > 100 && shown.length < 110, `${shown.length} rows in view`);
  assert.ok(shown.every(r => wb.value(0, 1, r) === 'name 5'));
  assert.ok(shown.every((r, i) => i === 0 || (wb.value(0, 0, r) as number) < (wb.value(0, 0, shown[i - 1]) as number)), 'Z to A');
  assert.ok(filter.ms < 8000);
  wb.setFilter(0, null);

  // Saving and opening.
  const text = timed(t, 'save as .sheet', () => wb.serialize()).out;
  t.diagnostic(`  .sheet is ${(text.length / 1048576).toFixed(1)} MB`);
  const opened = timed(t, 'open the .sheet', () => { const b = new Workbook(); b.load(JSON.parse(text)); return b; });
  assert.equal(opened.out.value(0, 11, MAX_ROWS - 1), MAX_ROWS);
  const started = performance.now();
  const bytes = await saveXlsx(wb);
  t.diagnostic(`save as .xlsx: ${Math.round(performance.now() - started)} ms (${(bytes.length / 1048576).toFixed(1)} MB)`);
  const back = new Workbook();
  const openedAt = performance.now();
  await openXlsx(back, bytes);
  const openMs = Math.round(performance.now() - openedAt);
  t.diagnostic(`open the .xlsx: ${openMs} ms`);
  assert.equal(back.value(0, 11, MAX_ROWS - 1), MAX_ROWS);
  const csv = timed(t, 'save as .csv', () => wb.exportText(0, wb.usedRange(0), ','));
  assert.equal(csv.out.split('\r\n').length, ROWS);
});

test('formatting whole columns makes no 100,000 cells; Select All formats the cells in use', () => {
  const empty = new Workbook();
  empty.setStyle(0, { c0: 0, r0: 0, c1: 0, r1: MAX_ROWS - 1 }, s => ({ ...s, b: true }));
  assert.equal(empty.sheets[0].cells.size, 5000, 'a whole column on an empty sheet: its first 5,000 rows, as before');
  const wb = new Workbook();
  wb.setInput(0, 0, 9000, 'far down');
  wb.setStyle(0, { c0: 0, r0: 0, c1: 0, r1: MAX_ROWS - 1 }, s => ({ ...s, b: true }));
  assert.equal(wb.styleOf(wb.sheets[0].cells.get(keyOf(0, 9000)))?.b, true, 'down to the last row in use');
  assert.equal(wb.sheets[0].cells.size, 9001);
  wb.setStyle(0, { c0: 0, r0: 0, c1: MAX_COLS - 1, r1: MAX_ROWS - 1 }, s => ({ ...s, i: true }));
  assert.equal(wb.sheets[0].cells.size, 9001, 'Select All: only the area in use (one column here)');
});

test('a step too big for one go is refused at once, before any work, and the sheet is as it was', t => {
  const wb = new Workbook();
  wb.setInput(0, 0, 0, '1');
  const all = { c0: 0, r0: 0, c1: MAX_COLS - 1, r1: MAX_ROWS - 1 };
  const refused = timed(t, 'Fill Down over Select All, refused', () => assert.throws(() => wb.fill(0, { c0: 0, r0: 0, c1: MAX_COLS - 1, r1: 0 }, all), /too many cells/));
  assert.ok(refused.ms < 500);
  const paste = timed(t, 'paste of Select All onto the sheet, refused', () => assert.throws(() => wb.copyBlock(0, all, { col: 0, row: 0 }), /too many cells/));
  assert.ok(paste.ms < 500);
  assert.equal(wb.sheets[0].cells.size, 1);
});

test('Undo counts the cells its steps keep: big sorts let go of the oldest steps, and the filter sort is still one step', () => {
  const wb = new Workbook();
  const lines = Array.from({ length: 20_000 }, (_, i) => `${20_000 - i},${i}`).join('\n');
  wb.importText(0, 0, 0, lines);
  wb.undoLimit = 100 * 40_000 * 2.5; // room for about two steps of 40,000 cells
  for (let i = 0; i < 4; i++) wb.sortRange(0, { c0: 0, r0: 0, c1: 1, r1: 19_999 }, i % 2, i % 2 === 0);
  let steps = 0;
  while (wb.canUndo) {
    wb.undo();
    steps++;
  }
  assert.equal(steps, 2, 'only the newest steps that fit are kept');
  const f = new Workbook();
  f.importText(0, 0, 0, 'n\n3\n1\n2');
  f.setFilter(0, { c0: 0, r0: 0, c1: 0, r1: 3 });
  f.sortFilter(0, 0, true);
  assert.equal(f.display(0, 0, 1), '1');
  f.undo();
  assert.equal(f.display(0, 0, 1), '3', 'one Undo takes the sort back');
  assert.ok(f.sheets[0].filter, 'and leaves the filter as it was before the sort');
});
