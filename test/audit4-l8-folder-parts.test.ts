// Files, L8 (FIL3-P1-12): a folder was one record holding its whole list, sent again with every change, so putting
// 1,000 files in one folder one after another sent tens of MB (it grows with the square of the count). Now a big
// folder is kept in parts of at most PART_ENTRIES entries (src/fs/fs.ts): a change sends only the parts it changed,
// and checks the others are still as read, so another window's change to any part of the folder is still caught.
// Folders up to PART_ENTRIES entries keep the record they always had.
// Run: node --test test/audit4-l8-folder-parts.test.ts   (PHP_BIN, or php on the PATH, for the store-check test)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileSystem, FolderDamaged, PART_ENTRIES } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';
import { encodeCommit } from '../src/store/server-store.ts';
import type { StoreOp } from '../src/store/store.ts';
import { PHP, hasPhp } from './php-bin.ts';

const utf8 = new TextEncoder();
const text = new TextDecoder();

/** A store whose commits are counted in the bytes the server would be sent. */
function counted() {
  const mem = new MemoryStore();
  const store = { label: 'counted', sent: 0, commits: 0, get: (k: string) => mem.get(k), commit: (ops: StoreOp[]) => ((store.sent += encodeCommit(ops).length), store.commits++, mem.commit(ops)) };
  return { mem, store };
}
const names = (list: Array<{ name: string }>) => list.map(e => e.name).sort();
const recordOf = async (mem: MemoryStore, key: string) => JSON.parse(text.decode((await mem.get(key))!.data));

test('L8 FIL3-P1-12: 1,000 files put in one folder one at a time send a few MB, not tens', async () => {
  const { store } = counted();
  const fs = new FileSystem(store);
  await fs.ensureFolder('/Documents/dump');
  store.sent = 0;
  for (let i = 0; i < 1000; i++) await fs.writeFile(`/Documents/dump/f${i}.txt`, new Uint8Array(10), { mustBeNew: true });
  assert.ok(store.sent < 10e6, `${(store.sent / 1e6).toFixed(1)} MB were sent for 10 KB of files`);
  const list = await fs.list('/Documents/dump');
  assert.equal(list.length, 1000);
  assert.equal(new Set(list.map(e => e.name)).size, 1000);
});

test('L8 FIL3-P1-12: a small folder keeps the record it always had; a big one is a head with parts', async () => {
  const { mem, store } = counted();
  const fs = new FileSystem(store);
  await fs.mkdir('/Documents/big');
  const key = (await fs.stat('/Documents/big'))!.id;
  await fs.writeFiles('/Documents/big', Array.from({ length: PART_ENTRIES }, (_, i) => ({ name: `a${i}.txt`, data: new Uint8Array(1) })));
  const small = await recordOf(mem, key);
  assert.equal(small.v, 1, 'up to PART_ENTRIES entries: the same record as before');
  assert.equal(small.entries.length, PART_ENTRIES);
  await fs.writeText('/Documents/big/one-more.txt', 'x');
  const head = await recordOf(mem, key);
  // v 2, so an older version of the desktop says the folder cannot be read instead of showing only its first part.
  assert.equal(head.v, 2);
  assert.equal(head.parts.length, 1);
  assert.ok(head.entries.length <= PART_ENTRIES);
  assert.equal((await recordOf(mem, head.parts[0])).part, 1);
  assert.equal((await fs.list('/Documents/big')).length, PART_ENTRIES + 1);
});

