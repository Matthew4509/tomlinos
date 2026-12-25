// W3-P2-2: in a list of rows picked the way a file list does (the Recycle Bin's), the list tells a screen reader which
// row the keyboard is on (aria-activedescendant), and Ctrl with Up or Down only moves that row, as in a file list, while
// Ctrl+Space adds it to the picks or takes it away. The other rules (plain, Shift and Ctrl picks) stay as they were.
// Run: node --test test/w3-p2-2-bin-current-row.test.ts
import { standInDocument, StandInElement } from './dom-stand-in.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { selectableList } from '../src/shell/selectable.ts';

const proto = StandInElement.prototype as unknown as Record<string, unknown>;
proto.scrollIntoView ??= () => {};
const page = globalThis as Record<string, unknown>;
page.Element ??= StandInElement;

function key(list: StandInElement, name: string, mods: { ctrlKey?: boolean; shiftKey?: boolean } = {}) {
  list.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: name, ctrlKey: false, metaKey: false, shiftKey: false, ...mods }));
}

function rig() {
  const keys = ['a', 'b', 'c'];
  const list = standInDocument.createElement('div');
  const rows = new Map<string, StandInElement>();
  for (const k of keys) {
    const row = standInDocument.createElement('div');
    row.setAttribute('data-slot', k);
    rows.set(k, row);
    list.append(row);
  }
  const picking = selectableList(list as unknown as HTMLElement, {
    signal: new AbortController().signal,
    keys: () => keys,
    keyOf: target => (target as StandInElement | null)?.dataset?.slot ?? null,
    rowOf: k => (rows.get(k) ?? null) as unknown as HTMLElement | null,
    paint: () => {},
  });
  const current = () => {
    const id = list.getAttribute('aria-activedescendant');
    return [...rows].find(([, row]) => id && row.getAttribute('id') === id)?.[0] ?? null;
  };
  return { list, picking, current, picked: () => [...picking.picks.selected].sort() };
}

test('W3-P2-2: the list names the keyboard\'s row, and Ctrl with Up or Down moves it without changing the picks', () => {
  const { list, picked, current } = rig();
  key(list, 'ArrowDown');
  assert.deepEqual(picked(), ['a']);
  assert.equal(current(), 'a', 'aria-activedescendant names the row the keyboard is on');
  key(list, 'ArrowDown', { ctrlKey: true });
  assert.deepEqual(picked(), ['a'], 'Ctrl+Down only moves');
  assert.equal(current(), 'b');
  key(list, ' ', { ctrlKey: true });
  assert.deepEqual(picked(), ['a', 'b'], 'Ctrl+Space adds the row');
  key(list, ' ', { ctrlKey: true });
  assert.deepEqual(picked(), ['a'], 'and takes it away again');
  key(list, 'ArrowDown', { ctrlKey: true });
  key(list, ' ', { ctrlKey: true });
  assert.deepEqual(picked(), ['a', 'c']);
  key(list, 'ArrowUp', { shiftKey: true });
  assert.deepEqual(picked(), ['b', 'c'], 'Shift still makes a run from the anchor');
  assert.equal(current(), 'b');
  key(list, 'ArrowDown');
  assert.deepEqual(picked(), ['c'], 'a plain Down is still a plain pick');
});
