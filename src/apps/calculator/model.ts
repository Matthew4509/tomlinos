// The Calculator's sums, kept apart from the window so they can be tested.
//
// × and ÷ are worked out before + and − (2 + 3 × 4 = 14): advanced enough and simple
// enough; the full spreadsheet is there for more. Sheet sums ("=" cells) use the same rule. The rule is one function:
// `run`.
//
// The sheet: rows of Label | A | B | =, then two foot rows whose A, B and = are all sum cells. A cell's id never
// changes when the window grows more rows: body rows are numbered, the foot rows are "f1" and "f2".
import { CALCULATOR_NUMBER, readNumber } from '../../core/number.ts';

export type Op = '+' | '−' | '×' | '÷';
export const OPS: Op[] = ['+', '−', '×', '÷'];

export class CalcError extends Error {}
export const DIV_ZERO = "Can't divide by 0";
export const TOO_BIG = 'Too big';
export const TOO_SMALL = 'Too small';
const LOOP = 'Goes round in a loop';

/** A result that does not fit in a number is an error, as ÷ 0 is, not a value that carries on as NaN. */
function finite(n: number): number {
  if (!Number.isFinite(n)) throw new CalcError(TOO_BIG);
  return n;
}

/** A product or quotient of two numbers that are not 0 is never 0: one too small for a number is said, not shown as 0. */
function notLost(n: number, a: number, b: number): number {
  if (n === 0 && a !== 0 && b !== 0 && Number.isFinite(b)) throw new CalcError(TOO_SMALL);
  return n;
}

/**
 * A typed number: plain decimal, an optional sign and e-notation, commas only as thousands groups ("1,234.5").
 * "1,5", "0x10", "0b11", "1e" and "Infinity" are not numbers here. Null when it is not one. (The rules: CALCULATOR_NUMBER
 * in core/number.ts.)
 */
export function parseNumber(text: string): number | null {
  return readNumber(text, CALCULATOR_NUMBER);
}

/** How many decimal places a number holds as written at its shortest (0.1 → 1, 2.5e-7 → 8, 1e21 → 0). */
function places(n: number): number {
  const m = /^(\d+)(?:\.(\d+))?(?:e([+-]\d+))?$/.exec(String(Math.abs(n)));
  return m ? Math.max(0, (m[2]?.length ?? 0) - Number(m[3] ?? 0)) : 0;
}

/**
 * The exact answer of + − × has no more decimal places than its numbers justify (both added, or both multiplied
 * together), so the binary rounding noise beyond them is taken off: 0.1 × 3 is 0.3, not 0.30000000000000004, and
 * 99999999999999.9 − 99999999999999 is 0.9, not 0.90625. As Windows Calculator gives.
 */
function decimal(n: number, dp: number): number {
  if (!Number.isFinite(n) || dp > 100) return n;
  return Number(n.toFixed(dp));
}

export function apply(a: number, op: Op, b: number): number {
  switch (op) {
    case '+': return decimal(a + b, Math.max(places(a), places(b)));
    case '−': return decimal(a - b, Math.max(places(a), places(b)));
    case '×': return notLost(decimal(a * b, places(a) + places(b)), a, b);
    case '÷':
      if (b === 0) throw new CalcError(DIV_ZERO);
      return notLost(quotient(a, b), a, b);
  }
}

/**
 * a ÷ b, with the binary rounding noise taken off when the exact answer is a short decimal: 0.3 ÷ 0.1 is 3, not
 * 2.9999999999999996, as Windows Calculator gives. The answer rounded to 15 significant digits is taken only when it,
 * times b, gives a back exactly; otherwise (a third, a seventh) the whole value stays, so 1 ÷ 3 × 3 is still 1.
 */
function quotient(a: number, b: number): number {
  const q = a / b;
  if (!Number.isFinite(q)) return q;
  const near = Number(q.toPrecision(15));
  return near !== q && decimal(near * b, places(near) + places(b)) === a ? near : q;
}

