// A device left open with an old file key, after encryption was turned off and on again elsewhere (a new file key):
// nothing it does may store a file, or a wrap, that the account's current key does not open. The browser's own classes
// (src/auth/files.ts, src/store/encrypted-store.ts, src/store/server-store.ts, src/auth/api.ts) against the real PHP
// server on a throw-away data folder; each "device" is its own cookie jar.
// Needs PHP: set PHP_BIN to its path, or have "php" on the PATH.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AuthApi, type PublicUser } from '../src/auth/api.ts';
import { FilesVault } from '../src/auth/files.ts';
import { keyId, newFileKey, newRecoveryKey, recoveryParts, wrapWithPassword, wrapWithRecovery } from '../src/auth/vault.ts';
import { EncryptedStore } from '../src/store/encrypted-store.ts';
import { ServerStore } from '../src/store/server-store.ts';
import { PHP, hasPhp, portFree } from './php-bin.ts';
import { tempDir } from './tmp.ts';

const noPhp = !hasPhp && 'no PHP';
// 3704: not used by any other test.
const PORT = 3704;
const BASE = `http://127.0.0.1:${PORT}`;
const data = tempDir('desktop-audit4-vault-');
let php: ChildProcess | null = null;
const OWNER = { name: 'owner', password: randomUUID() };
const realFetch = globalThis.fetch;

function device() {
  const jar = { cookie: '' };
  const f = async (url: string | URL, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    if (jar.cookie) headers.set('Cookie', jar.cookie);
    const res = await realFetch(new URL(String(url), BASE), { ...init, headers });
    for (const s of res.headers.getSetCookie()) {
      const m = /^tomlinos=([^;]*)/.exec(s);
      if (m) jar.cookie = m[1] ? `tomlinos=${m[1]}` : '';
    }
    return res;
  };
  const api = new AuthApi('/api/auth.php');
  const store = new EncryptedStore(new ServerStore('/api/store.php'));
  let user = null as unknown as PublicUser;
  const vault = new FilesVault(api, store, () => user, u => (user = u));
  const run = async <T>(fn: () => Promise<T>): Promise<T> => {
    globalThis.fetch = f as typeof fetch;
    try {
      return await fn();
    } finally {
      globalThis.fetch = realFetch;
    }
  };
  // As main.ts catchUp: the server's word on encryption, then the key this browser kept (none in Node).
  store.recheck = async () => {
    const now = await api.status();
    if (!now.signedIn || now.user?.id !== user.id) return;
    vault.apply(now.vaultKeys);
    await vault.openQuietly();
  };
  return {
    api, store, vault, run,
    get user() { return user; },
    async signIn(name: string, password: string) {
      const s = await run(() => api.login(name, password));
      user = s.user!;
      vault.apply(s.vaultKeys);
      if (vault.encrypted) await run(() => vault.openWithPassword(password));
      return s;
    },
  };
}
const text = (s: string) => new TextEncoder().encode(s);
const words = (b: Uint8Array) => new TextDecoder().decode(b);
const owner = device();

async function startPhp(): Promise<void> {
  php = spawn(PHP, ['-d', 'log_errors=1', '-d', `error_log=${join(data, 'php-error.log')}`, '-S', `127.0.0.1:${PORT}`, '-t', 'public', 'server/dev-router.php'], { env: { ...process.env, DESKTOP_DATA_DIR: data, DESKTOP_MODELS_DIR: join(data, 'models') }, stdio: 'ignore' });
  for (let i = 0; i < 50; i++) {
    try { await realFetch(`${BASE}/storage.json`); return; } catch { await new Promise(r => setTimeout(r, 100)); }
  }
  throw new Error('PHP test server did not start');
}

before(async () => {
  if (noPhp) return;
  await portFree(PORT);
  await startPhp();
  await owner.run(() => owner.api.setup(OWNER.name, OWNER.name, OWNER.password));
});

after(() => {
  globalThis.fetch = realFetch;
  php?.kill();
});

let made = 0;
async function newPerson(): Promise<{ name: string; password: string }> {
  const name = `person${++made}`;
  const password = randomUUID();
  await owner.run(() => owner.api.userCreate(name, name, password, OWNER.password, ''));
  return { name, password };
}

