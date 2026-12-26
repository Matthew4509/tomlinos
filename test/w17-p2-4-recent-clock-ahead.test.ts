// W17-P2-4: the Panel's Recent files and pad list sort a saved time ahead of the clock here as now, so a file saved on a
// device a year fast sorts beside today's rather than on top for a year, and its date shows its year, so the wrong
// date can be seen. Nothing stored changes. No browser needed.
// Run: node --test test/w17-p2-4-recent-clock-ahead.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FileSystem } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';
import { newestFirst, savedWhen } from '../src/apps/panel/saved-time.ts';
import { listPads, PAD_FOLDER } from '../src/apps/panel/scratchpad.ts';

const DAY = 86_400_000;

test('W17-P2-4: a file dated a year ahead sorts as now, beside today\'s, not above it for a year', () => {
  const now = Date.UTC(2026, 11, 26, 12);
  const files = [
    { name: 'yesterday.txt', modified: now - DAY },
    { name: 'from-a-fast-device.txt', modified: now + 365 * DAY },
    { name: 'an-hour-ago.txt', modified: now - 3_600_000 },
  ];
  assert.deepEqual(newestFirst(files, f => f.modified, now).map(f => f.name), ['from-a-fast-device.txt', 'an-hour-ago.txt', 'yesterday.txt']);
  // A minute later, a file saved just now (truly) is above the one "from next year".
  const later = now + 60_000;
  const withNew = [...files, { name: 'just-saved.txt', modified: later }];
  assert.equal(newestFirst(withNew, f => f.modified, later)[0].name, 'from-a-fast-device.txt', 'a tie keeps the list order');
  assert.equal(newestFirst([withNew[3], ...files], f => f.modified, later)[0].name, 'just-saved.txt');
  assert.equal(files[1].modified, now + 365 * DAY, 'nothing stored changes');
});

test('W17-P2-4: the date shows its year when it is not this year, ahead or behind, and not when it is', () => {
  const now = new Date(2026, 11, 26, 12);
  assert.match(savedWhen(new Date(2027, 2, 16, 8).getTime(), now), /2027/);
  assert.match(savedWhen(new Date(2025, 2, 16, 8).getTime(), now), /2025/);
  assert.doesNotMatch(savedWhen(new Date(2026, 2, 16, 8).getTime(), now), /2026/);
});

test('W17-P2-4: the pad list counts a pad from a fast device as now', async () => {
  const fs = new FileSystem(new MemoryStore());
  await fs.ensureFolder(PAD_FOLDER);
  await fs.writeText(`${PAD_FOLDER}/old.txt`, 'a');
  await fs.writeText(`${PAD_FOLDER}/ahead.txt`, 'b');
  await fs.writeText(`${PAD_FOLDER}/new.txt`, 'c');
  const realNow = Date.now();
  // Both ahead of the clock here (one a year, one a minute): both count as now, so the list's own order stands between
  // them, rather than the one a year ahead always on top.
  const at = { 'old.txt': realNow - 10 * DAY, 'ahead.txt': realNow + 365 * DAY, 'new.txt': realNow + 60_000 };
  const order = ['new.txt', 'ahead.txt', 'old.txt'];
  const list = fs.list.bind(fs);
  fs.list = (async (path: string, hidden?: boolean) => (await list(path, hidden)).map(e => ({ ...e, modified: at[e.name as keyof typeof at] ?? e.modified })).sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name))) as typeof fs.list;
  const names = (await listPads(fs)).map(p => p.name);
  assert.deepEqual(names, ['new.txt', 'ahead.txt', 'old.txt']);
});

test('W17-P2-4: the Panel sorts and shows Recent files and pads through the shared helper', () => {
  const src = readFileSync(new URL('../src/apps/panel.ts', import.meta.url), 'utf8');
  assert.match(src, /newestFirst\(found/);
  assert.doesNotMatch(src, /b\.entry\.modified - a\.entry\.modified/);
  assert.doesNotMatch(src, /new Date\((?:p|entry)\.modified\)\.toLocaleString/);
});