/** × and ÷ before + and −: 2 + 3 × 4 = 14. Otherwise left to right. */
export function run(values: number[], ops: Op[]): number {
  const terms = [values[0] ?? 0];
  const signs: Op[] = [];
  for (let i = 0; i < ops.length && i + 1 < values.length; i++) {
    const op = ops[i];
    if (op === '×' || op === '÷') terms[terms.length - 1] = apply(terms[terms.length - 1], op, values[i + 1]);
    else {
      signs.push(op);
      terms.push(values[i + 1]);
    }
  }
  return terms.reduce((total, t, i) => (i === 0 ? t : apply(total, signs[i - 1], t)), 0);
}

/**
 * Up to 15 significant digits (every digit the keypad takes, and as many as a number holds for sure) with at most 12
 * decimal places, no trailing zeros, no "-0"; very large or small numbers in e-notation. Fewer digits would round a
 * typed 15-digit number and carry the rounded value on into the next sum; more decimal places would show the binary
 * rounding noise a fraction carries (0.1 + 0.2). A number that is whole in 15 significant digits (a typed
 * 0.123456789012345) is shown whole, past 12 places, when it fits the display; `isRounded` says when the text is not
 * the whole number.
 */
export function show(n: number): string {
  if (!Number.isFinite(n)) return TOO_BIG;
  if (Object.is(n, -0) || n === 0) return '0';
  const abs = Math.abs(n);
  if (abs >= 1e15 || abs < 1e-9) return n.toExponential(8).replace(/\.?0+e/, 'e');
  const shortest = String(n);
  if (shortest.length <= 18 && !shortest.includes('e') && shortest.replace(/^-?[0.]*|\./g, '').length <= 15) return shortest;
  const full = String(parseFloat(n.toPrecision(15)));
  const dot = full.indexOf('.');
  const decimals = dot < 0 || full.includes('e') ? 0 : full.length - dot - 1;
  return decimals > 12 ? String(parseFloat(n.toFixed(12))) : full;
}

/** The text `show` gives for a number is not the whole number (a third, a 16-digit cell): the display says so. */
export function isRounded(n: number): boolean {
  return Number.isFinite(n) && Number(show(n)) !== n;
}

/**
 * The calculator's number as "→ cell" writes it into a cell: the whole number, not the rounded one the display shows,
 * so the next sum is exact (a third, times three, is one).
 */
export function cellText(n: number): string {
  return Object.is(n, -0) ? '0' : String(n);
}

// ---- The calculator ------------------------------------------------------------------------------------------------

export class Calculator {
  entry = '0';
  /** Numbers and operators pressed so far (the entry is not in them until an operator or = is pressed). */
  values: number[] = [];
  ops: Op[] = [];
  /** The next digit starts a new number (after an operator, =, ± on a result, or → cell). */
  fresh = true;
  /**
   * Something was pressed since the last operator (a digit, ±, ⌫, CE), so that operator is settled: the next one is
   * a new step, not a correction of it. Before this, ± on a result cleared `fresh` instead, and the next digit was
   * glued onto the result ("-1e+15" then 5 became -1e+155).
   */
  private touched = false;
  error: string | null = null;
  /**
   * The full value of a result on the display. The display rounds a result of 1e15 or more to 9 digits; the next
   * sum uses this, not the rounded text. Null once the entry is typed or edited.
   */
  private exact: number | null = null;
  /**
   * The last operator and the number after it, from the last =: = again does it again on the number shown, as a desk
   * calculator does (2 + 3 = = is 8, and 2 + 3 = 10 = is 13). An operator, C or an error forgets it.
   */
  private repeat: { op: Op; n: number } | null = null;

  get display(): string {
    return this.error ?? this.entry;
  }
  get value(): number {
    return this.exact ?? Number(this.entry);
  }
  /** The display shows a result rounded (its full value is kept behind it, and → cell writes it whole). */
  get rounded(): boolean {
    return !this.error && this.exact !== null && isRounded(this.exact);
  }
  private result(n: number): void {
    this.entry = show(finite(n));
    this.exact = n;
  }
  /** The operator waiting for its next number. */
  get op(): Op | null {
    return this.ops.length === this.values.length && this.ops.length > 0 ? this.ops[this.ops.length - 1] : null;
  }
  /** The operator lit on the keypad: only until something else is pressed ("5 + ±" has a number for it now). */
  get lit(): Op | null {
    return this.fresh && !this.touched ? this.op : null;
  }
  /** What was pressed, shown small above the number: "12 + 3 ×". */
  get history(): string {
    return this.values.map((v, i) => `${show(v)}${this.ops[i] ? ' ' + this.ops[i] : ''}`).join(' ');
  }

