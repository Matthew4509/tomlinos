// Gap 4: a basic file version history. Saving over a file keeps the copy from before as an earlier version (at most one
// per file per 10 minutes, the last 10, none older than 30 days); rename, move and the Recycle Bin keep them; deleting
// for good takes them; Restore and Delete version; encrypted files' versions stay sealed; a full store still saves.
// Run: node --test test/gap4-versions.test.ts
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { FileSystem, VERSION_GAP, VERSION_MAX_AGE, VERSIONS_KEPT, versionsOf } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';
import { EncryptedStore } from '../src/store/encrypted-store.ts';
import type { ServerStore } from '../src/store/server-store.ts';
import { isSealed, newFileKey } from '../src/auth/vault.ts';
import { RecycleBin } from '../src/shell/trash.ts';
import { StoreError, type StoreOp } from '../src/store/store.ts';
import { versionName } from '../src/shell/actions.ts';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PHP, hasPhp } from './php-bin.ts';

const bytes = (s: string) => new TextEncoder().encode(s);
const text = (b: Uint8Array) => new TextDecoder().decode(b);
const MIN = 60_000;

/** A clock the test moves on by hand. */
function clock(start = Date.UTC(2026, 11, 26, 9, 0)) {
  let now = start;
  mock.method(Date, 'now', () => now);
  return { step: (ms: number) => void (now += ms), get now() { return now; } };
}

test('saving over a file keeps the copy from before; a second save within 10 minutes does not make another', async t => {
  t.after(() => mock.restoreAll());
  const time = clock();
  const store = new MemoryStore();
  const fs = new FileSystem(store);
  await fs.writeText('/Documents/a.txt', 'one');
  time.step(MIN);
  await fs.writeText('/Documents/a.txt', 'two');
  let { versions } = await fs.versions('/Documents/a.txt');
  assert.equal(versions.length, 1);
  assert.equal(text(await fs.readVersion('/Documents/a.txt', versions[0].id)), 'one');
  const records = store.size;
  time.step(5 * MIN);
  await fs.writeText('/Documents/a.txt', 'three'); // autosave, 5 minutes on
  ({ versions } = await fs.versions('/Documents/a.txt'));
  assert.equal(versions.length, 1, 'within 10 minutes of the last kept copy: none more');
  assert.equal(store.size, records, 'the copy saved over within the gap is deleted, not left behind');
  time.step(VERSION_GAP);
  await fs.writeText('/Documents/a.txt', 'four');
  ({ versions } = await fs.versions('/Documents/a.txt'));
  assert.deepEqual(await Promise.all(versions.map(async v => text(await fs.readVersion('/Documents/a.txt', v.id)))), ['three', 'one']);
  assert.equal(await fs.readText('/Documents/a.txt'), 'four');
});

test('at most 10 versions; older than 30 days go when the file is next saved or listed', async t => {
  t.after(() => mock.restoreAll());
  const time = clock();
  const store = new MemoryStore();
  const fs = new FileSystem(store);
  await fs.writeText('/Documents/a.txt', 'v0');
  for (let i = 1; i <= 14; i++) {
    time.step(VERSION_GAP + MIN);
    await fs.writeText('/Documents/a.txt', `v${i}`);
  }
  let { versions } = await fs.versions('/Documents/a.txt');
  assert.equal(versions.length, VERSIONS_KEPT);
  assert.equal(text(await fs.readVersion('/Documents/a.txt', versions[9].id)), 'v4', 'the oldest went first');
  // Records: the 10 versions and the file itself are all that is kept of it.
  const base = new MemoryStore();
  const fresh = new FileSystem(base);
  await fresh.writeText('/Documents/a.txt', 'x');
  assert.equal(store.size, base.size + VERSIONS_KEPT);
  // 30 days on, listing takes them all away (and their records).
  time.step(VERSION_MAX_AGE + MIN);
  ({ versions } = await fs.versions('/Documents/a.txt'));
  assert.equal(versions.length, 0);
  assert.equal(store.size, base.size);
  assert.equal(await fs.readText('/Documents/a.txt'), 'v14');
});

