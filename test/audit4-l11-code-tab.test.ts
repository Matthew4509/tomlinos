// L11 (NOT4-P1-4, earlier NOT3-P1-10): in Light Code, Tab pressed in the middle of a line indented the whole line
// (CodeMirror's indentWithTab), so lining up a comment moved the code in front of it. Tab now puts the indent at the
// caret (spaces to the next stop, or a tab where the indent is a tab), and replaces a selection within one line.
// A selection over more than one line is still indented line by line, and Shift+Tab still takes indent away.
// The real CodeMirror bundle runs the key's command on a state, with no page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { codeTabKey } from '../src/apps/notepadpro/tabkey.ts';

const cm = await import(new URL('../public/vendor/codemirror.js', import.meta.url).href);
const key = codeTabKey(cm);

/** Runs Tab (or Shift+Tab) on `doc` with the selection from `anchor` to `head`: the text and selection after it. */
function press(doc: string, anchor: number, head = anchor, opts: { shift?: boolean; unit?: string; ranges?: [number, number][] } = {}) {
  // Several carets, as the window's editor allows them (drawSelection).
  const extensions = [cm.EditorState.allowMultipleSelections.of(true), ...(opts.unit ? [cm.indentUnit.of(opts.unit)] : [])];
  const selection = opts.ranges ? cm.EditorSelection.create(opts.ranges.map(([a, b]) => cm.EditorSelection.range(a, b))) : cm.EditorSelection.single(anchor, head);
  let state = cm.EditorState.create({ doc, selection, extensions });
  const ran = (opts.shift ? key.shift : key.run)({ state, dispatch: (tr: { state: unknown }) => (state = tr.state) });
  return { ran, text: state.doc.toString(), head: state.selection.main.head, from: state.selection.main.from };
}

test('L11 NOT4-P1-4: Tab in the middle of a line puts the indent at the caret, not at the line\'s start', () => {
  const doc = 'let a = 1; // one';
  const at = doc.indexOf(' //');
  const r = press(doc, at);
  assert.equal(r.ran, true);
  // Column 10, the indent unit is two spaces: two spaces take it to column 12.
  assert.equal(r.text, 'let a = 1;   // one');
  assert.equal(r.head, at + 2, 'the caret is after the indent put in');
  assert.ok(r.text.startsWith('let a'), 'the line was indented at its start');
});

test('L11 NOT4-P1-4: the spaces go to the next indent stop (a caret at column 3 gets one space with a unit of four)', () => {
  const r = press('abc', 3, 3, { unit: '    ' });
  assert.equal(r.text, 'abc ');
  const t = press('abcd', 4, 4, { unit: '    ' });
  assert.equal(t.text, 'abcd    ');
});

test('L11 NOT4-P1-4: with a tab as the indent, Tab mid-line types a tab at the caret', () => {
  const r = press('a = 1;x', 6, 6, { unit: '\t' });
  assert.equal(r.text, 'a = 1;\tx');
});

test('L11 NOT4-P1-4: a selection within one line is replaced by the indent (as Notepad++ does), the line is not indented', () => {
  const doc = 'foo bar baz';
  const r = press(doc, 4, 7);
  assert.equal(r.text, 'foo    baz');
  assert.equal(r.head, 6);
});

test('L11 NOT4-P1-4: a selection over more than one line still indents every line it covers, and keeps them chosen', () => {
  const doc = 'one\ntwo\nthree';
  const r = press(doc, 1, 6);
  assert.equal(r.text, '  one\n  two\nthree');
});

test('L11 NOT4-P1-4: each caret of several gets its own indent', () => {
  const r = press('ab\ncd', 0, 0, { ranges: [[1, 1], [4, 4]] });
  // Both carets are at column 1: one space each takes them to column 2.
  assert.equal(r.text, 'a b\nc d');
});

test('L11 NOT4-P1-4: Shift+Tab still takes the line\'s indent away, wherever the caret is', () => {
  const r = press('    x = 1', 7, 7, { shift: true });
  assert.equal(r.text, '  x = 1');
});

test('L11 NOT4-P1-4: a read-only text is left alone', () => {
  let state = cm.EditorState.create({ doc: 'ab', selection: cm.EditorSelection.single(1), extensions: [cm.EditorState.readOnly.of(true)] });
  const ran = key.run({ state, dispatch: (tr: { state: unknown }) => (state = tr.state) });
  assert.equal(ran, false);
  assert.equal(state.doc.toString(), 'ab');
});
