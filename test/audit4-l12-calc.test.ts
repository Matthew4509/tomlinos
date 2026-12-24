// Calculator, L12 (round 4 audit, earlier C-P1-1): pressing = again did nothing, where a desk calculator (and the
// Windows one) does the last operation again with the same number: 2 + 3 = = gives 8. It now repeats it, on the
// exact value behind the display, and a number typed before the next = takes the result's place (2 + 3 = 10 = gives 13).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Calculator, DIV_ZERO, TOO_BIG, type Op } from '../src/apps/calculator/model.ts';

function press(keys: string): Calculator {
  const c = new Calculator();
  for (const k of keys.split(' ')) {
    if (/^[\d.]+$/.test(k)) for (const d of k) c.digit(d);
    else if (k === '=') c.equals();
    else if (k === 'C') c.clear();
    else if (k === 'CE') c.clearEntry();
    else if (k === '±') c.negate();
    else c.operator(k as Op);
  }
  return c;
}

test('C-P1-1: = again repeats the last operation with the same number, for each of + − × ÷', () => {
  assert.equal(press('2 + 3 = =').display, '8');
  assert.equal(press('2 + 3 = = =').display, '11');
  assert.equal(press('10 − 3 = =').display, '4');
  assert.equal(press('2 × 3 = =').display, '18');
  assert.equal(press('81 ÷ 3 = = =').display, '3');
});

test('C-P1-1: after a longer sum, = again repeats only its last operator and number', () => {
  assert.equal(press('2 + 3 × 4 = =').display, '56', '14 × 4');
  assert.equal(press('2 × 3 + 4 = =').display, '14', '10 + 4');
});

test('C-P1-1: a number typed (or changed) after the result takes its place, as on a desk calculator', () => {
  assert.equal(press('2 + 3 = 10 =').display, '13');
  assert.equal(press('2 + 3 = ± =').display, '-2');
  assert.equal(press('2 + 3 = CE =').display, '3');
});

test('C-P1-1: 5 + = adds the 5 to itself, and = again keeps adding it', () => {
  assert.equal(press('5 + =').display, '10');
  assert.equal(press('5 + = =').display, '15');
});

test('C-P1-1: an operator or C after the result starts afresh: nothing old is repeated', () => {
  assert.equal(press('2 + 3 = × 2 = =').display, '20', 'the new × 2 is repeated, not + 3');
  assert.equal(press('2 + 3 = C 4 =').display, '4');
  assert.equal(press('7 =').display, '7', 'a lone number and = changes nothing');
  assert.equal(press('7 = =').display, '7');
});

test('C-P1-1: the repeat works on the exact value, not the rounded display, and keeps it exact', () => {
  assert.equal(press('1 ÷ 3 = =').display, '0.111111111111');
  assert.equal(press('1 ÷ 3 = = × 9 =').display, '1', 'a ninth times nine is one');
  assert.equal(press('1 ÷ 3 = × 3 = =').display, '3');
});

test('C-P1-1: a repeat that cannot be worked out shows the reason, and the next key starts afresh', () => {
  assert.equal(press('5 ÷ 0 =').display, DIV_ZERO);
  // 1e15 squared, then times 1e15 again and again, runs past the largest number.
  const d = press(['1000000000000000 × 1000000000000000 =', ...Array(25).fill('=')].join(' '));
  assert.equal(d.display, TOO_BIG);
  d.digit('4');
  d.equals();
  assert.equal(d.display, '4', 'nothing is repeated after an error');
});