/** Device A turns encryption on (key 1); device B then turns it off and on again (key 2). A is never reloaded. */
async function staleDevice(name: string, password: string) {
  const a = device();
  await a.signIn(name, password);
  await a.run(() => a.vault.turnOn(password, ''));
  await a.run(() => a.vault.finish(() => {}));
  const k1File = randomUUID();
  await a.run(() => a.store.commit([{ op: 'put', key: k1File, expect: '', data: text('saved on A first') }]));
  const b = device();
  await b.signIn(name, password);
  await b.run(() => b.vault.turnOff(password, ''));
  await b.run(() => b.vault.finish(() => {}));
  assert.equal(b.vault.encrypted, false);
  await b.run(() => b.vault.turnOn(password, ''));
  await b.run(() => b.vault.finish(() => {}));
  assert.equal(b.vault.keys?.state, 'on');
  assert.notEqual(await keyId(a.store.fileKey!), await keyId(b.store.fileKey!), 'B made a new file key');
  const k2File = randomUUID();
  await b.run(() => b.store.commit([{ op: 'put', key: k2File, expect: '', data: text('saved under the new key') }]));
  return { a, b, k1File, k2File };
}

/** A fresh device C signed in with the password: every stored file must open. */
async function opensEverywhere(name: string, password: string, keys: string[]): Promise<void> {
  const c = device();
  await c.signIn(name, password);
  for (const key of keys) {
    const got = await c.run(() => c.store.get(key)).catch((e: Error) => e);
    assert.ok(!(got instanceof Error), `a stored file does not open with the account's key: ${(got as Error).message}`);
    assert.ok(got, `the file ${key} is missing`);
  }
}

const STALE = /turned off and on again in another window or on another device/;

test('ACC4-P0-1: a NEW file saved from a device still holding the old file key is refused, in words that say why, and every stored file opens elsewhere', { skip: noPhp }, async () => {
  const { name, password } = await newPerson();
  const { a, k1File, k2File } = await staleDevice(name, password);
  const staleFile = randomUUID();
  const e = await a.run(() => a.store.commit([{ op: 'put', key: staleFile, expect: '', data: text('saved on A, left open') }])).then(() => null, (x: Error) => x);
  assert.ok(e, 'the save sealed with the old key was taken');
  assert.match(e.message, STALE);
  assert.doesNotMatch(e.message, /Tell the owner/);
  const c = device();
  await c.signIn(name, password);
  assert.equal(await c.run(() => c.store.get(staleFile)), null, 'nothing was stored for the refused save');
  await opensEverywhere(name, password, [k1File, k2File]);
  // A catches up (as the page does on that refusal): the old key is dropped, not used again, and the next save says so.
  await a.run(() => a.store.recheck!());
  assert.equal(a.store.fileKey, null, 'the out-of-date key was dropped');
  const again = await a.run(() => a.store.commit([{ op: 'put', key: staleFile, expect: '', data: text('again') }])).then(() => null, (x: Error) => x);
  assert.ok(again);
  assert.match(again.message, STALE);
  // Signing in again with the password opens the current key: the save then goes through and opens everywhere.
  await a.signIn(name, password);
  await a.run(() => a.store.commit([{ op: 'put', key: staleFile, expect: '', data: text('after signing in again') }]));
  await opensEverywhere(name, password, [k1File, k2File, staleFile]);
});

test('PHO4-P0-5 / P1-5: an OPEN file read or saved from the stale device is refused too, and the words say encryption was switched elsewhere, not that the server was tampered with', { skip: noPhp }, async () => {
  const { name, password } = await newPerson();
  const { a, k1File } = await staleDevice(name, password);
  // B re-sealed A's file with key 2 (a new version): A's save over the version it knew is refused (version check).
  const save = await a.run(() => a.store.commit([{ op: 'put', key: k1File, expect: 'x'.repeat(32), data: text('changed on A') }])).then(() => null, (x: Error) => x);
  assert.ok(save, 'the save over the open file was taken');
  // Read again (as an app does after that refusal): told it is an encryption switch, not tampering.
  const read = await a.run(() => a.store.get(k1File)).then(() => null, (x: Error) => x);
  assert.ok(read, 'the file re-sealed with the new key opened with the old one');
  assert.match(read.message, STALE);
  assert.doesNotMatch(read.message, /changed or moved on the server|Tell the owner/);
  await opensEverywhere(name, password, [k1File]);
});

