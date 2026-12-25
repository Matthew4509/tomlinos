// Pictures read its folder's list once, when a picture opened, so a picture added to that folder meanwhile (saved
// from Photo Editor, copied in with File Explorer, or from another tab) never came up with the arrows. It now reads
// the list again when the folder changes, keeping the picture showing and its place; a picture deleted meanwhile
// drops out of the list without breaking Previous and Next.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { followFolder } from '../src/apps/photos.ts';

test('a picture added to the folder is in the list, and the picture showing keeps its place', () => {
  // b.png shows (2 of 3); c.png and a0.png were added meanwhile.
  const now = followFolder(['a.png', 'b.png', 'd.png'], 1, ['a.png', 'a0.png', 'b.png', 'c.png', 'd.png']);
  assert.deepEqual(now.names, ['a.png', 'a0.png', 'b.png', 'c.png', 'd.png']);
  assert.equal(now.names[now.index], 'b.png');
  // Next is now c.png, Previous a0.png.
  assert.equal(now.names[now.index + 1], 'c.png');
  assert.equal(now.names[now.index - 1], 'a0.png');
});

test('a picture added after the last one makes Next work again', () => {
  const now = followFolder(['a.png', 'b.png'], 1, ['a.png', 'b.png', 'c.png']);
  assert.equal(now.index, 1);
  assert.ok(now.index < now.names.length - 1, 'Next is no longer the end');
});

test('another picture deleted meanwhile drops out, and stepping past its place still works', () => {
  const now = followFolder(['a.png', 'b.png', 'c.png', 'd.png'], 2, ['a.png', 'c.png', 'd.png']);
  assert.deepEqual(now.names, ['a.png', 'c.png', 'd.png']);
  assert.equal(now.names[now.index], 'c.png');
  assert.equal(now.names[now.index - 1], 'a.png');
  assert.equal(now.names[now.index + 1], 'd.png');
});

test('the picture showing, deleted meanwhile, stays where it is until the person moves on (Next and Previous go on from there)', () => {
  const now = followFolder(['a.png', 'b.png', 'c.png'], 1, ['a.png', 'c.png', 'e.png']);
  assert.deepEqual(now.names, ['a.png', 'b.png', 'c.png', 'e.png']);
  assert.equal(now.index, 1);
  assert.equal(now.names[now.index + 1], 'c.png');
  assert.equal(now.names[now.index - 1], 'a.png');
  // Every other picture in the folder is gone: the one showing is still there alone.
  assert.deepEqual(followFolder(['a.png', 'b.png'], 1, []), { names: ['b.png'], index: 0 });
});

test('names match as the file system does (case and accents written two ways), and the order is the numeric one', () => {
  const now = followFolder(['Photo 2.PNG', 'photo 10.png'], 0, ['photo 1.png', 'photo 10.png', 'photo 2.png']);
  // The one showing is matched without regard to case, and kept as the folder now writes it.
  assert.deepEqual(now.names, ['photo 1.png', 'photo 2.png', 'photo 10.png']);
  assert.equal(now.index, 1);
  const nfd = 'Cafe\u0301.png';
  const nfc = 'Caf\u00e9.png';
  const again = followFolder([nfd], 0, [nfc, 'Zebra.png']);
  assert.equal(again.names.length, 2);
  assert.equal(again.index, 0);
});

// Walk W8-P1-1: a window left empty by deleting every picture used to stay empty for good.
test('nothing showing (every picture deleted): a picture that comes to the folder shows', () => {
  assert.deepEqual(followFolder([], -1, ['new.png']), { names: ['new.png'], index: 0 });
  assert.deepEqual(followFolder([], -1, []), { names: [], index: -1 });
});

test('Pictures listens for changes to its folder and reads the list again', () => {
  const src = readFileSync(new URL('../src/apps/photos.ts', import.meta.url), 'utf8');
  assert.match(src, /shell\.changes\.on\(/, 'Pictures never listens for file-system changes');
  assert.ok((src.match(/followFolder\(/g) ?? []).length >= 2, 'the fresh list is not merged with the place');
});
