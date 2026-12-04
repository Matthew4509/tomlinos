// Deep audit round 3 of Files, the Recycle Bin, the Archive Opener and the file store (December 2026).
// A test without `todo` is a P0: it fails now and passes once fixed. `todo: 'P1'` / 'P2' report a lesser fault.
// Run: node --test test/audit3-files.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileSystem } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';
import { collapseOps, StoreError, type StoreOp } from '../src/store/store.ts';
import { RecycleBin } from '../src/shell/trash.ts';
import { FileActions } from '../src/shell/actions.ts';
import { readArchive } from '../src/apps/archive/read.ts';
import { archiveStem } from '../src/apps/archive.ts';
import { uniqueName } from '../src/fs/names.ts';
import type { Shell } from '../src/shell/types.ts';
import { PHP, hasPhp } from './php-bin.ts';

/** Just enough of a shell for FileActions: the file layer, the bin, and dialogs that record what they were asked. */
function fakeShell(fs: FileSystem) {
  const said: string[] = [];
  const asked: string[] = [];
  const shell = {
    fs,
    bin: new RecycleBin(fs),
    session: { data: { bin: { limitMb: 500 } } },
    clipboard: null,
    clipboardChanged: { emit() {} },
    dialogs: {
      alert: async (title: string, text = '') => void said.push(`${title}: ${text}`),
      confirm: async (o: { title: string; text: string }) => (asked.push(`${o.title}: ${o.text}`), true),
    },
    report: async (title: string, error: unknown) => void said.push(`${title}: ${error instanceof Error ? error.message : String(error)}`),
    toast: (text: string) => void said.push('toast: ' + text),
  };
  return { shell: shell as unknown as Shell & typeof shell, said, asked };
}

// ---- FIL3-P0-1: the top folder replaced when its record is held by another program (Windows) -------------------------
// server/lib/store.php store_get() answers "not there" (null, a 404 to the page) when the record cannot be OPENED, and
// store_version_of() answers "" (no such record). The page, told the top folder is missing, makes a fresh one with
// expect "" (src/fs/fs.ts createRoot); the server finds "" == "" and accepts it. The rename onto the held file fails, the
// journal keeps it, and the next request after the other program lets go puts the empty top folder in place: every file
// and folder the person had is no longer reachable.

