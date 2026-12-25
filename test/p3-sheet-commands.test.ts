// Spreadsheet: a decimal place more or fewer (the toolbar's .0 buttons), now a plain function out of the window.
// Run: node --test test/p3-sheet-commands.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { moreOrFewerDecimals, shiftDecimals } from '../src/apps/sheet/commands.ts';

test('a format code gets a place more or fewer in each number part; text in quotes is left alone', () => {
  assert.equal(shiftDecimals('0.00', 1), '0.000');
  assert.equal(shiftDecimals('0.00', -1), '0.0');
  assert.equal(shiftDecimals('0.0', -1), '0');
  assert.equal(shiftDecimals('#,##0', 1), '#,##0.0');
  assert.equal(shiftDecimals('#,##0', -1), '#,##0');
  assert.equal(shiftDecimals('#,##0.00;[Red]-#,##0.00', 1), '#,##0.000;[Red]-#,##0.000');
  assert.equal(shiftDecimals('"Total"', 1), '"Total"');
});

test('a plain cell becomes Number with one place; a percent starts from none; the places stay 0 to 15', () => {
  assert.deepEqual(moreOrFewerDecimals({}, 1), { fmt: 'number', dec: 1 });
  assert.deepEqual(moreOrFewerDecimals({ fmt: 'percent' }, 1), { fmt: 'percent', dec: 1 });
  assert.deepEqual(moreOrFewerDecimals({ fmt: 'currency' }, -1), { fmt: 'currency', dec: 1 });
  assert.deepEqual(moreOrFewerDecimals({ fmt: 'number', dec: 0 }, -1), { fmt: 'number', dec: 0 });
  assert.deepEqual(moreOrFewerDecimals({ fmt: 'number', dec: 15 }, 1), { fmt: 'number', dec: 15 });
});

test('a custom code gets the place in its code; a date or time code is left as it is', () => {
  assert.deepEqual(moreOrFewerDecimals({ fmt: 'custom', code: '0.0' }, 1), { fmt: 'custom', code: '0.00' });
  const date = { fmt: 'custom' as const, code: 'dd/mm/yyyy' };
  assert.equal(moreOrFewerDecimals(date, 1), date);
});
