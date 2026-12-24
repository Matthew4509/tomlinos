// L11 (PHO4-P1-2): Pictures read its own keys (E for Photo Editor, F and 0 for Fit / Full size, the arrows for the
// next picture) without looking at the modifier keys. Alt+F, meant for the File menu, switched Fit and Full size
// instead, and Ctrl+E (or Ctrl+Shift+E, Ctrl+Alt+F...) opened Photo Editor. A key counts only when pressed on its own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { picturesKey } from '../src/apps/photos.ts';

const key = (k: string, mods: { ctrl?: boolean; alt?: boolean; shift?: boolean; meta?: boolean } = {}) =>
  ({ key: k, ctrlKey: !!mods.ctrl, altKey: !!mods.alt, shiftKey: !!mods.shift, metaKey: !!mods.meta }) as KeyboardEvent;

test('L11 PHO4-P1-2: the plain keys still work: E edits, F and 0 switch the size, the arrows step', () => {
  assert.equal(picturesKey(key('e')), 'edit');
  assert.equal(picturesKey(key('f')), 'size');
  assert.equal(picturesKey(key('0')), 'size');
  assert.equal(picturesKey(key('ArrowLeft')), 'previous');
  assert.equal(picturesKey(key('ArrowRight')), 'next');
});

test('L11 PHO4-P1-2: Alt+F (the File menu) does not switch the size, and no other modifier does either', () => {
  for (const mods of [{ alt: true }, { ctrl: true }, { ctrl: true, alt: true }, { meta: true }, { ctrl: true, shift: true }]) {
    assert.equal(picturesKey(key('f', mods)), null, `F with ${JSON.stringify(mods)}`);
    assert.equal(picturesKey(key('0', mods)), null, `0 with ${JSON.stringify(mods)}`);
  }
});

test('L11 PHO4-P1-2: Ctrl+E, Ctrl+Shift+E, Alt+E and Cmd+E do not open Photo Editor', () => {
  for (const mods of [{ ctrl: true }, { ctrl: true, shift: true }, { alt: true }, { meta: true }, { ctrl: true, alt: true }]) {
    assert.equal(picturesKey(key('e', mods)), null, `E with ${JSON.stringify(mods)}`);
  }
});

test('L11 PHO4-P1-2: arrows with a modifier (Alt+Left is the browser\'s Back, Shift+arrows choose) do not step', () => {
  for (const mods of [{ alt: true }, { ctrl: true }, { shift: true }, { meta: true }]) {
    assert.equal(picturesKey(key('ArrowLeft', mods)), null, `Left with ${JSON.stringify(mods)}`);
    assert.equal(picturesKey(key('ArrowRight', mods)), null, `Right with ${JSON.stringify(mods)}`);
  }
});