test('rename and move keep the versions; a copy starts with none; deleting for good removes them', async t => {
  t.after(() => mock.restoreAll());
  const time = clock();
  const store = new MemoryStore();
  const fs = new FileSystem(store);
  await fs.writeText('/Documents/a.txt', 'one');
  time.step(VERSION_GAP + MIN);
  await fs.writeText('/Documents/a.txt', 'two');
  await fs.rename('/Documents/a.txt', 'b.txt');
  await fs.move(['/Documents/b.txt'], '/Desktop');
  const { versions } = await fs.versions('/Desktop/b.txt');
  assert.equal(versions.length, 1);
  assert.equal(text(await fs.readVersion('/Desktop/b.txt', versions[0].id)), 'one');
  await fs.copy(['/Desktop/b.txt'], '/Documents');
  assert.equal((await fs.versions('/Documents/b.txt')).versions.length, 0, 'a copy has no earlier versions of its own');
  await fs.remove(['/Documents/b.txt']);
  assert.equal(text(await fs.readVersion('/Desktop/b.txt', versions[0].id)), 'one', 'deleting the copy leaves the original\'s versions');
  const before = store.size;
  await fs.remove(['/Desktop/b.txt']);
  assert.equal(store.size, before - 2, 'the file and its version both went');
});

test('the Recycle Bin keeps the versions with the file; Restore brings them back; emptying it removes them', async t => {
  t.after(() => mock.restoreAll());
  const time = clock();
  const store = new MemoryStore();
  const fs = new FileSystem(store);
  const bin = new RecycleBin(fs);
  await fs.writeText('/Documents/a.txt', 'one');
  time.step(VERSION_GAP + MIN);
  await fs.writeText('/Documents/a.txt', 'two');
  const { slots } = await bin.put(['/Documents/a.txt']);
  await bin.restore(slots);
  const { versions } = await fs.versions('/Documents/a.txt');
  assert.equal(versions.length, 1);
  assert.equal(text(await fs.readVersion('/Documents/a.txt', versions[0].id)), 'one');
  const id = versions[0].id;
  const again = await bin.put(['/Documents/a.txt']);
  await bin.empty(again.slots);
  assert.equal(await store.get(id), null, 'emptying the bin took the version too');
});

test('Restore keeps the contents there now as a version, so it can be undone; Delete version deletes one', async t => {
  t.after(() => mock.restoreAll());
  const time = clock();
  const store = new MemoryStore();
  const fs = new FileSystem(store);
  await fs.writeText('/Documents/a.txt', 'one');
  time.step(VERSION_GAP + MIN);
  await fs.writeText('/Documents/a.txt', 'two');
  const [v] = (await fs.versions('/Documents/a.txt')).versions;
  const records = store.size;
  time.step(MIN); // Restore is not held back by the 10 minutes
  await fs.restoreVersion('/Documents/a.txt', v.id);
  assert.equal(await fs.readText('/Documents/a.txt'), 'one');
  assert.equal(store.size, records, 'nothing copied: the two records changed places');
  let { versions } = await fs.versions('/Documents/a.txt');
  assert.equal(versions.length, 1);
  assert.equal(text(await fs.readVersion('/Documents/a.txt', versions[0].id)), 'two');
  // Asked again after a lost answer: already done, nothing changes.
  await fs.restoreVersion('/Documents/a.txt', v.id);
  assert.equal(await fs.readText('/Documents/a.txt'), 'one');
  // Undo the restore.
  await fs.restoreVersion('/Documents/a.txt', versions[0].id);
  assert.equal(await fs.readText('/Documents/a.txt'), 'two');
  ({ versions } = await fs.versions('/Documents/a.txt'));
  await fs.deleteVersion('/Documents/a.txt', versions[0].id);
  assert.equal((await fs.versions('/Documents/a.txt')).versions.length, 0);
  assert.equal(await store.get(versions[0].id), null);
  await fs.deleteVersion('/Documents/a.txt', versions[0].id); // gone already: no error
  assert.equal(await fs.readText('/Documents/a.txt'), 'two');
});

test('the desktop\'s own files (System folder, hidden files) keep no versions', async t => {
  t.after(() => mock.restoreAll());
  const time = clock();
  const fs = new FileSystem(new MemoryStore());
  await fs.ensureFolder('/System', { hidden: true });
  await fs.writeText('/System/settings.json', '1');
  await fs.writeText('/Documents/.hidden', '1', { hidden: true });
  time.step(VERSION_GAP + MIN);
  await fs.writeText('/System/settings.json', '2');
  await fs.writeText('/Documents/.hidden', '2');
  assert.equal((await fs.versions('/System/settings.json')).versions.length, 0);
  assert.equal((await fs.versions('/Documents/.hidden')).versions.length, 0);
});

