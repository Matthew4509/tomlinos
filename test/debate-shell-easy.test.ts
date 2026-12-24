// Small desktop faults found in the code review (T-shell-3, 5 and 11): Show desktop twice, Left arrow out of a
// submenu, and the file picker's thumbnails. The windows and menus are built on a stand-in page (test/dom-stand-in.ts).
// Run: node --test test/debate-shell-easy.test.ts
import { standInDocument } from './dom-stand-in.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WindowManager } from '../src/shell/windows.ts';

function desktop(): WindowManager {
  const host = standInDocument.createElement('div');
  standInDocument.body.append(host);
  return new WindowManager(host as unknown as HTMLElement, {
    savePrefs: () => {},
    savedPrefs: () => undefined,
    menu: () => {},
    confirmClose: async () => 'discard',
  });
}
const open = (wm: WindowManager, name: string) => wm.create({ key: name, appId: name, title: name, icon: 'text', size: [400, 300] });

test('T-shell-3: Show desktop twice brings back the window that was in front, not the newest one', () => {
  const wm = desktop();
  const a = open(wm, 'A');
  const b = open(wm, 'B');
  const c = open(wm, 'C');
  wm.focus(a);
  assert.equal(wm.front(), a);
  wm.showDesktop();
  assert.equal(wm.front(), undefined, 'every window is out of the way');
  wm.showDesktop();
  assert.equal(wm.front()?.title, 'A', 'the window in front before is in front again');
  // The others keep their places behind it.
  assert.deepEqual(wm.stack().map(w => w.title), ['B', 'C', 'A']);
  assert.ok([a, b, c].every(w => w.state === 'normal'));
});

// ---- T-shell-5: Left arrow out of a submenu ----------------------------------------------------------------------------
const { MenuLayer } = await import('../src/shell/menu.ts');

function press(key: string): void {
  const event = new Event('keydown', { cancelable: true });
  Object.defineProperty(event, 'key', { value: key });
  // The key goes to the focused row and climbs to its menu, which answers it.
  (standInDocument.activeElement!.parent ?? standInDocument.activeElement)!.dispatchEvent(event);
}
const focused = () => standInDocument.activeElement?.textContent ?? '';

function menuWithSubmenu() {
  const host = standInDocument.createElement('div');
  standInDocument.body.append(host);
  const menus = new MenuLayer(host as unknown as HTMLElement);
  menus.show([
    { label: 'Open', action: () => {} },
    { label: 'Sort by', submenu: [{ label: 'Name', action: () => {} }, { label: 'Date', action: () => {} }] },
    { label: 'Refresh', action: () => {} },
    { label: 'Properties', action: () => {} },
  ], 10, 10, { fromKeyboard: true });
  return menus;
}

test('T-shell-5: Left out of a submenu goes back to the row it came from, so Down goes on to the next row', () => {
  const menus = menuWithSubmenu();
  assert.equal(focused(), 'Open');
  press('ArrowDown');
  assert.equal(focused(), 'Sort by▸');
  press('ArrowRight');
  assert.equal(focused(), 'Name', 'the submenu opens on its first row');
  press('ArrowLeft');
  assert.equal(focused(), 'Sort by▸', 'back on the row the submenu came from');
  press('ArrowDown');
  assert.equal(focused(), 'Refresh', 'Down goes on from there, not from the top');
  menus.close(false);
});

test('T-shell-5: the same when the submenu was opened by the mouse and the pointer has moved into it', () => {
  const menus = menuWithSubmenu();
  const rows = (standInDocument.activeElement!.parent!).children.filter(r => r.classList.contains('menu-item'));
  rows[1].dispatchEvent(new Event('pointerenter'));
  const sub = standInDocument.activeElement!.parent!.parent!.children.at(-1)!;
  sub.children[1].dispatchEvent(new Event('pointerenter'));
  assert.equal(focused(), 'Date');
  press('ArrowLeft');
  assert.equal(focused(), 'Sort by▸');
  assert.equal(sub.isConnected, false, 'the submenu is closed');
  press('ArrowDown');
  assert.equal(focused(), 'Refresh');
  menus.close(false);
});
