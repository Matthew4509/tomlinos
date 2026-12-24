// Accounts and the store's lock: switching encryption on or off and starting again with empty files take the person's
// store lock (server/api/auth.php). With that .lock held open by another program for a moment (a virus scanner, a
// backup), the answer was the catch-all 500 "could not finish"; it is a 503 "try again in a moment" with a Retry-After of
// a few seconds, as the file store says it (02d5411), and nothing is half-changed: the encryption state, the wraps and
// the two-step or recovery code typed are all as they were, and the same request works once the hold ends.
// Needs PHP: set PHP_BIN to its path, or have "php" on the PATH. The lock is held with Windows file sharing
// (PowerShell), so it runs on Windows only.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AuthApi, type PublicUser } from '../src/auth/api.ts';
import { FilesVault } from '../src/auth/files.ts';
import { base32Decode } from '../src/core/totp.ts';
import { EncryptedStore } from '../src/store/encrypted-store.ts';
import { ServerStore } from '../src/store/server-store.ts';
import { PHP, hasPhp, portFree } from './php-bin.ts';
import { tempDir } from './tmp.ts';

const noPhp = !hasPhp && 'no PHP';
const noWin = process.platform !== 'win32' && 'holds a file with Windows file sharing';
// 3466: not used by any other test.
const PORT = 3466;
const BASE = `http://127.0.0.1:${PORT}`;
const data = tempDir('desktop-auth-store-lock-');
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
  return {
    api, vault, run,
    get user() { return user; },
    /** One accounts request as sent, to read its status and headers. */
    raw: (op: string, body: Record<string, unknown>) =>
      f(`/api/auth.php?op=${op}`, { method: 'POST', headers: { 'X-Desktop-Store': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    async signIn(name: string, password: string) {
      const s = await run(() => api.login(name, password));
      user = s.user!;
      vault.apply(s.vaultKeys);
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

/** Holds a file open with no sharing from another program; resolves once it is held, and the function lets go. */
async function hold(path: string, seconds = 30): Promise<() => Promise<void>> {
  const ps = `$f = [System.IO.File]::Open('${path.replace(/'/g, "''")}', 'Open', 'ReadWrite', [System.IO.FileShare]::None); 'held'; [Console]::Out.Flush(); Start-Sleep -Seconds ${seconds}; $f.Close()`;
  const p = spawn('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], { stdio: ['ignore', 'pipe', 'ignore'] });
  await new Promise<void>((done, fail) => {
    p.stdout!.on('data', d => String(d).includes('held') && done());
    p.once('exit', c => fail(new Error('the holding program stopped early: ' + c)));
  });
  return async () => {
    if (p.exitCode === null) {
      const gone = new Promise(r => p.once('exit', r));
      p.kill();
      await gone;
    }
  };
}

/** RFC 6238 with node:crypto, independent of the server's code. */
function totp(secret: string): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const mac = createHmac('sha1', Buffer.from(base32Decode(secret))).update(counter).digest();
  const at = mac[19] & 15;
  return String((mac.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

/** A 503 that says "try again in a moment; nothing was changed", with a Retry-After of a few seconds and no path. */
async function busy(what: string, res: Response): Promise<void> {
  const text = await res.text();
  assert.equal(res.status, 503, `${what}: ${res.status} ${text.slice(0, 200)}`);
  const wait = Number(res.headers.get('Retry-After'));
  assert.ok(Number.isInteger(wait) && wait >= 1 && wait <= 30, `${what}: Retry-After is a few seconds, not ${res.headers.get('Retry-After')}`);
  const error = (JSON.parse(text) as { error: string }).error;
  assert.match(error, /try again in a moment/i, `${what}: ${error}`);
  assert.match(error, /nothing was changed/i, `${what}: ${error}`);
  assert.doesNotMatch(error, /[A-Z]:\\|\/Users\/|\.lock|\.php|line \d+|could not finish/i, `${what}: ${error}`);
}

before(async () => {
  if (noPhp) return;
  await portFree(PORT);
  php = spawn(PHP, ['-d', 'log_errors=1', '-d', `error_log=${join(data, 'php-error.log')}`, '-S', `127.0.0.1:${PORT}`, '-t', 'public', 'server/dev-router.php'], { cwd: join(import.meta.dirname, '..'), env: { ...process.env, DESKTOP_DATA_DIR: data, DESKTOP_MODELS_DIR: join(data, 'models') }, stdio: 'ignore' });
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

test('with the store lock held by another program, finishing, turning off, starting again and turning on are a 503 "try again" and change nothing', { skip: noPhp || noWin }, async () => {
  const name = 'person1';
  const password = randomUUID();
  await owner.run(() => owner.api.userCreate(name, name, password, OWNER.password, ''));
  const d = device();
  await d.signIn(name, password);
  // Two-step sign-in on, so each change is confirmed with a recovery code that a half-done change would use up.
  const { secret } = await d.run(() => d.api.totpBegin(password, ''));
  const { recovery: codes } = await d.run(() => d.api.totpEnable(totp(secret)));
  // One file, so there is something to set aside.
  await d.run(() => new ServerStore('/api/store.php').commit([{ op: 'put', key: randomUUID(), expect: '', data: new TextEncoder().encode('kept') }]));
  await d.run(() => d.vault.turnOn(password, codes[0]));
  const lock = join(data, 'users', d.user.id, '.lock');
  assert.ok(existsSync(lock), 'turning encryption on made the store lock');
  const keyId = record(name).vault.keyId as string;
  const aside = () => readdirSync(join(data, 'users', d.user.id)).filter(n => n.startsWith('locked-'));

  let before = JSON.stringify(record(name));
  let release = await hold(lock);
  try {
    await busy('finishing encryption', await d.raw('vault', { state: 'on' }));
    await busy('turning off part-way', await d.raw('vault', { state: 'migrating-off', password, code: codes[1], keyId }));
    await busy('starting again with empty files', await d.raw('vault-abandon', { confirm: 'start again', password, code: codes[2], keyId }));
  } finally {
    await release();
  }
  assert.equal(JSON.stringify(record(name)), before, 'the record changed (state, wraps or a code used up)');
  assert.deepEqual(aside(), [], 'files were set aside');

  // Let go: each works again, the codes typed during the hold included.
  await d.run(() => d.vault.finish(() => {}));
  assert.equal(record(name).vault.state, 'on');
  await d.run(() => d.vault.abandon(password, codes[2]));
  assert.equal(record(name).vault, null);
  assert.equal(aside().length, 1, 'the files are set aside once the hold ends');

  // Turning on from off meets the hold too.
  before = JSON.stringify(record(name));
  release = await hold(lock);
  let refused: unknown = null;
  try {
    await d.run(() => d.vault.turnOn(password, codes[3])).catch((e: unknown) => (refused = e));
  } finally {
    await release();
  }
  assert.ok(refused instanceof Error, 'turning on was refused');
  assert.equal((refused as { status?: number }).status, 503, String(refused));
  assert.match((refused as Error).message, /try again in a moment; nothing was changed/i);
  assert.equal(JSON.stringify(record(name)), before, 'the record changed');
  assert.equal((await d.run(() => d.api.status())).vaultKeys, null, 'encryption is not on');
  await d.run(() => d.vault.turnOn(password, codes[3]));
  assert.equal(record(name).vault.state, 'migrating-on');
});
