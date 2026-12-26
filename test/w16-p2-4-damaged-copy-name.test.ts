// W16-P2-4: a damaged file's kept copy is named by a date and time a person can read ("Projects.damaged-2026-12-26-
// 140502.json"), from one shared helper (damagedName), at every place the page sets one aside: a JSON file
// (keepDamaged, used by My Projects and the Recycle Bin), the desktop settings, the calendar settings and a damaged
// folder record. Two set aside in one second do not clash. No browser needed.
// Run: node --test test/w16-p2-4-damaged-copy-name.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FileSystem, PART_ENTRIES } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';
import { damagedName } from '../src/fs/names.ts';
import { keepDamaged } from '../src/shell/jsonfile.ts';

const STAMP = /\.damaged-\d{4}-\d\d-\d\d-\d{6}(?: \(\d+\))?\.json$/;

test('W16-P2-4: the name holds the local date and time, to the second', () => {
  assert.equal(damagedName('Projects', new Date(2026, 11, 26, 14, 5, 2)), 'Projects.damaged-2026-12-26-140502.json');
  assert.equal(damagedName('session', new Date(2027, 0, 3, 9, 0, 0)), 'session.damaged-2027-01-03-090000.json');
});

test('W16-P2-4: a kept copy of My Projects is named by date, and two in one second do not clash', async () => {
  const fs = new FileSystem(new MemoryStore());
  const one = await keepDamaged(fs, '/Documents/Projects.json', '{"cut', false);
  const two = await keepDamaged(fs, '/Documents/Projects.json', '{"cut again', false);
  assert.match(one, /^\/Documents\/Projects\.damaged-\d{4}-\d\d-\d\d-\d{6}\.json$/);
  assert.match(two, STAMP);
  assert.notEqual(one, two);
  assert.equal(await fs.readText(one), '{"cut');
  assert.equal(await fs.readText(two), '{"cut again');
});

test('W16-P2-4: a hidden System file kept aside stays hidden, by date', async () => {
  const fs = new FileSystem(new MemoryStore());
  const kept = await keepDamaged(fs, '/System/session.json', 'x', true);
  assert.match(kept, /^\/System\/session\.damaged-\d{4}-\d\d-\d\d-\d{6}\.json$/);
  assert.equal((await fs.list('/System')).length, 0, 'hidden from an ordinary list');
});

test('W16-P2-4: a damaged part of a big folder is kept beside the folder by date', async () => {
  const mem = new MemoryStore();
  const fs = new FileSystem(mem);
  await fs.mkdir('/Documents/big');
  await fs.writeFiles('/Documents/big', Array.from({ length: PART_ENTRIES + 50 }, (_, i) => ({ name: `f${i}.txt`, data: new Uint8Array(1) })));
  const key = (await fs.stat('/Documents/big'))!.id;
  const head = JSON.parse(new TextDecoder().decode((await mem.get(key))!.data));
  const part = (await mem.get(head.parts[0]))!;
  await mem.commit([{ op: 'put', key: head.parts[0], expect: part.version, data: part.data.subarray(0, part.data.length - 300) }]);
  fs.forgetAll();
  const mended = await fs.mendFolder('/Documents/big');
  assert.ok(mended);
  assert.match(mended.keptAs, /^\/Documents\/big\.damaged-\d{4}-\d\d-\d\d-\d{6}\.json$/);
});

test('W16-P2-4: no page code makes a damaged name from a raw clock number any more', () => {
  for (const file of ['src/shell/jsonfile.ts', 'src/shell/session.ts', 'src/apps/calendar.ts', 'src/fs/fs.ts']) {
    const src = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /damaged-\$\{Date\.now\(\)\}/, file);
  }
});
