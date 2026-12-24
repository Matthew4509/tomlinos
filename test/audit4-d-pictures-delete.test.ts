// Pictures, decision on PHO4-P2-3: File > Delete and the Del key send the picture to the Recycle Bin (no "are you
// sure" box: the bin is the undo), then the next picture shows, or the previous one after the last, or none is left.
// Run: node --test test/audit4-d-pictures-delete.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterDelete, picturesKey } from '../src/apps/photos.ts';

const key = (k: string, mods: { ctrl?: boolean; alt?: boolean; shift?: boolean; meta?: boolean } = {}) =>
  ({ key: k, ctrlKey: !!mods.ctrl, altKey: !!mods.alt, shiftKey: !!mods.shift, metaKey: !!mods.meta }) as KeyboardEvent;

test('the Del key is the menu bar\'s (File > Delete), not one of Pictures\' own keys, so one press deletes once', () => {
  assert.equal(picturesKey(key('Delete')), null);
});

test('after a delete the next picture shows; after the last, the one before; with none left, nothing', () => {
  assert.deepEqual(afterDelete(['a.png', 'b.png', 'c.png'], 1), { names: ['a.png', 'c.png'], index: 1 });
  assert.deepEqual(afterDelete(['a.png', 'b.png', 'c.png'], 0), { names: ['b.png', 'c.png'], index: 0 });
  assert.deepEqual(afterDelete(['a.png', 'b.png', 'c.png'], 2), { names: ['a.png', 'b.png'], index: 1 });
  assert.deepEqual(afterDelete(['a.png'], 0), { names: [], index: -1 });
});

test('Pictures has File > Delete with the Del key, sends to the Recycle Bin, and asks nothing first', () => {
  const src = readFileSync(new URL('../src/apps/photos.ts', import.meta.url), 'utf8');
  assert.match(src, /label: 'Delete', icon: 'delete', shortcut: 'Delete'/);
  assert.match(src, /shell\.actions\.deleteToBin\(/);
  assert.doesNotMatch(src, /dialogs\.confirm/);
});
