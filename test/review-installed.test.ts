// Code review T-shell-17: the list of store apps a person has added (src/shell/installed.ts) did the read, change and
// write by hand, with the copy it read kept in one slot per file system. Two quick changes in one tab both read the same
// copy; the first wrote and moved the slot on, so the second wrote "over" the first's copy without having seen it, and
// the first change was lost. The list now goes through jsonFile, the one way the other small files are changed.
// Run: node --test test/review-installed.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FileSystem } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';
import { StoreError, type Store } from '../src/store/store.ts';
import { changeInstalled, INSTALLED_PATH, readInstalled } from '../src/shell/installed.ts';

test('T-shell-17: two quick changes in one tab keep both', async () => {
  // Reads that take a moment, as a real server's do, in a few patterns: the two changes then overlap in different ways.
  for (const ms of [0, 1, 3, 5]) {
    const inner = new MemoryStore();
    let n = 0;
    const store: Store = {
      label: 'test',
      get: async k => (await new Promise(r => setTimeout(r, (n++ % 3) * ms)), inner.get(k)),
      commit: ops => inner.commit(ops),
    };
    const fs = new FileSystem(store);
    await changeInstalled(fs, ids => void ids.add('sudoku'));
    await Promise.all([changeInstalled(fs, ids => void ids.add('chess')), changeInstalled(fs, ids => void ids.add('officeprinter'))]);
    assert.deepEqual((await readInstalled(fs)).sort(), ['chess', 'officeprinter', 'sudoku'], `one of the two apps added was lost (reads taking up to ${ms} ms)`);
  }
});

test('T-shell-17: two quick changes in one tab keep both when there is no list yet', async () => {
  const fs = new FileSystem(new MemoryStore());
  await Promise.all([changeInstalled(fs, ids => void ids.add('chess')), changeInstalled(fs, ids => void ids.add('officeprinter'))]);
  assert.deepEqual((await readInstalled(fs)).sort(), ['chess', 'officeprinter']);
});

test('T-shell-17: two tabs adding different apps at the same moment keep both', async () => {
  const store = new MemoryStore();
  const a = new FileSystem(store);
  const b = new FileSystem(store);
  await Promise.all([changeInstalled(a, ids => void ids.add('chess')), changeInstalled(b, ids => void ids.add('officeprinter'))]);
  assert.deepEqual((await readInstalled(a)).sort(), ['chess', 'officeprinter']);
});

test('T-shell-17: an add and a remove in one tab both land', async () => {
  const fs = new FileSystem(new MemoryStore());
  await changeInstalled(fs, ids => void ids.add('chess'));
  await Promise.all([changeInstalled(fs, ids => void ids.delete('chess')), changeInstalled(fs, ids => void ids.add('officeprinter'))]);
  assert.deepEqual(await readInstalled(fs), ['officeprinter']);
});

test('T-shell-17: a list that cannot be read just now is not changed, and a damaged one is kept aside first', async () => {
  const inner = new MemoryStore();
  let off = false;
  const store: Store = { label: 'test', get: k => (off ? Promise.reject(new StoreError('The server could not be reached.')) : inner.get(k)), commit: ops => inner.commit(ops) };
  const fs = new FileSystem(store);
  await changeInstalled(fs, ids => void ids.add('chess'));
  off = true;
  await assert.rejects(changeInstalled(fs, ids => void ids.add('officeprinter')), StoreError);
  off = false;
  assert.deepEqual(await readInstalled(fs), ['chess']);
  await fs.writeText(INSTALLED_PATH, '{not json', { hidden: true });
  assert.deepEqual(await changeInstalled(fs, ids => void ids.add('officeprinter')), ['officeprinter']);
  const kept = (await fs.list('/System', true)).filter(e => /^apps\.damaged-\d{4}-\d\d-\d\d-\d{6}\.json$/.test(e.name));
  assert.equal(kept.length, 1, 'the damaged list was not kept beside it');
  assert.equal(await fs.readText(`/System/${kept[0].name}`), '{not json');
});
