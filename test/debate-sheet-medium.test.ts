// Spreadsheet faults found in the code review (T-sheet-deep-2, 3 and 4, T-sheet-2): Format Cells reading back its own
// red-minus format, the Text to columns preview and its "Replace what is there?" question, and the size of Undo.
// Run: node --test test/debate-sheet-medium.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { numberChoiceOf, numberStyleOf, type NumberChoice } from '../src/apps/sheet/format-ui.ts';
import type { CellStyle } from '../src/apps/sheet/values.ts';

test('T-sheet-deep-2: Format Cells opens on what it wrote, red minus numbers included', () => {
  for (const symbol of ['£', '$', '€']) {
    for (const category of ['number', 'currency'] as const) {
      for (const dec of [0, 2, 5]) {
        for (const sep of category === 'currency' ? [true] : [false, true]) {
          for (const red of [false, true]) {
            const chosen: NumberChoice = { category, dec, sep, red };
            const written = numberStyleOf(chosen, symbol) as CellStyle;
            assert.deepEqual(numberChoiceOf(written, symbol), chosen, `${JSON.stringify(chosen)} wrote ${JSON.stringify(written)}`);
          }
        }
      }
    }
  }
});

test('T-sheet-deep-2 (holds): other custom codes, and red currency in another symbol, still open as Custom', () => {
  for (const code of ['0.00;[Red]-0.0', '0.00;[Red]0.00', '"$"#,##0.00;[Red]-"$"#,##0.00', '#,##0.00;[Blue]-#,##0.00']) {
    assert.equal(numberChoiceOf({ fmt: 'custom', code }, '£').category, 'custom', code);
  }
});

// ---- Text to columns ---------------------------------------------------------------------------------------------------
const { Workbook } = await import('../src/apps/sheet/workbook.ts');
const { previewSplit } = await import('../src/apps/sheet/data-ui.ts');

type Opts = { delims: string[]; consecutive: boolean; quote: string | null };
function sheetWith(cells: Record<string, string>) {
  const wb = new Workbook();
  for (const [ref, text] of Object.entries(cells)) wb.setInput(0, ref.charCodeAt(0) - 65, Number(ref.slice(1)) - 1, text);
  return wb;
}
/** Pieces without the empty ones at the end: an empty last piece leaves its cell empty, so it cannot be read back. */
const trimmed = (pieces: string[]) => {
  const out = [...pieces];
  while (out.length > 1 && out[out.length - 1] === '') out.pop();
  return out;
};
/** What Split writes into each row, read back from the cells. */
function splitResult(cells: Record<string, string>, opts: Opts, rows: number): string[][] {
  const wb = sheetWith(cells);
  const widest = wb.splitText(0, 0, 0, rows - 1, opts);
  return Array.from({ length: rows }, (_, r) => trimmed(Array.from({ length: widest }, (_, c) => wb.display(0, c, r))));
}

test('T-sheet-deep-3: the Text to columns preview splits as Split does, text qualifier included', () => {
  const cells = { A1: '"Smith, John",42', A2: "'Lee, Ann';7", A3: 'a,,b', A4: 'x;y;' };
  const cases: Opts[] = [
    { delims: [','], consecutive: false, quote: '"' },
    { delims: [',', ';'], consecutive: false, quote: "'" },
    { delims: [','], consecutive: false, quote: null },
    { delims: [',', ';'], consecutive: true, quote: '"' },
  ];
  for (const opts of cases) {
    const wb = sheetWith(cells);
    const shown = previewSplit(wb, 0, 0, 0, 3, opts);
    assert.deepEqual(shown.map(trimmed), splitResult(cells, opts, 4), JSON.stringify(opts));
  }
  // The case from the review: two pieces, not three.
  assert.deepEqual(previewSplit(sheetWith(cells), 0, 0, 0, 0, cases[0])[0], ['Smith, John', '42']);
});

