// Code review T-shell-7: the folder view (the desktop and File Explorer) kept the selection, the focused item and the
// rename box under each file's id, and every save gives a file a new id. A save from another window then dropped the
// file from the selection, moved the focus to the first item, and took an open rename box out of the page while the
// person was typing (in a browser that is a blur, which renamed the file to the half-typed name). They are now kept
// under the name, as the desktop's icon places already were. Built on a stand-in page (test/dom-stand-in.ts).
// Run: node --test test/review-foldview-keys.test.ts
import { standInDocument, StandInElement, StandInText } from './dom-stand-in.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Bus } from '../src/core/bus.ts';
import { FileSystem } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';

// What the folder view asks of the page beyond the shared stand-in, kept here so the shared one is not changed.
type Node = StandInElement | StandInText;
const proto = StandInElement.prototype as unknown as Record<string, unknown>;
const page = globalThis as Record<string, unknown>;
page.Element ??= StandInElement;
page.HTMLElement ??= StandInElement;
page.HTMLInputElement ??= class {};
proto.insertBefore ??= function (this: StandInElement, kid: Node, before: Node | null) {
  kid.remove();
  kid.parent = this;
  const at = before ? this.kids.indexOf(before) : -1;
  if (at < 0) this.kids.push(kid);
  else this.kids.splice(at, 0, kid);
  return kid;
};
proto.replaceWith ??= function (this: StandInElement, other: Node) {
  const parent = this.parent!;
  (parent as unknown as { insertBefore(k: Node, b: Node): void }).insertBefore(other, this);
  this.remove();
};
proto.closest ??= function (this: StandInElement, selector: string) {
  for (let at: StandInElement | null = this; at; at = at.parent) if (at.matches(selector)) return at;
  return null;
};
proto.setSelectionRange ??= () => {};
proto.scrollIntoView ??= () => {};
Object.defineProperty(StandInElement.prototype, 'childNodes', { configurable: true, get(this: StandInElement) { return this.kids; } });

const { createFolderView } = await import('../src/shell/foldview.ts');

async function explorer() {
  const fs = new FileSystem(new MemoryStore());
  await fs.ensureFolder('/Documents');
  await fs.writeText('/Documents/a.txt', 'a');
  await fs.writeText('/Documents/b.txt', 'b');
  const renamed: string[] = [];
  const shell = {
    fs,
    session: { viewFor: () => ({ view: 'icons', sort: 'name', desc: false }), data: { icons: {} }, touch() {}, setView() {} },
    changes: new Bus<string[]>(),
    clipboardChanged: new Bus<void>(),
    lockChanged: new Bus<boolean>(),
    clipboard: null,
    menus: { show() {} },
    apps: () => [],
    actions: {
      nameCheck: async () => null,
      rename: async (path: string, name: string) => (renamed.push(`${path} -> ${name}`), fs.rename(path, name)),
    },
  };
  const host = standInDocument.createElement('div');
  standInDocument.body.append(host);
  const view = createFolderView({
    shell: shell as never,
    host: host as unknown as HTMLElement,
    signal: new AbortController().signal,
    mode: 'explorer',
    path: () => '/Documents',
    label: 'Documents',
    onOpenFolder: () => {},
  });
  await view.refresh();
  return { fs, host, view, renamed };
}

const itemNamed = (host: StandInElement, name: string) => host.querySelectorAll('.item').find(el => el.getAttribute('title') === name)!;

/** The item that has the view's focus (the one reached by Tab: the only one with tabIndex 0). */
const focused = (host: StandInElement) =>
  host.querySelectorAll('.item').filter(el => (el as unknown as { tabIndex: number }).tabIndex === 0).map(el => el.getAttribute('title')).join();

/** A press on an item, as a finger gives it (no drag starts). */
function press(host: StandInElement, el: StandInElement): void {
  const event = new Event('pointerdown');
  for (const [k, v] of Object.entries({ button: 0, isPrimary: true, pointerType: 'touch', ctrlKey: false, metaKey: false, shiftKey: false, target: el })) {
    Object.defineProperty(event, k, { value: v });
  }
  host.dispatchEvent(event);
}

