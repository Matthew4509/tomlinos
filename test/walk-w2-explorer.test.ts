// Walk W2 (December 2026) of File Explorer: P1 faults found, each failing before its fix. The folder view and the
// upload run on the stand-in page (test/dom-stand-in.ts) over an in-memory store.
// Run: node --test test/walk-w2-explorer.test.ts
import { standInDocument, StandInElement, StandInText } from './dom-stand-in.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Bus } from '../src/core/bus.ts';
import { FileSystem } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';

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
proto.closest ??= function (this: StandInElement, selector: string) {
  for (let at: StandInElement | null = this; at; at = at.parent) if (at.matches(selector)) return at;
  return null;
};
proto.scrollIntoView ??= () => {};
Object.defineProperty(StandInElement.prototype, 'childNodes', { configurable: true, get(this: StandInElement) { return this.kids; } });

const { createFolderView } = await import('../src/shell/foldview.ts');

async function explorer() {
  const fs = new FileSystem(new MemoryStore());
  await fs.ensureFolder('/Documents/Empty');
  await fs.writeText('/Documents/a.txt', 'a');
  let path = '/Documents';
  let statusLine = '';
  const shell = {
    fs,
    session: { viewFor: () => ({ view: 'icons', sort: 'name', desc: false }), data: { icons: {} }, touch() {}, setView() {} },
    changes: new Bus<string[]>(),
    clipboardChanged: new Bus<void>(),
    lockChanged: new Bus<boolean>(),
    clipboard: null,
    menus: { show() {} },
    apps: () => [],
    actions: {},
  };
  const host = standInDocument.createElement('div');
  standInDocument.body.append(host);
  const view = createFolderView({
    shell: shell as never,
    host: host as unknown as HTMLElement,
    signal: new AbortController().signal,
    mode: 'explorer',
    path: () => path,
    label: 'Documents',
    onOpenFolder: () => {},
    onStatus: (text: string) => void (statusLine = text),
  });
  await view.refresh();
  return { fs, host, view, go: (to: string) => (path = to), status: () => statusLine };
}

test('W2-P1-1: opening an empty folder keeps the keyboard in the view, not on the page body', async () => {
  const { host, view, go } = await explorer();
  view.focus();
  assert.ok(host.contains(standInDocument.activeElement), 'an item in Documents has the focus');
  // What File Explorer does on opening a folder: the view is focused, then the new folder's listing lands.
  go('/Documents/Empty');
  view.focus();
  await view.refresh();
  assert.equal(standInDocument.activeElement, host, `the focus is on ${standInDocument.activeElement?.tagName}`);
});

test('W2-P1-3: a folder that could not be read does not say "0 items" in the status line', async () => {
  const { fs, view, status } = await explorer();
  assert.equal(status(), '2 items');
  fs.list = async () => {
    throw new Error('The desktop server is busy (503).');
  };
  await view.refresh();
  assert.doesNotMatch(status(), /\b0 items\b/);
  assert.match(status(), /could not be read/i);
});

test('W2-P1-2: an upload that saved nothing does not end "Everything else that was picked was saved"', async () => {
  const { Transfers } = await import('../src/shell/transfer.ts');
  const { JobList } = await import('../src/shell/jobs.ts');
  const fs = new FileSystem(new MemoryStore());
  await fs.ensureFolder('/Documents');
  const said: string[] = [];
  const shell = {
    fs,
    jobs: new JobList(),
    toast: (t: string) => void said.push('toast: ' + t),
    dialogs: { alert: async (title: string, text: string, more?: string) => void said.push(`alert: ${title}: ${text} | ${more ?? ''}`) },
  };
  const host = standInDocument.createElement('div');
  standInDocument.body.append(host);
  const transfers = new Transfers(shell as never, host as unknown as HTMLElement);
  const realList = fs.list.bind(fs);
  fs.list = async () => {
    throw new Error('The desktop server is busy (503).');
  };
  await transfers.upload([{ kind: 'file', parts: ['one.txt'], file: new File(['one'], 'one.txt') }], '/Documents');
  const words = said.join('\n');
  assert.doesNotMatch(words, /Everything else that was picked was saved/, words);
  assert.match(words, /Nothing was saved/, words);
  // One saved, one too big: the closing words are still true then.
  fs.list = realList;
  said.length = 0;
  const big = { kind: 'file' as const, parts: ['big.bin'], file: { name: 'big.bin', size: 10 ** 12 } as unknown as File };
  await transfers.upload([{ kind: 'file', parts: ['two.txt'], file: new File(['two'], 'two.txt') }, big], '/Documents');
  assert.match(said.join('\n'), /Everything else that was picked was saved/, said.join('\n'));
});
