// Small desktop faults found in the code review (T-shell-3, 5, 6 and 11, T-system-apps-2 and 6): Show desktop twice,
// Left arrow out of a submenu, a submenu flipped to the left, the file picker's thumbnails, Account's listeners and the
// Panel's clock. The windows and menus are built on a stand-in page (test/dom-stand-in.ts).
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

// ---- T-shell-6: a submenu with no room on the right ----------------------------------------------------------------

test('T-shell-6: a submenu with no room on the right opens against its parent\'s left edge, whatever the parent\'s width', () => {
  const menus = menuWithSubmenu();
  const rows = (standInDocument.activeElement!.parent!).children.filter(r => r.classList.contains('menu-item'));
  // A wide parent menu (450 px) near the right edge of a 1280 px page; the stand-in submenu is 100 px wide.
  rows[1].getBoundingClientRect = () => ({ left: 800, top: 40, right: 1250, bottom: 60, width: 450, height: 20, x: 800, y: 40, toJSON() {} }) as DOMRect;
  rows[1].dispatchEvent(new Event('pointerenter'));
  const sub = rows[1].parent!.parent!.children.at(-1)!;
  assert.equal(sub.style.props.get('left'), '702px', 'just left of the parent, not over it');
  menus.close(false);
});

// ---- T-shell-11: the file picker's thumbnails and preview ------------------------------------------------------------
const { thumbOf } = await import('../src/shell/filepicker.ts');
const { pictureTooBig } = await import('../src/core/imagesize.ts');

/** The first bytes of a PNG that says it is width x height pixels: all the size check reads. */
function pngHeader(width: number, height: number): Uint8Array {
  const b = new Uint8Array(33);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(b.buffer).setUint32(16, width);
  new DataView(b.buffer).setUint32(20, height);
  return b;
}

test('T-shell-11: a small file that declares a huge picture is not handed to the browser to decode for a thumbnail', () => {
  const huge = pngHeader(60_000, 60_000);
  const thumb = thumbOf(huge, 'image/png');
  assert.ok(!('url' in thumb), 'no address is made for the picture, so no <img> decodes it');
  assert.equal('tooBig' in thumb && thumb.tooBig, pictureTooBig(huge), 'the usual words say why');
});

test('T-shell-11 (holds): an ordinary picture still gets its thumbnail', () => {
  const thumb = thumbOf(pngHeader(640, 480), 'image/png');
  assert.ok('url' in thumb && thumb.url.startsWith('blob:'));
  URL.revokeObjectURL((thumb as { url: string }).url);
});

// ---- T-system-apps-2 and 6: Account's redraws and the Panel's clock --------------------------------------------------
const { readFileSync } = await import('node:fs');
const source = (name: string) => readFileSync(new URL(`../src/apps/${name}`, import.meta.url), 'utf8');

test('T-system-apps-2: Account ties its drawings to the window once, not once for every redraw', () => {
  const src = source('account.ts');
  const draw = src.slice(src.indexOf('  draw(): void {'), src.indexOf('const root = this.app.root;', src.indexOf('  draw(): void {')));
  assert.doesNotMatch(draw, /addEventListener\('abort'/, 'each redraw added another listener to the window\'s signal');
  assert.match(src.slice(src.indexOf('constructor(app: AppHandle'), src.indexOf('startEncrypting(): void')), /app\.signal\.addEventListener\('abort', \(\) => this\.drawn\?\.abort\(\), \{ once: true \}\)/);
});

test('T-system-apps-6: the Panel\'s clock moves on the minute and rests while the page is hidden', () => {
  const src = source('panel.ts');
  assert.doesNotMatch(src, /setInterval\(/, 'no tick every 15 seconds for ever');
  assert.match(src, /60_000 - \(Date\.now\(\) % 60_000\)/, 'the next tick is at the next minute');
  assert.match(src, /document\.hidden\) return;/);
  assert.match(src, /'visibilitychange', \(\) => \{ if \(!document\.hidden\) step\(\); \}/);
});