test('a save refused because storage is full is saved again without keeping a version; nothing is lost', async t => {
  t.after(() => mock.restoreAll());
  const time = clock();
  const store = new MemoryStore();
  const fs = new FileSystem(store);
  await fs.writeText('/Documents/a.txt', 'one');
  time.step(VERSION_GAP + MIN);
  // A store that is full whenever a commit would keep the old record (a put of a file record with no delete of one).
  const real = store.commit.bind(store);
  store.commit = async (ops: StoreOp[]) => {
    const dels = ops.filter(o => o.op === 'del').length;
    if (!dels) throw new StoreError('Your storage is full.', 507);
    return real(ops);
  };
  await fs.writeText('/Documents/a.txt', 'two');
  assert.equal(await fs.readText('/Documents/a.txt'), 'two');
  assert.equal((await fs.versions('/Documents/a.txt')).versions.length, 0);
});

test('a failed save keeps the file and its versions as they were; a lost answer does not make two versions', async t => {
  t.after(() => mock.restoreAll());
  const time = clock();
  const store = new MemoryStore();
  const fs = new FileSystem(store);
  await fs.writeText('/Documents/a.txt', 'one');
  time.step(VERSION_GAP + MIN);
  await fs.writeText('/Documents/a.txt', 'two');
  time.step(VERSION_GAP + MIN);
  const real = store.commit.bind(store);
  store.commit = async () => {
    throw new StoreError('The desktop\'s server could not be reached.', 0);
  };
  await assert.rejects(fs.writeText('/Documents/a.txt', 'three'));
  store.commit = real;
  assert.equal(await fs.readText('/Documents/a.txt'), 'two');
  const { versions } = await fs.versions('/Documents/a.txt');
  assert.equal(versions.length, 1);
  assert.equal(text(await fs.readVersion('/Documents/a.txt', versions[0].id)), 'one');
  // The commit lands but its answer is lost; the window saves again at once.
  store.commit = async ops => {
    await real(ops);
    throw new StoreError('The answer did not come.', 0);
  };
  await assert.rejects(fs.writeText('/Documents/a.txt', 'three'));
  store.commit = real;
  time.step(MIN);
  await fs.writeText('/Documents/a.txt', 'three');
  const after = (await fs.versions('/Documents/a.txt')).versions;
  assert.equal(after.length, 2, 'one version for "two", none for the save repeated after the lost answer');
  assert.deepEqual(await Promise.all(after.map(async v => text(await fs.readVersion('/Documents/a.txt', v.id)))), ['two', 'one']);
});

test('two windows saving one file at once: the version list stays whole', async t => {
  t.after(() => mock.restoreAll());
  const time = clock();
  const store = new MemoryStore();
  const a = new FileSystem(store);
  const b = new FileSystem(store);
  await a.writeText('/Documents/a.txt', 'one');
  await b.list('/Documents');
  time.step(VERSION_GAP + MIN);
  await Promise.all([a.writeText('/Documents/a.txt', 'from a'), b.writeText('/Documents/a.txt', 'from b')]);
  const { entry, versions } = await a.versions('/Documents/a.txt');
  const now = text(await a.readFile('/Documents/a.txt'));
  assert.ok(now === 'from a' || now === 'from b');
  assert.equal(versions.length, 1, 'the second save is within 10 minutes of the version the first kept');
  assert.equal(text(await a.readVersion('/Documents/a.txt', versions[0].id)), 'one');
  // Every record the folder names is there, and nothing is left that nothing names.
  for (const id of [entry.id, ...versionsOf(entry).map(v => v.id)]) assert.ok(await store.get(id));
  const fresh = new MemoryStore();
  await new FileSystem(fresh).writeText('/Documents/a.txt', 'x');
  assert.equal(store.size, fresh.size + 1);
});

