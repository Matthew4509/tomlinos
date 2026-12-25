// Light Code's Tab key. CodeMirror's own (indentWithTab) indents the whole line wherever the caret is, so lining up a
// comment in the middle of a line moved the code in front of it. Here Tab puts the indent at the caret instead: spaces
// to the next indent stop (or a tab, where the indent is a tab), in place of a selection within one line. A selection
// over more than one line is indented line by line, as before, and Shift+Tab takes a line's indent away.
import type { EditorState, Transaction } from './codemirror-types.ts';
import type { Bundle } from './languages.ts';

type Target = { state: EditorState; dispatch: (tr: Transaction) => void };

/** How many columns `text` takes, with a tab going on to the next multiple of `tabSize`. */
function columns(text: string, tabSize: number): number {
  let n = 0;
  for (const ch of text) n = ch === '\t' ? n + tabSize - (n % tabSize) : n + 1;
  return n;
}

/** The key binding for Tab and Shift+Tab, made from the CodeMirror bundle. */
export function codeTabKey(cm: Bundle): { key: string; run: (t: Target) => boolean; shift: (t: Target) => boolean } {
  const indentMore = cm.indentWithTab.run as (t: Target) => boolean;
  const indentLess = cm.indentWithTab.shift as (t: Target) => boolean;
  return {
    key: 'Tab',
    run: target => {
      const { state } = target;
      if (state.readOnly) return false;
      const doc = state.doc;
      if (state.selection.ranges.some(r => doc.lineAt(r.from).number !== doc.lineAt(r.to).number)) return indentMore(target);
      const unit = state.facet(cm.indentUnit);
      const width = Math.max(1, columns(unit, state.tabSize));
      target.dispatch(state.update(state.changeByRange(range => {
        const line = doc.lineAt(range.from);
        const insert = unit.includes('\t') ? '\t' : ' '.repeat(width - (columns(line.text.slice(0, range.from - line.from), state.tabSize) % width));
        return { changes: { from: range.from, to: range.to, insert }, range: cm.EditorSelection.cursor(range.from + insert.length) };
      }), { scrollIntoView: true, userEvent: 'input' }));
      return true;
    },
    shift: indentLess,
  };
}
