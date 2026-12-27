// A CSV opened or imported read "007" as 7, a 16-digit card-like number as a rounded one and "+447700900123" as a
// number with no plus, with no way to keep them. Now the import can keep such values as text, and the Spreadsheet asks
// first when a file holds any (src/apps/sheet.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Workbook } from '../src/apps/sheet/workbook.ts';

const csv = 'id,card,phone,amount,code\r\n007,4111111111111111,+447700900123,12.50,0\r\n0123,1234567890123456789,07700900123,-3,10\r\n';

test('a CSV of values that would change as numbers says how many and gives one to show', () => {
  const wb = new Workbook();
  const found = wb.importChanges(csv);
  assert.equal(found.count, 6);
  assert.equal(found.example, '007');
});

test('kept as text, leading zeros, long digit runs and a phone number with its plus come in exactly as written', () => {
  const wb = new Workbook();
  wb.importText(0, 0, 0, csv, undefined, { keepText: true });
  const v = (col: number, row: number) => wb.value(0, col, row);
  assert.equal(v(0, 1), '007');
  assert.equal(v(1, 1), '4111111111111111');
  assert.equal(v(2, 1), '+447700900123');
  assert.equal(v(0, 2), '0123');
  assert.equal(v(1, 2), '1234567890123456789');
  assert.equal(v(2, 2), '07700900123');
  // Ordinary numbers are still numbers.
  assert.equal(v(3, 1), 12.5);
  assert.equal(v(3, 2), -3);
  assert.equal(v(4, 1), 0);
  assert.equal(v(4, 2), 10);
});

test('read as numbers (the other choice), they are numbers as before', () => {
  const wb = new Workbook();
  wb.importText(0, 0, 0, csv);
  assert.equal(wb.value(0, 0, 1), 7);
});

test('a CSV with nothing that would change needs no question', () => {
  const wb = new Workbook();
  assert.equal(wb.importChanges('a,b\r\n1,2.5\r\n0,-4\r\n0.5,1e3\r\n').count, 0);
});
