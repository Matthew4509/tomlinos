// Cell addresses ("B7", "$B$7", "B7:D9") and a formula tokenizer that is shared by the formula parser and by the code
// that rewrites references when cells are copied, filled, inserted or deleted. Our own code.
export const MAX_ROWS = 100_000;
export const MAX_COLS = 1024;

export function colName(c: number): string {
  let s = '';
  let n = c + 1;
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

export function colIndex(name: string): number {
  let n = 0;
  for (const ch of name.toUpperCase()) n = n * 26 + ch.charCodeAt(0) - 64;
  return n - 1;
}

export interface Ref {
  col: number;
  row: number;
  absC: boolean;
  absR: boolean;
}

const CELL = /^(\$?)([A-Za-z]{1,3})(\$?)(\d{1,7})$/;

export function parseCellRef(text: string): Ref | null {
  const m = CELL.exec(text);
  if (!m) return null;
  const col = colIndex(m[2]);
  const row = parseInt(m[4], 10) - 1;
  if (col < 0 || col >= MAX_COLS || row < 0 || row >= MAX_ROWS) return null;
  return { col, row, absC: m[1] === '$', absR: m[3] === '$' };
}

const COLUMN = /^(\$?)([A-Za-z]{1,3})$/;

/** "B" or "$B" as one end of a whole-column range (A:A); null when it is not a column on the sheet. */
export function parseColRef(text: string): { col: number; absC: boolean } | null {
  const m = COLUMN.exec(text);
  if (!m) return null;
  const col = colIndex(m[2]);
  return col >= 0 && col < MAX_COLS ? { col, absC: m[1] === '$' } : null;
}

/** A:C as a range: the whole height of the sheet (rows fixed, so copying it never moves them). */
export function wholeColumns(a: { col: number; absC: boolean }, b: { col: number; absC: boolean }): [Ref, Ref] {
  return [{ col: a.col, row: 0, absC: a.absC, absR: true }, { col: b.col, row: MAX_ROWS - 1, absC: b.absC, absR: true }];
}

const ROW = /^(\$?)(\d{1,7})$/;

/** "3" or "$3" as one end of a whole-row range (1:1); null when it is not a row on the sheet. */
export function parseRowRef(text: string): { row: number; absR: boolean } | null {
  const m = ROW.exec(text);
  if (!m) return null;
  const row = parseInt(m[2], 10) - 1;
  return row >= 0 && row < MAX_ROWS ? { row, absR: m[1] === '$' } : null;
}

/** 1:3 as a range: the whole width of the sheet (columns fixed, so copying it never moves them). */
export function wholeRows(a: { row: number; absR: boolean }, b: { row: number; absR: boolean }): [Ref, Ref] {
  return [{ col: 0, row: a.row, absC: true, absR: a.absR }, { col: MAX_COLS - 1, row: b.row, absC: true, absR: b.absR }];
}

/** At token k: a whole-row range (1:3, $2:$2), written with no space round the colon; null when there is none. */
export function rowsAt(toks: Tok[], k: number): [Ref, Ref] | null {
  const t = toks[k];
  const colon = toks[k + 1];
  const u = toks[k + 2];
  if (!t || !colon || !u || colon.type !== 'colon' || colon.start !== t.end || u.start !== colon.end) return null;
  if ((t.type !== 'num' && t.type !== 'ident') || (u.type !== 'num' && u.type !== 'ident')) return null;
  const a = parseRowRef(t.text);
  const b = a ? parseRowRef(u.text) : null;
  return a && b ? wholeRows(a, b) : null;
}

export function refText(r: Ref): string {
  return `${r.absC ? '$' : ''}${colName(r.col)}${r.absR ? '$' : ''}${r.row + 1}`;
}

export function addressOf(col: number, row: number): string {
  return `${colName(col)}${row + 1}`;
}

// ---- Names ---------------------------------------------------------------------------------------------------------

// Names, table names and plain sheet names follow one rule, as Excel's do: a letter of any alphabet or an underscore
// first, then letters, digits, underscores and full stops ("Umsätze", "Ventes_2026", "売上"). A mark that joins a
// letter (an accent kept as a character of its own) counts with it. Cell addresses stay A-Z only (CELL above), so
// AB12 is still a cell and never a name.

/** The whole of a name: Umsätze, Sales_tax, Q1.Total. */
export const NAME_TEXT = /^[\p{L}_][\p{L}\p{M}\p{N}_.]*$/u;
/** The name a piece of text ends with (a function or a name being typed). */
export const NAME_AT_END = /([\p{L}_][\p{L}\p{M}\p{N}_.]*)$/u;
/** A sheet name that needs no quotes in a formula: a name without full stops. */
const SHEET_TEXT = /^[\p{L}_][\p{L}\p{M}\p{N}_]*$/u;
/** A name, a cell address or a function's name where the tokenizer stands; $ fixes a row or a column. */
const IDENT_AT = /[\p{L}_$][\p{L}\p{M}\p{N}_.$]*/uy;

/** True when the text has the shape of a name (whether it is free to be one is nameRuleProblem's question). */
export function isNameText(text: string): boolean {
  return NAME_TEXT.test(text);
}

/** How long the name (or address, or function name) starting at `i` is; 0 when none starts there. */
function identAt(src: string, i: number): number {
  IDENT_AT.lastIndex = i;
  return IDENT_AT.exec(src)?.[0].length ?? 0;
}

// ---- Tokens --------------------------------------------------------------------------------------------------------

/** 'struct' is a reference to part of an Excel table: Sales[Amount], Sales[[#Totals],[Amount]], [@Amount]. */
export type TokType = 'num' | 'str' | 'ident' | 'sheetq' | 'op' | 'lp' | 'rp' | 'lb' | 'rb' | 'comma' | 'colon' | 'bang' | 'err' | 'struct';

/** Where the [ ... ] that starts at `i` ends (just past its closing bracket); ' makes the next character plain. */
function closeBracket(src: string, i: number): number {
  let depth = 0;
  for (; i < src.length; i++) {
    const c = src[i];
    if (c === "'") i++;
    else if (c === '[') depth++;
    else if (c === ']' && --depth === 0) return i + 1;
  }
  throw new SyntaxProblem('A [ is not closed with a ].');
}
export interface Tok {
  type: TokType;
  text: string;
  start: number;
  end: number;
}

export class SyntaxProblem extends Error {}
/** A cell that cannot be typed in (part of a PivotTable's report): said with its own title, not as a wrong formula. */
export class CellLocked extends SyntaxProblem {}

/** Splits a formula (without its leading "=") into tokens; throws SyntaxProblem on a character it cannot place. */
export function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  let ident = 0;
  const push = (type: TokType, start: number, end: number) => out.push({ type, text: src.slice(start, end), start, end });
  while (i < src.length) {
    const c = src[i];
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r') {
      i++;
      continue;
    }
    const start = i;
    if (c === '"') {
      i++;
      let closed = false;
      while (i < src.length) {
        if (src[i] === '"') {
          if (src[i + 1] === '"') i += 2;
          else {
            i++;
            closed = true;
            break;
          }
        } else i++;
      }
      if (!closed) throw new SyntaxProblem('A quotation mark is not closed.');
      push('str', start, i);
    } else if (c === "'") {
      i++;
      while (i < src.length && !(src[i] === "'" && src[i + 1] !== "'")) i += src[i] === "'" ? 2 : 1;
      if (i >= src.length) throw new SyntaxProblem('A sheet name is not closed.');
      i++;
      push('sheetq', start, i);
    } else if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1] ?? ''))) {
      while (i < src.length && /[0-9]/.test(src[i])) i++;
      if (src[i] === '.') {
        i++;
        while (i < src.length && /[0-9]/.test(src[i])) i++;
      }
      if (/[eE]/.test(src[i] ?? '') && /[0-9+-]/.test(src[i + 1] ?? '')) {
        i += 2;
        while (i < src.length && /[0-9]/.test(src[i])) i++;
      }
      push('num', start, i);
    } else if ((ident = identAt(src, i))) {
      i += ident;
      if (src[i] === '[') {
        i = closeBracket(src, i);
        push('struct', start, i);
      } else push('ident', start, i);
    } else if (c === '[') {
      i = closeBracket(src, i);
      push('struct', start, i);
    } else if (c === '#') {
      i++;
      while (i < src.length && /[A-Za-z0-9/!?]/.test(src[i])) i++;
      push('err', start, i);
    } else if (c === '(') { i++; push('lp', start, i); }
    else if (c === ')') { i++; push('rp', start, i); }
    else if (c === '{') { i++; push('lb', start, i); }
    else if (c === '}') { i++; push('rb', start, i); }
    else if (c === ',' || c === ';') { i++; push('comma', start, i); }
    else if (c === ':') { i++; push('colon', start, i); }
    else if (c === '!') { i++; push('bang', start, i); }
    else if (c === '<' || c === '>') {
      i++;
      if (src[i] === '=' || (c === '<' && src[i] === '>')) i++;
      push('op', start, i);
    } else if ('+-*/^&=%'.includes(c)) { i++; push('op', start, i); }
    else throw new SyntaxProblem(`The character "${c}" cannot be used in a formula.`);
  }
  return out;
}

