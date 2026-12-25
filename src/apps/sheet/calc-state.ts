// What a workbook keeps while it works out values: the values worked out since the last change (memo), the list each
// list formula fills (spills) and where those lists reach, the formulas read once, and the cells being worked out
// now (to catch a formula that uses itself). The working out itself is in workbook.ts ("Working out values").
import type { Grid, Node } from './formula.ts';
import type { CellError, Value } from './values.ts';
import type { Range } from './workbook.ts';

export class CalcState {
  /** Values worked out since the last change, by memo key. */
  memo = new Map<number, Value>();
  /** The list each list formula fills, by its memo key; null when it cannot fill (it shows #SPILL!). */
  spills = new Map<number, Grid | null>();
  /** Per sheet: the cells whose formula can give a list, in key order (top row first), worked out once per change. */
  listCells: Array<{ v: number; keys: number[] }> = [];
  /**
   * Per sheet: its list formulas in blocks of SPILL_BLOCK (in listKeys order), each with the box round the cells its
   * lists fill once every list in it is worked out (null: they fill none), so spillHit passes over a block whose box
   * does not hold the cell without looking at each list. Kept while the lists are (`spillsMade` counts each clearing).
   */
  spillBlocks: Array<{ v: number; made: number; boxes: Array<Range | null | undefined> }> = [];
  spillsMade = 0;
  /** The cells being worked out now (a formula that reaches itself is a circular reference). */
  visiting = new Set<number>();
  /** Parsed formulas, by their text, so a formula that is rewritten in place is always read again. */
  ast = new Map<string, Node | CellError>();
  /** How deep the working out has gone (a chain too long gives #NUM!, not a stack overflow). */
  depth = 0;
  /** The memo keys of the cells being worked out, outermost first. */
  path: number[] = [];
  /** Big blocks of plain values read by formulas since the last change (null: not plain, read cell by cell). */
  plainBlocks: { v: number; blocks: Map<string, Grid | null> } = { v: -1, blocks: new Map() };

  /** After any change to the cells: every value and list is worked out again when next asked for. */
  changed(): void {
    this.memo.clear();
    this.spills.clear();
    this.spillsMade++;
  }
}
