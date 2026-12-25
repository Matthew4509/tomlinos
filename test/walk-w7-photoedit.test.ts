// Walk W7 (December 2026) of Photo Editor: faults found, each failing before its fix. The size windows are built on
// the stand-in page (test/dom-stand-in.ts); the rest are the editor's own plain parts.
// Run: node --test test/walk-w7-photoedit.test.ts
import { StandInElement } from './dom-stand-in.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const page = globalThis as Record<string, unknown>;
page.Element ??= StandInElement;
page.HTMLElement ??= StandInElement;
Object.defineProperty(StandInElement.prototype, 'value', {
  get(this: { typed?: string }) { return this.typed ?? ''; },
  set(this: { typed?: string }, v: string) { this.typed = String(v); },
  configurable: true,
});
Object.defineProperty(StandInElement.prototype, 'checked', {
  get(this: { ticked?: boolean }) { return this.ticked ?? false; },
  set(this: { ticked?: boolean }, v: boolean) { this.ticked = !!v; },
  configurable: true,
});

const { askResizeTo, askCanvasTo } = await import('../src/apps/photoedit/dialogs.ts');
const { flatLeavesOut, flatQuestion } = await import('../src/apps/photoedit/layers.ts');
const { readStack } = await import('../src/apps/photoedit/ora.ts');

/** The window's body and its button's on/off, with a way to type into its boxes. */
function shellFor() {
  let body: StandInElement | null = null;
  let enabled: () => boolean = () => true;
  let answer: (v: boolean) => void = () => {};
  const shell = {
    dialogs: {
      ask: (o: { body: StandInElement; primaryEnabled: () => boolean }) => {
        body = o.body;
        enabled = o.primaryEnabled;
        return new Promise<boolean>(resolve => (answer = resolve));
      },
    },
  };
  const type = (label: string, value: string) => {
    const box = body!.querySelectorAll('input').find(i => i.getAttribute('aria-label') === label) as unknown as StandInElement & { value: string };
    box.value = value;
    box.dispatchEvent(new Event('input'));
  };
  return { shell, body: () => body!, enabled: () => enabled(), type, cancel: () => answer(false) };
}

const noRoom = (w: number, h: number) => (w * h > 50_000_000 ? `That is ${Math.round((w * h) / 1e6)} million pixels, more than Photo Editor holds.` : null);

test('W7-P1-1: Resize picture says why a size is refused, not only a greyed-out button', async () => {
  const s = shellFor();
  const done = askResizeTo(s.shell as never, { w: 300, h: 200 }, 1, noRoom);
  const lock = s.body().querySelectorAll('input').find(i => i.getAttribute('type') === 'checkbox') as unknown as StandInElement & { checked: boolean };
  lock.checked = false;
  s.type('Width', '20000');
  s.type('Height', '20000');
  assert.equal(s.enabled(), false, 'Resize is off');
  assert.match(s.body().textContent, /400 million pixels/, s.body().textContent);
  s.type('Height', '200');
  assert.equal(s.enabled(), true);
  assert.doesNotMatch(s.body().textContent, /million pixels/);
  s.type('Width', '30000');
  assert.match(s.body().textContent, /20,000/, 'a side over the most says so: ' + s.body().textContent);
  s.cancel();
  assert.equal(await done, null);
});

test('W7-P1-1: Canvas size says why a size is refused, not only a greyed-out button', async () => {
  const s = shellFor();
  const done = askCanvasTo(s.shell as never, { w: 300, h: 200 }, noRoom);
  s.type('New width', '20000');
  s.type('New height', '20000');
  assert.equal(s.enabled(), false, 'Change is off');
  assert.match(s.body().textContent, /400 million pixels/, s.body().textContent);
  s.cancel();
  assert.equal(await done, null);
});

const layer = (o: Partial<{ visible: boolean; mode: string; text: unknown; mask: unknown }> = {}) => ({ visible: true, mode: 'normal', text: null, mask: null, ...o });

test('W7-P1-2: one hidden layer saved flat counts as leaving part of the picture out, so the picture stays unsaved', () => {
  assert.equal(flatLeavesOut([layer({ visible: false })]), true);
  assert.equal(flatLeavesOut([layer()]), false, 'one plain layer is the picture itself');
  assert.equal(flatLeavesOut([layer(), layer()]), true);
  assert.equal(flatLeavesOut([layer({ text: {} })]), true);
});

test('W7-P2-1: the "Layers are not kept" question speaks of text only when the picture has text', () => {
  const plain = flatQuestion('png', 'a.png', [layer({ visible: false })]);
  assert.doesNotMatch(plain, /text no longer editable/, plain);
  assert.match(plain, /1 hidden layer left out/);
  const texty = flatQuestion('png', 'a.png', [layer(), layer({ text: {} })]);
  assert.match(texty, /text no longer editable/, texty);
  assert.match(texty, /with its 2 layers joined/);
});

test('W7-P2-3: an .ora whose layer sits inside more groups than are opened says a layer was left out', () => {
  let inner = '<layer src="data/deep.png" name="Deep"/>';
  for (let i = 0; i < 25; i++) inner = `<stack name="g${i}">${inner}</stack>`;
  const { stack, notes } = readStack(`<image w="10" h="10"><stack>${inner}<layer src="data/bottom.png" name="Bottom"/></stack></image>`);
  assert.deepEqual(stack.layers.map(l => l.name), ['Bottom']);
  assert.ok(notes.some(n => /left out/.test(n) && /group/.test(n)), 'notes: ' + notes.join(' | '));
});
