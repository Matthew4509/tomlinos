// Working out a workbook's values: each cell's formula read once and worked out when asked for, remembered until the
// next change; the lists that list formulas fill (spills) and where they reach; the used area as formulas see it; a
// formula that reaches itself (#CIRC) and a chain too long for one look (worked out in steps). The workbook's cells,
// names and tables are read from the workbook (sheet/workbook.ts), which changes them and clears what is kept here.
import { evaluateCell, givesList, parseFormula, type Context, type Grid, type Node } from './formula.ts';
import { MAX_COLS, MAX_ROWS, SyntaxProblem } from './refs.ts';
import { partBox } from './tables.ts';
import { CellError, E, type Value } from './values.ts';
import { CalcState } from './calc-state.ts';
import { MAX_CELLS, colOfKey, keyOf, overlaps, rowOfKey, type Range, type Workbook } from './workbook.ts';

/** How many list formulas spillHit looks past at once when none of their lists reaches a cell. */
const SPILL_BLOCK = 32;
/** How many formulas deep one look may go before the cell it stopped at is worked out first (well inside a browser's stack). */
const MAX_CHAIN = 400;

/** How many tries one look at a cell may take down a long chain (each try goes up to MAX_CHAIN further). */
const MAX_TRIES = 20_000;
/** The memo keys one sheet takes up. */
const SHEET_SPAN = MAX_ROWS * MAX_COLS;

/** A chain of formulas deeper than one look may follow (caught by Calc.value), and the cell the look stopped at. */
export class TooDeep extends Error {
  readonly key: number;
  constructor(key: number) {
    super('too deep');
    this.key = key;
  }
}

export class Calc extends CalcState {
  private fullBoundsCache: Array<{ v: number; cols: number; rows: number }> = [];
  private boundsCache: Array<{ v: number; cols: number; rows: number }> = [];

  private readonly book: Workbook;

  constructor(book: Workbook) {
    super();
    this.book = book;
  }

