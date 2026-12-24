// Hardening checks for file encryption (src/auth/vault.ts, src/store/encrypted-store.ts, server/api/store.php): the
// browser's own store classes in Node against the real PHP server on a throw-away data folder, with the server's disk
// changed by hand the way someone with the data folder could change it. A sealed record that was changed, cut, grown,
// or moved to another name or another person must be refused, and refusing it must not save over it. Roll-back to an
// older sealed copy is a known limit (no version is sealed in). Nothing readable may reach the disk. Then the crypto
// settings, read off what the code really makes.
// Needs PHP: set PHP_BIN to its path, or have "php" on the PATH.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { join } from 'node:path';
import {
  PBKDF2_ROUNDS, fromB64, isSealed, keyId, newFileKey, newRecoveryKey, recoveryParts, seal, unwrapWithPassword, unwrapWithRecovery, wrapWithPassword, wrapWithRecovery,
} from '../src/auth/vault.ts';
import { base32Decode } from '../src/core/totp.ts';
import { FileSystem } from '../src/fs/fs.ts';
import { EncryptedStore } from '../src/store/encrypted-store.ts';
import { ServerStore } from '../src/store/server-store.ts';
import { StoreError } from '../src/store/store.ts';
import { PHP, hasPhp, portFree } from './php-bin.ts';
import { tempDir } from './tmp.ts';

const noPhp = !hasPhp && 'no PHP';
// 3777: not used by any other test.
const PORT = 3777;
const BASE = `http://127.0.0.1:${PORT}`;
const data = tempDir('desktop-harden-vault-');
const errorLog = join(data, 'php-error.log');
const ROUNDS = 100_000; // the lowest the server takes: keeps the test quick; the page uses 600,000
let php: ChildProcess | null = null;

