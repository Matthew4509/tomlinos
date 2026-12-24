// Recycle Bin, L8 (SHL4-P1-1): a Recycle Bin whose folder record was damaged (cut short) was listed as empty with a
// count of 0, and the next delete failed with "That name is kept for the desktop itself". Now the damaged record is
// kept aside as a file beside it, every item that can still be read from it is put back and shown, and the person is
// told in plain words. Nothing the damaged record pointed to is deleted.
// Run: node --test test/audit4-l8-bin-damaged.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FileSystem, FolderDamaged } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';
import { RecycleBin, TRASH_DIR } from '../src/shell/trash.ts';

const utf8 = new TextEncoder();
const text = new TextDecoder();

async function setup() {
  const mem = new MemoryStore();
  const fs = new FileSystem(mem);
  const said: string[] = [];
  const bin = new RecycleBin(fs, { onMended: words => void said.push(words) });
  for (const n of ['a', 'b', 'c']) {
    await fs.writeText(`/Documents/${n}.txt`, `text of ${n}`);
    await bin.put([`/Documents/${n}.txt`]);
  }
  const trash = (await fs.stat(TRASH_DIR))!;
  const record = (await mem.get(trash.id))!;
  /** Writes these bytes over the bin's folder record, as a cut-off save or a disk fault would leave it. */
  const damage = async (bytes: string) => {
    await mem.commit([{ op: 'put', key: trash.id, expect: record.version, data: utf8.encode(bytes) }]);
    fs.forgetAll();
  };
  return { mem, fs, bin, said, whole: text.decode(record.data), damage };
}

test('L8 SHL4-P1-1: a cut-short bin record shows every item that can still be read, not an empty bin', async () => {
  const { mem, fs, bin, said, whole, damage } = await setup();
  // Cut inside the last item's own note, after the third slot folder's entry: all three slots are still named whole.
  const cut = whole.slice(0, whole.lastIndexOf('{"name"') + 20);
  const before = mem.size;
  await damage(cut);
  const items = await bin.list();
  assert.deepEqual(items.map(i => i.name).sort(), ['a.txt', 'b.txt', 'c.txt']);
  assert.equal(said.length, 1, 'the person is told once');
  assert.match(said[0], /Recycle Bin/);
  assert.match(said[0], /damaged/);
  assert.match(said[0], /3 items/);
  // The damaged copy is kept beside it, whole, under a name that says so.
  const kept = (await fs.list('/System', true)).find(e => e.name.startsWith('Trash.damaged-'));
  assert.ok(kept, 'the damaged record is kept aside');
  assert.equal(kept.hidden, true, 'kept hidden, as the bin itself is');
  assert.equal(await fs.readText(`/System/${kept.name}`), cut);
  assert.match(said[0], new RegExp(kept.name.replace(/\./g, '\\.')));
  // Nothing was deleted: the store gained only the kept copy.
  assert.equal(mem.size, before + 1);
  // The bin works again: count, restore, and a new delete.
  assert.equal(await bin.count(), 3);
  const c = items.find(i => i.name === 'c.txt')!;
  const { restored, failures } = await bin.restore([c.slot]);
  assert.deepEqual(failures, []);
  assert.equal(restored[0].to, '/Documents');
  assert.equal(await fs.readText('/Documents/c.txt'), 'text of c');
  await fs.writeText('/Documents/d.txt', 'd');
  assert.deepEqual((await bin.put(['/Documents/d.txt'])).failures, []);
  assert.equal(said.length, 1, 'a mended bin is not mended again');
});

test('L8 SHL4-P1-1: an item whose entry was cut part-way is still found by its name and record', async () => {
  const { bin, whole, damage } = await setup();
  // Cut inside the third slot folder's entry, just after its id: the slot is still known.
  const third = whole.indexOf('{"name"', whole.indexOf('{"name"', whole.indexOf('{"name"', whole.indexOf('{"name"', whole.indexOf('{"name"') + 1) + 1) + 1) + 1);
  const cut = whole.slice(0, whole.indexOf('"kind"', third) + 16);
  await damage(cut);
  assert.deepEqual((await bin.list()).map(i => i.name).sort(), ['a.txt', 'b.txt', 'c.txt']);
});

test('L8 SHL4-P1-1: a record with nothing left to read says so, keeps the copy, and deletes nothing', async () => {
  const { mem, fs, bin, said, damage } = await setup();
  const before = mem.size;
  await damage('{"v":1,"entr');
  assert.deepEqual(await bin.list(), []);
  assert.equal(said.length, 1);
  assert.match(said[0], /none of it could be read/);
  assert.match(said[0], /Trash\.damaged-/);
  assert.equal(mem.size, before + 1, 'every record the damaged list named is still kept');
  await fs.writeText('/Documents/e.txt', 'e');
  assert.deepEqual((await bin.put(['/Documents/e.txt'])).failures, [], 'deleting works again');
  assert.equal(await bin.count(), 1);
});

test('L8 SHL4-P1-1 sibling: a path inside a damaged folder is "damaged", never "not there"', async () => {
  const { fs, damage } = await setup();
  await damage('{"v":1,');
  await assert.rejects(fs.stat(`${TRASH_DIR}/anything`), FolderDamaged);
  await assert.rejects(fs.list(TRASH_DIR, true), FolderDamaged);
  // A folder that is fine needs no mending.
  assert.equal(await fs.mendFolder('/Documents'), null);
});