const WINDOWS = process.platform === 'win32';
test('FIL3-P0-1: a top-folder record held open by another program is never replaced by a new empty top folder', { skip: !WINDOWS || !hasPhp ? 'needs Windows and PHP' : false }, async () => {
  const dir = mkdtempSync(join(process.env.AUDIT_TMP ?? tmpdir(), 'fil3-held-')).replace(/\\/g, '/');
  try {
    const lib = join(process.cwd(), 'server/lib/store.php').replace(/\\/g, '/');
    const php = (code: string) => {
      const r = spawnSync(PHP, ['-r', `require '${lib}'; $dir = '${dir}'; ${code}`], { encoding: 'utf8' });
      return (r.stdout + r.stderr).trim();
    };
    // The person's top folder with Documents in it.
    php(`store_commit($dir, [
      ['op' => STORE_OP_PUT, 'key' => '11111111-1111-4111-8111-111111111111', 'expect' => '', 'data' => '{"v":1,"entries":[]}'],
      ['op' => STORE_OP_PUT, 'key' => '/', 'expect' => '', 'data' => '{"v":1,"entries":[{"name":"Documents","id":"11111111-1111-4111-8111-111111111111","kind":"folder","size":0,"modified":1}]}'],
    ]);`);
    const rootFile = join(dir, 'objects/ro/root');
    // Another program opens it with no sharing for three seconds (a backup tool, a scanner, an editor).
    const holder = spawn('powershell', ['-NoProfile', '-Command', `$h=[System.IO.File]::Open('${rootFile}','Open','Read','None'); Write-Output held; Start-Sleep -Seconds 3; $h.Close()`]);
    await new Promise<void>(resolve => holder.stdout.on('data', () => resolve()));
    // What the page does: read "/", and on "not there" commit a new top folder expecting none.
    const during = php(`
      $r = store_reading($dir, fn () => store_get($dir, '/'));
      echo $r === null ? 'absent;' : 'present;';
      try { store_commit($dir, [
        ['op' => STORE_OP_PUT, 'key' => '22222222-2222-4222-8222-222222222222', 'expect' => '', 'data' => '{"v":1,"entries":[]}'],
        ['op' => STORE_OP_PUT, 'key' => '/', 'expect' => '', 'data' => '{"v":1,"entries":[{"name":"Documents","id":"22222222-2222-4222-8222-222222222222","kind":"folder","size":0,"modified":2}]}'],
      ]); echo 'accepted'; } catch (Throwable $e) { echo get_class($e); }`);
    await new Promise(resolve => holder.on('exit', resolve));
    const after = php(`echo store_reading($dir, fn () => store_get($dir, '/'))[1];`);
    assert.ok(after.includes('11111111-1111-4111-8111-111111111111'), `while held the server said "${during}"; once released the top folder is ${after}: the person's Documents (and everything else) is no longer reachable`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---- FIL3-P0-3: nothing can be deleted when storage is full ----------------------------------------------------------
// A delete to the Recycle Bin makes a new slot folder record (and the first time, /System/Trash): the server charges every
// new record at least 16 KB (store_charge) and refuses any commit that grows the store past the quota. So when less than
// 16 KB is left, Delete says "Your storage is full ... delete files you no longer need" - the one thing it cannot do.
// Checked on the real server with DESKTOP_QUOTA_MB=1 too (the audit report). The store below applies the server's own rule.

const charge = (n: number) => (n <= 0 ? 0 : Math.max(16384, n));
class QuotaStore extends MemoryStore {
  quota = 0;
  used = 0;
  private sizes = new Map<string, number>();
  async commit(ops: StoreOp[]): Promise<Record<string, string>> {
    const final = collapseOps(ops);
    let delta = 0;
    for (const o of final.values()) {
      if (o.op === 'check') continue;
      const old = this.sizes.has(o.key) ? charge(32 + this.sizes.get(o.key)!) : 0;
      delta += (o.op === 'del' ? 0 : charge(32 + o.data.length)) - old;
    }
    if (this.quota && delta > 0 && this.used + delta > this.quota) {
      throw new StoreError('Your storage is full. Empty the Recycle Bin or delete files you no longer need, then try again.', 507);
    }
    const versions = await super.commit(ops);
    for (const o of final.values()) {
      if (o.op === 'del') this.sizes.delete(o.key);
      else if (o.op === 'put') this.sizes.set(o.key, o.data.length);
    }
    this.used += delta;
    return versions;
  }
}

test('FIL3-P0-3: with storage full, Delete still gets a file out of the way (to the bin, or offered for good)', async () => {
  const store = new QuotaStore();
  const fs = new FileSystem(store);
  await fs.ensureFolder('/Documents');
  await fs.writeFile('/Documents/big.bin', new Uint8Array(200_000));
  store.quota = store.used; // full to the byte; the Recycle Bin is empty, so "Empty the Recycle Bin" frees nothing
  const { shell, said, asked } = fakeShell(fs);
  await new FileActions(shell).deleteToBin(['/Documents/big.bin']);
  const gone = !(await fs.exists('/Documents/big.bin'));
  assert.ok(gone || asked.length > 0, `big.bin is still there and the person was told: ${said.join(' | ')}`);
});

// ---- Recycle Bin ------------------------------------------------------------------------------------------------------

test('FIL3-P1-8: a damaged Recycle Bin list is not written over: items binned before keep their "deleted from"', { todo: 'P1' }, async () => {
  const fs = new FileSystem(new MemoryStore());
  const bin = new RecycleBin(fs);
  await fs.ensureFolder('/Documents/Letters');
  await fs.writeText('/Documents/Letters/old.txt', 'old');
  await bin.put(['/Documents/Letters/old.txt']);
  // The list cut short (a damaged copy, an old version of the desktop, a sync tool).
  const text = await fs.readText('/System/trash.json');
  await fs.writeText('/System/trash.json', text.slice(0, Math.floor(text.length / 2)));
  await fs.writeText('/Documents/new.txt', 'new');
  await bin.put(['/Documents/new.txt']);
  const old = (await bin.list()).find(i => i.name === 'old.txt');
  assert.equal(old?.from, '/Documents/Letters/old.txt', 'the next delete wrote a new list holding only new.txt: old.txt now restores to Documents as "origin unknown"');
});

test('FIL3-P1-9: a delete whose bin list could not be saved does not say "Could not delete" while the file is in the bin', { todo: 'P1' }, async () => {
  const mem = new MemoryStore();
  let refuseList = false;
  const store = {
    label: 'list refused',
    get: (k: string) => mem.get(k),
    commit: async (ops: StoreOp[]) => {
      const list = ops.some(o => o.op === 'put' && new TextDecoder().decode(o.data.slice(0, 14)) === '{"v":1,"items"');
      if (refuseList && list) throw new StoreError('The server is busy. Try again in a minute.', 503);
      return mem.commit(ops);
    },
  };
  const fs = new FileSystem(store);
  await fs.ensureFolder('/Documents');
  await fs.writeText('/Documents/a.txt', 'a');
  const { shell, said } = fakeShell(fs);
  refuseList = true;
  await new FileActions(shell).deleteToBin(['/Documents/a.txt']);
  refuseList = false;
  const inBin = (await shell.bin.list()).map(i => `${i.name} from "${i.from}"`);
  assert.ok(!said.some(s => s.startsWith('Could not delete')), `told "${said.join(' | ')}", while the bin holds ${inBin.join(', ')} (its old place is lost)`);
});

test('FIL3-P1-10: the automatic clearing never deletes an item binned minutes ago on a device whose clock was behind', { todo: 'P1' }, async () => {
  const fs = new FileSystem(new MemoryStore());
  const bin = new RecycleBin(fs);
  await fs.ensureFolder('/Documents');
  await fs.writeText('/Documents/report.txt', 'this year');
  const real = Date.now;
  Date.now = () => real() - 365 * 86400000; // the other device's clock is a year behind
  try {
    await bin.put(['/Documents/report.txt']);
  } finally {
    Date.now = real;
  }
  // This device, clock right, applies "clear items older than 30 days".
  await bin.purgeBefore(Date.now() - 30 * 86400000);
  assert.ok((await bin.list()).some(i => i.name === 'report.txt'), 'report.txt, binned a moment ago, was deleted for good as "over 30 days old"');
});

// ---- Archive Opener ---------------------------------------------------------------------------------------------------

/** One 512-byte tar header (old V7 style: no "ustar" magic). */
function tarHeader(name: string, size: number, type: string): Uint8Array {
  const h = new Uint8Array(512);
  const put = (at: number, text: string) => h.set(new TextEncoder().encode(text), at);
  put(0, name);
  put(100, '0000644\0');
  put(108, '0000000\0');
  put(116, '0000000\0');
  put(124, size.toString(8).padStart(11, '0') + '\0');
  put(136, '14000000000\0');
  put(148, '        ');
  if (type) put(156, type);
  let sum = 0;
  for (const b of h) sum += b;
  put(148, sum.toString(8).padStart(6, '0') + '\0 ');
  return h;
}

test('FIL3-P1-11: an old-style tar folder (type 0, name ending "/") is a folder, not an empty file named after it', { todo: 'P1' }, async () => {
  const body = new TextEncoder().encode('hello');
  const block = new Uint8Array(512);
  block.set(body);
  const tar = new Uint8Array([...tarHeader('docs/', 0, '\0'), ...tarHeader('docs/a.txt', body.length, '0'), ...block, ...new Uint8Array(1024)]);
  const entries = await readArchive(tar, 'old.tar');
  const docs = entries.find(e => e.parts.join('/') === 'docs');
  assert.equal(docs?.folder, true, 'read as a FILE called "docs": Extract all then makes a file "docs" and puts a.txt in "docs (2)"');
});

test('FIL3-P2-2: extracting "photos.v1.zip" next to an earlier extract makes "photos.v1 (2)", not "photos (2).v1"', { todo: 'P2' }, () => {
  // archive.ts names the new folder with uniqueName(...) without the folder flag, so the ".v1" is taken for a file ending.
  const name = uniqueName(archiveStem('photos.v1.zip'), ['photos.v1']);
  assert.equal(name, 'photos.v1 (2)');
});

// ---- Scale: the folder record is sent whole with every file -----------------------------------------------------------

test('FIL3-P1-12: putting 1,000 files in one folder does not send tens of MB (each save sends the whole folder list)', { todo: 'P1' }, async () => {
  const mem = new MemoryStore();
  let sent = 0;
  const { encodeCommit } = await import('../src/store/server-store.ts');
  const fs = new FileSystem({ label: 'count', get: k => mem.get(k), commit: ops => ((sent += encodeCommit(ops).length), mem.commit(ops)) });
  await fs.ensureFolder('/Documents/dump');
  sent = 0;
  for (let i = 0; i < 1000; i++) await fs.writeFile(`/Documents/dump/f${i}.txt`, new Uint8Array(10), { mustBeNew: true });
  // 1,000 files of 10 bytes: 10 KB of content. The cost grows with the square of the count.
  assert.ok(sent < 10e6, `${(sent / 1e6).toFixed(0)} MB were sent for 10 KB of files; 20,000 (the Archive Opener's limit) would send about 23 GB`);
});
