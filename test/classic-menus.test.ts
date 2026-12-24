// The shared menu item converter (apps/classic-menus.ts): a right-click menu's items become menu bar items with nothing
// dropped, the pencil that changes an item (edit) included, at every level.
//   node --test test/classic-menus.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fromMenuItems } from '../src/apps/classic-menus.ts';

test('fromMenuItems keeps an item\'s pencil (edit), in a submenu too', () => {
  const changed: string[] = [];
  const edit = { label: 'Change Plywood', action: () => changed.push('plywood') };
  const [top, , sub] = fromMenuItems([
    { label: 'Plywood', action: () => {}, edit },
    { separator: true },
    { label: 'Sheets', submenu: [{ label: 'MDF', edit: { label: 'Change MDF', action: () => changed.push('mdf') } }] },
  ]);
  assert.equal(top.edit?.label, 'Change Plywood');
  top.edit!.action();
  const inner = (sub.submenu as ReturnType<typeof fromMenuItems>)[0];
  assert.equal(inner.edit?.label, 'Change MDF');
  inner.edit!.action();
  assert.deepEqual(changed, ['plywood', 'mdf']);
});

test('fromMenuItems keeps the rest as before', () => {
  const [a, sep] = fromMenuItems([{ label: 'Delete', hint: 'Del', disabled: true, checked: false, danger: true, action: () => {} }, { separator: true }]);
  assert.equal(a.label, 'Delete');
  assert.equal(a.shortcut, 'Del');
  assert.equal(a.enabled!(), false);
  assert.equal(a.checked!(), false);
  assert.equal(a.danger, true);
  assert.equal(a.edit, undefined);
  assert.deepEqual(sep, { separator: true });
});
