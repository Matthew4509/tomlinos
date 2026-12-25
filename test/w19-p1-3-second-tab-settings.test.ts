// W19-P1-3: a second tab takes up the background and the Settings values (Recycle Bin days and limit, clearing AI
// chats) another tab saved, when told the settings changed, instead of keeping the old ones until it is reloaded. A
// value changed in this tab and not yet saved stays this tab's.
// Run: node --test test/w19-p1-3-second-tab-settings.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FileSystem } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';
import { Session } from '../src/shell/session.ts';

// The session's save timer is the page's (window.setTimeout).
(globalThis as { window?: unknown }).window ??= globalThis;

async function twoTabs() {
  const store = new MemoryStore();
  const a = new Session(new FileSystem(store));
  const b = new Session(new FileSystem(store));
  await a.load();
  await b.load();
  return { a, b };
}

test('W19-P1-3: the other tab takes up the background, the bin days and limit, and the AI rule saved in this one', async () => {
  const { a, b } = await twoTabs();
  a.data.wallpaper = { kind: 'colour', value: '#2f7f86' };
  a.data.bin.days = 45;
  a.data.bin.limitMb = 512;
  a.data.aiHistoryDays = 7;
  await a.flush();
  const taken = await b.adoptSettings();
  assert.deepEqual([...(taken ?? [])].sort(), ['aiHistoryDays', 'bin.days', 'bin.limitMb', 'wallpaper']);
  assert.deepEqual(b.data.wallpaper, { kind: 'colour', value: '#2f7f86' });
  assert.equal(b.data.bin.days, 45);
  assert.equal(b.data.bin.limitMb, 512);
  assert.equal(b.data.aiHistoryDays, 7);
  // Taken up, not changed here: B's next save of something else does not count them as B's own changes.
  b.data.theme = b.data.theme === 'xfce' ? 'flat' : 'xfce';
  await b.flush();
  a.data.bin.days = 60;
  await a.flush();
  assert.ok((await b.adoptSettings())?.includes('bin.days'));
  assert.equal(b.data.bin.days, 60);
});

test('W19-P1-3: a value changed in this tab and not yet saved is kept, not taken over by the other tab', async () => {
  const { a, b } = await twoTabs();
  a.data.bin.days = 45;
  await a.flush();
  b.data.bin.days = 10;
  const taken = await b.adoptSettings();
  assert.ok(!taken?.includes('bin.days'));
  assert.equal(b.data.bin.days, 10);
});