  context(current: number, here?: { col: number; row: number }): Context {
    this.book.useDates();
    return {
      date1904: this.book.date1904,
      current,
      here,
      cell: (s, c, r) => this.value(s, c, r),
      sheetIndex: name => this.book.sheets.findIndex(x => x.name.toLowerCase() === name.toLowerCase()),
      bounds: (s, area) => (area ? this.areaBounds(s, area) : this.fullBounds(s)),
      spill: (s, c, r) => this.spillOf(s, c, r),
      dateOrder: this.book.dateOrder,
      name: (n, sheet) => this.nameNode(n, sheet, current),
      rowHidden: (s, r) => {
        if (!this.book.sheets[s]?.hiddenRows.has(r)) return null;
        return this.book.filterHides(s, r) ? 'filter' : 'hand';
      },
      isSubtotal: (s, c, r) => {
        const f = this.book.sheets[s]?.cells.get(keyOf(c, r))?.f;
        return f !== undefined && /\b(SUBTOTAL|AGGREGATE)\s*\(/i.test(f);
      },
      formulaAt: (s, c, r) => {
        const f = this.book.sheets[s]?.cells.get(keyOf(c, r))?.f;
        return f === undefined ? null : `=${f}`;
      },
      sheetName: s => this.book.sheets[s]?.name ?? '',
      table: (part, cur, here) => partBox(this.book.allTables(), part, cur, here),
      plainBlock: b => this.plainBlock(b.s, b),
    };
  }

  /**
   * The values of a block of at least 256 cells that holds no formula and that no list fills, read once until the
   * workbook changes: a column of 5,000 =COUNTIF($A$1:$A$5000,A1) reads A1:A5000 once, not 5,000 times. Null for any
   * other block (a formula in it may be part-way through being worked out, so its value is not kept).
   */
  private plainBlock(s: number, b: Range): Grid | null {
    if ((b.r1 - b.r0 + 1) * (b.c1 - b.c0 + 1) < 256) return null;
    if (this.plainBlocks.v !== this.book.version) this.plainBlocks = { v: this.book.version, blocks: new Map() };
    const key = `${s}:${b.c0}:${b.r0}:${b.c1}:${b.r1}`;
    const hit = this.plainBlocks.blocks.get(key);
    if (hit !== undefined) return hit;
    const cells = this.book.sheets[s]?.cells;
    const { cols, rows } = this.bounds(s);
    let g: Grid | null = null;
    // Only blocks inside the cells in use: a whole column (A:A) is read as before, not kept.
    if (cells && b.r1 < rows && b.c1 < cols && !this.listKeys(s).some(k => colOfKey(k) <= b.c1 && rowOfKey(k) <= b.r1)) {
      g = [];
      for (let r = b.r0; r <= b.r1 && g; r++) {
        const row: Value[] = [];
        for (let c = b.c0; c <= b.c1; c++) {
          const cell = cells.get(keyOf(c, r));
          if (cell?.f !== undefined) {
            g = null;
            break;
          }
          row.push(cell?.v ?? null);
        }
        g?.push(row);
      }
    }
    if (this.plainBlocks.blocks.size >= 200) this.plainBlocks.blocks.clear();
    this.plainBlocks.blocks.set(key, g);
    return g;
  }

  /** A name's formula, read: one kept for the sheet (the formula's own, or the one named) first, then the workbook's. */
  nameNode(name: string, sheet: string | undefined, current: number): Node | null {
    const lower = name.toLowerCase();
    const scope = sheet ?? this.book.sheets[current]?.name;
    const hit = (scope !== undefined ? this.book.names.find(n => n.scope !== undefined && n.scope.toLowerCase() === scope.toLowerCase() && n.name.toLowerCase() === lower) : undefined)
      ?? (sheet === undefined ? this.book.names.find(n => n.scope === undefined && n.name.toLowerCase() === lower) : undefined);
    if (!hit) {
      // A table's name on its own stands for its data, as Sales[] does.
      const tab = sheet === undefined ? this.book.allTables().find(x => x.t.name.toLowerCase() === lower) : undefined;
      return tab ? { t: 'struct', part: { table: tab.t.name, areas: [], thisRow: false } } : null;
    }
    const tree = this.parsed(hit.ref);
    return tree instanceof CellError ? { t: 'err', e: tree } : tree;
  }

  parsed(f: string): Node | CellError {
    let tree = this.ast.get(f);
    if (!tree) {
      try {
        tree = parseFormula(f);
      } catch (error) {
        // Only a formula that does not read is #NAME?; anything else (the stack running out) is not this formula's fault.
        if (!(error instanceof SyntaxProblem)) throw error;
        tree = E.NAME;
      }
      if (this.ast.size > 50_000) this.ast.clear();
      this.ast.set(f, tree);
    }
    return tree;
  }

  private memoKey(s: number, col: number, row: number): number {
    return s * MAX_ROWS * MAX_COLS + keyOf(col, row);
  }

  /** The cells on a sheet whose formula can give a list, top row first. */
  listKeys(s: number): number[] {
    const hit = this.listCells[s];
    if (hit && hit.v === this.book.version) return hit.keys;
    const keys: number[] = [];
    for (const [k, cell] of this.book.sheets[s]?.cells ?? []) {
      if (cell.f === undefined) continue;
      const tree = this.parsed(cell.f);
      if (!(tree instanceof CellError) && givesList(tree, this.context(s, { col: colOfKey(k), row: rowOfKey(k) }))) keys.push(k);
    }
    keys.sort((a, b) => a - b);
    this.listCells[s] = { v: this.book.version, keys };
    return keys;
  }

  /** The list a list formula fills (working it out if needed); null when it cannot fill, or it is being worked out. */
  spillGrid(s: number, key: number): Grid | null {
    const mk = s * MAX_ROWS * MAX_COLS + key;
    if (this.visiting.has(mk)) return null;
    if (!this.spills.has(mk)) this.valueOf(s, colOfKey(key), rowOfKey(key));
    return this.spills.get(mk) ?? null;
  }

  /** The list formula whose list covers this cell (not counting the formula's own cell), and the value it puts there. */
  private spillHit(s: number, col: number, row: number): { key: number; v: Value } | null {
    const keys = this.listKeys(s);
    if (!keys.length) return null;
    let kept = this.spillBlocks[s];
    if (!kept || kept.v !== this.book.version || kept.made !== this.spillsMade) kept = this.spillBlocks[s] = { v: this.book.version, made: this.spillsMade, boxes: [] };
    for (let start = 0; start < keys.length; start += SPILL_BLOCK) {
      if (rowOfKey(keys[start]) > row) break;
      const end = Math.min(keys.length, start + SPILL_BLOCK);
      const b = start / SPILL_BLOCK;
      if (kept.boxes[b] === undefined) kept.boxes[b] = this.spillBlockBox(s, keys, start, end);
      const box = kept.boxes[b];
      // Every list here is worked out and none reaches the cell: none of them is looked at.
      if (box === null || (box && (row < box.r0 || row > box.r1 || col < box.c0 || col > box.c1))) continue;
      for (let i = start; i < end; i++) {
        const k = keys[i];
        const ac = colOfKey(k);
        const ar = rowOfKey(k);
        if (ar > row) return null;
        if (ac > col || (ac === col && ar === row)) continue;
        const g = this.spillGrid(s, k);
        // The first list (from the top, then the left) that reaches the cell is the one shown there.
        if (g && row < ar + g.length && col < ac + g[0].length) return { key: k, v: g[row - ar][col - ac] };
      }
    }
    return null;
  }

  /** The box round the cells the lists of keys[start..end) fill; null when they fill none; undefined while one of them is
   *  not worked out yet (nothing is worked out here). */
  private spillBlockBox(s: number, keys: number[], start: number, end: number): Range | null | undefined {
    let box: Range | null = null;
    for (let i = start; i < end; i++) {
      const mk = s * MAX_ROWS * MAX_COLS + keys[i];
      if (!this.spills.has(mk)) return undefined;
      const g = this.spills.get(mk);
      if (!g) continue;
      const c0 = colOfKey(keys[i]), r0 = rowOfKey(keys[i]), c1 = c0 + g[0].length - 1, r1 = r0 + g.length - 1;
      box = box ? { c0: Math.min(box.c0, c0), r0: Math.min(box.r0, r0), c1: Math.max(box.c1, c1), r1: Math.max(box.r1, r1) } : { c0, r0, c1, r1 };
    }
    return box;
  }

  /** A1#: the list a formula cell fills. */
  private spillOf(s: number, col: number, row: number): Grid | CellError {
    const cell = this.book.sheets[s]?.cells.get(keyOf(col, row));
    if (cell?.f === undefined) return E.REF;
    const mk = this.memoKey(s, col, row);
    if (this.visiting.has(mk)) return E.CIRC;
    const v = this.valueOf(s, col, row);
    const g = this.spills.get(mk);
    if (g) return g;
    return v instanceof CellError ? v : E.REF;
  }

  /** True when the cell shows a value from a list formula above or to the left of it. */
  isSpilled(s: number, col: number, row: number): boolean {
    const cell = this.book.sheets[s]?.cells.get(keyOf(col, row));
    if (cell && (cell.v !== undefined || cell.f !== undefined)) return false;
    return this.spillHit(s, col, row) !== null;
  }

  /** The cells a list fills, when this cell is its formula or one of the cells it fills. */
  spillArea(s: number, col: number, row: number): (Range & { col: number; row: number }) | null {
    const cell = this.book.sheets[s]?.cells.get(keyOf(col, row));
    let key: number;
    if (cell?.f !== undefined) key = keyOf(col, row);
    else if (cell?.v !== undefined) return null;
    else {
      const hit = this.spillHit(s, col, row);
      if (!hit) return null;
      key = hit.key;
    }
    if (!this.listKeys(s).includes(key)) return null;
    const g = this.spillGrid(s, key);
    if (!g || (g.length === 1 && g[0].length === 1)) return null;
    const c0 = colOfKey(key);
    const r0 = rowOfKey(key);
    return { c0, r0, c1: c0 + g[0].length - 1, r1: r0 + g.length - 1, col: c0, row: r0 };
  }

  /** The formula of the list that fills this cell (shown greyed in the formula bar), or null. */
  spillFormula(s: number, col: number, row: number): string | null {
    const cell = this.book.sheets[s]?.cells.get(keyOf(col, row));
    if (cell && (cell.v !== undefined || cell.f !== undefined)) return null;
    const hit = this.spillHit(s, col, row);
    if (!hit) return null;
    const f = this.book.sheets[s].cells.get(hit.key)?.f;
    return f === undefined ? null : `=${f}`;
  }

  /**
   * Puts a list formula's answer in place: it fills the cells below and to the right, unless one of them holds
   * something, an earlier list already fills one, or it runs off the sheet; then the formula shows #SPILL!.
   */
  private place(s: number, col: number, row: number, mk: number, g: Grid): Value {
    const rows = g.length;
    const cols = g[0].length;
    if (rows === 1 && cols === 1) {
      // One value: an empty cell handed back (=INDIRECT("B2"), OFFSET, XLOOKUP of an empty B2) is 0, as =B2 is.
      const one = g[0][0] ?? 0;
      this.spills.set(mk, [[one]]);
      return one;
    }
    const blocked = (): boolean => {
      if (row + rows > MAX_ROWS || col + cols > MAX_COLS || rows * cols > MAX_CELLS) return true;
      const inside = (c: number, r: number) => c >= col && c < col + cols && r >= row && r < row + rows && !(c === col && r === row);
      const sheet = this.book.sheets[s];
      if (rows * cols > sheet.cells.size) {
        for (const [k, cell] of sheet.cells) if ((cell.v !== undefined || cell.f !== undefined) && inside(colOfKey(k), rowOfKey(k))) return true;
      } else {
        for (let r = row; r < row + rows; r++) {
          for (let c = col; c < col + cols; c++) {
            if (c === col && r === row) continue;
            const cell = sheet.cells.get(keyOf(c, r));
            if (cell && (cell.v !== undefined || cell.f !== undefined)) return true;
          }
        }
      }
      // A list cannot fill merged cells (as in Excel).
      const area = { c0: col, r0: row, c1: col + cols - 1, r1: row + rows - 1 };
      if (sheet.merges.some(m => overlaps(m, area))) return true;
      const me = keyOf(col, row);
      for (const k of this.listKeys(s)) {
        if (k >= me) break;
        const other = this.spillGrid(s, k);
        if (!other) continue;
        const oc = colOfKey(k);
        const or = rowOfKey(k);
        if (oc < col + cols && oc + other[0].length > col && or < row + rows && or + other.length > row) return true;
      }
      return false;
    };
    if (blocked()) {
      this.spills.set(mk, null);
      return E.SPILL;
    }
    // Empty cells in the list show as 0, as in Excel.
    const filled = g.map(r => r.map(v => (v === null ? 0 : v)));
    this.spills.set(mk, filled);
    return filled[0][0];
  }

  /**
   * The used area as a range being read sees it: the cells in use, and the lists that could fill cells in the range
   * (only those: a list whose formula is below or to the right of the range cannot reach it, so it is not worked out,
   * and so cannot seem to lean on the formula that is reading the range).
   */
  private areaBounds(s: number, area: Range): { cols: number; rows: number } {
    let { cols, rows } = this.bounds(s);
    for (const k of this.listKeys(s)) {
      const ac = colOfKey(k);
      const ar = rowOfKey(k);
      if (ar > area.r1) break;
      if (ac > area.c1) continue;
      const g = this.spillGrid(s, k);
      if (!g) continue;
      cols = Math.max(cols, ac + g[0].length);
      rows = Math.max(rows, ar + g.length);
    }
    return { cols, rows };
  }

  /** The used area including the cells lists fill. */
  private fullBounds(s: number): { cols: number; rows: number } {
    const hit = this.fullBoundsCache[s];
    if (hit && hit.v === this.book.version) return { cols: hit.cols, rows: hit.rows };
    let { cols, rows } = this.bounds(s);
    let complete = true;
    for (const k of this.listKeys(s)) {
      const mk = s * MAX_ROWS * MAX_COLS + k;
      if (this.visiting.has(mk)) {
        complete = false;
        continue;
      }
      const g = this.spillGrid(s, k);
      if (!g) continue;
      cols = Math.max(cols, colOfKey(k) + g[0].length);
      rows = Math.max(rows, rowOfKey(k) + g.length);
    }
    // Asked while one of the lists was being worked out, the answer may still grow: it is not kept.
    if (complete) this.fullBoundsCache[s] = { v: this.book.version, cols, rows };
    return { cols, rows };
  }

  bounds(s: number): { cols: number; rows: number } {
    const hit = this.boundsCache[s];
    if (hit && hit.v === this.book.version) return { cols: hit.cols, rows: hit.rows };
    let cols = 0;
    let rows = 0;
    for (const k of this.book.sheets[s]?.cells.keys() ?? []) {
      cols = Math.max(cols, colOfKey(k) + 1);
      rows = Math.max(rows, rowOfKey(k) + 1);
    }
    this.boundsCache[s] = { v: this.book.version, cols, rows };
    return { cols, rows };
  }

  usedBounds(s: number): { cols: number; rows: number } {
    return this.fullBounds(s);
  }

  value(s: number, col: number, row: number): Value {
    if (this.depth > 0) return this.valueOf(s, col, row);
    // The cell asked for from outside (the grid, a sum). A chain of formulas each leaning on the next (a running total
    // down 5,000 rows, either way up) is too deep to work out in one look. Then the cell where the look stopped is worked
    // out first, on its own, and remembered, and the look is tried again: each try goes one look further down the chain.
    // The cells still waiting are still being worked out, so meeting one again is a circle, as in one look.
    const waiting: number[] = [];
    let mk = this.memoKey(s, col, row);
    try {
      for (let tries = 0; tries < MAX_TRIES; tries++) {
        const sheet = Math.floor(mk / SHEET_SPAN);
        const key = mk % SHEET_SPAN;
        try {
          const v = this.valueOf(sheet, colOfKey(key), rowOfKey(key));
          const next = waiting.pop();
          if (next === undefined) return v;
          this.visiting.delete(next);
          mk = next;
        } catch (error) {
          this.depth = 0;
          this.path.length = 0;
          this.visiting.clear();
          for (const k of waiting) this.visiting.add(k);
          if (error instanceof RangeError) return E.NUM;
          if (!(error instanceof TooDeep)) throw error;
          if (error.key === mk) return E.NUM;
          waiting.push(mk);
          this.visiting.add(mk);
          mk = error.key;
        }
      }
    } finally {
      for (const k of waiting) this.visiting.delete(k);
    }
    // Not remembered: the next look may find more of the chain worked out.
    return E.NUM;
  }

  private valueOf(s: number, col: number, row: number): Value {
    const cell = this.book.sheets[s]?.cells.get(keyOf(col, row));
    if (!cell || (cell.f === undefined && cell.v === undefined)) return this.spillHit(s, col, row)?.v ?? null;
    if (cell.f === undefined) return cell.v ?? null;
    const memoKey = s * MAX_ROWS * MAX_COLS + keyOf(col, row);
    const known = this.memo.get(memoKey);
    if (known !== undefined) return known;
    if (this.visiting.has(memoKey)) return E.CIRC;
    if (this.depth > MAX_CHAIN) throw new TooDeep(memoKey);
    this.visiting.add(memoKey);
    this.path.push(memoKey);
    this.depth++;
    let result: Value;
    try {
      const tree = this.parsed(cell.f);
      if (tree instanceof CellError) result = tree;
      else {
        const ctx = this.context(s, { col, row });
        const out = evaluateCell(tree, ctx);
        if (Array.isArray(out)) result = this.place(s, col, row, memoKey, out);
        else {
          // An answer that is an empty cell (=B2 with B2 empty) is the number 0, as in Excel.
          result = out ?? 0;
          if (givesList(tree, ctx)) this.spills.set(memoKey, result instanceof CellError ? null : [[result]]);
        }
      }
    } catch (error) {
      // The browser ran out of room before the chain limit (each formula here is a deep one): the look is tried again
      // from half way along it.
      if (error instanceof RangeError && this.path.length > 1) throw new TooDeep(this.path[this.path.length >> 1]);
      throw error;
    } finally {
      this.visiting.delete(memoKey);
      this.path.pop();
      this.depth--;
    }
    this.memo.set(memoKey, result);
    return result;
  }
}
