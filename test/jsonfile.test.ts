// jsonFile and settingsFile (src/shell/jsonfile.ts): the one way to change a small /System file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FileSystem } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';
import { jsonFile, settingsFile } from '../src/shell/jsonfile.ts';

/** A store whose record `failKey` cannot be read just now (a server hiccup), as a network error, not "not there". */
function flakyFs() {
  const mem = new MemoryStore();
  const state = { failKey: '' };
  const store = {
    label: 'flaky',
    get: (key: string) => (key === state.failKey ? Promise.reject(new Error('The server is busy.')) : mem.get(key)),
    commit: (ops: Parameters<MemoryStore['commit']>[0]) => mem.commit(ops),
  };
  return { fs: new FileSystem(store as never), state };
}

const list = (fs: FileSystem) => jsonFile<{ items: string[] }>(fs, '/System/list.json', raw => {
  const r = raw as { items?: unknown };
  return r && Array.isArray(r.items) ? { items: r.items.filter((i): i is string => typeof i === 'string') } : null;
}, () => ({ items: [] }), { mend: text => ({ items: [...text.matchAll(/"([a-z]+)",/g)].map(m => m[1]) }) });

test('a missing file reads as empty, and the first change makes /System and a hidden file', async () => {
  const fs = new FileSystem(new MemoryStore());
  const file = list(fs);
  assert.deepEqual(await file.load(), { items: [] });
  await file.change(v => void v.items.push('a'));
  assert.deepEqual(JSON.parse(await fs.readText('/System/list.json')), { items: ['a'] });
  assert.equal((await fs.stat('/System/list.json'))?.hidden, true);
});

test('a file that cannot be read just now is never written over; showing it gives empty', async () => {
  const { fs, state } = flakyFs();
  const file = settingsFile(fs, '/System/app.json');
  await file.keep({ look: 'modern', spell: true });
  state.failKey = (await fs.stat('/System/app.json'))!.id;
  assert.deepEqual(await file.load(), {});
  await assert.rejects(file.read(), /busy/);
  await assert.rejects(file.keep({ look: 'classic' }), /busy/);
  state.failKey = '';
  assert.deepEqual(await file.read(), { look: 'modern', spell: true });
});

test('a damaged file is kept aside under another name, and what can be read of it is kept', async () => {
  const fs = new FileSystem(new MemoryStore());
  await fs.ensureFolder('/System');
  await fs.writeText('/System/list.json', '{"items":["old","older","cut', { hidden: true });
  const file = list(fs);
  assert.deepEqual(await file.load(), { items: ['old', 'older'] });
  await file.change(v => void v.items.push('new'));
  assert.deepEqual((await file.read()).items, ['old', 'older', 'new']);
  const aside = (await fs.list('/System', true)).filter(e => /^list\.damaged-\d{4}-\d\d-\d\d-\d{6}\.json$/.test(e.name));
  assert.equal(aside.length, 1);
  assert.equal(await fs.readText(`/System/${aside[0].name}`), '{"items":["old","older","cut');
});

test("JSON that is not this file's counts as damaged too (a list where an object belongs)", async () => {
  const fs = new FileSystem(new MemoryStore());
  await fs.ensureFolder('/System');
  await fs.writeText('/System/app.json', '[1,2,3]', { hidden: true });
  const file = settingsFile(fs, '/System/app.json');
  assert.deepEqual(await file.keep({ a: 1 }), { a: 1 });
  assert.ok((await fs.list('/System', true)).some(e => e.name.startsWith('app.damaged-')));
});

test('two windows keeping different settings at once keep both', async () => {
  const fs = new FileSystem(new MemoryStore());
  const one = settingsFile(fs, '/System/app.json');
  const two = settingsFile(fs, '/System/app.json');
  await one.keep({ first: 0 });
  await Promise.all([one.keep({ look: 'modern' }), two.keep({ toolbars: [1, 2] }), one.keep({ spell: false })]);
  assert.deepEqual(await one.read(), { first: 0, look: 'modern', toolbars: [1, 2], spell: false });
});

test('two windows making the file at once keep both', async () => {
  const fs = new FileSystem(new MemoryStore());
  await Promise.all([list(fs).change(v => void v.items.push('a')), list(fs).change(v => void v.items.push('b'))]);
  assert.deepEqual((await list(fs).read()).items.sort(), ['a', 'b']);
});

test("Recycle Bin: a list cut short keeps every item's origin (whole lines, then each slot's own note), and a copy of it is set aside", async () => {
  const { RecycleBin } = await import('../src/shell/trash.ts');
  const fs = new FileSystem(new MemoryStore());
  const bin = new RecycleBin(fs);
  await fs.ensureFolder('/Documents/Letters');
  await fs.writeText('/Documents/Letters/old.txt', 'old');
  await fs.writeText('/Documents/Letters/older.txt', 'older');
  await bin.put(['/Documents/Letters/old.txt']);
  await bin.put(['/Documents/Letters/older.txt']);
  const text = await fs.readText('/System/trash.json');
  // Cut inside the second line: the first is whole.
  await fs.writeText('/System/trash.json', text.slice(0, text.lastIndexOf('"from"')));
  await fs.writeText('/Documents/new.txt', 'new');
  await bin.put(['/Documents/new.txt']);
  const from = Object.fromEntries((await bin.list()).map(i => [i.name, i.from]));
  assert.equal(from['old.txt'], '/Documents/Letters/old.txt');
  assert.equal(from['new.txt'], '/Documents/new.txt');
  assert.equal(from['older.txt'], '/Documents/Letters/older.txt', "the line cut off is found in its slot's note");
  // Restoring goes back to where the note says, not to Documents.
  const older = (await bin.list()).find(i => i.name === 'older.txt')!;
  const { restored } = await bin.restore([older.slot]);
  assert.deepEqual(restored, [{ name: 'older.txt', to: '/Documents/Letters', fallback: false, unknown: false, renamed: false }]);
  assert.ok(!(await fs.list('/System/Trash', true)).some(e => e.name === `${older.slot}.json`), 'its note went with it');
  assert.ok((await fs.list('/System', true)).some(e => e.name.startsWith('trash.damaged-')));
});

test('Chat: a key file that cannot be read just now is never replaced by new keys (they would lose every sealed message)', async () => {
  const { ChatSession, KEY_PATH } = await import('../src/apps/chat/session.ts');
  const { fs, state } = flakyFs();
  await fs.ensureFolder('/System');
  await fs.writeText(KEY_PATH, '{"kty":"EC","crv":"P-256","x":"kept","y":"kept","d":"kept"}', { hidden: true });
  const before = (await fs.stat(KEY_PATH))!.id;
  state.failKey = before;
  const shell = { fs, account: { api: { base: '/api/auth.php' } }, lockChanged: { on() {} } };
  await assert.rejects(ChatSession.for(shell as never).start(), /busy/);
  state.failKey = '';
  assert.equal((await fs.stat(KEY_PATH))!.id, before, 'the key file was not written over');
});