  digit(d: string): void {
    if (this.error) this.clear();
    this.touched = true;
    this.exact = null;
    if (this.fresh) {
      this.entry = d === '.' ? '0.' : d;
      this.fresh = false;
      return;
    }
    if (d === '.' && this.entry.includes('.')) return;
    if (this.entry.replace(/[-.]/g, '').length >= 15) return;
    this.entry = this.entry === '0' && d !== '.' ? d : this.entry + d;
  }

  back(): void {
    if (this.error) return this.clear();
    if (this.fresh) return;
    this.touched = true;
    this.exact = null;
    this.entry = this.entry.length > 1 && this.entry !== '-0' ? this.entry.slice(0, -1) : '0';
    if (this.entry === '-') this.entry = '0';
  }

  negate(): void {
    if (this.error) return;
    if (this.entry === '0') return;
    this.entry = this.entry.startsWith('-') ? this.entry.slice(1) : '-' + this.entry;
    if (this.exact !== null) this.exact = -this.exact;
    this.touched = true;
  }

  private fail(error: unknown): void {
    this.error = error instanceof CalcError ? error.message : 'Error';
    this.exact = null;
    this.repeat = null;
    this.values = [];
    this.ops = [];
    this.fresh = true;
    this.touched = false;
  }

  operator(op: Op): void {
    if (this.error) return;
    this.repeat = null;
    if (this.op !== null && !this.touched) {
      // Pressed twice: the second one counts, and the display shows the running result for it.
      this.ops[this.ops.length - 1] = op;
    } else {
      this.values.push(this.value);
      this.ops.push(op);
    }
    try {
      // The running result: everything so far for + and −; for × and ÷ only the product being built.
      const lastPlus = this.ops.slice(0, -1).map(o => o === '+' || o === '−').lastIndexOf(true);
      this.result(op === '+' || op === '−' ? run(this.values, this.ops.slice(0, -1)) : run(this.values.slice(lastPlus + 1), this.ops.slice(lastPlus + 1, -1)));
    } catch (error) {
      this.fail(error);
    }
    this.fresh = true;
    this.touched = false;
  }

  equals(): void {
    if (this.error) return;
    // = with no sum waiting does the last operation again on the number shown; with none to repeat it settles the
    // number on the display. Either way the next digit starts a new one, as on Windows.
    if (this.op === null) {
      if (this.repeat) {
        try {
          this.result(run([this.value, this.repeat.n], [this.repeat.op]));
        } catch (error) {
          this.fail(error);
        }
        this.touched = false;
      }
      this.fresh = true;
      return;
    }
    this.values.push(this.value);
    try {
      this.repeat = { op: this.ops[this.ops.length - 1], n: this.values[this.values.length - 1] };
      this.result(run(this.values, this.ops));
      this.values = [];
      this.ops = [];
    } catch (error) {
      this.fail(error);
    }
    this.fresh = true;
    this.touched = false;
  }

  clearEntry(): void {
    if (this.error) return this.clear();
    this.entry = '0';
    this.exact = null;
    this.fresh = false;
    this.touched = true;
  }

  clear(): void {
    this.entry = '0';
    this.exact = null;
    this.values = [];
    this.ops = [];
    this.error = null;
    this.repeat = null;
    this.fresh = true;
    this.touched = false;
  }

  /** Puts a number in the display as if typed (used when a sheet cell is sent back). */
  load(n: number): void {
    this.error = null;
    this.result(n);
    this.fresh = true;
    this.touched = true;
  }
}

// ---- The sheet -----------------------------------------------------------------------------------------------------

export type Col = 'L' | 'A' | 'B' | 'R';
export type RowId = number | 'f1' | 'f2';
export const COLS: Col[] = ['L', 'A', 'B', 'R'];