test('L8 FIL3-P1-12: a name taken in any part is refused, from another window too', async () => {
  const { mem } = counted();
  const a = new FileSystem(mem);
  const b = new FileSystem(mem);
  await a.mkdir('/Documents/big');
  await a.writeFiles('/Documents/big', Array.from({ length: 250 }, (_, i) => ({ name: `f${i}.txt`, data: utf8.encode(String(i)) })));
  // Each window has the folder remembered; then each changes a different part of it.
  assert.equal((await b.list('/Documents/big')).length, 250);
  await b.writeText('/Documents/big/new.txt', 'from b');
  await assert.rejects(a.writeText('/Documents/big/NEW.TXT', 'from a', { mustBeNew: true }), /already a file/);
  await assert.rejects(a.rename('/Documents/big/f3.txt', 'New.txt'), /already something/);
  await a.rename('/Documents/big/f3.txt', 'renamed.txt');
  await b.writeText('/Documents/big/f249.txt', 'saved again in b');
  const seen = await a.list('/Documents/big');
  assert.equal(seen.length, 251);
  assert.ok(seen.some(e => e.name === 'renamed.txt') && !seen.some(e => e.name === 'f3.txt'));
  assert.equal(await a.readText('/Documents/big/f249.txt'), 'saved again in b');
  assert.equal(await b.readText('/Documents/big/new.txt'), 'from b');
});

test('L8 FIL3-P1-12: emptying a big folder leaves no part behind, and deleting or copying one takes all its parts', async () => {
  const { mem } = counted();
  const fs = new FileSystem(mem);
  await fs.ensureFolder('/Documents');
  const start = mem.size;
  await fs.mkdir('/Documents/big');
  await fs.writeFiles('/Documents/big', Array.from({ length: 350 }, (_, i) => ({ name: `f${i}.txt`, data: new Uint8Array(1) })));
  await fs.copy(['/Documents/big'], '/Pictures');
  assert.equal((await fs.list('/Pictures/big')).length, 350);
  await fs.remove(Array.from({ length: 300 }, (_, i) => `/Documents/big/f${i}.txt`));
  assert.deepEqual(names(await fs.list('/Documents/big')), Array.from({ length: 50 }, (_, i) => `f${i + 300}.txt`).sort());
  const key = (await fs.stat('/Documents/big'))!.id;
  assert.equal((await recordOf(mem, key)).v, 1, 'back to one record once small again');
  // Records: the folder, its 50 files; the copy: the folder record, its parts and 350 files.
  const copyParts = (await recordOf(mem, (await fs.stat('/Pictures/big'))!.id)).parts.length;
  assert.equal(mem.size, start + 1 + 50 + 1 + copyParts + 350, 'no part record is left over');
  await fs.remove(['/Pictures/big', '/Documents/big']);
  assert.equal(mem.size, start, 'deleting a big folder deletes every part of it');
});

test('L8 FIL3-P1-12: a big folder written by an earlier version (one record) is read, and parted on its next change', async () => {
  const { mem, store } = counted();
  const fs = new FileSystem(store);
  await fs.mkdir('/Documents/old');
  const key = (await fs.stat('/Documents/old'))!.id;
  const rec = (await mem.get(key))!;
  const entries = Array.from({ length: 400 }, (_, i) => ({ name: `o${i}.txt`, id: crypto.randomUUID(), kind: 'file', size: 0, modified: 1 }));
  await mem.commit([
    ...entries.map(e => ({ op: 'put' as const, key: e.id, expect: '', data: new Uint8Array(0) })),
    { op: 'put', key, expect: rec.version, data: utf8.encode(JSON.stringify({ v: 1, entries })) },
  ]);
  fs.forgetAll();
  assert.equal((await fs.list('/Documents/old')).length, 400);
  await fs.writeText('/Documents/old/new.txt', 'x');
  assert.equal((await recordOf(mem, key)).v, 2);
  store.sent = 0;
  await fs.writeText('/Documents/old/newer.txt', 'x');
  assert.ok(store.sent < 40_000, `${store.sent} bytes sent for one small file in a folder of 400`);
  assert.equal((await fs.list('/Documents/old')).length, 402);
});

