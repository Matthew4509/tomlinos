// The Reader's hidden indexes (My books, /System/reader-books.json, and the reading places, /System/reader-places.json):
// a damaged one (cut short, a byte mark in front, the wrong shape, empty) no longer blocks the list and every Save for
// good. It is kept aside under another name, what can be read of it stays, and the person is told once where the old
// copy is. An index that merely cannot be read just now (the server busy) is never taken as empty or written over.
// Also: a book opened from the files keeps its place under an id of its own (not the one id "pg-file" that was refused).
// Run: node --test test/audit4-reader-index.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FileSystem } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';
import { fileBookKey, PLACE_ID, PLACES_PATH, readerIndexes, SHELF_PATH, type SavedBook } from '../src/apps/reader.ts';

const book = (id: number): SavedBook => ({ id, title: `Book ${id}`, author: 'A', years: '', genres: ['Fiction'], saved: 1, path: `/Documents/Books/Book ${id}.txt` });
const goodShelf = JSON.stringify([book(1), book(2)], null, 1);

/** A store whose record `failKey` cannot be read just now (a 503), as an error, not "not there". */
function flakyFs() {
  const mem = new MemoryStore();
  const state = { failKey: '', writes: 0 };
  const store = {
    label: 'flaky',
    get: (key: string) => (key === state.failKey ? Promise.reject(new Error('The server is busy (503).')) : mem.get(key)),
    commit: (ops: Parameters<MemoryStore['commit']>[0]) => {
      state.writes++;
      return mem.commit(ops);
    },
  };
  return { fs: new FileSystem(store as never), state };
}

async function setUp(path: string, text: string) {
  const { fs, state } = flakyFs();
  await fs.ensureFolder('/System', { hidden: true });
  await fs.writeText(path, text, { hidden: true });
  const told: string[] = [];
  return { fs, state, told, idx: readerIndexes(fs, m => told.push(m)) };
}

const asideOf = async (fs: FileSystem, stem: string) => (await fs.list('/System', true)).filter(e => new RegExp(`^${stem}\\.damaged-\\d{4}-\\d\\d-\\d\\d-\\d{6}(?: \\(\\d+\\))?\\.json$`).test(e.name));

const SHELF_DAMAGE: [string, string, number[]][] = [
  ['cut short', goodShelf.slice(0, Math.floor(goodShelf.length * 0.75)), [1]],
  ['a byte mark in front', `\uFEFF${goodShelf}`, [1, 2]],
  ['the wrong shape (an object where the list belongs)', '{"books":[]}', []],
  ['empty', '', []],
];

for (const [kind, text, still] of SHELF_DAMAGE) {
  test(`My books ${kind}: the list shows, Save works, the old copy is kept aside, and the person is told once where`, async () => {
    const { fs, told, idx } = await setUp(SHELF_PATH, text);
    const listed = await idx.shelf.read();
    if (kind === 'a byte mark in front') {
      // Read as it is (the byte mark is not damage): nothing set aside, nothing said.
      assert.deepEqual(listed.map(b => b.id), still);
      assert.equal((await asideOf(fs, 'reader-books')).length, 0);
      assert.equal(told.length, 0);
      return;
    }
    assert.deepEqual(listed.map(b => b.id), still);
    await idx.shelf.change(now => [...now, book(9)]);
    assert.deepEqual((await idx.shelf.read()).map(b => b.id), [...still, 9]);
    const aside = await asideOf(fs, 'reader-books');
    assert.equal(aside.length, 1, 'one copy kept aside');
    assert.equal(await fs.readText(`/System/${aside[0].name}`), text, 'the damaged copy is kept as it was');
    assert.equal(aside[0].hidden, true);
    assert.equal(told.length, 1, 'told once');
    assert.match(told[0], /My books was damaged/);
    assert.ok(told[0].includes(`/System/${aside[0].name}`), 'says where the old copy is');
  });
}

test('My books that cannot be read just now (a 503) is never taken as empty and never written over', async () => {
  const { fs, state, told, idx } = await setUp(SHELF_PATH, goodShelf);
  state.failKey = (await fs.stat(SHELF_PATH))!.id;
  state.writes = 0;
  await assert.rejects(idx.shelf.read(), /could not be read just now.*Try again/);
  await assert.rejects(idx.shelf.change(now => [...now, book(9)]), /could not be saved just now.*Try again/);
  assert.equal(state.writes, 0, 'nothing written');
  assert.equal(told.length, 0);
  assert.equal((await asideOf(fs, 'reader-books')).length, 0);
  state.failKey = '';
  assert.deepEqual((await idx.shelf.read()).map(b => b.id), [1, 2]);
});