export interface Sum {
  refs: string[];
  ops: Op[];
}

export interface SheetData {
  version: 1;
  rows: number;
  /** Typed values: labels (text) and numbers in A and B, keyed by cell id. */
  values: Record<string, string>;
  /** "=" cells, keyed by cell id. */
  sums: Record<string, Sum>;
}

export const cellId = (col: Col, row: RowId) => `${col}${row}`;
export function parseId(id: string): { col: Col; row: RowId } {
  const col = id[0] as Col;
  const rest = id.slice(1);
  return { col, row: rest === 'f1' || rest === 'f2' ? rest : Number(rest) };
}

/** Sum cells: the whole = column, and A, B, = in the two foot rows. */
export function isSumCell(id: string): boolean {
  const { col, row } = parseId(id);
  return col === 'R' || (typeof row === 'string' && col !== 'L');
}

/** How a cell is named on screen: "A3", "=3"; foot rows count on after the body rows. */
export function cellName(id: string, rows: number): string {
  const { col, row } = parseId(id);
  const n = row === 'f1' ? rows + 1 : row === 'f2' ? rows + 2 : row;
  return `${col === 'R' ? '=' : col}${n}`;
}

export function describe(sum: Sum, rows: number, pendingOp: Op | null = null): string {
  const parts: string[] = [];
  sum.refs.forEach((r, i) => {
    parts.push(cellName(r, rows));
    if (i < sum.ops.length) parts.push(sum.ops[i]);
  });
  if (pendingOp && sum.ops.length < sum.refs.length) parts.push(pendingOp);
  return parts.join(' ');
}

// ---- The "=" cell's own + − × ÷ buttons: choose the operation, then click the cells, then save -------------------

const OP_NAMES: Record<Op, string> = { '+': 'add', '−': 'take away', '×': 'times', '÷': 'divide' };
const OP_ASKS: Record<Op, string> = { '+': 'to add', '−': 'to take away', '×': 'to times by', '÷': 'to divide by' };

/** The sum with one more cell clicked: the first cell starts it, each one after comes in with the operation chosen. */
export function chainAdd(sum: Sum, op: Op, cell: string): Sum {
  return sum.refs.length === 0 ? { refs: [cell], ops: [] } : { refs: [...sum.refs, cell], ops: [...sum.ops, op] };
}

/** The sum with the last cell clicked taken off again. */
export function chainBack(sum: Sum): Sum {
  return { refs: sum.refs.slice(0, -1), ops: sum.ops.slice(0, Math.max(0, sum.refs.length - 2)) };
}

/** What the display shows while clicking cells: "? × ?", then "A1 × ?", then "A1 × B1 × ?". */
export function chainShown(sum: Sum, op: Op, rows: number): string {
  return sum.refs.length ? `${describe(sum, rows)} ${op} ?` : `? ${op} ?`;
}

/** The note above the sheet while clicking cells: what to click next, how to save and how to stop. */
export function chainPrompt(target: string, op: Op, sum: Sum, rows: number): string {
  const name = cellName(target, rows);
  if (sum.refs.length === 0) return `${name}: ${OP_NAMES[op]}. Click the cells ${OP_ASKS[op]}, one after another. Esc stops.`;
  return `Click the next cell ${OP_ASKS[op]}, or another sign to change it. Enter saves, Esc stops.`;
}

/** The tooltip on each button. */
export const opTitle = (op: Op, target: string, rows: number) =>
  `${OP_NAMES[op][0].toUpperCase()}${OP_NAMES[op].slice(1)}: choose this, then click the cells for ${cellName(target, rows)}`;

export function emptySheet(rows = 10): SheetData {
  return { version: 1, rows, values: {}, sums: {} };
}

/** A number cell's value: empty is 0; anything that is not a number is refused by the input, but read safely here. */
function typed(data: SheetData, id: string): number {
  const raw = (data.values[id] ?? '').trim();
  if (raw === '') return 0;
  const n = parseNumber(raw);
  if (n === null) throw new CalcError(`${cellName(id, data.rows)} is not a number`);
  return n;
}

