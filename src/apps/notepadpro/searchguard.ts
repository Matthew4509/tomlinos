// Keeps the Find/Replace panel (Ctrl+F, Ctrl+H) from freezing the page on a pattern that backtracks for ever. CodeMirror
// runs a pattern in the page as soon as it is set (to colour the matches) and on F3, Enter or Replace. So a pattern
// query is held back, unusable, until a worker has run it over the text within a time limit; only then is it let
// through. Typing in the text holds it again, as new text can make a pattern slow. A held query has the panel's own
// fields (so the panel keeps what was typed in it) but counts as not valid, so CodeMirror never runs it.
import type { EditorState, Extension, SearchQuery, Text, TransactionSpec } from './codemirror-types.ts';
import type { Bundle } from './languages.ts';

type Query = SearchQuery;
type Doc = Text;

/** How CodeMirror runs a pattern query: its flags, and line by line unless the pattern can reach past a line end. */
export function probeOf(q: Query): { source: string; flags: string; lines: boolean } {
  const source = q.search;
  return { source, flags: 'gmu' + (q.caseSensitive ? '' : 'i'), lines: !/\\[sWDnr]|\n|\r|\[\^/.test(source) };
}

/** Does CodeMirror run this query as a pattern? */
export const isPattern = (q: Query | null | undefined): q is Query => !!q && q.regexp && q.valid;

const keyOf = (q: Query) => `${q.caseSensitive ? 1 : 0}${q.search}`;

export interface SearchGuard {
  extension: Extension;
  /** Lets `q` through for `doc` (after the worker ran it in time): call with the view's dispatch. */
  approve(dispatch: (spec: TransactionSpec) => void, q: Query, doc: Doc): void;
  /** The query last asked for (held or not). */
  wanted(state: EditorState): Query | null;
}

/**
 * `check(q, doc)` is told about each held query, to run it in a worker and approve it when it ends in time; `cleared()`
 * when a query that is not a pattern is set (so a note about a slow pattern can go).
 */
export function searchGuard(cm: Bundle, check: (q: Query, doc: Doc) => void, cleared: () => void = () => {}): SearchGuard {
  const approveEffect = cm.StateEffect.define();
  const held = new WeakSet<object>();
  let passed: { key: string; doc: Doc } | null = null;
  const wanted = cm.StateField.define<Query | null>({
    create: () => null,
    update(value, tr) {
      for (const e of tr.effects) if (e.is(cm.setSearchQuery) && !held.has(e.value)) value = e.value;
      return value;
    },
  });
  const hold = (q: Query): Query => {
    const copy: Query = Object.assign(Object.create(Object.getPrototypeOf(q)), q, { valid: false });
    held.add(copy);
    return copy;
  };
  const filter = cm.EditorState.transactionFilter.of(tr => {
    if (tr.effects.some(e => e.is(approveEffect))) return tr;
    let q: Query | null | undefined = null;
    for (const e of tr.effects) if (e.is(cm.setSearchQuery) && !held.has(e.value)) q = e.value;
    if (!q && tr.docChanged) q = tr.startState.field(wanted, false);
    else if (q && !isPattern(q)) cleared();
    if (!isPattern(q)) return tr;
    if (passed && passed.key === keyOf(q) && passed.doc === tr.newDoc) return tr;
    check(q, tr.newDoc);
    return [tr, { effects: cm.setSearchQuery.of(hold(q)) }];
  });
  return {
    extension: [wanted, filter],
    approve(dispatch, q, doc) {
      passed = { key: keyOf(q), doc };
      dispatch({ effects: [cm.setSearchQuery.of(q), approveEffect.of(null)] });
    },
    wanted: state => state.field(wanted, false) ?? null,
  };
}
