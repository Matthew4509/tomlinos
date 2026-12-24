// Shell and files, round 4 minor faults: names that Windows treats as one letter are one name here too (SHL4-P2-1), and
// a settings file whose record is gone does not block every later settings save (SHL4-P2-2).
import test from 'node:test';
import assert from 'node:assert/strict';
import { FileSystem } from '../src/fs/fs.ts';
import { nameKey, uniqueName } from '../src/fs/names.ts';
import { MemoryStore } from '../src/store/memory-store.ts';
import { Session } from '../src/shell/session.ts';

// Session uses window.setTimeout for its short wait before a save.
(globalThis as any).window ??= globalThis;

async function setup() {
  const store = new MemoryStore();
  const fs = new FileSystem(store);
  await fs.list('/');
  return { store, fs };
}

// ---- SHL4-P2-1 ---------------------------------------------------------------------------------------------------

test('SHL4-P2-1: final sigma and sigma, long s and s, are one name (as Windows sees them)', () => {
  assert.equal(nameKey('\u03c2.txt'), nameKey('\u03c3.txt'));
  assert.equal(nameKey('\u03a3.txt'), nameKey('\u03c2.txt'));
  assert.equal(nameKey('\u017f.txt'), nameKey('s.txt'));
  assert.equal(nameKey('\u017f.txt'), nameKey('S.TXT'));
  assert.equal(nameKey('\u039f\u0394\u039f\u03a3'), nameKey('\u03bf\u03b4\u03bf\u03c2'), 'a Greek word in capitals and in small letters');
});

test('SHL4-P2-1: letters Windows keeps apart stay apart, and plain names compare as before', () => {
  assert.notEqual(nameKey('stra\u00dfe.txt'), nameKey('strasse.txt'), 'sharp s is not ss on Windows');
  assert.equal(nameKey('Report.TXT'), 'report.txt');
  assert.equal(nameKey('System'), 'system');
  assert.equal(nameKey('Cafe\u0301'), nameKey('caf\u00c9'), 'one spelling of an accent or the other');
});

test('SHL4-P2-1: a second file named with the other sigma is refused, and a copy of one gets a new name', async () => {
  const { fs } = await setup();
  await fs.writeText('/Documents/\u03c3.txt', 'a');
  await assert.rejects(fs.writeText('/Documents/\u03c2.txt', 'b', { mustBeNew: true }));
  assert.equal((await fs.list('/Documents')).length, 1);
  assert.equal(uniqueName('\u017f.txt', ['s.txt']), '\u017f (2).txt');
});

test('SHL4-P2-1: two names already side by side from before can each still be opened by their own name', async () => {
  const { store, fs } = await setup();
  // A folder written by an older version, holding both sigmas.
  await fs.writeText('/Documents/\u03c3.txt', 'small');
  const docs = (await fs.stat('/Documents'))!;
  const rec = (await store.get(docs.id))!;
  const folder = JSON.parse(new TextDecoder().decode(rec.data));
  const first = folder.entries[0];
  const second = { ...first, name: '\u03c2.txt', id: crypto.randomUUID() };
  await store.commit([
    { op: 'put', key: second.id, expect: '', data: new TextEncoder().encode('final') },
    { op: 'put', key: docs.id, expect: rec.version, data: new TextEncoder().encode(JSON.stringify({ ...folder, entries: [first, second] })) },
  ]);
  fs.forgetAll();
  assert.equal(await fs.readText('/Documents/\u03c3.txt'), 'small');
  assert.equal(await fs.readText('/Documents/\u03c2.txt'), 'final');
});

// ---- SHL4-P2-2 ---------------------------------------------------------------------------------------------------

test('SHL4-P2-2: a settings file whose record is missing (store-check "missing") does not block every later settings save', async () => {
  const { store, fs } = await setup();
  await fs.ensureFolder('/System', { hidden: true });
  await fs.writeText('/System/session.json', '{"v":1}', { hidden: true });
  const id = (await fs.stat('/System/session.json'))!.id;
  await store.commit([{ op: 'del', key: id, expect: '*' }]);
  const s = new Session(fs);
  let err: unknown = null;
  s.onSaveError = e => (err = e);
  await s.load();
  s.data.theme = 'dark';
  await s.flush();
  assert.equal(err, null, 'settings can never be saved: ' + String((err as any)?.message));
  const saved = JSON.parse(await fs.readText('/System/session.json'));
  assert.equal(saved.theme, 'dark');
  // And the next change saves too.
  s.data.bin.days = 7;
  await s.flush();
  assert.equal(err, null);
  assert.equal(JSON.parse(await fs.readText('/System/session.json')).bin.days, 7);
});

test('SHL4-P2-2: a settings file that cannot be read just now (server busy) is still never written over', async () => {
  const { store, fs } = await setup();
  await fs.ensureFolder('/System', { hidden: true });
  await fs.writeText('/System/session.json', JSON.stringify({ v: 1, theme: 'light' }), { hidden: true });
  const s = new Session(fs);
  let err: unknown = null;
  s.onSaveError = e => (err = e);
  await s.load();
  const id = (await fs.stat('/System/session.json'))!.id;
  const real = store.get.bind(store);
  store.get = async (key: string) => {
    if (key === id) throw Object.assign(new Error('server busy'), { status: 503 });
    return real(key);
  };
  s.data.theme = 'dark';
  await s.flush();
  store.get = real;
  assert.notEqual(err, null, 'a busy read was taken as a missing file');
  assert.equal(JSON.parse(await fs.readText('/System/session.json')).theme, 'light');
});

test('SHL4-P2-2: an app settings file whose record is missing can be changed again (the same for every small file of the desktop)', async () => {
  const { settingsFile } = await import('../src/shell/jsonfile.ts');
  const { store, fs } = await setup();
  const file = settingsFile(fs, '/System/p2-check.json');
  await file.keep({ a: 1 });
  const id = (await fs.stat('/System/p2-check.json'))!.id;
  await store.commit([{ op: 'del', key: id, expect: '*' }]);
  assert.deepEqual(await file.keep({ b: 2 }), { b: 2 });
  assert.deepEqual(JSON.parse(await fs.readText('/System/p2-check.json')), { b: 2 });
});
