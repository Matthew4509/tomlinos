// The Reader's Remove: the book's row leaves My books only when its file went too (to the Recycle Bin, or was already
// gone); a file the bin refused or that failed to move keeps its row, so the book is not left in Documents with no row.
// Run: node --test test/p2a-x-reader.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { removeShelfBook, type SavedBook } from '../src/apps/reader.ts';

const book = (id: number): SavedBook => ({ id, title: `Book ${id}`, author: 'A', years: '', genres: [], saved: 1, path: `/Documents/Books/Book ${id}.txt` });

function deps(o: { exists?: boolean; bin: () => Promise<{ kept: number }> }) {
  let shelf = [book(1), book(2)];
  return {
    shelf: () => shelf,
    readShelf: async () => shelf,
    exists: async () => o.exists ?? true,
    deleteToBin: o.bin,
    changeShelf: async (apply: (l: SavedBook[]) => SavedBook[]) => void (shelf = apply(shelf)),
  };
}

test('Reader: a book whose file went to the Recycle Bin leaves the shelf', async () => {
  const d = deps({ bin: async () => ({ kept: 0 }) });
  assert.equal(await removeShelfBook(1, d), 'removed');
  assert.deepEqual(d.shelf().map(b => b.id), [2]);
});

test('Reader: a book whose file was kept (bin refused, or the move failed) stays on the shelf', async () => {
  const kept = deps({ bin: async () => ({ kept: 1 }) });
  assert.equal(await removeShelfBook(1, kept), 'kept');
  assert.deepEqual(kept.shelf().map(b => b.id), [1, 2]);
  const failed = deps({ bin: async () => Promise.reject(new Error('offline')) });
  assert.equal(await removeShelfBook(1, failed), 'kept');
  assert.deepEqual(failed.shelf().map(b => b.id), [1, 2]);
});

test('Reader: a book whose file is already gone leaves the shelf', async () => {
  const d = deps({ exists: false, bin: async () => ({ kept: 1 }) });
  assert.equal(await removeShelfBook(1, d), 'removed');
  assert.deepEqual(d.shelf().map(b => b.id), [2]);
});