class Client {
  cookie = '';
  id = '';
  key: CryptoKey | null = null;
  readonly name: string;
  pw: string;
  constructor(name: string, pw: string) {
    this.name = name;
    this.pw = pw;
  }
  async call(op: string, body?: unknown): Promise<{ status: number; json: any }> {
    const res = await realFetch(`${BASE}/api/auth.php?op=${op}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'X-Desktop-Store': '1', 'Content-Type': 'application/json', ...(this.cookie ? { Cookie: this.cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = res.headers.get('set-cookie');
    if (set) this.cookie = /Max-Age=0/i.test(set) ? '' : set.split(';')[0];
    return { status: res.status, json: await res.json().catch(() => null) };
  }
}
const realFetch = globalThis.fetch;
/** The browser's own store classes, signed in as `who`, with encryption on and the file key open. */
function page(who: Client): FileSystem {
  const store = new EncryptedStore(new ServerStore(`${BASE}/api/store.php`));
  store.state = 'on';
  store.fileKey = who.key;
  // Each request of this page carries its person's cookie, as their browser would.
  globalThis.fetch = ((url: string | URL, init: RequestInit = {}) => realFetch(url, { ...init, headers: { ...(init.headers as Record<string, string>), Cookie: who.cookie } })) as typeof fetch;
  return new FileSystem(store);
}

/** A record as it lies on the server's disk: a 32-character version, then the bytes the page sent. */
const recordPath = (who: Client, key: string) => { const n = key === '/' ? 'root' : key; return join(data, 'users', who.id, 'objects', n.slice(0, 2), n); };
const onDisk = (who: Client, key: string) => readFileSync(recordPath(who, key));
const putOnDisk = (who: Client, key: string, whole: Buffer) => { mkdirSync(dirname(recordPath(who, key)), { recursive: true }); writeFileSync(recordPath(who, key), whole); };
const changed = (whole: Buffer, how: (body: Buffer) => Buffer) => Buffer.concat([whole.subarray(0, 32), how(Buffer.from(whole.subarray(32)))]);

async function refused(run: Promise<unknown>, what: string): Promise<StoreError> {
  const e = await run.then(() => null, (x: unknown) => x);
  assert.ok(e instanceof StoreError, `${what}: opened, or failed some other way (${String(e)})`);
  return e;
}

const alex = new Client('alex', 'lantern-orchard-47');
const sam = new Client('sam', 'quarry-bramble-61');

async function encryptionOn(who: Client): Promise<void> {
  const key = await newFileKey();
  const parts = await recoveryParts(newRecoveryKey());
  const on = await who.call('vault', { state: 'migrating-on', password: who.pw, keyId: await keyId(key), ...(await wrapWithPassword(key, who.pw, ROUNDS)), wrapRk: await wrapWithRecovery(key, parts.kek), rkAuth: parts.auth });
  assert.equal(on.status, 200, JSON.stringify(on.json));
  assert.equal((await who.call('vault', { state: 'on' })).status, 200);
  who.key = await unwrapWithPassword((await who.call('status')).json.vaultKeys, who.pw);
}

async function startPhp(): Promise<void> {
  php = spawn(PHP, ['-d', 'log_errors=1', '-d', `error_log=${errorLog}`, '-d', 'post_max_size=300M', '-d', 'memory_limit=1G', '-S', `127.0.0.1:${PORT}`, '-t', 'public', 'server/dev-router.php'], { env: { ...process.env, DESKTOP_DATA_DIR: data, DESKTOP_QUOTA_MB: '4096' }, stdio: 'ignore' });
  for (let i = 0; i < 50; i++) {
    try { await realFetch(`${BASE}/storage.json`); return; } catch { await new Promise(r => setTimeout(r, 100)); }
  }
  throw new Error('PHP test server did not start');
}

before(async () => {
  if (noPhp) return;
  await portFree(PORT);
  await startPhp();
  assert.equal((await alex.call('setup', { name: 'alex', password: alex.pw })).status, 200);
  assert.equal((await alex.call('user-create', { name: 'sam', next: sam.pw, password: alex.pw })).status, 200);
  assert.equal((await sam.call('login', { name: 'sam', password: sam.pw })).status, 200);
  for (const who of [alex, sam]) {
    who.id = (await who.call('status')).json.user.id;
    await encryptionOn(who);
  }
  let fs = page(alex);
  await fs.writeText('/Documents/budget.txt', 'alex budget words');
  await fs.writeText('/Documents/letter.txt', 'alex letter words');
  await fs.writeText('/System/settings.json', '{"theme":"alex-theme"}', { hidden: true });
  fs = page(sam);
  await fs.writeText('/Documents/budget.txt', 'sam budget words');
});

after(() => {
  globalThis.fetch = realFetch;
  php?.kill();
});

// ---- H3.1 tamper -------------------------------------------------------------------------------------------------

test('H3.1 a sealed file changed by one byte, cut short (by one byte, or below a seal\'s size), or grown is refused as damaged, and the refusal writes nothing', { skip: noPhp }, async () => {
  const id = (await page(alex).stat('/Documents/letter.txt'))!.id;
  const good = onDisk(alex, id);
  for (const [what, how] of [
    ['one byte flipped', (b: Buffer) => { const c = Buffer.from(b); c[c.length - 20] ^= 1; return c; }],
    ['one byte flipped in the nonce', (b: Buffer) => { const c = Buffer.from(b); c[10] ^= 1; return c; }],
    ['cut by one byte', (b: Buffer) => b.subarray(0, b.length - 1)],
    ['cut below a seal\'s size', (b: Buffer) => b.subarray(0, 20)],
    ['cut to nothing', () => Buffer.alloc(0)],
    ['grown by bytes on the end', (b: Buffer) => Buffer.concat([b, Buffer.from('extra')])],
  ] as const) {
    const bad = changed(good, how);
    putOnDisk(alex, id, bad);
    const e = await refused(page(alex).readText('/Documents/letter.txt'), what);
    assert.match(e.message, /could not be opened|unencrypted|changed|damaged/i, `${what}: ${e.message}`);
    assert.deepEqual(onDisk(alex, id), bad, `${what}: the damaged record was saved over`);
  }
  putOnDisk(alex, id, good);
  assert.equal(await page(alex).readText('/Documents/letter.txt'), 'alex letter words');
});

test('H3.1 a damaged folder list is refused, and a save into that folder is refused too, not written over it as an empty list', { skip: noPhp }, async () => {
  const docs = (await page(alex).stat('/Documents'))!.id;
  const good = onDisk(alex, docs);
  const bad = changed(good, b => { const c = Buffer.from(b); c[c.length - 1] ^= 1; return c; });
  putOnDisk(alex, docs, bad);
  await refused(page(alex).list('/Documents'), 'listing the damaged folder');
  await refused(page(alex).writeText('/Documents/new.txt', 'new words'), 'saving into the damaged folder');
  assert.deepEqual(onDisk(alex, docs), bad, 'the damaged folder list was saved over');
  putOnDisk(alex, docs, good);
  assert.deepEqual((await page(alex).list('/Documents')).map(e => e.name).sort(), ['budget.txt', 'letter.txt']);
});

// ---- H3.2 swap ---------------------------------------------------------------------------------------------------

test('H3.2 a sealed record copied over another name of the same person is refused: a file, a folder list, and a /System file', { skip: noPhp }, async () => {
  const fs = page(alex);
  const budget = (await fs.stat('/Documents/budget.txt'))!.id;
  const letter = (await fs.stat('/Documents/letter.txt'))!.id;
  const docs = (await fs.stat('/Documents'))!.id;
  const settings = (await fs.stat('/System/settings.json'))!.id;
  const keep = new Map([budget, letter, docs, settings, '/'].map(k => [k, onDisk(alex, k)]));
  try {
    putOnDisk(alex, letter, keep.get(budget)!);
    await refused(page(alex).readText('/Documents/letter.txt'), 'file swapped for another file');
    putOnDisk(alex, letter, keep.get(letter)!);

    putOnDisk(alex, '/', keep.get(docs)!);
    await refused(page(alex).list('/'), 'the top folder\'s list swapped for Documents\' list');
    putOnDisk(alex, '/', keep.get('/')!);

    putOnDisk(alex, settings, keep.get(budget)!);
    await refused(page(alex).readText('/System/settings.json'), '/System file swapped for a document');
  } finally {
    for (const [k, v] of keep) putOnDisk(alex, k, v);
  }
  assert.equal(await page(alex).readText('/System/settings.json'), '{"theme":"alex-theme"}');
});

test('H3.2 a sealed record of another person, put at this person\'s record, is refused (another file key)', { skip: noPhp }, async () => {
  const mine = (await page(alex).stat('/Documents/budget.txt'))!.id;
  const theirs = (await page(sam).stat('/Documents/budget.txt'))!.id;
  const keep = onDisk(alex, mine);
  try {
    putOnDisk(alex, mine, onDisk(sam, theirs));
    await refused(page(alex).readText('/Documents/budget.txt'), 'sam\'s sealed budget at alex\'s record');
  } finally {
    putOnDisk(alex, mine, keep);
  }
});

// ---- H3.3 roll-back ----------------------------------------------------------------------------------------------

// A known limit, written down in src/auth/vault.ts and the README: the seal binds a record's name, not its age. A save
// writes the file under a new record and seals the folder list again, so the older folder list and the older file
// record put back together open as the current file. Checked here so the limit stays visible: if it ever stops opening,
// the limit is gone and the notes need changing.
test('H3.3 known limit: an older sealed copy of a folder list and its file, put back on the disk, opens as it was (roll-back is not noticed)', { skip: noPhp }, async () => {
  await page(alex).writeText('/Documents/roll.txt', 'first words');
  const docs = (await page(alex).stat('/Documents'))!.id;
  const firstId = (await page(alex).stat('/Documents/roll.txt'))!.id;
  const olderList = onDisk(alex, docs);
  const olderFile = onDisk(alex, firstId);
  await page(alex).writeText('/Documents/roll.txt', 'second words');
  assert.equal(await page(alex).readText('/Documents/roll.txt'), 'second words');
  // The older bodies, the folder list under the version the server holds now (so its own checks see nothing odd).
  putOnDisk(alex, docs, Buffer.concat([onDisk(alex, docs).subarray(0, 32), olderList.subarray(32)]));
  if (!existsSync(recordPath(alex, firstId))) putOnDisk(alex, firstId, olderFile);
  assert.equal(await page(alex).readText('/Documents/roll.txt'), 'first words', 'the older copy opens as it was');
});

// ---- H3.4 no plain text on the disk ------------------------------------------------------------------------------

test('H3.4 with encryption on, no file\'s words, no file or folder name, and no /System setting is readable anywhere in the data folder', { skip: noPhp }, async () => {
  const MARK = 'quokkamarker';
  const fs = page(sam);
  await fs.mkdir(`/Documents/${MARK}folder`);
  await fs.writeText(`/Documents/${MARK}folder/${MARK}name.txt`, `the ${MARK} words`);
  await fs.writeText('/System/mark.json', JSON.stringify({ note: `${MARK}setting` }), { hidden: true });
  await fs.writeFile(`/Documents/${MARK}bytes.bin`, new TextEncoder().encode(`${MARK}binary`));
  await fs.rename(`/Documents/${MARK}bytes.bin`, `${MARK}renamed.bin`);
  await fs.copy([`/Documents/${MARK}renamed.bin`], '/Documents');
  await fs.remove([`/Documents/${MARK}renamed.bin`]);
  const hits: string[] = [];
  const walk = (dir: string) => {
    for (const n of readdirSync(dir)) {
      const f = join(dir, n);
      if (n.toLowerCase().includes(MARK)) hits.push(`a file or folder on the disk is named ${f}`);
      if (statSync(f).isDirectory()) walk(f);
      else {
        const bytes = readFileSync(f);
        for (const [enc, text] of [['bytes', bytes.toString('latin1')], ['UTF-16', bytes.toString('utf16le')]] as const) {
          if (text.toLowerCase().includes(MARK)) hits.push(`${f.slice(data.length)} holds the marker (${enc})`);
        }
      }
    }
  };
  walk(data);
  assert.deepEqual(hits, []);
  // Every record of sam's on the disk is sealed.
  const objects = join(data, 'users', sam.id, 'objects');
  for (const d of readdirSync(objects)) {
    for (const k of readdirSync(join(objects, d))) {
      assert.ok(isSealed(new Uint8Array(readFileSync(join(objects, d, k)).subarray(32))), `record ${k} is not sealed`);
    }
  }
  assert.ok(!existsSync(errorLog) || !readFileSync(errorLog, 'utf8').includes(MARK), 'the error log holds the marker');
});

// ---- H3.7 password change ----------------------------------------------------------------------------------------

test('H3.7 after a password change the files still open, the new password opens the wrap, and the old one no longer does', { skip: noPhp }, async () => {
  const old = alex.pw;
  const next = 'harbour-kettle-maple-7';
  const held = await unwrapWithPassword((await alex.call('status')).json.vaultKeys, old, true);
  const r = await alex.call('password', { password: old, next, keyId: await keyId(held), ...(await wrapWithPassword(held, next, ROUNDS)) });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  alex.pw = next;
  const keys = (await alex.call('status')).json.vaultKeys;
  await assert.rejects(unwrapWithPassword(keys, old), 'the old password still opens the file key');
  alex.key = await unwrapWithPassword(keys, next);
  assert.equal(await page(alex).readText('/Documents/budget.txt'), 'alex budget words');
});

// ---- H3.8 the crypto settings ------------------------------------------------------------------------------------

test('H3.8 no nonce repeats across 100,000 seals of one record with one key', async () => {
  const key = await newFileKey();
  const seen = new Set<string>();
  const body = new TextEncoder().encode('same words every time');
  for (let i = 0; i < 100_000; i++) {
    const s = await seal(key, '/Documents/one.txt', body);
    seen.add(Buffer.from(s.subarray(8, 20)).toString('hex'));
  }
  assert.equal(seen.size, 100_000);
});

test('H3.8 the settings as made: AES-GCM 256 with a 96-bit nonce and a 128-bit tag, PBKDF2-SHA256 600,000 rounds with a 16-byte salt, AES-KW wraps, a 160-bit recovery key, Argon2id at sign-in', { skip: noPhp }, async () => {
  const key = await newFileKey();
  assert.equal((key.algorithm as AesKeyAlgorithm).name, 'AES-GCM');
  assert.equal((key.algorithm as AesKeyAlgorithm).length, 256);
  const sealed = await seal(key, 'k', new Uint8Array(100));
  assert.equal(sealed.length, 8 + 12 + 100 + 16, 'marker 8, nonce 12, body, tag 16');
  assert.equal(PBKDF2_ROUNDS, 600_000);
  const wrap = await wrapWithPassword(key, 'some-password-1');
  assert.equal(wrap.iter, 600_000, 'the page wraps with 600,000 rounds by default');
  assert.equal(fromB64(wrap.salt).length, 16);
  assert.equal(fromB64(wrap.wrapPw).length, 40, 'AES-KW of a 32-byte key');
  const rk = newRecoveryKey();
  assert.equal(base32Decode(rk.replace(/-/g, '')).length, 20, '160 bits');
  const parts = await recoveryParts(rk);
  assert.equal(fromB64(await wrapWithRecovery(key, parts.kek)).length, 40);
  await unwrapWithRecovery(await wrapWithRecovery(key, parts.kek), parts.kek);
  // Sign-in hashes, read off the server's people file.
  const users = readFileSync(join(data, 'accounts', 'users.json'), 'utf8');
  const hashes = [...users.matchAll(/"hash":\s*"([^"]+)"/g)].map(m => m[1].replace(/\\\//g, '/'));
  assert.ok(hashes.length >= 2, 'found the sign-in hashes');
  for (const h of hashes) assert.match(h, /^\$argon2id\$v=19\$m=19456,t=2,p=1\$/, `a sign-in hash is ${h.slice(0, 30)}`);
  // The server takes no fewer than 100,000 rounds from a page (it cannot check what a page will do).
  const lower = await sam.call('vault-rewrap', { iter: 99_999 });
  assert.notEqual(lower.status, 200);
});

// ---- H3.5 turning on, cut off part-way -----------------------------------------------------------------------------

test('H3.5 turning encryption on, cut off at three points (the tab closed twice, the server killed once): carrying on seals everything, and nothing is lost', { skip: noPhp, timeout: 300000 }, async () => {
  const kim = new Client('kim', 'meadow-pylon-cobalt-5');
  assert.equal((await alex.call('user-create', { name: 'kim', next: kim.pw, password: alex.pw })).status, 200);
  assert.equal((await kim.call('login', { name: 'kim', password: kim.pw })).status, 200);
  kim.id = (await kim.call('status')).json.user.id;
  // 120 plain files in 4 folders, each with its own words.
  const words = new Map<string, string>();
  for (let f = 0; f < 4; f++) {
    const files = Array.from({ length: 30 }, (_, i) => ({ name: `n${i}.txt`, data: new TextEncoder().encode(`kim folder ${f} file ${i} ${'x'.repeat(i * 37)}`) }));
    const fs = page(kim);
    await setState(fs, 'off', null);
    await fs.ensureFolder(`/Documents/F${f}`);
    await fs.writeFiles(`/Documents/F${f}`, files);
    for (const x of files) words.set(`/Documents/F${f}/${x.name}`, new TextDecoder().decode(x.data));
  }
  const key = await newFileKey();
  const parts = await recoveryParts(newRecoveryKey());
  const on = await kim.call('vault', { state: 'migrating-on', password: kim.pw, keyId: await keyId(key), ...(await wrapWithPassword(key, kim.pw, ROUNDS)), wrapRk: await wrapWithRecovery(key, parts.kek), rkAuth: parts.auth });
  assert.equal(on.status, 200, JSON.stringify(on.json));
  const total = countRecords(kim);
  // Cut 1 and 2: the tab closes (its work stops) after 10%, then after 60%. Cut 3: the server dies part-way.
  for (const cut of [0.1, 0.6]) {
    const fs = page(kim);
    await setState(fs, 'migrating-on', key);
    const stop = new AbortController();
    await storeOf(fs).migrate(done => { if (done >= total * cut) stop.abort(); }, stop.signal).catch(e => assert.ok(e instanceof StoreError, String(e)));
  }
  {
    const fs = page(kim);
    await setState(fs, 'migrating-on', key);
    let killed = false;
    await storeOf(fs).migrate(done => {
      if (!killed && done >= total * 0.8) { killed = true; php?.kill('SIGKILL'); }
    }).catch(() => undefined);
    assert.ok(killed, 'the server was killed part-way');
    await new Promise(r => setTimeout(r, 300));
    await startPhp();
  }
  // The next sign-in carries on (the page runs migrate again) until the server takes "on".
  const fs = page(kim);
  await setState(fs, 'migrating-on', key);
  for (let pass = 0; ; pass++) {
    await storeOf(fs).migrate(() => undefined);
    const done = await kim.call('vault', { state: 'on' });
    if (done.status === 200) break;
    assert.ok(pass < 4, `"on" refused: ${JSON.stringify(done.json)}`);
  }
  await setState(fs, 'on', key);
  const objects = join(data, 'users', kim.id, 'objects');
  for (const d of readdirSync(objects)) {
    for (const k of readdirSync(join(objects, d)).filter(n => !n.endsWith('.tmp'))) {
      assert.ok(isSealed(new Uint8Array(readFileSync(join(objects, d, k)).subarray(32))), `record ${k} is left plain`);
    }
  }
  const fresh = page(kim);
  await setState(fresh, 'on', key);
  for (const [path, text] of words) assert.equal(await fresh.readText(path), text, path);
  const check = spawnSync(PHP, ['-r', `require 'server/lib/store.php'; echo json_encode(store_check(getenv('D')));`], { env: { ...process.env, D: join(data, 'users', kim.id) }, encoding: 'utf8' });
  const c = JSON.parse(check.stdout);
  assert.deepEqual([c.damaged, c.missing, c.unreached], [[], [], []], `the store hangs together: ${check.stdout}`);
});

const storeOf = (fs: FileSystem) => (fs as unknown as { store: EncryptedStore }).store;
async function setState(fs: FileSystem, state: 'off' | 'migrating-on' | 'on', key: CryptoKey | null): Promise<void> {
  storeOf(fs).state = state;
  storeOf(fs).fileKey = key;
}
function countRecords(who: Client): number {
  const objects = join(data, 'users', who.id, 'objects');
  return readdirSync(objects).reduce((n, d) => n + readdirSync(join(objects, d)).filter(k => !k.endsWith('.tmp')).length, 0);
}

// ---- H3.9 big and many -------------------------------------------------------------------------------------------

// PHP's own test server (php -S) takes an upload in a time that grows with its square (10 MB 2 s, 50 MB 25 s, the same
// for a script that only reads the body), so 200 MB passes Node's 5-minute wait for an answer. A real web server has no
// such curve. The file is 60 MB here; HARDEN_BIG_MB=200 runs the full size against a server that can take it.
const BIG_MB = Number(process.env.HARDEN_BIG_MB ?? 60);

test(`H3.9 a ${BIG_MB} MB file and 5,000 small files are sealed and open whole, and the space counted is the sealed size`, { skip: noPhp, timeout: 600000 }, async () => {
  const fs = page(sam);
  const big = new Uint8Array(BIG_MB * 1024 * 1024);
  for (let i = 0; i < big.length; i += 65536) crypto.getRandomValues(big.subarray(i, i + 65536));
  await fs.writeFile('/Documents/big.bin', big);
  const back = await page(sam).readFile('/Documents/big.bin');
  assert.equal(back.length, big.length);
  assert.ok(Buffer.from(back).equals(Buffer.from(big)), `the ${BIG_MB} MB file came back whole`);
  const many = Array.from({ length: 5000 }, (_, i) => ({ name: `s${i}.txt`, data: new TextEncoder().encode(`small ${i}`) }));
  await page(sam).ensureFolder('/Many');
  for (let i = 0; i < many.length; i += 500) await page(sam).writeFiles('/Many', many.slice(i, i + 500));
  const listed = await page(sam).list('/Many');
  assert.equal(listed.length, 5000);
  const reader = page(sam);
  for (const i of [0, 1, 777, 2500, 4999]) assert.equal(await reader.readText(`/Many/s${i}.txt`), `small ${i}`);
  // The space counted: every record as it lies on the disk (sealed), at least 16 KB each, as the server charges.
  const dir = join(data, 'users', sam.id);
  let onDiskTotal = 0;
  for (const d of readdirSync(join(dir, 'objects'))) {
    for (const k of readdirSync(join(dir, 'objects', d)).filter(n => !n.endsWith('.tmp'))) {
      const size = statSync(join(dir, 'objects', d, k)).size;
      onDiskTotal += size <= 0 ? 0 : Math.max(16384, size);
    }
  }
  assert.equal(Number(readFileSync(join(dir, '.usage'), 'utf8')), onDiskTotal, 'the space counted is the sealed bytes on the disk');
  assert.ok(onDiskTotal > big.length, 'and the big file counts at its sealed size, a little over its own');
});

