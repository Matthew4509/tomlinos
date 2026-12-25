// Walks W6 (CAD Draft) and W11 (Light Notes), December 2026: two faults of the shared Open and Save as window, each
// failing before its fix. The window is built on the stand-in page (test/dom-stand-in.ts) over an in-memory store.
// Run: node --test test/walk-w6-w11-filepicker.test.ts
import { standInDocument, StandInElement, StandInText } from './dom-stand-in.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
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
proto.setSelectionRange ??= () => {};
// Boxes start empty, as on a page.
Object.defineProperty(StandInElement.prototype, 'value', {
  get(this: { typed?: string }) { return this.typed ?? ''; },
  set(this: { typed?: string }, v: string) { this.typed = v; },
  configurable: true,
});
Object.defineProperty(StandInElement.prototype, 'childNodes', { configurable: true, get(this: StandInElement) { return this.kids; } });

const { pickFile, pickSave } = await import('../src/shell/filepicker.ts');

const settle = () => new Promise(resolve => setTimeout(resolve, 30));

async function rig() {
  const fs = new FileSystem(new MemoryStore());
  await fs.ensureFolder('/Documents');
  await fs.writeText('/Documents/walk.tcad', '{}');
  let body: StandInElement | null = null;
  let close: (v: string) => void = () => {};
  const shell = {
    fs,
    dialogs: {
      ask: (o: { body: StandInElement }) => {
        body = o.body;
        standInDocument.body.append(o.body);
        return new Promise<string>(resolve => (close = resolve));
      },
      alert: async () => {},
      confirm: async () => false,
    },
    toast: () => {},
  };
  return { fs, shell, body: () => body!, close: () => close('cancel') };
}

test('W6-P1-1: the Open window does not say "This folder is empty." and "0 items" when the folder could not be read', async () => {
  const r = await rig();
  const list = r.fs.list.bind(r.fs);
  r.fs.list = async () => {
    throw new Error('The desktop server is busy (503).');
  };
  const done = pickFile(r.shell as never, { title: 'Open' } as never);
  await settle();
  const text = r.body().textContent;
  assert.doesNotMatch(text, /This folder is empty/, text);
  assert.doesNotMatch(text, /\b0 items\b/, text);
  assert.match(text, /could not be read/, text);
  r.fs.list = list;
  r.close();
  assert.equal(await done, null);
});

test('W11-P2-3: a bad name typed in Save as before the folder list arrives keeps its reason when the list lands', async () => {
  const r = await rig();
  const list = r.fs.list.bind(r.fs);
  let release = () => {};
  const held = new Promise<void>(resolve => (release = resolve));
  r.fs.list = async (path: string, hidden?: boolean) => {
    await held;
    return list(path, hidden);
  };
  const done = pickSave(r.shell as never, { title: 'Save as', name: 'note.txt', folder: '/Documents' } as never);
  await settle();
  const box = r.body().querySelector('.pick-name-box') as unknown as StandInElement & { value: string };
  assert.ok(box, 'the name box');
  box.value = 'trail.txt.';
  box.dispatchEvent(new Event('input'));
  const reason = () => r.body().querySelector('.dialog-problem')?.textContent ?? '';
  assert.match(reason(), /dot/, 'the reason shows as it is typed');
  release();
  await settle();
  assert.match(reason(), /dot/, `the reason line after the folder list landed: "${reason()}"`);
  r.close();
  assert.equal(await done, null);
});