test('L8 FIL3-P1-12: a damaged or missing part is "damaged", never part of the folder quietly gone, and can be mended', async () => {
  const { mem } = counted();
  const fs = new FileSystem(mem);
  await fs.mkdir('/Documents/big');
  await fs.writeFiles('/Documents/big', Array.from({ length: 250 }, (_, i) => ({ name: `f${i}.txt`, data: new Uint8Array(1) })));
  const key = (await fs.stat('/Documents/big'))!.id;
  const head = await recordOf(mem, key);
  const part = (await mem.get(head.parts[0]))!;
  const whole = text.decode(part.data);
  const cut = whole.slice(0, whole.length - 300);
  await mem.commit([{ op: 'put', key: head.parts[0], expect: part.version, data: utf8.encode(cut) }]);
  fs.forgetAll();
  await assert.rejects(fs.list('/Documents/big'), FolderDamaged);
  const mended = await fs.mendFolder('/Documents/big');
  assert.ok(mended);
  assert.match(mended.keptAs, /^\/Documents\/big\.damaged-\d{4}-\d\d-\d\d-\d{6}\.json$/);
  assert.equal(await fs.readText(mended.keptAs), cut, 'the damaged part is kept as it was');
  const after = await fs.list('/Documents/big');
  // Only the last two or three entries of the cut part are lost from the list (their records are still kept).
  assert.ok(after.length >= 247 && after.length < 250, `${after.length} entries after the mend`);
  assert.equal(await fs.mendFolder('/Documents/big'), null, 'mended once');
});

test('L8 FIL3-P1-12: the server\'s store check follows a big folder\'s parts (nothing missing, nothing unreached)', { skip: !hasPhp ? 'needs PHP' : false }, async () => {
  const { mem } = counted();
  const fs = new FileSystem(mem);
  await fs.mkdir('/Documents/big');
  await fs.writeFiles('/Documents/big', Array.from({ length: 250 }, (_, i) => ({ name: `f${i}.txt`, data: utf8.encode('x') })));
  // Every record, copied into a server store folder through the server's own commit.
  const records = (mem as unknown as { records: Map<string, { data: Uint8Array }> }).records;
  const dir = mkdtempSync(join(process.env.AUDIT_TMP ?? tmpdir(), 'l8-parts-')).replace(/\\/g, '/');
  try {
    const dump = join(dir, 'records.json');
    writeFileSync(dump, JSON.stringify([...records].map(([k, r]) => [k, Buffer.from(r.data).toString('base64')])));
    const lib = join(process.cwd(), 'server/lib/store.php').replace(/\\/g, '/');
    const code = `require '${lib}'; $dir = '${dir}/store'; @mkdir($dir);
      $ops = []; foreach (json_decode(file_get_contents('${dump.replace(/\\/g, '/')}'), true) as [$k, $d]) $ops[] = ['op' => STORE_OP_PUT, 'key' => $k, 'expect' => '', 'data' => base64_decode($d)];
      store_commit($dir, $ops); $r = store_check($dir); echo json_encode(['missing' => $r['missing'], 'unreached' => $r['unreached'], 'encrypted' => $r['encrypted']]);`;
    const r = spawnSync(PHP, ['-r', code], { encoding: 'utf8' });
    const report = JSON.parse(r.stdout.trim().split('\n').pop()!);
    assert.deepEqual(report, { missing: [], unreached: [], encrypted: false }, r.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('L8 FIL3-P1-12: a folder view asked to refresh 1,000 times while it reads reads the folder twice, not 1,000 times', async () => {
  const { coalesced } = await import('../src/shell/coalesce.ts');
  let reads = 0;
  let where = 'documents';
  const gates: Array<() => void> = [];
  const refresh = coalesced(() => (reads++, new Promise<void>(r => gates.push(r))), () => where);
  const first = refresh();
  const later = Array.from({ length: 1000 }, () => refresh());
  assert.equal(reads, 1);
  gates.shift()!();
  await first;
  await new Promise(r => setTimeout(r, 0));
  assert.equal(reads, 2, 'one more read, shared by every ask made meanwhile');
  // An ask made while that second read is on its way waits for a third: it may follow a change the second did not see.
  const after = refresh();
  gates.shift()!();
  await Promise.all(later);
  await new Promise(r => setTimeout(r, 0));
  assert.equal(reads, 3);
  gates.shift()!();
  await after;
  // Another folder is read at once, not after the one on its way.
  const slow = refresh();
  where = 'pictures';
  const moved = refresh();
  assert.equal(reads, 5);
  gates.forEach(g => g());
  await Promise.all([slow, moved]);
});