test('T-sheet-deep-4: "Replace what is there?" is asked for every cell Split would write, and only for those', async () => {
  const { splitWouldReplace } = await import('../src/apps/sheet/data-ui.ts');
  const comma: Opts = { delims: [','], consecutive: false, quote: '"' };
  // The destination is another column that holds data: its first column is written over.
  let wb = sheetWith({ A1: 'a,b', A2: 'c,d', D1: 'keep me' });
  assert.equal(splitWouldReplace(wb, 0, 0, 0, 1, comma, { col: 3, row: 0 }), true, 'data in the destination column D');
  // Pieces past the thirtieth column.
  wb = sheetWith({ A1: Array.from({ length: 40 }, (_, i) => `p${i}`).join(',') });
  wb.setInput(0, 35, 0, 'far right');
  assert.equal(splitWouldReplace(wb, 0, 0, 0, 0, comma, { col: 0, row: 0 }), true, 'data in the 36th column, where piece 36 goes');
  // A quoted piece keeps its comma, so only two cells are written: the data in C is not touched.
  wb = sheetWith({ A1: '"Smith, John",42', C1: 'notes' });
  assert.equal(splitWouldReplace(wb, 0, 0, 0, 0, comma, { col: 0, row: 0 }), false, 'nothing is written in C');
  // Two pieces, data twenty columns away: nothing to ask.
  wb = sheetWith({ A1: 'a,b' });
  wb.setInput(0, 20, 0, 'far away');
  assert.equal(splitWouldReplace(wb, 0, 0, 0, 0, comma, { col: 0, row: 0 }), false, 'data far to the right is not in the way');
  // The text being split is replaced without asking, as Excel does.
  wb = sheetWith({ A1: 'a,b', A2: 'c,d' });
  assert.equal(splitWouldReplace(wb, 0, 0, 0, 1, comma, { col: 0, row: 0 }), false, 'the source column itself');
  assert.equal(splitWouldReplace(wb, 0, 0, 0, 1, comma, { col: 0, row: 1 }), false, 'the source cells, one row down');
  // A row below the source written over by the last row's pieces.
  wb = sheetWith({ A1: 'a,b', A2: 'c,d', A3: 'below' });
  assert.equal(splitWouldReplace(wb, 0, 0, 0, 1, comma, { col: 0, row: 1 }), true, 'A3 is not being split, and is written over');
});

// ---- T-sheet-2: Undo's whole-workbook copies have a size limit -------------------------------------------------------
test('T-sheet-2: Undo drops its oldest whole-workbook copies once they pass the size limit, and the newest steps still undo', () => {
  const wb = new Workbook();
  for (let r = 0; r < 2000; r++) wb.setInput(0, 0, r, `row ${r} with some words to give the copy some weight`);
  const copy = (wb as unknown as { dump(prune: boolean): string }).dump(false).length;
  // A limit of about five copies (each structural step keeps two: before and after).
  (wb as unknown as { undoLimit: number }).undoLimit = copy * 5;
  for (let i = 0; i < 40; i++) wb.shiftAxis(0, 'row', 0, 1);
  let steps = 0;
  while (wb.canUndo && steps < 200) {
    wb.undo();
    steps++;
  }
  assert.ok(steps >= 1 && steps <= 3, `${steps} of 40 structural steps are kept; a limit of five copies keeps two`);
  assert.equal(wb.display(0, 0, 40 - steps), 'row 0 with some words to give the copy some weight', 'what is kept undoes as it should');
});

test('T-sheet-2 (holds): the newest step is kept even when it alone is over the limit; cell edits are not limited by it', () => {
  const wb = new Workbook();
  for (let r = 0; r < 500; r++) wb.setInput(0, 0, r, `row ${r}`);
  (wb as unknown as { undoLimit: number }).undoLimit = 10;
  wb.shiftAxis(0, 'row', 0, 1);
  assert.ok(wb.canUndo, 'the step just made can be undone');
  wb.undo();
  assert.equal(wb.display(0, 0, 0), 'row 0');
  const fresh = new Workbook();
  for (let r = 0; r < 100; r++) fresh.setInput(0, 1, r, String(r));
  let steps = 0;
  while (fresh.canUndo) {
    fresh.undo();
    steps++;
  }
  assert.equal(steps, 100, 'a hundred typed cells are a hundred Undo steps, as before');
});
