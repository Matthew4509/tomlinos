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
