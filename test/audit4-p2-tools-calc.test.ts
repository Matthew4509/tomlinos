// Calculator, round 4 minor faults: a typed fraction of 15 digits keeps every digit on the display after = (TLS4-P2-1); a
// number the display or an "=" cell rounds says so (TLS4-P2-1, TLS4-P2-2); a product or quotient too small for a
// number is said, not shown as 0 (TLS4-P2-3).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Calculator, apply, emptySheet, evaluate, isRounded, show, TOO_SMALL, type Op } from '../src/apps/calculator/model.ts';

function press(keys: string): Calculator {
  const c = new Calculator();
  for (const k of keys.split(' ')) {
    if (/^[\d.]+$/.test(k)) for (const d of k) c.digit(d);
    else if (k === '=') c.equals();
    else if (k === '±') c.negate();
    else c.operator(k as Op);
  }
  return c;
}

// ---- TLS4-P2-1 ---------------------------------------------------------------------------------------------------

test('TLS4-P2-1: a typed 15-digit fraction shows every digit after =', () => {
  // The keypad takes 15 digits, the 0 before the point among them.
  assert.equal(press('0.12345678901234 + 0 =').display, '0.12345678901234');
  assert.equal(press('0.12345678901234 ± + 0 =').display, '-0.12345678901234');
  assert.equal(press('1.23456789012345 × 1 =').display, '1.23456789012345');
  assert.equal(press('0.0000123456789 + 0 =').display, '0.0000123456789');
  assert.equal(show(0.123456789012345), '0.123456789012345', 'a 15-digit fraction from → cell or a sheet');
});

test('TLS4-P2-1: what showed before still shows the same (a third, 0.1 + 0.2, a big result)', () => {
  assert.equal(press('1 ÷ 3 =').display, '0.333333333333');
  assert.equal(press('0.1 + 0.2 =').display, '0.3');
  assert.equal(show(2 / 3), '0.666666666667');
  assert.equal(show(1e20), '1e+20');
  assert.equal(show(123456789012345), '123456789012345');
});

test('TLS4-P2-1: the keypad says when the display is rounded, and not when it is the whole number', () => {
  assert.equal(press('1 ÷ 3 =').rounded, true);
  assert.equal(press('0.12345678901234 + 0 =').rounded, false);
  assert.equal(press('2 + 3 =').rounded, false);
  assert.equal(press('12').rounded, false, 'a number being typed is never rounded');
  assert.equal(press('1 ÷ 3 = ±').rounded, true, '± keeps the full value, still rounded on the display');
  assert.equal(press('999999999999999 × 999999999999999 =').rounded, true);
});

// ---- TLS4-P2-2 ---------------------------------------------------------------------------------------------------

test('TLS4-P2-2: an "=" cell over a 16-digit cell is marked rounded; a whole one is not', () => {
  const d = emptySheet();
  d.values.A1 = '12345678.12345678';
  d.values.A2 = '2.5';
  d.sums.R1 = { refs: ['A1'], ops: [] };
  d.sums.R2 = { refs: ['A2'], ops: [] };
  const v = evaluate(d);
  assert.equal(isRounded(v.get('R1') as number), true);
  assert.equal(isRounded(v.get('R2') as number), false);
  assert.equal(isRounded(0), false);
});

// ---- TLS4-P2-3 ---------------------------------------------------------------------------------------------------

test('TLS4-P2-3: a product too small for a number is said, not shown as 0', () => {
  const d = emptySheet();
  d.values.A1 = '1e-200';
  d.values.B1 = '1e-200';
  d.sums.R1 = { refs: ['A1', 'B1'], ops: ['×'] };
  assert.equal(evaluate(d).get('R1'), TOO_SMALL);
  assert.throws(() => apply(1e-200, '÷', 1e200), { message: TOO_SMALL });
  assert.equal(apply(0, '×', 1e-200), 0, 'nought times anything is still nought');
  assert.equal(apply(1e-200, '−', 1e-200), 0, 'a number less itself is still nought');
  assert.equal(apply(1e-150, '×', 1e-150), 1e-300, 'a small number that fits is kept');
});

test('TLS4-P2-3: the keypad says "Too small" too', () => {
  const c = new Calculator();
  for (const d of '0.00000000000001') c.digit(d);
  c.operator('×');
  for (const d of '0.00000000000001') c.digit(d);
  for (let i = 0; i < 30; i++) c.equals();
  assert.equal(c.display, TOO_SMALL);
});