/** Which part of a table a structured reference means: some of its rows, and its columns from c0 to c1 (all when unset). */
export interface TablePart {
  table: string;
  /** '#All', '#Data', '#Headers', '#Totals'; '#This Row' is `thisRow`. */
  areas: string[];
  thisRow: boolean;
  c0?: string;
  c1?: string;
}

const AREAS = ['#all', '#data', '#headers', '#totals', '#this row'];

/** Reads "Sales[Amount]", "Sales[[#Totals],[Amount]]", "[@Amount]", "Sales[[Jan]:[Mar]]" into its parts. */
export function parseTablePart(text: string): TablePart {
  const open = text.indexOf('[');
  const table = text.slice(0, open);
  const inner = text.slice(open + 1, -1).trim();
  const plain = (s: string) => s.replace(/'(.)/g, '$1');
  const out: TablePart = { table, areas: [], thisRow: false };
  const column = (s: string) => {
    if (!out.c0) out.c0 = s;
    else out.c1 = s;
  };
  if (inner.startsWith('@')) {
    out.thisRow = true;
    const rest = inner.slice(1).trim();
    if (rest.startsWith('[')) {
      // [@[Unit price]] or [@[Jan]:[Mar]]
      for (const m of rest.matchAll(/\[((?:[^\]']|'.)*)\]/g)) column(plain(m[1]));
    } else if (rest) column(plain(rest));
    return out;
  }
  if (!inner.includes('[')) {
    if (inner.startsWith('#')) {
      const a = inner.toLowerCase();
      if (!AREAS.includes(a)) throw new SyntaxProblem(`"${inner}" is not a part of a table (use #All, #Data, #Headers, #Totals or #This Row).`);
      if (a === '#this row') out.thisRow = true;
      else out.areas.push(a);
    } else if (inner) column(plain(inner));
    return out;
  }
  for (const m of inner.matchAll(/\[((?:[^\]']|'.)*)\]/g)) {
    const item = plain(m[1]).trim();
    const a = item.toLowerCase();
    if (a.startsWith('#')) {
      if (!AREAS.includes(a)) throw new SyntaxProblem(`"${item}" is not a part of a table (use #All, #Data, #Headers, #Totals or #This Row).`);
      if (a === '#this row') out.thisRow = true;
      else out.areas.push(a);
    } else column(item);
  }
  return out;
}

export function sheetNameOf(tok: Tok): string {
  return tok.type === 'sheetq' ? tok.text.slice(1, -1).replace(/''/g, "'") : tok.text;
}

export function quoteSheet(name: string): string {
  return SHEET_TEXT.test(name) && !parseCellRef(name) ? name : `'${name.replace(/'/g, "''")}'`;
}

/**
 * Rewrites every cell reference in a formula (text after "="). `fn` gets the reference (or both ends of a range) and the
 * sheet it points at (undefined = the formula's own sheet) and returns the new reference(s), or null for #REF!. A third
 * item, when given, is the sheet the reference is written with from now on (undefined: none, the formula's own sheet).
 */
export function mapRefs(
  formula: string,
  fn: (a: Ref, b: Ref | null, sheet: string | undefined) => [Ref, Ref | null] | [Ref, Ref | null, string | undefined] | null,
): string {
  const toks = tokenize(formula);
  const edits: Array<{ start: number; end: number; text: string }> = [];
  for (let k = 0; k < toks.length; k++) {
    const t = toks[k];
    // 1:3 (whole rows) is a range from the left edge of the sheet to the right, and is written back as rows.
    const rows = t.type === 'num' || t.type === 'ident' ? rowsAt(toks, k) : null;
    if (rows) {
      let sheet: string | undefined;
      let first = k;
      if (toks[k - 1]?.type === 'bang' && (toks[k - 2]?.type === 'ident' || toks[k - 2]?.type === 'sheetq')) {
        sheet = sheetNameOf(toks[k - 2]);
        first = k - 2;
      }
      const result = fn(rows[0], rows[1], sheet);
      const named = result && result.length > 2 ? result[2] : sheet;
      const prefix = named !== undefined ? `${quoteSheet(named)}!` : '';
      const rowText = (r: Ref) => `${r.absR ? '$' : ''}${r.row + 1}`;
      edits.push({ start: toks[first].start, end: toks[k + 2].end, text: result && result[1] ? prefix + rowText(result[0]) + ':' + rowText(result[1]) : '#REF!' });
      k += 2;
      continue;
    }
    if (t.type !== 'ident') continue;
    // A:C (whole columns) is a range from the top of the sheet to the bottom, and is written back as columns.
    const wa = toks[k + 1]?.type === 'colon' && toks[k + 2]?.type === 'ident' ? parseColRef(t.text) : null;
    const wb = wa ? parseColRef(toks[k + 2].text) : null;
    if (wa && wb && toks[k + 1].start === t.end && toks[k + 2].start === toks[k + 1].end) {
      let sheet: string | undefined;
      let first = k;
      if (toks[k - 1]?.type === 'bang' && (toks[k - 2]?.type === 'ident' || toks[k - 2]?.type === 'sheetq')) {
        sheet = sheetNameOf(toks[k - 2]);
        first = k - 2;
      }
      const [ra, rb] = wholeColumns(wa, wb);
      const result = fn(ra, rb, sheet);
      const named = result && result.length > 2 ? result[2] : sheet;
      const prefix = named !== undefined ? `${quoteSheet(named)}!` : '';
      const colText = (r: Ref) => `${r.absC ? '$' : ''}${colName(r.col)}`;
      edits.push({ start: toks[first].start, end: toks[k + 2].end, text: result && result[1] ? prefix + colText(result[0]) + ':' + colText(result[1]) : '#REF!' });
      k += 2;
      continue;
    }
    const a = parseCellRef(t.text);
    if (!a || toks[k + 1]?.type === 'lp') continue;
    let sheet: string | undefined;
    let first = k;
    if (toks[k - 1]?.type === 'bang' && (toks[k - 2]?.type === 'ident' || toks[k - 2]?.type === 'sheetq')) {
      sheet = sheetNameOf(toks[k - 2]);
      first = k - 2;
    }
    let b: Ref | null = null;
    let last = k;
    if (toks[k + 1]?.type === 'colon' && toks[k + 2]?.type === 'ident') {
      const second = parseCellRef(toks[k + 2].text);
      if (second) {
        b = second;
        last = k + 2;
      }
    }
    const result = fn(a, b, sheet);
    const named = result && result.length > 2 ? result[2] : sheet;
    const prefix = named !== undefined ? `${quoteSheet(named)}!` : '';
    let text: string;
    if (!result) text = "#REF!";
    else text = prefix + refText(result[0]) + (result[1] ? `:${refText(result[1])}` : '');
    edits.push({ start: toks[first].start, end: toks[last].end, text });
    k = last;
  }
  let out = formula;
  for (const e of edits.reverse()) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  return out;
}

/** The formula as it would read if copied `dc` columns and `dr` rows away. Absolute ($) parts stay put. */
export function shiftFormula(formula: string, dc: number, dr: number): string {
  return mapRefs(formula, (a, b) => {
    const move = (r: Ref): Ref | null => {
      const col = r.absC ? r.col : r.col + dc;
      const row = r.absR ? r.row : r.row + dr;
      return col < 0 || col >= MAX_COLS || row < 0 || row >= MAX_ROWS ? null : { ...r, col, row };
    };
    const na = move(a);
    const nb = b ? move(b) : null;
    if (!na || (b && !nb)) return null;
    return [na, nb];
  });
}

/** Rewrites the sheet name in every "Old!A1" so a renamed sheet keeps working. */
export function renameSheetInFormula(formula: string, from: string, to: string): string {
  const toks = tokenize(formula);
  let out = formula;
  for (let k = toks.length - 2; k >= 0; k--) {
    const t = toks[k];
    if ((t.type === 'ident' || t.type === 'sheetq') && toks[k + 1].type === 'bang' && sheetNameOf(t).toLowerCase() === from.toLowerCase()) {
      out = out.slice(0, t.start) + quoteSheet(to) + out.slice(t.end);
    }
  }
  return out;
}
