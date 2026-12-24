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