test('ACC4-P1-2: a password change made from the stale device is refused, and the files still open with the password everywhere', { skip: noPhp }, async () => {
  const { name, password } = await newPerson();
  const next = 'umber-willow-quartz-58';
  const { a, k1File, k2File } = await staleDevice(name, password);
  const wrap = await a.run(() => a.vault.wrapForNewPassword(password, next));
  const e = await a.run(() => a.api.changePassword(password, '', next, wrap)).then(() => null, (x: Error) => x);
  assert.ok(e, 'the password change carrying a wrap of the old key was taken');
  assert.match(e.message, STALE);
  await opensEverywhere(name, password, [k1File, k2File]);
  // The same change from an up-to-date device goes through, and the new password opens everything.
  await a.signIn(name, password);
  const wrap2 = await a.run(() => a.vault.wrapForNewPassword(password, next));
  await a.run(() => a.api.changePassword(password, '', next, wrap2));
  await opensEverywhere(name, next, [k1File, k2File]);
});

test('ACC4-P0-1b: a new recovery key made from the stale device is refused, so the password and the old recovery key still open the files', { skip: noPhp }, async () => {
  const { name, password } = await newPerson();
  const { a, b, k1File, k2File } = await staleDevice(name, password);
  // B's turn-on made a recovery key: kept here as what the person wrote down.
  const rk = await b.run(() => b.vault.makeRecoveryKey(password, ''));
  const e = await a.run(() => a.vault.makeRecoveryKey(password, '')).then(() => null, (x: Error) => x);
  assert.ok(e, 'a recovery key wrapping the old file key was taken');
  assert.match(e.message, STALE);
  await opensEverywhere(name, password, [k1File, k2File]);
  const d = device();
  await d.signIn(name, password);
  await d.run(() => d.vault.openWithRecovery(rk, password));
  assert.equal(words((await d.run(() => d.store.get(k2File)))!.data), 'saved under the new key');
});

test('the stale device cannot start turning encryption off, re-wrap with the recovery key, or set the files aside, from its old key', { skip: noPhp }, async () => {
  const { name, password } = await newPerson();
  const { a, b, k1File, k2File } = await staleDevice(name, password);
  const off = await a.run(() => a.vault.turnOff(password, '')).then(() => null, (x: Error) => x);
  assert.ok(off, 'turning off from the old key was started');
  assert.match(off.message, STALE);
  // vault-rewrap: the recovery key proves the person, but the wrap sent is of the old key.
  const rk = await b.run(() => b.vault.makeRecoveryKey(password, ''));
  const parts = await recoveryParts(rk);
  const k1 = await newFileKey(); // any key that is not the current one
  const wrap = { ...(await wrapWithPassword(k1, password, 100_000)), keyId: await keyId(k1) };
  const rewrap = await a.run(() => a.api.vaultRewrap(parts.auth, wrap)).then(() => null, (x: Error) => x);
  assert.ok(rewrap, 'a re-wrap of another key was taken');
  assert.match(rewrap.message, STALE);
  // "Start again" (set the locked files aside) from the page that was shown the old key: refused, nothing moved.
  const abandon = await a.run(() => a.vault.abandon(password, '')).then(() => null, (x: Error) => x);
  assert.ok(abandon, 'the files of the new key were set aside from the page that knew only the old one');
  assert.match(abandon.message, STALE);
  await opensEverywhere(name, password, [k1File, k2File]);
});

