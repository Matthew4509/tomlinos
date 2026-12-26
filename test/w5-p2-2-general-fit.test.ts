// W5-P2-2: a number in the General format too long for its column showed as ##########, where a spreadsheet shows it
// with fewer decimals (123456789.1), or in E notation, so it fits. Only when no shorter form fits does it show #####.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generalToFit } from '../src/apps/sheet/numfmt.ts';

/** Fits when the text has at most `n` letters. */
const upTo = (n: number) => (t: string) => t.length <= n;

test('W5-P2-2: a General number too long for its column is shown with fewer decimals so it fits', () => {
  assert.equal(generalToFit(123456789.123456, upTo(11)), '123456789.1');
  assert.equal(generalToFit(3.14159265358979, upTo(8)), '3.141593');
  assert.equal(generalToFit(0.99722222222, upTo(6)), '0.9972');
  assert.equal(generalToFit(-0.000123456789012, upTo(10)), '-0.0001235');
});

test('W5-P2-2: a whole number too long for its column is shown in E notation, then as hashes when that does not fit either', () => {
  assert.equal(generalToFit(123456789012, upTo(8)), '1.23E+11');
  assert.equal(generalToFit(98765432, upTo(6)), '1E+08');
  assert.equal(generalToFit(98765432, upTo(4)), null);
});

test('W5-P2-2: rounding up to the next power of ten is shown right', () => {
  assert.equal(generalToFit(9.99999, upTo(3)), '10');
});
