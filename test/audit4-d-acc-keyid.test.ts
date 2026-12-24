// Decision on the file key's public id (ACC4-P0-1 follow-up): wherever a new wrap of the file key is kept (turning
// encryption on, a password change or reset, a new recovery key, a re-wrap with the recovery key), the key's id is required. A page
// cached from before the ids came sends none: it is told "Reload this page, then try again." and nothing changes.
// Needs PHP: set PHP_BIN to its path, or have "php" on the PATH.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AuthApi, type PublicUser } from '../src/auth/api.ts';
import { FilesVault } from '../src/auth/files.ts';
import { keyId, newFileKey, newRecoveryKey, recoveryParts, unwrapWithPassword, unwrapWithRecovery, wrapWithPassword, wrapWithRecovery } from '../src/auth/vault.ts';
import { EncryptedStore } from '../src/store/encrypted-store.ts';
import { ServerStore } from '../src/store/server-store.ts';
import { PHP, hasPhp, portFree } from './php-bin.ts';
import { tempDir } from './tmp.ts';

const noPhp = !hasPhp && 'no PHP';
// 3719: not used by any other test.
const PORT = 3719;
const BASE = `http://127.0.0.1:${PORT}`;
const data = tempDir('desktop-d-acc-keyid-');
let php: ChildProcess | null = null;
const OWNER = { name: 'owner', password: randomUUID() };
const realFetch = globalThis.fetch;
const RELOAD = { message: 'Reload this page, then try again.' };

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
  return {
    api, vault, run,
    async signIn(name: string, password: string) {
      const s = await run(() => api.login(name, password));
      user = s.user!;
      vault.apply(s.vaultKeys);
      if (vault.encrypted) await run(() => vault.openWithPassword(password));
      return s;
    },
  };
}
const owner = device();

/** The person's record as kept on the server. */
function record(name: string): any {
  const users = JSON.parse(readFileSync(join(data, 'accounts', 'users.json'), 'utf8'));
  return Object.values((users.users ?? users) as Record<string, any>).find(u => u.name === name);
}

before(async () => {
  if (noPhp) return;
  await portFree(PORT);
  php = spawn(PHP, ['-d', 'log_errors=1', '-d', `error_log=${join(data, 'php-error.log')}`, '-S', `127.0.0.1:${PORT}`, '-t', 'public', 'server/dev-router.php'], { env: { ...process.env, DESKTOP_DATA_DIR: data, DESKTOP_MODELS_DIR: join(data, 'models') }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 50 && !up; i++) {
    try { await realFetch(`${BASE}/storage.json`); up = true; } catch { await new Promise(r => setTimeout(r, 100)); }
  }
  assert.ok(up, 'PHP test server did not start');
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

test('turning encryption on without the key id is refused with "Reload this page", and encryption stays off', { skip: noPhp }, async () => {
  const p = await newPerson();
  const d = device();
  await d.signIn(p.name, p.password);
  const parts = await recoveryParts(newRecoveryKey());
  const fileKey = await newFileKey();
  const body = { password: p.password, code: '', ...(await wrapWithPassword(fileKey, p.password)), wrapRk: await wrapWithRecovery(fileKey, parts.kek), rkAuth: parts.auth };
  const before = JSON.stringify(record(p.name));
  await assert.rejects(d.run(() => d.api.vault('migrating-on', body)), RELOAD);
  assert.equal(JSON.stringify(record(p.name)), before, 'the record changed');
  assert.equal((await d.run(() => d.api.status())).vaultKeys, null, 'encryption is not on');
  // The page of today (which names the key) turns it on, and the id is kept.
  await d.run(() => d.vault.turnOn(p.password, ''));
  assert.match(String(record(p.name).vault?.keyId), /^[0-9a-f]{32}$/);
});

test('with encryption on: a password change, a new recovery key and a re-wrap without the key id are refused and change nothing', { skip: noPhp }, async () => {
  const p = await newPerson();
  const d = device();
  await d.signIn(p.name, p.password);
  const recovery = await d.run(() => d.vault.turnOn(p.password, ''));
  await d.run(() => d.vault.finish(() => {}));
  const status = await d.run(() => d.api.status());
  const fileKey = await unwrapWithPassword(status.vaultKeys!, p.password, true);
  const before = JSON.stringify(record(p.name));
  const next = randomUUID();

  // Password change: the wrap without its id.
  const wrapNext = await wrapWithPassword(fileKey, next);
  await assert.rejects(d.run(() => d.api.changePassword(p.password, '', next, wrapNext)), RELOAD);
  // A new recovery key: its wrap without the id.
  const parts = await recoveryParts(newRecoveryKey());
  const wrapRk = await wrapWithRecovery(fileKey, parts.kek);
  await assert.rejects(d.run(() => d.api.recoveryKey(p.password, '', parts.auth, wrapRk)), RELOAD);
  // A re-wrap proven with the right recovery key, without the id.
  const kept = await recoveryParts(recovery);
  const wrapAgain = await wrapWithPassword(fileKey, p.password);
  await assert.rejects(d.run(() => d.api.vaultRewrap(kept.auth, wrapAgain)), RELOAD);

  assert.equal(JSON.stringify(record(p.name).vault), JSON.stringify(JSON.parse(before).vault), 'the wraps changed');
  assert.equal(record(p.name).hash, JSON.parse(before).hash, 'the password changed');
  assert.equal(record(p.name).rkey, JSON.parse(before).rkey, 'the recovery key changed');
  // The old password still signs in and opens the files.
  const again = device();
  await again.signIn(p.name, p.password);
  assert.ok(again.vault.encrypted);
});

test('with encryption on: a password reset ("Forgot your password?") without the key id is refused with "Reload this page" and changes nothing', { skip: noPhp }, async () => {
  const p = await newPerson();
  const d = device();
  await d.signIn(p.name, p.password);
  const recovery = await d.run(() => d.vault.turnOn(p.password, ''));
  await d.run(() => d.vault.finish(() => {}));
  const before = JSON.stringify(record(p.name));

  // Another browser, signed out: the recovery key starts the reset, and the page wraps the key for the new password.
  const r = device();
  const parts = await recoveryParts(recovery);
  const started = await r.run(() => r.api.recoverStart(p.name, parts.auth, ''));
  const fileKey = await unwrapWithRecovery(started.vaultKeys!.wrapRk!, parts.kek, true);
  const next = randomUUID();
  const wrap = await wrapWithPassword(fileKey, next);
  await assert.rejects(r.run(() => r.api.recoverFinish(next, wrap)), RELOAD);
  assert.equal(JSON.stringify(record(p.name)), before, 'the record changed (password, wraps or key id)');
  // The old password still signs in and opens the files; the new one does not.
  const again = device();
  await again.signIn(p.name, p.password);
  assert.ok(again.vault.encrypted);
  await assert.rejects(device().signIn(p.name, next));
  // The same reset, from a page that names the key, goes through (the refusal did not end it).
  const id = await keyId(fileKey);
  const done = await r.run(() => r.api.recoverFinish(next, { ...wrap, keyId: id }));
  assert.equal(done.signedIn, true);
  assert.equal(record(p.name).vault.keyId, JSON.parse(before).vault.keyId);
  assert.notEqual(record(p.name).hash, JSON.parse(before).hash);
});