test('an account encrypted before key ids were kept (none stored) keeps working with nothing to do, and gets its id at the next password change or turn-on', { skip: noPhp }, async () => {
  const { name, password } = await newPerson();
  const raw = device();
  await raw.signIn(name, password);
  // Turned on before key ids were kept: today a turn-on must name its key, so the id is taken out of the users file
  // afterwards, as a record from then has none.
  const k = await newFileKey();
  const parts = await recoveryParts(newRecoveryKey());
  const body = { password, code: '', ...(await wrapWithPassword(k, password, 100_000)), wrapRk: await wrapWithRecovery(k, parts.kek), rkAuth: parts.auth, keyId: await keyId(k) };
  await raw.run(() => raw.api.vault('migrating-on', body));
  await raw.run(() => raw.api.vault('on'));
  const file = join(data, 'accounts', 'users.json');
  const users = JSON.parse(readFileSync(file, 'utf8'));
  delete users[raw.user.id].vault.keyId;
  writeFileSync(file, JSON.stringify(users));
  const status = await raw.run(() => raw.api.status());
  assert.equal(status.vaultKeys?.keyId ?? null, null, 'no key id is stored for it');
  // A page of today signs in: it opens the files and saves (sending its key id), and the server takes it.
  const a = device();
  await a.signIn(name, password);
  assert.ok(a.vault.open);
  const f = randomUUID();
  await a.run(() => a.store.commit([{ op: 'put', key: f, expect: '', data: text('old account, new page') }]));
  assert.equal(words((await a.run(() => a.store.get(f)))!.data), 'old account, new page');
  // A password change from that page stores the key's id; from then on a save from another key is refused.
  const next = 'umber-willow-quartz-58';
  await a.run(async () => a.api.changePassword(password, '', next, await a.vault.wrapForNewPassword(password, next)));
  const after = await a.run(() => a.api.status());
  assert.equal(after.vaultKeys?.keyId, await keyId(a.store.fileKey!), 'the id was stored at the password change');
  const other = new EncryptedStore(new ServerStore('/api/store.php'));
  other.state = 'on';
  other.fileKey = await newFileKey();
  const e = await a.run(() => other.commit([{ op: 'put', key: randomUUID(), expect: '', data: text('another key') }])).then(() => null, (x: Error) => x);
  assert.ok(e, 'a save sealed with another key was taken');
  assert.match(e.message, STALE);
  await opensEverywhere(name, next, [f]);
});

test('a users file written before key ids (the field absent) answers keyId null and takes saves; a turn-on from it stores the new id', { skip: noPhp }, async () => {
  const { name, password } = await newPerson();
  const a = device();
  await a.signIn(name, password);
  await a.run(() => a.vault.turnOn(password, ''));
  await a.run(() => a.vault.finish(() => {}));
  // The same account as an older server left it: the id taken out of the users file by hand.
  const file = join(data, 'accounts', 'users.json');
  const users = JSON.parse(readFileSync(file, 'utf8'));
  delete users[a.user.id].vault.keyId;
  writeFileSync(file, JSON.stringify(users));
  const f = randomUUID();
  await a.run(() => a.store.commit([{ op: 'put', key: f, expect: '', data: text('kept') }]));
  const c = device();
  await c.signIn(name, password);
  assert.equal(c.vault.keys?.keyId ?? null, null);
  await opensEverywhere(name, password, [f]);
  // Off and on again from C: the new key's id is stored, and A (old key) is refused from then on.
  await c.run(() => c.vault.turnOff(password, ''));
  await c.run(() => c.vault.finish(() => {}));
  await c.run(() => c.vault.turnOn(password, ''));
  await c.run(() => c.vault.finish(() => {}));
  assert.equal(c.vault.keys?.keyId, await keyId(c.store.fileKey!));
  const e = await a.run(() => a.store.commit([{ op: 'put', key: randomUUID(), expect: '', data: text('old key') }])).then(() => null, (x: Error) => x);
  assert.ok(e, 'a save sealed with the old key was taken');
  assert.match(e.message, STALE);
  await opensEverywhere(name, password, [f]);
});

test('a key id is a public name: the same for a key and its locked-down copy, different for another key, and no seal or wrap', async () => {
  const k = await newFileKey();
  const id = await keyId(k);
  assert.match(id, /^[0-9a-f]{32}$/);
  const locked = await crypto.subtle.importKey('raw', await crypto.subtle.exportKey('raw', k), { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  assert.equal(await keyId(locked), id);
  assert.notEqual(await keyId(await newFileKey()), id);
});
