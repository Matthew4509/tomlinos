// W29-P1-2: a division whose answer is a short decimal gives that answer, not the binary rounding noise beside it.
// 0.3 ÷ 0.1 showed "3" marked "rounded to fit", and → cell (and a sheet's "=" cell) held 2.9999999999999996, where
// Windows Calculator gives 3. A third stays a third: 1 ÷ 3 × 3 is still 1.
// Run: node --test test/w29-p1-2-exact-divide.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { apply, Calculator, cellText, emptySheet, evaluate, type Op } from '../src/apps/calculator/model.ts';

function press(keys: string): Calculator {
  const c = new Calculator();
  for (const k of keys.split(' ')) {
    if (/^[\d.]+$/.test(k)) for (const d of k) c.digit(d);
    else if (k === '=') c.equals();
    else c.operator(k as Op);
  }
  return c;
}

test('W29-P1-2: a short decimal answer to ÷ is exact, and not marked rounded', () => {
  for (const [keys, want] of [['0.3 ÷ 0.1 =', 3], ['0.7 ÷ 0.1 =', 7], ['0.6 ÷ 0.2 =', 3], ['4.35 ÷ 0.01 =', 435], ['1.1 ÷ 1.1 =', 1], ['0.69 ÷ 0.3 =', 2.3]] as const) {
    const c = press(keys);
    assert.equal(c.value, want, keys);
    assert.equal(c.display, String(want), keys);
    assert.equal(c.rounded, false, `${keys} is not marked rounded`);
    assert.equal(cellText(c.value), String(want), `${keys}: → cell writes ${want}`);
  }
});

test('W29-P1-2: an answer that is not a short decimal keeps its whole value', () => {
  assert.equal(apply(1, '÷', 3), 1 / 3);
  assert.equal(apply(2, '÷', 3), 2 / 3);
  assert.equal(press('1 ÷ 3 × 3 =').value, 1);
  assert.equal(press('1 ÷ 7 × 7 =').value, 1);
  assert.equal(apply(10, '÷', 4), 2.5);
  assert.equal(apply(-0.3, '÷', 0.1), -3);
  assert.equal(apply(1e300, '÷', 1e-5), 1e305);
});

test('W29-P1-2: a sheet\'s "=" cell gives the same exact answer', () => {
  const data = emptySheet();
  data.values.A1 = '0.3';
  data.values.B1 = '0.1';
  data.sums.R1 = { refs: ['A1', 'B1'], ops: ['÷'] };
  assert.equal(evaluate(data).get('R1'), 3);
});
