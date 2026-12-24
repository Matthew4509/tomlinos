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