test('an encrypted file\'s versions are sealed like every record; no plain text reaches the server', async t => {
  t.after(() => mock.restoreAll());
  const time = clock();
  const server = new MemoryStore();
  const inner = { label: 'test', get: (k: string) => server.get(k), getIfChanged: async (k: string, ver: string) => { const r = await server.get(k); return r && r.version === ver ? 'same' : r; }, commit: (ops: StoreOp[]) => server.commit(ops) } as unknown as ServerStore;
  const sealed = new EncryptedStore(inner);
  sealed.state = 'on';
  sealed.fileKey = await newFileKey();
  const fs = new FileSystem(sealed);
  await fs.writeText('/Documents/secret.txt', 'first secret words');
  time.step(VERSION_GAP + MIN);
  await fs.writeText('/Documents/secret.txt', 'second secret words');
  const { versions } = await fs.versions('/Documents/secret.txt');
  assert.equal(versions.length, 1);
  assert.equal(text(await fs.readVersion('/Documents/secret.txt', versions[0].id)), 'first secret words');
  const raw = await server.get(versions[0].id);
  assert.ok(raw && isSealed(raw.data), 'the version is sealed on the server');
  const root = await server.get('/');
  assert.ok(root && isSealed(root.data), 'the folder naming the versions is sealed too');
  await fs.restoreVersion('/Documents/secret.txt', versions[0].id);
  assert.equal(await fs.readText('/Documents/secret.txt'), 'first secret words');
});

test('a damaged folder mended keeps its files\' versions', async () => {
  const { mendFolderText } = await import('../src/fs/fs.ts');
  const id = '11111111-1111-4111-8111-111111111111';
  const v = '22222222-2222-4222-8222-222222222222';
  const textOf = JSON.stringify({ v: 1, entries: [{ name: 'a.txt', id, kind: 'file', size: 3, modified: 1, versions: [{ id: v, size: 2, modified: 0, kept: 1 }] }] });
  const [entry] = mendFolderText(textOf.slice(0, -2));
  assert.equal(versionsOf(entry)[0]?.id, v);
});

test('a version is downloaded under a name that says when it was saved', () => {
  const at = new Date(2026, 11, 26, 14, 5).getTime();
  assert.equal(versionName('Report.txt', at), 'Report (2026-12-26 14.05).txt');
  assert.equal(versionName('notes', at), 'notes (2026-12-26 14.05)');
});

test('the server\'s store check counts earlier versions as reached (nothing missing, nothing unreached)', { skip: !hasPhp ? 'needs PHP' : false }, async t => {
  t.after(() => mock.restoreAll());
  const time = clock();
  const mem = new MemoryStore();
  const fs = new FileSystem(mem);
  await fs.writeText('/Documents/a.txt', 'one');
  time.step(VERSION_GAP + MIN);
  await fs.writeText('/Documents/a.txt', 'two');
  time.step(VERSION_GAP + MIN);
  await fs.writeText('/Documents/a.txt', 'three');
  assert.equal((await fs.versions('/Documents/a.txt')).versions.length, 2);
  const records = (mem as unknown as { records: Map<string, { data: Uint8Array }> }).records;
  const dir = mkdtempSync(join(process.env.AUDIT_TMP ?? tmpdir(), 'gap4-aedb-')).replace(/\\/g, '/');
  try {
    const dump = join(dir, 'records.json');
    writeFileSync(dump, JSON.stringify([...records].map(([k, r]) => [k, Buffer.from(r.data).toString('base64')])));
    const lib = join(process.cwd(), 'server/lib/store.php').replace(/\\/g, '/');
    const code = `require '${lib}'; $dir = '${dir}/store'; @mkdir($dir);
      $ops = []; foreach (json_decode(file_get_contents('${dump.replace(/\\/g, '/')}'), true) as [$k, $d]) $ops[] = ['op' => STORE_OP_PUT, 'key' => $k, 'expect' => '', 'data' => base64_decode($d)];
      store_commit($dir, $ops); $r = store_check($dir); echo json_encode(['missing' => $r['missing'], 'unreached' => $r['unreached'], 'encrypted' => $r['encrypted']]);`;
    const r = spawnSync(PHP, ['-d', 'opcache.enable=0', '-r', code], { encoding: 'utf8' });
    const report = JSON.parse(r.stdout.trim().split('\n').pop()!);
    assert.deepEqual(report, { missing: [], unreached: [], encrypted: false }, r.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
