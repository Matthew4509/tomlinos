// Reader: saving a library book again replaces its file in Documents › Books only while it is still the copy the
// Reader wrote. One the person has edited since is left as it is, and the book is written under a free name beside it.
// Run: node --test test/cb-reader-save-again.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FileSystem } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';
import { saveShelfBook, type SavedBook } from '../src/apps/reader.ts';

function setUp() {
  const fs = new FileSystem(new MemoryStore() as never);
  let shelf: SavedBook[] = [];
  const o = { fs, readShelf: async () => shelf, changeShelf: async (apply: (l: SavedBook[]) => SavedBook[]) => { shelf = apply(shelf); } };
  return { fs, o, shelf: () => shelf };
}
const book = (text: string) => ({ id: 1342, title: 'Pride and Prejudice', author: 'Jane Austen', text });

test('CB161: a saved book the person has edited is kept; saving the book again writes it under a free name', async () => {
  const { fs, o, shelf } = setUp();
  await saveShelfBook(book('The text'), o);
  const first = shelf()[0].path;
  await fs.writeText(first, 'The text, with my own notes');
  await saveShelfBook(book('The text'), o);
  assert.equal(await fs.readText(first), 'The text, with my own notes', 'the edited file is not written over');
  assert.notEqual(shelf()[0].path, first);
  assert.equal(await fs.readText(shelf()[0].path), 'The text');
  assert.equal(shelf().length, 1);
});

test('CB161: a saved book not changed since is replaced in place, as before', async () => {
  const { fs, o, shelf } = setUp();
  await saveShelfBook(book('Old text'), o);
  const first = shelf()[0].path;
  await saveShelfBook(book('New text'), o);
  assert.equal(shelf()[0].path, first);
  assert.equal(await fs.readText(first), 'New text');
  assert.equal((await fs.list('/Documents/Books', true)).length, 1);
});

test('CB161: a book saved before the copy\'s id was kept: replaced only when its file still holds the same text', async () => {
  const { fs, o, shelf } = setUp();
  await saveShelfBook(book('Same'), o);
  const path = shelf()[0].path;
  const { fileId: _, ...old } = shelf()[0];
  await o.changeShelf(() => [old]);
  await saveShelfBook(book('Same'), o);
  assert.equal(shelf()[0].path, path);
  await o.changeShelf(l => l.map(({ fileId: _f, ...b }) => b));
  await fs.writeText(path, 'Edited');
  await saveShelfBook(book('Same'), o);
  assert.equal(await fs.readText(path), 'Edited');
  assert.notEqual(shelf()[0].path, path);
});