const goodPlaces = JSON.stringify({ 'pg-1': { chapter: 2, ratio: 0.5 }, 'pg-2': { chapter: 0, ratio: 0.1 } });
const PLACE_DAMAGE: [string, string, string[]][] = [
  ['cut short', goodPlaces.slice(0, goodPlaces.length - 8), ['pg-1']],
  ['the wrong shape (a list)', '[1,2,3]', []],
  ['empty', '', []],
];
// Places of every kind of book: Gutenberg, a book from the files, and a work of the built-in library.
const mixedPlaces = JSON.stringify({ 'pg-1': { chapter: 2, ratio: 0.5 }, 'lib-pride-and-prejudice': { chapter: 3, ratio: 0.25 }, [`pg-${fileBookKey('/Documents/a.epub')}`]: { chapter: 1, ratio: 0 }, 'pg-2': { chapter: 0, ratio: 0.1 } });
PLACE_DAMAGE.push(['of every kind of book, cut short', mixedPlaces.slice(0, mixedPlaces.length - 8), ['pg-1', 'lib-pride-and-prejudice', `pg-${fileBookKey('/Documents/a.epub')}`]]);

for (const [kind, text, still] of PLACE_DAMAGE) {
  test(`Reading places ${kind}: places read and save again, and the old copy is kept aside`, async () => {
    const { fs, told, idx } = await setUp(PLACES_PATH, text);
    assert.deepEqual(Object.keys(await idx.places.read()), still);
    await idx.places.change(all => ({ ...all, 'pg-7': { chapter: 1, ratio: 0.2 } }));
    assert.deepEqual(Object.keys(await idx.places.read()), [...still, 'pg-7']);
    const aside = await asideOf(fs, 'reader-places');
    assert.equal(aside.length, 1);
    assert.equal(await fs.readText(`/System/${aside[0].name}`), text);
    assert.equal(told.length, 1);
    assert.ok(told[0].includes(`/System/${aside[0].name}`));
  });
}

test('Reading places that cannot be read just now (a 503) are never written over', async () => {
  const { fs, state, idx } = await setUp(PLACES_PATH, goodPlaces);
  state.failKey = (await fs.stat(PLACES_PATH))!.id;
  state.writes = 0;
  await assert.rejects(idx.places.read(), /could not be read just now/);
  await assert.rejects(idx.places.change(all => ({ ...all, 'pg-7': { chapter: 1, ratio: 0.2 } })), /could not be saved just now/);
  assert.equal(state.writes, 0);
  state.failKey = '';
  assert.deepEqual(Object.keys(await idx.places.read()), ['pg-1', 'pg-2']);
});

test('A missing index reads as empty and is not written until something is saved', async () => {
  const { fs, state } = flakyFs();
  const idx = readerIndexes(fs, () => assert.fail('nothing to tell'));
  await fs.stat('/System/none.json'); // the first look at a new store makes its root folder
  state.writes = 0;
  assert.deepEqual(await idx.shelf.read(), []);
  assert.deepEqual(await idx.places.read(), {});
  assert.equal(state.writes, 0);
});

test('MED4-P1-4: a book opened from the files keeps its place under an id of its own, which the desktop accepts', () => {
  const a = `pg-${fileBookKey('/Documents/Book one.epub')}`;
  const b = `pg-${fileBookKey('/Documents/Book two.txt')}`;
  assert.notEqual(a, b);
  assert.equal(a, `pg-${fileBookKey('/Documents/Book one.epub')}`, 'the same file, the same id');
  assert.ok(PLACE_ID.test(a) && PLACE_ID.test(b));
  assert.ok(!PLACE_ID.test('pg-file') && !PLACE_ID.test('pg-file-../x') && PLACE_ID.test('pg-1342'));
  const js = readFileSync(new URL('../public/reader/reader.js', import.meta.url), 'utf8');
  assert.match(js, /openBook\(\{ id: b\.key \?\? 'file'/, 'the Reader uses the id the desktop gives');
});
