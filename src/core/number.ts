// What a typed number is. One reader, with the rules each place uses written out as options, because the right rule
// depends on the place: the Calculator shows thousands groups ("1,234.5"), so "1,5" is not a number there; CAD Draft's
// size boxes have no thousands, so "12,5" is twelve and a half; a CSV split at semicolons (Excel in much of Europe)
// writes "1.234,5". The rules of each place are the named sets below.

export interface NumberRules {
  /** The decimal mark (a point unless said). */
  decimal?: '.' | ',';
  /** A thousands mark allowed in the whole part, in groups of three: "1,234" with ',', "1.234" with '.'. */
  groups?: ',' | '.';
  /** e-notation ("1e3"): 'no' (unless said), 'yes', or 'ungrouped' (only in a number written without thousands groups). */
  exponent?: 'no' | 'yes' | 'ungrouped';
  /** The decimal mark must be there: "12" is not a decimal-comma number (it is read some other way). */
  needsMark?: boolean;
  /** ".5" and "5." are numbers: the figures before or after the mark may be left out (never both). */
  bare?: boolean;
}

/** The Calculator: a point, commas only as thousands groups, e-notation only without them; ".5" and "5." are numbers. */
export const CALCULATOR_NUMBER: NumberRules = { decimal: '.', groups: ',', exponent: 'ungrouped', bare: true };
/** A spreadsheet cell as typed: a point, commas as thousands groups, e-notation; ".5" and "5." are numbers. */
export const CELL_NUMBER: NumberRules = { decimal: '.', groups: ',', exponent: 'yes', bare: true };
/** CAD Draft's decimal comma (12,5 or -0,75): figures either side of one comma, nothing else. */
export const CAD_DECIMAL_COMMA: NumberRules = { decimal: ',', needsMark: true };
/** A semicolon CSV's decimal comma (1,5 or 1.234,5): points only as thousands groups, figures either side of the comma. */
export const CSV_DECIMAL_COMMA: NumberRules = { decimal: ',', groups: '.', needsMark: true };

const pattern = new Map<string, RegExp>();

/**
 * The typed number as JavaScript writes one (an optional sign as typed, the figures with no thousands marks, a point,
 * the figures after it, the exponent), or null when the text is not a number by these rules. Spaces round it are
 * ignored. Number() of the result is the value; it is not checked for size, so 1e400 comes back as written.
 */
export function plainNumber(text: string, rules: NumberRules = {}): string | null {
  const mark = rules.decimal ?? '.';
  const groups = rules.groups && rules.groups !== mark ? rules.groups : undefined;
  const key = `${mark}${groups ?? ''}`;
  let re = pattern.get(key);
  if (!re) {
    const esc = (c: string) => (c === '.' ? '\\.' : c);
    const whole = groups ? `\\d{1,3}(?:${esc(groups)}\\d{3})+|\\d+` : '\\d+';
    re = new RegExp(`^([+-]?)(${whole})?(?:(${esc(mark)})(\\d*))?(?:[eE]([+-]?\\d+))?$`);
    pattern.set(key, re);
  }
  const m = re.exec(text.trim());
  if (!m) return null;
  const [, sign, whole = '', hasMark, fraction = '', exponent] = m;
  if (!whole && !fraction) return null;
  if (!rules.bare && (!whole || (hasMark && !fraction))) return null;
  if (rules.needsMark && !hasMark) return null;
  const grouped = !!groups && whole.includes(groups);
  if (exponent !== undefined && (!rules.exponent || rules.exponent === 'no' || (rules.exponent === 'ungrouped' && grouped))) return null;
  return `${sign}${grouped ? whole.split(groups!).join('') : whole}${hasMark ? `.${fraction}` : ''}${exponent !== undefined ? `e${exponent}` : ''}`;
}

/** The typed number's value by these rules, or null when it is not one or is too big for a number. */
export function readNumber(text: string, rules: NumberRules = {}): number | null {
  const plain = plainNumber(text, rules);
  if (plain === null) return null;
  const n = Number(plain);
  return Number.isFinite(n) ? n : null;
}