/** Every cell's value, worked out live. A cell that cannot be worked out holds its reason instead. */
export function evaluate(data: SheetData): Map<string, number | string> {
  const out = new Map<string, number | string>();
  const visiting = new Set<string>();
  const value = (id: string): number => {
    const known = out.get(id);
    if (typeof known === 'number') return known;
    if (typeof known === 'string') throw new CalcError(known);
    const sum = data.sums[id];
    if (!sum) return typed(data, id);
    if (visiting.has(id)) throw new CalcError(LOOP);
    visiting.add(id);
    try {
      const values = sum.refs.map(ref => {
        try {
          return value(ref);
        } catch (error) {
          const reason = error instanceof CalcError ? error.message : 'Error';
          throw new CalcError(reason === LOOP ? LOOP : `Uses ${cellName(ref, data.rows)}, which has a problem`);
        }
      });
      const n = finite(run(values, sum.ops));
      out.set(id, n);
      return n;
    } catch (error) {
      const reason = error instanceof CalcError ? error.message : 'Error';
      out.set(id, reason);
      throw new CalcError(reason);
    } finally {
      visiting.delete(id);
    }
  };
  for (const id of Object.keys(data.sums)) {
    try {
      value(id);
    } catch {
      // Stored in `out` already.
    }
  }
  return out;
}

/** The most cells one sum may use: a saved sheet with a longer sum drops it, so a longer one is not made either. */
export const MAX_SUM_CELLS = 100;

/** Why `sum` cannot be saved into `target`, or null. Loops are refused before they are saved. */
export function sumProblem(data: SheetData, target: string, sum: Sum): string | null {
  if (sum.refs.length === 0) return 'Click at least one cell before pressing =.';
  if (sum.refs.length > MAX_SUM_CELLS) return `A sum can use at most ${MAX_SUM_CELLS} cells. This one has ${sum.refs.length}: split it over two = cells.`;
  const reaches = (from: string, seen = new Set<string>()): boolean => {
    if (from === target) return true;
    if (seen.has(from)) return false;
    seen.add(from);
    return (data.sums[from]?.refs ?? []).some(r => reaches(r, seen));
  };
  const loop = sum.refs.find(r => reaches(r));
  if (loop) {
    return loop === target
      ? `${cellName(target, data.rows)} cannot use itself: it would never finish adding up.`
      : `${cellName(loop, data.rows)} already uses ${cellName(target, data.rows)}, so this would go round in a loop.`;
  }
  return null;
}

/** Reads a saved sheet file; anything unexpected is dropped, not trusted. */
export function parseSheet(text: string): SheetData {
  const parsed: unknown = JSON.parse(text);
  // JSON that is not an object ("null", a number, a list) is damaged, not missing: say so rather than fail on `.rows`.
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new SyntaxError('not a sheet');
  const raw = parsed as Partial<SheetData>;
  const data = emptySheet(Math.min(200, Math.max(1, Math.floor(Number(raw.rows) || 10))));
  // Only cells the window draws: no row 0, no "A007" beside "A7", and no typed value hidden in a sum cell.
  const okId = (id: string) => /^[LABR]([1-9]\d{0,2}|f1|f2)$/.test(id) && (/f[12]$/.test(id) || Number(id.slice(1)) <= 200);
  for (const [id, v] of Object.entries(raw.values ?? {})) if (okId(id) && !isSumCell(id) && typeof v === 'string') data.values[id] = v.slice(0, 200);
  for (const [id, s] of Object.entries(raw.sums ?? {})) {
    if (!okId(id) || !isSumCell(id) || !s || !Array.isArray(s.refs) || !Array.isArray(s.ops)) continue;
    // A sum with any part that is not right is dropped whole: half a sum would give a wrong number.
    const refs = s.refs.filter((r): r is string => typeof r === 'string' && okId(r) && r[0] !== 'L');
    const ops = s.ops.filter((o): o is Op => OPS.includes(o as Op));
    if (refs.length !== s.refs.length || ops.length !== s.ops.length) continue;
    if (refs.length && refs.length <= MAX_SUM_CELLS && ops.length === refs.length - 1) data.sums[id] = { refs, ops };
  }
  return data;
}
