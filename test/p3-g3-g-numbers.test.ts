// One reader for typed numbers (src/core/number.ts), with each place's rules as named options. Every place must read
// exactly what it read before: the rules each used are copied here as they were and checked against the shared reader
// over every short string of figures, marks, signs, exponents and spaces, and over random longer ones.
// Run: node --test test/p3-g3-g-numbers.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CAD_DECIMAL_COMMA, CALCULATOR_NUMBER, CELL_NUMBER, CSV_DECIMAL_COMMA, plainNumber, readNumber } from '../src/core/number.ts';
import { parseNumber as calculatorNumber } from '../src/apps/calculator/model.ts';
import { decimalComma as cadDecimalComma } from '../src/apps/cad/input.ts';
import { decimalComma as csvDecimalComma, parseEntry } from '../src/apps/sheet/workbook.ts';

// ---- The rules as each place had them ----
function oldCalculator(text: string): number | null {
  const raw = text.trim();
  if (raw === '') return null;
  const plain = /^[+-]?\d{1,3}(,\d{3})+(\.\d*)?$/.test(raw) ? raw.replace(/,/g, '') : raw;
  if (!/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(plain)) return null;
  const n = Number(plain);
  return Number.isFinite(n) ? n : null;
}
function oldCad(text: string): number | null {
  const m = /^([+-]?)(\d+),(\d+)$/.exec(text.trim());
  if (!m) return null;
  const v = Number(`${m[1]}${m[2]}.${m[3]}`);
  return Number.isFinite(v) ? v : null;
}
function oldCsv(field: string): string {
  const m = /^\s*([-+]?)(\d{1,3}(?:\.\d{3})+|\d+),(\d+)(%?)\s*$/.exec(field);
  return m ? `${m[1]}${m[2].replace(/\./g, '')}.${m[3]}${m[4]}` : field;
}
const OLD_CELL = /^[-+]?(?:\d{1,3}(?:,\d{3})+|\d+)?(?:\.\d*)?(?:e[-+]?\d+)?$/i;
const oldCellTest = (t: string) => OLD_CELL.test(t) && /\d/.test(t);
/** The cell's main path: a number when the test passed and the value is finite. */
function oldCellValue(t: string): number | null {
  if (!oldCellTest(t)) return null;
  const n = Number(t.replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
}

function* strings(alphabet: string[], max: number): Generator<string> {
  let level = [''];
  yield '';
  for (let len = 1; len <= max; len++) {
    const next: string[] = [];
    for (const s of level) for (const c of alphabet) {
      next.push(s + c);
      yield s + c;
    }
    level = next;
  }
}
function* random(alphabet: string[], count: number, seed = 7): Generator<string> {
  let x = seed;
  const rnd = () => ((x = (x * 1103515245 + 12345) % 2147483648) / 2147483648);
  for (let i = 0; i < count; i++) {
    const len = 1 + Math.floor(rnd() * 14);
    let s = '';
    for (let j = 0; j < len; j++) s += alphabet[Math.floor(rnd() * alphabet.length)];
    yield s;
  }
}
const ALPHABET = ['1', '0', '7', '.', ',', '+', '-', 'e', 'E', '%', ' '];
const all = () => [...strings(ALPHABET, 5), ...random(ALPHABET, 60000), ...random(['1', '2', '3', '.', ',', 'e', '-'], 40000, 11)];
const same = (a: number | null, b: number | null) => (a === null || b === null ? a === b : Object.is(a, b));

test('the Calculator reads every string as it did', () => {
  for (const s of all()) assert.ok(same(calculatorNumber(s), oldCalculator(s)), JSON.stringify(s));
});

test('CAD Draft reads every decimal comma as it did', () => {
  for (const s of all()) assert.ok(same(cadDecimalComma(s), oldCad(s)), JSON.stringify(s));
});

test('a semicolon CSV field is rewritten exactly as it was', () => {
  for (const s of all()) assert.equal(csvDecimalComma(s), oldCsv(s), JSON.stringify(s));
});

test('a spreadsheet cell accepts the same numbers with the same values', () => {
  for (const s of all()) {
    const t = s.trim();
    if (!/[eE]/.test(t)) assert.equal(plainNumber(t, CELL_NUMBER) !== null, oldCellTest(t), `test of ${JSON.stringify(t)}`);
    assert.ok(same(readNumber(t, CELL_NUMBER), oldCellValue(t)), `value of ${JSON.stringify(t)}`);
  }
});

test('the rules, written out', () => {
  assert.equal(readNumber('1,234.5', CALCULATOR_NUMBER), 1234.5);
  assert.equal(readNumber('1,5', CALCULATOR_NUMBER), null, 'a comma there is only a thousands mark');
  assert.equal(readNumber('1,234e2', CALCULATOR_NUMBER), null, 'no e-notation with groups');
  assert.equal(readNumber('1,234e2', CELL_NUMBER), 123400, 'a cell takes it');
  assert.equal(readNumber('12,5', CAD_DECIMAL_COMMA), 12.5);
  assert.equal(readNumber('12', CAD_DECIMAL_COMMA), null, 'no comma: read another way');
  assert.equal(plainNumber('1.234,5', CSV_DECIMAL_COMMA), '1234.5');
  assert.equal(plainNumber('1.234', CSV_DECIMAL_COMMA), null);
  assert.equal(readNumber('1e400', CALCULATOR_NUMBER), null, 'too big');
  assert.equal(plainNumber('1e400', CELL_NUMBER), '1e400', 'written as typed, not judged for size');
  // And through the cell: percent, money, brackets as before.
  assert.deepEqual(parseEntry('1,250%'), { cell: { v: 12.5 }, fmt: { fmt: 'percent', dec: 0 } });
  assert.deepEqual(parseEntry('12,5%'), { cell: { v: '12,5%' } }, 'not a number in a cell typed by hand');
  assert.deepEqual(parseEntry('(1,200)'), { cell: { v: -1200 } });
  assert.deepEqual(parseEntry('5.'), { cell: { v: 5 } });
  assert.deepEqual(parseEntry(csvDecimalComma('1,5%')), { cell: { v: Number('1.5e-2') }, fmt: { fmt: 'percent', dec: 1 } });
});
