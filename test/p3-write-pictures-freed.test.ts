// Write: a picture is let go (its bytes and its blob: address) when the last window that has had it closes, unless
// another open window has it or it is in the last thing copied; a picture no window has taken stays, as before.
// Run: node --test test/p3-write-pictures-freed.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addPicture, imageByUrl, imageUrl, noteCopied, picture, pictureHolder } from '../src/apps/write/images.ts';

/** A 1 x 1 PNG (signature and IHDR are what the size reader needs). */
const png = () => {
  const b = new Uint8Array(33);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]);
  return b;
};
const add = () => {
  const id = addPicture(png());
  assert.ok(id, 'the picture is taken');
  return id!;
};

test('closing the only window that had a picture lets it go; its address no longer finds it', () => {
  const a = new AbortController();
  const held = pictureHolder(a.signal);
  const id = add();
  held.add(id);
  const url = imageUrl(id)!;
  assert.equal(imageByUrl(url), id);
  a.abort();
  assert.equal(picture(id), undefined);
  assert.equal(imageUrl(id), null);
  assert.equal(imageByUrl(url), null);
});

test('a picture another open window has stays until that one closes too', () => {
  const a = new AbortController(), b = new AbortController();
  const ha = pictureHolder(a.signal), hb = pictureHolder(b.signal);
  const id = add();
  ha.add(id);
  hb.add(id);
  a.abort();
  assert.ok(picture(id), 'B still has it');
  b.abort();
  assert.equal(picture(id), undefined);
});

test('a picture in the last thing copied stays after its window closes, until something else is copied', () => {
  const a = new AbortController();
  const ha = pictureHolder(a.signal);
  const id = add();
  ha.add(id);
  noteCopied([id]);
  a.abort();
  assert.ok(picture(id), 'it can still be pasted');
  noteCopied([]);
  // Nothing holds it now, but nothing closes either: it is let go at the next close of a window that had it.
  const b = new AbortController();
  pictureHolder(b.signal).add(id);
  b.abort();
  assert.equal(picture(id), undefined);
});

test('a picture no window has taken is kept, as before', () => {
  const id = add();
  const a = new AbortController();
  pictureHolder(a.signal);
  a.abort();
  assert.ok(picture(id));
});