test('T-shell-7: a file saved from another window stays selected and keeps the focus', async () => {
  const { fs, host, view } = await explorer();
  press(host, itemNamed(host, 'b.txt'));
  assert.deepEqual(view.selectedPaths(), ['/Documents/b.txt']);
  await fs.writeText('/Documents/b.txt', 'saved elsewhere');
  await view.refresh();
  assert.deepEqual(view.selectedPaths(), ['/Documents/b.txt'], 'the save took the file out of the selection');
  assert.equal(focused(host), 'b.txt', 'the focus jumped to another item');
});

test('T-shell-7: a rename box stays open, with what was typed, when another window saves that file', async () => {
  const { fs, host, view, renamed } = await explorer();
  press(host, itemNamed(host, 'b.txt'));
  view.commands.rename();
  const input = host.querySelector('input') as unknown as { value: string; isConnected: boolean };
  assert.ok(input, 'no rename box');
  input.value = 'b-half';
  await fs.writeText('/Documents/b.txt', 'saved elsewhere');
  await view.refresh();
  assert.ok(input.isConnected, 'the rename box was taken out of the page (a browser then renames to the half-typed name)');
  assert.equal(input.value, 'b-half');
  assert.deepEqual(renamed, [], 'nothing is renamed until the person says so');
});

test('T-shell-7: after a rename (Enter) the renamed item keeps the selection and the focus', async () => {
  const { host, view, renamed } = await explorer();
  press(host, itemNamed(host, 'b.txt'));
  view.commands.rename();
  const input = host.querySelector('input') as unknown as StandInElement & { value: string };
  input.value = 'c.txt';
  const enter = new Event('keydown', { cancelable: true });
  Object.defineProperty(enter, 'key', { value: 'Enter' });
  input.dispatchEvent(enter);
  for (let i = 0; i < 20 && !itemNamed(host, 'c.txt'); i++) await new Promise(r => setTimeout(r, 5));
  await view.refresh();
  assert.deepEqual(renamed, ['/Documents/b.txt -> c.txt']);
  assert.deepEqual(view.selectedPaths(), ['/Documents/c.txt']);
  assert.equal(focused(host), 'c.txt', 'the focus left the renamed item');
});

// ---- FolderView.focus() -------------------------------------------------------------------------------------------------
// It was `item?.focus() ?? host.focus()`: focus() gives undefined, so the host was always focused last, and the
// keyboard was never on the item that had the view's focus (Files after Escape in the address bar or search, the
// desktop at start).

test('focus() puts the keyboard on the item that has the view\'s focus, not on the view itself', async () => {
  const { host, view } = await explorer();
  press(host, itemNamed(host, 'b.txt'));
  standInDocument.body.focus();
  view.focus();
  assert.equal(standInDocument.activeElement?.getAttribute('title'), 'b.txt', `the keyboard is on ${standInDocument.activeElement === (host as unknown) ? 'the view' : 'something else'}`);
});

test('focus() of an empty folder puts the keyboard on the view', async () => {
  const fs = new FileSystem(new MemoryStore());
  await fs.ensureFolder('/Empty');
  const host = standInDocument.createElement('div');
  standInDocument.body.append(host);
  const shell = {
    fs, session: { viewFor: () => ({ view: 'icons', sort: 'name', desc: false }), data: { icons: {} }, touch() {}, setView() {} },
    changes: new Bus<string[]>(), clipboardChanged: new Bus<void>(), lockChanged: new Bus<boolean>(), clipboard: null, menus: { show() {} }, apps: () => [], actions: {},
  };
  const view = createFolderView({ shell: shell as never, host: host as unknown as HTMLElement, signal: new AbortController().signal, mode: 'explorer', path: () => '/Empty', label: 'Empty', onOpenFolder: () => {} });
  await view.refresh();
  standInDocument.body.focus();
  view.focus();
  assert.equal(standInDocument.activeElement, host);
});
