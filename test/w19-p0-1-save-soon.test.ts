// W19-P0-1 with W23-P1-5: a setting changed just before a reload was lost, as every change waited 800 ms. The Recycle
// Bin and lock rules are now written at once, one-off choices (pins, colours, lists) after about 150 ms, and the page
// asks before it is left while one of those is not on the server yet. Bursts (icon places, window sizes) still wait.
// Run: node --test test/w19-p0-1-save-soon.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FileSystem } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';
import { Session, SESSION_PATH } from '../src/shell/session.ts';

const g = globalThis as unknown as { window?: unknown };
if (!('window' in g)) g.window = globalThis;
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
const saved = async (fs: FileSystem) => ((await fs.stat(SESSION_PATH)) ? JSON.parse(await fs.readText(SESSION_PATH)) : null);
const read = (file: string) => readFileSync(join(import.meta.dirname, '..', file), 'utf8');

async function fresh() {
  const fs = new FileSystem(new MemoryStore());
  const s = new Session(fs);
  await s.load();
  return { fs, s };
}

test('a Recycle Bin rule is written at once, with no wait, and the page asks on leaving until it is', async () => {
  const { fs, s } = await fresh();
  s.data.bin.days = 60;
  const done = s.saveNow();
  assert.equal(s.unsavedChoice, true, 'asked about while the write is on its way');
  await done;
  assert.equal((await saved(fs))?.bin.days, 60);
  assert.equal(s.unsavedChoice, false, 'no question once it is on the server');
});

test('a one-off choice (a pin) is written within about 150 ms, and asked about until then', async () => {
  const { fs, s } = await fresh();
  s.data.pinned = ['explorer', 'write'];
  s.touchSoon();
  assert.equal(s.unsavedChoice, true);
  await wait(400);
  assert.deepEqual((await saved(fs))?.pinned, ['explorer', 'write'], 'written well inside the old 800 ms wait');
  assert.equal(s.unsavedChoice, false);
});

test('an icon place still waits for the burst to end, and never asks before leaving', async () => {
  const { fs, s } = await fresh();
  s.data.icons['f:Notes.txt'] = [2, 3];
  s.touch();
  assert.equal(s.unsavedChoice, false, 'icon places never raise the leave question');
  await wait(300);
  assert.equal(await saved(fs), null, 'not yet written: still inside the 800 ms wait');
  await wait(800);
  assert.deepEqual((await saved(fs))?.icons['f:Notes.txt'], [2, 3]);
});

test('an icon drag right after a one-off choice does not hold the choice back', async () => {
  const { fs, s } = await fresh();
  s.data.theme = 'dark';
  s.touchSoon();
  s.data.icons['f:a.txt'] = [1, 1];
  s.touch();
  await wait(400);
  assert.equal((await saved(fs))?.theme, 'dark');
});

test('a setting that could not be read at the start never asks on leaving (nothing will be written)', async () => {
  const { s } = await fresh();
  (s as unknown as { unread: unknown }).unread = new Error('out of reach');
  s.data.theme = 'dark';
  await s.saveNow();
  assert.equal(s.unsavedChoice, false);
});

test('the callers: bin and lock rules save at once, pins, theme, background and folder views soon, and leaving asks', () => {
  const settings = read('src/apps/settings.ts');
  assert.equal((settings.match(/else void shell\.session\.saveNow\(\);/g) ?? []).length, 2, 'the bin rule and its days');
  assert.match(settings, /bin\.limitMb = n;\s*void shell\.session\.saveNow\(\);/);
  assert.match(read('src/shell/saverform.ts'), /function kept[^}]*void shell\.session\.saveNow\(\);/);
  assert.match(read('src/shell/startmenu.ts'), /shell\.session\.data\.pinned = ids;\s*shell\.session\.touchSoon\(\);/);
  const shell = read('src/shell/shell.ts');
  assert.match(shell, /this\.session\.data\.theme = theme;\s*this\.session\.touchSoon\(\);/);
  assert.match(shell, /this\.session\.data\.wallpaper = wallpaper;\s*this\.session\.touchSoon\(\);/);
  assert.match(shell, /savePrefs: \(appId, prefs\) => \{\s*this\.session\.data\.windows\[appId\] = prefs;\s*this\.session\.touch\(\);/, 'window sizes stay a burst');
  assert.match(shell, /hasUnsaved\(\) \|\| shell\.session\.unsavedChoice/);
});
