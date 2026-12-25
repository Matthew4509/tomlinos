// The menu bar's shared parts: a menu item carries its own picture (drawn by the menu layer, not painted on later by
// matching label text), a toolbar's » menu shows the pictures of the buttons in it whichever toolbar it is, and the
// bar itself puts the » that scrolls sideways-scrolling toolbar rows on. Built on the stand-in page (test/dom-stand-in.ts).
// Run: node --test test/p3-g3-g-shell.test.ts
import { standInDocument, StandInElement } from './dom-stand-in.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const page = globalThis as Record<string, unknown>;
page.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
page.requestAnimationFrame ??= (fn: () => void) => setTimeout(fn, 0);
page.getComputedStyle ??= () => ({});
for (const name of ['Node', 'Element', 'HTMLElement']) page[name] ??= StandInElement;
for (const name of ['HTMLInputElement', 'HTMLTextAreaElement']) page[name] ??= class {};

const { MenuLayer } = await import('../src/shell/menu.ts');
const { overflowItems, spillPast, toolBand } = await import('../src/shell/toolband.ts');
const { classicBar } = await import('../src/shell/menubar.ts');
type MenuItem = import('../src/shell/menu.ts').MenuItem;

const host = () => {
  const el = standInDocument.createElement('div');
  standInDocument.body.append(el);
  return el;
};
const rows = (root: StandInElement) => root.querySelectorAll('.menu-item');

test('a menu item draws its own picture; one with the same label and no picture gets none; a tick wins', () => {
  const root = host();
  const menus = new MenuLayer(root as unknown as HTMLElement);
  menus.show([
    { label: 'Save', icon: 'save', action: () => {} },
    { label: 'Save', action: () => {} },
    { label: 'Print', icon: 'print', checked: true, action: () => {} },
  ], 10, 10);
  const [pictured, plain, ticked] = rows(root);
  assert.ok(pictured.querySelector('.menu-check')!.querySelector('svg'), 'the picture is in the tick column');
  assert.ok(pictured.classList.contains('cbar-has-icon'));
  assert.equal(plain.querySelector('.menu-check')!.querySelector('svg'), null, 'no picture borrowed by label');
  assert.ok(!plain.classList.contains('cbar-has-icon'));
  assert.equal(ticked.querySelector('.menu-check')!.textContent, '✓');
  assert.equal(ticked.querySelector('svg'), null);
  menus.close(false);
});

test('the » menu of any toolbar band lists the spilled buttons with their pictures, separators only between them', () => {
  const ran: string[] = [];
  const entries = [
    { label: 'Cut', icon: 'cut' as const, action: () => ran.push('cut') },
    '|' as const,
    { label: 'Copy', icon: 'copy' as const, shortcut: 'Ctrl+C', action: () => ran.push('copy') },
    '|' as const,
  ];
  const items = entries.map(entry => ({ entry, el: standInDocument.createElement(entry === '|' ? 'span' : 'button') as unknown as HTMLElement }));
  const menu = overflowItems(items, [3, 2, 1], a => a);
  assert.deepEqual(menu.map(m => (m.separator ? '|' : `${m.label}:${m.icon}:${m.hint ?? ''}`)), ['Copy:copy:Ctrl+C']);
  const all = overflowItems(items, [0, 1, 2], a => a);
  assert.deepEqual(all.map(m => (m.separator ? '|' : m.icon)), ['cut', '|', 'copy']);

  // The band's own » button shows them through the menu layer.
  const shown: MenuItem[][] = [];
  const layer = { show: (list: MenuItem[]) => shown.push(list), isOpen: false } as unknown as import('../src/shell/menu.ts').MenuLayer;
  const el = standInDocument.createElement('div') as unknown as HTMLElement;
  const more = standInDocument.createElement('button') as unknown as HTMLButtonElement;
  for (const t of items) el.append(t.el);
  el.append(more);
  const band = toolBand(el, items, more, { signal: new AbortController().signal, layer, wrap: a => a, home: () => null, leave: () => {}, anchor: () => el });
  for (const t of items) t.el.hidden = false;
  more.hidden = false;
  band.spill.add(2);
  more.click();
  assert.equal(shown.length, 1);
  assert.deepEqual(shown[0].map(m => m.icon), ['copy']);
  shown[0][0].action!();
  assert.deepEqual(ran, ['copy']);
});

test('spilling: the first n wanted are shown, the rest go to », which shows only for a button', () => {
  const els = [0, 1, 2, 3].map(() => {
    const e = standInDocument.createElement('button') as unknown as HTMLElement;
    e.hidden = false;
    return e;
  });
  const more = standInDocument.createElement('button') as unknown as HTMLElement;
  more.hidden = true;
  const spill = new Set<number>();
  const isSep = (i: number) => i === 3;
  spillPast(els, i => i !== 1, 3, spill, more, isSep);
  assert.deepEqual(els.map(e => e.hidden), [false, true, false, true]);
  assert.deepEqual([...spill], [3]);
  assert.equal(more.hidden, true, 'only a separator spilled: no »');
  spillPast(els, () => true, 1, spill, more, isSep);
  assert.deepEqual([...spill], [1, 2, 3]);
  assert.equal(more.hidden, false);
  spillPast(els, () => true, Infinity, spill, more, isSep);
  assert.deepEqual(els.map(e => e.hidden), [false, false, false, false]);
  assert.equal(more.hidden, true);
});

test('a bar with named toolbars has the » that scrolls its rows on; a bar with one row of buttons has none', () => {
  const stop = new AbortController();
  const scope = host() as unknown as HTMLElement;
  const layer = new MenuLayer(host() as unknown as HTMLElement);
  const docked = classicBar({ menus: [{ label: 'File', items: [] }], toolbars: [{ id: 'main', name: 'Main', tools: [{ label: 'Save', icon: 'save', action: () => {} }] }] }, { layer, signal: stop.signal, scope });
  const onward = (docked.el as unknown as StandInElement).querySelector('.cbar-strip-more');
  assert.ok(onward, 'the bar makes it');
  assert.equal(onward!.getAttribute('aria-label'), 'More toolbar buttons');
  const single = classicBar({ menus: [{ label: 'File', items: [] }], tools: [{ label: 'Save', icon: 'save', action: () => {} }] }, { layer, signal: stop.signal, scope });
  assert.equal((single.el as unknown as StandInElement).querySelector('.cbar-strip-more'), null);
  stop.abort();
});
